import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FilePreviewModal from './FilePreviewModal.jsx'

vi.mock('./TextPreview.jsx', () => ({ default: ({ file }) => <div>Text preview ready for {file.name}</div> }))
vi.mock('./ImagePreview.jsx', () => { throw new TypeError('Failed to fetch dynamically imported module') })
vi.mock('./PdfPreview.jsx', () => ({ default: ({ file }) => <div>PDF preview ready for {file.name}</div> }))
vi.mock('./FileEditorModal.jsx', () => ({ default: ({ file }) => <div role="dialog">Editor ready for {file.name}</div> }))
const { openConverter, destroyConverter, convertWord, renderDocx, scrollToPage, recoverLegacyPreview } = vi.hoisted(() => ({
  openConverter: vi.fn(), destroyConverter: vi.fn(), convertWord: vi.fn(), renderDocx: vi.fn(), scrollToPage: vi.fn(), recoverLegacyPreview: vi.fn(),
}))
vi.mock('@silurus/ooxml/docx', () => ({ DocxScrollViewer: class {
  constructor(_container, options) { this.options = options }
  load(data) { return renderDocx(data, this.options.onVisiblePageChange) }
  fitWidth() {}
  destroy() {}
  scrollToPage = scrollToPage
} }))
vi.mock('../../utils/legacyWordConverter.js', () => ({
  openLegacyWordConverter: openConverter,
  convertWordDocument: convertWord,
}))
vi.mock('../../utils/legacyWordRecovery.js', () => ({ recoverLegacyWordPreview: recoverLegacyPreview }))

const baseProps = { onClose: vi.fn(), onDownload: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn(), hasPrevious: true, hasNext: true }

