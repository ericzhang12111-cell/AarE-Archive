<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { zhSkins, zhStudio, zhQuality } from '../style/styleLabels.ts'
  import { interfaceStyle } from '../style/interfacePreference.ts'
  import { trackLabel } from '../style/trackLabel.ts'
  import type { CaseDetail, CaseSummary } from '../../shared/ipc.ts'
  import { loadStyleConfig, saveStyleConfig } from '../style/store.ts'
  import {
    applyStudioPreset,
    CASE_SKINS,
    RENDER_QUALITY_PRESETS,
    STUDIO_PRESETS,
    TOOLBAR_STUDIO_PRESETS,
    type RenderQualityId,
    type StudioPresetId,
    type VisualStyleConfig
  } from '../style/types.ts'
  import {
    defaultSortDir,
    filterAndSortCases,
    summarizeArchive,
    toArchiveNode,
    type ArchiveFilter,
    type ArchiveLayout,
    type ArchiveSort,
    type ArchiveSortDir
  } from './caseAdapter.ts'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import { loadSessionState, patchSessionState } from '../settings/sessionState.ts'
  import {
    GRID_COLUMNS_OPTIONS,
    GRID_PAGE_SIZE_OPTIONS,
    DB_ROW_HEIGHT, GRID_GAP, gridMetrics, visibleRange,
    buildPaginationWindow,
    loadGridViewPrefs,
    paginateItems,
    saveGridViewPrefs,
    type GridColumns,
    type GridPageSize,
    type GridViewPrefs
  } from './gridPagination.ts'
  import {
    ArchiveStage3D,
    type CalloutScreenPoint,
    type DetailPartCallout,
    type InspectAvoidRect,
    type Stage3DPerfTelemetry
  } from './stage3d/ArchiveStage3D.ts'
  import { SLOTS_PER_SHELF } from './stage3d/packCases.ts'
  import type { CameraPreset } from './stage3d/dynamics.ts'
  import {
    SECTIONAL_PARTS,
    getSectionalPartSpec,
    isHighDetailSkin
  } from '../case-engineering/detailPolicy.ts'
  import PartSpecCard from '../case-engineering/PartSpecCard.svelte'
  import './archive.css'

  type ArchiveStageHandle = ArchiveStage3D

  interface Props {
    cases: CaseSummary[]
    active?: boolean
    selectedCaseId?: string | null
    selectedDetail?: CaseDetail | null
    loadingDetail?: boolean
    activeAudioItemId?: string | null
    audioPlaying?: boolean
    theme?: 'light' | 'dark'
    locale?: AppLocale
    showFooterThemeSwitch?: boolean
    browseMode?: 'items' | 'groups'
    onBrowseModeChange?: (mode: 'items' | 'groups') => void
    layout?: ArchiveLayout
    onLayoutChange?: (next: ArchiveLayout) => void
    inspecting?: boolean
    onInspectChange?: (next: boolean) => void
    inspectAvoidRect?: InspectAvoidRect
    onStatInTerminal?: (archiveNo: string) => void
    styleConfig?: VisualStyleConfig
    onStyleChange?: (next: VisualStyleConfig) => void
    onSelectCase?: (caseId: string | null) => void
    onPlayCaseAudio?: (caseId: string, startIndex?: number, contextCaseIds?: string[]) => void
    onEnqueueCaseAudio?: (caseId: string, startIndex?: number) => void
    onTogglePickItem?: (itemId: string, nextPicked: boolean) => void | Promise<void>
    onRevealItem?: (itemId: string) => void | Promise<void>
    onBatchPick?: (itemIds: string[], picked: boolean) => void | Promise<void>
    onBatchCompose?: (caseIds: string[]) => void | Promise<void>
    onBatchEnqueue?: (caseIds: string[]) => void | Promise<void>
    onOpenVisualItem?: (caseId: string, index: number, itemId: string, order: readonly CaseSummary[]) => void
    onOpenVideoItem?: (caseId: string, itemId: string) => void
    onStartSlideshow?: (caseId: string) => void
    onRequestCreateCase?: () => void
    onAddFolder?: () => void
    onOpenSignal?: () => void
    onOpenStyle?: () => void
  }

  let {
    cases,
    active = true,
    selectedCaseId = null,
    selectedDetail: incomingDetail = null,
    loadingDetail = false,
    activeAudioItemId = null,
    audioPlaying = false,
    theme = 'light',
    locale = 'zh',
    showFooterThemeSwitch = false,
    browseMode = 'items',
    onBrowseModeChange,
    layout: controlledLayout,
    onLayoutChange,
    inspecting: controlledInspecting,
    onInspectChange,
    inspectAvoidRect,
    onStatInTerminal,
    styleConfig,
    onStyleChange,
    onSelectCase,
    onPlayCaseAudio,
    onEnqueueCaseAudio,
    onTogglePickItem,
    onRevealItem,
    onBatchPick,
    onBatchCompose,
    onBatchEnqueue,
    onOpenVisualItem,
    onOpenVideoItem,
    onStartSlideshow,
    onRequestCreateCase,
    onAddFolder,
    onOpenSignal: _onOpenSignal,
    onOpenStyle: _onOpenStyle
  }: Props = $props()

  const savedSession = loadSessionState()
  let filter = $state<ArchiveFilter>(savedSession.archiveFilter)
  let sort = $state<ArchiveSort>(savedSession.archiveSort)
  let sortDir = $state<ArchiveSortDir>(savedSession.archiveSortDir)
  $effect(() => {
    patchSessionState({ archiveFilter: filter, archiveSort: sort, archiveSortDir: sortDir })
  })
  let presetMenuOpen = $state(false)
  let multiSelectMode = $state(false)
  let selectedBatchIds = $state<Record<string, boolean>>({})
  const modeMemory: Record<
    'items' | 'groups',
    { filter: ArchiveFilter; query: string; sort: ArchiveSort; sortDir: ArchiveSortDir; selectedId: string | null }
  > = {
    items: { filter: 'all', query: '', sort: 'archiveNo', sortDir: 'asc', selectedId: null },
    groups: { filter: 'all', query: '', sort: 'archiveNo', sortDir: 'asc', selectedId: null }
  }
  const isEn = $derived(locale === 'en')
  const tr = (zh: string, en: string) => isEn ? en : zh
  const fusion = $derived($interfaceStyle === 'fusion')

  let internalLayout = $state<ArchiveLayout>('room')
  const layout = $derived<ArchiveLayout>(controlledLayout ?? internalLayout)
  let archivePane = $state<HTMLDivElement | null>(null)

  function returnPointerFocus(event?: MouseEvent): void {
    // Pointer commands lead into the workspace. Keyboard / assistive
    // activation keeps focus on the button so Tab and Space stay native.
    if (!event?.detail) return
    archivePane?.focus({ preventScroll: true })
  }

  function setLayout(next: ArchiveLayout, event?: MouseEvent): void {
    internalLayout = next
    onLayoutChange?.(next)
    returnPointerFocus(event)
  }
  let query = $state('')
  let filterInput = $state<HTMLInputElement | null>(null)
  let toolbarHeight = $state(80)
  let roomWidth = $state(800)
  let localBrowseMode = $state<'items' | 'groups'>('items')

  const VISUAL_BATCH = 36
  const GRID_BATCH = 60
  let visualLimit = $state(VISUAL_BATCH)
  let gridLimit = $state(GRID_BATCH)
  let gridPrefs = $state<GridViewPrefs>(loadGridViewPrefs())
  let gridPage = $state(1)
  let gridScrollEl = $state<HTMLDivElement | null>(null)
  let dbTop = $state(0)
  let dbHeight = $state(640)
  let gridTop = $state(0)
  let gridHeight = $state(640)
  let gridWidth = $state(760)
  let distScrubActive = false
  let distScrubLastX = 0
  let distScrubLastY = 0
  let failedThumbs = $state<Record<string, boolean>>({})
  let dossierScrollEl = $state<HTMLDivElement | null>(null)
  let dbScrollEl = $state<HTMLDivElement | null>(null)
  let visualSentinelEl = $state<HTMLDivElement | null>(null)
  let gridSentinelEl = $state<HTMLDivElement | null>(null)
  let internalStyle = $state<VisualStyleConfig>(loadStyleConfig())
  let cameraPreset = $state<CameraPreset>('room')
  let internalInspecting = $state(false)
  const inspecting = $derived<boolean>(controlledInspecting ?? internalInspecting)
  function setInspecting(next: boolean): void {
    internalInspecting = next
    onInspectChange?.(next)
  }
  let inspectExplode = $state(0)
  let isolatedPart = $state<number | null>(null)
  let detailPartCallout = $state<DetailPartCallout | null>(null)
  function stepIsolatedPart(delta: number): void {
    const base = isolatedPart ?? 0
    const next = (base + delta + SECTIONAL_PARTS.length) % SECTIONAL_PARTS.length
    isolatedPart = next
    if (inspectExplode < 0.85) {
      inspectExplode = 1
      stage?.setDetailExplode(1)
    }
    stage?.setIsolatedDetailPart(next)
  }
  function selectIsolatedPart(index: number | null): void {
    const next = isolatedPart === index ? null : index
    isolatedPart = next
    if (next !== null && inspectExplode < 0.85) {
      inspectExplode = 1
      stage?.setDetailExplode(1)
    }
    stage?.setIsolatedDetailPart(next)
  }
  function setInspectExplode(val: number): void {
    inspectExplode = val
    if (val <= 0.005) {
      isolatedPart = null
      stage?.setIsolatedDetailPart(null)
    }
    stage?.setDetailExplode(val)
  }
  function toggleInspectExplode(event?: MouseEvent): void {
    returnPointerFocus(event)
    if (isolatedPart !== null) {
      isolatedPart = null
      stage?.setIsolatedDetailPart(null)
      return
    }
    setInspectExplode(inspectExplode > 0.02 ? 0 : 1)
  }

  let lastInspectedId: string | undefined
  $effect(() => {
    const nextId = activeSummary?.caseId
    const changed = nextId !== lastInspectedId
    lastInspectedId = nextId
    const highDetail = isHighDetailSkin(effectiveStyle.caseSkin)
    if (!inspecting || !highDetail || changed) {
      inspectExplode = 0
      isolatedPart = null
      stage?.setDetailExplode(0)
      stage?.setIsolatedDetailPart(null)
    }
  })

  let stageHostEl = $state<HTMLElement | null>(null)
  let stage: ArchiveStageHandle | null = null
  let appliedStageCases: CaseSummary[] | null = null
  let appliedSelectedId: string | null = null
  let stageTelemetry = $state<Stage3DPerfTelemetry | null>(null)
  let webglFallback = $state<string | null>(null)
  let stageInfo = $state({
    realCount: 0,
    shelfCount: 1,
    shelfNames: [] as string[],
    selectedShelf: 0,
    selectedSlot: 0,
    currentShelfRealCount: 0
  })
  let calloutSelected = $state<CalloutScreenPoint>({
    visible: false,
    x: 0,
    y: 0,
    archiveNo: '',
    title: ''
  })
  let calloutHovered = $state<CalloutScreenPoint>({
    visible: false,
    x: 0,
    y: 0,
    archiveNo: '',
    title: ''
  })

  $effect(() => {
    localBrowseMode = browseMode
  })

  $effect(() => {
    void activeSummary?.caseId
    visualLimit = VISUAL_BATCH
    if (dossierScrollEl) dossierScrollEl.scrollTop = 0
  })

  $effect(() => {
    void filter
    void query
    void sort
    void localBrowseMode
    void gridPrefs.pageSize
    gridLimit = GRID_BATCH
    gridPage = 1
  })

  let revealVersion = 0
  async function revealSelection(index: number, mode: ArchiveLayout): Promise<void> {
    const version = ++revealVersion
    if (index < 0 || mode === 'room') return
    if (mode === 'grid' && gridPrefs.pageSize !== 'all') {
      gridPage = Math.floor(index / gridPrefs.pageSize) + 1
    }
    await tick()
    if (version !== revealVersion) return
    const host = mode === 'grid' ? gridScrollEl : dbScrollEl
    if (!host) return
    if (mode === 'db' || virtualGrid) {
      const pitch = mode === 'db' ? DB_ROW_HEIGHT : gridMetric.pitch
      const row = mode === 'db' ? index : Math.floor(index / gridMetric.columns)
      const y = row * pitch
      const reserve = multiSelectMode ? 88 : 12
      if (y < host.scrollTop || y + pitch + reserve + (mode === 'db' ? 36 : 0) > host.scrollTop + host.clientHeight) {
        host.scrollTop = Math.max(0, y - Math.max(0, (host.clientHeight - pitch - reserve - 36) / 2))
        if (mode === 'db') dbTop = host.scrollTop
        else gridTop = host.scrollTop
      }
    } else {
      host.querySelector<HTMLElement>('.grid-card.selected')?.scrollIntoView({ block: 'nearest' })
    }
  }

  // Reveal external selections as well as keyboard moves, without forcing the
  // current page back when the user is simply browsing another page.
  $effect(() => {
    const mode = layout
    const selected = selectedCaseId
    const rows = visibleCases
    void gridPrefs.pageSize
    void gridPrefs.columns
    if (!active || multiSelectMode || mode === 'room') return
    const idx = rows.findIndex((node) => node.caseId === selected)
    untrack(() => { void revealSelection(idx, mode) })
  })

  $effect(() => {
    const sentinel = visualSentinelEl
    const total = selectedDetail?.visualItems.length ?? 0
    if (!sentinel || visualLimit >= total || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          visualLimit = Math.min(total, visualLimit + VISUAL_BATCH)
        }
      },
      { root: dossierScrollEl, rootMargin: '240px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
  })

  $effect(() => {
    const sentinel = gridSentinelEl
    const total = visibleCases.length
    if (!sentinel || gridLimit >= total || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          gridLimit = Math.min(total, gridLimit + GRID_BATCH)
        }
      },
      { rootMargin: '320px' }
    )
    io.observe(sentinel)
    return () => io.disconnect()
  })

  const effectiveStyle = $derived<VisualStyleConfig>(
    styleConfig ?? {
      ...internalStyle,
      theme
    }
  )
  const isolatedPartSpec = $derived(
    isolatedPart !== null ? getSectionalPartSpec(isolatedPart, effectiveStyle.caseSkin) : null
  )

  const activeCameraPreset = $derived.by<CameraPreset | null>(() => {
    const c = effectiveStyle.camera
    if (
      Math.abs(c.yaw - -0.96) < 0.02 &&
      Math.abs(c.pitch - 0.145) < 0.02 &&
      Math.abs(c.distance - 43.0) < 0.8 &&
      Math.abs(c.fov - 12.2) < 0.5
    ) {
      return 'room'
    }
    if (
      Math.abs(c.yaw - -0.72) < 0.02 &&
      Math.abs(c.pitch - 0.56) < 0.02 &&
      Math.abs(c.distance - 46.0) < 0.8 &&
      Math.abs(c.fov - 22.0) < 0.5
    ) {
      return 'overview'
    }
    if (
      Math.abs(c.yaw - -0.52) < 0.02 &&
      Math.abs(c.pitch - 0.16) < 0.02 &&
      Math.abs(c.distance - 22.0) < 0.8 &&
      Math.abs(c.fov - 14.0) < 0.5
    ) {
      return 'close'
    }
    return null
  })

  const presetLabel = $derived(
    effectiveStyle.studioPreset === 'custom'
      ? tr('自定义','CUSTOM')
      : (isEn ? STUDIO_PRESETS : zhStudio)[effectiveStyle.studioPreset].shortLabel
  )
  const mistHex = $derived(effectiveStyle.optics.fogColorHex || '#211913')

  const visibleCases = $derived(filterAndSortCases(cases, filter, sort, query, sortDir))
  const dbRange = $derived(visibleRange(visibleCases.length, dbTop, dbHeight, DB_ROW_HEIGHT))
  const gridMetric = $derived(gridMetrics(gridWidth, gridPrefs.columns))
  const virtualGrid = $derived(gridPrefs.pageSize === 'all' && visibleCases.length > 96)
  const gridRange = $derived(visibleRange(visibleCases.length, gridTop, gridHeight, gridMetric.pitch, gridMetric.columns))
  const selectedBatchList = $derived(Object.keys(selectedBatchIds).filter((k) => selectedBatchIds[k]))
  const gridPagination = $derived(paginateItems(visibleCases, gridPage, gridPrefs.pageSize))
  const gridDisplayedNodes = $derived(
    (virtualGrid ? visibleCases.slice(gridRange.start, gridRange.end) : gridPagination.items).map(localNode)
  )
  const gridPageButtons = $derived(buildPaginationWindow(gridPagination.page, gridPagination.totalPages))
  const stats = $derived(summarizeArchive(cases))

  const activeSummary = $derived(
    visibleCases.find((c) => c.caseId === selectedCaseId) ?? visibleCases[0] ?? null
  )
  const selectedDetail = $derived(
    incomingDetail?.summary.caseId === activeSummary?.caseId ? incomingDetail : null
  )
  const firstOnlineVisual = $derived(selectedDetail?.visualItems.find((v) => v.online))
  function clearFilters(): void {
    filter = 'all'
    query = ''
    filterInput?.focus()
  }
  // Filtering should change both the dossier and the active case. A jump from
  // global search or the terminal, on the other hand, must reveal its result.
  let previousSelection: string | null = null
  let previousMode: 'items' | 'groups' | undefined
  $effect(() => {
    if (!active) return
    const id = selectedCaseId
    const externalJump = previousMode === localBrowseMode && previousSelection !== id
    previousSelection = id
    previousMode = localBrowseMode
    if (id === activeSummary?.caseId) return
    if (id && externalJump && cases.some((item) => item.caseId === id)) {
      filter = 'all'
      query = ''
      return
    }
    if (activeSummary && onSelectCase) {
      const next = activeSummary.caseId
      untrack(() => onSelectCase?.(next))
    }
  })
  function localNode(summary: CaseSummary) { return toArchiveNode(summary, locale) }
  const activeNode = $derived(activeSummary ? localNode(activeSummary) : null)
  const singleNumericItemId = $derived(
    activeSummary?.caseId.startsWith('item:') ? activeSummary.caseId.slice(5) : null
  )

  const currentShelfCases = $derived.by(() => {
    if (visibleCases.length === 0) return []
    const s = Math.max(0, stageInfo.selectedShelf)
    const start = s * SLOTS_PER_SHELF
    return visibleCases.slice(start, start + SLOTS_PER_SHELF)
  })

  const filterTabs = $derived<Array<{ key: ArchiveFilter; label: string }>>([
    { key: 'all', label: tr('全部', 'ALL') },
    { key: 'audio', label: tr('音频', 'AUDIO') },
    { key: 'photo', label: tr('照片', 'PHOTO') },
    { key: 'video', label: tr('视频', 'VIDEO') },
    { key: 'mixed', label: tr('混合', 'MIXED') },
    { key: 'artbook', label: tr('画册', 'ARTBOOK') }
  ])

  function filenameOnly(pathOrTitle: string): string {
    return pathOrTitle.split(/[\\/]/).pop() ?? pathOrTitle
  }

  function commitStyle(next: VisualStyleConfig): void {
    if (styleConfig && onStyleChange) {
      onStyleChange(next)
    } else {
      internalStyle = saveStyleConfig(next)
      onStyleChange?.(internalStyle)
    }
  }

  function updateStyle(partial: Partial<VisualStyleConfig>): void {
    commitStyle({ ...effectiveStyle, ...partial })
  }

  function selectStudioPreset(id: Exclude<StudioPresetId, 'custom'>): void {
    commitStyle(applyStudioPreset(effectiveStyle, id))
  }

  function toggleFrost(): void {
    const nextFrost = !effectiveStyle.caseFrost
    commitStyle({
      ...effectiveStyle,
      caseFrost: nextFrost,
      material: { ...effectiveStyle.material, coverFrost: nextFrost }
    })
  }

  function cycleRenderQuality(): void {
    const order: RenderQualityId[] = ['balanced', 'high', 'ultra']
    const idx = order.indexOf(effectiveStyle.renderQuality)
    const next = order[(idx + 1) % order.length]
    updateStyle({ renderQuality: next })
  }

  function setBrowseMode(mode: 'items' | 'groups'): void {
    if (mode !== localBrowseMode) {
      modeMemory[localBrowseMode] = {
        filter,
        query,
        sort,
        sortDir,
        selectedId: selectedCaseId
      }
      const saved = modeMemory[mode]
      filter = saved.filter
      query = saved.query
      sort = saved.sort
      sortDir = saved.sortDir
      selectedBatchIds = {}
      multiSelectMode = false
      presetMenuOpen = false
      localBrowseMode = mode
      onBrowseModeChange?.(mode)
      if (saved.selectedId) {
        onSelectCase?.(saved.selectedId)
      }
      return
    }
    localBrowseMode = mode
    onBrowseModeChange?.(mode)
  }

  function setSortKey(nextKey: ArchiveSort): void {
    if (sort === nextKey) {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc'
    } else {
      sort = nextKey
      sortDir = defaultSortDir(nextKey)
    }
  }

  function buildAudioContextCaseIds(clickedCaseId: string): string[] | undefined {
    if (localBrowseMode !== 'items' || !clickedCaseId.startsWith('item:')) return undefined
    const audioPool = visibleCases.filter((c) => c.kind === 'audio' && c.online && c.caseId.startsWith('item:'))
    const idx = audioPool.findIndex((c) => c.caseId === clickedCaseId)
    if (idx < 0 || audioPool.length <= 1) return undefined
    const half = 80
    const start = Math.max(0, idx - half)
    const end = Math.min(audioPool.length, start + 160)
    return audioPool.slice(start, end).map((c) => c.caseId)
  }

  function playCaseContextual(caseId: string, startIndex = 0): void {
    const ctx = startIndex === 0 ? buildAudioContextCaseIds(caseId) : undefined
    onPlayCaseAudio?.(caseId, startIndex, ctx)
  }

  function toggleBatchCard(caseId: string): void {
    const next = { ...selectedBatchIds }
    if (next[caseId]) delete next[caseId]
    else next[caseId] = true
    selectedBatchIds = next
  }

  function syncInfo(): void {
    if (stage) {
      stageInfo = stage.getLayoutInfo()
    }
  }

  function selectCaseAndNotify(id: string, isInspect = false): void {
    setInspecting(isInspect)
    stage?.setSelectedCase(id, isInspect)
    syncInfo()
    onSelectCase?.(id)
  }

  async function activateCase(id: string): Promise<void> {
    if (multiSelectMode || !active) return
    const item = visibleCases.find((c) => c.caseId === id)
    if (!item?.online) return
    if (item.kind === 'audio' && onPlayCaseAudio) {
      playCaseContextual(id)
      return
    }
    if (selectedDetail?.summary.caseId !== id) {
      await onSelectCase?.(id)
      await tick()
    }
    if (!active || selectedDetail?.summary.caseId !== id) return
    const visualIndex = selectedDetail.visualItems.findIndex((v) => v.online)
    const visual = selectedDetail.visualItems[visualIndex]
    if (visual?.kind === 'video') onOpenVideoItem?.(id, visual.itemId)
    else if (visual) onOpenVisualItem?.(id, visualIndex, visual.itemId, visibleCases)
    else if (selectedDetail.audioSlices.length) playCaseContextual(id)
    else handleInspectToggle()
  }

  function stepSelection(delta: number): void {
    if (layout === 'room' && stage) {
      stage.stepCaseInShelf(delta)
      syncInfo()
      return
    }
    if (visibleCases.length === 0) return
    const cur = activeSummary ? visibleCases.findIndex((c) => c.caseId === activeSummary.caseId) : 0
    const nextIdx = (Math.max(0, cur) + delta + visibleCases.length) % visibleCases.length
    selectCaseAndNotify(visibleCases[nextIdx].caseId, false)
  }

  function stepShelf(delta: number): void {
    if (stage) {
      stage.stepShelf(delta)
      syncInfo()
    }
  }

  function pickRandom(): void {
    if (layout === 'room' && stage) {
      stage.randomPick()
      syncInfo()
      return
    }
    if (visibleCases.length === 0) return
    const pick = visibleCases[Math.floor(Math.random() * visibleCases.length)]
    selectCaseAndNotify(pick.caseId, false)
  }

  function applyCameraPreset(preset: CameraPreset): void {
    cameraPreset = preset
    const nextCam =
      preset === 'room'
        ? { yaw: -0.96, pitch: 0.145, distance: 43.0, fov: 12.2, targetY: 3.35, targetShiftX: 1.35 }
        : preset === 'overview'
          ? { yaw: -0.72, pitch: 0.56, distance: 46.0, fov: 22.0, targetY: 2.35, targetShiftX: 0 }
          : { yaw: -0.52, pitch: 0.16, distance: 22.0, fov: 14.0, targetY: 2.35, targetShiftX: 0 }
    commitStyle({
      ...effectiveStyle,
      camera: nextCam
    })
    stage?.setCameraPreset(preset)
  }

  function setGridPageSize(pageSize: GridPageSize): void {
    gridPrefs = saveGridViewPrefs({ ...gridPrefs, pageSize })
    gridPage = 1
    gridLimit = GRID_BATCH
    if (gridScrollEl) gridScrollEl.scrollTop = 0
  }

  function setGridColumns(columns: GridColumns): void {
    gridPrefs = saveGridViewPrefs({ ...gridPrefs, columns })
  }

  function gotoGridPage(nextPage: number): void {
    const clamped = Math.min(gridPagination.totalPages, Math.max(1, nextPage))
    if (clamped === gridPagination.page) return
    gridPage = clamped
    if (gridScrollEl) gridScrollEl.scrollTop = 0
  }

  function adjustRoomZoom(delta: number, immediate = true): void {
    if (layout !== 'room') return
    if (stage) {
      stage.zoomBy(delta, immediate)
    } else {
      const nextDist = Math.round(Math.min(68, Math.max(14, effectiveStyle.camera.distance + delta)) * 10) / 10
      commitStyle({
        ...effectiveStyle,
        camera: { ...effectiveStyle.camera, distance: nextDist }
      })
    }
  }

  function resetRoomDistance(): void {
    const targetDist = 43.0
    const nextCam = { ...effectiveStyle.camera, distance: targetDist }
    commitStyle({ ...effectiveStyle, camera: nextCam })
    stage?.setStyleConfig({ ...effectiveStyle, camera: nextCam })
  }

  function panKeyFromCode(code: string): 'w' | 'a' | 's' | 'd' | null {
    if (code === 'KeyW') return 'w'
    if (code === 'KeyA') return 'a'
    if (code === 'KeyS') return 's'
    if (code === 'KeyD') return 'd'
    return null
  }

  function handleWindowKeydown(e: KeyboardEvent): void {
    if (!active || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const target = e.target as HTMLElement | null
    if ((e.code === 'Space' || e.key === 'Enter') && target?.closest('button,a,[role=button]')) return
    if (target === filterInput && e.key === 'Escape') {
      e.preventDefault()
      if (query) query = ''
      else filterInput?.blur()
      return
    }
    if (e.key === 'Escape' && layout === 'room' && inspecting) {
      e.preventDefault()
      if (e.repeat) return
      if (isolatedPart !== null) selectIsolatedPart(null)
      else handleInspectToggle()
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
    if (visibleCases.length === 0) return
    if ((layout === 'grid' || layout === 'db') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (multiSelectMode || (target?.closest('button,a,[role=button]') && !target.closest('.grid-card'))) return
      const stride = layout === 'grid' ? gridMetric.columns : 1
      const delta = { ArrowUp: -stride, ArrowDown: stride, ArrowLeft: -1, ArrowRight: 1 }[e.key]
      if (delta !== undefined) {
        e.preventDefault()
        const currentId = target?.closest<HTMLElement>('.grid-card')?.dataset.caseId ?? activeSummary?.caseId
        const cur = visibleCases.findIndex((c) => c.caseId === currentId)
        const next = Math.max(0, Math.min(visibleCases.length - 1, cur + delta))
        selectCaseAndNotify(visibleCases[next].caseId, false)
        if (layout === 'grid') {
          void tick().then(() => requestAnimationFrame(() => {
            gridScrollEl?.querySelector<HTMLElement>('.grid-card.selected')?.focus({ preventScroll: true })
          }))
        }
      } else if (e.key === 'Enter' && activeSummary) {
        e.preventDefault()
        void activateCase(activeSummary.caseId)
      }
      return
    }
    if (layout !== 'room') return
    if (e.key === 'Enter' && activeSummary) {
      e.preventDefault()
      if (!e.repeat) {
        if (inspecting) void activateCase(activeSummary.caseId)
        else handleInspectToggle()
      }
      return
    }
    if (inspecting && e.key === '0') {
      e.preventDefault()
      stage?.resetInspectOrbit()
      return
    }
    if (!inspecting && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const panKey = panKeyFromCode(e.code)
      if (panKey) {
        e.preventDefault()
        stage?.setPanKey(panKey, true)
        return
      }
    }
    if (inspecting && isHighDetailSkin(effectiveStyle.caseSkin) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.code === 'Space') {
        e.preventDefault()
        toggleInspectExplode()
        return
      }
      if ((inspectExplode > 0.05 || isolatedPart !== null) && e.key >= '1' && e.key <= '9') {
        e.preventDefault()
        selectIsolatedPart(Number(e.key) - 1)
        return
      }
      if (isolatedPart !== null && e.key === 'ArrowRight') {
        e.preventDefault()
        stepIsolatedPart(1)
        return
      }
      if (isolatedPart !== null && e.key === 'ArrowLeft') {
        e.preventDefault()
        stepIsolatedPart(-1)
        return
      }
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      stepSelection(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      stepSelection(-1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      if (inspecting) stepSelection(1)
      else stepShelf(1)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      if (inspecting) stepSelection(-1)
      else stepShelf(-1)
    } else if (e.key === '=' || e.key === '+') {
      e.preventDefault()
      adjustRoomZoom(-3.5)
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      adjustRoomZoom(3.5)
    }
  }

  function handleWindowKeyup(e: KeyboardEvent): void {
    const panKey = panKeyFromCode(e.code)
    if (panKey) {
      stage?.setPanKey(panKey, false)
    }
  }

  function handleWindowBlur(): void {
    stage?.clearPanKeys()
  }

  function handleInspectToggle(event?: MouseEvent): void {
    returnPointerFocus(event)
    if (layout !== 'room' && activeSummary) {
      setLayout('room')
      setInspecting(true)
      onSelectCase?.(activeSummary.caseId)
      return
    }
    if (stage) {
      setInspecting(stage.toggleInspect())
      syncInfo()
    }
  }

  onMount(() => {
    return () => {
      stage?.dispose()
      stage = null
    }
  })

  $effect(() => {
    const shouldPause = !active || layout !== 'room' || visibleCases.length === 0
    if (shouldPause) stage?.clearPanKeys()
    stage?.setPaused(shouldPause)
    if (!shouldPause && stage) {
      requestAnimationFrame(() => stage?.resize(true))
    }
  })

  // Keep WebGL2 3D room warm across ROOM <-> GRID <-> DB switches; lazy-create on first ROOM visit
  $effect(() => {
    const canKeepAlive = cases.length > 0 && stageHostEl !== null && !webglFallback
    if (!canKeepAlive) {
      if (stage) {
        stage.dispose()
        stage = null
      }
      calloutSelected = { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
      calloutHovered = { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
      return
    }
    if (layout !== 'room' || visibleCases.length === 0) {
      calloutSelected = { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
      calloutHovered = { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
      return
    }

    if (!stage && stageHostEl) {
      try {
        appliedStageCases = visibleCases
        appliedSelectedId = selectedCaseId ?? visibleCases[0]?.caseId ?? null

        stage = new ArchiveStage3D(
          stageHostEl,
          visibleCases,
          effectiveStyle,
          {
            onSelect: (item: CaseSummary | null, isInsp: boolean) => {
              setInspecting(isInsp)
              syncInfo()
              if (item) {
                appliedSelectedId = item.caseId
                onSelectCase?.(item.caseId)
              }
            },
            onCallout: (sel: CalloutScreenPoint, hov: CalloutScreenPoint) => {
              calloutSelected = sel
              calloutHovered = hov
            },
            onTelemetry: (t: Stage3DPerfTelemetry) => {
              stageTelemetry = t
            },
            onCameraChange: (cam) => {
              commitStyle({
                ...effectiveStyle,
                camera: { ...effectiveStyle.camera, ...cam }
              })
            },
            onDetailPartHover: (callout) => {
              detailPartCallout = callout
            },
            onDetailPartSelect: (partIdx) => {
              isolatedPart = partIdx
              if (partIdx !== null && inspectExplode < 0.85) {
                inspectExplode = 1
              }
            },
            onInspectAvoidWidth: 0
          },
          false,
          appliedSelectedId
        )

        if (inspectAvoidRect) {
          stage.setInspectAvoidRect(inspectAvoidRect)
        }
        if (appliedSelectedId) {
          stage.setSelectedCase(appliedSelectedId, inspecting)
        }
        syncInfo()
      } catch (err) {
        webglFallback = err instanceof Error ? err.message : 'Room renderer unavailable'
      }
    }
  })

  // Sync filtered/sorted case list into WebGL stage without disturbing clicks
  $effect(() => {
    const list = visibleCases
    if (stage && list.length && list !== appliedStageCases) {
      appliedStageCases = list
      const id = list.find((c) => c.caseId === selectedCaseId)?.caseId ?? list[0]?.caseId ?? null
      stage.setCases(list, id)
      if (id && inspecting) stage.setSelectedCase(id, true)
      syncInfo()
    }
  })

  // Sync external selectedCaseId or inspect state changes gently
  $effect(() => {
    const sel = activeSummary?.caseId ?? null
    const insp = inspecting
    if (!stage || !visibleCases.length) return
    if (sel !== appliedSelectedId) {
      appliedSelectedId = sel
      if (sel) {
        stage.setSelectedCase(sel, insp)
        syncInfo()
      } else {
        setInspecting(false)
        stage.setSelectedCase(null, false)
      }
    } else if (sel && insp !== stage.isInspecting()) {
      stage.setSelectedCase(sel, insp)
    }
  })

  // Forward floating terminal inspect avoidance rect cleanly
  $effect(() => {
    if (stage && inspectAvoidRect) {
      stage.setInspectAvoidRect(inspectAvoidRect)
    }
  })

  // Sync all live 3D visual style options
  $effect(() => {
    const nextStyle: VisualStyleConfig = {
      version: 1,
      studioPreset: effectiveStyle.studioPreset,
      caseSkin: effectiveStyle.caseSkin,
      roomSurface: effectiveStyle.roomSurface,
      roomLight: effectiveStyle.roomLight,
      lightIntensity: effectiveStyle.lightIntensity,
      customLight: { ...effectiveStyle.customLight },
      camera: { ...effectiveStyle.camera },
      arrayFloor: { ...effectiveStyle.arrayFloor },
      optics: { ...effectiveStyle.optics },
      material: { ...effectiveStyle.material },
      theme: effectiveStyle.theme,
      caseFrost: effectiveStyle.caseFrost,
      hoverMode: effectiveStyle.hoverMode,
      topTitles: effectiveStyle.topTitles,
      renderQuality: effectiveStyle.renderQuality,
      showPerfHud: effectiveStyle.showPerfHud
    }
    stage?.setStyleConfig(nextStyle)
  })
</script>

<svelte:window onkeydown={handleWindowKeydown} onkeyup={handleWindowKeyup} onblur={handleWindowBlur} />

<div
  class="archive-root"
  class:is-dark={effectiveStyle.theme === 'dark'}
  style={`--room-mist:${mistHex};`}
>
  <div class="archive-split">
    <!-- LEFT ARCHITECTURAL GALLERY WORKSPACE -->
    <div class="archive-pane" bind:this={archivePane} tabindex="-1" role="region" aria-label={tr('档案浏览', 'Browse cases')}>
      {#if cases.length === 0}
        <div class="empty-archive">
          {#if fusion}
            <svg class="empty-cases" viewBox="0 0 120 96" fill="none" aria-hidden="true">
              <g stroke="currentColor" stroke-width="1.5" fill="var(--panel)">
                <rect x="12" y="14" width="72" height="62" rx="5" transform="rotate(-13 48 45)" opacity=".28" />
                <rect x="23" y="17" width="72" height="62" rx="5" transform="rotate(-6 59 48)" opacity=".62" />
                <rect x="35" y="21" width="72" height="62" rx="5" />
                <path d="M92 22v60" />
                <circle cx="63.5" cy="52" r="18" />
              </g>
              <g fill="var(--accent)">
                <circle cx="63.5" cy="52" r="5" />
                <rect x="97" y="28" width="5" height="5" />
              </g>
            </svg>
            <span class="eyebrow">{tr('01 · 档案室', '01 · ARCHIVE')}</span>
            <h2>{isEn ? 'Add your first folder' : '添加第一个媒体文件夹'}</h2>
            <p>{isEn
              ? 'Drop a folder here or choose one below. Each supported track, photo or video gets its own case.'
              : '把文件夹拖到这里，或在下方选择目录。每个支持的音频、照片或视频文件都会生成一个独立的档案盒。'}</p>
          {:else}
            <span class="eyebrow">{tr('01 · 档案室', '01 · ARCHIVE')}</span>
            <h2>{isEn ? 'NO MEDIA OBJECTS INDEXED' : '尚未索引任何本地媒体'}</h2>
            <p>
              {isEn
                ? 'Select or drag a folder containing music, photographs, or MVs to index compatible media into 3D specimen cases automatically, or assemble a custom mixed box.'
                : '点击添加或直接将音乐、照片、视频文件夹拖入窗口，即可自动封存为 3D 样本档案盒；也可前往 02 媒体库自由编排混装档案盒。'}
            </p>
          {/if}
          <div class="empty-actions">
            {#if onAddFolder}
              <button type="button" class="chip-btn accent-chip" onclick={() => onAddFolder?.()}>
                {isEn ? '＋ ADD MEDIA FOLDER' : '＋ 添加媒体目录'}
              </button>
            {/if}
            {#if onRequestCreateCase}
              <button type="button" class="chip-btn" onclick={() => onRequestCreateCase?.()}>
                {isEn ? '＋ CREATE MIXED CASE' : '＋ 创建混装档案盒'}
              </button>
            {/if}
          </div>
        </div>
      {:else}
        {#if !webglFallback}
        <div class="room-layer" hidden={layout !== 'room' || !visibleCases.length}>
          <div class="room-canvas" bind:this={stageHostEl} bind:clientWidth={roomWidth} aria-label={tr('三维档案展室', '3D Archive Specimen Gallery')}></div>
          <div class="room-fade-right"></div>
          <div class="room-fade-bottom"></div>

          {#snippet caseTag(point: CalloutScreenPoint, hover: boolean)}
            {@const flip = point.x > roomWidth - (hover ? 320 : 190)}
            {@const dx = (flip ? -1 : 1) * (hover ? 68 : 80)}
            {@const dy = point.y < toolbarHeight + 62 ? 26 : -26}
            {@const lineY = Math.max(toolbarHeight + 30, point.y + dy)}
            <svg class="callout-svg" aria-hidden="true">
              <polyline
                points={`${point.x},${point.y} ${point.x + (flip ? -24 : 24)},${lineY} ${point.x + dx},${lineY}`}
                fill="none" stroke="var(--fg)" stroke-width="1"
                stroke-dasharray={hover ? '3 2' : undefined}
              />
              <rect x={point.x - 3} y={point.y - 3} width="6" height="6"
                stroke="var(--accent)" fill={hover ? 'none' : 'var(--accent)'} />
            </svg>
            <div class="callout-tag" class:hover-tag={hover}
              style:transform={`translate3d(${point.x + dx}px, ${lineY}px, 0) translate(${flip ? -100 : 0}%, -50%)`}>
              <span class="dot"></span>{point.archiveNo}
              {#if hover}<span class="hover-title">{point.title}</span>{/if}
            </div>
          {/snippet}
          {#if !inspecting && calloutHovered.visible && effectiveStyle.hoverMode === 'label'}
            {@render caseTag(calloutHovered, true)}
          {:else if !inspecting && calloutSelected.visible && effectiveStyle.topTitles}
            {@render caseTag(calloutSelected, false)}
          {/if}

          {#if effectiveStyle.showPerfHud && stageTelemetry && !inspecting}
            <div
              class="room-perf-hud"
              class:is-igpu-warn={stageTelemetry.isIntegratedWarning}
              title={stageTelemetry.gpuFullRenderer}
            >
              <span class="perf-dot"></span>
              <b class="perf-gpu">{stageTelemetry.gpuRenderer}</b>
              <button
                type="button"
                class="perf-tier-btn"
                title={tr('点击切换均衡、高或极致画质', 'Click to cycle BALANCED / HIGH / ULTRA render quality')}
                onclick={cycleRenderQuality}
              >
                {(isEn ? RENDER_QUALITY_PRESETS : zhQuality)[stageTelemetry.quality].shortLabel}
              </button>
              <span>{stageTelemetry.backingWidth}×{stageTelemetry.backingHeight}</span>
              <span>{stageTelemetry.msaaSamples > 0 ? `${stageTelemetry.msaaSamples}×MSAA` : tr('未开抗锯齿', 'NO MSAA')}</span>
              <span>{stageTelemetry.gtaoEnabled ? 'GTAO' : tr('未开遮蔽','NO AO')}</span>
              <span>{stageTelemetry.idle ? tr('待机', 'IDLE') : `${stageTelemetry.fps} FPS · ${stageTelemetry.frameMs.toFixed(1)}ms`}</span>
              <button
                type="button"
                class="perf-close-btn"
                title={tr('隐藏显卡性能信息', 'Hide GPU telemetry HUD')}
                aria-label={tr('隐藏显卡性能信息', 'Hide GPU telemetry HUD')}
                onclick={() => updateStyle({ showPerfHud: false })}
              >
                ×
              </button>
            </div>
          {/if}

          <!-- P01 Bottom Editorial Numeral + Tick Ruler + Shelf Switcher -->
          {#if visibleCases.length > 0}
            {#if inspecting && activeSummary}
              {#if isHighDetailSkin(effectiveStyle.caseSkin) && (inspectExplode > 0.12 || isolatedPart !== null)}
                {#if isolatedPartSpec}
                  <PartSpecCard
                    spec={isolatedPartSpec} {isEn}
                    variant={isEn ? isolatedPartSpec.variantBadge : zhSkins[effectiveStyle.caseSkin].shortLabel}
                    onStep={stepIsolatedPart} onAll={() => selectIsolatedPart(null)}
                    onAction={returnPointerFocus} onHeight={(height) => stage?.setSpecHeight(height)}
                  />
                {/if}
                {#if detailPartCallout?.visible && SECTIONAL_PARTS[detailPartCallout.partIndex]}
                  {@const hp = SECTIONAL_PARTS[detailPartCallout.partIndex]}
                  <div
                    class="part-callout"
                    style={`transform: translate3d(${detailPartCallout.x}px, ${detailPartCallout.y}px, 0) translate(-50%, -125%);`}
                  >
                    <span class="pc-dot"></span>
                    <span class="pc-code">{hp.code}</span>
                    <span>{isEn ? hp.en : hp.zh}</span>
                    <span class="pc-hint">
                      {isolatedPart === hp.index
                        ? (isEn ? 'BG / 2×CLICK: ALL' : '点空白/双击返回')
                        : (isEn ? 'CLICK SOLO' : '点击独立检视')}
                    </span>
                  </div>
                {/if}
                <div class="layer-rail" role="toolbar" aria-label={isEn ? '9-layer component isolation' : '9 层组件独立检视'}>
                  <button
                    type="button"
                    class="layer-chip"
                    class:active={isolatedPart === null}
                    onclick={(event) => { selectIsolatedPart(null); returnPointerFocus(event) }}
                    aria-pressed={isolatedPart === null}
                  >
                    {isEn ? 'ALL' : '全部'}
                  </button>
                  {#each SECTIONAL_PARTS as part (part.index)}
                    <button
                      type="button"
                      class="layer-chip"
                      class:active={isolatedPart === part.index}
                      class:is-hovered={detailPartCallout?.visible && detailPartCallout.partIndex === part.index}
                      title={`${part.code} · ${isEn ? part.en : part.zh}`}
                      aria-pressed={isolatedPart === part.index}
                      onpointerenter={() => stage?.setHoveredDetailPart(part.index)}
                      onpointerleave={() => stage?.setHoveredDetailPart(null)}
                      onclick={(event) => { selectIsolatedPart(part.index); returnPointerFocus(event) }}
                    >
                      <i>{part.code}</i>{isEn ? part.en : part.zh}
                    </button>
                  {/each}
                </div>
              {/if}
              <div class="inspect-bar" role="region" aria-label={tr('档案检查工具', 'Case inspection controls')}>
                <button
                  type="button"
                  class="chip-btn"
                  onclick={(event) => { stepSelection(-1); returnPointerFocus(event) }}
                  title={tr('上一盒 (↑)', 'Previous case (↑)')}
                >
                  ↑ {tr('上一盒', 'PREV CASE')}
                </button>
                <div class="inspect-meta">
                  <span class="im-no">{activeSummary.archiveNo}</span>
                  <span class="im-title">{activeSummary.title}</span>
                </div>
                {#if selectedDetail && selectedDetail.audioSlices.length > 0 && selectedDetail.visualItems.some((v) => v.kind === 'photo' && v.online) && onStartSlideshow}
                  <button
                    type="button"
                    class="chip-btn accent-chip"
                    onclick={() => onStartSlideshow?.(activeSummary.caseId)}
                  >
                    ▶ {isEn ? 'SLIDESHOW + OST' : '配乐放映'}
                  </button>
                {:else if selectedDetail && selectedDetail.audioSlices.length > 0 && onPlayCaseAudio}
                  <button
                    type="button"
                    class="chip-btn accent-chip"
                    onclick={() => playCaseContextual(activeSummary.caseId, 0)}
                  >
                    ▶ {isEn ? 'PLAY AUDIO' : '立即播放'}
                  </button>
                {:else if selectedDetail && firstOnlineVisual && (onOpenVisualItem || onOpenVideoItem)}
                  {@const firstVis = firstOnlineVisual}
                  <button
                    type="button"
                    class="chip-btn accent-chip"
                    onclick={() => void activateCase(activeSummary.caseId)}
                  >
                    {firstVis.kind === 'video' ? `▶ ${isEn ? 'PLAY VIDEO' : '播放视频'}` : (isEn ? 'OPEN VIEWER' : '查看照片')}
                  </button>
                {/if}
                {#if isHighDetailSkin(effectiveStyle.caseSkin)}
                  <div class="inspect-explode">
                    <button
                      type="button"
                      class="chip-btn"
                      class:active={inspectExplode > 0.02}
                      onclick={toggleInspectExplode}
                      title={isEn ? 'Toggle 9-layer mechanical exploded view' : '切换 9 层精密结构拆解视图'}
                    >
                      {isolatedPart !== null ? tr('全部部件', 'ALL PARTS') : inspectExplode > 0.02 ? tr('合拢', 'ASSEMBLE') : tr('拆解', 'EXPLODE')}
                    </button>
                    <input
                      type="range"
                      class="explode-range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={inspectExplode}
                      aria-label={isEn ? 'Explode separation' : '拆解展开度'}
                      oninput={(e) => setInspectExplode(Number((e.currentTarget as HTMLInputElement).value))}
                    />
                  </div>
                {/if}
                <button
                  type="button"
                  class="chip-btn"
                  onclick={(event) => { stepSelection(1); returnPointerFocus(event) }}
                  title={tr('下一盒 (↓)', 'Next case (↓)')}
                >
                  {tr('下一盒', 'NEXT CASE')} ↓
                </button>
                <button
                  type="button"
                  class="chip-btn"
                  onclick={handleInspectToggle}
                  title={isEn ? 'Return case to shelf (Esc)' : '放回档案架 (Esc)'}
                >
                  ESC
                </button>
              </div>
            {:else}
            <div class="room-hud">
              <div class="numeral-block">
                <div class="eyebrow">{tr('当前档案', 'SELECTED CASE')}</div>
                <div class="big-num">
                  {String(stageInfo.selectedSlot + 1).padStart(2, '0')}
                  <span class="of">/ {String(Math.max(1, currentShelfCases.length)).padStart(2, '0')}</span>
                </div>
              </div>

              <div class="ruler-block">
                <button type="button" class="arrow-btn" onclick={(event) => { stepSelection(-1); returnPointerFocus(event) }} aria-label={tr('上一个档案', 'Previous case')}>
                  ←
                </button>
                <div class="ticks">
                  {#each currentShelfCases as it (it.caseId)}
                    <button
                      type="button"
                      class="tick"
                      class:active={activeSummary?.caseId === it.caseId}
                      title={`${it.archiveNo} · ${it.title}`}
                      onclick={() => selectCaseAndNotify(it.caseId, false)}
                    ></button>
                  {/each}
                </div>
                <button type="button" class="arrow-btn" onclick={(event) => { stepSelection(1); returnPointerFocus(event) }} aria-label={tr('下一个档案', 'Next case')}>
                  →
                </button>
              </div>

              <div class="shelf-switcher">
                <button type="button" class="arrow-btn" onclick={() => stepShelf(-1)} aria-label={tr('上一架', 'Previous shelf')}>
                  ←
                </button>
                <div>
                  <div class="eyebrow">
                    {tr('档案架', 'SHELF')} {String(stageInfo.selectedShelf + 1).padStart(2, '0')} / {String(Math.max(1, stageInfo.shelfCount)).padStart(2, '0')}
                  </div>
                  <div class="shelf-name">
                    {currentShelfCases[0] ? localNode(currentShelfCases[0]).kindLabel : tr('档案','ARCHIVE')}
                  </div>
                </div>
                <button type="button" class="arrow-btn" onclick={() => stepShelf(1)} aria-label={tr('下一架', 'Next shelf')}>
                  →
                </button>
              </div>
            </div>
            {/if}
          {/if}
        </div>
        {/if}
      {#if !visibleCases.length}
        <div class="surface-scroll">
          <div class="empty-archive">
            <h2>{tr('没有匹配的档案', 'No matching cases')}</h2>
            <button type="button" class="chip-btn" onclick={clearFilters}>
              {tr('清除筛选', 'Clear filters')}
            </button>
          </div>
        </div>
      {:else if layout === 'room' && webglFallback}
        <div class="surface-scroll">
          <div class="shelf-fallback">
            {#each visibleCases.slice(0, gridLimit).map(localNode) as node (node.caseId)}
              <button
                type="button"
                class="grid-card"
                data-case-id={node.caseId}
                title={node.title}
                ondblclick={() => void activateCase(node.caseId)}
                onkeydown={(e) => {
                  if (e.key === 'Enter' && !multiSelectMode) {
                    e.preventDefault()
                    void activateCase(node.caseId)
                  }
                }}
                class:selected={activeSummary?.caseId === node.caseId}
                class:is-offline={!node.online}
                style={`width:calc(168px * ${node.aspectRatio}); --ratio:${node.aspectRatio}`}
                onclick={() => selectCaseAndNotify(node.caseId, false)}
              >
                <div class="case-cover">
                  {#if node.coverUrl && !failedThumbs[node.coverUrl]}
                    <img
                      src={node.coverUrl}
                      alt={node.title}
                      loading="lazy"
                      decoding="async"
                      onerror={() => { if (node.coverUrl) failedThumbs = { ...failedThumbs, [node.coverUrl]: true } }}
                    />
                  {:else}
                    <div class="cover-placeholder">
                      <span>{node.archiveNo}</span>
                      <small>{node.kindLabel}</small>
                    </div>
                  {/if}
                  <span class="cover-badge" class:accent={node.kind === 'mixed'}>{node.kindLabel}</span>
                </div>
                <div class="case-meta">
                  <span class="case-no">{node.archiveNo}</span>
                  <span class="case-title">{node.title}</span>
                  <span class="case-sub">{node.itemCount} {tr('项 ·', 'ITEMS ·')} {node.pickedCount} {tr('精选', 'PICKED')}</span>
                </div>
              </button>
            {/each}
          </div>
          {#if gridLimit < visibleCases.length}
            <div class="grid-sentinel" bind:this={gridSentinelEl}>
              <button
                type="button"
                class="load-more-btn"
                onclick={() => (gridLimit = Math.min(visibleCases.length, gridLimit + GRID_BATCH))}
              >
                {tr('加载更多 (', 'LOAD MORE (')}{gridLimit} / {visibleCases.length})
              </button>
            </div>
          {/if}
        </div>
      {:else if layout === 'grid'}
        <div class="surface-scroll" bind:this={gridScrollEl} bind:clientHeight={gridHeight}
          onscroll={(e) => (gridTop = e.currentTarget.scrollTop)}>
          <div
            class="grid-wrap"
            class:windowed={virtualGrid}
            bind:clientWidth={gridWidth}
            style:padding-top={virtualGrid ? gridRange.before + 'px' : undefined}
            style:padding-bottom={virtualGrid ? gridRange.after + 'px' : undefined}
            style:grid-auto-rows={virtualGrid ? (gridMetric.pitch - GRID_GAP) + 'px' : undefined}
            class:has-fixed-cols={gridPrefs.columns !== 'auto'}
            style={gridPrefs.columns === 'auto' ? undefined : `--grid-cols:${gridPrefs.columns}`}
          >
            {#each gridDisplayedNodes as node (node.caseId)}
              {@const checked = Boolean(selectedBatchIds[node.caseId])}
              <button
                type="button"
                class="grid-card"
                data-case-id={node.caseId}
                title={node.title}
                ondblclick={() => void activateCase(node.caseId)}
                onkeydown={(e) => {
                  if (e.key === 'Enter' && !multiSelectMode) {
                    e.preventDefault()
                    void activateCase(node.caseId)
                  }
                }}
                class:selected={multiSelectMode ? checked : activeSummary?.caseId === node.caseId}
                class:is-offline={!node.online}
                style={`--ratio:${node.aspectRatio}`}
                onclick={() => (multiSelectMode ? toggleBatchCard(node.caseId) : selectCaseAndNotify(node.caseId, false))}
              >
                <div class="case-cover">
                  {#if node.coverUrl && !failedThumbs[node.coverUrl]}
                    <img
                      src={node.coverUrl}
                      alt={node.title}
                      loading="lazy"
                      decoding="async"
                      onerror={() => { if (node.coverUrl) failedThumbs = { ...failedThumbs, [node.coverUrl]: true } }}
                    />
                  {:else}
                    <div class="cover-placeholder">
                      <span>{node.archiveNo}</span>
                    </div>
                  {/if}
                  {#if multiSelectMode}
                    <span class="cover-check" class:checked>{checked ? '✓' : ''}</span>
                  {/if}
                  <span class="cover-badge" class:accent={node.kind === 'mixed'}>{node.kindLabel}</span>
                </div>
                <div class="case-meta">
                  <div class="case-meta-top">
                    <span class="case-no">{node.archiveNo}</span>
                    {#if localBrowseMode === 'groups'}
                      <span class="origin-tag" class:is-picked={node.origin === 'picked'} class:is-custom={node.origin === 'custom'}>{node.originLabel}</span>
                    {/if}
                  </div>
                  <span class="case-title">{node.title}</span>
                  <span class="case-sub">{node.itemCount} {tr('项 ·', 'ITEMS ·')} {node.pickedCount}★</span>
                </div>
              </button>
            {/each}
          </div>
          {#if gridPrefs.pageSize !== 'all' && visibleCases.length > 0}
            <div class="grid-pagination" aria-label={tr('网格分页', 'Grid pagination')}>
              <span class="grid-page-summary">
                {tr('显示', 'SHOWING')} {String(gridPagination.startIndex + 1).padStart(2, '0')}–{String(gridPagination.endIndex).padStart(2, '0')} / {gridPagination.totalItems}
              </span>
              {#if gridPagination.totalPages > 1}
                <div class="grid-page-controls">
                  <button
                    type="button"
                    class="chip-btn"
                    disabled={gridPagination.page <= 1}
                    onclick={() => gotoGridPage(gridPagination.page - 1)}
                  >
                    {tr('‹ 上一页', '‹ PREV')}
                  </button>
                  {#each gridPageButtons as entry, idx (`${entry}-${idx}`)}
                    {#if entry === 'ellipsis'}
                      <span class="grid-ellipsis">…</span>
                    {:else}
                      <button
                        type="button"
                        class="chip-btn"
                        class:active={entry === gridPagination.page}
                        onclick={() => gotoGridPage(entry)}
                      >
                        {String(entry).padStart(2, '0')}
                      </button>
                    {/if}
                  {/each}
                  <button
                    type="button"
                    class="chip-btn"
                    disabled={gridPagination.page >= gridPagination.totalPages}
                    onclick={() => gotoGridPage(gridPagination.page + 1)}
                  >
                    {tr('下一页 ›', 'NEXT ›')}
                  </button>
                </div>
              {/if}
            </div>
          {/if}
        </div>
      {:else if layout === 'db'}
        <div class="surface-scroll" bind:this={dbScrollEl} bind:clientHeight={dbHeight}
          onscroll={(e) => (dbTop = e.currentTarget.scrollTop)}>
          <table class="db-table" aria-rowcount={visibleCases.length + 1} style:--db-row={DB_ROW_HEIGHT + 'px'}>
            <colgroup>
              {#if multiSelectMode}<col class="col-check" />{/if}
              <col class="col-number" /><col />
              {#if localBrowseMode === 'groups'}<col class="col-origin" />{/if}
              <col class="col-kind" /><col class="col-total" /><col class="col-total" /><col class="col-year" /><col class="col-status" />
            </colgroup>
            <thead>
              <tr>
                {#if multiSelectMode}
                  <th class="db-chk-col">✓</th>
                {/if}
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'archiveNo'} onclick={() => setSortKey('archiveNo')}>
                    {tr('编号', 'NO.')} {sort === 'archiveNo' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'title'} onclick={() => setSortKey('title')}>
                    {tr('标题', 'TITLE')} {sort === 'title' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
                {#if localBrowseMode === 'groups'}
                  <th>{tr('来源', 'ORIGIN')}</th>
                {/if}
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'kind'} onclick={() => setSortKey('kind')}>
                    {tr('类型', 'KIND')} {sort === 'kind' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'itemCount'} onclick={() => setSortKey('itemCount')}>
                    {tr('数量', 'ITEMS')} {sort === 'itemCount' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'picked'} onclick={() => setSortKey('picked')}>
                    {tr('精选', 'PICKED')} {sort === 'picked' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'year'} onclick={() => setSortKey('year')}>
                    {tr('年份', 'YEAR')} {sort === 'year' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
                <th>
                  <button type="button" class="db-th-btn" class:active={sort === 'online'} onclick={() => setSortKey('online')}>
                    {tr('状态', 'STATUS')} {sort === 'online' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {#if dbRange.before}
                <tr aria-hidden="true" class="db-pad" style:height={dbRange.before + 'px'}><td></td></tr>
              {/if}
              {#each visibleCases.slice(dbRange.start, dbRange.end).map(localNode) as node, row (node.caseId)}
                {@const checked = Boolean(selectedBatchIds[node.caseId])}
                <tr
                  class="db-row"
                  aria-rowindex={dbRange.start + row + 2}
                  ondblclick={() => void activateCase(node.caseId)}
                  class:selected={multiSelectMode ? checked : activeSummary?.caseId === node.caseId}
                  onclick={() => (multiSelectMode ? toggleBatchCard(node.caseId) : selectCaseAndNotify(node.caseId, false))}
                >
                  {#if multiSelectMode}
                    <td class="db-chk-col">{checked ? '■' : '□'}</td>
                  {/if}
                  <td class="case-no">{node.archiveNo}</td>
                  <td title={node.title}>{node.title}</td>
                  {#if localBrowseMode === 'groups'}
                    <td>
                      <span class="origin-tag" class:is-picked={node.origin === 'picked'} class:is-custom={node.origin === 'custom'}>{node.originLabel}</span>
                    </td>
                  {/if}
                  <td>{node.kindLabel}</td>
                  <td>{node.itemCount}</td>
                  <td>{node.pickedCount}</td>
                  <td>{node.year ?? '—'}</td>
                  <td>{node.online ? tr('在线','ONLINE') : tr('离线','OFFLINE')}</td>
                </tr>
              {/each}
              {#if dbRange.after}
                <tr aria-hidden="true" class="db-pad" style:height={dbRange.after + 'px'}><td></td></tr>
              {/if}
            </tbody>
          </table>
        </div>
      {/if}
      {/if}

      {#if multiSelectMode && layout !== 'room' && selectedBatchList.length > 0}
        <div class="batch-bar" role="region" aria-label={tr('多选操作', 'Batch selection actions')}>
          <span class="bb-count">{selectedBatchList.length} {isEn ? 'SELECTED' : '项已选'}</span>
          {#if onBatchPick && selectedBatchList.some((id) => id.startsWith('item:'))}
            <button
              type="button"
              class="chip-btn"
              onclick={() => {
                const itemIds = selectedBatchList.filter((id) => id.startsWith('item:')).map((id) => id.slice(5))
                if (itemIds.length > 0) void onBatchPick?.(itemIds, true)
              }}
            >
              ★ {isEn ? 'PICK ALL' : '批量精选'}
            </button>
          {/if}
          {#if onBatchEnqueue}
            <button
              type="button"
              class="chip-btn"
              onclick={() => void onBatchEnqueue?.(selectedBatchList)}
            >
              {isEn ? 'ENQUEUE' : '批量入队'}
            </button>
          {/if}
          {#if onBatchCompose}
            <button
              type="button"
              class="chip-btn accent-chip"
              onclick={() => void onBatchCompose?.(selectedBatchList)}
            >
              ＋ {isEn ? 'COMPOSE CASE' : '装盒编排'}
            </button>
          {/if}
          <button type="button" class="chip-btn" onclick={() => (selectedBatchIds = {})}>
            {isEn ? 'CLEAR' : '清空'}
          </button>
        </div>
      {/if}

      <!-- P01 FLOATING 2-ROW ARCHIVE BAR OVER GALLERY -->
      {#if inspecting && layout === 'room' && activeSummary && !webglFallback}
        <div class="inspect-tools">
          <button type="button" class="chip-btn" onclick={() => stage?.resetInspectOrbit()}
            title={tr('恢复初始角度（0）', 'Reset rotation (0)')}>
            ↺ {tr('复位', 'RESET')}
          </button>
        </div>
      {:else if cases.length > 0}
        <div class="archive-bar" bind:clientHeight={toolbarHeight}>
          <div class="bar-row">
            <div class="bar-left">
              <div class="seg" role="group" aria-label={tr('显示独立媒体或分组', 'Show direct items or manual groups')}>
                <span class="seg-k">{tr('模式', 'MODE')}</span>
                <button
                  type="button"
                  class:active={localBrowseMode === 'items'}
                  onclick={() => setBrowseMode('items')}
                >
                  {tr('单项', 'ITEMS')}
                </button>
                <button
                  type="button"
                  class:active={localBrowseMode === 'groups'}
                  onclick={() => setBrowseMode('groups')}
                >
                  {tr('分组', 'GROUPS')}
                </button>
              </div>

              <div class="seg" role="group" aria-label={tr('筛选媒体类型', 'Filter media kind')}>
                <span class="seg-k">{tr('显示', 'SHOW')}</span>
                {#each filterTabs as tab}
                  <button
                    type="button"
                    class:active={filter === tab.key}
                    onclick={(event) => { filter = tab.key; returnPointerFocus(event) }}
                  >
                    {tab.label}
                  </button>
                {/each}
              </div>
            </div>

            <div class="bar-right">
              <div class="seg layout-seg" role="group" aria-label={tr('布局', 'Layout view')}>
                <span class="seg-k">{tr('布局', 'LAYOUT')}</span>
                <button type="button" class:active={layout === 'room'} aria-pressed={layout === 'room'} onclick={(event) => setLayout('room', event)}>
                  {#if fusion}
                    <svg aria-hidden="true" viewBox="0 0 16 16"><path d="m8 1 6 3.5v7L8 15l-6-3.5v-7L8 1ZM2 4.5 8 8l6-3.5M8 8v7"/></svg>
                  {:else}<i class="dot-ind"></i>{/if}{tr('展室', 'ROOM')}
                </button>
                <button type="button" class:active={layout === 'grid'} aria-pressed={layout === 'grid'} onclick={(event) => setLayout('grid', event)}>
                  {#if fusion}
                    <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 2h4.5v4.5H2zM9.5 2H14v4.5H9.5zM2 9.5h4.5V14H2zM9.5 9.5H14V14H9.5z"/></svg>
                  {:else}<i class="dot-ind"></i>{/if}{tr('网格', 'GRID')}
                </button>
                <button type="button" class:active={layout === 'db'} aria-pressed={layout === 'db'} onclick={(event) => setLayout('db', event)}>
                  {#if fusion}
                    <svg aria-hidden="true" viewBox="0 0 16 16"><path d="M2 3h12M2 8h12M2 13h12"/></svg>
                  {:else}<i class="dot-ind"></i>{/if}{tr('列表', 'LIST')}
                </button>
              </div>

              {#if onAddFolder}
                <button type="button" class="chip-btn" onclick={() => onAddFolder?.()}>
                  {tr('＋ 目录', '＋ FOLDER')}
                </button>
              {/if}
              {#if onRequestCreateCase}
                <button type="button" class="chip-btn accent-chip" onclick={() => onRequestCreateCase?.()}>
                  {tr('＋ 建盒', '＋ CASE')}
                </button>
              {/if}
            </div>
          </div>

          <div class="bar-row">
            <div class="bar-left">
              {#if layout === 'room'}
                <div class="seg subtle camera-seg" role="group" aria-label={tr('镜头视角', 'Camera view')}>
                  <span class="seg-k">{tr('镜头', 'CAM')}</span>
                  <button type="button" class:active={activeCameraPreset === 'room'} onclick={() => applyCameraPreset('room')}>{tr('展室', 'ROOM')}</button>
                  <button type="button" class:active={activeCameraPreset === 'overview'} onclick={() => applyCameraPreset('overview')}>{tr('俯视', 'TOP')}</button>
                  <button type="button" class:active={activeCameraPreset === 'close'} onclick={() => applyCameraPreset('close')}>{tr('近景', 'CLOSE')}</button>
                </div>

                <div class="seg subtle" role="group" aria-label={tr('镜头距离', 'Camera distance zoom')}>
                  <span class="seg-k">{tr('距离', 'DIST')}</span>
                  <button
                    type="button"
                    title={tr('拉近镜头（+ 键）', 'Zoom closer (+ key)')}
                    aria-label={tr('拉近镜头', 'Zoom closer')}
                    onclick={() => adjustRoomZoom(-4)}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    class="dist-readout"
                    title={tr('滚动或拖动调整镜头距离，双击复位', 'Scroll or drag to zoom. Double-click to reset.')}
                    aria-label={tr('拖动调节镜头距离', 'Camera distance scrub control')}
                    onwheel={(e) => {
                      e.preventDefault()
                      adjustRoomZoom(e.deltaY > 0 ? 3 : -3, false)
                    }}
                    onpointerdown={(e) => {
                      distScrubActive = true
                      distScrubLastX = e.clientX
                      distScrubLastY = e.clientY
                      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                    }}
                    onpointermove={(e) => {
                      if (!distScrubActive) return
                      const dx = e.clientX - distScrubLastX
                      const dy = e.clientY - distScrubLastY
                      distScrubLastX = e.clientX
                      distScrubLastY = e.clientY
                      adjustRoomZoom((dy - dx) * 0.14, false)
                    }}
                    onpointerup={() => {
                      if (distScrubActive) {
                        distScrubActive = false
                        adjustRoomZoom(0, true)
                      }
                    }}
                    onpointercancel={() => {
                      distScrubActive = false
                    }}
                    ondblclick={resetRoomDistance}
                  >
                    {Math.round(effectiveStyle.camera.distance)}{tr('米', 'M')}
                  </button>
                  <button
                    type="button"
                    title={tr('拉远镜头（- 键）', 'Zoom farther (- key)')}
                    aria-label={tr('拉远镜头', 'Zoom farther')}
                    onclick={() => adjustRoomZoom(4)}
                  >
                    −
                  </button>
                </div>

                <div class="preset-pop-wrap">
                  <button
                    type="button"
                    class="chip-btn"
                    class:active={presetMenuOpen}
                    onclick={() => (presetMenuOpen = !presetMenuOpen)}
                    title={isEn ? 'Studio lighting presets, frost & random pick' : '工作室预设、磨砂外壳与随机抽取'}
                  >
                    <span class="sq-accent"></span>{presetLabel} ▾
                  </button>
                  {#if presetMenuOpen}
                    <div class="preset-popover" role="menu">
                      <div class="pp-grid">
                        {#each TOOLBAR_STUDIO_PRESETS as preset (preset.id)}
                          <button
                            type="button"
                            class:active={effectiveStyle.studioPreset === preset.id}
                            onclick={() => {
                              selectStudioPreset(preset.id)
                              presetMenuOpen = false
                            }}
                            title={isEn ? preset.note : zhStudio[preset.id].note}
                          >
                            {isEn ? preset.shortLabel : zhStudio[preset.id].shortLabel}
                          </button>
                        {/each}
                      </div>
                      <div class="pp-utils">
                        <button
                          type="button"
                          class:active={effectiveStyle.caseFrost}
                          onclick={toggleFrost}
                        >
                          {tr('磨砂', 'FROST')} {effectiveStyle.caseFrost ? tr('开', 'ON') : tr('关', 'OFF')}
                        </button>
                        <button
                          type="button"
                          onclick={() => {
                            pickRandom()
                            presetMenuOpen = false
                          }}
                        >
                          {tr('随机抽取', 'RANDOM PICK')}
                        </button>
                      </div>
                    </div>
                  {/if}
                </div>
              {:else if layout === 'grid'}
                <div class="seg subtle" role="group" aria-label={tr('每页显示数量', 'Grid items per page')}>
                  <span class="seg-k">{tr('每页', 'PAGE')}</span>
                  {#each GRID_PAGE_SIZE_OPTIONS as sizeOpt (sizeOpt)}
                    <button
                      type="button"
                      class:active={gridPrefs.pageSize === sizeOpt}
                      onclick={() => setGridPageSize(sizeOpt)}
                    >
                      {sizeOpt === 'all' ? tr('全部', 'ALL') : sizeOpt}
                    </button>
                  {/each}
                </div>

                <div class="seg subtle" role="group" aria-label={tr('网格列数', 'Grid columns')}>
                  <span class="seg-k">{tr('列数', 'COLS')}</span>
                  {#each GRID_COLUMNS_OPTIONS as colOpt (colOpt)}
                    <button
                      type="button"
                      class:active={gridPrefs.columns === colOpt}
                      onclick={() => setGridColumns(colOpt)}
                    >
                      {colOpt === 'auto' ? tr('自动', 'AUTO') : colOpt}
                    </button>
                  {/each}
                </div>

                {#if gridPrefs.pageSize !== 'all' && gridPagination.totalPages > 1}
                  <div class="seg subtle" role="group" aria-label={tr('快速翻页', 'Quick page navigation')}>
                    <button
                      type="button"
                      disabled={gridPagination.page <= 1}
                      onclick={() => gotoGridPage(gridPagination.page - 1)}
                    >
                      ‹
                    </button>
                    <span class="seg-k">{String(gridPagination.page).padStart(2, '0')}/{String(gridPagination.totalPages).padStart(2, '0')}</span>
                    <button
                      type="button"
                      disabled={gridPagination.page >= gridPagination.totalPages}
                      onclick={() => gotoGridPage(gridPagination.page + 1)}
                    >
                      ›
                    </button>
                  </div>
                {/if}

                <button
                  type="button"
                  class="chip-btn"
                  class:active={multiSelectMode}
                  onclick={() => {
                    multiSelectMode = !multiSelectMode
                    if (!multiSelectMode) selectedBatchIds = {}
                  }}
                >
                  {isEn ? 'SELECT' : '多选'}
                </button>
              {:else}
                <button
                  type="button"
                  class="chip-btn"
                  class:active={multiSelectMode}
                  onclick={() => {
                    multiSelectMode = !multiSelectMode
                    if (!multiSelectMode) selectedBatchIds = {}
                  }}
                >
                  {isEn ? 'SELECT' : '多选'}
                </button>
              {/if}
            </div>

            <div class="bar-right">
              <label class="inline-search">
                {#if fusion}
                  <svg aria-hidden="true" viewBox="0 0 16 16"><circle cx="6.5" cy="6.5" r="4.8"/><path d="m10 10 4 4"/></svg>
                {/if}
                <input
                  type="search"
                  bind:this={filterInput}
                  aria-label={tr('筛选档案', 'Filter cases')}
                  placeholder={isEn ? 'FILTER ARCHIVE' : '筛选档案'}
                  bind:value={query}
                />
                {#if query}
                  <button type="button" class="clear-btn" aria-label={tr('清空搜索', 'Clear search')}
                    onclick={() => { query = ''; filterInput?.focus() }}>×</button>
                {/if}
              </label>

              <div class="seg subtle" role="group" aria-label={tr('档案排序', 'Sort archive')}>
                <span class="seg-k">{tr('排序', 'SORT')}</span>
                <button type="button" class:active={sort === 'archiveNo'} onclick={() => setSortKey('archiveNo')}>{tr('编号', 'NO.')}</button>
                <button type="button" class:active={sort === 'title'} onclick={() => setSortKey('title')}>{tr('标题', 'TITLE')}</button>
                <button type="button" class:active={sort === 'year'} onclick={() => setSortKey('year')}>{tr('年份', 'YEAR')}</button>
                <button type="button" class:active={sort === 'picked'} onclick={() => setSortKey('picked')}>{tr('精选', 'PICKED')}</button>
              </div>
            </div>
          </div>
        </div>
      {/if}
    </div>

    <!-- RIGHT ARCHITECTURAL DOSSIER (MATCHING P01) -->
    <aside class="dossier" aria-label={tr('档案详情', 'Case Dossier')}>
      {#if activeSummary}
        {#if !fusion}
          <div class="dossier-eyebrow">
            <span>
              AARE ARCHIVE / {activeNode?.kindLabel} {tr('档案', 'SPECIMENS')}
            </span>
          </div>
        {/if}

        <div class="case-no-row">
          {#if fusion}
            <span class="archive-id">{activeSummary.archiveNo}</span>
          {:else}
            <div class="bracket-box">
              <i class="b tl"></i><i class="b tr"></i><i class="b bl"></i><i class="b br"></i>
              <span>
                {tr('档案编号', 'CASE NO.')} <b>{activeSummary.archiveNo.replace(/^ARC-/, '')}</b>
              </span>
            </div>
          {/if}
          <div class="dossier-badges">
            {#if activeNode && localBrowseMode === 'groups'}
              <span class="origin-tag" class:is-picked={activeNode.origin === 'picked'} class:is-custom={activeNode.origin === 'custom'}>{activeNode.originLabel}</span>
            {/if}
            {#if singleNumericItemId && onTogglePickItem}
              {@const isPicked = activeSummary.pickedCount > 0}
              <button
                type="button"
                class="dos-icon-btn"
                class:active={isPicked}
                onclick={() => void onTogglePickItem?.(singleNumericItemId, !isPicked)}
                title={isPicked ? (isEn ? 'Unpick item' : '取消精选') : (isEn ? 'Pick / Favorite item' : '加入精选')}
              >
                {isPicked ? '★' : '☆'}
              </button>
            {/if}
            {#if singleNumericItemId && onRevealItem && activeSummary.online}
              <button
                type="button"
                class="dos-icon-btn"
                onclick={() => void onRevealItem?.(singleNumericItemId)}
                title={isEn ? 'Reveal in Explorer' : '在资源管理器中显示'}
              >
                ↗
              </button>
            {/if}
            <div class="format-chip">
              <span class="sq-accent"></span>
              <span>{activeNode?.kindLabel}</span>
            </div>
          </div>
        </div>

        {#if !fusion}<div class="heavy-rule"></div>{/if}
        {#key activeSummary.caseId}
          <div class="title-plate">
            <h1 title={activeSummary.title}>
              <span>{activeSummary.title}</span>
            </h1>
          </div>
        {/key}

        {#if fusion}
          <div class="case-context">
            {#if activeSummary.year}<span>{activeSummary.year}</span>{/if}
            <span>{(isEn ? CASE_SKINS : zhSkins)[effectiveStyle.caseSkin].shortLabel}</span>
            <span>{tr('档案架', 'SHELF')} {String(stageInfo.selectedShelf + 1).padStart(2, '0')} / {String(Math.max(1, stageInfo.shelfCount)).padStart(2, '0')}</span>
          </div>
          <dl class="case-stats">
            <div><dt>{tr('数量', 'ITEMS')}</dt><dd>{activeSummary.itemCount}</dd></div>
            <div><dt>{tr('精选', 'PICKED')}</dt><dd>{activeSummary.pickedCount}</dd></div>
            <div>
              <dt>{tr('状态', 'STATUS')}</dt>
              <dd class="availability" class:offline={!activeSummary.online}>{activeSummary.online ? tr('在线', 'Online') : tr('离线', 'Offline')}</dd>
            </div>
          </dl>
        {:else}
          <div class="sub-line">
            <span>
              {activeSummary.year ? `${activeSummary.year} / ` : ''}{String(activeSummary.itemCount).padStart(2, '0')} {tr('项 /', 'ITEMS /')}
              {activeSummary.pickedCount} {tr('项精选 /', 'PICKED /')} {activeSummary.online ? tr('在线','ONLINE') : tr('离线','OFFLINE')}
            </span>
          </div>

          <div class="profile-bar">
            <span>{tr('档案信息', 'PROFILE')}</span>
            <span>{activeSummary.archiveNo}</span>
          </div>

          <dl class="profile-grid">
            <dt>{tr('类型', 'KIND')}</dt><dd>{activeNode?.kindLabel}</dd>
            <dt>{tr('状态', 'STATUS')}</dt><dd>{activeSummary.online ? tr('在线','ONLINE') : tr('离线','OFFLINE')}</dd>
            <dt>{tr('外壳', 'SKIN')}</dt><dd>{(isEn ? CASE_SKINS : zhSkins)[effectiveStyle.caseSkin].shortLabel}</dd>
            <dt>{tr('档案架', 'SHELF')}</dt><dd>{String(stageInfo.selectedShelf + 1).padStart(2, '0')} / {String(Math.max(1, stageInfo.shelfCount)).padStart(2, '0')}</dd>
            <dt>{tr('数量', 'ITEMS')}</dt><dd>{activeSummary.itemCount}</dd>
            <dt>{tr('精选', 'PICKED')}</dt><dd>{activeSummary.pickedCount}</dd>
          </dl>
        {/if}

          <div class="dossier-scroll" bind:this={dossierScrollEl}>
            {#if loadingDetail}
              <p class="case-sub">{tr('正在载入档案…', 'Loading case…')}</p>
            {:else if selectedDetail && selectedDetail.summary.caseId === activeSummary.caseId}
              {#if selectedDetail.audioSlices.length > 0}
                <section>
                  <div class="sec-head">
                    <span>{tr('音轨 (', 'AUDIO TRACKS (')}{selectedDetail.audioSlices.length})</span>
                    {#if onEnqueueCaseAudio}
                      <button
                        type="button"
                        class="sec-q-btn"
                        onclick={() => onEnqueueCaseAudio?.(activeSummary.caseId)}
                        title={tr('将全部音轨追加到播放队列', 'Add all tracks to the queue')}
                      >
                        {tr('入队', 'Queue')}
                      </button>
                    {/if}
                  </div>
                  <div class="entry-list">
                    {#each selectedDetail.audioSlices as slice, idx (slice.itemId)}
                      {@const isActive = slice.itemId === activeAudioItemId}
                      {@const trackNo = String(slice.trackNo || idx + 1).padStart(2, '0')}
                      {@const title = slice.title || filenameOnly(slice.assetPath)}
                      <div class="entry-row-wrap" class:is-active={isActive}>
                        <button
                          type="button"
                          class="entry-row"
                          class:is-active={isActive}
                          title={fusion ? title : undefined}
                          onclick={() => playCaseContextual(activeSummary.caseId, idx)}
                        >
                          <span class="eno">{trackNo}</span>
                          <span class="etitle">{fusion ? trackLabel(title, activeSummary.title, trackNo) : title}</span>
                          <span class="emeta">{isActive ? (audioPlaying ? tr('播放中', 'LIVE') : tr('已暂停','PAUSED')) : tr('播放', 'PLAY')}</span>
                        </button>
                        {#if onEnqueueCaseAudio}
                          <button
                            type="button"
                            class="row-q-btn"
                            title={tr('追加到播放队列', 'Add to queue')}
                            aria-label={tr('追加音轨到播放队列', 'Add track to queue')}
                            onclick={() => onEnqueueCaseAudio?.(activeSummary.caseId, idx)}
                          >
                            {tr('入队', 'Queue')}
                          </button>
                        {/if}
                      </div>
                    {/each}
                  </div>
                </section>
              {/if}

              {#if selectedDetail.visualItems.length > 0}
                <section>
                  <div class="sec-head">
                    <span>{tr('影像 (', 'IMAGES & VIDEO (')}{selectedDetail.visualItems.length})</span>
                  </div>
                  <div class="visual-grid">
                    {#each selectedDetail.visualItems.slice(0, visualLimit) as vitem, vidx (vitem.itemId)}
                      <button
                        type="button"
                        class="visual-tile"
                        class:is-offline={!vitem.online}
                        title={vitem.title}
                        onclick={() => {
                          if (vitem.kind === 'video') {
                            onOpenVideoItem?.(activeSummary.caseId, vitem.itemId)
                          } else {
                            onOpenVisualItem?.(activeSummary.caseId, vidx, vitem.itemId, visibleCases)
                          }
                        }}
                      >
                        {#if (vitem.thumbUrl && !failedThumbs[vitem.thumbUrl]) || (vitem.kind === 'photo' && vitem.online && vitem.url)}
                          {@const imgUrl = vitem.thumbUrl && !failedThumbs[vitem.thumbUrl] ? vitem.thumbUrl : vitem.url}
                          <img
                            src={imgUrl}
                            alt={vitem.title}
                            loading="lazy"
                            decoding="async"
                            onerror={() => { failedThumbs = { ...failedThumbs, [imgUrl]: true } }}
                          />
                        {:else}
                          <div class="cover-placeholder">
                            <small>{vitem.kind === 'video' ? tr('视频','MV') : tr('照片','PIC')}</small>
                          </div>
                        {/if}
                        {#if vitem.kind === 'video'}
                          <span class="cover-badge accent">{tr('视频', 'MV')}</span>
                        {:else if !vitem.online}
                          <span class="cover-badge">{tr('离线', 'OFF')}</span>
                        {/if}
                      </button>
                    {/each}
                  </div>
                  {#if visualLimit < selectedDetail.visualItems.length}
                    <div class="visual-sentinel" bind:this={visualSentinelEl}>
                      <button
                        type="button"
                        class="load-more-btn"
                        onclick={() =>
                          (visualLimit = Math.min(
                            selectedDetail.visualItems.length,
                            visualLimit + VISUAL_BATCH
                          ))}
                      >
                        {tr('加载更多 (', 'LOAD MORE (')}{visualLimit} / {selectedDetail.visualItems.length})
                      </button>
                    </div>
                  {/if}
                </section>
              {/if}
            {:else}
              <p class="case-sub">{tr('选择档案以查看内容。', 'Select a case to view its contents.')}</p>
            {/if}
          </div>

          <div class="dossier-actions" class:has-stat={Boolean(onStatInTerminal)}>
            {#if selectedDetail && selectedDetail.audioSlices.length > 0 && selectedDetail.visualItems.some((v) => v.kind === 'photo' && v.online) && onStartSlideshow}
              <button
                type="button"
                class="btn-primary"
                onclick={() => onStartSlideshow?.(activeSummary.caseId)}
              >
                {tr('▶ 配乐放映', '▶ SLIDESHOW + OST')}
              </button>
            {:else if selectedDetail && selectedDetail.audioSlices.length > 0 && onPlayCaseAudio}
              <button
                type="button"
                class="btn-primary"
                onclick={() => playCaseContextual(activeSummary.caseId, 0)}
              >
                {tr('▶ 播放专辑', '▶ PLAY ALBUM')}
              </button>
            {:else if selectedDetail && firstOnlineVisual && (onOpenVisualItem || onOpenVideoItem)}
              {@const firstVisual = firstOnlineVisual}
              <button
                type="button"
                class="btn-primary"
                onclick={() => void activateCase(activeSummary.caseId)}
              >
                {firstVisual.kind === 'video'
                  ? tr('▶ 播放视频', '▶ PLAY VIDEO')
                  : `${tr('查看照片', 'OPEN VIEWER')} (${selectedDetail.visualItems.length})`}
              </button>
            {:else}
              <button type="button" class="btn-primary" onclick={(event) => { stepSelection(1); returnPointerFocus(event) }}>
                {tr('下一个档案 →', 'NEXT CASE →')}
              </button>
            {/if}

            <button
              type="button"
              class="btn-outline"
              class:active={inspecting && layout === 'room'}
              onclick={handleInspectToggle}
            >
              <span>{inspecting && layout === 'room' ? tr('放回档案', 'RETURN CASE') : tr('检视档案', 'INSPECT CASE')}</span>
              <span class="arrow">↗</span>
            </button>

            {#if onStatInTerminal}
              <button
                type="button"
                class="btn-stat"
                title={tr('在控制终端查看档案信息', 'Open in AARE // CTL terminal (stat)')}
                aria-label={tr('在控制终端查看档案信息', 'Inspect record in control terminal')}
                onclick={() => onStatInTerminal?.(activeSummary.archiveNo)}
              >
                &gt;_
              </button>
            {/if}
          </div>
      {:else}
        <div class="empty-dossier">
          {#if cases.length}
            {tr('试试其他关键词或媒体类型', 'Try a different keyword or media type')}
          {:else}
            {tr('暂无档案', 'NO CASES')}<br />{tr('添加媒体目录以建立索引', 'ADD A MEDIA FOLDER TO INDEX')}
          {/if}
        </div>
      {/if}
    </aside>
  </div>

  <!-- P01 38DP SINGLE-ROW STATUS FOOTER -->
  <footer class="archive-footer">
    <div class="status-line">
      <div class="s-left">
        <span class="dash"></span>
        <span>
          {#if layout === 'room'}
            {#if inspecting && isolatedPart !== null}
              {tr('← → 换部件 · ↑ ↓ 换档案 · 拖动旋转 · Esc 全部', '← → Parts · ↑ ↓ Cases · Drag to rotate · Esc All parts')}
            {:else if inspecting}
              {tr('拖动旋转 · 0 复位 · Enter 打开 · Esc 返回', 'Drag to rotate · 0 Reset · Enter Open · Esc Return')}
            {:else}
              {tr('滚轮浏览 · ← → 换架 · Enter 检视 · WASD 平移', 'Wheel Browse · ← → Shelf · Enter Inspect · WASD Pan')}
            {/if}
          {:else}
            {tr('方向键选择 · 双击或 Enter 打开', 'Arrow keys Select · Double-click or Enter Open')}
          {/if}
        </span>
        <div class="step-pair">
          <button type="button" title={tr('上一个档案（↑）', 'Previous case (up)')} aria-label={tr('上一个档案', 'Previous case')} onclick={(event) => { stepSelection(-1); returnPointerFocus(event) }}>↑</button>
          <button type="button" title={tr('下一个档案（↓）', 'Next case (down)')} aria-label={tr('下一个档案', 'Next case')} onclick={(event) => { stepSelection(1); returnPointerFocus(event) }}>↓</button>
        </div>
      </div>

      <div class="s-right">
        <span aria-live="polite">{visibleCases.length !== stats.totalCases ? visibleCases.length + ' / ' : ''}{stats.totalCases} {tr('个档案 ·', 'CASES ·')} {stats.totalPicked} {tr('精选', 'PICKED')}</span>
        {#if showFooterThemeSwitch}
          <div class="mode-switch">
            <button
              type="button"
              class:active={effectiveStyle.theme === 'light'}
              onclick={() => updateStyle({ theme: 'light' })}
            >
              <i class="sq-ind"></i>{tr('浅色', 'LIGHT')}
            </button>
            <button
              type="button"
              class:active={effectiveStyle.theme === 'dark'}
              onclick={() => updateStyle({ theme: 'dark' })}
            >
              <i class="sq-ind"></i>{tr('深色', 'DARK')}
            </button>
          </div>
        {/if}
        <b>AARE ARCHIVE</b>
      </div>
    </div>
  </footer>
</div>
