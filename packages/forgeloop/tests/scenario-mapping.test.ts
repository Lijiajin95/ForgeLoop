import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { libraryArchitectureEvidence } from '../src/runtime/architecture-library.js'

const sha = '7'.repeat(40)
const at = '2026-12-20T12:00:00.000Z'
const project = 'scenario-map'
const graph = [{ path: 'src/a.ts', layer: 'domain', dependsOn: [] }]

function publishDeclaration(
  repo: Repository,
  root: string,
  id: string,
  block: Record<string, unknown>,
) {
  const header = {
    id,
    status: 'confirmed',
    title: id,
    topics: ['governance'],
    summary: id,
    source: 'owner-confirm:test',
    updatedAt: '2026-12-20',
  }
  const body =
    '<!-- library\n' +
    JSON.stringify(header) +
    '\n-->\n\n```forgeloop-architecture\n' +
    JSON.stringify(block) +
    '\n```'
  const result = publishLibraryEntry({
    repo,
    recordsRoot: root,
    body,
    changeReason: 'declaration',
    changedBy: 'test',
    now: at,
  })
  if (!result.ok) throw new Error(result.reason)
}

it('keeps empty cost and unmatched release declarations with zero matched workflow batches', () => {
  const root = mkdtempSync(join(tmpdir(), 'fl-scenario-mapping-'))
  const db = Database.open(join(root, 'projects', project, 'records.sqlite'))
  const repo = new Repository(db)
  try {
    const release = {
      requirement: 'req-1',
      reason: 'protocol switch',
      requiredTogether: true,
      units: { plugin: 'one', host: 'two' },
    }
    publishDeclaration(repo, root, 'design.empty', {
      commit: sha,
      taskCosts: [],
      releases: [release],
    })
    const result = libraryArchitectureEvidence(
      repo,
      { recordsRoot: root, projectPath: root, project },
      { graph, commit: sha, at, isHead: true },
    )
    expect(result.batches).toEqual([])
    const note = (metric: string) => result.review.values?.find((item) => item.label[1] === metric)
    expect(note('change-burden-debt')?.label).toEqual(['change-burden-debt', 'change-burden-debt'])
    expect(note('change-burden-debt')?.value).toMatch(
      /^design\.empty@1 · SHA256 [0-9a-f]{64} · 0\/0 与业务记录匹配 \/ matched · \[\]$/,
    )
    expect(note('coordinated-release')?.label).toEqual([
      'coordinated-release',
      'coordinated-release',
    ])
    expect(note('coordinated-release')?.value).toMatch(
      /^design\.empty@1 · SHA256 [0-9a-f]{64} · 0\/1 与业务记录匹配 \/ matched · /,
    )
    expect(note('coordinated-release')?.value).toContain(JSON.stringify([release]))
    expect(result.review.summary[0]).toContain('匹配本提交的度量声明 1 份')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
