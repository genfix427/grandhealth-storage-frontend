import { ApiError } from './apiClient.js'
import { isFileInFolder, MAX_FILE_SIZE } from '../utils/validators.js'

const conflictMessage = 'The file changed in cloud storage. Download your edits, then reopen the latest file before saving again.'
const copySizeMessage = 'This file is empty or larger than 100 MB. Copying it requires the updated storage Lambda.'

function confirmCopyDestination(result, key, folder) {
  if (!isFileInFolder(result?.key, folder) || result.key === key) {
    throw new ApiError('Storage did not confirm a copy in the selected folder.', { code: 'INVALID_COPY_DESTINATION' })
  }
}

async function readCopySource(url, signal, fetchImpl) {
  let response
  try {
    response = await fetchImpl(url, { signal, credentials: 'omit', cache: 'no-store' })
  } catch {
    if (signal?.aborted) throw signal.reason
    throw new ApiError('Could not read the source file from private storage.', { code: 'COPY_SOURCE_FETCH_FAILED' })
  }
  if (!response.ok) {
    throw new ApiError('Could not download the source file to copy it.', { status: response.status, code: 'COPY_SOURCE_FETCH_FAILED' })
  }

  const reader = response.body?.getReader()
  const chunks = []
  let size = 0
  try {
    if (!reader || Number(response.headers.get('content-length')) > MAX_FILE_SIZE) {
      throw new ApiError(copySizeMessage, { code: 'COPY_SIZE_UNSUPPORTED' })
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_FILE_SIZE) throw new ApiError(copySizeMessage, { code: 'COPY_SIZE_UNSUPPORTED' })
      chunks.push(value)
    }
    if (!size) throw new ApiError(copySizeMessage, { code: 'COPY_SIZE_UNSUPPORTED' })
    return new Blob(chunks)
  } finally {
    await reader?.cancel().catch(() => {})
    reader?.releaseLock()
  }
}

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
    throw new ApiError('Unable to upload the file to private storage. Check your connection.', { code: 'NETWORK_ERROR' })
  }
  if (ifMatch && [404, 409, 412].includes(response.status)) {
    throw new ApiError(conflictMessage, { status: response.status, code: 'REPLACEMENT_CONFLICT' })
  }
  if (!response.ok) throw new ApiError('The file could not be saved to private storage.', { status: response.status, code: 'S3_UPLOAD_FAILED' })
  return { etag: response.headers.get('etag') }
}

export async function readFolderPage(filesApi, folder, cursor, signal) {
  const page = await filesApi.list({ folder, cursor, limit: 1000, signal })
  if (!Array.isArray(page?.files) || !Array.isArray(page?.folders)
    || (page.nextCursor != null && typeof page.nextCursor !== 'string') || (cursor && page.nextCursor === cursor)) {
    throw new ApiError('Storage returned an incomplete folder listing. Refresh the folder to try again.')
  }
  return page
}

export function folderListingMessage(error) {
  if (error?.status !== 500 || error.code?.startsWith('STORAGE_')) return error?.message
  return 'AWS could not run the storage request. Check that index.mjs is at the root of the Lambda ZIP and that the handler is index.handler. If the issue continues, check the Lambda and API Gateway logs.'
}

export async function assertDocxRevision(data) {
  const { BlobReader, ZipReader } = await import('@zip.js/zip.js')
  const reader = new ZipReader(new BlobReader(data), { useWebWorkers: false })
  try {
    const parts = new Set((await reader.getEntries()).map(({ filename }) => filename))
    if (!parts.has('[Content_Types].xml') || !parts.has('word/document.xml')) throw new Error('DOCX parts missing')
  } catch {
    throw new ApiError('The revision must be a valid Word Document (.docx).', { code: 'WORD_UPGRADE_INVALID_EXPORT' })
  } finally {
    await reader.close()
  }
}

