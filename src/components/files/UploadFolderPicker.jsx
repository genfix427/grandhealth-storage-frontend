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

export default function UploadFolderPicker({ onClose, onSelect, onSelectFiles, initialFolder = '', title = 'Choose upload folder', description, submitLabel = 'Use this folder', busy = false }) {
  const [folder, setFolder] = useState(initialFolder)
  const [selectedFiles, setSelectedFiles] = useState(new Set())
  const query = useFiles(folder)
  const recentFiles = useRecentFolderFiles(folder)
  const folders = [...new Set(query.data?.pages.flatMap((page) => page.folders || []) || [])]
  const files = onSelectFiles ? mergeFolderFiles(query.data?.pages, recentFiles).filter((file) => !isFolderMarker(file)) : []
  const selection = files.filter((file) => selectedFiles.has(file.key))
  const allSelected = files.length > 0 && selection.length === files.length

  const navigate = (destination) => {
    if (busy || destination === folder) return
    setSelectedFiles(new Set())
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
          </div> : <p>No subfolders in this location.</p>}
      {onSelectFiles && !query.isLoading && !query.isError && (
        <div className="picker-files" role="group" aria-label="Files in this folder">
          {files.length > 1 && <label className="picker-select-all">
            <input type="checkbox" checked={allSelected} ref={(input) => {
              if (input) input.indeterminate = selection.length > 0 && !allSelected
            }} onChange={(event) => setSelectedFiles(new Set(event.target.checked ? files.map((file) => file.key) : []))} />
            <span>Select all loaded files</span>
          </label>}
          {files.length ? files.map((file) => (
            <label key={file.key}>
              <input type="checkbox" checked={selectedFiles.has(file.key)} onChange={(event) => toggleFile(file.key, event.target.checked)} />
              <span>{file.name}</span>
            </label>
          )) : <p>No files in this location.</p>}
        </div>
      )}
      {query.hasNextPage && <Button variant="secondary" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>
        {onSelectFiles ? 'Load more results' : 'Load more folders'}
      </Button>}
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
