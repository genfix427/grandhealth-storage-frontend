import { createHash, randomUUID } from 'node:crypto'
import {
  S3Client,
  ListObjectsV2Command,
  HeadObjectCommand,
  PutObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import { createS3ReplacementUpload, withReplacementUpload } from './replacementUpload.js'
import { createWordUpgrade, WORD_STAGING_FOLDER } from './wordUpgrade.mjs'
import { createEmployeeStore } from './employeeStore.mjs'
import { createEmployeeRoutes, isEmployeeRoute } from './employeeRoutes.mjs'

const ROOT = 'company/'
const MAX_FILE_SIZE = 100 * 1024 * 1024
const MAX_FOLDER_DELETE_OBJECTS = 1000
const EXPIRES_IN = 300
const UPLOAD_CONTENT_TYPE = 'application/octet-stream'
const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i
const MAX_KEY_BYTES = 1024

function json(statusCode, data) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(data),
  }
}

function getPrincipal(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims
  return claims?.sub ? claims : null
}

function getPermissions(claims) {
  const value = claims['cognito:groups']
  const entries = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.replace(/^\[|\]$/g, '').split(',') : []
  const groups = entries
    .filter((entry) => typeof entry === 'string')
    .map((entry) => entry.trim().replace(/^"|"$/g, '').toLowerCase())
  const isAdmin = groups.includes('admin')
  const isEmployee = groups.includes('employee')
  const canWrite = isAdmin || isEmployee
  return { isAdmin, isEmployee, canWrite, canRead: canWrite || groups.includes('readonly') }
}

function hasControlCharacters(value) {
  return [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
}

function validFolder(folder) {
  if (typeof folder !== 'string') return false
  if (folder === '') return true
  if (folder.startsWith(WORD_STAGING_FOLDER)) return false
  if (Buffer.byteLength(ROOT + folder) >= MAX_KEY_BYTES || !folder.endsWith('/') || folder.includes('\\')) return false
  return folder.slice(0, -1).split('/').every((part) =>
    part && part !== '.' && part !== '..' && !hasControlCharacters(part),
  )
}

function validFilename(filename, maxBytes = 255) {
  return typeof filename === 'string'
    && filename.length > 0
    && Buffer.byteLength(filename) <= maxBytes
    && filename !== '.'
    && filename !== '..'
    && !filename.includes('/')
    && !filename.includes('\\')
    && !hasControlCharacters(filename)
}

function validFileKey(key) {
  if (typeof key !== 'string' || !key.startsWith(ROOT) || Buffer.byteLength(key) > MAX_KEY_BYTES) return false
  const relative = key.slice(ROOT.length)
  const lastSlash = relative.lastIndexOf('/')
  return validFolder(relative.slice(0, lastSlash + 1)) && validFilename(relative.slice(lastSlash + 1), MAX_KEY_BYTES)
}

function getOriginalFilename(key) {
  return key.slice(key.lastIndexOf('/') + 1).replace(UUID_PREFIX, '')
}

function copySourcePath(bucket, key) {
  return `${bucket}/${key.split('/').map((segment) => encodeURIComponent(segment)).join('/')}`
}

function validETag(value) {
  return typeof value === 'string' && /^"[^"\s]+"$/u.test(value)
}

function getDownloadDisposition(filename) {
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `attachment; filename="download"; filename*=UTF-8''${encoded}`
}

function parseBody(event) {
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : event.body || '{}'
  const body = JSON.parse(raw)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid JSON object')
  return body
}

function configuredEmployeeStore() {
  const { COGNITO_USER_POOL_ID, EMPLOYEE_TABLE_NAME, AWS_REGION_NAME, AWS_REGION } = process.env
  if (!COGNITO_USER_POOL_ID || !EMPLOYEE_TABLE_NAME) return null
  return createEmployeeStore({
    cognito: new CognitoIdentityProviderClient({ region: COGNITO_USER_POOL_ID.split('_')[0] }),
    db: DynamoDBDocumentClient.from(new DynamoDBClient({ region: AWS_REGION || AWS_REGION_NAME || 'us-east-2' })),
    userPoolId: COGNITO_USER_POOL_ID,
    tableName: EMPLOYEE_TABLE_NAME,
  })
}

