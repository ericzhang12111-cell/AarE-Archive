<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { CaseStyle } from './types.ts'

  interface Props {
    caseStyle?: CaseStyle
    archiveNo?: string
    online?: boolean
    children: Snippet
  }

  let { caseStyle = 'plain', archiveNo = 'ARC-000', online = true, children }: Props = $props()
</script>

{#if caseStyle === 'plain'}
  <div class="specimen-plain" class:is-offline={!online}>
    {@render children()}
  </div>
{:else if caseStyle === 'rhine'}
  <div class="specimen-case specimen-rhine" class:is-offline={!online}>
    <div class="rhine-bezel">
      <div class="rhine-window">
        <span class="corner tl" aria-hidden="true"></span>
        <span class="corner tr" aria-hidden="true"></span>
        <span class="corner bl" aria-hidden="true"></span>
        <span class="corner br" aria-hidden="true"></span>
        {@render children()}
      </div>
      <aside class="rhine-spine" aria-hidden="true">
        <div class="spine-badge">AARE</div>
        <div class="spine-code">{archiveNo}</div>
        <div class="spine-ticks">
          <span></span><span></span><span></span><span></span><span></span><span></span>
        </div>
        <div class="spine-foot">ARCHIVE EDITION</div>
      </aside>
    </div>
  </div>
{:else}
  <div class="specimen-case specimen-lab" class:is-offline={!online}>
    <div class="lab-shell">
      <div class="lab-top-rail" aria-hidden="true">
        <span>AARE LAB // SPECIMEN</span>
        <span>{archiveNo}</span>
      </div>
      <div class="lab-aperture">
        <span class="lab-bracket tl" aria-hidden="true"></span>
        <span class="lab-bracket tr" aria-hidden="true"></span>
        <span class="lab-bracket bl" aria-hidden="true"></span>
        <span class="lab-bracket br" aria-hidden="true"></span>
        {@render children()}
      </div>
    </div>
  </div>
{/if}
