import { isRecord } from './support/runtime.ts'
import { lookup } from 'node:dns/promises'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { indexContainerRuns } from './metrics-archive-import.ts'
import { launch } from './platform.ts'
import {
  paidBudget,
  checkBudget,
  reserveStart,
  runWithBudget,
  timeoutSeconds,
  type StartReceipt,
} from './verification-budget.ts'
import { modelProxyProbe } from './verification-model-probe.ts'
import { writeVerificationCredentials } from './verification-credentials.ts'
import {
  assertLocalDockerHost,
  isVerificationTarget,
  requireVerificationContainer,
  VERIFICATION_TARGETS,
  verificationContainerResourceArgs,
  verificationSettings,
  type VerificationSettings,
  type VerificationTarget,
} from './verification-container.ts'
import {
  BASE_DSH_VERSION,
  BASE_PNPM_VERSION,
  assertImagePin,
  candidateBuildArgs,
  loadImagePin,
  lockfileSha256,
} from './verification-image.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const DOCKERFILE = 'scripts/docker/verification/Dockerfile'
const REPORTS = '/opt/forgeloop/reports'
const GATEWAY_MODE = 'com.docker.network.bridge.gateway_mode_ipv4'
export function modelNetworkCreateArgs(name: string): string[] {
  return ['network', 'create', '--internal', '--opt', `${GATEWAY_MODE}=isolated`, name]
}

export function modelProxyConnectArgs(name: string, proxy: string): string[] {
  return ['network', 'connect', name, proxy]
}

function git(args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: ROOT, encoding: 'utf8' }).trim()
}

function dockerFile(): string {
  const configured = process.env['FORGELOOP_DOCKER_CLI']?.trim()
  if (configured !== undefined && configured !== '') return configured
  const brewDocker = '/opt/homebrew/bin/docker'
  return process.platform === 'darwin' && existsSync(brewDocker) ? brewDocker : 'docker'
}

export function explicitDockerSocket(raw: string | undefined): string | undefined {
  const value = raw?.trim() ?? ''
  if (value === '') return undefined
  if (!/^unix:\/\/\/[^\s]+$/u.test(value)) {
    throw new Error('FORGELOOP_VERIFY_DOCKER_SOCKET 必须是本地 unix socket')
  }
  return value
}

function dockerHost(file: string): string {
  const explicit = explicitDockerSocket(process.env['FORGELOOP_VERIFY_DOCKER_SOCKET'])
  if (explicit !== undefined) return explicit
  if (process.platform === 'darwin') {
    const configured = process.env['FORGELOOP_VERIFY_COLIMA_PROFILE']?.trim()
    const profile = configured === undefined || configured === '' ? 'forgeloop-verify' : configured
    if (!/^[a-z][a-z0-9-]*$/.test(profile)) throw new Error('Colima profile 名称无效')
    const socket = join(homedir(), '.colima', profile, 'docker.sock')
    if (!existsSync(socket)) {
      throw new Error(
        `Colima profile ${profile} 未启动，请先运行 colima start --profile ${profile}`,
      )
    }
    return `unix://${socket}`
  }
  const configuredHost = process.env['DOCKER_HOST']?.trim()
  if (configuredHost !== undefined && configuredHost !== '') return configuredHost
  return execFileSync(
    file,
    ['context', 'inspect', '--format', '{{(index .Endpoints "docker").Host}}'],
    { cwd: ROOT, encoding: 'utf8' },
  ).trim()
}

