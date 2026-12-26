<script lang="ts">
  import { AARE_BRAND_IDENTITY } from './brandIcon.ts'

  interface Props {
    theme?: 'light' | 'dark'
    playing?: boolean
    compact?: boolean
  }

  let { theme = 'light', playing = false, compact = false }: Props = $props()
</script>

<div
  class="aare-brand"
  class:is-dark={theme === 'dark'}
  class:is-playing={playing}
  class:is-compact={compact}
  aria-label={AARE_BRAND_IDENTITY.ariaLabel}
>
  <span class="brand-bar" aria-hidden="true">
    <span class="bar-head"></span>
  </span>

  <!-- Geometric 44px Swiss wordmark: both A crossbars, R waist, E middle bar & long bar share exact y=20..23 -->
  <svg
    class="brand-word-svg"
    viewBox="0 0 109 44"
    width="109"
    height="44"
    aria-hidden="true"
  >
    <!-- First A (legs only; y=20..23 bar forms crossbar) -->
    <path
      d="M 10.8 8 L 16.2 8 L 26.8 35 L 21.4 35 L 13.5 14.88 L 5.6 35 L 0.2 35 Z"
      fill="currentColor"
    />
    <!-- Second A -->
    <path
      d="M 39.8 8 L 45.2 8 L 55.8 35 L 50.4 35 L 42.5 14.88 L 34.6 35 L 29.2 35 Z"
      fill="currentColor"
    />
    <!-- R stem + bowl (bottom of bowl sits flush on y=20..23) + leg -->
    <path
      fill-rule="evenodd"
      d="M 59 8 L 74.2 8 A 7.5 7.5 0 0 1 74.2 23 L 64.4 23 L 64.4 35 L 59 35 Z M 64.4 13 L 64.4 20 L 73.6 20 A 3.5 3.5 0 0 0 73.6 13 Z"
      fill="currentColor"
    />
    <path d="M 71.2 22.5 L 77.0 22.5 L 82.8 35 L 76.8 35 Z" fill="currentColor" />
    <!-- E with middle arm locked identically to y=20..23 -->
    <path
      d="M 87 8 L 108.5 8 L 108.5 13 L 92.4 13 L 92.4 20 L 106.5 20 L 106.5 23 L 92.4 23 L 92.4 30 L 108.5 30 L 108.5 35 L 87 35 Z"
      fill="currentColor"
    />
  </svg>

  {#if !compact}
    <div class="brand-meta">
      <div class="wordmark">{AARE_BRAND_IDENTITY.title}</div>
      <div class="terminal-sub">
        {AARE_BRAND_IDENTITY.subLead}<b>{AARE_BRAND_IDENTITY.subStrong}</b>
      </div>
    </div>
  {/if}
</div>

<style>
  .aare-brand {
    --b-fg: #252821;
    --b-fg-soft: #4d4f49;
    --b-accent: #ff7a01;

    position: relative;
    display: inline-flex;
    align-items: center;
    height: 44px;
    padding-left: 10px;
    padding-right: 6px;
    flex-shrink: 0;
    user-select: none;
  }

  .aare-brand.is-dark {
    --b-fg: #f2f0ea;
    --b-fg-soft: #bbb9b4;
  }

  .brand-bar {
    position: absolute;
    left: 0;
    right: 0;
    top: 20px;
    height: 3px;
    background: var(--b-fg);
    z-index: 2;
    pointer-events: none;
  }

  .bar-head {
    position: absolute;
    left: 0;
    top: 0;
    width: 126px;
    height: 3px;
    background: var(--b-accent);
    opacity: 1;
    transition: opacity 220ms ease;
  }

  .aare-brand.is-playing .bar-head {
    animation: aareSignalPulse 1.6s ease-in-out infinite;
  }

  @keyframes aareSignalPulse {
    0%,
    100% {
      opacity: 0.72;
    }
    50% {
      opacity: 1;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .aare-brand.is-playing .bar-head {
      animation: none;
      opacity: 1;
    }
  }

  .brand-word-svg {
    display: block;
    width: 109px;
    height: 44px;
    color: var(--b-fg);
    position: relative;
    z-index: 1;
    flex-shrink: 0;
  }

  .brand-meta {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    height: 44px;
    margin-left: 14px;
    position: relative;
    z-index: 1;
    font-family: var(--rh-font, 'Geist Mono', ui-monospace, Consolas, monospace);
  }

  .wordmark {
    height: 19px;
    display: flex;
    align-items: flex-end;
    padding-bottom: 3px;
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.14em;
    line-height: 1;
    color: var(--b-fg);
    white-space: nowrap;
  }

  .terminal-sub {
    height: 19px;
    display: flex;
    align-items: flex-start;
    padding-top: 3px;
    font-size: 9.5px;
    font-weight: 700;
    letter-spacing: 0.11em;
    line-height: 1;
    color: var(--b-fg-soft);
    white-space: nowrap;
  }

  .terminal-sub b {
    color: var(--b-fg);
    font-weight: 700;
    margin-left: 4px;
  }
</style>
