import * as T from 'three'
import type { LoadedCaseModel } from '../archive/stage3d/modelLoader.ts'
import { alloy, artwork, laminate, Part, print, type Hole, type Stock } from './parts.ts'
import { finishes } from './finishes.ts'
import { circuit } from './circuit.ts'
import { RHINE_MOBIUS_FULL } from '../style/brandIcon.ts'

export const skins = ['archive', 'blackout', 'rhine'] as const
export type Skin = (typeof skins)[number]
export const parts = [
  ['背板', 'Backplate'],
  ['散热组件', 'Heat sink'],
  ['电路板', 'Logic board'],
  ['承力框', 'Chassis'],
  ['媒体层', 'Media carrier'],
  ['索引模块', 'Index'],
  ['前面板', 'Bezel'],
  ['透明视窗', 'Lens'],
  ['锁紧件', 'Fasteners']
] as const

// Common envelope uses the thick shell's Z coordinates. The thin Lab stack
// scales in depth only. All datum planes and window apertures follow the GLB.
export async function makeAssembly(
  model: LoadedCaseModel,
  cover: T.Texture,
  options?: { variant?: 'v3' | 'v4'; exteriorOnly?: boolean }
) {
  const isV3 = options?.variant === 'v3'
  const {
    size: { w, h, d },
    skin
  } = model
  const lab = skin === 'rhine',
    dark = skin === 'blackout'
  const scale = d / 0.46
  const { x0, x1, y0, y1, z } = model.cover
  const cx = (x0 + x1) / 2,
    cy = (y0 + y1 - h) / 2,
    side = x1 - x0,
    surface = z / scale
  const aperture: Hole = [cx, cy, side + 0.013, side + 0.013, 0.012]
  const ox = w / 2 - 0.115,
    oy = h / 2 - 0.115
  const bolts = [
    [-ox, oy],
    [ox, oy],
    [-ox, -oy],
    [ox, -oy]
  ]
  const pass: Hole[] = bolts.map(([x, y]) => [x, y, 0.08, 0.08, 0.023])
  const corner = 0.056
  const mats = new Set<T.Material>()
  const base = dark
    ? alloy('Anodised Al', 0x30353a, 0.76, 0.31)
    : alloy('Silk polymer', 0xdeddd5, 0.18, 0.38)
  const rim = alloy('Cut titanium', dark ? 0x969da4 : 0xc1c5c6, 0.79, 0.28)
  const shadow = alloy('Seal', 0x141719, 0.12, 0.58)
  const graphite = alloy('Graphite', 0x343838, 0.58)
  const amber = alloy('Signal', 0xff6900, 0.14)
  amber.emissive.setHex(0xff5100).multiplyScalar(0.32)
  const copper = alloy('Copper', 0xcd7840, 0.78, 0.28)
  const sharedFinishes = await finishes(dark, base, [rim, graphite, copper])
  const textures = new Set<T.Texture>()
  const crystal = laminate('Agar', 0x9cbfc3, 0.31)
  const lens = laminate('Coated glass', lab ? 0x749ba5 : 0x638490, lab ? 0.135 : 0.115)
  const outer = lab ? crystal : base
  const list: T.Group[] = []
  const travel: T.Vector3[] = []
  function layer(group: T.Group, dx: number, dy: number, dz: number) {
    group.scale.z = scale
    group.userData.part = list.length
    list.push(group)
    travel.push(new T.Vector3(dx, dy, dz))
  }

  // Take a private copy of the original signature meshes. Only maps are
  // borrowed from the archive cache and shared finish cache. No shader or material state is shared.
  const borrowed = new Set<T.Texture>([cover, ...sharedFinishes])
  function transplant(p: Part, pattern: RegExp, front: number) {
    for (const part of model.parts) {
      if (!pattern.test(part.name)) continue
      const stock = (part.material as Stock).clone()
      if (stock.map) {
        if (/Decal_R_/i.test(part.name)) {
          // Keep the original wordmarks and outlines, omit the hatching from
          // the transparent front and the bar code on the Lab index.
          const source = stock.map.image as ImageBitmap | HTMLImageElement
          const label = /Label/i.test(part.name)
          const clean = artwork(part.name, source.width, source.height, (c) => {
            c.drawImage(source, 0, 0)
            c.scale(source.width, source.height)
            if (label) {
              c.fillStyle = '#f3f1ed'
              c.fillRect(0.69, 0.06, 0.3, 0.17)
            } else {
              // The index moves independently of the front frame. Remove
              // its printed separator as well as the hatching in the aperture.
              c.clearRect(0.115, 0.72, 0.21, 0.176)
              c.clearRect(0.68, 0.79, 0.222, 0.132)
            }
          })
          clean.flipY = stock.map.flipY
          stock.map = clean
        } else borrowed.add(stock.map)
      }
      const geo = part.geometry.clone()
      geo.computeBoundingBox()
      const top = geo.boundingBox!.max.z
      if (/topographic/i.test(part.name)) {
        // Fit the contours between the serial plate and the air inlet.
        const { min, max } = geo.boundingBox!
        geo.translate(0, -min.y, front - top)
        geo.scale(1, 0.59 / (max.y - min.y), 1)
        geo.translate(0, -0.73, 0)
      } else geo.translate(0, -h / 2, front - top)
      p.add(stock, geo)
    }
  }

  const rear = new Part('01 Armoured back')
  const vents: Hole[] = []
  for (let i = 0; i < 10; i++) vents.push([-0.69 + i * 0.158, 0.91, 0.073, 0.67, 0.028])
  rear.plate(outer, 0, 0, -0.2, w, h, 0.06, corner, [...pass, ...vents], 0.012, true)
  rear.plate(lab ? rim : graphite, 0, 0, -0.159, w - 0.32, h - 0.33, 0.02, 0.09, [
    [0, 0.9, 1.68, 0.82, 0.07],
    [-0.76, -0.46, 1.55, 1.45, 0.15],
    [0.94, -0.46, 1.19, 1.45, 0.12]
  ])
  for (const s of [-1, 1]) {
    rear.plate(rim, s * (w / 2 - 0.27), 0, -0.151, 0.096, h - 0.63, 0.037, 0.025)
    rear.plate(graphite, s * 1.28, 0.89, -0.151, 0.64, 0.86, 0.035, 0.064)
    rear.plate(graphite, s * (w / 2 - 0.34), 0, -0.236, 0.16, h - 0.66, 0.012, 0.04)
    rear.plate(rim, s * 1.335, -0.5, -0.236, 0.075, 1.11, 0.012, 0.017)
    for (const y of [-1.13, 0.13]) {
      rear.disk(graphite, s * 1.33, y, -0.24, 0.06, 0.019)
      rear.disk(rim, s * 1.33, y, -0.252, 0.042, 0.009)
      rear.disk(shadow, s * 1.33, y, -0.258, 0.022, 0.004, 6)
    }

    rear.plate(graphite, s * 1.13, 0.91, -0.239, 0.44, 0.7, 0.016, 0.05)
    rear.disk(amber, s * 1.13, 1.12, -0.25, 0.032, 0.009)
  }
  rear.decal(
    nameplate(skin === 'rhine' ? 'RHINE LAB' : skin.toUpperCase(), dark),
    0,
    -0.51,
    -0.232,
    2.48,
    0.96,
    true
  )
  rear.decal(nameplate('AARE  /  STRUCTURE', true), -0.79, -0.54, -0.166, 1.41, 0.546)
  for (const [x, y] of bolts) {
    rear.disk(rim, x, y, -0.181, 0.084, 0.111)
    rear.disk(shadow, x, y, -0.181, 0.04, 0.114)
  }
  layer(rear.finish(), 0, 0, -7.65)

  const heat = new Part('02 Heat exchanger')
  heat.plate(graphite, 0, 0.9, -0.148, 1.74, 0.87, 0.03, 0.067)
  for (let i = 0; i < 17; i++)
    heat.box(i % 4 === 0 ? rim : base, -0.76 + 0.095 * i, 0.9, -0.124, 0.044, 0.72, 0.017)
  for (const y of [0.61, 1.19]) heat.plate(copper, 0, y, -0.109, 1.62, 0.049, 0.01, 0.013)
  for (const s of [-1, 1]) {
    heat.disk(rim, s * 0.795, 0.9, -0.12, 0.045, 0.03)
    heat.disk(shadow, s * 0.795, 0.9, -0.108, 0.023, 0.01, 6)
  }
  layer(heat.finish(), 0, 1.55, -4.63)
  layer(options?.exteriorOnly ? new T.Group() : circuit(lab), 0, 0, -3.54)

  const frame = new Part('04 Load frame')
  const spineX = lab ? -1.24 : 1.46
  const windowX = lab ? 0.64 : -0.397
  frame.plate(
    rim,
    0,
    0,
    0.037,
    w - 0.018,
    h - 0.018,
    0.083,
    corner - 0.009,
    [
      ...pass,
      [windowX, 0.02, side - 0.22, side - 0.22, 0.17],
      [spineX, 0.01, lab ? 0.85 : 0.46, 2.43, 0.088]
    ],
    0.012,
    true
  )
  frame.plate(shadow, 0, 0, 0.086, w - 0.24, h - 0.24, 0.014, 0.098, [[0, 0, w - 0.37, h - 0.37, 0.09]])
  for (const s of [-1, 1]) {
    const x = s * (w / 2 - 0.056)
    frame.plate(outer, x, 0, -0.047, 0.112, h - 0.48, 0.239, 0.027)
    frame.box(shadow, s * (w / 2 - 0.004), 0, -0.049, 0.01, h - 1.03, 0.167)
    for (const sign of [-1, 1]) {
      frame.box(rim, s * (w / 2 - 0.004), sign * (h / 2 - 0.34), -0.04, 0.018, 0.148, 0.175)
      if (isV3) frame.box(amber, s * (w / 2 + 0.007), sign * (h / 2 - 0.34), -0.04, 0.009, 0.037, 0.13)
    }
    frame.plate(base, 0, s * (h / 2 - 0.049), -0.047, w - 0.5, 0.098, 0.24, 0.02)
    frame.plate(graphite, spineX, s * 1.34, 0.092, lab ? 0.92 : 0.47, 0.148, 0.023, 0.031)
    // Pins stay behind the index cartridge until it is withdrawn.
    if (!lab) {
      for (let i = -3; i <= 3; i++)
        frame.box(copper, spineX + i * 0.05, s * 1.297, 0.105, 0.028, 0.052, 0.006)
    }
  }
  for (const [x, y] of bolts) {
    frame.disk(graphite, x, y, -0.012, 0.081, 0.187)
    frame.disk(rim, x, y, 0.081, 0.068, 0.016)
    frame.disk(shadow, x, y, 0.09, 0.039, 0.005)
  }
  layer(frame.finish(), 0, 0, 0.28)

  const tray = new Part('05 Media carrier')
  tray.plate(graphite, cx, cy, 0.114, side, side, 0.032, 0.034)
  tray.plate(shadow, cx, cy, (0.13 + surface - 0.002) / 2, side, side, surface - 0.132, 0.009)
  const picture = tray.decal(cover, cx, cy, surface, side, side)
  picture.name = 'Media'
  picture.color.setHex(0x222222)
  picture.emissiveMap = cover
  picture.emissive.setHex(0xffffff)
  picture.toneMapped = false
  tray.decal(nameplate('MEDIA   /   01', true), cx, cy, 0.097, side * 0.73, side * 0.282, true)
  for (let i = -15; i <= 15; i++)
    tray.box(copper, cx + i * 0.052, cy - side / 2 + 0.085, 0.095, 0.031, 0.141, 0.005)
  layer(tray.finish(), 0, 0, 3.67)

  const id = new Part('06 Index module')
  const bw = lab ? 1.035 : 0.602,
    ix = lab ? -1.235 : 1.46
  id.plate(lab ? crystal : graphite, ix, 0, 0.138, bw, 2.7, 0.064, 0.035)
  id.plate(lab ? base : shadow, ix, lab ? 0.52 : 0.627, 0.176, bw - 0.045, lab ? 1.63 : 1.416, 0.012, 0.033)
  if (lab) {
    transplant(id, /Decal_R_Label/i, 0.19)
    id.decal(serial(false, true), ix, 0.39, 0.19, 0.982, 0.89)
    if (isV3) {
      id.disk(rim, ix, -1.14, 0.178, 0.059, 0.018)
      id.disk(amber, ix, -1.14, 0.191, 0.036, 0.009)
    }
  } else {
    // Keep all interlocked rings in their original relative Z positions.
    for (const part of model.parts.filter((p) => /ring|mini|index.orange/i.test(p.name))) {
      const mat = (part.material as Stock).clone()
      id.add(mat, part.geometry.clone().translate(0, -h / 2, 0.088))
    }
    id.decal(serial(dark, false), ix, 0.17, 0.19, 0.549, 0.495)
    if (dark) transplant(id, /topographic/i, 0.191)
    if (isV3) {
      id.disk(rim, ix, -1.21, 0.178, 0.053, 0.017)
      id.disk(amber, ix, -1.21, 0.19, 0.033, 0.009)
    }
  }
  // A recessed backing is visible through the seven actual cutouts.
  const ventY = lab ? -0.7 : dark ? -0.94 : -0.7
  const ventW = lab ? 0.847 : 0.517
  const ventH = lab ? 0.52 : dark ? 0.266 : 0.37
  const slots: Hole[] = []
  for (let i = -3; i <= 3; i++) {
    const x = ix + i * (lab ? 0.091 : 0.056)
    slots.push([x, ventY, lab ? 0.037 : 0.021, lab ? 0.31 : dark ? 0.14 : 0.198, 0.008, -0.34])
  }
  id.plate(shadow, ix, ventY, 0.173, ventW, ventH, 0.006, 0.027)
  id.plate(rim, ix, ventY, 0.185, ventW, ventH, 0.018, 0.027, slots, 0.003)
  layer(id.finish(), 0, -1.65, lab ? 3.41 : 3.82)

  const face = new Part('07 Aperture bezel')
  face.plate(
    outer,
    0,
    0,
    0.161,
    w,
    h,
    0.129,
    corner,
    [...pass, aperture, [ix, 0, bw + 0.019, 2.721, 0.04]],
    0.013,
    true
  )
  face.plate(
    lab ? rim : graphite,
    cx,
    cy,
    0.22,
    side + 0.086,
    side + 0.086,
    0.026,
    0.021,
    [aperture],
    0.005
  )
  if (lab) {
    face.plate(crystal, -2.017, 0, 0.231, 0.382, 2.99, 0.01, 0.06)
    transplant(face, /Decal_R_Etch/i, 0.243)
  }
  for (const s of [-1, 1]) {
    for (const y of [-0.59, 0.59]) {
      face.disk(shadow, s * (w / 2 - 0.09), y, 0.229, 0.043, 0.006)
      face.disk(rim, s * (w / 2 - 0.09), y, 0.235, 0.034, 0.008)
      face.disk(graphite, s * (w / 2 - 0.09), y, 0.24, 0.018, 0.004, 6)
    }
  }
  if (isV3) {
    for (const s of [-1, 1]) {
      const x = s * (w / 2 - 0.087)
      for (const sign of [-1, 1]) {
        face.plate(lab ? rim : graphite, x, sign * (h / 2 - 0.477), 0.23, 0.1, 0.438, 0.011, 0.019)
        face.box(amber, x, sign * (h / 2 - 0.338), 0.238, 0.063, 0.091, 0.009)
      }
    }
  }
  if (!lab) {
    face.plate(graphite, ix, h / 2 - 0.068, 0.047, 0.49, 0.217, 0.349, 0.049)
    face.plate(amber, ix, h / 2 + 0.031, 0.207, 0.335, 0.043, 0.034, 0.009)
  }
  layer(face.finish(), 0, 0, lab ? 7.37 : 6.96)

  const glass = new Part('08 Optical laminate')
  const gz = lab ? 0.251 : 0.19
  glass.plate(lens, cx, cy, gz, side - 0.003, side - 0.003, 0.021, 0.027)
  glass.plate(
    laminate('Polished edge', 0x415555, 0.83),
    cx,
    cy,
    gz + 0.008,
    side,
    side,
    0.014,
    0.02,
    [[cx, cy, side - 0.034, side - 0.034, 0.014]],
    0.002
  )
  glass.decal(hud(), cx, cy, gz + 0.017, side, side, false, true)
  layer(glass.finish(), 0, 0, lab ? 10.39 : 10.74)

  const locks = new Part('09 Captive locks')
  for (const [x, y] of bolts) {
    locks.disk(rim, x, y, 0.045, 0.033, 0.368)
    for (let j = 0; j < 9; j++) locks.disk(graphite, x, y, -0.136 + j * 0.019, 0.037, 0.009)
    locks.disk(shadow, x, y, 0.231, 0.095, 0.011)
    locks.disk(rim, x, y, 0.238, 0.076, 0.019, 32)
    locks.disk(dark ? graphite : base, x, y, 0.249, 0.061, 0.007)
    locks.disk(shadow, x, y, 0.254, 0.035, 0.005, 6)
    locks.disk(graphite, x, y, 0.257, 0.022, 0.003, 6)
  }
  layer(locks.finish(), 0, 0, lab ? 8.35 : 7.82)

  const root = new T.Group()
  root.name = 'AarE / ' + skin
  root.add(...list)
  root.traverse((mesh) => {
    if (mesh instanceof T.Mesh) {
      mats.add(mesh.material)
      if (mesh.material.map && !borrowed.has(mesh.material.map)) textures.add(mesh.material.map)
    }
  })
  function separate(t: number, groups: T.Object3D[] = list) {
    const u = T.MathUtils.clamp(t, 0, 1)
    groups.forEach((group, i) => {
      const f = T.MathUtils.smoothstep(u, i === 8 ? 0 : 0.08, i === 8 ? 0.65 : 1)
      group.position.copy(travel[i]).multiplyScalar(f)
      // Wait for the bezel to clear before withdrawing the auxiliary modules.
      if (travel[i].y) group.position.y = travel[i].y * T.MathUtils.smoothstep(u, 0.26, 1)
    })
  }
  function clipFor(copy: T.Group) {
    const times: number[] = []
    const values = copy.children.map(() => [] as number[])
    const pose = copy.children.map((child) => child.position.clone())
    // A hold at both ends makes the animation loop cleanly in glTF viewers.
    for (let frame = 0; frame <= 108; frame++) {
      const seconds = frame / 24
      times.push(seconds)
      separate((Math.min(seconds, 4.5 - seconds) - 0.28) / 1.47, copy.children)
      copy.children.forEach((child, i) => values[i].push(...child.position.toArray()))
    }
    const tracks = copy.children.map((child, i) => {
      child.position.copy(pose[i])
      return new T.VectorKeyframeTrack(child.uuid + '.position', times, values[i])
    })
    return new T.AnimationClip('AarE — Disassemble and return', -1, tracks)
  }
  return {
    root,
    list,
    travel,
    separate,
    clipFor,
    dispose() {
      root.removeFromParent()
      root.traverse((m) => {
        if (m instanceof T.Mesh) m.geometry.dispose()
      })
      mats.forEach((m) => m.dispose())
      textures.forEach((t) => t.dispose())
    }
  }
}

