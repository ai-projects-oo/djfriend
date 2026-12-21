import path from 'path'
import fs from 'fs'
import os from 'os'
import crypto from 'crypto'
import { promisify } from 'util'
import { execFile } from 'child_process'
import Busboy from 'busboy'
import * as mm from 'music-metadata'
import { checkAudioQuality } from './audioQuality.js'
import { autoTagLookup } from './autoTag.js'
import { writeFlacTags } from './flacTags.js'
import NodeID3 from 'node-id3'
import { scanFolder } from './scanner.js'
import { analyzeAudio, analyzePcm } from './analyzer.js'
import { toCamelot } from './camelot.js'
import { authenticate, getArtistGenres, searchTrack } from './spotify.js'
import { readSettings, writeSettings, getSettingsDir } from './settings.js'
import { deriveSemanticTags, genreVocalType } from './ai.js'
import { trainOnVectors, isValidModelWeights } from './mlTrain.js'
import type { ModelWeights } from './mlTrain.js'
import { upstashEnabled, redisGet, redisSet, redisCommand } from './upstash.js'
import { createRelay, fileStorage, RELAY_LIMITS } from './syncRelay.js'
import { upstashStorage } from './relayUpstash.js'
import type { SemanticTags } from './ai.js'
import { normalizeBpm } from './normalize-bpm.js'
import type { IncomingMessage, ServerResponse } from 'http'
import { readProfile, writeProfile, readLeads, writeLeads, upsertLead, updateLead, deleteLead } from './gigfinder/store.js'
import type { GigLead } from './gigfinder/types.js'
import { loadResults, saveResults, forgetResults, resolveResultKeys } from './results-store.js'
import { liteResults, liteSong } from './waveformLite.js'
import { validateExportJob, runMusicExport } from './apple-music-export.js'
import { readMusicLibrary } from './apple-music-library.js'


export const AUDIO_EXTENSIONS = new Set(['.mp3', '.flac', '.aac', '.m4a', '.wav', '.ogg', '.opus'])

function semverGt(a: string, b: string): boolean {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  }
  return false
}
const execFileAsync = promisify(execFile)
export const APPLE_RESULTS_PATH = path.join(os.homedir(), 'Music', 'djfriend-results-v3.json')
export const HISTORY_PATH = path.join(os.homedir(), 'Music', 'djfriend-history.json')
export const PLAYLISTS_PATH = path.join(os.homedir(), 'Music', 'djfriend-playlists.json')

// Community telemetry — persisted to disk so data survives server restarts
const TELEMETRY_DIR = getSettingsDir()
const TELEMETRY_VECTORS_PATH   = path.join(TELEMETRY_DIR, 'telemetry-vectors.jsonl')
const TELEMETRY_NEGATIVES_PATH = path.join(TELEMETRY_DIR, 'telemetry-negatives.jsonl')
const COMMUNITY_MODEL_PATH     = path.join(TELEMETRY_DIR, 'community-model.json')
const RETRAIN_EVERY = 50
const MAX_VECTORS   = 10_000
const MAX_NEGATIVES = 2_000

let communityVectors: number[][] = []
let communityNegatives: number[][] = []
let communityModel: ModelWeights | null = null
let vectorsSinceLastTrain = 0

// Load persisted vectors on startup
try {
  fs.mkdirSync(TELEMETRY_DIR, { recursive: true })
  if (fs.existsSync(TELEMETRY_VECTORS_PATH)) {
    const lines = fs.readFileSync(TELEMETRY_VECTORS_PATH, 'utf-8').split('\n').filter(Boolean)
    for (const line of lines) {
      try {
        const v = JSON.parse(line) as unknown
        if (Array.isArray(v) && v.length === 18 && (v as number[]).every(n => typeof n === 'number')) communityVectors.push(v as number[])
      } catch { /* skip */ }
    }
    if (communityVectors.length > MAX_VECTORS) communityVectors = communityVectors.slice(-MAX_VECTORS)
    console.log(`[telemetry] loaded ${communityVectors.length} persisted vectors`)
  }
} catch { /* non-fatal */ }

// Load persisted negatives on startup
try {
  if (fs.existsSync(TELEMETRY_NEGATIVES_PATH)) {
    const lines = fs.readFileSync(TELEMETRY_NEGATIVES_PATH, 'utf-8').split('\n').filter(Boolean)
    for (const line of lines) {
      try {
        const v = JSON.parse(line) as unknown
        if (Array.isArray(v) && v.length === 18 && (v as number[]).every(n => typeof n === 'number')) communityNegatives.push(v as number[])
      } catch { /* skip */ }
    }
    if (communityNegatives.length > MAX_NEGATIVES) communityNegatives = communityNegatives.slice(-MAX_NEGATIVES)
    console.log(`[telemetry] loaded ${communityNegatives.length} persisted negatives`)
  }
} catch { /* non-fatal */ }

// Load persisted community model on startup
try {
  if (fs.existsSync(COMMUNITY_MODEL_PATH)) {
    const saved = JSON.parse(fs.readFileSync(COMMUNITY_MODEL_PATH, 'utf-8')) as unknown
    if (isValidModelWeights(saved)) {
      communityModel = saved
      console.log(`[telemetry] loaded community model v${communityModel.version} (${communityModel.trainedSamples} samples)`)
    }
  }
} catch { /* non-fatal */ }

function persistVectors() {
  try {
    fs.writeFileSync(TELEMETRY_VECTORS_PATH, communityVectors.map(v => JSON.stringify(v)).join('\n') + '\n', 'utf-8')
    fs.writeFileSync(TELEMETRY_NEGATIVES_PATH, communityNegatives.map(v => JSON.stringify(v)).join('\n') + '\n', 'utf-8')
  } catch { /* non-fatal */ }
  if (upstashEnabled) {
    redisSet('djfriend:vectors', JSON.stringify(communityVectors.slice(-5000))).catch(() => {})
    redisSet('djfriend:negatives', JSON.stringify(communityNegatives.slice(-1000))).catch(() => {})
  }
}

function maybeTrain() {
  if (vectorsSinceLastTrain < RETRAIN_EVERY) return
  vectorsSinceLastTrain = 0
  const positives = communityVectors.slice(-5000)
  const negatives = communityNegatives.slice(-1000)
  setImmediate(() => {
    communityModel = trainOnVectors(communityModel, positives, negatives, 2, 0.004)
    const json = JSON.stringify(communityModel)
    console.log(`[telemetry] model updated — v${communityModel.version}, ${communityModel.trainedSamples} samples, ${negatives.length} real negatives`)
    try { fs.writeFileSync(COMMUNITY_MODEL_PATH, json, 'utf-8') } catch { /* non-fatal */ }
    if (upstashEnabled) redisSet('djfriend:community-model', json).catch(() => {})
  })
}

// On startup: sync from Redis in background (Redis wins if it has more data than local files)
async function loadFromRedis() {
  if (!upstashEnabled) return
  try {
    const [modelJson, vectorsJson, negativesJson] = await Promise.all([
      redisGet('djfriend:community-model'),
      redisGet('djfriend:vectors'),
      redisGet('djfriend:negatives'),
    ])
    if (vectorsJson) {
      const parsed = JSON.parse(vectorsJson) as unknown
      if (Array.isArray(parsed) && parsed.length > communityVectors.length) {
        const valid = (parsed as unknown[]).filter(v => Array.isArray(v) && (v as number[]).length === 18) as number[][]
        communityVectors.splice(0, communityVectors.length, ...valid)
        console.log(`[telemetry] Redis: synced ${communityVectors.length} vectors`)
        try { fs.writeFileSync(TELEMETRY_VECTORS_PATH, communityVectors.map(v => JSON.stringify(v)).join('\n') + '\n', 'utf-8') } catch { /* ignore */ }
      }
    }
    if (negativesJson) {
      const parsed = JSON.parse(negativesJson) as unknown
      if (Array.isArray(parsed) && parsed.length > communityNegatives.length) {
        const valid = (parsed as unknown[]).filter(v => Array.isArray(v) && (v as number[]).length === 18) as number[][]
        communityNegatives.splice(0, communityNegatives.length, ...valid)
        console.log(`[telemetry] Redis: synced ${communityNegatives.length} negatives`)
        try { fs.writeFileSync(TELEMETRY_NEGATIVES_PATH, communityNegatives.map(v => JSON.stringify(v)).join('\n') + '\n', 'utf-8') } catch { /* ignore */ }
      }
    }
    if (modelJson) {
      const parsed = JSON.parse(modelJson) as unknown
      if (isValidModelWeights(parsed) && (!communityModel || parsed.trainedSamples > communityModel.trainedSamples)) {
        communityModel = parsed
        console.log(`[telemetry] Redis: synced model v${communityModel.version} (${communityModel.trainedSamples} samples)`)
        try { fs.writeFileSync(COMMUNITY_MODEL_PATH, modelJson, 'utf-8') } catch { /* ignore */ }
      }
    }
  } catch (e) {
    console.log('[telemetry] Redis sync skipped:', e instanceof Error ? e.message : String(e))
  }
}
loadFromRedis().catch(() => {})

export interface AppSong {
  filePath: string
  file: string
  artist: string
  title: string
  duration?: number
  dateAdded?: number   // Unix timestamp (seconds)
  spotifyArtist?: string
  spotifyTitle?: string
  bpm: number
  key: string
  camelot: string
  keyConfidence?: number
  keyVersion?: number
  energy: number
  genres: string[]
  genresFromSpotify?: boolean
  year?: number
  comment?: string
  album?: string
  label?: string
  catalogNumber?: string
  isrc?: string
  semanticTags?: SemanticTags
  waveform?: number[]
  frequencyWaveform?: { bass: number[]; mid: number[]; high: number[] }
  vocalTimeline?: number[]
}

interface DiscogsRawRelease {
  id: number
  basic_information: {
    id: number
    title: string
    artists: Array<{ name: string }>
    year: number
    formats: Array<{ name: string }>
    genres: string[]
    styles: string[]
    thumb?: string
    cover_image?: string
  }
}

function parseDiscogsReleases(raw: DiscogsRawRelease[]) {
  return raw.map(r => {
    const info = r.basic_information
    const artist = info.artists.map(a => a.name.replace(/\s*\(\d+\)$/, '')).join(', ')
    const thumb      = info.thumb        && !info.thumb.includes('spacer.gif')        ? info.thumb        : undefined
    const coverImage = info.cover_image  && !info.cover_image.includes('spacer.gif') ? info.cover_image  : undefined
    return {
      releaseId: info.id,
      title:     info.title,
      artist,
      year:      info.year || undefined,
      formats:   info.formats.map(f => f.name),
      genres:    info.genres ?? [],
      styles:    info.styles ?? [],
      inLibrary: false as boolean,
      ...(thumb      ? { thumb }      : {}),
      ...(coverImage ? { coverImage } : {}),
    }
  })
}

function discogsAuthHeader(opts: {
  method: string; url: string;
  consumerKey: string; consumerSecret: string;
  token?: string; tokenSecret?: string;
  callbackUrl?: string; verifier?: string;
}): string {
  const nonce = crypto.randomBytes(16).toString('hex')
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const sig = `${encodeURIComponent(opts.consumerSecret)}&${encodeURIComponent(opts.tokenSecret ?? '')}`
  const parts: Record<string, string> = {
    oauth_consumer_key:      opts.consumerKey,
    oauth_nonce:             nonce,
    oauth_signature:         sig,
    oauth_signature_method:  'PLAINTEXT',
    oauth_timestamp:         timestamp,
    oauth_version:           '1.0',
  }
  if (opts.token)       parts.oauth_token    = opts.token
  if (opts.callbackUrl) parts.oauth_callback = opts.callbackUrl
  if (opts.verifier)    parts.oauth_verifier = opts.verifier
  const header = Object.entries(parts).map(([k, v]) => `${k}="${encodeURIComponent(v)}"`).join(', ')
  return `OAuth ${header}`
}

/** Songs for the window (array or results-shaped object) with short waveforms. */
function liteSongs(songs: unknown): unknown {
  if (Array.isArray(songs)) return songs.map(x => (x && typeof x === 'object' ? liteSong(x as object) : x))
  return songs && typeof songs === 'object' ? liteResults(songs as Record<string, unknown>) : songs
}

type NextFn = (err?: unknown) => void
type Middleware = (req: IncomingMessage, res: ServerResponse, next: NextFn) => void
export interface MiddlewareApp { use(fn: Middleware): void; use(path: string, fn: Middleware): void }

function collectAudioDirs(rootPath: string): string[] {
  const folders: string[] = []
  function walk(currentPath: string): void {
    let hasAudio = false
    const entries = fs.readdirSync(currentPath, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) hasAudio = true
    }
    if (hasAudio) folders.push(currentPath)
    for (const entry of entries) {
      if (entry.isDirectory()) walk(path.join(currentPath, entry.name))
    }
  }
  walk(rootPath)
  return folders
}

const MAX_BODY_BYTES = 10 * 1024 * 1024  // 10 MB hard cap on all JSON bodies

export function readJsonBody(req: NodeJS.ReadableStream): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) { reject(Object.assign(new Error('Payload too large'), { code: 413 })); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'))) }
      catch (err) { reject(err) }
    })
    req.on('error', reject)
  })
}

// Returns true only if p is inside at least one of the allowed root directories
function isPathAllowed(p: string, ...roots: (string | null | undefined)[]): boolean {
  const resolved = path.resolve(p)
  return roots.some(r => r && (resolved === path.resolve(r) || resolved.startsWith(path.resolve(r) + path.sep)))
}

function toSafeRelative(input: string): string | null {
  const normalized = input.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized.includes('\0')) return null
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length === 0 || parts.some(p => p === '..')) return null
  return parts.join('/')
}

function isAppSong(value: unknown): value is AppSong {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.filePath === 'string' && typeof v.file === 'string' &&
    typeof v.artist === 'string' && typeof v.title === 'string' &&
    typeof v.bpm === 'number' && typeof v.key === 'string' &&
    typeof v.camelot === 'string' && typeof v.energy === 'number' && Array.isArray(v.genres)
}


function normalizePathKey(p: string): string {
  return path.normalize(p).normalize('NFC')
}

function readExistingResultsFile(filePath: string): Record<string, AppSong> {
  if (!fs.existsSync(filePath)) return {}
  try {
    const raw = loadResults<unknown>(filePath) as unknown
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
    const out: Record<string, AppSong> = {}
    for (const [rawKey, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!isAppSong(value)) continue
      const key = normalizePathKey(rawKey)
      // Skip if we already have an entry for this normalized key
      if (out[key]) continue
      // Normalize the file/filePath fields to match the normalized key
      out[key] = { ...value, file: normalizePathKey(value.file), ...(value.filePath ? { filePath: normalizePathKey(value.filePath) } : {}) }
    }
    return out
  } catch { return {} }
}

function readExistingResults(rootPath: string): Record<string, AppSong> {
  return readExistingResultsFile(path.join(rootPath, 'results.json'))
}

interface AppleMusicTrack { filePath: string; file: string; artist: string | null; title: string; duration: number | null; dateAdded?: number }

/**
 * Percentile-normalize energy values across the full library so they span 0–1.
 *
 * The raw ZCR+RMS formula produces values in a narrow band (e.g. 0.5–0.9 for a
 * library that's mostly medium-high energy).  Percentile normalization maps the
 * lowest-energy track to 0.0 and the highest-energy track to 1.0, with all
 * others spread linearly by rank.  This is purely audio-based — no filename tags
 * are used.  Values update in-place on the resultsJson map.
 */
