export const DEFAULT_PIXEL_BUDGET = 40_000_000

/**
 * Pure LRU pixel-budget cache tracker used by PhotoPool and unit-tested without DOM Image elements.
 */
export class PhotoCacheIndex {
  private entries = new Map<string, number>()
  private budget: number
  private totalPixels = 0

  constructor(budget = DEFAULT_PIXEL_BUDGET) {
    this.budget = Math.max(1, budget)
  }

  has(url: string): boolean {
    return this.entries.has(url)
  }

  size(): number {
    return this.entries.size
  }

  usedPixels(): number {
    return this.totalPixels
  }

  touch(url: string): boolean {
    const px = this.entries.get(url)
    if (px === undefined) return false
    this.entries.delete(url)
    this.entries.set(url, px)
    return true
  }

  record(url: string, pixels: number): string[] {
    const safePixels = Math.max(1, Math.floor(pixels))
    const prev = this.entries.get(url)
    if (prev !== undefined) {
      this.totalPixels -= prev
      this.entries.delete(url)
    }
    this.entries.set(url, safePixels)
    this.totalPixels += safePixels

    const evicted: string[] = []
    for (const [key, px] of this.entries) {
      if (this.totalPixels <= this.budget || this.entries.size <= 1) break
      if (key === url) continue
      this.entries.delete(key)
      this.totalPixels -= px
      evicted.push(key)
    }
    return evicted
  }

  evictOutside(keepUrls: Set<string>): string[] {
    const evicted: string[] = []
    for (const [key, px] of this.entries) {
      if (!keepUrls.has(key)) {
        this.entries.delete(key)
        this.totalPixels -= px
        evicted.push(key)
      }
    }
    return evicted
  }

  clear(): string[] {
    const keys = Array.from(this.entries.keys())
    this.entries.clear()
    this.totalPixels = 0
    return keys
  }
}

export interface LoadedImageRecord {
  url: string
  img: HTMLImageElement
  width: number
  height: number
}

export class PhotoPool {
  private indexCache: PhotoCacheIndex
  private elements = new Map<string, HTMLImageElement>()
  private inflight = new Map<string, Promise<LoadedImageRecord | null>>()
  private generation = 0

  constructor(pixelBudget = DEFAULT_PIXEL_BUDGET) {
    this.indexCache = new PhotoCacheIndex(pixelBudget)
  }

  syncBatch(urls: string[]): void {
    this.generation++
    this.inflight.clear()
    const keep = new Set(urls.filter(Boolean))
    const dropped = this.indexCache.evictOutside(keep)
    for (const url of dropped) {
      this.releaseElement(url)
    }
    for (const url of Array.from(this.elements.keys())) {
      if (!keep.has(url)) {
        this.releaseElement(url)
      }
    }
  }

  getCached(url: string): HTMLImageElement | null {
    if (!url) return null
    const img = this.elements.get(url)
    if (img && img.complete && img.naturalWidth > 0) {
      this.indexCache.touch(url)
      return img
    }
    return null
  }

  async load(url: string): Promise<LoadedImageRecord | null> {
    if (!url) return null
    const ready = this.getCached(url)
    if (ready) {
      return {
        url,
        img: ready,
        width: ready.naturalWidth,
        height: ready.naturalHeight
      }
    }

    const pending = this.inflight.get(url)
    if (pending) return pending

    const gen = this.generation
    const promise = new Promise<LoadedImageRecord | null>((resolve) => {
      const img = new Image()
      if (!/^(blob:|data:)/i.test(url)) {
        img.crossOrigin = 'anonymous'
      }
      img.decoding = 'async'

      const finish = (ok: boolean) => {
        this.inflight.delete(url)
        if (!ok || gen !== this.generation || img.naturalWidth <= 0) {
          img.src = ''
          resolve(null)
          return
        }
        this.elements.set(url, img)
        const evicted = this.indexCache.record(url, img.naturalWidth * img.naturalHeight)
        for (const stale of evicted) {
          this.releaseElement(stale)
        }
        resolve({
          url,
          img,
          width: img.naturalWidth,
          height: img.naturalHeight
        })
      }

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(
            () => finish(true),
            () => finish(img.naturalWidth > 0)
          )
        } else {
          finish(true)
        }
      }
      img.onerror = () => finish(false)
      img.src = url
    })

    this.inflight.set(url, promise)
    return promise
  }

  preloadAdjacent(urls: string[], centerIndex: number): void {
    for (const offset of [-1, 1]) {
      const target = urls[centerIndex + offset]
      if (target) {
        void this.load(target)
      }
    }
  }

  private releaseElement(url: string): void {
    const img = this.elements.get(url)
    if (img) {
      img.onload = null
      img.onerror = null
      img.src = ''
      this.elements.delete(url)
    }
  }

  dispose(): void {
    this.generation++
    for (const url of Array.from(this.elements.keys())) {
      this.releaseElement(url)
    }
    this.inflight.clear()
    this.indexCache.clear()
  }
}
