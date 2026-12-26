import * as THREE from 'three'
import type { CaseSkinId } from '../../style/types.ts'

export const BASE_WIN_W = 2.6
export const BASE_WIN_H = 2.6
export const CASE_DEPTH = 0.46
export const CW = 3.84
export const CH = 3.30

export const PART_FACE = 0
export const PART_EDGE = 1
export const PART_RAIL_METAL = 2
export const PART_SPINE_WELL = 3
export const PART_TAB = 4
export const PART_PRINT_ETCH = 5
export const PART_CARRIER = 6
export const PART_DARK = 7
export const PART_PAPER = 8
export const PART_INK = 9
export const PART_LED = 10
export const PART_TOPO = 11
export const PART_RHINE_PLATE = 12
export const PART_ORANGE_PIP = 13

export interface CoverWindowBounds {
  x0: number
  y0: number
  x1: number
  y1: number
  z: number
}

const WIN_Y0 = 0.34
const WIN_Y1 = WIN_Y0 + BASE_WIN_H
const LEFT_WIN_X0 = -1.68
const LEFT_WIN_X1 = LEFT_WIN_X0 + BASE_WIN_W
const RHINE_WIN_X0 = -0.60
const RHINE_WIN_X1 = RHINE_WIN_X0 + 2.50

export function getCoverWindowBounds(skin: CaseSkinId): CoverWindowBounds {
  if (skin === 'rhine') {
    return { x0: RHINE_WIN_X0, y0: WIN_Y0, x1: RHINE_WIN_X1, y1: WIN_Y1, z: 0.198 }
  }
  return { x0: LEFT_WIN_X0, y0: WIN_Y0, x1: LEFT_WIN_X1, y1: WIN_Y1, z: 0.205 }
}

interface MeshBuilder {
  pos: number[]
  norm: number[]
  uv: number[]
  anchor: number[]
  part: number[]
}

function createBuilder(): MeshBuilder {
  return { pos: [], norm: [], uv: [], anchor: [], part: [] }
}

function normalize3(x: number, y: number, z: number): [number, number, number] {
  const len = Math.hypot(x, y, z) || 1
  return [x / len, y / len, z / len]
}

function pushTri(
  b: MeshBuilder,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  n0: [number, number, number],
  n1: [number, number, number],
  n2: [number, number, number],
  uv0: [number, number],
  uv1: [number, number],
  uv2: [number, number],
  a0: [number, number],
  a1: [number, number],
  a2: [number, number],
  partId: number
): void {
  b.pos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])
  b.norm.push(n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n2[0], n2[1], n2[2])
  b.uv.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1])
  b.anchor.push(a0[0], a0[1], a1[0], a1[1], a2[0], a2[1])
  b.part.push(partId, partId, partId)
}

function pushQuad(
  b: MeshBuilder,
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  n0: [number, number, number],
  n1: [number, number, number],
  n2: [number, number, number],
  n3: [number, number, number],
  a0: [number, number],
  a1: [number, number],
  a2: [number, number],
  a3: [number, number],
  partId: number,
  uvQuad: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1]
  ]
): void {
  pushTri(b, p0, p1, p2, n0, n1, n2, uvQuad[0], uvQuad[1], uvQuad[2], a0, a1, a2, partId)
  pushTri(b, p0, p2, p3, n0, n2, n3, uvQuad[0], uvQuad[2], uvQuad[3], a0, a2, a3, partId)
}

