import assert from 'node:assert/strict'
import test from 'node:test'
import { listVideoResumes, matchingVideoResume, saveVideoResume } from './videoResume.ts'

test('video switches keep separate checkpoints and reject stale metadata and near-end positions', () => {
  const records = new Map<string, string>()
  const store = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key)
  } as unknown as Storage

  assert.ok(saveVideoResume('A', 12.25, 100, 1200, store))
  assert.ok(saveVideoResume('B', 30, 80, 2600, store))
  assert.equal(saveVideoResume('A', 0, NaN, 1200, store), false)
  const all = listVideoResumes(store)
  assert.equal(matchingVideoResume(all.A, 1200, 100)?.seconds, 12.25)
  assert.equal(matchingVideoResume(all.A, 1201, 100), null)
  assert.equal(matchingVideoResume(all.A, 1200, 85), null)
  assert.equal(matchingVideoResume(all.A, 1200, 0), null)
  assert.equal(saveVideoResume('B', 79.9, 80, 2600, store), false)
  assert.deepEqual(Object.keys(listVideoResumes(store)), ['A'])
})
