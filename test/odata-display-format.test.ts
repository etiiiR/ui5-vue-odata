import { describe, expect, it } from 'vitest'
import { formatODataDisplayValue } from '../src/displayFormat'

describe('formatODataDisplayValue', () => {
  it('formats dates in the medium style without a timezone shift', () => {
    expect(formatODataDisplayValue({ edmType: 'Edm.Date' }, '2026-02-11', 'de')).toBe('11.02.2026')
  })

  it('groups integers and keeps the decimal scale', () => {
    expect(formatODataDisplayValue({ edmType: 'Edm.Int32' }, 3028927, 'de')).toBe('3.028.927')
    expect(formatODataDisplayValue({ edmType: 'Edm.Decimal', facets: { scale: 3 } }, '12.5', 'de')).toBe('12,500')
  })

  it('keeps values it cannot parse and empty values empty', () => {
    expect(formatODataDisplayValue({ edmType: 'Edm.Int32' }, 'abc', 'de')).toBe('abc')
    expect(formatODataDisplayValue({ edmType: 'Edm.String' }, null, 'de')).toBe('')
  })
})
