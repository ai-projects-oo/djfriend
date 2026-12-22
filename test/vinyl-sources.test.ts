// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { keyNameToCamelot, openKeyToCamelot, pickGetSongBpmHit, stripMixName, isVariousArtist } from '../app/lib/getSongBpm'
import { mergeLookedUpTracks, vinylValueSource, applyVinylDetection, editVinylTrack, mergeAiTracks } from '../app/lib/vinylTracks'
import { buildVinylSongs } from '../app/lib/vinylSongs'
import { generateSet, ESTIMATED_KEY_NEUTRAL } from '../app/lib/setGenerator'
import type { DiscogsCollectionEntry, DJPreferences, ManualData, Song, VinylTrackEntry } from '../app/types'

vi.stubGlobal('__SONGS_FOLDER__', '')

describe('keyNameToCamelot', () => {
  it.each([
    ['Em', '9A'], ['E minor', '9A'], ['C', '8B'], ['C major', '8B'], ['Am', '8A'],
    ['F#m', '11A'], ['F♯m', '11A'], ['Gbm', '11A'], ['Bb', '6B'], ['B♭', '6B'], ['Ab', '4B'], ['Cbm', '10A'],
  ])('%s → %s', (name, camelot) => {
    expect(keyNameToCamelot(name)).toBe(camelot)
  })
  it('rejects junk', () => {
    expect(keyNameToCamelot('')).toBeNull()
    expect(keyNameToCamelot('H')).toBeNull()
    expect(keyNameToCamelot(42)).toBeNull()
    expect(keyNameToCamelot(undefined)).toBeNull()
  })
})

describe('openKeyToCamelot', () => {
  it.each([['1m', '8A'], ['2m', '9A'], ['1d', '8B'], ['12m', '7A'], ['6d', '1B']])('%s → %s', (ok, c) => {
    expect(openKeyToCamelot(ok)).toBe(c)
  })
  it('rejects junk', () => {
    expect(openKeyToCamelot('13m')).toBeNull()
    expect(openKeyToCamelot('0d')).toBeNull()
    expect(openKeyToCamelot('Em')).toBeNull()
  })
})

describe('title helpers', () => {
  it('strips mix names', () => {
    expect(stripMixName('Your Mind (Dub Mix)')).toBe('Your Mind')
    expect(stripMixName('Track [Remix] (Edit)')).toBe('Track')
  })
  it('spots compilations', () => {
    expect(isVariousArtist('Various')).toBe(true)
    expect(isVariousArtist('Various Artists')).toBe(true)
    expect(isVariousArtist('Variousness')).toBe(false)
  })
})

describe('pickGetSongBpmHit — real API responses (2026-12-22)', () => {
  it('Sandstorm: numeric tempo, skips the keyless remix', () => {
    const res = { search: [
      { title: 'Sandstorm', artist: { name: 'Darude' }, tempo: 136, key_of: 'Em', open_key: '2m' },
      { title: 'Sandstorm (JS16 remix)', artist: { name: 'Darude' }, tempo: null, key_of: 'm', open_key: null },
    ] }
    expect(pickGetSongBpmHit(res, { title: 'Sandstorm', artist: 'Darude' })).toMatchObject({ bpm: 136, camelot: '9A' })
  })
  it('One More Time: major key', () => {
    const res = { search: [{ title: 'One More Time', artist: { name: 'Daft Punk' }, tempo: 122, key_of: 'D', open_key: '3d' }] }
    expect(pickGetSongBpmHit(res, { title: 'One More Time', artist: 'Daft Punk' })).toMatchObject({ bpm: 122, camelot: '10B' })
  })
  it('Superman: result title carries "(feat. …)"', () => {
    const res = { search: [{ title: 'Superman (feat. Bucie)', artist: { name: 'Black Coffee' }, tempo: 124, key_of: 'Fm', open_key: '9m' }] }
    expect(pickGetSongBpmHit(res, { title: 'Superman', artist: 'Black Coffee' })).toMatchObject({ bpm: 124, camelot: '4A' })
  })
  it('no result', () => {
    expect(pickGetSongBpmHit({ search: { error: 'no result' } }, { title: 'Windowlicker', artist: 'Aphex Twin' })).toBeNull()
  })
})

