import { useState } from 'react'
import { AlertTriangle, Trash2 } from 'lucide-react'
import Button from '../ui/Button.jsx'
import Modal from '../ui/Modal.jsx'

export default function DeleteConfirmationModal({ target, deleting, onClose, onConfirm }) {
  const [confirmation, setConfirmation] = useState('')
  if (!target) return null
  const isFolder = target.type === 'folder'
  const batch = target.type === 'files' ? target.files : null
  const subject = batch ? `${batch.length} ${batch.length === 1 ? 'file' : 'files'}` : isFolder ? 'folder' : 'file'
  const close = () => {
    if (deleting) return
    setConfirmation('')
    onClose()
  }
  const submit = async (event) => {
    event.preventDefault()
    if (confirmation !== 'delete' || deleting) return
    await onConfirm()
    setConfirmation('')
  }
  return <Modal open onClose={close} title={`Delete ${subject}?`} description="This action is permanent and cannot be undone.">
    <form onSubmit={submit}>
      <div className="delete-confirm-body">
        <span className="delete-warning-icon"><AlertTriangle size={24} /></span>
        {batch ? <div>
          <p className="delete-file-location">My Files{target.folder && ` / ${target.folder.slice(0, -1).split('/').join(' / ')}`}</p>
          {batch.some((file) => file.deleteError) && <p role="alert">Deletion could not be completed for the files below. Type <b>delete</b> again to retry.</p>}
          <ul className="delete-file-list" aria-label="Files to delete" tabIndex={0}>
            {batch.map((file) => <li key={file.key}>{file.name}{file.deleteError && <p>{file.deleteError}</p>}</li>)}
          </ul>
        </div> : <div><strong>{target.name}</strong><p>{isFolder ? 'The folder and every file and subfolder inside it will be permanently deleted.' : 'This file will be permanently removed from private storage.'}</p></div>}
        <label htmlFor="delete-confirmation">Type <b>delete</b> to confirm</label>
        <input id="delete-confirmation" autoFocus autoComplete="off" disabled={deleting} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder="delete" aria-describedby="delete-confirm-help" />
        <small id="delete-confirm-help">Only Grand Health administrators can complete this action.</small>
      </div>
      <footer className="modal-footer"><Button variant="ghost" onClick={close} disabled={deleting}>Cancel</Button><Button type="submit" variant="danger" loading={deleting} disabled={deleting || confirmation !== 'delete'}><Trash2 size={17} />{deleting ? 'Deleting…' : 'Delete permanently'}</Button></footer>
    </form>
  </Modal>
}
