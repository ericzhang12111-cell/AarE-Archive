<script lang="ts">
  import { onMount } from 'svelte'
  import { shellColors } from '../../shared/tokens.ts'
  import { formatTimeUs } from './clock.ts'

  interface Props {
    peaks: readonly number[]
    rms?: readonly number[]
    shownTimeUs: number
    durationUs: number
    title: string
    loading?: boolean
    theme?: 'light' | 'dark'
    onSeek?: (us: number) => void
  }

  let {
    peaks,
    rms = [],
    shownTimeUs,
    durationUs,
    title,
    loading = false,
    theme = 'dark',
    onSeek
  }: Props = $props()

  let hitEl: HTMLDivElement | null = null
  let canvasEl: HTMLCanvasElement | null = null
  let resizeObs: ResizeObserver | null = null
  let dragging = $state(false)
  let hoverFrac = $state<number | null>(null)

  const hoverTimeUs = $derived(
    hoverFrac !== null && durationUs > 0 ? Math.round(hoverFrac * durationUs) : null
  )

  function syncCanvasSize(): void {
    if (!canvasEl || !hitEl) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const rect = hitEl.getBoundingClientRect()
    const w = Math.max(80, Math.round(rect.width))
    const h = 32
    const nextW = Math.round(w * dpr)
    const nextH = Math.round(h * dpr)
    if (canvasEl.width !== nextW || canvasEl.height !== nextH) {
      canvasEl.width = nextW
      canvasEl.height = nextH
    }
    canvasEl.style.width = `${w}px`
    canvasEl.style.height = `${h}px`
  }

  function paint(): void {
    const canvas = canvasEl
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const W = canvas.width / dpr
    const H = canvas.height / dpr
    const dark = theme === 'dark'

    const fg = dark ? '#f2f0ea' : '#252821'
    const fgSoft = dark ? '#bbb9b4' : '#4d4f49'
    const lineDim = dark ? '#565653' : '#9c9c95'
    const hair = dark ? '#2d2d2c' : '#d2d1cb'
    const accent = shellColors.accent

    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, W, H)

    const midY = H * 0.5
    ctx.fillStyle = hair
    ctx.fillRect(0, Math.floor(midY), W, 1)

    const prog = durationUs > 0 ? Math.min(1, Math.max(0, shownTimeUs / durationUs)) : 0
    const step = 3.2
    const barCount = Math.max(12, Math.floor(W / step))
    const barW = Math.max(1.5, step - 1.1)
    const maxBarH = H - 8

    for (let i = 0; i < barCount; i++) {
      const frac = i / Math.max(1, barCount - 1)
      const srcIdx = peaks.length > 0 ? Math.min(peaks.length - 1, Math.floor(frac * peaks.length)) : 0
      const peakVal = peaks.length > 0 ? Math.min(1, Math.max(0.05, peaks[srcIdx] ?? 0.05)) : 0.14
      const rmsVal = rms.length > 0 ? Math.min(peakVal, Math.max(0.03, rms[srcIdx] ?? peakVal * 0.55)) : peakVal * 0.55

      const x = i * step
      const barFrac = (i + 0.5) / barCount
      const isPlayed = durationUs > 0 && barFrac <= prog
      const isHoverZone = hoverFrac !== null && barFrac <= hoverFrac

      const bh = Math.max(2, peakVal * maxBarH)
      const rh = Math.max(1, rmsVal * maxBarH)

      // Outer peak bar
      ctx.fillStyle = isPlayed ? fgSoft : lineDim
      ctx.globalAlpha = isPlayed ? 0.55 : isHoverZone ? 0.52 : 0.34
      ctx.fillRect(x, midY - bh * 0.5, barW, bh)

      // Inner RMS density core
      ctx.fillStyle = isPlayed ? fg : lineDim
      ctx.globalAlpha = isPlayed ? 0.92 : isHoverZone ? 0.72 : 0.52
      ctx.fillRect(x, midY - rh * 0.5, barW, rh)
    }

    ctx.globalAlpha = 1

    // Hover hairline
    if (hoverFrac !== null && durationUs > 0) {
      const hx = Math.round(hoverFrac * W)
      ctx.fillStyle = accent
      ctx.globalAlpha = 0.55
      ctx.fillRect(hx, 2, 1, H - 4)
      ctx.globalAlpha = 1
    }

    // Active playhead needle
    if (durationUs > 0) {
      const px = Math.round(prog * W)
      ctx.fillStyle = accent
      ctx.fillRect(px - 1, 2, 2, H - 4)
      ctx.fillRect(px - 3, 0, 6, 3)
    }

    ctx.restore()
  }

  $effect(() => {
    void peaks
    void rms
    void shownTimeUs
    void durationUs
    void theme
    void hoverFrac
    void loading
    paint()
  })

  onMount(() => {
    syncCanvasSize()
    paint()
    if (hitEl) {
      resizeObs = new ResizeObserver(() => {
        syncCanvasSize()
        paint()
      })
      resizeObs.observe(hitEl)
    }
    return () => {
      resizeObs?.disconnect()
      resizeObs = null
    }
  })

  function fracFromPointer(e: PointerEvent): number | null {
    if (!hitEl) return null
    const rect = hitEl.getBoundingClientRect()
    if (rect.width <= 0) return null
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  }

  function seekToFrac(frac: number | null): void {
    if (frac === null || durationUs <= 0) return
    onSeek?.(Math.round(frac * durationUs))
  }
