import { randomUUID } from 'node:crypto'
import type { ForgeLoopConfig } from '../config.js'
import {
  lstatSync,
  renameSync,
  rmSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative as relativePath,
  resolve,
  sep,
} from 'node:path'

export const MAX_DOC_READ_BYTES = 64 * 1024
export const MAX_DOC_WRITE_BYTES = 128 * 1024

export type DocTargetResult =
  | { readonly ok: true; readonly path: string; readonly relative: string }
  | { readonly ok: false; readonly reason: string }

function blockedSegment(relative: string): boolean {
  return relative
    .split(/[\\/]/)
    .some((segment) => segment === '.git' || segment === 'node_modules' || segment === '')
}

function insideRoot(realRoot: string, target: string): boolean {
  const inside = relativePath(realRoot, target)
  return inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))
}

function markdown(path: string): boolean {
  return path.toLowerCase().endsWith('.md')
}

function realTarget(root: string, target: string): DocTargetResult {
  let realRoot: string
  try {
    realRoot = realpathSync(root)
  } catch {
    return { ok: false, reason: '项目目录不存在或不可解析' }
  }
  if (existsSync(target)) {
    let realPath: string
    try {
      realPath = realpathSync(target)
    } catch {
      return { ok: false, reason: '文档路径不可解析' }
    }
    if (!insideRoot(realRoot, realPath)) return { ok: false, reason: '文档路径超出项目目录' }
    if (!markdown(realPath)) return { ok: false, reason: '只允许读写 Markdown 文档（.md）' }
    try {
      if (!statSync(realPath).isFile()) return { ok: false, reason: '只允许读写普通文件' }
    } catch {
      return { ok: false, reason: '文档不存在或不可读' }
    }
    return {
      ok: true,
      path: realPath,
      relative: relativePath(realRoot, realPath).split(sep).join('/'),
    }
  }
  const segments: string[] = []
  let ancestor = target
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor)
    if (parent === ancestor) return { ok: false, reason: '文档路径无法解析' }
    segments.unshift(basename(ancestor))
    ancestor = parent
  }
  let realAncestor: string
  try {
    realAncestor = realpathSync(ancestor)
  } catch {
    return { ok: false, reason: '文档路径不可解析' }
  }
  if (!insideRoot(realRoot, realAncestor)) return { ok: false, reason: '文档路径超出项目目录' }
  const realPath = join(realAncestor, ...segments)
  if (!markdown(realPath)) return { ok: false, reason: '只允许读写 Markdown 文档（.md）' }
  const relative = relativePath(realRoot, realPath).split(sep).join('/')
  if (!relative || relative.startsWith('..')) return { ok: false, reason: '文档路径超出项目目录' }
  return { ok: true, path: realPath, relative }
}

export function resolveProjectDoc(projectPath: string, input: string): DocTargetResult {
  const candidate = input.trim()
  if (!candidate) return { ok: false, reason: '文档路径不能为空' }
  if (isAbsolute(candidate)) return { ok: false, reason: '文档路径必须是项目内相对路径' }
  if (!markdown(candidate)) {
    return { ok: false, reason: '只允许读写 Markdown 文档（.md）' }
  }
  const root = resolve(projectPath)
  const target = resolve(root, candidate)
  const inside = relativePath(root, target)
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) {
    return { ok: false, reason: '文档路径超出项目目录' }
  }
  if (blockedSegment(inside)) {
    return { ok: false, reason: '文档路径不能位于 .git 或 node_modules 下' }
  }
  return realTarget(root, target)
}

type DocumentSource = string | ForgeLoopConfig

export function resolveDocument(
  source: DocumentSource,
  input: string,
  writing = false,
): DocTargetResult {
  if (typeof source === 'string') return resolveProjectDoc(source, input)
  const original = resolveProjectDoc(source.projectPath, input)
  if (!original.ok) return original
  const logical = original.relative
  if (!existsSync(source.recordsRoot)) {
    if (!writing) return original
    try {
      mkdirSync(source.recordsRoot, { recursive: true })
    } catch {
      return { ok: false, reason: '记录目录不可用' }
    }
  }
  const key = `projects/${source.project}/documents/managed/${logical}`
  const target = resolveProjectDoc(source.recordsRoot, key)
  if (
    !target.ok ||
    target.relative !== key ||
    lstatSync(target.path, { throwIfNoEntry: false })?.isSymbolicLink() === true
  ) {
    return { ok: false, reason: '记录目录中的文档路径不可用' }
  }
  if (!writing && !existsSync(target.path)) return original
  return { ...target, relative: logical }
}

export function projectDocExists(projectPath: DocumentSource, input: string): boolean {
  const target = resolveDocument(projectPath, input)
  if (!target.ok) return false
  try {
    return statSync(target.path).isFile()
  } catch {
    return false
  }
}

export type DocReadResult =
  | {
      readonly ok: true
      readonly path: string
      readonly content: string
      readonly truncated: boolean
    }
  | { readonly ok: false; readonly reason: string }

export function readProjectDoc(projectPath: DocumentSource, input: string): DocReadResult {
  const target = resolveDocument(projectPath, input)
  if (!target.ok) return target
  try {
    const size = statSync(target.path).size
    const content = readFileSync(target.path, 'utf8')
    if (size <= MAX_DOC_READ_BYTES)
      return { ok: true, path: target.relative, content, truncated: false }
    const slice = content.slice(0, MAX_DOC_READ_BYTES)
    return {
      ok: true,
      path: target.relative,
      content: slice,
      truncated: true,
    }
  } catch {
    return { ok: false, reason: `文档不存在或不可读：${target.relative}` }
  }
}

export type DocWriteResult =
  | { readonly ok: true; readonly path: string; readonly bytes: number }
  | { readonly ok: false; readonly reason: string }

export function writeProjectDoc(
  projectPath: DocumentSource,
  input: string,
  content: string,
): DocWriteResult {
  const target = resolveDocument(projectPath, input, true)
  if (!target.ok) return target
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_DOC_WRITE_BYTES) {
    return { ok: false, reason: `文档超过 ${MAX_DOC_WRITE_BYTES} 字节上限` }
  }
  try {
    mkdirSync(dirname(target.path), { recursive: true })
    const temp = target.path + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      renameSync(temp, target.path)
    } finally {
      rmSync(temp, { force: true })
    }
    return { ok: true, path: target.relative, bytes }
  } catch {
    return { ok: false, reason: `文档写入失败：${target.relative}` }
  }
}
