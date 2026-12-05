import { describe, expect, it } from 'vitest'
import { createODataV4Model, ODataRequestError } from '../../src'

describe('oData metadata errors', () => {
  it('reports the readable text of an HTML error page, not its markup', async () => {
    const page = '<!DOCTYPE html><html><head><style>body { color: red }</style><title>Error</title></head><body><pre>Cannot GET /planning/$metadata</pre></body></html>'
    const model = createODataV4Model({ serviceUrl: '/planning/', fetch: async () => new Response(page, { status: 404, statusText: 'Not Found' }) })

    const error = await model.getMetadata().then(() => undefined, (cause: unknown) => cause)

    expect(error).toBeInstanceOf(ODataRequestError)
    expect((error as ODataRequestError).message).toBe('OData metadata request failed (404 Not Found): Error Cannot GET /planning/$metadata')
    expect((error as ODataRequestError).status).toBe(404)
  })

  it('uses the message of an OData error body', async () => {
    const body = JSON.stringify({ error: { code: '/IWBEP/CM_V4_COS/021', message: 'Service not found' } })
    const model = createODataV4Model({ serviceUrl: '/planning/', fetch: async () => new Response(body, { status: 500, statusText: 'Internal Server Error', headers: { 'content-type': 'application/json' } }) })

    const error = await model.getMetadata().then(() => undefined, (cause: unknown) => cause) as ODataRequestError

    expect(error.message).toBe('OData metadata request failed (500 Internal Server Error): Service not found')
  })
})
