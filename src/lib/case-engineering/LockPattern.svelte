<script lang="ts">
  let { label }: { label: string } = $props()
</script>

<span class="pattern" role="img" aria-label={label} title={label}>
  <svg width="19" height="16" viewBox="0 0 19 16" aria-hidden="true">
    <rect x="0.5" y="0.5" width="18" height="15" rx="2" stroke="currentColor" fill="none" opacity=".55" />
    <path d="M13.5 1v14" stroke="currentColor" opacity=".35" />
    {#each [3, 16] as x}
      {#each [3, 13] as y}
        <circle cx={x} cy={y} r="1.25" fill="var(--accent)" />
      {/each}
    {/each}
  </svg>
  ×4
</span>

<style>
  .pattern {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10px;
    letter-spacing: 0;
    white-space: nowrap;
  }
</style>
