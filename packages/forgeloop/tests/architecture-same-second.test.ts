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
      expect(summary['semanticScope']).toMatchObject({
        rules: [],
        capabilities: [],
        duplicateMatches: null,
        spreadMatches: null,
        componentThreshold: 3,
      })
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

const EARLIER = '2026-12-28T08:39:23+08:00'

function gitAtTime(root: string, at: string, ...args: string[]) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
  }).trim()
}

function initMergeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'mbb-parent-evidence-'))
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
  return root
}

function commitCoordinator(root: string, at: string, source: string, message: string) {
  writeFileSync(join(root, SOURCE, 'coordinator.ts'), source)
  gitAt(root, 'add', '.')
  gitAtTime(root, at, 'commit', '-qm', message)
  return gitAt(root, 'rev-parse', 'HEAD')
}

function snapshotOf(db: DatabaseSync, project: string, commit: string) {
  const store = new ArchitectureP1Store(db)
  const snapshot = store.snapshots(project).find((row) => row.commitSha === commit)
  const payload = asRecord(snapshot?.payload) ?? {}
  const summary = asRecord(payload['riskSummary']) ?? {}
  const assessments = (Array.isArray(summary['assessments']) ? summary['assessments'] : []).map(
    (item) => asRecord(item) ?? {},
  )
  const findings = store.risks(project, commit).map((item) => asRecord(item) ?? {})
  return { payload, summary, assessments, findings }
}

function snapshotShas(db: DatabaseSync, project: string) {
  return new ArchitectureP1Store(db)
    .snapshots(project)
    .map((row) => row.commitSha)
    .sort()
}

