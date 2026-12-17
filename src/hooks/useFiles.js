import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { env } from '../config/env.js'
import { useAuth } from '../auth/useAuth.js'
import { createApiClient } from '../api/apiClient.js'
import { createFilesApi, readFolderPage } from '../api/filesApi.js'

export function useFilesApi() {
  const { getAccessToken } = useAuth()
  return useMemo(() => createFilesApi(createApiClient({ baseUrl: env.apiBaseUrl, getAccessToken })), [getAccessToken])
}

export function useFiles(folder = '') {
  const filesApi = useFilesApi()
  const query = useInfiniteQuery({
    queryKey: ['files', folder],
    queryFn: ({ pageParam, signal }) => readFolderPage(filesApi, folder, pageParam, signal),
    initialPageParam: undefined,
    getNextPageParam: (lastPage, _pages, _cursor, cursors) =>
      lastPage.nextCursor && !cursors.includes(lastPage.nextCursor) ? lastPage.nextCursor : undefined,
  })
  const { fetchNextPage, hasNextPage, isFetching, isError, data, dataUpdatedAt } = query
  useEffect(() => {
    if (hasNextPage && !isFetching && !isError) void fetchNextPage({ cancelRefetch: false })
  }, [dataUpdatedAt, fetchNextPage, hasNextPage, isFetching, isError])

  const nextCursor = data?.pages.at(-1)?.nextCursor
  const incomplete = Boolean(nextCursor)
  return { ...query, incomplete, listingStalled: incomplete && !hasNextPage }
}
