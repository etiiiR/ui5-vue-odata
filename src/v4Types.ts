import type { JsonDateFormatOptions, JsonDateTimeFormatOptions } from '@ui5-vue/core/models/jsonDateTypes'
import type { JsonNumberFormatOptions } from '@ui5-vue/core/models/jsonNumberTypes'
import type { ODataPropertyType } from './model'
import { createJsonDateTimeType, createJsonDateType } from '@ui5-vue/core/models/jsonDateTypes'
import { JsonSimpleTypeError } from '@ui5-vue/core/models/jsonSimpleTypes'

export type ODataV4TypeFormatOptions = JsonNumberFormatOptions & JsonDateFormatOptions & JsonDateTimeFormatOptions & {
  parseKeepsEmptyString?: boolean
  parseEmptyValueToZero?: boolean
  showScale?: boolean
  [option: string]: unknown
}

export interface ODataV4TypeConstraints {
  nullable?: boolean | 'true' | 'false'
  maxLength?: number | string
  isDigitSequence?: boolean | 'true' | 'false'
  precision?: number | string
  scale?: number | string
  minimum?: number | string
  minimumExclusive?: boolean | 'true' | 'false'
  maximum?: number | string
  maximumExclusive?: boolean | 'true' | 'false'
  V4?: boolean
}

export interface ODataV4PropertyType extends ODataPropertyType {
  getName: () => string
  getFormatOptions: () => ODataV4TypeFormatOptions | undefined
  getConstraints: () => ODataV4TypeConstraints
}

/** The OData V4 primitive type names handled by ODataV4EdmType (without the `Edm.` prefix). */
export type ODataV4EdmTypeName = 'Boolean' | 'Byte' | 'Date' | 'DateTimeOffset' | 'Decimal' | 'Double' | 'Guid' | 'Int16' | 'Int32' | 'Int64' | 'SByte' | 'Single' | 'Stream' | 'String' | 'TimeOfDay'
type EdmType = ODataV4EdmTypeName

const EDM_TYPE_NAMES = new Set<EdmType>([
  'Boolean',
  'Byte',
  'Date',
  'DateTimeOffset',
  'Decimal',
  'Double',
  'Guid',
  'Int16',
  'Int32',
  'Int64',
  'SByte',
  'Single',
  'Stream',
  'String',
  'TimeOfDay',
])

const integerRanges: Partial<Record<EdmType, [bigint, bigint]>> = {
  Byte: [0n, 255n],
  SByte: [-128n, 127n],
  Int16: [-32768n, 32767n],
  Int32: [-2147483648n, 2147483647n],
  Int64: [-9223372036854775808n, 9223372036854775807n],
}

function simpleTypeError(name: 'FormatException' | 'ParseException' | 'ValidateException', message: string): JsonSimpleTypeError {
  return new JsonSimpleTypeError(name, message)
}

function numberSymbols(locale?: string) {
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  const group = new Intl.NumberFormat(locale).formatToParts(12345).find(part => part.type === 'group')?.value ?? ','
  const minus = new Intl.NumberFormat(locale).formatToParts(-1).find(part => part.type === 'minusSign')?.value ?? '-'
  const digits = new Map<string, string>()
  const digitFormatter = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 0 })
  for (let index = 0; index < 10; index++) {
    const digit = digitFormatter.formatToParts(index).find(part => part.type === 'integer')?.value
    if (digit)
      digits.set(digit, String(index))
  }
  return { decimal, group, minus, digits }
}

function parseLocalizedNumber(value: unknown, options?: ODataV4TypeFormatOptions): string | undefined {
  const source = String(value ?? '').trim()
  if (!source)
    return undefined
  const locale = typeof options?.locale === 'string' ? options.locale : undefined
  const symbols = numberSymbols(locale)
  const decimal = typeof options?.decimalSeparator === 'string' ? options.decimalSeparator : symbols.decimal
  const group = typeof options?.groupingSeparator === 'string' ? options.groupingSeparator : symbols.group
  let normalized = source.replace(/[\u061C\u200E\u200F\u202A-\u202E]/g, '')
  for (const [localized, ascii] of symbols.digits)
    normalized = normalized.replaceAll(localized, ascii)
  if (symbols.minus !== '-')
    normalized = normalized.replaceAll(symbols.minus, '-')
  if (group)
    normalized = normalized.replaceAll(group, '')
  if (decimal !== '.')
    normalized = normalized.replaceAll(decimal, '.')
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized))
    return undefined
  if (group && group !== decimal && !/^\s+$/u.test(group) && !source.includes(decimal)) {
    const integerValue = source.split(decimal)[0] ?? source
    const groups = integerValue.split(group)
    if (groups.length === 2) {
      const groupedIntegerParts = new Intl.NumberFormat(locale, { useGrouping: true, maximumFractionDigits: 0 })
        .formatToParts(123456789012345)
        .filter(part => part.type === 'integer')
      const groupingBaseSize = groupedIntegerParts.at(-1)?.value.length ?? 3
      if (groups[1]!.length !== groupingBaseSize)
        return undefined
    }
  }
  return normalized
}

