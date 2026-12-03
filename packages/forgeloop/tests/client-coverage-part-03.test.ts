import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  actionRequest,
  actionSuccessKey,
  flowNodeDefinition,
  formatTime,
  latestReplyPrefix,
  statusLabel,
} from '../src/client/parts/part-03'

const endpointSuccessKeys: Record<string, string> = {
  approve: 'approved',
  advance: 'advanced',
  plan: 'planned',
  verify: 'verified',
  requeue: 'requeued',
  'extend-budget': 'extendedBudget',
  'grant-rounds': 'grantedRounds',
  'retry-analysis': 'retryAnalysisQueued',
  build: 'built',
  deploy: 'deployed',
  stop: 'stopped',
  cancel: 'cancelled',
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('client status labels', () => {
  it('prefers the translated label and falls back to the status word', () => {
    const t = (key: string): string => (key === 'status.specified' ? '已细化' : key)
    expect(statusLabel(t, 'specified')).toBe('已细化')
    expect(statusLabel(t, 'legacy_state')).toBe('legacy_state')
  })

  it('renders a dash for an empty status without a translation', () => {
    expect(statusLabel((key: string) => key, '')).toBe('—')
  })
})

describe('client time formatting', () => {
  it('renders the dash for empty values and keeps unparsable text', () => {
    expect(formatTime('')).toBe('—')
    expect(formatTime(0)).toBe('—')
    expect(formatTime('not-a-time')).toBe('not-a-time')
  })

  it('formats parseable timestamps into a locale time string', () => {
    const formatted = formatTime('2026-01-02T03:04:05.000Z')
    expect(formatted).not.toBe('—')
    expect(formatted).not.toBe('2026-01-02T03:04:05.000Z')
  })
})

describe('client action success keys', () => {
  it('maps every known endpoint to its success copy', () => {
    for (const [endpoint, expected] of Object.entries(endpointSuccessKeys)) {
      expect(actionSuccessKey(endpoint), endpoint).toBe(expected)
    }
  })

  it('falls back to the cancelled copy for unknown endpoints', () => {
    expect(actionSuccessKey('no-such-action')).toBe('cancelled')
    expect(actionSuccessKey('')).toBe('cancelled')
  })
})

describe('client action request bodies', () => {
  const t = (key: string): string => `t:${key}`
  const requirement: RequirementView = {
    reqId: 'req-1',
    status: 'executing',
    version: 1,
    planVersion: 3,
  }

  it('adds the plan version for approve and build requests', () => {
    expect(actionRequest(t, requirement, 'approve', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      planVersion: 3,
    })
    expect(actionRequest(t, requirement, 'build', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      planVersion: 3,
    })
  })

  it('adds the localized reason for cancel and stop requests', () => {
    expect(actionRequest(t, requirement, 'cancel', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      reason: 't:action.cancelReason',
    })
    expect(actionRequest(t, requirement, 'stop', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      reason: 't:action.stopReason',
    })
  })

  it('sends only identity fields for actions without extra input', () => {
    expect(actionRequest(t, requirement, 'verify', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
    })
    expect(actionRequest(t, requirement, 'grant-rounds', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
    })
  })

  it('cancels prompt-driven actions when the prompt is unavailable', () => {
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
  })

  it('trims the deploy target profile and rejects an empty one', () => {
    vi.stubGlobal('window', { prompt: () => '  web  ' })
    expect(actionRequest(t, requirement, 'deploy', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      targetProfile: 'web',
    })
    vi.stubGlobal('window', { prompt: () => '   ' })
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
    vi.stubGlobal('window', { prompt: () => null })
    expect(actionRequest(t, requirement, 'deploy', 's1')).toBeNull()
  })

  it('converts hours to seconds inside the accepted range', () => {
    vi.stubGlobal('window', { prompt: () => '0.5' })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      seconds: 1800,
    })
    vi.stubGlobal('window', { prompt: () => '24' })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      seconds: 86400,
    })
    vi.stubGlobal('window', { prompt: () => ' 2 ' })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toEqual({
      reqId: 'req-1',
      sessionId: 's1',
      seconds: 7200,
    })
  })

  it('rejects out-of-range and non-numeric budget input', () => {
    vi.stubGlobal('window', { prompt: () => '0.4' })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
    vi.stubGlobal('window', { prompt: () => '24.1' })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
    vi.stubGlobal('window', { prompt: () => 'abc' })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
    vi.stubGlobal('window', { prompt: () => null })
    expect(actionRequest(t, requirement, 'extend-budget', 's1')).toBeNull()
  })
})

