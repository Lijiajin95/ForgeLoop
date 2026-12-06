import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_SUMMARY_CHARS, parseLibraryEntry } from '../domain/library.js'
import { planFor, splitByHeadings, summarizePlan, type MigrationPlanEntry } from '../domain/migration-plan.js'
import type { Repository } from '../records/repository.js'
import { publishLibraryEntry } from './library-storage.js'
import { publishStateSnapshot } from './state-storage.js'

/** 从项目根一次遍历，避免对子目录重复扫描。 */
const SCAN_ROOTS: readonly string[] = ['.']
const SKIP_DIRS: ReadonlySet<string> = new Set([
  'node_modules', '.git', '.cache', '.forgeloop', 'lib', 'dist', 'coverage', 'reports',
  '.stryker-tmp', '.nyc_output', '.turbo', 'tmp', 'temp',
])
const SCAN_MAX_FILES = 500

export interface MigrationFile {
  readonly path: string
  readonly bytes: number
}

/** 列出项目内可迁移的文档文件；不进入依赖、构建与缓存目录。 */
export function scanMigrationFiles(projectPath: string): MigrationFile[] {
  const out: MigrationFile[] = []
  for (const dir of SCAN_ROOTS) {
    const base = join(projectPath, dir)
    if (!existsSync(base)) continue
    walk(base, projectPath, out, 0)
    if (out.length >= SCAN_MAX_FILES) break
  }
  return out
    .filter((file) => !file.path.startsWith('docs/product/assets/'))
    .slice(0, SCAN_MAX_FILES)
}

function walk(absolute: string, root: string, out: MigrationFile[], depth: number): void {
  if (depth > 4 || out.length >= SCAN_MAX_FILES) return
  let entries
  try {
    entries = readdirSync(absolute, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= SCAN_MAX_FILES) return
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(absolute, entry.name)
    if (entry.isDirectory()) {
      walk(full, root, out, depth + 1)
      continue
    }
    if (!entry.name.endsWith('.md')) continue
    let bytes = 0
    try {
      bytes = readFileSync(full).byteLength
    } catch {
      continue
    }
    out.push({ path: full.slice(root.length + 1).replaceAll('\\', '/'), bytes })
  }
}

export interface MigrationInput {
  readonly projectPath: string
  readonly recordsRoot: string
  readonly repo: Repository
  readonly now: string
}

export interface MigrationEntryResult {
  readonly path: string
  readonly target: 'library' | 'state'
  readonly id: string
  readonly ok: boolean
  readonly reason: string
}

export interface MigrationOutcome {
  readonly planned: readonly MigrationPlanEntry[]
  readonly counts: ReturnType<typeof summarizePlan>
  readonly results: readonly MigrationEntryResult[]
  readonly libraryWritten: number
  readonly stateWritten: number
  readonly skippedUnchanged: number
  readonly failed: number
}

/**
 * 把项目文档保真迁移进系统：
 * 需求库条目复用 publishLibraryEntry 的版本与来源校验，运行事实进状态快照。
 * 同一来源文件内容未变化时不产生新版本（幂等）。
 */
