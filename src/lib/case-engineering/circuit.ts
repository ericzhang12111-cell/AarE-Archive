import { alloy, artwork, Part, print } from './parts.ts'
import { RHINE_MOBIUS_FULL } from '../style/brandIcon.ts'

// Coordinates on the solder mask, origin at top left. The same footprint
// table drives the silk, fan-out, QFP contacts, and package bodies.
const packages: [number, number, number, number, string][] = [
  [145, 126, 76, 76, 'AarE'],
  [62, 69, 44, 36, 'IO-4'],
  [62, 127, 44, 36, 'IO-5'],
  [228, 62, 46, 30, 'M01'],
  [228, 112, 46, 30, 'M02'],
  [228, 162, 46, 30, 'M03'],
  [228, 212, 46, 30, 'M04'],
  [57, 218, 37, 37, 'CLK'],
  [144, 220, 46, 28, 'X-16'],
  [303, 179, 31, 31, 'PWR'],
  [303, 226, 31, 31, 'DAC']
]
const W = 352,
  H = 286
const px = (x: number) => (x - W / 2) / 100
const py = (y: number) => (H / 2 - y) / 100
const holes = [
  [11, 11],
  [W - 11, 11],
  [11, H - 11],
  [W - 11, H - 11]
]
const banks = [
  [16, 46, 14],
  [16, 180, 13],
  [97, 37, 8],
  [112, 43, 6],
  [189, 34, 30],
  [267, 31, 12],
  [267, 145, 17],
  [334, 144, 24],
  [86, 178, 14],
  [171, 179, 10],
  [278, 158, 16]
]

function mask(lab: boolean, rear: boolean) {
  return artwork(rear ? 'Ground plane' : 'Signal plane', W * 6, H * 6, (c) => {
    c.scale(6, 6)
    if (rear) {
      c.translate(W, 0)
      c.scale(-1, 1)
    }
    const silk = lab ? '#465758' : '#e1e4da'
    c.fillStyle = lab ? '#9cb3ae' : '#16292b'
    c.fillRect(0, 0, W, H)
    c.lineWidth = 0.38
    c.strokeStyle = lab ? '#6d8785' : '#344343'
    for (let i = 6; i < W; i += 4) {
      c.beginPath()
      c.moveTo(i, 4)
      c.lineTo(i, 72)
      c.lineTo(i - 20, 92)
      c.lineTo(i - 20, 176)
      c.lineTo(i, 196)
      c.lineTo(i, H - 4)
      c.stroke()
    }
    for (const [x, y, w, h] of packages) {
      c.save()
      c.translate(x, y)
      for (let side = 0; side < 4; side++) {
        const a = side % 2 ? h : w,
          b = side % 2 ? w : h
        const count = Math.floor(a / 2.6) - 2
        for (let j = 0; j < count; j++) {
          const u = (j - (count - 1) / 2) * 2.6,
            v = b / 2 + 2
          const l = 7 + (j % 5) * 0.86,
            s = u * 0.26
          const end = v + l + Math.abs(s) + 4 + ((j * 17 + side) % 6) * 2
          c.beginPath()
          c.moveTo(u, v)
          c.lineTo(u, v + l)
          c.lineTo(u + s, v + l + Math.abs(s))
          c.lineTo(u + s, end)
          c.strokeStyle = lab ? '#31474b' : j % 9 === 0 ? '#ac894d' : '#53706a'
          c.lineWidth = j % 9 === 0 ? 0.67 : 0.48
          c.stroke()
          c.beginPath()
          c.arc(u + s, end, 0.78, 0, Math.PI * 2)
          c.fillStyle = lab ? '#a38355' : '#bcaa77'
          c.fill()
          c.beginPath()
          c.arc(u + s, end, 0.43, 0, Math.PI * 2)
          c.fillStyle = '#152325'
          c.fill()
        }
        c.rotate(Math.PI / 2)
      }
      c.restore()
    }
    if (rear) return
    for (const [x, y] of [
      [136, 49],
      [311, 271],
      [43, 27],
      [140, 255],
      [291, 14]
    ]) {
      for (let j = 0; j < 9; j++)
        for (let i = 0; i < 3; i++) {
          c.strokeStyle = lab ? '#6a5535' : '#caa875'
          c.lineWidth = 0.52
          c.beginPath()
          c.arc(x + j * 2.85, y + i * 2.85, 0.97, 0, Math.PI * 2)
          c.stroke()
        }
    }
    c.strokeStyle = silk
    c.lineWidth = 0.4
    for (const [x, y, w, h, label] of packages) {
      c.strokeRect(x - w / 2 - 3, y - h / 2 - 3, w + 6, h + 6)
      print(c, label === 'AarE' ? 'U01   /   MEDIA PROCESSOR' : label, x - w / 2, y - h / 2 - 4, 3.1, silk)
      c.fillRect(x - w / 2 - 5, y - h / 2 - 5, 2, 2)
      const shade = c.createLinearGradient(0, y - h / 2, 0, y + h / 2 + 6)
      shade.addColorStop(0, '#0003')
      shade.addColorStop(1, '#0009')
      c.fillStyle = shade
      c.fillRect(x - w / 2 - 1, y - h / 2, w + 3, h + 3)
    }
    for (const [x, y, count] of banks) {
      print(c, 'C' + x, x - 3, y - 4, 3.5, silk)
      c.strokeRect(x - 4, y - 2, 8, count * 4.6)
    }
    c.fillStyle = lab ? '#e7e8de' : '#101819'
    c.fillRect(24, 5, 109, 23)
    print(c, 'AarE', 28, 21, 15, silk, 'Arial')
    print(c, 'TRIBUTARY    //   DSP', 69, 15, 5, silk)
    print(c, 'A-04    REV  1.2', 69, 22, 5, silk)
    print(c, 'J2   /   OPTICAL BUS', 201, 255, 4.2, silk)
    print(c, 'HALOGEN FREE    94V-0', 23, 268, 4, silk)
    for (let i = 0; i < 64; i++) c.fillRect(23 + i, 271, i % 3 === 0 ? 0.9 : 0.34, 7)
    for (const [x, y] of holes) {
      c.beginPath()
      c.arc(x, y, 8, 0, Math.PI * 2)
      c.stroke()
    }
  })
}

