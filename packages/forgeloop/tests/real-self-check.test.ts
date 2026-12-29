import { describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SELF_CHECK_CONFIG,
  REAL_SELF_CHECK_SCRIPT,
  configureProjectHooks,
} from '../../../scripts/ts/real-self-check.ts'

import { requireSelfCommitHook } from '../../../scripts/ts/real-self-scope.ts'
import { devPlanningPrompt } from '../src/runtime/prompts.js'
import { REQUIREMENT } from '../../../scripts/ts/real-self-evidence.ts'

const ROOT = join(import.meta.dirname, '..', '..', '..')

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

it('plans the specified self check without conflicting npm workspace instructions', () => {
  const createdAt = '2026-12-29T00:00:00Z'
  const prompt = devPlanningPrompt(
    {
      reqId: 'req-planning',
      project: 'm1-self',
      status: 'specified',
      blockedReason: '',
      versions: [
        { version: 1, text: REQUIREMENT, createdAt, revisedBy: 'fixture', source: 'test' },
      ],
      submittedBy: 'fixture',
      source: 'test',
    },
    {
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '核对停滞说明',
      scenarios: ['请求停滞'],
      businessRules: [],
      exceptions: [],
      nonGoals: [],
      acceptanceCriteria: ['显示最后进展'],
      clarifications: [],
      createdAt,
    },
    SELF_CHECK_CONFIG,
  )
  expect(prompt).toContain('["node","scripts/m1-check.mjs"]')
  expect(prompt).not.toContain('--workspace')
  expect(SELF_CHECK_CONFIG.formalTestTimeoutSeconds).toBeGreaterThanOrEqual(900)
})

describe('real-self baseline check script', () => {
  it('builds client.js before candidate-selected tests run in a clean isolated project', () => {
    const project = mkdtempSync(join(tmpdir(), 'forgeloop-m1-check-'))
    try {
      const packageDir = join(project, 'packages', 'forgeloop')
      mkdirSync(join(packageDir, 'scripts'), { recursive: true })
      mkdirSync(join(packageDir, 'tests'), { recursive: true })
      writeFileSync(
        join(packageDir, 'scripts', 'build-client.ts'),
        [
          "import { writeFileSync } from 'node:fs'",
          "import { fileURLToPath } from 'node:url'",
          "writeFileSync(fileURLToPath(new URL('../client.js', import.meta.url)), 'export const clientBuilt = true\\n', 'utf8')",
          '',
        ].join('\n'),
        'utf8',
      )
      writeFileSync(
        join(packageDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            noEmit: true,
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
          },
          include: ['scripts/placeholder.ts'],
        }),
        'utf8',
      )
      writeFileSync(join(packageDir, 'scripts', 'placeholder.ts'), 'export const ok = 1\n', 'utf8')
      writeFileSync(
        join(packageDir, 'package.json'),
        JSON.stringify({ name: 'forgeloop-m1-check-fixture', type: 'module' }),
        'utf8',
      )
      writeFileSync(
        join(packageDir, 'tests', 'coordinator-stall.test.ts'),
        [
          "import { expect, it } from 'vitest'",
          "import { clientBuilt } from '../client.js'",
          "it('loads the client built before tests', () => {",
          '  expect(clientBuilt).toBe(true)',
          '})',
          '',
        ].join('\n'),
        'utf8',
      )
      mkdirSync(join(packageDir, 'tests', 'nested'), { recursive: true })
      writeFileSync(
        join(packageDir, 'tests', 'nested', 'candidate-change.test.ts'),
        [
          "import { expect, it } from 'vitest'",
          "import { clientBuilt } from '../../client.js'",
          "it('runs a changed candidate test after building the client', () => {",
          '  expect(clientBuilt).toBe(true)',
          '})',
          '',
        ].join('\n'),
        'utf8',
      )
      mkdirSync(join(project, 'scripts'), { recursive: true })
      writeFileSync(join(project, 'scripts', 'm1-check.mjs'), REAL_SELF_CHECK_SCRIPT, 'utf8')
      mkdirSync(join(project, 'scripts', 'ts'), { recursive: true })
      writeFileSync(
        join(project, 'scripts', 'ts', 'real-self-scope.ts'),
        readFileSync(join(ROOT, 'scripts', 'ts', 'real-self-scope.ts'), 'utf8'),
        'utf8',
      )
      writeFileSync(join(project, 'package.json'), JSON.stringify({ private: true }), 'utf8')
      expect(existsSync(join(packageDir, 'client.js'))).toBe(false)

      const result = spawnSync(process.execPath, ['scripts/m1-check.mjs'], {
        cwd: project,
        env: { ...process.env, FORGELOOP_SELF_NODE_MODULES: join(ROOT, 'node_modules') },
        encoding: 'utf8',
        timeout: 180_000,
      })
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
      expect(result.stdout).toContain('tests/coordinator-stall.test.ts')
      expect(result.stdout).toContain('tests/nested/candidate-change.test.ts')
      expect(existsSync(join(packageDir, 'client.js'))).toBe(true)
      expect(existsSync(join(project, 'node_modules'))).toBe(false)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  }, 240_000)
})

