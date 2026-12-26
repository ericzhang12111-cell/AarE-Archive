<script lang="ts">
  import { interfaceStyle } from '../style/interfacePreference.ts'
  import FusionIcon from '../style/FusionIcon.svelte'
  import { trackLabel } from '../style/trackLabel.ts'
  import { onDestroy, tick } from 'svelte'
  import type {
    AudioLyricsPayload,
    AudioOutputDevicesPayload,
    AudioStateEvent,
    AudioTelemetryFrame,
    AudioWaveformPayload,
    PlaybackSlice
  } from '../../shared/ipc.ts'
  import type { RenderQualityId } from '../style/types.ts'
  import SignalCanvas, {
    type RingModelMode,
    type SignalBaseMode,
    type SignalStripMode,
    type SignalTheme
  } from './SignalCanvas.svelte'
  import { PlayheadClock, formatTimeUs } from './clock.ts'
  import { getTrackLyrics, getTrackWaveform } from './audioController.ts'
  import {
    clearManualLrc,
    decodeLrcBytes,
    findActiveLyricIndex,
    lyricSeekUs,
    loadManualLrc,
    parseLrc,
    saveManualLrc,
    type LyricsSourceKind,
    type ParsedLyrics
  } from './lyrics.ts'
  import { resampleWaveform } from './waveform.ts'
  import { audioStateLabel, formatReplayGainLabel, type RepeatMode, type ReplayGainMode } from './queueModes.ts'
  import {
    applyEqPreset,
    buildM3u8Playlist,
    clampEqDb,
    EQ_BANDS,
    EQ_PRESETS,
    loadAudioEqConfig,
    matchEqPreset,
    saveAudioEqConfig,
    type AudioEqConfig,
    type EqPresetId
  } from './eqPresets.ts'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import {
    loadSignalRenderConfig,
    saveSignalRenderConfig,
    type Signal3DSubjectId,
    type SignalRenderConfig
  } from './signalRenderConfig.ts'
  import './signal.css'

  interface Props {
    audioState: AudioStateEvent
    telemetry: AudioTelemetryFrame | null
    queue?: PlaybackSlice[]
    active?: boolean
    trackTitles?: Record<string, string>
    caseTitle?: string
    archiveNo?: string
    theme?: SignalTheme
    locale?: AppLocale
    renderQuality?: RenderQualityId
    embedded?: boolean
    oscilloscopeEnabled?: boolean
    volume?: number
    muted?: boolean
    repeatMode?: RepeatMode
    shuffle?: boolean
    replayGainMode?: ReplayGainMode
    eqConfig?: AudioEqConfig
    outputDevices?: AudioOutputDevicesPayload | null
    switchingOutputDevice?: boolean
    onRefreshOutputDevices?: () => void
    onSelectOutputDevice?: (deviceId: string | null) => void
    loadWaveform?: (slice: PlaybackSlice, bins: number) => Promise<AudioWaveformPayload | null>
    loadLyrics?: (slice: PlaybackSlice) => Promise<AudioLyricsPayload | null>
    onPlay?: () => void
    onPause?: () => void
    onSeek?: (positionUs: number) => void
    onSelectTrack?: (index: number) => void
    onToggleShuffle?: () => void
    onCycleRepeat?: () => void
    onChangeReplayGain?: (mode: ReplayGainMode) => void
    onChangeEq?: (next: AudioEqConfig) => void
    onReorderQueue?: (fromIdx: number, toIdx: number) => void
    onRemoveQueueTrack?: (index: number) => void
    onClearQueue?: () => void
    onToggleOscilloscope?: (enabled: boolean) => void
    onChangeVolume?: (volume: number) => void
    onToggleMute?: () => void
    onBack?: () => void
  }

  let {
    audioState,
    telemetry,
    queue = [],
    active = true,
    trackTitles = {},
    caseTitle = 'SIGNAL BENCH',
    archiveNo = 'ARC-000',
    theme = 'dark',
    locale = 'zh',
    renderQuality = 'ultra',
    embedded = false,
    oscilloscopeEnabled = false,
    volume = 0.85,
    muted = false,
    repeatMode = 'off',
    shuffle = false,
    replayGainMode = 'off',
    eqConfig: controlledEqConfig,
    outputDevices = null,
    switchingOutputDevice = false,
    onRefreshOutputDevices,
    onSelectOutputDevice,
    loadWaveform = getTrackWaveform,
    loadLyrics = getTrackLyrics,
    onPlay,
    onPause,
    onSeek,
    onSelectTrack,
    onToggleShuffle,
    onCycleRepeat,
    onChangeReplayGain,
    onChangeEq,
    onReorderQueue,
    onRemoveQueueTrack,
    onClearQueue,
    onToggleOscilloscope,
    onChangeVolume,
    onToggleMute,
    onBack
  }: Props = $props()

  function t(zh: string, en: string) {
    return locale === 'en' ? en : zh
  }

  const eqNames = { flat: '平直', warm: '温暖', vocal: '人声', studio: '录音室', bass: '低音增强' }
  const sourceNames = { none: '无歌词', sidecar: '外置', embedded: '内嵌', manual: '手动' }
  const repeatLabel = $derived(repeatMode === 'one'
    ? t('单曲循环', 'Repeat one')
    : repeatMode === 'all' ? t('列表循环', 'Repeat all') : t('关闭循环', 'Repeat off'))

  let ringMode = $state<RingModelMode>('3d')
  let stripMode = $state<SignalStripMode>('spectrum')
  let baseMode = $state<SignalBaseMode>('trace')
  let showQueue = $state(true)
  let showLeftDrawer = $state(false)
  let rightTab = $state<'queue' | 'lyrics' | 'eq'>('queue')
  let showStageLyrics = $state(true)
  let internalEqConfig = $state<AudioEqConfig>(loadAudioEqConfig())
  const effectiveEq = $derived<AudioEqConfig>(controlledEqConfig ?? internalEqConfig)
  let m3uExportedNote = $state('')
  let signalRenderConfig = $state<SignalRenderConfig>(loadSignalRenderConfig())
  let customGlbUrl = $state<string | null>(null)
  let customFileInput = $state<HTMLInputElement | null>(null)
  let lrcFileInput = $state<HTMLInputElement | null>(null)
  let lyricsScrollEl = $state<HTMLDivElement | null>(null)
  let queueScrollEl = $state<HTMLDivElement | null>(null)
  let lastLyricsEl: HTMLElement | null = null
  let lastQueueEl: HTMLElement | null = null
  let draggingSeek = $state(false)
  let hoverSeekFrac = $state<number | null>(null)
  let draggingVolume = false
  let queueDragFrom = $state<number | null>(null)
  let queueDragOver = $state<number | null>(null)

  // Waveform state & bounded in-memory cache per slice key
  let waveformPeaks = $state.raw<number[]>([])
  const waveformCache = new Map<string, number[]>()
  const MAX_WAVEFORM_CACHE = 32
  let waveformSeq = 0

  // Lyrics state
  const EMPTY_LYRICS: ParsedLyrics = { synced: false, offsetMs: 0, meta: {}, lines: [] }
  let parsedLyrics = $state<ParsedLyrics>(EMPTY_LYRICS)
  let lyricsSource = $state<LyricsSourceKind>('none')
  const sourceLabel = $derived(t(sourceNames[lyricsSource], lyricsSource.toUpperCase()))
  let lyricsFileName = $state<string | null>(null)
  let lyricsLoading = $state(false)
  let lyricOffsetMs = $state(0)
  let lyricsRevision = $state(0)
  let lyricsSeq = 0
  let userScrolledLyricsAt = 0

  const activeSubject = $derived<Signal3DSubjectId>(
    customGlbUrl ? 'custom' : signalRenderConfig.subject
  )

  onDestroy(() => {
    waveformSeq++
    lyricsSeq++
    onToggleOscilloscope?.(false)
    if (customGlbUrl) {
      URL.revokeObjectURL(customGlbUrl)
      customGlbUrl = null
    }
  })

  const clock = new PlayheadClock()
  let shownTimeUs = $state(0)
  let rafClockId = 0

  $effect(() => {
    clock.syncState(audioState)
    shownTimeUs = clock.currentUs()
  })

  $effect(() => {
    if (telemetry) {
      clock.updateFromTelemetry(telemetry)
    }
  })

  $effect(() => {
    if (audioState.state !== 'playing') {
      if (rafClockId) {
        cancelAnimationFrame(rafClockId)
        rafClockId = 0
      }
      shownTimeUs = clock.sampleAt(performance.now())
      return
    }

    const tick = (now: number) => {
      shownTimeUs = clock.sampleAt(now)
      if (audioState.state === 'playing') {
        rafClockId = requestAnimationFrame(tick)
      } else {
        rafClockId = 0
      }
    }
    rafClockId = requestAnimationFrame(tick)
    return () => {
      if (rafClockId) {
        cancelAnimationFrame(rafClockId)
        rafClockId = 0
      }
    }
  })

  $effect(() => {
    if (oscilloscopeEnabled && stripMode !== 'scope') {
      stripMode = 'scope'
    }
  })

  const currentIdx = $derived(
    queue.findIndex((slice) => slice.itemId === audioState.currentItemId)
  )
  const fusion = $derived($interfaceStyle === 'fusion')
  function displayTitle(title: string, index: number) {
    return fusion && index >= 0 && index < queue.length
      ? trackLabel(title, caseTitle, String(index + 1).padStart(2, '0'))
      : title
  }
  const currentSlice = $derived<PlaybackSlice | null>(
    currentIdx >= 0
      ? queue[currentIdx]
      : (queue.find((slice) => slice.itemId === audioState.currentItemId) ?? null)
  )
  const currentSliceKey = $derived(
    currentSlice
      ? `${currentSlice.itemId}::${currentSlice.assetPath}::${currentSlice.startTicks}::${currentSlice.endTicks ?? 'end'}::${currentSlice.timebaseDen}`
      : ''
  )
  const currentTitle = $derived.by(() => {
    if (!audioState.currentItemId) return t('未载入曲目', 'NO TRACK LOADED')
    return trackTitles[audioState.currentItemId] ?? audioState.currentItemId
  })
  const nextTitle = $derived.by(() => {
    if (currentIdx >= 0 && currentIdx + 1 < queue.length) {
      const next = queue[currentIdx + 1]
      return trackTitles[next.itemId] ?? next.itemId
    }
    return t('队列结束', 'END OF QUEUE')
  })

  const peakDb = $derived.by(() => {
    const p = telemetry?.peak ?? 0
    return p > 1e-5 ? `${(20 * Math.log10(p)).toFixed(1)} dB` : '-INF'
  })
  const rmsDb = $derived.by(() => {
    const r = telemetry?.rms ?? 0
    return telemetry ? `${(-48 + r * 48).toFixed(1)} dB` : '-48.0 dB'
  })
  const corrText = $derived.by(() => {
    const c = telemetry?.correlation ?? 1
    return `${c >= 0 ? '+' : ''}${c.toFixed(2)} ${t('相关度', 'CORR')}`
  })
  const durUs = $derived(audioState.durationUs ?? 0)
  const progPct = $derived(durUs > 0 ? Math.min(100, Math.max(0, (shownTimeUs / durUs) * 100)) : 0)
  const hoverSeekTimeUs = $derived(
    hoverSeekFrac !== null && durUs > 0 ? Math.round(hoverSeekFrac * durUs) : null
  )
  const tracePeaks = $derived(resampleWaveform(waveformPeaks, 96))
  const activeLyricIdx = $derived(
    findActiveLyricIndex(parsedLyrics.lines, shownTimeUs, -lyricOffsetMs, parsedLyrics.offsetMs)
  )
  const activeStageLine = $derived(
    activeLyricIdx >= 0 ? (parsedLyrics.lines[activeLyricIdx] ?? null) : null
  )
  const outputRateLabel = $derived.by(() => {
    if (!outputDevices) return t('系统默认', 'SYSTEM DEFAULT')
    const khz = (outputDevices.activeSampleRate / 1000).toFixed(1)
    return `${khz} kHz · ${outputDevices.activeChannels}CH`
  })
  const lyricOffsetLabel = $derived(
    lyricOffsetMs === 0 ? '0.0s' : `${lyricOffsetMs > 0 ? '+' : ''}${(lyricOffsetMs / 1000).toFixed(1)}s`
  )

  // Fetch whole-track waveform overview for current slice
  $effect(() => {
    const slice = currentSlice
    const key = currentSliceKey
    const seq = ++waveformSeq
    if (!slice || !key) {
      waveformPeaks = []
      return
    }
    const cached = waveformCache.get(key)
    if (cached) {
      waveformPeaks = cached
      return
    }
    waveformPeaks = []
    void loadWaveform(slice, 200)
      .then((res) => {
        if (seq !== waveformSeq) return
        if (res && res.peaks.length > 0) {
          if (waveformCache.size >= MAX_WAVEFORM_CACHE) {
            const oldestKey = waveformCache.keys().next().value
            if (oldestKey !== undefined) waveformCache.delete(oldestKey)
          }
          waveformCache.set(key, res.peaks)
          waveformPeaks = res.peaks
        }
      })
      .catch(() => {
        // Non-fatal fallback: keep flat rail
      })
  })

  // Fetch synced/embedded/manual lyrics for current slice
  $effect(() => {
    void lyricsRevision
    const seq = ++lyricsSeq
    const slice = currentSlice
    const key = currentSliceKey
    if (!slice || !key) {
      parsedLyrics = EMPTY_LYRICS
      lyricsSource = 'none'
      lyricsFileName = null
      lyricsLoading = false
      return
    }

    const manual = loadManualLrc(slice.itemId)
    if (manual) {
      parsedLyrics = parseLrc(manual.rawText)
      lyricsSource = 'manual'
      lyricsFileName = manual.fileName
      lyricsLoading = false
      return
    }

    lyricsLoading = true
    parsedLyrics = EMPTY_LYRICS
    lyricsSource = 'none'
    lyricsFileName = null

    void loadLyrics(slice)
      .then((res) => {
        if (seq !== lyricsSeq) return
        if (res && res.rawText && res.rawText.trim().length > 0) {
          parsedLyrics = parseLrc(res.rawText)
          lyricsSource = res.source
          lyricsFileName = res.fileName
        } else {
          parsedLyrics = EMPTY_LYRICS
          lyricsSource = 'none'
          lyricsFileName = null
        }
      })
      .catch(() => {
        if (seq === lyricsSeq) {
          parsedLyrics = EMPTY_LYRICS
          lyricsSource = 'none'
          lyricsFileName = null
        }
      })
      .finally(() => {
        if (seq === lyricsSeq) lyricsLoading = false
      })
  })

  // Reset per-track manual offset tweak when track changes
  let prevOffsetKey = ''
  $effect(() => {
    if (currentSliceKey !== prevOffsetKey) {
      prevOffsetKey = currentSliceKey
      lyricOffsetMs = 0
    }
  })

  // Snap immediately on tab remount; smoothly auto-center active lyric line during playback
  $effect(() => {
    const idx = activeLyricIdx
    if (rightTab !== 'lyrics' || !lyricsScrollEl) {
      lastLyricsEl = null
      return
    }
    const isRemount = lyricsScrollEl !== lastLyricsEl
    lastLyricsEl = lyricsScrollEl
    if (idx < 0) return
    if (!isRemount && performance.now() - userScrolledLyricsAt < 3500) return
    void tick().then(() => {
      const el = lyricsScrollEl?.querySelector<HTMLElement>(`[data-lyric-idx="${idx}"]`)
      el?.scrollIntoView({ block: 'center', behavior: isRemount ? 'auto' : 'smooth' })
    })
  })

  // Keep active queue row visible without smooth-sweeping from top on tab remount
  $effect(() => {
    void audioState.currentItemId
    if (rightTab !== 'queue' || !queueScrollEl) {
      lastQueueEl = null
      return
    }
    const isRemount = queueScrollEl !== lastQueueEl
    lastQueueEl = queueScrollEl
    if (!isRemount && !audioState.currentItemId) return
    void tick().then(() => {
      queueScrollEl?.querySelector<HTMLElement>('.queue-row.active')?.scrollIntoView({
        block: 'nearest',
        behavior: 'auto'
      })
    })
  })

  function handleRenderConfigChange(next: SignalRenderConfig) {
    signalRenderConfig = saveSignalRenderConfig(next)
  }

  function handleSelectSubject(next: Signal3DSubjectId) {
    if (next === 'custom') {
      customFileInput?.click()
      return
    }
    if (customGlbUrl) {
      URL.revokeObjectURL(customGlbUrl)
      customGlbUrl = null
    }
    if (signalRenderConfig.subject !== next) {
      signalRenderConfig = saveSignalRenderConfig({
        ...signalRenderConfig,
        subject: next
      })
    }
  }

  function handleCustomGlbFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement | null
    const file = input?.files?.[0]
    if (!file) return
    if (customGlbUrl) URL.revokeObjectURL(customGlbUrl)
    customGlbUrl = URL.createObjectURL(file)
    ringMode = '3d'
    if (input) input.value = ''
  }

  async function handleManualLrcFile(e: Event) {
    const input = e.currentTarget as HTMLInputElement | null
    const file = input?.files?.[0]
    const slice = currentSlice
    if (!file || !slice) {
      if (input) input.value = ''
      return
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const rawText = decodeLrcBytes(bytes)
      if (rawText.trim().length > 0) {
        saveManualLrc(slice.itemId, rawText, file.name)
        lyricsRevision++
        rightTab = 'lyrics'
      }
    } finally {
      if (input) input.value = ''
    }
  }

  function handleClearManualLrc() {
    if (!currentSlice) return
    clearManualLrc(currentSlice.itemId)
    lyricsRevision++
  }

  function changeStrip(next: SignalStripMode) {
    stripMode = next
    onToggleOscilloscope?.(next === 'scope')
  }

  function seekFracFromPointer(e: PointerEvent): number | null {
    const el = e.currentTarget as HTMLElement | null
    if (!el || durUs <= 0) return null
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return null
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  }

  function seekToFrac(frac: number | null) {
    if (frac === null || durUs <= 0) return
    onSeek?.(Math.round(frac * durUs))
  }

  function volumeFromPointer(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement | null
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    onChangeVolume?.(frac)
  }

  function commitEq(next: AudioEqConfig) {
    const clean = saveAudioEqConfig(next)
    internalEqConfig = clean
    onChangeEq?.(clean)
  }

  function updateEqBand(idx: number, valDb: number) {
    const nextBands = effectiveEq.bandsDb.slice()
    nextBands[idx] = clampEqDb(valDb)
    commitEq({
      enabled: true,
      preset: matchEqPreset(nextBands),
      bandsDb: nextBands
    })
  }

  function selectEqPreset(presetId: Exclude<EqPresetId, 'custom'>) {
    commitEq(applyEqPreset(presetId, true))
  }

  function exportQueueM3u8() {
    if (queue.length === 0) return
    const text = buildM3u8Playlist(caseTitle || 'AarE Archive Queue', queue, trackTitles)
    const blob = new Blob([text], { type: 'audio/x-mpegurl;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    try {
      const safeName = (caseTitle || archiveNo || 'aare-queue')
        .replace(/[<>:"/\\|?*]+/g, '_')
        .slice(0, 64)
      const a = document.createElement('a')
      a.href = url
      a.download = `${safeName}.m3u8`
      a.rel = 'noopener'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      m3uExportedNote = locale === 'en' ? 'EXPORTED' : '已导出'
      window.setTimeout(() => (m3uExportedNote = ''), 2000)
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }
  }
  function stepPrevTrack() {
    if (!onSelectTrack || queue.length === 0) return
    if (repeatMode !== 'all' && currentIdx <= 0) return
    const prevIdx =
      repeatMode === 'all' && currentIdx <= 0
        ? queue.length - 1
        : Math.max(0, currentIdx - 1)
    onSelectTrack(prevIdx)
  }

  function stepNextTrack() {
    if (!onSelectTrack || queue.length === 0 || currentIdx < 0) return
    if (repeatMode !== 'all' && currentIdx >= queue.length - 1) return
    const nextIdx =
      repeatMode === 'all' && currentIdx >= queue.length - 1
        ? 0
        : Math.min(queue.length - 1, currentIdx + 1)
    onSelectTrack(nextIdx)
  }

  function handleSignalKeydown(e: KeyboardEvent) {
    if (!active || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }
    if (e.code === 'Space') {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A' || target.getAttribute('role') === 'slider')) {
        return
      }
      if (queue.length === 0 && !audioState.currentItemId) return
      e.preventDefault()
      if (audioState.state === 'playing') onPause?.()
      else onPlay?.()
      return
    }
    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault()
      onToggleMute?.()
      return
    }
    if (e.key === '[') {
      e.preventDefault()
      stepPrevTrack()
      return
    }
    if (e.key === ']') {
      e.preventDefault()
      stepNextTrack()
      return
    }
    if (e.key === 'ArrowLeft') {
      if (e.shiftKey) {
        e.preventDefault()
        stepPrevTrack()
      } else if (durUs > 0 && !(target && target.getAttribute('role') === 'slider')) {
        e.preventDefault()
        onSeek?.(Math.max(0, shownTimeUs - 5_000_000))
      }
      return
    }
    if (e.key === 'ArrowRight') {
      if (e.shiftKey) {
        e.preventDefault()
        stepNextTrack()
      } else if (durUs > 0 && !(target && target.getAttribute('role') === 'slider')) {
        e.preventDefault()
        onSeek?.(Math.min(durUs, shownTimeUs + 5_000_000))
      }
    }
  }
</script>

<svelte:window onkeydown={handleSignalKeydown} />
<div class="signal-shell rhine-theme" class:is-dark={theme === 'dark'} class:is-light={theme === 'light'}>
  <div class="signal-body">
    <!-- LEFT SWISS TELEMETRY & ANALYSIS LOG COLUMN -->
    <aside class="sig-left" class:is-open={showLeftDrawer} aria-label={t('信号分析数据', 'Signal Analysis Telemetry')}>
      <div class="sig-eyebrow">
        <i class="eyebrow-bar"></i>
        <span>{t('信号台 · 播放', 'SIGNAL SECTION · PLAYBACK')}</span>
      </div>

      <dl class="data-block">
        <dt>{t('频谱', 'SPECTRUM')}</dt><dd>{t('48 频段 / 60 FPS', '48 BANDS / 60 FPS')}</dd>
        <dt>{t('峰值', 'PEAK')}</dt><dd>{peakDb}</dd>
        <dt>RMS</dt><dd>{rmsDb}</dd>
        <dt>{t('立体声', 'STEREO')}</dt><dd>{corrText}</dd>
        <dt>{t('引擎', 'ENGINE')}</dt><dd>{audioStateLabel(audioState.state, locale, 'LIVE STREAM')}</dd>
      </dl>

      <div class="ana-card">
        <div class="ana-head">
          <span>{t('信号分析', 'ANALYSIS')}</span>
          <span class="ana-state" class:live={audioState.state === 'playing'}>
            {audioStateLabel(audioState.state, locale, 'ACTIVE')}
          </span>
        </div>
        <div class="ana-list">
          <div class="ana-row">
            <span>{t('解码 · 原生 PCM', 'DECODE · NATIVE PCM')}</span>
            <i class="chk"></i>
          </div>
          <div class="ana-row">
            <span>{t('FFT · 48 段频谱', 'FFT · 48-BAND SPECTRUM')}</span>
            <i class="chk"></i>
          </div>
          <div class="ana-row">
            <span>
              {ringMode === '2d'
                ? t('环形 · 二维矢量', 'RING · 2D SWISS VECTOR')
                : activeSubject === 'custom'
                  ? t('模型 · 自定义 GLB', 'MODEL · CUSTOM 3D GLB')
                  : t('莫比乌斯环 · WebGL 2', 'RING · 3D MÖBIUS WEBGL2')}
            </span>
            <i class="chk"></i>
          </div>
          <div class="ana-row">
            <span>{t('相位仪 · 中侧声道', 'SCOPE · MID / SIDE GONIOMETER')}</span>
            <i class="chk"></i>
          </div>
          <div class="ana-row next">
            <span title={nextTitle}>{t('下一曲', 'NEXT')} · {displayTitle(nextTitle, currentIdx + 1)}</span>
            <i class="chk acc"></i>
          </div>
        </div>
      </div>

      <div class="sig-output-card">
        <div class="sig-output-head">
          <span>{t('音频输出', 'AUDIO OUTPUT')}</span>
          <span class="sig-output-rate">{outputRateLabel}</span>
          <button
            type="button"
            class="sig-out-ref"
            disabled={switchingOutputDevice || !onRefreshOutputDevices}
            onclick={() => onRefreshOutputDevices?.()}
            title={t('刷新音频输出设备列表', 'Refresh audio output devices')}
          >
            ↻
          </button>
        </div>
        <select
          class="sig-select"
          aria-label={t('音频输出设备', 'Audio output device')}
          value={outputDevices?.selectedDeviceId ?? ''}
          disabled={!outputDevices || switchingOutputDevice || !onSelectOutputDevice}
          onchange={(e) => {
            const val = (e.currentTarget as HTMLSelectElement).value
            onSelectOutputDevice?.(val ? val : null)
          }}
        >
          <option value="">{t('系统默认', 'SYSTEM DEFAULT')}</option>
          {#each outputDevices?.devices ?? [] as dev (dev.id)}
            <option value={dev.id}>
              {dev.name}{dev.isDefault ? t(' [默认]', ' [DEF]') : ''} · {(dev.sampleRate / 1000).toFixed(1)}k
            </option>
          {/each}
        </select>
        <div
          class="sig-output-active"
          class:switching={switchingOutputDevice}
          title={outputDevices?.activeDeviceName ?? t('默认', 'DEFAULT')}
        >
          {switchingOutputDevice
            ? t('正在切换输出…', 'SWITCHING OUTPUT…')
            : (outputDevices?.activeDeviceName ?? t('系统默认设备', 'DEFAULT SYSTEM DEVICE'))}
        </div>
      </div>

      <div class="sig-controls">
        {#if !embedded && onBack}
          <button type="button" class="s-btn" onclick={() => onBack?.()}>{t('← 档案室', '← ARCHIVE')}</button>
        {/if}

        <div class="ctrl-row">
          <span>{t('模型', 'MODEL')}</span>
          <div class="seg" role="group" aria-label={t('环形模型模式', 'Ring model mode')}>
            <button type="button" class:active={ringMode === '3d'} onclick={() => (ringMode = '3d')}>
              <i class="sq"></i>3D
            </button>
            <button type="button" class:active={ringMode === '2d'} onclick={() => (ringMode = '2d')}>
              <i class="sq"></i>2D
            </button>
          </div>
        </div>

        {#if ringMode === '3d'}
          <div class="ctrl-row">
            <span>{t('主体', 'SUBJECT')}</span>
            <div class="seg" role="group" aria-label={t('三维模型主体', '3D model subject')}>
              <button
                type="button"
                class:active={activeSubject === 'mobius'}
                onclick={() => handleSelectSubject('mobius')}
              >
                {t('环', 'MÖB')}
              </button>
              <button
                type="button"
                class:active={activeSubject === 'custom'}
                onclick={() => customFileInput?.click()}
                title={t('载入本地 .glb / .gltf 3D 模型', 'Load a local .glb or .gltf 3D model')}
              >
                +GLB
              </button>
            </div>
          </div>
        {/if}
        <input
          bind:this={customFileInput}
          type="file"
          accept=".glb,.gltf"
          hidden
          onchange={handleCustomGlbFile}
        />
        <input
          bind:this={lrcFileInput}
          type="file"
          accept=".lrc,.txt"
          hidden
          onchange={handleManualLrcFile}
        />

        <div class="ctrl-row">
          <span>{t('分析', 'STRIP')}</span>
          <div class="seg" role="group" aria-label={t('环下方的可视化图表', 'Under ring visualizer')}>
            {#each [['spectrum', t('频谱', 'SPEC')], ['meters', t('电平', 'MTR')], ['scope', t('相位', 'SCP')], ['off', t('关', 'OFF')]] as [val, lbl]}
              <button
                type="button"
                class:active={stripMode === val}
                onclick={() => changeStrip(val as SignalStripMode)}
              >
                {lbl}
              </button>
            {/each}
          </div>
        </div>

        <div class="ctrl-row">
          <span>{t('底栏', 'BASE')}</span>
          <div class="seg" role="group" aria-label={t('底部信号图表', 'Bottom signal trace')}>
            {#each [['trace', t('波形', 'TRC')], ['history', t('历史', 'HST')], ['off', t('关', 'OFF')]] as [val, lbl]}
              <button
                type="button"
                class:active={baseMode === val}
                onclick={() => (baseMode = val as SignalBaseMode)}
              >
                {lbl}
              </button>
            {/each}
          </div>
        </div>

        <div class="ctrl-row">
          <span>{t('歌词', 'SUBS')}</span>
          <div class="seg" role="group" aria-label={t('舞台悬浮歌词', 'Stage floating lyrics')}>
            <button type="button" class:active={showStageLyrics} onclick={() => (showStageLyrics = true)}>
              {t('开', 'ON')}
            </button>
            <button type="button" class:active={!showStageLyrics} onclick={() => (showStageLyrics = false)}>
              {t('关', 'OFF')}
            </button>
          </div>
        </div>

        <div class="ctrl-row">
          <span title={t('ReplayGain 目标增益', 'ReplayGain target gain')}>RG · {formatReplayGainLabel(currentSlice, replayGainMode, locale)}</span>
          <div class="seg" role="group" aria-label={t('ReplayGain 响度标准化', 'ReplayGain loudness normalization')}>
            {#each [['off', t('关', 'OFF')], ['track', t('单曲', 'TRK')], ['album', t('专辑', 'ALB')]] as [val, lbl]}
              <button
                type="button"
                class:active={replayGainMode === val}
                onclick={() => onChangeReplayGain?.(val as ReplayGainMode)}
              >
                {lbl}
              </button>
            {/each}
          </div>
        </div>
      </div>
    </aside>

    <!-- CENTER 3D/2D MÖBIUS RING & WAVEFORM MONITOR -->
    <div class="signal-stage">
      <SignalCanvas
        {active}
        {locale}
        reserveLyrics={showStageLyrics && parsedLyrics.synced}
        themeMode={theme}
        {renderQuality}
        renderConfig={signalRenderConfig}
        subject={activeSubject}
        customModelUrl={customGlbUrl}
        {ringMode}
        {stripMode}
        {baseMode}
        {audioState}
        {telemetry}
        {shownTimeUs}
        {tracePeaks}
        onChangeModel={(m) => (ringMode = m)}
        onChangeStrip={changeStrip}
        onChangeBase={(b) => (baseMode = b)}
        onChangeRenderConfig={handleRenderConfigChange}
        onSelectSubject={handleSelectSubject}
        onRequestCustomGlb={() => customFileInput?.click()}
        onSeekUs={(us) => onSeek?.(us)}
      />

      {#if showStageLyrics && parsedLyrics.synced && activeStageLine && activeStageLine.text.trim().length > 0}
        <div class="stage-lyric-hud" class:no-base={baseMode === 'off'} aria-live="polite">
          <div class="stage-lyr-main">{activeStageLine.text}</div>
          {#if activeStageLine.translation}
            <div class="stage-lyr-sub">{activeStageLine.translation}</div>
          {/if}
        </div>
      {/if}

      {#if audioState.state === 'error' && audioState.message}
        <div class="signal-error" role="alert">
          {t('音频引擎异常', 'AUDIO ENGINE ERROR')} · {audioState.message}
        </div>
      {/if}
    </div>

    <!-- RIGHT SWISS SIGNAL PROFILE & QUEUE / LYRICS DOSSIER -->
    {#if showQueue}
      <aside class="signal-queue" aria-label={t('信号详情与播放队列', 'Signal Profile and Queue')}>
        <div class="sig-card-head">
          <span class="sq-fg"></span>
          <span>{t('信号档案', 'SIGNAL PROFILE')}</span>
          <span class="file-chip">{archiveNo}</span>
        </div>

        <div class="status-chips">
          <span class="chip-inv">{t('正在播放', 'NOW PLAYING')}</span>
          <span class="chip-acc"><i class="sq-acc"></i>PCM</span>
          <span class="chip-num">
            {currentIdx >= 0 ? String(currentIdx + 1).padStart(2, '0') : '00'} / {String(queue.length).padStart(2, '0')}
          </span>
          {#if fusion && durUs > 0}
            <span class="chip-num" title={t('曲目时长', 'Track length')}>{formatTimeUs(durUs)}</span>
          {/if}
        </div>

        <div class="track-head">
          <h2 title={currentTitle}>{displayTitle(currentTitle, currentIdx)}</h2>
          {#if !fusion || !currentSlice}<p>{currentSlice ? t('曲目信息已载入', 'TRACK INFORMATION LOADED') : t('在 01 档案室选择专辑', 'SELECT AN ALBUM IN 01 ARCHIVE')}</p>{/if}
          <small title={fusion ? caseTitle : undefined}><i class="sq-acc"></i>{caseTitle}</small>
        </div>

        <div class="profile-bar">
          <span>{t('详情', 'PROFILE')}</span>
          <span>{archiveNo}</span>
        </div>

        <dl class="profile-grid">
          <dt>{t('档案', 'CASE')}</dt><dd>{archiveNo}</dd>
          <dt>{t('曲目', 'TRACKS')}</dt><dd>{String(queue.length).padStart(2, '0')}</dd>
          <dt>{t('已播放', 'ELAPSED')}</dt><dd>{formatTimeUs(shownTimeUs)}</dd>
          <dt>{t('时长', 'LENGTH')}</dt><dd>{formatTimeUs(durUs)}</dd>
        </dl>

        <div class="dossier-tabs" role="tablist" aria-label={t('曲目详情面板', 'Signal dossier panel')}>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'queue'}
            class:active={rightTab === 'queue'}
            onclick={() => (rightTab = 'queue')}
          >
            <span>{t('队列', 'QUEUE')}</span>
            <span class="tab-cnt">{String(queue.length).padStart(2, '0')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'lyrics'}
            class:active={rightTab === 'lyrics'}
            onclick={() => (rightTab = 'lyrics')}
          >
            <span>{t('歌词', 'LYRICS')}</span>
            {#if parsedLyrics.lines.length > 0}
              <i class="lyr-dot" class:synced={parsedLyrics.synced}></i>
            {/if}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'eq'}
            class:active={rightTab === 'eq'}
            onclick={() => (rightTab = 'eq')}
          >
            <span>EQ</span>
            {#if effectiveEq.enabled}
              <i class="lyr-dot synced"></i>
            {/if}
          </button>
        </div>

        {#if rightTab === 'queue'}
          {#if queue.length > 0}
            <div class="queue-tools">
              <span class="qt-state">{shuffle ? t('随机顺序', 'SHUFFLED ORDER') : t('顺序播放', 'LINEAR ORDER')}</span>
              <div class="qt-actions">
                <button
                  type="button"
                  class="lyr-clear-btn"
                  onclick={exportQueueM3u8}
                  title={locale === 'en' ? 'Export current queue as .m3u8 playlist' : '导出当前播放队列为 .m3u8 播放列表'}
                >
                  {m3uExportedNote || t('导出 .M3U8', 'EXPORT .M3U8')}
                </button>
                {#if onClearQueue}
                  <button
                    type="button"
                    class="lyr-clear-btn"
                    onclick={() => onClearQueue?.()}
                    title={locale === 'en' ? 'Clear playback queue' : '清空当前播放队列'}
                  >
                    {t('清空', 'CLEAR')}
                  </button>
                {/if}
              </div>
            </div>
          {/if}
          <div class="queue-scroll" role="list" bind:this={queueScrollEl}>
            {#each queue as slice, idx (slice.itemId)}
              {@const isActive = slice.itemId === audioState.currentItemId}
              {@const isCue = slice.startTicks > 0 || slice.endTicks !== null}
              <div
                role="listitem"
                class="queue-row"
                class:active={isActive}
                class:is-drag-over={queueDragOver === idx && queueDragFrom !== idx}
                draggable={Boolean(onReorderQueue) && queue.length > 1}
                ondragstart={(e) => {
                  queueDragFrom = idx
                  e.dataTransfer?.setData('text/plain', String(idx))
                }}
                ondragover={(e) => {
                  if (!onReorderQueue) return
                  e.preventDefault()
                  queueDragOver = idx
                }}
                ondragleave={() => {
                  if (queueDragOver === idx) queueDragOver = null
                }}
                ondrop={(e) => {
                  e.preventDefault()
                  if (onReorderQueue && queueDragFrom !== null && queueDragFrom !== idx) {
                    onReorderQueue(queueDragFrom, idx)
                  }
                  queueDragFrom = null
                  queueDragOver = null
                }}
                ondragend={() => {
                  queueDragFrom = null
                  queueDragOver = null
                }}
              >
                <button
                  type="button"
                  class="queue-main"
                  onclick={() => onSelectTrack?.(idx)}
                  title={trackTitles[slice.itemId] ?? slice.title ?? slice.itemId}
                >
                  <span class="q-idx">{String(idx + 1).padStart(2, '0')}</span>
                  <span class="q-body">
                    <span class="q-title">{displayTitle(trackTitles[slice.itemId] ?? slice.title ?? slice.itemId, idx)}</span>
                    {#if slice.artist || isCue}
                      <span class="q-meta">
                        {#if isCue}<span class="q-cue">CUE</span>{/if}{slice.artist ?? ''}
                      </span>
                    {/if}
                  </span>
                </button>
                {#if onReorderQueue || onRemoveQueueTrack}
                  <div class="q-ops">
                    {#if onReorderQueue}
                      <button
                        type="button"
                        aria-label={t('上移曲目', 'Move track up')}
                        disabled={idx === 0}
                        onclick={() => onReorderQueue?.(idx, idx - 1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={t('下移曲目', 'Move track down')}
                        disabled={idx >= queue.length - 1}
                        onclick={() => onReorderQueue?.(idx, idx + 1)}
                      >
                        ↓
                      </button>
                    {/if}
                    {#if onRemoveQueueTrack}
                      <button
                        type="button"
                        aria-label={t('移除曲目', 'Remove track from queue')}
                        onclick={() => onRemoveQueueTrack?.(idx)}
                      >
                        ×
                      </button>
                    {/if}
                  </div>
                {/if}
              </div>
            {:else}
              <div class="q-empty">{t('队列为空', 'QUEUE EMPTY')}</div>
            {/each}
          </div>
        {:else if rightTab === 'eq'}
          <div class="eq-panel">
            <div class="eq-head">
              <button
                type="button"
                class="eq-power-btn"
                class:active={effectiveEq.enabled}
                onclick={() => commitEq({ ...effectiveEq, enabled: !effectiveEq.enabled })}
              >
                <i class="sq-acc"></i>
                {t('五段均衡器', '5-BAND EQ')} · {effectiveEq.enabled ? t('开', 'ON') : t('旁通', 'BYPASS')}
              </button>
              <button
                type="button"
                class="lyr-clear-btn"
                onclick={() => commitEq(applyEqPreset('flat', effectiveEq.enabled))}
                title={locale === 'en' ? 'Reset bands to 0 dB' : '全部频段归零'}
              >
                {t('重置', 'RESET')}
              </button>
            </div>

            <div class="eq-presets" role="group" aria-label={t('均衡器预设', 'EQ presets')}>
              {#each EQ_PRESETS as preset (preset.id)}
                <button
                  type="button"
                  class:active={effectiveEq.preset === preset.id}
                  onclick={() => selectEqPreset(preset.id)}
                >
                  {t(eqNames[preset.id], preset.label)}
                </button>
              {/each}
            </div>

            <div class="eq-bands">
              {#each EQ_BANDS as band, bIdx (band.freqHz)}
                {@const db = effectiveEq.bandsDb[bIdx] ?? 0}
                <div class="eq-band-row">
                  <span class="eq-freq">{band.label}</span>
                  <input
                    type="range"
                    min="-12"
                    max="12"
                    step="0.5"
                    value={db}
                    aria-label={`${band.label} ${t('均衡器增益（dB）', 'EQ gain in dB')}`}
                    oninput={(e) => updateEqBand(bIdx, Number((e.currentTarget as HTMLInputElement).value))}
                    ondblclick={() => updateEqBand(bIdx, 0)}
                  />
                  <span class="eq-db">{db > 0 ? `+${db.toFixed(1)}` : db.toFixed(1)}dB</span>
                </div>
              {/each}
            </div>

            <p class="eq-note">
              {locale === 'en'
                ? 'Real-time 64-bit biquad DSP in Rust output mixer (-12..+12 dB · double-click slider to zero).'
                : 'Rust 输出混音器内置 5 段高精度实时双二阶 EQ（-12 至 +12 dB，双击滑块归零）。'}
            </p>
          </div>
        {:else}
          <div class="lyr-toolbar">
            <span class="lyr-src" title={lyricsFileName ?? sourceLabel}>
              {lyricsLoading ? t('查找中…', 'SCAN…') : sourceLabel}
            </span>
            {#if parsedLyrics.synced}
              <div class="lyr-offset">
                <button type="button" onclick={() => (lyricOffsetMs -= 100)} title={t('歌词提前 0.1s', 'Show lyrics 0.1s earlier')}>-0.1</button>
                <button type="button" onclick={() => (lyricOffsetMs = 0)} title={t('重置时间偏移', 'Reset lyrics offset')}>
                  {lyricOffsetLabel}
                </button>
                <button type="button" onclick={() => (lyricOffsetMs += 100)} title={t('歌词延后 0.1s', 'Show lyrics 0.1s later')}>+0.1</button>
              </div>
            {/if}
            <button
              type="button"
              class="lyr-load-btn"
              disabled={!currentSlice}
              onclick={() => lrcFileInput?.click()}
              title={t('载入本地 .lrc 歌词文件', 'Load a local .lrc file')}
            >
              + LRC
            </button>
            {#if lyricsSource === 'manual'}
              <button
                type="button"
                class="lyr-clear-btn"
                onclick={handleClearManualLrc}
                title={t('移除手动载入的歌词', 'Remove manual lyrics')}
              >
                ×
              </button>
            {/if}
          </div>

          <div
            class="lyrics-scroll"
            bind:this={lyricsScrollEl}
            onscroll={() => {
              userScrolledLyricsAt = performance.now()
            }}
          >
            {#if lyricsLoading}
              <div class="lyr-empty">{t('正在查找歌词…', 'SCANNING LYRICS METADATA…')}</div>
            {:else if parsedLyrics.lines.length === 0}
              <div class="lyr-empty">
                <p>{t('未找到内嵌或外置歌词', 'NO EMBEDDED OR SIDECAR LYRICS')}</p>
                <small>{t('可手动载入对应的歌词文件', 'INSTRUMENTAL · CUE SLICE OR ARCHIVAL RECORDING')}</small>
                {#if currentSlice}
                  <button type="button" class="s-btn" onclick={() => lrcFileInput?.click()}>
                    {t('+ 导入 .LRC 文件', '+ LOAD .LRC FILE')}
                  </button>
                {/if}
              </div>
            {:else if !parsedLyrics.synced}
              <div class="lyr-unsynced-note">{t('纯文本歌词 · 无时间轴', 'UNSYNCED LYRICS · PLAIN TEXT')}</div>
              {#each parsedLyrics.lines as line (line.id)}
                <div class="lyric-plain">{line.text}</div>
              {/each}
            {:else}
              {#each parsedLyrics.lines as line, idx (line.id)}
                <button
                  type="button"
                  data-lyric-idx={idx}
                  class="lyric-row"
                  class:active={idx === activeLyricIdx}
                  class:interlude={line.text.length === 0}
                  onclick={() => {
                    if (line.timeUs !== null) {
                      userScrolledLyricsAt = 0
                      onSeek?.(lyricSeekUs(line.timeUs, lyricOffsetMs, parsedLyrics.offsetMs, durUs))
                    }
                  }}
                >
                  <span class="lyr-ts">{line.timeUs !== null ? formatTimeUs(lyricSeekUs(line.timeUs, lyricOffsetMs, parsedLyrics.offsetMs, durUs)) : '--:--'}</span>
                  <span class="lyr-body">
                    <span class="lyr-text">{line.text || '· · ·'}</span>
                    {#if line.translation}
                      <span class="lyr-tr">{line.translation}</span>
                    {/if}
                  </span>
                </button>
              {/each}
            {/if}
          </div>
        {/if}
      </aside>
    {/if}
  </div>

  <!-- SWISS TRANSPORT RAIL -->
  <footer class="signal-transport">
    <div class="transport-btns">
      <button
        type="button"
        class="s-btn mode-btn"
        class:active={shuffle}
        aria-pressed={shuffle}
        disabled={queue.length < 2 && !shuffle}
        onclick={() => onToggleShuffle?.()}
        title={t('随机播放', 'Shuffle')}
      >
        {#if fusion}<FusionIcon name="shuffle" label={t('随机播放', 'Shuffle')} />{:else}{t('随机', 'SHUF')}{/if}
      </button>
      <button
        type="button"
        class="s-btn"
        aria-label={t('上一曲', 'Previous track')}
        disabled={!onSelectTrack || queue.length === 0 || (repeatMode !== 'all' && currentIdx <= 0)}
        onclick={() => {
          const prevIdx =
            repeatMode === 'all' && currentIdx <= 0
              ? queue.length - 1
              : Math.max(0, currentIdx - 1)
          onSelectTrack?.(prevIdx)
        }}
      >
        {#if fusion}<FusionIcon name="previous" label={t('上一曲', 'Previous track')} solid />{:else}|◀{/if}
      </button>
      {#if audioState.state === 'playing'}
        <button type="button" class="s-btn primary" aria-label={t('暂停', 'Pause')} onclick={() => onPause?.()}>
          {#if fusion}<FusionIcon name="pause" label={t('暂停', 'Pause')} solid />{:else}❚❚{/if}
        </button>
      {:else}
        <button
          type="button"
          class="s-btn primary"
          aria-label={t('播放', 'Play')}
          disabled={queue.length === 0 && !audioState.currentItemId}
          onclick={() => onPlay?.()}
        >
          {#if fusion}<FusionIcon name="play" label={t('播放', 'Play')} solid />{:else}▶{/if}
        </button>
      {/if}
      <button
        type="button"
        class="s-btn"
        aria-label={t('下一曲', 'Next track')}
        disabled={!onSelectTrack || currentIdx < 0 || (repeatMode !== 'all' && currentIdx >= queue.length - 1)}
        onclick={() => {
          const nextIdx =
            repeatMode === 'all' && currentIdx >= queue.length - 1
              ? 0
              : Math.min(queue.length - 1, currentIdx + 1)
          onSelectTrack?.(nextIdx)
        }}
      >
        {#if fusion}<FusionIcon name="next" label={t('下一曲', 'Next track')} solid />{:else}▶|{/if}
      </button>
      <button
        type="button"
        class="s-btn mode-btn"
        class:active={repeatMode !== 'off'}
        onclick={() => onCycleRepeat?.()}
        title={repeatLabel}
      >
        {#if fusion}
          <FusionIcon name="repeat" label={repeatLabel} />
          {#if repeatMode === 'one'}<sup aria-hidden="true">1</sup>{/if}
        {:else}
          {repeatMode === 'one' ? t('单曲', 'RPT·1') : repeatMode === 'all' ? t('列表', 'RPT·ALL') : t('循环', 'RPT')}
        {/if}
      </button>
    </div>

    <span class="tr-time">{formatTimeUs(shownTimeUs)}</span>

    <div
      class="tr-seek"
      role="slider"
      tabindex="0"
      aria-label={t('调整播放进度', 'Seek audio timeline')}
      aria-valuemin={0}
      aria-valuemax={durUs}
      aria-valuenow={shownTimeUs}
      onpointerdown={(e) => {
        if (e.button !== 0 || durUs <= 0) return
        draggingSeek = true
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        const frac = seekFracFromPointer(e)
        hoverSeekFrac = frac
        seekToFrac(frac)
      }}
      onpointermove={(e) => {
        const frac = seekFracFromPointer(e)
        hoverSeekFrac = frac
        if (draggingSeek) seekToFrac(frac)
      }}
      onpointerleave={() => {
        if (!draggingSeek) hoverSeekFrac = null
      }}
      onpointerup={() => {
        draggingSeek = false
      }}
      onpointercancel={() => {
        draggingSeek = false
        hoverSeekFrac = null
      }}
      onkeydown={(e) => {
        if (!active || e.defaultPrevented || e.isComposing || durUs <= 0) return
        const stepUs = 5_000_000
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault()
          onSeek?.(Math.min(durUs, shownTimeUs + stepUs))
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault()
          onSeek?.(Math.max(0, shownTimeUs - stepUs))
        } else if (e.key === 'Home') {
          e.preventDefault()
          onSeek?.(0)
        } else if (e.key === 'End') {
          e.preventDefault()
          onSeek?.(durUs)
        }
      }}
    >
      <div class="tr-markers">
        {#if hoverSeekTimeUs !== null}
          <span class="tr-scrub">{t('定位', 'SCRUB')} {formatTimeUs(hoverSeekTimeUs)}</span>
        {:else}
          <span>{t('起点', 'START')}</span>
        {/if}
        <span class="tr-now" title={currentTitle}>{currentTitle}</span>
        <span>{t('终点', 'END')}</span>
      </div>
      <div class="tr-rail">
        <div class="tr-elapsed" style={`width:${progPct.toFixed(2)}%`}></div>
        {#if hoverSeekFrac !== null && durUs > 0}
          <span class="tr-hover-tick" style={`left:${(hoverSeekFrac * 100).toFixed(2)}%`}></span>
        {/if}
        <span class="tr-head" style={`left:${progPct.toFixed(2)}%`}></span>
      </div>
    </div>

    <span class="tr-time muted">{durUs > 0 ? `-${formatTimeUs(Math.max(0, durUs - shownTimeUs))}` : '--:--'}</span>

    <div class="sig-vol" class:is-muted={muted}>
      <button
        type="button"
        class="s-btn vol-btn"
        class:active={muted}
        onclick={() => onToggleMute?.()}
        title={muted ? t('取消静音', 'Unmute') : t('静音', 'Mute')}
      >
        {#if fusion}<FusionIcon name={muted ? 'muted' : 'volume'} label={muted ? t('取消静音', 'Unmute') : t('静音', 'Mute')} />{:else}{muted ? t('静音', 'MUTE') : t('音量', 'VOL')}{/if}
      </button>
      <div
        class="sig-vol-hit"
        role="slider"
        tabindex="0"
        aria-label={t('播放音量', 'Signal output volume')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round((muted ? 0 : volume) * 100)}
        onpointerdown={(e) => {
          draggingVolume = true
          ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
          volumeFromPointer(e)
        }}
        onpointermove={(e) => {
          if (draggingVolume) volumeFromPointer(e)
        }}
        onpointerup={() => { draggingVolume = false }}
        onpointercancel={() => { draggingVolume = false }}
        onwheel={(e) => {
          e.preventDefault()
          onChangeVolume?.(Math.min(1, Math.max(0, volume + (e.deltaY < 0 ? 0.05 : -0.05))))
        }}
        onkeydown={(e) => {
          if (!active || e.defaultPrevented || e.isComposing) return
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault()
            onChangeVolume?.(Math.min(1, volume + 0.05))
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault()
            onChangeVolume?.(Math.max(0, volume - 0.05))
          }
        }}
      >
        <div class="sig-vol-rail">
          <div class="sig-vol-fill" style={`width:${((muted ? 0 : volume) * 100).toFixed(1)}%`}></div>
          <span class="sig-vol-knob" style={`left:${((muted ? 0 : volume) * 100).toFixed(1)}%`}></span>
        </div>
      </div>
      <span class="sig-vol-num">{muted ? '0%' : `${Math.round(volume * 100)}%`}</span>
    </div>

    <button
      type="button"
      class="s-btn sig-left-toggle"
      class:active={showLeftDrawer}
      onclick={() => (showLeftDrawer = !showLeftDrawer)}
      title={t('切换信号分析与输出设备面板', 'Toggle Telemetry & Output Device Panel')}
    >
      {t('设备', 'IO')} {showLeftDrawer ? t('开', 'ON') : t('关', 'OFF')}
    </button>

    <button
      type="button"
      class="s-btn"
      class:active={showQueue}
      onclick={() => (showQueue = !showQueue)}
    >
      {t('详情', 'PROFILE')} {showQueue ? t('开', 'ON') : t('关', 'OFF')}
    </button>
  </footer>

  <!-- 38DP ARCHIVE STATUS LINE -->
  <div class="signal-statusline">
    <div class="ssl-left">
      <i class="ssl-bar"></i>
      <span>{t('信号台 · 播放', 'SIGNAL SECTION · PLAYBACK')}</span>
    </div>
    <div class="ssl-right">
      <span>{String(queue.length).padStart(2, '0')} {t('首', 'TRACKS')} · {archiveNo}</span>
      <span>AARE ARCHIVE</span>
      <i class="ssl-bar"></i>
    </div>
  </div>
</div>
