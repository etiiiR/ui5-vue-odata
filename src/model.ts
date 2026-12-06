import type { ComputedRef, Ref, ShallowRef, WritableComputedRef } from 'vue'
import type { ODataBatchRequest } from './batch'
import type { ODataV2CountMode } from './countMode'
import type { ODataMessage, ODataMessageSeverity } from './messages'
import { computed, getCurrentScope, isRef, onScopeDispose, ref, shallowReactive, shallowRef, triggerRef, watch } from 'vue'
import { deserializeODataBatch, odataSearch, serializeODataBatch } from './batch'
import { clearCanonicalPathsForCollection, completeDeepCreateChildren, failDeepCreateChildren, rejectDeepCreateChildren, rememberBoundCollectionPath, rememberCanonicalPath, setTransientContextCollectionPath, updateDeepCreateParent } from './contextInternals'
import { buildODataEntityPath, parseODataEntityKeyProperties } from './draft'
import { parseODataResponseMessages } from './messages'
import { getODataPersistentCache } from './metadataCache'
import { getODataV4MetaPath, getODataV4PathReductions, parseODataV4EntityContainerName } from './v4Metadata'

export type ODataEntity = Record<string, unknown>
export type ODataProtocolVersion = '2.0' | '4.0'
export type ODataBindingMode = 'OneTime' | 'OneWay' | 'TwoWay'

export interface ODataModelOptions {
  serviceUrl: string
  /** Default property-binding mode. V2 defaults to OneWay; V4 defaults to TwoWay unless shared requests are enabled. */
  defaultBindingMode?: ODataBindingMode
  headers?: HeadersInit
  credentials?: RequestCredentials
  fetch?: typeof globalThis.fetch
  csrfToken?: string
  sapParams?: Record<string, string | number> | URLSearchParams
  updateGroupId?: string
  /** OData V2: refresh affected active bindings after successful change operations (defaults to true). */
  refreshAfterChange?: boolean
}

export interface ODataOperationOptions {
  headers?: HeadersInit
  signal?: AbortSignal
  etag?: string
  /** Combine compatible queued V4 PATCH operations targeting the same entity. */
  coalesce?: boolean
  groupId?: string
  /** OData V2: override the model's canonical request path setting for this operation. */
  canonicalRequest?: boolean
  query?: ODataQueryParameters
  /** OData V2 change-set identity for a queued write; ignored by V4 models. */
  changeSetId?: string
  /** OData V2: override the model's refresh-after-change setting for this write. */
  refreshAfterChange?: boolean
}

/** Vue-compatible subset of SAP `sap.ui.model.SimpleType` for an OData property binding. */
export interface ODataPropertyType {
  formatValue: (value: unknown, targetType: string) => unknown | PromiseLike<unknown>
  parseValue: (value: unknown, sourceType: string) => unknown | PromiseLike<unknown>
  validateValue: (value: unknown) => void | PromiseLike<void>
  getModelFormat?: () => {
    format: (value: unknown) => unknown
    parse: (value: unknown) => unknown
  }
}

export type ODataPropertyFormatter = (value: unknown) => unknown | PromiseLike<unknown>

export interface ODataBatchGroupState {
  queued: number
  inFlight: number
}

export interface ODataPropertyBindingParameters extends ODataOperationOptions {
  /** Use the bound entity's current ETag when the write has no explicit If-Match. */
  useContextEtag?: boolean
  mode?: ODataBindingMode
  type?: ODataPropertyType
  internalType?: string
  formatter?: ODataPropertyFormatter
}

/** A queued write discarded by resetChanges before it reached the service. */
export class ODataBatchResetError extends Error {
  constructor(readonly groupId: string) {
    super(`Pending OData changes in group "${groupId}" were reset.`)
    this.name = 'ODataBatchResetError'
  }
}

/** HTTP failure details returned by an OData request, including its protocol response body. */
export class ODataRequestError extends Error {
  readonly status: number
  readonly statusText: string
  readonly payload: unknown
  readonly requestPath: string

  constructor(message: string, options: { status: number, statusText: string, payload: unknown, requestPath: string }) {
    super(message)
    this.name = 'ODataRequestError'
    this.status = options.status
    this.statusText = options.statusText
    this.payload = options.payload
    this.requestPath = options.requestPath
  }
}

/** SAP model request-lifecycle event payload shared by the V2 request hooks. */
export interface ODataModelEventResponse {
  message?: string
  success: boolean
  headers?: Record<string, string>
  statusCode?: number
  statusText?: string
  responseText?: string
}

/** One request nested inside an OData V2 `$batch` event. */
export interface ODataBatchEventRequest {
  ID?: string
  url: string
  method: string
  headers: Record<string, string>
  success?: boolean
  response?: ODataModelEventResponse
}

export interface ODataModelEventParameters {
  ID?: string
  url?: string
  type?: string
  method?: string
  async?: boolean
  headers?: Record<string, string>
  success?: boolean
  errorobject?: Error
  message?: string
  statusCode?: string
  statusText?: string
  responseText?: string
  response?: ODataModelEventResponse
  requests?: Array<ODataBatchEventRequest | ODataBatchEventRequest[]>
  info?: string
  infoObject?: Record<string, unknown>
}

export interface ODataModelEvent {
  getSource: () => ODataModel
  getParameter: <T = unknown>(name: string) => T | undefined
  getParameters: () => Readonly<ODataModelEventParameters>
}

export type ODataModelEventHandler = (event: ODataModelEvent, data?: unknown) => void

export type ODataContextBindingEventName = 'change' | 'dataRequested' | 'dataReceived'

export interface ODataContextBindingEventParameters {
  reason?: string
  data?: unknown
  error?: Error
}

export interface ODataContextBindingEvent<T extends ODataEntity = ODataEntity> {
  getId: () => ODataContextBindingEventName
  getSource: () => ODataContextBinding<T>
  getParameter: <TValue = unknown>(name: string) => TValue | undefined
  getParameters: () => Readonly<ODataContextBindingEventParameters>
}

export type ODataContextBindingEventHandler<T extends ODataEntity = ODataEntity> = (event: ODataContextBindingEvent<T>, data?: unknown) => void

export type ODataListBindingEventName = 'change' | 'dataRequested' | 'dataReceived' | 'selectionChanged'

export interface ODataListBindingEventParameters {
  reason?: string
  data?: unknown
  error?: Error
  context?: ODataContext
}

export interface ODataListBindingEvent<T extends ODataEntity = ODataEntity> {
  getId: () => ODataListBindingEventName
  getSource: () => ODataListBinding<T>
  getParameter: <TValue = unknown>(name: string) => TValue | undefined
  getParameters: () => Readonly<ODataListBindingEventParameters>
}

export type ODataListBindingEventHandler<T extends ODataEntity = ODataEntity> = (event: ODataListBindingEvent<T>, data?: unknown) => void

interface ODataListBindingEventListener<T extends ODataEntity = ODataEntity> {
  handler: ODataListBindingEventHandler<T>
  listener?: unknown
}

interface ODataContextBindingEventListener<T extends ODataEntity = ODataEntity> {
  handler: ODataContextBindingEventHandler<T>
  listener?: unknown
}

interface ODataModelEventListener {
  handler: ODataModelEventHandler
  data?: unknown
  listener?: unknown
}

interface ODataRequestCompletionDetails {
  success?: boolean
  error?: unknown
  responseText?: string
  response?: Response
}

interface ODataRequestLifecycleOptions {
  modelEvents?: boolean
}

export interface ODataFunctionOptions extends ODataOperationOptions {
  /** OData V2 function imports may use GET or POST; OData V4 functions are always GET. */
  method?: 'GET' | 'POST'
}

export interface ODataSubmitChangesOptions {
  groupId?: string
}

export type ODataQueryParameters = Record<string, string | number | boolean | null | undefined> | URLSearchParams

/** Supported first slice of the SAP OData V4 `$$aggregation` binding parameter. */
export interface ODataV4DataAggregation {
  /** Groupable entity properties. SAPUI5 sends these as OData `$apply=groupby(...)`. */
  group?: Record<string, { additionally?: string[] }>
  /** Ordered visual group levels; each level is also included in `group`. */
  groupLevels?: string[]
  /** Explicit OData aggregate expressions keyed by their result property alias. */
  aggregate?: Record<string, { name?: string, with?: 'sum' | 'min' | 'max' | 'average' | 'countdistinct', unit?: string, subtotals?: boolean, grandTotal?: boolean }>
}

function isODataAggregationPath(path: string): boolean {
  return /^[a-z_]\w*(?:\/[a-z_]\w*)*$/i.test(path)
}

function validateODataV4Aggregation(version: ODataProtocolVersion, aggregation?: ODataV4DataAggregation): void {
  if (version !== '4.0')
    throw new TypeError('OData V4 aggregation is only supported by OData V4 list bindings.')
  if (aggregation === undefined)
    return
  if (Object.keys(aggregation).some(key => key !== 'group' && key !== 'groupLevels' && key !== 'aggregate'))
    throw new TypeError('Unsupported OData V4 aggregation setting.')
  const groups = aggregation.group ?? {}
  const levels = aggregation.groupLevels ?? []
  if (!Array.isArray(levels) || levels.some(path => typeof path !== 'string' || !isODataAggregationPath(path)))
    throw new TypeError('OData V4 aggregation groupLevels must contain valid property paths.')
  for (const [path, options] of Object.entries(groups)) {
    if (!isODataAggregationPath(path) || !options || Object.keys(options).some(key => key !== 'additionally'))
      throw new TypeError('Unsupported OData V4 group definition.')
    if (options.additionally !== undefined && (!Array.isArray(options.additionally) || options.additionally.some(additional => !isODataAggregationPath(additional))))
      throw new TypeError(`Invalid additional group properties for "${path}".`)
  }
  for (const [alias, details] of Object.entries(aggregation.aggregate ?? {})) {
    if (!/^[a-z_]\w*$/i.test(alias) || !details || Object.keys(details).some(key => !['name', 'with', 'unit', 'subtotals', 'grandTotal'].includes(key)))
      throw new TypeError(`Unsupported OData V4 aggregate definition "${alias}".`)
    if (details.with !== undefined && !['sum', 'min', 'max', 'average', 'countdistinct'].includes(details.with))
      throw new TypeError(`Unsupported OData V4 aggregation method "${details.with}".`)
    if (details.name && !isODataAggregationPath(details.name))
      throw new TypeError(`Unsupported OData V4 aggregate property path "${details.name}".`)
    if (details.unit && !isODataAggregationPath(details.unit))
      throw new TypeError(`Unsupported OData V4 aggregate unit path "${details.unit}".`)
    if ([details.subtotals, details.grandTotal].some(value => value !== undefined && typeof value !== 'boolean'))
      throw new TypeError(`Subtotal and grand-total flags for "${alias}" must be boolean.`)
  }
}

export interface ODataListParameters {
  /** OData system query options. */
  $select?: string | string[]
  $expand?: string | string[]
  $filter?: string
  $orderby?: string
  $search?: string
  /** OData V4 transformation pipeline for list reads. */
  $apply?: string
  /** OData V2 binding parameter spellings accepted by sap.ui.model.odata.v2.ODataListBinding. */
  select?: string | string[]
  expand?: string | string[]
  filter?: string
  orderby?: string
  /** OData V2 custom query options; names must not start with `$`. */
  custom?: Record<string, string>
  $count?: boolean
  /** @internal */
  $$countOnce?: boolean
  /** OData V4 data aggregation. Supports group levels and explicit aggregate expressions. */
  $$aggregation?: ODataV4DataAggregation
  /** @internal */
  $$aggregationLevel?: number
  /** @internal */
  $$aggregationFilterBefore?: boolean
  /** OData V2 count strategy for this binding; defaults to the model's configured mode. */
  countMode?: ODataV2CountMode
  /** OData V2: calculate canonical request paths for this list binding. */
  bCanonicalRequest?: boolean
  /** Vue list binding window size; translated to $top and $skip. */
  pageSize?: number
}

const ODATA_MODEL_DEFAULT_SIZE_LIMIT = 100
const odataModelSizeLimits = new WeakMap<object, number>()

function odataModelSizeLimit(model: object): number {
  return odataModelSizeLimits.get(model) ?? ODATA_MODEL_DEFAULT_SIZE_LIMIT
}

function defaultODataListLength(model: object, parameters: ODataListParameters): number {
  return parameters.pageSize ?? odataModelSizeLimit(model)
}

export interface ODataSorter {
  path: string
  descending?: boolean
}

/** Vue-side filter shape accepted by OData list bindings and grid-table columns. */
export interface ODataFilterDescriptor {
  path?: string
  operator?: string
  value1?: unknown
  value2?: unknown
  filters?: ODataFilterDescriptor[]
  and?: boolean
  caseSensitive?: boolean
  edmType?: string
}

export interface ODataMessageKeyProperty {
  alias: string
  path: string
}

function splitODataPredicateValues(predicate: string): string[] | undefined {
  const values: string[] = []
  let start = 0
  let quoted = false
  for (let index = 0; index < predicate.length; index++) {
    const character = predicate[index]
    if (character === '\'') {
      if (quoted && predicate[index + 1] === '\'') {
        index++
        continue
      }
      quoted = !quoted
    }
    else if (character === ',' && !quoted) {
      values.push(predicate.slice(start, index).trim())
      start = index + 1
    }
  }
  if (quoted)
    return undefined
  values.push(predicate.slice(start).trim())
  return values.every(Boolean) ? values : undefined
}

function parseODataPredicateValue(rawValue: string): unknown {
  const decoded = decodeURIComponent(rawValue)
  if (decoded.startsWith('\'') && decoded.endsWith('\''))
    return decoded.slice(1, -1).replaceAll('\'\'', '\'')
  if (decoded === 'true')
    return true
  if (decoded === 'false')
    return false
  if (decoded === 'null')
    return null
  if (/^-?\d+(?:\.\d+)?$/.test(decoded))
    return Number(decoded)
  return decoded
}

function messageTargetHasEntityPredicate(bindingPath: string, target: string): boolean {
  const binding = normalizeODataResourcePath(bindingPath)
  const normalizedTarget = normalizeODataResourcePath(target)
  if (!binding || !(normalizedTarget.startsWith(`${binding}/`) || normalizedTarget.startsWith(`${binding}(`)))
    return false
  const entitySegment = normalizedTarget.slice(binding.length).replace(/^\//, '').split('/', 1)[0] ?? ''
  return entitySegment.includes('(') && entitySegment.endsWith(')')
}

function messageTargetFilter(bindingPath: string, target: string, keyProperties: readonly ODataMessageKeyProperty[] = []): ODataFilterDescriptor | undefined {
  const binding = normalizeODataResourcePath(bindingPath)
  const normalizedTarget = normalizeODataResourcePath(target)
  if (!binding || !(normalizedTarget.startsWith(`${binding}/`) || normalizedTarget.startsWith(`${binding}(`)))
    return undefined

  const entitySegment = normalizedTarget.slice(binding.length).replace(/^\//, '').split('/', 1)[0] ?? ''
  const predicateStart = entitySegment.indexOf('(')
  if (predicateStart < 0 || !entitySegment.endsWith(')'))
    return undefined

  const pairs = splitODataPredicateValues(entitySegment.slice(predicateStart + 1, -1))
  if (!pairs)
    return undefined
  const filters: ODataFilterDescriptor[] = []
  for (const [index, pair] of pairs.entries()) {
    const separator = pair.indexOf('=')
    const alias = separator > 0 ? pair.slice(0, separator).trim() : keyProperties.length === 1 ? keyProperties[0]?.alias : keyProperties[index]?.alias
    const keyProperty = keyProperties.find(property => property.alias === alias)
    const path = keyProperties.length ? keyProperty?.path : alias
    if (!path)
      return undefined
    try {
      const value = separator > 0 ? pair.slice(separator + 1).trim() : pair
      filters.push({ path, operator: 'EQ', value1: parseODataPredicateValue(value) })
    }
    catch {
      return undefined
    }
  }
  return filters.length === 1 ? filters[0] : { filters, and: true }
}

export type ODataFilterInput = string | ODataFilterDescriptor | readonly ODataFilterDescriptor[]
export type ODataFilterType = 'Application' | 'Control' | 'ApplicationBound'

const filterLiteralErrors = {
  number: 'Enter a valid number.',
  boolean: 'Enter true or false.',
  guid: 'Enter a valid GUID.',
  date: 'Enter a date in YYYY-MM-DD format.',
  dateTime: 'Enter an ISO date and time.',
} as const

export class ODataFilterLiteralError extends TypeError {
  constructor(readonly kind: keyof typeof filterLiteralErrors) {
    super(filterLiteralErrors[kind])
  }
}

function formatODataFilterLiteral(value: unknown, version: ODataProtocolVersion, edmType?: string): string {
  if (typeof value === 'string') {
    const integer = /^Edm\.(?:Byte|SByte|Int16|Int32|Int64)$/.test(edmType ?? '')
    const decimal = edmType === 'Edm.Decimal'
    const floating = edmType === 'Edm.Single' || edmType === 'Edm.Double'
    if (integer || decimal || floating) {
      const pattern = integer ? /^[+-]?\d+$/ : decimal ? /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/ : /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i
      if (!pattern.test(value))
        throw new ODataFilterLiteralError('number')
      const suffixes: Record<string, string> = { 'Edm.Int64': 'L', 'Edm.Decimal': 'M', 'Edm.Single': 'F', 'Edm.Double': 'D' }
      const suffix = version === '2.0' ? suffixes[edmType ?? ''] ?? '' : ''
      return `${value.replace(/^\+/, '').replace(/^(-?)\./, (_, sign: string) => `${sign}0.`)}${suffix}`
    }
    if (edmType === 'Edm.Boolean') {
      if (!/^(?:true|false)$/i.test(value))
        throw new ODataFilterLiteralError('boolean')
      return value.toLowerCase()
    }
    if (edmType === 'Edm.Guid') {
      if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value))
        throw new ODataFilterLiteralError('guid')
      return version === '2.0' ? `guid'${value}'` : value
    }
    if (edmType === 'Edm.Date' || edmType === 'Edm.DateTime' || edmType === 'Edm.DateTimeOffset') {
      const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
      const dateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,12})?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)
      if ((edmType === 'Edm.Date' ? !date : !dateTime) || !Number.isFinite(Date.parse(value)))
        throw new ODataFilterLiteralError(edmType === 'Edm.Date' ? 'date' : 'dateTime')
      if (version === '2.0') {
        if (edmType === 'Edm.Date')
          return `datetime'${value}T00:00:00'`
        return `${edmType.toLowerCase().slice(4)}'${value}'`
      }
      return edmType === 'Edm.DateTimeOffset' && !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? `${value}Z` : value
    }
  }

  if (value === null)
    return 'null'
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new TypeError('An OData filter number must be finite.')
    return String(value)
  }
  if (typeof value === 'boolean')
    return String(value)
  if (value instanceof Date)
    return `'${value.toISOString()}'`
  const escapedValue = String(value ?? '').replaceAll(String.fromCharCode(39), String.fromCharCode(39, 39))
  return `'${escapedValue}'`
}

function serializeODataFilter(filter: ODataFilterDescriptor, version: ODataProtocolVersion): string {
  if (filter.filters) {
    const children = filter.filters.map(child => serializeODataFilter(child, version)).filter(Boolean)
    return children.length ? `(${children.join(filter.and === false ? ' or ' : ' and ')})` : ''
  }

  const path = filter.path?.trim()
  if (!path)
    throw new TypeError('An OData filter path must not be empty.')
  const operator = (filter.operator || 'EQ').toLowerCase()
  const isString = typeof filter.value1 === 'string'
  const caseInsensitive = filter.caseSensitive === false && isString && (!filter.edmType || filter.edmType === 'Edm.String')
  const filterPath = caseInsensitive ? `${version === '2.0' ? 'toupper' : 'tolower'}(${path})` : path
  const rawValue = caseInsensitive
    ? (version === '2.0' ? filter.value1!.toString().toUpperCase() : filter.value1!.toString().toLowerCase())
    : filter.value1
  const value1 = formatODataFilterLiteral(rawValue, version, filter.edmType)
  const value2 = formatODataFilterLiteral(filter.value2, version, filter.edmType)

  switch (operator) {
    case 'eq': case 'ne': case 'gt': case 'ge': case 'lt': case 'le':
      return `${filterPath} ${operator} ${value1}`
    case 'bt':
      return `(${filterPath} ge ${value1} and ${filterPath} le ${value2})`
    case 'nb':
      return `(${filterPath} lt ${value1} or ${filterPath} gt ${value2})`
    case 'contains': case 'notcontains': {
      const expression = version === '2.0' ? `substringof(${value1},${filterPath})` : `contains(${filterPath},${value1})`
      return operator === 'notcontains' ? `not ${expression}` : expression
    }
    case 'startswith': case 'notstartswith': case 'endswith': case 'notendswith': {
      const functionName = operator.startsWith('not') ? operator.slice(3) : operator
      const expression = `${functionName}(${filterPath},${value1})`
      return operator.startsWith('not') ? `not ${expression}` : expression
    }
    default:
      throw new TypeError(`Unsupported OData filter operator "${filter.operator}".`)
  }
}

function serializeODataFilters(filters: readonly ODataFilterDescriptor[], version: ODataProtocolVersion): string | undefined {
  const byPath = new Map<string, string[]>()
  const explicitGroups: string[] = []
  for (const filter of filters) {
    const expression = serializeODataFilter(filter, version)
    if (!expression)
      continue
    const path = filter.filters ? undefined : filter.path?.trim()
    if (!path) {
      explicitGroups.push(expression)
      continue
    }
    const expressions = byPath.get(path) ?? []
    expressions.push(expression)
    byPath.set(path, expressions)
  }
  const automaticGroups = [...byPath.values()].map(expressions => expressions.length > 1 ? `(${expressions.join(' or ')})` : expressions[0]!)
  const expressions = [...explicitGroups, ...automaticGroups]
  return expressions.length ? expressions.join(' and ') : undefined
}

/** @internal */
export function formatODataSearchText(text: string | undefined): string | undefined {
  const phrase = text?.trim().replace(/\s+/g, ' ')
  return phrase ? JSON.stringify(phrase) : undefined
}

/** Serialize filters supplied through a UI5-style list binding info object. */
export function serializeODataFilterInput(filters: ODataFilterInput | null | undefined, version: ODataProtocolVersion): string | undefined {
  if (typeof filters === 'string')
    return filters.trim() || undefined
  const normalized = filters == null ? [] : Array.isArray(filters) ? filters : [filters]
  return serializeODataFilters(normalized, version)
}

function normalizeODataResourcePath(path: string): string {
  return path.trim().split(/[?#]/, 1)[0]!.replace(/^\/+|\/+$/g, '')
}

function odataPathsAreRelated(leftPath: string, rightPath: string): boolean {
  const left = normalizeODataResourcePath(leftPath)
  const right = normalizeODataResourcePath(rightPath)
  if (!left || !right)
    return false
  const isAncestor = (parent: string, child: string) => child === parent
    || (child.startsWith(parent) && ['/', '('].includes(child[parent.length] ?? ''))
  return isAncestor(left, right) || isAncestor(right, left)
}

function normalizeODataMetaPath(path: string): string {
  return getODataV4MetaPath(path).replace(/^\/+|\/+$/g, '')
}

function sideEffectPathSegments(path: string): string[] {
  return normalizeODataMetaPath(path).split('/').filter(Boolean)
}

function relativeODataMetaPath(path: string, basePath: string): string | undefined {
  const target = normalizeODataMetaPath(path)
  const base = normalizeODataMetaPath(basePath)
  if (target === base)
    return ''
  if (!base || target.startsWith(`${base}/`))
    return base ? target.slice(base.length + 1) : target
  return undefined
}

function odataMetaPathHasPrefix(path: string, prefix: string): boolean {
  const target = normalizeODataMetaPath(path)
  const base = normalizeODataMetaPath(prefix)
  return target === base || target.startsWith(`${base}/`)
}

/** @internal */
export function validateODataV4GroupId(groupId: string): void {
  if (!/^(?:\$direct|\$auto(?:\.[\w.-]+)?|\w[\w.-]*)$/.test(groupId))
    throw new TypeError(`Invalid OData V4 group ID: ${String(groupId)}`)
}

interface ODataSideEffectsRequest {
  query?: ODataQueryParameters
  absolutePaths: string[]
  relativeExpressions: ODataSideEffectPathExpression[]
  hasRelativePaths: boolean
  requestsWholeEntity: boolean
}

function sideEffectExpressionPath(expression: ODataSideEffectPathExpression): string | undefined {
  if (typeof expression === 'string')
    return expression
  if (expression && '$PropertyPath' in expression)
    return expression.$PropertyPath
  if (expression && '$NavigationPropertyPath' in expression)
    return expression.$NavigationPropertyPath
  return undefined
}

function withSideEffectExpressionPath(expression: ODataSideEffectPathExpression, path: string): ODataSideEffectPathExpression {
  if (typeof expression === 'string')
    return path
  if (expression && '$PropertyPath' in expression)
    return { ...expression, $PropertyPath: path }
  if (expression && '$NavigationPropertyPath' in expression)
    return { ...expression, $NavigationPropertyPath: path }
  return expression
}

function buildSideEffectsRequest(paths: readonly ODataSideEffectPathExpression[]): ODataSideEffectsRequest {
  if (!Array.isArray(paths) || paths.length === 0)
    throw new TypeError('requestSideEffects requires at least one property-path expression.')

  const properties = new Set<string>()
  const navigationProperties = new Set<string>()
  const absolutePaths = new Set<string>()
  const relativeExpressions: ODataSideEffectPathExpression[] = []
  let requestsWholeEntity = false
  let hasRelativePaths = false

  for (const expression of paths) {
    if (expression === null || (typeof expression === 'string' && expression === '') || (typeof expression === 'object' && '$Null' in expression && expression.$Null === null)) {
      requestsWholeEntity = true
      hasRelativePaths = true
      relativeExpressions.push(expression)
      continue
    }

    let path: string
    let navigation = false
    if (typeof expression === 'string') {
      path = expression
    }
    else if (typeof expression === 'object' && '$PropertyPath' in expression && typeof expression.$PropertyPath === 'string') {
      path = expression.$PropertyPath
    }
    else if (typeof expression === 'object' && '$NavigationPropertyPath' in expression && typeof expression.$NavigationPropertyPath === 'string') {
      path = expression.$NavigationPropertyPath
      navigation = true
    }
    else {
      throw new TypeError(`Not an OData property-path expression: ${JSON.stringify(expression)}`)
    }

    if (!path) {
      if (navigation) {
        requestsWholeEntity = true
        hasRelativePaths = true
        relativeExpressions.push(expression)
        continue
      }
      throw new TypeError('An OData property-path expression must not be empty.')
    }

    const segments = path.replace(/^\/+/, '').split('/')
    const wildcardIndexes = segments.flatMap((segment, index) => segment === '*' ? [index] : [])
    if (segments.some(segment => !segment) || (navigation && wildcardIndexes.length > 0) || wildcardIndexes.some(index => index !== segments.length - 1))
      throw new TypeError(`Invalid OData side-effect path expression: ${path}`)

    if (path.startsWith('/')) {
      absolutePaths.add(path)
      continue
    }

    hasRelativePaths = true
    relativeExpressions.push(expression)
    const targetPaths = navigation ? navigationProperties : properties
    targetPaths.add(path)
  }

  const query = new URLSearchParams()
  if (!requestsWholeEntity && properties.size)
    query.set('$select', [...properties].join(','))
  if (!requestsWholeEntity && navigationProperties.size)
    query.set('$expand', [...navigationProperties].join(','))
  return {
    query: requestsWholeEntity || !query.size ? undefined : query,
    absolutePaths: [...absolutePaths],
    relativeExpressions,
    hasRelativePaths,
    requestsWholeEntity,
  }
}

function mergeSideEffects(current: unknown, incoming: unknown): unknown {
  if (!current || typeof current !== 'object' || Array.isArray(current) || !incoming || typeof incoming !== 'object' || Array.isArray(incoming))
    return incoming

  const merged: ODataEntity = { ...current as ODataEntity }
  for (const [property, value] of Object.entries(incoming as ODataEntity)) {
    const previous = merged[property]
    merged[property] = value && typeof value === 'object' && !Array.isArray(value) && previous && typeof previous === 'object' && !Array.isArray(previous)
      ? mergeSideEffects(previous, value)
      : value
  }
  return merged
}

function isODataRecord(value: unknown): value is ODataEntity {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date))
}

