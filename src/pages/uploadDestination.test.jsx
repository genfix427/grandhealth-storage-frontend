import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './Dashboard.jsx'
import MyFiles from './MyFiles.jsx'

const { createUploadUrl, copyFile, deleteFile, list, refetch } = vi.hoisted(() => ({
  createUploadUrl: vi.fn(),
  copyFile: vi.fn(),
  deleteFile: vi.fn(),
  list: vi.fn(),
  refetch: vi.fn(),
}))
const nestedFolder = 'Reports 2023/Dr Example Sleep Interpretations/'
const foldersByPath = {
  '': ['company/Reports/', 'company/AI Lewis/'],
  'Reports/': ['company/Reports/Team A/'],
}
const filesByPath = {
  [nestedFolder]: Array.from({ length: 99 }, (_, index) => ({
    key: `company/${nestedFolder}archive-${index}.txt`, name: `archive-${index}.txt`, size: 100, lastModified: '2026-01-01',
  })),
}

vi.mock('../auth/useAuth.js', () => ({
  useAuth: () => ({ identity: { role: 'Admin' }, can: () => true }),
}))
vi.mock('../hooks/useFiles.js', () => ({
  useFilesApi: () => ({ createUploadUrl, copyFile, deleteFile, list }),
  useFiles: (folder) => ({
    refetch, hasNextPage: folder === nestedFolder,
    data: { pages: [{ files: filesByPath[folder] || [], folders: foldersByPath[folder] || [] }] },
  }),
}))

const put = vi.fn()

beforeEach(() => {
  createUploadUrl.mockReset()
  copyFile.mockReset()
  deleteFile.mockReset()
  list.mockReset()
  refetch.mockReset()
  put.mockClear()
  vi.stubGlobal('XMLHttpRequest', class {
    status = 200
    upload = {}
    open(method, url) { this.method = method; this.url = url }
    setRequestHeader() {}
    send(file) { put(this.method, this.url, file); this.onload() }
  })
})

afterEach(() => vi.unstubAllGlobals())

function renderPage(page, path) {
  const client = new QueryClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>
  </QueryClientProvider>)
  return invalidate
}

function uploadSample() {
  const dialog = within(screen.getByRole('dialog', { name: 'Upload files' }))
  const file = new File(['example'], 'notes.txt')
  fireEvent.drop(dialog.getByText('Drop files here to upload'), { dataTransfer: { files: [file] } })
  fireEvent.click(dialog.getByRole('button', { name: 'Upload 1 file' }))
  return file
}

