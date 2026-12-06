import { useMemo } from 'react'
import { useAuth } from '../auth/useAuth.js'
import { env } from '../config/env.js'
import { createApiClient } from './apiClient.js'

function queryPath(path, parameters) {
  const query = new URLSearchParams(Object.entries(parameters).filter(([, value]) => value))
  return query.size ? `${path}?${query}` : path
}

export function useEmployeeApi() {
  const { getAccessToken } = useAuth()
  return useMemo(() => {
    const request = createApiClient({ baseUrl: env.apiBaseUrl, getAccessToken })
    return {
      listEmployees: (cursor, signal) => request(queryPath('/admin/employees', { cursor }), { signal }),
      getRecords: ({ username, section, cursor, signal }) => request(
        queryPath(username ? '/admin/employee' : '/my-tasks', { username, section, cursor }), { signal },
      ),
      assignTask: (body) => request('/admin/employee/tasks', { method: 'POST', body }),
      updateStatus: (body) => request('/my-tasks/status', { method: 'POST', body }),
      logContribution: (body) => request('/my-tasks/contributions', { method: 'POST', body }),
    }
  }, [getAccessToken])
}
