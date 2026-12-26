import {
  createDefaultStyleConfig,
  sanitizeArrayFloorParams,
  sanitizeCustomLight,
  sanitizeOpticsParams,
  sanitizeStyleConfig
} from './store.ts'
import {
  kelvinToRgb,
  rgbToHex,
  ROOM_LIGHTS,
  ROOM_SURFACES,
  type ArrayFloorParams,
  type CustomLightRig,
  type OpticsPostParams,
  type RoomLightId,
  type RoomSurfaceId,
  type ThemeMode,
  type VisualStyleConfig
} from './types.ts'

export const CUSTOM_STYLE_PRESETS_KEY = 'rhine.stage1.styleWorkspaces.v1'
export const MAX_CUSTOM_STYLE_PRESETS = 24
export const STUDIO_WORKSPACE_SCHEMA = 'aare.style.workspace.v1'
export const LIGHTING_ENV_SCHEMA = 'aare.style.lighting.v1'

export interface CustomStylePreset {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  swatchCss: string
  config: VisualStyleConfig
}

export interface LightingEnvPayload {
  roomSurface: RoomSurfaceId
  roomLight: RoomLightId
  lightIntensity: number
  theme: ThemeMode
  customLight: CustomLightRig
  floorGlow: number
  floorRadius: number
  floorColorHex: string
  fogDensity: number
  fogColorHex: string
}

export interface StudioWorkspaceExportEnvelope {
  schema: typeof STUDIO_WORKSPACE_SCHEMA
  kind: 'studio-workspace'
  name: string
  exportedAt: string
  config: VisualStyleConfig
}

export interface LightingEnvExportEnvelope {
  schema: typeof LIGHTING_ENV_SCHEMA
  kind: 'lighting-env'
  name: string
  exportedAt: string
  lighting: LightingEnvPayload
}

export type ParsedStyleImport =
  | { kind: 'studio-workspace'; name: string; config: VisualStyleConfig }
  | { kind: 'lighting-env'; name: string; lighting: LightingEnvPayload; config: VisualStyleConfig }

function cloneConfig(cfg: VisualStyleConfig): VisualStyleConfig {
  const clean = sanitizeStyleConfig(cfg)
  return {
    ...clean,
    customLight: { ...clean.customLight },
    camera: { ...clean.camera },
    arrayFloor: { ...clean.arrayFloor },
    optics: { ...clean.optics },
    material: { ...clean.material }
  }
}

export function buildSwatchFromConfig(cfg: VisualStyleConfig): string {
  const base = cfg.theme === 'dark' ? '#121211' : '#ebe9e1'
  const keyHex =
    cfg.customLight.colorMode === 'custom'
      ? cfg.customLight.colorHex
      : rgbToHex(kelvinToRgb(cfg.customLight.kelvin))
  const rimHex = rgbToHex(kelvinToRgb(cfg.customLight.rimKelvin))
  const floorHex = cfg.arrayFloor.floorColorHex || keyHex
  return `linear-gradient(125deg, ${base} 0%, ${floorHex} 46%, ${keyHex} 78%, ${rimHex} 100%)`
}

function sanitizePresetName(raw: unknown, fallback = 'CUSTOM STUDIO'): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim().replace(/\s+/g, ' ').slice(0, 42)
  return trimmed.length > 0 ? trimmed : fallback
}

