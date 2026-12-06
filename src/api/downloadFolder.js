import { isFileInFolder, isFolderMarker, normalizeFolder } from '../utils/validators.js'

function archiveName(value) {
  const name = value.normalize('NFC').replace(/[<>:"/\\|?*]|\p{Cc}/gu, '_').trim().replace(/\.+$/u, '').trimEnd() || '_'
  return /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name) ? `_${name}` : name
}

export function folderArchiveName(folder) {
  return archiveName(folder.split('/').filter(Boolean).at(-1) || 'Folder')
}

function uniqueName(value, used, isDirectory = false) {
  const name = archiveName(value)
  const dot = isDirectory ? -1 : name.lastIndexOf('.')
  const base = dot > 0 ? name.slice(0, dot) : name
  const extension = dot > 0 ? name.slice(dot) : ''
  let candidate = name
  for (let suffix = 2; used.has(candidate.toLowerCase()); suffix += 1) {
    candidate = `${base} (${suffix})${extension}`
  }
  used.add(candidate.toLowerCase())
  return candidate
}

export async function downloadFolderArchive(filesApi, folder, { signal, writable, onProgress, fetchImpl = fetch } = {}) {
  let destination = writable
  try {
    if (!folder.endsWith('/') || folder.slice(0, -1).split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error('Choose a folder to download.')
    }
    signal?.throwIfAborted()
    const { BlobWriter, ZipWriter } = await import('@zip.js/zip.js')
    const output = writable || new BlobWriter('application/zip')
    destination = writable || output.writable
    const writer = new ZipWriter(output, { level: 0, useWebWorkers: false, signal })
    const pending = [{ folder, path: folderArchiveName(folder) }]
    let count = 0

    for (const current of pending) {
      const names = new Set()
      const listed = new Set()
      const cursors = new Set()
      await writer.add(`${current.path}/`, undefined, { directory: true })
      let cursor
      do {
        signal?.throwIfAborted()
        const page = await filesApi.list({ folder: current.folder, cursor, signal })
        for (const child of page.folders || []) {
          const childFolder = normalizeFolder(child)
          const name = childFolder.slice(current.folder.length, -1)
          if (!childFolder.startsWith(current.folder) || !name || name.includes('/') || listed.has(childFolder)) continue
          listed.add(childFolder)
          pending.push({ folder: childFolder, path: `${current.path}/${uniqueName(name, names, true)}` })
        }
        for (const file of page.files || []) {
          if (isFolderMarker(file) || listed.has(file.key)) continue
          if (!isFileInFolder(file.key, current.folder)) throw new Error('Storage returned a file outside the selected folder.')
          listed.add(file.key)
          const name = file.name || file.key.split('/').at(-1)
          const { url } = await filesApi.createDownloadUrl(file.key, signal)
          if (!url) throw new Error(`Could not get a download link for ${name}.`)
          const response = await fetchImpl(url, { signal, credentials: 'omit', cache: 'no-store' })
          if (!response.ok) throw new Error(`Could not download ${name} (HTTP ${response.status}).`)
          const lastModified = new Date(file.lastModified)
          await writer.add(`${current.path}/${uniqueName(name, names)}`, response.body, {
            ...(Number.isFinite(lastModified.getTime()) ? { lastModDate: lastModified } : {}),
          })
          count += 1
          onProgress?.(count)
        }
        cursor = page.nextCursor
        if (cursor && cursors.has(cursor)) throw new Error('Storage returned the same folder page twice. Try downloading again.')
        cursors.add(cursor)
      } while (cursor)
    }

    signal?.throwIfAborted()
    if (writable) {
      await writer.close(undefined, { preventClose: true })
      signal?.throwIfAborted()
      await writable.close()
      return
    }
    const archive = await writer.close()
    signal?.throwIfAborted()
    return archive
  } catch (error) {
    if (destination) await destination.abort(error).catch(() => {})
    throw error
  }
}
