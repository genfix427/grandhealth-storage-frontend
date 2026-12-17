import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import WordBatchConversion from './WordBatchConversion.jsx'

const { openConverter, convertDocument, fetchContent } = vi.hoisted(() => ({
  openConverter: vi.fn(), convertDocument: vi.fn(), fetchContent: vi.fn(),
}))

vi.mock('../../utils/legacyWordConverter.js', () => ({
  openLegacyWordConverter: openConverter, convertWordDocument: convertDocument,
}))
vi.mock('../../utils/previewHelpers.js', () => ({ fetchPreviewContent: fetchContent, previewErrorMessage: (error) => error.message }))

it('converts only the selected DOC, and resumes an interrupted cloud save with the same operation ID', async () => {
  const files = [
    { key: 'company/Reports/sample.doc', name: 'sample.doc' },
    { key: 'company/Reports/other.doc', name: 'other.doc' },
    { key: 'company/Reports/modern.docx', name: 'modern.docx' },
  ]
  const saved = { key: 'company/Reports/sample.docx', replacedKey: files[0].key, filename: 'sample.docx' }
  const bytes = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1).buffer
  const converter = { initialize: vi.fn(), destroy: vi.fn() }
  const data = new Blob(['converted sample'])
  openConverter.mockReturnValue(converter)
  convertDocument.mockResolvedValue(data)
  fetchContent.mockResolvedValue({ buffer: bytes, etag: '"original"' })
  const filesApi = {
    createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/sample' }),
    upgradeWordFile: vi.fn().mockRejectedValueOnce(Object.assign(new Error('Retry the save'), { code: 'WORD_UPGRADE_PENDING' })),
    completeWordUpgrade: vi.fn().mockResolvedValue(saved),
  }
  const onConverted = vi.fn()
  render(<WordBatchConversion folder="Reports/" files={files} selectedFiles={[files[0], files[2]]} folderComplete filesApi={filesApi} onConverted={onConverted} />)
  fireEvent.click(screen.getByRole('button', { name: 'Convert 1 selected DOC file' }))
  expect(screen.queryByText('other.doc')).not.toBeInTheDocument()
  expect(filesApi.createPreviewUrl).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Convert 1 file' }))

  const retry = await screen.findByRole('button', { name: 'Retry 1 remaining' })
  expect(converter.destroy).toHaveBeenCalledOnce()
  expect(convertDocument).toHaveBeenCalledWith(converter, bytes, 'doc', 'docx')
  expect(filesApi.upgradeWordFile).toHaveBeenCalledWith(expect.objectContaining({ key: files[0].key, data, expectedETag: '"original"' }))
  expect(onConverted).not.toHaveBeenCalled()
  const { operationId } = filesApi.upgradeWordFile.mock.calls[0][0]
  fireEvent.click(retry)
  await waitFor(() => expect(onConverted).toHaveBeenCalledWith('Reports/', [saved]))
  expect(filesApi.completeWordUpgrade).toHaveBeenCalledWith(expect.objectContaining({ key: files[0].key, operationId }))
  expect(filesApi.createPreviewUrl).toHaveBeenCalledOnce()
})

it('reviews all paginated DOCs in the folder tree before replacing any object', async () => {
  const root = { key: 'company/Reports/root.doc', name: 'root.doc' }
  const nested = { key: 'company/Reports/Archive/nested.doc', name: 'nested.doc' }
  const filesApi = {
    list: vi.fn().mockResolvedValueOnce({ files: [root], folders: [], nextCursor: 'second' })
      .mockResolvedValueOnce({ files: [{ key: 'company/Reports/modern.docx', name: 'modern.docx' }], folders: ['company/Reports/Archive/'] })
      .mockResolvedValueOnce({ files: [nested], folders: [] }),
    createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/doc' }),
    upgradeWordFile: vi.fn(async ({ key, filename }) => ({ key: `${key}x`, replacedKey: key, filename })),
  }
  fetchContent.mockResolvedValue({ buffer: Uint8Array.of(0x50, 0x4b, 0x03, 0x04).buffer, etag: '"original"' })
  const onConverted = vi.fn()
  render(<WordBatchConversion folder="Reports/" files={[]} selectedFiles={[]} filesApi={filesApi} onConverted={onConverted} />)
  fireEvent.click(screen.getByRole('button', { name: 'Convert DOC files in subfolders' }))
  expect(await screen.findByText('Reports/Archive/nested.doc')).toBeInTheDocument()
  expect(screen.getByText('Reports/root.doc')).toBeInTheDocument()
  expect(screen.queryByText('modern.docx')).not.toBeInTheDocument()
  expect(filesApi.createPreviewUrl).not.toHaveBeenCalled()
  expect(filesApi.list.mock.calls.map(([{ folder, cursor }]) => [folder, cursor])).toEqual([
    ['Reports/', undefined], ['Reports/', 'second'], ['Reports/Archive/', undefined],
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Convert 2 files' }))
  await waitFor(() => expect(onConverted).toHaveBeenCalledWith('Reports/', [
    { key: `${root.key}x`, replacedKey: root.key, filename: 'root.docx' },
    { key: `${nested.key}x`, replacedKey: nested.key, filename: 'nested.docx' },
  ]))
})
