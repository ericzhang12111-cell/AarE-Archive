export const LUT_SIZE = 32
export const LUT_STRIP_WIDTH = 1024
export const LUT_STRIP_HEIGHT = 32

export interface Lut3DData {
  size: number
  data: Uint8ClampedArray
}

export interface VignetteSpec {
  intensity: number
  smoothness: number
  roundness: number
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

/**
 * Creates a neutral 32x32x32 Unity-layout RGBA strip LUT (`x = b * size + r`, `y = (size - 1) - g`).
 */
export function createIdentityLut3D(size = LUT_SIZE): Lut3DData {
  const safeSize = Math.max(2, Math.round(size))
  const stripW = safeSize * safeSize
  const data = new Uint8ClampedArray(stripW * safeSize * 4)
  const maxIdx = safeSize - 1

  for (let b = 0; b < safeSize; b++) {
    const bv = Math.round((b / maxIdx) * 255)
    for (let g = 0; g < safeSize; g++) {
      const gv = Math.round((g / maxIdx) * 255)
      const y = maxIdx - g
      const rowOff = y * stripW + b * safeSize
      for (let r = 0; r < safeSize; r++) {
        const idx = (rowOff + r) * 4
        data[idx] = Math.round((r / maxIdx) * 255)
        data[idx + 1] = gv
        data[idx + 2] = bv
        data[idx + 3] = 255
      }
    }
  }

  return { size: safeSize, data }
}

/**
 * Samples a Unity-layout horizontal 3D LUT strip (`x = b*size + r, y = (size-1) - g`)
 * using exact trilinear interpolation across the 8 surrounding lattice corners.
 */
export function sampleLut3DTrilinear(
  lut: Lut3DData,
  rNorm: number,
  gNorm: number,
  bNorm: number
): [number, number, number] {
  const size = lut.size
  if (size < 2 || lut.data.length < size * size * size * 4) {
    return [clamp01(rNorm) * 255, clamp01(gNorm) * 255, clamp01(bNorm) * 255]
  }
  const stripW = size * size
  const maxIdx = size - 1
  const rs = clamp01(rNorm) * maxIdx
  const gs = clamp01(gNorm) * maxIdx
  const bs = clamp01(bNorm) * maxIdx

  const r0 = Math.floor(rs)
  const g0 = Math.floor(gs)
  const b0 = Math.floor(bs)
  const r1 = r0 < maxIdx ? r0 + 1 : maxIdx
  const g1 = g0 < maxIdx ? g0 + 1 : maxIdx
  const b1 = b0 < maxIdx ? b0 + 1 : maxIdx

  const fr = rs - r0
  const fg = gs - g0
  const fb = bs - b0
  const invR = 1 - fr
  const invG = 1 - fg
  const invB = 1 - fb

  const y0 = maxIdx - g0
  const y1 = maxIdx - g1
  const bx0 = b0 * size
  const bx1 = b1 * size

  const i000 = (y0 * stripW + bx0 + r0) * 4
  const i100 = (y0 * stripW + bx0 + r1) * 4
  const i010 = (y1 * stripW + bx0 + r0) * 4
  const i110 = (y1 * stripW + bx0 + r1) * 4
  const i001 = (y0 * stripW + bx1 + r0) * 4
  const i101 = (y0 * stripW + bx1 + r1) * 4
  const i011 = (y1 * stripW + bx1 + r0) * 4
  const i111 = (y1 * stripW + bx1 + r1) * 4

  const d = lut.data
  const w000 = invR * invG * invB
  const w100 = fr * invG * invB
  const w010 = invR * fg * invB
  const w110 = fr * fg * invB
  const w001 = invR * invG * fb
  const w101 = fr * invG * fb
  const w011 = invR * fg * fb
  const w111 = fr * fg * fb

  return [
    d[i000] * w000 + d[i100] * w100 + d[i010] * w010 + d[i110] * w110 +
      d[i001] * w001 + d[i101] * w101 + d[i011] * w011 + d[i111] * w111,
    d[i000 + 1] * w000 + d[i100 + 1] * w100 + d[i010 + 1] * w010 + d[i110 + 1] * w110 +
      d[i001 + 1] * w001 + d[i101 + 1] * w101 + d[i011 + 1] * w011 + d[i111 + 1] * w111,
    d[i000 + 2] * w000 + d[i100 + 2] * w100 + d[i010 + 2] * w010 + d[i110 + 2] * w110 +
      d[i001 + 2] * w001 + d[i101 + 2] * w101 + d[i011 + 2] * w011 + d[i111 + 2] * w111
  ]
}

/**
 * Applies a Unity-layout 3D LUT in-place over an RGBA pixel buffer (preserving alpha).
 */
export function applyLut3DToPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  lut: Lut3DData,
  contribution = 1
): void {
  const contrib = clamp01(contribution)
  if (contrib <= 0 || width <= 0 || height <= 0) return

  const size = lut.size
  const d = lut.data
  if (size < 2 || d.length < size * size * size * 4) return

  const stripW = size * size
  const maxIdx = size - 1
  const scale = maxIdx / 255
  const limit = Math.min(rgba.length, width * height * 4)

  for (let i = 0; i + 3 < limit; i += 4) {
    const rOrig = rgba[i]
    const gOrig = rgba[i + 1]
    const bOrig = rgba[i + 2]

    const rs = rOrig * scale
    const gs = gOrig * scale
    const bs = bOrig * scale

    const r0 = rs | 0
    const g0 = gs | 0
    const b0 = bs | 0
    const r1 = r0 < maxIdx ? r0 + 1 : maxIdx
    const g1 = g0 < maxIdx ? g0 + 1 : maxIdx
    const b1 = b0 < maxIdx ? b0 + 1 : maxIdx

    const fr = rs - r0
    const fg = gs - g0
    const fb = bs - b0
    const invR = 1 - fr
    const invG = 1 - fg
    const invB = 1 - fb

    const y0 = maxIdx - g0
    const y1 = maxIdx - g1
    const bx0 = b0 * size
    const bx1 = b1 * size

    const i000 = (y0 * stripW + bx0 + r0) * 4
    const i100 = (y0 * stripW + bx0 + r1) * 4
    const i010 = (y1 * stripW + bx0 + r0) * 4
    const i110 = (y1 * stripW + bx0 + r1) * 4
    const i001 = (y0 * stripW + bx1 + r0) * 4
    const i101 = (y0 * stripW + bx1 + r1) * 4
    const i011 = (y1 * stripW + bx1 + r0) * 4
    const i111 = (y1 * stripW + bx1 + r1) * 4

    const w000 = invR * invG * invB
    const w100 = fr * invG * invB
    const w010 = invR * fg * invB
    const w110 = fr * fg * invB
    const w001 = invR * invG * fb
    const w101 = fr * invG * fb
    const w011 = invR * fg * fb
    const w111 = fr * fg * fb

    const lr =
      d[i000] * w000 + d[i100] * w100 + d[i010] * w010 + d[i110] * w110 +
      d[i001] * w001 + d[i101] * w101 + d[i011] * w011 + d[i111] * w111
    const lg =
      d[i000 + 1] * w000 + d[i100 + 1] * w100 + d[i010 + 1] * w010 + d[i110 + 1] * w110 +
      d[i001 + 1] * w001 + d[i101 + 1] * w101 + d[i011 + 1] * w011 + d[i111 + 1] * w111
    const lb =
      d[i000 + 2] * w000 + d[i100 + 2] * w100 + d[i010 + 2] * w010 + d[i110 + 2] * w110 +
      d[i001 + 2] * w001 + d[i101 + 2] * w101 + d[i011 + 2] * w011 + d[i111 + 2] * w111

    if (contrib >= 0.9999) {
      rgba[i] = Math.round(lr)
      rgba[i + 1] = Math.round(lg)
      rgba[i + 2] = Math.round(lb)
    } else {
      rgba[i] = Math.round(rOrig + (lr - rOrig) * contrib)
      rgba[i + 1] = Math.round(gOrig + (lg - gOrig) * contrib)
      rgba[i + 2] = Math.round(bOrig + (lb - bOrig) * contrib)
    }
  }
}

