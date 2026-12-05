import { describe, expect, it, vi } from 'vitest'
import { createODataV4Model, createODataV4PropertyType, ODataV4EdmType } from '../../src'

const metadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Example" Alias="Demo" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <TypeDefinition Name="ProductCode" UnderlyingType="Edm.String" MaxLength="8" />
      <EntityType Name="Product">
        <Key><PropertyRef Name="ID" /></Key>
        <Property Name="ID" Type="Edm.Int32" Nullable="false" />
        <Property Name="Amount" Type="Edm.Decimal" Nullable="false" Precision="8" Scale="2" />
        <Property Name="Code" Type="Demo.ProductCode" />
        <Property Name="Duration" Type="Edm.Duration" Nullable="false" />
        <Property Name="Location" Type="Edm.GeographyPoint" Nullable="false" />
        <Property Name="Digits" Type="Edm.String" MaxLength="6">
          <Annotation Term="com.sap.vocabularies.Common.v1.IsDigitSequence" Bool="true" />
        </Property>
        <Property Name="Clock" Type="Edm.TimeOfDay" Precision="3" />
        <Property Name="Tags" Type="Collection(Edm.String)" />
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="Products" EntityType="Example.Product" />
      </EntityContainer>
      <Annotations Target="Example.Product/Amount">
        <Annotation Term="Org.OData.Validation.V1.Minimum" Decimal="0.50">
          <Annotation Term="Org.OData.Validation.V1.Exclusive" Bool="true" />
        </Annotation>
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

