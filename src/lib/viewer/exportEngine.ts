import {
  clampCrop,
  cloneRecipe,
  createDefaultRecipe,
  effectiveRecipeGrain,
  isCropFull,
  isRecipeModified
} from './editRecipe.ts'
import { drawGradedRegion } from './grading.ts'
import { filterText } from './viewerLabels.ts'
import type { AppLocale } from '../settings/settingsStore.ts'
import type { Lut3DData } from './lut3d.ts'
import { computeHistogramFromPixels, type HistogramData } from './toneCurve.ts'
export { applyDeterministicGrain } from './grading.ts'
import type {
  EditRecipe,
  ExifSummary,
  ExportFormat,
  ExportOptions,
  ExportResolution,
  PhotoViewItem,
  PlateTelemetry,
  PlateTemplateId,
  PlateTone,
  ViewerTheme
} from './types.ts'

export interface PlateTemplateMeta {
  id: PlateTemplateId
  code: string
  label: string
  note: string
}

export const PLATE_TEMPLATES: PlateTemplateMeta[] = [
  {
    id: 'aare-bottom',
    code: 'AAR-01',
    label: 'BOTTOM PLATE',
    note: 'Archival margin with telemetry plinth & color bar'
  },
  {
    id: 'swiss-margin',
    code: 'AAR-02',
    label: 'MUSEUM MATTE',
    note: 'Wide gallery frame with minimal split caption'
  },
  {
    id: 'lab-sidecar',
    code: 'AAR-03',
    label: 'LAB DOSSIER',
    note: 'CAD case aperture with vertical telemetry spine'
  },
  {
    id: 'contact-card',
    code: 'AAR-04',
    label: 'FILM CONTACT',
    note: 'Darkroom proof sheet with registration notches'
  }
]

export interface PlateToneSpec {
  id: PlateTone
  label: string
  bg: string
  frameBg: string
  ink: string
  muted: string
  hairline: string
  accent: string
}

export const PLATE_TONES: Record<PlateTone, PlateToneSpec> = {
  paper: {
    id: 'paper',
    label: 'PAPER',
    bg: '#eeede7',
    frameBg: '#e4e2da',
    ink: '#1f211c',
    muted: '#61645b',
    hairline: 'rgba(31, 33, 28, 0.22)',
    accent: '#ff7a01'
  },
  carbon: {
    id: 'carbon',
    label: 'CARBON',
    bg: '#121312',
    frameBg: '#1b1d1b',
    ink: '#ecebe4',
    muted: '#8d9086',
    hairline: 'rgba(236, 235, 228, 0.22)',
    accent: '#ff7a01'
  },
  cleanroom: {
    id: 'cleanroom',
    label: 'CLEANROOM',
    bg: '#ffffff',
    frameBg: '#f3f4f2',
    ink: '#171916',
    muted: '#5e625a',
    hairline: 'rgba(23, 25, 22, 0.18)',
    accent: '#ff7a01'
  }
}

export function resolveEffectivePlateTone(options: Pick<ExportOptions, 'tone' | 'customBg' | 'customInk' | 'customAccent'>): PlateToneSpec {
  const base = PLATE_TONES[options.tone] ?? PLATE_TONES.carbon
  const bg = options.customBg && /^#[0-9a-fA-F]{6}$/.test(options.customBg) ? options.customBg : base.bg
  const ink = options.customInk && /^#[0-9a-fA-F]{6}$/.test(options.customInk) ? options.customInk : base.ink
  const accent = options.customAccent && /^#[0-9a-fA-F]{6}$/.test(options.customAccent) ? options.customAccent : base.accent
  if (bg === base.bg && ink === base.ink && accent === base.accent) {
    return base
  }
  const parseRgb = (hex: string): [number, number, number] => [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16)
  ]
  const [br, bgc, bb] = parseRgb(bg)
  const [ir, ig, ib] = parseRgb(ink)
  const bgLum = br * 0.2126 + bgc * 0.7152 + bb * 0.0722
  const shift = bgLum >= 128 ? -14 : 14
  const clampB = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  const frameBg = '#' + [clampB(br + shift), clampB(bgc + shift), clampB(bb + shift)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')
  const muted = `rgba(${ir}, ${ig}, ${ib}, 0.62)`
  const hairline = `rgba(${ir}, ${ig}, ${ib}, 0.22)`
  return {
    id: base.id,
    label: base.label,
    bg,
    frameBg,
    ink,
    muted,
    hairline,
    accent
  }
}

export function analyzePhoto(
  source: HTMLImageElement | HTMLCanvasElement,
  recipe: EditRecipe,
  lut?: Lut3DData | null
): { histogram: HistogramData; palette: string[] } | null {
  let sample: HTMLCanvasElement | undefined
  try {
    sample = renderGradedPhotoCanvas(source, recipe, 'original', 192, lut).canvas
    const pixels = sample.getContext('2d')?.getImageData(0, 0, sample.width, sample.height)
    if (!pixels) return null
    return { histogram: computeHistogramFromPixels(pixels.data), palette: extractPaletteFromPixels(pixels.data, 6) }
  } catch {
    return null
  } finally {
    if (sample) sample.width = sample.height = 0
  }
}

