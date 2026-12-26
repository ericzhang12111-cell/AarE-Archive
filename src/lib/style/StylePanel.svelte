<script lang="ts">
  import { interfaces, interfaceStyle, selectInterface } from './interfacePreference.ts'
  import { untrack } from 'svelte'
  import type { CaseSummary } from '../../shared/ipc.ts'
  import {
    ArchiveStage3D,
    type DetailPartCallout,
    type Stage3DPerfTelemetry
  } from '../archive/stage3d/ArchiveStage3D.ts'
  import {
    SECTIONAL_PARTS,
    getSectionalPartSpec,
    isHighDetailSkin,
    resolveSectionalVariant
  } from '../case-engineering/detailPolicy.ts'
  import PartSpecCard from '../case-engineering/PartSpecCard.svelte'
  import { createDefaultStyleConfig } from './store.ts'
  import {
    loadStyleControlTier,
    saveStyleControlTier,
    type StyleControlTier
  } from './controlTier.ts'
  import {
    applyStudioPreset,
    CASE_SKINS,
    CASE_SKIN_LIST,
    kelvinToRgb,
    rgbToHex,
    RENDER_QUALITY_LIST,
    RENDER_QUALITY_PRESETS,
    ROOM_LIGHTS,
    ROOM_LIGHT_LIST,
    ROOM_SURFACES,
    ROOM_SURFACE_LIST,
    STUDIO_PRESETS,
    STUDIO_PRESET_LIST,
    type ArrayFloorParams,
    type CameraRenderParams,
    type CaseSkinId,
    type CustomLightRig,
    type HoverMode,
    type LightKind,
    type MaterialSssParams,
    type OpticsPostParams,
    type RenderQualityId,
    type RoomLightId,
    type RoomSurfaceId,
    type StudioPresetId,
    type ThemeMode,
    type VisualStyleConfig
  } from './types.ts'
  import {
    deleteCustomStylePreset,
    loadCustomStylePresets,
    parseStyleImportJson,
    renameCustomStylePreset,
    saveCustomStylePresets,
    serializeLightingEnvJson,
    serializeStudioWorkspaceJson,
    slugifyPresetFilename,
    upsertCustomStylePreset,
    type CustomStylePreset
  } from './workspacePresets.ts'
  import { zhHover, zhLight, zhLightKind, zhQuality, zhSkins, zhStudio, zhSurface } from './styleLabels.ts'
  import './style.css'

  // Static crops from the Studio preview. Keep the preset gradient as a fallback.
  const samples = import.meta.glob<string>('./samples/*.webp', { eager: true, import: 'default' })

  interface Props {
    config: VisualStyleConfig
    locale?: 'zh' | 'en'
    active?: boolean
    onChange: (next: VisualStyleConfig) => void
    onBack?: () => void
  }

  let { config, locale = 'en', active = true, onChange, onBack }: Props = $props()

  function t(zh: string, en: string) {
    return locale === 'zh' ? zh : en
  }

  type StyleTab = 'cases' | 'lighting' | 'camera' | 'optics'
  let activeTab = $state<StyleTab>('cases')
  let controlTier = $state<StyleControlTier>(loadStyleControlTier())
  const isAdvanced = $derived(controlTier === 'advanced')
  let previewView = $state<'room' | 'single'>('room')
  let singleExplode = $state(0)
  let singleIsolatedPart = $state<number | null>(null)
  let singlePartCallout = $state<DetailPartCallout | null>(null)
  const singlePartSpec = $derived(
    singleIsolatedPart !== null ? getSectionalPartSpec(singleIsolatedPart, config.caseSkin) : null
  )
  function stepSingleIsolatedPart(delta: number): void {
    const base = singleIsolatedPart ?? 0
    const next = (base + delta + SECTIONAL_PARTS.length) % SECTIONAL_PARTS.length
    singleIsolatedPart = next
    if (singleExplode < 0.85) {
      singleExplode = 1
      stage?.setDetailExplode(1)
    }
    stage?.setIsolatedDetailPart(next)
  }
  function selectSingleIsolatedPart(index: number | null): void {
    const next = singleIsolatedPart === index ? null : index
    singleIsolatedPart = next
    if (next !== null && singleExplode < 0.85) {
      singleExplode = 1
      stage?.setDetailExplode(1)
    }
    stage?.setIsolatedDetailPart(next)
  }
  function setSingleExplode(val: number): void {
    singleExplode = val
    if (val <= 0.005) {
      singleIsolatedPart = null
      stage?.setIsolatedDetailPart(null)
    }
    stage?.setDetailExplode(val)
  }
  $effect(() => {
    if (previewView !== 'single' || !isHighDetailSkin(config.caseSkin)) {
      singleExplode = 0
      singleIsolatedPart = null
      stage?.setDetailExplode(0)
      stage?.setIsolatedDetailPart(null)
    } else if (stage) {
      stage.setDetailExplode(singleExplode)
      stage.setIsolatedDetailPart(singleIsolatedPart)
    }
  })
  let hostEl = $state<HTMLElement | null>(null)
  let stage: ArchiveStage3D | null = null
  let telemetry = $state<Stage3DPerfTelemetry | null>(null)
  let webglError = $state<string | null>(null)

  let customPresets = $state<CustomStylePreset[]>(loadCustomStylePresets())
  let activeWorkspaceId = $state<string | null>(null)
  let newWorkspaceName = $state('')
  let renamingId = $state<string | null>(null)
  let renameDraft = $state('')
  let importPasteOpen = $state(false)
  let importPasteText = $state('')
  let workspaceNotice = $state('')
  let workspaceError = $state('')
  let importFileInput = $state<HTMLInputElement | null>(null)
  let workspaceTimer = 0

  const STUDIO_SAMPLES: CaseSummary[] = [
    {
      caseId: 'studio-01',
      archiveNo: 'STY-001',
      title: 'SPECIMEN PLATE I',
      kind: 'mixed',
      itemCount: 16,
      pickedCount: 4,
      year: 2025,
      online: true
    },
    {
      caseId: 'studio-02',
      archiveNo: 'STY-002',
      title: 'OPTICAL CARRIER',
      kind: 'audio',
      itemCount: 12,
      pickedCount: 3,
      year: 2024,
      online: true
    },
    {
      caseId: 'studio-03',
      archiveNo: 'STY-003',
      title: 'FIELD CONTACT',
      kind: 'photo',
      itemCount: 28,
      pickedCount: 9,
      year: 2026,
      online: true
    }
  ]

  const KINDS: CaseSummary['kind'][] = ['mixed', 'audio', 'photo', 'video', 'artbook']
  const STUDIO_ROOM_SAMPLES: CaseSummary[] = Array.from({ length: 108 }, (_, i) => ({
    caseId: `studio-rm-${i + 1}`,
    archiveNo: `ARC-${String(i + 1).padStart(3, '0')}`,
    title: STUDIO_SAMPLES[i % STUDIO_SAMPLES.length].title,
    kind: KINDS[i % KINDS.length],
    itemCount: 8 + (i % 14),
    pickedCount: 1 + (i % 5),
    year: 2020 + (i % 7),
    online: true
  }))

  const LIGHT_KINDS: Array<{ id: LightKind; label: string }> = [
    { id: 'area', label: 'SOFTBOX' },
    { id: 'spot', label: 'SPOT' },
    { id: 'point', label: 'POINT' },
    { id: 'directional', label: 'SUN / DIR' }
  ]

  const COLOR_SWATCHES = ['#ffffff', '#fff0dc', '#ff9d42', '#7cc8ff', '#a890ff', '#58ec9c']

  const liveKeyHex = $derived(
    config.customLight.colorMode === 'custom'
      ? config.customLight.colorHex
      : rgbToHex(kelvinToRgb(config.customLight.kelvin))
  )

  const activePresetLabel = $derived(
    config.studioPreset === 'custom'
      ? t('自定义灯组', 'CUSTOM RIG')
      : t(zhStudio[config.studioPreset].shortLabel, STUDIO_PRESETS[config.studioPreset].shortLabel)
  )

  function patch(partial: Partial<VisualStyleConfig>, keepPreset = false): void {
    onChange({
      ...config,
      ...(keepPreset ? {} : { studioPreset: 'custom' as const }),
      ...partial
    })
  }

  function patchRig(partial: Partial<CustomLightRig>): void {
    onChange({
      ...config,
      studioPreset: 'custom',
      roomLight: 'custom',
      customLight: { ...config.customLight, ...partial }
    })
  }

  function patchCamera(partial: Partial<CameraRenderParams>): void {
    onChange({
      ...config,
      studioPreset: 'custom',
      camera: { ...config.camera, ...partial }
    })
  }

  function patchArrayFloor(partial: Partial<ArrayFloorParams>): void {
    onChange({
      ...config,
      studioPreset: 'custom',
      arrayFloor: { ...config.arrayFloor, ...partial }
    })
  }

  function patchOptics(partial: Partial<OpticsPostParams>): void {
    onChange({
      ...config,
      studioPreset: 'custom',
      optics: { ...config.optics, ...partial }
    })
  }

  function patchMaterial(partial: Partial<MaterialSssParams>): void {
    const nextMat = { ...config.material, ...partial }
    onChange({
      ...config,
      studioPreset: 'custom',
      caseFrost: nextMat.coverFrost,
      material: nextMat
    })
  }

  function selectStudioPreset(id: Exclude<StudioPresetId, 'custom'>): void {
    onChange(applyStudioPreset(config, id))
  }

  function selectSkin(id: CaseSkinId): void {
    patch({ caseSkin: id })
  }

  function selectSurface(id: RoomSurfaceId): void {
    const meta = ROOM_SURFACES[id]
    const rgb = meta.recommendedTheme === 'dark' ? meta.fogRgbDark : meta.fogRgbLight
    onChange({
      ...config,
      studioPreset: 'custom',
      roomSurface: id,
      theme: meta.recommendedTheme,
      arrayFloor: {
        ...config.arrayFloor,
        floorColorHex: rgbToHex(meta.floorGlowRgb)
      },
      optics: {
        ...config.optics,
        fogColorHex: rgbToHex(rgb)
      }
    })
  }

  function selectLightPreset(id: RoomLightId): void {
    const rig = ROOM_LIGHTS[id].rig
    onChange({
      ...config,
      studioPreset: 'custom',
      roomLight: id,
      customLight: { ...rig }
    })
  }

  function selectTheme(theme: ThemeMode): void {
    patch({ theme }, true)
  }

  function selectHover(hoverMode: HoverMode): void {
    patch({ hoverMode }, true)
  }

  function selectRenderQuality(renderQuality: RenderQualityId): void {
    patch({ renderQuality }, true)
  }

  function resetAll(): void {
    activeWorkspaceId = null
    onChange(createDefaultStyleConfig())
  }

  function showWorkspaceMessage(msg: string, isError = false): void {
    window.clearTimeout(workspaceTimer)
    if (isError) {
      workspaceError = msg
      workspaceNotice = ''
    } else {
      workspaceError = ''
      workspaceNotice = msg
      workspaceTimer = window.setTimeout(() => {
        workspaceNotice = ''
      }, 3600)
    }
  }

  function persistWorkspaces(next: CustomStylePreset[]): void {
    customPresets = saveCustomStylePresets(next)
  }

  function saveCurrentWorkspace(existingId?: string): void {
    const fallbackName =
      existingId
        ? customPresets.find((p) => p.id === existingId)?.name ?? `${t('工作区', 'STUDIO')} ${customPresets.length + 1}`
        : newWorkspaceName.trim() || `${t('工作区', 'STUDIO')} ${customPresets.length + 1}`
    const { presets, saved } = upsertCustomStylePreset(customPresets, fallbackName, config, existingId)
    persistWorkspaces(presets)
    activeWorkspaceId = saved.id
    if (!existingId) newWorkspaceName = ''
    showWorkspaceMessage(
      locale === 'zh'
        ? `已保存工作区预设「${saved.name}」`
        : `Saved workspace preset "${saved.name}"`
    )
  }

  function applyCustomWorkspace(ws: CustomStylePreset): void {
    activeWorkspaceId = ws.id
    onChange({
      ...ws.config,
      customLight: { ...ws.config.customLight },
      camera: { ...ws.config.camera },
      arrayFloor: { ...ws.config.arrayFloor },
      optics: { ...ws.config.optics },
      material: { ...ws.config.material }
    })
    showWorkspaceMessage(
      locale === 'zh'
        ? `已应用工作区「${ws.name}」`
        : `Applied workspace "${ws.name}"`
    )
  }

  function startRenameWorkspace(ws: CustomStylePreset): void {
    renamingId = ws.id
    renameDraft = ws.name
  }

  function commitRenameWorkspace(): void {
    if (!renamingId) return
    const next = renameCustomStylePreset(customPresets, renamingId, renameDraft)
    persistWorkspaces(next)
    renamingId = null
    renameDraft = ''
    showWorkspaceMessage(locale === 'zh' ? '已重命名预设' : 'Renamed workspace preset')
  }

  function removeCustomWorkspace(ws: CustomStylePreset): void {
    persistWorkspaces(deleteCustomStylePreset(customPresets, ws.id))
    if (activeWorkspaceId === ws.id) activeWorkspaceId = null
    if (renamingId === ws.id) renamingId = null
    showWorkspaceMessage(
      locale === 'zh'
        ? `已删除工作区「${ws.name}」`
        : `Deleted workspace "${ws.name}"`
    )
  }

  function downloadJsonText(filename: string, text: string): void {
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function exportStudioJson(presetName?: string, cfgOverride?: VisualStyleConfig): void {
    const baseName = presetName ?? (newWorkspaceName.trim() || activePresetLabel || 'AARE STUDIO')
    const json = serializeStudioWorkspaceJson(baseName, cfgOverride ?? config)
    downloadJsonText(slugifyPresetFilename(baseName, 'studio'), json)
    showWorkspaceMessage(
      locale === 'zh'
        ? `已导出工作区 JSON「${baseName}」`
        : `Exported Studio workspace JSON (${baseName})`
    )
  }

  function exportLightingJson(): void {
    const baseName =
      ROOM_LIGHTS[config.roomLight]?.label ?? (config.roomLight === 'custom' ? 'CUSTOM RIG' : 'AARE LIGHT')
    const json = serializeLightingEnvJson(baseName, config)
    downloadJsonText(slugifyPresetFilename(baseName, 'lighting'), json)
    showWorkspaceMessage(
      locale === 'zh'
        ? `已导出独立灯光与环境 JSON (${baseName})`
        : `Exported standalone lighting JSON (${baseName})`
    )
  }

  function applyImportedJsonText(rawText: string, saveAsPreset = false): void {
    try {
      const parsed = parseStyleImportJson(rawText, config, locale)
      onChange(parsed.config)
      if (parsed.kind === 'studio-workspace' && saveAsPreset) {
        const { presets, saved } = upsertCustomStylePreset(customPresets, parsed.name, parsed.config)
        persistWorkspaces(presets)
        activeWorkspaceId = saved.id
      } else {
        activeWorkspaceId = null
      }
      importPasteOpen = false
      importPasteText = ''
      showWorkspaceMessage(
        parsed.kind === 'lighting-env'
          ? locale === 'zh'
            ? `已导入灯光/环境配置「${parsed.name}」（保留当前盒体与镜头）`
            : `Imported lighting rig "${parsed.name}" (preserved case & camera)`
          : locale === 'zh'
            ? `已导入工作区「${parsed.name}」`
            : `Imported Studio workspace "${parsed.name}"`
      )
    } catch (err) {
      showWorkspaceMessage(err instanceof Error ? err.message : String(err), true)
    }
  }

  async function handleImportFileChange(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    try {
      const text = await file.text()
      applyImportedJsonText(text, true)
    } catch (err) {
      showWorkspaceMessage(err instanceof Error ? err.message : String(err), true)
    }
  }

  function selectControlTier(tier: StyleControlTier): void {
    controlTier = saveStyleControlTier(tier)
  }

  function setCameraPreset(preset: 'room' | 'overview' | 'close'): void {
    if (preset === 'room') {
      patchCamera({ yaw: -0.96, pitch: 0.145, distance: 43.0, fov: 12.2, targetY: 3.35, targetShiftX: 1.35 })
    } else if (preset === 'overview') {
      patchCamera({ yaw: -0.72, pitch: 0.56, distance: 46.0, fov: 22.0, targetY: 2.35, targetShiftX: 0 })
    } else {
      patchCamera({ yaw: -0.52, pitch: 0.16, distance: 22.0, fov: 14.0, targetY: 2.35, targetShiftX: 0 })
    }
  }

  // Mount/re-mount live WebGL2 preview when ROOM ARRAY / SINGLE CASE toggles
  $effect(() => {
    const el = hostEl
    const view = previewView
    if (!el) return

    const initial = untrack(() => ({
      ...config,
      customLight: { ...config.customLight },
      camera: { ...config.camera },
      arrayFloor: { ...config.arrayFloor },
      optics: { ...config.optics },
      material: { ...config.material }
    }))

    try {
      const s = new ArchiveStage3D(
        el,
        view === 'room' ? STUDIO_ROOM_SAMPLES : STUDIO_SAMPLES,
        initial,
        {
          onSelect: () => {},
          onCallout: () => {},
          onTelemetry: (t) => {
            telemetry = t
          },
          onCameraChange: (cam) => {
            if (view === 'room') patchCamera(cam)
          },
          onDetailPartHover: (callout) => {
            singlePartCallout = view === 'single' ? callout : null
          },
          onDetailPartSelect: (partIdx) => {
            if (view === 'single') {
              singleIsolatedPart = partIdx
              if (partIdx !== null && singleExplode < 0.85) singleExplode = 1
            }
          }
        },
        view === 'single'
      )
      if (view === 'room' && STUDIO_ROOM_SAMPLES[38]) {
        s.setSelectedCase(STUDIO_ROOM_SAMPLES[38].caseId, false)
      }
      stage = s
      webglError = null
    } catch (err) {
      webglError = err instanceof Error ? err.message : 'WebGL2 studio unavailable'
    }

    return () => {
      window.clearTimeout(workspaceTimer)
      stage?.dispose()
      stage = null
    }
  })

  $effect(() => {
    const snapshot: VisualStyleConfig = {
      ...config,
      customLight: { ...config.customLight },
      camera: { ...config.camera },
      arrayFloor: { ...config.arrayFloor },
      optics: { ...config.optics },
      material: { ...config.material },
      renderQuality: config.renderQuality,
      showPerfHud: config.showPerfHud
    }
    stage?.setStyleConfig(snapshot)
  })
  function handleStyleKeydown(e: KeyboardEvent): void {
    if (!active || previewView !== 'single' || !isHighDetailSkin(config.caseSkin)) return
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
    const target = e.target as HTMLElement | null
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return
    }
    if (e.code === 'Space') {
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return
      e.preventDefault()
      if (singleIsolatedPart !== null) {
        singleIsolatedPart = null
        stage?.setIsolatedDetailPart(null)
      } else {
        setSingleExplode(singleExplode > 0.02 ? 0 : 1)
      }
      return
    }
    if (e.key === 'Escape') {
      if (singleIsolatedPart !== null) {
        e.preventDefault()
        singleIsolatedPart = null
        stage?.setIsolatedDetailPart(null)
      } else if (singleExplode > 0.02) {
        e.preventDefault()
        setSingleExplode(0)
      }
      return
    }
    if (singleExplode > 0.05 || singleIsolatedPart !== null) {
      if (e.key >= '1' && e.key <= '9') {
        e.preventDefault()
        selectSingleIsolatedPart(Number(e.key) - 1)
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        stepSingleIsolatedPart(1)
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        stepSingleIsolatedPart(-1)
      }
    }
  }
