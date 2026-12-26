#!/usr/bin/env node

import { createHash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { asRecord, parseJsonObject } from '../domain/json.js'
import { parseLibraryEntry } from '../domain/library.js'
import { parseTaxonomy, TAXONOMY_PATH } from '../domain/library-taxonomy.js'
import { Database } from '../records/db.js'
import { LibraryStore } from '../records/library-store.js'
import { StateStore } from '../records/state-store.js'
import { text, type Row } from '../records/rows.js'
import { libraryEntryPath } from '../runtime/library-storage.js'
import { resolveLibraryVersion } from '../runtime/library-versions.js'
import { stateBodyPath } from '../runtime/state-storage.js'

const tables = ['library_entries', 'library_entry_versions', 'system_state_snapshots']
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu

interface DocumentFile {
  path: string
  base64: string
  sha256: string
}

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function portable(path: string): string[] {
  const parts = path.split('/')
  for (const name of parts) {
    if (!name || /[\\:*?"<>|\x00-\x1f]|[. ]$/u.test(name) || reserved.test(name))
      throw new Error(`文档路径不可移植：${path}`)
  }
  return parts
}

function checkedPath(root: string, path: string): string {
  let current = root
  for (const name of portable(path)) {
    current = join(current, name)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1)))
      throw new Error(`拒绝文档链接或特殊文件：${path}`)
  }
  return current
}

function captureLibrary(
  root: string,
  db: Database,
  add: (path: string, expected: string) => Buffer,
) {
  const library = new LibraryStore(db)
  let count = 0
  for (const row of library.list()) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(row.id)) throw new Error('条目标识无效')
    const versions = library.versions(row.id)
    for (const [index, v] of versions.entries()) {
      const path = libraryEntryPath('', row.id, v.version, v.bodySha256).replaceAll('\\', '/')
      if (!/^[0-9a-f]{64}$/u.test(v.bodySha256) || v.path !== path || v.version !== index + 1)
        throw new Error(`版本路径或序号异常：${row.id}`)
      const content = add(path, v.bodySha256)
      const entry = parseLibraryEntry(content.toString('utf8'), row.path)
      if (entry.id !== row.id || entry.status !== v.status || content.length !== v.bytes)
        throw new Error(`版本正文与记录不符：${path}`)
      count++
    }
    const current = resolveLibraryVersion({ recordsRoot: root, library, row })
    if (!current.ok) throw new Error(`当前版本不可读：${row.id}`)
  }
  if (db.prepare('SELECT count(*) AS n FROM library_entry_versions').get()?.['n'] !== count)
    throw new Error('存在孤立版本')
}

function captureFiles(root: string, project: string, db: Database): DocumentFile[] {
  const files: DocumentFile[] = []
  const add = (path: string, expected?: string) => {
    const bytes = readFileSync(checkedPath(root, path))
    const sha256 = digest(bytes)
    if (expected !== undefined && sha256 !== expected) throw new Error(`正文摘要不符：${path}`)
    files.push({ path, sha256, base64: bytes.toString('base64') })
    return bytes
  }
  captureLibrary(root, db, add)
  for (const row of new StateStore(db).list(-1)) {
    const path = stateBodyPath('', row.snapshotId).replaceAll('\\', '/')
    if (row.bodyPath !== path || /[\\/]/u.test(row.snapshotId))
      throw new Error(`状态路径异常：${row.snapshotId}`)
    add(path, row.bodySha256)
  }
  const base = `projects/${project}/documents`
  function walk(path: string) {
    for (const entry of readdirSync(checkedPath(root, path), { withFileTypes: true })) {
      const child = `${path}/${entry.name}`
      if (entry.isDirectory()) walk(child)
      else {
        const content = add(child)
        if (child === `${base}/${TAXONOMY_PATH}`) parseTaxonomy(content.toString('utf8'))
      }
    }
  }
  if (lstatSync(join(root, base), { throwIfNoEntry: false })) walk(base)
  return files.sort((a, b) => (a.path < b.path ? -1 : 1))
}

function capture(root: string, project: string) {
  const db = Database.open(checkedPath(root, `projects/${project}/records.sqlite`), {
    readOnly: true,
  })
  try {
    db.handle.exec('BEGIN')
    const files = captureFiles(root, project, db)
    const rows: Record<string, Row[]> = {}
    for (const table of tables) {
      rows[table] = db
        .prepare(`SELECT * FROM ${table} ORDER BY 1, 2`)
        .all()
        .map((row) =>
          Object.fromEntries(
            Object.keys(row)
              .sort()
              .map((key) => [key, row[key]]),
          ),
        )
    }
    const data = { version: 1, project, tables: rows, files }
    const sha256 = digest(JSON.stringify(data))
    const report = {
      project,
      entries: rows['library_entries']?.length,
      versions: rows['library_entry_versions']?.length,
      snapshots: rows['system_state_snapshots']?.length,
      files: files.length,
      sha256,
    }
    return { data, report }
  } finally {
    db.close()
  }
}