function nameplate(title: string, dark: boolean) {
  return artwork('Type plate', 1024, 396, (c) => {
    const ink = dark ? '#ecece6' : '#151717'
    c.fillStyle = dark ? '#242625' : '#e9e7df'
    c.fillRect(0, 0, 1024, 396)
    print(c, 'AarE', 32, 133, 118, ink, 'Arial')
    print(c, title, 365, 86, 42, ink)
    print(c, 'TRIBUTARY TERMINAL    /    SYSTEM 04', 366, 134, 26, ink)
    print(c, 'ARCHIVE SYSTEM    /    CH', 32, 241, 36, ink)
    print(c, 'SERIAL   AE-0402    •    REV 01', 36, 338, 27, ink)
    for (let j = 0; j < 71; j++) c.fillRect(629 + j * 5, 211, j % 4 === 0 ? 4 : 1.9, 133)
    c.fillStyle = '#ff6900'
    c.fillRect(952, 61, 32, 32)
  })
}

function serial(dark: boolean, lab: boolean) {
  return artwork('Index paper', 600, 540, (c) => {
    const ink = dark ? '#efefea' : '#191b1b'
    c.fillStyle = dark ? '#161819' : '#f3f1ea'
    c.fillRect(0, 0, 600, 540)
    print(c, 'AarE', 31, 140, 128, ink, 'Arial')
    print(c, lab ? 'LAB   /   CLEAR' : 'ARCHIVE   /   04', 33, 256, 49, ink)
    print(c, lab ? 'RL  001' : 'AE  0402', 30, 409, 98, ink)
    print(c, 'TRIBUTARY    01–04', 30, 499, 44, ink)
    c.save()
    c.translate(471, 96)
    c.scale(3.5, 3.5)
    c.strokeStyle = '#ff6e00'
    c.lineWidth = 4
    c.stroke(new Path2D(RHINE_MOBIUS_FULL))
    c.restore()
  })
}