function addFlatBox(
  b: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  partFrontBack: number,
  partEdge: number,
  ax0: number,
  ax1: number,
  ay0: number,
  ay1: number
): void {
  const x0 = cx - sx * 0.5
  const x1 = cx + sx * 0.5
  const y0 = cy - sy * 0.5
  const y1 = cy + sy * 0.5
  const z0 = cz - sz * 0.5
  const z1 = cz + sz * 0.5

  const nF: [number, number, number] = [0, 0, 1]
  const nB: [number, number, number] = [0, 0, -1]
  const nT: [number, number, number] = [0, 1, 0]
  const nD: [number, number, number] = [0, -1, 0]
  const nR: [number, number, number] = [1, 0, 0]
  const nL: [number, number, number] = [-1, 0, 0]

  pushQuad(b, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], nF, nF, nF, nF, [ax0, ay0], [ax1, ay0], [ax1, ay1], [ax0, ay1], partFrontBack)
  pushQuad(b, [x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], nB, nB, nB, nB, [ax1, ay0], [ax0, ay0], [ax0, ay1], [ax1, ay1], partFrontBack)
  pushQuad(b, [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], nT, nT, nT, nT, [ax0, ay1], [ax1, ay1], [ax1, ay1], [ax0, ay1], partEdge)
  pushQuad(b, [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], nD, nD, nD, nD, [ax0, ay0], [ax1, ay0], [ax1, ay0], [ax0, ay0], partEdge)
  pushQuad(b, [x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], nR, nR, nR, nR, [ax1, ay0], [ax1, ay0], [ax1, ay1], [ax1, ay1], partEdge)
  pushQuad(b, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], nL, nL, nL, nL, [ax0, ay0], [ax0, ay0], [ax0, ay1], [ax0, ay1], partEdge)
}

