// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createStorageHandler } from './lambda.mjs'
import { createEmployeeStore } from './employeeStore.mjs'

const assignment = { id: '1783000000000-975bd5f0-b416-42b9-90fa-5525621ca113', username: 'sample-team', title: 'Prepare report', dueDate: '2026-12-15' }
const directoryUser = {
  Username: 'sample-team', Enabled: true,
  Attributes: [{ Name: 'sub', Value: 'team-sub' }, { Name: 'name', Value: 'Sample Team' }, { Name: 'email', Value: 'employee@example.test' }],
}

async function request(handler, routeKey, { group = 'Admin', sub = 'admin-sub', body, query, anonymous } = {}) {
  const result = await handler({
    routeKey, body: JSON.stringify(body), queryStringParameters: query,
    requestContext: anonymous ? {} : { authorizer: { jwt: { claims: { sub, username: sub, 'cognito:groups': [group] } } } },
  })
  return { status: result.statusCode, data: JSON.parse(result.body) }
}

describe('employee and task routes', () => {
  it('allows admins to page a Cognito employee group and denies other accounts', async () => {
    const cognito = { send: vi.fn().mockResolvedValue({ Users: [directoryUser], NextToken: 'next-page' }) }
    const store = createEmployeeStore({ cognito, db: {}, userPoolId: 'us-east-2_pool', tableName: 'test-table' })
    const handler = createStorageHandler({ employeeStore: store })

    expect((await request(handler, 'GET /admin/employees', { anonymous: true })).status).toBe(401)
    expect((await request(handler, 'GET /admin/employees', { group: 'Employee' })).status).toBe(403)
    expect((await request(handler, 'GET /my-tasks', { group: 'ReadOnly' })).status).toBe(403)
    expect(cognito.send).not.toHaveBeenCalled()

    const result = await request(handler, 'GET /admin/employees', { query: { cursor: 'first-page' } })
    expect(result).toEqual({ status: 200, data: { items: [{ username: 'sample-team', name: 'Sample Team', email: 'employee@example.test', enabled: true }], nextCursor: 'next-page' } })
    expect(cognito.send.mock.calls[0][0].input).toMatchObject({ GroupName: 'Employee', NextToken: 'first-page' })
  })

  it('creates assignments with a transactional activity event and only accepts enabled Employee members', async () => {
    const cognito = { send: vi.fn(async (command) => {
      if (command.constructor.name === 'AdminGetUserCommand') return { ...directoryUser, UserAttributes: directoryUser.Attributes }
      return { Groups: [{ GroupName: 'Employee' }] }
    }) }
    const db = { send: vi.fn().mockResolvedValue({}) }
    const employeeStore = createEmployeeStore({ cognito, db, userPoolId: 'us-east-2_pool', tableName: 'test-table' })
    const handler = createStorageHandler({ employeeStore })
    expect((await request(handler, 'POST /admin/employee/tasks', { body: assignment, group: 'Employee' })).status).toBe(403)
    expect((await request(handler, 'POST /admin/employee/tasks', { body: { ...assignment, dueDate: '2026-02-30' } })).status).toBe(400)
    expect(db.send).not.toHaveBeenCalled()

    const result = await request(handler, 'POST /admin/employee/tasks', { body: assignment })
    expect(result).toMatchObject({ status: 201, data: { id: assignment.id, status: 'assigned', assignedBy: 'admin-sub' } })
    const [task, activity, count] = db.send.mock.calls[0][0].input.TransactItems
    expect(task.Put.Item).toMatchObject({ pk: 'EMPLOYEE#team-sub', sk: `TASK#${assignment.id}`, title: assignment.title })
    expect(activity.Put.Item).toMatchObject({ pk: 'EMPLOYEE#team-sub', type: 'task_assigned', taskId: assignment.id })
    expect(count.Update.Key).toEqual({ pk: 'EMPLOYEE#team-sub', sk: 'COUNTS' })

    cognito.send.mockImplementation(async (command) => command.constructor.name === 'AdminGetUserCommand'
      ? { ...directoryUser, Enabled: false } : { Groups: [{ GroupName: 'Employee' }] })
    expect((await request(handler, 'POST /admin/employee/tasks', { body: assignment })).status).toBe(409)
    expect(db.send).toHaveBeenCalledTimes(1)
  })

  it('scopes updates and logs to the signed-in employee and handles a repeated completion safely', async () => {
    const task = { id: assignment.id, title: assignment.title, status: 'assigned' }
    const own = { sub: 'team-sub', group: 'Employee' }
    const completion = { id: assignment.id, status: 'completed', note: 'Report sent for review.', sub: 'spoofed' }
    const db = { send: vi.fn().mockResolvedValueOnce({ Item: task }).mockResolvedValueOnce({}) }
    const employeeStore = createEmployeeStore({ cognito: {}, db, tableName: 'test-table' })
    const handler = createStorageHandler({ employeeStore })

    const response = await request(handler, 'POST /my-tasks/status', { ...own, body: completion })
    expect(response).toMatchObject({ status: 200, data: { status: 'completed', completionNote: completion.note } })
    expect(db.send.mock.calls[0][0].input.Key).toEqual({ pk: 'EMPLOYEE#team-sub', sk: `TASK#${assignment.id}` })
    const [write, log, count] = db.send.mock.calls[1][0].input.TransactItems
    expect(write.Put.ExpressionAttributeValues).toEqual({ ':previous': 'assigned' })
    expect(log.Put.Item).toMatchObject({ type: 'task_completed', note: completion.note, actor: 'team-sub' })
    expect(count.Update.ExpressionAttributeValues).toEqual({ ':delta0': 1, ':delta1': -1 })

    db.send.mockResolvedValueOnce({ Item: response.data })
    expect((await request(handler, 'POST /my-tasks/status', { ...own, body: completion })).status).toBe(200)
    expect(db.send).toHaveBeenCalledTimes(3)
    db.send.mockResolvedValueOnce({})
    expect((await request(handler, 'POST /my-tasks/status', { ...own, sub: 'someone-else', body: completion })).status).toBe(404)
    expect(db.send.mock.calls[3][0].input.Key.pk).toBe('EMPLOYEE#someone-else')

    db.send.mockResolvedValueOnce({})
    const logged = await request(handler, 'POST /my-tasks/contributions', { ...own, body: { id: assignment.id, title: 'Work update', note: 'Reviewed the project notes.' } })
    expect(logged).toMatchObject({ status: 201, data: { type: 'contribution', actor: 'team-sub' } })
    expect(db.send.mock.calls[4][0].input.Item.pk).toBe('EMPLOYEE#team-sub')
  })

  it('returns task totals and searches activity only within the requested employee partition', async () => {
    const db = { send: vi.fn().mockResolvedValueOnce({
      Items: [{ pk: 'EMPLOYEE#team-sub', sk: `EVENT#${assignment.id}`, id: assignment.id, type: 'contribution' }],
      LastEvaluatedKey: { sk: `EVENT#${assignment.id}` },
    }).mockResolvedValueOnce({ Item: { assigned: 2, completed: 3 } }) }
    const employeeStore = createEmployeeStore({ cognito: {}, db, tableName: 'test-table' })
    const result = await request(createStorageHandler({ employeeStore }), 'GET /my-tasks', {
      group: 'Employee', sub: 'team-sub', query: { section: 'activity', cursor: assignment.id, username: 'someone-else' },
    })
    expect(result).toMatchObject({ status: 200, data: { nextCursor: assignment.id, counts: { assigned: 2, in_progress: 0, completed: 3 } } })
    expect(result.data.items).toEqual([{ id: assignment.id, type: 'contribution' }])
    expect(db.send.mock.calls[0][0].input).toMatchObject({
      ExclusiveStartKey: { pk: 'EMPLOYEE#team-sub', sk: `EVENT#${assignment.id}` }, ScanIndexForward: false,
    })
  })
})
