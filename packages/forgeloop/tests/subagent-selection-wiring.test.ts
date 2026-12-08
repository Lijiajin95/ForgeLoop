import { describe, expect, it } from 'vitest'
import { AgentRunner } from '../src/runtime/agent-runner.js'
import {
  assertSubagentModelSetting,
  parseSubagentModelSetting,
  type SubagentModelSetting,
} from '../src/domain/subagent-models.js'
import type { AgentConfig } from '../src/config.js'

function settingOf(raw: Record<string, unknown>): SubagentModelSetting {
  const setting = parseSubagentModelSetting(raw)
  assertSubagentModelSetting(setting)
  return setting
}

function runnerWith(subagentModels: Record<string, unknown>): AgentRunner {
  const agent: AgentConfig = {
    provider: '',
    model: '',
    timeoutSeconds: 60,
    subagentModels: settingOf(subagentModels),
  }
  return new AgentRunner({ ctx: {}, agent })
}

describe('子 Agent 模型选择遵守启用与白名单', () => {
  it('启用且 parent 路由在白名单内时沿用 parent', () => {
    const runner = runnerWith({
      enabled: true,
      allowedModels: [
        { provider: 'a', model: 'm1' },
        { provider: 'b', model: 'm2' },
      ],
      defaultModel: { provider: 'b', model: 'm2' },
    })
    expect(runner.selectionFor({ provider: 'a', model: 'm1' })).toEqual({
      source: 'parent',
      provider: 'a',
      model: 'm1',
    })
  })

  it('parent 是宿主给定的事实，不参与白名单校验', () => {
    const runner = runnerWith({
      enabled: true,
      allowedModels: [{ provider: 'a', model: 'm1' }],
      defaultModel: { provider: 'a', model: 'm1' },
    })
    expect(runner.selectionFor({ provider: 'p', model: 'q' })).toEqual({
      source: 'parent',
      provider: 'p',
      model: 'q',
    })
  })

  it('启用且没有 parent 时落到 defaultModel', () => {
    const runner = runnerWith({
      enabled: true,
      allowedModels: [{ provider: 'a', model: 'm1' }],
      defaultModel: { provider: 'a', model: 'm1' },
    })
    expect(runner.selectionFor(null)).toEqual({ source: 'default', provider: 'a', model: 'm1' })
  })

  it('未启用时 parent 优先，没有 parent 才用 defaultModel', () => {
    const runner = runnerWith({ defaultModel: { provider: 'a', model: 'm1' } })
    expect(runner.selectionFor({ provider: 'p', model: 'q' })).toEqual({
      source: 'parent',
      provider: 'p',
      model: 'q',
    })
    expect(runner.selectionFor(null)).toEqual({ source: 'default', provider: 'a', model: 'm1' })
    expect(runner.resolveSelection()).toEqual({ provider: 'a', model: 'm1' })
  })

  it('完全没配置时没有可用选择', () => {
    const runner = runnerWith({})
    expect(runner.selectionFor(null)).toEqual({ source: 'none' })
    expect(() => runner.resolveSelection()).toThrow('没有可用的模型选择')
  })

  it('没有可用选择时，报错要点出可操作的配置键', () => {
    const runner = runnerWith({})
    let message = ''
    try {
      runner.resolveSelection()
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    // 只提醒「会继承父会话的模型」会让运维无从下手，必须给出可配置的键名。
    expect(message).toContain('agent.provider')
    expect(message).toContain('agent.model')
    expect(message).toContain('agent.subagentModels.defaultModel')
  })

  it('请求显式路由时按白名单校验', () => {
    const runner = runnerWith({
      enabled: true,
      allowedModels: [{ provider: 'a', model: 'm1' }],
    })
    expect(
      runner.selectionFor({ provider: 'a', model: 'm1' }, { provider: 'a', model: 'm1' }),
    ).toEqual({ source: 'requested', provider: 'a', model: 'm1' })
    expect(() =>
      runner.selectionFor({ provider: 'a', model: 'm1' }, { provider: 'z', model: 'z' }),
    ).toThrow()
  })
})
