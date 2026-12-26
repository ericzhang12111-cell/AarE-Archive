export type StudioPresetId =
  | 'warm-studio'
  | 'cream-polymer'
  | 'rhine-lab'
  | 'white-gallery'
  | 'blackout-rim'
  | 'obsidian-warm'
  | 'clear-glass'
  | 'custom'
export type CaseSkinId =
  | 'archive'
  | 'blackout'
  | 'rhine'
  | 'frost'
  | 'marble'
  | 'aare-archive'
  | 'aare-blackout'
  | 'aare-rhine'
  | 'aare-v3-archive'
  | 'aare-v3-blackout'
  | 'aare-v3-rhine'
export type CaseArchetype = 'archive' | 'blackout' | 'rhine' | 'marble'
export type RoomSurfaceId = 'white' | 'cream' | 'blackout' | 'rhine-lab'
export type RoomLightId =
  | 'top-light'
  | 'warm-key'
  | 'backlight'
  | 'two-tone'
  | 'softbox'
  | 'floor-glow'
  | 'custom'
export type LightKind = 'area' | 'directional' | 'point' | 'spot'
export type LightColorMode = 'kelvin' | 'custom'
export type HoverMode = 'outline' | 'label' | 'none'
export type ThemeMode = 'light' | 'dark'
export type RenderQualityId = 'balanced' | 'high' | 'ultra'

export interface RenderQualitySpec {
  id: RenderQualityId
  label: string
  shortLabel: string
  note: string
  dprCap: number
  msaaSamples: number
  shadowSize: number
  gtaoEnabled: boolean
  gtaoDirs: number
  gtaoSteps: number
  dofTaps: number
  bloomScale: number
  refractionEnabled: boolean
}

export interface CustomLightRig {
  kind: LightKind
  azimuth: number
  elevation: number
  distance: number
  size: number
  power: number
  colorMode: LightColorMode
  kelvin: number
  colorHex: string
  rimEnabled: boolean
  rimAzimuth: number
  rimElevation: number
  rimKelvin: number
  rimPower: number
  floorGlow: number
  ambient: number
}

export interface CameraRenderParams {
  yaw: number
  pitch: number
  distance: number
  fov: number
  targetY: number
  targetShiftX: number
}

export interface ArrayFloorParams {
  slotPitchZ: number
  shelfPitchX: number
  swellHeight: number
  selectLift: number
  waveStagger: number
  floorGlow: number
  floorRadius: number
  floorColorHex: string
}

export interface OpticsPostParams {
  enableDof: boolean
  dofAperture: number
  dofFocalRange: number
  dofFocusOffset: number
  enableBloom: boolean
  bloomStrength: number
  bloomThreshold: number
  bloomRadius: number
  vignette: number
  fogDensity: number
  fogColorHex: string
}

export interface MaterialSssParams {
  shadowSoftness: number
  contactAo: number
  sssStrength: number
  sssColorHex: string
  polymerTintMix: number
  polymerTintHex: string
  polymerRoughness: number
  coverFrost: boolean
  coverFrostAmount: number
  coverTransmit: number
}

export interface StudioPresetMeta {
  id: Exclude<StudioPresetId, 'custom'>
  label: string
  shortLabel: string
  note: string
  swatchCss: string
  caseSkin: CaseSkinId
  roomSurface: RoomSurfaceId
  theme: ThemeMode
  roomLight: RoomLightId
  lightIntensity: number
  customLight: CustomLightRig
  camera: CameraRenderParams
  arrayFloor: ArrayFloorParams
  optics: OpticsPostParams
  material: MaterialSssParams
}

export interface VisualStyleConfig {
  version: 1
  studioPreset: StudioPresetId
  caseSkin: CaseSkinId
  roomSurface: RoomSurfaceId
  roomLight: RoomLightId
  lightIntensity: number
  customLight: CustomLightRig
  camera: CameraRenderParams
  arrayFloor: ArrayFloorParams
  optics: OpticsPostParams
  material: MaterialSssParams
  theme: ThemeMode
  caseFrost: boolean
  hoverMode: HoverMode
  topTitles: boolean
  renderQuality: RenderQualityId
  showPerfHud: boolean
}

export interface CaseSkinMeta {
  id: CaseSkinId
  archetype: CaseArchetype
  label: string
  shortLabel: string
  note: string
  face: [number, number, number]
  edge: [number, number, number]
  railMetal: [number, number, number]
  spineWell: [number, number, number]
  tab: [number, number, number]
  printEtch: [number, number, number]
  carrier: [number, number, number]
  dark: [number, number, number]
  paper: [number, number, number]
  ink: [number, number, number]
  roughness: number
  metalness: number
  opacity: number
  veinStrength: number
  rimScale: number
  swatchCss: string
}

export interface RoomSurfaceMeta {
  id: RoomSurfaceId
  label: string
  shortLabel: string
  note: string
  recommendedTheme: ThemeMode
  fogRgbLight: [number, number, number]
  fogRgbDark: [number, number, number]
  floorGlowRgb: [number, number, number]
  floorGlowStrength: number
  fogDensity: number
  swatchBg: string
  swatchFg: string
}

