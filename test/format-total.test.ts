import { describe, it, expect } from 'vitest'
import { formatTotalDuration } from '../app/lib/formatTotal'

describe('formatTotalDuration', () => {
  it.each([[0, '0 min'], [59 * 60, '59 min'], [3600, '1 h'], [3 * 3600 + 12 * 60, '3 h 12 min'], [27118 * 60 + 7, '452 h'], [-5, '0 min']])('%i s → %s', (s, out) => {
    expect(formatTotalDuration(s)).toBe(out)
  })
})
