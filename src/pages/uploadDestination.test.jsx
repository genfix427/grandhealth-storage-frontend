import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './Dashboard.jsx'
import MyFiles from './MyFiles.jsx'

const { createUploadUrl } = vi.hoisted(() => ({ createUploadUrl: vi.fn() }))
const foldersByPath = {
  '': ['company/Reports/'],
  'Reports/': ['company/Reports/Team A/'],
}

vi.mock('../auth/useAuth.js', () => ({
  useAuth: () => ({ identity: { role: 'Admin' }, can: () => true }),
}))
vi.mock('../hooks/useFiles.js', () => ({
  useFilesApi: () => ({ createUploadUrl }),
  useFiles: (folder) => ({ data: { pages: [{ files: [], folders: foldersByPath[folder] || [] }] } }),
}))

const put = vi.fn()

beforeEach(() => {
  createUploadUrl.mockReset()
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
    const folder = 'Reports 2023/Dr Example Sleep Interpretations/'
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
})
