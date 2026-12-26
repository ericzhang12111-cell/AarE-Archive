import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { PlayheadClock, acceptEpoch, advancePlayheadUs, formatTimeUs } from './clock.ts'
import { INF_CENTRELINE, MOBIUS_MODEL, spawnOrUpdatePulses } from './ringMath.ts'
import { loadAudioVolumeState, loadPreferredOutputDeviceId, saveAudioVolumeState, savePreferredOutputDeviceId } from './audioController.ts'
import {
  clearManualLrc,
  decodeLrcBytes,
  findActiveLyricIndex,
  lyricSeekUs,
  loadManualLrc,
  parseLrc,
  saveManualLrc
} from './lyrics.ts'
import { buildSyntheticWaveform, resampleWaveform } from './waveform.ts'
import {
  appendUniqueSlices,
  buildShuffledQueue,
  cycleRepeatMode,
  audioStateLabel,
  formatReplayGainLabel,
  insertNextSlices,
  loadPlaybackPrefs,
  removeQueueItem,
  reorderQueue,
  savePlaybackPrefs
} from './queueModes.ts'
import {
  SIGNAL_LOOK_PRESET_LIST,
  applySignalLookPreset,
  createDefaultSignalRenderConfig,
  loadSignalRenderConfig,
  sanitizeSignalRenderConfig,
  saveSignalRenderConfig
} from './signalRenderConfig.ts'

test('PlayheadClock enforces queueEpoch and smooth monotonic playhead progress', () => {
  assert.equal(acceptEpoch(1, 2), false)
  assert.equal(acceptEpoch(2, 2), true)
  assert.equal(advancePlayheadUs(1_000_000, 1_100_000, 0.05, true) >= 1_000_000, true)
  assert.equal(formatTimeUs(65_000_000), '01:05')

  const clock = new PlayheadClock()
  clock.syncState({
    queueEpoch: 3,
    currentItemId: 'trk-1',
    state: 'playing',
    positionUs: 2_000_000,
    durationUs: 10_000_000,
    message: null
  })
  assert.equal(clock.currentUs(), 2_000_000)

  // Stale epoch telemetry frame must be ignored
  assert.equal(
    clock.updateFromTelemetry({
      queueEpoch: 2,
      currentItemId: 'trk-0',
      presentationTimeUs: 500_000,
      bands: [],
      peak: 0,
      rms: 0,
      correlation: 1,
      bass: 0,
      scope: null
    }),
    false
  )
  assert.equal(clock.currentUs(), 2_000_000)

  // Current epoch advances cleanly
  assert.equal(
    clock.updateFromTelemetry({
      queueEpoch: 3,
      currentItemId: 'trk-1',
      presentationTimeUs: 2_120_000,
      bands: [],
      peak: 0.4,
      rms: 0.2,
      correlation: 0.9,
      bass: 0.3,
      scope: null
    }),
    true
  )
  clock.sampleAt(100)
  const next = clock.sampleAt(150)
  assert.ok(next > 2_000_000 && next <= 2_120_000)
})

test('Mobius ring model forms seamless closed centerline and freezes pulses when paused', () => {
  assert.equal(INF_CENTRELINE.length, 720)
  assert.equal(MOBIUS_MODEL.ribbon.length, 360)
  assert.equal(MOBIUS_MODEL.fiber.length, 720)

  const cool = { value: 0 }
  const active = spawnOrUpdatePulses([], 0.016, true, 0.6, 0.2, cool, () => 0.4)
  assert.ok(active.length >= 1)

  const frozen = spawnOrUpdatePulses(active, 0.5, false, 0.8, 0.5, cool, () => 0.4)
  assert.deepEqual(frozen, active)
})

