import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadConfigFile, loadConfigOrThrow, mergeConfig, resolveConfig } from '../src/config.js'

/**
 * ForgeLoop 独立配置文件：默认路径、缺失回落、非法 JSON 失败、覆盖宿主装载参数。
 * 目的是让业务配置不再写进 DSH 的 cordis 配置。
 */

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-config-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('external config file', () => {
  it('returns an empty object when the file is missing', () => {
    expect(loadConfigFile(join(dir, 'missing.json'))).toEqual({})
  })

  it('loads a JSON object from the given path', () => {
    const path = join(dir, 'config.json')
    writeFileSync(
      path,
      JSON.stringify({ project: 'forgeloop', autoAdvance: true, pollSeconds: 2 }),
      'utf8',
    )
    expect(loadConfigFile(path)).toEqual({
      project: 'forgeloop',
      autoAdvance: true,
      pollSeconds: 2,
    })
  })

  it('fails loudly on malformed JSON or non-objects', () => {
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{not json', 'utf8')
    expect(() => loadConfigFile(bad)).toThrow('不是合法 JSON')
    const array = join(dir, 'array.json')
    writeFileSync(array, '[]', 'utf8')
    expect(() => loadConfigFile(array)).toThrow('必须是 JSON 对象')
  })

  it('fails instead of silently falling back to a default records root', () => {
    expect(() => loadConfigOrThrow({}, join(dir, 'missing.json'))).toThrow('ForgeLoop 配置缺失')
    // 宿主已显式给出关键路径时以宿主为准（测试场景），不再读取本机文件。
    expect(loadConfigOrThrow({ projectPath: '/tmp/project' }, join(dir, 'missing.json'))).toEqual({
      projectPath: '/tmp/project',
    })
  })

  it('lets the external file supply config when the mount has none', () => {
    const path = join(dir, 'config.json')
    writeFileSync(path, JSON.stringify({ projectPath: '/tmp/project', project: 'p' }), 'utf8')
    expect(loadConfigOrThrow({}, path)).toEqual({ projectPath: '/tmp/project', project: 'p' })
  })

  it('merges file over mount values when both are present', () => {
    const merged = mergeConfig({ project: 'from-dsh', pollSeconds: 9 }, { pollSeconds: 2 })
    expect(merged).toEqual({ project: 'from-dsh', pollSeconds: 2 })
    const config = resolveConfig(merged, dir)
    expect(config.pollSeconds).toBe(2)
    expect(config.project).toBe('from-dsh')
  })

  it('keeps the agent provider and model when the file only sets turn limits', () => {
    const merged = mergeConfig(
      { agent: { provider: 'opendesign-go', model: 'deepseek-v4.1-flash' } },
      { agent: { timeoutSeconds: 30, maxTurnSeconds: 60 } },
    )
    const config = resolveConfig(merged, dir)
    expect(config.agent.provider).toBe('opendesign-go')
    expect(config.agent.model).toBe('deepseek-v4.1-flash')
    expect(config.agent.timeoutSeconds).toBe(30)
    expect(config.agent.maxTurnSeconds).toBe(60)
  })
})

it('loads the explicit environment path and treats a blank override as the isolated default', () => {
  const configPath = join(dir, 'override.json')
  writeFileSync(configPath, JSON.stringify({ project: 'isolated' }))
  vi.stubEnv('HOME', dir)
  vi.stubEnv('USERPROFILE', dir)
  vi.stubEnv('FORGELOOP_CONFIG', '  ' + configPath + '  ')
  try {
    expect(loadConfigFile()).toEqual({ project: 'isolated' })
    vi.stubEnv('FORGELOOP_CONFIG', '   ')
    expect(loadConfigFile()).toEqual({})
  } finally {
    vi.unstubAllEnvs()
  }
})

it('rejects an external checker whose policy resides inside the managed project', () => {
  const projectPath = join(dir, 'contracts')
  const scripts = join(dir, 'scripts', 'ts')
  mkdirSync(projectPath)
  mkdirSync(scripts, { recursive: true })
  const checkerPath = join(scripts, 'check.ts')
  writeFileSync(checkerPath, 'export {}')
  writeFileSync(join(projectPath, 'architecture.json'), '{}')
  const architectureGovernance = {
    checkerPath,
    checkerSha256: 'a'.repeat(64),
    policySha256: 'b'.repeat(64),
  }
  expect(() => resolveConfig({ projectPath, architectureGovernance }, dir)).toThrow(
    '生效架构规则必须位于受管项目之外',
  )
})
