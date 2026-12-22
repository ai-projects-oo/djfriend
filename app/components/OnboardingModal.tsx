
interface Props {
  isElectron: boolean;
  isMacOS: boolean;
  hasSpotifyCredentials: boolean;
  onScanAppleMusic: () => void;
  onImportM3U: () => void;
  onImportRekordbox: () => void;
  onUploadFolder: () => void;
  onOpenSettings: () => void;
  onDismiss: () => void;
}

interface ImportOption {
  id: string;
  icon: React.ReactNode;
  title: string;
  description: string;
  action: () => void;
  primary?: boolean;
}

export default function OnboardingModal({
  isElectron,
  isMacOS,
  hasSpotifyCredentials,
  onScanAppleMusic,
  onImportM3U,
  onImportRekordbox,
  onUploadFolder,
  onOpenSettings,
  onDismiss,
}: Props) {
  const electronOptions: ImportOption[] = [
    ...(isMacOS ? [{
      id: "apple",
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
          <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.8-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z"/>
        </svg>
      ),
      title: "Scan Apple Music",
      description: "Analyze your playlists directly from the Apple Music app",
      action: onScanAppleMusic,
      primary: true,
    }] : []),
    {
      id: "rekordbox",
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>
          <line x1="12" y1="3" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="21"/>
        </svg>
      ),
      title: "Import Rekordbox XML",
      description: "Load your collection and playlists from Rekordbox",
      action: onImportRekordbox,
      primary: !isMacOS,
    },
    {
      id: "m3u",
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
          <line x1="8" y1="13" x2="16" y2="13"/>
          <line x1="8" y1="17" x2="13" y2="17"/>
        </svg>
      ),
      title: "Import M3U / TXT playlist",
      description: "Load a playlist file exported from any DJ software",
      action: onImportM3U,
    },
  ];

  const webOptions: ImportOption[] = [
    {
      id: "upload",
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M3 15v4c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2v-4M17 8l-5-5-5 5M12 3v12"/>
        </svg>
      ),
      title: "Upload a folder",
      description: "Drop a folder of MP3/FLAC files — analyzed in your browser",
      action: onUploadFolder,
      primary: true,
    },
    {
      id: "rekordbox",
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>
          <line x1="12" y1="3" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="21"/>
        </svg>
      ),
      title: "Import Rekordbox XML",
      description: "Load your collection and playlists from Rekordbox",
      action: onImportRekordbox,
    },
    {
      id: "m3u",
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
          <line x1="8" y1="13" x2="16" y2="13"/>
          <line x1="8" y1="17" x2="13" y2="17"/>
        </svg>
      ),
      title: "Import M3U / TXT playlist",
      description: "Load a playlist file exported from any DJ software",
      action: onImportM3U,
    },
  ];

  const options = isElectron ? electronOptions : webOptions;

  return (
    <div className="fixed inset-0 z-50 bg-deck flex items-center justify-center p-6 overflow-y-auto" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
      <div className="w-full max-w-[520px]">
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <img src="/icon-mark.png" alt="" width={36} height={36} className="rounded-lg" onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
          <div>
            <h1 id="onboarding-title" className="text-xl font-bold tracking-tight text-ink leading-tight">Welcome to DJFriend</h1>
            <p className="text-[13px] text-ink-4">Sets built from your own tracks, in key and on the energy curve you draw.</p>
          </div>
        </div>

        {/* How it works — a real sequence */}
        <ol className="grid grid-cols-3 gap-px mb-6 rounded-lg overflow-hidden border border-line bg-line text-[11px] leading-snug">
          {[
            ['Bring your music in', 'Apple Music, rekordbox or a playlist file'],
            ['DJFriend listens', 'BPM, key and energy for every track'],
            ['Draw the night', 'Pick genres, shape the curve, generate'],
          ].map(([title, body], i) => (
            <li key={title} className="bg-panel px-3 py-2.5">
              <span className="font-mono text-signal">{i + 1}</span>
              <p className="font-semibold text-ink-2 mt-0.5">{title}</p>
              <p className="text-ink-5">{body}</p>
            </li>
          ))}
        </ol>

        {/* Import options */}
        <div className="flex flex-col gap-2 mb-5">
          {options.map((opt) => (
            <button
              key={opt.id}
              onClick={() => opt.action()}
              className={`group flex items-center gap-4 w-full text-left px-4 py-3.5 rounded-lg border transition-colors cursor-pointer ${
                opt.primary
                  ? 'bg-signal/10 border-signal/40 hover:bg-signal/15 hover:border-signal/70'
                  : 'bg-panel border-line hover:bg-raised hover:border-line-2'
              }`}
            >
              <span className={`flex-shrink-0 ${opt.primary ? 'text-signal' : 'text-ink-5 group-hover:text-ink-3'}`}>
                {opt.icon}
              </span>
              <div className="min-w-0">
                <div className={`text-sm font-medium leading-snug ${opt.primary ? 'text-ink' : 'text-ink-2'}`}>
                  {opt.title}
                </div>
                <div className="text-[11px] text-ink-4 leading-snug mt-0.5">
                  {opt.description}
                </div>
              </div>
              {opt.primary && (
                <svg className="ml-auto flex-shrink-0 text-signal" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6"/>
                </svg>
              )}
            </button>
          ))}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between text-xs text-ink-4 px-1">
          <div className="flex items-center gap-2">
            {!hasSpotifyCredentials && (
              <button
                onClick={() => onOpenSettings()}
                className="hover:text-ink-2 transition-colors cursor-pointer"
              >
                Connect Spotify
              </button>
            )}
          </div>
          <button
            onClick={onDismiss}
            className="hover:text-ink-2 transition-colors cursor-pointer"
          >
            Skip for now
          </button>
        </div>
      </div>
    </div>
  );
}
