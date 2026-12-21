export interface TipConfig {
  help: boolean // basic UI tips: button labels, drag hints
  info: boolean // musical data: energy values, key compatibility
  ai: boolean   // AI hints: fit warnings, transition hints, why this track
}

export const DEFAULT_TIP_CONFIG: TipConfig = {
  help: true,
  info: true,
  ai: true,
}

export interface EnergyProfile {
  intro:        number  // 0–1, avg normalized RMS of first ~15% of track
  body:         number  // 0–1, avg normalized RMS of middle section
  peak:         number  // 0–1, max normalized RMS window
  outro:        number  // 0–1, avg normalized RMS of last ~15% of track
  variance:     number  // std-dev of per-window RMS across full track
  dropStrength: number  // 0–1, magnitude of the largest energy drop between windows
}

export interface SemanticTags {
  vibeTags: string[];        // e.g. ["euphoric", "driving"]
  moodTags: string[];        // e.g. ["dark", "uplifting"]
  vocalType: 'vocal' | 'instrumental' | 'mostly-vocal';
  venueTags: string[];       // e.g. ["club", "festival"]
  timeOfNightTags: string[]; // e.g. ["peak-time", "closing"]
}

export interface FrequencyWaveform {
  bass: number[]; // ~400 values 0–1, energy in 20–250 Hz per time window
  mid:  number[]; // ~400 values 0–1, energy in 250–4000 Hz per time window
  high: number[]; // ~400 values 0–1, energy in 4000+ Hz per time window
}

export interface Song {
  file: string;
  filePath?: string;
  artist: string;
  title: string;
  spotifyId?: string;
  spotifyArtist?: string;
  spotifyTitle?: string;
  duration?: number; // in seconds (may be absent if not scanned)
  dateAdded?: number; // Unix timestamp (seconds) — set for Apple Music tracks
  bpm: number;
  key: string; // e.g. "E♭ Major"
  camelot: string; // e.g. "5B"
  keyConfidence?: number; // 0–1 margin between the best and second-best key template (local analysis)
  keyVersion?: number;    // key-detection algorithm version that produced key/camelot
  energy: number; // 0.0 – 1.0
  genres: string[];
  genresFromSpotify?: boolean; // true = genres from Spotify API (not final), absent/false = from ID3 tags
  year?: number;               // ID3 year tag
  comment?: string;            // ID3 comment tag (first COMM frame)
  album?: string;              // release / album title (tag or Auto-tag)
  label?: string;              // record label (tag or Auto-tag)
  catalogNumber?: string;      // label catalogue number, e.g. "DRUMCODE123"
  isrc?: string;               // International Standard Recording Code
  semanticTags?: SemanticTags;
  energyProfile?: EnergyProfile;
  waveform?: number[];
  waveformLite?: boolean;      // true = short waveform sent with the library; full one via /api/waveforms
  frequencyWaveform?: FrequencyWaveform;
  vocalTimeline?: number[]; // per-patch vocal probability (~1 value per 3 s of audio)
  discogsReleaseId?: number;
  discogsFromAPI?:   boolean;
  spotifyOnly?:      boolean; // true = no local file; sourced entirely from Spotify audio features
  vinylOnly?:        boolean; // true = vinyl record with no digital copy; BPM/key from AI or manual Discogs data, energy estimated
}

export interface SetTrack extends Song {
  slot: number;
  targetEnergy: number;
  harmonicWarning: boolean;    // true if camelot transition is incompatible
  locked?: boolean;            // true = preserved on regenerate
  selectionReason?: { text: string; quality: 'good' | 'ok' | 'bad' | 'bonus' | 'info' }[];
}

export interface SetScore {
  total: number;          // 0–100 overall quality score
  harmonicRate: number;   // 0–1, fraction of transitions with harmonic warnings
  avgEnergyError: number; // 0–1, average |energy - targetEnergy| across all tracks
  bpmSmoothness: number;  // 0–1, 1 = perfectly smooth BPM flow
}


export interface CurvePoint {
  x: number; // 0.0 – 1.0 (position in set timeline)
  y: number; // 0.0 – 1.0 (energy level)
}

export type VenueType =
  | 'Club'
  | 'Bar'
  | 'Festival'
  | 'Private event'
  | 'Corporate'
  | 'Wedding'
  | 'Boogie';

export type SetPhase = 'Warm-up' | 'Peak time' | 'Cool-down' | 'After-party';

