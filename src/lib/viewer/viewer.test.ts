import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  LUT_PRESETS,
  PRESETS,
  PRESET_LIST,
  applyAspectCrop,
  clampCrop,
  computeRecipeToneParams,
  createDefaultRecipe,
  flipRecipe,
  orientedToSource,
  isLutPreset,
  isRecipeModified,
  recipeToCanvasToneFilter,
  recipeToCssFilter,
  recipeToCssTransform,
  resizeCropSliderWithAspect,
  resizeCropWithAspect,
  rotateRecipe
} from './editRecipe.ts'
import {
  LUT_STRIP_HEIGHT,
  LUT_STRIP_WIDTH,
  applyLut3DToPixels,
  applyVignetteToPixels,
  createIdentityLut3D,
  sampleLut3DTrilinear
} from './lut3d.ts'
import { formatShutter, parseExifFromBytes } from './exif.ts'
import { applyToneToPixels, gradeTone } from './grading.ts'
import { fitPreviewTexture } from './lutWebGL.ts'
import { PhotoCacheIndex } from './photoPool.ts'
import {
  FILM_STRIDE,
  computeFilmstripScrollTarget,
  computeFilmstripWindow,
  computeWheelScrollDelta,
  shouldFilmstripScrollInstant,
  shouldReadExif
} from './filmstripWindow.ts'
import {
  EDIT_RECIPES_STORAGE_KEY,
  loadEditRecipes,
  sanitizeEditRecipe,
  upsertEditRecipe
} from './recipeStore.ts'
import {
  DEFAULT_SLIDESHOW_CONFIG,
  collectPhotoIndices,
  computeNextSlideIndex,
  computePrevSlideIndex,
  computeSlideProgress,
  loadSlideshowConfig,
  sanitizeSlideshowConfig,
  saveSlideshowConfig
} from './slideshow.ts'
import {
  applyDeterministicGrain,
  batchPhotoSettings,
  canvasToBlob,
  buildExportFilename,
  computeCroppedPhotoSize,
  computePlateLayout,
  createDefaultExportOptions,
  extractPaletteFromPixels,
  formatPlateTelemetry,
  resolveEffectivePlateTone
} from './exportEngine.ts'
import {
  applyCustomPlatePreset,
  createCustomPlatePreset,
  loadCustomPlatePresets,
  saveCustomPlatePresets
} from './exportPresets.ts'
import {
  CURVE_PRESETS,
  applyCurveLutsToPixels,
  areCurvesModified,
  buildCompositeCurveLuts,
  buildCurveLut256,
  computeHistogramFromPixels,
  createDefaultCurves
} from './toneCurve.ts'
import {
  classifyCasePart,
  computeUnboxPhotoPlacement,
  evaluateUnboxFrame
} from './unboxChoreography.ts'
import { canEnterEditMode, resolveCaseStyle } from './viewerPolicy.ts'
import type { PhotoViewItem } from './types.ts'

test('editRecipe creates clean neutral defaults and detects non-destructive edits', () => {
  const base = createDefaultRecipe()
  assert.equal(isRecipeModified(base), false)
  assert.equal(recipeToCssFilter(base), 'none')
  assert.equal(recipeToCssTransform(base), 'none')

  const rot = rotateRecipe(base, -90)
  assert.equal(rot.rotation, 270)
  assert.equal(isRecipeModified(rot), true)
  assert.equal(recipeToCssTransform(rot), 'rotate(270deg)')

  const flipped = { ...rotateRecipe(rot, 90), flipH: true, preset: 'swiss-mono' as const }
  assert.equal(flipped.rotation, 0)
  assert.equal(recipeToCssTransform(flipped), 'scale(-1, 1)')
  assert.match(recipeToCssFilter(flipped), /grayscale\(1\.000\)/)
})

test('positive highlights lift highlights and negative values recover them', () => {
  const sample = (highlights: number) => {
    const { brightness, contrast } = computeRecipeToneParams({ ...createDefaultRecipe(), highlights })
    return (0.78 * brightness - 0.5) * contrast + 0.5
  }
  assert.ok(sample(-60) < sample(0) && sample(0) < sample(60))
})

test('clampCrop and applyAspectCrop preserve normalized [0..1] boundaries', () => {
  const clamped = clampCrop({ x: 0.85, y: -0.2, w: 0.5, h: 0.02 })
  assert.deepEqual(clamped, { x: 0.5, y: 0, w: 0.5, h: 0.1 })

  // Landscape photo cropped to 1:1 square
  const squareInLandscape = applyAspectCrop(1, 2)
  assert.deepEqual(squareInLandscape, { x: 0.25, y: 0, w: 0.5, h: 1 })

  // Portrait photo cropped to 16:9 widescreen
  const wideInPortrait = applyAspectCrop(16 / 9, 0.75)
  assert.equal(wideInPortrait.x, 0)
  assert.equal(wideInPortrait.w, 1)
  assert.ok(Math.abs(wideInPortrait.h - 0.75 / (16 / 9)) < 1e-3)
  assert.deepEqual(applyAspectCrop(null, 1.5), { x: 0, y: 0, w: 1, h: 1 })
})

