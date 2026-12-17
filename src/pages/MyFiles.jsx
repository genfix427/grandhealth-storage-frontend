import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { ChevronLeft, CloudUpload, FolderOpen, SearchX } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useAuth } from '../auth/useAuth.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { folderListingMessage } from '../api/filesApi.js'
import { useDebounce } from '../hooks/useDebounce.js'
import { useFiles, useFilesApi } from '../hooks/useFiles.js'
import { forgetFolderFile, forgetFolderFiles, forgetFolderTree, mergeFolderFiles, recordFolderFiles, useRecentFolderFiles } from '../hooks/recentFolderFiles.js'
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
import FileGrid from '../components/files/FileGrid.jsx'
import FilePagination, { filePageSizes } from '../components/files/FilePagination.jsx'
import FileTable from '../components/files/FileTable.jsx'
import FileDetailsPanel from '../components/files/FileDetailsPanel.jsx'
import FileBatchDeletion from '../components/files/FileBatchDeletion.jsx'
import WordBatchConversion from '../components/files/WordBatchConversion.jsx'
import FileClipboard from '../components/files/FileClipboard.jsx'
import UploadManager from '../components/files/UploadManager.jsx'
import UploadFolderPicker from '../components/files/UploadFolderPicker.jsx'
import CreateFolderModal from '../components/files/CreateFolderModal.jsx'
import DeleteConfirmationModal from '../components/files/DeleteConfirmationModal.jsx'
import './MyFiles.css'

const FilePreviewModal = lazy(() => import('../components/preview/FilePreviewModal.jsx'))

