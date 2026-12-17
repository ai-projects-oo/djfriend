import type { AudioFileInfo } from "../types";
import { apiFetch } from "./apiFetch";

/** File details (size, format, bitrate…) for library paths, 100 per request. Unknown paths come back with exists: false. */
export async function fetchFileInfo(paths: string[]): Promise<AudioFileInfo[]> {
  const out: AudioFileInfo[] = [];
  for (let i = 0; i < paths.length; i += 100) {
    const res = await apiFetch("/api/file-info", { method: "POST", body: JSON.stringify({ paths: paths.slice(i, i + 100) }) });
    if (!res.ok) throw new Error(`File details failed (${res.status})`);
    const data = await res.json() as { files?: AudioFileInfo[] };
    out.push(...(data.files ?? []));
  }
  return out;
}
