import type {
  CustomPlatePreset,
  ExportFormat,
  ExportMode,
  ExportOptions,
  ExportResolution,
  PlateTemplateId,
  PlateTone
} from './types.ts'
import { PLATE_TEMPLATES, PLATE_TONES } from './exportEngine.ts'

export const CUSTOM_PLATE_PRESETS_KEY = 'rhine.stage1.exportPresets.v1'
const MAX_PRESETS = 16

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
  } catch {
    return null
  }
}

function validHex(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  return /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toLowerCase() : undefined
}

export function sanitizeCustomPlatePreset(raw: unknown): CustomPlatePreset | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : ''
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 32) : ''
  if (!id || !name) return null

  const mode: ExportMode = r.mode === 'clean' ? 'clean' : 'plate'
  const template: PlateTemplateId = PLATE_TEMPLATES.some((t) => t.id === r.template)
    ? (r.template as PlateTemplateId)
    : 'aare-bottom'
  const tone: PlateTone = Object.prototype.hasOwnProperty.call(PLATE_TONES, String(r.tone))
    ? (r.tone as PlateTone)
    : 'carbon'
  const format: ExportFormat =
    r.format === 'jpeg' || r.format === 'webp' || r.format === 'png' ? r.format : 'png'
  const resolution: ExportResolution =
    r.resolution === '4k' || r.resolution === '2k' || r.resolution === 'original'
      ? r.resolution
      : 'original'
  const borderScale =
    typeof r.borderScale === 'number' && Number.isFinite(r.borderScale)
      ? Math.max(0.6, Math.min(1.5, Math.round(r.borderScale * 20) / 20))
      : 1
  const quality =
    typeof r.quality === 'number' && Number.isFinite(r.quality)
      ? Math.max(0.5, Math.min(1, Number(r.quality.toFixed(2))))
      : 0.94

  return {
    id,
    name,
    mode,
    template,
    tone,
    borderScale,
    showExif: typeof r.showExif === 'boolean' ? r.showExif : true,
    showPalette: typeof r.showPalette === 'boolean' ? r.showPalette : true,
    showBrand: typeof r.showBrand === 'boolean' ? r.showBrand : true,
    showRecipeBadge: typeof r.showRecipeBadge === 'boolean' ? r.showRecipeBadge : true,
    format,
    quality,
    resolution,
    customNote: typeof r.customNote === 'string' ? r.customNote.slice(0, 72) : '',
    customBg: validHex(r.customBg),
    customInk: validHex(r.customInk),
    customAccent: validHex(r.customAccent)
  }
}

export function loadCustomPlatePresets(storage?: Storage | null): CustomPlatePreset[] {
  const store = resolveStorage(storage)
  if (!store) return []
  try {
    const raw = store.getItem(CUSTOM_PLATE_PRESETS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: CustomPlatePreset[] = []
    for (const entry of parsed) {
      const clean = sanitizeCustomPlatePreset(entry)
      if (clean) out.push(clean)
      if (out.length >= MAX_PRESETS) break
    }
    return out
  } catch {
    return []
  }
}

export function saveCustomPlatePresets(
  presets: readonly CustomPlatePreset[],
  storage?: Storage | null
): CustomPlatePreset[] {
  const clean: CustomPlatePreset[] = []
  const seen = new Set<string>()
  for (const entry of presets) {
    const norm = sanitizeCustomPlatePreset(entry)
    if (!norm || seen.has(norm.id)) continue
    seen.add(norm.id)
    clean.push(norm)
    if (clean.length >= MAX_PRESETS) break
  }
  const store = resolveStorage(storage)
  if (store) {
    try {
      if (clean.length === 0) store.removeItem(CUSTOM_PLATE_PRESETS_KEY)
      else store.setItem(CUSTOM_PLATE_PRESETS_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage write errors
    }
  }
  return clean
}

export function createCustomPlatePreset(name: string, options: ExportOptions): CustomPlatePreset {
  const cleanName = name.trim().slice(0, 32) || 'CUSTOM FRAME'
  const id = `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  return sanitizeCustomPlatePreset({
    id,
    name: cleanName,
    mode: options.mode,
    template: options.template,
    tone: options.tone,
    borderScale: options.borderScale,
    showExif: options.showExif,
    showPalette: options.showPalette,
    showBrand: options.showBrand,
    showRecipeBadge: options.showRecipeBadge,
    format: options.format,
    quality: options.quality,
    resolution: options.resolution,
    customNote: options.customNote,
    customBg: options.customBg,
    customInk: options.customInk,
    customAccent: options.customAccent
  })!
}

export function applyCustomPlatePreset(
  current: ExportOptions,
  preset: CustomPlatePreset
): ExportOptions {
  return {
    ...current,
    mode: preset.mode,
    template: preset.template,
    tone: preset.tone,
    borderScale: preset.borderScale,
    showExif: preset.showExif,
    showPalette: preset.showPalette,
    showBrand: preset.showBrand,
    showRecipeBadge: preset.showRecipeBadge,
    format: preset.format,
    quality: preset.quality,
    resolution: preset.resolution,
    customNote: preset.customNote,
    customBg: preset.customBg,
    customInk: preset.customInk,
    customAccent: preset.customAccent
  }
}
