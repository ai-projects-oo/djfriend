/**
 * API keys the user brings (OpenAI, GetSongBPM). Kept on the server side so the renderer never
 * holds them. In the desktop app they are encrypted with Electron safeStorage (macOS Keychain /
 * Windows DPAPI); the web build has no OS keychain and stores them as plain values in settings.json.
 * Env vars win over stored values (for the Render deployment).
 */
import { readSettings, writeSettings } from './settings.js'

export type SecretName = 'openAiKey' | 'getSongBpmKey'

export interface SecretCipher {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

const ENV: Record<SecretName, string> = { openAiKey: 'OPENAI_API_KEY', getSongBpmKey: 'GETSONGBPM_API_KEY' }

let cipher: SecretCipher | null = null

/** Called by the Electron main process with `safeStorage`. */
export function setSecretCipher(c: SecretCipher | null): void { cipher = c }

export function readSecret(name: SecretName): string | undefined {
  const env = process.env[ENV[name]]
  if (env) return env
  const stored = readSettings().secrets?.[name]
  if (!stored) return undefined
  if (stored.startsWith('enc:')) {
    if (!cipher?.isEncryptionAvailable()) return undefined
    try { return cipher.decryptString(Buffer.from(stored.slice(4), 'base64')) } catch { return undefined }
  }
  return stored.startsWith('plain:') ? stored.slice(6) : undefined
}

export function writeSecret(name: SecretName, value: string | null): void {
  const secrets = { ...(readSettings().secrets ?? {}) }
  const v = value?.trim()
  if (!v) delete secrets[name]
  else if (cipher?.isEncryptionAvailable()) secrets[name] = `enc:${cipher.encryptString(v).toString('base64')}`
  else secrets[name] = `plain:${v}`
  writeSettings({ secrets })
}

export function hasSecret(name: SecretName): boolean {
  return !!readSecret(name)
}