/** Key-detection metadata to store alongside key/camelot (absent for Spotify-sourced keys). */
function keyMeta(f: { keyConfidence?: number; keyVersion?: number }): Pick<AppSong, 'keyConfidence' | 'keyVersion'> {
  return {
    ...(f.keyConfidence != null ? { keyConfidence: f.keyConfidence } : {}),
    ...(f.keyVersion != null ? { keyVersion: f.keyVersion } : {}),
  }
}

function normalizeLibraryEnergy(resultsJson: Record<string, AppSong>): void {
  const entries = Object.entries(resultsJson).filter(([, s]) => typeof s.energy === 'number')
  if (entries.length < 2) return
  entries.sort(([, a], [, b]) => (a.energy as number) - (b.energy as number))
  const n = entries.length
  entries.forEach(([key], i) => {
    resultsJson[key] = { ...resultsJson[key], energy: Math.round((i / (n - 1)) * 1000) / 1000 }
  })
}

async function listAppleMusicPlaylists(): Promise<Array<{ name: string; count: number }>> {
  const rs = String.fromCharCode(30), us = String.fromCharCode(31)
  const script = `set outputLines to {}\ntell application "Music"\n  repeat with p in (every user playlist)\n    try\n      if class of p is not folder playlist then\n        set pName to (name of p) as text\n        set pCount to (count of tracks of p) as text\n        set end of outputLines to pName & "${us}" & pCount\n      end if\n    end try\n  end repeat\nend tell\nset AppleScript's text item delimiters to "${rs}"\nreturn outputLines as text`
  const { stdout } = await execFileAsync('osascript', ['-e', script], { maxBuffer: 1 * 1024 * 1024 })
  return (stdout.trim() ? stdout.trim().split(rs) : [])
    .map(row => { const [name, countStr] = row.split(us); return { name: (name ?? '').trim(), count: parseInt(countStr ?? '0', 10) || 0 } })
    .filter(p => p.name)
}

async function listAppleMusicTracks(playlistName: string): Promise<AppleMusicTrack[]> {
  const rs = String.fromCharCode(30), us = String.fromCharCode(31)
  const esc = playlistName.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  const script = `set outputLines to {}\ntell application "Music"\n\trepeat with t in (every track of user playlist "${esc}")\n\t\ttry\n\t\t\tset trackLocation to location of t\n\t\t\tif trackLocation is missing value then\n\t\t\t\terror "skip"\n\t\t\tend if\n\t\t\tset trackPath to POSIX path of trackLocation\n\t\t\tset trackName to (name of t) as text\n\t\t\tset trackArtist to ""\n\t\t\ttry\n\t\t\t\tset trackArtist to (artist of t) as text\n\t\t\tend try\n\t\t\tset trackDuration to ""\n\t\t\ttry\n\t\t\t\tset trackDuration to (duration of t) as text\n\t\t\tend try\n\t\t\tset trackAdded to ""\n\t\t\ttry\n\t\t\t\tset dAdded to date added of t\n\t\t\t\tset trackAdded to ((year of dAdded) as text) & "-" & ((month of dAdded as integer) as text) & "-" & ((day of dAdded) as text)\n\t\t\tend try\n\t\t\tset end of outputLines to trackPath & "${us}" & trackArtist & "${us}" & trackName & "${us}" & trackDuration & "${us}" & trackAdded\n\t\tend try\n\tend repeat\nend tell\nset AppleScript's text item delimiters to "${rs}"\nreturn outputLines as text`
  const { stdout } = await execFileAsync('osascript', ['-e', script], { maxBuffer: 64 * 1024 * 1024 })
  const tracks: AppleMusicTrack[] = []
  for (const row of (stdout.trim() ? stdout.trim().split(rs) : [])) {
    const [rawPath, rawArtist, rawTitle, rawDuration, rawAdded] = row.split(us)
    const filePath = (rawPath ?? '').trim()
    if (!filePath) continue
    const ext = path.extname(filePath).toLowerCase()
    if (!AUDIO_EXTENSIONS.has(ext) || !fs.existsSync(filePath)) continue
    let dateAdded: number | undefined
    if (rawAdded?.trim()) {
      const parts = rawAdded.trim().split('-')
      if (parts.length === 3) {
        const d = new Date(parseInt(parts[0] ?? '0'), parseInt(parts[1] ?? '1') - 1, parseInt(parts[2] ?? '1'))
        if (!isNaN(d.getTime())) dateAdded = Math.floor(d.getTime() / 1000)
      }
    }
    tracks.push({ filePath, file: path.basename(filePath), artist: (rawArtist ?? '').trim() || null, title: (rawTitle ?? '').trim() || path.basename(filePath, ext), duration: Number.isFinite(Number(rawDuration)) ? Number(rawDuration) : null, dateAdded })
  }
  return tracks
}

async function parseUploadedFolder(req: NodeJS.ReadableStream & { headers: Record<string, string | string[] | undefined> }): Promise<{ tempRoot: string; rootPath: string; rootLabel: string }> {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'djfriend-upload-'))
  const writeTasks: Promise<void>[] = []
  const rootLabels = new Set<string>()
  await new Promise<void>((resolve, reject) => {
    const bb = Busboy({ headers: req.headers, preservePath: true })
    bb.on('file', (_fieldName, file, info) => {
      const safeRelative = toSafeRelative(info.filename)
      if (!safeRelative) { file.resume(); return }
      const [rootLabel] = safeRelative.split('/')
      if (rootLabel) rootLabels.add(rootLabel)
      const outPath = path.join(tempRoot, safeRelative)
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      writeTasks.push(new Promise<void>((res, rej) => {
        const out = fs.createWriteStream(outPath)
        out.on('finish', res); out.on('error', rej); file.on('error', rej); file.pipe(out)
      }))
    })
    bb.on('error', reject); bb.on('finish', resolve); req.pipe(bb)
  })
  await Promise.all(writeTasks)
  if (rootLabels.size !== 1) throw new Error('Please upload exactly one root folder at a time.')
  const [rootLabel] = Array.from(rootLabels)
  if (!rootLabel) throw new Error('Could not determine selected root folder.')
  const rootPath = path.join(tempRoot, rootLabel)
  if (!fs.existsSync(rootPath)) throw new Error('Uploaded folder payload was empty.')
  return { tempRoot, rootPath, rootLabel }
}

// ─── Shared audio-analysis pipeline ───────────────────────────────────────────
// Handles: parallel audio decode (per-core worker pool) + concurrent AI drainer
// + Spotify lookups + cache fast-path + error logging + failure counts.
// Used by /api/analyze-folder, /api/analyze-apple-music, /api/analyze-paths.

export interface PipelineTrack {
  filePath: string
  file: string              // display name
  cacheKey: string          // key into results.json
  artist: string | null     // may be null — Spotify search will use title only
  title: string
  duration?: number
  dateAdded?: number
  localGenres?: string[]    // if caller already read ID3 tags
}

export interface PipelineOptions {
  tracks: PipelineTrack[]
  existing: Record<string, AppSong>
  resultsPath: string
  label: string
  bpmHint?: { min: number; max: number }         // optional octave-correction hint for untagged tracks
  folderFor?: (track: PipelineTrack) => string   // for progress events on multi-folder scans
}

export interface PipelineResult {
  total: number
  analyzed: number
  songs: AppSong[]
  resultsJson: Record<string, AppSong>
  failures: { decode: number; key: number; exception: number }
}

const AUDIO_CONCURRENCY = 3  // main-thread concurrency — audio workers own the real parallelism

async function runAudioPipeline(opts: PipelineOptions, writeEvent: (e: Record<string, unknown>) => void): Promise<PipelineResult> {
  const { tracks, existing, resultsPath, label, bpmHint, folderFor } = opts
  const t0 = Date.now()
  const { spotifyClientId: SPOTIFY_CLIENT_ID, spotifyClientSecret: SPOTIFY_CLIENT_SECRET } = readSettings()
  const hasSpotify = !!(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET)
  let token: string | null = null
  if (hasSpotify) {
    try { token = await authenticate(SPOTIFY_CLIENT_ID!, SPOTIFY_CLIENT_SECRET!) }
    catch (err) { console.warn(`[analyzer] Spotify auth failed — continuing without Spotify lookups:`, err instanceof Error ? err.message : err) }
  }

  const resultsJson: Record<string, AppSong> = { ...existing }
  const cachedCount = tracks.filter(t => !!existing[t.cacheKey]).length
  console.log(`[analyzer] "${label}" — ${tracks.length} tracks (${cachedCount} cached, ${tracks.length - cachedCount} to decode · spotify=${hasSpotify ? (token ? 'on' : 'auth-failed') : 'off'})`)

  const failures = { decode: 0, key: 0, exception: 0 }
  let completed = 0
  let nextIdx = 0

  async function processTrack(t: PipelineTrack): Promise<void> {
    const key = t.cacheKey
    const cached = existing[key]
    if (cached) {
      // Merge optional fields from fresh track metadata into cached entry
      if (cached.duration == null && t.duration != null) cached.duration = t.duration
      else if (cached.duration == null) { try { const meta = await mm.parseFile(t.filePath, { duration: true }); if (meta.format.duration != null) cached.duration = meta.format.duration } catch { /* tag read non-fatal */ } }
      const MIN_TS = 946684800
      if (t.dateAdded != null && (cached.dateAdded == null || cached.dateAdded < MIN_TS)) cached.dateAdded = t.dateAdded
      resultsJson[key] = cached
      return
    }
    const trackLabel = `${t.artist ?? '?'} — ${t.title}`
    try {
      let localGenres: string[] = t.localGenres ?? []
      if (localGenres.length === 0) {
        try { const meta = await mm.parseFile(t.filePath, { duration: false }); localGenres = meta.common.genre ?? [] } catch { /* ignore */ }
      }
      const match = token ? await searchTrack(t.artist, t.title, token).catch(err => {
        console.warn(`[analyzer] Spotify search failed for "${trackLabel}":`, err instanceof Error ? err.message : err)
        return null
      }) : null
      const [localFeatures, spotifyGenres] = await Promise.all([
        analyzeAudio(t.filePath, bpmHint).catch(err => {
          console.warn(`[analyzer] audio decode failed for "${trackLabel}":`, err instanceof Error ? err.message : err)
          return null
        }),
        localGenres.length === 0 && match?.artistId && token
          ? getArtistGenres(match.artistId, token).catch(() => [])
          : Promise.resolve([])
      ])
      const genres = localGenres.length > 0 ? localGenres : spotifyGenres

      const features = localFeatures
      if (!features) {
        failures.decode++
        console.warn(`[analyzer] skipped "${trackLabel}" — no usable audio features`)
        return
      }
      const keyInfo = toCamelot(features.pitchClass, features.mode)
      if (!keyInfo) {
        failures.key++
        console.warn(`[analyzer] skipped "${trackLabel}" — could not resolve Camelot key (pitchClass=${features.pitchClass}, mode=${features.mode})`)
        return
      }
      resultsJson[key] = {
        filePath: t.filePath, file: t.file,
        artist: t.artist ?? 'Unknown artist', title: t.title,
        ...(t.duration != null ? { duration: t.duration } : {}),
        ...(t.dateAdded != null ? { dateAdded: t.dateAdded } : {}),
        spotifyArtist: match?.spotifyArtist, spotifyTitle: match?.spotifyTitle,
        bpm: normalizeBpm(features.bpm, features.energy, genres, features.tagBpm),
        key: keyInfo.keyName, camelot: keyInfo.camelot, ...keyMeta(features), energy: features.energy,
        genres,
        ...(localGenres.length === 0 && spotifyGenres.length > 0 ? { genresFromSpotify: true } : {}),
        ...(features.year != null ? { year: features.year } : {}),
        ...(features.comment ? { comment: features.comment } : {}),
        ...(features.energyProfile ? { energyProfile: features.energyProfile } : {}),
        ...(features.waveform ? { waveform: features.waveform } : {}),
        ...(features.frequencyWaveform ? { frequencyWaveform: features.frequencyWaveform } : {}),
        ...(features.vocalTimeline ? { vocalTimeline: features.vocalTimeline } : {}),
      }
    } catch (err) {
      failures.exception++
      console.error(`[analyzer] unexpected error on "${trackLabel}":`, err instanceof Error ? err.stack ?? err.message : err)
    }
  }

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++
      if (idx >= tracks.length) return
      const t = tracks[idx]
      completed += 1
      writeEvent({ type: 'progress', completed, total: tracks.length, folder: folderFor ? folderFor(t) : label, file: t.file })
      await processTrack(t)
    }
  }

  const audioPromise = Promise.all(
    Array.from({ length: Math.min(AUDIO_CONCURRENCY, tracks.length) }, () => worker())
  ).then(() => { /* no return */ })

  await audioPromise

  // Tag any cached tracks that don't have semanticTags yet (instant, rule-based)
  for (const song of Object.values(resultsJson)) {
    if (!song.semanticTags) {
      song.semanticTags = deriveSemanticTags({ bpm: song.bpm, camelot: song.camelot, energy: song.energy, genres: song.genres })
    }
  }

  normalizeLibraryEnergy(resultsJson)
  fs.mkdirSync(path.dirname(resultsPath), { recursive: true })
  saveResults(resultsPath, resultsJson)
  const songs = Object.values(resultsJson)
  const enrichedCount = songs.filter(s => s.semanticTags).length
  const failureSummary = failures.decode + failures.key + failures.exception > 0
    ? ` · failures: ${failures.decode} decode, ${failures.key} key, ${failures.exception} unexpected`
    : ''
  console.log(`[analyzer] "${label}" complete in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${songs.length} tracks (${enrichedCount} AI-enriched)${failureSummary}`)
  return { total: tracks.length, analyzed: songs.length, songs, resultsJson, failures }
}

async function analyzeLibrary(rootPath: string, rootLabel: string, writeEvent: (e: Record<string, unknown>) => void) {
  const audioFolders = collectAudioDirs(rootPath)
  const tracks: PipelineTrack[] = []
  const folderByPath = new Map<string, string>()
  for (const folder of audioFolders) {
    const scanned = await scanFolder(folder)
    const relativeToRoot = path.relative(rootPath, folder).replace(/\\/g, '/')
    const folderKey = relativeToRoot ? `${rootLabel}/${relativeToRoot}` : rootLabel
    for (const t of scanned) {
      const relativeFilePath = path.relative(rootPath, t.filePath).replace(/\\/g, '/')
      folderByPath.set(t.filePath, folderKey)
      tracks.push({
        filePath: t.filePath,
        file: relativeFilePath,
        cacheKey: relativeFilePath,
        artist: t.artist,
        title: t.title,
        ...(t.duration != null ? { duration: t.duration } : {}),
        ...(t.dateAdded != null ? { dateAdded: t.dateAdded } : {}),
        localGenres: t.localGenres,
      })
    }
  }
  if (tracks.length === 0) throw new Error('No audio files found in selected folder.')
  writeEvent({ type: 'start', total: tracks.length })
  const existing = readExistingResults(rootPath)
  const result = await runAudioPipeline({
    tracks,
    existing,
    resultsPath: path.join(rootPath, 'results.json'),
    label: rootLabel,
    folderFor: t => folderByPath.get(t.filePath) ?? rootLabel,
  }, writeEvent)
  return { total: result.total, analyzed: result.analyzed, songs: result.songs, resultsJson: result.resultsJson }
}

