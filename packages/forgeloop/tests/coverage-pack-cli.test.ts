import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { main } from '../src/cli/pack.js'
import { parseJsonObject } from '../src/domain/json.js'
import { asyncResult } from './support/runtime.js'

interface PackControl {
  packOutput: string | null
  pnpmArgs: string[][]
  beforeGit: (() => void) | null
  packCommand: string
}

const control = vi.hoisted((): PackControl => ({
  packOutput: null,
  pnpmArgs: [],
  beforeGit: null,
  packCommand: '',
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const isPnpm = (file: unknown, argv: unknown): boolean =>
    (file === 'pnpm' || file === 'pnpm.cmd') && Array.isArray(argv) && argv[0] === 'pack'
  return {
    ...actual,
    execFileSync: (...args: Parameters<typeof actual.execFileSync>) => {
      const [file, argv] = args
      if (file === 'git' && control.beforeGit) {
        const move = control.beforeGit
        control.beforeGit = null
        move()
      }
      if (isPnpm(file, argv) && Array.isArray(argv)) {
        control.packCommand = file
        control.pnpmArgs.push(argv.map(String))
        if (control.packOutput !== null) return control.packOutput
      }
      return actual.execFileSync(...args)
    },
  }
})

let root = ''
let logs: string[] = []

function git(cwd: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr}`)
  return result.stdout.trim()
}

function initRepository(packageDir: string): Promise<string> {
  return asyncResult(() => {
    git(packageDir, ['init', '-q'])
    git(packageDir, ['config', 'user.email', 'pack@example.com'])
    git(packageDir, ['config', 'user.name', 'Pack Fixture'])
    writeFileSync(join(packageDir, '.gitignore'), 'dist/\n', 'utf8')
    git(packageDir, ['add', '-A'])
    git(packageDir, ['commit', '-qm', 'fixture'])
    return git(packageDir, ['rev-parse', 'HEAD'])
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-pack-'))
  control.packOutput = null
  control.beforeGit = null
  control.pnpmArgs = []
  logs = []
  vi.spyOn(console, 'log').mockImplementation((message: unknown) => {
    logs.push(String(message))
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function packageFixture(files: Record<string, unknown>): string {
  const packageDir = join(root, 'package')
  mkdirSync(join(packageDir, 'lib/nested'), { recursive: true })
  writeFileSync(
    join(packageDir, 'package.json'),
    JSON.stringify({ name: 'forgeloop-test', version: '1.2.3', ...files }),
    'utf8',
  )
  writeFileSync(join(packageDir, 'lib/index.js'), 'export const ok = 1\n', 'utf8')
  writeFileSync(join(packageDir, 'lib/nested/tool.js'), 'export const tool = 1\n', 'utf8')
  return packageDir
}

describe('candidate package cli', () => {
  it('packs a package and writes an artifact manifest', async () => {
    const packageDir = packageFixture({})
    const head = await initRepository(packageDir)
    writeFileSync(join(packageDir, 'notes.txt'), 'dirty\n', 'utf8')
    control.packOutput = JSON.stringify({ filename: 'forgeloop-test-1.2.3.tgz' })
    mkdirSync(join(packageDir, 'dist'), { recursive: true })
    writeFileSync(join(packageDir, 'dist/forgeloop-test-1.2.3.tgz'), 'tarball', 'utf8')

    expect(main(packageDir)).toBe(0)
    const artifact = parseJsonObject(readFileSync(join(packageDir, 'dist/artifact.json'), 'utf8'))
    expect(artifact).toMatchObject({
      name: 'forgeloop-test',
      version: '1.2.3',
      files: ['lib/index.js', 'lib/nested/tool.js'],
      gitHead: head,
      gitStatus: '?? notes.txt',
    })
    expect(artifact['sha256']).toHaveLength(64)
    expect(artifact['tarball']).toContain('forgeloop-test-1.2.3.tgz')
    const packArgs = control.pnpmArgs.at(-1) ?? []
    expect(packArgs).toContain('--pack-destination')
    expect(packArgs[packArgs.indexOf('--pack-destination') + 1]).toMatch(/[\\/]dist$/)
    expect(logs.join('\n')).toContain('"name": "forgeloop-test"')
  })

  it('accepts the object form printed by pnpm pack', () => {
    const packageDir = packageFixture({})
    control.packOutput = JSON.stringify({ filename: 'forgeloop-test-1.2.3.tgz' })
    mkdirSync(join(packageDir, 'dist'), { recursive: true })
    writeFileSync(join(packageDir, 'dist/forgeloop-test-1.2.3.tgz'), 'tarball', 'utf8')

    expect(main(packageDir)).toBe(0)
    const packArgs = control.pnpmArgs.at(-1) ?? []
    expect(packArgs[0]).toBe('pack')
    expect(packArgs).toContain('--pack-destination')
  })

  it('uses the Windows pnpm command and keeps the absolute filename reported by pack', () => {
    const packageDir = packageFixture({})
    const tarball = join(root, 'absolute.tgz')
    writeFileSync(tarball, 'packed')
    control.packOutput = JSON.stringify([{ filename: tarball }])
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    expect(main(packageDir)).toBe(0)
    expect(control.packCommand).toBe('pnpm.cmd')
    expect(
      parseJsonObject(readFileSync(join(packageDir, 'dist/artifact.json'), 'utf8')),
    ).toMatchObject({
      tarball,
      bytes: 6,
      files: ['lib/index.js', 'lib/nested/tool.js'],
    })
  })

  it('does not announce success if the tarball disappears while collecting Git metadata', () => {
    const packageDir = packageFixture({})
    const tarball = join(root, 'removed.tgz')
    writeFileSync(tarball, 'packed')
    control.packOutput = JSON.stringify({ filename: tarball })
    control.beforeGit = () => rmSync(tarball)
    expect(() => main(packageDir)).toThrow('打包产物不存在：' + tarball)
    expect(logs).toEqual([])
  })

  it('rejects a pack result without a filename', () => {
    const packageDir = packageFixture({})
    control.packOutput = '[]'
    expect(() => main(packageDir)).toThrow('pnpm pack 没有返回产物信息')
  })

  it('rejects a package without a name', () => {
    const packageDir = packageFixture({ name: '' })
    control.packOutput = JSON.stringify({ filename: 'artifact.tgz' })
    mkdirSync(join(packageDir, 'dist'), { recursive: true })
    writeFileSync(join(packageDir, 'dist/artifact.tgz'), 'artifact', 'utf8')
    expect(() => main(packageDir)).toThrow('package.json 缺少 name/version')
  })

  it('rejects a package with a non-string version', () => {
    const packageDir = packageFixture({ version: 123 })
    control.packOutput = JSON.stringify({ filename: 'artifact.tgz' })
    mkdirSync(join(packageDir, 'dist'), { recursive: true })
    writeFileSync(join(packageDir, 'dist/artifact.tgz'), 'artifact', 'utf8')
    expect(() => main(packageDir)).toThrow('package.json 缺少 name/version')
  })

  it('rejects a package with a non-string name', () => {
    const packageDir = packageFixture({ name: 123 })
    control.packOutput = JSON.stringify({ filename: 'artifact.tgz' })
    mkdirSync(join(packageDir, 'dist'), { recursive: true })
    writeFileSync(join(packageDir, 'dist/artifact.tgz'), 'artifact', 'utf8')
    expect(() => main(packageDir)).toThrow('package.json 缺少 name/version')
  })
})