const SRGB_TO_LINEAR_256 = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const s = i / 255
  SRGB_TO_LINEAR_256[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
}

function linearToSrgbByte(lin: number): number {
  if (lin <= 0) return 0
  if (lin >= 1) return 255
  const s = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055
  return Math.round(Math.min(1, Math.max(0, s)) * 255)
}

/**
 * Applies the exact Unity / Endfield UberPost radial vignette in Linear space
 * (matching `UberPost` applying Vignette in Linear HDR before LinearToSRGB and `_UserLut`),
 * preserving alpha.
 */
export function applyVignetteToPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  spec: VignetteSpec,
  window: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: 1, h: 1 }
): void {
  if (width <= 0 || height <= 0 || spec.intensity <= 0.001) return

  const rExp = (1 - spec.roundness) * 6 + spec.roundness
  const intensity3 = spec.intensity * 3
  const smooth5 = spec.smoothness * 5
  const limit = Math.min(rgba.length, width * height * 4)

  const pxPow = new Float32Array(width)
  for (let x = 0; x < width; x++) {
    const uvx = window.x + ((x + 0.5) / width) * window.w
    const dx = Math.min(1, Math.abs(uvx - 0.5) * intensity3)
    pxPow[x] = Math.pow(dx, rExp)
  }

  for (let y = 0; y < height; y++) {
    const uvy = window.y + ((y + 0.5) / height) * window.h
    const dy = Math.min(1, Math.abs(uvy - 0.5) * intensity3)
    const py = Math.pow(dy, rExp)
    const py2 = py * py
    const rowOff = y * width * 4

    for (let x = 0; x < width; x++) {
      const idx = rowOff + x * 4
      if (idx + 3 >= limit) break
      const px = pxPow[x]
      const distSq = px * px + py2
      const base = distSq >= 1 ? 0 : 1 - distSq
      const vfactor = base <= 0 ? 0 : Math.pow(base, smooth5)
      if (vfactor >= 0.9999) continue
      rgba[idx] = linearToSrgbByte(SRGB_TO_LINEAR_256[rgba[idx]] * vfactor)
      rgba[idx + 1] = linearToSrgbByte(SRGB_TO_LINEAR_256[rgba[idx + 1]] * vfactor)
      rgba[idx + 2] = linearToSrgbByte(SRGB_TO_LINEAR_256[rgba[idx + 2]] * vfactor)
    }
  }
}