async function analyzeAppleMusicLibrary(playlistName: string, writeEvent: (e: Record<string, unknown>) => void, bpmHint?: { min: number; max: number }) {
  const amTracks = await listAppleMusicTracks(playlistName)
  return analyzeAppleMusicTracks(amTracks, `playlist "${playlistName}"`, writeEvent, bpmHint)
}

// Whole Music library: every local track is analysed (cached ones are skipped) and every regular
// playlist comes back as a list of files, so the app can show them all as Apple Music sources.
async function analyzeEntireAppleMusic(writeEvent: (e: Record<string, unknown>) => void) {
  writeEvent({ type: 'reading-library' })
  const { tracks: amTracks, playlists } = await readMusicLibrary(AUDIO_EXTENSIONS)
  const analysis = await analyzeAppleMusicTracks(amTracks, 'Apple Music library', writeEvent)
  const map = applePlaylistMap(playlists)
  saveApplePlaylistMap(map)
  return { ...analysis, allPlaylists: map.playlists, allPlaylistFolders: map.folders }
}

// Every Music playlist after "Import entire library", kept on disk (too big for the window's
// localStorage with a few hundred playlists). Replaced as a whole on each import / refresh.
const APPLE_PLAYLISTS_PATH = path.join(os.homedir(), 'Music', 'djfriend-apple-playlists.json')
interface ApplePlaylistMap { playlists: Record<string, string[]>; folders: Record<string, string> }

function applePlaylistMap(playlists: Array<{ name: string; files: string[]; folder?: string }>): ApplePlaylistMap {
  const map: ApplePlaylistMap = { playlists: {}, folders: {} }
  for (const p of playlists) {
    map.playlists[p.name] = p.files
    if (p.folder) map.folders[p.name] = p.folder
  }
  return map
}

function saveApplePlaylistMap(map: ApplePlaylistMap): void {
  try { fs.writeFileSync(APPLE_PLAYLISTS_PATH, JSON.stringify(map), 'utf-8') } catch (err) { console.warn('[apple-music] could not save playlists:', err) }
}

async function analyzeAppleMusicTracks(amTracks: AppleMusicTrack[], label: string, writeEvent: (e: Record<string, unknown>) => void, bpmHint?: { min: number; max: number }) {
  if (amTracks.length === 0) throw new Error('No Apple Music local file tracks were found.')
  writeEvent({ type: 'start', total: amTracks.length })
  const tracks: PipelineTrack[] = amTracks.map(t => ({
    filePath: t.filePath,
    file: t.file,
    cacheKey: normalizePathKey(t.filePath),
    artist: t.artist,
    title: t.title,
    ...(t.duration != null ? { duration: t.duration } : {}),
    ...(t.dateAdded != null ? { dateAdded: t.dateAdded } : {}),
  }))
  // Apple Music stores the absolute filePath as `file`, not the cache key — match legacy shape
  const existing = readExistingResultsFile(APPLE_RESULTS_PATH)
  const result = await runAudioPipeline({
    tracks,
    existing,
    resultsPath: APPLE_RESULTS_PATH,
    label,
    bpmHint,
  }, writeEvent)
  // Apple Music legacy: `file` field stored the absolute filePath, overwrite for consistency
  for (const t of amTracks) {
    const key = normalizePathKey(t.filePath)
    if (result.resultsJson[key]) result.resultsJson[key].file = t.filePath
  }
  const playlistFiles = amTracks.map(t => t.filePath)
  return { total: result.total, analyzed: result.analyzed, songs: result.songs, resultsJson: result.resultsJson, playlistFiles }
}

