const MAX_REPLACEMENT_SIZE = 100 * 1024 * 1024
const EXPIRATION_SECONDS = 300
const UPLOAD_ROUTE = 'POST /files/upload-url'

class ReplacementError extends Error {
  constructor(statusCode, code, message) {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}

function isFileKey(key) {
  if (typeof key !== 'string' || !key.startsWith('company/') || Buffer.byteLength(key) > 1024) return false
  if (key.includes('\\') || [...key].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return false
  const segments = key.split('/')
  return segments.every((segment) => segment && segment !== '.' && segment !== '..') && segments.at(-1) !== '.folder'
}

// Call only from the authenticated upload-URL route, before allocating new keys.
export function createReplacementUpload({ authorizeReplacement, headObject, signPut }) {
  return async ({ replaceKey: key, size, expectedETag }, principal) => {
    if (!isFileKey(key)) {
      throw new ReplacementError(400, 'INVALID_REPLACEMENT_KEY', 'Choose an existing file in this workspace.')
    }
    if (!Number.isInteger(size) || size <= 0 || size > MAX_REPLACEMENT_SIZE) {
      throw new ReplacementError(400, 'INVALID_REPLACEMENT_SIZE', 'The replacement must be between 1 byte and 100 MB.')
    }
    if (!principal || await authorizeReplacement(principal, key) !== true) {
      throw new ReplacementError(403, 'REPLACEMENT_FORBIDDEN', 'You do not have permission to replace this file.')
    }
    let current
    try {
      current = await headObject(key)
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404) {
        throw new ReplacementError(404, 'REPLACEMENT_NOT_FOUND', 'This file no longer exists in storage.')
      }
      throw error
    }
    const ifMatch = current?.ETag
    if (typeof ifMatch !== 'string' || !/^"[^"\s]+"$/u.test(ifMatch)) {
      throw new ReplacementError(502, 'INVALID_OBJECT_VERSION', 'Storage did not provide the current file version.')
    }
    if (expectedETag != null && expectedETag !== ifMatch) {
      throw new ReplacementError(409, 'REPLACEMENT_CONFLICT', 'The file changed in cloud storage. Download your edits, then reopen the latest file before saving again.')
    }
    const url = await signPut({
      key,
      size,
      contentType: 'application/octet-stream',
      expiresIn: EXPIRATION_SECONDS,
      ifMatch,
    })
    return { url, key, expiresIn: EXPIRATION_SECONDS, ifMatch }
  }
}

export function createS3ReplacementUpload({
  s3, bucket, HeadObjectCommand, PutObjectCommand, getSignedUrl, authorizeReplacement,
}) {
  return createReplacementUpload({
    authorizeReplacement,
    headObject: (key) => s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })),
    async signPut({ key, size, contentType, expiresIn, ifMatch }) {
      const requiredHeaders = ['content-length', 'content-type', 'if-match']
      const command = new PutObjectCommand({
        Bucket: bucket, Key: key, ContentLength: size, ContentType: contentType, IfMatch: ifMatch,
      })
      // Older runtime-bundled SDKs can omit the IfMatch input during serialization.
      command.middlewareStack.add((next) => (args) => {
        args.request.headers['if-match'] = ifMatch
        return next(args)
      }, { step: 'build', name: 'setReplacementIfMatch' })
      const url = await getSignedUrl(
        s3,
        command,
        { expiresIn, signableHeaders: new Set(requiredHeaders) },
      )
      const signedHeaders = new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';') || []
      if (!requiredHeaders.every((header) => signedHeaders.includes(header))) {
        throw new ReplacementError(502, 'INVALID_REPLACEMENT_SIGNATURE', 'Storage could not sign a conditional replacement.')
      }
      return url
    },
  })
}

function json(statusCode, value) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(value),
  }
}

export function withReplacementUpload(existingHandler, { getPrincipal, replaceUpload, respond = json }) {
  return async (event, context) => {
    const method = event.requestContext?.http?.method || event.httpMethod
    const path = event.rawPath || event.path || event.resource
    if (event.routeKey !== UPLOAD_ROUTE && `${method} ${path}` !== UPLOAD_ROUTE) {
      return existingHandler(event, context)
    }

    let body
    try {
      const source = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
      body = JSON.parse(source)
    } catch {
      return existingHandler(event, context)
    }
    if (!body || !Object.hasOwn(body, 'replaceKey')) return existingHandler(event, context)

    try {
      const principal = await getPrincipal(event)
      if (!principal) return respond(401, { code: 'SESSION_EXPIRED', error: 'Please sign in again.' })
      return respond(200, await replaceUpload(body, principal))
    } catch (error) {
      if (error instanceof ReplacementError) {
        return respond(error.statusCode, { code: error.code, error: error.message })
      }
      console.error('Replacement presign failed', { requestId: event.requestContext?.requestId })
      return respond(500, { code: 'REPLACEMENT_PRESIGN_FAILED', error: 'Cloud storage could not prepare this replacement.' })
    }
  }
}
