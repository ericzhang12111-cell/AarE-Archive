import type { Channel } from '@tauri-apps/api/core'

import type { PhotoViewItem } from '../lib/viewer/types.ts'
export type { PhotoViewItem, EditRecipe, ViewerMode, CaseStyle } from '../lib/viewer/types.ts'
export type VisualItem = PhotoViewItem

// P01 fixtures use renderer-specific dimensions; keep them separate from the wire DTO.
export interface PrototypeCaseSummary {
  id: string
  archiveNo: string
  title: string
  subtitle: string
  aspectRatio: number
  skinId: string
  coverThumbUrl: string | null
  coverBlurUrl: string | null
  kind: 'audio' | 'photo' | 'video' | 'mixed' | 'artbook'
}

export interface RenderMetrics {
  fps: number
  frameTimeMedianMs: number
  frameTimeP95Ms: number
  drawCalls: number
  triangles: number
  isIdlePaused: boolean
}

// Half-open interval. A whole file has startTicks=0, endTicks=null.
export interface PlaybackSlice {
  itemId: string
  assetPath: string
  startTicks: number
  endTicks: number | null
  timebaseDen: number
  title?: string
  artist?: string
  album?: string
  trackNo?: number
  year?: number
  durationUs?: number
  sampleRate?: number
  bitDepth?: number
  replayGainTrackDb?: number
  replayGainTrackPeak?: number
  replayGainAlbumDb?: number
  replayGainAlbumPeak?: number
}

export interface AudioStateEvent {
  queueEpoch: number
  currentItemId: string | null
  state: 'idle' | 'playing' | 'paused' | 'ended' | 'error'
  positionUs?: number
  durationUs?: number | null
  message?: string | null
}
export interface AudioTelemetryFrame {
  queueEpoch: number
  currentItemId: string
  presentationTimeUs: number
  bands: number[]
  peak: number
  rms: number
  correlation: number
  bass: number
  scope: number[] | null
}

export interface AudioOutputDeviceInfo {
  id: string
  name: string
  isDefault: boolean
  sampleRate: number
  channels: number
}

export interface AudioOutputDevicesPayload {
  selectedDeviceId: string | null
  activeDeviceName: string
  activeSampleRate: number
  activeChannels: number
  devices: AudioOutputDeviceInfo[]
}

export interface AudioWaveformPayload {
  itemId: string
  bins: number
  peaks: number[]
  rms: number[]
  durationUs: number | null
}

export interface AudioLyricsPayload {
  itemId: string
  source: 'sidecar' | 'embedded' | 'none'
  rawText: string | null
  fileName: string | null
}

// Optional position is relative to the selected slice, in microseconds.
export interface AudioCommands {
  audio_load_queue: { items: PlaybackSlice[]; startIndex: number; autoplay: boolean; startPositionUs?: number }
  audio_update_queue: { items: PlaybackSlice[]; currentIndex: number }
  audio_play: Record<string, never>
  audio_pause: Record<string, never>
  audio_seek: { positionUs: number }
  audio_set_oscilloscope: { enabled: boolean }
  audio_set_volume: { volume: number }
  audio_set_muted: { muted: boolean }
  audio_set_repeat_mode: { mode: 'off' | 'all' | 'one' }
  audio_set_replay_gain: { mode: 'off' | 'track' | 'album'; preampDb?: number }
  audio_set_eq: { enabled: boolean; bandsDb: number[] }
  audio_subscribe: { frames: Channel<AudioTelemetryFrame>; states: Channel<AudioStateEvent> }
  audio_list_output_devices: Record<string, never>
  audio_set_output_device: { deviceId: string | null }
  audio_get_waveform: { slice: PlaybackSlice; bins?: number }
  audio_get_lyrics: { slice: PlaybackSlice }
}

export function validSlice(s: PlaybackSlice): boolean {
  return s.itemId.length > 0 && s.assetPath.length > 0 &&
    Number.isSafeInteger(s.timebaseDen) && s.timebaseDen > 0 && s.timebaseDen <= 0xffffffff &&
    Number.isSafeInteger(s.startTicks) && s.startTicks >= 0 &&
    (s.endTicks === null || (Number.isSafeInteger(s.endTicks) && s.endTicks > s.startTicks))
}

export interface CaseSummary {
  caseId: string
  title: string
  archiveNo: string
  kind: PrototypeCaseSummary['kind']
  coverUrl?: string
  itemCount: number
  pickedCount: number
  year?: number
  artist?: string
  subtitle?: string
  online: boolean
  caseStyle?: PhotoViewItem['caseStyle']
}

export interface CaseDetail {
  summary: CaseSummary
  // Complete order, including offline tracks omitted from the playable queue.
  itemIds: string[]
  audioSlices: PlaybackSlice[]
  visualItems: VisualItem[]
  resume?: { itemId: string; positionUs: number }
}

export interface CaseDraft {
  caseId?: string
  title: string
  itemIds: string[]
  caseStyle?: PhotoViewItem['caseStyle']
}

export interface VideoSubtitleTrack {
  id: string
  label: string
  fileName: string
  format: 'srt' | 'ass' | 'vtt'
  rawText: string
}

export interface CacheStats {
  thumbBytes: number
  thumbFiles: number
  coverBytes: number
  coverFiles: number
  totalBytes: number
  totalFiles: number
}

export interface CacheClearReport {
  removedFiles: number
  freedBytes: number
  stats: CacheStats
}

export interface LibraryCommands {
  library_list_cases: Record<string, never>
  library_list_item_cases: Record<string, never>
  library_get_case: { caseId: string }
  library_get_audio_slices: { itemIds: number[] }
  library_save_case: { draft: CaseDraft }
  library_delete_case: { caseId: string }
  library_save_resume: { caseId: string; itemId: string; positionUs: number }
  library_pick: { id: number; picked: boolean }
  library_reveal_item: { itemId: number }
  library_scan_paths: { paths: string[] }
  library_list_video_subtitles: { itemId: number }
  library_cache_stats: Record<string, never>
  library_clear_cache: Record<string, never>
  library_list_recipes: Record<string, never>
  library_save_recipe: { itemId: number; recipeJson: string | null }
}

export interface LibraryResults {
  library_list_cases: CaseSummary[]
  library_list_item_cases: CaseSummary[]
  library_get_case: CaseDetail
  library_get_audio_slices: PlaybackSlice[]
  library_save_case: CaseSummary
  library_delete_case: void
  library_save_resume: void
  library_pick: void
  library_reveal_item: void
  library_scan_paths: { added: number; changed: number; moved: number; missing: number }
  library_list_video_subtitles: VideoSubtitleTrack[]
  library_cache_stats: CacheStats
  library_clear_cache: CacheClearReport
  library_list_recipes: Record<string, string>
  library_save_recipe: void
}
