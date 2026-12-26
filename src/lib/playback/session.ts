import type { AudioStateEvent, AudioTelemetryFrame, CaseDetail, PlaybackSlice } from '../../shared/ipc.ts'

type Engine = {
  loadAudioQueue: (items: PlaybackSlice[], index: number, autoplay: boolean, us?: number) => Promise<number>
  updateAudioQueue?: (items: PlaybackSlice[], currentIndex: number) => Promise<void>
  playAudio: () => Promise<void>
  pauseAudio: () => Promise<void>
  seekAudio: (us: number) => Promise<void>
}

export type Bookmark = { caseId: string; itemId: string; positionUs: number }
type Listener = (state: AudioStateEvent, album: CaseDetail | null) => void

// Match library_get_audio_slices' request cap without ever dropping the clicked track.
export function contextWindow(itemId: number, candidates: number[] = []) {
  const ids = Array.from(new Set(candidates.filter(id => Number.isSafeInteger(id) && id > 0)))
  const index = ids.indexOf(itemId)
  if (index < 0) return [itemId]
  const start = Math.max(0, Math.min(ids.length - 200, index - 100))
  return ids.slice(start, start + 200)
}

// Commands acknowledge enqueueing. Only the native state channel confirms playback.
export class PlaybackSession {
  private state: AudioStateEvent = { state: 'idle', queueEpoch: 0, currentItemId: null }
  private album: CaseDetail | null = null
  // Library order is authoritative only until the listener customises the queue.
  private liveQueue = false
  private members = new Set<string>()
  private epoch = 0
  private focus: { epoch: number; itemId: string } | null = null
  private commands = Promise.resolve()
  private writing = Promise.resolve()
  private lastSaved = 0
  private position = 0
  private notify?: () => void
  private engine: Engine
  private changed: Listener
  private save: (bookmark: Bookmark) => Promise<void>
  private report: (error: unknown) => void

  constructor(engine: Engine, changed: Listener, save: (bookmark: Bookmark) => Promise<void>, report: (error: unknown) => void) {
    this.engine = engine
    this.changed = changed
    this.save = save
    this.report = report
  }

  private serial(action: () => Promise<void>) {
    const next = this.commands.then(action)
    this.commands = next.catch(() => {})
    return next
  }

