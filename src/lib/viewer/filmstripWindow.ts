import type { PhotoViewItem } from './types.ts'

export const FILM_ITEM_WIDTH = 64
export const FILM_ITEM_GAP = 8
export const FILM_STRIDE = FILM_ITEM_WIDTH + FILM_ITEM_GAP

export interface FilmstripWindow {
  start: number
  end: number
  totalWidth: number
}

export function computeFilmstripWindow(
  total: number,
  scrollLeft: number,
  viewportWidth: number,
  activeIndex: number,
  overscan = 10
): FilmstripWindow {
  if (total <= 0) {
    return { start: 0, end: 0, totalWidth: 0 }
  }
  const totalWidth = total * FILM_STRIDE - FILM_ITEM_GAP
  const safeActive = Math.max(0, Math.min(total - 1, activeIndex))
  const safeOverscan = Math.max(0, Math.floor(overscan))

  if (viewportWidth <= 0) {
    const start = Math.max(0, safeActive - safeOverscan)
    const end = Math.min(total, safeActive + safeOverscan + 1)
    return { start, end, totalWidth }
  }

  const safeScroll = Math.max(0, scrollLeft)
  const firstVisible = Math.floor(safeScroll / FILM_STRIDE)
  const visibleCount = Math.max(1, Math.ceil(viewportWidth / FILM_STRIDE))
  const start = Math.max(0, firstVisible - safeOverscan)
  const end = Math.min(total, firstVisible + visibleCount + safeOverscan + 1)
  return { start, end, totalWidth }
}

const NON_EXIF_MIMES = new Set([
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif'
])

export function shouldReadExif(item: PhotoViewItem | null, showInfo: boolean): boolean {
  if (!showInfo || !item || item.kind !== 'photo' || !item.online || !item.url) {
    return false
  }
  const mime = item.mime?.toLowerCase().trim()
  if (mime && NON_EXIF_MIMES.has(mime)) {
    return false
  }
  if (/\.(png|webp|gif|bmp|avif)(?:[?#].*)?$/i.test(item.url)) {
    return false
  }
  return true
}

export function computeWheelScrollDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  viewportWidth: number
): number {
  const unit = deltaMode === 1 ? 32 : deltaMode === 2 ? Math.max(240, viewportWidth) : 1
  const primary = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX
  return primary * unit * 1.35
}

export function computeFilmstripScrollTarget(
  index: number,
  totalWidth: number,
  viewportWidth: number,
  paddingX = 48
): number {
  if (totalWidth <= 0) return 0
  const innerW = Math.max(0, viewportWidth - paddingX)
  const maxScroll = Math.max(0, totalWidth - innerW)
  return Math.max(0, Math.min(maxScroll, index * FILM_STRIDE + FILM_ITEM_WIDTH / 2 - innerW / 2))
}

export function shouldFilmstripScrollInstant(opts: {
  isRemount: boolean
  prevIndex: number
  nextIndex: number
  currentScrollLeft: number
  targetScrollLeft: number
  viewportWidth: number
}): boolean {
  if (opts.isRemount || opts.prevIndex < 0) return true
  if (Math.abs(opts.nextIndex - opts.prevIndex) > 6) return true
  const maxSmoothDist = Math.max(240, opts.viewportWidth * 1.15)
  return Math.abs(opts.targetScrollLeft - opts.currentScrollLeft) > maxSmoothDist
}
