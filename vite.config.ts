import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineConfig({
  plugins: [svelte()],
  css: {
    postcss: {
      plugins: [{
        postcssPlugin: 'aare-component-layer',
        Once(root, { AtRule }) {
          // Svelte emits scoped component sheets on demand. Layer them too, so
          // the order of first visits cannot override the chosen interface.
          const path = root.source?.input.file?.replaceAll('\\', '/').split('?')[0]
          if (!path?.includes('/src/') || path.endsWith('/shared/fusion.css')) return
          const layer = new AtRule({
            name: 'layer',
            params: path.endsWith('/shared/rhineTheme.css') ? 'aare-base' : 'aare-components'
          })
          layer.append(root.nodes.slice())
          root.append(layer)
          root.prepend(new AtRule({ name: 'layer', params: 'aare-base, aare-components, aare-fusion' }))
        }
      }]
    }
  },
  server: {
    host: '127.0.0.1', port: 43100, strictPort: true,
    watch: { ignored: ['**/src-tauri/target/**', '**/.local/**', '**/.playwright-cli/**'] }
  },
  clearScreen: false
})
