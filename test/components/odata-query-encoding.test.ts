import { describe, expect, it } from 'vitest'
import { createODataV2Model, createODataV4Model, useODataList } from '../../src'
import { serializeODataFilterInput } from '../../src/model'

/** Strict OData servers (SAP CAP) reject `+` as a space; OData URLs use `%20`. */
describe('oData query string encoding', () => {
  function recordingFetch() {
    const urls: string[] = []
    const fetcher: typeof globalThis.fetch = async (input) => {
      const url = new URL(String(input))
      urls.push(url.search)
      return url.pathname.endsWith('$metadata')
        ? new Response('<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"><edmx:DataServices/></edmx:Edmx>')
        : Response.json({ value: [], d: { results: [] } })
    }
    return { urls, fetcher }
  }

  it('encodes metadata-driven date and GUID filters for the service protocol', () => {
    const guid = '5a1e0000-0000-4000-8000-000000000001'
    const filters = [
      { path: 'ParentId', edmType: 'Edm.Guid', value1: guid },
      { path: 'GueltigAb', edmType: 'Edm.Date', value1: '2024-01-01' },
    ]
    expect(serializeODataFilterInput(filters, '4.0')).toContain(`ParentId eq ${guid}`)
    expect(serializeODataFilterInput(filters, '4.0')).toContain('GueltigAb eq 2024-01-01')
    expect(serializeODataFilterInput(filters, '2.0')).toContain(`ParentId eq guid'${guid}'`)
    expect(serializeODataFilterInput(filters, '2.0')).toContain('GueltigAb eq datetime\'2024-01-01T00:00:00\'')
  })

  it('sends spaces in $orderby and $filter as %20 over OData V4', async () => {
    const { urls, fetcher } = recordingFetch()
    const model = createODataV4Model({ serviceUrl: 'https://example.test/planning/', fetch: fetcher })
    const list = useODataList(model, 'Kategorien', { $orderby: 'Sortierung desc', $filter: 'Bezeichnung eq \'a+b c\'' })
    await list.ready

    const query = urls.find(search => search.includes('orderby'))!
    expect(query).toContain('%24orderby=Sortierung%20desc')
    expect(query).toContain('Bezeichnung%20eq%20%27a%2Bb%20c%27')
    expect(query).not.toContain('+')
    // The service still reads the original values back.
    const parsed = new URLSearchParams(query)
    expect(parsed.get('$orderby')).toBe('Sortierung desc')
    expect(parsed.get('$filter')).toBe('(Bezeichnung eq \'a+b c\')')
    list.binding.destroy()
  })

  it('sends spaces as %20 over OData V2 and in batch parts', async () => {
    const { urls, fetcher } = recordingFetch()
    const model = createODataV2Model({ serviceUrl: 'https://example.test/planning/', fetch: fetcher })
    const list = useODataList(model, 'Kategorien', { $orderby: 'Sortierung desc' })
    await list.ready

    expect(urls.find(search => search.includes('orderby'))).toContain('%24orderby=Sortierung%20desc')
    expect(urls.some(search => search.includes('+'))).toBe(false)
    list.binding.destroy()
  })
})