function dockerClient(config: string) {
  const file = dockerFile()
  const endpoint = dockerHost(file)
  assertLocalDockerHost(endpoint)
  const base = ['--config', config, '--host', endpoint]
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env['DOCKER_CONTEXT']
  delete env['DOCKER_HOST']

  function sync(
    args: readonly string[],
    extra: Record<string, string> = {},
    quiet = false,
  ): string {
    const command = launch(file, [...base, ...args])
    const result = spawnSync(command.file, [...command.args], {
      cwd: ROOT,
      env: { ...env, ...extra },
      encoding: 'utf8',
      ...(command.spawnOptions ?? {}),
    })
    if (result.error || result.status !== 0) {
      if (quiet) return ''
      throw new Error(
        `Docker ${args.slice(0, 2).join(' ')} 失败：${result.error?.message ?? result.stderr.trim()}`,
      )
    }
    return result.stdout.trim()
  }

  function attached(args: readonly string[], signal: AbortSignal): Promise<number> {
    const command = launch(file, [...base, ...args])
    return new Promise((done, fail) => {
      const child = spawn(command.file, [...command.args], {
        cwd: ROOT,
        env,
        stdio: 'inherit',
        signal,
        ...(command.spawnOptions ?? {}),
      })
      child.once('error', fail)
      child.once('close', (code) => {
        done(code ?? 1)
      })
    })
  }

  return { sync, attached }
}

type Docker = ReturnType<typeof dockerClient>

function fileMount(input: string, destination: string): string {
  return `type=bind,"source=${input.replaceAll('"', '""')}",target=${destination},readonly`
}

function stageInput(path: string, directory: string, name: string): string {
  const source = realpathSync(resolve(ROOT, path))
  if (!statSync(source).isFile()) throw new Error(`验证输入需要普通文件：${path}`)
  const target = join(directory, name)
  copyFileSync(source, target)
  return realpathSync(target)
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function snapshot(directory: string): string {
  const index = git(['ls-files', '--stage', '-z'])
  mkdirSync(directory)
  git(['checkout-index', '--all', `--prefix=${directory}${sep}`])
  if (git(['ls-files', '--stage', '-z']) !== index) {
    throw new Error('创建 Docker 构建快照时 Git 暂存索引发生变化，请重新运行验证')
  }
  if (!existsSync(join(directory, DOCKERFILE))) {
    throw new Error('Docker 验证从 Git 暂存索引构建，请先将 Dockerfile 和本次改动加入索引')
  }
  return createHash('sha256').update(index).digest('hex')
}

interface ModelNetworkRequest {
  readonly docker: Docker
  readonly name: string
  readonly proxy: string
  readonly image: string
  readonly hosts: readonly string[]
  readonly password: string
}

export async function pinnedUpstreams(
  hosts: readonly string[],
  resolveHost: (host: string) => Promise<string> = async (host) =>
    (await lookup(host, { family: 4, all: true })).map((entry) => entry.address).join('|'),
): Promise<string> {
  const entries: string[] = []
  for (const host of hosts) {
    try {
      const address = await resolveHost(host)
      if (address === '' || address === '0.0.0.0') throw new Error('模型域名没有有效 IPv4 地址')
      entries.push(`${host}=${address}`)
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
      const reason = code === '' ? (error instanceof Error ? error.message : '未知错误') : code
      throw new Error(`模型域名解析失败：${host}（${reason}）`)
    }
  }
  return entries.join(',')
}

interface ModelSetupRequest {
  readonly docker: Docker
  readonly name: string
  readonly proxy: string
  readonly image: string
  readonly hosts: readonly string[]
  readonly env: Record<string, string>
}

async function setupModelNetwork(request: ModelSetupRequest): Promise<string> {
  const { docker, name, proxy, image, hosts, env } = request
  const password = randomUUID()
  const model = await modelNetwork({ docker, name, proxy, image, hosts, password })
  env['HTTPS_PROXY'] = `http://forge:${password}@${proxy}:8123`
  env['HTTP_PROXY'] = env['HTTPS_PROXY']
  env['NO_PROXY'] = 'localhost,127.0.0.1,::1'
  env['NODE_USE_ENV_PROXY'] = '1'
  env['FORGELOOP_MODEL_HOSTS'] = hosts.join(',')
  env['FORGELOOP_MODEL_PINNED_UPSTREAM'] = model.upstreams
  return model.address
}

export function proxyAddress(output: string): string | undefined {
  const address = output.trim()
  const octets = address.split('.')
  if (octets.length !== 4) return undefined
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(address)) return undefined
  if (octets.some((octet) => Number(octet) > 255)) return undefined
  if (address === '0.0.0.0') return undefined
  return address
}

