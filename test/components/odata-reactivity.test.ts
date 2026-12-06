import type { ODataAnalyticalQuery } from '../../src'
import { describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, ref } from 'vue'
import { createODataV4Model, useODataAnalyticalSeries, useODataContext } from '../../src'
import { useODataControlMetadata } from '../../src/controlMetadata'

describe('oData reactivity', () => {
  it('refreshes a chart on nested query edits and reuses an equivalent request', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const apply = new URL(String(input)).searchParams.get('$apply')
      return Response.json({ value: [{ Category: 'Hardware', AggregateValue: apply?.includes('with max') ? 7 : 12 }] })
    })
    const model = createODataV4Model({ serviceUrl: 'https://example.test/odata/', fetch: fetcher })
    const query = ref<ODataAnalyticalQuery>({
      path: '/Products',
      dimension: 'Category',
      measure: { path: 'Price', method: 'sum' },
    })
    const scope = effectScope()
    const series = scope.run(() => useODataAnalyticalSeries(model, query))!
    try {
      await vi.waitFor(() => expect(series.points.value).toEqual([{ category: 'Hardware', value: 12 }]))
      query.value.measure!.method = 'max'
      await vi.waitFor(() => expect(series.points.value).toEqual([{ category: 'Hardware', value: 7 }]))
      query.value = { ...query.value, measure: { path: 'Price', method: 'max' } }
      await nextTick()
      expect(fetcher).toHaveBeenCalledTimes(2)
    }
    finally {
      scope.stop()
    }
  })

  it('reads in-place metadata property changes without reloading identical properties', async () => {
    const metadata = `<edmx:Edmx xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx" Version="4.0">
      <edmx:DataServices><Schema xmlns="http://docs.oasis-open.org/odata/ns/edm" Namespace="Test">
        <EntityType Name="Product"><Property Name="Name" Type="Edm.String"/><Property Name="Price" Type="Edm.Decimal"/></EntityType>
        <EntityContainer Name="Container"><EntitySet Name="Products" EntityType="Test.Product"/></EntityContainer>
      </Schema></edmx:DataServices>
    </edmx:Edmx>`
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      fetch: async () => new Response(metadata, { headers: { 'Content-Type': 'application/xml' } }),
    })
    const getMetaModel = vi.spyOn(model, 'getMetaModel')
    const request = reactive({ path: '/Products', properties: ['Name'] })
    const scope = effectScope()
    const result = scope.run(() => useODataControlMetadata(() => ({ ...request, version: 4, model })))!
    try {
      await vi.waitFor(() => expect(result.fields.value.map(field => field.key)).toEqual(['Name']))
      request.properties[0] = 'Price'
      await vi.waitFor(() => expect(result.fields.value.map(field => field.key)).toEqual(['Price']))
      const metadataReads = getMetaModel.mock.calls.length
      request.properties = ['Price']
      await nextTick()
      expect(getMetaModel).toHaveBeenCalledTimes(metadataReads)
    }
    finally {
      scope.stop()
    }
  })

  it('does not publish a validation error from a superseded context path', async () => {
    const responses = new Map<string, (response: Response) => void>()
    const model = createODataV4Model({
      serviceUrl: 'https://example.test/odata/',
      fetch: request => new Promise(resolve => responses.set(new URL(String(request)).pathname, resolve)),
    })
    const path = ref('/Products(1)')
    const scope = effectScope()
    const result = scope.run(() => useODataContext(model, path))!
    try {
      await vi.waitFor(() => expect(responses.has('/odata/Products(1)')).toBe(true))
      responses.get('/odata/Products(1)')!(Response.json({ ID: 1 }))
      await result.ready
      path.value = ' '
      path.value = '/Products(2)'
      await vi.waitFor(() => expect(responses.has('/odata/Products(2)')).toBe(true))
      expect(result.error.value).toBeUndefined()
      responses.get('/odata/Products(2)')!(Response.json({ ID: 2 }))
      await vi.waitFor(() => expect(result.object.value?.ID).toBe(2))
    }
    finally {
      scope.stop()
    }
  })
})
