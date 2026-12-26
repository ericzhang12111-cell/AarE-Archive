import {
  CASE_SKINS,
  ROOM_LIGHTS,
  ROOM_SURFACES,
  STUDIO_PRESETS,
  type ArrayFloorParams,
  type CameraRenderParams,
  type CaseSkinId,
  type CustomLightRig,
  type HoverMode,
  type LightColorMode,
  type LightKind,
  type MaterialSssParams,
  type OpticsPostParams,
  type RenderQualityId,
  type RoomLightId,
  type RoomSurfaceId,
  type StudioPresetId,
  type ThemeMode,
  type VisualStyleConfig
} from './types.ts'

export const STYLE_STORAGE_KEY = 'rhine.stage1.style.v1'

const LEGACY_CYCLES_PRESET_MAP: Record<string, Exclude<StudioPresetId, 'custom'>> = {
  'white-l3': 'warm-studio',
  cream: 'cream-polymer',
  rhine: 'rhine-lab',
  'white-l2': 'white-gallery',
  'blackout-l5': 'blackout-rim',
  'blackout-l1': 'obsidian-warm',
  glass: 'clear-glass'
}

export function createDefaultStyleConfig(): VisualStyleConfig {
  const p = STUDIO_PRESETS['warm-studio']
  return {
    version: 1,
    studioPreset: 'warm-studio',
    caseSkin: p.caseSkin,
    roomSurface: p.roomSurface,
    roomLight: p.roomLight,
    lightIntensity: p.lightIntensity,
    customLight: { ...p.customLight },
    camera: { ...p.camera },
    arrayFloor: { ...p.arrayFloor },
    optics: { ...p.optics },
    material: { ...p.material },
    theme: p.theme,
    caseFrost: p.material.coverFrost,
    hoverMode: 'label',
    topTitles: true,
    renderQuality: 'ultra',
    showPerfHud: true
  }
}

function clampRange(val: unknown, fallback: number, min: number, max: number, decimals = 2): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback
  const factor = Math.pow(10, decimals)
  return Math.round(Math.min(max, Math.max(min, val)) * factor) / factor
}

function sanitizeHex(val: unknown, fallback: string): string {
  return typeof val === 'string' && /^#[0-9a-f]{6}$/i.test(val.trim())
    ? val.trim().toLowerCase()
    : fallback
}

export function sanitizeCameraParams(raw: unknown, base: CameraRenderParams): CameraRenderParams {
  if (!raw || typeof raw !== 'object') return { ...base }
  const r = raw as Record<string, unknown>
  return {
    yaw: clampRange(r.yaw, base.yaw, -1.45, 1.45, 3),
    pitch: clampRange(r.pitch, base.pitch, 0.08, 1.15, 3),
    distance: clampRange(r.distance, base.distance, 14, 68, 1),
    fov: clampRange(r.fov, base.fov, 8, 36, 1),
    targetY: clampRange(r.targetY, base.targetY, 1.2, 5.5, 2),
    targetShiftX: clampRange(r.targetShiftX, base.targetShiftX, -3.5, 3.5, 2)
  }
}

export function sanitizeArrayFloorParams(raw: unknown, base: ArrayFloorParams): ArrayFloorParams {
  if (!raw || typeof raw !== 'object') return { ...base }
  const r = raw as Record<string, unknown>
  return {
    slotPitchZ: clampRange(r.slotPitchZ, base.slotPitchZ, 0.45, 1.15, 2),
    shelfPitchX: clampRange(r.shelfPitchX, base.shelfPitchX, 3.9, 6.8, 2),
    swellHeight: clampRange(r.swellHeight, base.swellHeight, 0, 2.5, 2),
    selectLift: clampRange(r.selectLift, base.selectLift, 0.4, 2.6, 2),
    waveStagger: clampRange(r.waveStagger, base.waveStagger, 0, 4.0, 2),
    floorGlow: clampRange(r.floorGlow, base.floorGlow, 0, 2.4, 2),
    floorRadius: clampRange(r.floorRadius, base.floorRadius, 6, 36, 1),
    floorColorHex: sanitizeHex(r.floorColorHex, base.floorColorHex)
  }
}

