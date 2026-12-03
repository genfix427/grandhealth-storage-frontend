import { useEffect, useRef, useState } from 'react'
import { previewErrorMessage } from '../../utils/previewHelpers.js'
import { isOleDocument } from '../../utils/wordFormat.js'
import PreviewLoading from './PreviewLoading.jsx'
import PreviewError from './PreviewError.jsx'

function normalizeLegacyDocError(cause) {
  if (/encrypted/i.test(cause?.message || '')) return new Error('LEGACY_DOC_ENCRYPTED')
  if (cause?.message === 'INVALID_LEGACY_DOC') return cause
  return new Error('LEGACY_DOC_UNSUPPORTED', { cause })
}

export default function LegacyWordPreview({ file, zoom, onDownload, documentBytes }) {
  const containerRef = useRef(null)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true
    const container = containerRef.current

    ;(async () => {
      setStatus('loading')
      setError(null)
      try {
        if (!isOleDocument(documentBytes)) throw new Error('INVALID_LEGACY_DOC')
        const { parseMsDocToHtml, mountMsDoc } = await import('@file-viewer/doc')
        if (!active || !container) return
        const rendered = await parseMsDocToHtml(documentBytes, {
          parseOptions: { maxPictureBytes: 12 * 1024 * 1024 },
          renderOptions: { externalLinkPolicy: 'block', externalResourcePolicy: 'block' },
        })
        if (!active || !container) return
        mountMsDoc(container, rendered)
        setStatus('ready')
      } catch (cause) {
        if (cause?.name !== 'AbortError' && active) {
          setError(normalizeLegacyDocError(cause))
          setStatus('error')
        }
      }
    })()

    return () => {
      active = false
      container?.replaceChildren()
    }
  }, [documentBytes])

  return (
    <div className="legacy-word-preview-scroll">
      {status === 'loading' && <PreviewLoading label="Rendering legacy Word document…" />}
      {status === 'error' && <PreviewError message={previewErrorMessage(error)} onDownload={() => onDownload(file)} />}
      <div
        className="legacy-word-preview"
        ref={containerRef}
        aria-hidden={status !== 'ready'}
        style={{ transform: `scale(${zoom})`, width: `${100 / zoom}%` }}
      />
    </div>
  )
}
