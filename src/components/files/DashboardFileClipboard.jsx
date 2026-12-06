import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ClipboardPaste, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { recordFolderFiles } from '../../hooks/recentFolderFiles.js'
import Button from '../ui/Button.jsx'
import UploadFolderPicker from './UploadFolderPicker.jsx'

export default function DashboardFileClipboard({ filesApi }) {
  const queryClient = useQueryClient()
  const [clipboard, setClipboard] = useState(null)
  const [picker, setPicker] = useState(null)
  const [pasting, setPasting] = useState(false)
  const operation = useRef(null)
  useEffect(() => () => operation.current?.abort(), [])

  const copySelection = (folder, files) => {
    setClipboard({ folder, files })
    setPicker(null)
  }

  const pasteSelection = async (destination) => {
    if (!clipboard || operation.current) return
    if (destination === clipboard.folder) {
      toast.error('Choose a different folder for the copies.')
      return
    }

    const controller = new AbortController()
    const { signal } = controller
    operation.current = controller
    setPasting(true)
    const copied = []
    const remaining = []
    let firstError
    try {
      for (const file of clipboard.files) {
        signal.throwIfAborted()
        try {
          copied.push(await filesApi.copyFile(file.key, destination, signal))
        } catch (error) {
          if (signal.aborted) throw error
          remaining.push(file)
          firstError ??= error?.message
        }
      }
      signal.throwIfAborted()
      setClipboard(remaining.length ? { folder: clipboard.folder, files: remaining } : null)
      if (!remaining.length) setPicker(null)
      if (copied.length) {
        void recordFolderFiles(queryClient, destination, copied)
        toast.success(`${copied.length} ${copied.length === 1 ? 'file' : 'files'} pasted.`)
      }
      if (remaining.length) {
        toast.error(`${remaining.length} ${remaining.length === 1 ? 'file' : 'files'} could not be pasted.`, {
          description: firstError,
        })
      }
    } catch (error) {
      if (!signal.aborted) toast.error(error?.message || 'Could not paste these files.')
    } finally {
      operation.current = null
      if (!signal.aborted) setPasting(false)
    }
  }

  const count = clipboard?.files.length ?? 0
  return <>
    <div className="dashboard-copy-tools" role="group" aria-label="Copy and paste files">
      <Button variant="secondary" onClick={() => setPicker('copy')} disabled={pasting}><Copy size={17} />Copy files</Button>
      {count > 0 && <>
        <span role="status">{count} {count === 1 ? 'file' : 'files'} ready to paste</span>
        <Button onClick={() => setPicker('paste')} disabled={pasting}><ClipboardPaste size={17} />Paste files</Button>
        <Button variant="ghost" onClick={() => setClipboard(null)} disabled={pasting}>Clear selection</Button>
      </>}
    </div>
    {picker === 'copy' && (
      <UploadFolderPicker
        title="Copy files"
        submitLabel="Copy selected"
        onSelectFiles={copySelection}
        onClose={() => setPicker(null)}
      />
    )}
    {picker === 'paste' && (
      <UploadFolderPicker
        title="Paste files"
        description={`Choose a destination for ${count} ${count === 1 ? 'file' : 'files'}.`}
        submitLabel="Paste here"
        onSelect={pasteSelection}
        onClose={() => setPicker(null)}
        busy={pasting}
      />
    )}
  </>
}
