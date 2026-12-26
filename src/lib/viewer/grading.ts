import { PRESETS, computeRecipeToneParams, effectiveRecipeGrain, orientedToSource } from './editRecipe.ts'
import { applyLut3DToPixels, applyVignetteToPixels, type Lut3DData } from './lut3d.ts'
import { applyCurveLutsToPixels, buildCompositeCurveLuts } from './toneCurve.ts'
import type { CropBox, EditRecipe } from './types.ts'

// A fixed monochrome grain field, addressed in sensor coordinates in both
// the fragment shader and the CPU renderer. Cropping must not reseed it.
export const GRAIN_SIZE = 256
export const GRAIN_TILE = Uint8Array.from({ length: GRAIN_SIZE * GRAIN_SIZE }, (_, i) => {
  let h = Math.imul(i, 374761393) ^ 0x9e3779b9
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return (h ^ (h >>> 16)) & 255
})

export interface PhotoRegion extends CropBox {
  /** Native, unrotated image dimensions. x, y, w, h are oriented pixels. */
  sourceW: number
  sourceH: number
}

// Column-major matrices uploaded verbatim to WebGL. The order and intermediate
// channel clamps matter, especially for high-contrast film LUTs.
export function gradeTone(recipe: EditRecipe) {
  const { brightness, contrast, saturate: s, sepia: t, hueRotate, grayscale } = computeRecipeToneParams(recipe)
  const c = Math.cos(hueRotate * Math.PI / 180)
  const d = Math.sin(hueRotate * Math.PI / 180)
  const saturation = (v: number) => new Float32Array([
    0.2126 + 0.7874 * v, 0.2126 * (1 - v), 0.2126 * (1 - v),
    0.7152 * (1 - v), 0.7152 + 0.2848 * v, 0.7152 * (1 - v),
    0.0722 * (1 - v), 0.0722 * (1 - v), 0.0722 + 0.9278 * v
  ])
  const matrices = [
    s === 1 ? null : saturation(s),
    t === 0 ? null : new Float32Array([
      1 - 0.607 * t, 0.349 * t, 0.272 * t,
      0.769 * t, 1 - 0.314 * t, 0.534 * t,
      0.189 * t, 0.168 * t, 1 - 0.869 * t
    ]),
    hueRotate === 0 ? null : new Float32Array([
      0.213 + 0.787 * c - 0.213 * d, 0.213 - 0.213 * c + 0.143 * d, 0.213 - 0.213 * c - 0.787 * d,
      0.715 - 0.715 * c - 0.715 * d, 0.715 + 0.285 * c + 0.140 * d, 0.715 - 0.715 * c + 0.715 * d,
      0.072 - 0.072 * c + 0.928 * d, 0.072 - 0.072 * c - 0.283 * d, 0.072 + 0.928 * c + 0.072 * d
    ]),
    grayscale === 0 ? null : saturation(1 - grayscale)
  ].filter((m): m is Float32Array<ArrayBuffer> => m !== null)
  return { brightness, contrast, matrices }
}

export function applyToneToPixels(rgba: Uint8ClampedArray, tone: ReturnType<typeof gradeTone>) {
  const { brightness, contrast, matrices } = tone
  if (brightness === 1 && contrast === 1 && !matrices.length) return
  const clamp = (v: number) => Math.max(0, Math.min(255, v))
  const base = Float32Array.from({ length: 256 }, (_, i) => clamp((clamp(i * brightness) - 127.5) * contrast + 127.5))
  for (let i = 0; i < rgba.length; i += 4) {
    let r = base[rgba[i]], g = base[rgba[i + 1]], b = base[rgba[i + 2]]
    for (let j = 0; j < matrices.length; j++) {
      const m = matrices[j]
      const nr = clamp(m[0] * r + m[3] * g + m[6] * b)
      const ng = clamp(m[1] * r + m[4] * g + m[7] * b)
      b = clamp(m[2] * r + m[5] * g + m[8] * b)
      r = nr
      g = ng
    }
    rgba[i] = Math.round(r)
    rgba[i + 1] = Math.round(g)
    rgba[i + 2] = Math.round(b)
  }
}