export interface RoomLightMeta {
  id: RoomLightId
  label: string
  note: string
  rig: CustomLightRig
}

export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = Math.min(12000, Math.max(1500, kelvin)) / 100
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592)
  const g =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * Math.pow(t - 60, -0.0755148492)
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307
  return [
    Math.max(0, Math.min(255, r)) / 255,
    Math.max(0, Math.min(255, g)) / 255,
    Math.max(0, Math.min(255, b)) / 255
  ]
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [1, 1, 1]
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

export function rgbToHex(rgb: [number, number, number]): string {
  const ch = rgb.map((v) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, '0')
  )
  return `#${ch.join('')}`
}

export const RENDER_QUALITY_PRESETS: Record<RenderQualityId, RenderQualitySpec> = {
  balanced: {
    id: 'balanced',
    label: 'BALANCED · ECO',
    shortLabel: 'BALANCED',
    note: '1.5× DPR · No MSAA · 1024 Shadow · 16-Tap Bokeh · Half Bloom',
    dprCap: 1.5,
    msaaSamples: 0,
    shadowSize: 1024,
    gtaoEnabled: false,
    gtaoDirs: 0,
    gtaoSteps: 0,
    dofTaps: 16,
    bloomScale: 0.5,
    refractionEnabled: false
  },
  high: {
    id: 'high',
    label: 'HIGH · STUDIO',
    shortLabel: 'HIGH',
    note: '2× DPR · 4× MSAA · 2048 Shadow · GTAO · 32-Tap Bokeh',
    dprCap: 2.0,
    msaaSamples: 4,
    shadowSize: 2048,
    gtaoEnabled: true,
    gtaoDirs: 4,
    gtaoSteps: 3,
    dofTaps: 32,
    bloomScale: 0.75,
    refractionEnabled: true
  },
  ultra: {
    id: 'ultra',
    label: 'ULTRA · CINEMA',
    shortLabel: 'ULTRA',
    note: '2× DPR · 4× MSAA · 4096 Shadow · Full GTAO · 48-Tap Bokeh · Full Bloom',
    dprCap: 2.0,
    msaaSamples: 4,
    shadowSize: 4096,
    gtaoEnabled: true,
    gtaoDirs: 6,
    gtaoSteps: 4,
    dofTaps: 48,
    bloomScale: 1.0,
    refractionEnabled: true
  }
}

export const RENDER_QUALITY_LIST: RenderQualitySpec[] = [
  RENDER_QUALITY_PRESETS.balanced,
  RENDER_QUALITY_PRESETS.high,
  RENDER_QUALITY_PRESETS.ultra
]

