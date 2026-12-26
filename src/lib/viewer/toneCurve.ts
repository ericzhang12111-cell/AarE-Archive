import type { CurveChannel, CurvePoint, ToneCurves } from './types.ts'

export type { CurveChannel, CurvePoint, ToneCurves }

export interface CompositeCurveLuts {
  r: Uint8Array
  g: Uint8Array
  b: Uint8Array
  active: boolean
}

export interface HistogramData {
  r: Uint32Array
  g: Uint32Array
  b: Uint32Array
  luma: Uint32Array
  maxChannel: number
  maxLuma: number
  shadowClipPct: number
  highlightClipPct: number
}

export interface CurvePresetDef {
  id: string
  label: string
  points: CurvePoint[]
}

export const CURVE_PRESETS: CurvePresetDef[] = [
  {
    id: 'linear',
    label: 'LINEAR',
    points: [
      { x: 0, y: 0 },
      { x: 1, y: 1 }
    ]
  },
  {
    id: 's-curve',
    label: 'S-CURVE',
    points: [
      { x: 0, y: 0 },
      { x: 0.25, y: 0.2 },
      { x: 0.75, y: 0.82 },
      { x: 1, y: 1 }
    ]
  },
  {
    id: 'matte',
    label: 'MATTE',
    points: [
      { x: 0, y: 0.08 },
      { x: 0.28, y: 0.26 },
      { x: 0.74, y: 0.78 },
      { x: 1, y: 0.94 }
    ]
  },
  {
    id: 'punch',
    label: 'PUNCH',
    points: [
      { x: 0, y: 0 },
      { x: 0.22, y: 0.14 },
      { x: 0.78, y: 0.88 },
      { x: 1, y: 1 }
    ]
  },
  {
    id: 'fade-lift',
    label: 'LIFT',
    points: [
      { x: 0, y: 0.12 },
      { x: 0.5, y: 0.54 },
      { x: 1, y: 1 }
    ]
  }
]

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v <= 0 ? 0 : v >= 1 ? 1 : v
}

function defaultChannel(): CurvePoint[] {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 1 }
  ]
}

export function createDefaultCurves(): ToneCurves {
  return {
    rgb: defaultChannel(),
    r: defaultChannel(),
    g: defaultChannel(),
    b: defaultChannel()
  }
}

export function sanitizeCurvePoints(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw)) return defaultChannel()
  const cleaned: CurvePoint[] = []
  for (const pt of raw) {
    if (!pt || typeof pt !== 'object') continue
    const x = clamp01(Number((pt as CurvePoint).x))
    const y = clamp01(Number((pt as CurvePoint).y))
    cleaned.push({ x, y })
  }
  cleaned.sort((a, b) => a.x - b.x)
  const deduped: CurvePoint[] = []
  for (const pt of cleaned) {
    if (deduped.length === 0) {
      deduped.push(pt)
      continue
    }
    const prev = deduped[deduped.length - 1]
    if (pt.x - prev.x < 0.015) {
      prev.y = pt.y
    } else {
      deduped.push(pt)
    }
  }
  if (deduped.length === 0) return defaultChannel()
  if (deduped.length === 1) {
    const only = deduped[0]
    return only.x < 0.5 ? [only, { x: 1, y: 1 }] : [{ x: 0, y: 0 }, only]
  }
  if (deduped.length > 10) {
    return [deduped[0], ...deduped.slice(1, 9), deduped[deduped.length - 1]]
  }
  return deduped
}

export function sanitizeCurves(raw: unknown): ToneCurves {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultCurves()
  }
  const r = raw as Partial<ToneCurves>
  return {
    rgb: sanitizeCurvePoints(r.rgb),
    r: sanitizeCurvePoints(r.r),
    g: sanitizeCurvePoints(r.g),
    b: sanitizeCurvePoints(r.b)
  }
}

export function cloneCurves(curves?: ToneCurves | null): ToneCurves {
  if (!curves) return createDefaultCurves()
  return {
    rgb: curves.rgb.map((p) => ({ x: p.x, y: p.y })),
    r: curves.r.map((p) => ({ x: p.x, y: p.y })),
    g: curves.g.map((p) => ({ x: p.x, y: p.y })),
    b: curves.b.map((p) => ({ x: p.x, y: p.y }))
  }
}

export function isCurveIdentity(points?: readonly CurvePoint[] | null): boolean {
  if (!points || points.length === 0) return true
  const sorted = sanitizeCurvePoints(points)
  const eps = 0.004
  return (
    sorted.length === 2 &&
    Math.abs(sorted[0].x) < eps &&
    Math.abs(sorted[0].y) < eps &&
    Math.abs(sorted[1].x - 1) < eps &&
    Math.abs(sorted[1].y - 1) < eps
  )
}

export function areCurvesModified(curves?: ToneCurves | null): boolean {
  if (!curves) return false
  return (
    !isCurveIdentity(curves.rgb) ||
    !isCurveIdentity(curves.r) ||
    !isCurveIdentity(curves.g) ||
    !isCurveIdentity(curves.b)
  )
}

/**
 * Evaluates a single channel's control points using Fritsch-Carlson monotone cubic Hermite interpolation
 * into an exact 256-entry byte LUT.
 */
