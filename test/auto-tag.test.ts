import { describe, it, expect } from 'vitest'
import * as mm from 'music-metadata'
import {
  autoTagPatch, buildAutoTagSuggestions, filterAutoTagSuggestions, parseAutoTagScope, DEFAULT_AUTO_TAG_SCOPE, isJunkTag, matchConfidence, normalizeTagText,
  parseTagsFromFilename, textSimilarity, MIN_MATCH, OVERRIDE_MATCH, suggestFieldValue,
} from '../app/lib/autoTag'
import { parseFlac, readVorbisComments, setFlacTags } from '../src/flacTags'
import type { AutoTagCandidate, AutoTagLookup, Song } from '../app/types'
import type { TrackFormValues } from '../app/lib/autoTag'

const song = (p: Partial<Song> = {}): Song => ({
  file: 'Adam Beyer - Your Mind.mp3', filePath: '/music/Adam Beyer - Your Mind.mp3',
  artist: 'Adam Beyer', title: 'Your Mind', bpm: 128, key: 'A Minor', camelot: '8A', energy: 0.8, genres: ['Techno'], ...p,
})

const mb: AutoTagCandidate = {
  source: 'musicbrainz', sourceScore: 100, artist: 'Adam Beyer & Bart Skils', title: 'Your Mind',
  album: 'Your Mind', year: 2018, isrc: 'SE5BU1800001', genres: ['techno'],
}
const discogs: AutoTagCandidate = {
  source: 'discogs', artist: 'Adam Beyer', album: 'Your Mind', label: 'Drumcode', catalogNumber: 'DC178', year: 2018, genres: ['Techno'],
}
const lookup = (...c: AutoTagCandidate[]): AutoTagLookup => ({ candidates: c, errors: [] })
const field = (s: ReturnType<typeof buildAutoTagSuggestions>, f: string) => s.find(x => x.field === f)

describe('text helpers', () => {
  it('normalises noise away', () => {
    expect(normalizeTagText('Your Mind (Original Mix)')).toBe('your mind')
    expect(normalizeTagText('Âme feat. Dixon')).toBe('ame dixon')
    expect(normalizeTagText('A & B')).toBe('a and b')
  })
  it('scores similarity', () => {
    expect(textSimilarity('Your Mind', 'your mind (original mix)')).toBe(1)
    expect(textSimilarity('Your Mind', 'Something Else')).toBeLessThan(0.4)
    expect(textSimilarity('', 'x')).toBe(0)
  })
  it('detects junk tags', () => {
    for (const j of ['', 'Unknown Artist', 'Track 01', 'untitled', '07', 'VA']) expect(isJunkTag(j)).toBe(true)
    expect(isJunkTag('Adam Beyer')).toBe(false)
  })
  it('parses filenames', () => {
    expect(parseTagsFromFilename('/x/01 - Adam Beyer - Your Mind (Remix).mp3')).toEqual({ artist: 'Adam Beyer', title: 'Your Mind (Remix)' })
    expect(parseTagsFromFilename('Adam_Beyer - Your_Mind.flac')).toEqual({ artist: 'Adam Beyer', title: 'Your Mind' })
    expect(parseTagsFromFilename('JustATitle.wav')).toEqual({ title: 'JustATitle' })
  })
})

describe('matchConfidence', () => {
  const q = { artist: 'Adam Beyer', title: 'Your Mind' }
  it('trusts exact matches and ISRC', () => {
    expect(matchConfidence(q, { source: 'musicbrainz', artist: 'Adam Beyer', title: 'Your Mind' })).toBe(1)
    expect(matchConfidence({ ...q, isrc: 'X1' }, { source: 'musicbrainz', isrc: 'x1', artist: 'Nobody', title: 'Other' })).toBe(1)
  })
  it('rejects a different track by the same artist', () => {
    expect(matchConfidence(q, { source: 'musicbrainz', artist: 'Adam Beyer', title: 'Teach Me' })).toBeLessThan(MIN_MATCH)
  })
  it('matches artist lists in any order', () => {
    expect(matchConfidence({ artist: 'Bart Skils & Adam Beyer', title: 'Your Mind' }, { source: 'musicbrainz', artist: 'Adam Beyer & Bart Skils', title: 'Your Mind' })).toBeGreaterThanOrEqual(OVERRIDE_MATCH)
  })
  it('accepts Discogs releases without a track title', () => {
    expect(matchConfidence(q, discogs)).toBeGreaterThanOrEqual(OVERRIDE_MATCH)
  })
})