export const CASE_SKINS: Record<CaseSkinId, CaseSkinMeta> = {
  archive: {
    id: 'archive',
    archetype: 'archive',
    label: 'ARCHIVE · WHITE',
    shortLabel: 'ARCHIVE',
    note: 'Original white silk-matte shell, fine ticks, slanted vents & flush orange corner pips',
    face: [0.93, 0.928, 0.918],
    edge: [0.90, 0.896, 0.884],
    railMetal: [0.85, 0.852, 0.855],
    spineWell: [0.82, 0.816, 0.802],
    tab: [0.98, 0.42, 0.02],
    printEtch: [0.64, 0.635, 0.62],
    carrier: [0.87, 0.865, 0.85],
    dark: [0.14, 0.14, 0.135],
    paper: [0.94, 0.935, 0.91],
    ink: [0.05, 0.05, 0.048],
    roughness: 0.34,
    metalness: 0.18,
    opacity: 1.0,
    veinStrength: 0.0,
    rimScale: 0.95,
    swatchCss: 'linear-gradient(135deg, #f5f4ef 0%, #dcdad2 72%, #ff7a01 100%)'
  },
  blackout: {
    id: 'blackout',
    archetype: 'blackout',
    label: 'BLACKOUT · ANODIZED',
    shortLabel: 'BLACKOUT',
    note: 'Original black anodised aluminium, gloss black lip, topographic contours & status LED',
    face: [0.065, 0.065, 0.072],
    edge: [0.048, 0.048, 0.052],
    railMetal: [0.24, 0.24, 0.255],
    spineWell: [0.032, 0.032, 0.036],
    tab: [0.98, 0.44, 0.02],
    printEtch: [0.24, 0.24, 0.25],
    carrier: [0.045, 0.045, 0.048],
    dark: [0.09, 0.09, 0.095],
    paper: [0.045, 0.045, 0.048],
    ink: [0.92, 0.92, 0.90],
    roughness: 0.26,
    metalness: 0.82,
    opacity: 1.0,
    veinStrength: 0.0,
    rimScale: 1.45,
    swatchCss: 'linear-gradient(135deg, #101012 0%, #2b2c30 68%, #ff7a01 100%)'
  },
  rhine: {
    id: 'rhine',
    archetype: 'rhine',
    label: 'RHINE LAB · ORIGINAL',
    shortLabel: 'RHINE LAB',
    note: 'Original frosted agar-glass slab, left white label card, right window & exposed corner screws',
    face: [0.89, 0.885, 0.865],
    edge: [0.94, 0.945, 0.955],
    railMetal: [0.80, 0.82, 0.84],
    spineWell: [0.86, 0.86, 0.84],
    tab: [0.98, 0.44, 0.02],
    printEtch: [0.58, 0.59, 0.61],
    carrier: [0.85, 0.845, 0.825],
    dark: [0.16, 0.165, 0.17],
    paper: [0.95, 0.945, 0.93],
    ink: [0.12, 0.125, 0.13],
    roughness: 0.22,
    metalness: 0.14,
    opacity: 0.88,
    veinStrength: 0.0,
    rimScale: 1.25,
    swatchCss: 'linear-gradient(135deg, #eff2f4 0%, #d4d1c9 68%, #ff7a01 100%)'
  },
  frost: {
    id: 'frost',
    archetype: 'archive',
    label: 'FROST · CREAM POLYMER',
    shortLabel: 'FROST',
    note: 'Translucent warm cream polymer housing that glows with soft subsurface floor scatter',
    face: [0.92, 0.83, 0.72],
    edge: [0.88, 0.79, 0.68],
    railMetal: [0.90, 0.82, 0.72],
    spineWell: [0.82, 0.72, 0.60],
    tab: [0.98, 0.46, 0.04],
    printEtch: [0.64, 0.54, 0.44],
    carrier: [0.84, 0.74, 0.63],
    dark: [0.18, 0.14, 0.11],
    paper: [0.95, 0.91, 0.85],
    ink: [0.09, 0.07, 0.05],
    roughness: 0.42,
    metalness: 0.08,
    opacity: 0.90,
    veinStrength: 0.0,
    rimScale: 1.1,
    swatchCss: 'linear-gradient(135deg, #f3e4d0 0%, #cfab82 70%, #ff7a01 100%)'
  },
  marble: {
    id: 'marble',
    archetype: 'marble',
    label: 'MARBLE · SPECIMEN',
    shortLabel: 'MARBLE',
    note: 'Carved warm veined marble frame, ivory polymer edges & protruding orange top index tab',
    face: [0.92, 0.912, 0.888],
    edge: [0.88, 0.87, 0.845],
    railMetal: [0.82, 0.82, 0.825],
    spineWell: [0.80, 0.79, 0.77],
    tab: [0.98, 0.48, 0.02],
    printEtch: [0.56, 0.56, 0.54],
    carrier: [0.86, 0.852, 0.83],
    dark: [0.16, 0.16, 0.15],
    paper: [0.93, 0.92, 0.89],
    ink: [0.05, 0.05, 0.048],
    roughness: 0.34,
    metalness: 0.14,
    opacity: 1.0,
    veinStrength: 0.18,
    rimScale: 0.85,
    swatchCss: 'linear-gradient(135deg, #f3f1ea 0%, #d8d5cc 60%, #ff7a01 100%)'
  },
  'aare-archive': {
    id: 'aare-archive',
    archetype: 'archive',
    label: 'AARE v4 · ARCHIVE CAD',
    shortLabel: 'V4 WHITE',
    note: '9-layer clean satin-ABS chassis, titanium fasteners, optical glass & internal PCB',
    face: [0.93, 0.928, 0.918],
    edge: [0.90, 0.896, 0.884],
    railMetal: [0.85, 0.852, 0.855],
    spineWell: [0.82, 0.816, 0.802],
    tab: [0.98, 0.42, 0.02],
    printEtch: [0.64, 0.635, 0.62],
    carrier: [0.87, 0.865, 0.85],
    dark: [0.14, 0.14, 0.135],
    paper: [0.94, 0.935, 0.91],
    ink: [0.05, 0.05, 0.048],
    roughness: 0.34,
    metalness: 0.18,
    opacity: 1.0,
    veinStrength: 0.0,
    rimScale: 0.95,
    swatchCss: 'linear-gradient(135deg, #f5f4ef 0%, #dcdad2 72%, #ff7a01 100%)'
  },
  'aare-blackout': {
    id: 'aare-blackout',
    archetype: 'blackout',
    label: 'AARE v4 · BLACKOUT CAD',
    shortLabel: 'V4 DARK',
    note: '9-layer clean anodised aluminium shell, brushed steel trim, topo index & PCB',
    face: [0.065, 0.065, 0.072],
    edge: [0.048, 0.048, 0.052],
    railMetal: [0.24, 0.24, 0.255],
    spineWell: [0.032, 0.032, 0.036],
    tab: [0.98, 0.44, 0.02],
    printEtch: [0.24, 0.24, 0.25],
    carrier: [0.045, 0.045, 0.048],
    dark: [0.09, 0.09, 0.095],
    paper: [0.045, 0.045, 0.048],
    ink: [0.92, 0.92, 0.90],
    roughness: 0.26,
    metalness: 0.82,
    opacity: 1.0,
    veinStrength: 0.0,
    rimScale: 1.45,
    swatchCss: 'linear-gradient(135deg, #101012 0%, #2b2c30 68%, #ff7a01 100%)'
  },
  'aare-rhine': {
    id: 'aare-rhine',
    archetype: 'rhine',
    label: 'AARE v4 · RHINE LAB CAD',
    shortLabel: 'V4 LAB',
    note: '9-layer clean frosted agar shell, translucent bezel, RL 001 cartridge & heatsink',
    face: [0.89, 0.885, 0.865],
    edge: [0.94, 0.945, 0.955],
    railMetal: [0.80, 0.82, 0.84],
    spineWell: [0.86, 0.86, 0.84],
    tab: [0.98, 0.44, 0.02],
    printEtch: [0.58, 0.59, 0.61],
    carrier: [0.85, 0.845, 0.825],
    dark: [0.16, 0.165, 0.17],
    paper: [0.95, 0.945, 0.93],
    ink: [0.12, 0.125, 0.13],
    roughness: 0.22,
    metalness: 0.14,
    opacity: 0.88,
    veinStrength: 0.0,
    rimScale: 1.25,
    swatchCss: 'linear-gradient(135deg, #eff2f4 0%, #d4d1c9 68%, #ff7a01 100%)'
  },
  'aare-v3-archive': {
    id: 'aare-v3-archive',
    archetype: 'archive',
    label: 'AARE v3 · ARCHIVE SIGNAL',
    shortLabel: 'V3 WHITE',
    note: '9-layer satin-ABS case with glowing amber index lamp, bezel markers & side inlays',
    face: [0.93, 0.928, 0.918],
    edge: [0.90, 0.896, 0.884],
    railMetal: [0.85, 0.852, 0.855],
    spineWell: [0.82, 0.816, 0.802],
    tab: [0.98, 0.42, 0.02],
    printEtch: [0.64, 0.635, 0.62],
    carrier: [0.87, 0.865, 0.85],
    dark: [0.14, 0.14, 0.135],
    paper: [0.94, 0.935, 0.91],
    ink: [0.05, 0.05, 0.048],
    roughness: 0.34,
    metalness: 0.18,
    opacity: 1.0,
    veinStrength: 0.0,
    rimScale: 0.95,
    swatchCss: 'linear-gradient(135deg, #f5f4ef 0%, #dcdad2 65%, #ff6900 100%)'
  },
  'aare-v3-blackout': {
    id: 'aare-v3-blackout',
    archetype: 'blackout',
    label: 'AARE v3 · BLACKOUT SIGNAL',
    shortLabel: 'V3 DARK',
    note: '9-layer anodised aluminium case with amber index lamp, corner markers & side inlays',
    face: [0.065, 0.065, 0.072],
    edge: [0.048, 0.048, 0.052],
    railMetal: [0.24, 0.24, 0.255],
    spineWell: [0.032, 0.032, 0.036],
    tab: [0.98, 0.44, 0.02],
    printEtch: [0.24, 0.24, 0.25],
    carrier: [0.045, 0.045, 0.048],
    dark: [0.09, 0.09, 0.095],
    paper: [0.045, 0.045, 0.048],
    ink: [0.92, 0.92, 0.90],
    roughness: 0.26,
    metalness: 0.82,
    opacity: 1.0,
    veinStrength: 0.0,
    rimScale: 1.45,
    swatchCss: 'linear-gradient(135deg, #101012 0%, #2b2c30 62%, #ff6900 100%)'
  },
  'aare-v3-rhine': {
    id: 'aare-v3-rhine',
    archetype: 'rhine',
    label: 'AARE v3 · RHINE LAB SIGNAL',
    shortLabel: 'V3 LAB',
    note: '9-layer frosted agar case with amber status lamp, titanium bezel tabs & RL 001 card',
    face: [0.89, 0.885, 0.865],
    edge: [0.94, 0.945, 0.955],
    railMetal: [0.80, 0.82, 0.84],
    spineWell: [0.86, 0.86, 0.84],
    tab: [0.98, 0.44, 0.02],
    printEtch: [0.58, 0.59, 0.61],
    carrier: [0.85, 0.845, 0.825],
    dark: [0.16, 0.165, 0.17],
    paper: [0.95, 0.945, 0.93],
    ink: [0.12, 0.125, 0.13],
    roughness: 0.22,
    metalness: 0.14,
    opacity: 0.88,
    veinStrength: 0.0,
    rimScale: 1.25,
    swatchCss: 'linear-gradient(135deg, #eff2f4 0%, #d4d1c9 62%, #ff6900 100%)'
  }
}