export type ArcPreset = 'Build-up' | 'Peak' | 'Valley' | 'Steady' | 'W-shape' | 'Rising-W';

export interface TagFilters {
  vibeTags: string[];
  moodTags: string[];
  vocalTypes: string[];
  venueTags: string[];
  timeOfNightTags: string[];
}

export type DateField = 'dateAdded' | 'releaseYear';
export type DateFilterPreset = 'all' | 'thisYear' | 'lastYear' | 'older' | 'range';

export interface DateFilter {
  field: DateField;
  preset: DateFilterPreset;
  rangeFrom?: string; // ISO date YYYY-MM-DD; undefined = beginning of time ("Ever")
  rangeTo?: string;   // ISO date YYYY-MM-DD; undefined = today ("Now")
}

export interface CommentFilter {
  text: string;
  mode: 'includes' | 'excludes';
}

export interface DJPreferences {
  setDuration: number | null; // minutes; null = unlimited (all matching tracks)
  venueType: VenueType;
  setPhase: SetPhase;
  genres: string[]; // empty = "Any" (no genre filter)
  bpmMin?: number;  // optional hard floor for candidate pool
  bpmMax?: number;  // optional hard ceiling for candidate pool
  tagFilters: TagFilters;
  dateFilter: DateFilter;
  commentFilter?: CommentFilter;
}

export interface PlayStats {
  playCount:      number;   // how many times this track appeared in any saved set
  lastPlayed:     string;   // ISO date of most recent set containing this track
  avgSetPosition: number;   // 0–1, average slot / (setLength - 1)
  setTypes:       string[]; // venueTypes from sets where this track appeared
}

export interface ScoringWeights {
  harmonicWeight:   number; // default 0.45
  bpmWeight:        number; // default 0.22
  transitionWeight: number; // default 0.08
  energyWeight:     number; // default 0.25
  discogsBonus?:    number; // 0–1; absent = off (Crates first mode)
}

export type DiscogsMode = 'library' | 'crates' | 'crates-first';

export type ChannelKind = 'vinyl' | 'digital';

export interface DJSystem {
  channels: ChannelKind[]; // 2–4 entries; index = channel number
}

export const DEFAULT_DJ_SYSTEM: DJSystem = { channels: ['digital', 'digital'] };

export function vinylDeckCount(sys: DJSystem): number {
  return sys.channels.filter(c => c === 'vinyl').length;
}

export interface DiscogsRelease {
  releaseId:        number;
  title:            string;
  artist:           string;
  year?:            number;
  formats:          string[];
  genres:           string[];
  styles:           string[];
  inLibrary:        boolean;
  matchConfidence?: 'exact' | 'fuzzy';
  manualMatchFile?: string;
  matchedFile?:     string;
  thumb?:           string;
  coverImage?:      string;  // higher-res image from Discogs (600px+)
  bpm?:             number;
  camelot?:         string;
  energy?:          number;
}

export interface VinylTrackEntry {
  id:       string;    // stable key for React (timestamp-based)
  position: string;    // "A1", "A2", "B1", "B2", …
  title?:   string;
  bpm?:     number;
  camelot?: string;
  genre?:   string;
  comment?: string;
  aiFields?: Array<'bpm' | 'camelot' | 'genre'>;  // fields filled by the AI pass (cleared by "Clear AI estimations"; hand-entered values are kept)
  detectedFields?: Array<'bpm' | 'camelot'>;       // fields measured from the record itself (live audio input analysis)
  keyConfidence?: number;                           // 0–1, for a detected key
}

export interface VinylReleaseData {
  genre?:  string;   // release-level genre override
  tracks:  VinylTrackEntry[];
}

export type VinylStore = Record<number, VinylReleaseData>;

/** Per-release Crates data entered by hand or filled by the AI pass (keyed by Discogs releaseId). */
export interface ManualData {
  bpm?:            number;
  camelot?:        string;
  comment?:        string;
  matchedFile?:    string;
  aiGenre?:        string;
  aiBpm?:          number;   // precise BPM when AI is confident
  aiBpmMin?:       number;   // range low when uncertain
  aiBpmMax?:       number;   // range high when uncertain
  aiPerTrack?:     boolean;  // per-track AI pass (BPM/key/genre per track) has run
  aiTags?:         string[];
}

