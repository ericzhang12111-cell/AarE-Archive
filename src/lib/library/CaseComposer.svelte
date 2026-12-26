<script lang="ts">
  import { interfaceStyle } from '../style/interfacePreference.ts'
  import { libraryError } from './libraryError.ts'
  import { trackLabel } from '../style/trackLabel.ts'
  const fusion = $derived($interfaceStyle === 'fusion')
  import { invoke, isTauri } from '@tauri-apps/api/core'
  import { listen, type UnlistenFn } from '@tauri-apps/api/event'
  import { onMount, untrack } from 'svelte'
  import type { CaseDetail, CaseDraft, CaseSummary } from '../../shared/ipc.ts'
  import { size, type Page, type Row, type Stats } from '../../shared/library.ts'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import {
    groupManifestByMedia,
    isEditableCustomCaseId,
    normalizeMediaKind,
    pinItemAsCover,
    reorderIds,
    summarizeManifest
  } from './collections.ts'

  interface ScanProgressEvent {
    active: boolean
    rootId: number | null
    phase: string
    scanned: number
    added: number
    reused: number
    currentPath: string
  }

  interface Props {
    detail?: CaseDetail | null
    customCases?: CaseSummary[]
    cloneSource?: boolean
    initialTab?: 'index' | 'composer'
    theme?: 'light' | 'dark'
    locale?: AppLocale
    previewPage?: Page
    onPreviewRemoveRoot?: (rootId: number) => void
    onPreviewPruneDead?: () => number
    onPreviewTrashDuplicate?: (itemId: number) => void
    onPlayItem?: (itemId: number, contextIds?: number[]) => void
    onEnqueueItem?: (itemId: number) => void
    onOpenPhotoItem?: (itemId: number) => void
    onOpenVideoItem?: (itemId: number) => void
    onSave: (draft: CaseDraft) => Promise<void>
    onSaveAndSlideshow?: (draft: CaseDraft) => Promise<void>
    onDelete?: (caseId: string) => Promise<void>
    onSelectExistingCase?: (caseId: string | null) => void
    onClose: () => void
    onChange: () => void
  }

  let {
    detail,
    customCases = [],
    cloneSource = false,
    initialTab = 'composer',
    theme = 'light',
    locale = 'zh',
    previewPage,
    onPreviewRemoveRoot,
    onPreviewPruneDead,
    onPreviewTrashDuplicate,
    onPlayItem,
    onEnqueueItem,
    onOpenPhotoItem,
    onOpenVideoItem,
    onSave,
    onSaveAndSlideshow,
    onDelete,
    onSelectExistingCase,
    onClose,
    onChange
  }: Props = $props()
  const initial = untrack(() => detail)
  const native = isTauri()
  const isEn = $derived(locale === 'en')
  const tr = (zh: string, en: string) => isEn ? en : zh
  const kindsZh: Record<string, string> = {
    audio: '音频', photo: '照片', video: '视频', mixed: '混合', artbook: '画册', empty: '空盒', unknown: '未知',
    all: '全部', picked: '精选', duplicates: '重复', offline: '离线'
  }
  const mediaLabel = (kind: string, en = kind.toUpperCase()) => tr(kindsZh[kind] ?? kind, en)
  const phaseLabel = (phase?: string) => phase === 'walking' ? tr('读取目录', 'READING FILES')
    : phase === 'committing' ? tr('更新索引', 'UPDATING INDEX') : tr('准备中', 'PREPARING')
  const canPersist = $derived(native || Boolean(previewPage))
  let libraryTab = $state<'index' | 'composer'>(untrack(() => initialTab))
  let lastInitialTab = untrack(() => initialTab)
  $effect(() => {
    if (initialTab !== lastInitialTab) {
      lastInitialTab = initialTab
      libraryTab = initialTab
    }
  })
  const filename = (path: string) => path.split(/[\\/]/).pop() || path
  const SHORT_KINDS: Record<string, string> = { photo: 'PIC', audio: 'AUD', video: 'MV', unknown: '---' }
  const SCOPE_CHIPS = [
    ['all', 'ALL'],
    ['photo', 'PHOTO'],
    ['audio', 'AUDIO'],
    ['video', 'VIDEO'],
    ['picked', 'PICKED'],
    ['duplicates', 'DUPES'],
    ['offline', 'OFFLINE']
  ] as const

  function buildMetaFromDetail(src: CaseDetail | null | undefined) {
    const mapNames: Record<string, string> = {}
    const mapKinds: Record<string, string> = {}
    for (const item of src?.visualItems ?? []) {
      mapNames[item.itemId] = item.title
      mapKinds[item.itemId] = item.kind
    }
    for (const slice of src?.audioSlices ?? []) {
      mapNames[slice.itemId] = slice.title || filename(slice.assetPath)
      mapKinds[slice.itemId] = 'audio'
    }
    return { mapNames, mapKinds }
  }

  const initMeta = buildMetaFromDetail(initial)
  let loadedSig = ''
  let title = $state(initial?.summary.title ?? '')
  let style = $state<'rhine' | 'lab'>(initial?.summary.caseStyle === 'lab' ? 'lab' : 'rhine')
  let order = $state([...(initial?.itemIds ?? [])])
  let names = $state<Record<string, string>>(initMeta.mapNames)
  let kinds = $state<Record<string, string>>(initMeta.mapKinds)
  const chosen = $derived(new Set(order))
  const isEditingExisting = $derived(
    !cloneSource && isEditableCustomCaseId(detail?.summary.caseId)
  )
  const manifestSummary = $derived(summarizeManifest(order, kinds))
  const manifestCounts = $derived([
    manifestSummary.photoCount && `${manifestSummary.photoCount} ${tr('张照片', 'PIC')}`,
    manifestSummary.audioCount && `${manifestSummary.audioCount} ${tr('条音轨', 'AUD')}`,
    manifestSummary.videoCount && `${manifestSummary.videoCount} ${tr('段视频', 'VID')}`
  ].filter(Boolean).join(' · '))

  let dragFromIndex = $state<number | null>(null)
  let dragOverIndex = $state<number | null>(null)
  let confirmDelete = $state(false)

  let page = $state.raw<Page>({ roots: [], rows: [], total: 0, count: 0 })
  let query = $state('')
  let scope = $state<string>('all')
  let offset = $state(0)
  let revision = $state(0)
  let pending = $state<'scan' | 'pick' | 'save' | 'delete' | null>(null)
  const canSaveManifest = $derived(
    canPersist &&
      !pending &&
      title.trim().length > 0 &&
      order.length > 0 &&
      (cloneSource || detail?.summary.caseId !== '1')
  )
  let loading = $state(native)
  let error = $state('')
  let notice = $state<Record<AppLocale, string> | null>(null)
  const notify = (zh: string, en: string) => { notice = { zh, en } }
  const watchNotice = () => watchEnabled ? notify('已开启目录监听', 'AUTO-WATCH ON') : notify('已暂停目录监听', 'AUTO-WATCH PAUSED')
  let watchEnabled = $state(true)
  let scanProgress = $state<ScanProgressEvent | null>(null)
  let confirmUnbindRoot = $state<number | null>(null)
  let confirmTrashItemId = $state<number | null>(null)
  let list: HTMLDivElement | undefined = $state()
  let lastPage = ''
  const pageSize = 60

  onMount(() => {
    if (!native) return
    let disposed = false
    const unlisteners: UnlistenFn[] = []
    void invoke<boolean>('library_get_watch_enabled')
      .then((v) => {
        if (!disposed) watchEnabled = Boolean(v)
      })
      .catch(() => {})
    void listen<ScanProgressEvent>('library://scan-progress', (ev) => {
      if (disposed) return
      const payload = ev.payload
      if (!payload || payload.phase === 'done' || payload.phase === 'cancelled') {
        scanProgress = null
      } else {
        scanProgress = payload
      }
    }).then((un) => {
      if (disposed) un()
      else unlisteners.push(un)
    })
    void listen('library://changed', () => {
      if (disposed) return
      revision++
      onChange()
    }).then((un) => {
      if (disposed) un()
      else unlisteners.push(un)
    })
    return () => {
      disposed = true
      for (const un of unlisteners) un()
    }
  })

  $effect(() => {
    const sig = `${detail?.summary.caseId ?? 'new'}::${cloneSource ? 'clone' : 'edit'}::${detail?.itemIds.join(',') ?? ''}`
    if (sig === loadedSig) return
    loadedSig = sig
    const meta = buildMetaFromDetail(detail)
    title = cloneSource && detail?.summary.title ? `${detail.summary.title} · MIX` : (detail?.summary.title ?? '')
    style = detail?.summary.caseStyle === 'lab' ? 'lab' : 'rhine'
    order = [...(detail?.itemIds ?? [])]
    names = { ...meta.mapNames }
    kinds = { ...meta.mapKinds }
    confirmDelete = false
  })

  $effect(() => {
    const args = { query, scope, offset }
    void revision

    if (!native) {
      if (!previewPage) {
        page = { roots: [], rows: [], total: 0, count: 0, deadCount: 0 }
        loading = false
        return
      }
      const q = args.query.trim().toLowerCase()
      const filtered = previewPage.rows.filter(r => {
        if (args.scope === 'photo' || args.scope === 'audio' || args.scope === 'video') {
          if (r.kind !== args.scope) return false
        } else if (args.scope === 'picked' && !r.picked) {
          return false
        } else if (args.scope === 'duplicates' && !r.duplicate) {
          return false
        } else if (args.scope === 'offline' && r.online) {
          return false
        }
        if (!q) return true
        return (
          r.path.toLowerCase().includes(q) ||
          (r.title?.toLowerCase().includes(q) ?? false) ||
          (r.artist?.toLowerCase().includes(q) ?? false) ||
          (r.album?.toLowerCase().includes(q) ?? false) ||
          (r.camera?.toLowerCase().includes(q) ?? false) ||
          (r.year !== undefined && String(r.year).includes(q))
        )
      })
      if (args.scope === 'duplicates') {
        filtered.sort((a, b) => a.hash.localeCompare(b.hash) || a.id - b.id)
      }
      const start = args.offset < filtered.length ? args.offset : 0
      if (start !== args.offset) offset = start
      const rows = filtered.slice(start, start + pageSize)
      for (const row of rows) {
        if (chosen.has(String(row.id))) {
          names[row.id] = row.title || filename(row.path)
          kinds[row.id] = row.kind
        }
      }
      page = {
        roots: previewPage.roots,
        rows,
        total: previewPage.total,
        count: filtered.length,
        deadCount: previewPage.deadCount ?? 0
      }
      loading = false
      return
    }

    let active = true
    loading = true
    const timer = setTimeout(async () => {
      try {
        const next = await invoke<Page>('library_page', args)
        if (!active) return
        if (next.rows.some(row => !Number.isSafeInteger(row.id) || row.id < 1)
          || next.roots.some(root => !Number.isSafeInteger(root.id) || root.id < 1)) {
          throw new Error('媒体编号超出安全范围，已停止加载以免选错文件。')
        }
        if (args.offset && !next.rows.length) {
          offset = 0
          return
        }
        page = next
        for (const row of next.rows) {
          if (chosen.has(String(row.id))) {
            names[row.id] = row.title || filename(row.path)
            kinds[row.id] = row.kind
          }
        }
        const key = JSON.stringify(args)
        if (list && key !== lastPage) list.scrollTop = 0
        lastPage = key
      } catch (e) {
        if (active) {
          error = String(e)
          page = { roots: [], rows: [], total: 0, count: 0 }
        }
      } finally {
        if (active) loading = false
      }
    }, query ? 130 : 0)
    return () => { active = false; clearTimeout(timer) }
  })

  function resetFilter() {
    query = ''
    scope = 'all'
    offset = 0
  }

  async function scan(id: number | null) {
    if (!native) return
    pending = 'scan'
    notice = null
    error = ''
    let sawScanActivity = false
    if (scanProgress?.active) sawScanActivity = true
    try {
      const stats = await invoke<Stats | null>('library_scan', { id })
      if (stats) {
        resetFilter()
        notify(`新增 ${stats.added} · 更新 ${stats.changed} · 移动 ${stats.moved} · 缺失 ${stats.missing}`, `+${stats.added} ADDED · ${stats.changed} UPDATED · ${stats.moved} MOVED · ${stats.missing} MISSING`)
      } else if (sawScanActivity || scanProgress !== null) {
        notify('扫描已取消', 'SCAN CANCELLED')
      }
    } catch (e) {
      error = String(e)
    } finally {
      scanProgress = null
      pending = null
      revision++
      onChange()
    }
  }

  async function cancelScan() {
    if (!native) return
    await invoke('library_cancel_scan').catch(() => {})
  }

  async function toggleAutoWatch() {
    const target = !watchEnabled
    if (!native) {
      watchEnabled = target
      watchNotice()
      return
    }
    try {
      watchEnabled = await invoke<boolean>('library_set_watch_enabled', { enabled: target })
      watchNotice()
    } catch (e) {
      error = String(e)
    }
  }

  async function removeRoot(rootId: number) {
    if (confirmUnbindRoot !== rootId) {
      confirmUnbindRoot = rootId
      return
    }
    confirmUnbindRoot = null
    if (!native) {
      onPreviewRemoveRoot?.(rootId)
      notify(`已移除目录 #${rootId} 的索引，原文件保留`, `FOLDER #${rootId} REMOVED · FILES KEPT`)
      return
    }
    pending = 'scan'
    error = ''
    try {
      const removed = await invoke<number>('library_remove_root', { rootId })
      notify(`已移除 ${removed} 条索引，原文件保留`, `REMOVED ${removed} ENTRIES · FILES KEPT`)
      revision++
      onChange()
    } catch (e) {
      error = String(e)
    } finally {
      pending = null
    }
  }

  async function pruneOfflineDead() {
    if (!native) {
      const cleaned = onPreviewPruneDead?.() ?? 0
      notify(`已清理 ${cleaned} 条失效索引`, `CLEARED ${cleaned} MISSING ENTRIES`)
      return
    }
    pending = 'scan'
    error = ''
    try {
      const cleaned = await invoke<number>('library_prune_offline', { rootId: null })
      notify(`已清理 ${cleaned} 条失效索引`, `CLEARED ${cleaned} MISSING ENTRIES`)
      revision++
      onChange()
    } catch (e) {
      error = String(e)
    } finally {
      pending = null
    }
  }

  async function revealItem(itemId: number) {
    if (!native) {
      notify(`在文件资源管理器中定位 #${itemId}`, `REVEAL IN EXPLORER · #${itemId}`)
      return
    }
    try {
      await invoke('library_reveal_item', { itemId })
    } catch (e) {
      error = String(e)
    }
  }

  async function trashDuplicate(itemId: number) {
    if (confirmTrashItemId !== itemId) {
      confirmTrashItemId = itemId
      return
    }
    confirmTrashItemId = null
    if (!native) {
      onPreviewTrashDuplicate?.(itemId)
      notify(`副本 #${itemId} 已移入回收站`, `DUPLICATE #${itemId} MOVED TO RECYCLE BIN`)
      return
    }
    pending = 'delete'
    error = ''
    try {
      await invoke('library_trash_duplicate', { itemId })
      order = order.filter((id) => id !== String(itemId))
      notify(`副本 #${itemId} 已移入回收站`, `DUPLICATE #${itemId} MOVED TO RECYCLE BIN`)
      revision++
      onChange()
    } catch (e) {
      error = String(e)
    } finally {
      pending = null
    }
  }

  async function pick(row: Row) {
    if (!native) {
      const nextPicked = !row.picked
      page = {
        ...page,
        rows: page.rows.map(r => (r.id === row.id ? { ...r, picked: nextPicked } : r))
      }
      if (nextPicked) notify('已加入精选', 'ADDED TO PICKS')
      else notify('已移出精选', 'REMOVED FROM PICKS')
      return
    }
    pending = 'pick'
    error = ''
    try {
      await invoke('library_pick', { id: row.id, picked: !row.picked })
      if (row.picked) notify('已移出精选', 'REMOVED FROM PICKS')
      else notify('已加入精选', 'ADDED TO PICKS')
      revision++
      onChange()
    } catch (e) {
      error = String(e)
    } finally {
      pending = null
    }
  }

  function add(rows: Row[]) {
    const added = rows.filter(row => !chosen.has(String(row.id)))
    for (const row of added) {
      names[row.id] = row.title || filename(row.path)
      kinds[row.id] = row.kind
    }
    order.push(...added.map(row => String(row.id)))
  }

  function rowSubtitleMeta(row: Row): string {
    const parts: string[] = []
    if (row.artist) parts.push(row.artist)
    if (row.album) parts.push(row.album)
    if (row.camera) parts.push(row.camera)
    if (row.year) parts.push(String(row.year))
    return parts.join(' · ')
  }

  function remove(id: string) {
    order = order.filter(item => item !== id)
  }

  let lastFileClick: { id: string; index: number } | null = null

  function clickFile(event: MouseEvent, row: Row): void {
    const id = String(row.id)
    if (event.detail === 2 && lastFileClick?.id === id) {
      // Undo only the first click's toggle. Appending a previously selected
      // file here would move the cover or change the soundtrack order.
      const { index } = lastFileClick
      lastFileClick = null
      if (index < 0) remove(id)
      else if (!chosen.has(id)) order.splice(index, 0, id)
      activateMediaRow(row)
      return
    }
    lastFileClick = event.detail === 1 ? { id, index: order.indexOf(id) } : null
    if (chosen.has(id)) remove(id)
    else add([row])
  }

  function move(index: number, by: -1 | 1) {
    order = reorderIds(order, index, index + by)
  }

  function pinCover(id: string) {
    order = pinItemAsCover(order, id)
    notify('已置顶为封面', 'PINNED AS COVER')
  }

  function groupVisualsBeforeAudio() {
    order = groupManifestByMedia(order, kinds)
    notify('已按照片、视频、配乐排序', 'SORTED BY PHOTO, VIDEO, AUDIO')
  }

  function buildDraft(): CaseDraft {
    return {
      caseId: isEditingExisting ? detail?.summary.caseId : undefined,
      title: title.trim(),
      caseStyle: style,
      itemIds: [...order]
    }
  }

  async function save(launchSlideshow = false) {
    if (!canSaveManifest) return
    pending = 'save'
    error = ''
    try {
      const nextDraft = buildDraft()
      if (launchSlideshow && onSaveAndSlideshow) {
        await onSaveAndSlideshow(nextDraft)
      } else {
        await onSave(nextDraft)
      }
    } catch (e) {
      error = String(e)
    } finally {
      pending = null
    }
  }

  function activateMediaRow(row: Row) {
    if (!row.online) return
    if (row.kind === 'audio' && onPlayItem) {
      const audioContext = page.rows.filter((r) => r.kind === 'audio' && r.online).map((r) => r.id)
      onPlayItem(row.id, audioContext.length > 1 ? audioContext : undefined)
    } else if (row.kind === 'photo' && onOpenPhotoItem) {
      onOpenPhotoItem(row.id)
    } else if (row.kind === 'video' && onOpenVideoItem) {
      onOpenVideoItem(row.id)
    }
  }

  async function confirmDeleteCase() {
    if (!isEditingExisting || !detail?.summary.caseId || !onDelete || pending) return
    pending = 'delete'
    error = ''
    try {
      await onDelete(detail.summary.caseId)
      confirmDelete = false
    } catch (e) {
      error = String(e)
    } finally {
      pending = null
    }
  }
