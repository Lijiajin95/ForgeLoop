#!/usr/bin/env node
/** 从主线提交生成架构度量。用法：node scripts/ts/architecture-commits.ts [--limit 30] [--out <文件>] */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { inspectArchitecture, measureDependencies } from './support/architecture.ts'
import { architectureFitness } from './support/architecture-history.ts'
import {
  compareMeasurements,
  completeGraph,
  graphMeasurements,
} from './support/architecture-measurements.ts'
import { parseJsonRecord, recordFieldOf, requireValue, stringFieldOf } from './support/runtime.ts'

const DEFAULT_LIMIT = 30
const MAX_LIMIT = 90

interface CommitSource {
  readonly root: string
  readonly scratch: string
  readonly policyPath: string
  readonly source: string
}

function git(root: string, args: readonly string[], input?: string): Buffer {
  return execFileSync('git', [...args], {
    cwd: root,
    input,
    timeout: 30_000,
    maxBuffer: 32 * 1024 * 1024,
  })
}

function readTree(root: string, commit: string, source: string) {
  const files = git(root, ['ls-tree', '-rz', commit, '--', source])
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
  return files.map((file) => {
    const tab = file.indexOf('\t')
    const path = file.slice(tab + 1)
    const header = /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})$/.exec(file.slice(0, tab))
    if (
      !header ||
      !path.startsWith(source + '/') ||
      path !== posix.normalize(path) ||
      path.includes('\\')
    ) {
      throw new Error('历史源码包含不支持的路径或文件类型：' + path)
    }
    return { path, oid: requireValue(header[2], 'Git blob') }
  })
}

function materialize(root: string, directory: string, commit: string, source: string): number {
  const files = readTree(root, commit, source)
  if (files.length === 0) return 0
  const blobs = git(root, ['cat-file', '--batch'], files.map(({ oid }) => oid).join('\n') + '\n')
  let offset = 0
  for (const file of files) {
    const newline = blobs.indexOf(10, offset)
    if (newline < 0) throw new Error('Git blob 响应不完整')
    const header = blobs.subarray(offset, newline).toString('ascii')
    const size = Number(header.slice(header.lastIndexOf(' ') + 1))
    const end = newline + 1 + size
    if (
      !header.startsWith(file.oid + ' blob ') ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      blobs[end] !== 10
    ) {
      throw new Error('Git blob 内容身份或长度不符')
    }
    const target = join(directory, file.path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, blobs.subarray(newline + 1, end))
    offset = end + 1
  }
  return files.filter(({ path }) => path.endsWith('.ts')).length
}

function readCommit(input: CommitSource, commit: string) {
  const directory = join(input.scratch, commit)
  mkdirSync(directory)
  try {
    const expectedFiles = materialize(input.root, directory, commit, input.source)
    const report = inspectArchitecture(directory, input.policyPath)
    return { report, expectedFiles }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function measureCommit(report: ReturnType<typeof inspectArchitecture>) {
  const counts = measureDependencies(report.moduleGraph)
  const metrics = !completeGraph(report)
    ? null
    : {
        modules: counts.moduleCount,
        dependencyEdges: counts.dependencyCount,
        crossLayerEdges: counts.crossLayerDependencyCount,
        crossLayerRatio:
          counts.dependencyCount === 0
            ? null
            : counts.crossLayerDependencyCount / counts.dependencyCount,
      }
  return {
    policySha256: report.policySha256,
    checkerSha256: report.checkerSha256,
    metrics,
    fitnessFunctions: architectureFitness(
      report.status === 'unavailable' ? null : report.violations,
    ).map(({ id, threshold, observed, status }) => ({ id, threshold, observed, status })),
  }
}

function measurementDigest(): string {
  return createHash('sha256')
    .update(readFileSync(import.meta.filename))
    .update(readFileSync(new URL('./support/architecture-measurements.ts', import.meta.url)))
    .digest('hex')
}

function writeHistory(outPath: string, content: string): void {
  mkdirSync(dirname(outPath), { recursive: true })
  const temporary = outPath + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, content, { flag: 'wx' })
    renameSync(temporary, outPath)
  } finally {
    rmSync(temporary, { force: true })
  }
}

function measureCommits(input: CommitSource, commits: readonly string[][], includeFirst: boolean) {
  const measurementSha256 = measurementDigest()
  const points = []
  let previous: { commit: string; report: ReturnType<typeof inspectArchitecture> } | undefined
  for (const [object, at] of commits) {
    const commit = requireValue(object)
    const { report, expectedFiles } = readCommit(input, commit)
    if (previous || includeFirst) {
      const changes = previous
        ? compareMeasurements(
            previous.report,
            report,
            git(input.root, [
              'diff',
              '--numstat',
              '-z',
              '--no-ext-diff',
              '--no-textconv',
              '--no-renames',
              '--diff-algorithm=myers',
              previous.commit,
              commit,
              '--',
              input.source,
            ]).toString('utf8'),
          )
        : {}
      points.push({
        commit,
        committedAt: requireValue(at),
        parentCommit: previous?.commit ?? null,
        measurementSha256,
        ...measureCommit(report),
        observations: {
          expectedFiles,
          'scan-coverage':
            report.status === 'unavailable' || expectedFiles === 0
              ? null
              : report.moduleGraph.length / expectedFiles,
          ...graphMeasurements(report),
          ...changes,
        },
      })
    }
    previous = { commit, report }
  }
  return points
}

export function collectArchitectureCommits(
  root: string,
  outPath: string,
  limit = DEFAULT_LIMIT,
): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new Error('历史快照数量必须在 1 到 ' + String(MAX_LIMIT) + ' 之间')
  }
  const base = git(root, ['rev-parse', 'HEAD']).toString('utf8').trim()
  const policy = git(root, ['show', base + ':contracts/architecture.json']).toString('utf8')
  const pkg = stringFieldOf(recordFieldOf(parseJsonRecord(policy), 'runtime'), 'package')
  const source = pkg + '/src'
  if (
    !pkg ||
    pkg === '.' ||
    pkg.startsWith('/') ||
    pkg.startsWith('..') ||
    pkg.includes('\\') ||
    pkg.includes(':') ||
    source !== posix.normalize(source)
  ) {
    throw new Error('架构契约的源码目录不合法')
  }
  const commits = git(root, [
    'log',
    '--first-parent',
    '-n',
    String(limit + 1),
    '--format=%H%x09%cI',
    base,
  ])
    .toString('utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('\t'))
    .reverse()
  const scratch = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-commits-'))
  try {
    const policyPath = join(scratch, 'policy.json')
    writeFileSync(policyPath, policy)
    const points = measureCommits(
      { root, scratch, policyPath, source },
      commits,
      commits.length <= limit,
    )
    if (git(root, ['rev-parse', 'HEAD']).toString('utf8').trim() !== base) {
      throw new Error('采集期间 HEAD 已切换，请重新采集')
    }
    writeHistory(outPath, JSON.stringify({ schemaVersion: 1, points }, null, 2) + '\n')
    return points.length
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  try {
    const root = process.cwd()
    const limitIndex = process.argv.indexOf('--limit')
    const outIndex = process.argv.indexOf('--out')
    const limit = limitIndex < 0 ? DEFAULT_LIMIT : Number(process.argv[limitIndex + 1])
    const path =
      outIndex < 0
        ? join(root, 'reports/reliability/architecture-history.json')
        : resolve(requireValue(process.argv[outIndex + 1], '输出路径'))
    console.log(
      '已采集 ' + String(collectArchitectureCommits(root, path, limit)) + ' 个 commit：' + path,
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