describe('client clarification reply prefix', () => {
  const reqId = 'req-20261203120000-a0b4bc'
  const requirement = { reqId, version: 3 }
  const question = '需要确认范围吗？'
  const openQuestion = { reqId, status: 'open', text: question, questionId: 'Q1-2' }
  const detail = {
    reqId,
    status: 'awaiting_clarification',
    versions: [{ version: 3 }],
    analysis: { requirementVersion: 3 },
    clarificationHistory: { questions: [openQuestion] },
  }

  it('prefixes the reply with the matching open question id', () => {
    expect(latestReplyPrefix(detail, requirement, question)).toBe(`回答 ${reqId} [Q1-2]：`)
  })

  it('accepts a versionless match when the requirement has no version', () => {
    const versionless = {
      reqId,
      status: 'awaiting_clarification',
      clarificationHistory: { questions: [openQuestion] },
    }
    expect(latestReplyPrefix(versionless, { reqId }, question)).toBe(`回答 ${reqId} [Q1-2]：`)
  })

  it('stays empty when the detail no longer matches the requirement', () => {
    expect(latestReplyPrefix({ ...detail, reqId: 'req-other' }, requirement, question)).toBe('')
    expect(latestReplyPrefix({ ...detail, status: 'executing' }, requirement, question)).toBe('')
    expect(
      latestReplyPrefix({ ...detail, versions: [{ version: 2 }] }, requirement, question),
    ).toBe('')
    expect(
      latestReplyPrefix({ ...detail, analysis: { requirementVersion: 2 } }, requirement, question),
    ).toBe('')
    expect(latestReplyPrefix(detail, { reqId, version: 4 }, question)).toBe('')
    expect(latestReplyPrefix(detail, { reqId: 'plain', version: 3 }, question)).toBe('')
  })

  it('stays empty unless exactly one open question matches the text', () => {
    expect(latestReplyPrefix(detail, requirement, '另一个问题')).toBe('')
    expect(
      latestReplyPrefix(
        { ...detail, clarificationHistory: { questions: [openQuestion, openQuestion] } },
        requirement,
        question,
      ),
    ).toBe('')
    expect(
      latestReplyPrefix(
        {
          ...detail,
          clarificationHistory: { questions: [{ ...openQuestion, status: 'answered' }] },
        },
        requirement,
        question,
      ),
    ).toBe('')
    expect(
      latestReplyPrefix(
        {
          ...detail,
          clarificationHistory: { questions: [{ ...openQuestion, questionId: 'question-1' }] },
        },
        requirement,
        question,
      ),
    ).toBe('')
  })
})

describe('client flow node definition', () => {
  const definition = flowNodeDefinition('forgeloop-plan', 'plugin:forgeloop/plan')

  it('matches only its own event type and derives a stable id', () => {
    expect(definition.kind).toBe('forgeloop-plan')
    expect(definition.target).toBe('chat')
    expect(definition.match({ type: 'other', seq: 1, data: {} })).toBeNull()
    expect(
      definition.match({ type: 'plugin:forgeloop/plan', seq: 1, data: { eventId: 'event-1' } }),
    ).toEqual({ id: 'event-1', role: 'start' })
    expect(
      definition.match({ type: 'plugin:forgeloop/plan', seq: 1, data: { reqId: 'req-1' } }),
    ).toEqual({ id: 'req-1', role: 'start' })
    expect(definition.match({ type: 'plugin:forgeloop/plan', seq: 1, data: { seq: 7 } })).toEqual({
      id: '7',
      role: 'start',
    })
  })

  it('falls back to an unidentified id without event data', () => {
    expect(definition.match({ type: 'plugin:forgeloop/plan', seq: 1 })).toEqual({
      id: 'unidentified',
      role: 'start',
    })
    expect(definition.match({ type: 'plugin:forgeloop/plan', seq: 1, data: {} })).toEqual({
      id: 'unidentified',
      role: 'start',
    })
  })

  it('starts and updates from the matched event data', () => {
    const match = { event: { type: 'plugin:forgeloop/plan', seq: 2, data: { reqId: 'req-1' } } }
    expect(definition.start({}, match)).toEqual({ reqId: 'req-1' })
    expect(definition.update({}, match)).toEqual({ reqId: 'req-1' })
    expect(definition.start({}, { event: { type: 'plugin:forgeloop/plan', seq: 2 } })).toEqual({})
  })

  it('builds a visible view node only when the flow has a start', () => {
    expect(definition.buildViewNode({})).toBeNull()
    const explicitUndefinedStart: FlowContext = {}
    Object.assign(explicitUndefinedStart, { start: undefined })
    expect(definition.buildViewNode(explicitUndefinedStart)).toBeNull()
    expect(
      definition.buildViewNode({
        key: 'conversation:1',
        id: 'node-1',
        start: {
          event: { type: 'plugin:forgeloop/plan', seq: 9, data: {} },
          location: { line: 2 },
        },
        state: { phase: 'ready' },
      }),
    ).toEqual({
      key: 'conversation:1',
      kind: 'forgeloop-plan',
      id: 'node-1',
      target: 'chat',
      anchorSeq: 9,
      location: { line: 2 },
      visibility: 'visible',
      groupTree: 'turn',
      data: { phase: 'ready' },
    })
  })
})
