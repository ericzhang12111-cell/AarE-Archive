import type { PhotoViewItem } from './types.ts'

export type SlideshowTransition = 'kenburns' | 'crossfade' | 'cut'

export interface SlideshowConfig {
  intervalSec: number
  transition: SlideshowTransition
  loop: boolean
  shuffle: boolean
  syncAudio: boolean
  hideChrome: boolean
  fullscreen: boolean
}

export const SLIDESHOW_STORAGE_KEY = 'rhine.stage1.slideshow.v1'
export const SLIDESHOW_INTERVAL_PRESETS = [4, 6, 10, 15] as const

export const DEFAULT_SLIDESHOW_CONFIG: SlideshowConfig = {
  intervalSec: 6,
  transition: 'kenburns',
  loop: true,
  shuffle: false,
  syncAudio: true,
  hideChrome: true,
  fullscreen: true
}

export function sanitizeSlideshowConfig(raw: unknown): SlideshowConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SLIDESHOW_CONFIG }
  const r = raw as Record<string, unknown>
  const intervalRaw = typeof r.intervalSec === 'number' && Number.isFinite(r.intervalSec)
    ? Math.round(r.intervalSec)
    : DEFAULT_SLIDESHOW_CONFIG.intervalSec
  const intervalSec = Math.min(30, Math.max(2, intervalRaw))
  const transition: SlideshowTransition =
    r.transition === 'kenburns' || r.transition === 'crossfade' || r.transition === 'cut'
      ? r.transition
      : DEFAULT_SLIDESHOW_CONFIG.transition
  return {
    intervalSec,
    transition,
    loop: typeof r.loop === 'boolean' ? r.loop : DEFAULT_SLIDESHOW_CONFIG.loop,
    shuffle: typeof r.shuffle === 'boolean' ? r.shuffle : DEFAULT_SLIDESHOW_CONFIG.shuffle,
    syncAudio: typeof r.syncAudio === 'boolean' ? r.syncAudio : DEFAULT_SLIDESHOW_CONFIG.syncAudio,
    hideChrome: typeof r.hideChrome === 'boolean' ? r.hideChrome : DEFAULT_SLIDESHOW_CONFIG.hideChrome,
    fullscreen: typeof r.fullscreen === 'boolean' ? r.fullscreen : DEFAULT_SLIDESHOW_CONFIG.fullscreen
  }
}

export function loadSlideshowConfig(storage?: Pick<Storage, 'getItem'> | null): SlideshowConfig {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return { ...DEFAULT_SLIDESHOW_CONFIG }
  try {
    const raw = store.getItem(SLIDESHOW_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SLIDESHOW_CONFIG }
    return sanitizeSlideshowConfig(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_SLIDESHOW_CONFIG }
  }
}

export function saveSlideshowConfig(
  cfg: SlideshowConfig,
  storage?: Pick<Storage, 'setItem'> | null
): SlideshowConfig {
  const clean = sanitizeSlideshowConfig(cfg)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(SLIDESHOW_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export function collectPhotoIndices(
  items: readonly Pick<PhotoViewItem, 'kind' | 'online'>[]
): number[] {
  const indices: number[] = []
  for (let i = 0; i < items.length; i++) {
    if (items[i].kind === 'photo' && items[i].online) {
      indices.push(i)
    }
  }
  return indices
}

export function computeNextSlideIndex(
  photoIndices: readonly number[],
  currentIndex: number,
  opts: { loop: boolean; shuffle: boolean; rng?: () => number }
): number | null {
  if (photoIndices.length === 0) return null
  if (photoIndices.length === 1) {
    if (photoIndices[0] === currentIndex && !opts.loop) return null
    return photoIndices[0]
  }
  if (opts.shuffle) {
    const pool = photoIndices.filter((idx) => idx !== currentIndex)
    if (pool.length === 0) return photoIndices[0]
    const rng = opts.rng ?? Math.random
    const pick = Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)))
    return pool[pick]
  }
  const pos = photoIndices.indexOf(currentIndex)
  if (pos < 0) return photoIndices[0]
  if (pos + 1 < photoIndices.length) return photoIndices[pos + 1]
  return opts.loop ? photoIndices[0] : null
}

export function computePrevSlideIndex(
  photoIndices: readonly number[],
  currentIndex: number,
  loop: boolean
): number | null {
  if (photoIndices.length === 0) return null
  if (photoIndices.length === 1) return photoIndices[0]
  const pos = photoIndices.indexOf(currentIndex)
  if (pos < 0) return photoIndices[photoIndices.length - 1]
  if (pos > 0) return photoIndices[pos - 1]
  return loop ? photoIndices[photoIndices.length - 1] : photoIndices[0]
}

export function computeSlideProgress(elapsedMs: number, intervalSec: number): number {
  const totalMs = Math.max(1000, intervalSec * 1000)
  return Math.min(1, Math.max(0, elapsedMs / totalMs))
}