export function sanitizeOpticsParams(raw: unknown, base: OpticsPostParams, rawRoot?: Record<string, unknown>): OpticsPostParams {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const legacyDof = rawRoot && typeof rawRoot.enableDof === 'boolean' ? rawRoot.enableDof : base.enableDof
  const legacyBloom = rawRoot && typeof rawRoot.enableBloom === 'boolean' ? rawRoot.enableBloom : base.enableBloom
  return {
    enableDof: typeof r.enableDof === 'boolean' ? r.enableDof : legacyDof,
    dofAperture: clampRange(r.dofAperture, base.dofAperture, 0, 2.2, 2),
    dofFocalRange: clampRange(r.dofFocalRange, base.dofFocalRange, 0.8, 14, 1),
    dofFocusOffset: clampRange(r.dofFocusOffset, base.dofFocusOffset, -12, 12, 1),
    enableBloom: typeof r.enableBloom === 'boolean' ? r.enableBloom : legacyBloom,
    bloomStrength: clampRange(r.bloomStrength, base.bloomStrength, 0, 1.2, 2),
    bloomThreshold: clampRange(r.bloomThreshold, base.bloomThreshold, 0.3, 1.8, 2),
    bloomRadius: clampRange(r.bloomRadius, base.bloomRadius, 0, 1.2, 2),
    vignette: clampRange(r.vignette, base.vignette, 0, 0.7, 2),
    fogDensity: clampRange(r.fogDensity, base.fogDensity, 0.005, 0.075, 3),
    fogColorHex: sanitizeHex(r.fogColorHex, base.fogColorHex)
  }
}

export function sanitizeMaterialParams(raw: unknown, base: MaterialSssParams, legacyFrost?: unknown): MaterialSssParams {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const fallbackFrost = typeof legacyFrost === 'boolean' ? legacyFrost : base.coverFrost
  return {
    shadowSoftness: clampRange(r.shadowSoftness, base.shadowSoftness, 0, 1.5, 2),
    contactAo: clampRange(r.contactAo, base.contactAo, 0, 1.4, 2),
    sssStrength: clampRange(r.sssStrength, base.sssStrength, 0, 1.8, 2),
    sssColorHex: sanitizeHex(r.sssColorHex, base.sssColorHex),
    polymerTintMix: clampRange(r.polymerTintMix, base.polymerTintMix, 0, 1, 2),
    polymerTintHex: sanitizeHex(r.polymerTintHex, base.polymerTintHex),
    polymerRoughness: clampRange(r.polymerRoughness, base.polymerRoughness, 0.08, 0.92, 2),
    coverFrost: typeof r.coverFrost === 'boolean' ? r.coverFrost : fallbackFrost,
    coverFrostAmount: clampRange(r.coverFrostAmount, base.coverFrostAmount, 0, 1, 2),
    coverTransmit: clampRange(r.coverTransmit, base.coverTransmit, 0, 1, 2)
  }
}

export function sanitizeCustomLight(raw: unknown, presetId: RoomLightId): CustomLightRig {
  const base = ROOM_LIGHTS[presetId in ROOM_LIGHTS ? presetId : 'top-light'].rig
  if (!raw || typeof raw !== 'object') return { ...base }
  const r = raw as Record<string, unknown>

  const kind: LightKind =
    r.kind === 'area' || r.kind === 'directional' || r.kind === 'point' || r.kind === 'spot'
      ? r.kind
      : base.kind

  const colorMode: LightColorMode =
    r.colorMode === 'kelvin' || r.colorMode === 'custom' ? r.colorMode : base.colorMode

  const colorHex =
    typeof r.colorHex === 'string' && /^#[0-9a-f]{6}$/i.test(r.colorHex.trim())
      ? r.colorHex.trim().toLowerCase()
      : base.colorHex

  return {
    kind,
    azimuth: clampRange(r.azimuth, base.azimuth, -180, 180, 0),
    elevation: clampRange(r.elevation, base.elevation, 5, 88, 0),
    distance: clampRange(r.distance, base.distance, 6, 65, 1),
    size: clampRange(r.size, base.size, 4, 36, 0),
    power: clampRange(r.power, base.power, 0.2, 2.5, 2),
    colorMode,
    kelvin: clampRange(r.kelvin, base.kelvin, 2200, 10000, 0),
    colorHex,
    rimEnabled: typeof r.rimEnabled === 'boolean' ? r.rimEnabled : base.rimEnabled,
    rimAzimuth: clampRange(r.rimAzimuth, base.rimAzimuth, -180, 180, 0),
    rimElevation: clampRange(r.rimElevation, base.rimElevation, 5, 85, 0),
    rimKelvin: clampRange(r.rimKelvin, base.rimKelvin, 2200, 10000, 0),
    rimPower: clampRange(r.rimPower, base.rimPower, 0, 2.0, 2),
    floorGlow: clampRange(r.floorGlow, base.floorGlow, 0, 2.0, 2),
    ambient: clampRange(r.ambient, base.ambient, 0.05, 0.85, 2)
  }
}

