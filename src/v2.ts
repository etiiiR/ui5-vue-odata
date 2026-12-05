import type { ODataV2CountMode as ODataV2CountModeType } from './countMode'
import type { ODataDraftAction, ODataDraftActions, ODataDraftCreateOptions, ODataDraftNewActionOptions, ODataDraftOperationOptions, ODataDraftSessionOptions } from './draft'
import type { ODataContext, ODataEntity, ODataFunctionOptions, ODataListBinding, ODataListParameters, ODataMessageKeyProperty, ODataModelEventHandler, ODataModelOptions, ODataOperationOptions, ODataPropertyType, ODataProtocolVersion, ODataQueryParameters, ODataSubmitChangesOptions } from './model'
import type { ODataV2AnnotationLoadResult, ODataV2AnnotationSourceResult, ODataV2ServiceAnnotations } from './v2Annotations'
import type { ODataV2ServiceMetadata } from './v2Metadata'
import type { ODataDraftSession } from './v4'
import { addDeepCreateChild, getTransientContextCollectionPath, rememberCanonicalPath, removeDeepCreateChild, resolveCanonicalPathFromCache } from './contextInternals'
import { isODataV2CountMode, ODataV2CountModes } from './countMode'
import { parseODataDraftActions, parseODataEntityKeyProperties, parseODataV2DraftFunctionImport } from './draft'
import { areODataAnnotationsCacheable, getODataPersistentCache, hasODataContextToken } from './metadataCache'
import { ODataContext as ODataContextImpl, ODataModel } from './model'
import { mergeODataV2ServiceAnnotations, parseODataV2ServiceAnnotations } from './v2Annotations'
import { calculateODataV2CanonicalPath, parseODataV2NavigationInfo, parseODataV2ServiceMetadata } from './v2Metadata'
import { ODataV2MetaModel } from './v2MetaModel'
import { createODataV2PropertyTypeFromMetadata } from './v2Types'
import { useODataDraftSessionForModel } from './v4'

let transientDeepCreateSequence = 0

/** SAP OData message-scope values used by OData V2 services. */
export const ODataMessageScope = {
  RequestedObjects: 'RequestedObjects',
  BusinessObject: 'BusinessObject',
} as const

// eslint-disable-next-line ts/no-redeclare -- The SAP enum exposes both a value and a matching type.
export type ODataMessageScope = typeof ODataMessageScope[keyof typeof ODataMessageScope]

export interface ODataV2AnnotationEventParameters {
  annotations?: ODataV2ServiceAnnotations | null
  metadata?: ODataV2ServiceMetadata
  result?: readonly ODataV2AnnotationLoadResult[]
  message?: string
  statusCode?: string
  statusText?: string
  responseText?: string
}

export interface ODataV2AnnotationEvent {
  getSource: () => ODataV2Model
  getParameter: <T = unknown>(name: string) => T | undefined
  getParameters: () => Readonly<ODataV2AnnotationEventParameters>
}

export type ODataV2AnnotationEventHandler = (event: ODataV2AnnotationEvent, data?: unknown) => void
export type ODataV2MetadataEvent = ODataV2AnnotationEvent
export type ODataV2MetadataEventHandler = ODataV2AnnotationEventHandler

interface ODataV2AnnotationListener {
  handler: ODataV2AnnotationEventHandler
  data?: unknown
  listener: unknown
}

const sapDataNamespace = 'http://www.sap.com/Protocols/SAPData'

export interface ODataV2ModelOptions extends ODataModelOptions {
  /** Default count strategy for new list bindings. SAP's default is `Request`. */
  defaultCountMode?: ODataV2CountModeType
  /** Calculate canonical request paths by default. SAP's default is `false`. */
  canonicalRequests?: boolean
  /** Parameters attached only to `$metadata` requests, matching SAP OData V2. */
  metadataUrlParams?: Record<string, string>
  /** Parameters attached to service data requests but excluded from `$metadata`. */
  serviceUrlParams?: Record<string, string>
  /** Automatically fetch, cache, and send SAP CSRF tokens. Defaults to `true`. */
  tokenHandling?: boolean
  /** Send model requests through `$batch`. SAP's default is `true`. */
  useBatch?: boolean
  /** XML annotation document URL, or URLs, loaded with the V2 service metadata. */
  annotationURI?: string | readonly string[]
  /** Wait for the initial annotation sources from `annotationURI` before metadata readiness resolves. Defaults to `true`. */
  loadAnnotationsJoined?: boolean
  /** Skip annotations embedded in the service `$metadata` document. */
  skipMetadataAnnotationParsing?: boolean
  /** Ignore metadata annotations for V4-style annotation consumers. */
  ignoreAnnotationsFromMetadata?: boolean
}

export interface ODataV2RequestSideEffectsOptions {
  /** Request group used by SAP OData V2 scheduling. Use `$direct` to send immediately. */
  groupId?: string
  /** OData V2 query parameters selecting the server values to reload. */
  urlParameters?: ODataQueryParameters
}

/** Parameters accepted by the SAP OData V2 `createBindingContext()` API. */
export interface ODataV2BindingContextParameters {
  /** OData `$expand` paths to request when loading the context. */
  expand?: string
  /** OData `$select` paths to request when loading the context. */
  select?: string
  /** Create and return a preliminary context while the callback request is pending. */
  createPreliminaryContext?: boolean
  /** Custom query parameters; names must not start with `$`. */
  custom?: Record<string, string>
  /** Request group used by SAP OData V2 scheduling. */
  groupId?: string
  /** @deprecated Use `groupId`. */
  batchGroupId?: string
  /** Override the model's canonical request setting for this context read. */
  canonicalRequest?: boolean
}

/** Error passed to SAP OData V2's Retry-After handler for an HTTP 503 response. */
export interface ODataV2RetryAfterError extends Error {
  /** Earliest time indicated by the response's `Retry-After` header. */
  retryAfter: Date
}

/** Resolve to retry requests, or reject to propagate the original 503 response. */
export type ODataV2RetryAfterHandler = (error: ODataV2RetryAfterError) => Promise<unknown>

export interface ODataV2GetObjectOptions {
  /** Comma-separated loaded properties or navigation paths to return. */
  select?: string
  /** Comma-separated loaded navigation paths to expand in the returned copy. */
  expand?: string
}

/** Selects the SAP V2 entity-cache entries affected by `invalidate()`. */
export type ODataV2InvalidateEntryCheck = (key: string, entry: ODataEntity) => boolean

type ODataV2MetadataRecord = Record<string, unknown>

function metadataRecords(value: unknown): ODataV2MetadataRecord[] {
  const values = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []
  return values.filter((item): item is ODataV2MetadataRecord => Boolean(item && typeof item === 'object'))
}

function metadataString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function normalizeV2ContextPath(path: string): string {
  return path.split(/[?#]/, 1)[0]?.replace(/^\/+|\/+$/g, '') ?? ''
}

function metadataSchemas(metadata: ODataV2ServiceMetadata | undefined): ODataV2MetadataRecord[] {
  const dataServices = metadata?.dataServices
  return metadataRecords(dataServices?.schema)
}

function findODataV2EntityType(
  metadata: ODataV2ServiceMetadata | undefined,
  qualifiedName: string | undefined,
): ODataV2MetadataRecord | undefined {
  if (!qualifiedName)
    return undefined
  const separator = qualifiedName.lastIndexOf('.')
  const namespace = separator >= 0 ? qualifiedName.slice(0, separator) : undefined
  const name = separator >= 0 ? qualifiedName.slice(separator + 1) : qualifiedName
  const schemas = metadataSchemas(metadata)
  const schema = schemas.find(candidate => !namespace
    || candidate.namespace === namespace
    || candidate.alias === namespace)
  return metadataRecords(schema?.entityType).find(candidate => candidate.name === name)
}

function findODataV2NavigationType(
  metadata: ODataV2ServiceMetadata | undefined,
  entityType: ODataV2MetadataRecord,
  navigationName: string,
): ODataV2MetadataRecord | undefined {
  const navigation = metadataRecords(entityType.navigationProperty).find(candidate => candidate.name === navigationName)
  const relationship = metadataString(navigation?.relationship)
  const role = metadataString(navigation?.toRole)
  if (!relationship || !role)
    return undefined

  const separator = relationship.lastIndexOf('.')
  const namespace = separator >= 0 ? relationship.slice(0, separator) : undefined
  const name = separator >= 0 ? relationship.slice(separator + 1) : relationship
  const schemas = metadataSchemas(metadata)
  const associationSchema = schemas.find(candidate => !namespace
    || candidate.namespace === namespace
    || candidate.alias === namespace)
  const association = metadataRecords(associationSchema?.association).find(candidate => candidate.name === name)
  const targetType = metadataRecords(association?.end).find(candidate => candidate.role === role)?.type
  return findODataV2EntityType(metadata, metadataString(targetType))
}

function findODataV2EntityTypeAtPath(
  metadata: ODataV2ServiceMetadata | undefined,
  path: string,
): ODataV2MetadataRecord | undefined {
  const segments = path.split(/[?#]/, 1)[0]!.split('/').filter(Boolean)
  const first = segments.shift()?.split('(', 1)[0]
  if (!first)
    return undefined

  const entitySet = metadataSchemas(metadata)
    .flatMap(schema => metadataRecords(schema.entityContainer))
    .flatMap(container => metadataRecords(container.entitySet))
    .find(candidate => candidate.name === first)
  let entityType = findODataV2EntityType(metadata, metadataString(entitySet?.entityType))
  for (const segment of segments) {
    const navigationName = segment.split('(', 1)[0]!
    if (!entityType)
      return undefined
    entityType = findODataV2NavigationType(metadata, entityType, navigationName)
  }
  return entityType
}

function splitODataV2ObjectPaths(value: string | undefined): string[][] {
  return value?.replace(/\s/g, '').split(',').filter(Boolean).map(path => path.split('/')) ?? []
}

function odataV2OwnNames(paths: string[][], availableNames: string[]): string[] {
  if (!paths.length || paths.some(path => path.length === 1 && (path[0] === '*' || path[0] === '**')))
    return availableNames
  return paths.filter(path => path.length === 1).map(path => path[0]!).filter(name => availableNames.includes(name))
}

const privateHeaderNames = new Set([
  'accept',
  'accept-language',
  'x-csrf-token',
  'maxdataserviceversion',
  'dataserviceversion',
  'sap-contextid-accept',
  'sap-contextid',
])

function isPrivateHeader(name: string): boolean {
  return privateHeaderNames.has(name.toLowerCase())
}

function copyHeaderMap(headers: HeadersInit | null | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!headers)
    return result

  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((value, name) => result[name] = value)
    return result
  }

  if (Array.isArray(headers)) {
    for (const [name, value] of headers)
      result[name] = value
    return result
  }

  for (const [name, value] of Object.entries(headers))
    result[name] = String(value)
  return result
}

function isODataV2MessageScopeSupported(metadata?: ODataV2ServiceMetadata): boolean {
  return (metadata?.dataServices?.schema ?? []).some(schema =>
    (schema.entityContainer ?? []).some(container =>
      (container.extensions ?? []).some(extension =>
        extension.name === 'message-scope-supported'
        && extension.namespace === sapDataNamespace
        && extension.value === 'true')))
}

function formatODataV2KeyLiteral(value: unknown, type?: string): string {
  if (value == null)
    return 'null'

  const text = String(value)
  switch (type) {
    case 'Edm.String':
      return `'${text.replace(/'/g, '\'\'')}'`
    case 'Edm.Time': {
      if (value && typeof value === 'object' && 'ms' in value) {
        const date = new Date(Number((value as { ms: unknown }).ms))
        const pad = (part: number) => String(part).padStart(2, '0')
        return `time'PT${pad(date.getUTCHours())}H${pad(date.getUTCMinutes())}M${pad(date.getUTCSeconds())}S'`
      }
      return `time'${text}'`
    }
    case 'Edm.DateTime':
    case 'Edm.DateTimeOffset': {
      const date = value instanceof Date ? value : new Date(text)
      if (!Number.isFinite(date.getTime()))
        throw new TypeError(`OData V2 ${type} key must be a valid date.`)
      const pad = (part: number, length = 2) => String(part).padStart(length, '0')
      const timestamp = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
      const milliseconds = date.getUTCMilliseconds()
      const fraction = milliseconds ? `.${pad(milliseconds, 3)}` : ''
      const kind = type === 'Edm.DateTimeOffset' ? 'datetimeoffset' : 'datetime'
      const offset = type === 'Edm.DateTimeOffset' ? 'Z' : ''
      return `${kind}'${timestamp}${fraction}${offset}'`
    }
    case 'Edm.Guid':
      return `guid'${text}'`
    case 'Edm.Decimal':
      return `${text}m`
    case 'Edm.Int64':
      return `${text}l`
    case 'Edm.Double':
      return `${text}d`
    case 'Edm.Float':
    case 'Edm.Single':
      return `${text}f`
    case 'Edm.Binary':
      return `binary'${text}'`
    default:
      return text
  }
}

function serializeODataV2Time(value: { ms: unknown }): string | undefined {
  const milliseconds = Number(value.ms)
  if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds >= 86_400_000)
    return undefined
  const hours = Math.floor(milliseconds / 3_600_000)
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000)
  const seconds = Math.floor((milliseconds % 60_000) / 1000)
  const fraction = milliseconds % 1000
  const secondsText = `${seconds}${fraction ? `.${String(fraction).padStart(3, '0').replace(/0+$/, '')}` : ''}`
  return `PT${hours}H${minutes}M${secondsText}S`
}

