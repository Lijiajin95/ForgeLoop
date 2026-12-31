import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import {
  arrayFieldOf,
  isRecord,
  numberFieldOf,
  parseJsonRecord,
  recordOf,
  stringFieldOf,
} from './support/runtime.ts'

export interface Task {
  readonly repo: string
  readonly branch: string
  readonly sha: string
  readonly workspace: string
  readonly gitDir: string
}

export interface Ticket extends Task {
  readonly id: number
  readonly head: string
  readonly pr: number
  readonly blocked: string
  readonly updating: string
  readonly cleaning: string
  readonly done: boolean
}

function ticket(row: unknown): Ticket {
  const data = parseJsonRecord(stringFieldOf(row, 'body'), '归并记录')
  return {
    id: numberFieldOf(row, 'id'),
    repo: stringFieldOf(data, 'repo'),
    branch: stringFieldOf(data, 'branch'),
    sha: stringFieldOf(data, 'sha'),
    workspace: stringFieldOf(data, 'workspace'),
    gitDir: stringFieldOf(data, 'gitDir'),
    head: stringFieldOf(data, 'head'),
    pr: numberFieldOf(data, 'pr'),
    blocked: stringFieldOf(data, 'blocked'),
    updating: stringFieldOf(data, 'updating'),
    cleaning: stringFieldOf(data, 'cleaning'),
    done: numberFieldOf(row, 'done') === 1,
  }
}

export class Queue {
  private readonly db: DatabaseSync
  constructor(dir: string) {
    this.db = new DatabaseSync(join(dir, 'forgeloop-queue.sqlite'))
    this.db.exec(`PRAGMA busy_timeout=15000;
   CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, branch TEXT NOT NULL,body TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0);
   CREATE UNIQUE INDEX IF NOT EXISTS pending_branch ON tasks(branch) WHERE done=0;`)
  }
  close() {
    this.db.close()
  }
  pending() {
    return this.db.prepare('SELECT * FROM tasks WHERE done=0 ORDER BY id').all().map(ticket)
  }
  first() {
    return this.pending().find((t) => t.blocked === '')
  }
  submit(task: Task): Ticket {
    const body = { ...task, head: task.sha, pr: 0, blocked: '', updating: '', cleaning: '' }
    this.db
      .prepare('INSERT OR IGNORE INTO tasks(branch,body) VALUES(?,?)')
      .run(task.branch, JSON.stringify(body))
    const current = ticket(
      this.db.prepare('SELECT * FROM tasks WHERE done=0 AND branch=?').get(task.branch),
    )
    if (
      current.repo !== task.repo ||
      current.workspace !== task.workspace ||
      current.gitDir !== task.gitDir ||
      current.sha !== task.sha
    )
      throw new Error('登记后任务身份变化，请先核对原任务')
    return this.update({ ...current, blocked: '' })
  }
  withdraw(branch: string, sha: string) {
    const current = this.pending().find((t) => t.branch === branch)
    if (!current || current.sha !== sha || current.cleaning !== '')
      throw new Error('任务身份已变化或已开始清理')
    this.update({ ...current, done: true, blocked: 'withdrawn' })
  }
  update(value: Ticket): Ticket {
    const updated = this.db
      .prepare('UPDATE tasks SET body=?,done=? WHERE id=? AND branch=? AND done=0')
      .run(JSON.stringify(value), Number(value.done), value.id, value.branch)
    if (updated.changes !== 1) throw new Error('归并记录已变化')
    return value
  }
}

export function verifyProtection(value: unknown): void {
  const policy = recordOf(value)
  const status = recordOf(policy['required_status_checks'])
  const required = arrayFieldOf(status, 'checks')
  if (
    recordOf(policy['enforce_admins'])['enabled'] !== true ||
    recordOf(policy['allow_force_pushes'])['enabled'] !== false ||
    recordOf(policy['allow_deletions'])['enabled'] !== false ||
    !isRecord(policy['required_pull_request_reviews']) ||
    status['strict'] !== true ||
    !['quality', 'security'].every((name) =>
      required.some((c) => isRecord(c) && c['context'] === name && c['app_id'] === 15368),
    )
  ) {
    throw new Error('main 保护未生效，拒绝归并')
  }
}

type Gate = 'pending' | 'pass' | 'fail'
export interface Observation {
  readonly base: string
  readonly local: string
  readonly head: string
  readonly expected: string
  readonly contained: boolean
  readonly upToDate: boolean
  readonly busy: boolean
  readonly mainGate: Gate
  readonly prGate: Gate
  readonly pr: number
}

export function nextAction(input: Observation) {
  if (input.head !== input.expected || input.mainGate === 'fail') return 'blocked'
  if (input.mainGate === 'pending') return 'wait'
  if (input.local !== input.base) return 'sync'
  if (input.busy) return 'wait'
  if (input.contained) return 'clean'
  if (input.pr === 0) return 'open'
  if (!input.upToDate) return 'update'
  if (input.prGate === 'fail') return 'blocked'
  return input.prGate === 'pass' ? 'merge' : 'wait'
}
