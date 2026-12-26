import { selectedCredentials } from './verification-credentials.ts'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

interface VerificationSuite {
  readonly scripts: readonly string[]
  readonly model: 'none' | 'deepseek' | 'either' | 'preflight'
  readonly candidate?: boolean
  readonly options?: readonly string[]
  readonly enable?: string
  readonly hostPathOption?: string
}

interface ModelCredentials {
  readonly env: Record<string, string>
  readonly hosts: readonly string[]
}

export const QWEN_TOKEN_PLAN_CN_HOSTS: readonly string[] = [
  'token-plan.cn-beijing.maas.aliyuncs.com',
  'token-plan.maas.qianwenaiapi.com',
]

const MODEL_PATCH_ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  'api.deepseek.com',
  ...QWEN_TOKEN_PLAN_CN_HOSTS,
  'opencode.ai',
  'amr-link.open-design.ai',
])

export const VERIFICATION_TARGETS = {
  'model-preflight': { scripts: ['verification-preflight'], model: 'preflight' },
  e2e: { scripts: ['e2e', 'e2e-board'], model: 'none', candidate: true },
  'e2e-board': { scripts: ['e2e-board'], model: 'none', candidate: true },
  'verify-plugin': { scripts: ['verify-plugin'], model: 'deepseek', candidate: true },
  'verify-e2e': {
    scripts: ['verify-e2e'],
    model: 'deepseek',
    candidate: true,
    options: ['FORGELOOP_E2E_TIMEOUT_MS'],
  },
  'm0-loop-e2e': { scripts: ['m0-loop-e2e'], model: 'none' },
  'm1-seed': { scripts: ['m1-seed'], model: 'none' },
  'real-deploy-interrupt': { scripts: ['real-deploy-interrupt'], model: 'none' },
  'real-model-e2e': {
    scripts: ['real-model-e2e'],
    model: 'either',
    enable: 'FORGELOOP_REAL_MODEL',
    hostPathOption: 'FORGELOOP_REAL_MODEL_PROJECT_DIR',
    options: [
      'FORGELOOP_REAL_MODEL_DEPLOY',
      'FORGELOOP_REAL_MODEL_SCOPE',
      'FORGELOOP_REAL_MODEL_ID',
      'FORGELOOP_REAL_MODEL_REQUIREMENT',
      'FORGELOOP_REAL_MODEL_TIMEOUT_MS',
      'FORGELOOP_REAL_MODEL_SUBMIT_TIMEOUT_MS',
      'FORGELOOP_REAL_MODEL_BLOCKED_GRACE_MS',
      'FORGELOOP_REAL_MODEL_TURN_TIMEOUT_SECONDS',
      'FORGELOOP_REAL_MODEL_MAX_TASK_ATTEMPTS',
      'FORGELOOP_REAL_MODEL_MAX_FAILURE_ROUNDS',
      'FORGELOOP_REAL_MODEL_AGENT_PROVIDER',
      'FORGELOOP_REAL_MODEL_AGENT_MODEL',
    ],
  },
  'real-ops-e2e': {
    scripts: ['real-ops-e2e'],
    model: 'either',
    enable: 'FORGELOOP_REAL_OPS',
    hostPathOption: 'FORGELOOP_REAL_OPS_ROOT',
    options: [
      'FORGELOOP_REAL_OPS_INTERRUPT',
      'FORGELOOP_REAL_OPS_TIMEOUT_MS',
      'FORGELOOP_REAL_OPS_AGENT_PROVIDER',
      'FORGELOOP_REAL_OPS_AGENT_MODEL',
      'FORGELOOP_REAL_MODEL_AGENT_PROVIDER',
      'FORGELOOP_REAL_MODEL_AGENT_MODEL',
    ],
  },
  'real-self-e2e': {
    scripts: ['real-self-e2e'],
    model: 'either',
    enable: 'FORGELOOP_REAL_SELF',
    hostPathOption: 'FORGELOOP_REAL_SELF_ROOT',
    options: [
      'FORGELOOP_REAL_SELF_INTERRUPT',
      'FORGELOOP_REAL_SELF_TIMEOUT_MS',
      'FORGELOOP_REAL_SELF_SUBMIT_TIMEOUT_MS',
      'FORGELOOP_REAL_SELF_BLOCKED_GRACE_MS',
      'FORGELOOP_REAL_SELF_TURN_TIMEOUT_SECONDS',
      'FORGELOOP_REAL_SELF_MAX_TASK_ATTEMPTS',
      'FORGELOOP_REAL_SELF_MAX_FAILURE_ROUNDS',
      'FORGELOOP_REAL_SELF_AGENT_PROVIDER',
      'FORGELOOP_REAL_SELF_AGENT_MODEL',
      'FORGELOOP_REAL_SELF_KEEP',
      'FORGELOOP_REAL_SELF_EVIDENCE',
      'FORGELOOP_REAL_SELF_SUCCESSOR',
      'FORGELOOP_REAL_SELF_SUCCESSOR_TIMEOUT_MS',
      'FORGELOOP_REAL_SELF_UPGRADE_CHECK',
    ],
  },
} satisfies Record<string, VerificationSuite>

