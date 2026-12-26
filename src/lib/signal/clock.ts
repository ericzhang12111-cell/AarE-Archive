import type { AudioStateEvent, AudioTelemetryFrame } from '../../shared/ipc.ts'

export const PLAY_SNAP_US = 300_000
export const PLAY_EASE_US = 10_000

export function acceptEpoch(incomingEpoch: number, activeEpoch: number): boolean {
  return incomingEpoch >= activeEpoch && activeEpoch > 0
}

/**
 * Advances smoothed UI playhead toward `targetUs` while staying monotonic during normal playback.
 * Jumps cleanly when diff > PLAY_SNAP_US (seek / track switch).
 */
export function advancePlayheadUs(
  shownUs: number,
  targetUs: number,
  dtSec: number,
  playing: boolean
): number {
  const safeTarget = Math.max(0, targetUs)
  if (!playing || !Number.isFinite(shownUs) || shownUs < 0) {
    return safeTarget
  }
  const diff = safeTarget - shownUs
  if (Math.abs(diff) > PLAY_SNAP_US) {
    return safeTarget
  }
  const k = Math.min(1, Math.max(0, dtSec * 14))
  const stepped = shownUs + diff * k
  if (Math.abs(safeTarget - stepped) < PLAY_EASE_US) {
    return safeTarget
  }
  return Math.max(shownUs, stepped)
}

export class PlayheadClock {
  private epoch = 0
  private itemId: string | null = null
  private playing = false
  private targetUs = 0
  private shownUs = 0
  private lastSampleMs = 0

  reset(): void {
    this.epoch = 0
    this.itemId = null
    this.playing = false
    this.targetUs = 0
    this.shownUs = 0
    this.lastSampleMs = 0
  }

  syncState(ev: AudioStateEvent): void {
    const switchingQueue = ev.queueEpoch !== this.epoch || ev.currentItemId !== this.itemId
    if (ev.queueEpoch < this.epoch && this.epoch > 0) return

    this.epoch = ev.queueEpoch
    this.itemId = ev.currentItemId
    this.playing = ev.state === 'playing'

    if (typeof ev.positionUs === 'number' && Number.isFinite(ev.positionUs)) {
      const safePos = Math.max(0, ev.positionUs)
      this.targetUs = safePos
      if (switchingQueue || !this.playing || Math.abs(safePos - this.shownUs) > PLAY_SNAP_US) {
        this.shownUs = safePos
      }
    } else if (switchingQueue) {
      this.targetUs = 0
      this.shownUs = 0
    }
  }

  updateFromTelemetry(frame: AudioTelemetryFrame): boolean {
    if (this.epoch > 0 && !acceptEpoch(frame.queueEpoch, this.epoch)) {
      return false
    }
    this.epoch = frame.queueEpoch
    if (this.itemId !== frame.currentItemId) {
      this.itemId = frame.currentItemId
      this.shownUs = Math.max(0, frame.presentationTimeUs)
    }
    this.targetUs = Math.max(0, frame.presentationTimeUs)
    return true
  }

  sampleAt(nowMs: number): number {
    if (!this.playing) {
      this.lastSampleMs = nowMs
      return this.shownUs
    }
    if (!this.lastSampleMs) {
      this.lastSampleMs = nowMs
      return this.shownUs
    }
    const dtSec = Math.min(0.2, Math.max(0, (nowMs - this.lastSampleMs) / 1000))
    this.lastSampleMs = nowMs
    this.shownUs = advancePlayheadUs(this.shownUs, this.targetUs, dtSec, this.playing)
    return this.shownUs
  }

  currentUs(): number {
    return this.shownUs
  }
}

export function formatTimeUs(us: number | null | undefined, withMs = false): string {
  if (us === null || us === undefined || !Number.isFinite(us) || us < 0) {
    return withMs ? '--:--.---' : '--:--'
  }
  const totalMs = Math.floor(us / 1000)
  const mins = Math.floor(totalMs / 60_000)
  const secs = Math.floor((totalMs % 60_000) / 1000)
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  if (!withMs) {
    return `${mm}:${ss}`
  }
  const ms = String(totalMs % 1000).padStart(3, '0')
  return `${mm}:${ss}.${ms}`
}

export function ticksToMs(ticks: number, timebaseDen: number): number {
  if (timebaseDen <= 0) return 0
  return (ticks * 1000) / timebaseDen
}
