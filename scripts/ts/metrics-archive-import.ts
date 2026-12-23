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
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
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

function importFile(kind: LedgerKind, from: string, source: string): boolean {
  const text = readFileSync(from, 'utf8')
  if (!validPayload(kind, text)) {
    throw new Error(`台账结构无效（${kind}）：${from}`)
  }
  const target = join(LEDGER_DIR, KINDS[kind])
  const digest = sha256(text)
  let previous = ''
  if (existsSync(target)) {
    previous = readFileSync(target, 'utf8')
  }
  if (previous === text) {
    console.log(`[metrics-import] 未变化：${KINDS[kind]} (${digest.slice(0, 12)})`)
    return false
  }
  writeAtomic(target, text)
  recordImport(KINDS[kind], kind, digest, source)
  console.log(`[metrics-import] 已导入：${KINDS[kind]} <- ${source} (${digest.slice(0, 12)})`)
  return true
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
    console.log('用法：metrics-archive-import [--from <file> --kind delivery|fault]')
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
  main()
} catch (error) {
  console.error(`[metrics-import] 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