function importTables(db: Database, raw: unknown) {
  const entries = asRecord(raw)
  db.transaction(() => {
    for (const table of tables) {
      const rows = entries?.[table]
      if (!Array.isArray(rows)) throw new Error(`备份缺少记录表：${table}`)
      const fields = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((item) => text(item, 'name'))
      const insert = db.prepare(`INSERT INTO ${table} VALUES (${fields.map(() => '?').join(',')})`)
      for (const value of rows) {
        const row = asRecord(value)
        insert.run(
          ...fields.map((name) => {
            const field = row?.[name]
            if (typeof field !== 'string' && typeof field !== 'number')
              throw new Error(`记录字段无效：${table}.${name}`)
            return field
          }),
        )
      }
    }
  })
}

function extractFile(root: string, project: string, value: unknown) {
  const file = asRecord(value)
  const path = file?.['path']
  const encoded = file?.['base64']
  if (typeof path !== 'string' || typeof encoded !== 'string') throw new Error('备份文件格式无效')
  portable(path)
  if (
    !path.startsWith(`projects/${project}/documents/`) &&
    !/^library\/entries\/[a-z0-9._-]+\/v\d+-[a-f0-9]{8}\.md$/u.test(path) &&
    !/^state\/[^/]+\.md$/u.test(path)
  ) {
    throw new Error(`文件不属于项目文档：${path}`)
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.toString('base64') !== encoded || digest(bytes) !== file?.['sha256'])
    throw new Error(`文件摘要不符：${path}`)
  const full = join(root, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, bytes, { flag: 'wx', mode: 0o600 })
}

function restore(archive: string, project: string, target?: string) {
  if (!lstatSync(archive).isFile()) throw new Error('备份必须为普通文件')
  if (target !== undefined && !lstatSync(dirname(target)).isDirectory())
    throw new Error('恢复目标父目录必须是实体目录')
  const wrapper = parseJsonObject(readFileSync(archive, 'utf8'))
  const data = asRecord(wrapper['data'])
  if (
    !data ||
    data['version'] !== 1 ||
    data['project'] !== project ||
    !Array.isArray(data['files'])
  )
    throw new Error('备份版本、项目或内容不符')
  if (digest(JSON.stringify(data)) !== wrapper['sha256']) throw new Error('备份摘要不符')
  const root = target ?? mkdtempSync(join(tmpdir(), 'forgeloop-verify-documents-'))
  if (target !== undefined) mkdirSync(root, { mode: 0o700 })
  let keep = false
  try {
    for (const file of data['files']) extractFile(root, project, file)
    const db = Database.open(join(root, 'projects', project, 'records.sqlite'))
    try {
      importTables(db, data['tables'])
    } finally {
      db.close()
    }
    const { report } = capture(root, project)
    if (report.sha256 !== wrapper['sha256']) throw new Error('恢复记录不完整')
    keep = target !== undefined
    return report
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
}

export function documentBackup(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      archive: { type: 'string' },
      'records-root': { type: 'string' },
    },
  })
  const [action] = positionals
  const { project, archive } = values
  if (
    positionals.length !== 1 ||
    project === undefined ||
    !/^[a-z0-9][a-z0-9._-]*$/iu.test(project) ||
    archive === undefined ||
    archive === ''
  )
    throw new Error('需要操作名、--project 和 --archive')
  portable(project)
  if (action === 'verify') return restore(archive, project)
  const root = values['records-root']
  if (root === undefined || root === '') throw new Error('需要 --records-root')
  if (action === 'restore') return restore(archive, project, resolve(root))
  if (action !== 'backup') throw new Error('操作应为 backup、verify 或 restore')
  if (!lstatSync(root).isDirectory()) throw new Error('记录根必须是实体目录')
  const location = join(realpathSync(dirname(archive)), basename(archive))
  const rel = relative(realpathSync(root), location)
  if (!rel.startsWith('..' + sep) && !isAbsolute(rel)) throw new Error('备份文件必须在记录根以外')
  const { data, report } = capture(root, project)
  writeFileSync(location, JSON.stringify({ data, sha256: report.sha256 }), {
    flag: 'wx',
    mode: 0o600,
  })
  return report
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(documentBackup(process.argv.slice(2))) + '\n')
}
