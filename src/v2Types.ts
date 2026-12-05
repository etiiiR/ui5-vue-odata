import type { ODataPropertyType } from './model'
import type { ODataV4TypeConstraints, ODataV4TypeFormatOptions } from './v4Types'
import { createODataV4PropertyType } from './v4Types'

export type ODataV2TypeFormatOptions = ODataV4TypeFormatOptions
export type ODataV2EdmTypeName = 'Boolean' | 'Byte' | 'Date' | 'DateTime' | 'DateTimeOffset' | 'Decimal' | 'Double' | 'Guid' | 'Int16' | 'Int32' | 'Int64' | 'SByte' | 'Single' | 'Stream' | 'String' | 'Time' | 'TimeOfDay'

export interface ODataV2TypeConstraints extends ODataV4TypeConstraints {
  displayFormat?: 'Date' | string
  fixedLength?: boolean
  unicode?: boolean
}

export interface ODataV2PropertyType extends ODataPropertyType {
  getName: () => string
  getFormatOptions: () => ODataV2TypeFormatOptions | undefined
  getConstraints: () => ODataV2TypeConstraints
}

const edmTypeAliases: Record<string, string> = {
  'Edm.Binary': 'Raw',
  'Edm.Boolean': 'Boolean',
  'Edm.Byte': 'Byte',
  'Edm.Date': 'Date',
  'Edm.DateTime': 'DateTimeOffset',
  'Edm.DateTimeOffset': 'DateTimeOffset',
  'Edm.Decimal': 'Decimal',
  'Edm.Double': 'Double',
  'Edm.Float': 'Single',
  'Edm.Guid': 'Guid',
  'Edm.Int16': 'Int16',
  'Edm.Int32': 'Int32',
  'Edm.Int64': 'Int64',
  'Edm.SByte': 'SByte',
  'Edm.Single': 'Single',
  'Edm.Stream': 'Stream',
  'Edm.String': 'String',
  'Edm.Time': 'TimeOfDay',
  'Edm.TimeOfDay': 'TimeOfDay',
}

const ui5TypeNames: Record<string, string> = {
  'Edm.Boolean': 'Boolean',
  'Edm.Byte': 'Byte',
  'Edm.Date': 'Date',
  'Edm.DateTime': 'DateTime',
  'Edm.DateTimeOffset': 'DateTimeOffset',
  'Edm.Decimal': 'Decimal',
  'Edm.Double': 'Double',
  'Edm.Float': 'Single',
  'Edm.Guid': 'Guid',
  'Edm.Int16': 'Int16',
  'Edm.Int32': 'Int32',
  'Edm.Int64': 'Int64',
  'Edm.SByte': 'SByte',
  'Edm.Single': 'Single',
  'Edm.Stream': 'Stream',
  'Edm.String': 'String',
  'Edm.Time': 'Time',
  'Edm.TimeOfDay': 'TimeOfDay',
}

interface V2Time { __edmType: 'Edm.Time', ms: number }

const nullableOnlyV2Types = new Set([
  'Edm.Byte',
  'Edm.Double',
  'Edm.Float',
  'Edm.Int16',
  'Edm.Int32',
  'Edm.Int64',
  'Edm.SByte',
  'Edm.Single',
])

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function valueText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  }
  catch {
    return String(value)
  }
}

function wireDateValue(value: unknown): Date | undefined {
  const wire = typeof value === 'string' && /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value)
  const parsed = wire ? new Date(Number(wire[1])) : undefined
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined
}

function dateValue(value: unknown): Date | undefined {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value !== 'string')
    return undefined
  const date = wireDateValue(value) ?? new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

function localDateValue(year: number, month: number, day: number, hours: number, minutes: number, seconds: number): Date {
  const date = new Date(0)
  date.setFullYear(year, month, day)
  date.setHours(hours, minutes, seconds, 0)
  return date
}

