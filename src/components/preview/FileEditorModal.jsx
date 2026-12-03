/* eslint-disable react-hooks/incompatible-library -- TanStack Virtual is intentionally used for large editable worksheets. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { AlertTriangle, CheckCircle2, Download, FilePenLine, Save, Upload, X } from 'lucide-react'
import Button from '../ui/Button.jsx'
import { formatBytes } from '../../utils/formatters.js'
import { getFileExtension } from '../../utils/fileTypes.js'
import { MAX_FILE_SIZE } from '../../utils/validators.js'
import { columnLabel, fetchPreviewContent, previewErrorMessage } from '../../utils/previewHelpers.js'
import { PREVIEW_KINDS, PREVIEW_LIMITS } from '../../utils/previewTypes.js'
import { canEditInBrowser, folderFromObjectKey, hasMatchingExtension, textMimeType } from '../../utils/fileEditing.js'
import { isOleDocument, isZipDocument } from '../../utils/wordFormat.js'
import { setWordEditorContent } from '../../utils/wordEditorContent.js'
import PreviewLoading from './PreviewLoading.jsx'
import '@raazkhnl/rk-editor-ui/styles.css'

const CELL_WIDTH = 160
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function SheetEditorGrid({ rows, search, onChange }) {
  const viewportRef = useRef(null)
  const visibleRows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return rows.map((row, index) => ({ row, index })).filter(({ row }) => !needle || row.some((cell) => String(cell ?? '').toLowerCase().includes(needle)))
  }, [rows, search])
  const columns = Math.min(200, Math.max(1, rows.reduce((maximum, row) => Math.max(maximum, row.length), 0)))
  const virtualizer = useVirtualizer({ count: visibleRows.length, getScrollElement: () => viewportRef.current, estimateSize: () => 39, overscan: 12, useFlushSync: false })

  return <div className="file-editor-sheet-viewport" ref={viewportRef}>
    <div className="file-editor-sheet-header" style={{ width: 54 + columns * CELL_WIDTH }}><span>#</span>{Array.from({ length: columns }, (_, index) => <b key={index}>{columnLabel(index)}</b>)}</div>
    <div className="file-editor-sheet-virtual" style={{ height: virtualizer.getTotalSize(), width: 54 + columns * CELL_WIDTH }}>
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const item = visibleRows[virtualRow.index]
        return <div className="file-editor-sheet-row" key={item.index} style={{ transform: `translateY(${virtualRow.start}px)`, height: virtualRow.size, width: 54 + columns * CELL_WIDTH }}>
          <span>{item.index + 1}</span>
          {Array.from({ length: columns }, (_, column) => <input key={column} value={String(item.row[column] ?? '')} onChange={(event) => onChange(item.index, column, event.target.value)} aria-label={`Row ${item.index + 1}, column ${columnLabel(column)}`} />)}
        </div>
      })}
    </div>
  </div>
}

export default function FileEditorModal({ file, kind, filesApi, onClose, onDownload, onSaved }) {
  const inputRef = useRef(null)
  const wordContainerRef = useRef(null)
  const wordShellRef = useRef(null)
  const converterRef = useRef(null)
  const originalETagRef = useRef(null)
  const [desktopMode, setDesktopMode] = useState(false)
  const direct = canEditInBrowser(kind) && !desktopMode
  const legacyWord = kind === PREVIEW_KINDS.LEGACY_DOC
  const word = kind === PREVIEW_KINDS.DOCX || legacyWord
  const [status, setStatus] = useState(direct ? 'loading' : 'ready')
  const [wordLoadingMessage, setWordLoadingMessage] = useState('')
  const [recoveredWord, setRecoveredWord] = useState(false)
  const [error, setError] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedName, setSavedName] = useState('')
  const [text, setText] = useState('')
  const [originalText, setOriginalText] = useState('')
  const [sheetState, setSheetState] = useState(null)
  const [sheetName, setSheetName] = useState('')
  const [sheetSearch, setSheetSearch] = useState('')
  const [revisedFile, setRevisedFile] = useState(null)
  const [failedSaveExport, setFailedSaveExport] = useState(null)

  useEffect(() => {
    if (!direct) return undefined
    const controller = new AbortController()
    const { signal } = controller
    let active = true
    ;(async () => {
      setStatus('loading')
      setError('')
      setFailedSaveExport(null)
      originalETagRef.current = null
      setRecoveredWord(false)
      setWordLoadingMessage('')
      try {
        const maxBytes = PREVIEW_LIMITS[kind]
        const expectedBytes = Number(file.size)
        if (expectedBytes > maxBytes) throw new Error('FILE_TOO_LARGE')
        const source = await filesApi.createPreviewUrl(file.key, signal)
        if (!source?.url) throw new Error('PREVIEW_FETCH_FAILED')
        const { buffer, etag } = await fetchPreviewContent(source.url, { signal, maxBytes, expectedBytes })
        if (!active) return
        originalETagRef.current = etag

        if (kind === PREVIEW_KINDS.TEXT) {
          const value = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
          setText(value)
          setOriginalText(value)
        } else if (kind === PREVIEW_KINDS.SPREADSHEET) {
          const XLSX = await import('xlsx')
          if (!active) return
          const workbook = XLSX.read(buffer, { type: 'array', cellDates: true, cellFormula: true, cellStyles: true })
          const rows = Object.fromEntries(workbook.SheetNames.map((name) => [name, XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: false, defval: '', blankrows: true })]))
          setSheetState({ XLSX, workbook, rows })
          setSheetName(workbook.SheetNames[0] || '')
        } else if (word) {
          let input = buffer
          let wordHtml
          const inputName = legacyWord ? file.name.replace(/\.doc$/i, '.docx') : file.name
          const recoverWord = async () => {
            signal.throwIfAborted()
            setWordLoadingMessage('Recovering editable content from the legacy Word file…')
            const { recoverLegacyWordHtml } = await import('../../utils/legacyWordRecovery.js')
            const html = await recoverLegacyWordHtml(buffer, signal)
            if (active) setRecoveredWord(true)
            return html
          }
          const binaryDoc = legacyWord && isOleDocument(buffer)
          if (legacyWord) {
            if (!binaryDoc && !isZipDocument(buffer)) throw new Error('INVALID_LEGACY_DOC')
            if (binaryDoc) {
              const { convertWordDocument, openLegacyWordConverter } = await import('../../utils/legacyWordConverter.js')
              if (!active) return
              try {
                const converter = openLegacyWordConverter({ initializeTimeout: 8_000, conversionTimeout: 8_000 })
                converterRef.current = converter
                await converter.initialize()
                if (!active) return
                setWordLoadingMessage('Reading the legacy Word file…')
                input = await convertWordDocument(converter, buffer, 'doc', 'docx')
              } catch {
                if (!active) return
                converterRef.current?.destroy()
                converterRef.current = null
                wordHtml = await recoverWord()
              }
            }
          }
          const { EditorShell } = await import('@raazkhnl/rk-editor-ui')
          if (!active || !wordContainerRef.current) return
          let importing = true
          const shell = new EditorShell({
            container: wordContainerRef.current,
            initialContent: '<p></p>',
            theme: 'light',
            outline: false,
            propertyPanel: false,
            trackAuthor: 'Grand Health user',
            onUpdate: () => {
              if (!importing && active) {
                setDirty(true)
                setSavedName('')
                setFailedSaveExport(null)
              }
            },
          })
          wordShellRef.current = shell
          if (!wordHtml) {
            try {
              const { ImportEngine } = await import('@raazkhnl/rk-editor-core')
              const importer = new ImportEngine()
              wordHtml = await importer.importDocx(new File([input], inputName, { type: DOCX_MIME }))
            } catch (cause) {
              if (!binaryDoc) throw cause
              if (!active) return
              wordHtml = await recoverWord()
            }
          }
          if (!active) return
          setWordEditorContent(shell.editor, wordHtml)
          importing = false
        }
        if (active) setStatus('ready')
      } catch (cause) {
        if (cause?.name !== 'AbortError' && active) {
          converterRef.current?.destroy()
          converterRef.current = null
          setError(previewErrorMessage(cause))
          setStatus('error')
        }
      }
    })()
    return () => {
      active = false
      controller.abort()
      wordShellRef.current?.destroy()
      wordShellRef.current = null
      converterRef.current?.destroy()
      converterRef.current = null
    }
  }, [direct, file.key, file.name, file.size, filesApi, kind, legacyWord, word])

  const requestClose = () => {
    if (saving) return
    if (dirty && !window.confirm('Discard your unsaved changes?')) return
    onClose()
  }

  useEffect(() => {
    const keydown = (event) => {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); requestClose() }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault() }
    }
    document.addEventListener('keydown', keydown, true)
    return () => document.removeEventListener('keydown', keydown, true)
  })

  const updateCell = (row, column, value) => {
    setSheetState((current) => {
      const nextRows = { ...current.rows, [sheetName]: current.rows[sheetName].map((cells, index) => index === row ? Object.assign([...cells], { [column]: value }) : cells) }
      const address = current.XLSX.utils.encode_cell({ r: row, c: column })
      const worksheet = current.workbook.Sheets[sheetName]
      const previous = worksheet[address] || {}
      worksheet[address] = { ...previous, t: 's', v: value, w: value }
      delete worksheet[address].f
      return { ...current, rows: nextRows }
    })
    setDirty(true)
    setSavedName('')
    setFailedSaveExport(null)
  }

  const validateText = () => {
    if (getFileExtension(file.name) !== 'json') return true
    try { JSON.parse(text); return true } catch {
      setError('This JSON is not valid yet. Fix the syntax before saving.')
      return false
    }
  }

  const createEditedBlob = async () => {
    if (direct && kind === PREVIEW_KINDS.TEXT) return new Blob([text], { type: textMimeType(file.name) })
    if (direct && kind === PREVIEW_KINDS.SPREADSHEET && sheetState) {
      const extension = getFileExtension(file.name)
      if (extension === 'csv') return new Blob([sheetState.XLSX.utils.sheet_to_csv(sheetState.workbook.Sheets[sheetName])], { type: 'text/csv;charset=utf-8' })
      const output = sheetState.XLSX.write(sheetState.workbook, { type: 'array', bookType: extension === 'xls' ? 'biff8' : 'xlsx', cellStyles: true })
      return new Blob([output], { type: 'application/octet-stream' })
    }
    if (direct && word && wordShellRef.current) {
      const { ExportEngine } = await import('@raazkhnl/rk-editor-core')
      const editor = wordShellRef.current.editor
      const exporter = new ExportEngine(editor.styleManager)
      const filename = legacyWord ? file.name.replace(/\.doc$/i, '.docx') : file.name
      const docx = await exporter.toBlob(editor.getJSON(), { filename, pageLayout: editor.getPageLayout() })
      if (!legacyWord) return docx
      const { convertWordDocument, openLegacyWordConverter } = await import('../../utils/legacyWordConverter.js')
      try {
        if (!converterRef.current) {
          converterRef.current = openLegacyWordConverter()
          await converterRef.current.initialize()
        }
        return await convertWordDocument(converterRef.current, await docx.arrayBuffer(), 'docx', 'doc')
      } catch (cause) {
        converterRef.current?.destroy()
        converterRef.current = null
        throw cause
      }
    }
    return revisedFile
  }

  const save = async (downloadAfterSave = false) => {
    if (saving) return
    setError('')
    if (direct && kind === PREVIEW_KINDS.TEXT && !validateText()) return
    const overwriteWarning = recoveredWord
      ? 'This replaces the original with the recovered content. Some formatting, headers, images, or embedded objects may be missing.'
      : 'This saves over the existing cloud file and cannot be undone unless S3 versioning is enabled.'
    if (!window.confirm(`Replace ${file.name}? ${overwriteWarning}`)) return
    const filename = file.name
    setSaving(true)
    setFailedSaveExport(null)
    let data
    let stored = false
    try {
      try {
        data = await createEditedBlob()
      } catch {
        setError(`The edited file could not be exported as .${getFileExtension(filename)}. Your changes are still in the editor.`)
        return
      }
      if (!data) { setError('Select the revised file from your computer first.'); return }
      if (data.size <= 0 || data.size > MAX_FILE_SIZE) { setError('The revised file must be larger than 0 bytes and no more than 100 MB.'); return }
      const result = await filesApi.replaceFile({
        key: file.key,
        filename,
        folder: folderFromObjectKey(file.key),
        data,
        ...(originalETagRef.current ? { expectedETag: originalETagRef.current } : {}),
      })
      stored = true
      originalETagRef.current = result?.etag ?? null
      setSavedName(filename)
      setDirty(false)
      if (kind === PREVIEW_KINDS.TEXT) setOriginalText(text)
      if (downloadAfterSave) downloadBlob(data, filename)
      await onSaved?.(result)
    } catch (cause) {
      if (data && !stored) setFailedSaveExport(data)
      setError(cause?.message || 'The changes could not be saved to the existing file.')
    } finally {
      setSaving(false)
    }
  }

  const selectRevision = (selected) => {
    setSavedName('')
    if (!selected) return
    setFailedSaveExport(null)
    if (!hasMatchingExtension(file.name, selected.name)) {
      setRevisedFile(null)
      setError(`Choose a .${getFileExtension(file.name) || 'matching'} file so the saved copy keeps the original format.`)
      return
    }
    if (selected.size <= 0 || selected.size > MAX_FILE_SIZE) {
      setRevisedFile(null)
      setError('The revised file must be larger than 0 bytes and no more than 100 MB.')
      return
    }
    setError('')
    setRevisedFile(selected)
    setDirty(true)
  }

  const canSave = dirty && (direct || Boolean(revisedFile))
  const rows = sheetState?.rows[sheetName] || []

  return <section className="file-editor-modal" role="dialog" aria-modal="true" aria-label={`Edit ${file.name}`}>
    <header className="file-editor-header">
      <div><span><FilePenLine size={18} />{direct ? 'Browser editor' : 'Native app workflow'}</span><h2>{file.name}</h2><p>Saving replaces <strong>{file.name}</strong> in secure storage. No duplicate file is created.</p></div>
      <button onClick={requestClose} disabled={saving} aria-label="Close editor"><X size={22} /></button>
    </header>

    {direct && word && <div className="file-editor-docx" hidden={status === 'error'} inert={saving || status !== 'ready'}>
      <p><AlertTriangle size={15} />{recoveredWord
        ? 'Recovered content. Review it before saving over the original. Some layout, headers, images, or embedded objects may be missing.'
        : `${legacyWord ? 'Edits will be saved in Word 97–2003 (.doc) format. ' : ''}Charts and complex Word formatting may be simplified when you save. Open Preview to see the full page layout.`}</p>
      <div className="file-editor-docx-host" ref={wordContainerRef} />
    </div>}
    {status === 'loading' && <div className={word ? 'file-editor-loading overlay' : 'file-editor-loading'}>
      <PreviewLoading label={wordLoadingMessage || (legacyWord ? 'Opening legacy Word editor. The first load may take a minute…' : 'Preparing secure editor…')} />
    </div>}
    {direct && status === 'error' && <div className="external-editor-workflow">
      <Button variant="secondary" onClick={() => { setError(''); setStatus('ready'); setDesktopMode(true) }}>Use desktop editing</Button>
    </div>}
      {direct && kind === PREVIEW_KINDS.TEXT && status === 'ready' && <div className="file-editor-text-wrap" inert={saving}>
        <div className="file-editor-status"><span>{text.split('\n').length.toLocaleString()} lines</span><span>{text.length.toLocaleString()} characters</span><span>{dirty ? 'Unsaved changes' : 'No unsaved changes'}</span></div>
        <textarea className="file-editor-text" value={text} spellCheck={false} onChange={(event) => {
          setText(event.target.value)
          setDirty(event.target.value !== originalText)
          setSavedName('')
          setError('')
          setFailedSaveExport(null)
        }} aria-label={`Edit contents of ${file.name}`} />
      </div>}

      {direct && kind === PREVIEW_KINDS.SPREADSHEET && status === 'ready' && sheetState && <div className="file-editor-sheet" inert={saving}>
        <div className="file-editor-sheet-tools"><div>{sheetState.workbook.SheetNames.map((name) => <button className={name === sheetName ? 'active' : ''} key={name} onClick={() => setSheetName(name)}>{name}</button>)}</div><input value={sheetSearch} onChange={(event) => setSheetSearch(event.target.value)} placeholder="Filter worksheet rows" aria-label="Filter worksheet rows" /></div>
        <SheetEditorGrid rows={rows} search={sheetSearch} onChange={updateCell} />
        <p className="file-editor-caution"><AlertTriangle size={16} />Editing a cell replaces that cell's formula with its new value. Complex Excel formatting and macros may not round-trip exactly.</p>
      </div>}

      {!direct && <div className="external-editor-workflow" inert={saving}>
        <div className="external-editor-steps"><article><b>1</b><div><strong>Download the file</strong><p>Open it in the appropriate trusted desktop application and make your changes.</p><Button variant="secondary" onClick={() => onDownload(file)}><Download size={17} />Download file</Button></div></article><article><b>2</b><div><strong>Select your revised file</strong><p>Keep the same file extension. The browser checks the size and format before upload.</p><Button variant="secondary" onClick={() => inputRef.current?.click()}><Upload size={17} />Choose revised file</Button><input ref={inputRef} type="file" hidden accept={getFileExtension(file.name) ? `.${getFileExtension(file.name)}` : undefined} onChange={(event) => { selectRevision(event.target.files?.[0]); event.target.value = '' }} />{revisedFile && <span className="selected-revision"><CheckCircle2 size={16} /><strong>{revisedFile.name}</strong> · {formatBytes(revisedFile.size)}</span>}</div></article><article><b>3</b><div><strong>Replace the existing file</strong><p>The revised content is saved to the same secure cloud object without creating a duplicate.</p></div></article></div>
      </div>}

    {(error || savedName) && <div className={`file-editor-notice ${savedName ? 'success' : 'error'}`} role="status">{savedName ? <CheckCircle2 size={18} /> : <AlertTriangle size={18} />}<span>{savedName ? `Saved changes to ${savedName}.` : error}</span></div>}

    <footer className="file-editor-footer">
      <Button variant="ghost" disabled={saving} onClick={requestClose}>Close</Button>
      {failedSaveExport
        ? <Button variant="secondary" onClick={() => downloadBlob(failedSaveExport, file.name)}><Download size={17} />Download edited file</Button>
        : <Button variant="secondary" disabled={!canSave || saving || status !== 'ready'} loading={saving} onClick={() => save(true)}><Download size={17} />Save & download</Button>}
      <Button disabled={!canSave || saving || status !== 'ready'} loading={saving} onClick={() => save(false)}><Save size={17} />Save changes</Button>
    </footer>
  </section>
}
