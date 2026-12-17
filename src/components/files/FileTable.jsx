import { useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, Download } from 'lucide-react'
import FileIcon from './FileIcon.jsx'
import FileActionsMenu from './FileActionsMenu.jsx'
import FileSelectionCheckbox from './FileSelectionCheckbox.jsx'
import { formatBytes, formatDate } from '../../utils/formatters.js'
import { getTypeLabel } from '../../utils/fileTypes.js'

export default function FileTable({ files, selectedKey, onSelect, checkedKeys, onToggleCheck, onPreview, onDownload, onCopy, onMove, onDelete, canDelete, downloading }) {
  const viewport = useRef(null)
  const virtual = files.length > 150
  // eslint-disable-next-line react-hooks/incompatible-library -- Read the live virtualizer directly during render.
  const rows = useVirtualizer({
    enabled: virtual,
    count: files.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => 68,
    initialRect: { width: 0, height: 600 },
    overscan: 8,
    useFlushSync: false,
  })
  const virtualRows = rows.getVirtualItems()
  const firstRow = virtualRows[0]
  const lastRow = virtualRows.at(-1)
  const firstIndex = firstRow?.index ?? 0
  const visibleFiles = virtual ? files.slice(firstIndex, (lastRow?.index ?? -1) + 1) : files
  const topSpace = firstRow?.start ?? 0
  const bottomSpace = rows.getTotalSize() - (lastRow?.end ?? 0)

  return <div className={`file-table-wrap${virtual ? ' file-results-window file-table-window' : ''}`} ref={viewport} tabIndex={virtual ? 0 : undefined} role={virtual ? 'region' : undefined} aria-label={virtual ? 'File rows' : undefined}><table className="file-table" aria-rowcount={virtual ? files.length + 1 : undefined}>
    <colgroup><col /><col className="type-column" /><col className="size-column" /><col className="date-column" /><col className="actions-column" /></colgroup>
    <thead><tr><th>Name</th><th>Type</th><th>Size</th><th>Last modified</th><th><span className="sr-only">Actions</span></th></tr></thead>
    <tbody>
      {virtual && topSpace > 0 && <tr className="file-table-spacer" aria-hidden="true" style={{ height: topSpace }}><td colSpan={5} /></tr>}
      {visibleFiles.map((file, offset) => {
        const selected = selectedKey === file.key
        const index = firstIndex + offset
        return <tr
          key={file.key} className={selected ? 'selected' : ''} aria-rowindex={virtual ? index + 2 : undefined}
          data-index={virtual ? index : undefined} ref={virtual ? rows.measureElement : undefined}
          onClick={() => onSelect(file)} onDoubleClick={() => onPreview(file)}
        >
          <td><div className="file-name-cell">
            {onToggleCheck ? <FileSelectionCheckbox file={file} checked={checkedKeys?.has(file.key) ?? false} onToggle={onToggleCheck} />
              : <span className={`select-circle ${selected ? 'checked' : ''}`}>{selected && <Check size={13} />}</span>}
            <button className="file-name-button" onClick={(event) => { event.stopPropagation(); onPreview(file) }} title={`Preview ${file.name}`} aria-label={`Preview ${file.name}`}><FileIcon name={file.name} /><span className="file-name-copy"><strong>{file.name}</strong><small>{getTypeLabel(file.name)} · {formatBytes(file.size)}</small></span></button>
          </div></td>
          <td>{getTypeLabel(file.name)}</td><td>{formatBytes(file.size)}</td><td>{formatDate(file.lastModified)}</td>
          <td><div className="file-row-actions"><button className="icon-btn" disabled={downloading} onClick={(event) => { event.stopPropagation(); onDownload(file) }} aria-label={`Download ${file.name}`}><Download size={17} /></button><FileActionsMenu file={file} onPreview={onPreview} onDownload={onDownload} onCopy={onCopy} onMove={onMove} onDelete={onDelete} canDelete={canDelete} downloading={downloading} /></div></td>
        </tr>
      })}
      {virtual && bottomSpace > 0 && <tr className="file-table-spacer" aria-hidden="true" style={{ height: bottomSpace }}><td colSpan={5} /></tr>}
    </tbody>
  </table></div>
}
