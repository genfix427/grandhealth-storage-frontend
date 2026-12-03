export function isInteractiveTarget(target) {
  return target instanceof HTMLElement && Boolean(target.closest('input, textarea, select, button, [contenteditable="true"], audio, video'))
}

export async function fetchPreviewContent(url, { signal, maxBytes, expectedBytes } = {}) {
  if (maxBytes && expectedBytes > maxBytes) throw new Error('FILE_TOO_LARGE')
  const deadline = AbortSignal.timeout(60_000)
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
  let response
  try { response = await fetch(url, { signal: requestSignal, credentials: 'omit', cache: 'no-store' }) }
  catch (error) {
    if (error?.name === 'TimeoutError') throw new Error('PREVIEW_TIMEOUT', { cause: error })
    if (error?.name === 'AbortError') throw error
    throw new Error('PREVIEW_NETWORK_OR_CORS', { cause: error })
  }
  if (!response.ok) {
    if ([401, 403].includes(response.status)) throw new Error('PREVIEW_URL_EXPIRED')
    if (response.status === 404) throw new Error('PREVIEW_NOT_FOUND')
    throw new Error('PREVIEW_FETCH_FAILED')
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (maxBytes && contentLength && contentLength > maxBytes) throw new Error('FILE_TOO_LARGE')
  let buffer
  try {
    buffer = await response.arrayBuffer()
  } catch (error) {
    if (error?.name === 'TimeoutError' || (deadline.aborted && requestSignal.reason === deadline.reason)) {
      throw new Error('PREVIEW_TIMEOUT', { cause: error })
    }
    throw error
  }
  if (maxBytes && buffer.byteLength > maxBytes) throw new Error('FILE_TOO_LARGE')
  return { buffer, etag: response.headers.get('etag') }
}

export async function fetchPreviewBuffer(url, options) {
  const { buffer } = await fetchPreviewContent(url, options)
  return buffer
}

export function previewErrorMessage(error) {
  if (error?.status === 401) return 'Your session expired. Sign in again before requesting a preview.'
  if (error?.status === 403) return 'You do not have permission to preview this file.'
  if (error?.status === 404) return 'This file could not be found in storage.'
  if (error?.status >= 500) return 'The storage service could not generate a preview link. Try again after the backend issue is resolved.'
  const code = error?.message
  return ({
    FILE_TOO_LARGE: 'This file is too large for a safe browser preview. Download the original file instead.',
    PREVIEW_NETWORK_OR_CORS: 'The preview could not reach private storage. Check your connection and the S3 GET/HEAD CORS configuration.',
    PREVIEW_URL_EXPIRED: 'The secure preview link expired or access was denied. Request a fresh preview and try again.',
    PREVIEW_NOT_FOUND: 'This file could not be found in storage.',
    PREVIEW_FETCH_FAILED: 'The file could not be loaded for preview.',
    PREVIEW_TIMEOUT: 'The file took too long to load from storage. Try opening it again.',
    INVALID_LEGACY_DOC: 'This file does not contain a valid Word 97–2003 document. It may have the wrong extension or be damaged.',
    LEGACY_DOC_ENCRYPTED: 'Password-protected legacy Word documents cannot be previewed. Download the original and open it in Microsoft Word.',
    LEGACY_DOC_UNSUPPORTED: 'This legacy Word document uses content the browser renderer could not read. Download the original to open it in Microsoft Word.',
    LEGACY_EDIT_ISOLATION_REQUIRED: 'Legacy Word conversion requires cross-origin isolation on this page.',
    LEGACY_EDIT_RUNTIME_UNAVAILABLE: 'The legacy Word conversion engine could not finish loading. Reopen the editor to try again.',
    LEGACY_EDIT_ENCRYPTED: 'This Word file is password-protected. Open it in Word to unlock and edit it.',
    LEGACY_EDIT_RECOVERY_FAILED: 'Both Word readers were unable to recover editable content from this file. You can open the original in desktop Word.',
    UNSUPPORTED_CODEC: 'Your browser cannot play this media codec. Download the original file or use a compatible player.',
  })[code] || 'This file could not be rendered. It may be corrupted or use an unsupported format.'
}

export function columnLabel(index) {
  let value = index + 1
  let label = ''
  while (value > 0) { value -= 1; label = String.fromCharCode(65 + (value % 26)) + label; value = Math.floor(value / 26) }
  return label
}
