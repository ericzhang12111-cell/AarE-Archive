import type { CropBox, EditPreset, EditRecipe, PresetGroup } from './types.ts'
import type { VignetteSpec } from './lut3d.ts'
import { areCurvesModified, cloneCurves } from './toneCurve.ts'

export interface CropAspectPresetDef {
  id: string
  label: string
  /** Numeric w/h aspect ratio (`null` = free, `'original'` = match current image aspect). */
  ratio: number | 'original' | null
}

export const CROP_ASPECT_PRESETS: CropAspectPresetDef[] = [
  { id: 'free', label: 'FREE', ratio: null },
  { id: 'original', label: 'ORIG', ratio: 'original' },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '4:3', label: '4:3', ratio: 4 / 3 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 }
]

export interface PresetDef {
  id: EditPreset
  group: PresetGroup
  code?: string
  rarity?: 4 | 5
  label: string
  note: string
  brightness: number
  contrast: number
  saturate: number
  sepia: number
  hueRotate: number
  grayscale: number
  /** Exact 1024x32 (32^3) Unity 3D LUT filename inside `./luts/`. */
  lutFile?: string
  lutContribution?: number
  /** Exact Unity VolumeProfile Vignette override, when enabled in the game volume. */
  vignette?: VignetteSpec
  /** Optional built-in film grain amount (0..100). */
  presetGrain?: number
}

export interface RecipeToneParams {
  brightness: number
  contrast: number
  saturate: number
  sepia: number
  hueRotate: number
  grayscale: number
}

const UNITY_SNAPSHOT_VIGNETTE: VignetteSpec = {
  intensity: 0.4,
  smoothness: 0.843,
  roundness: 0.763
}

