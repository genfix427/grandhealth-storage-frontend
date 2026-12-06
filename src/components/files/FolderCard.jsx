import { Download, Folder, LoaderCircle, Trash2 } from 'lucide-react'

export default function FolderCard({ folder, onOpen, onDownload, downloadingFolder, onDelete, canDelete }) {
  const name = folder.split('/').filter(Boolean).pop()
  const downloading = downloadingFolder === folder
  return <article className="folder-card">
    <button className="folder-card-open" onDoubleClick={onOpen} onClick={onOpen} aria-label={`Open folder ${name}`}><span className="folder-icon"><Folder size={23} fill="currentColor" /></span><span><strong>{name}</strong><small>Folder</small></span></button>
    {(onDownload || canDelete) && <div className="folder-card-actions">
      {onDownload && <button type="button" className="icon-btn" onClick={() => onDownload(folder)} disabled={Boolean(downloadingFolder)} aria-busy={downloading} aria-label={`Download folder ${name}`} title={`Download ${name} as ZIP`}>
        {downloading ? <LoaderCircle size={17} className="spin" /> : <Download size={17} />}
      </button>}
      {canDelete && <button className="icon-btn folder-delete" onClick={() => onDelete(folder, name)} aria-label={`Delete folder ${name}`} title={`Delete ${name}`}><Trash2 size={17} /></button>}
    </div>}
  </article>
}
