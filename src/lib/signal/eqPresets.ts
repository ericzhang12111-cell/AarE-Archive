import type { PlaybackSlice } from '../../shared/ipc.ts'

export type EqPresetId = 'flat' | 'warm' | 'vocal' | 'studio' | 'bass' | 'custom'

export interface EqBandMeta {
  freqHz: number
  label: string
}

export const EQ_BANDS: EqBandMeta[] = [
  { freqHz: 60, label: '60HZ' },
  { freqHz: 230, label: '230HZ' },
  { freqHz: 910, label: '910HZ' },
  { freqHz: 3600, label: '3.6K' },
  { freqHz: 14000, label: '14K' }
]

export const EQ_PRESETS: Array<{ id: Exclude<EqPresetId, 'custom'>; label: string; bands: number[] }> = [
  { id: 'flat', label: 'FLAT', bands: [0, 0, 0, 0, 0] },
  { id: 'warm', label: 'WARM', bands: [3.5, 2.0, -0.5, 1.0, 2.5] },
  { id: 'vocal', label: 'VOCAL', bands: [-2.0, -0.5, 3.5, 3.0, 1.0] },
  { id: 'studio', label: 'STUDIO', bands: [1.5, 0.5, 0.0, 2.0, 3.0] },
  { id: 'bass', label: 'BASS+', bands: [6.0, 3.5, -1.0, 0.5, 1.5] }
]

export interface AudioEqConfig {
  enabled: boolean
  preset: EqPresetId
  bandsDb: number[]
}

export const AUDIO_EQ_STORAGE_KEY = 'aare.signal.eq.v1'

export function clampEqDb(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.round(Math.max(-12, Math.min(12, num)) * 2) / 2
}

export function matchEqPreset(bandsDb: number[]): EqPresetId {
  for (const p of EQ_PRESETS) {
    if (p.bands.every((v, i) => Math.abs((bandsDb[i] ?? 0) - v) < 0.05)) {
      return p.id
    }
  }
  return 'custom'
}

export function sanitizeAudioEqConfig(raw: unknown): AudioEqConfig {
  const fallback: AudioEqConfig = { enabled: false, preset: 'flat', bandsDb: [0, 0, 0, 0, 0] }
  if (!raw || typeof raw !== 'object') return fallback
  const r = raw as Record<string, unknown>
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : fallback.enabled
  const srcBands = Array.isArray(r.bandsDb) ? r.bandsDb : fallback.bandsDb
  const bandsDb = EQ_BANDS.map((_, i) => clampEqDb(srcBands[i] ?? 0))
  return {
    enabled,
    preset: matchEqPreset(bandsDb),
    bandsDb
  }
}

export function loadAudioEqConfig(storage?: Pick<Storage, 'getItem'> | null): AudioEqConfig {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return sanitizeAudioEqConfig(null)
  try {
    const raw = store.getItem(AUDIO_EQ_STORAGE_KEY)
    if (!raw) return sanitizeAudioEqConfig(null)
    return sanitizeAudioEqConfig(JSON.parse(raw))
  } catch {
    return sanitizeAudioEqConfig(null)
  }
}

export function saveAudioEqConfig(
  cfg: AudioEqConfig,
  storage?: Pick<Storage, 'setItem'> | null
): AudioEqConfig {
  const clean = sanitizeAudioEqConfig(cfg)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(AUDIO_EQ_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export function applyEqPreset(presetId: Exclude<EqPresetId, 'custom'>, enabled = true): AudioEqConfig {
  const found = EQ_PRESETS.find((p) => p.id === presetId) ?? EQ_PRESETS[0]
  return {
    enabled,
    preset: found.id,
    bandsDb: [...found.bands]
  }
}

export function buildM3u8Playlist(
  playlistTitle: string,
  queue: PlaybackSlice[],
  trackTitles: Record<string, string> = {}
): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${playlistTitle.trim() || 'AarE Archive Queue'}`]
  for (const slice of queue) {
    const secs =
      typeof slice.durationUs === 'number' && slice.durationUs > 0
        ? Math.max(1, Math.round(slice.durationUs / 1_000_000))
        : -1
    const baseName = slice.assetPath.split(/[\\/]/).pop() ?? slice.itemId
    const rawTitle = (trackTitles[slice.itemId] ?? slice.title ?? baseName).replace(/[\r\n]+/g, ' ').trim()
    const artist = slice.artist?.replace(/[\r\n]+/g, ' ').trim()
    const display = artist ? `${artist} - ${rawTitle}` : rawTitle
    lines.push(`#EXTINF:${secs},${display}`)
    lines.push(slice.assetPath)
  }
  return `${lines.join('\n')}\n`
}