function addChamferedBox(
  b: MeshBuilder,
  cx: number,
  cy: number,
  cz: number,
  sx: number,
  sy: number,
  sz: number,
  bevel: number,
  partFrontBack: number,
  partEdge: number,
  ax0: number,
  ax1: number,
  ay0: number,
  ay1: number
): void {
  const bv = Math.min(bevel, sx * 0.25, sy * 0.25, sz * 0.25)
  if (bv <= 0.002) {
    addFlatBox(b, cx, cy, cz, sx, sy, sz, partFrontBack, partEdge, ax0, ax1, ay0, ay1)
    return
  }

  const x0 = cx - sx * 0.5
  const x1 = cx + sx * 0.5
  const y0 = cy - sy * 0.5
  const y1 = cy + sy * 0.5
  const z0 = cz - sz * 0.5
  const z1 = cz + sz * 0.5

  const ix0 = x0 + bv
  const ix1 = x1 - bv
  const iy0 = y0 + bv
  const iy1 = y1 - bv
  const iz0 = z0 + bv
  const iz1 = z1 - bv

  const nF: [number, number, number] = [0, 0, 1]
  const nB: [number, number, number] = [0, 0, -1]
  const nT: [number, number, number] = [0, 1, 0]
  const nD: [number, number, number] = [0, -1, 0]
  const nR: [number, number, number] = [1, 0, 0]
  const nL: [number, number, number] = [-1, 0, 0]

  pushQuad(b, [ix0, iy0, z1], [ix1, iy0, z1], [ix1, iy1, z1], [ix0, iy1, z1], nF, nF, nF, nF, [ax0, ay0], [ax1, ay0], [ax1, ay1], [ax0, ay1], partFrontBack)
  pushQuad(b, [ix1, iy0, z0], [ix0, iy0, z0], [ix0, iy1, z0], [ix1, iy1, z0], nB, nB, nB, nB, [ax1, ay0], [ax0, ay0], [ax0, ay1], [ax1, ay1], partFrontBack)
  pushQuad(b, [ix0, y1, iz1], [ix1, y1, iz1], [ix1, y1, iz0], [ix0, y1, iz0], nT, nT, nT, nT, [ax0, ay1], [ax1, ay1], [ax1, ay1], [ax0, ay1], partEdge)
  pushQuad(b, [ix0, y0, iz0], [ix1, y0, iz0], [ix1, y0, iz1], [ix0, y0, iz1], nD, nD, nD, nD, [ax0, ay0], [ax1, ay0], [ax1, ay0], [ax0, ay0], partEdge)
  pushQuad(b, [x1, iy0, iz1], [x1, iy0, iz0], [x1, iy1, iz0], [x1, iy1, iz1], nR, nR, nR, nR, [ax1, ay0], [ax1, ay0], [ax1, ay1], [ax1, ay1], partEdge)
  pushQuad(b, [x0, iy0, iz0], [x0, iy0, iz1], [x0, iy1, iz1], [x0, iy1, iz0], nL, nL, nL, nL, [ax0, ay0], [ax0, ay0], [ax0, ay1], [ax0, ay1], partEdge)

  const nFT = normalize3(0, 1, 1)
  const nFD = normalize3(0, -1, 1)
  const nFL = normalize3(-1, 0, 1)
  const nFR = normalize3(1, 0, 1)
  const nBT = normalize3(0, 1, -1)
  const nBD = normalize3(0, -1, -1)
  const nBL = normalize3(-1, 0, -1)
  const nBR = normalize3(1, 0, -1)
  const nTL = normalize3(-1, 1, 0)
  const nTR = normalize3(1, 1, 0)
  const nDL = normalize3(-1, -1, 0)
  const nDR = normalize3(1, -1, 0)

  pushQuad(b, [ix0, iy1, z1], [ix1, iy1, z1], [ix1, y1, iz1], [ix0, y1, iz1], nFT, nFT, nFT, nFT, [ax0, ay1], [ax1, ay1], [ax1, ay1], [ax0, ay1], partEdge)
  pushQuad(b, [ix0, y0, iz1], [ix1, y0, iz1], [ix1, iy0, z1], [ix0, iy0, z1], nFD, nFD, nFD, nFD, [ax0, ay0], [ax1, ay0], [ax1, ay0], [ax0, ay0], partEdge)
  pushQuad(b, [x0, iy0, iz1], [ix0, iy0, z1], [ix0, iy1, z1], [x0, iy1, iz1], nFL, nFL, nFL, nFL, [ax0, ay0], [ax0, ay0], [ax0, ay1], [ax0, ay1], partEdge)
  pushQuad(b, [ix1, iy0, z1], [x1, iy0, iz1], [x1, iy1, iz1], [ix1, iy1, z1], nFR, nFR, nFR, nFR, [ax1, ay0], [ax1, ay0], [ax1, ay1], [ax1, ay1], partEdge)

  pushQuad(b, [ix1, iy1, z0], [ix0, iy1, z0], [ix0, y1, iz0], [ix1, y1, iz0], nBT, nBT, nBT, nBT, [ax1, ay1], [ax0, ay1], [ax0, ay1], [ax1, ay1], partEdge)
  pushQuad(b, [ix1, y0, iz0], [ix0, y0, iz0], [ix0, iy0, z0], [ix1, iy0, z0], nBD, nBD, nBD, nBD, [ax1, ay0], [ax0, ay0], [ax0, ay0], [ax1, ay0], partEdge)
  pushQuad(b, [ix0, iy0, z0], [x0, iy0, iz0], [x0, iy1, iz0], [ix0, iy1, z0], nBL, nBL, nBL, nBL, [ax0, ay0], [ax0, ay0], [ax0, ay1], [ax0, ay1], partEdge)
  pushQuad(b, [x1, iy0, iz0], [ix1, iy0, z0], [ix1, iy1, z0], [x1, iy1, iz0], nBR, nBR, nBR, nBR, [ax1, ay0], [ax1, ay0], [ax1, ay1], [ax1, ay1], partEdge)

  pushQuad(b, [x0, iy1, iz0], [x0, iy1, iz1], [ix0, y1, iz1], [ix0, y1, iz0], nTL, nTL, nTL, nTL, [ax0, ay1], [ax0, ay1], [ax0, ay1], [ax0, ay1], partEdge)
  pushQuad(b, [ix1, y1, iz1], [x1, iy1, iz1], [x1, iy1, iz0], [ix1, y1, iz0], nTR, nTR, nTR, nTR, [ax1, ay1], [ax1, ay1], [ax1, ay1], [ax1, ay1], partEdge)
  pushQuad(b, [ix0, y0, iz0], [ix0, y0, iz1], [x0, iy0, iz1], [x0, iy0, iz0], nDL, nDL, nDL, nDL, [ax0, ay0], [ax0, ay0], [ax0, ay0], [ax0, ay0], partEdge)
  pushQuad(b, [x1, iy0, iz0], [x1, iy0, iz1], [ix1, y0, iz1], [ix1, y0, iz0], nDR, nDR, nDR, nDR, [ax1, ay0], [ax1, ay0], [ax1, ay0], [ax1, ay0], partEdge)
}

