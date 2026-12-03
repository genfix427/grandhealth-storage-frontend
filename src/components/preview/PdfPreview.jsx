import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import PreviewLoading from './PreviewLoading.jsx'

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString()
const pdfOptions = { cMapPacked: true }

function WordPageStack({ count, scrollRef, width, zoom, pageRatio, onPageChange, onError }) {
  const stackRef = useRef(null)
  const [pageRatios, setPageRatios] = useState({})
  const [nearbyPages, setNearbyPages] = useState(() => new Set([0]))
  const pageWidth = width * zoom

  useEffect(() => {
    const viewport = scrollRef.current
    const slots = stackRef.current.children
    if (!viewport || !count) return undefined

    const updateCurrentPage = () => {
      const { scrollTop, clientHeight, scrollHeight } = viewport
      if (scrollTop <= 0) return onPageChange(1)
      if (scrollHeight - clientHeight - scrollTop <= 1) return onPageChange(count)
      const middle = scrollTop + clientHeight / 2
      let first = 0
      let last = count - 1
      while (first < last) {
        const candidate = Math.ceil((first + last) / 2)
        if (slots[candidate].offsetTop <= middle) first = candidate
        else last = candidate - 1
      }
      onPageChange(first + 1)
    }

    const observer = new IntersectionObserver((entries) => {
      setNearbyPages((current) => {
        const next = new Set(current)
        for (const entry of entries) {
          const index = Number(entry.target.dataset.index)
          if (entry.isIntersecting) next.add(index)
          else next.delete(index)
        }
        return next
      })
      updateCurrentPage()
    }, { root: viewport, rootMargin: '100% 0px' })

    for (const slot of slots) observer.observe(slot)
    viewport.addEventListener('scroll', updateCurrentPage, { passive: true })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('scroll', updateCurrentPage)
    }
  }, [count, onPageChange, scrollRef])

  return <div className="word-page-stack" ref={stackRef} style={{ width: Math.ceil(pageWidth) + 24 }}>
    {Array.from({ length: count }, (_, index) => (
      <div className="word-page-slot" key={index} data-index={index} style={{ width: pageWidth, height: Math.ceil(pageWidth / (pageRatios[index] ?? pageRatio)) }}>
        {nearbyPages.has(index) && (
          <Page
            pageNumber={index + 1}
            width={width}
            scale={zoom}
            renderAnnotationLayer={false}
            renderTextLayer
            onLoadSuccess={(pdfPage) => {
              const viewport = pdfPage.getViewport({ scale: 1 })
              const ratio = viewport.width / viewport.height
              setPageRatios((current) => current[index] === ratio ? current : { ...current, [index]: ratio })
            }}
            onLoadError={onError}
            onRenderError={onError}
            loading={null}
          />
        )}
      </div>
    ))}
  </div>
}

export default function PdfPreview({ url, file, zoom, fitMode, onFit, onError, wordLayout = false }) {
  const stageRef = useRef(null)
  const scrollRef = useRef(null)
  const [pdf, setPdf] = useState(null)
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(1)
  const [bounds, setBounds] = useState({ width: 760, height: 900 })
  const [pageMetrics, setPageMetrics] = useState({ width: 612, ratio: 612 / 792 })
  const [pdfFit, setPdfFit] = useState('page')
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState(0)

  useEffect(() => {
    const node = wordLayout ? scrollRef.current : stageRef.current
    if (!node) return undefined
    const update = () => setBounds({
      width: Math.max(280, node.clientWidth - (wordLayout ? 24 : 48)),
      height: Math.max(320, node.clientHeight - (wordLayout ? 32 : 93)),
    })
    update()
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [wordLayout])

  const metricsPage = wordLayout ? 1 : page
  useEffect(() => {
    if (!pdf) return undefined
    let active = true
    pdf.getPage(metricsPage).then((pdfPage) => {
      if (!active) return
      const viewport = pdfPage.getViewport({ scale: 1 })
      setPageMetrics({ width: viewport.width, ratio: viewport.width / viewport.height })
    }).catch(() => {})
    return () => { active = false }
  }, [pdf, metricsPage])

  useEffect(() => {
    if (!pdf || !search.trim()) return undefined
    let active = true
    pdf.getPage(page).then((pdfPage) => pdfPage.getTextContent()).then((content) => {
      if (!active) return
      const haystack = content.items.map((item) => item.str).join(' ').toLowerCase()
      const needle = search.trim().toLowerCase()
      setMatches(needle ? haystack.split(needle).length - 1 : 0)
    }).catch(() => active && setMatches(0))
    return () => { active = false }
  }, [pdf, page, search])

  const fitWidth = Math.min(960, bounds.width)
  const fitPage = Math.min(fitWidth, bounds.height * pageMetrics.ratio)
  const renderWidth = fitMode ? (pdfFit === 'width' ? fitWidth : fitPage) : pageMetrics.width
  const chooseFit = (mode) => {
    setPdfFit(mode)
    onFit()
  }

  return <div className={wordLayout ? 'pdf-preview word-pdf-preview' : 'pdf-preview'} ref={stageRef}>
    <div className="pdf-subtoolbar">
      {wordLayout ? (
        <span className="word-page-count">{pages ? `Page ${page} of ${pages}` : 'Page —'}</span>
      ) : (
        <>
          <button disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))} aria-label="Previous PDF page"><ChevronLeft size={17} /></button>
          <label><input type="number" min="1" max={pages || 1} value={page} onChange={(event) => setPage(Math.min(pages || 1, Math.max(1, Number(event.target.value) || 1)))} aria-label="PDF page" /><span>of {pages || '—'}</span></label>
          <button disabled={!pages || page >= pages} onClick={() => setPage((value) => Math.min(pages, value + 1))} aria-label="Next PDF page"><ChevronRight size={17} /></button>
        </>
      )}
      <div className="pdf-fit-options" aria-label="PDF fit mode">
        <button className={fitMode && pdfFit === 'width' ? 'active' : ''} onClick={() => chooseFit('width')}>Fit width</button>
        <button className={fitMode && pdfFit === 'page' ? 'active' : ''} onClick={() => chooseFit('page')}>Fit page</button>
      </div>
      <label className="pdf-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search this page" /><span>{search ? `${matches} found` : ''}</span></label>
    </div>
    <div
      className={wordLayout ? 'pdf-page-scroll word-pdf-scroll' : 'pdf-page-scroll'}
      ref={scrollRef}
      role={wordLayout ? 'region' : undefined}
      aria-label={wordLayout ? 'Word document pages' : undefined}
      tabIndex={wordLayout ? 0 : undefined}
    >
      <Document file={url} loading={<PreviewLoading label={wordLayout ? 'Loading Word pages…' : 'Loading PDF…'} />} onLoadSuccess={(document) => { setPdf(document); setPages(document.numPages); setPage(1) }} onLoadError={onError} options={pdfOptions}>
        {wordLayout ? (
          <WordPageStack count={pages} scrollRef={scrollRef} width={renderWidth} zoom={zoom} pageRatio={pageMetrics.ratio} onPageChange={setPage} onError={onError} />
        ) : (
          <Page pageNumber={page} width={renderWidth} scale={zoom} renderAnnotationLayer renderTextLayer loading={<PreviewLoading label={`Rendering page ${page}…`} />} />
        )}
      </Document>
    </div>
    <span className="preview-sr-status" aria-live="polite">{file.name}, page {page} of {pages || 0}</span>
  </div>
}
