import assert from 'node:assert/strict'
import test from 'node:test'
import type { CaseSummary } from '../../shared/ipc.ts'
import { filterAndSortCases, toArchiveNode } from './caseAdapter.ts'
import { gridMetrics, visibleRange } from './gridPagination.ts'
import { atlasSize, assignCoverAtlasTiles, resolveSharpTilePx } from './stage3d/coverAtlas.ts'
import { shelfWindow, WINDOW_CAPACITY, SLOTS_PER_SHELF } from './stage3d/packCases.ts'

const makeCase = (n: number): CaseSummary => ({
  title: 'Series ' + n, archiveNo: 'ARC-' + n, caseId: 'item:' + n,
  artist: 'Anna', online: true, kind: 'photo', itemCount: 1, pickedCount: 0,
  coverUrl: '/thumb/' + n
})

test('natural ordering and multilingual queries work across number widths and fields', () => {
  const rows = [65536, 9999, 990].map(makeCase)
  assert.deepEqual(filterAndSortCases(rows, 'all', 'archiveNo').map(c => c.caseId),
    ['item:990', 'item:9999', 'item:65536'])
  assert.deepEqual(filterAndSortCases(rows, 'all', 'title', '照片 anNA 655'), [rows[0]])
  assert.equal(toArchiveNode(rows[0], 'zh').originLabel, '单项')
  assert.equal(toArchiveNode(rows[0], 'zh').kindLabel, '照片')
})

test('64K archive windows never reuse tiles for unrelated images or lose addressing', () => {
  for (const index of [0, 35, 71, 72, 125, 32000, 65535]) {
    const { start, end, firstShelf } = shelfWindow(65536, index)
    assert.ok(start <= index && index < end)
    assert.equal(start, firstShelf * SLOTS_PER_SHELF)
    assert.ok(end - start <= WINDOW_CAPACITY)
    const list = Array.from({ length: end - start }, (_, i) => makeCase(start + i))
    const { caseTileMap } = assignCoverAtlasTiles(list)
    assert.equal(new Set(caseTileMap.values()).size, list.length)
    assert.equal(caseTileMap.get('item:' + index), index - start)
  }
  assert.deepEqual(atlasSize(1), { cols: 1, rows: 1 })
  assert.deepEqual(atlasSize(72), { cols: 9, rows: 8 })
  assert.ok(resolveSharpTilePx(2048) * 10 <= 2048)
})

test('virtual lists keep total height, keyboard stride and the final item accessible', () => {
  for (const width of [510, 724, 1200]) {
    const { columns, pitch } = gridMetrics(width, 'auto')
    for (const n of [0, 1, 137, 65536]) {
      const bottom = visibleRange(n, 1e8, 560, pitch, columns)
      assert.equal(bottom.end, n)
      assert.equal(bottom.start % columns, 0)
      assert.equal(bottom.before + Math.ceil((n - bottom.start) / columns) * pitch, Math.ceil(n / columns) * pitch)
      assert.equal(bottom.after, 0)
    }
  }
  assert.equal(gridMetrics(724, 'auto').columns, 3)
  assert.ok(visibleRange(65536, 2440000, 680, 38).end - visibleRange(65536, 2440000, 680, 38).start < 30)
})
