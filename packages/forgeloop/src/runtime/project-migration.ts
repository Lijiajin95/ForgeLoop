import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  readFileSync,
  readdirSync,
  lstatSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { errorMessage } from '../domain/errors.js'
import { TAXONOMY_PATH, parseTaxonomy } from '../domain/library-taxonomy.js'
import {
  LIBRARY_MAX_BODY_BYTES,
  LIBRARY_MAX_SUMMARY_CHARS,
  parseLibraryEntry,
} from '../domain/library.js'
import {
  planFor,
  splitByHeadings,
  summarizePlan,
  type MigrationPlanEntry,
} from '../domain/migration-plan.js'
import type { Repository } from '../records/repository.js'
import { publishLibraryEntry, type PublishResult } from './library-storage.js'
import {
  publishStateSnapshot,
  readStateSnapshot,
  type PublishStateResult,
} from './state-storage.js'

/** 从项目根一次遍历，避免对子目录重复扫描。 */
const SCAN_ROOTS: readonly string[] = ['.']
const SKIP_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.cache',
  '.forgeloop',
  'lib',
  'dist',
  'coverage',
  'reports',
  '.stryker-tmp',
  '.nyc_output',
  '.turbo',
  'tmp',
  'temp',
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
  return out.slice(0, SCAN_MAX_FILES)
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
    if (
      SKIP_DIRS.has(entry.name) ||
      entry.isSymbolicLink() ||
      entry.name.startsWith('.') ||
      entry.name.includes('\\')
    )
      continue
    const full = join(absolute, entry.name)
    if (entry.isDirectory()) {
      walk(full, root, out, depth + 1)
      continue
    }
    const path = full.slice(root.length + 1).replaceAll('\\', '/')
    if (!entry.isFile() || (!entry.name.endsWith('.md') && planFor(path).toArchive !== true))
      continue
    const bytes = bytesOf(full)
    if (bytes === null) continue
    out.push({ path, bytes })
  }
}

function bytesOf(path: string): number | null {
  try {
    return readFileSync(path).byteLength
  } catch {
    return null
  }
}

export interface MigrationInput {
  readonly project?: string
  readonly projectPath: string
  readonly recordsRoot: string
  readonly repo: Repository
  readonly now: string
}

export interface MigrationEntryResult {
  readonly path: string
  readonly target: 'library' | 'state' | 'archive'
  readonly id: string
  readonly ok: boolean
  readonly reason: string
}

export interface MigrationOutcome {
  readonly planned: readonly MigrationPlanEntry[]
  readonly counts: ReturnType<typeof summarizePlan>
  readonly results: readonly MigrationEntryResult[]
  readonly libraryWritten: number
  readonly archiveWritten: number
  readonly stateWritten: number
  readonly skippedUnchanged: number
  readonly failed: number
}

interface MigrationRecorder {
  readonly results: MigrationEntryResult[]
  libraryWritten: number
  archiveWritten: number
  stateWritten: number
  skippedUnchanged: number
  failed: number
}

/**
 * 把项目文档保真迁移进系统：
 * 需求库条目复用 publishLibraryEntry 的版本与来源校验，运行事实进状态快照。
 * 同一来源文件内容未变化时不产生新版本（幂等）。
 */
export function runProjectMigration(input: MigrationInput): MigrationOutcome {
  const files = scanMigrationFiles(input.projectPath)
  const planned = files.map((file) => planFor(file.path))
  const recorder: MigrationRecorder = {
    results: [],
    libraryWritten: 0,
    archiveWritten: 0,
    stateWritten: 0,
    skippedUnchanged: 0,
    failed: 0,
  }

  for (const plan of planned) {
    if (plan.toArchive === true) {
      migrateArchive(input, plan.path, recorder)
      continue
    }
    if (!plan.toLibrary && !plan.toState) continue
    migrateDocument(input, plan, recorder)
  }
  return {
    planned,
    counts: summarizePlan(planned),
    results: recorder.results,
    libraryWritten: recorder.libraryWritten,
    archiveWritten: recorder.archiveWritten,
    stateWritten: recorder.stateWritten,
    skippedUnchanged: recorder.skippedUnchanged,
    failed: recorder.failed,
  }
}

