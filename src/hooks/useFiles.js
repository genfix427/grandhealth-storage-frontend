import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { env } from '../config/env.js'
import { useAuth } from '../auth/useAuth.js'
import { createApiClient } from '../api/apiClient.js'
import { createFilesApi, listFolderPages } from '../api/filesApi.js'

export function useFilesApi() {
  const { getAccessToken } = useAuth()
  return useMemo(() => createFilesApi(createApiClient({ baseUrl: env.apiBaseUrl, getAccessToken })), [getAccessToken])
}

export function useFiles(folder = '') {
  const filesApi = useFilesApi()
  return useQuery({
    queryKey: ['files', folder],
    queryFn: ({ signal }) => listFolderPages(filesApi, folder, signal),
  })
}