function parseCanonicalNumber(value: unknown): string | undefined {
  const source = String(value ?? '').trim()
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(source) ? source : undefined
}

function trimDecimalZeroes(value: string): string {
  return value.includes('.') ? value.replace(/(?:(\.\d*?[1-9])0+|\.0+)$/, '$1') : value
}

function decimalScaleValue(scale: number | string | undefined, scaleKind?: 'variable' | 'floating'): number | 'variable' | 'floating' {
  if (scale === Number.POSITIVE_INFINITY)
    return scaleKind ?? Number.POSITIVE_INFINITY
  if (scale === undefined)
    return 0
  if (scale === 'variable' || scale === 'floating')
    return scale
  const numericScale = Number(scale)
  return Number.isInteger(numericScale) && numericScale >= 0 ? numericScale : 0
}

function compareDecimal(left: string, right: string): number {
  const parse = (value: string) => {
    const negative = value.startsWith('-')
    const unsigned = value.replace(/^[+-]/, '')
    const [integer = '0', fraction = ''] = unsigned.split('.')
    return { negative, integer: integer.replace(/^0+/, '') || '0', fraction }
  }
  const a = parse(left)
  const b = parse(right)
  if (a.negative !== b.negative)
    return a.negative ? -1 : 1
  let order = a.integer.length - b.integer.length
  if (!order)
    order = a.integer.localeCompare(b.integer)
  const scale = Math.max(a.fraction.length, b.fraction.length)
  if (!order)
    order = a.fraction.padEnd(scale, '0').localeCompare(b.fraction.padEnd(scale, '0'))
  return a.negative ? -Math.sign(order) : Math.sign(order)
}

function isoDate(value: unknown): Date | undefined {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return undefined
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year!, month! - 1, day!)
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
    ? date
    : undefined
}

function dateModelValue(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

function localDateValue(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setHours(0, 0, 0, 0)
  date.setFullYear(year, month, day)
  return date
}

function dateTimeModelValue(value: unknown): Date | undefined {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,12})?)?(?:Z|[-+](?:0\d|1[0-3]):[0-5]\d|[-+]14:00)$/i.test(value))
    return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function normalizedDecimalConstraints(constraints?: ODataV4TypeConstraints): ODataV4TypeConstraints | undefined {
  if (!constraints)
    return undefined

  const normalized: ODataV4TypeConstraints = {}
  const precisionValue = typeof constraints.precision === 'string' ? Number.parseInt(constraints.precision, 10) : constraints.precision
  const precision = precisionValue === undefined || typeof precisionValue !== 'number' || Number.isNaN(precisionValue) || precisionValue < 1
    ? Number.POSITIVE_INFINITY
    : precisionValue
  const scaleValue = constraints.scale === 'variable' || constraints.scale === 'floating'
    ? Number.POSITIVE_INFINITY
    : typeof constraints.scale === 'string' ? Number.parseInt(constraints.scale, 10) : constraints.scale
  let scale = scaleValue === undefined || typeof scaleValue !== 'number' || Number.isNaN(scaleValue) || scaleValue < 0
    ? 0
    : scaleValue

  if (scale !== Number.POSITIVE_INFINITY && precision < scale)
    scale = Number.POSITIVE_INFINITY
  if (precision !== Number.POSITIVE_INFINITY)
    normalized.precision = precision
  if (scale !== 0)
    normalized.scale = scale
  if (constraints.nullable === false || constraints.nullable === 'false')
    normalized.nullable = false

  const decimalPattern = /^[-+]?\d+(?:\.\d+)?$/
  const validDecimal = (value: unknown): value is string => typeof value === 'string' && decimalPattern.test(value)
  if (validDecimal(constraints.minimum))
    normalized.minimum = constraints.minimum
  if (constraints.minimumExclusive === true || constraints.minimumExclusive === 'true')
    normalized.minimumExclusive = true
  if (validDecimal(constraints.maximum))
    normalized.maximum = constraints.maximum
  if (constraints.maximumExclusive === true || constraints.maximumExclusive === 'true')
    normalized.maximumExclusive = true

  return Object.keys(normalized).length ? normalized : undefined
}

function dateTimeOffsetModelValue(date: Date, precision: number): string {
  const iso = date.toISOString()
  const base = iso.slice(0, 19)
  if (precision <= 0)
    return `${base}Z`
  const milliseconds = iso.slice(20, 23)
  const fraction = precision <= 3 ? milliseconds.slice(0, precision) : milliseconds.padEnd(precision, '0')
  return `${base}.${fraction}Z`
}

