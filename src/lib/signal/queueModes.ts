import type { AudioStateEvent, PlaybackSlice } from '../../shared/ipc.ts'
import type { AppLocale } from '../settings/settingsStore.ts'

export type RepeatMode = 'off' | 'all' | 'one'
export type ReplayGainMode = 'off' | 'track' | 'album'

export interface PlaybackPrefs {
  repeatMode: RepeatMode
  shuffle: boolean
  replayGainMode: ReplayGainMode
}

export const PLAYBACK_PREFS_STORAGE_KEY = 'aare.stage1.playbackPrefs.v1'

export const DEFAULT_PLAYBACK_PREFS: PlaybackPrefs = {
  repeatMode: 'off',
  shuffle: false,
  replayGainMode: 'off'
}

export function sanitizePlaybackPrefs(raw: unknown): PlaybackPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PLAYBACK_PREFS }
  const r = raw as Record<string, unknown>
  const repeatMode: RepeatMode =
    r.repeatMode === 'all' || r.repeatMode === 'one' || r.repeatMode === 'off'
      ? r.repeatMode
      : 'off'
  const shuffle = typeof r.shuffle === 'boolean' ? r.shuffle : false
  const replayGainMode: ReplayGainMode =
    r.replayGainMode === 'track' || r.replayGainMode === 'album' || r.replayGainMode === 'off'
      ? r.replayGainMode
      : 'off'
  return { repeatMode, shuffle, replayGainMode }
}

export function loadPlaybackPrefs(storage?: Pick<Storage, 'getItem'> | null): PlaybackPrefs {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return { ...DEFAULT_PLAYBACK_PREFS }
  try {
    const raw = store.getItem(PLAYBACK_PREFS_STORAGE_KEY)
    return raw ? sanitizePlaybackPrefs(JSON.parse(raw)) : { ...DEFAULT_PLAYBACK_PREFS }
  } catch {
    return { ...DEFAULT_PLAYBACK_PREFS }
  }
}

export function savePlaybackPrefs(
  prefs: PlaybackPrefs,
  storage?: Pick<Storage, 'setItem'> | null
): PlaybackPrefs {
  const clean = sanitizePlaybackPrefs(prefs)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(PLAYBACK_PREFS_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export function cycleRepeatMode(mode: RepeatMode): RepeatMode {
  if (mode === 'off') return 'all'
  if (mode === 'all') return 'one'
  return 'off'
}

export function buildShuffledQueue(
  base: readonly PlaybackSlice[],
  anchorItemId: string | null,
  rng: () => number = Math.random
): PlaybackSlice[] {
  if (base.length <= 1) return [...base]
  const anchor = anchorItemId ? base.find((s) => s.itemId === anchorItemId) ?? null : null
  const pool = anchor ? base.filter((s) => s.itemId !== anchor.itemId) : [...base]
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.max(0, Math.min(0.999999, rng())) * (i + 1))
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }
  return anchor ? [anchor, ...pool] : pool
}

export function reorderQueue(
  items: readonly PlaybackSlice[],
  fromIdx: number,
  toIdx: number
): PlaybackSlice[] {
  if (
    fromIdx < 0 ||
    toIdx < 0 ||
    fromIdx >= items.length ||
    toIdx >= items.length ||
    fromIdx === toIdx
  ) {
    return [...items]
  }
  const next = [...items]
  const [moved] = next.splice(fromIdx, 1)
  next.splice(toIdx, 0, moved)
  return next
}

export function removeQueueItem(
  items: readonly PlaybackSlice[],
  index: number
): PlaybackSlice[] {
  if (index < 0 || index >= items.length) return [...items]
  return [...items.slice(0, index), ...items.slice(index + 1)]
}

export function appendUniqueSlices(
  current: readonly PlaybackSlice[],
  incoming: readonly PlaybackSlice[]
): PlaybackSlice[] {
  const existingIds = new Set(current.map((s) => s.itemId))
  const toAdd = incoming.filter((s) => !existingIds.has(s.itemId))
  return [...current, ...toAdd]
}

export function insertNextSlices(
  current: readonly PlaybackSlice[],
  currentIdx: number,
  incoming: readonly PlaybackSlice[]
): PlaybackSlice[] {
  const insertAt = currentIdx >= 0 && currentIdx < current.length ? currentIdx + 1 : current.length
  const incomingIds = new Set(incoming.map((s) => s.itemId))
  const head = current.slice(0, insertAt).filter((s, idx) => idx === currentIdx || !incomingIds.has(s.itemId))
  const tail = current.slice(insertAt).filter((s) => !incomingIds.has(s.itemId))
  const activeId = currentIdx >= 0 ? current[currentIdx]?.itemId : undefined
  const filteredIncoming = activeId ? incoming.filter((s) => s.itemId !== activeId) : [...incoming]
  return [...head, ...filteredIncoming, ...tail]
}

const stateNames: Record<AudioStateEvent['state'], string> = {
  idle: '待机', playing: '播放中', paused: '已暂停', ended: '已结束', error: '异常'
}

export function audioStateLabel(state: AudioStateEvent['state'], locale: AppLocale, liveLabel = 'LIVE'): string {
  if (locale === 'zh') return stateNames[state]
  return state === 'playing' ? liveLabel : state.toUpperCase()
}

export function formatReplayGainLabel(
  slice: PlaybackSlice | null | undefined,
  mode: ReplayGainMode,
  locale: AppLocale = 'en'
): string {
  if (mode === 'off') return locale === 'zh' ? '关' : 'OFF'
  if (!slice) return locale === 'zh' ? '无曲目' : 'NO TRACK'
  const db =
    mode === 'album'
      ? (slice.replayGainAlbumDb ?? slice.replayGainTrackDb)
      : (slice.replayGainTrackDb ?? slice.replayGainAlbumDb)
  if (typeof db !== 'number' || !Number.isFinite(db)) return locale === 'zh' ? '无标签' : 'NO TAG'
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`
}
