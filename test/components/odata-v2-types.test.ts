import type { ODataV2PropertyType } from '../../src'
import { describe, expect, it, vi } from 'vitest'
import { createODataV2Model, createODataV2PropertyType, ODataV2EdmType } from '../../src'

const metadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" xmlns:sap="http://www.sap.com/Protocols/SAPData" Version="1.0">
  <edmx:DataServices m:DataServiceVersion="2.0">
    <Schema xmlns="http://schemas.microsoft.com/ado/2006/04/edm" Namespace="Example">
      <ComplexType Name="Details">
        <Property Name="Reference" Type="Edm.String" MaxLength="5" />
      </ComplexType>
      <EntityType Name="Product">
        <Key><PropertyRef Name="ID" /></Key>
        <Property Name="ID" Type="Edm.Int32" Nullable="false" />
        <Property Name="Amount" Type="Edm.Decimal" Nullable="false" Precision="8" Scale="2" />
        <Property Name="Code" Type="Edm.String" MaxLength="12" />
        <Property Name="Details" Type="Example.Details" />
        <Property Name="CreatedAt" Type="Edm.DateTime" Precision="7" />
        <Property Name="CreatedOn" Type="Edm.DateTime" sap:display-format="Date" />
        <Property Name="Clock" Type="Edm.Time" Precision="3" />
      </EntityType>
      <EntityContainer Name="Container" m:IsDefaultEntityContainer="true">
        <EntitySet Name="Products" EntityType="Example.Product" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

function createModel(fetcher = vi.fn(async (input: RequestInfo | URL) => {
  if (String(input).includes('$metadata'))
    return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
  return new Response('', { status: 204 })
})) {
  return {
    fetcher,
    model: createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
  }
}

