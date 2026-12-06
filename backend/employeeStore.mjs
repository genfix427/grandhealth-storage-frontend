import { AdminGetUserCommand, AdminListGroupsForUserCommand, ListUsersInGroupCommand } from '@aws-sdk/client-cognito-identity-provider'
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'

export const taskStatuses = ['assigned', 'in_progress', 'completed']
const employeeKey = (sub) => `EMPLOYEE#${sub}`

function profile(user) {
  const attributes = Object.fromEntries((user.UserAttributes || user.Attributes || []).map(({ Name, Value }) => [Name, Value]))
  return {
    sub: attributes.sub,
    username: user.Username,
    name: attributes.name || [attributes.given_name, attributes.family_name].filter(Boolean).join(' ') || attributes.email || user.Username,
    email: attributes.email || '',
    enabled: user.Enabled === true,
  }
}

function publicRecord({ pk: _pk, sk: _sk, ...record }) {
  return record
}

export function createEmployeeStore({ cognito, db, userPoolId, tableName, group = 'Employee' }) {
  const get = async (sub, sk) => {
    const result = await db.send(new GetCommand({
      TableName: tableName, Key: { pk: employeeKey(sub), sk }, ConsistentRead: true,
    }))
    return result.Item ? publicRecord(result.Item) : null
  }
  const put = (sub, sk, record) => ({
    TableName: tableName, Item: { ...record, pk: employeeKey(sub), sk }, ConditionExpression: 'attribute_not_exists(pk)',
  })

  return {
    async listEmployees(cursor) {
      const page = await cognito.send(new ListUsersInGroupCommand({
        UserPoolId: userPoolId, GroupName: group, Limit: 40, NextToken: cursor || undefined,
      }))
      return { items: (page.Users || []).map(profile).map(publicEmployee), nextCursor: page.NextToken || null }
    },
    async findEmployee(username) {
      const input = { UserPoolId: userPoolId, Username: username }
      try {
        const user = await cognito.send(new AdminGetUserCommand(input))
        const employee = profile(user)
        if (!employee.sub || employee.username !== username) return null
        let cursor
        do {
          const page = await cognito.send(new AdminListGroupsForUserCommand({ ...input, Limit: 60, NextToken: cursor }))
          if (page.Groups?.some((entry) => entry.GroupName === group)) return employee
          cursor = page.NextToken
        } while (cursor)
        return null
      } catch (error) {
        if (error.name === 'UserNotFoundException') return null
        throw error
      }
    },
    async readSection(sub, section, cursor) {
      const pk = employeeKey(sub)
      const prefix = section === 'tasks' ? 'TASK#' : 'EVENT#'
      const [page, counts] = await Promise.all([
        db.send(new QueryCommand({
          TableName: tableName, KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': pk, ':prefix': prefix },
          ExclusiveStartKey: cursor ? { pk, sk: `${prefix}${cursor}` } : undefined,
          Limit: 25, ScanIndexForward: false, ConsistentRead: true,
        })),
        get(sub, 'COUNTS'),
      ])
      return {
        items: (page.Items || []).map(publicRecord),
        nextCursor: page.LastEvaluatedKey?.sk.slice(prefix.length) || null,
        counts: Object.fromEntries(taskStatuses.map((status) => [status, counts?.[status] || 0])),
      }
    },
    getTask: (sub, id) => get(sub, `TASK#${id}`),
    getEvent: (sub, id) => get(sub, `EVENT#${id}`),
    async saveTask(sub, task, event, previousStatus) {
      const taskWrite = put(sub, `TASK#${task.id}`, task)
      if (previousStatus) {
        taskWrite.ConditionExpression = '#status = :previous'
        taskWrite.ExpressionAttributeNames = { '#status': 'status' }
        taskWrite.ExpressionAttributeValues = { ':previous': previousStatus }
      }
      const changes = previousStatus ? { [task.status]: 1, [previousStatus]: -1 } : { [task.status]: 1 }
      const increments = Object.entries(changes)
      await db.send(new TransactWriteCommand({
        TransactItems: [
          { Put: taskWrite },
          { Put: put(sub, `EVENT#${event.id}`, event) },
          { Update: {
            TableName: tableName, Key: { pk: employeeKey(sub), sk: 'COUNTS' },
            UpdateExpression: `ADD ${increments.map((_, index) => `#status${index} :delta${index}`).join(', ')}`,
            ExpressionAttributeNames: Object.fromEntries(increments.map(([status], index) => [`#status${index}`, status])),
            ExpressionAttributeValues: Object.fromEntries(increments.map(([, delta], index) => [`:delta${index}`, delta])),
          } },
        ],
      }))
    },
    async saveEvent(sub, event) {
      await db.send(new PutCommand(put(sub, `EVENT#${event.id}`, event)))
    },
  }
}

export function publicEmployee({ username, name, email, enabled }) {
  return { username, name, email, enabled }
}