function isODataPrimitiveValue(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean', 'bigint'].includes(typeof value)
}

function copyPendingChangeValue(value: unknown): unknown {
  if (value instanceof Date)
    return new Date(value.getTime())
  if (Array.isArray(value))
    return value.map(copyPendingChangeValue)
  if (isODataRecord(value))
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyPendingChangeValue(item)]))
  return value
}

function copyODataV4PublicValue(value: unknown): unknown {
  if (value === undefined || value === Infinity || value === -Infinity || Number.isNaN(value))
    return value

  const serialized = JSON.stringify(value, (key, currentValue: unknown) => key === '@$ui5._' ? undefined : currentValue)
  return serialized === undefined ? undefined : JSON.parse(serialized) as unknown
}

function odataBindingValueEqual(left: unknown, right: unknown, seen = new WeakMap<object, WeakSet<object>>()): boolean {
  if (Object.is(left, right))
    return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object')
    return false
  if (left instanceof Date || right instanceof Date)
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime()
  if (Array.isArray(left) !== Array.isArray(right))
    return false

  let paired = seen.get(left)
  if (paired?.has(right))
    return true
  if (!paired) {
    paired = new WeakSet<object>()
    seen.set(left, paired)
  }
  paired.add(right)

  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index]
      && odataBindingValueEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key], seen))
}

const originalContextObjects = new WeakMap<object, ShallowRef<ODataEntity | undefined>>()

function getContextObjectAtPath<TValue = unknown>(object: ODataEntity | undefined, path = ''): TValue | undefined {
  if (!object)
    return undefined
  const segments = path.replace(/^\/+/, '').split('/').filter(Boolean)
  return segments.reduce<unknown>((value, segment) => {
    return value && typeof value === 'object' ? (value as ODataEntity)[segment] : undefined
  }, object) as TValue | undefined
}

function getOriginalContextObject<TValue = unknown>(context: ODataContext, path = ''): TValue | undefined {
  return getContextObjectAtPath<TValue>(originalContextObjects.get(context)?.value, path)
}

function replaceContextFromServer<T extends ODataEntity>(context: ODataContext<T>, entity: T): void {
  context.object.value = entity
  const original = originalContextObjects.get(context)
  if (original)
    original.value = copyPendingChangeValue(entity) as ODataEntity
}

function mergeContextFromServer<T extends ODataEntity>(context: ODataContext<T>, incoming: T): void {
  context.object.value = mergeSideEffects(context.object.value, incoming) as T
  const original = originalContextObjects.get(context)
  if (original)
    original.value = copyPendingChangeValue(mergeSideEffects(original.value ?? {}, incoming)) as ODataEntity
}

function sameSideEffectValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b))
    return true
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((value, index) => sameSideEffectValue(value, b[index]))
  return isODataRecord(a) && isODataRecord(b) && Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every(key => Object.hasOwn(b, key) && sameSideEffectValue(a[key], b[key]))
}

function currentSideEffectDelta(incoming: ODataEntity, current: ODataEntity, original: ODataEntity, baseline: ODataEntity): ODataEntity {
  const result: ODataEntity = Object.create(null)
  for (const [key, value] of Object.entries(incoming)) {
    if (isODataRecord(value) && isODataRecord(current[key]) && isODataRecord(original[key]) && isODataRecord(baseline[key])) {
      const nested = currentSideEffectDelta(value, current[key], original[key], baseline[key])
      if (Object.keys(nested).length)
        result[key] = nested
    }
    else if (sameSideEffectValue(current[key], original[key]) && sameSideEffectValue(original[key], baseline[key])) {
      result[key] = value
    }
  }
  return result
}

function mergeOriginalContextFromServer(context: ODataContext, incoming: ODataEntity): void {
  const original = originalContextObjects.get(context)
  if (original)
    original.value = copyPendingChangeValue(mergeSideEffects(original.value ?? {}, incoming)) as ODataEntity
}

function replaceOriginalContextFromServer(context: ODataContext, entity: ODataEntity): void {
  const original = originalContextObjects.get(context)
  if (original)
    original.value = copyPendingChangeValue(entity) as ODataEntity
}

function mergePendingChangeValue(current: unknown, incoming: unknown): unknown {
  if (!isODataRecord(current) || !isODataRecord(incoming))
    return copyPendingChangeValue(incoming)

  const result = copyPendingChangeValue(current) as ODataEntity
  for (const [key, value] of Object.entries(incoming))
    result[key] = isODataRecord(result[key]) && isODataRecord(value) ? mergePendingChangeValue(result[key], value) : copyPendingChangeValue(value)
  return result
}

export interface ODataListBindingCreateOptions extends ODataOperationOptions {
  /** Insert after the last loaded row. SAP requires the list length to be requested. */
  atEnd?: boolean
  /** V2 only: fetch these navigation properties after creation in the same batch. */
  expand?: string
  /** Keep the transient context local until its first changed property is set (V2/V4). */
  inactive?: boolean
  /** Called with the persisted entity and readable HTTP response after POST succeeds. */
  onSuccess?: (entity: ODataEntity, response: Response) => void
  /** Called when a create request fails; retryable batch errors leave the context transient. */
  onError?: (error: Error) => void
}

/** SAP OData V2/V4 `createActivate` event adapted for Vue-first list bindings. */
export interface ODataCreateActivateEvent<T extends ODataEntity = ODataEntity> {
  readonly context: ODataContext<T>
  getId: () => 'createActivate'
  getSource: () => ODataListBinding<T>
  getParameters: () => { context: ODataContext<T> }
  getParameter: (name: 'context') => ODataContext<T>
  preventDefault: () => void
  isDefaultPrevented: () => boolean
}

export type ODataCreateActivateHandler<T extends ODataEntity = ODataEntity> = (event: ODataCreateActivateEvent<T>) => void

export interface ODataContextParameters {
  $select?: string | string[]
  $expand?: string | string[]
  $filter?: string
  $orderby?: string
  $search?: string
  $top?: number
  $skip?: number
  /** OData V2: override the model's canonical request path setting for this context binding. */
  canonicalRequest?: boolean
  /** Custom OData V4 query options. */
  [name: string]: string | string[] | number | boolean | undefined
}

/** OData V4 path expression identifying an entity property affected by a side effect. */
export type ODataSideEffectPathExpression = string | null | { $Null: null } | { $PropertyPath: string } | { $NavigationPropertyPath: string }

export interface ODataParentContextLike {
  readonly path: string
  isTransient?: () => boolean | undefined
}

/** A parent binding context, or a ref that changes as the Vue selection changes. */
export type ODataParentContext = ODataParentContextLike | Readonly<Ref<ODataParentContextLike | undefined>>

export interface ODataRequestState {
  readonly loading: Readonly<Ref<boolean>>
  readonly error: Readonly<ShallowRef<Error | undefined>>
}

type ODataContextDeleteHandler = (context: ODataContext<any>, options: ODataOperationOptions) => Promise<void>
type ODataContextSideEffectsHandler = (context: ODataContext<any>, paths: readonly ODataSideEffectPathExpression[], groupId?: string) => Promise<void>
type ODataContextExpansionHandler = (context: ODataContext<any>, expanded: boolean) => Promise<void>

interface ODataAggregationChildCollection<T extends ODataEntity> {
  contexts: Array<ODataContext<T> | undefined>
  nextLinks: Map<number, string>
  loadedPages: Set<number>
  length?: number
}

interface ODataAggregationPlaceholder {
  parent?: ODataContext<any>
  index: number
}

interface ODataWriteBehavior {
  coalesce?: boolean
  retryOnFailure?: boolean
  onFailure?: (error: Error) => void
  onReset?: () => void
  expand?: string
  /** @internal */
  pendingChangeKey?: string
}

/** Method-style (bivariant) callback so ODataContext<T> stays assignable to ODataContext<ODataEntity>. */
type ODataContextSelectionHandler<T extends ODataEntity> = { handle(context: ODataContext<T>): void }['handle']

export class ODataContext<T extends ODataEntity = ODataEntity> {
  readonly object: ShallowRef<T>
  private readonly pathValue = shallowRef('')
  private addressableValue: boolean
  private creationState: 'transient' | 'created' | 'cancelled' | undefined
  private createdPromise: Promise<void>
  private resolveCreated?: () => void
  private rejectCreated?: (error: Error) => void
  private inactiveValue = false
  private selectedValue = false
  private selectionChangedHandler?: ODataContextSelectionHandler<T>
  private activationHandler?: () => boolean | void
  private expansionHandler?: ODataContextExpansionHandler

  constructor(
    path: string,
    object: T,
    isAddressable = true,
    transient = false,
    private readonly deleteHandler?: ODataContextDeleteHandler,
    private readonly sideEffectsHandler?: ODataContextSideEffectsHandler,
    private readonly model?: ODataModel,
    private readonly propertyRequestHandler?: (path: string) => Promise<unknown>,
    private readonly canonicalPathHandler?: () => Promise<string>,
  ) {
    this.pathValue.value = path
    this.addressableValue = isAddressable
    this.creationState = transient ? 'transient' : undefined
    this.createdPromise = transient
      ? new Promise<void>((resolve, reject) => {
          this.resolveCreated = resolve
          this.rejectCreated = reject
        })
      : Promise.resolve()
    void this.createdPromise.catch(() => undefined)
    this.object = shallowRef(object)
    originalContextObjects.set(this, shallowRef(transient ? undefined : copyPendingChangeValue(object) as ODataEntity))
  }

  get path(): string {
    return this.pathValue.value
  }

  /**
   * Keep this reactive context's identity while its RAP draft key state changes.
   * @internal
   */
  setPath(path: string): void {
    if (!this.addressableValue)
      throw new TypeError('A transient OData context does not have a service path to update.')
    this.pathValue.value = path
  }

  get isAddressable(): boolean {
    return this.addressableValue
  }

  /** Whether this context is selected in an OData V4 list binding. */
  isSelected(): boolean {
    return this.model?.version === '4.0' && this.selectedValue
  }

  /** Update selection state and notify the owning OData V4 list binding when it changes. */
  setSelected(selected: boolean): void {
    if (this.model?.version !== '4.0' || !this.selectionChangedHandler)
      throw new Error(`Unsupported context: ${this}`)
    if (typeof selected !== 'boolean')
      throw new TypeError('Context selection state must be a boolean.')
    if (this.selectedValue === selected)
      return
    this.selectedValue = selected
    this.selectionChangedHandler(this)
  }

  /** @internal */
  setSelectionChangedHandler(handler?: ODataContextSelectionHandler<T>): void {
    this.selectionChangedHandler = handler
  }

  /** True while this context only exists on the client; undefined for read contexts. */
  isTransient(): boolean | undefined {
    if (this.creationState === 'transient')
      return true
    return this.creationState === 'created' ? false : undefined
  }

  /**
   * Whether this transient context is waiting for its first property change.
   */
  isInactive(): boolean {
    return this.inactiveValue
  }

  /** @internal */
  setInactiveActivationHandler(handler: () => boolean | void): void {
    if (this.creationState !== 'transient')
      throw new TypeError('Only a transient OData context can be inactive.')
    this.inactiveValue = true
    this.activationHandler = handler
  }

  private activateIfNeeded(): void {
    if (!this.inactiveValue)
      return
    const handler = this.activationHandler
    if (handler?.() === false)
      return
    this.inactiveValue = false
    this.activationHandler = undefined
  }

  /** Resolves when this locally created entity has been persisted by the service. */
  created(): Promise<void> {
    return this.createdPromise
  }

  async delete(options: ODataOperationOptions = {}): Promise<void> {
    if (!this.deleteHandler)
      throw new TypeError('This OData context is not attached to a binding that supports delete().')
    await this.deleteHandler(this, options)
  }

  /**
   * Request server values for properties that may have changed as a side effect of an update.
   */
  requestSideEffects(paths: readonly ODataSideEffectPathExpression[], groupId?: string): Promise<void> {
    if (!this.sideEffectsHandler)
      throw new TypeError('This OData context is not attached to a model that supports requestSideEffects().')
    return this.sideEffectsHandler(this, paths, groupId)
  }

  /** @internal */
  markCreated(path: string, entity: T, isAddressable = true): void {
    if (this.creationState !== 'transient')
      return
    replaceContextFromServer(this, entity)
    this.pathValue.value = path
    this.addressableValue = isAddressable
    this.creationState = 'created'
    this.inactiveValue = false
    this.activationHandler = undefined
    this.resolveCreated?.()
    this.resolveCreated = undefined
    this.rejectCreated = undefined
    updateDeepCreateParent(this)
  }

  /** @internal */
  rejectCreation(error: Error): void {
    if (this.creationState !== 'transient')
      return
    this.creationState = 'cancelled'
    this.inactiveValue = false
    this.activationHandler = undefined
    this.rejectCreated?.(error)
    this.resolveCreated = undefined
    this.rejectCreated = undefined
    rejectDeepCreateChildren(this, error)
  }

  /** @internal */
  failCreation(error: Error): void {
    if (this.creationState !== 'transient')
      return
    this.rejectCreated?.(error)
    this.resolveCreated = undefined
    this.rejectCreated = undefined
    failDeepCreateChildren(this, error)
  }

  getObject<TValue = unknown>(path = ''): TValue | T {
    const value = !path || path === '/'
      ? this.object.value
      : path.replace(/^\//, '').split('/').filter(Boolean).reduce<unknown>((currentValue, segment) => {
          return currentValue && typeof currentValue === 'object' ? (currentValue as ODataEntity)[segment] : undefined
        }, this.object.value)
    return (this.model?.version === '4.0' ? copyODataV4PublicValue(value) : value) as TValue | T
  }

  /** Return a cloned snapshot of this context or a path below it. */
  requestObject<TValue = T>(path = ''): Promise<TValue | undefined> {
    if (this.model?.version === '4.0')
      return Promise.resolve((path ? this.getObject<TValue>(path) : this.getObject<TValue>()) as TValue | undefined)

    const value = path ? this.getObject<TValue>(path) : this.object.value
    return Promise.resolve(copyPendingChangeValue(value) as TValue | undefined)
  }

  /** Return the canonical path of this context, matching UI5 binding-context APIs. */
  getPath(): string {
    return this.pathValue.value
  }

  getModel(): ODataModel | undefined {
    return this.model
  }

  /** Request the canonical entity path, supported by OData V4 contexts. */
  requestCanonicalPath(): Promise<string> {
    if (!this.canonicalPathHandler)
      return Promise.reject(new TypeError('requestCanonicalPath() is only supported by OData V4 entity contexts.'))
    return this.canonicalPathHandler()
  }

  getProperty<TValue = unknown>(path: string): TValue {
    return this.getObject<TValue>(path) as TValue
  }

  /** Request a property value, using a binding-specific request when one is available. */
  requestProperty<TValue = unknown>(path: string): Promise<TValue>
  requestProperty<TValue = unknown>(paths: readonly string[]): Promise<TValue[]>
  async requestProperty<TValue = unknown>(pathOrPaths: string | readonly string[]): Promise<TValue | TValue[]> {
    if (Array.isArray(pathOrPaths))
      return Promise.all(pathOrPaths.map(path => this.requestProperty<TValue>(path)))
    const path = pathOrPaths as string
    if (!path || path === '/')
      throw new TypeError('An OData property path must not be empty.')
    const cachedValue = this.getProperty<TValue>(path)
    if (cachedValue !== undefined) {
      if (!isODataPrimitiveValue(cachedValue))
        throw new TypeError(`The requested OData property is not primitive: ${path}`)
      return cachedValue
    }
    if (!this.propertyRequestHandler)
      throw new Error(`The OData property is not available in this context: ${path}`)
    return await this.propertyRequestHandler(path) as TValue
  }

  /** Return the expansion state of an OData V4 aggregation or hierarchy node. */
  isExpanded(): boolean | undefined {
    const expanded = this.getProperty<unknown>('@$ui5.node.isExpanded')
    return typeof expanded === 'boolean' ? expanded : undefined
  }

  /** Expand this OData V4 aggregation or hierarchy node. */
  async expand(): Promise<void> {
    if (this.isExpanded() !== false)
      throw new Error(this.isExpanded() ? `Already expanded: ${this.path}` : `Not expandable: ${this.path}`)
    if (!this.expansionHandler)
      throw new TypeError('This OData context is not attached to a binding that supports hierarchy expansion.')
    await this.expansionHandler(this, true)
  }

  /** Collapse this OData V4 aggregation or hierarchy node. */
  async collapse(): Promise<void> {
    if (this.isExpanded() !== true)
      throw new Error(this.isExpanded() === false ? `Already collapsed: ${this.path}` : `Not expandable: ${this.path}`)
    if (!this.expansionHandler)
      throw new TypeError('This OData context is not attached to a binding that supports hierarchy expansion.')
    await this.expansionHandler(this, false)
  }

  /** @internal */
  setExpansionHandler(handler: ODataContextExpansionHandler): void {
    this.expansionHandler = handler
  }

  /** Update a context value immutably so Vue computed bindings are notified. */
  setProperty(path: string, value: unknown): unknown {
    const segments = path.replace(/^\/+/, '').split('/').filter(Boolean)
    if (segments.length === 0)
      throw new TypeError('An OData property path must not be empty.')

    const previous = this.getProperty(path)
    const cloneContainer = (container: unknown): ODataEntity => {
      return container && typeof container === 'object' && !Array.isArray(container)
        ? { ...container as ODataEntity }
        : {}
    }
    const next = cloneContainer(this.object.value)
    let target = next
    let source: ODataEntity = this.object.value
    for (const segment of segments.slice(0, -1)) {
      const sourceChild = source[segment]
      const targetChild = cloneContainer(sourceChild)
      target[segment] = targetChild
      target = targetChild
      source = sourceChild && typeof sourceChild === 'object' && !Array.isArray(sourceChild)
        ? sourceChild as ODataEntity
        : {}
    }
    target[segments.at(-1)!] = value
    this.object.value = next as T
    updateDeepCreateParent(this)
    if (!Object.is(previous, value))
      this.activateIfNeeded()
    return previous
  }
}

interface PendingBatchWrite extends ODataBatchRequest {
  coalesce?: boolean
  resolve: (response: Response) => void
  reject: (reason: Error) => void
  bodyProvider?: () => unknown
  signal?: AbortSignal
  abortListener?: () => void
  retryOnFailure?: boolean
  onFailure?: (error: Error) => void
  onReset?: () => void
  expand?: string
  pendingChangeKey?: string
}

interface ODataBatchLifecycleState {
  id: string
  url: URL
  headers: Record<string, string>
  requests: Array<ODataBatchEventRequest | ODataBatchEventRequest[]>
  wireRequests: ODataBatchRequest[]
  entries: Map<ODataBatchRequest, ODataBatchEventRequest>
  completedRequests: Set<ODataBatchRequest>
  sent: boolean
  completed: boolean
  response?: Response
  responseText?: string
}

interface ODataBatchSubmissionState {
  requests: readonly PendingBatchWrite[]
  continueOnError: boolean
  sent: boolean
}

function entityContextIdentity(model: ODataModel, collectionPath: string, entity: ODataEntity, index: number): { path: string, isAddressable: boolean } {
  const metadata = entity.__metadata && typeof entity.__metadata === 'object'
    ? entity.__metadata as ODataEntity
    : undefined
  const identity = entity['@odata.id'] ?? metadata?.uri ?? metadata?.editLink
  if (typeof identity === 'string') {
    try {
      const entityUrl = new URL(identity, model.serviceUrl)
      if (entityUrl.origin === model.serviceUrl.origin && entityUrl.pathname.startsWith(model.serviceUrl.pathname)) {
        const entityPath = entityUrl.pathname.slice(model.serviceUrl.pathname.length)
        return {
          path: entityPath.startsWith('/') ? entityPath : `/${entityPath}`,
          isAddressable: true,
        }
      }
    }
    catch {
      // Use the stable list index as a display context when the service identity is malformed.
    }
  }
  return {
    path: `${collectionPath.replace(/\/$/, '')}/${index}`,
    isAddressable: false,
  }
}

let transientContextSequence = 0

export class ODataListBinding<T extends ODataEntity = ODataEntity> implements ODataRequestState {
  readonly contexts = shallowRef<Array<ODataContext<T> | undefined>>([])
  readonly loading = ref(false)
  readonly error = shallowRef<Error>()
  readonly messages: ComputedRef<ODataMessage[]>
  readonly messageFilterAvailable: ComputedRef<boolean>
  readonly length = ref<number>()
  readonly hasMore = ref(true)
  private generation = 0
  private serverContexts: Array<ODataContext<T> | undefined> = []
  private loadedServerIndices = new Set<number>()
  private readonly pendingContextRequests = new Map<string, { start: number, end: number, generation: number, promise: Promise<void> }>()
  private localContexts: Array<{ context: ODataContext<T>, atEnd: boolean }> = []
  private readonly createControllers = new Map<ODataContext<T>, AbortController>()
  private readonly continuationLinks = new Map<number, string>()
  private readonly controllers = new Set<AbortController>()
  private readonly aggregationChildren = new Map<ODataContext<T>, ODataAggregationChildCollection<T>>()
  private readonly aggregationPageRequests = new Map<ODataContext<T>, Map<number, Promise<void>>>()
  private readonly expandedAggregationContexts = new Set<ODataContext<T>>()
  private aggregationPlaceholderOwners = new Map<number, ODataAggregationPlaceholder>()
  private rootLength?: number
  private countRequest?: Promise<number>
  private parametersValue: ODataListParameters
  private staticFilterExpression?: string
  private directFilterExpression?: string
  private applicationFilters: ODataFilterDescriptor[] = []
  private boundApplicationFilters: ODataFilterDescriptor[] = []
  private controlFilters: ODataFilterDescriptor[] = []
  private savedApplicationFilters?: ODataFilterDescriptor[]
  private messageFilter?: ODataFilterDescriptor
  private readonly createActivateHandlers: Array<{ handler: ODataCreateActivateHandler<T>, listener?: unknown }> = []
  private readonly bindingEventListeners = new Map<ODataListBindingEventName, ODataListBindingEventListener<T>[]>()
  private pendingV2DataRequestCount = 0
  private pendingV2DataRequestEvent = false
  private requested = false
  private destroyed = false
  private suspended = false
  private pendingRefresh = false
  private lastRequestedLength = 0
  private readonly headerContext?: ODataContext<T>

  constructor(
    private readonly model: ODataModel,
    readonly path: string,
    parameters: ODataListParameters = {},
  ) {
    this.parametersValue = { ...parameters }
    if (model.version === '4.0' && path.startsWith('/')) {
      this.headerContext = model.createContext<T>(path, {} as T, false, false, undefined, property => this.requestHeaderProperty(property))
      this.headerContext.setSelectionChangedHandler((context) => {
        for (const rowContext of this.getAllCurrentContexts())
          rowContext.setSelected(context.isSelected())
        this.fireBindingEvent('selectionChanged', { context })
      })
    }
    this.staticFilterExpression = parameters.$filter ?? parameters.filter
    this.messages = computed(() => {
      const bindingPath = normalizeMessagePath(this.path).split('?')[0] ?? ''
      const targetMessages = new Set(this.model.getMessages(this.path))
      return this.model.getMessages().filter((message) => {
        if (targetMessages.has(message))
          return true
        return normalizeMessagePath(message.requestPath).split('?')[0] === bindingPath
      })
    })
    this.messageFilterAvailable = computed(() => this.messages.value.some((message) => {
      return [message.target, ...message.additionalTargets].some(target => Boolean(target && messageTargetHasEntityPredicate(this.path, target)))
    }))
    model.registerListBinding(this)
  }

  get parameters(): ODataListParameters {
    return this.parametersValue
  }

  /** Whether this binding's protocol supports SAP's OData V4 data aggregation parameter. */
  get supportsAggregation(): boolean {
    return this.model.version === '4.0'
  }

  /** Return the configured OData V4 group aggregation without exposing mutable binding state. */
  getAggregation(): ODataV4DataAggregation | undefined {
    const aggregation = this.parametersValue.$$aggregation
    return aggregation ? structuredClone(aggregation) : undefined
  }

  /** Configure simple OData V4 group aggregation and reload from the first page. */
  setAggregation(aggregation?: ODataV4DataAggregation, options?: { filterBeforeAggregation?: boolean }): Promise<ODataContext<T>[]> {
    validateODataV4Aggregation(this.model.version, aggregation)
    const filterBefore = options?.filterBeforeAggregation ?? this.parametersValue.$$aggregationFilterBefore
    return this.applyParameterChanges({
      $$aggregation: aggregation ? structuredClone(aggregation) : undefined,
      $$aggregationFilterBefore: aggregation && filterBefore ? true : undefined,
    })
  }

  getAggregationTotalQueryKey(): string {
    return JSON.stringify([this.parametersValue.$$aggregation, this.combinedFilterExpression(), this.parametersValue.$search, this.parametersValue.custom])
  }

  async requestAggregationGrandTotals(signal: AbortSignal): Promise<ODataEntity[]> {
    if (!this.supportsAggregation)
      throw new TypeError('Grand totals require an OData V4 list binding.')
    const aggregate = Object.fromEntries(Object.entries(this.parametersValue.$$aggregation?.aggregate ?? {}).filter(([, measure]) => measure.grandTotal))
    if (!Object.keys(aggregate).length)
      return []
    const params: ODataListParameters = {
      $filter: this.combinedFilterExpression(),
      $search: this.parametersValue.$search,
      custom: this.parametersValue.custom,
      $$aggregation: { aggregate },
      $$aggregationFilterBefore: true,
    }
    const rows: ODataEntity[] = []
    const pageSize = defaultODataListLength(this.model, this.parametersValue)
    const seen = new Set<string>()
    let continuation: string | undefined
    do {
      signal.throwIfAborted()
      const page: Awaited<ReturnType<ODataModel['readList']>> = await this.model.readList(this.path, rows.length, pageSize, params, signal, continuation)
      rows.push(...page.items)
      continuation = page.nextLink
      if (continuation && seen.has(continuation))
        throw new Error('The aggregation service returned a repeated continuation link.')
      if (continuation)
        seen.add(continuation)
      if (!continuation && (!page.items.length || (page.count === undefined ? page.items.length < pageSize : rows.length >= page.count)))
        break
    } while (!signal.aborted)
    signal.throwIfAborted()
    return rows
  }

  /** @internal */
  isAffectedBy(path: string): boolean {
    return this.requested && odataPathsAreRelated(this.path, path)
  }

  /** @internal */
  isRoot(): boolean {
    return true
  }

  /** @internal */
  requestAbsoluteSideEffects(groupId: string, absolutePaths: readonly string[]): Promise<void> {
    if (!this.requested)
      return Promise.resolve()

    const pathsByContext = new Map<ODataContext<T>, Set<string | null>>()
    for (const absolutePath of absolutePaths) {
      for (const context of this.contexts.value) {
        if (!context || !context.isAddressable || context.isTransient())
          continue
        const relativePath = relativeODataMetaPath(absolutePath, context.path)
        if (relativePath === undefined)
          continue
        const paths = pathsByContext.get(context) ?? new Set<string | null>()
        paths.add(relativePath || null)
        pathsByContext.set(context, paths)
      }
    }

    return Promise.all([...pathsByContext].map(([context, paths]) => context.requestSideEffects([...paths], groupId))).then(() => undefined)
  }

  /** Attach to SAP's inactive-context activation event. */
  attachCreateActivate(handler: ODataCreateActivateHandler<T>, listener?: unknown): this {
    this.createActivateHandlers.push({ handler, listener })
    return this
  }

  /** Detach one registration of an inactive-context activation handler. */
  detachCreateActivate(handler: ODataCreateActivateHandler<T>, listener?: unknown): this {
    const registrationIndex = this.createActivateHandlers.findIndex(registration => registration.handler === handler && registration.listener === listener)
    if (registrationIndex >= 0)
      this.createActivateHandlers.splice(registrationIndex, 1)
    return this
  }

  attachChange(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('change', handler, listener)
  }