export interface DiscogsCollectionEntry {
  id:             'discogs-collection';
  username:       string;
  syncedAt:       number;
  totalReleases:  number;
  releases:       DiscogsRelease[];
}

export interface CrateGap {
  setPosition:   number;              // 0–1, where in the set the gap appears
  targetEnergy:  number;              // desired energy at this position
  camelotNeeded: string[];            // compatible keys from the camelot wheel
  bpmRange:      { min: number; max: number };
  suggestedSearch: string;            // e.g. "techno 128–132 BPM 6A 6B energy 0.8+"
}

export interface SetPlan {
  curve:          CurvePoint[];
  bpmMin:         number;
  bpmMax:         number;
  bpmTarget:      number;
  scoringWeights: ScoringWeights;
  venueType?:     VenueType;
  genre?:         string;
  setDuration?:   number;
  reasoning:      string;
}


export interface HistoryEntry {
  id: string;
  name: string;
  timestamp: number;
  tracks: SetTrack[];
  prefs: DJPreferences;
  curve: CurvePoint[];
  rating?: 1 | 2 | 3 | 4 | 5;
  notes?: string;
}

export interface ImportTrack {
  spotifyId: string;
  title: string;
  artist: string;
  inLibrary: boolean;
  matchConfidence?: 'exact' | 'fuzzy' | 'partial'; // exact/fuzzy = green; partial = yellow (parenthetical strip needed)
  unavailable?: boolean;
  manualMatchFile?: string; // file path of manually-matched library song (skips auto-rematch)
}

export interface ImportEntry {
  id: string;
  name: string;
  timestamp: number;
  playlistId: string;
  tracks: ImportTrack[];
}

// ─── Playlists (Library sidebar) ──────────────────────────────────────────────

/** A playlist owned by DJFriend. Tracks reference `Song.file`, in play order. */
export interface Playlist {
  id: string;
  name: string;
  tracks: string[];
  folderId?: string;           // undefined = top level
  createdAt: number;           // ms epoch
  updatedAt: number;
  // Where the playlist came from, if it was imported or saved from elsewhere
  source?: { kind: 'apple-music' | 'spotify' | 'set'; ref: string };
  appleMusicId?: string;       // persistent ID of the linked Music.app playlist (set by export)
  smart?: SmartCriteria;       // set = smart playlist: tracks are computed from these rules, `tracks` is unused
}

// ─── Smart playlists ──────────────────────────────────────────────────────────

export type SmartField =
  | 'bpm' | 'energy' | 'year' | 'duration'           // numbers (energy 0–100, duration in minutes)
  | 'title' | 'artist' | 'genre' | 'comment' | 'vibe' | 'mood'   // text
  | 'key'                                             // Camelot key
  | 'vocal'                                           // vocal / mostly-vocal / instrumental
  | 'dateAdded'                                       // days ago
  | 'playlist'                                        // membership in another playlist
  | 'setCount' | 'lastPlayed';                        // from set history

export type SmartOp =
  | 'is' | 'isNot' | 'gt' | 'lt' | 'between'          // numbers (+ is/isNot for key, vocal, text)
  | 'contains' | 'notContains'                        // text
  | 'compatible'                                      // key: harmonically compatible with value
  | 'inLast' | 'notInLast'                            // dateAdded / lastPlayed: within N days
  | 'in' | 'notIn';                                   // playlist membership

/** One rule. Values are kept as strings (as typed in the editor) and parsed when evaluated. */
export interface SmartRule {
  id: string;
  field: SmartField;
  op: SmartOp;
  value: string;
  value2?: string;             // upper bound for 'between'
}

export type SmartLimitBy = 'random' | 'bpm' | 'energy' | 'dateAdded' | 'title' | 'mostPlayed' | 'leastPlayed';

export interface SmartCriteria {
  match: 'all' | 'any';
  rules: SmartRule[];
  limit?: { count: number; by: SmartLimitBy };
}

export interface PlaylistFolder {
  id: string;
  name: string;
  parentId?: string;           // undefined = top level
  collapsed?: boolean;
  appleMusicId?: string;       // persistent ID of the linked Music.app folder playlist (set by export)
}

/** Everything persisted in playlists.json. */
export interface PlaylistLibrary {
  schemaVersion: 1;
  playlists: Playlist[];
  folders: PlaylistFolder[];
  appleMusicRootId?: string;   // persistent ID of the "DJFriend" folder in Music.app
}

// ─── Apple Music export ───────────────────────────────────────────────────────