interface ModelNetwork {
  readonly address: string
  readonly upstreams: string
}

async function modelNetwork(request: ModelNetworkRequest): Promise<ModelNetwork> {
  const { docker, name, proxy, image, hosts, password } = request
  const upstreams = await pinnedUpstreams(hosts)
  docker.sync(modelNetworkCreateArgs(name))
  const isolation = docker.sync([
    'network',
    'inspect',
    '--format',
    `{{.Internal}} {{index .Options "${GATEWAY_MODE}"}} {{.EnableIPv6}}`,
    name,
  ])
  if (isolation !== 'true isolated false') {
    throw new Error('Docker 模型验收需要 IPv4 isolated 的内部网络，无法建立出站隔离')
  }
  docker.sync(
    [
      'create',
      '--name',
      proxy,
      '--network',
      'bridge',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--env',
      'FORGELOOP_MODEL_HOSTS',
      '--env',
      'FORGELOOP_MODEL_EXTRA_HOSTS',
      '--env',
      'FORGELOOP_MODEL_PROXY_PASSWORD',
      '--env',
      'FORGELOOP_MODEL_PINNED_UPSTREAM',
      '--entrypoint',
      'node',
      image,
      'scripts/ts/verification-model-egress.ts',
    ],
    {
      FORGELOOP_MODEL_HOSTS: hosts.join(','),
      FORGELOOP_MODEL_EXTRA_HOSTS: hosts.join(','),
      FORGELOOP_MODEL_PROXY_PASSWORD: password,
      FORGELOOP_MODEL_PINNED_UPSTREAM: upstreams,
    },
  )
  docker.sync(['start', proxy])
  docker.sync(modelProxyConnectArgs(name, proxy))
  const address = proxyAddress(
    docker.sync([
      'inspect',
      '--format',
      `{{with (index .NetworkSettings.Networks "${name}")}}{{.IPAddress}}{{end}}`,
      proxy,
    ]),
  )
  if (address === undefined) throw new Error('模型代理没有获得内部网络地址')
  const probe = modelProxyProbe(proxy)
  for (let retry = 0; retry < 20; retry += 1) {
    if (docker.sync(probe, {}, true) === 'ready') return { address, upstreams }
    await delay(250)
  }
  throw new Error('测试模型代理未就绪')
}

export function preflightGateNeeded(target: VerificationTarget): boolean {
  return VERIFICATION_TARGETS[target].model !== 'none' && target !== 'model-preflight'
}

function runScript(script: string, deadline: number | null): number {
  const left = deadline === null ? undefined : deadline - Date.now()
  if (left !== undefined && left <= 0) return 124
  const result = spawnSync(process.execPath, [`scripts/ts/${script}.ts`], {
    ...(left === undefined ? {} : { timeout: left, killSignal: 'SIGKILL' }),
    cwd: ROOT,
    stdio: 'inherit',
  })
  if (result.error) {
    if ('code' in result.error && result.error.code === 'ETIMEDOUT') return 124
    throw result.error
  }
  return result.status ?? 1
}

