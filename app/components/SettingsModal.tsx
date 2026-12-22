import { useState, useEffect, useRef } from 'react'
import PhonePairing, { type PhonePairingProps } from "./PhonePairing";
import { apiFetch } from '../services/apiFetch'
import { redirectToSpotifyLogin, getStoredToken, clearStoredToken } from '../services/spotifyExport'
import { saveApiKey, clearApiKey, hasApiKey } from '../services/openAiAuth'
import type { OpenAiSession } from '../services/openAiAuth'
import { SpotifyIcon, RekordboxIcon } from './Icons'
import { DISCOGS_NOTICE, DISCOGS_URL } from '../lib/discogsCollection'

type PathStatus = 'idle' | 'checking' | 'ok' | 'missing'

interface FolderInputProps {
  label: string
  labelIcon?: React.ReactNode
  value: string
  status: PathStatus
  placeholder: string
  hint?: string
  onChange: (v: string) => void
  onBlur: () => void
  onBrowse: () => Promise<void>
}

function FolderInput({ label, labelIcon, value, status, placeholder, hint, onChange, onBlur, onBrowse }: FolderInputProps) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <label className="text-xs text-ink-3 flex items-center gap-1.5">
          {labelIcon}
          {label}
        </label>
        {status === 'checking' && <span className="text-[10px] text-ink-3">Checking…</span>}
        {status === 'ok' && <span className="text-[10px] text-good">✓ Found</span>}
        {status === 'missing' && <span className="text-[10px] text-bad">Folder not found</span>}
      </div>
      <div className="flex gap-2">
        <input
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          className={`flex-1 rounded-md border bg-raised px-3 py-2 text-sm text-ink placeholder-ink-5 focus:outline-none transition-colors ${
            status === 'ok' ? 'border-good' :
            status === 'missing' ? 'border-bad' :
            'border-line-2 focus:border-signal'
          }`}
        />
        <button
          type="button"
          onClick={() => void onBrowse()}
          className="px-3 py-2 text-xs rounded-md border border-line-2 text-ink-2 hover:text-ink hover:border-signal bg-raised transition-colors cursor-pointer whitespace-nowrap"
          aria-label={`Browse for ${label}`}
        >
          Browse…
        </button>
      </div>
      {hint && <p className="mt-1 text-[10px] text-ink-3">{hint}</p>}
    </div>
  )
}

export interface OpenAiFeatures {
  enhancedAnalysis: boolean
  vinylAnalysis: boolean
}

interface Props {
  open: boolean
  onClose: () => void
  /** called after settings are saved successfully; folderChanged = true when musicFolder was different */
  onSaved: (folderChanged: boolean) => void
  /** called after the database is cleared */
  onDatabaseCleared?: () => void
  /** if set, scroll to this section id after opening */
  scrollToSection?: string
  /** trigger a Discogs collection sync (credentials are stored server-side) */
  onSyncDiscogs?: () => void
  /** current Discogs collection (for staleness badge) */
  discogsCollection?: { syncedAt: number; totalReleases: number } | null
  /** current Discogs sync status */
  discogsSyncPhase?: 'idle' | 'syncing' | 'done' | 'error'
  discogsSyncMessage?: string
  /** current ChatGPT session (null = not signed in) */
  openAiSession?: OpenAiSession | null
  /** current feature toggles for OpenAI features */
  openAiFeatures?: OpenAiFeatures
  /** called when features change or user signs out */
  onOpenAiFeaturesChange?: (features: OpenAiFeatures | null) => void
  /** phone pairing / encrypted sync (Phase 9) */
  phoneSync?: PhonePairingProps
}


const isElectron = navigator.userAgent.toLowerCase().includes('electron')

