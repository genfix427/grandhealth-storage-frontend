import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FileEditorModal from './FileEditorModal.jsx'
import { PREVIEW_KINDS } from '../../utils/previewTypes.js'

const wordMocks = vi.hoisted(() => ({
  importDocx: vi.fn().mockResolvedValue('<p>Imported report</p>'),
  setDocument: vi.fn(),
  destroy: vi.fn(),
  toBlob: vi.fn().mockResolvedValue(new Blob(['edited docx'])),
  onUpdate: null,
}))
const legacyMocks = vi.hoisted(() => ({
  converter: { initialize: vi.fn(), destroy: vi.fn() },
  convert: vi.fn(),
  recover: vi.fn(),
}))

vi.mock('../../utils/legacyWordConverter.js', () => ({
  openLegacyWordConverter: () => legacyMocks.converter,
  convertWordDocument: legacyMocks.convert,
}))

vi.mock('../../utils/legacyWordRecovery.js', () => ({
  recoverLegacyWordHtml: legacyMocks.recover,
}))

vi.mock('@raazkhnl/rk-editor-ui', () => ({
  EditorShell: class {
    constructor(options) {
      wordMocks.onUpdate = options.onUpdate
      this.editor = {
        setDocument: wordMocks.setDocument,
        styleManager: {},
        getJSON: () => ({ type: 'doc', content: [] }),
        getPageLayout: () => ({ pageSize: 'Letter' }),
      }
    }
    destroy() { wordMocks.destroy() }
  },
}))

