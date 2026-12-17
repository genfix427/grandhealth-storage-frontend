import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useFiles } from './useFiles.js'

const getAccessToken = vi.hoisted(() => async () => 'test-token')
vi.mock('../auth/useAuth.js', () => ({ useAuth: () => ({ getAccessToken }) }))

it('publishes the first batch while automatically requesting the remaining folders', async () => {
  const first = { files: [{ key: 'company/Reports/first.doc' }], folders: [], nextCursor: 'continue' }
  const last = { files: [], folders: ['company/Reports/Archive/'], nextCursor: null }
  let finishListing
  const nextResponse = new Promise((resolve) => { finishListing = resolve })
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(first)).mockReturnValueOnce(nextResponse)
  vi.stubGlobal('fetch', fetch)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  try {
    const { result } = renderHook(() => useFiles('Reports/'), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    })
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(result.current.data.pages).toEqual([first])
    expect(result.current.isLoading).toBe(false)
    expect(result.current.incomplete).toBe(true)
    await act(async () => { finishListing(Response.json(last)) })
    await waitFor(() => expect(result.current.data.pages).toEqual([first, last]))
    expect(result.current.incomplete).toBe(false)
  } finally {
    await client.cancelQueries()
    vi.unstubAllGlobals()
  }
})