test('Signal 3D render config validates presets, clamps post-processing parameters, and round-trips storage', () => {
  assert.equal(SIGNAL_LOOK_PRESET_LIST.length, 3)
  const def = createDefaultSignalRenderConfig()
  assert.equal(def.preset, 'studio')
  assert.equal(def.bloomEnabled, true)

  const cinema = applySignalLookPreset(def, 'cinema')
  assert.equal(cinema.preset, 'cinema')
  assert.ok(cinema.bloomStrength > def.bloomStrength)
  assert.ok(cinema.inlayGlow > def.inlayGlow)

  const clinical = applySignalLookPreset(cinema, 'clinical')
  assert.equal(clinical.preset, 'clinical')
  assert.equal(clinical.vignette, 0)

  const clamped = sanitizeSignalRenderConfig({
    preset: 'custom',
    motion: 'orbit',
    exposure: 99,
    bloomEnabled: false,
    bloomStrength: -5,
    bloomThreshold: 9,
    bloomRadius: 9,
    contrast: 0.1,
    vignette: 5,
    envIntensity: 9,
    lightIntensity: -2,
    inlayGlow: 10,
    glassClarity: -1
  })
  assert.equal(clamped.motion, 'orbit')
  assert.equal(clamped.exposure, 1.65)
  assert.equal(clamped.bloomEnabled, false)
  assert.equal(clamped.bloomStrength, 0)
  assert.equal(clamped.bloomThreshold, 1.8)
  assert.equal(clamped.bloomRadius, 1.0)
  assert.equal(clamped.contrast, 0.85)
  assert.equal(clamped.vignette, 0.55)
  assert.equal(clamped.envIntensity, 2.2)
  assert.equal(clamped.lightIntensity, 0.4)
  assert.equal(clamped.inlayGlow, 2.6)
  assert.equal(clamped.glassClarity, 0.2)

  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }
  saveSignalRenderConfig(clamped, store)
  const restored = loadSignalRenderConfig(store)
  assert.deepEqual(restored, clamped)
})

test('Blender-exported ring-fiber3d.json contains continuous 720-sample 2-lap 3D coordinates', () => {
  const fiberUrl = new URL('./assets/ring-fiber3d.json', import.meta.url)
  const parsed = JSON.parse(readFileSync(fiberUrl, 'utf-8')) as {
    count: number
    worldWidth: number
    points: number[]
    normals: number[]
    sides: number[]
  }
  assert.equal(parsed.count, 720)
  assert.equal(parsed.points.length, 2160)
  assert.equal(parsed.normals.length, 2160)
  assert.equal(parsed.sides.length, 2160)
  assert.ok(parsed.worldWidth > 5.0 && parsed.worldWidth < 6.0)
  assert.ok(parsed.points.every((n) => Number.isFinite(n)))
  // Verify smooth closure between last sample and first sample across the 2-lap curve
  const dx = parsed.points[0] - parsed.points[(parsed.count - 1) * 3]
  const dy = parsed.points[1] - parsed.points[(parsed.count - 1) * 3 + 1]
  const dz = parsed.points[2] - parsed.points[(parsed.count - 1) * 3 + 2]
  assert.ok(Math.hypot(dx, dy, dz) < 0.08)
})

test('Mobius GLB exists as valid binary glTF and legacy signal subject & audio volume persist cleanly', () => {
  const mobiusBytes = readFileSync(new URL('./assets/mobius-ring.glb', import.meta.url))
  assert.ok(mobiusBytes.byteLength > 100_000)
  assert.equal(mobiusBytes.readUInt32LE(0), 0x46546c67) // "glTF" magic

  const legacyCfg = sanitizeSignalRenderConfig({ subject: 'dragon', preset: 'cinema' })
  assert.equal(legacyCfg.subject, 'mobius')
  assert.equal(applySignalLookPreset(legacyCfg, 'studio').subject, 'mobius')

  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }
  const savedVol = saveAudioVolumeState({ volume: 1.5, muted: true }, store)
  assert.deepEqual(savedVol, { volume: 1, muted: true })
  assert.deepEqual(loadAudioVolumeState(store), { volume: 1, muted: true })
})