export const PRESETS: Record<EditPreset, PresetDef> = {
  original: {
    id: 'original',
    group: 'aare',
    label: 'ORIGINAL',
    note: 'Neutral reference sensor curve',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0
  },
  'swiss-mono': {
    id: 'swiss-mono',
    group: 'aare',
    label: 'SWISS MONO',
    note: 'Archival baryta silver-gelatin greyscale',
    brightness: 1.02,
    contrast: 1.18,
    saturate: 0,
    sepia: 0,
    hueRotate: 0,
    grayscale: 1
  },
  'warm-film': {
    id: 'warm-film',
    group: 'aare',
    label: 'WARM FILM',
    note: 'Amber tungsten emulsion stock',
    brightness: 1.03,
    contrast: 1.06,
    saturate: 1.12,
    sepia: 0.22,
    hueRotate: -4,
    grayscale: 0
  },
  'cold-lab': {
    id: 'cold-lab',
    group: 'aare',
    label: 'COLD LAB',
    note: 'Clinical fluorescent cyan balance',
    brightness: 0.99,
    contrast: 1.08,
    saturate: 0.92,
    sepia: 0,
    hueRotate: 8,
    grayscale: 0
  },
  'high-contrast': {
    id: 'high-contrast',
    group: 'aare',
    label: 'HIGH CONTRAST',
    note: 'Punchy print tonal separation',
    brightness: 1,
    contrast: 1.28,
    saturate: 1.08,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0
  },
  'ef-black-gold': {
    id: 'ef-black-gold',
    group: 'endfield-sp',
    code: 'SP-01',
    rarity: 5,
    label: 'BLACK & GOLD · 黑金',
    note: 'Obsidian crush & Endfield molten amber highlights',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-01-black-gold.png',
    lutContribution: 1
  },
  'ef-warm': {
    id: 'ef-warm',
    group: 'endfield-sp',
    code: 'SP-02',
    rarity: 5,
    label: 'WARM · 温暖',
    note: 'High-contrast sunlit stock & soft vignette',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-02-warm.png',
    lutContribution: 1,
    vignette: UNITY_SNAPSHOT_VIGNETTE
  },
  'ef-pale': {
    id: 'ef-pale',
    group: 'endfield-sp',
    code: 'SP-03',
    rarity: 5,
    label: 'PALE · 苍白',
    note: 'Cool twilight slate & optical vignette',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-03-pale.png',
    lutContribution: 1,
    vignette: UNITY_SNAPSHOT_VIGNETTE
  },
  'ef-film-stock': {
    id: 'ef-film-stock',
    group: 'endfield-sp',
    code: 'SP-04',
    rarity: 5,
    label: 'FILM STOCK · 胶片',
    note: 'Analog warm-brown halation & tonal roll-off',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-04-film-stock.png',
    lutContribution: 1
  },
  'ef-hues-of-hope': {
    id: 'ef-hues-of-hope',
    group: 'endfield-sp',
    code: 'SP-05',
    rarity: 5,
    label: 'HUES OF HOPE · 希望色彩',
    note: 'Silver monochrome with selective cerulean brilliance',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-05-hues-of-hope.png',
    lutContribution: 1
  },
  'ef-sanguine-recall': {
    id: 'ef-sanguine-recall',
    group: 'endfield-sp',
    code: 'SP-06',
    rarity: 5,
    label: 'SANGUINE RECALL · 血忆',
    note: 'Umbral monochrome with selective crimson luminance',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-06-sanguine-recall.png',
    lutContribution: 1
  },
  'ef-wuling': {
    id: 'ef-wuling',
    group: 'endfield-sp',
    code: 'SP-07',
    rarity: 5,
    label: 'WULING IMPRESSION · 武陵印象',
    note: 'Misty jade ink-wash & soft turquoise atmosphere',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-07-wuling.png',
    lutContribution: 1
  },
  'ef-golden-sunset': {
    id: 'ef-golden-sunset',
    group: 'endfield-sp',
    code: 'SP-08',
    rarity: 5,
    label: 'GOLDEN SUNSET · 金色黄昏',
    note: 'Warm dusk amber glow & crisp twilight cobalt',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-sp-08-golden-sunset.png',
    lutContribution: 1
  },
  'ef-bright': {
    id: 'ef-bright',
    group: 'endfield-nm',
    code: 'NM-01',
    rarity: 4,
    label: 'BRIGHT · 明亮',
    note: 'Lifted airy midtones & cheerful clarity',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-01-bright.png',
    lutContribution: 1
  },
  'ef-cool': {
    id: 'ef-cool',
    group: 'endfield-nm',
    code: 'NM-02',
    rarity: 4,
    label: 'COOL · 冷调',
    note: 'Deep sapphire shadows & cool azure balance',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-02-cool.png',
    lutContribution: 1
  },
  'ef-refreshing': {
    id: 'ef-refreshing',
    group: 'endfield-nm',
    code: 'NM-03',
    rarity: 4,
    label: 'REFRESHING · 清新',
    note: 'Crisp summer aquamarine & sunlit mint bloom',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-03-refreshing.png',
    lutContribution: 1
  },
  'ef-dark': {
    id: 'ef-dark',
    group: 'endfield-nm',
    code: 'NM-04',
    rarity: 4,
    label: 'DARK · 暗色',
    note: 'Low-key industrial crush & moody restraint',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-04-dark.png',
    lutContribution: 1
  },
  'ef-monochrome': {
    id: 'ef-monochrome',
    group: 'endfield-nm',
    code: 'NM-05',
    rarity: 4,
    label: 'MONOCHROME · 黑白',
    note: 'Terran documentary silver greyscale curve',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-05-monochrome.png',
    lutContribution: 1
  },
  'ef-spring': {
    id: 'ef-spring',
    group: 'endfield-nm',
    code: 'NM-06',
    rarity: 4,
    label: 'SPRING · 春',
    note: 'Verdant botanical glow & warm golden sun',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-06-spring.png',
    lutContribution: 1
  },
  'ef-thespian': {
    id: 'ef-thespian',
    group: 'endfield-nm',
    code: 'NM-07',
    rarity: 4,
    label: 'THESPIAN · 文艺',
    note: 'Dramatic olive shadows & poetic spotlight highlights',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-07-thespian.png',
    lutContribution: 1
  },
  'ef-teal-orange': {
    id: 'ef-teal-orange',
    group: 'endfield-nm',
    code: 'NM-08',
    rarity: 4,
    label: 'TEAL & ORANGE · 蓝橙',
    note: 'Cinema split-tone deep teal shadows & amber skin tones',
    brightness: 1,
    contrast: 1,
    saturate: 1,
    sepia: 0,
    hueRotate: 0,
    grayscale: 0,
    lutFile: 'ef-nm-08-teal-orange.png',
    lutContribution: 1
  }
}

