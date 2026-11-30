import { describe, expect, it } from 'vitest'
import { canEditInBrowser, folderFromObjectKey, hasMatchingExtension } from './fileEditing.js'

describe('file editing helpers', () => {
  it('derives backend-relative folders from object keys', () => {
    expect(folderFromObjectKey('company/reports/2026/id-file.txt')).toBe('reports/2026/')
    expect(folderFromObjectKey('company/id-file.txt')).toBe('')
  })

  it('only claims direct browser editing for safe round-trip formats', () => {
    expect(canEditInBrowser('text')).toBe(true)
    expect(canEditInBrowser('spreadsheet')).toBe(true)
    expect(canEditInBrowser('docx')).toBe(true)
    expect(canEditInBrowser('pdf')).toBe(false)
    expect(hasMatchingExtension('scan.PDF', 'scan-updated.pdf')).toBe(true)
  })
})
