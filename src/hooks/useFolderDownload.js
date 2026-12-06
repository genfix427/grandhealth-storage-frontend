import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { downloadFolderArchive, folderArchiveName } from '../api/downloadFolder.js'
import { normalizeFolder } from '../utils/validators.js'

export function useFolderDownload(filesApi) {
  const [downloadingFolder, setDownloadingFolder] = useState(null)
  const active = useRef(null)
  useEffect(() => () => active.current?.abort(), [])

  const downloadFolder = async (folderKey) => {
    if (active.current) return
    const folder = normalizeFolder(folderKey)
    const filename = `${folderArchiveName(folder)}.zip`
    const controller = new AbortController()
    const { signal } = controller
    active.current = controller
    setDownloadingFolder(folderKey)
    let notification
    try {
      let writable
      if (typeof window.showSaveFilePicker === 'function') {
        try {
          const handle = await window.showSaveFilePicker({
            suggestedName: filename,
            types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
          })
          signal.throwIfAborted()
          writable = await handle.createWritable()
        } catch (error) {
          if (error.name !== 'SecurityError') throw error
        }
      }

      const action = { label: 'Cancel', onClick: () => controller.abort() }
      notification = toast.loading('Preparing folder download…', { action })
      const archive = await downloadFolderArchive(filesApi, folder, {
        signal,
        writable,
        onProgress: (count) => toast.loading('Preparing folder download…', {
          id: notification, description: `${count} ${count === 1 ? 'file' : 'files'} added`, action,
        }),
      })

      if (!writable) {
        const url = URL.createObjectURL(archive)
        const link = document.createElement('a')
        link.href = url
        link.download = filename
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 30_000)
      }
      toast.dismiss(notification)
      toast.success(writable ? 'Folder saved.' : 'Folder download started.')
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError') {
        if (notification !== undefined) toast.dismiss(notification)
      } else {
        if (notification !== undefined) toast.dismiss(notification)
        toast.error(error.message || 'Could not download the folder.')
      }
    } finally {
      active.current = null
      setDownloadingFolder(null)
    }
  }

  return { downloadFolder, downloadingFolder }
}
