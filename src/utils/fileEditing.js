import { getFileExtension } from './fileTypes.js'

export const DIRECT_EDIT_KINDS = new Set(['text', 'spreadsheet', 'docx', 'legacy-doc'])

export function canEditInBrowser(kind) {
  return DIRECT_EDIT_KINDS.has(kind)
}

export function folderFromObjectKey(key = '') {
  const clean = String(key).replace(/^company\//, '').replace(/^\/+/, '')
  const parts = clean.split('/').filter(Boolean)
  parts.pop()
  return parts.length ? `${parts.join('/')}/` : ''
}

export function hasMatchingExtension(originalName, revisedName) {
  return getFileExtension(originalName) === getFileExtension(revisedName)
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function textMimeType(name = '') {
  const extension = getFileExtension(name)
  if (extension === 'json') return 'application/json;charset=utf-8'
  if (extension === 'xml') return 'application/xml;charset=utf-8'
  if (extension === 'csv') return 'text/csv;charset=utf-8'
  if (extension === 'md') return 'text/markdown;charset=utf-8'
  return 'text/plain;charset=utf-8'
}