export function computeHistogramFromSource(
  source: HTMLImageElement | HTMLCanvasElement,
  recipe: EditRecipe,
  lut?: Lut3DData | null
): HistogramData | null {
  return analyzePhoto(source, recipe, lut)?.histogram ?? null
}

export function stripFileExtension(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, '').trim()
}

/** Resolve each job from the snapshot taken before opening the directory chooser. */
export function batchPhotoSettings(
  target: PhotoViewItem,
  snapshot: {
    current: PhotoViewItem
    recipe: EditRecipe
    saved: Record<string, EditRecipe>
    mode: 'uniform' | 'per-item'
    includeCrop: boolean
    options: ExportOptions
  }
) {
  const { current, recipe, saved, mode, includeCrop, options } = snapshot
  const itemRecipe = cloneRecipe(mode === 'uniform' || target.itemId === current.itemId
    ? recipe : saved[target.itemId] ?? createDefaultRecipe())
  if (mode === 'uniform' && !includeCrop) {
    itemRecipe.crop = { x: 0, y: 0, w: 1, h: 1 }
    itemRecipe.rotation = 0
    itemRecipe.flipH = itemRecipe.flipV = false
  }
  const customTitle = options.customTitle === stripFileExtension(current.title)
    ? stripFileExtension(target.title) : options.customTitle
  return { recipe: itemRecipe, options: { ...options, customTitle } }
}

export function createDefaultExportOptions(
  item?: PhotoViewItem | null,
  theme: ViewerTheme = 'dark'
): ExportOptions {
  return {
    mode: 'plate',
    template: 'aare-bottom',
    tone: theme === 'light' ? 'paper' : 'carbon',
    format: 'png',
    quality: 0.94,
    resolution: 'original',
    borderScale: 1,
    showExif: true,
    showPalette: true,
    showBrand: true,
    showRecipeBadge: true,
    customTitle: item ? stripFileExtension(item.title) : 'SPECIMEN PLATE',
    customNote: ''
  }
}

export interface CroppedPhotoDimensions {
  rotW: number
  rotH: number
  cropX: number
  cropY: number
  cropW: number
  cropH: number
  outW: number
  outH: number
}

const RESOLUTION_CAP_PX: Record<ExportResolution, number> = {
  original: 8192,
  '4k': 3840,
  '2k': 2048
}

export function computeCroppedPhotoSize(
  srcW: number,
  srcH: number,
  recipe: EditRecipe,
  resolution: ExportResolution
): CroppedPhotoDimensions {
  const safeW = Math.max(1, Math.round(srcW))
  const safeH = Math.max(1, Math.round(srcH))
  const rotated = recipe.rotation === 90 || recipe.rotation === 270
  const rotW = rotated ? safeH : safeW
  const rotH = rotated ? safeW : safeH
  const crop = clampCrop(recipe.crop)

  const cropX = Math.max(0, Math.min(rotW - 1, Math.round(crop.x * rotW)))
  const cropY = Math.max(0, Math.min(rotH - 1, Math.round(crop.y * rotH)))
  const cropW = Math.max(1, Math.min(rotW - cropX, Math.round(crop.w * rotW)))
  const cropH = Math.max(1, Math.min(rotH - cropY, Math.round(crop.h * rotH)))

  const cap = RESOLUTION_CAP_PX[resolution] ?? 8192
  const longEdge = Math.max(cropW, cropH)
  if (longEdge <= cap) {
    return { rotW, rotH, cropX, cropY, cropW, cropH, outW: cropW, outH: cropH }
  }
  const scale = cap / longEdge
  return {
    rotW,
    rotH,
    cropX,
    cropY,
    cropW,
    cropH,
    outW: Math.max(1, Math.round(cropW * scale)),
    outH: Math.max(1, Math.round(cropH * scale))
  }
}

export interface PlateLayoutGeometry {
  canvasW: number
  canvasH: number
  photoX: number
  photoY: number
  photoW: number
  photoH: number
  padTop: number
  padRight: number
  padBottom: number
  padLeft: number
  unit: number
}

