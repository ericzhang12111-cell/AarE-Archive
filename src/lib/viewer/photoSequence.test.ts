import { strict as assert } from 'node:assert'
import test from 'node:test'
import type { CaseDetail, CaseSummary } from '../../shared/ipc.ts'
import { createPhotoSequence, matchesSequencePhoto } from './photoSequence.ts'

function photo(id: number): CaseSummary {
  return {
    caseId: 'item:' + id, title: 'Study ' + id, archiveNo: String(id),
    kind: 'photo', coverUrl: 'http://rhine-media.localhost/thumb/cover-' + id + '?w=960',
    itemCount: 1, pickedCount: 0, online: true
  }
}

test('file-mode filmstrip keeps the filtered order without granting other originals', () => {
  const selection = [
    photo(9), { ...photo(8), online: false }, { ...photo(7), kind: 'video' as const },
    { ...photo(6), caseId: 'dir:6' }, { ...photo(4), pickedCount: 1 }, photo(2)
  ]
  const sequence = createPhotoSequence(selection, 'item:4')
  assert.ok(sequence)
  assert.deepEqual(sequence.rows.map(r => r.itemId), ['9', '4', '2'])
  assert.equal(sequence.index, 1)
  assert.equal(sequence.rows[1].picked, true)
  assert.equal(sequence.rows[1].thumbUrl, 'http://rhine-media.localhost/thumb/cover-4?w=360')
  assert.ok(sequence.rows.every(r => !r.url))
  assert.equal(createPhotoSequence(selection, 'dir:6'), null)
  assert.equal(createPhotoSequence(selection, 'item:8'), null)
  assert.equal(createPhotoSequence([photo(9)], 'item:9'), null)
})

test('a stale, offline or mismatched result cannot replace the open photo', () => {
  const source: CaseDetail = {
    summary: photo(4), itemIds: ['4'], audioSlices: [],
    visualItems: [{ itemId: '4', online: true, title: 'Study 4', kind: 'photo', url: 'rhine-media://localhost/original' }]
  }
  assert.ok(matchesSequencePhoto(source, '4'))
  assert.ok(!matchesSequencePhoto(source, '7'))
  assert.ok(!matchesSequencePhoto({ ...source, summary: photo(6) }, '4'))
  assert.ok(!matchesSequencePhoto({ ...source, visualItems: [] }, '4'))
  assert.ok(!matchesSequencePhoto({ ...source, visualItems: [{ ...source.visualItems[0], online: false }] }, '4'))
})