  detachChange(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('change', handler, listener)
  }

  attachDataRequested(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('dataRequested', handler, listener)
  }

  detachDataRequested(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('dataRequested', handler, listener)
  }

  attachDataReceived(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('dataReceived', handler, listener)
  }

  detachDataReceived(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('dataReceived', handler, listener)
  }

  attachSelectionChanged(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('selectionChanged', handler, listener)
  }

  detachSelectionChanged(handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('selectionChanged', handler, listener)
  }

  private attachBindingEvent(name: ODataListBindingEventName, handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    const listeners = this.bindingEventListeners.get(name) ?? []
    listeners.push({ handler, listener })
    this.bindingEventListeners.set(name, listeners)
    return this
  }

  private detachBindingEvent(name: ODataListBindingEventName, handler: ODataListBindingEventHandler<T>, listener?: unknown): this {
    const listeners = this.bindingEventListeners.get(name)
    if (!listeners)
      return this
    const registrationIndex = listeners.findIndex(registration => registration.handler === handler && registration.listener === listener)
    if (registrationIndex >= 0)
      listeners.splice(registrationIndex, 1)
    if (!listeners.length)
      this.bindingEventListeners.delete(name)
    return this
  }

  private fireBindingEvent(name: ODataListBindingEventName, parameters: ODataListBindingEventParameters): void {
    if (this.destroyed)
      return
    const event: ODataListBindingEvent<T> = {
      getId: () => name,
      getSource: () => this,
      getParameter: <TValue = unknown>(parameterName: string) => parameters[parameterName as keyof ODataListBindingEventParameters] as TValue | undefined,
      getParameters: () => parameters,
    }
    for (const entry of [...(this.bindingEventListeners.get(name) ?? [])]) {
      try {
        entry.handler.call(entry.listener ?? this, event)
      }
      catch (error) {
        console.error(`Error in OData list binding ${name} event listener.`, error)
      }
    }
  }

  private fireDataRequested(): void {
    if (this.model.version === '2.0') {
      if (this.pendingV2DataRequestCount === 0) {
        this.pendingV2DataRequestEvent = true
        this.fireBindingEvent('dataRequested', {})
      }
      this.pendingV2DataRequestCount++
      return
    }
    this.fireBindingEvent('dataRequested', {})
  }

  private fireDataReceived(parameters: ODataListBindingEventParameters, canceled = false): void {
    if (this.model.version === '2.0') {
      this.pendingV2DataRequestCount = Math.max(0, this.pendingV2DataRequestCount - 1)
      if (this.pendingV2DataRequestCount > 0 || !this.pendingV2DataRequestEvent)
        return
      this.pendingV2DataRequestEvent = false
      this.fireBindingEvent('dataReceived', canceled || parameters.error ? {} : parameters)
      return
    }
    this.fireBindingEvent('dataReceived', canceled ? { data: {} } : parameters)
  }

  private fireCreateActivate(context: ODataContext<T>, activate: () => void): boolean {
    let defaultPrevented = false
    const event: ODataCreateActivateEvent<T> = {
      context,
      getId: () => 'createActivate',
      getSource: () => this,
      getParameters: () => ({ context }),
      getParameter: () => context,
      preventDefault: () => { defaultPrevented = true },
      isDefaultPrevented: () => defaultPrevented,
    }
    for (const registration of [...this.createActivateHandlers])
      registration.handler.call(registration.listener ?? this, event)
    if (defaultPrevented)
      return false
    activate()
    return true
  }

  /** Create a transient row immediately and POST its current values through the update group. */
  create(initialData: Partial<T> = {}, options: ODataListBindingCreateOptions = {}): ODataContext<T> {
    if (this.destroyed)
      throw new Error('Cannot create a context in a destroyed OData list binding.')
    if (options.atEnd && this.parameters.$count !== true && this.length.value === undefined)
      throw new Error('Creating at the end requires a requested OData list length.')

    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
    const groupId = options.groupId ?? this.model.defaultUpdateGroupId
    const expand = options.expand?.trim() || undefined
    if (expand && this.model.version !== '2.0')
      throw new TypeError('The expand option for transient creation is only supported by OData V2.')
    if (expand && groupId === '$direct')
      throw new Error('The expand option for transient creation requires batch mode.')
    const path = `${this.path.replace(/\/+$/, '')}/$ui5-vue-${++transientContextSequence}`
    let cancelTransient = () => {}
    const context = this.model.createContext<T>(path, { ...initialData } as T, false, true, async (target, deleteOptions) => {
      if (target.isTransient()) {
        cancelTransient()
        return
      }
      if (!target.isAddressable)
        throw new TypeError('The OData context has no service entity identity and cannot be deleted.')
      await this.model.delete(target.path, {
        ...deleteOptions,
        groupId: deleteOptions.groupId ?? this.model.defaultUpdateGroupId,
      })
      this.removeContext(target)
    })
    if (this.model.version === '4.0')
      context.setSelectionChangedHandler(changedContext => this.fireBindingEvent('selectionChanged', { context: changedContext }))
    setTransientContextCollectionPath(context, this.path)
    cancelTransient = () => {
      controller.abort()
      this.createControllers.delete(context)
      this.removeContext(context)
      context.rejectCreation(new DOMException('The transient OData entity was cancelled before creation.', 'AbortError'))
    }
    controller.signal.addEventListener('abort', () => options.signal?.removeEventListener('abort', cancelTransient), { once: true })
    this.localContexts.push({ context, atEnd: options.atEnd ?? false })
    this.createControllers.set(context, controller)
    this.rebuildContexts()
    if (options.signal?.aborted) {
      cancelTransient()
      return context
    }
    options.signal?.addEventListener('abort', cancelTransient, { once: true })

    const startCreation = () => {
      void this.model.createTransientEntity<T>(this.path, () => context.getObject<T>(), {
        ...options,
        expand,
        groupId,
        signal,
      }, (error) => {
        this.error.value = error
        options.onError?.(error)
      }, () => {
        cancelTransient()
      }, context.getPath()).then(async ({ entity, location, response }) => {
        if (controller.signal.aborted)
          return
        options.signal?.removeEventListener('abort', cancelTransient)
        const canonicalPath = await this.model.resolveCreatedEntityPath(this.path, entity, location)
        this.error.value = undefined
        context.markCreated(canonicalPath, entity)
        completeDeepCreateChildren(context)
        this.createControllers.delete(context)
        options.onSuccess?.(entity, response)
        await this.model.notifyWriteSucceeded(this.path, options.refreshAfterChange)
      }).catch((cause) => {
        this.createControllers.delete(context)
        if (controller.signal.aborted)
          return
        const error = cause instanceof Error ? cause : new Error(String(cause))
        this.error.value = error
        context.failCreation(error)
        options.onError?.(error)
      })
    }
    if (options.inactive)
      context.setInactiveActivationHandler(() => this.fireCreateActivate(context, startCreation))
    else
      startCreation()
    return context
  }

  hasPendingChanges(): boolean {
    return this.localContexts.some(({ context }) => context.isTransient() === true && !context.isInactive())
  }

  /** Number of server rows loaded, excluding locally created contexts. */
  getLoadedContextCount(): number {
    return this.serverContexts.length
  }

  /** Return every currently materialized context without issuing another request. */
  getAllCurrentContexts(): ODataContext<T>[] {
    return this.contexts.value.filter((context): context is ODataContext<T> => Boolean(context))
  }

  /** Return the server length, or SAP's paging estimate while the final length is unknown. */
  getLength(): number {
    const createdCount = this.localContexts.length
    if (this.length.value !== undefined)
      return this.length.value + createdCount

    const loadedLength = this.serverContexts.length
    if (this.model.version === '4.0') {
      const knownContexts = loadedLength + createdCount
      return knownContexts > 0 ? knownContexts + 10 : 0
    }
    if (loadedLength === 0)
      return createdCount

    const estimate = this.lastRequestedLength || this.parameters.pageSize || 10
    return loadedLength + estimate + createdCount
  }

  /** Whether the server has established the final list length. */
  isLengthFinal(): boolean {
    return this.length.value !== undefined
  }

  /** Return the final number of list entries, or undefined while the length is estimated. */
  getCount(): number | undefined {
    // The header context carries `$count` only when the binding has one; a list without it (for example one reached
    // through a navigation property) still knows the final length the server reported.
    const headerCount = this.model.version === '4.0' ? this.headerContext?.getProperty<number>('$count') : undefined
    if (headerCount !== undefined)
      return headerCount
    if (!this.isLengthFinal())
      return undefined
    return this.getLength() - this.localContexts.filter(({ context }) => context.isInactive()).length
  }

  /** Return the header context for an absolute OData V4 list binding. */
  getHeaderContext(): ODataContext<T> | undefined {
    return this.headerContext
  }

  /** Return an unpaged OData V4 URL for downloading the bound collection. */
  getDownloadUrl(): string {
    if (this.model.version !== '4.0')
      throw new TypeError('getDownloadUrl is only supported by OData V4 list bindings.')
    if (this.path.includes('/$ui5-vue-'))
      throw new Error('Must not call getDownloadUrl when the binding is part of a deep create.')
    return this.model.getListDownloadUrl(this.path, this.parametersValue)
  }

  /** Promise-based download URL API for Vue setup code. */
  requestDownloadUrl(): Promise<string> {
    try {
      return Promise.resolve(this.getDownloadUrl())
    }
    catch (error) {
      return Promise.reject(error)
    }
  }

  /** Whether this binding is suspended. */
  isSuspended(): boolean {
    return this.suspended
  }

  /** Suspend this binding and defer refreshes. V4 root bindings cannot suspend with pending changes. */
  suspend(): this {
    if (this.destroyed)
      throw new Error('Cannot suspend a destroyed OData list binding.')
    if (this.model.version === '4.0') {
      if (this.suspended)
        throw new Error('Cannot suspend an already suspended OData V4 list binding.')
      if (this.hasPendingChanges())
        throw new Error('Cannot suspend an OData V4 list binding while changes are pending.')
      this.pendingRefresh ||= !this.requested || this.controllers.size > 0
      this.generation++
      for (const controller of this.controllers)
        controller.abort()
      this.controllers.clear()
      this.loading.value = false
    }
    else if (!this.requested) {
      this.pendingRefresh = true
    }
    this.suspended = true
    return this
  }

  /** Resume the binding and run a deferred refresh, if one was requested while suspended. */
  resume(): this {
    if (this.model.version === '4.0' && !this.suspended)
      throw new Error('Cannot resume an OData V4 list binding that is not suspended.')
    if (!this.suspended)
      return this
    this.suspended = false
    if (this.pendingRefresh) {
      this.pendingRefresh = false
      void this.refresh().catch(() => undefined)
    }
    return this
  }

  /** Merge or remove server query options and reload the list from the first page. */
  async changeParameters(parameters: Partial<ODataListParameters>): Promise<ODataContext<T>[]> {
    const replacesStaticFilter = Object.hasOwn(parameters, '$filter') || Object.hasOwn(parameters, 'filter')
    if (replacesStaticFilter) {
      this.staticFilterExpression = parameters.$filter ?? parameters.filter ?? undefined
      this.directFilterExpression = undefined
    }

    const effectiveParameters = replacesStaticFilter
      ? { ...parameters, $filter: this.combinedFilterExpression(), filter: undefined }
      : parameters
    return this.applyParameterChanges(effectiveParameters)
  }

  /**
   * Set the default refresh window without invalidating cached contexts.
   * @internal
   */
  setRequestPageSize(pageSize: number | undefined): void {
    this.parametersValue = { ...this.parametersValue, pageSize }
  }

  private async applyParameterChanges(parameters: Partial<ODataListParameters>): Promise<ODataContext<T>[]> {
    if (this.hasPendingChanges())
      throw new Error('Cannot change OData list parameters while transient entities are pending.')

    const next = { ...this.parametersValue } as Record<string, unknown>
    let changed = false
    for (const [name, value] of Object.entries(parameters)) {
      if (value === undefined) {
        if (Object.hasOwn(next, name)) {
          delete next[name]
          changed = true
        }
      }
      else if (!Object.is(next[name], value)) {
        next[name] = value
        changed = true
      }
    }
    if (!changed)
      return this.contexts.value.filter((context): context is ODataContext<T> => Boolean(context))

    this.parametersValue = next as ODataListParameters
    if (this.suspended) {
      this.pendingRefresh = true
      return this.contexts.value.filter((context): context is ODataContext<T> => Boolean(context))
    }
    return this.refresh()
  }

  sort(sorters: ODataSorter[] = []): Promise<ODataContext<T>[]> {
    for (const sorter of sorters) {
      if (!sorter.path.trim())
        throw new TypeError('An OData sorter path must not be empty.')
    }
    const orderby = sorters.map(sorter => `${sorter.path} ${sorter.descending ? 'desc' : 'asc'}`).join(',')
    return this.changeParameters({ $orderby: orderby || undefined, orderby: undefined })
  }

  /** Apply table sorters and filters together with one page-one server refresh. */
  applyQuery(sorters: ODataSorter[], filters?: ODataFilterInput | null, filterType: ODataFilterType = this.model.version === '2.0' ? 'Control' : 'Application', boundFilters?: ODataFilterInput | null, aggregation?: ODataV4DataAggregation | null): Promise<ODataContext<T>[]> {
    for (const sorter of sorters) {
      if (!sorter.path.trim())
        throw new TypeError('An OData sorter path must not be empty.')
    }
    if (aggregation !== undefined)
      validateODataV4Aggregation(this.model.version, aggregation ?? undefined)
    this.updateFilterState(filters, filterType)
    if (boundFilters !== undefined)
      this.updateFilterState(boundFilters, 'ApplicationBound')
    const orderby = sorters.map(sorter => `${sorter.path} ${sorter.descending ? 'desc' : 'asc'}`).join(',')
    return this.applyParameterChanges({
      $orderby: orderby || undefined,
      orderby: undefined,
      $filter: this.combinedFilterExpression(),
      filter: undefined,
      ...(aggregation !== undefined ? { $$aggregation: aggregation ? structuredClone(aggregation) : undefined } : {}),
    })
  }

  filter(filters?: ODataFilterInput | null, filterType: ODataFilterType = this.model.version === '2.0' ? 'Control' : 'Application'): Promise<ODataContext<T>[]> {
    this.updateFilterState(filters, filterType)
    return this.applyParameterChanges({ $filter: this.combinedFilterExpression(), filter: undefined })
  }

  private updateFilterState(filters: ODataFilterInput | null | undefined, filterType: ODataFilterType): void {
    if (this.hasPendingChanges())
      throw new Error('Cannot change OData list parameters while transient entities are pending.')
    if (typeof filters !== 'string' && !['Application', 'ApplicationBound', 'Control'].includes(filterType))
      throw new TypeError(`Unsupported OData filter type "${filterType}".`)

    if (typeof filters === 'string') {
      this.directFilterExpression = filters.trim() || undefined
      this.applicationFilters = []
      this.boundApplicationFilters = []
      this.controlFilters = []
    }
    else {
      this.directFilterExpression = undefined
      const normalized = filters == null ? [] : Array.isArray(filters) ? [...filters] : [filters]
      switch (filterType) {
        case 'Control':
          this.controlFilters = normalized as ODataFilterDescriptor[]
          break
        case 'ApplicationBound':
          this.boundApplicationFilters = normalized as ODataFilterDescriptor[]
          break
        case 'Application':
          if (this.messageFilter && this.savedApplicationFilters) {
            this.savedApplicationFilters = normalized as ODataFilterDescriptor[]
            this.applicationFilters = [this.messageFilter]
          }
          else {
            this.applicationFilters = normalized as ODataFilterDescriptor[]
          }
          break
        default:
          throw new TypeError(`Unsupported OData filter type "${filterType}".`)
      }
    }
  }

  private combinedFilterExpression(): string | undefined {
    const dynamicExpressions = [
      serializeODataFilters([...this.applicationFilters, ...this.boundApplicationFilters], this.model.version),
      serializeODataFilters(this.controlFilters, this.model.version),
    ].filter((expression): expression is string => Boolean(expression))
    if (!this.staticFilterExpression && this.directFilterExpression && dynamicExpressions.length === 0)
      return this.directFilterExpression
    const expressions = [this.staticFilterExpression, this.directFilterExpression, ...dynamicExpressions].filter((expression): expression is string => Boolean(expression?.trim()))
    return expressions.length ? expressions.map(expression => `(${expression})`).join(' and ') : undefined
  }

  /** Build a server filter for entities identified by binding-related message targets. */
  getMessageFilterForMessages(filterMessage?: (message: ODataMessage) => boolean, keyProperties: readonly ODataMessageKeyProperty[] = []): ODataFilterDescriptor | null {
    const filters = new Map<string, ODataFilterDescriptor>()
    for (const message of this.messages.value) {
      if (filterMessage && !filterMessage(message))
        continue
      for (const target of [message.target, ...message.additionalTargets]) {
        if (!target)
          continue
        const filter = messageTargetFilter(this.path, target, keyProperties)
        if (filter)
          filters.set(JSON.stringify(filter), filter)
      }
    }

    const uniqueFilters = [...filters.values()]
    if (!uniqueFilters.length)
      return null
    return uniqueFilters.length === 1 ? uniqueFilters[0]! : { filters: uniqueFilters, and: false }
  }

  requestFilterForMessages(filterMessage?: (message: ODataMessage) => boolean): Promise<ODataFilterDescriptor | null> {
    const hasFilterableTarget = this.messages.value.some((message) => {
      return (!filterMessage || filterMessage(message))
        && [message.target, ...message.additionalTargets].some(target => Boolean(target && messageTargetHasEntityPredicate(this.path, target)))
    })
    if (!hasFilterableTarget)
      return Promise.resolve(null)
    return this.model.requestKeyPropertiesByPath(this.path).then(keyProperties => this.getMessageFilterForMessages(filterMessage, keyProperties))
  }

  /** Temporarily replace application filters with the message filter, preserving them for clear. */
  async applyMessageFilter(filter: ODataFilterDescriptor): Promise<ODataContext<T>[]> {
    if (!this.savedApplicationFilters)
      this.savedApplicationFilters = [...this.applicationFilters]
    this.messageFilter = filter
    this.applicationFilters = [filter]
    return this.applyParameterChanges({ $filter: this.combinedFilterExpression(), filter: undefined })
  }

  /** Restore the application filter state that was active before message filtering. */
  async clearMessageFilter(): Promise<ODataContext<T>[]> {
    if (!this.savedApplicationFilters)
      return this.contexts.value.filter((context): context is ODataContext<T> => Boolean(context))
    this.applicationFilters = this.savedApplicationFilters
    this.savedApplicationFilters = undefined
    this.messageFilter = undefined
    return this.applyParameterChanges({ $filter: this.combinedFilterExpression(), filter: undefined })
  }

  async requestContexts(start = 0, length?: number): Promise<ODataContext<T>[]> {
    if (this.model.version === '4.0' && this.suspended)
      throw new Error('Cannot request contexts from a suspended OData V4 list binding.')
    const requestedLength = length ?? defaultODataListLength(this.model, this.parameters)
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(requestedLength) || requestedLength < 1)
      throw new RangeError('The context start must be non-negative and the length must be a positive integer.')
    if (!this.hasHierarchicalAggregation()) {
      const frontContextCount = this.localContexts.filter(entry => !entry.atEnd).length
      const serverStart = Math.max(0, start - frontContextCount)
      const serverEnd = Math.max(serverStart, start + requestedLength - frontContextCount)

      await this.requestMissingServerContexts(serverStart, serverEnd)
      return this.contexts.value.slice(start, start + requestedLength).filter((context): context is ODataContext<T> => Boolean(context))
    }

    while (start + requestedLength > this.contexts.value.length && this.hasMore.value) {
      const firstMissingRoot = this.serverContexts.findIndex(context => !context)
      const rootIndex = firstMissingRoot < 0 ? this.serverContexts.length : firstMissingRoot
      const rootPageSize = defaultODataListLength(this.model, this.parameters)
      const rootStart = this.continuationLinks.has(rootIndex) ? rootIndex : Math.floor(rootIndex / rootPageSize) * rootPageSize
      const previousLength = this.contexts.value.length
      await this.requestContextsInGroup(rootStart, rootPageSize)
      if (this.contexts.value.length <= previousLength)
        break
    }

