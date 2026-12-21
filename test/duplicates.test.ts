import { describe, it, expect } from 'vitest'
import {
  autoKeepCopy, autoSelectDuplicates, bestCopy, duplicateKey, tagCompleteness, duplicateReplacements, findDuplicateGroups, formatAudioFormat, formatBytes, qualityRank,
} from '../app/lib/duplicates'
import { replaceTracks } from '../app/lib/playlists'
import type { AudioFileInfo, PlaylistLibrary, Song } from '../app/types'

const s = (file: string, artist: string, title: string): Song =>
  ({ file, artist, title, bpm: 128, key: '', camelot: '8A', energy: 0.5, genres: [] })

describe('duplicateKey', () => {
  it('ignores case, accents, punctuation, feat. and "(Original Mix)"', () => {
    const k = duplicateKey({ artist: 'Âme', title: 'Rej' })
    expect(duplicateKey({ artist: 'AME', title: 'Rej (Original Mix)' })).toBe(k)
    expect(duplicateKey({ artist: 'Ame', title: 'Rej feat. Someone' })).toBe(k)
    expect(duplicateKey({ artist: 'Ame', title: 'Rej!' })).toBe(k)
    expect(duplicateKey({ artist: 'A & B', title: 'X' })).toBe(duplicateKey({ artist: 'A and B', title: 'X' }))
  })
  it('ignores key/energy prefixes in titles', () => {
    expect(duplicateKey({ artist: 'Don Omar', title: '8A - 8 - Danza Kuduro' })).toBe(duplicateKey({ artist: 'Don Omar', title: 'Danza Kuduro' }))
    expect(duplicateKey({ artist: 'X', title: '12B - Y' })).toBe(duplicateKey({ artist: 'X', title: 'Y' }))
    expect(duplicateKey({ artist: 'X', title: '808 State' })).not.toBe(duplicateKey({ artist: 'X', title: 'State' }))
  })
  it('keeps other mix names apart', () => {
    expect(duplicateKey({ artist: 'A', title: 'X (Dub Mix)' })).not.toBe(duplicateKey({ artist: 'A', title: 'X (Extended Mix)' }))
    expect(duplicateKey({ artist: 'A', title: 'X (B Remix)' })).not.toBe(duplicateKey({ artist: 'A', title: 'X' }))
  })
  it('skips placeholder titles', () => {
    expect(duplicateKey({ artist: '', title: 'Track 01' })).toBeNull()
    expect(duplicateKey({ artist: 'A', title: '' })).toBeNull()
  })
})

describe('findDuplicateGroups', () => {
  it('groups copies, ignores singles and placeholder titles, sorts by artist', () => {
    const groups = findDuplicateGroups([
      s('1', 'Zed', 'Song'), s('2', 'zed', 'Song (Original Mix)'),
      s('3', 'Abe', 'Tune'), s('4', 'Abe', 'Tune'), s('5', 'Abe', 'Tune'),
      s('6', 'Solo', 'Only'), s('7', '', 'Track 01'), s('8', '', 'Track 01'),
    ])
    expect(groups.map(g => g.map(x => x.file))).toEqual([['3', '4', '5'], ['1', '2']])
  })
})

const info = (p: Partial<AudioFileInfo>): AudioFileInfo => ({ path: 'x', exists: true, ...p })

describe('quality and the copy to keep', () => {
  it('ranks lossless > high bitrate > low bitrate > missing', () => {
    const flac = qualityRank(info({ lossless: true, bitsPerSample: 16, sampleRate: 44100 }))
    const mp3320 = qualityRank(info({ bitrateKbps: 320, sampleRate: 44100 }))
    const mp3128 = qualityRank(info({ bitrateKbps: 128, sampleRate: 44100 }))
    expect(flac).toBeGreaterThan(mp3320)
    expect(mp3320).toBeGreaterThan(mp3128)
    expect(qualityRank(info({ exists: false }))).toBe(-1)
    expect(qualityRank(undefined)).toBe(-1)
  })

  it('recommends the best file, then the one in more playlists', () => {
    const g = [s('a', 'A', 'X'), s('b', 'A', 'X'), s('c', 'A', 'X')]
    const infos = new Map([['a', info({ bitrateKbps: 320 })], ['b', info({ bitrateKbps: 320 })], ['c', info({ bitrateKbps: 128 })]])
    expect(bestCopy(g, infos, x => (x.file === 'b' ? 2 : 0))).toBe('b')
    expect(bestCopy(g, new Map(), () => 0)).toBeNull()
  })

  it('moves deleted copies to the preferred kept copy, else the first kept one', () => {
    const g = [s('a', 'A', 'X'), s('b', 'A', 'X'), s('c', 'A', 'X')]
    expect(duplicateReplacements(g, new Set(['a']), 'c')).toEqual({ a: 'c' })
    expect(duplicateReplacements(g, new Set(['a', 'c']), 'c')).toEqual({ a: 'b', c: 'b' })
    expect(duplicateReplacements(g, new Set(['a', 'b', 'c']), 'c')).toEqual({})
  })
})

