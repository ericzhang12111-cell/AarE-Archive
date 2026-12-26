export interface LyricLine {
  id: number
  timeUs: number | null
  text: string
  translation?: string
}

export interface LyricsMeta {
  title?: string
  artist?: string
  album?: string
  by?: string
}

export interface ParsedLyrics {
  synced: boolean
  offsetMs: number
  meta: LyricsMeta
  lines: LyricLine[]
}

export type LyricsSourceKind = 'sidecar' | 'embedded' | 'manual' | 'none'

export interface ManualLrcEntry {
  rawText: string
  fileName: string
  updatedAt: number
}

export const MANUAL_LRC_STORAGE_KEY = 'rhine.stage1.manualLrc.v1'
const MAX_MANUAL_LRC_ENTRIES = 24

const TIME_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const ENHANCED_WORD_TAG_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g
const META_TAG_RE = /^\[(ti|ar|al|by|offset|re|ve):(.*)\]$/i

function parseTimeTagToUs(minStr: string, secStr: string, fracStr?: string): number | null {
  const min = Number(minStr)
  const sec = Number(secStr)
  if (!Number.isFinite(min) || !Number.isFinite(sec) || sec >= 60) return null
  let ms = 0
  if (fracStr && fracStr.length > 0) {
    const num = Number(fracStr)
    if (!Number.isFinite(num)) return null
    if (fracStr.length === 1) ms = num * 100
    else if (fracStr.length === 2) ms = num * 10
    else ms = num
  }
  return ((min * 60 + sec) * 1000 + ms) * 1000
}

export function parseLrc(rawText: string): ParsedLyrics {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const meta: LyricsMeta = {}
  let offsetMs = 0

  interface TimedEntry {
    timeUs: number
    text: string
    order: number
  }
  const timed: TimedEntry[] = []
  const plain: string[] = []
  let order = 0

  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const metaMatch = trimmed.match(META_TAG_RE)
    if (metaMatch) {
      const tag = metaMatch[1].toLowerCase()
      const val = metaMatch[2].trim()
      if (tag === 'ti' && val) meta.title = val
      else if (tag === 'ar' && val) meta.artist = val
      else if (tag === 'al' && val) meta.album = val
      else if (tag === 'by' && val) meta.by = val
      else if (tag === 'offset') {
        const parsed = Number.parseInt(val, 10)
        if (Number.isFinite(parsed)) offsetMs = parsed
      }
      continue
    }

    TIME_TAG_RE.lastIndex = 0
    const stamps: number[] = []
    let m: RegExpExecArray | null
    while ((m = TIME_TAG_RE.exec(trimmed)) !== null) {
      const us = parseTimeTagToUs(m[1], m[2], m[3])
      if (us !== null) stamps.push(us)
    }

    const strippedText = trimmed
      .replace(TIME_TAG_RE, '')
      .replace(ENHANCED_WORD_TAG_RE, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (stamps.length > 0) {
      for (const timeUs of stamps) {
        timed.push({ timeUs, text: strippedText, order: order++ })
      }
    } else if (!/^\[[^\]]+\]$/.test(trimmed)) {
      plain.push(strippedText || trimmed)
    }
  }

  if (timed.length > 0) {
    timed.sort((a, b) => a.timeUs - b.timeUs || a.order - b.order)
    const lines: LyricLine[] = []
    for (const entry of timed) {
      const prev = lines[lines.length - 1]
      if (
        prev &&
        prev.timeUs !== null &&
        Math.abs(entry.timeUs - prev.timeUs) <= 20_000 &&
        prev.text.length > 0 &&
        entry.text.length > 0 &&
        !prev.translation
      ) {
        prev.translation = entry.text
      } else {
        lines.push({
          id: lines.length,
          timeUs: entry.timeUs,
          text: entry.text
        })
      }
    }
    return { synced: true, offsetMs, meta, lines }
  }

  const lines: LyricLine[] = plain
    .filter((t) => t.length > 0)
    .map((text, id) => ({ id, timeUs: null, text }))

  return { synced: false, offsetMs, meta, lines }
}

// The LRC file offset advances the lyric clock. UI delay is signed wall time:
// -100 ms shows a line earlier, +100 ms later. Use the same origin for seeking.
export function lyricSeekUs(stampUs: number, delayMs: number, fileOffsetMs: number, durationUs = 0): number {
  const target = Math.max(0, stampUs + Math.round((delayMs - fileOffsetMs) * 1000))
  return durationUs > 0 ? Math.min(durationUs, target) : target
}