test('line seek and active lyric agree for both signs of manual delay and the LRC file offset', () => {
  const { lines, offsetMs } = parseLrc('[offset:+200]\n[00:05.00]A\n[00:08.00]B')
  for (const delay of [-100, 0, 300]) {
    const target = lyricSeekUs(8_000_000, delay, offsetMs)
    assert.equal(target, 7_800_000 + delay * 1000)
    assert.equal(findActiveLyricIndex(lines, target - 1, -delay, offsetMs), 0)
    assert.equal(findActiveLyricIndex(lines, target, -delay, offsetMs), 1)
  }
  assert.equal(lyricSeekUs(0, -100, 200), 0)
  assert.equal(lyricSeekUs(8_000_000, 300, 200, 8_000_000), 8_000_000)
})

test('parseLrc supports multi-timestamp lines, offset tag, enhanced word tags, bilingual lines, and plain fallback', () => {
  const raw = [
    '[ti:Starfall Over Rhine]',
    '[ar:AarE Bench]',
    '[offset:+200]',
    '[00:05.00]<00:05.10>First <00:05.40>line',
    '[00:05.00]第一行翻译',
    '[00:10.50][00:25.000]Repeated chorus',
    '[00:15.2]',
    '[00:18:10]Final bar'
  ].join('\n')

  const parsed = parseLrc(raw)
  assert.equal(parsed.synced, true)
  assert.equal(parsed.offsetMs, 200)
  assert.equal(parsed.meta.title, 'Starfall Over Rhine')
  assert.equal(parsed.meta.artist, 'AarE Bench')
  assert.equal(parsed.lines.length, 5)
  assert.deepEqual(parsed.lines[0], {
    id: 0,
    timeUs: 5_000_000,
    text: 'First line',
    translation: '第一行翻译'
  })
  assert.equal(parsed.lines[1].timeUs, 10_500_000)
  assert.equal(parsed.lines[1].text, 'Repeated chorus')
  assert.equal(parsed.lines[2].timeUs, 15_200_000)
  assert.equal(parsed.lines[2].text, '')
  assert.equal(parsed.lines[3].timeUs, 18_100_000)
  assert.equal(parsed.lines[4].timeUs, 25_000_000)
  assert.equal(parsed.lines[4].text, 'Repeated chorus')

  assert.equal(findActiveLyricIndex(parsed.lines, 4_000_000, 0, 200), -1)
  assert.equal(findActiveLyricIndex(parsed.lines, 4_800_000, 0, 200), 0)
  assert.equal(findActiveLyricIndex(parsed.lines, 18_000_000, 200, 0), 3)

  const unsynced = parseLrc('Line A\nLine B\n')
  assert.equal(unsynced.synced, false)
  assert.equal(unsynced.lines.length, 2)
  assert.equal(findActiveLyricIndex(unsynced.lines, 5_000_000), -1)
})

test('decodeLrcBytes handles UTF-8 BOM, UTF-16LE/BE, GBK, Shift-JIS and manual LRC / output device storage', () => {
  const utf8Bom = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('[00:01.00]星落', 'utf8')])
  assert.equal(decodeLrcBytes(utf8Bom), '[00:01.00]星落')

  const u16le = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00])
  assert.equal(decodeLrcBytes(u16le), 'AB')

  const u16be = new Uint8Array([0xfe, 0xff, 0x00, 0x58, 0x00, 0x59])
  assert.equal(decodeLrcBytes(u16be), 'XY')

  const gbk = new Uint8Array([0xd6, 0xdc, 0xbd, 0xdc, 0xc2, 0xd7])
  assert.equal(decodeLrcBytes(gbk), '周杰伦')

  const sjis = new Uint8Array([0x96, 0xe9, 0x96, 0xbe, 0x82, 0xaf, 0x82, 0xcc, 0x89, 0xcc])
  assert.equal(decodeLrcBytes(sjis), '夜明けの歌')

  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  }

  saveManualLrc('trk-1', '[00:01.00]Manual', 'manual.lrc', store)
  assert.equal(loadManualLrc('trk-1', store)?.fileName, 'manual.lrc')
  clearManualLrc('trk-1', store)
  assert.equal(loadManualLrc('trk-1', store), null)

  savePreferredOutputDeviceId('fiio-k7', store)
  assert.equal(loadPreferredOutputDeviceId(store), 'fiio-k7')
  savePreferredOutputDeviceId(null, store)
  assert.equal(loadPreferredOutputDeviceId(store), null)
})

