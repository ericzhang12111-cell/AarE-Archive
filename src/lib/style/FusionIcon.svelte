<script lang="ts">
  const paths = {
    previous: 'M5 5v14M19 5 8 12l11 7Z',
    next: 'M19 5v14M5 5l11 7-11 7Z',
    play: 'M6 4v16l13-8Z',
    pause: 'M6 5h3v14H6zM15 5h3v14h-3z',
    repeat: 'M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4',
    shuffle: 'M3 6h2c6 0 8 12 14 12h2m-3-3 3 3-3 3M3 18h2q2 0 4-3m6-6q2-3 4-3h2m-3-3 3 3-3 3',
    volume: 'M3 9h4l5-4v14l-5-4H3ZM16 9q3 3 0 6m3-9q5.5 6 0 12',
    muted: 'M3 9h4l5-4v14l-5-4H3ZM16 10l5 5m0-5-5 5',
    pick: 'm12 2 3 6.6 7 .9-5.2 5 .9 7-5.7-3.4-6 3.4 1.2-7L2 9.5l7-.9Z',
    slideshow: 'M3 4h18v14H3zM9 21h6M10 8l5 3-5 3Z',
    stop: 'M5 5h14v14H5z',
    unbox: 'm12 2 10 5-10 5L2 7Zm-10 9 10 5 10-5M2 15l10 5 10-5',
    loupe: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6M7 10h6m-3-3v6',
    strip: 'M3 5h18v14H3zM8 5v14m8-14v14M3 10h5m8 0h5M3 14h5m8 0h5',
    info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 7v.5m-1 4h1V17m-1.5 0h3',
    expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
    shrink: 'M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6',
    theme: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 3a9 9 0 0 1 0 18Z'
  }
  let { name, label, solid = false }: { name: keyof typeof paths; label: string; solid?: boolean } = $props()
</script>

<svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill={solid ? 'currentColor' : 'none'}
  stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
  <path d={paths[name]} fill-rule="evenodd" />
</svg>
<span>{label}</span>

<style>
  span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
