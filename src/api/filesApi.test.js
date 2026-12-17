import { describe, expect, it, vi } from 'vitest'
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js'
import { createFilesApi, readFolderPage, putPresignedFile } from './filesApi.js'
import { createReplacementUpload, createS3ReplacementUpload, withReplacementUpload } from '../../backend/replacementUpload.js'

describe('files API workflows', () => {
  it('passes folder and cursor for paginated listings', async () => {
    const request = vi.fn().mockResolvedValue({ files: [], nextCursor: null })
    await createFilesApi(request).list({ folder: 'reports/', cursor: 'next-page' })
    expect(request).toHaveBeenCalledWith('/files?folder=reports%2F&cursor=next-page', expect.any(Object))
  })
  it('requests the largest storage batch and preserves encoded cursors', async () => {
    const page = { files: [], folders: ['company/reports/Archive/'], nextCursor: null }
    const request = vi.fn().mockResolvedValue(page)
    const { signal } = new AbortController()
    await expect(readFolderPage(createFilesApi(request), 'reports/', 'a+b=', signal)).resolves.toEqual(page)
    expect(request).toHaveBeenCalledWith('/files?folder=reports%2F&cursor=a%2Bb%3D&limit=1000', { signal })
  })

  it('rejects a repeated cursor instead of reporting a partial total', async () => {
    const request = vi.fn().mockResolvedValue({ files: [], folders: [], nextCursor: 'repeat' })
    await expect(readFolderPage(createFilesApi(request), '', 'repeat')).rejects.toThrow('incomplete folder listing')
    expect(request).toHaveBeenCalledOnce()
  })
  it('requests an upload URL with file metadata only', async () => {
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/upload' })
    const payload = { filename: 'report.pdf', folder: 'reports/', size: 1024 }
    await createFilesApi(request).createUploadUrl(payload)
    expect(request).toHaveBeenCalledWith('/files/upload-url', expect.objectContaining({ method: 'POST', body: payload }))
  })
  it('checks the DOCX package before uploading and confirms the verified replacement', async () => {
    const key = 'company/reports/sample.doc'
    const target = 'company/reports/sample.docx'
    const operationId = '55aec4ed-664b-4186-b69f-2684b600b3ee'
    const result = { upgrade: true, key: target, replacedKey: key, filename: 'sample.docx' }
    const request = vi.fn().mockResolvedValueOnce({ upgrade: true, key: target, url: 'https://s3.example/staged' }).mockResolvedValueOnce(result)
    const put = vi.fn().mockResolvedValue({})
    const api = createFilesApi(request, put)
    const options = { key, filename: 'sample.docx', operationId }
    await expect(api.upgradeWordFile({ ...options, data: new Blob(['legacy binary']) })).rejects.toThrow('valid Word Document')
    expect(request).not.toHaveBeenCalled()

    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
    await writer.add('[Content_Types].xml', new TextReader('<Types/>'))
    await writer.add('word/document.xml', new TextReader('<document/>'))
    const data = await writer.close()
    await expect(api.upgradeWordFile({ ...options, data })).resolves.toEqual(result)
    expect(put).toHaveBeenCalledWith('https://s3.example/staged', data, { signal: undefined })
    expect(request).toHaveBeenNthCalledWith(2, '/files/upload-url', expect.objectContaining({ body: { completeWordUpgradeKey: key, operationId } }))
  })
  it('uses the backend object key for secure downloads', async () => {
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/download' })
    await createFilesApi(request).createDownloadUrl('company/reports/id-report.pdf')
    expect(request).toHaveBeenCalledWith('/files/download-url', expect.objectContaining({ body: { key: 'company/reports/id-report.pdf' } }))
  })
  it('reuses the authenticated short-lived download route for previews', async () => {
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/preview', expiresIn: 300 })
    await createFilesApi(request).createPreviewUrl('company/reports/scan.pdf')
    expect(request).toHaveBeenCalledWith('/files/download-url', expect.objectContaining({ method: 'POST', body: { key: 'company/reports/scan.pdf' } }))
  })
  it('uses the deployed upload route for server-side copies and checks the destination', async () => {
    const key = 'company/Reports/Team A/source.txt'
    const folder = 'AI Lewis/Destination/'
    const copied = { key: `company/${folder}copy-source.txt` }
    const request = vi.fn()
      .mockResolvedValueOnce({ copyViaUploadUrl: true })
      .mockResolvedValueOnce(copied)
      .mockResolvedValueOnce({ copyViaUploadUrl: true })
      .mockResolvedValueOnce({ key: 'company/copy-source.txt' })
      .mockResolvedValueOnce({ copyViaUploadUrl: true })
      .mockResolvedValueOnce({ key })
    const fetchImpl = vi.fn()
    const api = createFilesApi(request, vi.fn(), fetchImpl)
    await expect(api.copyFile(key, folder)).resolves.toBe(copied)
    expect(request).toHaveBeenNthCalledWith(2, '/files/upload-url', expect.objectContaining({ method: 'POST', body: { copySourceKey: key, folder } }))
    expect(fetchImpl).not.toHaveBeenCalled()
    await expect(api.copyFile(key, folder)).rejects.toMatchObject({ code: 'INVALID_COPY_DESTINATION' })
    await expect(api.copyFile(key, 'Reports/Team A/')).rejects.toMatchObject({ code: 'INVALID_COPY_DESTINATION' })
  })
  it('copies the exact bytes using existing signed routes on an older deployment', async () => {
    const key = 'company/AASM 2023/AI Lewis/MSDS Index/Thumbs.db'
    const folder = 'AASM 2023/AI Lewis/Upload/'
    const destination = `company/${folder}id-Thumbs.db`
    const bytes = Uint8Array.of(0, 255, 13, 10, 128)
    const request = vi.fn()
      .mockResolvedValueOnce({ url: 'https://s3.example/source', filename: 'Thumbs.db' })
      .mockResolvedValueOnce({ url: 'https://s3.example/copy', key: destination })
    const fetchImpl = vi.fn().mockResolvedValue(new Response(bytes))
    const put = vi.fn()
    const signal = new AbortController().signal

    await expect(createFilesApi(request, put, fetchImpl).copyFile(key, folder, signal)).resolves.toMatchObject({
      key: destination, name: 'Thumbs.db', size: bytes.byteLength,
    })
    expect(request.mock.calls.map(([path, { body }]) => [path, body])).toEqual([
      ['/files/download-url', { key }],
      ['/files/upload-url', { filename: 'Thumbs.db', folder, size: bytes.byteLength }],
    ])
    expect(fetchImpl).toHaveBeenCalledWith('https://s3.example/source', { signal, credentials: 'omit', cache: 'no-store' })
    expect(put).toHaveBeenCalledWith('https://s3.example/copy', expect.any(Blob), { signal })
    expect(new Uint8Array(await put.mock.calls[0][1].arrayBuffer())).toEqual(bytes)
  })
  it('does not write when an older deployment signs a different destination', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ url: 'https://s3.example/source', filename: 'sample.txt' })
      .mockResolvedValueOnce({ url: 'https://s3.example/wrong', key: 'company/uuid-sample.txt' })
    const put = vi.fn()
    const api = createFilesApi(request, put, async () => new Response('file'))
    await expect(api.copyFile('company/Source/sample.txt', 'Team A/Nested/')).rejects.toMatchObject({ code: 'INVALID_COPY_DESTINATION' })
    expect(put).not.toHaveBeenCalled()
  })
  it('rejects an oversized source before requesting an upload on an older deployment', async () => {
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/source' })
    const response = new Response('sample', { headers: { 'content-length': String(101 * 1024 * 1024) } })
    const put = vi.fn()
    const api = createFilesApi(request, put, async () => response)
    await expect(api.copyFile('company/Source/sample.txt', 'Destination/')).rejects.toMatchObject({ code: 'COPY_SIZE_UNSUPPORTED' })
    expect(request).toHaveBeenCalledOnce()
    expect(put).not.toHaveBeenCalled()
  })
  it('moves through the existing upload route using the same operation ID on retry', async () => {
    const key = 'company/Source/report.txt'
    const folder = 'Destination/Nested/'
    const moveId = '55aec4ed-664b-4186-b69f-2684b600b3ee'
    const record = { key: 'company/Destination/Nested/moved-report.txt' }
    const request = vi.fn().mockResolvedValueOnce({ moveViaUploadUrl: true }).mockResolvedValueOnce(record)
    await expect(createFilesApi(request).moveFile(key, folder, moveId)).resolves.toBe(record)
    expect(request).toHaveBeenNthCalledWith(2, '/files/upload-url', expect.objectContaining({
      method: 'POST', body: { moveSourceKey: key, folder, moveId },
    }))
  })
  it('does not attempt to remove a source on an older deployed Lambda', async () => {
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/source' })
    await expect(createFilesApi(request).moveFile('company/Source/report.txt', 'Destination/', 'move'))
      .rejects.toMatchObject({ code: 'MOVE_UNAVAILABLE' })
    expect(request).toHaveBeenCalledOnce()
  })
  it('replaces the original object only when the backend returns the same key', async () => {
    const key = 'company/Report Files/Team A/uuid--Report, A.doc'
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/upload-edit', key, ifMatch: '"original"' })
    const put = vi.fn().mockResolvedValue({ etag: '"saved"' })
    const data = new Blob(['updated'])
    const result = await createFilesApi(request, put).replaceFile({ key, filename: '-Report, A.doc', folder: 'Report Files/Team A/', data, expectedETag: '"original"' })
    expect(request).toHaveBeenCalledWith('/files/upload-url', expect.objectContaining({
      method: 'POST',
      body: { filename: '-Report, A.doc', folder: 'Report Files/Team A/', size: data.size, replaceKey: key, expectedETag: '"original"' },
    }))
    expect(put).toHaveBeenCalledWith('https://s3.example/upload-edit', data, { signal: undefined, ifMatch: '"original"' })
    expect(result).toEqual({ key, filename: '-Report, A.doc', size: data.size, etag: '"saved"' })
  })
  it('sends the original DOCX revision bytes to the existing object after validating the package', async () => {
    const key = 'company/reports/report.docx'
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/upload-edit', key, ifMatch: '"original"' })
    const put = vi.fn().mockResolvedValue({ etag: '"saved"' })
    const api = createFilesApi(request, put)
    const revision = { key, filename: 'report.docx', folder: 'reports/' }

    await expect(api.replaceFile({ ...revision, data: new File(['legacy binary'], 'report.docx') })).rejects.toThrow('valid Word Document')
    expect(request).not.toHaveBeenCalled()

    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false })
    await writer.add('[Content_Types].xml', new TextReader('<Types/>'))
    await writer.add('word/document.xml', new TextReader('<document/>'))
    const data = new File([await writer.close()], 'revised.docx')
    await expect(api.replaceFile({ ...revision, data })).resolves.toMatchObject({ key, etag: '"saved"' })
    expect(put).toHaveBeenCalledWith('https://s3.example/upload-edit', data, { signal: undefined, ifMatch: '"original"' })
  })
  it('replaces one existing nested object through the Lambda replacement handler', async () => {
    const key = 'company/Report Files/Team A/uuid-report.doc'
    const objects = new Map([[key, new Blob(['original'])]])
    const caller = { sub: 'account-id' }
    const authorizeReplacement = vi.fn().mockResolvedValue(true)
    const headObject = vi.fn().mockResolvedValue({ ETag: '"original"' })
    const signPut = vi.fn().mockResolvedValue('https://s3.example/signed-replacement')
    const originalHandler = vi.fn()
    const handler = withReplacementUpload(originalHandler, {
      getPrincipal: async () => caller,
      replaceUpload: createReplacementUpload({ authorizeReplacement, headObject, signPut }),
    })
    const request = async (path, { method, body }) => {
      const result = await handler({ routeKey: `${method} ${path}`, body: JSON.stringify(body) })
      expect(result.statusCode).toBe(200)
      return JSON.parse(result.body)
    }
    const put = vi.fn(async (url, blob, { ifMatch }) => {
      expect(url).toBe('https://s3.example/signed-replacement')
      expect(ifMatch).toBe('"original"')
      objects.set(signPut.mock.calls[0][0].key, blob)
    })
    const data = new Blob(['updated'])
    await createFilesApi(request, put).replaceFile({ key, filename: 'report.doc', data })
    expect(authorizeReplacement).toHaveBeenCalledWith(caller, key)
    expect(headObject).toHaveBeenCalledWith(key)
    expect(originalHandler).not.toHaveBeenCalled()
    expect(signPut).toHaveBeenCalledWith({ key, size: data.size, contentType: 'application/octet-stream', expiresIn: 300, ifMatch: '"original"' })
    expect([...objects.entries()]).toEqual([[key, data]])
  })
  it('delegates ordinary uploads and checks authentication before signing replacements', async () => {
    const originalHandler = vi.fn().mockResolvedValue({ statusCode: 200 })
    const replaceUpload = vi.fn()
    const handler = withReplacementUpload(originalHandler, { getPrincipal: () => null, replaceUpload })
    const upload = { routeKey: 'POST /files/upload-url', body: JSON.stringify({ filename: 'new.doc' }) }
    await expect(handler(upload)).resolves.toEqual({ statusCode: 200 })
    expect(originalHandler).toHaveBeenCalledWith(upload, undefined)
    const denied = await handler({ ...upload, body: JSON.stringify({ replaceKey: 'company/existing.doc' }) })
    expect(denied.statusCode).toBe(401)
    expect(replaceUpload).not.toHaveBeenCalled()
  })
  it('signs the exact S3 destination and preserves the current version in the signed headers', async () => {
    class HeadObjectCommand { constructor(input) { this.input = input } }
    class PutObjectCommand {
      constructor(input) { this.input = input; this.middlewareStack = { add: vi.fn() } }
    }
    const s3 = { send: vi.fn().mockResolvedValue({ ETag: '"current"' }) }
    const getSignedUrl = vi.fn().mockResolvedValue('https://s3.example/replace?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-match')
    const key = 'company/Reports/file.doc'
    const replace = createS3ReplacementUpload({
      s3, bucket: 'files', HeadObjectCommand, PutObjectCommand, getSignedUrl, authorizeReplacement: () => true,
    })
    await expect(replace({ replaceKey: key, size: 3, expectedETag: '"stale"' }, {})).rejects.toMatchObject({ code: 'REPLACEMENT_CONFLICT' })
    expect(getSignedUrl).not.toHaveBeenCalled()
    await replace({ replaceKey: key, size: 3, expectedETag: '"current"' }, {})
    expect(s3.send).toHaveBeenCalledWith(expect.objectContaining({ input: { Bucket: 'files', Key: key } }))
    expect(getSignedUrl).toHaveBeenCalledWith(
      s3,
      expect.objectContaining({ input: { Bucket: 'files', Key: key, ContentLength: 3, ContentType: 'application/octet-stream', IfMatch: '"current"' } }),
      { expiresIn: 300, signableHeaders: new Set(['content-length', 'content-type', 'if-match']) },
    )
    const [[, command]] = getSignedUrl.mock.calls
    const [[middleware]] = command.middlewareStack.add.mock.calls
    const outgoing = { request: { headers: {} } }
    middleware(vi.fn())(outgoing)
    expect(outgoing.request.headers['if-match']).toBe('"current"')
    getSignedUrl.mockResolvedValueOnce('https://s3.example/replace?X-Amz-SignedHeaders=host')
    await expect(replace({ replaceKey: key, size: 3 }, {})).rejects.toMatchObject({ code: 'INVALID_REPLACEMENT_SIGNATURE' })
  })
  it('reports a concurrent S3 change after signing without retrying over the newer file', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 412 }))
    const data = new Blob(['updated'])
    await expect(putPresignedFile('https://s3.example/replace', data, { ifMatch: '"original"', fetchImpl })).rejects
      .toMatchObject({ code: 'REPLACEMENT_CONFLICT', status: 412 })
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledWith('https://s3.example/replace', expect.objectContaining({
      method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'If-Match': '"original"' }, body: data, credentials: 'omit',
    }))
  })
  it('does not sign a replacement for an unauthorized or missing object', async () => {
    const authorizeReplacement = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const headObject = vi.fn().mockRejectedValue({ $metadata: { httpStatusCode: 404 } })
    const signPut = vi.fn()
    const handler = createReplacementUpload({ authorizeReplacement, headObject, signPut })
    const body = { replaceKey: 'company/Reports/Team/report.doc', size: 5 }
    await expect(handler(body, { sub: 'denied' })).rejects.toMatchObject({ statusCode: 403 })
    expect(headObject).not.toHaveBeenCalled()
    await expect(handler(body, { sub: 'allowed' })).rejects.toMatchObject({ statusCode: 404 })
    expect(signPut).not.toHaveBeenCalled()
  })
  it('refuses to upload when replacement would create a different object', async () => {
    const request = vi.fn().mockResolvedValue({ url: 'https://s3.example/upload-edit', key: 'company/reports/report-copy.txt' })
    const put = vi.fn()
    const data = new Blob(['updated'])
    await expect(createFilesApi(request, put).replaceFile({ key: 'company/reports/report.txt', filename: 'report.txt', folder: 'reports/', data })).rejects.toMatchObject({ code: 'REPLACEMENT_KEY_MISMATCH' })
    expect(put).not.toHaveBeenCalled()
  })
  it('deletes a file by its backend object key', async () => {
    const request = vi.fn().mockResolvedValue({ deleted: true })
    await createFilesApi(request).deleteFile('company/reports/report.pdf')
    expect(request).toHaveBeenCalledWith('/files', expect.objectContaining({ method: 'DELETE', body: { key: 'company/reports/report.pdf' } }))
  })
  it('deletes a folder prefix and rejects partial completion', async () => {
    const request = vi.fn().mockResolvedValueOnce({ deleted: 3 }).mockResolvedValueOnce({ errors: ['company/reports/locked.pdf'] })
    await expect(createFilesApi(request).deleteFolder('reports/')).resolves.toEqual({ deleted: 3 })
    await expect(createFilesApi(request).deleteFolder('reports/')).rejects.toMatchObject({ code: 'PARTIAL_FOLDER_DELETE' })
    expect(request).toHaveBeenCalledWith('/folders', expect.objectContaining({ method: 'DELETE', body: { folder: 'reports/' } }))
  })
})