function addCylinderZ(
  b: MeshBuilder,
  cx: number,
  cy: number,
  zFront: number,
  radius: number,
  depth: number,
  segments: number,
  partId: number,
  ax: number,
  ay: number
): void {
  const zBack = zFront - depth
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2
    const a1 = ((i + 1) / segments) * Math.PI * 2
    const x0 = cx + Math.cos(a0) * radius
    const y0 = cy + Math.sin(a0) * radius
    const x1 = cx + Math.cos(a1) * radius
    const y1 = cy + Math.sin(a1) * radius
    pushTri(b, [cx, cy, zFront], [x0, y0, zFront], [x1, y1, zFront], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0.5, 0.5], [0, 0], [1, 0], [ax, ay], [ax, ay], [ax, ay], partId)
    const nx = Math.cos((a0 + a1) * 0.5)
    const ny = Math.sin((a0 + a1) * 0.5)
    pushQuad(b, [x0, y0, zFront], [x0, y0, zBack], [x1, y1, zBack], [x1, y1, zFront], [nx, ny, 0], [nx, ny, 0], [nx, ny, 0], [nx, ny, 0], [ax, ay], [ax, ay], [ax, ay], [ax, ay], partId)
  }
}

function finalizeGeometry(b: MeshBuilder): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.norm, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2))
  geo.setAttribute('aAnchor', new THREE.Float32BufferAttribute(b.anchor, 2))
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(b.part, 1))
  return geo
}

/**
 * Original RhinE Lab `rcase()` model (.dev/pvlayout/ourcase_layout.py + rhine/light/preview.jpg):
 * Wide frosted glass slab, clear frosted left glass pillar, LEFT vertical archival label card
 * (`NO.001`), RIGHT cover window with corner orange pips, top groove relief & exposed screws.
 */