function v2TimeMilliseconds(value: unknown): number | undefined {
  const object = asRecord(value)
  if (object?.__edmType === 'Edm.Time' && typeof object.ms === 'number' && Number.isFinite(object.ms))
    return object.ms
  if (value instanceof Date && !Number.isNaN(value.getTime()))
    return ((value.getUTCHours() * 60 + value.getUTCMinutes()) * 60 + value.getUTCSeconds()) * 1000 + value.getUTCMilliseconds()
  if (typeof value !== 'string')
    return undefined
  const isoDuration = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i.exec(value)
  if (isoDuration)
    return Math.round((Number(isoDuration[1] ?? 0) * 3600 + Number(isoDuration[2] ?? 0) * 60 + Number(isoDuration[3] ?? 0)) * 1000)
  const time = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(value)
  if (!time)
    return undefined
  const hours = Number(time[1])
  const minutes = Number(time[2])
  const seconds = Number(time[3] ?? 0)
  if (hours > 23 || minutes > 59 || seconds > 59)
    return undefined
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + Number((time[4] ?? '').padEnd(3, '0'))
}

function v2TimeValue(value: unknown): V2Time | undefined {
  const object = asRecord(value)
  if (object?.__edmType === 'Edm.Time' && typeof object.ms === 'number')
    return { __edmType: 'Edm.Time', ms: object.ms }
  const ms = v2TimeMilliseconds(value)
  return ms === undefined || ms < 0 || ms >= 86_400_000 ? undefined : { __edmType: 'Edm.Time', ms }
}

function v2TimeDate(value: unknown): Date | undefined {
  const object = asRecord(value)
  return object?.__edmType === 'Edm.Time' && typeof object.ms === 'number'
    ? new Date(object.ms)
    : undefined
}

function v2TimeText(value: unknown): string | undefined {
  const time = v2TimeValue(value)
  if (!time)
    return undefined
  const date = new Date(time.ms)
  const hours = date.getUTCHours()
  const minutes = date.getUTCMinutes()
  const seconds = date.getUTCSeconds()
  const milliseconds = date.getUTCMilliseconds()
  const pad = (part: number) => String(part).padStart(2, '0')
  const fraction = milliseconds ? `.${String(milliseconds).padStart(3, '0').replace(/0+$/, '')}` : ''
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${fraction}`
}

function dateModelValue(value: unknown, dateOnly: boolean): unknown {
  const date = dateValue(value)
  if (!date)
    return value
  return dateOnly ? date.toISOString().slice(0, 10) : date.toISOString()
}

function parsedDateValue(value: unknown, dateOnly: boolean): unknown {
  if (value == null)
    return value
  if (value instanceof Date)
    return value
  if (typeof value !== 'string')
    return value
  const date = dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00.000Z`)
    : dateValue(value)
  return date && !Number.isNaN(date.getTime()) ? date : value
}

function typeConstraints(property: Record<string, unknown>, edmType: string): ODataV2TypeConstraints | undefined {
  const constraints: ODataV2TypeConstraints = {}
  const nullable = property.nullable
  if (nullable === false || nullable === 'false')
    constraints.nullable = false
  const maxLength = Number(property.maxLength)
  if (edmType === 'Edm.String' && Number.isFinite(maxLength) && maxLength >= 0)
    constraints.maxLength = maxLength
  const precision = property.precision
  if ((edmType === 'Edm.DateTime' || edmType === 'Edm.DateTimeOffset' || edmType === 'Edm.Time' || edmType === 'Edm.Decimal') && (typeof precision === 'string' || typeof precision === 'number'))
    constraints.precision = precision
  const scale = property.scale
  if (edmType === 'Edm.Decimal' && (typeof scale === 'string' || typeof scale === 'number'))
    constraints.scale = scale
  if (edmType === 'Edm.DateTime' && property['sap:display-format'] === 'Date')
    constraints.displayFormat = 'Date'
  if (property['sap:fixed-length'] === 'true' || property.fixedLength === 'true' || property.fixedLength === true)
    constraints.fixedLength = true
  if (property['sap:unicode'] === 'false' || property.unicode === 'false' || property.unicode === false)
    constraints.unicode = false
  return Object.keys(constraints).length ? constraints : undefined
}

