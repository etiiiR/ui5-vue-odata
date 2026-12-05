import type { ODataPersistentCache } from '../../src'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { areODataAnnotationsCacheable, createODataV2Model, createODataV4Model, hasODataContextToken, setODataPersistentCache } from '../../src'

const metadata = `<?xml version="1.0"?>
<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx" Version="1.0">
  <edmx:DataServices xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata" m:DataServiceVersion="2.0">
    <Schema xmlns="http://schemas.microsoft.com/ado/2008/09/edm" Namespace="demo">
      <EntityType Name="Product"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
      <EntityContainer Name="Container" m:IsDefaultEntityContainer="true"><EntitySet Name="Products" EntityType="demo.Product"/></EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`

function memoryCache() {
  const entries = new Map<string, string>()
  const cache: ODataPersistentCache = {
    get: async key => entries.get(key),
    set: async (key, value) => {
      entries.set(key, value)
    },
  }
  return { cache, entries }
}

function fetcher() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input.toString())
    return new Response(url.pathname.endsWith('/annotations.xml') ? '<Annotations/>' : metadata, { headers: { 'content-type': 'application/xml' } })
  })
}

afterEach(() => setODataPersistentCache(undefined))

describe('persistent OData metadata cache (CacheManager)', () => {
  it('recognizes context tokens and cacheable annotation URIs like SAPUI5', () => {
    expect(hasODataContextToken('/sap/opu/odata/x/$metadata?sap-context-token=20261130')).toBe(true)
    expect(hasODataContextToken('/sap/opu/odata/x/$metadata?sap-context-token=')).toBe(false)
    expect(hasODataContextToken('/sap/opu/odata/x/$metadata')).toBe(false)
    expect(areODataAnnotationsCacheable(['/a/~1234567890~/annotations.xml', '/b.xml?sap-context-token=1'])).toBe(true)
    expect(areODataAnnotationsCacheable(['/plain/annotations.xml'])).toBe(false)
  })

  it('reads a V2 metadata document with a sap-context-token from the cache on the next model', async () => {
    const { cache, entries } = memoryCache()
    setODataPersistentCache(cache)
    const options = { serviceUrl: 'https://example.test/odata/', metadataUrlParams: { 'sap-context-token': '20261130' } }
    const first = fetcher()
    await createODataV2Model({ ...options, fetch: first }).getMetadata()
    expect(first).toHaveBeenCalledTimes(1)
    expect([...entries.keys()]).toEqual(['https://example.test/odata/$metadata?sap-context-token=20261130'])

    const second = fetcher()
    await expect(createODataV2Model({ ...options, fetch: second }).getMetadata()).resolves.toBe(metadata)
    expect(second).not.toHaveBeenCalled()

    // A new token means a changed service: requested again.
    const third = fetcher()
    await createODataV2Model({ ...options, metadataUrlParams: { 'sap-context-token': '20261201' }, fetch: third }).getMetadata()
    expect(third).toHaveBeenCalledTimes(1)
  })

  it('caches initial annotation sources with the metadata only when every source is cacheable', async () => {
    const { cache, entries } = memoryCache()
    setODataPersistentCache(cache)
    const base = { serviceUrl: 'https://example.test/odata/', metadataUrlParams: { 'sap-context-token': '7' } }
    const cacheable = fetcher()
    await createODataV2Model({ ...base, annotationURI: '/~0815~/annotations.xml', fetch: cacheable }).annotationsLoaded()
    expect([...entries.keys()].sort()).toEqual([
      'https://example.test/odata/$metadata?sap-context-token=7',
      'https://example.test/odata/$metadata?sap-context-token=7#annotations_/~0815~/annotations.xml',
    ])
    const again = fetcher()
    await createODataV2Model({ ...base, annotationURI: '/~0815~/annotations.xml', fetch: again }).annotationsLoaded()
    expect(again).not.toHaveBeenCalled()

    entries.clear()
    const uncacheable = fetcher()
    await createODataV2Model({ ...base, annotationURI: '/annotations.xml', fetch: uncacheable }).annotationsLoaded()
    expect(entries.size).toBe(0)
    expect(uncacheable).toHaveBeenCalledTimes(2)
  })

  it('always requests metadata without a token and for OData V4', async () => {
    const { cache, entries } = memoryCache()
    setODataPersistentCache(cache)
    await createODataV2Model({ serviceUrl: 'https://example.test/odata/', fetch: fetcher() }).getMetadata()
    await createODataV4Model({ serviceUrl: 'https://example.test/v4/', fetch: fetcher(), metadataUrlParams: { 'sap-context-token': '1' } } as Parameters<typeof createODataV4Model>[0]).getMetadata().catch(() => undefined)
    expect(entries.size).toBe(0)
  })
})
