import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, FileText, Search } from 'lucide-react'
import { DocxScrollViewer } from '@silurus/ooxml/docx'
import { chartEx } from '@silurus/ooxml/chart-ex'
import { tiff } from '@silurus/ooxml/tiff'
import { downloadBlob } from '../../utils/fileEditing.js'
import { convertWordDocument, openLegacyWordConverter } from '../../utils/legacyWordConverter.js'
import { fetchPreviewBuffer } from '../../utils/previewHelpers.js'
import { PREVIEW_KINDS, PREVIEW_LIMITS } from '../../utils/previewTypes.js'
import { isOleDocument, isZipDocument } from '../../utils/wordFormat.js'
import PreviewLoading from './PreviewLoading.jsx'
import PreviewError from './PreviewError.jsx'

const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const noPages = { index: 0, total: 0, complete: false }

export default function WordDocumentViewer({ url, file, signal, kind, onError, onDownload, onEdit, zoom, fitMode, onFit }) {
  const [docx, setDocx] = useState(null)
  const [converting, setConverting] = useState(false)
  const [failure, setFailure] = useState(null)
  const [legacyPreview, setLegacyPreview] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [pages, setPages] = useState(noPages)
  const [fit, setFit] = useState('width')
  const [partial, setPartial] = useState(false)
  const [search, setSearch] = useState('')
  const [matches, setMatches] = useState(null)
  const viewport = useRef(null)
  const viewer = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    const request = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
    let converter
    let encrypted = false
    const release = () => { converter?.destroy(); converter = undefined }
    request.addEventListener('abort', release, { once: true })

    async function readLegacyPreview(bytes) {
      try {
        const { recoverLegacyWordPreview } = await import('../../utils/legacyWordRecovery.js')
        const html = await recoverLegacyWordPreview(bytes, request)
        if (!request.aborted) setLegacyPreview({ status: 'ready', html })
      } catch (error) {
        if (request.aborted) return
        setLegacyPreview({ status: 'failed' })
        if (error?.message === 'LEGACY_EDIT_ENCRYPTED') {
          encrypted = true
          release()
          setFailure('LEGACY_EDIT_ENCRYPTED')
        }
      }
    }

    async function prepareDocx() {
      let bytes
      try {
        bytes = await fetchPreviewBuffer(url, { signal: request, maxBytes: PREVIEW_LIMITS[kind], expectedBytes: Number(file.size) })
        request.throwIfAborted()
        if (!isOleDocument(bytes) && !isZipDocument(bytes)) throw new Error('INVALID_LEGACY_DOC')
      } catch (error) {
        if (!request.aborted) onError(error)
        return
      }
      try {
        if (isOleDocument(bytes)) {
          setConverting(true)
          setLegacyPreview({ status: 'loading' })
          void readLegacyPreview(bytes)
          converter = openLegacyWordConverter({ initializeTimeout: 90_000, conversionTimeout: 45_000 })
          await converter.initialize()
          request.throwIfAborted()
          bytes = await (await convertWordDocument(converter, bytes, 'doc', 'docx')).arrayBuffer()
        }
        request.throwIfAborted()
        setDocx(bytes)
      } catch (error) {
        if (!request.aborted && !encrypted) {
          setFailure(error?.message === 'LEGACY_EDIT_ISOLATION_REQUIRED' ? error.message : 'LEGACY_DOC_CONVERSION_FAILED')
        }
      } finally {
        release()
      }
    }
    void prepareDocx()
    return () => { controller.abort(); request.removeEventListener('abort', release) }
  }, [url, signal, kind, file.size, onError, attempt])

  useEffect(() => {
    if (!docx) return undefined
    let active = true
    let scrollViewer
    const stopOnError = () => { if (active) setFailure('DOCX_RENDER_FAILED') }
    try {
      scrollViewer = new DocxScrollViewer(viewport.current, {
        mode: 'worker', progressiveLayout: true, workerTimeoutMs: 30_000,
        enableTextSelection: true, enableHyperlinks: false,
        chartEx, tiff, overscan: 1, gap: 16, paddingTop: 16, paddingBottom: 24,
        background: '#0e1523',
        onVisiblePageChange: (index, total, complete) => { if (active) setPages({ index, total, complete }) },
        onPartFailure: () => { if (active) setPartial(true) },
        onError: stopOnError,
      })
      viewer.current = scrollViewer
      scrollViewer.load(docx).then(() => {
        if (active && scrollViewer.pageCount > 0) {
          setPages({ index: scrollViewer.topVisiblePage, total: scrollViewer.pageCount, complete: scrollViewer.layoutComplete })
        }
      }).catch(stopOnError)
    } catch {
      stopOnError()
    }
    return () => {
      active = false
      scrollViewer?.destroy()
      viewer.current = null
    }
  }, [docx])

  const ready = pages.total > 0
  const showPages = ready && !failure
  const showLegacy = !showPages && legacyPreview?.status === 'ready'
  const showError = failure && !showLegacy && legacyPreview?.status !== 'loading'
  const canUploadRevision = failure && onEdit && kind === PREVIEW_KINDS.LEGACY_DOC
  const errorMessage = {
    DOCX_RENDER_FAILED: 'The DOCX could not be displayed. Retry the preview or open the file in Microsoft Word.',
    LEGACY_EDIT_ENCRYPTED: 'This Word document is password-protected. Open it in Microsoft Word and enter its password.',
    LEGACY_EDIT_ISOLATION_REQUIRED: 'This page is missing the cross-origin isolation headers needed for DOC conversion, and the reading view could not open this file.',
    LEGACY_DOC_CONVERSION_FAILED: 'Both browser readers could not open this legacy Word file. Download it and save a DOCX revision in Microsoft Word.',
  }[failure]
  useEffect(() => {
    if (!ready || !viewer.current) return
    if (!fitMode) viewer.current.setScale(zoom)
    else if (fit === 'page') viewer.current.fitPage()
    else viewer.current.fitWidth()
  }, [fit, fitMode, ready, zoom])

  const retry = () => {
    setDocx(null)
    setConverting(false)
    setPages(noPages)
    setPartial(false)
    setFailure(null)
    setLegacyPreview(null)
    setMatches(null)
    setAttempt((value) => value + 1)
  }
  const chooseFit = (value) => { setFit(value); onFit() }
  const downloadDocx = () => downloadBlob(new Blob([docx], { type: docxType }), file.name.replace(/\.doc$/i, '.docx'))
  const find = async (event) => {
    event.preventDefault()
    if (!search.trim() || !viewer.current) return
    try { setMatches((await viewer.current.findText(search.trim())).length) } catch { setMatches(null) }
  }

  return <section className="docx-document-preview" aria-label="Word document preview">
    <header className="docx-preview-controls">
      <span className="docx-preview-format"><FileText size={16} />{showLegacy ? 'Word reading view' : kind === PREVIEW_KINDS.LEGACY_DOC && !docx ? 'Word preview' : 'DOCX preview'}</span>
      {showPages && <>
        <div className="word-page-navigation">
          <button type="button" disabled={!pages.index} onClick={() => viewer.current?.scrollToPage(pages.index - 1)} aria-label="Previous Word page"><ChevronLeft size={16} /></button>
          <span role="status">Page {pages.index + 1} of {pages.total}{pages.complete ? '' : '…'}</span>
          <button type="button" disabled={pages.index + 1 >= pages.total} onClick={() => viewer.current?.scrollToPage(pages.index + 1)} aria-label="Next Word page"><ChevronRight size={16} /></button>
        </div>
        <div className="docx-preview-fit" aria-label="Page fit">
          <button type="button" aria-pressed={fitMode && fit === 'width'} onClick={() => chooseFit('width')}>Fit width</button>
          <button type="button" aria-pressed={fitMode && fit === 'page'} onClick={() => chooseFit('page')}>Fit page</button>
        </div>
        <form className="docx-preview-search" onSubmit={find}>
          <button type="submit" aria-label="Find in document"><Search size={16} /></button>
          <input aria-label="Search document" placeholder="Find in document" value={search} onChange={(event) => {
            setSearch(event.target.value)
            setMatches(null)
            viewer.current?.clearFind()
          }} />
          {matches !== null && <span role="status">{matches} found</span>}
        </form>
      </>}
      {showLegacy && <span role="status">{failure ? 'Full layout unavailable. Some formatting or graphics may differ.' : 'Preparing the full DOCX layout…'}</span>}
      {kind === PREVIEW_KINDS.LEGACY_DOC && (docx || canUploadRevision) && <div className="docx-preview-actions">
        {docx && <button type="button" onClick={downloadDocx}><Download size={15} />Download DOCX</button>}
        {canUploadRevision && <button type="button" onClick={onEdit}>Upload DOCX revision</button>}
      </div>}
      {partial && showPages && <p className="docx-preview-notice" role="status">Some elements could not be displayed. Open the document in Word to review them.</p>}
    </header>
    <div className="docx-preview-stage">
      <div className="docx-preview-pages" ref={viewport} aria-label="Word document pages" aria-hidden={!showPages} inert={!showPages} />
      {showLegacy && <div className="legacy-word-reading-view" role="region" aria-label="Recovered Word content" tabIndex={0}>
        <article style={{ zoom }} dangerouslySetInnerHTML={{ __html: legacyPreview.html }} />
      </div>}
      {showError && <PreviewError message={errorMessage} onRetry={failure === 'LEGACY_EDIT_ENCRYPTED' ? null : retry} onDownload={() => onDownload(file)} />}
      {!showPages && !showLegacy && !showError && <PreviewLoading label={
        failure ? 'Trying to recover the Word content…' : converting && !docx ? 'Opening the legacy Word document…' : 'Opening DOCX pages…'
      } />}
    </div>
  </section>
}