export type AppleMusicKeyField = 'grouping' | 'comment';

/** Sent to POST /api/apple-music/export. Everything the export script needs, in one job. */
export interface AppleMusicExportJob {
  rootFolderName: string;
  rootFolderId?: string;
  /** Folders to mirror, parents before children. */
  folders: { id: string; name: string; parentId?: string; appleMusicId?: string }[];
  playlists: { id: string; name: string; folderId?: string; appleMusicId?: string; files: string[] }[];
  /** Add local files that aren't in the Music library yet (otherwise they're skipped). */
  addMissing: boolean;
  /** Write DJFriend's BPM and Camelot key onto the Music tracks. */
  writeBack?: { keyField: AppleMusicKeyField; tracks: Record<string, { bpm?: number; camelot?: string }> };
}

export interface AppleMusicExportResult {
  rootFolderId: string;
  folders: Record<string, string>;                       // DJFriend folder id → Music persistent ID
  playlists: Record<string, { appleMusicId: string; added: number; skipped: string[] }>;
  addedToLibrary: number;
  tagged: number;
  errors: string[];
}

// ─── GigFinder ────────────────────────────────────────────────────────────────

export type GigLeadStatus = 'NEW' | 'RESEARCHED' | 'READY_TO_CONTACT' | 'CONTACTED' | 'FOLLOW_UP' | 'REPLIED' | 'BOOKED' | 'NOT_INTERESTED' | 'REJECTED'
export type GigLocationClass = 'LOCAL' | 'TRAVEL' | 'DESTINATION'
export type GigConfidenceLevel = 'VERIFIED' | 'INFERRED' | 'UNKNOWN'
export type GigOpportunityTier = 'HIGH_CONFIDENCE' | 'POTENTIAL' | 'WEAK' | 'REJECT'
export type GigEvidenceFreshness = 'VERY_FRESH' | 'FRESH' | 'MODERATE' | 'OLD' | 'HISTORICAL'

export interface GigEvidenceItem {
  sourceUrl: string
  sourceType: string
  discoveredAt: string
  publishedAt?: string
  summary: string
  freshness: GigEvidenceFreshness
}

export interface GigGenreClassification {
  genres: string[]
  confidence: number
  level: GigConfidenceLevel
  evidenceBullets: string[]
  why: string
}

export interface GigContact {
  name?: string
  role?: string
  email?: string
  phone?: string
  whatsapp?: string
  instagram?: string
  facebook?: string
  linkedin?: string
  website?: string
  source?: string
  confidence: number
  whyThisContact: string
  bestChannel: string
  bestChannelReason: string
  secondaryChannel?: string
  secondaryChannelReason?: string
}

export interface GigLeadScores {
  opportunity: number
  contactability: number
  potentialValue: number
  locationFit: number
  overall: number
}

export interface GigLead {
  id: string
  venueName: string
  city: string
  country: string
  distanceKm?: number
  travelMinutes?: number
  locationClass: GigLocationClass
  opportunityDescription: string
  opportunityTier: GigOpportunityTier
  genre: GigGenreClassification
  scores: GigLeadScores
  contact: GigContact
  whyItFits: string[]
  evidence: GigEvidenceItem[]
  status: GigLeadStatus
  discoveredAt: string
  contactedAt?: string
  lastFollowUp?: string
  nextFollowUp?: string
  notes?: string
}

export interface GigFinderProfile {
  djName: string
  baseLocation: string
  baseLat?: number
  baseLon?: number
  searchRadiusKm: number
  maxTravelMinutes: number | null
  preferredAreas: string[]
  primaryGenres: string[]
  preferredCharacteristics: string[]
  avoidGenres: string[]
  preferredVenueTypes: string[]
  seedInstagramHandles?: string[]
  minimumLeadScore: number
  scoringWeights: {
    opportunity: number
    contactability: number
    potentialValue: number
    locationFit: number
  }
  locationFitThresholds: { maxKm: number; score: number }[]
}

// ─── Device sync (Phase 9: mobile companion) ─────────────────────────────────

/** Contents of the pairing QR code. `key` is the shared secret — never sent to the relay. */
export interface PairingPayload {
  v: 1;
  syncId: string;          // 128-bit random, base64url — the only identifier the relay sees
  key: string;             // 256-bit random, base64url — XChaCha20-Poly1305 key
  relay: string;           // relay base URL, e.g. https://djfriend.onrender.com
}

