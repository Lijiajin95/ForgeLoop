import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { collectArchitectureP1 } from '../../../scripts/ts/architecture-p1.ts'
import { ArchitectureP1Store } from '../src/records/architecture-p1.js'
import { asRecord } from '../src/domain/json.js'

const SOURCE = 'packages/forgeloop/src'
const AT = '2026-12-28T09:39:23+08:00'

const parentSource = `export interface RouteInput {
  readonly state: string
  readonly command: string
}

export function route(input: RouteInput): string {
  if (input.state === 'idle') return 'idle'
  if (input.state === 'queued') return 'queued'
  if (input.state === 'running') return 'running'
  if (input.state === 'done') return 'done'
  if (input.command === 'start') return 'start'
  if (input.command === 'stop') return 'stop'
  if (input.command === 'retry') return 'retry'
  return 'other'
}
`

const childSource = `export interface RouteInput {
  readonly state: string
  readonly command: string
}

export function route(input: RouteInput): string {
  if (input.state === 'idle') return 'idle'
  if (input.state === 'queued') return 'queued'
  if (input.state === 'running') return 'running'
  if (input.state === 'done') return 'done'
  if (input.state === 'failed') return 'failed'
  if (input.state === 'cancelled') return 'cancelled'
  if (input.command === 'start') return 'start'
  if (input.command === 'stop') return 'stop'
  if (input.command === 'retry') return 'retry'
  if (input.command === 'pause') return 'pause'
  if (input.command === 'resume') return 'resume'
  return 'other'
}
`

function gitAt(root: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT },
  }).trim()
}

it('keeps state machine and coordinator risk kinds evaluable for a same-second first-parent commit', () => {
  const root = mkdtempSync(join(tmpdir(), 'mbb-same-second-'))
  try {
    gitAt(root, 'init', '-q')
    gitAt(root, 'config', 'user.name', 'fixture')
    gitAt(root, 'config', 'user.email', 'fixture@example.test')
    mkdirSync(join(root, SOURCE), { recursive: true })
    mkdirSync(join(root, 'contracts'), { recursive: true })
    writeFileSync(
      join(root, 'contracts/architecture.json'),
      JSON.stringify({
        schema_version: 3,
        runtime: { package: 'packages/forgeloop' },
        layers: [{ name: 'entry', path: SOURCE, may_import: [] }],
      }),
    )
    writeFileSync(join(root, 'packages/forgeloop/package.json'), '{}')
    writeFileSync(join(root, SOURCE, 'coordinator.ts'), parentSource)
    gitAt(root, 'add', '.')
    gitAt(root, 'commit', '-qm', 'parent')
    const first = gitAt(root, 'rev-parse', 'HEAD')
    writeFileSync(join(root, SOURCE, 'coordinator.ts'), childSource)
    gitAt(root, 'add', '.')
    gitAt(root, 'commit', '-qm', 'same-second child')
    const child = gitAt(root, 'rev-parse', 'HEAD')
    expect(gitAt(root, 'show', '-s', '--format=%cI', child)).toBe('2026-12-28T09:39:23+08:00')
    expect(gitAt(root, 'show', '-s', '--format=%cI', first)).toBe('2026-12-28T09:39:23+08:00')
    expect(gitAt(root, 'show', '-s', '--format=%P', child).split(' ')[0]).toBe(first)

    const databasePath = join(root, 'test.sqlite')
    collectArchitectureP1({ root, databasePath, project: 'same', ref: child, limit: 90 })

    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      const store = new ArchitectureP1Store(db)
      const snapshot = store.snapshots('same').find((row) => row.commitSha === child)
      const payload = asRecord(snapshot?.payload) ?? {}
      const summary = asRecord(payload['riskSummary']) ?? {}
      const assessments = Array.isArray(summary['assessments']) ? summary['assessments'] : []
      const evaluated = assessments
        .map((item) => asRecord(item))
        .filter((item) => item?.['evaluated'] === true)
        .map((item) => String(item?.['kind']))
      expect(evaluated).toContain('growing-state-machine')
      expect(evaluated).toContain('coordinator-absorbing-responsibilities')
      const findings = store.risks('same', child).map((item) => asRecord(item) ?? {})
      expect(findings.map((item) => item['kind'])).toEqual(
        expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
      )
      const machine = findings.find((item) => item['kind'] === 'growing-state-machine')
      expect(asRecord(machine?.['evidence'])?.['firstBranchCount']).toBe(4)
      expect(asRecord(machine?.['evidence'])?.['lastBranchCount']).toBe(6)
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
