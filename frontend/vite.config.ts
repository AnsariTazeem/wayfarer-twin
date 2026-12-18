import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const root = fileURLToPath(new URL('.', import.meta.url))
const licenseFile = /^(?:licen[cs]e|copying|ofl)(?:\.|$)/i
const noticeFile = /^notice(?:\.|$)/i
const existingNames: Record<string, string> = {
  '@fontsource-variable/jetbrains-mono': 'jetbrains-mono',
  'lucide-react': 'lucide',
}

function thirdPartyNotices(): Plugin {
  return {
    name: 'third-party-notices',
    apply: 'build',
    generateBundle() {
      const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
        packages: Record<string, { version?: string; license?: string; dev?: boolean }>
      }
      const index = ['Wayfarer Twin browser bundle: third-party notices', '']
      for (const [location, metadata] of Object.entries(packages)) {
        if (!location.startsWith('node_modules/') || metadata.dev) continue
        const name = location.slice('node_modules/'.length)
        const packageDir = join(root, location)
        const files = readdirSync(packageDir, { withFileTypes: true })
          .filter(
            (entry) =>
              entry.isFile() && (licenseFile.test(entry.name) || noticeFile.test(entry.name)),
          )
          .map(({ name }) => name)
          .sort()
        if (!files.some((name) => licenseFile.test(name))) {
          this.error(`A runtime package needs a distributable license notice: ${name}`)
        }
        const fileName = `${existingNames[name] ?? name.replaceAll('/', '-')}.txt`
        const label = `${name}@${metadata.version ?? 'unknown'} (${metadata.license ?? 'see notice'})`
        const content = files.map(
          (file) => `${file}\n${readFileSync(join(packageDir, file), 'utf8').trimEnd()}`,
        )
        index.push(`${label}: ${fileName}`)
        this.emitFile({
          type: 'asset',
          fileName: 'licenses/' + fileName,
          source: [label, ...content, ''].join('\n\n'),
        })
      }
      index.push('', 'The GitHub mark license is retained in github-mark.svg.', '')
      this.emitFile({ type: 'asset', fileName: 'licenses/index.txt', source: index.join('\n') })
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