function normalizedTypeConstraints(edmType: EdmType | 'Raw', constraints?: ODataV4TypeConstraints): ODataV4TypeConstraints | undefined {
  if (edmType === 'Raw')
    return undefined

  if (edmType === 'Decimal') {
    return normalizedDecimalConstraints(constraints)
  }

  if (edmType === 'Guid' || edmType === 'Boolean' || edmType === 'Byte' || edmType === 'Date'
    || edmType === 'Double' || edmType === 'Int16' || edmType === 'Int32' || edmType === 'Int64'
    || edmType === 'SByte' || edmType === 'Single') {
    return constraints?.nullable === false || constraints?.nullable === 'false' ? { nullable: false } : undefined
  }

  if (edmType === 'Stream')
    return constraints?.nullable === false ? { nullable: false } : undefined

  if (edmType === 'String') {
    const normalized: ODataV4TypeConstraints = {}
    const maxLength = typeof constraints?.maxLength === 'string' ? Number.parseInt(constraints.maxLength, 10) : constraints?.maxLength
    if (typeof maxLength === 'number' && !Number.isNaN(maxLength) && maxLength > 0)
      normalized.maxLength = maxLength
    if (constraints?.isDigitSequence === true || constraints?.isDigitSequence === 'true')
      normalized.isDigitSequence = true
    if (constraints?.nullable === false || constraints?.nullable === 'false')
      normalized.nullable = false
    return Object.keys(normalized).length ? normalized : undefined
  }

  const normalized: ODataV4TypeConstraints = {}
  if (constraints?.nullable === false || (edmType === 'DateTimeOffset' && constraints?.nullable === 'false'))
    normalized.nullable = false
  const precision = constraints?.precision
  if (typeof precision === 'number' && Number.isInteger(precision) && precision > 0 && precision <= 12)
    normalized.precision = precision
  if (edmType === 'DateTimeOffset')
    normalized.V4 = true
  return Object.keys(normalized).length ? normalized : undefined
}

function timeParts(value: unknown): [number, number, number, number] | undefined {
  if (value instanceof Date)
    return [value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds(), value.getUTCMilliseconds()]
  if (typeof value !== 'string')
    return undefined
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,12}))?)?$/.exec(value)
  if (!match)
    return undefined
  const parts: [number, number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0), Number((match[4] ?? '').padEnd(3, '0').slice(0, 3))]
  return parts[0] < 24 && parts[1] < 60 && parts[2] < 60 ? parts : undefined
}

function dateFormat(options: ODataV4TypeFormatOptions | undefined) {
  const formatOptions: JsonDateFormatOptions = {
    locale: typeof options?.locale === 'string' ? options.locale : undefined,
    pattern: typeof options?.pattern === 'string' ? options.pattern : undefined,
    style: options?.style as JsonDateFormatOptions['style'],
    UTC: true,
    calendarType: options?.calendarType as JsonDateFormatOptions['calendarType'],
  }
  return createJsonDateType(formatOptions)
}

function dateTimeFormat(options: ODataV4TypeFormatOptions | undefined) {
  const formatOptions: JsonDateTimeFormatOptions = {
    locale: typeof options?.locale === 'string' ? options.locale : undefined,
    pattern: typeof options?.pattern === 'string' ? options.pattern : undefined,
    style: options?.style as JsonDateTimeFormatOptions['style'],
    UTC: typeof options?.UTC === 'boolean' ? options.UTC : undefined,
    calendarType: options?.calendarType as JsonDateTimeFormatOptions['calendarType'],
  }
  return createJsonDateTimeType(formatOptions)
}

function quotePatternLiteral(value: string): string {
  return `'${value.replaceAll('\'', '\'\'')}'`
}

function timePattern(options: ODataV4TypeFormatOptions | undefined): string {
  if (typeof options?.pattern === 'string')
    return options.pattern

  const locale = typeof options?.locale === 'string' ? options.locale : undefined
  const formatter = new Intl.DateTimeFormat(locale, {
    timeStyle: options?.style as Intl.DateTimeFormatOptions['timeStyle'] ?? 'medium',
    timeZone: 'UTC',
  })
  const hourCycle = formatter.resolvedOptions().hourCycle
  const hourToken = hourCycle === 'h11' ? 'K' : hourCycle === 'h12' ? 'h' : hourCycle === 'h24' ? 'k' : 'H'
  return formatter.formatToParts(new Date(Date.UTC(1970, 0, 1, 13, 5, 9))).map((part) => {
    if (part.type === 'hour')
      return hourToken.repeat(Math.max(1, part.value.length))
    if (part.type === 'minute')
      return 'm'.repeat(Math.max(1, part.value.length))
    if (part.type === 'second')
      return 's'.repeat(Math.max(1, part.value.length))
    if (part.type === 'dayPeriod')
      return 'a'
    return quotePatternLiteral(part.value)
  }).join('')
}