function buildSyntheticJpegExifFixture(): Uint8Array {
  // Build little-endian TIFF block inside JPEG APP1 Exif\0\0
  const buf = new ArrayBuffer(512)
  const u8 = new Uint8Array(buf)
  const view = new DataView(buf)

  // JPEG SOI + APP1 marker
  u8[0] = 0xff
  u8[1] = 0xd8
  u8[2] = 0xff
  u8[3] = 0xe1

  const tiff = 12
  // "Exif\0\0" at offset 6..12
  const sig = 'Exif'
  for (let i = 0; i < 4; i++) u8[6 + i] = sig.charCodeAt(i)
  u8[10] = 0
  u8[11] = 0

  // TIFF header ("II", 42, first IFD at rel 8)
  u8[tiff] = 0x49
  u8[tiff + 1] = 0x49
  view.setUint16(tiff + 2, 42, true)
  view.setUint32(tiff + 4, 8, true)

  // IFD0 at tiff+8: 3 entries (Make, Model, ExifIFD ptr)
  const ifd0 = tiff + 8
  view.setUint16(ifd0, 3, true)
  let dataCursor = 8 + 2 + 3 * 12 + 4

  const writeAscii = (text: string): [number, number] => {
    const rel = dataCursor
    for (let i = 0; i < text.length; i++) u8[tiff + rel + i] = text.charCodeAt(i)
    u8[tiff + rel + text.length] = 0
    dataCursor += text.length + 1
    return [rel, text.length + 1]
  }

  const [makeRel, makeLen] = writeAscii('LEICA')
  const [modelRel, modelLen] = writeAscii('M11 MONO')

  // Align ExifIFD on even offset
  if (dataCursor % 2 === 1) dataCursor++
  const exifRel = dataCursor

  // Entry 0: Make (0x010F, ASCII)
  view.setUint16(ifd0 + 2, 0x010f, true)
  view.setUint16(ifd0 + 4, 2, true)
  view.setUint32(ifd0 + 6, makeLen, true)
  view.setUint32(ifd0 + 10, makeRel, true)

  // Entry 1: Model (0x0110, ASCII)
  view.setUint16(ifd0 + 14, 0x0110, true)
  view.setUint16(ifd0 + 16, 2, true)
  view.setUint32(ifd0 + 18, modelLen, true)
  view.setUint32(ifd0 + 22, modelRel, true)

  // Entry 2: ExifIFDPointer (0x8769, LONG inline)
  view.setUint16(ifd0 + 26, 0x8769, true)
  view.setUint16(ifd0 + 28, 4, true)
  view.setUint32(ifd0 + 30, 1, true)
  view.setUint32(ifd0 + 34, exifRel, true)

  // Next IFD offset = 0
  view.setUint32(ifd0 + 38, 0, true)

  // ExifIFD at tiff+exifRel: 4 entries (ExposureTime, FNumber, ISO, FocalLength)
  const exifPos = tiff + exifRel
  view.setUint16(exifPos, 4, true)
  let exData = exifRel + 2 + 4 * 12 + 4

  // ExposureTime 1000/49000 (~1/49s float rational test case)
  view.setUint16(exifPos + 2, 0x829a, true)
  view.setUint16(exifPos + 4, 5, true)
  view.setUint32(exifPos + 6, 1, true)
  view.setUint32(exifPos + 10, exData, true)
  view.setUint32(tiff + exData, 1000, true)
  view.setUint32(tiff + exData + 4, 49000, true)
  exData += 8

  // FNumber 28/10 -> f/2.8
  view.setUint16(exifPos + 14, 0x829d, true)
  view.setUint16(exifPos + 16, 5, true)
  view.setUint32(exifPos + 18, 1, true)
  view.setUint32(exifPos + 22, exData, true)
  view.setUint32(tiff + exData, 28, true)
  view.setUint32(tiff + exData + 4, 10, true)
  exData += 8

  // ISOSpeedRatings 400 (SHORT inline)
  view.setUint16(exifPos + 26, 0x8827, true)
  view.setUint16(exifPos + 28, 3, true)
  view.setUint32(exifPos + 30, 1, true)
  view.setUint16(exifPos + 34, 400, true)

  // FocalLength 35/1 -> 35 mm
  view.setUint16(exifPos + 38, 0x920a, true)
  view.setUint16(exifPos + 40, 5, true)
  view.setUint32(exifPos + 42, 1, true)
  view.setUint32(exifPos + 46, exData, true)
  view.setUint32(tiff + exData, 35, true)
  view.setUint32(tiff + exData + 4, 1, true)
  exData += 8

  const totalLen = tiff + exData
  view.setUint16(4, totalLen - 4, false) // APP1 segment length (big-endian)
  return u8.slice(0, totalLen)
}

test('exif parser extracts camera settings, handles 1/49s tolerance, and rejects truncated garbage', () => {
  assert.equal(formatShutter(1000, 49000), '1/49s')
  assert.equal(formatShutter(5, 2), '2.5s')
  assert.equal(formatShutter(0, 1), '')

  const fixture = buildSyntheticJpegExifFixture()
  const parsed = parseExifFromBytes(fixture)
  assert.ok(parsed)
  assert.equal(parsed.make, 'LEICA')
  assert.equal(parsed.model, 'M11 MONO')
  assert.equal(parsed.shutter, '1/49s')
  assert.equal(parsed.aperture, 'f/2.8')
  assert.equal(parsed.iso, 'ISO 400')
  assert.equal(parsed.focalLength, '35 mm')

  assert.equal(parseExifFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10])), null)
  assert.equal(parseExifFromBytes(new Uint8Array([1, 2, 3, 4])), null)
})

test('PhotoCacheIndex enforces LRU pixel budget and evicts stale URLs on batch switch', () => {
  const cache = new PhotoCacheIndex(10_000_000)
  cache.record('a', 4_000_000)
  cache.record('b', 4_000_000)
  assert.equal(cache.usedPixels(), 8_000_000)

  // Touch 'a' so 'b' is least recently used
  assert.equal(cache.touch('a'), true)
  const evicted = cache.record('c', 4_000_000)
  assert.deepEqual(evicted, ['b'])
  assert.equal(cache.has('a'), true)
  assert.equal(cache.has('b'), false)
  assert.equal(cache.has('c'), true)
  assert.equal(cache.usedPixels(), 8_000_000)

  // Batch switch only retains URLs present in the new batch
  const stale = cache.evictOutside(new Set(['c', 'd']))
  assert.deepEqual(stale, ['a'])
  assert.equal(cache.has('a'), false)
  assert.equal(cache.has('c'), true)
  assert.equal(cache.usedPixels(), 4_000_000)
})

test('viewerPolicy resolves caseStyle precedence and strictly gates edit capability', () => {
  const labPhoto: PhotoViewItem = {
    itemId: 'p1',
    title: 'Photo 1',
    kind: 'photo',
    url: 'rhine-media://1',
    online: true,
    caseStyle: 'lab'
  }
  const plainPhoto: PhotoViewItem = { ...labPhoto, itemId: 'p2', caseStyle: undefined }
  const offlinePhoto: PhotoViewItem = { ...labPhoto, itemId: 'p3', online: false }
  const videoItem: PhotoViewItem = { ...labPhoto, itemId: 'v1', kind: 'video' }

  assert.equal(resolveCaseStyle(labPhoto, 'rhine', null), 'lab')
  assert.equal(resolveCaseStyle(plainPhoto, 'rhine', null), 'rhine')
  assert.equal(resolveCaseStyle(plainPhoto, undefined, null), 'plain')
  assert.equal(resolveCaseStyle(labPhoto, 'rhine', 'plain'), 'plain')

  assert.equal(canEnterEditMode(false, labPhoto), false)
  assert.equal(canEnterEditMode(true, offlinePhoto), false)
  assert.equal(canEnterEditMode(true, videoItem), false)
  assert.equal(canEnterEditMode(true, null), false)
  assert.equal(canEnterEditMode(true, labPhoto), true)
})

