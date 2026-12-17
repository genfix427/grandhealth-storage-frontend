import { useEffect, useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { readFolderPage } from '../../api/filesApi.js'
import { folderFromObjectKey } from '../../utils/fileEditing.js'
import { fetchPreviewContent, previewErrorMessage } from '../../utils/previewHelpers.js'
import { PREVIEW_LIMITS } from '../../utils/previewTypes.js'
import { isOleDocument, isZipDocument } from '../../utils/wordFormat.js'
import { isFileInFolder, normalizeFolder } from '../../utils/validators.js'
import Button from '../ui/Button.jsx'
import Modal from '../ui/Modal.jsx'

const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const listingLimit = 40
const isLegacyWord = ({ name }) => /\.doc$/i.test(name)
const createEntries = (files) => files.map((file) => ({ file, operationId: crypto.randomUUID() }))

async function scanWordTree(filesApi, root, signal) {
  const pending = new Set([root])
  const candidates = new Map()
  for (const folder of pending) {
    let cursor
    const cursors = new Set()
    do {
      signal.throwIfAborted()
      const page = await readFolderPage(filesApi, folder, cursor, signal)
      for (const prefix of page.folders) {
        const child = normalizeFolder(prefix)
        const name = child.slice(folder.length, -1)
        if (child.startsWith(folder) && name && !name.includes('/')) pending.add(child)
      }
      for (const file of page.files) {
        if (isLegacyWord(file) && isFileInFolder(file.key, folder)) candidates.set(file.key, file)
      }
      cursor = page.nextCursor
      if (cursor && cursors.has(cursor)) throw new Error('Storage repeated a page. Scan the folder again before converting files.')
      cursors.add(cursor)
    } while (cursor)
  }
  signal.throwIfAborted()
  return [...candidates.values()]
}

export default function WordBatchConversion({ filesApi, folder, files, selectedFiles, folderComplete, onConverted }) {
  const [batch, setBatch] = useState(null)
  const [progress, setProgress] = useState(null)
  const [stopping, setStopping] = useState(false)
  const operation = useRef(null)
  const scan = useRef(null)
  useEffect(() => () => {
    operation.current?.controller.abort()
    scan.current?.abort()
  }, [])

  const selected = selectedFiles.length > 0
  const candidates = (selected ? selectedFiles : files).filter(isLegacyWord)
  const canReview = candidates.length > 0 && (selected || folderComplete)

  async function convert() {
    if (!batch?.entries.length || operation.current) return
    const controller = new AbortController()
    const { signal } = controller
    const active = { controller, stop: false }
    operation.current = active
    let converter
    let converterUnavailable = false
    let runtime
    const releaseConverter = () => {
      converter?.destroy()
      converter = undefined
    }
    signal.addEventListener('abort', releaseConverter, { once: true })

    async function convertOne(entry) {
      const { file, operationId, attempted } = entry
      const filename = file.name.replace(/\.doc$/i, '.docx')
      const payload = { key: file.key, filename, operationId, signal }
      if (attempted) {
        try {
          return await filesApi.completeWordUpgrade(payload)
        } catch (error) {
          if (error.code !== 'WORD_UPGRADE_UPLOAD_MISSING') throw error
        }
      }
      const source = await filesApi.createPreviewUrl(file.key, signal)
      if (!source?.url) throw new Error('PREVIEW_FETCH_FAILED')
      const { buffer, etag } = await fetchPreviewContent(source.url, {
        signal, maxBytes: PREVIEW_LIMITS['legacy-doc'], expectedBytes: Number(file.size),
      })
      signal.throwIfAborted()
      if (!etag) throw Object.assign(new Error('Storage must expose ETag to verify this DOC before replacing it.'), { code: 'WORD_UPGRADE_VERSION_MISSING' })

      let data
      if (isZipDocument(buffer)) {
        data = new Blob([buffer], { type: docxType })
      } else {
        if (!isOleDocument(buffer)) throw new Error('INVALID_LEGACY_DOC')
        if (!converter) {
          try {
            runtime ??= await import('../../utils/legacyWordConverter.js')
            signal.throwIfAborted()
            converter = runtime.openLegacyWordConverter()
            await converter.initialize()
          } catch (error) {
            converterUnavailable = true
            throw error
          }
        }
        try {
          data = await runtime.convertWordDocument(converter, buffer, 'doc', 'docx')
        } catch (error) {
          releaseConverter()
          throw error
        }
      }
      entry.attempted = true
      return filesApi.upgradeWordFile({ ...payload, data, expectedETag: etag })
    }

    const results = []
    const remaining = []
    try {
      for (const [index, queued] of batch.entries.entries()) {
        if (active.stop || signal.aborted) {
          remaining.push(...batch.entries.slice(index))
          break
        }
        const entry = { ...queued, error: '' }
        setProgress({ index: index + 1, total: batch.entries.length, filename: entry.file.name })
        try {
          results.push(await convertOne(entry))
        } catch (error) {
          if (signal.aborted) break
          entry.error = error?.code && error?.message ? error.message : previewErrorMessage(error)
          remaining.push(entry)
          if (converterUnavailable || error?.status === 401 || error?.status === 429 || error?.status >= 500
            || ['WORD_UPGRADE_UNAVAILABLE', 'WORD_UPGRADE_DESTINATION', 'WORD_UPGRADE_VERSION_MISSING', 'NETWORK_ERROR'].includes(error?.code)) {
            remaining.push(...batch.entries.slice(index + 1))
            break
          }
        }
      }
    } finally {
      signal.removeEventListener('abort', releaseConverter)
      releaseConverter()
      operation.current = null
      if (results.length) onConverted(batch.folder, results)
      if (!signal.aborted) {
        setBatch({ ...batch, entries: remaining, converted: batch.converted + results.length, reviewed: true })
        setProgress(null)
        setStopping(false)
      }
    }
  }

  const close = () => {
    if (operation.current) return
    scan.current?.abort()
    scan.current = null
    setBatch(null)
  }
  const open = () => setBatch({
    folder, converted: 0, reviewed: false,
    entries: createEntries(candidates),
  })
  async function openTree() {
    if (scan.current) return
    const controller = new AbortController()
    scan.current = controller
    const tree = { folder, converted: 0, reviewed: false, recursive: true, entries: [] }
    setBatch({ ...tree, scanning: true })
    try {
      const found = await scanWordTree(filesApi, folder, controller.signal)
      setBatch({ ...tree, entries: createEntries(found) })
    } catch (error) {
      if (!controller.signal.aborted) setBatch({ ...tree, scanError: error.message || 'The folder could not be scanned.' })
    } finally {
      if (scan.current === controller) scan.current = null
    }
  }

  return <>
    {canReview && <Button variant="secondary" onClick={open}>
      <FileUp size={17} />{selected ? `Convert ${candidates.length} selected DOC ${candidates.length === 1 ? 'file' : 'files'}` : 'Convert DOC files'}
    </Button>}
    <Button variant="secondary" onClick={openTree}><FileUp size={17} />Convert DOC files in subfolders</Button>
    {batch && <Modal open onClose={close} title="Convert legacy Word files to DOCX"
      description="Each DOCX is verified before it replaces its DOC in the same folder.">
      <div className="word-batch-body">
        <p>{batch.folder ? `My Files / ${batch.folder.slice(0, -1).split('/').join(' / ')}` : 'My Files'}</p>
        {batch.recursive && <p>This folder and all subfolders</p>}
        {batch.scanning && <p role="status">Finding all DOC files…</p>}
        {batch.scanError && <p role="alert">{batch.scanError}</p>}
        {batch.recursive && !batch.scanning && !batch.scanError && !batch.entries.length && !batch.reviewed && <p>No DOC files to convert.</p>}
        {progress ? <p role="status">Converting {progress.index} of {progress.total} · {progress.filename}</p> : <>
          {batch.reviewed && <p role="status">{batch.converted} converted · {batch.entries.length} remaining</p>}
          {batch.entries.length > 0 && <ul className="delete-file-list" tabIndex={0} aria-label="Files to convert">
            {batch.entries.slice(0, listingLimit).map(({ file, error }) => <li key={file.key}>
              {batch.recursive ? `${folderFromObjectKey(file.key)}${file.name}` : file.name}{error && <p className="word-batch-error">{error}</p>}
            </li>)}
            {batch.entries.length > listingLimit && <li>{batch.entries.length - listingLimit} more files</li>}
          </ul>}
        </>}
      </div>
      <footer className="modal-footer">
        {progress ? <Button variant="secondary" disabled={stopping} onClick={() => {
          if (!operation.current) return
          operation.current.stop = true
          setStopping(true)
        }}>{stopping ? 'Stopping after this file…' : 'Stop after this file'}</Button> : <>
          <Button variant="ghost" onClick={close}>{batch.reviewed ? 'Close' : 'Cancel'}</Button>
          {batch.entries.length > 0 && <Button onClick={convert}>
            {batch.reviewed ? `Retry ${batch.entries.length} remaining` : `Convert ${batch.entries.length} ${batch.entries.length === 1 ? 'file' : 'files'}`}
          </Button>}
        </>}
      </footer>
    </Modal>}
  </>
}
