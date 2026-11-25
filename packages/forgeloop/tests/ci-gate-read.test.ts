import { describe, expect, it, vi } from 'vitest'
import { readGithubChecks } from '../src/runtime/ci-gate.js'
import { runCommand } from '../src/runtime/workspace.js'

vi.mock('../src/runtime/workspace.js', () => ({ runCommand: vi.fn() }))

const mocked = vi.mocked(runCommand)

function result(stdout: string, code = 0, stderr = ''): never {
  return { code, stdout, stderr, timedOut: false, aborted: false, durationMs: 1 } as never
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
