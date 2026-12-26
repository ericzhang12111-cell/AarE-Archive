import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CaseSummary } from '../../shared/ipc.ts'
import { filterAndSortCases, resolveCaseOrigin, summarizeArchive, toArchiveNode } from './caseAdapter.ts'
import {
  buildPaginationWindow,
  loadGridViewPrefs,
  paginateItems,
  sanitizeGridViewPrefs,
  saveGridViewPrefs
} from './gridPagination.ts'
import {
  assignCoverAtlasTiles,
  resolveInspectCoverUrl,
  resolveSharpTilePx,
  SHARP_TILE_HI_PX,
  SHARP_TILE_PX
} from './stage3d/coverAtlas.ts'
import { RoomDynamics, SHELF_WAVE_PHASE_SLOTS, roomSwell } from './stage3d/dynamics.ts'
import { packRealCases, SLOTS_PER_SHELF } from './stage3d/packCases.ts'

const FIXTURE_CASES: CaseSummary[] = [
  {
    caseId: 'c1',
    archiveNo: 'ARC-002',
    title: 'KYOTO WINTER',
    kind: 'mixed',
    itemCount: 14,
    pickedCount: 6,
    year: 2024,
    online: true,
    caseStyle: 'lab'
  },
  {
    caseId: 'c2',
    archiveNo: 'ARC-001',
    title: 'ALPHA DRONE',
    kind: 'audio',
    itemCount: 8,
    pickedCount: 3,
    year: 2022,
    online: true
  },
  {
    caseId: 'c3',
    archiveNo: 'ARC-003',
    title: 'COLD VAULT REEL',
    kind: 'video',
    itemCount: 4,
    pickedCount: 1,
    year: 2025,
    online: false
  }
]

test('toArchiveNode resolves shell fallback and kind aspect ratios', () => {
  const labMixed = toArchiveNode(FIXTURE_CASES[0])
  assert.equal(labMixed.resolvedShell, 'lab')
  assert.equal(labMixed.aspectRatio, 1.08)
  assert.equal(labMixed.kindLabel, 'MIXED')

  const defaultAudio = toArchiveNode(FIXTURE_CASES[1])
  assert.equal(defaultAudio.resolvedShell, 'rhine')
  assert.equal(defaultAudio.aspectRatio, 1.0)
})

test('filterAndSortCases filters by kind/query and sorts cleanly', () => {
  const byArchiveNo = filterAndSortCases(FIXTURE_CASES, 'all', 'archiveNo')
  assert.deepEqual(
    byArchiveNo.map((c) => c.archiveNo),
    ['ARC-001', 'ARC-002', 'ARC-003']
  )

  const byPicked = filterAndSortCases(FIXTURE_CASES, 'all', 'picked')
  assert.deepEqual(
    byPicked.map((c) => c.caseId),
    ['c1', 'c2', 'c3']
  )

  const queryHit = filterAndSortCases(FIXTURE_CASES, 'mixed', 'archiveNo', 'kyoto')
  assert.deepEqual(
    queryHit.map((c) => c.caseId),
    ['c1']
  )
})

test('summarizeArchive aggregates online/offline/picked counts across cases', () => {
  const summary = summarizeArchive(FIXTURE_CASES)
  assert.equal(summary.totalCases, 3)
  assert.equal(summary.onlineCases, 2)
  assert.equal(summary.offlineCases, 1)
  assert.equal(summary.totalItems, 26)
  assert.equal(summary.totalPicked, 10)
  assert.equal(summary.byKind.mixed, 1)
})

test('summarizeArchive avoids double-counting picked items when system picked box caseId 1 is present', () => {
  const withSystemPickedBox: CaseSummary[] = [
    ...FIXTURE_CASES,
    {
      caseId: '1',
      archiveNo: 'ARC-000',
      title: 'PICKED COLLECTION',
      kind: 'mixed',
      itemCount: 4,
      pickedCount: 4,
      year: 2026,
      online: true
    }
  ]
  const summary = summarizeArchive(withSystemPickedBox)
  assert.equal(summary.totalCases, 4)
  assert.equal(summary.totalPicked, 4)
})