export const PRESET_LIST: PresetDef[] = [
  PRESETS.original,
  PRESETS['ef-black-gold'],
  PRESETS['ef-warm'],
  PRESETS['ef-pale'],
  PRESETS['ef-film-stock'],
  PRESETS['ef-hues-of-hope'],
  PRESETS['ef-sanguine-recall'],
  PRESETS['ef-wuling'],
  PRESETS['ef-golden-sunset'],
  PRESETS['ef-bright'],
  PRESETS['ef-cool'],
  PRESETS['ef-refreshing'],
  PRESETS['ef-dark'],
  PRESETS['ef-monochrome'],
  PRESETS['ef-spring'],
  PRESETS['ef-thespian'],
  PRESETS['ef-teal-orange'],
  PRESETS['swiss-mono'],
  PRESETS['warm-film'],
  PRESETS['cold-lab'],
  PRESETS['high-contrast']
]

export const LUT_PRESETS: PresetDef[] = PRESET_LIST.filter((p) => Boolean(p.lutFile))

export function isLutPreset(preset: EditPreset): boolean {
  return Boolean(PRESETS[preset]?.lutFile)
}

export function createDefaultRecipe(): EditRecipe {
  return {
    version: 1,
    rotation: 0,
    flipH: false,
    flipV: false,
    crop: { x: 0, y: 0, w: 1, h: 1 },
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    saturation: 0,
    warmth: 0,
    grain: 0,
    preset: 'original'
  }
}

export function cloneRecipe(recipe: EditRecipe): EditRecipe {
  return {
    ...recipe,
    crop: { ...recipe.crop },
    ...(recipe.curves ? { curves: cloneCurves(recipe.curves) } : {})
  }
}

export function isCropFull(crop: CropBox): boolean {
  const eps = 1e-4
  return (
    Math.abs(crop.x) < eps &&
    Math.abs(crop.y) < eps &&
    Math.abs(crop.w - 1) < eps &&
    Math.abs(crop.h - 1) < eps
  )
}

export function isRecipeModified(recipe: EditRecipe): boolean {
  return (
    recipe.rotation !== 0 ||
    recipe.flipH ||
    recipe.flipV ||
    !isCropFull(recipe.crop) ||
    recipe.exposure !== 0 ||
    recipe.contrast !== 0 ||
    recipe.highlights !== 0 ||
    recipe.shadows !== 0 ||
    recipe.saturation !== 0 ||
    recipe.warmth !== 0 ||
    recipe.grain !== 0 ||
    recipe.preset !== 'original' ||
    areCurvesModified(recipe.curves)
  )
}

export function rotateRecipe(recipe: EditRecipe, delta: 90 | -90): EditRecipe {
  const next = (((recipe.rotation + delta) % 360) + 360) % 360
  const { x, y, w, h } = recipe.crop
  return {
    ...recipe,
    // The crop lives in oriented view space. Keep the same piece of film
    // selected when the user turns the image.
    crop: clampCrop(delta === 90
      ? { x: 1 - y - h, y: x, w: h, h: w }
      : { x: y, y: 1 - x - w, w: h, h: w }),
    rotation: next as 0 | 90 | 180 | 270
  }
}

export function flipRecipe(recipe: EditRecipe, axis: 'horizontal' | 'vertical'): EditRecipe {
  const { crop, rotation } = recipe
  const horizontal = axis === 'horizontal'
  const flag = horizontal !== (rotation === 90 || rotation === 270) ? 'flipH' : 'flipV'
  return {
    ...recipe,
    [flag]: !recipe[flag],
    crop: clampCrop(horizontal
      ? { ...crop, x: 1 - crop.x - crop.w }
      : { ...crop, y: 1 - crop.y - crop.h })
  }
}

/** Inverse of the stage's rotation/flip transform, in original pixel-edge coordinates. */
export function orientedToSource(
  x: number, y: number, width: number, height: number,
  recipe: Pick<EditRecipe, 'rotation' | 'flipH' | 'flipV'>
) {
  switch (recipe.rotation) {
    case 90: [x, y] = [y, height - x]; break
    case 180: [x, y] = [width - x, height - y]; break
    case 270: [x, y] = [width - y, x]; break
  }
  return { x: recipe.flipH ? width - x : x, y: recipe.flipV ? height - y : y }
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000
}

