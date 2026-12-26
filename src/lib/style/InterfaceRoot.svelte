<script lang="ts">
  import type { Component } from 'svelte'
  import { interfaceStyle, sessionOnly } from './interfacePreference.ts'
  import InterfaceChooser from './InterfaceChooser.svelte'
  import '../../shared/fusion.css'

  let { content: Content, prompt = true }: { content: Component; prompt?: boolean } = $props()

  // Measure only on activation. The existing buttons own selection and keyboard focus.
  function slideSelection(root: HTMLElement) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0
    function capture(event: MouseEvent) {
      if (root.dataset.interface !== 'fusion' || reduced.matches || !(event.target instanceof Element)) return
      const button = event.target.closest('button')
      const group = button?.parentElement
      if (!button || !group?.matches(
        '.mast-nav, .harness-nav, .archive-bar .seg, .composer .seg, .rhine-viewer .segmented, ' +
        '.signal-shell .seg, .dossier-tabs, .eq-presets, .st-tabs, .tier-seg, .light-kind-seg'
      )) return
      const previous = group.querySelector(':scope > button.active')
      if (!previous || previous === button) return

      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (reduced.matches || root.dataset.interface !== 'fusion' || !button.matches('.active') ||
            !button.isConnected || !previous.isConnected) return
        const from = previous.getBoundingClientRect()
        const to = button.getBoundingClientRect()
        if (!from.width || !to.width || Math.abs(from.top - to.top) > 2) return
        const dx = from.left - to.left + (from.width - to.width) / 2
        button.animate([
          { transform: `translateX(${dx}px) scaleX(${from.width / to.width})` },
          { transform: 'none' }
        ], { duration: 210, easing: 'cubic-bezier(.22,.76,.22,1)', pseudoElement: '::before' })
      })
    }
    root.addEventListener('click', capture, true)
    return {
      destroy() {
        cancelAnimationFrame(frame)
        root.removeEventListener('click', capture, true)
      }
    }
  }
</script>

{#if prompt && !$interfaceStyle}
  <InterfaceChooser />
{:else}
  <div data-interface={$interfaceStyle ?? 'classic'} style="display: contents" use:slideSelection>
    <Content />
    {#if $sessionOnly}
      <div class="temporary" role="status">界面偏好仅本次有效 · Interface preference not saved</div>
    {/if}
  </div>
{/if}

<style>
  .temporary {
    position: fixed;
    z-index: 10000;
    inset: auto 16px 16px auto;
    background: #292925;
    color: #fff;
    padding: 8px 14px;
    font: 12px var(--rh-font);
    pointer-events: none;
    animation: dismiss 5s forwards;
  }
  @keyframes dismiss { 90% { opacity: 1; } 100% { opacity: 0; visibility: hidden; } }
</style>