function createWorkspaceId(): string {
  return `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function sanitizeCustomStylePresetList(raw: unknown): CustomStylePreset[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: CustomStylePreset[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const id = typeof r.id === 'string' && r.id.trim().length > 0 ? r.id.trim().slice(0, 64) : createWorkspaceId()
    if (seen.has(id)) continue
    seen.add(id)
    const config = cloneConfig(sanitizeStyleConfig(r.config))
    const nowIso = new Date().toISOString()
    out.push({
      id,
      name: sanitizePresetName(r.name),
      createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : nowIso,
      updatedAt: typeof r.updatedAt === 'string' && r.updatedAt ? r.updatedAt : nowIso,
      swatchCss:
        typeof r.swatchCss === 'string' && r.swatchCss.trim().length > 0
          ? r.swatchCss.trim()
          : buildSwatchFromConfig(config),
      config
    })
    if (out.length >= MAX_CUSTOM_STYLE_PRESETS) break
  }
  return out
}

export function loadCustomStylePresets(
  storage?: Pick<Storage, 'getItem'> | null
): CustomStylePreset[] {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return []
  try {
    const raw = store.getItem(CUSTOM_STYLE_PRESETS_KEY)
    if (!raw) return []
    return sanitizeCustomStylePresetList(JSON.parse(raw))
  } catch {
    return []
  }
}

export function saveCustomStylePresets(
  presets: CustomStylePreset[],
  storage?: Pick<Storage, 'setItem'> | null
): CustomStylePreset[] {
  const clean = sanitizeCustomStylePresetList(presets)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(CUSTOM_STYLE_PRESETS_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota/private errors
    }
  }
  return clean
}

export function upsertCustomStylePreset(
  presets: CustomStylePreset[],
  name: string,
  config: VisualStyleConfig,
  existingId?: string
): { presets: CustomStylePreset[]; saved: CustomStylePreset } {
  const nowIso = new Date().toISOString()
  const cleanName = sanitizePresetName(name, `STUDIO ${presets.length + 1}`)
  const cleanConfig = cloneConfig(config)
  const swatchCss = buildSwatchFromConfig(cleanConfig)
  const existing = existingId ? presets.find((p) => p.id === existingId) : undefined

  if (existing) {
    const updated: CustomStylePreset = {
      ...existing,
      name: cleanName,
      updatedAt: nowIso,
      swatchCss,
      config: cleanConfig
    }
    return {
      saved: updated,
      presets: presets.map((p) => (p.id === existing.id ? updated : p))
    }
  }

  const saved: CustomStylePreset = {
    id: createWorkspaceId(),
    name: cleanName,
    createdAt: nowIso,
    updatedAt: nowIso,
    swatchCss,
    config: cleanConfig
  }
  return {
    saved,
    presets: [saved, ...presets].slice(0, MAX_CUSTOM_STYLE_PRESETS)
  }
}

export function renameCustomStylePreset(
  presets: CustomStylePreset[],
  id: string,
  nextName: string
): CustomStylePreset[] {
  const cleanName = sanitizePresetName(nextName, '')
  if (!cleanName) return presets
  const nowIso = new Date().toISOString()
  return presets.map((p) => (p.id === id ? { ...p, name: cleanName, updatedAt: nowIso } : p))
}

export function deleteCustomStylePreset(presets: CustomStylePreset[], id: string): CustomStylePreset[] {
  return presets.filter((p) => p.id !== id)
}

export function extractLightingEnvPayload(config: VisualStyleConfig): LightingEnvPayload {
  const clean = sanitizeStyleConfig(config)
  return {
    roomSurface: clean.roomSurface,
    roomLight: clean.roomLight,
    lightIntensity: clean.lightIntensity,
    theme: clean.theme,
    customLight: { ...clean.customLight },
    floorGlow: clean.arrayFloor.floorGlow,
    floorRadius: clean.arrayFloor.floorRadius,
    floorColorHex: clean.arrayFloor.floorColorHex,
    fogDensity: clean.optics.fogDensity,
    fogColorHex: clean.optics.fogColorHex
  }
}

export function sanitizeLightingEnvPayload(
  raw: unknown,
  fallbackBase: VisualStyleConfig
): LightingEnvPayload {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const def = extractLightingEnvPayload(fallbackBase)
  const roomSurface: RoomSurfaceId =
    typeof r.roomSurface === 'string' && r.roomSurface in ROOM_SURFACES
      ? (r.roomSurface as RoomSurfaceId)
      : def.roomSurface
  const roomLight: RoomLightId =
    typeof r.roomLight === 'string' && r.roomLight in ROOM_LIGHTS
      ? (r.roomLight as RoomLightId)
      : def.roomLight
  const theme: ThemeMode = r.theme === 'dark' || r.theme === 'light' ? r.theme : def.theme
  const lightIntensity =
    typeof r.lightIntensity === 'number' && Number.isFinite(r.lightIntensity)
      ? Math.round(Math.min(1.5, Math.max(0.6, r.lightIntensity)) * 100) / 100
      : def.lightIntensity
  const customLight = sanitizeCustomLight(r.customLight, roomLight)
  const sanitizedFloor: ArrayFloorParams = sanitizeArrayFloorParams(
    {
      ...fallbackBase.arrayFloor,
      floorGlow: r.floorGlow ?? def.floorGlow,
      floorRadius: r.floorRadius ?? def.floorRadius,
      floorColorHex: r.floorColorHex ?? def.floorColorHex
    },
    fallbackBase.arrayFloor
  )
  const sanitizedOptics: OpticsPostParams = sanitizeOpticsParams(
    {
      ...fallbackBase.optics,
      fogDensity: r.fogDensity ?? def.fogDensity,
      fogColorHex: r.fogColorHex ?? def.fogColorHex
    },
    fallbackBase.optics
  )

  return {
    roomSurface,
    roomLight,
    lightIntensity,
    theme,
    customLight,
    floorGlow: sanitizedFloor.floorGlow,
    floorRadius: sanitizedFloor.floorRadius,
    floorColorHex: sanitizedFloor.floorColorHex,
    fogDensity: sanitizedOptics.fogDensity,
    fogColorHex: sanitizedOptics.fogColorHex
  }
}

export function applyImportedLightingEnv(
  base: VisualStyleConfig,
  lighting: LightingEnvPayload
): VisualStyleConfig {
  const cleanBase = cloneConfig(base)
  return sanitizeStyleConfig({
    ...cleanBase,
    studioPreset: 'custom',
    roomSurface: lighting.roomSurface,
    roomLight: lighting.roomLight,
    lightIntensity: lighting.lightIntensity,
    theme: lighting.theme,
    customLight: { ...lighting.customLight },
    arrayFloor: {
      ...cleanBase.arrayFloor,
      floorGlow: lighting.floorGlow,
      floorRadius: lighting.floorRadius,
      floorColorHex: lighting.floorColorHex
    },
    optics: {
      ...cleanBase.optics,
      fogDensity: lighting.fogDensity,
      fogColorHex: lighting.fogColorHex
    }
  })
}

export function serializeStudioWorkspaceJson(name: string, config: VisualStyleConfig): string {
  const envelope: StudioWorkspaceExportEnvelope = {
    schema: STUDIO_WORKSPACE_SCHEMA,
    kind: 'studio-workspace',
    name: sanitizePresetName(name, 'AARE STUDIO'),
    exportedAt: new Date().toISOString(),
    config: cloneConfig(config)
  }
  return JSON.stringify(envelope, null, 2)
}

export function serializeLightingEnvJson(name: string, config: VisualStyleConfig): string {
  const envelope: LightingEnvExportEnvelope = {
    schema: LIGHTING_ENV_SCHEMA,
    kind: 'lighting-env',
    name: sanitizePresetName(name, 'AARE LIGHTING RIG'),
    exportedAt: new Date().toISOString(),
    lighting: extractLightingEnvPayload(config)
  }
  return JSON.stringify(envelope, null, 2)
}

export function parseStyleImportJson(
  rawText: string,
  baseConfig: VisualStyleConfig = createDefaultStyleConfig(),
  locale: 'zh' | 'en' = 'zh'
): ParsedStyleImport {
  const zh = locale === 'zh'
  const lightingName = zh ? '导入的灯组' : 'IMPORTED LIGHTING'
  const studioName = zh ? '导入的工作区' : 'IMPORTED STUDIO'
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error(zh ? 'JSON 语法无效，请检查格式后重试' : 'Invalid JSON. Check the syntax and try again.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(zh ? 'JSON 顶层必须是配置对象' : 'Expected a configuration object at the top level.')
  }

  const obj = parsed as Record<string, unknown>
  if (obj.kind === 'lighting-env' || obj.schema === LIGHTING_ENV_SCHEMA) {
    if (!obj.lighting || typeof obj.lighting !== 'object' || Array.isArray(obj.lighting)) {
      throw new Error(zh ? '缺少有效的 lighting 灯光配置字段' : 'Expected a valid lighting object.')
    }
    const lighting = sanitizeLightingEnvPayload(obj.lighting, baseConfig)
    const name = sanitizePresetName(obj.name, lightingName)
    return {
      kind: 'lighting-env',
      name,
      lighting,
      config: applyImportedLightingEnv(baseConfig, lighting)
    }
  }

  if (obj.kind === 'studio-workspace' || obj.schema === STUDIO_WORKSPACE_SCHEMA) {
    if (!obj.config || typeof obj.config !== 'object' || Array.isArray(obj.config)) {
      throw new Error(zh ? '缺少有效的 config 工作区配置字段' : 'Expected a valid workspace config object.')
    }
    const config = cloneConfig(sanitizeStyleConfig(obj.config))
    const name = sanitizePresetName(obj.name, studioName)
    return { kind: 'studio-workspace', name, config }
  }

  // Raw lighting payload shortcut
  if ('customLight' in obj && !('caseSkin' in obj) && !('camera' in obj)) {
    const lighting = sanitizeLightingEnvPayload(obj, baseConfig)
    const name = sanitizePresetName(obj.name, lightingName)
    return {
      kind: 'lighting-env',
      name,
      lighting,
      config: applyImportedLightingEnv(baseConfig, lighting)
    }
  }

  // Raw VisualStyleConfig fallback (must contain at least one recognized style key)
  const recognizedKeys = [
    'studioPreset',
    'caseSkin',
    'roomSurface',
    'roomLight',
    'customLight',
    'camera',
    'arrayFloor',
    'optics',
    'material'
  ]
  if (!recognizedKeys.some((k) => k in obj)) {
    throw new Error(zh ? '未识别的 AarE 风格工作区或灯光 JSON' : 'Unrecognized AarE workspace or lighting JSON.')
  }
  const config = cloneConfig(sanitizeStyleConfig(obj))
  const name = sanitizePresetName(obj.name, studioName)
  return { kind: 'studio-workspace', name, config }
}

export function slugifyPresetFilename(name: string, suffix: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${clean || 'aare-style'}-${suffix}.json`
}
