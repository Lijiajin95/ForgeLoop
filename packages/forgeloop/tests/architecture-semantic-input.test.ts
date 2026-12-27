import { expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { publishLibraryEntry } from '../src/runtime/library-storage.js'
import { semanticLibraryInput } from '../src/runtime/architecture-semantic-input.js'
import { analyzeSemanticMapping } from '../src/domain/architecture-semantic-mapping.js'

const sha = 'a'.repeat(40)
const at = '2026-12-10T00:00:00.000Z'
const file = 'src/a.ts'
const commits = [{ sha, files: [file, 'src/b.ts', 'tests/c.test.ts'] }]

it('scopes citations to the project, commit, verified body and visible production paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'fl-semantic-'))
  try {
    const publish = (project: string, source: string) => {
      const db = Database.open(join(root, 'projects', project, 'records.sqlite'))
      try {
        const body =
          '<!-- library\n' +
          JSON.stringify({
            id: 'rules.a',
            status: 'draft',
            title: 'Rule',
            source: 'code:test',
            summary: 'test',
            topics: ['rule'],
            updatedAt: '2026-12-10',
          }) +
          '\n-->\n\n[git] ' +
          sha +
          ' · ' +
          source +
          ', tests/c.test.ts · 2026-12-10'
        const result = publishLibraryEntry({
          repo: new Repository(db),
          body,
          recordsRoot: root,
          now: at,
          changeReason: 'test',
          changedBy: 'test',
        })
        if (!result.ok) throw new Error(result.reason)
        return result.path
      } finally {
        db.close()
      }
    }
    const path = publish('p', file)
    publish('forgeloop', 'src/b.ts')
    const load = (project: string, cutoff = at) =>
      semanticLibraryInput({ recordsRoot: root, project, cutoff, commits })
    const input = load('p')
    const observed = analyzeSemanticMapping({
      ...input,
      commits,
      productionFiles: [file, 'src/b.ts'],
    })
    expect(observed.counts.formal).toBe(0)
    expect(observed.mappings.gitHistoryCandidates.map((row) => row.to)).toEqual([
      { kind: 'file', path: file },
    ])
    expect(load('forgeloop').citations.map((row) => row.path)).toEqual(['src/b.ts'])
    expect(load('p', '2026-12-09T00:00:00Z').citations).toHaveLength(0)
    expect(load('missing').citations).toHaveLength(0)
    expect(() => load('../p')).toThrow('项目')
    writeFileSync(path, 'corrupted')
    expect(load('p').citations).toHaveLength(0)
    expect(load('p').diagnostics.length).toBeGreaterThan(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps the confirmed version visible before subsequent edits and respects each confirmation time', () => {
  const root = mkdtempSync(join(tmpdir(), 'fl-semantic-time-'))
  const db = Database.open(join(root, 'projects', 'p', 'records.sqlite'))
  const repo = new Repository(db)
  try {
    const publish = (id: string, day: number, source: string, status: string) => {
      const date = '2026-12-' + day
      const result = publishLibraryEntry({
        repo,
        recordsRoot: root,
        body:
          '<!-- library\n' +
          JSON.stringify({
            id,
            status,
            title: id,
            source,
            topics: ['rule'],
            summary: id,
            updatedAt: date,
          }) +
          '\n-->\n\nrevision ' +
          day,
        changedBy: 'fixture',
        changeReason: 'fixture',
        now: date + 'T00:00:00.000Z',
      })
      if (!result.ok) throw new Error(result.reason)
    }
    publish('rules.history', 10, 'user:initial', 'confirmed')
    publish('rules.history', 11, 'user:next', 'confirmed')
    publish('rules.history', 12, 'code:proposed', 'draft')
    publish('rules.code', 10, 'code:legacy', 'confirmed')
    db.handle
      .prepare(
        "UPDATE library_entries SET confirmed_version=1,confirmed_by='fixture',confirmed_at='2026-12-11T00:00:00Z' WHERE id='rules.code'",
      )
      .run()
    const atDay = (day: number) =>
      semanticLibraryInput({
        recordsRoot: root,
        project: 'p',
        commits,
        cutoff: '2026-12-' + day + 'T12:00:00Z',
      }).library
    expect(atDay(10).find((entry) => entry.id === 'rules.history')).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 1, body: 'revision 10' }],
    })
    expect(atDay(11).find((entry) => entry.id === 'rules.history')).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 2 }],
    })
    expect(atDay(12).find((entry) => entry.id === 'rules.history')).toMatchObject({
      status: 'confirmed',
      versions: [{ version: 2 }],
    })
    expect(atDay(10).find((entry) => entry.id === 'rules.code')?.status).toBe('draft')
    expect(atDay(11).find((entry) => entry.id === 'rules.code')?.status).toBe('confirmed')
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})