describe('buildAutoTagSuggestions', () => {
  it('fills empty fields from the best source per field, pre-ticked', () => {
    const s = buildAutoTagSuggestions(song(), lookup(mb, discogs))
    expect(field(s, 'label')).toMatchObject({ suggested: 'Drumcode', source: 'discogs', selected: true })
    expect(field(s, 'catalogNumber')).toMatchObject({ suggested: 'DC178', selected: true })
    expect(field(s, 'album')).toMatchObject({ suggested: 'Your Mind', source: 'musicbrainz', selected: true })
    expect(field(s, 'year')).toMatchObject({ value: 2018, selected: true })
    expect(field(s, 'isrc')).toMatchObject({ suggested: 'SE5BU1800001', selected: true })
  })

  it('does not suggest a value that is already there', () => {
    const s = buildAutoTagSuggestions(song({ label: 'Drumcode', catalogNumber: 'dc 178' }), lookup(discogs))
    expect(field(s, 'label')).toBeUndefined()
    expect(field(s, 'catalogNumber')).toBeUndefined()
    expect(field(s, 'genres')).toBeUndefined()   // "Techno" = "Techno"
  })

  it('suggests but does not pre-tick replacing a real artist with a different name', () => {
    const s = buildAutoTagSuggestions(song(), lookup(mb))
    const a = field(s, 'artist')
    expect(a?.suggested).toBe('Adam Beyer & Bart Skils')
    expect(a?.selected).toBe(false)
  })

  it('pre-ticks spelling fixes of the same name', () => {
    const s = buildAutoTagSuggestions(song({ artist: 'adam beyer' }), lookup({ ...mb, artist: 'Adam Beyer' }))
    expect(field(s, 'artist')).toMatchObject({ suggested: 'Adam Beyer', selected: true })
  })

  it('replaces junk artist/title from the file tags, then the filename', () => {
    const file: AutoTagCandidate = { source: 'file', artist: 'Adam Beyer', title: 'Your Mind', album: 'Your Mind EP', label: 'Drumcode' }
    const s = buildAutoTagSuggestions(song({ artist: 'Unknown Artist', title: 'Track 01' }), lookup(file))
    expect(field(s, 'artist')).toMatchObject({ suggested: 'Adam Beyer', source: 'file', selected: true })
    expect(field(s, 'title')).toMatchObject({ suggested: 'Your Mind', selected: true })
    expect(field(s, 'album')?.suggested).toBe('Your Mind EP')

    const s2 = buildAutoTagSuggestions(song({ artist: '', title: 'Track 01' }), lookup())
    expect(field(s2, 'artist')).toMatchObject({ suggested: 'Adam Beyer', source: 'filename', selected: true })
  })

  it('never drops the mix name from a title', () => {
    const s = buildAutoTagSuggestions(song({ title: 'Your Mind (Original Mix)' }), lookup({ ...mb, artist: 'Adam Beyer' }))
    expect(field(s, 'title')).toBeUndefined()
    const s2 = buildAutoTagSuggestions(song({ title: 'your mind (original mix)' }), lookup({ ...mb, artist: 'Adam Beyer', title: 'Your Mind (Original Mix)' }))
    expect(field(s2, 'title')).toMatchObject({ suggested: 'Your Mind (Original Mix)', selected: true })
  })

  it('never uses the filename over real tags', () => {
    const s = buildAutoTagSuggestions(song({ artist: 'Real Artist', title: 'Real Title' }), lookup())
    expect(s).toEqual([])
  })

  it('ignores matches for a different track', () => {
    const wrong: AutoTagCandidate = { source: 'musicbrainz', artist: 'Someone Else', title: 'Other Song', album: 'Nope', label: 'Nope' }
    expect(buildAutoTagSuggestions(song(), lookup(wrong))).toEqual([])
  })

  it('picks the earliest year among confident matches (original release)', () => {
    const reissue: AutoTagCandidate = { ...mb, year: 2023, album: 'Best Of' }
    const s = buildAutoTagSuggestions(song(), lookup(reissue, { ...mb, year: 2018 }))
    expect(field(s, 'year')?.value).toBe(2018)
  })

  it('replaces filled genres only on a confident match', () => {
    const s = buildAutoTagSuggestions(song({ genres: ['Electronic'] }), lookup({ ...discogs, genres: ['Techno', 'Peak Time'] }))
    expect(field(s, 'genres')).toMatchObject({ value: ['Techno', 'Peak Time'], selected: true })
  })
})

