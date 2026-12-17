import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import FileCard from './FileCard.jsx'

export default function FileGrid({ files, selectedKey, checkedKeys, onSelect, ...actions }) {
  const viewport = useRef(null)
  const [columns, setColumns] = useState(1)
  const virtual = files.length > 150

  useEffect(() => {
    if (!virtual || !viewport.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      setColumns(Math.max(1, Math.min(4, Math.floor((entry.contentRect.width + 12) / 182))))
    })
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [virtual])

  // eslint-disable-next-line react-hooks/incompatible-library -- Read the live virtualizer directly during render.
  const rows = useVirtualizer({
    enabled: virtual,
    count: Math.ceil(files.length / columns),
    getScrollElement: () => viewport.current,
    estimateSize: () => 210,
    initialRect: { width: 0, height: 600 },
    overscan: 4,
    useFlushSync: false,
  })
  const card = (file) => <FileCard
    key={file.key}
    file={file}
    selected={selectedKey === file.key}
    checked={checkedKeys?.has(file.key) ?? false}
    onSelect={() => onSelect(file)}
    {...actions}
  />

  if (!virtual) return <div className="file-grid">{files.map(card)}</div>
  return <div className="file-results-window file-grid-window" ref={viewport} tabIndex={0} role="region" aria-label="File cards">
    <div className="file-grid-window-content" style={{ height: rows.getTotalSize(), '--file-columns': columns }}>
      {rows.getVirtualItems().map((row) => <div className="file-grid-window-row" key={row.key} data-index={row.index} ref={rows.measureElement} style={{ top: row.start }}>
        {files.slice(row.index * columns, (row.index + 1) * columns).map(card)}
      </div>)}
    </div>
  </div>
}
