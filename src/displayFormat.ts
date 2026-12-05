import type { ODataControlDescriptor } from './controlMetadata'

/**
 * Display text of a typed OData value as the sap.ui.model.odata.type formatters show it in sap.fe tables and fields
 * (format options of the sap.fe defaults): dates and date-times use the medium CLDR style, date-times in the browser
 * timezone, and numbers are grouped, decimals with the property scale. Values that do not parse stay unchanged.
 */
export function formatODataDisplayValue(field: Pick<ODataControlDescriptor, 'edmType' | 'displayFormat' | 'facets'> | undefined, value: unknown, language: string): string {
  if (value === null || value === undefined || value === '')
    return ''
  const locale = intlLocale(language)
  try {
    switch (field?.edmType) {
      case 'Edm.Date':
        return formatDate(dateOnly(value), locale) ?? String(value)
      case 'Edm.DateTime':
        return (field.displayFormat === 'Date' ? formatDate(dateOnly(value), locale) : formatDateTime(instant(value), locale)) ?? String(value)
      case 'Edm.DateTimeOffset':
        return formatDateTime(instant(value), locale) ?? String(value)
      case 'Edm.TimeOfDay':
      case 'Edm.Time':
        return formatTime(value, locale) ?? String(value)
      case 'Edm.Byte':
      case 'Edm.SByte':
      case 'Edm.Int16':
      case 'Edm.Int32':
      case 'Edm.Int64':
        return formatNumber(value, locale, 0, 0) ?? String(value)
      case 'Edm.Decimal': {
        const scale = Number(field.facets?.scale)
        return Number.isInteger(scale) && scale >= 0
          ? formatNumber(value, locale, scale, scale) ?? String(value)
          : formatNumber(value, locale, 0, 20) ?? String(value)
      }
      case 'Edm.Double':
      case 'Edm.Single':
        return formatNumber(value, locale, 0, 20) ?? String(value)
      default:
        return String(value)
    }
  }
  catch {
    return String(value)
  }
}

function intlLocale(language: string): string {
  const tag = language.trim().replaceAll('_', '-')
  try {
    return Intl.getCanonicalLocales(tag || 'en')[0] ?? 'en'
  }
  catch {
    return 'en'
  }
}

/** A V2 `/Date(ms)/` literal, a Date or an ISO string as an instant. */
function instant(value: unknown): Date | undefined {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value === 'number')
    return new Date(value)
  if (typeof value !== 'string')
    return undefined
  const legacy = /^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/.exec(value)
  const date = legacy ? new Date(Number(legacy[1])) : new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** A calendar date (no timezone shift): `YYYY-MM-DD`, or the UTC day of a V2 Edm.DateTime. */
function dateOnly(value: unknown): Date | undefined {
  if (typeof value === 'string') {
    const match = /^(-?\d{4,})-(\d{2})-(\d{2})$/.exec(value)
    if (match)
      return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  }
  return instant(value)
}

function formatDate(date: Date | undefined, locale: string) {
  return date && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(date)
}

function formatDateTime(date: Date | undefined, locale: string) {
  return date && new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(date)
}

/** `hh:mm:ss` (V4 Edm.TimeOfDay) or a V2 `PThhHmmMssS` duration. */
function formatTime(value: unknown, locale: string) {
  if (typeof value !== 'string')
    return undefined
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value) ?? /^PT(\d{1,2})H(\d{1,2})M(?:(\d{1,2})(?:\.\d+)?S)?$/.exec(value)
  if (!match)
    return undefined
  const date = new Date(Date.UTC(1970, 0, 1, Number(match[1]), Number(match[2]), Number(match[3] ?? 0)))
  return new Intl.DateTimeFormat(locale, { timeStyle: 'medium', timeZone: 'UTC' }).format(date)
}

function formatNumber(value: unknown, locale: string, minimumFractionDigits: number, maximumFractionDigits: number) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())))
    return undefined
  // Edm.Int64 and Edm.Decimal are strings: Intl formats the numeric string without losing precision.
  const numeric = typeof value === 'number' ? value : value.trim() as Intl.StringNumericLiteral
  return new Intl.NumberFormat(locale, { minimumFractionDigits, maximumFractionDigits, useGrouping: true }).format(numeric)
}