function dateTimeConstraints(constraints?: ODataV2TypeConstraints): ODataV2TypeConstraints | undefined {
  const normalized: ODataV2TypeConstraints = {}
  if (constraints?.displayFormat === 'Date')
    normalized.displayFormat = 'Date'
  if (constraints?.nullable === false || constraints?.nullable === 'false')
    normalized.nullable = false
  return Object.keys(normalized).length ? normalized : undefined
}

function dateTimeOffsetConstraints(constraints?: ODataV2TypeConstraints): ODataV2TypeConstraints | undefined {
  const normalized: ODataV2TypeConstraints = {}
  if (constraints?.nullable === false || constraints?.nullable === 'false')
    normalized.nullable = false
  const precision = constraints?.precision
  if (typeof precision === 'number' && Number.isInteger(precision) && precision >= 1 && precision <= 12)
    normalized.precision = precision
  if (constraints?.V4 === true)
    normalized.V4 = true
  return Object.keys(normalized).length ? normalized : undefined
}

function nullableConstraints(constraints?: ODataV2TypeConstraints): ODataV2TypeConstraints | undefined {
  return constraints?.nullable === false || constraints?.nullable === 'false' ? { nullable: false } : undefined
}

function streamConstraints(constraints?: ODataV2TypeConstraints): ODataV2TypeConstraints | undefined {
  return constraints?.nullable === false ? { nullable: false } : undefined
}

function decimalConstraints(constraints?: ODataV2TypeConstraints): ODataV2TypeConstraints | undefined {
  if (!constraints)
    return undefined

  const normalized: ODataV2TypeConstraints = {}
  const parseInteger = (value: unknown, minimum: number): number | undefined => {
    const parsed = typeof value === 'string' ? Number.parseInt(value) : value
    return typeof parsed === 'number' && !Number.isNaN(parsed) && parsed >= minimum ? parsed : undefined
  }
  const precision = parseInteger(constraints.precision, 1) ?? Number.POSITIVE_INFINITY
  let scale = constraints.scale === 'variable' || constraints.scale === 'floating'
    ? Number.POSITIVE_INFINITY
    : parseInteger(constraints.scale, 0) ?? 0

  if (scale !== Number.POSITIVE_INFINITY && precision < scale)
    scale = Number.POSITIVE_INFINITY
  if (precision !== Number.POSITIVE_INFINITY)
    normalized.precision = precision
  if (scale !== 0)
    normalized.scale = scale
  if (constraints.nullable === false || constraints.nullable === 'false')
    normalized.nullable = false

  const decimalPattern = /^[-+]?\d+(?:\.\d+)?$/
  for (const name of ['minimum', 'maximum'] as const) {
    const value = constraints[name]
    if (typeof value === 'string' && value && decimalPattern.test(value))
      normalized[name] = value
  }
  for (const name of ['minimumExclusive', 'maximumExclusive'] as const) {
    const value = constraints[name]
    if (value === true || value === 'true')
      normalized[name] = true
  }

  return Object.keys(normalized).length ? normalized : undefined
}

/** SAP OData V2 EDM type adapter over the Vue SimpleType-compatible primitive implementations. */
export class ODataV2EdmType implements ODataV2PropertyType {
  private readonly typeName: string
  private readonly delegateType: ReturnType<typeof createODataV4PropertyType>
  private readonly dateOnly: boolean
  private readonly v2Time: boolean
  private readonly formatOptions?: ODataV2TypeFormatOptions
  private readonly constraints?: ODataV2TypeConstraints

