import { useState } from 'react'
import { Folder } from 'lucide-react'
import { useFiles } from '../../hooks/useFiles.js'
import { normalizeFolder } from '../../utils/validators.js'
import Button from '../ui/Button.jsx'
import ErrorState from '../ui/ErrorState.jsx'
import Modal from '../ui/Modal.jsx'
import FileBreadcrumbs from './FileBreadcrumbs.jsx'
import FolderCard from './FolderCard.jsx'

export default function UploadFolderPicker({ onClose, onSelect }) {
  const [folder, setFolder] = useState('')
  const query = useFiles(folder)
  const folders = [...new Set(query.data?.pages.flatMap((page) => page.folders || []) || [])]

  return <Modal open onClose={onClose} title="Choose upload folder" size="lg">
    <div className="upload-body upload-folder-picker">
      <FileBreadcrumbs folder={folder} onNavigate={setFolder} />
      {query.isLoading ? <p role="status">Loading folders…</p>
        : query.isError ? <ErrorState message={query.error.message} onRetry={query.refetch} />
          : folders.length > 0 ? <div className="folder-grid">
            {folders.map((item) => <FolderCard key={item} folder={item} onOpen={() => setFolder(normalizeFolder(item))} />)}
          </div> : <p>No subfolders in this location.</p>}
      {query.hasNextPage && <Button variant="secondary" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>
        Load more folders
      </Button>}
    </div>
    <footer className="modal-footer">
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button disabled={query.isLoading || query.isError} onClick={() => onSelect(folder)}>
        <Folder size={17} />Use this folder
      </Button>
    </footer>
  </Modal>
}
