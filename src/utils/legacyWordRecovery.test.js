import { describe, expect, it, vi } from 'vitest'
import { recoverLegacyWordPreview, sanitizeRecoveredWordHtml } from './legacyWordRecovery.js'
import { readLegacyWord } from './readLegacyWord.js'

vi.mock('./readLegacyWord.js', () => ({ readLegacyWord: vi.fn() }))

describe('legacy Word recovery', () => {
  it('retains editable text, basic styles and embedded raster images', () => {
    const html = sanitizeRecoveredWordHtml(
      '<table><tr><td><p style="text-align:center">Recovery</p></td></tr></table>' +
      '<img src="data:image/png;base64,AAAA" alt="Chart">',
    )
    expect(html).toContain('<table>')
    expect(html).toContain('text-align: center')
    expect(html).toContain('data:image/png;base64,AAAA')
  })

  it('removes external resources, active content, and unsafe styling', () => {
    const html = sanitizeRecoveredWordHtml(
      '<p onclick="alert(1)" style="background-image:url(https://example.test/a)">Text</p>' +
      '<a href="https://example.test/link">Link</a><img src="https://example.test/image">' +
      '<script>bad()</script>',
    )
    expect(html).toBe('<p>Text</p>Link')
  })

  it('retains table column widths across merged cells and rows', () => {
    const html = sanitizeRecoveredWordHtml(
      '<table><colgroup><col style="width:90px"><col style="width:160px"><col style="width:100px"></colgroup>' +
      '<tbody><tr><td rowspan="2">Section</td><td colspan="2">Measurements</td></tr>' +
      '<tr><td>Reading</td><td>Unit</td></tr></tbody></table>',
    )
    const table = new DOMParser().parseFromString(html, 'text/html').querySelector('table')
    expect(Array.from(table.rows[0].cells, (cell) => cell.getAttribute('colwidth'))).toEqual(['90', '160,100'])
    expect(Array.from(table.rows[1].cells, (cell) => cell.getAttribute('colwidth'))).toEqual(['160', '100'])
  })

  it('fails if there is no recovered content to review', () => {
    expect(() => sanitizeRecoveredWordHtml('<p> &nbsp; </p>')).toThrow('LEGACY_EDIT_RECOVERY_FAILED')
  })

  it('keeps embedded vector images in read-only previews and removes external images', async () => {
    const vector = 'data:image/svg+xml;base64,PHN2Zy8+'
    readLegacyWord.mockResolvedValueOnce({ html: `<img src="${vector}" alt="Chart" onload="bad()"><img src="https://example.test/external">` })
    const html = await recoverLegacyWordPreview(new ArrayBuffer(8), new AbortController().signal)
    expect(html).toBe(`<img src="${vector}" alt="Chart">`)
  })
})