export default function MyFiles() {
  const [params, setParams] = useSearchParams()
  const folder = normalizeRelativeFolder(params.get('folder') || '')
  const sizeParam = Number(params.get('size'))
  const pageSize = filePageSizes.includes(sizeParam) ? sizeParam : filePageSizes[0]
  const pageParam = Number(params.get('page'))
  const queryClient = useQueryClient()
  const query = useFiles(folder)
  const listingUnavailable = query.isError && !query.data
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

  const folderFiles = useMemo(() => mergeFolderFiles(query.data?.pages, recentFiles).filter((file) => !isFolderMarker(file)), [query.data, recentFiles])
  const folders = useMemo(() => [...new Set(query.data?.pages.flatMap((page) => page.folders || []) || [])], [query.data])
  const files = useMemo(() => {
    const needle = debouncedSearch.trim().toLowerCase()
    const filtered = folderFiles.filter((file) => {
      if (needle && !file.name.toLowerCase().includes(needle)) return false
      if (type === 'all') return true
      const fileType = getFileType(file.name)
      return fileType === type || (type === 'other' && !['pdf', 'word', 'sheet', 'slides', 'image', 'archive'].includes(fileType))
    })
    return filtered.sort((a, b) => {
      if (sort === 'name-asc') return a.name.localeCompare(b.name)
      if (sort === 'name-desc') return b.name.localeCompare(a.name)
      if (sort === 'oldest') return Date.parse(a.lastModified) - Date.parse(b.lastModified)
      if (sort === 'largest') return b.size - a.size
      if (sort === 'smallest') return a.size - b.size
      return Date.parse(b.lastModified) - Date.parse(a.lastModified)
    })
  }, [folderFiles, debouncedSearch, type, sort])
  const lastPage = Math.max(1, Math.ceil(files.length / pageSize))
  const page = Number.isSafeInteger(pageParam) && pageParam > 0 ? Math.min(pageParam, lastPage) : 1
  const pageFiles = files.slice((page - 1) * pageSize, page * pageSize)
  const listingPageKey = JSON.stringify([folder, page, pageSize, sort, type, debouncedSearch])
  const preview = useFilePreview(files)
  const canCopy = can(PERMISSIONS.COPY_FILES)
  const canDeleteFiles = can(PERMISSIONS.DELETE_FILES)
  const canDeleteFolders = can(PERMISSIONS.DELETE_FOLDERS)
  const canMove = can(PERMISSIONS.MOVE_FILES)
  const canWrite = can(PERMISSIONS.UPLOAD_FILES)
  const openUpload = () => setUploadFolder(folder)
  const checkedKeys = fileSelection?.folder === folder ? fileSelection.keys : undefined
  const selectedForDeletion = canDeleteFiles && checkedKeys && !listingUnavailable
    ? files.filter((file) => checkedKeys.has(file.key)) : []

  const changePage = (nextPage, nextSize = pageSize, replace = false) => {
    const next = new URLSearchParams(params)
    if (nextPage > 1) next.set('page', String(nextPage))
    else next.delete('page')
    if (nextSize !== filePageSizes[0]) next.set('size', String(nextSize))
    else next.delete('size')
    if (next.toString() !== params.toString()) setParams(next, { replace })
  }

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
    const next = new URLSearchParams()
    if (nextFolder) next.set('folder', nextFolder)
    if (pageSize !== filePageSizes[0]) next.set('size', String(pageSize))
    setParams(next)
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
    const savedFolder = folderFromObjectKey(result.key)
    const updated = {
      key: result.key, name: result.filename, size: result.size, lastModified: new Date().toISOString(),
    }
    if (result.replacedKey) {
      forgetFolderFile(queryClient, savedFolder, result.replacedKey)
      handleRemovedFiles([result.replacedKey])
      if (preview.file?.key === result.replacedKey) preview.openPreview(updated)
      toast.success(`Saved ${updated.name}.`)
    }
    void recordFolderFiles(queryClient, savedFolder, [updated])
  }
  const wordFilesConverted = (_convertedFolder, results) => {
    const lastModified = new Date().toISOString()
    const byFolder = Map.groupBy(results, ({ key }) => folderFromObjectKey(key))
    for (const [convertedFolder, converted] of byFolder) {
      forgetFolderFiles(queryClient, convertedFolder, converted.map(({ replacedKey }) => replacedKey))
      void recordFolderFiles(queryClient, convertedFolder, converted.map(({ key, filename, size }) => ({ key, name: filename, size, lastModified })))
    }
    handleRemovedFiles(results.map(({ replacedKey }) => replacedKey))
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
      <div className="files-heading"><div>{folder && <button className="back-btn" onClick={goBack} aria-label="Go back"><ChevronLeft size={20} /></button>}<div>
        <FileBreadcrumbs folder={folder} onNavigate={navigateFolder} />
        <p aria-live="polite">{query.isLoading ? 'Loading files and folders…' : listingUnavailable ? 'Folder listing unavailable' : `${folderFiles.length.toLocaleString('en-US')} ${folderFiles.length === 1 ? 'file' : 'files'} · ${folders.length.toLocaleString('en-US')} ${folders.length === 1 ? 'folder' : 'folders'}${query.incomplete ? ' found so far' : ''}`}</p>
      </div></div></div>
      <FileToolbar
        search={search} onSearch={(value) => { setSearch(value); setFileSelection(null); changePage(1, pageSize, true) }}
        view={view} onView={setView} sort={sort} onSort={(value) => { setSort(value); changePage(1, pageSize, true) }}
        type={type} onType={(value) => { setType(value); setFileSelection(null); changePage(1, pageSize, true) }}
        onUpload={openUpload} onCreateFolder={() => setCreateFolderOpen(true)} onRefresh={query.refetch} canUpload={canWrite} refreshing={query.isFetching}
      />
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
        {canDeleteFiles && canWrite && <WordBatchConversion
          filesApi={filesApi}
          folder={folder}
          files={folderFiles}
          selectedFiles={selectedForDeletion}
          folderComplete={Boolean(query.data) && !query.incomplete && !query.isError}
          onConverted={wordFilesConverted}
        />}
        {selectedForDeletion.length > 0 && <Button variant="ghost" onClick={() => setFileSelection(null)}>Clear file selection</Button>}
      </div>}
      {query.isLoading ? <LoadingSkeleton rows={view === 'grid' ? 8 : 6} cards={view === 'grid'} /> : listingUnavailable ? <ErrorState message={folderListingMessage(query.error)} requestId={query.error.requestId} onRetry={query.refetch} /> : <>
        {(query.listingStalled || query.isError) ? <div className="load-more">
          <span role="status">{query.incomplete ? 'Some folder results could not be loaded.' : 'The folder could not be refreshed.'}</span>
          <Button variant="secondary" onClick={() => query.isFetchNextPageError ? query.fetchNextPage() : query.refetch()}>Retry listing</Button>
        </div> : query.incomplete && <p className="folder-scan-status" role="status">Finding the rest of the files and folders…</p>}
        {folders.length > 0 && <section className="folder-section" aria-labelledby="current-folders"><h2 id="current-folders">Folders</h2><div className="folder-grid folder-directory" tabIndex={folders.length > 5 ? 0 : undefined}>{folders.map((item) => <FolderCard key={item} folder={item} onOpen={() => navigateFolder(normalizeFolder(item))} onDownload={can(PERMISSIONS.DOWNLOAD_FILES) ? downloadFolder : undefined} downloadingFolder={downloadingFolder} onDelete={requestFolderDelete} canDelete={canDeleteFolders} />)}</div></section>}
        <section className="file-section" aria-labelledby="current-files">
          <div className="file-section-title"><h2 id="current-files">Files</h2></div>
          <FilePagination page={page} pageSize={pageSize} total={files.length} onChange={changePage} incomplete={query.incomplete} />
          {pageFiles.length ? (view === 'grid' ? <FileGrid key={listingPageKey} files={pageFiles} selectedKey={selected?.key} onSelect={setSelected} checkedKeys={checkedKeys} {...fileActions} />
            : <FileTable key={listingPageKey} files={pageFiles} selectedKey={selected?.key} onSelect={setSelected} checkedKeys={checkedKeys} {...fileActions} />)
            : !query.incomplete && <EmptyState icon={debouncedSearch || type !== 'all' ? SearchX : FolderOpen} title={debouncedSearch || type !== 'all' ? 'No matching files' : 'No files in this folder'} description={debouncedSearch || type !== 'all' ? 'Try changing your search or filter.' : canWrite ? 'Upload files here or open a subfolder.' : 'Check a subfolder for files.'} action={canWrite && !debouncedSearch && type === 'all' ? <div className="empty-actions"><Button variant="secondary" onClick={() => setCreateFolderOpen(true)}><FolderOpen size={17} />New folder</Button><Button onClick={openUpload}><CloudUpload size={17} />Upload files</Button></div> : null} />}
        </section>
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
