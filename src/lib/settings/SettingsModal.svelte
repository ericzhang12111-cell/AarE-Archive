<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { dialogFocus } from '../../shared/dialogFocus.ts'
  import type { CacheClearReport, CacheStats } from '../../shared/ipc.ts'
  import { getShortcutGroups, getStrings } from './i18n.ts'
  import { formatCacheBytes, type AppLocale, type AppSettings } from './settingsStore.ts'
  import { interfaceStyle, selectInterface } from '../style/interfacePreference.ts'
  import './settings.css'

  interface Props {
    settings: AppSettings
    theme: 'light' | 'dark'
    native: boolean
    embedded?: boolean
    onUpdateSettings: (next: AppSettings) => void
    onThemeChange: (next: 'light' | 'dark') => void
    onFetchCacheStats?: () => Promise<CacheStats>
    onClearCache?: () => Promise<CacheClearReport>
    onClose?: () => void
  }

  let {
    settings,
    theme,
    native,
    embedded = false,
    onUpdateSettings,
    onThemeChange,
    onFetchCacheStats,
    onClearCache,
    onClose
  }: Props = $props()

  let activeTab = $state<'prefs' | 'shortcuts'>('prefs')
  let cacheStats = $state<CacheStats | null>(null)
  let cacheLoading = $state(false)
  let cacheClearing = $state(false)
  let confirmClear = $state(false)
  let clearButton = $state<HTMLButtonElement>()
  let cancelButton = $state<HTMLButtonElement>()
  let panel: HTMLDivElement | undefined
  let cleared = $state<CacheClearReport | null>(null)
  let cacheError = $state<'cacheReadError' | 'cacheClearError' | null>(null)

  const t = $derived(getStrings(settings.locale).settings)
  const shortcutGroups = $derived(getShortcutGroups(settings.locale))

  function setLocale(locale: AppLocale) {
    if (settings.locale === locale) return
    onUpdateSettings({ ...settings, locale })
  }

  function switchTab(tab: 'prefs' | 'shortcuts') {
    if (activeTab === tab) return
    activeTab = tab
    if (!cacheClearing) confirmClear = false
    panel?.scrollTo(0, 0)
  }

  async function toggleConfirmation(open: boolean) {
    if (cacheClearing) return
    confirmClear = open
    if (open) {
      cleared = null
      cacheError = null
    }
    await tick()
    // Only the explicit "confirm" button may start deletion. In particular,
    // a held Enter key should never confirm the replacement button.
    const target = open ? cancelButton : clearButton
    target?.focus()
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return
    if (e.key === 'Escape' && (confirmClear || onClose)) {
      e.preventDefault()
      e.stopPropagation()
      if (confirmClear && !cacheClearing) void toggleConfirmation(false)
      else onClose?.()
      return
    }
    if (e.altKey || e.ctrlKey || e.metaKey || !(e.target instanceof HTMLElement)) return
    const tabs = e.target.closest('.settings-tabs')
    if (!tabs || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const first = e.key === 'Home' || (e.key !== 'End' && activeTab === 'shortcuts')
    switchTab(first ? 'prefs' : 'shortcuts')
    tabs.querySelectorAll('button')[first ? 0 : 1]?.focus()
  }

  function toggleUnbox() {
    onUpdateSettings({ ...settings, unboxOnOpen: !settings.unboxOnOpen })
  }

  function toggleGrain() {
    onUpdateSettings({ ...settings, globalGrain: !settings.globalGrain })
  }

  function toggleCloseToTray() {
    onUpdateSettings({ ...settings, closeToTray: !settings.closeToTray })
  }

  async function refreshCache() {
    if (!onFetchCacheStats || cacheLoading || cacheClearing || confirmClear) return
    cacheLoading = true
    cacheError = null
    cleared = null
    try {
      cacheStats = await onFetchCacheStats()
    } catch (err) {
      console.warn('[Settings] Reading cache statistics failed', err)
      cacheError = 'cacheReadError'
    } finally {
      cacheLoading = false
    }
  }

  async function executeClearCache() {
    if (!onClearCache || !confirmClear || cacheLoading || cacheClearing) return
    cacheClearing = true
    cacheError = null
    try {
      const report = await onClearCache()
      cacheStats = report.stats
      cleared = report
    } catch (err) {
      console.warn('[Settings] Clearing cache failed', err)
      cacheError = 'cacheClearError'
    } finally {
      confirmClear = false
      cacheClearing = false
      await tick()
      if (document.activeElement === document.body) clearButton?.focus()
    }
  }

  onMount(() => {
    void refreshCache()
  })
</script>

<div class="settings-layer rhine-theme" class:is-dark={theme === 'dark'} class:is-embedded={embedded}
  role="presentation" onkeydown={handleKeydown}>
  {#if !embedded}
    <button
      type="button"
      class="settings-backdrop"
      tabindex="-1"
      aria-label={t.close}
      onclick={() => onClose?.()}
    ></button>
  {/if}

  <div use:dialogFocus={!embedded} class="settings-dialog" role="dialog" aria-modal={!embedded} aria-label={t.title}>
    <header class="settings-head">
      <div>
        <div class="settings-badge">{t.badge}</div>
        <h2>{t.title}</h2>
        <p>{t.subtitle}</p>
      </div>
      {#if onClose}
        <button type="button" class="settings-btn" onclick={() => onClose?.()}>{t.close} [ESC]</button>
      {/if}
    </header>

    <div class="settings-tabs" role="tablist" aria-label={t.tabsLabel}>
      <button
        type="button"
        role="tab"
        class="settings-tab"
        id="settings-prefs"
        aria-controls="settings-panel"
        tabindex={activeTab === 'prefs' ? 0 : -1}
        aria-selected={activeTab === 'prefs'}
        class:active={activeTab === 'prefs'}
        onclick={() => switchTab('prefs')}
      >
        {t.tabPreferences}
      </button>
      <button
        type="button"
        role="tab"
        class="settings-tab"
        id="settings-shortcuts"
        aria-controls="settings-panel"
        tabindex={activeTab === 'shortcuts' ? 0 : -1}
        aria-selected={activeTab === 'shortcuts'}
        class:active={activeTab === 'shortcuts'}
        onclick={() => switchTab('shortcuts')}
      >
        {t.tabShortcuts}
      </button>
    </div>

    <div class="settings-body" bind:this={panel} role="tabpanel" id="settings-panel"
      aria-labelledby={`settings-${activeTab}`} tabindex={activeTab === 'shortcuts' ? 0 : -1}>
      {#if activeTab === 'prefs'}
        <div class="settings-grid">
          <div class="settings-col">
            <div class="settings-card">
              <div class="settings-card-head">{t.sectionAppearance}</div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.languageLabel}</strong>
                  <small>{t.languageNote}</small>
                </div>
                <div class="settings-seg" role="group" aria-label={t.languageLabel}>
                  <button
                    type="button"
                    class:active={settings.locale === 'zh'}
                    aria-pressed={settings.locale === 'zh'}
                    onclick={() => setLocale('zh')}
                  >
                    {t.zhOption}
                  </button>
                  <button
                    type="button"
                    class:active={settings.locale === 'en'}
                    aria-pressed={settings.locale === 'en'}
                    onclick={() => setLocale('en')}
                  >
                    {t.enOption}
                  </button>
                </div>
              </div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.themeLabel}</strong>
                  <small>{t.themeNote}</small>
                </div>
                <div class="settings-seg" role="group" aria-label={t.themeLabel}>
                  <button
                    type="button"
                    class:active={theme === 'light'}
                    aria-pressed={theme === 'light'}
                    onclick={() => onThemeChange('light')}
                  >
                    {t.light}
                  </button>
                  <button
                    type="button"
                    class:active={theme === 'dark'}
                    aria-pressed={theme === 'dark'}
                    onclick={() => onThemeChange('dark')}
                  >
                    {t.dark}
                  </button>
                </div>
              </div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.uiStyleLabel}</strong>
                  <small>{t.uiStyleNote}</small>
                </div>
                <div class="settings-seg" role="group" aria-label={t.uiStyleLabel}>
                  <button
                    type="button"
                    class:active={($interfaceStyle ?? 'classic') === 'classic'}
                    aria-pressed={($interfaceStyle ?? 'classic') === 'classic'}
                    onclick={() => selectInterface('classic')}
                  >
                    {t.uiStyleClassic}
                  </button>
                  <button
                    type="button"
                    class:active={($interfaceStyle ?? 'classic') === 'fusion'}
                    aria-pressed={($interfaceStyle ?? 'classic') === 'fusion'}
                    onclick={() => selectInterface('fusion')}
                  >
                    {t.uiStyleFusion}
                  </button>
                </div>
              </div>
            </div>

            <div class="settings-card">
              <div class="settings-card-head">{t.sectionPlayback}</div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.albumSlideshowLabel}</strong>
                  <small id="album-slideshow-note">{t.albumSlideshowNote}</small>
                </div>
                <button
                  type="button"
                  class="settings-btn"
                  class:primary={settings.albumSlideshow}
                  aria-pressed={settings.albumSlideshow}
                  aria-label={t.albumSlideshowLabel}
                  aria-describedby="album-slideshow-note"
                  onclick={() => onUpdateSettings({ ...settings, albumSlideshow: !settings.albumSlideshow })}
                >
                  {settings.albumSlideshow ? t.on : t.off}
                </button>
              </div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.unboxLabel}</strong>
                  <small>{t.unboxNote}</small>
                </div>
                <button
                  type="button"
                  class="settings-btn"
                  class:primary={settings.unboxOnOpen}
                  aria-pressed={settings.unboxOnOpen}
                  aria-label={t.unboxLabel}
                  onclick={toggleUnbox}
                >
                  {settings.unboxOnOpen ? t.on : t.off}
                </button>
              </div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.grainLabel}</strong>
                  <small>{t.grainNote}</small>
                </div>
                <button
                  type="button"
                  class="settings-btn"
                  class:primary={settings.globalGrain}
                  aria-pressed={settings.globalGrain}
                  aria-label={t.grainLabel}
                  onclick={toggleGrain}
                >
                  {settings.globalGrain ? t.on : t.off}
                </button>
              </div>

              <div class="settings-row">
                <div class="settings-row-meta">
                  <strong>{t.trayLabel}</strong>
                  <small>{t.trayNote}</small>
                </div>
                <button
                  type="button"
                  class="settings-btn"
                  class:primary={settings.closeToTray}
                  aria-pressed={settings.closeToTray}
                  aria-label={t.trayLabel}
                  onclick={toggleCloseToTray}
                >
                  {settings.closeToTray ? t.on : t.off}
                </button>
              </div>
            </div>
          </div>

          <div class="settings-col">
            <div class="settings-card">
              <div class="settings-card-head">{t.sectionCache}</div>
              <div class="settings-note">
                {native || onFetchCacheStats ? t.cacheNote : t.cachePreviewNote}
              </div>

              <div class="cache-metrics">
                <div class="cache-metric-row">
                  <span>{t.thumbsLabel}</span>
                  <strong>
                    {cacheStats
                      ? `${formatCacheBytes(cacheStats.thumbBytes)} (${cacheStats.thumbFiles} ${t.filesUnit})`
                      : '—'}
                  </strong>
                </div>
                <div class="cache-metric-row">
                  <span>{t.coversLabel}</span>
                  <strong>
                    {cacheStats
                      ? `${formatCacheBytes(cacheStats.coverBytes)} (${cacheStats.coverFiles} ${t.filesUnit})`
                      : '—'}
                  </strong>
                </div>
                <div class="cache-metric-row total">
                  <span>{t.totalLabel}</span>
                  <strong>
                    {cacheStats
                      ? `${formatCacheBytes(cacheStats.totalBytes)} (${cacheStats.totalFiles} ${t.filesUnit})`
                      : '—'}
                  </strong>
                </div>
              </div>

              <div class="cache-actions">
                <button
                  type="button"
                  class="settings-btn"
                  disabled={cacheClearing || confirmClear || !onFetchCacheStats}
                  aria-disabled={cacheLoading}
                  aria-busy={cacheLoading}
                  onclick={() => { void refreshCache() }}
                >
                  {t.refreshCache}
                </button>
                {#if !confirmClear}
                  <button
                    type="button"
                    class="settings-btn danger"
                    bind:this={clearButton}
                    disabled={cacheLoading || cacheClearing || !onClearCache}
                    onclick={() => toggleConfirmation(true)}
                  >
                    {t.clearCache}
                  </button>
                {:else}
                  <button
                    type="button"
                    class="settings-btn danger confirm"
                    disabled={cacheClearing}
                    onclick={() => { void executeClearCache() }}
                  >
                    {cacheClearing ? t.clearingCache : t.confirmClearCache}
                  </button>
                  <button
                    type="button"
                    class="settings-btn"
                    bind:this={cancelButton}
                    disabled={cacheClearing}
                    onclick={() => toggleConfirmation(false)}
                  >
                    {t.cancel}
                  </button>
                {/if}
              </div>

              {#if cacheError}
                <div class="cache-status is-error" role="alert">{t[cacheError]}</div>
              {:else if cleared}
                <div class="cache-status" role="status">{t.clearedPrefix} · {cleared.removedFiles} {t.filesUnit} · {formatCacheBytes(cleared.freedBytes)}</div>
              {/if}

              <div class="settings-note">{t.cacheSafeNote}</div>
            </div>

            <div class="settings-card">
              <div class="settings-card-head">{t.sectionAbout}</div>
              <div class="settings-kv">
                <span>{t.versionLabel}</span>
                <strong>AarE Archive v0.1.0-alpha.1</strong>
              </div>
              <div class="settings-kv">
                <span>{t.securityLabel}</span>
                <strong>{t.securityValue}</strong>
              </div>
            </div>
          </div>
        </div>
      {:else}
        <div class="settings-note">{t.shortcutsNote}</div>
        <div class="shortcuts-grid">
          {#each shortcutGroups as group (group.id)}
            <div class="settings-card">
              <div class="settings-card-head">{group.title}</div>
              {#each group.items as item (item.action)}
                <div class="shortcut-row">
                  <div class="shortcut-keys">
                    {#each item.keys as k (k)}
                      <kbd>{k}</kbd>
                    {/each}
                  </div>
                  <span class="shortcut-action">{item.action}</span>
                </div>
              {/each}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>
