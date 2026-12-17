// Auto-tagger lookups: tags from the file itself, MusicBrainz (open data) and Discogs (the user's
// own Discogs login). Returns raw candidates — matching and choosing values happens in
// app/lib/autoTag.ts. Read-only: nothing here writes to files or to the databases.
import * as mm from 'music-metadata'

const USER_AGENT = 'DJFriend/1.3 ( https://ai-projects-oo.github.io/djfriend )'

/** Same shape as AutoTagCandidate in app/types/index.ts. */
export interface TagCandidate {
  source: 'file' | 'filename' | 'musicbrainz' | 'discogs'
  url?: string
  sourceScore?: number
  artist?: string
  title?: string
  album?: string
  label?: string
  catalogNumber?: string
  year?: number
  genres?: string[]
  isrc?: string
}

// ── Rate limiting: one request per host per interval, queued ──────────────────
const gates = new Map<string, Promise<void>>()
function throttle(host: string, ms: number): Promise<void> {
  const prev = gates.get(host) ?? Promise.resolve()
  const next = prev.then(() => new Promise<void>(r => setTimeout(r, ms)))
  gates.set(host, next)
  return prev
}

async function getJson<T>(url: string, host: string, intervalMs: number, headers: Record<string, string> = {}): Promise<T> {
  let r: Response | null = null
  // One retry after a back-off when the service asks us to slow down — never a retry loop
  for (let attempt = 0; attempt < 2; attempt++) {
    await throttle(host, attempt === 0 ? intervalMs : intervalMs * 3)
    r = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers } })
    if (r.status !== 429 && r.status !== 503) break
    if (attempt === 0) await new Promise(res => setTimeout(res, intervalMs * 2))
  }
  if (!r) throw new Error('no response')
  if (r.status === 429 || r.status === 503) throw new Error('busy — try again in a minute')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return await r.json() as T
}