function inside(target: VerificationTarget): number {
  requireVerificationContainer()
  const scripts = VERIFICATION_TARGETS[target].scripts
  const deadline = preflightGateNeeded(target)
    ? Date.now() + timeoutSeconds(process.env) * 1000
    : null
  const runs: Array<{ script: string; exitCode: number }> = []
  mkdirSync(join(ROOT, 'reports'), { recursive: true })
  try {
    if (preflightGateNeeded(target)) {
      const gateCode = runScript('verification-preflight', deadline)
      runs.push({ script: 'verification-preflight', exitCode: gateCode })
      if (gateCode !== 0) return gateCode
    }
    const names = process.env['FORGELOOP_VERIFICATION_KEY_NAMES']
    if (target !== 'real-self-e2e' && names !== undefined && names !== '')
      process.env['FORGELOOP_VERIFICATION_CREDENTIALS'] = writeVerificationCredentials(
        mkdtempSync(join(tmpdir(), 'fl-keys-')),
        names.split(','),
        process.env,
      )
    for (const script of scripts) {
      const exitCode = runScript(script, deadline)
      runs.push({ script, exitCode })
      if (exitCode !== 0) return exitCode
    }
    return 0
  } finally {
    writeFileSync(
      join(ROOT, 'reports', 'scenario.json'),
      `${JSON.stringify({ target, runs }, null, 2)}\n`,
    )
  }
}

interface VerificationIdentity {
  readonly sourceSha256: string
  readonly image: string
  readonly baseImage: string
  candidateSha256: string
}

function prepareDockerClient(pending: string): Docker {
  const config = join(pending, 'docker-config')
  mkdirSync(config)
  writeFileSync(
    join(config, 'config.json'),
    JSON.stringify({
      cliPluginsExtraDirs: [
        '/opt/homebrew/lib/docker/cli-plugins',
        '/usr/local/lib/docker/cli-plugins',
      ],
    }),
  )
  return dockerClient(config)
}

function createPendingInput(): string {
  const stageRoot = join(ROOT, '.cache', 'docker-verification')
  mkdirSync(stageRoot, { recursive: true })
  return mkdtempSync(join(stageRoot, 'input-'))
}

interface AbortSetup {
  readonly control: AbortController
  readonly stop: () => void
}