describe('oData V2 metadata primitive types', () => {
  it('maps V2 EDM aliases and applies numeric/string facets', () => {
    const aliases: Array<[string, string]> = [
      ['Edm.Boolean', 'Boolean'],
      ['Edm.Byte', 'Byte'],
      ['Edm.Date', 'Date'],
      ['Edm.DateTime', 'DateTime'],
      ['Edm.DateTimeOffset', 'DateTimeOffset'],
      ['Edm.Decimal', 'Decimal'],
      ['Edm.Double', 'Double'],
      ['Edm.Float', 'Single'],
      ['Edm.Guid', 'Guid'],
      ['Edm.Int16', 'Int16'],
      ['Edm.Int32', 'Int32'],
      ['Edm.Int64', 'Int64'],
      ['Edm.SByte', 'SByte'],
      ['Edm.Single', 'Single'],
      ['Edm.Stream', 'Stream'],
      ['Edm.String', 'String'],
      ['Edm.Time', 'Time'],
      ['Edm.TimeOfDay', 'TimeOfDay'],
    ]
    for (const [edmType, ui5Type] of aliases)
      expect(createODataV2PropertyType(edmType).getName()).toBe(`sap.ui.model.odata.type.${ui5Type}`)

    const single = createODataV2PropertyType('Edm.Float')
    const amount = createODataV2PropertyType('Edm.Decimal', { locale: 'en-US' }, { nullable: false, precision: 8, scale: 2 })
    const code = createODataV2PropertyType('Edm.String', undefined, { maxLength: 12 })

    expect(single.getName()).toBe('sap.ui.model.odata.type.Single')
    expect(amount).toBeInstanceOf(ODataV2EdmType)
    expect(amount.getConstraints()).toEqual({ nullable: false, precision: 8, scale: 2 })
    expect(amount.formatValue('1234.5', 'string')).toBe('1,234.50')
    expect(() => amount.validateValue(null)).toThrow()
    expect(code.getConstraints()).toEqual({ maxLength: 12 })
    expect(() => code.validateValue('a string that is too long')).toThrow()
    expect(createODataV2PropertyType('Edm.Binary').getName()).toBe('sap.ui.model.odata.type.Raw')
    expect(createODataV2PropertyType('Edm.Unknown').getName()).toBe('sap.ui.model.odata.type.Raw')
  })

  it('honors custom Decimal separators when formatting and parsing', () => {
    const custom = createODataV2PropertyType('Edm.Decimal', {
      locale: 'en-US',
      groupingSeparator: '_',
      decimalSeparator: ':',
    }, { precision: 8, scale: 2 })

    expect(custom.formatValue('1234.5', 'string')).toBe('1_234:50')
    expect(custom.parseValue('1_234:50', 'string')).toBe('1234.50')
  })

  it('rejects a V2 Decimal with one grouping separator in the wrong position', () => {
    const localized = createODataV2PropertyType('Edm.Decimal', { locale: 'en-US' })

    expect(() => localized.parseValue('1,00', 'string')).toThrow()
  })

  it('normalizes V2 Decimal constraints like OpenUI5', () => {
    const decimal = createODataV2PropertyType('Edm.Decimal', undefined, {
      precision: '8',
      scale: '2',
      nullable: 'false',
      minimum: '-1.25',
      maximum: '10.00',
      minimumExclusive: 'true',
      maximumExclusive: 'false',
    })
    const variable = createODataV2PropertyType('Edm.Decimal', undefined, { precision: '4', scale: 'variable' })
    const floating = createODataV2PropertyType('Edm.Decimal', undefined, { precision: 5, scale: 'floating' })
    const inconsistent = createODataV2PropertyType('Edm.Decimal', undefined, { precision: 2, scale: 3 })
    const invalid = createODataV2PropertyType('Edm.Decimal', undefined, {
      precision: 'invalid',
      scale: 'invalid',
      minimum: '1e3',
      maximumExclusive: 'false',
    })

    expect(decimal.getConstraints()).toEqual({
      precision: 8,
      scale: 2,
      nullable: false,
      minimum: '-1.25',
      maximum: '10.00',
      minimumExclusive: true,
    })
    expect(variable.getConstraints()).toEqual({ precision: 4, scale: Number.POSITIVE_INFINITY })
    expect(floating.getConstraints()).toEqual({ precision: 5, scale: Number.POSITIVE_INFINITY })
    expect(inconsistent.getConstraints()).toEqual({ precision: 2, scale: Number.POSITIVE_INFINITY })
    expect(invalid.getConstraints()).toEqual({})
  })

  it('uses SAP GUID parsing and nullability for V2 metadata', () => {
    const type = createODataV2PropertyType('Edm.Guid', undefined, { nullable: 'false' })
    const guid = '0050568d-393C-1ed4-9D97-E65F0F3FCC23'

    expect(type.getConstraints()).toEqual({ nullable: false })
    expect(type.parseValue('0050568d393C1ed49D97E65F0F3FCC23', 'string')).toBe(guid)
    expect(() => type.validateValue(guid)).not.toThrow()
    expect(() => type.validateValue(null)).toThrow()
    expect(() => type.validateValue('invalid')).toThrow('valid GUID')
  })

  it('uses Raw fallback semantics for V2 Binary and unknown EDM types', () => {
    const binary = createODataV2PropertyType('Edm.Binary')
    const unknown = createODataV2PropertyType('Edm.Unknown', { locale: 'de-DE' }, { nullable: false })

    for (const type of [binary, unknown]) {
      expect(type.getName()).toBe('sap.ui.model.odata.type.Raw')
      expect(type.getFormatOptions()).toBeUndefined()
      expect(type.getConstraints()).toEqual({})
      expect(type.formatValue('raw', 'any')).toBe('raw')
      expect(() => type.formatValue('raw', 'string')).toThrow('Type \'sap.ui.model.odata.type.Raw\' does not support formatting')
      expect(() => type.parseValue('raw', 'string')).toThrow('Type \'sap.ui.model.odata.type.Raw\' does not support parsing')
      expect(() => type.validateValue('raw')).toThrow('Type \'sap.ui.model.odata.type.Raw\' does not support validating')
    }
  })

  it('normalizes V2 Boolean nullability like OpenUI5', () => {
    const notNullable = createODataV2PropertyType('Edm.Boolean', undefined, { nullable: 'false' })
    const nullable = createODataV2PropertyType('Edm.Boolean', undefined, { nullable: 'true' })

    expect(notNullable.getConstraints()).toEqual({ nullable: false })
    expect(() => notNullable.validateValue(false)).not.toThrow()
    expect(() => notNullable.validateValue(null)).toThrow()
    expect(nullable.getConstraints()).toEqual({})
    expect(() => nullable.validateValue(null)).not.toThrow()
  })

  it('keeps only nullability constraints for V2 numeric primitive types', () => {
    for (const edmType of ['Edm.Byte', 'Edm.Int16', 'Edm.Int32', 'Edm.Int64', 'Edm.SByte', 'Edm.Single', 'Edm.Double']) {
      const type = createODataV2PropertyType(edmType, undefined, {
        nullable: 'false',
        precision: 4,
        scale: 2,
        maxLength: 8,
        minimum: '1',
      })

      expect(type.getConstraints(), edmType).toEqual({ nullable: false })
      expect(() => type.validateValue(null), edmType).toThrow()
    }
  })

  it('uses the V2 Stream type semantics instead of the Raw fallback', () => {
    const type = createODataV2PropertyType('Edm.Stream')
    const notNullable = createODataV2PropertyType('Edm.Stream', undefined, { nullable: false, precision: 3 })
    const stringFalse = createODataV2PropertyType('Edm.Stream', undefined, { nullable: 'false' })

    expect(type.getName()).toBe('sap.ui.model.odata.type.Stream')
    expect(type.formatValue('/Products(1)/Photo', 'string')).toBe('/Products(1)/Photo')
    expect(() => type.parseValue('/Products(1)/Photo', 'string')).toThrow('does not support parsing')
    expect(() => type.validateValue('/Products(1)/Photo')).toThrow('does not support validating')
    expect(notNullable.getConstraints()).toEqual({ nullable: false })
    expect(stringFalse.getConstraints()).toEqual({})
  })

  it('normalizes V2 string digit-sequence facets before exposing the type', () => {
    const type = createODataV2PropertyType('Edm.String', undefined, {
      nullable: 'false',
      maxLength: '6',
      isDigitSequence: 'true',
      fixedLength: true,
      unicode: false,
    })

    expect(type.getConstraints()).toEqual({ maxLength: 6, isDigitSequence: true, nullable: false })
    expect(type.parseValue('42', 'string')).toBe('000042')
    expect(type.formatValue('000042', 'string')).toBe('42')
  })

  it('ignores unsupported V2 String constraints like OpenUI5', () => {
    const type = createODataV2PropertyType('Edm.String', undefined, {
      maxLength: 0,
      fixedLength: true,
      unicode: false,
      isDigitSequence: 'false',
      nullable: 'true',
    })

    expect(type.getConstraints()).toEqual({})
  })

  it('formats V2 DateTime in local time unless UTC is explicitly requested', () => {
    const local = createODataV2PropertyType('Edm.DateTime', { pattern: 'HH:mm' })
    const utc = createODataV2PropertyType('Edm.DateTime', { pattern: 'HH:mm', UTC: true })
    const date = new Date(Date.UTC(2024, 0, 1))

    expect(local.formatValue(date, 'string')).toBe(`${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`)
    expect(utc.formatValue(date, 'string')).toBe('00:00')
  })

  it('preserves V2 DateTime values for any and object targets like OpenUI5', () => {
    const timestamp = createODataV2PropertyType('Edm.DateTime')
    const dateOnly = createODataV2PropertyType('Edm.DateTime', undefined, { displayFormat: 'Date' })
    const value = new Date(Date.UTC(2026, 9, 16, 23))

    expect(timestamp.formatValue(value, 'any')).toBe(value)
    expect(timestamp.formatValue(value, 'object')).toBe(value)
    expect(dateOnly.formatValue(value, 'any')).toBe(value)

    const dateObject = dateOnly.formatValue(value, 'object') as Date
    expect([dateObject.getFullYear(), dateObject.getMonth(), dateObject.getDate()]).toEqual([2026, 9, 16])
    expect([dateObject.getHours(), dateObject.getMinutes(), dateObject.getSeconds(), dateObject.getMilliseconds()]).toEqual([0, 0, 0, 0])
    expect(timestamp.formatValue(null, 'any')).toBeNull()
  })

  it('requires Date model values for V2 DateTime string formatting and validation', () => {
    const dateTime = createODataV2PropertyType('Edm.DateTime')
    const value = new Date(Date.UTC(2026, 9, 16, 12, 30))

    expect(() => dateTime.formatValue('2026-10-16T12:30:00.000Z', 'string')).toThrow('Illegal sap.ui.model.odata.type.DateTime value')
    expect(() => dateTime.validateValue('2026-10-16T12:30:00.000Z')).toThrow('Illegal sap.ui.model.odata.type.DateTime value')
    expect(() => dateTime.formatValue(value, 'string')).not.toThrow()
    expect(() => dateTime.validateValue(value)).not.toThrow()
    expect(() => dateTime.validateValue(null)).not.toThrow()
  })

  it('formats a V2 DateTimeOffset object from UTC fields and drops milliseconds like OpenUI5', () => {
    const dateTimeOffset = createODataV2PropertyType('Edm.DateTimeOffset')
    const value = new Date(Date.UTC(2026, 9, 16, 12, 34, 56, 789))
    const formatted = dateTimeOffset.formatValue(value, 'object') as Date

    expect(formatted).not.toBe(value)
    expect([formatted.getFullYear(), formatted.getMonth(), formatted.getDate(), formatted.getHours(), formatted.getMinutes(), formatted.getSeconds(), formatted.getMilliseconds()])
      .toEqual([2026, 9, 16, 12, 34, 56, 0])
    expect(value.getUTCMilliseconds()).toBe(789)
  })

  it('normalizes V2 DateTimeOffset constraints like OpenUI5', () => {
    const constrained = createODataV2PropertyType('Edm.DateTimeOffset', undefined, {
      nullable: 'false',
      precision: 3,
      fixedLength: true,
      unicode: false,
    })
    const stringPrecision = createODataV2PropertyType('Edm.DateTimeOffset', undefined, { precision: '3' })
    const zeroPrecision = createODataV2PropertyType('Edm.DateTimeOffset', undefined, { precision: 0 })
    const invalidPrecision = createODataV2PropertyType('Edm.DateTimeOffset', undefined, { precision: 13 })
    const v4 = createODataV2PropertyType('Edm.DateTimeOffset', undefined, { V4: true, precision: 7 })

    expect(constrained.getConstraints()).toEqual({ nullable: false, precision: 3 })
    expect(stringPrecision.getConstraints()).toEqual({})
    expect(zeroPrecision.getConstraints()).toEqual({})
    expect(invalidPrecision.getConstraints()).toEqual({})
    expect(v4.getConstraints()).toEqual({ precision: 7, V4: true })
    expect(() => constrained.validateValue(null)).toThrow()
    expect(() => constrained.validateValue(new Date(2026, 9, 16))).not.toThrow()
    expect(() => constrained.validateValue('2026-10-16T12:30:00Z')).toThrow('Illegal sap.ui.model.odata.type.DateTimeOffset value')
    expect(() => v4.validateValue('2026-10-16T12:30:00.1234567Z')).not.toThrow()
  })

  it('uses V2 DateTime/date-only model values and Edm.Time objects', () => {
    const timestamp = createODataV2PropertyType('Edm.DateTime')
    const dateOnly = createODataV2PropertyType('Edm.DateTime', { pattern: 'yyyy-MM-dd' }, { displayFormat: 'Date' })
    const clock = createODataV2PropertyType('Edm.Time', { locale: 'en-GB', pattern: 'HH:mm:ss.SSS' })
    const timeValue = { __edmType: 'Edm.Time' as const, ms: 3_723_004 }

    expect(timestamp.getName()).toBe('sap.ui.model.odata.type.DateTime')
    expect(timestamp.getModelFormat().format('/Date(0)/')).toEqual(new Date(0))
    expect(timestamp.parseValue(new Date(0), 'object')).toEqual(new Date(0))
    expect(dateOnly.getName()).toBe('sap.ui.model.odata.type.DateTime')
    expect(dateOnly.getConstraints()).toEqual({ displayFormat: 'Date' })
    expect(dateOnly.parseValue(new Date(Date.UTC(2026, 9, 12)), 'object')).toEqual(new Date(Date.UTC(2026, 9, 12)))
    expect(clock.getName()).toBe('sap.ui.model.odata.type.Time')
    expect(clock.getModelFormat().format('PT1H2M3.004S')).toEqual(timeValue)
    expect(clock.getModelFormat().parse(timeValue)).toEqual(new Date(timeValue.ms))
    expect(clock.formatValue(timeValue, 'string')).toBe('01:02:03.004')
    expect(clock.formatValue(undefined, 'string')).toBeNull()
    expect(clock.parseValue('01:02:03.004', 'string')).toEqual(timeValue)
    expect(() => clock.validateValue({ __edmType: 'Edm.Time', ms: 86_400_000 })).not.toThrow()
    expect(clock.formatValue({ __edmType: 'Edm.Time', ms: 86_400_000 }, 'string')).toBe('00:00:00.000')
    expect(() => clock.formatValue(timeValue, 'object')).toThrow('Don\'t know how to format')
    expect(() => clock.formatValue('PT1H2M3S', 'string')).toThrow('Illegal sap.ui.model.odata.type.Time value')
    expect(() => clock.parseValue(timeValue, 'object')).toThrow('Don\'t know how to parse')
    expect(() => clock.validateValue({ ms: 3_723_004 })).toThrow('Illegal sap.ui.model.odata.type.Time value')
  })

  it('exposes only OpenUI5-supported V2 Time constraints', () => {
    const time = createODataV2PropertyType('Edm.Time', undefined, { nullable: 'false', precision: 0 })

    expect(time.getConstraints()).toEqual({ nullable: false })
    expect(() => time.validateValue(null)).toThrow()
    expect(() => time.validateValue({ __edmType: 'Edm.Time', ms: 1_234 })).not.toThrow()
    expect(() => time.formatValue({ __edmType: 'Edm.Time', ms: 1_234 }, 'string')).not.toThrow()
  })

  it('normalizes V2 DateTime constraints like OpenUI5 and ignores precision', () => {
    const dateOnly = createODataV2PropertyType('Edm.DateTime', undefined, {
      nullable: false,
      precision: 7,
      displayFormat: 'Date',
    })
    const timestamp = createODataV2PropertyType('Edm.DateTime', undefined, { precision: 7 })

    expect(dateOnly.getConstraints()).toEqual({ displayFormat: 'Date', nullable: false })
    expect(timestamp.getConstraints()).toEqual({})
  })

  it('infers V2 binding types from service metadata and reports readiness', async () => {
    const { model, fetcher } = createModel()
    const context = model.createContext('/Products(42)', {
      Amount: '12.34',
      Code: 'AB-42',
      Details: { Reference: 'R-42' },
      CreatedOn: new Date(Date.UTC(2026, 9, 12)),
      Clock: { __edmType: 'Edm.Time', ms: 3_723_004 },
    })
    const amount = model.bindProperty('Amount', context)
    const code = model.bindProperty('Code', context)
    const reference = model.bindProperty('Details/Reference', context)
    const createdOn = model.bindProperty('CreatedOn', context)
    const clock = model.bindProperty('Clock', context)

    expect(amount.typeLoading.value).toBe(true)
    await Promise.all([amount.typeReady, code.typeReady, reference.typeReady, createdOn.typeReady, clock.typeReady])

    expect(amount.typeError.value).toBeUndefined()
    const inferredAmount = amount.getType() as ODataV2PropertyType
    const inferredCode = code.getType() as ODataV2PropertyType
    const inferredReference = reference.getType() as ODataV2PropertyType
    const inferredCreatedOn = createdOn.getType() as ODataV2PropertyType
    const inferredClock = clock.getType() as ODataV2PropertyType
    expect(inferredAmount).toBeInstanceOf(ODataV2EdmType)
    expect(inferredAmount.getName()).toBe('sap.ui.model.odata.type.Decimal')
    expect(inferredAmount.getConstraints()).toEqual({ nullable: false, precision: 8, scale: 2 })
    expect(amount.getExternalValue()).toBe(new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(12.34))
    expect(inferredCode.getConstraints()).toEqual({ maxLength: 12 })
    expect(inferredReference.getName()).toBe('sap.ui.model.odata.type.String')
    expect(inferredReference.getConstraints()).toEqual({ maxLength: 5 })
    expect(inferredCreatedOn.getConstraints()).toEqual({ displayFormat: 'Date' })
    expect(inferredClock.getName()).toBe('sap.ui.model.odata.type.Time')
    expect(fetcher).toHaveBeenCalledTimes(1)

    amount.destroy()
    code.destroy()
    reference.destroy()
    createdOn.destroy()
    clock.destroy()
  })

  it('keeps explicit property types and lets a later explicit type replace inference', async () => {
    const { model, fetcher } = createModel()
    const explicit = createODataV2PropertyType('Edm.String')
    const context = model.createContext('/Products(42)', { Amount: '12.34', Code: 'AB-42' })
    const explicitlyTyped = model.bindProperty('Code', context, { type: explicit })

    await explicitlyTyped.typeReady
    expect(explicitlyTyped.getType()).toBe(explicit)
    expect(fetcher).not.toHaveBeenCalled()

    const inferredThenOverridden = model.bindProperty('Amount', context)
    inferredThenOverridden.setType(explicit)
    await inferredThenOverridden.typeReady
    expect(inferredThenOverridden.getType()).toBe(explicit)
    expect(fetcher).toHaveBeenCalledTimes(1)

    explicitlyTyped.destroy()
    inferredThenOverridden.destroy()
  })

  it('surfaces V2 metadata lookup failures on automatic bindings', async () => {
    const fetcher = vi.fn(async () => new Response('metadata unavailable', { status: 503 }))
    const model = createODataV2Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const context = model.createContext('/Products(42)', { Amount: '12.34' })
    const binding = model.bindProperty('Amount', context)

    await binding.typeReady

    expect(binding.typeLoading.value).toBe(false)
    expect(binding.typeError.value?.message).toContain('503')
    binding.destroy()
  })

  it('serializes V2 Date and Time model values using their JSON wire format', async () => {
    const requests: RequestInit[] = []
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {})
      return new Response(null, { status: 204 })
    })
    const model = createODataV2Model({
      serviceUrl: 'https://example.test/odata',
      tokenHandling: false,
      useBatch: false,
      fetch: fetcher,
    })

    await model.update('/Products(42)', {
      CreatedAt: new Date(0),
      Clock: { __edmType: 'Edm.Time', ms: 3_723_004 },
      Nested: { Date: new Date(1_000) },
    }, { groupId: '$direct' })

    expect(JSON.parse(String(requests[0]?.body))).toEqual({
      CreatedAt: '/Date(0)/',
      Clock: 'PT1H2M3.004S',
      Nested: { Date: '/Date(1000)/' },
    })
  })
})
