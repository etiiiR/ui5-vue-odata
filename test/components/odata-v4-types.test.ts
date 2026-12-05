import { describe, expect, it } from 'vitest'
import { createODataV4PropertyType, ODataV4EdmType } from '../../src'

describe('oData V4 primitive types', () => {
  it('creates a public EDM type from CSDL metadata and falls back to Raw for unknown types', () => {
    const int32 = createODataV4PropertyType('Edm.Int32')
    const unknown = createODataV4PropertyType('Demo.CustomType', { locale: 'de-DE' }, { nullable: false })

    expect(int32).toBeInstanceOf(ODataV4EdmType)
    expect(int32.getName()).toBe('sap.ui.model.odata.type.Int32')
    expect(unknown.edmType).toBe('Raw')
    expect(unknown.getName()).toBe('sap.ui.model.odata.type.Raw')
    expect(unknown.getFormatOptions()).toBeUndefined()
    expect(unknown.getConstraints()).toEqual({})
    expect(unknown.formatValue('raw', 'any')).toBe('raw')
    const rawValue = { payload: true }
    expect(unknown.formatValue(rawValue, 'any')).toBe(rawValue)
    expect(unknown.formatValue(null, 'any')).toBeNull()
    expect(() => unknown.formatValue('raw', 'string')).toThrow('Type \'sap.ui.model.odata.type.Raw\' does not support formatting')
    expect(() => unknown.parseValue('raw', 'string')).toThrow('Type \'sap.ui.model.odata.type.Raw\' does not support parsing')
    expect(() => unknown.validateValue('raw')).toThrow('Type \'sap.ui.model.odata.type.Raw\' does not support validating')
  })

  it('normalizes GUID separators during parsing and defers malformed values to validation', () => {
    const type = createODataV4PropertyType('Edm.Guid')
    const guid = '0050568d-393C-1ed4-9D97-E65F0F3FCC23'

    expect(type.parseValue(guid, 'string')).toBe(guid)
    expect(type.parseValue('0050568d393C1ed49D97E65F0F3FCC23', 'string')).toBe(guid)
    expect(type.parseValue('-005--05-68d3-93C1e-d49D97E65F0F3FCC23-', 'string')).toBe(guid)
    expect(type.parseValue('  0050\uFEFF568d 393C\t1ed49D97-E65F0F3FCC23 \n', 'string')).toBe(guid)
    expect(type.parseValue('', 'string')).toBeNull()
    expect(type.parseValue('', 'int')).toBeNull()
    expect(type.parseValue('0050568D-393c-1', 'string')).toBe('0050568D-393c-1')
    expect(() => type.validateValue(guid)).not.toThrow()
    expect(() => type.validateValue('0050568D-393c-1')).toThrow('valid GUID')
  })

  it('normalizes nullable GUID metadata and validates required values', () => {
    const nullable = createODataV4PropertyType('Edm.Guid', undefined, { nullable: true, maxLength: 4 })
    const requiredBoolean = createODataV4PropertyType('Edm.Guid', undefined, { nullable: false })
    const requiredString = createODataV4PropertyType('Edm.Guid', undefined, { nullable: 'false' })

    expect(nullable.getConstraints()).toEqual({})
    expect(requiredBoolean.getConstraints()).toEqual({ nullable: false })
    expect(requiredString.getConstraints()).toEqual({ nullable: false })
    expect(() => nullable.validateValue(null)).not.toThrow()
    expect(() => nullable.validateValue(undefined)).toThrow('Illegal sap.ui.model.odata.type.Guid value')
    expect(() => requiredBoolean.validateValue(null)).toThrow()
    expect(() => requiredString.validateValue(undefined)).toThrow()
    expect(() => nullable.validateValue(123)).toThrow('Illegal sap.ui.model.odata.type.Guid value')
  })

  it('normalizes String maxLength and isDigitSequence constraints', () => {
    const type = createODataV4PropertyType('Edm.String', undefined, {
      nullable: 'false',
      maxLength: '6',
      isDigitSequence: 'true',
    })

    expect(type.getConstraints()).toEqual({ maxLength: 6, isDigitSequence: true, nullable: false })
    expect(type.parseValue('42', 'string')).toBe('000042')
    expect(type.formatValue('000042', 'string')).toBe('42')
    expect(type.formatValue('000000', 'string')).toBe('')
    expect(() => type.validateValue('000042')).not.toThrow()
    expect(() => type.validateValue('0000042')).toThrow()
  })

  it('normalizes nullable-only EDM constraints like OpenUI5', () => {
    for (const edmType of ['Boolean', 'Byte', 'Date', 'Double', 'Guid', 'Int16', 'Int32', 'Int64', 'SByte', 'Single'] as const) {
      const constrained = createODataV4PropertyType(`Edm.${edmType}`, undefined, {
        nullable: 'false',
        precision: 3,
        minimum: '2',
        maxLength: 4,
      })
      const nullable = createODataV4PropertyType(`Edm.${edmType}`, undefined, { nullable: true, precision: 3 })

      expect(constrained.getConstraints()).toEqual({ nullable: false })
      expect(nullable.getConstraints()).toEqual({})
    }

    expect(createODataV4PropertyType('Edm.Stream', undefined, { nullable: false, maxLength: 4 }).getConstraints()).toEqual({ nullable: false })
    expect(createODataV4PropertyType('Edm.Stream', undefined, { nullable: 'false' }).getConstraints()).toEqual({})
  })

  it('normalizes Decimal facets like the pinned OpenUI5 type', () => {
    const constrained = createODataV4PropertyType('Edm.Decimal', undefined, {
      precision: '8',
      scale: '2',
      nullable: 'false',
      minimum: '10.00',
      minimumExclusive: 'true',
      maximum: '100.0',
      maximumExclusive: false,
      maxLength: 3,
    })
    const invalid = createODataV4PropertyType('Edm.Decimal', undefined, {
      precision: '3',
      scale: '4',
      minimum: 'not-a-number',
      minimumExclusive: 'false',
      maximumExclusive: 'false',
    })

    expect(constrained.getConstraints()).toEqual({
      precision: 8,
      scale: 2,
      nullable: false,
      minimum: '10.00',
      minimumExclusive: true,
      maximum: '100.0',
    })
    expect(invalid.getConstraints()).toEqual({ precision: 3, scale: Number.POSITIVE_INFINITY })
  })

  it('formats canonical OData decimal values before applying the user locale', () => {
    const type = createODataV4PropertyType('Edm.Decimal', { locale: 'de-DE' }, { precision: 8, scale: 2 })

    expect(type.formatValue('1234.5', 'string')).toBe('1.234,50')
    expect(type.parseValue('1.234,50', 'string')).toBe('1234.50')
    expect(() => type.validateValue('1234.50')).not.toThrow()
  })

  it('honors custom Decimal separators when formatting and parsing', () => {
    const custom = createODataV4PropertyType('Edm.Decimal', {
      locale: 'en-US',
      groupingSeparator: '_',
      decimalSeparator: ':',
    }, { precision: 8, scale: 2 })

    expect(custom.formatValue('1234.5', 'string')).toBe('1_234:50')
    expect(custom.parseValue('1_234:50', 'string')).toBe('1234.50')
  })

  it('rejects a Decimal with one grouping separator in the wrong position', () => {
    const localized = createODataV4PropertyType('Edm.Decimal', { locale: 'en-US' })

    expect(() => localized.parseValue('1,00', 'string')).toThrow()
  })

  it('keeps large decimal model strings exact while formatting variable scale', () => {
    const type = createODataV4PropertyType('Edm.Decimal', { locale: 'de-DE' }, { precision: 28, scale: 'variable' })

    expect(type.formatValue('12345678901234567890.1234000', 'string')).toBe('12.345.678.901.234.567.890,1234')
    expect(() => type.validateValue('12345678901234567890.1234')).not.toThrow()
  })

  it('applies SAP Decimal precision rules for variable and floating scales', () => {
    const variable = createODataV4PropertyType('Edm.Decimal', undefined, { precision: 3, scale: 'variable' })
    const floating = createODataV4PropertyType('Edm.Decimal', undefined, { precision: 3, scale: 'floating' })

    for (const value of ['123', '1.23', '12.3', '0.12'])
      expect(() => variable.validateValue(value)).not.toThrow()
    for (const value of ['1230', '1.234', '12.34', '0.123'])
      expect(() => variable.validateValue(value)).toThrow()

    for (const value of ['1230', '1.23', '12.3', '0.123', '0.0012300'])
      expect(() => floating.validateValue(value)).not.toThrow()
    for (const value of ['1234', '1.234', '12.34', '0.001234'])
      expect(() => floating.validateValue(value)).toThrow()
  })

  it('uses scale zero by default and keeps large Int64 strings exact', () => {
    const decimal = createODataV4PropertyType('Edm.Decimal', { locale: 'en-US' })
    const int64 = createODataV4PropertyType('Edm.Int64', { locale: 'en-US' })

    expect(decimal.formatValue('12.75', 'string')).toBe('13')
    expect(int64.formatValue('9223372036854775807', 'string')).toBe('9,223,372,036,854,775,807')
    expect(int64.formatValue('9223372036854775807', 'any')).toBe('9223372036854775807')
    expect(int64.formatValue('9007199254740991', 'float')).toBe(9007199254740991)
    expect(() => int64.formatValue('9007199254740992', 'float')).toThrow('supported JavaScript number precision')
    expect(() => int64.formatValue('-9007199254740992', 'int')).toThrow('supported JavaScript number precision')
  })

  it('formats Edm.Date objects as local midnight with the UTC calendar date', () => {
    const type = createODataV4PropertyType('Edm.Date')
    const fromModel = type.formatValue('2026-10-16', 'object') as Date
    const fromUtcDate = type.formatValue(new Date(Date.UTC(2026, 9, 16, 23)), 'object') as Date

    for (const date of [fromModel, fromUtcDate]) {
      expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 9, 16])
      expect([date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds()]).toEqual([0, 0, 0, 0])
    }
  })

  it('validates DateTimeOffset timezone and precision using V4 model semantics', () => {
    const defaultPrecision = createODataV4PropertyType('Edm.DateTimeOffset')
    const precise = createODataV4PropertyType('Edm.DateTimeOffset', undefined, { precision: 5 })

    expect(defaultPrecision.getConstraints()).toEqual({ V4: true })
    expect(() => defaultPrecision.validateValue('2026-10-13T12:34Z')).not.toThrow()
    expect(() => defaultPrecision.validateValue('2026-10-13T12:34:56+14:00')).not.toThrow()
    expect(() => defaultPrecision.validateValue('2026-10-13T12:34:56')).toThrow()
    expect(() => defaultPrecision.validateValue('2026-10-13T12:34:56.1Z')).toThrow()
    expect(() => defaultPrecision.validateValue('2026-10-13T12:34:56+14:01')).toThrow()
    expect(() => defaultPrecision.validateValue('2026-13-13T12:34:56Z')).toThrow()
    expect(() => precise.validateValue('2026-10-13T12:34:56.12345Z')).not.toThrow()
    expect(() => precise.validateValue('2026-10-13T12:34:56.123456Z')).toThrow()
  })

  it('serializes DateTimeOffset Date values at the declared fractional precision', () => {
    const noFraction = createODataV4PropertyType('Edm.DateTimeOffset')
    const precise = createODataV4PropertyType('Edm.DateTimeOffset', undefined, { precision: 5 })
    const date = new Date('2026-10-13T12:34:56.123Z')

    expect(noFraction.getModelFormat().format(date)).toBe('2026-10-13T12:34:56Z')
    expect(precise.getModelFormat().format(date)).toBe('2026-10-13T12:34:56.12300Z')
  })

  it('formats DateTimeOffset in local time unless UTC is explicitly requested', () => {
    const local = createODataV4PropertyType('Edm.DateTimeOffset', { pattern: 'HH:mm' })
    const utc = createODataV4PropertyType('Edm.DateTimeOffset', { pattern: 'HH:mm', UTC: true })
    const value = '2024-01-01T00:00:00Z'
    const localDate = new Date(value)

    expect(local.formatValue(value, 'string')).toBe(`${String(localDate.getHours()).padStart(2, '0')}:${String(localDate.getMinutes()).padStart(2, '0')}`)
    expect(utc.formatValue(value, 'string')).toBe('00:00')
  })

  it('normalizes DateTimeOffset and TimeOfDay constraints like OpenUI5', () => {
    const defaultOffset = createODataV4PropertyType('Edm.DateTimeOffset', undefined, { nullable: true, precision: 0 })
    const invalidOffset = createODataV4PropertyType('Edm.DateTimeOffset', undefined, { nullable: true, precision: 13 })
    const legacyFalseOffset = createODataV4PropertyType('Edm.DateTimeOffset', undefined, { nullable: 'false' })
    const requiredOffset = createODataV4PropertyType('Edm.DateTimeOffset', undefined, { nullable: false, precision: 3 })
    const defaultTime = createODataV4PropertyType('Edm.TimeOfDay', undefined, { nullable: true, precision: 0 })
    const invalidTime = createODataV4PropertyType('Edm.TimeOfDay', undefined, { nullable: false, precision: 13 })
    const stringNullableTime = createODataV4PropertyType('Edm.TimeOfDay', undefined, { nullable: 'false' })
    const preciseTime = createODataV4PropertyType('Edm.TimeOfDay', undefined, { nullable: false, precision: 5 })

    expect(defaultOffset.getConstraints()).toEqual({ V4: true })
    expect(invalidOffset.getConstraints()).toEqual({ V4: true })
    expect(legacyFalseOffset.getConstraints()).toEqual({ nullable: false, V4: true })
    expect(requiredOffset.getConstraints()).toEqual({ nullable: false, precision: 3, V4: true })
    expect(defaultTime.getConstraints()).toEqual({})
    expect(invalidTime.getConstraints()).toEqual({ nullable: false })
    expect(stringNullableTime.getConstraints()).toEqual({})
    expect(preciseTime.getConstraints()).toEqual({ nullable: false, precision: 5 })
  })

  it('maps TimeOfDay localized values and preserves metadata precision', () => {
    const type = createODataV4PropertyType(
      'Edm.TimeOfDay',
      { locale: 'en-US', pattern: 'h:mm:ss.SSS a' },
      { precision: 5 },
    )

    expect(type.parseValue('1:53:49.123 PM', 'string')).toBe('13:53:49.12300')
    expect(type.formatValue('13:53:49.12300', 'string')).toBe('1:53:49.123 PM')
    expect(type.getModelFormat().parse('1:53:49.123 PM')).toBe('13:53:49.12300')
  })

  it('matches TimeOfDay nullable, optional-seconds, and fractional-precision constraints', () => {
    const defaultType = createODataV4PropertyType('Edm.TimeOfDay')
    const preciseType = createODataV4PropertyType('Edm.TimeOfDay', undefined, { nullable: false, precision: 5 })

    expect(() => defaultType.validateValue('23:59:59.1')).toThrow('Illegal sap.ui.model.odata.type.TimeOfDay value')
    expect(() => preciseType.validateValue('23:59')).not.toThrow()
    expect(() => preciseType.validateValue('23:59:59.12345')).not.toThrow()
    expect(() => preciseType.validateValue('23:59:59.123456')).toThrow('Illegal sap.ui.model.odata.type.TimeOfDay value')
    expect(() => preciseType.validateValue(null)).toThrow('Illegal sap.ui.model.odata.type.TimeOfDay value')
    expect(() => preciseType.validateValue('24:00:00')).toThrow('Illegal sap.ui.model.odata.type.TimeOfDay value')
  })

  it('keeps the technical any representation lossless and rejects unsupported targets', () => {
    const type = createODataV4PropertyType('Edm.TimeOfDay')

    expect(type.formatValue('not-a-time', 'any')).toBe('not-a-time')
    expect(() => type.formatValue('13:53:49', 'int')).toThrow('Don\'t know how to format sap.ui.model.odata.type.TimeOfDay to int')
    expect(() => type.formatValue('13:53', 'string')).toThrow('Illegal sap.ui.model.odata.type.TimeOfDay value')
  })

  it('accepts Date objects only through the object source type', () => {
    const type = createODataV4PropertyType('Edm.TimeOfDay', { pattern: 'HH:mm:ss' }, { precision: 3 })
    const localTime = new Date(1970, 0, 1, 13, 53, 49, 123)

    expect(type.parseValue(localTime, 'object')).toBe('13:53:49.123')
    expect(() => type.parseValue(localTime, 'string')).toThrow('Enter a valid time')
    expect(() => type.parseValue(1, 'int')).toThrow('Don\'t know how to parse sap.ui.model.odata.type.TimeOfDay from int')
  })

  it('formats TimeOfDay objects in local time and drops fractional seconds like OpenUI5', () => {
    const type = createODataV4PropertyType('Edm.TimeOfDay', { pattern: 'HH:mm:ss.SSS' }, { precision: 7 })
    const localTime = type.formatValue('13:53:49.1234567', 'object') as Date

    expect([
      localTime.getFullYear(),
      localTime.getMonth(),
      localTime.getDate(),
      localTime.getHours(),
      localTime.getMinutes(),
      localTime.getSeconds(),
      localTime.getMilliseconds(),
    ]).toEqual([1970, 0, 1, 13, 53, 49, 0])
    expect(type.parseValue(localTime, 'object')).toBe('13:53:49.0000000')
  })
})