describe('file preview modal', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('opens an honest unsupported fallback and handles keyboard navigation', async () => {
    const props = { ...baseProps, onClose: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn() }
    render(<FilePreviewModal {...props} file={{ key: 'archive', name: 'records.zip', size: 10, lastModified: '2026-01-01' }} filesApi={{ createPreviewUrl: vi.fn() }} />)
    expect(await screen.findByRole('dialog', { name: /preview records.zip/i })).toBeInTheDocument()
    expect(await screen.findByText('Preview not supported')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    fireEvent.keyDown(document, { key: 'ArrowRight' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(props.onPrevious).toHaveBeenCalledOnce()
    expect(props.onNext).toHaveBeenCalledOnce()
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('shows a retryable error when signed URL generation fails', async () => {
    const filesApi = { createPreviewUrl: vi.fn().mockRejectedValue(new Error('network')) }
    render(<FilePreviewModal {...baseProps} file={{ key: 'image', name: 'scan.png', size: 10, lastModified: '2026-01-01' }} filesApi={filesApi} />)
    await waitFor(() => expect(screen.getByText('Preview unavailable')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /retry preview/i })).toBeInTheDocument()
  })

  it('keeps the file browser and preview controls available when a viewer module fails to load', async () => {
    const file = { key: 'company/scan.png', name: 'scan.png', size: 10 }
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-image' }) }
    const onClose = vi.fn()
    const onDownload = vi.fn()
    render(<><h1>My Files</h1><FilePreviewModal {...baseProps} file={file} filesApi={filesApi}
      onClose={onClose} onDownload={onDownload} /></>, { onCaughtError: vi.fn() })

    expect(await screen.findByRole('alert')).toHaveTextContent('The preview tools failed to load')
    expect(screen.getByRole('heading', { name: 'My Files' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Download original' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
    expect(onDownload).toHaveBeenCalledWith(file)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('opens env files in the text preview renderer', async () => {
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-text' }) }
    render(<div className="page"><FilePreviewModal {...baseProps} file={{ key: 'company/Data/professional portfolio.env', name: 'professional portfolio.env', size: 378, lastModified: '2026-01-01' }} filesApi={filesApi} /></div>)
    expect(await screen.findByText('Text preview ready for professional portfolio.env')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: /preview professional portfolio.env/i }).parentElement).toBe(document.body)
    expect(filesApi.createPreviewUrl).toHaveBeenCalledWith('company/Data/professional portfolio.env', expect.any(AbortSignal))
  })

  it('converts a legacy Word file before opening it in the DOCX viewer', async () => {
    const converter = { initialize: vi.fn().mockResolvedValue(undefined), destroy: destroyConverter }
    openConverter.mockReturnValueOnce(converter)
    recoverLegacyPreview.mockResolvedValueOnce('<p>Recovered draft</p>')
    const converted = new Blob(['converted DOCX'])
    const conversion = Promise.withResolvers()
    convertWord.mockReturnValueOnce(conversion.promise)
    renderDocx.mockImplementationOnce(async (_data, onPage) => onPage(0, 2, true))
    const bytes = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
    const fetch = vi.fn().mockResolvedValue(new Response(bytes))
    vi.stubGlobal('fetch', fetch)
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-doc' }) }
    render(<FilePreviewModal {...baseProps} file={{ key: 'records/letter.doc', name: 'letter.doc', size: 1536, lastModified: '2026-01-01' }} filesApi={filesApi} />)
    expect(await screen.findByRole('region', { name: 'Recovered Word content' })).toHaveTextContent('Recovered draft')
    await act(async () => conversion.resolve(converted))
    expect(await screen.findByText('Page 1 of 2')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Recovered Word content' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download DOCX' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument()
    expect(openConverter).toHaveBeenCalledOnce()
    expect(filesApi.createPreviewUrl).toHaveBeenCalledWith('records/letter.doc', expect.any(AbortSignal))
    expect(fetch).toHaveBeenCalledOnce()
    expect(convertWord).toHaveBeenCalledExactlyOnceWith(converter, bytes.buffer, 'doc', 'docx')
    expect(renderDocx).toHaveBeenCalledWith(await converted.arrayBuffer(), expect.any(Function))
    fireEvent.click(screen.getByRole('button', { name: 'Next Word page' }))
    expect(scrollToPage).toHaveBeenCalledWith(1)
    expect(openConverter).toHaveBeenCalledOnce()
  })

  it('opens the legacy reading view during conversion and keeps it open when conversion fails', async () => {
    const conversion = Promise.withResolvers()
    openConverter.mockReturnValueOnce({ initialize: vi.fn(), destroy: destroyConverter })
    convertWord.mockReturnValueOnce(conversion.promise)
    recoverLegacyPreview.mockResolvedValueOnce('<table><tbody><tr><td>Recovered report</td></tr></tbody></table>')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))))
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-doc' }) }
    render(<FilePreviewModal {...baseProps} canEdit file={{ key: 'records/letter.doc', name: 'letter.doc', size: 8 }} filesApi={filesApi} />)
    const recovered = await screen.findByRole('region', { name: 'Recovered Word content' })
    expect(within(recovered).getByRole('cell', { name: 'Recovered report' })).toBeInTheDocument()
    expect(screen.getByText('Preparing the full DOCX layout…')).toBeInTheDocument()
    await act(async () => conversion.reject(new Error('LEGACY_EDIT_CONVERSION_FAILED')))
    expect(screen.getByText(/full layout unavailable/i)).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Recovered Word content' })).toBeInTheDocument()
    expect(renderDocx).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Upload DOCX revision' }))
    expect(await screen.findByText('Editor ready for letter.doc')).toBeInTheDocument()
  })

  it('identifies a password-protected DOC and cancels conversion', async () => {
    openConverter.mockReturnValueOnce({ initialize: () => new Promise(() => {}), destroy: destroyConverter })
    recoverLegacyPreview.mockRejectedValueOnce(new Error('LEGACY_EDIT_ENCRYPTED'))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1))))
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-doc' }) }
    render(<FilePreviewModal {...baseProps} file={{ key: 'records/locked.doc', name: 'locked.doc', size: 8 }} filesApi={filesApi} />)
    expect(await screen.findByText(/this word document is password-protected/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload DOCX revision' })).not.toBeInTheDocument()
    expect(destroyConverter).toHaveBeenCalledOnce()
  })

  it('opens DOCX directly and allows retry after a renderer failure', async () => {
    renderDocx.mockRejectedValueOnce(new Error('renderer unavailable'))
      .mockImplementationOnce(async (_data, onPage) => onPage(0, 1, true))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(Uint8Array.of(0x50, 0x4b, 0x03, 0x04))))
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-doc' }) }
    render(<FilePreviewModal {...baseProps} file={{ key: 'letter.docx', name: 'letter.docx', size: 4 }} filesApi={filesApi} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry preview' }))
    expect(await screen.findByText('Page 1 of 1')).toBeInTheDocument()
    expect(openConverter).not.toHaveBeenCalled()
  })

  it('offers a plain Download action for PDFs even with stale Word metadata', async () => {
    const onDownload = vi.fn()
    const file = { key: 'company/report.pdf', name: 'report.pdf', mimeType: 'application/msword', size: 8 }
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-pdf' }) }
    render(<FilePreviewModal {...baseProps} onDownload={onDownload} file={file} filesApi={filesApi} />)
    expect(await screen.findByText('PDF preview ready for report.pdf')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Download' }))
    expect(onDownload).toHaveBeenCalledWith(file)
    expect(screen.queryByText('Download for Word')).not.toBeInTheDocument()
  })

  it('only exposes the editor to users with edit permission', async () => {
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-text' }) }
    const { rerender } = render(<FilePreviewModal {...baseProps} canEdit file={{ key: 'notes.txt', name: 'notes.txt', size: 10 }} filesApi={filesApi} />)
    const editButton = await screen.findByRole('button', { name: /edit/i })
    fireEvent.click(editButton)
    expect(await screen.findByText('Editor ready for notes.txt')).toBeInTheDocument()
    rerender(<FilePreviewModal {...baseProps} canEdit={false} file={{ key: 'notes.txt', name: 'notes.txt', size: 10 }} filesApi={filesApi} />)
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument()
  })
})
