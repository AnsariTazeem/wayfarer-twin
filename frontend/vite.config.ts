import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const resolveModule = createRequire(import.meta.url).resolve

function thirdPartyNotices(): Plugin {
  return {
    name: 'third-party-notices',
    apply: 'build',
    generateBundle() {
      const licenses = {
        'inter.txt': resolveModule('@fontsource-variable/inter/LICENSE'),
        'jetbrains-mono.txt': resolveModule('@fontsource-variable/jetbrains-mono/LICENSE'),
        'lucide.txt': join(dirname(resolveModule('lucide-react/package.json')), 'LICENSE'),
      }
      for (const [name, sourcePath] of Object.entries(licenses)) {
        this.emitFile({
          type: 'asset',
          fileName: 'licenses/' + name,
          source: readFileSync(sourcePath),
        })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), thirdPartyNotices()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:8000',
        ws: true,
      },
    },
  },
})
