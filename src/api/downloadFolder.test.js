// @vitest-environment node
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js'
import { describe, expect, it, vi } from 'vitest'
import { downloadFolderArchive } from './downloadFolder.js'

const folder = 'Reports 2023/Team A/'
const prefix = `company/${folder}`

function file(name, key = `${prefix}${name}`) {
  return { name, key, lastModified: '2026-12-06T00:00:00Z' }
}

describe('folder download', () => {
  it('archives every page, nested folders and distinct copies with the same name', async () => {
    const first = file('Résumé.txt', `${prefix}id-1.txt`)
    const second = file('résumé.TXT', `${prefix}id-2.txt`)
    const nested = file('scan.txt', `${prefix}Scans/scan.txt`)
    const api = {
      list: vi.fn()
        .mockResolvedValueOnce({ files: [first, file('.folder')], folders: [`${prefix}Scans/`, `${prefix}Empty/`], nextCursor: 'page-2' })
        .mockResolvedValueOnce({ files: [first, second], folders: [`${prefix}Scans/`] })
        .mockResolvedValueOnce({ files: [nested] })
        .mockResolvedValueOnce({ files: [file('.folder', `${prefix}Empty/id-.folder`)] }),
      createDownloadUrl: vi.fn(async (key) => ({ url: key })),
    }
    const fetchImpl = vi.fn(async (key) => new Response(key))
    const progress = vi.fn()
    const archive = await downloadFolderArchive(api, folder, { fetchImpl, onProgress: progress })
    const reader = new ZipReader(new BlobReader(archive))
    const entries = await reader.getEntries()
    expect(entries.map(({ filename }) => filename)).toEqual([
      'Team A/', 'Team A/Résumé.txt', 'Team A/résumé (2).TXT',
      'Team A/Scans/', 'Team A/Scans/scan.txt', 'Team A/Empty/',
    ])
    for (const [index, source] of [[1, first], [2, second], [4, nested]]) {
      expect(await entries[index].getData(new TextWriter())).toBe(source.key)
    }
    expect(api.list.mock.calls.map(([{ folder: requested, cursor }]) => [requested, cursor])).toEqual([
      [folder, undefined], [folder, 'page-2'], [`${folder}Scans/`, undefined], [`${folder}Empty/`, undefined],
    ])
    expect(api.createDownloadUrl).toHaveBeenCalledTimes(3)
    expect(progress.mock.calls.flat()).toEqual([1, 2, 3])
    await reader.close()
  })

  it('aborts a streamed destination when a file fails and returns no partial archive', async () => {
    const abort = vi.fn()
    const close = vi.fn()
    const writable = new WritableStream({ abort, close })
    const api = {
      list: vi.fn().mockResolvedValue({ files: [file('unavailable.txt')] }),
      createDownloadUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/test' }),
    }
    await expect(downloadFolderArchive(api, folder, {
      writable, fetchImpl: async () => new Response(null, { status: 403 }),
    })).rejects.toThrow('Could not download unavailable.txt (HTTP 403).')
    expect(abort).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
  })

  it('saves a valid ZIP directly to the selected file and returns no browser download payload', async () => {
    const chunks = []
    const close = vi.fn()
    const writable = new WritableStream({ write: (chunk) => chunks.push(chunk), close })
    const nestedFolder = `${folder}Scans/`
    const api = {
      list: vi.fn()
        .mockResolvedValueOnce({ files: [], folders: [`company/${nestedFolder}`] })
        .mockResolvedValueOnce({ files: [file('scan.txt', `company/${nestedFolder}scan.txt`)] }),
      createDownloadUrl: vi.fn().mockResolvedValue({ url: 'https://s3.example/test' }),
    }

    await expect(downloadFolderArchive(api, folder, {
      writable, fetchImpl: async () => new Response('Saved file content'),
    })).resolves.toBeUndefined()
    expect(close).toHaveBeenCalledOnce()
    const reader = new ZipReader(new BlobReader(new Blob(chunks, { type: 'application/zip' })))
    const entries = await reader.getEntries()
    expect(entries.map(({ filename }) => filename)).toEqual(['Team A/', 'Team A/Scans/', 'Team A/Scans/scan.txt'])
    expect(await entries[2].getData(new TextWriter())).toBe('Saved file content')
    await reader.close()
  })

  it('only signs files inside the selected folder', async () => {
    const api = {
      list: vi.fn().mockResolvedValue({ files: [file('outside.txt', 'company/Reports 2023/Team B/outside.txt')] }),
      createDownloadUrl: vi.fn(),
    }
    await expect(downloadFolderArchive(api, folder)).rejects.toThrow('outside the selected folder')
    expect(api.createDownloadUrl).not.toHaveBeenCalled()
  })
})
