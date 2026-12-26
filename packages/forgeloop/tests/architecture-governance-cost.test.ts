import { describe, expect, it } from 'vitest'
import { governanceCost, type CostItem } from '../src/domain/architecture-governance-cost.js'

function item(overrides: Partial<CostItem> = {}): CostItem {
  return {
    candidates: 1,
    committed: false,
    attempts: 0,
    blockedAttempts: 0,
    reviewBlocks: 0,
    executed: 0,
    reused: 0,
    commandMs: 0,
    verification: [],
    leadMs: null,
    ...overrides,
  }
}

describe('governanceCost', () => {
  it('returns zero counts and zero cost for an empty input', () => {
    expect(governanceCost([])).toEqual({
      requirements: 0,
      delivered: 0,
      measured: 0,
      attempts: 0,
      blocked: 0,
      reviewBlocks: 0,
      executed: 0,
      reused: 0,
      commandMs: 0,
      repeatMs: 0,
      medianLeadMs: null,
      p90LeadMs: null,
      leadSamples: 0,
    })
  })

  it('counts only candidate requirements and nulls totals when any cost is incomplete', () => {
    const complete = item({
      candidates: 2,
      attempts: 2,
      blockedAttempts: 1,
      reviewBlocks: 1,
      executed: 2,
      reused: 1,
      commandMs: 130,
      verification: [
        { commands: { executed: 1, reused: 1, ms: 50 } },
        { commands: { executed: 1, reused: 0, ms: 80 } },
      ],
    })
    const incomplete = item({
      candidates: 1,
      attempts: 1,
      blockedAttempts: 1,
      executed: null,
      reused: null,
      commandMs: null,
      verification: [{ commands: null }],
    })
    const noCandidates = item({
      candidates: 0,
      committed: true,
      attempts: 9,
      blockedAttempts: 5,
      reviewBlocks: 3,
      executed: null,
      reused: null,
      commandMs: null,
      verification: [{ commands: null }],
      leadMs: 100,
    })
    expect(governanceCost([complete, incomplete, noCandidates])).toEqual({
      requirements: 2,
      delivered: 0,
      measured: 1,
      attempts: 3,
      blocked: 2,
      reviewBlocks: 1,
      executed: null,
      reused: null,
      commandMs: null,
      repeatMs: null,
      medianLeadMs: null,
      p90LeadMs: null,
      leadSamples: 0,
    })
  })

  it('treats zero command and lead durations as measured values', () => {
    const zero = item({
      committed: true,
      attempts: 1,
      executed: 0,
      reused: 0,
      commandMs: 0,
      verification: [{ commands: { executed: 0, reused: 0, ms: 0 } }],
      leadMs: 0,
    })
    expect(governanceCost([zero])).toEqual({
      requirements: 1,
      delivered: 1,
      measured: 1,
      attempts: 1,
      blocked: 0,
      reviewBlocks: 0,
      executed: 0,
      reused: 0,
      commandMs: 0,
      repeatMs: 0,
      medianLeadMs: 0,
      p90LeadMs: 0,
      leadSamples: 1,
    })
  })

  it('keeps reused commands separate and excludes them from measured time', () => {
    const reused = item({
      attempts: 2,
      executed: 3,
      reused: 4,
      commandMs: 100,
      verification: [
        { commands: { executed: 2, reused: 1, ms: 40 } },
        { commands: { executed: 1, reused: 3, ms: 60 } },
      ],
    })
    expect(governanceCost([reused])).toMatchObject({
      requirements: 1,
      measured: 1,
      executed: 3,
      reused: 4,
      commandMs: 100,
      repeatMs: 60,
    })
  })

  it('sums repeat time from each requirement second and later attempts only', () => {
    const first = item({
      attempts: 3,
      executed: 3,
      commandMs: 100,
      verification: [
        { commands: { ms: 100 } },
        { commands: { ms: 20 } },
        { commands: { reused: 2, ms: 30 } },
      ],
    })
    const second = item({
      attempts: 2,
      executed: 2,
      commandMs: 20,
      verification: [{ commands: { ms: 5 } }, { commands: { ms: 15 } }],
    })
    expect(governanceCost([first, second])).toMatchObject({
      requirements: 2,
      measured: 2,
      executed: 5,
      commandMs: 120,
      repeatMs: 65,
    })
  })

  it('returns null totals when any repeat attempt lacks command timing', () => {
    const missingRepeat = item({
      attempts: 2,
      executed: 1,
      commandMs: 50,
      verification: [{ commands: { ms: 50 } }, { commands: null }],
    })
    expect(governanceCost([missingRepeat])).toMatchObject({
      requirements: 1,
      measured: 1,
      executed: null,
      reused: null,
      commandMs: null,
      repeatMs: null,
    })
  })

  it('aggregates complete multiple requirements with even median and nearest-rank p90', () => {
    const leads = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    const items = leads.map((leadMs, index) =>
      item({
        committed: true,
        attempts: 2,
        blockedAttempts: index < 2 ? 1 : 0,
        reviewBlocks: index === 0 ? 1 : 0,
        executed: 2,
        reused: 1,
        commandMs: 12,
        verification: [
          { commands: { executed: 1, reused: 1, ms: 5 } },
          { commands: { executed: 1, reused: 0, ms: 7 } },
        ],
        leadMs,
      }),
    )
    expect(governanceCost(items)).toEqual({
      requirements: 10,
      delivered: 10,
      measured: 10,
      attempts: 20,
      blocked: 2,
      reviewBlocks: 1,
      executed: 20,
      reused: 10,
      commandMs: 120,
      repeatMs: 70,
      medianLeadMs: 55,
      p90LeadMs: 90,
      leadSamples: 10,
    })
  })

  it('uses only committed requirements with valid lead times for odd median and p90', () => {
    const valid = [10, 20, 40].map((leadMs) =>
      item({
        committed: true,
        attempts: 1,
        commandMs: 0,
        verification: [{ commands: { ms: 0 } }],
        leadMs,
      }),
    )
    const uncommitted = item({
      committed: false,
      attempts: 1,
      commandMs: 0,
      verification: [{ commands: { ms: 0 } }],
      leadMs: 30,
    })
    const missingTime = item({
      committed: true,
      attempts: 1,
      commandMs: 0,
      verification: [{ commands: { ms: 0 } }],
      leadMs: null,
    })
    const invalidTimes = [Number.NaN, -1].map((leadMs) =>
      item({
        committed: true,
        attempts: 1,
        commandMs: 0,
        verification: [{ commands: { ms: 0 } }],
        leadMs,
      }),
    )
    expect(governanceCost([...valid, uncommitted, missingTime, ...invalidTimes])).toMatchObject({
      requirements: 7,
      delivered: 6,
      measured: 7,
      leadSamples: 3,
      medianLeadMs: 20,
      p90LeadMs: 40,
    })
  })
})