function hud() {
  return artwork('Optical register', 1024, 1024, (c) => {
    // Recess the clear laminate optically without obscuring the cover.
    const edge = c.createLinearGradient(0, 0, 0, 29)
    edge.addColorStop(0, '#07111493')
    edge.addColorStop(0.32, '#07111429')
    edge.addColorStop(1, '#07111400')
    for (let i = 0; i < 4; i++) {
      c.fillStyle = edge
      c.fillRect(0, 0, 1024, 29)
      c.translate(1024, 0)
      c.rotate(Math.PI / 2)
    }
    const ice = '#edffff'
    c.strokeStyle = '#2e494f88'
    c.lineWidth = 3
    c.strokeRect(9, 9, 1006, 1006)
    c.fillStyle = '#0714148a'
    c.fillRect(0, 925, 1024, 99)
    print(c, 'A / 04', 44, 986, 33, ice)
    print(c, 'MEDIA    •    01', 708, 985, 24, ice)
    c.fillStyle = ice
    for (let i = 0; i < 4; i++) {
      c.fillRect(21, 21, 52, 4)
      c.fillRect(21, 21, 4, 52)
      c.translate(1024, 0)
      c.rotate(Math.PI / 2)
    }
    const g = c.createLinearGradient(0, 0, 1024, 724)
    g.addColorStop(0, '#ffffff18')
    g.addColorStop(0.38, '#ffffff24')
    g.addColorStop(0.381, '#ffffff05')
    g.addColorStop(0.65, '#ffffff00')
    g.addColorStop(1, '#ffffff20')
    c.fillStyle = g
    c.fillRect(0, 0, 1024, 1024)
  })
}
