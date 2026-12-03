export function readLegacyWord(buffer, signal) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./legacyWordReader.worker.js', import.meta.url), { type: 'module' })
  return new Promise((resolve, reject) => {
    const finish = (error, content) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
      worker.terminate()
      if (error) reject(error)
      else resolve(content)
    }
    const failed = () => finish(new Error('LEGACY_EDIT_RECOVERY_FAILED'))
    const abort = () => finish(signal.reason)
    const timeout = setTimeout(failed, 30_000)
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = failed
    worker.onmessageerror = failed
    worker.onmessage = ({ data }) => finish(data.error ? new Error(data.error) : null, data)
    try {
      const bytes = buffer.slice(0)
      worker.postMessage(bytes, [bytes])
    } catch {
      failed()
    }
  })
}