export function applyDeterministicGrain(
  rgba: Uint8ClampedArray, width: number, height: number, grain: number,
  region?: PhotoRegion, recipe?: EditRecipe
): void {
  const amp = Math.max(0, Math.min(100, grain)) * 0.26
  if (!amp || width <= 0 || height <= 0) return
  const point = (x: number, y: number) => region && recipe
    ? orientedToSource(region.x + (x + 0.5) * region.w / width,
        region.y + (y + 0.5) * region.h / height, region.sourceW, region.sourceH, recipe)
    : { x: x + 0.5, y: y + 0.5 }
  const origin = point(0, 0)
  const next = point(1, 0)
  const dx = next.x - origin.x
  const dy = next.y - origin.y
  const mask = GRAIN_SIZE - 1
  for (let y = 0; y < height; y++) {
    const start = point(0, y)
    for (let x = 0, idx = y * width * 4; x < width && idx + 3 < rgba.length; x++, idx += 4) {
      const ix = Math.floor(start.x + dx * x) & mask
      const iy = Math.floor(start.y + dy * x) & mask
      const delta = Math.round((GRAIN_TILE[iy * GRAIN_SIZE + ix] / 127.5 - 1) * amp)
      rgba[idx] += delta
      rgba[idx + 1] += delta
      rgba[idx + 2] += delta
    }
  }
}

/** Shared by file export, plate preview, histogram, magnifier and the GPU fallback. */
export function drawGradedRegion(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  region: PhotoRegion,
  recipe: EditRecipe,
  lut: Lut3DData | null,
  oriented = true
) {
  const { width, height } = ctx.canvas
  const { sourceW, sourceH, x, y, w, h } = region
  const quarterTurn = oriented && (recipe.rotation === 90 || recipe.rotation === 270)
  const rotW = quarterTurn ? sourceH : sourceW
  const rotH = quarterTurn ? sourceW : sourceH
  // Draw directly into the requested region. A 10% crop of a panorama
  // never allocates an intermediate surface covering the entire panorama.
  ctx.clearRect(0, 0, width, height)
  ctx.save()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.scale(width / w, height / h)
  ctx.translate(rotW * 0.5 - x, rotH * 0.5 - y)
  if (oriented) {
    ctx.rotate(recipe.rotation * Math.PI / 180)
    ctx.scale(recipe.flipH ? -1 : 1, recipe.flipV ? -1 : 1)
  }
  ctx.drawImage(source, -sourceW / 2, -sourceH / 2, sourceW, sourceH)
  ctx.restore()

  const curves = buildCompositeCurveLuts(recipe.curves)
  const tone = gradeTone(recipe)
  const preset = PRESETS[recipe.preset]
  const grain = effectiveRecipeGrain(recipe)
  if (!curves.active && !lut && !preset?.vignette && !grain &&
    tone.brightness === 1 && tone.contrast === 1 && !tone.matrices.length) return
  const image = ctx.getImageData(0, 0, width, height)
  applyToneToPixels(image.data, tone)
  if (curves.active) applyCurveLutsToPixels(image.data, curves)
  if (preset?.vignette) {
    applyVignetteToPixels(image.data, width, height, preset.vignette, {
      x: x / rotW, y: y / rotH, w: w / rotW, h: h / rotH
    })
  }
  if (lut && preset?.lutFile) applyLut3DToPixels(image.data, width, height, lut, preset.lutContribution ?? 1)
  if (grain) {
    const sensor = oriented ? recipe : { ...recipe, rotation: 0 as const, flipH: false, flipV: false }
    applyDeterministicGrain(image.data, width, height, grain, region, sensor)
  }
  ctx.putImageData(image, 0, 0)
}