export const CASE_SKIN_LIST: CaseSkinMeta[] = [
  CASE_SKINS.archive,
  CASE_SKINS.blackout,
  CASE_SKINS.rhine,
  CASE_SKINS.frost,
  CASE_SKINS.marble,
  CASE_SKINS['aare-archive'],
  CASE_SKINS['aare-blackout'],
  CASE_SKINS['aare-rhine'],
  CASE_SKINS['aare-v3-archive'],
  CASE_SKINS['aare-v3-blackout'],
  CASE_SKINS['aare-v3-rhine']
]

export const ROOM_SURFACES: Record<RoomSurfaceId, RoomSurfaceMeta> = {
  white: {
    id: 'white',
    label: 'WHITE GALLERY',
    shortLabel: 'WHITE',
    note: 'Archival daylight paper studio (#eeede7)',
    recommendedTheme: 'light',
    fogRgbLight: [0.933, 0.929, 0.906],
    fogRgbDark: [0.043, 0.043, 0.043],
    floorGlowRgb: [1.0, 0.98, 0.94],
    floorGlowStrength: 0.25,
    fogDensity: 0.034,
    swatchBg: '#eeede7',
    swatchFg: '#252821'
  },
  cream: {
    id: 'cream',
    label: 'CREAM · AMBER',
    shortLabel: 'CREAM',
    note: 'Warm polymer deck with amber floor reflection',
    recommendedTheme: 'dark',
    fogRgbLight: [0.91, 0.875, 0.82],
    fogRgbDark: [0.085, 0.042, 0.015],
    floorGlowRgb: [1.0, 0.58, 0.18],
    floorGlowStrength: 1.25,
    fogDensity: 0.042,
    swatchBg: '#3a291a',
    swatchFg: '#f5dec2'
  },
  blackout: {
    id: 'blackout',
    label: 'BLACKOUT · VOID',
    shortLabel: 'BLACKOUT',
    note: 'Obsidian archive chamber with dramatic rim silhouette',
    recommendedTheme: 'dark',
    fogRgbLight: [0.18, 0.18, 0.175],
    fogRgbDark: [0.043, 0.043, 0.043],
    floorGlowRgb: [0.96, 0.62, 0.28],
    floorGlowStrength: 0.65,
    fogDensity: 0.04,
    swatchBg: '#0b0b0b',
    swatchFg: '#f2f0ea'
  },
  'rhine-lab': {
    id: 'rhine-lab',
    label: 'RHINE LAB · CLEANROOM',
    shortLabel: 'RHINE LAB',
    note: 'Sterile clinical cyan-grey optical bench',
    recommendedTheme: 'light',
    fogRgbLight: [0.895, 0.918, 0.935],
    fogRgbDark: [0.075, 0.095, 0.115],
    floorGlowRgb: [0.76, 0.90, 0.98],
    floorGlowStrength: 0.48,
    fogDensity: 0.036,
    swatchBg: '#e4ebf0',
    swatchFg: '#17232c'
  }
}

