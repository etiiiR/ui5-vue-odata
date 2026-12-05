export interface ODataBatchRequest {
  id: string
  method: string
  url: URL
  headers: HeadersInit
  body?: BodyInit | null
  changeSetId?: string
  /** MIME Content-ID used by a later request in the same batch. */
  contentId?: string
}

export interface ODataBatchResponse {
  id?: string
  response: Response
}

/**
 * The query string of a request URL with spaces as `%20`. `URLSearchParams` serializes a space as `+`
 * (form encoding), which strict OData servers such as SAP CAP reject in `$orderby` and `$filter`;
 * a literal plus is already `%2B`, so every `+` here is a space.
 */
export function odataSearch(url: URL): string {
  return url.search.replaceAll('+', '%20')
}

function createBoundary(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
}

export function serializeODataBatch(requests: ODataBatchRequest[], serviceUrl: URL): { body: string, contentType: string } {
  const batchBoundary = createBoundary('batch')
  const groups = new Map<string, Array<{ request: ODataBatchRequest, contentId: string }>>()
  const reads: ODataBatchRequest[] = []
  requests.forEach((request, index) => {
    if (request.url.origin !== serviceUrl.origin)
      throw new TypeError('An OData batch request cannot target another origin.')

    const method = request.method.toUpperCase()
    if (method === 'GET') {
      if (request.changeSetId)
        throw new TypeError('An OData batch GET request cannot belong to a change set.')
      reads.push(request)
      return
    }
    if (!['POST', 'PUT', 'PATCH', 'MERGE', 'DELETE'].includes(method))
      throw new TypeError(`Unsupported method in OData change set: ${request.method}`)

    const key = request.changeSetId ?? '__default__'
    const group = groups.get(key) ?? []
    const contentId = request.contentId ?? String(index + 1)
    if (!/^[\w.-]+$/.test(contentId))
      throw new TypeError(`Invalid OData batch Content-ID: ${request.contentId}`)
    group.push({ request, contentId })
    groups.set(key, group)
  })
  const lines: string[] = []

  for (const group of groups.values()) {
    const changeSetBoundary = createBoundary('changeset')
    lines.push(`--${batchBoundary}`, `Content-Type: multipart/mixed; boundary=${changeSetBoundary}`, '')
    for (const { request, contentId } of group) {
      const relativePath = request.url.pathname.startsWith(serviceUrl.pathname)
        ? request.url.pathname.slice(serviceUrl.pathname.length)
        : request.url.pathname.replace(/^\//, '')
      const headers = new Headers(request.headers)
      lines.push(
        `--${changeSetBoundary}`,
        'Content-Type: application/http',
        'Content-Transfer-Encoding: binary',
        `Content-ID: ${contentId}`,
        '',
        `${request.method.toUpperCase()} ${relativePath}${odataSearch(request.url)} HTTP/1.1`,
      )
      headers.forEach((value, name) => lines.push(`${name}: ${value}`))
      lines.push('', request.body == null ? '' : String(request.body), '')
    }
    lines.push(`--${changeSetBoundary}--`)
  }

  // OData content-ID references are resolved after the changeset that created
  // the entity, so standalone reads are serialized after all atomic writes.
  for (const request of reads) {
    const relativePath = request.url.pathname.startsWith(serviceUrl.pathname)
      ? request.url.pathname.slice(serviceUrl.pathname.length)
      : request.url.pathname.replace(/^\//, '')
    const headers = new Headers(request.headers)
    lines.push(
      `--${batchBoundary}`,
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      '',
      `GET ${relativePath}${odataSearch(request.url)} HTTP/1.1`,
    )
    headers.forEach((value, name) => lines.push(`${name}: ${value}`))
    lines.push('', request.body == null ? '' : String(request.body), '')
  }

  lines.push(`--${batchBoundary}--`, '')
  return {
    body: lines.join('\r\n'),
    contentType: `multipart/mixed; boundary=${batchBoundary}`,
  }
}

function parseMimeHeaders(source: string): Headers {
  const headers = new Headers()
  for (const line of source.split(/\r?\n/)) {
    const separator = line.indexOf(':')
    if (separator > 0)
      headers.append(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
  }
  return headers
}

function multipartParts(contentType: string, body: string): Array<{ headers: Headers, body: string }> {
  const boundary = /(?:^|;)\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)?.slice(1).find(Boolean)
  if (!boundary)
    throw new TypeError('The OData batch response has no multipart boundary.')

  return body.split(`--${boundary}`).slice(1).flatMap((rawPart) => {
    const part = rawPart.replace(/^\r?\n/, '')
    if (!part || part.startsWith('--'))
      return []
    const separator = part.search(/\r?\n\r?\n/)
    if (separator < 0)
      return []
    const headerSource = part.slice(0, separator)
    const separatorLength = part.slice(separator).startsWith('\r\n\r\n') ? 4 : 2
    return [{
      headers: parseMimeHeaders(headerSource),
      body: part.slice(separator + separatorLength).replace(/\r?\n$/, ''),
    }]
  })
}

export function deserializeODataBatch(contentType: string, body: string): ODataBatchResponse[] {
  const responses: ODataBatchResponse[] = []

  const visit = (mimeType: string, source: string, inheritedId?: string) => {
    for (const part of multipartParts(mimeType, source)) {
      const id = part.headers.get('content-id') ?? inheritedId
      const nestedType = part.headers.get('content-type') ?? ''
      if (/^multipart\/mixed\b/i.test(nestedType)) {
        visit(nestedType, part.body, id)
        continue
      }
      if (!/^application\/http\b/i.test(nestedType))
        continue

      const responseSeparator = part.body.search(/\r?\n\r?\n/)
      if (responseSeparator < 0)
        throw new TypeError('The OData batch response contains an invalid HTTP part.')
      const statusSource = part.body.slice(0, responseSeparator)
      const statusLine = statusSource.split(/\r?\n/, 1)[0] ?? ''
      const [httpVersion, statusCode, ...statusTextParts] = statusLine.trim().split(/[ \t]+/)
      if (!/^HTTP\/\d(?:\.\d)?$/.test(httpVersion ?? '') || !/^\d{3}$/.test(statusCode ?? ''))
        throw new TypeError('The OData batch response contains an invalid HTTP status line.')

      const responseHeaders = parseMimeHeaders(statusSource.split(/\r?\n/).slice(1).join('\r\n'))
      const separatorLength = part.body.slice(responseSeparator).startsWith('\r\n\r\n') ? 4 : 2
      const responseBody = part.body.slice(responseSeparator + separatorLength).replace(/\r?\n$/, '')
      const status = Number(statusCode)
      responses.push({
        id,
        response: new Response(responseBody || null, {
          status,
          statusText: statusTextParts.join(' '),
          headers: responseHeaders,
        }),
      })
    }
  }

  visit(contentType, body)
  return responses
}