export function runProjectMigration(input: MigrationInput): MigrationOutcome {
  const files = scanMigrationFiles(input.projectPath)
  const planned = files.map((file) => planFor(file.path))
  const results: MigrationEntryResult[] = []
  let libraryWritten = 0
  let stateWritten = 0
  let skippedUnchanged = 0
  let failed = 0

  for (const plan of planned) {
    if (!plan.toLibrary && !plan.toState) continue
    const absolute = join(input.projectPath, plan.path)
    if (!existsSync(absolute)) continue
    let body: string
    try {
      body = readFileSync(absolute, 'utf8').replace(/^\uFEFF/, '')
    } catch (error) {
      failed += 1
      results.push({
        path: plan.path,
        target: plan.toLibrary ? 'library' : 'state',
        id: '',
        ok: false,
        reason: `读取失败：${errorMessage(error)}`,
      })
      continue
    }
    if (plan.toState) {
      const id = snapshotIdOf(plan.path)
      if (input.repo.stateStore.list(1000).some((row) => row.snapshotId === id)) {
        skippedUnchanged += 1
        results.push({ path: plan.path, target: 'state', id, ok: true, reason: '已迁移，跳过' })
        continue
      }
      let result
      try {
        result = publishStateSnapshot({
          recordsRoot: input.recordsRoot,
          repo: input.repo,
          snapshotId: id,
          at: input.now,
          kind: 'migrated-document',
          summary: `${plan.path}（${plan.reason}）`.slice(0, 200),
          body,
        })
      } catch (error) {
        failed += 1
        results.push({
          path: plan.path,
          target: 'state',
          id,
          ok: false,
          reason: errorMessage(error),
        })
        continue
      }
      if (result.ok) {
        stateWritten += 1
        results.push({ path: plan.path, target: 'state', id, ok: true, reason: '写入状态快照' })
      } else {
        failed += 1
        results.push({ path: plan.path, target: 'state', id, ok: false, reason: result.reason })
      }
      continue
    }
    const entryId = entryIdOf(plan.path, body)
    const chunks = splitByHeadings(body, LIBRARY_MAX_BODY_BYTES)
    let chunkIndex = 0
    for (const chunk of chunks) {
      const id = chunks.length === 1 ? entryId : `${entryId}-${chunkIndex + 1}`
      chunkIndex += 1
      const result = publishLibraryEntry({
        recordsRoot: input.recordsRoot,
        repo: input.repo,
        body: withHeader(id, chunk, plan.path),
        changeReason: '项目迁移：从项目文档迁入系统',
        changedBy: 'migration:project',
        now: input.now,
        sourcePath: plan.path,
      })
      if (result.ok) {
        libraryWritten += 1
        results.push({ path: plan.path, target: 'library', id, ok: true, reason: '写入需求库' })
      } else {
        failed += 1
        results.push({ path: plan.path, target: 'library', id, ok: false, reason: result.reason })
      }
    }
  }
  return {
    planned,
    counts: summarizePlan(planned),
    results,
    libraryWritten,
    stateWritten,
    skippedUnchanged,
    failed,
  }
}

function snapshotIdOf(path: string): string {
  return 'doc-' + path.replaceAll(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80)
}

function entryIdOf(path: string, body: string): string {
  const headerId = /"id"\s*:\s*"([^"]+)"/.exec(body.slice(0, 400))
  if (headerId?.[1] !== undefined) return headerId[1]
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
  const prefix = path.startsWith('docs/product/library/') ? base : `doc.${base}`
  return prefix.slice(0, 64)
}

/** 已有条目头时保留原头，否则生成最小头，保证 parseLibraryEntry 通过。 */
function withHeader(id: string, chunk: string, sourcePath: string): string {
  if (chunk.startsWith('<!-- library')) {
    try {
      parseLibraryEntry(chunk, sourcePath)
      return chunk
    } catch {
      // 头部不合法时重建
    }
  }
  const title = (/^#\s+(.+)$/m.exec(chunk)?.[1] ?? id).trim().slice(0, 120)
  const firstLine = chunk
    .replace(/^#\s+.+$/m, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '' && !line.startsWith('#') && !line.startsWith('|') && !line.startsWith('-')) ?? title
  const summary = firstLine.replace(/[*_`>[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, LIBRARY_MAX_SUMMARY_CHARS)
  const header = {
    id,
    title,
    status: 'draft',
    domain: 'reference',
    topics: [id.split('.')[0] ?? id],
    summary: summary === '' ? title : summary,
    source: `code:${sourcePath}`,
    updatedAt: '2026-01-01',
  }
  return `<!-- library\n${JSON.stringify(header, null, 2)}\n-->\n\n${chunk}`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