export function findActiveLyricIndex(
  lines: readonly LyricLine[],
  timeUs: number,
  userOffsetMs = 0,
  fileOffsetMs = 0
): number {
  if (lines.length === 0 || lines[0].timeUs === null) return -1
  const effectiveUs = timeUs + Math.round((fileOffsetMs + userOffsetMs) * 1000)
  const firstUs = lines[0].timeUs
  if (effectiveUs < firstUs) return -1

  let lo = 0
  let hi = lines.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const t = lines[mid].timeUs
    if (t !== null && t <= effectiveUs) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return best
}

function countGb2312Pairs(bytes: Uint8Array): number {
  let count = 0
  let i = 0
  while (i < bytes.length) {
    const b = bytes[i]
    if (b < 0x80) {
      i += 1
      continue
    }
    if (i + 1 < bytes.length) {
      const b2 = bytes[i + 1]
      if (b >= 0xa1 && b <= 0xf7 && b2 >= 0xa1 && b2 <= 0xfe) {
        count += 1
      }
      i += 2
    } else {
      break
    }
  }
  return count
}

function scoreShiftJisText(text: string): number {
  let score = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff)) {
      score += 6
    } else if ('「」『』・ー、。'.includes(ch)) {
      score += 2
    } else if (cp >= 0x4e00 && cp <= 0x9fff) {
      score += 1
    } else if (cp >= 0xff61 && cp <= 0xff9f) {
      score -= 2
    } else if (
      cp === 0xfffd ||
      (cp < 0x20 && ch !== '\n' && ch !== '\r' && ch !== '\t') ||
      (cp >= 0x0400 && cp <= 0x04ff) ||
      (cp >= 0x0370 && cp <= 0x03ff) ||
      (cp >= 0x2500 && cp <= 0x257f)
    ) {
      score -= 4
    }
  }
  return score
}

function scoreGbkText(text: string, bytes: Uint8Array): number {
  let score = countGb2312Pairs(bytes) * 2
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp >= 0x4e00 && cp <= 0x9fff) {
      score += 2
    } else if ('，。！？；：“”（）《》【】—…'.includes(ch)) {
      score += 3
    } else if (
      cp === 0xfffd ||
      (cp < 0x20 && ch !== '\n' && ch !== '\r' && ch !== '\t') ||
      (cp >= 0x0400 && cp <= 0x04ff) ||
      (cp >= 0x0370 && cp <= 0x03ff) ||
      (cp >= 0x2500 && cp <= 0x257f) ||
      (cp >= 0xff61 && cp <= 0xff9f)
    ) {
      score -= 4
    }
  }
  return score
}

function tryFatalDecode(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

export function decodeLrcBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3))
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  const utf8Strict = tryFatalDecode(bytes, 'utf-8')
  if (utf8Strict !== null) return utf8Strict

  const gbk = tryFatalDecode(bytes, 'gb18030') ?? tryFatalDecode(bytes, 'gbk')
  const sjis = tryFatalDecode(bytes, 'shift_jis')
  if (gbk !== null && sjis !== null) {
    return scoreShiftJisText(sjis) > scoreGbkText(gbk, bytes) ? sjis : gbk
  }
  if (gbk !== null) return gbk
  if (sjis !== null) return sjis

  return new TextDecoder('utf-8').decode(bytes)
}

function readManualLrcMap(storage?: Pick<Storage, 'getItem'> | null): Record<string, ManualLrcEntry> {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return {}
  try {
    const raw = store.getItem(MANUAL_LRC_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, ManualLrcEntry> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue
      const r = v as Record<string, unknown>
      if (typeof r.rawText === 'string' && r.rawText.trim().length > 0) {
        out[k] = {
          rawText: r.rawText,
          fileName: typeof r.fileName === 'string' && r.fileName ? r.fileName : 'custom.lrc',
          updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0
        }
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeManualLrcMap(
  map: Record<string, ManualLrcEntry>,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return
  const entries = Object.entries(map)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_MANUAL_LRC_ENTRIES)
  try {
    store.setItem(MANUAL_LRC_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // ignore storage quota errors
  }
}

export function loadManualLrc(
  itemId: string,
  storage?: Pick<Storage, 'getItem'> | null
): ManualLrcEntry | null {
  if (!itemId) return null
  const map = readManualLrcMap(storage)
  return map[itemId] ?? null
}

export function saveManualLrc(
  itemId: string,
  rawText: string,
  fileName: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): ManualLrcEntry | null {
  if (!itemId || rawText.trim().length === 0) return null
  const map = readManualLrcMap(storage)
  const entry: ManualLrcEntry = {
    rawText,
    fileName: fileName.trim() || 'custom.lrc',
    updatedAt: Date.now()
  }
  map[itemId] = entry
  writeManualLrcMap(map, storage)
  return entry
}

export function clearManualLrc(
  itemId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): void {
  if (!itemId) return
  const map = readManualLrcMap(storage)
  if (!(itemId in map)) return
  delete map[itemId]
  writeManualLrcMap(map, storage)
}
