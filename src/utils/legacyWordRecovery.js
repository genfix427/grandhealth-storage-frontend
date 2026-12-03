import DOMPurify from 'dompurify'
import { WORD_RASTER_IMAGE } from './wordEditorContent.js'

const VECTOR_IMAGE = /^data:image\/svg\+xml;base64,[a-z\d+/=]+$/i
const WORD_STYLES = [
  'background-color', 'color', 'font-family', 'font-size', 'font-style', 'font-weight',
  'height', 'text-align', 'text-decoration', 'text-decoration-line', 'vertical-align', 'width',
]

function recoveredWordFragment(html, allowVectorImages = false) {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_TAGS: [
      'article', 'section', 'div', 'p', 'span', 'br', 'hr', 'b', 'strong', 'i', 'em', 'u', 's',
      'sub', 'sup', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote',
      'table', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'img',
    ],
    ALLOWED_ATTR: ['style', 'dir', 'colspan', 'rowspan', 'start', 'src', 'alt', 'width', 'height'],
  })

  for (const image of fragment.querySelectorAll('img')) {
    const source = image.getAttribute('src') || ''
    if (!WORD_RASTER_IMAGE.test(source) && !(allowVectorImages && VECTOR_IMAGE.test(source))) image.remove()
  }
  for (const element of fragment.querySelectorAll('[style]')) {
    const styles = WORD_STYLES.map((name) => [name, element.style.getPropertyValue(name)])
    element.removeAttribute('style')
    for (const [name, value] of styles) {
      if (value && !/url\s*\(|var\s*\(/i.test(value)) element.style.setProperty(name, value)
    }
  }
  for (const table of fragment.querySelectorAll('table')) preserveTableWidths(table)
  return fragment
}

function preserveTableWidths(table) {
  const widths = Array.from(table.querySelectorAll(':scope > colgroup > col'), (column) => {
    const width = column.style.width
    return /^\d+(?:\.\d+)?px$/.test(width) ? Math.min(3000, Math.round(parseFloat(width))) : 0
  })
  if (!widths.some(Boolean)) return

  const occupiedUntil = []
  for (const [rowIndex, row] of Array.from(table.rows).entries()) {
    let column = 0
    for (const cell of row.cells) {
      while (occupiedUntil[column] > rowIndex) column += 1
      const endColumn = column + cell.colSpan
      const cellWidths = widths.slice(column, endColumn)
      if (cellWidths.length === cell.colSpan && cellWidths.some(Boolean)) {
        cell.setAttribute('colwidth', cellWidths.join(','))
      }
      if (cell.rowSpan > 1) {
        for (let index = column; index < endColumn; index += 1) occupiedUntil[index] = rowIndex + cell.rowSpan
      }
      column = endColumn
    }
  }
}

function serializeRecoveredWord(fragment) {
  if (!fragment.textContent.trim() && !fragment.querySelector('img')) {
    throw new Error('LEGACY_EDIT_RECOVERY_FAILED')
  }
  const template = document.createElement('template')
  template.content.append(fragment)
  return template.innerHTML
}

export function sanitizeRecoveredWordHtml(html) {
  return serializeRecoveredWord(recoveredWordFragment(html))
}

async function rasterizeRecoveredImage(image, signal) {
  // Load the SVG only as an image, where scripts and external resources are disabled.
  // Hand the editor raster bytes so its Word exporter can embed the graphic.
  const source = new Image()
  const timeout = AbortSignal.timeout(5000)
  const decodeSignal = AbortSignal.any([signal, timeout])
  let rejectDecode
  const abort = () => rejectDecode(decodeSignal.reason)
  try {
    source.src = image.getAttribute('src')
    const cancelled = new Promise((_, reject) => { rejectDecode = reject })
    decodeSignal.addEventListener('abort', abort, { once: true })
    decodeSignal.throwIfAborted()
    await Promise.race([source.decode(), cancelled])
    const scale = Math.min(1, 2000 / Math.max(source.naturalWidth, source.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height)
    image.setAttribute('src', canvas.toDataURL('image/png'))
  } catch {
    image.remove()
    signal.throwIfAborted()
  } finally {
    decodeSignal.removeEventListener('abort', abort)
    source.removeAttribute('src')
  }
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
  const fragment = recoveredWordFragment(html, true)
  for (const image of fragment.querySelectorAll('img')) {
    signal.throwIfAborted()
    if (VECTOR_IMAGE.test(image.getAttribute('src'))) await rasterizeRecoveredImage(image, signal)
  }
  return serializeRecoveredWord(fragment)
}