export function sanitizeStyleConfig(raw: unknown): VisualStyleConfig {
  const def = createDefaultStyleConfig()
  if (!raw || typeof raw !== 'object') return def
  const r = raw as Record<string, unknown>

  let studioPreset: StudioPresetId = def.studioPreset
  if (typeof r.studioPreset === 'string' && (r.studioPreset === 'custom' || r.studioPreset in STUDIO_PRESETS)) {
    studioPreset = r.studioPreset as StudioPresetId
  } else if (typeof r.cyclesPreset === 'string' && r.cyclesPreset in LEGACY_CYCLES_PRESET_MAP) {
    studioPreset = LEGACY_CYCLES_PRESET_MAP[r.cyclesPreset]
  }

  const presetBase =
    studioPreset !== 'custom' && studioPreset in STUDIO_PRESETS
      ? STUDIO_PRESETS[studioPreset]
      : STUDIO_PRESETS['warm-studio']

  // Migrate legacy 'lab' case skin name to authentic 'rhine'
  const rawSkin = r.caseSkin === 'lab' ? 'rhine' : r.caseSkin
  const caseSkin: CaseSkinId =
    typeof rawSkin === 'string' && rawSkin in CASE_SKINS
      ? (rawSkin as CaseSkinId)
      : presetBase.caseSkin

  const roomSurface: RoomSurfaceId =
    typeof r.roomSurface === 'string' && r.roomSurface in ROOM_SURFACES
      ? (r.roomSurface as RoomSurfaceId)
      : presetBase.roomSurface

  const roomLight: RoomLightId =
    typeof r.roomLight === 'string' && r.roomLight in ROOM_LIGHTS
      ? (r.roomLight as RoomLightId)
      : presetBase.roomLight

  const theme: ThemeMode = r.theme === 'dark' || r.theme === 'light' ? r.theme : presetBase.theme
  const hoverMode: HoverMode =
    r.hoverMode === 'outline' || r.hoverMode === 'label' || r.hoverMode === 'none'
      ? r.hoverMode
      : def.hoverMode

  const material = sanitizeMaterialParams(r.material, presetBase.material, r.caseFrost)
  const caseFrost = typeof r.caseFrost === 'boolean' ? r.caseFrost : material.coverFrost
  material.coverFrost = caseFrost

  let lightIntensity = clampRange(r.lightIntensity, presetBase.lightIntensity, 0.6, 1.5, 2)
  let customLight = sanitizeCustomLight(r.customLight, roomLight)
  let arrayFloor = sanitizeArrayFloorParams(r.arrayFloor, presetBase.arrayFloor)
  let optics = sanitizeOpticsParams(r.optics, presetBase.optics, r)

  const legacyBloomFingerprint =
    (studioPreset === 'blackout-rim' &&
      Math.abs(optics.bloomStrength - 0.14) < 0.002 &&
      Math.abs(optics.bloomThreshold - 1.08) < 0.002) ||
    (studioPreset === 'obsidian-warm' &&
      Math.abs(optics.bloomStrength - 0.16) < 0.002 &&
      Math.abs(optics.bloomThreshold - 1.06) < 0.002) ||
    (studioPreset === 'warm-studio' &&
      Math.abs(optics.bloomStrength - 0.18) < 0.002 &&
      Math.abs(optics.bloomThreshold - 0.92) < 0.002)

  if (legacyBloomFingerprint) {
    optics = {
      ...optics,
      bloomStrength: presetBase.optics.bloomStrength,
      bloomThreshold: presetBase.optics.bloomThreshold,
      bloomRadius: presetBase.optics.bloomRadius
    }
    if (studioPreset === 'blackout-rim' || studioPreset === 'obsidian-warm') {
      lightIntensity = presetBase.lightIntensity
      customLight = { ...presetBase.customLight }
      arrayFloor = {
        ...arrayFloor,
        floorGlow: presetBase.arrayFloor.floorGlow,
        floorColorHex: presetBase.arrayFloor.floorColorHex
      }
      material.polymerRoughness = presetBase.material.polymerRoughness
      material.sssStrength = presetBase.material.sssStrength
    }
  }

  const revertRhineAccessExperiment =
    (studioPreset === 'rhine-lab' &&
      (optics.fogColorHex === '#ece8e5' ||
        optics.fogColorHex === '#d8d3cc' ||
        optics.fogColorHex === '#cbd1d2')) ||
    (studioPreset === 'blackout-rim' &&
      (optics.fogColorHex === '#08090b' || optics.fogColorHex === '#202733')) ||
    (studioPreset === 'obsidian-warm' && optics.fogColorHex === '#140c06') ||
    (studioPreset === 'white-gallery' && optics.fogColorHex === '#e8e7e1')
  if (revertRhineAccessExperiment) {
    lightIntensity = presetBase.lightIntensity
    customLight = { ...presetBase.customLight }
    arrayFloor = { ...presetBase.arrayFloor }
    optics = { ...presetBase.optics }
    Object.assign(material, presetBase.material)
  }

  return {
    version: 1,
    studioPreset,
    caseSkin,
    roomSurface,
    roomLight,
    lightIntensity,
    customLight,
    camera: sanitizeCameraParams(r.camera, presetBase.camera),
    arrayFloor,
    optics,
    material,
    theme,
    caseFrost,
    hoverMode,
    topTitles: typeof r.topTitles === 'boolean' ? r.topTitles : def.topTitles,
    renderQuality:
      r.renderQuality === 'balanced' || r.renderQuality === 'high' || r.renderQuality === 'ultra'
        ? (r.renderQuality as RenderQualityId)
        : def.renderQuality,
    showPerfHud: typeof r.showPerfHud === 'boolean' ? r.showPerfHud : def.showPerfHud
  }
}

