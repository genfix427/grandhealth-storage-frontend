import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ClipboardPaste, Copy, FolderInput } from 'lucide-react'
import { toast } from 'sonner'
import { forgetFolderFiles, recordFolderFiles } from '../../hooks/recentFolderFiles.js'
import Button from '../ui/Button.jsx'
import UploadFolderPicker from './UploadFolderPicker.jsx'

export default function FileClipboard({ filesApi, initialFolder = '', initialMove = null, canMove, onMoved }) {
  const queryClient = useQueryClient()
  const [clipboard, setClipboard] = useState(initialMove)
  const [picker, setPicker] = useState(initialMove ? 'destination' : null)
  const [pasting, setPasting] = useState(false)
  const operation = useRef(null)
  useEffect(() => () => operation.current?.abort(), [])

  const selectFiles = (folder, files) => {
    const moving = picker === 'move'
    setClipboard({
      folder,
      files: moving ? files.map((file) => ({ ...file, moveId: crypto.randomUUID() })) : files,
      moving,
    })
    setPicker(moving ? 'destination' : null)
  }

  const transferSelection = async (destination) => {
    if (!clipboard || operation.current) return
    if (destination === clipboard.folder) {
      toast.error('Choose a different destination folder.')
      return
    }
    if (clipboard.retryDestination !== undefined && destination !== clipboard.retryDestination) {
      toast.error('Retry this move in the original destination folder.')
      return
    }

    const controller = new AbortController()
    const { signal } = controller
    operation.current = controller
    setPasting(true)
    const transferred = []
    const movedKeys = []
    const remaining = []
    let firstError
    try {
      for (const file of clipboard.files) {
        signal.throwIfAborted()
        try {
          if (clipboard.moving) {
            transferred.push(await filesApi.moveFile(file.key, destination, file.moveId, signal))
            movedKeys.push(file.key)
          } else {
            transferred.push(await filesApi.copyFile(file.key, destination, signal))
          }
        } catch (error) {
          if (signal.aborted) throw error
          remaining.push(file)
          firstError ??= error?.message
        }
      }
      signal.throwIfAborted()
      setClipboard(remaining.length ? {
        ...clipboard,
        files: remaining,
        ...(clipboard.moving ? { retryDestination: destination } : {}),
      } : null)
      if (!remaining.length) setPicker(null)
      if (movedKeys.length) {
        forgetFolderFiles(queryClient, clipboard.folder, movedKeys)
        onMoved?.(movedKeys)
        void queryClient.invalidateQueries({ queryKey: ['files', clipboard.folder], exact: true })
      }
      if (transferred.length) {
        void recordFolderFiles(queryClient, destination, transferred)
        toast.success(`${transferred.length} ${transferred.length === 1 ? 'file' : 'files'} ${clipboard.moving ? 'moved' : 'pasted'}.`)
      }
      if (remaining.length) {
        toast.error(`${remaining.length} ${remaining.length === 1 ? 'file' : 'files'} could not be ${clipboard.moving ? 'moved' : 'pasted'}.`, {
          description: firstError,
        })
      }
    } catch (error) {
      if (!signal.aborted) toast.error(error?.message || 'Could not transfer these files.')
    } finally {
      operation.current = null
      if (!signal.aborted) setPasting(false)
    }
  }

  const count = clipboard?.files.length ?? 0
  return <>
    <div className="file-clipboard-tools" role="group" aria-label="Copy and move files">
      <Button variant="secondary" onClick={() => setPicker('copy')} disabled={pasting}><Copy size={17} />Copy files</Button>
      {canMove && <Button variant="secondary" onClick={() => setPicker('move')} disabled={pasting}><FolderInput size={17} />Move files</Button>}
      {count > 0 && <>
        <span role="status">{count} {count === 1 ? 'file' : 'files'} ready to {clipboard.moving ? 'move' : 'paste'}</span>
        <Button onClick={() => setPicker('destination')} disabled={pasting}><ClipboardPaste size={17} />{clipboard.moving ? 'Choose destination' : 'Paste files'}</Button>
        <Button variant="ghost" onClick={() => setClipboard(null)} disabled={pasting}>Clear selection</Button>
      </>}
    </div>
    {(picker === 'copy' || picker === 'move') && (
      <UploadFolderPicker
        title={picker === 'move' ? 'Move files' : 'Copy files'}
        initialFolder={initialFolder}
        submitLabel={picker === 'move' ? 'Choose destination' : 'Copy selected'}
        onSelectFiles={selectFiles}
        onClose={() => setPicker(null)}
      />
    )}
    {picker === 'destination' && (
      <UploadFolderPicker
        title={clipboard.moving ? 'Move files' : 'Paste files'}
        description={`Choose a destination for ${count === 1 ? clipboard.files[0].name : `${count} files`}.`}
        initialFolder={clipboard.retryDestination ?? ''}
        submitLabel={clipboard.moving ? 'Move here' : 'Paste here'}
        onSelect={transferSelection}
        onClose={() => setPicker(null)}
        busy={pasting}
      />
    )}
  </>
}