function archiveTarget(input: MigrationInput, path: string): string {
  if (input.project === undefined || !/^[a-z0-9][a-z0-9._-]*$/iu.test(input.project))
    throw new Error('项目身份缺失或非法')
  const parts = [
    'projects',
    input.project,
    'documents',
    ...(path === TAXONOMY_PATH ? [] : ['archive']),
    ...path.split('/'),
  ]
  let target = input.recordsRoot
  for (const part of parts) {
    target = join(target, part)
    if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true)
      throw new Error('归档路径不能经过符号链接')
  }
  return target
}

function migrateArchive(input: MigrationInput, path: string, recorder: MigrationRecorder) {
  try {
    const target = archiveTarget(input, path)
    const bytes = readFileSync(join(input.projectPath, path))
    if (path === TAXONOMY_PATH) parseTaxonomy(bytes.toString('utf8'))
    const existed = existsSync(target)
    if (!existed) {
      mkdirSync(dirname(target), { recursive: true })
      writeAtomicArchive(target, bytes)
    }
    if (!readFileSync(target).equals(bytes)) throw new Error('归档与原始文件不符，拒绝覆盖')
    if (existed) recorder.skippedUnchanged++
    else recorder.archiveWritten++
    recorder.results.push({
      path,
      target: 'archive',
      id: createHash('sha256').update(bytes).digest('hex'),
      ok: true,
      reason: existed ? '已归档，跳过' : '已归档',
    })
  } catch (error) {
    recorder.failed++
    recorder.results.push({
      path,
      target: 'archive',
      id: '',
      ok: false,
      reason: errorMessage(error),
    })
  }
}