function installAbortHandlers(): AbortSetup {
  const control = new AbortController()
  const stop = () => {
    control.abort()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return { control, stop }
}

interface ImageBuildRequest {
  readonly target: VerificationTarget
  readonly docker: Docker
  readonly context: string
  readonly imageId: string
  readonly signal: AbortSignal
}

export function verificationScenarioBuildArgs(target: VerificationTarget): string[] {
  return target === 'real-self-e2e' ? ['--build-arg', 'SELF_SOURCE=1'] : []
}

async function buildVerificationImage(request: ImageBuildRequest): Promise<VerificationIdentity> {
  const { docker, context, imageId, signal } = request
  try {
    const sourceSha256 = snapshot(context)
    const pin = loadImagePin(ROOT, context)
    const observedBase = docker.sync(['image', 'inspect', '--format', '{{.Id}}', pin.tag], {}, true)
    const readiness = baseImageReadinessIssue(pin.tag, observedBase)
    if (readiness !== null) throw new Error(readiness)
    assertImagePin(pin, {
      lockfileSha256: lockfileSha256(context),
      dshVersion: BASE_DSH_VERSION,
      pnpmVersion: BASE_PNPM_VERSION,
      observedImageId: observedBase,
    })
    const buildArgs = candidateBuildArgs(pin)
    const build = await docker.attached(
      [
        'build',
        '--file',
        join(context, DOCKERFILE),
        '--iidfile',
        imageId,
        ...verificationScenarioBuildArgs(request.target),
        ...buildArgs,
        '--label',
        'forgeloop.verification.candidate=1',
        context,
      ],
      signal,
    )
    if (build !== 0) throw new Error('验证镜像构建失败')
    const image = readFileSync(imageId, 'utf8').trim()
    if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw new Error('验证镜像没有有效摘要')
    return { sourceSha256, image, baseImage: pin.imageId, candidateSha256: '' }
  } finally {
    rmSync(context, { recursive: true, force: true })
  }
}

export function baseImageReadinessIssue(tag: string, observed: string): string | null {
  if (observed.trim() !== '') return null
  return `验证镜像 base 未就绪：${tag}；先运行 just verify-image-build（离线机器用 just verify-image-load <tar>）`
}

interface VerificationInputsRequest {
  readonly settings: VerificationSettings
  readonly pending: string
  readonly mountTargets: string[]
  readonly env: Record<string, string>
  readonly identity: VerificationIdentity
}

function stageVerificationInputs(request: VerificationInputsRequest): void {
  const { settings, pending, mountTargets, env, identity } = request
  const candidatePath = settings.candidate
  if (candidatePath !== undefined && candidatePath !== '') {
    const candidate = stageInput(candidatePath, pending, 'candidate.tgz')
    mountTargets.push('--mount', fileMount(candidate, '/tmp/verification-candidate.tgz'))
    env['FORGELOOP_CANDIDATE_TARBALL'] = '/tmp/verification-candidate.tgz'
    identity.candidateSha256 = sha256(candidate)
    env['FORGELOOP_CANDIDATE_SHA256'] = identity.candidateSha256
  }
  const patchPath = settings.modelPatch
  if (patchPath !== undefined && patchPath !== '') {
    const patch = stageInput(patchPath, pending, 'model.patch.yml')
    mountTargets.push('--mount', fileMount(patch, '/tmp/verification-model.patch.yml'))
    env['FORGELOOP_REAL_MODEL_PATCH'] = '/tmp/verification-model.patch.yml'
  }
  const names = Object.keys(settings.env).filter((name) => name.endsWith('_API_KEY'))
  if (names.length > 0) env['FORGELOOP_VERIFICATION_KEY_NAMES'] = names.join(',')
}

export interface DockerCommand {
  sync(args: readonly string[], extra?: Record<string, string>, quiet?: boolean): string
}

interface VerificationEvidenceRequest {
  readonly report: string
  readonly target: VerificationTarget
  readonly run: string
  readonly container?: string
  readonly network: string
  readonly identity: VerificationIdentity | null
  readonly exitCode: number
  readonly launched: boolean
  readonly docker: DockerCommand | undefined
  readonly usesModel: boolean
  readonly proxy: string
  readonly budget?: StartReceipt | undefined
  readonly modelPins?: string
}

function failedKinds(checks: readonly unknown[]): string[] {
  const failed: string[] = []
  for (const check of checks) {
    if (!isRecord(check)) continue
    if (check['ok'] !== false) continue
    if (typeof check['kind'] === 'string') failed.push(check['kind'])
  }
  return failed
}

function readPreflight(report: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(report, 'model-preflight.json'), 'utf8'))
    if (!isRecord(parsed)) return undefined
    const checks = Array.isArray(parsed['checks']) ? parsed['checks'] : []
    return {
      ok: parsed['ok'] === true,
      checked: checks.length,
      failed: failedKinds(checks),
    }
  } catch {
    return undefined
  }
}

export function recordVerificationEvidence(request: VerificationEvidenceRequest): void {
  const { report, target, run, network, identity, exitCode, launched, docker, usesModel, proxy } =
    request
  const container = request.container ?? run
  mkdirSync(report, { recursive: true })
  if (launched && docker) {
    docker.sync(['cp', `${container}:${REPORTS}/.`, report], {}, true)
    const containerLog = docker.sync(['logs', container], {}, true)
    if (containerLog !== '') writeFileSync(join(report, 'container.log'), containerLog)
  }
  if (usesModel && docker) {
    const proxyLog = docker.sync(['logs', proxy], {}, true)
    if (proxyLog) writeFileSync(join(report, 'model-proxy.log'), proxyLog)
  }
  const preflight = usesModel ? readPreflight(report) : undefined
  writeFileSync(
    join(report, 'container.json'),
    `${JSON.stringify(
      {
        target,
        run,
        ...(container === run ? {} : { container }),
        network,
        identity,
        exitCode,
        recordedAt: new Date().toISOString(),
        budget: request.budget,
        ...(request.modelPins === undefined || request.modelPins === ''
          ? {}
          : { modelPins: request.modelPins }),
        preflight,
      },
      null,
      2,
    )}\n`,
  )
  if (
    target === 'real-self-e2e' &&
    report === join(dirname(dirname(report)), 'docker-verification', run)
  ) {
    indexContainerRuns(dirname(dirname(report)), run)
  }
  console.log(`[docker-verify] 验收证据 ${report}`)
}

