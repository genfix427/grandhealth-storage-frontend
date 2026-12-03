import { useCallback, useRef, useState } from 'react'
import { CheckCircle2, CircleAlert, CloudUpload, File, RotateCcw, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import Modal from '../ui/Modal.jsx'
import Button from '../ui/Button.jsx'
import { formatBytes } from '../../utils/formatters.js'
import { isFileInFolder, validateUploadFile } from '../../utils/validators.js'

function uploadToS3(url, file, onProgress, onRegister) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    onRegister(xhr)
    xhr.open('PUT', url)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (event) => event.lengthComputable && onProgress(Math.round((event.loaded / event.total) * 100))
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300
      ? resolve()
      : reject(new Error(`Cloud storage rejected the upload (HTTP ${xhr.status}).`))
    xhr.onerror = () => reject(new Error('Could not connect to cloud storage. Check your connection and retry.'))
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
    xhr.send(file)
  })
}

export default function UploadManager({ open, onClose, folder, filesApi, onComplete }) {
  const [items, setItems] = useState([])
  const [dragging, setDragging] = useState(false)
  const controllers = useRef(new Map())
  const inputRef = useRef(null)
  const patchItem = (id, patch) => setItems((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item))
  const renameItem = (id, name) => setItems((current) => current.map((item) => {
    if (item.id !== id) return item
    const error = validateUploadFile({ name, size: item.file.size })
    return { ...item, name, error, status: error ? 'invalid' : 'ready' }
  }))

  const addFiles = useCallback((selected) => {
    const next = [...selected].map((file) => ({ id: `${file.name}-${file.size}-${file.lastModified}-${crypto.randomUUID()}`, file, name: file.name, progress: 0, status: validateUploadFile(file) ? 'invalid' : 'ready', error: validateUploadFile(file) }))
    setItems((current) => [...current, ...next])
  }, [])

  const uploadOne = async (item) => {
    patchItem(item.id, { status: 'preparing', error: null, progress: 0 })
    try {
      const response = await filesApi.createUploadUrl({ filename: item.name, folder, size: item.file.size })
      if (typeof response?.url !== 'string' || !response.url) {
        throw new Error('The storage API did not return an upload URL for this folder.')
      }
      if (!isFileInFolder(response.key, folder)) {
        patchItem(item.id, { status: 'failed', error: 'Storage returned a different folder. The file was not uploaded.' })
        return false
      }
      patchItem(item.id, { status: 'uploading' })
      await uploadToS3(response.url, item.file, (progress) => patchItem(item.id, { progress }), (xhr) => controllers.current.set(item.id, xhr))
      controllers.current.delete(item.id)
      patchItem(item.id, { status: 'complete', progress: 100, key: response.key })
      return { key: response.key, name: response.filename || item.name, size: item.file.size, lastModified: new Date().toISOString() }
    } catch (error) {
      controllers.current.delete(item.id)
      if (error?.name === 'AbortError') patchItem(item.id, { status: 'cancelled', error: 'Upload cancelled.' })
      else patchItem(item.id, { status: 'failed', error: error?.message || 'File upload failed. Please try again.' })
      return false
    }
  }

  const uploadItems = async (pending) => {
    const results = await Promise.all(pending.map(uploadOne))
    const uploaded = results.filter(Boolean)
    if (uploaded.length) {
      toast.success(`${uploaded.length} ${uploaded.length === 1 ? 'file' : 'files'} uploaded securely`)
      await onComplete(uploaded)
    }
  }
  const pending = items.filter(({ status }) => ['ready', 'failed', 'cancelled'].includes(status))
  const destination = folder ? `My Files / ${folder.slice(0, -1).split('/').join(' / ')}` : 'My Files (root)'

  const active = items.some((item) => ['preparing', 'uploading'].includes(item.status))
  const resetAndClose = () => { if (active) return; setItems([]); onClose() }
  return <Modal open={open} onClose={resetAndClose} title="Upload files" description="Maximum 100 MB per file." size="lg">
    <div className="upload-body">
      <p className="upload-destination"><strong>Destination</strong> {destination}</p>
      <div className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={(event) => { event.preventDefault(); setDragging(true) }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); addFiles(event.dataTransfer.files) }}>
        <CloudUpload size={30} /><strong>Drop files here to upload</strong><span>or choose files from your computer</span><Button variant="secondary" onClick={() => inputRef.current?.click()}>Choose files</Button><input ref={inputRef} type="file" multiple hidden onChange={(event) => { addFiles(event.target.files); event.target.value = '' }} />
      </div>
      {items.length > 0 && <div className="upload-list">{items.map((item) => <div className="upload-item" key={item.id}>
        <span className="upload-file-icon"><File size={20} /></span><div className="upload-info"><div>{item.status === 'invalid' ? <input className="upload-name-input" value={item.name} onChange={(event) => renameItem(item.id, event.target.value)} aria-label={`Rename ${item.name}`} /> : <strong>{item.name}</strong>}<span>{formatBytes(item.file.size)}</span></div><div className="progress-track"><span style={{ width: `${item.progress}%` }} /></div><small className={`status-${item.status}`}>{item.error || ({ ready: 'Ready to upload', preparing: 'Preparing secure upload…', uploading: `${item.progress}% uploaded`, complete: 'Upload complete', failed: 'Upload failed', cancelled: 'Cancelled', invalid: 'Needs attention' }[item.status])}</small></div>
        {item.status === 'complete' ? <CheckCircle2 className="success-icon" size={20} /> : item.status === 'invalid' ? <CircleAlert className="danger-icon" size={20} /> : ['failed', 'cancelled'].includes(item.status) ? <button className="icon-btn" disabled={active} onClick={() => uploadItems([item])} aria-label="Retry upload"><RotateCcw size={17} /></button> : item.status === 'uploading' ? <button className="icon-btn" onClick={() => controllers.current.get(item.id)?.abort()} aria-label="Cancel upload"><X size={17} /></button> : <button className="icon-btn" disabled={item.status === 'preparing'} onClick={() => setItems((current) => current.filter(({ id }) => id !== item.id))} aria-label="Remove file"><Trash2 size={17} /></button>}
      </div>)}</div>}
    </div>
    <footer className="modal-footer"><Button variant="ghost" onClick={resetAndClose} disabled={active}>Close</Button><Button onClick={() => uploadItems(pending)} disabled={!pending.length || active} loading={active}><CloudUpload size={17} />{pending.length === 1 ? 'Upload 1 file' : pending.length ? `Upload ${pending.length} files` : 'Upload files'}</Button></footer>
  </Modal>
}