test('computeFilmstripWindow virtualizes large 500-item filmstrips and centers fallback', () => {
  assert.deepEqual(computeFilmstripWindow(0, 0, 900, 0), { start: 0, end: 0, totalWidth: 0 })

  const unmeasured = computeFilmstripWindow(500, 0, 0, 250, 10)
  assert.equal(unmeasured.start, 240)
  assert.equal(unmeasured.end, 261)
  assert.equal(unmeasured.totalWidth, 500 * FILM_STRIDE - 8)

  const middle = computeFilmstripWindow(500, 200 * FILM_STRIDE, 720, 205, 8)
  assert.equal(middle.start, 192)
  assert.equal(middle.end, 219)
  assert.ok(middle.end - middle.start <= 30)

  const tail = computeFilmstripWindow(500, 495 * FILM_STRIDE, 720, 499, 8)
  assert.equal(tail.end, 500)
})

test('filmstrip scroll helpers snap immediately on remount, toggle, far jump, and manual drift', () => {
  const totalW = 200 * FILM_STRIDE - 8
  const target180 = computeFilmstripScrollTarget(180, totalW, 1280)
  assert.ok(target180 > 10000)
  assert.equal(computeFilmstripScrollTarget(0, totalW, 1280), 0)
  assert.equal(computeFilmstripScrollTarget(10, 0, 1280), 0)

  // Exiting Edit mode / remounting filmstrip at photo #180 -> must be instant
  assert.equal(
    shouldFilmstripScrollInstant({
      isRemount: true,
      prevIndex: 180,
      nextIndex: 180,
      currentScrollLeft: 0,
      targetScrollLeft: target180,
      viewportWidth: 1280
    }),
    true
  )
  // Toggling filmstrip off/on at photo #42 -> must be instant
  const target42 = computeFilmstripScrollTarget(42, totalW, 1280)
  assert.equal(
    shouldFilmstripScrollInstant({
      isRemount: true,
      prevIndex: 42,
      nextIndex: 42,
      currentScrollLeft: target42,
      targetScrollLeft: target42,
      viewportWidth: 1280
    }),
    true
  )
  // Stepping 42 -> 43 while mounted near target -> smooth
  assert.equal(
    shouldFilmstripScrollInstant({
      isRemount: false,
      prevIndex: 42,
      nextIndex: 43,
      currentScrollLeft: target42,
      targetScrollLeft: computeFilmstripScrollTarget(43, totalW, 1280),
      viewportWidth: 1280
    }),
    false
  )
  // Jumping 42 -> 2 -> instant
  assert.equal(
    shouldFilmstripScrollInstant({
      isRemount: false,
      prevIndex: 42,
      nextIndex: 2,
      currentScrollLeft: target42,
      targetScrollLeft: computeFilmstripScrollTarget(2, totalW, 1280),
      viewportWidth: 1280
    }),
    true
  )
  // Manual far-scroll snap-back (currentScrollLeft 0, target 2400) -> instant
  assert.equal(
    shouldFilmstripScrollInstant({
      isRemount: false,
      prevIndex: 42,
      nextIndex: 43,
      currentScrollLeft: 0,
      targetScrollLeft: 2400,
      viewportWidth: 1280
    }),
    true
  )
})

test('shouldReadExif skips when INFO drawer is closed or asset is PNG/WebP', () => {
  const pngItem: PhotoViewItem = {
    itemId: 'png1',
    title: 'shot.png',
    kind: 'photo',
    url: 'http://rhine-media.localhost/lib-1',
    mime: 'image/png',
    online: true
  }
  const jpgItem: PhotoViewItem = {
    itemId: 'jpg1',
    title: 'cam.jpg',
    kind: 'photo',
    url: 'http://rhine-media.localhost/lib-2',
    mime: 'image/jpeg',
    online: true
  }
  const urlOnlyPng: PhotoViewItem = {
    itemId: 'png2',
    title: 'shot2.png',
    kind: 'photo',
    url: 'https://example.com/screen.png',
    online: true
  }

  assert.equal(shouldReadExif(jpgItem, false), false)
  assert.equal(shouldReadExif(pngItem, true), false)
  assert.equal(shouldReadExif(urlOnlyPng, true), false)
  assert.equal(shouldReadExif(jpgItem, true), true)
  assert.equal(shouldReadExif(null, true), false)
})

test('computeWheelScrollDelta converts vertical mouse wheel and horizontal trackpad deltas cleanly', () => {
  assert.equal(computeWheelScrollDelta(0, 100, 0, 800), 135)
  assert.equal(computeWheelScrollDelta(0, -3, 1, 800), -3 * 32 * 1.35)
  assert.equal(computeWheelScrollDelta(-40, 10, 0, 800), -40 * 1.35)
  assert.equal(computeWheelScrollDelta(0, 1, 2, 600), 600 * 1.35)
})

test('recipeStore sanitizes, persists, and prunes unmodified non-destructive edit recipes', () => {
  const mem = new Map<string, string>()
  const mockStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => { mem.clear() },
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    get length() { return mem.size }
  } as Storage

  const sanitized = sanitizeEditRecipe({
    rotation: 90,
    flipH: true,
    exposure: 250,
    warmth: -999,
    preset: 'warm-film',
    crop: { x: 0.8, y: 0.1, w: 0.5, h: 0.5 }
  })
  assert.ok(sanitized)
  assert.equal(sanitized.exposure, 100)
  assert.equal(sanitized.warmth, -100)
  assert.equal(sanitized.preset, 'warm-film')
  assert.deepEqual(sanitized.crop, { x: 0.5, y: 0.1, w: 0.5, h: 0.5 })
  assert.equal(sanitizeEditRecipe('bad'), null)

  let map = upsertEditRecipe({}, 'item-1', sanitized, mockStorage)
  assert.ok(mem.has(EDIT_RECIPES_STORAGE_KEY))
  assert.equal(Object.keys(map).length, 1)

  const reloaded = loadEditRecipes(mockStorage)
  assert.equal(reloaded['item-1']?.rotation, 90)
  assert.equal(reloaded['item-1']?.preset, 'warm-film')

  // Resetting to default automatically prunes the recipe and cleans storage
  map = upsertEditRecipe(map, 'item-1', createDefaultRecipe(), mockStorage)
  assert.equal(Object.keys(map).length, 0)
  assert.equal(mem.has(EDIT_RECIPES_STORAGE_KEY), false)
})

