import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveConfig } from '../src/config.js'
import { sha256OfText } from '../src/domain/delivery.js'
import type { VerificationCheckPlan } from '../src/domain/verification.js'
import { runFormalTest } from '../src/runtime/formal-test.js'
import { VerificationCheckRegistry } from '../src/runtime/verification-checks.js'
import { requireValue } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function command(label: string, script: string, expectFailure = false): VerificationCheckPlan {
  return { label, argv: [process.execPath, '-e', script], expectedOutput: '', expectFailure }
}

function setup(checks: VerificationCheckPlan[], formalTest = runFormalTest) {
  const root = mkdtempSync(join(tmpdir(), 'fl-plan-'))
  roots.push(root)
  const workspace = join(root, 'project')
  execFileSync('git', ['init', '-q', workspace])
  writeFileSync(join(workspace, 'answer.txt'), '42')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' })
  git('add', 'answer.txt')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base')
  const config = resolveConfig({
    project: 'fixture',
    projectPath: workspace,
    recordsRoot: join(root, 'records'),
    autonomy: { commitCheckCommand: ['just', 'commit-check-light'] },
  })
  const registry = new VerificationCheckRegistry({
    config,
    ctx: {},
    formalTest,
    now: () => new Date().toISOString(),
  })
  const controller = new AbortController()
  const reqId = 'req-1'
  const handle = registry.activate({
    reqId,
    execution: 'runtime',
    workspace,
    dir: join(root, 'evidence'),
    head: git('rev-parse', 'HEAD').trim(),
    candidateSha256: 'c'.repeat(64),
    sessionId: 'session-1',
    attemptId: 'attempt-1',
    timeoutMs: 5000,
    signal: controller.signal,
    plan: {
      scenarios: [
        {
          scenario: '读取固定候选',
          acceptanceCriterion: '值为 42',
          method: '读取文件',
          required: true,
          checks,
        },
      ],
    },
  })
  return {
    registry,
    workspace,
    controller,
    handle,
    reqId,
    execute: () => registry.executePlan(reqId, handle.token),
    snapshot: () => requireValue(registry.snapshot(reqId, handle.token)),
  }
}

it('executes all 20 registered checks in order without a model and preserves positive and negative evidence', async () => {
  const checks = Array.from({ length: 20 }, (_, i) =>
    command(
      'check-' + i,
      "console.log(require('node:fs').readFileSync('answer.txt','utf8')," +
        i +
        ');process.exit(' +
        (i % 2) +
        ')',
      i % 2 === 1,
    ),
  )
  const { registry, reqId, execute, snapshot } = setup(checks)
  expect((await registry.run(reqId, 'not-registered')).ok).toBe(false)
  expect((await registry.run(reqId, 'check-0', { sessionId: 'session-1' })).ok).toBe(false)
  expect(snapshot().runs).toHaveLength(0)
  await execute()
  const records = snapshot().runs
  expect(records).toHaveLength(20)
  for (const [index, record] of records.entries()) {
    expect(record.label).toBe('check-' + index)
    expect(record.exitCode).toBe(index % 2)
    expect(record.output).toContain('42 ' + index)
    expect(record.logSha256).toBe(sha256OfText(readFileSync(record.logPath, 'utf8')))
  }
})

it('refuses a stale attempt token, duplicate dispatch and material changes after dispatch', async () => {
  const { registry, reqId, execute, snapshot } = setup([command('one', 'console.log(1)')])
  await expect(registry.executePlan(reqId, 'wrong')).rejects.toThrow()
  expect(snapshot().runs).toHaveLength(0)
  const pending = execute()
  await expect(execute()).rejects.toThrow()
  await pending
  expect(
    registry.writeMaterial(reqId, { path: 'verification/input.txt', content: 'other' }).ok,
  ).toBe(false)
  expect(snapshot().runs).toHaveLength(1)
})

it('stops dispatch when the running command changes frozen material', async () => {
  const { registry, reqId, execute, snapshot } = setup([
    command('tamper', "require('node:fs').writeFileSync('verification/input.txt','changed')"),
    command('next', 'console.log(2)'),
  ])
  expect(
    registry.writeMaterial(reqId, { path: 'verification/input.txt', content: 'original' }).ok,
  ).toBe(true)
  await expect(execute()).rejects.toThrow(/材料/)
  expect(snapshot().runs.map((run) => run.label)).toEqual(['tamper'])
})

it('refuses the commit gate before launching any planned process', async () => {
  const { execute, snapshot } = setup([
    command('first', 'console.log(1)'),
    {
      ...command('gate', ''),
      argv: ['just', 'commit-check-light'],
    },
  ])
  await expect(execute()).rejects.toThrow(/提交门/)
  expect(snapshot().runs).toHaveLength(0)
})

it('preserves a stopped check and does not launch its successor', async () => {
  const { controller, execute, snapshot, registry, reqId } = setup([
    command('first', 'console.log(1)'),
    command('next', 'console.log(2)'),
  ])
  controller.abort()
  expect(
    registry.writeMaterial(reqId, { path: 'verification/input.txt', content: 'late' }).ok,
  ).toBe(false)
  expect(
    (await registry.writeControl(reqId, { label: 'first', patch: '', expectedFailureOutput: '' }))
      .ok,
  ).toBe(false)
  await execute()
  expect(snapshot().runs).toMatchObject([{ label: 'first', aborted: true, exitCode: null }])
})

