<script lang="ts">
  import type { AppLocale } from '../settings/settingsStore.ts'
  import {
    CURVE_PRESETS,
    buildCurveLut256,
    cloneCurves,
    createDefaultCurves,
    isCurveIdentity,
    sanitizeCurvePoints,
    type CurveChannel,
    type CurvePoint,
    type HistogramData,
    type ToneCurves
  } from './toneCurve.ts'

  interface Props {
    locale?: AppLocale
    histogram: HistogramData | null
    curves?: ToneCurves | null
    interactive?: boolean
    onChange?: (next: ToneCurves) => void
  }

  let { locale = 'zh', histogram, curves = null, interactive = true, onChange }: Props = $props()
  const curveNames: Record<string, string> = {
    linear: '线性', 's-curve': 'S 曲线', matte: '哑光', punch: '鲜明', 'fade-lift': '提亮'
  }
  const zh = $derived(locale === 'zh')

  let activeChannel = $state<CurveChannel>('rgb')
  let dragIndex = $state<number | null>(null)
  let hoverInfo = $state<{ x: number; y: number } | null>(null)
  let plotEl = $state<SVGSVGElement | null>(null)

  const currentCurves = $derived(curves ? cloneCurves(curves) : createDefaultCurves())
  const activePoints = $derived(currentCurves[activeChannel])

  const channels: Array<{ id: CurveChannel; label: string; color: string }> = [
    { id: 'rgb', label: 'RGB', color: '#ecebe4' },
    { id: 'r', label: 'R', color: '#ff5c4a' },
    { id: 'g', label: 'G', color: '#44d67c' },
    { id: 'b', label: 'B', color: '#4ca6ff' }
  ]

  function buildHistogramPath(bins: Uint32Array, maxVal: number, closed: boolean): string {
    const safeMax = Math.max(1, maxVal)
    const parts: string[] = []
    if (closed) parts.push('M 0 100')
    for (let i = 0; i < 256; i += 2) {
      const x = ((i / 255) * 100).toFixed(2)
      const val = Math.min(1, bins[i] / safeMax)
      // Mild sqrt lift so subtle midtones & shadow tails remain readable
      const y = (100 - Math.pow(val, 0.72) * 94).toFixed(2)
      parts.push(i === 0 && !closed ? `M ${x} ${y}` : `L ${x} ${y}`)
    }
    if (closed) parts.push('L 100 100 Z')
    return parts.join(' ')
  }

  function buildCurvePolyline(points: CurvePoint[]): string {
    const lut = buildCurveLut256(points)
    const pts: string[] = []
    for (let i = 0; i < 256; i += 4) {
      const x = ((i / 255) * 100).toFixed(2)
      const y = (100 - (lut[i] / 255) * 100).toFixed(2)
      pts.push(`${x},${y}`)
    }
    pts.push(`100.00,${(100 - (lut[255] / 255) * 100).toFixed(2)}`)
    return pts.join(' ')
  }

  function emitChannel(nextPoints: CurvePoint[]) {
    if (!onChange) return
    const next = cloneCurves(currentCurves)
    next[activeChannel] = sanitizeCurvePoints(nextPoints)
    onChange(next)
  }

  function toNormCoords(clientX: number, clientY: number): { x: number; y: number } | null {
    if (!plotEl) return null
    const rect = plotEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const y = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height))
    return { x, y }
  }

  function onPlotPointerDown(e: PointerEvent) {
    if (!interactive || e.button !== 0) return
    const coords = toNormCoords(e.clientX, e.clientY)
    if (!coords) return

    // Check proximity to an existing node
    let nearest = -1
    let bestDist = 0.065
    activePoints.forEach((pt, idx) => {
      const d = Math.hypot(pt.x - coords.x, pt.y - coords.y)
      if (d < bestDist) {
        bestDist = d
        nearest = idx
      }
    })

    if (nearest >= 0) {
      dragIndex = nearest
      hoverInfo = {
        x: Math.round(activePoints[nearest].x * 255),
        y: Math.round(activePoints[nearest].y * 255)
      }
    } else if (activePoints.length < 10) {
      const next = sanitizeCurvePoints([...activePoints, coords])
      const inserted = next.findIndex(
        (p) => Math.abs(p.x - coords.x) < 0.02 && Math.abs(p.y - coords.y) < 0.02
      )
      emitChannel(next)
      dragIndex = inserted >= 0 ? inserted : null
      hoverInfo = {
        x: Math.round(coords.x * 255),
        y: Math.round(coords.y * 255)
      }
    }

    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }

  function onPlotPointerMove(e: PointerEvent) {
    const coords = toNormCoords(e.clientX, e.clientY)
    if (!coords) return
    hoverInfo = { x: Math.round(coords.x * 255), y: Math.round(coords.y * 255) }
    if (!interactive || dragIndex === null) return

    const idx = dragIndex
    const pts = [...activePoints]
    if (!pts[idx]) return

    let minX = 0
    let maxX = 1
    if (idx === 0) {
      maxX = pts.length > 1 ? Math.max(0, pts[1].x - 0.02) : 0.4
    } else if (idx === pts.length - 1) {
      minX = pts.length > 1 ? Math.min(1, pts[pts.length - 2].x + 0.02) : 0.6
    } else {
      minX = pts[idx - 1].x + 0.02
      maxX = pts[idx + 1].x - 0.02
    }

    const clampedX = Math.max(minX, Math.min(maxX, coords.x))
    const clampedY = Math.max(0, Math.min(1, coords.y))
    pts[idx] = { x: clampedX, y: clampedY }
    hoverInfo = { x: Math.round(clampedX * 255), y: Math.round(clampedY * 255) }
    emitChannel(pts)
  }

  function onPlotPointerUp(e: PointerEvent) {
    if (dragIndex !== null) {
      dragIndex = null
      try {
        ;(e.currentTarget as Element).releasePointerCapture(e.pointerId)
      } catch {
        // ignore if pointer capture already lost
      }
    }
  }

  function removeInteriorNode(idx: number) {
    if (!interactive || idx <= 0 || idx >= activePoints.length - 1) return
    const next = activePoints.filter((_, i) => i !== idx)
    emitChannel(next)
  }

  const curveLineColor = $derived(
    channels.find((c) => c.id === activeChannel)?.color ?? '#ecebe4'
  )