test('classifyCasePart keeps chassis & labels intact while separating latches, cover, and rails', () => {
  assert.equal(classifyCasePart('Carrier'), 'chassis')
  assert.equal(classifyCasePart('Cover tray'), 'chassis')
  assert.equal(classifyCasePart('Mat_Recess'), 'chassis')
  assert.equal(classifyCasePart('Label'), 'chassis')
  assert.equal(classifyCasePart('Spine well'), 'chassis')
  assert.equal(classifyCasePart('Ring shell 00'), 'chassis')
  assert.equal(classifyCasePart('Cylinder.002'), 'chassis')
  assert.equal(classifyCasePart('Index_Tab'), 'latch')
  assert.equal(classifyCasePart('Mat_Screw_Titanium'), 'latch')
  assert.equal(classifyCasePart('Mat_Screw_Recess'), 'latch')
  assert.equal(classifyCasePart('Mat_Pale etch'), 'front_cover')
  assert.equal(classifyCasePart('Mat_Dark titanium'), 'front_cover')
  assert.equal(classifyCasePart('Mat_Inner_Frost'), 'front_cover')
  assert.equal(classifyCasePart('Rail H'), 'rail_bottom')
  assert.equal(classifyCasePart('Rail H.001'), 'rail_top')
  assert.equal(classifyCasePart('Rail V'), 'rail_left')
  assert.equal(classifyCasePart('R rim L'), 'rail_left')
  assert.equal(classifyCasePart('Rail V.001'), 'rail_right')
})

test('evaluateUnboxFrame enforces disjoint 5-beat zero-clipping unboxing with pixel-locked handover', () => {
  const f0 = evaluateUnboxFrame(0)
  assert.equal(f0.stage2dOpacity, 0)
  assert.equal(f0.overlayOpacity, 1)
  assert.equal(f0.photoExtract, 0)
  assert.equal(f0.photoTiltY, 0)
  assert.equal(f0.cameraDollyZ, 0)
  assert.equal(f0.backingOpacity, 0)
  assert.equal(f0.shellOpacity, 1)

  // Beat 1 (0.00 -> 0.14): intact arrival — locks, slide-aside, top-slot sleeve & photo all stay seated
  const fArrive = evaluateUnboxFrame(0.14)
  assert.equal(fArrive.lockUnseatSpin, 0)
  assert.equal(fArrive.frontSlideAside, 0)
  assert.equal(fArrive.sleeveSlideY, 0)
  assert.equal(fArrive.photoExtract, 0)
  assert.equal(fArrive.photoTiltY, 0)
  assert.equal(fArrive.shellOpacity, 1)

  // Beat 2 (0.14 -> 0.46): full mechanical opening while 100% solid and photo strictly poised
  const fMid = evaluateUnboxFrame(0.38)
  assert.ok(fMid.lockUnseatSpin > 0.8)
  assert.ok(fMid.frontSlideAside > 0.4 && fMid.frontSlideAside < 1)
  assert.ok(fMid.sleeveSlideY > 0.5 && fMid.sleeveSlideY < 1)
  assert.ok(fMid.caseRotY < -0.35)
  assert.ok(fMid.caseRotX > 0.1)
  assert.ok(fMid.cameraDollyZ < -0.35)
  assert.ok(fMid.backingOpacity > 0.9)
  assert.ok(fMid.guideOpacity > 0.5)
  assert.equal(fMid.shellOpacity, 1, 'shell must remain 100% solid during physical opening (zero ghosting)')
  assert.equal(fMid.photoExtract, 0)
  assert.equal(fMid.photoTiltY, 0)

  // Beat 3 (0.46 -> 0.64): case fades COMPLETELY out FIRST while photo stays strictly poised (photoExtract === 0)
  const fFadeMid = evaluateUnboxFrame(0.55)
  assert.ok(fFadeMid.shellOpacity > 0 && fFadeMid.shellOpacity < 1)
  assert.ok(fFadeMid.shellRetreatZ < 0)
  assert.equal(fFadeMid.photoExtract, 0, 'photo must not rotate/move while case is still fading out')
  assert.equal(fFadeMid.photoPopZ, 0)

  const fFadeDone = evaluateUnboxFrame(0.64)
  assert.equal(fFadeDone.shellOpacity, 0, 'case must be 100% hidden before photo starts moving')
  assert.equal(fFadeDone.photoExtract, 0, 'photo extract starts strictly at t = 0.64')
  assert.equal(fFadeDone.contactShadowOpacity, 0)
  assert.equal(fFadeDone.guideOpacity, 0)

  // Beat 4 (0.64 -> 0.90): ONLY AFTER shellOpacity === 0, photo rotates flat & glides cleanly to targetRect
  const fExtract = evaluateUnboxFrame(0.77)
  assert.equal(fExtract.shellOpacity, 0)
  assert.ok(fExtract.photoExtract > 0 && fExtract.photoExtract < 1)
  assert.ok(fExtract.photoPopZ > 0)
  assert.equal(fExtract.photoTiltY, 0)

  // Dense 101-sample non-clipping invariant: shellOpacity and photoExtract are NEVER both > 0
  for (let i = 0; i <= 100; i++) {
    const t = i / 100
    const fs = evaluateUnboxFrame(t)
    assert.ok(
      fs.shellOpacity === 0 || fs.photoExtract === 0,
      `clipping violation at t=${t.toFixed(2)}: shellOpacity=${fs.shellOpacity}, photoExtract=${fs.photoExtract}`
    )
  }

  // Beat 5 (0.90 -> 1.00): exact pixel-locked borderless handover (cameraDollyZ, photoPopZ, backingOpacity === 0)
  for (const tHandover of [0.9, 0.95, 1]) {
    const fh = evaluateUnboxFrame(tHandover)
    assert.equal(fh.shellOpacity, 0, `expected shellOpacity=0 at t=${tHandover}`)
    assert.equal(fh.photoExtract, 1, `expected photoExtract=1 at t=${tHandover}`)
    assert.equal(fh.photoPopZ, 0, `expected photoPopZ=0 at t=${tHandover}`)
    assert.equal(fh.cameraDollyZ, 0, `expected cameraDollyZ=0 at t=${tHandover}`)
    assert.equal(fh.backingOpacity, 0, `expected backingOpacity=0 at t=${tHandover}`)
  }
  const fEnd = evaluateUnboxFrame(1)
  assert.equal(fEnd.stage2dOpacity, 1)
  assert.equal(fEnd.overlayOpacity, 0)
  assert.equal(fEnd.photoExtract, 1)
  assert.equal(fEnd.photoPopZ, 0)
  assert.equal(fEnd.shellOpacity, 0)
  assert.equal(fEnd.contactShadowOpacity, 0)
})

