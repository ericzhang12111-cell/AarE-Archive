/**
 * Exact RhinE ∞ Möbius ring mathematical model (mirrors theme/js/lib/emblem.js & ring.js).
 */

export const TAU = Math.PI * 2
export const INF_W = 2 * 2.42 + 0.6
export const RING_GAP_LEN = 0.42
export const RING_GAP_SPEED = 0.22

export interface Point2D {
  x: number
  y: number
}

export interface FiberPoint {
  x: number
  y: number
  depth: number
  visible: boolean
}

export interface RingPulse {
  p: number
  v: number
  len: number
  a: number
}

function infRawPoint(t: number): Point2D {
  const s = Math.sin(t)
  const c = Math.cos(t)
  const denom = 1 + s * s
  const x = (2.42 * c) / (0.88 + 0.24 * s * s)
  const y = (1.92 * s * c) / denom
  return { x, y }
}

function buildEqualArcInf(count = 720): Point2D[] {
  const denseN = 4096
  const raw: Point2D[] = []
  const cum: number[] = [0]
  let prev = infRawPoint(0)
  raw.push(prev)
  for (let i = 1; i <= denseN; i++) {
    const p = infRawPoint((i / denseN) * TAU)
    raw.push(p)
    cum.push(cum[i - 1] + Math.hypot(p.x - prev.x, p.y - prev.y))
    prev = p
  }
  const totalLen = cum[denseN]
  const pts: Point2D[] = []
  let k = 0
  for (let i = 0; i < count; i++) {
    const target = (i / count) * totalLen
    while (k < denseN - 1 && cum[k + 1] < target) k++
    const span = Math.max(1e-9, cum[k + 1] - cum[k])
    const f = (target - cum[k]) / span
    pts.push({
      x: raw[k].x * (1 - f) + raw[k + 1].x * f,
      y: raw[k].y * (1 - f) + raw[k + 1].y * f
    })
  }
  return pts
}

export const INF_CENTRELINE: Point2D[] = buildEqualArcInf(720)

export function sampleInf(u: number, cx: number, cy: number, w: number): Point2D {
  const k = w / INF_W
  const n = INF_CENTRELINE.length
  const norm = (((u / TAU) % 1) + 1) % 1
  const pos = norm * n
  const i = Math.floor(pos) % n
  const j = (i + 1) % n
  const f = pos - Math.floor(pos)
  const a = INF_CENTRELINE[i]
  const b = INF_CENTRELINE[j]
  return {
    x: cx + k * (a.x * (1 - f) + b.x * f),
    y: cy + k * (a.y * (1 - f) + b.y * f)
  }
}

export interface RibbonCrossSample {
  cx: number
  cy: number
  z: number
  tx: number
  ty: number
  tz: number
  nx: number
  ny: number
  nz: number
  bx: number
  by: number
  bz: number
  twist: number
}

export function buildMobiusModel(samples = 360): {
  ribbon: RibbonCrossSample[]
  fiber: FiberPoint[]
} {
  const ribbon: RibbonCrossSample[] = []
  const posAt = (u: number): [number, number, number] => {
    const p = sampleInf(u, 0, 0, INF_W)
    const z = 0.42 * Math.sin(u) * Math.cos(u * 0.5)
    return [p.x, p.y, z]
  }

  const eps = 1e-3
  for (let i = 0; i < samples; i++) {
    const u = (i / samples) * TAU
    const [x, y, z] = posAt(u)
    const [xp, yp, zp] = posAt(u + eps)
    const [xm, ym, zm] = posAt(u - eps)
    let tx = xp - xm
    let ty = yp - ym
    let tz = zp - zm
    const tl = Math.hypot(tx, ty, tz) || 1
    tx /= tl
    ty /= tl
    tz /= tl

    let rx = -ty
    let ry = tx
    const rz = 0
    const rl = Math.hypot(rx, ry, rz) || 1
    rx /= rl
    ry /= rl

    const ux = ty * rz - tz * ry
    const uy = tz * rx - tx * rz
    const uz = tx * ry - ty * rx

    const twist = u * 0.5
    const ct = Math.cos(twist)
    const st = Math.sin(twist)
    const nx = rx * ct + ux * st
    const ny = ry * ct + uy * st
    const nz = rz * ct + uz * st
    const bx = rx * -st + ux * ct
    const by = ry * -st + uy * ct
    const bz = rz * -st + uz * ct

    ribbon.push({ cx: x, cy: y, z, tx, ty, tz, nx, ny, nz, bx, by, bz, twist })
  }

  const fiber: FiberPoint[] = []
  const laps = 2
  const totalF = samples * laps
  for (let k = 0; k < totalF; k++) {
    const idx = k % samples
    const lap = Math.floor(k / samples)
    const s = ribbon[idx]
    const sign = lap === 0 ? 1 : -1
    const offset = 0.24 * sign
    const x = s.cx + s.nx * offset * 0.45
    const y = s.cy + s.ny * offset * 0.45
    const depth = s.z + s.nz * offset * 0.45
    const facingCamera = sign * s.nz > -0.18
    fiber.push({ x, y, depth, visible: facingCamera })
  }

  return { ribbon, fiber }
}

export const MOBIUS_MODEL = buildMobiusModel(360)

export function spawnOrUpdatePulses(
  pulses: RingPulse[],
  dt: number,
  playing: boolean,
  energy: number,
  surge: number,
  coolState: { value: number },
  seedRand: () => number = Math.random
): RingPulse[] {
  if (!playing) return pulses
  coolState.value -= dt
  const next = pulses.slice()
  if ((surge > 0.08 && coolState.value <= 0) || next.length < 2) {
    next.push({
      p: seedRand(),
      v: 0.04 + 0.06 * seedRand(),
      len: 0.055 + 0.065 * Math.min(1, Math.max(0, energy)),
      a: 0.65 + 0.45 * Math.min(1, Math.max(0, surge * 4))
    })
    coolState.value = 0.36
  }
  for (const p of next) {
    p.p = (p.p + p.v * dt * (1 + 2.2 * energy)) % 1
    p.a *= Math.pow(0.86, dt)
  }
  return next.filter((p) => p.a > 0.08).slice(-7)
}
