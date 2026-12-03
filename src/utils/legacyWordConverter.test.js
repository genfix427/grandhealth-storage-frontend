import { describe, expect, it, vi } from 'vitest'
import { convertWordDocument } from './legacyWordConverter.js'

describe('legacy Word export', () => {
  it('preserves binary Word bytes returned by the worker', async () => {
    const bytes = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x20)
    const converter = { convert: vi.fn().mockResolvedValue(bytes) }
    const output = await convertWordDocument(converter, new ArrayBuffer(8), 'docx', 'doc')
    expect(output.type).toBe('application/msword')
    expect(new Uint8Array(await output.arrayBuffer())).toEqual(bytes)
  })

  it('rejects a ZIP response when a binary DOC is required', async () => {
    const converter = { convert: vi.fn().mockResolvedValue(Uint8Array.of(0x50, 0x4b, 0x03, 0x04)) }
    await expect(convertWordDocument(converter, new ArrayBuffer(8), 'docx', 'doc')).rejects.toThrow('LEGACY_EDIT_INVALID_EXPORT')
  })

  it('validates PDF output for document layout preview', async () => {
    const converter = { convert: vi.fn().mockResolvedValue(new TextEncoder().encode('%PDF-1.7')) }
    const buffer = new ArrayBuffer(8)
    const output = await convertWordDocument(converter, buffer, 'docx', 'pdf')
    expect(output.type).toBe('application/pdf')
    expect(converter.convert).toHaveBeenCalledWith(buffer, { inputFormat: 'docx', outputFormat: 'pdf' })
    converter.convert.mockResolvedValue(Uint8Array.of(0x50, 0x4b, 0x03, 0x04))
    await expect(convertWordDocument(converter, buffer, 'docx', 'pdf')).rejects.toThrow('LEGACY_EDIT_INVALID_EXPORT')
  })
})