</script>

<svelte:window onkeydown={handleStyleKeydown} />
<div class="style-panel" class:is-dark={config.theme === 'dark'}>
  <header class="style-header">
    <div class="st-group">
      {#if onBack}
        <button type="button" class="st-btn" onclick={() => onBack?.()}>{t('← 档案室', '← ARCHIVE')}</button>
      {/if}
      <span class="st-tag">{t('05 · 风格棚', '05 · STYLE // 3D STUDIO')}</span>
    </div>

    <div class="st-tabs" role="tablist" aria-label={t('风格分类', 'Style categories')}>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'cases'}
        class:active={activeTab === 'cases'}
        onclick={() => (activeTab = 'cases')}
      >
        {t('预设与模型', 'PRESETS & MODELS')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'lighting'}
        class:active={activeTab === 'lighting'}
        onclick={() => (activeTab = 'lighting')}
      >
        {t('影棚灯光', 'STUDIO LIGHTING')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'camera'}
        class:active={activeTab === 'camera'}
        onclick={() => (activeTab = 'camera')}
      >
        {t('镜头与阵列', 'CAMERA & ARRAY')}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'optics'}
        class:active={activeTab === 'optics'}
        onclick={() => (activeTab = 'optics')}
      >
        {t('光学与材质', 'OPTICS & MATERIAL')}
      </button>
    </div>

    <div class="st-group">
      <button
        type="button"
        class="st-btn"
        class:active={config.theme === 'light'}
        onclick={() => selectTheme('light')}
      >
        {t('浅色', 'LIGHT')}
      </button>
      <button
        type="button"
        class="st-btn"
        class:active={config.theme === 'dark'}
        onclick={() => selectTheme('dark')}
      >
        {t('深色', 'DARK')}
      </button>
      <button type="button" class="st-btn" onclick={resetAll}>{t('重置', 'RESET')}</button>
    </div>
  </header>

  <div class="style-body">
    <section class="style-controls" aria-label={t('风格参数', 'Style controls')}>
      <div class="interface-switch" role="group" aria-label={locale === 'zh' ? '界面风格' : 'Interface'}>
        <strong>{locale === 'zh' ? '界面风格' : 'INTERFACE'}</strong>
        {#each interfaces as style}
          <button
            type="button"
            class="st-btn"
            class:active={($interfaceStyle ?? 'classic') === style}
            aria-pressed={($interfaceStyle ?? 'classic') === style}
            onclick={() => selectInterface(style)}
          >{style === 'classic' ? t('Classic（瑞士风格）', 'Classic (Swiss)') : 'Fusion'}</button>
        {/each}
      </div>
      <input
        bind:this={importFileInput}
        type="file"
        accept="application/json,.json"
        hidden
        onchange={handleImportFileChange}
      />
      {#if workspaceError}
        <div class="ws-feedback is-error" role="alert">
          <span>{workspaceError}</span>
          <button type="button" class="st-btn sm" aria-label={t('关闭错误提示', 'Dismiss error')} onclick={() => { workspaceError = '' }}>×</button>
        </div>
      {:else if workspaceNotice}
        <div class="ws-feedback" role="status">
          <span>{workspaceNotice}</span>
          <button type="button" class="st-btn sm" aria-label={t('关闭提示', 'Dismiss notice')} onclick={() => { workspaceNotice = '' }}>×</button>
        </div>
      {/if}
      {#if activeTab !== 'cases'}
        <div class="tier-bar" role="region" aria-label={t('风格参数复杂度', 'Style parameter complexity')}>
          <div class="tier-meta">
            <strong>{t('参数模式', 'CONTROL TIER')}</strong>
            <small>{isAdvanced ? t('已展开全部专业参数', 'All studio controls') : t('仅显示常用参数', 'Essential controls only')}</small>
          </div>
          <div class="tier-seg" role="group" aria-label={t('参数模式', 'Control tier')}>
            <button
              type="button"
              class:active={!isAdvanced}
              onclick={() => selectControlTier('basic')}
            >
              {t('精简', 'BASIC')}
            </button>
            <button
              type="button"
              class:active={isAdvanced}
              onclick={() => selectControlTier('advanced')}
            >
              {t('进阶', 'ADV')}
            </button>
          </div>
        </div>
      {/if}

      {#if activeTab === 'cases'}
        <div class="st-section-head">
          <span>{t('渲染画质 · GPU', 'RENDER QUALITY · GPU ENGINE')}</span>
          <span>{t(zhQuality[config.renderQuality].shortLabel, RENDER_QUALITY_PRESETS[config.renderQuality].shortLabel)}</span>
        </div>

        <div class="preset-chips" role="group" aria-label={t('渲染画质预设', 'Render quality preset')}>
          {#each RENDER_QUALITY_LIST as tier (tier.id)}
            <button
              type="button"
              class="st-btn sm"
              class:active={config.renderQuality === tier.id}
              title={t(zhQuality[tier.id].note, tier.note)}
              onclick={() => selectRenderQuality(tier.id)}
            >
              {t(zhQuality[tier.id].shortLabel, tier.shortLabel)}
            </button>
          {/each}
        </div>

        <div class="st-section-head">
          <span>{t('影棚预设 · 7 组', 'STUDIO PRESETS (7 · 1-CLICK REALTIME)')}</span>
          <span>{t('当前', 'ACTIVE')} · {activePresetLabel}</span>
        </div>

        <div class="skin-grid">
          {#each STUDIO_PRESET_LIST as preset (preset.id)}
            <button
              type="button"
              class="skin-card"
              class:active={config.studioPreset === preset.id}
              onclick={() => { activeWorkspaceId = null; selectStudioPreset(preset.id) }}
            >
              <div class="skin-swatch" style={`background: ${preset.swatchCss};`}>
                {#if samples[`./samples/${preset.id}.webp`]}
                  <img class="skin-thumb" alt="" src={samples[`./samples/${preset.id}.webp`]} />
                {/if}
              </div>
              <b>{t(zhStudio[preset.id].label, preset.label)}</b>
              <small>{t(zhStudio[preset.id].note, preset.note)}</small>
            </button>
          {/each}
        </div>

        <div class="st-section-head" style="margin-top: 6px;">
          <span>{locale === 'zh' ? `自定义工作区 (${customPresets.length})` : `CUSTOM WORKSPACES (${customPresets.length})`}</span>
          <span>{t('JSON 导入与导出', 'JSON I/O')}</span>
        </div>

        <div class="ws-toolbar">
          <div class="ws-create-row">
            <input
              type="text"
              class="ws-input"
              maxlength="42"
              placeholder={locale === 'zh' ? '输入工作区名称...' : 'Workspace preset name...'}
              aria-label={t('自定义工作区名称', 'Custom workspace preset name')}
              bind:value={newWorkspaceName}
              onkeydown={(e) => { if (e.key === 'Enter') saveCurrentWorkspace() }}
            />
            <button type="button" class="st-btn active" onclick={() => saveCurrentWorkspace()}>
              {locale === 'zh' ? '保存预设' : 'SAVE PRESET'}
            </button>
          </div>
          <div class="preset-chips">
            <button type="button" class="st-btn sm" onclick={() => exportStudioJson()}>
              {t('导出工作区', 'EXPORT STUDIO')}
            </button>
            <button type="button" class="st-btn sm" onclick={() => exportLightingJson()}>
              {t('导出灯光', 'EXPORT LIGHTING')}
            </button>
            <button type="button" class="st-btn sm" onclick={() => importFileInput?.click()}>
              {t('导入 JSON', 'IMPORT JSON')}
            </button>
            <button
              type="button"
              class="st-btn sm"
              class:active={importPasteOpen}
              onclick={() => { importPasteOpen = !importPasteOpen }}
            >
              {t('粘贴 JSON', 'PASTE JSON')}
            </button>
          </div>
        </div>

        {#if importPasteOpen}
          <div class="ws-paste-box">
            <textarea
              class="ws-textarea"
              rows="5"
              placeholder={locale === 'zh' ? '粘贴工作区或灯光配置 JSON…' : 'Paste Studio workspace or lighting rig JSON…'}
              aria-label={t('粘贴工作区或灯光 JSON', 'Paste style or lighting JSON')}
              bind:value={importPasteText}
            ></textarea>
            <div class="preset-chips">
              <button
                type="button"
                class="st-btn sm active"
                onclick={() => applyImportedJsonText(importPasteText, true)}
              >
                {locale === 'zh' ? '导入并应用' : 'APPLY JSON'}
              </button>
              <button
                type="button"
                class="st-btn sm"
                onclick={() => { importPasteOpen = false; importPasteText = '' }}
              >
                {locale === 'zh' ? '取消' : 'CANCEL'}
              </button>
            </div>
          </div>
        {/if}

        {#if customPresets.length > 0}
          <div class="skin-grid">
            {#each customPresets as ws (ws.id)}
              <div class="skin-card ws-card" class:active={activeWorkspaceId === ws.id}>
                <button
                  type="button"
                  class="ws-apply-btn"
                  onclick={() => applyCustomWorkspace(ws)}
                >
                  <div class="skin-swatch" style={`background: ${ws.swatchCss};`}></div>
                  <b>{ws.name}</b>
                  <small>{ws.config.caseSkin.toUpperCase()} · {ws.config.theme.toUpperCase()} · {ws.config.customLight.kelvin}K</small>
                </button>
                {#if renamingId === ws.id}
                  <div class="ws-rename-row">
                    <input
                      type="text"
                      class="ws-input sm"
                      maxlength="42"
                      aria-label={t('重命名工作区', 'Rename custom workspace')}
                      bind:value={renameDraft}
                      onkeydown={(e) => {
                        if (e.key === 'Enter') commitRenameWorkspace()
                        else if (e.key === 'Escape') renamingId = null
                      }}
                    />
                    <button type="button" class="st-btn sm active" onclick={commitRenameWorkspace}>{t('确认', 'OK')}</button>
                    <button type="button" class="st-btn sm" aria-label={t('取消重命名', 'Cancel rename')} onclick={() => { renamingId = null }}>×</button>
                  </div>
                {:else}
                  <div class="ws-actions">
                    <button type="button" class="st-btn sm" title={t('用当前参数覆盖预设', 'Overwrite with current parameters')} onclick={() => saveCurrentWorkspace(ws.id)}>{t('更新', 'UPD')}</button>
                    <button type="button" class="st-btn sm" title={t('重命名预设', 'Rename preset')} onclick={() => startRenameWorkspace(ws)}>{t('改名', 'REN')}</button>
                    <button type="button" class="st-btn sm" title={t('导出工作区 JSON', 'Export workspace JSON')} onclick={() => exportStudioJson(ws.name, ws.config)}>JSON</button>
                    <button type="button" class="st-btn sm ws-del" title={t('删除预设', 'Delete preset')} onclick={() => removeCustomWorkspace(ws)}>{t('删除', 'DEL')}</button>
                  </div>
                {/if}
              </div>
            {/each}
          </div>
        {:else}
          <div class="ws-empty">
            {locale === 'zh'
              ? '尚无自定义工作区。调整灯光或材质后可保存预设，也可以导入 JSON。'
              : 'No saved custom workspaces yet. Save your current studio rig or import JSON.'}
          </div>
        {/if}

        <div class="st-section-head" style="margin-top: 6px;">
          <span>{t('档案盒 · 5 款原版与 6 款九层版', 'CAD CASE MODELS (11 · 5 ORIGINAL + 6 AARE 9-LAYER)')}</span>
          <span>{t('当前', 'ACTIVE')} · {t(zhSkins[config.caseSkin].shortLabel, CASE_SKINS[config.caseSkin].shortLabel)}</span>
        </div>

        <div class="skin-grid">
          {#each CASE_SKIN_LIST as skin (skin.id)}
            <button
              type="button"
              class="skin-card"
              class:active={config.caseSkin === skin.id}
              onclick={() => selectSkin(skin.id)}
            >
              <div class="skin-swatch" style={`background: ${skin.swatchCss};`}>
                {#if samples[`./samples/${skin.id}.webp`]}
                  <img class="skin-thumb" alt="" src={samples[`./samples/${skin.id}.webp`]} />
                {/if}
                {#if isHighDetailSkin(skin.id)}
                  <span class="skin-cad-badge">{locale === 'zh' ? `9层 · ${resolveSectionalVariant(skin.id).toUpperCase()}` : `9-LAYER · ${resolveSectionalVariant(skin.id).toUpperCase()}`}</span>
                {/if}
              </div>
              <b>{t(zhSkins[skin.id].label, skin.label)}</b>
              <small>{t(zhSkins[skin.id].note, skin.note)}</small>
            </button>
          {/each}
        </div>

        <div class="toggle-row">
          <div>
            <strong>{t('磨砂扩散', 'FROST DIFFUSION')}</strong>
            <small>{t('为未选中的档案盒封面加上半透明磨砂膜', 'Translucent frosted dispersion film over unselected specimen covers')}</small>
          </div>
          <button
            type="button"
            class="st-btn"
            class:active={config.material.coverFrost}
            onclick={() => patchMaterial({ coverFrost: !config.material.coverFrost })}
          >
            {config.material.coverFrost ? t('开', 'ON') : t('关', 'OFF')}
          </button>
        </div>
      {:else if activeTab === 'lighting'}
        <div class="st-section-head">
          <span>{t('影棚灯光预设', 'STUDIO LIGHTING PRESETS')}</span>
          <span>{t(zhLight[config.roomLight], ROOM_LIGHTS[config.roomLight].label)}</span>
        </div>

        <div class="preset-chips">
          {#each ROOM_LIGHT_LIST as preset (preset.id)}
            <button
              type="button"
              class="st-btn sm"
              class:active={config.roomLight === preset.id}
              onclick={() => selectLightPreset(preset.id)}
            >
              {t(zhLight[preset.id], preset.label)}
            </button>
          {/each}
          {#if config.roomLight === 'custom'}
            <span class="st-btn sm active">{t('自定义灯组', 'CUSTOM RIG')}</span>
          {/if}
        </div>

        <div class="preset-chips">
          <button type="button" class="st-btn sm" onclick={() => exportLightingJson()}>
            {t('导出灯组 JSON', 'EXPORT RIG JSON')}
          </button>
          <button type="button" class="st-btn sm" onclick={() => importFileInput?.click()}>
            {t('导入灯组 JSON', 'IMPORT RIG JSON')}
          </button>
        </div>

        <div class="st-section-head">
          <span>{t('主光源类型', 'KEY LIGHT TYPE')}</span>
          <span>{t(zhLightKind[config.customLight.kind], config.customLight.kind.toUpperCase())}</span>
        </div>

        <div class="light-kind-seg" role="group" aria-label={t('光源类型', 'Light source type')}>
          {#each LIGHT_KINDS as lk (lk.id)}
            <button
              type="button"
              class:active={config.customLight.kind === lk.id}
              onclick={() => patchRig({ kind: lk.id })}
            >
              {t(zhLightKind[lk.id], lk.label)}
            </button>
          {/each}
        </div>

        <div class="st-section-head">
          <span>{t('角度 · 距离 · 强度', 'ANGLE · DISTANCE · POWER')}</span>
          <span>AZ {config.customLight.azimuth}° · EL {config.customLight.elevation}°</span>
        </div>

        <div class="slider-grid">
          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('方位角', 'AZIMUTH')}</span>
              <strong>{config.customLight.azimuth}°</strong>
            </div>
            <input
              type="range"
              min="-180"
              max="180"
              step="1"
              aria-label={t('主光方位角', 'Key light azimuth')}
              value={config.customLight.azimuth}
              oninput={(e) => patchRig({ azimuth: Number(e.currentTarget.value) })}
            />
          </label>

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('仰角', 'ELEVATION')}</span>
              <strong>{config.customLight.elevation}°</strong>
            </div>
            <input
              type="range"
              min="5"
              max="88"
              step="1"
              aria-label={t('主光仰角', 'Key light elevation')}
              value={config.customLight.elevation}
              oninput={(e) => patchRig({ elevation: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('距离', 'DISTANCE')}</span>
                <strong>{config.customLight.distance}M</strong>
              </div>
              <input
                type="range"
                min="6"
                max="65"
                step="1"
                aria-label={t('主光距离', 'Key light distance')}
                value={config.customLight.distance}
                oninput={(e) => patchRig({ distance: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('光源尺寸', 'SPREAD / SIZE')}</span>
                <strong>{config.customLight.size}</strong>
              </div>
              <input
                type="range"
                min="4"
                max="36"
                step="1"
                aria-label={t('主光尺寸', 'Key light size')}
                value={config.customLight.size}
                oninput={(e) => patchRig({ size: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('主光强度', 'KEY POWER')}</span>
                <strong>{Math.round(config.customLight.power * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0.2"
                max="2.5"
                step="0.05"
                aria-label={t('主光强度', 'Key light power')}
                value={config.customLight.power}
                oninput={(e) => patchRig({ power: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('曝光', 'EXPOSURE')}</span>
              <strong>{Math.round(config.lightIntensity * 100)}%</strong>
            </div>
            <input
              type="range"
              min="0.6"
              max="1.5"
              step="0.05"
              aria-label={t('整体曝光', 'Master light exposure')}
              value={config.lightIntensity}
              oninput={(e) => patch({ lightIntensity: Number(e.currentTarget.value) })}
            />
          </label>
        </div>

        <div class="st-section-head">
          <span>{t('颜色与色温', 'COLOR / TEMPERATURE')} ({liveKeyHex.toUpperCase()})</span>
          <div class="st-group">
            <button
              type="button"
              class="st-btn sm"
              class:active={config.customLight.colorMode === 'kelvin'}
              onclick={() => patchRig({ colorMode: 'kelvin' })}
            >
              {t('色温', 'KELVIN')}
            </button>
            <button
              type="button"
              class="st-btn sm"
              class:active={config.customLight.colorMode === 'custom'}
              onclick={() => patchRig({ colorMode: 'custom' })}
            >
              RGB
            </button>
          </div>
        </div>

        {#if config.customLight.colorMode === 'kelvin'}
          <label class="st-slider wide">
            <div class="st-slider-head">
              <span>{t('色温', 'COLOR TEMPERATURE')}</span>
              <strong>{config.customLight.kelvin}K</strong>
            </div>
            <div class="kelvin-bar"></div>
            <input
              type="range"
              min="2200"
              max="10000"
              step="100"
              aria-label={t('色温（开尔文）', 'Color temperature Kelvin')}
              value={config.customLight.kelvin}
              oninput={(e) => patchRig({ kelvin: Number(e.currentTarget.value), colorMode: 'kelvin' })}
            />
          </label>
          <div class="preset-chips">
            {#each [2700, 3400, 5600, 7500, 9200] as kTemp}
              <button
                type="button"
                class="st-btn sm"
                class:active={config.customLight.kelvin === kTemp}
                onclick={() => patchRig({ kelvin: kTemp, colorMode: 'kelvin' })}
              >
                {kTemp}K
              </button>
            {/each}
          </div>
        {:else}
          <div class="color-row">
            <input
              type="color"
              aria-label={t('自定义灯光颜色', 'Custom light color')}
              value={config.customLight.colorHex}
              oninput={(e) => patchRig({ colorHex: e.currentTarget.value, colorMode: 'custom' })}
            />
            {#each COLOR_SWATCHES as sw}
              <button
                type="button"
                class="swatch-btn"
                class:active={config.customLight.colorHex.toLowerCase() === sw}
                style={`background:${sw};`}
                aria-label={`${t('颜色', 'Color')} ${sw}`}
                onclick={() => patchRig({ colorHex: sw, colorMode: 'custom' })}
              ></button>
            {/each}
          </div>
        {/if}

        <div class="st-section-head">
          <span>{t('轮廓光与环境光', 'RIM STRIP & AMBIENT')}</span>
          <button
            type="button"
            class="st-btn sm"
            class:active={config.customLight.rimEnabled}
            onclick={() => patchRig({ rimEnabled: !config.customLight.rimEnabled })}
          >
            {t('轮廓光', 'RIM')} {config.customLight.rimEnabled ? t('开', 'ON') : t('关', 'OFF')}
          </button>
        </div>

        <div class="slider-grid">
          {#if isAdvanced && config.customLight.rimEnabled}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('轮廓光方位角', 'RIM AZIMUTH')}</span>
                <strong>{config.customLight.rimAzimuth}°</strong>
              </div>
              <input
                type="range"
                min="-180"
                max="180"
                step="1"
                value={config.customLight.rimAzimuth}
                oninput={(e) => patchRig({ rimAzimuth: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('轮廓光色温', 'RIM KELVIN')}</span>
                <strong>{config.customLight.rimKelvin}K</strong>
              </div>
              <input
                type="range"
                min="2200"
                max="10000"
                step="100"
                value={config.customLight.rimKelvin}
                oninput={(e) => patchRig({ rimKelvin: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('轮廓光强度', 'RIM POWER')}</span>
                <strong>{Math.round(config.customLight.rimPower * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0"
                max="2"
                step="0.05"
                value={config.customLight.rimPower}
                oninput={(e) => patchRig({ rimPower: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('环境光', 'AMBIENT')}</span>
              <strong>{Math.round(config.customLight.ambient * 100)}%</strong>
            </div>
            <input
              type="range"
              min="0.05"
              max="0.85"
              step="0.02"
              value={config.customLight.ambient}
              oninput={(e) => patchRig({ ambient: Number(e.currentTarget.value) })}
            />
          </label>
        </div>
      {:else if activeTab === 'camera'}
        <div class="st-section-head">
          <span>{t('镜头角度与焦距', 'CAMERA ANGLE & TELEPHOTO')}</span>
          <span>FOV {config.camera.fov.toFixed(1)}°</span>
        </div>

        <div class="preset-chips">
          <button type="button" class="st-btn sm" onclick={() => setCameraPreset('room')}>{t('展室', 'ROOM')}</button>
          <button type="button" class="st-btn sm" onclick={() => setCameraPreset('overview')}>{t('俯视', 'OVER')}</button>
          <button type="button" class="st-btn sm" onclick={() => setCameraPreset('close')}>{t('近景', 'CLOSE')}</button>
        </div>

        <div class="slider-grid">
          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('长焦视场角', 'TELEPHOTO FOV')}</span>
              <strong>{config.camera.fov.toFixed(1)}°</strong>
            </div>
            <input
              type="range"
              min="8"
              max="36"
              step="0.2"
              aria-label={t('长焦视场角', 'Camera telephoto FOV')}
              value={config.camera.fov}
              oninput={(e) => patchCamera({ fov: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('偏航角', 'YAW')}</span>
                <strong>{config.camera.yaw.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="-1.45"
                max="1.45"
                step="0.01"
                aria-label={t('相机偏航角', 'Camera yaw')}
                value={config.camera.yaw}
                oninput={(e) => patchCamera({ yaw: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('俯仰角', 'PITCH')}</span>
              <strong>{config.camera.pitch.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0.08"
              max="1.15"
              step="0.01"
              aria-label={t('相机俯仰角', 'Camera pitch')}
              value={config.camera.pitch}
              oninput={(e) => patchCamera({ pitch: Number(e.currentTarget.value) })}
            />
          </label>

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('距离', 'DISTANCE')}</span>
              <strong>{config.camera.distance.toFixed(1)}M</strong>
            </div>
            <input
              type="range"
              min="14"
              max="68"
              step="0.5"
              aria-label={t('相机距离', 'Camera distance')}
              value={config.camera.distance}
              oninput={(e) => patchCamera({ distance: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('目标高度', 'TARGET Y')}</span>
                <strong>{config.camera.targetY.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="1.2"
                max="5.5"
                step="0.05"
                aria-label={t('相机目标高度', 'Camera target height')}
                value={config.camera.targetY}
                oninput={(e) => patchCamera({ targetY: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('水平偏移', 'FRAME SHIFT')}</span>
                <strong>{config.camera.targetShiftX.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="-3.5"
                max="3.5"
                step="0.05"
                aria-label={t('相机水平偏移', 'Camera horizontal frame shift')}
                value={config.camera.targetShiftX}
                oninput={(e) => patchCamera({ targetShiftX: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}
        </div>

        <div class="st-section-head">
          <span>{t('阵列密度与波动', 'ARRAY DENSITY & WAVE')}</span>
          <span>{config.arrayFloor.slotPitchZ.toFixed(2)} × {config.arrayFloor.shelfPitchX.toFixed(2)}</span>
        </div>

        <div class="slider-grid">
          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('行距', 'ROW PITCH')}</span>
                <strong>{config.arrayFloor.slotPitchZ.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="0.45"
                max="1.15"
                step="0.02"
                aria-label={t('阵列行距（Z 轴）', 'Array row pitch Z')}
                value={config.arrayFloor.slotPitchZ}
                oninput={(e) => patchArrayFloor({ slotPitchZ: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('列距', 'AISLE PITCH')}</span>
                <strong>{config.arrayFloor.shelfPitchX.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="3.9"
                max="6.8"
                step="0.05"
                aria-label={t('阵列列距（X 轴）', 'Array aisle pitch X')}
                value={config.arrayFloor.shelfPitchX}
                oninput={(e) => patchArrayFloor({ shelfPitchX: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('波峰高度', 'SWELL HEIGHT')}</span>
              <strong>{config.arrayFloor.swellHeight.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0"
              max="2.5"
              step="0.05"
              aria-label={t('波峰高度', 'Wave swell height')}
              value={config.arrayFloor.swellHeight}
              oninput={(e) => patchArrayFloor({ swellHeight: Number(e.currentTarget.value) })}
            />
          </label>

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('选中升幅', 'SELECT LIFT')}</span>
              <strong>{config.arrayFloor.selectLift.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0.4"
              max="2.6"
              step="0.05"
              aria-label={t('选中档案盒的抬升高度', 'Selected case lift')}
              value={config.arrayFloor.selectLift}
              oninput={(e) => patchArrayFloor({ selectLift: Number(e.currentTarget.value) })}
            />
          </label>

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('波动相位差', 'WAVE STAGGER')}</span>
              <strong>{config.arrayFloor.waveStagger.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0"
              max="4"
              step="0.1"
              aria-label={t('波动相位差', 'Ocean wave stagger phase')}
              value={config.arrayFloor.waveStagger}
              oninput={(e) => patchArrayFloor({ waveStagger: Number(e.currentTarget.value) })}
            />
          </label>
        </div>

        <div class="st-section-head">
          <span>{t('发光地台', 'GLOWING FLOOR DECK')}</span>
          <span>{Math.round(config.arrayFloor.floorGlow * 100)}% · R {config.arrayFloor.floorRadius.toFixed(1)}</span>
        </div>

        <div class="slider-grid">
          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('地台辉光', 'FLOOR GLOW')}</span>
              <strong>{Math.round(config.arrayFloor.floorGlow * 100)}%</strong>
            </div>
            <input
              type="range"
              min="0"
              max="2.4"
              step="0.05"
              aria-label={t('地台辉光强度', 'Floor glow power')}
              value={config.arrayFloor.floorGlow}
              oninput={(e) => patchArrayFloor({ floorGlow: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('发光半径', 'GLOW RADIUS')}</span>
                <strong>{config.arrayFloor.floorRadius.toFixed(1)}M</strong>
              </div>
              <input
                type="range"
                min="6"
                max="36"
                step="0.5"
                aria-label={t('地台发光半径', 'Floor glow radius')}
                value={config.arrayFloor.floorRadius}
                oninput={(e) => patchArrayFloor({ floorRadius: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}
        </div>

        <div class="color-row">
          <span style="font-size:9px; letter-spacing:0.1em; color:var(--muted);">{t('地台颜色', 'FLOOR COLOR')}</span>
          <input
            type="color"
            aria-label={t('地台发光颜色', 'Glowing floor color')}
            value={config.arrayFloor.floorColorHex}
            oninput={(e) => patchArrayFloor({ floorColorHex: e.currentTarget.value })}
          />
          <strong style="font-size:9.5px; letter-spacing:0.1em;">{config.arrayFloor.floorColorHex.toUpperCase()}</strong>
        </div>
      {:else}
        <div class="st-section-head">
          <span>{t('光学景深 (DOF)', 'OPTICAL DEPTH OF FIELD (DOF)')}</span>
          <button
            type="button"
            class="st-btn sm"
            class:active={config.optics.enableDof}
            onclick={() => patchOptics({ enableDof: !config.optics.enableDof })}
          >
            {t('景深', 'DOF')} {config.optics.enableDof ? t('开', 'ON') : t('关', 'OFF')}
          </button>
        </div>

        <div class="slider-grid">
          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('光圈', 'APERTURE')}</span>
              <strong>{config.optics.dofAperture.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0"
              max="2.2"
              step="0.05"
              aria-label={t('景深光圈', 'DOF aperture')}
              value={config.optics.dofAperture}
              oninput={(e) => patchOptics({ dofAperture: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('清晰范围', 'FOCAL BAND')}</span>
                <strong>{config.optics.dofFocalRange.toFixed(1)}M</strong>
              </div>
              <input
                type="range"
                min="0.8"
                max="14"
                step="0.2"
                aria-label={t('景深范围', 'DOF focal range')}
                value={config.optics.dofFocalRange}
                oninput={(e) => patchOptics({ dofFocalRange: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('焦点偏移', 'FOCUS OFFSET')}</span>
                <strong>{config.optics.dofFocusOffset.toFixed(1)}M</strong>
              </div>
              <input
                type="range"
                min="-12"
                max="12"
                step="0.5"
                aria-label={t('焦点偏移', 'DOF focus offset')}
                value={config.optics.dofFocusOffset}
                oninput={(e) => patchOptics({ dofFocusOffset: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('暗角', 'VIGNETTE')}</span>
                <strong>{Math.round(config.optics.vignette * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0"
                max="0.7"
                step="0.02"
                aria-label={t('镜头暗角', 'Lens vignette')}
                value={config.optics.vignette}
                oninput={(e) => patchOptics({ vignette: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}
        </div>

        <div class="st-section-head">
          <span>{t('HDR 光晕与雾效', 'HDR BLOOM & ATMOSPHERE FOG')}</span>
          <button
            type="button"
            class="st-btn sm"
            class:active={config.optics.enableBloom}
            onclick={() => patchOptics({ enableBloom: !config.optics.enableBloom })}
          >
            {t('光晕', 'BLOOM')} {config.optics.enableBloom ? t('开', 'ON') : t('关', 'OFF')}
          </button>
        </div>

        <div class="slider-grid">
          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('光晕强度', 'BLOOM STRENGTH')}</span>
              <strong>{config.optics.bloomStrength.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0"
              max="1.2"
              step="0.02"
              aria-label={t('光晕强度', 'Bloom strength')}
              value={config.optics.bloomStrength}
              oninput={(e) => patchOptics({ bloomStrength: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('光晕阈值', 'BLOOM THRESHOLD')}</span>
                <strong>{config.optics.bloomThreshold.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="0.3"
                max="1.8"
                step="0.02"
                aria-label={t('光晕阈值', 'Bloom threshold')}
                value={config.optics.bloomThreshold}
                oninput={(e) => patchOptics({ bloomThreshold: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('光晕半径', 'BLOOM RADIUS')}</span>
                <strong>{config.optics.bloomRadius.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="0"
                max="1.2"
                step="0.02"
                aria-label={t('光晕半径', 'Bloom radius')}
                value={config.optics.bloomRadius}
                oninput={(e) => patchOptics({ bloomRadius: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('雾浓度', 'FOG DENSITY')}</span>
              <strong>{config.optics.fogDensity.toFixed(3)}</strong>
            </div>
            <input
              type="range"
              min="0.005"
              max="0.075"
              step="0.001"
              aria-label={t('雾浓度', 'Atmosphere fog density')}
              value={config.optics.fogDensity}
              oninput={(e) => patchOptics({ fogDensity: Number(e.currentTarget.value) })}
            />
          </label>
        </div>

        <div class="color-row">
          <span style="font-size:9px; letter-spacing:0.1em; color:var(--muted);">{t('雾与背景色', 'FOG / BACKDROP')}</span>
          <input
            type="color"
            aria-label={t('雾颜色', 'Atmosphere fog color')}
            value={config.optics.fogColorHex}
            oninput={(e) => patchOptics({ fogColorHex: e.currentTarget.value })}
          />
          <strong style="font-size:9.5px; letter-spacing:0.1em;">{config.optics.fogColorHex.toUpperCase()}</strong>
        </div>

        <div class="st-section-head">
          <span>{t('阴影 · 接触遮蔽 · 次表面散射', 'SHADOWS · CONTACT AO · CREAM SSS')}</span>
          <span>SSS {Math.round(config.material.sssStrength * 100)}%</span>
        </div>

        <div class="slider-grid">
          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('阴影柔和度', 'SHADOW SOFTNESS')}</span>
                <strong>{config.material.shadowSoftness.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="0"
                max="1.5"
                step="0.05"
                aria-label={t('阴影柔和度', 'Shadow softness')}
                value={config.material.shadowSoftness}
                oninput={(e) => patchMaterial({ shadowSoftness: Number(e.currentTarget.value) })}
              />
            </label>

            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('接触遮蔽', 'CONTACT AO')}</span>
                <strong>{config.material.contactAo.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min="0"
                max="1.4"
                step="0.04"
                aria-label={t('档案盒间接触遮蔽', 'Inter-case contact AO')}
                value={config.material.contactAo}
                oninput={(e) => patchMaterial({ contactAo: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('散射强度', 'SSS STRENGTH')}</span>
              <strong>{config.material.sssStrength.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0"
              max="1.8"
              step="0.04"
              aria-label={t('次表面散射强度', 'Subsurface scatter strength')}
              value={config.material.sssStrength}
              oninput={(e) => patchMaterial({ sssStrength: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider">
              <div class="st-slider-head">
                <span>{t('树脂染色强度', 'POLYMER TINT MIX')}</span>
                <strong>{Math.round(config.material.polymerTintMix * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.02"
                aria-label={t('树脂染色强度', 'Polymer tint mix')}
                value={config.material.polymerTintMix}
                oninput={(e) => patchMaterial({ polymerTintMix: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('粗糙度', 'ROUGHNESS')}</span>
              <strong>{config.material.polymerRoughness.toFixed(2)}</strong>
            </div>
            <input
              type="range"
              min="0.08"
              max="0.92"
              step="0.02"
              aria-label={t('树脂表面粗糙度', 'Polymer surface roughness')}
              value={config.material.polymerRoughness}
              oninput={(e) => patchMaterial({ polymerRoughness: Number(e.currentTarget.value) })}
            />
          </label>

          <label class="st-slider">
            <div class="st-slider-head">
              <span>{t('磨砂雾度', 'FROST VEIL')}</span>
              <strong>{Math.round(config.material.coverFrostAmount * 100)}%</strong>
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.02"
              aria-label={t('磨砂雾度', 'Frost veil amount')}
              value={config.material.coverFrostAmount}
              oninput={(e) => patchMaterial({ coverFrostAmount: Number(e.currentTarget.value) })}
            />
          </label>

          {#if isAdvanced}
            <label class="st-slider wide">
              <div class="st-slider-head">
                <span>{t('封面透光率', 'COVER TRANSMISSION')}</span>
                <strong>{Math.round(config.material.coverTransmit * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.02"
                aria-label={t('封面透光率', 'Cover transmission')}
                value={config.material.coverTransmit}
                oninput={(e) => patchMaterial({ coverTransmit: Number(e.currentTarget.value) })}
              />
            </label>
          {/if}
        </div>

        {#if isAdvanced}
          <div class="color-row">
            <span style="font-size:9px; letter-spacing:0.1em; color:var(--muted);">SSS</span>
            <input
              type="color"
              aria-label={t('次表面散射颜色', 'Subsurface scatter color')}
              value={config.material.sssColorHex}
              oninput={(e) => patchMaterial({ sssColorHex: e.currentTarget.value })}
            />
            <span style="font-size:9px; letter-spacing:0.1em; color:var(--muted); margin-left:6px;">{t('树脂', 'POLYMER')}</span>
            <input
              type="color"
              aria-label={t('树脂染色', 'Polymer tint color')}
              value={config.material.polymerTintHex}
              oninput={(e) => patchMaterial({ polymerTintHex: e.currentTarget.value })}
            />
          </div>
        {/if}

        <div class="st-section-head">
          <span>{t('环境与界面标记', 'SURFACE ENVIRONMENT & HUD')}</span>
          <span>{t(zhSurface[config.roomSurface], ROOM_SURFACES[config.roomSurface].shortLabel)}</span>
        </div>

        <div class="preset-chips">
          {#each ROOM_SURFACE_LIST as surf (surf.id)}
            <button
              type="button"
              class="st-btn sm"
              class:active={config.roomSurface === surf.id}
              onclick={() => selectSurface(surf.id)}
            >
              {t(zhSurface[surf.id], surf.shortLabel)}
            </button>
          {/each}
        </div>

        <div class="toggle-row">
          <div>
            <strong>{t('悬停提示', 'HOVER CALLOUT')}</strong>
            <small>{t('鼠标悬停时显示标签、强调轮廓或隐藏提示', 'Outline rim vs floating Swiss callout label vs silent')}</small>
          </div>
          <div class="st-group">
            {#each ['label', 'outline', 'none'] as mode}
              <button
                type="button"
                class="st-btn sm"
                class:active={config.hoverMode === mode}
                onclick={() => selectHover(mode as HoverMode)}
              >
                {t(zhHover[mode as HoverMode], mode.toUpperCase())}
              </button>
            {/each}
          </div>
        </div>

        {#if isAdvanced}
          <div class="toggle-row">
            <div>
              <strong>{t('盒顶编号', 'TOP CASE TITLES')}</strong>
              <small>{t('在架上档案盒的顶部显示馆藏编号', 'Show etched Swiss catalog numbers above shelf cases')}</small>
            </div>
            <button
              type="button"
              class="st-btn sm"
              class:active={config.topTitles}
              onclick={() => patch({ topTitles: !config.topTitles }, true)}
            >
              {config.topTitles ? t('开', 'ON') : t('关', 'OFF')}
            </button>
          </div>
        {/if}

        <div class="st-section-head">
          <span>{t('GPU 渲染 · MSAA · GTAO · 监测', 'GPU PIPELINE · MSAA · GTAO · TELEMETRY')}</span>
          <span>{t(zhQuality[config.renderQuality].shortLabel, RENDER_QUALITY_PRESETS[config.renderQuality].shortLabel)}</span>
        </div>

        <div class="preset-chips" role="group" aria-label={t('电影画质级别', 'Cinema quality tier')}>
          {#each RENDER_QUALITY_LIST as tier (tier.id)}
            <button
              type="button"
              class="st-btn sm"
              class:active={config.renderQuality === tier.id}
              title={t(zhQuality[tier.id].note, tier.note)}
              onclick={() => selectRenderQuality(tier.id)}
            >
              {t(zhQuality[tier.id].label, tier.label)}
            </button>
          {/each}
        </div>

        {#if isAdvanced}
          <div class="toggle-row">
            <div>
              <strong>{t('档案室性能监测', 'ARCHIVE GPU / FPS HUD')}</strong>
              <small>{t('在档案室显示当前显卡、MSAA、GTAO 和实时帧率', 'Show active GPU adapter, MSAA/GTAO status & live FPS in 01 ARCHIVE')}</small>
            </div>
            <button
              type="button"
              class="st-btn sm"
              class:active={config.showPerfHud}
              onclick={() => patch({ showPerfHud: !config.showPerfHud }, true)}
            >
              {config.showPerfHud ? t('开', 'ON') : t('关', 'OFF')}
            </button>
          </div>
        {/if}
      {/if}
    </section>

    <section class="style-preview" aria-label={t('三维档案盒实时预览', 'Live 3D case studio preview')}>
      <div class="preview-canvas-host" bind:this={hostEl}>
        {#if webglError}
          <div style="display:grid; place-items:center; height:100%; padding:24px; text-align:center;">
            <p>{t('三维预览暂不可用', '3D PREVIEW UNAVAILABLE')} · {webglError}</p>
          </div>
        {/if}
        {#if telemetry}
          <div class="perf-hud-pill" class:is-igpu-warn={telemetry.isIntegratedWarning} title={telemetry.gpuFullRenderer}>
            <span class="perf-dot"></span>
            <b>{telemetry.gpuRenderer}</b>
            <span>{t(zhQuality[telemetry.quality].shortLabel, RENDER_QUALITY_PRESETS[telemetry.quality].shortLabel)}</span>
            <span>{telemetry.backingWidth}×{telemetry.backingHeight}</span>
            <span>{telemetry.msaaSamples > 0 ? `${telemetry.msaaSamples}×MSAA` : t('无 MSAA', 'NO MSAA')}</span>
            <span>{telemetry.gtaoEnabled ? 'GTAO' : t('无 AO', 'NO AO')}</span>
            <span>{telemetry.dofTaps}T DOF</span>
            <span>{telemetry.idle ? t('待机', 'IDLE') : `${telemetry.fps} FPS · ${telemetry.frameMs.toFixed(1)}ms`}</span>
            <span>{(telemetry.triangles / 1000).toFixed(0)}K△ · {telemetry.drawCalls}DC</span>
          </div>
        {/if}
        <div class="st-tabs preview-view-toggle" role="group" aria-label={t('预览取景', 'Studio preview framing')}>
          <button
            type="button"
            class:active={previewView === 'room'}
            onclick={() => (previewView = 'room')}
          >
            {t('展室阵列', 'ROOM ARRAY')}
          </button>
          <button
            type="button"
            class:active={previewView === 'single'}
            onclick={() => (previewView = 'single')}
          >
            {t('单盒', 'SINGLE CASE')}
          </button>
        </div>
        {#if previewView === 'single' && isHighDetailSkin(config.caseSkin)}
          <div class="single-explode-dock">
            <button
              type="button"
              class="st-btn sm"
              class:active={singleExplode > 0.02}
              onclick={() => {
                if (singleIsolatedPart !== null) selectSingleIsolatedPart(null)
                else setSingleExplode(singleExplode > 0.02 ? 0 : 1)
              }}
              title={locale === 'zh' ? '切换 9 层结构拆解预览' : 'Toggle 9-layer sectional exploded preview'}
            >
              {singleIsolatedPart !== null ? t('全部部件', 'ALL PARTS') : singleExplode > 0.02 ? t('合拢', 'ASSEMBLE') : t('拆解', 'EXPLODE')}
            </button>
            <input
              type="range"
              class="explode-range"
              min="0"
              max="1"
              step="0.01"
              value={singleExplode}
              aria-label={locale === 'zh' ? '拆解展开度' : 'Explode separation'}
              oninput={(e) => setSingleExplode(Number((e.currentTarget as HTMLInputElement).value))}
            />
          </div>
          {#if singleExplode > 0.12 || singleIsolatedPart !== null}
            {#if singlePartSpec}
              <PartSpecCard
                spec={singlePartSpec} isEn={locale === 'en'} studio
                variant={t(zhSkins[config.caseSkin].shortLabel, singlePartSpec.variantBadge)}
                onStep={stepSingleIsolatedPart} onAll={() => selectSingleIsolatedPart(null)}
                onHeight={(height) => stage?.setSpecHeight(height)}
              />
            {/if}
            {#if singlePartCallout?.visible && SECTIONAL_PARTS[singlePartCallout.partIndex]}
              {@const hp = SECTIONAL_PARTS[singlePartCallout.partIndex]}
              <div
                class="part-callout"
                style={`transform: translate3d(${singlePartCallout.x}px, ${singlePartCallout.y}px, 0) translate(-50%, -125%);`}
              >
                <span class="pc-dot"></span>
                <span class="pc-code">{hp.code}</span>
                <span>{locale === 'zh' ? hp.zh : hp.en}</span>
                <span class="pc-hint">
                  {singleIsolatedPart === hp.index
                    ? (locale === 'zh' ? '点空白/双击返回' : 'BG / 2×CLICK: ALL')
                    : (locale === 'zh' ? '点击独立检视' : 'CLICK SOLO')}
                </span>
              </div>
            {/if}
            <div class="layer-rail style-layer-rail" role="toolbar" aria-label={locale === 'zh' ? '9 层组件独立检视' : '9-layer component isolation'}>
              <button
                type="button"
                class="layer-chip"
                class:active={singleIsolatedPart === null}
                onclick={() => selectSingleIsolatedPart(null)}
              >
                {locale === 'zh' ? '全部' : 'ALL'}
              </button>
              {#each SECTIONAL_PARTS as part (part.index)}
                <button
                  type="button"
                  class="layer-chip"
                  class:active={singleIsolatedPart === part.index}
                  class:is-hovered={singlePartCallout?.visible && singlePartCallout.partIndex === part.index}
                  title={`${part.code} ${t(part.zh, part.en)}`}
                  aria-label={`${part.code} ${t(part.zh, part.en)}`}
                  onpointerenter={() => stage?.setHoveredDetailPart(part.index)}
                  onpointerleave={() => stage?.setHoveredDetailPart(null)}
                  onclick={() => selectSingleIsolatedPart(part.index)}
                >
                  <i>{part.code}</i>{locale === 'zh' ? part.zh : part.en}
                </button>
              {/each}
            </div>
          {/if}
        {/if}
        <div class="preview-fade-bottom"></div>
      </div>
      <footer class="preview-caption">
        <span>
          {t('预设', 'PRESET')} {activePresetLabel} · {t('模型', 'MODEL')} {t(zhSkins[config.caseSkin].shortLabel, CASE_SKINS[config.caseSkin].shortLabel)} · {t('灯光', 'LIGHT')} {t(zhLightKind[config.customLight.kind], config.customLight.kind.toUpperCase())} · {config.customLight.colorMode === 'custom' ? config.customLight.colorHex.toUpperCase() : `${config.customLight.kelvin}K`} · DOF {config.optics.enableDof ? config.optics.dofAperture.toFixed(1) : t('关', 'OFF')} · SSS {Math.round(config.material.sssStrength * 100)}%
        </span>
        <span>{previewView === 'room' ? t('中键旋转 · 右键缩放 · 滚轮换行', 'MMB: ORBIT · RMB: ZOOM · WHEEL: ROW') : isHighDetailSkin(config.caseSkin) && singleExplode > 0.12 ? t('点击部件单独检视 · 点空白处还原 · 拖动旋转 · 滚轮缩放', 'CLICK PART: SOLO · BG: ALL · DRAG: ORBIT · WHEEL: ZOOM') : t('拖动或中键旋转 · 右键或滚轮缩放', 'DRAG / MMB: ORBIT · RMB / WHEEL: ZOOM')}</span>
      </footer>
    </section>
  </div>
</div>