describe('real-self target project hooks', () => {
  it('configures core.hooksPath so a normal commit runs the project hook', () => {
    const project = mkdtempSync(join(tmpdir(), 'forgeloop-hooks-'))
    try {
      git(project, ['init', '-q'])
      git(project, ['config', 'user.email', 'test@example.com'])
      git(project, ['config', 'user.name', 'Test'])
      mkdirSync(join(project, '.githooks'), { recursive: true })
      writeFileSync(
        join(project, '.githooks', 'pre-commit'),
        '#!/bin/sh\necho hook-ran > hook-ran.txt\nexit 0\n',
        'utf8',
      )
      chmodSync(join(project, '.githooks', 'pre-commit'), 0o755)
      writeFileSync(join(project, 'README.md'), 'fixture\n', 'utf8')
      git(project, ['add', '-A'])
      expect(existsSync(join(project, 'hook-ran.txt'))).toBe(false)

      configureProjectHooks(project)
      expect(git(project, ['config', 'core.hooksPath'])).toBe('.githooks')
      const commit = spawnSync('git', ['commit', '-qm', 'fixture'], {
        cwd: project,
        encoding: 'utf8',
      })
      expect(commit.status, `${commit.stdout}\n${commit.stderr}`).toBe(0)
      expect(existsSync(join(project, 'hook-ran.txt'))).toBe(true)
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('requires the real baseline hook before handing the full suite to git commit', () => {
    const project = mkdtempSync(join(tmpdir(), 'fl-commit-hook-'))
    try {
      git(project, ['init', '-q'])
      mkdirSync(join(project, '.githooks'))
      const hook = join(project, '.githooks', 'pre-commit')
      writeFileSync(hook, readFileSync(join(ROOT, '.githooks', 'pre-commit')))
      chmodSync(hook, 0o755)
      git(project, ['add', '.githooks/pre-commit'])
      git(project, [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'fixture',
      ])
      expect(() => requireSelfCommitHook(project)).toThrow(/hooksPath/)
      configureProjectHooks(project)
      expect(() => requireSelfCommitHook(project)).not.toThrow()
      writeFileSync(hook, '#!/bin/sh\nexit 0\n')
      expect(() => requireSelfCommitHook(project)).toThrow(/基线/)
      rmSync(hook)
      expect(() => requireSelfCommitHook(project)).toThrow()
    } finally {
      rmSync(project, { recursive: true, force: true })
    }
  })

  it('fails when the target is not a usable Git repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-hooks-invalid-'))
    try {
      expect(() => configureProjectHooks(dir)).toThrow(/设置项目 Hook 配置失败/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