function buildOriginalRhineLabGeometry(): THREE.BufferGeometry {
  const b = createBuilder()
  const W = 4.24
  const H = 3.34
  const d = 0.44
  const ml = 0.40
  const mr = 0.16
  const mt = 0.34
  const mb = 0.14
  const bv = 0.024

  // Thick clear frosted left glass bar
  addChamferedBox(b, -W * 0.5 + ml * 0.5, H * 0.5, 0, ml, H, d, 0.018, PART_EDGE, PART_EDGE, -1, -1, 0, 1)
  // Right, top & bottom agar-frosted outer rails
  addChamferedBox(b, W * 0.5 - mr * 0.5, H * 0.5, 0, mr, H, d, bv, PART_FACE, PART_EDGE, 1, 1, 0, 1)
  const iw = W - ml - mr
  const icx = -W * 0.5 + ml + iw * 0.5
  addChamferedBox(b, icx, H - mt * 0.5, 0, iw, mt, d, bv, PART_FACE, PART_EDGE, -1, 1, 1, 1)
  addChamferedBox(b, icx, mb * 0.5, 0, iw, mb, d, bv, PART_FACE, PART_EDGE, -1, 1, 0, 0)

  // Inner recessed frosted carrier behind left label & right window
  addFlatBox(b, icx, mb + (H - mt - mb) * 0.5, -0.02, iw - 0.02, H - mt - mb - 0.02, d - 0.10, PART_CARRIER, PART_CARRIER, -1, 1, 0, 1)

  // LEFT vertical white archival label card (rhine/label2r.png + RHINE LAB. LLC / NO.001)
  const lx0 = -1.62
  const lx1 = -0.72
  const ly0 = 1.06
  const ly1 = 2.94
  const lcx = (lx0 + lx1) * 0.5
  const lcy = (ly0 + ly1) * 0.5
  const nF: [number, number, number] = [0, 0, 1]
  pushQuad(
    b,
    [lx0, ly0, d * 0.5 + 0.008],
    [lx1, ly0, d * 0.5 + 0.008],
    [lx1, ly1, d * 0.5 + 0.008],
    [lx0, ly1, d * 0.5 + 0.008],
    nF, nF, nF, nF,
    [-1, 0], [-1, 0], [-1, 1], [-1, 1],
    PART_RHINE_PLATE
  )
  // Dark tray backing under RIGHT display window
  addFlatBox(
    b,
    (RHINE_WIN_X0 + RHINE_WIN_X1) * 0.5,
    (WIN_Y0 + WIN_Y1) * 0.5,
    0.125,
    RHINE_WIN_X1 - RHINE_WIN_X0 + 0.06,
    BASE_WIN_H + 0.06,
    0.02,
    PART_DARK,
    PART_DARK,
    -1,
    1,
    0,
    1
  )

  // Two tiny flush orange top-corner pips flanking the RIGHT display window
  addFlatBox(b, RHINE_WIN_X0 + 0.04, WIN_Y1 - 0.02, d * 0.5 + 0.012, 0.06, 0.06, 0.012, PART_ORANGE_PIP, PART_ORANGE_PIP, -1, -1, 1, 1)
  addFlatBox(b, RHINE_WIN_X1 - 0.04, WIN_Y1 - 0.02, d * 0.5 + 0.012, 0.06, 0.06, 0.012, PART_ORANGE_PIP, PART_ORANGE_PIP, 1, 1, 1, 1)

  // Carved circuit groove along top front rail
  addFlatBox(b, 0.05, H - 0.16, d * 0.5 + 0.004, 2.75, 0.014, 0.006, PART_PRINT_ETCH, PART_PRINT_ETCH, -1, 1, 1, 1)

  // Signature exposed cross-slotted titanium screws + translucent frosted washers (top-right, bottom-left)
  for (const [sx, sy, ax, ay] of [
    [1.98, 3.16, 1, 1],
    [-1.96, 0.18, -1, 0]
  ] as const) {
    addCylinderZ(b, sx, sy, d * 0.5 + 0.008, 0.105, 0.014, 20, PART_EDGE, ax, ay)
    addCylinderZ(b, sx, sy, d * 0.5 + 0.026, 0.068, 0.026, 20, PART_RAIL_METAL, ax, ay)
    addFlatBox(b, sx, sy, d * 0.5 + 0.030, 0.068, 0.012, 0.008, PART_DARK, PART_DARK, ax, ax, ay, ay)
    addFlatBox(b, sx, sy, d * 0.5 + 0.030, 0.012, 0.068, 0.008, PART_DARK, PART_DARK, ax, ax, ay, ay)
  }

  return finalizeGeometry(b)
}

/**
 * Original `theme/art/build_case.py` + `build_room2.py` + `.dev/scene/blackout.py` geometry:
 * Left square/aspect cover window, metallic inner bezel, right archival spine well with upright ∞,
 * label plate, slanted vents, plus skin-authentic details (`blackout` contours & LED vs `archive`/`marble`).
 */
