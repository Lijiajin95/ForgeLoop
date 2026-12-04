import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { DeploymentService } from '../src/runtime/deployment-service.js'
import { Deployments, type DeploymentOutcome } from '../src/runtime/deployments.js'
import { Repository } from '../src/records/repository.js'
import { Database } from '../src/records/db.js'
import { resolveConfig, type ForgeLoopConfig } from '../src/config.js'
import type { DeploymentIntentRecord } from '../src/domain/deployment.js'
import { asyncResult } from './support/runtime.js'

const BUILD = {
  reqId: 'req-1',
  planVersion: 1,
  candidateSha256: 'c'.repeat(64),
  verificationSha256: 'v'.repeat(64),
  packageVersion: '1.2.3',
  artifactSha256: 'a'.repeat(64),
  tarball: '/tmp/pkg.tgz',
  files: [],
  gitHead: 'h',
  builtAt: '2026-11-04T00:00:00.000Z',
  evidenceDir: '/tmp/evidence',
}

const BASE_CONFIG = resolveConfig(
  {
    project: 'demo',
    projectPath: process.cwd(),
    recordsRoot: join(process.cwd(), '.cache', 'tmp', 'deployment-service-records'),
  },
  process.cwd(),
)

const openedRepositories: Repository[] = []
afterEach(() => {
  for (const repository of openedRepositories.splice(0)) repository.close()
})

function intentRecord(input: {
  intentId: string
  source: string
  state: DeploymentIntentRecord['state']
}): DeploymentIntentRecord {
  return {
    intentId: input.intentId,
    project: 'demo',
    targetId: 'target',
    requirementId: 'req-1',
    artifactSha256: '',
    artifactPath: '',
    artifactVersion: '',
    source: input.source,
    approval: 'owner',
    state: input.state,
    createdAt: '2026-11-04T00:00:00.000Z',
    updatedAt: '2026-11-04T00:00:00.000Z',
  }
}

function service(overrides: {
  intents?: Array<{ intentId: string; source: string; state: DeploymentIntentRecord['state'] }>
  request?: (input: unknown) => Promise<DeploymentOutcome>
  build?: typeof BUILD | null
  calls?: string[]
  targetRequirementId?: string
}): { service: DeploymentService; requests: unknown[]; buildRequests: string[] } {
  const requests: unknown[] = []
  const buildRequests: string[] = []
  const config: ForgeLoopConfig = {
    ...BASE_CONFIG,
    owner: 'owner',
    deployments: {
      ...BASE_CONFIG.deployments,
      enabled: true,
      targets: [
        {
          id: 'target',
          toolId: 'tool',
          requirementId: overrides.targetRequirementId ?? 'req-1',
          params: {},
          data: { volumes: [], migrations: [] },
          approval: 'owner',
          autoDeliver: false,
          rollback: { keep: 0 },
        },
      ],
    },
  }
  const repo = new Repository(Database.open(':memory:'))
  openedRepositories.push(repo)
  repo.latestCandidateBuild = (requirementId: string) => {
    buildRequests.push(requirementId)
    return overrides.build === undefined ? BUILD : overrides.build
  }
  const deployments = new Deployments({
    config,
    store: repo.deploymentStore,
    gate: () => ({ ok: true, reason: '' }),
  })
  deployments.list = () => (overrides.intents ?? []).map(intentRecord)
  deployments.detail = (intentId: string) => ({
    intent: intentRecord({ intentId, source: '', state: 'draft' }),
    attempts: [],
  })
  deployments.approve = (intentId: string) =>
    asyncResult(() => {
      overrides.calls?.push('approve')
      return { ok: true, code: 'ok', message: `approved ${intentId}` }
    })
  deployments.reject = (intentId: string, reason: string) => {
    overrides.calls?.push('reject')
    return { ok: true, code: 'ok', message: `rejected ${intentId}: ${reason}` }
  }
  deployments.verify = (intentId: string) =>
    asyncResult(() => {
      overrides.calls?.push('verify')
      return { ok: true, code: 'ok', message: `verified ${intentId}` }
    })
  deployments.rollback = (intentId: string, reason: string) =>
    asyncResult(() => {
      overrides.calls?.push('rollback')
      return { ok: true, code: 'ok', message: `rolled back ${intentId}: ${reason}` }
    })
  deployments.request = async (input: unknown) => {
    requests.push(input)
    return overrides.request
      ? await overrides.request(input)
      : { ok: true, code: 'ok', message: 'requested', data: { intentId: 'dep-1' } }
  }
  return {
    service: new DeploymentService({ config, repo, deployments }),
    requests,
    buildRequests,
  }
}