export const ROOM_SURFACE_LIST: RoomSurfaceMeta[] = [
  ROOM_SURFACES.white,
  ROOM_SURFACES.cream,
  ROOM_SURFACES.blackout,
  ROOM_SURFACES['rhine-lab']
]

export const ROOM_LIGHTS: Record<RoomLightId, RoomLightMeta> = {
  'top-light': {
    id: 'top-light',
    label: 'L2 · TOP LIGHT',
    note: 'Focused overhead 6500K museum rail softbox',
    rig: {
      kind: 'area',
      azimuth: -18,
      elevation: 78,
      distance: 14,
      size: 12,
      power: 1.28,
      colorMode: 'kelvin',
      kelvin: 6500,
      colorHex: '#fff9f5',
      rimEnabled: true,
      rimAzimuth: 145,
      rimElevation: 48,
      rimKelvin: 6500,
      rimPower: 0.48,
      floorGlow: 0.25,
      ambient: 0.38
    }
  },
  'warm-key': {
    id: 'warm-key',
    label: 'L1 · WARM KEY',
    note: '3200K dramatic side spot sculpted for dark anodised shells',
    rig: {
      kind: 'spot',
      azimuth: -42,
      elevation: 36,
      distance: 28,
      size: 20,
      power: 1.55,
      colorMode: 'kelvin',
      kelvin: 3200,
      colorHex: '#ffc185',
      rimEnabled: true,
      rimAzimuth: 150,
      rimElevation: 32,
      rimKelvin: 4400,
      rimPower: 0.55,
      floorGlow: 0.6,
      ambient: 0.16
    }
  },
  backlight: {
    id: 'backlight',
    label: 'L3 · BACKLIGHT',
    note: '5600K rear grazing strip separating chamfered silhouettes',
    rig: {
      kind: 'spot',
      azimuth: 162,
      elevation: 28,
      distance: 24,
      size: 14,
      power: 1.75,
      colorMode: 'kelvin',
      kelvin: 5600,
      colorHex: '#ffe8d6',
      rimEnabled: true,
      rimAzimuth: -58,
      rimElevation: 26,
      rimKelvin: 4000,
      rimPower: 0.68,
      floorGlow: 0.35,
      ambient: 0.2
    }
  },
  'two-tone': {
    id: 'two-tone',
    label: 'L5 · TWO-TONE',
    note: '3000K amber key balanced against 8200K cold arctic rim',
    rig: {
      kind: 'area',
      azimuth: -45,
      elevation: 36,
      distance: 26,
      size: 14,
      power: 1.38,
      colorMode: 'kelvin',
      kelvin: 3000,
      colorHex: '#ffb976',
      rimEnabled: true,
      rimAzimuth: 155,
      rimElevation: 32,
      rimKelvin: 8200,
      rimPower: 1.45,
      floorGlow: 0.45,
      ambient: 0.2
    }
  },
  softbox: {
    id: 'softbox',
    label: 'L6 · SOFTBOX',
    note: 'Wide 5000K neutral catalog softbox',
    rig: {
      kind: 'area',
      azimuth: -16,
      elevation: 54,
      distance: 22,
      size: 28,
      power: 1.15,
      colorMode: 'kelvin',
      kelvin: 5000,
      colorHex: '#ffe5cf',
      rimEnabled: true,
      rimAzimuth: 122,
      rimElevation: 42,
      rimKelvin: 5600,
      rimPower: 0.38,
      floorGlow: 0.25,
      ambient: 0.44
    }
  },
  'floor-glow': {
    id: 'floor-glow',
    label: 'PV · FLOOR GLOW',
    note: 'Low-angle warm optical scatter rising from beneath the active row',
    rig: {
      kind: 'point',
      azimuth: -30,
      elevation: 18,
      distance: 16,
      size: 24,
      power: 1.05,
      colorMode: 'kelvin',
      kelvin: 3100,
      colorHex: '#ffbd7e',
      rimEnabled: true,
      rimAzimuth: 52,
      rimElevation: 56,
      rimKelvin: 5000,
      rimPower: 0.45,
      floorGlow: 1.55,
      ambient: 0.22
    }
  },
  custom: {
    id: 'custom',
    label: 'CUSTOM RIG',
    note: 'User-defined type, angle, distance, spread & Kelvin / RGB color',
    rig: {
      kind: 'area',
      azimuth: -35,
      elevation: 48,
      distance: 20,
      size: 16,
      power: 1.35,
      colorMode: 'kelvin',
      kelvin: 5200,
      colorHex: '#ffdfb8',
      rimEnabled: true,
      rimAzimuth: 148,
      rimElevation: 38,
      rimKelvin: 6500,
      rimPower: 0.72,
      floorGlow: 0.4,
      ambient: 0.28
    }
  }
}

