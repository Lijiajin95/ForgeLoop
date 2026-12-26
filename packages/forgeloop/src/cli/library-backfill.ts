#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Database } from '../records/db.js'
import { LibraryStore, type LibraryEntryRow } from '../records/library-store.js'
import { isEntryProvenance, parseLibraryEntry } from '../domain/library.js'
import { loadLibrary, type LoadedLibraryEntry } from '../runtime/library-docs.js'
import { publishLibraryEntry } from '../runtime/library-storage.js'

export interface BackfillOptions {
  readonly projectPath: string
  readonly recordsRoot: string
  readonly project?: string | undefined
  readonly dryRun?: boolean | undefined
  readonly now?: string | undefined
}

export interface BackfillReport {
  readonly project: string
  readonly scanned: number
  readonly written: number
  readonly skipped: number
  readonly failed: ReadonlyArray<{ readonly id: string; readonly reason: string }>
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function backfillIssue(
  body: string,
  item: LoadedLibraryEntry,
  current: LibraryEntryRow | null,
): string {
  const entry = parseLibraryEntry(body, item.entry.path)
  if (entry.id !== item.entry.id || !isEntryProvenance(entry.provenanceKind ?? ''))
    return '条目身份或来源无法核实'
  if (entry.status !== 'draft' || !entry.source.startsWith('library-rebuild:'))
    return '仅回填重建草稿'
  if (
    current &&
    (current.status !== entry.status ||
      current.source !== entry.source ||
      (current.sha256 !== sha256Of(body) && current.sha256 !== item.sha256))
  )
    return '当前索引与待回填条目不一致'
  return ''
}

export function backfillLibraryVersions(options: BackfillOptions): BackfillReport {
  const project = options.project ?? basename(resolve(options.projectPath))
  if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(project)) throw new Error('项目标识不合法')
  const database = join(options.recordsRoot, 'projects', project, 'records.sqlite')
  if (!existsSync(database)) {
    throw new Error(`项目记录库不存在：${database}`)
  }
  const db = Database.open(database, { readOnly: options.dryRun === true })
  const libraryStore = new LibraryStore(db)
  const failed: Array<{ id: string; reason: string }> = []
  let scanned = 0
  let written = 0
  let skipped = 0
  try {
    const loaded = loadLibrary(options.projectPath)
    for (const item of loaded.entries) {
      scanned += 1
      const id = item.entry.id
      const file = join(options.projectPath, item.entry.path)
      if (!existsSync(file)) {
        failed.push({ id, reason: '条目文件不存在' })
        continue
      }
      const body = readFileSync(file, 'utf8')
      const latest = libraryStore.latestVersion(id)
      if (latest > 0) {
        skipped += 1
        continue
      }
      const current = libraryStore.byId(id)
      const invalid = backfillIssue(body, item, current)
      if (invalid) {
        failed.push({ id, reason: invalid })
        continue
      }
      if (options.dryRun === true) {
        written += 1
        continue
      }
      const result = publishLibraryEntry({
        recordsRoot: options.recordsRoot,
        repo: { libraryStore },
        expected: current ? { version: current.entryVersion, sha256: current.sha256 } : null,
        body,
        sourcePath: item.entry.path,
        changeReason: '回填：重建草案版本化',
        changedBy: 'migration:rebuild-backfill',
        now: options.now ?? new Date().toISOString(),
        triggerReq: '',
      })
      if (result.ok) written += 1
      else failed.push({ id, reason: result.reason })
    }
    return { project, scanned, written, skipped, failed }
  } finally {
    db.close()
  }
}

function textArg(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

function main(): void {
  const args = process.argv.slice(2)
  const projectPath = textArg(args, '--project-path') ?? process.cwd()
  const recordsRoot =
    textArg(args, '--records-root') ?? join(process.env['HOME'] ?? '.', '.forgeloop', 'records')
  const project = textArg(args, '--project')
  const report = backfillLibraryVersions({
    projectPath,
    recordsRoot,
    ...(project === undefined ? {} : { project }),
    dryRun: args.includes('--dry-run'),
  })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  const hash = sha256Of(JSON.stringify(report))
  if (report.failed.length > 0) process.exitCode = 1
  else process.stdout.write(`sha256:${hash}\n`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
