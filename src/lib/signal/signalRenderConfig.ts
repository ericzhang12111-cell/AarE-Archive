import type { RenderQualityId } from '../style/types.ts'

export type SignalLookPresetId = 'studio' | 'cinema' | 'clinical' | 'custom'
export type SignalMotionMode = 'still' | 'sway' | 'orbit'
export type Signal3DSubjectId = 'mobius' | 'custom'

export interface SignalRenderConfig {
  version: 1
  preset: SignalLookPresetId
  subject: 'mobius'
  motion: SignalMotionMode
  exposure: number
  bloomEnabled: boolean
  bloomStrength: number
  bloomThreshold: number
  bloomRadius: number
  contrast: number
  vignette: number
  envIntensity: number
  lightIntensity: number
  inlayGlow: number
  glassClarity: number
}

export interface SignalLookPresetMeta {
  id: Exclude<SignalLookPresetId, 'custom'>
  label: string
  shortLabel: string
  note: string
  config: Omit<SignalRenderConfig, 'version' | 'preset' | 'subject'>
}

export interface Signal3DPerfStats {
  fps: number
  msaaSamples: number
  quality: RenderQualityId
  triangles: number
  drawCalls: number
  idle: boolean
}

export const SIGNAL_RENDER_STORAGE_KEY = 'rhine.stage1.signal3d.v1'

export const SIGNAL_LOOK_PRESETS: Record<Exclude<SignalLookPresetId, 'custom'>, SignalLookPresetMeta> = {
  studio: {
    id: 'studio',
    label: 'RHINE STUDIO',
    shortLabel: 'STUDIO',
    note: 'Authentic RhinE AgX base contrast studio lighting with neutral matte dark graphite & crisp void glass.',
    config: {
      motion: 'sway',
      exposure: 1.04,
      bloomEnabled: true,
      bloomStrength: 0.28,
      bloomThreshold: 0.95,
      bloomRadius: 0.42,
      contrast: 1.00,
      vignette: 0.0,
      envIntensity: 1.00,
      lightIntensity: 1.02,
      inlayGlow: 1.15,
      glassClarity: 1.00
    }
  },
  cinema: {
    id: 'cinema',
    label: 'PROMO 4K',
    shortLabel: 'CINEMA',
    note: 'AgX medium-high contrast macro look with lush orange inlay bloom and gleaming copper sheen.',
    config: {
      motion: 'sway',
      exposure: 1.12,
      bloomEnabled: true,
      bloomStrength: 0.56,
      bloomThreshold: 0.96,
      bloomRadius: 0.62,
      contrast: 1.12,
      vignette: 0.30,
      envIntensity: 1.25,
      lightIntensity: 1.20,
      inlayGlow: 1.55,
      glassClarity: 1.12
    }
  },
  clinical: {
    id: 'clinical',
    label: 'LAB INSPECT',
    shortLabel: 'CLINICAL',
    note: 'Neutral technical inspection lighting prioritizing copper coil visibility, chamfers, and zero vignette.',
    config: {
      motion: 'still',
      exposure: 1.00,
      bloomEnabled: true,
      bloomStrength: 0.16,
      bloomThreshold: 1.42,
      bloomRadius: 0.32,
      contrast: 1.00,
      vignette: 0.0,
      envIntensity: 1.05,
      lightIntensity: 1.00,
      inlayGlow: 0.90,
      glassClarity: 1.24
    }
  }
}

export const SIGNAL_LOOK_PRESET_LIST: SignalLookPresetMeta[] = [
  SIGNAL_LOOK_PRESETS.studio,
  SIGNAL_LOOK_PRESETS.cinema,
  SIGNAL_LOOK_PRESETS.clinical
]

export function createDefaultSignalRenderConfig(): SignalRenderConfig {
  const base = SIGNAL_LOOK_PRESETS.studio.config
  return {
    version: 1,
    preset: 'studio',
    subject: 'mobius',
    ...base
  }
}

function clampVal(val: unknown, fallback: number, min: number, max: number, decimals = 2): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  const f = Math.pow(10, decimals)
  return Math.round(Math.min(max, Math.max(min, val)) * f) / f
}

export function applySignalLookPreset(
  current: SignalRenderConfig,
  presetId: Exclude<SignalLookPresetId, 'custom'>
): SignalRenderConfig {
  const meta = SIGNAL_LOOK_PRESETS[presetId] ?? SIGNAL_LOOK_PRESETS.studio
  return {
    version: 1,
    preset: meta.id,
    subject: current.subject,
    ...meta.config,
    motion: current.motion === 'orbit' ? 'orbit' : meta.config.motion
  }
}

export function sanitizeSignalRenderConfig(raw: unknown): SignalRenderConfig {
  const def = createDefaultSignalRenderConfig()
  if (!raw || typeof raw !== 'object') return def
  const r = raw as Record<string, unknown>

  const preset: SignalLookPresetId =
    r.preset === 'studio' || r.preset === 'cinema' || r.preset === 'clinical' || r.preset === 'custom'
      ? r.preset
      : 'studio'

  const subject: 'mobius' = 'mobius'

  const base =
    preset !== 'custom' ? SIGNAL_LOOK_PRESETS[preset].config : SIGNAL_LOOK_PRESETS.studio.config

  const motion: SignalMotionMode =
    r.motion === 'still' || r.motion === 'sway' || r.motion === 'orbit' ? r.motion : base.motion

  return {
    version: 1,
    preset,
    subject,
    motion,
    exposure: clampVal(r.exposure, base.exposure, 0.65, 1.65, 2),
    bloomEnabled: typeof r.bloomEnabled === 'boolean' ? r.bloomEnabled : base.bloomEnabled,
    bloomStrength: clampVal(r.bloomStrength, base.bloomStrength, 0.0, 1.4, 2),
    bloomThreshold: clampVal(r.bloomThreshold, base.bloomThreshold, 0.55, 1.8, 2),
    bloomRadius: clampVal(r.bloomRadius, base.bloomRadius, 0.1, 1.0, 2),
    contrast: clampVal(r.contrast, base.contrast, 0.85, 1.3, 2),
    vignette: clampVal(r.vignette, base.vignette, 0.0, 0.55, 2),
    envIntensity: clampVal(r.envIntensity, base.envIntensity, 0.2, 2.2, 2),
    lightIntensity: clampVal(r.lightIntensity, base.lightIntensity, 0.4, 2.2, 2),
    inlayGlow: clampVal(r.inlayGlow, base.inlayGlow, 0.3, 2.6, 2),
    glassClarity: clampVal(r.glassClarity, base.glassClarity, 0.2, 1.6, 2)
  }
}

export function loadSignalRenderConfig(
  storage?: Pick<Storage, 'getItem'> | null
): SignalRenderConfig {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return createDefaultSignalRenderConfig()
  try {
    const raw = store.getItem(SIGNAL_RENDER_STORAGE_KEY)
    if (!raw) return createDefaultSignalRenderConfig()
    return sanitizeSignalRenderConfig(JSON.parse(raw))
  } catch {
    return createDefaultSignalRenderConfig()
  }
}

export function saveSignalRenderConfig(
  config: SignalRenderConfig,
  storage?: Pick<Storage, 'setItem'> | null
): SignalRenderConfig {
  const clean = sanitizeSignalRenderConfig(config)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(SIGNAL_RENDER_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}
