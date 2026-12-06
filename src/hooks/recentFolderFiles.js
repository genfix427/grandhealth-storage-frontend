import { skipToken, useQuery } from '@tanstack/react-query'

const recentKey = (folder) => ['files', folder, 'recent']

export function useRecentFolderFiles(folder) {
  const { data } = useQuery({ queryKey: recentKey(folder), queryFn: skipToken, initialData: [] })
  return data
}

export function mergeFolderFiles(pages, recentFiles) {
  const files = new Map(recentFiles.map((file) => [file.key, file]))
  for (const page of pages || []) {
    for (const file of page.files || []) {
      if (!(Date.parse(files.get(file.key)?.lastModified) > Date.parse(file.lastModified))) files.set(file.key, file)
    }
  }
  return [...files.values()]
}

export function recordFolderFiles(client, folder, files) {
  // New UUID-based keys can fall outside the currently loaded S3 pages.
  client.setQueryData(recentKey(folder), (previous = []) => mergeFolderFiles([{ files }], previous))
  return client.invalidateQueries({ queryKey: ['files', folder], exact: true })
}

export function forgetFolderFile(client, folder, key) {
  forgetFolderFiles(client, folder, [key])
}

export function forgetFolderFiles(client, folder, keys) {
  const removed = new Set(keys)
  const keepFile = (file) => !removed.has(file.key)
  client.setQueryData(recentKey(folder), (files) => files?.filter(keepFile))
  client.setQueryData(['files', folder], (listing) => listing && ({
    ...listing,
    pages: listing.pages.map((page) => ({ ...page, files: page.files?.filter(keepFile) })),
  }))
}

export function forgetFolderTree(client, folder) {
  client.removeQueries({ predicate: ({ queryKey }) =>
    queryKey[0] === 'files' && typeof queryKey[1] === 'string' && queryKey[1].startsWith(folder),
  })
}
