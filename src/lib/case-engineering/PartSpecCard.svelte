<script lang="ts">
  import type { SectionalPartSpec } from './detailPolicy.ts'
  import LockPattern from './LockPattern.svelte'

  let {
    spec, isEn, variant, studio = false, onStep, onAll, onAction, onHeight
  }: {
    spec: SectionalPartSpec
    isEn: boolean
    variant: string
    studio?: boolean
    onStep: (direction: -1 | 1) => void
    onAll: () => void
    onAction?: (event: MouseEvent) => void
    onHeight?: (height: number) => void
  } = $props()
</script>

<aside class="part-spec-card" class:style-spec-card={studio}
  aria-label={isEn ? 'Component specifications' : '部件规格'}
  bind:offsetHeight={null, (height) => { if (height) onHeight?.(height) }}>
  <div class="psc-head">
    <span class="psc-id"><i class="psc-pip"></i>{spec.code}</span>
    <strong class="psc-title" aria-live="polite">{isEn ? spec.en : spec.zh}</strong>
    {#if spec.index === 8}
      <LockPattern label={isEn ? 'Fastener positions at all four corners' : '四角锁紧件安装位置'} />
    {/if}
    <span class="psc-code">{spec.specCode}</span>
    <span class="psc-badge">{variant}</span>
    <div class="psc-nav">
      <button type="button" class="psc-btn" onclick={(event) => { onStep(-1); onAction?.(event) }}>
        ← {isEn ? 'PREV PART' : '上一层'}
      </button>
      <button type="button" class="psc-btn" onclick={(event) => { onAll(); onAction?.(event) }}>
        {isEn ? 'ALL' : '全部'}
      </button>
      <button type="button" class="psc-btn" onclick={(event) => { onStep(1); onAction?.(event) }}>
        {isEn ? 'NEXT PART' : '下一层'} →
      </button>
    </div>
  </div>
  <dl class="psc-grid">
    <div><dt>{isEn ? 'MATERIAL' : '材质'}</dt><dd>{isEn ? spec.materialEn : spec.materialZh}</dd></div>
    <div><dt>{isEn ? 'SPEC' : '规格'}</dt><dd>{spec.thicknessMm}</dd></div>
    <div><dt>{isEn ? 'FINISH' : '表面工艺'}</dt><dd>{isEn ? spec.finishEn : spec.finishZh}</dd></div>
  </dl>
  <p class="psc-role">{isEn ? spec.roleEn : spec.roleZh}</p>
</aside>

<style>
  .part-spec-card {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    z-index: 12;
    box-sizing: border-box;
    width: min(760px, calc(100% - 36px));
    padding: 9px 12px;
    background: color-mix(in srgb, var(--panel) 96%, transparent);
    border: 1px solid var(--fg);
    box-shadow: 0 14px 32px rgba(0, 0, 0, 0.22);
    color: var(--fg);
    display: grid;
    gap: 7px;
    container-type: inline-size;
  }

  .style-spec-card { z-index: 6; }

  .psc-head, .psc-nav, .psc-id {
    display: flex;
    align-items: center;
    gap: 8px;
    white-space: nowrap;
    font-size: 11px;
    font-weight: 600;
  }

  .psc-id { font-size: 12px; font-variant-numeric: tabular-nums; }
  .psc-pip { width: 6px; height: 6px; background: var(--accent); }
  .psc-title { font-size: 14px; font-weight: 650; }
  .psc-code { color: var(--fg-soft); }
  .psc-badge {
    font-size: 10px;
    padding: 2px 6px;
    background: color-mix(in srgb, var(--fg) 7%, transparent);
  }

  .psc-grid {
    display: grid;
    grid-template-columns: 1.1fr minmax(92px, 0.62fr) 1.55fr;
    column-gap: 14px;
    margin: 0;
  }

  .psc-grid dt {
    color: var(--fg-soft);
    font-size: 10px;
    font-weight: 650;
    letter-spacing: 0.07em;
    margin-bottom: 2px;
  }

  .psc-grid dd, .psc-role {
    margin: 0;
    font: 12px/1.35 var(--ui-sans, 'Segoe UI', sans-serif);
    letter-spacing: normal;
  }

  .psc-role {
    padding-top: 6px;
    border-top: 1px solid var(--hair);
    color: var(--fg-soft);
  }

  .psc-nav { margin-left: auto; gap: 4px; }
  .psc-btn {
    height: 26px;
    padding: 0 8px;
    border: 1px solid var(--hair);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    cursor: pointer;
  }
  .psc-btn:hover, .psc-btn:focus-visible {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, var(--bg));
  }

  @container (max-width: 640px) {
    .psc-code { display: none; }
  }
  @container (max-width: 530px) {
    .psc-badge { display: none; }
    .psc-head, .psc-id { gap: 5px; }
    .psc-btn { padding: 0 4px; }
    .psc-grid { column-gap: 8px; }
  }
</style>
