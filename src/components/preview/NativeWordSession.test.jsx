import { webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import NativeWordSession from './NativeWordSession.jsx'

vi.mock('../../api/filesApi.js', () => ({ assertDocxRevision: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('syncs Word revisions to the original key and stops if the cloud version changes', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome on Windows')
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('original', { headers: { ETag: '"original"' } })))
  let localFile
  const handle = {
    getFile: async () => localFile,
    createWritable: async () => ({
      write: async (bytes) => { localFile = new File([bytes], 'local.docx', { lastModified: 1 }) },
      close: vi.fn(),
    }),
  }
  const folder = { getFileHandle: vi.fn(async (name) => name === 'ghi-word-folder.txt'
    ? { getFile: async () => new File(['GrandHealthWord/v1'], name) }
    : handle) }
  vi.stubGlobal('showDirectoryPicker', vi.fn().mockResolvedValue(folder))

  const file = { key: 'company/Reports/sample.docx', name: 'sample.docx', size: 8 }
  const saved = { key: file.key, etag: '"saved"', size: 8 }
  const filesApi = {
    createPreviewUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/word' }),
    replaceFile: vi.fn().mockResolvedValueOnce(saved).mockRejectedValueOnce(Object.assign(new Error('File changed on the server'), { code: 'REPLACEMENT_CONFLICT' })),
  }
  const onSaved = vi.fn()
  render(<NativeWordSession file={file} filesApi={filesApi} onSaved={onSaved} onClose={vi.fn()} onActivityChange={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Prepare Word session' }))
  const openWord = await screen.findByRole('link', { name: 'Open in Microsoft Word' })
  expect(openWord.getAttribute('href')).toMatch(/^ghi-word:open\/[0-9a-f-]{36}$/)
  openWord.addEventListener('click', (event) => event.preventDefault())
  fireEvent.click(openWord)
  localFile = new File(['Word edit'], 'local.docx', { lastModified: 2 })
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved), { timeout: 4500 })
  expect(filesApi.replaceFile).toHaveBeenNthCalledWith(1, expect.objectContaining({
    key: file.key, filename: file.name, data: localFile, expectedETag: '"original"',
  }))

  localFile = new File(['Another Word edit'], 'local.docx', { lastModified: 3 })
  fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('File changed on the server')
  expect(filesApi.replaceFile).toHaveBeenNthCalledWith(2, expect.objectContaining({
    key: file.key, data: localFile, expectedETag: '"saved"',
  }))
  expect(screen.getByRole('button', { name: 'Sync now' })).toBeDisabled()
})
