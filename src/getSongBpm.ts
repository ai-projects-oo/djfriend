/**
 * GetSongBPM lookups for vinyl tracks (read-only). Needs the user's free API key
 * (Settings → Vinyl data). Their terms require a visible link back to getsongbpm.com wherever
 * the data is shown — see the Crates tab footer and docs/index.html.
 * Matching results to tracks happens in the app (app/lib/getSongBpm.ts).
 */
const BASE = 'https://api.getsong.co'
// The API allows 3000 requests/hour (exceeding it blocks the key for an hour).
// One request at a time, ≥ 1.5 s apart, keeps us at ≤ 2400/hour.
const GAP_MS = 1500
let gate: Promise<void> = Promise.resolve()
function throttle(): Promise<void> {
  const prev = gate
  gate = prev.then(() => new Promise<void>(r => setTimeout(r, GAP_MS)))
  return prev
}

export async function getSongBpmSearch(apiKey: string, title: string, artist?: string): Promise<{ status: number; body: unknown }> {
  await throttle()
  const lookup = artist?.trim() ? `song:${title} artist:${artist}` : title
  const type = artist?.trim() ? 'both' : 'song'
  const url = `${BASE}/search/?type=${type}&lookup=${encodeURIComponent(lookup)}&limit=10`
  // Key in the X-API-KEY header, not the URL, so it never lands in logs
  const r = await fetch(url, { headers: { 'X-API-KEY': apiKey, 'User-Agent': 'DJFriend/1.0 +https://djfriend.app', Accept: 'application/json' } })
  const body = await r.json().catch(() => null)
  return { status: r.status, body }
}

export interface VinylLookupResult { position: string; title: string; response: unknown }

/** Raw search responses for each track of a release. Stops early (and says why) on a rejected key or the rate limit. */
export async function lookupVinylTracks(
  apiKey: string,
  artist: string,
  tracks: Array<{ position: string; title: string }>,
): Promise<{ results: VinylLookupResult[]; error?: string }> {
  const results: VinylLookupResult[] = []
  for (const t of tracks.slice(0, 24)) {
    if (!t.title?.trim()) continue
    try {
      const res = await getSongBpmSearch(apiKey, t.title, artist)
      if (res.status === 401 || res.status === 403) return { results, error: 'GetSongBPM rejected the API key.' }
      if (res.status === 429) return { results, error: 'GetSongBPM limit reached (3000 lookups/hour) — try again in an hour.' }
      results.push({ position: t.position, title: t.title, response: res.status === 200 ? res.body : null })
    } catch {
      results.push({ position: t.position, title: t.title, response: null })
    }
  }
  return { results }
}