export function computePlateLayout(
  photoW: number,
  photoH: number,
  options: Pick<ExportOptions, 'mode' | 'template' | 'borderScale'>
): PlateLayoutGeometry {
  const w = Math.max(1, Math.round(photoW))
  const h = Math.max(1, Math.round(photoH))
  if (options.mode === 'clean') {
    return {
      canvasW: w,
      canvasH: h,
      photoX: 0,
      photoY: 0,
      photoW: w,
      photoH: h,
      padTop: 0,
      padRight: 0,
      padBottom: 0,
      padLeft: 0,
      unit: Math.max(w, h)
    }
  }

  const scale = Math.max(0.6, Math.min(1.5, Number.isFinite(options.borderScale) ? options.borderScale : 1))
  const shortSide = Math.min(w, h)
  const longSide = Math.max(w, h)
  const unit = Math.max(400, Math.round(shortSide * 0.65 + longSide * 0.35))

  let padTop = 0
  let padRight = 0
  let padBottom = 0
  let padLeft = 0

  switch (options.template) {
    case 'swiss-margin': {
      const m = Math.round(unit * 0.085 * scale)
      padLeft = m
      padRight = m
      padTop = m
      padBottom = Math.round(unit * 0.165 * scale)
      break
    }
    case 'lab-sidecar': {
      const m = Math.round(unit * 0.036 * scale)
      padLeft = m
      padTop = m
      padBottom = m
      padRight = Math.max(Math.round(unit * 0.25 * scale), Math.round(longSide * 0.19))
      break
    }
    case 'contact-card': {
      const m = Math.round(unit * 0.044 * scale)
      padLeft = m
      padRight = m
      padTop = Math.round(unit * 0.084 * scale)
      padBottom = Math.round(unit * 0.132 * scale)
      break
    }
    case 'aare-bottom':
    default: {
      const m = Math.round(unit * 0.042 * scale)
      padLeft = m
      padRight = m
      padTop = m
      padBottom = Math.round(unit * 0.155 * scale)
      break
    }
  }

  return {
    canvasW: w + padLeft + padRight,
    canvasH: h + padTop + padBottom,
    photoX: padLeft,
    photoY: padTop,
    photoW: w,
    photoH: h,
    padTop,
    padRight,
    padBottom,
    padLeft,
    unit
  }
}

export function extractPaletteFromPixels(rgba: Uint8ClampedArray, maxColors = 6): string[] {
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>()
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 24) continue
    const r = rgba[i]
    const g = rgba[i + 1]
    const b = rgba[i + 2]
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const entry = buckets.get(key)
    if (entry) {
      entry.count++
      entry.r += r
      entry.g += g
      entry.b += b
    } else {
      buckets.set(key, { count: 1, r, g, b })
    }
  }

  if (buckets.size === 0) return []

  const ranked = [...buckets.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 48)
    .map((b) => ({
      count: b.count,
      rgb: [Math.round(b.r / b.count), Math.round(b.g / b.count), Math.round(b.b / b.count)] as [
        number,
        number,
        number
      ]
    }))

  const picked: Array<[number, number, number]> = []
  for (const minDist of [44, 24, 0]) {
    for (const candidate of ranked) {
      if (picked.length >= maxColors) break
      const tooClose = picked.some(([pr, pg, pb]) => {
        const dr = candidate.rgb[0] - pr
        const dg = candidate.rgb[1] - pg
        const db = candidate.rgb[2] - pb
        return Math.hypot(dr, dg, db) < minDist
      })
      if (!tooClose) {
        picked.push(candidate.rgb)
      }
    }
    if (picked.length >= maxColors) break
  }

  picked.sort((a, b) => {
    const la = a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722
    const lb = b[0] * 0.2126 + b[1] * 0.7152 + b[2] * 0.0722
    return la - lb
  })

  return picked.map(
    ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()
  )
}

function normalizeExifDate(raw?: string): string {
  if (!raw) return ''
  const match = raw.match(/(\d{4})[:\-](\d{2})[:\-](\d{2})/)
  return match ? `${match[1]}.${match[2]}.${match[3]}` : raw.slice(0, 16)
}

