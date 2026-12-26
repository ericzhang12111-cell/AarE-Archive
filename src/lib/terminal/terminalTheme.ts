export type TerminalGlassMode = 'smoked' | 'frost'
export type TerminalDisplayFormat = 'editorial' | 'compact' | 'classic' | 'table' | 'minimal'

export interface TerminalFormatMeta {
  id: TerminalDisplayFormat
  label: string
  description: string
}

export const TERMINAL_DISPLAY_FORMATS: readonly TerminalFormatMeta[] = [
  { id: 'editorial', label: '账簿 · LEDGER', description: '虚线引导编辑账簿格式' },
  { id: 'compact', label: '紧凑 · COMPACT', description: '高密度单行紧凑输出' },
  { id: 'classic', label: '经典 · TTY', description: '传统 Unix shell 提示符格式' },
  { id: 'table', label: '表格 · TABLE', description: '表头 + 斑马纹分栏表格' },
  { id: 'minimal', label: '极简 · MINIMAL', description: '纯文本流（隐藏辅助栏）' }
] as const

export const BG_COLOR_PRESETS: readonly string[] = [
  '#141513',
  '#f4f3ee',
  '#0b0c0d',
  '#101820',
  '#1a140f',
  '#0a1612',
  '#181322',
  '#ebe6dc'
] as const

export const FG_COLOR_PRESETS: readonly string[] = [
  '#eeede7',
  '#20221d',
  '#ff7a01',
  '#5cf29c',
  '#f7c96b',
  '#7dd3fc',
  '#f472b6',
  '#ffffff'
] as const

const VALID_FORMAT_SET = new Set<string>(TERMINAL_DISPLAY_FORMATS.map((f) => f.id))

export function isValidDisplayFormat(v: unknown): v is TerminalDisplayFormat {
  return typeof v === 'string' && VALID_FORMAT_SET.has(v)
}

export function normalizeHex(raw: string): string | null {
  const trimmed = raw.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{3}$/.test(trimmed)) {
    const expanded = trimmed
      .split('')
      .map((ch) => ch + ch)
      .join('')
    return `#${expanded.toLowerCase()}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) {
    return `#${trimmed.toLowerCase()}`
  }
  return null
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const norm = normalizeHex(hex) ?? '#141513'
  const n = parseInt(norm.slice(1), 16)
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255
  }
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

export function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = Math.max(0, Math.min(255, r)) / 255
  const gn = Math.max(0, Math.min(255, g)) / 255
  const bn = Math.max(0, Math.min(255, b)) / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const d = max - min

  let h = 0
  if (d > 1e-6) {
    if (max === rn) {
      h = ((gn - bn) / d) % 6
    } else if (max === gn) {
      h = (bn - rn) / d + 2
    } else {
      h = (rn - gn) / d + 4
    }
    h *= 60
    if (h < 0) h += 360
  }
  const s = max <= 1e-6 ? 0 : d / max
  return { h, s, v: max }
}

export function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const hue = ((h % 360) + 360) % 360
  const sat = Math.max(0, Math.min(1, s))
  const val = Math.max(0, Math.min(1, v))
  const c = val * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = val - c

  let rp = 0
  let gp = 0
  let bp = 0
  if (hue < 60) {
    rp = c
    gp = x
  } else if (hue < 120) {
    rp = x
    gp = c
  } else if (hue < 180) {
    gp = c
    bp = x
  } else if (hue < 240) {
    gp = x
    bp = c
  } else if (hue < 300) {
    rp = x
    bp = c
  } else {
    rp = c
    bp = x
  }

  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255)
  }
}

export function isDarkHex(hex: string): boolean {
  const { r, g, b } = hexToRgb(hex)
  const toLinear = (c: number) => {
    const u = c / 255
    return u <= 0.03928 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4)
  }
  const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b)
  return lum < 0.34
}

export function contrastInkFor(hex: string): string {
  return isDarkHex(hex) ? '#f4f3ee' : '#171815'
}

function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`
}

function shadeHex(hex: string, factor: number): string {
  const { r, g, b } = hexToRgb(hex)
  return rgbToHex(r * factor, g * factor, b * factor)
}

export interface ComputedTerminalTheme {
  bgHex: string
  fgHex: string
  alpha: number
  cssVars: Record<string, string>
  styleString: string
}

export function computeTerminalThemeVars(opts: {
  glassMode: TerminalGlassMode
  customBg: string | null
  customFg: string | null
  bgAlpha?: number
}): ComputedTerminalTheme {
  const defaultBg = opts.glassMode === 'frost' ? '#f4f3ee' : '#141513'
  const defaultFg = opts.glassMode === 'frost' ? '#20221d' : '#eeede7'
  const defaultAlpha = opts.glassMode === 'frost' ? 0.86 : 0.84

  const bgHex = (opts.customBg ? normalizeHex(opts.customBg) : null) ?? defaultBg
  const fgHex = (opts.customFg ? normalizeHex(opts.customFg) : null) ?? defaultFg
  const rawAlpha = typeof opts.bgAlpha === 'number' && Number.isFinite(opts.bgAlpha) ? opts.bgAlpha : defaultAlpha
  const alpha = Math.max(0.35, Math.min(1, rawAlpha))

  const bgDark = isDarkHex(bgHex)
  const chromeHex = bgDark ? shadeHex(bgHex, 0.72) : shadeHex(bgHex, 0.94)
  const chromeAlpha = Math.max(0.42, Math.min(0.96, bgDark ? alpha * 0.56 : alpha * 0.78))

  const cssVars: Record<string, string> = {
    '--tp-bg': rgba(bgHex, alpha),
    '--tp-chrome': rgba(chromeHex, chromeAlpha),
    '--tp-fg': fgHex,
    '--tp-fg-soft': rgba(fgHex, 0.8),
    '--tp-muted': rgba(fgHex, 0.56),
    '--tp-hair': rgba(fgHex, 0.16),
    '--tp-dot': rgba(fgHex, 0.3),
    '--tp-hover': rgba(fgHex, 0.08),
    '--tp-scroll': rgba(fgHex, 0.24),
    '--tp-bar-ink': contrastInkFor(fgHex),
    '--tp-accent': '#ff7a01',
    '--tp-sel': 'rgba(255, 122, 1, 0.14)',
    '--tp-opt-bg': bgHex,
    '--tp-opt-fg': fgHex,
    '--tp-pop-bg': rgba(bgHex, 0.96)
  }

  const styleString = Object.entries(cssVars)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ')

  return { bgHex, fgHex, alpha, cssVars, styleString }
}
