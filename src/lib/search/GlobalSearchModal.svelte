<script lang="ts">
  import { dialogFocus } from '../../shared/dialogFocus.ts'
  import { invoke } from '@tauri-apps/api/core'
  import type { CaseSummary } from '../../shared/ipc.ts'
  import type { Page, Row } from '../../shared/library.ts'
  import type { AppLocale } from '../settings/settingsStore.ts'
  import {
    hitKindLabel,
    mergeSearchHits,
    searchLocalCases,
    type GlobalSearchHit,
    type SearchCategory
  } from './globalSearch.ts'

  interface Props {
    groupCases: CaseSummary[]
    itemCases: CaseSummary[]
    native: boolean
    theme: 'light' | 'dark'
    locale?: AppLocale
    previewRows?: Row[]
    onClose: () => void
    onLocateHit: (hit: GlobalSearchHit) => void | Promise<void>
    onPlayHit: (hit: GlobalSearchHit) => void | Promise<void>
    onEnqueueHit?: (hit: GlobalSearchHit) => void | Promise<void>
    onOpenVisualHit: (hit: GlobalSearchHit) => void | Promise<void>
    onOpenVideoHit: (hit: GlobalSearchHit) => void | Promise<void>
  }

  let {
    groupCases,
    itemCases,
    native,
    theme,
    locale = 'zh',
    previewRows = [],
    onClose,
    onLocateHit,
    onPlayHit,
    onEnqueueHit,
    onOpenVisualHit,
    onOpenVideoHit
  }: Props = $props()

  let query = $state('')
  let category = $state<SearchCategory>('all')
  let selectedHitId = $state<string | null>(null)
  let dbRows = $state.raw<Row[]>([])
  let dbLoading = $state(false)
  let inputEl = $state<HTMLInputElement | null>(null)
  let listEl = $state<HTMLDivElement | null>(null)
  let dbFailed = $state(false)

  const isEn = $derived(locale === 'en')

  const CATEGORIES: Array<{ id: SearchCategory; label: string; zh: string }> = [
    { id: 'all', label: 'ALL', zh: '全部' },
    { id: 'cases', label: 'CASES', zh: '档案盒' },
    { id: 'audio', label: 'AUDIO', zh: '音频' },
    { id: 'photo', label: 'PHOTO', zh: '照片' },
    { id: 'video', label: 'VIDEO', zh: '视频' },
    { id: 'picked', label: '★ PICKED', zh: '精选' }
  ]

  $effect(() => {
    const q = query.trim()
    const cat = category
    selectedHitId = null
    dbFailed = false
    dbRows = []
    if (!native) {
      dbRows = previewRows
      dbLoading = false
      return
    }
    if (cat === 'cases' || !q) {
      dbLoading = false
      return
    }
    let cancelled = false
    dbLoading = true
    const scope =
      cat === 'audio' || cat === 'photo' || cat === 'video' || cat === 'picked' ? cat : 'all'
    const timer = window.setTimeout(async () => {
      try {
        const res = await invoke<Page>('library_page', { query: q, scope, offset: 0 })
        if (!cancelled) dbRows = res.rows
      } catch {
        if (!cancelled) dbFailed = true
      } finally {
        if (!cancelled) dbLoading = false
      }
    }, 110)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  })

  const localHits = $derived(searchLocalCases(groupCases, itemCases, query, category, 24, locale))
  const hits = $derived(mergeSearchHits(localHits, dbRows, query, category, 36))

  // A late database page can reorder local results. Keep a keyboard or
  // pointer selection attached to the same item, independent of its rank.
  const activeIdx = $derived(selectedHitId ? Math.max(0, hits.findIndex(h => h.hitId === selectedHitId)) : 0)
  const activeHit = $derived(hits[activeIdx] ?? null)
  const activePlayableAudio = $derived(
    Boolean(activeHit && activeHit.online && (activeHit.kind === 'audio' || activeHit.kind === 'mixed'))
  )

  $effect(() => {
    const idx = activeIdx
    void hits.length
    const el = listEl?.children[idx] as HTMLElement | undefined
    if (activeHit) el?.scrollIntoView({ block: 'nearest' })
  })

  function activateHit(hit: GlobalSearchHit) {
    if (hit.kind === 'photo' && hit.online && hit.itemId !== null) {
      void onOpenVisualHit(hit)
      onClose()
      return
    }
    if (hit.kind === 'video' && hit.online && hit.itemId !== null) {
      void onOpenVideoHit(hit)
      onClose()
      return
    }
    void onLocateHit(hit)
    onClose()
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const scopes = e.target instanceof HTMLElement ? e.target.closest('.gs-cats') : null
    if (scopes && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      const current = CATEGORIES.findIndex(cat => cat.id === category)
      const count = CATEGORIES.length
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? count - 1
        : (current + (e.key === 'ArrowLeft' ? -1 : 1) + count) % count
      category = CATEGORIES[next].id
      scopes.querySelectorAll('button')[next]?.focus()
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (hits.length > 0) {
        const delta = e.key === 'ArrowDown' ? 1 : -1
        selectedHitId = hits[(activeIdx + delta + hits.length) % hits.length].hitId
      }
      inputEl?.focus({ preventScroll: true })
      return
    }
    if (e.target !== inputEl) return
    if (e.key === 'Enter' && hits[activeIdx]) {
      e.preventDefault()
      const hit = hits[activeIdx]
      if (e.shiftKey && hit.online && (hit.kind === 'audio' || hit.kind === 'mixed')) {
        void onPlayHit(hit)
        onClose()
        return
      }
      activateHit(hit)
    }
  }