/** Hybrid logical clock: wall time (ms), logical counter, and the writing device — totally ordered. */
export interface Hlc { t: number; c: number; d: string }

/** `release` = a Discogs collection entry (artist/title, desktop-owned) so the phone can name vinyl records. */
export type SyncRecordType = 'track' | 'playlist' | 'folder' | 'set' | 'vinylTrack' | 'gigLead' | 'release';

/** One synced record. `deleted` marks a tombstone (data omitted). */
export interface SyncRecord {
  type: SyncRecordType;
  id: string;
  hlc: Hlc;
  deleted?: boolean;
  data?: unknown;
}

/** What the relay stores: opaque ciphertext plus the nonce. */
export interface SyncEnvelope { n: string; c: string }

// ── Audio quality checker ─────────────────────────────────────────────────────

/** Measurements of one audio file, taken by the local quality checker (src/audioQuality.ts). */
export interface AudioQualityMetrics {
  codec?: string;              // e.g. "MPEG 1 Layer 3", "FLAC"
  lossless: boolean;
  bitrateKbps?: number;        // declared (average) bitrate
  sampleRate: number;          // Hz, as stored in the file
  bitsPerSample?: number;
  channels: number;
  durationSec: number;
  cutoffHz: number | null;     // highest frequency with real content; null = could not measure
  cutoffSharp: boolean;        // true = a brick-wall edge (encoder low-pass), false = natural roll-off
  peakDb: number;              // sample peak, dBFS
  loudDb: number;              // RMS of the louder half of the track, dBFS
  crestDb: number;             // peakDb − loudDb
  clippedRatio: number;        // fraction of samples inside flat-topped runs at full scale
  stereoCorrelation: number | null; // −1…1; null for mono audio
  dcOffset: number;            // mean sample value (absolute)
  dropouts: number;            // sudden gaps of digital silence inside the track
  damagedFrames: number;       // MP3 frames the decoder had to skip
}

export type AudioQualityScore = 1 | 2 | 3 | 4 | 5;

export interface AudioQualityIssue {
  severity: 'critical' | 'major' | 'minor' | 'info';
  text: string;
}

export interface AudioQualityReport {
  score: AudioQualityScore;    // 1 = don't play it … 5 = great for DJ use
  verdict: string;
  issues: AudioQualityIssue[];
  metrics: AudioQualityMetrics;
}

// ── Auto-tagger ───────────────────────────────────────────────────────────────

/** Tag fields the Auto-tagger can fill in. */
export type AutoTagField = 'artist' | 'title' | 'album' | 'label' | 'catalogNumber' | 'year' | 'genres' | 'isrc';

/** Tag values for one track, as found in one place. */
export interface AutoTagValues {
  artist?: string;
  title?: string;
  album?: string;
  label?: string;
  catalogNumber?: string;
  year?: number;
  genres?: string[];
  isrc?: string;
}

/** One match from an online database (or the file itself). */
export interface AutoTagCandidate extends AutoTagValues {
  source: 'file' | 'filename' | 'musicbrainz' | 'discogs';
  url?: string;              // link to the matching database entry
  sourceScore?: number;      // the database's own relevance score, 0–100, if it gives one
}

/** What the server found for one track. */
export interface AutoTagLookup {
  candidates: AutoTagCandidate[];
  errors: string[];          // per-source failures (e.g. "Discogs: not connected")
}

/** A proposed change to one field of one track. */
export interface AutoTagSuggestion {
  field: AutoTagField;
  current: string;           // display value
  suggested: string;         // display value
  value: string | number | string[];
  source: AutoTagCandidate['source'];
  confidence: number;        // 0–1
  selected: boolean;         // pre-ticked in the review table
}

// ── Duplicates finder ─────────────────────────────────────────────────────────

/** Facts about one audio file on disk, for choosing which duplicate to keep. */
export interface AudioFileInfo {
  path: string;            // as requested (library file key or absolute path)
  exists: boolean;
  sizeBytes?: number;
  modifiedMs?: number;     // file modification time
  codec?: string;          // e.g. "MPEG 1 Layer 3", "FLAC", "AAC"
  container?: string;      // e.g. "MPEG", "FLAC", "M4A/mp42"
  lossless?: boolean;
  bitrateKbps?: number;
  sampleRate?: number;
  bitsPerSample?: number;
  channels?: number;
  durationSec?: number;
}