export function formatPlateTelemetry(
  item: PhotoViewItem,
  exif: ExifSummary | null,
  recipe: EditRecipe,
  photoW: number,
  photoH: number,
  options: Pick<ExportOptions, 'customTitle' | 'customNote' | 'showExif' | 'showRecipeBadge'>,
  locale: AppLocale = 'en'
): PlateTelemetry {
  const zh = locale === 'zh'
  const specimen = zh ? '照片' : 'SPECIMEN'
  const title = (options.customTitle.trim() || stripFileExtension(item.title) || specimen).toUpperCase()
  const archiveNo = (item.archiveNo || item.itemId || 'ARC-0001').toUpperCase()

  const camBody = [exif?.make, exif?.model].filter(Boolean).join(' ').trim()
  const camOptics = [exif?.focalLength, exif?.aperture, exif?.shutter, exif?.iso].filter(Boolean).join(' · ')
  const mimeLabel = item.mime ? item.mime.replace('image/', '').toUpperCase() : 'IMG'

  let primaryLine = camBody || `${specimen} ${mimeLabel}`
  if (exif?.lens && camBody && exif.lens !== camBody) {
    primaryLine = `${camBody} · ${exif.lens}`
  }

  let secondaryLine = camOptics
  if (!secondaryLine) {
    secondaryLine = options.customNote.trim() || item.subtitle?.trim() || `${photoW} × ${photoH} PX · ${zh ? '档案样片' : 'ARCHIVAL PRINT'}`
  } else if (options.customNote.trim()) {
    secondaryLine = `${options.customNote.trim()} · ${secondaryLine}`
  }

  const effectiveGrain = effectiveRecipeGrain(recipe)
  const presetLabel = filterText(recipe.preset, locale).label
  const recipeParts: string[] = []
  if (recipe.preset !== 'original') recipeParts.push(presetLabel)
  if (!isCropFull(recipe.crop)) recipeParts.push(zh ? '已裁剪' : 'CROPPED')
  if (recipe.grain > 0) recipeParts.push(`${zh ? '颗粒' : 'GRAIN'} ${effectiveGrain}`)
  if (recipe.rotation !== 0) recipeParts.push(`${recipe.rotation}°`)
  const recipeTag =
    recipeParts.length > 0
      ? recipeParts.join(' · ')
      : isRecipeModified(recipe)
        ? zh ? '自定义调色' : 'CUSTOM GRADE'
        : zh ? '原图' : 'DIRECT PRINT'

  return {
    title,
    archiveNo,
    primaryLine: options.showExif ? primaryLine : options.customNote.trim() || archiveNo,
    secondaryLine: options.showExif ? secondaryLine : `${photoW} × ${photoH} PX`,
    optics: options.showExif ? camOptics : '',
    note: options.customNote.trim() || (!camOptics && options.showExif ? item.subtitle?.trim() ?? '' : ''),
    dateStamp: (options.showExif && normalizeExifDate(exif?.capturedAt)) || 'AARE ARCHIVE',
    recipeTag: options.showRecipeBadge ? recipeTag : '',
    dimensionsText: `${photoW} × ${photoH} PX`
  }
}

export function buildExportFilename(
  item: PhotoViewItem,
  recipe: EditRecipe,
  options: Pick<ExportOptions, 'mode' | 'format'>
): string {
  const base = stripFileExtension(item.title || 'aare-specimen')
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 96)
  const stem = base || 'aare-specimen'
  const suffix =
    options.mode === 'plate' ? '_plate' : isRecipeModified(recipe) ? '_edit' : '_export'
  const ext = options.format === 'jpeg' ? 'jpg' : options.format
  return `${stem}${suffix}.${ext}`
}

function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  align: CanvasTextAlign = 'left'
): void {
  if (maxWidth <= 8 || !text) return
  ctx.textAlign = align
  let display = text
  if (ctx.measureText(display).width > maxWidth) {
    while (display.length > 1 && ctx.measureText(`${display}…`).width > maxWidth) {
      display = display.slice(0, -1)
    }
    display = `${display}…`
  }
  ctx.fillText(display, x, y)
}

export function drawAareVectorMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  height: number,
  inkColor: string,
  accentColor: string
): number {
  const h = Math.max(12, height)
  const strokeW = Math.max(1.5, h * 0.145)
  const barH = Math.max(1.5, h * 0.15)
  const barY = y + h * 0.44
  const gap = h * 0.16
  const glyphW = h * 0.64

  ctx.save()
  ctx.strokeStyle = inkColor
  ctx.fillStyle = inkColor
  ctx.lineWidth = strokeW
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'

  let cursorX = x
  // First chevron A
  ctx.beginPath()
  ctx.moveTo(cursorX + strokeW * 0.35, y + h)
  ctx.lineTo(cursorX + glyphW * 0.5, y + strokeW * 0.4)
  ctx.lineTo(cursorX + glyphW - strokeW * 0.35, y + h)
  ctx.stroke()

  cursorX += glyphW + gap
  // Second chevron a
  ctx.beginPath()
  ctx.moveTo(cursorX + strokeW * 0.35, y + h)
  ctx.lineTo(cursorX + glyphW * 0.5, y + strokeW * 0.4)
  ctx.lineTo(cursorX + glyphW - strokeW * 0.35, y + h)
  ctx.stroke()

  cursorX += glyphW + gap
  // R stem + bowl + leg
  ctx.beginPath()
  ctx.moveTo(cursorX + strokeW * 0.5, y + h)
  ctx.lineTo(cursorX + strokeW * 0.5, y)
  ctx.lineTo(cursorX + glyphW * 0.62, y)
  ctx.arc(
    cursorX + glyphW * 0.6,
    y + h * 0.25,
    h * 0.25,
    -Math.PI * 0.5,
    Math.PI * 0.5
  )
  ctx.lineTo(cursorX + strokeW * 0.5, barY + barH * 0.5)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(cursorX + glyphW * 0.52, barY + barH * 0.5)
  ctx.lineTo(cursorX + glyphW * 0.92, y + h)
  ctx.stroke()

  cursorX += glyphW + gap
  // E top/bottom/stem
  ctx.fillRect(cursorX, y, strokeW, h)
  ctx.fillRect(cursorX, y, glyphW * 0.86, strokeW)
  ctx.fillRect(cursorX, y + h - strokeW, glyphW * 0.86, strokeW)

  const lockupEndX = cursorX + glyphW * 1.12
  // Signature AarE orange collinear crossbar across A-A-R-E
  ctx.fillStyle = accentColor
  ctx.fillRect(x - h * 0.14, barY, lockupEndX - (x - h * 0.14), barH)

  ctx.restore()
  return lockupEndX - x
}

