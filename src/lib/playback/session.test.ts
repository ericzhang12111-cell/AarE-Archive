import test from 'node:test'
import assert from 'node:assert/strict'
import { PlaybackSession, contextWindow, photoReturnIndex, type Bookmark } from './session.ts'
import {
  clampVideoTime,
  computeBufferedPercent,
  formatResolutionLabel,
  formatVideoTime,
  formatVideoTimecode,
  nextPlaybackRate,
  snapMeasuredFps,
  stepFrameTime,
  stepPlaybackRate
} from './videoControls.ts'
import {
  decodeSubtitleBytes,
  findActiveCues,
  parseAss,
  parseSrt,
  parseVtt
} from './subtitles.ts'
import {
  clearVideoResume,
  formatResumePct,
  loadVideoAutoNext,
  loadVideoResume,
  saveVideoAutoNext,
  saveVideoResume
} from './videoResume.ts'
import type { AudioStateEvent, CaseDetail } from '../../shared/ipc.ts'

const album: CaseDetail = {
  summary: { caseId: '4', title: 'A', archiveNo: 'RH-4', kind: 'mixed', itemCount: 5, pickedCount: 1, online: true },
  itemIds: ['8', '7', '2', '9', '1'],
  audioSlices: ['8', '9'].map(itemId => ({ itemId, assetPath: itemId + '.wav', startTicks: 0, endTicks: null, timebaseDen: 1000000 })),
  visualItems: [
    { itemId: '7', title: 'one', url: 'a', online: true, kind: 'photo' },
    { itemId: '2', title: 'two', url: 'b', online: true, kind: 'photo' },
    { itemId: '1', title: 'mv', url: 'c', online: true, kind: 'video' },
  ]
}

function fixture() {
  let epoch = 0, current = '', positionUs = 0
  const saved: Bookmark[] = []
  const calls: string[] = []
  const states: AudioStateEvent[] = []
  function emit(state: AudioStateEvent['state']) {
    session.receive({ queueEpoch: epoch, currentItemId: current, positionUs, state })
  }
  const session = new PlaybackSession({
    async loadAudioQueue(items, index, autoplay, us) {
      epoch++
      current = items[index]?.itemId ?? ''
      positionUs = us ?? 0
      calls.push('load ' + current)
      emit(!current ? 'idle' : autoplay ? 'playing' : 'paused')
      return epoch
    },
    async updateAudioQueue(items, currentIndex) {
      current = items[currentIndex]?.itemId ?? ''
      calls.push('update ' + current + ':' + items.map((s) => s.itemId).join(','))
    },
    async playAudio() { calls.push('play'); emit('playing') },
    async pauseAudio() { calls.push('pause'); setTimeout(() => emit('paused'), 5) },
    async seekAudio(us) { positionUs = us; calls.push('seek'); emit('paused') }
  }, s => states.push(s), async bookmark => { saved.push(bookmark) }, e => { throw e })
  return { calls, states, session, saved, emit }
}

test('MV waits for pause confirmation and restores the same queue once', async () => {
  const { calls, states, session } = fixture()
  await session.load(album, 0)
  await session.enterVideo()
  assert.equal(states.at(-1)?.state, 'paused')
  await Promise.all([session.leaveVideo(), session.leaveVideo()])
  assert.deepEqual(calls, ['load 8', 'pause', 'play'])
})

test('already paused, manually changed queue and manual seek never auto-resume', async () => {
  const { calls, session } = fixture()
  await session.load(album, 0, false, 600)
  await session.enterVideo()
  await session.leaveVideo()
  await session.control('play')
  await session.enterVideo()
  await session.load(album, 1, false)
  await session.leaveVideo()
  await session.control('play')
  await session.enterVideo()
  await session.control('seek', 555)
  await session.leaveVideo()
  assert.deepEqual(calls, ['load 8', 'play', 'pause', 'load 9', 'play', 'pause', 'seek'])
})

