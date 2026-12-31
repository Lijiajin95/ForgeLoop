import { reserveStart } from '../../../scripts/ts/verification-budget.ts'
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { indexContainerRuns } from '../../../scripts/ts/metrics-archive-import.ts'
import { mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertLocalDockerHost,
  isVerificationTarget,
  verificationContainerResourceArgs,
  verificationSettings,
  VERIFICATION_TARGETS,
} from '../../../scripts/ts/verification-container.ts'
import {
  baseImageReadinessIssue,
  verificationScenarioBuildArgs,
  proxyAddress,
  verificationRunName,
  verificationRunIdentity,
  startVerificationContainer,
  pinnedUpstreams,
  preflightGateNeeded,
  explicitDockerSocket,
  modelNetworkCreateArgs,
  modelProxyConnectArgs,
  parseDiskAvailableBytes,
  recordVerificationEvidence,
  releaseVerification,
} from '../../../scripts/ts/docker-verify.ts'
import { modelHostFor } from '../../../scripts/ts/verification-model-egress.ts'

it('accepts an explicit local Docker socket instead of a Colima profile', () => {
  expect(explicitDockerSocket(undefined)).toBeUndefined()
  expect(explicitDockerSocket('  ')).toBeUndefined()
  expect(explicitDockerSocket('unix:///tmp/fl-colima/lead/docker.sock')).toBe(
    'unix:///tmp/fl-colima/lead/docker.sock',
  )
  for (const invalid of ['tcp://127.0.0.1:2375', 'unix:///tmp/x y.sock', 'docker.sock']) {
    expect(() => explicitDockerSocket(invalid), invalid).toThrow('FORGELOOP_VERIFY_DOCKER_SOCKET')
  }
})

it('rejects an unprepared pinned base image and accepts an observed image identity', () => {
  const tag = 'forgeloop-verification-base:0.3.0-rc.2'
  expect(baseImageReadinessIssue(tag, '')).toContain(`验证镜像 base 未就绪：${tag}`)
  expect(baseImageReadinessIssue(tag, '   ')).toContain('验证镜像 base 未就绪')
  expect(baseImageReadinessIssue(tag, `sha256:${'a'.repeat(64)}`)).toBeNull()
})

it('names each run with an explicit prefix so operators can tell runs apart', () => {
  expect(verificationRunName(undefined)).toBe('forgeloop-verify')
  expect(verificationRunName('')).toBe('forgeloop-verify')
  expect(verificationRunName('  fl-lead  ')).toBe('fl-lead')
  for (const invalid of ['Lead', '1lead', 'fl lead', 'fl_lead']) {
    expect(() => verificationRunName(invalid), invalid).toThrow('FORGELOOP_VERIFICATION_RUN_PREFIX')
  }
})

it('gives every run its own isolated network instead of a shared fixed subnet', () => {
  const created = modelNetworkCreateArgs('net-1')
  expect(created.slice(0, 2)).toEqual(['network', 'create'])
  expect(created).toContain('--internal')
  expect(created).not.toContain('--subnet')
  expect(created.at(-1)).toBe('net-1')
  expect(modelProxyConnectArgs('net-1', 'proxy-1')).toEqual([
    'network',
    'connect',
    'net-1',
    'proxy-1',
  ])
})

it.each([
  ['172.18.0.5\n', '172.18.0.5'],
  ['', undefined],
  ['0.0.0.0', undefined],
  ['172.18.0', undefined],
  ['172.18.0.999', undefined],
  ['fe80::1', undefined],
] as const)('accepts only a container IPv4 address from inspect (%s)', (output, address) => {
  expect(proxyAddress(output)).toBe(address)
})

it('pins every approved model host once on the host side', async () => {
  const asked: string[] = []
  const pinned = await pinnedUpstreams(['a.example', 'b.example'], (host) => {
    asked.push(host)
    return Promise.resolve(host === 'a.example' ? '198.18.0.23' : '198.18.0.24')
  })
  expect(asked).toEqual(['a.example', 'b.example'])
  expect(pinned).toBe('a.example=198.18.0.23,b.example=198.18.0.24')
})