interface VerificationReleaseRequest {
  readonly docker: Docker | undefined
  readonly run: string
  readonly proxy: string
  readonly network: string
  readonly usesModel: boolean
  readonly pending: string
  readonly image?: string | undefined
}

export function releaseVerification(request: VerificationReleaseRequest): void {
  const { docker, run, proxy, network, usesModel, pending, image } = request
  docker?.sync(['rm', '--force', run], {}, true)
  if (usesModel) {
    docker?.sync(['rm', '--force', proxy], {}, true)
    docker?.sync(['network', 'rm', network], {}, true)
  }
  if (image !== undefined && image !== '') docker?.sync(['image', 'rm', image], {}, true)
  rmSync(pending, { recursive: true, force: true })
}

export function parseDiskAvailableBytes(output: string): number | null {
  for (const line of output.trim().split('\n')) {
    const columns = line.trim().split(/\s+/u)
    if (columns.length >= 4 && /^\d+$/u.test(columns[3] ?? '')) {
      return Number(columns[3]) * 1024
    }
  }
  return null
}

const MIN_VERIFICATION_DISK_BYTES = 3 * 1024 * 1024 * 1024

function assertVerificationDiskSpace(docker: Docker): void {
  const pin = loadImagePin()
  const output = docker.sync(
    ['run', '--rm', '--network', 'none', '--entrypoint', 'df', pin.imageId, '-Pk', '/'],
    {},
    true,
  )
  const available = parseDiskAvailableBytes(output)
  if (available === null) return
  if (available < MIN_VERIFICATION_DISK_BYTES) {
    throw new Error(
      `验证容器可用磁盘空间不足：${Math.floor(available / 1024 / 1024)} MiB，` +
        `要求至少 ${MIN_VERIFICATION_DISK_BYTES / 1024 / 1024} MiB；` +
        '请清理本工具的旧候选镜像（just verify-image-gc）或扩容 Colima 磁盘后重试',
    )
  }
}

const DEFAULT_VERIFICATION_PREFIX = 'forgeloop-verify'

export function verificationRunName(prefix: string | undefined): string {
  const configured = prefix?.trim() ?? ''
  const value = configured === '' ? DEFAULT_VERIFICATION_PREFIX : configured
  if (!/^[a-z][a-z0-9-]{0,40}$/u.test(value)) {
    throw new Error('FORGELOOP_VERIFICATION_RUN_PREFIX 必须是合法容器名前缀')
  }
  return value
}

export function verificationRunIdentity(target: VerificationTarget, prefix: string | undefined) {
  const id = randomUUID()
  const container = `${verificationRunName(prefix)}-${id}`
  const run = target === 'real-self-e2e' ? `${DEFAULT_VERIFICATION_PREFIX}-${id}` : container
  return { run, container }
}

function prepareRun(target: VerificationTarget) {
  const budget = paidBudget(target, process.env)
  const reports = join(
    dirname(git(['rev-parse', '--path-format=absolute', '--git-common-dir'])),
    'reports',
  )
  const ledger = join(reports, 'verification-budget')
  if (budget) checkBudget(ledger, budget)
  const settings = verificationSettings(target, process.env)
  const { run, container } = verificationRunIdentity(
    target,
    process.env['FORGELOOP_VERIFICATION_RUN_PREFIX'],
  )
  const proxy = `${container}-model`
  const usesModel = settings.modelHosts.length > 0
  const network = usesModel ? container : 'none'
  const report = join(reports, 'docker-verification', run)
  return { budget, ledger, settings, run, container, proxy, usesModel, network, report }
}