test('computeUnboxPhotoPlacement locks exact photoAspect across all extract frames even with mismatched 4:3 target', () => {
  const aspects = [16 / 9, 21 / 9, 1, 9 / 16]
  const samples = [0, 0.25, 0.5, 0.75, 1]
  const padW = 2.6132
  const padH = 2.6132
  // Stale/mismatched 4:3 target box
  const staleTargetW = 6.4
  const staleTargetH = 4.8

  for (const aspect of aspects) {
    for (const extract of samples) {
      const p = computeUnboxPhotoPlacement({
        photoAspect: aspect,
        padW,
        padH,
        targetW: staleTargetW,
        targetH: staleTargetH,
        photoExtract: extract
      })
      assert.ok(
        Math.abs(p.curW / p.curH - aspect) < 1e-9,
        `expected curW/curH=${aspect}, got ${p.curW / p.curH} at extract=${extract}`
      )
      assert.ok(p.startW <= padW + 1e-9 && p.startH <= padH + 1e-9)
      assert.ok(p.endW <= staleTargetW + 1e-9 && p.endH <= staleTargetH + 1e-9)
    }

    // When target rect matches photoAspect, end placement fills target rect seamlessly
    const matchedH = 4.2
    const matchedW = matchedH * aspect
    const landed = computeUnboxPhotoPlacement({
      photoAspect: aspect,
      padW,
      padH,
      targetW: matchedW,
      targetH: matchedH,
      photoExtract: 1
    })
    assert.ok(Math.abs(landed.curW - matchedW) < 1e-9)
    assert.ok(Math.abs(landed.curH - matchedH) < 1e-9)
  }
})

test('editRecipe grain defaults to 0, flags modifications, and clamps during sanitize', () => {
  const base = createDefaultRecipe()
  assert.equal(base.grain, 0)
  assert.equal(isRecipeModified(base), false)

  const grainy = { ...base, grain: 35 }
  assert.equal(isRecipeModified(grainy), true)

  const clamped = sanitizeEditRecipe({ grain: 180 })
  assert.ok(clamped)
  assert.equal(clamped.grain, 100)

  const negative = sanitizeEditRecipe({ grain: -12 })
  assert.ok(negative)
  assert.equal(negative.grain, 0)
})

test('exportEngine computes cropped resolution caps without upscaling and validates all 4 plate layouts', () => {
  const base = createDefaultRecipe()
  const rot90Crop = {
    ...base,
    rotation: 90 as const,
    crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }
  }
  const dims = computeCroppedPhotoSize(4000, 3000, rot90Crop, 'original')
  assert.equal(dims.rotW, 3000)
  assert.equal(dims.rotH, 4000)
  assert.equal(dims.cropW, 1500)
  assert.equal(dims.cropH, 2000)
  assert.equal(dims.outW, 1500)
  assert.equal(dims.outH, 2000)

  const capped2k = computeCroppedPhotoSize(6000, 4000, base, '2k')
  assert.equal(capped2k.outW, 2048)
  assert.equal(capped2k.outH, 1365)

  const clean = computePlateLayout(1600, 900, { mode: 'clean', template: 'aare-bottom', borderScale: 1.5 })
  assert.equal(clean.canvasW, 1600)
  assert.equal(clean.canvasH, 900)
  assert.equal(clean.photoX, 0)

  const bottom = computePlateLayout(1600, 900, { mode: 'plate', template: 'aare-bottom', borderScale: 1 })
  assert.ok(bottom.canvasW > 1600)
  assert.ok(bottom.padBottom > bottom.padTop * 2)

  const sidecar = computePlateLayout(1600, 900, { mode: 'plate', template: 'lab-sidecar', borderScale: 1 })
  assert.ok(sidecar.padRight > sidecar.padLeft * 4)

  const wideMat = computePlateLayout(1600, 900, { mode: 'plate', template: 'swiss-margin', borderScale: 1.25 })
  const baseMat = computePlateLayout(1600, 900, { mode: 'plate', template: 'swiss-margin', borderScale: 0.8 })
  assert.ok(wideMat.padLeft > baseMat.padLeft)

  const contact = computePlateLayout(1600, 900, { mode: 'plate', template: 'contact-card', borderScale: 1 })
  assert.ok(contact.padTop > bottom.padTop)
})

test('exportEngine extracts sorted distinct palette, skips transparent pixels, and formats telemetry', () => {
  // 4 opaque colors (crimson, forest, midnight, cream) + 2 transparent noise pixels
  const pixels = new Uint8ClampedArray([
    255, 255, 255, 0, // transparent - ignored
    18, 22, 32, 255,
    18, 22, 32, 255,
    240, 232, 214, 255,
    240, 232, 214, 255,
    214, 72, 28, 255,
    40, 128, 92, 255
  ])
  const palette = extractPaletteFromPixels(pixels, 4)
  assert.equal(palette.length, 4)
  // Sorted dark -> light, all uppercase hex
  assert.equal(palette[0], '#121620')
  assert.equal(palette[palette.length - 1], '#F0E8D6')

  const photo: PhotoViewItem = {
    itemId: 'p1',
    archiveNo: 'ARC-0042',
    title: 'KYOTO_STUDY:01.JPG',
    kind: 'photo',
    url: 'rhine-media://1',
    mime: 'image/jpeg',
    online: true
  }
  const opts = createDefaultExportOptions(photo, 'light')
  assert.equal(opts.tone, 'paper')
  assert.equal(opts.customTitle, 'KYOTO_STUDY:01')

  const withExif = formatPlateTelemetry(
    photo,
    {
      make: 'LEICA',
      model: 'Q3',
      focalLength: '28 mm',
      aperture: 'f/2',
      shutter: '1/250s',
      iso: 'ISO 100',
      capturedAt: '2026:11:04 17:42:10'
    },
    { ...createDefaultRecipe(), preset: 'warm-film', grain: 18 },
    3840,
    2560,
    opts
  )
  assert.equal(withExif.archiveNo, 'ARC-0042')
  assert.equal(withExif.dateStamp, '2026.11.04')
  assert.match(withExif.secondaryLine, /28 mm · f\/2 · 1\/250s · ISO 100/)
  assert.match(withExif.recipeTag, /WARM FILM · GRAIN 18/)
  const bilingual = { ...createDefaultRecipe(), preset: 'ef-wuling' as const, grain: 18 }
  assert.equal(formatPlateTelemetry(photo, null, bilingual, 800, 600, opts, 'zh').recipeTag, '武陵印象 · 颗粒 18')
  assert.equal(formatPlateTelemetry(photo, null, bilingual, 800, 600, opts, 'en').recipeTag, 'WULING IMPRESSION · GRAIN 18')

  const noted = formatPlateTelemetry(photo, { iso: 'ISO 200' }, createDefaultRecipe(), 800, 600, {
    ...opts, customNote: '  Highland  '
  })
  assert.equal(noted.note, 'Highland')
  assert.equal(noted.optics, 'ISO 200')
  const hidden = formatPlateTelemetry(photo, { iso: 'ISO 200', capturedAt: '2026:01:01' }, createDefaultRecipe(), 800, 600, {
    ...opts, customNote: 'Highland', showExif: false
  })
  assert.equal(hidden.optics, '')
  assert.equal(hidden.note, 'Highland')
  assert.equal(hidden.dateStamp, 'AARE ARCHIVE')
  const pngFallback = formatPlateTelemetry(photo, null, createDefaultRecipe(), 3840, 2160, opts)
  assert.equal(pngFallback.dateStamp, 'AARE ARCHIVE')
  assert.equal(pngFallback.recipeTag, 'DIRECT PRINT')

  assert.equal(buildExportFilename(photo, createDefaultRecipe(), { mode: 'plate', format: 'png' }), 'KYOTO_STUDY_01_plate.png')
  assert.equal(
    buildExportFilename(photo, { ...createDefaultRecipe(), grain: 10 }, { mode: 'clean', format: 'jpeg' }),
    'KYOTO_STUDY_01_edit.jpg'
  )

  const buf1 = new Uint8ClampedArray([120, 120, 120, 200, 120, 120, 120, 255])
  const buf2 = new Uint8ClampedArray(buf1)
  applyDeterministicGrain(buf1, 2, 1, 0)
  assert.deepEqual(buf1, buf2)
  applyDeterministicGrain(buf1, 2, 1, 50)
  assert.equal(buf1[3], 200)
  assert.equal(buf1[7], 255)
  applyDeterministicGrain(buf2, 2, 1, 50)
  assert.deepEqual(buf1, buf2)
})

