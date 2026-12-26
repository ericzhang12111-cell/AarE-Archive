import { test } from 'node:test'
import assert from 'node:assert/strict'

import { AARE_BRAND_IDENTITY, RHINE_MOBIUS_ICON_SVG } from './brandIcon.ts'
import { loadStyleControlTier, saveStyleControlTier } from './controlTier.ts'
import {
  createDefaultStyleConfig,
  loadStyleConfig,
  resolveEffectiveCaseSkin,
  sanitizeStyleConfig,
  saveStyleConfig
} from './store.ts'
import {
  CASE_SKIN_LIST,
  ROOM_LIGHT_LIST,
  ROOM_SURFACE_LIST,
  RENDER_QUALITY_LIST,
  STUDIO_PRESETS,
  STUDIO_PRESET_LIST,
  TOOLBAR_STUDIO_PRESETS,
  applyStudioPreset,
  hexToRgb,
  kelvinToRgb
} from './types.ts'
import {
  deleteCustomStylePreset,
  loadCustomStylePresets,
  parseStyleImportJson,
  renameCustomStylePreset,
  saveCustomStylePresets,
  serializeLightingEnvJson,
  serializeStudioWorkspaceJson,
  slugifyPresetFilename,
  upsertCustomStylePreset
} from './workspacePresets.ts'

test('style catalog defines 11 case skins (5 original + 6 AarE 9-layer), 7 real-time studio presets, 4 room surfaces, and 6 lighting presets', () => {
  assert.equal(CASE_SKIN_LIST.length, 11)
  assert.deepEqual(
    CASE_SKIN_LIST.map((s) => s.id),
    [
      'archive',
      'blackout',
      'rhine',
      'frost',
      'marble',
      'aare-archive',
      'aare-blackout',
      'aare-rhine',
      'aare-v3-archive',
      'aare-v3-blackout',
      'aare-v3-rhine'
    ]
  )
  assert.equal(sanitizeStyleConfig({ caseSkin: 'aare-rhine' }).caseSkin, 'aare-rhine')
  assert.equal(sanitizeStyleConfig({ caseSkin: 'aare-v3-blackout' }).caseSkin, 'aare-v3-blackout')
  assert.equal(resolveEffectiveCaseSkin('lab', 'aare-v3-rhine'), 'aare-v3-rhine')
  assert.equal(resolveEffectiveCaseSkin('rhine', 'aare-v3-rhine'), 'aare-v3-archive')
  assert.equal(STUDIO_PRESET_LIST.length, 7)
  assert.deepEqual(
    STUDIO_PRESET_LIST.map((p) => p.id),
    [
      'warm-studio',
      'cream-polymer',
      'rhine-lab',
      'white-gallery',
      'blackout-rim',
      'obsidian-warm',
      'clear-glass'
    ]
  )
  assert.equal(TOOLBAR_STUDIO_PRESETS.length, 6)
  const def = createDefaultStyleConfig()
  assert.equal(def.studioPreset, 'warm-studio')
  assert.equal(def.optics.enableDof, true)
  assert.equal(def.optics.enableBloom, true)
  assert.equal(def.material.polymerTintMix, 0.86)
  assert.equal(def.renderQuality, 'ultra')
  assert.equal(def.showPerfHud, true)
  assert.equal(RENDER_QUALITY_LIST.length, 3)

  const applied = applyStudioPreset(def, 'rhine-lab')
  assert.equal(applied.studioPreset, 'rhine-lab')
  assert.equal(applied.caseSkin, 'rhine')
  assert.equal(applied.theme, 'light')
  const customCam = { ...def.camera, yaw: -0.42, pitch: 0.38, distance: 31.5, fov: 19.0 }
  const appliedWithCam = applyStudioPreset({ ...def, camera: customCam }, 'blackout-rim')
  assert.deepEqual(appliedWithCam.camera, customCam)
  assert.equal(ROOM_SURFACE_LIST.length, 4)
  assert.equal(ROOM_LIGHT_LIST.length, 6)
})

test('kelvinToRgb and hexToRgb convert color temperature and hex strings accurately', () => {
  const warm = kelvinToRgb(2700)
  const daylight = kelvinToRgb(6500)
  const cool = kelvinToRgb(9500)
  assert.ok(warm[0] > warm[2], '2700K should be warmer (red > blue)')
  assert.ok(Math.abs(daylight[0] - daylight[2]) < 0.08, '6500K should be near neutral')
  assert.ok(cool[2] > cool[0], '9500K should be cool (blue > red)')
  assert.deepEqual(hexToRgb('#ff7a01'), [1, 122 / 255, 1 / 255])
})

