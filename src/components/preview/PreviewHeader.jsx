import { Download, FilePenLine, X } from 'lucide-react'
import FileIcon from '../files/FileIcon.jsx'
import { formatBytes, formatDate } from '../../utils/formatters.js'

export default function PreviewHeader({ file, canEdit, word, onEdit, onDownload, onClose }) {
  const downloadLabel = word ? 'Download for Word' : 'Download original'
  return <header className="preview-header">
    <div className="preview-file-meta"><FileIcon name={file.name} /><div><strong title={file.name}>{file.name}</strong><span>{formatBytes(file.size)} · {formatDate(file.lastModified)}</span></div></div>
    <div>
      {canEdit && <button onClick={onEdit} title="Edit file"><FilePenLine size={18} /><span>Edit</span></button>}
      <button onClick={() => onDownload(file)} aria-label={downloadLabel} title={downloadLabel}><Download size={19} /><span>{word ? downloadLabel : 'Download'}</span></button>
      <button onClick={onClose} aria-label="Close preview" title="Close preview"><X size={22} /></button>
    </div>
  </header>
}
