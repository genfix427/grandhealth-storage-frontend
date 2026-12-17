import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ExternalLink, FolderOpen, RefreshCw } from 'lucide-react'
import { assertDocxRevision } from '../../api/filesApi.js'
import { folderFromObjectKey } from '../../utils/fileEditing.js'
import { fetchPreviewContent } from '../../utils/previewHelpers.js'
import { MAX_FILE_SIZE } from '../../utils/validators.js'
import Button from '../ui/Button.jsx'

const folderMarker = 'GrandHealthWord/v1'
let editFolder

const versionTag = (value) => typeof value === 'string' && /^"[^"\s]+"$/u.test(value)
const fileStamp = (file) => `${file.lastModified}:${file.size}`
const digest = async (buffer) => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))))

export default function NativeWordSession({ file, filesApi, onSaved, onClose, onActivityChange }) {
  const [session, setSession] = useState(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [launched, setLaunched] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const lifetime = useRef(null)
  const upload = useRef(null)
  const revisionVersion = useRef(null)
  const finishing = useRef(false)
  const canUseLauncher = typeof window.showDirectoryPicker === 'function' && /Windows/i.test(navigator.userAgent)

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!session) return undefined
    onActivityChange(true)
    const warnBeforeLeaving = (event) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => {
      onActivityChange(false)
      window.removeEventListener('beforeunload', warnBeforeLeaving)
    }
  }, [session, onActivityChange])

  async function prepare() {
    if (busy || session) return
    const { signal } = lifetime.current
    setBusy(true)
    setError('')
    try {
      if (!editFolder || await editFolder.requestPermission({ mode: 'readwrite' }) !== 'granted') {
        editFolder = undefined
        const picked = await window.showDirectoryPicker({ id: 'grand-health-word', mode: 'readwrite' })
        const marker = await picked.getFileHandle('ghi-word-folder.txt').catch(() => null)
        if (!marker || (await (await marker.getFile()).text()).trim() !== folderMarker) {
          throw new Error('Choose the Grand Health Word folder created by the Windows launcher.')
        }
        editFolder = picked
      }
      setStatus('Preparing the DOCX for Microsoft Word…')
      const { url } = await filesApi.createPreviewUrl(file.key, signal)
      if (!url) throw new Error('Storage could not open the Word document.')
      const { buffer, etag } = await fetchPreviewContent(url, { signal, maxBytes: MAX_FILE_SIZE, expectedBytes: Number(file.size) })
      if (!versionTag(etag)) throw new Error('Cloud sync needs the file version from storage. Ask your admin to expose ETag in S3 CORS.')
      await assertDocxRevision(new Blob([buffer]))
      const originalHash = await digest(buffer)
      signal.throwIfAborted()
      const id = crypto.randomUUID()
      const name = `${id}.docx`
      const folder = editFolder
      const handle = await folder.getFileHandle(name, { create: true })
      try {
        const writer = await handle.createWritable()
        await writer.write(buffer)
        await writer.close()
        const stamp = fileStamp(await handle.getFile())
        signal.throwIfAborted()
        revisionVersion.current = { etag, hash: originalHash, stamp, blocked: false, paused: false }
        setSession({ name, id, folder })
        setStatus('Ready to open in Microsoft Word.')
      } catch (cause) {
        await folder.removeEntry(name).catch(() => {})
        throw cause
      }
    } catch (cause) {
      setStatus('')
      if (cause.name !== 'AbortError' && !signal.aborted) setError(cause.message || 'The local Word file could not be prepared.')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  async function syncWordSave(force = false) {
    const version = revisionVersion.current
    if (!session || !version || version.blocked || (!force && (version.paused || finishing.current)) || upload.current) return false
    const { signal } = lifetime.current
    const job = (async () => {
      let revision
      try {
        // Word may replace the file when it saves. Resolve the current file by name.
        revision = await (await session.folder.getFileHandle(session.name)).getFile()
        const stamp = fileStamp(revision)
        if (!force && stamp === version.stamp) return true
        if (revision.size < 1 || revision.size > MAX_FILE_SIZE) throw new Error('The Word revision must be between 1 byte and 100 MB.')
        const hash = await digest(await revision.arrayBuffer())
        if (hash === version.hash) { version.stamp = stamp; version.paused = false; return true }
        if (stamp !== fileStamp(await (await session.folder.getFileHandle(session.name)).getFile())) return false
        signal.throwIfAborted()
        setStatus('Saving the Word revision to cloud storage…')
        const result = await filesApi.replaceFile({ key: file.key, filename: file.name, folder: folderFromObjectKey(file.key), data: revision, expectedETag: version.etag, signal })
        version.stamp = stamp
        version.hash = hash
        version.etag = result.etag
        version.blocked = !versionTag(result.etag)
        version.paused = false
        setBlocked(version.blocked)
        setStatus('Word revision saved to cloud storage.')
        setError(version.blocked ? 'The revision was saved. Start a new Word session before making more changes because storage did not return its updated version.' : '')
        void Promise.resolve().then(() => onSaved?.(result)).catch(() => {})
        return true
      } catch (cause) {
        if (signal.aborted) return false
        setStatus('')
        if (!force && ['NotFoundError', 'NotReadableError'].includes(cause.name)) return false
        version.blocked = ['REPLACEMENT_CONFLICT', 'REPLACEMENT_VERSION_MISSING'].includes(cause.code)
        version.paused = true
        setBlocked(version.blocked)
        setError(cause.message || 'Cloud sync could not save your revision. Your edits remain in Word.')
        return false
      }
    })()
    upload.current = job
    try { return await job } finally { upload.current = null }
  }

  const syncInBackground = useEffectEvent(() => { void syncWordSave() })
  useEffect(() => {
    if (!launched) return undefined
    const timer = setInterval(syncInBackground, 2500)
    const onFocus = () => syncInBackground()
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [launched])

  async function finish() {
    if (!session || busy || finishing.current) return
    finishing.current = true
    setBusy(true)
    try {
      if (upload.current) await upload.current
      if (!await syncWordSave(true)) return
      // Delete the working file only if it still matches the uploaded revision.
      const latest = await (await session.folder.getFileHandle(session.name)).getFile()
      if (await digest(await latest.arrayBuffer()) !== revisionVersion.current.hash) {
        setError('Word saved a newer revision. Close the document in Word and finish the session again.')
        return
      }
      await session.folder.removeEntry(session.name)
      setLaunched(false)
      setSession(null)
      setStatus('')
      onClose()
    } catch {
      setError('Close the document in Microsoft Word before finishing this session.')
    } finally {
      finishing.current = false
      setBusy(false)
    }
  }

  if (!canUseLauncher) return null
  return <article className="word-native-session">
    <h3>Edit in Microsoft Word</h3>
    <p>Keep this tab open. When you save in Word, Grand Health updates the same cloud file.</p>
    <div className="word-native-actions">
      {!session && <>
        <a className="btn btn-secondary btn-md" href={`${import.meta.env.BASE_URL}word-desktop/Install-GhiWordLauncher.ps1`} download>Get Windows launcher</a>
        <Button onClick={prepare} loading={busy}><FolderOpen size={17} />Prepare Word session</Button>
      </>}
      {session && !launched && <a className="btn btn-primary btn-md" href={`ghi-word:open/${session.id}`} onClick={() => {
        setLaunched(true)
        setStatus('Save in Word to sync your changes.')
      }}><ExternalLink size={17} />Open in Microsoft Word</a>}
      {session && launched && <>
        <a className="btn btn-secondary btn-md" href={`ghi-word:open/${session.id}`}><ExternalLink size={17} />Open Word again</a>
        <Button variant="secondary" onClick={() => syncWordSave(true)} disabled={busy || blocked}><RefreshCw size={17} />Sync now</Button>
      </>}
      {session && <Button variant="ghost" onClick={finish} loading={busy} disabled={blocked}>Finish after closing Word</Button>}
    </div>
    {!session && <p>Run the launcher setup once, then grant access to the Grand Health Word folder it opens.</p>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert" className="word-native-error">{error}</p>}
  </article>
}
