import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronRight, ClipboardCheck, ClipboardList, Clock, ListChecks, Plus, Search, Users } from 'lucide-react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { useEmployeeApi } from '../api/employeeApi.js'
import { PERMISSIONS } from '../auth/permissions.js'
import { useAuth } from '../auth/useAuth.js'
import Button from '../components/ui/Button.jsx'
import EmptyState from '../components/ui/EmptyState.jsx'
import ErrorState from '../components/ui/ErrorState.jsx'
import LoadingSkeleton from '../components/ui/LoadingSkeleton.jsx'
import Modal from '../components/ui/Modal.jsx'
import { formatDate } from '../utils/formatters.js'
import './Employees.css'

const taskLabels = { assigned: 'Assigned', in_progress: 'In progress', completed: 'Completed' }
const eventLabels = { task_assigned: 'Task assigned', task_started: 'Task started', task_completed: 'Task completed', contribution: 'Contribution logged' }

const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
const dateOnly = (value) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })

function MoreResults({ query, label }) {
  return query.hasNextPage && <div className="load-more">
    <Button variant="secondary" loading={query.isFetchingNextPage} disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{label}</Button>
    {query.isFetchNextPageError && <p className="work-form-error" role="alert">{query.error.message}</p>}
  </div>
}

function EmployeeDirectory({ api, viewer }) {
  const [search, setSearch] = useState('')
  const query = useInfiniteQuery({
    queryKey: ['employee-work', viewer, 'directory'],
    queryFn: ({ pageParam, signal }) => api.listEmployees(pageParam, signal),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor || undefined,
  })
  const employees = [...new Map(query.data?.pages.flatMap((page) => page.items).map((employee) => [employee.username, employee])).values()]
  const needle = search.trim().toLowerCase()
  const visible = employees.filter((employee) => [employee.name, employee.email, employee.username].some((value) => value.toLowerCase().includes(needle)))

  return <div className="page employee-page">
    <div className="page-title"><h2>Employee directory</h2><p>Open an employee record to review assignments, completions, and contributions.</p></div>
    {query.isPending ? <LoadingSkeleton cards rows={6} /> : query.isError && !query.data ? <ErrorState message={query.error.message} onRetry={query.refetch} /> : <>
      <section className="panel employee-directory" aria-label="Employee directory">
        <div className="employee-directory-tools">
          <label className="search-input"><Search size={18} /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search loaded employees" aria-label="Search loaded employees" /></label>
          <span>{visible.length} {visible.length === 1 ? 'employee' : 'employees'}{query.hasNextPage ? ' in loaded results' : ''}</span>
        </div>
        {visible.length ? <ul className="employee-list">{visible.map((employee) => <li key={employee.username}>
          <Link to={{ search: new URLSearchParams({ employee: employee.username }).toString() }} className="employee-row">
            <span className="employee-avatar" aria-hidden="true">{initials(employee.name)}</span>
            <span className="employee-name"><strong>{employee.name}</strong><small>{employee.email || employee.username}</small></span>
            <span className={`work-status ${employee.enabled ? 'is-completed' : 'is-assigned'}`}>{employee.enabled ? 'Enabled' : 'Disabled'}</span>
            <ChevronRight className="employee-chevron" size={18} aria-hidden="true" />
          </Link>
        </li>)}</ul> : <EmptyState icon={Users} title={needle ? 'No matching employees' : 'No employees to display'} description={needle ? 'Change your search or load more results if available.' : 'Employees appear when they are members of the Cognito Employee group.'} />}
      </section>
      <MoreResults query={query} label="Load more employees" />
    </>}
  </div>
}

function TaskStats({ counts }) {
  const entries = [
    { label: 'Total tasks', value: counts.assigned + counts.in_progress + counts.completed, icon: ClipboardList },
    { label: 'Assigned', value: counts.assigned, icon: ListChecks },
    { label: 'In progress', value: counts.in_progress, icon: Clock },
    { label: 'Completed', value: counts.completed, icon: ClipboardCheck },
  ]
  return <dl className="employee-stats">{entries.map(({ label, value, icon: Icon }) => <div className="panel" key={label}>
    <Icon size={19} aria-hidden="true" /><dt>{label}</dt><dd>{value}</dd>
  </div>)}</dl>
}