test('packRealCases lays out slots forward along +Z and shelves rightward along +X', () => {
  assert.equal(SLOTS_PER_SHELF, 36)
  const many: CaseSummary[] = Array.from({ length: SLOTS_PER_SHELF + 3 }, (_, idx) => ({
    caseId: `c-${idx + 1}`,
    archiveNo: `ARC-${String(idx + 1).padStart(3, '0')}`,
    title: `SPECIMEN ${idx + 1}`,
    kind: 'audio',
    itemCount: 3,
    pickedCount: 0,
    online: true
  }))
  const roomLayout = packRealCases(many, true)
  const shelf0 = roomLayout.items.filter((it) => !it.isEmptyFiller && it.shelfIndex === 0)
  assert.equal(shelf0.length, 36)
  assert.ok(shelf0[1].z > shelf0[0].z, 'higher slotIndex must move toward +Z (downward/forward on screen)')

  const s0 = roomLayout.items.find((it) => !it.isEmptyFiller && it.shelfIndex === 0)!
  const s1 = roomLayout.items.find((it) => !it.isEmptyFiller && it.shelfIndex === 1)!
  assert.ok(s1.x > s0.x, 'higher shelfIndex must advance rightward along +X')
})

test('hover hints never survive a wheel selection or entering and leaving inspection', () => {
  const dyn = new RoomDynamics(12)
  for (const update of [() => dyn.setSelected(3, 0, 0), () => dyn.setInspect(true), () => dyn.setInspect(false)]) {
    dyn.setHovered(6, 0, 6)
    update()
    assert.equal(dyn.hoveredIndex, -1)
    assert.equal(dyn.hoverAmp.target, 0)
  }
})

test('RoomDynamics inspect spring settles with weighted pacing and zero overshoot', () => {
  const dyn = new RoomDynamics(2)
  const shelves = new Int32Array([0, 0])
  const slots = new Int32Array([0, 1])

  dyn.setInspect(true)
  let peak = 0
  const dt = 1 / 60
  for (let frame = 0; frame < 15; frame++) {
    dyn.step(dt, shelves, slots, 0, 0)
    peak = Math.max(peak, dyn.inspect.value)
  }
  const atQuarterSec = dyn.inspect.value
  assert.ok(
    atQuarterSec > 0.7 && atQuarterSec < 1.55,
    `expected mid-flight inspect value at ~0.25s, got ${atQuarterSec.toFixed(3)}`
  )

  for (let frame = 15; frame < 54; frame++) {
    dyn.step(dt, shelves, slots, 0, 0)
    peak = Math.max(peak, dyn.inspect.value)
  }
  assert.ok(dyn.inspect.value > 1.85, `expected near-settled inspect value by ~0.9s, got ${dyn.inspect.value.toFixed(3)}`)
  assert.ok(peak <= 2.005, `expected critically damped settle without overshoot, peak=${peak.toFixed(4)}`)
})

test('resolveSharpTilePx upgrades to 512px on high-res WebGL contexts and falls back cleanly', () => {
  assert.equal(SHARP_TILE_PX, 384)
  assert.equal(SHARP_TILE_HI_PX, 512)
  assert.equal(resolveSharpTilePx(4096), 384)
  assert.equal(resolveSharpTilePx(5119), 384)
  assert.equal(resolveSharpTilePx(8192), 512)
  assert.equal(resolveSharpTilePx(16384), 512)
})