test('sanitizeStyleConfig validates enums, migrates legacy lab skin, and clamps custom light rig', () => {
  const def = createDefaultStyleConfig()
  assert.deepEqual(sanitizeStyleConfig(null), def)
  assert.deepEqual(sanitizeStyleConfig('bad'), def)

  const migrated = sanitizeStyleConfig({
    cyclesPreset: 'blackout-l5',
    enableDof: false,
    enableBloom: false
  })
  assert.equal(migrated.studioPreset, 'blackout-rim')
  assert.equal(migrated.optics.enableDof, false)
  assert.equal(migrated.optics.enableBloom, false)

  const sanitized = sanitizeStyleConfig({
    studioPreset: 'custom',
    caseSkin: 'lab',
    roomSurface: 'unknown-room',
    roomLight: 'custom',
    lightIntensity: 99,
    customLight: {
      kind: 'spot',
      azimuth: 999,
      elevation: 1,
      distance: 200,
      power: 99,
      colorMode: 'custom',
      kelvin: 100,
      colorHex: '#FF7A01'
    },
    camera: { yaw: 9, pitch: 9, distance: 1, fov: 99, targetY: 9, targetShiftX: -9 },
    arrayFloor: { slotPitchZ: 9, shelfPitchX: 1, swellHeight: 9, selectLift: 0, floorGlow: 9, floorRadius: 99, floorColorHex: 'bad' },
    optics: { enableDof: false, dofAperture: 9, dofFocalRange: 99, enableBloom: false, bloomStrength: 9, fogDensity: 9, fogColorHex: '#123456' },
    material: { contactAo: 9, sssStrength: 9, sssColorHex: '#AABBCC', polymerTintMix: 9, polymerRoughness: 0, coverFrost: false, coverFrostAmount: 9, coverTransmit: -1 },
    theme: 'dark',
    caseFrost: false,
    hoverMode: 'outline',
    topTitles: false,
    renderQuality: 'high',
    showPerfHud: false
  })

  assert.equal(sanitized.studioPreset, 'custom')
  assert.equal(sanitized.caseSkin, 'rhine')
  assert.equal(sanitized.roomSurface, 'cream')
  assert.equal(sanitized.roomLight, 'custom')
  assert.equal(sanitized.lightIntensity, 1.5)
  assert.equal(sanitized.customLight.kind, 'spot')
  assert.equal(sanitized.customLight.azimuth, 180)
  assert.equal(sanitized.customLight.elevation, 5)
  assert.equal(sanitized.customLight.distance, 65)
  assert.equal(sanitized.customLight.power, 2.5)
  assert.equal(sanitized.customLight.colorMode, 'custom')
  assert.equal(sanitized.customLight.kelvin, 2200)
  assert.equal(sanitized.customLight.colorHex, '#ff7a01')
  assert.equal(sanitized.camera.yaw, 1.45)
  assert.equal(sanitized.camera.distance, 14)
  assert.equal(sanitized.camera.fov, 36)
  assert.equal(sanitized.arrayFloor.slotPitchZ, 1.15)
  assert.equal(sanitized.arrayFloor.shelfPitchX, 3.9)
  assert.equal(sanitized.arrayFloor.floorColorHex, '#ffad5c')
  assert.equal(sanitized.optics.enableDof, false)
  assert.equal(sanitized.optics.dofAperture, 2.2)
  assert.equal(sanitized.optics.enableBloom, false)
  assert.equal(sanitized.optics.fogColorHex, '#123456')
  assert.equal(sanitized.material.contactAo, 1.4)
  assert.equal(sanitized.material.sssColorHex, '#aabbcc')
  assert.equal(sanitized.material.polymerRoughness, 0.08)
  assert.equal(sanitized.material.coverFrost, false)
  assert.equal(sanitized.material.coverTransmit, 0)
  assert.equal(sanitized.theme, 'dark')
  assert.equal(sanitized.caseFrost, false)
  assert.equal(sanitized.hoverMode, 'outline')
  assert.equal(sanitized.topTitles, false)
  assert.equal(sanitized.renderQuality, 'high')
  assert.equal(sanitized.showPerfHud, false)

  const invalidQuality = sanitizeStyleConfig({ renderQuality: 'potato' })
  assert.equal(invalidQuality.renderQuality, 'ultra')
})

test('style store round-trips via injected storage and resolves per-case shell overrides', () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }

  saveStyleConfig(
    {
      ...createDefaultStyleConfig(),
      caseSkin: 'blackout',
      roomSurface: 'cream',
      roomLight: 'backlight',
      lightIntensity: 1.25
    },
    storage
  )

  const loaded = loadStyleConfig(storage)
  assert.equal(loaded.caseSkin, 'blackout')
  assert.equal(loaded.roomSurface, 'cream')
  assert.equal(loaded.roomLight, 'backlight')
  assert.equal(loaded.lightIntensity, 1.25)

  assert.equal(resolveEffectiveCaseSkin(undefined, 'blackout'), 'blackout')
  assert.equal(resolveEffectiveCaseSkin('lab', 'marble'), 'rhine')
  assert.equal(resolveEffectiveCaseSkin('rhine', 'rhine'), 'archive')
  assert.equal(resolveEffectiveCaseSkin('rhine', 'frost'), 'frost')
})

