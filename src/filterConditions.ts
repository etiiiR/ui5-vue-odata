import type { ODataControlDescriptor } from './controlMetadata'
import type { ODataFilterDescriptor } from './model'
import { resolveUi5Messages } from '@ui5-vue/core/ui5Messages'
import { ODataFilterLiteralError, serializeODataFilterInput } from './model'
import { ui5FilterConditionsLocaleMessages, ui5FilterConditionsMessages } from './ui5FilterConditionsMessages'
import { getUi5FilterLiteralMessage } from './ui5FilterLiteralMessages'

export type ODataFilterConditionOperator = 'EQ' | 'BT' | 'GE' | 'GT' | 'LE' | 'LT' | 'Contains' | 'StartsWith' | 'EndsWith' | 'Empty'
export type ODataFilterExpression = 'SingleValue' | 'MultiValue' | 'SingleRange' | 'MultiRange' | 'SearchExpression' | 'MultiRangeOrSearchExpression'

export interface ODataFilterCondition {
  operator: ODataFilterConditionOperator
  value: string
  endValue?: string
  exclude?: boolean
  label?: string
  /** A value list item (a value help table row or a suggestion), not a condition: the SmartFilterBar filter data "items". */
  item?: boolean
}

export type ODataFilterConditions = Record<string, ODataFilterCondition[]>

const ranges: ODataFilterConditionOperator[] = ['BT', 'GE', 'GT', 'LE', 'LT']
const search: ODataFilterConditionOperator[] = ['Contains', 'StartsWith', 'EndsWith']
const negations: Record<ODataFilterConditionOperator, string> = {
  EQ: 'NE',
  BT: 'NB',
  GE: 'LT',
  GT: 'LE',
  LE: 'GT',
  LT: 'GE',
  Contains: 'NotContains',
  StartsWith: 'NotStartsWith',
  EndsWith: 'NotEndsWith',
  Empty: 'NotEmpty',
}

function isTextField(field: ODataControlDescriptor): boolean {
  return !field.edmType || field.edmType === 'Edm.String'
}

export function filterConditionOptions(field: ODataControlDescriptor): { operators: ODataFilterConditionOperator[], multiple: boolean, exclude: boolean } {
  const restriction = field.filterExpression
  const text = isTextField(field)
  const comparable = !['Edm.Boolean', 'Edm.Guid', 'Edm.Binary', 'Edm.Stream'].includes(field.edmType ?? '')
  const valuesOnly = restriction === 'SingleValue' || restriction === 'MultiValue'
  const searchOnly = restriction === 'SearchExpression' && text
  const allowSearch = text && (!restriction || searchOnly || restriction === 'MultiRangeOrSearchExpression')
  return {
    operators: [
      ...(!searchOnly ? ['EQ' as const] : []),
      ...(comparable && !valuesOnly && !searchOnly ? ranges : []),
      ...(allowSearch ? search : []),
      // sap.ui.mdc Empty: only where the property can hold no value (Nullable is not false).
      ...(field.facets?.nullable !== false && !valuesOnly && !searchOnly ? ['Empty' as const] : []),
    ],
    multiple: field.edmType !== 'Edm.Boolean' && restriction !== 'SingleValue' && restriction !== 'SingleRange',
    exclude: !valuesOnly,
  }
}

/** The token text of a condition in the filter field and the value help token panel ("=3", "3 … 7", "*abc*", "!=3", "<empty>"). */
export function formatFilterConditionToken({ operator, value, endValue, exclude, label }: ODataFilterCondition): string {
  if (operator === 'Empty')
    return `${exclude ? '!' : ''}<empty>`
  const prefix: Record<Exclude<ODataFilterConditionOperator, 'Empty'>, string> = { EQ: '=', GE: '≥', GT: '>', LE: '≤', LT: '<', Contains: '*', StartsWith: '', EndsWith: '*', BT: '' }
  const suffix = operator === 'BT' ? ` … ${endValue}` : operator === 'Contains' || operator === 'StartsWith' ? '*' : ''
  return operator === 'EQ' && !exclude && label ? label : `${exclude ? '!' : ''}${prefix[operator]}${value}${suffix}`
}

export function simpleFilterCondition(field: ODataControlDescriptor, value: string): ODataFilterCondition {
  const { operators } = filterConditionOptions(field)
  return { operator: operators.includes('Contains') ? 'Contains' : 'EQ', value }
}