describe('deployment service intent', () => {
  it('resolves the latest candidate build of the target requirement', async () => {
    const { service: api, requests } = service({})
    const result = await api.request({ targetId: 'target', by: 'owner', source: 'web:1' })
    expect(result.ok).toBe(true)
    expect(requests).toEqual([
      {
        targetId: 'target',
        requirementId: 'req-1',
        artifact: {
          sha256: BUILD.artifactSha256,
          path: BUILD.tarball,
          version: BUILD.packageVersion,
        },
        source: 'web:1',
      },
    ])
  })

  it('uses an explicit requirement over the target default', async () => {
    const { service: api, requests, buildRequests } = service({})
    const result = await api.request({
      targetId: 'target',
      requirementId: 'req-2',
      by: 'owner',
      source: 'web:3',
    })
    expect(result.ok).toBe(true)
    expect(buildRequests).toEqual(['req-2'])
    expect(requests[0]).toMatchObject({ targetId: 'target', requirementId: 'req-2' })
  })

  it('requires a requirement when neither the target nor the request names one', async () => {
    const { service: api, requests, buildRequests } = service({ targetRequirementId: '' })
    const result = await api.request({ targetId: 'target', by: 'owner', source: 'web:4' })
    expect(result).toMatchObject({ ok: false, code: 'requirement_required' })
    expect(buildRequests).toEqual([])
    expect(requests).toHaveLength(0)
  })

  it('is idempotent for the same source while an intent is still open', async () => {
    const { service: api, requests } = service({
      intents: [{ intentId: 'dep-old', source: 'ops:evt-1', state: 'awaiting_approval' }],
    })
    const result = await api.request({ targetId: 'target', by: 'ops-agent', source: 'ops:evt-1' })
    expect(result).toMatchObject({ ok: true, code: 'duplicate' })
    expect(result.data).toMatchObject({ intentId: 'dep-old', duplicate: true })
    expect(requests).toHaveLength(0)
  })

  it('reports a missing candidate build instead of calling the coordinator', async () => {
    const { service: api, requests } = service({ build: null })
    const result = await api.request({ targetId: 'target', by: 'owner', source: 'web:2' })
    expect(result).toMatchObject({ ok: false, code: 'not_found' })
    expect(requests).toHaveLength(0)
  })
})

describe('deployment service decisions and reads', () => {
  it('exposes registered targets and rollout details', () => {
    const { service: api } = service({
      intents: [{ intentId: 'dep-1', source: 'x', state: 'verified' }],
    })
    expect(api.rollouts(5).targets).toEqual([
      { id: 'target', toolId: 'tool', requirementId: 'req-1', approval: 'owner' },
    ])
    expect(api.rollout('dep-1')).toMatchObject({ intent: { intentId: 'dep-1' } })
  })

  it('rejects every owner decision from a non-owner', async () => {
    const calls: string[] = []
    const { service: api } = service({ calls })
    const attempts = [
      await api.approve({ intentId: 'dep-1', by: 'ops-agent' }),
      api.reject({ intentId: 'dep-1', by: 'ops-agent', reason: 'x' }),
      await api.verify({ intentId: 'dep-1', by: 'ops-agent' }),
      await api.rollback({ intentId: 'dep-1', by: 'ops-agent', reason: 'x' }),
    ]
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({ ok: false, code: 'forbidden' })
    }
    expect(calls).toEqual([])
  })

  it('delegates owner decisions to the coordinator', async () => {
    const calls: string[] = []
    const { service: api } = service({ calls })
    await api.approve({ intentId: 'dep-1', by: 'owner' })
    api.reject({ intentId: 'dep-1', by: 'owner', reason: '不要' })
    await api.verify({ intentId: 'dep-1', by: 'owner' })
    await api.rollback({ intentId: 'dep-1', by: 'owner', reason: '回退' })
    expect(calls).toEqual(['approve', 'reject', 'verify', 'rollback'])
  })
})
