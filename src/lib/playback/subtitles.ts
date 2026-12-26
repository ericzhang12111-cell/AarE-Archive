export type SubtitleFormat = 'srt' | 'ass' | 'vtt'

export interface SubtitleCue {
  id: number
  startSec: number
  endSec: number
  text: string
}

function parseTimestampToSec(raw: string): number | null {
  const s = raw.trim().replace(',', '.')
  const parts = s.split(':')
  if (parts.length < 2 || parts.length > 3) return null
  let hrs = 0
  let mins = 0
  let secs = 0
  if (parts.length === 3) {
    hrs = Number(parts[0])
    mins = Number(parts[1])
    secs = Number(parts[2])
  } else {
    mins = Number(parts[0])
    secs = Number(parts[1])
  }
  if (!Number.isFinite(hrs) || !Number.isFinite(mins) || !Number.isFinite(secs)) return null
  if (hrs < 0 || mins < 0 || secs < 0) return null
  return hrs * 3600 + mins * 60 + secs
}

function cleanSrtVttText(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\r/g, '')
    .trim()
}

export function parseSrt(raw: string): SubtitleCue[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const blocks = text.split(/\n{2,}/)
  const cues: SubtitleCue[] = []
  let seq = 1

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0)
    if (lines.length === 0) continue

    let arrowIdx = lines.findIndex((l) => l.includes('-->'))
    if (arrowIdx < 0) continue

    const arrowLine = lines[arrowIdx]
    const [left, rightWithSettings] = arrowLine.split('-->')
    const right = (rightWithSettings ?? '').trim().split(/\s+/)[0] ?? ''
    const startSec = parseTimestampToSec(left)
    const endSec = parseTimestampToSec(right)
    if (startSec === null || endSec === null || endSec <= startSec) continue

    const body = cleanSrtVttText(lines.slice(arrowIdx + 1))
    if (!body) continue
    cues.push({ id: seq++, startSec, endSec, text: body })
  }

  cues.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
  return cues
}

export function parseVtt(raw: string): SubtitleCue[] {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/^WEBVTT[^\n]*\n?/i, '')
  return parseSrt(normalized).filter(
    (c) => !c.text.startsWith('NOTE') && !c.text.startsWith('STYLE')
  )
}

function cleanAssDialogueText(raw: string): string {
  return raw
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .trim()
}

export function parseAss(raw: string): SubtitleCue[] {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  const cues: SubtitleCue[] = []
  let inEvents = false
  let startCol = 1
  let endCol = 2
  let textCol = 9
  let colCount = 10
  let seq = 1

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      inEvents = line.toLowerCase() === '[events]'
      continue
    }
    if (!inEvents) continue

    if (line.toLowerCase().startsWith('format:')) {
      const cols = line
        .slice(7)
        .split(',')
        .map((c) => c.trim().toLowerCase())
      colCount = cols.length
      const sIdx = cols.indexOf('start')
      const eIdx = cols.indexOf('end')
      const tIdx = cols.indexOf('text')
      if (sIdx >= 0) startCol = sIdx
      if (eIdx >= 0) endCol = eIdx
      if (tIdx >= 0) textCol = tIdx
      continue
    }

    if (!line.toLowerCase().startsWith('dialogue:')) continue
    const payload = line.slice(9).trimStart()
    // ASS Dialogue lines split into `textCol` fields, leaving commas inside the final Text field intact
    const fields: string[] = []
    let cursor = 0
    const splitLimit = Math.max(textCol, colCount - 1)
    for (let i = 0; i < splitLimit; i++) {
      const comma = payload.indexOf(',', cursor)
      if (comma < 0) break
      fields.push(payload.slice(cursor, comma).trim())
      cursor = comma + 1
    }
    fields.push(payload.slice(cursor))

    const startRaw = fields[startCol]
    const endRaw = fields[endCol]
    const textRaw = fields[textCol]
    if (!startRaw || !endRaw || !textRaw) continue

    const startSec = parseTimestampToSec(startRaw)
    const endSec = parseTimestampToSec(endRaw)
    if (startSec === null || endSec === null || endSec <= startSec) continue

    const clean = cleanAssDialogueText(textRaw)
    if (!clean) continue
    cues.push({ id: seq++, startSec, endSec, text: clean })
  }

  cues.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec)
  return cues
}

export function detectSubtitleFormat(fileName: string, rawText: string): SubtitleFormat {
  const low = fileName.toLowerCase()
  if (low.endsWith('.ass') || low.endsWith('.ssa')) return 'ass'
  if (low.endsWith('.vtt')) return 'vtt'
  if (low.endsWith('.srt')) return 'srt'
  const head = rawText.trimStart().slice(0, 128).toUpperCase()
  if (head.startsWith('WEBVTT')) return 'vtt'
  if (head.includes('[SCRIPT INFO]') || head.includes('DIALOGUE:')) return 'ass'
  return 'srt'
}

export function parseSubtitleText(rawText: string, formatOrFile: SubtitleFormat | string): SubtitleCue[] {
  const fmt =
    formatOrFile === 'srt' || formatOrFile === 'ass' || formatOrFile === 'vtt'
      ? formatOrFile
      : detectSubtitleFormat(formatOrFile, rawText)
  if (fmt === 'ass') return parseAss(rawText)
  if (fmt === 'vtt') return parseVtt(rawText)
  return parseSrt(rawText)
}

function cjkScore(text: string): number {
  let score = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 0xfffd) {
      score -= 20
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      score += 4
    } else if (code >= 0x3040 && code <= 0x30ff) {
      score += 3
    } else if (code >= 0x3000 && code <= 0x303f) {
      score += 1
    } else if (code >= 0xff61 && code <= 0xff9f) {
      // GBK/GB18030 byte streams frequently collide with Shift-JIS halfwidth katakana; penalize.
      score -= 3
    } else if (code >= 0xff01 && code <= 0xff5e) {
      score += 1
    } else if ((code >= 0x20 && code <= 0x7e) || code === 0x09 || code === 0x0a || code === 0x0d) {
      score += 0.2
    } else if (code > 0x7e && code < 0xa0) {
      score -= 5
    }
  }
  return score
}

export function decodeSubtitleBytes(bytes: Uint8Array): string {
  if (bytes.length === 0) return ''
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  }
  const payload =
    bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? bytes.subarray(3)
      : bytes
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(payload)
  } catch {
    // Legacy SRT/ASS files encoded in GB18030/GBK or Shift-JIS
  }

  let bestText = ''
  let bestScore = -1e9
  for (const enc of ['gb18030', 'gbk', 'shift_jis', 'big5'] as const) {
    try {
      const text = new TextDecoder(enc).decode(payload)
      const score = cjkScore(text)
      if (score > bestScore) {
        bestScore = score
        bestText = text
      }
    } catch {
      // Encoding unsupported in runtime
    }
  }
  return bestText || new TextDecoder('utf-8').decode(payload)
}

export function findActiveCues(
  cues: readonly SubtitleCue[],
  timeSec: number,
  offsetSec = 0
): SubtitleCue[] {
  if (!cues.length || !Number.isFinite(timeSec)) return []
  const t = timeSec + offsetSec
  const active: SubtitleCue[] = []
  for (const cue of cues) {
    if (cue.startSec > t + 2) break
    if (t >= cue.startSec && t <= cue.endSec) {
      active.push(cue)
    }
  }
  return active
}