export function getFilterFieldConditions(
  field: ODataControlDescriptor,
  values: Readonly<Record<string, string>>,
  conditions: Readonly<ODataFilterConditions>,
): readonly ODataFilterCondition[] {
  const structured = Object.hasOwn(conditions, field.path) ? conditions[field.path] : undefined
  if (structured?.length)
    return structured
  const value = Object.hasOwn(values, field.path) ? values[field.path]?.trim() : undefined
  return value ? [simpleFilterCondition(field, value)] : []
}

export function copyFilterConditions(value: Readonly<ODataFilterConditions>): ODataFilterConditions {
  return Object.fromEntries(Object.entries(value).filter(([, conditions]) => conditions.length)
    .map(([path, conditions]) => [path, conditions.map(condition => ({
      operator: condition.operator,
      value: condition.value.trim(),
      ...(condition.operator === 'BT' ? { endValue: condition.endValue?.trim() ?? '' } : {}),
      ...(condition.exclude ? { exclude: true } : {}),
      ...(condition.label ? { label: condition.label } : {}),
      ...(condition.item ? { item: true } : {}),
    }))]))
}

function conditionDescriptor(field: ODataControlDescriptor, condition: ODataFilterCondition): ODataFilterDescriptor {
  if (condition.operator === 'Empty')
    return { path: field.path, operator: condition.exclude ? 'NE' : 'EQ', value1: null, edmType: field.edmType }
  return {
    path: field.path,
    operator: condition.exclude ? negations[condition.operator] : condition.operator,
    value1: condition.value.trim(),
    value2: condition.endValue?.trim(),
    edmType: field.edmType,
  }
}

export function validateFilterConditions(field: ODataControlDescriptor, conditions: readonly ODataFilterCondition[], language?: string): string | undefined {
  const messages = resolveUi5Messages(ui5FilterConditionsMessages, language, ui5FilterConditionsLocaleMessages)
  const options = filterConditionOptions(field)
  if (!options.multiple && conditions.length > 1)
    return messages.errorOnlyOne
  for (const condition of conditions) {
    if (!options.operators.includes(condition.operator) || (condition.exclude && !options.exclude))
      return messages.errorUnavailable
    if (condition.operator !== 'Empty' && (!condition.value.trim() || (condition.operator === 'BT' && !condition.endValue?.trim())))
      return messages.errorEnterValue
    try {
      serializeODataFilterInput(conditionDescriptor(field, condition), '4.0')
    }
    catch (error) {
      if (error instanceof ODataFilterLiteralError)
        return getUi5FilterLiteralMessage(error, language)
      return error instanceof Error ? error.message : messages.errorInvalidValue
    }
  }
}

export function buildFilterConditions(field: ODataControlDescriptor, conditions: readonly ODataFilterCondition[]): ODataFilterDescriptor[] {
  const includes = conditions.filter(condition => !condition.exclude).map(condition => conditionDescriptor(field, condition))
  const excludes = conditions.filter(condition => condition.exclude).map(condition => conditionDescriptor(field, condition))
  // An explicit AND group prevents the list serializer from OR-ing exclusions for the same path.
  if (!excludes.length)
    return includes
  return [{ and: true, filters: [...(includes.length ? [{ filters: includes, and: false }] : []), ...excludes] }]
}

export type ParsedFilterConditionText = { condition: ODataFilterCondition, error?: never } | { condition?: never, error: string }

const numericEdmType = /^Edm\.(?:Byte|SByte|Int16|Int32|Int64|Decimal|Single|Double)$/
/** Both the token style ("≥3", "1 … 5") and the value help range text style (">=3", "1...5"). */
const prefixOperators: ReadonlyArray<readonly [string, ODataFilterConditionOperator]> = [
  ['>=', 'GE'],
  ['≥', 'GE'],
  ['<=', 'LE'],
  ['≤', 'LE'],
  ['=', 'EQ'],
  ['>', 'GT'],
  ['<', 'LT'],
]

/** The "a...b" / "a … b" parts at the first range separator. */
function splitRangeText(text: string): [string, string] | undefined {
  const separators = ['...', '…'].map(separator => [text.indexOf(separator), separator.length] as const).filter(([index]) => index >= 0)
  const [index, length] = separators.sort(([left], [right]) => left - right)[0] ?? []
  return index === undefined || length === undefined ? undefined : [text.slice(0, index), text.slice(index + length)]
}