export function renderGradedPhotoCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  recipe: EditRecipe,
  resolution: ExportResolution,
  maxPreviewEdge?: number,
  lut?: Lut3DData | null
): { canvas: HTMLCanvasElement; fullOutW: number; fullOutH: number } {
  const natW = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width
  const natH = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height
  const dims = computeCroppedPhotoSize(natW, natH, recipe, resolution)

  let targetW = dims.outW
  let targetH = dims.outH
  if (maxPreviewEdge && maxPreviewEdge > 0) {
    const longEdge = Math.max(targetW, targetH)
    if (longEdge > maxPreviewEdge) {
      const s = maxPreviewEdge / longEdge
      targetW = Math.max(1, Math.round(targetW * s))
      targetH = Math.max(1, Math.round(targetH * s))
    }
  }

  const outCanvas = document.createElement('canvas')
  outCanvas.width = targetW
  outCanvas.height = targetH
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) throw new Error('Canvas unavailable')
  drawGradedRegion(outCtx, source, {
    sourceW: natW, sourceH: natH, x: dims.cropX, y: dims.cropY, w: dims.cropW, h: dims.cropH
  }, recipe, lut ?? null)

  return { canvas: outCanvas, fullOutW: dims.outW, fullOutH: dims.outH }
}

export function extractPaletteFromCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  maxColors = 6
): string[] {
  const sampleW = 160
  const sampleH = 100
  const sample = document.createElement('canvas')
  sample.width = sampleW
  sample.height = sampleH
  const ctx = sample.getContext('2d')
  if (!ctx) return []
  ctx.drawImage(source, 0, 0, sampleW, sampleH)
  try {
    const data = ctx.getImageData(0, 0, sampleW, sampleH).data
    return extractPaletteFromPixels(data, maxColors)
  } catch {
    return []
  } finally {
    sample.width = 0
    sample.height = 0
  }
}

export interface RenderedArchivalPlate {
  canvas: HTMLCanvasElement
  outW: number
  outH: number
  photoW: number
  photoH: number
  palette: string[]
}

const FONT_MONO = '"Geist Mono", "JetBrains Mono", ui-monospace, Consolas, monospace'
const FONT_SANS = '"Inter", "Segoe UI", system-ui, sans-serif'

function drawSwatchesRow(
  ctx: CanvasRenderingContext2D,
  palette: string[],
  rightX: number,
  y: number,
  swatchW: number,
  swatchH: number,
  gap: number,
  borderColor: string,
  mutedColor: string,
  showHex: boolean
): void {
  if (!palette.length) return
  const totalW = palette.length * swatchW + (palette.length - 1) * gap
  let cursorX = rightX - totalW
  ctx.save()
  ctx.textBaseline = 'top'
  ctx.textAlign = 'center'
  ctx.font = `600 ${Math.max(8, Math.round(swatchH * 0.44))}px ${FONT_MONO}`

  for (const hex of palette) {
    ctx.fillStyle = hex
    ctx.fillRect(cursorX, y, swatchW, swatchH)
    ctx.strokeStyle = borderColor
    ctx.lineWidth = 1
    ctx.strokeRect(cursorX + 0.5, y + 0.5, swatchW - 1, swatchH - 1)
    if (showHex && swatchW >= 28) {
      ctx.fillStyle = mutedColor
      ctx.fillText(hex.slice(1), cursorX + swatchW * 0.5, y + swatchH + Math.max(3, swatchH * 0.22))
    }
    cursorX += swatchW + gap
  }
  ctx.restore()
}