test('resolveInspectCoverUrl upgrades thumb width to 1600 and preserves non-thumb URLs', () => {
  assert.equal(
    resolveInspectCoverUrl('http://rhine-media.localhost/thumb/lib-123?w=960'),
    'http://rhine-media.localhost/thumb/lib-123?w=1600'
  )
  assert.equal(
    resolveInspectCoverUrl('rhine-media://localhost/thumb/lib-123?w=360&foo=1'),
    'rhine-media://localhost/thumb/lib-123?w=1600&foo=1'
  )
  assert.equal(
    resolveInspectCoverUrl('http://rhine-media.localhost/thumb/lib-123'),
    'http://rhine-media.localhost/thumb/lib-123?w=1600'
  )
  assert.equal(resolveInspectCoverUrl('data:image/png;base64,abc'), 'data:image/png;base64,abc')
  assert.equal(resolveInspectCoverUrl('   '), '')
})

test('packRealCases splits placeholders evenly across rear (-Z) and front (+Z) of incomplete shelves', () => {
  const mk = (n: number): CaseSummary[] =>
    Array.from({ length: n }, (_, idx) => ({
      caseId: `item-${idx + 1}`,
      archiveNo: `ARC-${String(idx + 1).padStart(3, '0')}`,
      title: `CASE ${idx + 1}`,
      kind: 'photo',
      itemCount: 2,
      pickedCount: 0,
      online: true
    }))

  // Full rows (36, 72) produce 0 placeholder boxes
  const full36 = packRealCases(mk(36), true)
  assert.equal(full36.shelfCount, 1)
  assert.equal(full36.items.filter((it) => it.isEmptyFiller).length, 0)

  const full72 = packRealCases(mk(72), true)
  assert.equal(full72.shelfCount, 2)
  assert.equal(full72.items.filter((it) => it.isEmptyFiller).length, 0)

  // 40 cases -> shelf 0 full (0 fillers); shelf 1 has 16 rear fillers (0..15), 4 centered real cases (16..19), 16 front fillers (20..35)
  const partial40 = packRealCases(mk(40), true)
  assert.equal(partial40.shelfCount, 2)
  assert.equal(partial40.items.filter((it) => it.isEmptyFiller && it.shelfIndex === 0).length, 0)

  const shelf1Fillers = partial40.items.filter((it) => it.isEmptyFiller && it.shelfIndex === 1)
  const shelf1Real = partial40.items.filter((it) => !it.isEmptyFiller && it.shelfIndex === 1)
  const shelf1Rear = shelf1Fillers.filter((it) => it.zSlot < 16)
  const shelf1Front = shelf1Fillers.filter((it) => it.zSlot >= 20)
  assert.equal(shelf1Rear.length, 16)
  assert.equal(shelf1Front.length, 16)
  assert.equal(shelf1Real.length, 4)
  assert.deepEqual(
    shelf1Rear.map((it) => it.zSlot),
    Array.from({ length: 16 }, (_, i) => i)
  )
  assert.deepEqual(
    shelf1Real.map((it) => it.zSlot),
    [16, 17, 18, 19]
  )
  assert.deepEqual(
    shelf1Real.map((it) => it.slotIndex),
    [0, 1, 2, 3]
  )
  assert.deepEqual(
    shelf1Front.map((it) => it.zSlot),
    Array.from({ length: 16 }, (_, i) => 20 + i)
  )
  assert.ok(
    Math.min(...shelf1Real.map((it) => it.z)) > Math.max(...shelf1Rear.map((it) => it.z)),
    'real cases must stay in front of rear placeholders'
  )
  assert.ok(
    Math.min(...shelf1Front.map((it) => it.z)) > Math.max(...shelf1Real.map((it) => it.z)),
    'front placeholders must stay in front of centered real cases'
  )
  assert.equal(partial40.items.some((it) => it.shelfIndex < 0 || it.shelfIndex >= 2), false)
  assert.equal(partial40.items.some((it) => it.zSlot < 0 || it.zSlot >= SLOTS_PER_SHELF), false)

  // Odd filler count (5 cases -> 31 fillers: 15 rear zSlot 0..14, 5 real zSlot 15..19, 16 front zSlot 20..35)
  const odd5 = packRealCases(mk(5), true)
  const oddSlots = odd5.items.map((it) => it.zSlot).sort((a, b) => a - b)
  assert.deepEqual(
    oddSlots,
    Array.from({ length: SLOTS_PER_SHELF }, (_, i) => i)
  )
  assert.deepEqual(
    odd5.items.filter((it) => !it.isEmptyFiller).map((it) => it.zSlot),
    [15, 16, 17, 18, 19]
  )
})