export default function SettingsModal({ open, onClose, onSaved, onDatabaseCleared, scrollToSection, onSyncDiscogs, discogsCollection, discogsSyncPhase, discogsSyncMessage, openAiSession, openAiFeatures, onOpenAiFeaturesChange, phoneSync }: Props) {
  // Desktop-only state
  const [musicFolder, setMusicFolder] = useState('')
  const loadedMusicFolder = useRef('')
  const [musicFolderStatus, setMusicFolderStatus] = useState<PathStatus>('idle')
  const [rekordboxFolder, setRekordboxFolder] = useState('')
  const [rekordboxFolderStatus, setRekordboxFolderStatus] = useState<PathStatus>('idle')
  const [saving, setSaving] = useState(false)

  const [analysisMode, setAnalysisMode] = useState<'performance' | 'normal' | 'power-saving'>('normal')
  const [shareTelemetry, setShareTelemetry] = useState(false)
  const [showTips, setShowTips] = useState(true)
  const [hasSpotifySecret, setHasSpotifySecret] = useState(false)
  const [savingSpotify, setSavingSpotify] = useState(false)
  const [spotifyConnected, setSpotifyConnected] = useState(false)
  const [openAiKeyInput, setOpenAiKeyInput] = useState('')
  const [savingOpenAiKey, setSavingOpenAiKey] = useState(false)
  const [openAiKeySaved, setOpenAiKeySaved] = useState(false)
  const [openAiKeyError, setOpenAiKeyError] = useState('')
  const [clearing, setClearing] = useState(false)
  const [clearConfirm, setClearConfirm] = useState(false)
  const [error, setError] = useState('')

  const [hasDiscogsOAuth, setHasDiscogsOAuth] = useState(false)
  const [hasDiscogsConsumerKey, setHasDiscogsConsumerKey] = useState(false)
  const [discogsConnectedAs, setDiscogsConnectedAs] = useState('')


  const [mlStats, setMlStats] = useState<{ vectorCount: number; negativeCount: number; trainedSamples: number; modelVersion: number } | null>(null)

  async function checkPath(folderPath: string, setStatus: (s: PathStatus) => void) {
    if (!folderPath.trim()) { setStatus('idle'); return }
    setStatus('checking')
    try {
      const r = await apiFetch('/api/check-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: folderPath.trim() }),
      })
      const { exists } = await r.json() as { exists: boolean }
      setStatus(exists ? 'ok' : 'missing')
    } catch {
      setStatus('idle')
    }
  }

  useEffect(() => {
    if (!open) return
    apiFetch('/api/settings')
      .then(r => r.json())
      .then((d: { musicFolder: string; rekordboxFolder: string; hasSecret: boolean; analysisMode?: string; energyCheckThreshold?: number; shareTelemetry?: boolean; tipConfig?: { help: boolean; info: boolean; ai: boolean }; hasDiscogsOAuth?: boolean; discogsUsername?: string; hasDiscogsConsumerKey?: boolean; hasRapidApiKey?: boolean; openAiClientId?: string }) => {
        setMusicFolder(d.musicFolder ?? '')
        loadedMusicFolder.current = d.musicFolder ?? ''
        setRekordboxFolder(d.rekordboxFolder ?? '')
        setMusicFolderStatus('idle')
        setRekordboxFolderStatus('idle')
        if (d.analysisMode === 'performance' || d.analysisMode === 'power-saving') setAnalysisMode(d.analysisMode)
        else setAnalysisMode('normal')
        setShareTelemetry(d.shareTelemetry === true)
        if (d.tipConfig) setShowTips(d.tipConfig.help !== false || d.tipConfig.info !== false || d.tipConfig.ai !== false)
        setHasSpotifySecret(d.hasSecret ?? false)
        setSpotifyConnected(!!getStoredToken())
        setHasDiscogsOAuth(d.hasDiscogsOAuth ?? false)
        setHasDiscogsConsumerKey(d.hasDiscogsConsumerKey ?? false)
        setDiscogsConnectedAs(d.discogsUsername ?? '')
        void d; // openAiClientId no longer used (key stored in localStorage)
      })
      .catch(() => {})
    fetch('https://djfriend.onrender.com/api/telemetry/stats')
      .then(r => r.ok ? r.json() : null)
      .then((s: { vectorCount: number; negativeCount: number; trainedSamples: number; modelVersion: number } | null) => { if (s) setMlStats(s) })
      .catch(() => {})
  }, [open])

  useEffect(() => {
    if (!open || !scrollToSection) return
    const el = document.getElementById(scrollToSection)
    if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120)
  }, [open, scrollToSection])

  async function save() {
    setSaving(true)
    setError('')
    try {
      const r = await apiFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ musicFolder: musicFolder.trim(), rekordboxFolder: rekordboxFolder.trim(), analysisMode, energyCheckThreshold: 0.12, shareTelemetry, tipConfig: { help: showTips, info: showTips, ai: showTips } }),
      })
      if (!r.ok) throw new Error('Save failed')
      const folderChanged = musicFolder.trim() !== loadedMusicFolder.current
      onSaved(folderChanged)
      onClose()
    } catch {
      setError('Failed to save settings.')
    } finally {
      setSaving(false)
    }
  }

  function disconnectSpotify() {
    clearStoredToken()
    setSpotifyConnected(false)
  }

  async function saveSpotify() {
    setSavingSpotify(true)
    try {
      await redirectToSpotifyLogin()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to connect to Spotify.')
      setSavingSpotify(false)
    }
    // Page will redirect — no finally cleanup needed
  }

  function triggerSync() {
    if (onSyncDiscogs) onSyncDiscogs()
  }

  async function handleSaveOpenAiKey(key = openAiKeyInput) {
    const trimmed = key.trim()
    if (!trimmed) return
    setSavingOpenAiKey(true)
    setOpenAiKeyError('')
    try {
      await saveApiKey('openAiKey', trimmed)
      setOpenAiKeySaved(true)
      setOpenAiKeyInput('')
      onOpenAiFeaturesChange?.({ ...(openAiFeatures ?? { enhancedAnalysis: false, vinylAnalysis: false }) })
    } catch (e) {
      setOpenAiKeyError(e instanceof Error ? e.message : 'Could not verify key.')
    } finally {
      setSavingOpenAiKey(false)
    }
  }

  const [gsbKeyInput, setGsbKeyInput] = useState('')
  const [gsbSaving, setGsbSaving] = useState(false)
  const [gsbError, setGsbError] = useState('')
  // Read from the key-status cache on every render; bump after a save/remove to re-render
  const [, bumpKeys] = useState(0)
  const hasGsbKey = hasApiKey('getSongBpmKey')
  async function handleSaveGsbKey() {
    const trimmed = gsbKeyInput.trim()
    if (!trimmed) return
    setGsbSaving(true)
    setGsbError('')
    try {
      await saveApiKey('getSongBpmKey', trimmed)
      bumpKeys(n => n + 1)
      setGsbKeyInput('')
    } catch (e) {
      setGsbError(e instanceof Error ? e.message : 'Could not save the key.')
    } finally {
      setGsbSaving(false)
    }
  }

  function handleOpenAiKeyPaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData('text').trim()
    if (pasted.startsWith('sk-')) {
      e.preventDefault()
      setOpenAiKeyInput(pasted)
      setOpenAiKeyError('')
      setOpenAiKeySaved(false)
      void handleSaveOpenAiKey(pasted)
    }
  }


  async function clearDatabase() {
    setClearing(true)
    setError('')
    try {
      const r = await apiFetch('/api/clear-database', { method: 'POST' })
      if (!r.ok) throw new Error('Clear failed')
      setClearConfirm(false)
      onDatabaseCleared?.()
      onSaved(true)
      onClose()
    } catch {
      setError('Failed to clear database.')
    } finally {
      setClearing(false)
    }
  }

  const discogsDaysSince = discogsCollection
    ? Math.floor((+new Date() - discogsCollection.syncedAt) / 86400000)
    : null

  const sections = [
    ...(isElectron ? [{ id: 'settings-folders', label: 'Folders' }] : []),
    { id: 'settings-spotify', label: 'Spotify' },
    { id: 'settings-performance', label: 'Performance' },
    { id: 'settings-display', label: 'Display' },
    { id: 'settings-privacy', label: 'AI & privacy' },
    { id: 'settings-discogs', label: 'Discogs' },
    { id: 'settings-ai', label: 'AI & vinyl data' },
    ...(phoneSync ? [{ id: 'settings-phone', label: 'Phone' }] : []),
    { id: 'settings-danger', label: 'Reset' },
  ]
  const scrollRef = useRef<HTMLDivElement>(null)
  const [activeSection, setActiveSection] = useState(sections[0].id)
  // Scroll-spy: the last section whose top has passed the sticky header
  const onContentScroll = () => {
    const root = scrollRef.current
    if (!root) return
    const top = root.getBoundingClientRect().top + 64
    let current = sections[0].id
    for (const sec of sections) {
      const el = document.getElementById(sec.id)
      if (el && el.getBoundingClientRect().top <= top) current = sec.id
    }
    if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) current = sections[sections.length - 1].id
    setActiveSection(current)
  }
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="w-full max-w-3xl h-[min(760px,90vh)] rounded-xl border border-line-2 bg-panel shadow-[0_24px_64px_rgba(0,0,0,0.55)] flex overflow-hidden">
        <nav aria-label="Settings sections" className="hidden sm:flex w-48 flex-shrink-0 flex-col gap-0.5 border-r border-line bg-deck p-3 pt-5">
          <h2 id="settings-title" className="px-2 mb-3 text-base font-semibold text-ink">Settings</h2>
          {sections.map(sec => (
            <button
              key={sec.id}
              type="button"
              onClick={() => document.getElementById(sec.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
              aria-current={activeSection === sec.id ? 'true' : undefined}
              className={`text-left px-2 py-1.5 rounded-md text-[13px] transition-colors cursor-pointer ${activeSection === sec.id ? 'bg-raised text-ink' : 'text-ink-4 hover:text-ink-2 hover:bg-raised/60'}`}
            >
              {sec.label}
            </button>
          ))}
        </nav>
        <div className="flex-1 min-w-0 flex flex-col">
        <div ref={scrollRef} onScroll={onContentScroll} className="flex-1 overflow-y-auto px-6 pb-6">
        <div className="sticky top-0 z-10 -mx-6 px-6 pt-5 pb-3 bg-panel flex items-center justify-between">
          <h2 className="text-base font-semibold text-ink sm:invisible" aria-hidden="true">Settings</h2>
          <button onClick={onClose} className="text-ink-3 hover:text-ink-2 transition-colors" aria-label="Close settings">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {/* ── Desktop-only: Folders ─────────────────────────────────── */}
        {isElectron && (
          <div id="settings-folders" className="scroll-mt-14 space-y-4 mb-5">
            <h3 className="text-[13px] font-semibold text-ink-3">Folders</h3>

            {!musicFolder && (
              <div className="rounded-lg border border-signal/27 bg-signal/10 px-4 py-3">
                <p className="text-xs text-signal-soft leading-relaxed">
                  Set your <strong className="text-signal-soft">music library folder</strong> to get started.
                </p>
              </div>
            )}

            <FolderInput
              label="Music library folder"
              value={musicFolder}
              status={musicFolderStatus}
              placeholder="/path/to/music"
              onChange={v => { setMusicFolder(v); setMusicFolderStatus('idle') }}
              onBlur={() => void checkPath(musicFolder, setMusicFolderStatus)}
              onBrowse={async () => {
                const picked = await window.electronAPI?.selectFolder()
                if (picked) { setMusicFolder(picked); void checkPath(picked, setMusicFolderStatus) }
              }}
            />

            <FolderInput
              label="Rekordbox XML folder"
              labelIcon={<RekordboxIcon size={12} className="opacity-60" />}
              value={rekordboxFolder}
              status={rekordboxFolderStatus}
              placeholder="/path/to/rekordbox/exports"
              hint="When set, Rekordbox XML exports save directly to this folder."
              onChange={v => { setRekordboxFolder(v); setRekordboxFolderStatus('idle') }}
              onBlur={() => void checkPath(rekordboxFolder, setRekordboxFolderStatus)}
              onBrowse={async () => {
                const picked = await window.electronAPI?.selectFolder()
                if (picked) { setRekordboxFolder(picked); void checkPath(picked, setRekordboxFolderStatus) }
              }}
            />
          </div>
        )}

        {/* ── Spotify (both platforms) ──────────────────────────────── */}
        <div id="settings-spotify" className="scroll-mt-14 mt-5 pt-5 border-t border-line space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-ink-3 flex items-center gap-1.5">
              <SpotifyIcon size={13} className="text-spotify" />
              Spotify
            </h3>
            {spotifyConnected && (
              <span className="text-[10px] text-good">✓ connected</span>
            )}
          </div>
          {spotifyConnected ? (
            <p className="text-xs text-ink-3 leading-relaxed">
              Spotify is connected. Import playlists and export sets directly from the app.
            </p>
          ) : hasSpotifySecret ? (
            <p className="text-xs text-ink-3 leading-relaxed">
              Connect your Spotify account to import playlists and export sets.
            </p>
          ) : (
            <p className="text-xs text-ink-3 leading-relaxed">
              To enable Spotify integration, reach out at{' '}
              <a href="mailto:obo_odedr@hotmail.com" className="text-spotify hover:underline">
                obo_odedr@hotmail.com
              </a>
              {' '}to request access.
            </p>
          )}
          {spotifyConnected ? (
            <button
              onClick={disconnectSpotify}
              aria-label="Disconnect Spotify"
              className="px-4 py-2 text-sm font-medium rounded-md border border-bad/40 text-bad-soft hover:bg-bad/10 transition-colors cursor-pointer"
            >
              Disconnect
            </button>
          ) : (
            <button
              onClick={saveSpotify}
              disabled={savingSpotify}
              className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-md bg-spotify text-ink hover:bg-good-strong disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <SpotifyIcon size={14} />
              {savingSpotify ? 'Connecting…' : 'Connect Spotify'}
            </button>
          )}
        </div>

        {/* ── Performance ───────────────────────────────────────────── */}
        <div id="settings-performance" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
          <h3 className="text-[13px] font-semibold text-ink-3 mb-3">Performance</h3>

          <div>
            <p className="text-xs text-ink-3 mb-2">Analysis speed</p>
            <div className="space-y-2">
              {(['performance', 'normal', 'power-saving'] as const).map(value => (
                <label key={value} className="flex items-center gap-3 cursor-pointer select-none">
                  <input
                    type="radio"
                    name="analysisMode"
                    value={value}
                    checked={analysisMode === value}
                    onChange={() => setAnalysisMode(value)}
                    className="w-4 h-4 cursor-pointer accent-signal"
                    aria-label={value}
                  />
                  <span className="text-sm text-ink capitalize">{value === 'power-saving' ? 'Power saving' : value.charAt(0).toUpperCase() + value.slice(1)}</span>
                </label>
              ))}
            </div>
          </div>
        </div>

        {/* ── Display ──────────────────────────────────────────────── */}
        <div id="settings-display" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
          <h3 className="text-[13px] font-semibold text-ink-3 mb-3">Display</h3>
          <label className="flex items-center gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showTips}
              onChange={e => {
                setShowTips(e.target.checked)
                const tc = { help: e.target.checked, info: e.target.checked, ai: e.target.checked }
                apiFetch('/api/settings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ tipConfig: tc }),
                }).catch(() => {})
              }}
              className="w-4 h-4 cursor-pointer accent-signal flex-shrink-0"
              aria-label="Show tips"
            />
            <span className="flex flex-col">
              <span className="text-sm text-ink">Show tips</span>
              <span className="text-[11px] text-ink-3">Hover tooltips on tracks and controls</span>
            </span>
          </label>
        </div>

        {/* ── AI & Privacy ─────────────────────────────────────────── */}
        <div id="settings-privacy" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
          <h3 className="text-[13px] font-semibold text-ink-3 mb-3">AI & Privacy</h3>
          <label className="flex items-start gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={shareTelemetry}
              onChange={e => {
                setShareTelemetry(e.target.checked)
                // auto-save immediately (works on both platforms)
                apiFetch('/api/settings', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ shareTelemetry: e.target.checked }),
                }).catch(() => {})
              }}
              className="mt-0.5 w-4 h-4 cursor-pointer accent-signal"
              aria-label="Share anonymous transition data to improve the community AI model"
            />
            <div className="flex flex-col gap-0.5">
              <span className="text-sm text-ink">Help improve the AI for everyone</span>
              <span className="text-[11px] text-ink-3">
                Anonymously shares transition patterns (BPM, key, energy — no track names or metadata) after each set. Helps train a community model that benefits all DJFriend users.
              </span>
            </div>
          </label>
          {mlStats && (
            <div className="mt-3 rounded-lg bg-raised border border-line px-3 py-2.5 flex items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-ink-3">Community model</span>
                <span className="text-[10px] text-ink-3">v{mlStats.modelVersion} · {mlStats.trainedSamples.toLocaleString()} transitions learned</span>
              </div>
              <div className="flex gap-3 text-right">
                <div className="flex flex-col items-end">
                  <span className="text-xs font-semibold text-signal-soft tabular-nums">{mlStats.vectorCount.toLocaleString()}</span>
                  <span className="text-[10px] text-ink-3">positive</span>
                </div>
                <div className="flex flex-col items-end">
                  <span className="text-xs font-semibold text-bad-soft tabular-nums">{mlStats.negativeCount.toLocaleString()}</span>
                  <span className="text-[10px] text-ink-3">rejected</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ── Discogs ──────────────────────────────────────────────── */}
        <div id="settings-discogs" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-[13px] font-semibold text-ink-3">Discogs</h3>
            {hasDiscogsOAuth && discogsConnectedAs && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-good/13 text-good">Connected as {discogsConnectedAs}</span>
            )}
          </div>

          <div className="space-y-3">
            {!hasDiscogsConsumerKey && (
              <p className="text-[11px] text-bad">Discogs app credentials not configured. Contact the app developer.</p>
            )}

            {discogsCollection && discogsDaysSince !== null && (
              <p className={`text-[11px] ${discogsDaysSince >= 30 ? 'text-warn' : 'text-ink-3'}`}>
                {discogsCollection.totalReleases} releases · synced {discogsDaysSince === 0 ? 'today' : `${discogsDaysSince}d ago`}
                {discogsDaysSince >= 30 && ' · collection may be out of date'}
              </p>
            )}

            {discogsSyncPhase === 'syncing' && (
              <p className="text-[11px] text-signal">Syncing collection…</p>
            )}
            {discogsSyncPhase === 'done' && (
              <p className="text-[11px] text-good">Collection synced.</p>
            )}
            {discogsSyncPhase === 'error' && discogsSyncMessage && (
              <p className="text-[11px] text-bad">{discogsSyncMessage}</p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => { window.location.href = '/api/discogs/connect' }}
                disabled={!hasDiscogsConsumerKey}
                className="px-3 py-2 text-xs font-medium rounded-md border border-line-2 text-ink-2 hover:text-ink hover:border-signal hover:bg-raised disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {hasDiscogsOAuth ? 'Reconnect Discogs ↗' : 'Connect Discogs ↗'}
              </button>
              {hasDiscogsOAuth && (
                <button
                  type="button"
                  onClick={triggerSync}
                  disabled={discogsSyncPhase === 'syncing'}
                  className="px-3 py-2 text-xs font-medium rounded-md border border-line-2 text-ink-2 hover:text-on-signal hover:bg-signal hover:border-signal disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  {discogsSyncPhase === 'syncing' ? 'Syncing…' : '↺ Sync Collection'}
                </button>
              )}
            </div>
            <p className="text-[10px] leading-snug text-ink-4">
              Data from <a href={DISCOGS_URL} target="_blank" rel="noreferrer" className="underline hover:text-ink-2">Discogs</a>. {DISCOGS_NOTICE}
            </p>
          </div>
        </div>

{/* ── AI & vinyl data: GetSongBPM + OpenAI ─────────────────── */}
        <div id="settings-ai" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
          <h3 className="text-[13px] font-semibold text-ink-3 mb-1">AI &amp; vinyl data</h3>
          <p className="text-[11px] text-ink-4 leading-relaxed mb-4">
            Vinyl has no audio file to analyse. DJFriend fills its BPM and key in this order: a matching file in your library,
            then the GetSongBPM database, then an OpenAI estimate (marked "AI est."). Playing the record with Detect replaces any of them with a measurement.
            Keys are stored {isElectron ? "encrypted in your system keychain" : "on this server"} and are only sent to their own service.
          </p>

          {/* GetSongBPM */}
          <div className="mb-5">
            <p className="text-[12px] font-semibold text-ink-2 mb-1.5">GetSongBPM <span className="font-normal text-ink-4">— free BPM &amp; key database</span></p>
            {hasGsbKey ? (
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-sm text-ink"><span className="w-2 h-2 rounded-full bg-good" />Key connected</span>
                <button type="button" onClick={() => { void clearApiKey('getSongBpmKey').then(() => bumpKeys(n => n + 1)) }} className="text-xs text-ink-3 hover:text-bad transition-colors cursor-pointer">Remove key</button>
              </div>
            ) : (
              <>
                <p className="text-[11px] text-ink-4 mb-2">
                  Get a free key at <a href="https://getsongbpm.com/api" target="_blank" rel="noreferrer" className="text-signal-soft hover:underline">getsongbpm.com/api</a>.
                  For "Backlink URL" use <span className="font-mono text-ink-3">https://ai-projects-oo.github.io/djfriend/</span>.
                </p>
                <div className="flex gap-2">
                  <input type="password" value={gsbKeyInput} onChange={e => { setGsbKeyInput(e.target.value); setGsbError('') }}
                    placeholder="Paste your GetSongBPM key" autoComplete="off" aria-label="GetSongBPM API key"
                    className={`flex-1 px-3 py-1.5 text-xs rounded-md border bg-raised text-ink placeholder:text-ink-4 focus:outline-none font-mono transition-colors ${gsbError ? 'border-bad' : 'border-line-2 focus:border-signal'}`} />
                  <button type="button" onClick={() => void handleSaveGsbKey()} disabled={gsbSaving || !gsbKeyInput.trim()}
                    className="px-4 py-1.5 text-xs rounded-md bg-signal text-on-signal hover:bg-signal-strong disabled:cursor-not-allowed transition-colors cursor-pointer font-medium whitespace-nowrap">
                    {gsbSaving ? 'Checking…' : 'Connect'}
                  </button>
                </div>
                {gsbError && <p className="mt-1.5 text-[11px] text-bad">{gsbError}</p>}
              </>
            )}
          </div>

          <p className="text-[12px] font-semibold text-ink-2 mb-1.5">OpenAI <span className="font-normal text-ink-4">— genres and estimates when nothing else knows the track</span></p>

          {!openAiSession ? (
            <div className="flex flex-col gap-4">
              {/* How to get a key */}
              <div className="rounded-lg bg-raised border border-line p-3 flex flex-col gap-2">
                <p className="text-[11px] font-semibold text-ink-2">How to get an API key</p>
                <ol className="text-[11px] text-ink-3 leading-relaxed list-decimal list-inside flex flex-col gap-1">
                  <li>Go to <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer" className="text-signal-soft hover:underline cursor-pointer">platform.openai.com/api-keys</a></li>
                  <li>Sign in or create a free account</li>
                  <li>Click <span className="text-ink">Create new secret key</span></li>
                  <li>Copy the key (starts with <span className="font-mono text-ink">sk-</span>) and paste it below</li>
                </ol>
                <p className="text-[10px] text-ink-4 leading-relaxed">
                  OpenAI charges per request; typical use costs a few cents per month. What is sent: artist, title, label and tracklist — never your audio.
                </p>
              </div>

              {/* Key input */}
              <div>
                <label className="text-[11px] text-ink-3 block mb-1.5">OpenAI API Key</label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={openAiKeyInput}
                    onChange={e => { setOpenAiKeyInput(e.target.value); setOpenAiKeySaved(false); setOpenAiKeyError(''); }}
                    onPaste={handleOpenAiKeyPaste}
                    placeholder="Paste your sk-… key to connect instantly"
                    autoComplete="off"
                    className={`flex-1 px-3 py-1.5 text-xs rounded-md border bg-raised text-ink placeholder:text-ink-4 focus:outline-none font-mono transition-colors ${openAiKeyError ? 'border-bad focus:border-bad' : 'border-line-2 focus:border-signal'}`}
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveOpenAiKey()}
                    disabled={savingOpenAiKey || !openAiKeyInput.trim()}
                    className="px-4 py-1.5 text-xs rounded-md bg-signal text-on-signal hover:bg-signal-strong disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer font-medium whitespace-nowrap"
                  >
                    {savingOpenAiKey ? 'Verifying…' : openAiKeySaved ? '✓ Connected' : 'Connect'}
                  </button>
                </div>
                {openAiKeyError && (
                  <p className="mt-1.5 text-[11px] text-bad">{openAiKeyError}</p>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-good" />
                  <span className="text-sm text-ink font-medium">API key connected</span>
                </div>
                <button
                  type="button"
                  onClick={() => { void clearApiKey('openAiKey').then(() => onOpenAiFeaturesChange?.(null)); }}
                  className="text-xs text-ink-3 hover:text-bad transition-colors cursor-pointer"
                >
                  Remove key
                </button>
              </div>
              <div className="flex flex-col gap-2">
                <p className="text-[11px] font-semibold text-ink-3 mb-1">Enable features</p>
                {([
                  { key: 'enhancedAnalysis' as const, label: 'Set tools', desc: 'Track finder ("dark and driving for 2am"), set description, AI genres' },
                  { key: 'vinylAnalysis' as const, label: 'Vinyl estimates', desc: 'Genre, and BPM/key when GetSongBPM has no match' },
                ] as const).map(({ key, label, desc }) => {
                  const enabled = openAiFeatures?.[key] ?? false;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => onOpenAiFeaturesChange?.({ ...(openAiFeatures ?? { enhancedAnalysis: false, vinylAnalysis: false }), [key]: !enabled })}
                      className="flex items-start gap-3 p-3 rounded-lg border transition-colors cursor-pointer text-left"
                      style={{ borderColor: enabled ? 'var(--color-signal)' : 'var(--color-line)', backgroundColor: enabled ? 'color-mix(in srgb, var(--color-signal) 10%, transparent)' : 'transparent' }}
                    >
                      <div className="mt-0.5 w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 transition-colors"
                        style={{ borderColor: enabled ? 'var(--color-signal)' : 'var(--color-line-2)', backgroundColor: enabled ? 'var(--color-signal)' : 'transparent' }}>
                        {enabled && <svg width="10" height="8" viewBox="0 0 10 8" fill="none"><path d="M1 4l3 3 5-6" stroke="var(--color-on-signal)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>}
                      </div>
                      <div>
                        <div className="text-sm font-medium text-ink">{label}</div>
                        <div className="text-[11px] text-ink-3 mt-0.5">{desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

{/* ── Phone (Phase 9 sync) ─────────────────────────────────── */}
        {phoneSync && (
          <div id="settings-phone" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
            <PhonePairing {...phoneSync} />
          </div>
        )}

{/* ── Danger Zone (both platforms) ─────────────────────────── */}
        <div id="settings-danger" className="scroll-mt-14 mt-5 pt-5 border-t border-line">
          <h3 className="text-[13px] font-semibold text-ink-3 mb-3">Reset</h3>
          {!clearConfirm ? (
            <button
              onClick={() => setClearConfirm(true)}
              className="px-3 py-2 text-sm rounded-md border border-bad/25 text-bad-soft hover:bg-bad/8 transition-colors cursor-pointer"
            >
              Clear database
            </button>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-xs text-bad-soft">Delete all analyzed tracks?</span>
              <button
                onClick={clearDatabase}
                disabled={clearing}
                className="px-3 py-1.5 text-xs font-medium rounded-md bg-bad-deep text-ink hover:bg-bad-deep disabled:opacity-50 transition-colors cursor-pointer"
              >
                {clearing ? 'Clearing…' : 'Yes, clear'}
              </button>
              <button
                onClick={() => setClearConfirm(false)}
                className="text-xs text-ink-3 hover:text-ink-2 transition-colors cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {error && <p className="mt-3 text-xs text-bad-soft">{error.split(/(obo_odedr@hotmail\.com)/).map((part, i) =>
          part === 'obo_odedr@hotmail.com' ? <a key={i} href="mailto:obo_odedr@hotmail.com" className="text-signal-soft hover:underline">{part}</a> : part
        )}</p>}

        </div>
        {/* Save button — desktop only (folders) */}
        {isElectron && (
          <div className="flex justify-end gap-2 px-6 py-3 border-t border-line bg-panel">
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-ink-3 hover:text-ink-2 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              onClick={save}
              disabled={saving}
              className="px-4 py-2 text-sm font-medium rounded-md bg-signal text-on-signal hover:bg-signal-strong disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        )}
        {!isElectron && (
          <div className="flex justify-end px-6 py-3 border-t border-line bg-panel">
            <button
              onClick={onClose}
              className="px-4 py-2 text-sm text-ink-3 hover:text-ink-2 transition-colors cursor-pointer"
            >
              Close
            </button>
          </div>
        )}
        </div>
      </div>
    </div>
  )
}