    const end = Math.min(start + requestedLength, this.contexts.value.length)
    for (let visibleIndex = start; visibleIndex < end; visibleIndex++) {
      const owner = this.aggregationPlaceholderOwners.get(visibleIndex)
      if (!owner)
        continue
      if (owner.parent) {
        await this.requestAggregationChildPage(owner.parent, owner.index)
      }
      else {
        await this.requestRootContextThrough(owner.index)
      }
    }
    return this.contexts.value.slice(start, start + requestedLength).filter((context): context is ODataContext<T> => Boolean(context))
  }

  private async requestMissingServerContexts(start: number, end: number): Promise<void> {
    const generation = this.generation
    let scanEnd = end
    const hasLoadedContext = (index: number) => {
      if (!this.loadedServerIndices.has(index))
        return false
      const context = this.serverContexts[index]
      return !context || context.getProperty('__metadata/invalid') !== true
    }
    const countLoaded = () => {
      let count = 0
      for (let index = start; index < scanEnd; index++) {
        if (hasLoadedContext(index))
          count++
      }
      return count
    }

    while (start < scanEnd && generation === this.generation && !this.destroyed) {
      const missingRanges: Array<{ start: number, end: number }> = []
      let rangeStart = -1
      for (let index = start; index < scanEnd; index++) {
        if (!hasLoadedContext(index)) {
          if (rangeStart < 0)
            rangeStart = index
        }
        else if (rangeStart >= 0) {
          missingRanges.push({ start: rangeStart, end: index })
          rangeStart = -1
        }
      }
      if (rangeStart >= 0)
        missingRanges.push({ start: rangeStart, end: scanEnd })
      if (missingRanges.length === 0)
        return

      const overlappingRequests = [...this.pendingContextRequests.values()].filter(request =>
        request.generation === this.generation
        && missingRanges.some(range => request.start < range.end && request.end > range.start),
      )
      const loadedBefore = countLoaded()
      if (overlappingRequests.length > 0) {
        await Promise.all(overlappingRequests.map(request => request.promise))
        if (this.length.value !== undefined)
          scanEnd = Math.min(scanEnd, this.length.value)
        if (countLoaded() === loadedBefore)
          return
        continue
      }

      const requests = missingRanges.map(({ start, end }) => this.requestServerRange(start, end - start))
      await Promise.all(requests)
      if (this.length.value !== undefined)
        scanEnd = Math.min(scanEnd, this.length.value)
      if (countLoaded() === loadedBefore)
        return
    }
  }

  private requestServerRange(start: number, length: number, groupId?: string): Promise<ODataContext<T>[]> {
    const generation = this.generation
    const end = start + length
    const key = `${generation}:${start}:${end}`
    const request = this.requestContextsInGroup(start, length, groupId)
    const entry = { start, end, generation, promise: request.then(() => undefined) }
    this.pendingContextRequests.set(key, entry)
    void entry.promise.finally(() => {
      if (this.pendingContextRequests.get(key) === entry)
        this.pendingContextRequests.delete(key)
    }).catch(() => undefined)
    return request
  }

  private async requestRootContextThrough(index: number): Promise<void> {
    const pageSize = defaultODataListLength(this.model, this.parameters)
    let firstMissing = this.serverContexts.findIndex(context => !context)
    while (firstMissing >= 0 && firstMissing <= index && this.hasMore.value) {
      const start = this.continuationLinks.has(firstMissing) ? firstMissing : Math.floor(firstMissing / pageSize) * pageSize
      const loadedBefore = this.serverContexts.filter(Boolean).length
      await this.requestContextsInGroup(start, pageSize)
      if (this.serverContexts.filter(Boolean).length <= loadedBefore)
        return
      firstMissing = this.serverContexts.findIndex(context => !context)
    }
  }

  private hasHierarchicalAggregation(): boolean {
    return this.model.version === '4.0' && Boolean(this.parametersValue.$$aggregation?.groupLevels?.length)
  }

  private async requestContextsInGroup(start: number, length: number, groupId?: string): Promise<ODataContext<T>[]> {
    if (this.destroyed)
      throw new Error('Cannot request contexts from a destroyed OData list binding.')
    if (this.model.version === '4.0' && this.suspended)
      throw new Error('Cannot request contexts from a suspended OData V4 list binding.')
    if (!Number.isInteger(start) || start < 0 || !Number.isInteger(length) || length < 1)
      throw new RangeError('The context start must be non-negative and the length must be a positive integer.')

    this.requested = true
    this.lastRequestedLength = length
    const requestGeneration = this.generation
    const bindingContextLengthBeforeRead = this.contexts.value.length
    const controller = new AbortController()
    this.controllers.add(controller)
    this.loading.value = true
    this.error.value = undefined
    let receivedError: Error | undefined
    let receivedData: unknown
    let requestWasCanceled = false
    this.fireDataRequested()

    try {
      const continuationLink = this.continuationLinks.get(start)
      const parameters = { ...this.parametersValue, $filter: this.combinedFilterExpression() }
      if (this.hasHierarchicalAggregation()) {
        parameters.$$aggregationLevel ??= 1
        parameters.$count = true
      }
      else if (this.model.version === '4.0' && parameters.$$countOnce && this.length.value !== undefined) {
        parameters.$count = false
      }
      const countMode = this.model.version === '2.0'
        ? parameters.$count === false
          ? 'None'
          : parameters.$count === true && parameters.countMode === undefined
            ? 'InlineRepeat'
            : parameters.countMode ?? 'Request'
        : undefined
      const requestInlineCount = countMode === 'InlineRepeat'
        || ((countMode === 'Inline' || countMode === 'Both') && this.length.value === undefined)

      let groupedCountRequest: Promise<void> | undefined
      if ((countMode === 'Request' || countMode === 'Both') && this.length.value === undefined) {
        if (groupId && groupId !== '$direct') {
          // Queue the count and data reads in the same batch before awaiting either.
          groupedCountRequest = this.requestListCount(parameters, controller.signal, groupId)
            .then((count) => {
              if (requestGeneration === this.generation && !this.destroyed)
                this.setKnownCount(count)
            })
            .catch(() => undefined)
        }
        else {
          try {
            const count = await this.requestListCount(parameters, controller.signal)
            if (requestGeneration !== this.generation || this.destroyed)
              return []
            this.setKnownCount(count)
          }
          catch {
            if (requestGeneration !== this.generation || this.destroyed || controller.signal.aborted)
              return []
            // SAP treats a failed count request as non-fatal and still loads the data page.
          }
        }
      }

      if ((countMode === 'Inline' || countMode === 'Both') && !requestInlineCount)
        parameters.countMode = 'None'

      const page = await this.model.readList<T>(this.path, start, length, parameters, controller.signal, continuationLink, groupId)
      receivedData = page.data ?? page
      if (groupedCountRequest)
        await groupedCountRequest
      if (requestGeneration !== this.generation || this.destroyed)
        return []

      for (const pageStart of this.continuationLinks.keys()) {
        if (pageStart >= start)
          this.continuationLinks.delete(pageStart)
      }

      const nextContexts = [...this.serverContexts]
      page.items.forEach((item, offset) => {
        const index = start + offset
        this.loadedServerIndices.add(index)
        const previous = nextContexts[index]
        const aggregationItem = this.hasHierarchicalAggregation()
          ? this.withAggregationNodeState(item, parameters.$$aggregationLevel ?? 1)
          : item
        const identity = entityContextIdentity(this.model, this.path, aggregationItem, index)
        if (this.model.version === '2.0' && identity.isAddressable) {
          const collectionPath = `/${this.path.replace(/^\/+|\/+$/g, '')}`
          rememberCanonicalPath(this.model, `${collectionPath}/${index}`, identity.path)
        }
        if (previous) {
          replaceContextFromServer(previous, aggregationItem)
        }
        else {
          nextContexts[index] = this.createBoundContext(
            this.aggregationContextPath(identity.path, aggregationItem, parameters.$$aggregationLevel ?? 1),
            aggregationItem,
            this.hasHierarchicalAggregation() ? false : identity.isAddressable,
          )
        }
      })
      this.serverContexts = nextContexts
      if (page.count !== undefined && this.hasHierarchicalAggregation()) {
        this.rootLength = page.count
        this.serverContexts.length = Math.max(this.serverContexts.length, page.count)
      }
      this.rebuildContexts()
      if (page.nextLink)
        this.continuationLinks.set(start + page.items.length, page.nextLink)
      if (page.count !== undefined && (this.model.version !== '2.0' || requestInlineCount)) {
        this.setKnownCount(page.count)
        if (this.hasHierarchicalAggregation())
          this.rootLength = page.count
      }
      const knownLength = this.hasHierarchicalAggregation() ? this.rootLength : this.length.value
      this.hasMore.value = page.nextLink !== undefined || (continuationLink
        ? false
        : knownLength === undefined
          ? page.items.length === length
          : start + page.items.length < knownLength)
      const emptyReadStartedBeyondKnownRange = this.model.version === '4.0'
        && page.items.length === 0
        && start > bindingContextLengthBeforeRead
      if (knownLength === undefined && !this.hasMore.value && !emptyReadStartedBeyondKnownRange)
        this.setKnownCount(Math.max(this.serverContexts.length, start + page.items.length))
      if (this.hasHierarchicalAggregation())
        this.updateHierarchicalLength()
      return this.serverContexts.slice(start, start + length).filter((context): context is ODataContext<T> => Boolean(context))
    }
    catch (cause) {
      if (requestGeneration !== this.generation || this.destroyed || controller.signal.aborted) {
        requestWasCanceled = true
        return []
      }
      const error = cause instanceof Error ? cause : new Error(String(cause))
      this.error.value = error
      receivedError = error
      throw error
    }
    finally {
      this.controllers.delete(controller)
      if (requestGeneration === this.generation)
        this.loading.value = this.controllers.size > 0
      this.fireDataReceived(receivedError ? { error: receivedError } : this.dataReceivedParameters(receivedData), requestWasCanceled)
    }
  }

  private requestListCount(parameters: ODataListParameters, signal: AbortSignal, groupId?: string): Promise<number> {
    if (!this.countRequest) {
      const request = this.model.readListCount(this.path, parameters, signal, groupId)
      this.countRequest = request
      void request.finally(() => {
        if (this.countRequest === request)
          this.countRequest = undefined
      }).catch(() => undefined)
    }
    return this.countRequest
  }

  private setKnownCount(count: number): void {
    this.length.value = count
    this.headerContext?.setProperty('$count', count)
  }

  private async requestHeaderProperty(path: string): Promise<unknown> {
    if (path !== '$count')
      throw new TypeError(`The list header context only supports the $count property: ${path}`)
    if (this.model.version !== '4.0' || !this.headerContext)
      throw new TypeError('A header context is only available for absolute OData V4 list bindings.')
    if (this.length.value !== undefined)
      return this.headerContext.getProperty('$count')

    const requestGeneration = this.generation
    const controller = new AbortController()
    this.controllers.add(controller)
    this.loading.value = true
    this.fireDataRequested()
    let requestError: Error | undefined
    let canceled = false
    try {
      const parameters = { ...this.parametersValue, $filter: this.combinedFilterExpression() }
      const count = await this.requestListCount(parameters, controller.signal)
      if (requestGeneration !== this.generation || this.destroyed || controller.signal.aborted) {
        canceled = true
        throw new DOMException('The OData count request was cancelled.', 'AbortError')
      }
      this.setKnownCount(count)
      return count
    }
    catch (cause) {
      requestError = cause instanceof Error ? cause : new Error(String(cause))
      throw requestError
    }
    finally {
      this.controllers.delete(controller)
      if (requestGeneration === this.generation)
        this.loading.value = this.controllers.size > 0
      this.fireDataReceived(requestError ? { error: requestError } : { data: {} }, canceled)
    }
  }

  async refresh(groupId?: string): Promise<ODataContext<T>[]> {
    if (this.suspended) {
      this.pendingRefresh = true
      return this.contexts.value.filter((context): context is ODataContext<T> => Boolean(context))
    }
    if (this.hasPendingChanges())
      throw new Error('Cannot refresh an OData list binding while it has transient entities.')
    clearCanonicalPathsForCollection(this.model, this.path)
    this.generation++
    for (const controller of this.controllers)
      controller.abort()
    this.controllers.clear()
    this.serverContexts = []
    this.loadedServerIndices.clear()
    this.localContexts = []
    this.aggregationChildren.clear()
    this.aggregationPageRequests.clear()
    this.expandedAggregationContexts.clear()
    this.aggregationPlaceholderOwners.clear()
    this.rootLength = undefined
    this.rebuildContexts()
    this.continuationLinks.clear()
    this.countRequest = undefined
    this.length.value = undefined
    this.headerContext?.setProperty('$count', undefined)
    this.lastRequestedLength = 0
    this.hasMore.value = true
    this.loading.value = false
    this.error.value = undefined
    const pageSize = defaultODataListLength(this.model, this.parameters)
    return this.hasHierarchicalAggregation() || groupId !== undefined
      ? this.requestContextsInGroup(0, pageSize, groupId)
      : this.requestServerRange(0, pageSize, groupId)
  }

  destroy(): void {
    if (this.destroyed)
      return
    this.destroyed = true
    this.generation++
    for (const controller of this.controllers)
      controller.abort()
    this.controllers.clear()
    for (const [context, controller] of this.createControllers) {
      controller.abort()
      context.rejectCreation(new DOMException('The OData list binding was destroyed before entity creation completed.', 'AbortError'))
    }
    this.createControllers.clear()
    this.localContexts = this.localContexts.filter(({ context }) => context.isTransient() !== true)
    for (const context of this.getAllCurrentContexts())
      context.setSelectionChangedHandler(undefined)
    this.headerContext?.setSelectionChangedHandler(undefined)
    this.rebuildContexts()
    this.loading.value = false
    this.bindingEventListeners.clear()
    this.model.unregisterListBinding(this)
  }

  private createBoundContext(path: string, entity: T, isAddressable: boolean): ODataContext<T> {
    const context = this.model.createContext(path, entity, isAddressable, false, async (target, options) => {
      if (!target.isAddressable)
        throw new TypeError('The OData context has no service entity identity and cannot be deleted.')
      await this.model.delete(target.path, {
        ...options,
        groupId: options.groupId ?? this.model.defaultUpdateGroupId,
      })
      this.removeContext(target)
    })
    if (this.model.version === '4.0')
      context.setSelectionChangedHandler(changedContext => this.fireBindingEvent('selectionChanged', { context: changedContext }))
    context.setExpansionHandler((target, expanded) => this.setAggregationExpanded(target as ODataContext<T>, expanded))
    rememberBoundCollectionPath(context, this.path)
    return context
  }

  private removeContext(context: ODataContext<T>): void {
    context.setSelectionChangedHandler(undefined)
    const serverIndex = this.serverContexts.indexOf(context)
    if (serverIndex >= 0)
      this.serverContexts[serverIndex] = undefined
    this.localContexts = this.localContexts.filter(entry => entry.context !== context)
    this.rebuildContexts()
  }

  private rebuildContexts(): void {
    const front = this.localContexts.filter(entry => !entry.atEnd).map(entry => entry.context)
    const end = this.localContexts.filter(entry => entry.atEnd).map(entry => entry.context)
    const visible: Array<ODataContext<T> | undefined> = [...front]
    const placeholders = new Map<number, ODataAggregationPlaceholder>()
    const appendContext = (context: ODataContext<T> | undefined, parent?: ODataContext<T>, childIndex = 0) => {
      const visibleIndex = visible.length
      visible.push(context)
      if (!context) {
        placeholders.set(visibleIndex, { parent, index: childIndex })
        return
      }
      if (!this.expandedAggregationContexts.has(context))
        return
      const children = this.aggregationChildren.get(context)?.contexts ?? []
      for (let index = 0; index < children.length; index++)
        appendContext(children[index], context, index)
    }
    for (let index = 0; index < this.serverContexts.length; index++)
      appendContext(this.serverContexts[index], undefined, index)
    visible.push(...end)
    this.contexts.value = visible
    this.aggregationPlaceholderOwners = placeholders
    if (this.hasHierarchicalAggregation())
      this.updateHierarchicalLength()
    this.fireBindingChange('Change')
  }

  private fireBindingChange(reason: string): void {
    if (!this.suspended)
      this.fireBindingEvent('change', { reason })
  }

  private dataReceivedParameters(data: unknown): ODataListBindingEventParameters {
    return this.model.version === '4.0' ? { data: {} } : { data }
  }

  private withAggregationNodeState(entity: T, level: number): T {
    const result: ODataEntity = { ...entity }
    result['@$ui5.node.level'] = level
    if (this.canExpandAggregationLevel(level))
      result['@$ui5.node.isExpanded'] = false
    else
      delete result['@$ui5.node.isExpanded']
    return result as T
  }

  private canExpandAggregationLevel(level: number): boolean {
    const aggregation = this.parametersValue.$$aggregation
    if (!aggregation)
      return false
    const groupLevels = aggregation.groupLevels ?? []
    return level < groupLevels.length
      || (level <= groupLevels.length && Object.keys(aggregation.group ?? {}).some(path => !groupLevels.includes(path)))
  }

  private aggregationContextPath(fallback: string, entity: T, level: number): string {
    if (!this.hasHierarchicalAggregation())
      return fallback
    const aggregation = this.parametersValue.$$aggregation!
    const groupLevels = aggregation.groupLevels!
    const paths = level > groupLevels.length
      ? [...groupLevels, ...Object.keys(aggregation.group ?? {}).sort()]
      : groupLevels.slice(0, level)
    const unitPaths = Object.values(aggregation.aggregate ?? {}).flatMap(measure => measure.unit ? [measure.unit] : [])
    const key = [...new Set([...paths, ...unitPaths])].map(path => [path, path.split('/').filter(Boolean).reduce<unknown>((value, segment) => {
      return value && typeof value === 'object' ? (value as ODataEntity)[segment] : undefined
    }, entity)] as const)
    return `/${this.path.replace(/^\/+/, '').replace(/\/+$/, '')}/$aggregate/${encodeURIComponent(JSON.stringify(key))}`
  }

  private async setAggregationExpanded(context: ODataContext<T>, expanded: boolean): Promise<void> {
    if (!this.hasHierarchicalAggregation())
      throw new TypeError('This context is not part of a hierarchical OData V4 aggregation.')
    if (!this.contexts.value.includes(context))
      throw new Error(`Not currently part of the OData aggregation hierarchy: ${context.path}`)
    let fireDataReceivedAfterChange = false
    if (expanded) {
      if (!this.aggregationChildren.get(context)?.loadedPages.has(0)) {
        const pending = this.aggregationPageRequests.get(context)?.get(0)
        if (pending) {
          await pending
        }
        else {
          const requests = this.aggregationPageRequests.get(context) ?? new Map<number, Promise<void>>()
          this.aggregationPageRequests.set(context, requests)
          const request = this.requestAggregationChildPage(context, 0, true)
          fireDataReceivedAfterChange = true
          requests.set(0, request)
          try {
            await request
          }
          catch (cause) {
            const error = cause instanceof Error ? cause : new Error(String(cause))
            this.fireBindingEvent('dataReceived', { error })
            throw cause
          }
          finally {
            requests.delete(0)
            if (requests.size === 0)
              this.aggregationPageRequests.delete(context)
          }
        }
      }
      this.expandedAggregationContexts.add(context)
      context.setProperty('@$ui5.node.isExpanded', true)
    }
    else {
      this.expandedAggregationContexts.delete(context)
      context.setProperty('@$ui5.node.isExpanded', false)
    }
    this.rebuildContexts()
    if (fireDataReceivedAfterChange)
      this.fireBindingEvent('dataReceived', { data: {} })
  }

  private async requestAggregationChildPage(parent: ODataContext<T>, childIndex: number, deferDataReceived = false): Promise<void> {
    const level = parent.getProperty<number>('@$ui5.node.level')
    if (!Number.isInteger(level) || !this.canExpandAggregationLevel(level))
      throw new TypeError('The OData aggregation node has no expandable child level.')

    const collection = this.aggregationChildren.get(parent) ?? { contexts: [], nextLinks: new Map<number, string>(), loadedPages: new Set<number>() }
    this.aggregationChildren.set(parent, collection)
    const pageSize = defaultODataListLength(this.model, this.parametersValue)
    const start = collection.nextLinks.has(childIndex) ? childIndex : Math.floor(childIndex / pageSize) * pageSize
    if (collection.loadedPages.has(start))
      return

    const aggregation = this.parametersValue.$$aggregation!
    const parentPaths = aggregation.groupLevels!.slice(0, level)
    const filters = parentPaths.map(path => ({ path, operator: 'EQ', value1: parent.getProperty(path) }))
    const units = new Set(Object.values(aggregation.aggregate ?? {}).flatMap(measure => measure.unit ? [measure.unit] : []))
    for (const path of units) {
      const value1 = parent.getProperty(path)
      if (value1 != null && !parentPaths.includes(path))
        filters.push({ path, operator: 'EQ', value1 })
    }
    const parentFilter = serializeODataFilter({ filters, and: true }, '4.0')
    const baseFilter = this.combinedFilterExpression()
    const parameters: ODataListParameters = {
      ...this.parametersValue,
      $filter: [baseFilter, parentFilter].filter(Boolean).join(' and '),
      $count: true,
      $$aggregationLevel: level + 1,
    }
    const controller = new AbortController()
    this.controllers.add(controller)
    this.loading.value = true
    this.error.value = undefined
    let receivedError: Error | undefined
    let receivedData: unknown
    this.fireBindingEvent('dataRequested', {})
    try {
      const page = await this.model.readList<T>(this.path, start, pageSize, parameters, controller.signal, collection.nextLinks.get(start))
      receivedData = page.data ?? page
      const childLevel = level + 1
      const nextContexts = [...collection.contexts]
      page.items.forEach((item, offset) => {
        const index = start + offset
        const child = this.withAggregationNodeState(item, childLevel)
        const identity = entityContextIdentity(this.model, this.path, child, index)
        const previous = nextContexts[index]
        if (previous)
          replaceContextFromServer(previous, child)
        else
          nextContexts[index] = this.createBoundContext(this.aggregationContextPath(identity.path, child, childLevel), child, false)
      })
      if (page.count !== undefined)
        nextContexts.length = page.count
      else if (page.nextLink)
        nextContexts.length = Math.max(nextContexts.length, start + page.items.length + 1)
      else if (collection.length !== undefined)
        nextContexts.length = collection.length
      else
        nextContexts.length = start + page.items.length
      collection.contexts = nextContexts
      collection.length = page.count ?? collection.length
      collection.loadedPages.add(start)
      if (page.nextLink)
        collection.nextLinks.set(start + page.items.length, page.nextLink)
      else
        collection.nextLinks.delete(start + page.items.length)
      if (this.expandedAggregationContexts.has(parent))
        this.rebuildContexts()
    }
    catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      this.error.value = error
      receivedError = error
      throw error
    }
    finally {
      this.controllers.delete(controller)
      this.loading.value = this.controllers.size > 0
      if (!deferDataReceived)
        this.fireBindingEvent('dataReceived', receivedError ? { error: receivedError } : this.dataReceivedParameters(receivedData))
    }
  }

  private updateHierarchicalLength(): void {
    if (!this.hasHierarchicalAggregation())
      return
    const rootCount = this.rootLength ?? this.serverContexts.length
    const childCount = [...this.aggregationChildren].reduce((total, [parent, children]) => {
      return total + (this.expandedAggregationContexts.has(parent) ? children.contexts.length : 0)
    }, 0)
    this.length.value = rootCount + childCount
  }
}

/** Vue reactive entity binding for a context path. */
export class ODataContextBinding<T extends ODataEntity = ODataEntity> implements ODataRequestState {
  readonly context = shallowRef<ODataContext<T>>()
  readonly loading = ref(false)
  readonly error = shallowRef<Error>()
  readonly ready: Promise<void>
  readonly parameters: ODataContextParameters
  private pathValue: string
  private readonly bindingEventListeners = new Map<ODataContextBindingEventName, ODataContextBindingEventListener<T>[]>()
  private controller?: AbortController
  private parentContext?: ODataParentContextLike
  private stopParentWatch?: () => void
  private generation = 0
  private suspended = false
  private pendingRefresh = false
  private pendingContextChange = false
  private initial = true
  private destroyed = false

  constructor(
    private readonly model: ODataModel,
    path: string,
    parameters: ODataContextParameters = {},
    parentContext?: ODataParentContext,
  ) {
    this.parameters = { ...parameters }
    if (Array.isArray(parameters.$select))
      this.parameters.$select = [...parameters.$select]
    if (Array.isArray(parameters.$expand))
      this.parameters.$expand = [...parameters.$expand]
    this.pathValue = path
    if (isRef(parentContext)) {
      this.parentContext = parentContext.value
      this.stopParentWatch = watch(parentContext, (nextParentContext) => {
        void this.setParentContext(nextParentContext).catch(() => undefined)
      })
    }
    else {
      this.parentContext = parentContext
    }
    model.registerContextBinding(this)
    this.ready = this.requestObject().then(() => undefined).catch(() => undefined)
  }

  /** @internal */
  isAffectedBy(path: string): boolean {
    const boundPath = this.resolvePath()
    return boundPath !== undefined && odataPathsAreRelated(boundPath, path)
  }

  /** @internal */
  isRoot(): boolean {
    return !this.relative
  }

  /** @internal */
  requestAbsoluteSideEffects(groupId: string, absolutePaths: readonly string[]): Promise<void> {
    if (!this.isRoot() || !this.context.value)
      return Promise.resolve()

    const paths = new Set<string | null>()
    for (const absolutePath of absolutePaths) {
      const relativePath = relativeODataMetaPath(absolutePath, this.context.value.path)
      if (relativePath !== undefined)
        paths.add(relativePath || null)
    }
    return paths.size ? this.context.value.requestSideEffects([...paths], groupId) : Promise.resolve()
  }

  getBoundContext(): ODataContext<T> | undefined {
    return this.context.value
  }

  get path(): string {
    return this.pathValue
  }

  private get relative(): boolean {
    return !this.path.startsWith('/')
  }

  /** Return the binding path in its original relative or absolute form. */
  getPath(): string {
    return this.path
  }

  /** Change the path of this Vue-first context binding and load its new target. */
  setPath(path: string): Promise<T | undefined> {
    if (this.destroyed)
      return Promise.reject(new Error('Cannot change the path of a destroyed OData context binding.'))
    if (!path.trim())
      return Promise.reject(new TypeError('An OData context path must not be empty.'))
    if (this.model.version === '4.0' && this.suspended && !path.startsWith('/'))
      return Promise.reject(new Error('Cannot change a suspended OData V4 context binding to a relative path.'))
    if (path === this.path)
      return Promise.resolve(this.context.value?.object.value)

    this.pathValue = path
    this.context.value = undefined
    this.error.value = undefined
    this.pendingContextChange = true
    this.generation++
    this.controller?.abort()
    this.controller = undefined
    this.loading.value = false
    if (this.suspended) {
      this.pendingRefresh = true
      return Promise.resolve(undefined)
    }
    return this.requestObject()
  }

  /** Return the model context used to resolve this binding's relative path. */
  getContext(): ODataParentContextLike | undefined {
    return this.parentContext
  }

  /** Return the OData model that owns this binding. */
  getModel(): ODataModel {
    return this.model
  }

  /** Return the resolved absolute path, or undefined while a relative path has no context. */
  getResolvedPath(): string | undefined {
    const resolvedPath = this.resolvePath()
    if (resolvedPath === undefined)
      return undefined
    return resolvedPath ? `/${resolvedPath}` : '/'
  }

  /** Whether the binding path does not start with a slash. */
  isRelative(): boolean {
    return !this.path.startsWith('/')
  }

  /** Whether the binding path currently resolves to an absolute service path. */
  isResolved(): boolean {
    return this.getResolvedPath() !== undefined
  }

  /** Whether this binding has not yet performed its initial resolution/read. */
  isInitial(): boolean {
    return this.initial
  }

  /** Whether queued writes affect this binding's resolved entity path. */
  hasPendingChanges(_ignoreKeptAlive = false): boolean {
    const resolvedPath = this.getResolvedPath()
    return resolvedPath ? this.model.hasPendingChangesForPath(resolvedPath) : false
  }

  attachChange(handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('change', handler, listener)
  }

  detachChange(handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('change', handler, listener)
  }

  attachDataRequested(handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('dataRequested', handler, listener)
  }

  detachDataRequested(handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('dataRequested', handler, listener)
  }

  attachDataReceived(handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    return this.attachBindingEvent('dataReceived', handler, listener)
  }

  detachDataReceived(handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    return this.detachBindingEvent('dataReceived', handler, listener)
  }

  /** Whether requests and binding updates are currently suspended. */
  isSuspended(): boolean {
    return this.suspended
  }

  /** Pause this binding. OData V4 only allows root bindings without pending changes to suspend. */
  suspend(): this {
    if (this.destroyed)
      throw new Error('Cannot suspend a destroyed OData context binding.')
    if (this.model.version === '4.0') {
      if (this.relative)
        throw new Error('Cannot suspend a relative OData V4 context binding.')
      if (this.suspended)
        throw new Error('Cannot suspend an already suspended OData V4 context binding.')
      if (this.model.hasPendingChanges())
        throw new Error('Cannot suspend an OData V4 context binding while changes are pending.')
    }

    this.pendingRefresh ||= this.model.version === '4.0' || Boolean(this.controller)
    this.suspended = true
    this.generation++
    this.controller?.abort()
    this.controller = undefined
    this.loading.value = false
    return this
  }

  /** Resume a suspended binding and run a refresh that was deferred while paused. */
  resume(): this {
    if (this.model.version === '4.0') {
      if (this.relative)
        throw new Error('Cannot resume a relative OData V4 context binding.')
      if (!this.suspended)
        throw new Error('Cannot resume an OData V4 context binding that is not suspended.')
    }
    else if (!this.suspended) {
      return this
    }

    this.suspended = false
    if (this.pendingRefresh) {
      this.pendingRefresh = false
      void this.requestObject().catch(() => undefined)
    }
    return this
  }

  /** Set the base context for this relative binding and load the newly resolved path. */
  setParentContext(parentContext?: ODataParentContextLike): Promise<T | undefined> {
    if (this.parentContext === parentContext)
      return Promise.resolve(this.context.value?.object.value)
    this.parentContext = parentContext
    this.context.value = undefined
    this.pendingContextChange = true
    if (this.suspended) {
      this.pendingRefresh = true
      return Promise.resolve(undefined)
    }
    return this.requestObject()
  }

  async requestObject(): Promise<T | undefined> {
    if (this.destroyed)
      throw new Error('Cannot request an object from a destroyed OData context binding.')
    if (this.suspended) {
      if (this.model.version === '4.0')
        throw new Error('Cannot request an object from a suspended OData V4 context binding.')
      this.pendingRefresh = true
      return this.context.value?.object.value
    }

    const wasInitial = this.initial
    this.initial = false
    this.generation++
    const requestGeneration = this.generation
    this.controller?.abort()
    this.controller = undefined
    const requestPath = this.resolvePath()
    if (!requestPath) {
      this.context.value = undefined
      this.loading.value = false
      this.error.value = undefined
      if (wasInitial || this.pendingContextChange) {
        this.pendingContextChange = false
        this.fireBindingChange('Context')
      }
      return undefined
    }

    const controller = new AbortController()
    this.controller = controller
    this.loading.value = true
    this.error.value = undefined
    this.fireBindingEvent('dataRequested', {})
    let receivedData: unknown
    let receivedError: Error | undefined

    try {
      const query = new URLSearchParams()
      for (const [name, value] of Object.entries(this.parameters)) {
        if (name !== 'canonicalRequest' && value !== undefined)
          query.set(name, Array.isArray(value) ? value.join(',') : String(value))
      }
      const entity = await this.model.read<T>(requestPath, query, {
        signal: controller.signal,
        canonicalRequest: this.parameters.canonicalRequest,
      })
      if (requestGeneration !== this.generation || this.destroyed)
        return undefined
      const previousContext = this.context.value
      if (previousContext)
        replaceContextFromServer(previousContext, entity)
      else
        this.context.value = this.model.createContext(requestPath, entity)
      const changeReason = this.pendingContextChange || !previousContext ? 'Context' : 'Change'
      this.pendingContextChange = false
      receivedData = entity
      this.fireBindingChange(changeReason)
      return entity
    }
    catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      if (controller.signal.aborted) {
        receivedData = this.model.version === '4.0' ? {} : undefined
        return undefined
      }
      receivedError = error
      if (requestGeneration !== this.generation || this.destroyed || controller.signal.aborted)
        return undefined
      this.error.value = error
      throw error
    }
    finally {
      if (requestGeneration === this.generation) {
        this.controller = undefined
        this.loading.value = false
      }
      this.fireBindingEvent('dataReceived', receivedError ? { error: receivedError } : { data: receivedData })
    }
  }

  refresh(): Promise<T | undefined> {
    if (this.suspended) {
      this.pendingRefresh = true
      return Promise.resolve(this.context.value?.object.value)
    }
    return this.requestObject()
  }

  /** Request server values for side effects of the currently bound OData V4 entity. */
  requestSideEffects(paths: readonly ODataSideEffectPathExpression[], groupId?: string): Promise<void> {
    if (this.model.version !== '4.0')
      throw new TypeError('OData V2 context bindings do not support requestSideEffects().')
    const context = this.context.value
    if (!context)
      throw new TypeError('OData V4 context binding requestSideEffects() requires a resolved bound context.')
    return context.requestSideEffects(paths, groupId)
  }

  /** Change OData V4 query options and reload the bound entity. */
  changeParameters(parameters: Partial<ODataContextParameters>): Promise<T | undefined> {
    if (this.model.version !== '4.0')
      throw new TypeError('OData V2 context bindings do not support changeParameters().')
    if (this.relative && this.parentContext?.isTransient?.() === true)
      throw new Error('Cannot change context binding parameters when relative to a transient context.')
    if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters))
      throw new TypeError('Context binding parameters must be an object.')

    const changed: Array<[string, ODataContextParameters[string]]> = []
    for (const [name, value] of Object.entries(parameters)) {
      const previous = this.parameters[name]
      if (name.startsWith('$$') || name === 'canonicalRequest') {
        if (!Object.is(previous, value))
          throw new TypeError(`Unsupported OData V4 context binding parameter "${name}".`)
        continue
      }
      const isSame = Array.isArray(previous) && Array.isArray(value)
        ? previous.length === value.length && previous.every((entry, index) => entry === value[index])
        : Object.is(previous, value)
      if (!isSame)
        changed.push([name, value])
    }
    if (changed.length === 0)
      return Promise.resolve(this.context.value?.object.value)
    if (this.hasPendingChanges())
      throw new Error('Cannot change context binding parameters due to pending changes.')

    for (const [name, value] of changed) {
      if (value === undefined)
        delete this.parameters[name]
      else
        this.parameters[name] = Array.isArray(value) ? [...value] : value
    }
    if (this.suspended) {
      this.pendingRefresh = true
      return Promise.resolve(this.context.value?.object.value)
    }
    return this.requestObject()
  }

  private resolvePath(): string | undefined {
    const path = this.path.replace(/^\/+/, '')
    if (!this.relative)
      return path
    if (!this.parentContext)
      return undefined
    const parentPath = this.parentContext.path.replace(/^\/+|\/+$/g, '')
    return parentPath ? `${parentPath}/${path}` : path
  }

  private attachBindingEvent(name: ODataContextBindingEventName, handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    if (typeof handler !== 'function')
      throw new TypeError('An OData context binding event listener function is required.')
    const listeners = this.bindingEventListeners.get(name) ?? []
    listeners.push({ handler, listener: listener ?? this })
    this.bindingEventListeners.set(name, listeners)
    return this
  }

  private detachBindingEvent(name: ODataContextBindingEventName, handler: ODataContextBindingEventHandler<T>, listener?: unknown): this {
    const listeners = this.bindingEventListeners.get(name)
    const context = listener ?? this
    if (listeners) {
      for (let index = listeners.length - 1; index >= 0; index--) {
        if (listeners[index]!.handler === handler && listeners[index]!.listener === context)
          listeners.splice(index, 1)
      }
      if (!listeners.length)
        this.bindingEventListeners.delete(name)
    }
    return this
  }

  private fireBindingChange(reason: string): void {
    if (!this.suspended)
      this.fireBindingEvent('change', { reason })
  }

  private fireBindingEvent(name: ODataContextBindingEventName, parameters: ODataContextBindingEventParameters): void {
    if (this.destroyed)
      return
    const event: ODataContextBindingEvent<T> = {
      getId: () => name,
      getSource: () => this,
      getParameter: <TValue = unknown>(parameterName: string) => parameters[parameterName as keyof ODataContextBindingEventParameters] as TValue | undefined,
      getParameters: () => parameters,
    }
    for (const entry of [...(this.bindingEventListeners.get(name) ?? [])]) {
      try {
        entry.handler.call(entry.listener ?? this, event)
      }
      catch (error) {
        console.error(`Error in OData context binding ${name} event listener.`, error)
      }
    }
  }

  destroy(): void {
    if (this.destroyed)
      return
    this.destroyed = true
    this.generation++
    this.controller?.abort()
    this.controller = undefined
    this.stopParentWatch?.()
    this.stopParentWatch = undefined
    this.bindingEventListeners.clear()
    this.loading.value = false
    this.model.unregisterContextBinding(this)
  }
}

