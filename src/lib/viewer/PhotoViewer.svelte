<script lang="ts">
  import { interfaceStyle } from '../style/interfacePreference.ts'
  import FusionIcon from '../style/FusionIcon.svelte'
  const fusion = $derived($interfaceStyle === 'fusion')
  import { onMount, untrack } from 'svelte'
  import SpecimenFrame from './SpecimenFrame.svelte'
  import LoupeOverlay from './LoupeOverlay.svelte'
  import CaseUnboxOverlay from './CaseUnboxOverlay.svelte'
  import ToneCurvePanel from './ToneCurvePanel.svelte'
  import type { CaseSkinId } from '../style/types.ts'
  import {
    CROP_ASPECT_PRESETS,
    type CropHandle,
    LUT_PRESETS,
    PRESET_LIST,
    PRESETS,
    applyAspectCrop,
    clampCrop,
    cloneRecipe,
    createDefaultRecipe,
    effectiveRecipeGrain,
    flipRecipe,
    isCropFull,
    isLutPreset,
    isRecipeModified,
    recipeToCssFilter,
    recipeToCssTransform,
    resizeCropSliderWithAspect,
    resizeCropWithAspect,
    rotateRecipe
  } from './editRecipe.ts'
  import {
    getCachedLutAsset,
    loadLutAsset,
    renderLutThumbnailDataUrl,
    type LoadedLutAsset
  } from './lutAssets.ts'
  import { LutStageRenderer } from './lutWebGL.ts'
  import { readExif } from './exif.ts'
  import {
    PLATE_TEMPLATES,
    PLATE_TONES,
    batchPhotoSettings,
    buildExportFilename,
    canvasToBlob,
    analyzePhoto,
    createDefaultExportOptions,
    loadFullResolutionImage,
    renderArchivalPlateCanvas,
    stripFileExtension
  } from './exportEngine.ts'
  import {
    applyCustomPlatePreset,
    createCustomPlatePreset,
    loadCustomPlatePresets,
    saveCustomPlatePresets
  } from './exportPresets.ts'
  import { copyCanvasPngToClipboard, pickBatchExportDir, saveBatchExportBlob, saveExportBlob } from './exportBridge.ts'
  import {
    areCurvesModified,
    cloneCurves,
    createDefaultCurves,
    type HistogramData
  } from './toneCurve.ts'
  import {
    FILM_ITEM_GAP,
    FILM_ITEM_WIDTH,
    FILM_STRIDE,
    computeFilmstripScrollTarget,
    computeFilmstripWindow,
    computeWheelScrollDelta,
    shouldFilmstripScrollInstant,
    shouldReadExif
  } from './filmstripWindow.ts'
  import {
    SLIDESHOW_INTERVAL_PRESETS,
    collectPhotoIndices,
    computeNextSlideIndex,
    computePrevSlideIndex,
    computeSlideProgress,
    loadSlideshowConfig,
    saveSlideshowConfig,
    type SlideshowConfig,
    type SlideshowTransition
  } from './slideshow.ts'
  import { PhotoPool } from './photoPool.ts'
  import { RecipeHistory } from './recipeHistory.ts'
  import { canEnterEditMode, resolveCaseStyle } from './viewerPolicy.ts'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import { filterText, paperText, templateText } from './viewerLabels.ts'
  import type {
    CaseStyle,
    CropBox,
    CustomPlatePreset,
    EditPreset,
    EditRecipe,
    EditTab,
    ExifSummary,
    ExportFormat,
    ExportOptions,
    ExportResolution,
    PhotoViewItem,
    PlateTone,
    PresetGroup,
    ViewerMode,
    ViewerTheme
  } from './types.ts'
  import type { FilmItem, PhotoSequence } from './photoSequence.ts'
  import './viewer.css'

  interface Props {
    items: PhotoViewItem[]
    index?: number
    photoSequence?: PhotoSequence | null
    pendingPhotoIndex?: number | null
    onSequenceRequest?: (index: number) => Promise<false | void>
    active?: boolean
    mode?: ViewerMode
    caseStyle?: CaseStyle
    caseSkin?: CaseSkinId
    playUnboxOnOpen?: boolean
    autoStartSlideshow?: boolean
    soundtrackTitle?: string | null
    soundtrackPlaying?: boolean
    soundtrackTrackCount?: number
    theme?: ViewerTheme
    locale?: AppLocale
    onThemeChange?: (next: ViewerTheme) => void
    hasEditCapability?: boolean
    initialRecipes?: Record<string, EditRecipe>
    onIndexChange?: (nextIndex: number, itemId: string) => void
    onOpenVideo?: (itemId: string) => void
    onRequestEdit?: (itemId: string) => void
    onTogglePick?: (itemId: string, nextPicked: boolean) => void | Promise<void>
    onSaveRecipe?: (itemId: string, recipe: EditRecipe) => void | boolean | Promise<void | boolean>
    onSlideshowActiveChange?: (active: boolean) => void
    onSlideshowAudioPlay?: () => void
    onSlideshowAudioPause?: () => void
    onSlideshowAudioNext?: () => void
    onSlideshowAudioPrev?: () => void
    onClose?: () => void
  }

  let {
    items,
    index = 0,
    photoSequence = null,
    pendingPhotoIndex = null,
    onSequenceRequest,
    active = true,
    mode = 'browse',
    caseStyle = 'plain',
    caseSkin = 'archive',
    playUnboxOnOpen = true,
    autoStartSlideshow = false,
    soundtrackTitle = null,
    soundtrackPlaying = false,
    soundtrackTrackCount = 0,
    theme = 'dark',
    locale = 'zh',
    onThemeChange,
    hasEditCapability = true,
    initialRecipes = {},
    onIndexChange,
    onOpenVideo,
    onRequestEdit,
    onTogglePick,
    onSaveRecipe,
    onSlideshowActiveChange,
    onSlideshowAudioPlay,
    onSlideshowAudioPause,
    onSlideshowAudioNext,
    onSlideshowAudioPrev,
    onClose
  }: Props = $props()

  // Local UI state initialized cleanly, synced whenever parent props change.
  let activeIndex = $state(0)
  let currentMode = $state<ViewerMode>('browse')
  let activeTheme = $state<ViewerTheme>('dark')

  let viewerRootEl = $state<HTMLDivElement | null>(null)
  let isNativeFullscreen = $state(false)
  let pickedMap = $state<Record<string, boolean>>({})
  let viewerHudText = $state('')
  let viewerHudTimer = 0

  let showFilmstrip = $state(true)
  let showInfo = $state(false)
  let loupeEnabled = $state(false)
  let failedThumbs = $state<Record<string, boolean>>({})

  // 3D CAD Case Unboxing transition state (plays once on viewer open or on manual UNBOX)
  let unboxActive = $state(false)
  let unboxRunId = $state(0)
  let unboxStage2dOpacity = $state(1)
  let unboxTargetRect = $state<{ left: number; top: number; width: number; height: number } | null>(null)
  let didInitialUnbox = $state(false)
  let stageMeasured = $state(false)

  // Soundtrack Slideshow Exhibition state
  let slideshowConfig = $state<SlideshowConfig>(loadSlideshowConfig())
  let slideshowActive = $state(false)
  let slideshowPaused = $state(false)
  let slideElapsedMs = $state(0)
  let slideSeq = $state(0)
  let dockAwake = $state(true)
  let dockHover = $state(false)
  let dockIdleTimer = 0
  let didAutoStartSlideshow = false

  // Zoom / Pan state
  let zoom = $state(1)
  let pixelRatio = $state(1)
  let panX = $state(0)
  let panY = $state(0)
  let isPanning = $state(false)
  let panStart = { id: -1, x: 0, y: 0, origX: 0, origY: 0 }

  // Loupe tracking state
  let pointerX = $state(0)
  let pointerY = $state(0)
  let pointerInside = $state(false)
  let loupeVersion = $state(0)

  // Edit mode state
  let editTab = $state<EditTab>('crop')
  let editorPanel = $state<HTMLElement | null>(null)
  const editTools = [
    ['crop', 'CROP', '裁剪'],
    ['adjust', 'ADJUST', '调整'],
    ['filter', 'FILTER', '滤镜'],
    ['export', 'EXPORT', '导出']
  ] as const
  let savedRecipes = $state<Record<string, EditRecipe>>({})
  let draftRecipe = $state<EditRecipe>(createDefaultRecipe())
  const editHistory = new RecipeHistory(createDefaultRecipe(), 50)
  let canUndoEdit = $state(false)
  let canRedoEdit = $state(false)
  let historyTimer = 0
  let skipNextHistoryTrack = false
  let selectedAspectId = $state<string>('free')
  let aspectLocked = $state(true)
  let ratioFlipped = $state(false)
  let comparingOriginal = $state(false)
  let spaceComparing = false
  let exitConfirmOpen = $state(false)
  let compareWasActive = false
  let compareDownAt = 0
  let savedFlash = $state(false)
  let savingRecipe = $state(false)
  let saveError = $state('')

  // Live histogram state (INFO + ADJUST)
  let histogramData = $state<HistogramData | null>(null)

  // Darkroom & Swiss Archival Plate Export state + Custom Frame Presets + Batch Export
  let exportOptions = $state<ExportOptions>(createDefaultExportOptions(null, 'dark'))
  let toneOverridden = false
  let customPresets = $state<CustomPlatePreset[]>(loadCustomPlatePresets())
  let presetNameDraft = $state('')
  let batchScope = $state<'all' | 'picked'>('all')
  let batchGradeMode = $state<'uniform' | 'per-item'>('uniform')
  let batchIncludeCrop = $state(false)
  let batchRunning = $state(false)
  let batchCancelRequested = $state(false)
  let batchProgress = $state({ done: 0, total: 0, currentName: '' })
  let exportPreviewCanvas = $state<HTMLCanvasElement | null>(null)
  let exportDims = $state({ outW: 0, outH: 0, photoW: 0, photoH: 0 })
  let livePalette = $state<string[]>([])
  let copiedHex = $state('')
  let exporting = $state(false)
  let exportStatus = $state('')
  let exportError = $state('')
  let previewError = $state('')

  // 3D LUT WebGL live preview & preset thumbnail state
  let lutCanvasEl = $state<HTMLCanvasElement | null>(null)
  let lutRenderer: LutStageRenderer | null = null
  let lutReady = $state(false)
  let imgLoadSeq = $state(0)
  let loadedLuts = $state<Partial<Record<EditPreset, LoadedLutAsset>>>({})
  let presetThumbUrls = $state<Record<string, string>>({})
  let presetThumbKey = ''
  const swatchGrade = $derived(JSON.stringify({ ...draftRecipe, preset: 'original' }))

  // EXIF & image DOM refs
  const pool = new PhotoPool()
  const preloadedPreviews = new Map<string, HTMLImageElement>()
  let lastBatchSig = ''
  let hiResReadyUrl = $state<string | null>(null)
  let sourceUnavailable = $state(false)
  let retrySource = $state(0)
  let stageEl = $state<HTMLElement | null>(null)
  let canvasWrapEl = $state<HTMLDivElement | null>(null)
  let imgEl = $state<HTMLImageElement | null>(null)
  let stripEl = $state<HTMLElement | null>(null)
  let stageSize = $state({ w: 960, h: 640 })
  let stripScrollLeft = $state(0)
  let stripViewportW = $state(960)
  let lastStripIdx = -1
  let lastStripEl: HTMLElement | null = null
  let naturalSize = $state({ w: 0, h: 0 })
  let imgRect = $state<{ left: number; top: number; width: number; height: number } | null>(null)
  let exifData = $state<ExifSummary | null>(null)
  let exifLoading = $state(false)
  let exifReadyUrl = $state('')

  function preloadPreview(url: string) {
    if (!url || preloadedPreviews.has(url)) return
    const img = new Image()
    if (!/^(blob:|data:)/i.test(url)) {
      img.crossOrigin = 'anonymous'
    }
    img.decoding = 'async'
    img.src = url
    preloadedPreviews.set(url, img)
    if (preloadedPreviews.size > 24) {
      const oldest = preloadedPreviews.keys().next().value
      if (oldest) {
        const oldImg = preloadedPreviews.get(oldest)
        if (oldImg) oldImg.src = ''
        preloadedPreviews.delete(oldest)
      }
    }
  }

  // Sync controlled props from host (important when returning from MV restores page index)
  $effect(() => {
    const maxIdx = Math.max(0, items.length - 1)
    activeIndex = Math.max(0, Math.min(maxIdx, index))
  })
  $effect(() => {
    currentMode = hasEditCapability ? mode : 'browse'
  })
  $effect(() => {
    const nextMap: Record<string, boolean> = {}
    for (const it of items) {
      if (it.picked) nextMap[it.itemId] = true
    }
    pickedMap = nextMap
  })
  $effect(() => {
    activeTheme = theme
    if (!toneOverridden) {
      untrack(() => {
        exportOptions = {
          ...exportOptions,
          tone: theme === 'light' ? 'paper' : 'carbon'
        }
      })
    }
  })
  $effect(() => {
    savedRecipes = Object.fromEntries(
      Object.entries(initialRecipes).map(([k, r]) => [k, cloneRecipe(r)])
    )
  })

  function showViewerHud(text: string) {
    viewerHudText = text
    window.clearTimeout(viewerHudTimer)
    viewerHudTimer = window.setTimeout(() => {
      viewerHudText = ''
    }, 1300)
  }

  function isItemPicked(item: PhotoViewItem | null): boolean {
    if (!item) return false
    return Boolean(pickedMap[item.itemId] ?? item.picked)
  }

  function togglePickCurrent() {
    const item = currentItem
    if (!item) return
    const next = !isItemPicked(item)
    pickedMap = { ...pickedMap, [item.itemId]: next }
    showViewerHud(next ? t('★ PICKED', '★ 已精选') : t('☆ UNPICKED', '☆ 已取消精选'))
    void onTogglePick?.(item.itemId, next)
  }

  async function enterNativeFullscreen() {
    if (!viewerRootEl || typeof document === 'undefined' || document.fullscreenElement) return
    try {
      await viewerRootEl.requestFullscreen?.()
    } catch {
      // Ignore fullscreen gesture denial
    }
  }

  async function exitNativeFullscreen() {
    if (typeof document === 'undefined' || !document.fullscreenElement) return
    if (viewerRootEl && document.fullscreenElement !== viewerRootEl) return
    try {
      await document.exitFullscreen()
    } catch {
      // Ignore fullscreen exit errors
    }
  }

  function toggleNativeFullscreen() {
    if (typeof document === 'undefined') return
    if (document.fullscreenElement) {
      void exitNativeFullscreen()
    } else {
      void enterNativeFullscreen()
    }
  }

  onMount(() => {
    const onDpiChange = () => { pixelRatio = window.devicePixelRatio || 1 }
    onDpiChange()
    window.addEventListener('resize', onDpiChange)
    const onFsChange = () => {
      isNativeFullscreen = Boolean(document.fullscreenElement && (!viewerRootEl || document.fullscreenElement === viewerRootEl))
    }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => {
      window.removeEventListener('resize', onDpiChange)
      document.removeEventListener('fullscreenchange', onFsChange)
    }
  })

  // Cleanup PhotoPool, WebGL LUT renderer, listeners, timers & preview cache on destroy
  $effect(() => {
    return () => {
      onCropPointerUp()
      batchCancelRequested = true
      if (dockIdleTimer) {
        window.clearTimeout(dockIdleTimer)
        dockIdleTimer = 0
      }
      if (viewerHudTimer) {
        window.clearTimeout(viewerHudTimer)
        viewerHudTimer = 0
      }
      if (typeof document !== 'undefined' && viewerRootEl && document.fullscreenElement === viewerRootEl) {
        void document.exitFullscreen().catch(() => {})
      }
      onSlideshowActiveChange?.(false)
      lutRenderer?.dispose()
      lutRenderer = null
      pool.dispose()
      for (const img of preloadedPreviews.values()) {
        img.src = ''
      }
      preloadedPreviews.clear()
    }
  })

  // Measure filmstrip viewport width and snap immediately on mount/remount (e.g. exiting Edit mode)
  $effect(() => {
    const el = stripEl
    if (!el) {
      lastStripEl = null
      return
    }
    if (el !== lastStripEl) {
      const targetLeft = computeFilmstripScrollTarget(
        untrack(() => filmIndex),
        untrack(() => filmTotalWidth),
        el.clientWidth
      )
      el.scrollLeft = targetLeft
      stripScrollLeft = targetLeft
      stripViewportW = el.clientWidth
    }
    const sync = () => {
      stripViewportW = el.clientWidth
      stripScrollLeft = el.scrollLeft
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  })

  // Measure available viewport stage dynamically so rotation & side-drawer toggles never clip SpecimenFrame.
  $effect(() => {
    const el = stageEl
    if (!el) return
    const sync = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        stageSize = { w: el.clientWidth, h: el.clientHeight }
        stageMeasured = true
      }
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  })

  const currentItem = $derived(items[activeIndex] ?? null)
  const isPhotoUnboxed = $derived(Boolean(playUnboxOnOpen || didInitialUnbox || unboxActive))
  const activeShell = $derived<CaseStyle>(resolveCaseStyle(currentItem, caseStyle, null, isPhotoUnboxed))
  const editAllowed = $derived(!sourceUnavailable && canEnterEditMode(hasEditCapability, currentItem))
  const systemPreview = $derived(currentItem?.url.endsWith('?view=photo'))
  const systemPreviewNotice = $derived(t(
    'This format uses a Windows preview. Edits and exports use up to 4096 px on the long side. The original stays intact.',
    '该格式由 Windows 解码，编辑和导出使用长边最多 4096 像素的预览图。原文件保持不变。'
  ))
  const batchHasSystemPreview = $derived(editTab === 'export' && items.some(it =>
    it.online && it.kind === 'photo' && it.url.endsWith('?view=photo') && (batchScope === 'all' || isItemPicked(it))))
  const pickedCount = $derived(items.reduce((acc, it) => acc + (pickedMap[it.itemId] ?? it.picked ? 1 : 0), 0))
  const onlinePhotoCount = $derived(items.filter((it) => it.kind === 'photo' && it.online).length)
  const pickedPhotoCount = $derived(
    items.filter((it) => it.kind === 'photo' && it.online && (pickedMap[it.itemId] ?? it.picked)).length
  )

  // Sync PhotoPool batch ONLY when the item list changes (never on page flip)
  $effect(() => {
    const urls = items.map((it) => (it.kind === 'photo' && it.online ? it.url : it.thumbUrl ?? ''))
    const sig = urls.join('\n')
    if (sig !== lastBatchSig) {
      lastBatchSig = sig
      pool.syncBatch(urls)
      lastStripIdx = -1
    }
  })

  // Instant adjacent preview warm-up + debounced adjacent full-res preload
  $effect(() => {
    const idx = activeIndex
    const list = items
    const fullUrls = list.map((it) => (it.kind === 'photo' && it.online ? it.url : ''))
    for (const offset of [1, -1]) {
      const neighbor = list[idx + offset]
      if (neighbor && neighbor.kind === 'photo' && neighbor.online) {
        const preview = neighbor.previewUrl ?? neighbor.thumbUrl
        if (preview) preloadPreview(preview)
      }
    }
    const timer = window.setTimeout(() => {
      pool.preloadAdjacent(fullUrls, idx)
    }, 220)
    return () => window.clearTimeout(timer)
  })

  const stageSrc = $derived.by(() => {
    const item = currentItem
    if (!item || item.kind !== 'photo' || !item.online) return ''
    if (
      hiResReadyUrl === item.url ||
      pool.getCached(item.url) ||
      (!item.previewUrl && !item.thumbUrl)
    ) {
      return item.url
    }
    return item.previewUrl ?? item.thumbUrl ?? item.url
  })

  // A bookmark/pick or recipe save can replace item objects without changing the photo.
  const photoKey = $derived(currentItem ? `${currentItem.itemId}|${currentItem.url}` : null)
  $effect(() => {
    void photoKey
    untrack(() => resetForPhoto(currentItem))
  })

  function resetForPhoto(item: PhotoViewItem | null) {
    onCropPointerUp()
    sourceUnavailable = false
    presetThumbKey = ''
    isPanning = false
    previewError = ''
    exportDims = { outW: 0, outH: 0, photoW: 0, photoH: 0 }
    zoom = 1
    panX = 0
    panY = 0
    comparingOriginal = false
    savedFlash = false
    saveError = ''
    exportStatus = ''
    exportError = ''
    livePalette = []
    copiedHex = ''
    exifData = null
    exifLoading = false
    exifReadyUrl = ''
    selectedAspectId = 'free'
    ratioFlipped = false
    naturalSize = { w: item?.width ?? 0, h: item?.height ?? 0 }

    exportOptions = {
      ...exportOptions,
      customTitle: item ? stripFileExtension(item.title) : t('SPECIMEN PLATE', '档案样片'),
      customNote: ''
    }

    const saved = item && savedRecipes[item.itemId]
    draftRecipe = saved ? cloneRecipe(saved) : createDefaultRecipe()
    window.clearTimeout(historyTimer)
    editHistory.reset(draftRecipe)
    canUndoEdit = canRedoEdit = false
    exitConfirmOpen = false
  }

  // Two-stage progressive load: show fast 1600px preview first, upgrade to 4K original after settle (or immediately on zoom/loupe/edit)
  $effect(() => {
    void retrySource
    const item = currentItem
    const urgent = zoom > 1 || loupeEnabled || currentMode === 'edit'
    if (!item || item.kind !== 'photo' || !item.online) {
      hiResReadyUrl = null
      return
    }
    if (pool.getCached(item.url)) {
      hiResReadyUrl = item.url
      return
    }
    hiResReadyUrl = null
    let cancelled = false
    const delay = urgent ? 0 : 90
    const timer = window.setTimeout(() => {
      if (cancelled) return
      void pool.load(item.url).then((loaded) => {
        if (cancelled || currentItem?.url !== item.url) return
        if (loaded) {
          hiResReadyUrl = item.url
          sourceUnavailable = false
        } else {
          sourceUnavailable = true
          didInitialUnbox = true
          finishUnbox()
        }
      })
    }, delay)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  })

  // On-demand EXIF loading: skip unless INFO drawer or Export Studio is open and format supports EXIF
  $effect(() => {
    const item = currentItem
    const needsExif = currentMode === 'browse'
      ? showInfo
      : editTab === 'export' && exportOptions.mode === 'plate' && exportOptions.showExif
    if (!shouldReadExif(item, needsExif) || !item || exifReadyUrl === item.url) {
      exifLoading = false
      return
    }
    const ac = new AbortController()
    exifLoading = true
    readExif(item.url, ac.signal).then((summary) => {
      if (!ac.signal.aborted) {
        // A successful read without embedded EXIF is also a result. Do not refetch on every slider move.
        exifReadyUrl = item.url
        exifData = summary
        exifLoading = false
      }
    })
    return () => ac.abort()
  })

  // Debounced live RGB & Luminance histogram (shown in INFO drawer and ADJUST tab)
  $effect(() => {
    const needed = currentMode === 'edit' ? editTab === 'adjust' : showInfo
    const item = currentItem
    const img = imgEl
    const seq = imgLoadSeq
    void seq
    if (!needed || !item || item.kind !== 'photo' || !item.online || !img || !img.complete || img.naturalWidth <= 0) {
      if (!needed) histogramData = null
      return
    }
    const recipeSnap = cloneRecipe(displayedRecipe)
    const lutAsset = recipeSnap.preset && isLutPreset(recipeSnap.preset) ? loadedLuts[recipeSnap.preset] ?? null : null
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      const analysis = analyzePhoto(img, recipeSnap, lutAsset?.lutData ?? null)
      if (cancelled) return
      histogramData = analysis?.histogram ?? null
      if (showInfo) livePalette = analysis?.palette ?? []
    }, 60)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  })

  function t(en: string, zh: string) {
    return locale === 'en' ? en : zh
  }

  // The four output paths share the same full-resolution source, LUT and print layout.
  async function renderOutput(
    item: PhotoViewItem,
    recipe: EditRecipe,
    options: ExportOptions,
    cancelled: () => boolean,
    previewEdge?: number
  ) {
    const current = item.itemId === currentItem?.itemId && item.url === currentItem.url
    const needExif = options.mode === 'plate' && shouldReadExif(item, options.showExif)
    const [image, lut, exif] = await Promise.all([
      current ? pool.load(item.url).then(record => record?.img) : loadFullResolutionImage(item.url),
      isLutPreset(recipe.preset) ? loadLutAsset(recipe.preset) : null,
      needExif ? (current && exifReadyUrl === item.url ? exifData : readExif(item.url)) : null
    ])
    if (cancelled()) return null
    if (!image?.naturalWidth) throw new Error(t('Source image unavailable', '无法读取原图'))
    if (isLutPreset(recipe.preset) && !lut) throw new Error(t('Filter unavailable', '无法读取滤镜'))
    return renderArchivalPlateCanvas(image, item, exif, recipe, options, previewEdge, lut?.lutData ?? null, locale)
  }

  // Preview only after the source settles. A thumbnail must never determine print dimensions.
  $effect(() => {
    if (currentMode !== 'edit' || editTab !== 'export' || batchRunning) return
    void locale
    const canvas = exportPreviewCanvas
    const item = currentItem
    if (!canvas || !item || item.kind !== 'photo' || !item.online || exifLoading) return
    const recipe = cloneRecipe(displayedRecipe)
    const options = { ...exportOptions }
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const output = await renderOutput(item, recipe, options, () => cancelled, 1360)
        if (!output) return
        const { canvas: image, outW, outH, photoW, photoH, palette } = output
        try {
          if (cancelled) return
          canvas.width = image.width
          canvas.height = image.height
          const ctx = canvas.getContext('2d')
          if (!ctx) throw new Error(t('Preview unavailable', '无法生成预览'))
          ctx.drawImage(image, 0, 0)
          exportDims = { outW, outH, photoW, photoH }
          livePalette = palette
          previewError = ''
        } finally {
          image.width = image.height = 0
        }
      } catch (err) {
        if (cancelled) return
        canvas.width = canvas.height = 0
        exportDims = { outW: 0, outH: 0, photoW: 0, photoH: 0 }
        previewError = err instanceof Error ? err.message : t('Preview failed', '预览失败')
      }
    }, 80)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  })

  // In file mode the filmstrip follows the filtered archive. Rendering, edits
  // and batch export still operate on the current case's actual media only.
  const filmItems = $derived(photoSequence?.rows ?? items)
  const filmIndex = $derived(photoSequence?.index ?? activeIndex)
  const stepFrom = $derived(pendingPhotoIndex ?? filmIndex)
  const filmTotalWidth = $derived(
    filmItems.length > 0 ? filmItems.length * FILM_STRIDE - FILM_ITEM_GAP : 0
  )
  const filmWindow = $derived(
    computeFilmstripWindow(filmItems.length, stripScrollLeft, stripViewportW, filmIndex, 10)
  )
  const visibleFilmItems = $derived.by(() => {
    const slice: Array<{ item: FilmItem; idx: number }> = []
    for (let i = filmWindow.start; i < filmWindow.end; i++) {
      const item = photoSequence && i === filmIndex ? currentItem : filmItems[i]
      if (item) slice.push({ item, idx: i })
    }
    return slice
  })

  // Recenter on selection or visibility changes, never on scroll.
  $effect(() => {
    const idx = filmIndex
    const visible = showFilmstrip
    const totalWidth = filmTotalWidth
    const el = stripEl
    if (!el || !visible || totalWidth <= 0) {
      if (!el) lastStripEl = null
      return
    }

    const isRemount = el !== lastStripEl
    lastStripEl = el
    const targetLeft = computeFilmstripScrollTarget(idx, totalWidth, el.clientWidth)
    const instant = shouldFilmstripScrollInstant({
      isRemount,
      prevIndex: lastStripIdx,
      nextIndex: idx,
      currentScrollLeft: el.scrollLeft,
      targetScrollLeft: targetLeft,
      viewportWidth: el.clientWidth
    })
    lastStripIdx = idx
    if (instant) {
      el.scrollLeft = targetLeft
      stripScrollLeft = targetLeft
    } else if (typeof el.scrollTo === 'function') {
      el.scrollTo({ left: targetLeft, behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
    } else {
      el.scrollLeft = targetLeft
    }
  })

  // Refresh image bounding rect for Pixel Loupe when stage geometry or active item changes
  $effect(() => {
    void activeIndex
    void currentMode
    void activeShell
    void fittedStage
    void zoom
    void panX
    void panY
    void showFilmstrip
    void showInfo

    requestAnimationFrame(() => {
      updateImgRect()
      loupeVersion++
    })
  })

  const displayedRecipe = $derived.by(() => {
    if (!currentItem) return createDefaultRecipe()
    if (currentMode === 'edit') {
      return comparingOriginal ? createDefaultRecipe() : draftRecipe
    }
    return savedRecipes[currentItem.itemId] ?? createDefaultRecipe()
  })

  const activeLutId = $derived<EditPreset | null>(
    isLutPreset(displayedRecipe.preset) ? displayedRecipe.preset : null
  )
  const curvesModified = $derived(areCurvesModified(displayedRecipe.curves))
  const activeCssFilter = $derived(recipeToCssFilter(displayedRecipe))
  const activeGrain = $derived(effectiveRecipeGrain(displayedRecipe))
  const useWebGlStage = $derived(Boolean(activeLutId || curvesModified || activeGrain || activeCssFilter !== 'none' || PRESETS[displayedRecipe.preset]?.vignette))
  let filterGroup = $state<'all' | PresetGroup>('all')
  const filteredPresets = $derived(
    filterGroup === 'all' ? PRESET_LIST : PRESET_LIST.filter((p) => p.group === filterGroup)
  )
  const activeCssTransform = $derived(recipeToCssTransform(displayedRecipe))
  const hasSavedEdit = $derived(
    currentItem ? isRecipeModified(savedRecipes[currentItem.itemId] ?? createDefaultRecipe()) : false
  )
  const draftModified = $derived(isRecipeModified(draftRecipe))

  // Load the active 3D LUT texture on demand
  $effect(() => {
    const presetId = activeLutId
    if (!presetId) return
    if (loadedLuts[presetId]) return
    const syncCached = getCachedLutAsset(presetId)
    if (syncCached) {
      untrack(() => {
        loadedLuts = { ...loadedLuts, [presetId]: syncCached }
      })
      return
    }
    let cancelled = false
    void loadLutAsset(presetId).then((asset) => {
      if (cancelled || !asset) return
      loadedLuts = { ...loadedLuts, [presetId]: asset }
    })
    return () => {
      cancelled = true
    }
  })

  // Dispose stale WebGL LutStageRenderer whenever its bound <canvas> unmounts (e.g. Export/Video switch)
  $effect(() => {
    const canvas = lutCanvasEl
    if (lutRenderer && lutRenderer.canvas !== canvas) {
      lutRenderer.dispose()
      lutRenderer = null
    }
  })

  // Render live photo through GPU WebGL shader whenever LUT, tone curve, photo, zoom, or tone changes
  $effect(() => {
    const presetId = activeLutId
    const asset = presetId ? loadedLuts[presetId] ?? null : null
    const needWebGl = useWebGlStage
    const canvas = lutCanvasEl
    const img = imgEl
    const seq = imgLoadSeq
    void seq
    const dispW = fittedStage.imgW
    const dispH = fittedStage.imgH
    const z = zoom
    const recipeSnap = cloneRecipe(displayedRecipe)

    if (
      !needWebGl ||
      (presetId && !asset) ||
      !canvas ||
      !img ||
      !img.complete ||
      img.naturalWidth <= 0 ||
      img.naturalHeight <= 0
    ) {
      lutReady = false
      return
    }

    if (lutRenderer && lutRenderer.canvas !== canvas) {
      lutRenderer.dispose()
      lutRenderer = null
    }
    if (!lutRenderer) {
      lutRenderer = new LutStageRenderer(canvas, (restored) => {
        if (canvas !== lutCanvasEl) return
        lutReady = false
        if (restored) imgLoadSeq++
      })
    }

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
    const maxEdge = z > 1.2 ? 3840 : 2560
    const nw = img.naturalWidth
    const nh = img.naturalHeight
    const wantW = Math.min(nw, Math.max(2, Math.round(dispW * z * dpr)))
    const wantH = Math.min(nh, Math.max(2, Math.round(dispH * z * dpr)))
    const scaleCap = Math.min(1, maxEdge / Math.max(wantW, wantH))
    const targetW = Math.max(2, Math.round(wantW * scaleCap))
    const targetH = Math.max(2, Math.round(wantH * scaleCap))

    const ok = lutRenderer.render(img, targetW, targetH, asset, recipeSnap)
    lutReady = ok
    if (ok && loupeEnabled) {
      requestAnimationFrame(() => loupeVersion++)
    }
  })

  // Changing the selected preset alone must not regenerate the whole filter grid.
  $effect(() => {
    if (currentMode !== 'edit' || editTab !== 'filter') return
    const item = currentItem
    if (!item || item.kind !== 'photo' || !item.online) return
    const thumbSrc = item.thumbUrl ?? item.previewUrl ?? item.url
    if (!thumbSrc) return
    const key = `${item.itemId}|${swatchGrade}`
    if (presetThumbKey === key) return
    presetThumbKey = ''
    const recipe = untrack(() => cloneRecipe(draftRecipe))
    let cancelled = false
    presetThumbUrls = {}

    void (async () => {
      try {
        const [thumbImg, ...assets] = await Promise.all([
          pool.getCached(thumbSrc) ?? loadFullResolutionImage(thumbSrc),
          ...LUT_PRESETS.map((p) => loadLutAsset(p.id))
        ])
        if (cancelled) return
        const nextMap: Record<string, string> = {}
        for (const [i, preset] of PRESET_LIST.entries()) {
          if (i && i % 6 === 0) await new Promise(requestAnimationFrame)
          if (cancelled) return
          const lut = assets.find(asset => asset?.preset === preset.id)?.lutData ?? null
          if (preset.lutFile && !lut) continue
          const dataUrl = renderLutThumbnailDataUrl(thumbImg, { ...recipe, preset: preset.id }, lut)
          if (dataUrl) nextMap[preset.id] = dataUrl
        }
        if (!cancelled && Object.keys(nextMap).length > 0) {
          presetThumbUrls = nextMap
          presetThumbKey = key
        }
      } catch {
        // Leave fallback base thumbnails intact if image decode fails
      }
    })()

    return () => {
      cancelled = true
    }
  })

  const imgAspect = $derived.by(() => {
    const w = naturalSize.w || currentItem?.width || 4
    const h = naturalSize.h || currentItem?.height || 3
    if (displayedRecipe.rotation === 90 || displayedRecipe.rotation === 270) {
      return h / w
    }
    return w / h
  })

  const fittedStage = $derived.by(() => {
    const nw = naturalSize.w || currentItem?.width || 1200
    const nh = naturalSize.h || currentItem?.height || 900
    const rot90 = displayedRecipe.rotation === 90 || displayedRecipe.rotation === 270
    const visNatW = rot90 ? nh : nw
    const visNatH = rot90 ? nw : nh

    const padX = activeShell === 'rhine' ? 196 : activeShell === 'lab' ? 124 : 96
    const padY = activeShell === 'rhine' ? 88 : activeShell === 'lab' ? 104 : 60
    const availW = Math.max(160, stageSize.w - padX)
    const availH = Math.max(160, stageSize.h - padY)

    const crop = currentMode === 'edit' && editTab === 'crop'
      ? { x: 0, y: 0, w: 1, h: 1 }
      : displayedRecipe.crop
    const scale = Math.min(availW / (visNatW * crop.w), availH / (visNatH * crop.h), 1.5)
    const planeW = visNatW * scale
    const planeH = visNatH * scale
    const boxW = Math.max(1, planeW * crop.w)
    const boxH = Math.max(1, planeH * crop.h)
    const imgW = rot90 ? planeH : planeW
    const imgH = rot90 ? planeW : planeH
    const left = planeW * (0.5 - crop.x)
    const top = planeH * (0.5 - crop.y)
    return { boxW, boxH, imgW, imgH, left, top, scale }
  })

  // Zoom is relative to fit. Show the actual image-to-screen pixel ratio to the user.
  const pixelZoom = $derived(1 / (fittedStage.scale * pixelRatio))
  const maxZoom = $derived(Math.min(64, Math.max(8, pixelZoom)))
  const canZoom = $derived(!sourceUnavailable && currentItem?.kind === 'photo' && currentItem.online)

  function updateImgRect() {
    if (!imgEl) {
      imgRect = null
      return
    }
    const r = imgEl.getBoundingClientRect()
    imgRect = { left: r.left, top: r.top, width: r.width, height: r.height }
  }

  function onFilmstripWheel(e: WheelEvent) {
    if (e.ctrlKey || !stripEl) return
    const delta = computeWheelScrollDelta(e.deltaX, e.deltaY, e.deltaMode, stripEl.clientWidth)
    if (delta === 0) return
    e.preventDefault()
    const maxScroll = Math.max(0, stripEl.scrollWidth - stripEl.clientWidth)
    const next = Math.max(0, Math.min(maxScroll, stripEl.scrollLeft + delta))
    stripEl.scrollLeft = next
    stripScrollLeft = next
  }

  function selectIndex(next: number) {
    if (!filmItems.length) return
    const clamped = Math.max(0, Math.min(filmItems.length - 1, next))
    if (clamped === stepFrom) return
    if (unboxActive || awaitingInitialUnbox) {
      didInitialUnbox = true
      finishUnbox()
    }
    if (photoSequence) {
      void onSequenceRequest?.(clamped).then((result) => {
        if (result === false && slideshowActive && !slideshowPaused) toggleSlideshowPause()
      })
      return
    }
    activeIndex = clamped
    const target = items[clamped]
    if (target) onIndexChange?.(clamped, target.itemId)
  }

  function prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
  }

  const awaitingInitialUnbox = $derived(
    !didInitialUnbox &&
      !unboxActive &&
      !autoStartSlideshow &&
      !slideshowActive &&
      playUnboxOnOpen &&
      currentMode === 'browse' &&
      currentItem?.kind === 'photo' &&
      Boolean(currentItem.online) &&
      !prefersReducedMotion()
  )

  const photoIndices = $derived(collectPhotoIndices(filmItems))
  const slideshowPhotoPos = $derived(photoIndices.indexOf(filmIndex))
  const slideshowProgressPct = $derived(
    (computeSlideProgress(slideElapsedMs, slideshowConfig.intervalSec) * 100).toFixed(2)
  )
  const hasSoundtrack = $derived(soundtrackTrackCount > 0 || Boolean(soundtrackTitle))
  const slideshowChromeHidden = $derived(slideshowActive && slideshowConfig.hideChrome)
  const slideStageClass = $derived.by(() => {
    if (!slideshowActive) return ''
    if (slideshowConfig.transition === 'cut') return 'slide-cut'
    if (slideshowConfig.transition === 'crossfade') return slideSeq % 2 === 0 ? 'slide-fade' : 'slide-fade-alt'
    return slideSeq % 2 === 0 ? 'slide-kb-a' : 'slide-kb-b'
  })

  function wakeSlideshowDock() {
    dockAwake = true
    if (dockIdleTimer) window.clearTimeout(dockIdleTimer)
    if (slideshowActive && !slideshowPaused && !dockHover) {
      dockIdleTimer = window.setTimeout(() => {
        if (slideshowActive && !slideshowPaused && !dockHover) {
          dockAwake = false
        }
      }, 3000)
    }
  }

  function updateSlideshowConfig(patch: Partial<SlideshowConfig>) {
    slideshowConfig = saveSlideshowConfig({ ...slideshowConfig, ...patch })
    wakeSlideshowDock()
  }

  function startSlideshow() {
    if (photoIndices.length === 0) return
    if (unboxActive) finishUnbox()
    didInitialUnbox = true
    currentMode = 'browse'
    showInfo = false
    loupeEnabled = false
    zoom = 1
    panX = 0
    panY = 0
    if (currentItem?.kind !== 'photo' || !currentItem.online) {
      selectIndex(photoIndices[0])
    }
    slideElapsedMs = 0
    slideSeq++
    slideshowPaused = false
    slideshowActive = true
    onSlideshowActiveChange?.(true)
    // The album action already starts the soundtrack, even if native playback is still pending.
    if (!autoStartSlideshow && slideshowConfig.syncAudio && hasSoundtrack && !soundtrackPlaying) {
      onSlideshowAudioPlay?.()
    }
    if (slideshowConfig.fullscreen) {
      void enterNativeFullscreen()
    }
    wakeSlideshowDock()
  }

  function stopSlideshow() {
    if (!slideshowActive) return
    slideshowActive = false
    slideshowPaused = false
    slideElapsedMs = 0
    if (dockIdleTimer) window.clearTimeout(dockIdleTimer)
    dockAwake = true
    onSlideshowActiveChange?.(false)
    void exitNativeFullscreen()
  }

  function toggleSlideshowPause() {
    if (!slideshowActive) return
    const nextPaused = !slideshowPaused
    slideshowPaused = nextPaused
    if (slideshowConfig.syncAudio && hasSoundtrack) {
      if (nextPaused) onSlideshowAudioPause?.()
      else onSlideshowAudioPlay?.()
    }
    wakeSlideshowDock()
  }

  function stepSlideshow(dir: 1 | -1) {
    const targetIdx =
      dir > 0
        ? computeNextSlideIndex(photoIndices, stepFrom, {
            loop: slideshowConfig.loop,
            shuffle: slideshowConfig.shuffle
          })
        : computePrevSlideIndex(photoIndices, stepFrom, slideshowConfig.loop)
    if (targetIdx === null) {
      slideshowPaused = true
      if (slideshowConfig.syncAudio && hasSoundtrack) {
        onSlideshowAudioPause?.()
      }
      wakeSlideshowDock()
      return
    }
    selectIndex(targetIdx)
    slideElapsedMs = 0
    slideSeq++
    wakeSlideshowDock()
  }

  function cycleInterval() {
    const presets = SLIDESHOW_INTERVAL_PRESETS
    const idx = presets.indexOf(slideshowConfig.intervalSec as (typeof presets)[number])
    const next = presets[(idx + 1) % presets.length]
    updateSlideshowConfig({ intervalSec: next })
  }

  function cycleTransition() {
    const modes: SlideshowTransition[] = ['kenburns', 'crossfade', 'cut']
    const idx = modes.indexOf(slideshowConfig.transition)
    updateSlideshowConfig({ transition: modes[(idx + 1) % modes.length] })
  }

  // Auto-start slideshow if launched from mixed collection CTA
  $effect(() => {
    if (autoStartSlideshow && !didAutoStartSlideshow && photoIndices.length > 0) {
      didAutoStartSlideshow = true
      startSlideshow()
    } else if (!autoStartSlideshow) {
      didAutoStartSlideshow = false
    }
  })

  // Slideshow lightweight RAF timer (0 overhead when inactive or paused)
  $effect(() => {
    if (!slideshowActive || slideshowPaused || currentMode !== 'browse') return
    let rafId = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(250, Math.max(0, now - last))
      last = now
      slideElapsedMs += dt
      const limitMs = Math.max(1000, slideshowConfig.intervalSec * 1000)
      if (slideElapsedMs >= limitMs && pendingPhotoIndex === null) {
        slideElapsedMs = 0
        stepSlideshow(1)
      }
      if (slideshowActive && !slideshowPaused) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  })

  function measureUnboxTargetRect(): { left: number; top: number; width: number; height: number } | null {
    if (!stageEl) return null
    const st = stageEl.getBoundingClientRect()
    if (st.width <= 0 || st.height <= 0) return null
    if (canvasWrapEl) {
      const cw = canvasWrapEl.getBoundingClientRect()
      // Only trust the DOM box when it has flushed to current fittedStage dimensions at 100% zoom
      if (
        cw.width > 0 &&
        cw.height > 0 &&
        Math.abs(cw.width - fittedStage.boxW) <= 2 &&
        Math.abs(cw.height - fittedStage.boxH) <= 2
      ) {
        return {
          left: cw.left - st.left,
          top: cw.top - st.top,
          width: cw.width,
          height: cw.height
        }
      }
    }
    return {
      left: (st.width - fittedStage.boxW) * 0.5,
      top: (st.height - fittedStage.boxH) * 0.5,
      width: fittedStage.boxW,
      height: fittedStage.boxH
    }
  }

  function finishUnbox() {
    unboxActive = false
    unboxStage2dOpacity = 1
  }

  function triggerUnbox(force = false) {
    if (sourceUnavailable || currentMode !== 'browse' || !currentItem || currentItem.kind !== 'photo' || !currentItem.online) {
      return
    }
    if (!force && prefersReducedMotion()) {
      didInitialUnbox = true
      finishUnbox()
      return
    }
    didInitialUnbox = true
    zoom = 1
    panX = 0
    panY = 0
    loupeEnabled = false
    unboxTargetRect = measureUnboxTargetRect()
    unboxStage2dOpacity = 0
    unboxRunId++
    unboxActive = true
  }

  // Wait for stage layout AND natural image aspect before starting initial unbox (with 350ms fallback cap)
  $effect(() => {
    if (
      didInitialUnbox ||
      unboxActive ||
      !playUnboxOnOpen ||
      !stageEl ||
      currentMode !== 'browse' ||
      !currentItem ||
      currentItem.kind !== 'photo' ||
      !currentItem.online
    ) {
      return
    }

    if (prefersReducedMotion()) {
      didInitialUnbox = true
      finishUnbox()
      return
    }

    const el = imgEl
    if (
      el &&
      el.complete &&
      el.naturalWidth > 0 &&
      el.naturalHeight > 0 &&
      (naturalSize.w <= 0 || naturalSize.h <= 0)
    ) {
      naturalSize = { w: el.naturalWidth, h: el.naturalHeight }
    }

    const ready = stageMeasured && naturalSize.w > 0 && naturalSize.h > 0
    let cancelled = false
    let rafId = 0
    let timerId = 0

    const launch = () => {
      if (cancelled || didInitialUnbox) return
      triggerUnbox(false)
    }

    if (ready) {
      rafId = requestAnimationFrame(launch)
    } else {
      timerId = window.setTimeout(() => {
        rafId = requestAnimationFrame(launch)
      }, 350)
    }

    return () => {
      cancelled = true
      if (rafId) cancelAnimationFrame(rafId)
      if (timerId) window.clearTimeout(timerId)
    }
  })

  // Keep 3D unbox handover target rect live-synced if stage size, image dimensions, shell, or drawers change mid-unbox
  $effect(() => {
    if (!unboxActive) return
    void stageSize.w
    void stageSize.h
    void naturalSize.w
    void naturalSize.h
    void fittedStage.boxW
    void fittedStage.boxH
    void activeShell
    void showFilmstrip
    void showInfo
    void displayedRecipe.rotation

    let cancelled = false
    const rafId = requestAnimationFrame(() => {
      if (cancelled || !unboxActive) return
      const next = measureUnboxTargetRect()
      if (next) unboxTargetRect = next
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(rafId)
    }
  })

  const hasUnsavedDraftChanges = $derived.by(() => {
    if (!currentItem) return false
    const base = savedRecipes[currentItem.itemId] ?? createDefaultRecipe()
    return JSON.stringify(draftRecipe) !== JSON.stringify(base)
  })

  function selectTool(tab: EditTab) {
    if (tab === editTab) return
    if (editorPanel) editorPanel.scrollTop = 0
    editTab = tab
  }

  function onToolKeyDown(event: KeyboardEvent, index: number) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const n = editTools.length
    const next = event.key === 'ArrowLeft' ? (index + n - 1) % n
      : event.key === 'ArrowRight' ? (index + 1) % n
      : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : -1
    if (next < 0) return
    event.preventDefault()
    event.stopPropagation()
    selectTool(editTools[next][0])
    const bar = (event.currentTarget as HTMLButtonElement).parentElement
    bar?.querySelectorAll('button')[next]?.focus()
  }

  function enterEditMode(initialTab: EditTab = 'crop') {
    if (!editAllowed || !currentItem) return
    if (slideshowActive) stopSlideshow()
    if (unboxActive) finishUnbox()
    draftRecipe = savedRecipes[currentItem.itemId]
      ? cloneRecipe(savedRecipes[currentItem.itemId])
      : createDefaultRecipe()
    window.clearTimeout(historyTimer)
    skipNextHistoryTrack = true
    editHistory.reset(draftRecipe)
    canUndoEdit = false
    canRedoEdit = false
    exitConfirmOpen = false
    spaceComparing = false
    editTab = initialTab
    zoom = 1
    panX = 0
    panY = 0
    loupeEnabled = false
    comparingOriginal = false
    savedFlash = false
    saveError = ''
    exportStatus = ''
    exportError = ''
    currentMode = 'edit'
    onRequestEdit?.(currentItem.itemId)
  }

  async function runExportImage(copy: boolean) {
    const item = currentItem
    if (!item || item.kind !== 'photo' || !item.online || exporting || batchRunning) return
    const recipe = cloneRecipe(draftRecipe)
    const options = { ...exportOptions }
    const key = photoKey
    exporting = true
    exportError = ''
    exportStatus = ''
    try {
      const output = await renderOutput(item, recipe, options, () => photoKey !== key)
      if (!output) return
      try {
        if (copy) {
          const ok = await copyCanvasPngToClipboard(output.canvas)
          if (ok) exportStatus = t('PNG copied', 'PNG 已复制到剪贴板')
          else exportError = t('Clipboard unavailable', '剪贴板不可用')
          return
        }
        const blob = await canvasToBlob(output.canvas, options.format, options.quality)
        const fileName = buildExportFilename(item, recipe, options)
        const result = await saveExportBlob(blob, fileName, options.format)
        exportStatus = result.status === 'saved'
          ? `${t('Saved', '已保存')} · ${result.path.split(/[\\/]/).pop() ?? fileName}`
          : t('Cancelled', '已取消')
      } finally {
        output.canvas.width = output.canvas.height = 0
      }
    } catch (err) {
      exportError = err instanceof Error && locale === 'en' ? err.message : t('Export failed', '导出失败，请检查原图和目标位置')
    } finally {
      exporting = false
    }
  }

  async function copyPaletteSwatch(hex: string) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(hex)
        copiedHex = hex
        window.setTimeout(() => {
          if (copiedHex === hex) copiedHex = ''
        }, 1400)
      }
    } catch {
      // ignore clipboard permission denial
    }
  }

  function handleSaveCustomPreset() {
    const preset = createCustomPlatePreset(presetNameDraft || `${t('PLATE', '画框')} ${customPresets.length + 1}`, exportOptions)
    customPresets = saveCustomPlatePresets([...customPresets, preset])
    presetNameDraft = ''
    exportStatus = `${t('SAVED PRESET', '已保存预设')} · ${preset.name}`
  }

  function handleApplyCustomPreset(preset: CustomPlatePreset) {
    toneOverridden = true
    exportOptions = applyCustomPlatePreset(exportOptions, preset)
    exportStatus = `${t('APPLIED', '已应用预设')} · ${preset.name}`
  }

  function handleDeleteCustomPreset(id: string) {
    customPresets = saveCustomPlatePresets(customPresets.filter((p) => p.id !== id))
  }

  async function runBatchExport() {
    if (batchRunning || exporting || !currentItem) return
    const candidates = items.filter(it => it.kind === 'photo' && it.online && (batchScope === 'all' || isItemPicked(it)))
    const total = candidates.length
    if (total === 0) {
      exportError = t('No online photos in this selection', '选择范围内没有在线照片')
      return
    }
    // Freeze the settings before the native dialog opens. Saved recipes are immutable snapshots.
    const snapshot = {
      current: currentItem,
      recipe: cloneRecipe(draftRecipe),
      saved: savedRecipes,
      mode: batchGradeMode,
      includeCrop: batchIncludeCrop,
      options: { ...exportOptions }
    }
    batchRunning = true
    batchCancelRequested = false
    batchProgress = { done: 0, total, currentName: t('Choose folder…', '选择文件夹…') }
    exportError = ''
    exportStatus = ''
    let exported = 0
    let failed = 0
    let firstFailed = ''
    try {
      const dir = await pickBatchExportDir()
      if (!dir) return
      for (const [index, target] of candidates.entries()) {
        if (batchCancelRequested) break
        batchProgress = { done: index, total, currentName: target.title }
        const { recipe, options } = batchPhotoSettings(target, snapshot)
        let blob: Blob
        try {
          const output = await renderOutput(target, recipe, options, () => batchCancelRequested)
          if (!output) break
          try {
            blob = await canvasToBlob(output.canvas, options.format, options.quality)
          } finally {
            output.canvas.width = output.canvas.height = 0
          }
        } catch {
          // A corrupt source is local to this item. A destination failure stops the entire batch.
          if (batchCancelRequested) break
          if (!failed) firstFailed = target.title
          failed++
          continue
        }
        if (batchCancelRequested) break
        const fileName = buildExportFilename(target, recipe, options)
        await saveBatchExportBlob(dir.token, blob, fileName, options.format)
        exported++
        batchProgress = { done: index + 1, total, currentName: target.title }
      }
      const count = `${t('Exported', '已导出')} ${exported}/${total}`
      if (failed) exportError = `${count} · ${t('Skipped', '已跳过')} ${failed} · ${firstFailed}`
      else if (batchCancelRequested) exportStatus = `${t('Cancelled', '已取消')} · ${count}`
      else exportStatus = `${count} → ${dir.token === 'browser' ? t('Downloads', '下载目录') : dir.dirPath}`
    } catch (err) {
      const reason = err instanceof Error && locale === 'en' ? err.message : t('Cannot write to destination', '无法写入目标文件夹')
      exportError = `${reason} · ${t('Exported', '已导出')} ${exported}/${total}`
    } finally {
      batchRunning = false
    }
  }

  $effect(() => {
    if (currentMode !== 'edit') return
    const snap = cloneRecipe(draftRecipe)
    if (skipNextHistoryTrack) {
      skipNextHistoryTrack = false
      return
    }
    // Long pointer drags are one edit. Do not commit a pause halfway through.
    if (cropDrag) return
    window.clearTimeout(historyTimer)
    historyTimer = window.setTimeout(() => {
      historyTimer = 0
      if (editHistory.push(snap)) {
        canUndoEdit = editHistory.canUndo()
        canRedoEdit = editHistory.canRedo()
      }
    }, 220)
    return () => {
      window.clearTimeout(historyTimer)
    }
  })

  function undoDraftEdit() {
    if (currentMode !== 'edit') return
    window.clearTimeout(historyTimer)
    historyTimer = 0
    editHistory.push(cloneRecipe(draftRecipe))
    const prev = editHistory.undo()
    if (!prev) {
      canUndoEdit = editHistory.canUndo()
      canRedoEdit = editHistory.canRedo()
      return
    }
    skipNextHistoryTrack = true
    draftRecipe = cloneRecipe(prev)
    canUndoEdit = editHistory.canUndo()
    canRedoEdit = editHistory.canRedo()
    showViewerHud(locale === 'en' ? '↶ UNDO' : '↶ 撤销')
  }

  function redoDraftEdit() {
    if (currentMode !== 'edit') return
    window.clearTimeout(historyTimer)
    historyTimer = 0
    const next = editHistory.redo()
    if (!next) return
    skipNextHistoryTrack = true
    draftRecipe = cloneRecipe(next)
    canUndoEdit = editHistory.canUndo()
    canRedoEdit = editHistory.canRedo()
    showViewerHud(locale === 'en' ? '↷ REDO' : '↷ 重做')
  }

  function focusKeepEditing(button: HTMLButtonElement) {
    const previous = document.activeElement
    button.focus({ preventScroll: true })
    return {
      destroy() {
        if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
      }
    }
  }

  function exitEditMode(force = false) {
    if (batchRunning || exporting || savingRecipe) return
    if (!force && hasUnsavedDraftChanges) {
      exitConfirmOpen = true
      return
    }
    window.clearTimeout(historyTimer)
    historyTimer = 0
    exitConfirmOpen = false
    spaceComparing = false
    comparingOriginal = false
    currentMode = 'browse'
  }

  async function saveDraftRecipe() {
    if (!canEnterEditMode(hasEditCapability, currentItem) || !currentItem || savingRecipe) return
    const itemId = currentItem.itemId
    const copy = cloneRecipe(draftRecipe)
    saveError = ''
    savedFlash = false

    if (onSaveRecipe) {
      savingRecipe = true
      try {
        const outcome = await onSaveRecipe(itemId, cloneRecipe(copy))
        if (outcome === false) {
          saveError = t('Save failed', '保存失败')
          return
        }
      } catch {
        saveError = t('Save failed', '保存失败')
        return
      } finally {
        savingRecipe = false
      }
    }

    savedRecipes = { ...savedRecipes, [itemId]: copy }
    if (currentItem?.itemId !== itemId || hasUnsavedDraftChanges) return
    exitConfirmOpen = false
    savedFlash = true
    showViewerHud(locale === 'en' ? '✓ RECIPE SAVED' : '✓ 已保存配方')
    setTimeout(() => {
      savedFlash = false
    }, 1600)
  }

  function resetDraftRecipe() {
    selectedAspectId = 'free'
    ratioFlipped = false
    draftRecipe = createDefaultRecipe()
  }

  const selectedAspect = $derived.by<number | null>(() => {
    if (selectedAspectId === 'free') return null
    const found = CROP_ASPECT_PRESETS.find((p) => p.id === selectedAspectId)
    if (!found || found.ratio === null) return null
    const base = found.ratio === 'original' ? imgAspect : found.ratio
    if (!Number.isFinite(base) || base <= 0) return null
    return ratioFlipped && Math.abs(base - 1) > 0.001 ? 1 / base : base
  })
  const activeLockedAspect = $derived(aspectLocked ? selectedAspect : null)

  const turned = $derived(draftRecipe.rotation === 90 || draftRecipe.rotation === 270)

  function rotateDraft(delta: 90 | -90) {
    draftRecipe = rotateRecipe(draftRecipe, delta)
    if (!['free', 'original', '1:1'].includes(selectedAspectId)) ratioFlipped = !ratioFlipped
  }

  function selectAspectPreset(id: string) {
    selectedAspectId = id
    ratioFlipped = false
    if (id === 'free') return
    const found = CROP_ASPECT_PRESETS.find((p) => p.id === id)
    if (!found) return
    const ratio = found.ratio === 'original' ? imgAspect : found.ratio
    draftRecipe.crop = applyAspectCrop(ratio, imgAspect)
  }

  function flipAspectRatioSelection() {
    if (selectedAspectId === 'free' || selectedAspectId === '1:1') return
    ratioFlipped = !ratioFlipped
    const ratio = selectedAspect
    if (ratio !== null) {
      draftRecipe.crop = applyAspectCrop(ratio, imgAspect)
    }
  }

  function boundPan(x: number, y: number, scale: number) {
    const maxX = Math.max(0, (fittedStage.boxW * scale - stageSize.w) / 2)
    const maxY = Math.max(0, (fittedStage.boxH * scale - stageSize.h) / 2)
    return { x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) }
  }

  // Re-clamp after opening the inspector, changing DPI or resizing the window.
  $effect(() => {
    if (zoom <= 1) return
    const p = boundPan(panX, panY, zoom)
    if (p.x !== panX) panX = p.x
    if (p.y !== panY) panY = p.y
  })

  function stepZoom(factor: number, anchor?: { clientX: number; clientY: number }) {
    if (!canZoom || !Number.isFinite(factor)) return
    if (unboxActive || awaitingInitialUnbox) {
      didInitialUnbox = true
      finishUnbox()
    }
    const next = Math.max(Math.min(0.25, pixelZoom), Math.min(maxZoom, zoom * factor))
    const rect = stageEl?.getBoundingClientRect()
    const x = anchor && rect ? anchor.clientX - rect.left - rect.width / 2 : 0
    const y = anchor && rect ? anchor.clientY - rect.top - rect.height / 2 : 0
    const p = boundPan(x - (x - panX) * next / zoom, y - (y - panY) * next / zoom, next)
    panX = next > 1 ? p.x : 0
    panY = next > 1 ? p.y : 0
    zoom = next
    if (isPanning && anchor) {
      panStart = { id: panStart.id, x: anchor.clientX, y: anchor.clientY, origX: panX, origY: panY }
    }
  }

  function toggleFitZoom(anchor?: MouseEvent) {
    const detailZoom = Math.abs(pixelZoom - 1) < 0.02 ? 2 : pixelZoom
    stepZoom((Math.abs(zoom - 1) < 0.02 ? detailZoom : 1) / zoom, anchor)
  }

  function onStageWheel(e: WheelEvent) {
    if (currentMode !== 'browse' || !currentItem || currentItem.kind !== 'photo' || !currentItem.online) {
      return
    }
    e.preventDefault()
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stageSize.h : 1)
    stepZoom(Math.exp(-Math.max(-180, Math.min(180, dy)) * (e.ctrlKey ? 0.009 : 0.0016)), e)
  }

  function onStagePointerDown(e: PointerEvent) {
    if (currentMode !== 'browse' || zoom <= 1 || e.button !== 0 || !e.isPrimary || isPanning) return
    if ((e.target as Element)?.closest('button, a, input, select')) return
    e.preventDefault()
    isPanning = true
    panStart = { id: e.pointerId, x: e.clientX, y: e.clientY, origX: panX, origY: panY }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  function onStagePointerMove(e: PointerEvent) {
    pointerX = e.clientX
    pointerY = e.clientY
    pointerInside = true
    if (loupeEnabled) {
      updateImgRect()
      loupeVersion++
    }
    if (isPanning && e.pointerId === panStart.id) {
      const p = boundPan(panStart.origX + e.clientX - panStart.x, panStart.origY + e.clientY - panStart.y, zoom)
      panX = p.x
      panY = p.y
    }
  }

  function onStagePointerUp(e: PointerEvent) {
    if (isPanning && e.pointerId === panStart.id) {
      isPanning = false
      try {
        ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
      } catch {
        // ignore if capture was already lost
      }
    }
  }

  // Interactive crop box drag inside Edit Mode
  const cropHandles: Array<[CropHandle, string, string]> = [
    ['nw', 'top-left', '左上'], ['n', 'top', '上'], ['ne', 'top-right', '右上'], ['e', 'right', '右'],
    ['se', 'bottom-right', '右下'], ['s', 'bottom', '下'], ['sw', 'bottom-left', '左下'], ['w', 'left', '左']
  ]
  let cropDrag: {
    id: number
    owner: HTMLElement
    kind: 'move' | CropHandle
    startX: number
    startY: number
    rectW: number
    rectH: number
    orig: CropBox
  } | null = null

  function startCropDrag(e: PointerEvent, kind: 'move' | CropHandle) {
    e.stopPropagation()
    if (e.button !== 0 || !e.isPrimary || cropDrag) return
    e.preventDefault()
    const targetEl = canvasWrapEl ?? imgEl
    if (!targetEl) return
    const rect = targetEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const owner = e.currentTarget as HTMLElement
    window.clearTimeout(historyTimer)
    editHistory.push(cloneRecipe(draftRecipe))
    canUndoEdit = editHistory.canUndo()
    canRedoEdit = editHistory.canRedo()
    owner.setPointerCapture(e.pointerId)
    owner.addEventListener('lostpointercapture', onCropPointerUp)
    cropDrag = {
      id: e.pointerId, owner,
      kind,
      startX: e.clientX,
      startY: e.clientY,
      rectW: rect.width,
      rectH: rect.height,
      orig: { ...draftRecipe.crop }
    }
    window.addEventListener('pointermove', onCropPointerMove)
    window.addEventListener('pointerup', onCropPointerUp)
    window.addEventListener('pointercancel', onCropPointerUp)
  }

  function onCropPointerMove(e: PointerEvent) {
    if (!cropDrag || cropDrag.id !== e.pointerId) return
    const dx = (e.clientX - cropDrag.startX) / cropDrag.rectW
    const dy = (e.clientY - cropDrag.startY) / cropDrag.rectH
    const o = cropDrag.orig

    if (cropDrag.kind === 'move') {
      const nextX = Math.max(0, Math.min(1 - o.w, o.x + dx))
      const nextY = Math.max(0, Math.min(1 - o.h, o.y + dy))
      draftRecipe.crop = clampCrop({ ...o, x: nextX, y: nextY })
      return
    }

    draftRecipe.crop = resizeCropWithAspect(o, cropDrag.kind, dx, dy, activeLockedAspect, imgAspect)
  }

  function onCropPointerUp(e?: PointerEvent) {
    if (!cropDrag || (e && e.pointerId !== cropDrag.id)) return
    const { id, owner, orig } = cropDrag
    cropDrag = null
    owner.removeEventListener('lostpointercapture', onCropPointerUp)
    if (owner.hasPointerCapture(id)) owner.releasePointerCapture(id)
    if (e?.type === 'pointercancel') draftRecipe.crop = orig
    else if (e && currentMode === 'edit') {
      editHistory.push(cloneRecipe(draftRecipe))
      canUndoEdit = editHistory.canUndo()
      canRedoEdit = editHistory.canRedo()
    }
    window.removeEventListener('pointermove', onCropPointerMove)
    window.removeEventListener('pointerup', onCropPointerUp)
    window.removeEventListener('pointercancel', onCropPointerUp)
  }

  function nudgeCrop(e: KeyboardEvent) {
    if (!e.key.startsWith('Arrow') || e.ctrlKey || e.metaKey || e.altKey || cropDrag) return
    e.preventDefault()
    e.stopPropagation()
    const px = e.shiftKey ? 10 : 1
    const dx = (e.key === 'ArrowLeft' ? -px : e.key === 'ArrowRight' ? px : 0) / Math.max(1, turned ? naturalSize.h : naturalSize.w)
    const dy = (e.key === 'ArrowUp' ? -px : e.key === 'ArrowDown' ? px : 0) / Math.max(1, turned ? naturalSize.w : naturalSize.h)
    const handle = (e.target as HTMLElement).dataset.handle as CropHandle | undefined
    const c = draftRecipe.crop
    draftRecipe.crop = handle
      ? resizeCropWithAspect(c, handle, dx, dy, activeLockedAspect, imgAspect)
      : clampCrop({ ...c, x: c.x + dx, y: c.y + dy })
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (!active || e.defaultPrevented || e.isComposing) return
    if (exitConfirmOpen && e.key !== 'Escape') {
      if (e.ctrlKey || e.metaKey) e.preventDefault()
      return
    }
    if (cropDrag && e.key !== 'Escape') {
      if (e.ctrlKey || e.metaKey || e.code === 'Space') e.preventDefault()
      return
    }
    if (unboxActive && e.target instanceof HTMLElement && e.target.closest('.unbox-hud') &&
        (e.code === 'Space' || e.key === 'Home' || e.key === 'End')) return
    if ((unboxActive || awaitingInitialUnbox) && (e.key === 'Escape' || e.code === 'Space')) {
      e.preventDefault()
      e.stopImmediatePropagation()
      didInitialUnbox = true
      finishUnbox()
      return
    }
    const target = e.target as HTMLElement | null
    const isTextField =
      target &&
      ((target instanceof HTMLInputElement && target.type !== 'range' && target.type !== 'checkbox') ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target.isContentEditable)
    if (isTextField) {
      if (e.key !== 'Escape') return
    }
    if (currentMode === 'edit' && (e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = e.key.toLowerCase()
      if ((k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey)) {
        e.preventDefault()
        redoDraftEdit()
        return
      }
      if (k === 's' && !e.shiftKey) {
        e.preventDefault()
        void saveDraftRecipe()
        return
      }
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault()
        undoDraftEdit()
        return
      }
    }
    if (currentMode === 'edit' && e.code === 'Space' && !isTextField && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return
      e.preventDefault()
      if (!spaceComparing) {
        spaceComparing = true
        comparingOriginal = true
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (e.repeat) return
      if (cropDrag) {
        draftRecipe.crop = cropDrag.orig
        onCropPointerUp()
        return
      }
      if (exitConfirmOpen) {
        if (!savingRecipe) exitConfirmOpen = false
        return
      }
      if (batchRunning) {
        batchCancelRequested = true
        return
      }
      if (slideshowActive) {
        stopSlideshow()
        return
      }
      if (currentMode === 'edit') exitEditMode()
      else onClose?.()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (currentMode === 'browse') {
      if (slideshowActive && e.code === 'Space') {
        e.preventDefault()
        toggleSlideshowPause()
        return
      }
      if (e.key === 'ArrowLeft') {
        if (slideshowActive) stepSlideshow(-1)
        else selectIndex(stepFrom - 1)
      } else if (e.key === 'ArrowRight') {
        if (slideshowActive) stepSlideshow(1)
        else selectIndex(stepFrom + 1)
      }
      else if (e.key === 'Home') selectIndex(0)
      else if (e.key === 'End') selectIndex(filmItems.length - 1)
      else if (e.key === '+' || e.key === '=') stepZoom(1.25)
      else if (e.key === '-') stepZoom(0.8)
      else if (e.key === '1') stepZoom(pixelZoom / zoom)
      else if (e.key === '0') {
        zoom = 1
        panX = 0
        panY = 0
      } else if (e.key.toLowerCase() === 's' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (slideshowActive) stopSlideshow()
        else startSlideshow()
      } else if (e.key.toLowerCase() === 'p' && !e.shiftKey) togglePickCurrent()
      else if (e.key.toLowerCase() === 'l' || e.key.toLowerCase() === 'z') loupeEnabled = !loupeEnabled
      else if (e.key.toLowerCase() === 'i') showInfo = !showInfo
      else if (e.key.toLowerCase() === 'b' || (e.key.toLowerCase() === 'f' && e.shiftKey)) {
        showFilmstrip = !showFilmstrip
      } else if (e.key.toLowerCase() === 'f') {
        toggleNativeFullscreen()
      } else if (e.key.toLowerCase() === 'e' && e.shiftKey) enterEditMode('export')
      else if (e.key.toLowerCase() === 'e') enterEditMode('crop')
    }
  }

  function handleKeyUp(e: KeyboardEvent) {
    if (e.code === 'Space' && spaceComparing) {
      spaceComparing = false
      comparingOriginal = false
    }
  }

  function handleWindowBlur() {
    onCropPointerUp()
    isPanning = false
    if (spaceComparing) {
      spaceComparing = false
      comparingOriginal = false
    }
  }

  function formatBytes(bytes?: number): string {
    if (!bytes || bytes <= 0) return '—'
    const units = ['B', 'KB', 'MB', 'GB']
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
    return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
  }

  const adjustFields: Array<{
    key: 'exposure' | 'contrast' | 'highlights' | 'shadows' | 'saturation' | 'warmth'
    label: string
  }> = $derived([
    { key: 'exposure', label: t('Exposure', '曝光') },
    { key: 'contrast', label: t('Contrast', '对比度') },
    { key: 'highlights', label: t('Highlights', '高光') },
    { key: 'shadows', label: t('Shadows', '阴影') },
    { key: 'saturation', label: t('Saturation', '饱和度') },
    { key: 'warmth', label: t('Warmth', '色温') }
  ])
</script>

<svelte:window onkeydown={handleKeyDown} onkeyup={handleKeyUp} onblur={handleWindowBlur} />

<div
  bind:this={viewerRootEl}
  class="rhine-viewer rhine-theme"
  lang={locale === 'zh' ? 'zh-CN' : 'en'}
  class:is-light={activeTheme === 'light'}
  class:is-dark={activeTheme === 'dark'}
  class:is-theater={slideshowChromeHidden}
  role="region"
  aria-label={t('AarE media viewer', 'AarE 看图器')}
  onpointermove={() => {
    if (slideshowActive) wakeSlideshowDock()
  }}
>
  <!-- Top Command Bar (Windows Photos Dual-Mode Header) -->
  {#if !slideshowChromeHidden}
  <header class="viewer-topbar" inert={exitConfirmOpen || batchRunning || exporting}>
    <div class="bar-left">
      {#if currentMode === 'browse'}
        {#if onClose}
          <button class="v-btn" onclick={() => onClose?.()} title={t('Close Viewer (Esc)', '关闭看图器 (Esc)')}>{t('← BACK', '← 返回')}</button>
        {/if}
        <span class="item-counter" aria-busy={pendingPhotoIndex !== null}
          title={photoSequence ? t('Photos in the current archive selection', '当前档案筛选中的照片') : undefined}>
          {filmItems.length ? String(filmIndex + 1).padStart(2, '0') : '00'} / {String(filmItems.length).padStart(2, '0')}
        </span>
        <span class="item-title" title={currentItem?.title ?? ''}>
          {currentItem?.title ?? t('NO SPECIMEN', '未选择档案')}
        </span>
      {:else}
        <button class="v-btn" onclick={() => exitEditMode()} title={t('Return to Browse Mode (Esc)', '返回浏览 (Esc)')}>{t('← BROWSE', '← 浏览')}</button>
        <span class="item-counter">{t('EDIT', '编辑')}</span>
        <span class="item-title">{currentItem?.title ?? ''}</span>
      {/if}
    </div>

    <div class="bar-center">
      {#if currentMode === 'browse'}
        <button
          class="v-btn"
          class:active={isItemPicked(currentItem)}
          aria-pressed={isItemPicked(currentItem)}
          disabled={!currentItem}
          onclick={togglePickCurrent}
          title={t(`Toggle pick (P) · ${pickedCount} picked`, `标记精选 (P) · 已选 ${pickedCount} 项`)}
        >
          {#if fusion}<FusionIcon name="pick" label={t('Pick', '精选')} solid={isItemPicked(currentItem)} />
          {:else}{isItemPicked(currentItem) ? t('★ PICKED', '★ 已精选') : t('☆ PICK', '☆ 精选')}{/if}
        </button>

        <button
          class="v-btn"
          class:active={slideshowActive}
          disabled={photoIndices.length === 0}
          onclick={() => (slideshowActive ? stopSlideshow() : startSlideshow())}
          title={slideshowActive ? t('Stop Slideshow (S)', '停止放映 (S)') : t('Start Soundtrack Slideshow (S)', '开始配乐放映 (S)')}
        >
          {#if fusion}<FusionIcon name={slideshowActive ? 'stop' : 'slideshow'} label={slideshowActive ? t('Stop show', '停止放映') : t('Slideshow', '放映')} />
          {:else}{slideshowActive ? t('■ STOP SHOW', '■ 停止') : t('▶ SLIDESHOW', '▶ 放映')}{/if}
        </button>

        <button
          class="v-btn"
          class:active={unboxActive}
          disabled={sourceUnavailable || !currentItem || currentItem.kind !== 'photo' || !currentItem.online}
          onclick={() => triggerUnbox(true)}
          title={t('Replay 3D CAD Case Unboxing Animation', '重播 3D 拆盒动画')}
        >
          {#if fusion}<FusionIcon name="unbox" label={t('Unbox', '拆盒')} />{:else}{t('UNBOX', '拆盒')}{/if}
        </button>

        <button
          class="v-btn icon-only"
          onclick={() => stepZoom(0.8)}
          disabled={!canZoom || zoom <= Math.min(0.25, pixelZoom)}
          title={t('Zoom Out (-)', '缩小 (-)')}
        >
          -
        </button>
        <button
          class="v-btn zoom-chip"
          onclick={() => toggleFitZoom()}
          disabled={!canZoom}
          title={t('Fit to window (0) · Actual pixels (1)', '适应窗口 (0) · 实际像素 (1)')}
        >
          {canZoom ? `${Math.max(1, Math.round(zoom / pixelZoom * 100))}%` : '—'}
        </button>
        <button
          class="v-btn icon-only"
          onclick={() => stepZoom(1.25)}
          disabled={!canZoom || zoom >= maxZoom}
          title={t('Zoom In (+)', '放大 (+)')}
        >
          +
        </button>

        <button
          class="v-btn"
          class:active={loupeEnabled}
          aria-pressed={loupeEnabled}
          disabled={!currentItem || currentItem.kind !== 'photo' || !currentItem.online}
          onclick={() => (loupeEnabled = !loupeEnabled)}
          title={t('Pixel Loupe (Z / L)', '像素放大镜 (Z / L)')}
        >
          {#if fusion}<FusionIcon name="loupe" label={t('Loupe', '放大镜')} />{:else}{t('LOUPE', '放大镜')}{/if}
        </button>
        <button
          class="v-btn"
          class:active={showFilmstrip}
          aria-pressed={showFilmstrip}
          onclick={() => (showFilmstrip = !showFilmstrip)}
          title={t('Filmstrip (B / Shift+F)', '缩略图栏 (B / Shift+F)')}
        >
          {#if fusion}<FusionIcon name="strip" label={t('Strip', '缩略图')} />{:else}{t('STRIP', '缩略图')}{/if}
        </button>
        <button
          class="v-btn"
          class:active={showInfo}
          aria-pressed={showInfo}
          onclick={() => (showInfo = !showInfo)}
          title={t('EXIF & Info Drawer (I)', '照片信息与 EXIF (I)')}
        >
          {#if fusion}<FusionIcon name="info" label={t('Info', '信息')} />{:else}{t('INFO', '信息')}{/if}
        </button>
      {:else}
        <div class="segmented" role="tablist" aria-label={t('Edit Tools', '编辑工具')}>
          {#each editTools as [tab, en, zh], i}
            <button
              type="button"
              role="tab"
              class:active={editTab === tab}
              aria-selected={editTab === tab}
              tabindex={editTab === tab ? 0 : -1}
              onkeydown={(event) => onToolKeyDown(event, i)}
              onclick={() => selectTool(tab)}
            >
              {t(en, zh)}
            </button>
          {/each}
        </div>
      {/if}
    </div>

    <div class="bar-right">
      {#if currentMode === 'browse'}
        <button
          class="v-btn"
          class:active={isNativeFullscreen}
          onclick={toggleNativeFullscreen}
          title={t('Toggle Native Fullscreen (F)', '切换全屏 (F)')}
        >
          {#if fusion}<FusionIcon name={isNativeFullscreen ? 'shrink' : 'expand'} label={isNativeFullscreen ? t('Exit full', '退出全屏') : t('Full', '全屏')} />
          {:else}{isNativeFullscreen ? t('EXIT FULL', '退出全屏') : t('FULL', '全屏')}{/if}
        </button>
        <button
          class="v-btn"
          onclick={() => {
            const nextTheme: ViewerTheme = activeTheme === 'dark' ? 'light' : 'dark'
            activeTheme = nextTheme
            onThemeChange?.(nextTheme)
          }}
          title={t('Toggle Dark / Light Chrome', '切换深色和浅色')}
        >
          {#if fusion}<FusionIcon name="theme" solid label={activeTheme === 'dark' ? t('Light theme', '浅色主题') : t('Dark theme', '深色主题')} />
          {:else}{activeTheme === 'dark' ? t('DARK', '深色') : t('LIGHT', '浅色')}{/if}
        </button>
        <button
          class="v-btn"
          class:active={hasSavedEdit && editAllowed}
          disabled={!editAllowed}
          onclick={() => enterEditMode('crop')}
          title={hasEditCapability
            ? t('Open Non-Destructive Edit Mode (E)', '无损编辑 (E)')
            : t('Editing unavailable in this mode', '当前模式不支持编辑')}
        >
          {hasSavedEdit ? t('EDIT · MODIFIED', '编辑 · 已调整') : t('EDIT IMAGE', '编辑')}
        </button>
        <button
          class="v-btn primary"
          disabled={!editAllowed}
          onclick={() => enterEditMode('export')}
          title={t('Export Graded Print or Swiss Archival Plate (Shift+E)', '导出编辑后的照片或带框样片 (Shift+E)')}
        >
          {t('EXPORT', '导出')}
        </button>
      {:else}
        <button
          type="button"
          class="v-btn"
          disabled={!canUndoEdit || savingRecipe}
          onclick={undoDraftEdit}
          title={locale === 'en' ? 'Undo edit (Ctrl+Z)' : '撤销调整 (Ctrl+Z)'}
        >
          ↶ {locale === 'en' ? 'UNDO' : '撤销'}
        </button>
        <button
          type="button"
          class="v-btn"
          disabled={!canRedoEdit || savingRecipe}
          onclick={redoDraftEdit}
          title={locale === 'en' ? 'Redo edit (Ctrl+Shift+Z)' : '重做调整 (Ctrl+Shift+Z)'}
        >
          ↷ {locale === 'en' ? 'REDO' : '重做'}
        </button>
        <button
          class="v-btn"
          class:active={comparingOriginal}
          aria-pressed={comparingOriginal}
          onpointerdown={() => {
            compareWasActive = comparingOriginal
            compareDownAt = performance.now()
            comparingOriginal = true
          }}
          onpointerup={() => {
            if (performance.now() - compareDownAt >= 220) comparingOriginal = false
          }}
          onpointerleave={() => {
            if (performance.now() - compareDownAt >= 220) comparingOriginal = false
          }}
          onpointercancel={() => (comparingOriginal = compareWasActive)}
          onclick={(event) => {
            if (event.detail === 0) comparingOriginal = !comparingOriginal
            else if (performance.now() - compareDownAt < 220) {
              comparingOriginal = !compareWasActive
            }
          }}
          title={locale === 'en' ? 'Hold to compare, or quick-click to toggle original' : '按住对比原图，短按切换原图对比'}
        >
          {locale === 'en'
            ? (comparingOriginal ? 'ORIGINAL' : 'COMPARE')
            : (comparingOriginal ? '原图对比中' : '对比原图')}
        </button>
        <button class="v-btn" disabled={!draftModified || savingRecipe} onclick={resetDraftRecipe}>
          {locale === 'en' ? 'RESET' : '重置'}
        </button>
        <button
          class="v-btn primary"
          disabled={!editAllowed || savingRecipe}
          onclick={saveDraftRecipe}
          title={saveError || (locale === 'en' ? 'Save non-destructive recipe' : '保存无损编辑配方')}
        >
          {savingRecipe
            ? (locale === 'en' ? 'SAVING…' : '保存中…')
            : saveError
              ? (locale === 'en' ? 'RETRY SAVE' : '重试保存')
              : savedFlash
                ? (locale === 'en' ? 'SAVED' : '已保存')
                : (locale === 'en' ? 'SAVE RECIPE' : '保存配方')}
        </button>
      {/if}
    </div>
  </header>
  {/if}

  <!-- Main Stage + Optional Right Drawer -->
  <div class="viewer-body">
    {#if currentMode === 'edit' && exitConfirmOpen}
      <div class="edit-exit-confirm" role="alertdialog" aria-modal="true" aria-label={locale === 'en' ? 'Unsaved edits' : '未保存的编辑'}>
        <span class="eec-msg">
          {saveError || (locale === 'en'
            ? 'You have unsaved recipe changes for this specimen.'
            : '当前标本有尚未保存的暗房调整，返回前如何处理？')}
        </span>
        <div class="eec-actions">
          <button
            type="button"
            class="v-btn primary"
            disabled={savingRecipe}
            onclick={async () => {
              await saveDraftRecipe()
              if (!saveError && !hasUnsavedDraftChanges) exitEditMode(true)
            }}
          >
            {locale === 'en' ? 'SAVE & EXIT' : '保存并返回'}
          </button>
          <button
            type="button"
            class="v-btn"
            disabled={savingRecipe}
            onclick={() => exitEditMode(true)}
          >
            {locale === 'en' ? 'DISCARD' : '放弃修改'}
          </button>
          <button
            type="button"
            class="v-btn"
            disabled={savingRecipe}
            use:focusKeepEditing
            onclick={() => (exitConfirmOpen = false)}
          >
            {locale === 'en' ? 'KEEP EDITING' : '继续编辑'}
          </button>
        </div>
      </div>
    {/if}

    <main
      inert={exitConfirmOpen}
      bind:this={stageEl}
      class="viewer-stage"
      class:is-pannable={currentMode === 'browse' && zoom > 1}
      class:is-panning={isPanning}
      onwheel={onStageWheel}
      onpointerdown={onStagePointerDown}
      onpointermove={onStagePointerMove}
      onpointerup={onStagePointerUp}
      onpointercancel={onStagePointerUp}
      onlostpointercapture={onStagePointerUp}
      onpointerleave={() => (pointerInside = false)}
      ondblclick={(event) => {
        if ((event.target as Element)?.closest('button, a, input, select')) return
        if (currentMode === 'browse' && currentItem?.kind === 'photo' && currentItem.online) {
          toggleFitZoom(event)
        }
      }}
    >
      {#if currentMode === 'browse' && filmItems.length > 1}
        <button
          class="stage-nav prev"
          disabled={stepFrom <= 0}
          onclick={() => selectIndex(stepFrom - 1)}
          aria-label={t('Previous item', '上一项')}
        >
          ‹
        </button>
        <button
          class="stage-nav next"
          disabled={stepFrom >= filmItems.length - 1}
          onclick={() => selectIndex(stepFrom + 1)}
          aria-label={t('Next item', '下一项')}
        >
          ›
        </button>
      {/if}

      {#if !currentItem}
        <div class="empty-viewer">
          <h3>{t('NO MEDIA SELECTED', '未选择媒体')}</h3>
          <p>{t('Select a specimen from the library or case archive to inspect.', '从媒体库或档案盒中选择一项查看。')}</p>
        </div>
      {:else if !currentItem.online}
        <div class="specimen-plain is-offline">
          <div class="specimen-card">
            <div class="thumb-box">
              {#if currentItem.thumbUrl}
                <img src={currentItem.thumbUrl} alt={currentItem.title} />
              {/if}
              <span class="card-tag offline">{t('OFFLINE · VOLUME DISCONNECTED', '离线 · 存储设备未连接')}</span>
            </div>
            <div class="card-meta">
              <div>
                <h3>{currentItem.title}</h3>
                <p>{currentItem.subtitle ?? t('Original storage volume is currently offline', '原文件所在的存储设备未连接')}</p>
              </div>
              <span class="item-counter">{formatBytes(currentItem.bytes)}</span>
            </div>
          </div>
        </div>
      {:else if currentItem.kind === 'video'}
        <div class="specimen-plain">
          <div class="specimen-card">
            <div class="thumb-box">
              {#if currentItem.thumbUrl && !failedThumbs[currentItem.thumbUrl]}
                <img
                  src={currentItem.thumbUrl}
                  alt={currentItem.title}
                  onerror={() => { if (currentItem.thumbUrl) failedThumbs = { ...failedThumbs, [currentItem.thumbUrl]: true } }}
                />
              {/if}
              <span class="card-tag">{t('VIDEO / MV', '视频')} {currentItem.durationText ? `· ${currentItem.durationText}` : ''}</span>
            </div>
            <div class="card-meta">
              <div>
                <h3>{currentItem.title}</h3>
                <p>{currentItem.subtitle ?? t('Click play to pause background music & launch MV playback', '点击播放将暂停背景音乐并打开视频')}</p>
              </div>
              <button
                class="v-btn primary"
                onclick={() => onOpenVideo?.(currentItem.itemId)}
              >
                {t('▶ PLAY VIDEO', '▶ 播放视频')}
              </button>
            </div>
          </div>
        </div>
      {:else if sourceUnavailable}
        <div class="empty-viewer" role="status">
          <h3>{t('Photo unavailable', '无法显示照片')}</h3>
          <p>{systemPreview
            ? t('Windows could not decode this file. Check that the codec for this format is installed.',
                'Windows 无法解码此文件，请检查是否已安装该格式所需的编解码器。')
            : t('Check that the file is accessible and in a supported format.', '请检查原文件是否可访问、图像格式是否受支持。')}</p>
          <button type="button" class="v-btn" onclick={() => { sourceUnavailable = false; retrySource++ }}>
            {t('RETRY', '重试')}
          </button>
        </div>
      {:else if currentMode === 'edit' && editTab === 'export' && currentItem.kind === 'photo' && currentItem.online}
        <div class="export-preview-stage">
          <canvas
            bind:this={exportPreviewCanvas}
            class="export-preview-canvas"
            aria-label={t('Live archival plate export preview', '导出预览')}
          ></canvas>
          {#if previewError}
            <div class="export-dims-pill" role="alert">{previewError}</div>
          {:else if exportDims.outW > 0}
            <div class="export-dims-pill">
              <span class="unbox-pip"></span>
              <span>
                {exportOptions.mode === 'plate' ? t('ARCHIVAL PLATE', '带框样片') : t('CLEAN PRINT', '纯照片')} · {exportDims.outW} × {exportDims.outH} PX · {exportOptions.format.toUpperCase()}
              </span>
            </div>
          {/if}
        </div>
      {:else}
        <div
          class={`stage-transform ${slideStageClass}`}
          style={`--slide-dur:${(slideshowConfig.intervalSec + 0.8).toFixed(1)}s;opacity:${unboxActive ? unboxStage2dOpacity : awaitingInitialUnbox ? 0 : 1};transform: translate3d(${panX}px, ${panY}px, 0) scale(${currentMode === 'browse' ? zoom : 1});`}
        >
          <SpecimenFrame
            caseStyle={activeShell}
            archiveNo={currentItem.archiveNo ?? currentItem.itemId}
            online={true}
          >
            <div
              bind:this={canvasWrapEl}
              class="photo-canvas-wrap"
              style={`width:${fittedStage.boxW}px;height:${fittedStage.boxH}px;--photo-x:${fittedStage.left}px;--photo-y:${fittedStage.top}px;`}
            >
              <img
                bind:this={imgEl}
                class="photo-stage-img"
                src={stageSrc}
                alt={currentItem.title}
                decoding="async"
                crossorigin={/^(blob:|data:)/i.test(stageSrc) ? undefined : 'anonymous'}
                style={`width:${fittedStage.imgW}px;height:${fittedStage.imgH}px;opacity:${useWebGlStage && lutReady ? 0 : 1};filter:${activeLutId ? 'none' : activeCssFilter};transform:translate(-50%, -50%) ${activeCssTransform === 'none' ? '' : activeCssTransform};`}
                onload={(e) => {
                  const target = e.currentTarget as HTMLImageElement
                  if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                    naturalSize = { w: target.naturalWidth, h: target.naturalHeight }
                    imgLoadSeq++
                  }
                  updateImgRect()
                  loupeVersion++
                }}
              />
              <canvas
                bind:this={lutCanvasEl}
                class="photo-stage-lut"
                class:is-ready={Boolean(useWebGlStage && lutReady)}
                style={`width:${fittedStage.imgW}px;height:${fittedStage.imgH}px;transform:translate(-50%, -50%) ${activeCssTransform === 'none' ? '' : activeCssTransform};`}
                aria-hidden="true"
              ></canvas>
              {#if activeGrain > 0 && !lutReady}
                <div
                  class="grain-overlay"
                  style={`opacity:${((activeGrain / 100) * 0.28).toFixed(3)}`}
                ></div>
              {/if}

              {#if currentMode === 'edit' && editTab === 'crop' && !comparingOriginal}
                <div class="crop-overlay">
                  <div
                    class="crop-box"
                    style={`left:${draftRecipe.crop.x * 100}%;top:${draftRecipe.crop.y * 100}%;width:${draftRecipe.crop.w * 100}%;height:${draftRecipe.crop.h * 100}%;`}
                  >
                    <button
                      type="button"
                      class="crop-grid"
                      aria-label={locale === 'en' ? 'Crop region. Move with arrow keys' : '裁剪区域，可用方向键移动'}
                      onkeydown={nudgeCrop}
                      onpointerdown={(e) => startCropDrag(e, 'move')}
                    ></button>
                    {#each cropHandles as [handle, label, zh]}
                      <button
                        type="button"
                        class={`crop-handle ${handle}`}
                        data-handle={handle}
                        aria-label={locale === 'en' ? `Resize crop ${label}` : `调整裁剪框${zh}边界`}
                        onkeydown={nudgeCrop}
                        onpointerdown={(e) => startCropDrag(e, handle)}
                      ></button>
                    {/each}
                  </div>
                </div>
              {:else if currentMode === 'edit' && !isCropFull(displayedRecipe.crop)}
                <div
                  class="cropped-preview-mask"
                ></div>
              {/if}
            </div>
          </SpecimenFrame>
        </div>
      {/if}

      {#if viewerHudText}
        <div class="viewer-hud-toast" role="status">{viewerHudText}</div>
      {/if}

      {#if unboxActive && currentItem && currentItem.kind === 'photo' && currentItem.online}
        {#key unboxRunId}
          <CaseUnboxOverlay
            {locale}
            skin={caseSkin}
            theme={activeTheme}
            photoUrl={currentItem.previewUrl ?? currentItem.thumbUrl ?? currentItem.url}
            photoAspect={naturalSize.w > 0 && naturalSize.h > 0 ? naturalSize.w / naturalSize.h : null}
            rotation={displayedRecipe.rotation}
            flipH={displayedRecipe.flipH}
            flipV={displayedRecipe.flipV}
            archiveNo={currentItem.archiveNo ?? currentItem.itemId}
            targetRect={unboxTargetRect}
            onStageOpacity={(op) => (unboxStage2dOpacity = op)}
            onComplete={finishUnbox}
          />
        {/key}
      {/if}

      {#if slideshowActive}
        <div class="exhibit-badge" class:is-dimmed={!dockAwake}>
          <span class="sq-acc"></span>
          <span>
            {t('EXHIBITION', '放映')} · {String(Math.max(1, slideshowPhotoPos + 1)).padStart(2, '0')} / {String(photoIndices.length).padStart(2, '0')}
          </span>
          {#if currentItem}
            <span class="exhibit-title">{currentItem.title}</span>
          {/if}
        </div>

        <div
          class="slideshow-dock"
          class:is-dimmed={!dockAwake}
          role="region"
          aria-label={t('Soundtrack slideshow controls', '配乐幻灯片控制')}
          onpointerenter={() => {
            dockHover = true
            wakeSlideshowDock()
          }}
          onpointerleave={() => {
            dockHover = false
            wakeSlideshowDock()
          }}
        >
          <div class="ss-progress">
            <div class="ss-progress-fill" style={`width:${slideshowProgressPct}%`}></div>
          </div>

          <div class="ss-row">
            <button type="button" class="v-btn icon-only" onclick={() => stepSlideshow(-1)} title={t('Previous Slide (←)', '上一张 (←)')}>‹</button>
            <button type="button" class="v-btn primary" onclick={toggleSlideshowPause} title={t('Play / Pause (Space)', '播放或暂停 (空格)')}>
              {slideshowPaused ? '▶' : '❚❚'}
            </button>
            <button type="button" class="v-btn icon-only" onclick={() => stepSlideshow(1)} title={t('Next Slide (→)', '下一张 (→)')}>›</button>

            <span class="ss-counter">
              {String(Math.max(1, slideshowPhotoPos + 1)).padStart(2, '0')}/{String(photoIndices.length).padStart(2, '0')}
            </span>

            <button type="button" class="v-btn" onclick={cycleInterval} title={t('Cycle Slide Duration', '切换每张照片的停留时间')}>
              {slideshowConfig.intervalSec}{t('s', ' 秒')}
            </button>
            <button type="button" class="v-btn" onclick={cycleTransition} title={t('Cycle Slide Transition', '切换过渡动画')}>
              {slideshowConfig.transition === 'kenburns' ? t('KEN BURNS', '缓慢推拉') : slideshowConfig.transition === 'crossfade' ? t('FADE', '淡入') : t('CUT', '切换')}
            </button>
            <button
              type="button"
              class="v-btn"
              class:active={slideshowConfig.shuffle}
              onclick={() => updateSlideshowConfig({ shuffle: !slideshowConfig.shuffle })}
              title={t('Toggle Shuffle', '切换随机播放')}
            >
              {t('SHUF', '随机')}
            </button>
            <button
              type="button"
              class="v-btn"
              class:active={slideshowConfig.loop}
              onclick={() => updateSlideshowConfig({ loop: !slideshowConfig.loop })}
              title={t('Toggle Loop', '切换循环播放')}
            >
              {t('LOOP', '循环')}
            </button>
            <button
              type="button"
              class="v-btn"
              class:active={!slideshowConfig.hideChrome}
              onclick={() => updateSlideshowConfig({ hideChrome: !slideshowConfig.hideChrome })}
              title={t('Toggle Viewer Chrome', '显示或隐藏工具栏')}
            >
              {t('CHROME', '工具栏')}
            </button>
            <button
              type="button"
              class="v-btn"
              class:active={slideshowConfig.fullscreen}
              onclick={() => updateSlideshowConfig({ fullscreen: !slideshowConfig.fullscreen })}
              title={t('Auto Enter OS Fullscreen on Slideshow', '放映时自动全屏')}
            >
              {t('AUTO FULL', '自动全屏')}
            </button>
            <button
              type="button"
              class="v-btn"
              class:active={isNativeFullscreen}
              onclick={toggleNativeFullscreen}
              title={t('Toggle Native Fullscreen (F)', '切换全屏 (F)')}
            >
              {isNativeFullscreen ? t('EXIT FULL', '退出全屏') : t('FULL', '全屏')}
            </button>
            <button type="button" class="v-btn" onclick={stopSlideshow} title={t('Exit Slideshow (Esc)', '退出放映 (Esc)')}>
              {t('EXIT', '退出')}
            </button>
          </div>

          {#if hasSoundtrack}
            <div class="ss-ost-row">
              <span class="ost-badge"><i class="sq-acc" class:pulse={soundtrackPlaying}></i>{t('OST', '配乐')}</span>
              <span class="ost-title" title={soundtrackTitle ?? t('CASE SOUNDTRACK', '档案盒配乐')}>
                {soundtrackTitle ?? t('CASE SOUNDTRACK', '档案盒配乐')}
              </span>
              {#if onSlideshowAudioPrev}
                <button type="button" class="v-btn icon-only" onclick={() => onSlideshowAudioPrev?.()} title={t('Previous Track', '上一首')}>|◀</button>
              {/if}
              <button
                type="button"
                class="v-btn icon-only"
                onclick={() => (soundtrackPlaying ? onSlideshowAudioPause?.() : onSlideshowAudioPlay?.())}
                title={soundtrackPlaying ? t('Pause Soundtrack', '暂停配乐') : t('Play Soundtrack', '播放配乐')}
              >
                {soundtrackPlaying ? '❚❚' : '▶'}
              </button>
              {#if onSlideshowAudioNext}
                <button type="button" class="v-btn icon-only" onclick={() => onSlideshowAudioNext?.()} title={t('Next Track', '下一首')}>▶|</button>
              {/if}
              <button
                type="button"
                class="v-btn"
                class:active={slideshowConfig.syncAudio}
                onclick={() => updateSlideshowConfig({ syncAudio: !slideshowConfig.syncAudio })}
                title={t('Sync Soundtrack Pause/Resume with Slideshow', '放映暂停和继续时同步控制配乐')}
              >
                {slideshowConfig.syncAudio ? t('SYNC ON', '同步开') : t('SYNC OFF', '同步关')}
              </button>
            </div>
          {/if}
        </div>
      {/if}
    </main>

    <!-- Right Inspector Panel -->
    {#if currentMode === 'browse' && showInfo && currentItem}
      <aside class="side-panel" aria-label={t('Specimen Information and EXIF', '档案信息与 EXIF')}>
        <div class="panel-head">
          <h2>{t('SPECIMEN INFO', '档案信息')}</h2>
          <button class="v-btn icon-only" onclick={() => (showInfo = false)} aria-label={t('Close Info', '关闭信息栏')}>×</button>
        </div>

        {#if systemPreview}<div class="export-status-bar">{systemPreviewNotice}</div>{/if}
        <dl class="meta-dl">
          <dt>{t('ARCHIVE', '档案号')}</dt>
          <dd>{currentItem.archiveNo ?? currentItem.itemId}</dd>
          <dt>{t('TYPE', '类型')}</dt>
          <dd>{currentItem.kind === 'photo' ? t('PHOTO', '照片') : t('VIDEO', '视频')} {currentItem.mime ? `· ${currentItem.mime}` : ''}</dd>
          <dt>{t('SIZE', '文件大小')}</dt>
          <dd>{formatBytes(currentItem.bytes)}</dd>
          <dt>{t('DIMENSIONS', '尺寸')}</dt>
          <dd>
            {imgEl?.naturalWidth || currentItem.width || '—'} × {imgEl?.naturalHeight || currentItem.height || '—'}
          </dd>
          <dt>{t('STATUS', '状态')}</dt>
          <dd>{currentItem.online ? t('ONLINE', '在线') : t('OFFLINE', '离线')}</dd>
          <dt>{t('PICKED', '精选')}</dt>
          <dd>
            <button
              type="button"
              class="chip-btn"
              class:active={isItemPicked(currentItem)}
              onclick={togglePickCurrent}
            >
              {isItemPicked(currentItem) ? t('★ PICKED', '★ 已精选') : t('☆ MARK PICK', '☆ 设为精选')}
            </button>
          </dd>
          <dt>{t('RECIPE', '配方')}</dt>
          <dd>{hasSavedEdit ? `${t('EDITED', '已调整')} · ${filterText(savedRecipes[currentItem.itemId].preset, locale).label}` : t('ORIGINAL', '原图')}</dd>
        </dl>

        {#if currentItem.kind === 'photo'}
          <div class="panel-head">
            <h2>{t('HISTOGRAM', '直方图')}</h2>
          </div>
          <ToneCurvePanel {locale} histogram={histogramData} interactive={false} />

          <div class="panel-head">
            <h2>{t('EXIF TELEMETRY', 'EXIF 拍摄信息')}</h2>
          </div>
          {#if exifLoading}
            <p class="edit-section-label">{t('READING HEADER…', '正在读取…')}</p>
          {:else if exifData}
            <dl class="meta-dl">
              <dt>{t('CAMERA', '相机')}</dt>
              <dd>{[exifData.make, exifData.model].filter(Boolean).join(' ') || '—'}</dd>
              <dt>{t('LENS', '镜头')}</dt>
              <dd>{exifData.lens ?? '—'}</dd>
              <dt>{t('FOCAL', '焦距')}</dt>
              <dd>{exifData.focalLength ?? '—'}</dd>
              <dt>{t('APERTURE', '光圈')}</dt>
              <dd>{exifData.aperture ?? '—'}</dd>
              <dt>{t('SHUTTER', '快门')}</dt>
              <dd>{exifData.shutter ?? '—'}</dd>
              <dt>ISO</dt>
              <dd>{exifData.iso ?? '—'}</dd>
              <dt>{t('CAPTURED', '拍摄时间')}</dt>
              <dd>{exifData.capturedAt ?? '—'}</dd>
            </dl>
          {:else}
            <p class="edit-section-label">{t('NO EMBEDDED EXIF HEADER FOUND', '未找到 EXIF 信息')}</p>
          {/if}
          {#if livePalette.length > 0}
            <div class="panel-head">
              <h2>{t('DOMINANT PALETTE', '主色板')}</h2>
              <span class="palette-copy-hint">{copiedHex ? `${t('COPIED', '已复制')} ${copiedHex}` : t('CLICK HEX', '点击复制色值')}</span>
            </div>
            <div class="palette-swatches">
              {#each livePalette as hex}
                <button
                  type="button"
                  class="palette-chip"
                  title={`${t('Copy', '复制')} ${hex}`}
                  onclick={() => copyPaletteSwatch(hex)}
                >
                  <span class="palette-color" style={`background:${hex}`}></span>
                  <span class="palette-hex">{hex.slice(1)}</span>
                </button>
              {/each}
            </div>
          {/if}
        {/if}
      </aside>
    {:else if currentMode === 'edit' && currentItem}
      <aside bind:this={editorPanel} class="side-panel" inert={exitConfirmOpen} aria-label={t('Non-destructive Image Editor', '无损照片编辑器')}>
        {#if editTab === 'crop'}
          <div class="panel-head">
            <h2>{t('CROP & ORIENTATION', '裁剪与方向')}</h2>
          </div>
          <div class="edit-section">
            <span class="edit-section-label">{t('ROTATE & FLIP', '旋转与翻转')}</span>
            <div class="tool-grid-2">
              <button class="v-btn" onclick={() => rotateDraft(-90)}>
                ↺ -90°
              </button>
              <button class="v-btn" onclick={() => rotateDraft(90)}>
                ↻ +90°
              </button>
              <button
                class="v-btn"
                class:active={turned ? draftRecipe.flipV : draftRecipe.flipH}
                onclick={() => (draftRecipe = flipRecipe(draftRecipe, 'horizontal'))}
              >
                {t('⇄ FLIP H', '⇄ 水平翻转')}
              </button>
              <button
                class="v-btn"
                class:active={turned ? draftRecipe.flipH : draftRecipe.flipV}
                onclick={() => (draftRecipe = flipRecipe(draftRecipe, 'vertical'))}
              >
                {t('⇅ FLIP V', '⇅ 垂直翻转')}
              </button>
            </div>
          </div>

          <div class="edit-section">
            <div class="curve-head">
              <span class="edit-section-label">{t('ASPECT RATIO', '宽高比')}</span>
              <div class="curve-ops">
                <button
                  type="button"
                  class="chip-btn"
                  class:active={aspectLocked && selectedAspectId !== 'free'}
                  disabled={selectedAspectId === 'free'}
                  onclick={() => (aspectLocked = !aspectLocked)}
                  title={t('Lock aspect ratio while dragging or sliding', '调整裁剪框时锁定比例')}
                >
                  {activeLockedAspect ? t('LOCKED', '已锁定') : t('UNLOCKED', '未锁定')}
                </button>
                <button
                  type="button"
                  class="chip-btn"
                  class:active={ratioFlipped}
                  disabled={selectedAspectId === 'free' || selectedAspectId === '1:1'}
                  onclick={flipAspectRatioSelection}
                  title={t('Swap portrait / landscape ratio', '横竖比例互换')}
                >
                  {t('⇄ FLIP', '⇄ 互换')}
                </button>
              </div>
            </div>
            <div class="aspect-chips">
              {#each CROP_ASPECT_PRESETS as ap}
                <button
                  type="button"
                  class="chip-btn"
                  class:active={selectedAspectId === ap.id}
                  onclick={() => selectAspectPreset(ap.id)}
                >
                  {ap.id === 'free' ? t('FREE', '自由') : ap.id === 'original' ? t('ORIGINAL', '原比例') : ap.label}
                </button>
              {/each}
            </div>
          </div>

          <div class="edit-section">
            <span class="edit-section-label">
              {t('CROP SIZE', '裁剪尺寸')} · {Math.round(draftRecipe.crop.w * (turned ? naturalSize.h : naturalSize.w))} × {Math.round(draftRecipe.crop.h * (turned ? naturalSize.w : naturalSize.h))} px
            </span>
            <div class="slider-row">
              <div class="slider-label">
                <span>{t('Width', '宽度')}</span>
                <span>{Math.round(draftRecipe.crop.w * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.1"
                max="1"
                step="0.01"
                value={draftRecipe.crop.w}
                aria-label={t('Crop width', '裁剪宽度')}
                style:--slider-end={`${(draftRecipe.crop.w - 0.1) / 0.9 * 100}%`}
                oninput={(e) => {
                  const w = Number((e.currentTarget as HTMLInputElement).value)
                  draftRecipe.crop = resizeCropSliderWithAspect(draftRecipe.crop, 'w', w, activeLockedAspect, imgAspect)
                }}
              />
            </div>
            <div class="slider-row">
              <div class="slider-label">
                <span>{t('Height', '高度')}</span>
                <span>{Math.round(draftRecipe.crop.h * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.1"
                max="1"
                step="0.01"
                value={draftRecipe.crop.h}
                aria-label={t('Crop height', '裁剪高度')}
                style:--slider-end={`${(draftRecipe.crop.h - 0.1) / 0.9 * 100}%`}
                oninput={(e) => {
                  const h = Number((e.currentTarget as HTMLInputElement).value)
                  draftRecipe.crop = resizeCropSliderWithAspect(draftRecipe.crop, 'h', h, activeLockedAspect, imgAspect)
                }}
              />
            </div>
            <button
              class="v-btn"
              disabled={isCropFull(draftRecipe.crop) && draftRecipe.rotation === 0 && !draftRecipe.flipH && !draftRecipe.flipV}
              onclick={() => {
                selectedAspectId = 'free'
                ratioFlipped = false
                draftRecipe.crop = { x: 0, y: 0, w: 1, h: 1 }
                draftRecipe.rotation = 0
                draftRecipe.flipH = false
                draftRecipe.flipV = false
              }}
            >
              {t('RESET CROP & ORIENTATION', '重置裁剪与方向')}
            </button>
          </div>
        {:else if editTab === 'adjust'}
          <div class="panel-head">
            <h2>{t('HISTOGRAM & TONE CURVE', '直方图与色调曲线')}</h2>
          </div>
          <ToneCurvePanel
            {locale}
            histogram={histogramData}
            curves={draftRecipe.curves ?? createDefaultCurves()}
            interactive={true}
            onChange={(next) => {
              draftRecipe = {
                ...draftRecipe,
                curves: areCurvesModified(next) ? cloneCurves(next) : undefined
              }
            }}
          />

          <div class="panel-head">
            <h2>{t('TONE & COLOR ADJUSTMENTS', '明暗与色彩')}</h2>
          </div>
          {#each adjustFields as field}
            <div class="slider-row">
              <div class="slider-label">
                <span>{field.label}</span>
                <span>{draftRecipe[field.key] > 0 ? `+${draftRecipe[field.key]}` : draftRecipe[field.key]}</span>
              </div>
              <input
                type="range"
                min="-100"
                max="100"
                step="1"
                value={draftRecipe[field.key]}
                aria-label={field.label}
                title={t('Double-click to reset', '双击重置此项')}
                style:--slider-start={`${50 + Math.min(0, draftRecipe[field.key]) / 2}%`}
                style:--slider-end={`${50 + Math.max(0, draftRecipe[field.key]) / 2}%`}
                ondblclick={() => (draftRecipe[field.key] = 0)}
                oninput={(e) => {
                  draftRecipe[field.key] = Number((e.currentTarget as HTMLInputElement).value)
                }}
              />
            </div>
          {/each}
          <div class="slider-row">
            <div class="slider-label">
              <span>{t('Film Grain', '胶片颗粒')}</span>
              <span>{draftRecipe.grain}</span>
            </div>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={draftRecipe.grain}
              aria-label={t('Film grain', '胶片颗粒')}
              title={t('Double-click to reset', '双击重置此项')}
              style:--slider-end={`${draftRecipe.grain}%`}
              ondblclick={() => (draftRecipe.grain = 0)}
              oninput={(e) => {
                draftRecipe.grain = Number((e.currentTarget as HTMLInputElement).value)
              }}
            />
          </div>
        {:else if editTab === 'filter'}
          <div class="panel-head">
            <h2>{t('DARKROOM PRESETS', '暗房滤镜')}</h2>
            <span class="palette-copy-hint">{filteredPresets.length} {t('PRESETS', '款滤镜')}</span>
          </div>
          <div class="aspect-chips">
            {#each [
              { id: 'all', label: t('ALL', '全部') },
              { id: 'endfield-sp', label: 'EF · SP ★' },
              { id: 'endfield-nm', label: 'EF · NM' },
              { id: 'aare', label: 'AARE' }
            ] as grp (grp.id)}
              <button
                type="button"
                class="chip-btn"
                class:active={filterGroup === grp.id}
                onclick={() => (filterGroup = grp.id as 'all' | PresetGroup)}
              >
                {grp.label}
              </button>
            {/each}
          </div>
          <div class="preset-list">
            {#each filteredPresets as preset (preset.id)}
              {@const text = filterText(preset.id, locale)}
              {@const lutThumb = presetThumbUrls[preset.id]}
              {@const previewFilter = lutThumb
                ? 'none'
                : recipeToCssFilter({ ...draftRecipe, preset: preset.id })}
              <button
                class="preset-card"
                class:active={draftRecipe.preset === preset.id}
                onclick={() => (draftRecipe.preset = preset.id)}
                title={`${text.label} · ${text.note}`}
              >
                <div class="preset-thumb">
                  <img
                    src={lutThumb || currentItem.thumbUrl || currentItem.previewUrl || currentItem.url}
                    alt=""
                    decoding="async"
                    style={`filter:${previewFilter}`}
                  />
                </div>
                <div class="preset-meta">
                  <div class="preset-head-row">
                    <b>{text.label}</b>
                    {#if preset.code}
                      <span class="preset-badge" class:is-sp={preset.rarity === 5}>
                        {preset.code}{preset.rarity === 5 ? ' ★' : ''}
                      </span>
                    {/if}
                  </div>
                  <small>{text.note}</small>
                </div>
              </button>
            {/each}
          </div>
        {:else}
          <div class="panel-head">
            <h2>{t('ARCHIVAL EXPORT STUDIO', '导出设置')}</h2>
          </div>
          {#if systemPreview}<div class="export-status-bar">{systemPreviewNotice}</div>{/if}

          <div class="edit-section">
            <span class="edit-section-label">{t('OUTPUT MODE', '导出方式')}</span>
            <div class="tool-grid-2">
              <button
                type="button"
                class="v-btn"
                class:active={exportOptions.mode === 'plate'}
                onclick={() => (exportOptions = { ...exportOptions, mode: 'plate' })}
              >
                {t('ARCHIVAL PLATE', '带框样片')}
              </button>
              <button
                type="button"
                class="v-btn"
                class:active={exportOptions.mode === 'clean'}
                onclick={() => (exportOptions = { ...exportOptions, mode: 'clean' })}
              >
                {t('CLEAN PRINT', '纯照片')}
              </button>
            </div>
          </div>

          {#if exportOptions.mode === 'plate'}
            <div class="edit-section">
              <span class="edit-section-label">{t('PLATE TEMPLATE', '画框模板')}</span>
              <div class="export-template-grid">
                {#each PLATE_TEMPLATES as tpl}
                  <button
                    type="button"
                    class="export-tpl-btn"
                    class:active={exportOptions.template === tpl.id}
                    onclick={() => (exportOptions = { ...exportOptions, template: tpl.id })}
                    title={t(tpl.note, templateText[tpl.id][1])}
                  >
                    <b>{tpl.code}</b>
                    <span>{t(tpl.label, templateText[tpl.id][0])}</span>
                  </button>
                {/each}
              </div>
            </div>

            <div class="edit-section">
              <span class="edit-section-label">{t('PAPER TONE & CUSTOM COLORS', '纸张与配色')}</span>
              <div class="tone-row">
                {#each Object.values(PLATE_TONES) as tone}
                  <button
                    type="button"
                    class="chip-btn tone-chip"
                    class:active={exportOptions.tone === tone.id && !exportOptions.customBg && !exportOptions.customAccent}
                    onclick={() => {
                      toneOverridden = true
                      exportOptions = {
                        ...exportOptions,
                        tone: tone.id as PlateTone,
                        customBg: undefined,
                        customInk: undefined,
                        customAccent: undefined
                      }
                    }}
                  >
                    <span class="tone-swatch" style={`background:${tone.bg};border-color:${tone.accent}`}></span>
                    {t(tone.label, paperText[tone.id])}
                  </button>
                {/each}
              </div>
              <div class="custom-color-row">
                <label class="color-swatch-pick" title={t('Custom plate background color', '自定义背景色')}>
                  <input
                    type="color"
                    value={exportOptions.customBg ?? PLATE_TONES[exportOptions.tone].bg}
                    oninput={(e) => {
                      exportOptions = { ...exportOptions, customBg: (e.currentTarget as HTMLInputElement).value }
                    }}
                  />
                  <span>{t('BG', '背景')}</span>
                </label>
                <label class="color-swatch-pick" title={t('Custom plate ink color', '自定义文字颜色')}>
                  <input
                    type="color"
                    value={exportOptions.customInk ?? PLATE_TONES[exportOptions.tone].ink}
                    oninput={(e) => {
                      exportOptions = { ...exportOptions, customInk: (e.currentTarget as HTMLInputElement).value }
                    }}
                  />
                  <span>{t('INK', '文字')}</span>
                </label>
                <label class="color-swatch-pick" title={t('Custom accent mark color', '自定义强调色')}>
                  <input
                    type="color"
                    value={exportOptions.customAccent ?? PLATE_TONES[exportOptions.tone].accent}
                    oninput={(e) => {
                      exportOptions = { ...exportOptions, customAccent: (e.currentTarget as HTMLInputElement).value }
                    }}
                  />
                  <span>{t('ACC', '强调')}</span>
                </label>
                {#if exportOptions.customBg || exportOptions.customInk || exportOptions.customAccent}
                  <button
                    type="button"
                    class="chip-btn"
                    onclick={() => {
                      exportOptions = {
                        ...exportOptions,
                        customBg: undefined,
                        customInk: undefined,
                        customAccent: undefined
                      }
                    }}
                  >
                    {t('CLEAR', '清除')}
                  </button>
                {/if}
              </div>
            </div>

            <div class="edit-section">
              <span class="edit-section-label">{t('CUSTOM FRAME PRESETS', '自定义画框')} ({customPresets.length})</span>
              <div class="preset-save-row">
                <input
                  type="text"
                  class="export-input"
                  maxlength="28"
                  aria-label={t('Frame preset name', '画框预设名称')}
                  placeholder={t('Preset name…', '预设名称…')}
                  value={presetNameDraft}
                  oninput={(e) => (presetNameDraft = (e.currentTarget as HTMLInputElement).value)}
                />
                <button type="button" class="v-btn" onclick={handleSaveCustomPreset}>{t('SAVE', '保存')}</button>
              </div>
              {#if customPresets.length > 0}
                <div class="aspect-chips">
                  {#each customPresets as cp (cp.id)}
                    <div class="custom-preset-pill">
                      <button
                        type="button"
                        class="chip-btn"
                        onclick={() => handleApplyCustomPreset(cp)}
                        title={`${t('Apply frame preset', '应用画框预设')} "${cp.name}"`}
                      >
                        {cp.name}
                      </button>
                      <button
                        type="button"
                        class="chip-btn icon-del"
                        aria-label={`${t('Delete preset', '删除预设')} ${cp.name}`}
                        onclick={() => handleDeleteCustomPreset(cp.id)}
                      >
                        ×
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>

            <div class="slider-row">
              <div class="slider-label">
                <span>{t('Margin Scale', '画框边距')}</span>
                <span>{Math.round(exportOptions.borderScale * 100)}%</span>
              </div>
              <input
                type="range"
                min="0.6"
                max="1.5"
                step="0.05"
                value={exportOptions.borderScale}
                aria-label={t('Margin scale', '画框边距')}
                style:--slider-end={`${(exportOptions.borderScale - 0.6) / 0.9 * 100}%`}
                ondblclick={() => (exportOptions = { ...exportOptions, borderScale: 1 })}
                oninput={(e) => {
                  exportOptions = {
                    ...exportOptions,
                    borderScale: Number((e.currentTarget as HTMLInputElement).value)
                  }
                }}
              />
            </div>

            <div class="edit-section">
              <span class="edit-section-label">{t('METADATA OVERLAYS', '画框信息')}</span>
              <div class="aspect-chips">
                <button
                  type="button"
                  class="chip-btn"
                  class:active={exportOptions.showExif}
                  onclick={() => (exportOptions = { ...exportOptions, showExif: !exportOptions.showExif })}
                >
                  EXIF
                </button>
                <button
                  type="button"
                  class="chip-btn"
                  class:active={exportOptions.showPalette}
                  onclick={() => (exportOptions = { ...exportOptions, showPalette: !exportOptions.showPalette })}
                >
                  {t('PALETTE', '色板')}
                </button>
                <button
                  type="button"
                  class="chip-btn"
                  class:active={exportOptions.showBrand}
                  onclick={() => (exportOptions = { ...exportOptions, showBrand: !exportOptions.showBrand })}
                >
                  {t('AARE MARK', 'AarE 标志')}
                </button>
                <button
                  type="button"
                  class="chip-btn"
                  class:active={exportOptions.showRecipeBadge}
                  onclick={() => (exportOptions = { ...exportOptions, showRecipeBadge: !exportOptions.showRecipeBadge })}
                >
                  {t('RECIPE', '配方')}
                </button>
              </div>
            </div>

            <div class="edit-section">
              <label class="export-field">
                <span class="edit-section-label">{t('PLATE CAPTION', '标题')}</span>
                <input
                  type="text"
                  class="export-input"
                  maxlength="64"
                  value={exportOptions.customTitle}
                  aria-label={t('Plate caption', '标题')}
                  oninput={(e) => {
                    exportOptions = {
                      ...exportOptions,
                      customTitle: (e.currentTarget as HTMLInputElement).value
                    }
                  }}
                />
              </label>
              <label class="export-field">
                <span class="edit-section-label">{t('SPECIMEN NOTE', '档案说明')}</span>
                <input
                  type="text"
                  class="export-input"
                  maxlength="72"
                  placeholder={t('Optional archival annotation…', '可选的档案说明…')}
                  value={exportOptions.customNote}
                  aria-label={t('Specimen note', '档案说明')}
                  oninput={(e) => {
                    exportOptions = {
                      ...exportOptions,
                      customNote: (e.currentTarget as HTMLInputElement).value
                    }
                  }}
                />
              </label>
            </div>
          {/if}

          <div class="edit-section">
            <span class="edit-section-label">{t('FORMAT & RESOLUTION', '格式与分辨率')}</span>
            <div class="aspect-chips">
              {#each ['png', 'jpeg', 'webp'] as fmt}
                <button
                  type="button"
                  class="chip-btn"
                  class:active={exportOptions.format === fmt}
                  onclick={() => (exportOptions = { ...exportOptions, format: fmt as ExportFormat })}
                >
                  {fmt.toUpperCase()}
                </button>
              {/each}
            </div>
            <div class="aspect-chips">
              {#each [{ id: 'original', label: t('NATIVE', '原尺寸') }, { id: '4k', label: '4K (3840)' }, { id: '2k', label: '2K (2048)' }] as res}
                <button
                  type="button"
                  class="chip-btn"
                  class:active={exportOptions.resolution === res.id}
                  onclick={() =>
                    (exportOptions = { ...exportOptions, resolution: res.id as ExportResolution })}
                >
                  {res.label}
                </button>
              {/each}
            </div>
            {#if exportOptions.format !== 'png'}
              <div class="slider-row">
                <div class="slider-label">
                  <span>{t('Encoding Quality', '编码质量')}</span>
                  <span>{Math.round(exportOptions.quality * 100)}%</span>
                </div>
                <input
                  type="range"
                  min="0.7"
                  max="1"
                  step="0.02"
                  value={exportOptions.quality}
                  aria-label={t('Encoding quality', '编码质量')}
                  style:--slider-end={`${(exportOptions.quality - 0.7) / 0.3 * 100}%`}
                  oninput={(e) => {
                    exportOptions = {
                      ...exportOptions,
                      quality: Number((e.currentTarget as HTMLInputElement).value)
                    }
                  }}
                />
              </div>
            {/if}
          </div>

          <div class="batch-export-box">
            <span class="edit-section-label">{t('BATCH EXPORT', '批量导出')}</span>
            {#if batchHasSystemPreview}
              <div class="export-status-bar">
                {t('RAW, HEIC and TIFF exports use Windows previews up to 4096 px. Unsupported files are skipped.',
                  'RAW、HEIC 和 TIFF 按系统预览导出，长边最多 4096 像素。系统无法解码的文件会跳过。')}
              </div>
            {/if}
            <div class="aspect-chips">
              <button
                type="button"
                class="chip-btn"
                class:active={batchScope === 'all'}
                disabled={batchRunning}
                onclick={() => (batchScope = 'all')}
              >
                {t('ALL', '全部')} ({onlinePhotoCount})
              </button>
              <button
                type="button"
                class="chip-btn"
                class:active={batchScope === 'picked'}
                disabled={batchRunning}
                onclick={() => (batchScope = 'picked')}
              >
                {t('★ PICKED', '★ 精选')} ({pickedPhotoCount})
              </button>
            </div>
            <div class="aspect-chips">
              <button
                type="button"
                class="chip-btn"
                class:active={batchGradeMode === 'uniform'}
                disabled={batchRunning}
                onclick={() => (batchGradeMode = 'uniform')}
              >
                {t('UNIFORM GRADE', '统一调色')}
              </button>
              <button
                type="button"
                class="chip-btn"
                class:active={batchGradeMode === 'per-item'}
                disabled={batchRunning}
                onclick={() => (batchGradeMode = 'per-item')}
              >
                {t('PER-ITEM SAVED', '逐张配方')}
              </button>
              {#if batchGradeMode === 'uniform'}
                <button
                  type="button"
                  class="chip-btn"
                  class:active={batchIncludeCrop}
                  disabled={batchRunning}
                  onclick={() => (batchIncludeCrop = !batchIncludeCrop)}
                >
                  {t('+CROP', '包含裁剪与方向')}
                </button>
              {/if}
            </div>
            {#if batchRunning}
              <div class="batch-progress-wrap">
                <div class="batch-progress-bar">
                  <div
                    class="batch-progress-fill"
                    style={`width:${batchProgress.total > 0 ? Math.round((batchProgress.done / batchProgress.total) * 100) : 0}%`}
                  ></div>
                </div>
                <div class="batch-progress-row">
                  <span>{String(batchProgress.done).padStart(2, '0')} / {String(batchProgress.total).padStart(2, '0')} · {batchProgress.currentName}</span>
                  <button type="button" class="chip-btn" disabled={batchCancelRequested} onclick={() => (batchCancelRequested = true)}>
                    {batchCancelRequested ? t('STOPPING…', '停止中…') : t('CANCEL', '取消')}
                  </button>
                </div>
              </div>
            {:else}
              <button
                type="button"
                class="v-btn"
                disabled={exporting || comparingOriginal || (batchScope === 'picked' ? pickedPhotoCount === 0 : onlinePhotoCount === 0)}
                onclick={runBatchExport}
              >
                {t('BATCH EXPORT', '批量导出')} ({batchScope === 'picked' ? pickedPhotoCount : onlinePhotoCount})
              </button>
            {/if}
          </div>

          <div class="edit-section export-actions">
            <button
              type="button"
              class="v-btn primary"
              disabled={exporting || batchRunning || comparingOriginal || sourceUnavailable}
              onclick={() => runExportImage(false)}
            >
              {exporting ? t('RENDERING…', '正在生成…') : t('EXPORT FILE', '导出文件')}
            </button>
            <button
              type="button"
              class="v-btn"
              disabled={exporting || batchRunning || comparingOriginal || sourceUnavailable}
              onclick={() => runExportImage(true)}
            >
              {t('COPY PNG', '复制 PNG')}
            </button>
            {#if comparingOriginal}
              <div class="export-status-bar" role="status">{t('Leave comparison to export edits', '退出原图对比后即可导出调整效果')}</div>
            {:else if exportError}
              <div class="export-status-bar is-error" role="alert">{exportError}</div>
            {:else if exportStatus}
              <div class="export-status-bar" role="status">{exportStatus}</div>
            {/if}
          </div>
        {/if}
      </aside>
    {/if}
  </div>

  <!-- Bottom Virtualized Filmstrip (Browse Mode) -->
  {#if currentMode === 'browse' && showFilmstrip && !slideshowChromeHidden && items.length > 0}
    <nav
      class="filmstrip-bar"
      bind:this={stripEl}
      aria-label={t('Media Filmstrip', '媒体缩略图栏')}
      onwheel={onFilmstripWheel}
      onscroll={(e) => {
        stripScrollLeft = (e.currentTarget as HTMLElement).scrollLeft
      }}
    >
      <div class="filmstrip-track" style={`width:${filmWindow.totalWidth}px`}>
        {#each visibleFilmItems as { item, idx } (item.itemId)}
          {@const itemEdited = isRecipeModified(savedRecipes[item.itemId] ?? createDefaultRecipe())}
          {@const thumb = item.thumbUrl ?? (item.kind === 'photo' && item.online && item.url && !item.url.endsWith('?view=photo') ? item.url : '')}
          <button
            data-film-idx={idx}
            class="film-thumb"
            class:active={idx === filmIndex}
            class:is-offline={!item.online}
            style={`left:${idx * FILM_STRIDE}px`}
            title={item.title}
            aria-label={item.title}
            aria-current={idx === filmIndex ? 'true' : undefined}
            aria-busy={idx === pendingPhotoIndex}
            onclick={() => selectIndex(idx)}
          >
            {#if thumb && !failedThumbs[thumb]}
              <img
                src={thumb}
                alt=""
                loading="lazy"
                decoding="async"
                onerror={() => { failedThumbs = { ...failedThumbs, [thumb]: true } }}
              />
            {:else}
              <div class="film-fallback">{item.kind === 'video' ? 'MV' : item.online ? '—' : t('OFF', '离线')}</div>
            {/if}
            {#if item.kind === 'video'}
              <span class="film-badge">MV</span>
            {:else if !item.online}
              <span class="film-badge">{t('OFF', '离线')}</span>
            {/if}
            {#if itemEdited}
              <span class="film-edited-dot" title={t('Non-destructive edits saved', '已保存无损编辑配方')}></span>
            {/if}
            {#if pickedMap[item.itemId] ?? item.picked}
              <span class="film-picked-pip" title={t('Picked / Featured', '精选')}>★</span>
            {/if}
          </button>
        {/each}
      </div>
    </nav>
  {:else}
    <div></div>
  {/if}

  <LoupeOverlay
    {locale}
    image={currentMode === 'browse' && currentItem?.kind === 'photo' && currentItem.online ? imgEl : null}
    recipe={displayedRecipe}
    lut={activeLutId ? loadedLuts[activeLutId]?.lutData ?? null : null}
    pointerX={pointerX}
    pointerY={pointerY}
    imgRect={imgRect}
    active={active && loupeEnabled && pointerInside && currentMode === 'browse' && !unboxActive && !slideshowActive}
    version={loupeVersion}
  />
</div>
