import { apiFetch } from './apiFetch';

/**
 * User API keys live on the local server (encrypted with the OS keychain in the desktop app).
 * The renderer only knows whether a key is set — `keyStatus` is a module cache refreshed by
 * loadKeyStatus() at startup and after every change.
 */
export type ApiKeyName = 'openAiKey' | 'getSongBpmKey';

const LEGACY_KEY_STORAGE = 'djfriend-openai-key';

export interface OpenAiSession {
  email: string;
  name: string;
  sub: string;
  idToken: string;
}

const SESSION: OpenAiSession = { email: '', name: 'OpenAI', sub: '', idToken: '' };
let keyStatus: Record<ApiKeyName, boolean> = { openAiKey: false, getSongBpmKey: false };

export function hasApiKey(name: ApiKeyName): boolean {
  return keyStatus[name];
}

/** True when an OpenAI key is set (sync, from the cache). */
export function getAccessToken(): boolean {
  return keyStatus.openAiKey;
}

export function getStoredSession(): OpenAiSession | null {
  return keyStatus.openAiKey ? SESSION : null;
}

/** Refreshes the cache. Moves a key left in localStorage by older versions to the server first. */
export async function loadKeyStatus(): Promise<Record<ApiKeyName, boolean>> {
  let legacy: string | null = null;
  try { legacy = localStorage.getItem(LEGACY_KEY_STORAGE); } catch { /* storage blocked */ }
  if (legacy) {
    const ok = await saveApiKey('openAiKey', legacy).then(() => true, () => false);
    if (ok) { try { localStorage.removeItem(LEGACY_KEY_STORAGE); } catch { /* ignore */ } }
  }
  try {
    const res = await apiFetch('/api/secrets');
    if (res.ok) {
      const data = await res.json() as Partial<Record<ApiKeyName, boolean>>;
      keyStatus = { openAiKey: data.openAiKey === true, getSongBpmKey: data.getSongBpmKey === true };
    }
  } catch { /* server not reachable — keep the last known status */ }
  return keyStatus;
}

/** Saves (and validates) a key on the server. Throws with a readable message when rejected. */
export async function saveApiKey(name: ApiKeyName, value: string): Promise<void> {
  const res = await apiFetch('/api/secrets', { method: 'POST', body: JSON.stringify({ name, value: value.trim() }) });
  const data = await res.json().catch(() => ({})) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Could not save the key (${res.status}).`);
  keyStatus = { ...keyStatus, [name]: !!value.trim() };
}

export async function clearApiKey(name: ApiKeyName): Promise<void> {
  await saveApiKey(name, '');
}

/** @deprecated kept for callers that clear the OpenAI key */
export async function clearSession(): Promise<void> {
  await clearApiKey('openAiKey');
}
