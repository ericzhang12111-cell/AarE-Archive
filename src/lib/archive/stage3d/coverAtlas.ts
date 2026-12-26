import * as THREE from 'three'
import type { CaseSummary } from '../../../shared/ipc.ts'

export const ATLAS_COLS = 10
export const ATLAS_ROWS = 10
export const ATLAS_TILES = ATLAS_COLS * ATLAS_ROWS
export const SHARP_TILE_PX = 384
export const SHARP_TILE_HI_PX = 512
export const INSPECT_COVER_PX = 1024
export const BLUR_TILE_PX = 96
const MAX_CONCURRENT_COVERS = 4

export interface CoverAtlasOptions {
  maxTextureSize?: number
  maxAnisotropy?: number
  renderer?: THREE.WebGLRenderer
}

export function resolveSharpTilePx(maxTextureSize: number): number {
  const hardware = Math.max(1, Math.floor(maxTextureSize / ATLAS_COLS))
  return hardware >= SHARP_TILE_HI_PX ? SHARP_TILE_HI_PX : Math.min(SHARP_TILE_PX, hardware)
}

export function atlasSize(count: number) {
  const tiles = Math.max(1, Math.min(ATLAS_TILES, count))
  const cols = Math.ceil(Math.sqrt(tiles))
  return { cols, rows: Math.ceil(tiles / cols) }
}

export function resolveInspectCoverUrl(coverUrl: string): string {
  const trimmed = coverUrl.trim()
  if (!trimmed) return ''
  if (!trimmed.includes('/thumb/')) return trimmed
  if (/([?&])w=\d+/i.test(trimmed)) {
    return trimmed.replace(/([?&])w=\d+/i, '$1w=1600')
  }
  return trimmed.includes('?') ? `${trimmed}&w=1600` : `${trimmed}?w=1600`
}

export interface CoverAtlasAssignment {
  caseTileMap: Map<string, number>
  urlTileMap: Map<string, number>
  representatives: Array<{ tileIdx: number; summary: CaseSummary }>
}

export function assignCoverAtlasTiles(
  cases: CaseSummary[],
  maxTiles = ATLAS_TILES
): CoverAtlasAssignment {
  const caseTileMap = new Map<string, number>()
  const urlTileMap = new Map<string, number>()
  const representatives: Array<{ tileIdx: number; summary: CaseSummary }> = []
  let nextFree = 0

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]
    const onlineUrl = c.coverUrl && c.online ? c.coverUrl : ''
    if (onlineUrl) {
      const existing = urlTileMap.get(onlineUrl)
      if (existing !== undefined) {
        caseTileMap.set(c.caseId, existing)
        continue
      }
      if (nextFree < maxTiles) {
        const tileIdx = nextFree++
        urlTileMap.set(onlineUrl, tileIdx)
        caseTileMap.set(c.caseId, tileIdx)
        representatives.push({ tileIdx, summary: c })
      } else {
        caseTileMap.set(c.caseId, i % maxTiles)
      }
    } else if (nextFree < maxTiles) {
      const tileIdx = nextFree++
      caseTileMap.set(c.caseId, tileIdx)
      representatives.push({ tileIdx, summary: c })
    } else {
      caseTileMap.set(c.caseId, i % maxTiles)
    }
  }

  return { caseTileMap, urlTileMap, representatives }
}

export interface CoverAtlasHandle {
  readonly tilePx: number
  sharpTexture: THREE.CanvasTexture
  blurTexture: THREE.CanvasTexture
  syncCases: (cases: CaseSummary[]) => void
  tileForCase: (summary: CaseSummary, fallbackIndex: number) => number
  tileUv: (tileIndex: number) => [number, number, number, number]
  copyTileToCanvas: (
    tileIndex: number,
    targetCtx: CanvasRenderingContext2D,
    targetSize: number
  ) => void
  dispose: () => void
}

const KIND_PALETTES: Record<CaseSummary['kind'], [string, string, string]> = {
  audio: ['#2b2724', '#e8e2d8', '#ff7a01'],
  photo: ['#e8e5dc', '#232420', '#ff7a01'],
  video: ['#1d2024', '#dce2e6', '#ff7a01'],
  mixed: ['#2b241f', '#f0e7db', '#ff7a01'],
  artbook: ['#dad7ce', '#1e201b', '#ff7a01']
}

