import { useState } from 'react'
import { Folder } from 'lucide-react'
import { useFiles } from '../../hooks/useFiles.js'
import { mergeFolderFiles, useRecentFolderFiles } from '../../hooks/recentFolderFiles.js'
import { isFolderMarker, normalizeFolder } from '../../utils/validators.js'
import Button from '../ui/Button.jsx'
import ErrorState from '../ui/ErrorState.jsx'
import Modal from '../ui/Modal.jsx'
import FileBreadcrumbs from './FileBreadcrumbs.jsx'
import FolderCard from './FolderCard.jsx'

const filesPerPage = 100

export default function UploadFolderPicker({ onClose, onSelect, onSelectFiles, initialFolder = '', title = 'Choose upload folder', description, submitLabel = 'Use this folder', busy = false }) {
  const [folder, setFolder] = useState(initialFolder)
  const [filePage, setFilePage] = useState(1)
  const [selectedFiles, setSelectedFiles] = useState(new Set())
  const query = useFiles(folder)
  const recentFiles = useRecentFolderFiles(folder)
  const folders = [...new Set(query.data?.pages.flatMap((page) => page.folders || []) || [])]
  const files = onSelectFiles ? mergeFolderFiles(query.data?.pages, recentFiles).filter((file) => !isFolderMarker(file)) : []
  const selection = files.filter((file) => selectedFiles.has(file.key))
  const lastPage = Math.max(1, Math.ceil(files.length / filesPerPage))
  const page = Math.min(filePage, lastPage)
  const visibleFiles = files.slice((page - 1) * filesPerPage, page * filesPerPage)
  const checkedOnPage = visibleFiles.filter((file) => selectedFiles.has(file.key)).length
  const allSelected = visibleFiles.length > 0 && checkedOnPage === visibleFiles.length

  const navigate = (destination) => {
    if (busy || destination === folder) return
    setSelectedFiles(new Set())
    setFilePage(1)
    setFolder(destination)
  }

  const toggleFile = (key, checked) => {
    setSelectedFiles((previous) => {
      const next = new Set(previous)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  return <Modal open onClose={busy ? () => {} : onClose} title={title} description={description} size="lg">
    <div className="upload-body upload-folder-picker">
      <FileBreadcrumbs folder={folder} onNavigate={navigate} />
      {query.isLoading ? <p role="status">Loading folders…</p>
        : query.isError ? <ErrorState message={query.error.message} onRetry={query.refetch} />
          : folders.length > 0 ? <div className="folder-grid">
            {folders.map((item) => <FolderCard key={item} folder={item} onOpen={() => navigate(normalizeFolder(item))} />)}
          </div> : !query.incomplete && <p>No subfolders in this location.</p>}
      {query.incomplete && !query.isError && <p role="status">{query.listingStalled ? 'Folder listing ended before all results were found.' : 'Finding more files and folders…'}</p>}
      {onSelectFiles && !query.isLoading && !query.isError && (
        <>
        <div className="picker-files" key={page} role="group" aria-label="Files in this folder">
          {visibleFiles.length > 1 && <label className="picker-select-all">
            <input type="checkbox" checked={allSelected} ref={(input) => {
              if (input) input.indeterminate = checkedOnPage > 0 && !allSelected
            }} onChange={(event) => {
              const checked = event.target.checked
              setSelectedFiles((previous) => {
                const next = new Set(previous)
                for (const { key } of visibleFiles) {
                  if (checked) next.add(key)
                  else next.delete(key)
                }
                return next
              })
            }} />
            <span>{lastPage > 1 ? 'Select all files on this page' : query.incomplete ? 'Select all loaded files' : 'Select all files'}</span>
          </label>}
          {visibleFiles.length ? visibleFiles.map((file) => (
            <label key={file.key}>
              <input type="checkbox" checked={selectedFiles.has(file.key)} onChange={(event) => toggleFile(file.key, event.target.checked)} />
              <span>{file.name}</span>
            </label>
          )) : !query.incomplete && <p>No files in this location.</p>}
        </div>
        {lastPage > 1 && <div className="picker-page-controls">
          <Button variant="secondary" disabled={page === 1} onClick={() => setFilePage(page - 1)}>Previous</Button>
          <span>Page {page} of {lastPage} · {selection.length} selected</span>
          <Button variant="secondary" disabled={page === lastPage} onClick={() => setFilePage(page + 1)}>Next</Button>
        </div>}
        </>
      )}
    </div>
    <footer className="modal-footer">
      <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button disabled={query.isLoading || query.isError || busy || (onSelectFiles && !selection.length)} loading={busy} onClick={() => {
        if (onSelectFiles) onSelectFiles(folder, selection)
        else onSelect(folder)
      }}>
        <Folder size={17} />{submitLabel}
      </Button>
    </footer>
  </Modal>
}
