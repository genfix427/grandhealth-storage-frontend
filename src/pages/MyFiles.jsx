import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, CloudUpload, FolderOpen, SearchX } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '../auth/useAuth.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { useDebounce } from '../hooks/useDebounce.js'
import { useFiles, useFilesApi } from '../hooks/useFiles.js'
import { forgetFolderFile, forgetFolderTree, mergeFolderFiles, recordFolderFiles, useRecentFolderFiles } from '../hooks/recentFolderFiles.js'
import { useFilePreview } from '../hooks/useFilePreview.js'
import { useFolderDownload } from '../hooks/useFolderDownload.js'
import { getFileType } from '../utils/fileTypes.js'
import { folderFromObjectKey } from '../utils/fileEditing.js'
import { isFolderMarker, normalizeFolder, normalizeRelativeFolder } from '../utils/validators.js'
import Button from '../components/ui/Button.jsx'
import EmptyState from '../components/ui/EmptyState.jsx'
import ErrorState from '../components/ui/ErrorState.jsx'
import LoadingSkeleton from '../components/ui/LoadingSkeleton.jsx'
import FileBreadcrumbs from '../components/files/FileBreadcrumbs.jsx'
import FileToolbar from '../components/files/FileToolbar.jsx'
import FolderCard from '../components/files/FolderCard.jsx'
import FileCard from '../components/files/FileCard.jsx'
import FileTable from '../components/files/FileTable.jsx'
import FileDetailsPanel from '../components/files/FileDetailsPanel.jsx'
import FileBatchDeletion from '../components/files/FileBatchDeletion.jsx'
import FileClipboard from '../components/files/FileClipboard.jsx'
import UploadManager from '../components/files/UploadManager.jsx'
import UploadFolderPicker from '../components/files/UploadFolderPicker.jsx'
import CreateFolderModal from '../components/files/CreateFolderModal.jsx'
import DeleteConfirmationModal from '../components/files/DeleteConfirmationModal.jsx'

const FilePreviewModal = lazy(() => import('../components/preview/FilePreviewModal.jsx'))

