import { describe, it, expect } from 'vitest'
import { displayTitle } from '../app/lib/displayTitle'

describe('displayTitle', () => {
  it.each([
    ['11A - 7 - Bye Bye Bye', 'Bye Bye Bye'],
    ['8A - Your Mind', 'Your Mind'],
    ['5 - 8A - Your Mind', 'Your Mind'],
    ['12B-6-Track (Original Mix)', 'Track (Original Mix)'],
    ['3a – 5 – L.I.F.E', 'L.I.F.E'],
  ])('%s → %s', (raw, shown) => {
    expect(displayTitle(raw)).toBe(shown)
  })
  it('leaves normal titles alone', () => {
    expect(displayTitle('7 - Seconds')).toBe('7 - Seconds')
    expect(displayTitle('2 Unlimited - No Limit')).toBe('2 Unlimited - No Limit')
    expect(displayTitle('99 Problems')).toBe('99 Problems')
    expect(displayTitle('')).toBe('')
  })
  it('never returns an empty title', () => {
    expect(displayTitle('8A - ')).toBe('8A - ')
  })
})
