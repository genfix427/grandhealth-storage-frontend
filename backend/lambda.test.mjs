// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createStorageHandler } from './lambda.mjs'

const root = 'company/'
const folders = ['AI Lewis/', 'AASM 2023/Dr Example Sleep Interpretations/']
const bucket = 'test-storage-bucket'
const storage = new S3Client({
  region: 'us-east-2',
  credentials: { accessKeyId: 'test-signing-identity', secretAccessKey: 'test-signing-secret' },
  requestChecksumCalculation: 'WHEN_REQUIRED',
})

function call(handler, routeKey, body, { group = 'Admin', queryStringParameters } = {}) {
  return handler({
    routeKey,
    body: JSON.stringify(body),
    queryStringParameters,
    requestContext: { authorizer: { jwt: { claims: { sub: 'test-user', 'cognito:groups': [group] } } } },
  })
}

it('supports up to 1,000 S3 entries per request while preserving the default listing size', async () => {
  const send = vi.fn().mockResolvedValue({ CommonPrefixes: [{ Prefix: 'company/reports/Archive/' }] })
  const handler = createStorageHandler({ bucket, s3: { send } })
  await call(handler, 'GET /files', undefined, { queryStringParameters: { folder: 'reports/' } })
  expect(send.mock.calls[0][0].input.MaxKeys).toBe(100)
  const result = await call(handler, 'GET /files', undefined, { queryStringParameters: { folder: 'reports/', cursor: 'continuation', limit: '1000' } })
  expect(send.mock.calls[1][0].input).toMatchObject({ MaxKeys: 1000, ContinuationToken: 'continuation', Prefix: 'company/reports/', Delimiter: '/' })
  expect(JSON.parse(result.body).folders).toEqual(['company/reports/Archive/'])
  expect((await call(handler, 'GET /files', undefined, { queryStringParameters: { limit: '10000' } })).statusCode).toBe(400)
  expect(send).toHaveBeenCalledTimes(2)
})

