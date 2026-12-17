import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dashboard from './Dashboard.jsx'
import MyFiles from './MyFiles.jsx'

const { createUploadUrl, copyFile, moveFile, deleteFile, list, refetch, can } = vi.hoisted(() => ({
  createUploadUrl: vi.fn(),
  copyFile: vi.fn(),
  moveFile: vi.fn(),
  deleteFile: vi.fn(),
  list: vi.fn(),
  refetch: vi.fn(),
  can: vi.fn(),
}))
const nestedFolder = 'Reports 2023/Dr Example Sleep Interpretations/'
const largeFolder = 'Large folder/'
const largeListingPages = [{
  files: Array.from({ length: 1000 }, (_, index) => {
    const name = `sample-${String(index).padStart(4, '0')}.txt`
    return { key: `company/${largeFolder}${name}`, name, size: 10, lastModified: '2026-01-01' }
  }),
  folders: [],
}, {
  files: [{ key: `company/${largeFolder}waveform.pdf`, name: 'waveform.pdf', size: 10, lastModified: '2026-01-01' }],
  folders: [`company/${largeFolder}Archived reports/`],
}]
const foldersByPath = {
  '': ['company/Reports/', 'company/AI Lewis/'],
  'Reports/': ['company/Reports/Team A/'],
  'AI Lewis/': ['company/AI Lewis/Destination/'],
}
const filesByPath = {
  'Reports/Team A/': ['first.txt', 'second.txt'].map((name) => ({
    key: `company/Reports/Team A/${name}`, name, size: 100, lastModified: '2026-01-01',
  })),
  [nestedFolder]: Array.from({ length: 99 }, (_, index) => ({
    key: `company/${nestedFolder}archive-${index}.txt`, name: `archive-${index}.txt`, size: 100, lastModified: '2026-01-01',
  })),
}

vi.mock('../auth/useAuth.js', () => ({
  useAuth: () => ({ identity: { role: 'Admin' }, can }),
}))
vi.mock('../hooks/useFiles.js', () => ({
  useFilesApi: () => ({ createUploadUrl, copyFile, moveFile, deleteFile, list }),
  useFiles: (folder) => ({
    refetch,
    data: { pages: folder === largeFolder ? largeListingPages : [{ files: filesByPath[folder] || [], folders: foldersByPath[folder] || [] }] },
  }),
}))

const put = vi.fn()