export function startVerificationContainer(
  client: Pick<Docker, 'attached' | 'sync'>,
  identity: { readonly container: string; readonly proxy: string },
  signal: AbortSignal,
  receipt?: StartReceipt,
) {
  const start = (current: AbortSignal) =>
    client.attached(['start', '--attach', identity.container], current)
  if (!receipt) return start(signal)
  return runWithBudget(receipt, signal, start, () => {
    client.sync(['kill', identity.proxy, identity.container], {}, true)
  })
}

async function verify(target: VerificationTarget): Promise<number> {
  const prepared = prepareRun(target)
  const { budget, ledger, settings, run, container, proxy, usesModel, network, report } = prepared
  const pending = createPendingInput()
  const { control, stop } = installAbortHandlers()
  let docker: Docker | undefined
  let launched = false
  let exitCode = 1
  let receipt: StartReceipt | undefined
  let identity: VerificationIdentity | null = null
  let modelPins = ''
  try {
    docker = prepareDockerClient(pending)
    if (docker.sync(['info', '--format', '{{.OSType}}']) !== 'linux') {
      throw new Error('ForgeLoop 验证镜像需要 Linux Docker 引擎')
    }
    assertVerificationDiskSpace(docker)
    const built = await buildVerificationImage({
      target,
      docker,
      context: join(tmpdir(), run),
      imageId: join(pending, 'image-id'),
      signal: control.signal,
    })
    identity = built

    const env = { ...settings.env }
    if (budget) env['FORGELOOP_VERIFY_TIMEOUT_SECONDS'] = String(budget.timeoutSeconds)
    const mountTargets: string[] = []
    stageVerificationInputs({ settings, pending, mountTargets, env, identity: built })
    const proxyAddressForRun = usesModel
      ? await setupModelNetwork({
          docker,
          name: network,
          proxy,
          image: built.image,
          hosts: settings.modelHosts,
          env,
        })
      : ''

    modelPins = env['FORGELOOP_MODEL_PINNED_UPSTREAM'] ?? ''
    docker.sync(
      [
        'create',
        '--name',
        container,
        '--network',
        network,
        ...(proxyAddressForRun === '' ? [] : ['--add-host', `${proxy}:${proxyAddressForRun}`]),
        '--init',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        ...verificationContainerResourceArgs(target),
        ...mountTargets,
        ...Object.keys(env).flatMap((key) => ['--env', key]),
        built.image,
        target,
      ],
      env,
    )
    launched = true
    if (
      docker.sync(['inspect', '--format', '{{.HostConfig.NetworkMode}}', container]) !== network
    ) {
      throw new Error('验证容器网络与本轮隔离要求不一致')
    }
    if (budget) {
      control.signal.throwIfAborted()
      receipt = reserveStart(ledger, budget, target, run)
    }
    exitCode = await startVerificationContainer(docker, prepared, control.signal, receipt)
    return exitCode
  } finally {
    try {
      recordVerificationEvidence({
        report,
        target,
        run,
        container,
        network,
        identity,
        exitCode,
        launched,
        docker,
        usesModel,
        proxy,
        modelPins,
        budget: receipt,
      })
    } finally {
      releaseVerification({
        docker,
        run: container,
        proxy,
        network,
        usesModel,
        pending,
        image: identity?.image,
      })
      process.removeListener('SIGINT', stop)
      process.removeListener('SIGTERM', stop)
    }
  }
}

const [mode, name] = process.argv.slice(2)
const target = mode === '--inside' ? name : mode
try {
  if (target === undefined || target === '' || !isVerificationTarget(target)) {
    throw new Error(
      `用法：node scripts/ts/docker-verify.ts <${Object.keys(VERIFICATION_TARGETS).join('|')}>`,
    )
  }
  process.exitCode = mode === '--inside' ? inside(target) : await verify(target)
} catch (error) {
  console.error(`[docker-verify] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}
