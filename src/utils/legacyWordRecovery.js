import DOMPurify from 'dompurify'

const RASTER_IMAGE = /^data:image\/(?:png|jpeg|gif|bmp|webp);base64,[a-z\d+/=]+$/i
const WORD_STYLES = [
  'background-color', 'color', 'font-family', 'font-size', 'font-style', 'font-weight',
  'height', 'text-align', 'text-decoration', 'text-decoration-line', 'vertical-align', 'width',
]

export function sanitizeRecoveredWordHtml(html) {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_TAGS: [
      'article', 'section', 'div', 'p', 'span', 'br', 'hr', 'b', 'strong', 'i', 'em', 'u', 's',
      'sub', 'sup', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'img',
    ],
    ALLOWED_ATTR: ['style', 'dir', 'colspan', 'rowspan', 'start', 'src', 'alt', 'width', 'height'],
  })

  for (const image of fragment.querySelectorAll('img')) {
    if (!RASTER_IMAGE.test(image.getAttribute('src') || '')) image.remove()
  }
  for (const element of fragment.querySelectorAll('[style]')) {
    const styles = WORD_STYLES.map((name) => [name, element.style.getPropertyValue(name)])
    element.removeAttribute('style')
    for (const [name, value] of styles) {
      if (value && !/url\s*\(|var\s*\(/i.test(value)) element.style.setProperty(name, value)
    }
  }
  if (!fragment.textContent.trim() && !fragment.querySelector('img')) {
    throw new Error('LEGACY_EDIT_RECOVERY_FAILED')
  }
  const template = document.createElement('template')
  template.content.append(fragment)
  return template.innerHTML
}

export async function recoverLegacyWordHtml(buffer, signal) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./legacyWordReader.worker.js', import.meta.url), { type: 'module' })
  const html = await new Promise((resolve, reject) => {
    const finish = (error, content) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      worker.terminate()
      if (error) reject(error)
      else resolve(content)
    }
    const failed = () => finish(new Error('LEGACY_EDIT_RECOVERY_FAILED'))
    const abort = () => finish(signal.reason)
    const timeout = setTimeout(failed, 30_000)
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = failed
    worker.onmessage = ({ data }) => finish(data.error ? new Error(data.error) : null, data.html)
    try {
      worker.postMessage(buffer, [buffer])
    } catch {
      failed()
    }
  })
  return sanitizeRecoveredWordHtml(html)
}