it('refuses to start the proxy when a model host cannot be pinned', async () => {
  await expect(
    pinnedUpstreams(['a.example', 'b.example'], (host) =>
      host === 'b.example'
        ? Promise.reject(Object.assign(new Error('query failed'), { code: 'EAI_AGAIN' }))
        : Promise.resolve('198.18.0.23'),
    ),
  ).rejects.toThrow('模型域名解析失败：b.example（EAI_AGAIN）')
})

it('gates every model scenario behind the network preflight', () => {
  expect(preflightGateNeeded('real-self-e2e')).toBe(true)
  expect(preflightGateNeeded('real-model-e2e')).toBe(true)
  expect(preflightGateNeeded('model-preflight')).toBe(false)
  expect(preflightGateNeeded('e2e')).toBe(false)
})

it('selects source preparation only for self delivery and keeps all offline checks on the candidate image', () => {
  expect(verificationScenarioBuildArgs('real-self-e2e')).toEqual(['--build-arg', 'SELF_SOURCE=1'])
  for (const name of Object.keys(VERIFICATION_TARGETS)) {
    if (isVerificationTarget(name) && name !== 'real-self-e2e')
      expect(verificationScenarioBuildArgs(name)).toEqual([])
  }
  const file = readFileSync(
    new URL('../../../scripts/docker/verification/Dockerfile', import.meta.url),
    'utf8',
  )
  expect(file).toContain('ARG SELF_SOURCE=0')
  const stages = file.split('if [ "$SELF_SOURCE" = 1 ]; then exit 0; fi')
  expect(stages).toHaveLength(2)
  expect(stages[0]).toContain('git add -A')
  expect(stages[0]).not.toMatch(/git commit|run candidate|dsh --profile/)
  expect(stages[1]).toContain('run candidate')
  expect(stages[1]).toContain('dsh --profile')
})