test('waveform resampling and synthetic fallback keep normalized amplitude invariants', () => {
  const synth = buildSyntheticWaveform('sig-01', 200)
  assert.equal(synth.peaks.length, 200)
  assert.equal(synth.rms.length, 200)
  assert.ok(synth.peaks.every((p, i) => p >= 0 && p <= 1 && synth.rms[i] >= 0 && synth.rms[i] <= p + 1e-6))

  const down = resampleWaveform(synth.peaks, 96)
  assert.equal(down.length, 96)
  assert.ok(down.every((v) => v >= 0 && v <= 1))

  const empty = resampleWaveform([], 48)
  assert.equal(empty.length, 48)
  assert.ok(empty.every((v) => v > 0))
})

test('queueModes handles repeat cycle, anchored shuffle, live queue mutations, ReplayGain labels, and prefs persistence', () => {
  assert.equal(cycleRepeatMode('off'), 'all')
  assert.equal(cycleRepeatMode('all'), 'one')
  assert.equal(cycleRepeatMode('one'), 'off')

  const base = ['a', 'b', 'c', 'd'].map((id) => ({
    itemId: id,
    assetPath: `${id}.flac`,
    startTicks: 0,
    endTicks: null,
    timebaseDen: 75,
    replayGainTrackDb: id === 'b' ? -6.34 : undefined,
    replayGainAlbumDb: -4.2
  }))
  const shuffled = buildShuffledQueue(base, 'c', () => 0.1)
  assert.equal(shuffled.length, 4)
  assert.equal(shuffled[0].itemId, 'c')
  assert.deepEqual([...shuffled.map((s) => s.itemId)].sort(), ['a', 'b', 'c', 'd'])

  const moved = reorderQueue(base, 0, 2)
  assert.deepEqual(moved.map((s) => s.itemId), ['b', 'c', 'a', 'd'])
  const removed = removeQueueItem(moved, 1)
  assert.deepEqual(removed.map((s) => s.itemId), ['b', 'a', 'd'])
  const appended = appendUniqueSlices(removed, [base[0], { ...base[2], itemId: 'e' }])
  assert.deepEqual(appended.map((s) => s.itemId), ['b', 'a', 'd', 'e'])
  const inserted = insertNextSlices(removed, 0, [{ ...base[2], itemId: 'x' }])
  assert.deepEqual(inserted.map((s) => s.itemId), ['b', 'x', 'a', 'd'])

  assert.equal(formatReplayGainLabel(base[1], 'off'), 'OFF')
  assert.equal(formatReplayGainLabel(base[1], 'track'), '-6.3 dB')
  assert.equal(formatReplayGainLabel(base[0], 'album'), '-4.2 dB')
  assert.equal(formatReplayGainLabel(null, 'track', 'zh'), '无曲目')
  assert.equal(formatReplayGainLabel(base[1], 'track', 'zh'), '-6.3 dB')
  assert.equal(audioStateLabel('playing', 'zh'), '播放中')
  assert.equal(audioStateLabel('playing', 'en', 'LIVE STREAM'), 'LIVE STREAM')
  assert.equal(audioStateLabel('paused', 'en'), 'PAUSED')

  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }
  const saved = savePlaybackPrefs({ repeatMode: 'one', shuffle: true, replayGainMode: 'album' }, store)
  assert.deepEqual(saved, { repeatMode: 'one', shuffle: true, replayGainMode: 'album' })
  assert.deepEqual(loadPlaybackPrefs(store), saved)
})
