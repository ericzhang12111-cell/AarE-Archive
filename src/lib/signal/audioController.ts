import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import type {
  AudioLyricsPayload,
  AudioOutputDevicesPayload,
  AudioStateEvent,
  AudioTelemetryFrame,
  AudioWaveformPayload,
  PlaybackSlice
} from '../../shared/ipc.ts'

export const DEFAULT_AUDIO_STATE: AudioStateEvent = {
  queueEpoch: 0,
  currentItemId: null,
  state: 'idle',
  positionUs: 0,
  durationUs: null,
  message: null
}

export function isNativeAudioAvailable(): boolean {
  return isTauri()
}

export async function subscribeAudio(handlers: {
  onFrame: (frame: AudioTelemetryFrame) => void
  onState: (state: AudioStateEvent) => void
}): Promise<() => void> {
  if (!isTauri()) {
    return () => {}
  }

  let active = true
  const frames = new Channel<AudioTelemetryFrame>()
  const states = new Channel<AudioStateEvent>()

  frames.onmessage = (frame) => {
    if (active) handlers.onFrame(frame)
  }
  states.onmessage = (state) => {
    if (active) handlers.onState(state)
  }

  await invoke('audio_subscribe', { frames, states })

  return () => {
    active = false
    frames.onmessage = () => {}
    states.onmessage = () => {}
  }
}

export async function loadAudioQueue(
  items: PlaybackSlice[],
  startIndex: number,
  autoplay: boolean,
  startPositionUs?: number
): Promise<number> {
  if (!isTauri()) {
    return 0
  }
  return invoke<number>('audio_load_queue', {
    items,
    startIndex,
    startPositionUs,
    autoplay
  })
}

export async function playAudio(): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_play')
}

export async function pauseAudio(): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_pause')
}

export async function seekAudio(positionUs: number): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_seek', { positionUs: Math.max(0, Math.round(positionUs)) })
}

export const AUDIO_VOLUME_STORAGE_KEY = 'rhine.stage1.audioVolume.v1'

export interface AudioVolumeState {
  volume: number
  muted: boolean
}

export function sanitizeAudioVolumeState(raw: unknown): AudioVolumeState {
  const fallback: AudioVolumeState = { volume: 0.85, muted: false }
  if (!raw || typeof raw !== 'object') return fallback
  const r = raw as Record<string, unknown>
  const volume =
    typeof r.volume === 'number' && Number.isFinite(r.volume)
      ? Math.round(Math.min(1, Math.max(0, r.volume)) * 100) / 100
      : fallback.volume
  const muted = typeof r.muted === 'boolean' ? r.muted : fallback.muted
  return { volume, muted }
}

export function loadAudioVolumeState(
  storage?: Pick<Storage, 'getItem'> | null
): AudioVolumeState {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return sanitizeAudioVolumeState(null)
  try {
    const raw = store.getItem(AUDIO_VOLUME_STORAGE_KEY)
    if (!raw) return sanitizeAudioVolumeState(null)
    return sanitizeAudioVolumeState(JSON.parse(raw))
  } catch {
    return sanitizeAudioVolumeState(null)
  }
}

export function saveAudioVolumeState(
  state: AudioVolumeState,
  storage?: Pick<Storage, 'setItem'> | null
): AudioVolumeState {
  const clean = sanitizeAudioVolumeState(state)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(AUDIO_VOLUME_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export async function setOscilloscope(enabled: boolean): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_set_oscilloscope', { enabled })
}

export async function setAudioVolume(volume: number): Promise<void> {
  if (!isTauri()) return
  const clamped = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1
  await invoke('audio_set_volume', { volume: clamped })
}

export async function setAudioMuted(muted: boolean): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_set_muted', { muted })
}

export const AUDIO_OUTPUT_DEVICE_STORAGE_KEY = 'rhine.stage1.audioOutputDevice.v1'

export function loadPreferredOutputDeviceId(
  storage?: Pick<Storage, 'getItem'> | null
): string | null {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return null
  try {
    const raw = store.getItem(AUDIO_OUTPUT_DEVICE_STORAGE_KEY)
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    return trimmed.length > 0 ? trimmed : null
  } catch {
    return null
  }
}

export function savePreferredOutputDeviceId(
  deviceId: string | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): string | null {
  const clean = typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      if (clean) store.setItem(AUDIO_OUTPUT_DEVICE_STORAGE_KEY, clean)
      else store.removeItem(AUDIO_OUTPUT_DEVICE_STORAGE_KEY)
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export async function listOutputDevices(): Promise<AudioOutputDevicesPayload | null> {
  if (!isTauri()) return null
  return invoke<AudioOutputDevicesPayload>('audio_list_output_devices')
}

export async function setOutputDevice(
  deviceId: string | null
): Promise<AudioOutputDevicesPayload | null> {
  if (!isTauri()) return null
  const clean = typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : null
  return invoke<AudioOutputDevicesPayload>('audio_set_output_device', { deviceId: clean })
}

export async function getTrackWaveform(
  slice: PlaybackSlice,
  bins = 200
): Promise<AudioWaveformPayload | null> {
  if (!isTauri()) return null
  return invoke<AudioWaveformPayload>('audio_get_waveform', { slice, bins })
}

export async function getTrackLyrics(slice: PlaybackSlice): Promise<AudioLyricsPayload | null> {
  if (!isTauri()) return null
  return invoke<AudioLyricsPayload>('audio_get_lyrics', { slice })
}

export async function setRepeatMode(mode: 'off' | 'all' | 'one'): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_set_repeat_mode', { mode })
}

export async function setReplayGain(
  mode: 'off' | 'track' | 'album',
  preampDb = 0
): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_set_replay_gain', { mode, preampDb })
}

export async function setAudioEq(enabled: boolean, bandsDb: number[]): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_set_eq', { enabled, bandsDb })
}

export async function updateAudioQueue(
  items: PlaybackSlice[],
  currentIndex: number
): Promise<void> {
  if (!isTauri()) return
  await invoke('audio_update_queue', { items, currentIndex })
}