export function createFilesApi(apiRequest, putImpl = putPresignedFile, fetchImpl = fetch) {
  async function completeWordUpgrade({ key, filename, operationId, signal }) {
    const result = await apiRequest('/files/upload-url', {
      method: 'POST', body: { completeWordUpgradeKey: key, operationId }, signal,
    })
    if (result?.upgrade !== true || result.key !== key.replace(/\.doc$/i, '.docx') || result.replacedKey !== key || result.filename !== filename) {
      throw new ApiError('Storage did not confirm the completed DOCX save. Retry the conversion.', { code: 'WORD_UPGRADE_UNCONFIRMED' })
    }
    return result
  }

  return {
    completeWordUpgrade,
    list({ folder = '', cursor, limit, signal } = {}) {
      const params = new URLSearchParams()
      if (folder) params.set('folder', folder)
      if (cursor) params.set('cursor', cursor)
      if (limit != null) params.set('limit', String(limit))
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
      const source = await apiRequest('/files/download-url', { method: 'POST', body: { key }, signal })
      if (source?.copyViaUploadUrl === true) {
        const copied = await apiRequest('/files/upload-url', {
          method: 'POST', body: { copySourceKey: key, folder }, signal,
        })
        confirmCopyDestination(copied, key, folder)
        return copied
      }

      // Older deployments already support private downloads and uploads.
      if (!source?.url) throw new ApiError('Storage did not return a download link for the source file.', { code: 'COPY_SOURCE_MISSING' })
      const filename = source.filename || key.slice(key.lastIndexOf('/') + 1)
      const data = await readCopySource(source.url, signal, fetchImpl)
      const target = await apiRequest('/files/upload-url', {
        method: 'POST', body: { filename, folder, size: data.size }, signal,
      })
      confirmCopyDestination(target, key, folder)
      if (!target.url) throw new ApiError('Storage did not return an upload link for the copy.', { code: 'INVALID_UPLOAD_RESPONSE' })
      await putImpl(target.url, data, { signal })
      return { key: target.key, name: target.filename || filename, size: data.size, lastModified: new Date().toISOString() }
    },
    async moveFile(key, folder, moveId, signal) {
      const source = await apiRequest('/files/download-url', { method: 'POST', body: { key }, signal })
      if (source?.moveViaUploadUrl !== true) {
        throw new ApiError('File moves require the updated storage Lambda.', { code: 'MOVE_UNAVAILABLE' })
      }
      const moved = await apiRequest('/files/upload-url', {
        method: 'POST', body: { moveSourceKey: key, folder, moveId }, signal,
      })
      if (!isFileInFolder(moved?.key, folder) || moved.key === key) {
        throw new ApiError('Storage did not confirm the move to the selected folder.', { code: 'INVALID_MOVE_DESTINATION' })
      }
      return moved
    },
    async replaceFile({ key, filename, folder = '', data, signal, expectedETag }) {
      if (typeof key !== 'string' || !key) {
        throw new ApiError('The existing file key is missing. Reopen the file and try again.', { code: 'MISSING_REPLACEMENT_KEY' })
      }
      if (/\.docx$/i.test(key)) await assertDocxRevision(data)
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
    async upgradeWordFile({ key, filename, data, operationId, expectedETag, signal }) {
      await assertDocxRevision(data)
      const target = key.replace(/\.doc$/i, '.docx')
      let upload
      try {
        upload = await apiRequest('/files/upload-url', {
          method: 'POST', body: { upgradeWordKey: key, operationId, size: data.size, expectedETag }, signal,
        })
      } catch (error) {
        if (error?.status !== 400 || error.code?.startsWith('WORD_')) throw error
        throw new ApiError('Saving as DOCX requires the updated storage Lambda. Your DOCX is available to download.', { code: 'WORD_UPGRADE_UNAVAILABLE' })
      }
      if (upload?.upgrade !== true || target === key || upload.key !== target || (!upload.uploaded && !upload.url)) {
        throw new ApiError('Storage did not confirm the DOCX destination.', { code: 'WORD_UPGRADE_DESTINATION' })
      }
      if (!upload.uploaded) await putImpl(upload.url, data, { signal })
      return completeWordUpgrade({ key, filename, operationId, signal })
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