const messageSeverityOrder: Record<ODataMessageSeverity, number> = {
  Error: 0,
  Warning: 1,
  Success: 2,
  Information: 3,
  None: 4,
}

function normalizeMessagePath(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '')
}

function messagePathIncludes(targetPath: string, messagePath: string): boolean {
  return messagePath === targetPath
    || messagePath.startsWith(`${targetPath}/`)
    || messagePath.startsWith(`${targetPath}(`)
    || messagePath.endsWith(`/${targetPath}`)
}

function messageMatchesTarget(message: ODataMessage, requestedPath: string): boolean {
  const targetPath = normalizeMessagePath(requestedPath)
  if (!targetPath)
    return true

  const requestPath = normalizeMessagePath(message.requestPath)
  return [message.target, ...message.additionalTargets].some((rawTarget) => {
    if (!rawTarget)
      return false
    const normalizedTarget = normalizeMessagePath(rawTarget)
    if (messagePathIncludes(targetPath, normalizedTarget))
      return true

    if (rawTarget.startsWith('/') || !requestPath)
      return false
    const resolvedTarget = normalizedTarget === requestPath || normalizedTarget.startsWith(`${requestPath}/`)
      ? normalizedTarget
      : `${requestPath}/${normalizedTarget}`
    return messagePathIncludes(targetPath, resolvedTarget)
  })
}

function propertyDelta(path: string, value: unknown): ODataEntity {
  return path.split('/').filter(Boolean).reverse().reduce<unknown>((child, segment) => ({ [segment]: child }), value) as ODataEntity
}

/** Reactive property binding for a primitive value on an addressable entity context. */
export class ODataPropertyBinding<TValue = unknown> implements ODataRequestState {
  private readonly contextValue: ShallowRef<ODataContext>
  private readonly modeValue: ShallowRef<ODataBindingMode>
  private readonly typeValue: ShallowRef<ODataPropertyType | undefined>
  private readonly internalTypeValue: ShallowRef<string>
  private readonly formatterValue: ShallowRef<ODataPropertyFormatter | undefined>
  private readonly oneTimeValue: ShallowRef<TValue | undefined>
  readonly value: WritableComputedRef<TValue | undefined>
  readonly externalValue: ComputedRef<unknown | PromiseLike<unknown>>
  readonly messages: ComputedRef<ODataMessage[]>
  readonly valueState: ComputedRef<ODataMessageSeverity>
  readonly valueStateText: ComputedRef<string>
  readonly loading = ref(false)
  readonly pending = ref(false)
  readonly error = shallowRef<Error>()
  readonly typeLoading = ref(false)
  readonly typeError = shallowRef<Error>()
  private typeReadyValue: Promise<void> = Promise.resolve()
  readonly validationError = shallowRef<Error>()
  readonly sideEffectError = shallowRef<Error>()
  private readonly changeHandlers = new Set<() => void>()
  private readonly stopMessageWatch: () => void
  private readonly stopValueWatch: () => void
  private inputQueue: Promise<void> = Promise.resolve()
  private readonly inputControllers = new Set<AbortController>()
  private writeQueue: Promise<void> = Promise.resolve()
  private readonly pendingWrites = new Map<Promise<void>, string | undefined>()
  private readonly controllers = new Map<AbortController, AbortSignal>()
  private discarding = false
  private typeResolutionGeneration = 0
  private typeWasSet: boolean
  private destroyed = false

  constructor(
    private readonly model: ODataModel,
    context: ODataContext,
    readonly path: string,
    private readonly options: ODataPropertyBindingParameters = {},
    private readonly writeLocalValue?: (context: ODataContext, path: string, value: TValue) => void,
  ) {
    this.contextValue = shallowRef(context)
    this.modeValue = shallowRef(options.mode ?? model.getDefaultBindingMode())
    if (!model.isBindingModeSupported(this.modeValue.value))
      throw new Error(`Binding mode ${this.modeValue.value} is not supported by this OData model.`)
    this.typeValue = shallowRef(options.type)
    this.typeWasSet = options.type !== undefined
    this.internalTypeValue = shallowRef(options.internalType ?? 'string')
    this.formatterValue = shallowRef(options.formatter)
    this.oneTimeValue = shallowRef(this.mode === 'OneTime' ? this.context.getProperty<TValue>(this.path) : undefined)
    this.value = computed({
      get: () => this.mode === 'OneTime' ? this.oneTimeValue.value : this.context.getProperty<TValue>(this.path),
      set: (value) => {
        if (this.mode === 'TwoWay' && value !== undefined)
          void this.setValue(value)
      },
    })
    this.externalValue = computed(() => this.getExternalValue())
    this.messages = computed(() => {
      const contextPath = normalizeMessagePath(this.context.getPath())
      const propertyPath = normalizeMessagePath(this.path)
      return this.model.getMessages([contextPath, propertyPath].filter(Boolean).join('/'))
        .sort((left, right) => messageSeverityOrder[left.severity] - messageSeverityOrder[right.severity])
    })
    this.valueState = computed(() => this.validationError.value ? 'Error' : this.messages.value[0]?.severity ?? 'None')
    this.valueStateText = computed(() => this.validationError.value?.message ?? this.messages.value[0]?.message ?? '')
    this.stopMessageWatch = watch(() => [
      JSON.stringify(this.messages.value.map(message => [message.id, message.severity, message.message])),
      this.validationError.value?.message,
    ], () => this.fireChange(), { flush: 'sync' })
    this.stopValueWatch = watch(this.value, () => this.fireChange(), { flush: 'sync' })
    this.model.registerPropertyBinding(this)
    this.typeReadyValue = this.resolveAutomaticTypeIfSupported(context)
  }

  get context(): ODataContext {
    return this.contextValue.value
  }

  get typeReady(): Promise<void> {
    return this.typeReadyValue
  }

  /** Retarget a reusable property binding to the next row context. */
  setContext(context: ODataContext): this {
    if (this.destroyed || this.context === context)
      return this
    if (!context.isAddressable && context.isTransient() !== true)
      throw new TypeError('The OData context has no service entity identity and cannot be updated.')

    this.contextValue.value = context
    if (this.mode === 'OneTime')
      this.oneTimeValue.value = context.getProperty<TValue>(this.path)
    this.error.value = undefined
    this.validationError.value = undefined
    this.sideEffectError.value = undefined
    this.typeError.value = undefined
    this.typeReadyValue = this.resolveAutomaticTypeIfSupported(context)
    this.fireChange()
    return this
  }

  private resolveAutomaticTypeIfSupported(context: ODataContext): Promise<void> {
    if (this.typeWasSet || !(this.model.version === '4.0'
      || (this.model.version === '2.0' && context.getModel() === this.model && context.isTransient() !== true))) {
      this.typeResolutionGeneration += 1
      this.typeLoading.value = false
      return Promise.resolve()
    }

    const generation = ++this.typeResolutionGeneration
    this.typeLoading.value = true
    return Promise.resolve()
      .then(() => this.model.resolvePropertyType(context, this.path))
      .then((type) => {
        if (generation !== this.typeResolutionGeneration || !type || this.destroyed || this.typeWasSet)
          return
        this.typeValue.value = type
        this.fireChange()
      })
      .catch((cause: unknown) => {
        if (generation !== this.typeResolutionGeneration || this.destroyed)
          return
        this.typeError.value = cause instanceof Error ? cause : new Error(String(cause))
        this.fireChange()
      })
      .finally(() => {
        if (generation === this.typeResolutionGeneration)
          this.typeLoading.value = false
      })
  }

  get mode(): ODataBindingMode {
    return this.modeValue.value
  }

  getValue(): TValue | undefined {
    return this.value.value
  }

  getRawValue(): TValue | undefined {
    return this.getValue()
  }

  getInternalValue(): unknown {
    const value = this.getRawValue()
    if (value === null || value === undefined)
      return value
    const modelFormat = this.typeValue.value?.getModelFormat?.()
    return modelFormat ? modelFormat.parse(value) : value
  }

  getExternalValue(): unknown | PromiseLike<unknown> {
    const value = this.getRawValue()
    const internalType = this.internalTypeValue.value
    if (internalType === 'raw')
      return value
    if (internalType === 'internal')
      return this.getInternalValue()

    const type = this.typeValue.value
    const formatter = this.formatterValue.value
    if (!type)
      return formatter ? formatter(value) : value
    const formatted = type.formatValue(value, internalType)
    return formatter ? Promise.resolve(formatted).then(formatter) : formatted
  }

  getMessages(): ODataMessage[] {
    return this.messages.value
  }

  getValueState(): ODataMessageSeverity {
    return this.valueState.value
  }

  getValueStateText(): string {
    return this.valueStateText.value
  }

  getType(): ODataPropertyType | undefined {
    return this.typeValue.value
  }

  setType(type?: ODataPropertyType, internalType = 'string'): this {
    if (this.destroyed)
      return this
    this.typeWasSet = true
    this.typeValue.value = type
    this.internalTypeValue.value = internalType
    this.typeError.value = undefined
    this.fireChange()
    return this
  }

  getFormatter(): ODataPropertyFormatter | undefined {
    return this.formatterValue.value
  }

  setFormatter(formatter?: ODataPropertyFormatter): this {
    if (this.destroyed)
      return this
    this.formatterValue.value = formatter
    this.fireChange()
    return this
  }

  getBindingMode(): ODataBindingMode {
    return this.mode
  }

  setBindingMode(mode: ODataBindingMode): this {
    if (this.destroyed || this.mode === mode)
      return this
    if (!this.model.isBindingModeSupported(mode))
      throw new Error(`Binding mode ${mode} is not supported by this OData model.`)
    this.modeValue.value = mode
    if (mode === 'OneTime')
      this.oneTimeValue.value = this.context.getProperty<TValue>(this.path)
    this.fireChange()
    return this
  }

  attachChange(handler: () => void): this {
    this.changeHandlers.add(handler)
    return this
  }

  detachChange(handler: () => void): this {
    this.changeHandlers.delete(handler)
    return this
  }

  /** Parse and validate a model-format value before applying it to the context. */
  setRawValue(value: TValue): Promise<boolean> {
    if (this.destroyed || this.mode !== 'TwoWay')
      return Promise.resolve(false)
    const type = this.typeValue.value
    return this.queueInput(async () => {
      await type?.validateValue(value)
      return value
    })
  }

  setInternalValue(value: unknown): Promise<boolean> {
    if (value === null || value === undefined)
      return this.setRawValue(value as TValue)
    const modelFormat = this.typeValue.value?.getModelFormat?.()
    return this.setRawValue((modelFormat ? modelFormat.format(value) : value) as TValue)
  }

  /** Parse and validate an external control value, matching SAP PropertyBinding semantics. */
  setExternalValue(value: unknown, sideEffects?: readonly ODataSideEffectPathExpression[]): Promise<boolean> {
    if (this.destroyed || this.mode !== 'TwoWay')
      return Promise.resolve(false)

    const type = this.typeValue.value
    const internalType = this.internalTypeValue.value
    if (internalType !== 'raw' && internalType !== 'internal' && this.formatterValue.value)
      return Promise.resolve(false)

    return this.queueInput(async () => {
      let rawValue = value
      if (internalType === 'internal') {
        const modelFormat = type?.getModelFormat?.()
        rawValue = modelFormat ? modelFormat.format(value) : value
      }
      else if (internalType !== 'raw' && type) {
        rawValue = await type.parseValue(value, internalType)
      }
      await type?.validateValue(rawValue)
      return rawValue as TValue
    }, sideEffects)
  }

  private queueInput(prepare: () => Promise<TValue>, sideEffects?: readonly ODataSideEffectPathExpression[]): Promise<boolean> {
    if (this.discarding)
      return Promise.reject(new ODataBatchResetError(this.options.groupId ?? this.model.defaultUpdateGroupId))
    const context = this.context
    const controller = new AbortController()
    const { signal } = controller
    this.inputControllers.add(controller)
    const preparation = this.inputQueue.then(async () => {
      signal.throwIfAborted()
      let value
      try {
        value = await prepare()
      }
      catch (cause) {
        signal.throwIfAborted()
        if (this.context === context)
          this.validationError.value = cause instanceof Error ? cause : new Error(String(cause))
        throw cause
      }
      signal.throwIfAborted()
      if (this.context === context)
        this.validationError.value = undefined
      const write = this.setValueForContext(value, context, {}, sideEffects)
      void write.catch(() => undefined)
      return { write }
    })

    const staged = new Promise<{ write: Promise<void> }>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      void preparation.then(resolve, reject)
    }).finally(() => this.inputControllers.delete(controller))
    // Parsing and validation must finish before Save submits a named update group.
    // The transport promise resolves only after the group has been submitted.
    this.inputQueue = staged.then(() => undefined, () => undefined)
    return staged.then(({ write }) => write).then(() => true)
  }

  setValue(value: TValue, options: ODataOperationOptions = {}): Promise<void> {
    return this.setValueForContext(value, this.context, options)
  }

  private setValueForContext(value: TValue, context: ODataContext, options: ODataOperationOptions = {}, sideEffects?: readonly ODataSideEffectPathExpression[]): Promise<void> {
    if (this.destroyed)
      return Promise.reject(new Error('Cannot update a property through a destroyed OData property binding.'))
    if (this.discarding)
      return Promise.reject(new ODataBatchResetError(options.groupId ?? this.options.groupId ?? this.model.defaultUpdateGroupId))
    if (value === undefined)
      return Promise.reject(new TypeError('An OData property value must not be undefined.'))

    const previousValue = context.getProperty<TValue>(this.path)
    if (Object.is(previousValue, value))
      return Promise.resolve()

    if (this.writeLocalValue) {
      try {
        this.writeLocalValue(context, this.path, value)
        this.error.value = undefined
        return Promise.resolve()
      }
      catch (cause) {
        const error = cause instanceof Error ? cause : new Error(String(cause))
        this.error.value = error
        return Promise.reject(error)
      }
    }

    context.setProperty(this.path, value)
    if (this.context === context)
      this.error.value = undefined
    if (context.isTransient() === true)
      return Promise.resolve()

    const modelOptions = this.model.getPropertyUpdateOptions(context)
    const { useContextEtag, ...bindingOptions } = this.options
    const operationOptions = {
      ...modelOptions,
      ...bindingOptions,
      ...options,
      groupId: options.groupId ?? this.options.groupId ?? modelOptions.groupId,
      changeSetId: options.changeSetId ?? this.options.changeSetId ?? modelOptions.changeSetId,
    }
    const coalesce = operationOptions.coalesce ?? useContextEtag
    const execute = async () => {
      if (this.destroyed)
        throw new Error('Cannot update a property through a destroyed OData property binding.')

      const controller = new AbortController()
      const signal = operationOptions.signal
        ? AbortSignal.any([controller.signal, operationOptions.signal])
        : controller.signal

      try {
        if (this.discarding)
          throw new ODataBatchResetError(operationOptions.groupId ?? '$direct')
        this.controllers.set(controller, signal)
        this.loading.value = true
        if (this.context === context)
          this.sideEffectError.value = undefined
        const contextEtag = useContextEtag && !new Headers(operationOptions.headers).has('If-Match')
          ? context.getProperty<string>('@odata.etag')
          : undefined
        const path = context.path
        await this.model.update(path, propertyDelta(this.path, value), {
          ...operationOptions,
          etag: operationOptions.etag ?? contextEtag,
          coalesce,
          signal,
        })
        if (sideEffects?.length && this.model.version === '4.0' && !signal.aborted && !this.discarding && context.path === path) {
          try {
            await this.model.requestPropertySideEffects(context, sideEffects, signal)
          }
          catch (cause) {
            if (!signal.aborted && !this.destroyed && this.context === context)
              this.sideEffectError.value = cause instanceof Error ? cause : new Error(String(cause))
          }
        }
      }
      catch (cause) {
        const reset = cause instanceof ODataBatchResetError
        if (Object.is(context.getProperty<TValue>(this.path), value)) {
          const rolledBack = reset || (coalesce && operationOptions.groupId !== '$direct')
          context.setProperty(this.path, rolledBack ? getOriginalContextObject(context, this.path) : previousValue)
        }
        const error = cause instanceof Error ? cause : new Error(String(cause))
        if (!reset && !this.destroyed && this.context === context)
          this.error.value = error
        throw error
      }
      finally {
        this.controllers.delete(controller)
        this.loading.value = this.controllers.size > 0
      }
    }
    const operation = operationOptions.groupId && operationOptions.groupId !== '$direct'
      ? execute()
      : this.writeQueue.catch(() => undefined).then(execute)
    const groupId = operationOptions.groupId
    const trackedOperation = operation.finally(() => {
      this.pendingWrites.delete(trackedOperation)
      this.pending.value = this.pendingWrites.size > 0
    })
    this.pendingWrites.set(trackedOperation, groupId)
    this.writeQueue = trackedOperation
    this.pending.value = true
    return trackedOperation
  }

  /** @internal */
  beginDraftDiscard() {
    this.discarding = true
    this.cancelInputs(new ODataBatchResetError(this.options.groupId ?? this.model.defaultUpdateGroupId))
    return {
      signals: [...this.controllers.values()],
      settled: Promise.allSettled(this.pendingWrites.keys()),
    }
  }

  /** @internal */
  resumeAfterDraftDiscard(): void {
    this.discarding = false
  }

  /** @internal */
  isDestroyed(): boolean {
    return this.destroyed
  }

  /** @internal */
  async waitForInputs(): Promise<void> {
    let current: Promise<void>
    do {
      current = this.inputQueue
      await current
    } while (current !== this.inputQueue)
  }

  private cancelInputs(reason: Error): void {
    for (const controller of this.inputControllers)
      controller.abort(reason)
    this.inputControllers.clear()
    this.inputQueue = Promise.resolve()
  }

  /** Submit pending writes for this binding and wait for its current value to persist. */
  async flush(): Promise<void> {
    if (this.destroyed)
      throw new Error('Cannot flush a destroyed OData property binding.')
    while (true) {
      await this.waitForInputs()
      if (this.validationError.value)
        throw this.validationError.value
      const currentQueue = this.writeQueue
      const settlement = Promise.allSettled(new Set([currentQueue, ...this.pendingWrites.keys()]))
      const groupIds = new Set([...this.pendingWrites.values()].filter((groupId): groupId is string => !!groupId && groupId !== '$direct'))
      for (const groupId of groupIds)
        await this.model.submitBatch(groupId)
      for (const result of await settlement) {
        if (result.status === 'rejected' && !(result.reason instanceof ODataBatchResetError))
          throw result.reason
      }
      if (currentQueue === this.writeQueue && this.pendingWrites.size === 0)
        return
    }
  }

  destroy(): void {
    if (this.destroyed)
      return
    this.destroyed = true
    this.cancelInputs(new DOMException('The OData property binding was destroyed.', 'AbortError'))
    for (const controller of this.controllers.keys())
      controller.abort()
    this.controllers.clear()
    this.loading.value = false
    this.stopMessageWatch()
    this.stopValueWatch()
    this.changeHandlers.clear()
    this.model.unregisterPropertyBinding(this)
  }

  private fireChange(): void {
    for (const handler of [...this.changeHandlers])
      handler()
  }
}

export abstract class ODataModel {
  private readonly queuedPropertySideEffects = new WeakMap<ODataContext, {
    path: string
    requests: { paths: readonly ODataSideEffectPathExpression[], signal: AbortSignal, resolve: () => void, reject: (cause: unknown) => void }[]
  }>()

  readonly serviceUrl: URL
  readonly messages = shallowRef<ODataMessage[]>([])
  protected readonly fetcher: typeof globalThis.fetch
  private activeRequestCount = 0
  private requestEventSequence = 0
  private readonly pendingRequestCompletions = new WeakMap<Response, (details?: ODataRequestCompletionDetails) => void>()
  private readonly modelEventListeners = new Map<string, ODataModelEventListener[]>()
  protected headers: HeadersInit
  protected readonly credentials?: RequestCredentials
  protected readonly configuredUpdateGroupId?: string
  private readonly serviceParameters: URLSearchParams
  private csrfToken?: string
  private csrfTokenRequest?: Promise<string>
  protected tokenHandlingEnabled = true
  private readonly batchGroups = shallowReactive(new Map<string, PendingBatchWrite[]>())
  private readonly canceledPropertyWriteSignals = new WeakSet<AbortSignal>()
  private readonly continueOnErrorGroups = new Set<string>()
  private readonly activeBatchSubmissions = new Map<string, ODataBatchSubmissionState>()
  private readonly inFlightBatchSubmissions = shallowReactive(new Map<string, Set<PendingBatchWrite>>())
  private readonly inFlightDirectWrites = shallowReactive(new Map<string, Set<{ url: URL, method: string }>>())
  private readonly autoBatchScheduled = new Set<string>()
  private readonly responsePaths = new WeakMap<Response, string>()
  private readonly expandedCreateEntities = new WeakMap<Response, ODataEntity>()
  private readonly expandFailedCreateResponses = new WeakSet<Response>()
  private readonly listBindings = new Set<ODataListBinding<any>>()
  private readonly contextBindings = new Set<ODataContextBinding<any>>()
  private readonly propertyBindings = new Set<ODataPropertyBinding<any>>()
  private readonly updateBindingsSnapshots = new WeakMap<ODataContext, ODataEntity>()
  private metadataXml?: string
  private metadataRequest?: Promise<string>
  private defaultBindingModeValue: ODataBindingMode
  private supportedBindingModes = new Set<ODataBindingMode>(['OneTime', 'OneWay', 'TwoWay'])
  abstract readonly version: ODataProtocolVersion

  constructor(options: ODataModelOptions) {
    const serviceUrl = new URL(options.serviceUrl, typeof location === 'undefined' ? 'http://localhost/' : location.origin)
    if (!serviceUrl.pathname.endsWith('/'))
      serviceUrl.pathname += '/'
    this.serviceParameters = new URLSearchParams(serviceUrl.search)
    serviceUrl.search = ''
    serviceUrl.hash = ''
    if (options.sapParams instanceof URLSearchParams) {
      options.sapParams.forEach((value, name) => this.serviceParameters.set(name, value))
    }
    else if (options.sapParams) {
      for (const [name, value] of Object.entries(options.sapParams))
        this.serviceParameters.set(name, String(value))
    }
    this.serviceUrl = serviceUrl
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.headers = options.headers ?? {}
    this.credentials = options.credentials
    this.csrfToken = options.csrfToken
    this.configuredUpdateGroupId = options.updateGroupId
    this.defaultBindingModeValue = options.defaultBindingMode ?? 'OneWay'
  }

  /** Identify this model through the SAP OData model class names used by controls. */
  isA(name: string): boolean {
    if (name === 'sap.ui.model.odata.v4.ODataModel')
      return this.version === '4.0'
    if (name === 'sap.ui.model.odata.v2.ODataModel' || name === 'sap.ui.model.odata.ODataModel')
      return this.version === '2.0'
    return false
  }

  attachRequestSent(handler: ODataModelEventHandler, listener?: unknown): this
  attachRequestSent(data: unknown, handler: ODataModelEventHandler, listener?: unknown): this
  attachRequestSent(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    return this.attachModelEvent('requestSent', dataOrHandler, handlerOrListener, listener)
  }

  detachRequestSent(handler: ODataModelEventHandler, listener?: unknown): this {
    return this.detachModelEvent('requestSent', handler, listener)
  }

  attachRequestCompleted(handler: ODataModelEventHandler, listener?: unknown): this
  attachRequestCompleted(data: unknown, handler: ODataModelEventHandler, listener?: unknown): this
  attachRequestCompleted(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    return this.attachModelEvent('requestCompleted', dataOrHandler, handlerOrListener, listener)
  }

  detachRequestCompleted(handler: ODataModelEventHandler, listener?: unknown): this {
    return this.detachModelEvent('requestCompleted', handler, listener)
  }

  attachRequestFailed(handler: ODataModelEventHandler, listener?: unknown): this
  attachRequestFailed(data: unknown, handler: ODataModelEventHandler, listener?: unknown): this
  attachRequestFailed(dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    return this.attachModelEvent('requestFailed', dataOrHandler, handlerOrListener, listener)
  }

  detachRequestFailed(handler: ODataModelEventHandler, listener?: unknown): this {
    return this.detachModelEvent('requestFailed', handler, listener)
  }

  protected attachModelEvent(name: string, dataOrHandler: unknown, handlerOrListener?: unknown, listener?: unknown): this {
    const hasData = typeof dataOrHandler !== 'function'
    const handler = (hasData ? handlerOrListener : dataOrHandler) as ODataModelEventHandler | undefined
    if (typeof handler !== 'function')
      throw new TypeError('An OData model event listener function is required.')
    const listeners = this.modelEventListeners.get(name) ?? []
    listeners.push({
      handler,
      data: hasData ? dataOrHandler : undefined,
      listener: hasData ? listener ?? this : handlerOrListener ?? this,
    })
    this.modelEventListeners.set(name, listeners)
    return this
  }

  protected detachModelEvent(name: string, handler: ODataModelEventHandler, listener?: unknown): this {
    const listeners = this.modelEventListeners.get(name)
    const context = listener ?? this
    if (listeners) {
      for (let index = listeners.length - 1; index >= 0; index--) {
        if (listeners[index]!.handler === handler && listeners[index]!.listener === context)
          listeners.splice(index, 1)
      }
      if (!listeners.length)
        this.modelEventListeners.delete(name)
    }
    return this
  }

  protected fireModelEvent(name: string, parameters: ODataModelEventParameters): void {
    const event: ODataModelEvent = {
      getSource: () => this,
      getParameter: <T = unknown>(parameterName: string) => parameters[parameterName as keyof ODataModelEventParameters] as T | undefined,
      getParameters: () => parameters,
    }
    for (const entry of [...(this.modelEventListeners.get(name) ?? [])]) {
      try {
        entry.handler.call(entry.listener ?? this, event, entry.data)
      }
      catch (error) {
        // SAP's event provider isolates listener failures so they cannot abort model requests.
        console.error(`Error in OData model ${name} event listener.`, error)
      }
    }
  }

  /** @internal */
  protected createModelRequestId(): string {
    return `request-${++this.requestEventSequence}`
  }

  getDefaultBindingMode(): ODataBindingMode {
    return this.defaultBindingModeValue
  }

  setDefaultBindingMode(mode: ODataBindingMode): this {
    if (!this.isBindingModeSupported(mode))
      throw new Error(`Binding mode ${mode} is not supported by this model.`)
    this.defaultBindingModeValue = mode
    return this
  }

  isBindingModeSupported(mode: string): boolean {
    return this.supportedBindingModes.has(mode as ODataBindingMode)
  }

  /** Return the normalized service root without service query parameters. */
  getServiceUrl(): string {
    return this.serviceUrl.href
  }

  /** Set the maximum default context range for list bindings, matching sap.ui.model.Model. */
  setSizeLimit(sizeLimit: number): void {
    odataModelSizeLimits.set(this, sizeLimit)
  }

