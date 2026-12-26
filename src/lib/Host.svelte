<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { invoke, isTauri } from '@tauri-apps/api/core'
  import { listen, type UnlistenFn } from '@tauri-apps/api/event'
  import type {
    AudioOutputDevicesPayload, AudioStateEvent, AudioTelemetryFrame, CaseDetail, CaseDraft, CaseSummary,
    LibraryCommands, LibraryResults, VisualItem
  } from '../shared/ipc.ts'
  import { ArchiveRoom, type ArchiveLayout } from './archive/index.ts'
  import { createPhotoSequence, matchesSequencePhoto, type PhotoSequence } from './viewer/photoSequence.ts'
  import { libraryError } from './library/libraryError.ts'
  import {
    applyStudioPreset,
    RhinEBrand,
    StylePanel,
    loadStyleConfig,
    saveStyleConfig,
    type VisualStyleConfig
  } from './style/index.ts'
  import {
    PhotoViewer,
    isRecipeModified,
    loadEditRecipes,
    sanitizeEditRecipe,
    saveEditRecipes,
    upsertEditRecipe,
    type EditRecipe
  } from './viewer/index.ts'
  import { SignalPanel, formatTimeUs } from './signal/index.ts'
  import * as audio from './signal/audioController.ts'
  import { loadAudioEqConfig, saveAudioEqConfig, type AudioEqConfig } from './signal/eqPresets.ts'
  import { GlobalSearchModal, type GlobalSearchHit } from './search/index.ts'
  import {
    appendUniqueSlices,
    buildShuffledQueue,
    cycleRepeatMode,
    loadPlaybackPrefs,
    removeQueueItem,
    reorderQueue,
    savePlaybackPrefs,
    type ReplayGainMode
  } from './signal/queueModes.ts'
  import { PlaybackSession, contextWindow, photoReturnIndex } from './playback/session.ts'
  import VideoStage from './playback/VideoStage.svelte'
  import CaseComposer from './library/CaseComposer.svelte'
  import { isEditableCustomCaseId, isFolderCaseId } from './library/collections.ts'
  import { TerminalPanel, type TerminalContext } from './terminal/index.ts'
  import {
    SettingsModal,
    formatCacheBytes,
    formatWindowTitle,
    getStrings,
    loadAppSettings,
    loadSessionState,
    patchSessionState,
    saveAppSettings,
    type AppSettings
  } from './settings/index.ts'

  const initialSession = loadSessionState()
  const native = isTauri()
  const lastAlbum = 'rhine.stage1.lastAlbum'
  let scene = $state<'archive' | 'composer' | 'viewer' | 'video' | 'signal' | 'style'>('archive')
  let browseMode = $state<'items' | 'groups'>(initialSession.browseMode)
  let styleConfig = $state<VisualStyleConfig>(loadStyleConfig())
  let itemCases = $state.raw<CaseSummary[]>([])
  let groupCases = $state.raw<CaseSummary[]>([])
  const cases = $derived(browseMode === 'items' ? itemCases : groupCases)

  let selectedId = $state<string | null>(null)
  let detail = $state.raw<CaseDetail | null>(null)
  const selectedSummary = $derived(cases.find(c => c.caseId === selectedId) ?? detail?.summary ?? null)
  let editing = $state.raw<CaseDetail | null>(null)
  let composerCloneSource = $state(false)
  let busy = $state(true)
  let loadingDetail = $state(false)
  let loadingDetailTimer = 0
  let viewerAutoSlideshow = $state(false)
  let viewerSlideshowActive = $state(false)
  let message = $state('')
  let messageIsError = $state(false)
  let noticeTimer = 0
  let styleSaveTimer = 0
  let composerSelectVersion = 0
  let audioState = $state.raw<AudioStateEvent>(audio.DEFAULT_AUDIO_STATE)
  let telemetry = $state.raw<AudioTelemetryFrame | null>(null)
  let album = $state.raw<CaseDetail | null>(null)
  let baseAlbum = $state.raw<CaseDetail | null>(null)
  let scope = $state(false)
  let volumeState = $state(audio.loadAudioVolumeState())
  let playbackPrefs = $state(loadPlaybackPrefs())
  let outputDevices = $state.raw<AudioOutputDevicesPayload | null>(null)
  let switchingOutputDevice = $state(false)
  let visualIndex = $state(0)
  let photoSequence = $state.raw<PhotoSequence | null>(null)
  let pendingPhotoIndex = $state<number | null>(null)
  let photoRequest = 0
  let editRecipes = $state<Record<string, EditRecipe>>(loadEditRecipes())
  let lastPhotoId: string | null = null
  let video = $state.raw<VisualItem | null>(null)
  let startingVideo = $state(false)
  let listVersion = 0
  let detailVersion = 0
  let clockStr = $state('')
  let dateStr = $state('')

  let termOpen = $state(false)
  let termRect = $state({ open: false, x: 20, w: 520 })
  let termCmdSeq = 0
  let termExternalCmd = $state<{ seq: number; cmd: string } | null>(null)
  let archiveLayout = $state<ArchiveLayout>(initialSession.archiveLayout)
  let archiveInspecting = $state(false)
  let appSettings = $state<AppSettings>(loadAppSettings())
  let settingsOpen = $state(false)
  let searchOpen = $state(false)
  let dropHovering = $state(false)
  let composerInitialTab = $state<'index' | 'composer'>('index')
  let eqConfig = $state<AudioEqConfig>(loadAudioEqConfig())
  let lastVisualCaseId = $state<string | null>(null)
  const ui = $derived(getStrings(appSettings.locale))
  const tr = (zh: string, en: string) => appSettings.locale === 'en' ? en : zh

  const playing = $derived(audioState.state === 'playing')
  const queue = $derived(album?.audioSlices ?? [])
  const titles = $derived(Object.fromEntries(queue.map(t => [t.itemId, t.title ?? (t.assetPath.split(/[\\/]/).pop() ?? t.itemId)])))
  const track = $derived(titles[audioState.currentItemId ?? ''])
  const trackIndex = $derived(queue.findIndex(t => t.itemId === audioState.currentItemId))
  const firstVisualIndex = $derived(detail?.visualItems.findIndex(v => v.kind === 'photo') ?? -1)
  const hasAnyVisualCase = $derived(
    Boolean(
      (detail && detail.visualItems.length > 0) ||
        groupCases.some((c) => c.kind !== 'audio') ||
        itemCases.some((c) => c.kind !== 'audio')
    )
  )
  const caseVideos = $derived(detail?.visualItems.filter(v => v.kind === 'video' && v.online) ?? [])
  const customCases = $derived(groupCases.filter(c => isEditableCustomCaseId(c.caseId)))
  const terminalContext = $derived<TerminalContext>({
    cases,
    itemCount: itemCases.length,
    groupCount: groupCases.length,
    selectedCase: cases.find(c => c.caseId === selectedId) ?? detail?.summary ?? null,
    selectedDetail: detail,
    scene: scene === 'video' ? 'archive' : scene,
    archiveLayout,
    browseMode,
    theme: styleConfig.theme,
    playing,
    trackTitle: track ?? null,
    volume: volumeState.volume,
    muted: volumeState.muted,
    native
  })

  function command<K extends keyof LibraryCommands>(name: K, args: LibraryCommands[K]) {
    return invoke<LibraryResults[K]>(name, args)
  }

  function report(e: unknown) {
    window.clearTimeout(noticeTimer)
    messageIsError = true
    message = libraryError(e instanceof Error ? e.message : String(e), appSettings.locale)
  }

  function notifyInfo(text: string) {
    window.clearTimeout(noticeTimer)
    messageIsError = false
    message = text
    noticeTimer = window.setTimeout(() => {
      if (!messageIsError) message = ''
    }, 4500)
  }

  function handleStyleChange(next: VisualStyleConfig, immediate = false) {
    styleConfig = next
    window.clearTimeout(styleSaveTimer)
    if (immediate) {
      styleConfig = saveStyleConfig(next)
      return
    }
    styleSaveTimer = window.setTimeout(() => {
      styleSaveTimer = 0
      styleConfig = saveStyleConfig(styleConfig)
    }, 150)
  }

  function updateClock() {
    const now = new Date()
    clockStr = now.toTimeString().slice(0, 8)
    const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']
    const mons = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
    dateStr = appSettings.locale === 'zh'
      ? now.toLocaleDateString('zh-CN', { weekday: 'short', month: 'short', day: 'numeric' })
      : `${days[now.getDay()]} · ${String(now.getDate()).padStart(2, '0')} ${mons[now.getMonth()]} ${now.getFullYear()}`
  }

  const session = new PlaybackSession(audio, (state, current) => {
    if (state.queueEpoch !== audioState.queueEpoch || state.currentItemId !== audioState.currentItemId) telemetry = null
    audioState = state
    album = current
  }, async bookmark => {
    await command('library_save_resume', bookmark)
    try {
      localStorage.setItem(lastAlbum, bookmark.caseId)
    } catch {
      // ignore storage quota errors
    }
  }, report)

  async function refresh() {
    if (!native) return
    const version = ++listVersion
    const [nextItems, nextGroups] = await Promise.all([
      command('library_list_item_cases', {}),
      command('library_list_cases', {})
    ])
    if (version !== listVersion) return
    itemCases = nextItems
    groupCases = nextGroups

    const activeList = browseMode === 'items' ? nextItems : nextGroups
    if (selectedId && !activeList.some(c => c.caseId === selectedId)) {
      await select(activeList[0]?.caseId ?? null)
    } else if (!selectedId && activeList.length > 0) {
      await select(activeList[0].caseId)
    }

    const activeId = album?.summary.caseId
    if (activeId && !activeId.startsWith('ctx:')) {
      const exists = nextItems.some(c => c.caseId === activeId) || nextGroups.some(c => c.caseId === activeId)
      const current = exists ? await command('library_get_case', { caseId: activeId }) : null
      if (version === listVersion) await session.reconcile(activeId, current)
    }
  }

  async function select(id: string | null) {
    cancelPhotoRequest()
    photoSequence = null
    const version = ++detailVersion
    window.clearTimeout(loadingDetailTimer)
    selectedId = id
    if (detail?.summary.caseId !== id) detail = null
    lastPhotoId = null
    if (!id) {
      detail = null
      loadingDetail = false
      return
    }
    loadingDetail = false
    loadingDetailTimer = window.setTimeout(() => {
      if (version === detailVersion) loadingDetail = true
    }, 120)
    try {
      const next = await command('library_get_case', { caseId: id })
      if (version !== detailVersion) return undefined
      detail = next
      if (next.visualItems.length > 0) {
        lastVisualCaseId = next.summary.caseId
      }
      return next
    } finally {
      if (version === detailVersion) {
        window.clearTimeout(loadingDetailTimer)
        loadingDetail = false
      }
    }
  }

  async function handleBrowseModeChange(mode: 'items' | 'groups') {
    browseMode = mode
    patchSessionState({ browseMode: mode })
    const activeList = mode === 'items' ? itemCases : groupCases
    if (!activeList.some(c => c.caseId === selectedId)) {
      await select(activeList[0]?.caseId ?? null).catch(report)
    }
  }

  async function refreshAfterImport() {
    // Begin a new library with one case per file. Subsequent imports respect
    // the user's choice of files or grouped collections.
    if (!itemCases.length && !groupCases.length) browseMode = 'items'
    await refresh()
    if (!cases.length && (itemCases.length || groupCases.length)) {
      await handleBrowseModeChange(itemCases.length ? 'items' : 'groups')
    }
  }

  async function addFolder() {
    if (!native) {
      report(tr('请在桌面应用中添加媒体目录。', 'Open the desktop app to add media folders.'))
      return
    }
    const stats = await invoke<{ added: number; changed: number; moved: number; missing: number } | null>(
      'library_scan',
      { id: null }
    )
    if (!stats) return
    await refreshAfterImport()
    notifyInfo(tr(`扫描完成：新增 ${stats.added} · 更新 ${stats.changed} · 移动 ${stats.moved} · 缺失 ${stats.missing}`, `Scanned · +${stats.added} new · ${stats.changed} updated · ${stats.moved} moved · ${stats.missing} missing`))
  }

  onMount(() => {
    updateClock()
    const timer = window.setInterval(updateClock, 1000)
    let disposed = false
    let unsubscribe: (() => void) | undefined
    let unlistenChanged: UnlistenFn | undefined
    const dragUnlisteners: UnlistenFn[] = []
    async function start() {
      if (!native) return
      void invoke('app_set_close_to_tray', { enabled: appSettings.closeToTray }).catch(() => {})
      void listen<string>('app://media-control', (ev) => {
        if (disposed || video || startingVideo) return
        const action = ev.payload
        if (action === 'play') {
          if (!playing && queue.length > 0) session.control('play').catch(report)
        } else if (action === 'pause') {
          if (playing) session.control('pause').catch(report)
        } else if (action === 'stop') {
          if (playing) session.control('pause').catch(report)
        } else if (action === 'toggle') {
          toggleMusic()
        } else if (action === 'prev' && queue.length > 0) {
          const prevIdx = playbackPrefs.repeatMode === 'all' && trackIndex <= 0 ? queue.length - 1 : trackIndex - 1
          if (prevIdx >= 0) changeTrack(prevIdx)
        } else if (action === 'next' && queue.length > 0) {
          const nextIdx = playbackPrefs.repeatMode === 'all' && trackIndex + 1 >= queue.length ? 0 : trackIndex + 1
          if (nextIdx < queue.length) changeTrack(nextIdx)
        }
      }).then((un) => {
        if (disposed) un()
        else dragUnlisteners.push(un)
      })
      void listen<{ rootId: number; stats: { added: number; changed: number; moved: number; missing: number } }>(
        'library://changed',
        (ev) => {
          if (disposed) return
          void refresh().catch(() => {})
          const s = ev.payload?.stats
          if (s) {
            notifyInfo(tr(`目录自动同步：+${s.added} · ~${s.changed} · 移动 ${s.moved} · 离线 ${s.missing}`, `Synced · +${s.added} new · ${s.changed} updated · ${s.moved} moved · ${s.missing} offline`))
          }
        }
      ).then((un) => {
        if (disposed) un()
        else unlistenChanged = un
      })
      void listen('tauri://drag-enter', () => {
        if (!disposed) dropHovering = true
      }).then((un) => {
        if (disposed) un()
        else dragUnlisteners.push(un)
      })
      void listen('tauri://drag-leave', () => {
        if (!disposed) dropHovering = false
      }).then((un) => {
        if (disposed) un()
        else dragUnlisteners.push(un)
      })
      void listen<{ paths?: string[] }>('tauri://drag-drop', (ev) => {
        if (disposed) return
        dropHovering = false
        const dropped = ev.payload?.paths ?? []
        if (dropped.length > 0) {
          void handleDroppedPaths(dropped)
        }
      }).then((un) => {
        if (disposed) un()
        else dragUnlisteners.push(un)
      })
      void audio.setAudioVolume(volumeState.volume).catch(report)
      void audio.setAudioMuted(volumeState.muted).catch(report)
      void audio.setRepeatMode(playbackPrefs.repeatMode).catch(report)
      void audio.setReplayGain(playbackPrefs.replayGainMode).catch(report)
      void audio.setAudioEq(eqConfig.enabled, eqConfig.bandsDb).catch(report)
      void (async () => {
        const rawMap = await command('library_list_recipes', {}).catch(() => null)
        if (!rawMap || disposed) return
        const merged: Record<string, EditRecipe> = { ...editRecipes }
        for (const [k, rawJson] of Object.entries(rawMap)) {
          try {
            const parsed = sanitizeEditRecipe(JSON.parse(rawJson))
            if (parsed && isRecipeModified(parsed)) {
              merged[k] = parsed
            }
          } catch {
            // ignore corrupted json row
          }
        }
        // Migrate any localStorage-only recipes into SQLite seamlessly
        for (const [k, rec] of Object.entries(editRecipes)) {
          if (!rawMap[k] && isRecipeModified(rec)) {
            const numId = Number(k)
            if (Number.isSafeInteger(numId) && numId > 0) {
              void command('library_save_recipe', { itemId: numId, recipeJson: JSON.stringify(rec) }).catch(() => {})
            }
          }
        }
        editRecipes = saveEditRecipes(merged)
      })()
      void (async () => {
        const listed = await audio.listOutputDevices().catch(() => null)
        if (!listed || disposed) return
        outputDevices = listed
        const preferredId = audio.loadPreferredOutputDeviceId()
        if (preferredId && listed.devices.some(d => d.id === preferredId)) {
          const updated = await audio.setOutputDevice(preferredId).catch(() => null)
          if (updated && !disposed) outputDevices = updated
        }
      })()
      const stop = await audio.subscribeAudio({
        onState: session.receive,
        onFrame: frame => { if (session.frame(frame)) telemetry = frame }
      })
      if (disposed) return stop()
      unsubscribe = stop
      await refresh()
      let id: string | null = null
      try {
        id = localStorage.getItem(lastAlbum)
      } catch {
        id = null
      }
      const exists = itemCases.some(c => c.caseId === id) || groupCases.some(c => c.caseId === id)
      if (!id || !exists) return
      if (groupCases.some(c => c.caseId === id) && !itemCases.some(c => c.caseId === id)) {
        browseMode = 'groups'
      }
      const previous = await select(id)
      if (!previous?.resume || disposed) return
      const index = previous.audioSlices.findIndex(t => t.itemId === previous.resume?.itemId)
      if (index >= 0) await loadAlbumWithPrefs(previous, index, false, previous.resume.positionUs)
    }
    start().catch(report).finally(() => { busy = false })
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(noticeTimer)
      window.clearTimeout(loadingDetailTimer)
      if (styleSaveTimer) {
        window.clearTimeout(styleSaveTimer)
        styleSaveTimer = 0
        saveStyleConfig(styleConfig)
      }
      disposed = true
      unsubscribe?.()
      unlistenChanged?.()
      for (const un of dragUnlisteners) un()
      session.checkpoint()
    }
  })

  function compose(existing: CaseDetail | null, cloneSource = false, tab: 'index' | 'composer' = existing ? 'composer' : 'index') {
    editing = existing
    composerCloneSource = cloneSource
    composerInitialTab = tab
    scene = 'composer'
  }

  async function handleDroppedPaths(paths: string[]) {
    if (!native || paths.length === 0) return
    try {
      const stats = await command('library_scan_paths', { paths })
      await refreshAfterImport()
      notifyInfo(
        appSettings.locale === 'en'
          ? `Imported dropped folders: +${stats.added} added · ~${stats.changed} updated`
          : `拖入目录扫描完成：新增 ${stats.added} · 更新 ${stats.changed} · 移动 ${stats.moved}`
      )
    } catch (e) {
      report(e)
    }
  }

  async function selectComposerCase(caseId: string | null) {
    const version = ++composerSelectVersion
    composerCloneSource = false
    if (!caseId) {
      editing = null
      return
    }
    try {
      const loaded = await command('library_get_case', { caseId })
      if (version === composerSelectVersion && scene === 'composer') {
        editing = loaded
      }
    } catch (e) {
      if (version === composerSelectVersion) report(e)
    }
  }

  async function returnFromComposer(id: string | null) {
    scene = 'archive'
    editing = null
    composerCloneSource = false
    if (id && !id.startsWith('item:')) {
      browseMode = 'groups'
    }
    await refresh()
    await select(cases.some(c => c.caseId === id) ? id : (cases[0]?.caseId ?? null))
  }

  async function saveCase(draft: CaseDraft) {
    const saved = await command('library_save_case', { draft })
    await returnFromComposer(saved.caseId).catch(report)
  }

  async function saveCaseAndSlideshow(draft: CaseDraft) {
    const saved = await command('library_save_case', { draft })
    editing = null
    composerCloneSource = false
    browseMode = 'groups'
    await refresh()
    await startCaseSlideshow(saved.caseId)
  }

  async function deleteCase(caseId: string) {
    await command('library_delete_case', { caseId })
    if (album?.summary.caseId === caseId) {
      await session.reconcile(caseId, null).catch(report)
    }
    editing = null
    composerCloneSource = false
    await refresh()
    if (groupCases.length === 0 && itemCases.length > 0) {
      browseMode = 'items'
    } else if (groupCases.length > 0) {
      browseMode = 'groups'
    }
    const fallback = (browseMode === 'items' ? itemCases[0]?.caseId : groupCases[0]?.caseId) ?? groupCases[0]?.caseId ?? itemCases[0]?.caseId ?? null
    await select(fallback)
    scene = 'archive'
    notifyInfo(tr('档案盒已删除，原始媒体文件保留。', 'Case deleted. Original files kept.'))
  }

  async function startCaseSlideshow(caseId: string) {
    try {
      const target =
        detail?.summary.caseId === caseId
          ? detail
          : await select(caseId)
      if (!target) return
      const photoIdx = target.visualItems.findIndex(v => v.kind === 'photo' && v.online)
      if (photoIdx < 0) {
        report(tr('该档案盒暂无可放映的在线照片', 'No online photos to show in this case.'))
        return
      }
      changePage(photoIdx, target.visualItems[photoIdx].itemId)
      viewerAutoSlideshow = true
      scene = 'viewer'
      if (target.audioSlices.length > 0) {
        const sameAlbum = album?.summary.caseId === target.summary.caseId
        if (!sameAlbum) {
          await loadAlbumWithPrefs(target, 0, true)
        } else if (!playing) {
          await session.control('play')
        }
      }
    } catch (e) {
      viewerAutoSlideshow = false
      report(e)
    }
  }

  async function loadAlbumWithPrefs(target: CaseDetail, index: number, autoplay = true, startUs = 0, subset = false) {
    if (playbackPrefs.shuffle && target.audioSlices.length > 1) {
      const anchor = target.audioSlices[index]?.itemId ?? null
      const shuffled = buildShuffledQueue(target.audioSlices, anchor)
      await session.load({ ...target, audioSlices: shuffled }, 0, autoplay, startUs, true)
    } else {
      await session.load(target, index, autoplay, startUs, subset)
    }
    baseAlbum = target
  }

  async function playItemContext(itemId: number, contextIds?: number[]) {
    if (!native) return
    const reqIds = contextWindow(itemId, contextIds)
    try {
      const slices = await command('library_get_audio_slices', { itemIds: reqIds })
      if (slices.length === 0) {
        report(appSettings.locale === 'en' ? 'No playable audio tracks in selection.' : '所选对象暂无可播放音频分轨。')
        return
      }
      const startIdx = slices.findIndex((s) => s.itemId === String(itemId))
      if (startIdx < 0) return report(appSettings.locale === 'en' ? 'Selected track is offline.' : '所选音轨当前离线。')
      const lead = slices[startIdx]
      const synthetic: CaseDetail = {
        summary: {
          caseId: slices.length > 1 ? `ctx:${itemId}` : `item:${itemId}`,
          archiveNo: slices.length > 1 ? 'ITM-QUEUE' : `ITM-${String(itemId).padStart(5, '0')}`,
          title: lead.album || lead.title || `TRACK #${itemId}`,
          kind: 'audio',
          itemCount: slices.length,
          pickedCount: 0,
          online: true
        },
        itemIds: slices.map((s) => s.itemId),
        audioSlices: slices,
        visualItems: []
      }
      await loadAlbumWithPrefs(synthetic, startIdx, true, 0)
    } catch (e) {
      report(e)
    }
  }

  function playCase(id: string, index = 0, contextCaseIds?: string[]) {
    if (native && index === 0 && contextCaseIds && contextCaseIds.length > 1 && id.startsWith('item:')) {
      const targetNum = Number(id.slice(5))
      const ctxNums = contextCaseIds
        .filter((cid) => cid.startsWith('item:'))
        .map((cid) => Number(cid.slice(5)))
        .filter((n) => Number.isSafeInteger(n) && n > 0)
      if (Number.isSafeInteger(targetNum) && targetNum > 0 && ctxNums.length > 1) {
        void playItemContext(targetNum, ctxNums)
        return
      }
    }
    if (detail?.summary.caseId === id) {
      loadAlbumWithPrefs(detail, index).catch(report)
    } else if (native) {
      void command('library_get_case', { caseId: id })
        .then((loaded) => loadAlbumWithPrefs(loaded, index))
        .catch(report)
    }
  }

  function enqueueNumericItem(itemId: number) {
    return enqueueCaseAudio(`item:${itemId}`)
  }

  function changeEqConfig(next: AudioEqConfig) {
    eqConfig = saveAudioEqConfig(next)
    audio.setAudioEq(eqConfig.enabled, eqConfig.bandsDb).catch(report)
  }

  async function enqueueCaseAudio(caseId: string, startIndex?: number) {
    try {
      const target =
        detail?.summary.caseId === caseId
          ? detail
          : await command('library_get_case', { caseId })
      if (!target || target.audioSlices.length === 0) return
      const toAdd =
        startIndex !== undefined
          ? (target.audioSlices[startIndex] ? [target.audioSlices[startIndex]] : [])
          : target.audioSlices
      if (toAdd.length === 0) return

      if (!album || queue.length === 0) {
        await loadAlbumWithPrefs({ ...target, audioSlices: toAdd }, 0, true, 0, toAdd.length < target.audioSlices.length)
        notifyInfo(tr(`已加载并播放队列（+${toAdd.length} 首）`, `Playing queue · ${toAdd.length} tracks`))
        return
      }
      const nextSlices = appendUniqueSlices(queue, toAdd)
      if (nextSlices.length === queue.length) {
        notifyInfo(tr('目标音轨已在当前播放队列中', 'This track is already in your queue.'))
        return
      }
      const added = nextSlices.length - queue.length
      const curIdx = Math.max(0, nextSlices.findIndex(s => s.itemId === audioState.currentItemId))
      await session.updateQueue({ ...album, audioSlices: nextSlices }, curIdx)
      if (baseAlbum) baseAlbum = { ...baseAlbum, audioSlices: appendUniqueSlices(baseAlbum.audioSlices, toAdd) }
      notifyInfo(tr(`已追加到播放队列（+${added} 首）`, `Added to queue · ${added} tracks`))
    } catch (e) {
      report(e)
    }
  }

  function cycleRepeat() {
    const nextRepeat = cycleRepeatMode(playbackPrefs.repeatMode)
    playbackPrefs = savePlaybackPrefs({ ...playbackPrefs, repeatMode: nextRepeat })
    audio.setRepeatMode(nextRepeat).catch(report)
  }

  function changeReplayGain(mode: ReplayGainMode) {
    playbackPrefs = savePlaybackPrefs({ ...playbackPrefs, replayGainMode: mode })
    audio.setReplayGain(mode).catch(report)
  }

  async function toggleShuffle() {
    const nextShuffle = !playbackPrefs.shuffle
    playbackPrefs = savePlaybackPrefs({ ...playbackPrefs, shuffle: nextShuffle })
    if (!album || queue.length === 0) return
    const curId = audioState.currentItemId ?? queue[0].itemId
    try {
      if (nextShuffle) {
        baseAlbum = album
        const shuffled = buildShuffledQueue(queue, curId)
        await session.updateQueue({ ...album, audioSlices: shuffled }, 0)
      } else {
        const linearBase = baseAlbum?.audioSlices.length
          ? baseAlbum.audioSlices.filter(s => queue.some(q => q.itemId === s.itemId))
          : []
        const restored = linearBase.length > 0 ? appendUniqueSlices(linearBase, queue) : queue
        const nextIdx = Math.max(0, restored.findIndex(s => s.itemId === curId))
        await session.updateQueue({ ...album, audioSlices: restored }, nextIdx)
      }
    } catch (e) {
      report(e)
    }
  }

  async function reorderLiveQueue(fromIdx: number, toIdx: number) {
    if (!album || queue.length < 2) return
    const nextSlices = reorderQueue(queue, fromIdx, toIdx)
    if (!playbackPrefs.shuffle && baseAlbum && baseAlbum.summary.caseId === album.summary.caseId) {
      baseAlbum = { ...baseAlbum, audioSlices: nextSlices }
    }
    const curIdx = Math.max(0, nextSlices.findIndex(s => s.itemId === audioState.currentItemId))
    await session.updateQueue({ ...album, audioSlices: nextSlices }, curIdx).catch(report)
  }

  async function removeLiveQueueTrack(index: number) {
    if (!album || index < 0 || index >= queue.length) return
    const removed = queue[index]
    const nextSlices = removeQueueItem(queue, index)
    if (baseAlbum) {
      baseAlbum = {
        ...baseAlbum,
        audioSlices: baseAlbum.audioSlices.filter(s => s.itemId !== removed.itemId)
      }
    }
    if (nextSlices.length === 0) {
      baseAlbum = null
      await session.updateQueue({ ...album, audioSlices: [] }, 0).catch(report)
      return
    }
    if (removed.itemId === audioState.currentItemId) {
      const targetIdx = Math.min(index, nextSlices.length - 1)
      await session.load({ ...album, audioSlices: nextSlices }, targetIdx, playing, 0, true).catch(report)
    } else {
      const curIdx = Math.max(0, nextSlices.findIndex(s => s.itemId === audioState.currentItemId))
      await session.updateQueue({ ...album, audioSlices: nextSlices }, curIdx).catch(report)
    }
  }

  async function clearLiveQueue() {
    baseAlbum = null
    if (album) {
      await session.updateQueue({ ...album, audioSlices: [] }, 0).catch(report)
    }
  }

  function changeTrack(index: number) {
    if (album) session.load(album, index, scene !== 'video').catch(report)
  }

  function toggleMusic() {
    if (!queue.length || video || startingVideo) return
    session.control(playing ? 'pause' : 'play').catch(report)
  }

  function setScope(value: boolean) {
    scope = value
    audio.setOscilloscope(value).catch(report)
  }

  function setVolume(next: number) {
    const clean = audio.saveAudioVolumeState({
      volume: Math.min(1, Math.max(0, next)),
      muted: next > 0.005 ? false : volumeState.muted
    })
    volumeState = clean
    audio.setAudioVolume(clean.volume).catch(report)
    audio.setAudioMuted(clean.muted).catch(report)
  }

  function setMuted(nextMuted: boolean) {
    const clean = audio.saveAudioVolumeState({
      volume: volumeState.volume,
      muted: nextMuted
    })
    volumeState = clean
    audio.setAudioMuted(clean.muted).catch(report)
  }

  function toggleMute() {
    setMuted(!volumeState.muted)
  }

  async function refreshOutputDevices() {
    if (!native) return
    try {
      const next = await audio.listOutputDevices()
      if (next) outputDevices = next
    } catch (e) {
      report(e)
    }
  }

  async function selectOutputDevice(deviceId: string | null) {
    if (!native || switchingOutputDevice) return
    switchingOutputDevice = true
    try {
      const next = await audio.setOutputDevice(deviceId)
      if (next) {
        outputDevices = next
        audio.savePreferredOutputDeviceId(next.selectedDeviceId)
      }
    } catch (e) {
      report(e)
    } finally {
      switchingOutputDevice = false
    }
  }

  let draggingDeckVolume = false
  function volumeFromDeckPointer(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement | null
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    setVolume((e.clientX - rect.left) / rect.width)
  }

  async function openDirectory(event: MouseEvent) {
    event.preventDefault()
    if (playing) await session.control('pause').catch(report)
    await session.checkpoint()
    location.assign('?module=directory')
  }

  function changePage(index: number, id: string) {
    if (detail?.visualItems[index]?.itemId !== id) return
    visualIndex = index
    if (detail.visualItems[index].kind === 'photo') lastPhotoId = id
  }

  function openArchivePhoto(caseId: string, index: number, id: string, order: readonly CaseSummary[]) {
    if (detail?.summary.caseId !== caseId || detail.visualItems[index]?.itemId !== id) return
    cancelPhotoRequest()
    photoSequence = browseMode === 'items' && matchesSequencePhoto(detail, id)
      ? createPhotoSequence(order, caseId) : null
    viewerAutoSlideshow = false
    changePage(index, id)
    scene = 'viewer'
  }

  function cancelPhotoRequest() {
    photoRequest++
    pendingPhotoIndex = null
  }

  $effect(() => {
    if (scene !== 'viewer') {
      cancelPhotoRequest()
      photoSequence = null
    }
  })

  // Keep the current photo mounted until the requested original is authorized.
  // A late result cannot replace a newer selection or an edit in progress.
  async function requestArchivePhoto(index: number) {
    const sequence = photoSequence
    const row = sequence?.rows[index]
    if (!sequence || !row || scene !== 'viewer') return
    cancelPhotoRequest()
    if (index === sequence.index) return
    const token = photoRequest
    pendingPhotoIndex = index
    try {
      const target = await command('library_get_case', { caseId: 'item:' + row.itemId })
      if (photoRequest !== token || scene !== 'viewer' || !photoSequence) return
      if (!matchesSequencePhoto(target, row.itemId)) {
        report(tr('照片已离线，请重新扫描目录。', 'Photo unavailable. Rescan the folder.'))
        return false
      }
      lastVisualCaseId = target.summary.caseId
      selectedId = target.summary.caseId
      detail = target
      photoSequence = { rows: photoSequence.rows, index }
      changePage(0, row.itemId)
    } catch (error) {
      if (photoRequest === token) {
        report(error)
        return false
      }
    } finally {
      if (photoRequest === token) pendingPhotoIndex = null
    }
  }

  function handleSaveRecipe(itemId: string, recipe: EditRecipe): boolean {
    editRecipes = upsertEditRecipe(editRecipes, itemId, recipe)
    if (native) {
      const numId = Number(itemId)
      if (Number.isSafeInteger(numId) && numId > 0) {
        const recipeJson = isRecipeModified(recipe) ? JSON.stringify(recipe) : null
        void command('library_save_recipe', { itemId: numId, recipeJson }).catch(report)
      }
    }
    return true
  }

  async function toggleViewerPick(itemId: string, nextPicked: boolean) {
    if (photoSequence?.rows[photoSequence.index].itemId === itemId) {
      const { rows, index } = photoSequence
      const next = rows.slice()
      next[index] = { ...rows[index], picked: nextPicked }
      photoSequence = { rows: next, index }
    }
    if (detail) {
      detail = {
        ...detail,
        visualItems: detail.visualItems.map((it) =>
          it.itemId === itemId ? { ...it, picked: nextPicked } : it
        ),
        summary: detail.summary.caseId === `item:${itemId}`
          ? { ...detail.summary, pickedCount: nextPicked ? 1 : 0 }
          : detail.summary
      }
    }
    if (!native) return
    const numId = Number(itemId)
    if (!Number.isSafeInteger(numId) || numId <= 0) return
    try {
      await command('library_pick', { id: numId, picked: nextPicked })
      await refresh().catch(() => {})
    } catch (e) {
      report(e)
    }
  }

  async function revealItemById(itemId: string) {
    if (!native) return
    const numId = Number(itemId)
    if (!Number.isSafeInteger(numId) || numId <= 0) return
    await command('library_reveal_item', { itemId: numId }).catch(report)
  }

  async function batchPickItems(itemIds: string[], picked: boolean) {
    if (!native) return
    let updated = 0
    for (const raw of itemIds) {
      const numId = Number(raw)
      if (Number.isSafeInteger(numId) && numId > 0) {
        await command('library_pick', { id: numId, picked }).catch(report)
        updated++
      }
    }
    if (updated > 0) {
      await refresh().catch(() => {})
      notifyInfo(appSettings.locale === 'en' ? `Marked ${updated} items as picked.` : `已将 ${updated} 项加入精选。`)
    }
  }

  async function batchEnqueueCases(caseIds: string[]) {
    for (const cid of caseIds.slice(0, 40)) {
      await enqueueCaseAudio(cid)
    }
  }

  async function batchComposeCases(caseIds: string[]) {
    if (!native) {
      compose(null, false, 'composer')
      return
    }
    const collectedIds: string[] = []
    const seen = new Set<string>()
    const visualItems: VisualItem[] = []
    const audioSlices: CaseDetail['audioSlices'] = []
    for (const cid of new Set(caseIds.slice(0, 40))) {
      const loaded = await command('library_get_case', { caseId: cid }).catch(() => null)
      if (!loaded) continue
      const visuals = new Map(loaded.visualItems.map(v => [v.itemId, v]))
      const audio = new Map(loaded.audioSlices.map(s => [s.itemId, s]))
      for (const id of loaded.itemIds) {
        if (seen.has(id)) continue
        seen.add(id)
        collectedIds.push(id)
        const visual = visuals.get(id)
        const slice = audio.get(id)
        if (visual) visualItems.push(visual)
        if (slice) audioSlices.push(slice)
      }
    }
    const draftDetail: CaseDetail = {
      summary: {
        caseId: '',
        archiveNo: 'DRAFT',
        title: `MIXED CASE (${collectedIds.length})`,
        kind: 'mixed',
        itemCount: collectedIds.length,
        pickedCount: 0,
        online: true
      },
      itemIds: collectedIds,
      audioSlices,
      visualItems
    }
    compose(draftDetail, true, 'composer')
  }

  async function openVisualFromItemId(itemId: number) {
    if (itemCases.length > 0) browseMode = 'items'
    const loaded = await select(`item:${itemId}`).catch(report)
    if (loaded && loaded.visualItems.length > 0) {
      changePage(0, loaded.visualItems[0].itemId)
      viewerAutoSlideshow = false
      scene = 'viewer'
    }
  }

  async function openVideoFromItemId(itemId: number) {
    if (itemCases.length > 0) browseMode = 'items'
    const loaded = await select(`item:${itemId}`).catch(report)
    if (loaded && loaded.visualItems.length > 0) {
      await playVideo(loaded.visualItems[0].itemId)
    }
  }

  async function openViewerFromMast() {
    let target = detail && detail.visualItems.length > 0 ? detail : null
    if (!target) {
      const candidateId =
        (lastVisualCaseId &&
          (groupCases.some((c) => c.caseId === lastVisualCaseId) ||
            itemCases.some((c) => c.caseId === lastVisualCaseId))
          ? lastVisualCaseId
          : null) ??
        groupCases.find((c) => c.kind !== 'audio' && c.online)?.caseId ??
        itemCases.find((c) => c.kind !== 'audio' && c.online)?.caseId ??
        groupCases.find((c) => c.kind !== 'audio')?.caseId ??
        itemCases.find((c) => c.kind !== 'audio')?.caseId ??
        null
      if (!candidateId) return
      if (candidateId.startsWith('item:')) browseMode = 'items'
      else browseMode = 'groups'
      target = (await select(candidateId).catch(report)) ?? null
    }
    if (!target || target.visualItems.length === 0) return
    const rememberedIdx = photoReturnIndex(target.visualItems, lastPhotoId)
    const idx = rememberedIdx >= 0 ? rememberedIdx : target.visualItems.findIndex((v) => v.kind === 'photo')
    const chosenIdx = idx >= 0 ? idx : 0
    const item = target.visualItems[chosenIdx]
    if (!item) return
    if (item.kind === 'video') {
      void playVideo(item.itemId)
    } else {
      changePage(chosenIdx, item.itemId)
      scene = 'viewer'
    }
  }

  async function playVideo(id: string) {
    if (startingVideo || video) return
    const item = detail?.visualItems.find(v => v.itemId === id && v.kind === 'video')
    if (!item?.online || !item.url) return report(tr('视频离线或格式暂不支持，请检查目录并重新扫描。', 'Video unavailable. Check the file format and rescan the folder.'))
    startingVideo = true
    try {
      await session.enterVideo()
      termOpen = false
      video = item
      scene = 'video'
    } catch (e) {
      report(e)
      await session.leaveVideo().catch(report)
    } finally {
      startingVideo = false
    }
  }

  function switchVideo(id: string) {
    const next = detail?.visualItems.find(v => v.itemId === id && v.kind === 'video' && v.online && v.url)
    if (!next) return report(tr('目标视频离线或不可用。','This video is offline or unavailable.'))
    video = next
  }

  function setHostTheme(nextTheme: 'light' | 'dark') {
    if (styleConfig.theme === nextTheme) return
    handleStyleChange({ ...styleConfig, theme: nextTheme }, true)
  }

  let draggingDeckSeek = false
  let lastDeckSeekAt = 0
  function seekFromDeckPointer(e: PointerEvent, force = false) {
    const el = e.currentTarget as HTMLElement | null
    const dur = audioState.durationUs ?? 0
    if (!el || dur <= 0) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    const now = performance.now()
    if (!force && now - lastDeckSeekAt < 45) return
    lastDeckSeekAt = now
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    session.control('seek', Math.round(frac * dur)).catch(report)
  }

  function formatTimeUsSigned(us: number | null | undefined, negative = false): string {
    if (!us || us <= 0) return negative ? '-00:00' : '00:00'
    return `${negative ? '-' : ''}${formatTimeUs(us)}`
  }

  function closeVideo(failed = false) {
    if (!video) return
    video = null
    const previous = photoReturnIndex(detail?.visualItems ?? [], lastPhotoId)
    if (previous >= 0) visualIndex = previous
    scene = previous >= 0 ? 'viewer' : 'archive'
    session.leaveVideo().catch(report)
    if (failed) report(tr('无法播放此视频，请检查源文件和系统解码支持。','Cannot play video. Check the file and installed codecs.'))
  }

  async function selectCaseFromTerminal(caseId: string, inspect: boolean) {
    if (!cases.some(c => c.caseId === caseId)) {
      if (itemCases.some(c => c.caseId === caseId)) browseMode = 'items'
      else if (groupCases.some(c => c.caseId === caseId)) browseMode = 'groups'
      await tick()
    }
    archiveInspecting = inspect
    if (inspect) {
      scene = 'archive'
      archiveLayout = 'room'
    }
    await select(caseId).catch(report)
  }

  async function playCaseFromTerminal(caseId: string) {
    const loaded = await select(caseId).catch(report)
    if (loaded && loaded.audioSlices.length > 0) {
      await loadAlbumWithPrefs(loaded, 0).catch(report)
    } else {
      report(tr('该档案盒暂无可播放音频分轨。','No playable audio in this case.'))
    }
  }

  function handleTerminalAudioAction(action: 'play' | 'pause' | 'toggle' | 'next' | 'prev') {
    if (action === 'play' || action === 'pause') {
      session.control(action).catch(report)
    } else if (action === 'toggle') {
      toggleMusic()
    } else if (action === 'next' && queue.length > 0) {
      if (trackIndex + 1 < queue.length) changeTrack(trackIndex + 1)
      else if (playbackPrefs.repeatMode === 'all') changeTrack(0)
    } else if (action === 'prev' && queue.length > 0) {
      if (trackIndex > 0) changeTrack(trackIndex - 1)
      else if (playbackPrefs.repeatMode === 'all') changeTrack(queue.length - 1)
    }
  }

  function handleHostKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || startingVideo || busy) return
    if (video && e.key.startsWith('Media')) return
    if (e.key === 'MediaPlayPause') {
      e.preventDefault()
      toggleMusic()
      return
    }
    if (e.key === 'MediaTrackNext' && queue.length > 0) {
      e.preventDefault()
      const nextIdx = playbackPrefs.repeatMode === 'all' && trackIndex + 1 >= queue.length ? 0 : trackIndex + 1
      if (nextIdx < queue.length) changeTrack(nextIdx)
      return
    }
    if (e.key === 'MediaTrackPrevious' && queue.length > 0) {
      e.preventDefault()
      const prevIdx = playbackPrefs.repeatMode === 'all' && trackIndex <= 0 ? queue.length - 1 : trackIndex - 1
      if (prevIdx >= 0) changeTrack(prevIdx)
      return
    }
    if (e.key === 'MediaStop' && playing) {
      e.preventDefault()
      session.control('pause').catch(report)
      return
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault()
      if (e.repeat) return
      termOpen = false
      if (video) closeVideo()
      searchOpen = !searchOpen
      if (searchOpen) settingsOpen = false
      return
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === ',') {
      e.preventDefault()
      if (e.repeat) return
      termOpen = false
      if (video) closeVideo()
      settingsOpen = !settingsOpen
      if (settingsOpen) searchOpen = false
      return
    }
    if (searchOpen && e.key === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      searchOpen = false
      return
    }
    if (settingsOpen && e.key === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      settingsOpen = false
      return
    }
    if (settingsOpen || searchOpen || viewerSlideshowActive) return
    const target = e.target as HTMLElement | null
    const isInput = Boolean(
      target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
    )
    if (
      !isInput &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      e.key === '/' &&
      scene !== 'video' &&
      !searchOpen &&
      !settingsOpen
    ) {
      e.preventDefault()
      searchOpen = true
      return
    }
    if (e.code !== 'Backquote' || e.ctrlKey || e.metaKey || e.altKey) return
    if (isInput) return
    if (scene === 'video') return
    e.preventDefault()
    if (e.repeat) return
    termOpen = !termOpen
  }

  async function locateSearchHit(hit: GlobalSearchHit) {
    if (hit.caseId.startsWith('item:')) {
      if (browseMode !== 'items') await handleBrowseModeChange('items')
    } else {
      if (browseMode !== 'groups') await handleBrowseModeChange('groups')
    }
    scene = 'archive'
    await select(hit.caseId).catch(report)
  }

  async function playSearchHit(hit: GlobalSearchHit) {
    if (hit.itemId && hit.kind === 'audio') {
      await playItemContext(hit.itemId)
    } else {
      playCase(hit.caseId, 0)
    }
  }

  async function enqueueSearchHit(hit: GlobalSearchHit) {
    await enqueueCaseAudio(hit.caseId)
  }

  async function openVisualSearchHit(hit: GlobalSearchHit) {
    if (hit.caseId.startsWith('item:') && hit.itemId) {
      await openVisualFromItemId(hit.itemId)
      return
    }
    const loaded = await select(hit.caseId).catch(report)
    if (loaded && loaded.visualItems.length > 0) {
      const idx = loaded.visualItems.findIndex((v) => v.kind === 'photo')
      const useIdx = idx >= 0 ? idx : 0
      changePage(useIdx, loaded.visualItems[useIdx].itemId)
      viewerAutoSlideshow = false
      scene = 'viewer'
    }
  }

  async function openVideoSearchHit(hit: GlobalSearchHit) {
    if (hit.caseId.startsWith('item:') && hit.itemId) {
      await openVideoFromItemId(hit.itemId)
      return
    }
    const loaded = await select(hit.caseId).catch(report)
    const vid = loaded?.visualItems.find((v) => v.kind === 'video' && v.online)
    if (vid) await playVideo(vid.itemId)
  }

  function updateAppSettings(next: AppSettings) {
    const prevTray = appSettings.closeToTray
    appSettings = saveAppSettings(next)
    if (native && appSettings.closeToTray !== prevTray) {
      void invoke('app_set_close_to_tray', { enabled: appSettings.closeToTray }).catch(() => {})
    }
  }

  let lastSmtcSig = ''
  $effect(() => {
    const status = playing ? 'playing' : track ? 'paused' : 'closed'
    const title = track ?? ''
    const artist = album?.summary.title ?? (title ? 'AarE Archive' : '')
    const albumTitle = album?.summary.archiveNo ?? ''
    const canPrev = queue.length > 0 && (playbackPrefs.repeatMode === 'all' || trackIndex > 0)
    const canNext = queue.length > 0 && (playbackPrefs.repeatMode === 'all' || trackIndex + 1 < queue.length)

    if (native) {
      const sig = `${status}|${title}|${artist}|${albumTitle}|${canPrev ? 1 : 0}|${canNext ? 1 : 0}`
      if (sig !== lastSmtcSig) {
        lastSmtcSig = sig
        void invoke('app_update_smtc', {
          payload: { title, artist, album: albumTitle, status, canPrev, canNext }
        }).catch(() => {})
      }
    }

    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || video || startingVideo) return
    const ms = navigator.mediaSession
    ms.playbackState = playing ? 'playing' : track ? 'paused' : 'none'
    if (typeof MediaMetadata !== 'undefined' && track) {
      ms.metadata = new MediaMetadata({
        title,
        artist: artist || 'AarE Archive',
        album: albumTitle
      })
    }
    ms.setActionHandler('play', () => { session.control('play').catch(report) })
    ms.setActionHandler('pause', () => { session.control('pause').catch(report) })
    ms.setActionHandler('previoustrack', () => {
      if (queue.length === 0) return
      const prevIdx = playbackPrefs.repeatMode === 'all' && trackIndex <= 0 ? queue.length - 1 : trackIndex - 1
      if (prevIdx >= 0) changeTrack(prevIdx)
    })
    ms.setActionHandler('nexttrack', () => {
      if (queue.length === 0) return
      const nextIdx = playbackPrefs.repeatMode === 'all' && trackIndex + 1 >= queue.length ? 0 : trackIndex + 1
      if (nextIdx < queue.length) changeTrack(nextIdx)
    })
    return () => {
      ms.setActionHandler('play', null)
      ms.setActionHandler('pause', null)
      ms.setActionHandler('previoustrack', null)
      ms.setActionHandler('nexttrack', null)
    }
  })

  let lastWindowTitle = ''
  $effect(() => {
    const nextTitle = formatWindowTitle({
      scene,
      playing,
      trackTitle: track ?? null,
      videoTitle: video?.title ?? null,
      selectedArchiveNo: selectedSummary?.archiveNo ?? null,
      selectedTitle: selectedSummary?.title ?? null
    })
    if (nextTitle === lastWindowTitle) return
    lastWindowTitle = nextTitle
    if (typeof document !== 'undefined') document.title = nextTitle
    if (native) {
      void invoke('app_set_window_title', { title: nextTitle }).catch(() => {})
    }
  })

  async function clearNativeCacheAndRefresh() {
    const res = await command('library_clear_cache', {})
    await refresh().catch(() => {})
    notifyInfo(
      `${ui.settings.clearedPrefix}: ${res.removedFiles} ${ui.settings.filesUnit} · ${formatCacheBytes(res.freedBytes)}`
    )
    return res
  }
