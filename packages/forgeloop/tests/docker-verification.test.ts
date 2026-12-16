import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  modelNetworkCreateArgs,
  modelProxyConnectArgs,
  pinnedUpstreams,
  preflightGateNeeded,
  proxyAddress,
  recordVerificationEvidence,
  verificationRunName,
} from '../../../scripts/ts/docker-verify.ts'
import { modelHostFor } from '../../../scripts/ts/verification-model-egress.ts'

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
  ['172.31.240.2\n', '172.31.240.2'],
  ['', undefined],
  ['0.0.0.0', undefined],
  ['172.31.240', undefined],
  ['172.31.240.999', undefined],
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

describe('verification evidence', () => {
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
        run: 'run-1',
        network: 'net-1',
        identity: null,
        exitCode: 1,
        launched: true,
        docker,
        usesModel: false,
        proxy: 'proxy-1',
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