export const ROOM_LIGHT_LIST: RoomLightMeta[] = [
  ROOM_LIGHTS['top-light'],
  ROOM_LIGHTS['warm-key'],
  ROOM_LIGHTS.backlight,
  ROOM_LIGHTS['two-tone'],
  ROOM_LIGHTS.softbox,
  ROOM_LIGHTS['floor-glow']
]

const BASE_CAMERA: CameraRenderParams = {
  yaw: -0.96,
  pitch: 0.145,
  distance: 43.0,
  fov: 12.2,
  targetY: 3.35,
  targetShiftX: 1.35
}

const BASE_ARRAY_FLOOR: ArrayFloorParams = {
  slotPitchZ: 0.6,
  shelfPitchX: 4.55,
  swellHeight: 1.25,
  selectLift: 1.55,
  waveStagger: 2.4,
  floorGlow: 0.78,
  floorRadius: 17.5,
  floorColorHex: '#ffad5c'
}

const BASE_OPTICS: OpticsPostParams = {
  enableDof: true,
  dofAperture: 0.88,
  dofFocalRange: 4.0,
  dofFocusOffset: 0.0,
  enableBloom: true,
  bloomStrength: 0.10,
  bloomThreshold: 1.18,
  bloomRadius: 0.36,
  vignette: 0.28,
  fogDensity: 0.026,
  fogColorHex: '#211913'
}

const BASE_MATERIAL: MaterialSssParams = {
  shadowSoftness: 0.85,
  contactAo: 0.76,
  sssStrength: 0.58,
  sssColorHex: '#ffaa58',
  polymerTintMix: 0.86,
  polymerTintHex: '#e5d6c5',
  polymerRoughness: 0.48,
  coverFrost: true,
  coverFrostAmount: 0.42,
  coverTransmit: 0.78
}

