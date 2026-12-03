import { parseMsDoc, renderMsDoc } from '@file-viewer/doc'

self.onmessage = ({ data }) => {
  try {
    const parsed = parseMsDoc(data, { maxPictureBytes: 12 * 1024 * 1024 })
    if (parsed.meta.fib.fEncrypted) {
      self.postMessage({ error: 'LEGACY_EDIT_ENCRYPTED' })
      return
    }
    const { html, css, layoutPages } = renderMsDoc(parsed, {
      reviewMode: 'final',
      externalLinkPolicy: 'block',
      externalResourcePolicy: 'block',
    })
    self.postMessage({ html, css, layoutPages: layoutPages?.map(({ width, height }) => ({ width, height })) })
  } catch (error) {
    const encrypted = /encrypt|password/i.test(error?.message || '')
    self.postMessage({ error: encrypted ? 'LEGACY_EDIT_ENCRYPTED' : 'LEGACY_EDIT_RECOVERY_FAILED' })
  }
}