describe('pickGetSongBpmHit', () => {
  it('matches the documented API example (key from key_of, falls back to open_key)', () => {
    const doc = { search: [{ id: 'o2r0L', title: 'Master of Puppets', tempo: '220', time_sig: '4/4', key_of: 'Em', open_key: '2m', artist: { id: 'nZR', name: 'Metallica' } }] }
    expect(pickGetSongBpmHit(doc, { title: 'Master of Puppets', artist: 'Metallica' })).toMatchObject({ camelot: '9A' })
    const noKeyOf = { search: [{ title: 'Master of Puppets', tempo: '120', open_key: '2m', artist: { name: 'Metallica' } }] }
    expect(pickGetSongBpmHit(noKeyOf, { title: 'Master of Puppets', artist: 'Metallica' })).toMatchObject({ bpm: 120, camelot: '9A' })
  })

  const res = {
    search: [
      { id: '1', title: 'Your Mind', artist: { name: 'Adam Beyer' }, tempo: '128', key_of: 'Am' },
      { id: '2', title: 'Your Mind (Live)', artist: { name: 'Someone Else' }, tempo: '90', key_of: 'C' },
    ],
  }
  it('picks the title + artist match', () => {
    expect(pickGetSongBpmHit(res, { title: 'Your Mind', artist: 'Adam Beyer' })).toMatchObject({ bpm: 128, camelot: '8A' })
  })
  it('ignores other titles and other artists', () => {
    expect(pickGetSongBpmHit(res, { title: 'Different Track', artist: 'Adam Beyer' })).toBeNull()
    expect(pickGetSongBpmHit({ search: [res.search[1]] }, { title: 'Your Mind', artist: 'Adam Beyer' })).toBeNull()
  })
  it('drops implausible tempos but keeps the key', () => {
    const hit = pickGetSongBpmHit({ search: [{ title: 'Slow', artist: { name: 'X' }, tempo: '35', key_of: 'Dm' }] }, { title: 'Slow', artist: 'X' })
    expect(hit?.bpm).toBeUndefined()
    expect(hit?.camelot).toBe('7A')
  })
  it('handles unexpected shapes', () => {
    expect(pickGetSongBpmHit(null, { title: 'A' })).toBeNull()
    expect(pickGetSongBpmHit({ search: { error: 'no result' } }, { title: 'A' })).toBeNull()
    expect(pickGetSongBpmHit({ search: [null, 'x', { title: 'A' }] }, { title: 'A' })).toBeNull()
  })
  it('accepts a plain-string artist and matches on title when no artist is given', () => {
    expect(pickGetSongBpmHit({ search: [{ title: 'A Song', artist: 'Z', tempo: 120 }] }, { title: 'A Song' })?.bpm).toBe(120)
  })
})

describe('mergeLookedUpTracks', () => {
  const t = (over: Partial<VinylTrackEntry>): VinylTrackEntry => ({ id: over.position ?? 'x', position: 'A1', ...over })

  it('fills empty fields and replaces AI guesses', () => {
    const [a, b] = mergeLookedUpTracks(
      [t({ position: 'A1', title: 'One' }), t({ position: 'B1', title: 'Two', bpm: 100, camelot: '1A', aiFields: ['bpm', 'camelot', 'genre'] })],
      [{ position: 'A1', title: 'One', bpm: 124, camelot: '8A' }, { position: 'B1', title: 'Two', bpm: 126, camelot: '9A' }],
      { releaseId: 1, addMissing: false },
    )
    expect(a).toMatchObject({ bpm: 124, camelot: '8A', lookedUpFields: ['bpm', 'camelot'] })
    expect(b).toMatchObject({ bpm: 126, camelot: '9A', aiFields: ['genre'], lookedUpFields: ['bpm', 'camelot'] })
  })

  it('never replaces measured or hand-entered values', () => {
    const [a, b] = mergeLookedUpTracks(
      [t({ position: 'A1', title: 'One', camelot: '5A', detectedFields: ['camelot'] }), t({ position: 'A2', title: 'Two', bpm: 121 })],
      [{ position: 'A1', title: 'One', camelot: '8A' }, { position: 'A2', title: 'Two', bpm: 130 }],
      { releaseId: 1, addMissing: false },
    )
    expect(a.camelot).toBe('5A')
    expect(b.bpm).toBe(121)
  })

  it('adds unmatched results only with addMissing', () => {
    const found = [{ position: 'B2', title: 'New', bpm: 122 }]
    expect(mergeLookedUpTracks([], found, { releaseId: 7, addMissing: false })).toEqual([])
    const [added] = mergeLookedUpTracks([], found, { releaseId: 7, addMissing: true })
    expect(added).toMatchObject({ position: 'B2', title: 'New', bpm: 122, lookedUpFields: ['bpm'] })
  })

  it('a later AI pass does not overwrite looked-up values', () => {
    const looked = mergeLookedUpTracks([t({ position: 'A1', title: 'One' })], [{ position: 'A1', title: 'One', bpm: 124 }], { releaseId: 1, addMissing: false })
    const [after] = mergeAiTracks(looked, [{ position: 'A1', title: 'One', bpm: 99, camelot: '3A', genre: 'House' }], { releaseId: 1, addMissing: false })
    expect(after).toMatchObject({ bpm: 124, camelot: '3A', aiFields: ['camelot', 'genre'], lookedUpFields: ['bpm'] })
  })
})

