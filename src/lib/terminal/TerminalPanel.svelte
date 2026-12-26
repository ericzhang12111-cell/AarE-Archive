<script lang="ts">
  import { onMount, tick } from 'svelte'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import {
    createStage1BootLines,
    executeStage1Command,
    localizeLine,
    termName,
    type TerminalContext,
    type TerminalLayout,
    type TerminalScene,
    type TermOutputLine
  } from './terminalCommands.ts'
  import {
    BG_COLOR_PRESETS,
    FG_COLOR_PRESETS,
    TERMINAL_DISPLAY_FORMATS,
    computeTerminalThemeVars,
    contrastInkFor,
    hexToRgb,
    hsvToRgb,
    isValidDisplayFormat,
    normalizeHex,
    rgbToHex,
    rgbToHsv,
    type TerminalDisplayFormat,
    type TerminalGlassMode
  } from './terminalTheme.ts'
  import type { StudioPresetId } from '../style/types.ts'

  type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
  type PickerTarget = 'bg' | 'fg'

  interface HistoryBlock {
    id: number
    command?: string
    timestamp: string
    surfaceTag: string
    lines: TermOutputLine[]
  }

  interface PersistedTerminalUi {
    open: boolean
    glassMode: TerminalGlassMode
    displayFormat: TerminalDisplayFormat
    customBg: string | null
    customFg: string | null
    bgAlpha: number | null
    panelPos: { x: number; y: number }
    panelSize: { w: number; h: number }
    dockPos: { x: number; y: number }
  }

  interface Props {
    locale?: AppLocale
    context: TerminalContext
    open: boolean
    onToggleOpen: (next: boolean) => void
    onSelectCase: (caseId: string, inspect: boolean) => void
    onSwitchScene: (next: TerminalScene) => void
    onSwitchLayout: (next: TerminalLayout) => void
    onSwitchBrowseMode: (next: 'items' | 'groups') => void
    onSwitchTheme: (next: 'light' | 'dark') => void
    onSwitchStudioPreset?: (next: Exclude<StudioPresetId, 'custom'>) => void
    onAudioAction?: (action: 'play' | 'pause' | 'toggle' | 'next' | 'prev') => void
    onPlayCase?: (caseId: string) => void
    onSetVolume?: (vol: number) => void
    onSetMuted?: (muted: boolean) => void
    onToggleMute?: () => void
    onTriggerScan?: () => void
    onRectChange?: (rect: { open: boolean; x: number; w: number }) => void
    externalCommand?: { seq: number; cmd: string } | null
  }

  const STORAGE_KEY = 'rhine.stage1.terminal.v2'
  const MIN_PANEL_W = 240
  const MIN_PANEL_H = 160
  const VIEWPORT_MARGIN = 8
  const POPOVER_W = 246
  const POPOVER_H = 316
  const DEFAULT_PANEL_POS = { x: 20, y: 112 }
  const DEFAULT_PANEL_SIZE = { w: 540, h: 446 }
  const DEFAULT_DOCK_POS = { x: 20, y: 540 }

  function loadPersistedUi(): Partial<PersistedTerminalUi> {
    if (typeof localStorage === 'undefined') return {}
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return {}
      return JSON.parse(raw) as Partial<PersistedTerminalUi>
    } catch {
      return {}
    }
  }

  const initialPersisted = loadPersistedUi()
  const initialGlass: TerminalGlassMode = initialPersisted.glassMode === 'frost' ? 'frost' : 'smoked'
  const initialFormat: TerminalDisplayFormat = isValidDisplayFormat(initialPersisted.displayFormat)
    ? initialPersisted.displayFormat
    : 'editorial'
  const initialCustomBg = typeof initialPersisted.customBg === 'string' ? normalizeHex(initialPersisted.customBg) : null
  const initialCustomFg = typeof initialPersisted.customFg === 'string' ? normalizeHex(initialPersisted.customFg) : null
  const initialBgAlpha =
    typeof initialPersisted.bgAlpha === 'number' && Number.isFinite(initialPersisted.bgAlpha)
      ? Math.max(0.35, Math.min(1, initialPersisted.bgAlpha))
      : null

  let {
    locale = 'zh',
    context,
    open,
    onToggleOpen,
    onSelectCase,
    onSwitchScene,
    onSwitchLayout,
    onSwitchBrowseMode,
    onSwitchTheme,
    onSwitchStudioPreset,
    onAudioAction,
    onPlayCase,
    onSetVolume,
    onSetMuted,
    onToggleMute,
    onTriggerScan,
    onRectChange,
    externalCommand = null
  }: Props = $props()

  const tr = (zh: string, en: string) => locale === 'zh' ? zh : en
  const activeSurface = $derived(termName(context.scene === 'archive' ? context.archiveLayout : context.scene, locale))
  const formatName = (id: TerminalDisplayFormat) => locale === 'en'
    ? id === 'editorial' ? 'LEDGER' : id === 'classic' ? 'TTY' : id.toUpperCase()
    : termName(id)

  let glassMode = $state<TerminalGlassMode>(initialGlass)
  let displayFormat = $state<TerminalDisplayFormat>(initialFormat)
  let customBg = $state<string | null>(initialCustomBg)
  let customFg = $state<string | null>(initialCustomFg)
  let bgAlpha = $state<number | null>(initialBgAlpha)

  let activePicker = $state<PickerTarget | null>(null)
  let pickerPos = $state({ x: 200, y: 160 })
  let pickerHue = $state(0)
  let pickerSat = $state(0)
  let pickerVal = $state(0.15)
  let hexDraft = $state('#141513')

  let commandInput = $state<string>('')
  let cmdHistory = $state<string[]>([])
  let histCursor = $state<number>(-1)
  let blocks = $state<HistoryBlock[]>([])
  let nextBlockId = 1
  let lastExtSeq = 0
  let initialized = false

  let hostEl = $state<HTMLDivElement | null>(null)
  let popoverEl = $state<HTMLDivElement | null>(null)
  let termBodyEl = $state<HTMLDivElement | null>(null)
  let inputEl = $state<HTMLInputElement | null>(null)

  function isFinitePt(p: unknown, aKey: string, bKey: string): p is Record<string, number> {
    if (!p || typeof p !== 'object') return false
    const rec = p as Record<string, unknown>
    return typeof rec[aKey] === 'number' && Number.isFinite(rec[aKey]) && typeof rec[bKey] === 'number' && Number.isFinite(rec[bKey])
  }

  let panelPos = $state(isFinitePt(initialPersisted.panelPos, 'x', 'y') ? { x: initialPersisted.panelPos.x, y: initialPersisted.panelPos.y } : { ...DEFAULT_PANEL_POS })
  let panelSize = $state(isFinitePt(initialPersisted.panelSize, 'w', 'h') ? { w: initialPersisted.panelSize.w, h: initialPersisted.panelSize.h } : { ...DEFAULT_PANEL_SIZE })
  let dockPos = $state(isFinitePt(initialPersisted.dockPos, 'x', 'y') ? { x: initialPersisted.dockPos.x, y: initialPersisted.dockPos.y } : { ...DEFAULT_DOCK_POS })
  let saveUiTimer = 0
  const MAX_BLOCKS = 150
  const MAX_CMD_HISTORY = 100
  let isDraggingPanel = $state(false)
  let isDraggingDock = $state(false)
  let isResizing = $state(false)

  const themeVars = $derived(
    computeTerminalThemeVars({
      glassMode,
      customBg,
      customFg,
      bgAlpha: bgAlpha ?? undefined
    })
  )

  const fgOrbInk = $derived(contrastInkFor(themeVars.fgHex))
  const pureHueHex = $derived.by(() => {
    const { r, g, b } = hsvToRgb(pickerHue, 1, 1)
    return rgbToHex(r, g, b)
  })
  const pickerPresets = $derived(activePicker === 'bg' ? BG_COLOR_PRESETS : FG_COLOR_PRESETS)

  function savePersistedUi(immediate = true) {
    if (!initialized || typeof localStorage === 'undefined') return
    const flush = () => {
      saveUiTimer = 0
      try {
        const payload: PersistedTerminalUi = {
          open,
          glassMode,
          displayFormat,
          customBg,
          customFg,
          bgAlpha,
          panelPos,
          panelSize,
          dockPos
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
      } catch {
        // ignore quota failures
      }
    }
    window.clearTimeout(saveUiTimer)
    if (immediate) {
      flush()
    } else {
      saveUiTimer = window.setTimeout(flush, 180)
    }
  }

  function nowShort(): string {
    return new Date().toTimeString().slice(0, 5)
  }

  function makeInitialBlocks(ctx: TerminalContext): HistoryBlock[] {
    const bootBlock: HistoryBlock = {
      id: nextBlockId++,
      timestamp: nowShort(),
      surfaceTag: 'BOOT',
      lines: createStage1BootLines(ctx)
    }
    const initLs = executeStage1Command('ls', ctx)
    const lsBlock: HistoryBlock = {
      id: nextBlockId++,
      command: 'ls',
      timestamp: nowShort(),
      surfaceTag: ctx.scene.toUpperCase(),
      lines: initLs.lines.slice(0, 7)
    }
    return [bootBlock, lsBlock]
  }

  function hostBounds(): { w: number; h: number } {
    const rect = hostEl?.getBoundingClientRect()
    return {
      w: rect && rect.width > 120 ? rect.width : 1280,
      h: rect && rect.height > 120 ? rect.height : 800
    }
  }

  function clampGeometry() {
    const { w: hw, h: hh } = hostBounds()
    const maxW = Math.max(MIN_PANEL_W, hw - VIEWPORT_MARGIN * 2)
    const maxH = Math.max(MIN_PANEL_H, hh - VIEWPORT_MARGIN * 2)
    const w = Math.max(MIN_PANEL_W, Math.min(maxW, panelSize.w))
    const h = Math.max(MIN_PANEL_H, Math.min(maxH, panelSize.h))
    panelSize = { w, h }

    panelPos = {
      x: Math.max(VIEWPORT_MARGIN, Math.min(hw - w - VIEWPORT_MARGIN, panelPos.x)),
      y: Math.max(VIEWPORT_MARGIN, Math.min(hh - h - VIEWPORT_MARGIN, panelPos.y))
    }
    dockPos = {
      x: Math.max(VIEWPORT_MARGIN, Math.min(hw - 112, dockPos.x)),
      y: Math.max(VIEWPORT_MARGIN, Math.min(Math.max(VIEWPORT_MARGIN, hh - 44), dockPos.y))
    }
  }

  function syncPickerFromHex(hex: string) {
    const norm = normalizeHex(hex) ?? '#141513'
    const { r, g, b } = hexToRgb(norm)
    const hsv = rgbToHsv(r, g, b)
    if (hsv.s > 0.01) {
      pickerHue = hsv.h
    }
    pickerSat = hsv.s
    pickerVal = hsv.v
    hexDraft = norm
  }

  function applyPickerHex(hex: string, syncHsv = false) {
    const norm = normalizeHex(hex)
    if (!norm || !activePicker) return
    if (activePicker === 'bg') {
      customBg = norm
    } else {
      customFg = norm
    }
    hexDraft = norm
    if (syncHsv) {
      syncPickerFromHex(norm)
    }
    savePersistedUi()
  }

  function applyHsvToTarget(h: number, s: number, v: number) {
    pickerHue = h
    pickerSat = s
    pickerVal = v
    const { r, g, b } = hsvToRgb(h, s, v)
    const hex = rgbToHex(r, g, b)
    const norm = normalizeHex(hex)
    if (!norm || !activePicker) return
    if (activePicker === 'bg') customBg = norm
    else customFg = norm
    hexDraft = norm
    savePersistedUi(false)
  }

  function toggleColorPicker(target: PickerTarget, e: MouseEvent) {
    e.stopPropagation()
    if (activePicker === target) {
      activePicker = null
      return
    }
    activePicker = target
    const activeHex = target === 'bg' ? themeVars.bgHex : themeVars.fgHex
    syncPickerFromHex(activeHex)

    const hostRect = hostEl?.getBoundingClientRect()
    const btnRect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const { w: hw, h: hh } = hostBounds()
    const relX = hostRect ? btnRect.right - hostRect.left - POPOVER_W : panelPos.x + panelSize.w - POPOVER_W
    const relY = hostRect ? btnRect.bottom - hostRect.top + 8 : panelPos.y + 44
    pickerPos = {
      x: Math.max(VIEWPORT_MARGIN, Math.min(hw - POPOVER_W - VIEWPORT_MARGIN, relX)),
      y: Math.max(VIEWPORT_MARGIN, Math.min(hh - POPOVER_H - VIEWPORT_MARGIN, relY))
    }
  }

  function resetCurrentPickerColor() {
    if (activePicker === 'bg') {
      customBg = null
      bgAlpha = null
      syncPickerFromHex(glassMode === 'frost' ? '#f4f3ee' : '#141513')
    } else if (activePicker === 'fg') {
      customFg = null
      syncPickerFromHex(glassMode === 'frost' ? '#20221d' : '#eeede7')
    }
    savePersistedUi()
  }

  function onSvPadPointerDown(e: PointerEvent) {
    e.stopPropagation()
    const pad = e.currentTarget as HTMLElement
    pad.setPointerCapture(e.pointerId)

    const updateFromClient = (clientX: number, clientY: number) => {
      const rect = pad.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height))
      applyHsvToTarget(pickerHue, s, v)
    }

    updateFromClient(e.clientX, e.clientY)

    const onMove = (ev: PointerEvent) => updateFromClient(ev.clientX, ev.clientY)
    const onUp = (ev: PointerEvent) => {
      try {
        pad.releasePointerCapture(ev.pointerId)
      } catch {
        // ignore if not captured
      }
      pad.removeEventListener('pointermove', onMove)
      pad.removeEventListener('pointerup', onUp)
      pad.removeEventListener('pointercancel', onUp)
      savePersistedUi()
    }
    pad.addEventListener('pointermove', onMove)
    pad.addEventListener('pointerup', onUp)
    pad.addEventListener('pointercancel', onUp)
  }

  async function scrollToBottom() {
    await tick()
    if (termBodyEl) {
      termBodyEl.scrollTop = termBodyEl.scrollHeight
    }
  }

  function runCmd(raw: string) {
    const trimmed = raw.trim()
    if (!trimmed) return

    cmdHistory = [...cmdHistory.slice(-(MAX_CMD_HISTORY - 1)), trimmed]
    histCursor = -1
    commandInput = ''

    const outcome = executeStage1Command(trimmed, context)

    if (outcome.clearBuffer) {
      blocks = []
      return
    }

    if (outcome.resetLayout) {
      panelPos = { ...DEFAULT_PANEL_POS }
      panelSize = { ...DEFAULT_PANEL_SIZE }
      dockPos = { ...DEFAULT_DOCK_POS }
      clampGeometry()
      savePersistedUi()
    }

    if (outcome.switchDisplayFormat) {
      displayFormat = outcome.switchDisplayFormat
      savePersistedUi()
    }

    if (outcome.switchScene) onSwitchScene(outcome.switchScene)
    if (outcome.switchLayout) onSwitchLayout(outcome.switchLayout)
    if (outcome.switchBrowseMode) onSwitchBrowseMode(outcome.switchBrowseMode)
    if (outcome.switchTheme) onSwitchTheme(outcome.switchTheme)
    if (outcome.switchStudioPreset) onSwitchStudioPreset?.(outcome.switchStudioPreset)
    if (outcome.playCaseId) {
      onPlayCase?.(outcome.playCaseId)
    } else if (outcome.audioAction) {
      onAudioAction?.(outcome.audioAction)
    }
    if (outcome.setVolume !== undefined) onSetVolume?.(outcome.setVolume)
    if (outcome.setMuted !== undefined) onSetMuted?.(outcome.setMuted)
    else if (outcome.toggleMute) onToggleMute?.()
    if (outcome.triggerScan) onTriggerScan?.()
    if (
      outcome.selectCaseId &&
      outcome.selectCaseId !== outcome.playCaseId &&
      (outcome.inspectCase || outcome.selectCaseId !== context.selectedCase?.caseId)
    ) {
      onSelectCase(outcome.selectCaseId, Boolean(outcome.inspectCase))
    }

    const activeTag = (
      outcome.switchLayout ??
      (outcome.switchScene === 'composer' ? 'library' : outcome.switchScene) ??
      (context.scene === 'archive' ? context.archiveLayout : context.scene)
    ).toUpperCase()

    blocks = [
      ...blocks.slice(-(MAX_BLOCKS - 1)),
      {
        id: nextBlockId++,
        command: trimmed,
        timestamp: nowShort(),
        surfaceTag: activeTag,
        lines: outcome.lines
      }
    ]
    void scrollToBottom()
  }

  function onPromptKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowUp') {
      if (cmdHistory.length === 0) return
      e.preventDefault()
      const next = histCursor === -1 ? cmdHistory.length - 1 : Math.max(0, histCursor - 1)
      histCursor = next
      commandInput = cmdHistory[next]
    } else if (e.key === 'ArrowDown') {
      if (histCursor === -1) return
      e.preventDefault()
      if (histCursor >= cmdHistory.length - 1) {
        histCursor = -1
        commandInput = ''
      } else {
        histCursor += 1
        commandInput = cmdHistory[histCursor]
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (activePicker) {
        activePicker = null
      } else {
        minimizePanel()
      }
    }
  }

  function focusCaseFromLine(caseId: string | undefined) {
    if (!caseId) return
    onSelectCase(caseId, false)
  }

  function onHeaderPointerDown(e: PointerEvent) {
    if ((e.target as HTMLElement).closest('button, select, input, label, .color-popover')) return
    activePicker = null
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    isDraggingPanel = true

    const startX = e.clientX
    const startY = e.clientY
    const originX = panelPos.x
    const originY = panelPos.y

    const onMove = (ev: PointerEvent) => {
      const { w: hw, h: hh } = hostBounds()
      panelPos = {
        x: Math.max(VIEWPORT_MARGIN, Math.min(hw - panelSize.w - VIEWPORT_MARGIN, originX + (ev.clientX - startX))),
        y: Math.max(VIEWPORT_MARGIN, Math.min(hh - panelSize.h - VIEWPORT_MARGIN, originY + (ev.clientY - startY)))
      }
      savePersistedUi(false)
    }

    const onUp = (ev: PointerEvent) => {
      isDraggingPanel = false
      try {
        target.releasePointerCapture(ev.pointerId)
      } catch {
        // ignore if not captured
      }
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onUp)
      target.removeEventListener('pointercancel', onUp)
      savePersistedUi()
    }

    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onUp)
    target.addEventListener('pointercancel', onUp)
  }

  function onResizePointerDown(e: PointerEvent, dir: ResizeDir) {
    e.stopPropagation()
    activePicker = null
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    isResizing = true

    const startX = e.clientX
    const startY = e.clientY
    const originX = panelPos.x
    const originY = panelPos.y
    const originW = panelSize.w
    const originH = panelSize.h
    const originRight = originX + originW
    const originBottom = originY + originH

    const onMove = (ev: PointerEvent) => {
      const { w: hw, h: hh } = hostBounds()
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY

      let x = originX
      let y = originY
      let w = originW
      let h = originH

      if (dir.includes('e')) {
        const maxW = Math.max(MIN_PANEL_W, hw - VIEWPORT_MARGIN - originX)
        w = Math.max(MIN_PANEL_W, Math.min(maxW, originW + dx))
      } else if (dir.includes('w')) {
        const minX = VIEWPORT_MARGIN
        const maxX = originRight - MIN_PANEL_W
        x = Math.max(minX, Math.min(maxX, originX + dx))
        w = originRight - x
      }

      if (dir.includes('s')) {
        const maxH = Math.max(MIN_PANEL_H, hh - VIEWPORT_MARGIN - originY)
        h = Math.max(MIN_PANEL_H, Math.min(maxH, originH + dy))
      } else if (dir.includes('n')) {
        const minY = VIEWPORT_MARGIN
        const maxY = originBottom - MIN_PANEL_H
        y = Math.max(minY, Math.min(maxY, originY + dy))
        h = originBottom - y
      }

      panelPos = { x, y }
      panelSize = { w, h }
      savePersistedUi(false)
    }

    const onUp = (ev: PointerEvent) => {
      isResizing = false
      try {
        target.releasePointerCapture(ev.pointerId)
      } catch {
        // ignore if not captured
      }
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onUp)
      target.removeEventListener('pointercancel', onUp)
      savePersistedUi()
    }

    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onUp)
    target.addEventListener('pointercancel', onUp)
  }

  function onDockPointerDown(e: PointerEvent) {
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    isDraggingDock = true

    const startX = e.clientX
    const startY = e.clientY
    const originX = dockPos.x
    const originY = dockPos.y
    let dragged = false

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!dragged && Math.hypot(dx, dy) >= 5) dragged = true
      if (!dragged) return
      const { w: hw, h: hh } = hostBounds()
      dockPos = {
        x: Math.max(VIEWPORT_MARGIN, Math.min(hw - 112, originX + dx)),
        y: Math.max(VIEWPORT_MARGIN, Math.min(Math.max(VIEWPORT_MARGIN, hh - 44), originY + dy))
      }
    }

    const onUp = (ev: PointerEvent) => {
      isDraggingDock = false
      try {
        target.releasePointerCapture(ev.pointerId)
      } catch {
        // ignore if not captured
      }
      target.removeEventListener('pointermove', onMove)
      target.removeEventListener('pointerup', onUp)
      target.removeEventListener('pointercancel', onUp)

      if (!dragged) {
        clampGeometry()
        onToggleOpen(true)
        void scrollToBottom().then(() => inputEl?.focus())
      }
      savePersistedUi()
    }

    target.addEventListener('pointermove', onMove)
    target.addEventListener('pointerup', onUp)
    target.addEventListener('pointercancel', onUp)
  }

  function minimizePanel() {
    activePicker = null
    clampGeometry()
    onToggleOpen(false)
    savePersistedUi()
  }

  function onWindowPointerDown(e: PointerEvent) {
    if (!activePicker) return
    const target = e.target as HTMLElement | null
    if (!target) return
    if (popoverEl?.contains(target) || target.closest('.color-orb')) return
    activePicker = null
  }

  function onWindowKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && activePicker) {
      e.stopPropagation()
      activePicker = null
    }
  }

  $effect(() => {
    onRectChange?.({ open, x: panelPos.x, w: panelSize.w })
  })

  $effect(() => {
    void open
    savePersistedUi(true)
  })

  $effect(() => {
    if (externalCommand && externalCommand.seq !== lastExtSeq) {
      lastExtSeq = externalCommand.seq
      runCmd(externalCommand.cmd)
    }
  })

  // Refresh boot block once real cases finish loading from SQLite on startup
  let prevBootCaseCount = -1
  $effect(() => {
    const count = context.cases.length
    if (initialized && prevBootCaseCount === 0 && count > 0) {
      prevBootCaseCount = count
      blocks = makeInitialBlocks(context)
    }
  })

  onMount(() => {
    prevBootCaseCount = context.cases.length
    blocks = makeInitialBlocks(context)
    clampGeometry()
    initialized = true
    if (initialPersisted.open) {
      onToggleOpen(true)
    }

    let ro: ResizeObserver | null = null
    if (hostEl) {
      ro = new ResizeObserver(() => clampGeometry())
      ro.observe(hostEl)
    }
    return () => {
      ro?.disconnect()
      if (saveUiTimer) {
        window.clearTimeout(saveUiTimer)
        savePersistedUi(true)
      }
    }
  })
