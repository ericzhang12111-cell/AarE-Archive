export interface WaveformBuffers {
  peaks: number[]
  rms: number[]
}

export function resampleWaveform(peaks: readonly number[], targetBins: number): Float32Array {
  const n = Math.max(1, Math.round(targetBins))
  const out = new Float32Array(n)
  if (peaks.length === 0) {
    out.fill(0.08)
    return out
  }
  if (peaks.length === n) {
    for (let i = 0; i < n; i++) {
      const v = peaks[i]
      out[i] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
    }
    return out
  }
  for (let i = 0; i < n; i++) {
    const start = Math.floor((i * peaks.length) / n)
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / n))
    let maxVal = 0
    for (let j = start; j < end && j < peaks.length; j++) {
      const v = peaks[j]
      if (Number.isFinite(v) && v > maxVal) maxVal = v
    }
    out[i] = Math.min(1, Math.max(0, maxVal))
  }
  return out
}

export function buildSyntheticWaveform(seed: string, bins = 200): WaveformBuffers {
  const n = Math.max(32, Math.min(512, Math.round(bins)))
  let h = 2166136261 >>> 0
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }

  const peaks: number[] = new Array(n)
  const rms: number[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1)
    h = (Math.imul(h, 1664525) + 1013904223) >>> 0
    const jitter = (h & 0xffff) / 65535
    // Realistic intro -> build -> chorus -> bridge -> finale envelope
    const intro = Math.min(1, u / 0.08)
    const outro = Math.min(1, (1 - u) / 0.07)
    const phrase = 0.52 + 0.34 * Math.sin(u * Math.PI * 5.0 + 0.35) + 0.14 * Math.sin(u * Math.PI * 23.0)
    const accent = ((i % 16 === 3 || i % 16 === 11) ? 0.16 : 0)
    const p = Math.min(1, Math.max(0.08, intro * outro * (phrase * 0.8 + jitter * 0.25 + accent)))
    const r = Math.min(p, Math.max(0.04, p * (0.48 + 0.22 * jitter)))
    peaks[i] = Number(p.toFixed(4))
    rms[i] = Number(r.toFixed(4))
  }
  return { peaks, rms }
}
