#!/usr/bin/env node
/**
 * 将真实运行审计台账（交付 / 故障注入）导入固定、可追溯的导出目录。
 *
 * 用法：
 *   node scripts/ts/metrics-archive-import.ts                     # 从历史调查目录迁移
 *   node scripts/ts/metrics-archive-import.ts --from <file> --kind delivery|fault
 */
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  lstatSync,
  realpathSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { summarizeDeliveryArchive } from '../../packages/forgeloop/src/domain/delivery-archive.ts'
import { parseFaultInjectionArchive } from '../../packages/forgeloop/src/domain/fault-injection.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const REPORTS = join(ROOT, 'reports')
const LEDGER_DIR = join(REPORTS, 'test-metrics', 'ledger')
const MANIFEST = join(LEDGER_DIR, 'import-manifest.json')

const KINDS = {
  delivery: 'real-delivery-ledger.json',
  fault: 'fault-injection-ledger.json',
} as const

type LedgerKind = keyof typeof KINDS

interface ManifestEntry {
  readonly file: string
  readonly kind: string
  readonly sha256: string
  readonly source: string
  readonly importedAt: string
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validPayload(kind: LedgerKind, text: string): boolean {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return false
  }
  return kind === 'delivery'
    ? summarizeDeliveryArchive(raw) !== null
    : parseFaultInjectionArchive(raw) !== null
}