function externalAnnotations(maximum: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.test/vocabularies/validation.xml">
    <edmx:Include Namespace="Example" Alias="Sales" />
    <edmx:Include Namespace="Org.OData.Validation.V1" Alias="Validation" />
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="Example.Annotations" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <Annotations Target="Sales.Product/Amount">
        <Annotation Term="Validation.Maximum" Decimal="${maximum}" />
      </Annotations>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`
}

const referencedServiceMetadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="../shared/$metadata">
    <edmx:Include Namespace="Shared" Alias="SharedTypes" />
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="Example" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Product">
        <Key><PropertyRef Name="ID" /></Key>
        <Property Name="ID" Type="Edm.Int32" Nullable="false" />
        <Property Name="Amount" Type="SharedTypes.Amount" Nullable="false" />
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="Products" EntityType="Example.Product" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

const referencedSharedMetadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="../types/$metadata">
    <edmx:Include Namespace="More" Alias="MoreTypes" />
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="Shared" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <TypeDefinition Name="Amount" UnderlyingType="MoreTypes.AmountBase" />
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

const referencedMoreMetadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="More" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <TypeDefinition Name="AmountBase" UnderlyingType="Edm.Decimal" Precision="5" Scale="2" />
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

const referencedEnumServiceMetadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="../shared/$metadata">
    <edmx:Include Namespace="Shared" Alias="Types" />
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="Example" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Product">
        <Key><PropertyRef Name="Category" /></Key>
        <Property Name="Category" Type="Types.Category" Nullable="false" />
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="Products" EntityType="Example.Product" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

const referencedEnumMetadata = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Shared" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="Category"><Member Name="Hardware" Value="0" /></EnumType>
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
    model: createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher }),
  }
}

describe('oData V4 metadata primitive types', () => {
  it('provides SAP getUI5Type/requestUI5Type semantics with metadata caching', async () => {
    const { model, fetcher } = createModel()
    const metaModel = model.getMetaModel()

    expect(() => metaModel.getUI5Type('/Products(42)/Amount')).toThrow('Result pending')
    const amount = await metaModel.requestUI5Type('/Products(42)/Amount')
    const sameAmount = await metaModel.requestUI5Type('/Products(43)/Amount')

    expect(amount).toBeInstanceOf(ODataV4EdmType)
    expect(amount.edmType).toBe('Decimal')
    expect(amount.getConstraints()).toEqual({ nullable: false, precision: 8, scale: 2, minimum: '0.50', minimumExclusive: true })
    expect(() => amount.validateValue('0.50')).toThrow('Enter a value greater than 0.50')
    expect(() => amount.validateValue('0.51')).not.toThrow()
    expect(metaModel.getUI5Type('/Products(42)/Amount')).toBe(amount)
    expect(sameAmount).toBe(amount)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('applies the V4 model parseKeepsEmptyString default only to Edm.String properties', async () => {
    const { fetcher } = createModel()
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      parseKeepsEmptyString: true,
      fetch: fetcher,
    })
    const metaModel = model.getMetaModel()
    const name = await metaModel.requestUI5Type('/Products(1)/Code')
    const digits = await metaModel.requestUI5Type('/Products(1)/Digits')
    const explicitNull = await metaModel.requestUI5Type('/Products(1)/Digits', { parseKeepsEmptyString: false })
    const amount = await metaModel.requestUI5Type('/Products(1)/Amount', { parseKeepsEmptyString: true })
    const tags = await metaModel.requestUI5Type('/Products(1)/Tags')

    expect(model.getParseKeepsEmptyString()).toBe(true)
    expect(name.getName()).toBe('sap.ui.model.odata.type.Raw')
    expect(name.getFormatOptions()).toBeUndefined()
    expect(digits.getFormatOptions()).toEqual({ parseKeepsEmptyString: true })
    expect(digits.parseValue('', 'string')).toBe('')
    expect(explicitNull.getFormatOptions()).toEqual({ parseKeepsEmptyString: false })
    expect(explicitNull.parseValue('', 'string')).toBeNull()
    expect(amount.getFormatOptions()).toBeUndefined()
    expect(tags.getName()).toBe('sap.ui.model.odata.type.Raw')
    expect(tags.getFormatOptions()).toBeUndefined()
    expect(() => createODataV4Model({ serviceUrl: 'https://example.test/odata', parseKeepsEmptyString: false })).toThrow('Value for parseKeepsEmptyString must be true')
  })

  it('uses Raw for custom and unsupported EDM types and applies digit-sequence constraints to Edm.String', async () => {
    const { model } = createModel()
    const metaModel = model.getMetaModel()
    const code = await metaModel.requestUI5Type('/Products(1)/Code')
    const duration = await metaModel.requestUI5Type('/Products(1)/Duration')
    const location = await metaModel.requestUI5Type('/Products(1)/Location')
    const digits = await metaModel.requestUI5Type('/Products(1)/Digits')

    expect(code.edmType).toBe('Raw')
    expect(code.getConstraints()).toEqual({})
    expect(duration.getName()).toBe('sap.ui.model.odata.type.Raw')
    expect(duration.getConstraints()).toEqual({})
    expect(location.getName()).toBe('sap.ui.model.odata.type.Raw')
    expect(location.getConstraints()).toEqual({})
    expect(digits.getConstraints()).toEqual({ maxLength: 6, isDigitSequence: true })
    expect(() => digits.validateValue('ABC')).toThrow('Enter only digits')
  })

  it('loads aliased external annotation documents in order and uses them for inferred property types', async () => {
    const firstAnnotations = externalAnnotations('12.00')
    const lastAnnotations = externalAnnotations('10.00')
    const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/$metadata'))
        return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/annotations/first.xml'))
        return new Response(firstAnnotations, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/annotations/last.xml'))
        return new Response(lastAnnotations, { headers: { 'content-type': 'application/xml' } })
      return new Response('', { status: 404 })
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: ['annotations/first.xml', 'annotations/last.xml'],
      credentials: 'include',
      headers: { Authorization: 'Bearer local-test-token' },
      fetch: fetcher,
    })

    const metaModel = model.getMetaModel()
    const amount = await metaModel.requestUI5Type('/Products(42)/Amount')
    expect(amount.getConstraints()).toEqual({ nullable: false, precision: 8, scale: 2, minimum: '0.50', minimumExclusive: true, maximum: '10.00' })
    expect(() => amount.validateValue('10.01')).toThrow('Enter a value less than or equal to 10.00')
    await expect(metaModel.requestObject('/$Annotations')).resolves.toMatchObject({
      'Example.Product/Amount': { '@Org.OData.Validation.V1.Maximum': '10.00' },
    })
    await expect(metaModel.requestObject('/$Annotations/Example.Product/Amount/@Org.OData.Validation.V1.Maximum')).resolves.toBe('10.00')

    const annotationCalls = fetcher.mock.calls.filter(([input]) => String(input).includes('/annotations/'))
    expect(annotationCalls.map(([input]) => String(input))).toEqual([
      'https://example.test/odata/annotations/first.xml',
      'https://example.test/odata/annotations/last.xml',
    ])
    expect(annotationCalls.map(([, init]) => ({
      accept: new Headers(init?.headers).get('Accept'),
      authorization: new Headers(init?.headers).get('Authorization'),
      credentials: init?.credentials,
    }))).toEqual([
      { accept: 'application/xml', authorization: 'Bearer local-test-token', credentials: 'include' },
      { accept: 'application/xml', authorization: 'Bearer local-test-token', credentials: 'include' },
    ])
  })

  it('can ignore service-metadata annotations while retaining external annotations', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('$metadata'))
        return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
      return new Response(externalAnnotations('10.00'), { headers: { 'content-type': 'application/xml' } })
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: 'annotations.xml',
      ignoreAnnotationsFromMetadata: true,
      fetch: fetcher,
    })

    const amount = await model.getMetaModel().requestUI5Type('/Products(42)/Amount')
    expect(amount.getConstraints()).toEqual({ nullable: false, precision: 8, scale: 2, maximum: '10.00' })
  })

  it('surfaces external annotation request failures with the source URI', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('$metadata'))
        return new Response(metadata, { headers: { 'content-type': 'application/xml' } })
      return new Response('annotation unavailable', { status: 503, statusText: 'Unavailable' })
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      annotationURI: '/vocabularies/unavailable.xml',
      fetch: fetcher,
    })

    await expect(model.getMetaModel().requestUI5Type('/Products(42)/Amount')).rejects.toMatchObject({
      message: expect.stringContaining('503 Unavailable'),
      status: 503,
      responseText: 'annotation unavailable',
      source: { type: 'url', data: '/vocabularies/unavailable.xml', xml: 'annotation unavailable' },
    })
  })

  it('uses Raw for custom types from referenced schemas while loading metadata paths on demand', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/odata/$metadata'))
        return new Response(referencedServiceMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/shared/$metadata'))
        return new Response(referencedSharedMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/types/$metadata'))
        return new Response(referencedMoreMetadata, { headers: { 'content-type': 'application/xml' } })
      return new Response('', { status: 404 })
    })
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      credentials: 'include',
      headers: { Authorization: 'Bearer reference-test-token' },
      fetch: fetcher,
    })

    const metaModel = model.getMetaModel()
    await metaModel.requestObject('/Products/Amount')
    expect(metaModel.getUI5Type('/Products(42)/Amount').getName()).toBe('sap.ui.model.odata.type.Raw')
    const amount = await metaModel.requestUI5Type('/Products(42)/Amount')

    expect(amount.edmType).toBe('Raw')
    expect(amount.getConstraints()).toEqual({})
    expect(metaModel.getUI5Type('/Products(42)/Amount')).toBe(amount)
    await expect(metaModel.requestObject('/Shared.Amount')).resolves.toMatchObject({
      $kind: 'TypeDefinition',
      $UnderlyingType: 'More.AmountBase',
    })
    await expect(metaModel.requestObject('/More.AmountBase')).resolves.toMatchObject({
      $kind: 'TypeDefinition',
      $UnderlyingType: 'Edm.Decimal',
    })
    expect(fetcher.mock.calls.map(([input]) => String(input))).toEqual([
      'https://example.test/odata/$metadata',
      'https://example.test/shared/$metadata',
      'https://example.test/types/$metadata',
    ])
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('Accept')).toBe('application/xml')
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Bearer reference-test-token')
    expect(fetcher.mock.calls[1]?.[1]?.credentials).toBe('include')
  })

  it('does not load referenced schemas when supportReferences is disabled', async () => {
    const fetcher = vi.fn(async () => new Response(referencedServiceMetadata, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      supportReferences: false,
      fetch: fetcher,
    })

    await expect(model.getMetaModel().requestObject('/Shared.Amount')).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('rejects IncludeAnnotations references like the pinned OpenUI5 metadata model', async () => {
    const metadataWithIncludeAnnotations = referencedServiceMetadata.replace(
      '<edmx:Include Namespace="Shared" Alias="SharedTypes" />',
      '<edmx:IncludeAnnotations TermNamespace="Org.OData.Core.V1" />\n    <edmx:Include Namespace="Shared" Alias="SharedTypes" />',
    )
    const fetcher = vi.fn(async () => new Response(metadataWithIncludeAnnotations, { headers: { 'content-type': 'application/xml' } }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    await expect(model.getMetaModel().requestObject('/Products')).rejects.toThrow('Unsupported IncludeAnnotations')
  })

  it('accepts only true for ignoreAnnotationsFromMetadata', () => {
    expect(() => createODataV4Model({
      serviceUrl: 'https://example.test/odata',
      ignoreAnnotationsFromMetadata: false,
      fetch: vi.fn(),
    })).toThrow('Value for ignoreAnnotationsFromMetadata must be true')
  })

  it('does not fetch referenced schemas for Raw types but surfaces metadata-path request failures', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/odata/$metadata'))
        return new Response(referencedServiceMetadata, { headers: { 'content-type': 'application/xml' } })
      return new Response('referenced schema unavailable', { status: 503, statusText: 'Unavailable' })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    const metaModel = model.getMetaModel()
    await expect(metaModel.requestUI5Type('/Products(42)/Amount')).resolves.toMatchObject({
      edmType: 'Raw',
    })
    await expect(metaModel.requestObject('/Shared.Amount')).rejects.toMatchObject({
      message: expect.stringContaining('503 Unavailable'),
      status: 503,
      responseText: 'referenced schema unavailable',
      source: { type: 'reference', data: 'https://example.test/shared/$metadata', xml: 'referenced schema unavailable' },
    })
  })

  it('loads referenced enum schemas before resolving an entity key predicate', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/odata/$metadata'))
        return new Response(referencedEnumServiceMetadata, { headers: { 'content-type': 'application/xml' } })
      if (url.pathname.endsWith('/shared/$metadata'))
        return new Response(referencedEnumMetadata, { headers: { 'content-type': 'application/xml' } })
      return new Response('', { status: 404 })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })

    await expect(model.requestKeyPredicate('/Products', { Category: 'Hardware' })).resolves.toBe('(Shared.Category\'Hardware\')')
    expect(fetcher.mock.calls.map(([input]) => String(input))).toEqual([
      'https://example.test/odata/$metadata',
      'https://example.test/shared/$metadata',
    ])
  })

  it('uses Raw for a collection-valued primitive property', async () => {
    const { model } = createModel()
    const metaModel = model.getMetaModel()

    expect((await metaModel.requestUI5Type('/Products(1)/Tags')).edmType).toBe('Raw')
  })

  it('infers a V4 property binding type and exposes its async loading state', async () => {
    const { model } = createModel()
    const context = model.createContext('/Products(42)', { Amount: '12.34' })
    const binding = model.bindProperty('Amount', context)
    const changes = vi.fn()
    binding.attachChange(changes)

    expect(binding.typeLoading.value).toBe(true)
    await binding.typeReady

    expect(binding.typeLoading.value).toBe(false)
    expect(binding.typeError.value).toBeUndefined()
    expect(binding.getType()).toMatchObject({ edmType: 'Decimal' })
    expect(binding.getExternalValue()).toBe(new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(12.34))
    expect(changes).toHaveBeenCalled()
    binding.destroy()
  })

  it('keeps a later explicit type when metadata resolution completes', async () => {
    const { model } = createModel()
    const context = model.createContext('/Products(42)', { Amount: '12.34' })
    const binding = model.bindProperty('Amount', context)
    const explicit = createODataV4PropertyType('Edm.String')

    binding.setType(explicit)
    await binding.typeReady

    expect(binding.getType()).toBe(explicit)
    binding.destroy()
  })

  it('preserves explicit binding types without requesting metadata', async () => {
    const { model, fetcher } = createModel()
    const explicit = createODataV4PropertyType('Edm.String')
    const context = model.createContext('/Products(42)', { Name: 'sample' })
    const binding = model.bindProperty('Name', context, { type: explicit })

    await binding.typeReady

    expect(binding.getType()).toBe(explicit)
    expect(fetcher).not.toHaveBeenCalled()
    binding.destroy()
  })

  it('surfaces automatic metadata lookup failures without an unhandled rejection', async () => {
    const fetcher = vi.fn(async () => new Response('metadata unavailable', { status: 503 }))
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata', fetch: fetcher })
    const context = model.createContext('/Products(42)', { Amount: '12.34' })
    const binding = model.bindProperty('Amount', context)

    await binding.typeReady

    expect(binding.typeLoading.value).toBe(false)
    expect(binding.typeError.value?.message).toContain('503')
    binding.destroy()
  })
})