  constructor(edmType: string, formatOptions?: ODataV2TypeFormatOptions, constraints?: ODataV2TypeConstraints) {
    const normalized = edmType.startsWith('Edm.') ? edmType : `Edm.${edmType}`
    this.typeName = normalized === 'Edm.Binary' ? 'Raw' : ui5TypeNames[normalized] ?? 'Raw'
    this.dateOnly = normalized === 'Edm.Date' || (normalized === 'Edm.DateTime' && constraints?.displayFormat === 'Date')
    this.v2Time = normalized === 'Edm.Time'
    const delegateName = this.dateOnly
      ? 'Edm.Date'
      : normalized === 'Edm.DateTime' || normalized === 'Edm.DateTimeOffset'
        ? 'Edm.DateTimeOffset'
        : normalized === 'Edm.Time'
          ? 'Edm.TimeOfDay'
          : edmTypeAliases[normalized]
    const v2DateTime = normalized === 'Edm.DateTime' || normalized === 'Edm.DateTimeOffset'
    const delegateConstraints = this.v2Time
      ? { ...constraints, precision: 3 }
      : normalized === 'Edm.Binary'
        ? undefined
        : normalized === 'Edm.Stream'
          ? streamConstraints(constraints)
          : normalized === 'Edm.Boolean' || nullableOnlyV2Types.has(normalized)
            ? nullableConstraints(constraints)
            : normalized === 'Edm.DateTimeOffset' && constraints?.V4 === true
              ? constraints
              : v2DateTime
                ? { ...constraints, precision: 3 }
                : constraints
    this.delegateType = createODataV4PropertyType(delegateName, formatOptions, delegateConstraints)
    this.formatOptions = this.typeName === 'Raw' || !formatOptions ? undefined : { ...formatOptions }
    const delegateTypeConstraints = this.delegateType.getConstraints()
    this.constraints = this.typeName === 'Guid'
      ? delegateTypeConstraints as ODataV2TypeConstraints | undefined
      : this.typeName === 'String'
        ? delegateTypeConstraints as ODataV2TypeConstraints | undefined
        : this.typeName === 'Decimal'
          ? decimalConstraints(constraints)
          : this.typeName === 'DateTime'
            ? dateTimeConstraints(constraints)
            : this.typeName === 'DateTimeOffset'
              ? dateTimeOffsetConstraints(constraints)
              : this.typeName === 'Boolean'
                ? nullableConstraints(constraints)
                : this.typeName === 'Stream'
                  ? streamConstraints(constraints)
                  : nullableOnlyV2Types.has(normalized)
                    ? nullableConstraints(constraints)
                    : this.typeName === 'Raw'
                      ? undefined
                      : this.v2Time
                        ? nullableConstraints(constraints)
                        : constraints ? { ...constraints } : undefined
  }

  getName(): string {
    return `sap.ui.model.odata.type.${this.typeName}`
  }

  getFormatOptions(): ODataV2TypeFormatOptions | undefined {
    return this.formatOptions ? { ...this.formatOptions } : undefined
  }

  getConstraints(): ODataV2TypeConstraints {
    return this.constraints ? { ...this.constraints } : {}
  }

  getModelFormat(): { format: (value: unknown) => unknown, parse: (value: unknown) => unknown } {
    if (this.v2Time) {
      return {
        format: value => v2TimeValue(value) ?? value,
        parse: (value) => {
          const date = v2TimeDate(value)
          if (!date)
            throw new TypeError(`Illegal ${this.getName()} value`)
          return date
        },
      }
    }
    if (this.typeName === 'DateTime' || this.typeName === 'DateTimeOffset' || this.typeName === 'Date')
      return { format: value => parsedDateValue(value, this.dateOnly), parse: value => parsedDateValue(value, this.dateOnly) }
    return this.delegateType.getModelFormat()
  }

  formatValue(value: unknown, targetType: string): unknown {
    if (this.v2Time) {
      if (value === null || value === undefined)
        return null
      if (targetType === 'any')
        return value
      if (targetType !== 'string')
        throw new TypeError(`Don't know how to format ${this.getName()} to ${targetType}`)
      const object = asRecord(value)
      if (object?.__edmType !== 'Edm.Time' || typeof object.ms !== 'number')
        throw new TypeError(`Illegal ${this.getName()} value: ${valueText(value)}`)
      const time = v2TimeText(value)
      if (!time)
        throw new TypeError(`Illegal ${this.getName()} value: ${valueText(value)}`)
      return this.delegateType.formatValue(time, targetType)
    }
    if (this.typeName === 'DateTime' || this.typeName === 'DateTimeOffset' || this.typeName === 'Date') {
      if (value === null || value === undefined)
        return null
      if (targetType === 'any')
        return value
      value = this.constraints?.V4 !== true ? wireDateValue(value) ?? value : value
      if (targetType === 'object' && !this.dateOnly) {
        if (this.typeName === 'DateTimeOffset' && value instanceof Date && !Number.isNaN(value.getTime()))
          return localDateValue(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate(), value.getUTCHours(), value.getUTCMinutes(), value.getUTCSeconds())
        return value
      }
      if (this.typeName === 'DateTime' && targetType === 'string' && !(value instanceof Date))
        throw new TypeError(`Illegal ${this.getName()} value: ${String(value)}`)
      return this.delegateType.formatValue(dateModelValue(value, this.dateOnly), targetType)
    }
    return this.delegateType.formatValue(value, targetType)
  }