function convertFilterValue(field: ODataControlDescriptor, value: string): string {
  const trimmed = value.trim()
  if (field.edmType === 'Edm.Boolean')
    return trimmed.toLowerCase()
  if (numericEdmType.test(field.edmType ?? ''))
    return trimmed.replace(/^\+/, '')
  return trimmed
}

function conditionFromText(field: ODataControlDescriptor, text: string): ODataFilterCondition {
  if (/^<empty>$/i.test(text))
    return { operator: 'Empty', value: '' }
  const prefix = prefixOperators.find(([symbol]) => text.startsWith(symbol))
  if (prefix)
    return { operator: prefix[1], value: text.slice(prefix[0].length) }
  const range = splitRangeText(text)
  if (range)
    return { operator: 'BT', value: range[0], endValue: range[1] }
  if (isTextField(field) && text.includes('*')) {
    if (text.length > 1 && text.startsWith('*') && text.endsWith('*'))
      return { operator: 'Contains', value: text.slice(1, -1) }
    if (text.endsWith('*'))
      return { operator: 'StartsWith', value: text.slice(0, -1) }
    if (text.startsWith('*'))
      return { operator: 'EndsWith', value: text.slice(1) }
  }
  return simpleFilterCondition(field, text)
}

/**
 * The condition of a text typed into a filter field, the reverse of {@link formatFilterConditionToken}: "=v", "!=v",
 * ">v", ">=v" / "≥v", "<v", "<=v" / "≤v", "a...b" / "a … b", "*v*", "v*", "*v" (string fields), "<empty>", each
 * negated by a leading "!". Plain text is the {@link simpleFilterCondition}. The values are validated for the field.
 */
export function parseFilterConditionText(field: ODataControlDescriptor, text: string, language?: string): ParsedFilterConditionText {
  let body = text.trim()
  const exclude = body.startsWith('!')
  if (exclude)
    body = body.slice(1).trimStart()
  const parsed = conditionFromText(field, body)
  const condition: ODataFilterCondition = {
    operator: parsed.operator,
    value: parsed.operator === 'Empty' ? '' : convertFilterValue(field, parsed.value),
    ...(parsed.operator === 'BT' ? { endValue: convertFilterValue(field, parsed.endValue ?? '') } : {}),
    ...(exclude ? { exclude: true } : {}),
  }
  const error = validateFilterConditions(field, [condition], language)
  return error === undefined ? { condition } : { error }
}

type FilterValueKind = 'number' | 'date' | 'dateTime' | 'time' | 'boolean' | 'string'
type FilterComparable = number | string

const dayMs = 86_400_000

function filterValueKind(edmType: string | undefined): FilterValueKind {
  if (numericEdmType.test(edmType ?? ''))
    return 'number'
  if (edmType === 'Edm.Date')
    return 'date'
  if (edmType === 'Edm.DateTimeOffset' || edmType === 'Edm.DateTime')
    return 'dateTime'
  if (edmType === 'Edm.TimeOfDay' || edmType === 'Edm.Time')
    return 'time'
  return edmType === 'Edm.Boolean' ? 'boolean' : 'string'
}

function finite(value: number): number | undefined {
  return Number.isFinite(value) ? value : undefined
}

function timestamp(value: unknown): number | undefined {
  if (value instanceof Date)
    return finite(value.getTime())
  if (typeof value === 'number')
    return finite(value)
  return typeof value === 'string' && value.trim() ? finite(Date.parse(value.trim())) : undefined
}

/** Milliseconds since midnight of "HH:mm[:ss[.fff]]", an ISO duration ("PT10H30M", V2 Edm.Time), `{ ms }` (the V2 model) or a Date (UTC). */
function timeOfDay(value: unknown): number | undefined {
  if (value instanceof Date)
    return Number.isFinite(value.getTime()) ? ((value.getTime() % dayMs) + dayMs) % dayMs : undefined
  if (typeof value === 'number')
    return finite(value)
  if (typeof value === 'object' && value !== null && 'ms' in value && typeof value.ms === 'number')
    return finite(value.ms)
  if (typeof value !== 'string')
    return undefined
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,12}))?)?$/.exec(value.trim())
  if (clock)
    return Number(clock[1]) * 3_600_000 + Number(clock[2]) * 60_000 + Number(clock[3] ?? 0) * 1000 + Number((clock[4] ?? '').padEnd(3, '0').slice(0, 3))
  const duration = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(value.trim())
  return duration && value.trim().length > 2
    ? Number(duration[1] ?? 0) * 3_600_000 + Number(duration[2] ?? 0) * 60_000 + Math.round(Number(duration[3] ?? 0) * 1000)
    : undefined
}

