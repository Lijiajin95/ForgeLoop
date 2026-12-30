import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sha256OfText } from '../src/domain/delivery.js'
import { blockingOf, reviewFacts, runStatusLabel } from '../src/runtime/review-facts.js'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-review-facts-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function write(name: string, content: string): string {
  const path = join(dir, name)
  writeFileSync(path, content, 'utf8')
  return path
}

describe('review facts', () => {
  it('collects command facts and hashes the log when a digest is present', () => {
    const log = write('smoke.log', 'verified ok\n')
    const report = write(
      'verification.json',
      JSON.stringify({
        commands: [
          {
            label: 'smoke',
            argv: ['node', '--test', 1],
            exitCode: 0,
            logPath: log,
            logSha256: sha256OfText('verified ok\n'),
          },
        ],
      }),
    )
    const outcome = reviewFacts(report)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.facts).toHaveLength(1)
      expect(outcome.facts[0]).toMatchObject({
        label: 'smoke',
        argv: ['node', '--test', '1'],
        exitCode: 0,
      })
      expect(outcome.facts[0]?.logTail).toContain('verified ok')
    }
  })

  it('accepts a command without a digest and with missing optional fields', () => {
    const log = write('smoke.log', 'ok\n')
    const report = write(
      'verification.json',
      JSON.stringify({ commands: [{ label: 'smoke', logPath: log }] }),
    )
    const outcome = reviewFacts(report)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.facts[0]?.argv).toEqual([])
      expect(outcome.facts[0]?.exitCode).toBeNull()
    }
  })

  it('rejects an unparseable report', () => {
    const report = write('verification.json', 'not json')
    expect(reviewFacts(report)).toEqual({
      ok: false,
      detail: '独立测试报告无法解析；不能做业务终审',
    })
    expect(reviewFacts(join(dir, 'missing.json'))).toEqual({
      ok: false,
      detail: '独立测试报告无法解析；不能做业务终审',
    })
  })

  it('skips malformed commands and rejects an empty command set', () => {
    const report = write(
      'verification.json',
      JSON.stringify({
        commands: [null, 'text', {}, { label: 'no-log' }, { logPath: join(dir, 'x.log') }],
      }),
    )
    expect(reviewFacts(report)).toEqual({
      ok: false,
      detail: '独立测试没有可核对的命令输出；不能做业务终审',
    })
    const missingCommands = write('empty.json', JSON.stringify({}))
    expect(reviewFacts(missingCommands)).toEqual({
      ok: false,
      detail: '独立测试没有可核对的命令输出；不能做业务终审',
    })
  })

  it('rejects a missing log file', () => {
    const report = write(
      'verification.json',
      JSON.stringify({
        commands: [{ label: 'smoke', logPath: join(dir, 'missing.log') }],
      }),
    )
    expect(reviewFacts(report)).toEqual({
      ok: false,
      detail: '测试命令 smoke 的日志缺失；不能做业务终审',
    })
  })

  it('rejects a log whose digest no longer matches', () => {
    const log = write('smoke.log', 'changed\n')
    const report = write(
      'verification.json',
      JSON.stringify({
        commands: [{ label: 'smoke', logPath: log, logSha256: sha256OfText('original\n') }],
      }),
    )
    expect(reviewFacts(report)).toEqual({
      ok: false,
      detail: '测试命令 smoke 的日志摘要不一致；不能做业务终审',
    })
  })
})

describe('review labels', () => {
  it('labels every terminal run status', () => {
    expect(runStatusLabel('aborted')).toBe('被停止')
    expect(runStatusLabel('timeout')).toBe('超时')
    expect(runStatusLabel('failed')).toBe('未完成')
  })

  it('returns blocking items only for a block verdict', () => {
    expect(blockingOf('pass', ['issue'], ['blocking'])).toEqual([])
    expect(blockingOf('block', ['issue'], ['blocking'])).toEqual(['issue'])
    expect(blockingOf('block', [], ['blocking'])).toEqual(['blocking'])
  })
})

it('skips nested array fragments and retains the following command evidence', () => {
  const logPath = write('valid.log', 'original evidence')
  const report = write(
    'nested.json',
    JSON.stringify({
      commands: [[{ label: 'spoofed', logPath }], { label: 'valid', logPath, exitCode: 0 }],
    }),
  )
  expect(reviewFacts(report)).toEqual({
    ok: true,
    facts: [{ label: 'valid', argv: [], logTail: 'original evidence', exitCode: 0 }],
  })
})

describe('negative control recovery', () => {
  function saved(
    output: string,
    fields: Record<string, unknown> = {},
    expectedOutput = 'INVALID_ORDER',
  ) {
    const log = 'command: check --expected INVALID_ORDER\n--- output ---\n' + output
    const logPath = write('control.log', log)
    const label = 'reject'
    const argv = ['node', 'verification/check.cjs', 'invalid']
    const check = { label, argv, expectedOutput, expectFailure: true }
    return write(
      'report.json',
      JSON.stringify({
        verificationPlan: {
          scenarios: [
            {
              scenario: 'reject invalid order',
              method: 'run',
              acceptanceCriterion: 'reject',
              required: true,
              checks: [check],
            },
          ],
        },
        commands: [
          {
            label,
            argv,
            exitCode: 1,
            timedOut: false,
            aborted: false,
            logPath,
            logSha256: sha256OfText(log),
            ...fields,
          },
        ],
      }),
    )
  }
  it('restores a failing label from the archived plan and reads only the command output', () => {
    const result = reviewFacts(saved('INVALID_ORDER'))
    expect(result).toMatchObject({
      ok: true,
      facts: [{ label: 'reject', expectFailure: true, logTail: 'INVALID_ORDER' }],
    })
  })
  it.each(['', 'unrelated', 'SyntaxError: INVALID_ORDER'])(
    'rejects control evidence that cannot be verified: %s',
    (output) => {
      expect(reviewFacts(saved(output)).ok).toBe(false)
    },
  )
  it.each([
    { exitCode: 0 },
    { exitCode: null },
    { timedOut: true },
    { aborted: true },
    { argv: ['node', '-e', 'process.exit(1)'] },
    { logSha256: undefined },
    { logPath: undefined },
  ])('rejects incomplete or unsuccessful control %j', (fields) => {
    expect(reviewFacts(saved('INVALID_ORDER', fields)).ok).toBe(false)
  })
  it('blocks a legacy negative lacking a declared error marker', () => {
    expect(reviewFacts(saved('INVALID_ORDER', {}, '')).ok).toBe(false)
  })
})

it('does not trust a negative flag without a plan', () => {
  const logPath = write('negative.log', 'bad input')
  const file = write(
    'orphan.json',
    JSON.stringify({
      commands: [{ label: 'bad', argv: [], expectFailure: true, logPath, exitCode: 1 }],
    }),
  )
  expect(reviewFacts(file)).toMatchObject({ ok: false, detail: '错误对照 bad 缺少验证计划' })
})