describe('formatting', () => {
  it('formats sizes and formats', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(9_600_000)).toBe('9.2 MB')
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.00 GB')
    expect(formatAudioFormat(info({ codec: 'MPEG 1 Layer 3', bitrateKbps: 320, sampleRate: 44100 }), 'a.mp3')).toBe('MP3 · 320 kbps · 44.1 kHz')
    expect(formatAudioFormat(info({ codec: 'FLAC', lossless: true, bitsPerSample: 24, sampleRate: 96000 }), 'a.flac')).toBe('FLAC · 24-bit · 96.0 kHz')
    expect(formatAudioFormat(info({}), 'a.wav')).toBe('WAV')
  })
})

describe('replaceTracks (playlists)', () => {
  const lib: PlaylistLibrary = {
    schemaVersion: 1, folders: [],
    playlists: [
      { id: 'p1', name: 'Warmup', tracks: ['a', 'x', 'b'], createdAt: 0, updatedAt: 0 },
      { id: 'p2', name: 'Peak', tracks: ['keep', 'x'], createdAt: 0, updatedAt: 0 },
      { id: 'p3', name: 'Other', tracks: ['z'], createdAt: 0, updatedAt: 0 },
      { id: 'p4', name: 'Smart', tracks: ['x'], smart: { match: 'all', rules: [] }, createdAt: 0, updatedAt: 0 },
    ],
  } as PlaylistLibrary

  it('swaps in the kept copy in place, without duplicating it', () => {
    const out = replaceTracks(lib, { x: 'keep' }, 5)
    expect(out.playlists[0].tracks).toEqual(['a', 'keep', 'b'])
    expect(out.playlists[1].tracks).toEqual(['keep'])
    expect(out.playlists[0].updatedAt).toBe(5)
    expect(out.playlists[2]).toBe(lib.playlists[2])   // untouched
    expect(out.playlists[3]).toBe(lib.playlists[3])   // smart playlists are rule-based
  })

  it('returns the same library when nothing matches', () => {
    expect(replaceTracks(lib, { nope: 'keep' }, 5)).toBe(lib)
  })
})

describe('auto-select duplicates', () => {
  const info = (exists: boolean, kbps = 320): AudioFileInfo => ({ exists, bitrateKbps: kbps, lossless: false } as AudioFileInfo)
  const tagged = { ...s('b', 'A', 'X'), album: 'Al', label: 'L', year: 2020, genres: ['House'] }

  it('counts filled tags, ignoring junk values', () => {
    expect(tagCompleteness(s('a', 'A', 'X'))).toBe(4)               // artist, title, bpm, key
    expect(tagCompleteness(tagged)).toBe(8)
    expect(tagCompleteness({ ...s('a', 'Unknown Artist', 'X'), bpm: 0, camelot: '' })).toBe(1)
  })
  it('keeps the copy in the most playlists first', () => {
    const counts: Record<string, number> = { a: 2, b: 0 }
    expect(autoKeepCopy([s('a', 'A', 'X'), tagged], new Map(), x => counts[x.file])).toBe('a')
  })
  it('then the better-tagged copy, then quality', () => {
    expect(autoKeepCopy([s('a', 'A', 'X'), tagged], new Map(), () => 1)).toBe('b')
    const m = new Map([['a', info(true, 128)], ['c', info(true, 320)]])
    expect(autoKeepCopy([s('a', 'A', 'X'), s('c', 'A', 'X')], m, () => 0)).toBe('c')
  })
  it('never keeps a missing file over one that exists', () => {
    const m = new Map([['b', info(false)], ['a', info(true)]])
    expect(autoKeepCopy([s('a', 'A', 'X'), tagged], m, x => (x.file === 'b' ? 5 : 0))).toBe('a')
  })
  it('selects every copy but the kept one, per group', () => {
    const g1 = [s('a', 'A', 'X'), tagged, s('c', 'A', 'X')]
    const g2 = [s('d', 'B', 'Y'), s('e', 'B', 'Y')]
    const sel = autoSelectDuplicates([g1, g2], new Map(), () => 0)
    expect([...sel.a].sort()).toEqual(['a', 'c'])
    expect(sel.d.size).toBe(1)
  })
})
