import efBrightUrl from './luts/ef-nm-01-bright.png?url'
import efCoolUrl from './luts/ef-nm-02-cool.png?url'
import efRefreshingUrl from './luts/ef-nm-03-refreshing.png?url'
import efDarkUrl from './luts/ef-nm-04-dark.png?url'
import efMonochromeUrl from './luts/ef-nm-05-monochrome.png?url'
import efSpringUrl from './luts/ef-nm-06-spring.png?url'
import efThespianUrl from './luts/ef-nm-07-thespian.png?url'
import efTealOrangeUrl from './luts/ef-nm-08-teal-orange.png?url'
import efBlackGoldUrl from './luts/ef-sp-01-black-gold.png?url'
import efWarmUrl from './luts/ef-sp-02-warm.png?url'
import efPaleUrl from './luts/ef-sp-03-pale.png?url'
import efFilmStockUrl from './luts/ef-sp-04-film-stock.png?url'
import efHuesOfHopeUrl from './luts/ef-sp-05-hues-of-hope.png?url'
import efSanguineRecallUrl from './luts/ef-sp-06-sanguine-recall.png?url'
import efWulingUrl from './luts/ef-sp-07-wuling.png?url'
import efGoldenSunsetUrl from './luts/ef-sp-08-golden-sunset.png?url'
import { drawGradedRegion } from './grading.ts'
import {
  LUT_SIZE,
  LUT_STRIP_HEIGHT,
  LUT_STRIP_WIDTH,
  type Lut3DData
} from './lut3d.ts'
import type { EditPreset, EditRecipe } from './types.ts'

export const LUT_ASSET_URLS: Partial<Record<EditPreset, string>> = {
  'ef-bright': efBrightUrl,
  'ef-cool': efCoolUrl,
  'ef-refreshing': efRefreshingUrl,
  'ef-dark': efDarkUrl,
  'ef-monochrome': efMonochromeUrl,
  'ef-spring': efSpringUrl,
  'ef-thespian': efThespianUrl,
  'ef-teal-orange': efTealOrangeUrl,
  'ef-black-gold': efBlackGoldUrl,
  'ef-warm': efWarmUrl,
  'ef-pale': efPaleUrl,
  'ef-film-stock': efFilmStockUrl,
  'ef-hues-of-hope': efHuesOfHopeUrl,
  'ef-sanguine-recall': efSanguineRecallUrl,
  'ef-wuling': efWulingUrl,
  'ef-golden-sunset': efGoldenSunsetUrl
}

export interface LoadedLutAsset {
  preset: EditPreset
  url: string
  image: HTMLImageElement
  lutData: Lut3DData
}

const resolvedCache = new Map<EditPreset, LoadedLutAsset>()
const inflightCache = new Map<EditPreset, Promise<LoadedLutAsset | null>>()

export function getCachedLutAsset(preset: EditPreset): LoadedLutAsset | null {
  return resolvedCache.get(preset) ?? null
}

function decodeLutImagePixels(img: HTMLImageElement): Lut3DData | null {
  const w = img.naturalWidth || img.width
  const h = img.naturalHeight || img.height
  if (w !== LUT_STRIP_WIDTH || h !== LUT_STRIP_HEIGHT) return null

  const canvas = document.createElement('canvas')
  canvas.width = LUT_STRIP_WIDTH
  canvas.height = LUT_STRIP_HEIGHT
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null

  ctx.drawImage(img, 0, 0, LUT_STRIP_WIDTH, LUT_STRIP_HEIGHT)
  const data = ctx.getImageData(0, 0, LUT_STRIP_WIDTH, LUT_STRIP_HEIGHT).data
  return { size: LUT_SIZE, data }
}

/**
 * Loads and decodes an Endfield 1024x32 PNG 3D LUT once per session, caching both
 * the HTMLImageElement (for WebGL texImage2D) and decoded RGBA strip (for CPU export).
 */
export function loadLutAsset(preset: EditPreset): Promise<LoadedLutAsset | null> {
  const cached = resolvedCache.get(preset)
  if (cached) return Promise.resolve(cached)

  const pending = inflightCache.get(preset)
  if (pending) return pending

  const url = LUT_ASSET_URLS[preset]
  if (!url || typeof Image === 'undefined') return Promise.resolve(null)

  const task = new Promise<LoadedLutAsset | null>((resolve) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      const lutData = decodeLutImagePixels(img)
      if (!lutData) {
        inflightCache.delete(preset)
        resolve(null)
        return
      }
      const asset: LoadedLutAsset = { preset, url, image: img, lutData }
      resolvedCache.set(preset, asset)
      inflightCache.delete(preset)
      resolve(asset)
    }
    img.onerror = () => {
      inflightCache.delete(preset)
      resolve(null)
    }
    img.src = url
  })

  inflightCache.set(preset, task)
  return task
}

/**
 * Crop in the same oriented space as the main stage and print, then grade.
 */
export function renderLutThumbnailDataUrl(
  sourceImg: HTMLImageElement,
  recipe: EditRecipe,
  lut: Lut3DData | null
): string {
  const thumbW = 88
  const thumbH = 72
  const nw = sourceImg.naturalWidth || sourceImg.width
  const nh = sourceImg.naturalHeight || sourceImg.height
  if (nw <= 0 || nh <= 0) return ''

  const canvas = document.createElement('canvas')
  canvas.width = thumbW
  canvas.height = thumbH
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return ''

  const turned = recipe.rotation === 90 || recipe.rotation === 270
  const rw = turned ? nh : nw, rh = turned ? nw : nh
  const crop = recipe.crop
  const scale = Math.max(thumbW / (rw * crop.w), thumbH / (rh * crop.h))
  const w = thumbW / scale, h = thumbH / scale
  const x = rw * (crop.x + crop.w / 2) - w / 2
  const y = rh * (crop.y + crop.h / 2) - h / 2

  try {
    drawGradedRegion(ctx, sourceImg, { sourceW: nw, sourceH: nh, x, y, w, h }, recipe, lut)
    return canvas.toDataURL('image/png')
  } catch {
    return ''
  } finally {
    canvas.width = canvas.height = 0
  }
}