export function buildCurveLut256(points?: readonly CurvePoint[] | null): Uint8Array {
  const lut = new Uint8Array(256)
  if (!points || points.length === 0 || isCurveIdentity(points)) {
    for (let i = 0; i < 256; i++) lut[i] = i
    return lut
  }

  const pts = sanitizeCurvePoints(points)
  const n = pts.length

  // Precompute slopes (secants) & Fritsch-Carlson tangents
  const h = new Float64Array(n - 1)
  const d = new Float64Array(n - 1)
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-5, pts[i + 1].x - pts[i].x)
    d[i] = (pts[i + 1].y - pts[i].y) / h[i]
  }

  const m = new Float64Array(n)
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) {
      m[i] = 0
    } else {
      m[i] = (d[i - 1] + d[i]) * 0.5
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-6) {
      m[i] = 0
      m[i + 1] = 0
    } else {
      const a = m[i] / d[i]
      const b = m[i + 1] / d[i]
      const s2 = a * a + b * b
      if (s2 > 9) {
        const tau = 3 / Math.sqrt(s2)
        m[i] = tau * a * d[i]
        m[i + 1] = tau * b * d[i]
      }
    }
  }

  for (let i = 0; i < 256; i++) {
    const x = i / 255
    let y: number
    if (x <= pts[0].x) {
      y = pts[0].y
    } else if (x >= pts[n - 1].x) {
      y = pts[n - 1].y
    } else {
      let seg = 0
      for (let k = 0; k < n - 1; k++) {
        if (x >= pts[k].x && x <= pts[k + 1].x) {
          seg = k
          break
        }
      }
      const hi = h[seg]
      const t = (x - pts[seg].x) / hi
      const t2 = t * t
      const t3 = t2 * t
      const h00 = 2 * t3 - 3 * t2 + 1
      const h10 = t3 - 2 * t2 + t
      const h01 = -2 * t3 + 3 * t2
      const h11 = t3 - t2
      y = h00 * pts[seg].y + h10 * hi * m[seg] + h01 * pts[seg + 1].y + h11 * hi * m[seg + 1]
    }
    lut[i] = Math.round(clamp01(y) * 255)
  }

  return lut
}

export function buildCompositeCurveLuts(curves?: ToneCurves | null): CompositeCurveLuts {
  const active = areCurvesModified(curves)
  if (!active || !curves) {
    const identity = new Uint8Array(256)
    for (let i = 0; i < 256; i++) identity[i] = i
    return { r: identity, g: identity, b: identity, active: false }
  }
  const master = buildCurveLut256(curves.rgb)
  const rChan = buildCurveLut256(curves.r)
  const gChan = buildCurveLut256(curves.g)
  const bChan = buildCurveLut256(curves.b)

  const r = new Uint8Array(256)
  const g = new Uint8Array(256)
  const b = new Uint8Array(256)
  for (let i = 0; i < 256; i++) {
    const m = master[i]
    r[i] = rChan[m]
    g[i] = gChan[m]
    b[i] = bChan[m]
  }
  return { r, g, b, active: true }
}

export function applyCurveLutsToPixels(
  rgba: Uint8ClampedArray,
  luts: CompositeCurveLuts
): void {
  if (!luts.active) return
  const { r, g, b } = luts
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    rgba[i] = r[rgba[i]]
    rgba[i + 1] = g[rgba[i + 1]]
    rgba[i + 2] = b[rgba[i + 2]]
  }
}

export function computeHistogramFromPixels(rgba: Uint8ClampedArray): HistogramData {
  const r = new Uint32Array(256)
  const g = new Uint32Array(256)
  const b = new Uint32Array(256)
  const luma = new Uint32Array(256)

  let pixelCount = 0
  let shadowClip = 0
  let highlightClip = 0

  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 8) continue
    const rv = rgba[i]
    const gv = rgba[i + 1]
    const bv = rgba[i + 2]
    r[rv]++
    g[gv]++
    b[bv]++
    const lv = Math.min(255, Math.max(0, Math.round(rv * 0.2126 + gv * 0.7152 + bv * 0.0722)))
    luma[lv]++
    if (lv <= 2) shadowClip++
    if (lv >= 253) highlightClip++
    pixelCount++
  }

  let maxChannel = 1
  let maxLuma = 1
  // Skip extreme 0 & 255 spikes unless tiny so chart stays readable, while still capping true peaks
  for (let i = 2; i < 254; i++) {
    if (r[i] > maxChannel) maxChannel = r[i]
    if (g[i] > maxChannel) maxChannel = g[i]
    if (b[i] > maxChannel) maxChannel = b[i]
    if (luma[i] > maxLuma) maxLuma = luma[i]
  }
  if (maxChannel <= 1) {
    for (let i = 0; i < 256; i++) {
      maxChannel = Math.max(maxChannel, r[i], g[i], b[i])
      maxLuma = Math.max(maxLuma, luma[i])
    }
  }

  return {
    r,
    g,
    b,
    luma,
    maxChannel,
    maxLuma,
    shadowClipPct: pixelCount > 0 ? Number(((shadowClip / pixelCount) * 100).toFixed(1)) : 0,
    highlightClipPct: pixelCount > 0 ? Number(((highlightClip / pixelCount) * 100).toFixed(1)) : 0
  }
}
