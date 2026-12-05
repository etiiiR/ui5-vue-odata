import type { ODataControlDescriptor } from './controlMetadata'
import type { ODataContext, ODataEntity, ODataFilterDescriptor, ODataModel } from './model'
import { serializeODataFilterInput } from './model'

const propertyPath = /^[a-z_]\w*(?:\/[a-z_]\w*)*$/i

export interface ODataControlValueHelpOption {
  key: string
  value: unknown
  label: string
  description?: string
  cells?: Readonly<Record<string, string>>
}

export type ODataValueHelpLocalValue = Pick<ODataFilterDescriptor, 'value1' | 'edmType'>

export interface ODataControlValueHelpOptions {
  query?: string
  context?: ODataContext
  signal?: AbortSignal
  limit?: number
  getLocalValue?: (path: string) => ODataValueHelpLocalValue | undefined
  /** Fetch all annotated display-only properties for a tabular lookup. */
  includeDisplayColumns?: boolean
  /** The sort order of the value list rows ($orderby, e.g. "Code" or "Name desc"). */
  orderby?: string
}

export interface ODataControlValueHelpPage {
  options: readonly ODataControlValueHelpOption[]
  next?: () => Promise<ODataControlValueHelpPage>
}

function readPath(source: unknown, path: string): unknown {
  return path.split('/').reduce<unknown>((value, part) => {
    return value && typeof value === 'object' && Object.hasOwn(value, part) ? (value as ODataEntity)[part] : undefined
  }, source)
}

function property(value: unknown): string | undefined {
  return typeof value === 'string' && propertyPath.test(value) ? value : undefined
}

function isRecord(value: unknown): value is ODataEntity {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function resolveODataControlValueHelp(field: ODataControlDescriptor) {
  const annotation = field.valueList
  const collection = property(annotation?.CollectionPath)
  const parameters = Array.isArray(annotation?.Parameters) ? annotation.Parameters.filter(isRecord) : []
  const binding = parameters.find(parameter => parameter.LocalDataProperty === field.path && /ValueListParameter(?:In)?Out$/.test(String(parameter.$Type ?? parameter.RecordType)))
    ?? parameters.find(parameter => parameter.LocalDataProperty === field.path)
  const key = property(binding?.ValueListProperty)
  if (!collection || !key)
    return undefined

  const display = parameters.flatMap((parameter) => {
    const path = property(parameter.ValueListProperty)
    return path && String(parameter.$Type ?? parameter.RecordType).endsWith('ValueListParameterDisplayOnly') ? [path] : []
  })
  const label = display[0] ?? key
  const columns = [...new Set([key, ...display])]
  const labelText = typeof annotation?.Label === 'string' ? annotation.Label : field.label
  return { collection, key, label, labelText, columns, parameters }
}

function valueHelpRequest(model: ODataModel, field: ODataControlDescriptor, options: ODataControlValueHelpOptions) {
  const config = resolveODataControlValueHelp(field)
  if (!config)
    return undefined
  const search = options.query?.trim()
  const filter: ODataFilterDescriptor[] = []
  for (const parameter of config.parameters) {
    const type = String(parameter.$Type ?? parameter.RecordType)
    const local = property(parameter.LocalDataProperty)
    const path = property(parameter.ValueListProperty)
    if (!local || !path || (!type.endsWith('ValueListParameterIn') && !(local !== field.path && type.endsWith('ValueListParameterInOut'))))
      continue
    const input = options.getLocalValue?.(local)
    const value = input ? input.value1 : options.context?.getProperty(local)
    if (value !== undefined && value !== null && value !== '')
      filter.push({ path, operator: 'EQ', value1: value, edmType: input?.edmType })
  }
  if (search && (config.label !== config.key || !field.edmType || field.edmType === 'Edm.String'))
    filter.push({ path: config.label, operator: 'Contains', value1: search })
  else if (search)
    filter.push({ path: config.key, operator: 'EQ', value1: search, edmType: field.edmType })

  const query = {
    $filter: serializeODataFilterInput(filter, model.version),
    $select: (options.includeDisplayColumns ? config.columns : [...new Set([config.key, config.label])]).join(','),
    ...(options.orderby ? { $orderby: options.orderby } : {}),
  }
  return { config, query }
}

function valueHelpOptions(rows: ODataEntity[], config: { key: string, label: string }, columns?: readonly string[]) {
  const keys = new Set<string>()
  return rows.flatMap((row) => {
    const value = readPath(row, config.key)
    if (value == null)
      return []
    const key = String(value)
    if (keys.has(key))
      return []
    keys.add(key)
    const label = readPath(row, config.label) ?? value
    return [{
      key,
      value,
      label: String(label),
      description: config.label === config.key ? undefined : key,
      ...(columns ? { cells: Object.fromEntries(columns.map(path => [path, String(readPath(row, path) ?? '')])) } : {}),
    }]
  })
}

export async function requestODataControlValueHelp(model: ODataModel, field: ODataControlDescriptor, options: ODataControlValueHelpOptions = {}): Promise<ODataControlValueHelpOption[]> {
  const lookup = valueHelpRequest(model, field, options)
  if (!lookup)
    return []
  const { config, query } = lookup
  const result = await model.read<{ value?: ODataEntity[], results?: ODataEntity[], d?: { results?: ODataEntity[] } }>(`/${config.collection}`, { ...query, $top: options.limit ?? 50 }, { signal: options.signal })
  return valueHelpOptions(result.value ?? result.results ?? result.d?.results ?? [], config, options.includeDisplayColumns ? config.columns : undefined)
}

/** Return a page and a cursor tied to the current search, context and abort signal. */
export async function requestODataControlValueHelpPage(model: ODataModel, field: ODataControlDescriptor, options: ODataControlValueHelpOptions = {}): Promise<ODataControlValueHelpPage> {
  const lookup = valueHelpRequest(model, field, options)
  if (!lookup)
    return { options: [] }
  const { config, query } = lookup
  const limit = options.limit ?? 50
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new TypeError('The value help page size must be a positive integer.')
  const signal = options.signal ?? new AbortController().signal
  const collectionUrl = new URL(config.collection, model.serviceUrl)
  async function load(start: number, continuation?: string, visited = new Set<string>()): Promise<ODataControlValueHelpPage> {
    const page = await model.readList<ODataEntity>(`/${config.collection}`, start, limit, { ...query, $orderby: config.key }, signal, continuation)
    const end = start + page.items.length
    let next: ODataControlValueHelpPage['next']
    if (page.nextLink) {
      const link = new URL(page.nextLink, collectionUrl).href
      if (visited.has(link))
        throw new TypeError('The OData value help returned a repeated continuation link.')
      next = () => load(end, link, new Set([...visited, link]))
    }
    else if (!continuation && page.items.length && (page.count !== undefined ? end < page.count : page.items.length === limit)) {
      next = () => load(end)
    }
    return { options: valueHelpOptions(page.items, config, options.includeDisplayColumns ? config.columns : undefined), next }
  }
  return load(0)
}
