import { ApiError } from './apiClient.js'
import { isFileInFolder } from '../utils/validators.js'

const conflictMessage = 'The file changed in cloud storage. Download your edits, then reopen the latest file before saving again.'

export async function putPresignedFile(url, data, { signal, ifMatch, fetchImpl = fetch } = {}) {
  let response
  try {
    response = await fetchImpl(url, {
      method: 'PUT',
      signal,
      credentials: 'omit',
      headers: { 'Content-Type': 'application/octet-stream', ...(ifMatch ? { 'If-Match': ifMatch } : {}) },
      body: data,
    })
  } catch (cause) {
    if (cause?.name === 'AbortError') throw cause
    throw new ApiError('Unable to upload the edited file. Check your connection.', { code: 'NETWORK_ERROR' })
  }
  if ([404, 409, 412].includes(response.status)) {
    throw new ApiError(conflictMessage, { status: response.status, code: 'REPLACEMENT_CONFLICT' })
  }
  if (!response.ok) throw new ApiError('The edited file could not be saved to secure storage.', { status: response.status, code: 'S3_UPLOAD_FAILED' })
  return { etag: response.headers.get('etag') }
}

export function createFilesApi(apiRequest, putImpl = putPresignedFile) {
  return {
    list({ folder = '', cursor, signal } = {}) {
      const params = new URLSearchParams()
      if (folder) params.set('folder', folder)
      if (cursor) params.set('cursor', cursor)
      const query = params.toString()
      return apiRequest(`/files${query ? `?${query}` : ''}`, { signal })
    },
    createUploadUrl(payload, signal) {
      return apiRequest('/files/upload-url', { method: 'POST', body: payload, signal })
    },
    createDownloadUrl(key, signal) {
      return apiRequest('/files/download-url', { method: 'POST', body: { key }, signal })
    },
    createPreviewUrl(key, signal) {
      return apiRequest('/files/download-url', { method: 'POST', body: { key }, signal })
    },
    async copyFile(key, folder, signal) {
      const copied = await apiRequest('/files/copy', { method: 'POST', body: { key, folder }, signal })
      if (!isFileInFolder(copied?.key, folder) || copied.key === key) {
        throw new ApiError('Storage did not confirm a copy in the selected folder.', { code: 'INVALID_COPY_DESTINATION' })
      }
      return copied
    },
    async replaceFile({ key, filename, folder = '', data, signal, expectedETag }) {
      if (typeof key !== 'string' || !key) {
        throw new ApiError('The existing file key is missing. Reopen the file and try again.', { code: 'MISSING_REPLACEMENT_KEY' })
      }
      const upload = await apiRequest('/files/upload-url', {
        method: 'POST',
        body: { filename, folder, size: data.size, replaceKey: key, ...(expectedETag ? { expectedETag } : {}) },
        signal,
      })
      if (!upload?.url || !upload?.key) throw new ApiError('The server did not return a valid upload destination.', { code: 'INVALID_UPLOAD_RESPONSE' })
      if (upload.key !== key) {
        throw new ApiError('The storage API issued a new file key. The cloud save requires the server to support replacing the original file.', { code: 'REPLACEMENT_KEY_MISMATCH' })
      }
      if (typeof upload.ifMatch !== 'string' || !/^"[^"\s]+"$/u.test(upload.ifMatch)) {
        throw new ApiError('The storage API did not provide a version check for this replacement.', { code: 'REPLACEMENT_VERSION_MISSING' })
      }
      if (expectedETag && expectedETag !== upload.ifMatch) {
        throw new ApiError(conflictMessage, { status: 409, code: 'REPLACEMENT_CONFLICT' })
      }
      const result = await putImpl(upload.url, data, { signal, ifMatch: upload.ifMatch })
      return { key, filename, size: data.size, etag: result?.etag ?? null }
    },
    deleteFile(key, signal) {
      return apiRequest('/files', { method: 'DELETE', body: { key }, signal })
    },
    async deleteFolder(folder, signal) {
      const result = await apiRequest('/folders', { method: 'DELETE', body: { folder }, signal })
      if (result?.errors?.length) throw new ApiError('Folder deletion failed or partially completed.', { status: 500, code: 'PARTIAL_FOLDER_DELETE', details: result.errors })
      return result
    },
  }
}