it('keeps the candidate integrity failure and stops before the next process', async () => {
  const { execute, snapshot } = setup([
    command('change', "require('node:fs').writeFileSync('answer.txt','wrong')"),
    command('next', 'console.log(2)'),
  ])
  await execute()
  expect(snapshot().runs.map((r) => r.label)).toEqual(['change'])
  expect(snapshot().integrityIssues.join(' ')).toContain('answer.txt')
})

it('preflights required material before any command runs', async () => {
  const { execute, snapshot } = setup([
    command('first', 'console.log(1)'),
    { ...command('missing', ''), argv: [process.execPath, 'verification/missing.js'] },
  ])
  await expect(execute()).rejects.toThrow(/missing.js/)
  expect(snapshot().runs).toHaveLength(0)
})

it('cannot dispatch a released plan', async () => {
  const { execute, handle } = setup([command('one', 'console.log(1)')])
  const pending = execute()
  handle.release()
  await expect(pending).rejects.toThrow(/失效/)
  await expect(execute()).rejects.toThrow(/不匹配/)
})

it('never starts a sensitivity control for an aborted dispatch', async () => {
  const { registry, reqId, handle, execute, controller } = setup([command('one', 'console.log(1)')])
  controller.abort()
  await execute()
  const result = await registry.executeControls(reqId, handle.token, { commands: [], controls: [] })
  expect(result?.issues).toContain('独立测试命令被停止')
})

it('does not execute a script replaced between dispatch and the first process', async () => {
  const { registry, reqId, execute, workspace, snapshot } = setup([
    { ...command('script', ''), argv: [process.execPath, 'verification/input.cjs'] },
  ])
  expect(
    registry.writeMaterial(reqId, { path: 'verification/input.cjs', content: 'console.log(1)' }).ok,
  ).toBe(true)
  const pending = execute()
  writeFileSync(join(workspace, 'verification/input.cjs'), 'console.log(2)')
  await expect(pending).rejects.toThrow(/材料/)
  expect(snapshot().runs).toHaveLength(0)
})

it('records no result when a prepared script is removed before process launch', async () => {
  const { registry, reqId, execute, workspace, snapshot } = setup([
    { ...command('script', ''), argv: [process.execPath, 'verification/input.cjs'] },
  ])
  expect(
    registry.writeMaterial(reqId, { path: 'verification/input.cjs', content: 'console.log(1)' }).ok,
  ).toBe(true)
  const pending = execute()
  rmSync(join(workspace, 'verification/input.cjs'))
  await expect(pending).rejects.toThrow(/验证脚本未创建/)
  expect(snapshot().runs).toHaveLength(0)
})

it('honors cancellation reported by the process host without a caller signal', async () => {
  const { registry, reqId, handle, execute, snapshot } = setup(
    [command('first', 'console.log(1)'), command('next', 'console.log(2)')],
    (request) =>
      Promise.resolve({
        exitCode: null,
        timedOut: false,
        aborted: true,
        logPath: request.logPath,
        logSha256: '',
        output: '',
        durationMs: 0,
      }),
  )
  await execute()
  expect(snapshot().runs).toMatchObject([{ label: 'first', aborted: true }])
  const controls = await registry.executeControls(reqId, handle.token, {
    commands: [],
    controls: [],
  })
  expect(controls?.issues).toContain('独立测试命令被停止')
})

it.each([
  'pnpm --filter forgeloop-dsh run test',
  'vitest run --testTimeout 5000',
  'vitest run --bail 1',
])('blocks a stored broad plan before any subprocess starts: %s', async (line) => {
  const launched: string[] = []
  const { execute, snapshot } = setup(
    [command('first', 'console.log(1)'), { ...command('run89', ''), argv: line.split(' ') }],
    (request) => {
      launched.push(request.logPath)
      return Promise.reject(new Error('unexpected launch'))
    },
  )
  await expect(execute()).rejects.toThrow(/run89.*全量/)
  expect(launched).toEqual([])
  expect(snapshot().runs).toEqual([])
})

it.each([
  { exitCode: 1, timedOut: false },
  { exitCode: null, timedOut: true },
])(
  'keeps a failed positive result for duplicate labels without rerunning it ($exitCode, $timedOut)',
  async ({ exitCode, timedOut }) => {
    const launches: string[] = []
    const { execute, snapshot } = setup(
      [
        { ...command('accept', 'same'), category: 'acceptance' },
        { ...command('regress', 'same'), category: 'regression' },
        command('negative', 'same', true),
        command('other', 'different'),
      ],
      (request) => {
        launches.push(request.argv.join(' '))
        return Promise.resolve({
          exitCode,
          timedOut,
          aborted: false,
          logPath: request.logPath,
          logSha256: 'sha',
          output: 'original failure',
          durationMs: 300137,
        })
      },
    )
    await execute()
    expect(launches).toHaveLength(3)
    const records = snapshot().runs
    expect(records).toHaveLength(4)
    expect(records[1]).toMatchObject({
      label: 'regress',
      category: 'regression',
      exitCode,
      timedOut,
      reusedFrom: 'accept',
      durationMs: 0,
      originalDurationMs: 300137,
      output: 'original failure',
      logPath: records[0]?.logPath,
    })
    expect(records[2]?.reusedFrom).toBeUndefined()
    expect(records[3]?.reusedFrom).toBeUndefined()
  },
)