test('stale events cannot overwrite a new bookmark, end resets position', async () => {
  const { saved, session, emit } = fixture()
  await session.load(album, 0)
  await session.load(album, 1, false, 5870000)
  session.receive({ state: 'playing', queueEpoch: 1, currentItemId: '8', positionUs: 42 })
  await session.checkpoint()
  assert.deepEqual(saved.at(-1), { caseId: '4', itemId: '9', positionUs: 5870000 })
  emit('ended')
  await session.checkpoint()
  assert.equal(saved.at(-1)?.positionUs, 0)
})

test('return to the last photo by ID, never to an MV or a removed page', () => {
  assert.equal(photoReturnIndex(album.visualItems, '2'), 1)
  assert.equal(photoReturnIndex(album.visualItems, '1'), -1)
  assert.equal(photoReturnIndex(album.visualItems, '404'), -1)
})

test('edits update the queue by stable ID and forget removed tracks without rewriting their bookmark', async () => {
  const { session, calls, states, saved } = fixture()
  await session.load(album, 0, false, 789000)
  await session.reconcile('4', { ...album, audioSlices: [...album.audioSlices].reverse() })
  assert.equal(states.at(-1)?.positionUs, 789000)
  assert.equal(states.at(-1)?.currentItemId, '8')
  await session.reconcile('4', { ...album, audioSlices: album.audioSlices.slice(1) })
  await session.checkpoint()
  assert.equal(states.at(-1)?.state, 'idle')
  assert.deepEqual(calls, ['load 8', 'load 8', 'load '])
  assert.equal(saved.length, 2)
})

test('large and duplicate contexts always include the explicitly selected track', () => {
  const ids = Array.from({length: 500}, (_, i) => i + 1)
  assert.equal(contextWindow(501, ids)[0], 501)
  assert.deepEqual(contextWindow(500, ids), ids.slice(-200))
  assert.equal(contextWindow(301, ids)[100], 301)
  assert.deepEqual(contextWindow(2, [1, -1, 1, 2, 3, NaN]), [1, 2, 3])
})

test('context playback survives refresh and never checkpoints a synthetic case', async () => {
  const { session, calls, saved } = fixture()
  const context = { ...album, summary: { ...album.summary, caseId: 'ctx:8' } }
  await session.load(context, 0)
  await session.reconcile('ctx:8', null)
  await session.checkpoint()
  assert.deepEqual(calls, ['load 8'])
  assert.deepEqual(saved, [])
})

test('refresh preserves shuffle, reorders and appended tracks without invalid case bookmarks', async () => {
  const { session, calls, saved } = fixture()
  const shuffled = { ...album, audioSlices: [...album.audioSlices].reverse() }
  await session.load(shuffled, 0, true, 0, true)
  await session.reconcile('4', album)
  const extra = { ...album.audioSlices[0], itemId: '55', assetPath: 'extra.wav' }
  const live = { ...album, audioSlices: [extra, shuffled.audioSlices[0]] }
  await session.updateQueue(live, 1)
  await session.reconcile('4', album)
  session.receive({ state: 'playing', queueEpoch: 1, currentItemId: '55', positionUs: 42 })
  await session.checkpoint()
  assert.deepEqual(calls, ['load 9', 'update 9:55,9'])
  assert.ok(saved.length > 0 && saved.every(b => b.itemId === '9'))
})

test('videoControls formats timecodes, clamps seeks, steps playback rates, and computes buffering', () => {
  assert.equal(formatVideoTime(0), '00:00')
  assert.equal(formatVideoTime(75.9), '01:15')
  assert.equal(formatVideoTime(3665), '01:01:05')
  assert.equal(formatVideoTime(-5), '00:00')
  assert.equal(formatVideoTime(Number.NaN), '00:00')

  assert.equal(clampVideoTime(-3, 120), 0)
  assert.equal(clampVideoTime(150, 120), 120)
  assert.equal(clampVideoTime(42, 0), 42)

  assert.equal(nextPlaybackRate(1), 1.25)
  assert.equal(nextPlaybackRate(2), 0.5)
  assert.equal(stepPlaybackRate(1, 1), 1.25)
  assert.equal(stepPlaybackRate(0.5, -1), 0.5)

  assert.equal(computeBufferedPercent([], 10, 100), 0)
  assert.equal(computeBufferedPercent([[0, 24], [40, 80]], 12, 100), 24)

  assert.equal(formatResolutionLabel(3840, 2160), '3840×2160 · 4K')
  assert.equal(formatResolutionLabel(1920, 1080), '1920×1080 · FHD')
  assert.equal(formatResolutionLabel(0, 0), '—')
})