function normalizeTimeDigits(value: string, locale?: string): string {
  const formatter = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 0 })
  let normalized = value
  for (let digit = 0; digit <= 9; digit++) {
    const localized = formatter.formatToParts(digit).find(part => part.type === 'integer')?.value
    if (localized && localized !== String(digit))
      normalized = normalized.replaceAll(localized, String(digit))
  }
  return normalized
}

function numberFormatOptions(options: ODataV4TypeFormatOptions | undefined): JsonNumberFormatOptions {
  return {
    locale: typeof options?.locale === 'string' ? options.locale : undefined,
    groupingEnabled: typeof options?.groupingEnabled === 'boolean' ? options.groupingEnabled : true,
    groupingSeparator: typeof options?.groupingSeparator === 'string' ? options.groupingSeparator : undefined,
    decimalSeparator: typeof options?.decimalSeparator === 'string' ? options.decimalSeparator : undefined,
    minIntegerDigits: typeof options?.minIntegerDigits === 'number' ? options.minIntegerDigits : undefined,
    minFractionDigits: typeof options?.minFractionDigits === 'number' ? options.minFractionDigits : undefined,
    maxFractionDigits: typeof options?.maxFractionDigits === 'number' ? options.maxFractionDigits : undefined,
    roundingMode: options?.roundingMode as JsonNumberFormatOptions['roundingMode'],
  }
}

/** UI5-shaped formatter/parser for one primitive EDM type returned by OData V4 metadata. */
export class ODataV4EdmType implements ODataV4PropertyType {
  readonly oFormatOptions?: ODataV4TypeFormatOptions
  readonly oConstraints?: ODataV4TypeConstraints
  private readonly decimalScaleKind?: 'variable' | 'floating'
  private readonly dateType?: ReturnType<typeof createJsonDateType>
  private readonly dateTimeType?: ReturnType<typeof createJsonDateTimeType>
  private readonly timeOfDayType?: ReturnType<typeof createJsonDateTimeType>

  constructor(
    readonly edmType: EdmType | 'Raw',
    formatOptions?: ODataV4TypeFormatOptions,
    constraints?: ODataV4TypeConstraints,
  ) {
    this.oFormatOptions = edmType === 'Raw' || !formatOptions ? undefined : { ...formatOptions }
    this.decimalScaleKind = constraints?.scale === 'variable' || constraints?.scale === 'floating' ? constraints.scale : undefined
    this.oConstraints = normalizedTypeConstraints(edmType, constraints)
    if (edmType === 'Date')
      this.dateType = dateFormat(this.oFormatOptions)
    if (edmType === 'DateTimeOffset')
      this.dateTimeType = dateTimeFormat(this.oFormatOptions)
    if (edmType === 'TimeOfDay') {
      this.timeOfDayType = createJsonDateTimeType({
        locale: typeof this.oFormatOptions?.locale === 'string' ? this.oFormatOptions.locale : undefined,
        pattern: timePattern(this.oFormatOptions),
        UTC: true,
      })
    }
  }

  getName(): string {
    return this.edmType === 'Raw' ? 'sap.ui.model.odata.type.Raw' : `sap.ui.model.odata.type.${this.edmType}`
  }

  getFormatOptions(): ODataV4TypeFormatOptions | undefined {
    return this.oFormatOptions ? { ...this.oFormatOptions } : undefined
  }

  getConstraints(): ODataV4TypeConstraints {
    return this.oConstraints ? { ...this.oConstraints } : {}
  }

  private decimalScaleConstraint(): number | 'variable' | 'floating' {
    return decimalScaleValue(this.oConstraints?.scale, this.decimalScaleKind)
  }

  getModelFormat(): { format: (value: unknown) => unknown, parse: (value: unknown) => unknown } {
    if (this.edmType === 'Date') {
      return {
        format: value => value instanceof Date && !Number.isNaN(value.getTime()) ? dateModelValue(value) : null,
        parse: value => isoDate(value) ?? null,
      }
    }
    if (this.edmType === 'DateTimeOffset') {
      return {
        format: value => value instanceof Date && !Number.isNaN(value.getTime()) ? dateTimeOffsetModelValue(value, this.dateTimeOffsetPrecision()) : null,
        parse: (value) => {
          const date = dateTimeModelValue(value)
          if (!date)
            return null
          const modelValue = dateTimeOffsetModelValue(date, this.dateTimeOffsetPrecision())
          this.validateValue(modelValue)
          return modelValue
        },
      }
    }
    if (this.edmType === 'TimeOfDay') {
      return {
        format: (value) => {
          const parts = timeParts(value)
          return parts ? this.formatTime(parts) : null
        },
        parse: (value) => {
          if (value instanceof Date)
            return this.modelTimeValue([value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds(), value.getUTCMilliseconds()])
          if (typeof value !== 'string')
            return null
          return this.parseTime(normalizeTimeDigits(value, this.oFormatOptions?.locale))
        },
      }
    }
    return { format: value => value, parse: value => value }
  }