test('crop rotation and visual flips keep the same sensor region through all orientations', () => {
  const orig = { x: 0.1, y: 0.15, w: 0.4, h: 0.3 }
  let recipe = { ...createDefaultRecipe(), crop: orig }
  for (let i = 0; i < 4; i++) {
    for (const candidate of [recipe, flipRecipe(recipe, 'horizontal'), flipRecipe(recipe, 'vertical')]) {
      const { cropX, cropY, cropW, cropH } = computeCroppedPhotoSize(800, 600, candidate, 'original')
      const corners = [[cropX, cropY], [cropX + cropW, cropY + cropH]].map(([x, y]) =>
        orientedToSource(x, y, 800, 600, candidate))
      assert.deepEqual(corners.map(p => p.x).sort((a, b) => a - b), [80, 400])
      assert.deepEqual(corners.map(p => p.y).sort((a, b) => a - b), [90, 270])
    }
    recipe = rotateRecipe(recipe, 90)
  }
  assert.deepEqual(recipe.crop, orig)
})

test('edge handles move a single edge or preserve the opposite anchor with locked aspect', () => {
  const orig = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }
  for (const edge of ['n', 's', 'e', 'w'] as const) {
    const horizontal = edge === 'e' || edge === 'w'
    const free = resizeCropWithAspect(orig, edge, 0.1, 0.1, null, 1.5)
    assert.equal(horizontal ? free.h : free.w, 0.5)
    assert.equal(horizontal ? free.y : free.x, 0.25)
    const fixed = resizeCropWithAspect(orig, edge, 0.1, 0.1, 1.5, 1.5)
    assert.equal(fixed.w, fixed.h)
    assert.equal(horizontal ? fixed.y + fixed.h / 2 : fixed.x + fixed.w / 2, 0.5)
    const anchor = edge === 'n' ? fixed.y + fixed.h : edge === 's' ? fixed.y
      : edge === 'w' ? fixed.x + fixed.w : fixed.x
    assert.ok(Math.abs(anchor - (edge === 'n' || edge === 'w' ? 0.75 : 0.25)) < 1e-6)
  }
})

test('grain and vignette in a loupe patch match the same pixel in a full print', () => {
  const pixels = new Uint8ClampedArray(8 * 6 * 4).fill(140)
  const region = new Uint8ClampedArray(3 * 2 * 4).fill(140)
  const vignette = { intensity: 0.45, smoothness: 0.35, roundness: 0.95 }
  applyVignetteToPixels(pixels, 8, 6, vignette)
  applyVignetteToPixels(region, 3, 2, vignette, { x: 1 / 8, y: 0, w: 3 / 8, h: 2 / 6 })
  applyDeterministicGrain(pixels, 8, 6, 60)
  applyDeterministicGrain(region, 3, 2, 60, { x: 1, y: 0, w: 3, h: 2, sourceW: 8, sourceH: 6 }, createDefaultRecipe())
  for (let y = 0; y < 2; y++) {
    assert.deepEqual(region.slice(y * 12, (y + 1) * 12), pixels.slice(y * 32 + 4, y * 32 + 16))
  }
})

test('preview sizes obey hardware and memory limits, tone grading preserves alpha', () => {
  assert.deepEqual(fitPreviewTexture(16000, 8000, 2048), { w: 2048, h: 1024 })
  assert.deepEqual(fitPreviewTexture(6000, 24000, 16384), { w: 1024, h: 4096 })
  assert.deepEqual(fitPreviewTexture(800, 600, 8192), { w: 800, h: 600 })
  const pixel = new Uint8ClampedArray([30, 165, 82, 110])
  applyToneToPixels(pixel, gradeTone(createDefaultRecipe()))
  assert.deepEqual(Array.from(pixel), [30, 165, 82, 110])
  applyToneToPixels(pixel, gradeTone({ ...createDefaultRecipe(), preset: 'swiss-mono' }))
  assert.equal(pixel[0], pixel[1])
  assert.equal(pixel[1], pixel[2])
  assert.equal(pixel[3], 110)
})

test('batch jobs preserve custom notes, isolate transforms, and select per-photo recipes', async () => {
  const current: PhotoViewItem = { itemId: '1', title: 'one.jpg', url: '1', online: true, kind: 'photo' }
  const target = { ...current, itemId: '2', title: 'two.jpg', url: '2' }
  const recipe = { ...createDefaultRecipe(), rotation: 90 as const, flipH: true, exposure: 20,
    crop: { x: 0.15, y: 0.12, w: 0.7, h: 0.6 } }
  const snapshot = { current, recipe, mode: 'uniform' as const, includeCrop: false,
    saved: { '2': { ...createDefaultRecipe(), exposure: -20 } },
    options: { ...createDefaultExportOptions(current), customNote: 'A series' } }
  const job = batchPhotoSettings(target, snapshot)
  assert.deepEqual(job.recipe, { ...createDefaultRecipe(), exposure: 20 })
  assert.equal(job.options.customTitle, 'two')
  assert.equal(job.options.customNote, 'A series')
  assert.deepEqual(batchPhotoSettings(target, { ...snapshot, includeCrop: true }).recipe, recipe)
  assert.equal(batchPhotoSettings(target, { ...snapshot, mode: 'per-item' }).recipe.exposure, -20)
  job.recipe.crop.x = 0.2
  assert.equal(snapshot.recipe.crop.x, 0.15)

  const pngOnly = { toBlob: (done: BlobCallback) => done(new Blob([], { type: 'image/png' })) }
  await assert.rejects(canvasToBlob(pngOnly as HTMLCanvasElement, 'webp', 0.94), /Unsupported/)
})