export const STUDIO_PRESETS: Record<Exclude<StudioPresetId, 'custom'>, StudioPresetMeta> = {
  'warm-studio': {
    id: 'warm-studio',
    label: 'WARM STUDIO · L3',
    shortLabel: 'STUDIO',
    note: 'Warm matte beige polymer, deep contact AO, warm subsurface scatter & creamy telephoto bokeh',
    swatchCss: 'linear-gradient(135deg, #211913 0%, #8c7053 56%, #e4caa8 100%)',
    caseSkin: 'archive',
    roomSurface: 'cream',
    theme: 'dark',
    roomLight: 'backlight',
    lightIntensity: 1.0,
    customLight: {
      kind: 'area',
      azimuth: -42,
      elevation: 44,
      distance: 22,
      size: 18,
      power: 1.32,
      colorMode: 'kelvin',
      kelvin: 4250,
      colorHex: '#ffd7ad',
      rimEnabled: true,
      rimAzimuth: 138,
      rimElevation: 34,
      rimKelvin: 3100,
      rimPower: 0.84,
      floorGlow: 0.72,
      ambient: 0.24
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: { ...BASE_ARRAY_FLOOR },
    optics: { ...BASE_OPTICS },
    material: { ...BASE_MATERIAL }
  },
  'cream-polymer': {
    id: 'cream-polymer',
    label: 'CREAM · POLYMER SSS',
    shortLabel: 'CREAM',
    note: 'Amber floor radiosity pool surging through translucent warm cream cases with creamy bokeh',
    swatchCss: 'linear-gradient(135deg, #240f03 0%, #a96324 58%, #f5cfa3 100%)',
    caseSkin: 'frost',
    roomSurface: 'cream',
    theme: 'dark',
    roomLight: 'floor-glow',
    lightIntensity: 1.02,
    customLight: {
      ...ROOM_LIGHTS['floor-glow'].rig,
      kelvin: 3350,
      power: 1.16,
      colorHex: '#ffb870',
      floorGlow: 1.26
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: {
      ...BASE_ARRAY_FLOOR,
      floorGlow: 1.18,
      floorRadius: 19.0,
      floorColorHex: '#ff8a24'
    },
    optics: {
      ...BASE_OPTICS,
      dofAperture: 1.02,
      bloomStrength: 0.16,
      bloomThreshold: 0.98,
      fogColorHex: '#240f03'
    },
    material: {
      ...BASE_MATERIAL,
      sssStrength: 1.12,
      sssColorHex: '#ff7e1a',
      polymerTintMix: 0.66,
      polymerTintHex: '#f0bf82',
      polymerRoughness: 0.44
    }
  },
  'rhine-lab': {
    id: 'rhine-lab',
    label: 'RHINE LAB · CLEANROOM',
    shortLabel: 'RHINE',
    note: 'Warm grey frosted resin, soft ivory highlights and a white index plate',
    swatchCss: 'linear-gradient(135deg, #ddd8d2 0%, #8e857a 68%, #ff7a01 100%)',
    caseSkin: 'rhine',
    roomSurface: 'rhine-lab',
    theme: 'light',
    roomLight: 'softbox',
    lightIntensity: 0.82,
    customLight: {
      ...ROOM_LIGHTS.softbox.rig,
      azimuth: -52,
      elevation: 21,
      distance: 32,
      size: 12,
      power: 1.16,
      kelvin: 5350,
      ambient: 0.44,
      rimEnabled: true,
      rimAzimuth: 72,
      rimElevation: 14,
      rimKelvin: 4700,
      rimPower: 0.62,
      colorHex: '#f6f4f0'
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: {
      ...BASE_ARRAY_FLOOR,
      floorGlow: 0.92,
      floorRadius: 18.0,
      floorColorHex: '#e3d4c3'
    },
    optics: {
      ...BASE_OPTICS,
      dofAperture: 0.98,
      dofFocalRange: 3.25,
      bloomStrength: 0.06,
      bloomThreshold: 1.22,
      vignette: 0.16,
      fogDensity: 0.026,
      fogColorHex: '#e0dcd7'
    },
    material: {
      ...BASE_MATERIAL,
      shadowSoftness: 1.0,
      contactAo: 0.79,
      sssStrength: 0.32,
      sssColorHex: '#ffdfbc',
      polymerTintMix: 0.78,
      polymerTintHex: '#dac9b9',
      polymerRoughness: 0.43,
      coverFrost: true,
      coverFrostAmount: 0.34,
      coverTransmit: 0.76
    }
  },
  'white-gallery': {
    id: 'white-gallery',
    label: 'ARCHIVE · WHITE (L2)',
    shortLabel: 'WHITE',
    note: 'Crisp museum rail lighting over silk-matte ivory shells with clean architectural contact AO',
    swatchCss: 'linear-gradient(135deg, #181614 0%, #9b958b 62%, #f1ede4 100%)',
    caseSkin: 'archive',
    roomSurface: 'white',
    theme: 'dark',
    roomLight: 'top-light',
    lightIntensity: 1.0,
    customLight: {
      ...ROOM_LIGHTS['top-light'].rig,
      elevation: 72,
      power: 1.22,
      kelvin: 6400,
      ambient: 0.22,
      colorHex: '#fff5e6'
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: { ...BASE_ARRAY_FLOOR, floorGlow: 0.52, floorColorHex: '#f0e8d8' },
    optics: {
      ...BASE_OPTICS,
      dofAperture: 0.48,
      dofFocalRange: 5.2,
      bloomStrength: 0.055,
      bloomThreshold: 1.05,
      fogColorHex: '#787d80'
    },
    material: {
      ...BASE_MATERIAL,
      contactAo: 0.72,
      sssStrength: 0.24,
      polymerTintMix: 0.24,
      polymerTintHex: '#e8e2d5',
      polymerRoughness: 0.52
    }
  },
  'blackout-rim': {
    id: 'blackout-rim',
    label: 'BLACKOUT · RIM (L5)',
    shortLabel: 'BLACKOUT',
    note: 'Charcoal anodised metal with champagne rim lighting against warm black',
    swatchCss: 'linear-gradient(135deg, #111010 0%, #2a2826 68%, #d8c8b0 100%)',
    caseSkin: 'blackout',
    roomSurface: 'blackout',
    theme: 'dark',
    roomLight: 'two-tone',
    lightIntensity: 1.0,
    customLight: {
      ...ROOM_LIGHTS['two-tone'].rig,
      azimuth: -28,
      elevation: 39,
      kelvin: 5050,
      power: 0.82,
      rimAzimuth: 147,
      rimKelvin: 4250,
      rimPower: 0.68,
      floorGlow: 0,
      ambient: 0.14,
      colorHex: '#f5efe8'
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: {
      ...BASE_ARRAY_FLOOR,
      floorGlow: 0,
      floorColorHex: '#c8b8a0'
    },
    optics: {
      ...BASE_OPTICS,
      dofAperture: 0.94,
      dofFocalRange: 3.3,
      bloomStrength: 0.03,
      bloomThreshold: 1.52,
      bloomRadius: 0.2,
      fogColorHex: '#111010'
    },
    material: {
      ...BASE_MATERIAL,
      contactAo: 0.68,
      sssStrength: 0,
      polymerTintMix: 0.0,
      polymerRoughness: 0.44
    }
  },
  'obsidian-warm': {
    id: 'obsidian-warm',
    label: 'BLACKOUT · WARM L1',
    shortLabel: 'BLK L1',
    note: 'Dramatic 2900K side spot sculpting dark bronze-anodized edges with warm amber floor graze',
    swatchCss: 'linear-gradient(135deg, #1a140f 0%, #443121 68%, #ff9638 100%)',
    caseSkin: 'blackout',
    roomSurface: 'blackout',
    theme: 'dark',
    roomLight: 'warm-key',
    lightIntensity: 1.0,
    customLight: {
      ...ROOM_LIGHTS['warm-key'].rig,
      azimuth: -62,
      elevation: 32,
      power: 1.24,
      rimKelvin: 2650,
      rimPower: 1.02,
      floorGlow: 0.42,
      ambient: 0.18,
      kelvin: 2900,
      colorHex: '#ffb876'
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: {
      ...BASE_ARRAY_FLOOR,
      floorGlow: 0.44,
      floorColorHex: '#e88a35'
    },
    optics: {
      ...BASE_OPTICS,
      dofAperture: 0.96,
      bloomStrength: 0.04,
      bloomThreshold: 1.48,
      bloomRadius: 0.22,
      fogColorHex: '#372219'
    },
    material: {
      ...BASE_MATERIAL,
      sssStrength: 0.16,
      sssColorHex: '#ff9638',
      polymerTintMix: 0.14,
      polymerTintHex: '#5a432f',
      polymerRoughness: 0.46
    }
  },
  'clear-glass': {
    id: 'clear-glass',
    label: 'CLEAR GLASS · CAUSTIC',
    shortLabel: 'GLASS',
    note: 'Glossy translucent optical shells catching deep golden caustic scatter & lush bokeh halation',
    swatchCss: 'linear-gradient(135deg, #1b0d05 0%, #6d4726 56%, #ff9e42 100%)',
    caseSkin: 'frost',
    roomSurface: 'cream',
    theme: 'dark',
    roomLight: 'floor-glow',
    lightIntensity: 1.06,
    customLight: {
      ...ROOM_LIGHTS['floor-glow'].rig,
      kind: 'area',
      elevation: 36,
      azimuth: -72,
      kelvin: 5200,
      power: 1.1,
      rimPower: 1.22,
      rimKelvin: 3450,
      floorGlow: 1.2,
      colorHex: '#ffba72'
    },
    camera: { ...BASE_CAMERA },
    arrayFloor: {
      ...BASE_ARRAY_FLOOR,
      floorGlow: 1.32,
      floorRadius: 21.0,
      floorColorHex: '#ff902a'
    },
    optics: {
      ...BASE_OPTICS,
      dofAperture: 0.92,
      bloomStrength: 0.12,
      bloomThreshold: 1.12,
      bloomRadius: 0.44,
      fogColorHex: '#382817'
    },
    material: {
      ...BASE_MATERIAL,
      sssStrength: 0.46,
      sssColorHex: '#ff9e42',
      polymerTintMix: 0.86,
      polymerTintHex: '#967348',
      polymerRoughness: 0.16
    }
  }
}

export const STUDIO_PRESET_LIST: StudioPresetMeta[] = [
  STUDIO_PRESETS['warm-studio'],
  STUDIO_PRESETS['cream-polymer'],
  STUDIO_PRESETS['rhine-lab'],
  STUDIO_PRESETS['white-gallery'],
  STUDIO_PRESETS['blackout-rim'],
  STUDIO_PRESETS['obsidian-warm'],
  STUDIO_PRESETS['clear-glass']
]

export const TOOLBAR_STUDIO_PRESETS: StudioPresetMeta[] = [
  STUDIO_PRESETS['warm-studio'],
  STUDIO_PRESETS['cream-polymer'],
  STUDIO_PRESETS['rhine-lab'],
  STUDIO_PRESETS['white-gallery'],
  STUDIO_PRESETS['blackout-rim'],
  STUDIO_PRESETS['clear-glass']
]

export function applyStudioPreset(
  base: VisualStyleConfig,
  id: Exclude<StudioPresetId, 'custom'>
): VisualStyleConfig {
  const preset = STUDIO_PRESETS[id] ?? STUDIO_PRESETS['warm-studio']
  return {
    ...base,
    version: 1,
    studioPreset: preset.id,
    caseSkin: preset.caseSkin,
    roomSurface: preset.roomSurface,
    theme: preset.theme,
    roomLight: preset.roomLight,
    lightIntensity: preset.lightIntensity,
    customLight: { ...preset.customLight },
    camera: { ...base.camera },
    arrayFloor: { ...preset.arrayFloor },
    optics: { ...preset.optics },
    material: { ...preset.material },
    caseFrost: preset.material.coverFrost
  }
}
