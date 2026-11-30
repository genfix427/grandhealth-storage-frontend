import { createReadStream } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream'

const require = createRequire(import.meta.url)
const packagePath = require.resolve('@matbee/libreoffice-converter/package.json')
const packageRoot = dirname(packagePath)

export const wordConverterDirectory = `word-converter/${require(packagePath).version}/`
export const wordConverterHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
}

const assets = {
  'browser.worker.global.js': ['dist', 'text/javascript'],
  'soffice.js': ['wasm', 'text/javascript'],
  'soffice.worker.js': ['wasm', 'text/javascript'],
  'soffice.wasm': ['wasm', 'application/wasm'],
  'soffice.data': ['wasm', 'application/octet-stream'],
}

export function wordConverterAssets() {
  return {
    name: 'word-converter-assets',
    config() {
      return { define: { __WORD_CONVERTER_DIRECTORY__: JSON.stringify(wordConverterDirectory) } }
    },
    configureServer(server) {
      const prefix = `${server.config.base}${wordConverterDirectory}`
      server.middlewares.use((request, response, next) => {
        if (request.method !== 'GET' || !request.url?.startsWith(prefix)) return next()
        const name = request.url.slice(prefix.length).split('?')[0]
        if (!Object.hasOwn(assets, name)) return next()
        const [directory, type] = assets[name]
        response.setHeader('Content-Type', type)
        response.setHeader('Cross-Origin-Embedder-Policy', wordConverterHeaders['Cross-Origin-Embedder-Policy'])
        response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        pipeline(createReadStream(join(packageRoot, directory, name)), response, () => {})
      })
    },
    async writeBundle({ dir }) {
      const destination = join(dir, wordConverterDirectory)
      await mkdir(destination, { recursive: true })
      await Promise.all(Object.entries(assets).map(([name, [directory]]) =>
        copyFile(join(packageRoot, directory, name), join(destination, name)),
      ))
    },
  }
}
