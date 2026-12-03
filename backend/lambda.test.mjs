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
    expect((await call(handler, 'POST /files/copy', { key, folder: destination }, { group: 'ReadOnly' })).statusCode).toBe(403)
    expect((await call(handler, 'DELETE /files', { key }, { group: 'Employee' })).statusCode).toBe(403)
    expect(send).not.toHaveBeenCalled()
    const copy = await call(handler, 'POST /files/copy', { key, folder: destination }, { group: 'Employee' })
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
