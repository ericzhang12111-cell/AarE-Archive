export type ViewerMode = 'browse' | 'edit'
export type CaseStyle = 'plain' | 'rhine' | 'lab'
export type ViewerTheme = 'dark' | 'light'
export type EditTab = 'crop' | 'adjust' | 'filter' | 'export'
export type PresetGroup = 'aare' | 'endfield-nm' | 'endfield-sp'
export type EditPreset =
  | 'original'
  | 'swiss-mono'
  | 'warm-film'
  | 'cold-lab'
  | 'high-contrast'
  | 'ef-bright'
  | 'ef-cool'
  | 'ef-refreshing'
  | 'ef-dark'
  | 'ef-monochrome'
  | 'ef-spring'
  | 'ef-thespian'
  | 'ef-teal-orange'
  | 'ef-black-gold'
  | 'ef-warm'
  | 'ef-pale'
  | 'ef-film-stock'
  | 'ef-hues-of-hope'
  | 'ef-sanguine-recall'
  | 'ef-wuling'
  | 'ef-golden-sunset'

export type ExportMode = 'plate' | 'clean'
export type PlateTemplateId = 'aare-bottom' | 'swiss-margin' | 'lab-sidecar' | 'contact-card'
export type PlateTone = 'paper' | 'carbon' | 'cleanroom'
export type ExportFormat = 'png' | 'jpeg' | 'webp'
export type ExportResolution = 'original' | '4k' | '2k'

export interface CropBox {
  x: number
  y: number
  w: number
  h: number
}

export type CurveChannel = 'rgb' | 'r' | 'g' | 'b'

export interface CurvePoint {
  x: number
  y: number
}

export type ToneCurves = Record<CurveChannel, CurvePoint[]>

export interface EditRecipe {
  version: 1
  rotation: 0 | 90 | 180 | 270
  flipH: boolean
  flipV: boolean
  crop: CropBox
  exposure: number
  contrast: number
  highlights: number
  shadows: number
  saturation: number
  warmth: number
  grain: number
  preset: EditPreset
  curves?: ToneCurves
}

export interface ExportOptions {
  mode: ExportMode
  template: PlateTemplateId
  tone: PlateTone
  format: ExportFormat
  quality: number
  resolution: ExportResolution
  borderScale: number
  showExif: boolean
  showPalette: boolean
  showBrand: boolean
  showRecipeBadge: boolean
  customTitle: string
  customNote: string
  customBg?: string
  customInk?: string
  customAccent?: string
}

export interface CustomPlatePreset {
  id: string
  name: string
  mode: ExportMode
  template: PlateTemplateId
  tone: PlateTone
  borderScale: number
  showExif: boolean
  showPalette: boolean
  showBrand: boolean
  showRecipeBadge: boolean
  format: ExportFormat
  quality: number
  resolution: ExportResolution
  customNote: string
  customBg?: string
  customInk?: string
  customAccent?: string
}

export interface PlateTelemetry {
  title: string
  archiveNo: string
  primaryLine: string
  secondaryLine: string
  optics: string
  note: string
  dateStamp: string
  recipeTag: string
  dimensionsText: string
}

export type ExportSaveResult =
  | { status: 'saved'; path: string }
  | { status: 'cancelled' }

export interface PhotoViewItem {
  itemId: string
  title: string
  subtitle?: string
  kind: 'photo' | 'video'
  url: string
  thumbUrl?: string
  previewUrl?: string
  mime?: string
  bytes?: number
  width?: number
  height?: number
  online: boolean
  picked?: boolean
  caseStyle?: 'rhine' | 'lab'
  durationText?: string
  archiveNo?: string
}

export interface ExifSummary {
  make?: string
  model?: string
  lens?: string
  focalLength?: string
  aperture?: string
  shutter?: string
  iso?: string
  capturedAt?: string
  orientation?: number
}
