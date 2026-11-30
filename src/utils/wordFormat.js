const ZIP_SIGNATURES = new Set(['504b0304', '504b0506', '504b0708'])
const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

export function isZipDocument(buffer) {
  if (!buffer || buffer.byteLength < 4) return false
  const signature = Array.from(new Uint8Array(buffer, 0, 4))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
  return ZIP_SIGNATURES.has(signature)
}

export function isOleDocument(buffer) {
  if (!buffer || buffer.byteLength < OLE_SIGNATURE.length) return false
  const bytes = new Uint8Array(buffer, 0, OLE_SIGNATURE.length)
  return OLE_SIGNATURE.every((byte, index) => bytes[index] === byte)
}