describe('verification evidence', () => {
  it('targets the named container on start and cancellation while preserving the receipt run', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fl-budget-target-'))
    try {
      const { run, container } = verificationRunIdentity('real-self-e2e', 'fl-trial')
      const proxy = container + '-model'
      const budget = { batch: 'trial', maxStarts: 1, timeoutSeconds: 30 }
      const receipt = reserveStart(root, budget, 'real-self-e2e', run)
      const calls: string[][] = []
      const control = new AbortController()
      const pending = startVerificationContainer(
        {
          attached(args, signal) {
            calls.push([...args])
            return new Promise<number>((resolve) =>
              signal.addEventListener('abort', () => resolve(0), { once: true }),
            )
          },
          sync(args) {
            calls.push([...args])
            return ''
          },
        },
        { container, proxy },
        control.signal,
        receipt,
      )
      control.abort()
      expect(await pending).toBe(130)
      expect(calls).toEqual([
        ['start', '--attach', container],
        ['kill', proxy, container],
      ])
      expect(receipt).toMatchObject({ status: 'cancelled', number: 1 })
      expect(() => reserveStart(root, budget, 'real-self-e2e', container)).toThrow('耗尽')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('returns the offline container exit status without requiring a paid receipt', async () => {
    const identity = verificationRunIdentity('e2e', 'fl-offline')
    const calls: string[][] = []
    const code = await startVerificationContainer(
      {
        attached(args) {
          calls.push([...args])
          return Promise.resolve(7)
        },
        sync() {
          throw Error('unexpected stop')
        },
      },
      { ...identity, proxy: identity.container + '-model' },
      new AbortController().signal,
    )
    expect(code).toBe(7)
    expect(calls).toEqual([['start', '--attach', identity.container]])
  })

  it('retains the default identity and existing non-self prefixes while rejecting unsafe names', () => {
    const standard = verificationRunIdentity('real-self-e2e', undefined)
    expect(standard.run).toBe(standard.container)
    expect(standard.run).toMatch(/^forgeloop-verify-/u)
    const preflight = verificationRunIdentity('model-preflight', 'fl-lead')
    expect(preflight.run).toBe(preflight.container)
    expect(preflight.run).toMatch(/^fl-lead-/u)
    expect(() => verificationRunIdentity('real-self-e2e', '../unsafe')).toThrow(
      'FORGELOOP_VERIFICATION_RUN_PREFIX',
    )
  })

  it.each([0, 1])(
    'indexes self verification exit %i with a custom Docker prefix exactly once',
    (exitCode) => {
      const root = mkdtempSync(join(tmpdir(), 'fl-self-ledger-'))
      try {
        const { run, container } = verificationRunIdentity('real-self-e2e', 'fl-dogfood-c8a75f93')
        expect(run).toMatch(/^forgeloop-verify-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u)
        expect(container).toBe('fl-dogfood-c8a75f93-' + run.slice(-36))
        const report = join(root, 'docker-verification', run)
        const calls: string[][] = []
        const sourceSha256 = 'a'.repeat(64)
        recordVerificationEvidence({
          report,
          run,
          container,
          exitCode,
          target: 'real-self-e2e',
          network: container,
          usesModel: true,
          proxy: container + '-model',
          launched: true,
          identity: { sourceSha256, image: 'image', baseImage: 'base', candidateSha256: '' },
          docker: {
            sync(args) {
              calls.push([...args])
              return args[0] === 'logs' ? 'log for ' + args[1] : ''
            },
          },
        })
        expect(calls).toContainEqual(['cp', container + ':/opt/forgeloop/reports/.', report])
        expect(readFileSync(join(report, 'container.log'), 'utf8')).toBe('log for ' + container)
        expect(readFileSync(join(report, 'model-proxy.log'), 'utf8')).toBe(
          'log for ' + container + '-model',
        )
        const evidence = readFileSync(join(report, 'container.json'), 'utf8')
        expect(JSON.parse(evidence)).toMatchObject({ run, container, network: container, exitCode })
        const ledger = join(root, 'test-metrics/ledger/container-runs.json')
        const before = readFileSync(ledger, 'utf8')
        expect(JSON.parse(before)).toMatchObject({
          runs: [
            {
              run,
              sourceSha256,
              exitCode,
              evidenceSha256: createHash('sha256').update(evidence).digest('hex'),
            },
          ],
        })
        const customPath = join(root, 'docker-verification', container)
        mkdirSync(customPath)
        writeFileSync(
          join(customPath, 'container.json'),
          JSON.stringify({ run: container, target: 'real-self-e2e', exitCode: 1 }),
        )
        indexContainerRuns(root)
        expect(readFileSync(ledger, 'utf8')).toBe(before)
        expect(() => indexContainerRuns(root, container)).toThrow('无效运行标识')
        writeFileSync(join(report, 'container.json'), evidence + '\n')
        expect(() => indexContainerRuns(root, run)).toThrow('运行证据已变更')
        expect(readFileSync(ledger, 'utf8')).toBe(before)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    },
  )

  it('keeps the run container log next to the copied report', () => {
    const report = mkdtempSync(join(tmpdir(), 'forgeloop-report-'))
    const calls: string[][] = []
    const docker = {
      sync: (args: readonly string[]): string => {
        calls.push([...args])
        return args[0] === 'logs' ? 'coordinator exited 1' : ''
      },
    }
    try {
      recordVerificationEvidence({
        report,
        target: 'real-self-e2e',
        budget: {
          batch: 'trial',
          maxStarts: 2,
          number: 1,
          timeoutSeconds: 30,
          elapsedMs: 1024,
          status: 'failed',
          startedAt: '2026-12-30T00:00:00Z',
        },
        run: 'run-1',
        network: 'net-1',
        identity: null,
        exitCode: 1,
        launched: true,
        docker,
        usesModel: false,
        proxy: 'proxy-1',
      })
      expect(JSON.parse(readFileSync(join(report, 'container.json'), 'utf8'))).toMatchObject({
        run: 'run-1',
        exitCode: 1,
        budget: { batch: 'trial', number: 1, status: 'failed', elapsedMs: 1024 },
      })
      expect(readFileSync(join(report, 'container.log'), 'utf8')).toBe('coordinator exited 1')
      expect(calls.some((args) => args[0] === 'cp')).toBe(true)
    } finally {
      rmSync(report, { recursive: true, force: true })
    }
  })
})

describe('Docker verification inputs', () => {
  it('registers every automated real-host, installer, and model scenario', () => {
    expect(Object.keys(VERIFICATION_TARGETS).sort()).toEqual([
      'e2e',
      'e2e-board',
      'm0-loop-e2e',
      'm1-seed',
      'model-preflight',
      'real-deploy-interrupt',
      'real-model-e2e',
      'real-ops-e2e',
      'real-self-e2e',
      'verify-e2e',
      'verify-plugin',
    ])
  })

  it('forwards the self-delivery keep and evidence switches into the container', () => {
    const settings = verificationSettings('real-self-e2e', {
      FORGELOOP_TEST_MODEL_PATCH: '/tmp/model.yml',
      FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
      FORGELOOP_TEST_MODEL_KEY_ENV: 'FORGELOOP_TEST_STUB_API_KEY',
      FORGELOOP_TEST_STUB_API_KEY: 'test-key',
      FORGELOOP_REAL_SELF: '1',
      FORGELOOP_REAL_SELF_KEEP: '1',
      FORGELOOP_REAL_SELF_EVIDENCE: '1',
      FORGELOOP_REAL_SELF_UNRELATED: '1',
    })
    expect(settings.env['FORGELOOP_REAL_SELF']).toBe('1')
    expect(settings.env['FORGELOOP_REAL_SELF_KEEP']).toBe('1')
    expect(settings.env['FORGELOOP_REAL_SELF_EVIDENCE']).toBe('1')
    expect(settings.env['FORGELOOP_REAL_SELF_UNRELATED']).toBeUndefined()
  })

  it('forwards the M3 second-upgrade switch into the container', () => {
    const settings = verificationSettings('real-self-e2e', {
      FORGELOOP_TEST_MODEL_PATCH: '/tmp/model.yml',
      FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
      FORGELOOP_TEST_MODEL_KEY_ENV: 'FORGELOOP_TEST_STUB_API_KEY',
      FORGELOOP_TEST_STUB_API_KEY: 'stub',
      FORGELOOP_REAL_SELF: '1',
      FORGELOOP_REAL_SELF_SUCCESSOR: '1',
      FORGELOOP_REAL_SELF_UPGRADE_CHECK: '1',
    })
    expect(settings.env['FORGELOOP_REAL_SELF_UPGRADE_CHECK']).toBe('1')
  })

  it('isolates offline runs from the launching shell and its model credentials', () => {
    const settings = verificationSettings('e2e', {
      DSH_HOME: '/production/dsh',
      FORGELOOP_CONFIG: '/production/config.json',
      FORGELOOP_TEST_DEEPSEEK_API_KEY: 'test-key',
      FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
      FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
      FORGELOOP_TEST_MODEL_KEY_ENV: 'OPENCODE_GO_API_KEY',
      OPENCODE_GO_API_KEY: 'opencode-test-key',
      FORGELOOP_VERIFICATION_CREDENTIALS: '/production/.dsh/.credentials.yaml',
      HTTPS_PROXY: 'http://production-proxy',
    })
    expect(settings.modelHosts).toEqual([])
    expect(settings.env).toEqual({})
    expect(settings.modelPatch).toBeUndefined()
  })

  it('injects only dedicated test credentials and explicitly supported controls', () => {
    const settings = verificationSettings('real-model-e2e', {
      DEEPSEEK_API_KEY: 'production-key',
      FORGELOOP_TEST_DEEPSEEK_API_KEY: 'test-key',
      FORGELOOP_REAL_MODEL_DEPLOY: '1',
      FORGELOOP_REAL_MODEL_PATCH: '/production/provider.yml',
      FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
    })
    expect(settings.modelHosts).toEqual(['api.deepseek.com'])
    expect(settings.env).toEqual({
      DEEPSEEK_API_KEY: 'test-key',
      FORGELOOP_REAL_MODEL: '1',
      FORGELOOP_REAL_MODEL_DEPLOY: '1',
    })
    expect(settings.modelPatch).toBe('/test/provider.yml')
  })

  it('registers every documented Qwen token-plan host for a Qwen test key', () => {
    const settings = verificationSettings('real-model-e2e', {
      FORGELOOP_TEST_QWEN_TOKEN_PLAN_CN_API_KEY: 'qwen-key',
      FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
    })
    expect(settings.modelHosts).toEqual([
      'token-plan.cn-beijing.maas.aliyuncs.com',
      'token-plan.maas.qianwenaiapi.com',
    ])
    for (const host of settings.modelHosts) {
      expect(modelHostFor(`${host}:443`, settings.modelHosts)).toBe(host)
    }
    expect(settings.env).toEqual({
      QWEN_TOKEN_PLAN_CN_API_KEY: 'qwen-key',
      FORGELOOP_REAL_MODEL: '1',
    })
  })

  it('preserves the explicit CI opencode-go compatibility path without ambient credentials', () => {
    const settings = verificationSettings('real-self-e2e', {
      DSH_HOME: '/production/dsh',
      FORGELOOP_VERIFICATION_CREDENTIALS: '/production/.dsh/.credentials.yaml',
      OPENCODE_GO_API_KEY: 'opencode-test-key',
      FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
      FORGELOOP_TEST_MODEL_KEY_ENV: 'OPENCODE_GO_API_KEY',
      FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
      FORGELOOP_REAL_SELF_AGENT_PROVIDER: 'opencode-go',
      FORGELOOP_REAL_SELF_AGENT_MODEL: 'deepseek-v4.1-flash',
    })
    expect(settings.modelHosts).toEqual(['opencode.ai'])
    expect(settings.modelPatch).toBe('/test/provider.yml')
    expect(settings.env).toEqual({
      FORGELOOP_REAL_SELF: '1',
      FORGELOOP_REAL_SELF_AGENT_PROVIDER: 'opencode-go',
      FORGELOOP_REAL_SELF_AGENT_MODEL: 'deepseek-v4.1-flash',
      OPENCODE_GO_API_KEY: 'opencode-test-key',
    })
  })

  it('refuses model patch verification when no explicit test credential is provided', () => {
    const patch = {
      FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
      FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
    }
    expect(() =>
      verificationSettings('real-self-e2e', {
        ...patch,
        FORGELOOP_TEST_MODEL_KEY_ENV: 'OPENCODE_GO_API_KEY',
      }),
    ).toThrow('FORGELOOP_TEST_MODEL_KEY_ENV')
    expect(() =>
      verificationSettings('real-self-e2e', {
        ...patch,
        OPENCODE_GO_API_KEY: 'ambient-key-not-declared',
      }),
    ).toThrow('FORGELOOP_TEST_MODEL_KEY_ENV')
    expect(() =>
      verificationSettings('real-self-e2e', {
        ...patch,
        FORGELOOP_TEST_MODEL_KEY_ENV: 'OPENCODE_GO_API_KEY',
        OPENCODE_GO_API_KEY: '   ',
      }),
    ).toThrow('FORGELOOP_TEST_MODEL_KEY_ENV')
  })

  it('refuses unsafe environment and host injection from the model patch controls', () => {
    for (const [name, value] of [
      ['NODE_OPTIONS', '--require /tmp/evil.js'],
      ['PATH', '/tmp/evil'],
      ['DEEPSEEK_API_KEY', 'production-key'],
      ['FORGELOOP_VERIFICATION_CREDENTIALS', '/production/.dsh/.credentials.yaml'],
    ] as const) {
      expect(() =>
        verificationSettings('real-self-e2e', {
          FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
          FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
          FORGELOOP_TEST_MODEL_KEY_ENV: name,
          [name]: value,
        }),
      ).toThrow('FORGELOOP_TEST_MODEL_KEY_ENV')
    }
    for (const host of [
      'localhost',
      '127.0.0.1',
      'https://opencode.ai',
      '*.opencode.ai',
      'evil.example',
    ]) {
      expect(() =>
        verificationSettings('real-self-e2e', {
          FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
          FORGELOOP_TEST_MODEL_HOSTS: host,
          FORGELOOP_TEST_MODEL_KEY_ENV: 'OPENCODE_GO_API_KEY',
          OPENCODE_GO_API_KEY: 'opencode-test-key',
        }),
      ).toThrow('FORGELOOP_TEST_MODEL_HOSTS')
    }
  })

  it('passes the requirement-only scope through to the container', () => {
    const settings = verificationSettings('real-model-e2e', {
      FORGELOOP_TEST_QWEN_TOKEN_PLAN_CN_API_KEY: 'qwen-key',
      FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
      FORGELOOP_REAL_MODEL_SCOPE: 'requirement',
    })
    expect(settings.env['FORGELOOP_REAL_MODEL_SCOPE']).toBe('requirement')
  })

  it('refuses to fall back to ordinary model credentials or inspect production records', () => {
    expect(() =>
      verificationSettings('verify-e2e', { DEEPSEEK_API_KEY: 'production-key' }),
    ).toThrow('FORGELOOP_TEST_DEEPSEEK_API_KEY')
    expect(() => verificationSettings('m0-loop-e2e', { FORGELOOP_M0_REAL_ARTIFACT: '1' })).toThrow(
      '生产',
    )
  })

  it('accepts local Docker sockets and rejects remote engines', () => {
    expect(() => {
      assertLocalDockerHost('unix:///var/run/docker.sock')
    }).not.toThrow()
    expect(() => {
      assertLocalDockerHost('npipe:////./pipe/docker_engine')
    }).not.toThrow()
    for (const host of [
      'tcp://127.0.0.1:2375',
      'ssh://owner@outside',
      'npipe:////outside/pipe/docker',
    ]) {
      expect(() => {
        assertLocalDockerHost(host)
      }).toThrow('本地')
    }
  })

  it('refuses host project overrides before creating a verification run', () => {
    expect(() =>
      verificationSettings('real-model-e2e', {
        FORGELOOP_REAL_MODEL_PROJECT_DIR: '/production/repo',
        FORGELOOP_TEST_DEEPSEEK_API_KEY: 'test-key',
      }),
    ).toThrow('FORGELOOP_REAL_MODEL_PROJECT_DIR')
  })

  it('limits only real-self-e2e containers to 4 CPUs, 6g memory and 512 pids', () => {
    expect(verificationContainerResourceArgs('real-self-e2e')).toEqual([
      '--cpus',
      '4',
      '--memory',
      '6g',
      '--pids-limit',
      '512',
    ])
    for (const target of Object.keys(VERIFICATION_TARGETS)) {
      if (!isVerificationTarget(target) || target === 'real-self-e2e') continue
      expect(verificationContainerResourceArgs(target)).toEqual([])
    }
  })
})

describe('model egress authority', () => {
  it('only accepts HTTPS to a provider configured for this attempt', () => {
    const hosts = ['api.deepseek.com']
    expect(modelHostFor('api.deepseek.com:443', hosts)).toBe('api.deepseek.com')
    for (const authority of [
      'api.deepseek.com:80',
      'api.deepseek.com.unrelated:443',
      'localhost:443',
      'api.deepseek.com:443/path',
      'token-plan.cn-beijing.maas.aliyuncs.com:443',
    ]) {
      expect(modelHostFor(authority, hosts)).toBeUndefined()
    }
  })
})

describe('verification image lifecycle', () => {
  it('reads the available bytes from df output', () => {
    expect(
      parseDiskAvailableBytes(
        'Filesystem 1024-blocks Used Available Capacity Mounted on\noverlay 25148416 1234 9876543 40% /\n',
      ),
    ).toBe(9876543 * 1024)
    expect(parseDiskAvailableBytes('')).toBeNull()
    expect(parseDiskAvailableBytes('garbage')).toBeNull()
  })

  it('removes this run candidate image but never the shared base image', () => {
    const pending = mkdtempSync(join(tmpdir(), 'forgeloop-pending-'))
    const calls: string[][] = []
    const docker = {
      sync: (args: readonly string[]): string => {
        calls.push([...args])
        return ''
      },
      attached: (): Promise<number> => Promise.resolve(0),
    }
    try {
      releaseVerification({
        docker,
        run: 'run-1',
        proxy: 'proxy-1',
        network: 'net-1',
        usesModel: true,
        pending,
        image: `sha256:${'a'.repeat(64)}`,
      })
      expect(calls).toContainEqual(['rm', '--force', 'run-1'])
      expect(calls).toContainEqual(['image', 'rm', `sha256:${'a'.repeat(64)}`])
      expect(calls.some((args) => args.includes('forgeloop-verification-base'))).toBe(false)
      expect(existsSync(pending)).toBe(false)
    } finally {
      rmSync(pending, { recursive: true, force: true })
    }
  })

  it('does not touch an image when no candidate image was built', () => {
    const pending = mkdtempSync(join(tmpdir(), 'forgeloop-pending-'))
    const calls: string[][] = []
    const docker = {
      sync: (args: readonly string[]): string => {
        calls.push([...args])
        return ''
      },
      attached: (): Promise<number> => Promise.resolve(0),
    }
    try {
      releaseVerification({
        docker,
        run: 'run-1',
        proxy: 'proxy-1',
        network: 'net-1',
        usesModel: false,
        pending,
      })
      expect(calls.some((args) => args[0] === 'image')).toBe(false)
    } finally {
      rmSync(pending, { recursive: true, force: true })
    }
  })
})

import { writeVerificationCredentials } from '../../../scripts/ts/verification-credentials.ts'
import { seedCredentialsInto } from '../src/runtime/credentials-seed.ts'
it('seeds both isolated homes from only the explicitly selected key', () => {
  const root = mkdtempSync(join(tmpdir(), 'm5-keys-'))
  try {
    const key = 'QWEN_TOKEN_PLAN_CN_API_KEY'
    const source = writeVerificationCredentials(root, [key], {
      [key]: 'fixture',
      OTHER_API_KEY: 'private',
    })
    for (const name of ['coordinator', 'target']) {
      const home = join(root, name)
      mkdirSync(home)
      seedCredentialsInto({ home, env: { FORGELOOP_VERIFICATION_CREDENTIALS: source } })
      const data: unknown = JSON.parse(readFileSync(join(home, '.credentials.yaml'), 'utf8'))
      expect(data).toEqual({ version: 1, records: {}, refs: { [key]: 'fixture' } })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
it.each(['PATH', 'NODE_OPTIONS', 'OTHER_API_KEY', 'OPENCODE_GO_API_KEY'])(
  'rejects unsupported or missing patch credentials %s',
  (name) => {
    expect(() =>
      verificationSettings('real-self-e2e', {
        FORGELOOP_TEST_MODEL_PATCH: 'test.yml',
        FORGELOOP_TEST_MODEL_HOSTS: 'opencode.ai',
        FORGELOOP_TEST_MODEL_KEY_ENV: name,
        PATH: 'bad',
        NODE_OPTIONS: 'bad',
        OTHER_API_KEY: 'bad',
      }),
    ).toThrow()
  },
)

it('preserves explicitly configured model endpoints for non-self scenarios', () => {
  expect(
    verificationSettings('real-model-e2e', {
      FORGELOOP_TEST_MODEL_PATCH: '/test.yml',
      FORGELOOP_TEST_MODEL_HOSTS: 'amr-link.open-design.ai',
      FORGELOOP_TEST_MODEL_KEY_ENV: 'FORGELOOP_TEST_OTHER_API_KEY',
      FORGELOOP_TEST_OTHER_API_KEY: 'test',
    }).modelHosts,
  ).toEqual(['amr-link.open-design.ai'])
})

it('allows the exact OpenDesign model host for isolated self-delivery', () => {
  const settings = {
    FORGELOOP_TEST_MODEL_PATCH: '/test/provider.yml',
    FORGELOOP_TEST_MODEL_HOSTS: 'amr-link.open-design.ai',
    FORGELOOP_TEST_MODEL_KEY_ENV: 'FORGELOOP_TEST_OPENDESIGN_GO_API_KEY',
    FORGELOOP_TEST_OPENDESIGN_GO_API_KEY: 'test-key',
  }
  expect(verificationSettings('real-self-e2e', settings).modelHosts).toEqual([
    'amr-link.open-design.ai',
  ])
  expect(() =>
    verificationSettings('real-self-e2e', {
      ...settings,
      FORGELOOP_TEST_MODEL_HOSTS: 'amr-link.open-design.ai.invalid',
    }),
  ).toThrow('FORGELOOP_TEST_MODEL_HOSTS')
})
