import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'

const base = {
  project: 'demo',
  projectPath: process.cwd(),
  recordsRoot: join(process.cwd(), '.forgeloop'),
}

describe('CI configuration', () => {
  it('defaults to disabled with an empty required check list', () => {
    expect(resolveConfig(base, process.cwd()).ci).toEqual({
      enabled: false,
      repo: '',
      requiredChecks: [],
      timeoutSeconds: 900,
      pollSeconds: 15,
    })
  })

  it('rejects an enabled gate without repo or required checks', () => {
    expect(() => resolveConfig({ ...base, ci: { enabled: true } }, process.cwd())).toThrow(
      'ci.repo',
    )
    expect(() =>
      resolveConfig(
        { ...base, ci: { enabled: true, repo: 'owner/repo', requiredChecks: [] } },
        process.cwd(),
      ),
    ).toThrow('ci.requiredChecks')
  })

  it('accepts a complete gate configuration', () => {
    expect(
      resolveConfig(
        { ...base, ci: { enabled: true, repo: 'owner/repo', requiredChecks: ['quality'] } },
        process.cwd(),
      ).ci,
    ).toMatchObject({ enabled: true, repo: 'owner/repo', requiredChecks: ['quality'] })
  })
})
