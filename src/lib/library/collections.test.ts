import { test } from 'node:test'
import assert from 'node:assert/strict'
import { libraryError } from './libraryError.ts'

import {
  groupManifestByMedia,
  isEditableCustomCaseId,
  isFolderCaseId,
  pinItemAsCover,
  reorderIds,
  summarizeManifest
} from './collections.ts'

test('library errors preserve file paths and translate only known messages', () => {
  const message = '所选媒体已不在库中'
  assert.equal(libraryError(message, 'zh'), message)
  assert.equal(libraryError(message, 'en'), 'The selected media is no longer in the library.')
  assert.equal(libraryError('Error: 文件当前离线或所在卷已断开', 'en'), 'The file is offline or its drive is disconnected.')
  assert.equal(libraryError('家庭相册/路径.jpg', 'en'), '家庭相册/路径.jpg')
  assert.match(libraryError('移入回收站失败 (code=7)', 'en'), /Recycle Bin \(code 7\)/)
})

test('collection case ID classifiers distinguish custom cases, picked set, folders, and items', () => {
  assert.equal(isEditableCustomCaseId('2'), true)
  assert.equal(isEditableCustomCaseId('42'), true)
  assert.equal(isEditableCustomCaseId('1'), false)
  assert.equal(isEditableCustomCaseId('dir:1:OST/Album'), false)
  assert.equal(isEditableCustomCaseId('item:99'), false)
  assert.equal(isEditableCustomCaseId(null), false)

  assert.equal(isFolderCaseId('dir:1:OST/Album'), true)
  assert.equal(isFolderCaseId('2'), false)
})

test('summarizeManifest infers mixed kind, soundtrack readiness, and cover priority cleanly', () => {
  const kinds = {
    '10': 'audio',
    '11': 'photo',
    '12': 'video',
    '13': 'photo'
  }
  const mixed = summarizeManifest(['10', '12', '11', '13'], kinds)
  assert.equal(mixed.total, 4)
  assert.equal(mixed.photoCount, 2)
  assert.equal(mixed.audioCount, 1)
  assert.equal(mixed.videoCount, 1)
  assert.equal(mixed.inferredKind, 'mixed')
  assert.equal(mixed.soundtrackReady, true)
  assert.equal(mixed.coverItemId, '11')

  const audioOnly = summarizeManifest(['10'], kinds)
  assert.equal(audioOnly.inferredKind, 'audio')
  assert.equal(audioOnly.soundtrackReady, false)
  assert.equal(audioOnly.coverItemId, '10')

  const empty = summarizeManifest([], kinds)
  assert.equal(empty.inferredKind, 'empty')
  assert.equal(empty.coverItemId, null)
})

test('reorderIds, pinItemAsCover, and groupManifestByMedia preserve items without mutation', () => {
  const orig = ['a1', 'p1', 'v1', 'p2', 'a2']
  const kinds = {
    a1: 'audio',
    p1: 'photo',
    v1: 'video',
    p2: 'photo',
    a2: 'audio'
  }

  assert.deepEqual(reorderIds(orig, 3, 1), ['a1', 'p2', 'p1', 'v1', 'a2'])
  assert.deepEqual(reorderIds(orig, -1, 2), orig)
  assert.deepEqual(pinItemAsCover(orig, 'p2'), ['p2', 'a1', 'p1', 'v1', 'a2'])
  assert.deepEqual(groupManifestByMedia(orig, kinds), ['p1', 'p2', 'v1', 'a1', 'a2'])
  // Original array stayed untouched
  assert.deepEqual(orig, ['a1', 'p1', 'v1', 'p2', 'a2'])
})