export function clampCrop(crop: CropBox): CropBox {
  const w = round4(Math.min(1, Math.max(0.1, Number.isFinite(crop.w) ? crop.w : 1)))
  const h = round4(Math.min(1, Math.max(0.1, Number.isFinite(crop.h) ? crop.h : 1)))
  const maxX = round4(1 - w)
  const maxY = round4(1 - h)
  const x = round4(Math.min(maxX, Math.max(0, Number.isFinite(crop.x) ? crop.x : 0)))
  const y = round4(Math.min(maxY, Math.max(0, Number.isFinite(crop.y) ? crop.y : 0)))
  return { x, y, w, h }
}

/**
 * Computes a centered normalized crop box matching `aspect` (width/height) inside
 * an image whose natural display aspect ratio is `imgAspect`. Passing `null` resets to full frame.
 */
export function applyAspectCrop(aspect: number | null, imgAspect: number): CropBox {
  if (
    aspect === null ||
    !Number.isFinite(aspect) ||
    aspect <= 0 ||
    !Number.isFinite(imgAspect) ||
    imgAspect <= 0
  ) {
    return { x: 0, y: 0, w: 1, h: 1 }
  }
  const rel = aspect / imgAspect
  if (rel >= 1) {
    const h = Math.max(0.1, 1 / rel)
    return clampCrop({ x: 0, y: (1 - h) / 2, w: 1, h })
  }
  const w = Math.max(0.1, rel)
  return clampCrop({ x: (1 - w) / 2, y: 0, w, h: 1 })
}

export type CropHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

/**
 * Resizes a normalized crop box from an edge or corner while locking
 * `lockedAspect` (physical w/h ratio) relative to `imgAspect` (source w/h ratio),
 * anchoring the opposite corner inside [0, 1].
 */
export function resizeCropWithAspect(
  orig: CropBox,
  handle: CropHandle,
  dx: number,
  dy: number,
  lockedAspect: number | null,
  imgAspect: number
): CropBox {
  const west = handle.includes('w')
  const north = handle.includes('n')
  const moveX = west || handle.includes('e')
  const moveY = north || handle.includes('s')
  if (
    lockedAspect === null ||
    !Number.isFinite(lockedAspect) ||
    lockedAspect <= 0 ||
    !Number.isFinite(imgAspect) ||
    imgAspect <= 0
  ) {
    let x = orig.x
    let y = orig.y
    let w = orig.w
    let h = orig.h
    if (west) {
      const clampedDx = Math.max(-orig.x, Math.min(orig.w - 0.1, dx))
      x = orig.x + clampedDx
      w = orig.w - clampedDx
    } else if (moveX) {
      w = Math.max(0.1, Math.min(1 - orig.x, orig.w + dx))
    }
    if (north) {
      const clampedDy = Math.max(-orig.y, Math.min(orig.h - 0.1, dy))
      y = orig.y + clampedDy
      h = orig.h - clampedDy
    } else if (moveY) {
      h = Math.max(0.1, Math.min(1 - orig.y, orig.h + dy))
    }
    return clampCrop({ x, y, w, h })
  }

  // rel = normW / normH so normW = rel * normH
  const rel = lockedAspect / imgAspect
  const anchorX = orig.x + orig.w * (moveX ? (west ? 1 : 0) : 0.5)
  const anchorY = orig.y + orig.h * (moveY ? (north ? 1 : 0) : 0.5)
  const maxAvailW = moveX ? (west ? anchorX : 1 - anchorX) : 2 * Math.min(anchorX, 1 - anchorX)
  const maxAvailH = moveY ? (north ? anchorY : 1 - anchorY) : 2 * Math.min(anchorY, 1 - anchorY)

  const maxW = Math.min(maxAvailW, maxAvailH * rel)
  const minW = Math.max(0.1, 0.1 * rel)

  const rawW = orig.w + (west ? -dx : dx)
  const rawH = orig.h + (north ? -dy : dy)

  // Project the drag onto the aspect diagonal in screen pixels. Choosing
  // the larger delta abruptly jumps when the pointer crosses a diagonal.
  const weight = lockedAspect ** 2
  const byW = !moveX ? rawH * rel : !moveY ? rawW : (weight * rawW + rawH * rel) / (weight + 1)
  const nextW = Math.max(minW, Math.min(maxW, Number.isFinite(byW) ? byW : orig.w))
  const nextH = nextW / rel

  const x = anchorX - nextW * (moveX ? (west ? 1 : 0) : 0.5)
  const y = anchorY - nextH * (moveY ? (north ? 1 : 0) : 0.5)
  return clampCrop({ x, y, w: nextW, h: nextH })
}

