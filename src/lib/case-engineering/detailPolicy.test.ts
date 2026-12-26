import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  HIGH_DETAIL_SKINS,
  SECTIONAL_PARTS,
  clampExplodeProgress,
  computeSectionalSeparate,
  computeUnboxSectionalLayerOpacity,
  getSectionalPartSpec,
  isHighDetailSkin,
  normalizeIsolatedPart,
  resolveBaseSkin,
  resolveSectionalVariant
} from './detailPolicy.ts'

test('isHighDetailSkin selects all 6 explicit aare-* sectional models (v4 + v3) while resolveBaseSkin maps back to base GLBs', () => {
  assert.deepEqual(
    [...HIGH_DETAIL_SKINS],
    [
      'aare-archive',
      'aare-blackout',
      'aare-rhine',
      'aare-v3-archive',
      'aare-v3-blackout',
      'aare-v3-rhine'
    ]
  )
  for (const s of HIGH_DETAIL_SKINS) {
    assert.equal(isHighDetailSkin(s), true)
  }
  assert.equal(resolveSectionalVariant('aare-archive'), 'v4')
  assert.equal(resolveSectionalVariant('aare-blackout'), 'v4')
  assert.equal(resolveSectionalVariant('aare-rhine'), 'v4')
  assert.equal(resolveSectionalVariant('aare-v3-archive'), 'v3')
  assert.equal(resolveSectionalVariant('aare-v3-blackout'), 'v3')
  assert.equal(resolveSectionalVariant('aare-v3-rhine'), 'v3')

  // Original 5 Blender GLBs stay faithful on both shelf and inspect (zero silent swapping)
  assert.equal(isHighDetailSkin('archive'), false)
  assert.equal(isHighDetailSkin('blackout'), false)
  assert.equal(isHighDetailSkin('rhine'), false)
  assert.equal(isHighDetailSkin('frost'), false)
  assert.equal(isHighDetailSkin('marble'), false)

  assert.equal(resolveBaseSkin('aare-archive'), 'archive')
  assert.equal(resolveBaseSkin('aare-blackout'), 'blackout')
  assert.equal(resolveBaseSkin('aare-rhine'), 'rhine')
  assert.equal(resolveBaseSkin('aare-v3-archive'), 'archive')
  assert.equal(resolveBaseSkin('aare-v3-blackout'), 'blackout')
  assert.equal(resolveBaseSkin('aare-v3-rhine'), 'rhine')
  assert.equal(resolveBaseSkin('rhine'), 'rhine')
  assert.equal(resolveBaseSkin('frost'), 'frost')
})

test('clampExplodeProgress and computeSectionalSeparate bound separation factors per mode', () => {
  assert.equal(clampExplodeProgress(-0.4), 0)
  assert.equal(clampExplodeProgress(1.8), 1)
  assert.equal(clampExplodeProgress(Number.NaN), 0)
  assert.equal(clampExplodeProgress(Number.POSITIVE_INFINITY), 0)

  assert.equal(computeSectionalSeparate(0, 'inspect'), 0)
  assert.equal(computeSectionalSeparate(1, 'inspect'), 0.48)
  assert.equal(computeSectionalSeparate(0.5, 'single'), 0.32)
  assert.equal(computeSectionalSeparate(1, 'single'), 0.64)
  assert.equal(computeSectionalSeparate(1, 'unbox'), 0.34)
})

test('computeUnboxSectionalLayerOpacity clears front layers before photo extraction finishes while keeping chassis opaque longer', () => {
  assert.equal(computeUnboxSectionalLayerOpacity(0.25, 0, 1), 1)
  assert.equal(computeUnboxSectionalLayerOpacity(0.25, 6, 1), 1)
  assert.equal(computeUnboxSectionalLayerOpacity(0.25, 8, 1), 1)

  const midFront = computeUnboxSectionalLayerOpacity(0.50, 7, 1)
  assert.ok(midFront > 0.3 && midFront < 0.7)
  assert.equal(computeUnboxSectionalLayerOpacity(0.50, 2, 1), 1)

  assert.equal(computeUnboxSectionalLayerOpacity(0.60, 6, 1), 0)
  assert.equal(computeUnboxSectionalLayerOpacity(0.60, 7, 1), 0)
  assert.equal(computeUnboxSectionalLayerOpacity(0.60, 8, 1), 0)
  assert.equal(computeUnboxSectionalLayerOpacity(0.60, 4, 0.8), 0.8)
})

test('SECTIONAL_PARTS defines 9 sequential labels and normalizeIsolatedPart clamps bounds safely', () => {
  assert.equal(SECTIONAL_PARTS.length, 9)
  SECTIONAL_PARTS.forEach((part, idx) => {
    assert.equal(part.index, idx)
    assert.equal(part.code, String(idx + 1).padStart(2, '0'))
    assert.ok(part.zh.trim().length > 0)
    assert.ok(part.en.trim().length > 0)
  })

  assert.equal(normalizeIsolatedPart(null), null)
  assert.equal(normalizeIsolatedPart(undefined), null)
  assert.equal(normalizeIsolatedPart(-1), null)
  assert.equal(normalizeIsolatedPart(9), null)
  assert.equal(normalizeIsolatedPart(Number.NaN), null)
  assert.equal(normalizeIsolatedPart(Number.POSITIVE_INFINITY), null)
  assert.equal(normalizeIsolatedPart(0), 0)
  assert.equal(normalizeIsolatedPart(8), 8)
  assert.equal(normalizeIsolatedPart(2.9), 2)
})

test('getSectionalPartSpec returns authentic material/thickness telemetry for all 9 layers and rejects non-CAD skins', () => {
  assert.equal(getSectionalPartSpec(0, 'archive'), null)
  assert.equal(getSectionalPartSpec(-1, 'aare-archive'), null)
  assert.equal(getSectionalPartSpec(9, 'aare-v3-blackout'), null)

  for (const skin of HIGH_DETAIL_SKINS) {
    for (let i = 0; i < 9; i++) {
      const spec = getSectionalPartSpec(i, skin)
      assert.ok(spec, `missing spec for layer ${i} on ${skin}`)
      assert.equal(spec.index, i)
      assert.equal(spec.code, String(i + 1).padStart(2, '0'))
      assert.ok(spec.specCode.length > 4)
      assert.ok(spec.thicknessMm.length > 2)
      assert.ok(spec.materialZh.length > 2 && spec.materialEn.length > 2)
      assert.ok(spec.finishZh.length > 2 && spec.finishEn.length > 2)
    }
  }

  assert.match(getSectionalPartSpec(0, 'aare-blackout')!.materialEn, /6061-T6/i)
  assert.match(getSectionalPartSpec(0, 'aare-rhine')!.materialEn, /Agar/i)
  assert.match(getSectionalPartSpec(3, 'aare-v3-archive')!.finishEn, /Amber/i)
  assert.equal(getSectionalPartSpec(5, 'aare-v3-blackout')!.variantBadge, 'V3 · DARK')
  assert.equal(getSectionalPartSpec(5, 'aare-rhine')!.variantBadge, 'V4 · LAB')
})