</script>

<div class="composer rhine-theme" class:is-dark={theme === 'dark'}>
  <div class="workspace" class:single-pane={libraryTab === 'index'}>
    <!-- LEFT: SWISS LIBRARY DOSSIER TABLE -->
    <section class="lib-main" aria-label={tr('媒体库索引', 'Media library index')}>
      <header class="lib-head">
        <div class="lib-head-left">
          <div class="bracket-box">
            <i class="b tl"></i><i class="b tr"></i><i class="b bl"></i><i class="b br"></i>
            <span>{tr('媒体库', 'LIBRARY')} · {libraryTab === 'index' ? tr('索引目录', 'INDEX') : isEditingExisting && detail ? detail.summary.archiveNo : cloneSource ? tr('复制草稿', 'CLONED DRAFT') : tr('新档案盒', 'NEW CASE')}</span>
          </div>
          <h1>
            {libraryTab === 'index'
              ? isEn ? 'MEDIA INDEX & VOLUMES' : '媒体索引与存储目录'
              : isEditingExisting
                ? isEn ? 'EDIT CASE MANIFEST' : '编辑档案盒清单'
                : isEn ? 'CASE COMPOSER' : '混合档案盒编排器'}
          </h1>
          <span class="head-meta">{String(page.count).padStart(4, '0')} {tr('项', page.count === 1 ? 'ENTRY' : 'ENTRIES')} · {page.roots.length} {tr('个目录', page.roots.length === 1 ? 'FOLDER' : 'FOLDERS')}</span>
        </div>

        <div class="lib-head-right">
          <div class="seg" role="tablist" aria-label={tr('媒体库视图', 'Library view')}>
            <button
              type="button"
              role="tab"
              aria-selected={libraryTab === 'index'}
              class:active={libraryTab === 'index'}
              onclick={() => (libraryTab = 'index')}
            >
              {isEn ? 'INDEX & VOLUMES' : '媒体索引与目录'}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={libraryTab === 'composer'}
              class:active={libraryTab === 'composer'}
              onclick={() => (libraryTab = 'composer')}
            >
              {isEn ? 'CASE COMPOSER' : '档案盒编排'} {order.length > 0 ? `(${order.length})` : ''}
            </button>
          </div>
          <button type="button" class="sw-btn" onclick={onClose} disabled={!!pending}>← {tr('档案室', 'ARCHIVE')}</button>
          <button type="button" class="sw-btn inv" disabled={!native || !!pending} onclick={() => scan(null)}>
            <span class="sq-acc"></span>{isEn ? '＋ FOLDER' : '＋ 添加目录'}
          </button>
        </div>
      </header>

      <div class="heavy-rule"></div>

      {#if libraryTab === 'composer' && (customCases.length > 0 || isEditingExisting || cloneSource) && onSelectExistingCase}
        <div class="collections-strip" role="navigation" aria-label={tr('已保存的自定义档案盒', 'Saved custom cases')}>
          <span class="cs-label">{tr('档案盒', 'COLLECTIONS')}</span>
          <button
            type="button"
            class="cs-chip"
            class:active={!isEditingExisting && !cloneSource}
            disabled={!!pending}
            onclick={() => onSelectExistingCase?.(null)}
          >
            ＋ {tr('新建草稿', 'NEW DRAFT')}
          </button>
          {#each customCases as cc (cc.caseId)}
            <button
              type="button"
              class="cs-chip"
              class:active={!cloneSource && detail?.summary.caseId === cc.caseId}
              disabled={!!pending}
              onclick={() => onSelectExistingCase?.(cc.caseId)}
              title={`${cc.archiveNo} · ${cc.title}`}
            >
              <span class="cs-no">{cc.archiveNo}</span>
              <span class="cs-title">{cc.title}</span>
              <span class="cs-meta">{mediaLabel(cc.kind)} · {cc.itemCount}</span>
            </button>
          {/each}
        </div>
      {/if}

      {#if error}
        <div class="sw-error" role="alert">
          <span>{tr('错误', 'ERROR')} // {libraryError(error, locale)}</span>
          <button type="button" class="sw-btn sm" onclick={() => (error = '')}>{tr('关闭', 'DISMISS')}</button>
        </div>
      {/if}

      {#if scanProgress?.active || pending === 'scan'}
        <div class="scan-banner" role="status">
          <span class="sq-acc"></span>
          <span class="sb-phase">
            {tr('扫描', 'SCAN')} · {phaseLabel(scanProgress?.phase)}
          </span>
          <span class="sb-counts">
            {scanProgress?.scanned ?? 0} {tr('项已扫描', 'SCANNED')} · +{scanProgress?.added ?? 0} {tr('项新增', 'NEW')}
          </span>
          <span class="sb-path" title={scanProgress?.currentPath ?? ''}>
            {scanProgress?.currentPath || tr('正在准备目录…', 'PREPARING FOLDER…')}
          </span>
          {#if native}
            <button type="button" class="sw-btn sm" onclick={cancelScan}>{tr('取消', 'CANCEL')}</button>
          {/if}
        </div>
      {/if}

      <div class="tools-bar">
        <div class="search-field">
          {#if fusion}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="10" cy="10" r="6.5" /><path d="m15 15 5 5" stroke-linecap="round"/>
            </svg>
          {/if}
          <input
            type="search"
            aria-label={tr('搜索媒体', 'Search media')}
            title={tr('搜索标题、艺术家、专辑、相机、年份或路径', 'Search by title, artist, album, camera, year or path')}
            placeholder={tr('搜索媒体…', fusion ? 'Search media…' : 'SEARCH MEDIA…')}
            bind:value={query}
            oninput={() => (offset = 0)}
            disabled={!native && !previewPage}
          />
          {#if query}
            <button type="button" class="clear-x" aria-label={tr('清除搜索', 'Clear search')} onclick={() => { query = ''; offset = 0 }}>×</button>
          {/if}
        </div>

        <div class="seg" role="group" aria-label={tr('媒体分类', 'Media filters')}>
          {#each SCOPE_CHIPS as [key, label]}
            <button
              type="button"
              class:active={scope === key}
              aria-pressed={scope === key}
              disabled={!native && !previewPage}
              onclick={() => {
                scope = key
                offset = 0
              }}
            >
              {mediaLabel(key, label)}
            </button>
          {/each}
        </div>

        <button
          type="button"
          class="sw-btn"
          disabled={loading || pending === 'save' || !page.rows.some(row => !chosen.has(String(row.id)))}
          onclick={() => add(page.rows)}
        >
          ＋ {tr('添加本页', 'ADD PAGE')}
        </button>
      </div>

      {#if page.roots.length || (page.deadCount ?? 0) > 0}
        <div class="sources-row">
          <span class="src-label">{tr('目录', 'FOLDERS')}</span>
          {#each page.roots as root (root.id)}
            <div class="src-group" class:offline={!root.online}>
              <button
                type="button"
                class="src-chip"
                disabled={!!pending || !native}
                title={tr('重新扫描 ', 'Rescan ') + root.mount}
                onclick={() => { confirmUnbindRoot = null; void scan(root.id) }}
              >
                ↻ {filename(root.mount).toUpperCase()} · {root.online ? String(root.count).padStart(4, '0') : tr('离线', 'OFFLINE')}
              </button>
              <button
                type="button"
                class="src-unbind"
                class:armed={confirmUnbindRoot === root.id}
                disabled={!!pending || (!native && !onPreviewRemoveRoot)}
                title={confirmUnbindRoot === root.id ? tr('再次点击移除目录索引，保留磁盘文件', 'Confirm removal from the index. Files stay on disk.') : tr('移除目录索引，保留磁盘文件', 'Remove from index and keep files on disk')}
                aria-label={tr('移除目录索引 ', 'Remove folder from index ') + root.mount}
                onclick={() => void removeRoot(root.id)}
              >
                {confirmUnbindRoot === root.id ? tr('确认移除？', 'REMOVE?') : '×'}
              </button>
            </div>
          {/each}

          <div class="src-utils">
            <button
              type="button"
              class="src-util-btn"
              class:active={watchEnabled}
              disabled={!!pending}
              onclick={() => void toggleAutoWatch()}
              title={tr('自动检测本地目录的文件变更', 'Watch local folders for file changes')}
              aria-pressed={watchEnabled}
            >
              {watchEnabled ? tr('监听已开', 'WATCH ON') : tr('监听已关', 'WATCH OFF')}
            </button>
            <button
              type="button"
              class="src-util-btn"
              disabled={!!pending || (page.deadCount ?? 0) === 0 || (!native && !onPreviewPruneDead)}
              onclick={() => void pruneOfflineDead()}
              title={tr('清理已删除文件的索引，保留离线磁盘记录', 'Clear missing file entries and keep offline drives')}
            >
              {tr('清理失效索引', 'CLEAR MISSING')} ({page.deadCount ?? 0})
            </button>
          </div>
        </div>
      {/if}

      <div class="table-head">
        <span>{tr('选择', 'SEL')}</span>
        <span>{tr('序号', 'NO.')}</span>
        <span>{tr('类型', 'KIND')}</span>
        <span>{tr('文件 / 元数据 / 路径', 'FILE / METADATA / PATH')}</span>
        <span>{tr('大小', 'SIZE')}</span>
        <span>★</span>
      </div>

      <div class="files" bind:this={list} aria-busy={loading}>
        {#each page.rows as row, idx (row.id)}
          {@const id = String(row.id)}
          {@const selected = chosen.has(id)}
          {@const root = page.roots.find(dir => dir.id === row.root)}
          {@const subMeta = rowSubtitleMeta(row)}
          {#if scope === 'duplicates' && (idx === 0 || page.rows[idx - 1].hash !== row.hash)}
            <div class="dup-group-head">
              <span class="sq-acc"></span>
              <span>{tr('重复文件组', 'DUPLICATES')} · #{row.hash.slice(0, 8).toUpperCase()}</span>
              <span class="dup-size">{size(row.bytes)}</span>
            </div>
          {/if}
          <div class="row" class:selected>
            <label class="row-check">
              <input
                type="checkbox"
                aria-label={tr('选择 ', 'Select ') + (row.title || filename(row.path))}
                checked={selected}
                disabled={loading || pending === 'save'}
                onchange={() => (selected ? remove(id) : add([row]))}
              />
              <span class="check-box" aria-hidden="true"></span>
            </label>
            <span class="r-no">{String(offset + idx + 1).padStart(3, '0')}</span>
            <span class="r-kind">{mediaLabel(row.kind)}</span>
            <div class="r-main">
              <button
                type="button"
                class="r-file"
                aria-pressed={selected}
                disabled={loading || pending === 'save'}
                title={(root?.mount ?? '') + ' / ' + row.path + (row.online ? (isEn ? ' (double-click to open/play)' : '（双击立即播放/查看）') : '')}
                onclick={(event) => clickFile(event, row)}
                onkeydown={(event) => {
                  if (row.online && event.key === 'Enter') {
                    event.preventDefault()
                    if (!event.repeat) activateMediaRow(row)
                  }
                }}
              >
                <span class="r-lines">
                  <span class="r-name">
                    {#if row.isCueTrack}<span class="r-cue">CUE</span>{/if}{row.title || filename(row.path)}
                  </span>
                  <span class="r-path">
                    {row.online ? '' : tr('离线 · ', 'OFFLINE · ')}{subMeta ? `${subMeta} · ` : ''}{root ? filename(root.mount) : ''} / {row.path}
                  </span>
                </span>
              </button>
              <div class="r-row-actions">
                {#if row.kind === 'audio' && row.online && onPlayItem}
                  <button
                    type="button"
                    class="dup-btn play-act"
                    disabled={!!pending}
                    onclick={() => activateMediaRow(row)}
                    title={tr('播放此音轨并排入本页音频', 'Play track in this page’s queue')}
                  >
                    ▶
                  </button>
                  {#if onEnqueueItem}
                    <button
                      type="button"
                      class="dup-btn"
                      disabled={!!pending}
                      onclick={() => onEnqueueItem?.(row.id)}
                      title={isEn ? 'Append to playback queue' : '追加到播放队列'}
                    >
                      {tr('加队', '+Q')}
                    </button>
                  {/if}
                {:else if row.kind === 'photo' && row.online && onOpenPhotoItem}
                  <button
                    type="button"
                    class="dup-btn play-act"
                    disabled={!!pending}
                    onclick={() => onOpenPhotoItem?.(row.id)}
                    title={isEn ? 'Open in 03 VIEWER' : '在看图器中打开'}
                  >
                    {tr('查看', 'VIEW')}
                  </button>
                {:else if row.kind === 'video' && row.online && onOpenVideoItem}
                  <button
                    type="button"
                    class="dup-btn play-act"
                    disabled={!!pending}
                    onclick={() => onOpenVideoItem?.(row.id)}
                    title={isEn ? 'Play in Video Stage' : '播放视频'}
                  >
                    ▶ {tr('视频', 'VIDEO')}
                  </button>
                {/if}
                {#if row.online && native}
                  <button
                    type="button"
                    class="dup-btn"
                    disabled={!!pending}
                    onclick={() => void revealItem(row.id)}
                    title={isEn ? 'Reveal file in Explorer' : '在文件资源管理器中定位'}
                  >
                    {tr('定位', 'REVEAL')}
                  </button>
                {/if}
                {#if row.duplicate && (scope === 'duplicates' || row.online)}
                  <button
                    type="button"
                    class="dup-btn danger"
                    class:armed={confirmTrashItemId === row.id}
                    disabled={!!pending || !row.online || Boolean(row.isCueTrack) || (!native && !onPreviewTrashDuplicate)}
                    onclick={() => void trashDuplicate(row.id)}
                    title={row.isCueTrack ? tr('CUE 分轨无法单独移入回收站', 'A CUE track shares its source and cannot be recycled separately') : tr('保留其余在线副本并将此副本移入回收站', 'Move this copy to the Recycle Bin and keep the other copies')}
                  >
                    {confirmTrashItemId === row.id ? tr('确认移入？', 'CONFIRM?') : tr('移入回收站', 'RECYCLE')}
                  </button>
                {/if}
              </div>
            </div>
            <span class="r-size">{size(row.bytes)}</span>
            <button
              type="button"
              class="star"
              class:picked={row.picked}
              aria-pressed={row.picked}
              aria-label={(row.picked ? tr('移出精选 ', 'Remove from picks ') : tr('加入精选 ', 'Add to picks ')) + (row.title || filename(row.path))}
              title={row.picked ? tr('移出精选', 'Remove from picks') : tr('加入精选', 'Add to picks')}
              disabled={loading || !!pending}
              onclick={() => pick(row)}
            >
              {row.picked ? '★' : '☆'}
            </button>
          </div>
        {:else}
          <div class="empty">
            {#if !native && !previewPage}
              <b>{tr('请在桌面应用中使用', 'DESKTOP APP REQUIRED')}</b>
              <p>{tr('浏览器预览无法扫描本地目录或保存档案盒。', 'Open the desktop app to scan folders or save cases.')}</p>
            {:else if loading}
              <p>{tr('正在载入媒体库…', 'LOADING LIBRARY…')}</p>
            {:else if !page.total}
              <b>{tr('添加目录以开始浏览', 'ADD A MEDIA FOLDER')}</b>
              <p>{tr('将照片、音频和视频编入档案盒，原文件保留在原处。', 'Collect photos, audio and video in cases. Your files stay where they are.')}</p>
              <button type="button" class="sw-btn inv" disabled={!!pending || !native} onclick={() => scan(null)}>＋ {tr('添加目录', 'ADD FOLDER')}</button>
            {:else}
              <b>{tr('没有匹配的文件', 'NO MATCHING FILES')}</b>
              <button type="button" class="sw-btn" onclick={resetFilter}>{tr('重置筛选', 'RESET FILTERS')}</button>
            {/if}
          </div>
        {/each}
      </div>

      {#if libraryTab === 'index' && order.length > 0}
        <div class="index-compose-bar">
          <span>{order.length} {isEn ? 'ITEMS QUEUED FOR CASE' : '项已选中待编排'}</span>
          <div class="icb-ops">
            <button type="button" class="sw-btn sm" onclick={() => (order = [])}>{isEn ? 'CLEAR' : '清空'}</button>
            <button type="button" class="sw-btn sm inv" onclick={() => (libraryTab = 'composer')}>
              <span class="sq-acc"></span>{isEn ? 'OPEN CASE COMPOSER →' : '前往档案盒编排 →'}
            </button>
          </div>
        </div>
      {/if}

      <footer class="status-line">
        <div class="sl-left">
          <i class="sl-bar"></i>
          <span class="sl-section">{tr('媒体库 · 索引', 'LIBRARY · INDEX')}</span>
          <span class="sl-muted">{page.count ? String(offset + 1).padStart(3, '0') : '000'}–{String(offset + page.rows.length).padStart(3, '0')} / {String(page.count).padStart(4, '0')}</span>
        </div>
        <div class="sl-right">
          <span class="sl-status" role="status">{pending === 'scan' ? tr('正在更新索引…', 'UPDATING INDEX…') : notice?.[locale] || (native ? tr('就绪', 'READY') : tr('预览数据', 'PREVIEW'))}</span>
          <div class="pager">
            <button type="button" aria-label={tr('上一页', 'Previous page')} disabled={loading || !offset} onclick={() => (offset = Math.max(0, offset - pageSize))}>←</button>
            <button type="button" aria-label={tr('下一页', 'Next page')} disabled={loading || offset + pageSize >= page.count} onclick={() => (offset += pageSize)}>→</button>
          </div>
        </div>
      </footer>
    </section>

    <!-- RIGHT: SWISS CASE MANIFEST / PROFILE CARD -->
    {#if libraryTab === 'composer'}
    <aside class="manifest-card" aria-label={tr('档案盒内容', 'Case contents')}>
      <div class="card-eyebrow">
        <span class="sq-fg"></span>
        <span>{tr('档案盒清单', 'CASE MANIFEST')}</span>
        <span class="m-chip">{isEditingExisting && detail ? detail.summary.archiveNo : tr('草稿', 'DRAFT')}</span>
      </div>

      <div class="manifest-telemetry">
        <span class="mt-kind" class:mixed={manifestSummary.inferredKind === 'mixed'}>
          {mediaLabel(manifestSummary.inferredKind)}
        </span>
        <span class="mt-counts">{manifestCounts || tr('未选择媒体', 'NO MEDIA SELECTED')}</span>
        {#if manifestSummary.soundtrackReady}
          <span class="mt-ost" title={tr('已包含照片和音轨，可播放配乐幻灯片', 'Includes photos and audio for a slideshow with music')}>
            <i class="sq-acc"></i>{tr('可播放配乐幻灯片', 'SLIDESHOW READY')}
          </span>
        {/if}
      </div>

      <div class="settings">
        <label class="m-field">
          <span>{tr('标题', 'TITLE')}</span>
          <input placeholder={tr('输入档案盒名称', 'NAME THIS CASE')} bind:value={title} disabled={!canPersist || !!pending} />
        </label>
        <div class="m-field">
          <span>{tr('外壳', 'SHELL')}</span>
          <div class="seg" role="group" aria-label={tr('档案盒外壳样式', 'Case shell style')}>
            <button
              type="button"
              class:active={style === 'rhine'}
              disabled={!canPersist || !!pending}
              onclick={() => (style = 'rhine')}
            >
              RHINE
            </button>
            <button
              type="button"
              class:active={style === 'lab'}
              disabled={!canPersist || !!pending}
              onclick={() => (style = 'lab')}
            >
              RHINE LAB
            </button>
          </div>
        </div>
      </div>

      <div class="profile-bar">
        <span>{tr('排列顺序', 'ORDER')}</span>
        <div class="pb-actions">
          {#if order.length > 1 && manifestSummary.soundtrackReady}
            <button
              type="button"
              class="pb-mini"
              disabled={!!pending}
              onclick={groupVisualsBeforeAudio}
              title={tr('按照片、视频、配乐分组排序', 'Group photos, videos, then audio')}
            >
              {tr('分组', 'GROUP')}
            </button>
          {/if}
          {#if order.length > 0}
            <button
              type="button"
              class="pb-mini"
              disabled={!!pending}
              onclick={() => (order = [])}
              title={tr('清空当前列表', 'Clear list')}
            >
              {tr('清空', 'CLEAR')}
            </button>
          {/if}
          <span>{String(order.length).padStart(2, '0')} {tr('项', order.length === 1 ? 'ITEM' : 'ITEMS')}</span>
        </div>
      </div>

      <ol class="order-list">
        {#each order as id, index (id)}
          {@const name = names[id] || tr('离线文件 #', 'OFFLINE ITEM #') + id}
          {@const kind = normalizeMediaKind(kinds[id])}
          {@const isCover = manifestSummary.coverItemId === id}
          <li
            draggable={!pending}
            class:is-drag-over={dragOverIndex === index && dragFromIndex !== index}
            ondragstart={(e) => {
              dragFromIndex = index
              e.dataTransfer?.setData('text/plain', String(index))
            }}
            ondragover={(e) => {
              e.preventDefault()
              dragOverIndex = index
            }}
            ondragleave={() => {
              if (dragOverIndex === index) dragOverIndex = null
            }}
            ondrop={(e) => {
              e.preventDefault()
              if (dragFromIndex !== null) {
                order = reorderIds(order, dragFromIndex, index)
              }
              dragFromIndex = null
              dragOverIndex = null
            }}
            ondragend={() => {
              dragFromIndex = null
              dragOverIndex = null
            }}
          >
            <span class="o-idx">{String(index + 1).padStart(2, '0')}</span>
            <span class="o-kind" class:photo={kind === 'photo'} class:audio={kind === 'audio'}
              class:o-cover={isCover} title={mediaLabel(kind)}>
              {isCover ? tr('封面', 'COVER') : mediaLabel(kind, SHORT_KINDS[kind])}
            </span>
            <span class="o-name" title={name}>
              {fusion ? trackLabel(name, title, String(index + 1).padStart(2, '0')) : name}
            </span>
            <button
              type="button"
              class="pin-btn"
              class:active={isCover}
              aria-label={tr('设为封面 ', 'Use as cover ') + name}
              title={manifestSummary.photoCount > 0 && kind === 'audio' ? tr('档案盒内的照片优先作为封面', 'Photos take priority as the cover') : tr('置顶为封面', 'Move to the front as the cover')}
              disabled={index === 0 || !!pending || (manifestSummary.photoCount > 0 && kind === 'audio')}
              onclick={() => pinCover(id)}
            >
              ★
            </button>
            <button type="button" aria-label={tr('上移 ', 'Move up ') + name} disabled={!index || !!pending} onclick={() => move(index, -1)}>↑</button>
            <button type="button" aria-label={tr('下移 ', 'Move down ') + name} disabled={index === order.length - 1 || !!pending} onclick={() => move(index, 1)}>↓</button>
            <button type="button" aria-label={tr('移出档案盒 ', 'Remove from case ') + name} disabled={!!pending} onclick={() => remove(id)}>×</button>
          </li>
        {:else}
          <li class="o-empty">{tr('从媒体库选择文件，再拖动条目调整播放顺序。', 'Select files from the library, then drag items to change playback order.')}</li>
        {/each}
      </ol>

      <div class="manifest-foot">
        <button
          type="button"
          class="sw-btn inv save-btn"
          disabled={!canSaveManifest}
          onclick={() => save(false)}
        >
          <span class="sq-acc"></span>
          {pending === 'save' ? tr('正在保存…', 'SAVING…') : isEditingExisting ? tr('保存更改', 'SAVE CHANGES') : canPersist ? tr('创建档案盒', 'CREATE CASE') : tr('请在桌面应用中创建', 'CREATE IN DESKTOP APP')}
        </button>

        {#if manifestSummary.soundtrackReady && onSaveAndSlideshow}
          <button
            type="button"
            class="sw-btn ost-slide-btn"
            disabled={!canSaveManifest}
            onclick={() => save(true)}
          >
            ▶ {tr('保存并播放幻灯片', 'SAVE & PLAY SLIDESHOW')}
          </button>
        {/if}

        {#if isEditingExisting && onDelete}
          {#if confirmDelete}
            <div class="del-confirm">
              <button
                type="button"
                class="sw-btn danger-btn"
                disabled={!!pending}
                onclick={confirmDeleteCase}
              >
                {pending === 'delete' ? tr('正在删除…', 'DELETING…') : tr('确认删除', 'CONFIRM DELETE')}
              </button>
              <button
                type="button"
                class="sw-btn"
                disabled={!!pending}
                onclick={() => (confirmDelete = false)}
              >
                {tr('取消', 'CANCEL')}
              </button>
            </div>
          {:else}
            <button
              type="button"
              class="sw-btn del-arm-btn"
              disabled={!!pending}
              onclick={() => (confirmDelete = true)}
            >
              {tr('删除档案盒', 'DELETE CASE')}
            </button>
          {/if}
        {/if}
      </div>
    </aside>
    {/if}
  </div>
</div>

<style>
  .composer {
    height: 100%;
    width: 100%;
    background: var(--rh-bg);
    color: var(--rh-fg);
    font-family: var(--rh-font);
    font-size: 11px;
    letter-spacing: 0.04em;
    overflow: hidden;
  }

  .composer * {
    border-radius: 0;
    box-sizing: border-box;
  }

  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(310px, 28%, 380px);
    height: 100%;
    min-height: 0;
  }

  .workspace.single-pane {
    grid-template-columns: 1fr;
  }

  .index-compose-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 24px;
    border-top: 1px solid var(--rh-fg);
    background: var(--rh-panel);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  .icb-ops {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .lib-main,
  .manifest-card {
    display: flex;
    flex-direction: column;
    min-height: 0;
    min-width: 0;
  }

  .manifest-card {
    border-left: 1px solid var(--rh-hair);
    background: var(--rh-panel);
    padding: 18px 20px;
    gap: 12px;
    overflow-y: auto;
  }

  .lib-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 24px 12px;
  }

  .lib-head-left {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    flex-wrap: wrap;
  }

  .lib-head-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .bracket-box {
    position: relative;
    padding: 5px 12px;
    border: 1px solid var(--rh-hair);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }

  .bracket-box .b {
    position: absolute;
    width: 5px;
    height: 5px;
    background: var(--rh-fg);
  }
  .b.tl { top: -2px; left: -2px; }
  .b.tr { top: -2px; right: -2px; }
  .b.bl { bottom: -2px; left: -2px; }
  .b.br { bottom: -2px; right: -2px; }

  .lib-head h1 {
    margin: 0;
    padding: 4px 10px;
    background: var(--rh-fg);
    color: var(--rh-bg);
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }

  .head-meta {
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
    white-space: nowrap;
  }

  .heavy-rule {
    height: 2px;
    margin: 0 24px;
    background: var(--rh-fg);
    flex-shrink: 0;
  }

  .sw-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    height: 28px;
    padding: 0 11px;
    border: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-fg);
    font: inherit;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    cursor: pointer;
    white-space: nowrap;
  }

  .sw-btn.sm {
    height: 24px;
    padding: 0 8px;
    font-size: 10px;
  }

  .sw-btn:hover:not(:disabled) {
    border-color: var(--rh-fg);
  }

  .sw-btn.inv {
    background: var(--rh-fg);
    color: var(--rh-bg);
    border-color: var(--rh-fg);
  }

  .sw-btn.inv:hover:not(:disabled) {
    background: var(--rh-accent);
    border-color: var(--rh-accent);
    color: var(--rh-on-accent);
  }

  .sw-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .sq-acc {
    width: 5px;
    height: 5px;
    background: var(--rh-accent);
    flex-shrink: 0;
  }

  .sw-btn.inv:hover:not(:disabled) .sq-acc {
    background: var(--rh-on-accent);
  }

  .sw-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 8px 24px 0;
    padding: 8px 12px;
    border: 1px solid var(--rh-accent);
    border-left: 4px solid var(--rh-accent);
    background: var(--rh-panel);
    color: var(--rh-fg);
    font-size: 10px;
  }

  .tools-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 12px 24px 10px;
  }

  .search-field {
    position: relative;
    flex: 1;
    min-width: 190px;
    display: flex;
    align-items: center;
  }

  .search-field input {
    width: 100%;
    height: 26px;
    padding: 0 22px 0 0;
    border: none;
    border-bottom: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-fg);
    font: inherit;
    font-size: 10px;
    letter-spacing: 0.04em;
    outline: none;
  }

  .search-field input:focus {
    border-bottom-color: var(--rh-fg);
  }

  .clear-x {
    position: absolute;
    right: 0;
    border: none;
    background: transparent;
    color: var(--rh-muted);
    cursor: pointer;
    font: inherit;
    font-size: 13px;
  }

  .seg {
    display: inline-flex;
    border: 1px solid var(--rh-line-faint);
    background: var(--rh-panel);
  }

  .seg button {
    height: 26px;
    padding: 0 8px;
    border: none;
    border-right: 1px solid var(--rh-hair);
    background: transparent;
    color: var(--rh-muted);
    font: inherit;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    cursor: pointer;
    white-space: nowrap;
  }

  .seg button:last-child {
    border-right: none;
  }

  .seg button.active {
    background: var(--rh-fg);
    color: var(--rh-bg);
  }

  .scan-banner {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 8px 24px 0;
    padding: 6px 10px;
    border: 1px solid var(--rh-hair);
    border-left: 3px solid var(--rh-accent);
    background: var(--rh-panel);
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  .sb-phase {
    font-weight: 700;
    color: var(--rh-fg);
    white-space: nowrap;
  }

  .sb-counts {
    color: var(--rh-accent);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .sb-path {
    flex: 1;
    min-width: 0;
    color: var(--rh-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .sources-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 0 24px 10px;
  }

  .src-label {
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
    margin-right: 4px;
  }

  .src-group {
    display: inline-flex;
    align-items: center;
    border: 1px solid var(--rh-hair);
    background: var(--rh-panel);
  }

  .src-group.offline {
    opacity: 0.65;
    border-style: dashed;
  }

  .src-chip {
    height: 22px;
    max-width: 210px;
    padding: 0 8px;
    border: none;
    background: transparent;
    color: var(--rh-fg-soft);
    font: inherit;
    font-size: 10px;
    letter-spacing: 0.04em;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .src-chip:hover:not(:disabled) {
    color: var(--rh-fg);
  }

  .src-unbind {
    height: 22px;
    min-width: 20px;
    padding: 0 6px;
    border: none;
    border-left: 1px solid var(--rh-hair);
    background: transparent;
    color: var(--rh-muted);
    font: inherit;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    cursor: pointer;
  }

  .src-unbind:hover:not(:disabled) {
    color: var(--rh-accent);
  }

  .src-unbind.armed {
    background: #c62828;
    color: #fff;
  }

  .src-utils {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .src-util-btn {
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--rh-hair);
    background: transparent;
    color: var(--rh-muted);
    font: inherit;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    cursor: pointer;
    white-space: nowrap;
  }

  .src-util-btn.active {
    border-color: var(--rh-accent);
    color: var(--rh-fg);
  }

  .src-util-btn:hover:not(:disabled) {
    border-color: var(--rh-fg);
    color: var(--rh-fg);
  }

  .src-util-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .dup-group-head {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 24px;
    background: var(--rh-panel);
    border-bottom: 1px solid var(--rh-hair);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--rh-fg-soft);
  }

  .dup-size {
    margin-left: auto;
    color: var(--rh-muted);
    font-variant-numeric: tabular-nums;
  }

  .table-head {
    display: grid;
    grid-template-columns: 30px 44px 62px minmax(0, 1fr) 74px 30px;
    align-items: center;
    gap: 10px;
    padding: 6px 24px;
    border-top: 1px solid var(--rh-hair);
    border-bottom: 1px solid var(--rh-hair);
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
  }

  .files {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }

  .row {
    display: grid;
    min-height: 40px;
    grid-template-columns: 30px 44px 62px minmax(0, 1fr) 74px 30px;
    align-items: center;
    gap: 10px;
    padding: 5px 24px;
    border-bottom: 1px solid color-mix(in srgb, var(--rh-hair) 55%, transparent);
    transition: background 60ms linear;
  }

  .row:hover {
    background: var(--rh-panel);
  }

  .row.selected {
    background: var(--rh-fg);
    color: var(--rh-bg);
    box-shadow: inset 6px 0 0 var(--rh-accent);
  }

  .row-check {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    cursor: pointer;
  }

  .row-check input {
    position: absolute;
    opacity: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    cursor: pointer;
  }

  .check-box {
    width: 11px;
    height: 11px;
    border: 1px solid var(--rh-line-dim);
    background: transparent;
  }

  .row.selected .check-box {
    border-color: var(--rh-accent);
    background: var(--rh-accent);
  }

  .r-no,
  .r-kind,
  .r-size {
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
    white-space: nowrap;
  }

  .row.selected .r-no,
  .row.selected .r-kind,
  .row.selected .r-size {
    color: color-mix(in srgb, var(--rh-bg) 74%, transparent);
  }

  .r-main {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .r-file {
    flex: 1;
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
    padding: 0;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .r-lines {
    display: contents;
  }

  .r-cue {
    display: inline-block;
    margin-right: 5px;
    padding: 1px 4px;
    border: 1px solid var(--rh-accent);
    color: var(--rh-accent);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    vertical-align: 1px;
  }

  .r-row-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    opacity: 0.72;
  }

  .row:hover .r-row-actions,
  .row.selected .r-row-actions,
  .row:focus-within .r-row-actions {
    opacity: 1;
  }

  .dup-btn.play-act {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .dup-btn.play-act:hover:not(:disabled) {
    background: var(--rh-accent);
    color: var(--rh-on-accent);
  }

  .dup-btn {
    height: 24px;
    min-width: 26px;
    padding: 0 6px;
    border: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-fg-soft);
    font: inherit;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    cursor: pointer;
  }

  .dup-btn:hover:not(:disabled) {
    border-color: var(--rh-fg);
    color: var(--rh-fg);
  }

  .dup-btn.danger.armed {
    background: #c62828;
    border-color: #c62828;
    color: #fff;
  }

  .row.selected .dup-btn:not(.armed) {
    color: inherit;
    border-color: color-mix(in srgb, currentColor 46%, transparent);
  }

  .row.selected .dup-btn:not(.armed):is(:hover, :focus-visible):not(:disabled) {
    background: var(--rh-bg);
    color: var(--rh-fg);
    border-color: var(--rh-accent);
  }

  .row.selected .star:not(.picked) {
    color: inherit;
  }

  .dup-btn:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .r-name {
    flex-shrink: 0;
    max-width: 55%;
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .r-path {
    font-size: 11px;
    letter-spacing: normal;
    color: var(--rh-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .row.selected .r-path {
    color: color-mix(in srgb, var(--rh-bg) 62%, transparent);
  }

  .star {
    border: none;
    background: transparent;
    color: var(--rh-muted);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    padding: 0;
  }

  .star.picked {
    color: var(--rh-accent);
  }

  .status-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    height: 38px;
    padding: 0 24px;
    border-top: 1px solid var(--rh-hair);
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  .sl-left,
  .sl-right {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .sl-bar {
    width: 16px;
    height: 4px;
    background: var(--rh-fg);
  }

  .sl-muted,
  .sl-status {
    color: var(--rh-muted);
    font-size: 10px;
  }

  .pager {
    display: inline-flex;
    border: 1px solid var(--rh-line-faint);
  }

  .pager button {
    width: 26px;
    height: 22px;
    border: none;
    border-right: 1px solid var(--rh-hair);
    background: transparent;
    color: var(--rh-fg);
    font: inherit;
    cursor: pointer;
  }

  .pager button:last-child {
    border-right: none;
  }

  .pager button:disabled {
    opacity: 0.3;
    cursor: default;
  }

  /* RIGHT MANIFEST CARD */
  .collections-strip {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 24px 0;
    overflow-x: auto;
    flex-shrink: 0;
  }

  .cs-label {
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
    white-space: nowrap;
    margin-right: 4px;
  }

  .cs-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 9px;
    border: 1px solid var(--rh-line-faint);
    background: var(--rh-panel);
    color: var(--rh-fg-soft);
    font: inherit;
    font-size: 10px;
    letter-spacing: 0.04em;
    white-space: nowrap;
    cursor: pointer;
  }

  .cs-chip:hover:not(:disabled):not(.active) {
    border-color: var(--rh-fg);
    color: var(--rh-fg);
  }

  .cs-chip.active,
  .cs-chip.active:hover:not(:disabled) {
    background: var(--rh-fg);
    border-color: var(--rh-fg);
    color: var(--rh-bg);
  }

  .cs-no {
    font-weight: 700;
    opacity: 0.8;
  }

  .cs-meta {
    color: var(--rh-accent);
    font-weight: 700;
  }

  .cs-chip.active .cs-meta {
    color: color-mix(in srgb, var(--rh-accent) 76%, var(--rh-bg) 24%);
  }

  .manifest-telemetry {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  .mt-kind {
    padding: 2px 6px;
    border: 1px solid var(--rh-line-faint);
    color: var(--rh-fg);
    font-weight: 700;
  }

  .mt-kind.mixed {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .mt-counts {
    color: var(--rh-muted);
    font-variant-numeric: tabular-nums;
  }

  .mt-ost {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 6px;
    background: var(--rh-fg);
    color: var(--rh-bg);
    font-weight: 700;
    font-size: 10px;
  }

  .pb-actions {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }

  .pb-mini {
    padding: 3px 6px;
    border: 1px solid color-mix(in srgb, var(--rh-bg) 35%, transparent);
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 10px;
    letter-spacing: 0.04em;
    cursor: pointer;
  }

  .pb-mini:hover:not(:disabled) {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .card-eyebrow {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  .sq-fg {
    width: 5px;
    height: 5px;
    background: var(--rh-fg);
  }

  .m-chip {
    margin-left: auto;
    padding: 2px 7px;
    background: var(--rh-fg);
    color: var(--rh-bg);
    font-size: 10px;
    letter-spacing: 0.04em;
  }

  .settings {
    display: grid;
    gap: 10px;
    padding: 10px 0 4px;
    border-top: 1px solid var(--rh-hair);
  }

  .m-field {
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr);
    align-items: center;
    gap: 10px;
    font-size: 10px;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
  }

  .m-field input {
    height: 26px;
    padding: 0;
    border: none;
    border-bottom: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-fg);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    outline: none;
  }

  .m-field input:focus {
    border-bottom-color: var(--rh-fg);
  }

  .profile-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 8px;
    background: var(--rh-fg);
    color: var(--rh-bg);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
  }

  .order-list {
    flex: 1;
    min-height: 80px;
    margin: 0;
    padding: 0;
    list-style: none;
    overflow: auto;
    border-bottom: 1px solid var(--rh-hair);
  }

  .order-list li {
    display: grid;
    grid-template-columns: 20px minmax(0, 1fr) repeat(4, 26px);
    align-items: center;
    gap: 2px;
    padding: 6px 4px;
    border-bottom: 1px solid color-mix(in srgb, var(--rh-hair) 55%, transparent);
    font-size: 10.5px;
    cursor: grab;
  }

  .order-list li.is-drag-over {
    border-top: 2px solid var(--rh-accent);
  }

  .order-list li .o-idx {
    grid-area: 1 / 1 / 3 / 2;
    align-self: start;
    padding-top: 2px;
    font-size: 10px;
    color: var(--rh-muted);
    font-variant-numeric: tabular-nums;
  }

  .o-kind {
    grid-area: 2 / 2;
    justify-self: start;
    padding: 1px 5px;
    border: 1px solid var(--rh-hair);
    text-align: center;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--rh-muted);
  }

  .o-kind.photo {
    color: var(--rh-fg);
  }

  .o-kind.audio {
    color: var(--rh-accent);
    border-color: color-mix(in srgb, var(--rh-accent) 45%, transparent);
  }

  .order-list li .o-name {
    grid-area: 1 / 2 / 2 / -1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 12px;
    line-height: 1.3;
  }

  .o-kind.o-cover {
    background: var(--rh-accent);
    border-color: var(--rh-accent);
    color: var(--rh-on-accent);
    letter-spacing: normal;
  }

  .order-list li .pin-btn.active {
    color: var(--rh-accent);
  }

  .order-list li button {
    height: 24px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--rh-muted);
    font: inherit;
    font-size: 14px;
    cursor: pointer;
    padding: 0;
  }

  .order-list li button:hover:not(:disabled) {
    border-color: var(--rh-line-faint);
    color: var(--rh-fg);
  }

  .order-list li button:disabled {
    opacity: 0.25;
    cursor: default;
  }

  .order-list li.o-empty {
    display: block;
    padding: 18px 0;
    color: var(--rh-muted);
    border: none;
    font-size: 10px;
    line-height: 1.5;
  }

  .manifest-foot {
    display: grid;
    gap: 6px;
    padding-top: 2px;
  }

  .save-btn,
  .ost-slide-btn,
  .del-arm-btn {
    width: 100%;
    height: 30px;
  }

  .ost-slide-btn {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .ost-slide-btn:hover:not(:disabled) {
    background: var(--rh-accent);
    color: var(--rh-on-accent);
    border-color: var(--rh-accent);
  }

  .del-arm-btn {
    color: var(--rh-muted);
  }

  .del-confirm {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }

  .danger-btn {
    border-color: #c62828;
    background: #c62828;
    color: #fff;
  }

  .empty {
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 10px;
    min-height: 100%;
    padding: 28px;
    text-align: center;
    color: var(--rh-muted);
  }

  .empty b {
    color: var(--rh-fg);
    font-size: 13px;
    letter-spacing: 0.04em;
  }

  .empty p {
    margin: 0;
    font-size: 10.5px;
    max-width: 420px;
  }

  .lib-main {
    container: library-pane / inline-size;
  }

  .row-check input:focus-visible + .check-box {
    outline: 2px solid var(--rh-accent);
    outline-offset: 3px;
  }

  .sources-row {
    max-height: 92px;
    overflow-y: auto;
    flex-shrink: 0;
  }

  .src-group,
  .src-chip {
    min-width: 0;
    max-width: 100%;
  }

  .src-chip,
  .sl-status {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sl-right {
    min-width: 0;
  }

  .sl-left,
  .pager,
  .src-unbind {
    flex-shrink: 0;
  }

  @container library-pane (max-width: 940px) {
    .lib-head {
      flex-wrap: wrap;
      gap: 8px;
    }
    .lib-head-right {
      max-width: 100%;
      flex-wrap: wrap;
      gap: 6px;
    }
    .lib-head-left {
      gap: 6px;
    }
    .lib-head h1 {
      white-space: normal;
    }
    .r-lines {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      width: 100%;
      gap: 2px;
    }
    .r-name,
    .r-path {
      max-width: 100%;
    }
    .r-row-actions {
      max-width: 50%;
      justify-content: flex-end;
      flex-wrap: wrap;
    }
    .dup-btn {
      white-space: nowrap;
    }
    .table-head,
    .row {
      grid-template-columns: 24px 40px 48px minmax(0, 1fr) 64px 24px;
      padding-inline: 14px;
      gap: 6px;
    }
    .sl-section {
      display: none;
    }
  }

  @container library-pane (max-width: 640px) {
    .tools-bar .seg,
    .lib-head-right .seg {
      overflow-x: auto;
      max-width: 100%;
    }
    .r-main {
      flex-direction: column;
      align-items: stretch;
      gap: 4px;
    }
    .r-row-actions {
      max-width: 100%;
      justify-content: flex-start;
    }
    .index-compose-bar, .icb-ops {
      flex-wrap: wrap;
      padding-inline: 8px;
      gap: 4px;
    }
  }

  @media (min-width: 800px) and (max-width: 960px) {
    .workspace:not(.single-pane) {
      grid-template-columns: minmax(0, 1fr) 280px;
    }
    .manifest-card {
      padding: 14px 12px;
    }
  }

  @media (max-width: 799px) {
    .workspace:not(.single-pane) {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(440px, 1fr) minmax(440px, 40%);
      overflow-y: auto;
    }
    .manifest-card {
      border-left: none;
      border-top: 1px solid var(--rh-hair);
    }
  }

  @media (max-width: 960px) {
    .lib-head,
    .tools-bar,
    .sources-row,
    .status-line {
      padding-left: 14px;
      padding-right: 14px;
    }
    .heavy-rule {
      margin: 0 14px;
    }
  }
</style>
