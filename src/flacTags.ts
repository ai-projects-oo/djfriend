// Writes Vorbis comments (tags) into a FLAC file. Only the metadata blocks change; the audio
// frames are copied byte for byte. The new file is written next to the old one and renamed
// over it, so a failure never leaves a half-written file.
import fs from 'fs'

const VORBIS_COMMENT = 4

interface Block { type: number; data: Buffer }

/** Splits a FLAC file into metadata blocks and the audio that follows them. */
export function parseFlac(buf: Buffer): { blocks: Block[]; audio: Buffer } {
  if (buf.length < 8 || buf.toString('latin1', 0, 4) !== 'fLaC') throw new Error('Not a FLAC file')
  const blocks: Block[] = []
  let off = 4
  for (;;) {
    if (off + 4 > buf.length) throw new Error('Truncated FLAC metadata')
    const head = buf[off]
    const len = buf.readUIntBE(off + 1, 3)
    if (off + 4 + len > buf.length) throw new Error('Truncated FLAC metadata')
    blocks.push({ type: head & 0x7f, data: buf.subarray(off + 4, off + 4 + len) })
    off += 4 + len
    if (head & 0x80) break
  }
  return { blocks, audio: buf.subarray(off) }
}

export function readVorbisComments(data: Buffer): { vendor: string; comments: string[] } {
  let off = 0
  const vlen = data.readUInt32LE(off); off += 4
  const vendor = data.toString('utf8', off, off + vlen); off += vlen
  const n = data.readUInt32LE(off); off += 4
  const comments: string[] = []
  for (let i = 0; i < n; i++) {
    const len = data.readUInt32LE(off); off += 4
    comments.push(data.toString('utf8', off, off + len)); off += len
  }
  return { vendor, comments }
}

function buildVorbisComments(vendor: string, comments: string[]): Buffer {
  const parts: Buffer[] = []
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const v = Buffer.from(vendor, 'utf8')
  parts.push(u32(v.length), v, u32(comments.length))
  for (const c of comments) { const b = Buffer.from(c, 'utf8'); parts.push(u32(b.length), b) }
  return Buffer.concat(parts)
}

/**
 * Returns a copy of `buf` with tags replaced. `tags` maps a Vorbis field name (e.g. "ARTIST")
 * to its new value(s); an empty array/string removes the field. Other fields are kept.
 */
export function setFlacTags(buf: Buffer, tags: Record<string, string | string[]>): Buffer {
  const { blocks, audio } = parseFlac(buf)
  const idx = blocks.findIndex(b => b.type === VORBIS_COMMENT)
  const existing = idx >= 0 ? readVorbisComments(blocks[idx].data) : { vendor: 'DJFriend', comments: [] }
  const keys = new Set(Object.keys(tags).map(k => k.toUpperCase()))
  const kept = existing.comments.filter(c => !keys.has(c.slice(0, Math.max(0, c.indexOf('='))).toUpperCase()))
  const added = Object.entries(tags).flatMap(([k, v]) =>
    (Array.isArray(v) ? v : [v]).map(x => x.trim()).filter(Boolean).map(x => `${k.toUpperCase()}=${x}`))
  const block: Block = { type: VORBIS_COMMENT, data: buildVorbisComments(existing.vendor, [...kept, ...added]) }
  if (block.data.length >= 1 << 24) throw new Error('Tags too large')

  const out = [...blocks]
  if (idx >= 0) out[idx] = block
  else out.splice(1, 0, block)   // after STREAMINFO, which must come first

  const parts: Buffer[] = [Buffer.from('fLaC', 'latin1')]
  out.forEach((b, i) => {
    const head = Buffer.alloc(4)
    head[0] = (i === out.length - 1 ? 0x80 : 0) | b.type
    head.writeUIntBE(b.data.length, 1, 3)
    parts.push(head, b.data)
  })
  parts.push(audio)
  return Buffer.concat(parts)
}

export function writeFlacTags(filePath: string, tags: Record<string, string | string[]>): void {
  const updated = setFlacTags(fs.readFileSync(filePath), tags)
  const { mode } = fs.statSync(filePath)
  const tmp = `${filePath}.djfriend-tmp`
  try {
    fs.writeFileSync(tmp, updated, { mode })
    fs.renameSync(tmp, filePath)
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* already renamed */ }
  }
}