function readManifest(): ManifestEntry[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(MANIFEST, 'utf8'))
    if (!isRecord(raw) || !Array.isArray(raw['entries'])) return []
    return raw['entries'].flatMap((entry) => {
      if (!isRecord(entry)) return []
      const file = entry['file']
      const kind = entry['kind']
      const digest = entry['sha256']
      const source = entry['source']
      const importedAt = entry['importedAt']
      if (
        typeof file !== 'string' ||
        typeof kind !== 'string' ||
        typeof digest !== 'string' ||
        typeof source !== 'string' ||
        typeof importedAt !== 'string'
      ) {
        return []
      }
      return [{ file, kind, sha256: digest, source, importedAt }]
    })
  } catch {
    return []
  }
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${String(process.pid)}.tmp`
  writeFileSync(temporary, text, 'utf8')
  renameSync(temporary, path)
}

function recordImport(file: string, kind: string, digest: string, source: string): void {
  const entries = readManifest().filter((entry) => entry.file !== file)
  entries.push({ file, kind, sha256: digest, source, importedAt: new Date().toISOString() })
  entries.sort((left, right) => left.file.localeCompare(right.file))
  writeAtomic(MANIFEST, `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`)
}

function serialized<T>(directory: string, action: () => T): T {
  mkdirSync(directory, { recursive: true })
  const lock = new DatabaseSync(join(directory, '.writer.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout=10000')
    lock.exec('BEGIN IMMEDIATE')
    return action()
  } finally {
    lock.close()
  }
}

function ledgerOf(kind: LedgerKind, text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value) || !validPayload(kind, text)) throw new Error('台账结构无效')
  return value
}

function mergeRows(kind: LedgerKind, sources: readonly Record<string, unknown>[]) {
  const merged = new Map<string, Record<string, unknown>>()
  for (const source of sources) {
    const rows = source[kind === 'delivery' ? 'runs' : 'records']
    if (!Array.isArray(rows)) throw new Error('台账缺少记录')
    for (const row of rows) {
      if (!isRecord(row)) throw new Error('记录无效')
      const key =
        kind === 'delivery' ? String(row['run']) : JSON.stringify([row['runId'], row['scenarioId']])
      const existing = merged.get(key)
      if (existing && !isDeepStrictEqual(existing, row)) throw new Error('运行身份冲突：' + key)
      merged.set(key, row)
    }
  }
  return Array.from(merged.values())
}

function importFile(kind: LedgerKind, from: string, source: string): boolean {
  const incoming = ledgerOf(kind, readBounded(from, 8 * 1024 * 1024))
  const file = KINDS[kind]
  const target = join(LEDGER_DIR, file)
  const previous = existsSync(target) ? readBounded(target, 8 * 1024 * 1024) : ''
  const prior = previous ? ledgerOf(kind, previous) : null
  const field = kind === 'delivery' ? 'runs' : 'records'
  const rows = mergeRows(kind, prior ? [prior, incoming] : [incoming])
  const changed = !prior || !isDeepStrictEqual(prior[field], rows)
  const payload = prior
    ? {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        source: 'incremental',
        [field]: rows,
      }
    : { ...incoming, [field]: rows }
  const text = changed ? JSON.stringify(payload, null, 2) + '\n' : previous
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error('合并后台账超出容量')
  const digest = sha256(text)
  if (changed) writeAtomic(target, text)
  if (changed || !readManifest().some((entry) => entry.file === file && entry.sha256 === digest)) {
    recordImport(file, kind, digest, source)
  }
  return changed
}

function readBounded(path: string, limit: number) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > limit) throw new Error('归档文件无效或过大：' + path)
  return readFileSync(path, 'utf8')
}

const RUN_NAME = /^forgeloop-verify-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

function containerRow(directory: string, run: string) {
  if (!RUN_NAME.test(run)) throw new Error('无效运行标识')
  const site = join(directory, run)
  if (!lstatSync(site).isDirectory()) throw new Error('无效运行目录')
  const path = join(site, 'container.json')
  const content = readBounded(path, 65536)
  const data: unknown = JSON.parse(content)
  if (!isRecord(data) || data['run'] !== run) throw new Error('容器身份不一致')
  if (data['target'] !== 'real-self-e2e') return null
  const code = data['exitCode']
  if (typeof code !== 'number' || !Number.isSafeInteger(code)) throw new Error('缺少退出码')
  const identity = data['identity']
  const digest = isRecord(identity) ? identity['sourceSha256'] : null
  const at = data['recordedAt']
  return {
    run,
    exitCode: code,
    sourceSha256: typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest) ? digest : null,
    evidenceSha256: sha256(content),
    recordedAt:
      typeof at === 'string' && Number.isFinite(Date.parse(at))
        ? at
        : lstatSync(path).mtime.toISOString(),
  }
}

export function indexContainerRuns(reports: string, singleRun?: string): void {
  const directory = join(reports, 'docker-verification')
  const ledger = join(reports, 'test-metrics', 'ledger')
  const path = join(ledger, 'container-runs.json')
  serialized(ledger, () => {
    const names =
      singleRun === undefined
        ? readdirSync(directory)
            .filter((name) => RUN_NAME.test(name))
            .sort()
        : [singleRun]
    const rows = new Map<string, unknown>()
    if (existsSync(path)) {
      const old: unknown = JSON.parse(readBounded(path, 8 * 1024 * 1024))
      if (!isRecord(old) || !Array.isArray(old['runs'])) throw new Error('运行索引损坏')
      for (const item of old['runs']) {
        if (!isRecord(item) || typeof item['run'] !== 'string') throw new Error('运行索引记录损坏')
        rows.set(item['run'], item)
      }
    }
    for (const name of names) {
      if (!existsSync(join(directory, name, 'container.json'))) continue
      const row = containerRow(directory, name)
      if (!row) continue
      const previous = rows.get(name)
      if (isRecord(previous) && previous['evidenceSha256'] !== row.evidenceSha256)
        throw new Error('运行证据已变更：' + name)
      if (previous === undefined) rows.set(name, row)
    }
    const text = JSON.stringify({ schemaVersion: 1, runs: Array.from(rows.values()) }) + '\n'
    if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error('运行索引超出容量')
    writeAtomic(path, text)
  })
}

function kindFlag(value: string | undefined): LedgerKind {
  if (value === 'delivery' || value === 'fault') return value
  throw new Error('--kind 只能是 delivery 或 fault')
}

function legacyImports(): number {
  let count = 0
  let found = false
  let names: string[]
  try {
    names = readdirSync(REPORTS)
      .filter((name) => name.startsWith('test-metrics-investigation-'))
      .sort()
  } catch {
    return 0
  }
  for (const name of names) {
    const dir = join(REPORTS, name)
    const candidates: readonly (readonly [LedgerKind, string])[] = [
      ['delivery', 'real-delivery-ledger.json'],
      ['fault', 'fault-injection-ledger.json'],
    ]
    for (const [kind, file] of candidates) {
      const path = join(dir, file)
      if (!existsSync(path)) continue
      found = true
      if (importFile(kind, path, `reports/${name}/${file}`)) count += 1
    }
  }
  if (!found) console.log('[metrics-import] 没有找到历史调查台账目录')
  return count
}

function main(): void {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) {
    console.log('用法：metrics-archive-import [--scan | --from <file> --kind delivery|fault]')
    return
  }
  const fromIndex = args.indexOf('--from')
  if (fromIndex === -1) {
    const changed = legacyImports()
    console.log(`[metrics-import] 完成；变更 ${String(changed)} 个台账 → ${LEDGER_DIR}`)
    return
  }
  const from = args[fromIndex + 1]
  if (from === undefined) throw new Error('--from 需要文件路径')
  const kind = kindFlag(args[args.indexOf('--kind') + 1])
  importFile(kind, resolve(from), from)
}

try {
  if (
    process.argv[1] !== undefined &&
    existsSync(process.argv[1]) &&
    realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  ) {
    if (process.argv.slice(2).includes('--scan')) indexContainerRuns(REPORTS)
    else serialized(LEDGER_DIR, main)
  }
} catch (error) {
  console.error(`[metrics-import] 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