  /** Recheck active Vue bindings after an external integration mutates cached entity objects in place. */
  updateBindings(forceUpdate = false): void {
    const contexts = new Set<ODataContext>()
    for (const binding of this.listBindings) {
      for (const context of binding.contexts.value) {
        if (context)
          contexts.add(context)
      }
    }
    for (const binding of this.contextBindings) {
      const context = binding.getBoundContext()
      if (context)
        contexts.add(context)
    }
    for (const binding of this.propertyBindings)
      contexts.add(binding.context)

    for (const context of contexts) {
      const current = context.getObject<ODataEntity>()
      const previous = this.updateBindingsSnapshots.get(context)
      if (forceUpdate || !previous || !odataBindingValueEqual(previous, current))
        triggerRef(context.object)
      this.updateBindingsSnapshots.set(context, copyPendingChangeValue(current) as ODataEntity)
    }
  }

  /** Resolve an absolute or context-relative model path using SAP model semantics. */
  resolve(path?: string, context?: ODataContext): string | undefined {
    let resolvedPath: string | undefined
    if (path && path.startsWith('/')) {
      resolvedPath = path
    }
    else if (context) {
      resolvedPath = context.getPath()
      if (path) {
        if (!resolvedPath.endsWith('/'))
          resolvedPath += '/'
        resolvedPath += path
      }
    }

    if (resolvedPath && resolvedPath !== '/' && resolvedPath.endsWith('/') && !resolvedPath.includes('#'))
      resolvedPath = resolvedPath.slice(0, -1)

    return resolvedPath
  }

  /** @internal */
  protected configureBindingModes(defaultMode: ODataBindingMode, supportedModes: readonly ODataBindingMode[]): void {
    this.supportedBindingModes = new Set(supportedModes)
    this.setDefaultBindingMode(defaultMode)
  }

  get defaultUpdateGroupId(): string {
    return this.configuredUpdateGroupId ?? '$direct'
  }

  /** @internal */
  createContext<T extends ODataEntity>(
    path: string,
    object: T,
    isAddressable = true,
    transient = false,
    deleteHandler?: ODataContextDeleteHandler,
    propertyRequestHandler?: (path: string) => Promise<unknown>,
  ): ODataContext<T> {
    let context: ODataContext<T>
    const requestProperty = propertyRequestHandler
      ?? (this.version === '4.0' ? (path: string) => this.requestContextProperty(context, path) : undefined)
    context = new ODataContext(
      path,
      object,
      isAddressable,
      transient,
      deleteHandler,
      (context, paths, groupId) => this.requestContextSideEffects(context, paths, groupId),
      this,
      requestProperty,
      this.version === '4.0' ? () => this.requestContextCanonicalPath(context) : undefined,
    )
    return context
  }

  /** @internal */
  protected requestContextCanonicalPath(_context: ODataContext): Promise<string> {
    return Promise.reject(new TypeError('requestCanonicalPath() is only supported by OData V4 entity contexts.'))
  }

  private async requestContextProperty<T extends ODataEntity>(context: ODataContext<T>, path: string): Promise<unknown> {
    if (this.version !== '4.0')
      throw new TypeError('requestProperty() is only supported by OData V4 contexts.')
    if (!context.isAddressable || context.isTransient())
      throw new TypeError('requestProperty() requires a persisted, addressable OData V4 context.')
    if (path.startsWith('/') || path.endsWith('/') || path.includes('?') || path.includes('#'))
      throw new TypeError(`Invalid relative OData property path: ${path}`)

    const response = await this.read<unknown>(`${context.getPath()}/${path}`)
    const responseRecord = isODataRecord(response) ? response : undefined
    const isPrimitiveEnvelope = Boolean(responseRecord
      && Object.hasOwn(responseRecord, 'value')
      && ((typeof responseRecord['@odata.context'] === 'string' && responseRecord['@odata.context'].includes('#Edm.'))
        || Object.keys(responseRecord).every(key => ['@odata.context', '@odata.type', 'value'].includes(key))))
    const value = isPrimitiveEnvelope && responseRecord
      ? (response as { value: unknown }).value
      : response
    if (!isODataPrimitiveValue(value))
      throw new TypeError(`The requested OData property is not primitive: ${path}`)
    context.setProperty(path, value)
    return value
  }

  /** @internal */
  registerListBinding(binding: ODataListBinding<any>): void {
    this.listBindings.add(binding)
  }

  /** @internal */
  unregisterListBinding(binding: ODataListBinding<any>): void {
    this.listBindings.delete(binding)
  }

  /** @internal */
  protected getRegisteredListBindings(): ODataListBinding<any>[] {
    return [...this.listBindings]
  }

  /** @internal */
  registerContextBinding(binding: ODataContextBinding<any>): void {
    this.contextBindings.add(binding)
  }

  /** @internal */
  unregisterContextBinding(binding: ODataContextBinding<any>): void {
    this.contextBindings.delete(binding)
  }

  /** @internal */
  registerPropertyBinding(binding: ODataPropertyBinding<any>): void {
    this.propertyBindings.add(binding)
  }

  /** @internal */
  unregisterPropertyBinding(binding: ODataPropertyBinding<any>): void {
    this.propertyBindings.delete(binding)
  }

  /** @internal */
  async notifyWriteSucceeded(path: string, refreshAfterChange?: boolean): Promise<void> {
    await this.afterSuccessfulWrite(path, refreshAfterChange)
  }

  protected async afterSuccessfulWrite(_path: string, _refreshAfterChange?: boolean): Promise<void> {}