test('updateQueue updates live queue seamlessly without reloading when active track matches', async () => {
  const { session, calls, states } = fixture()
  await session.load(album, 0, true)
  const extraSlice = { itemId: '10', assetPath: '10.wav', startTicks: 0, endTicks: null, timebaseDen: 1000000 }
  const reorderedAlbum: CaseDetail = {
    ...album,
    audioSlices: [extraSlice, album.audioSlices[0], album.audioSlices[1]]
  }
  await session.updateQueue(reorderedAlbum, 1)
  assert.deepEqual(calls, ['load 8', 'update 8:10,8,9'])
  assert.equal(states.at(-1)?.state, 'playing')
})

test('subtitles parse SRT/VTT/ASS, decode GBK bytes, and look up cues with timing offset', () => {
  const srt = parseSrt('1\n00:00:01,500 --> 00:00:04,000\n<i>Line One</i>\nLine Two\n')
  assert.equal(srt.length, 1)
  assert.equal(srt[0].text, 'Line One\nLine Two')
  assert.equal(srt[0].startSec, 1.5)

  const ass = parseAss(
    '[Script Info]\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
      'Dialogue: 0,0:00:02.00,0:00:06.00,Default,,0,0,0,,{\\an8}First\\NSecond, with comma\n'
  )
  assert.equal(ass.length, 1)
  assert.equal(ass[0].text, 'First\nSecond, with comma')

  const vtt = parseVtt('WEBVTT\n\n00:01.000 --> 00:03.000 align:start\nHello VTT\n')
  assert.equal(vtt.length, 1)
  assert.equal(vtt[0].text, 'Hello VTT')

  const active = findActiveCues(ass, 1.5, 0.6) // 2.1s hits [2.0, 6.0]
  assert.equal(active.length, 1)
  assert.equal(findActiveCues(ass, 1.0, 0).length, 0)

  // GBK bytes for "终末地"
  const decoded = decodeSubtitleBytes(new Uint8Array([0xd6, 0xd5, 0xc4, 0xa9, 0xb5, 0xd8]))
  assert.equal(decoded, '终末地')
})

test('videoResume persists checkpoints, rejects tails/byte mismatch, and videoControls steps frames accurately', () => {
  const mem = new Map<string, string>()
  const store = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  } as unknown as Storage

  assert.equal(saveVideoResume('vid-1', 0.4, 120, 1000, store), false)
  assert.equal(saveVideoResume('vid-1', 117, 120, 1000, store), false)
  assert.equal(saveVideoResume('vid-1', 45.5, 120, 1000, store), true)

  const loaded = loadVideoResume('vid-1', 1000, store)
  assert.ok(loaded)
  assert.equal(loaded.seconds, 45.5)
  assert.equal(formatResumePct(loaded), 38)
  assert.equal(loadVideoResume('vid-1', 9999, store), null)

  clearVideoResume('vid-1', store)
  assert.equal(loadVideoResume('vid-1', 1000, store), null)

  assert.equal(loadVideoAutoNext(store), true)
  saveVideoAutoNext(false, store)
  assert.equal(loadVideoAutoNext(store), false)

  assert.equal(snapMeasuredFps(23.95), 23.976)
  assert.equal(snapMeasuredFps(59.9), 59.94)
  assert.ok(Math.abs(stepFrameTime(1.0, 1, 24, 10) - (1 + 1 / 24)) < 1e-6)
  assert.equal(formatVideoTimecode(65.5, 24), '01:05:12')
})
