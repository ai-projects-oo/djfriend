import { describe, it, expect } from 'vitest'
import { parseSavedColumns } from '../app/lib/columnPrefs'

describe('parseSavedColumns', () => {
  const defaults = ['time', 'genre']
  it('uses defaults when nothing is saved or the value is corrupt', () => {
    expect(parseSavedColumns(null, defaults, false)).toEqual(defaults)
    expect(parseSavedColumns('{nope', defaults, true)).toEqual(defaults)
    expect(parseSavedColumns('"x"', defaults, true)).toEqual(defaults)
  })
  it('drops guessed tag columns once, before migration', () => {
    const raw = JSON.stringify(['time', 'vibeTags', 'moodTags', 'vocalType', 'comment'])
    expect(parseSavedColumns(raw, defaults, false)).toEqual(['time', 'comment'])
  })
  it('keeps them after migration (the user turned them back on)', () => {
    expect(parseSavedColumns(JSON.stringify(['vibeTags']), defaults, true)).toEqual(['vibeTags'])
  })
  it('ignores non-string entries', () => {
    expect(parseSavedColumns(JSON.stringify(['time', 3, null]), defaults, true)).toEqual(['time'])
  })
})