test('RHINE_MOBIUS_ICON_SVG renders sharp-cornered vector artwork with accent mark', () => {
  assert.match(RHINE_MOBIUS_ICON_SVG, /^<svg[^>]+viewBox="0 0 128 128"/)
  assert.match(RHINE_MOBIUS_ICON_SVG, /#ff7a01/)
  assert.equal(/rx="20"/.test(RHINE_MOBIUS_ICON_SVG), false)
})

test('AARE_BRAND_IDENTITY defines AarE masthead wordmark and tributary terminal tagline', () => {
  assert.equal(AARE_BRAND_IDENTITY.wordmark, 'AARE')
  assert.equal(AARE_BRAND_IDENTITY.title, 'AARE ARCHIVE')
  assert.equal(AARE_BRAND_IDENTITY.subLead, 'TRIBUTARY')
  assert.equal(AARE_BRAND_IDENTITY.subStrong, 'TERMINAL')
})

test('style control tier defaults to basic, rejects unknown values, and round-trips advanced', () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }

  assert.equal(loadStyleControlTier(storage), 'basic')
  assert.equal(saveStyleControlTier('advanced', storage), 'advanced')
  assert.equal(loadStyleControlTier(storage), 'advanced')

  mem.set('rhine.stage1.styleControlTier.v1', 'expert-mode')
  assert.equal(loadStyleControlTier(storage), 'basic')
})

test('custom workspaces support save, rename, delete, and storage round-trip', () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }

  const base = createDefaultStyleConfig()
  const modified = {
    ...base,
    caseSkin: 'blackout' as const,
    theme: 'dark' as const,
    customLight: { ...base.customLight, kelvin: 3100, power: 1.85 }
  }

  const created = upsertCustomStylePreset([], 'Warm Darkroom Rig', modified)
  assert.equal(created.presets.length, 1)
  assert.equal(created.saved.name, 'Warm Darkroom Rig')

  saveCustomStylePresets(created.presets, storage)
  const loaded = loadCustomStylePresets(storage)
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].config.caseSkin, 'blackout')
  assert.equal(loaded[0].config.customLight.kelvin, 3100)

  const renamed = renameCustomStylePreset(loaded, created.saved.id, 'Night Showcase')
  assert.equal(renamed[0].name, 'Night Showcase')

  const afterDelete = deleteCustomStylePreset(renamed, created.saved.id)
  assert.equal(afterDelete.length, 0)
})

test('style JSON serialization and import parse both studio workspaces and standalone lighting rigs', () => {
  const base = createDefaultStyleConfig()
  const customCfg = {
    ...base,
    caseSkin: 'marble' as const,
    camera: { ...base.camera, yaw: -0.35, distance: 26 },
    roomSurface: 'blackout' as const,
    roomLight: 'custom' as const,
    theme: 'dark' as const,
    customLight: { ...base.customLight, azimuth: -120, kelvin: 2900, power: 2.1 }
  }

  const studioJson = serializeStudioWorkspaceJson('Marble Nocturne', customCfg)
  const parsedStudio = parseStyleImportJson(studioJson, base)
  assert.equal(parsedStudio.kind, 'studio-workspace')
  assert.equal(parsedStudio.name, 'Marble Nocturne')
  assert.equal(parsedStudio.config.caseSkin, 'marble')
  assert.equal(parsedStudio.config.camera.yaw, -0.35)
  assert.equal(parsedStudio.config.customLight.kelvin, 2900)

  // Standalone lighting-env import updates lights/surface/fog/theme but preserves target CAD skin & camera
  const lightJson = serializeLightingEnvJson('Nocturne Key', customCfg)
  const targetHostCfg = {
    ...base,
    caseSkin: 'rhine' as const,
    camera: { ...base.camera, yaw: -0.96, distance: 43 }
  }
  const parsedLight = parseStyleImportJson(lightJson, targetHostCfg)
  assert.equal(parsedLight.kind, 'lighting-env')
  assert.equal(parsedLight.config.studioPreset, 'custom')
  assert.equal(parsedLight.config.roomSurface, 'blackout')
  assert.equal(parsedLight.config.customLight.azimuth, -120)
  assert.equal(parsedLight.config.caseSkin, 'rhine')
  assert.equal(parsedLight.config.camera.distance, 43)

  assert.equal(slugifyPresetFilename('Nocturne / Key #1', 'lighting'), 'nocturne-key-1-lighting.json')
  assert.throws(() => parseStyleImportJson('{not-json', base))
  assert.throws(() => parseStyleImportJson('{"hello":"world"}', base))
  assert.throws(() => parseStyleImportJson('{not-json', base, 'en'), /Invalid JSON/)
  assert.throws(() => parseStyleImportJson('{"kind":"studio-workspace","config":[]}', base, 'zh'), /工作区配置/)
  assert.throws(() => parseStyleImportJson('{"kind":"lighting-env","lighting":[]}', base, 'en'), /lighting object/)
  assert.deepEqual(parseStyleImportJson(studioJson, base, 'en'), parseStyleImportJson(studioJson, base, 'zh'))
})

