/* global __WORD_CONVERTER_DIRECTORY__ */
import { isOleDocument, isZipDocument } from './wordFormat.js'

export function openLegacyWordConverter({ initializeTimeout = 150_000, conversionTimeout } = {}) {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw new Error('LEGACY_EDIT_ISOLATION_REQUIRED')
  }

  const baseUrl = new URL(
    `${import.meta.env.BASE_URL}${__WORD_CONVERTER_DIRECTORY__}`,
    window.location.origin,
  ).href
  const worker = new Worker(`${baseUrl}browser.worker.global.js`)
  let nextId = 0
  let cancelRequest

  // The pinned worker's shutdown can stall inside LibreOffice. Terminating the
  // dedicated worker also releases its nested workers and document memory.
  function request(type, payload, timeout, transfer = []) {
    return new Promise((resolve, reject) => {
      const id = ++nextId
      const finish = (error, result) => {
        clearTimeout(timer)
        worker.removeEventListener('message', receive)
        worker.removeEventListener('error', fail)
        cancelRequest = undefined
        if (error) reject(error)
        else resolve(result)
      }
      const receive = ({ data }) => {
        if (data.id !== id) return
        if (data.type === 'error') finish(new Error(data.error))
        if (data.type === 'ready' || data.type === 'result') finish(null, data.data)
      }
      const failureCode = type === 'init' ? 'LEGACY_EDIT_RUNTIME_UNAVAILABLE' : 'LEGACY_EDIT_CONVERSION_FAILED'
      const fail = () => finish(new Error(failureCode))
      const timer = setTimeout(fail, timeout)
      cancelRequest = () => finish(new DOMException('Editor closed', 'AbortError'))
      worker.addEventListener('message', receive)
      worker.addEventListener('error', fail)
      try {
        worker.postMessage({ id, type, ...payload }, transfer)
      } catch (error) {
        finish(error)
      }
    })
  }

  return {
    initialize() {
      return request('init', {
        sofficeJs: `${baseUrl}soffice.js`,
        sofficeWasm: `${baseUrl}soffice.wasm`,
        sofficeData: `${baseUrl}soffice.data`,
        sofficeWorkerJs: `${baseUrl}soffice.worker.js`,
      }, initializeTimeout)
    },
    convert(buffer, { inputFormat, outputFormat }) {
      const bytes = new Uint8Array(buffer.slice(0))
      const timeout = conversionTimeout ?? (outputFormat === 'docx' ? 45_000 : 90_000)
      return request('convert', { inputData: bytes, inputExt: inputFormat, outputFormat }, timeout, [bytes.buffer])
    },
    destroy() {
      cancelRequest?.()
      worker.terminate()
    },
  }
}

export async function convertWordDocument(converter, buffer, inputFormat, outputFormat) {
  const bytes = await converter.convert(buffer, { inputFormat, outputFormat })
  const format = wordOutputFormats[outputFormat]
  const blob = new Blob([bytes], { type: format.type })
  const isExpectedFormat = format.matches(await blob.slice(0, 8).arrayBuffer())
  if (!isExpectedFormat) throw new Error('LEGACY_EDIT_INVALID_EXPORT')
  return blob
}

const wordOutputFormats = {
  doc: { type: 'application/msword', matches: isOleDocument },
  docx: {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    matches: isZipDocument,
  },
  pdf: {
    type: 'application/pdf',
    matches: (signature) => new TextDecoder().decode(signature).startsWith('%PDF-'),
  },
}
