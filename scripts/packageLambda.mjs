import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'

const bundle = new URL('../backend/index.mjs', import.meta.url)
const outputDirectory = new URL('../dist-lambda/', import.meta.url)
const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false })
await writer.add('index.mjs', new Uint8ArrayReader(await readFile(bundle)))
const zip = await writer.close()
await mkdir(outputDirectory, { recursive: true })
await writeFile(new URL('grandhealth-storage-api.zip', outputDirectory), zip)
console.log('Created dist-lambda/grandhealth-storage-api.zip with index.mjs at the archive root.')