export function circuit(lab: boolean) {
  const p = new Part('03 Logic board')
  const substrate = alloy('FR4', lab ? 0x8b9a89 : 0x1a3029, 0.15)
  const gold = alloy('Immersion gold', 0xecaf54, 0.83, 0.24)
  const tin = alloy('Tin', 0xd8d6c9, 0.8)
  const chip = alloy('Epoxy', 0x191a1b, 0.16, 0.54)
  const ceramic = alloy('MLCC', 0xb59b72, 0.33)
  const shell = alloy('Shield', 0xd0d4cf, 0.63)
  const black = alloy('Socket', 0x0d1010, 0.06)
  p.box(substrate, 0, 0, -0.092, W / 100, H / 100, 0.024)
  p.decal(mask(lab, false), 0, 0, -0.079, W / 100, H / 100)
  p.decal(mask(lab, true), 0, 0, -0.105, W / 100, H / 100, true)
  for (const [x, y, w, h, id] of packages) {
    const core = id === 'AarE'
    p.plate(chip, px(x), py(y), -0.057, w / 100, h / 100, 0.041, 0.016)
    if (core) p.plate(shell, px(x), py(y), -0.028, 0.66, 0.66, 0.018, 0.045)
    p.decal(
      artwork(id, 256, 128, (c) => {
        const color = core ? '#121515' : '#b3bcb6'
        print(c, id, 8, 64, core ? 76 : 46, color, 'Arial')
        print(c, core ? 'TRIBUTARY  •  04' : 'AE  8L21F', 10, 106, 24, color)
        if (core) {
          c.translate(207, 40)
          c.scale(1.5, 1.5)
          c.strokeStyle = '#e3630f'
          c.lineWidth = 4
          c.stroke(new Path2D(RHINE_MOBIUS_FULL))
        }
      }),
      px(x),
      py(y),
      core ? -0.018 : -0.035,
      w * 0.007,
      w * 0.0035,
      false,
      true
    )
    p.disk(core ? gold : tin, px(x - w / 2 + 3), py(y - h / 2 + 3), -0.035, 0.009, 0.005, 10)
    for (const s of [-1, 1])
      for (const vertical of [false, true]) {
        const count = Math.floor((vertical ? h : w) / 2.6) - 2
        for (let i = 0; i < count; i++) {
          const u = (i - (count - 1) / 2) * 2.6
          p.box(
            tin,
            px(x + (vertical ? s * (w / 2 + 1) : u)),
            py(y + (vertical ? u : s * (h / 2 + 1))),
            -0.069,
            vertical ? 0.032 : 0.013,
            vertical ? 0.013 : 0.032,
            0.017
          )
        }
      }
  }
  for (const [x, y, n] of banks)
    for (let j = 0; j < n; j++) {
      p.box(tin, px(x), py(y + 4.6 * j), -0.069, 0.059, 0.025, 0.02)
      p.box(j % 4 === 0 ? chip : ceramic, px(x), py(y + 4.6 * j), -0.066, 0.035, 0.026, 0.023)
    }
  for (const [x, y] of holes) {
    p.disk(gold, px(x), py(y), -0.091, 0.067, 0.033)
    p.disk(black, px(x), py(y), -0.091, 0.037, 0.035)
  }
  for (let i = 0; i < 48; i++) {
    const x = px(100 + i * 3.2)
    p.box(gold, x, py(275), -0.092, 0.023, i % 8 === 0 ? 0.22 : 0.18, 0.03)
  }
  for (let i = 0; i < 4; i++) {
    const x = px(294 + (i % 2) * 29),
      y = py(48 + Math.floor(i / 2) * 32)
    p.disk(gold, x, y, -0.067, 0.134, 0.016)
    p.disk(black, x, y, -0.055, 0.127, 0.046)
    p.disk(shell, x, y, -0.028, 0.115, 0.018)
    p.box(chip, x, y, -0.018, 0.14, 0.009, 0.004)
    p.box(chip, x, y, -0.018, 0.009, 0.14, 0.004)
  }
  for (const x of [303, 56]) {
    p.plate(shell, px(x), py(x === 303 ? 117 : 169), -0.048, 0.47, 0.26, 0.055, 0.025)
    p.box(black, px(x), py(x === 303 ? 117 : 169), -0.018, 0.36, 0.16, 0.007)
    for (let i = 0; i < 12; i++)
      p.box(gold, px(x - 15 + i * 2.75), py(x === 303 ? 117 : 169), -0.011, 0.012, 0.12, 0.01)
  }
  return p.finish()
}