beforeEach(() => {
  createUploadUrl.mockReset()
  copyFile.mockReset()
  moveFile.mockReset()
  deleteFile.mockReset()
  list.mockReset()
  refetch.mockReset()
  can.mockReset().mockReturnValue(true)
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

it('shows complete folder totals and pages across S3 batches, with filters applied before pagination', async () => {
  renderPage(<MyFiles />, `/files?${new URLSearchParams({ folder: largeFolder })}`)
  const folderButton = screen.getByRole('button', { name: 'Open folder Archived reports' })
  expect(screen.getByText('1,001 files · 1 folder')).toBeInTheDocument()
  expect(screen.getByText('Showing 1–500 of 1,001')).toBeInTheDocument()
  const size = screen.getByRole('combobox', { name: 'Files per page' })
  expect(size).toHaveValue('500')
  expect(within(size).getAllByRole('option').map((option) => option.value)).toEqual(['500', '1000', '5000', '10000'])
  const pages = within(screen.getByRole('navigation', { name: 'File pages' }))
  fireEvent.click(pages.getByRole('button', { name: 'Page 3' }))
  expect(pages.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByText('Showing 1,001 of 1,001')).toBeInTheDocument()
  expect(screen.getByText('waveform.pdf')).toBeInTheDocument()

  fireEvent.change(size, { target: { value: '1000' } })
  expect(screen.getByText('Showing 1–1,000 of 1,001')).toBeInTheDocument()
  fireEvent.click(pages.getByRole('button', { name: 'Page 2' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search files in this folder' }), { target: { value: 'waveform' } })
  expect(await screen.findByText('Showing 1 of 1')).toBeInTheDocument()
  expect(screen.getByText('waveform.pdf')).toBeInTheDocument()
  expect(folderButton).toBeInTheDocument()
})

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
    expect(screen.getByText('100 files · 0 folders')).toBeInTheDocument()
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

describe('Dashboard copy and paste', () => {
  it('copies a selected batch into a nested folder and retries only the files that failed', async () => {
    const [first, second] = filesByPath['Reports/Team A/']
    const destination = 'AI Lewis/Destination/'
    copyFile.mockResolvedValueOnce({ ...first, key: `company/${destination}copy-1.txt` })
      .mockRejectedValueOnce(new Error('Temporary storage failure'))
      .mockResolvedValueOnce({ ...second, key: `company/${destination}copy-2.txt` })

    const invalidate = renderPage(<Dashboard />, '/dashboard')
    fireEvent.click(screen.getByRole('button', { name: 'Copy files' }))
    const source = within(screen.getByRole('dialog', { name: 'Copy files' }))
    fireEvent.click(source.getByRole('button', { name: 'Open folder Reports' }))
    fireEvent.click(source.getByRole('button', { name: 'Open folder Team A' }))
    const copy = source.getByRole('button', { name: 'Copy selected' })
    expect(copy).toBeDisabled()
    fireEvent.click(source.getByRole('checkbox', { name: 'first.txt' }))
    fireEvent.click(source.getByRole('checkbox', { name: 'second.txt' }))
    fireEvent.click(copy)

    expect(screen.getByText('2 files ready to paste')).toBeInTheDocument()
    expect(copyFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Paste files' }))
    const paste = within(screen.getByRole('dialog', { name: 'Paste files' }))
    fireEvent.click(paste.getByRole('button', { name: 'Open folder AI Lewis' }))
    fireEvent.click(paste.getByRole('button', { name: 'Open folder Destination' }))
    fireEvent.click(paste.getByRole('button', { name: 'Paste here' }))

    expect(await screen.findByText('1 file ready to paste')).toBeInTheDocument()
    expect(copyFile).toHaveBeenNthCalledWith(1, first.key, destination, expect.any(AbortSignal))
    expect(copyFile).toHaveBeenNthCalledWith(2, second.key, destination, expect.any(AbortSignal))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', destination], exact: true })
    fireEvent.click(paste.getByRole('button', { name: 'Paste here' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Paste files' })).not.toBeInTheDocument())
    expect(copyFile).toHaveBeenNthCalledWith(3, second.key, destination, expect.any(AbortSignal))
    expect(copyFile).toHaveBeenCalledTimes(3)
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it('hides the workflow for users without the copy permission', () => {
    can.mockImplementation((permission) => permission !== 'copy:files')
    renderPage(<Dashboard />, '/dashboard')
    expect(screen.queryByRole('button', { name: 'Copy files' })).not.toBeInTheDocument()
  })
})

describe('Dashboard bulk deletion', () => {
  it('requires typed confirmation and retries only the files that failed to delete', async () => {
    const folder = 'Reports/Team A/'
    const [first, second] = filesByPath[folder]
    deleteFile.mockResolvedValueOnce({ key: first.key })
      .mockRejectedValueOnce(new Error('Temporary storage failure'))
      .mockResolvedValueOnce({ key: second.key })

    const invalidate = renderPage(<Dashboard />, '/dashboard')
    fireEvent.click(screen.getByRole('button', { name: 'Delete files' }))
    const picker = within(screen.getByRole('dialog', { name: 'Select files to delete' }))
    fireEvent.click(picker.getByRole('button', { name: 'Open folder Reports' }))
    fireEvent.click(picker.getByRole('button', { name: 'Open folder Team A' }))
    const review = picker.getByRole('button', { name: 'Review deletion' })
    expect(review).toBeDisabled()
    fireEvent.click(picker.getByRole('checkbox', { name: first.name }))
    const selectAll = picker.getByRole('checkbox', { name: 'Select all files' })
    expect(selectAll).toBePartiallyChecked()
    fireEvent.click(selectAll)
    expect(picker.getByRole('checkbox', { name: second.name })).toBeChecked()
    fireEvent.click(review)

    const confirmation = within(screen.getByRole('dialog', { name: 'Delete 2 files?' }))
    expect(confirmation.getByText(first.name)).toBeInTheDocument()
    expect(confirmation.getByText(second.name)).toBeInTheDocument()
    const input = confirmation.getByLabelText('Type delete to confirm')
    const submit = confirmation.getByRole('button', { name: 'Delete permanently' })
    fireEvent.change(input, { target: { value: 'DELETE' } })
    expect(submit).toBeDisabled()
    expect(deleteFile).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'delete' } })
    fireEvent.click(submit)

    const retry = within(await screen.findByRole('dialog', { name: 'Delete 1 file?' }))
    expect(retry.queryByText(first.name)).not.toBeInTheDocument()
    expect(retry.getByText('Temporary storage failure')).toBeInTheDocument()
    expect(retry.getByRole('button', { name: 'Delete permanently' })).toBeDisabled()
    expect(deleteFile).toHaveBeenNthCalledWith(1, first.key, expect.any(AbortSignal))
    expect(deleteFile).toHaveBeenNthCalledWith(2, second.key, expect.any(AbortSignal))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', folder], exact: true })

    fireEvent.change(retry.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } })
    fireEvent.click(retry.getByRole('button', { name: 'Delete permanently' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(deleteFile).toHaveBeenNthCalledWith(3, second.key, expect.any(AbortSignal))
    expect(deleteFile).toHaveBeenCalledTimes(3)
  })

  it('hides the action for users without the delete permission', () => {
    can.mockImplementation((permission) => permission !== 'delete:files')
    renderPage(<Dashboard />, '/dashboard')
    expect(screen.queryByRole('button', { name: 'Delete files' })).not.toBeInTheDocument()
  })
})

describe('My Files bulk deletion', () => {
  const folder = 'Reports/Team A/'
  const [first, second] = filesByPath[folder]
  const path = `/files?${new URLSearchParams({ folder })}`

  it('uses the checked files across grid and list views and confirms the exact nested batch', async () => {
    deleteFile.mockResolvedValue({})
    const invalidate = renderPage(<MyFiles />, path)
    fireEvent.click(screen.getByRole('button', { name: 'Grid view' }))
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${first.name}` }))
    fireEvent.click(screen.getByRole('button', { name: 'List view' }))
    expect(screen.getByRole('checkbox', { name: `Select ${first.name}` })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${second.name}` }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 selected files' }))

    const confirmation = within(screen.getByRole('dialog', { name: 'Delete 2 files?' }))
    expect(confirmation.getByText('My Files / Reports / Team A')).toBeInTheDocument()
    expect(confirmation.getByText(first.name)).toBeInTheDocument()
    expect(confirmation.getByText(second.name)).toBeInTheDocument()
    const deleteButton = confirmation.getByRole('button', { name: 'Delete permanently' })
    expect(deleteButton).toBeDisabled()
    expect(deleteFile).not.toHaveBeenCalled()
    fireEvent.change(confirmation.getByLabelText('Type delete to confirm'), { target: { value: 'delete' } })
    fireEvent.click(deleteButton)

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(deleteFile).toHaveBeenCalledTimes(2)
    expect(deleteFile).toHaveBeenNthCalledWith(1, first.key, expect.any(AbortSignal))
    expect(deleteFile).toHaveBeenNthCalledWith(2, second.key, expect.any(AbortSignal))
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', folder], exact: true })
    expect(screen.getByRole('button', { name: 'Delete files', exact: true })).toBeInTheDocument()
  })

  it('opens the picker in the current folder and clears checked files after navigation', () => {
    renderPage(<MyFiles />, path)
    fireEvent.click(screen.getByRole('button', { name: 'Delete files', exact: true }))
    const picker = within(screen.getByRole('dialog', { name: 'Select files to delete' }))
    expect(picker.getByRole('checkbox', { name: first.name })).toBeInTheDocument()
    fireEvent.click(picker.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${second.name}` }))
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open folder Team A' }))
    expect(screen.getByRole('checkbox', { name: `Select ${second.name}` })).not.toBeChecked()
    expect(deleteFile).not.toHaveBeenCalled()
  })

  it('hides bulk deletion controls for users without the delete permission', () => {
    can.mockImplementation((permission) => permission !== 'delete:files')
    renderPage(<MyFiles />, path)
    expect(screen.queryByRole('button', { name: 'Delete files' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: `Select ${first.name}` })).not.toBeInTheDocument()
  })
})

it('moves selected files from the open My Files folder and retries only the incomplete move', async () => {
  const [first, second] = filesByPath['Reports/Team A/']
  const source = 'Reports/Team A/'
  const destination = 'AI Lewis/Destination/'
  moveFile.mockResolvedValueOnce({ ...first, key: `company/${destination}move-1.txt` })
    .mockRejectedValueOnce(new Error('Source removal could not be confirmed'))
    .mockResolvedValueOnce({ ...second, key: `company/${destination}move-2.txt` })

  const invalidate = renderPage(<MyFiles />, `/files?${new URLSearchParams({ folder: source })}`)
  fireEvent.click(screen.getByRole('button', { name: 'Move files' }))
  const selection = within(screen.getByRole('dialog', { name: 'Move files' }))
  fireEvent.click(selection.getByRole('checkbox', { name: 'first.txt' }))
  fireEvent.click(selection.getByRole('checkbox', { name: 'second.txt' }))
  fireEvent.click(selection.getByRole('button', { name: 'Choose destination' }))
  const picker = within(screen.getByRole('dialog', { name: 'Move files' }))
  fireEvent.click(picker.getByRole('button', { name: 'Open folder AI Lewis' }))
  fireEvent.click(picker.getByRole('button', { name: 'Open folder Destination' }))
  fireEvent.click(picker.getByRole('button', { name: 'Move here' }))

  expect(await screen.findByText('1 file ready to move')).toBeInTheDocument()
  expect(moveFile).toHaveBeenNthCalledWith(1, first.key, destination, expect.any(String), expect.any(AbortSignal))
  expect(moveFile).toHaveBeenNthCalledWith(2, second.key, destination, expect.any(String), expect.any(AbortSignal))
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', source], exact: true })
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', destination], exact: true })

  const retryId = moveFile.mock.calls[1][2]
  fireEvent.click(picker.getByRole('button', { name: 'Move here' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Move files' })).not.toBeInTheDocument())
  expect(moveFile).toHaveBeenNthCalledWith(3, second.key, destination, retryId, expect.any(AbortSignal))
  expect(moveFile).toHaveBeenCalledTimes(3)
  expect(copyFile).not.toHaveBeenCalled()
  expect(deleteFile).not.toHaveBeenCalled()
})

it('opens the destination picker directly from a file’s Move action', async () => {
  const file = filesByPath['Reports/Team A/'][0]
  moveFile.mockResolvedValue({ ...file, key: 'company/AI Lewis/moved-first.txt' })
  renderPage(<MyFiles />, '/files?folder=Reports%2FTeam+A%2F')
  fireEvent.click(screen.getByRole('button', { name: 'Actions for first.txt' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Move file' }))
  const picker = within(screen.getByRole('dialog', { name: 'Move files' }))
  fireEvent.click(picker.getByRole('button', { name: 'Open folder AI Lewis' }))
  fireEvent.click(picker.getByRole('button', { name: 'Move here' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Move files' })).not.toBeInTheDocument())
  expect(moveFile).toHaveBeenCalledWith(file.key, 'AI Lewis/', expect.any(String), expect.any(AbortSignal))
})
