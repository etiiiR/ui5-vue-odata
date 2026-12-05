export type ODataMessageSeverity = 'None' | 'Success' | 'Information' | 'Warning' | 'Error'
export type ODataMessageSource = 'header' | 'body'

export interface ODataMessage {
  id: string
  code: string
  message: string
  target?: string
  additionalTargets: string[]
  severity: ODataMessageSeverity
  technical: boolean
  persistent: boolean
  source: ODataMessageSource
  requestPath: string
  status: number
}

type RawODataMessage = Record<string, unknown>

let messageSequence = 0

function messageText(value: unknown): string {
  if (typeof value === 'string')
    return value
  if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).value === 'string')
    return (value as Record<string, unknown>).value as string
  return ''
}

function messageSeverity(message: RawODataMessage, status: number): ODataMessageSeverity {
  const annotation = Object.entries(message).find(([name]) => name.endsWith('.numericSeverity'))?.[1]
  const numeric = Number(message.numericSeverity ?? annotation)
  if (numeric === 1)
    return 'Success'
  if (numeric === 2)
    return 'Information'
  if (numeric === 3)
    return 'Warning'
  if (numeric === 4)
    return 'Error'

  const value = String(message.severity ?? message['@sap.severity'] ?? '').toLowerCase()
  if (value === 'success')
    return 'Success'
  if (value === 'info' || value === 'information')
    return 'Information'
  if (value === 'warning' || value === 'warn')
    return 'Warning'
  if (value === 'error')
    return 'Error'
  return status >= 400 ? 'Error' : 'None'
}

function normalizeMessages(
  rawMessages: RawODataMessage[],
  version: '2.0' | '4.0',
  source: ODataMessageSource,
  requestPath: string,
  status: number,
): ODataMessage[] {
  return rawMessages
    .filter(message => typeof message === 'object' && message !== null)
    .map((message) => {
      const reference = message.target || (version === '2.0' ? message.propertyref : undefined)
      const target = typeof reference === 'string' && reference ? reference : undefined
      const additionalTargets = Array.isArray(message.additionalTargets)
        ? message.additionalTargets.filter((value): value is string => typeof value === 'string')
        : []
      return {
        id: `odata-message-${++messageSequence}`,
        code: typeof message.code === 'string' ? message.code : '',
        message: messageText(message.message),
        ...(target ? { target } : {}),
        additionalTargets,
        severity: messageSeverity(message, status),
        technical: status >= 400 || message.technical === true,
        // UI5's OData message parsers use `transition: true` to mark a message as
        // persistent. V4 request-error messages are marked as transition messages
        // by its message extractor; unbound V4 messages are persistent by definition.
        persistent: message.persistent === true
          || (version === '4.0' && source === 'body' && message.transition !== false)
          || (version === '4.0' && !target)
          || message.transition === true,
        source,
        requestPath,
        status,
      }
    })
    .filter(message => Boolean(message.message))
}

function headerMessages(header: string | null): RawODataMessage[] {
  if (!header)
    return []
  try {
    const parsed: unknown = JSON.parse(header)
    if (Array.isArray(parsed))
      return parsed.filter((value): value is RawODataMessage => Boolean(value) && typeof value === 'object')
    if (parsed && typeof parsed === 'object') {
      const message = parsed as RawODataMessage
      const details = Array.isArray(message.details) ? message.details : []
      return [message, ...details].filter((value): value is RawODataMessage => Boolean(value) && typeof value === 'object')
    }
  }
  catch {
    return []
  }
  return []
}

function bodyMessages(payload: unknown, version: '2.0' | '4.0'): RawODataMessage[] {
  if (!payload || typeof payload !== 'object')
    return []
  const error = (payload as Record<string, unknown>).error
  if (!error || typeof error !== 'object')
    return []
  const errorObject = error as RawODataMessage
  const innerError = errorObject.innererror && typeof errorObject.innererror === 'object'
    ? errorObject.innererror as RawODataMessage
    : undefined
  const details = version === '2.0'
    ? errorObject.details ?? innerError?.errordetails
    : errorObject.details
  const messages = Array.isArray(details)
    ? details.filter((value): value is RawODataMessage => Boolean(value) && typeof value === 'object')
    : []
  const topMessage = messageText(errorObject.message)
  const duplicateTopLevel = messages.some(message => message.code === errorObject.code && messageText(message.message) === topMessage)
  return topMessage && !duplicateTopLevel ? [errorObject, ...messages] : messages
}

/** Parse the SAP OData V2/V4 response message headers and error payloads. */
export function parseODataResponseMessages(
  response: Response,
  payload: unknown,
  version: '2.0' | '4.0',
  requestPath: string,
): ODataMessage[] {
  if (!response.ok) {
    return normalizeMessages(bodyMessages(payload, version), version, 'body', requestPath, response.status)
  }
  const headerName = version === '2.0' ? 'sap-message' : 'sap-messages'
  return normalizeMessages(headerMessages(response.headers.get(headerName)), version, 'header', requestPath, response.status)
}