function buildStandardArchiveGeometry(skin: CaseSkinId): THREE.BufferGeometry {
  const b = createBuilder()
  const depth = skin === 'frost' ? CASE_DEPTH * 1.06 : CASE_DEPTH
  const bevel = skin === 'blackout' ? 0.026 : skin === 'frost' ? 0.040 : 0.034
  const railW = 0.145
  const spineX = 1.40

  // Back carrier plate + dark cover tray
  addFlatBox(b, 0, CH * 0.5, -depth * 0.5 + 0.052, CW - 0.06, CH - 0.06, 0.095, PART_CARRIER, PART_CARRIER, -1, 1, 0, 1)
  addFlatBox(b, (LEFT_WIN_X0 + LEFT_WIN_X1) * 0.5, (WIN_Y0 + WIN_Y1) * 0.5, 0.115, BASE_WIN_W + 0.07, BASE_WIN_H + 0.07, 0.024, PART_DARK, PART_DARK, -1, 1, 0, 1)

  // Perimeter chamfered rails
  addChamferedBox(b, 0, railW * 0.5, 0, CW, railW, depth, bevel, PART_FACE, PART_EDGE, -1, 1, 0, 0)
  addChamferedBox(b, 0, CH - railW * 0.5, 0, CW, railW, depth, bevel * 1.08, PART_FACE, PART_EDGE, -1, 1, 1, 1)
  addChamferedBox(b, -CW * 0.5 + railW * 0.5, CH * 0.5, 0, railW, CH - 2 * railW + 0.004, depth, bevel, PART_FACE, PART_EDGE, -1, -1, 0, 1)
  addChamferedBox(b, CW * 0.5 - railW * 0.5, CH * 0.5, 0, railW, CH - 2 * railW + 0.004, depth, bevel, PART_FACE, PART_EDGE, 1, 1, 0, 1)

  // Polished / gloss black inner lip around opening
  addFlatBox(b, 0, railW + 0.011, 0.10, CW - 2 * railW, 0.022, 0.20, PART_RAIL_METAL, PART_RAIL_METAL, -1, 1, 0, 0)
  addFlatBox(b, 0, CH - railW - 0.011, 0.10, CW - 2 * railW, 0.022, 0.20, PART_RAIL_METAL, PART_RAIL_METAL, -1, 1, 1, 1)
  addFlatBox(b, -CW * 0.5 + railW + 0.011, CH * 0.5, 0.10, 0.022, CH - 2 * railW, 0.20, PART_RAIL_METAL, PART_RAIL_METAL, -1, -1, 0, 1)
  addFlatBox(b, CW * 0.5 - railW - 0.011, CH * 0.5, 0.10, 0.022, CH - 2 * railW, 0.20, PART_RAIL_METAL, PART_RAIL_METAL, 1, 1, 0, 1)

  // Right spine well
  addFlatBox(b, spineX, CH * 0.5, 0.025, 0.60, CH - 2 * railW - 0.08, 0.11, PART_SPINE_WELL, PART_SPINE_WELL, 1, 1, 0, 1)

  // Upright miniature ∞ Möbius relief on spine
  const ringCy = 2.42
  const ringZ = 0.135
  const lobeR = 0.105
  const lobeOffset = 0.10
  const ringPartOuter = skin === 'blackout' ? PART_RAIL_METAL : PART_RAIL_METAL
  const ringPartInner = skin === 'blackout' ? PART_INK : PART_TAB
  for (const dy of [-lobeOffset, lobeOffset]) {
    const segs = 14
    for (let i = 0; i < segs; i++) {
      const midA = ((i + 0.5) / segs) * Math.PI * 2
      const x = spineX + Math.cos(midA) * lobeR
      const y = ringCy + dy + Math.sin(midA) * lobeR
      const len = lobeR * ((Math.PI * 2) / segs) * 1.12
      addFlatBox(b, x, y, ringZ, len, 0.024, 0.024, ringPartOuter, ringPartOuter, 1, 1, 0.5, 0.5)
    }
  }
  // Diagonal crossing center inlay bar on mini ∞
  addFlatBox(b, spineX, ringCy, ringZ + 0.014, 0.036, 0.022, 0.012, ringPartInner, ringPartInner, 1, 1, 0.5, 0.5)

  // Spine archival label plate + top rule
  addFlatBox(b, spineX, 1.88, 0.21, 0.50, 0.29, 0.008, PART_PAPER, PART_PAPER, 1, 1, 0.5, 0.5)
  addFlatBox(b, spineX, 2.00, 0.215, 0.45, 0.014, 0.004, PART_INK, PART_INK, 1, 1, 0.5, 0.5)

  if (skin === 'blackout') {
    // Original blackout.py removes calibration ticks and draws white topographic contours + status LED
    const nF: [number, number, number] = [0, 0, 1]
    pushQuad(
      b,
      [1.15, 0.72, 0.11],
      [1.65, 0.72, 0.11],
      [1.65, 1.66, 0.11],
      [1.15, 1.66, 0.11],
      nF, nF, nF, nF,
      [1, 0], [1, 0], [1, 0.5], [1, 0.5],
      PART_TOPO
    )
    addCylinderZ(b, 1.64, 0.39, 0.125, 0.024, 0.016, 16, PART_LED, 1, 0)
  } else {
    // Fine calibration ticks along left side of spine well
    for (let i = 0; i < 16; i++) {
      const major = i % 4 === 0
      addFlatBox(
        b,
        spineX - 0.21 + (major ? 0.016 : 0.008),
        0.72 + i * 0.062,
        0.125,
        major ? 0.056 : 0.028,
        0.007,
        0.008,
        PART_PRINT_ETCH,
        PART_PRINT_ETCH,
        1,
        1,
        0,
        0
      )
    }
  }

  // Bottom-spine vent gills
  for (let i = 0; i < 8; i++) {
    addFlatBox(b, spineX - 0.18 + i * 0.044, 0.54, 0.122, 0.018, 0.14, 0.014, PART_DARK, PART_DARK, 1, 1, 0, 0)
  }

  // Top edge silhouette: Marble retains classic top orange index tab; Archive / Blackout / Frost stay sleek & flush with orange corner pips
  if (skin === 'marble') {
    addFlatBox(b, spineX, CH + 0.004, 0.01, 0.44, 0.028, 0.36, PART_TAB, PART_TAB, 1, 1, 1, 1)
  } else {
    // Two signature flush orange registration corner pips matching white-l2 / blackout-l1 previews
    addFlatBox(b, -CW * 0.5 + 0.11, CH - 0.075, depth * 0.5 + 0.005, 0.055, 0.055, 0.010, PART_ORANGE_PIP, PART_ORANGE_PIP, -1, -1, 1, 1)
    addFlatBox(b, LEFT_WIN_X1 + 0.02, CH - 0.075, depth * 0.5 + 0.005, 0.055, 0.055, 0.010, PART_ORANGE_PIP, PART_ORANGE_PIP, 1, 1, 1, 1)
  }

  // Stepped etched circuit channel lines on front top & bottom rails
  addFlatBox(b, -0.45, CH - 0.065, depth * 0.5 + 0.002, 2.0, 0.009, 0.004, PART_PRINT_ETCH, PART_PRINT_ETCH, -1, 1, 1, 1)
  addFlatBox(b, -0.25, 0.065, depth * 0.5 + 0.002, 2.2, 0.009, 0.004, PART_PRINT_ETCH, PART_PRINT_ETCH, -1, 1, 0, 0)

  // Titanium screws (top right, bottom left)
  addCylinderZ(b, CW * 0.5 - 0.20, CH - 0.20, depth * 0.5 + 0.004, 0.050, 0.018, 14, PART_RAIL_METAL, 1, 1)
  addCylinderZ(b, -CW * 0.5 + 0.20, 0.20, depth * 0.5 + 0.004, 0.050, 0.018, 14, PART_RAIL_METAL, -1, 0)

  return finalizeGeometry(b)
}

export function buildCaseGeometryForSkin(skin: CaseSkinId): THREE.BufferGeometry {
  if (skin === 'rhine') {
    return buildOriginalRhineLabGeometry()
  }
  return buildStandardArchiveGeometry(skin)
}

export function buildCoverWindowGeometryForSkin(skin: CaseSkinId): THREE.BufferGeometry {
  const { x0, y0, x1, y1, z } = getCoverWindowBounds(skin)
  const aLeft = skin === 'rhine' ? -1 : -1
  const aRight = skin === 'rhine' ? 1 : 1
  const pos = [x0, y0, z, x1, y0, z, x1, y1, z, x0, y0, z, x1, y1, z, x0, y1, z]
  const uv = [0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]
  const anchor = [aLeft, 0, aRight, 0, aRight, 1, aLeft, 0, aRight, 1, aLeft, 1]

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setAttribute('aAnchor', new THREE.Float32BufferAttribute(anchor, 2))
  return geo
}

// Legacy alias kept clean if referenced
export function buildCoverWindowGeometry(): THREE.BufferGeometry {
  return buildCoverWindowGeometryForSkin('archive')
}