function drawProceduralPlate(
  ctx: CanvasRenderingContext2D,
  summary: CaseSummary,
  idx: number,
  x: number,
  y: number,
  size: number
): void {
  const [bg, fg, acc] = KIND_PALETTES[summary.kind] ?? KIND_PALETTES.mixed
  const pad = size * 0.09

  ctx.save()
  ctx.translate(x, y)
  ctx.beginPath()
  ctx.rect(0, 0, size, size)
  ctx.clip()

  ctx.fillStyle = bg
  ctx.fillRect(0, 0, size, size)

  if (summary.kind === 'audio') {
    const bars = 16
    const span = size - pad * 2
    const bw = span / bars
    for (let b = 0; b < bars; b++) {
      const h = span * (0.14 + Math.abs(Math.sin((b + 1) * 0.55 + idx)) * 0.45)
      ctx.fillStyle = b === idx % bars ? acc : fg
      ctx.globalAlpha = b % 2 === 0 ? 0.85 : 0.48
      ctx.fillRect(pad + b * bw + 1, size * 0.72 - h, bw - 2, h)
    }
  } else if (summary.kind === 'video') {
    ctx.strokeStyle = fg
    ctx.globalAlpha = 0.28
    ctx.lineWidth = Math.max(2, size * 0.008)
    ctx.strokeRect(pad, size * 0.25, size - pad * 2, size * 0.44)
    ctx.globalAlpha = 0.92
    ctx.fillStyle = acc
    ctx.fillRect(pad + size * 0.024, size * 0.25 + size * 0.024, size * 0.14, size * 0.04)
  } else {
    // Swiss grid matrix for photo/mixed/artbook
    const cols = 4
    const rows = 4
    const gridW = size - pad * 2.2
    const cell = gridW / cols
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const hash = (idx * 11 + r * 5 + c * 9) % 8
        ctx.fillStyle = hash === 0 ? acc : fg
        ctx.globalAlpha = hash === 0 ? 0.95 : hash < 4 ? 0.6 : 0.16
        ctx.fillRect(pad * 1.1 + c * cell + 2, pad * 1.6 + r * cell + 2, cell - 4, cell - 4)
      }
    }
  }

  ctx.globalAlpha = summary.online ? 0.92 : 0.48
  ctx.fillStyle = fg
  ctx.font = `700 ${Math.round(size * 0.058)}px monospace`
  ctx.fillText(summary.archiveNo.slice(0, 12), pad, pad + size * 0.05)

  ctx.globalAlpha = summary.online ? 0.8 : 0.42
  ctx.font = `600 ${Math.round(size * 0.052)}px sans-serif`
  ctx.fillText(summary.title.slice(0, 18), pad, size - pad * 0.62)

  ctx.restore()
}