test('lut3d performs exact Unity-layout trilinear interpolation, blending, and radial vignette', () => {
  const idLut = createIdentityLut3D(32)
  assert.equal(idLut.data.length, LUT_STRIP_WIDTH * LUT_STRIP_HEIGHT * 4)

  // Verify exact corners & midpoint on identity LUT
  assert.deepEqual(sampleLut3DTrilinear(idLut, 0, 0, 0), [0, 0, 0])
  assert.deepEqual(sampleLut3DTrilinear(idLut, 1, 1, 1), [255, 255, 255])
  const [mr, mg, mb] = sampleLut3DTrilinear(idLut, 128 / 255, 64 / 255, 200 / 255)
  assert.ok(Math.abs(mr - 128) <= 2 && Math.abs(mg - 64) <= 2 && Math.abs(mb - 200) <= 2)

  // Create a selective-channel LUT that swaps R and B across slices
  const swapLut = createIdentityLut3D(32)
  for (let b = 0; b < 32; b++) {
    for (let g = 0; g < 32; g++) {
      const y = 31 - g
      for (let r = 0; r < 32; r++) {
        const idx = (y * 1024 + b * 32 + r) * 4
        swapLut.data[idx] = Math.round((b / 31) * 255)
        swapLut.data[idx + 2] = Math.round((r / 31) * 255)
      }
    }
  }

  const pxZero = new Uint8ClampedArray([240, 100, 20, 180])
  applyLut3DToPixels(pxZero, 1, 1, swapLut, 0)
  assert.deepEqual(Array.from(pxZero), [240, 100, 20, 180])

  const pxHalf = new Uint8ClampedArray([240, 100, 20, 180])
  applyLut3DToPixels(pxHalf, 1, 1, swapLut, 0.5)
  assert.ok(Math.abs(pxHalf[0] - 130) <= 2)
  assert.ok(Math.abs(pxHalf[1] - 100) <= 2)
  assert.ok(Math.abs(pxHalf[2] - 130) <= 2)
  assert.equal(pxHalf[3], 180)

  const pxFull = new Uint8ClampedArray([240, 100, 20, 180])
  applyLut3DToPixels(pxFull, 1, 1, swapLut, 1)
  assert.ok(Math.abs(pxFull[0] - 20) <= 2)
  assert.ok(Math.abs(pxFull[1] - 100) <= 2)
  assert.ok(Math.abs(pxFull[2] - 240) <= 2)
  assert.equal(pxFull[3], 180)

  // Endfield Linear Vignette keeps center bright while smoothly darkening extreme corners without sRGB shadow crush
  const vigW = 21
  const vigGrid = new Uint8ClampedArray(vigW * vigW * 4)
  for (let i = 0; i < vigGrid.length; i += 4) {
    vigGrid[i] = 200
    vigGrid[i + 1] = 200
    vigGrid[i + 2] = 200
    vigGrid[i + 3] = 210
  }
  applyVignetteToPixels(vigGrid, vigW, vigW, { intensity: 0.4, smoothness: 0.843, roundness: 0.763 })
  const centerIdx = (10 * vigW + 10) * 4
  assert.ok(vigGrid[centerIdx] >= 196, `center should remain >= 98% bright, got ${vigGrid[centerIdx]}`)
  assert.ok(
    vigGrid[0] < vigGrid[centerIdx] * 0.76 && vigGrid[0] > vigGrid[centerIdx] * 0.55,
    `corner should follow Linear-space attenuation (~0.64-0.70x sRGB), got ${vigGrid[0]}`
  )
  assert.equal(vigGrid[3], 210)
  assert.equal(vigGrid[centerIdx + 3], 210)
})

test('Endfield camera filters register all 16 official NM+SP 3D LUTs with valid 1024x32 PNG files', () => {
  const nm = PRESET_LIST.filter((p) => p.group === 'endfield-nm')
  const sp = PRESET_LIST.filter((p) => p.group === 'endfield-sp')
  assert.equal(PRESET_LIST.length, 21)
  assert.equal(nm.length, 8)
  assert.equal(sp.length, 8)
  assert.equal(LUT_PRESETS.length, 16)

  const here = path.dirname(fileURLToPath(import.meta.url))
  const lutsDir = path.join(here, 'luts')
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  for (const preset of LUT_PRESETS) {
    assert.ok(isLutPreset(preset.id))
    assert.ok(preset.lutFile)
    const fp = path.join(lutsDir, preset.lutFile)
    assert.equal(fs.existsSync(fp), true, `Missing LUT PNG: ${fp}`)
    const hdr = fs.readFileSync(fp).subarray(0, 24)
    assert.equal(hdr.subarray(0, 8).equals(pngSig), true, `Invalid PNG header: ${preset.lutFile}`)
    assert.equal(hdr.readUInt32BE(16), 1024, `Expected width 1024 for ${preset.lutFile}`)
    assert.equal(hdr.readUInt32BE(20), 32, `Expected height 32 for ${preset.lutFile}`)
  }

  assert.equal(isLutPreset('original'), false)
  assert.equal(isLutPreset('warm-film'), false)

  // Newly added official SP filters sanitize and carry SP-07 / SP-08 metadata
  const wulingRecipe = sanitizeEditRecipe({ preset: 'ef-wuling', exposure: 25 })
  assert.ok(wulingRecipe)
  assert.equal(wulingRecipe.preset, 'ef-wuling')
  assert.equal(PRESETS['ef-wuling'].code, 'SP-07')

  const sunsetRecipe = sanitizeEditRecipe({ preset: 'ef-golden-sunset' })
  assert.ok(sunsetRecipe)
  assert.equal(sunsetRecipe.preset, 'ef-golden-sunset')
  assert.equal(PRESETS['ef-golden-sunset'].code, 'SP-08')

  // Warm & Pale carry exact Unity VolumeProfile vignette parameters
  assert.deepEqual(PRESETS['ef-warm'].vignette, { intensity: 0.4, smoothness: 0.843, roundness: 0.763 })
  assert.deepEqual(PRESETS['ef-pale'].vignette, { intensity: 0.4, smoothness: 0.843, roundness: 0.763 })

  // WebGL tone params stay aligned with Canvas filter string output
  const toneParams = computeRecipeToneParams(wulingRecipe)
  assert.ok(toneParams.brightness > 1.15)
  assert.match(recipeToCanvasToneFilter(wulingRecipe), /brightness\(/)
  assert.equal(recipeToCssFilter(sunsetRecipe!), 'none')
})

test('slideshow collects online photos, steps linear/loop/shuffle without repeating, and persists config', () => {
  const sampleItems: PhotoViewItem[] = [
    { itemId: 'p1', title: 'P1', kind: 'photo', url: 'u1', online: true },
    { itemId: 'v1', title: 'V1', kind: 'video', url: 'u2', online: true },
    { itemId: 'p2', title: 'P2', kind: 'photo', url: 'u3', online: false },
    { itemId: 'p3', title: 'P3', kind: 'photo', url: 'u4', online: true },
    { itemId: 'p4', title: 'P4', kind: 'photo', url: 'u5', online: true }
  ]

  const indices = collectPhotoIndices(sampleItems)
  assert.deepEqual(indices, [0, 3, 4])

  assert.equal(computeNextSlideIndex(indices, 0, { loop: false, shuffle: false }), 3)
  assert.equal(computeNextSlideIndex(indices, 4, { loop: false, shuffle: false }), null)
  assert.equal(computeNextSlideIndex(indices, 4, { loop: true, shuffle: false }), 0)
  assert.equal(computePrevSlideIndex(indices, 0, true), 4)
  assert.equal(computePrevSlideIndex(indices, 0, false), 0)

  // Shuffle never repeats current index when >= 2 online photos exist
  for (const r of [0, 0.49, 0.99]) {
    const picked = computeNextSlideIndex(indices, 3, { loop: true, shuffle: true, rng: () => r })
    assert.notEqual(picked, 3)
    assert.ok(picked === 0 || picked === 4)
  }

  assert.equal(computeSlideProgress(3000, 6), 0.5)
  assert.equal(computeSlideProgress(9000, 6), 1)

  const sanitized = sanitizeSlideshowConfig({
    intervalSec: 99,
    transition: 'crossfade',
    loop: false,
    shuffle: true,
    syncAudio: false,
    hideChrome: false
  })
  assert.deepEqual(sanitized, {
    intervalSec: 30,
    transition: 'crossfade',
    loop: false,
    shuffle: true,
    syncAudio: false,
    hideChrome: false,
    fullscreen: true
  })

  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }
  saveSlideshowConfig(sanitized, store)
  assert.deepEqual(loadSlideshowConfig(store), sanitized)
  assert.deepEqual(loadSlideshowConfig({ getItem: () => null }), DEFAULT_SLIDESHOW_CONFIG)
})