</script>

<svelte:window onpointerdown={onWindowPointerDown} onkeydown={onWindowKeyDown} />

<div
  class="term-host"
  class:frost={glassMode === 'frost'}
  style={themeVars.styleString}
  bind:this={hostEl}
>
  {#if open}
    <section
      class="term-window fmt-{displayFormat}"
      class:dragging={isDraggingPanel}
      class:resizing={isResizing}
      class:is-narrow={panelSize.w < 460}
      class:is-ultra-narrow={panelSize.w < 410}
      class:is-tiny-w={panelSize.w < 350}
      class:is-short-h={panelSize.h < 220}
      style="transform: translate3d({panelPos.x}px, {panelPos.y}px, 0); width: {panelSize.w}px; height: {panelSize.h}px;"
      aria-label={tr('AarE 浮动控制终端', 'AarE floating control terminal')}
    >
      <header
        class="term-chrome"
        role="presentation"
        onpointerdown={onHeaderPointerDown}
      >
        <div class="chrome-left">
          <span class="sig-sq" aria-hidden="true"></span>
          <span class="chrome-title">AARE // {tr('终端', 'CTL')}</span>
          <span class="grip-dots" aria-hidden="true">⋮⋮</span>
          <span class="surface-tag">
            {activeSurface}
          </span>
        </div>

        <div class="chrome-right">
          <select
            class="format-select"
            aria-label={tr('终端显示格式', 'Terminal display format')}
            title={tr('切换终端显示格式', 'Change display format')}
            value={displayFormat}
            onchange={(e) => {
              const next = (e.currentTarget as HTMLSelectElement).value
              if (isValidDisplayFormat(next)) {
                displayFormat = next
                savePersistedUi()
              }
            }}
          >
            {#each TERMINAL_DISPLAY_FORMATS as fmt (fmt.id)}
              <option value={fmt.id}>{formatName(fmt.id)}</option>
            {/each}
          </select>

          <div class="color-orbs" role="group" aria-label={tr('自定义终端颜色', 'Terminal colors')}>
            <button
              type="button"
              class="color-orb orb-bg"
              class:active={activePicker === 'bg'}
              style="background: {themeVars.bgHex};"
              title="{tr('自定义背景颜色', 'Background color')} ({themeVars.bgHex.toUpperCase()})"
              aria-label={tr('自定义背景颜色', 'Background color')}
              onclick={(e) => toggleColorPicker('bg', e)}
            ></button>
            <button
              type="button"
              class="color-orb orb-fg"
              class:active={activePicker === 'fg'}
              style="background: {themeVars.fgHex}; color: {fgOrbInk};"
              title="{tr('自定义文字颜色', 'Text color')} ({themeVars.fgHex.toUpperCase()})"
              aria-label={tr('自定义文字颜色', 'Text color')}
              onclick={(e) => toggleColorPicker('fg', e)}
            >
              <span>A</span>
            </button>
          </div>

          <div class="glass-seg" role="group" aria-label={tr('终端玻璃样式', 'Terminal glass style')}>
            <button
              type="button"
              class:active={glassMode === 'smoked' && !customBg && !customFg}
              onclick={() => {
                glassMode = 'smoked'
                customBg = null
                customFg = null
                bgAlpha = null
                activePicker = null
                savePersistedUi()
              }}
            >{tr('烟色', 'SMOKED')}</button>
            <button
              type="button"
              class:active={glassMode === 'frost' && !customBg && !customFg}
              onclick={() => {
                glassMode = 'frost'
                customBg = null
                customFg = null
                bgAlpha = null
                activePicker = null
                savePersistedUi()
              }}
            >{tr('磨砂', 'FROST')}</button>
          </div>

          <button
            type="button"
            class="min-btn"
            title={tr('收起终端', 'Minimize to floating icon') + ' (Esc / `)'}
            aria-label={tr('收起控制终端', 'Minimize control terminal')}
            onclick={minimizePanel}
          >−</button>
        </div>
      </header>

      <div class="term-body" bind:this={termBodyEl}>
        {#each blocks as blk, blkIdx (blk.id)}
          <div class="term-block">
            {#if blk.command !== undefined}
              {#if displayFormat === 'classic'}
                <div class="cmd-echo classic-echo">
                  <span class="classic-ps1">aare@terminal:~/{blk.surfaceTag.toLowerCase()}$</span>
                  <span class="cmd-text">{blk.command}</span>
                </div>
              {:else if displayFormat === 'compact'}
                <div class="cmd-echo compact-echo">
                  <span class="cm-time">[{blk.timestamp}]</span>
                  <span class="prompt-glyph">›</span>
                  <span class="cmd-text">{blk.command}</span>
                </div>
              {:else}
                {#if displayFormat !== 'minimal'}
                  <div class="cmd-meta">
                    <span class="cm-idx">[{String(blkIdx + 1).padStart(2, '0')}]</span>
                    <span class="cm-scope">AARE / {termName(blk.surfaceTag, locale)}</span>
                    <span class="dot-leader" aria-hidden="true"></span>
                    <span class="cm-time">{blk.timestamp}</span>
                  </div>
                {/if}
                <div class="cmd-echo">
                  <span class="prompt-glyph">›</span>
                  <span class="cmd-text">{blk.command}</span>
                </div>
              {/if}
            {/if}

            {#if displayFormat === 'table' && blk.lines.length > 1}
              <div class="tbl-head" aria-hidden="true">
                <span class="tbl-c-idx">#</span>
                <span class="tbl-c-left">{tr('档案 / 字段', 'CASE / FIELD')}</span>
                <span class="tbl-c-right">{tr('数值', 'VALUE')}</span>
              </div>
            {/if}

            <div class="out-lines">
              {#each blk.lines as rawLine, idx (`${blk.id}-${idx}`)}
                {@const line = localizeLine(rawLine, locale)}
                {@const isSel = Boolean(line.caseId && context.selectedCase?.caseId === line.caseId)}
                {@const rightText = isSel ? `${tr('已选中', 'FOCUSED')} · ${context.selectedCase?.archiveNo ?? ''}` : (line.right ?? '')}
                {#if line.caseId}
                  <button
                    type="button"
                    class="out-line clickable tone-{line.tone}"
                    class:focused={isSel}
                    class:alt-row={idx % 2 === 1}
                    onclick={() => focusCaseFromLine(line.caseId)}
                    ondblclick={() => line.caseId && onSelectCase(line.caseId, true)}
                  >
                    {#if line.index && displayFormat !== 'minimal'}
                      <span class="l-idx">{line.index}</span>
                    {/if}
                    <span class="l-left">{line.left}</span>
                    {#if line.right}
                      {#if displayFormat === 'editorial'}
                        <span class="dot-leader" aria-hidden="true"></span>
                      {/if}
                      {#if (line.redact || isSel) && displayFormat === 'editorial'}
                        <span class="l-redact">
                          {isSel ? `- ${rightText}` : line.right}
                        </span>
                      {:else if displayFormat === 'classic' && (line.redact || isSel)}
                        <span class="l-right classic-tag">[{rightText.replace(/^- /, '')}]</span>
                      {:else}
                        <span class="l-right">{isSel ? `- ${rightText}` : line.right}</span>
                      {/if}
                    {/if}
                  </button>
                {:else}
                  <div class="out-line tone-{line.tone}" class:alt-row={idx % 2 === 1}>
                    {#if line.index && displayFormat !== 'minimal'}
                      <span class="l-idx">{line.index}</span>
                    {/if}
                    <span class="l-left">{line.left}</span>
                    {#if line.right}
                      {#if displayFormat === 'editorial'}
                        <span class="dot-leader" aria-hidden="true"></span>
                      {/if}
                      {#if line.redact && displayFormat === 'editorial'}
                        <span class="l-redact">{line.right}</span>
                      {:else if displayFormat === 'classic' && line.redact}
                        <span class="l-right classic-tag">[{line.right.replace(/^- /, '')}]</span>
                      {:else}
                        <span class="l-right">{line.right}</span>
                      {/if}
                    {/if}
                  </div>
                {/if}
              {/each}
            </div>
          </div>
        {/each}
      </div>

      <footer class="term-footer">
        <div class="quick-cmds">
          {#each ['ls', 'stat', 'tree', 'room', 'grid', 'db', 'signal', 'style', 'play', 'clear'] as qc}
            <button type="button" onclick={() => runCmd(qc)}>{qc}</button>
          {/each}
        </div>

        <form
          class="prompt-form"
          onsubmit={(e) => {
            e.preventDefault()
            runCmd(commandInput)
          }}
        >
          <div class="prompt-status">
            <span class="ps-id">
              AARE // {context.selectedCase ? context.selectedCase.archiveNo : tr('空闲', 'IDLE')}
            </span>
            <span class="dot-leader" aria-hidden="true"></span>
            <span class="ps-mode">
              {activeSurface} · {formatName(displayFormat)}
            </span>
          </div>

          <label class="input-row">
            {#if displayFormat === 'classic'}
              <span class="classic-ps1">aare@terminal:~$</span>
            {:else}
              <span class="prompt-glyph">›</span>
            {/if}
            <input
              bind:this={inputEl}
              type="text"
              class="term-input"
              bind:value={commandInput}
              onkeydown={onPromptKeyDown}
              placeholder={panelSize.w < 380 ? tr('输入 help 查看命令', 'Type help for commands') : tr('输入 help 查看命令 · ls offline · find kind=photo', 'Type help for commands · ls offline · find kind=photo')}
              aria-label={tr('输入控制命令', 'Control terminal command input')}
            />
            <span class="cursor-block" aria-hidden="true"></span>
          </label>
        </form>
      </footer>

      <!-- 8-direction relaxed resize handles -->
      <div class="resize-edge edge-n" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 'n')}></div>
      <div class="resize-edge edge-s" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 's')}></div>
      <div class="resize-edge edge-w" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 'w')}></div>
      <div class="resize-edge edge-e" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 'e')}></div>
      <div class="resize-corner corner-nw" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 'nw')}></div>
      <div class="resize-corner corner-ne" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 'ne')}></div>
      <div class="resize-corner corner-sw" role="presentation" onpointerdown={(e) => onResizePointerDown(e, 'sw')}></div>
      <div
        class="term-resize corner-se"
        role="presentation"
        title={tr('拖动边缘或四角调整大小', 'Drag any edge or corner to resize')}
        onpointerdown={(e) => onResizePointerDown(e, 'se')}
      ></div>
    </section>
  {:else}
    <button
      type="button"
      class="term-dock"
      class:dragging={isDraggingDock}
      class:at-origin={dockPos.x === DEFAULT_DOCK_POS.x && dockPos.y === DEFAULT_DOCK_POS.y}
      style="transform: translate3d({dockPos.x}px, {dockPos.y}px, 0);"
      title={tr('终端 (`) · 点击打开，拖动以移动', 'AarE terminal (`) · Click to open, drag to move')}
      aria-label={tr('打开浮动控制终端', 'Open floating control terminal')}
      onpointerdown={onDockPointerDown}
    >
      <span class="sig-sq" aria-hidden="true"></span>
      <span class="dock-glyph">&gt;_</span>
      <span class="dock-lbl">{tr('终端', 'CTL')}</span>
      <span class="grip-dots" aria-hidden="true">⋮</span>
    </button>
  {/if}

  {#if open && activePicker}
    <div
      class="color-popover"
      bind:this={popoverEl}
      style="transform: translate3d({pickerPos.x}px, {pickerPos.y}px, 0); width: {POPOVER_W}px;"
      role="dialog"
      aria-label={activePicker === 'bg' ? tr('自定义终端背景颜色', 'Terminal background color') : tr('自定义终端文字颜色', 'Terminal text color')}
    >
      <div class="cp-head">
        <span class="cp-title">
          {activePicker === 'bg' ? tr('背景颜色', 'Background') : tr('文字颜色', 'Text color')}
        </span>
        <span class="cp-hex-pill">{(activePicker === 'bg' ? themeVars.bgHex : themeVars.fgHex).toUpperCase()}</span>
        <button type="button" class="cp-reset-btn" onclick={resetCurrentPickerColor}>{tr('重置', 'Reset')}</button>
        <button
          type="button"
          class="cp-close-btn"
          aria-label={tr('关闭取色器', 'Close color picker')}
          onclick={() => {
            activePicker = null
          }}
        >×</button>
      </div>

      <div
        class="cp-sv-pad"
        role="presentation"
        style="background-color: {pureHueHex};"
        onpointerdown={onSvPadPointerDown}
      >
        <div class="cp-sv-white"></div>
        <div class="cp-sv-black"></div>
        <span
          class="cp-sv-thumb"
          style="left: {pickerSat * 100}%; top: {(1 - pickerVal) * 100}%;"
        ></span>
      </div>

      <div class="cp-sliders">
        <label class="cp-slider-row">
          <span class="cp-lbl">{tr('色相', 'Hue')}</span>
          <input
            type="range"
            class="cp-hue-range"
            min="0"
            max="360"
            step="1"
            value={Math.round(pickerHue)}
            aria-label={tr('色相', 'Hue')}
            oninput={(e) => {
              const nextHue = Number((e.currentTarget as HTMLInputElement).value)
              applyHsvToTarget(nextHue, pickerSat, pickerVal)
            }}
          />
        </label>

        {#if activePicker === 'bg'}
          <label class="cp-slider-row">
            <span class="cp-lbl">{tr('不透明度', 'Opacity')}</span>
            <input
              type="range"
              class="cp-alpha-range"
              min="35"
              max="100"
              step="1"
              value={Math.round(themeVars.alpha * 100)}
              aria-label={tr('背景不透明度', 'Background opacity')}
              oninput={(e) => {
                const pct = Number((e.currentTarget as HTMLInputElement).value)
                bgAlpha = Math.max(0.35, Math.min(1, pct / 100))
                savePersistedUi()
              }}
            />
            <span class="cp-alpha-val">{Math.round(themeVars.alpha * 100)}%</span>
          </label>
        {/if}
      </div>

      <div class="cp-swatches">
        {#each pickerPresets as presetHex}
          <button
            type="button"
            class="cp-swatch"
            class:selected={(activePicker === 'bg' ? themeVars.bgHex : themeVars.fgHex) === presetHex}
            style="background: {presetHex};"
            title={presetHex.toUpperCase()}
            aria-label="{tr('预设颜色', 'Preset color')} {presetHex}"
            onclick={() => applyPickerHex(presetHex, true)}
          ></button>
        {/each}
      </div>

      <div class="cp-foot">
        <input
          type="text"
          class="cp-hex-input"
          aria-label={tr('十六进制颜色值', 'Hex color value')}
          maxlength="7"
          bind:value={hexDraft}
          oninput={() => {
            const norm = normalizeHex(hexDraft)
            if (norm) applyPickerHex(norm, true)
          }}
          onblur={() => {
            hexDraft = activePicker === 'bg' ? themeVars.bgHex : themeVars.fgHex
          }}
        />
        <label class="cp-native-btn">
          <input
            type="color"
            class="cp-native-input"
            value={activePicker === 'bg' ? themeVars.bgHex : themeVars.fgHex}
            oninput={(e) => applyPickerHex((e.currentTarget as HTMLInputElement).value, true)}
          />
          {tr('系统取色', 'Color picker')}
        </label>
      </div>
    </div>
  {/if}
</div>

<style>
  .term-host {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 28;
    overflow: hidden;
  }

  .term-host button {
    appearance: none;
    background: transparent;
    color: inherit;
    border: none;
    font: inherit;
    cursor: pointer;
  }

  /* Higher specificity overrides Host.svelte global `.host * { border-radius: 0; }` */
  .term-host .term-window {
    position: absolute;
    top: 0;
    left: 0;
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    border-radius: 0;
    background: var(--tp-bg);
    border: 1px solid var(--tp-hair);
    box-shadow:
      0 26px 64px rgba(8, 9, 8, 0.34),
      inset 0 1px 0 rgba(255, 255, 255, 0.12);
    color: var(--tp-fg);
    overflow: hidden;
    will-change: transform;
  }

  .term-host .term-window.dragging,
  .term-host .term-window.resizing {
    box-shadow:
      0 34px 80px rgba(8, 9, 8, 0.44),
      0 0 0 1px rgba(255, 122, 1, 0.35);
  }

  .term-host .term-chrome {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    height: 38px;
    padding: 0 10px 0 14px;
    background: var(--tp-chrome);
    border-bottom: 1px solid var(--tp-hair);
    cursor: grab;
    flex-shrink: 0;
    user-select: none;
  }

  .term-host .term-window.dragging .term-chrome {
    cursor: grabbing;
  }

  .term-host .chrome-left,
  .term-host .chrome-right {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }

  .term-host .chrome-right {
    flex-shrink: 0;
  }

  .term-host .sig-sq {
    width: 6px;
    height: 6px;
    background: var(--tp-accent);
    flex-shrink: 0;
  }

  .term-host .chrome-title {
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
    white-space: nowrap;
  }

  .term-host .grip-dots {
    font-size: 10px;
    letter-spacing: 0.05em;
    color: var(--tp-muted);
    opacity: 0.7;
  }

  .term-host .surface-tag {
    padding: 2px 6px;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    font-size: 8px;
    font-weight: 600;
    letter-spacing: 0.12em;
    color: var(--tp-muted);
    white-space: nowrap;
  }

  .term-host .term-window.is-narrow .surface-tag {
    display: none;
  }

  .term-host .term-window.is-ultra-narrow .grip-dots,
  .term-host .term-window.is-ultra-narrow .chrome-title {
    display: none;
  }

  .term-host .term-window.is-tiny-w .term-chrome {
    height: auto;
    min-height: 38px;
    padding: 6px 8px;
    gap: 5px;
  }

  .term-host .term-window.is-tiny-w .chrome-right {
    flex: 1;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 4px;
  }

  .term-host .term-window.is-tiny-w .format-select {
    max-width: 78px;
  }

  .term-host .term-window.is-short-h .quick-cmds,
  .term-host .term-window.is-short-h .prompt-status {
    display: none;
  }

  .term-host .format-select {
    height: 22px;
    max-width: 106px;
    padding: 0 5px;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    background: var(--tp-chrome);
    color: var(--tp-fg-soft);
    font: inherit;
    font-size: 8.5px;
    letter-spacing: 0.06em;
    cursor: pointer;
    outline: none;
  }

  .term-host .format-select:hover,
  .term-host .format-select:focus {
    border-color: var(--tp-accent);
    color: var(--tp-fg);
  }

  .term-host .format-select option {
    background: var(--tp-opt-bg);
    color: var(--tp-opt-fg);
  }

  .term-host .color-orbs {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 0 2px;
  }

  .term-host .color-orb {
    width: 16px;
    height: 16px;
    border-radius: 999px;
    border: 1.5px solid var(--tp-hair);
    box-shadow:
      0 1px 4px rgba(0, 0, 0, 0.28),
      inset 0 1px 1px rgba(255, 255, 255, 0.28);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    font-size: 8px;
    font-weight: 800;
    line-height: 1;
    transition: transform 0.12s ease, border-color 0.12s ease;
  }

  .term-host .color-orb:hover,
  .term-host .color-orb.active {
    transform: scale(1.14);
    border-color: var(--tp-accent);
    box-shadow:
      0 0 0 2px rgba(255, 122, 1, 0.24),
      inset 0 1px 1px rgba(255, 255, 255, 0.32);
  }

  .term-host .glass-seg {
    display: inline-flex;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    overflow: hidden;
  }

  .term-host .glass-seg button {
    padding: 3px 7px;
    font-size: 8px;
    letter-spacing: 0.1em;
    color: var(--tp-muted);
  }

  .term-host .glass-seg button.active {
    background: var(--tp-fg);
    color: var(--tp-bar-ink);
    font-weight: 700;
  }

  .term-host .min-btn {
    width: 24px;
    height: 22px;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    line-height: 1;
    color: var(--tp-fg-soft);
  }

  .term-host .min-btn:hover {
    border-color: var(--tp-accent);
    color: var(--tp-accent);
  }

  .term-host .term-body {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 12px 14px 8px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    font-size: 10px;
    line-height: 1.5;
    user-select: text;
    scrollbar-width: thin;
    scrollbar-color: var(--tp-scroll) transparent;
  }

  .term-host .term-body::-webkit-scrollbar {
    width: 5px;
  }

  .term-host .term-body::-webkit-scrollbar-thumb {
    background: var(--tp-scroll);
    border-radius: 999px;
  }

  .term-host .term-body::-webkit-scrollbar-track {
    background: transparent;
  }

  .term-host .term-block {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .term-host .cmd-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 8.5px;
    letter-spacing: 0.12em;
    color: var(--tp-muted);
  }

  .term-host .cm-idx {
    color: var(--tp-accent);
    font-weight: 700;
  }

  .term-host .cmd-echo {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 10.5px;
    font-weight: 700;
    color: var(--tp-fg);
    margin-bottom: 2px;
  }

  .term-host .cmd-text {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .term-host .classic-ps1 {
    color: var(--tp-accent);
    font-weight: 700;
    font-size: 9.5px;
    white-space: nowrap;
  }

  .term-host .prompt-glyph {
    color: var(--tp-accent);
    font-weight: 700;
    font-size: 13px;
    line-height: 1;
  }

  .term-host .out-lines {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .term-host .out-line {
    display: flex;
    align-items: center;
    width: 100%;
    text-align: left;
    min-height: 22px;
    padding: 2px 6px;
    border-radius: 0;
    font-size: 10px;
    gap: 8px;
    border-left: 2px solid transparent;
  }

  .term-host .out-line.tone-head {
    color: var(--tp-fg);
    font-weight: 700;
    letter-spacing: 0.08em;
    font-size: 9.5px;
  }

  .term-host .out-line.tone-ok {
    color: var(--tp-fg);
  }

  .term-host .out-line.tone-dim {
    color: var(--tp-muted);
  }

  .term-host .out-line.tone-warn {
    color: var(--tp-accent);
  }

  .term-host .out-line.clickable {
    cursor: pointer;
  }

  .term-host .out-line.clickable:hover {
    background: var(--tp-hover);
  }

  .term-host .out-line.clickable.focused {
    background: var(--tp-sel);
    border-left-color: var(--tp-accent);
  }

  .term-host .l-idx {
    width: 22px;
    font-size: 9px;
    color: var(--tp-muted);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }

  .term-host .out-line.clickable.focused .l-idx {
    color: var(--tp-accent);
    font-weight: 700;
  }

  .term-host .l-left {
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: normal;
    letter-spacing: 0.06em;
  }

  .term-host .dot-leader {
    flex: 1;
    min-width: 14px;
    height: 2px;
    background-image: radial-gradient(circle, var(--tp-dot) 1px, transparent 1.25px);
    background-size: 8px 2px;
    background-repeat: repeat-x;
  }

  .term-host .l-right {
    font-size: 9.5px;
    letter-spacing: 0.08em;
    color: var(--tp-fg-soft);
    max-width: 55%;
    overflow-wrap: anywhere;
    text-align: right;
    white-space: normal;
    font-variant-numeric: tabular-nums;
  }

  .term-host .l-redact {
    padding: 2px 8px;
    background: var(--tp-fg);
    color: var(--tp-bar-ink);
    font-size: 8px;
    font-weight: 700;
    letter-spacing: 0.14em;
    max-width: 60%;
    overflow-wrap: anywhere;
    text-align: right;
    white-space: normal;
  }

  /* Format 2: COMPACT */
  .term-host .fmt-compact .term-body {
    padding: 8px 10px 6px;
    gap: 7px;
  }

  .term-host .fmt-compact .term-block {
    gap: 1px;
  }

  .term-host .fmt-compact .out-lines {
    gap: 0;
  }

  .term-host .fmt-compact .out-line {
    min-height: 18px;
    padding: 1px 4px;
    border-radius: 0;
    font-size: 9.5px;
    justify-content: space-between;
  }

  .term-host .fmt-compact .l-left {
    flex: 1;
  }

  .term-host .fmt-compact .l-right {
    font-size: 9px;
  }

  /* Format 3: CLASSIC TTY */
  .term-host .fmt-classic .term-body {
    gap: 10px;
    line-height: 1.45;
  }

  .term-host .fmt-classic .out-line {
    min-height: 20px;
    padding: 1px 4px;
    border-radius: 0;
    justify-content: space-between;
  }

  .term-host .fmt-classic .l-left {
    flex: 1;
    letter-spacing: 0.02em;
  }

  .term-host .fmt-classic .classic-tag {
    color: var(--tp-accent);
    font-weight: 700;
  }

  /* Format 4: TABLE */
  .term-host .fmt-table .tbl-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 6px;
    border-top: 1px solid var(--tp-hair);
    border-bottom: 1px solid var(--tp-hair);
    background: var(--tp-hover);
    font-size: 8px;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: var(--tp-muted);
  }

  .term-host .fmt-table .tbl-c-idx {
    width: 22px;
    flex-shrink: 0;
  }

  .term-host .fmt-table .tbl-c-left {
    flex: 1;
  }

  .term-host .fmt-table .tbl-c-right {
    flex-shrink: 0;
  }

  .term-host .fmt-table .out-lines {
    gap: 0;
    border-bottom: 1px solid var(--tp-hair);
  }

  .term-host .fmt-table .out-line {
    min-height: 23px;
    padding: 2px 6px;
    border-radius: 0;
    border-bottom: 1px solid var(--tp-hair);
    justify-content: space-between;
  }

  .term-host .fmt-table .out-line:last-child {
    border-bottom: none;
  }

  .term-host .fmt-table .out-line.alt-row {
    background: rgba(128, 128, 128, 0.05);
  }

  .term-host .fmt-table .l-idx {
    border-right: 1px solid var(--tp-hair);
    padding-right: 6px;
  }

  .term-host .fmt-table .l-left {
    flex: 1;
  }

  .term-host .fmt-table .l-right {
    border-left: 1px solid var(--tp-hair);
    padding-left: 8px;
  }

  /* Format 5: MINIMAL */
  .term-host .fmt-minimal .term-body {
    padding: 12px 14px;
    gap: 10px;
  }

  .term-host .fmt-minimal .out-line {
    min-height: 20px;
    padding: 1px 4px;
    justify-content: space-between;
  }

  .term-host .fmt-minimal .l-left {
    flex: 1;
  }

  .term-host .term-window.is-ultra-narrow .out-line {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: baseline;
    gap: 2px 5px;
    padding-block: 4px;
  }

  .term-host .term-window.is-ultra-narrow .out-line .dot-leader,
  .term-host .term-window.is-ultra-narrow .tbl-head {
    display: none;
  }

  .term-host .term-window.is-ultra-narrow .l-left,
  .term-host .term-window.is-ultra-narrow .l-right,
  .term-host .term-window.is-ultra-narrow .l-redact {
    grid-column: 2;
    justify-self: start;
    text-align: left;
    border: none;
    max-width: 100%;
  }

  .term-host .term-window.is-ultra-narrow .l-right {
    padding-left: 0;
    color: var(--tp-muted);
  }

  .term-host .fmt-minimal .quick-cmds,
  .term-host .fmt-minimal .prompt-status {
    display: none;
  }

  .term-host .term-footer {
    border-top: 1px solid var(--tp-hair);
    background: var(--tp-chrome);
    padding: 7px 14px 10px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex-shrink: 0;
  }

  .term-host .quick-cmds {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 7px;
    font-size: 8.5px;
    color: var(--tp-muted);
  }

  .term-host .quick-cmds button {
    padding: 1px 4px;
    border-bottom: 1px dotted var(--tp-hair);
  }

  .term-host .quick-cmds button:hover {
    color: var(--tp-accent);
    border-bottom-color: var(--tp-accent);
  }

  .term-host .prompt-form {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .term-host .prompt-status {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 8.5px;
    letter-spacing: 0.12em;
    color: var(--tp-muted);
  }

  .term-host .ps-id {
    color: var(--tp-fg-soft);
    font-weight: 600;
  }

  .term-host .input-row {
    display: flex;
    align-items: center;
    gap: 7px;
    cursor: text;
  }

  .term-host .term-input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--tp-fg);
    font: inherit;
    font-size: 10.5px;
    letter-spacing: 0.03em;
    user-select: text;
  }

  .term-host .term-input::placeholder {
    color: var(--tp-muted);
    font-size: 9px;
  }

  .term-host .cursor-block {
    width: 6px;
    height: 12px;
    background: var(--tp-accent);
    animation: ctl-blink 1.1s steps(2, start) infinite;
    flex-shrink: 0;
  }

  @keyframes ctl-blink {
    to {
      opacity: 0;
    }
  }

  /* 8-direction resize handles */
  .term-host .resize-edge {
    position: absolute;
    z-index: 4;
  }

  .term-host .edge-n {
    top: 0;
    left: 12px;
    right: 12px;
    height: 5px;
    cursor: ns-resize;
  }

  .term-host .edge-s {
    bottom: 0;
    left: 12px;
    right: 14px;
    height: 5px;
    cursor: ns-resize;
  }

  .term-host .edge-w {
    left: 0;
    top: 12px;
    bottom: 12px;
    width: 5px;
    cursor: ew-resize;
  }

  .term-host .edge-e {
    right: 0;
    top: 12px;
    bottom: 14px;
    width: 5px;
    cursor: ew-resize;
  }

  .term-host .resize-corner {
    position: absolute;
    width: 12px;
    height: 12px;
    z-index: 5;
  }

  .term-host .corner-nw {
    top: 0;
    left: 0;
    cursor: nwse-resize;
  }

  .term-host .corner-ne {
    top: 0;
    right: 0;
    cursor: nesw-resize;
  }

  .term-host .corner-sw {
    bottom: 0;
    left: 0;
    cursor: nesw-resize;
  }

  .term-host .term-resize {
    position: absolute;
    right: 3px;
    bottom: 3px;
    width: 14px;
    height: 14px;
    z-index: 5;
    cursor: nwse-resize;
    opacity: 0.6;
    background: linear-gradient(
      135deg,
      transparent 52%,
      var(--tp-muted) 56%,
      transparent 60%,
      transparent 74%,
      var(--tp-muted) 78%,
      transparent 82%
    );
  }

  .term-host .term-resize:hover {
    opacity: 1;
  }

  /* Dock pill */
  .term-host .term-dock {
    position: absolute;
    top: 0;
    left: 0;
    pointer-events: auto;
    height: 36px;
    padding: 0 13px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    border-radius: 0;
    background: var(--tp-bg);
    border: 1px solid var(--tp-hair);
    box-shadow:
      0 14px 36px rgba(8, 9, 8, 0.28),
      inset 0 1px 0 rgba(255, 255, 255, 0.1);
    color: var(--tp-fg);
    cursor: grab;
    user-select: none;
    will-change: transform;
  }

  .term-host .term-dock.at-origin {
    left: -20px;
    padding-inline: 7px;
    max-width: 105px;
    overflow: hidden;
  }
  .term-host .term-dock.at-origin:not(:hover, :focus-visible, .dragging) {
    max-width: 18px;
  }
  .term-host .term-dock.at-origin .sig-sq { flex: 0 0 5px; }
  .term-host .term-dock:hover,
  .term-host .term-dock.dragging {
    border-color: var(--tp-accent);
  }

  .term-host .term-dock.dragging {
    cursor: grabbing;
  }

  .term-host .dock-glyph {
    font-size: 11px;
    font-weight: 700;
    color: var(--tp-fg);
  }

  .term-host .dock-lbl {
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
  }

  /* Color Picker Popover */
  .term-host .color-popover {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 40;
    pointer-events: auto;
    padding: 11px;
    border-radius: 0;
    background: var(--tp-pop-bg);
    border: 1px solid var(--tp-hair);
    box-shadow:
      0 22px 54px rgba(0, 0, 0, 0.45),
      inset 0 1px 0 rgba(255, 255, 255, 0.14);
    color: var(--tp-fg);
    display: flex;
    flex-direction: column;
    gap: 9px;
    user-select: none;
  }

  .term-host .cp-head {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .term-host .cp-title {
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.08em;
    flex: 1;
  }

  .term-host .cp-hex-pill {
    font-size: 8.5px;
    color: var(--tp-muted);
    font-variant-numeric: tabular-nums;
  }

  .term-host .cp-reset-btn {
    padding: 2px 6px;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    font-size: 8.5px;
    color: var(--tp-fg-soft);
  }

  .term-host .cp-reset-btn:hover {
    border-color: var(--tp-accent);
    color: var(--tp-accent);
  }

  .term-host .cp-close-btn {
    width: 18px;
    height: 18px;
    border-radius: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 13px;
    line-height: 1;
    color: var(--tp-muted);
  }

  .term-host .cp-close-btn:hover {
    color: var(--tp-fg);
    background: var(--tp-hover);
  }

  .term-host .cp-sv-pad {
    position: relative;
    width: 100%;
    height: 112px;
    border-radius: 0;
    border: 1px solid var(--tp-hair);
    overflow: hidden;
    cursor: crosshair;
  }

  .term-host .cp-sv-white {
    position: absolute;
    inset: 0;
    background: linear-gradient(to right, #ffffff, rgba(255, 255, 255, 0));
  }

  .term-host .cp-sv-black {
    position: absolute;
    inset: 0;
    background: linear-gradient(to top, #000000, rgba(0, 0, 0, 0));
  }

  .term-host .cp-sv-thumb {
    position: absolute;
    width: 12px;
    height: 12px;
    border-radius: 999px;
    border: 2px solid #ffffff;
    box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
    transform: translate(-50%, -50%);
    pointer-events: none;
  }

  .term-host .cp-sliders {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .term-host .cp-slider-row {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .term-host .cp-lbl {
    width: 46px;
    font-size: 8.5px;
    color: var(--tp-muted);
    flex-shrink: 0;
  }

  .term-host .cp-alpha-val {
    width: 30px;
    text-align: right;
    font-size: 8.5px;
    color: var(--tp-fg-soft);
    font-variant-numeric: tabular-nums;
  }

  .term-host .cp-hue-range,
  .term-host .cp-alpha-range {
    flex: 1;
    height: 8px;
    appearance: none;
    border-radius: 999px;
    outline: none;
    cursor: pointer;
    border: 1px solid var(--tp-hair);
  }

  .term-host .cp-hue-range {
    background: linear-gradient(
      to right,
      #ff0000 0%,
      #ffff00 17%,
      #00ff00 33%,
      #00ffff 50%,
      #0000ff 67%,
      #ff00ff 83%,
      #ff0000 100%
    );
  }

  .term-host .cp-alpha-range {
    background: linear-gradient(to right, rgba(255, 122, 1, 0.2), rgba(255, 122, 1, 0.95));
  }

  .term-host .cp-hue-range::-webkit-slider-thumb,
  .term-host .cp-alpha-range::-webkit-slider-thumb {
    appearance: none;
    width: 12px;
    height: 12px;
    border-radius: 999px;
    background: #ffffff;
    border: 1.5px solid #171815;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
  }

  .term-host .cp-swatches {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
  }

  .term-host .cp-swatch {
    width: 20px;
    height: 20px;
    border-radius: 999px;
    border: 1.5px solid var(--tp-hair);
    box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.2);
    transition: transform 0.1s ease, border-color 0.1s ease;
  }

  .term-host .cp-swatch:hover,
  .term-host .cp-swatch.selected {
    transform: scale(1.14);
    border-color: var(--tp-accent);
  }

  .term-host .cp-foot {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .term-host .cp-hex-input {
    flex: 1;
    min-width: 0;
    height: 24px;
    padding: 0 7px;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    background: var(--tp-chrome);
    color: var(--tp-fg);
    font: inherit;
    font-size: 9.5px;
    text-transform: uppercase;
    outline: none;
  }

  .term-host .cp-hex-input:focus {
    border-color: var(--tp-accent);
  }

  .term-host .cp-native-btn {
    position: relative;
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--tp-hair);
    border-radius: 0;
    background: var(--tp-chrome);
    color: var(--tp-fg-soft);
    font-size: 8.5px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    white-space: nowrap;
  }

  .term-host .cp-native-btn:hover {
    border-color: var(--tp-accent);
    color: var(--tp-accent);
  }

  .term-host .cp-native-input {
    position: absolute;
    inset: 0;
    opacity: 0;
    width: 100%;
    height: 100%;
    cursor: pointer;
  }
</style>