</script>

<div class="hist-curve-box" class:is-compact={!interactive}>
  {#if interactive}
    <div class="curve-head">
      <div class="curve-tabs" role="tablist" aria-label={zh ? '曲线通道' : 'Tone curve channels'}>
        {#each channels as ch}
          <button
            type="button"
            role="tab"
            class="chip-btn"
            class:active={activeChannel === ch.id}
            aria-selected={activeChannel === ch.id}
            onclick={() => (activeChannel = ch.id)}
          >
            <span class="ch-dot" style={`background:${ch.color}`}></span>
            {ch.label}
          </button>
        {/each}
      </div>
      <div class="curve-ops">
        {#if hoverInfo}
          <span class="curve-coords">{hoverInfo.x}→{hoverInfo.y}</span>
        {/if}
        <button
          type="button"
          class="chip-btn"
          disabled={isCurveIdentity(activePoints)}
          onclick={() => emitChannel([{ x: 0, y: 0 }, { x: 1, y: 1 }])}
        >
          {zh ? '重置' : 'RESET'}
        </button>
      </div>
    </div>
  {/if}

  <div class="hist-plot-wrap">
    <svg
      bind:this={plotEl}
      class="hist-svg"
      class:is-interactive={interactive}
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      role={interactive ? 'application' : 'img'}
      aria-label={interactive
        ? zh ? '可调整的 RGB 直方图与色调曲线' : 'Interactive RGB histogram and tone curve'
        : zh ? 'RGB 和亮度直方图' : 'RGB and luminance histogram'}
      onpointerdown={onPlotPointerDown}
      onpointermove={onPlotPointerMove}
      onpointerup={onPlotPointerUp}
      onpointercancel={onPlotPointerUp}
      onpointerleave={() => {
        if (dragIndex === null) hoverInfo = null
      }}
    >
      <!-- 4x4 darkroom reticle grid -->
      <line x1="25" y1="0" x2="25" y2="100" class="hist-grid" />
      <line x1="50" y1="0" x2="50" y2="100" class="hist-grid" />
      <line x1="75" y1="0" x2="75" y2="100" class="hist-grid" />
      <line x1="0" y1="25" x2="100" y2="25" class="hist-grid" />
      <line x1="0" y1="50" x2="100" y2="50" class="hist-grid" />
      <line x1="0" y1="75" x2="100" y2="75" class="hist-grid" />
      {#if interactive}
        <line x1="0" y1="100" x2="100" y2="0" class="hist-diag" />
      {/if}

      {#if histogram}
        <path d={buildHistogramPath(histogram.luma, histogram.maxLuma, true)} class="hist-fill-luma" />
        <path d={buildHistogramPath(histogram.r, histogram.maxChannel, false)} class="hist-stroke-r" />
        <path d={buildHistogramPath(histogram.g, histogram.maxChannel, false)} class="hist-stroke-g" />
        <path d={buildHistogramPath(histogram.b, histogram.maxChannel, false)} class="hist-stroke-b" />
      {/if}

      {#if interactive}
        <polyline
          points={buildCurvePolyline(activePoints)}
          fill="none"
          stroke={curveLineColor}
          stroke-width="1.6"
          vector-effect="non-scaling-stroke"
        />
        {#each activePoints as pt, idx}
          <rect
            x={pt.x * 100 - 2.3}
            y={(1 - pt.y) * 100 - 2.3}
            width="4.6"
            height="4.6"
            class="curve-node"
            class:is-active={dragIndex === idx}
            fill={dragIndex === idx ? '#ff7a01' : '#121312'}
            stroke={curveLineColor}
            stroke-width="1.2"
            vector-effect="non-scaling-stroke"
            role="button"
            tabindex="-1"
            aria-label={`Curve node ${idx + 1}`}
            ondblclick={(e) => {
              e.stopPropagation()
              removeInteriorNode(idx)
            }}
            oncontextmenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              removeInteriorNode(idx)
            }}
          />
        {/each}
      {/if}
    </svg>
  </div>

  <div class="hist-telemetry">
    <span>{zh ? '暗部' : 'SHD'} {histogram ? `${histogram.shadowClipPct}%` : '—'}</span>
    <span>{interactive
      ? zh ? '单击添加 · 双击删除' : 'CLICK ADD · DBL-CLK DEL'
      : zh ? '亮度 / RGB' : 'LUMA / RGB'}</span>
    <span>{zh ? '高光' : 'HLT'} {histogram ? `${histogram.highlightClipPct}%` : '—'}</span>
  </div>

  {#if interactive}
    <div class="curve-presets">
      {#each CURVE_PRESETS as preset}
        <button
          type="button"
          class="chip-btn"
          onclick={() => emitChannel(preset.points.map((p) => ({ ...p })))}
        >
          {zh ? curveNames[preset.id] : preset.label}
        </button>
      {/each}
    </div>
  {/if}
</div>