test('viewerPolicy returns plain after unboxing while keeping manual override precedence', () => {
  const labPhoto: PhotoViewItem = {
    itemId: 'p1',
    title: 'Photo 1',
    kind: 'photo',
    url: 'rhine-media://1',
    online: true,
    caseStyle: 'lab'
  }
  assert.equal(resolveCaseStyle(labPhoto, 'rhine', null, false), 'lab')
  assert.equal(resolveCaseStyle(labPhoto, 'rhine', null, true), 'plain')
  assert.equal(resolveCaseStyle(labPhoto, 'rhine', 'rhine', true), 'rhine')
})

test('toneCurve builds monotonic spline LUTs, applies RGB+channel curves, and computes histogram clips', () => {
  const def = createDefaultCurves()
  assert.equal(areCurvesModified(def), false)

  const idLut = buildCurveLut256(def.rgb)
  assert.equal(idLut[0], 0)
  assert.equal(idLut[128], 128)
  assert.equal(idLut[255], 255)

  const sCurve = CURVE_PRESETS.find((p) => p.id === 's-curve')!
  const sLut = buildCurveLut256(sCurve.points)
  for (let i = 1; i < 256; i++) {
    assert.ok(sLut[i] >= sLut[i - 1], `Expected monotonic curve at ${i}`)
  }
  assert.ok(sLut[64] < 64)
  assert.ok(sLut[192] > 192)

  const modified = {
    ...def,
    rgb: sCurve.points,
    r: [
      { x: 0, y: 0.1 },
      { x: 1, y: 1 }
    ]
  }
  assert.equal(areCurvesModified(modified), true)
  const sanitized = sanitizeEditRecipe({ curves: modified })
  assert.ok(sanitized && sanitized.curves)
  assert.equal(isRecipeModified(sanitized), true)

  const comp = buildCompositeCurveLuts(modified)
  assert.equal(comp.active, true)
  const px = new Uint8ClampedArray([0, 0, 255, 255, 128, 128, 128, 255])
  applyCurveLutsToPixels(px, comp)
  assert.equal(px[3], 255)
  assert.ok(px[0] > 20) // lifted red black point

  const hist = computeHistogramFromPixels(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 120, 130, 140, 255]))
  assert.equal(hist.r[0], 1)
  assert.equal(hist.r[255], 1)
  assert.equal(hist.shadowClipPct, 33.3)
  assert.equal(hist.highlightClipPct, 33.3)
})

test('resizeCropWithAspect & slider lock ratio strictly across corners and clamp bounds', () => {
  const imgAspect = 4 / 3
  const locked = 16 / 9
  const start = applyAspectCrop(locked, imgAspect)
  const shrunk = resizeCropWithAspect(start, 'se', -0.2, -0.1, locked, imgAspect)
  const normRatio = (shrunk.w * imgAspect) / shrunk.h
  assert.ok(Math.abs(normRatio - locked) < 0.01, `expected ratio ${locked}, got ${normRatio}`)
  assert.ok(shrunk.x >= 0 && shrunk.y >= 0 && shrunk.x + shrunk.w <= 1 && shrunk.y + shrunk.h <= 1)

  const slid = resizeCropSliderWithAspect(shrunk, 'w', 0.6, locked, imgAspect)
  const slidRatio = (slid.w * imgAspect) / slid.h
  assert.ok(Math.abs(slidRatio - locked) < 0.01)
})

test('exportPresets persist custom colors and resolveEffectivePlateTone derives muted & frame tones', () => {
  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  } as unknown as Storage

  const opts = {
    ...createDefaultExportOptions(null, 'dark'),
    template: 'swiss-margin' as const,
    customBg: '#202428',
    customInk: '#f4f4ee',
    customAccent: '#00bcd4',
    customNote: 'NIGHT ARCHIVE'
  }
  const preset = createCustomPlatePreset('CYBER DARK', opts)
  const saved = saveCustomPlatePresets([preset], store)
  assert.equal(saved.length, 1)
  const loaded = loadCustomPlatePresets(store)
  assert.equal(loaded[0].name, 'CYBER DARK')
  assert.equal(loaded[0].customBg, '#202428')

  const applied = applyCustomPlatePreset(createDefaultExportOptions(null, 'light'), loaded[0])
  assert.equal(applied.template, 'swiss-margin')
  assert.equal(applied.customAccent, '#00bcd4')

  const tone = resolveEffectivePlateTone(applied)
  assert.equal(tone.bg, '#202428')
  assert.equal(tone.ink, '#f4f4ee')
  assert.equal(tone.accent, '#00bcd4')
  assert.match(tone.muted, /^rgba\(/)
})