export function renderArchivalPlateCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  item: PhotoViewItem,
  exif: ExifSummary | null,
  recipe: EditRecipe,
  options: ExportOptions,
  maxPreviewEdge?: number,
  lut?: Lut3DData | null,
  locale: AppLocale = 'en'
): RenderedArchivalPlate {
  const { canvas: gradedPhoto, fullOutW, fullOutH } = renderGradedPhotoCanvas(
    source,
    recipe,
    options.resolution,
    maxPreviewEdge,
    lut
  )
  const palette = extractPaletteFromCanvas(gradedPhoto, 6)

  if (options.mode === 'clean') {
    return {
      canvas: gradedPhoto,
      outW: fullOutW,
      outH: fullOutH,
      photoW: fullOutW,
      photoH: fullOutH,
      palette
    }
  }

  const fullLayout = computePlateLayout(fullOutW, fullOutH, options)
  // Lay out the typography once in print pixels. Reducing a preview must
  // not change wrapping, minimum type size or the relative border thickness.
  const previewScale = Math.max(gradedPhoto.width, gradedPhoto.height) / Math.max(fullOutW, fullOutH)
  const tone = resolveEffectivePlateTone(options)
  const telemetry = formatPlateTelemetry(item, exif, recipe, fullOutW, fullOutH, options, locale)
  const zh = locale === 'zh'

  const outCanvas = document.createElement('canvas')
  outCanvas.width = Math.max(1, Math.round(fullLayout.canvasW * previewScale))
  outCanvas.height = Math.max(1, Math.round(fullLayout.canvasH * previewScale))
  const ctx = outCanvas.getContext('2d')!
  const { canvasW, canvasH, photoX, photoY, photoW, photoH, padTop, padRight, padBottom, padLeft } = fullLayout
  ctx.scale(outCanvas.width / canvasW, outCanvas.height / canvasH)
  const scale = Math.max(0.6, Math.min(1, Number.isFinite(options.borderScale) ? options.borderScale : 1))
  const unit = Math.min(fullLayout.unit * scale, photoW * 1.5, photoH * 1.5)

  ctx.fillStyle = tone.bg
  ctx.fillRect(0, 0, canvasW, canvasH)

  // Draw graded photograph
  ctx.drawImage(gradedPhoto, photoX, photoY, photoW, photoH)
  gradedPhoto.width = 0
  gradedPhoto.height = 0

  // Subtle photo frame border
  const hairW = Math.max(1, Math.round(unit * 0.0014))
  ctx.strokeStyle = tone.hairline
  ctx.lineWidth = hairW
  ctx.strokeRect(photoX + 0.5, photoY + 0.5, photoW - 1, photoH - 1)

  const titleSize = Math.max(12, Math.round(unit * 0.025))
  const subSize = Math.max(9, Math.round(unit * 0.0155))
  const microSize = Math.max(8, Math.round(unit * 0.013))

  if (options.template === 'aare-bottom') {
    // Registration ticks around photo corners
    const tick = Math.max(6, Math.round(unit * 0.014))
    ctx.fillStyle = tone.accent
    ctx.fillRect(photoX, photoY, tick, Math.max(2, hairW * 1.5))
    ctx.fillRect(photoX, photoY, Math.max(2, hairW * 1.5), tick)
    ctx.fillRect(photoX + photoW - tick, photoY + photoH - Math.max(2, hairW * 1.5), tick, Math.max(2, hairW * 1.5))
    ctx.fillRect(photoX + photoW - Math.max(2, hairW * 1.5), photoY + photoH - tick, Math.max(2, hairW * 1.5), tick)

    const plinthTop = photoY + photoH + Math.round(padBottom * 0.14)
    ctx.fillStyle = tone.hairline
    ctx.fillRect(photoX, plinthTop, photoW, hairW)

    const rowY = plinthTop + Math.round(padBottom * 0.18)
    const leftX = photoX
    const rightX = photoX + photoW
    const swatchW = Math.max(16, Math.round(unit * 0.03))
    const swatchH = Math.max(10, Math.round(unit * 0.017))
    const gap = Math.max(4, Math.round(unit * 0.005))
    const rightReserve = options.showPalette
      ? Math.max(unit * 0.28, palette.length * (swatchW + gap) + 16)
      : unit * 0.24
    const leftMaxW = Math.max(80, photoW - rightReserve - Math.round(unit * 0.04))

    let cursorY = rowY
    if (options.showBrand) {
      const markH = Math.max(11, Math.round(unit * 0.019))
      const markW = drawAareVectorMark(ctx, leftX, cursorY, markH, tone.ink, tone.accent)
      ctx.textBaseline = 'middle'
      ctx.font = `700 ${microSize}px ${FONT_MONO}`
      ctx.fillStyle = tone.accent
      const badgeText = `${telemetry.archiveNo}${telemetry.recipeTag ? `  ·  ${telemetry.recipeTag}` : ''}`
      drawFittedText(ctx, badgeText, leftX + markW + Math.round(markH * 0.7), cursorY + markH * 0.5, Math.max(40, leftMaxW - markW - markH), 'left')
      cursorY += Math.round(markH * 1.55)
    }

    ctx.textBaseline = 'top'
    ctx.font = `700 ${titleSize}px ${FONT_SANS}`
    ctx.fillStyle = tone.ink
    drawFittedText(ctx, telemetry.title, leftX, cursorY, leftMaxW, 'left')
    cursorY += Math.round(titleSize * 1.28)

    ctx.font = `500 ${subSize}px ${FONT_MONO}`
    ctx.fillStyle = tone.muted
    drawFittedText(ctx, `${telemetry.primaryLine}  ·  ${telemetry.secondaryLine}`, leftX, cursorY, leftMaxW, 'left')

    // Right side: date/dimensions + swatches
    ctx.font = `600 ${microSize}px ${FONT_MONO}`
    ctx.fillStyle = tone.muted
    ctx.textBaseline = 'top'
    drawFittedText(ctx, `${telemetry.dateStamp}  //  ${telemetry.dimensionsText}`, rightX, rowY, rightReserve, 'right')

    if (options.showPalette && palette.length > 0) {
      drawSwatchesRow(
        ctx,
        palette,
        rightX,
        rowY + Math.round(microSize * 1.85),
        swatchW,
        swatchH,
        gap,
        tone.hairline,
        tone.muted,
        padBottom >= 95
      )
    }
  } else if (options.template === 'swiss-margin') {
    const capY = photoY + photoH + Math.round(padBottom * 0.24)
    const ruleY = photoY + photoH + Math.round(padBottom * 0.14)
    ctx.fillStyle = tone.hairline
    ctx.fillRect(photoX, ruleY, photoW, hairW)

    ctx.textBaseline = 'top'
    ctx.font = `700 ${Math.round(titleSize * 0.9)}px ${FONT_SANS}`
    ctx.fillStyle = tone.ink
    drawFittedText(ctx, telemetry.title, photoX, capY, photoW * 0.56, 'left')

    ctx.font = `500 ${microSize}px ${FONT_MONO}`
    ctx.fillStyle = tone.muted
    drawFittedText(
      ctx,
      `${telemetry.archiveNo}  ·  ${telemetry.secondaryLine}`,
      photoX,
      capY + Math.round(titleSize * 1.18),
      photoW * 0.62,
      'left'
    )

    if (options.showBrand) {
      const mh = Math.max(10, Math.round(unit * 0.015))
      const mw = Math.round(mh * 3.4)
      drawAareVectorMark(ctx, photoX + photoW - mw, capY, mh, tone.ink, tone.accent)
    }

    if (options.showPalette && palette.length > 0) {
      drawSwatchesRow(
        ctx,
        palette,
        photoX + photoW,
        capY + Math.round(titleSize * 1.12),
        Math.max(12, Math.round(unit * 0.022)),
        Math.max(8, Math.round(unit * 0.012)),
        Math.max(3, Math.round(unit * 0.004)),
        tone.hairline,
        tone.muted,
        false
      )
    }
  } else if (options.template === 'lab-sidecar') {
    // Optical brackets on photo corners
    const bLen = Math.max(8, Math.round(unit * 0.022))
    const bThick = Math.max(2, Math.round(unit * 0.0028))
    ctx.fillStyle = tone.accent
    ctx.fillRect(photoX - bThick, photoY - bThick, bLen, bThick)
    ctx.fillRect(photoX - bThick, photoY - bThick, bThick, bLen)
    ctx.fillRect(photoX + photoW - bLen + bThick, photoY + photoH, bLen, bThick)
    ctx.fillRect(photoX + photoW, photoY + photoH - bLen + bThick, bThick, bLen)

    const spineX = photoX + photoW + Math.round(padLeft * 0.72)
    const spineW = Math.max(60, canvasW - spineX - padLeft)
    ctx.fillStyle = tone.hairline
    ctx.fillRect(photoX + photoW + Math.round(padLeft * 0.36), photoY, hairW, photoH)

    let cy = photoY + Math.round(unit * 0.006)
    if (options.showBrand) {
      const mh = Math.max(12, Math.round(unit * 0.02))
      drawAareVectorMark(ctx, spineX, cy, mh, tone.ink, tone.accent)
      cy += Math.round(mh * 1.9)
    }

    ctx.textBaseline = 'top'
    ctx.fillStyle = tone.accent
    ctx.font = `700 ${microSize}px ${FONT_MONO}`
    drawFittedText(ctx, telemetry.archiveNo, spineX, cy, spineW, 'left')
    cy += Math.round(microSize * 1.6)

    ctx.fillStyle = tone.ink
    ctx.font = `700 ${Math.round(titleSize * 0.88)}px ${FONT_SANS}`
    drawFittedText(ctx, telemetry.title, spineX, cy, spineW, 'left')
    cy += Math.round(titleSize * 1.4)

    ctx.fillStyle = tone.hairline
    ctx.fillRect(spineX, cy, spineW, hairW)
    cy += Math.round(unit * 0.018)

    const rows: Array<[string, string]> = [[zh ? '尺寸' : 'SPEC', telemetry.dimensionsText]]
    if (options.showExif) {
      if (telemetry.dateStamp !== 'AARE ARCHIVE') rows.push([zh ? '拍摄日期' : 'CAPTURED', telemetry.dateStamp])
      if (exif?.make || exif?.model) rows.push([zh ? '相机' : 'CAMERA', telemetry.primaryLine])
      if (telemetry.optics) rows.push([zh ? '拍摄参数' : 'OPTICS', telemetry.optics])
    }
    if (telemetry.note) rows.push([zh ? '说明' : 'NOTE', telemetry.note])
    if (telemetry.recipeTag) {
      rows.push([zh ? '配方' : 'RECIPE', telemetry.recipeTag])
    }

    for (const [k, v] of rows) {
      if (cy + microSize * 3 > photoY + photoH - unit * 0.09) break
      ctx.fillStyle = tone.muted
      ctx.font = `600 ${Math.max(8, Math.round(microSize * 0.85))}px ${FONT_MONO}`
      drawFittedText(ctx, k, spineX, cy, spineW, 'left')
      cy += Math.round(microSize * 1.15)
      ctx.fillStyle = tone.ink
      ctx.font = `500 ${microSize}px ${FONT_MONO}`
      drawFittedText(ctx, v, spineX, cy, spineW, 'left')
      cy += Math.round(microSize * 1.9)
    }

    if (options.showPalette && palette.length > 0) {
      const barH = Math.max(8, Math.round(unit * 0.014))
      const gap = Math.max(4, Math.round(unit * 0.005))
      const blockW = Math.max(10, Math.floor((spineW - (palette.length - 1) * gap) / palette.length))
      const bottomY = photoY + photoH - barH
      let bx = spineX
      for (const hex of palette) {
        ctx.fillStyle = hex
        ctx.fillRect(bx, bottomY, blockW, barH)
        ctx.strokeStyle = tone.hairline
        ctx.strokeRect(bx + 0.5, bottomY + 0.5, blockW - 1, barH - 1)
        bx += blockW + gap
      }
    }
  } else {
    // 'contact-card': darkroom proof frame with sprocket ticks & top/bottom telemetry strips
    const notchCount = 8
    const notchW = Math.max(8, Math.round(unit * 0.02))
    const notchH = Math.max(3, Math.round(padTop * 0.14))
    ctx.fillStyle = tone.frameBg
    for (let i = 0; i < notchCount; i++) {
      const nx = photoX + ((photoW - notchW) * i) / Math.max(1, notchCount - 1)
      ctx.fillRect(nx, Math.round(padTop * 0.18), notchW, notchH)
      ctx.fillRect(nx, canvasH - Math.round(padTop * 0.18) - notchH, notchW, notchH)
    }

    const topTextY = Math.round(padTop * 0.54)
    ctx.textBaseline = 'top'
    ctx.font = `700 ${microSize}px ${FONT_MONO}`
    ctx.fillStyle = tone.accent
    drawFittedText(ctx, `▶ ${telemetry.archiveNo}  //  ${zh ? '胶片印样' : 'CONTACT PROOF'}`, photoX, topTextY, photoW * 0.58, 'left')

    ctx.fillStyle = tone.muted
    drawFittedText(ctx, `${telemetry.dimensionsText}  ·  ${telemetry.dateStamp}`, photoX + photoW, topTextY, photoW * 0.38, 'right')

    const botY = photoY + photoH + Math.round(padBottom * 0.18)
    if (options.showBrand) {
      const mh = Math.max(10, Math.round(unit * 0.015))
      const mw = drawAareVectorMark(ctx, photoX, botY, mh, tone.ink, tone.accent)
      ctx.fillStyle = tone.ink
      ctx.font = `700 ${Math.round(titleSize * 0.85)}px ${FONT_SANS}`
      drawFittedText(ctx, telemetry.title, photoX + mw + Math.round(mh * 0.7), botY - 1, photoW * 0.45, 'left')
    } else {
      ctx.fillStyle = tone.ink
      ctx.font = `700 ${Math.round(titleSize * 0.85)}px ${FONT_SANS}`
      drawFittedText(ctx, telemetry.title, photoX, botY, photoW * 0.55, 'left')
    }

    ctx.fillStyle = tone.muted
    ctx.font = `500 ${microSize}px ${FONT_MONO}`
    drawFittedText(
      ctx,
      `${telemetry.primaryLine}  ·  ${telemetry.secondaryLine}`,
      photoX,
      botY + Math.round(titleSize * 1.15),
      photoW * 0.58,
      'left'
    )

    if (options.showPalette && palette.length > 0) {
      drawSwatchesRow(
        ctx,
        palette,
        photoX + photoW,
        botY,
        Math.max(14, Math.round(unit * 0.025)),
        Math.max(9, Math.round(unit * 0.015)),
        Math.max(3, Math.round(unit * 0.004)),
        tone.hairline,
        tone.muted,
        false
      )
    }
  }

  return {
    canvas: outCanvas,
    outW: fullLayout.canvasW,
    outH: fullLayout.canvasH,
    photoW: fullOutW,
    photoH: fullOutH,
    palette
  }
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  quality: number
): Promise<Blob> {
  const mime = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png'
  const clampedQuality = Math.max(0.5, Math.min(1, quality))
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob && blob.type === mime) resolve(blob)
        else if (blob) reject(new Error(`Unsupported export format: ${format}`))
        else reject(new Error('Failed to encode exported image blob'))
      },
      mime,
      format === 'png' ? undefined : clampedQuality
    )
  })
}

export function loadFullResolutionImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (!/^(blob:|data:)/i.test(url)) {
      img.crossOrigin = 'anonymous'
    }
    img.decoding = 'async'
    img.onload = () => {
      if (img.naturalWidth > 0) resolve(img)
      else reject(new Error('Loaded image has zero dimensions'))
    }
    img.onerror = () => reject(new Error('Failed to load full-resolution source image'))
    img.src = url
  })
}
