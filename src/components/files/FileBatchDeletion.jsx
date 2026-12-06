import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { forgetFolderFiles } from '../../hooks/recentFolderFiles.js'
import Button from '../ui/Button.jsx'
import DeleteConfirmationModal from './DeleteConfirmationModal.jsx'
import UploadFolderPicker from './UploadFolderPicker.jsx'

export default function FileBatchDeletion({ filesApi, initialFolder = '', selectedFiles = [], onDeleted }) {
  const queryClient = useQueryClient()
  const [choosingFiles, setChoosingFiles] = useState(false)
  const [target, setTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const operation = useRef(null)
  useEffect(() => () => operation.current?.abort(), [])

  const reviewDeletion = (folder, files) => {
    setChoosingFiles(false)
    setTarget({ type: 'files', folder, files })
  }

  const deleteSelectedFiles = async () => {
    if (!target?.files.length || operation.current) return
    const controller = new AbortController()
    const { signal } = controller
    operation.current = controller
    setDeleting(true)

    const deletedKeys = []
    const remaining = []
    try {
      for (const file of target.files) {
        if (signal.aborted) break
        try {
          await filesApi.deleteFile(file.key, signal)
          deletedKeys.push(file.key)
        } catch (error) {
          if (signal.aborted) break
          remaining.push({ ...file, deleteError: error?.message || 'Could not delete this file.' })
        }
      }

      if (signal.aborted) return
      setTarget(remaining.length ? { ...target, files: remaining } : null)
      if (deletedKeys.length) {
        toast.success(`${deletedKeys.length} ${deletedKeys.length === 1 ? 'file' : 'files'} deleted.`)
      }
    } finally {
      if (deletedKeys.length) {
        forgetFolderFiles(queryClient, target.folder, deletedKeys)
      }
      if (deletedKeys.length || signal.aborted) {
        void queryClient.invalidateQueries({ queryKey: ['files', target.folder], exact: true })
      }
      operation.current = null
      if (!signal.aborted) {
        setDeleting(false)
        if (deletedKeys.length) onDeleted?.(deletedKeys)
      }
    }
  }

  const count = selectedFiles.length
  const startDeletion = () => {
    if (count) reviewDeletion(initialFolder, selectedFiles)
    else setChoosingFiles(true)
  }

  return <>
    <Button variant="danger-soft" onClick={startDeletion}>
      <Trash2 size={17} />{count ? `Delete ${count} selected ${count === 1 ? 'file' : 'files'}` : 'Delete files'}
    </Button>
    {choosingFiles && <UploadFolderPicker
      title="Select files to delete"
      description="Open a folder and select the files you want to delete."
      initialFolder={initialFolder}
      submitLabel="Review deletion"
      onSelectFiles={reviewDeletion}
      onClose={() => setChoosingFiles(false)}
    />}
    {target && <DeleteConfirmationModal
      target={target}
      deleting={deleting}
      onClose={() => setTarget(null)}
      onConfirm={deleteSelectedFiles}
    />}
  </>
}
