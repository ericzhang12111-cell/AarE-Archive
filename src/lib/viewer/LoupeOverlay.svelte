<script lang="ts">
  import type { AppLocale } from '../settings/settingsStore.ts'
  import { orientedToSource } from './editRecipe.ts'
  import { drawGradedRegion } from './grading.ts'
  import type { Lut3DData } from './lut3d.ts'
  import type { EditRecipe } from './types.ts'

  interface RectBox {
    left: number
    top: number
    width: number
    height: number
  }

  interface Props {
    locale?: AppLocale
    image: HTMLImageElement | null
    recipe: EditRecipe
    lut: Lut3DData | null
    pointerX: number
    pointerY: number
    imgRect: RectBox | null
    active: boolean
    version: number
  }

  let { locale = 'zh', image, recipe, lut, pointerX, pointerY, imgRect, active, version }: Props = $props()

  let canvas = $state<HTMLCanvasElement | null>(null)
  let patch: HTMLCanvasElement | undefined
  let sampleX = $state(0)
  let sampleY = $state(0)
  let sampleHex = $state('#000000')
  let tainted = $state(false)

  const SIZE = 148
  const PATCH = 19 // 19x19 native pixels magnified cleanly ~7.8x
  const sample = $derived.by(() => {
    void version
    if (!active || !image?.complete || !imgRect || imgRect.width <= 0 || imgRect.height <= 0) return null
    const { naturalWidth: sourceW, naturalHeight: sourceH } = image
    if (sourceW <= 0 || sourceH <= 0) return null
    const u = (pointerX - imgRect.left) / imgRect.width
    const v = (pointerY - imgRect.top) / imgRect.height
    const { x, y, w, h } = recipe.crop
    if (u < x || v < y || u >= x + w || v >= y + h) return null
    const rotated = recipe.rotation === 90 || recipe.rotation === 270
    const width = rotated ? sourceH : sourceW
    const height = rotated ? sourceW : sourceH
    return { nx: Math.floor(u * width), ny: Math.floor(v * height), sourceW, sourceH, width, height }
  })

  const clampedPos = $derived.by(() => {
    const pad = 18
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    let x = pointerX + 22
    let y = pointerY - SIZE / 2
    if (x + SIZE + pad > vw) x = pointerX - SIZE - 22
    if (y < pad + 56) y = pad + 56
    if (y + SIZE + 34 + pad > vh) y = Math.max(pad + 56, vh - SIZE - 34 - pad)
    return { x: Math.round(x), y: Math.round(y) }
  })

  $effect(() => {
    void version
    if (!sample || !image || !canvas) return
    const { nx, ny, sourceW, sourceH, width, height } = sample
    const raw = orientedToSource(nx + 0.5, ny + 0.5, sourceW, sourceH, recipe)
    sampleX = Math.floor(raw.x)
    sampleY = Math.floor(raw.y)

    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return

    ctx.clearRect(0, 0, SIZE, SIZE)
    ctx.imageSmoothingEnabled = false
    const half = Math.floor(PATCH / 2)
    const sx = nx - half
    const sy = ny - half

    // Clip to source image bounds so out-of-range edge regions render clean matte backdrop.
    ctx.fillStyle = '#0e0e0e'
    ctx.fillRect(0, 0, SIZE, SIZE)

    const cell = SIZE / PATCH
    try {
      // Never read a scaled GPU preview. Sample and grade a native patch
      // in the same orientation and lens coordinates used by the export.
      if (!patch) {
        patch = document.createElement('canvas')
        patch.width = patch.height = PATCH
      }
      const sampler = patch.getContext('2d', { willReadFrequently: true })
      if (!sampler) return
      drawGradedRegion(sampler, image, { x: sx, y: sy, w: PATCH, h: PATCH, sourceW, sourceH }, recipe, lut)
      const { x, y, w, h } = recipe.crop
      ctx.save()
      ctx.beginPath()
      ctx.rect((x * width - sx) * cell, (y * height - sy) * cell, w * width * cell, h * height * cell)
      ctx.clip()
      ctx.drawImage(patch, 0, 0, SIZE, SIZE)
      ctx.restore()
      const centerPixel = sampler.getImageData(half, half, 1, 1).data
      const hex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase()
      sampleHex = `#${hex(centerPixel[0])}${hex(centerPixel[1])}${hex(centerPixel[2])}`
      tainted = false
    } catch {
      patch = undefined
      sampleHex = 'CORS'
      tainted = true
    }

    // Center pixel reticle
    const cx = half * cell
    ctx.strokeStyle = '#ff7a01'
    ctx.lineWidth = 1.5
    ctx.strokeRect(cx + 0.5, cx + 0.5, cell - 1, cell - 1)
  })
</script>

{#if sample}
  <div
    class="loupe-float"
    style={`transform: translate3d(${clampedPos.x}px, ${clampedPos.y}px, 0);`}
    role="status"
    aria-label={locale === 'en' ? 'Pixel loupe readout' : '像素放大镜读数'}
  >
    <canvas bind:this={canvas} width={SIZE} height={SIZE}></canvas>
    <div class="loupe-readout">
      <span class="loupe-coords">{sampleX}, {sampleY}</span>
      <span class="loupe-color">
        {#if !tainted}
          <i class="swatch" style={`background:${sampleHex}`}></i>
        {/if}
        {tainted ? (locale === 'en' ? 'N/A' : '不可读') : sampleHex}
      </span>
    </div>
  </div>
{/if}