it('stages edited DOCX bytes, verifies the destination, and completes the upgrade on retry', async () => {
  const key = 'company/Reports 2026/Team A/Report #1.DOC'
  const target = 'company/Reports 2026/Team A/Report #1.docx'
  const operationId = '55aec4ed-664b-4186-b69f-2684b600b3ee'
  const objects = new Map([[key, { ETag: '"original"', ContentLength: 20, LastModified: new Date('2026-12-17') }]])
  let rejectDelete = true
  const send = vi.fn(async (command) => {
    const { Key, Metadata, IfMatch, IfNoneMatch } = command.input
    switch (command.constructor.name) {
      case 'HeadObjectCommand': {
        if (!objects.has(Key)) throw Object.assign(new Error('Missing'), { $metadata: { httpStatusCode: 404 } })
        return objects.get(Key)
      }
      case 'ListObjectsV2Command': return { CommonPrefixes: [{ Prefix: 'company/.ghs-word-staging/' }, { Prefix: 'company/Reports 2026/' }] }
      case 'GetObjectCommand': return { Body: { transformToByteArray: async () => Uint8Array.of(0x50, 0x4b, 0x03, 0x04) } }
      case 'CopyObjectCommand': {
        expect(IfNoneMatch).toBe('*')
        expect(command.input.CopySourceIfMatch).toBe('"staged"')
        objects.set(Key, { ETag: '"modern"', ContentLength: 12, Metadata })
        return { CopyObjectResult: { ETag: '"modern"' } }
      }
      case 'DeleteObjectCommand': {
        if (Key === key) {
          expect(IfMatch).toBe('"original"')
          expect(objects.has(target)).toBe(true)
          if (rejectDelete) throw new Error('Temporary delete error')
        }
        objects.delete(Key)
        return {}
      }
      default: throw new Error('Unexpected storage command')
    }
  })
  const sign = vi.fn((_client, command, options) => getSignedUrl(storage, command, options))
  const handler = createStorageHandler({ bucket, s3: { send }, sign })
  const route = 'POST /files/upload-url'
  const prepare = { upgradeWordKey: key, operationId, size: 12, expectedETag: '"original"' }
  expect((await call(handler, route, prepare, { group: 'ReadOnly' })).statusCode).toBe(403)
  objects.set(target, { ETag: '"unrelated-docx"' })
  expect(JSON.parse((await call(handler, route, prepare)).body).code).toBe('WORD_DOCX_EXISTS')
  expect(objects.has(key)).toBe(true)
  objects.delete(target)
  const prepared = await call(handler, route, prepare, { group: 'Employee' })
  expect(prepared.statusCode).toBe(200)
  const { url } = JSON.parse(prepared.body)
  expect(new URL(url).searchParams.get('x-amz-meta-ghs-doc-version')).toMatch(/^[0-9a-f]{64}$/)
  expect(new URL(url).searchParams.get('X-Amz-SignedHeaders')).toContain('content-length')
  const { Key: temporaryKey, Metadata } = sign.mock.calls[0][1].input
  expect(temporaryKey).toMatch(/^company\/\.ghs-word-staging\//)
  expect((await call(handler, 'POST /files/download-url', { key: temporaryKey })).statusCode).toBe(400)
  expect(JSON.parse((await call(handler, 'GET /files')).body).folders).toEqual(['company/Reports 2026/'])
  objects.set(temporaryKey, { ETag: '"staged"', ContentLength: 12, Metadata })

  const complete = { completeWordUpgradeKey: key, operationId }
  expect(JSON.parse((await call(handler, route, complete, { group: 'Employee' })).body).code).toBe('WORD_UPGRADE_PENDING')
  expect(objects.has(key)).toBe(true)
  expect(objects.has(target)).toBe(true)
  rejectDelete = false
  const result = await call(handler, route, complete, { group: 'Employee' })
  expect(result.statusCode).toBe(200)
  expect(JSON.parse(result.body)).toMatchObject({ key: target, replacedKey: key, filename: 'Report #1.docx' })
  expect([...objects.keys()]).toEqual([target])
  expect(send.mock.calls.filter(([command]) => command.constructor.name === 'CopyObjectCommand')).toHaveLength(1)
})

describe.each(folders)('storage routes for %s', (folder) => {
  const key = `${root}${folder}Sample #1, José + %.doc`

  it('signs an exact nested upload key and size with the real AWS presigner', async () => {
    const handler = createStorageHandler({ bucket, s3: storage, sign: getSignedUrl })
    const response = await call(handler, 'POST /files/upload-url', { folder, filename: 'Sample #1, José + %.doc', size: 1024 })
    const data = JSON.parse(response.body)
    expect(response.statusCode).toBe(200)
    expect(data.key.slice(0, data.key.lastIndexOf('/') + 1)).toBe(root + folder)
    const signed = new URL(data.url)
    expect(decodeURIComponent(signed.pathname)).toBe('/' + data.key)
    expect(signed.searchParams.get('X-Amz-SignedHeaders')).toEqual(expect.stringContaining('content-length'))
    expect(signed.searchParams.get('x-amz-checksum-crc32')).toBeNull()
  })

  it('lists the exact prefix and signs the same legacy key for preview and replacement', async () => {
    const send = vi.fn((command) => {
      if (command.constructor.name === 'ListObjectsV2Command') {
        return { Contents: [{ Key: key, Size: 10 }], NextContinuationToken: 'page-2' }
      }
      return { ETag: '"original"' }
    })
    const sign = vi.fn((client, command, options) => getSignedUrl(storage, command, options))
    const handler = createStorageHandler({ bucket, s3: { send }, sign })
    const list = await call(handler, 'GET /files', undefined, { queryStringParameters: { folder, cursor: 'first-page' } })
    expect(JSON.parse(list.body)).toMatchObject({ files: [{ key, name: 'Sample #1, José + %.doc' }], nextCursor: 'page-2' })
    expect(send.mock.calls[0][0].input).toMatchObject({ Prefix: root + folder, ContinuationToken: 'first-page' })
    const preview = await call(handler, 'POST /files/download-url', { key })
    expect(preview.statusCode).toBe(200)
    expect(JSON.parse(preview.body)).toMatchObject({ copyViaUploadUrl: true })
    expect(sign.mock.calls[0][1].input.Key).toBe(key)
    const edit = await call(handler, 'POST /files/upload-url', { replaceKey: key, size: 12, expectedETag: '"original"' })
    expect(edit.statusCode).toBe(200)
    expect(JSON.parse(edit.body)).toMatchObject({ key, ifMatch: '"original"' })
    expect(sign.mock.calls[1][1].input).toMatchObject({ Key: key, IfMatch: '"original"' })
  })

  it('copies and deletes the exact keys while enforcing write and admin permissions', async () => {
    const destination = folders.find((candidate) => candidate !== folder)
    const send = vi.fn((command) => {
      if (command.constructor.name === 'HeadObjectCommand') return { ContentLength: 10, ETag: '"source"' }
      if (command.constructor.name === 'ListObjectsV2Command') return { Contents: [{ Key: key }] }
      return {}
    })
    const handler = createStorageHandler({ bucket, s3: { send } })
    expect((await call(handler, 'POST /files/upload-url', { copySourceKey: key, folder: destination }, { group: 'ReadOnly' })).statusCode).toBe(403)
    expect((await call(handler, 'DELETE /files', { key }, { group: 'Employee' })).statusCode).toBe(403)
    expect(send).not.toHaveBeenCalled()
    const copy = await call(handler, 'POST /files/upload-url', { copySourceKey: key, folder: destination }, { group: 'Employee' })
    const copied = JSON.parse(copy.body)
    expect(copy.statusCode).toBe(201)
    expect(copied).toMatchObject({ size: 10, name: 'Sample #1, José + %.doc' })
    expect(copied.key).toMatch(new RegExp(`^${root + destination}`))
    const { CopySource, CopySourceIfMatch, Key } = send.mock.calls[1][0].input
    expect(decodeURIComponent(CopySource)).toBe(`${bucket}/${key}`)
    expect(CopySourceIfMatch).toBe('"source"')
    expect(Key).toBe(copied.key)
    expect((await call(handler, 'DELETE /files', { key })).statusCode).toBe(200)
    expect(send.mock.calls[2][0].input.Key).toBe(key)
    expect((await call(handler, 'DELETE /folders', { folder })).statusCode).toBe(200)
    expect(send.mock.calls[3][0].input.Prefix).toBe(root + folder)
    expect(send.mock.calls[4][0].input.Delete.Objects).toEqual([{ Key: key }])
  })
})

describe('moving existing files', () => {
  const key = 'company/Source/Nested/Report #1.pdf'
  const body = { moveSourceKey: key, folder: 'Destination/Nested/', moveId: '55aec4ed-664b-4186-b69f-2684b600b3ee' }
  const missing = () => Object.assign(new Error('Not found'), { $metadata: { httpStatusCode: 404 } })
  const source = {
    ETag: '"source"', ContentLength: 13, ContentType: 'application/pdf',
    Metadata: { owner: 'test' }, LastModified: new Date('2026-01-01'),
  }

  it('requires admin permission and rejects a move to the source folder', async () => {
    const send = vi.fn()
    const handler = createStorageHandler({ bucket, s3: { send } })
    expect((await call(handler, 'POST /files/upload-url', body, { group: 'Employee' })).statusCode).toBe(403)
    expect((await call(handler, 'POST /files/upload-url', { ...body, folder: 'Source/Nested/' })).statusCode).toBe(400)
    expect(send).not.toHaveBeenCalled()
  })

  it('reuses a verified destination when retried after a failed delete or lost response', async () => {
    const objects = new Map([[key, source]])
    let deleteAttempts = 0
    const send = vi.fn((command) => {
      const input = command.input
      if (command.constructor.name === 'HeadObjectCommand') {
        if (!objects.has(input.Key)) throw missing()
        return objects.get(input.Key)
      }
      if (command.constructor.name === 'CopyObjectCommand') {
        expect(input).toMatchObject({
          IfNoneMatch: '*', CopySourceIfMatch: source.ETag, MetadataDirective: 'REPLACE',
          Metadata: { owner: 'test', 'ghs-move-source-etag': source.ETag },
          ContentType: source.ContentType,
        })
        expect(decodeURIComponent(input.CopySource)).toBe(`${bucket}/${key}`)
        objects.set(input.Key, { ...source, ETag: '"copy"', Metadata: input.Metadata })
        return { CopyObjectResult: { ETag: '"copy"' } }
      }
      expect(command.constructor.name).toBe('DeleteObjectCommand')
      expect(input).toMatchObject({ Key: key, IfMatch: source.ETag })
      if (deleteAttempts++ === 0) throw new Error('Temporary deletion failure')
      objects.delete(input.Key)
      return {}
    })
    const handler = createStorageHandler({ bucket, s3: { send } })
    expect((await call(handler, 'POST /files/upload-url', body)).statusCode).toBe(409)
    expect(objects.has(key)).toBe(true)
    expect(objects.size).toBe(2)

    const retry = await call(handler, 'POST /files/upload-url', body)
    expect(retry.statusCode).toBe(200)
    const movedKey = JSON.parse(retry.body).key
    expect(movedKey).toMatch(/^company\/Destination\/Nested\//u)
    expect([...objects.keys()]).toEqual([movedKey])
    expect(JSON.parse((await call(handler, 'POST /files/upload-url', body)).body).key).toBe(movedKey)
    expect(send.mock.calls.filter(([command]) => command.constructor.name === 'CopyObjectCommand')).toHaveLength(1)
    expect(deleteAttempts).toBe(2)
  })

  it('does not delete the source if the copied object cannot be verified', async () => {
    const send = vi.fn((command) => {
      if (command.constructor.name === 'CopyObjectCommand') return { CopyObjectResult: { ETag: '"copy"' } }
      if (command.input.Key === key) return source
      throw missing()
    })
    const handler = createStorageHandler({ bucket, s3: { send } })
    expect((await call(handler, 'POST /files/upload-url', body)).statusCode).toBe(409)
    expect(send.mock.calls.some(([command]) => command.constructor.name === 'DeleteObjectCommand')).toBe(false)
  })
})