it('uses the first parent of a real same-second merge commit even when the older second parent is the larger side', () => {
  const root = initMergeRepo()
  try {
    const first = commitCoordinator(root, AT, parentSource, 'first parent')
    gitAt(root, 'checkout', '-q', '-b', 'feature')
    const second = commitCoordinator(root, EARLIER, childSource, 'older second parent')
    gitAt(root, 'checkout', '-q', '-')
    gitAtTime(root, AT, 'merge', '--no-ff', '-m', 'same-second merge', 'feature')
    const merge = gitAt(root, 'rev-parse', 'HEAD')
    expect(gitAt(root, 'show', '-s', '--format=%P', merge)).toBe(`${first} ${second}`)
    expect(gitAt(root, 'show', '-s', '--format=%cI', merge)).toBe(AT)
    expect(gitAt(root, 'show', '-s', '--format=%cI', first)).toBe(AT)
    expect(gitAt(root, 'show', '-s', '--format=%cI', second)).toBe(EARLIER)

    const databasePath = join(root, 'merge.sqlite')
    collectArchitectureP1({ root, databasePath, project: 'merge', ref: merge, limit: 90 })
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      expect(snapshotShas(db, 'merge')).toEqual([first, merge].sort())
      const { payload, assessments, findings } = snapshotOf(db, 'merge', merge)
      expect(payload['parent']).toBe(first)
      expect(
        assessments.filter((item) => item['evaluated'] === true).map((item) => item['kind']),
      ).toEqual(
        expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
      )
      expect(findings.map((item) => item['kind'])).toEqual(
        expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
      )
      const machine = findings.find((item) => item['kind'] === 'growing-state-machine')
      expect(machine?.['commits']).toEqual([first, merge])
      expect(asRecord(machine?.['evidence'])?.['firstBranchCount']).toBe(4)
      expect(asRecord(machine?.['evidence'])?.['lastBranchCount']).toBe(6)
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('does not use an older second parent as growth evidence when the first parent already has the larger surface', () => {
  const root = initMergeRepo()
  try {
    const rootCommit = commitCoordinator(root, EARLIER, parentSource, 'root')
    gitAt(root, 'checkout', '-q', '-b', 'feature')
    writeFileSync(join(root, 'feature.txt'), 'side branch\n')
    gitAt(root, 'add', '.')
    gitAtTime(root, EARLIER, 'commit', '-qm', 'side branch with older small surface')
    const second = gitAt(root, 'rev-parse', 'HEAD')
    gitAt(root, 'checkout', '-q', '-')
    const first = commitCoordinator(root, AT, childSource, 'main grows before merge')
    gitAtTime(root, AT, 'merge', '--no-ff', '-m', 'same-second merge', 'feature')
    const merge = gitAt(root, 'rev-parse', 'HEAD')
    expect(gitAt(root, 'show', '-s', '--format=%P', merge)).toBe(`${first} ${second}`)
    expect(gitAt(root, 'show', '-s', '--format=%cI', merge)).toBe(AT)
    expect(gitAt(root, 'show', '-s', '--format=%cI', first)).toBe(AT)
    expect(gitAt(root, 'show', '-s', '--format=%cI', second)).toBe(EARLIER)
    expect(gitAt(root, 'show', '-s', '--format=%cI', rootCommit)).toBe(EARLIER)

    const databasePath = join(root, 'merge.sqlite')
    collectArchitectureP1({ root, databasePath, project: 'merge', ref: merge, limit: 90 })
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      expect(snapshotShas(db, 'merge')).toEqual([rootCommit, first, merge].sort())
      const { payload, assessments, findings } = snapshotOf(db, 'merge', merge)
      expect(payload['parent']).toBe(first)
      expect(
        assessments.filter((item) => item['evaluated'] === true).map((item) => item['kind']),
      ).toEqual(
        expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
      )
      const active = findings.filter(
        (item) =>
          ['growing-state-machine', 'coordinator-absorbing-responsibilities'].includes(
            String(item['kind']),
          ) && item['status'] !== 'resolved',
      )
      expect(active).toEqual([])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('ignores an unrelated older branch when collecting first-parent growth evidence', () => {
  const root = initMergeRepo()
  try {
    const rootCommit = commitCoordinator(root, EARLIER, childSource, 'root')
    gitAt(root, 'checkout', '-q', '-b', 'side')
    commitCoordinator(root, EARLIER, parentSource, 'unrelated older branch with small surface')
    gitAt(root, 'checkout', '-q', '-')
    writeFileSync(join(root, 'main.txt'), 'main line\n')
    gitAt(root, 'add', '.')
    gitAtTime(root, AT, 'commit', '-qm', 'main keeps larger surface')
    const main = gitAt(root, 'rev-parse', 'HEAD')
    expect(gitAt(root, 'show', '-s', '--format=%cI', rootCommit)).toBe(EARLIER)

    const databasePath = join(root, 'branch.sqlite')
    collectArchitectureP1({ root, databasePath, project: 'branch', ref: main, limit: 90 })
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      expect(snapshotShas(db, 'branch')).toEqual([rootCommit, main].sort())
      const { payload, assessments, findings } = snapshotOf(db, 'branch', main)
      expect(payload['parent']).toBe(rootCommit)
      expect(
        assessments.filter((item) => item['evaluated'] === true).map((item) => item['kind']),
      ).toEqual(
        expect.arrayContaining(['growing-state-machine', 'coordinator-absorbing-responsibilities']),
      )
      const active = findings.filter(
        (item) =>
          ['growing-state-machine', 'coordinator-absorbing-responsibilities'].includes(
            String(item['kind']),
          ) && item['status'] !== 'resolved',
      )
      expect(active).toEqual([])
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})

it('keeps a root commit without a parent as missing evidence instead of a measured zero', () => {
  const root = initMergeRepo()
  try {
    const only = commitCoordinator(root, AT, childSource, 'root only')
    const databasePath = join(root, 'root.sqlite')
    collectArchitectureP1({ root, databasePath, project: 'root', ref: only, limit: 90 })
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try {
      expect(snapshotShas(db, 'root')).toEqual([only])
      const { payload, assessments, findings } = snapshotOf(db, 'root', only)
      expect(payload['parent']).toBeNull()
      expect(findings).toEqual([])
      expect(assessments.find((item) => item['kind'] === 'growing-state-machine')).toMatchObject({
        evaluated: false,
        reason: '没有状态机具备足够的观测点',
      })
      expect(
        assessments.find((item) => item['kind'] === 'coordinator-absorbing-responsibilities'),
      ).toMatchObject({
        evaluated: false,
        reason: '没有协调器具备足够的观测点',
      })
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
})
