import { lazy, Suspense, useEffect, useState } from 'react'
import { convertWordDocument, openLegacyWordConverter } from '../../utils/legacyWordConverter.js'
import { fetchPreviewBuffer } from '../../utils/previewHelpers.js'
import { PREVIEW_KINDS, PREVIEW_LIMITS } from '../../utils/previewTypes.js'
import { isOleDocument, isZipDocument } from '../../utils/wordFormat.js'
import LegacyWordPreview from './LegacyWordPreview.jsx'
import PreviewLoading from './PreviewLoading.jsx'
import WordPreview from './WordPreview.jsx'

const PdfPreview = lazy(() => import('./PdfPreview.jsx'))

export default function WordLayoutPreview({ url, file, signal, kind, onError, ...viewerProps }) {
  const [documentBytes, setDocumentBytes] = useState(null)
  const [pdfUrl, setPdfUrl] = useState(null)
  const [layoutAttempt, setLayoutAttempt] = useState(0)
  const [showLayout, setShowLayout] = useState(false)
  const [layoutFailed, setLayoutFailed] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()

    fetchPreviewBuffer(url, {
      signal: controller.signal,
      maxBytes: PREVIEW_LIMITS[kind],
      expectedBytes: Number(file.size),
    }).then((bytes) => {
      if (!controller.signal.aborted) setDocumentBytes(bytes)
    }).catch((error) => {
      if (!controller.signal.aborted) onError(error)
    })

    return () => {
      signal?.removeEventListener('abort', abort)
      abort()
    }
  }, [url, signal, kind, file.size, onError])

  useEffect(() => {
    if (!documentBytes || !layoutAttempt) return undefined
    let active = true
    let converter
    let objectUrl

    async function prepareLayout() {
      try {
        const inputFormat = isOleDocument(documentBytes) ? 'doc' : 'docx'
        if (inputFormat === 'docx' && !isZipDocument(documentBytes)) throw new Error('INVALID_WORD_DOCUMENT')
        converter = openLegacyWordConverter({ initializeTimeout: 30_000, conversionTimeout: 30_000 })
        await converter.initialize()
        if (!active) return
        const pdf = await convertWordDocument(converter, documentBytes, inputFormat, 'pdf')
        if (!active) return
        objectUrl = URL.createObjectURL(pdf)
        setPdfUrl(objectUrl)
      } catch {
        if (active) setLayoutFailed(true)
      } finally {
        converter?.destroy()
        converter = undefined
      }
    }

    void prepareLayout()
    return () => {
      active = false
      converter?.destroy()
      converter = undefined
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [documentBytes, layoutAttempt])

  if (!documentBytes) return <PreviewLoading label="Loading Word document…" />
  const BasicPreview = isOleDocument(documentBytes) || (kind === PREVIEW_KINDS.LEGACY_DOC && !isZipDocument(documentBytes))
    ? LegacyWordPreview
    : WordPreview
  const isPreparing = layoutAttempt > 0 && !pdfUrl && !layoutFailed
  const useLayout = showLayout && Boolean(pdfUrl) && !layoutFailed
  const toggleLayout = () => {
    if (isPreparing) {
      setLayoutAttempt(0)
      setShowLayout(false)
    } else if (useLayout) {
      setShowLayout(false)
    } else {
      setShowLayout(true)
      if (!pdfUrl || layoutFailed) {
        setPdfUrl(null)
        setLayoutFailed(false)
        setLayoutAttempt((attempt) => attempt + 1)
      }
    }
  }

  return (
    <div className="word-layout-preview">
      <div className="word-layout-toolbar">
        <span role="status">
          {layoutFailed
            ? 'Full layout unavailable. You can continue reading in Quick preview.'
            : isPreparing
              ? 'Preparing full layout…'
              : useLayout ? 'Document layout' : 'Quick preview'}
        </span>
        <button type="button" onClick={toggleLayout}>
          {isPreparing ? 'Cancel full layout' : useLayout ? 'Show quick preview' : layoutFailed ? 'Retry full layout' : 'Show full layout'}
        </button>
      </div>
      <div className="word-layout-content">
        <Suspense fallback={<PreviewLoading label="Loading Word preview…" />}>
          {useLayout ? (
            <PdfPreview {...viewerProps} url={pdfUrl} file={file} wordLayout onError={() => setLayoutFailed(true)} />
          ) : (
            <BasicPreview {...viewerProps} file={file} documentBytes={documentBytes} />
          )}
        </Suspense>
      </div>
    </div>
  )
}