  parseValue(value: unknown, sourceType: string): unknown {
    if (this.typeName === 'Stream')
      throw new TypeError(`Type 'sap.ui.model.odata.type.Stream' does not support parsing`)
    if (this.v2Time) {
      if (value === '' || value === null)
        return null
      if (sourceType !== 'string')
        throw new TypeError(`Don't know how to parse ${this.getName()} from ${sourceType}`)
      const parsed = this.delegateType.parseValue(value, sourceType)
      const time = v2TimeValue(parsed)
      if (!time)
        throw new TypeError(`Enter a valid ${this.getName().split('.').at(-1)} value`)
      return time
    }
    if (this.typeName === 'DateTime' || this.typeName === 'DateTimeOffset' || this.typeName === 'Date')
      return parsedDateValue(this.delegateType.parseValue(value, sourceType), this.dateOnly)
    return this.delegateType.parseValue(value, sourceType)
  }

  validateValue(value: unknown): void {
    if (this.typeName === 'Stream')
      throw new TypeError(`Type 'sap.ui.model.odata.type.Stream' does not support validating`)
    if (this.v2Time) {
      if (value === null) {
        if (this.constraints?.nullable === false)
          throw new TypeError(`Enter a valid ${this.getName().split('.').at(-1)} value`)
        return
      }
      const object = asRecord(value)
      if (object?.__edmType !== 'Edm.Time' || typeof object.ms !== 'number')
        throw new TypeError(`Illegal ${this.getName()} value: ${valueText(value)}`)
      return
    }
    if (this.typeName === 'DateTimeOffset' && this.constraints?.V4 !== true) {
      value = wireDateValue(value) ?? value
      if (value === null) {
        if (this.constraints?.nullable === false)
          throw new TypeError(`Enter a valid ${this.getName().split('.').at(-1)} value`)
        return
      }
      if (!(value instanceof Date) || value.getFullYear() === 0)
        throw new TypeError(`Illegal ${this.getName()} value: ${String(value)}`)
      return
    }
    if (this.typeName === 'DateTime') {
      value = wireDateValue(value) ?? value
      if (value !== null && !(value instanceof Date))
        throw new TypeError(`Illegal ${this.getName()} value: ${String(value)}`)
    }
    if (this.typeName === 'DateTime' || this.typeName === 'DateTimeOffset' || this.typeName === 'Date') {
      return this.delegateType.validateValue(dateModelValue(value, this.dateOnly))
    }
    return this.delegateType.validateValue(value)
  }
}

export function createODataV2PropertyType(
  edmType: string | undefined,
  formatOptions?: ODataV2TypeFormatOptions,
  constraints?: ODataV2TypeConstraints,
): ODataV2EdmType {
  const typeName = edmType?.startsWith('Edm.') ? edmType : edmType ? `Edm.${edmType}` : ''
  return new ODataV2EdmType(Object.hasOwn(ui5TypeNames, typeName) ? typeName : 'Raw', formatOptions, constraints)
}

export function createODataV2PropertyTypeFromMetadata(property: unknown, formatOptions?: ODataV2TypeFormatOptions): ODataV2EdmType {
  const metadata = asRecord(property)
  const edmType = typeof metadata?.type === 'string' ? metadata.type : undefined
  return createODataV2PropertyType(edmType, formatOptions, metadata ? typeConstraints(metadata, edmType ?? '') : undefined)
}