describe('upload destination', () => {
  it('uploads to the nested folder selected from Dashboard Quick upload', async () => {
    const url = 'https://s3.example/upload'
    createUploadUrl.mockResolvedValue({ url, key: 'company/Reports/Team A/uuid-notes.txt' })
    const invalidate = renderPage(<Dashboard />, '/dashboard')
    fireEvent.click(screen.getByRole('button', { name: 'Quick upload' }))
    const picker = within(screen.getByRole('dialog', { name: 'Choose upload folder' }))
    fireEvent.click(picker.getByRole('button', { name: 'Open folder Reports' }))
    fireEvent.click(picker.getByRole('button', { name: 'Open folder Team A' }))
    fireEvent.click(picker.getByRole('button', { name: 'Use this folder' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('My Files / Reports / Team A')
    const file = uploadSample()

    expect(await screen.findByText('Upload complete')).toBeInTheDocument()
    expect(createUploadUrl).toHaveBeenCalledWith({ filename: 'notes.txt', folder: 'Reports/Team A/', size: file.size })
    expect(put).toHaveBeenCalledWith('PUT', url, file)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', 'Reports/Team A/'], exact: true })
  })

  it('preserves the open My Files folder and blocks a root upload signed for it', async () => {
    createUploadUrl.mockResolvedValue({ url: 'https://s3.example/wrong', key: 'company/uuid-notes.txt' })
    renderPage(<MyFiles />, '/files?folder=company%2FReview..Notes%2F')
    fireEvent.click(screen.getByRole('button', { name: 'Upload', exact: true }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('My Files / company / Review..Notes')
    expect(dialog.parentElement.parentElement).toBe(document.body)
    const file = uploadSample()

    expect(await screen.findByText('Storage returned a different folder. The file was not uploaded.')).toBeInTheDocument()
    expect(createUploadUrl).toHaveBeenCalledWith({ filename: 'notes.txt', folder: 'company/Review..Notes/', size: file.size })
    expect(put).not.toHaveBeenCalled()
  })

  it('shows the API error for a nested folder and keeps retries in that folder', async () => {
    const folder = nestedFolder
    const url = 'https://s3.example/approved'
    createUploadUrl.mockRejectedValueOnce(new Error('Upload permission denied'))
      .mockResolvedValueOnce({ url, key: `company/${folder}uuid-notes.txt` })
    renderPage(<MyFiles />, `/files?${new URLSearchParams({ folder })}`)
    fireEvent.click(screen.getByRole('button', { name: 'Upload', exact: true }))
    const file = uploadSample()

    expect(await screen.findByText('Upload permission denied')).toBeInTheDocument()
    expect(put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Retry upload' }))
    expect(await screen.findByText('Upload complete')).toBeInTheDocument()
    expect(createUploadUrl).toHaveBeenNthCalledWith(2, { filename: 'notes.txt', folder, size: file.size })
    expect(put).toHaveBeenCalledWith('PUT', url, file)
  })

  it('shows a confirmed upload even while the loaded S3 page omits its key', async () => {
    const folder = nestedFolder
    createUploadUrl.mockResolvedValue({ url: 'https://s3.example/upload', key: `company/${folder}uuid-notes.txt` })
    renderPage(<MyFiles />, `/files?${new URLSearchParams({ folder })}`)
    fireEvent.click(screen.getByRole('button', { name: 'Upload', exact: true }))
    uploadSample()
    const dialog = within(screen.getByRole('dialog', { name: 'Upload files' }))
    expect(await dialog.findByText('Upload complete')).toBeInTheDocument()
    fireEvent.click(dialog.getByRole('button', { name: 'Close', exact: true }))
    expect(await screen.findByRole('button', { name: 'Actions for notes.txt' })).toBeInTheDocument()
    expect(screen.getByText('100 files and 0 folders currently loaded')).toBeInTheDocument()
  })

  it('copies from the nested folder to AI Lewis and requires typed confirmation before deleting the source', async () => {
    const source = filesByPath[nestedFolder][0]
    copyFile.mockResolvedValue({ ...source, key: 'company/AI Lewis/copy-archive-0.txt' })
    deleteFile.mockResolvedValue({ key: source.key })
    renderPage(<MyFiles />, `/files?${new URLSearchParams({ folder: nestedFolder })}`)
    const fileActions = screen.getByRole('button', { name: 'Actions for archive-0.txt' })
    fireEvent.click(fileActions)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy file' }))
    const copy = within(screen.getByRole('dialog', { name: 'Copy file' }))
    fireEvent.click(copy.getByRole('button', { name: 'My Files' }))
    fireEvent.click(copy.getByRole('button', { name: 'Open folder AI Lewis' }))
    fireEvent.click(copy.getByRole('button', { name: 'Copy here' }))
    expect(copyFile).toHaveBeenCalledWith(source.key, 'AI Lewis/')
    await screen.findByRole('button', { name: 'Actions for archive-0.txt' })

    fireEvent.click(fileActions)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete', exact: true }))
    const confirmation = within(screen.getByRole('dialog', { name: 'Delete file?' }))
    const deleteButton = confirmation.getByRole('button', { name: 'Delete permanently' })
    expect(deleteButton).toBeDisabled()
    fireEvent.change(confirmation.getByRole('textbox', { name: /type delete to confirm/i }), { target: { value: 'delete' } })
    fireEvent.click(deleteButton)
    expect(deleteFile).toHaveBeenCalledWith(source.key)
  })
})

it.each([
  ['Dashboard', <Dashboard />, '/dashboard'],
  ['My Files', <MyFiles />, '/files'],
])('downloads the selected folder from %s', async (_page, page, path) => {
  const write = vi.fn()
  const close = vi.fn()
  const save = vi.fn().mockResolvedValue({ createWritable: async () => new WritableStream({ write, close }) })
  const createObjectURL = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createObjectURL
  })
  vi.stubGlobal('showSaveFilePicker', save)
  list.mockResolvedValue({ files: [], folders: [] })
  renderPage(page, path)
  const download = screen.getByRole('button', { name: 'Download folder AI Lewis' })
  fireEvent.click(download)
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'AI Lewis.zip' }))
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  await waitFor(() => expect(download).toBeEnabled())
  expect(list).toHaveBeenCalledWith({ folder: 'AI Lewis/', cursor: undefined, signal: expect.any(AbortSignal) })
  expect(write).toHaveBeenCalled()
  expect(createObjectURL).not.toHaveBeenCalled()
})