export type VerificationTarget = keyof typeof VERIFICATION_TARGETS

export function isVerificationTarget(value: string): value is VerificationTarget {
  return Object.hasOwn(VERIFICATION_TARGETS, value)
}

export const REAL_SELF_CONTAINER_RESOURCE_ARGS = [
  '--cpus',
  '4',
  '--memory',
  '6g',
  '--pids-limit',
  '512',
] as const

export function verificationContainerResourceArgs(target: VerificationTarget): readonly string[] {
  return target === 'real-self-e2e' ? REAL_SELF_CONTAINER_RESOURCE_ARGS : []
}

export interface VerificationSettings {
  readonly env: Record<string, string>
  readonly modelHosts: readonly string[]
  readonly candidate?: string
  readonly modelPatch?: string
}

function isNonEmptyString(value: string | undefined): value is string {
  return value !== undefined && value !== ''
}

function rejectHostPathOverride(suite: VerificationSuite, shell: NodeJS.ProcessEnv): void {
  const option = suite.hostPathOption
  if (isNonEmptyString(option) && isNonEmptyString(shell[option]?.trim())) {
    throw new Error(`Docker 验收拒绝宿主路径覆盖 ${option}`)
  }
}

function modelPatchHostsOf(shell: NodeJS.ProcessEnv): readonly string[] {
  return (shell['FORGELOOP_TEST_MODEL_HOSTS'] ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter((host) => host.length > 0)
}

function preflightCredentials(shell: NodeJS.ProcessEnv): ModelCredentials {
  const hosts = modelPatchHostsOf(shell).map((host) => host.toLowerCase())
  if (hosts.length === 0) {
    throw new Error('网络预检需要 FORGELOOP_TEST_MODEL_HOSTS 指明本轮模型域名')
  }
  for (const host of hosts) {
    if (!MODEL_PATCH_ALLOWED_HOSTS.has(host)) {
      throw new Error('模型验收拒绝未指定的模型域名：FORGELOOP_TEST_MODEL_HOSTS')
    }
  }
  return { env: {}, hosts }
}

function modelPatchKeyEnvOf(shell: NodeJS.ProcessEnv): readonly string[] {
  return (shell['FORGELOOP_TEST_MODEL_KEY_ENV'] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
}

function applyModelPatch(
  target: VerificationTarget,
  shell: NodeJS.ProcessEnv,
  env: Record<string, string>,
  modelHosts: string[],
): void {
  const patchHosts = modelPatchHostsOf(shell)
  if (patchHosts.length === 0 && modelHosts.length === 0) {
    throw new Error('仅靠模型补丁提供凭据时需要 FORGELOOP_TEST_MODEL_HOSTS 指明允许的模型域名')
  }
  for (const host of patchHosts) {
    const normalized = host.toLowerCase()
    if (target === 'real-self-e2e' && !MODEL_PATCH_ALLOWED_HOSTS.has(normalized)) {
      throw new Error('模型验收拒绝未指定的模型域名：FORGELOOP_TEST_MODEL_HOSTS')
    }
    modelHosts.push(normalized)
  }
  const names = modelPatchKeyEnvOf(shell)
  if (names.includes('DEEPSEEK_API_KEY'))
    throw new Error('请使用专用测试密钥，拒绝 FORGELOOP_TEST_MODEL_KEY_ENV')
  Object.assign(env, selectedCredentials(names, shell))
}

function modelCredentials(
  suite: VerificationSuite,
  target: VerificationTarget,
  shell: NodeJS.ProcessEnv,
  modelPatch: string | undefined,
): ModelCredentials {
  const deepseek = shell['FORGELOOP_TEST_DEEPSEEK_API_KEY']?.trim()
  const qwen =
    suite.model === 'either'
      ? shell['FORGELOOP_TEST_QWEN_TOKEN_PLAN_CN_API_KEY']?.trim()
      : undefined
  if (!isNonEmptyString(deepseek) && !isNonEmptyString(qwen) && !isNonEmptyString(modelPatch)) {
    throw new Error(
      '真实模型验收需要 FORGELOOP_TEST_DEEPSEEK_API_KEY、专用 Qwen 测试凭据或 FORGELOOP_TEST_MODEL_PATCH',
    )
  }
  if (!isNonEmptyString(deepseek) && !isNonEmptyString(modelPatch) && target !== 'real-model-e2e') {
    throw new Error('此场景使用 Qwen 测试凭据时需要 FORGELOOP_TEST_MODEL_PATCH')
  }
  const env: Record<string, string> = {}
  const hosts: string[] = []
  if (isNonEmptyString(deepseek)) {
    env['DEEPSEEK_API_KEY'] = deepseek
    hosts.push('api.deepseek.com')
  }
  if (isNonEmptyString(qwen)) {
    env['QWEN_TOKEN_PLAN_CN_API_KEY'] = qwen
    hosts.push(...QWEN_TOKEN_PLAN_CN_HOSTS)
  }
  if (isNonEmptyString(modelPatch)) applyModelPatch(target, shell, env, hosts)
  if (!Object.keys(env).length) {
    throw new Error(
      '真实模型验收需要非空测试凭据：FORGELOOP_TEST_DEEPSEEK_API_KEY、专用 Qwen 测试凭据或 FORGELOOP_TEST_MODEL_KEY_ENV',
    )
  }
  return { env, hosts }
}

export function verificationSettings(
  target: VerificationTarget,
  shell: NodeJS.ProcessEnv,
): VerificationSettings {
  if (target === 'm0-loop-e2e' && shell['FORGELOOP_M0_REAL_ARTIFACT'] === '1') {
    throw new Error('M0 容器验收只使用合成数据，禁止读取生产记录和制品')
  }
  const suite: VerificationSuite = VERIFICATION_TARGETS[target]
  rejectHostPathOverride(suite, shell)
  const candidate =
    suite.candidate === true ? shell['FORGELOOP_CANDIDATE_TARBALL']?.trim() : undefined
  const modelPatch =
    suite.model === 'either' ? shell['FORGELOOP_TEST_MODEL_PATCH']?.trim() : undefined
  const env: Record<string, string> = {}
  const enable = suite.enable
  if (isNonEmptyString(enable)) env[enable] = '1'
  for (const name of suite.options ?? []) {
    const value = shell[name]
    if (value !== undefined) env[name] = value
  }
  const credentials: ModelCredentials =
    suite.model === 'none'
      ? { env: {}, hosts: [] }
      : suite.model === 'preflight'
        ? preflightCredentials(shell)
        : modelCredentials(suite, target, shell, modelPatch)
  return {
    env: { ...env, ...credentials.env },
    modelHosts: credentials.hosts,
    ...(isNonEmptyString(candidate) ? { candidate } : {}),
    ...(isNonEmptyString(modelPatch) ? { modelPatch } : {}),
  }
}

export function assertLocalDockerHost(endpoint: string): void {
  if (!/^unix:\/\/\/[^\s]+$/.test(endpoint) && !/^npipe:\/\/\/\/\.\/pipe\/[^\s]+$/.test(endpoint)) {
    throw new Error('验证需要本地 Docker 引擎（unix socket 或本机 named pipe）')
  }
}

export function requireVerificationContainer(): void {
  if (
    process.platform !== 'linux' ||
    process.getuid?.() === 0 ||
    process.env['FORGELOOP_VERIFICATION_CONTAINER'] !== '1' ||
    !existsSync('/.dockerenv')
  ) {
    throw new Error('真实环境验收只能在 ForgeLoop Docker 验证容器内执行，请使用 just 的验收入口')
  }
}

function packedCandidate(dist: string): string | undefined {
  if (!existsSync(dist)) return undefined
  const packed = readdirSync(dist)
    .filter((name) => /^forgeloop-dsh-.*\.tgz$/.test(name))
    .sort()
    .at(-1)
  return packed === undefined ? undefined : join(dist, packed)
}

export function verificationCandidate(root: string): { path: string; sha256: string } {
  const input = process.env['FORGELOOP_CANDIDATE_TARBALL']?.trim()
  const dist = join(root, 'packages', 'forgeloop', 'dist')
  const path = isNonEmptyString(input) ? resolve(root, input) : packedCandidate(dist)
  if (path === undefined || !existsSync(path)) throw new Error('容器内没有可验证的候选 tarball')
  const sha256 = createHash('sha256').update(readFileSync(path)).digest('hex')
  const expected = process.env['FORGELOOP_CANDIDATE_SHA256']
  if (isNonEmptyString(expected) && expected !== sha256) {
    throw new Error('容器内候选 tarball 摘要与本轮输入不一致')
  }
  return { path, sha256 }
}