  /** Read only from the existing Vue binding cache; this never triggers a request. */
  protected getBoundObject(path: string, parentContext?: ODataContext): unknown {
    if (parentContext && !path.startsWith('/'))
      return parentContext.getObject(path)

    const normalizedPath = path.split(/[?#]/, 1)[0]?.replace(/^\/+|\/+$/g, '') ?? ''
    if (!normalizedPath)
      return parentContext?.getObject()

    const contexts = [
      ...[...this.listBindings].flatMap(binding => binding.contexts.value),
      ...[...this.contextBindings].map(binding => binding.getBoundContext()),
    ].filter((context): context is ODataContext => Boolean(context))
    const context = contexts
      .filter((candidate) => {
        const contextPath = candidate.getPath().replace(/^\/+|\/+$/g, '')
        return normalizedPath === contextPath || normalizedPath.startsWith(`${contextPath}/`)
      })
      .sort((left, right) => right.getPath().length - left.getPath().length)[0]
    if (!context)
      return undefined

    const contextPath = context.getPath().replace(/^\/+|\/+$/g, '')
    const relativePath = normalizedPath.slice(contextPath.length).replace(/^\/+/, '')
    return relativePath ? context.getObject(relativePath) : context.getObject()
  }

  /** @internal */
  protected getBoundOriginalObject(path: string, parentContext?: ODataContext): unknown {
    if (parentContext && !path.startsWith('/')) {
      const original = originalContextObjects.get(parentContext)?.value
      return original ? getOriginalContextObject(parentContext, path) : null
    }

    const resolvedPath = this.resolve(path, parentContext)
    if (!resolvedPath)
      return null
    const normalizedPath = resolvedPath.split(/[?#]/, 1)[0]?.replace(/^\/+|\/+$/g, '') ?? ''
    if (!normalizedPath)
      return null

    const context = this.getRegisteredContexts()
      .filter((candidate) => {
        const contextPath = candidate.getPath().replace(/^\/+|\/+$/g, '')
        return normalizedPath === contextPath || normalizedPath.startsWith(`${contextPath}/`)
      })
      .sort((left, right) => right.getPath().length - left.getPath().length)[0]
    if (!context)
      return null
    const original = originalContextObjects.get(context)?.value
    if (!original)
      return null

    const contextPath = context.getPath().replace(/^\/+|\/+$/g, '')
    const relativePath = normalizedPath.slice(contextPath.length).replace(/^\/+/, '')
    return getContextObjectAtPath(original, relativePath)
  }

  /** @internal */
  protected updateOriginalContextAfterWrite(path: string, values: ODataEntity, replace = false, etag?: string): void {
    // Entity contexts created from relative OData identities (for example
    // `Products(1)`) keep SAP's slashless context path. Writes accept that path,
    // while Model.resolve() correctly treats a slashless path without context
    // as unresolved. Normalize only for matching the already-bound cache entry.
    const resolvedPath = this.resolve(path.startsWith('/') ? path : `/${path}`)
    if (!resolvedPath)
      return
    const normalizedPath = resolvedPath.split(/[?#]/, 1)[0]?.replace(/^\/+|\/+$/g, '') ?? ''
    if (!normalizedPath)
      return

    const registered = this.getRegisteredContexts()
    const contexts = this.version === '4.0'
      ? new Set([...registered, ...Array.from(this.propertyBindings, binding => binding.context)])
      : registered
    for (const context of contexts) {
      if (context.getPath().replace(/^\/+|\/+$/g, '') !== normalizedPath)
        continue
      if (etag)
        mergeContextFromServer(context, { '@odata.etag': etag })
      const entity = etag ? { ...values, '@odata.etag': etag } : values
      if (replace)
        replaceOriginalContextFromServer(context, entity)
      else
        mergeOriginalContextFromServer(context, entity)
    }
  }

  /** Read a value already present in a bound OData context without starting a request. */
  getProperty<TValue = unknown>(path: string, context?: ODataContext): TValue {
    return this.getBoundObject(path, context) as TValue
  }

  /** @internal */
  protected getRegisteredContexts(): ODataContext[] {
    const contexts = new Set<ODataContext>()
    for (const binding of this.listBindings) {
      for (const context of binding.contexts.value) {
        if (context)
          contexts.add(context)
      }
    }
    for (const binding of this.contextBindings) {
      const context = binding.getBoundContext()
      if (context)
        contexts.add(context)
    }
    return [...contexts]
  }

  /** @internal */
  protected mergeContextSideEffects<T extends ODataEntity>(context: ODataContext<T>, incoming: T): void {
    mergeContextFromServer(context, incoming)
  }

  /** @internal */
  protected async requestSideEffectsOnRootBindings(absolutePaths: readonly string[], groupId: string): Promise<void> {
    let paths = [...absolutePaths]
    if (paths.some(path => sideEffectPathSegments(path).length > 2)) {
      const metadata = await this.getMetadata()
      paths = paths.flatMap((path) => {
        const segments = sideEffectPathSegments(path)
        const basePath = `/${segments[0]}`
        return getODataV4PathReductions(metadata, path, basePath)
      })
    }
    const bindings = [
      ...[...this.listBindings].filter(binding => binding.isRoot()),
      ...[...this.contextBindings].filter(binding => binding.isRoot()),
    ]
    await Promise.all(bindings.map(binding => binding.requestAbsoluteSideEffects(groupId, paths)))
  }

  protected async refreshAffectedBindings(path: string): Promise<void> {
    const refreshes: Promise<unknown>[] = []
    for (const binding of this.listBindings) {
      if (binding.isAffectedBy(path) && !binding.hasPendingChanges())
        refreshes.push(binding.refresh())
    }
    for (const binding of this.contextBindings) {
      if (binding.isAffectedBy(path))
        refreshes.push(binding.refresh())
    }
    await Promise.allSettled(refreshes)
  }

  /** Vue-first binding factory. The returned binding exposes refs for template/computed use. */
  bindList<T extends ODataEntity = ODataEntity>(path: string, parameters: ODataListParameters = {}): ODataListBinding<T> {
    if (!path.trim() || path.endsWith('/'))
      throw new TypeError('An OData list path must be non-empty and must not end with a slash.')
    return new ODataListBinding<T>(this, path, parameters)
  }

  /** @internal */
  resolvePropertyType(_context: ODataContext, _path: string): Promise<ODataPropertyType | undefined> {
    return Promise.resolve(undefined)
  }

  /** Vue-first equivalent of SAP's context binding, with reactive entity state. */
  bindContext<T extends ODataEntity = ODataEntity>(path: string, parameters: ODataContextParameters = {}, parentContext?: ODataParentContext): ODataContextBinding<T> {
    if (!path.trim())
      throw new TypeError('An OData context path must not be empty.')
    return new ODataContextBinding<T>(this, path, parameters, parentContext)
  }

  /** Bind a property relative to a loaded entity context and persist edits immediately. */
  bindProperty<TValue = unknown>(path: string, context: ODataContext, options: ODataPropertyBindingParameters = {}): ODataPropertyBinding<TValue> {
    const normalizedPath = path.replace(/^\/+/, '')
    if (!normalizedPath)
      throw new TypeError('An OData property path must not be empty.')
    if (!context.isAddressable && context.isTransient() !== true)
      throw new TypeError('The OData context has no service entity identity and cannot be updated.')
    return new ODataPropertyBinding<TValue>(this, context, normalizedPath, options)
  }

  /** Read model messages, optionally scoped to a context or target path and its child properties. */
  getMessages(): ODataMessage[]
  getMessages(context: ODataContext): ODataMessage[]
  getMessages(target: string): ODataMessage[]
  getMessages(target?: string | ODataContext): ODataMessage[]
  getMessages(target?: string | ODataContext): ODataMessage[] {
    const targetPath = target instanceof ODataContext ? target.getPath() : target
    if (!targetPath)
      return this.messages.value
    return this.messages.value
      .filter(message => messageMatchesTarget(message, targetPath))
      .sort((left, right) => messageSeverityOrder[left.severity] - messageSeverityOrder[right.severity])
  }

  /** Remove all messages, or only messages targeting a path and its descendants. */
  clearMessages(target?: string): void {
    if (!target) {
      this.messages.value = []
      return
    }
    this.messages.value = this.messages.value.filter(message => !messageMatchesTarget(message, target))
  }

  /** Resolve the key aliases and property paths used by entity predicates for a collection. */
  requestKeyPropertiesByPath(_path: string): Promise<ODataMessageKeyProperty[]> {
    return Promise.resolve([])
  }

  /** Load and cache the service CSDL document for metadata-driven OData features. */
  async getMetadata(): Promise<string> {
    if (this.metadataXml !== undefined)
      return this.metadataXml
    if (!this.metadataRequest) {
      this.metadataRequest = (async () => {
        // Like CacheManager in SAPUI5: a cacheable metadata document is read from the persistent cache first.
        const cacheKey = this.persistentMetadataCacheKey()
        const cache = cacheKey ? getODataPersistentCache() : null
        const cached = cache ? await cache.get(cacheKey!) : undefined
        if (cached !== undefined) {
          this.metadataXml = cached
          return cached
        }
        const url = this.metadataRequestUrl()
        const headers = this.requestHeaders()
        headers.set('Accept', 'application/xml')
        headers.set('x-csrf-token', 'Fetch')
        const response = await this.sendRequest(url, {
          method: 'GET',
          headers,
          credentials: this.credentials,
        })
        const body = await this.readResponseText(response)
        this.responsePaths.set(response, this.requestPath(url))
        this.updateResponseMessages(response, body, this.requestPath(url))
        if (!response.ok) {
          const payload = this.parseErrorPayload(body)
          // Name the service's own message, or the readable text of an HTML error page, not the raw markup.
          const serviceMessage = this.getErrorMessage(payload, response.status, response.statusText)
          const summary = serviceMessage.startsWith('OData request failed (') ? serviceMessage.replace(/^OData request failed \([^)]*\)\.\s*/, '') : serviceMessage
          throw new ODataRequestError(`OData metadata request failed (${response.status} ${response.statusText})${summary ? `: ${summary}` : '.'}`, {
            status: response.status,
            statusText: response.statusText,
            payload,
            requestPath: this.requestPath(url),
          })
        }
        const csrfToken = response.headers.get('x-csrf-token')
        if (csrfToken && csrfToken !== 'Required')
          this.csrfToken = csrfToken
        this.metadataXml = body
        if (cache)
          void cache.set(cacheKey!, body)
        return body
      })().finally(() => {
        this.metadataRequest = undefined
      })
    }
    return this.metadataRequest
  }

  /** @internal */
  protected invalidateMetadataCache(): boolean {
    if (this.metadataRequest)
      return false
    this.metadataXml = undefined
    return true
  }

  /** Snapshot for a specific group, with Vue-tracked queued and in-flight counts. */
  getBatchGroupState(groupId = this.defaultUpdateGroupId): ODataBatchGroupState {
    return {
      queued: this.batchGroups.get(groupId)?.length ?? 0,
      inFlight: (this.inFlightBatchSubmissions.get(groupId)?.size ?? 0) + (this.inFlightDirectWrites.get(groupId)?.size ?? 0),
    }
  }

  hasPendingChanges(groupId?: string): boolean {
    if (groupId) {
      return Boolean(this.batchGroups.get(groupId)?.length
        || this.inFlightBatchSubmissions.get(groupId)?.size
        || this.inFlightDirectWrites.get(groupId)?.size)
    }
    return [...this.batchGroups.values()].some(requests => requests.length > 0)
      || [...this.inFlightBatchSubmissions.values()].some(requests => requests.size > 0)
      || [...this.inFlightDirectWrites.values()].some(requests => requests.size > 0)
  }

  /** @internal */
  hasPendingChangesForPath(path: string): boolean {
    const resolvedPath = path.replace(/^\/+|\/+$/g, '')
    if (!resolvedPath)
      return false
    const requests = [
      ...[...this.batchGroups.values()].flat(),
      ...[...this.inFlightBatchSubmissions.values()].flatMap(submission => [...submission]),
      ...[...this.inFlightDirectWrites.values()].flatMap(writes => [...writes]),
    ]
    for (const request of requests) {
      const method = request.method.toUpperCase()
      if (!['MERGE', 'PUT', 'PATCH'].includes(method))
        continue
      const requestPath = request.url.pathname.startsWith(this.serviceUrl.pathname)
        ? request.url.pathname.slice(this.serviceUrl.pathname.length)
        : request.url.pathname.replace(/^\/+/, '')
      if (odataPathsAreRelated(resolvedPath, requestPath))
        return true
    }
    return false
  }

  private addInFlightBatchRequests(groupId: string, requests: readonly PendingBatchWrite[]): void {
    const inFlight = new Set(this.inFlightBatchSubmissions.get(groupId))
    requests.forEach(request => inFlight.add(request))
    this.inFlightBatchSubmissions.set(groupId, inFlight)
  }

  private removeInFlightBatchRequests(groupId: string, requests: readonly PendingBatchWrite[]): void {
    const inFlight = new Set(this.inFlightBatchSubmissions.get(groupId))
    requests.forEach(request => inFlight.delete(request))
    if (inFlight.size === 0)
      this.inFlightBatchSubmissions.delete(groupId)
    else
      this.inFlightBatchSubmissions.set(groupId, inFlight)
  }

  /** @internal */
  protected getPendingChangesSnapshot(getEntityKey: (path: string) => string | undefined): Record<string, ODataEntity> {
    const changes: Record<string, ODataEntity> = {}
    for (const requests of this.batchGroups.values()) {
      for (const request of requests) {
        const method = request.method.toUpperCase()
        if (!['MERGE', 'PUT', 'PATCH'].includes(method) && !(method === 'POST' && request.pendingChangeKey))
          continue

        let value: unknown
        try {
          value = request.bodyProvider ? request.bodyProvider() : request.body
          if (typeof value === 'string')
            value = JSON.parse(value) as unknown
        }
        catch {
          continue
        }
        if (!isODataRecord(value))
          continue

        const path = request.url.pathname.startsWith(this.serviceUrl.pathname)
          ? request.url.pathname.slice(this.serviceUrl.pathname.length)
          : request.url.pathname.replace(/^\/+/, '')
        const key = request.pendingChangeKey ?? getEntityKey(path)
        if (!key)
          continue
        changes[key] = mergePendingChangeValue(changes[key], value) as ODataEntity
      }
    }
    return changes
  }

  /** @internal */
  protected forcePendingEntityUpdate(entityKey: string, getEntityKey: (path: string) => string | undefined): boolean {
    let forced = false
    for (const requests of this.batchGroups.values()) {
      for (const request of requests) {
        if (!['MERGE', 'PATCH', 'PUT'].includes(request.method.toUpperCase()))
          continue
        const requestPath = request.url.pathname.startsWith(this.serviceUrl.pathname)
          ? request.url.pathname.slice(this.serviceUrl.pathname.length)
          : request.url.pathname.replace(/^\/+/, '')
        if (getEntityKey(requestPath) !== entityKey)
          continue
        const headers = new Headers(request.headers)
        headers.set('If-Match', '*')
        request.headers = headers
        forced = true
      }
    }
    return forced
  }

  protected pendingGroupIds(): string[] {
    return [...this.batchGroups.keys()]
  }

  /** @internal */
  protected enableContinueOnError(groupId: string): void {
    const activeBatch = this.activeBatchSubmissions.get(groupId)
    const requests = activeBatch?.requests ?? this.batchGroups.get(groupId) ?? []
    this.assertContinueOnErrorCompatible(requests)
    if (activeBatch && !activeBatch.sent)
      activeBatch.continueOnError = true
    else
      this.continueOnErrorGroups.add(groupId)
  }

  private assertContinueOnErrorCompatible(requests: readonly PendingBatchWrite[]): void {
    const changeSets = new Map<string, { count: number, hasStrictRequest: boolean }>()
    for (const request of requests) {
      const changeSetId = request.changeSetId ?? '__default__'
      const changeSet = changeSets.get(changeSetId) ?? { count: 0, hasStrictRequest: false }
      changeSet.count++
      changeSet.hasStrictRequest ||= new Headers(request.headers).get('prefer')?.toLowerCase().includes('handling=strict') ?? false
      changeSets.set(changeSetId, changeSet)
    }
    if ([...changeSets.values()].some(changeSet => changeSet.hasStrictRequest && changeSet.count > 1)) {
      throw new Error('Each request with strict handling must belong to its own change set due to the "odata.continue-on-error" preference')
    }
  }

  async resetChanges(groupId?: string): Promise<void> {
    const groups = groupId ? [groupId] : [...this.batchGroups.keys()]
    for (const id of groups)
      this.resetQueuedBatchRequests(id, () => true)
  }

  /** @internal */
  cancelQueuedPropertyWrites(signals: ReadonlySet<AbortSignal>): void {
    if (!signals.size)
      return
    for (const signal of signals)
      this.canceledPropertyWriteSignals.add(signal)
    for (const groupId of [...this.batchGroups.keys()])
      this.resetQueuedBatchRequests(groupId, request => !!request.signal && signals.has(request.signal))
  }

  private resetQueuedBatchRequests(groupId: string, matches: (request: PendingBatchWrite) => boolean): void {
    const queued = this.batchGroups.get(groupId) ?? []
    const reset = queued.filter(matches)
    if (!reset.length)
      return
    const remaining = queued.filter(request => !matches(request))
    if (remaining.length)
      this.batchGroups.set(groupId, remaining)
    else
      this.batchGroups.delete(groupId)
    for (const request of reset)
      this.rejectResetBatchRequest(groupId, request)
  }

  private rejectResetBatchRequest(groupId: string, request: PendingBatchWrite): void {
    if (request.abortListener)
      request.signal?.removeEventListener('abort', request.abortListener)
    request.onReset?.()
    request.reject(new ODataBatchResetError(groupId))
  }

  private coalesceBatchPatches(requests: readonly PendingBatchWrite[]): PendingBatchWrite[] {
    const merged: PendingBatchWrite[] = []
    const targets = new Map<string, { members: PendingBatchWrite[], request: PendingBatchWrite, body: unknown }>()
    for (const request of requests) {
      if (!request.coalesce || request.method.toUpperCase() !== 'PATCH' || typeof request.body !== 'string' || request.retryOnFailure) {
        targets.clear()
        merged.push(request)
        continue
      }

      const key = JSON.stringify([request.url.href, request.changeSetId, Array.from(new Headers(request.headers))])
      const body: unknown = JSON.parse(request.body)
      const target = targets.get(key)
      if (target) {
        target.members.push(request)
        target.body = mergeSideEffects(target.body, body)
        target.request.body = this.serializeRequestBody(target.body)
        continue
      }

      const members = [request]
      const combined: PendingBatchWrite = {
        ...request,
        resolve: (response) => {
          const path = this.responsePaths.get(response)
          for (const [index, member] of members.entries()) {
            const result = index === members.length - 1 ? response : response.clone()
            if (path)
              this.responsePaths.set(result, path)
            member.resolve(result)
          }
        },
        reject: error => members.forEach(member => member.reject(error)),
      }
      targets.set(key, { members, request: combined, body })
      merged.push(combined)
    }
    return merged
  }

  /** Submit one queued OData change group as an atomic change set. */
  async submitBatch(groupId = this.defaultUpdateGroupId): Promise<void> {
    const queued = this.batchGroups.get(groupId) ?? []
    this.batchGroups.delete(groupId)
    const pending = queued.filter((request) => {
      if (request.signal && this.canceledPropertyWriteSignals.has(request.signal)) {
        this.rejectResetBatchRequest(groupId, request)
        return false
      }
      if (request.abortListener)
        request.signal?.removeEventListener('abort', request.abortListener)
      if (request.signal?.aborted) {
        request.reject(new DOMException('The OData batch request was aborted.', 'AbortError'))
        return false
      }
      return true
    })
    if (pending.length === 0)
      return

    const shouldBatch = this.shouldBatchRequest(groupId)
    const requests = shouldBatch && pending.some(request => request.coalesce) ? this.coalesceBatchPatches(pending) : pending
    this.addInFlightBatchRequests(groupId, pending)
    const batchSubmission: ODataBatchSubmissionState | undefined = this.version === '4.0' && shouldBatch
      ? { requests, continueOnError: this.continueOnErrorGroups.delete(groupId), sent: false }
      : undefined
    if (batchSubmission)
      this.activeBatchSubmissions.set(groupId, batchSubmission)

    const fireV2BatchEvents = this.version === '2.0'
    let batchLifecycle: ODataBatchLifecycleState | undefined
    const fireInnerCompleted = (
      request: ODataBatchRequest,
      response?: Response,
      responseText?: string,
      error?: Error,
      successOverride?: boolean,
    ) => {
      if (!fireV2BatchEvents || !batchLifecycle || batchLifecycle.completedRequests.has(request))
        return
      batchLifecycle.completedRequests.add(request)
      const entry = batchLifecycle.entries.get(request)
      if (!entry)
        return
      const success = successOverride ?? response?.ok ?? false
      const message = error?.message ?? (!success
        ? response && responseText !== undefined
          ? this.getErrorMessage(this.parseErrorPayload(responseText), response.status, response.statusText)
          : 'OData batch request failed before a response was received.'
        : undefined)
      const responseInfo: ODataModelEventResponse = {
        ...(message ? { message } : {}),
        success,
        ...(response ? { headers: Object.fromEntries(response.headers.entries()), statusCode: response.status, statusText: response.statusText } : {}),
        ...(responseText !== undefined ? { responseText } : {}),
      }
      entry.success = success
      entry.response = responseInfo
      const parameters: ODataModelEventParameters = {
        ID: entry.ID,
        url: entry.url,
        type: entry.method,
        method: entry.method,
        async: true,
        headers: entry.headers,
        success,
        response: responseInfo,
        ...(error ? { errorobject: error } : {}),
        ...(response && !success ? { statusCode: String(response.status), statusText: response.statusText } : {}),
        ...(responseText !== undefined ? { responseText } : {}),
      }
      this.fireModelEvent('requestCompleted', parameters)
      const wasAborted = error?.name === 'AbortError'
      if (!success && !wasAborted) {
        this.fireModelEvent('requestFailed', {
          ...parameters,
          message: message ?? 'OData batch request failed.',
          statusCode: String(response?.status ?? 0),
          ...(response?.statusText ? { statusText: response.statusText } : {}),
        })
      }
    }
    const fireBatchCompleted = (
      response?: Response,
      responseText?: string,
      error?: Error,
      successOverride?: boolean,
    ) => {
      if (!fireV2BatchEvents || !batchLifecycle || batchLifecycle.completed)
        return
      batchLifecycle.completed = true
      const success = successOverride ?? response?.ok ?? false
      const message = error?.message ?? (!success
        ? response && responseText !== undefined
          ? this.getErrorMessage(this.parseErrorPayload(responseText), response.status, response.statusText)
          : 'OData batch request failed before a response was received.'
        : undefined)
      const responseInfo: ODataModelEventResponse = {
        ...(message ? { message } : {}),
        success,
        ...(response ? { headers: Object.fromEntries(response.headers.entries()), statusCode: response.status, statusText: response.statusText } : {}),
        ...(responseText !== undefined ? { responseText } : {}),
      }
      const parameters: ODataModelEventParameters = {
        ID: batchLifecycle.id,
        url: batchLifecycle.url.href,
        type: 'POST',
        method: 'POST',
        async: true,
        headers: batchLifecycle.headers,
        success,
        response: responseInfo,
        requests: batchLifecycle.requests,
        ...(error ? { errorobject: error } : {}),
        ...(response && !success ? { statusCode: String(response.status), statusText: response.statusText } : {}),
        ...(responseText !== undefined ? { responseText } : {}),
      }
      this.fireModelEvent('batchRequestCompleted', parameters)
      const wasAborted = error?.name === 'AbortError'
      if (!success && !wasAborted) {
        this.fireModelEvent('batchRequestFailed', {
          ...parameters,
          message: message ?? 'OData batch request failed.',
          statusCode: String(response?.status ?? 0),
          ...(response?.statusText ? { statusText: response.statusText } : {}),
        })
      }
    }
    const readEventResponseText = async (response: Response): Promise<string | undefined> => {
      try {
        return await response.clone().text()
      }
      catch {
        return undefined
      }
    }

    if (!shouldBatch) {
      try {
        const errors = await Promise.all(requests.map(async (request) => {
          try {
            const method = request.method.toUpperCase()
            const response = await this.executeRequest(request.url, {
              method: request.method,
              headers: request.headers,
              body: request.body,
              signal: request.signal,
            }, !['GET', 'HEAD'].includes(method), '$direct', request.bodyProvider, request, request.changeSetId)
            if (!response.ok) {
              const payload = await this.responsePayload(response)
              throw this.createResponseError(response, payload)
            }
            request.resolve(response)
            return undefined
          }
          catch (cause) {
            const error = cause instanceof Error ? cause : new Error(String(cause))
            if (request.retryOnFailure && !request.signal?.aborted) {
              request.onFailure?.(error)
              this.requeueBatchWrite(groupId, request)
            }
            else {
              request.reject(error)
            }
            return error
          }
        }))
        const failure = errors.find((error): error is Error => error !== undefined)
        if (failure)
          throw failure
        return
      }
      finally {
        this.removeInFlightBatchRequests(groupId, pending)
      }
    }

    try {
      const batchRequests: ODataBatchRequest[] = requests.map(({ bodyProvider, ...request }, index) => {
        const contentId = String(index + 1)
        const headers = new Headers(request.headers)
        if (request.expand)
          headers.set('Content-ID', contentId)
        return {
          ...request,
          headers,
          contentId,
          body: bodyProvider ? this.serializeRequestBody(bodyProvider()) : request.body,
        }
      })
      const expandedRequests = requests.flatMap((request, writeIndex) => {
        if (!request.expand)
          return []
        return [{
          writeIndex,
          request: {
            id: `${request.id}-expand`,
            method: 'GET',
            url: this.buildOperationUrl(`$${writeIndex + 1}`, {
              $expand: request.expand,
              $select: request.expand,
            }),
            // SAP does not carry createEntry's per-request headers over to the
            // follow-up GET; it uses the model-wide request headers instead.
            headers: this.requestHeaders(),
          } satisfies ODataBatchRequest,
        }]
      })
      const batch = serializeODataBatch([
        ...batchRequests,
        ...expandedRequests.map(expanded => expanded.request),
      ], this.serviceUrl)
      const url = this.withServiceParameters(new URL('$batch', this.serviceUrl))
      const headers = this.requestHeaders()
      headers.set('Accept', 'multipart/mixed')
      headers.set('Content-Type', batch.contentType)
      headers.set('MIME-Version', '1.0')
      if (this.tokenHandlingEnabled)
        headers.set('x-csrf-token', await this.getCsrfToken())
      const wireRequests: ODataBatchRequest[] = [
        ...batchRequests,
        ...expandedRequests.map(expanded => expanded.request),
      ]
      if (fireV2BatchEvents) {
        const entries = new Map<ODataBatchRequest, ODataBatchEventRequest>()
        const changeSets = new Map<string, ODataBatchEventRequest[]>()
        const independentRequests: ODataBatchEventRequest[] = []
        for (const embeddedRequest of wireRequests) {
          const method = embeddedRequest.method.toUpperCase()
          const entry: ODataBatchEventRequest = {
            ID: this.createModelRequestId(),
            url: embeddedRequest.url.href,
            method,
            headers: Object.fromEntries(new Headers(embeddedRequest.headers).entries()),
          }
          entries.set(embeddedRequest, entry)
          if (method === 'GET') {
            independentRequests.push(entry)
          }
          else {
            const changeSetId = embeddedRequest.changeSetId ?? '__default__'
            const changeSet = changeSets.get(changeSetId) ?? []
            changeSet.push(entry)
            changeSets.set(changeSetId, changeSet)
          }
        }
        batchLifecycle = {
          id: this.createModelRequestId(),
          url,
          headers: Object.fromEntries(headers.entries()),
          requests: [...changeSets.values(), ...independentRequests],
          wireRequests,
          entries,
          completedRequests: new Set(),
          sent: false,
          completed: false,
        }
      }
      const request = () => {
        if (batchSubmission && !batchSubmission.sent) {
          batchSubmission.continueOnError = batchSubmission.continueOnError || this.continueOnErrorGroups.delete(groupId)
          if (batchSubmission.continueOnError)
            headers.set('Prefer', 'odata.continue-on-error')
          batchSubmission.sent = true
          if (this.activeBatchSubmissions.get(groupId) === batchSubmission)
            this.activeBatchSubmissions.delete(groupId)
        }
        if (fireV2BatchEvents && batchLifecycle && !batchLifecycle.sent) {
          batchLifecycle.sent = true
          for (const embeddedRequest of wireRequests) {
            const entry = batchLifecycle.entries.get(embeddedRequest)
            if (!entry)
              continue
            this.fireModelEvent('requestSent', {
              ID: entry.ID,
              url: entry.url,
              type: entry.method,
              method: entry.method,
              async: true,
              headers: entry.headers,
            })
          }
          this.fireModelEvent('batchRequestSent', {
            ID: batchLifecycle.id,
            url: url.href,
            type: 'POST',
            method: 'POST',
            async: true,
            headers: batchLifecycle.headers,
            requests: batchLifecycle.requests,
          })
        }
        return this.sendRequest(url, {
          method: 'POST',
          headers,
          body: batch.body,
          credentials: this.credentials,
        })
      }
      let response = await request()
      if (batchLifecycle)
        batchLifecycle.response = response
      if (response.status === 403 && this.tokenHandlingEnabled) {
        await this.cancelPendingResponse(response)
        this.csrfToken = undefined
        headers.set('x-csrf-token', await this.getCsrfToken())
        response = await request()
        if (batchLifecycle)
          batchLifecycle.response = response
      }
      const responseBody = await this.readResponseText(response)
      if (batchLifecycle)
        batchLifecycle.responseText = responseBody
      if (!response.ok) {
        const payload = this.parseErrorPayload(responseBody)
        const requestPath = this.requestPath(url)
        this.responsePaths.set(response, requestPath)
        this.updateResponseMessages(response, payload, requestPath)
        throw this.createResponseError(response, payload)
      }

      const parts = deserializeODataBatch(response.headers.get('content-type') ?? '', responseBody)
      const standaloneReadParts = parts.filter(part => part.id === undefined)
      const requestReadOrdinals = new Map<number, number>()
      const changeSetResponseOrdinals = new Map<number, number>()
      let nextReadOrdinal = 0
      let nextChangeSetResponseOrdinal = 0
      for (const [index, request] of requests.entries()) {
        if (request.method.toUpperCase() === 'GET')
          requestReadOrdinals.set(index, nextReadOrdinal++)
        else
          changeSetResponseOrdinals.set(index, nextChangeSetResponseOrdinal++)
      }
      const expandedReadOrdinals = new Map<number, number>(expandedRequests.map(({ writeIndex }, index) => [writeIndex, nextReadOrdinal + index]))
      for (const [index, batchRequest] of requests.entries()) {
        const eventRequest = batchRequests[index]!
        const contentId = batchRequests[index]?.contentId
        const partIndex = parts.findIndex(part => part.id?.split('.')[0] === contentId)
        const isReadRequest = batchRequest.method.toUpperCase() === 'GET'
        const part = isReadRequest
          ? standaloneReadParts[requestReadOrdinals.get(index)!]
          : partIndex >= 0 ? parts[partIndex] : parts[changeSetResponseOrdinals.get(index)!]
        if (!part) {
          const error = new Error('The OData batch response did not contain a result for this change.')
          fireInnerCompleted(eventRequest, undefined, undefined, error, false)
          batchRequest.reject(error)
        }
        else if (!part.response.ok) {
          const requestPath = this.requestPath(batchRequest.url)
          this.responsePaths.set(part.response, requestPath)
          const partBody = await part.response.text()
          const payload = this.parseErrorPayload(partBody)
          this.updateResponseMessages(part.response, payload, requestPath)
          const error = this.createResponseError(part.response, payload)
          fireInnerCompleted(eventRequest, part.response, partBody, error, false)
          if (batchRequest.retryOnFailure && !batchRequest.signal?.aborted) {
            batchRequest.onFailure?.(error)
            this.requeueBatchWrite(groupId, batchRequest)
          }
          else {
            batchRequest.reject(error)
          }
        }
        else {
          this.responsePaths.set(part.response, this.requestPath(batchRequest.url))
          fireInnerCompleted(eventRequest, part.response, await readEventResponseText(part.response), undefined, true)
          if (batchRequest.expand) {
            const readOrdinal = expandedReadOrdinals.get(index)!
            const expandedPart = standaloneReadParts[readOrdinal]
            const expandedRequest = expandedRequests.find(expanded => expanded.writeIndex === index)?.request
            if (!expandedPart) {
              this.expandFailedCreateResponses.add(part.response)
              if (expandedRequest) {
                const error = new Error('The OData batch response did not contain the expanded entity result.')
                fireInnerCompleted(expandedRequest, undefined, undefined, error, false)
              }
            }
            else {
              if (expandedRequest) {
                const responseText = await readEventResponseText(expandedPart.response)
                if (expandedPart.response.ok) {
                  fireInnerCompleted(expandedRequest, expandedPart.response, responseText, undefined, true)
                }
                else {
                  const errorPayload = this.parseErrorPayload(responseText ?? '')
                  const error = new ODataRequestError(this.getErrorMessage(errorPayload, expandedPart.response.status, expandedPart.response.statusText), {
                    status: expandedPart.response.status,
                    statusText: expandedPart.response.statusText,
                    payload: errorPayload,
                    requestPath: this.requestPath(expandedRequest.url),
                  })
                  fireInnerCompleted(expandedRequest, expandedPart.response, responseText, error, false)
                }
              }
              const expandRequestPath = expandedRequest ? this.requestPath(expandedRequest.url) : this.requestPath(batchRequest.url)
              this.responsePaths.set(expandedPart.response, expandRequestPath)
              try {
                const expandedPayload = await this.responsePayload(expandedPart.response)
                if (!expandedPart.response.ok) {
                  this.expandFailedCreateResponses.add(part.response)
                }
                else {
                  const expandedEntity = expandedPayload === undefined
                    ? undefined
                    : this.parseEntityResponse<ODataEntity>(expandedPayload)
                  if (expandedEntity && typeof expandedEntity === 'object' && !Array.isArray(expandedEntity))
                    this.expandedCreateEntities.set(part.response, expandedEntity)
                  else
                    this.expandFailedCreateResponses.add(part.response)
                }
              }
              catch {
                // SAP reports an expansion failure separately; the successful
                // POST still resolves and keeps its original representation.
                this.expandFailedCreateResponses.add(part.response)
              }
            }
          }
          batchRequest.resolve(part.response)
        }
      }
      fireBatchCompleted(response, responseBody, undefined, true)
    }
    catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause))
      if (batchLifecycle?.sent && !batchLifecycle.completed) {
        const response = batchLifecycle.response
        const responseText = batchLifecycle.responseText
        for (const embeddedRequest of batchLifecycle.wireRequests) {
          if (batchLifecycle.completedRequests.has(embeddedRequest))
            continue
          if (response && responseText !== undefined) {
            const payload = this.parseErrorPayload(responseText)
            const requestError = new ODataRequestError(this.getErrorMessage(payload, response.status, response.statusText), {
              status: response.status,
              statusText: response.statusText,
              payload,
              requestPath: this.requestPath(embeddedRequest.url),
            })
            fireInnerCompleted(embeddedRequest, response, responseText, requestError, false)
          }
          else {
            fireInnerCompleted(embeddedRequest, undefined, undefined, error, false)
          }
        }
        fireBatchCompleted(response, responseText, error, false)
      }
      for (const request of requests) {
        if (request.retryOnFailure && !request.signal?.aborted) {
          request.onFailure?.(error)
          this.requeueBatchWrite(groupId, request)
        }
        else {
          request.reject(error)
        }
      }
      throw error
    }
    finally {
      this.removeInFlightBatchRequests(groupId, pending)
      if (batchSubmission && this.activeBatchSubmissions.get(groupId) === batchSubmission)
        this.activeBatchSubmissions.delete(groupId)
      if (batchSubmission && !batchSubmission.sent && batchSubmission.continueOnError)
        this.continueOnErrorGroups.add(groupId)
    }
  }

  async readList<T extends ODataEntity>(path: string, start: number, length: number, parameters: ODataListParameters, signal: AbortSignal, continuationLink?: string, groupId?: string): Promise<{ items: T[], count?: number, nextLink?: string, data?: unknown }> {
    const url = this.buildListUrl(path, start, length, parameters, continuationLink)
    const response = await this.executeRequest(url, {
      method: 'GET',
      headers: this.requestHeaders(),
      signal,
    }, false, groupId)
    const payload = await this.readResponseJson(response)
    this.updateResponseMessages(response, payload, this.requestPath(url))
    if (!response.ok)
      throw this.createResponseError(response, payload)
    return { ...this.parseListResponse<T>(payload), data: payload }
  }

  /** @internal */
  async readListCount(path: string, parameters: ODataListParameters, signal: AbortSignal, groupId?: string): Promise<number> {
    const countPath = `${path.replace(/\/+$/, '')}/$count`
    const filter = parameters.$filter ?? parameters.filter
    const query = new URLSearchParams()
    if (filter)
      query.set('$filter', filter)
    if (parameters.$search)
      query.set('$search', parameters.$search)
    for (const [name, value] of Object.entries(parameters.custom ?? {})) {
      if (!name.startsWith('$'))
        query.set(name, value)
    }
    const url = this.buildOperationUrl(countPath, query, parameters.bCanonicalRequest)
    const headers = this.requestHeaders()
    headers.set('Accept', 'text/plain')
    const response = await this.executeRequest(url, {
      method: 'GET',
      headers,
      signal,
    }, false, groupId)
    const requestPath = this.requestPath(url)
    this.responsePaths.set(response, requestPath)
    const body = await this.readResponseText(response)
    const payload = this.parseErrorPayload(body)
    this.updateResponseMessages(response, payload, requestPath)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    const countText = body.trim()
    const count = Number(countText)
    if (!/^\d+$/.test(countText) || !Number.isSafeInteger(count))
      throw new TypeError(`The OData collection count response must be a non-negative integer; received "${body}".`)
    return count
  }

  /** Read one entity by its OData resource path. */
  async read<T>(path: string, query?: ODataQueryParameters, options: ODataOperationOptions = {}): Promise<T> {
    const response = await this.executeRequest(this.buildOperationUrl(path, query, options.canonicalRequest), {
      method: 'GET',
      headers: options.headers,
      signal: options.signal,
    }, false, options.groupId)
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    return this.parseEntityResponse<T>(payload)
  }

  /**
   * Refresh the targets of successful property writes together after the update group settles.
   * @internal
   */
  requestPropertySideEffects(context: ODataContext, paths: readonly ODataSideEffectPathExpression[], signal: AbortSignal): Promise<void> {
    const path = context.path
    let pending = this.queuedPropertySideEffects.get(context)
    if (!pending || pending.path !== path) {
      const group = { path, requests: [] as NonNullable<typeof pending>['requests'] }
      pending = group
      this.queuedPropertySideEffects.set(context, group)
      setTimeout(async () => {
        if (this.queuedPropertySideEffects.get(context) === group)
          this.queuedPropertySideEffects.delete(context)
        const stillCurrent = () => context.path === path && group.requests.some(request => !request.signal.aborted)
        try {
          if (stillCurrent()) {
            const targets = new Map(group.requests.filter(request => !request.signal.aborted).flatMap(({ paths }) => paths.map(path => [JSON.stringify(path), path] as const)))
            await this.requestContextSideEffects(context, [...targets.values()], '$direct', stillCurrent)
          }
          for (const request of group.requests)
            request.resolve()
        }
        catch (cause) {
          for (const request of group.requests)
            request.reject(cause)
        }
      }, 0)
    }
    const group = pending
    return new Promise((resolve, reject) => group.requests.push({ paths, signal, resolve, reject }))
  }

  private async requestContextSideEffects<T extends ODataEntity>(context: ODataContext<T>, paths: readonly ODataSideEffectPathExpression[], requestedGroupId?: string, stillCurrent?: () => boolean): Promise<void> {
    if (this.version !== '4.0')
      throw new TypeError('requestSideEffects() is only supported by OData V4 contexts.')
    if (!context.isAddressable || context.isTransient())
      throw new TypeError('requestSideEffects() requires a persisted, addressable entity context.')

    const groupId = requestedGroupId ?? this.defaultUpdateGroupId
    if (typeof groupId !== 'string')
      throw new TypeError(`Invalid OData V4 group ID: ${String(groupId)}`)
    validateODataV4GroupId(groupId)

    let request = buildSideEffectsRequest(paths)
    const requests: Promise<unknown>[] = []
    let metadata: string | undefined
    let modelPaths: string[] = []
    if (request.absolutePaths.length || request.relativeExpressions.some((expression) => {
      const path = sideEffectExpressionPath(expression)
      return Boolean(path && !path.startsWith('/') && path.includes('/'))
    })) {
      metadata = await this.getMetadata()
    }
    if (stillCurrent && !stillCurrent())
      return

    if (request.absolutePaths.length) {
      const entityContainer = parseODataV4EntityContainerName(metadata!)
      if (!entityContainer)
        throw new Error('Missing OData V4 entity-container metadata.')
      const containerPrefix = `/${entityContainer}/`
      modelPaths = request.absolutePaths.map((path) => {
        if (!path.startsWith(containerPrefix))
          throw new TypeError(`Absolute OData side-effect paths must start with '${containerPrefix}': ${path}`)
        return path.slice(containerPrefix.length - 1)
      })
      requests.push(this.requestSideEffectsOnRootBindings(modelPaths, groupId))
    }

    const contextPath = context.path.replace(/\/+$/, '')
    const rootBindingPaths = [
      ...[...this.listBindings].filter(binding => binding.isRoot()).map(binding => binding.path),
      ...[...this.contextBindings].filter(binding => binding.isRoot()).map(binding => binding.path),
    ]
      .map(path => `/${path.replace(/^\/+|\/+$/g, '')}`)
      .filter(path => relativeODataMetaPath(contextPath, path) !== undefined)
      .sort((left, right) => sideEffectPathSegments(right).length - sideEffectPathSegments(left).length)
    const rootPath = rootBindingPaths[0] ?? contextPath
    const pathsForRootBindings = new Set<string>()
    const relativeExpressions = request.relativeExpressions.flatMap((expression) => {
      const path = sideEffectExpressionPath(expression)
      if (!path || path.startsWith('/') || !path.includes('/'))
        return [expression]

      const absolutePath = `${contextPath}/${path}`
      return getODataV4PathReductions(metadata!, absolutePath, rootPath).flatMap((reducedPath) => {
        const relativePath = relativeODataMetaPath(reducedPath, contextPath)
        if (relativePath === undefined) {
          pathsForRootBindings.add(reducedPath)
          return []
        }
        return [relativePath ? withSideEffectExpressionPath(expression, relativePath) : null]
      })
    })
    if (request.relativeExpressions.some((expression) => {
      const path = sideEffectExpressionPath(expression)
      return Boolean(path && !path.startsWith('/') && path.includes('/'))
    })) {
      request = buildSideEffectsRequest([...relativeExpressions, ...request.absolutePaths])
    }

    const unrequestedRootPaths = [...pathsForRootBindings]
      .filter(path => !modelPaths.some(modelPath => odataMetaPathHasPrefix(path, modelPath)))
    if (unrequestedRootPaths.length)
      requests.push(this.requestSideEffectsOnRootBindings(unrequestedRootPaths, groupId))

    if (request.hasRelativePaths) {
      const baseline = originalContextObjects.get(context)?.value
      requests.push(this.read<T>(context.path, request.query, { groupId }).then((entity) => {
        if (stillCurrent && !stillCurrent())
          return
        if (!entity || typeof entity !== 'object' || Array.isArray(entity))
          throw new TypeError('The OData V4 side-effects response must contain an entity object.')
        const original = originalContextObjects.get(context)?.value
        const delta = stillCurrent && baseline && original ? currentSideEffectDelta(entity, context.object.value, original, baseline) : entity
        if (Object.keys(delta).length)
          mergeContextFromServer(context, delta as T)
      }))
    }

    await Promise.all(requests)
  }

  /** Create an entity in the given entity set. */
  async create<T>(path: string, entity: Partial<T>, options: ODataOperationOptions = {}): Promise<T | undefined> {
    const response = await this.executeWrite(path, 'POST', entity, options)
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    const created = this.parseEntityResponse<T>(payload)
    await this.notifyWriteSucceeded(path, options.refreshAfterChange)
    return created
  }

  /** @internal */
  async createTransientEntity<T extends ODataEntity>(path: string, getEntity: () => T, options: ODataOperationOptions & { expand?: string } = {}, onFailure?: (error: Error) => void, onReset?: () => void, pendingChangeKey?: string): Promise<{ entity: T, location?: string, response: Response }> {
    const response = await this.executeWrite(path, 'POST', undefined, options, getEntity, { retryOnFailure: true, onFailure, onReset, expand: options.expand, pendingChangeKey: pendingChangeKey?.replace(/^\/+/, '') })
    const callbackResponse = response.clone()
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    const created = payload === undefined ? undefined : this.parseEntityResponse<T>(payload)
    const expanded = this.expandedCreateEntities.get(response)
    const submitted = getEntity()
    const entity = created && typeof created === 'object'
      ? { ...submitted, ...created, ...expanded }
      : expanded ? { ...submitted, ...expanded } : submitted
    if (!entity || typeof entity !== 'object')
      throw new Error(`OData entity creation for "${path}" returned no usable entity data.`)
    if (this.expandFailedCreateResponses.has(response))
      Object.assign(callbackResponse, { expandAfterCreateFailed: true })
    return {
      entity,
      location: response.headers.get('odata-entityid') ?? response.headers.get('location') ?? undefined,
      response: callbackResponse,
    }
  }

  /** @internal */
  async resolveCreatedEntityPath<T extends ODataEntity>(path: string, entity: T, location?: string): Promise<string> {
    const withLocation = location && !entity['@odata.id']
      ? { ...entity, '@odata.id': location }
      : entity
    const identity = entityContextIdentity(this, path, withLocation, 0)
    if (identity.isAddressable)
      return identity.path

    const entitySet = path.replace(/\/+$/, '').split('/').at(-1) ?? ''
    const keys = parseODataEntityKeyProperties(await this.getMetadata(), entitySet)
    if (!keys)
      throw new Error(`OData entity identity for "${path}" is missing from the POST response and metadata has no key definition.`)
    return buildODataEntityPath(entitySet, entity, keys)
  }

  /** Apply a partial entity update (PATCH in V4, MERGE in V2). */
  async update<T>(path: string, delta: Partial<T>, options: ODataOperationOptions = {}): Promise<void> {
    const response = await this.executeWrite(path, this.updateHttpMethod, delta, options, undefined, { coalesce: this.version === '4.0' && options.coalesce })
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    const returnedEtag = this.version === '4.0'
      ? response.headers.get('etag') ?? this.parseEntityResponse<ODataEntity | undefined>(payload)?.['@odata.etag']
      : undefined
    this.updateOriginalContextAfterWrite(path, delta as ODataEntity, false, typeof returnedEtag === 'string' ? returnedEtag : undefined)
    await this.notifyWriteSucceeded(path, options.refreshAfterChange)
  }

  /** Replace an entity with a full representation. */
  async replace<T>(path: string, entity: T, options: ODataOperationOptions = {}): Promise<void> {
    const response = await this.executeWrite(path, 'PUT', entity, options)
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    if (entity && typeof entity === 'object' && !Array.isArray(entity))
      this.updateOriginalContextAfterWrite(path, entity as ODataEntity, true)
    await this.notifyWriteSucceeded(path, options.refreshAfterChange)
  }

  /** Delete an entity by its OData resource path. */
  async delete(path: string, options: ODataOperationOptions = {}): Promise<void> {
    const response = await this.executeWrite(path, 'DELETE', undefined, options)
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    await this.notifyWriteSucceeded(path, options.refreshAfterChange)
  }

  /** SAP-style alias for delete, matching OData V2 Model.remove(). */
  async remove(path: string, options: ODataOperationOptions = {}): Promise<void> {
    return this.delete(path, options)
  }

  /** Execute a bound or unbound OData action using POST. */
  async executeAction<TResult = void>(path: string, parameters: Record<string, unknown> = {}, options: ODataOperationOptions = {}): Promise<TResult | undefined> {
    const response = await this.executeWrite(path, 'POST', parameters, options)
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    await this.notifyWriteSucceeded(path, options.refreshAfterChange)
    return response.status === 204 ? undefined : this.parseEntityResponse<TResult>(payload)
  }

  /** @internal */
  getPropertyUpdateOptions(_context: ODataContext): Pick<ODataOperationOptions, 'groupId' | 'changeSetId'> {
    return { groupId: this.defaultUpdateGroupId }
  }

  /** Execute an OData function using GET. V4 arguments belong in `path`; V2 function-import arguments can be passed as query parameters. */
  async executeFunction<TResult = unknown>(path: string, query?: ODataQueryParameters, options: ODataFunctionOptions = {}): Promise<TResult | undefined> {
    const method = options.method ?? 'GET'
    if (this.version === '4.0' && method !== 'GET')
      throw new TypeError('OData V4 functions must be executed with GET.')

    let requestQuery = query
    if (this.version === '2.0') {
      requestQuery = query instanceof URLSearchParams ? new URLSearchParams(query) : new URLSearchParams()
      if (!(query instanceof URLSearchParams) && query) {
        for (const [name, value] of Object.entries(query)) {
          if (value !== undefined && value !== null)
            requestQuery.set(name, String(value))
        }
      }
      if (!requestQuery.has('$format'))
        requestQuery.set('$format', 'json')
    }

    const headers = new Headers(options.headers)
    if (!headers.has('Accept'))
      headers.set('Accept', 'application/json')
    const response = await this.executeRequest(this.buildOperationUrl(path, requestQuery, options.canonicalRequest), {
      method,
      headers,
      signal: options.signal,
    }, method === 'POST', options.groupId, undefined, undefined, this.version === '2.0' ? options.changeSetId : undefined)
    const payload = await this.responsePayload(response)
    if (!response.ok)
      throw this.createResponseError(response, payload)
    if (method === 'POST')
      await this.notifyWriteSucceeded(path, options.refreshAfterChange)
    return payload === undefined ? undefined : this.parseEntityResponse<TResult>(payload)
  }

  protected get updateHttpMethod(): 'PATCH' | 'MERGE' {
    return 'PATCH'
  }

  /** Serialize write bodies; protocol models can adapt JavaScript values to their wire format. */
  protected serializeRequestBody(body: unknown): string {
    return JSON.stringify(body) ?? 'null'
  }

  protected parseEntityResponse<T>(payload: unknown): T {
    const response = payload as ODataEntity | undefined
    if (this.version === '2.0' && response && typeof response === 'object' && Object.hasOwn(response, 'd'))
      return response.d as T
    return payload as T
  }

  private async executeWrite(path: string, method: string, body: unknown, options: ODataOperationOptions, bodyProvider?: () => unknown, behavior: ODataWriteBehavior = {}): Promise<Response> {
    const headers = new Headers(options.headers)
    if ((body !== undefined || bodyProvider) && !headers.has('Content-Type'))
      headers.set('Content-Type', 'application/json')
    if (options.etag)
      headers.set('If-Match', options.etag)
    return this.executeRequest(this.buildOperationUrl(path, options.query, options.canonicalRequest), {
      method,
      headers,
      body: bodyProvider || body === undefined ? undefined : this.serializeRequestBody(body),
      signal: options.signal,
    }, true, options.groupId, bodyProvider, behavior, this.version === '2.0' ? options.changeSetId : undefined)
  }

  private async executeRequest(url: URL, init: RequestInit, isWrite = false, groupId?: string, bodyProvider?: () => unknown, behavior: ODataWriteBehavior = {}, changeSetId?: string): Promise<Response> {
    const headers = this.requestHeaders()
    new Headers(init.headers).forEach((value, name) => headers.set(name, value))
    if (groupId && groupId !== '$direct' && this.shouldBatchRequest(groupId))
      return this.queueBatchWrite(groupId, url, { ...init, headers }, bodyProvider, behavior, changeSetId)

    const directWrite = isWrite ? { url, method: init.method ?? 'GET' } : undefined
    const directGroupId = groupId ?? '$direct'
    if (directWrite) {
      const writes = new Set(this.inFlightDirectWrites.get(directGroupId))
      writes.add(directWrite)
      this.inFlightDirectWrites.set(directGroupId, writes)
    }
    try {
      const hasCallerToken = headers.has('x-csrf-token') && headers.get('x-csrf-token') !== 'Fetch'
      if (isWrite && this.tokenHandlingEnabled && !hasCallerToken)
        headers.set('x-csrf-token', await this.getCsrfToken())

      const request = () => this.sendRequest(url, {
        ...init,
        body: bodyProvider ? this.serializeRequestBody(bodyProvider()) : init.body,
        headers,
        credentials: this.credentials,
      }, { modelEvents: this.version === '2.0' })
      let response = await request()
      this.responsePaths.set(response, this.requestPath(url))
      if (isWrite && this.tokenHandlingEnabled && response.status === 403 && !hasCallerToken) {
        await this.cancelPendingResponse(response)
        this.csrfToken = undefined
        headers.set('x-csrf-token', await this.getCsrfToken())
        response = await request()
        this.responsePaths.set(response, this.requestPath(url))
      }
      return response
    }
    finally {
      if (directWrite) {
        const writes = new Set(this.inFlightDirectWrites.get(directGroupId))
        writes.delete(directWrite)
        if (writes.size === 0)
          this.inFlightDirectWrites.delete(directGroupId)
        else
          this.inFlightDirectWrites.set(directGroupId, writes)
      }
    }
  }

  private queueBatchWrite(groupId: string, url: URL, init: RequestInit, bodyProvider?: () => unknown, behavior: ODataWriteBehavior = {}, changeSetId?: string): Promise<Response> {
    if (!init.method)
      return Promise.reject(new TypeError('An OData batch request must have an HTTP method.'))

    const signal = init.signal ?? undefined
    return new Promise<Response>((resolve, reject) => {
      const queue = this.batchGroups.get(groupId) ?? []
      const request: PendingBatchWrite = {
        id: String(queue.length + 1),
        method: init.method!,
        url,
        headers: new Headers(init.headers),
        body: init.body,
        ...(changeSetId !== undefined ? { changeSetId } : {}),
        bodyProvider,
        ...behavior,
        signal,
        resolve,
        reject,
      }
      if (this.version === '4.0' && this.continueOnErrorGroups.has(groupId))
        this.assertContinueOnErrorCompatible([...queue, request])
      if (!this.addBatchAbortListener(groupId, request))
        return
      this.batchGroups.set(groupId, [...queue, request])
      if (this.shouldAutoSubmitBatchGroup(groupId))
        this.scheduleAutoBatch(groupId)
    })
  }

  private addBatchAbortListener(groupId: string, request: PendingBatchWrite): boolean {
    if (request.signal && this.canceledPropertyWriteSignals.has(request.signal)) {
      this.rejectResetBatchRequest(groupId, request)
      return false
    }
    if (request.signal?.aborted) {
      request.reject(new DOMException('The OData batch request was aborted.', 'AbortError'))
      return false
    }
    if (request.signal) {
      request.abortListener = () => {
        const current = this.batchGroups.get(groupId)
        if (current) {
          const remaining = current.filter(item => item !== request)
          if (remaining.length === 0)
            this.batchGroups.delete(groupId)
          else if (remaining.length !== current.length)
            this.batchGroups.set(groupId, remaining)
        }
        request.reject(new DOMException('The OData batch request was aborted.', 'AbortError'))
      }
      request.signal.addEventListener('abort', request.abortListener, { once: true })
    }
    return true
  }

  private requeueBatchWrite(groupId: string, request: PendingBatchWrite): void {
    const queue = this.batchGroups.get(groupId) ?? []
    if (!this.addBatchAbortListener(groupId, request))
      return
    this.batchGroups.set(groupId, [...queue, request])
  }

  private scheduleAutoBatch(groupId: string): void {
    if (this.autoBatchScheduled.has(groupId))
      return
    this.autoBatchScheduled.add(groupId)
    queueMicrotask(() => {
      this.autoBatchScheduled.delete(groupId)
      void this.submitBatch(groupId).catch(() => undefined)
    })
  }

  private async getCsrfToken(): Promise<string> {
    if (this.csrfToken)
      return this.csrfToken
    if (!this.csrfTokenRequest) {
      this.csrfTokenRequest = (async () => {
        const headers = new Headers(this.headers)
        headers.set('Accept', 'application/xml')
        headers.set('x-csrf-token', 'Fetch')
        const metadataUrl = this.metadataRequestUrl()
        const response = await this.sendRequest(metadataUrl, {
          method: 'GET',
          headers,
          credentials: this.credentials,
        })
        this.responsePaths.set(response, this.requestPath(metadataUrl))
        if (!response.ok) {
          const payload = await this.responsePayload(response)
          throw this.createResponseError(response, payload)
        }
        const token = response.headers.get('x-csrf-token')
        await this.cancelPendingResponse(response)
        if (!token || token === 'Required')
          throw new Error('The OData service did not return an x-csrf-token header for the Fetch request.')
        this.updateResponseMessages(response, undefined, this.requestPath(metadataUrl))
        this.csrfToken = token
        return token
      })().finally(() => {
        this.csrfTokenRequest = undefined
      })
    }
    return this.csrfTokenRequest
  }

  /** @internal */
  protected refreshCsrfToken(): Promise<string> {
    this.csrfToken = undefined
    if (!this.csrfTokenRequest) {
      this.csrfTokenRequest = (async () => {
        const url = this.withServiceParameters(new URL('.', this.serviceUrl))
        const headers = this.requestHeaders()
        headers.set('x-csrf-token', 'Fetch')
        const response = await this.sendRequest(url, {
          method: 'GET',
          headers,
          credentials: this.credentials,
        })
        this.responsePaths.set(response, this.requestPath(url))
        const payload = await this.responsePayload(response)
        if (!response.ok)
          throw this.createResponseError(response, payload)
        const token = response.headers.get('x-csrf-token')
        if (!token || token === 'Required')
          throw new Error('The OData service did not return an x-csrf-token header for the service-root Fetch request.')
        this.csrfToken = token
        return token
      })().finally(() => {
        this.csrfTokenRequest = undefined
      })
    }
    return this.csrfTokenRequest
  }

  private buildOperationUrl(path: string, query?: ODataQueryParameters, canonicalRequest?: boolean): URL {
    if (!path.trim())
      throw new TypeError('An OData resource path must not be empty.')
    const requestPath = this.canonicalizeRequestPath(path, canonicalRequest)
    const url = /^https?:\/\//i.test(requestPath)
      ? new URL(requestPath)
      : new URL(requestPath.replace(/^\/+/, ''), this.serviceUrl)
    this.withServiceParameters(url)
    if (query instanceof URLSearchParams) {
      query.forEach((value, name) => url.searchParams.set(name, value))
    }
    else if (query) {
      for (const [name, value] of Object.entries(query)) {
        if (value !== undefined && value !== null)
          url.searchParams.set(name, String(value))
      }
    }
    return url
  }

  /** Protocol models can shorten request paths while leaving Vue contexts and paths untouched. */
  protected canonicalizeRequestPath(path: string, _canonicalRequest?: boolean): string {
    return path
  }

  /** Protocol models can disable `$batch` while retaining their request-group APIs. */
  protected shouldBatchRequest(_groupId: string): boolean {
    return true
  }

  /** Protocol models can defer selected groups and auto-submit the rest. */
  protected shouldAutoSubmitBatchGroup(groupId: string): boolean {
    return groupId === '$auto' || groupId.startsWith('$auto.')
  }

  /**
   * The persistent cache key of the metadata document, or undefined when it must always be requested. OData V4 relies on
   * the browser's HTTP cache, like SAPUI5; the V2 model caches metadata whose URL carries a `sap-context-token`.
   */
  protected persistentMetadataCacheKey(): string | undefined {
    return undefined
  }

  /** Build the service metadata URL; protocol models may append metadata-only parameters. */
  protected metadataRequestUrl(): URL {
    return this.withServiceParameters(new URL('$metadata', this.serviceUrl))
  }

  /** Add protocol-specific parameters to every service data request. */
  protected setServiceUrlParameters(parameters: Record<string, string> | undefined): void {
    if (!parameters)
      return
    for (const [name, value] of Object.entries(parameters))
      this.serviceParameters.set(name, value)
  }

  protected withServiceParameters(url: URL): URL {
    this.serviceParameters.forEach((value, name) => {
      if (!url.searchParams.has(name))
        url.searchParams.set(name, value)
    })
    return url
  }

  private async responsePayload(response: Response): Promise<unknown> {
    const requestPath = this.responsePaths.get(response) ?? ''
    if (response.status === 204 || response.status === 205) {
      this.completePendingRequest(response)
      this.updateResponseMessages(response, undefined, requestPath)
      return undefined
    }
    const text = await this.readResponseText(response)
    if (!text.trim()) {
      this.updateResponseMessages(response, undefined, requestPath)
      return undefined
    }
    try {
      const payload = JSON.parse(text) as unknown
      this.updateResponseMessages(response, payload, requestPath)
      return payload
    }
    catch {
      this.updateResponseMessages(response, text, requestPath)
      return text
    }
  }

  private updateResponseMessages(response: Response, payload: unknown, requestPath: string): void {
    const messages = parseODataResponseMessages(response, payload, this.version, requestPath)
    const requestPathWithoutQuery = requestPath.split(/[?#]/, 1)[0]
    this.messages.value = [
      ...this.messages.value.filter((message) => {
        if (message.persistent)
          return true
        if (message.requestPath === requestPath)
          return false

        // An OData V2 list read affects the whole requested entity set. Clear
        // transient technical request errors on a successful read even when
        // paging changed $skip/$top and therefore changed the full request URL.
        if (response.ok && this.version === '2.0' && message.technical && !message.target) {
          const messagePathWithoutQuery = message.requestPath.split(/[?#]/, 1)[0]
          return messagePathWithoutQuery !== requestPathWithoutQuery
        }

        return true
      }),
      ...messages,
    ]
  }

  private requestPath(url: URL): string {
    const path = url.pathname.startsWith(this.serviceUrl.pathname)
      ? url.pathname.slice(this.serviceUrl.pathname.length)
      : url.pathname.replace(/^\/+/, '')
    return `${path}${url.search}`
  }

  protected parseErrorPayload(text: string): unknown {
    if (!text.trim())
      return undefined
    try {
      return JSON.parse(text) as unknown
    }
    catch {
      return text
    }
  }

  protected buildListUrl(path: string, start: number, length: number, parameters: ODataListParameters, continuationLink?: string): URL {
    if (continuationLink)
      return this.buildContinuationUrl(continuationLink)

    const requestPath = this.canonicalizeRequestPath(path, parameters.bCanonicalRequest)
    const url = this.withServiceParameters(new URL(requestPath.replace(/^\/+/, ''), this.serviceUrl))
    url.searchParams.set('$skip', String(start))
    url.searchParams.set('$top', String(length))
    const select = parameters.$select ?? parameters.select
    const expand = parameters.$expand ?? parameters.expand
    const filter = parameters.$filter ?? parameters.filter
    const orderby = parameters.$orderby ?? parameters.orderby
    if (select)
      url.searchParams.set('$select', this.joinOption(select))
    if (expand)
      url.searchParams.set('$expand', this.joinOption(expand))
    if (filter)
      url.searchParams.set('$filter', filter)
    if (orderby)
      url.searchParams.set('$orderby', orderby)
    if (parameters.$search)
      url.searchParams.set('$search', parameters.$search)
    if (parameters.$count === true && this.version === '4.0')
      url.searchParams.set('$count', 'true')
    if (parameters.$apply) {
      if (this.version !== '4.0' || parameters.$$aggregation)
        throw new TypeError('A custom $apply is only supported by OData V4 list queries without an aggregation configuration.')
      url.searchParams.set('$apply', parameters.$apply)
    }
    if (parameters.$$aggregation) {
      if (this.version !== '4.0')
        throw new TypeError('OData V4 aggregation is only supported by OData V4 list bindings.')
      const aggregation = parameters.$$aggregation
      const groupDefinitions = aggregation.group ?? {}
      const level = Math.max(1, parameters.$$aggregationLevel ?? 1)
      const dimensions = aggregation.groupLevels?.length
        ? level > aggregation.groupLevels.length
          ? [...aggregation.groupLevels, ...Object.keys(groupDefinitions).sort()]
          : aggregation.groupLevels.slice(0, level)
        : Object.keys(groupDefinitions).sort()
      const groups = [...new Set(dimensions.flatMap(dimension => [dimension, ...(groupDefinitions[dimension]?.additionally ?? []).slice().sort()]))]
      const groupBy = groups.map((group) => {
        if (!isODataAggregationPath(group))
          throw new TypeError(`Unsupported OData V4 aggregation group path "${group}".`)
        return group
      })
      const usedUnits = new Set(groupBy)
      const levels = aggregation.groupLevels ?? []
      const isSubtotal = level < levels.length || (level === levels.length && Object.keys(groupDefinitions).some(path => !levels.includes(path)))
      const aggregate = Object.entries(aggregation.aggregate ?? {}).sort(([first], [second]) => first.localeCompare(second)).flatMap(([alias, details]) => {
        if (isSubtotal && details.subtotals === false)
          return []
        const property = details.name ?? alias
        const expression = details.with
          ? `${property} with ${details.with} as ${alias}`
          : details.name ? `${property} as ${alias}` : property
        const expressions = [expression]
        if (details.unit && !usedUnits.has(details.unit)) {
          usedUnits.add(details.unit)
          expressions.push(details.unit)
        }
        return expressions
      })
      if (groupBy.length || aggregate.length) {
        const aggregateClause = aggregate.length ? `aggregate(${aggregate.join(',')})` : ''
        const apply = groupBy.length
          ? `groupby((${groupBy.join(',')})${aggregateClause ? `,${aggregateClause}` : ''})`
          : aggregateClause
        if (parameters.$search)
          url.searchParams.delete('$search')
        const filter = parameters.$$aggregationFilterBefore ? url.searchParams.get('$filter') : null
        if (filter)
          url.searchParams.delete('$filter')
        url.searchParams.set('$apply', [parameters.$search ? `search(${parameters.$search})` : '', filter ? `filter(${filter})` : '', apply].filter(Boolean).join('/'))
      }
    }
    return url
  }

  /** Build a full collection URL without the paging window used for row reads. */
  getListDownloadUrl(path: string, parameters: ODataListParameters): string {
    if (this.version !== '4.0')
      throw new TypeError('Download URLs are only supported by OData V4 list bindings.')
    const url = this.buildListUrl(path, 0, 0, parameters)
    url.searchParams.delete('$skip')
    url.searchParams.delete('$top')
    return url.href
  }

  protected buildContinuationUrl(continuationLink: string): URL {
    const url = this.withServiceParameters(new URL(continuationLink, this.serviceUrl))
    if (url.origin !== this.serviceUrl.origin || !url.pathname.startsWith(this.serviceUrl.pathname))
      throw new TypeError('An OData continuation link must remain within the service origin and root path.')
    return url
  }

  protected requestHeaders(): Headers {
    const headers = new Headers(this.headers)
    if (!headers.has('Accept'))
      headers.set('Accept', 'application/json')
    return headers
  }

  /** @internal */
  protected performFetch(url: URL, init: RequestInit): Promise<Response> {
    const target = new URL(url)
    target.search = odataSearch(url)
    return this.fetcher(target, init)
  }

  /** @internal */
  protected async processResponse(url: URL, init: RequestInit, response: Response, _modelEvents: boolean): Promise<Response> {
    return response
  }

  /** @internal */
  protected fireRequestSent(url: URL, init: RequestInit): void {
    const method = (init.method ?? 'GET').toUpperCase()
    this.fireModelEvent('requestSent', {
      url: url.href,
      type: method,
      method,
      async: true,
      headers: Object.fromEntries(new Headers(init.headers).entries()),
    })
  }

  /** @internal */
  protected async sendRequest(url: URL, init: RequestInit, lifecycle: ODataRequestLifecycleOptions = {}): Promise<Response> {
    this.activeRequestCount++
    let pending = true
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const requestId = lifecycle.modelEvents ? this.createModelRequestId() : undefined
    const complete = (details: ODataRequestCompletionDetails = {}) => {
      if (!pending)
        return
      pending = false
      this.activeRequestCount--
      if (!lifecycle.modelEvents)
        return

      const actualResponse = details.response
      const success = details.success ?? actualResponse?.ok ?? false
      const error = details.error instanceof Error
        ? details.error
        : actualResponse && !success && details.responseText !== undefined
          ? this.createResponseError(actualResponse, this.parseErrorPayload(details.responseText))
          : undefined
      const wasAborted = Boolean(details.error && typeof details.error === 'object' && 'name' in details.error && details.error.name === 'AbortError')
      const urlValue = url.href
      const responseHeaders = actualResponse ? Object.fromEntries(actualResponse.headers.entries()) : undefined
      const statusCode = actualResponse?.status ?? 0
      const statusText = actualResponse?.statusText ?? (wasAborted ? 'abort' : undefined)
      const message = error?.message ?? (!success ? `OData request failed (${statusCode} ${statusText ?? ''}).`.trim() : undefined)
      const response = {
        ...(message ? { message } : {}),
        success,
        ...(responseHeaders ? { headers: responseHeaders } : {}),
        ...(actualResponse || error ? { statusCode } : {}),
        ...(statusText ? { statusText } : {}),
        ...(details.responseText !== undefined ? { responseText: details.responseText } : {}),
      }
      const eventParameters: ODataModelEventParameters = {
        ...(requestId ? { ID: requestId } : {}),
        url: urlValue,
        type: method,
        method,
        async: true,
        headers,
        success,
        response,
        ...(error ? { errorobject: error } : {}),
        ...(actualResponse
          ? {
              statusCode: String(actualResponse.status),
              statusText: actualResponse.statusText,
            }
          : {}),
        ...(details.responseText !== undefined ? { responseText: details.responseText } : {}),
      }
      this.fireModelEvent('requestCompleted', eventParameters)
      if (!success && !wasAborted) {
        this.fireModelEvent('requestFailed', {
          ...eventParameters,
          message: message ?? 'OData request failed.',
          statusCode: String(statusCode),
          ...(statusText ? { statusText } : {}),
        })
      }
    }

    try {
      if (lifecycle.modelEvents) {
        this.fireRequestSent(url, init)
      }
      let response = await this.performFetch(url, init)
      response = await this.processResponse(url, init, response, lifecycle.modelEvents === true)
      if (response.body)
        this.pendingRequestCompletions.set(response, (details = {}) => complete({ ...details, response }))
      else
        complete({ success: response.ok, responseText: '', response })
      return response
    }
    catch (error) {
      complete({ success: false, error })
      throw error
    }
  }

  protected async readResponseText(response: Response): Promise<string> {
    try {
      const responseText = await response.text()
      this.completePendingRequest(response, { success: response.ok, responseText })
      return responseText
    }
    catch (error) {
      this.completePendingRequest(response, { success: false, error })
      throw error
    }
  }

  private async readResponseJson(response: Response): Promise<unknown> {
    let responseText: string | undefined
    try {
      responseText = await response.text()
      // An error page that is not JSON (an ICF/ABAP HTML page) becomes the payload of the request error.
      const payload = response.ok ? JSON.parse(responseText) as unknown : this.parseErrorPayload(responseText)
      this.completePendingRequest(response, { success: response.ok, responseText })
      return payload
    }
    catch (error) {
      this.completePendingRequest(response, { success: false, error, ...(responseText !== undefined ? { responseText } : {}) })
      throw error
    }
  }

  private async cancelPendingResponse(response: Response): Promise<void> {
    try {
      await response.body?.cancel()
    }
    catch {
      // Cancellation is best-effort; request tracking still needs to settle.
    }
    finally {
      this.completePendingRequest(response, { success: false, error: new DOMException('The OData request response was cancelled.', 'AbortError') })
    }
  }

  private completePendingRequest(response: Response, details?: ODataRequestCompletionDetails): void {
    const complete = this.pendingRequestCompletions.get(response)
    if (!complete)
      return
    this.pendingRequestCompletions.delete(response)
    complete(details)
  }

  /** @internal */
  protected hasActiveRequests(): boolean {
    return this.activeRequestCount > 0
  }

  /** @internal */
  protected hasOpenRequests(): boolean {
    return this.hasActiveRequests() || this.hasPendingChanges()
  }

  protected getCurrentCsrfToken(): string | undefined {
    return this.csrfToken
  }

  protected joinOption(option: string | string[]): string {
    return Array.isArray(option) ? option.join(',') : option
  }

  protected abstract parseListResponse<T extends ODataEntity>(payload: unknown): { items: T[], count?: number, nextLink?: string }

  protected getErrorMessage(payload: unknown, status: number, statusText: string): string {
    const body = payload && typeof payload === 'object' ? payload as ODataEntity : undefined
    const error = body?.error as ODataEntity | undefined
    const message = error?.message
    const text = message && typeof message === 'object' ? (message as ODataEntity).value : message
    if (typeof text === 'string')
      return text
    // A plain-text or HTML error page (for example an ABAP runtime error) carries the only explanation.
    const page = typeof payload === 'string' ? payload.replace(/<(?:style|script)[\s\S]*?<\/(?:style|script)>|<[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : ''
    return `OData request failed (${status} ${statusText}).${page ? ` ${page}` : ''}`
  }

  private createResponseError(response: Response, payload: unknown): ODataRequestError {
    return new ODataRequestError(this.getErrorMessage(payload, response.status, response.statusText), {
      status: response.status,
      statusText: response.statusText,
      payload,
      requestPath: this.responsePaths.get(response) ?? '',
    })
  }
}

export interface ODataListResult<T extends ODataEntity> {
  readonly binding: ODataListBinding<T>
  readonly contexts: ComputedRef<ODataContext<T>[]>
  readonly rows: ComputedRef<T[]>
  readonly loading: Ref<boolean>
  readonly error: ShallowRef<Error | undefined>
  readonly totalCount: Ref<number | undefined>
  readonly hasMore: Ref<boolean>
  readonly ready: Promise<void>
  loadMore: () => Promise<void>
  refresh: () => Promise<void>
  changeParameters: (parameters: Partial<ODataListParameters>) => Promise<void>
  sort: (sorters?: ODataSorter[]) => Promise<void>
  filter: (filters?: ODataFilterInput | null, filterType?: ODataFilterType) => Promise<void>
  applyQuery: (sorters: ODataSorter[], filters?: ODataFilterInput | null, filterType?: ODataFilterType, boundFilters?: ODataFilterInput | null, aggregation?: ODataV4DataAggregation | null) => Promise<void>
}

export interface ODataContextResult<T extends ODataEntity> {
  readonly binding: ODataContextBinding<T>
  readonly context: ComputedRef<ODataContext<T> | undefined>
  readonly object: ComputedRef<T | undefined>
  readonly loading: Ref<boolean>
  readonly error: ShallowRef<Error | undefined>
  readonly ready: Promise<void>
  refresh: () => Promise<T | undefined>
}

/** Reactive message list, optionally filtered by a context or fixed/ref-backed target path. */
export function useODataMessages(
  model: ODataModel,
  target?: string | ODataContext | Readonly<Ref<string | ODataContext | undefined>>,
): ComputedRef<ODataMessage[]> {
  const targetPath = computed(() => {
    const value = isRef(target) ? target.value : target
    return value instanceof ODataContext ? value.getPath() : value
  })
  return computed(() => model.getMessages(targetPath.value))
}

/**
 * Vue Composition API equivalent of declarative list binding. The initial page is
 * loaded on creation and active requests are cancelled when the current effect scope ends.
 */
export function useODataList<T extends ODataEntity>(model: ODataModel, path: string, parameters: ODataListParameters = {}): ODataListResult<T> {
  const binding = model.bindList<T>(path, parameters)
  const contexts = computed(() => binding.contexts.value.filter((context): context is ODataContext<T> => Boolean(context)))
  const rows = computed(() => contexts.value.map(context => context.getObject<T>()))
  const loadMore = async () => {
    if (binding.loading.value || !binding.hasMore.value)
      return
    await binding.requestContexts(binding.getLoadedContextCount(), defaultODataListLength(model, binding.parameters))
  }
  const refresh = async () => {
    await binding.refresh()
  }
  const ready = loadMore()
    .then(() => undefined)
    .catch(() => undefined)

  if (getCurrentScope())
    onScopeDispose(() => binding.destroy())

  return {
    binding,
    contexts,
    rows,
    loading: binding.loading,
    error: binding.error,
    totalCount: binding.length,
    hasMore: binding.hasMore,
    ready,
    loadMore,
    refresh,
    changeParameters: async (nextParameters) => { await binding.changeParameters(nextParameters) },
    sort: async (sorters = []) => { await binding.sort(sorters) },
    filter: async (filters, filterType) => { await binding.filter(filters, filterType) },
    applyQuery: async (sorters, filters, filterType, boundFilters, aggregation) => { await binding.applyQuery(sorters, filters, filterType, boundFilters, aggregation) },
  }
}

/** Composition API context binding; the initial entity read starts immediately. */
export function useODataContext<T extends ODataEntity>(model: ODataModel, path: string | Readonly<Ref<string>>, parameters: ODataContextParameters = {}, parentContext?: ODataParentContext): ODataContextResult<T> {
  const pathValue = isRef(path) ? path.value : path
  const binding = model.bindContext<T>(pathValue, parameters, parentContext)
  const stopPathWatch = isRef(path)
    ? watch(path, (nextPath, _, onCleanup) => {
        let current = true
        onCleanup(() => current = false)
        void binding.setPath(nextPath).catch((cause) => {
          if (current && !binding.error.value)
            binding.error.value = cause instanceof Error ? cause : new Error(String(cause))
        })
      }, { flush: 'sync' })
    : undefined
  const context = computed(() => binding.context.value)
  const object = computed(() => context.value?.getObject<T>())
  const refresh = () => binding.refresh()

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopPathWatch?.()
      binding.destroy()
    })
  }

  return {
    binding,
    context,
    object,
    loading: binding.loading,
    error: binding.error,
    ready: binding.ready,
    refresh,
  }
}

/** Vue scope-bound property binding over an already-loaded entity context. */
export function useODataProperty<TValue = unknown, TContext extends ODataContext = ODataContext>(model: ODataModel, context: TContext | Ref<TContext>, path: string, options: ODataPropertyBindingParameters = {}): ODataPropertyBinding<TValue> {
  const currentContext = isRef(context) ? context.value as TContext : context as TContext
  const binding = model.bindProperty<TValue>(path, currentContext, options)
  const stopContextWatch = isRef(context)
    ? watch(context as Ref<TContext>, nextContext => binding.setContext(nextContext), { flush: 'sync' })
    : undefined
  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopContextWatch?.()
      binding.destroy()
    })
  }
  return binding
}
