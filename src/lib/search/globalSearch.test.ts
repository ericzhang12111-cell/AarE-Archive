import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { CaseSummary } from '../../shared/ipc.ts'
import type { Row } from '../../shared/library.ts'
import { hitKindLabel, mergeSearchHits, searchLocalCases } from './globalSearch.ts'

const GROUPS: CaseSummary[] = [
  {
    caseId: '1',
    archiveNo: 'ARC-000',
    title: 'PICKED SPECIMENS',
    kind: 'mixed',
    itemCount: 3,
    pickedCount: 3,
    online: true
  },
  {
    caseId: 'dir:1:Albums/Perlica',
    archiveNo: 'ARC-012',
    title: 'PERLICA OST',
    kind: 'audio',
    artist: 'Monster Siren',
    itemCount: 12,
    pickedCount: 2,
    year: 2025,
    online: true
  }
]

const ITEMS: CaseSummary[] = [
  {
    caseId: 'item:42',
    archiveNo: 'ITM-00042',
    title: 'PERLICA FIELD PHOTO',
    kind: 'photo',
    artist: 'LEICA Q3',
    itemCount: 1,
    pickedCount: 1,
    year: 2025,
    online: true
  }
]

const DB_ROWS: Row[] = [
  {
    id: 42,
    path: 'Shots/perlica.jpg',
    kind: 'photo',
    bytes: 4096,
    hash: 'h42',
    online: true,
    duplicate: false,
    picked: true,
    root: 1,
    title: 'PERLICA FIELD PHOTO',
    camera: 'LEICA Q3'
  },
  {
    id: 77,
    path: 'Albums/Perlica/Disc01.flac',
    kind: 'audio',
    bytes: 20480,
    hash: 'h77',
    online: true,
    duplicate: false,
    picked: false,
    root: 1,
    title: 'Tributary Resonance (CUE)',
    artist: 'Hoyo-Mix',
    isCueTrack: true
  }
]

test('searchLocalCases filters by query and category and deduplicates item cases', () => {
  const allPerlica = searchLocalCases(GROUPS, ITEMS, 'perlica', 'all')
  assert.equal(allPerlica.length, 2)
  assert.equal(allPerlica[0].caseId, 'dir:1:Albums/Perlica')

  const onlyCases = searchLocalCases(GROUPS, ITEMS, 'perlica', 'cases')
  assert.deepEqual(onlyCases.map((h) => h.caseId), ['dir:1:Albums/Perlica'])

  const onlyPhoto = searchLocalCases(GROUPS, ITEMS, 'leica', 'photo')
  assert.deepEqual(onlyPhoto.map((h) => h.caseId), ['item:42'])
})

test('multi-word searches match separate metadata fields and reject partial results', () => {
  const hits = searchLocalCases(GROUPS, ITEMS, 'LEICA 2025 perlica', 'photo')
  assert.deepEqual(hits.map(h => h.itemId), [42])
  assert.equal(mergeSearchHits([], DB_ROWS, 'perlica leica', 'photo')[0]?.itemId, 42)
  assert.deepEqual(mergeSearchHits([], DB_ROWS, 'perlica other', 'all'), [])
})

test('localized counts and media types do not change ranking or hide results across languages', () => {
  const zh = searchLocalCases(GROUPS, ITEMS, '照片', 'all', 24, 'zh')
  const en = searchLocalCases(GROUPS, ITEMS, '照片', 'all', 24, 'en')
  assert.equal(zh[0].itemId, 42)
  assert.equal(en[0].itemId, zh[0].itemId)
  assert.equal(en[0].score, zh[0].score)
  assert.match(zh[0].subtitle, /1 项$/)
  assert.match(en[0].subtitle, /1 ITEM$/)
  assert.equal(hitKindLabel(zh[0], 'zh'), '照片')
  assert.equal(hitKindLabel(en[0], 'en'), 'PHOTO')
  assert.equal(hitKindLabel(mergeSearchHits([], DB_ROWS, 'cue', 'audio')[0], 'zh'), '库·音频')
})

test('shortlist keeps late high-scoring matches and breaks score ties by archive number', () => {
  const cases = Array.from({ length: 500 }, (_, idx) => ({
    ...ITEMS[0], caseId: `item:${idx + 1}`, title: idx === 499 ? 'leica' : 'leica study',
    archiveNo: `ITM-${String(500 - idx).padStart(3, '0')}`
  }))
  const top = searchLocalCases([], cases, 'leica', 'all', 3)
  assert.deepEqual(top.map(h => h.archiveNo), ['ITM-001', 'ITM-002', 'ITM-003'])
})

test('mergeSearchHits combines FTS5 DB rows cleanly without duplicating item:<id> hits', () => {
  const local = searchLocalCases(GROUPS, ITEMS, 'perlica', 'all')
  const merged = mergeSearchHits(local, DB_ROWS, 'perlica', 'all')
  assert.equal(merged.filter((h) => h.caseId === 'item:42').length, 1)
  assert.equal(merged.some((h) => h.caseId === 'item:77'), true)

  const casesOnly = mergeSearchHits(local, DB_ROWS, 'perlica', 'cases')
  assert.equal(casesOnly.some((h) => h.source === 'row'), false)
})
