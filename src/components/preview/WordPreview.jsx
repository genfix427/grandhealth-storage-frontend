import { useEffect, useRef, useState } from 'react'
import { previewErrorMessage } from '../../utils/previewHelpers.js'
import PreviewLoading from './PreviewLoading.jsx'
import PreviewError from './PreviewError.jsx'

export default function WordPreview({ file, zoom, onDownload, documentBytes }) {
  const containerRef = useRef(null)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState(null)
  useEffect(() => {
    let active = true
    const container = containerRef.current
    ;(async () => {
      setStatus('loading')
      try {
        const [docx, { default: DOMPurify }] = await Promise.all([
          import('docx-preview'), import('dompurify'),
        ])
        if (!active) return
        const detachedBody = document.createElement('div')
        const detachedStyles = document.createElement('div')
        await docx.renderAsync(documentBytes, detachedBody, detachedStyles, { inWrapper: true, breakPages: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true, renderAltChunks: false, useBase64URL: true, experimental: false })
        if (!active || !container) return
        const safeBody = DOMPurify.sanitize(detachedBody.innerHTML, { FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'button'], ALLOW_UNKNOWN_PROTOCOLS: false })
        const style = document.createElement('style')
        style.textContent = detachedStyles.textContent || ''
        container.replaceChildren(style)
        const content = document.createElement('div')
        content.innerHTML = safeBody
        container.appendChild(content)
        setStatus('ready')
      } catch (cause) { if (cause?.name !== 'AbortError' && active) { setError(cause); setStatus('error') } }
    })()
    return () => { active = false; container?.replaceChildren() }
  }, [documentBytes])
  return <div className="word-preview-scroll">{status === 'loading' && <PreviewLoading label="Rendering Word document…" />}{status === 'error' && <PreviewError message={previewErrorMessage(error)} onDownload={() => onDownload(file)} />}<div className="word-preview" ref={containerRef} style={{ transform: `scale(${zoom})`, width: `${100 / zoom}%` }} /></div>
}