</script>

<div
  class="gs-backdrop"
  class:is-dark={theme === 'dark'}
  role="presentation"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onClose()
  }}
  onkeydown={handleKeydown}
>
  <div use:dialogFocus class="gs-dialog" role="dialog" aria-modal="true" aria-label={isEn ? 'Global Archive Search' : '全局档案检索'}>
    <header class="gs-head">
      <div class="gs-input-wrap">
        <span class="gs-prefix">⌕</span>
        <input
          bind:this={inputEl}
          type="search"
          role="combobox"
          aria-haspopup="grid"
          aria-expanded="true"
          aria-controls="archive-search-results"
          aria-activedescendant={activeHit ? `hit-${activeIdx}` : undefined}
          aria-autocomplete="list"
          bind:value={query}
          placeholder={isEn
            ? 'SEARCH CASES, TRACKS, ARTISTS, CUE SLICES, CAMERAS, YEARS OR PATHS…'
            : '搜索档案盒、歌曲名、CUE 分轨、艺术家、相机型号、年份或文件路径…'}
          aria-label={isEn ? 'Search archive and library' : '检索档案盒与全库索引'}
        />
        {#if query}
          <button type="button" aria-label={isEn ? 'Clear search' : '清空搜索'} class="gs-clear" onclick={() => { query = ''; inputEl?.focus() }}>×</button>
        {/if}
      </div>
      <button type="button" class="gs-close" aria-label={isEn ? 'Close search' : '关闭搜索'} onclick={onClose}>ESC</button>
    </header>

    <div class="gs-cats" role="tablist" aria-label={isEn ? 'Search scope' : '检索范围'}>
      {#each CATEGORIES as cat (cat.id)}
        <button
          type="button"
          role="tab"
          tabindex={category === cat.id ? 0 : -1}
          aria-controls="archive-search-results"
          aria-selected={category === cat.id}
          class:active={category === cat.id}
          onclick={() => { category = cat.id; inputEl?.focus() }}
        >
          {isEn ? cat.label : cat.zh}
        </button>
      {/each}
      <span class="gs-stat" role="status">
        {#if dbFailed}
          {isEn ? 'Index unavailable · Local results only' : '索引暂不可用 · 仅显示本地结果'}
        {:else if dbLoading}
          {isEn ? 'SEARCHING…' : '正在检索…'}
        {:else}
          {hits.length} {isEn ? (hits.length === 1 ? 'RESULT' : 'RESULTS') : '条匹配'}
        {/if}
      </span>
    </div>

    <div class="gs-list" id="archive-search-results" role="grid" aria-busy={dbLoading}
      aria-label={isEn ? 'Search results' : '检索结果'} bind:this={listEl}>
      {#each hits as hit, idx (hit.hitId)}
        <div
          class="gs-row"
          id={`hit-${idx}`}
          class:active={idx === activeIdx}
          class:offline={!hit.online}
          role="row"
          aria-selected={idx === activeIdx}
          tabindex="-1"
          onpointermove={(e) => {
            if (e.pointerType === 'mouse' && !listEl?.contains(document.activeElement)) selectedHitId = hit.hitId
          }}
          onfocusin={() => { selectedHitId = hit.hitId }}
          onclick={(e) => {
            if (e.target instanceof Element && e.target.closest('.gs-actions')) return
            activateHit(hit)
          }}
          onkeydown={(e) => {
            if (e.target === e.currentTarget && !e.isComposing && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault()
              activateHit(hit)
            }
          }}
        >
          <span role="gridcell" class="gs-kind">{hitKindLabel(hit, locale)}</span>
          <span role="gridcell" class="gs-no">{hit.archiveNo}</span>
          <div role="gridcell" class="gs-body">
            <div class="gs-title">
              {#if hit.picked}<span class="gs-star" title={isEn ? 'Picked' : '已精选'}>★</span>{/if}
              {#if !hit.online}<span>{isEn ? 'OFFLINE' : '离线'}</span>{/if}
              <span>{hit.title}</span>
            </div>
            <div class="gs-sub">{hit.subtitle}</div>
          </div>
          <div class="gs-actions" role="gridcell">
            {#if (hit.kind === 'audio' || hit.kind === 'mixed') && hit.online}
              <button
                type="button"
                class="gs-act accent"
                tabindex={idx === activeIdx ? 0 : -1}
                onclick={() => {
                  void onPlayHit(hit)
                  onClose()
                }}
                title={isEn ? 'Play now' : '立即播放'}
              >
                ▶ {isEn ? 'PLAY' : '播放'}
              </button>
              {#if onEnqueueHit}
                <button
                  type="button"
                  class="gs-act"
                  tabindex={idx === activeIdx ? 0 : -1}
                  onclick={() => {
                    void onEnqueueHit?.(hit)
                  }}
                  title={isEn ? 'Append to queue' : '追加到播放队列'}
                >
                  {isEn ? '+ QUEUE' : '+ 队列'}
                </button>
              {/if}
            {/if}
            {#if (hit.kind === 'photo' || hit.kind === 'mixed' || hit.kind === 'artbook') && hit.online}
              <button
                type="button"
                class="gs-act"
                tabindex={idx === activeIdx ? 0 : -1}
                onclick={() => {
                  void onOpenVisualHit(hit)
                  onClose()
                }}
              >
                {isEn ? 'VIEW' : '看图'}
              </button>
            {/if}
            {#if hit.kind === 'video' && hit.online}
              <button
                type="button"
                class="gs-act"
                tabindex={idx === activeIdx ? 0 : -1}
                onclick={() => {
                  void onOpenVideoHit(hit)
                  onClose()
                }}
              >
                ▶ {isEn ? 'VIDEO' : '视频'}
              </button>
            {/if}
            <button
              type="button"
              class="gs-act"
              tabindex={idx === activeIdx ? 0 : -1}
              onclick={() => {
                void onLocateHit(hit)
                onClose()
              }}
            >
              {isEn ? 'LOCATE' : '定位'}
            </button>
          </div>
        </div>
      {:else}
        <div class="gs-empty">
          <b>{dbLoading ? (isEn ? 'Searching…' : '正在检索…') : (isEn ? 'NO MATCHING ARCHIVE OBJECTS' : '未找到匹配的档案或媒体记录')}</b>
          <span>
            {isEn
              ? 'Try another keyword, clear category filter, or index more folders in 02 LIBRARY.'
              : '尝试更换关键词、切换顶部分类筛选，或在 02 媒体库中添加更多目录。'}
          </span>
        </div>
      {/each}
    </div>

    <footer class="gs-foot">
      <span>↑↓ {isEn ? 'NAVIGATE' : '选择'}</span>
      <span>ENTER {isEn ? 'OPEN / JUMP' : '打开 / 定位'}</span>
      {#if activePlayableAudio}
        <span class="gs-play-hint">SHIFT+ENTER ▶ {isEn ? 'PLAY' : '播放'}</span>
      {/if}
      <span>ESC {isEn ? 'CLOSE' : '关闭'}</span>
      <span class="gs-hint">{isEn ? 'LIBRARY & CASES' : '媒体库与档案盒'}</span>
    </footer>
  </div>
</div>

<style>
  .gs-backdrop {
    position: fixed;
    inset: 0;
    z-index: 9500;
    display: grid;
    place-items: start center;
    padding-top: min(10vh, 72px);
    background: rgba(11, 11, 11, 0.56);
    color: var(--rh-fg);
    font: 11px var(--rh-font);
    letter-spacing: 0.06em;
  }

  .gs-backdrop * {
    border-radius: 0;
    box-sizing: border-box;
  }

  .gs-dialog {
    width: min(820px, calc(100vw - 32px));
    max-height: min(76vh, 620px);
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto;
    background: var(--rh-panel);
    border: 1px solid var(--rh-fg);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.42);
  }

  .gs-head {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    border-bottom: 1px solid var(--rh-hair);
    background: var(--rh-bg);
    transition: box-shadow 140ms ease;
  }

  .gs-head:focus-within {
    box-shadow: inset 0 -2px 0 var(--rh-accent);
  }

  .gs-input-wrap {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .gs-prefix {
    font-size: 16px;
    color: var(--rh-accent);
    font-weight: 700;
  }

  .gs-input-wrap input {
    flex: 1;
    min-width: 0;
    border: none;
    outline: none;
    background: transparent;
    color: var(--rh-fg);
    font: inherit;
    font-size: 13px;
    letter-spacing: 0.04em;
    padding: 2px 0;
  }

  .gs-input-wrap input:focus,
  .gs-input-wrap input:focus-visible {
    outline: none;
    box-shadow: none;
  }

  .gs-input-wrap input::-webkit-search-cancel-button {
    display: none;
  }

  .gs-clear,
  .gs-close {
    height: 26px;
    padding: 0 9px;
    border: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-fg-soft);
    font: inherit;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.1em;
    cursor: pointer;
  }

  .gs-close:hover,
  .gs-clear:hover {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .gs-cats {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--rh-hair);
    background: var(--rh-panel);
  }

  .gs-cats button {
    height: 24px;
    padding: 0 9px;
    border: 1px solid var(--rh-line-faint);
    background: transparent;
    color: var(--rh-muted);
    font: inherit;
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.09em;
    cursor: pointer;
  }

  .gs-cats button.active {
    background: var(--rh-fg);
    color: var(--rh-bg);
    border-color: var(--rh-fg);
  }

  .gs-stat {
    margin-left: auto;
    font-size: 9.5px;
    color: var(--rh-muted);
  }

  .gs-list {
    overflow-y: auto;
    padding: 8px;
    display: grid;
    gap: 4px;
    align-content: start;
  }

  .gs-row {
    display: grid;
    grid-template-columns: 74px 86px minmax(0, 1fr) auto;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border: 1px solid var(--rh-hair);
    background: var(--rh-bg);
    cursor: pointer;
  }

  .gs-row.active,
  .gs-row:hover {
    border-color: var(--rh-accent);
    background: color-mix(in srgb, var(--rh-accent) 9%, var(--rh-panel));
  }

  .gs-row.offline {
    opacity: 0.62;
  }

  .gs-kind {
    font-size: 9px;
    font-weight: 700;
    padding: 2px 5px;
    border: 1px solid var(--rh-line-faint);
    color: var(--rh-fg-soft);
    text-align: center;
    white-space: nowrap;
  }

  .gs-no {
    font-size: 9.5px;
    color: var(--rh-muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .gs-body {
    min-width: 0;
    display: grid;
    gap: 2px;
  }

  .gs-title {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    color: var(--rh-fg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .gs-title > span:last-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .gs-dialog button:focus-visible {
    outline: 2px solid var(--rh-accent);
    outline-offset: 1px;
  }

  .gs-star {
    color: var(--rh-accent);
  }

  .gs-sub {
    font-size: 9.5px;
    color: var(--rh-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .gs-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .gs-act {
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--rh-line-faint);
    background: var(--rh-panel);
    color: var(--rh-fg);
    font: inherit;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.08em;
    cursor: pointer;
    white-space: nowrap;
  }

  .gs-act:hover {
    border-color: var(--rh-accent);
    color: var(--rh-accent);
  }

  .gs-act.accent {
    background: var(--rh-fg);
    color: var(--rh-bg);
    border-color: var(--rh-fg);
  }

  .gs-act.accent:hover {
    background: var(--rh-accent);
    border-color: var(--rh-accent);
    color: var(--rh-on-accent);
  }

  .gs-empty {
    padding: 36px 20px;
    display: grid;
    gap: 6px;
    place-items: center;
    text-align: center;
    color: var(--rh-muted);
  }

  .gs-empty b {
    color: var(--rh-fg);
    font-size: 11px;
    letter-spacing: 0.1em;
  }

  .gs-foot {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 8px 14px;
    border-top: 1px solid var(--rh-hair);
    background: var(--rh-bg);
    font-size: 9px;
    color: var(--rh-muted);
  }

  .gs-hint {
    margin-left: auto;
  }

  .gs-play-hint {
    color: var(--rh-accent);
    font-weight: 700;
  }
</style>
