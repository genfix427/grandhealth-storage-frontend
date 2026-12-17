import { ChevronLeft, ChevronRight } from 'lucide-react'

export const filePageSizes = [500, 1000, 5000, 10000]
const number = new Intl.NumberFormat('en-US')

export default function FilePagination({ page, pageSize, total, onChange, incomplete = false }) {
  const pageCount = Math.ceil(total / pageSize)
  const start = Math.max(2, Math.min(page - 1, pageCount - 3))
  const end = Math.min(pageCount - 1, Math.max(page + 1, 4))
  const pages = pageCount > 1 ? [
    1,
    ...(start > 2 ? ['start-gap'] : []),
    ...Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => start + index),
    ...(end < pageCount - 1 ? ['end-gap'] : []),
    pageCount,
  ] : [1]
  const first = (page - 1) * pageSize + 1
  const last = Math.min(page * pageSize, total)

  return <div className="file-pagination">
    <p aria-live="polite">{total ? <>Showing {number.format(first)}{last > first && `–${number.format(last)}`} of {number.format(total)}{incomplete && ' loaded'}</> : incomplete ? 'Looking for files…' : '0 files'}</p>
    {total > 0 && <nav className="file-page-buttons" aria-label="File pages">
      <button type="button" disabled={page === 1} onClick={() => onChange(page - 1)} aria-label="Previous file page"><ChevronLeft size={17} /></button>
      {pages.map((entry) => typeof entry === 'number'
        ? <button type="button" key={entry} aria-label={`Page ${entry}`} aria-current={entry === page ? 'page' : undefined} onClick={() => onChange(entry)}>{number.format(entry)}</button>
        : <span key={entry} aria-hidden="true">…</span>)}
      <button type="button" disabled={page >= pageCount} onClick={() => onChange(page + 1)} aria-label="Next file page"><ChevronRight size={17} /></button>
    </nav>}
    <label className="file-page-size">Files per page<select value={pageSize} onChange={(event) => onChange(1, Number(event.target.value))}>
      {filePageSizes.map((size) => <option key={size} value={size}>{number.format(size)}</option>)}
    </select></label>
  </div>
}
