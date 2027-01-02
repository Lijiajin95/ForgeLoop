import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dispatchOnce, dispatchTarget, permitRetry } from '../../../scripts/ts/ci-dispatch.ts'
import { ghApi, parseWorkflowRun } from '../../../scripts/ts/ci-gate.ts'

const target = { repo: 'owner/repo', branch: 'fix/a', sha: 'a'.repeat(40), workflow: 'quality.yml' }
const run = parseWorkflowRun({
  id: 123,
  name: 'Engineering quality',
  head_branch: target.branch,
  head_sha: target.sha,
  event: 'workflow_dispatch',
  path: '.github/workflows/quality.yml',
  status: 'in_progress',
})
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ci-dispatch-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

it('does not dispatch twice when concurrent clients race before a run is visible', () => {
  let calls = 0
  const submit = () => {
    calls++
    return '123'
  }
  expect(dispatchOnce(dir, target, [], submit)).toContain('123')
  expect(dispatchOnce(dir, target, [], submit)).toContain('123')
  expect(calls).toBe(1)
  expect(dispatchOnce(dir, { ...target, sha: 'b'.repeat(40) }, [], submit)).toContain('123')
  expect(calls).toBe(2)
})

it('never guesses after an interrupted dispatch and reconciles a matching run', () => {
  let calls = 0
  const submit = () => {
    calls++
    throw new Error('connection lost')
  }
  expect(() => dispatchOnce(dir, target, [], submit)).toThrow('connection lost')
  expect(() => dispatchOnce(dir, target, [], submit)).toThrow('待核对')
  expect(dispatchOnce(dir, target, [run], submit)).toContain('123')
  expect(calls).toBe(1)
})

it('binds workflow, ref, event and SHA, including failed and cancelled runs', () => {
  const other = [
    { ...run, headSha: 'b'.repeat(40) },
    { ...run, event: 'push' },
    { ...run, headBranch: 'other' },
    { ...run, path: '.github/workflows/release.yml' },
  ]
  expect(dispatchOnce(dir, target, other, () => '345')).toContain('345')
  for (const conclusion of ['success', 'failure', 'cancelled']) {
    const result = dispatchOnce(dir, target, [{ ...run, status: 'completed', conclusion }], () => {
      throw new Error('duplicate')
    })
    expect(result).toContain('123')
    expect(result).toContain(conclusion)
  }
})

it('cannot turn a main push, release input or tag into a second default check', () => {
  expect(dispatchTarget('quality.yml', ['--ref', 'main'])).toEqual({
    branch: 'main',
    event: 'push',
  })
  expect(dispatchTarget('quality.yml', ['--ref=feat/a'])).toEqual({
    branch: 'feat/a',
    event: 'workflow_dispatch',
  })
  for (const args of [
    [],
    ['--ref', 'refs/tags/v1'],
    ['--ref', '-x'],
    ['--ref', 'main', '-f', 'real_self=true'],
  ]) {
    expect(() => dispatchTarget('release.yml', args)).toThrow()
  }
})

it('only retries a failed latest attempt with the same head, bounded and without paid jobs', () => {
  const failure = { ...run, status: 'completed', conclusion: 'failure' }
  expect(
    permitRetry(failure, target.sha, [
      { name: 'native / Native tests (macos-15)', conclusion: 'cancelled' },
      { name: 'quality', conclusion: 'failure' },
    ]),
  ).toBe(true)
  for (const bad of [
    run,
    { ...failure, runAttempt: 4 },
    { ...failure, headSha: 'b'.repeat(40) },
    { ...failure, path: '.github/workflows/release.yml' },
    { ...failure, conclusion: 'success' },
  ]) {
    expect(
      permitRetry(bad, target.sha, [
        { name: 'native / Native tests (macos-15)', conclusion: 'cancelled' },
      ]),
    ).toBe(false)
  }
  expect(permitRetry(failure, target.sha, [{ name: 'full', conclusion: 'failure' }])).toBe(false)
  expect(permitRetry(failure, target.sha, [])).toBe(false)
})

it('serializes runs without cancelling them and gives controlled mutation time to finish', () => {
  const root = join(import.meta.dirname, '../../..')
  for (const name of ['quality', 'heavy-daily']) {
    const source = readFileSync(join(root, '.github/workflows', name + '.yml'), 'utf8')
    expect(source).toContain('cancel-in-progress: false')
    expect(source).toContain('queue: max')
    const minutes = Number(source.match(/FORGELOOP_MUTATION_TIMEOUT_MINUTES: '(\d+)'/)?.[1])
    expect(minutes).toBeGreaterThanOrEqual(200)
    const job = source.split(name === 'quality' ? '  mutation:\n' : '  heavy:\n')[1] ?? ''
    expect(Number(job.match(/timeout-minutes: (\d+)/)?.[1])).toBeGreaterThanOrEqual(minutes + 20)
  }
})

const read = vi.hoisted(() => vi.fn<() => { status: number; stderr: string; stdout: string }>())
vi.mock('node:child_process', async (load) => ({
  ...(await load<typeof import('node:child_process')>()),
  spawnSync: read,
}))

it('recovers a GitHub GET interrupted by EOF and still refuses bad evidence', () => {
  const path = 'repos/owner/repo/git/ref/heads/main'
  read
    .mockReset()
    .mockReturnValueOnce({
      status: 1,
      stderr: 'Get "https://api.github.com/repos/owner/repo/git/ref/heads/main": EOF',
      stdout: '',
    })
    .mockReturnValueOnce({ status: 0, stderr: '', stdout: '{"ref":"refs/heads/main"}' })
  expect(ghApi(path)).toEqual({ ref: 'refs/heads/main' })
  read.mockReset().mockReturnValue({ status: 1, stderr: 'EOF', stdout: '' })
  expect(() => ghApi(path)).toThrow('EOF')
  expect(read).toHaveBeenCalledTimes(3)
  read.mockReset().mockReturnValue({ status: 1, stderr: 'HTTP 403', stdout: '' })
  expect(() => ghApi(path)).toThrow('403')
  expect(read).toHaveBeenCalledTimes(1)
  read.mockReset().mockReturnValue({ status: 0, stderr: '', stdout: 'not JSON' })
  expect(() => ghApi(path)).toThrow('JSON')
  expect(read).toHaveBeenCalledTimes(1)
})

it('rechecks connectivity on a failed GitHub protection read without treating denial as retryable', () => {
  const path = 'repos/owner/repo/branches/main/protection'
  const offline =
    'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com'
  read
    .mockReset()
    .mockReturnValueOnce({ status: 1, stderr: offline, stdout: '' })
    .mockReturnValueOnce({ status: 0, stderr: '', stdout: '{"enforce_admins":{"enabled":true}}' })
  expect(ghApi(path)).toEqual({ enforce_admins: { enabled: true } })
  read.mockReset().mockReturnValue({ status: 1, stderr: offline, stdout: '' })
  expect(() => ghApi(path)).toThrow('error connecting')
  expect(read).toHaveBeenCalledTimes(3)
  for (const denial of ['HTTP 401', 'HTTP 403', 'certificate verify failed']) {
    read.mockReset().mockReturnValue({ status: 1, stderr: denial + '\n' + offline, stdout: '' })
    expect(() => ghApi(path)).toThrow(denial)
    expect(read).toHaveBeenCalledTimes(1)
  }
})