</script>

<div
  class="wf-seek"
  role="slider"
  tabindex="0"
  aria-label="Seek audio waveform timeline"
  aria-valuemin={0}
  aria-valuemax={durationUs}
  aria-valuenow={shownTimeUs}
  onpointerdown={(e) => {
    if (e.button !== 0 || durationUs <= 0) return
    dragging = true
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const frac = fracFromPointer(e)
    hoverFrac = frac
    seekToFrac(frac)
  }}
  onpointermove={(e) => {
    const frac = fracFromPointer(e)
    hoverFrac = frac
    if (dragging) seekToFrac(frac)
  }}
  onpointerleave={() => {
    if (!dragging) hoverFrac = null
  }}
  onpointerup={() => {
    dragging = false
  }}
  onpointercancel={() => {
    dragging = false
    hoverFrac = null
  }}
  onkeydown={(e) => {
    if (durationUs <= 0) return
    const stepUs = 5_000_000
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      onSeek?.(Math.min(durationUs, shownTimeUs + stepUs))
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      onSeek?.(Math.max(0, shownTimeUs - stepUs))
    } else if (e.key === 'Home') {
      e.preventDefault()
      onSeek?.(0)
    } else if (e.key === 'End') {
      e.preventDefault()
      onSeek?.(durationUs)
    }
  }}
>
  <div class="wf-markers">
    {#if hoverTimeUs !== null}
      <span class="wf-scrub">SCRUB {formatTimeUs(hoverTimeUs)}</span>
    {:else}
      <span>START</span>
    {/if}
    <span class="wf-now" {title}>{title}</span>
    {#if loading}
      <span class="wf-loading"><i class="wf-dot"></i>SCANNING</span>
    {:else}
      <span>END</span>
    {/if}
  </div>
  <div class="wf-canvas-hit" bind:this={hitEl}>
    <canvas bind:this={canvasEl} class="wf-canvas"></canvas>
  </div>
</div>

<style>
  .wf-seek {
    min-width: 0;
    display: grid;
    gap: 4px;
    padding: 4px 0;
    cursor: pointer;
    touch-action: none;
    outline: none;
  }
  .wf-seek:focus-visible .wf-canvas-hit {
    outline: 1px solid var(--rh-accent);
  }
  .wf-markers {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 8.5px;
    letter-spacing: 0.12em;
    color: var(--rh-muted);
    font-variant-numeric: tabular-nums;
  }
  .wf-scrub {
    color: var(--rh-accent);
    font-weight: 700;
  }
  .wf-now {
    color: var(--rh-fg-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wf-loading {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--rh-accent);
    white-space: nowrap;
  }
  .wf-dot {
    width: 4px;
    height: 4px;
    background: var(--rh-accent);
  }
  .wf-canvas-hit {
    position: relative;
    width: 100%;
    height: 32px;
  }
  .wf-canvas {
    display: block;
    width: 100%;
    height: 32px;
  }
</style>
