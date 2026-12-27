import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { collectRebuildMaterials } from '../src/runtime/library-extract.js'
import * as workspace from '../src/runtime/workspace.js'

let project: string
beforeEach(() => {
  const root = process.platform !== 'win32' && Buffer.byteLength(tmpdir()) > 75 ? '/tmp' : tmpdir()
  project = mkdtempSync(join(root, 'fl-extract-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(project, { force: true, recursive: true, maxRetries: 5, retryDelay: 25 })
})

it('collects git-only evidence with a full subject and body and no changed path', async () => {
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Library test',
        '-c',
        'user.email=library@example.test',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: project, encoding: 'utf8' },
    ).trim()
  git('init', '-q')
  git(
    'commit',
    '--allow-empty',
    '-m',
    'Document refund policy',
    '-m',
    'The limit is fourteen days.',
  )
  const head = git('rev-parse', 'HEAD')
  const result = await collectRebuildMaterials(project)
  expect(result.materials).toMatchObject([
    {
      kind: 'git',
      ref: head,
      locator: '（无文件变更）',
      text: 'Document refund policy\n\nThe limit is fourteen days.',
    },
  ])
})

it('skips symlinked sources and local sockets even if their names resemble source files', async () => {
  const hidden = join(project, 'build')
  mkdirSync(hidden)
  writeFileSync(join(hidden, 'hidden.ts'), 'hidden source')
  symlinkSync(hidden, join(project, 'links'), process.platform === 'win32' ? 'junction' : 'dir')
  writeFileSync(join(project, 'main.ts'), 'export const count = 1')
  const socket = createServer()
  const address =
    process.platform === 'win32' ? '\\\\.\\pipe\\' + basename(project) : join(project, 'api.ts')
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject)
    socket.listen(address, resolve)
  })
  try {
    const result = await collectRebuildMaterials(project, { source: 'always' })
    expect(result.materials.map((row) => row.ref)).toEqual(['main.ts'])
  } finally {
    await new Promise<void>((resolve, reject) => {
      socket.close((error) => (error ? reject(error) : resolve()))
    })
  }
})

it('drops malformed Git records while keeping independently readable project files and commits', async () => {
  writeFileSync(join(project, 'README.md'), '# Project')
  const fields = ['a'.repeat(40), '2026-12-11', 'Record policy', ''].join('\x02')
  const invalid = ['', '2026-12-11', 'No identity', ''].join('\x02')
  const payload = ['', 'truncated', invalid, fields].join('\x01')
  vi.spyOn(workspace, 'git').mockImplementation((_path, argv) => {
    const stdout =
      argv[0] === 'rev-parse'
        ? 'true'
        : argv.includes('--format=%x01%cs')
          ? '\x01\nREADME.md\n'
          : payload
    return Promise.resolve({ code: 0, stdout, stderr: '' })
  })
  const report = await collectRebuildMaterials(project)
  expect(report.counts).toMatchObject({ doc: 1, git: 1 })
  expect(report.materials).toMatchObject([
    { kind: 'git', ref: 'a'.repeat(40), text: 'Record policy' },
    { kind: 'doc', ref: 'README.md', time: '' },
  ])
})

it('preserves the Git diagnostic when a failed process writes only to stdout', async () => {
  vi.spyOn(workspace, 'git').mockImplementation((_path, argv) =>
    Promise.resolve(
      argv[0] === 'rev-parse'
        ? { code: 0, stdout: 'true', stderr: '' }
        : { code: 128, stdout: 'history unavailable', stderr: '' },
    ),
  )
  const result = await collectRebuildMaterials(project)
  expect(result.skipped).toContain('Git 记录读取失败：history unavailable')
  expect(result.counts.git).toBe(0)
})

it('keeps Git field boundaries and quoted test titles intact when adjacent commits are truncated', async () => {
  const sep = String.fromCharCode(1)
  const field = String.fromCharCode(2)
  const paths = String.fromCharCode(3)
  const payload = [
    ['missing-time'],
    ['missing-subject', 'time'],
    ['missing-body', 'time', 'subject'],
    [' aaaa ', ' 2026-12-01 ', ' shipping ', ' body  ' + paths + 'src/a.ts'],
  ]
    .map((parts) => sep + parts.join(field))
    .join('')
  writeFileSync(
    join(project, 'order.test.ts'),
    [
      "it('  first title  ', () => {})",
      'test.only("second title", () => {})',
      "it('unterminated, () => {})",
    ].join('\n'),
  )
  vi.spyOn(workspace, 'git').mockImplementation((_cwd, args) => {
    const stdout =
      args[0] === 'rev-parse' ? 'true' : args.includes('--format=%x01%cs') ? '' : payload
    return Promise.resolve({ code: 0, stdout, stderr: '' })
  })
  const result = await collectRebuildMaterials(project)
  expect(result.materials.filter((item) => item.kind === 'git')).toMatchObject([
    { ref: 'aaaa', time: '2026-12-01', text: 'shipping\n\nbody' },
  ])
  expect(
    result.materials.filter((item) => item.kind === 'acceptance').map((item) => item.text),
  ).toEqual(['first title', 'second title'])
})