export function createCoverAtlas(
  onTextureUpdated: () => void,
  options?: CoverAtlasOptions
): CoverAtlasHandle {
  // Large resident shelves use 384 px tiles. A separate texture supplies the
  // selected 1600 px preview, so shelf population need not determine close-up detail.
  const tilePx = Math.min(SHARP_TILE_PX, resolveSharpTilePx(options?.maxTextureSize ?? 4096))
  let cols = 1
  let rows = 1

  const sharpCanvas = document.createElement('canvas')
  sharpCanvas.width = tilePx
  sharpCanvas.height = tilePx
  const sharpCtx = sharpCanvas.getContext('2d')!
  sharpCtx.imageSmoothingEnabled = true
  sharpCtx.imageSmoothingQuality = 'high'

  const blurCanvas = document.createElement('canvas')
  blurCanvas.width = BLUR_TILE_PX
  blurCanvas.height = BLUR_TILE_PX
  const blurCtx = blurCanvas.getContext('2d')!

  const sharpTexture = new THREE.CanvasTexture(sharpCanvas)
  sharpTexture.colorSpace = THREE.NoColorSpace
  sharpTexture.minFilter = THREE.LinearMipmapLinearFilter
  sharpTexture.magFilter = THREE.LinearFilter
  sharpTexture.generateMipmaps = true
  sharpTexture.flipY = false
  sharpTexture.anisotropy = Math.max(1, Math.min(16, options?.maxAnisotropy ?? 1))

  const blurTexture = new THREE.CanvasTexture(blurCanvas)
  blurTexture.colorSpace = THREE.NoColorSpace
  blurTexture.minFilter = THREE.LinearFilter
  blurTexture.magFilter = THREE.LinearFilter
  blurTexture.generateMipmaps = false
  blurTexture.flipY = false

  const loadedUrls = new Array<string>(ATLAS_TILES).fill('')
  const dirty = new Set<number>()
  // CPU-only wrappers reference the source canvases without a second GPU copy.
  const sharpSource = new THREE.CanvasTexture(sharpCanvas)
  const blurSource = new THREE.CanvasTexture(blurCanvas)
  const region = new THREE.Box2()
  let requests = new AbortController()
  let caseTileMap = new Map<string, number>()
  let urlTileMap = new Map<string, number>()
  let batchGen = 0
  let disposed = false
  let pendingQueue: Array<{ tileIdx: number; url: string; gen: number }> = []
  let activeWorkers = 0
  let flushTimer: number | null = null

  function uploadTiles(renderer: THREE.WebGLRenderer, source: THREE.Texture, target: THREE.Texture, size: number) {
    let remaining = dirty.size
    try {
      for (const tile of dirty) {
        region.min.set((tile % cols) * size, Math.floor(tile / cols) * size)
        region.max.copy(region.min).addScalar(size)
        // Rebuild the mip chain exactly once, at the end of the batch.
        target.mipmapsAutoUpdate = --remaining === 0
        renderer.copyTextureToTexture(source, target, region, region.min)
      }
    } finally {
      target.mipmapsAutoUpdate = true
    }
  }

  const flushTextureUploads = () => {
    if (flushTimer !== null) {
      window.clearTimeout(flushTimer)
      flushTimer = null
    }
    if (disposed || !dirty.size) return
    const renderer = options?.renderer
    if (renderer && !renderer.getContext().isContextLost() && dirty.size < cols * rows * 0.6) {
      uploadTiles(renderer, sharpSource, sharpTexture, tilePx)
      uploadTiles(renderer, blurSource, blurTexture, BLUR_TILE_PX)
    } else {
      sharpTexture.needsUpdate = true
      blurTexture.needsUpdate = true
    }
    dirty.clear()
    onTextureUpdated()
  }

  const scheduleTextureFlush = () => {
    if (disposed || flushTimer !== null) return
    flushTimer = window.setTimeout(flushTextureUploads, 96)
  }

  const paintSquareSource = (
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    tileIdx: number,
    targetUrl: string
  ) => {
    const col = tileIdx % cols
    const row = Math.floor(tileIdx / cols)
    const sx = col * tilePx
    const sy = row * tilePx
    const minSide = Math.min(srcW, srcH)
    const srcX = (srcW - minSide) * 0.5
    const srcY = (srcH - minSide) * 0.5
    sharpCtx.drawImage(source, srcX, srcY, minSide, minSide, sx, sy, tilePx, tilePx)
    updateBlurTile(tileIdx)
    loadedUrls[tileIdx] = targetUrl
    dirty.add(tileIdx)
    if (activeWorkers <= 1 && pendingQueue.length === 0) {
      flushTextureUploads()
    } else {
      scheduleTextureFlush()
    }
  }

  const loadViaImageElement = (tileIdx: number, url: string, gen: number): Promise<void> =>
    new Promise((resolve) => {
      const img = new Image()
      if (!/^(blob:|data:)/i.test(url)) {
        img.crossOrigin = 'anonymous'
      }
      img.decoding = 'async'
      img.onload = () => {
        if (!disposed && gen === batchGen && img.naturalWidth > 0) {
          paintSquareSource(img, img.naturalWidth, img.naturalHeight, tileIdx, url)
        }
        resolve()
      }
      img.onerror = () => resolve()
      img.src = url
    })

  const processCoverTask = async (task: { tileIdx: number; url: string; gen: number }): Promise<void> => {
    if (disposed || task.gen !== batchGen) return
    if (typeof fetch === 'function' && typeof createImageBitmap === 'function' && !/^data:image\/svg/i.test(task.url)) {
      try {
        const res = await fetch(task.url, { signal: requests.signal })
        if (!res.ok || disposed || task.gen !== batchGen) return
        const blob = await res.blob()
        if (disposed || task.gen !== batchGen) return
        const bitmap = await createImageBitmap(blob)
        try {
          if (!disposed && task.gen === batchGen && bitmap.width > 0) {
            paintSquareSource(bitmap, bitmap.width, bitmap.height, task.tileIdx, task.url)
          }
        } finally {
          bitmap.close()
        }
        return
      } catch {
        // Fallback to HTMLImageElement if fetch/createImageBitmap rejects a scheme or format
      }
    }
    if (!disposed && task.gen === batchGen) {
      await loadViaImageElement(task.tileIdx, task.url, task.gen)
    }
  }

  const pumpQueue = () => {
    while (!disposed && activeWorkers < MAX_CONCURRENT_COVERS && pendingQueue.length > 0) {
      const next = pendingQueue.shift()!
      if (next.gen !== batchGen) continue
      activeWorkers++
      void processCoverTask(next).finally(() => {
        activeWorkers--
        pumpQueue()
      })
    }
  }

  const updateBlurTile = (tileIdx: number) => {
    const col = tileIdx % cols
    const row = Math.floor(tileIdx / cols)
    const sx = col * tilePx
    const sy = row * tilePx
    const dx = col * BLUR_TILE_PX
    const dy = row * BLUR_TILE_PX

    blurCtx.save()
    blurCtx.beginPath()
    blurCtx.rect(dx, dy, BLUR_TILE_PX, BLUR_TILE_PX)
    blurCtx.clip()
    blurCtx.filter = 'blur(8px)'
    blurCtx.drawImage(
      sharpCanvas,
      sx,
      sy,
      tilePx,
      tilePx,
      dx - 8,
      dy - 8,
      BLUR_TILE_PX + 16,
      BLUR_TILE_PX + 16
    )
    blurCtx.restore()
  }

  const syncCases = (cases: CaseSummary[]) => {
    batchGen++
    const gen = batchGen
    requests.abort()
    requests = new AbortController()
    pendingQueue = []
    const assignment = assignCoverAtlasTiles(cases, ATLAS_TILES)
    caseTileMap = assignment.caseTileMap
    urlTileMap = assignment.urlTileMap
    const next = atlasSize(assignment.representatives.length)
    const resize = next.cols !== cols || next.rows !== rows
    if (resize) {
      cols = next.cols
      rows = next.rows
      sharpTexture.dispose()
      blurTexture.dispose()
      sharpCanvas.width = cols * tilePx
      sharpCanvas.height = rows * tilePx
      sharpCtx.imageSmoothingQuality = 'high'
      blurCanvas.width = cols * BLUR_TILE_PX
      blurCanvas.height = rows * BLUR_TILE_PX
      loadedUrls.fill('')
      dirty.clear()
    }

    for (const { tileIdx, summary: c } of assignment.representatives) {
      const col = tileIdx % cols
      const row = Math.floor(tileIdx / cols)
      const sx = col * tilePx
      const sy = row * tilePx

      const cover = c.online ? c.coverUrl : null
      const plate = `__proc_${c.caseId}_${c.online}_${c.title}_${c.kind}`
      if (loadedUrls[tileIdx] !== (cover ?? plate)) {
        drawProceduralPlate(sharpCtx, c, tileIdx, sx, sy, tilePx)
        updateBlurTile(tileIdx)
        dirty.add(tileIdx)
        loadedUrls[tileIdx] = cover ? `__pending_${cover}` : plate
      }

      if (c.coverUrl && c.online) {
        const targetUrl = c.coverUrl
        if (loadedUrls[tileIdx] === targetUrl) continue
        pendingQueue.push({ tileIdx, url: targetUrl, gen })
      }
    }

    if (dirty.size || resize) {
      sharpTexture.needsUpdate = true
      blurTexture.needsUpdate = true
      dirty.clear()
    }
    pumpQueue()
  }

  return {
    tilePx,
    sharpTexture,
    blurTexture,
    syncCases,
    tileForCase: (summary: CaseSummary, fallbackIndex: number): number => {
      const byCase = caseTileMap.get(summary.caseId)
      if (byCase !== undefined) return byCase
      if (summary.coverUrl && summary.online) {
        const byUrl = urlTileMap.get(summary.coverUrl)
        if (byUrl !== undefined) return byUrl
      }
      return ((fallbackIndex % ATLAS_TILES) + ATLAS_TILES) % ATLAS_TILES
    },
    tileUv: (tileIndex: number): [number, number, number, number] => {
      const idx = ((tileIndex % ATLAS_TILES) + ATLAS_TILES) % ATLAS_TILES
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const uW = 1 / cols
      const vH = 1 / rows
      const padU = 1.5 / sharpCanvas.width
      const padV = 1.5 / sharpCanvas.height
      return [col * uW + padU, row * vH + padV, uW - padU * 2, vH - padV * 2]
    },
    copyTileToCanvas: (
      tileIndex: number,
      targetCtx: CanvasRenderingContext2D,
      targetSize: number
    ) => {
      const idx = ((tileIndex % ATLAS_TILES) + ATLAS_TILES) % ATLAS_TILES
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const sx = col * tilePx
      const sy = row * tilePx
      targetCtx.clearRect(0, 0, targetSize, targetSize)
      targetCtx.drawImage(sharpCanvas, sx, sy, tilePx, tilePx, 0, 0, targetSize, targetSize)
    },
    dispose: () => {
      disposed = true
      requests.abort()
      dirty.clear()
      sharpSource.dispose()
      blurSource.dispose()
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer)
        flushTimer = null
      }
      pendingQueue = []
      sharpTexture.dispose()
      blurTexture.dispose()
      sharpCanvas.width = 0
      sharpCanvas.height = 0
      blurCanvas.width = 0
      blurCanvas.height = 0
    }
  }
}
