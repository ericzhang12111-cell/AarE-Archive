<script lang="ts">
  import type { AppLocale } from '../settings/settingsStore.ts'
  import { audioStateLabel } from './queueModes.ts'
  import { onMount } from 'svelte'
  import type { AudioStateEvent, AudioTelemetryFrame } from '../../shared/ipc.ts'
  import { shellColors } from '../../shared/tokens.ts'
  import type { RenderQualityId } from '../style/types.ts'
  import {
    INF_W,
    RING_GAP_LEN,
    RING_GAP_SPEED,
    TAU,
    sampleInf,
    spawnOrUpdatePulses,
    type RingPulse
  } from './ringMath.ts'
  import { formatTimeUs } from './clock.ts'
  import { SignalRing3D } from './SignalRing3D.ts'
  import {
    SIGNAL_LOOK_PRESET_LIST,
    applySignalLookPreset,
    createDefaultSignalRenderConfig,
    type Signal3DPerfStats,
    type Signal3DSubjectId,
    type SignalLookPresetId,
    type SignalMotionMode,
    type SignalRenderConfig
  } from './signalRenderConfig.ts'

  export type RingModelMode = '3d' | '2d'
  export type SignalStripMode = 'spectrum' | 'meters' | 'scope' | 'off'
  export type SignalBaseMode = 'trace' | 'history' | 'off'
  export type SignalTheme = 'light' | 'dark'

  interface CanvasPalette {
    bg: string
    fg: string
    fgSoft: string
    textMuted: string
    mark: string
    lineDim: string
    lineFaint: string
    hair: string
    panel: string
    well: string
    accent: string
    onAccent: string
  }

  const CANVAS_PALETTES: Record<SignalTheme, CanvasPalette> = {
    light: {
      bg: '#eeede7',
      fg: '#252821',
      fgSoft: '#4d4f49',
      textMuted: '#63665d',
      mark: '#8d9185',
      lineDim: '#8a8a84',
      lineFaint: '#cacac3',
      hair: '#d2d1cb',
      panel: '#f4f3ee',
      well: '#e3e2db',
      accent: shellColors.accent,
      onAccent: '#0b0b0b'
    },
    dark: {
      bg: '#0b0b0b',
      fg: '#f2f0ea',
      fgSoft: '#bbb9b4',
      textMuted: '#8c8b88',
      mark: '#8a8984',
      lineDim: '#73726f',
      lineFaint: '#393938',
      hair: '#30302f',
      panel: '#111110',
      well: '#121212',
      accent: shellColors.accent,
      onAccent: '#0b0b0b'
    }
  }

  interface Props {
    active?: boolean
    locale?: AppLocale
    reserveLyrics?: boolean
    themeMode?: SignalTheme
    renderQuality?: RenderQualityId
    renderConfig?: SignalRenderConfig
    subject?: Signal3DSubjectId
    customModelUrl?: string | null
    ringMode: RingModelMode
    stripMode: SignalStripMode
    baseMode: SignalBaseMode
    audioState: AudioStateEvent
    telemetry: AudioTelemetryFrame | null
    shownTimeUs: number
    tracePeaks?: Float32Array
    onChangeModel: (m: RingModelMode) => void
    onChangeStrip: (s: SignalStripMode) => void
    onChangeBase: (b: SignalBaseMode) => void
    onChangeRenderConfig?: (next: SignalRenderConfig) => void
    onSelectSubject?: (subject: Signal3DSubjectId) => void
    onRequestCustomGlb?: () => void
    onSeekUs: (us: number) => void
  }

  const DEFAULT_TRACE = new Float32Array(96).fill(0.28)
  const DEFAULT_RENDER_CFG = createDefaultSignalRenderConfig()

  let {
    active = true,
    locale = 'zh',
    reserveLyrics = false,
    themeMode = 'dark',
    renderQuality = 'ultra',
    renderConfig = DEFAULT_RENDER_CFG,
    subject = renderConfig.subject,
    customModelUrl = null,
    ringMode,
    stripMode,
    baseMode,
    audioState,
    telemetry,
    shownTimeUs,
    tracePeaks = DEFAULT_TRACE,
    onChangeModel,
    onChangeStrip,
    onChangeBase,
    onChangeRenderConfig,
    onSelectSubject,
    onRequestCustomGlb,
    onSeekUs
  }: Props = $props()

  function t(zh: string, en: string) {
    return locale === 'en' ? en : zh
  }

  const looks = { studio: '影棚', cinema: '电影', clinical: '精密' }
  const qualities = { balanced: '均衡', high: '高', ultra: '极致' }
  let canvasEl: HTMLCanvasElement | null = null
  let cachedCtx2d: CanvasRenderingContext2D | null = null
  let ring3dEl: HTMLDivElement | null = null
  let wrapEl: HTMLDivElement | null = null
  let ring3d: SignalRing3D | null = null
  let webglReady = $state(false)
  let modelError = $state(false)
  let modelErrorTimer = 0
  let rafId = 0
  let resizeObs: ResizeObserver | null = null
  let draggingTrace = false
  let draggingRing = false
  let panelsMenuOpen = $state(false)
  let fxMenuOpen = $state(false)

  function dismissMenu(e: KeyboardEvent) {
    if (!active || e.defaultPrevented || e.isComposing || e.key !== 'Escape') return
    if (!fxMenuOpen && !panelsMenuOpen) return
    e.preventDefault()
    e.stopImmediatePropagation()
    wrapEl?.querySelector<HTMLButtonElement>('.hud-btn[aria-expanded="true"]')?.focus()
    fxMenuOpen = panelsMenuOpen = false
  }
  let perfStats = $state<Signal3DPerfStats>({
    fps: 0,
    msaaSamples: 4,
    quality: 'ultra',
    triangles: 0,
    drawCalls: 0,
    idle: true
  })

  let ringTimeSec = 0
  let pulses: RingPulse[] = []
  const coolState = { value: 0 }
  let prevEnergy = 0
  let levelL = 0
  let levelR = 0
  let peakHoldL = 0
  let peakHoldR = 0
  let holdAgeL = 0
  let holdAgeR = 0
  let scopeGain = 1
  const HIST_LEN = 600
  const histRms = new Float32Array(HIST_LEN).fill(-1)
  const histPeak = new Float32Array(HIST_LEN).fill(0)
  let histHead = 0
  let histCount = 0
  let lastHistSampleMs = 0

  let traceBox = { x: 0, y: 0, w: 0, h: 0 }

  let lastTrackSig = ''
  $effect(() => {
    const sig = `${audioState.queueEpoch}:${audioState.currentItemId ?? ''}`
    if (sig !== lastTrackSig) {
      lastTrackSig = sig
      histRms.fill(-1)
      histPeak.fill(0)
      histHead = 0
      histCount = 0
      lastHistSampleMs = 0
    }
  })

  $effect(() => {
    ring3d?.setTheme(themeMode)
    wakeOrRender()
  })

  $effect(() => {
    const q = renderQuality
    ring3d?.setRenderQuality(q)
    wakeOrRender()
  })

  $effect(() => {
    const cfg = renderConfig
    ring3d?.setRenderConfig(cfg)
    wakeOrRender()
  })

  $effect(() => {
    const sub = subject
    const url = customModelUrl
    if (url) modelError = false
    ring3d?.setSubject(sub, url)
    wakeOrRender()
  })

  // Stay at 0 FPS when paused/idle/ended and camera settled; animate smoothly when playing or orbiting.
  $effect(() => {
    void locale
    void reserveLyrics
    void ringMode
    void stripMode
    void baseMode
    void audioState
    void telemetry
    void shownTimeUs
    void tracePeaks
    if (ringMode !== '3d') {
      fxMenuOpen = false
    }
    wakeOrRender()
  })

  function wakeOrRender(): void {
    // Merge prop, resize and asset updates into one frame. The tick stops
    // itself once playback and camera motion are both idle.
    if (active) startLoop()
    else stopLoop()
  }

  onMount(() => {
    if (ring3dEl) {
      try {
        ring3d = new SignalRing3D(ring3dEl, themeMode, renderQuality, renderConfig, {
          onWake: () => {
            webglReady = !!ring3d?.available
            wakeOrRender()
          },
          onStats: (stats) => { perfStats = stats },
          onModelError: () => {
            onSelectSubject?.('mobius')
            modelError = true
            window.clearTimeout(modelErrorTimer)
            modelErrorTimer = window.setTimeout(() => { modelError = false }, 4500)
          }
        })
        webglReady = ring3d.available
        ring3d.setSubject(subject, customModelUrl)
      } catch (err) {
        console.warn('[Signal] WebGL unavailable, using 2D', err)
        ring3d?.dispose()
        ring3d = null
        webglReady = false
        onChangeModel('2d')
      }
    }

    if (wrapEl) {
      resizeObs = new ResizeObserver(() => {
        resizeCanvas()
        wakeOrRender()
      })
      resizeObs.observe(wrapEl)
    }
    resizeCanvas()
    wakeOrRender()

    return () => {
      stopLoop()
      window.clearTimeout(modelErrorTimer)
      resizeObs?.disconnect()
      resizeObs = null
      ring3d?.dispose()
      ring3d = null
    }
  })

  function resizeCanvas(): void {
    if (!canvasEl || !wrapEl) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const rect = wrapEl.getBoundingClientRect()
    const w = Math.max(320, Math.round(rect.width))
    const h = Math.max(240, Math.round(rect.height))
    if (canvasEl.width !== Math.round(w * dpr)) canvasEl.width = Math.round(w * dpr)
    if (canvasEl.height !== Math.round(h * dpr)) canvasEl.height = Math.round(h * dpr)
    canvasEl.style.width = `${w}px`
    canvasEl.style.height = `${h}px`
  }

  function startLoop(): void {
    if (rafId) return
    let last = performance.now()
    const tick = (now: number) => {
      const playingNow = audioState.state === 'playing'
      const keep3d = ringMode === '3d' && (ring3d?.needsActiveLoop(playingNow) ?? false)
      if (!playingNow && !keep3d) {
        rafId = 0
        paintFrame(0)
        return
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
      last = now
      paintFrame(dt)
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
  }

  function stopLoop(): void {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  }

  function updateMetersAndHistory(dt: number, active: boolean): void {
    if (!active || dt <= 0) return
    const peak = telemetry?.peak ?? 0
    const rms = telemetry?.rms ?? 0
    const bass = telemetry?.bass ?? 0
    const corr = telemetry?.correlation ?? 1

    const sideBias = (1 - Math.abs(corr)) * 0.14
    const targetL = Math.min(1, rms + sideBias)
    const targetR = Math.min(1, Math.max(0, rms - sideBias * 0.5))
    levelL += (targetL - levelL) * Math.min(1, dt * (targetL > levelL ? 28 : 4))
    levelR += (targetR - levelR) * Math.min(1, dt * (targetR > levelR ? 28 : 4))

    holdAgeL += dt
    if (peak >= peakHoldL) {
      peakHoldL = peak
      holdAgeL = 0
    } else if (holdAgeL > 0.9) {
      peakHoldL = Math.max(peak, peakHoldL - dt * 0.6)
    }
    holdAgeR += dt
    if (peak * 0.96 >= peakHoldR) {
      peakHoldR = peak * 0.96
      holdAgeR = 0
    } else if (holdAgeR > 0.9) {
      peakHoldR = Math.max(peak * 0.96, peakHoldR - dt * 0.6)
    }

    const bands = telemetry?.bands
    let energy = bass
    if (bands && bands.length > 0) {
      const n = Math.min(14, bands.length)
      let sum = 0
      for (let bi = 0; bi < n; bi++) sum += bands[bi]
      energy = sum / 14
    }
    const surge = Math.max(0, energy - prevEnergy)
    prevEnergy = prevEnergy * 0.8 + energy * 0.2

    ringTimeSec += dt
    pulses = spawnOrUpdatePulses(pulses, dt, true, energy, surge, coolState)

    const now = performance.now()
    if (!lastHistSampleMs) lastHistSampleMs = now
    let due = Math.floor((now - lastHistSampleMs) / 100)
    lastHistSampleMs += due * 100
    due = Math.min(due, HIST_LEN)
    for (let k = 0; k < due; k++) {
      const recent = due <= 5 || k === due - 1
      histRms[histHead] = recent ? rms : -1
      histPeak[histHead] = recent ? peak : 0
      histHead = (histHead + 1) % HIST_LEN
      histCount = Math.min(HIST_LEN, histCount + 1)
    }
  }

  function paintFrame(dt: number): void {
    const canvas = canvasEl
    if (!canvas) return
    if (!cachedCtx2d) cachedCtx2d = canvas.getContext('2d')
    const ctx = cachedCtx2d
    if (!ctx) return

    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const W = canvas.width / dpr
    const H = canvas.height / dpr
    const tk = CANVAS_PALETTES[themeMode]
    const dark = themeMode === 'dark'
    const playing = audioState.state === 'playing'

    updateMetersAndHistory(dt, playing)

    ctx.save()
    ctx.scale(dpr, dpr)
    if (ringMode === '3d' && ring3d?.available) {
      ctx.clearRect(0, 0, W, H)
    } else {
      ctx.fillStyle = tk.bg
      ctx.fillRect(0, 0, W, H)
    }

    for (const [rx, ry] of [
      [16, 16],
      [W - 26, 16],
      [16, H - 26],
      [W - 26, H - 26]
    ]) {
      ctx.strokeStyle = tk.mark
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(rx - 4, ry + 0.5)
      ctx.lineTo(rx + 5, ry + 0.5)
      ctx.moveTo(rx + 0.5, ry - 4)
      ctx.lineTo(rx + 0.5, ry + 5)
      ctx.stroke()
    }

    const m = 42
    const cx = Math.round(W / 2)
    const traceH = 44
    const traceW = Math.min(W - 2 * m - 48, 980)
    const traceY = H - (baseMode === 'off' ? 28 : 48 + traceH)
    // Reserve two lyric lines for the entire synced track, including its
    // instrumental breaks, so changing lines never bumps the ring or meters.
    const top = ringMode === '3d' ? 76 : 62
    const bottom = traceY - (baseMode === 'off' ? 0 : 24) - (reserveLyrics ? 58 : 0)
    const room = Math.max(100, bottom - top)
    const ratio = stripMode === 'off' ? 0.48 : 0.58
    const pad = stripMode === 'off' ? 20 : 32
    const ringW = Math.round(Math.max(180, Math.min(720, W - 180, (room - pad) / ratio)))
    const ringY = Math.round(top + ringW * 0.24 + Math.max(0, room - ringW * ratio - pad) * 0.45)
    const specY = Math.round(ringY + ringW * 0.34)
    const specW = Math.round(ringW * 0.62)

    const bracketHalf = Math.max(ringW, specW) / 2
    const bx0 = Math.round(cx - bracketHalf - 38)
    const bx1 = Math.round(cx + bracketHalf + 38)
    const ringHalfH = ringW * 0.24
    const by0 = Math.round(ringY - ringHalfH - 12)
    const by1 = Math.round(stripMode === 'off' ? ringY + ringHalfH + 22 : specY + 28)

    ctx.fillStyle = tk.lineDim
    for (const [x, y, sx, sy] of [
      [bx0, by0, 1, 1],
      [bx1, by0, -1, 1],
      [bx0, by1, 1, -1],
      [bx1, by1, -1, -1]
    ] as const) {
      ctx.fillRect(sx > 0 ? x : x - 16, y, 16, 1)
      ctx.fillRect(x, sy > 0 ? y : y - 16, 1, 16)
    }

    const bands = telemetry?.bands
    const energy = bands
      ? bands.slice(0, 14).reduce((acc, v) => acc + v, 0) / 14
      : (telemetry ? telemetry.bass : 0)
    const bass = telemetry ? telemetry.bass : 0
    if (ringMode === '3d' && ring3d?.available) {
      ring3d.syncLayout(W, H, ringY, Math.max(180, ringW))
      ring3d.renderFrame(dt, {
        playing,
        energy,
        bass,
        surge: Math.max(0, energy - prevEnergy),
        pulses
      })
    } else {
      drawRing2D(ctx, cx, ringY, Math.max(180, ringW), tk, playing, bass)
    }

    if (stripMode === 'spectrum') {
      drawSpecStrip(ctx, cx, specY, specW, tk, playing)
    } else if (stripMode === 'meters') {
      drawMetersStrip(ctx, cx, specY - 4, specW, tk, playing)
    } else if (stripMode === 'scope') {
      drawScopeStrip(ctx, cx, specY + 4, specW, tk, playing)
    }

    const tx = Math.round(cx - traceW / 2)
    traceBox = { x: tx, y: traceY - 8, w: traceW, h: traceH + 16 }
    if (baseMode === 'trace') {
      drawSignalTrace(ctx, tx, traceY, traceW, traceH, tk)
    } else if (baseMode === 'history') {
      drawLevelHistory(ctx, tx, traceY, traceW, traceH, tk)
    } else {
      traceBox = { x: 0, y: 0, w: 0, h: 0 }
    }

    ctx.restore()
  }

  function drawRing2D(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    w: number,
    tk: CanvasPalette,
    playing: boolean,
    energy: number
  ): void {
    const breath = 1 + 0.006 * energy
    const sw = Math.max(14, (w * 0.56) / INF_W)
    const gapU = (ringTimeSec * RING_GAP_SPEED) % TAU
    const N = 360

    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(breath, breath)
    ctx.translate(-cx, -cy)
    ctx.lineCap = 'butt'
    ctx.lineJoin = 'round'

    const drawSegment = (u0: number, u1: number, col: string, lw: number) => {
      const parts: Array<[number, number]> = []
      let curA = u0
      const curB = u1
      for (const g of [gapU - TAU, gapU, gapU + TAU]) {
        const g1 = g + RING_GAP_LEN
        if (g1 <= curA || g >= curB) continue
        if (g > curA + 1e-4) parts.push([curA, g])
        curA = Math.max(curA, g1)
      }
      if (curB > curA + 1e-4) parts.push([curA, curB])

      ctx.strokeStyle = col
      ctx.lineWidth = lw
      for (const [a, b] of parts) {
        const steps = Math.max(2, Math.ceil(((b - a) / TAU) * N))
        ctx.beginPath()
        for (let k = 0; k <= steps; k++) {
          const pt = sampleInf(a + ((b - a) * k) / steps, cx, cy, w)
          if (k === 0) ctx.moveTo(pt.x, pt.y)
          else ctx.lineTo(pt.x, pt.y)
        }
        ctx.stroke()
      }
    }

    drawSegment(TAU * 0.25, TAU * 0.75, tk.fgSoft, sw)
    drawSegment(TAU * 0.25, TAU * 0.75, tk.bg, Math.max(2, sw * 0.22))
    drawSegment(TAU * 0.75, TAU * 1.25, tk.fg, sw)
    drawSegment(TAU * 0.75, TAU * 1.25, tk.bg, Math.max(2, sw * 0.22))

    for (const gu of [gapU, gapU + RING_GAP_LEN]) {
      const p0 = sampleInf(gu - 0.015, cx, cy, w)
      const p1 = sampleInf(gu + 0.015, cx, cy, w)
      const dx = p1.x - p0.x
      const dy = p1.y - p0.y
      const len = Math.hypot(dx, dy) || 1
      const nx = (-dy / len) * (sw * 0.48)
      const ny = (dx / len) * (sw * 0.48)
      const center = sampleInf(gu, cx, cy, w)
      ctx.strokeStyle = tk.accent
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.moveTo(center.x - nx, center.y - ny)
      ctx.lineTo(center.x + nx, center.y + ny)
      ctx.stroke()
    }

    for (const p of pulses) {
      const spanU = p.len * TAU
      const uStart = p.p * TAU
      ctx.strokeStyle = tk.accent
      ctx.globalAlpha = playing ? Math.min(1, p.a) : Math.min(0.6, p.a)
      drawSegment(uStart, uStart + spanU, tk.accent, Math.max(2.5, sw * 0.22))
    }
    ctx.globalAlpha = 1
    ctx.restore()
  }

  function drawSpecStrip(
    ctx: CanvasRenderingContext2D,
    cx: number,
    specY: number,
    specW: number,
    tk: CanvasPalette,
    playing: boolean
  ): void {
    const n = 48
    const half = specW / 2
    const step = half / (n / 2)
    const bw = Math.max(2, Math.round(step * 0.56))
    const hmax = 26

    ctx.fillStyle = tk.lineDim
    ctx.fillRect(cx - half, specY, specW, 1)

    const bands = telemetry?.bands
    for (let i = 0; i < n / 2; i++) {
      const v = playing && bands ? Math.min(1, Math.max(0, bands[i * 2] ?? 0)) : 0.03
      const h = Math.max(1, Math.round(v * hmax))
      ctx.fillStyle = i < 4 ? tk.accent : tk.fg
      ctx.globalAlpha = playing ? 0.36 + 0.62 * v : 0.22
      for (const sx of [-1, 1]) {
        const x = Math.round(cx + sx * (i + 0.5) * step - bw / 2)
        ctx.fillRect(x, specY - h, bw, h)
        ctx.globalAlpha = playing ? 0.16 + 0.22 * v : 0.08
        ctx.fillRect(x, specY + 1, bw, Math.round(h * 0.45))
        ctx.globalAlpha = playing ? 0.36 + 0.62 * v : 0.22
      }
    }
    ctx.globalAlpha = 1
  }

  function drawMetersStrip(
    ctx: CanvasRenderingContext2D,
    cx: number,
    specY: number,
    specW: number,
    tk: CanvasPalette,
    playing: boolean
  ): void {
    const barW = Math.min(480, specW)
    const x0 = Math.round(cx - barW / 2)
    const segs = 40
    const segW = Math.floor(barW / segs) - 2

    ctx.font = '600 9px "Geist Mono", monospace'
    ctx.fillStyle = tk.textMuted
    ctx.fillText('L', x0 - 14, specY - 2)
    ctx.fillText('R', x0 - 14, specY + 12)

    const vals = [
      { v: playing ? levelL : 0, h: peakHoldL },
      { v: playing ? levelR : 0, h: peakHoldR }
    ]
    vals.forEach((ch, row) => {
      const y = specY - 9 + row * 14
      const litCount = Math.round(ch.v * segs)
      const holdIdx = Math.min(segs - 1, Math.round(ch.h * (segs - 1)))
      for (let i = 0; i < segs; i++) {
        const x = x0 + i * (segW + 2)
        const hot = i >= Math.floor(segs * 0.8)
        if (i < litCount || (playing && ch.h > 0.05 && i === holdIdx)) {
          ctx.fillStyle = hot ? tk.accent : tk.fg
          ctx.globalAlpha = i === holdIdx && i >= litCount ? 0.95 : 0.85
        } else {
          ctx.fillStyle = tk.lineFaint
          ctx.globalAlpha = 1
        }
        ctx.fillRect(x, y, Math.max(2, segW), 7)
      }
    })
    ctx.globalAlpha = 1

    const peakDb = telemetry && telemetry.peak > 1e-5 ? (20 * Math.log10(telemetry.peak)).toFixed(1) : '-INF'
    const rmsDb = telemetry ? (-48 + telemetry.rms * 48).toFixed(1) : '-48.0'
    const corr = telemetry ? telemetry.correlation.toFixed(2) : '+0.00'
    ctx.fillStyle = tk.textMuted
    ctx.font = '500 9px "Geist Mono", monospace'
    ctx.fillText(`${t('峰值', 'PEAK')} ${peakDb} dB   ·   RMS ${rmsDb} dB   ·   ${t('相关度', 'CORR')} ${corr}`, x0, specY + 28)
  }

  function drawScopeStrip(
    ctx: CanvasRenderingContext2D,
    cx: number,
    specY: number,
    specW: number,
    tk: CanvasPalette,
    playing: boolean
  ): void {
    const rad = 40
    ctx.save()
    ctx.strokeStyle = tk.lineDim
    ctx.lineWidth = 1

    ctx.beginPath()
    ctx.moveTo(cx, specY - rad)
    ctx.lineTo(cx + rad, specY)
    ctx.lineTo(cx, specY + rad)
    ctx.lineTo(cx - rad, specY)
    ctx.closePath()
    ctx.stroke()

    ctx.strokeStyle = tk.lineFaint
    ctx.beginPath()
    ctx.moveTo(cx - rad, specY)
    ctx.lineTo(cx + rad, specY)
    ctx.moveTo(cx, specY - rad)
    ctx.lineTo(cx, specY + rad)
    ctx.stroke()

    const scope = telemetry?.scope
    if (playing && scope && scope.length >= 4) {
      let top = 0.04
      for (let i = 0; i < scope.length; i += 2) {
        const sx = Math.abs((scope[i + 1] - scope[i]) * 0.5)
        const sy = Math.abs((scope[i + 1] + scope[i]) * 0.5)
        if (sx + sy > top) top = sx + sy
      }
      const targetG = 0.9 / Math.max(0.03, top)
      scopeGain += (targetG - scopeGain) * (targetG < scopeGain ? 0.35 : 0.08)

      ctx.fillStyle = tk.accent
      ctx.globalAlpha = 0.82
      for (let i = 0; i < scope.length; i += 2) {
        const l = scope[i]
        const r = scope[i + 1]
        const mx = ((r - l) * 0.5) * scopeGain
        const my = ((l + r) * 0.5) * scopeGain
        const px = cx + mx * rad * 0.85
        const py = specY - my * rad * 0.85
        ctx.fillRect(px - 0.9, py - 0.9, 1.8, 1.8)
      }
    }
    ctx.globalAlpha = 1

    const corrW = Math.min(180, Math.round(specW * 0.32))
    const gx = cx + rad + 28
    ctx.fillStyle = tk.lineDim
    ctx.fillRect(gx, specY, corrW, 1)
    const corr = playing && telemetry ? Math.max(-1, Math.min(1, telemetry.correlation)) : 0
    const mx = gx + ((corr + 1) * 0.5) * corrW
    ctx.fillStyle = corr < 0 ? tk.accent : tk.fg
    ctx.fillRect(mx - 2, specY - 5, 4, 10)
    ctx.fillStyle = tk.textMuted
    ctx.font = '500 8px "Geist Mono", monospace'
    ctx.fillText(`${t('相位相关度', 'PHASE CORR')} ${corr >= 0 ? '+' : ''}${corr.toFixed(2)}`, gx, specY - 10)
    ctx.restore()
  }

  function drawSignalTrace(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    tk: CanvasPalette
  ): void {
    const durUs = audioState.durationUs ?? 0
    const prog = durUs > 0 ? Math.min(1, Math.max(0, shownTimeUs / durUs)) : 0
    const step = 3.2
    const n = Math.max(1, Math.floor(w / step))
    const bw = Math.max(1.5, step - 1.1)

    ctx.font = '600 9px "Geist Mono", monospace'
    ctx.fillStyle = tk.textMuted
    ctx.fillText(t('信号波形 · 当前曲目', 'SIGNAL TRACE  ·  CURRENT SLICE'), x, y - 10)

    const timeText = `${formatTimeUs(shownTimeUs, true)} / ${formatTimeUs(audioState.durationUs, true)}`
    const tw = ctx.measureText(timeText).width
    ctx.fillText(timeText, x + w - tw, y - 10)

    for (let i = 0; i < n; i++) {
      const idx = Math.min(tracePeaks.length - 1, Math.floor((i / n) * tracePeaks.length))
      const v = Math.max(0.06, tracePeaks[idx] ?? 0.06)
      const bh = Math.max(2, v * h)
      ctx.fillStyle = i / n <= prog ? tk.fg : tk.lineDim
      ctx.fillRect(x + i * step, y + (h - bh) / 2, bw, bh)
    }

    if (durUs > 0) {
      const px = Math.round(x + w * prog)
      ctx.fillStyle = tk.accent
      ctx.fillRect(px - 1, y - 4, 2, h + 8)
      ctx.fillRect(px - 3, y - 7, 6, 4)
    }
  }

  function drawLevelHistory(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    tk: CanvasPalette
  ): void {
    ctx.font = '600 9px "Geist Mono", monospace'
    ctx.fillStyle = tk.textMuted
    ctx.fillText(t('电平历史 · 60 秒均方根与峰值', 'LEVEL HISTORY  ·  60S RMS / PEAK'), x, y - 10)

    ctx.fillStyle = tk.lineFaint
    ctx.fillRect(x, y + h - 1, w, 1)

    const cols = Math.min(w, HIST_LEN)
    const step = w / cols
    for (let c = 0; c < cols; c++) {
      const age = cols - 1 - c
      if (age >= histCount) continue
      const idx = (histHead - 1 - age + HIST_LEN) % HIST_LEN
      const r = histRms[idx]
      const p = histPeak[idx]
      if (r < 0) continue
      const cx = x + c * step
      const rh = Math.max(1, r * (h - 6))
      const ph = Math.max(1, p * (h - 6))
      ctx.fillStyle = tk.fgSoft
      ctx.fillRect(cx, y + h - 4 - rh, Math.max(1, step - 0.5), rh)
      ctx.fillStyle = p > 0.85 ? tk.accent : tk.fg
      ctx.fillRect(cx, y + h - 4 - ph, Math.max(1, step - 0.5), 1.5)
    }

    const durUs = audioState.durationUs ?? 0
    if (durUs > 0) {
      const prog = Math.min(1, Math.max(0, shownTimeUs / durUs))
      ctx.fillStyle = tk.accent
      ctx.fillRect(x, y + h + 2, w * prog, 2)
    }
  }

  function isInsideTraceBox(e: PointerEvent): boolean {
    if (!canvasEl || traceBox.w <= 0) return false
    const rect = canvasEl.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    return x >= traceBox.x && x <= traceBox.x + traceBox.w && y >= traceBox.y && y <= traceBox.y + traceBox.h
  }

  function handleTracePointer(e: PointerEvent): void {
    if (!canvasEl || traceBox.w <= 0) return
    const durUs = audioState.durationUs
    if (!durUs || durUs <= 0) return
    const rect = canvasEl.getBoundingClientRect()
    const x = e.clientX - rect.left
    if (x < traceBox.x || x > traceBox.x + traceBox.w) return
    if (e.clientY - rect.top < traceBox.y || e.clientY - rect.top > traceBox.y + traceBox.h) return
    const frac = Math.min(1, Math.max(0, (x - traceBox.x) / traceBox.w))
    onSeekUs(Math.round(frac * durUs))
  }

  function patchRenderFx(patch: Partial<SignalRenderConfig>): void {
    onChangeRenderConfig?.({
      ...renderConfig,
      ...patch,
      preset: patch.preset ?? 'custom'
    })
  }

  function selectFxPreset(presetId: Exclude<SignalLookPresetId, 'custom'>): void {
    onChangeRenderConfig?.(applySignalLookPreset(renderConfig, presetId))
  }

  function selectMotion(motion: SignalMotionMode): void {
    onChangeRenderConfig?.({ ...renderConfig, motion })
  }

  const pal = $derived(CANVAS_PALETTES[themeMode])
</script>

<svelte:window onkeydown={dismissMenu} />
<div
  class="signal-wrap"
  bind:this={wrapEl}
  style={`--bg:${pal.bg};--fg:${pal.fg};--fg-soft:${pal.fgSoft};--text-muted:${pal.textMuted};--line-dim:${pal.lineDim};--line-faint:${pal.lineFaint};--hair:${pal.hair};--panel:${pal.panel};--well:${pal.well};--accent:${pal.accent};--on-accent:${pal.onAccent};`}
>
  <div class="ring-3d-host" bind:this={ring3dEl} hidden={ringMode !== '3d'}></div>

  <div class="hud-top">
    <div class="hud-left">
      <span class="sq-mark"></span>
      <span class="hud-title">{t('信号监视 · 04', 'SIGNAL MONITOR · 04')}</span>
      <span class="state-chip" class:live={audioState.state === 'playing'} class:err={audioState.state === 'error'}>
        {audioStateLabel(audioState.state, locale)}
      </span>
    </div>

    <div class="hud-right">
      {#if ringMode === '3d' && webglReady}
        <div class="panels-wrap">
          <button
            type="button"
            class="hud-btn"
            class:active={fxMenuOpen}
            aria-expanded={fxMenuOpen}
            onclick={() => {
              fxMenuOpen = !fxMenuOpen
              panelsMenuOpen = false
            }}
          >
            <span class="sq-sm acc"></span>{t('渲染', 'RENDER FX')}
          </button>
          {#if fxMenuOpen}
            <div class="fx-popover" role="dialog" aria-label={t('三维渲染与后期处理', '3D Ring Render and Post-Processing')}>
              <div class="fx-head">
                <span>{t('三维主体', '3D SUBJECT')}</span>
                <span class="fx-meta">{perfStats.triangles.toLocaleString()} {t('三角面', 'TRIS')}</span>
              </div>
              <div class="fx-chips">
                <button
                  type="button"
                  class:active={subject === 'mobius'}
                  onclick={() => onSelectSubject?.('mobius')}
                >
                  {t('莫比乌斯环', 'MÖBIUS')}
                </button>
                <button
                  type="button"
                  class:active={subject === 'custom'}
                  onclick={() => onRequestCustomGlb?.()}
                >
                  + GLB
                </button>
              </div>

              <div class="fx-head">
                <span>{t('预设', 'LOOK PRESET')}</span>
                <button
                  type="button"
                  class="fx-mini-btn"
                  onclick={() => {
                    ring3d?.resetCamera()
                    wakeOrRender()
                  }}
                >
                  {t('重置视角', 'RESET CAM')}
                </button>
              </div>
              <div class="fx-chips">
                {#each SIGNAL_LOOK_PRESET_LIST as item}
                  <button
                    type="button"
                    class:active={renderConfig.preset === item.id}
                    onclick={() => selectFxPreset(item.id)}
                  >
                    {t(looks[item.id], item.shortLabel)}
                  </button>
                {/each}
              </div>

              <div class="fx-head">
                <span>{t('运动', 'MOTION')}</span>
                <span class="fx-meta">{t(qualities[perfStats.quality], perfStats.quality.toUpperCase())} · {perfStats.msaaSamples}×MSAA</span>
              </div>
              <div class="fx-chips">
                {#each [['still', t('静止', 'STILL')], ['sway', t('摇摆', 'SWAY')], ['orbit', t('环绕', 'ORBIT')]] as [val, lbl]}
                  <button
                    type="button"
                    class:active={renderConfig.motion === val}
                    onclick={() => selectMotion(val as SignalMotionMode)}
                  >
                    {lbl}
                  </button>
                {/each}
              </div>

              <div class="fx-sec">{t('后期处理', 'POST-PROCESSING')}</div>
              <label class="fx-check">
                <span>{t('光晕', 'OPTICAL BLOOM')}</span>
                <input
                  type="checkbox"
                  checked={renderConfig.bloomEnabled}
                  onchange={(e) => patchRenderFx({ bloomEnabled: (e.currentTarget as HTMLInputElement).checked })}
                />
              </label>

              <label class="fx-slider">
                <div><span>{t('曝光', 'EXPOSURE')}</span><span>{renderConfig.exposure.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.65"
                  max="1.65"
                  step="0.02"
                  value={renderConfig.exposure}
                  oninput={(e) => patchRenderFx({ exposure: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('光晕强度', 'BLOOM STRENGTH')}</span><span>{renderConfig.bloomStrength.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0"
                  max="1.4"
                  step="0.02"
                  value={renderConfig.bloomStrength}
                  disabled={!renderConfig.bloomEnabled}
                  oninput={(e) => patchRenderFx({ bloomStrength: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('光晕阈值', 'BLOOM THRESHOLD')}</span><span>{renderConfig.bloomThreshold.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.55"
                  max="1.8"
                  step="0.02"
                  value={renderConfig.bloomThreshold}
                  disabled={!renderConfig.bloomEnabled}
                  oninput={(e) => patchRenderFx({ bloomThreshold: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('光晕半径', 'BLOOM RADIUS')}</span><span>{renderConfig.bloomRadius.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.1"
                  max="1.0"
                  step="0.02"
                  value={renderConfig.bloomRadius}
                  disabled={!renderConfig.bloomEnabled}
                  oninput={(e) => patchRenderFx({ bloomRadius: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('对比度', 'CONTRAST')}</span><span>{renderConfig.contrast.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.85"
                  max="1.30"
                  step="0.01"
                  value={renderConfig.contrast}
                  oninput={(e) => patchRenderFx({ contrast: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('暗角', 'VIGNETTE')}</span><span>{renderConfig.vignette.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0"
                  max="0.55"
                  step="0.02"
                  value={renderConfig.vignette}
                  oninput={(e) => patchRenderFx({ vignette: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>

              <div class="fx-sec">{t('灯光与光学', 'LIGHTING & OPTICS')}</div>
              <label class="fx-slider">
                <div><span>{t('环境光', 'ENV IBL')}</span><span>{renderConfig.envIntensity.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.2"
                  max="2.2"
                  step="0.05"
                  value={renderConfig.envIntensity}
                  oninput={(e) => patchRenderFx({ envIntensity: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('棚灯', 'STUDIO LIGHTS')}</span><span>{renderConfig.lightIntensity.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.4"
                  max="2.2"
                  step="0.05"
                  value={renderConfig.lightIntensity}
                  oninput={(e) => patchRenderFx({ lightIntensity: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('嵌条辉光', 'INLAY GLOW')}</span><span>{renderConfig.inlayGlow.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.3"
                  max="2.6"
                  step="0.05"
                  value={renderConfig.inlayGlow}
                  oninput={(e) => patchRenderFx({ inlayGlow: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
              <label class="fx-slider">
                <div><span>{t('玻璃通透度', 'GLASS CLARITY')}</span><span>{renderConfig.glassClarity.toFixed(2)}</span></div>
                <input
                  type="range"
                  min="0.2"
                  max="1.6"
                  step="0.05"
                  value={renderConfig.glassClarity}
                  oninput={(e) => patchRenderFx({ glassClarity: Number((e.currentTarget as HTMLInputElement).value) })}
                />
              </label>
            </div>
          {/if}
        </div>
      {/if}

      <div class="panels-wrap">
        <button
          type="button"
          class="hud-btn"
          class:active={panelsMenuOpen}
          aria-expanded={panelsMenuOpen}
          onclick={() => {
            panelsMenuOpen = !panelsMenuOpen
            fxMenuOpen = false
          }}
        >
          <span class="sq-sm"></span>{t('面板', 'PANELS')}
        </button>
        {#if panelsMenuOpen}
          <div class="panels-popover">
            <div class="pop-sec">{t('环下方', 'UNDER RING')}</div>
            {#each [['spectrum', t('频谱', 'SPECTRUM')], ['meters', t('电平表', 'LEVEL METERS')], ['scope', t('立体声相位仪', 'STEREO SCOPE')], ['off', t('关闭', 'OFF')]] as [val, lbl]}
              <button
                type="button"
                class:active={stripMode === val}
                onclick={() => {
                  onChangeStrip(val as SignalStripMode)
                  panelsMenuOpen = false
                }}
              >
                {lbl}
              </button>
            {/each}
            <div class="pop-sec">{t('底栏', 'BOTTOM BASE')}</div>
            {#each [['trace', t('信号波形', 'SIGNAL TRACE')], ['history', t('电平历史', 'LEVEL HISTORY')], ['off', t('关闭', 'OFF')]] as [val, lbl]}
              <button
                type="button"
                class:active={baseMode === val}
                onclick={() => {
                  onChangeBase(val as SignalBaseMode)
                  panelsMenuOpen = false
                }}
              >
                {lbl}
              </button>
            {/each}
          </div>
        {/if}
      </div>

      <div class="seg">
        <span class="seg-k">{t('模型', 'MODEL')}</span>
        <button type="button" disabled={!webglReady} class:active={ringMode === '3d' && webglReady} onclick={() => onChangeModel('3d')}>3D</button>
        <button type="button" class:active={ringMode === '2d'} onclick={() => onChangeModel('2d')}>2D</button>
      </div>
    </div>
  </div>

  {#if modelError || !webglReady}
    <div class="hud-ring-meta" role="status">
      {modelError
        ? t('模型加载失败，已恢复莫比乌斯环', 'Unable to load model. Restored the Möbius ring.')
        : t('三维渲染暂不可用，已切换为二维显示', '3D unavailable. Showing the 2D view.')}
    </div>
  {:else if ringMode === '3d'}
    <div class="hud-ring-meta" aria-hidden="true">
      <span>{t('拖动旋转 · 滚轮缩放 · 双击重置', 'DRAG ORBIT · WHEEL ZOOM · DBLCLICK RESET')}</span>
      <span>
        WEBGL2 · {perfStats.msaaSamples}×MSAA · {perfStats.idle ? t('待机 0 FPS', '0 FPS IDLE') : `${perfStats.fps} FPS`}
      </span>
    </div>
  {/if}

  <canvas
    bind:this={canvasEl}
    class="signal-canvas"
    class:can-orbit={ringMode === '3d'}
    onpointerdown={(e) => {
      if (e.button !== 0) return
      panelsMenuOpen = false
      fxMenuOpen = false
      if (isInsideTraceBox(e)) {
        draggingTrace = true
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        handleTracePointer(e)
      } else if (ringMode === '3d' && ring3d) {
        draggingRing = true
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
        ring3d.beginDrag(e.clientX, e.clientY)
        wakeOrRender()
      }
    }}
    onpointermove={(e) => {
      if (draggingTrace) {
        handleTracePointer(e)
      } else if (draggingRing && ring3d) {
        ring3d.moveDrag(e.clientX, e.clientY)
        wakeOrRender()
      }
    }}
    onpointerup={(e) => {
      try {
        ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
      } catch {
        // Ignore if not captured
      }
      draggingTrace = false
      if (draggingRing && ring3d) {
        draggingRing = false
        ring3d.endDrag()
        wakeOrRender()
      }
    }}
    onpointercancel={(e) => {
      try {
        ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
      } catch {
        // Ignore if not captured
      }
      draggingTrace = false
      draggingRing = false
      ring3d?.endDrag()
    }}
    ondblclick={() => {
      if (ringMode === '3d' && ring3d) {
        ring3d.resetCamera()
        wakeOrRender()
      }
    }}
    onwheel={(e) => {
      if (ringMode === '3d' && ring3d) {
        e.preventDefault()
        ring3d.zoomBy(e.deltaY)
        wakeOrRender()
      }
    }}
  ></canvas>
</div>

<style>
  .signal-wrap {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--bg);
  }
  .ring-3d-host {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
  }
  .signal-canvas {
    position: relative;
    z-index: 2;
    display: block;
    width: 100%;
    height: 100%;
    cursor: crosshair;
  }
  .signal-canvas.can-orbit {
    cursor: grab;
  }
  .signal-canvas.can-orbit:active {
    cursor: grabbing;
  }
  .hud-top {
    position: absolute;
    top: 16px;
    left: 36px;
    right: 36px;
    z-index: 6;
    white-space: nowrap;
    display: flex;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;
  }
  .hud-left,
  .hud-right {
    display: flex;
    align-items: center;
    gap: 10px;
    pointer-events: auto;
  }
  .sq-mark {
    width: 6px;
    height: 6px;
    background: var(--fg);
  }
  .hud-title {
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.16em;
    color: var(--fg);
  }
  .state-chip {
    padding: 3px 8px;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.14em;
    background: var(--fg);
    color: var(--bg);
  }
  .state-chip.live {
    background: var(--accent);
    color: var(--on-accent);
  }
  .state-chip.err {
    background: #c62828;
    color: #fff;
  }
  .panels-wrap {
    position: relative;
  }
  .hud-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 24px;
    padding: 0 10px;
    border: 1px solid var(--line-faint);
    background: var(--bg);
    color: var(--fg-soft);
    font-family: inherit;
    font-size: 9.5px;
    letter-spacing: 0.14em;
    cursor: pointer;
  }
  .hud-btn:hover,
  .hud-btn.active {
    border-color: var(--accent);
    color: var(--fg);
  }
  .sq-sm {
    width: 5px;
    height: 5px;
    background: var(--fg);
  }
  .sq-sm.acc {
    background: var(--accent);
  }
  .panels-popover {
    position: absolute;
    top: 28px;
    right: 0;
    width: 170px;
    background: var(--panel);
    border: 1px solid var(--line-dim);
    padding: 6px 0;
    display: flex;
    flex-direction: column;
    z-index: 20;
  }
  .fx-popover {
    position: absolute;
    top: 28px;
    right: 0;
    width: 246px;
    max-height: min(430px, calc(100cqh - 56px));
    white-space: normal;
    overflow-y: auto;
    background: var(--panel);
    border: 1px solid var(--line-dim);
    padding: 10px 12px;
    display: grid;
    gap: 7px;
    z-index: 22;
  }
  .fx-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 8.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: var(--text-muted);
  }
  .fx-meta {
    font-size: 8px;
    letter-spacing: 0.1em;
    color: var(--accent);
  }
  .fx-mini-btn {
    padding: 2px 6px;
    border: 1px solid var(--line-faint);
    background: transparent;
    color: var(--fg-soft);
    font: inherit;
    font-size: 8px;
    letter-spacing: 0.1em;
    cursor: pointer;
  }
  .fx-mini-btn:hover {
    border-color: var(--accent);
    color: var(--fg);
  }
  .fx-chips {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    border: 1px solid var(--line-faint);
    background: var(--bg);
  }
  .fx-chips button {
    height: 22px;
    border: none;
    border-right: 1px solid var(--hair);
    background: transparent;
    color: var(--text-muted);
    font: inherit;
    font-size: 8.5px;
    font-weight: 600;
    letter-spacing: 0.1em;
    cursor: pointer;
  }
  .fx-chips button:last-child {
    border-right: none;
  }
  .fx-chips button.active {
    background: var(--fg);
    color: var(--bg);
  }
  .fx-sec {
    padding-top: 6px;
    border-top: 1px solid var(--hair);
    font-size: 8.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
    color: var(--text-muted);
  }
  .fx-check {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 9px;
    letter-spacing: 0.1em;
    color: var(--fg-soft);
    cursor: pointer;
  }
  .fx-check input {
    accent-color: var(--accent);
  }
  .fx-slider {
    display: grid;
    gap: 3px;
    font-size: 8.5px;
    letter-spacing: 0.1em;
    color: var(--fg-soft);
  }
  .fx-slider div {
    display: flex;
    justify-content: space-between;
    font-variant-numeric: tabular-nums;
  }
  .fx-slider input[type='range'] {
    width: 100%;
    height: 4px;
    accent-color: var(--accent);
    cursor: pointer;
  }
  .fx-slider input[type='range']:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .hud-ring-meta {
    position: absolute;
    left: 36px;
    right: 36px;
    top: 46px;
    z-index: 3;
    display: flex;
    justify-content: space-between;
    font-size: 8px;
    letter-spacing: 0.12em;
    color: var(--text-muted);
    pointer-events: none;
  }
  .pop-sec {
    padding: 6px 12px 4px;
    font-size: 8.5px;
    letter-spacing: 0.16em;
    color: var(--text-muted);
    border-top: 1px solid var(--hair);
  }
  .pop-sec:first-child {
    border-top: none;
  }
  .panels-popover button {
    text-align: left;
    padding: 6px 12px;
    border: none;
    background: transparent;
    color: var(--fg-soft);
    font-family: inherit;
    font-size: 9.5px;
    letter-spacing: 0.12em;
    cursor: pointer;
  }
  .panels-popover button:hover {
    background: var(--well);
    color: var(--fg);
  }
  .panels-popover button.active {
    color: var(--accent);
    font-weight: 700;
  }
  .seg {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--line-faint);
    background: var(--bg);
    height: 24px;
  }
  .seg-k {
    padding: 0 9px;
    font-size: 9px;
    letter-spacing: 0.14em;
    color: var(--text-muted);
    border-right: 1px solid var(--hair);
  }
  .seg button {
    height: 100%;
    padding: 0 11px;
    border: none;
    background: transparent;
    color: var(--text-muted);
    font-family: inherit;
    font-size: 9.5px;
    letter-spacing: 0.12em;
    cursor: pointer;
  }
  .seg button.active {
    background: var(--fg);
    color: var(--bg);
    font-weight: 700;
  }
  @container (max-width: 630px) {
    .hud-top, .hud-ring-meta { inset-inline: 20px; }
    .hud-left, .hud-right { gap: 5px; }
    .hud-title { letter-spacing: .06em; font-size: 9px; }
    .hud-btn, .seg button { padding-inline: 6px; }
    .seg-k { display: none; }
    .fx-popover { right: -80px; }
  }
  @container (max-width: 460px) {
    .hud-title, .hud-ring-meta span:last-child { display: none; }
    .fx-popover { right: -120px; }
  }
</style>