function TasksList({ tasks, canUpdate, pendingTask, onStart, onComplete }) {
  if (!tasks.length) return <EmptyState icon={ClipboardList} title="No assigned tasks yet" description="New assignments will appear here." />
  return <ul className="employee-task-list">{tasks.map((task) => <li key={task.id}>
    <div className="employee-task-heading"><h3>{task.title}</h3><span className={`work-status is-${task.status}`}>{taskLabels[task.status]}</span></div>
    {task.description && <p className="work-note">{task.description}</p>}
    <dl className="employee-task-meta">
      <div><dt>Assigned by</dt><dd>{task.assignedBy}</dd></div>
      <div><dt>Assigned on</dt><dd>{formatDate(task.assignedAt)}</dd></div>
      {task.dueDate && <div><dt>Due</dt><dd>{dateOnly(task.dueDate)}</dd></div>}
      {task.startedAt && <div><dt>Started</dt><dd>{formatDate(task.startedAt)}</dd></div>}
      {task.completedAt && <div><dt>Completed on</dt><dd>{formatDate(task.completedAt)}</dd></div>}
    </dl>
    {task.completionNote && <div className="completion-note"><strong>Completion note</strong><p className="work-note">{task.completionNote}</p></div>}
    {canUpdate && task.status !== 'completed' && <div className="employee-task-actions">
      {task.status === 'assigned' && <Button variant="secondary" disabled={Boolean(pendingTask)} loading={pendingTask === task.id} onClick={() => onStart(task.id)}>Start task</Button>}
      <Button variant="secondary" disabled={Boolean(pendingTask)} onClick={() => onComplete(task)}>Mark complete</Button>
    </div>}
  </li>)}</ul>
}

function ActivityList({ entries, name }) {
  if (!entries.length) return <EmptyState icon={Clock} title="No recorded activity yet" description="Task updates and contributions will appear here." />
  return <ol className="employee-activity-list">{entries.map((entry) => <li key={entry.id}>
    {entry.type === 'contribution' ? <ListChecks size={19} aria-hidden="true" /> : <ClipboardCheck size={19} aria-hidden="true" />}
    <div><span className="employee-event-type">{eventLabels[entry.type]}</span><h3>{entry.title}</h3>
      {entry.note && <p className="work-note">{entry.note}</p>}
      <p className="employee-event-meta"><span>{entry.type === 'task_assigned' ? entry.actor : name || entry.actor}</span><time dateTime={entry.at}>{formatDate(entry.at)}</time></p>
    </div>
  </li>)}</ol>
}

function WorkEntryForm({ mode, api, employee, task, onClose, onSaved }) {
  const isAssignment = mode === 'assign'
  const isCompletion = mode === 'complete'
  const heading = isAssignment ? 'Assign task' : isCompletion ? 'Complete task' : 'Log contribution'
  const [id] = useState(() => `${Date.now()}-${crypto.randomUUID()}`)
  const mutation = useMutation({
    mutationFn: (fields) => isCompletion ? api.updateStatus({ id: task.id, status: 'completed', note: fields.note })
      : isAssignment ? api.assignTask({ id, username: employee.username, title: fields.title, description: fields.note, dueDate: fields.dueDate })
        : api.logContribution({ id, title: fields.title, note: fields.note }),
    onSuccess: () => onSaved(isAssignment ? 'Task assigned.' : isCompletion ? 'Task completed.' : 'Contribution recorded.'),
  })
  const submit = (event) => {
    event.preventDefault()
    if (mutation.isPending) return
    const data = new FormData(event.currentTarget)
    mutation.mutate({ title: data.get('title'), note: data.get('note'), dueDate: data.get('dueDate') })
  }
  return <Modal open title={heading} description={isAssignment ? employee.name : task?.title} onClose={mutation.isPending ? () => {} : onClose}>
    <form onSubmit={submit}>
      <fieldset className="work-form" disabled={mutation.isPending}>
        {!isCompletion && <label>Title<input name="title" required maxLength={140} autoFocus /></label>}
        {isAssignment && <label>Due date <small>(optional)</small><input type="date" name="dueDate" /></label>}
        <label>{isAssignment ? 'Description' : isCompletion ? 'Completion note' : 'Contribution details'}{(isAssignment || isCompletion) && <> <small>(optional)</small></>}
          <textarea name="note" rows={5} required={!isAssignment && !isCompletion} maxLength={isCompletion ? 1000 : 2000} autoFocus={isCompletion} />
        </label>
        {mutation.isError && <p role="alert" className="work-form-error">{mutation.error.message}</p>}
      </fieldset>
      <footer className="modal-footer"><Button variant="ghost" disabled={mutation.isPending} onClick={onClose}>Cancel</Button><Button type="submit" disabled={mutation.isPending} loading={mutation.isPending}>{heading}</Button></footer>
    </form>
  </Modal>
}