export function createStorageHandler({
  s3 = new S3Client({
    region: process.env.AWS_REGION_NAME || process.env.AWS_REGION || 'us-east-2',
    requestChecksumCalculation: 'WHEN_REQUIRED',
  }),
  bucket = process.env.BUCKET_NAME,
  sign = getSignedUrl,
  employeeStore = configuredEmployeeStore(),
} = {}) {
  const employeeRoutes = createEmployeeRoutes({ store: employeeStore, respond: json, readBody: parseBody })
  async function listFiles(folder, cursor, limit) {
    const result = await s3.send(new ListObjectsV2Command({
      Bucket: bucket, Prefix: ROOT + folder, Delimiter: '/', MaxKeys: limit,
      ContinuationToken: cursor || undefined,
    }))
    return {
      files: (result.Contents || [])
        .filter((item) => !item.Key.endsWith('/'))
        .map((item) => ({
          key: item.Key, name: getOriginalFilename(item.Key), size: item.Size, lastModified: item.LastModified,
        })),
      folders: (result.CommonPrefixes || []).map((item) => item.Prefix).filter((prefix) => prefix !== ROOT + WORD_STAGING_FOLDER),
      nextCursor: result.NextContinuationToken || null,
    }
  }

  async function headIfPresent(key) {
    try {
      return await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404) return null
      throw error
    }
  }

  const upgradeWord = createWordUpgrade({
    s3, bucket, sign, headIfPresent, validFileKey, validETag, copySourcePath, getOriginalFilename,
    maxSize: MAX_FILE_SIZE, expiresIn: EXPIRES_IN, json,
  })

  async function moveFile({ moveSourceKey: key, moveId, folder = '' }) {
    if (!validFileKey(key) || getOriginalFilename(key) === '.folder' || !validFolder(folder)
      || typeof moveId !== 'string' || moveId.length !== 36 || !UUID_PREFIX.test(`${moveId}-`)) {
      return json(400, { error: 'Invalid source file, destination folder, or move ID.' })
    }
    if (key.slice(0, key.lastIndexOf('/') + 1) === ROOT + folder) {
      return json(400, { error: 'Choose a different destination folder.' })
    }

    const name = getOriginalFilename(key)
    const fingerprint = createHash('sha256').update(JSON.stringify([key, moveId])).digest('hex')
    const destinationId = fingerprint.replace(/^(........)(....)(....)(....)(............).*$/u, '$1-$2-$3-$4-$5')
    const destination = `${ROOT}${folder}${destinationId}-${name}`
    if (Buffer.byteLength(destination) > MAX_KEY_BYTES) return json(400, { error: 'The folder path and filename are too long together.' })

    const [source, existing] = await Promise.all([headIfPresent(key), headIfPresent(destination)])
    if (!source && !existing) return json(404, { error: 'The source file no longer exists in storage.' })
    let target = existing
    if (!target) {
      if (!validETag(source.ETag)) return json(409, { error: 'Storage could not verify the source file version.' })
      const result = await s3.send(new CopyObjectCommand({
        Bucket: bucket,
        Key: destination,
        CopySource: copySourcePath(bucket, key),
        CopySourceIfMatch: source.ETag,
        IfNoneMatch: '*',
        MetadataDirective: 'REPLACE',
        Metadata: {
          ...source.Metadata,
          'ghs-move-id': fingerprint,
          'ghs-move-source-etag': source.ETag,
          'ghs-move-source-date': source.LastModified?.toISOString() || '',
        },
        ContentType: source.ContentType,
        ContentEncoding: source.ContentEncoding,
        ContentLanguage: source.ContentLanguage,
        ContentDisposition: source.ContentDisposition,
        CacheControl: source.CacheControl,
        Expires: source.Expires,
        WebsiteRedirectLocation: source.WebsiteRedirectLocation,
      }))
      target = await headIfPresent(destination)
      if (!target || !validETag(result.CopyObjectResult?.ETag) || target.ETag !== result.CopyObjectResult.ETag) {
        return json(409, { error: 'Storage could not verify the destination copy. Retry in the same folder.' })
      }
    }

    const sourceETag = target.Metadata?.['ghs-move-source-etag']
    if (target.Metadata?.['ghs-move-id'] !== fingerprint || !validETag(sourceETag)) {
      return json(409, { error: 'The destination already contains a different file.' })
    }
    if (source) {
      if (source.ETag !== sourceETag || source.ContentLength !== target.ContentLength
        || (source.LastModified?.toISOString() || '') !== target.Metadata['ghs-move-source-date']) {
        return json(409, { error: 'The source file changed. The destination copy was kept.' })
      }
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: sourceETag }))
      } catch {
        return json(409, { error: 'The destination copy was verified, but source removal could not be confirmed. Retry in the same folder.' })
      }
    }
    return json(200, { key: destination, name, size: target.ContentLength, lastModified: target.LastModified ?? new Date().toISOString() })
  }

  async function deleteFolder(folder) {
    const keys = []
    let cursor
    do {
      const result = await s3.send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: ROOT + folder, MaxKeys: 1000, ContinuationToken: cursor,
      }))
      for (const object of result.Contents || []) keys.push(object.Key)
      if (keys.length > MAX_FOLDER_DELETE_OBJECTS) {
        return json(413, {
          error: 'Folder contains too many objects for synchronous deletion',
          objectCount: keys.length,
          maxObjects: MAX_FOLDER_DELETE_OBJECTS,
        })
      }
      cursor = result.NextContinuationToken
    } while (cursor)

    const result = keys.length ? await s3.send(new DeleteObjectsCommand({
      Bucket: bucket,
      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: false },
    })) : {}
    const errors = (result.Errors || []).map(({ Key, Code }) => ({ key: Key, code: Code }))
    return json(errors.length ? 207 : 200, {
      message: errors.length ? 'Folder deletion partially failed' : 'Folder deleted successfully',
      deletedCount: (result.Deleted || []).length,
      errors,
    })
  }

  const currentRoutes = async (event) => {
    try {
      const claims = getPrincipal(event)
      if (!claims) return json(401, { error: 'Unauthorized' })
      const permissions = getPermissions(claims)
      if (isEmployeeRoute(event.routeKey)) return await employeeRoutes(event, claims, permissions)
      const { isAdmin, canWrite, canRead } = permissions
      if (!canRead) return json(403, { error: 'Access denied' })
      if (!bucket) return json(500, {
        code: 'STORAGE_BUCKET_MISSING',
        error: 'The storage Lambda needs its BUCKET_NAME environment variable.',
        requestId: event.requestContext?.requestId,
      })
      const route = event.routeKey

      if (route === 'GET /files') {
        const { folder = '', cursor, limit = '100' } = event.queryStringParameters || {}
        if (!validFolder(folder)) return json(400, { error: 'Invalid folder' })
        if (!/^[1-9]\d{0,3}$/.test(limit) || Number(limit) > 1000) {
          return json(400, { error: 'Choose a listing limit between 1 and 1,000.' })
        }
        return json(200, await listFiles(folder, cursor, Number(limit)))
      }

      let body
      try {
        body = parseBody(event)
      } catch {
        return json(400, { error: 'Invalid JSON' })
      }

      const prepareWord = Object.hasOwn(body, 'upgradeWordKey')
      if (route === 'POST /files/upload-url' && (prepareWord || Object.hasOwn(body, 'completeWordUpgradeKey'))) {
        if (!canWrite) return json(403, { error: 'Word save permission denied.' })
        return await upgradeWord({ body, principal: claims, prepare: prepareWord })
      }

      if (route === 'POST /files/upload-url' && Object.hasOwn(body, 'moveSourceKey')) {
        if (!isAdmin) return json(403, { error: 'Only administrators can move files.' })
        return await moveFile(body)
      }

      const copyViaUpload = route === 'POST /files/upload-url' && Object.hasOwn(body, 'copySourceKey')
      if (route === 'POST /files/copy' || copyViaUpload) {
        if (!canWrite) return json(403, { error: 'Copy permission denied' })
        const key = copyViaUpload ? body.copySourceKey : body.key
        const { folder = '' } = body
        if (!validFileKey(key) || getOriginalFilename(key) === '.folder' || !validFolder(folder)) {
          return json(400, { error: 'Invalid source file or destination folder' })
        }
        const name = getOriginalFilename(key)
        const destination = `${ROOT}${folder}${randomUUID()}-${name}`
        if (Buffer.byteLength(destination) > MAX_KEY_BYTES) return json(400, { error: 'The folder path and filename are too long together.' })
        const metadata = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
        const result = await s3.send(new CopyObjectCommand({
          Bucket: bucket, Key: destination, CopySource: copySourcePath(bucket, key), CopySourceIfMatch: metadata.ETag,
        }))
        return json(201, {
          key: destination, name, size: metadata.ContentLength,
          lastModified: result.CopyObjectResult?.LastModified ?? new Date().toISOString(),
        })
      }

      if (route === 'POST /files/upload-url') {
        if (!canWrite) return json(403, { error: 'Upload permission denied' })
        const { filename, folder = '', size } = body
        if (!validFilename(filename) || !validFolder(folder) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_FILE_SIZE) {
          return json(400, { error: 'Invalid file metadata' })
        }
        const key = `${ROOT}${folder}${randomUUID()}-${filename}`
        if (Buffer.byteLength(key) > MAX_KEY_BYTES) return json(400, { error: 'The folder path and filename are too long together.' })
        const command = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: UPLOAD_CONTENT_TYPE, ContentLength: size })
        const url = await sign(s3, command, { expiresIn: EXPIRES_IN, signableHeaders: new Set(['content-length', 'content-type']) })
        return json(200, { url, key, filename, expiresIn: EXPIRES_IN })
      }

      if (route === 'POST /files/download-url') {
        const { key } = body
        if (!validFileKey(key)) return json(400, { error: 'Invalid file key' })
        const filename = getOriginalFilename(key)
        const command = new GetObjectCommand({
          Bucket: bucket, Key: key, ResponseContentDisposition: getDownloadDisposition(filename),
        })
        const url = await sign(s3, command, { expiresIn: EXPIRES_IN })
        return json(200, { url, filename, expiresIn: EXPIRES_IN, copyViaUploadUrl: canWrite, moveViaUploadUrl: isAdmin })
      }

      if (route === 'DELETE /files') {
        if (!isAdmin) return json(403, { error: 'Only administrators can delete files' })
        const { key } = body
        if (!validFileKey(key)) return json(400, { error: 'Invalid file key' })
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
        return json(200, { message: 'File deleted successfully', key })
      }

      if (route === 'DELETE /folders') {
        if (!isAdmin) return json(403, { error: 'Only administrators can delete folders' })
        const { folder } = body
        if (!validFolder(folder) || folder === '') {
          return json(400, { error: 'Invalid folder. Root deletion is forbidden.' })
        }
        return await deleteFolder(folder)
      }

      return json(404, { error: 'Route not found' })
    } catch (error) {
      const status = error?.$metadata?.httpStatusCode
      const listing = event.routeKey === 'GET /files'
      if (!listing && status === 404) return json(404, { error: 'The file no longer exists in storage' })
      if (!listing && status === 412) return json(409, { error: 'The source file changed. Refresh the folder and try again.' })
      console.error('Storage API error', {
        requestId: event.requestContext?.requestId,
        route: event.routeKey,
        errorName: error?.name,
        awsRequestId: error?.$metadata?.requestId,
        status,
      })
      if (listing) {
        const requestId = event.requestContext?.requestId
        if (status === 403) return json(500, { code: 'STORAGE_LIST_DENIED', error: 'S3 denied the folder listing. Check the Lambda role’s s3:ListBucket permission and bucket policy.', requestId })
        if (status === 404) return json(500, { code: 'STORAGE_BUCKET_NOT_FOUND', error: 'S3 could not find the configured bucket. Check BUCKET_NAME on the storage Lambda.', requestId })
        if (error?.name === 'PermanentRedirect' || error?.name === 'AuthorizationHeaderMalformed') {
          return json(500, { code: 'STORAGE_BUCKET_REGION', error: 'The storage Lambda could not reach the bucket in its configured S3 region.', requestId })
        }
        return json(500, { code: 'STORAGE_LIST_FAILED', error: 'The storage Lambda could not list the folder. Check its CloudWatch logs.', requestId })
      }
      return json(500, { error: 'Internal server error' })
    }
  }

  const replaceUpload = createS3ReplacementUpload({
    s3, bucket, HeadObjectCommand, PutObjectCommand, getSignedUrl: sign,
    authorizeReplacement: (claims, key) =>
      getPermissions(claims).canWrite && validFileKey(key) && getOriginalFilename(key) !== '.folder',
  })
  return withReplacementUpload(currentRoutes, { getPrincipal, replaceUpload, respond: json })
}

export const handler = createStorageHandler()