export function loadStyleConfig(
  storage?: Pick<Storage, 'getItem'> | null
): VisualStyleConfig {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return createDefaultStyleConfig()
  try {
    const raw = store.getItem(STYLE_STORAGE_KEY)
    if (!raw) return createDefaultStyleConfig()
    return sanitizeStyleConfig(JSON.parse(raw))
  } catch {
    return createDefaultStyleConfig()
  }
}

export function saveStyleConfig(
  config: VisualStyleConfig,
  storage?: Pick<Storage, 'setItem'> | null
): VisualStyleConfig {
  const clean = sanitizeStyleConfig(config)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(STYLE_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore quota/private storage errors
    }
  }
  return clean
}

export function resolveEffectiveCaseSkin(
  caseStyle: 'rhine' | 'lab' | undefined,
  globalSkin: CaseSkinId
): CaseSkinId {
  if (caseStyle === 'lab') {
    if (globalSkin === 'aare-rhine' || globalSkin === 'aare-v3-rhine') return globalSkin
    return 'rhine'
  }
  if (caseStyle === 'rhine') {
    if (globalSkin === 'rhine') return 'archive'
    if (globalSkin === 'aare-rhine') return 'aare-archive'
    if (globalSkin === 'aare-v3-rhine') return 'aare-v3-archive'
    return globalSkin
  }
  return globalSkin
}
