import { describe, expect, it } from 'vitest'
import { parseODataResponseMessages } from '../../src/messages'

describe('odata response message lifecycle', () => {
  it('uses transition=true to retain a V2 message and defaults technical errors to transient', () => {
    const response = new Response(null, { status: 503 })

    const messages = parseODataResponseMessages(response, {
      error: {
        message: 'Request failed',
        details: [
          { message: 'Transient technical error', target: 'Products(1)/Name' },
          { message: 'Persistent transition message', target: 'Products(1)/Name', transition: true },
          { message: 'Explicitly transient message', target: 'Products(1)/Name', transition: false },
        ],
      },
    }, '2.0', 'Products?$top=1')

    expect(messages.map(message => [message.message, message.persistent])).toEqual([
      ['Request failed', false],
      ['Transient technical error', false],
      ['Persistent transition message', true],
      ['Explicitly transient message', false],
    ])
  })

  it('treats V4 error response messages as persistent transition messages', () => {
    const response = new Response(null, { status: 503 })
    const payload = {
      error: {
        message: 'Request failed',
        details: [{ message: 'Property error', target: 'Products(1)/Name' }],
      },
    }

    const messages = parseODataResponseMessages(response, payload, '4.0', 'Products?$top=1')

    expect(messages.map(message => [message.message, message.persistent])).toEqual([
      ['Request failed', true],
      ['Property error', true],
    ])
  })
})