describe('autoTagPatch', () => {
  it('keeps only ticked fields, with the right types', () => {
    const s = buildAutoTagSuggestions(song(), lookup(mb, discogs))
    const patch = autoTagPatch(s.map(x => ({ ...x, selected: x.field !== 'isrc' && x.field !== 'artist' })))
    expect(patch).toMatchObject({ label: 'Drumcode', catalogNumber: 'DC178', year: 2018, album: 'Your Mind' })
    expect(patch.isrc).toBeUndefined()
    expect(patch.artist).toBeUndefined()
    expect(autoTagPatch([])).toEqual({})
  })
})

describe('Auto-tag scope (which tags to change)', () => {
  const all = () => buildAutoTagSuggestions(song({ genres: ['Electronic'] }), lookup(mb, { ...discogs, genres: ['Techno', 'Peak Time'] }))

  it('keeps everything with the default scope', () => {
    expect(filterAutoTagSuggestions(all(), DEFAULT_AUTO_TAG_SCOPE)).toEqual(all())
  })

  it('keeps only the chosen fields', () => {
    const s = filterAutoTagSuggestions(all(), { fields: ['label', 'catalogNumber'], overwrite: true })
    expect(s.map(x => x.field)).toEqual(['label', 'catalogNumber'])
    expect(autoTagPatch(s)).toEqual({ label: 'Drumcode', catalogNumber: 'DC178' })
  })

  it('only fills empty fields when overwrite is off', () => {
    const s = filterAutoTagSuggestions(all(), { fields: DEFAULT_AUTO_TAG_SCOPE.fields, overwrite: false })
    expect(s.some(x => x.field === 'genres')).toBe(false)   // genres already set
    expect(s.some(x => x.field === 'artist')).toBe(false)
    expect(s.some(x => x.field === 'label')).toBe(true)     // empty → filled
  })

  it('parses a stored scope safely', () => {
    expect(parseAutoTagScope({ fields: ['label', 'bogus', 'year'], overwrite: false })).toEqual({ fields: ['label', 'year'], overwrite: false })
    expect(parseAutoTagScope({ fields: [] })).toEqual({ fields: [], overwrite: true })
    expect(parseAutoTagScope(null)).toEqual(DEFAULT_AUTO_TAG_SCOPE)
    expect(parseAutoTagScope('x')).toEqual(DEFAULT_AUTO_TAG_SCOPE)
  })
})

// ── FLAC tag writer ──────────────────────────────────────────────────────────

function block(type: number, data: Buffer, last: boolean): Buffer {
  const h = Buffer.alloc(4); h[0] = (last ? 0x80 : 0) | type; h.writeUIntBE(data.length, 1, 3)
  return Buffer.concat([h, data])
}
function vorbis(comments: string[]): Buffer {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const v = Buffer.from('ref libFLAC')
  return Buffer.concat([u32(v.length), v, u32(comments.length), ...comments.flatMap(c => { const b = Buffer.from(c); return [u32(b.length), b] })])
}
function streamInfo(): Buffer {
  const b = Buffer.alloc(34)
  b.writeUInt16BE(4096, 0); b.writeUInt16BE(4096, 2)
  // 44100 Hz, 2 channels, 16 bits: 20 bits rate | 3 bits ch-1 | 5 bits bps-1 | 36 bits samples
  b.writeUInt32BE((44100 << 12) | (1 << 9) | (15 << 4), 10)
  return b
}
const AUDIO = Buffer.from([0xff, 0xf8, 1, 2, 3, 4, 5, 6, 7, 8, 9])