export function resizeCropSliderWithAspect(
  crop: CropBox,
  axis: 'w' | 'h',
  nextValue: number,
  lockedAspect: number | null,
  imgAspect: number
): CropBox {
  if (
    lockedAspect === null ||
    !Number.isFinite(lockedAspect) ||
    lockedAspect <= 0 ||
    !Number.isFinite(imgAspect) ||
    imgAspect <= 0
  ) {
    return clampCrop(axis === 'w' ? { ...crop, w: nextValue } : { ...crop, h: nextValue })
  }
  const rel = lockedAspect / imgAspect
  const cx = crop.x + crop.w * 0.5
  const cy = crop.y + crop.h * 0.5
  const maxW = Math.min(1, rel)
  const minW = Math.max(0.1, 0.1 * rel)
  const targetW = axis === 'w' ? nextValue : nextValue * rel
  const w = Math.max(minW, Math.min(maxW, targetW))
  const h = Math.max(0.1, Math.min(1, w / rel))
  const x = Math.max(0, Math.min(1 - w, cx - w * 0.5))
  const y = Math.max(0, Math.min(1 - h, cy - h * 0.5))
  return clampCrop({ x, y, w, h })
}

export function effectiveRecipeGrain(recipe: EditRecipe): number {
  const presetGrain = PRESETS[recipe.preset]?.presetGrain ?? 0
  return Math.max(0, Math.min(100, Math.max(recipe.grain, presetGrain)))
}

export function computeRecipeToneParams(recipe: EditRecipe): RecipeToneParams {
  const p = PRESETS[recipe.preset] ?? PRESETS.original
  const expGain = Math.pow(2, recipe.exposure / 100)
  const shadowLift = recipe.shadows * 0.0018
  const highlightLift = recipe.highlights * 0.0012
  const brightness = Math.max(0.25, Math.min(2.4, p.brightness * (expGain + shadowLift + highlightLift)))

  const contrast = Math.max(
    0.35,
    Math.min(2.4, p.contrast * (1 + recipe.contrast / 130 + (recipe.highlights - recipe.shadows) * 0.0012))
  )

  const saturate = Math.max(0, Math.min(2.4, p.saturate * (1 + recipe.saturation / 100)))
  const sepia = Math.max(0, Math.min(0.85, p.sepia + (recipe.warmth > 0 ? recipe.warmth * 0.0038 : 0)))
  const hueRotate = Math.round((p.hueRotate + recipe.warmth * (recipe.warmth >= 0 ? -0.06 : -0.18)) * 10) / 10
  const grayscale = p.grayscale

  return { brightness, contrast, saturate, sepia, hueRotate, grayscale }
}

export function recipeToCanvasToneFilter(recipe: EditRecipe): string {
  const { brightness, contrast, saturate, sepia, hueRotate, grayscale } = computeRecipeToneParams(recipe)
  const parts: string[] = []
  if (Math.abs(brightness - 1) > 0.005) parts.push(`brightness(${brightness.toFixed(3)})`)
  if (Math.abs(contrast - 1) > 0.005) parts.push(`contrast(${contrast.toFixed(3)})`)
  if (Math.abs(saturate - 1) > 0.005) parts.push(`saturate(${saturate.toFixed(3)})`)
  if (sepia > 0.005) parts.push(`sepia(${sepia.toFixed(3)})`)
  if (Math.abs(hueRotate) > 0.1) parts.push(`hue-rotate(${hueRotate}deg)`)
  if (grayscale > 0.005) parts.push(`grayscale(${grayscale.toFixed(3)})`)
  return parts.length ? parts.join(' ') : 'none'
}

export function recipeToCssFilter(recipe: EditRecipe): string {
  return recipeToCanvasToneFilter(recipe)
}

export function recipeToCssTransform(recipe: EditRecipe): string {
  const parts: string[] = []
  if (recipe.rotation !== 0) parts.push(`rotate(${recipe.rotation}deg)`)
  if (recipe.flipH || recipe.flipV) {
    parts.push(`scale(${recipe.flipH ? -1 : 1}, ${recipe.flipV ? -1 : 1})`)
  }
  return parts.length ? parts.join(' ') : 'none'
}
