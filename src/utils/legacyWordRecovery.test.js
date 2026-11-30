import { describe, expect, it } from 'vitest'
import { sanitizeRecoveredWordHtml } from './legacyWordRecovery.js'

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

  it('fails if there is no recovered content to review', () => {
    expect(() => sanitizeRecoveredWordHtml('<p> &nbsp; </p>')).toThrow('LEGACY_EDIT_RECOVERY_FAILED')
  })
})
