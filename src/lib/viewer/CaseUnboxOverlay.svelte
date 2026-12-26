<script lang="ts">
  import { onMount } from 'svelte'
  import { CASE_SKINS, type CaseSkinId } from '../style/types.ts'
  import { zhSkins } from '../style/styleLabels.ts'
  import type { ViewerTheme } from './types.ts'
  import { UnboxStage3D, type UnboxTargetRect } from './UnboxStage3D.ts'

  interface Props {
    skin: CaseSkinId
    theme: ViewerTheme
    locale?: 'zh' | 'en'
    photoUrl: string
    photoAspect?: number | null
    rotation?: 0 | 90 | 180 | 270
    flipH?: boolean
    flipV?: boolean
    archiveNo: string
    targetRect: UnboxTargetRect | null
    onStageOpacity?: (opacity: number) => void
    onComplete: () => void
  }

  let {
    skin,
    theme,
    locale = 'zh',
    photoUrl,
    photoAspect = null,
    rotation = 0,
    flipH = false,
    flipV = false,
    archiveNo,
    targetRect,
    onStageOpacity,
    onComplete
  }: Props = $props()

  let canvasHost = $state<HTMLDivElement | null>(null)
  let stage = $state.raw<UnboxStage3D | null>(null)
  let hudOpacity = $state(1)
  let progress = $state(0)
  let paused = $state(false)
  let ready = $state(false)
  const isEn = $derived(locale === 'en')
  const skinLabel = $derived((isEn ? CASE_SKINS : zhSkins)[skin]?.shortLabel ?? skin.toUpperCase())
  const phase = $derived(progress < 0.14 ? 0 : progress < 0.46 ? 1 : progress < 0.64 ? 2 : 3)
  const phases = $derived(isEn
    ? ['RELEASE', 'SEPARATE', 'EXPOSE', 'VIEW']
    : ['解锁', '分离', '取片', '查看'])

  function togglePlayback(): void {
    paused = !paused
    stage?.setPaused(paused)
  }

  function scrub(fraction: number): void {
    paused = true
    progress = Math.min(1, Math.max(0, fraction))
    stage?.seek(progress)
  }

  function handleScrubKeydown(e: KeyboardEvent): void {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    if (e.code === 'Space') {
      e.preventDefault()
      if (!e.repeat) togglePlayback()
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      scrub(progress + (e.key === 'ArrowLeft' ? -0.04 : 0.04))
    }
  }

  function skip(): void {
    if (stage) stage.skip()
    else {
      onStageOpacity?.(1)
      onComplete()
    }
  }

  function start(): void {
    if (!canvasHost) return skip()
    stage = new UnboxStage3D({
      container: canvasHost,
      skin,
      theme,
      photoUrl,
      photoAspect,
      rotation,
      flipH,
      flipV,
      targetRect,
      onReady: () => { ready = true },
      onProgress: (stage2dOpacity, t) => {
        onStageOpacity?.(stage2dOpacity)
        progress = Math.max(0, Math.min(1, t))
        hudOpacity = t < 0.82 ? 1 : Math.max(0, 1 - (t - 0.82) / 0.14)
      },
      onComplete
    })
    if (progress) stage.seek(progress)
    stage.setPaused(paused)
  }

  onMount(() => {
    // Automatic playback is suppressed by PhotoViewer with reduced motion.
    // Explicit inspection still works, starting on a stationary cutaway.
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) scrub(0.45)
    // Show the transport before the driver starts building its environment.
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(start) })
    return () => {
      cancelAnimationFrame(frame)
      stage?.dispose()
      stage = null
    }
  })

  $effect(() => {
    stage?.setTargetRect(targetRect)
  })

  $effect(() => {
    stage?.setPhotoAspect(photoAspect ?? null)
  })
</script>

<div class="unbox-overlay">
  <div class="unbox-scrim" style={`opacity:${hudOpacity};`}></div>
  <div class="unbox-canvas-host" bind:this={canvasHost} role="presentation" onclick={skip}></div>
  <div class="unbox-hud transport" style:opacity={paused ? 1 : hudOpacity}
    role="group" aria-label={isEn ? 'Case disassembly' : '拆盒动画'}>
    <span class="unbox-pip" class:preparing={!ready}></span>
    <span class="unbox-label">{archiveNo} · {skinLabel}</span>
    <button type="button" class="toggle" onclick={togglePlayback}
      aria-label={paused ? (isEn ? 'Resume' : '继续') : (isEn ? 'Pause' : '暂停')}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d={paused ? 'M4 2L14 8 4 14Z' : 'M3 2h4v12H3zM9 2h4v12H9z'} />
      </svg>
    </button>
    <input type="range" min="0" max="1000" step="1" value={Math.round(progress * 1000)}
      aria-label={isEn ? 'Disassembly progress' : '拆盒进度'}
      aria-valuetext={!ready ? (isEn ? 'Loading' : '准备中') : phases[phase] + ' ' + Math.round(progress * 100) + '%'}
      onkeydown={handleScrubKeydown}
      onpointerdown={() => scrub(progress)}
      oninput={(e) => scrub(e.currentTarget.valueAsNumber / 1000)}
      style:--progress={progress * 100 + '%'} />
    <span class="phase">{ready ? phases[phase] : isEn ? 'LOADING' : '准备中'}</span>
    <button type="button" onclick={skip}>{isEn ? 'Skip' : '跳过'} <kbd>Esc</kbd></button>
  </div>
</div>

<style>
  .unbox-hud.transport {
    pointer-events: auto;
    cursor: default;
    border-radius: 5px;
    padding: 5px 9px 5px 14px;
    font-size: 11px;
    letter-spacing: .06em;
    gap: 12px;
    max-width: calc(100% - 28px);
    background: color-mix(in srgb, var(--v-surface) 86%, transparent);
    box-shadow: 0 8px 24px #0002;
    backdrop-filter: blur(16px);
  }
  :global([data-interface="fusion"]) .unbox-hud.transport { border-radius: 24px; }
  .unbox-label { overflow: hidden; text-overflow: ellipsis; max-width: 26vw; }
  .transport button {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    cursor: pointer;
    padding: 6px;
    color: inherit;
    border: 0;
    background: transparent;
    font: inherit;
  }
  .transport .toggle { background: var(--v-text); color: var(--v-bg); border-radius: 50%; }
  .transport button:hover { color: var(--v-accent); }
  .transport :focus-visible { outline: 2px solid var(--v-accent); outline-offset: 2px; }
  kbd { padding: 1px 4px; font: inherit; border-radius: 4px; border: 1px solid var(--v-border); }
  .phase { min-width: 5em; text-align: center; }
  @media (prefers-reduced-motion: no-preference) {
    .preparing { animation: prepare 640ms ease-in-out infinite alternate; }
  }
  @keyframes prepare { to { opacity: .24; } }
  .transport input {
    appearance: none;
    width: clamp(80px, 16vw, 220px);
    flex-shrink: 1;
    min-width: 48px;
    cursor: ew-resize;
    padding: 0;
    height: 22px;
    background: linear-gradient(to right, var(--v-accent) var(--progress), var(--v-border) var(--progress)) center / 100% 3px no-repeat;
  }
  .transport input::-webkit-slider-thumb {
    appearance: none;
    height: 12px;
    width: 6px;
    border-radius: 2px;
    background: var(--v-text);
  }
  @media (max-width: 640px) {
    .unbox-label, .unbox-pip { display: none; }
  }
</style>