describe('vinylValueSource', () => {
  const t: VinylTrackEntry = { id: 'a', position: 'A1', bpm: 120, camelot: '8A', detectedFields: ['camelot'], lookedUpFields: ['bpm'] }
  it('reports where each value came from', () => {
    expect(vinylValueSource(t, 'camelot')).toBe('detected')
    expect(vinylValueSource(t, 'bpm')).toBe('lookedUp')
    expect(vinylValueSource({ id: 'b', position: 'A1', bpm: 1, aiFields: ['bpm'] }, 'bpm')).toBe('ai')
    expect(vinylValueSource({ id: 'c', position: 'A1', bpm: 1 }, 'bpm')).toBe('manual')
    expect(vinylValueSource({ id: 'd', position: 'A1' }, 'camelot')).toBeUndefined()
  })
  it('mic detection and hand edits take over from looked-up values', () => {
    const looked: VinylTrackEntry = { id: 'a', position: 'A1', bpm: 120, camelot: '8A', lookedUpFields: ['bpm', 'camelot'] }
    const detected = applyVinylDetection(looked, { camelot: '9A', bpm: 122 })
    expect(detected).toMatchObject({ camelot: '9A', bpm: 122, detectedFields: ['camelot', 'bpm'] })
    expect(detected.lookedUpFields).toBeUndefined()
    expect(vinylValueSource(editVinylTrack(looked, { bpm: 118 }), 'bpm')).toBe('manual')
  })
})

describe('AI-estimated vinyl keys', () => {
  const collection: DiscogsCollectionEntry = {
    id: 'discogs-collection', username: 'u', syncedAt: 0, totalReleases: 1,
    releases: [{ releaseId: 1, title: 'EP', artist: 'DJ', formats: ['Vinyl'], genres: [], styles: ['House'], inLibrary: false }],
  }
  const build = (track: VinylTrackEntry) => buildVinylSongs(collection, { 1: { tracks: [track] } }, new Map<number, ManualData>(), new Set(), [])

  it('marks only AI-guessed keys as estimated', () => {
    expect(build({ id: 'a', position: 'A1', title: 'T', bpm: 124, camelot: '8A', aiFields: ['camelot'] })[0].keyEstimated).toBe(true)
    expect(build({ id: 'a', position: 'A1', title: 'T', bpm: 124, camelot: '8A', lookedUpFields: ['camelot'] })[0].keyEstimated).toBeUndefined()
    expect(build({ id: 'a', position: 'A1', title: 'T', bpm: 124, camelot: '8A' })[0].keyEstimated).toBeUndefined()
  })

  it('a clashing estimated key is penalised less than a clashing known key', () => {
    // Same clash (8A → 2B) for both candidates; only the estimated one should keep a fair chance.
    const base = (file: string, over: Partial<Song>): Song => ({
      file, artist: file, title: file, bpm: 124, key: 'x', camelot: '8A', energy: 0.5, genres: ['House'], duration: 300, ...over,
    })
    const prefs: DJPreferences = { setDuration: 15, venueType: 'Club', audienceAgeRange: 'Mixed', audiencePurpose: 'Dancing', occasionType: 'Peak time', genres: [] }
    const curve = [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }]
    const songs = [base('start', {}), base('known', { camelot: '2B' }), base('guess', { camelot: '2B', keyEstimated: true })]
    const set = generateSet(songs, prefs, curve)
    const order = set.map(t => t.file)
    expect(order[0]).toBe('start')
    expect(order[1]).toBe('guess')
    expect(ESTIMATED_KEY_NEUTRAL).toBeGreaterThan(0)
  })
})
