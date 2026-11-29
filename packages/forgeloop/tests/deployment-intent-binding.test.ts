import { describe, expect, it } from 'vitest'
import { deploymentIntentDecision } from '../src/domain/deployment-intent-binding.js'

const artifact = 'a'.repeat(64)

describe('部署意图与上线核对共用判定', () => {
  it('未启用部署或没有匹配意图时不阻断', () => {
    expect(
      deploymentIntentDecision({ enabled: false, artifactSha256: artifact, intents: [] }).ok,
    ).toBe(true)
    expect(
      deploymentIntentDecision({
        enabled: true,
        artifactSha256: artifact,
        intents: [{ intentId: 'i1', artifactSha256: 'b'.repeat(64), state: 'applying' }],
      }).ok,
    ).toBe(true)
  })

  it('同一制品的意图已核对通过时放行', () => {
    expect(
      deploymentIntentDecision({
        enabled: true,
        artifactSha256: artifact,
        intents: [{ intentId: 'i1', artifactSha256: artifact, state: 'verified' }],
      }).ok,
    ).toBe(true)
  })

  it('同一制品的意图仍未核对或失败时拒绝并说明状态', () => {
    for (const state of ['applying', 'applied_pending_verify', 'verifying', 'failed']) {
      const decision = deploymentIntentDecision({
        enabled: true,
        artifactSha256: artifact,
        intents: [{ intentId: 'i2', artifactSha256: artifact, state }],
      })
      expect(decision.ok).toBe(false)
      if (!decision.ok) expect(decision.detail).toContain(state)
    }
  })

  it('多个意图时以最新的为准', () => {
    const decision = deploymentIntentDecision({
      enabled: true,
      artifactSha256: artifact,
      intents: [
        { intentId: 'i1', artifactSha256: artifact, state: 'verified' },
        { intentId: 'i3', artifactSha256: artifact, state: 'rolling_back' },
      ],
    })
    expect(decision.ok).toBe(false)
  })
})
