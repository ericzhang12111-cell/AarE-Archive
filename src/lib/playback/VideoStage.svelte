<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import type { VisualItem, PlaybackSlice, VideoSubtitleTrack } from '../../shared/ipc.ts'
  import { isTauriRuntime, saveExportBlob } from '../viewer/exportBridge.ts'
  import {
    COMMON_FPS_VALUES,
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
    parseSubtitleText,
    type SubtitleCue
  } from './subtitles.ts'
  import {
    clearVideoResume,
    formatResumePct,
    listVideoResumes,
    loadVideoAutoNext,
    matchingVideoResume,
    saveVideoAutoNext,
    saveVideoResume
  } from './videoResume.ts'

  interface Props {
    item: VisualItem
    videos?: VisualItem[]
    queue: PlaybackSlice[]
    currentId: string | null
    theme?: 'light' | 'dark'
    active?: boolean
    locale?: AppLocale
    volume?: number
    muted?: boolean
    previewStream?: MediaStream | null
    demoSubtitles?: Record<string, VideoSubtitleTrack[]>
    initialResumeSec?: number
    onTrack: (index: number) => void
    onSelectVideo?: (itemId: string) => void
    onChangeVolume?: (next: number) => void
    onToggleMute?: () => void
    onClose: () => void
    onFailure: () => void
  }

  let {
    item,
    videos = [],
    queue,
    currentId,
    theme = 'dark',
    active = true,
    locale = 'zh',
    volume = 0.85,
    muted = false,
    previewStream = null,
    demoSubtitles = {},
    initialResumeSec = 0,
    onTrack,
    onSelectVideo,
    onChangeVolume,
    onToggleMute,
    onClose,
    onFailure
  }: Props = $props()

  function t(zh: string, en: string) {
    return locale === 'en' ? en : zh
  }

  let stageSection = $state<HTMLElement | null>(null)
  let video = $state<HTMLVideoElement | null>(null)
  let closing = $state(false)

  // Live transport & telemetry state
  let playing = $state(false)
  let buffering = $state(false)
  let currentTime = $state(0)
  let duration = $state(0)
  let bufferedPct = $state(0)
  let playbackRate = $state(1)
  let looping = $state(false)
  let showRemaining = $state(false)
  let videoW = $state(0)
  let videoH = $state(0)
  let isFullscreen = $state(false)
  let pipActive = $state(false)
  let pipSupported = $state(false)

  // Local volume fallback when host callbacks are omitted (e.g. standalone preview)
  let localVol = $state(0.85)
  let localMuted = $state(false)
  const effectiveVol = $derived(onChangeVolume ? volume : localVol)
  const effectiveMuted = $derived(onToggleMute ? muted : localMuted)

  // Scrubber & volume drag state
  let draggingSeek = $state(false)
  let hoverSeekFrac = $state<number | null>(null)
  let draggingVol = $state(false)

  // Auto-hide chrome & transient center HUD badge
  let chromeAwake = $state(true)
  let hoveringChrome = $state(false)
  let idleTimer = 0
  let hudText = $state('')
  let hudSeq = $state(0)
  let hudTimer = 0

  // Playlist drawer & auto-next continuation
  let playlistOpen = $state(false)
  let drawerListEl = $state<HTMLDivElement | null>(null)
  let autoNext = $state(loadVideoAutoNext())

  $effect(() => {
    void item.itemId
    if (!playlistOpen || !drawerListEl) return
    requestAnimationFrame(() => {
      drawerListEl?.querySelector<HTMLElement>('.v-playlist-row.active')?.scrollIntoView({
        block: 'nearest',
        behavior: 'auto'
      })
    })
  })
  let resumeMap = $state(listVideoResumes())
  let resumedFromSec = $state<number | null>(null)
  let resumeToastTimer = 0
  let lastResumeSaveAt = 0
  // Parent props can point to the next video before the element is switched.
  // Bind checkpoints and asynchronous results to the actual media load.
  type MediaLoad = Pick<VisualItem, 'itemId' | 'url' | 'bytes'> & {
    stream: MediaStream | null
    ready: boolean
  }
  let loaded: MediaLoad | null = null

  // Frame-accurate stepping & measured FPS
  let detectedFps = $state(30)
  let manualFpsOverride = false
  let frameStepped = $state(false)
  let lastMediaFrameTime: number | null = null
  const fpsSamples: number[] = []
  let rvfcHandle = 0

  // Subtitles & native audio tracks
  let subtitleTracks = $state<VideoSubtitleTrack[]>([])
  let activeSubtitleId = $state<string | null>(null)
  let subtitleCues = $state<SubtitleCue[]>([])
  let subtitleMenuOpen = $state(false)
  let subtitleOffsetSec = $state(0)
  let subtitleSize = $state<'sm' | 'md' | 'lg'>('md')
  let subtitleFileInput = $state<HTMLInputElement | null>(null)

  interface NativeAudioTrackInfo {
    id: string
    label: string
    language: string
    enabled: boolean
  }
  let audioTracksList = $state<NativeAudioTrackInfo[]>([])
  let activeAudioTrackId = $state('')

  const chromeVisible = $derived(
    chromeAwake || !playing || hoveringChrome || draggingSeek || draggingVol || playlistOpen || subtitleMenuOpen
  )
  const activeVideoIdx = $derived(videos.findIndex((v) => v.itemId === item.itemId))
  const progressPct = $derived(
    duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0
  )
  const resLabel = $derived(formatResolutionLabel(videoW, videoH))
  const activeCues = $derived(
    activeSubtitleId ? findActiveCues(subtitleCues, currentTime, subtitleOffsetSec) : []
  )

  function showHud(text: string) {
    hudText = text
    hudSeq++
    window.clearTimeout(hudTimer)
    hudTimer = window.setTimeout(() => {
      hudText = ''
    }, 700)
  }

  function handleStagePointerMove(e: PointerEvent) {
    hoveringChrome = Boolean((e.target as HTMLElement | null)?.closest('.v-topbar, .v-dock'))
    wakeChrome()
  }

  function wakeChrome() {
    chromeAwake = true
    window.clearTimeout(idleTimer)
    idleTimer = window.setTimeout(() => {
      chromeAwake = false
    }, 2600)
  }

  function releasePlayer(player: HTMLVideoElement | null | undefined) {
    if (!player || closing) return
    persistResumeCheckpoint(true, player)
    closing = true
    loaded = null
    cancelFrameSampler(player)
    try {
      player.pause()
      player.srcObject = null
      player.removeAttribute('src')
      player.load()
    } catch {
      // Ignore WebView media teardown errors on unmount
    }
  }

  function persistResumeCheckpoint(force = false, player = video) {
    if (!loaded?.ready || loaded.stream || !player || closing || player.error) return
    const dur = player.duration
    if (!Number.isFinite(dur) || dur <= 0) return
    const now = performance.now()
    if (!force && now - lastResumeSaveAt < 3000) return
    lastResumeSaveAt = now
    saveVideoResume(loaded.itemId, player.currentTime, dur, loaded.bytes)
    resumeMap = listVideoResumes()
  }

  function cancelFrameSampler(player: HTMLVideoElement | null | undefined) {
    if (rvfcHandle && player && 'cancelVideoFrameCallback' in player) {
      try {
        ;(player as HTMLVideoElement & { cancelVideoFrameCallback: (h: number) => void }).cancelVideoFrameCallback(rvfcHandle)
      } catch {
        // Ignore if already unregistered
      }
    }
    rvfcHandle = 0
    lastMediaFrameTime = null
  }

  function startFrameSampler(player: HTMLVideoElement) {
    cancelFrameSampler(player)
    const source = loaded
    if (!('requestVideoFrameCallback' in player)) return
    const rvfc = (player as HTMLVideoElement & {
      requestVideoFrameCallback: (cb: (now: number, meta: { mediaTime?: number }) => void) => number
    }).requestVideoFrameCallback.bind(player)

    const step = (_now: number, meta: { mediaTime?: number }) => {
      if (closing || video !== player || source !== loaded) return
      const mt = typeof meta?.mediaTime === 'number' ? meta.mediaTime : player.currentTime
      if (lastMediaFrameTime !== null) {
        const dt = mt - lastMediaFrameTime
        if (dt > 0.004 && dt < 0.12) {
          fpsSamples.push(1 / dt)
          if (fpsSamples.length > 16) fpsSamples.shift()
          if (fpsSamples.length >= 6 && !manualFpsOverride) {
            const sorted = [...fpsSamples].sort((a, b) => a - b)
            const median = sorted[Math.floor(sorted.length / 2)]
            detectedFps = snapMeasuredFps(median)
          }
        }
      }
      lastMediaFrameTime = mt
      rvfcHandle = rvfc(step)
    }
    rvfcHandle = rvfc(step)
  }

  function syncAudioTracks(player: HTMLVideoElement) {
    const nativeTracks = (player as HTMLVideoElement & {
      audioTracks?: { length: number; [idx: number]: { id?: string; label?: string; language?: string; enabled: boolean } }
    }).audioTracks
    if (!nativeTracks || nativeTracks.length <= 1) {
      audioTracksList = []
      activeAudioTrackId = ''
      return
    }
    const list: NativeAudioTrackInfo[] = []
    for (let i = 0; i < nativeTracks.length; i++) {
      const tr = nativeTracks[i]
      const id = tr.id || String(i)
      list.push({
        id,
        label: tr.label ?? '',
        language: tr.language || '',
        enabled: Boolean(tr.enabled)
      })
    }
    audioTracksList = list
    activeAudioTrackId = list.find((t) => t.enabled)?.id ?? list[0]?.id ?? ''
  }

  function selectNativeAudioTrack(id: string) {
    if (!video) return
    const nativeTracks = (video as HTMLVideoElement & {
      audioTracks?: { length: number; [idx: number]: { id?: string; enabled: boolean } }
    }).audioTracks
    if (!nativeTracks) return
    for (let i = 0; i < nativeTracks.length; i++) {
      const tid = nativeTracks[i].id || String(i)
      nativeTracks[i].enabled = tid === id
    }
    activeAudioTrackId = id
    wakeChrome()
  }

  function selectSubtitleTrack(id: string | null) {
    activeSubtitleId = id
    if (!id) {
      subtitleCues = []
    } else {
      const found = subtitleTracks.find((t) => t.id === id)
      subtitleCues = found ? parseSubtitleText(found.rawText, found.format) : []
    }
    wakeChrome()
  }

  async function handleSubtitleFilePick(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    const source = loaded
    if (!source || file.size > 4 * 1024 * 1024) {
      showHud(t('字幕大小上限为 4 MB', 'Subtitle limit · 4 MB'))
      return
    }
    let buf: Uint8Array
    try {
      buf = new Uint8Array(await file.arrayBuffer())
    } catch {
      if (source === loaded) showHud(t('无法打开字幕', 'Unable to open subtitles'))
      return
    }
    if (source !== loaded) return
    const rawText = decodeSubtitleBytes(buf)
    const low = file.name.toLowerCase()
    const format: 'srt' | 'ass' | 'vtt' =
      low.endsWith('.ass') || low.endsWith('.ssa') ? 'ass' : low.endsWith('.vtt') ? 'vtt' : 'srt'
    const customTrack: VideoSubtitleTrack = {
      id: `manual:${file.name}:${Date.now()}`,
      label: `${file.name} · ${format.toUpperCase()}`,
      fileName: file.name,
      format,
      rawText
    }
    subtitleTracks = [...subtitleTracks, customTrack]
    selectSubtitleTrack(customTrack.id)
    showHud(`${t('字幕', 'SUB')} · ${file.name}`)
  }

  async function loadSubtitlesForItem(targetItem: MediaLoad) {
    const presetDemo = demoSubtitles[targetItem.itemId]
    if (presetDemo && presetDemo.length > 0) {
      subtitleTracks = presetDemo
      selectSubtitleTrack(presetDemo[0].id)
      return
    }
    if (!isTauriRuntime()) {
      subtitleTracks = []
      selectSubtitleTrack(null)
      return
    }
    const numId = Number(targetItem.itemId)
    if (!Number.isSafeInteger(numId) || numId <= 0) {
      subtitleTracks = []
      selectSubtitleTrack(null)
      return
    }
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const tracks = await invoke<VideoSubtitleTrack[]>('library_list_video_subtitles', { itemId: numId })
      if (targetItem !== loaded) return
      const manual = subtitleTracks.filter(t => t.id.startsWith('manual:'))
      subtitleTracks = [...tracks, ...manual]
      if (!manual.length) selectSubtitleTrack(tracks[0]?.id ?? null)
    } catch {
      // A failed sidecar scan must not clear a manually imported track.
    }
  }

  function loadCurrentMedia(player: HTMLVideoElement, srcItem: VisualItem, stream: MediaStream | null) {
    if (closing) return
    if (loaded) persistResumeCheckpoint(true, player)
    const source: MediaLoad = { itemId: srcItem.itemId, url: srcItem.url, bytes: srcItem.bytes, stream, ready: false }
    loaded = source
    lastResumeSaveAt = performance.now()
    window.clearTimeout(resumeToastTimer)
    subtitleTracks = []
    selectSubtitleTrack(null)
    subtitleOffsetSec = 0
    hoverSeekFrac = null
    draggingSeek = false
    playing = false
    buffering = true
    currentTime = 0
    duration = 0
    bufferedPct = 0
    frameStepped = false
    manualFpsOverride = false
    detectedFps = 30
    fpsSamples.length = 0
    lastMediaFrameTime = null
    resumedFromSec = null
    audioTracksList = []
    activeAudioTrackId = ''
    videoW = srcItem.width ?? 0
    videoH = srcItem.height ?? 0
    try {
      player.pause()
      if (stream) {
        player.removeAttribute('src')
        player.srcObject = stream
      } else {
        player.srcObject = null
        player.src = srcItem.url
      }
      player.playbackRate = playbackRate
      player.loop = looping
      player.load()
      startFrameSampler(player)
      void loadSubtitlesForItem(source)
      playSource(player, source)
    } catch {
      if (source === loaded) failPlayback()
    }
  }

  function failPlayback() {
    if (closing) return
    releasePlayer(video)
    onFailure()
  }

  function playSource(player: HTMLVideoElement, source: MediaLoad) {
    player.play().catch((e) => {
      if (source === loaded && e.name !== 'NotAllowedError' && e.name !== 'AbortError') failPlayback()
    })
  }

  onMount(() => {
    pipSupported = typeof document !== 'undefined' && Boolean(document.pictureInPictureEnabled)
    const onFsChange = () => {
      isFullscreen = Boolean(document.fullscreenElement)
    }
    const onPipEnter = () => {
      pipActive = true
    }
    const onPipLeave = () => {
      pipActive = false
    }
    document.addEventListener('fullscreenchange', onFsChange)
    const player = video
    player?.addEventListener('enterpictureinpicture', onPipEnter)
    player?.addEventListener('leavepictureinpicture', onPipLeave)
    wakeChrome()

    return () => {
      document.removeEventListener('fullscreenchange', onFsChange)
      player?.removeEventListener('enterpictureinpicture', onPipEnter)
      player?.removeEventListener('leavepictureinpicture', onPipLeave)
      if (document.pictureInPictureElement && document.pictureInPictureElement === player) {
        void document.exitPictureInPicture().catch(() => {})
      }
      if (document.fullscreenElement && stageSection && document.fullscreenElement === stageSection) {
        void document.exitFullscreen().catch(() => {})
      }
      window.clearTimeout(idleTimer)
      window.clearTimeout(hudTimer)
      window.clearTimeout(resumeToastTimer)
      releasePlayer(player)
    }
  })

  $effect(() => {
    const player = video
    const targetId = item.itemId
    const targetUrl = item.url
    const stream = previewStream
    if (!player || (loaded?.itemId === targetId && loaded.url === targetUrl && loaded.stream === stream)) return
    untrack(() => loadCurrentMedia(player, item, stream))
  })

  $effect(() => {
    if (video) {
      video.volume = Math.min(1, Math.max(0, effectiveVol))
      video.muted = effectiveMuted
    }
  })

  $effect(() => {
    if (video) {
      video.playbackRate = playbackRate
      video.loop = looping
    }
  })

  function close() {
    if (closing) return
    releasePlayer(video)
    onClose()
  }

  function togglePlayPause() {
    if (!video || !loaded) return
    wakeChrome()
    frameStepped = false
    if (video.paused || video.ended) {
      playSource(video, loaded)
      showHud(t('▶ 播放', '▶ PLAY'))
    } else {
      video.pause()
      showHud(t('❚❚ 暂停', '❚❚ PAUSE'))
    }
  }

  function seekTo(seconds: number) {
    if (!video) return
    const next = clampVideoTime(seconds, duration || video.duration || 0)
    video.currentTime = next
    currentTime = next
  }

  function seekBy(deltaSec: number) {
    if (!video) return
    wakeChrome()
    const base = Number.isFinite(video.currentTime) ? video.currentTime : currentTime
    seekTo(base + deltaSec)
    showHud(`${deltaSec > 0 ? '+' : ''}${deltaSec}s`)
  }

  function stepFrame(dir: -1 | 1) {
    if (!video) return
    wakeChrome()
    if (!video.paused) video.pause()
    frameStepped = true
    const dur = duration || video.duration || 0
    const base = Number.isFinite(video.currentTime) ? video.currentTime : currentTime
    const next = stepFrameTime(base, dir, detectedFps, dur)
    if (dur > 0 || previewStream) {
      if (dur > 0) video.currentTime = next
      currentTime = dur > 0 ? next : Math.max(0, base + dir / detectedFps)
    }
    showHud(`${t('帧', 'FRAME')} ${dir > 0 ? '+1' : '-1'} @ ${Math.round(detectedFps)}FPS`)
  }

  function cycleFpsPreset() {
    manualFpsOverride = true
    const idx = COMMON_FPS_VALUES.findIndex((f) => Math.abs(f - detectedFps) < 0.005)
    detectedFps = COMMON_FPS_VALUES[(idx >= 0 ? idx + 1 : 0) % COMMON_FPS_VALUES.length]
    wakeChrome()
    showHud(`${detectedFps} FPS`)
  }

  function setSpeed(next: number) {
    playbackRate = next
    wakeChrome()
    showHud(`${next}×`)
  }

  function toggleLoop() {
    looping = !looping
    wakeChrome()
    showHud(looping ? t('已开启循环', 'LOOP ON') : t('已关闭循环', 'LOOP OFF'))
  }

  function applyVolume(next: number) {
    const clamped = Math.min(1, Math.max(0, next))
    if (onChangeVolume) {
      onChangeVolume(clamped)
    } else {
      localVol = clamped
      if (clamped > 0.005) localMuted = false
    }
    wakeChrome()
  }

  function handleMuteClick() {
    const nextMuted = !effectiveMuted
    if (onToggleMute) {
      onToggleMute()
    } else {
      localMuted = nextMuted
    }
    wakeChrome()
    showHud(nextMuted ? t('已静音', 'MUTED') : `${t('音量', 'VOL')} ${Math.round(effectiveVol * 100)}%`)
  }

  function toggleFullscreen() {
    wakeChrome()
    if (!stageSection) return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void stageSection.requestFullscreen?.().catch(() => {})
    }
  }

  async function togglePip() {
    if (!video || !pipSupported) return
    wakeChrome()
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture()
        pipActive = false
      } else {
        await video.requestPictureInPicture()
        pipActive = true
      }
    } catch {
      // Ignore PiP gesture restrictions
    }
  }

  function captureSnapshot() {
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return
    wakeChrome()
    const canvas = document.createElement('canvas')
    try {
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const stem = item.title.replace(/\.[^.]+$/, '') || item.itemId
      const fileName = `${stem}_${Math.floor(currentTime)}s.png`
      canvas.toBlob((blob) => {
        canvas.width = 0
        canvas.height = 0
        if (!blob) {
          showHud(t('无法截图', 'SNAP UNAVAILABLE'))
          return
        }
        void saveExportBlob(blob, fileName, 'png')
          .then((res) => {
            showHud(res.status === 'saved' ? t('截图已保存', 'SNAPSHOT SAVED') : t('已取消', 'CANCELLED'))
          })
          .catch(() => {
            showHud(t('无法截图', 'SNAP UNAVAILABLE'))
          })
      }, 'image/png')
    } catch {
      canvas.width = 0
      canvas.height = 0
      showHud(t('无法截图', 'SNAP UNAVAILABLE'))
    }
  }

  function selectAdjacentVideo(delta: -1 | 1, allowWrap = true): boolean {
    if (!onSelectVideo || videos.length <= 1 || activeVideoIdx < 0) return false
    const onlineVideos = videos.filter((v) => v.online)
    if (onlineVideos.length <= 1) return false
    const curOnlineIdx = onlineVideos.findIndex((v) => v.itemId === item.itemId)
    if (curOnlineIdx < 0) return false
    const nextRaw = curOnlineIdx + delta
    if (!allowWrap && (nextRaw < 0 || nextRaw >= onlineVideos.length)) return false
    const target = onlineVideos[(nextRaw + onlineVideos.length) % onlineVideos.length]
    if (!target || target.itemId === item.itemId) return false
    onSelectVideo(target.itemId)
    return true
  }

  function handleVideoEnded() {
    if (!loaded?.ready || loaded.itemId !== item.itemId || !video?.ended) return
    playing = false
    loaded.ready = false
    clearVideoResume(loaded.itemId)
    resumeMap = listVideoResumes()
    if (looping) return
    if (autoNext && onSelectVideo && videos.length > 1) {
      const online = videos.filter((v) => v.online)
      const curIdx = online.findIndex((v) => v.itemId === item.itemId)
      if (curIdx >= 0 && curIdx + 1 < online.length) {
        const nextVid = online[curIdx + 1]
        showHud(`${t('下一个', 'NEXT')} · ${String(curIdx + 2).padStart(2, '0')}/${String(online.length).padStart(2, '0')}`)
        onSelectVideo(nextVid.itemId)
        return
      }
    }
    close()
  }

  function seekFromPointer(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement | null
    const dur = duration || video?.duration || 0
    if (!el || dur <= 0) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    seekTo(frac * dur)
  }

  function updateHoverSeek(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement | null
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    hoverSeekFrac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
  }

  function volumeFromPointer(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement | null
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    applyVolume((e.clientX - rect.left) / rect.width)
  }

  function handleKeydown(e: KeyboardEvent) {
    if (!active || closing || e.defaultPrevented || e.isComposing) return
    const target = e.target as HTMLElement | null
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.repeat) return
      if (subtitleMenuOpen) subtitleMenuOpen = false
      else if (playlistOpen) playlistOpen = false
      else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      else close()
      return
    }
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (target?.closest('button, a') && e.code === 'Space') return
    if (target?.matches('[role="slider"]')) {
      const delta = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1
        : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0
      if (!delta && e.key !== 'Home' && e.key !== 'End') return
      e.preventDefault()
      if (target.classList.contains('v-vol-rail-wrap')) {
        applyVolume(delta ? effectiveVol + delta * 0.05 : e.key === 'Home' ? 0 : 1)
      } else if (duration > 0) {
        seekTo(delta ? currentTime + delta * 5 : e.key === 'Home' ? 0 : duration)
      }
      return
    }
    if (e.code === 'Space' || e.key.toLowerCase() === 'k') {
      e.preventDefault()
      togglePlayPause()
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      seekBy(e.shiftKey ? -15 : -5)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      seekBy(e.shiftKey ? 15 : 5)
    } else if (e.key.toLowerCase() === 'j') {
      e.preventDefault()
      seekBy(-10)
    } else if (e.key.toLowerCase() === 'l') {
      e.preventDefault()
      seekBy(10)
    } else if (e.key === ',') {
      e.preventDefault()
      stepFrame(-1)
    } else if (e.key === '.') {
      e.preventDefault()
      stepFrame(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      const nextVol = Math.min(1, effectiveVol + 0.05)
      applyVolume(nextVol)
      showHud(`${t('音量', 'VOL')} ${Math.round(nextVol * 100)}%`)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      const nextVol = Math.max(0, effectiveVol - 0.05)
      applyVolume(nextVol)
      showHud(`${t('音量', 'VOL')} ${Math.round(nextVol * 100)}%`)
    } else if (e.key.toLowerCase() === 'm') {
      e.preventDefault()
      handleMuteClick()
    } else if (e.key === '[') {
      e.preventDefault()
      setSpeed(stepPlaybackRate(playbackRate, -1))
    } else if (e.key === ']') {
      e.preventDefault()
      setSpeed(stepPlaybackRate(playbackRate, 1))
    } else if (e.key.toLowerCase() === 'f') {
      e.preventDefault()
      toggleFullscreen()
    } else if (e.key.toLowerCase() === 'p' && videos.length > 1) {
      e.preventDefault()
      playlistOpen = !playlistOpen
      subtitleMenuOpen = false
    } else if (e.key.toLowerCase() === 'c') {
      e.preventDefault()
      subtitleMenuOpen = !subtitleMenuOpen
      playlistOpen = false
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} onpagehide={() => persistResumeCheckpoint(true)} />

<section
  bind:this={stageSection}
  class="video-stage rhine-theme"
  class:is-dark={theme === 'dark'}
  class:chrome-hidden={!chromeVisible}
  aria-label={t('视频播放器', 'Video player')}
  onfocusin={wakeChrome}
  onpointermove={handleStagePointerMove}
  onpointerdown={handleStagePointerMove}
>
  <header
    class="v-topbar"
    class:is-hidden={!chromeVisible}
  >
    <div class="v-bar-left">
      <button type="button" class="v-btn" onclick={close} title={t('返回档案室 (Esc)', 'Return to Archive (Esc)')}>
        {t('← 档案室', '← ARCHIVE')}
      </button>
      <span class="v-badge">
        <i class="v-pip"></i>
        {t('03 · 视频播放', '03 · MV PLAYBACK')}
      </span>
      {#if videos.length > 1 && activeVideoIdx >= 0}
        <span class="v-counter">
          {String(activeVideoIdx + 1).padStart(2, '0')} / {String(videos.length).padStart(2, '0')}
        </span>
      {/if}
      <span class="v-title" title={item.title}>{item.title}</span>
    </div>

    <div class="v-bar-right">
      <button
        type="button"
        class="v-res-chip v-fps-btn"
        onclick={cycleFpsPreset}
        title={t('视频分辨率与实测帧率（点击调整帧率）', 'Video resolution & measured frame rate (click to adjust FPS)')}
      >
        {resLabel} · {detectedFps}FPS
      </button>
      {#if audioTracksList.length > 1}
        <label class="v-track-select">
          <span>{t('音轨', 'AUDIO')}</span>
          <select value={activeAudioTrackId} onchange={(e) => selectNativeAudioTrack(e.currentTarget.value)}>
            {#each audioTracksList as tr, i (tr.id)}
              <option value={tr.id}>
                {tr.label || `${t('音轨', 'TRACK')} ${i + 1}${tr.language ? ` (${tr.language.toUpperCase()})` : ''}`}
              </option>
            {/each}
          </select>
        </label>
      {/if}
      {#if videos.length > 1}
        <button
          type="button"
          class="v-btn"
          class:active={playlistOpen}
          aria-expanded={playlistOpen}
          onclick={() => {
            playlistOpen = !playlistOpen
            subtitleMenuOpen = false
          }}
          title={t('档案视频列表 (P)', 'Case Video Playlist (P)')}
        >
          {t('列表', 'LIST')} ({videos.length})
        </button>
      {/if}
      {#if queue.length > 1}
        <label class="v-track-select">
          <span>{t('背景音乐', 'BGM TRACK')}</span>
          <select value={currentId ?? ''} onchange={(e) => onTrack(e.currentTarget.selectedIndex)}>
            {#each queue as track (track.itemId)}
              <option value={track.itemId}>{track.assetPath.split(/[\\/]/).pop()}</option>
            {/each}
          </select>
        </label>
      {/if}
      <button
        type="button"
        class="v-btn"
        onclick={captureSnapshot}
        disabled={videoW <= 0}
        title={t('将当前画面另存为 PNG', 'Capture Current Frame as PNG')}
      >
        {t('截图', 'SNAP')}
      </button>
      <button
        type="button"
        class="v-btn"
        class:active={isFullscreen}
        onclick={toggleFullscreen}
        title={t('切换全屏 (F)', 'Fullscreen (F)')}
      >
        {isFullscreen ? t('退出全屏', 'EXIT FULL') : t('全屏', 'FULL')}
      </button>
    </div>
  </header>

  <div
    class="v-surface"
    role="presentation"
    onclick={togglePlayPause}
    ondblclick={toggleFullscreen}
  >
    <!-- svelte-ignore a11y_media_has_caption (local files may have embedded caption tracks) -->
    <video
      bind:this={video}
      playsinline
      crossorigin="anonymous"
      onloadedmetadata={() => {
        if (!video || !loaded || loaded.itemId !== item.itemId || video.readyState < 1) return
        loaded.ready = true
        const rawDur = Number.isFinite(video.duration) ? video.duration : 0
        duration = rawDur > 0 ? rawDur : 0
        videoW = video.videoWidth || item.width || 0
        videoH = video.videoHeight || item.height || 0
        buffering = false
        syncAudioTracks(video)
        const saved = matchingVideoResume(resumeMap[loaded.itemId], loaded.bytes, duration)
        const resumeTarget = saved?.seconds ?? (initialResumeSec > 1 && duration > 0 && initialResumeSec < duration - 5 ? initialResumeSec : 0)
        if (resumeTarget > 0 && duration > 0 && resumeTarget < duration) {
          video.currentTime = resumeTarget
          currentTime = resumeTarget
          resumedFromSec = resumeTarget
          window.clearTimeout(resumeToastTimer)
          resumeToastTimer = window.setTimeout(() => {
            resumedFromSec = null
          }, 4500)
        }
      }}
      ontimeupdate={() => {
        if (!video || draggingSeek || !loaded?.ready) return
        currentTime = video.currentTime
        persistResumeCheckpoint(false)
      }}
      onprogress={() => {
        if (!video) return
        const ranges: Array<[number, number]> = []
        for (let i = 0; i < video.buffered.length; i++) {
          ranges.push([video.buffered.start(i), video.buffered.end(i)])
        }
        bufferedPct = computeBufferedPercent(ranges, video.currentTime, duration || video.duration)
      }}
      onplay={() => {
        playing = true
        buffering = false
        frameStepped = false
        wakeChrome()
      }}
      onpause={() => {
        if (!loaded?.ready || !video?.paused) return
        playing = false
        chromeAwake = true
        persistResumeCheckpoint(true)
      }}
      onwaiting={() => {
        buffering = true
      }}
      onplaying={() => {
        playing = true
        buffering = false
      }}
      oncanplay={() => {
        buffering = false
      }}
      onended={handleVideoEnded}
      onerror={() => {
        if (video?.error && loaded && !loaded.stream) failPlayback()
      }}
      aria-label={item.title}
    ></video>

    {#if activeCues.length > 0}
      <div
        class="v-sub-overlay"
        class:beside-panel={subtitleMenuOpen || playlistOpen}
        class:dock-raised={chromeVisible}
        class:is-sm={subtitleSize === 'sm'}
        class:is-lg={subtitleSize === 'lg'}
        aria-live="off"
      >
        {#each activeCues as cue (cue.id)}
          <div class="v-sub-line">{cue.text}</div>
        {/each}
      </div>
    {/if}

    {#if buffering && !closing}
      <div class="v-status-badge" aria-live="polite">
        <span class="v-pip"></span>
        <span>{t('正在缓冲…', 'BUFFERING STREAM…')}</span>
      </div>
    {:else if !playing && duration > 0}
      <div class="v-center-pause" aria-hidden="true">▶</div>
    {/if}

    {#if hudText}
      {#key hudSeq}
        <div class="v-hud-toast" role="status">{hudText}</div>
      {/key}
    {/if}
  </div>

  {#if resumedFromSec !== null}
    <div class="v-resume-pill" role="status">
      <span class="v-pip"></span>
      <span>{t('已续播至', 'RESUMED AT')} {formatVideoTime(resumedFromSec)}</span>
      <button
        type="button"
        class="v-btn"
        onclick={() => {
          seekTo(0)
          clearVideoResume(item.itemId)
          resumeMap = listVideoResumes()
          resumedFromSec = null
        }}
      >
        {t('从头播放 ↺', 'RESTART ↺')}
      </button>
    </div>
  {/if}

  {#if playlistOpen && videos.length > 1}
    <aside class="v-playlist-drawer" aria-label={t('档案视频列表', 'Case Video Playlist')}>
      <div class="v-drawer-head">
        <span>{t('播放列表', 'PLAYLIST')} · {String(Math.max(1, activeVideoIdx + 1)).padStart(2, '0')}/{String(videos.length).padStart(2, '0')}</span>
        <button type="button" class="v-btn icon-sm" onclick={() => (playlistOpen = false)} aria-label={t('关闭播放列表', 'Close playlist')}>×</button>
      </div>
      <div class="v-drawer-list" bind:this={drawerListEl}>
        {#each videos as vid, idx (vid.itemId)}
          {@const saved = matchingVideoResume(resumeMap[vid.itemId], vid.bytes)}
          {@const pct = formatResumePct(saved)}
          <button
            type="button"
            class="v-playlist-row"
            class:active={vid.itemId === item.itemId}
            disabled={!vid.online}
            onclick={() => {
              if (vid.itemId !== item.itemId && onSelectVideo) {
                onSelectVideo(vid.itemId)
              }
            }}
          >
            <span class="v-pl-idx">{String(idx + 1).padStart(2, '0')}</span>
            <span class="v-pl-thumb">
              {#if vid.thumbUrl}
                <img src={vid.thumbUrl} alt="" />
              {:else}
                <span>MV</span>
              {/if}
            </span>
            <span class="v-pl-meta">
              <b>{vid.title}</b>
              <small>{vid.durationText ?? (vid.online ? t('在线', 'ONLINE') : t('离线', 'OFFLINE'))}{saved ? ` · ${t('续播', 'RESUME')} ${formatVideoTime(saved.seconds)}` : ''}</small>
              {#if pct > 0}
                <span class="v-pl-resume-rail"><span style={`width:${pct}%`}></span></span>
              {/if}
            </span>
          </button>
        {/each}
      </div>
    </aside>
  {/if}

  {#if subtitleMenuOpen}
    <div class="v-sub-popover" role="dialog" aria-label={t('字幕轨道与时间校准', 'Subtitle tracks and timing')}>
      <div class="v-drawer-head">
        <span>{t('字幕 · CC', 'SUBTITLES · CC')}</span>
        <button type="button" class="v-btn icon-sm" onclick={() => (subtitleMenuOpen = false)} aria-label={t('关闭字幕菜单', 'Close subtitles menu')}>×</button>
      </div>
      <div class="v-sub-track-list">
        <button
          type="button"
          class="v-btn"
          class:active={activeSubtitleId === null}
          onclick={() => selectSubtitleTrack(null)}
        >
          {t('关闭', 'OFF')}
        </button>
        {#each subtitleTracks as sub (sub.id)}
          <button
            type="button"
            class="v-btn"
            class:active={activeSubtitleId === sub.id}
            onclick={() => selectSubtitleTrack(sub.id)}
            title={sub.fileName}
          >
            {sub.label}
          </button>
        {/each}
      </div>
      <div class="v-sub-controls">
        <div class="v-sub-offset">
          <span>{t('偏移', 'OFFSET')} {subtitleOffsetSec >= 0 ? '+' : ''}{subtitleOffsetSec.toFixed(1)}s</span>
          <button type="button" class="v-btn icon-sm" onclick={() => (subtitleOffsetSec = Number((subtitleOffsetSec - 0.5).toFixed(1)))}>-0.5</button>
          <button type="button" class="v-btn icon-sm" onclick={() => (subtitleOffsetSec = Number((subtitleOffsetSec - 0.1).toFixed(1)))}>-0.1</button>
          <button type="button" class="v-btn icon-sm" onclick={() => (subtitleOffsetSec = 0)}>0</button>
          <button type="button" class="v-btn icon-sm" onclick={() => (subtitleOffsetSec = Number((subtitleOffsetSec + 0.1).toFixed(1)))}>+0.1</button>
          <button type="button" class="v-btn icon-sm" onclick={() => (subtitleOffsetSec = Number((subtitleOffsetSec + 0.5).toFixed(1)))}>+0.5</button>
        </div>
        <div class="v-sub-offset">
          <span>{t('字号', 'SIZE')}</span>
          {#each (['sm', 'md', 'lg'] as const) as sz}
            <button
              type="button"
              class="v-btn icon-sm"
              class:active={subtitleSize === sz}
              onclick={() => (subtitleSize = sz)}
            >
              {t(({ sm: '小', md: '中', lg: '大' })[sz], sz.toUpperCase())}
            </button>
          {/each}
          <button type="button" class="v-btn" onclick={() => subtitleFileInput?.click()}>{t('+ 导入 .SRT/.ASS', '+ LOAD .SRT/.ASS')}</button>
        </div>
      </div>
      <input
        bind:this={subtitleFileInput}
        type="file"
        accept=".srt,.ass,.ssa,.vtt"
        hidden
        onchange={handleSubtitleFilePick}
      />
    </div>
  {/if}

  <footer
    class="v-dock"
    class:is-hidden={!chromeVisible}
  >
    <div
      class="v-scrubber"
      role="slider"
      tabindex="0"
      aria-label={t('调整视频进度', 'Seek video timeline')}
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={currentTime}
      onpointerdown={(e) => {
        draggingSeek = true
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        seekFromPointer(e)
      }}
      onpointermove={(e) => {
        updateHoverSeek(e)
        if (draggingSeek) seekFromPointer(e)
      }}
      onpointerup={() => {
        draggingSeek = false
      }}
      onpointercancel={() => {
        draggingSeek = false
      }}
      onpointerleave={() => {
        hoverSeekFrac = null
      }}
    >
      <div class="v-scrub-track">
        <div class="v-scrub-buffered" style={`width:${bufferedPct.toFixed(2)}%`}></div>
        <div class="v-scrub-elapsed" style={`width:${progressPct.toFixed(2)}%`}></div>
        <span class="v-scrub-head" style={`left:${progressPct.toFixed(2)}%`}></span>
      </div>
      {#if hoverSeekFrac !== null && duration > 0}
        <div class="v-scrub-tooltip" style={`left:${(hoverSeekFrac * 100).toFixed(2)}%`}>
          {formatVideoTime(hoverSeekFrac * duration)}
        </div>
      {/if}
    </div>

    <div class="v-transport-row">
      <div class="v-group">
        {#if videos.length > 1 && onSelectVideo}
          <button
            type="button"
            class="v-btn icon-sm"
            onclick={() => selectAdjacentVideo(-1)}
            title={t('上一个视频', 'Previous Video')}
          >
            |◀
          </button>
        {/if}
        <button
          type="button"
          class="v-btn primary-play"
          onclick={togglePlayPause}
          title={t('播放或暂停（空格）', 'Play / Pause (Space)')}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        {#if videos.length > 1 && onSelectVideo}
          <button
            type="button"
            class="v-btn icon-sm"
            onclick={() => selectAdjacentVideo(1)}
            title={t('下一个视频', 'Next Video')}
          >
            ▶|
          </button>
        {/if}

        <button type="button" class="v-btn" onclick={() => seekBy(-5)} title={t('后退 5 秒 (←)', 'Back 5s (←)')}>-5s</button>
        <button type="button" class="v-btn" onclick={() => seekBy(5)} title={t('前进 5 秒 (→)', 'Forward 5s (→)')}>+5s</button>
        <button type="button" class="v-btn" onclick={() => stepFrame(-1)} title={t('上一帧 (,)', 'Prev Frame (,)')}>‹F</button>
        <button type="button" class="v-btn" onclick={() => stepFrame(1)} title={t('下一帧 (.)', 'Next Frame (.)')}>F›</button>

        <button
          type="button"
          class="v-timecode"
          onclick={() => (showRemaining = !showRemaining)}
          title={t('切换已播放或剩余时间', 'Toggle Elapsed / Remaining Timecode')}
        >
          <span>{frameStepped || !playing ? formatVideoTimecode(currentTime, detectedFps) : formatVideoTime(currentTime)}</span>
          <span class="v-sep">/</span>
          <span class="v-muted">
            {showRemaining && duration > 0
              ? `-${formatVideoTime(Math.max(0, duration - currentTime))}`
              : formatVideoTime(duration)}
          </span>
        </button>
      </div>

      <div class="v-group">
        <button
          type="button"
          class="v-btn"
          class:active={Boolean(activeSubtitleId) || subtitleMenuOpen}
          aria-expanded={subtitleMenuOpen}
          onclick={() => {
            subtitleMenuOpen = !subtitleMenuOpen
            playlistOpen = false
          }}
          title={t('设置字幕 (C)', 'Subtitles / Closed Captions (C)')}
        >
          {t('字幕', 'CC')}{subtitleTracks.length > 0 ? ` (${subtitleTracks.length})` : ''}
        </button>
        {#if videos.length > 1}
          <button
            type="button"
            class="v-btn"
            class:active={autoNext}
            onclick={() => {
              autoNext = saveVideoAutoNext(!autoNext)
              wakeChrome()
            }}
            title={t('播完后自动播放下一个视频', 'Auto-advance to next video when current finishes')}
          >
            {t('自动连播', 'AUTO NEXT')}
          </button>
        {/if}
        <button
          type="button"
          class="v-btn"
          onclick={() => setSpeed(nextPlaybackRate(playbackRate))}
          title={t('切换播放速度 ([ / ])', 'Cycle Playback Speed ([ / ])')}
        >
          {playbackRate}×
        </button>
        <button
          type="button"
          class="v-btn"
          class:active={looping}
          onclick={toggleLoop}
          title={t('切换单片循环', 'Toggle Loop')}
        >
          {t('循环', 'LOOP')}
        </button>
        {#if pipSupported}
          <button
            type="button"
            class="v-btn"
            class:active={pipActive}
            onclick={togglePip}
            title={t('画中画', 'Picture-in-Picture')}
          >
            {t('画中画', 'PIP')}
          </button>
        {/if}

        <div class="v-vol-box">
          <button
            type="button"
            class="v-btn"
            class:active={effectiveMuted}
            onclick={handleMuteClick}
            title={t('切换静音 (M)', 'Mute / Unmute (M)')}
          >
            {effectiveMuted ? t('静音', 'MUTE') : `${t('音量', 'VOL')} ${Math.round(effectiveVol * 100)}`}
          </button>
          <div
            class="v-vol-rail-wrap"
            role="slider"
            tabindex="0"
            aria-label={t('视频音量', 'Video volume')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((effectiveMuted ? 0 : effectiveVol) * 100)}
            onpointerdown={(e) => {
              draggingVol = true
              ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
              volumeFromPointer(e)
            }}
            onpointermove={(e) => {
              if (draggingVol) volumeFromPointer(e)
            }}
            onpointerup={() => {
              draggingVol = false
            }}
            onpointercancel={() => {
              draggingVol = false
            }}
            onwheel={(e) => {
              e.preventDefault()
              const delta = e.deltaY < 0 ? 0.05 : -0.05
              const next = Math.min(1, Math.max(0, effectiveVol + delta))
              if (onChangeVolume) onChangeVolume(next)
              else localVol = next
              if (next > 0.005 && effectiveMuted) handleMuteClick()
              wakeChrome()
            }}
          >
            <div class="v-vol-rail">
              <div
                class="v-vol-fill"
                style={`width:${((effectiveMuted ? 0 : effectiveVol) * 100).toFixed(1)}%`}
              ></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </footer>
</section>

<style>
  .video-stage {
    position: relative;
    container-type: inline-size;
    width: 100%;
    height: 100%;
    background: #070807;
    color: var(--rh-fg);
    font-family: var(--rh-font);
    overflow: hidden;
    user-select: none;
  }

  .video-stage * {
    box-sizing: border-box;
    border-radius: 0;
  }

  .video-stage.chrome-hidden {
    cursor: none;
  }

  .v-surface {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #070807;
  }

  .v-surface video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    background: #070807;
  }

  .v-topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    z-index: 4;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    height: 48px;
    padding: 0 20px;
    background: linear-gradient(180deg, rgba(11, 11, 10, 0.92), rgba(11, 11, 10, 0.45));
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    color: #f2f0ea;
    transition: opacity 220ms ease, transform 220ms ease;
  }

  .v-topbar.is-hidden:not(:has(:focus-visible)) {
    opacity: 0;
    transform: translateY(-10px);
    pointer-events: none;
  }

  .v-bar-left,
  .v-bar-right,
  .v-group {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .v-bar-left {
    flex: 1 1 0;
  }

  .v-bar-right {
    flex: 0 0 auto;
  }

  .v-badge {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
    white-space: nowrap;
  }

  .v-pip {
    width: 6px;
    height: 6px;
    background: #ff7a01;
    display: inline-block;
  }

  .v-counter {
    font-size: 10px;
    font-weight: 700;
    color: #9e9d97;
    padding: 2px 7px;
    border-left: 2px solid #ff7a01;
    white-space: nowrap;
  }

  .v-title {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.06em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .v-res-chip {
    padding: 3px 8px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    font-size: 9px;
    letter-spacing: 0.1em;
    color: #cccac3;
    white-space: nowrap;
  }

  .v-track-select {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 9px;
    letter-spacing: 0.1em;
    color: #9e9d97;
    white-space: nowrap;
  }

  .v-track-select select {
    height: 28px;
    max-width: clamp(96px, 13cqw, 240px);
    text-overflow: ellipsis;
    padding: 0 8px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: rgba(18, 18, 17, 0.9);
    color: #f2f0ea;
    font: inherit;
    font-size: 9.5px;
  }

  @container (max-width: 1160px) {
    .v-badge { display: none; }
    .v-topbar, .v-bar-right { gap: 6px; }
    .v-track-select select { max-width: 11cqw; }
  }

  @container (max-width: 920px) {
    .v-topbar {
      flex-wrap: wrap;
      height: auto;
      min-height: 48px;
      padding-block: 6px;
    }
    .v-bar-left { flex-basis: 100%; }
    .v-bar-right { flex: 1 1 100%; flex-wrap: wrap; }
    .v-track-select select { max-width: 16cqw; }
  }

  .v-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    padding: 0 10px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: rgba(16, 16, 15, 0.65);
    color: #f2f0ea;
    font: inherit;
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.1em;
    cursor: pointer;
    white-space: nowrap;
    transition: border-color 110ms ease, background 110ms ease, color 110ms ease;
  }

  .v-btn:hover:not(:disabled) {
    border-color: #ff7a01;
    color: #ff7a01;
  }

  .v-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .v-btn.active {
    background: #f2f0ea;
    border-color: #f2f0ea;
    color: #0b0b0b;
    box-shadow: inset 3px 0 0 #ff7a01;
  }

  .v-btn.primary-play {
    min-width: 38px;
    border-color: #ff7a01;
    background: #ff7a01;
    color: #0b0b0b;
    font-weight: 700;
  }

  .v-btn.primary-play:hover {
    background: #ff8f29;
    border-color: #ff8f29;
    color: #0b0b0b;
  }

  .v-btn.icon-sm {
    padding: 0 8px;
  }

  .v-center-pause {
    position: absolute;
    width: 62px;
    height: 62px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px solid rgba(255, 255, 255, 0.24);
    background: rgba(11, 11, 10, 0.72);
    color: #ff7a01;
    font-size: 20px;
    pointer-events: none;
  }

  .v-status-badge,
  .v-hud-toast {
    position: absolute;
    top: 64px;
    left: 50%;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border: 1px solid rgba(255, 122, 1, 0.65);
    background: rgba(12, 12, 11, 0.88);
    color: #f2f0ea;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.14em;
    pointer-events: none;
    z-index: 5;
  }

  .v-dock {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 4;
    padding: 10px 20px 14px;
    background: linear-gradient(0deg, rgba(11, 11, 10, 0.95) 60%, rgba(11, 11, 10, 0.2));
    border-top: 1px solid rgba(255, 255, 255, 0.1);
    color: #f2f0ea;
    display: grid;
    gap: 10px;
    transition: opacity 220ms ease, transform 220ms ease;
  }

  .v-dock.is-hidden:not(:has(:focus-visible)) {
    opacity: 0;
    transform: translateY(12px);
    pointer-events: none;
  }

  .v-scrubber {
    position: relative;
    height: 18px;
    display: flex;
    align-items: center;
    cursor: pointer;
    touch-action: none;
  }

  .v-scrub-track {
    position: relative;
    width: 100%;
    height: 3px;
    background: rgba(255, 255, 255, 0.18);
  }

  .v-scrubber:hover .v-scrub-track {
    height: 5px;
  }

  .v-scrub-buffered {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    background: rgba(255, 255, 255, 0.3);
  }

  .v-scrub-elapsed {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    background: #ff7a01;
  }

  .v-scrub-head {
    position: absolute;
    top: 50%;
    width: 8px;
    height: 12px;
    transform: translate(-50%, -50%);
    background: #f2f0ea;
    border: 1px solid #ff7a01;
  }

  .v-scrub-tooltip {
    position: absolute;
    bottom: 22px;
    transform: translateX(-50%);
    padding: 2px 6px;
    background: #141413;
    border: 1px solid #ff7a01;
    color: #f2f0ea;
    font-size: 9.5px;
    letter-spacing: 0.08em;
    pointer-events: none;
  }

  .v-transport-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .v-timecode {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: transparent;
    color: #f2f0ea;
    font: inherit;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.08em;
    cursor: pointer;
    white-space: nowrap;
  }

  .v-sep,
  .v-muted {
    color: #96958e;
  }

  .v-vol-box {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .v-vol-rail-wrap {
    width: 78px;
    height: 24px;
    display: flex;
    align-items: center;
    cursor: pointer;
    touch-action: none;
  }

  .v-vol-rail {
    width: 100%;
    height: 3px;
    background: rgba(255, 255, 255, 0.22);
    position: relative;
  }

  .v-vol-fill {
    height: 100%;
    background: #ff7a01;
  }

  .video-stage:not(.is-dark) .v-topbar {
    background: linear-gradient(180deg, rgba(244, 243, 238, 0.96), rgba(244, 243, 238, 0.84));
    border-bottom-color: var(--rh-hair);
    color: var(--rh-fg);
  }

  .video-stage:not(.is-dark) .v-dock {
    background: linear-gradient(0deg, rgba(244, 243, 238, 0.97) 64%, rgba(244, 243, 238, 0.78));
    border-top-color: var(--rh-hair);
    color: var(--rh-fg);
  }

  .video-stage:not(.is-dark) .v-btn {
    border-color: var(--rh-hair);
    background: rgba(255, 255, 255, 0.85);
    color: var(--rh-fg);
  }

  .video-stage:not(.is-dark) .v-btn.active {
    background: var(--rh-fg);
    border-color: var(--rh-fg);
    color: var(--rh-bg);
  }

  .video-stage:not(.is-dark) .v-res-chip,
  .video-stage:not(.is-dark) .v-timecode {
    border-color: var(--rh-hair);
    color: var(--rh-fg);
  }

  .video-stage:not(.is-dark) .v-counter,
  .video-stage:not(.is-dark) .v-track-select,
  .video-stage:not(.is-dark) .v-sep,
  .video-stage:not(.is-dark) .v-muted {
    color: var(--rh-muted);
  }

  .video-stage:not(.is-dark) .v-track-select select {
    border-color: var(--rh-hair);
    background: var(--rh-bg);
    color: var(--rh-fg);
  }

  .video-stage:not(.is-dark) .v-scrub-track,
  .video-stage:not(.is-dark) .v-vol-rail {
    background: rgba(31, 32, 29, 0.18);
  }

  .video-stage:not(.is-dark) .v-scrub-buffered {
    background: rgba(31, 32, 29, 0.32);
  }

  .video-stage:not(.is-dark) .v-scrub-head {
    background: var(--rh-fg);
  }

  .video-stage:not(.is-dark) .v-status-badge,
  .video-stage:not(.is-dark) .v-hud-toast,
  .video-stage:not(.is-dark) .v-scrub-tooltip {
    background: rgba(244, 243, 238, 0.96);
    color: var(--rh-fg);
  }

  .v-fps-btn {
    background: rgba(16, 16, 15, 0.65);
    cursor: pointer;
  }

  .v-fps-btn:hover {
    border-color: #ff7a01;
    color: #ff7a01;
  }

  .v-sub-overlay {
    position: absolute;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    z-index: 4;
    display: grid;
    gap: 4px;
    justify-items: center;
    max-width: min(760px, 88vw);
    pointer-events: none;
    transition: bottom 200ms ease;
  }

  .v-sub-overlay.dock-raised {
    bottom: 92px;
  }

  @media (min-width: 800px) {
    .v-sub-overlay.beside-panel {
      left: calc(50% - 190px);
      width: max-content;
      max-width: calc(100% - 424px);
    }
  }

  .v-sub-line {
    overflow-wrap: anywhere;
    padding: 5px 12px;
    background: rgba(8, 9, 8, 0.78);
    border-left: 2px solid #ff7a01;
    color: #f6f5ef;
    font-size: 16px;
    font-weight: 600;
    line-height: 1.4;
    text-align: center;
    white-space: pre-wrap;
    text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9);
  }

  .v-sub-overlay.is-sm .v-sub-line {
    font-size: 13px;
  }

  .v-sub-overlay.is-lg .v-sub-line {
    font-size: 20px;
  }

  .v-resume-pill {
    position: absolute;
    left: 20px;
    bottom: 96px;
    z-index: 6;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 6px 10px;
    border: 1px solid #ff7a01;
    background: rgba(12, 12, 11, 0.92);
    color: #f2f0ea;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.1em;
  }

  .v-playlist-drawer {
    position: absolute;
    top: 48px;
    right: 0;
    bottom: 84px;
    width: min(320px, 86vw);
    z-index: 6;
    display: grid;
    grid-template-rows: auto 1fr;
    border-left: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(14, 14, 13, 0.96);
    color: #f2f0ea;
  }

  .v-drawer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.12em;
  }

  .v-drawer-list {
    overflow-y: auto;
    padding: 8px;
    display: grid;
    gap: 6px;
    align-content: start;
  }

  .v-playlist-row {
    display: grid;
    grid-template-columns: 24px 48px 1fr;
    align-items: center;
    gap: 8px;
    padding: 6px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.03);
    color: inherit;
    text-align: left;
    cursor: pointer;
  }

  .v-playlist-row:hover:not(:disabled),
  .v-playlist-row.active {
    border-color: #ff7a01;
    background: rgba(255, 122, 1, 0.12);
  }

  .v-pl-idx {
    font-size: 9.5px;
    color: #9e9d97;
    font-weight: 700;
  }

  .v-pl-thumb {
    width: 48px;
    height: 30px;
    background: #101012;
    border: 1px solid rgba(255, 255, 255, 0.14);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 8.5px;
    overflow: hidden;
  }

  .v-pl-thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .v-pl-meta {
    min-width: 0;
    display: grid;
    gap: 2px;
  }

  .v-pl-meta b {
    font-size: 10px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .v-pl-meta small {
    font-size: 8.5px;
    color: #9e9d97;
  }

  .v-pl-resume-rail {
    height: 2px;
    background: rgba(255, 255, 255, 0.16);
  }

  .v-pl-resume-rail span {
    display: block;
    height: 100%;
    background: #ff7a01;
  }

  .v-sub-popover {
    position: absolute;
    right: 20px;
    bottom: 92px;
    width: min(360px, calc(100vw - 40px));
    z-index: 7;
    border: 1px solid rgba(255, 255, 255, 0.18);
    background: rgba(14, 14, 13, 0.97);
    color: #f2f0ea;
    display: grid;
  }

  .v-sub-track-list {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 10px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  }

  .v-sub-controls {
    padding: 8px 10px;
    display: grid;
    gap: 6px;
  }

  .v-sub-offset {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
    font-size: 8.5px;
    color: #cccac3;
  }

  .video-stage:not(.is-dark) .v-playlist-drawer,
  .video-stage:not(.is-dark) .v-sub-popover,
  .video-stage:not(.is-dark) .v-resume-pill {
    background: rgba(244, 243, 238, 0.96);
    color: var(--rh-fg);
    border-color: var(--rh-hair);
  }
</style>
