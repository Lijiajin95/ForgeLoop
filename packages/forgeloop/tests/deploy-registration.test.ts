import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type DeploymentsConfig, type RawConfig } from '../src/config.js'
import { requireValue } from './support/runtime.js'

let dir = ''

function deploymentRoot(): string {
  return join(dir, '.forgeloop', 'projects', 'testproj', 'deployments')
}

function toolRoot(): string {
  return join(deploymentRoot(), 'tools')
}

function writeTool(name = 'deploy.py'): string {
  mkdirSync(toolRoot(), { recursive: true })
  const path = join(toolRoot(), name)
  writeFileSync(path, 'print("{}")\n')
  return path
}

function resolveDeployments(deployments: Record<string, unknown>): DeploymentsConfig {
  writeFileSync(join(dir, '.forgeloop.json'), JSON.stringify({ deployments }, null, 2), 'utf8')
  const raw: RawConfig = {
    project: 'testproj',
    projectPath: dir,
    recordsRoot: join(dir, '.forgeloop'),
  }
  return resolveConfig(raw, dir).deployments
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-deploy-registration-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('deployment registration from the project profile', () => {
  it('registers an absolute tool path and an auto target that references it', () => {
    const toolPath = writeTool()
    const deployments = resolveDeployments({
      enabled: true,
      alerts: { webhook: 'https://example.com/deploy-alert' },
      tools: [
        {
          id: 'deploy-dsh',
          kind: 'python',
          path: toolPath,
          capabilities: ['preflight', 'apply', 'status'],
        },
      ],
      targets: [
        {
          id: 'web',
          toolId: 'deploy-dsh',
          requirementId: 'req-20261209000000-abcd12',
          params: { profile: 'web' },
          approval: 'auto',
          rollback: { keep: 3 },
        },
      ],
    })

    expect(deployments.enabled).toBe(true)
    expect(deployments.toolRoot).toBe(toolRoot())
    const tool = requireValue(deployments.tools[0])
    expect(tool.id).toBe('deploy-dsh')
    expect(tool.kind).toBe('python')
    expect(tool.path).toContain('deploy.py')
    expect(tool.timeoutSeconds).toBe(300)
    expect(tool.env).toEqual([])

    const target = requireValue(deployments.targets[0])
    expect(target.id).toBe('web')
    expect(target.toolId).toBe('deploy-dsh')
    expect(target.requirementId).toBe('req-20261209000000-abcd12')
    expect(target.params).toEqual({ profile: 'web' })
    expect(target.approval).toBe('auto')
    expect(target.autoDeliver).toBe(false)
    expect(target.rollback).toEqual({ keep: 3 })
  })

  it('rejects a tool outside toolRoot and a target that references a missing tool', () => {
    const outside = join(dir, 'outside', 'deploy.py')
    mkdirSync(join(dir, 'outside'), { recursive: true })
    writeFileSync(outside, 'print("{}")\n')
    expect(() =>
      resolveDeployments({
        tools: [
          {
            id: 'deploy-dsh',
            kind: 'python',
            path: outside,
            capabilities: ['preflight', 'apply'],
          },
        ],
      }),
    ).toThrow('必须位于 deployments.toolRoot 内')

    const toolPath = writeTool()
    expect(() =>
      resolveDeployments({
        tools: [
          {
            id: 'deploy-dsh',
            kind: 'python',
            path: toolPath,
            capabilities: ['preflight', 'apply'],
          },
        ],
        targets: [{ id: 'web', toolId: 'missing-tool', approval: 'owner' }],
      }),
    ).toThrow('引用了未登记的工具')
  })
})
