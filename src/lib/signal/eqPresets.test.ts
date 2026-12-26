import { test } from 'node:test'
import assert from 'node:assert/strict'

import type { PlaybackSlice } from '../../shared/ipc.ts'
import { applyEqPreset, buildM3u8Playlist, sanitizeAudioEqConfig } from './eqPresets.ts'

test('sanitizeAudioEqConfig clamps bands and resolves matching preset', () => {
  const clamped = sanitizeAudioEqConfig({
    enabled: true,
    bandsDb: [99, -99, 0, 2.0, 3.0]
  })
  assert.equal(clamped.enabled, true)
  assert.deepEqual(clamped.bandsDb, [12, -12, 0, 2, 3])
  assert.equal(clamped.preset, 'custom')

  const studio = applyEqPreset('studio', true)
  assert.equal(sanitizeAudioEqConfig(studio).preset, 'studio')
})

test('buildM3u8Playlist formats EXTM3U with duration, artist-title, and paths', () => {
  const slices: PlaybackSlice[] = [
    {
      itemId: '10',
      assetPath: 'D:\\Music\\01.flac',
      startTicks: 0,
      endTicks: null,
      timebaseDen: 1_000_000,
      title: 'Cleanroom Pulse',
      artist: 'AarE Lab',
      durationUs: 185_400_000
    }
  ]
  const m3u = buildM3u8Playlist('Test Suite', slices)
  assert.match(m3u, /^#EXTM3U\n#PLAYLIST:Test Suite\n#EXTINF:185,AarE Lab - Cleanroom Pulse\n/)
  assert.ok(m3u.includes('D:\\Music\\01.flac'))
})
