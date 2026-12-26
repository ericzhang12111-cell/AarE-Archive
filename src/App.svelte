<script lang="ts">
  import { onMount } from 'svelte'
  import { invoke, isTauri } from '@tauri-apps/api/core'
  import Host from './lib/Host.svelte'

  onMount(() => {
    if (!isTauri()) return
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void invoke('app_window_ready').catch(() => {})
      })
    })
  })
</script>

<Host />
