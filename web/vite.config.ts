import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5177,
    proxy: {
      '/api/v1': {
        target: process.env.VITE_API_URL || 'http://127.0.0.1:8585',
        changeOrigin: true,
      },
      '/mcp': {
        target: process.env.VITE_API_URL || 'http://127.0.0.1:8585',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(rawId: string) {
          const id = rawId.replace(/\\/g, '/')
          if (id.includes('node_modules/lucide-vue-next')) return 'vendor-icons'
          if (id.includes('node_modules/elkjs')) return 'vendor-elk'
          if (
            id.includes('node_modules/sigma') ||
            id.includes('node_modules/@sigma/') ||
            id.includes('node_modules/graphology')
          ) {
            return 'vendor-sigma'
          }
          if (id.includes('node_modules/ngraph.')) return 'vendor-ngraph'
          if (
            id.includes('node_modules/d3-') ||
            id.includes('node_modules/vue') ||
            id.includes('node_modules/pinia')
          ) {
            return 'vendor-core'
          }
          return undefined
        },
      },
    },
  },
})
