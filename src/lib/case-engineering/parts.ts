import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

export type Hole = [x: number, y: number, width: number, height: number, cut: number, angle?: number]
export type Stock = T.MeshStandardMaterial

export function alloy(name: string, color: number, metalness = 0.68, roughness = 0.34) {
  return Object.assign(new T.MeshStandardMaterial({ color, metalness, roughness }), { name })
}

export function laminate(name: string, color: number, opacity: number) {
  return Object.assign(
    new T.MeshPhysicalMaterial({
      color,
      transparent: true,
      depthWrite: false,
      opacity,
      roughness: 0.18,
      clearcoat: 0.8,
      clearcoatRoughness: 0.12,
      side: T.DoubleSide
    }),
    { name }
  )
}

// Exterior corners follow a continuous arc; the independent internal cutouts
// keep the first edition's machined facets.
function roundedOutline(w: number, h: number, radius: number) {
  const a = w / 2 - radius
  const b = h / 2 - radius
  const path = new T.Shape()
  const turn = Math.PI / 2
  const corners = [
    [a, b],
    [-a, b],
    [-a, -b],
    [a, -b]
  ]
  corners.forEach(([x, y], i) => {
    path.absarc(x, y, radius, turn * i, turn * (i + 1), false)
  })
  path.closePath()
  return path
}

function outline(x: number, y: number, w: number, h: number, cut: number) {
  const a = w / 2,
    b = h / 2
  return [
    [-a + cut, -b],
    [a - cut, -b],
    [a, -b + cut],
    [a, b - cut],
    [a - cut, b],
    [-a + cut, b],
    [-a, b - cut],
    [-a, -b + cut]
  ].map(([u, v]) => new T.Vector2(x + u, y + v))
}

// Batch static details per finish WITHIN one moving part. Contacts and pins
// stay three-dimensional even under magnification or at grazing angles.
export class Part {
  readonly group = new T.Group()
  private batches = new Map<Stock, T.BufferGeometry[]>()

  constructor(name: string) {
    this.group.name = name
  }

  add(mat: Stock, geo: T.BufferGeometry, x = 0, y = 0, z = 0) {
    if (geo.index) {
      const old = geo
      geo = old.toNonIndexed()
      old.dispose()
    }
    geo.translate(x, y, z)
    if (!this.batches.has(mat)) this.batches.set(mat, [])
    this.batches.get(mat)!.push(geo)
  }

  box(m: Stock, x: number, y: number, z: number, w: number, h: number, d: number, angle = 0) {
    this.add(m, new T.BoxGeometry(w, h, d).rotateZ(angle), x, y, z)
  }

  disk(m: Stock, x: number, y: number, z: number, r: number, d: number, n = 24) {
    this.add(m, new T.CylinderGeometry(r, r, d, n).rotateX(Math.PI / 2), x, y, z)
  }

  plate(
    m: Stock,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    cut: number,
    holes: Hole[] = [],
    bevel = 0.006,
    rounded = false
  ) {
    const b = Math.min(bevel, d * 0.32)
    const shape = rounded
      ? roundedOutline(w - 2 * b, h - 2 * b, cut - b)
      : new T.Shape(outline(0, 0, w - 2 * b, h - 2 * b, cut))
    for (const [cx, cy, sw, sh, c, angle] of holes) {
      const center = new T.Vector2(cx - x, cy - y)
      const points = outline(center.x, center.y, sw + 2 * b, sh + 2 * b, c)
      if (angle) for (const pt of points) pt.rotateAround(center, angle)
      shape.holes.push(new T.Path(points))
    }
    const depth = d - 2 * b
    const geo = new T.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: b > 0,
      bevelThickness: b,
      bevelSize: b,
      curveSegments: 7,
      bevelSegments: rounded ? 4 : 2
    })
    this.add(m, geo, x, y, z - depth / 2)
  }

  decal(
    map: T.Texture,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    back = false,
    alpha = false
  ) {
    const m = alloy(map.name, 0xffffff, 0.06, 0.52)
    m.map = map
    if (alpha) {
      m.transparent = true
      m.depthWrite = false
    }
    const plane = new T.PlaneGeometry(w, h)
    if (back) plane.rotateY(Math.PI)
    this.add(m, plane, x, y, z)
    return m
  }

  finish() {
    for (const [m, pieces] of this.batches) {
      const geometry = pieces.length === 1 ? pieces[0] : mergeGeometries(pieces)
      if (pieces.length > 1) pieces.forEach((p) => p.dispose())
      if (m.normalMap) {
        // Batches are triangle soups. Preserve every hard edge and UV seam.
        const count = geometry.getAttribute('position').count
        geometry.setIndex(Array.from({ length: count }, (_, i) => i))
        geometry.computeTangents()
        const tangent = geometry.getAttribute('tangent')
        const normal = geometry.getAttribute('normal')
        const v = new T.Vector3()
        for (let i = 0; i < count; i++) {
          if (v.fromBufferAttribute(tangent, i).lengthSq() > 0.99) continue
          // Bevels with a collapsed UV triangle still need a valid basis.
          const n = new T.Vector3().fromBufferAttribute(normal, i)
          if (Math.abs(n.y) < 0.9) v.set(0, 1, 0)
          else v.set(1, 0, 0)
          v.cross(n).normalize()
          tangent.setXYZW(i, v.x, v.y, v.z, 1)
        }
      }
      const mesh = new T.Mesh(geometry, m)
      mesh.name = this.group.name + ' / ' + m.name
      mesh.renderOrder = m.transparent ? (m.map ? 5 : 2) : 0
      this.group.add(mesh)
    }
    this.batches.clear()
    return this.group
  }
}

export function artwork(
  name: string,
  width: number,
  height: number,
  paint: (c: CanvasRenderingContext2D) => void,
  settings?: CanvasRenderingContext2DSettings
) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  paint(canvas.getContext('2d', settings)!)
  const map = new T.CanvasTexture(canvas)
  map.colorSpace = T.SRGBColorSpace
  map.anisotropy = 8
  map.name = name
  return map
}

export function print(
  c: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  color: string,
  font = 'Consolas,monospace'
) {
  c.font = 'bold ' + size + 'px ' + font
  c.fillStyle = color
  c.fillText(text, x, y)
}