</script>

<svelte:window onkeydown={handleHostKeydown} onpagehide={() => { session.checkpoint() }} />
<div class="host rhine-theme" class:is-dark={styleConfig.theme === 'dark'} class:no-grain={!appSettings.globalGrain}>
  {#if scene !== 'video' && !(scene === 'viewer' && viewerSlideshowActive)}
    <header class="mast" inert={busy || startingVideo}>
      <span class="cross tl">+</span>
      <span class="cross tr">+</span>

      <div class="mast-left">
        <RhinEBrand theme={styleConfig.theme} playing={playing} />
        <nav class="mast-nav" aria-label={tr('主工作区', 'Primary scenes')}>
          <button
            type="button"
            class="nav-item"
            class:active={scene === 'archive'}
            onclick={() => { scene = 'archive' }}
          >
            <span class="n">01</span><span>{ui.nav.archive}</span>
          </button>
          <button
            type="button"
            class="nav-item"
            class:active={scene === 'composer'}
            onclick={() => compose(null, false, 'index')}
          >
            <span class="n">02</span><span>{ui.nav.library}</span>
          </button>
          <button
            type="button"
            class="nav-item"
            class:active={scene === 'viewer'}
            disabled={!hasAnyVisualCase}
            onclick={() => { void openViewerFromMast() }}
          >
            <span class="n">03</span><span>{ui.nav.viewer}</span>
          </button>
          <button
            type="button"
            class="nav-item"
            class:active={scene === 'signal'}
            onclick={() => { scene = 'signal' }}
          >
            <span class="n">04</span><span>{ui.nav.signal}</span>
          </button>
          <button
            type="button"
            class="nav-item"
            class:active={scene === 'style'}
            onclick={() => { scene = 'style' }}
          >
            <span class="n">05</span><span>{ui.nav.style}</span>
          </button>
          <button
            type="button"
            class="nav-item"
            class:active={settingsOpen}
            onclick={() => { settingsOpen = true }}
          >
            <span class="n">06</span><span>{ui.nav.settings}</span>
          </button>
        </nav>
      </div>

      <div class="mast-right">
        <button
          type="button"
          class="tool-btn search-trig"
          onclick={() => {
            settingsOpen = false
            searchOpen = true
          }}
        >
          ⌕ {ui.mast.searchBtn}
        </button>
        {#if !native}
          <span class="label">{ui.mast.browserPreview}</span>
        {/if}
        {#if selectedSummary && isEditableCustomCaseId(selectedSummary.caseId)}
          <button
            type="button"
            class="tool-btn"
            onclick={() => { if (detail && detail.summary.caseId === selectedSummary.caseId) compose(detail, false, 'composer') }}
          >
            {ui.mast.editCase}
          </button>
        {:else if selectedSummary && isFolderCaseId(selectedSummary.caseId)}
          <button
            type="button"
            class="tool-btn"
            onclick={() => { if (detail && detail.summary.caseId === selectedSummary.caseId) compose(detail, true, 'composer') }}
          >
            {ui.mast.saveAsCase}
          </button>
        {/if}
        <div class="mast-theme-switch" role="group" aria-label={tr('主题', 'Theme mode')}>
          <button
            type="button"
            class:active={styleConfig.theme === 'light'}
            onclick={() => setHostTheme('light')}
          >
            <i class="sq-ind"></i>{ui.mast.light}
          </button>
          <button
            type="button"
            class:active={styleConfig.theme === 'dark'}
            onclick={() => setHostTheme('dark')}
          >
            <i class="sq-ind"></i>{ui.mast.dark}
          </button>
        </div>
        <div class="clock" aria-hidden="true">
          <div class="time">{clockStr || '00:00:00'}</div>
          <div class="date">{dateStr || 'AARE · 2026'}</div>
        </div>
        {#if !native}
          <a class="tool-btn" href="?module=directory" onclick={openDirectory}>{ui.mast.index}</a>
        {/if}
      </div>
    </header>
  {/if}

  <div class="stage-slot" hidden={scene !== 'archive'} inert={busy || startingVideo}>
    <ArchiveRoom
      {cases}
      active={scene === 'archive' && !settingsOpen && !searchOpen && !termOpen}
      selectedCaseId={selectedId}
      selectedDetail={detail}
      {loadingDetail}
      activeAudioItemId={audioState.currentItemId}
      audioPlaying={playing}
      theme={styleConfig.theme}
      locale={appSettings.locale}
      showFooterThemeSwitch={false}
      {browseMode}
      onBrowseModeChange={handleBrowseModeChange}
      layout={archiveLayout}
      onLayoutChange={next => { archiveLayout = next; patchSessionState({ archiveLayout: next }) }}
      inspecting={archiveInspecting}
      onInspectChange={next => { archiveInspecting = next }}
      inspectAvoidRect={termRect}
      onStatInTerminal={archiveNo => {
        termOpen = true
        termExternalCmd = { seq: ++termCmdSeq, cmd: `stat ${archiveNo}` }
      }}
      {styleConfig}
      onStyleChange={handleStyleChange}
      onSelectCase={id => select(id).catch(report)}
      onPlayCaseAudio={playCase}
      onEnqueueCaseAudio={enqueueCaseAudio}
      onTogglePickItem={toggleViewerPick}
      onRevealItem={revealItemById}
      onBatchPick={batchPickItems}
      onBatchCompose={batchComposeCases}
      onBatchEnqueue={batchEnqueueCases}
      onOpenVisualItem={openArchivePhoto}
      onOpenVideoItem={(_, id) => playVideo(id)}
      onStartSlideshow={appSettings.albumSlideshow ? startCaseSlideshow : undefined}
      onRequestCreateCase={() => compose(null, false, 'composer')}
      onAddFolder={() => addFolder().catch(report)}
      onOpenSignal={() => { scene = 'signal' }}
      onOpenStyle={() => { scene = 'style' }}
    />
  </div>

  {#if scene === 'style'}
    <div class="stage-slot" inert={busy || startingVideo}>
      <StylePanel
        config={styleConfig}
        locale={appSettings.locale}
        active={!settingsOpen && !searchOpen && !termOpen}
        onChange={handleStyleChange}
        onBack={() => { scene = 'archive' }}
      />
    </div>
  {:else if scene === 'composer'}
    <div class="stage-slot">
      <CaseComposer
        detail={editing}
        {customCases}
        cloneSource={composerCloneSource}
        initialTab={composerInitialTab}
        theme={styleConfig.theme}
        locale={appSettings.locale}
        onPlayItem={(id, ctx) => { void playItemContext(id, ctx) }}
        onEnqueueItem={id => { void enqueueNumericItem(id) }}
        onOpenPhotoItem={id => { void openVisualFromItemId(id) }}
        onOpenVideoItem={id => { void openVideoFromItemId(id) }}
        onSave={saveCase}
        onSaveAndSlideshow={saveCaseAndSlideshow}
        onDelete={deleteCase}
        onSelectExistingCase={id => { void selectComposerCase(id) }}
        onClose={() => returnFromComposer(selectedId).catch(report)}
        onChange={() => refresh().catch(report)}
      />
    </div>
  {:else if scene === 'viewer' && detail}
    <div class="stage-slot viewer" class:full={viewerSlideshowActive} inert={startingVideo}>
      <PhotoViewer
        items={detail.visualItems}
        index={visualIndex}
        {photoSequence}
        {pendingPhotoIndex}
        onSequenceRequest={requestArchivePhoto}
        onRequestEdit={cancelPhotoRequest}
        active={!settingsOpen && !searchOpen && !termOpen}
        caseStyle="plain"
        caseSkin={styleConfig.caseSkin}
        playUnboxOnOpen={appSettings.unboxOnOpen}
        theme={styleConfig.theme}
        locale={appSettings.locale}
        onThemeChange={setHostTheme}
        mode="browse"
        hasEditCapability={true}
        initialRecipes={editRecipes}
        autoStartSlideshow={viewerAutoSlideshow}
        soundtrackTitle={track ?? detail.audioSlices[0]?.assetPath.split(/[\\/]/).pop() ?? null}
        soundtrackPlaying={playing}
        soundtrackTrackCount={queue.length > 0 ? queue.length : detail.audioSlices.length}
        onIndexChange={changePage}
        onOpenVideo={playVideo}
        onTogglePick={toggleViewerPick}
        onSaveRecipe={handleSaveRecipe}
        onSlideshowActiveChange={(active) => {
          viewerSlideshowActive = active
          if (!active) viewerAutoSlideshow = false
        }}
        onSlideshowAudioPlay={() => {
          if (album?.summary.caseId === detail?.summary.caseId) {
            session.control('play').catch(report)
          } else if (detail && detail.audioSlices.length > 0) {
            loadAlbumWithPrefs(detail, 0, true).catch(report)
          }
        }}
        onSlideshowAudioPause={() => {
          session.control('pause').catch(report)
        }}
        onSlideshowAudioNext={() => {
          if (queue.length > 0) {
            const base = trackIndex >= 0 ? trackIndex : 0
            changeTrack((base + 1) % queue.length)
          }
        }}
        onSlideshowAudioPrev={() => {
          if (queue.length > 0) {
            const base = trackIndex >= 0 ? trackIndex : 0
            changeTrack((base - 1 + queue.length) % queue.length)
          }
        }}
        onClose={() => {
          if (!startingVideo) {
            viewerSlideshowActive = false
            viewerAutoSlideshow = false
            scene = 'archive'
          }
        }}
      />
    </div>
  {:else if scene === 'video' && video}
    <div class="stage-slot full">
      <VideoStage
        locale={appSettings.locale}
        active={!settingsOpen && !searchOpen && !termOpen}
        item={video}
        videos={caseVideos}
        {queue}
        currentId={audioState.currentItemId}
        theme={styleConfig.theme}
        volume={volumeState.volume}
        muted={volumeState.muted}
        onTrack={changeTrack}
        onSelectVideo={switchVideo}
        onChangeVolume={setVolume}
        onToggleMute={toggleMute}
        onClose={() => closeVideo()}
        onFailure={() => closeVideo(true)}
      />
    </div>
  {:else if scene === 'signal'}
    <div class="stage-slot">
      <SignalPanel
        {audioState}
        {telemetry}
        {queue}
        active={!settingsOpen && !searchOpen && !termOpen}
        trackTitles={titles}
        caseTitle={album?.summary.title}
        archiveNo={album?.summary.archiveNo}
        theme={styleConfig.theme}
        locale={appSettings.locale}
        renderQuality={styleConfig.renderQuality}
        embedded={true}
        oscilloscopeEnabled={scope}
        volume={volumeState.volume}
        muted={volumeState.muted}
        repeatMode={playbackPrefs.repeatMode}
        shuffle={playbackPrefs.shuffle}
        replayGainMode={playbackPrefs.replayGainMode}
        {eqConfig}
        {outputDevices}
        {switchingOutputDevice}
        onRefreshOutputDevices={refreshOutputDevices}
        onSelectOutputDevice={selectOutputDevice}
        onToggleOscilloscope={setScope}
        onChangeVolume={setVolume}
        onToggleMute={toggleMute}
        onSelectTrack={changeTrack}
        onToggleShuffle={() => { void toggleShuffle() }}
        onCycleRepeat={cycleRepeat}
        onChangeReplayGain={changeReplayGain}
        onChangeEq={changeEqConfig}
        onReorderQueue={(from, to) => { void reorderLiveQueue(from, to) }}
        onRemoveQueueTrack={idx => { void removeLiveQueueTrack(idx) }}
        onClearQueue={() => { void clearLiveQueue() }}
        onPlay={() => { session.control('play').catch(report) }}
        onPause={() => { session.control('pause').catch(report) }}
        onSeek={us => session.control('seek', us).catch(report)}
        onBack={() => { setScope(false); scene = 'archive' }}
      />
    </div>
  {/if}

  {#if (scene === 'archive' || scene === 'composer' || (scene === 'viewer' && !viewerSlideshowActive) || scene === 'style') && album && track}
    {@const durUs = audioState.durationUs ?? 0}
    {@const posUs = Math.min(durUs || Infinity, playing ? (telemetry?.presentationTimeUs ?? audioState.positionUs ?? 0) : (audioState.positionUs ?? 0))}
    {@const pct = durUs > 0 ? Math.min(100, Math.max(0, (posUs / durUs) * 100)) : 0}
    <footer class="mini-deck" inert={startingVideo}>
      <div class="deck-controls">
        <button
          aria-label={tr('上一曲', 'Previous track')}
          disabled={queue.length === 0 || (playbackPrefs.repeatMode !== 'all' && trackIndex <= 0)}
          onclick={() => changeTrack(playbackPrefs.repeatMode === 'all' && trackIndex <= 0 ? queue.length - 1 : trackIndex - 1)}
        >
          |◀
        </button>
        <button class="play" onclick={toggleMusic}>{playing ? '❚❚' : '▶'}</button>
        <button
          aria-label={tr('下一曲', 'Next track')}
          disabled={queue.length === 0 || (playbackPrefs.repeatMode !== 'all' && trackIndex + 1 >= queue.length)}
          onclick={() => changeTrack(playbackPrefs.repeatMode === 'all' && trackIndex + 1 >= queue.length ? 0 : trackIndex + 1)}
        >
          ▶|
        </button>
      </div>
      <span class="deck-time">{formatTimeUs(posUs)}</span>
      <div
        class="deck-seek"
        role="slider"
        tabindex="0"
        aria-label={tr('播放进度', 'Seek audio position')}
        aria-valuemin={0}
        aria-valuemax={durUs}
        aria-valuenow={posUs}
        onpointerdown={(e) => {
          draggingDeckSeek = true
          ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
          seekFromDeckPointer(e, true)
        }}
        onpointermove={(e) => {
          if (draggingDeckSeek) seekFromDeckPointer(e)
        }}
        onpointerup={(e) => {
          if (draggingDeckSeek) seekFromDeckPointer(e, true)
          draggingDeckSeek = false
        }}
        onpointercancel={() => { draggingDeckSeek = false }}
        onkeydown={(e) => {
          if (durUs <= 0) return
          const stepUs = 5_000_000
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
            e.preventDefault()
            session.control('seek', Math.min(durUs, posUs + stepUs)).catch(report)
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
            e.preventDefault()
            session.control('seek', Math.max(0, posUs - stepUs)).catch(report)
          } else if (e.key === 'Home') {
            e.preventDefault()
            session.control('seek', 0).catch(report)
          } else if (e.key === 'End') {
            e.preventDefault()
            session.control('seek', durUs).catch(report)
          }
        }}
      >
        <div class="seek-meta">
          <span class="deck-tag">{album.summary.archiveNo}</span>
          <span class="track">{track}</span>
        </div>
        <div class="seek-rail">
          <div class="seek-elapsed" style={`width:${pct.toFixed(2)}%`}></div>
          <span class="seek-head" style={`left:${pct.toFixed(2)}%`}></span>
        </div>
      </div>
      <span class="deck-time muted">{durUs > 0 ? formatTimeUsSigned(Math.max(0, durUs - posUs), true) : '--:--'}</span>
      <div class="deck-vol" class:is-muted={volumeState.muted}>
        <button
          type="button"
          class="vol-mute-btn"
          class:active={volumeState.muted}
          onclick={toggleMute}
          title={volumeState.muted ? tr('取消静音','Unmute') : tr('静音','Mute')}
        >
          {volumeState.muted ? tr('静音', 'MUTE') : tr('音量','VOL')}
        </button>
        <div
          class="vol-rail-hit"
          role="slider"
          tabindex="0"
          aria-label={tr('主音量', 'Master audio volume')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((volumeState.muted ? 0 : volumeState.volume) * 100)}
          onpointerdown={(e) => {
            draggingDeckVolume = true
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
            volumeFromDeckPointer(e)
          }}
          onpointermove={(e) => {
            if (draggingDeckVolume) volumeFromDeckPointer(e)
          }}
          onpointerup={() => { draggingDeckVolume = false }}
          onpointercancel={() => { draggingDeckVolume = false }}
          onwheel={(e) => {
            e.preventDefault()
            setVolume(volumeState.volume + (e.deltaY < 0 ? 0.05 : -0.05))
          }}
          onkeydown={(e) => {
            if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
              e.preventDefault()
              setVolume(volumeState.volume + 0.05)
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
              e.preventDefault()
              setVolume(volumeState.volume - 0.05)
            }
          }}
        >
          <div class="vol-rail">
            <div
              class="vol-fill"
              style={`width:${((volumeState.muted ? 0 : volumeState.volume) * 100).toFixed(1)}%`}
            ></div>
            <span
              class="vol-knob"
              style={`left:${((volumeState.muted ? 0 : volumeState.volume) * 100).toFixed(1)}%`}
            ></span>
          </div>
        </div>
        <span class="vol-num">
          {volumeState.muted ? '0%' : `${Math.round(volumeState.volume * 100)}%`}
        </span>
      </div>
      <button class="deck-sig-btn" onclick={() => { scene = 'signal' }}>{tr('04 信号台 ↗', '04 SIGNAL ↗')}</button>
    </footer>
  {/if}

  {#if scene !== 'video' && !(scene === 'viewer' && viewerSlideshowActive) && !busy && !startingVideo}
    <TerminalPanel
      locale={appSettings.locale}
      context={terminalContext}
      open={termOpen}
      onToggleOpen={next => { termOpen = next }}
      onSelectCase={(id, inspect) => { void selectCaseFromTerminal(id, inspect) }}
      onSwitchScene={next => {
        if (next === 'viewer') void openViewerFromMast()
        else if (next === 'composer') compose(null, false, 'index')
        else scene = next
      }}
      onSwitchLayout={next => { archiveLayout = next; patchSessionState({ archiveLayout: next }) }}
      onSwitchBrowseMode={next => { void handleBrowseModeChange(next) }}
      onSwitchTheme={setHostTheme}
      onSwitchStudioPreset={presetId => handleStyleChange(applyStudioPreset(styleConfig, presetId))}
      onAudioAction={handleTerminalAudioAction}
      onPlayCase={id => { void playCaseFromTerminal(id) }}
      onSetVolume={setVolume}
      onSetMuted={setMuted}
      onToggleMute={toggleMute}
      onTriggerScan={() => { void addFolder().catch(report) }}
      onRectChange={rect => { termRect = rect }}
      externalCommand={termExternalCmd}
    />
  {/if}

  {#if settingsOpen}
    <SettingsModal
      settings={appSettings}
      theme={styleConfig.theme}
      {native}
      onUpdateSettings={updateAppSettings}
      onThemeChange={setHostTheme}
      onFetchCacheStats={native ? () => command('library_cache_stats', {}) : undefined}
      onClearCache={native ? clearNativeCacheAndRefresh : undefined}
      onClose={() => { settingsOpen = false }}
    />
  {/if}

  {#if searchOpen}
    <GlobalSearchModal
      {groupCases}
      {itemCases}
      {native}
      theme={styleConfig.theme}
      locale={appSettings.locale}
      onClose={() => { searchOpen = false }}
      onLocateHit={locateSearchHit}
      onPlayHit={playSearchHit}
      onEnqueueHit={enqueueSearchHit}
      onOpenVisualHit={openVisualSearchHit}
      onOpenVideoHit={openVideoSearchHit}
    />
  {/if}

  {#if dropHovering}
    <div class="drop-overlay" role="status" aria-live="polite">
      <div class="drop-box">
        <span class="sq-acc"></span>
        <b>{ui.mast.dropTitle}</b>
        <small>{ui.mast.dropSub}</small>
      </div>
    </div>
  {/if}

  {#if busy || startingVideo}<div class="loading" role="status">{busy ? tr('正在加载档案…', 'Loading archive…') : tr('正在打开视频…', 'Opening video…')}</div>{/if}
  {#if message}
    <div class="notice" role="alert">{message}<button aria-label={tr('关闭提示', 'Dismiss notification')} onclick={() => { window.clearTimeout(noticeTimer); message = ''; messageIsError = false }}>×</button></div>
  {/if}
  {#if appSettings.globalGrain && scene !== 'viewer' && scene !== 'video'}
    <div class="rhine-grain-overlay" aria-hidden="true"></div>
  {/if}
</div>

<style>
  .host {
    --h-bg: var(--rh-bg);
    --h-fg: var(--rh-fg);
    --h-muted: var(--rh-muted);
    --h-mark: var(--rh-mark);
    --h-hair: var(--rh-hair);
    --h-accent: var(--rh-accent);

    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr) auto;
    height: 100dvh;
    width: 100vw;
    overflow: hidden;
    background: var(--h-bg);
    color: var(--h-fg);
    font: 11px var(--rh-font);
  }

  .host * {
    border-radius: 0;
    box-sizing: border-box;
  }

  .mast {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    min-width: 0;
    height: 73px;
    padding: 0 18px;
    background: var(--h-bg);
    border-bottom: 1px solid var(--h-hair);
    overflow: hidden;
    z-index: 20;
  }

  .mast-theme-switch {
    display: inline-flex;
    border: 1px solid var(--rh-line-faint);
    background: var(--rh-panel);
  }

  .mast-theme-switch button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 8px;
    border: none;
    background: transparent;
    color: var(--h-muted);
    font: inherit;
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.1em;
    cursor: pointer;
    white-space: nowrap;
  }

  .mast-theme-switch button .sq-ind {
    width: 5px;
    height: 5px;
    background: transparent;
    border: 1px solid currentColor;
  }

  .mast-theme-switch button.active {
    background: var(--h-fg);
    color: var(--h-bg);
  }

  .mast-theme-switch button.active .sq-ind {
    background: var(--h-accent);
    border-color: var(--h-accent);
  }

  .cross {
    position: absolute;
    top: 4px;
    font-size: 11px;
    color: var(--h-mark);
    line-height: 1;
  }
  .cross.tl { left: 8px; }
  .cross.tr { right: 8px; }

  .mast-left {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .mast-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
    min-width: 0;
  }

  .mast-nav {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    overflow: hidden;
  }

  .nav-item {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 7px 9px;
    border: none;
    background: transparent;
    color: var(--h-fg);
    font: inherit;
    font-size: 10px;
    letter-spacing: 0.08em;
    cursor: pointer;
    white-space: nowrap;
  }

  .nav-item .n {
    font-size: 9px;
    opacity: 0.68;
  }

  .nav-item:disabled {
    color: var(--h-muted);
    opacity: 0.45;
    cursor: default;
  }

  .nav-item:not(:disabled):hover {
    color: var(--h-accent);
  }

  .nav-item.active {
    position: relative;
    background: var(--h-fg);
    color: var(--h-bg);
    font-weight: 600;
  }

  .nav-item.active:hover {
    color: var(--h-bg);
  }

  .nav-item.active::after {
    content: '';
    position: absolute;
    top: -3px;
    right: -3px;
    width: 5px;
    height: 5px;
    background: var(--h-accent);
  }

  .clock {
    text-align: right;
    line-height: 1.15;
  }

  .clock .time {
    font-size: 14px;
    font-weight: 500;
  }

  .clock .date {
    font-size: 8px;
    color: var(--h-muted);
    letter-spacing: 0.12em;
  }

  .tool-btn {
    padding: 5px 10px;
    border: 1px solid var(--h-hair);
    background: transparent;
    color: var(--h-fg);
    font: inherit;
    font-size: 9.5px;
    letter-spacing: 0.1em;
    text-decoration: none;
    cursor: pointer;
    white-space: nowrap;
  }

  .tool-btn:hover {
    border-color: var(--h-accent);
    color: var(--h-accent);
  }

  .stage-slot {
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .stage-slot.full {
    grid-row: 1 / 4;
  }

  .viewer {
    min-height: 480px;
  }

  .mini-deck {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 56px;
    padding: 0 24px;
    color: var(--rh-fg);
    background: var(--rh-bg);
    border-top: 1px solid var(--rh-hair);
    z-index: 15;
  }

  .deck-controls {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .mini-deck button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    min-width: 28px;
    padding: 0 9px;
    border: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-fg);
    font: inherit;
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.1em;
    cursor: pointer;
    white-space: nowrap;
  }

  .mini-deck button:hover:not(:disabled) {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .mini-deck button:disabled {
    opacity: 0.32;
    cursor: default;
  }

  .mini-deck .play {
    background: var(--rh-fg);
    color: var(--rh-bg);
    border-color: var(--rh-fg);
    min-width: 34px;
  }

  .mini-deck .play:hover:not(:disabled) {
    background: var(--rh-accent);
    border-color: var(--rh-accent);
    color: var(--rh-on-accent);
  }

  .deck-time {
    font-size: 10.5px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.06em;
    color: var(--rh-fg);
    white-space: nowrap;
  }

  .deck-time.muted {
    color: var(--rh-muted);
  }

  .deck-seek {
    flex: 1;
    min-width: 0;
    display: grid;
    gap: 6px;
    padding: 4px 0;
    cursor: pointer;
  }

  .seek-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .deck-tag {
    padding: 1px 5px;
    background: var(--rh-fg);
    color: var(--rh-bg);
    font-size: 8.5px;
    font-weight: 700;
    letter-spacing: 0.12em;
    white-space: nowrap;
  }

  .seek-rail {
    position: relative;
    height: 2px;
    background: var(--rh-line-dim);
  }

  .seek-elapsed {
    position: absolute;
    left: 0;
    top: 0;
    height: 2px;
    background: var(--rh-fg);
  }

  .seek-head {
    position: absolute;
    top: 50%;
    width: 6px;
    height: 6px;
    transform: translate(-50%, -50%);
    background: var(--rh-accent);
  }

  .label {
    font-size: 9.5px;
    letter-spacing: 0.1em;
    color: var(--rh-muted);
    white-space: nowrap;
  }

  .track {
    flex: 1;
    min-width: 0;
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--rh-fg-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .deck-vol {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0 4px;
    flex-shrink: 0;
  }

  .deck-vol .vol-mute-btn {
    height: 22px;
    min-width: 38px;
    padding: 0 6px;
    font-size: 8.5px;
    letter-spacing: 0.1em;
  }

  .deck-vol .vol-mute-btn.active {
    background: var(--rh-fg);
    color: var(--rh-bg);
    border-color: var(--rh-fg);
  }

  .vol-rail-hit {
    width: 78px;
    height: 20px;
    display: grid;
    align-items: center;
    cursor: pointer;
    touch-action: none;
  }

  .vol-rail {
    position: relative;
    height: 2px;
    background: var(--rh-line-dim);
  }

  .vol-fill {
    position: absolute;
    left: 0;
    top: 0;
    height: 2px;
    background: var(--rh-accent);
  }

  .vol-knob {
    position: absolute;
    top: 50%;
    width: 6px;
    height: 10px;
    transform: translate(-50%, -50%);
    background: var(--rh-fg);
  }

  .deck-vol.is-muted .vol-knob {
    background: var(--rh-muted);
  }

  .vol-num {
    width: 32px;
    text-align: right;
    font-size: 9.5px;
    font-variant-numeric: tabular-nums;
    color: var(--rh-muted);
    letter-spacing: 0.04em;
  }

  .notice,
  .loading {
    position: fixed;
    z-index: 9999;
    inset: auto 50% 68px auto;
    transform: translateX(50%);
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 16px;
    border: 1px solid var(--rh-hair);
    border-left: 3px solid var(--rh-accent);
    background: var(--rh-fg);
    color: var(--rh-bg);
    font-size: 10.5px;
    letter-spacing: 0.08em;
    max-width: 80vw;
    width: max-content;
    overflow-wrap: anywhere;
  }

  .notice button {
    border: none;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 14px;
  }

  .loading {
    inset: 0;
    transform: none;
    display: grid;
    place-items: center;
    width: auto;
    max-width: none;
    background: color-mix(in srgb, var(--rh-bg) 92%, transparent);
    color: var(--rh-fg);
    border: none;
  }

  .search-trig {
    border-color: var(--rh-line-faint);
    color: var(--rh-fg);
    font-weight: 600;
  }

  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 9800;
    display: grid;
    place-items: center;
    background: rgba(11, 11, 11, 0.72);
    pointer-events: none;
  }

  .drop-box {
    display: grid;
    gap: 8px;
    place-items: center;
    padding: 28px 42px;
    border: 2px dashed var(--rh-accent);
    background: var(--rh-panel);
    color: var(--rh-fg);
    text-align: center;
  }

  .drop-box .sq-acc {
    width: 10px;
    height: 10px;
    background: var(--rh-accent);
  }

  .drop-box b {
    font-size: 13px;
    letter-spacing: 0.12em;
  }

  .drop-box small {
    font-size: 10px;
    color: var(--rh-muted);
  }

  @media (max-width: 1320px) {
    .clock {
      display: none;
    }
    .nav-item {
      padding: 6px 8px;
    }
  }

  @media (max-width: 1120px) {
    .nav-item .n {
      display: none;
    }
    .nav-item {
      padding: 6px 7px;
    }
  }
</style>