export function setupMiddlewares(middlewares: MiddlewareApp, songsFolder?: string | null): void {
  // Public endpoint — returns whether a password is required
  middlewares.use('/api/auth/check', (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ requiresPassword: !!process.env.APP_PASSWORD }))
  })

  // Device-sync relay (Phase 9) — before the auth guard: paired phones have no app password; access is
  // protected by the unguessable sync id, and the relay only ever holds end-to-end-encrypted data.
  // Storage: Upstash on the hosted relay (Render's free-plan disk is wiped on every restart), files otherwise.
  const relayOnUpstash = upstashEnabled && !process.env.SYNC_DIR && (!!process.env.RENDER || process.env.SYNC_STORAGE === 'upstash')
  const relay = createRelay(relayOnUpstash
    ? upstashStorage(redisCommand, RELAY_LIMITS.inactiveDays * 86_400)
    : fileStorage(process.env.SYNC_DIR || path.join(os.homedir(), '.djfriend', 'sync-relay')))
  if (process.env.RENDER) console.log(`[sync-relay] storage: ${relayOnUpstash ? 'upstash' : 'file (ephemeral on Render free plan — set UPSTASH_REDIS_REST_URL/TOKEN)'}`)
  void relay.sweep().catch(() => {})
  middlewares.use('/api/sync', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return }
    const chunks: Buffer[] = []
    let size = 0, tooBig = false
    req.on('data', (c: Buffer) => { size += c.length; if (size > RELAY_LIMITS.snapshotBytes + 1024) tooBig = true; else chunks.push(c) })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (tooBig) { res.statusCode = 413; res.end(JSON.stringify({ error: 'Too large' })); return }
      const url = new URL(`/api/sync${req.url ?? ''}`, 'http://relay')
      relay.handle(req.method ?? 'GET', url.pathname, url.searchParams, Buffer.concat(chunks).toString('utf-8'))
        .then(r => { res.statusCode = r.status; res.end(JSON.stringify(r.body)) })
        .catch(() => { res.statusCode = 500; res.end(JSON.stringify({ error: 'Relay error' })) })
    })
  })

  // Auth guard — active only when APP_PASSWORD env var is set
  middlewares.use((req, res, next) => {
    const url = req.url ?? ''
    if (!url.startsWith('/api/')) { next(); return }
    if (url.startsWith('/api/auth/check')) { next(); return }
    if (url.startsWith('/api/telemetry/') || url.startsWith('/api/community-model')) { next(); return }
    const appPwd = process.env.APP_PASSWORD
    if (!appPwd) { next(); return }
    const provided = typeof req.headers['x-app-password'] === 'string' ? req.headers['x-app-password'] : ''
    const aB = Buffer.from(provided.padEnd(appPwd.length)), bB = Buffer.from(appPwd)
    if (provided.length !== appPwd.length || !crypto.timingSafeEqual(aB, bB)) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Unauthorized' }))
      return
    }
    next()
  })

  if (songsFolder) {
    middlewares.use('/results.json', (_req, res, next) => {
      const filePath = path.join(songsFolder, 'results.json')
      if (!fs.existsSync(filePath)) { next(); return }
      res.setHeader('Content-Type', 'application/json')
      // Short waveforms only — full ones come from /api/waveforms
      res.end(JSON.stringify(liteResults(loadResults<unknown>(filePath))))
    })
  }

  middlewares.use('/api/check-update', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    // Read current version from package.json at runtime
    const pkgPath = new URL('../package.json', import.meta.url)
    const currentVersion: string = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).version
    try {
      const response = await fetch('https://api.github.com/repos/ai-projects-oo/djfriend/releases/latest', {
        headers: { 'User-Agent': 'djfriend-app', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) throw new Error('GitHub API error')
      const data = await response.json() as { tag_name: string; html_url: string; name: string }
      const latestVersion = data.tag_name.replace(/^v/, '')
      const hasUpdate = semverGt(latestVersion, currentVersion)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ currentVersion, latestVersion, hasUpdate, downloadUrl: data.html_url }))
    } catch {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ currentVersion, latestVersion: null, hasUpdate: false, downloadUrl: null }))
    }
  })

  // Serve trained transition model weights
  const ML_MODEL_PATH = path.join(os.homedir(), 'Music', 'djfriend-transition-model.json')
  middlewares.use('/api/ml-model', (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    if (!fs.existsSync(ML_MODEL_PATH)) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Model not trained yet' }))
      return
    }
    res.setHeader('Content-Type', 'application/json')
    fs.createReadStream(ML_MODEL_PATH).pipe(res)
  })

  // Receive anonymous transition feature vectors from opted-in desktop clients.
  // Auto-retrains community model every RETRAIN_EVERY new vectors.
  middlewares.use('/api/telemetry/transitions', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    if (req.method !== 'POST') { next(); return }
    const chunks: Buffer[] = []
    let telBytes = 0
    req.on('data', (c: Buffer) => { telBytes += c.length; if (telBytes <= 1024 * 1024) chunks.push(c) })
    req.on('end', () => {
      if (telBytes > 1024 * 1024) { res.writeHead(413); res.end('{"error":"payload too large"}'); return }
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { vectors: number[][], negative?: boolean }
        const { vectors, negative } = body
        if (!Array.isArray(vectors) || vectors.length === 0) { res.writeHead(400); res.end('{"error":"no vectors"}'); return }
        if (vectors.length > 200) { res.writeHead(400); res.end('{"error":"too many vectors per request"}'); return }
        const valid = vectors.filter(v => Array.isArray(v) && v.length === 18 && v.every(n => typeof n === 'number' && isFinite(n)))
        if (negative) {
          const overflow = communityNegatives.length + valid.length - MAX_NEGATIVES
          if (overflow > 0) communityNegatives.splice(0, overflow)
          communityNegatives.push(...valid)
        } else {
          const overflow = communityVectors.length + valid.length - MAX_VECTORS
          if (overflow > 0) communityVectors.splice(0, overflow)
          communityVectors.push(...valid)
          vectorsSinceLastTrain += valid.length
        }
        setImmediate(persistVectors)
        maybeTrain()
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ ok: true, received: valid.length, negative: !!negative, total: communityVectors.length, totalNegatives: communityNegatives.length }))
      } catch { res.writeHead(400); res.end('{"error":"invalid json"}') }
    })
  })

  // Return raw accumulated vectors for offline training scripts.
  middlewares.use('/api/telemetry/data', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method !== 'GET') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ vectors: communityVectors, count: communityVectors.length }))
  })

  middlewares.use('/api/telemetry/stats', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method !== 'GET') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({
      vectorCount:    communityVectors.length,
      negativeCount:  communityNegatives.length,
      modelVersion:   communityModel?.version ?? 0,
      trainedSamples: communityModel?.trainedSamples ?? 0,
      lastTrainedAt:  communityModel?.trainedOn ?? null,
      nextTrainIn:    Math.max(0, RETRAIN_EVERY - vectorsSinceLastTrain),
    }))
  })

  // Serve the current community model (auto-updated after each RETRAIN_EVERY batch).
  // Returns 404 until at least one training cycle has completed — prevents clients
  // from blending in an untrained random model during the Redis sync window.
  middlewares.use('/api/community-model', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.method !== 'GET') { next(); return }
    if (!communityModel || communityModel.trainedSamples === 0) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'No trained model yet' }))
      return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(communityModel))
  })

  middlewares.use('/api/apple-library', (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    if (!fs.existsSync(APPLE_RESULTS_PATH)) {
      res.setHeader('Content-Type', 'application/json')
      res.end('null')
      return
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(liteResults(loadResults<unknown>(APPLE_RESULTS_PATH))))
  })

  // Full waveforms for the given tracks (the library is sent with short ones). Body: { files: string[] }
  // (file keys or absolute paths). Returns { [id]: { waveform, frequencyWaveform } } for the ones found.
  middlewares.use('/api/waveforms', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as { files?: unknown }
      const ids = Array.isArray(body.files) ? body.files.filter((f): f is string => typeof f === 'string').slice(0, 10000) : []
      const out: Record<string, { waveform?: number[]; frequencyWaveform?: unknown }> = {}
      const paths = [APPLE_RESULTS_PATH, ...(songsFolder ? [path.join(songsFolder, 'results.json')] : [])]
      for (const rp of paths) {
        if (!fs.existsSync(rp)) continue
        const data = loadResults<AppSong>(rp)
        for (const id of ids) {
          if (out[id]) continue
          const [key] = resolveResultKeys(data, [id])
          const song = key ? data[key] : undefined
          if (song?.waveform) out[id] = { waveform: song.waveform, frequencyWaveform: song.frequencyWaveform }
        }
      }
      res.end(JSON.stringify(out))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed' })) }
  })

  // Stream comment/year back-fill for already-loaded library entries that are missing them.
  // Returns NDJSON: one JSON object per line: { filePath: string, comment?: string, year?: number }
  // filePath is the absolute path — matches song.filePath in the frontend.
  // Also writes updates back to both results files.
  middlewares.use('/api/backfill-meta', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson')
    res.setHeader('Transfer-Encoding', 'chunked')

    // Collect entries from both results files
    const entries: Array<{ resultsPath: string; key: string; song: AppSong }> = []
    const collect = (resultsPath: string) => {
      if (!fs.existsSync(resultsPath)) return
      try {
        const data = loadResults<AppSong>(resultsPath)
        const MIN_TS = 946684800
        for (const [key, song] of Object.entries(data)) {
          if (!song.comment || song.year == null || song.duration == null || song.dateAdded == null || song.dateAdded < MIN_TS) entries.push({ resultsPath, key, song })
        }
      } catch { /* ignore */ }
    }
    if (songsFolder) collect(path.join(songsFolder, 'results.json'))
    collect(APPLE_RESULTS_PATH)

    // De-duplicate by resolved absolute path (filePath or file for Apple Music legacy entries)
    const seen = new Set<string>()
    const unique = entries.filter(e => {
      const fp = e.song.filePath || (path.isAbsolute(e.song.file ?? '') ? e.song.file : null)
      if (!fp || seen.has(fp)) return false
      seen.add(fp)
      return true
    })

    // Dirty-tracking per results file
    const dirty = new Set<string>()

    for (const { resultsPath, song } of unique) {
      const fp = song.filePath || (path.isAbsolute(song.file ?? '') ? song.file : null)
      if (!fp || !fs.existsSync(fp)) continue
      try {
        const patch: { comment?: string; year?: number; duration?: number; dateAdded?: number } = {}

        // dateAdded: fast stat — no audio parsing needed
        // MIN_TS = Jan 1, 2000; guards against HFS+ sentinel value (Jan 24, 1984 ≈ 443750400)
        if (song.dateAdded == null) {
          try {
            const MIN_TS = 946684800 // Unix seconds for 2000-01-01
            const stat = fs.statSync(fp)
            const birth = Math.floor(stat.birthtimeMs / 1000)
            const mtime = Math.floor(stat.mtimeMs / 1000)
            const ts = birth >= MIN_TS ? birth : mtime >= MIN_TS ? mtime : null
            if (ts !== null) patch.dateAdded = ts
          } catch { /* ignore */ }
        }

        // comment / year / duration: need music-metadata parse
        if (!song.comment || song.year == null || song.duration == null) {
          const needsDuration = song.duration == null
          const meta = await mm.parseFile(fp, { skipCovers: true, duration: needsDuration })
          // music-metadata returns IComment[] for ID3v2 (text field) or plain string[] for M4A — handle both
          if (!song.comment) {
            const raw = meta.common.comment
            if (raw && raw.length > 0) {
              const first = raw[0]
              const text = typeof first === 'string' ? first : first.text
              if (text && text.trim()) patch.comment = text.trim()
            }
          }
          if (song.year == null && meta.common.year != null) patch.year = meta.common.year
          if (needsDuration && meta.format.duration != null && meta.format.duration > 0) patch.duration = meta.format.duration
        }

        if (Object.keys(patch).length === 0) continue
        Object.assign(song, patch)
        dirty.add(resultsPath)
        res.write(JSON.stringify({ filePath: fp, ...patch }) + '\n')
      } catch { /* skip */ }
    }

    // Write back to results files
    for (const resultsPath of dirty) {
      try {
        const data = loadResults<AppSong>(resultsPath)
        for (const { key, song } of entries.filter(e => e.resultsPath === resultsPath)) {
          if (data[key]) Object.assign(data[key], {
            ...(song.comment ? { comment: song.comment } : {}),
            ...(song.year != null ? { year: song.year } : {}),
            ...(song.duration != null ? { duration: song.duration } : {}),
            ...(song.dateAdded != null ? { dateAdded: song.dateAdded } : {}),
          })
        }
        saveResults(resultsPath, data, { defer: true, keys: entries.filter(e => e.resultsPath === resultsPath).map(e => e.key) })
      } catch { /* ignore */ }
    }

    res.end()
  })

  // Re-derive semantic tags for all library entries using current rule set
  // Streams NDJSON { filePath, semanticTags } patches so frontend can update in memory
  middlewares.use('/api/rederive-tags', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson')
    res.setHeader('Transfer-Encoding', 'chunked')

    const rederive = (resultsPath: string) => {
      if (!fs.existsSync(resultsPath)) return
      let data: Record<string, AppSong>
      try { data = loadResults<AppSong>(resultsPath) } catch { return }
      const changed: string[] = []
      for (const [key, song] of Object.entries(data)) {
        const derived = deriveSemanticTags({ bpm: song.bpm, camelot: song.camelot, energy: song.energy, genres: song.genres ?? [] })
        // Spectral features aren't stored, so an audio-detected vocalType can't be recomputed here —
        // keep the stored one unless the genre decides it
        const keptVocal = genreVocalType(song.genres) ?? song.semanticTags?.vocalType
        const tags = keptVocal ? { ...derived, vocalType: keptVocal } : derived
        // Only send/save tracks whose tags actually changed — avoids re-rendering the whole library every launch
        if (JSON.stringify(tags) === JSON.stringify(song.semanticTags)) continue
        song.semanticTags = tags
        if (song.filePath) res.write(JSON.stringify({ filePath: song.filePath, semanticTags: tags }) + '\n')
        changed.push(key)
      }
      if (changed.length > 0) { try { saveResults(resultsPath, data, { defer: true, keys: changed }) } catch { /* ignore */ } }
    }

    if (songsFolder) rederive(path.join(songsFolder, 'results.json'))
    rederive(APPLE_RESULTS_PATH)
    res.end()
  })

  // DJFriend-owned playlists and folders (Library sidebar). GET returns the stored library,
  // PUT replaces it. Shape is checked here; the renderer re-validates on load.
  middlewares.use('/api/playlists', (req, res, next) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      if (!fs.existsSync(PLAYLISTS_PATH)) { res.end(JSON.stringify({ schemaVersion: 1, playlists: [], folders: [] })); return }
      fs.createReadStream(PLAYLISTS_PATH).pipe(res)
      return
    }
    if (req.method === 'PUT') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        try {
          const body = Buffer.concat(chunks).toString('utf-8')
          const parsed = JSON.parse(body) as { schemaVersion?: unknown; playlists?: unknown; folders?: unknown }
          if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.playlists) || !Array.isArray(parsed.folders)) throw new Error('Invalid playlist library')
          const tmp = `${PLAYLISTS_PATH}.tmp`
          fs.mkdirSync(path.dirname(PLAYLISTS_PATH), { recursive: true })
          fs.writeFileSync(tmp, body, 'utf-8')
          fs.renameSync(tmp, PLAYLISTS_PATH)
          res.end(JSON.stringify({ ok: true }))
        } catch {
          res.writeHead(400)
          res.end(JSON.stringify({ error: 'Invalid playlist library' }))
        }
      })
      return
    }
    next()
  })

  middlewares.use('/api/history', async (req, res, next) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      if (!fs.existsSync(HISTORY_PATH)) { res.end('[]'); return }
      fs.createReadStream(HISTORY_PATH).pipe(res)
      return
    }
    if (req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        try {
          const body = Buffer.concat(chunks).toString('utf-8')
          const parsed = JSON.parse(body)
          if (!Array.isArray(parsed)) throw new Error('Expected array')
          fs.writeFileSync(HISTORY_PATH, body, 'utf-8')
          res.end(JSON.stringify({ ok: true }))
        } catch {
          res.writeHead(400)
          res.end(JSON.stringify({ error: 'Invalid JSON' }))
        }
      })
      return
    }
    next()
  })

  middlewares.use('/api/settings', async (req, res, next) => {
    if (req.method === 'GET') {
      const s = readSettings()
      res.setHeader('Content-Type', 'application/json')
      const defaultTip = { help: true, info: true, ai: true }
      res.end(JSON.stringify({ hasSecret: !!s.spotifyClientSecret, spotifyClientId: s.spotifyClientId ?? '', musicFolder: s.musicFolder ?? '', rekordboxFolder: s.rekordboxFolder ?? '', analysisMode: s.analysisMode ?? 'normal', energyCheckThreshold: s.energyCheckThreshold ?? 0.12, shareTelemetry: s.shareTelemetry === true, tipConfig: s.tipConfig ?? defaultTip, hasDiscogsOAuth: !!(s.discogsAccessToken && s.discogsUsername), discogsUsername: s.discogsUsername ?? '', hasDiscogsConsumerKey: !!(s.discogsConsumerKey && s.discogsConsumerSecret), openAiClientId: s.openAiClientId ?? '', platform: process.platform }))
      return
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req) as Record<string, unknown>
      const updates: Partial<import('./settings.js').Settings> = {}
      if (typeof body.spotifyClientId === 'string') updates.spotifyClientId = body.spotifyClientId.trim()
      if (typeof body.spotifyClientSecret === 'string' && body.spotifyClientSecret.trim()) updates.spotifyClientSecret = body.spotifyClientSecret.trim()
      if (typeof body.openAiClientId === 'string') updates.openAiClientId = body.openAiClientId.trim()
      if (typeof body.musicFolder === 'string') updates.musicFolder = body.musicFolder.trim()
      if (typeof body.rekordboxFolder === 'string') updates.rekordboxFolder = body.rekordboxFolder.trim()
      if (body.analysisMode === 'performance' || body.analysisMode === 'normal' || body.analysisMode === 'power-saving') updates.analysisMode = body.analysisMode as 'performance' | 'normal' | 'power-saving'
      if (typeof body.energyCheckThreshold === 'number') updates.energyCheckThreshold = Math.max(0.12, Math.min(1, body.energyCheckThreshold))
      if (typeof body.shareTelemetry === 'boolean') updates.shareTelemetry = body.shareTelemetry
      if (body.tipConfig && typeof body.tipConfig === 'object') updates.tipConfig = body.tipConfig as { help: boolean; info: boolean; ai: boolean }
      writeSettings(updates)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true }))
      return
    }
    next()
  })

  middlewares.use('/api/discogs/connect', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const s = readSettings()
    if (!s.discogsConsumerKey || !s.discogsConsumerSecret) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Consumer Key and Secret not configured.' }))
      return
    }
    try {
      const callbackUrl = 'http://127.0.0.1:8888/discogs-callback'
      const authHeader = discogsAuthHeader({
        method: 'POST', url: 'https://api.discogs.com/oauth/request_token',
        consumerKey: s.discogsConsumerKey, consumerSecret: s.discogsConsumerSecret,
        callbackUrl,
      })
      const tokenRes = await fetch('https://api.discogs.com/oauth/request_token', {
        method: 'POST',
        headers: { Authorization: authHeader, 'User-Agent': 'DJFriend/1.0 +https://djfriend.app', 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      const text = await tokenRes.text()
      if (!tokenRes.ok) {
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: `Discogs request token failed: ${text}` }))
        return
      }
      const params = new URLSearchParams(text)
      const oauthToken = params.get('oauth_token')
      const oauthTokenSecret = params.get('oauth_token_secret')
      if (!oauthToken || !oauthTokenSecret) {
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'Invalid request token response.' }))
        return
      }
      writeSettings({ discogsRequestTokenSecret: oauthTokenSecret })
      res.writeHead(302, { Location: `https://www.discogs.com/oauth/authorize?oauth_token=${oauthToken}` })
      res.end()
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Connect failed.' }))
    }
  })

  middlewares.use('/api/discogs/callback', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    const body = await readJsonBody(req) as { oauth_token?: string; oauth_verifier?: string }
    const s = readSettings()
    if (!s.discogsConsumerKey || !s.discogsConsumerSecret || !s.discogsRequestTokenSecret || !body.oauth_token || !body.oauth_verifier) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'Missing OAuth state.' }))
      return
    }
    try {
      const accessAuthHeader = discogsAuthHeader({
        method: 'POST', url: 'https://api.discogs.com/oauth/access_token',
        consumerKey: s.discogsConsumerKey, consumerSecret: s.discogsConsumerSecret,
        token: body.oauth_token, tokenSecret: s.discogsRequestTokenSecret,
        verifier: body.oauth_verifier,
      })
      const accessRes = await fetch('https://api.discogs.com/oauth/access_token', {
        method: 'POST',
        headers: { Authorization: accessAuthHeader, 'User-Agent': 'DJFriend/1.0 +https://djfriend.app', 'Content-Type': 'application/x-www-form-urlencoded' },
      })
      const accessText = await accessRes.text()
      if (!accessRes.ok) {
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: `Access token exchange failed: ${accessText}` }))
        return
      }
      const accessParams = new URLSearchParams(accessText)
      const accessToken = accessParams.get('oauth_token')
      const accessTokenSecret = accessParams.get('oauth_token_secret')
      if (!accessToken || !accessTokenSecret) {
        res.writeHead(502, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'Invalid access token response.' }))
        return
      }
      const identityAuthHeader = discogsAuthHeader({
        method: 'GET', url: 'https://api.discogs.com/oauth/identity',
        consumerKey: s.discogsConsumerKey, consumerSecret: s.discogsConsumerSecret,
        token: accessToken, tokenSecret: accessTokenSecret,
      })
      const identityRes = await fetch('https://api.discogs.com/oauth/identity', {
        headers: { Authorization: identityAuthHeader, 'User-Agent': 'DJFriend/1.0 +https://djfriend.app' },
      })
      const identity = await identityRes.json() as { username?: string }
      const username = identity.username ?? ''
      writeSettings({ discogsAccessToken: accessToken, discogsAccessTokenSecret: accessTokenSecret, discogsUsername: username, discogsRequestTokenSecret: undefined })
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ ok: true, username }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Callback failed.' }))
    }
  })

  middlewares.use('/api/discogs/sync', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    try {
      const s = readSettings()
      if (!s.discogsAccessToken || !s.discogsAccessTokenSecret || !s.discogsConsumerKey || !s.discogsConsumerSecret || !s.discogsUsername) {
        writeEvent({ type: 'error', message: 'Discogs not connected. Use "Connect Discogs" in Settings.' })
        res.end(); return
      }
      const { discogsConsumerKey, discogsConsumerSecret, discogsAccessToken, discogsAccessTokenSecret, discogsUsername } = s
      const makeHeaders = (method: string, url: string) => ({
        Authorization: discogsAuthHeader({ method, url, consumerKey: discogsConsumerKey, consumerSecret: discogsConsumerSecret, token: discogsAccessToken, tokenSecret: discogsAccessTokenSecret }),
        'User-Agent': 'DJFriend/1.0 +https://djfriend.app',
      })
      const url1 = `https://api.discogs.com/users/${encodeURIComponent(discogsUsername)}/collection/folders/0/releases?per_page=100&page=1`
      const firstRes = await fetch(url1, { headers: makeHeaders('GET', url1) })
      if (!firstRes.ok) {
        const text = await firstRes.text()
        writeEvent({ type: 'error', message: `Discogs API error ${firstRes.status}: ${text}` })
        res.end(); return
      }
      const firstPage = await firstRes.json() as {
        pagination: { pages: number; items: number }
        releases: DiscogsRawRelease[]
      }
      const totalPages = firstPage.pagination.pages
      const totalItems = firstPage.pagination.items
      const releases = parseDiscogsReleases(firstPage.releases)
      writeEvent({ type: 'progress', loaded: releases.length, total: totalItems })

      for (let page = 2; page <= totalPages; page++) {
        await new Promise(r => setTimeout(r, 1050))
        const pageUrl = `https://api.discogs.com/users/${encodeURIComponent(discogsUsername)}/collection/folders/0/releases?per_page=100&page=${page}`
        const pageRes = await fetch(pageUrl, { headers: makeHeaders('GET', pageUrl) })
        if (!pageRes.ok) {
          writeEvent({ type: 'error', message: `Discogs API error ${pageRes.status} on page ${page}` })
          res.end(); return
        }
        const data = await pageRes.json() as { releases: DiscogsRawRelease[] }
        releases.push(...parseDiscogsReleases(data.releases))
        writeEvent({ type: 'progress', loaded: releases.length, total: totalItems })
      }

      writeEvent({ type: 'done', releases })
      res.end()
    } catch (err) {
      writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Discogs sync failed.' })
      res.end()
    }
  })

  middlewares.use('/api/discogs/beatport-lookup', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as { artist?: string; title?: string }
      const q = [body.artist, body.title].filter(Boolean).join(' ')
      if (!q.trim()) { res.writeHead(400); res.end(JSON.stringify({ error: 'Missing artist/title' })); return }

      const url = `https://www.beatport.com/search/tracks?q=${encodeURIComponent(q)}`
      const pageRes = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      })
      const html = await pageRes.text()

      // Extract __NEXT_DATA__ JSON embedded by Next.js
      const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)
      if (!match) { res.writeHead(502); res.end(JSON.stringify({ error: 'Could not parse Beatport page' })); return }

      interface BpTrack { bpm?: number; key_name?: string; track_name?: string; release?: { release_image_uri?: string } }
      interface BpData  { props?: { pageProps?: { dehydratedState?: { queries?: Array<{ state?: { data?: { data?: BpTrack[] } } }> } } } }
      const nextData = JSON.parse(match[1]) as BpData

      const tracks = nextData?.props?.pageProps?.dehydratedState?.queries?.[0]?.state?.data?.data ?? []
      const track = tracks[0]

      if (!track) { res.writeHead(404); res.end(JSON.stringify({ error: 'Track not found on Beatport' })); return }

      // Convert key name (e.g. "G Minor") to Camelot
      const KEY_MAP: Record<string, number> = {
        'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3,
        'E': 4, 'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8,
        'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11,
      }
      let camelot: string | undefined
      let keyName: string | undefined
      if (track.key_name) {
        const [note, mode] = track.key_name.split(' ')
        const pitchClass = KEY_MAP[note]
        if (pitchClass !== undefined) {
          const result = toCamelot(pitchClass, mode?.toLowerCase() === 'major' ? 1 : 0)
          if (result) { camelot = result.camelot; keyName = result.keyName }
        }
      }

      res.end(JSON.stringify({
        ok:      true,
        bpm:     track.bpm,
        camelot,
        keyName: keyName ?? track.key_name,
        thumb:   track.release?.release_image_uri,
        trackName: track.track_name,
      }))
    } catch (err) {
      res.writeHead(500)
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Lookup failed' }))
    }
  })

  // Fetch the highest-res image for a single release from the Discogs release endpoint.
  // Results are cached in memory for the session to avoid repeat API calls.
  const releaseImageCache = new Map<number, string>()
  middlewares.use('/api/discogs/release-image', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const qs = req.url?.split('?')[1] ?? ''
    const idStr = new URLSearchParams(qs).get('id') ?? ''
    const releaseId = parseInt(idStr, 10)
    if (!releaseId) { res.writeHead(400); res.end(); return }
    const s = readSettings()
    if (!s.discogsAccessToken || !s.discogsAccessTokenSecret || !s.discogsConsumerKey || !s.discogsConsumerSecret) {
      res.writeHead(401); res.end(); return
    }
    if (releaseImageCache.has(releaseId)) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ uri: releaseImageCache.get(releaseId) }))
      return
    }
    try {
      const url = `https://api.discogs.com/releases/${releaseId}`
      const authHeader = discogsAuthHeader({
        method: 'GET', url,
        consumerKey: s.discogsConsumerKey, consumerSecret: s.discogsConsumerSecret,
        token: s.discogsAccessToken, tokenSecret: s.discogsAccessTokenSecret,
      })
      const r = await fetch(url, { headers: { Authorization: authHeader, 'User-Agent': 'DJFriend/1.0 +https://djfriend.app' } })
      if (!r.ok) { res.writeHead(r.status); res.end(); return }
      const data = await r.json() as { images?: Array<{ type: string; uri: string; width: number; height: number }> }
      const primary = data.images?.find(i => i.type === 'primary') ?? data.images?.[0]
      const uri = primary?.uri ?? ''
      if (uri) releaseImageCache.set(releaseId, uri)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ uri }))
    } catch {
      res.writeHead(502); res.end()
    }
  })

  // Fetch tracklist (and extra metadata) for a single release.
  // Cache is shared with release-image — both hit the same endpoint URL.
  const releaseDataCache = new Map<number, object>()
  middlewares.use('/api/discogs/release-tracklist', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const qs = req.url?.split('?')[1] ?? ''
    const releaseId = parseInt(new URLSearchParams(qs).get('id') ?? '', 10)
    if (!releaseId) { res.writeHead(400); res.end(); return }
    const s = readSettings()
    if (!s.discogsAccessToken || !s.discogsAccessTokenSecret || !s.discogsConsumerKey || !s.discogsConsumerSecret) {
      res.writeHead(401); res.end(); return
    }
    if (releaseDataCache.has(releaseId)) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(releaseDataCache.get(releaseId)))
      return
    }
    try {
      const url = `https://api.discogs.com/releases/${releaseId}`
      const authHeader = discogsAuthHeader({
        method: 'GET', url,
        consumerKey: s.discogsConsumerKey, consumerSecret: s.discogsConsumerSecret,
        token: s.discogsAccessToken, tokenSecret: s.discogsAccessTokenSecret,
      })
      const r = await fetch(url, { headers: { Authorization: authHeader, 'User-Agent': 'DJFriend/1.0 +https://djfriend.app' } })
      if (!r.ok) { res.writeHead(r.status); res.end(); return }
      const data = await r.json() as {
        tracklist?: Array<{ position: string; title: string; duration?: string; type_?: string; extraartists?: Array<{ name: string; role: string }> }>;
        genres?: string[]; styles?: string[]; year?: number; country?: string;
        labels?: Array<{ name: string; catno: string }>;
        notes?: string;
      }
      const payload = {
        tracklist: (data.tracklist ?? [])
          .filter(t => t.type_ !== 'heading' && t.position)
          .map(t => ({
            position: t.position,
            title: t.title,
            duration: t.duration ?? undefined,
            artists: t.extraartists?.map(a => a.name) ?? [],
          })),
        genres: data.genres ?? [],
        styles: data.styles ?? [],
        year: data.year,
        country: data.country,
        label: data.labels?.[0]?.name,
        catno: data.labels?.[0]?.catno,
        notes: data.notes,
      }
      releaseDataCache.set(releaseId, payload)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(payload))
    } catch {
      res.writeHead(502); res.end()
    }
  })

  middlewares.use('/api/discogs/image-proxy', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const qs  = req.url?.split('?')[1] ?? ''
    const url = new URLSearchParams(qs).get('url') ?? ''
    if (!url.startsWith('https://i.discogs.com/')) {
      res.writeHead(400); res.end(); return
    }
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'DJFriend/1.0 +https://djfriend.app' } })
      res.writeHead(r.status, {
        'Content-Type':  r.headers.get('Content-Type')  ?? 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
      })
      const buf = await r.arrayBuffer()
      res.end(Buffer.from(buf))
    } catch {
      res.writeHead(502); res.end()
    }
  })

  middlewares.use('/api/check-path', (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', () => {
      try {
        const { folderPath } = JSON.parse(body) as { folderPath: string }
        const exists = typeof folderPath === 'string' && folderPath.trim().length > 0 && fs.existsSync(folderPath.trim())
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ exists }))
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ exists: false }))
      }
    })
  })

  middlewares.use('/api/clear-database', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    const deleted: string[] = []
    // Clear Apple Music results
    if (fs.existsSync(APPLE_RESULTS_PATH)) {
      forgetResults(APPLE_RESULTS_PATH)
      fs.unlinkSync(APPLE_RESULTS_PATH)
      deleted.push(APPLE_RESULTS_PATH)
    }
    if (fs.existsSync(APPLE_PLAYLISTS_PATH)) {
      fs.unlinkSync(APPLE_PLAYLISTS_PATH)
      deleted.push(APPLE_PLAYLISTS_PATH)
    }
    // Clear folder results.json if music folder is configured
    const { musicFolder } = readSettings()
    if (musicFolder) {
      const folderResults = path.join(musicFolder, 'results.json')
      if (fs.existsSync(folderResults)) {
        forgetResults(folderResults)
        fs.unlinkSync(folderResults)
        deleted.push(folderResults)
      }
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ ok: true, deleted }))
  })

  middlewares.use('/api/analyze-folder', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    try {
      const body = await readJsonBody(req)
      const folderPath = (typeof (body as Record<string, unknown>)?.folderPath === 'string' ? ((body as Record<string, unknown>).folderPath as string).trim() : (readSettings().musicFolder ?? '')).trim()
      if (!folderPath) { writeEvent({ type: 'error', message: 'Missing folderPath.' }); res.end(); return }
      if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) { writeEvent({ type: 'error', message: 'Folder not found.' }); res.end(); return }
      const analysis = await analyzeLibrary(folderPath, path.basename(folderPath), writeEvent)
      writeEvent({ type: 'done', total: analysis.total, analyzed: analysis.analyzed, libraryName: path.basename(folderPath), songs: liteSongs(analysis.songs) })
      res.end()
    } catch (err) { writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Analysis failed.' }); res.end() }
  })

  // Rekordbox exports tonality in multiple formats depending on version/settings:
  //   "Cmaj"/"Cmin" (compact), "C"/"Cm" (short), "C Major"/"C Minor" (long), Camelot "8B"/"5A"
  // This map handles all variants so imports don't silently skip tracks.
  const RB_KEY_MAP: Record<string, { pitchClass: number; mode: number }> = {}
  const _NOTES = ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B']
  const _NOTES_ALT: Record<string, string> = { 'Db':'C#','D#':'Eb','Gb':'F#','G#':'Ab','A#':'Bb' }
  const _CAMELOT_MAJ = ['8B','3B','10B','5B','12B','7B','2B','9B','4B','11B','6B','1B']
  const _CAMELOT_MIN = ['5A','12A','7A','2A','9A','4A','11A','6A','1A','8A','3A','10A']
  for (let i = 0; i < 12; i++) {
    const n = _NOTES[i]
    // Major: "Cmaj", "C", "C Major"
    RB_KEY_MAP[`${n}maj`] = { pitchClass: i, mode: 1 }
    RB_KEY_MAP[n] = { pitchClass: i, mode: 1 }
    RB_KEY_MAP[`${n} Major`] = { pitchClass: i, mode: 1 }
    // Minor: "Cmin", "Cm", "C Minor"
    RB_KEY_MAP[`${n}min`] = { pitchClass: i, mode: 0 }
    RB_KEY_MAP[`${n}m`] = { pitchClass: i, mode: 0 }
    RB_KEY_MAP[`${n} Minor`] = { pitchClass: i, mode: 0 }
    // Camelot: "8B" (major), "5A" (minor)
    RB_KEY_MAP[_CAMELOT_MAJ[i]] = { pitchClass: i, mode: 1 }
    RB_KEY_MAP[_CAMELOT_MIN[i]] = { pitchClass: i, mode: 0 }
  }
  // Enharmonic aliases: Db/D#/Gb/G#/A# → canonical pitch class
  for (const [alt, canon] of Object.entries(_NOTES_ALT)) {
    const pc = _NOTES.indexOf(canon)
    RB_KEY_MAP[`${alt}maj`] = { pitchClass: pc, mode: 1 }
    RB_KEY_MAP[alt] = { pitchClass: pc, mode: 1 }
    RB_KEY_MAP[`${alt} Major`] = { pitchClass: pc, mode: 1 }
    RB_KEY_MAP[`${alt}min`] = { pitchClass: pc, mode: 0 }
    RB_KEY_MAP[`${alt}m`] = { pitchClass: pc, mode: 0 }
    RB_KEY_MAP[`${alt} Minor`] = { pitchClass: pc, mode: 0 }
  }

  middlewares.use('/api/import-rekordbox', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    try {
      interface RBTrack { path: string; title: string; artist: string; bpm: number; tonality: string; duration: number }
      const body = await readJsonBody(req) as { tracks?: unknown }
      const rbTracks = Array.isArray(body.tracks)
        ? (body.tracks as unknown[]).filter((t): t is RBTrack =>
            typeof t === 'object' && t !== null &&
            typeof (t as RBTrack).path === 'string' &&
            typeof (t as RBTrack).title === 'string')
        : []
      if (rbTracks.length === 0) { writeEvent({ type: 'error', message: 'No tracks in Rekordbox XML.' }); res.end(); return }
      writeEvent({ type: 'start', total: rbTracks.length })
      const existing = readExistingResultsFile(APPLE_RESULTS_PATH)
      const resultsJson: Record<string, AppSong> = { ...existing }
      let needsSpotify = false
      try { const s = readSettings(); needsSpotify = !!(s.spotifyClientId && s.spotifyClientSecret) } catch { /* skip */ }
      let token: string | null = null
      if (needsSpotify) {
        try { const s = readSettings(); token = await authenticate(s.spotifyClientId!, s.spotifyClientSecret!) } catch { needsSpotify = false }
      }
      let completed = 0
      for (const track of rbTracks) {
        completed++
        writeEvent({ type: 'progress', completed, total: rbTracks.length, folder: 'Rekordbox', file: path.basename(track.path) })
        if (!AUDIO_EXTENSIONS.has(path.extname(track.path).toLowerCase()) || !fs.existsSync(track.path)) continue
        const cached = existing[track.path]
        if (cached) { resultsJson[track.path] = cached; continue }
        const tonality = (track.tonality || '').trim()
        const keyEntry = RB_KEY_MAP[tonality] || RB_KEY_MAP[tonality.replace(/\s+/g, '')]
        const keyInfo_rb = keyEntry ? toCamelot(keyEntry.pitchClass, keyEntry.mode) : null
        if (!keyInfo_rb) {
          if (tonality) console.warn(`  Rekordbox import: unknown tonality "${tonality}" for "${track.title}" — using fallback key`)
          // Still import the track with a fallback key (C Major / 8B) so it's not silently dropped
        }
        const finalKey = keyInfo_rb ?? { keyName: 'C Major', camelot: '8B' }
        let genres: string[] = []
        let localGenres: string[] = []
        try { const meta = await mm.parseFile(track.path, { duration: false }); localGenres = meta.common.genre ?? [] } catch { /* ignore */ }
        if (localGenres.length > 0) { genres = localGenres }
        else if (needsSpotify && token) {
          try { const match = await searchTrack(track.artist, track.title, token); if (match?.artistId) genres = await getArtistGenres(match.artistId, token) } catch { /* ignore */ }
        }
        resultsJson[track.path] = { filePath: track.path, file: path.basename(track.path), artist: track.artist || 'Unknown artist', title: track.title, duration: track.duration || undefined, bpm: isNaN(track.bpm) ? 0 : track.bpm, key: finalKey.keyName, camelot: finalKey.camelot, energy: 0.5, genres, ...(localGenres.length === 0 && genres.length > 0 ? { genresFromSpotify: true } : {}) }
      }
      for (const song of Object.values(resultsJson)) {
        if (!song.semanticTags) song.semanticTags = deriveSemanticTags({ bpm: song.bpm, camelot: song.camelot, energy: song.energy, genres: song.genres })
      }
      fs.mkdirSync(path.dirname(APPLE_RESULTS_PATH), { recursive: true })
      saveResults(APPLE_RESULTS_PATH, resultsJson)
      const songs = Object.values(resultsJson)
      writeEvent({ type: 'done', total: rbTracks.length, analyzed: songs.length, libraryName: 'Rekordbox', songs, resultsJson })
      res.end()
    } catch (err) { writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Import failed.' }); res.end() }
  })

  // Strip a "7A - 6 - " key/energy prefix that DJ tools write into titles. Only the clean title is
  // used (for search); the prefix's key/energy values are ignored — keys come from our own analysis.
  function stripKeyPrefix(title: string): string {
    const m = title.match(/^[0-9]{1,2}[AB]\s*-\s*[0-9]+\s*-\s*(.+)$/i)
    return m ? m[1].trim() : title
  }

  // Web-friendly M3U import: takes artist+title metadata, extracts MIK prefix then enriches via Spotify
  middlewares.use('/api/import-m3u-web', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    try {
      const { spotifyClientId, spotifyClientSecret } = readSettings()
      if (!spotifyClientId || !spotifyClientSecret) { writeEvent({ type: 'error', message: 'Spotify is not connected. Connect Spotify in Settings to import playlists.' }); res.end(); return }
      const body = await readJsonBody(req) as { tracks?: unknown; label?: unknown }
      interface M3UTrack { artist: string; title: string }
      const tracks = Array.isArray(body.tracks)
        ? (body.tracks as unknown[]).filter((t): t is M3UTrack =>
            typeof t === 'object' && t !== null &&
            typeof (t as M3UTrack).title === 'string')
        : []
      if (tracks.length === 0) { writeEvent({ type: 'error', message: 'No tracks found in playlist.' }); res.end(); return }
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'M3U Playlist'
      writeEvent({ type: 'start', total: tracks.length })
      const token = await authenticate(spotifyClientId, spotifyClientSecret)
      const existing = readExistingResultsFile(APPLE_RESULTS_PATH)
      const resultsJson: Record<string, AppSong> = { ...existing }
      let completed = 0
      for (const track of tracks) {
        completed++
        writeEvent({ type: 'progress', completed, total: tracks.length, folder: label, file: track.title })
        const cacheKey = `m3u:${track.artist}:${track.title}`
        if (existing[cacheKey]) { resultsJson[cacheKey] = existing[cacheKey]; continue }
        try {
          const searchTitle = stripKeyPrefix(track.title)

          const match = await searchTrack(track.artist || null, searchTitle, token)

          // Get genres via artist if we found a match
          let finalGenres: string[] = []
          if (match?.artistId) {
            try { finalGenres = await getArtistGenres(match.artistId, token) } catch { /* ignore */ }
          }

          // No audio for M3U entries: key unknown until the file is analysed
          const camelot = ''
          const keyName = ''
          const energy = 0.5

          resultsJson[cacheKey] = {
            filePath: cacheKey,
            file: `${track.artist ? track.artist + ' - ' : ''}${track.title}`,
            artist: match?.spotifyArtist || track.artist || 'Unknown artist',
            title: match?.spotifyTitle || searchTitle,
            bpm: 0,
            key: keyName,
            camelot,
            energy,
            genres: finalGenres,
            spotifyArtist: match?.spotifyArtist,
            spotifyTitle: match?.spotifyTitle,
          }
        } catch { /* skip unresolvable tracks */ }
      }
      // Derive semantic tags locally for all tracks
      for (const song of Object.values(resultsJson)) {
        if (!song.semanticTags) song.semanticTags = deriveSemanticTags({ bpm: song.bpm, camelot: song.camelot, energy: song.energy, genres: song.genres })
      }

      fs.mkdirSync(path.dirname(APPLE_RESULTS_PATH), { recursive: true })
      saveResults(APPLE_RESULTS_PATH, resultsJson)
      const songs = Object.values(resultsJson)
      writeEvent({ type: 'done', total: tracks.length, analyzed: songs.length, libraryName: label, songs, resultsJson })
      res.end()
    } catch (err) { writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Import failed.' }); res.end() }
  })

  middlewares.use('/api/analyze-paths', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    try {
      const { spotifyClientId: SPOTIFY_CLIENT_ID, spotifyClientSecret: SPOTIFY_CLIENT_SECRET } = readSettings()
      const hasSpotify = !!(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET)
      const body = await readJsonBody(req) as { paths?: unknown; label?: unknown }
      const rawPaths = Array.isArray(body.paths) ? (body.paths as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0) : []
      if (rawPaths.length === 0) { writeEvent({ type: 'error', message: 'No valid file paths provided.' }); res.end(); return }
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'Imported playlist'
      const validPaths = rawPaths.filter(p => AUDIO_EXTENSIONS.has(path.extname(p).toLowerCase()) && fs.existsSync(p))
      if (validPaths.length === 0) { writeEvent({ type: 'error', message: 'No audio files found at the provided paths.' }); res.end(); return }
      writeEvent({ type: 'start', total: validPaths.length })
      let token: string | null = null
      if (hasSpotify) {
        try { token = await authenticate(SPOTIFY_CLIENT_ID!, SPOTIFY_CLIENT_SECRET!) } catch { /* continue without Spotify */ }
      }
      const existing = readExistingResultsFile(APPLE_RESULTS_PATH)
      const resultsJson: Record<string, AppSong> = { ...existing }
      let completed = 0
      for (const filePath of validPaths) {
        const file = path.basename(filePath)
        completed++
        writeEvent({ type: 'progress', completed, total: validPaths.length, folder: label, file })
        const cached = existing[filePath]
        if (cached) {
          // Back-fill comment/year into older cached entries that were saved before these fields existed
          if (!cached.comment || cached.year == null) {
            try {
              const meta = await mm.parseFile(filePath, { duration: false })
              if (!cached.comment && meta.common.comment?.[0]?.text) cached.comment = meta.common.comment[0].text
              if (cached.year == null && meta.common.year != null) cached.year = meta.common.year
            } catch { /* non-fatal */ }
          }
          resultsJson[filePath] = cached; continue
        }
        try {
          let localGenres: string[] = []
          let localArtist: string | null = null
          let localTitle: string = path.basename(filePath, path.extname(filePath))
          let localDuration: number | null = null
          let localComment: string | undefined
          let localYear: number | undefined
          try {
            const meta = await mm.parseFile(filePath, { duration: true })
            localGenres = meta.common.genre ?? []
            localArtist = meta.common.artist ?? null
            if (meta.common.title) localTitle = meta.common.title
            if (meta.format.duration != null) localDuration = meta.format.duration
            // Eagerly read comment + year; also picked up by analyzeAudio but this
            // ensures they're present even when analysis falls back to Spotify features
            if (meta.common.comment?.[0]?.text) localComment = meta.common.comment[0].text
            if (meta.common.year != null) localYear = meta.common.year
          } catch { /* ignore */ }
          const match = token ? await searchTrack(localArtist, localTitle, token) : null
          const [features, spotifyGenres] = await Promise.all([
            analyzeAudio(filePath),
            localGenres.length === 0 && match?.artistId && token ? getArtistGenres(match.artistId, token) : Promise.resolve([])
          ])
          const finalFeatures = features
          if (!finalFeatures) continue
          const keyInfo = toCamelot(finalFeatures.pitchClass, finalFeatures.mode)
          if (!keyInfo) continue
          const genres = localGenres.length > 0 ? localGenres : spotifyGenres
          const normalizedBpm = normalizeBpm(finalFeatures.bpm, finalFeatures.energy, genres, finalFeatures.tagBpm)
          const camelot = keyInfo.camelot
          const resolvedYear = finalFeatures.year ?? localYear
          const resolvedComment = finalFeatures.comment ?? localComment
          resultsJson[filePath] = { filePath, file, artist: localArtist ?? 'Unknown artist', title: localTitle, ...(localDuration != null ? { duration: localDuration } : {}), spotifyArtist: match?.spotifyArtist, spotifyTitle: match?.spotifyTitle, bpm: normalizedBpm, key: keyInfo.keyName, camelot, ...keyMeta(finalFeatures), energy: finalFeatures.energy, genres, ...(localGenres.length === 0 && spotifyGenres.length > 0 ? { genresFromSpotify: true } : {}), ...(resolvedYear != null ? { year: resolvedYear } : {}), ...(resolvedComment ? { comment: resolvedComment } : {}), ...(finalFeatures.energyProfile ? { energyProfile: finalFeatures.energyProfile } : {}), ...(finalFeatures.waveform ? { waveform: finalFeatures.waveform } : {}), ...(finalFeatures.frequencyWaveform ? { frequencyWaveform: finalFeatures.frequencyWaveform } : {}), semanticTags: deriveSemanticTags({ bpm: normalizedBpm, camelot, energy: finalFeatures.energy, genres, ...finalFeatures.spectral }) }
        } catch { /* skip */ }
      }
      for (const song of Object.values(resultsJson)) {
        if (!song.semanticTags) song.semanticTags = deriveSemanticTags({ bpm: song.bpm, camelot: song.camelot, energy: song.energy, genres: song.genres })
      }
      saveResults(APPLE_RESULTS_PATH, resultsJson)
      const songs = Object.values(resultsJson)
      writeEvent({ type: 'done', total: validPaths.length, analyzed: songs.length, libraryName: label, songs, resultsJson })
      res.end()
    } catch (err) { writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Analysis failed.' }); res.end() }
  })

  middlewares.use('/api/export-m3u', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    const body = await readJsonBody(req) as { content?: string; filename?: string }
    const { playlistsFolder } = readSettings()
    if (!playlistsFolder) { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: 'playlistsFolder not set in settings.' })); return }
    const filename = (body.filename ?? 'djfriend-set.m3u').replace(/[/\\?%*:|"<>]/g, '-').replace(/\r|\n/g, '').split('\0').join('')
    const outPath = path.join(playlistsFolder, filename)
    fs.mkdirSync(playlistsFolder, { recursive: true })
    fs.writeFileSync(outPath, body.content ?? '', 'utf-8')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ ok: true, path: outPath }))
  })

  middlewares.use('/api/export-rekordbox-xml', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    const body = await readJsonBody(req) as { content?: string; filename?: string }
    const { rekordboxFolder } = readSettings()
    if (!rekordboxFolder) { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ error: 'Set a Rekordbox XML folder in Settings first.' })); return }
    const filename = (body.filename ?? 'djfriend-set.xml').replace(/[/\\?%*:|"<>]/g, '-').replace(/\r|\n/g, '').split('\0').join('')
    const outPath = path.join(rekordboxFolder, filename)
    fs.mkdirSync(rekordboxFolder, { recursive: true })
    fs.writeFileSync(outPath, body.content ?? '', 'utf-8')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ ok: true, path: outPath }))
  })

  middlewares.use('/api/analyze-upload', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    let tempRoot: string | null = null
    try {
      const parsed = await parseUploadedFolder(req as NodeJS.ReadableStream & { headers: Record<string, string | string[] | undefined> })
      tempRoot = parsed.tempRoot
      const analysis = await analyzeLibrary(parsed.rootPath, parsed.rootLabel, writeEvent)
      writeEvent({ type: 'done', total: analysis.total, analyzed: analysis.analyzed, libraryName: parsed.rootLabel, songs: liteSongs(analysis.songs) })
      res.end()
    } catch (err) { writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Upload failed.' }); res.end() }
    finally { if (tempRoot && fs.existsSync(tempRoot)) fs.rmSync(tempRoot, { recursive: true, force: true }) }
  })

  middlewares.use('/api/play-in-music', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    if (process.platform !== 'darwin') { res.statusCode = 501; res.end(JSON.stringify({ error: 'Apple Music is only available on macOS.' })); return }
    const body = await readJsonBody(req) as Record<string, unknown>
    const sanitizeAs = (s: string) => s.replace(/[\r\n\0]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const filePath = typeof body.filePath === 'string' ? body.filePath : null
    const artist = typeof body.artist === 'string' ? body.artist : ''
    const title = typeof body.title === 'string' ? body.title : ''
    const script = filePath
      ? `tell application "Music"\nactivate\nopen POSIX file "${sanitizeAs(filePath)}"\nend tell`
      : `tell application "Music"\nactivate\nset r to (search library playlist 1 for "${sanitizeAs(`${artist} ${title}`)}")\nif length of r > 0 then\nplay item 1 of r\nend if\nend tell`
    try {
      await execFileAsync('osascript', ['-e', script])
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: true }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Playback failed' })) }
  })

  middlewares.use('/api/reveal-in-finder', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    const body = await readJsonBody(req) as Record<string, unknown>
    const filePath = typeof body.filePath === 'string' ? body.filePath : null
    if (!filePath) { res.statusCode = 400; res.end(JSON.stringify({ error: 'filePath required' })); return }
    try {
      if (process.platform === 'darwin') {
        await execFileAsync('open', ['-R', filePath])
      } else if (process.platform === 'win32') {
        await execFileAsync('explorer', [`/select,${filePath}`])
      } else {
        await execFileAsync('xdg-open', [path.dirname(filePath)])
      }
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: true }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed' })) }
  })

  middlewares.use('/api/audio-stream', (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const url = new URL(req.url ?? '', 'http://localhost')
    const filePath = url.searchParams.get('path')
    if (!filePath) { res.statusCode = 400; res.end('Missing path'); return }
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(songsFolder ?? '', filePath)
    if (!isPathAllowed(absolutePath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) { res.statusCode = 403; res.end('Forbidden'); return }
    if (!fs.existsSync(absolutePath)) { res.statusCode = 404; res.end('Not found'); return }
    if (!AUDIO_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) { res.statusCode = 400; res.end('Not an audio file'); return }

    const ext = path.extname(absolutePath).toLowerCase()
    const mimeTypes: Record<string, string> = { '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.aiff': 'audio/aiff', '.aif': 'audio/aiff', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg' }
    const contentType = mimeTypes[ext] ?? 'audio/mpeg'
    const stat = fs.statSync(absolutePath)
    const total = stat.size
    const rangeHeader = req.headers['range']

    if (rangeHeader) {
      const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-')
      const start = parseInt(startStr, 10)
      const end = endStr ? parseInt(endStr, 10) : Math.min(start + 1024 * 1024, total - 1)
      const chunkSize = end - start + 1
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`)
      res.setHeader('Accept-Ranges', 'bytes')
      res.setHeader('Content-Length', chunkSize)
      res.setHeader('Content-Type', contentType)
      fs.createReadStream(absolutePath, { start, end }).pipe(res)
    } else {
      res.setHeader('Content-Length', total)
      res.setHeader('Content-Type', contentType)
      res.setHeader('Accept-Ranges', 'bytes')
      fs.createReadStream(absolutePath).pipe(res)
    }
  })

  // Push DJFriend playlists into Music.app. Streams NDJSON: progress events, then done or error.
  // Closing the request (client cancel) stops the export.
  middlewares.use('/api/apple-music/export', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`) }
    if (process.platform !== 'darwin') { writeEvent({ type: 'error', message: 'Apple Music export is only available on macOS.' }); res.end(); return }
    let job
    try {
      job = validateExportJob(await readJsonBody(req))
    } catch (err) {
      writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Invalid export job' }); res.end(); return
    }
    const controller = new AbortController()
    res.on('close', () => { if (!res.writableFinished) controller.abort() })
    try {
      const result = await runMusicExport(job, { signal: controller.signal, onProgress: p => writeEvent({ type: 'progress', ...p }) })
      writeEvent({ type: 'done', result })
    } catch (err) {
      writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Apple Music export failed' })
    }
    res.end()
  })

  middlewares.use('/api/apple-music-playlists', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    if (process.platform !== 'darwin') { res.end(JSON.stringify([])); return }
    try {
      const playlists = await listAppleMusicPlaylists()
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(playlists))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to list playlists.' })) }
  })

  // Playlists from the last "Import entire library". ?refresh=1 re-reads them from Music first
  // (so playlists added, changed or deleted in Music show up). null = never imported.
  middlewares.use('/api/apple-music-library-playlists', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      if (!fs.existsSync(APPLE_PLAYLISTS_PATH)) { res.end('null'); return }
      if (process.platform === 'darwin' && new URL(req.url ?? '', 'http://x').searchParams.get('refresh') === '1') {
        const { playlists } = await readMusicLibrary(AUDIO_EXTENSIONS)
        const map = applePlaylistMap(playlists)
        saveApplePlaylistMap(map)
        res.end(JSON.stringify(map))
        return
      }
      res.end(fs.readFileSync(APPLE_PLAYLISTS_PATH, 'utf-8'))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to read playlists.' })) }
  })

  middlewares.use('/api/analyze-apple-music', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    if (process.platform !== 'darwin') { writeEvent({ type: 'error', message: 'Apple Music is only available on macOS.' }); res.end(); return }
    try {
      const body = await readJsonBody(req) as Record<string, unknown>
      if (body?.all === true) {
        const analysis = await analyzeEntireAppleMusic(writeEvent)
        writeEvent({ type: 'done', total: analysis.total, analyzed: analysis.analyzed, libraryName: 'Apple Music library', songs: liteSongs(analysis.songs), allPlaylists: analysis.allPlaylists, allPlaylistFolders: analysis.allPlaylistFolders })
        res.end()
        return
      }
      const playlistName = typeof body?.playlistName === 'string' ? (body.playlistName as string).trim() : ''
      if (!playlistName) { writeEvent({ type: 'error', message: 'Missing playlistName.' }); res.end(); return }
      const rawHint = body?.bpmHint as { min?: unknown; max?: unknown } | undefined
      const bpmHint = (rawHint && typeof rawHint.min === 'number' && typeof rawHint.max === 'number')
        ? { min: rawHint.min, max: rawHint.max }
        : undefined
      const analysis = await analyzeAppleMusicLibrary(playlistName, writeEvent, bpmHint)
      writeEvent({ type: 'done', total: analysis.total, analyzed: analysis.analyzed, libraryName: 'Apple Music', songs: liteSongs(analysis.songs), playlistFiles: analysis.playlistFiles })
      res.end()
    } catch (err) {
      console.error('[analyze-apple-music] fatal error:', err instanceof Error ? err.stack ?? err.message : err)
      writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Apple Music analysis failed.' })
      res.end()
    }
  })

  middlewares.use('/api/update-tags', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    try {
      const body = await readJsonBody(req) as Record<string, unknown>
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : null
      const tags = typeof body.tags === 'object' && body.tags !== null ? body.tags as Record<string, unknown> : null
      if (!filePath || !tags) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing filePath or tags' })); return }
      let absolutePath = filePath
      if (!path.isAbsolute(filePath) && songsFolder) absolutePath = path.join(songsFolder, filePath)
      if (!isPathAllowed(absolutePath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) { res.statusCode = 403; res.end(JSON.stringify({ error: 'Path not allowed' })); return }
      if (!fs.existsSync(absolutePath)) { res.statusCode = 404; res.end(JSON.stringify({ error: 'File not found' })); return }
      if (!AUDIO_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Not an audio file' })); return }
      const id3Tags: NodeID3.Tags = {}
      if (typeof tags.title === 'string') id3Tags.title = tags.title.trim()
      if (typeof tags.artist === 'string') id3Tags.artist = tags.artist.trim()
      if (typeof tags.genre === 'string') id3Tags.genre = tags.genre.trim()
      if (typeof tags.bpm === 'number') id3Tags.bpm = String(Math.round(tags.bpm))
      if (typeof tags.year === 'number' && tags.year > 0) id3Tags.year = String(tags.year)
      if (typeof tags.year === 'string' && tags.year.trim()) id3Tags.year = tags.year.trim()
      if (typeof tags.comment === 'string') id3Tags.comment = { language: 'eng', text: tags.comment.trim() }
      if (Object.keys(id3Tags).length === 0) { res.statusCode = 400; res.end(JSON.stringify({ error: 'No tags to update' })); return }
      if (path.extname(absolutePath).toLowerCase() !== '.mp3') { res.statusCode = 400; res.end(JSON.stringify({ error: 'Tag editing only supported for MP3' })); return }
      let result: true | Error
      try { result = NodeID3.update(id3Tags, absolutePath) }
      catch {
        const existing = NodeID3.read(absolutePath)
        const merged = { ...existing, ...id3Tags } as Record<string, unknown>
        delete merged.raw; delete merged.uniqueFileIdentifier; delete merged.generalObject; delete merged.privateFrames
        result = NodeID3.write(merged as NodeID3.Tags, absolutePath)
      }
      if (result !== true) throw new Error(result instanceof Error ? result.message : 'node-id3 write failed')
      const patchResults = (resultsPath: string, key: string): void => {
        if (!fs.existsSync(resultsPath)) return
        try {
          const results = loadResults<AppSong>(resultsPath)
          const entry = results[key]; if (!entry) return
          if (typeof tags.title === 'string' && tags.title.trim()) entry.title = tags.title.trim()
          if (typeof tags.artist === 'string' && tags.artist.trim()) entry.artist = tags.artist.trim()
          if (typeof tags.genre === 'string') { entry.genres = tags.genre.trim() ? tags.genre.split(',').map((g: string) => g.trim()).filter(Boolean) : []; delete entry.genresFromSpotify }
          if (typeof tags.bpm === 'number') entry.bpm = tags.bpm
          if (typeof tags.year === 'number' && tags.year > 0) entry.year = tags.year
          if (typeof tags.year === 'string' && tags.year.trim()) entry.year = parseInt(tags.year, 10) || entry.year
          if (typeof tags.comment === 'string') entry.comment = tags.comment.trim() || undefined
          saveResults(resultsPath, results, { defer: true, keys: [key] })
        } catch { /* ignore */ }
      }
      if (songsFolder) patchResults(path.join(songsFolder, 'results.json'), path.relative(songsFolder, absolutePath).replace(/\\/g, '/'))
      patchResults(APPLE_RESULTS_PATH, absolutePath)
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ok: true }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Failed to update tags' })) }
  })


  // Key/BPM from live-captured audio (e.g. a vinyl record played into the audio input).
  // Body: raw mono Float32 PCM (little-endian); ?sampleRate=. Analysed in memory, never stored.
  const MAX_PCM_BYTES = 90 * 48000 * 4   // 90 s at 48 kHz
  middlewares.use('/api/analyze-pcm', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    const url = new URL(req.url ?? '', 'http://localhost')
    const sampleRate = Number(url.searchParams.get('sampleRate'))
    if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Invalid sampleRate' })); return }
    const chunks: Buffer[] = []
    let size = 0
    let tooBig = false
    req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_PCM_BYTES) tooBig = true; else chunks.push(c) })
    req.on('end', () => {
      if (tooBig) { res.statusCode = 413; res.end(JSON.stringify({ error: 'Recording too long' })); return }
      const buf = Buffer.concat(chunks)
      const n = Math.floor(buf.length / 4)
      const samples = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 4))   // copy → 4-byte aligned
      const r = analyzePcm(samples, sampleRate)
      const keyInfo = r ? toCamelot(r.pitchClass, r.mode) : null
      if (!r || !keyInfo) { res.statusCode = 422; res.end(JSON.stringify({ error: 'Could not detect a key — is the record playing and the input level up?' })); return }
      res.end(JSON.stringify({ ok: true, camelot: keyInfo.camelot, key: keyInfo.keyName, keyConfidence: r.keyConfidence, keyVersion: r.keyVersion, bpm: r.bpm }))
    })
  })

  middlewares.use('/api/reanalyze-track', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as Record<string, unknown>
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : null
      if (!filePath) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing filePath' })); return }
      let absolutePath = filePath
      if (!path.isAbsolute(filePath) && songsFolder) absolutePath = path.join(songsFolder, filePath)
      if (!isPathAllowed(absolutePath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) { res.statusCode = 403; res.end(JSON.stringify({ error: 'Path not allowed' })); return }
      if (!fs.existsSync(absolutePath)) { res.statusCode = 404; res.end(JSON.stringify({ error: 'File not found' })); return }
      if (!AUDIO_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Not an audio file' })); return }

      const bpmHint = (typeof body.bpmMin === 'number' && typeof body.bpmMax === 'number')
        ? { min: body.bpmMin as number, max: body.bpmMax as number } : undefined
      const features = await analyzeAudio(absolutePath, bpmHint)
      if (!features) { res.statusCode = 422; res.end(JSON.stringify({ error: 'Audio analysis failed' })); return }
      const keyInfo = toCamelot(features.pitchClass, features.mode)
      if (!keyInfo) { res.statusCode = 422; res.end(JSON.stringify({ error: 'Key detection failed' })); return }

      // Read cached genres so normalizeBpm can still apply genre-aware adjustments
      const patchResultsFile = (resultsPath: string, key: string, patch: Partial<AppSong>): void => {
        if (!fs.existsSync(resultsPath)) return
        try {
          const results = loadResults<AppSong>(resultsPath)
          if (!results[key]) return
          Object.assign(results[key], patch)
          saveResults(resultsPath, results, { defer: true, keys: [key] })
        } catch { /* ignore */ }
      }

      const cachedGenres: string[] = (() => {
        try {
          if (songsFolder) {
            const r = loadResults<AppSong>(path.join(songsFolder, 'results.json'))
            const key = path.relative(songsFolder, absolutePath).replace(/\\/g, '/')
            return r[key]?.genres ?? []
          }
        } catch { /* ignore */ }
        try {
          const r = loadResults<AppSong>(APPLE_RESULTS_PATH)
          return r[absolutePath]?.genres ?? []
        } catch { return [] }
      })()

      const bpm = normalizeBpm(features.bpm, features.energy, cachedGenres, features.tagBpm)
      const semanticTags = deriveSemanticTags({ bpm, camelot: keyInfo.camelot, energy: features.energy, genres: cachedGenres, ...features.spectral })
      const patch: Partial<AppSong> = {
        bpm, key: keyInfo.keyName, camelot: keyInfo.camelot, ...keyMeta(features), energy: features.energy, semanticTags,
        ...(features.waveform ? { waveform: features.waveform } : {}),
        ...(features.frequencyWaveform ? { frequencyWaveform: features.frequencyWaveform } : {}),
        ...(features.vocalTimeline ? { vocalTimeline: features.vocalTimeline } : {}),
      }

      if (songsFolder) patchResultsFile(path.join(songsFolder, 'results.json'), path.relative(songsFolder, absolutePath).replace(/\\/g, '/'), patch)
      patchResultsFile(APPLE_RESULTS_PATH, absolutePath, patch)

      res.end(JSON.stringify({ ok: true, bpm, key: keyInfo.keyName, camelot: keyInfo.camelot, ...keyMeta(features), energy: features.energy, waveform: features.waveform, frequencyWaveform: features.frequencyWaveform, vocalTimeline: features.vocalTimeline }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Reanalysis failed' })) }
  })

  // File details for library tracks (duplicates finder): size, dates, format, bitrate. Read-only.
  // Body: { paths: string[] } — library file keys or absolute paths (max 200).
  middlewares.use('/api/file-info', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as { paths?: unknown }
      const paths = Array.isArray(body.paths) ? body.paths.filter((p): p is string => typeof p === 'string').slice(0, 200) : []
      const out = []
      for (const p of paths) {
        const abs = !path.isAbsolute(p) && songsFolder ? path.join(songsFolder, p) : p
        if (!path.isAbsolute(abs) || !isPathAllowed(abs, songsFolder, path.dirname(APPLE_RESULTS_PATH)) || !fs.existsSync(abs)) { out.push({ path: p, exists: false }); continue }
        const st = fs.statSync(abs)
        let f: mm.IFormat | undefined
        try { f = (await mm.parseFile(abs, { skipCovers: true, duration: false })).format } catch { /* unreadable tags — size/date still useful */ }
        out.push({
          path: p, exists: true, sizeBytes: st.size, modifiedMs: Math.round(st.mtimeMs),
          codec: f?.codec, container: f?.container, lossless: f?.lossless,
          bitrateKbps: f?.bitrate ? Math.round(f.bitrate / 1000) : undefined,
          sampleRate: f?.sampleRate, bitsPerSample: f?.bitsPerSample, channels: f?.numberOfChannels, durationSec: f?.duration,
        })
      }
      res.end(JSON.stringify({ ok: true, files: out }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'File info failed' })) }
  })

  // Audio quality checker: measures one library file (frequency range, bitrate, clipping, stereo, damage).
  // Read-only — nothing is written to results.json. Scoring happens in app/lib/audioQuality.ts.
  middlewares.use('/api/audio-quality', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as Record<string, unknown>
      const filePath = typeof body.filePath === 'string' ? body.filePath.trim() : null
      if (!filePath) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing filePath' })); return }
      let absolutePath = filePath
      if (!path.isAbsolute(filePath) && songsFolder) absolutePath = path.join(songsFolder, filePath)
      if (!isPathAllowed(absolutePath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) { res.statusCode = 403; res.end(JSON.stringify({ error: 'Path not allowed' })); return }
      if (!fs.existsSync(absolutePath)) { res.statusCode = 404; res.end(JSON.stringify({ error: 'File not found' })); return }
      if (!AUDIO_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Not an audio file' })); return }
      const metrics = await checkAudioQuality(absolutePath)
      res.end(JSON.stringify({ ok: true, metrics }))
    } catch (err) { res.statusCode = 422; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Could not read the audio' })) }
  })

  // Re-analyze entire library: re-runs audio analysis on all tracks, updates energy/bpm/key
  middlewares.use('/api/reanalyze-library', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    const writeEvent = (event: Record<string, unknown>) => { res.write(`${JSON.stringify(event)}\n`) }
    try {
      const targetPath = fs.existsSync(APPLE_RESULTS_PATH) ? APPLE_RESULTS_PATH
        : songsFolder ? path.join(songsFolder, 'results.json') : null
      if (!targetPath) { writeEvent({ type: 'error', message: 'No results.json found' }); res.end(); return }

      const results = loadResults<AppSong>(targetPath)
      const keys = Object.keys(results).filter(k => {
        const fp = results[k].filePath
        return fp && fs.existsSync(fp) && AUDIO_EXTENSIONS.has(path.extname(fp).toLowerCase())
      })

      writeEvent({ type: 'start', total: keys.length })
      let completed = 0
      let updated = 0

      for (const key of keys) {
        completed++
        const song = results[key]
        const fp = song.filePath!
        writeEvent({ type: 'progress', completed, total: keys.length, file: path.basename(fp) })
        await new Promise<void>(r => setImmediate(r))

        try {
          const features = await analyzeAudio(fp)
          if (!features) continue
          const keyInfo = toCamelot(features.pitchClass, features.mode)
          if (!keyInfo) continue

          const bpm = normalizeBpm(features.bpm, features.energy, song.genres ?? [], features.tagBpm)
          song.bpm = bpm
          song.key = keyInfo.keyName
          song.camelot = keyInfo.camelot
          Object.assign(song, keyMeta(features))
          song.energy = features.energy
          if (features.energyProfile) (song as unknown as Record<string, unknown>).energyProfile = features.energyProfile
          if (features.waveform) (song as unknown as Record<string, unknown>).waveform = features.waveform
          if (features.frequencyWaveform) (song as unknown as Record<string, unknown>).frequencyWaveform = features.frequencyWaveform
          if (features.vocalTimeline) (song as unknown as Record<string, unknown>).vocalTimeline = features.vocalTimeline
          song.semanticTags = deriveSemanticTags({ bpm, camelot: keyInfo.camelot, energy: features.energy, genres: song.genres ?? [], ...features.spectral })
          updated++
        } catch { /* skip failed tracks */ }
      }

      // Percentile-normalize energy across the library
      normalizeLibraryEnergy(results)
      saveResults(targetPath, results)

      writeEvent({ type: 'done', updated, total: keys.length })
      res.end()
    } catch (err) {
      writeEvent({ type: 'error', message: err instanceof Error ? err.message : 'Re-analysis failed' })
      res.end()
    }
  })

  // Album art: extract embedded cover from audio file on demand
  middlewares.use('/api/album-art', async (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const url = new URL(req.url ?? '', 'http://localhost')
    const filePath = url.searchParams.get('path')
    if (!filePath) { res.statusCode = 400; res.end('Missing path'); return }
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(songsFolder ?? '', filePath)
    if (!isPathAllowed(absolutePath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) { res.statusCode = 403; res.end('Forbidden'); return }
    if (!AUDIO_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) { res.statusCode = 400; res.end('Not an audio file'); return }
    try {
      const meta = await mm.parseFile(absolutePath, { skipCovers: false, duration: false })
      const pic = meta.common.picture?.[0]
      if (!pic) { res.statusCode = 404; res.end('No artwork'); return }
      res.setHeader('Content-Type', pic.format)
      res.setHeader('Cache-Control', 'public, max-age=86400')
      res.end(pic.data)
    } catch { res.statusCode = 500; res.end('Error reading artwork') }
  })

  // Patch track metadata — writes ID3 tags to the file (MP3 only) AND patches results.json
  // DJ software status — detect installed Rekordbox / Serato
  // Cross-platform Rekordbox xml output path
  const getRekordboxXmlPath = (): string => {
    const home = os.homedir()
    if (process.platform === 'win32') {
      const musicDir = process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'Music', 'rekordbox') : path.join(home, 'Music', 'rekordbox')
      return path.join(musicDir, 'rekordbox.xml')
    }
    return path.join(home, 'Music', 'rekordbox', 'rekordbox.xml')
  }

  middlewares.use('/api/dj-software-status', (req, res, next) => {
    if (req.method !== 'GET') { next(); return }
    const home = os.homedir()
    const rekordbox = fs.existsSync(path.join(home, 'Library', 'Pioneer', 'rekordbox')) ||
                      fs.existsSync(path.join(home, 'AppData', 'Roaming', 'Pioneer', 'rekordbox'))
    const serato    = fs.existsSync(path.join(home, 'Music', 'Serato')) ||
                      fs.existsSync(path.join(home, 'Documents', 'Serato'))
    const xmlPath   = getRekordboxXmlPath()
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ rekordbox, serato, rekordboxXmlPath: xmlPath, rekordboxXmlExists: fs.existsSync(xmlPath) }))
  })

  // Send set directly to Rekordbox XML watched folder
  middlewares.use('/api/send-to-rekordbox', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as { xml?: string }
      if (typeof body.xml !== 'string' || !body.xml.trim()) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing xml' })); return }
      const xmlPath = getRekordboxXmlPath()
      const xmlDir  = path.dirname(xmlPath)
      const isFirstTime = !fs.existsSync(xmlPath)
      if (!fs.existsSync(xmlDir)) fs.mkdirSync(xmlDir, { recursive: true })
      fs.writeFileSync(xmlPath, body.xml, 'utf-8')
      res.end(JSON.stringify({ ok: true, path: xmlPath, isFirstTime }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Write failed' })) }
  })

  middlewares.use('/api/track-meta', async (req, res, next) => {
    if (req.method !== 'PATCH') { next(); return }
    let body: { file?: string; patch?: Partial<AppSong> }
    try { body = JSON.parse(await new Promise<string>((resolve, reject) => { let d = ''; req.on('data', c => { d += c }); req.on('end', () => resolve(d)); req.on('error', reject) })) } catch { res.statusCode = 400; res.end(JSON.stringify({ error: 'Invalid JSON' })); return }
    const { file, patch } = body
    if (!file || !patch) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing file or patch' })); return }
    const allowed: (keyof AppSong)[] = ['artist', 'title', 'genres', 'year', 'comment', 'bpm', 'album', 'label', 'catalogNumber', 'isrc']
    const safePatch: Partial<AppSong> = {}
    for (const k of allowed) { if (k in patch) (safePatch as Record<string, unknown>)[k] = patch[k] }
    if (Object.keys(safePatch).length === 0) { res.statusCode = 400; res.end(JSON.stringify({ error: 'No patchable fields' })); return }

    // Write ID3 tags to the actual file if it is a local MP3
    const resolvedPath = (() => {
      if (path.isAbsolute(file) && fs.existsSync(file)) return file
      if (songsFolder) { const p = path.join(songsFolder, file); if (fs.existsSync(p)) return p }
      // Apple Music tracks: the UI id is a basename — look up the stored full path
      try {
        if (fs.existsSync(APPLE_RESULTS_PATH)) {
          const r = loadResults<AppSong>(APPLE_RESULTS_PATH)
          const [k] = resolveResultKeys(r, [file])
          const fp = k ? r[k].filePath : undefined
          if (fp && fs.existsSync(fp)) return fp
        }
      } catch { /* ignore */ }
      return null
    })()
    // Write tags into the file itself (MP3: ID3, FLAC: Vorbis comments). Other formats: library only.
    let fileWritten = false
    const ext = resolvedPath ? path.extname(resolvedPath).toLowerCase() : ''
    if (resolvedPath && ext === '.flac' && isPathAllowed(resolvedPath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) {
      try {
        const v: Record<string, string | string[]> = {}
        if (typeof safePatch.title === 'string') v.TITLE = safePatch.title
        if (typeof safePatch.artist === 'string') v.ARTIST = safePatch.artist
        if (Array.isArray(safePatch.genres)) v.GENRE = safePatch.genres
        if (typeof safePatch.year === 'number' && safePatch.year > 0) v.DATE = String(safePatch.year)
        if (typeof safePatch.comment === 'string') v.COMMENT = safePatch.comment
        if (typeof safePatch.bpm === 'number') v.BPM = String(Math.round(safePatch.bpm))
        if (typeof safePatch.album === 'string') v.ALBUM = safePatch.album
        if (typeof safePatch.label === 'string') v.LABEL = safePatch.label
        if (typeof safePatch.catalogNumber === 'string') v.CATALOGNUMBER = safePatch.catalogNumber
        if (typeof safePatch.isrc === 'string') v.ISRC = safePatch.isrc
        if (Object.keys(v).length > 0) { writeFlacTags(resolvedPath, v); fileWritten = true }
      } catch (err) { console.warn('[track-meta] FLAC tag write failed:', err instanceof Error ? err.message : err) }
    }
    if (resolvedPath && ext === '.mp3' && isPathAllowed(resolvedPath, songsFolder, path.dirname(APPLE_RESULTS_PATH))) {
      try {
        const id3Tags: NodeID3.Tags = {}
        if (typeof safePatch.album === 'string') id3Tags.album = safePatch.album
        if (typeof safePatch.label === 'string') id3Tags.publisher = safePatch.label
        if (typeof safePatch.isrc === 'string') id3Tags.ISRC = safePatch.isrc
        if (typeof safePatch.catalogNumber === 'string') id3Tags.userDefinedText = [{ description: 'CATALOGNUMBER', value: safePatch.catalogNumber }]
        if (typeof safePatch.title === 'string') id3Tags.title = safePatch.title
        if (typeof safePatch.artist === 'string') id3Tags.artist = safePatch.artist
        if (Array.isArray(safePatch.genres)) id3Tags.genre = safePatch.genres.join(', ')
        if (typeof safePatch.year === 'number' && safePatch.year > 0) id3Tags.year = String(safePatch.year)
        if (typeof safePatch.comment === 'string') id3Tags.comment = { language: 'eng', text: safePatch.comment }
        if (typeof safePatch.bpm === 'number') id3Tags.bpm = String(Math.round(safePatch.bpm))
        if (Object.keys(id3Tags).length > 0) {
          try { NodeID3.update(id3Tags, resolvedPath) }
          catch {
            const existing = NodeID3.read(resolvedPath)
            const merged = { ...existing, ...id3Tags } as Record<string, unknown>
            delete merged.raw; delete merged.uniqueFileIdentifier; delete merged.generalObject; delete merged.privateFrames
            NodeID3.write(merged as NodeID3.Tags, resolvedPath)
          }
          fileWritten = true
        }
      } catch { /* non-fatal — results.json still gets patched */ }
    }

    const patchFile = (resultsPath: string, key: string): void => {
      if (!fs.existsSync(resultsPath)) return
      try {
        const results = loadResults<AppSong>(resultsPath)
        const [k] = resolveResultKeys(results, [key])
        if (!k) return
        Object.assign(results[k], safePatch)
        saveResults(resultsPath, results, { defer: true, keys: [k] })
      } catch { /* ignore */ }
    }
    if (songsFolder) patchFile(path.join(songsFolder, 'results.json'), file)
    patchFile(APPLE_RESULTS_PATH, file)
    res.end(JSON.stringify({ ok: true, fileWritten }))
  })

  // Auto-tagger: file tags + MusicBrainz + Discogs (user's login) candidates for one track.
  // Read-only. Body: { file, filePath?, artist, title }. Matching/choosing happens in app/lib/autoTag.ts.
  middlewares.use('/api/auto-tag/lookup', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    res.setHeader('Content-Type', 'application/json')
    try {
      const body = await readJsonBody(req) as Record<string, unknown>
      const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string).trim() : '')
      const rel = str('filePath') || str('file')
      let absolutePath: string | null = rel
      if (rel && !path.isAbsolute(rel) && songsFolder) absolutePath = path.join(songsFolder, rel)
      if (!absolutePath || !isPathAllowed(absolutePath, songsFolder, path.dirname(APPLE_RESULTS_PATH)) || !fs.existsSync(absolutePath)) absolutePath = null
      const s = readSettings()
      const discogsAuth = s.discogsConsumerKey && s.discogsConsumerSecret && s.discogsAccessToken && s.discogsAccessTokenSecret
        ? (url: string) => discogsAuthHeader({
          method: 'GET', url,
          consumerKey: s.discogsConsumerKey!, consumerSecret: s.discogsConsumerSecret!,
          token: s.discogsAccessToken, tokenSecret: s.discogsAccessTokenSecret,
        })
        : null
      const result = await autoTagLookup(absolutePath, { artist: str('artist'), title: str('title') }, discogsAuth)
      res.end(JSON.stringify({ ok: true, ...result }))
    } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Lookup failed' })) }
  })

  // Remove tracks from results.json by file key
  middlewares.use('/api/remove-tracks', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    let body: { files?: string[] }
    try { body = JSON.parse(await new Promise<string>((resolve, reject) => { let d = ''; req.on('data', c => { d += c }); req.on('end', () => resolve(d)); req.on('error', reject) })) } catch { res.statusCode = 400; res.end(JSON.stringify({ error: 'Invalid JSON' })); return }
    const { files } = body
    if (!Array.isArray(files) || files.length === 0) { res.statusCode = 400; res.end(JSON.stringify({ error: 'Missing files array' })); return }
    const removeFromFile = (resultsPath: string): void => {
      if (!fs.existsSync(resultsPath)) return
      try {
        const results = loadResults<AppSong>(resultsPath)
        const keys = resolveResultKeys(results, files)
        for (const k of keys) delete results[k]
        if (keys.length) saveResults(resultsPath, results, { defer: true, keys })
      } catch { /* ignore */ }
    }
    if (songsFolder) removeFromFile(path.join(songsFolder, 'results.json'))
    removeFromFile(APPLE_RESULTS_PATH)
    res.end(JSON.stringify({ ok: true }))
  })

  // ─── GigFinder routes ─────────────────────────────────────────────────────

  middlewares.use('/api/gigfinder/profile', async (req, res, next) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      res.end(JSON.stringify(readProfile()))
      return
    }
    if (req.method === 'PUT') {
      try {
        const body = await readJsonBody(req)
        writeProfile(body as Parameters<typeof writeProfile>[0])
        res.end(JSON.stringify(readProfile()))
      } catch (err) { res.statusCode = 400; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Bad request' })) }
      return
    }
    next()
  })

  middlewares.use('/api/gigfinder/leads', async (req, res, next) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      res.end(JSON.stringify(readLeads()))
      return
    }
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req) as { venueName?: string; city?: string; country?: string; contact?: Partial<GigLead['contact']>; notes?: string }
        if (!body.venueName || !body.city || !body.country) {
          res.statusCode = 400; res.end(JSON.stringify({ error: 'venueName, city, and country are required' })); return
        }
        const newLead: GigLead = {
          id: crypto.randomUUID(),
          venueName: body.venueName,
          city: body.city,
          country: body.country,
          locationClass: 'LOCAL',
          opportunityDescription: '',
          opportunityTier: 'POTENTIAL',
          genre: { genres: [], confidence: 0, level: 'UNKNOWN', evidenceBullets: [], why: '' },
          scores: { opportunity: 0, contactability: 0, potentialValue: 0, locationFit: 0, overall: 0 },
          contact: {
            confidence: 0,
            whyThisContact: '',
            bestChannel: '',
            bestChannelReason: '',
            ...(body.contact ?? {}),
          },
          whyItFits: [],
          evidence: [],
          status: 'NEW',
          discoveredAt: new Date().toISOString(),
          ...(body.notes !== undefined ? { notes: body.notes } : {}),
        }
        upsertLead(newLead)
        res.statusCode = 201
        res.end(JSON.stringify(newLead))
      } catch (err) { res.statusCode = 400; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Bad request' })) }
      return
    }
    if (req.method === 'DELETE') {
      writeLeads([])
      res.end(JSON.stringify({ ok: true }))
      return
    }
    next()
  })

  middlewares.use('/api/gigfinder/leads/', async (req, res, next) => {
    const urlParts = (req.url ?? '').split('?')[0].split('/')
    const id = urlParts[urlParts.length - 1]
    if (!id) { next(); return }

    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'PUT') {
      try {
        const body = await readJsonBody(req)
        const updated = updateLead(id, body as Partial<Parameters<typeof updateLead>[1]>)
        if (!updated) { res.statusCode = 404; res.end(JSON.stringify({ error: 'Lead not found' })); return }
        res.end(JSON.stringify(updated))
      } catch (err) { res.statusCode = 400; res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Bad request' })) }
      return
    }
    if (req.method === 'DELETE') {
      const ok = deleteLead(id)
      if (!ok) { res.statusCode = 404; res.end(JSON.stringify({ error: 'Lead not found' })); return }
      res.end(JSON.stringify({ ok: true }))
      return
    }
    next()
  })

  middlewares.use('/api/ai/completions', async (req, res, next) => {
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      res.writeHead(204); res.end(); return
    }
    if (req.method !== 'POST') { next(); return }
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', async () => {
      try {
        const { messages, model, maxTokens, apiKey } = JSON.parse(body) as {
          messages: unknown[]; model?: string; maxTokens?: number; apiKey: string
        }
        if (!apiKey) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'No API key provided' } })); return
        }
        const r = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: model ?? 'gpt-4o-mini', messages, max_tokens: maxTokens ?? 400 }),
        })
        const data = await r.json()
        if (!r.ok) {
          console.error('[AI proxy] OpenAI error', r.status, JSON.stringify(data))
        }
        res.writeHead(r.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(data))
      } catch (err) {
        console.error('[AI proxy] error', err)
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { message: String(err) } }))
      }
    })
  })

  // BPM lookup: searches MusicBrainz for each track individually.
  // Returns per-track BPMs so the UI can populate VinylTrackEntry.bpm for every track.
  middlewares.use('/api/discogs/bpm-lookup', async (req, res, next) => {
    if (req.method !== 'POST') { next(); return }
    let body = ''
    req.on('data', (chunk: Buffer) => { body += chunk.toString() })
    req.on('end', async () => {
      try {
        const { artist, tracks } = JSON.parse(body) as {
          artist: string
          tracks: Array<{ position: string; title: string }>
        }
        if (!tracks?.length) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ trackBpms: [], overallBpm: null, source: null })); return
        }

        type TrackResult = { position: string; title: string; bpm: number | null; source: string | null }
        const results: TrackResult[] = tracks.map(t => ({ position: t.position, title: t.title, bpm: null, source: null }))

        // Spotify audio-features API (GET /v1/audio-features) was deprecated Nov 2023
        // and is no longer available — skip straight to MusicBrainz.

        // --- MusicBrainz ---
        const MB_UA = 'DJFriend/1.0 (https://djfriend.app)'
        const stillMissing = results.filter(r => r.bpm === null && r.title?.trim())
        for (const entry of stillMissing.slice(0, 5)) {
          try {
            const q = encodeURIComponent(`recording:"${entry.title}" AND artist:"${artist}"`)
            const r = await fetch(
              `https://musicbrainz.org/ws/2/recording/?query=${q}&fmt=json&limit=3`,
              { headers: { 'User-Agent': MB_UA, Accept: 'application/json' } },
            )
            if (!r.ok) break
            const data = await r.json() as { recordings?: Array<{ bpm?: number; score?: number }> }
            const hit = data.recordings?.find(rec => (rec.score ?? 0) >= 80 && rec.bpm && rec.bpm > 50)
            if (hit?.bpm) {
              entry.bpm = hit.bpm
              entry.source = 'musicbrainz'
            }
            await new Promise(r => setTimeout(r, 1100)) // 1 req/sec rate limit
          } catch (e) {
            console.warn('[bpm-lookup] MusicBrainz failed for', entry.title, e)
            break
          }
        }

        const foundBpms = results.filter(r => r.bpm !== null).map(r => r.bpm as number)
        const overallBpm = foundBpms.length > 0
          ? Math.round([...foundBpms].sort((a, b) => a - b)[Math.floor(foundBpms.length / 2)])
          : null
        const source = results.find(r => r.source)?.source ?? null

        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ trackBpms: results, overallBpm, source }))
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ trackBpms: [], overallBpm: null, source: null, error: String(err) }))
      }
    })
  })

}