function writeAtomicArchive(target: string, bytes: Buffer): void {
  const temp = `${target}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
    linkSync(temp, target)
  } finally {
    rmSync(temp, { force: true })
  }
}

type BodyRead = { readonly text: string } | { readonly error: string }

function readBody(path: string): BodyRead {
  try {
    return { text: readFileSync(path, 'utf8').replace(/^\uFEFF/, '') }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

function migrateDocument(
  input: MigrationInput,
  plan: MigrationPlanEntry,
  recorder: MigrationRecorder,
): void {
  const absolute = join(input.projectPath, plan.path)
  if (!existsSync(absolute)) return
  const body = readBody(absolute)
  if ('error' in body) {
    recorder.failed += 1
    recorder.results.push({
      path: plan.path,
      target: plan.toLibrary ? 'library' : 'state',
      id: '',
      ok: false,
      reason: `读取失败：${body.error}`,
    })
    return
  }
  try {
    if (plan.toState) migrateState(input, plan, body.text, recorder)
    else migrateLibrary(input, plan, body.text, recorder)
  } catch (error) {
    recorder.failed++
    recorder.results.push({
      path: plan.path,
      target: plan.toLibrary ? 'library' : 'state',
      id: '',
      ok: false,
      reason: errorMessage(error),
    })
  }
}

function migrateState(
  input: MigrationInput,
  plan: MigrationPlanEntry,
  body: string,
  recorder: MigrationRecorder,
): void {
  const id = snapshotIdOf(input, plan.path, body)
  if (input.repo.stateStore.byId(id) !== null) {
    try {
      if (readStateSnapshot(input.recordsRoot, input.repo, id) !== body)
        throw new Error('迁移状态快照正文不匹配')
    } catch (error) {
      recorder.failed += 1
      recorder.results.push({
        path: plan.path,
        target: 'state',
        id,
        ok: false,
        reason: errorMessage(error),
      })
      return
    }
    recorder.skippedUnchanged += 1
    recorder.results.push({
      path: plan.path,
      target: 'state',
      id,
      ok: true,
      reason: '已迁移，跳过',
    })
    return
  }
  const result = publishStateSafely(input, plan, id, body)
  if (result.ok) {
    recorder.stateWritten += 1
    recorder.results.push({
      path: plan.path,
      target: 'state',
      id,
      ok: true,
      reason: '写入状态快照',
    })
    return
  }
  recorder.failed += 1
  recorder.results.push({ path: plan.path, target: 'state', id, ok: false, reason: result.reason })
}

function publishStateSafely(
  input: MigrationInput,
  plan: MigrationPlanEntry,
  id: string,
  body: string,
): PublishStateResult {
  try {
    return publishStateSnapshot({
      recordsRoot: input.recordsRoot,
      repo: input.repo,
      snapshotId: id,
      at: input.now,
      kind: 'migrated-document',
      summary: `${plan.path}（${plan.reason}）`.slice(0, 200),
      body,
    })
  } catch (error) {
    return { ok: false, reason: errorMessage(error) }
  }
}

function migrateLibrary(
  input: MigrationInput,
  plan: MigrationPlanEntry,
  body: string,
  recorder: MigrationRecorder,
): void {
  const entryId = entryIdOf(plan.path, body)
  const chunks = splitByHeadings(body, LIBRARY_MAX_BODY_BYTES)
  for (const [index, chunk] of chunks.entries()) {
    const id = chunks.length === 1 ? entryId : `${entryId}-${index + 1}`
    const existing = input.repo.libraryStore.byId(id)
    if (existing && existing.path !== plan.path) {
      recorder.failed += 1
      recorder.results.push({
        path: plan.path,
        target: 'library',
        id,
        ok: false,
        reason: '条目已绑定其他来源，保留现有版本',
      })
      continue
    }
    if (alreadyMigrated(input, id, withHeader(id, chunk, plan.path))) {
      recorder.skippedUnchanged += 1
      recorder.results.push({
        path: plan.path,
        target: 'library',
        id,
        ok: true,
        reason: '已迁移，跳过',
      })
      continue
    }
    const result = publishLibrarySafely(input, plan, id, chunk)
    if (result.ok) {
      recorder.libraryWritten += 1
      recorder.results.push({
        path: plan.path,
        target: 'library',
        id,
        ok: true,
        reason: '写入需求库',
      })
      continue
    }
    recorder.failed += 1
    recorder.results.push({
      path: plan.path,
      target: 'library',
      id,
      ok: false,
      reason: result.reason,
    })
  }
}

/**
 * 同内容的条目已是最新版本时跳过：迁移是幂等的，重复执行不产生空版本。
 * 只比对已发布版本的正文摘要，避免同一内容换次执行又写一版。
 */
function alreadyMigrated(input: MigrationInput, id: string, body: string): boolean {
  const latest = input.repo.libraryStore.latestVersion(id)
  if (latest === 0) return false
  const version = input.repo.libraryStore.version(id, latest)
  return version !== null && version.bodySha256 === sha256Of(body)
}

function publishLibrarySafely(
  input: MigrationInput,
  plan: MigrationPlanEntry,
  id: string,
  chunk: string,
): PublishResult {
  try {
    const existing = input.repo.libraryStore.byId(id)
    if (existing && existing.path !== plan.path)
      return { ok: false, reason: '条目 id 已绑定其他文档' }
    return publishLibraryEntry({
      expected: existing ? { version: existing.entryVersion, sha256: existing.sha256 } : null,
      recordsRoot: input.recordsRoot,
      repo: input.repo,
      body: withHeader(id, chunk, plan.path),
      changeReason: '项目迁移：从项目文档迁入系统',
      changedBy: 'migration:project',
      now: input.now,
      sourcePath: plan.path,
    })
  } catch (error) {
    return { ok: false, reason: errorMessage(error) }
  }
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function baseSnapshotIdOf(path: string): string {
  return 'doc-' + path.replaceAll(/[^a-zA-Z0-9._-]/g, '-').slice(0, 80)
}

function snapshotIdOf(input: MigrationInput, path: string, body: string): string {
  const base = baseSnapshotIdOf(path)
  const old = input.repo.stateStore.byId(base)
  if (old?.bodySha256 === sha256Of(body) || (!old && input.project === undefined)) return base
  const prior = base + '-' + sha256Of(path + '\n' + body)
  if (input.repo.stateStore.byId(prior)) return prior
  return base + '-' + sha256Of(JSON.stringify([input.project, path, body])).slice(0, 20)
}

export function migrationIsCurrent(input: MigrationInput, plan: MigrationPlanEntry): boolean {
  const { path } = plan
  try {
    const file = join(input.projectPath, path)
    if (plan.toArchive === true) {
      const dest = archiveTarget(input, path)
      return existsSync(dest) && readFileSync(dest).equals(readFileSync(file))
    }
    if (!plan.toLibrary && !plan.toState) return false
    const body = readBody(file)
    if ('error' in body) return false
    if (plan.toState) {
      const id = snapshotIdOf(input, path, body.text)
      const row = input.repo.stateStore.byId(id)
      return (
        row?.bodySha256 === sha256Of(body.text) &&
        readStateSnapshot(input.recordsRoot, input.repo, id) === body.text
      )
    }
    const entryId = entryIdOf(path, body.text)
    const chunks = splitByHeadings(body.text, LIBRARY_MAX_BODY_BYTES)
    return chunks.every((chunk, index) => {
      const id = chunks.length === 1 ? entryId : entryId + '-' + String(index + 1)
      return alreadyMigrated(input, id, withHeader(id, chunk, path))
    })
  } catch {
    return false
  }
}

/**
 * 计划层用的已迁移判断：只看库里该来源路径是否已登记条目，
 * 与执行层的同内容比对分开——执行层还要比正文摘要，计划层只要说明「要不要搬」。
 */
export function migratedEntryIdOf(repo: Repository, path: string): string | null {
  const normalized = path.replaceAll('\\', '/')
  for (const row of repo.libraryStore.list()) {
    if (row.missing) continue
    if (row.path === normalized) return row.id
  }
  return null
}

/** 状态快照按来源路径派生 id，已登记即视为已迁移。 */
export function stateSnapshotMigrated(repo: Repository, path: string): boolean {
  const id = baseSnapshotIdOf(path)
  if (repo.stateStore.byId(id) !== null) return true
  return repo.stateStore.list(1000).some((row) => row.snapshotId.startsWith(`${id}-`))
}

function entryIdOf(path: string, body: string): string {
  if (path === 'CONTEXT.md') return 'context.glossary'
  const headerId = /^<!--\s*library\s*\r?\n[\s\S]*?"id"\s*:\s*"([^"]+)"/.exec(body.slice(0, 400))
  if (headerId?.[1] !== undefined) return headerId[1]
  const base = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '')
  const prefix = path.startsWith('docs/product/library/') ? base : `doc.${base}`
  return normalizeEntryId(prefix)
}

/**
 * 从文件名派生的 id 必须满足库的 id 约束（小写、字母数字与点、下划线、连字符）。
 * 文件名本身允许大写，所以派生时统一折叠，非法字符换成连字符。
 */
function normalizeEntryId(raw: string): string {
  const folded = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]/g, '-')
    .replaceAll(/-+/g, '-')
    .replaceAll(/^[-.]+|[-.]+$/g, '')
  return folded.slice(0, 64)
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
  const firstLine =
    chunk
      .replace(/^#\s+.+$/m, '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(
        (line) =>
          line !== '' && !line.startsWith('#') && !line.startsWith('|') && !line.startsWith('-'),
      ) ?? title
  const summary = firstLine
    .replace(/[*_`>[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIBRARY_MAX_SUMMARY_CHARS)
  const header = {
    id,
    title,
    status: 'draft',
    domain: id === 'context.glossary' ? 'glossary' : 'reference',
    topics: [id.split('.')[0] ?? id],
    summary: summary === '' ? title : summary,
    source: `code:${sourcePath}`,
    updatedAt: '2026-01-01',
  }
  return `<!-- library\n${JSON.stringify(header, null, 2)}\n-->\n\n${chunk}`
}
