export const VIDEO_SPEED_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
export const COMMON_FPS_VALUES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const
export const VIDEO_FRAME_STEP_SEC = 1 / 30

export function snapMeasuredFps(rawFps: number): number {
  if (!Number.isFinite(rawFps) || rawFps < 10 || rawFps > 240) return 30
  let best: number = 30
  let bestDiff = Infinity
  for (const cand of COMMON_FPS_VALUES) {
    const d = Math.abs(cand - rawFps)
    if (d < bestDiff) {
      bestDiff = d
      best = cand
    }
  }
  if (bestDiff <= 1.2) return best
  return Math.round(rawFps)
}

export function computeFrameStepSec(fps: number): number {
  const safe = Number.isFinite(fps) && fps >= 10 && fps <= 240 ? fps : 30
  return 1 / safe
}

export function stepFrameTime(
  currentSec: number,
  deltaFrames: number,
  fps: number,
  duration: number
): number {
  const step = computeFrameStepSec(fps)
  const base = Number.isFinite(currentSec) ? currentSec : 0
  return clampVideoTime(base + deltaFrames * step, duration)
}

export function formatVideoTimecode(seconds: number, fps: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00:00'
  const safeFps = Math.max(1, Math.round(fps || 30))
  const totalSec = Math.floor(seconds)
  const hrs = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const frame = Math.min(safeFps - 1, Math.floor((seconds - totalSec) * safeFps))
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  const ff = String(frame).padStart(2, '0')
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}:${ff}`
  }
  return `${mm}:${ss}:${ff}`
}

export function clampVideoTime(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(duration, seconds)
  }
  return seconds
}

export function formatVideoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const totalSec = Math.floor(seconds)
  const hrs = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`
  }
  return `${mm}:${ss}`
}

export function stepPlaybackRate(current: number, delta: 1 | -1): number {
  let nearestIdx = 2
  let bestDist = Infinity
  for (let i = 0; i < VIDEO_SPEED_PRESETS.length; i++) {
    const d = Math.abs(VIDEO_SPEED_PRESETS[i] - current)
    if (d < bestDist) {
      bestDist = d
      nearestIdx = i
    }
  }
  const nextIdx = Math.max(0, Math.min(VIDEO_SPEED_PRESETS.length - 1, nearestIdx + delta))
  return VIDEO_SPEED_PRESETS[nextIdx]
}

export function nextPlaybackRate(current: number): number {
  for (let i = 0; i < VIDEO_SPEED_PRESETS.length; i++) {
    if (VIDEO_SPEED_PRESETS[i] > current + 0.01) {
      return VIDEO_SPEED_PRESETS[i]
    }
  }
  return VIDEO_SPEED_PRESETS[0]
}

export function computeBufferedPercent(
  ranges: Array<[number, number]>,
  currentTime: number,
  duration: number
): number {
  if (!Number.isFinite(duration) || duration <= 0 || ranges.length === 0) return 0
  const t = clampVideoTime(currentTime, duration)
  let furthestEnd = 0
  for (const [start, end] of ranges) {
    if (end > furthestEnd && start <= t + 0.5) {
      furthestEnd = end
    }
  }
  if (furthestEnd <= 0) {
    furthestEnd = ranges[ranges.length - 1]?.[1] ?? 0
  }
  return Math.max(0, Math.min(100, (furthestEnd / duration) * 100))
}

export function formatResolutionLabel(width: number, height: number): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return '—'
  }
  const longEdge = Math.max(width, height)
  const shortEdge = Math.min(width, height)
  const tier =
    longEdge >= 3800 || shortEdge >= 2100
      ? ' · 4K'
      : longEdge >= 2500 || shortEdge >= 1400
        ? ' · 2K'
        : longEdge >= 1900 || shortEdge >= 1060
          ? ' · FHD'
          : longEdge >= 1260 || shortEdge >= 700
            ? ' · HD'
            : ''
  return `${Math.round(width)}×${Math.round(height)}${tier}`
}