  private async confirm(matches: (s: AudioStateEvent) => boolean, previous?: AudioStateEvent) {
    const ready = () => this.state !== previous &&
      (matches(this.state) || (this.state.queueEpoch >= this.epoch && this.state.state === 'error'))
    if (!ready()) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.notify = undefined
          reject(new Error('音频引擎响应超时，请重试'))
        }, 4000)
        this.notify = () => {
          if (!ready()) return
          clearTimeout(timer)
          this.notify = undefined
          resolve()
        }
      })
    }
    if (this.state.state === 'error') throw new Error(this.state.message || '音频播放失败')
  }

  receive = (s: AudioStateEvent) => {
    if (s.queueEpoch < Math.max(this.state.queueEpoch, this.epoch)) return
    this.state = s
    this.position = s.positionUs ?? 0
    this.notify?.()
    // A load can emit its first event before the invoke promise returns its epoch.
    if (s.queueEpoch !== this.epoch) return
    this.publish()
  }

  private publish() {
    this.changed(this.state, this.album)
    if (this.state.state === 'error') this.report(this.state.message || '音频设备不可用')
    else this.checkpoint()
  }

  frame = (f: AudioTelemetryFrame) => {
    if (f.queueEpoch !== this.epoch || f.currentItemId !== this.state.currentItemId || this.state.state !== 'playing') return false
    this.position = f.presentationTimeUs
    if (Date.now() - this.lastSaved >= 2000) this.checkpoint()
    return true
  }

  checkpoint() {
    const { currentItemId, state, queueEpoch } = this.state
    if (!this.album || !currentItemId || queueEpoch !== this.epoch || state === 'error' || state === 'idle') return this.writing
    this.lastSaved = Date.now()
    const caseId = this.album.summary.caseId
    if (caseId.startsWith('ctx:') || !this.members.has(currentItemId)) return this.writing
    const bookmark = { caseId, itemId: currentItemId, positionUs: state === 'ended' ? 0 : this.position }
    this.writing = this.writing.then(() => this.save(bookmark)).catch(this.report)
    return this.writing
  }

  private setAlbum(album: CaseDetail | null, live: boolean) {
    this.album = album
    this.liveQueue = live
    this.members = new Set(album?.itemIds)
  }

  private async replaceQueue(album: CaseDetail | null, index: number, autoplay: boolean, startUs: number, live = false) {
    this.focus = null
    const next = await this.engine.loadAudioQueue(album?.audioSlices ?? [], index, autoplay, startUs)
    this.setAlbum(album, live)
    this.epoch = next
    if (this.state.queueEpoch === next) this.publish()
    await this.confirm(s => s.queueEpoch === next)
  }

  load(album: CaseDetail, index: number, autoplay = true, startUs = 0, customOrder = false) {
    return this.serial(async () => {
      if (!album.audioSlices[index]) throw new Error('曲目不可用，请重新扫描目录')
      this.checkpoint()
      const live = customOrder || album.summary.caseId.startsWith('ctx:') || (this.album === album && this.liveQueue)
      await this.replaceQueue(album, index, autoplay, startUs, live)
    })
  }

  updateQueue(nextAlbum: CaseDetail, currentIndex: number) {
    return this.serial(async () => {
      if (nextAlbum.audioSlices.length === 0) {
        return this.replaceQueue(null, 0, false, 0)
      }
      const bounded = Math.max(0, Math.min(nextAlbum.audioSlices.length - 1, currentIndex))
      const target = nextAlbum.audioSlices[bounded]
      if (!target) {
        return this.replaceQueue(null, 0, false, 0)
      }
      if (
        this.album &&
        this.epoch > 0 &&
        this.state.queueEpoch === this.epoch &&
        this.state.currentItemId === target.itemId &&
        this.state.state !== 'idle' &&
        this.state.state !== 'error' &&
        this.state.state !== 'ended' &&
        this.engine.updateAudioQueue
      ) {
        await this.engine.updateAudioQueue(nextAlbum.audioSlices, bounded)
        this.setAlbum(nextAlbum, true)
        this.changed(this.state, nextAlbum)
        return
      }
      const shouldAutoplay = this.state.state === 'playing'
      const resumePos = this.state.currentItemId === target.itemId && this.state.state !== 'ended'
        ? this.position
        : 0
      await this.replaceQueue(nextAlbum, bounded, shouldAutoplay, resumePos, true)
    })
  }

  // Do not keep writing bookmarks for a track removed while editing the active case.
  reconcile(caseId: string, source: CaseDetail | null) {
    return this.serial(async () => {
      if (!this.album || this.album.summary.caseId !== caseId) return
      if (caseId.startsWith('ctx:')) return
      let next = source
      if (this.liveQueue && next) {
        // Retain explicit additions, removals and order. Refresh metadata and
        // bookmark membership without attaching extra tracks to the source case.
        const current = new Map(next.audioSlices.map(t => [t.itemId, t]))
        next = { ...next, audioSlices: this.album.audioSlices.map(t => current.get(t.itemId) ?? t) }
      }
      const index = next?.audioSlices.findIndex(t => t.itemId === this.state.currentItemId) ?? -1
      if (!next || index < 0) return this.replaceQueue(null, 0, false, 0)
      const tracks = next.audioSlices
      const old = this.album.audioSlices
      if (old.length === next.audioSlices.length && old.every((t, i) =>
        t.itemId === tracks[i].itemId && t.assetPath === tracks[i].assetPath &&
        t.startTicks === tracks[i].startTicks && t.endTicks === tracks[i].endTicks &&
        t.timebaseDen === tracks[i].timebaseDen)) {
        this.setAlbum(next, this.liveQueue)
        this.changed(this.state, next)
        return
      }
      await this.replaceQueue(next, index, this.state.state === 'playing', this.state.state === 'ended' ? 0 : this.position, this.liveQueue)
    })
  }

  control(action: 'play' | 'pause' | 'seek', us = 0) {
    return this.serial(async () => {
      this.focus = null
      if (action === 'seek') return this.engine.seekAudio(us)
      const target = action === 'play' ? 'playing' : 'paused'
      if (this.state.state === target) return
      const before = this.state
      if (action === 'play') await this.engine.playAudio()
      else await this.engine.pauseAudio()
      await this.confirm(s => s.state === target || s.state === 'ended', before)
    })
  }

  enterVideo() {
    return this.serial(async () => {
      const { state, queueEpoch, currentItemId } = this.state
      if (state !== 'playing' || !currentItemId) return
      this.focus = { epoch: queueEpoch, itemId: currentItemId }
      await this.engine.pauseAudio()
      await this.confirm(s => s.state !== 'playing')
    })
  }

  leaveVideo() {
    return this.serial(async () => {
      const saved = this.focus
      this.focus = null
      const s = this.state
      if (!saved || s.state !== 'paused' || s.queueEpoch !== saved.epoch || s.currentItemId !== saved.itemId) return
      await this.engine.playAudio()
      await this.confirm(s => s.state === 'playing' || s.state === 'ended')
    })
  }
}

export function photoReturnIndex(items: CaseDetail['visualItems'], lastPhotoId: string | null) {
  return items.findIndex(item => item.kind === 'photo' && item.itemId === lastPhotoId)
}