function EmployeeRecords({ api, viewer, username, name }) {
  const [section, setSection] = useState('tasks')
  const [form, setForm] = useState(null)
  const client = useQueryClient()
  const recordKey = ['employee-work', viewer, 'records', username || null]
  const query = useInfiniteQuery({
    queryKey: [...recordKey, section],
    queryFn: ({ pageParam, signal }) => api.getRecords({ username, section, cursor: pageParam, signal }),
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor || undefined,
  })
  const firstPage = query.data?.pages[0]
  const summary = firstPage || client.getQueryData([...recordKey, section === 'tasks' ? 'activity' : 'tasks'])?.pages[0]
  const employee = summary?.employee
  const entries = query.data?.pages.flatMap((page) => page.items) || []
  const refresh = (message) => {
    void client.invalidateQueries({ queryKey: recordKey })
    toast.success(message)
  }
  const start = useMutation({
    mutationFn: (id) => api.updateStatus({ id, status: 'in_progress' }),
    onSuccess: () => refresh('Task started.'),
    onError: (error) => { void client.invalidateQueries({ queryKey: recordKey }); toast.error(error.message) },
  })

  return <div className="page employee-page">
    {username && <Link to="/admin/employees" className="employee-back"><ArrowLeft size={17} /> Employee directory</Link>}
    <div className="employee-heading">
      <div className="page-title">
        <h2>{username ? employee?.name || 'Employee record' : 'My tasks'}</h2>
        {employee && <p>{employee.email || employee.username}{!employee.enabled && ' · Disabled'}</p>}
        {!username && <p>Track your assignments and record contributions.</p>}
      </div>
      {username ? employee?.enabled && <Button onClick={() => setForm({ mode: 'assign' })}><Plus size={17} />Assign task</Button>
        : <Button onClick={() => setForm({ mode: 'contribution' })}><Plus size={17} />Log contribution</Button>}
    </div>
    {summary?.counts && <TaskStats counts={summary.counts} />}
    <div className="employee-sections" role="group" aria-label="Employee records">
      <Button variant="ghost" aria-pressed={section === 'tasks'} onClick={() => setSection('tasks')}>Tasks</Button>
      <Button variant="ghost" aria-pressed={section === 'activity'} onClick={() => setSection('activity')}>Activity log</Button>
    </div>
    {query.isPending ? <LoadingSkeleton rows={4} /> : query.isError && !query.data ? <ErrorState message={query.error.message} onRetry={query.refetch} /> : <>
      <section className="panel employee-records" aria-label={section === 'tasks' ? 'Assigned tasks' : 'Activity log'}>
        {section === 'tasks' ? <TasksList tasks={entries} canUpdate={!username} pendingTask={start.isPending ? start.variables : null} onStart={start.mutate} onComplete={(task) => setForm({ mode: 'complete', task })} />
          : <ActivityList entries={entries} name={employee?.name || name} />}
      </section>
      <MoreResults query={query} label={section === 'tasks' ? 'Load more tasks' : 'Load more activity'} />
    </>}
    {form && <WorkEntryForm mode={form.mode} api={api} employee={employee} task={form.task} onClose={() => setForm(null)} onSaved={(message) => {
      refresh(message)
      if (form.mode === 'contribution') setSection('activity')
      if (form.mode === 'assign') setSection('tasks')
      setForm(null)
    }} />}
  </div>
}

export default function Employees() {
  const { can, identity } = useAuth()
  const api = useEmployeeApi()
  const [params] = useSearchParams()
  if (!can(PERMISSIONS.VIEW_ADMIN)) return <Navigate to="/dashboard" replace />
  const username = params.get('employee')
  return username ? <EmployeeRecords key={username} api={api} viewer={identity.username} username={username} /> : <EmployeeDirectory api={api} viewer={identity.username} />
}

export function MyTasks() {
  const { can, identity } = useAuth()
  const api = useEmployeeApi()
  if (!can(PERMISSIONS.MY_TASKS)) return <Navigate to="/dashboard" replace />
  return <EmployeeRecords api={api} viewer={identity.username} name={identity.name} />
}