function serializeODataV2JsonValue(value: unknown): unknown {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : `/Date(${value.getTime()})/`
  if (Array.isArray(value))
    return value.map(serializeODataV2JsonValue)
  if (!value || typeof value !== 'object')
    return value

  const object = value as Record<string, unknown>
  if (object.__edmType === 'Edm.Time' && typeof object.ms === 'number')
    return serializeODataV2Time(object as { ms: number }) ?? value
  const result: Record<string, unknown> = {}
  for (const [name, child] of Object.entries(object))
    result[name] = serializeODataV2JsonValue(child)
  return result
}

function normalizeODataV2Key(key: string): string {
  return key
    .replace(/([(=,])('.*?')([,)])/g, (_match, prefix: string, literal: string, suffix: string) => {
      return `${prefix}${encodeURIComponent(decodeURIComponent(literal))}${suffix}`
    })
    .replace(/[MLDF](?=[,)](?:[^']*'[^']*')*[^']*$)/g, suffix => suffix.toLowerCase())
    .replace(/([(=,])X'/g, (_match, prefix: string) => `${prefix}binary'`)
}

function keyFromUri(value: string): string | undefined {
  const path = value.split(/[?#]/, 1)[0]?.replace(/\/+$/, '')
  const key = path?.slice(path.lastIndexOf('/') + 1)
  return key || undefined
}

export interface ODataV2ChangeGroupDefinition {
  /** Deferred request group that is submitted through `submitChanges()`. */
  groupId: string
  /** Changes in one group with the same ID share an atomic change set. */
  changeSetId?: string
  /** Put each property update in its own atomic change set. */
  single?: boolean
}

/** Legacy SAP V2 change-group definition accepted by `setChangeBatchGroups()`. */
export interface ODataV2ChangeBatchGroupDefinition {
  /** @deprecated Use `groupId`. */
  batchGroupId: string
  /** Changes in one group with the same ID share an atomic change set. */
  changeSetId?: string
  /** Put each property update in its own atomic change set. */
  single?: boolean
}

/** HTTP response passed to a V2 createEntry success callback. */
export interface ODataV2CreateEntryResponse extends Response {
  /** Set when the POST succeeded but its follow-up expand GET failed. */
  expandAfterCreateFailed?: boolean
}

/** Parameters for a deferred V2 createEntry operation. */
export interface ODataV2CreateEntryOptions<T extends ODataEntity = ODataEntity> extends ODataOperationOptions {
  /** Initial values, or legacy property names to initialize with undefined. */
  properties?: Partial<T> | readonly (keyof T & string)[]
  /** Resolve a relative path against a parent context; transient parents support deep create on collection navigation properties with properties only. */
  context?: ODataContext
  /** Fetch navigation properties after creation using a Content-ID GET in the same batch. */
  expand?: string
  /** SAP callback form: wait for service metadata, then receive the transient context. */
  created?: (context: ODataContext<T>) => void
  /** SAP success callback: receives the created entity and readable HTTP response. */
  success?: (data: T, response: ODataV2CreateEntryResponse) => void
  /** SAP error callback for create failures; also receives metadata-load failures in the Vue callback form. */
  error?: (error: Error) => void
  /** Keep the context local until the first changed property activates its POST. */
  inactive?: boolean
  /** @deprecated Use groupId. */
  batchGroupId?: string
  /** SAP OData V2 URL parameters for the create request. */
  urlParameters?: ODataQueryParameters
}

interface ODataV2Collection<T> {
  d?: {
    results?: T[]
    __count?: string
    __next?: string
  }
}

/** Vue 3 list-binding reader for OData V2's d.results payload and inline count. */
export class ODataV2Model extends ODataModel {
  readonly version: ODataProtocolVersion = '2.0'
  private readonly protocolHeaders: Record<string, string> = {
    Accept: 'application/json',
    DataServiceVersion: '2.0',
    MaxDataServiceVersion: '2.0',
  }

  private customHeaders: Record<string, string> = {}
  private changeGroups: Record<string, ODataV2ChangeGroupDefinition>
  private readonly deferredGroupIds = new Set<string>()
  private defaultCountModeValue: ODataV2CountModeType
  private readonly canonicalRequestsValue: boolean
  private readonly metadataUrlParameters = new URLSearchParams()
  private readonly annotationUris: readonly string[]
  private readonly loadAnnotationsJoinedValue: boolean
  private readonly skipMetadataAnnotationParsingValue: boolean
  private annotationLifecycleRequest?: Promise<ODataV2AnnotationLoadResult[]>
  private metadataEventLifecycle?: Promise<void>
  private annotationMergeQueue: Promise<void> = Promise.resolve()
  private serviceAnnotationsValue: ODataV2ServiceAnnotations = {}
  private readonly annotationsLoadedListeners: ODataV2AnnotationListener[] = []
  private readonly annotationsFailedListeners: ODataV2AnnotationListener[] = []
  private readonly metadataLoadedListeners: ODataV2AnnotationListener[] = []
  private readonly metadataFailedListeners: ODataV2AnnotationListener[] = []
  private singleChangeSetSequence = 0
  private readonly createdEntries = new WeakSet<ODataContext>()
  private readonly bindingContexts = new Map<string, ODataContext>()
  private retryAfterHandler?: ODataV2RetryAfterHandler
  private retryAfterWait?: Promise<void>
  private refreshAfterChangeValue: boolean
  private useBatchValue: boolean
  private metadataSnapshot?: string
  private serviceMetadataSnapshot?: ODataV2ServiceMetadata
  private metaModelValue?: ODataV2MetaModel
  private metadataLifecycleRequest?: Promise<string>
  private metadataLoadingFailed = false
  private messageScopeValue: ODataMessageScope = ODataMessageScope.RequestedObjects
  private messageScopeSupportedValue = false

  private cacheBindingContext(context: ODataContext): void {
    const normalizedPath = normalizeV2ContextPath(context.getPath())
    for (const [path, cachedContext] of this.bindingContexts) {
      if (cachedContext === context && path !== normalizedPath)
        this.bindingContexts.delete(path)
    }
    if (normalizedPath)
      this.bindingContexts.set(normalizedPath, context)
  }

  override get defaultUpdateGroupId(): string {
    return this.configuredUpdateGroupId ?? 'changes'
  }

  /** SAP OData V2 exposes the service root without a trailing slash or query options. */
  override getServiceUrl(): string {
    return this.serviceUrl.href.replace(/\/$/, '')
  }

  /** Resolve a V2 path and, when requested, shorten loaded deep paths to their canonical entity paths. */
  override resolve(path?: string, context?: ODataContext, canonical = false): string | undefined {
    const resolvedPath = super.resolve(path, context)
    if (!canonical || !resolvedPath || resolvedPath.includes('/##') || resolvedPath.includes('$metadata'))
      return resolvedPath
    const absolutePath = resolvedPath.startsWith('/') ? resolvedPath : `/${resolvedPath}`
    const cachedPath = resolveCanonicalPathFromCache(this, absolutePath)
    if (cachedPath)
      return cachedPath

    const metadataPath = this.metadataSnapshot
      ? calculateODataV2CanonicalPath(this.metadataSnapshot, absolutePath)
      : undefined
    const canonicalPath = metadataPath
      ? resolveCanonicalPathFromCache(this, metadataPath) ?? metadataPath
      : absolutePath
    if (canonicalPath !== absolutePath)
      rememberCanonicalPath(this, absolutePath, canonicalPath)
    return canonicalPath
  }

  /** Whether this model defaults V2 requests to canonical entity paths. */
  canonicalRequestsEnabled(): boolean {
    return this.canonicalRequestsValue
  }

  protected override canonicalizeRequestPath(path: string, canonicalRequest?: boolean): string {
    if (!(canonicalRequest ?? this.canonicalRequestsValue) || /^https?:\/\//i.test(path))
      return path
    const absolutePath = path.startsWith('/') ? path : `/${path}`
    return this.resolve(absolutePath, undefined, true) ?? path
  }

  /** ODataModel#_cacheSupported: the metadata URL has a `sap-context-token` and every initial annotation URI is cacheable. */
  protected override persistentMetadataCacheKey(): string | undefined {
    const url = this.metadataRequestUrl().href
    return hasODataContextToken(url) && areODataAnnotationsCacheable(this.annotationUris) ? url : undefined
  }

  protected override metadataRequestUrl(): URL {
    const url = new URL('$metadata', this.serviceUrl)
    this.metadataUrlParameters.forEach((value, name) => url.searchParams.set(name, value))
    return url
  }

  protected override get updateHttpMethod(): 'MERGE' {
    return 'MERGE'
  }

  /** SAP OData V2 JSON represents JavaScript dates and Edm.Time values with legacy wire literals. */
  protected override serializeRequestBody(body: unknown): string {
    return JSON.stringify(serializeODataV2JsonValue(body)) ?? 'null'
  }

  constructor(options: ODataV2ModelOptions) {
    super(options)
    this.setServiceUrlParameters(options.serviceUrlParams)
    this.tokenHandlingEnabled = options.tokenHandling !== false
    this.useBatchValue = options.useBatch !== false
    this.canonicalRequestsValue = options.canonicalRequests === true
    this.annotationUris = options.annotationURI == null
      ? []
      : Array.isArray(options.annotationURI)
        ? [...options.annotationURI]
        : [options.annotationURI as string]
    this.loadAnnotationsJoinedValue = options.loadAnnotationsJoined !== false
    this.skipMetadataAnnotationParsingValue = options.skipMetadataAnnotationParsing === true || options.ignoreAnnotationsFromMetadata === true
    for (const [name, value] of Object.entries(options.metadataUrlParams ?? {}))
      this.metadataUrlParameters.set(name, value)
    this.configureBindingModes(options.defaultBindingMode ?? 'OneWay', ['OneTime', 'OneWay', 'TwoWay'])
    this.defaultCountModeValue = ODataV2CountModes.Request
    this.setDefaultCountMode(options.defaultCountMode ?? ODataV2CountModes.Request)
    this.setHeaders(copyHeaderMap(options.headers))
    this.deferredGroupIds.add('changes')
    if (this.defaultUpdateGroupId !== 'changes')
      this.deferredGroupIds.add(this.defaultUpdateGroupId)
    this.changeGroups = { '*': { groupId: this.defaultUpdateGroupId } }
    this.refreshAfterChangeValue = options.refreshAfterChange !== false
    if (this.annotationUris.length)
      void this.annotationsLoaded().catch(() => undefined)
  }

  /** Set the handler that controls retries for 503 responses containing `Retry-After`. */
  setRetryAfterHandler(handler: ODataV2RetryAfterHandler | undefined): void {
    this.retryAfterHandler = handler
  }

  protected override async processResponse(url: URL, init: RequestInit, initialResponse: Response, modelEvents: boolean): Promise<Response> {
    let response = initialResponse
    while (response.status === 503 && response.headers.has('retry-after') && this.retryAfterHandler) {
      try {
        await this.waitForRetryAfter(response)
      }
      catch {
        // SAP passes the original 503 through the ordinary error path when its handler rejects.
        return response
      }

      if (init.signal?.aborted) {
        try {
          await response.body?.cancel()
        }
        catch {
          // Cancellation is best-effort after the retry delay has resolved.
        }
        throw new DOMException('The OData request was aborted while waiting for Retry-After.', 'AbortError')
      }

      try {
        await response.body?.cancel()
      }
      catch {
        // The response is no longer needed; retry even if its body could not be cancelled.
      }
      if (modelEvents)
        this.fireRequestSent(url, init)
      response = await this.performFetch(url, init)
    }
    return response
  }

  private waitForRetryAfter(response: Response): Promise<void> {
    if (this.retryAfterWait)
      return this.retryAfterWait

    const handler = this.retryAfterHandler
    const retryAfterHeader = response.headers.get('retry-after')
    if (!handler || !retryAfterHeader)
      return Promise.resolve()

    const retryAfterSeconds = Number.parseInt(retryAfterHeader)
    const retryError = Object.assign(new Error(`OData request failed (${response.status} ${response.statusText}).`), {
      retryAfter: Number.isNaN(retryAfterSeconds)
        ? new Date(retryAfterHeader)
        : new Date(Date.now() + retryAfterSeconds * 1000),
    }) as ODataV2RetryAfterError
    const wait = (async () => {
      const responseText = await response.clone().text()
      retryError.message = this.getErrorMessage(this.parseErrorPayload(responseText), response.status, response.statusText)
      await handler(retryError)
    })()
    this.retryAfterWait = wait
    void wait.then(
      () => {
        if (this.retryAfterWait === wait)
          this.retryAfterWait = undefined
      },
      () => {
        if (this.retryAfterWait === wait)
          this.retryAfterWait = undefined
      },
    )
    return wait
  }

  /** Replace the model-wide custom headers sent with OData V2 requests. */
  setHeaders(headers: Record<string, string> | null): void {
    const customHeaders: Record<string, string> = {}
    if (headers) {
      for (const [name, value] of Object.entries(headers)) {
        if (!isPrivateHeader(name))
          customHeaders[name] = String(value)
      }
    }

    this.customHeaders = customHeaders
    this.headers = { ...this.protocolHeaders, ...this.customHeaders }
  }

  /** Return a copy of the model-wide and protocol-managed OData V2 headers. */
  getHeaders(): Record<string, string> {
    const headers = { ...this.protocolHeaders, ...this.customHeaders }
    const csrfToken = this.getCurrentCsrfToken()
    if (csrfToken)
      headers['x-csrf-token'] = csrfToken
    return headers
  }

  /** Return the cached SAP security token and start a background fetch when none is available. */
  getSecurityToken(): string | undefined {
    const token = this.getCurrentCsrfToken()
    if (!token)
      void this.securityTokenAvailable().catch(() => undefined)
    return token
  }

  /** Resolve once the OData V2 service has provided a security token. */
  securityTokenAvailable(): Promise<string> {
    const token = this.getCurrentCsrfToken()
    return token ? Promise.resolve(token) : this.refreshCsrfToken()
  }

  /** Fetch a fresh SAP security token from the OData V2 service root. */
  refreshSecurityToken(): Promise<string> {
    return this.refreshCsrfToken()
  }

  /** Reload entity values that may have changed as a side effect of a service operation. */
  async requestSideEffects<T extends ODataEntity>(context: ODataContext<T>, parameters: ODataV2RequestSideEffectsOptions = {}): Promise<ODataListBinding[]> {
    for (const name of Object.keys(parameters)) {
      if (name !== 'groupId' && name !== 'urlParameters')
        throw new TypeError(`Parameter '${name}' is not supported by OData V2 requestSideEffects().`)
    }
    if (!(context instanceof ODataContextImpl) || !context.isAddressable || context.isTransient())
      throw new TypeError('OData V2 requestSideEffects() requires a persisted, addressable entity context.')

    const query = mergeQueryParameters(parameters.urlParameters)
    const expand = query instanceof URLSearchParams ? query.get('$expand') : undefined
    const getAffectedBindings = async (): Promise<ODataListBinding[]> => {
      const metadata = await this.getMetadata()
      const targetEntitySets = new Set<string>()
      for (const expandPath of (expand ?? '').split(',').map(path => path.trim()).filter(Boolean)) {
        let sourcePath = context.getPath()
        for (const navigation of expandPath.split('/').map(path => path.trim()).filter(Boolean)) {
          const info = parseODataV2NavigationInfo(metadata, sourcePath, navigation)
          if (!info?.targetEntitySet)
            break
          targetEntitySets.add(info.targetEntitySet)
          sourcePath = info.targetEntitySet
        }
      }

      return this.getRegisteredListBindings().filter(binding => [...targetEntitySets].some(entitySet => binding.isAffectedBy(entitySet)))
    }

    if (expand && parameters.groupId && parameters.groupId !== '$direct') {
      const affectedBindings = await getAffectedBindings()
      if (affectedBindings.some(binding => binding.hasPendingChanges()))
        throw new Error('Cannot refresh an OData list binding while it has transient entities.')

      // Queue the entity and expanded list reads before awaiting, so named and
      // automatic update groups serialize every follow-up GET in one $batch.
      const entityRequest = this.read<T>(context.getPath(), query, { groupId: parameters.groupId })
      const bindingRefreshes = affectedBindings.map(binding => binding.refresh(parameters.groupId))
      const [entity] = await Promise.all([entityRequest, Promise.all(bindingRefreshes)])
      if (!entity || typeof entity !== 'object' || Array.isArray(entity))
        throw new TypeError('The OData V2 side-effects response must contain an entity object.')
      this.mergeContextSideEffects(context, entity)
      return affectedBindings
    }

    const entity = await this.read<T>(context.getPath(), query, { groupId: parameters.groupId })
    if (!entity || typeof entity !== 'object' || Array.isArray(entity))
      throw new TypeError('The OData V2 side-effects response must contain an entity object.')
    this.mergeContextSideEffects(context, entity)

    if (!expand)
      return []

    const affectedBindings = await getAffectedBindings()
    await Promise.all(affectedBindings.map(binding => binding.refresh()))
    return affectedBindings
  }

  /** Enable or disable automatic CSRF-token acquisition, sending, and retry for future requests. */
  setTokenHandlingEnabled(enabled: boolean): void {
    this.tokenHandlingEnabled = Boolean(enabled)
  }

  /** Enable or disable `$batch` for subsequent OData V2 requests. */
  setUseBatch(useBatch: boolean): void {
    this.useBatchValue = Boolean(useBatch)
  }

  /** Replace the request groups that wait for `submitChanges()`. Defaults to `['changes']`. */
  setDeferredGroups(groupIds: readonly string[]): void {
    if (!Array.isArray(groupIds))
      throw new TypeError('OData V2 deferred groups must be provided as an array.')
    this.deferredGroupIds.clear()
    for (const groupId of groupIds)
      this.deferredGroupIds.add(String(groupId))
  }

  /** Return the current deferred request group IDs. */
  getDeferredGroups(): string[] {
    return [...this.deferredGroupIds]
  }

  /** @deprecated Since SAPUI5 1.32; use `setDeferredGroups()` instead. */
  setDeferredBatchGroups(groupIds: readonly string[]): void {
    this.setDeferredGroups(groupIds)
  }

  /** @deprecated Since SAPUI5 1.32; use `getDeferredGroups()` instead. */
  getDeferredBatchGroups(): string[] {
    return this.getDeferredGroups()
  }

  protected override shouldBatchRequest(_groupId: string): boolean {
    return this.useBatchValue
  }

  protected override shouldAutoSubmitBatchGroup(groupId: string): boolean {
    return super.shouldAutoSubmitBatchGroup(groupId) || !this.deferredGroupIds.has(groupId)
  }

  protected override requestHeaders(): Headers {
    const headers = super.requestHeaders()
    const csrfToken = this.getCurrentCsrfToken()
    if (this.tokenHandlingEnabled && csrfToken)
      headers.set('x-csrf-token', csrfToken)
    if (this.messageScopeValue === ODataMessageScope.BusinessObject
      && this.messageScopeSupportedValue
      && headers.get('sap-messages') !== 'transientOnly') {
      headers.set('sap-message-scope', this.messageScopeValue)
    }
    return headers
  }

  getRefreshAfterChange(): boolean {
    return this.refreshAfterChangeValue
  }

  setRefreshAfterChange(refreshAfterChange: boolean): void {
    this.refreshAfterChangeValue = Boolean(refreshAfterChange)
  }

  /** Set the default count strategy used by bindings created afterward. */
  setDefaultCountMode(countMode: ODataV2CountModeType): void {
    if (!isODataV2CountMode(countMode))
      throw new TypeError(`Invalid OData V2 count mode: ${String(countMode)}.`)
    this.defaultCountModeValue = countMode
  }

  /** Return the default count strategy for this model. */
  getDefaultCountMode(): ODataV2CountModeType {
    return this.defaultCountModeValue
  }

  override bindList<T extends ODataEntity = ODataEntity>(path: string, parameters: ODataListParameters = {}): ODataListBinding<T> {
    const countMode = parameters.countMode ?? (
      parameters.$count === false
        ? ODataV2CountModes.None
        : parameters.$count === true
          ? ODataV2CountModes.InlineRepeat
          : this.defaultCountModeValue
    )
    if (!isODataV2CountMode(countMode))
      throw new TypeError(`Invalid OData V2 count mode: ${String(countMode)}.`)
    return super.bindList<T>(path, { ...parameters, countMode })
  }

  override getMetadata(): Promise<string> {
    const request = super.getMetadata().then(
      (metadata) => {
        this.metadataSnapshot = metadata
        this.serviceMetadataSnapshot = parseODataV2ServiceMetadata(metadata)
        this.messageScopeSupportedValue = isODataV2MessageScopeSupported(this.serviceMetadataSnapshot)
        this.metadataLoadingFailed = false
        return metadata
      },
      (error: unknown) => {
        this.metadataLoadingFailed = true
        this.messageScopeSupportedValue = false
        throw error
      },
    )
    this.metadataLifecycleRequest ??= request
    this.metadataEventLifecycle ??= request
      .then(async () => {
        if (this.loadAnnotationsJoinedValue)
          await this.annotationsLoaded()
      })
      .then(() => {
        this.fireAnnotationEvent(this.metadataLoadedListeners, { metadata: this.serviceMetadataSnapshot })
      })
      .catch((cause: unknown) => {
        const failure = Array.isArray(cause) ? cause.find(item => item instanceof Error) ?? cause[0] : cause
        const error = (failure instanceof Error ? failure : new Error(String(failure))) as Error & {
          status?: number
          statusText?: string
          responseText?: string
          payload?: unknown
        }
        this.fireAnnotationEvent(this.metadataFailedListeners, {
          message: error.message,
          statusCode: error.status == null ? undefined : String(error.status),
          statusText: error.statusText,
          responseText: error.responseText ?? (typeof error.payload === 'string' ? error.payload : undefined),
        })
        throw cause
      })
    void this.metadataEventLifecycle.catch(() => undefined)
    return request
  }

  /** Return the parsed legacy V2 service metadata after it has loaded, as in SAP ODataModel. */
  getServiceMetadata(): ODataV2ServiceMetadata | undefined {
    return this.serviceMetadataSnapshot
  }

  override async requestKeyPropertiesByPath(path: string): Promise<ODataMessageKeyProperty[]> {
    if (!this.serviceMetadataSnapshot)
      await this.getMetadata()
    const entityType = findODataV2EntityTypeAtPath(this.serviceMetadataSnapshot, normalizeV2ContextPath(path))
    const key = metadataRecords(entityType?.key)[0]
    return metadataRecords(key?.propertyRef).flatMap((property) => {
      const name = metadataString(property.name)
      return name ? [{ alias: name, path: name }] : []
    })
  }

  /** Return a cached, read-only V2 metadata facade; its loaded() promise gates metadata access. */
  getMetaModel(): ODataV2MetaModel {
    if (!this.metaModelValue) {
      this.metaModelValue = new ODataV2MetaModel(async () => {
        await this.getMetadata()
        await this.annotationsLoaded()
        const metadata = this.serviceMetadataSnapshot
        if (!metadata)
          throw new Error('OData V2 service metadata could not be parsed.')
        return { metadata, annotations: this.getServiceAnnotations() }
      }, async (collectionPath, query) => {
        const payload = await this.read<{ results?: unknown }>(collectionPath, query, { groupId: '$direct' })
        if (!Array.isArray(payload?.results))
          throw new TypeError(`OData V2 code list '${collectionPath}' did not return a d.results collection.`)
        return payload.results
      }, () => this.getServiceAnnotations(), async (qualifiedPropertyNames) => {
        const request = `$metadata?sap-value-list=${[...qualifiedPropertyNames].sort().map(encodeURIComponent).join(',')}`
        const results = await this.addAnnotationUrl(request)
        const failure = results.find((result): result is Error => result instanceof Error)
        if (failure)
          throw failure
      })
      void this.metaModelValue.loaded().catch(() => undefined)
    }
    return this.metaModelValue
  }

  /** @internal */
  override async resolvePropertyType(context: ODataContext, path: string): Promise<ODataPropertyType | undefined> {
    const contextPath = context.isTransient()
      ? getTransientContextCollectionPath(context) ?? context.getPath()
      : context.getPath()
    const dataPath = `/${contextPath.replace(/^\/+|\/+$/g, '')}/${path.replace(/^\/+/, '')}`
    const metaModel = this.getMetaModel()
    await metaModel.loaded()
    const metaContext = metaModel.getMetaContext(dataPath)
    const property = metaContext?.getObject<Record<string, unknown>>()
    return property ? createODataV2PropertyTypeFromMetadata(property) : undefined
  }

  /** Resolve the initial metadata and annotation sources in constructor order, returning per-source errors. */
  annotationsLoaded(): Promise<ODataV2AnnotationLoadResult[]> {
    this.annotationLifecycleRequest ??= this.loadInitialAnnotations()
    return this.annotationLifecycleRequest
  }

  /** Load and merge additional annotation documents after the initial model annotations. */
  addAnnotationUrl(uri: string | readonly string[]): Promise<ODataV2AnnotationLoadResult[]> {
    const uris = typeof uri === 'string' ? [uri] : [...uri]
    if (uris.some(value => typeof value !== 'string' || value.length === 0))
      return Promise.reject(new TypeError('OData V2 annotation URLs must be non-empty strings.'))
    return this.addAnnotationSources(uris.map(value => this.requestAnnotationSource(value)))
  }

  /** Parse and merge additional annotation XML; optionally suppress only the loaded callback. */
  addAnnotationXML(xml: string, suppressEvents = false): Promise<ODataV2AnnotationLoadResult[]> {
    if (typeof xml !== 'string')
      return Promise.reject(new TypeError('OData V2 annotation XML must be a string.'))
    return this.addAnnotationSources([Promise.resolve({ type: 'xml', data: xml, xml, annotations: {} })], suppressEvents)
  }

  /** Return the merged SAP annotation map, or `null` until at least one annotation is available. */
  getServiceAnnotations(): ODataV2ServiceAnnotations | null {
    return Object.keys(this.serviceAnnotationsValue).length ? this.serviceAnnotationsValue : null
  }

  attachAnnotationsLoaded(handler: ODataV2AnnotationEventHandler, listener?: unknown): this
  attachAnnotationsLoaded(data: unknown, handler: ODataV2AnnotationEventHandler, listener?: unknown): this
  attachAnnotationsLoaded(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    this.attachAnnotationListener(this.annotationsLoadedListeners, dataOrHandler, handlerOrListener, listener)
    return this
  }

  detachAnnotationsLoaded(handler: ODataV2AnnotationEventHandler, listener?: unknown): this {
    this.detachAnnotationListener(this.annotationsLoadedListeners, handler, listener)
    return this
  }

  attachAnnotationsFailed(handler: ODataV2AnnotationEventHandler, listener?: unknown): this
  attachAnnotationsFailed(data: unknown, handler: ODataV2AnnotationEventHandler, listener?: unknown): this
  attachAnnotationsFailed(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    this.attachAnnotationListener(this.annotationsFailedListeners, dataOrHandler, handlerOrListener, listener)
    return this
  }

  detachAnnotationsFailed(handler: ODataV2AnnotationEventHandler, listener?: unknown): this {
    this.detachAnnotationListener(this.annotationsFailedListeners, handler, listener)
    return this
  }

  attachMetadataLoaded(handler: ODataV2MetadataEventHandler, listener?: unknown): this
  attachMetadataLoaded(data: unknown, handler: ODataV2MetadataEventHandler, listener?: unknown): this
  attachMetadataLoaded(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    this.attachAnnotationListener(this.metadataLoadedListeners, dataOrHandler, handlerOrListener, listener)
    return this
  }

  detachMetadataLoaded(handler: ODataV2MetadataEventHandler, listener?: unknown): this {
    this.detachAnnotationListener(this.metadataLoadedListeners, handler, listener)
    return this
  }

  attachMetadataFailed(handler: ODataV2MetadataEventHandler, listener?: unknown): this
  attachMetadataFailed(data: unknown, handler: ODataV2MetadataEventHandler, listener?: unknown): this
  attachMetadataFailed(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    this.attachAnnotationListener(this.metadataFailedListeners, dataOrHandler, handlerOrListener, listener)
    return this
  }

  detachMetadataFailed(handler: ODataV2MetadataEventHandler, listener?: unknown): this {
    this.detachAnnotationListener(this.metadataFailedListeners, handler, listener)
    return this
  }

  /** Attach to the SAP OData V2 event fired when a `$batch` request is sent. */
  attachBatchRequestSent(handler: ODataModelEventHandler, listener?: unknown): this
  attachBatchRequestSent(data: unknown, handler: ODataModelEventHandler, listener?: unknown): this
  attachBatchRequestSent(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    return this.attachModelEvent('batchRequestSent', dataOrHandler, handlerOrListener, listener)
  }

  detachBatchRequestSent(handler: ODataModelEventHandler, listener?: unknown): this {
    return this.detachModelEvent('batchRequestSent', handler, listener)
  }

  /** Attach to the SAP OData V2 event fired when a `$batch` request completes. */
  attachBatchRequestCompleted(handler: ODataModelEventHandler, listener?: unknown): this
  attachBatchRequestCompleted(data: unknown, handler: ODataModelEventHandler, listener?: unknown): this
  attachBatchRequestCompleted(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    return this.attachModelEvent('batchRequestCompleted', dataOrHandler, handlerOrListener, listener)
  }

  detachBatchRequestCompleted(handler: ODataModelEventHandler, listener?: unknown): this {
    return this.detachModelEvent('batchRequestCompleted', handler, listener)
  }

  /** Attach to the SAP OData V2 event fired when the `$batch` transport fails. */
  attachBatchRequestFailed(handler: ODataModelEventHandler, listener?: unknown): this
  attachBatchRequestFailed(data: unknown, handler: ODataModelEventHandler, listener?: unknown): this
  attachBatchRequestFailed(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    return this.attachModelEvent('batchRequestFailed', dataOrHandler, handlerOrListener, listener)
  }

  detachBatchRequestFailed(handler: ODataModelEventHandler, listener?: unknown): this {
    return this.detachModelEvent('batchRequestFailed', handler, listener)
  }

  private attachAnnotationListener(list: ODataV2AnnotationListener[], dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): void {
    const hasData = typeof dataOrHandler !== 'function'
    const handler = (hasData ? handlerOrListener : dataOrHandler) as ODataV2AnnotationEventHandler | undefined
    if (typeof handler !== 'function')
      throw new TypeError('An OData V2 model event listener function is required.')
    list.push({
      handler,
      data: hasData ? dataOrHandler : undefined,
      listener: hasData ? listener ?? this : handlerOrListener ?? this,
    })
  }

  private detachAnnotationListener(list: ODataV2AnnotationListener[], handler: ODataV2AnnotationEventHandler, listener?: unknown): void {
    const context = listener ?? this
    for (let index = list.length - 1; index >= 0; index--) {
      if (list[index]!.handler === handler && list[index]!.listener === context)
        list.splice(index, 1)
    }
  }

  private fireAnnotationEvent(list: ODataV2AnnotationListener[], parameters: ODataV2AnnotationEventParameters): void {
    const event: ODataV2AnnotationEvent = {
      getSource: () => this,
      getParameter: <T = unknown>(name: string) => parameters[name as keyof ODataV2AnnotationEventParameters] as T | undefined,
      getParameters: () => parameters,
    }
    for (const entry of [...list])
      entry.handler.call(entry.listener ?? this, event, entry.data)
  }

  private async requestAnnotationSource(uri: string, cacheKey?: string): Promise<ODataV2AnnotationSourceResult> {
    const cache = cacheKey ? getODataPersistentCache() : null
    const cached = cache ? await cache.get(cacheKey!) : undefined
    if (cached !== undefined)
      return { type: 'url', data: uri, xml: cached, annotations: {} }
    const sourceUrl = new URL(uri, this.serviceUrl)
    const headers = this.requestHeaders()
    headers.set('Accept', 'application/xml')
    let xml = ''
    try {
      const response = await this.sendRequest(sourceUrl, {
        method: 'GET',
        headers,
        credentials: this.credentials,
      })
      xml = await this.readResponseText(response)
      if (!response.ok) {
        const error = new Error(`OData V2 annotation request failed (${response.status} ${response.statusText}): ${xml}`) as Error & { status?: number, statusText?: string, responseText?: string }
        error.status = response.status
        error.statusText = response.statusText
        error.responseText = xml
        throw error
      }
      if (cache)
        void cache.set(cacheKey!, xml)
      return { type: 'url', data: uri, xml, annotations: {} }
    }
    catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      Object.assign(error, { source: { type: 'url', data: uri, xml } })
      throw error
    }
  }

  private async loadInitialAnnotations(): Promise<ODataV2AnnotationLoadResult[]> {
    this.serviceAnnotationsValue = {}
    const metadataResult = this.getMetadata().then(
      metadata => ({ metadata }),
      error => ({ error: error instanceof Error ? error : new Error(String(error)) }),
    )
    // The initial annotation sources are cached with the metadata (ODataModel#_getAnnotationCacheKey).
    const metadataCacheKey = this.persistentMetadataCacheKey()
    const sourceRequests = this.annotationUris.map(uri => this.requestAnnotationSource(uri, metadataCacheKey && `${metadataCacheKey}#annotations_${uri}`).then(
      source => ({ source }),
      error => ({ error: error instanceof Error ? error : new Error(String(error)) }),
    ))
    const [metadataState, externalResults] = await Promise.all([
      metadataResult,
      Promise.all(sourceRequests),
    ])
    const results: ODataV2AnnotationLoadResult[] = []
    const metadataError = 'error' in metadataState ? metadataState.error : undefined

    if (!this.skipMetadataAnnotationParsingValue) {
      if (metadataError) {
        Object.assign(metadataError, { source: { type: 'xml', data: '$metadata' } })
        results.push(metadataError)
      }
      else {
        try {
          const metadata = 'metadata' in metadataState ? metadataState.metadata : ''
          results.push({ type: 'xml', xml: metadata, annotations: parseODataV2ServiceAnnotations(metadata, this.serviceMetadataSnapshot) })
        }
        catch (cause) {
          results.push(cause instanceof Error ? cause : new Error(String(cause)))
        }
      }
    }

    for (const externalResult of externalResults) {
      if ('error' in externalResult) {
        results.push(externalResult.error)
      }
      else if (metadataError) {
        const source = externalResult.source
        const error = new Error(`Could not parse annotation URL before service metadata loaded: ${source.data}`)
        Object.assign(error, { source: { type: source.type, data: source.data, xml: source.xml } })
        results.push(error)
      }
      else {
        try {
          const source = externalResult.source
          source.annotations = parseODataV2ServiceAnnotations(source.xml, this.serviceMetadataSnapshot)
          results.push(source)
        }
        catch (cause) {
          results.push(cause instanceof Error ? cause : new Error(String(cause)))
        }
      }
    }

    for (const result of results) {
      if (!(result instanceof Error))
        mergeODataV2ServiceAnnotations(this.serviceAnnotationsValue, result.annotations)
    }

    const errors = results.filter((result): result is Error => result instanceof Error)
    const successes = results.length - errors.length
    if (errors.length) {
      const firstError = errors[0] as Error & { status?: number, statusText?: string, responseText?: string }
      this.fireAnnotationEvent(this.annotationsFailedListeners, {
        result: results,
        message: firstError.message,
        statusCode: firstError.status == null ? undefined : String(firstError.status),
        statusText: firstError.statusText,
        responseText: firstError.responseText,
      })
    }
    if (successes) {
      this.fireAnnotationEvent(this.annotationsLoadedListeners, { annotations: this.getServiceAnnotations(), result: results })
      return results
    }
    if (errors.length)
      throw results
    return results
  }

  private addAnnotationSources(sources: Promise<ODataV2AnnotationSourceResult>[], suppressLoadedEvent = false): Promise<ODataV2AnnotationLoadResult[]> {
    const previous = this.annotationMergeQueue
    const queued = previous.then(async () => {
      await this.annotationsLoaded().catch(() => undefined)
      await this.getMetadata()

      const results = await Promise.all(sources.map(async (sourceRequest) => {
        try {
          const source = await sourceRequest
          source.annotations = parseODataV2ServiceAnnotations(source.xml, this.serviceMetadataSnapshot)
          return source
        }
        catch (cause) {
          return cause instanceof Error ? cause : new Error(String(cause))
        }
      }))

      for (const result of results) {
        if (!(result instanceof Error))
          mergeODataV2ServiceAnnotations(this.serviceAnnotationsValue, result.annotations)
      }

      const errors = results.filter((result): result is Error => result instanceof Error)
      const successes = results.length - errors.length
      if (errors.length) {
        const firstError = errors[0] as Error & { status?: number, statusText?: string, responseText?: string }
        this.fireAnnotationEvent(this.annotationsFailedListeners, {
          result: results,
          message: firstError.message,
          statusCode: firstError.status == null ? undefined : String(firstError.status),
          statusText: firstError.statusText,
          responseText: firstError.responseText,
        })
      }
      if (successes && !suppressLoadedEvent)
        this.fireAnnotationEvent(this.annotationsLoadedListeners, { annotations: this.getServiceAnnotations(), result: results })
      if (!successes && errors.length)
        throw results
      return results
    })
    this.annotationMergeQueue = queued.then(() => undefined, () => undefined)
    return queued
  }

  /** Return this model's SAP V2 message scope. Defaults to `RequestedObjects`. */
  getMessageScope(): ODataMessageScope {
    return this.messageScopeValue
  }

  /** Set the SAP V2 message scope; `BusinessObject` is sent only when service metadata supports it. */
  setMessageScope(messageScope: ODataMessageScope): void {
    if (messageScope !== ODataMessageScope.RequestedObjects && messageScope !== ODataMessageScope.BusinessObject)
      throw new Error(`Unsupported message scope: ${String(messageScope)}`)
    this.messageScopeValue = messageScope
  }

  /** Load metadata if needed and report the EntityContainer `message-scope-supported` annotation. */
  messageScopeSupported(): Promise<boolean> {
    return this.metadataLoaded().then(() => this.messageScopeSupportedValue)
  }

  /**
   * Wait for service metadata. SAP's default mode stays pending after a load failure;
   * pass true to receive the failure as a rejected promise.
   */
  async metadataLoaded(rejectOnFailure = false): Promise<void> {
    const request = this.metadataLifecycleRequest ?? this.getMetadata()
    const loaded = request.then(() => undefined)
    if (!this.loadAnnotationsJoinedValue) {
      if (rejectOnFailure)
        return loaded
      return loaded.catch(() => new Promise<void>(() => {}))
    }

    if (rejectOnFailure) {
      await loaded
      await this.annotationsLoaded()
      return
    }
    const joined = Promise.all([loaded, this.annotationsLoaded()]).then(() => undefined)
    return joined.catch(() => loaded.catch(() => new Promise<void>(() => {})))
  }

  /**
   * Reload service metadata. This deprecated SAP API returns undefined before the
   * metadata lifecycle starts or while a request is already in flight.
   */
  refreshMetadata(): Promise<void> | undefined {
    if (!this.metadataLifecycleRequest || !this.invalidateMetadataCache())
      return undefined
    this.metadataLifecycleRequest = undefined
    this.metadataEventLifecycle = undefined
    this.metadataSnapshot = undefined
    this.serviceMetadataSnapshot = undefined
    this.metadataLoadingFailed = false
    this.messageScopeSupportedValue = false
    this.annotationLifecycleRequest = undefined
    this.serviceAnnotationsValue = {}
    return this.metadataLoaded(true)
  }

  /** Return whether the most recent service metadata request failed. */
  isMetadataLoadingFailed(): boolean {
    return this.metadataLoadingFailed
  }

  /** Return the canonical entity key from a V2 context, entity or URI. */
  getKey(value: string | ODataContext | ODataEntity | null | undefined): string | undefined {
    let uri: string | undefined
    if (typeof value === 'string') {
      uri = value
    }
    else if (value && typeof value === 'object') {
      const context = value as ODataContext & { getPath?: () => string }
      if (typeof context.getPath === 'function') {
        uri = context.getPath()
      }
      else {
        const metadata = (value as ODataEntity).__metadata as ODataEntity | undefined
        const identity = metadata?.uri ?? (value as ODataEntity)['@odata.id']
        if (typeof identity === 'string')
          uri = identity
      }
    }
    const key = uri && keyFromUri(uri)
    return key ? normalizeODataV2Key(key) : undefined
  }

  /** Create an SAP OData V2 entity key using the ordered EDM key metadata. */
  createKey(collection: string, keyProperties: Record<string, unknown>): string {
    const metadata = this.metadataSnapshot
    if (!metadata)
      throw new Error('OData V2 key creation requires loaded service metadata.')
    if (!collection.trim())
      throw new TypeError('An OData V2 collection name must not be empty.')
    if (!keyProperties || typeof keyProperties !== 'object')
      throw new TypeError('OData V2 key properties must be an object.')

    const cleanCollection = collection.replace(/^\/+|\/+$/g, '').replace(/[?#].*$/, '')
    const entitySet = cleanCollection.split('/').at(-1)?.split('(', 1)[0]
    const keyPropertiesMetadata = entitySet ? parseODataEntityKeyProperties(metadata, entitySet) : undefined
    if (!keyPropertiesMetadata)
      throw new Error(`Could not find entity type of collection "${collection}" in service metadata!`)

    const values = keyPropertiesMetadata.map(({ name, type }) => {
      if (!(name in keyProperties))
        throw new Error(`Key property "${name}" is missing in object!`)
      return { name, value: encodeURIComponent(formatODataV2KeyLiteral(keyProperties[name], type)) }
    })
    const predicate = values.length === 1
      ? values[0]!.value
      : values.map(({ name, value }) => `${name}=${value}`).join(',')
    return `${collection}(${predicate})`
  }

  /** Return the V2 ETag from an entity or an entity already present in a Vue binding. */
  getETag(entity: ODataEntity): string | null
  getETag(path?: string, context?: ODataContext, entity?: ODataEntity): string | null
  getETag(pathOrEntity?: string | ODataEntity, context?: ODataContext, entity?: ODataEntity): string | null {
    const value = pathOrEntity && typeof pathOrEntity === 'object'
      ? pathOrEntity
      : entity ?? this.getBoundObject(pathOrEntity ?? '', context)
    if (!value || typeof value !== 'object')
      return null
    const metadata = (value as ODataEntity).__metadata
    if (!metadata || typeof metadata !== 'object')
      return null
    const etag = (metadata as ODataEntity).etag
    return typeof etag === 'string' ? etag : null
  }

  /** Force already queued updates for an entity to use `If-Match: *` when submitted. */
  forceEntityUpdate(key: string): void {
    const entityKey = this.getKey(key)
    if (entityKey)
      this.forcePendingEntityUpdate(entityKey, path => this.getKey(path))
  }

  /** Read a V2 cache value; `includeExpandEntries=true` returns an independent value copy. */
  override getProperty<TValue = unknown>(path: string, context?: ODataContext, includeExpandEntries?: boolean): TValue {
    const value = super.getProperty<TValue>(path, context)
    if (includeExpandEntries !== true || value === null || typeof value !== 'object')
      return value
    return structuredClone(value)
  }

  /** Return the last server value in the loaded context cache, excluding local property edits. */
  getOriginalProperty<TValue = unknown>(path: string, context?: ODataContext): TValue {
    return this.getBoundOriginalObject(path, context) as TValue
  }

  /** @deprecated Since SAPUI5 1.24; use `getProperty()` instead. */
  getData<TValue = unknown>(path: string, context?: ODataContext, includeExpandEntries?: boolean): TValue {
    return this.getProperty<TValue>(path, context, includeExpandEntries)
  }

  /**
   * Create an SAP OData V2 binding context from loaded data, or load it through the callback form.
   * Without a callback this method never sends a request. Use `useODataContext()` for new Vue code.
   */
  createBindingContext<T extends ODataEntity = ODataEntity>(
    path: string,
    context?: ODataContext,
    parameters?: ODataV2BindingContextParameters,
    callback?: (context: ODataContext<T> | null) => void,
    reload?: boolean,
  ): ODataContext<T> | undefined | null
  createBindingContext<T extends ODataEntity = ODataEntity>(
    path: string,
    parameters?: ODataV2BindingContextParameters,
    callback?: (context: ODataContext<T> | null) => void,
    reload?: boolean,
  ): ODataContext<T> | undefined | null
  createBindingContext<T extends ODataEntity = ODataEntity>(
    path: string,
    callback?: (context: ODataContext<T> | null) => void,
    reload?: boolean,
  ): ODataContext<T> | undefined | null
  createBindingContext<T extends ODataEntity = ODataEntity>(
    path: string,
    reload?: boolean,
  ): ODataContext<T> | undefined | null
  createBindingContext<T extends ODataEntity = ODataEntity>(
    path: string,
    contextOrParametersOrCallback?: ODataContext | ODataV2BindingContextParameters | ((context: ODataContext<T> | null) => void) | boolean | null,
    parametersOrCallbackOrReload?: ODataV2BindingContextParameters | ((context: ODataContext<T> | null) => void) | boolean,
    callbackOrReload?: ((context: ODataContext<T> | null) => void) | boolean,
    reloadArgument?: boolean,
  ): ODataContext<T> | undefined | null {
    let parentContext: ODataContext | undefined
    let parameters: ODataV2BindingContextParameters | undefined
    let callback: ((context: ODataContext<T> | null) => void) | undefined
    let reload = reloadArgument

    if (contextOrParametersOrCallback instanceof ODataContextImpl) {
      parentContext = contextOrParametersOrCallback
      if (parametersOrCallbackOrReload && typeof parametersOrCallbackOrReload === 'object')
        parameters = parametersOrCallbackOrReload
      else if (typeof parametersOrCallbackOrReload === 'function')
        callback = parametersOrCallbackOrReload
      else if (typeof parametersOrCallbackOrReload === 'boolean')
        reload = parametersOrCallbackOrReload

      if (typeof callbackOrReload === 'function')
        callback = callbackOrReload
      else if (typeof callbackOrReload === 'boolean')
        reload = callbackOrReload
    }
    else {
      if (typeof contextOrParametersOrCallback === 'function')
        callback = contextOrParametersOrCallback
      else if (typeof contextOrParametersOrCallback === 'boolean')
        reload = contextOrParametersOrCallback
      else if (contextOrParametersOrCallback && typeof contextOrParametersOrCallback === 'object')
        parameters = contextOrParametersOrCallback

      if (parametersOrCallbackOrReload && typeof parametersOrCallbackOrReload === 'object') {
        parameters ??= parametersOrCallbackOrReload
      }
      else if (typeof parametersOrCallbackOrReload === 'function') {
        callback = parametersOrCallbackOrReload
      }
      else if (typeof parametersOrCallbackOrReload === 'boolean') {
        reload = parametersOrCallbackOrReload
      }

      if (typeof callbackOrReload === 'function')
        callback = callbackOrReload
      else if (typeof callbackOrReload === 'boolean')
        reload = callbackOrReload
    }

    const canonicalRequest = parameters?.canonicalRequest ?? this.canonicalRequestsValue
    const resolvedPath = this.resolve(path, parentContext, canonicalRequest)
    if (!resolvedPath) {
      callback?.(null)
      return null
    }

    const targetPath = normalizeV2ContextPath(resolvedPath)
    let contextValue = (this.bindingContexts.get(targetPath)
      ?? this.getRegisteredContexts().find(candidate => normalizeV2ContextPath(candidate.getPath()) === targetPath)) as ODataContext<T> | undefined
    const cachedObject = this.getProperty<unknown>(path, parentContext)
    const cachedEntity = cachedObject && typeof cachedObject === 'object' && !Array.isArray(cachedObject)
      ? cachedObject as ODataEntity
      : undefined
    if (!contextValue && cachedEntity) {
      contextValue = this.createContext<T>(resolvedPath, cachedEntity as T)
      this.cacheBindingContext(contextValue)
    }

    const hasQueryOptions = Boolean(parameters?.select?.trim() || parameters?.expand?.trim() || Object.keys(parameters?.custom ?? {}).length)
    const shouldReload = reload ?? (!contextValue || hasQueryOptions)
    if (!shouldReload) {
      if (contextValue)
        this.cacheBindingContext(contextValue)
      callback?.(contextValue ?? null)
      return contextValue ?? null
    }

    const preliminaryContext = parameters?.createPreliminaryContext
      ? contextValue ?? this.createContext<T>(resolvedPath, {} as T)
      : undefined
    if (preliminaryContext)
      this.cacheBindingContext(preliminaryContext)
    if (!callback)
      return preliminaryContext

    const query = new URLSearchParams()
    if (parameters?.select)
      query.set('$select', parameters.select)
    if (parameters?.expand)
      query.set('$expand', parameters.expand)
    for (const [name, value] of Object.entries(parameters?.custom ?? {})) {
      if (name.startsWith('$'))
        throw new TypeError(`Custom OData V2 query parameter names must not start with '$': ${name}`)
      query.set(name, value)
    }

    const groupId = parameters?.groupId ?? parameters?.batchGroupId
    void this.read<T>(resolvedPath, query, { groupId, canonicalRequest }).then((entity) => {
      if (!entity || typeof entity !== 'object' || Array.isArray(entity)) {
        callback(null)
        return
      }

      const entityKey = this.getKey(entity)
      const entityPath = entityKey ? `/${entityKey}` : resolvedPath
      const resultingContext = preliminaryContext ?? contextValue
      if (resultingContext) {
        if (resultingContext.isAddressable && resultingContext.getPath() !== entityPath)
          resultingContext.setPath(entityPath)
        this.mergeContextSideEffects(resultingContext, entity)
        this.cacheBindingContext(resultingContext)
        callback(resultingContext)
      }
      else {
        const createdContext = this.createContext<T>(entityPath, entity)
        this.cacheBindingContext(createdContext)
        callback(createdContext)
      }
    }, () => callback(null))

    return preliminaryContext
  }

  /** Read a loaded V2 entity copy, optionally projecting SAP `$select` and `$expand` paths. */
  getObject<TValue = unknown>(
    path: string,
    contextOrParameters?: ODataContext | ODataV2GetObjectOptions,
    parameters?: ODataV2GetObjectOptions,
  ): TValue | undefined {
    const context = contextOrParameters instanceof ODataContextImpl ? contextOrParameters : undefined
    const options = context ? parameters : contextOrParameters as ODataV2GetObjectOptions | undefined
    const resolvedPath = this.resolve(path, context) ?? path
    const value = this.getProperty<unknown>(path, context)
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return value as TValue | undefined

    const entity = value as ODataEntity
    const entityMetadata = entity.__metadata && typeof entity.__metadata === 'object'
      ? entity.__metadata as Record<string, unknown>
      : undefined
    if (!entityMetadata?.uri || !this.serviceMetadataSnapshot)
      return value as TValue

    const entityType = findODataV2EntityType(this.serviceMetadataSnapshot, metadataString(entityMetadata.type))
      ?? findODataV2EntityTypeAtPath(this.serviceMetadataSnapshot, resolvedPath)
    if (!entityType)
      return value as TValue

    const selectPaths = splitODataV2ObjectPaths(options?.select)
    const expandPaths = splitODataV2ObjectPaths(options?.expand)
    if (!options?.select && !options?.expand)
      return { ...entity } as TValue

    const project = (
      source: ODataEntity,
      type: ODataV2MetadataRecord,
      currentSelectPaths = selectPaths,
      currentExpandPaths = expandPaths,
    ): ODataEntity | undefined => {
      const properties = metadataRecords(type.property).map(property => metadataString(property.name)).filter((name): name is string => Boolean(name))
      const navigations = metadataRecords(type.navigationProperty).map(property => metadataString(property.name)).filter((name): name is string => Boolean(name))
      const selectedProperties = odataV2OwnNames(currentSelectPaths, properties)
      const sourceMetadata = source.__metadata && typeof source.__metadata === 'object'
        ? source.__metadata as Record<string, unknown>
        : undefined
      const result: ODataEntity = {}

      for (const property of selectedProperties) {
        if (source[property] !== undefined || sourceMetadata?.created)
          result[property] = source[property]
        else
          return undefined
      }
      if (source.__metadata)
        result.__metadata = source.__metadata

      const selectedNavigations = odataV2OwnNames(currentSelectPaths, navigations)
      const expandedNavigations = [...new Set(currentExpandPaths.map(segments => segments[0]!))]
        .filter(name => navigations.includes(name))
        .filter(name => !currentSelectPaths.length || currentSelectPaths.some(segments => segments[0] === name || segments[0] === '**'))
      const expanded = new Set(expandedNavigations)

      for (const navigation of expandedNavigations) {
        let navigationValue = source[navigation]
        if (navigationValue && typeof navigationValue === 'object' && !Array.isArray(navigationValue)) {
          const reference = (navigationValue as Record<string, unknown>).__ref
          const references = (navigationValue as Record<string, unknown>).__list
          if (typeof reference === 'string')
            navigationValue = this.resolveV2EntityReference(reference)
          else if (Array.isArray(references))
            navigationValue = references.map(item => typeof item === 'string' ? this.resolveV2EntityReference(item) : undefined)
        }

        if (navigationValue == null)
          continue

        const navigationType = findODataV2NavigationType(this.serviceMetadataSnapshot, type, navigation)
        const childSelectPaths = currentSelectPaths
          .filter(segments => segments[0] === navigation)
          .map(segments => segments.length > 1 ? segments.slice(1) : ['**'])
        const childExpandPaths = currentExpandPaths
          .filter(segments => segments.length > 1 && segments[0] === navigation)
          .map(segments => segments.slice(1))
        const projectChild = (child: unknown): ODataEntity | undefined => {
          if (!child || typeof child !== 'object' || Array.isArray(child))
            return undefined
          const childEntity = child as ODataEntity
          const childMetadata = childEntity.__metadata && typeof childEntity.__metadata === 'object'
            ? childEntity.__metadata as Record<string, unknown>
            : undefined
          const childType = findODataV2EntityType(this.serviceMetadataSnapshot, metadataString(childMetadata?.type)) ?? navigationType
          return childType ? project(childEntity, childType, childSelectPaths, childExpandPaths) : undefined
        }

        if (Array.isArray(navigationValue)) {
          const values = navigationValue.map(projectChild)
          if (values.includes(undefined))
            return undefined
          result[navigation] = values
        }
        else {
          const projected = projectChild(navigationValue)
          if (!projected)
            return undefined
          result[navigation] = projected
        }
      }

      const uri = metadataString(sourceMetadata?.uri)
      if (uri) {
        for (const navigation of selectedNavigations) {
          if (!expanded.has(navigation))
            result[navigation] = { __deferred: { uri: `${uri}/${navigation}` } }
        }
      }
      return result
    }

    return project(entity, entityType) as TValue | undefined
  }

  /** Mark loaded V2 entity-cache entries invalid for their next binding read. */
  invalidate(checkEntry?: ODataV2InvalidateEntryCheck): void {
    for (const context of this.getRegisteredContexts()) {
      if (!context.isAddressable || context.isTransient() === true)
        continue
      const entry = context.getObject<ODataEntity>()
      const metadata = entry?.__metadata
      if (!metadata || typeof metadata !== 'object')
        continue
      const key = context.getPath().replace(/^\/+/, '')
      if (!checkEntry || checkEntry(key, entry))
        this.markEntryInvalid(context, entry, metadata as Record<string, unknown>)
    }
  }

  /** Mark one loaded V2 entity invalid by canonical path, entity key, or Vue context. */
  invalidateEntry(value: string | ODataContext): void {
    const context = typeof value === 'string'
      ? this.getRegisteredContexts().find(candidate => this.matchesInvalidationPath(candidate, value))
      : value instanceof ODataContextImpl ? value : undefined
    if (!context || !context.isAddressable || context.isTransient() === true)
      return
    const entry = context.getObject<ODataEntity>()
    const metadata = entry?.__metadata
    if (metadata && typeof metadata === 'object')
      this.markEntryInvalid(context, entry, metadata as Record<string, unknown>)
  }

  /** Mark loaded V2 entries of the given fully qualified CSDL entity type invalid. */
  invalidateEntityType(entityType: string): void {
    for (const context of this.getRegisteredContexts()) {
      if (!context.isAddressable || context.isTransient() === true)
        continue
      const entry = context.getObject<ODataEntity>()
      const metadata = entry?.__metadata
      if (!metadata || typeof metadata !== 'object' || (metadata as Record<string, unknown>).type !== entityType)
        continue
      this.markEntryInvalid(context, entry, metadata as Record<string, unknown>)
    }
  }

  private markEntryInvalid(context: ODataContext, entry: ODataEntity, metadata: Record<string, unknown>): void {
    context.object.value = {
      ...entry,
      __metadata: { ...metadata, invalid: true },
    }
  }

  private resolveV2EntityReference(reference: string): ODataEntity | undefined {
    let normalized = reference.split(/[?#]/, 1)[0] ?? reference
    try {
      const url = new URL(reference, this.serviceUrl)
      const servicePath = this.serviceUrl.pathname.replace(/\/+$/, '')
      normalized = url.pathname.startsWith(`${servicePath}/`)
        ? url.pathname.slice(servicePath.length + 1)
        : url.pathname.replace(/^\/+/, '')
    }
    catch {
      normalized = normalized.replace(/^\/+/, '')
    }

    const context = this.getRegisteredContexts().find((candidate) => {
      const contextPath = candidate.getPath().replace(/^\/+/, '')
      return contextPath === normalized || contextPath.endsWith(`/${normalized}`)
    })
    return context?.getObject<ODataEntity>() ?? this.getProperty<ODataEntity>(`/${normalized}`)
  }

  private matchesInvalidationPath(context: ODataContext, value: string): boolean {
    const targetPath = this.normalizeInvalidationPath(value)
    if (!targetPath)
      return false
    const contextPath = this.normalizeInvalidationPath(context.getPath())
    if (!contextPath)
      return false
    return contextPath === targetPath || contextPath.endsWith(`/${targetPath}`)
  }

  private normalizeInvalidationPath(value: string): string | undefined {
    const candidate = value.trim()
    if (!candidate)
      return undefined
    let pathname = candidate.split(/[?#]/, 1)[0] ?? ''
    try {
      const isAbsoluteUrl = /^[a-z][a-z\d+.-]*:/i.test(candidate)
      const url = new URL(candidate, this.serviceUrl)
      if (isAbsoluteUrl && url.origin !== this.serviceUrl.origin)
        return undefined
      pathname = url.pathname
    }
    catch {
      // SAP also accepts a plain entity key without a URL.
    }

    const serviceRoot = this.serviceUrl.pathname.replace(/\/+$/, '')
    if (serviceRoot && pathname.startsWith(`${serviceRoot}/`))
      pathname = pathname.slice(serviceRoot.length + 1)
    else
      pathname = pathname.replace(/^\/+/, '')
    pathname = pathname.replace(/\/+$/, '')
    try {
      return decodeURIComponent(pathname)
    }
    catch {
      return pathname
    }
  }

  protected override async afterSuccessfulWrite(path: string, refreshAfterChange?: boolean): Promise<void> {
    if (refreshAfterChange ?? this.refreshAfterChangeValue)
      await this.refreshAffectedBindings(path)
  }

  /**
   * Create a local transient entity and queue its POST in a V2 change group.
   * Without a `created` callback, the Vue context is available immediately;
   * with the SAP callback form, wait for metadata and receive it asynchronously.
   * In either form, await context.created() after submitChanges() to observe persistence.
   * Deep create requires loaded metadata, a transient non-inactive parent, and a collection
   * navigation path; only the context and properties options are supported in that case.
   */
  createEntry<T extends ODataEntity = ODataEntity>(
    path: string,
    parameters: ODataV2CreateEntryOptions<T> & { created: (context: ODataContext<T>) => void },
  ): undefined
  createEntry<T extends ODataEntity = ODataEntity>(
    path: string,
    parameters?: ODataV2CreateEntryOptions<T> & { created?: undefined },
  ): ODataContext<T>
  createEntry<T extends ODataEntity = ODataEntity>(
    path: string,
    parameters: ODataV2CreateEntryOptions<T>,
  ): ODataContext<T> | undefined
  createEntry<T extends ODataEntity = ODataEntity>(
    path: string,
    parameters: ODataV2CreateEntryOptions<T> = {},
  ): ODataContext<T> | undefined {
    const inputPath = path.trim()
    const isAbsolutePath = inputPath.startsWith('/')
    const relativeCollectionPath = inputPath.replace(/^\/+|\/+$/g, '')
    if (!relativeCollectionPath || relativeCollectionPath.includes('?') || relativeCollectionPath.includes('#'))
      throw new TypeError('An OData V2 createEntry path must identify a collection without query or fragment.')

    const parentContext = isAbsolutePath ? undefined : parameters.context
    if (parentContext?.isTransient() === true) {
      const unsupportedParameter = Object.keys(parameters).find(key => key !== 'context' && key !== 'properties')
      if (unsupportedParameter)
        throw new Error(`deep create, unsupported parameter: ${unsupportedParameter}`)
      if (parentContext.isInactive())
        throw new Error('deep create, context must not be inactive')

      const metadata = this.metadataSnapshot
      if (!metadata)
        throw new Error('OData V2 deep create requires loaded service metadata.')
      const sourceCollectionPath = getTransientContextCollectionPath(parentContext)
        ?? parentContext.getPath().replace(/\/+\$ui5-vue-[^/]+$/, '')
      const navigation = parseODataV2NavigationInfo(metadata, sourceCollectionPath, relativeCollectionPath)
      if (!navigation?.targetEntitySet) {
        const entityType = navigation?.sourceEntityTypeName ?? 'the transient parent entity type'
        throw new Error(`Cannot create entity; path '${relativeCollectionPath}' is not a navigation property of '${entityType}'`)
      }
      if (!navigation.collection)
        throw new Error(`Cannot create entity; deep create on navigation property '${relativeCollectionPath}' with single cardinality is not supported`)

      const initialData = Array.isArray(parameters.properties)
        ? Object.fromEntries(parameters.properties.map(property => [property, undefined])) as Partial<T>
        : parameters.properties ?? {}
      const childPath = `${parentContext.getPath().replace(/\/+$/, '')}/${relativeCollectionPath}/$ui5-vue-deep-${++transientDeepCreateSequence}`
      const context = new ODataContextImpl<T>(childPath, { ...initialData } as T, false, true, async (target, deleteOptions) => {
        if (target.isTransient()) {
          removeDeepCreateChild(target)
          target.rejectCreation(new DOMException('The transient OData entity was cancelled before creation.', 'AbortError'))
          return
        }
        if (!target.isAddressable)
          throw new TypeError('The OData context has no service entity identity and cannot be deleted.')
        await this.delete(target.path, {
          ...deleteOptions,
          groupId: deleteOptions.groupId ?? this.defaultUpdateGroupId,
        })
        removeDeepCreateChild(target)
      })
      addDeepCreateChild(parentContext, context, relativeCollectionPath, navigation.targetEntitySet, metadata)
      this.createdEntries.add(context)
      return context
    }
    if (parentContext && !parentContext.isAddressable)
      throw new TypeError('A relative createEntry path requires an addressable parent context.')
    const parentPath = parentContext?.getPath().replace(/^\/+|\/+$/g, '')
    if (parentContext && !parentPath)
      throw new TypeError('A relative createEntry path requires a parent context with a path.')
    const collectionPath = [parentPath, relativeCollectionPath].filter(Boolean).join('/')

    const { properties, context: _context, expand: expandParameter, batchGroupId, urlParameters, created, success, error, ...operationOptions } = parameters
    const expand = expandParameter?.trim() || undefined
    const groupId = operationOptions.groupId ?? batchGroupId
    if (expand && (!this.useBatchValue || (groupId ?? this.defaultUpdateGroupId) === '$direct'))
      throw new Error('The expand parameter is only supported if batch mode is used.')
    const createContext = (): ODataContext<T> => {
      const initialData = Array.isArray(properties)
        ? Object.fromEntries(properties.map(property => [property, undefined])) as Partial<T>
        : properties ?? {}
      const query = mergeQueryParameters(operationOptions.query, urlParameters)
      const binding = this.bindList<T>(collectionPath)
      const context = binding.create(initialData, {
        ...operationOptions,
        expand,
        groupId,
        query,
        onSuccess: success ? (data, response) => success(data as T, response as ODataV2CreateEntryResponse) : undefined,
        onError: error,
      })
      this.createdEntries.add(context)
      return context
    }

    if (created) {
      // SAP's callback overload returns no context until metadata has loaded.
      // Route metadata failures to the existing operation error callback because
      // the Vue model does not expose SAP's model-level requestFailed event.
      void this.getMetadata().then(
        () => {
          let context: ODataContext<T>
          try {
            context = createContext()
          }
          catch (cause) {
            error?.(cause instanceof Error ? cause : new Error(String(cause)))
            return
          }
          created(context)
        },
        (cause: unknown) => error?.(cause instanceof Error ? cause : new Error(String(cause))),
      )
      return undefined
    }

    return createContext()
  }

  /**
   * Cancel a transient entry created by createEntry().
   * @deprecated Use ODataContext.delete() to cancel the transient entry.
   */
  deleteCreatedEntry(context?: ODataContext): void {
    if (context && this.createdEntries.has(context) && context.isTransient() === true) {
      this.createdEntries.delete(context)
      void context.delete().catch(() => undefined)
    }
  }

  /** Configure the deferred group and change-set rules for V2 property updates by entity type. */
  setChangeGroups(groups: Record<string, ODataV2ChangeGroupDefinition>): void {
    this.changeGroups = groups
  }

  /** Return V2 property-update group rules keyed by fully qualified entity type, or `*`. */
  getChangeGroups(): Record<string, ODataV2ChangeGroupDefinition> {
    return this.changeGroups
  }

  /** @deprecated Since SAPUI5 1.32; use `setChangeGroups()` instead. */
  setChangeBatchGroups(groups: Record<string, ODataV2ChangeBatchGroupDefinition>): void {
    for (const definition of Object.values(groups)) {
      const group = definition as ODataV2ChangeBatchGroupDefinition & ODataV2ChangeGroupDefinition
      group.groupId = group.batchGroupId
    }
    this.setChangeGroups(groups as unknown as Record<string, ODataV2ChangeGroupDefinition>)
  }

  /** @deprecated Since SAPUI5 1.36; use `getChangeGroups()` instead. */
  getChangeBatchGroups(): Record<string, ODataV2ChangeGroupDefinition> {
    return this.getChangeGroups()
  }

  /** Return a detached map of queued entity deltas and active transient creates, keyed by their V2 entity path. */
  getPendingChanges(): Record<string, ODataEntity> {
    return this.getPendingChangesSnapshot(path => this.getKey(path))
  }

  /** Whether an OData V2 HTTP request is currently in flight. Deferred changes are reported by `hasPendingChanges()`. */
  hasPendingRequests(): boolean {
    return this.hasActiveRequests()
  }

  override getPropertyUpdateOptions(context: ODataContext): Pick<ODataOperationOptions, 'groupId' | 'changeSetId'> {
    const metadata = context.getProperty('__metadata') as ODataEntity | undefined
    const entityType = typeof metadata?.type === 'string' ? metadata.type : undefined
    const definition = (entityType && this.changeGroups[entityType]) ?? this.changeGroups['*']
    if (!definition)
      return { groupId: this.defaultUpdateGroupId }
    return {
      groupId: definition.groupId,
      ...(definition.single
        ? { changeSetId: `single-${++this.singleChangeSetSequence}` }
        : definition.changeSetId !== undefined ? { changeSetId: definition.changeSetId } : {}),
    }
  }

  /** Submit deferred V2 requests; without a group, flush every pending deferred group. */
  async submitChanges(options: ODataSubmitChangesOptions = {}): Promise<void> {
    const groups = options.groupId
      ? this.deferredGroupIds.has(options.groupId) ? [options.groupId] : []
      : this.pendingGroupIds().filter(groupId => this.deferredGroupIds.has(groupId))
    await Promise.all(groups.map(groupId => this.submitBatch(groupId)))
  }

  /** SAP OData V2 function-import API. String arguments must use OData literal syntax, for example `"'Hardware'"`. */
  callFunction<TResult = unknown>(path: string, parameters?: ODataQueryParameters, options: ODataFunctionOptions = {}): Promise<TResult | undefined> {
    return this.executeFunction<TResult>(path, parameters, options)
  }

  /** Read Common.DraftRoot function-import mappings from the loaded V2 service metadata. */
  async getDraftActions(entitySet: string): Promise<ODataDraftActions | undefined> {
    return parseODataDraftActions(await this.getMetadata(), entitySet)
  }

  /** Create a new RAP draft using the standard V2 POST-to-entity-set flow. */
  async createDraft<T extends ODataEntity>(entitySet: string, properties: Partial<T> = {}, options: ODataDraftCreateOptions = {}): Promise<ODataContext<T>> {
    if (options.newAction)
      return this.createDraftWithNewAction<T>(entitySet, properties as Record<string, unknown>, options)
    const { keyProperties: _keyProperties, propertyTypes: _propertyTypes, newAction: _newAction, ...requestOptions } = options
    const context = this.createEntry<T>(entitySet, {
      ...requestOptions,
      groupId: requestOptions.groupId ?? '$direct',
      properties,
    })
    await context.created()
    if (context.getProperty('IsActiveEntity') === true)
      throw new Error(`OData V2 draft creation for "${entitySet}" returned an active entity.`)
    return context
  }

  /** Create a V2 RAP draft through the unbound FunctionImport declared by Common.DraftRoot.NewAction. */
  async createDraftWithNewAction<T extends ODataEntity>(entitySet: string, parameters: Record<string, unknown>, options: ODataDraftNewActionOptions = {}): Promise<ODataContext<T>> {
    const metadata = await this.getMetadata()
    const actionReference = options.newAction ?? (await this.getDraftActions(entitySet))?.newAction
    if (!actionReference)
      throw new Error(`No OData V2 DraftRoot NewAction is configured or declared for entity set "${entitySet}".`)
    const declaration = parseODataV2DraftFunctionImport(metadata, entitySet, actionReference, true)
    if (!declaration)
      throw new Error(`The OData V2 draft NewAction function import "${actionReference}" is missing from metadata.`)
    const values: Record<string, string | number | boolean | null | undefined> = {}
    for (const parameter of declaration.parameters) {
      const value = parameters[parameter.name]
      if (value === undefined) {
        if (!parameter.nullable)
          throw new TypeError(`The OData V2 draft NewAction "${declaration.name}" requires parameter "${parameter.name}".`)
        continue
      }
      values[parameter.name] = formatODataV2FunctionParameter(value, parameter.type)
    }
    const { keyProperties, propertyTypes, newAction: _newAction, defaultValues: _defaultValues, parameterContext: _parameterContext, loadServiceDefaults: _loadServiceDefaults, ...requestOptions } = options
    const entity = await this.callFunction<T>(`/${declaration.name}`, values, {
      ...requestOptions,
      method: declaration.method,
      groupId: requestOptions.groupId ?? '$direct',
    })
    if (!entity || typeof entity !== 'object')
      throw new Error(`OData V2 draft NewAction "${declaration.name}" returned no entity representation.`)
    if (entity.IsActiveEntity === true)
      throw new Error(`OData V2 draft NewAction "${declaration.name}" returned an active entity.`)
    const path = this.draftEntityPath(entitySet, entity, metadata, keyProperties, propertyTypes)
    return this.createContext(path, entity)
  }

  /** Enter draft mode using the entity set's V2 DraftRoot EditAction function import. */
  async editDraft<T extends ODataEntity>(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<T | undefined> {
    return this.invokeDraftFunction<T>(entityPath, entitySet, 'edit', options)
  }

  /** Activate (publish) a V2 draft using its DraftRoot ActivationAction function import. */
  async activateDraft<T extends ODataEntity>(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<T | undefined> {
    return this.invokeDraftFunction<T>(entityPath, entitySet, 'activate', options)
  }

  /** Run the DraftRoot PreparationAction before activation when the service declares one. */
  async prepareDraft<T extends ODataEntity>(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<T | undefined> {
    return this.invokeDraftFunction<T>(entityPath, entitySet, 'prepare', options)
  }

  /** Discard a V2 draft through a declared DiscardAction, or DELETE the draft entity when omitted. */
  async discardDraft(entityPath: string, entitySet: string, options: ODataDraftOperationOptions = {}): Promise<void> {
    const actions = { ...(await this.getDraftActions(entitySet)), ...options.actions }
    if (actions.discard) {
      await this.invokeDraftFunction(entityPath, entitySet, 'discard', { ...options, actions })
      return
    }
    const { actions: _actions, preserveChanges: _preserveChanges, sideEffectsQualifier: _sideEffectsQualifier, ...requestOptions } = options
    await this.delete(entityPath, requestOptions)
  }

  /** Update the session context after a V2 function import without adding V4-only key predicates. */
  updateDraftContext(context: ODataContext, isActive: boolean, entity?: ODataEntity): void {
    const nextEntity = entity ? { ...entity } : { ...context.object.value }
    nextEntity.IsActiveEntity = isActive
    context.object.value = nextEntity
    const metadata = nextEntity.__metadata as ODataEntity | undefined
    const uri = metadata?.uri
    if (typeof uri === 'string') {
      try {
        const service = new URL(this.getServiceUrl())
        const identity = new URL(uri, service)
        const servicePath = service.pathname.replace(/\/+$/, '')
        if (identity.origin === service.origin && identity.pathname.startsWith(`${servicePath}/`)) {
          const entityPath = identity.pathname.slice(servicePath.length)
          context.setPath(`${entityPath.startsWith('/') ? entityPath : `/${entityPath}`}${identity.search}`)
        }
      }
      catch {
        // Preserve the current path when the V2 response has no usable canonical identity.
      }
    }
  }

  private async invokeDraftFunction<T extends ODataEntity>(entityPath: string, entitySet: string, kind: ODataDraftAction, options: ODataDraftOperationOptions): Promise<T | undefined> {
    const actions = { ...(await this.getDraftActions(entitySet)), ...options.actions }
    const action = actions[kind]
    if (!action)
      throw new Error(`No OData V2 draft ${kind} function import is configured or declared for entity set "${entitySet}".`)
    const metadata = await this.getMetadata()
    const declaration = parseODataV2DraftFunctionImport(metadata, entitySet, action)
    if (!declaration)
      throw new Error(`The OData V2 draft ${kind} function import "${action}" is missing from metadata or is not declared for entity set "${entitySet}".`)
    const loadedEntity = this.getObject<Record<string, unknown>>(entityPath)
    const entity = loadedEntity ?? await this.read<T>(entityPath)
    const context = this.createContext<T>(entityPath, entity as T)

    const { actions: _actions, preserveChanges = true, sideEffectsQualifier = '', ...requestOptions } = options
    const parameters: Record<string, string | number | boolean | null | undefined> = {}
    for (const parameter of declaration.parameters) {
      let value = entity[parameter.name]
      if (value === undefined && parameter.name === 'PreserveChanges')
        value = preserveChanges
      if (value === undefined && parameter.name === 'SideEffectsQualifier')
        value = sideEffectsQualifier
      if (value === undefined) {
        if (!parameter.nullable)
          throw new TypeError(`The OData V2 draft ${kind} function import "${declaration.name}" requires parameter "${parameter.name}".`)
        continue
      }
      parameters[parameter.name] = formatODataV2FunctionParameter(value, parameter.type)
    }

    const result = await this.callFunction<T>(`/${declaration.name}`, parameters, {
      ...requestOptions,
      method: declaration.method,
      groupId: requestOptions.groupId ?? '$direct',
    })
    if (result && typeof result === 'object') {
      context.object.value = result
      const identity = (result as ODataEntity).__metadata as ODataEntity | undefined
      const uri = identity?.uri
      if (typeof uri === 'string') {
        try {
          const url = new URL(uri, this.getServiceUrl())
          const service = new URL(this.getServiceUrl())
          if (url.origin === service.origin && url.pathname.startsWith(service.pathname))
            context.setPath(url.pathname.slice(service.pathname.length).replace(/^\/+/, '') + url.search)
        }
        catch {
          // Keep the existing context path if the service returned a non-URL identity.
        }
      }
    }
    return result
  }

  private draftEntityPath<T extends ODataEntity>(entitySet: string, entity: T, metadata: string, explicitKeyProperties?: string[], propertyTypes?: Record<string, string>): string {
    const uri = (entity.__metadata as ODataEntity | undefined)?.uri
    if (typeof uri === 'string') {
      try {
        const service = new URL(this.getServiceUrl())
        const identity = new URL(uri, service)
        if (identity.origin === service.origin && identity.pathname.startsWith(service.pathname))
          return identity.pathname.slice(service.pathname.length).replace(/^\/+/, '') + identity.search
      }
      catch {
        // Fall through to CSDL key construction when the response identity is not a URL.
      }
    }
    const suppliedKeys = explicitKeyProperties?.map(name => ({ name, type: propertyTypes?.[name] }))
    const keyProperties = suppliedKeys ?? parseODataEntityKeyProperties(metadata, entitySet)
    if (!keyProperties)
      throw new Error(`OData V2 draft creation for "${entitySet}" requires a response identity or key metadata.`)
    const predicates = keyProperties.map(({ name, type }) => {
      const value = entity[name]
      if (value === undefined || value === null)
        throw new TypeError(`The OData V2 draft response is missing key property "${name}".`)
      return `${name}=${formatODataV2FunctionParameter(value, type)}`
    })
    return `${entitySet.replace(/^\/+|\/+$/g, '')}(${predicates.join(',')})`
  }

  protected override buildListUrl(path: string, start: number, length: number, parameters: ODataListParameters, continuationLink?: string): URL {
    if (continuationLink)
      return this.buildContinuationUrl(continuationLink)
    const url = super.buildListUrl(path, start, length, parameters)
    for (const [name, value] of Object.entries(parameters.custom ?? {})) {
      if (!name.startsWith('$'))
        url.searchParams.set(name, value)
    }
    const countMode = parameters.$count === false
      ? ODataV2CountModes.None
      : parameters.$count === true && parameters.countMode === undefined
        ? ODataV2CountModes.InlineRepeat
        : parameters.countMode ?? this.defaultCountModeValue
    if (countMode === ODataV2CountModes.Inline || countMode === ODataV2CountModes.InlineRepeat || countMode === ODataV2CountModes.Both)
      url.searchParams.set('$inlinecount', 'allpages')
    url.searchParams.set('$format', 'json')
    return url
  }

  protected override parseListResponse<T extends ODataEntity>(payload: unknown): { items: T[], count?: number, nextLink?: string } {
    const collection = payload as ODataV2Collection<T>
    if (!collection?.d || !Array.isArray(collection.d.results))
      throw new TypeError('The OData V2 response must contain d.results.')
    const count = collection.d.__count === undefined ? undefined : Number(collection.d.__count)
    return {
      items: collection.d.results,
      count: Number.isFinite(count) ? count : undefined,
      nextLink: collection.d.__next,
    }
  }
}

function mergeQueryParameters(...sources: Array<ODataQueryParameters | undefined>): ODataQueryParameters | undefined {
  const query = new URLSearchParams()
  for (const source of sources) {
    if (source instanceof URLSearchParams) {
      source.forEach((value, name) => query.set(name, value))
      continue
    }
    if (source) {
      for (const [name, value] of Object.entries(source)) {
        if (value !== undefined && value !== null)
          query.set(name, String(value))
      }
    }
  }
  return query.size ? query : undefined
}

function formatODataV2FunctionParameter(value: unknown, type?: string): string | number | boolean | null | undefined {
  if (value === null || value === undefined)
    return value
  const text = String(value)
  if (type === 'Edm.String')
    return String.fromCharCode(39) + text.replace(/'/g, String.fromCharCode(39).repeat(2)) + String.fromCharCode(39)
  if (type === 'Edm.Guid')
    return `guid'${text}'`
  if (type === 'Edm.DateTime')
    return `datetime'${text}'`
  if (type === 'Edm.DateTimeOffset')
    return `datetimeoffset'${text}'`
  if (type === 'Edm.Time')
    return `time'${text}'`
  if (type === 'Edm.Binary')
    return `binary'${text}'`
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : text
}

export function createODataV2Model(options: ODataV2ModelOptions): ODataV2Model {
  return new ODataV2Model(options)
}

/** Vue setup state for SAP OData V2 RAP draft edit, prepare, activate, and discard flows. */
export function useODataV2DraftSession<T extends ODataEntity>(
  model: ODataV2Model,
  initialContext: ODataContext<T>,
  entitySet: string,
  options: ODataDraftSessionOptions = {},
): ODataDraftSession<T> {
  return useODataDraftSessionForModel(model, initialContext, entitySet, options)
}