export default function MyFiles() {
  const [params, setParams] = useSearchParams()
  const folder = normalizeRelativeFolder(params.get('folder') || '')
  const queryClient = useQueryClient()
  const query = useFiles(folder)
  const recentFiles = useRecentFolderFiles(folder)
  const filesApi = useFilesApi()
  const { downloadFolder, downloadingFolder } = useFolderDownload(filesApi)
  const { can } = useAuth()
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebounce(search)
  const [view, setView] = useState(() => localStorage.getItem('ghs-file-view') || 'grid')
  const [sort, setSort] = useState(() => localStorage.getItem('ghs-file-sort') || 'newest')
  const [type, setType] = useState('all')
  const [selected, setSelected] = useState(null)
  const [fileSelection, setFileSelection] = useState(null)
  const [uploadFolder, setUploadFolder] = useState(null)
  const [createFolderOpen, setCreateFolderOpen] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [copySource, setCopySource] = useState(null)
  const [copying, setCopying] = useState(false)
  const [moveRequest, setMoveRequest] = useState(null)

  if (fileSelection && fileSelection.folder !== folder) setFileSelection(null)

  useEffect(() => { localStorage.setItem('ghs-file-view', view) }, [view])
  useEffect(() => { localStorage.setItem('ghs-file-sort', sort) }, [sort])

  const loadedFiles = useMemo(() => mergeFolderFiles(query.data?.pages, recentFiles).filter((file) => !isFolderMarker(file)), [query.data, recentFiles])
  const folders = useMemo(() => [...new Set(query.data?.pages.flatMap((page) => page.folders || []) || [])], [query.data])
  const files = useMemo(() => {
    const needle = debouncedSearch.trim().toLowerCase()
    const filtered = loadedFiles.filter((file) => {
      const fileType = getFileType(file.name)
      const typeMatch = type === 'all' || fileType === type || (type === 'other' && !['pdf', 'word', 'sheet', 'slides', 'image', 'archive'].includes(fileType))
      return typeMatch && (!needle || file.name.toLowerCase().includes(needle))
    })
    return filtered.sort((a, b) => {
      if (sort === 'name-asc') return a.name.localeCompare(b.name)
      if (sort === 'name-desc') return b.name.localeCompare(a.name)
      if (sort === 'oldest') return new Date(a.lastModified) - new Date(b.lastModified)
      if (sort === 'largest') return b.size - a.size
      if (sort === 'smallest') return a.size - b.size
      return new Date(b.lastModified) - new Date(a.lastModified)
    })
  }, [loadedFiles, debouncedSearch, type, sort])
  const preview = useFilePreview(files)
  const canCopy = can(PERMISSIONS.COPY_FILES)
  const canDeleteFiles = can(PERMISSIONS.DELETE_FILES)
  const canDeleteFolders = can(PERMISSIONS.DELETE_FOLDERS)
  const canMove = can(PERMISSIONS.MOVE_FILES)
  const canWrite = can(PERMISSIONS.UPLOAD_FILES)
  const openUpload = () => setUploadFolder(folder)
  const checkedKeys = fileSelection?.folder === folder ? fileSelection.keys : undefined
  const selectedForDeletion = canDeleteFiles && checkedKeys && !query.isError
    ? files.filter((file) => checkedKeys.has(file.key)) : []

  const toggleFileCheck = (key, checked) => {
    setFileSelection((current) => {
      const keys = new Set(current?.keys)
      if (checked) keys.add(key)
      else keys.delete(key)
      return keys.size ? { folder, keys } : null
    })
  }

  const handleRemovedFiles = (keys) => {
    setFileSelection((current) => {
      if (!current || !keys.some((key) => current.keys.has(key))) return current
      const remaining = new Set(current.keys)
      for (const key of keys) remaining.delete(key)
      return remaining.size ? { ...current, keys: remaining } : null
    })
    setSelected((current) => keys.includes(current?.key) ? null : current)
    if (keys.includes(preview.file?.key)) preview.closePreview()
  }

  const navigateFolder = (nextFolder) => {
    setSelected(null)
    setSearch('')
    setParams(nextFolder ? { folder: nextFolder } : {})
  }
  const goBack = () => { const parts = folder.split('/').filter(Boolean); parts.pop(); navigateFolder(parts.length ? `${parts.join('/')}/` : '') }
  const download = async (file) => {
    setDownloading(true)
    try {
      const { url } = await filesApi.createDownloadUrl(file.key)
      const link = document.createElement('a'); link.href = url; link.download = file.name; link.rel = 'noopener'; document.body.appendChild(link); link.click(); link.remove()
      toast.success('Your secure download has started.')
    } catch (error) { toast.error(error.message || 'File download failed. Please try again.') }
    finally { setDownloading(false) }
  }
  const requestFileDelete = (file) => setDeleteTarget({ type: 'file', name: file.name, file })
  const requestFolderDelete = (folderPath, name) => setDeleteTarget({ type: 'folder', name, folder: normalizeFolder(folderPath) })
  const requestFileMove = canMove ? (file) => setMoveRequest({
    folder,
    files: [{ ...file, moveId: crypto.randomUUID() }],
    moving: true,
  }) : undefined
  const copyFile = async (destination) => {
    if (!copySource || copying) return
    setCopying(true)
    try {
      const copied = await filesApi.copyFile(copySource.key, destination)
      setCopySource(null)
      if (destination === folder) { setSearch(''); setType('all') }
      await recordFolderFiles(queryClient, destination, [copied])
      toast.success('File copied to the selected folder.')
    } catch (error) {
      toast.error(error?.message || 'The file could not be copied.')
    } finally {
      setCopying(false)
    }
  }
  const fileSaved = (result) => {
    if (!result?.key) return query.refetch()
    return recordFolderFiles(queryClient, folderFromObjectKey(result.key), [{
      key: result.key, name: result.filename, size: result.size, lastModified: new Date().toISOString(),
    }])
  }
  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      if (deleteTarget.type === 'file') {
        await filesApi.deleteFile(deleteTarget.file.key)
        forgetFolderFile(queryClient, folderFromObjectKey(deleteTarget.file.key), deleteTarget.file.key)
        handleRemovedFiles([deleteTarget.file.key])
        toast.success(`“${deleteTarget.name}” was permanently deleted.`)
      } else {
        await filesApi.deleteFolder(deleteTarget.folder)
        forgetFolderTree(queryClient, deleteTarget.folder)
        toast.success(`Folder “${deleteTarget.name}” and its contents were permanently deleted.`)
      }
      setDeleteTarget(null)
      await query.refetch()
    } catch (error) {
      if (error?.code === 'PARTIAL_FOLDER_DELETE') {
        forgetFolderTree(queryClient, deleteTarget.folder)
        await query.refetch()
      }
      toast.error(error?.message || 'Deletion failed.')
    } finally {
      setDeleting(false)
    }
  }

  const fileActions = {
    onToggleCheck: canDeleteFiles ? toggleFileCheck : undefined,
    onPreview: preview.openPreview,
    onDownload: download,
    onCopy: canWrite ? setCopySource : undefined,
    onMove: requestFileMove,
    onDelete: requestFileDelete,
    canDelete: canDeleteFiles,
    downloading,
  }

  return <div className={`page files-page ${selected ? 'has-details' : ''}`}>
    <div className="files-main">
      <div className="files-heading"><div>{folder && <button className="back-btn" onClick={goBack} aria-label="Go back"><ChevronLeft size={20} /></button>}<div><FileBreadcrumbs folder={folder} onNavigate={navigateFolder} /><p>{loadedFiles.length} files and {folders.length} folders currently loaded</p></div></div><span className="search-scope">Search applies to loaded results</span></div>
      <FileToolbar search={search} onSearch={(value) => { setSearch(value); setFileSelection(null) }} view={view} onView={setView} sort={sort} onSort={setSort} type={type} onType={(value) => { setType(value); setFileSelection(null) }} onUpload={openUpload} onCreateFolder={() => setCreateFolderOpen(true)} onRefresh={query.refetch} canUpload={canWrite} refreshing={query.isFetching} />
      {(canCopy || canDeleteFiles) && <div className="file-management-tools">
        {canCopy && <FileClipboard
          key={moveRequest?.files[0].moveId}
          filesApi={filesApi}
          initialFolder={folder}
          initialMove={moveRequest}
          canMove={canMove}
          onMoved={handleRemovedFiles}
        />}
        {canDeleteFiles && <FileBatchDeletion
          filesApi={filesApi}
          initialFolder={folder}
          selectedFiles={selectedForDeletion}
          onDeleted={handleRemovedFiles}
        />}
        {selectedForDeletion.length > 0 && <Button variant="ghost" onClick={() => setFileSelection(null)}>Clear file selection</Button>}
      </div>}
      {query.isLoading ? <LoadingSkeleton rows={view === 'grid' ? 8 : 6} cards={view === 'grid'} /> : query.isError ? <ErrorState message={query.error.status === 500 ? 'The request reached AWS, but the storage service failed. Check the Lambda logs and its S3 permissions.' : query.error.message} requestId={query.error.requestId} onRetry={query.refetch} /> : <>
        {folders.length > 0 && !debouncedSearch && type === 'all' && <section className="folder-section"><h2>Folders</h2><div className="folder-grid">{folders.map((item) => <FolderCard key={item} folder={item} onOpen={() => navigateFolder(normalizeFolder(item))} onDownload={can(PERMISSIONS.DOWNLOAD_FILES) ? downloadFolder : undefined} downloadingFolder={downloadingFolder} onDelete={requestFolderDelete} canDelete={canDeleteFolders} />)}</div></section>}
        <section className="file-section"><div className="file-section-title"><h2>Files</h2><span>{files.length} visible</span></div>
          {files.length ? view === 'grid' ? <div className="file-grid">{files.map((file) => <FileCard
            key={file.key}
            file={file}
            selected={selected?.key === file.key}
            onSelect={() => setSelected(file)}
            checked={checkedKeys?.has(file.key) ?? false}
            {...fileActions}
          />)}</div> : <FileTable files={files} selectedKey={selected?.key} onSelect={setSelected} checkedKeys={checkedKeys} {...fileActions} /> : <EmptyState icon={debouncedSearch || type !== 'all' ? SearchX : FolderOpen} title={debouncedSearch || type !== 'all' ? 'No matching loaded files' : 'This folder is empty'} description={debouncedSearch || type !== 'all' ? 'Try changing your search or filter. Search only covers results already loaded.' : canWrite ? 'Create a folder or upload a file to organize this location.' : 'There are no files available in this folder.'} action={canWrite && !debouncedSearch && type === 'all' ? <div className="empty-actions"><Button variant="secondary" onClick={() => setCreateFolderOpen(true)}><FolderOpen size={17} />New folder</Button><Button onClick={openUpload}><CloudUpload size={17} />Upload files</Button></div> : null} />}
        </section>
        {query.hasNextPage && <div className="load-more"><Button variant="secondary" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>Load more results</Button><span>Additional API pages are available.</span></div>}
      </>}
    </div>
    <FileDetailsPanel file={selected} onClose={() => setSelected(null)} onPreview={preview.openPreview} onDownload={download} onDelete={requestFileDelete} canDelete={canDeleteFiles} downloading={downloading} />
    {uploadFolder !== null && <UploadManager
      open onClose={() => setUploadFolder(null)} folder={uploadFolder} filesApi={filesApi}
      onComplete={(files) => {
        if (folder === uploadFolder) { setSearch(''); setType('all') }
        return recordFolderFiles(queryClient, uploadFolder, files)
      }}
    />}
    <CreateFolderModal open={createFolderOpen} onClose={() => setCreateFolderOpen(false)} parentFolder={folder} filesApi={filesApi} onComplete={query.refetch} />
    <DeleteConfirmationModal target={deleteTarget} deleting={deleting} onClose={() => setDeleteTarget(null)} onConfirm={confirmDelete} />
    {copySource && <UploadFolderPicker title="Copy file" description={copySource.name} submitLabel="Copy here" initialFolder={folder} busy={copying} onClose={() => setCopySource(null)} onSelect={copyFile} />}
    {preview.file && <Suspense fallback={null}><FilePreviewModal key={preview.file.key} file={preview.file} filesApi={filesApi} canEdit={canWrite} onClose={preview.closePreview} onDownload={download} onSaved={fileSaved} onPrevious={preview.previous} onNext={preview.next} hasPrevious={preview.hasPrevious} hasNext={preview.hasNext} /></Suspense>}
  </div>
}