  formatValue(value: unknown, targetType: string): unknown {
    if (this.edmType === 'Raw') {
      if (targetType === 'any')
        return value
      throw simpleTypeError('FormatException', 'Type \'sap.ui.model.odata.type.Raw\' does not support formatting')
    }
    if (value === undefined || value === null) {
      if (this.edmType === 'String' && targetType === 'string')
        return ''
      return null
    }
    if (this.edmType === 'String') {
      const text = String(value)
      const formatted = this.isDigitSequence() && /\d/.test(text) && /^\d+$/.test(text)
        ? text.replace(/^0+/, '') || '0'
        : text
      if (targetType === 'any' || targetType === 'string')
        return targetType === 'string' && this.isDigitSequence() && this.oConstraints?.maxLength && formatted === '0' ? '' : formatted
      if (targetType === 'int') {
        const parsed = Number.parseInt(formatted)
        if (Number.isNaN(parsed))
          throw simpleTypeError('FormatException', `Cannot format ${this.getName()} value: ${String(value)}`)
        return parsed
      }
      if (targetType === 'float') {
        const parsed = Number.parseFloat(formatted)
        if (Number.isNaN(parsed))
          throw simpleTypeError('FormatException', `Cannot format ${this.getName()} value: ${String(value)}`)
        return parsed
      }
      if (targetType === 'boolean')
        return formatted.toLowerCase() === 'true'
      throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
    }
    if (this.edmType === 'Boolean') {
      if (targetType === 'any' || targetType === 'boolean')
        return value
      // sap.ui.model.odata.type.Boolean: the sap.ui.core YES / NO texts.
      if (targetType === 'string')
        return value ? 'Yes' : 'No'
      throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
    }
    if (['Byte', 'Int16', 'Int32', 'SByte', 'Decimal', 'Double', 'Single', 'Int64'].includes(this.edmType))
      return this.formatNumber(value, targetType)
    if (this.edmType === 'Date') {
      const date = isoDate(value)
      if (!date)
        throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${String(value)}`)
      if (targetType === 'any')
        return value
      if (targetType === 'object')
        return localDateValue(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
      if (targetType === 'string')
        return this.dateType!.formatValue(date, 'string')
      throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
    }
    if (this.edmType === 'DateTimeOffset') {
      const date = dateTimeModelValue(value)
      if (!date)
        throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${String(value)}`)
      this.validateValue(value)
      if (targetType === 'any')
        return value
      if (targetType === 'object')
        return date
      if (targetType === 'string')
        return this.dateTimeType!.formatValue(date, 'string')
      throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
    }
    if (this.edmType === 'TimeOfDay') {
      if (targetType === 'any')
        return value
      if (targetType !== 'object' && targetType !== 'string')
        throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
      this.validateValue(value)
      const parts = timeParts(value)
      if (!parts || !/^\d{2}:\d{2}:\d{2}/.test(String(value)))
        throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${String(value)}`)
      if (targetType === 'object') {
        return new Date(1970, 0, 1, parts[0], parts[1], parts[2])
      }
      if (targetType === 'string')
        return this.formatTime(parts)
    }
    if (['Guid', 'Stream'].includes(this.edmType) && (targetType === 'any' || targetType === 'string'))
      return String(value)
    throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
  }

  parseValue(value: unknown, sourceType: string): unknown {
    if (this.edmType === 'Raw')
      throw simpleTypeError('ParseException', 'Type \'sap.ui.model.odata.type.Raw\' does not support parsing')
    if (this.edmType === 'String') {
      if (value === '') {
        if (this.oConstraints?.isDigitSequence && this.oConstraints.nullable === false)
          return '0'
        return this.oFormatOptions?.parseKeepsEmptyString ? '' : null
      }
      let parsed: string
      if (sourceType === 'string')
        parsed = String(value)
      else if (['int', 'float', 'boolean', 'any'].includes(sourceType))
        parsed = String(value)
      else
        throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
      if (this.isDigitSequence() && /^\d+$/.test(parsed)) {
        parsed = parsed.replace(/^0+/, '') || '0'
        const maxLength = this.oConstraints?.maxLength
        if (typeof maxLength === 'number' && maxLength > 0)
          parsed = parsed.padStart(maxLength, '0')
      }
      return parsed
    }
    if (this.edmType === 'Boolean') {
      if (sourceType === 'boolean' || sourceType === 'any')
        return value
      if (sourceType !== 'string')
        throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
      if (value === '')
        return null
      const text = String(value).trim().toLowerCase()
      if (text === 'yes')
        return true
      if (text === 'no')
        return false
      throw simpleTypeError('ParseException', 'Enter "Yes" or "No".')
    }
    if (['Byte', 'Int16', 'Int32', 'SByte', 'Decimal', 'Double', 'Single', 'Int64'].includes(this.edmType)) {
      if (value === '' || value === null)
        return this.emptyNumericValue()
      if (sourceType !== 'string' && sourceType !== 'int' && sourceType !== 'float' && sourceType !== 'any')
        throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
      const normalized = parseLocalizedNumber(value, this.oFormatOptions)
      if (normalized === undefined)
        throw simpleTypeError('ParseException', `Enter a valid ${this.getName().split('.').at(-1)} value`)
      if (this.edmType === 'Decimal')
        return normalized
      if (this.edmType === 'Int64') {
        if (!/^[+-]?\d+$/.test(normalized))
          throw simpleTypeError('ParseException', 'Enter a whole number')
        return BigInt(normalized).toString()
      }
      const parsed = Number(normalized)
      if (!Number.isFinite(parsed))
        throw simpleTypeError('ParseException', 'Enter a valid number')
      if (['Byte', 'Int16', 'Int32', 'SByte'].includes(this.edmType) && !Number.isInteger(parsed))
        throw simpleTypeError('ParseException', 'Enter a whole number')
      return parsed
    }
    if (this.edmType === 'Date') {
      if (value === '' || value === null)
        return null
      if (sourceType === 'any' || sourceType === 'object') {
        const date = isoDate(value)
        if (date)
          return dateModelValue(date)
        throw simpleTypeError('ParseException', `Illegal ${this.getName()} value: ${String(value)}`)
      }
      if (sourceType !== 'string')
        throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
      const parsed = this.dateType!.parseValue(value, sourceType)
      if (!(parsed instanceof Date) || Number.isNaN(parsed.getTime()))
        throw simpleTypeError('ParseException', `Enter a valid date`)
      return dateModelValue(parsed)
    }
    if (this.edmType === 'DateTimeOffset') {
      if (value === '' || value === null)
        return null
      const date = sourceType === 'object' || value instanceof Date
        ? dateTimeModelValue(value)
        : sourceType === 'string'
          ? (this.dateTimeType!.parseValue(value, 'string') as Date)
          : undefined
      if (!date || Number.isNaN(date.getTime()))
        throw simpleTypeError('ParseException', `Enter a valid ${this.getName().split('.').at(-1)} value`)
      return dateTimeOffsetModelValue(date, this.dateTimeOffsetPrecision())
    }
    if (this.edmType === 'TimeOfDay') {
      if (value === '' || value === null)
        return null
      if (sourceType === 'object') {
        if (!(value instanceof Date) || Number.isNaN(value.getTime()))
          throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
        const parts: [number, number, number, number] = [value.getHours(), value.getMinutes(), value.getSeconds(), value.getMilliseconds()]
        const modelValue = this.modelTimeValue(parts)
        this.validateValue(modelValue)
        return modelValue
      }
      if (sourceType !== 'string')
        throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
      const modelValue = this.parseTime(normalizeTimeDigits(String(value), this.oFormatOptions?.locale))
      if (modelValue === null)
        throw simpleTypeError('ParseException', 'Enter a valid time')
      return modelValue
    }
    if (['Guid', 'Stream'].includes(this.edmType)) {
      if (this.edmType === 'Guid' && (value === '' || value === null))
        return null
      if (sourceType !== 'string' && sourceType !== 'any')
        throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
      if (this.edmType === 'Guid') {
        const text = String(value)
        const compact = text.replace(/[-\s]/g, '')
        if (compact.length !== 32)
          return text
        return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`
      }
      return String(value)
    }
    throw simpleTypeError('ParseException', `Don't know how to parse ${this.getName()} from ${sourceType}`)
  }

  validateValue(value: unknown): void {
    if (this.edmType === 'Raw')
      throw simpleTypeError('ValidateException', 'Type \'sap.ui.model.odata.type.Raw\' does not support validating')
    if (value === null || (value === undefined && this.edmType !== 'Guid')) {
      if (this.oConstraints?.nullable === false)
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      return
    }
    if (this.edmType === 'String') {
      if (typeof value !== 'string')
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      if (value === '' && this.oFormatOptions?.parseKeepsEmptyString)
        return
      if (this.isDigitSequence()) {
        if (!/^\d+$/.test(value))
          throw simpleTypeError('ValidateException', 'Enter only digits')
      }
      const maxLength = this.oConstraints?.maxLength
      if (typeof maxLength === 'number' && maxLength > 0 && value.length > maxLength)
        throw simpleTypeError('ValidateException', `Enter a value with no more than ${maxLength} characters`)
      return
    }
    if (this.edmType === 'Boolean') {
      if (typeof value !== 'boolean')
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      return
    }
    if (integerRanges[this.edmType]) {
      if (!/^[+-]?\d+$/.test(String(value)))
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      const integer = BigInt(String(value))
      const [minimum, maximum] = integerRanges[this.edmType]!
      if (integer < minimum || integer > maximum)
        throw simpleTypeError('ValidateException', `Value is outside the range of ${this.getName().split('.').at(-1)}`)
      return
    }
    if (this.edmType === 'Decimal') {
      const match = typeof value === 'string' ? /^[-+]?(\d+)(?:\.(\d+))?$/.exec(value) : null
      if (!match)
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      const integerDigits = match[1]!
      const fractionDigits = match[2] ?? ''
      const precision = Number(this.oConstraints?.precision ?? Infinity)
      const scaleConstraint = this.decimalScaleConstraint()
      let scale = typeof scaleConstraint === 'number' ? scaleConstraint : Infinity
      if (scale !== Infinity && Number.isFinite(precision) && scale > precision)
        scale = Infinity

      if (scaleConstraint === 'floating') {
        const significantDigits = `${integerDigits}${fractionDigits}`.replace(/^0+|0+$/g, '')
        if (Number.isFinite(precision) && significantDigits.length > precision)
          throw simpleTypeError('ValidateException', `Enter a decimal value with no more than ${precision} significant digits`)
      }
      else if (scale === Infinity) {
        if (Number.isFinite(precision) && integerDigits.length + fractionDigits.length > precision)
          throw simpleTypeError('ValidateException', `Enter a decimal value with no more than ${precision} digits`)
      }
      else {
        if (fractionDigits.length > scale)
          throw simpleTypeError('ValidateException', scale === 0 ? 'Enter a whole number' : `Enter a decimal value with no more than ${scale} fractional digits`)
        if (Number.isFinite(precision) && integerDigits.length > precision - scale)
          throw simpleTypeError('ValidateException', `Enter a decimal value with no more than ${precision - scale} integer digits`)
      }

      this.validateRange(match[0])
      return
    }
    if (['Double', 'Single'].includes(this.edmType)) {
      const number = Number(value)
      if (typeof value !== 'number' || !Number.isFinite(number))
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      this.validateRange(String(value))
      return
    }
    if (this.edmType === 'Date' && !isoDate(value))
      throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
    if (this.edmType === 'DateTimeOffset') {
      const date = dateTimeModelValue(value)
      if (!date)
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      const precision = this.dateTimeOffsetPrecision()
      const fraction = /\.(\d+)/.exec(String(value))?.[1] ?? ''
      if (fraction.length > precision)
        throw simpleTypeError('ValidateException', `DateTimeOffset precision must not exceed ${precision}`)
    }
    if (this.edmType === 'TimeOfDay') {
      if (typeof value !== 'string')
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      const precision = Number(this.oConstraints?.precision ?? 0)
      const fraction = precision > 0 ? `(\\.\\d{1,${precision}})?` : ''
      const pattern = new RegExp(`^(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d${fraction})?$`)
      if (!pattern.test(value))
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
    }
    if (this.edmType === 'Guid') {
      if (typeof value !== 'string')
        throw simpleTypeError('ValidateException', `Illegal ${this.getName()} value: ${String(value)}`)
      if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value))
        throw simpleTypeError('ValidateException', 'Enter a valid GUID')
    }
  }

  private formatNumber(value: unknown, targetType: string): unknown {
    const source = String(value)
    if (targetType === 'any')
      return value
    if (targetType === 'string') {
      const parsed = parseCanonicalNumber(source)
      if (!parsed)
        throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${source}`)
      const options = numberFormatOptions(this.oFormatOptions)
      if (this.edmType === 'Decimal') {
        const scale = this.decimalScaleConstraint()
        if (typeof scale === 'number' && Number.isFinite(scale)) {
          options.minFractionDigits ??= scale
          options.maxFractionDigits ??= scale
        }
        else {
          options.maxFractionDigits ??= 99
        }
      }
      const formatter = new Intl.NumberFormat(options.locale, {
        useGrouping: options.groupingEnabled,
        minimumIntegerDigits: options.minIntegerDigits,
        minimumFractionDigits: options.minFractionDigits,
        maximumFractionDigits: options.maxFractionDigits,
      })
      if (this.edmType === 'Int64' && !/^[+-]?\d+$/.test(parsed))
        throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${source}`)
      const formatExact = formatter.format as unknown as (numberText: string) => string
      const localized = formatExact(this.edmType === 'Decimal' ? trimDecimalZeroes(parsed) : parsed)
      const symbols = numberSymbols(options.locale)
      const groupingSeparator = options.groupingSeparator ?? symbols.group
      const decimalSeparator = options.decimalSeparator ?? symbols.decimal
      return localized
        .replaceAll(symbols.group, groupingSeparator)
        .replaceAll(symbols.decimal, decimalSeparator)
    }
    if (this.edmType === 'Int64') {
      if (!/^[+-]?\d+$/.test(source))
        throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${source}`)
      const integer = BigInt(source)
      if (integer > BigInt(Number.MAX_SAFE_INTEGER) || integer < BigInt(Number.MIN_SAFE_INTEGER))
        throw simpleTypeError('FormatException', `Value exceeds the supported JavaScript number precision for ${this.getName()}`)
    }
    const number = Number(source)
    if (!Number.isFinite(number))
      throw simpleTypeError('FormatException', `Illegal ${this.getName()} value: ${source}`)
    if (targetType === 'float')
      return number
    if (targetType === 'int')
      return Math.floor(number)
    throw simpleTypeError('FormatException', `Don't know how to format ${this.getName()} to ${targetType}`)
  }

  private dateTimeOffsetPrecision(): number {
    const precision = Number(this.oConstraints?.precision ?? 0)
    return Number.isInteger(precision) && precision >= 0 && precision <= 12 ? precision : 0
  }

  private emptyNumericValue(): unknown {
    if (this.oFormatOptions?.parseEmptyValueToZero && this.oConstraints?.nullable === false)
      return this.edmType === 'Int64' || this.edmType === 'Decimal' ? '0' : 0
    return null
  }

  private isDigitSequence(): boolean {
    return this.edmType === 'String' && this.oConstraints?.isDigitSequence === true
  }

  private formatTime(parts: [number, number, number, number]): string {
    const date = new Date(Date.UTC(1970, 0, 1, parts[0], parts[1], parts[2], parts[3]))
    if (typeof this.oFormatOptions?.pattern === 'string')
      return String(this.timeOfDayType!.formatValue(date, 'string'))
    const locale = typeof this.oFormatOptions?.locale === 'string' ? this.oFormatOptions.locale : undefined
    return new Intl.DateTimeFormat(locale, {
      ...(this.oFormatOptions?.style
        ? { timeStyle: this.oFormatOptions.style as Intl.DateTimeFormatOptions['timeStyle'] }
        : { hour: 'numeric', minute: '2-digit', second: '2-digit' }),
      timeZone: 'UTC',
    }).format(date)
  }

  private modelTimeValue(parts: [number, number, number, number]): string {
    const pad = (value: number) => String(value).padStart(2, '0')
    const base = `${pad(parts[0])}:${pad(parts[1])}:${pad(parts[2])}`
    const precision = Number(this.oConstraints?.precision ?? 0)
    if (!precision)
      return base
    return `${base}.${String(parts[3]).padStart(3, '0').slice(0, precision).padEnd(precision, '0')}`
  }

  private parseTime(value: string): string | null {
    try {
      const date = this.timeOfDayType!.parseValue(value, 'string')
      if (!(date instanceof Date) || Number.isNaN(date.getTime()))
        return null
      const parts: [number, number, number, number] = [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds()]
      const modelValue = this.modelTimeValue(parts)
      this.validateValue(modelValue)
      return modelValue
    }
    catch {
      return null
    }
  }

  private validateRange(value: string): void {
    const minimum = this.oConstraints?.minimum
    const maximum = this.oConstraints?.maximum
    if (minimum !== undefined) {
      const order = compareDecimal(value, String(minimum))
      if (order < 0 || (order === 0 && this.oConstraints?.minimumExclusive))
        throw simpleTypeError('ValidateException', `Enter a value greater than${this.oConstraints?.minimumExclusive ? '' : ' or equal to'} ${String(minimum)}`)
    }
    if (maximum !== undefined) {
      const order = compareDecimal(value, String(maximum))
      if (order > 0 || (order === 0 && this.oConstraints?.maximumExclusive))
        throw simpleTypeError('ValidateException', `Enter a value less than${this.oConstraints?.maximumExclusive ? '' : ' or equal to'} ${String(maximum)}`)
    }
  }
}

export function createODataV4PropertyType(
  edmTypeName: string | undefined,
  formatOptions?: ODataV4TypeFormatOptions,
  constraints?: ODataV4TypeConstraints,
): ODataV4EdmType {
  const typeName = edmTypeName?.replace(/^Edm\./, '') as EdmType | undefined
  return new ODataV4EdmType(typeName && EDM_TYPE_NAMES.has(typeName) ? typeName : 'Raw', formatOptions, constraints)
}
