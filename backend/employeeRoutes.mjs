import { randomUUID } from 'node:crypto'
import { publicEmployee } from './employeeStore.mjs'

const routes = new Set([
  'GET /admin/employees', 'GET /admin/employee', 'POST /admin/employee/tasks',
  'GET /my-tasks', 'POST /my-tasks/status', 'POST /my-tasks/contributions',
])

const validId = (value) => typeof value === 'string'
  && /^\d{13}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
const validUsername = (value) => typeof value === 'string' && /^[\p{L}\p{M}\p{S}\p{N}\p{P}]{1,128}$/u.test(value)
const text = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : null

function validDueDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function isEmployeeRoute(routeKey) {
  return routes.has(routeKey)
}

export function createEmployeeRoutes({ store, respond, readBody, now = () => new Date(), uuid = randomUUID }) {
  const failure = (status, error) => respond(status, { error })
  const makeEvent = (type, actor, date, fields) => ({
    id: `${date.getTime()}-${uuid()}`, type, actor, at: date.toISOString(), ...fields,
  })

  const assignTask = async (body, employee, actor) => {
    const title = text(body.title, 140)
    const description = text(body.description ?? '', 2000)
    const dueDate = body.dueDate || null
    if (!validId(body.id) || !title || description === null || (dueDate && !validDueDate(dueDate))) {
      return failure(400, 'Provide a task title, a valid due date if needed, and a description of up to 2,000 characters.')
    }

    const date = now()
    const task = {
      id: body.id, title, description, dueDate, status: 'assigned', assignedAt: date.toISOString(), assignedBy: actor,
    }
    try {
      await store.saveTask(employee.sub, task, makeEvent('task_assigned', actor, date, { title, taskId: task.id }))
    } catch (error) {
      if (error.name !== 'TransactionCanceledException') throw error
      const previous = await store.getTask(employee.sub, body.id)
      if (previous?.assignedBy === actor && previous.title === title && previous.description === description && previous.dueDate === dueDate) {
        return respond(200, previous)
      }
      return failure(409, 'The assignment could not be saved. Refresh and try again.')
    }
    return respond(201, task)
  }

  const changeStatus = async (sub, body, actor) => {
    const { id, status } = body
    const note = text(body.note ?? '', 1000)
    if (!validId(id) || !['in_progress', 'completed'].includes(status) || note === null || (status === 'in_progress' && note)) {
      return failure(400, 'Choose a valid task status and keep completion notes to 1,000 characters.')
    }

    const existing = await store.getTask(sub, id)
    if (!existing) return failure(404, 'Task not found.')
    const matches = (task) => task?.status === status && (status !== 'completed' || task.completionNote === note)
    const conflict = () => failure(409, 'The task changed or was already completed. Refresh to see the latest status.')
    if (matches(existing)) return respond(200, existing)
    if (existing.status === 'completed') return conflict()

    const date = now()
    const task = { ...existing, status }
    const completed = status === 'completed'
    if (completed) {
      task.completedAt = date.toISOString()
      task.completionNote = note
    } else {
      task.startedAt = date.toISOString()
    }
    const kind = completed ? 'task_completed' : 'task_started'
    const event = makeEvent(kind, actor, date, { title: task.title, taskId: id, ...(completed && note ? { note } : {}) })
    try {
      await store.saveTask(sub, task, event, existing.status)
    } catch (error) {
      if (error.name !== 'TransactionCanceledException') throw error
      const current = await store.getTask(sub, id)
      return matches(current) ? respond(200, current) : conflict()
    }
    return respond(200, task)
  }

  const addContribution = async (sub, body, actor) => {
    const title = text(body.title, 140)
    const note = text(body.note, 2000)
    if (!validId(body.id) || !title || !note) return failure(400, 'Enter a title and contribution details of up to 2,000 characters.')
    const event = { id: body.id, type: 'contribution', actor, title, note, at: now().toISOString() }
    try {
      await store.saveEvent(sub, event)
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error
      const previous = await store.getEvent(sub, body.id)
      if (previous?.type === 'contribution' && previous.title === title && previous.note === note) return respond(200, previous)
      return failure(409, 'This contribution has already been recorded. Refresh the activity log.')
    }
    return respond(201, event)
  }

  return async (event, claims, { isAdmin, isEmployee }) => {
    const route = event.routeKey
    const adminRoute = route.includes(' /admin/')
    if (adminRoute ? !isAdmin : !isEmployee) return failure(403, 'You do not have permission to access this employee information.')
    if (!store) return failure(503, 'Employee records are not configured on the server.')

    try {
      const { section = 'tasks', cursor, username } = event.queryStringParameters || {}
      if (route === 'GET /admin/employees') {
        if (cursor !== undefined && (typeof cursor !== 'string' || !/^\S{1,4096}$/.test(cursor))) return failure(400, 'Invalid directory cursor.')
        return respond(200, await store.listEmployees(cursor))
      }

      if (route.startsWith('GET ')) {
        if (!['tasks', 'activity'].includes(section) || (cursor !== undefined && !validId(cursor))) return failure(400, 'Invalid employee records page.')
        if (!adminRoute) return respond(200, await store.readSection(claims.sub, section, cursor))
        if (!validUsername(username)) return failure(400, 'Choose an employee from the directory.')
        const employee = await store.findEmployee(username)
        if (!employee) return failure(404, 'Employee not found.')
        const page = await store.readSection(employee.sub, section, cursor)
        return respond(200, { ...page, employee: publicEmployee(employee) })
      }

      let body
      try { body = readBody(event) } catch { return failure(400, 'Invalid JSON.') }
      const actor = claims.username || claims['cognito:username'] || claims.sub
      if (route === 'POST /admin/employee/tasks') {
        if (!validUsername(body.username)) return failure(400, 'Choose an employee from the directory.')
        const employee = await store.findEmployee(body.username)
        if (!employee) return failure(404, 'Employee not found.')
        if (!employee.enabled) return failure(409, 'Tasks can only be assigned to an enabled employee.')
        return await assignTask(body, employee, actor)
      }
      if (route === 'POST /my-tasks/status') return await changeStatus(claims.sub, body, actor)
      return await addContribution(claims.sub, body, actor)
    } catch (error) {
      if (error.name === 'InvalidParameterException') return failure(400, 'The employee request could not be validated.')
      if (error.name === 'TooManyRequestsException' || error.name === 'ThrottlingException') return failure(429, 'The employee service is busy. Try again shortly.')
      console.error('Employee API error', { requestId: event.requestContext?.requestId, route, errorName: error.name })
      return failure(500, 'The employee service could not complete the request.')
    }
  }
}
