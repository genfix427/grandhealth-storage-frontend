import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Employees, { MyTasks } from './Employees.jsx'
import { hasPermission } from '../auth/permissions.js'

const { api, auth } = vi.hoisted(() => ({
  api: { listEmployees: vi.fn(), getRecords: vi.fn(), assignTask: vi.fn(), updateStatus: vi.fn(), logContribution: vi.fn() },
  auth: { groups: ['Admin'] },
}))

vi.mock('../api/employeeApi.js', () => ({ useEmployeeApi: () => api }))
vi.mock('../auth/useAuth.js', () => ({
  useAuth: () => ({ can: (permission) => hasPermission(auth.groups, permission), identity: { username: 'viewer', name: 'Sample Viewer' } }),
}))

const employee = { username: 'employee', name: 'Sample Employee', email: 'employee@example.test', enabled: true }
const task = { id: 'task', title: 'Review workspace documents', status: 'assigned', assignedAt: '2026-12-06', assignedBy: 'example-admin' }
const counts = { assigned: 1, in_progress: 0, completed: 0 }

function show(path) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}><Routes>
      <Route path="/admin/employees" element={<Employees />} />
      <Route path="/tasks" element={<MyTasks />} />
      <Route path="/dashboard" element={<h2>Dashboard</h2>} />
    </Routes></MemoryRouter>
  </QueryClientProvider>)
}

beforeEach(() => {
  vi.resetAllMocks()
  auth.groups = ['Admin']
  api.listEmployees.mockResolvedValue({ items: [employee], nextCursor: null })
  api.getRecords.mockImplementation(async ({ section, username }) => ({
    ...(username ? { employee } : {}), counts, nextCursor: null,
    items: section === 'tasks' ? [task] : [{ id: 'log', actor: employee.username, type: 'contribution', title: 'Report reviewed', note: 'Summary shared with the team.', at: '2026-12-06' }],
  }))
})

describe('employee directory and work records', () => {
  it('opens the selected employee, identifies contributions, and submits a real task assignment request', async () => {
    show('/admin/employees')
    fireEvent.click(await screen.findByRole('link', { name: /Sample Employee/ }))
    expect(await screen.findByRole('heading', { name: task.title })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Activity log' }))
    expect(await screen.findByText('Summary shared with the team.')).toBeInTheDocument()
    expect(api.getRecords).toHaveBeenLastCalledWith(expect.objectContaining({ username: employee.username, section: 'activity' }))

    api.assignTask.mockResolvedValue({})
    fireEvent.click(screen.getByRole('button', { name: 'Assign task' }))
    const form = within(screen.getByRole('dialog', { name: 'Assign task' }))
    fireEvent.change(form.getByLabelText('Title'), { target: { value: 'Prepare weekly summary' } })
    fireEvent.click(form.getByRole('button', { name: 'Assign task' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.assignTask).toHaveBeenCalledWith(expect.objectContaining({ username: employee.username, title: 'Prepare weekly summary' }))
  })

  it('lets employees complete an assignment and submit a contribution from their own page', async () => {
    auth.groups = ['Employee']
    api.updateStatus.mockResolvedValue({})
    api.logContribution.mockResolvedValue({})
    show('/tasks')
    fireEvent.click(await screen.findByRole('button', { name: 'Mark complete' }))
    const completion = within(screen.getByRole('dialog', { name: 'Complete task' }))
    fireEvent.change(completion.getByLabelText(/Completion note/), { target: { value: 'Review completed.' } })
    fireEvent.click(completion.getByRole('button', { name: 'Complete task' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.updateStatus).toHaveBeenCalledWith({ id: task.id, status: 'completed', note: 'Review completed.' })

    fireEvent.click(screen.getByRole('button', { name: 'Log contribution' }))
    const contribution = within(screen.getByRole('dialog', { name: 'Log contribution' }))
    fireEvent.change(contribution.getByLabelText('Title'), { target: { value: 'Project review' } })
    fireEvent.change(contribution.getByLabelText('Contribution details'), { target: { value: 'Checked the shared materials.' } })
    fireEvent.click(contribution.getByRole('button', { name: 'Log contribution' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.logContribution).toHaveBeenCalledWith(expect.objectContaining({ title: 'Project review', note: 'Checked the shared materials.' }))
  })

  it('redirects an employee away from a direct admin employee URL', async () => {
    auth.groups = ['Employee']
    show('/admin/employees?employee=employee')
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument()
    expect(api.getRecords).not.toHaveBeenCalled()
  })
})
