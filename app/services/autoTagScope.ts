import { DEFAULT_AUTO_TAG_SCOPE, parseAutoTagScope, type AutoTagScope } from "../lib/autoTag";

const KEY = "djfriend.autoTagScope";

/** The fields chosen last time in the Auto-tag window (per computer). */
export function loadAutoTagScope(): AutoTagScope {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? parseAutoTagScope(JSON.parse(raw)) : DEFAULT_AUTO_TAG_SCOPE;
  } catch { return DEFAULT_AUTO_TAG_SCOPE; }
}

export function saveAutoTagScope(scope: AutoTagScope): void {
  try { localStorage.setItem(KEY, JSON.stringify(scope)); } catch { /* storage unavailable — not critical */ }
}
