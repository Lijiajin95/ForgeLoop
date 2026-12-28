import { describe, expect, it, vi } from 'vitest'
import { readGithubChecks } from '../src/runtime/ci-gate.js'
import { runCommand, type CommandResult } from '../src/runtime/workspace.js'
import {
  parseWorkflowJobs,
  parseWorkflowRun,
  parseWorkflowRuns,
} from '../../../scripts/ts/ci-gate.ts'

vi.mock('../src/runtime/workspace.js', () => ({ runCommand: vi.fn() }))

const mocked = vi.mocked(runCommand)

function result(stdout: string, code = 0, stderr = ''): CommandResult {
  return { code, stdout, stderr }
}

describe('GitHub check-runs reader', () => {
  it('parses named checks and defaults missing fields', async () => {
    mocked.mockResolvedValue(
      result(
        JSON.stringify({
          check_runs: [
            { name: 'quality', status: 'completed', conclusion: 'success' },
            { name: 'full' },
            { name: 'ignored', status: 1 },
          ],
        }),
      ),
    )
    await expect(readGithubChecks('owner/repo', 'abc', '/tmp')).resolves.toEqual([
      { name: 'quality', status: 'completed', conclusion: 'success' },
      { name: 'full', status: 'queued', conclusion: null },
      { name: 'ignored', status: 'queued', conclusion: null },
    ])
  })

  it('reports a failed gh invocation with its stderr or exit code', async () => {
    mocked.mockResolvedValueOnce(result('', 1, 'authentication required'))
    await expect(readGithubChecks('owner/repo', 'abc', '/tmp')).rejects.toThrow(
      '无法读取 CI 状态：authentication required',
    )
    mocked.mockResolvedValueOnce(result('', 127, ''))
    await expect(readGithubChecks('owner/repo', 'abc', '/tmp')).rejects.toThrow('gh 退出码 127')
  })

  it('treats a missing check_runs array as no checks', async () => {
    mocked.mockResolvedValueOnce(result(JSON.stringify({})))
    await expect(readGithubChecks('owner/repo', 'abc', '/tmp')).resolves.toEqual([])
  })
})

describe('workflow run readers', () => {
  it('parses a workflow run with identity fields used for binding', () => {
    const run = parseWorkflowRun({
      id: 52158009414,
      run_attempt: 2,
      status: 'completed',
      conclusion: 'success',
      head_sha: 'a'.repeat(40),
      head_branch: 'main',
      event: 'push',
      path: '.github/workflows/quality.yml',
      name: 'Engineering quality',
      created_at: '2026-12-27T19:13:34Z',
      updated_at: '2026-12-28T02:55:08Z',
      run_started_at: '2026-12-28T01:29:17Z',
    })
    expect(run).toMatchObject({
      id: 52158009414,
      runAttempt: 2,
      status: 'completed',
      conclusion: 'success',
      headSha: 'a'.repeat(40),
      headBranch: 'main',
      event: 'push',
      path: '.github/workflows/quality.yml',
      name: 'Engineering quality',
    })
  })

  it('parses workflow runs and jobs while skipping malformed entries', () => {
    expect(parseWorkflowRuns({ workflow_runs: [{ id: 1 }, { id: 2, head_sha: 3 }] })).toEqual([])
    expect(parseWorkflowRuns({})).toEqual([])
    expect(
      parseWorkflowJobs({
        jobs: [
          { name: 'quality', status: 'completed', conclusion: 'success' },
          { name: 'security', status: 'queued', conclusion: null },
          { name: 'invalid', status: 3 },
        ],
      }),
    ).toEqual([
      { name: 'quality', status: 'completed', conclusion: 'success' },
      { name: 'security', status: 'queued', conclusion: null },
      { name: 'invalid', status: 'queued', conclusion: null },
    ])
    expect(parseWorkflowJobs({})).toEqual([])
  })
})