describe('FLAC tags', () => {
  const withTags = Buffer.concat([Buffer.from('fLaC'), block(0, streamInfo(), false),
    block(4, vorbis(['TITLE=Old', 'ARTIST=Someone', 'COMMENT=keep me']), false), block(1, Buffer.alloc(100), true), AUDIO])
  const noTags = Buffer.concat([Buffer.from('fLaC'), block(0, streamInfo(), true), AUDIO])

  it('replaces given fields, keeps the others and the audio', () => {
    const out = setFlacTags(withTags, { title: 'New', LABEL: 'Drumcode', GENRE: ['Techno', 'Peak Time'] })
    const { blocks, audio } = parseFlac(out)
    expect(audio.equals(AUDIO)).toBe(true)
    expect(blocks.map(b => b.type)).toEqual([0, 4, 1])
    const { comments, vendor } = readVorbisComments(blocks[1].data)
    expect(vendor).toBe('ref libFLAC')
    expect(comments).toEqual(['ARTIST=Someone', 'COMMENT=keep me', 'TITLE=New', 'LABEL=Drumcode', 'GENRE=Techno', 'GENRE=Peak Time'])
  })

  it('removes a field given an empty value', () => {
    const { blocks } = parseFlac(setFlacTags(withTags, { ARTIST: '' }))
    expect(readVorbisComments(blocks[1].data).comments).toEqual(['TITLE=Old', 'COMMENT=keep me'])
  })

  it('adds a comment block after STREAMINFO and moves the last-block flag', () => {
    const out = setFlacTags(noTags, { ALBUM: 'Your Mind' })
    expect(out[4] & 0x80).toBe(0)                     // STREAMINFO no longer last
    const { blocks, audio } = parseFlac(out)
    expect(blocks.map(b => b.type)).toEqual([0, 4])
    expect(audio.equals(AUDIO)).toBe(true)
  })

  it('is readable by music-metadata', async () => {
    const out = setFlacTags(noTags, { ARTIST: 'Adam Beyer', ALBUM: 'Your Mind', LABEL: 'Drumcode', CATALOGNUMBER: 'DC178', ISRC: 'SE5BU1800001', DATE: '2018' })
    const { common } = await mm.parseBuffer(out, { mimeType: 'audio/flac' }, { duration: false })
    expect(common.artist).toBe('Adam Beyer')
    expect(common.album).toBe('Your Mind')
    expect(common.label).toEqual(['Drumcode'])
    expect(common.catalognumber).toEqual(['DC178'])
    expect(common.isrc).toEqual(['SE5BU1800001'])
    expect(common.year).toBe(2018)
  })

  it('rejects non-FLAC data', () => {
    expect(() => setFlacTags(Buffer.from('ID3xxxxxxx'), { TITLE: 'x' })).toThrow('Not a FLAC file')
  })
})

describe('suggestFieldValue (Get Info "Look up")', () => {
  const form = (p: Partial<TrackFormValues> = {}): TrackFormValues => ({
    title: 'Your Mind', artist: 'Adam Beyer', genres: '', album: '', label: '', catalogNumber: '', year: '', ...p,
  })

  it('fills empty fields from a confident match', () => {
    const s = song({ genres: [] })
    expect(suggestFieldValue(s, form(), lookup(mb, discogs), 'label')).toBe('Drumcode')
    expect(suggestFieldValue(s, form(), lookup(mb, discogs), 'catalogNumber')).toBe('DC178')
    expect(suggestFieldValue(s, form(), lookup(mb, discogs), 'year')).toBe('2018')
    expect(suggestFieldValue(s, form(), lookup(mb, discogs), 'album')).toBe('Your Mind')
  })

  it('joins genres as form text', () => {
    expect(suggestFieldValue(song({ genres: [] }), form(), lookup(discogs), 'genres')).toBe('Techno')
  })

  it('returns null when nothing matches the track', () => {
    const other: AutoTagCandidate = { source: 'discogs', artist: 'Someone Else', title: 'Different Song', label: 'Nope' }
    expect(suggestFieldValue(song(), form(), lookup(other), 'label')).toBeNull()
    expect(suggestFieldValue(song(), form(), lookup(), 'label')).toBeNull()
  })

  it('uses the values typed in the form, not the saved ones', () => {
    // Saved title is junk; the user typed the real one — the match should now succeed
    const s = song({ title: 'Track 01', genres: [] })
    expect(suggestFieldValue(s, form({ title: 'Your Mind' }), lookup(discogs), 'label')).toBe('Drumcode')
  })

  it('ignores an unparsable year in the form', () => {
    expect(suggestFieldValue(song({ genres: [] }), form({ year: 'abc' }), lookup(discogs), 'year')).toBe('2018')
  })
})
