import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { RuleViolationError } from '../src/domain/errors.js'

const roots: string[] = []

function projectDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-profile-'))
  roots.push(root)
  return root
}

function writeProfile(root: string, value: unknown): void {
  writeFileSync(join(root, '.forgeloop.json'), JSON.stringify(value, null, 2), 'utf8')
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('project profile', () => {
  it('takes the client entry and package allowance from the profile', () => {
    const root = projectDir()
    writeProfile(root, { clientEntryFile: 'src/main.ts', allowNewPackages: true })
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.clientEntryFile).toBe('src/main.ts')
    expect(config.allowNewPackages).toBe(true)
  })

  it('takes the dev precheck command from the project profile', () => {
    const root = projectDir()
    writeProfile(root, { devPrecheckCommand: ['node', 'scripts/ts/token-budget.ts'] })
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.devPrecheckCommand).toEqual(['node', 'scripts/ts/token-budget.ts'])
    const empty = projectDir()
    expect(
      resolveConfig({ project: 'demo', projectPath: empty }, empty).devPrecheckCommand,
    ).toEqual([])
  })

  it('defaults the client entry to the ForgeLoop path and forbids new packages', () => {
    const root = projectDir()
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.clientEntryFile).toBe('packages/forgeloop/client.js')
    expect(config.allowNewPackages).toBe(false)
  })

  it('treats an explicitly empty activeRoots as no scope restriction', () => {
    const root = projectDir()
    writeProfile(root, { activeRoots: [] })
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.activeRoots).toEqual([])
  })

  it('takes engineering facts and the version file from the project profile', () => {
    const root = projectDir()
    writeProfile(root, {
      engineeringFacts: ['源码在 src/', '检查命令：["npm","test"]'],
      candidateVersionFile: 'package.json',
    })
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.engineeringFacts).toEqual(['源码在 src/', '检查命令：["npm","test"]'])
    expect(config.candidateVersionFile).toBe('package.json')
  })

  it('keeps ForgeLoop defaults for facts and version file when unset', () => {
    const root = projectDir()
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.engineeringFacts).toEqual([])
    expect(config.candidateVersionFile).toBe('packages/forgeloop/package.json')
  })

  it('takes the reliability snapshot path from the project profile', () => {
    const root = projectDir()
    writeProfile(root, { reliabilitySnapshot: 'reports/quality.json' })
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.reliabilitySnapshot).toBe('reports/quality.json')
  })

  it('defaults the reliability snapshot path when unset', () => {
    const root = projectDir()
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.reliabilitySnapshot).toBe('reports/reliability/latest.json')
  })

  it('rejects an absolute or escaping version file', () => {
    const first = projectDir()
    writeProfile(first, { candidateVersionFile: '../escape.json' })
    expect(() => resolveConfig({ project: 'demo', projectPath: first }, first)).toThrow(/不能包含/)
    const second = projectDir()
    writeProfile(second, { candidateVersionFile: 'C:/abs/package.json' })
    expect(() => resolveConfig({ project: 'demo', projectPath: second }, second)).toThrow(
      /项目内相对路径/,
    )
  })

  it('keeps the default business-context path when nothing overrides it', () => {
    const root = projectDir()
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.businessContextDoc).toBe('docs/product/business-context.md')
  })

  it('takes the business-context path from the project profile', () => {
    const root = projectDir()
    writeProfile(root, { businessContextDoc: 'docs/business/context.md' })
    const config = resolveConfig({ project: 'demo', projectPath: root }, root)
    expect(config.businessContextDoc).toBe('docs/business/context.md')
  })

  it('keeps the global engineering facts when the project has no profile', () => {
    const root = projectDir()
    const config = resolveConfig(
      { project: 'demo', projectPath: root, candidateBuildCommand: ['npm', 'run', 'build'] },
      root,
    )

    expect(config.candidateBuildCommand).toEqual(['npm', 'run', 'build'])
    expect(config.activeRoots).toBeUndefined()
  })

  it('applies the profile engineering facts over the global config', () => {
    const root = projectDir()
    writeProfile(root, {
      activeRoots: ['src/', 'test/'],
      candidateBuildCommand: ['just', 'build'],
      candidatePackageCommand: ['just', 'pack'],
      candidateArtifactPath: 'dist/artifact.json',
      worktreePrepareCommand: ['just', 'setup'],
      formalTestTimeoutSeconds: 33,
      maxTaskAttempts: 4,
    })

    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        activeRoots: ['packages/'],
        candidateBuildCommand: ['npm', 'run', 'build'],
        candidatePackageCommand: ['npm', 'pack'],
        candidateArtifactPath: 'pack/artifact.json',
        worktreePrepareCommand: [],
        formalTestTimeoutSeconds: -1,
        maxTaskAttempts: 2,
      },
      root,
    )

    expect(config.activeRoots).toEqual(['src/', 'test/'])
    expect(config.candidateBuildCommand).toEqual(['just', 'build'])
    expect(config.candidatePackageCommand).toEqual(['just', 'pack'])
    expect(config.candidateArtifactPath).toBe('dist/artifact.json')
    expect(config.worktreePrepareCommand).toEqual(['just', 'setup'])
    expect(config.formalTestTimeoutSeconds).toBe(33)
    expect(config.maxTaskAttempts).toBe(4)
  })

  it('keeps the global value for every key the profile does not set', () => {
    const root = projectDir()
    writeProfile(root, { candidateBuildCommand: ['just', 'build'] })

    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        owner: 'owner-a',
        candidateBuildCommand: ['npm', 'run', 'build'],
        pollSeconds: 7,
      },
      root,
    )

    expect(config.candidateBuildCommand).toEqual(['just', 'build'])
    expect(config.owner).toBe('owner-a')
    expect(config.pollSeconds).toBe(7)
  })

  it('overrides only the commit check command and inherits the rest of autonomy', () => {
    const root = projectDir()
    writeProfile(root, { autonomy: { commitCheckCommand: ['npm', 'run', 'check:commit'] } })

    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        autonomy: {
          enabled: true,
          allowCodeCommit: true,
          requireOwner: true,
          allowAnySource: false,
          trustedSources: ['dsh-session:'],
          commitCheckCommand: ['node', 'scripts/check.mjs'],
        },
      },
      root,
    )

    expect(config.autonomy.commitCheckCommand).toEqual(['npm', 'run', 'check:commit'])
    expect(config.autonomy.requireOwner).toBe(true)
    expect(config.autonomy.allowAnySource).toBe(false)
    expect(config.autonomy.trustedSources).toEqual(['dsh-session:'])
  })

  it('merges deployment fields declared by the project with the global section', () => {
    const root = projectDir()
    writeProfile(root, { deployments: { enabled: true } })

    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        deployments: { enabled: false, verifyTimeoutSeconds: 120 },
      },
      root,
    )

    expect(config.deployments.enabled).toBe(true)
    expect(config.deployments.verifyTimeoutSeconds).toBe(120)
  })

  it('merges ops fields declared by the project with the global section', () => {
    const root = projectDir()
    writeProfile(root, { ops: { intervalSeconds: 60 } })

    const config = resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        ops: { enabled: false, intervalSeconds: 300 },
      },
      root,
    )

    expect(config.ops.enabled).toBe(false)
    expect(config.ops.intervalSeconds).toBe(60)
  })

  it('rejects a malformed profile file instead of silently ignoring it', () => {
    const root = projectDir()
    writeFileSync(join(root, '.forgeloop.json'), '{ not json', 'utf8')

    expect(() => resolveConfig({ project: 'demo', projectPath: root }, root)).toThrow(
      RuleViolationError,
    )
    expect(() => resolveConfig({ project: 'demo', projectPath: root }, root)).toThrow(
      /\.forgeloop\.json/,
    )
  })

  it('rejects keys that are not project engineering facts', () => {
    const root = projectDir()
    writeProfile(root, { owner: 'someone-else' })

    expect(() => resolveConfig({ project: 'demo', projectPath: root }, root)).toThrow(/owner/)
    expect(() => resolveConfig({ project: 'demo', projectPath: root }, root)).toThrow(
      RuleViolationError,
    )
  })

  it('rejects a non-object profile', () => {
    const root = projectDir()
    writeProfile(root, ['not', 'an', 'object'])

    expect(() => resolveConfig({ project: 'demo', projectPath: root }, root)).toThrow(
      RuleViolationError,
    )
  })

  it('validates profile value types with the same rules as the global config', () => {
    const root = projectDir()
    writeProfile(root, { maxTaskAttempts: 'four' })

    expect(() => resolveConfig({ project: 'demo', projectPath: root }, root)).toThrow(
      /maxTaskAttempts/,
    )
  })
})