/** MusicBrainz tags are lower-case folksonomy: "progressive house" → "Progressive House". */
const titleCase = (s: string) => s.replace(/(^|[\s-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase())
const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim() || undefined
/** Lucene-safe phrase for MusicBrainz queries. */
const phrase = (s: string) => s.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim()

// ── File tags ─────────────────────────────────────────────────────────────────
export async function readFileTags(filePath: string): Promise<TagCandidate | null> {
  try {
    const { common } = await mm.parseFile(filePath, { skipCovers: true, duration: false })
    return {
      source: 'file',
      artist: clean(common.artist),
      title: clean(common.title),
      album: clean(common.album),
      label: clean(common.label?.[0]),
      catalogNumber: clean(common.catalognumber?.[0]),
      year: common.year && common.year > 0 ? common.year : undefined,
      genres: common.genre?.flatMap(g => g.split(/[,;/]/)).map(g => g.trim()).filter(Boolean),
      isrc: clean(common.isrc?.[0]),
    }
  } catch { return null }
}

// ── MusicBrainz ───────────────────────────────────────────────────────────────
interface MbRecording {
  id: string
  score?: number
  title?: string
  'artist-credit'?: Array<{ name: string; joinphrase?: string }>
  'first-release-date'?: string
  isrcs?: string[]
  releases?: Array<{ id: string; title?: string; date?: string; status?: string }>
  tags?: Array<{ name: string; count?: number }>
}
interface MbRelease {
  title?: string
  date?: string
  status?: string
  'label-info'?: Array<{ 'catalog-number'?: string; label?: { name?: string } }>
}

const MB = 'https://musicbrainz.org/ws/2'
const MB_INTERVAL = 1100   // MusicBrainz allows 1 request/second

/** Official releases first, then oldest first — the original release. */
function byOriginal<T extends { status?: string; date?: string }>(a: T, b: T): number {
  return (a.status === 'Official' ? 0 : 1) - (b.status === 'Official' ? 0 : 1) || (a.date || '9999').localeCompare(b.date || '9999')
}

async function findMbRecordings(q: { artist: string; title: string; isrc?: string }): Promise<MbRecording[]> {
  if (q.isrc && /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/i.test(q.isrc)) {
    try {
      const data = await getJson<{ recordings?: MbRecording[] }>(
        `${MB}/isrc/${encodeURIComponent(q.isrc.toUpperCase())}?inc=artist-credits+tags&fmt=json`, 'musicbrainz', MB_INTERVAL)
      const recs = (data.recordings ?? []).map(r => ({ ...r, score: 100, isrcs: [q.isrc!.toUpperCase()] }))
      if (recs.length) return recs.slice(0, 3)
    } catch (err) {
      // 404 = ISRC not in MusicBrainz → fall back to text search
      if (!(err instanceof Error && err.message === 'HTTP 404')) console.warn('[auto-tag] MusicBrainz ISRC lookup failed:', err instanceof Error ? err.message : err)
    }
  }
  // Databases usually leave out "(Original Mix)"; keep real remix names in the query
  const title = q.title.replace(/\s*[([](original|extended|radio)( mix| version| edit)?[)\]]/gi, '').trim() || q.title
  const query = `recording:"${phrase(title)}"${q.artist ? ` AND artist:"${phrase(q.artist)}"` : ''}`
  const data = await getJson<{ recordings?: MbRecording[] }>(
    `${MB}/recording/?query=${encodeURIComponent(query)}&fmt=json&limit=5`, 'musicbrainz', MB_INTERVAL)
  return (data.recordings ?? []).filter(r => (r.score ?? 0) >= 60).slice(0, 3)
}

export async function lookupMusicBrainz(q: { artist: string; title: string; isrc?: string }): Promise<TagCandidate[]> {
  const recs = await findMbRecordings(q)
  const out: TagCandidate[] = recs.map(r => {
    const release = [...(r.releases ?? [])].sort(byOriginal)[0]
    const date = r['first-release-date'] || release?.date
    const year = date ? parseInt(date.slice(0, 4), 10) : NaN
    return {
      source: 'musicbrainz' as const,
      url: `https://musicbrainz.org/recording/${r.id}`,
      sourceScore: r.score,
      artist: clean(r['artist-credit']?.map(a => a.name + (a.joinphrase ?? '')).join('')),
      title: clean(r.title),
      album: clean(release?.title),
      year: Number.isFinite(year) && year > 1900 ? year : undefined,
      genres: (r.tags ?? []).filter(t => (t.count ?? 0) > 0).sort((a, b) => (b.count ?? 0) - (a.count ?? 0)).slice(0, 3).map(t => titleCase(t.name)),
      isrc: r.isrcs?.[0],
    }
  })

  // Album, label + catalogue number: browse the best match's releases (one request)
  const best = out[0]
  if (best && (best.sourceScore ?? 0) >= 80) {
    try {
      const id = recs[0].id
      const data = await getJson<{ releases?: MbRelease[] }>(`${MB}/release?recording=${id}&inc=labels&fmt=json&limit=25`, 'musicbrainz', MB_INTERVAL)
      const rel = [...(data.releases ?? [])].sort(byOriginal)[0]
      if (rel) {
        best.album = clean(rel.title) ?? best.album
        const li = rel['label-info']?.find(l => l.label?.name)
        best.label = clean(li?.label?.name)
        const cat = clean(li?.['catalog-number'])
        if (cat && cat.toLowerCase() !== '[none]') best.catalogNumber = cat
        if (best.year == null && rel.date) { const y = parseInt(rel.date.slice(0, 4), 10); if (y > 1900) best.year = y }
      }
    } catch { /* album/label are optional */ }
  }
  return out
}

// ── Discogs ───────────────────────────────────────────────────────────────────
interface DiscogsSearchResult {
  title?: string            // "Artist - Release"
  year?: string
  label?: string[]
  catno?: string
  genre?: string[]
  style?: string[]
  uri?: string
}

const DISCOGS_INTERVAL = 1100   // 60 requests/minute when authenticated

/** `authHeader` signs a GET for the user's Discogs login; null = not connected. */
export async function lookupDiscogs(
  q: { artist: string; title: string },
  authHeader: ((url: string) => string) | null,
): Promise<TagCandidate[]> {
  if (!authHeader) throw new Error('not connected (Settings → Discogs)')
  const track = q.title.replace(/\s*[([](original|extended|radio)( mix| version| edit)?[)\]]/gi, '').trim() || q.title
  const params = new URLSearchParams({ type: 'release', track, per_page: '5' })
  if (q.artist) params.set('artist', q.artist)
  const url = `https://api.discogs.com/database/search?${params}`
  const data = await getJson<{ results?: DiscogsSearchResult[] }>(url, 'discogs', DISCOGS_INTERVAL, { Authorization: authHeader(url) })
  return (data.results ?? []).slice(0, 3).map(r => {
    const dash = (r.title ?? '').indexOf(' - ')
    const artist = dash > 0 ? r.title!.slice(0, dash) : undefined
    const album = dash > 0 ? r.title!.slice(dash + 3) : r.title
    const year = r.year ? parseInt(r.year, 10) : NaN
    const styles = r.style?.length ? r.style : r.genre
    return {
      source: 'discogs' as const,
      url: r.uri ? `https://www.discogs.com${r.uri}` : undefined,
      // Discogs artist names carry a disambiguation suffix, e.g. "Adam Beyer (2)"
      artist: clean(artist?.replace(/\s*\(\d+\)$/, '').replace(/\*$/, '')),
      album: clean(album),
      label: clean(r.label?.[0]?.replace(/\s*\(\d+\)$/, '')),
      catalogNumber: r.catno && r.catno.toLowerCase() !== 'none' ? clean(r.catno) : undefined,
      year: Number.isFinite(year) && year > 1900 ? year : undefined,
      genres: styles?.slice(0, 3),
    }
  })
}

/** Everything known about one track: file tags + online matches. Never throws. */
export async function autoTagLookup(
  filePath: string | null,
  query: { artist: string; title: string },
  discogsAuth: ((url: string) => string) | null,
): Promise<{ candidates: TagCandidate[]; errors: string[] }> {
  const candidates: TagCandidate[] = []
  const errors: string[] = []
  const file = filePath ? await readFileTags(filePath) : null
  if (file) candidates.push(file)

  // Prefer the file's own artist/title for the search when the library entry has none
  const artist = query.artist || file?.artist || ''
  const title = query.title || file?.title || ''
  if (!title) return { candidates, errors: ['No title to search for'] }

  const [mb, dc] = await Promise.allSettled([
    lookupMusicBrainz({ artist, title, isrc: file?.isrc }),
    lookupDiscogs({ artist, title }, discogsAuth),
  ])
  if (mb.status === 'fulfilled') candidates.push(...mb.value)
  else errors.push(`MusicBrainz: ${mb.reason instanceof Error ? mb.reason.message : String(mb.reason)}`)
  if (dc.status === 'fulfilled') candidates.push(...dc.value)
  else errors.push(`Discogs: ${dc.reason instanceof Error ? dc.reason.message : String(dc.reason)}`)
  return { candidates, errors }
}