test('RIM and WARM presets restrain bloom glare and sanitizeStyleConfig migrates legacy stored bloom values', () => {
  for (const id of ['blackout-rim', 'obsidian-warm'] as const) {
    const p = STUDIO_PRESETS[id]
    assert.ok(p.optics.bloomStrength <= 0.06, `${id} bloomStrength should be <= 0.06`)
    assert.ok(p.optics.bloomThreshold >= 1.45, `${id} bloomThreshold should be >= 1.45`)
    assert.ok(p.optics.bloomRadius <= 0.25, `${id} bloomRadius should be <= 0.25`)
  }

  const migratedRim = sanitizeStyleConfig({
    studioPreset: 'blackout-rim',
    optics: { bloomStrength: 0.14, bloomThreshold: 1.08, bloomRadius: 0.55 }
  })
  assert.equal(migratedRim.optics.bloomStrength, STUDIO_PRESETS['blackout-rim'].optics.bloomStrength)
  assert.equal(migratedRim.optics.bloomThreshold, STUDIO_PRESETS['blackout-rim'].optics.bloomThreshold)

  const migratedWarm = sanitizeStyleConfig({
    studioPreset: 'obsidian-warm',
    optics: { bloomStrength: 0.16, bloomThreshold: 1.06, bloomRadius: 0.55 }
  })
  assert.equal(migratedWarm.optics.bloomStrength, STUDIO_PRESETS['obsidian-warm'].optics.bloomStrength)
  assert.equal(migratedWarm.optics.bloomThreshold, STUDIO_PRESETS['obsidian-warm'].optics.bloomThreshold)

  // User-customized rigs stay untouched
  const keptCustom = sanitizeStyleConfig({
    studioPreset: 'custom',
    optics: { bloomStrength: 0.42, bloomThreshold: 0.85, bloomRadius: 0.6 }
  })
  assert.equal(keptCustom.optics.bloomStrength, 0.42)
  assert.equal(keptCustom.optics.bloomThreshold, 0.85)
})

test('rhine-lab and blackout-rim match calibrated presets and migrate stale cached storage', () => {
  const baseline = STUDIO_PRESETS['rhine-lab']
  assert.equal(baseline.label, 'RHINE LAB · CLEANROOM')
  assert.equal(baseline.optics.fogColorHex, '#e0dcd7')
  assert.equal(baseline.lightIntensity, 0.82)
  assert.equal(baseline.caseSkin, 'rhine')
  assert.equal(STUDIO_PRESETS['blackout-rim'].optics.fogColorHex, '#111010')

  for (const staleHex of ['#ece8e5', '#d8d3cc', '#cbd1d2']) {
    const migrated = sanitizeStyleConfig({
      studioPreset: 'rhine-lab',
      optics: { fogColorHex: staleHex, enableDof: false, bloomStrength: 0.16 },
      arrayFloor: { slotPitchZ: 0.76 },
      material: { contactAo: 0.0 }
    })
    assert.equal(migrated.optics.fogColorHex, baseline.optics.fogColorHex)
    assert.equal(migrated.optics.enableDof, baseline.optics.enableDof)
    assert.equal(migrated.optics.bloomStrength, baseline.optics.bloomStrength)
    assert.equal(migrated.arrayFloor.slotPitchZ, baseline.arrayFloor.slotPitchZ)
    assert.equal(migrated.material.contactAo, baseline.material.contactAo)
    assert.equal(migrated.lightIntensity, baseline.lightIntensity)
  }

  const migratedRim = sanitizeStyleConfig({
    studioPreset: 'blackout-rim',
    optics: { fogColorHex: '#202733' }
  })
  assert.equal(migratedRim.optics.fogColorHex, STUDIO_PRESETS['blackout-rim'].optics.fogColorHex)

  const customKept = sanitizeStyleConfig({
    studioPreset: 'custom',
    optics: { fogColorHex: '#ece8e5' }
  })
  assert.equal(customKept.optics.fogColorHex, '#ece8e5')
})
