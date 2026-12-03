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
  const [showBasic, setShowBasic] = useState(false)
  const [layoutUnavailable, setLayoutUnavailable] = useState(false)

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
    if (!documentBytes) return undefined
    let active = true
    let converter
    let objectUrl

    async function prepareLayout() {
      try {
        const inputFormat = isOleDocument(documentBytes) ? 'doc' : 'docx'
        if (inputFormat === 'docx' && !isZipDocument(documentBytes)) throw new Error('INVALID_WORD_DOCUMENT')
        converter = openLegacyWordConverter()
        await converter.initialize()
        if (!active) return
        const pdf = await convertWordDocument(converter, documentBytes, inputFormat, 'pdf')
        if (!active) return
        objectUrl = URL.createObjectURL(pdf)
        setPdfUrl(objectUrl)
      } catch {
        if (active) setLayoutUnavailable(true)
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
  }, [documentBytes])

  if (!documentBytes) return <PreviewLoading label="Loading Word document…" />
  const BasicPreview = isOleDocument(documentBytes) || (kind === PREVIEW_KINDS.LEGACY_DOC && !isZipDocument(documentBytes))
    ? LegacyWordPreview
    : WordPreview
  const useBasic = showBasic || layoutUnavailable
  const isPreparing = !pdfUrl && !layoutUnavailable

  return (
    <div className="word-layout-preview">
      <div className="word-layout-toolbar">
        <span role="status">
          {layoutUnavailable
            ? 'Basic preview. Some images, tables, or charts may be missing.'
            : isPreparing
              ? 'Preparing document layout…'
              : useBasic ? 'Basic preview' : 'Document layout'}
        </span>
        {!layoutUnavailable && (!showBasic || pdfUrl) && (
          <button type="button" onClick={() => setShowBasic((value) => !value)}>
            {useBasic ? 'Show document layout' : 'Show basic preview'}
          </button>
        )}
      </div>
      <div className="word-layout-content">
        <Suspense fallback={<PreviewLoading label="Loading Word preview…" />}>
          {useBasic ? (
            <BasicPreview {...viewerProps} file={file} documentBytes={documentBytes} />
          ) : pdfUrl ? (
            <PdfPreview {...viewerProps} url={pdfUrl} file={file} wordLayout onError={() => setLayoutUnavailable(true)} />
          ) : (
            <PreviewLoading label="Rendering Word pages. The first preview may take a minute." />
          )}
        </Suspense>
      </div>
    </div>
  )
}
