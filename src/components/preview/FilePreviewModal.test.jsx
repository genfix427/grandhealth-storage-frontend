import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FilePreviewModal from './FilePreviewModal.jsx'

vi.mock('./TextPreview.jsx', () => ({ default: ({ file }) => <div>Text preview ready for {file.name}</div> }))
vi.mock('./LegacyWordPreview.jsx', () => ({ default: ({ file }) => <div>Legacy Word preview ready for {file.name}</div> }))
vi.mock('./FileEditorModal.jsx', () => ({ default: ({ file }) => <div role="dialog">Editor ready for {file.name}</div> }))
const { openConverter, destroyConverter } = vi.hoisted(() => ({ openConverter: vi.fn(), destroyConverter: vi.fn() }))
vi.mock('../../utils/legacyWordConverter.js', () => ({
  openLegacyWordConverter: openConverter,
  convertWordDocument: vi.fn(),
}))

const baseProps = { onClose: vi.fn(), onDownload: vi.fn(), onPrevious: vi.fn(), onNext: vi.fn(), hasPrevious: true, hasNext: true }

describe('file preview modal', () => {
  afterEach(() => vi.unstubAllGlobals())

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

  it('opens env files in the text preview renderer', async () => {
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-text' }) }
    render(<div className="page"><FilePreviewModal {...baseProps} file={{ key: 'company/Data/professional portfolio.env', name: 'professional portfolio.env', size: 378, lastModified: '2026-01-01' }} filesApi={filesApi} /></div>)
    expect(await screen.findByText('Text preview ready for professional portfolio.env')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: /preview professional portfolio.env/i }).parentElement).toBe(document.body)
    expect(filesApi.createPreviewUrl).toHaveBeenCalledWith('company/Data/professional portfolio.env', expect.any(AbortSignal))
  })

  it('waits for the page layout and only displays a quick preview when requested', async () => {
    openConverter.mockReturnValueOnce({ initialize: () => new Promise(() => {}), destroy: destroyConverter })
    const bytes = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
    const fetch = vi.fn().mockResolvedValue(new Response(bytes))
    vi.stubGlobal('fetch', fetch)
    const filesApi = { createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/private-doc' }) }
    render(<FilePreviewModal {...baseProps} file={{ key: 'records/letter.doc', name: 'letter.doc', size: 1536, lastModified: '2026-01-01' }} filesApi={filesApi} />)
    expect(await screen.findByText('Preparing the document page layout…')).toBeInTheDocument()
    expect(screen.queryByText('Legacy Word preview ready for letter.doc')).not.toBeInTheDocument()
    expect(openConverter).toHaveBeenCalledOnce()
    expect(filesApi.createPreviewUrl).toHaveBeenCalledWith('records/letter.doc', expect.any(AbortSignal))
    expect(fetch).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Show quick preview' }))
    expect(screen.getByText('Legacy Word preview ready for letter.doc')).toBeInTheDocument()
    expect(screen.getByText(/formatting may differ/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show page layout' }))
    expect(screen.getByText('Preparing the document page layout…')).toBeInTheDocument()
    expect(openConverter).toHaveBeenCalledOnce()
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
