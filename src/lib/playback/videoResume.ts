/** Seconds. Avoid replaying only the tail, including on short phone clips. */
function resumePoint(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) return 0
  return seconds >= 1 && seconds < duration - Math.min(5, duration * 0.1) ? seconds : 0
}

export const VIDEO_RESUME_STORAGE_KEY = 'rhine.stage1.videoResume.v1'
export const VIDEO_AUTO_NEXT_STORAGE_KEY = 'rhine.stage1.videoAutoNext.v1'
const MAX_VIDEO_RESUMES = 500

export interface VideoResumeEntry {
  seconds: number
  duration: number
  bytes?: number
  updatedAt: number
}

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
  } catch {
    return null
  }
}

export function listVideoResumes(storage?: Storage | null): Record<string, VideoResumeEntry> {
  const store = resolveStorage(storage)
  if (!store) return {}
  try {
    const raw = store.getItem(VIDEO_RESUME_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, VideoResumeEntry> = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !val || typeof val !== 'object') continue
      const r = val as Partial<VideoResumeEntry>
      const sec = typeof r.seconds === 'number' && Number.isFinite(r.seconds) ? r.seconds : 0
      const dur = typeof r.duration === 'number' && Number.isFinite(r.duration) ? r.duration : 0
      const rp = resumePoint(sec, dur)
      if (rp <= 0) continue
      out[key] = {
        seconds: Number(rp.toFixed(2)),
        duration: Number(dur.toFixed(2)),
        ...(typeof r.bytes === 'number' && r.bytes > 0 ? { bytes: r.bytes } : {}),
        updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0
      }
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(map: Record<string, VideoResumeEntry>, storage?: Storage | null): void {
  const store = resolveStorage(storage)
  if (!store) return
  try {
    const entries = Object.entries(map)
    if (entries.length === 0) {
      store.removeItem(VIDEO_RESUME_STORAGE_KEY)
      return
    }
    if (entries.length > MAX_VIDEO_RESUMES) {
      entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      entries.length = MAX_VIDEO_RESUMES
    }
    store.setItem(VIDEO_RESUME_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {
    // ignore storage quota errors
  }
}

export function loadVideoResume(
  itemId: string,
  expectedBytes?: number,
  storage?: Storage | null
): VideoResumeEntry | null {
  if (!itemId) return null
  const all = listVideoResumes(storage)
  return matchingVideoResume(all[itemId], expectedBytes)
}

export function matchingVideoResume(
  entry?: VideoResumeEntry,
  expectedBytes?: number,
  duration?: number
): VideoResumeEntry | null {
  if (!entry || !Number.isFinite(entry.seconds)) return null
  if (expectedBytes && entry.bytes && entry.bytes !== expectedBytes) return null
  if (duration !== undefined && (
    Math.abs(entry.duration - duration) > 1 || resumePoint(entry.seconds, duration) === 0
  )) return null
  return entry
}

export function saveVideoResume(
  itemId: string,
  seconds: number,
  duration: number,
  bytes?: number,
  storage?: Storage | null
): boolean {
  // Metadata is transiently absent during switches and teardown. Such events
  // cannot establish that a saved checkpoint was rewound or completed.
  if (!itemId || !Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(duration) || duration <= 0) return false
  const rp = resumePoint(seconds, duration)
  const all = listVideoResumes(storage)
  if (rp <= 0) {
    if (all[itemId]) {
      delete all[itemId]
      writeAll(all, storage)
    }
    return false
  }
  all[itemId] = {
    seconds: Number(rp.toFixed(2)),
    duration: Number(duration.toFixed(2)),
    ...(bytes && bytes > 0 ? { bytes } : {}),
    updatedAt: Date.now()
  }
  writeAll(all, storage)
  return true
}

export function clearVideoResume(itemId: string, storage?: Storage | null): void {
  if (!itemId) return
  const all = listVideoResumes(storage)
  if (all[itemId]) {
    delete all[itemId]
    writeAll(all, storage)
  }
}

export function formatResumePct(entry: VideoResumeEntry | null | undefined): number {
  if (!entry || entry.duration <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((entry.seconds / entry.duration) * 100)))
}

export function loadVideoAutoNext(storage?: Storage | null): boolean {
  const store = resolveStorage(storage)
  if (!store) return true
  try {
    const raw = store.getItem(VIDEO_AUTO_NEXT_STORAGE_KEY)
    if (raw === '0' || raw === 'false') return false
    return true
  } catch {
    return true
  }
}

export function saveVideoAutoNext(enabled: boolean, storage?: Storage | null): boolean {
  const store = resolveStorage(storage)
  if (store) {
    try {
      store.setItem(VIDEO_AUTO_NEXT_STORAGE_KEY, enabled ? '1' : '0')
    } catch {
      // ignore storage errors
    }
  }
  return enabled
}