test('assignCoverAtlasTiles deduplicates identical online coverUrls across items', () => {
  const sample: CaseSummary[] = Array.from({ length: 12 }, (_, idx) => ({
    caseId: `item-${idx + 1}`,
    archiveNo: `ITM-${String(idx + 1).padStart(5, '0')}`,
    title: `TRACK ${idx + 1}`,
    kind: 'audio',
    itemCount: 1,
    pickedCount: 0,
    online: true,
    coverUrl: `http://rhine-media.localhost/thumb/album-${Math.floor(idx / 4)}?w=960`
  }))
  const assigned = assignCoverAtlasTiles(sample, 100)
  assert.equal(assigned.representatives.length, 3)
  assert.equal(assigned.caseTileMap.get('item-1'), assigned.caseTileMap.get('item-4'))
  assert.equal(assigned.caseTileMap.get('item-5'), assigned.caseTileMap.get('item-8'))
  assert.notEqual(assigned.caseTileMap.get('item-1'), assigned.caseTileMap.get('item-5'))
})

test('gridPagination paginates items, builds compact page windows, and persists grid density prefs', () => {
  const sample = Array.from({ length: 50 }, (_, i) => i + 1)
  const p1 = paginateItems(sample, 1, 12)
  assert.equal(p1.page, 1)
  assert.equal(p1.totalPages, 5)
  assert.equal(p1.items.length, 12)
  assert.equal(p1.startIndex, 0)
  assert.equal(p1.endIndex, 12)

  const p5 = paginateItems(sample, 99, 12)
  assert.equal(p5.page, 5)
  assert.deepEqual(p5.items, [49, 50])

  const pAll = paginateItems(sample, 2, 'all')
  assert.equal(pAll.page, 1)
  assert.equal(pAll.totalPages, 1)
  assert.equal(pAll.items.length, 50)

  assert.deepEqual(buildPaginationWindow(5, 10), [1, 'ellipsis', 4, 5, 6, 'ellipsis', 10])

  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }
  assert.deepEqual(sanitizeGridViewPrefs({ pageSize: 7, columns: 99 }), { pageSize: 24, columns: 'auto' })
  saveGridViewPrefs({ pageSize: 48, columns: 6 }, storage)
  assert.deepEqual(loadGridViewPrefs(storage), { pageSize: 48, columns: 6 })
})

test('RoomDynamics.zoomBy clamps camera distance smoothly between 14 and 68', () => {
  const dyn = new RoomDynamics(1)
  dyn.zoomBy(-100)
  assert.equal(dyn.camDist.target, 14)
  dyn.zoomBy(200)
  assert.equal(dyn.camDist.target, 68)
})

test('RoomDynamics.panByScreen moves camera-relative pan targets, clamps Y, and resets cleanly', () => {
  const dyn = new RoomDynamics(1)
  dyn.setCustomCamera(0, 0, 40, 12, true)
  dyn.panByScreen(5, 3)
  assert.ok(Math.abs(dyn.panX.target - 5) < 1e-6)
  assert.ok(Math.abs(dyn.panY.target - 3) < 1e-6)
  assert.ok(Math.abs(dyn.panZ.target) < 1e-6)

  dyn.panByScreen(0, -100)
  assert.equal(dyn.panY.target, -4.5)
  dyn.panByScreen(0, 100)
  assert.equal(dyn.panY.target, 22)

  dyn.setCameraPreset('room')
  assert.equal(dyn.panX.target, 0)
  assert.equal(dyn.panY.target, 0)
  assert.equal(dyn.panZ.target, 0)

  dyn.panByScreen(4, -2)
  dyn.resetPan(true)
  assert.equal(dyn.panX.value, 0)
  assert.equal(dyn.panY.value, 0)
  assert.equal(dyn.panZ.value, 0)
})

