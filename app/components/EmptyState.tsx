import type { ReactNode } from 'react';

type EmptyIcon = 'set' | 'search' | 'history' | 'leads';

interface EmptyStateProps {
  icon: EmptyIcon;
  title: string;
  body?: ReactNode;
  action?: { label: string; onClick: () => void };
}

/** Line icons drawn in the panel-silkscreen style (stroke only, currentColor). */
function Glyph({ icon }: { icon: EmptyIcon }) {
  const common = { width: 28, height: 28, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  switch (icon) {
    case 'set':
      // energy curve over a baseline
      return <svg {...common}><path d="M3 18h18" /><path d="M3 15c3 0 4-6 7-8s5 2 7 1 2-3 4-3" /></svg>;
    case 'search':
      return <svg {...common}><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></svg>;
    case 'history':
      return <svg {...common}><path d="M4 6h16M4 12h10M4 18h7" /><circle cx="18" cy="16" r="3" /><path d="M18 15v1.2l.8.6" /></svg>;
    case 'leads':
      return <svg {...common}><path d="M12 21s-6-5.3-6-10a6 6 0 0 1 12 0c0 4.7-6 10-6 10z" /><circle cx="12" cy="11" r="2" /></svg>;
  }
}

export default function EmptyState({ icon, title, body, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center text-center gap-3 py-16 px-8">
      <div className="w-14 h-14 rounded-full border border-line-2 bg-panel flex items-center justify-center text-ink-4">
        <Glyph icon={icon} />
      </div>
      <p className="text-sm font-semibold text-ink-2">{title}</p>
      {body && <div className="text-xs text-ink-4 max-w-xs leading-relaxed -mt-1">{body}</div>}
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-1 h-8 px-4 rounded-md text-[13px] font-medium bg-signal text-on-signal hover:bg-signal-soft transition-colors cursor-pointer"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