vi.mock('@raazkhnl/rk-editor-core', () => ({
  ImportEngine: class { importDocx(...args) { return wordMocks.importDocx(...args) } },
  ExportEngine: class { toBlob(...args) { return wordMocks.toBlob(...args) } },
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('file editor', () => {
  it('edits text and replaces the existing secure cloud file', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('original text', {
      status: 200, headers: { 'content-length': '13', etag: '"original"' },
    })))
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const filesApi = {
      createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/notes' }),
      replaceFile: vi.fn().mockResolvedValue({ key: 'company/notes.txt', etag: '"saved"' }),
    }
    const onSaved = vi.fn()
    render(<FileEditorModal file={{ key: 'company/notes.txt', name: 'notes.txt', size: 13 }} kind={PREVIEW_KINDS.TEXT} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} onSaved={onSaved} />)
    const editor = await screen.findByRole('textbox', { name: /edit contents/i })
    fireEvent.change(editor, { target: { value: 'updated text' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(filesApi.replaceFile).toHaveBeenCalledWith(expect.objectContaining({
      key: 'company/notes.txt', filename: 'notes.txt', folder: '', data: expect.any(Blob), expectedETag: '"original"',
    })))
    expect(onSaved).toHaveBeenCalled()
    expect(await screen.findByText(/saved changes to notes.txt/i)).toBeInTheDocument()
    fireEvent.change(editor, { target: { value: 'second edit' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(filesApi.replaceFile).toHaveBeenNthCalledWith(2, expect.objectContaining({ expectedETag: '"saved"' })))
  })

  it('keeps the exported changes available to download after a cloud save is rejected', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('original text')))
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const file = { key: 'company/Reports/notes.txt', name: 'notes.txt', size: 13 }
    const filesApi = {
      createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/notes' }),
      replaceFile: vi.fn().mockRejectedValue(new Error('The storage API issued a new file key.')),
    }
    const onSaved = vi.fn()
    render(<FileEditorModal file={file} kind={PREVIEW_KINDS.TEXT} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} onSaved={onSaved} />)
    const editor = await screen.findByRole('textbox', { name: /edit contents/i })
    fireEvent.change(editor, { target: { value: 'updated' } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    expect(await screen.findByRole('button', { name: /download edited file/i })).toBeEnabled()
    expect(editor).toHaveValue('updated')
    expect(onSaved).not.toHaveBeenCalled()
    fireEvent.change(editor, { target: { value: 'edit again' } })
    expect(screen.queryByRole('button', { name: /download edited file/i })).not.toBeInTheDocument()
  })

  it('supports revised copies for binary formats while enforcing the extension', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const filesApi = { replaceFile: vi.fn().mockResolvedValue({ key: 'company/scan.pdf' }) }
    const { container } = render(<FileEditorModal file={{ key: 'company/scan.pdf', name: 'scan.pdf', size: 100 }} kind={PREVIEW_KINDS.PDF} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} />)
    const input = container.querySelector('input[type="file"]')
    fireEvent.change(input, { target: { files: [new File(['bad'], 'scan.docx')] } })
    expect(await screen.findByText(/choose a .pdf file/i)).toBeInTheDocument()
    fireEvent.change(input, { target: { files: [new File(['revised'], 'scan-revised.pdf')] } })
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(filesApi.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ key: 'company/scan.pdf', filename: 'scan.pdf', data: expect.any(File) })))
  })

  it('defaults to desktop Word and uploads its revision with the downloaded original’s version', async () => {
    wordMocks.importDocx.mockClear()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('original document', { headers: { etag: '"downloaded-version"' } })))
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:original-document')
      static revokeObjectURL = vi.fn()
    })
    const clickDownload = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const file = { key: 'company/Reports/sample.doc', name: 'sample.doc', size: 17 }
    const filesApi = {
      createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/sample.doc' }),
      upgradeWordFile: vi.fn().mockResolvedValue({ key: 'company/Reports/sample.docx', replacedKey: file.key }),
    }
    const onSaved = vi.fn()
    const { container } = render(<FileEditorModal file={file} kind={PREVIEW_KINDS.LEGACY_DOC} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} onSaved={onSaved} />)

    expect(screen.getByText('Microsoft Word desktop')).toBeInTheDocument()
    expect(filesApi.createPreviewUrl).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Download for Word' }))
    await waitFor(() => expect(clickDownload).toHaveBeenCalledOnce())
    const revised = new File(['Word-saved revision'], 'sample-revised.docx')
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [revised] } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(filesApi.upgradeWordFile).toHaveBeenCalledWith(expect.objectContaining({
      key: file.key, filename: 'sample.docx', data: revised, expectedETag: '"downloaded-version"',
    }))
    expect(wordMocks.importDocx).not.toHaveBeenCalled()
  })

  it('opens DOCX files in the browser editor and saves an exported DOCX revision', async () => {
    wordMocks.toBlob.mockResolvedValue(new Blob(['edited docx']))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('docx bytes', { status: 200, headers: { 'content-length': '10' } })))
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const filesApi = {
      createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/report' }),
      replaceFile: vi.fn().mockResolvedValue({ key: 'company/report.docx' }),
    }
    render(<FileEditorModal file={{ key: 'company/report.docx', name: 'report.docx', size: 10 }} kind={PREVIEW_KINDS.DOCX} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit in browser' }))
    await waitFor(() => expect(wordMocks.importDocx).toHaveBeenCalledWith(expect.objectContaining({ name: 'report.docx' })))
    expect(screen.queryByText(/native app workflow/i)).not.toBeInTheDocument()
    act(() => wordMocks.onUpdate())
    const saveButton = screen.getByRole('button', { name: /save changes/i })
    await waitFor(() => expect(saveButton).toBeEnabled())
    fireEvent.click(saveButton)
    await waitFor(() => expect(filesApi.replaceFile).toHaveBeenCalledWith(expect.objectContaining({ key: 'company/report.docx', filename: 'report.docx', data: expect.any(Blob) })))
  })

  it('opens a legacy Word file from a nested folder and saves edits as DOCX', async () => {
    wordMocks.importDocx.mockClear()
    const doc = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    const editedDocx = new Blob(['edited DOCX export'])
    wordMocks.toBlob.mockResolvedValueOnce(editedDocx)
    legacyMocks.convert.mockClear().mockResolvedValueOnce(new Blob(['intermediate docx']))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(doc)))
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const file = { key: 'company/Reports 2026/Team A/-Report, A.DOC', name: '-Report, A.DOC', size: doc.byteLength }
    const filesApi = {
      createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/legacy-report' }),
      upgradeWordFile: vi.fn().mockResolvedValue({ key: file.key.replace(/\.doc$/i, '.docx'), replacedKey: file.key }),
    }
    render(<FileEditorModal file={file} kind={PREVIEW_KINDS.LEGACY_DOC} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit in browser' }))
    await waitFor(() => expect(wordMocks.importDocx).toHaveBeenCalledWith(expect.objectContaining({ name: '-Report, A.docx' })))
    expect(filesApi.createPreviewUrl).toHaveBeenCalledWith(file.key, expect.any(AbortSignal))
    expect(legacyMocks.convert).toHaveBeenNthCalledWith(1, legacyMocks.converter, expect.any(ArrayBuffer), 'doc', 'docx')
    expect(screen.queryByText(/native app workflow/i)).not.toBeInTheDocument()
    act(() => wordMocks.onUpdate())
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
    await waitFor(() => expect(filesApi.upgradeWordFile).toHaveBeenCalledWith({
      key: file.key, filename: '-Report, A.docx', data: editedDocx, operationId: expect.any(String),
    }))
    expect(legacyMocks.convert).toHaveBeenCalledOnce()
  })

  it('recovers editable content after a legacy import crash and confirms before replacing the original', async () => {
    const doc = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
    const editedDocx = new Blob(['recovered DOCX export'])
    wordMocks.toBlob.mockResolvedValueOnce(editedDocx)
    legacyMocks.convert.mockRejectedValueOnce(new Error('LEGACY_EDIT_CONVERSION_FAILED'))
    legacyMocks.recover.mockResolvedValueOnce('<p>Recovered report</p>')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(doc)))
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('confirm', confirm)
    const file = { key: 'company/Reports/Team/sample.doc', name: 'sample.doc', size: doc.byteLength }
    const filesApi = {
      createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/legacy-report' }),
      upgradeWordFile: vi.fn().mockResolvedValue({ key: file.key.replace(/\.doc$/i, '.docx'), replacedKey: file.key }),
    }
    render(<FileEditorModal file={file} kind={PREVIEW_KINDS.LEGACY_DOC} filesApi={filesApi} onClose={vi.fn()} onDownload={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Edit in browser' }))
    expect(await screen.findByText(/recovered content. review it/i)).toBeInTheDocument()
    expect(wordMocks.setDocument).toHaveBeenCalledWith('<p>Recovered report</p>')
    act(() => wordMocks.onUpdate())
    const save = screen.getByRole('button', { name: /save changes/i })
    fireEvent.click(save)
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('replaces the original with the recovered content'))
    expect(filesApi.upgradeWordFile).not.toHaveBeenCalled()
    fireEvent.click(save)
    await waitFor(() => expect(filesApi.upgradeWordFile).toHaveBeenCalledWith({
      key: file.key, filename: 'sample.docx', data: editedDocx, operationId: expect.any(String),
    }))
  })
})