test('resolveCaseOrigin classifies picked/custom/album/item and filterAndSortCases respects sortDir', () => {
  assert.equal(resolveCaseOrigin('1').originLabel, 'PICKED')
  assert.equal(resolveCaseOrigin('dir:1:OST').originLabel, 'ALBUM')
  assert.equal(resolveCaseOrigin('item:99').originLabel, 'ITEM')
  assert.equal(resolveCaseOrigin('12').originLabel, 'CUSTOM')

  const ascItems = filterAndSortCases(FIXTURE_CASES, 'all', 'itemCount', '', 'asc')
  assert.deepEqual(
    ascItems.map((c) => c.caseId),
    ['c3', 'c2', 'c1']
  )
  const descTitle = filterAndSortCases(FIXTURE_CASES, 'all', 'title', '', 'desc')
  assert.deepEqual(
    descTitle.map((c) => c.caseId),
    ['c1', 'c3', 'c2']
  )
})

test('roomSwell and RoomDynamics stagger flanking shelves spatially and temporally like ocean waves', () => {
  // Spatial diagonal stagger: active shelf peaks at dSlot=0, flanking shelves peak offset obliquely
  assert.ok(roomSwell(0, 0) > roomSwell(SHELF_WAVE_PHASE_SLOTS, 0))
  assert.ok(roomSwell(-SHELF_WAVE_PHASE_SLOTS, 1) > roomSwell(0, 1))
  assert.ok(roomSwell(SHELF_WAVE_PHASE_SLOTS, -1) > roomSwell(0, -1))

  const shelvesPerRow = 3
  const slotsPerShelf = 20
  const total = shelvesPerRow * slotsPerShelf
  const shelves = new Int32Array(total)
  const slots = new Int32Array(total)
  for (let s = 0; s < shelvesPerRow; s++) {
    for (let z = 0; z < slotsPerShelf; z++) {
      const idx = s * slotsPerShelf + z
      shelves[idx] = s
      slots[idx] = z
    }
  }

  const dyn = new RoomDynamics(total)
  const startIdx = 1 * slotsPerShelf + 4
  const targetIdx = 1 * slotsPerShelf + 14
  dyn.setSelected(startIdx, 0, 4, true)
  dyn.step(1 / 60, shelves, slots, 1, 4)

  // Jump along the center shelf and verify staggered outward ripple lag across flanks
  dyn.setSelected(targetIdx, 0, 14, false)
  for (let f = 0; f < 8; f++) {
    dyn.step(1 / 60, shelves, slots, 1, 14)
  }
  const c0 = dyn.getWaveCrestSlot(0, 14)
  const cPos = dyn.getWaveCrestSlot(1, 14)
  const cNeg = dyn.getWaveCrestSlot(-1, 14)
  assert.equal(c0, 14)
  assert.ok(c0 > cPos && cPos > cNeg && cNeg > 4, `expected 14 > ${cPos} > ${cNeg} > 4`)
  assert.ok(dyn.lift[targetIdx] > dyn.lift[2 * slotsPerShelf + 14])
  assert.ok(dyn.lift[targetIdx] > dyn.lift[0 * slotsPerShelf + 14])

  // Clean convergence to idle pause
  for (let f = 0; f < 240; f++) {
    dyn.step(1 / 60, shelves, slots, 1, 14)
  }
  assert.equal(dyn.isIdlePaused, true)
  assert.equal(dyn.getWaveCrestSlot(1, 14), 14)
  assert.equal(dyn.getWaveCrestSlot(-1, 14), 14)
})
