import { createHash } from 'node:crypto'
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'

export const WORD_STAGING_FOLDER = '.ghs-word-staging/'
const stagingPrefix = `company/${WORD_STAGING_FOLDER}`
const operationPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const uploadType = 'application/octet-stream'
const hash = (values) => createHash('sha256').update(JSON.stringify(values)).digest('hex')
const version = (file) => hash([file.ETag, file.VersionId, file.LastModified?.toISOString(), file.ContentLength])

export function createWordUpgrade({ s3, bucket, sign, headIfPresent, validFileKey, validETag, copySourcePath, getOriginalFilename, maxSize, expiresIn, json }) {
  const fail = (status, code, error) => json(status, { code, error })
  const conflict = () => fail(409, 'WORD_UPGRADE_CONFLICT', 'The original Word file changed. Reopen it before saving, or download your edits as DOCX.')
  const collision = () => fail(409, 'WORD_DOCX_EXISTS', 'A DOCX with this storage name already exists. Download your edits as DOCX.')
  const pending = () => fail(409, 'WORD_UPGRADE_PENDING', 'The DOCX was written. Retry from this dialog to finish updating the folder.')

  return async ({ body, principal, prepare }) => {
    const key = prepare ? body.upgradeWordKey : body.completeWordUpgradeKey
    const { operationId, size, expectedETag } = body
    if (!validFileKey(key) || !/\.doc$/i.test(key) || typeof operationId !== 'string' || !operationPattern.test(operationId)) {
      return fail(400, 'WORD_UPGRADE_INVALID', 'Choose an existing DOC file to save as DOCX.')
    }
    const target = `${key.slice(0, -4)}.docx`
    if (!validFileKey(target)) return fail(400, 'WORD_UPGRADE_INVALID', 'The filename is too long to save as DOCX.')

    const id = hash([principal.sub, key, operationId])
    const stagingKey = `${stagingPrefix}${id}.docx`
    const [original, existing] = await Promise.all([headIfPresent(key), headIfPresent(target)])
    if (existing && existing.Metadata?.['ghs-word-upgrade'] !== id) return collision()

    if (prepare) {
      if (existing) return json(200, { upgrade: true, key: target, uploaded: true })
      if (!Number.isInteger(size) || size <= 0 || size > maxSize) {
        return fail(400, 'WORD_UPGRADE_SIZE', 'The DOCX must be between 1 byte and 100 MB.')
      }
      if (!original) return fail(404, 'WORD_UPGRADE_NOT_FOUND', 'The original DOC file is no longer in storage.')
      if (!validETag(original.ETag) || (expectedETag && expectedETag !== original.ETag)) return conflict()
      const url = await sign(s3, new PutObjectCommand({
        Bucket: bucket, Key: stagingKey, ContentType: uploadType, ContentLength: size,
        Metadata: { 'ghs-doc-version': version(original) },
      }), { expiresIn, signableHeaders: new Set(['content-length', 'content-type']) })
      return json(200, { upgrade: true, key: target, url })
    }

    let saved = existing
    if (!saved) {
      if (!original) return fail(404, 'WORD_UPGRADE_NOT_FOUND', 'The original DOC file is no longer in storage.')
      const uploaded = await headIfPresent(stagingKey)
      if (!uploaded || !validETag(uploaded.ETag) || !Number.isInteger(uploaded.ContentLength)
        || uploaded.ContentLength < 4 || uploaded.ContentLength > maxSize) {
        return fail(409, 'WORD_UPGRADE_UPLOAD_MISSING', 'Upload the DOCX again before completing the save.')
      }
      if (!validETag(original.ETag) || uploaded.Metadata?.['ghs-doc-version'] !== version(original)) return conflict()
      const header = await s3.send(new GetObjectCommand({
        Bucket: bucket, Key: stagingKey, IfMatch: uploaded.ETag, Range: 'bytes=0-3',
      }))
      const signature = Buffer.from(await header.Body.transformToByteArray())
      if (!signature.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
        return fail(400, 'WORD_UPGRADE_INVALID_EXPORT', 'The revised file is not a valid DOCX export.')
      }

      const copy = await s3.send(new CopyObjectCommand({
        Bucket: bucket, Key: target, CopySource: copySourcePath(bucket, stagingKey),
        CopySourceIfMatch: uploaded.ETag, IfNoneMatch: '*', MetadataDirective: 'REPLACE', ContentType: docxType,
        Metadata: { 'ghs-word-upgrade': id, 'ghs-doc-version': version(original) },
      }))
      saved = await headIfPresent(target)
      if (!saved || saved.ETag !== copy.CopyObjectResult?.ETag) return pending()
    }

    if (!saved || !validETag(saved.ETag) || saved.Metadata?.['ghs-word-upgrade'] !== id) return pending()
    if (original) {
      if (!validETag(original.ETag) || saved.Metadata['ghs-doc-version'] !== version(original)) return conflict()
      try {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: original.ETag }))
      } catch {
        return pending()
      }
    }

    try {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: stagingKey }))
    } catch (error) {
      console.warn('Word staging cleanup failed', { errorName: error?.name })
    }
    return json(200, {
      upgrade: true, key: target, replacedKey: key, filename: getOriginalFilename(target),
      size: saved.ContentLength, etag: saved.ETag,
    })
  }
}