function filterText(value: unknown): string | undefined {
  if (typeof value === 'string')
    return value.toLowerCase()
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean')
    return String(value).toLowerCase()
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().toLowerCase() : undefined
}

function filterComparable(value: unknown, kind: FilterValueKind): FilterComparable | undefined {
  switch (kind) {
    case 'number':
      if (typeof value === 'number' || typeof value === 'bigint')
        return finite(Number(value))
      return typeof value === 'string' && value.trim() ? finite(Number(value.trim())) : undefined
    case 'date': {
      const time = timestamp(value)
      return time === undefined ? undefined : Math.floor(time / dayMs)
    }
    case 'dateTime':
      return timestamp(value)
    case 'time':
      return timeOfDay(value)
    case 'boolean':
      if (typeof value === 'boolean')
        return Number(value)
      if (typeof value === 'number')
        return value === 0 || value === 1 ? value : undefined
      return typeof value === 'string' && /^(?:true|false)$/i.test(value.trim()) ? Number(value.trim().toLowerCase() === 'true') : undefined
    case 'string':
      return filterText(value)
  }
}

function compareFilterValues(left: FilterComparable, right: FilterComparable): number {
  if (typeof left === 'number' && typeof right === 'number')
    return left - right
  const a = String(left)
  const b = String(right)
  return a < b ? -1 : a > b ? 1 : 0
}

function isEmptyFilterValue(value: unknown): boolean {
  return value === null || value === undefined || value === ''
}

/** Whether a value meets a condition, ignoring its exclude flag. */
function matchesFilterCondition(value: unknown, condition: ODataFilterCondition, kind: FilterValueKind): boolean {
  if (condition.operator === 'Empty')
    return isEmptyFilterValue(value)
  if (isEmptyFilterValue(value))
    return false
  if (condition.operator === 'Contains' || condition.operator === 'StartsWith' || condition.operator === 'EndsWith') {
    const text = filterText(value)
    const needle = condition.value.trim().toLowerCase()
    if (text === undefined)
      return false
    return condition.operator === 'Contains' ? text.includes(needle) : condition.operator === 'StartsWith' ? text.startsWith(needle) : text.endsWith(needle)
  }
  const actual = filterComparable(value, kind)
  const first = filterComparable(condition.value.trim(), kind)
  if (actual === undefined || first === undefined)
    return false
  const order = compareFilterValues(actual, first)
  switch (condition.operator) {
    case 'EQ': return order === 0
    case 'GT': return order > 0
    case 'GE': return order >= 0
    case 'LT': return order < 0
    case 'LE': return order <= 0
    case 'BT': {
      const last = filterComparable(condition.endValue?.trim() ?? '', kind)
      return last !== undefined && order >= 0 && compareFilterValues(actual, last) <= 0
    }
  }
}

function filterRowValue(row: Readonly<Record<string, unknown>>, path: string): unknown {
  if (Object.hasOwn(row, path) || !path.includes('/'))
    return row[path]
  return path.split('/').reduce<unknown>((value, segment) => typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[segment] : undefined, row)
}

/**
 * Client-side counterpart of {@link buildFilterConditions}: per path the included conditions are OR'd and the excluded
 * ones AND'd, and all paths are AND'd. Values compare by the field's Edm type (numbers, dates, date-times, times of day,
 * booleans; strings case-insensitively); Empty matches null, undefined and ''.
 */
export function matchesFilterConditions(row: Readonly<Record<string, unknown>>, fields: readonly ODataControlDescriptor[], conditions: Readonly<ODataFilterConditions>): boolean {
  return Object.entries(conditions).every(([path, list]) => {
    if (!list.length)
      return true
    const kind = filterValueKind(fields.find(field => field.path === path)?.edmType)
    const value = filterRowValue(row, path)
    const includes = list.filter(condition => !condition.exclude)
    return (!includes.length || includes.some(condition => matchesFilterCondition(value, condition, kind)))
      && list.every(condition => !condition.exclude || !matchesFilterCondition(value, condition, kind))
  })
}
