import { createHash } from 'node:crypto'
import { asRecord } from './domain/json.js'
import { BUSINESS_CONTEXT_DOC } from './domain/analysis.js'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { errorMessage } from './domain/errors.js'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { homedir } from 'node:os'
import { RuleViolationError } from './domain/errors.js'
import {
  assertLegacyRouteAllowed,
  assertSubagentModelSetting,
  parseSubagentModelSetting,
  type SubagentModelSetting,
} from './domain/subagent-models.js'
import {
  OPS_RESOURCE_KINDS,
  OPS_SEVERITIES,
  validateOpsCatalog,
  type OpsAction,
  type OpsActionParam,
  type OpsCatalog,
  type OpsCheck,
  type OpsResource,
  type OpsResourceKind,
  type OpsSeverity,
} from './domain/ops.js'
import {
  DEPLOYMENT_CAPABILITIES,
  DEPLOYMENT_TOOL_KINDS,
  type DeploymentCapability,
  type DeploymentDataScope,
  type DeploymentToolKind,
} from './domain/deployment.js'
import {
  DEFAULT_OPS_PROVIDER_IDS,
  describeOpsProviders,
  findOpsProvider,
} from './domain/ops-provider.js'

export interface AgentConfig {
  readonly provider: string
  readonly model: string
  /** 单个 Agent 回合的上限；-1 表示不限（页面显示 MAX）。 */
  readonly timeoutSeconds: number
  /** 长任务的硬上限；任务包 limit_seconds 只能在此范围内放宽；-1 表示不限。 */
  readonly maxTurnSeconds?: number
  /** 回合连续无新进展的上限；超时取消；-1 表示不启用看门狗。 */
  readonly idleTimeoutSeconds?: number
  /** 单个回合的工具调用上限；超过即取消；-1 表示不限。 */
  readonly maxToolCallsPerTurn?: number
  /** 子 Agent 模型选择；未配置时保持关闭并只继承父会话。 */
  readonly subagentModels: SubagentModelSetting
}

export interface RawAgentConfig {
  provider?: string
  model?: string
  timeoutSeconds?: number
  maxTurnSeconds?: number
  idleTimeoutSeconds?: number
  maxToolCallsPerTurn?: number
  subagentModels?: unknown
}

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** 插件运行日志：JSON Lines，按天轮转，历史文件压缩为 .log.gz。 */
export interface LoggingConfig {
  readonly level: LogLevel
  /** 单个文件上限（字节）；0 表示不按大小轮转（仍按天）。 */
  readonly maxBytes: number
  /** 压缩文件保留天数；超期删除。 */
  readonly retentionDays: number
}

export interface RawLoggingConfig {
  level?: string
  maxBytes?: number
  retentionDays?: number
}

export interface OpsMonitorProcess {
  readonly id: string
  /** 进程归属的登记资源；监控问题只能落在已登记资源上。 */
  readonly resourceId: string
  /** `ps` 命令行中的子串匹配，大小写不敏感。 */
  readonly match: string
}

export interface OpsMonitorLatency {
  readonly id: string
  readonly resourceId: string
  readonly url: string
  readonly timeoutSeconds: number
}

export interface OpsMonitorLog {
  readonly id: string
  readonly resourceId: string
  /** 项目内相对路径或绝对路径；只读取尾部固定字节数。 */
  readonly path: string
  /** 逐行匹配的错误正则；匹配数进入监控快照。 */
  readonly errorPattern: string
}

export interface OpsMonitorAlertFile {
  readonly id: string
  /** JSON 数组文件：每条告警包含 severity、summary、at、resourceId。 */
  readonly path: string
}

/** 外部心跳：每轮扫描后上报一次“仍然活着”，供死信服务判断监控是否停摆。 */
export interface OpsMonitorHeartbeat {
  /** 为空表示不上报。 */
  readonly url: string
  readonly method: 'GET' | 'POST'
  readonly timeoutSeconds: number
}

export interface OpsMonitorConfig {
  readonly enabled: boolean
  readonly intervalSeconds: number
  readonly logLines: number
  /** 产生快照的提供方；当前只登记自研采集器，外部工具接入前不允许配置。 */
  readonly providers: readonly string[]
  readonly processes: readonly OpsMonitorProcess[]
  readonly latency: readonly OpsMonitorLatency[]
  readonly logs: readonly OpsMonitorLog[]
  readonly alertFiles: readonly OpsMonitorAlertFile[]
  readonly heartbeat: OpsMonitorHeartbeat
}

/** 外部告警：只发送到所有者登记的 webhook；为空表示不发。 */
export interface OpsAlertConfig {
  readonly webhook: string
  readonly timeoutSeconds: number
}

export interface DeploymentToolConfig {
  readonly id: string
  readonly kind: DeploymentToolKind
  /** 绝对路径；realpath 必须位于 toolRoot 内。 */
  readonly path: string
  readonly capabilities: readonly DeploymentCapability[]
  readonly timeoutSeconds: number
  /** 允许传给工具的环境变量名；值从宿主环境读取。 */
  readonly env: readonly string[]
}

export interface DeploymentTargetConfig {
  readonly id: string
  readonly toolId: string
  /** 可选默认需求；空串表示每次部署必须由 intent 显式指定需求。 */
  readonly requirementId: string
  /** 目标参数（profile/namespace/unit 等）；语义由工具负责。 */
  readonly params: Readonly<Record<string, string>>
  readonly data: DeploymentDataScope
  readonly approval: 'owner' | 'auto'
  /** 新需求受控提交后由协调器自动构建并向该目标提议部署；apply 仍按 approval 决定。 */
  readonly autoDeliver: boolean
  readonly rollback: { readonly keep: number }
}

export interface DeploymentRetentionConfig {
  readonly days: number
  readonly compressEveryDays: number
  readonly maxBytes: number
}

export interface DeploymentAlertConfig {
  readonly webhook: string
  readonly timeoutSeconds: number
}

export interface DeploymentsConfig {
  readonly enabled: boolean
  readonly toolRoot: string
  readonly verifyTimeoutSeconds: number
  readonly alerts: DeploymentAlertConfig
  readonly retention: DeploymentRetentionConfig
  readonly tools: readonly DeploymentToolConfig[]
  readonly targets: readonly DeploymentTargetConfig[]
}

export interface OpsArtifactLog {
  readonly id: string
  /** 绝对路径或项目内相对路径；`~` 在装载期展开。 */
  readonly path: string
  /** 可选错误正则；配置后运行状态里统计匹配行数，不配置为 null。 */
  readonly errorPattern: string
}

/**
 * 研发制品：部署进某个 DSH profile 的产物。
 * profile 为空表示只登记日志、不读运行身份；两者至少要有一个。
 */
export interface OpsArtifact {
  readonly id: string
  readonly label: string
  /** 已部署产物所在 profile 的目录名；空字符串表示不关联运行实例。 */
  readonly profile: string
  /** profile 下 node_modules 里的包名；默认 ForgeLoop 自身制品，其他项目显式配置。 */
  readonly package: string
  /** 运行身份比对用的入口文件（相对安装根）；空数组表示不做文件摘要比对。 */
  readonly entryFiles: readonly string[]
  readonly logs: readonly OpsArtifactLog[]
}

export interface OpsConfig extends OpsCatalog {
  readonly enabled: boolean
  /** 巡检周期；到期的检查在协调器持有单消费者锁时运行。 */
  readonly intervalSeconds: number
  readonly monitor: OpsMonitorConfig
  readonly alerts: OpsAlertConfig
  /** 运维可按需读取的研发制品；工具只能读取这里登记的内容。 */
  readonly artifacts: readonly OpsArtifact[]
}

export interface RawOpsResource {
  id?: string
  kind?: string
  label?: string
}

export interface RawOpsCheck {
  id?: string
  resourceId?: string
  command?: string[]
  timeoutSeconds?: number
  severity?: string
}

export interface RawOpsActionParam {
  name?: string
  values?: string[]
}

export interface RawOpsAction {
  id?: string
  resourceId?: string
  command?: string[]
  params?: RawOpsActionParam[]
  timeoutSeconds?: number
  auto?: boolean
  verifyCheckId?: string
}

export interface RawOpsMonitorProcess {
  id?: string
  resourceId?: string
  match?: string
}

export interface RawOpsMonitorLatency {
  id?: string
  resourceId?: string
  url?: string
  timeoutSeconds?: number
}

export interface RawOpsMonitorLog {
  id?: string
  resourceId?: string
  path?: string
  errorPattern?: string
}

export interface RawOpsMonitorAlertFile {
  id?: string
  path?: string
}

export interface RawOpsMonitorHeartbeat {
  url?: string
  method?: string
  timeoutSeconds?: number
}

export interface RawOpsMonitorConfig {
  enabled?: boolean
  intervalSeconds?: number
  logLines?: number
  providers?: string[]
  processes?: RawOpsMonitorProcess[]
  latency?: RawOpsMonitorLatency[]
  logs?: RawOpsMonitorLog[]
  alertFiles?: RawOpsMonitorAlertFile[]
  heartbeat?: RawOpsMonitorHeartbeat
}

export interface RawOpsAlertConfig {
  webhook?: string
  timeoutSeconds?: number
}

export interface RawOpsArtifactLog {
  id?: string
  path?: string
  errorPattern?: string
}

export interface RawOpsArtifact {
  id?: string
  label?: string
  profile?: string
  package?: string
  entryFiles?: string[]
  logs?: RawOpsArtifactLog[]
}

export interface RawOpsConfig {
  enabled?: boolean
  intervalSeconds?: number
  resources?: RawOpsResource[]
  checks?: RawOpsCheck[]
  actions?: RawOpsAction[]
  monitor?: RawOpsMonitorConfig
  alerts?: RawOpsAlertConfig
  artifacts?: RawOpsArtifact[]
}

export interface RawDeploymentTool {
  id?: string
  kind?: string
  path?: string
  capabilities?: string[]
  timeoutSeconds?: number
  env?: string[]
}

export interface RawDeploymentData {
  volumes?: string[]
  migrations?: string[]
}

export interface RawDeploymentTarget {
  id?: string
  toolId?: string
  requirementId?: string
  autoDeliver?: boolean
  params?: Record<string, unknown>
  data?: RawDeploymentData
  approval?: string
  rollback?: { keep?: number }
}

export interface RawDeploymentsConfig {
  enabled?: boolean
  toolRoot?: string
  verifyTimeoutSeconds?: number
  alerts?: { webhook?: string; timeoutSeconds?: number }
  retention?: { days?: number; compressEveryDays?: number; maxBytes?: number }
  tools?: RawDeploymentTool[]
  targets?: RawDeploymentTarget[]
}

export interface AutonomyConfig {
  /** 系统准入总开关；关闭后可信需求也只停在待处理。 */
  readonly enabled: boolean
  /** 是否允许系统准入后整合并提交代码；发布/部署另有授权。 */
  readonly allowCodeCommit: boolean
  readonly trustedSources: readonly string[]
  /** 放开来源限制：任何非空来源都可以进入系统准入；来源仍完整记录在案。 */
  readonly allowAnySource: boolean
  /** 是否要求提交者与配置所有者一致；false 时运维/工具提交也可进入。 */
  readonly requireOwner: boolean
  /** 提交前在真实项目中执行的检查 argv；为空表示不做额外提交检查。 */
  readonly commitCheckCommand: readonly string[]
}

export interface RawAutonomyConfig {
  enabled?: boolean
  allowCodeCommit?: boolean
  trustedSources?: string[]
  allowAnySource?: boolean
  requireOwner?: boolean
  commitCheckCommand?: string[]
}

export interface CiConfig {
  readonly enabled: boolean
  readonly repo: string
  readonly requiredChecks: readonly string[]
  readonly timeoutSeconds: number
  readonly pollSeconds: number
}

export interface RawCiConfig {
  enabled?: boolean
  repo?: string
  requiredChecks?: string[]
  timeoutSeconds?: number
  pollSeconds?: number
}

function parseCiConfig(raw: RawCiConfig | undefined): CiConfig {
  const source = raw ?? {}
  const repo = textOr(source.repo, '').trim()
  const requiredChecks = stringList(source.requiredChecks, 'ci.requiredChecks', [])
  const enabled = source.enabled === true
  if (enabled && (repo === '' || requiredChecks.length === 0)) {
    throw new RuleViolationError(
      '配置 ci.enabled=true 时必须提供 ci.repo（owner/name）与至少一项 ci.requiredChecks',
    )
  }
  return {
    enabled,
    repo,
    requiredChecks,
    timeoutSeconds: positiveInteger(source.timeoutSeconds, 'ci.timeoutSeconds', 900),
    pollSeconds: positiveInteger(source.pollSeconds, 'ci.pollSeconds', 15),
  }
}

interface RawArchitectureGovernance {
  readonly checkerPath: string
  readonly policySha256: string
  readonly checkerSha256: string
}

interface ArchitectureGovernance extends RawArchitectureGovernance {
  readonly policyText: string
}

function parseArchitectureGovernance(
  raw: RawArchitectureGovernance,
  projectPath: string,
): ArchitectureGovernance {
  const checkerPath = requiredText(raw.checkerPath, 'architectureGovernance.checkerPath')
  if (!isAbsolute(checkerPath)) {
    throw new RuleViolationError('架构检查器必须是项目外受控脚本的绝对路径')
  }
  const resolvedChecker = realpathSync(checkerPath)
  if (!statSync(resolvedChecker).isFile() || isInside(realpathSync(projectPath), resolvedChecker)) {
    throw new RuleViolationError('架构检查器必须位于受管项目之外')
  }
  const policySha256 = requiredText(raw.policySha256, 'architectureGovernance.policySha256')
  const checkerSha256 = requiredText(raw.checkerSha256, 'architectureGovernance.checkerSha256')
  if (![policySha256, checkerSha256].every((value) => /^[a-f0-9]{64}$/.test(value))) {
    throw new RuleViolationError('架构规则和检查器必须绑定 SHA-256')
  }
  const policyPath = realpathSync(
    resolve(dirname(resolvedChecker), '../../contracts/architecture.json'),
  )
  if (isInside(realpathSync(projectPath), policyPath)) {
    throw new RuleViolationError('生效架构规则必须位于受管项目之外')
  }
  const policyText = readFileSync(policyPath, 'utf8')
  if (createHash('sha256').update(policyText).digest('hex') !== policySha256) {
    throw new RuleViolationError('生效架构规则摘要与配置不符')
  }
  return { checkerPath: resolvedChecker, policySha256, checkerSha256, policyText }
}

export interface ForgeLoopConfig {
  readonly architectureGovernance?: ArchitectureGovernance
  readonly recordsRoot: string
  readonly project: string
  readonly projectPath: string
  readonly activeRoots?: readonly string[] | undefined
  readonly owner: string
  readonly pollSeconds: number
  readonly autoAdvance: boolean
  /** 自动推进时是否在分析成功后自动触发需求评审；默认开启。 */
  readonly autoReview: boolean
  readonly agent: AgentConfig
  /** 正式测试命令的超时；-1 表示不限。 */
  readonly formalTestTimeoutSeconds: number
  /** 研发自验通过后、候选形成前运行的确定性预检命令；空数组表示不预检。 */
  readonly devPrecheckCommand: readonly string[]
  /** 同一任务的研发尝试次数；-1 表示不限。 */
  readonly maxTaskAttempts: number
  /** 每次授权可用的失败轮次；-1 表示不限（仍逐轮记录）。 */
  readonly failureRoundsPerGrant: number
  /** 单次推进内的验证重试次数；-1 表示不限。 */
  readonly maxVerificationAttempts: number
  readonly worktreePrepareCommand: readonly string[]
  readonly candidateBuildCommand: readonly string[]
  readonly candidatePackageCommand: readonly string[]
  readonly candidateArtifactPath: string
  /** 改写候选版本号的文件（项目内相对路径）；空字符串表示不改写版本号。 */
  readonly candidateVersionFile: string
  /** 业务背景文档路径（项目内相对路径）；默认沿用 ForgeLoop 自身布局，可被项目级配置覆盖。 */
  readonly businessContextDoc: string
  /** 前端入口文件（项目内相对路径），用于源码摘要比对；空字符串表示不比对。 */
  readonly clientEntryFile: string
  /** 是否允许计划里出现尚不存在的 packages/<name> 包；默认 false（只改已存在的包）。 */
  readonly allowNewPackages: boolean
  /** 规划提示词里的“已知工程事实”条目；空数组表示使用内置默认。 */
  readonly engineeringFacts: readonly string[]
  /** 项目级可靠性质量快照路径（项目内相对路径）；默认 `reports/reliability/latest.json`。 */
  readonly reliabilitySnapshot: string
  readonly dshProfilesRoot: string
  readonly autonomy: AutonomyConfig
  readonly ops: OpsConfig
  readonly deployments: DeploymentsConfig
  readonly ci: CiConfig
  readonly logging: LoggingConfig
}

export interface RawConfig {
  architectureGovernance?: RawArchitectureGovernance
  recordsRoot?: string
  project?: string
  projectPath?: string
  activeRoots?: string[]
  owner?: string
  pollSeconds?: number
  autoAdvance?: boolean
  autoReview?: boolean
  agent?: RawAgentConfig
  formalTestTimeoutSeconds?: number
  devPrecheckCommand?: string[]
  maxTaskAttempts?: number
  failureRoundsPerGrant?: number
  maxVerificationAttempts?: number
  worktreePrepareCommand?: string[]
  candidateBuildCommand?: string[]
  candidatePackageCommand?: string[]
  candidateArtifactPath?: string
  candidateVersionFile?: string
  businessContextDoc?: string
  clientEntryFile?: string
  allowNewPackages?: boolean
  engineeringFacts?: string[]
  reliabilitySnapshot?: string
  dshProfilesRoot?: string
  autonomy?: RawAutonomyConfig
  ops?: RawOpsConfig
  deployments?: RawDeploymentsConfig
  ci?: RawCiConfig
  logging?: RawLoggingConfig
}

export function defaultConfigPath(): string {
  return join(homedir(), '.forgeloop', 'config.json')
}

function configPathFromEnv(): string {
  const fromEnv = process.env['FORGELOOP_CONFIG']?.trim()
  return fromEnv === undefined || fromEnv === '' ? defaultConfigPath() : fromEnv
}

function hasText(value: string | undefined): boolean {
  return value !== undefined && value !== ''
}

export function loadConfigFile(path = configPathFromEnv()): RawConfig {
  if (!existsSync(path)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new RuleViolationError(`ForgeLoop 配置文件不是合法 JSON：${path}：${errorMessage(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RuleViolationError(`ForgeLoop 配置文件必须是 JSON 对象：${path}`)
  }
  return parsed
}

export function mergeConfig(base: RawConfig, file: RawConfig): RawConfig {
  // agent 的字段来自两个独立来源：宿主装载的插件配置给 provider/model，项目配置文件给
  // timeoutSeconds 等运行参数。整块覆盖会让后者把前者抹成空串，模型选择随之丢失。
  const agent = base.agent === undefined ? file.agent : { ...base.agent, ...file.agent }
  return { ...base, ...file, ...(agent === undefined ? {} : { agent }) }
}

export const PROJECT_PROFILE_FILE = '.forgeloop.json'

export const PROJECT_PROFILE_KEYS = [
  'activeRoots',
  'devPrecheckCommand',
  'candidateBuildCommand',
  'candidatePackageCommand',
  'candidateArtifactPath',
  'candidateVersionFile',
  'businessContextDoc',
  'clientEntryFile',
  'allowNewPackages',
  'engineeringFacts',
  'worktreePrepareCommand',
  'formalTestTimeoutSeconds',
  'maxTaskAttempts',
  'autonomy',
  'deployments',
  'ops',
  'reliabilitySnapshot',
] as const

export type ProjectProfileKey = (typeof PROJECT_PROFILE_KEYS)[number]

export function projectProfilePath(projectPath: string): string {
  return join(projectPath, PROJECT_PROFILE_FILE)
}

export function loadProjectProfile(projectPath: string): RawConfig {
  const path = projectProfilePath(projectPath)
  if (!existsSync(path)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new RuleViolationError(`项目配置文件不是合法 JSON：${path}：${errorMessage(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RuleViolationError(`项目配置文件必须是 JSON 对象：${path}`)
  }
  const allowed = new Set<string>(PROJECT_PROFILE_KEYS)
  const unknown = Object.keys(parsed).filter((key) => !allowed.has(key))
  if (unknown.length > 0) {
    throw new RuleViolationError(
      `项目配置文件 ${path} 不支持键 ${unknown.join('、')}；只允许 ${PROJECT_PROFILE_KEYS.join('、')}`,
    )
  }
  return parsed
}

export function applyProjectProfile(base: RawConfig, profile: RawConfig): RawConfig {
  if (Object.keys(profile).length === 0) return base
  return {
    ...base,
    ...profile,
    ...(profile.autonomy ? { autonomy: { ...base.autonomy, ...profile.autonomy } } : {}),
    ...(profile.deployments
      ? { deployments: { ...base.deployments, ...profile.deployments } }
      : {}),
    ...(profile.ops ? { ops: { ...base.ops, ...profile.ops } } : {}),
  }
}

export function loadConfigOrThrow(base: RawConfig = {}, path = configPathFromEnv()): RawConfig {
  // 只有宿主没有配置时才读取独立文件，避免测试被本机配置污染。
  if (hasText(base.recordsRoot) || hasText(base.projectPath)) return base
  const file = loadConfigFile(path)
  if (Object.keys(file).length === 0) {
    throw new RuleViolationError(
      `ForgeLoop 配置缺失：请写入 ${path}（或用 FORGELOOP_CONFIG 指定路径），不要依赖默认目录`,
    )
  }
  return mergeConfig(base, file)
}

function positiveNumber(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RuleViolationError(`配置 ${field} 必须是正数，实际 ${JSON.stringify(value)}`)
  }
  return value
}

function positiveInteger(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new RuleViolationError(`配置 ${field} 必须是正整数，实际 ${JSON.stringify(value)}`)
  }
  return value
}

function limitNumber(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || (value !== -1 && value <= 0)) {
    throw new RuleViolationError(
      `配置 ${field} 必须为 -1 或正数（-1 表示不限），实际 ${JSON.stringify(value)}`,
    )
  }
  return value
}

function limitInteger(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || (value !== -1 && value <= 0)) {
    throw new RuleViolationError(
      `配置 ${field} 必须为 -1 或正整数（-1 表示不限），实际 ${JSON.stringify(value)}`,
    )
  }
  return value
}

function stringList(value: unknown, field: string, fallback: readonly string[]): readonly string[] {
  if (value === undefined) return fallback
  if (
    !Array.isArray(value) ||
    !value.every((item): item is string => typeof item === 'string' && item.trim() !== '')
  ) {
    throw new RuleViolationError(`配置 ${field} 必须是字符串数组`)
  }
  return value
}

function booleanValue(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new RuleViolationError(`配置 ${field} 必须是布尔值`)
  return value
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new RuleViolationError(`配置 ${field} 必须是非空字符串`)
  }
  return value.trim()
}

function objectList(value: unknown, field: string): Array<Record<string, unknown>> {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new RuleViolationError(`配置 ${field} 必须是数组`)
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new RuleViolationError(`配置 ${field}[${index}] 必须是对象`)
    }
    return asRecord(item) ?? {}
  })
}

function parseAutonomyConfig(raw: RawAutonomyConfig | undefined): AutonomyConfig {
  const source = raw ?? {}
  const trustedSources = stringList(source.trustedSources, 'autonomy.trustedSources', [
    'dsh-session:',
  ])
  if (trustedSources.length === 0) {
    throw new RuleViolationError(
      '配置 autonomy.trustedSources 不能为空；关闭准入请用 enabled=false',
    )
  }
  const commitCheckCommand = stringList(
    source.commitCheckCommand,
    'autonomy.commitCheckCommand',
    [],
  )
  return {
    enabled: booleanValue(source.enabled, 'autonomy.enabled', true),
    allowCodeCommit: booleanValue(source.allowCodeCommit, 'autonomy.allowCodeCommit', true),
    trustedSources,
    allowAnySource: booleanValue(source.allowAnySource, 'autonomy.allowAnySource', true),
    requireOwner: booleanValue(source.requireOwner, 'autonomy.requireOwner', false),
    commitCheckCommand,
  }
}

function assertHttpUrl(value: string, field: string): void {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new RuleViolationError(`配置 ${field} 必须是合法的 http(s) URL`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RuleViolationError(`配置 ${field} 只接受 http(s) URL`)
  }
}

function monitorId(seen: Set<string>, value: unknown, field: string): string {
  const id = requiredText(value, field)
  if (seen.has(id)) throw new RuleViolationError(`配置 ${field} 重复：${id}`)
  seen.add(id)
  return id
}

function knownResource(ids: ReadonlySet<string>, value: unknown, field: string): string {
  const resourceId = requiredText(value, field)
  if (!ids.has(resourceId)) {
    throw new RuleViolationError(`配置 ${field} 引用了未登记的资源：${resourceId}`)
  }
  return resourceId
}

function parseMonitorProcesses(
  items: RawOpsMonitorProcess[] | undefined,
  ids: ReadonlySet<string>,
  seen: Set<string>,
): OpsMonitorProcess[] {
  return objectList(items, 'ops.monitor.processes').map((item, index) => {
    const field = `ops.monitor.processes[${index}]`
    const match = requiredText(item['match'], `${field}.match`)
    if (match.length > 200) {
      throw new RuleViolationError(`配置 ${field}.match 超过 200 字符上限`)
    }
    return {
      id: monitorId(seen, item['id'], `${field}.id`),
      resourceId: knownResource(ids, item['resourceId'], `${field}.resourceId`),
      match,
    }
  })
}

function parseMonitorLatency(
  items: RawOpsMonitorLatency[] | undefined,
  ids: ReadonlySet<string>,
  seen: Set<string>,
): OpsMonitorLatency[] {
  return objectList(items, 'ops.monitor.latency').map((item, index) => {
    const field = `ops.monitor.latency[${index}]`
    const url = requiredText(item['url'], `${field}.url`)
    assertHttpUrl(url, `${field}.url`)
    const timeoutSeconds = positiveNumber(item['timeoutSeconds'], `${field}.timeoutSeconds`, 5)
    if (timeoutSeconds > 60) {
      throw new RuleViolationError(`配置 ${field}.timeoutSeconds 不能大于 60 秒`)
    }
    return {
      id: monitorId(seen, item['id'], `${field}.id`),
      resourceId: knownResource(ids, item['resourceId'], `${field}.resourceId`),
      url,
      timeoutSeconds,
    }
  })
}

function parseMonitorLogs(
  items: RawOpsMonitorLog[] | undefined,
  ids: ReadonlySet<string>,
  seen: Set<string>,
): OpsMonitorLog[] {
  return objectList(items, 'ops.monitor.logs').map((item, index) => {
    const field = `ops.monitor.logs[${index}]`
    const errorPattern = requiredText(item['errorPattern'], `${field}.errorPattern`)
    try {
      new RegExp(errorPattern)
    } catch (error) {
      throw new RuleViolationError(
        `配置 ${field}.errorPattern 不是合法正则：${errorMessage(error)}`,
      )
    }
    return {
      id: monitorId(seen, item['id'], `${field}.id`),
      resourceId: knownResource(ids, item['resourceId'], `${field}.resourceId`),
      path: requiredText(item['path'], `${field}.path`),
      errorPattern,
    }
  })
}

function parseMonitorAlertFiles(
  items: RawOpsMonitorAlertFile[] | undefined,
  seen: Set<string>,
): OpsMonitorAlertFile[] {
  return objectList(items, 'ops.monitor.alertFiles').map((item, index) => {
    const field = `ops.monitor.alertFiles[${index}]`
    return {
      id: monitorId(seen, item['id'], `${field}.id`),
      path: requiredText(item['path'], `${field}.path`),
    }
  })
}

function parseMonitorProviders(value: unknown): string[] {
  if (value === undefined) return [...DEFAULT_OPS_PROVIDER_IDS]
  if (!Array.isArray(value)) {
    throw new RuleViolationError('配置 ops.monitor.providers 必须是字符串数组')
  }
  if (value.length === 0) {
    throw new RuleViolationError('配置 ops.monitor.providers 至少需要一个监控提供方')
  }
  const seen = new Set<string>()
  return value.map((item, index) => {
    const field = `ops.monitor.providers[${index}]`
    const id = requiredText(item, field)
    if (seen.has(id)) throw new RuleViolationError(`配置 ${field} 重复：${id}`)
    seen.add(id)
    if (!findOpsProvider(id)) {
      throw new RuleViolationError(
        `配置 ${field} 引用了未登记的监控提供方：${id}（当前只登记 ${describeOpsProviders()}）`,
      )
    }
    return id
  })
}

const HEARTBEAT_METHODS = ['GET', 'POST'] as const

function parseMonitorHeartbeat(raw: RawOpsMonitorHeartbeat | undefined): OpsMonitorHeartbeat {
  const source = raw ?? {}
  if (source.url !== undefined && typeof source.url !== 'string') {
    throw new RuleViolationError('配置 ops.monitor.heartbeat.url 必须是字符串')
  }
  const url = typeof source.url === 'string' ? source.url.trim() : ''
  if (url) assertHttpUrl(url, 'ops.monitor.heartbeat.url')
  const rawMethod = typeof source.method === 'string' ? source.method.trim().toUpperCase() : ''
  const method = rawMethod === '' ? 'GET' : rawMethod
  if (method !== 'GET' && method !== 'POST') {
    throw new RuleViolationError(
      `配置 ops.monitor.heartbeat.method 只能是 ${HEARTBEAT_METHODS.join(' 或 ')}`,
    )
  }
  const timeoutSeconds = positiveNumber(
    source.timeoutSeconds,
    'ops.monitor.heartbeat.timeoutSeconds',
    5,
  )
  if (timeoutSeconds > 30) {
    throw new RuleViolationError('配置 ops.monitor.heartbeat.timeoutSeconds 不能大于 30 秒')
  }
  return { url, method, timeoutSeconds }
}

function parseMonitorConfig(
  raw: RawOpsMonitorConfig | undefined,
  resources: readonly OpsResource[],
): OpsMonitorConfig {
  const source = raw ?? {}
  const intervalSeconds = positiveNumber(source.intervalSeconds, 'ops.monitor.intervalSeconds', 300)
  if (intervalSeconds < 30) {
    throw new RuleViolationError('配置 ops.monitor.intervalSeconds 不能小于 30 秒')
  }
  const logLines = positiveInteger(source.logLines, 'ops.monitor.logLines', 80)
  if (logLines > 500) throw new RuleViolationError('配置 ops.monitor.logLines 不能大于 500')
  const ids = new Set(resources.map((resource) => resource.id))
  const seen = new Set<string>()
  return {
    enabled: booleanValue(source.enabled, 'ops.monitor.enabled', false),
    intervalSeconds,
    logLines,
    providers: parseMonitorProviders(source.providers),
    processes: parseMonitorProcesses(source.processes, ids, seen),
    latency: parseMonitorLatency(source.latency, ids, seen),
    logs: parseMonitorLogs(source.logs, ids, seen),
    alertFiles: parseMonitorAlertFiles(source.alertFiles, seen),
    heartbeat: parseMonitorHeartbeat(source.heartbeat),
  }
}

function parseAlertConfig(raw: RawOpsAlertConfig | undefined): OpsAlertConfig {
  const source = raw ?? {}
  if (source.webhook !== undefined && typeof source.webhook !== 'string') {
    throw new RuleViolationError('配置 ops.alerts.webhook 必须是字符串')
  }
  const webhook = typeof source.webhook === 'string' ? source.webhook.trim() : ''
  if (webhook) assertHttpUrl(webhook, 'ops.alerts.webhook')
  const timeoutSeconds = positiveNumber(source.timeoutSeconds, 'ops.alerts.timeoutSeconds', 10)
  if (timeoutSeconds > 60) {
    throw new RuleViolationError('配置 ops.alerts.timeoutSeconds 不能大于 60 秒')
  }
  return { webhook, timeoutSeconds }
}

const MAX_DEPLOYMENT_TOOLS = 20
const MAX_DEPLOYMENT_TARGETS = 50
const MAX_DEPLOYMENT_PARAMS = 20
const DEFAULT_DEPLOYMENT_MAX_BYTES = 10 * 1024 * 1024 * 1024
const DEPLOYMENT_TOOL_TIMEOUT_LIMIT = 3600
const DEPLOYMENT_VERIFY_TIMEOUT_LIMIT = 86_400
const DEPLOYMENT_TOOL_KIND_BY_NAME: Record<string, DeploymentToolKind> = Object.fromEntries(
  DEPLOYMENT_TOOL_KINDS.map((kind) => [kind, kind]),
)
const DEPLOYMENT_CAPABILITY_BY_NAME: Record<string, DeploymentCapability> = Object.fromEntries(
  DEPLOYMENT_CAPABILITIES.map((capability) => [capability, capability]),
)

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function deploymentToolRootOf(value: unknown, deploymentRoot: string): string {
  const text = typeof value === 'string' && value.trim() ? value.trim() : 'tools'
  const root = resolve(deploymentRoot, expandHome(text))
  if (!isInside(resolve(deploymentRoot), root)) {
    throw new RuleViolationError('配置 deployments.toolRoot 必须是部署目录的子目录')
  }
  return root
}

function deploymentPathVerified(path: string, toolRoot: string, field: string): string {
  if (!isAbsolute(path)) {
    throw new RuleViolationError(`配置 ${field} 必须是绝对路径`)
  }
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new RuleViolationError(`配置 ${field} 指向的脚本不存在：${path}`)
  }
  if (!isInside(resolve(toolRoot), resolve(path))) {
    throw new RuleViolationError(`配置 ${field} 必须位于 deployments.toolRoot 内`)
  }
  let realRoot: string
  let realFile: string
  try {
    realRoot = realpathSync(toolRoot)
    realFile = realpathSync(path)
  } catch (error) {
    throw new RuleViolationError(`配置 ${field} 无法解析真实路径：${errorMessage(error)}`)
  }
  if (!isInside(realRoot, realFile)) {
    throw new RuleViolationError(`配置 ${field} 必须位于 deployments.toolRoot 内`)
  }
  return realFile
}

function parseDeploymentParams(value: unknown, field: string): Record<string, string> {
  const record = asRecord(value) ?? {}
  const entries = Object.entries(record)
  if (entries.length > MAX_DEPLOYMENT_PARAMS) {
    throw new RuleViolationError(`配置 ${field} 不能超过 ${MAX_DEPLOYMENT_PARAMS} 项`)
  }
  const params: Record<string, string> = {}
  for (const [key, item] of entries) {
    if (!key.trim() || key.length > 60) {
      throw new RuleViolationError(`配置 ${field} 的参数名必须非空且不超过 60 字符`)
    }
    if (typeof item !== 'string' || !item.trim() || item.length > 200) {
      throw new RuleViolationError(`配置 ${field}.${key} 必须是 1–200 字符的字符串`)
    }
    params[key] = item.trim()
  }
  return params
}

function parseDeploymentAlerts(raw: RawDeploymentsConfig['alerts']): DeploymentAlertConfig {
  const source = raw ?? {}
  if (source.webhook !== undefined && typeof source.webhook !== 'string') {
    throw new RuleViolationError('配置 deployments.alerts.webhook 必须是字符串')
  }
  const webhook = typeof source.webhook === 'string' ? source.webhook.trim() : ''
  if (webhook) assertHttpUrl(webhook, 'deployments.alerts.webhook')
  const timeoutSeconds = positiveNumber(
    source.timeoutSeconds,
    'deployments.alerts.timeoutSeconds',
    10,
  )
  if (timeoutSeconds > 60) {
    throw new RuleViolationError('配置 deployments.alerts.timeoutSeconds 不能大于 60 秒')
  }
  return { webhook, timeoutSeconds }
}

function parseDeploymentRetention(
  raw: RawDeploymentsConfig['retention'],
): DeploymentRetentionConfig {
  const source = raw ?? {}
  const days = positiveInteger(source.days, 'deployments.retention.days', 120)
  if (days > 3650) throw new RuleViolationError('配置 deployments.retention.days 不能大于 3650 天')
  const compressEveryDays = positiveInteger(
    source.compressEveryDays,
    'deployments.retention.compressEveryDays',
    30,
  )
  if (compressEveryDays > days) {
    throw new RuleViolationError('配置 deployments.retention.compressEveryDays 不能大于 days')
  }
  const maxBytes = positiveInteger(
    source.maxBytes,
    'deployments.retention.maxBytes',
    DEFAULT_DEPLOYMENT_MAX_BYTES,
  )
  if (maxBytes < 1024 * 1024) {
    throw new RuleViolationError('配置 deployments.retention.maxBytes 不能小于 1 MiB')
  }
  return { days, compressEveryDays, maxBytes }
}

function parseDeploymentTools(
  items: RawDeploymentTool[] | undefined,
  toolRoot: string,
): DeploymentToolConfig[] {
  const list = objectList(items, 'deployments.tools')
  if (list.length > MAX_DEPLOYMENT_TOOLS) {
    throw new RuleViolationError(`配置 deployments.tools 不能超过 ${MAX_DEPLOYMENT_TOOLS} 个`)
  }
  const seen = new Set<string>()
  return list.map((item, index) => {
    const field = `deployments.tools[${index}]`
    const id = requiredText(item['id'], `${field}.id`)
    if (seen.has(id)) throw new RuleViolationError(`配置 ${field}.id 重复：${id}`)
    seen.add(id)
    const rawKind = requiredText(item['kind'], `${field}.kind`)
    const kind = DEPLOYMENT_TOOL_KIND_BY_NAME[rawKind]
    if (!kind) {
      throw new RuleViolationError(
        `配置 ${field}.kind 只能是 ${DEPLOYMENT_TOOL_KINDS.join('、')}，实际 ${rawKind}`,
      )
    }
    const path = deploymentPathVerified(
      requiredText(item['path'], `${field}.path`),
      toolRoot,
      `${field}.path`,
    )
    const rawCapabilities = stringList(item['capabilities'], `${field}.capabilities`, [])
    if (rawCapabilities.length === 0) {
      throw new RuleViolationError(`配置 ${field}.capabilities 至少要声明 preflight 与 apply`)
    }
    const capabilities: DeploymentCapability[] = []
    for (const rawCapability of rawCapabilities) {
      const capability = DEPLOYMENT_CAPABILITY_BY_NAME[rawCapability]
      if (!capability) {
        throw new RuleViolationError(
          `配置 ${field}.capabilities 含未登记能力：${rawCapability}（可用 ${DEPLOYMENT_CAPABILITIES.join('、')}）`,
        )
      }
      if (capabilities.includes(capability)) {
        throw new RuleViolationError(`配置 ${field}.capabilities 重复：${capability}`)
      }
      capabilities.push(capability)
    }
    for (const required of ['preflight', 'apply'] as const) {
      if (!capabilities.includes(required)) {
        throw new RuleViolationError(`配置 ${field}.capabilities 缺少 ${required}`)
      }
    }
    const timeoutSeconds = positiveNumber(item['timeoutSeconds'], `${field}.timeoutSeconds`, 300)
    if (timeoutSeconds > DEPLOYMENT_TOOL_TIMEOUT_LIMIT) {
      throw new RuleViolationError(
        `配置 ${field}.timeoutSeconds 不能大于 ${DEPLOYMENT_TOOL_TIMEOUT_LIMIT} 秒`,
      )
    }
    return {
      id,
      kind,
      path,
      capabilities,
      timeoutSeconds,
      env: stringList(item['env'], `${field}.env`, []),
    }
  })
}

function parseDeploymentTargets(
  items: RawDeploymentTarget[] | undefined,
  tools: ReadonlyMap<string, DeploymentToolConfig>,
  alerts: DeploymentAlertConfig,
): DeploymentTargetConfig[] {
  const list = objectList(items, 'deployments.targets')
  if (list.length > MAX_DEPLOYMENT_TARGETS) {
    throw new RuleViolationError(`配置 deployments.targets 不能超过 ${MAX_DEPLOYMENT_TARGETS} 个`)
  }
  const seen = new Set<string>()
  return list.map((item, index) => {
    const field = `deployments.targets[${index}]`
    const id = requiredText(item['id'], `${field}.id`)
    if (seen.has(id)) throw new RuleViolationError(`配置 ${field}.id 重复：${id}`)
    seen.add(id)
    const toolId = requiredText(item['toolId'], `${field}.toolId`)
    const tool = tools.get(toolId)
    if (!tool) throw new RuleViolationError(`配置 ${field}.toolId 引用了未登记的工具：${toolId}`)
    const requirementId = optionalRequirementId(item['requirementId'], `${field}.requirementId`)
    const params = parseDeploymentParams(item['params'], `${field}.params`)
    const data = asRecord(item['data']) ?? {}
    const volumes = stringList(data['volumes'], `${field}.data.volumes`, [])
    const migrations = stringList(data['migrations'], `${field}.data.migrations`, [])
    const hasData = volumes.length > 0 || migrations.length > 0
    if (hasData && !tool.capabilities.includes('data-rollback')) {
      throw new RuleViolationError(
        `配置 ${field}.data 声明了卷或迁移，但工具 ${toolId} 没有 data-rollback 能力`,
      )
    }
    const approval = typeof item['approval'] === 'string' ? item['approval'].trim() : 'owner'
    if (approval !== 'owner' && approval !== 'auto') {
      throw new RuleViolationError(`配置 ${field}.approval 只能是 owner 或 auto`)
    }
    const autoDeliver = item['autoDeliver'] === true
    const rollback = asRecord(item['rollback']) ?? {}
    const keep = positiveInteger(rollback['keep'], `${field}.rollback.keep`, 1)
    if (keep > 10) throw new RuleViolationError(`配置 ${field}.rollback.keep 不能大于 10`)
    if (approval === 'auto') {
      if (keep < 1) throw new RuleViolationError(`配置 ${field} 启用 auto 时必须保留回退产物`)
      if (!alerts.webhook) {
        throw new RuleViolationError(
          `配置 ${field} 启用 auto 时必须配置 deployments.alerts.webhook（重载失败告警）`,
        )
      }
    }
    return {
      id,
      toolId,
      requirementId,
      params,
      data: { volumes, migrations },
      approval,
      autoDeliver,
      rollback: { keep },
    }
  })
}

function optionalRequirementId(value: unknown, field: string): string {
  if (value === undefined) return ''
  if (typeof value !== 'string') throw new RuleViolationError(`配置 ${field} 必须是字符串`)
  return value.trim()
}

function parseDeployments(
  raw: RawDeploymentsConfig | undefined,
  deploymentRoot: string,
): DeploymentsConfig {
  const source = raw ?? {}
  const enabled = booleanValue(source.enabled, 'deployments.enabled', false)
  const toolRoot = deploymentToolRootOf(source.toolRoot, deploymentRoot)
  const verifyTimeoutSeconds = positiveNumber(
    source.verifyTimeoutSeconds,
    'deployments.verifyTimeoutSeconds',
    600,
  )
  if (verifyTimeoutSeconds < 30 || verifyTimeoutSeconds > DEPLOYMENT_VERIFY_TIMEOUT_LIMIT) {
    throw new RuleViolationError(
      `配置 deployments.verifyTimeoutSeconds 必须在 30–${DEPLOYMENT_VERIFY_TIMEOUT_LIMIT} 秒`,
    )
  }
  const alerts = parseDeploymentAlerts(source.alerts)
  const retention = parseDeploymentRetention(source.retention)
  const tools = parseDeploymentTools(source.tools, toolRoot)
  const byId = new Map(tools.map((tool) => [tool.id, tool]))
  const targets = parseDeploymentTargets(source.targets, byId, alerts)
  return { enabled, toolRoot, verifyTimeoutSeconds, alerts, retention, tools, targets }
}

const PROFILE_SEGMENT = /^[A-Za-z0-9._-]+$/
const DEFAULT_CANDIDATE_VERSION_FILE = 'packages/forgeloop/package.json'
const DEFAULT_RELIABILITY_SNAPSHOT = 'reports/reliability/latest.json'
const DEFAULT_CLIENT_ENTRY_FILE = 'packages/forgeloop/client.js'
const DEFAULT_ARTIFACT_PACKAGE = 'forgeloop-dsh'
const DEFAULT_ARTIFACT_ENTRY_FILES = ['lib/index.js', 'lib/runtime/service.js']
const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const MAX_ARTIFACTS = 20
const MAX_ARTIFACT_LOGS = 20

function parseArtifacts(items: RawOpsArtifact[] | undefined): OpsArtifact[] {
  const list = objectList(items, 'ops.artifacts')
  if (list.length > MAX_ARTIFACTS) {
    throw new RuleViolationError(`配置 ops.artifacts 不能超过 ${MAX_ARTIFACTS} 个`)
  }
  const seen = new Set<string>()
  return list.map((item, index) => {
    const field = `ops.artifacts[${index}]`
    const id = requiredText(item['id'], `${field}.id`)
    if (seen.has(id)) throw new RuleViolationError(`配置 ${field}.id 重复：${id}`)
    seen.add(id)
    const profile = typeof item['profile'] === 'string' ? item['profile'].trim() : ''
    if (profile && (profile === '.' || profile === '..' || !PROFILE_SEGMENT.test(profile))) {
      throw new RuleViolationError(`配置 ${field}.profile 只能是单个 profile 目录名：${profile}`)
    }
    const logList = objectList(item['logs'], `${field}.logs`)
    if (logList.length > MAX_ARTIFACT_LOGS) {
      throw new RuleViolationError(`配置 ${field}.logs 不能超过 ${MAX_ARTIFACT_LOGS} 条`)
    }
    const logSeen = new Set<string>()
    const logs = logList.map((entry, logIndex) => {
      const logField = `${field}.logs[${logIndex}]`
      const logId = requiredText(entry['id'], `${logField}.id`)
      if (logSeen.has(logId)) throw new RuleViolationError(`配置 ${logField}.id 重复：${logId}`)
      logSeen.add(logId)
      const path = expandHome(requiredText(entry['path'], `${logField}.path`))
      const errorPattern =
        typeof entry['errorPattern'] === 'string' ? entry['errorPattern'].trim() : ''
      if (errorPattern) {
        try {
          new RegExp(errorPattern)
        } catch (error) {
          throw new RuleViolationError(
            `配置 ${logField}.errorPattern 不是合法正则：${errorMessage(error)}`,
          )
        }
      }
      return { id: logId, path, errorPattern }
    })
    if (!profile && logs.length === 0) {
      throw new RuleViolationError(`配置 ${field} 至少要登记一个 profile 或一条日志`)
    }
    const { package: packageName, entryFiles } = parseArtifactRuntime(item, field)
    return {
      id,
      label: typeof item['label'] === 'string' && item['label'].trim() ? item['label'].trim() : id,
      profile,
      package: packageName,
      entryFiles,
      logs,
    }
  })
}

function candidateVersionFileOf(value: string | undefined): string {
  return relativeFileOf(value, 'candidateVersionFile', DEFAULT_CANDIDATE_VERSION_FILE)
}

function relativeFileOf(value: string | undefined, field: string, fallback: string): string {
  if (value === undefined) return fallback
  const normalized = value.trim()
  if (normalized === '') return ''
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new RuleViolationError(`配置 ${field} 只能是项目内相对路径：${normalized}`)
  }
  if (normalized.split(/[\\/]/).includes('..')) {
    throw new RuleViolationError(`配置 ${field} 不能包含 ..：${normalized}`)
  }
  return normalized
}

function parseArtifactRuntime(
  item: RawOpsArtifact,
  field: string,
): { package: string; entryFiles: readonly string[] } {
  const packageName = textOr(
    typeof item.package === 'string' ? item.package : undefined,
    DEFAULT_ARTIFACT_PACKAGE,
  )
  if (!PACKAGE_NAME.test(packageName)) {
    throw new RuleViolationError(`配置 ${field}.package 只能是合法包名：${packageName}`)
  }
  const entryFiles = stringList(
    item.entryFiles,
    `${field}.entryFiles`,
    DEFAULT_ARTIFACT_ENTRY_FILES,
  )
  for (const entry of entryFiles) {
    if (entry === '' || entry.startsWith('/') || entry.split(/[\\/]/).includes('..')) {
      throw new RuleViolationError(`配置 ${field}.entryFiles 只能是安装根下的相对路径：${entry}`)
    }
  }
  return { package: packageName, entryFiles }
}

const DEFAULT_LOG_MAX_BYTES = 10 * 1024 * 1024
const MAX_LOG_MAX_BYTES = 1024 * 1024 * 1024
const DEFAULT_LOG_RETENTION_DAYS = 14
const MAX_LOG_RETENTION_DAYS = 3650

function isLogLevel(value: string): value is LogLevel {
  return LOG_LEVELS.some((candidate) => candidate === value)
}

function parseLogging(raw: RawLoggingConfig | undefined): LoggingConfig {
  const source = raw ?? {}
  const level = source.level === undefined ? 'info' : source.level
  if (!isLogLevel(level)) {
    throw new RuleViolationError(
      `配置 logging.level 只能是 debug、info、warn 或 error，实际 ${JSON.stringify(source.level)}`,
    )
  }
  const maxBytes = source.maxBytes === undefined ? DEFAULT_LOG_MAX_BYTES : source.maxBytes
  if (
    typeof maxBytes !== 'number' ||
    !Number.isInteger(maxBytes) ||
    maxBytes < 0 ||
    maxBytes > MAX_LOG_MAX_BYTES
  ) {
    throw new RuleViolationError(
      `配置 logging.maxBytes 必须是 0 到 ${MAX_LOG_MAX_BYTES} 之间的整数，实际 ${JSON.stringify(source.maxBytes)}`,
    )
  }
  const retentionDays =
    source.retentionDays === undefined ? DEFAULT_LOG_RETENTION_DAYS : source.retentionDays
  if (
    typeof retentionDays !== 'number' ||
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    retentionDays > MAX_LOG_RETENTION_DAYS
  ) {
    throw new RuleViolationError(
      `配置 logging.retentionDays 必须是 1 到 ${MAX_LOG_RETENTION_DAYS} 之间的整数，实际 ${JSON.stringify(source.retentionDays)}`,
    )
  }
  return { level, maxBytes, retentionDays }
}

function oneOf<T extends string>(values: readonly T[], value: string): T | undefined {
  for (const candidate of values) {
    if (candidate === value) return candidate
  }
  return undefined
}

function opsResourceKindOf(value: unknown, id: string): OpsResourceKind {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name === '') return 'other'
  const kind = oneOf(OPS_RESOURCE_KINDS, name)
  if (kind !== undefined) return kind
  throw new RuleViolationError(`资源 ${id} 的类型不受支持：${name}`)
}

function opsSeverityOf(value: unknown, id: string): OpsSeverity {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name === '') return 'major'
  const severity = oneOf(OPS_SEVERITIES, name)
  if (severity !== undefined) return severity
  throw new RuleViolationError(`检查 ${id} 的严重度不受支持：${name}`)
}

function parseOpsConfig(raw: RawOpsConfig | undefined): OpsConfig {
  const source = raw ?? {}
  const enabled = booleanValue(source.enabled, 'ops.enabled', false)
  const intervalSeconds = positiveNumber(source.intervalSeconds, 'ops.intervalSeconds', 300)
  if (intervalSeconds < 30) throw new RuleViolationError('配置 ops.intervalSeconds 不能小于 30 秒')

  const resources: OpsResource[] = objectList(source.resources, 'ops.resources').map(
    (item, index) => {
      const id = requiredText(item['id'], `ops.resources[${index}].id`)
      return {
        id,
        kind: opsResourceKindOf(item['kind'], id),
        label:
          typeof item['label'] === 'string' && item['label'].trim() ? item['label'].trim() : id,
      }
    },
  )

  const checks: OpsCheck[] = objectList(source.checks, 'ops.checks').map((item, index) => {
    const id = requiredText(item['id'], `ops.checks[${index}].id`)
    return {
      id,
      resourceId: requiredText(item['resourceId'], `ops.checks[${index}].resourceId`),
      command: stringList(item['command'], `ops.checks[${index}].command`, []),
      timeoutSeconds: positiveNumber(
        item['timeoutSeconds'],
        `ops.checks[${index}].timeoutSeconds`,
        60,
      ),
      severity: opsSeverityOf(item['severity'], id),
    }
  })

  const checksByResource = new Map<string, OpsCheck[]>()
  for (const check of checks) {
    const list = checksByResource.get(check.resourceId) ?? []
    list.push(check)
    checksByResource.set(check.resourceId, list)
  }

  const actions: OpsAction[] = objectList(source.actions, 'ops.actions').map((item, index) => {
    const resourceId = requiredText(item['resourceId'], `ops.actions[${index}].resourceId`)
    const candidates = checksByResource.get(resourceId) ?? []
    const verifyCheckId =
      typeof item['verifyCheckId'] === 'string' && item['verifyCheckId'].trim()
        ? item['verifyCheckId'].trim()
        : candidates.length === 1
          ? (candidates[0]?.id ?? '')
          : ''
    if (!verifyCheckId) {
      throw new RuleViolationError(
        `配置 ops.actions[${index}].verifyCheckId 必填：资源 ${resourceId} 有 ${candidates.length} 个检查，无法唯一推断`,
      )
    }
    const params: OpsActionParam[] = objectList(item['params'], `ops.actions[${index}].params`).map(
      (param, paramIndex) => ({
        name: requiredText(param['name'], `ops.actions[${index}].params[${paramIndex}].name`),
        values: stringList(
          param['values'],
          `ops.actions[${index}].params[${paramIndex}].values`,
          [],
        ),
      }),
    )
    return {
      id: requiredText(item['id'], `ops.actions[${index}].id`),
      resourceId,
      command: stringList(item['command'], `ops.actions[${index}].command`, []),
      params,
      timeoutSeconds: positiveNumber(
        item['timeoutSeconds'],
        `ops.actions[${index}].timeoutSeconds`,
        60,
      ),
      auto: booleanValue(item['auto'], `ops.actions[${index}].auto`, false),
      verifyCheckId,
    }
  })

  const catalog: OpsCatalog = { resources, checks, actions }
  validateOpsCatalog(catalog)
  const monitor = parseMonitorConfig(source.monitor, resources)
  const alerts = parseAlertConfig(source.alerts)
  const artifacts = parseArtifacts(source.artifacts)
  if (monitor.enabled && !enabled) {
    throw new RuleViolationError('配置 ops.monitor 启用时需要同时启用 ops')
  }
  if (enabled && checks.length === 0 && !monitor.enabled) {
    throw new RuleViolationError(
      '配置 ops 启用时至少要登记一个检查，或启用 ops.monitor 主动监控；否则不会产生任何运维事件',
    )
  }
  return { enabled, intervalSeconds, ...catalog, monitor, alerts, artifacts }
}

function expandHome(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

function textOr(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? fallback : trimmed
}

export function resolveConfig(raw: RawConfig, cwd = process.cwd()): ForgeLoopConfig {
  const projectPath = resolve(cwd, expandHome(textOr(raw.projectPath, '.')))
  // autonomy/deployments/ops 允许项目只覆盖自己声明的字段。
  return resolveEffective(applyProjectProfile(raw, loadProjectProfile(projectPath)), projectPath)
}

function resolveSubagentModels(raw: RawAgentConfig | undefined): SubagentModelSetting {
  const setting = parseSubagentModelSetting(raw?.subagentModels)
  const provider = textOr(raw?.provider, '')
  const model = textOr(raw?.model, '')
  const legacy = provider !== '' && model !== '' ? { provider, model } : null
  const resolved: SubagentModelSetting = {
    ...setting,
    defaultModel: setting.defaultModel ?? (setting.enabled ? legacy : null),
  }
  assertSubagentModelSetting(resolved)
  assertLegacyRouteAllowed(resolved, legacy)
  return resolved
}

function resolveEffective(raw: RawConfig, projectPath: string): ForgeLoopConfig {
  const project = textOr(raw.project, 'forgeloop')
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
    throw new RuleViolationError(
      `配置 project 只能是安全的项目名，实际 ${JSON.stringify(raw.project)}`,
    )
  }
  const activeRoots = stringList(raw.activeRoots, 'activeRoots', [])
  const recordsRoot = resolve(projectPath, expandHome(textOr(raw.recordsRoot, '.forgeloop')))
  const pollSeconds = positiveNumber(raw.pollSeconds, 'pollSeconds', 5)
  if (pollSeconds < 1) throw new RuleViolationError('配置 pollSeconds 不能小于 1 秒')
  const subagentModels = resolveSubagentModels(raw.agent)
  const deploymentRoot = join(recordsRoot, 'projects', project, 'deployments')
  return {
    recordsRoot,
    project,
    projectPath,
    ...(raw.architectureGovernance === undefined
      ? {}
      : {
          architectureGovernance: parseArchitectureGovernance(
            raw.architectureGovernance,
            projectPath,
          ),
        }),
    // 显式声明（即使空数组）以项目配置为准；空数组表示不做范围限制。
    ...(Array.isArray(raw.activeRoots) ? { activeRoots } : {}),
    owner: textOr(raw.owner, 'local-owner'),
    pollSeconds,
    autoAdvance: raw.autoAdvance === true || raw.autoAdvance === undefined,
    autoReview: raw.autoReview !== false,
    agent: {
      provider: textOr(raw.agent?.provider, ''),
      model: textOr(raw.agent?.model, ''),
      timeoutSeconds: limitNumber(raw.agent?.timeoutSeconds, 'agent.timeoutSeconds', -1),
      maxTurnSeconds: limitNumber(raw.agent?.maxTurnSeconds, 'agent.maxTurnSeconds', -1),
      idleTimeoutSeconds: limitNumber(
        raw.agent?.idleTimeoutSeconds,
        'agent.idleTimeoutSeconds',
        -1,
      ),
      maxToolCallsPerTurn: limitInteger(
        raw.agent?.maxToolCallsPerTurn,
        'agent.maxToolCallsPerTurn',
        -1,
      ),
      subagentModels,
    },
    formalTestTimeoutSeconds: limitNumber(
      raw.formalTestTimeoutSeconds,
      'formalTestTimeoutSeconds',
      -1,
    ),
    devPrecheckCommand: stringList(raw.devPrecheckCommand, 'devPrecheckCommand', []),
    maxTaskAttempts: limitInteger(raw.maxTaskAttempts, 'maxTaskAttempts', -1),
    failureRoundsPerGrant: limitInteger(raw.failureRoundsPerGrant, 'failureRoundsPerGrant', -1),
    maxVerificationAttempts: limitInteger(
      raw.maxVerificationAttempts,
      'maxVerificationAttempts',
      -1,
    ),
    worktreePrepareCommand: stringList(raw.worktreePrepareCommand, 'worktreePrepareCommand', []),
    candidateBuildCommand: stringList(raw.candidateBuildCommand, 'candidateBuildCommand', []),
    candidatePackageCommand: stringList(raw.candidatePackageCommand, 'candidatePackageCommand', []),
    candidateArtifactPath: textOr(raw.candidateArtifactPath, ''),
    candidateVersionFile: candidateVersionFileOf(raw.candidateVersionFile),
    businessContextDoc: textOr(raw.businessContextDoc, BUSINESS_CONTEXT_DOC),
    clientEntryFile: relativeFileOf(
      raw.clientEntryFile,
      'clientEntryFile',
      DEFAULT_CLIENT_ENTRY_FILE,
    ),
    allowNewPackages: raw.allowNewPackages === true,
    engineeringFacts: stringList(raw.engineeringFacts, 'engineeringFacts', []),
    reliabilitySnapshot:
      relativeFileOf(
        raw.reliabilitySnapshot,
        'reliabilitySnapshot',
        DEFAULT_RELIABILITY_SNAPSHOT,
      ) || DEFAULT_RELIABILITY_SNAPSHOT,
    dshProfilesRoot: resolve(
      projectPath,
      expandHome(textOr(raw.dshProfilesRoot, join(homedir(), '.dsh', 'profiles'))),
    ),
    autonomy: parseAutonomyConfig(raw.autonomy),
    ops: parseOpsConfig(raw.ops),
    deployments: parseDeployments(raw.deployments, deploymentRoot),
    ci: parseCiConfig(raw.ci),
    logging: parseLogging(raw.logging),
  }
}

export function projectDir(config: ForgeLoopConfig): string {
  return join(config.recordsRoot, 'projects', config.project)
}

export function recordsPath(config: ForgeLoopConfig): string {
  return join(projectDir(config), 'records.sqlite')
}

export function evidenceDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
  taskId: string,
): string {
  return join(projectDir(config), 'evidence', reqId, `v${planVersion}`, taskId)
}

export function workspaceDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
  taskId: string,
): string {
  return join(projectDir(config), 'workspaces', reqId, `v${planVersion}`, taskId)
}

export function devWorkspaceDir(config: ForgeLoopConfig, reqId: string): string {
  return join(projectDir(config), 'workspaces', reqId, 'dev')
}

export function devSessionWorkspaceDir(config: ForgeLoopConfig, sessionId: string): string {
  return join(projectDir(config), 'workspaces', 'dev-sessions', sessionId)
}

export function devSessionDir(config: ForgeLoopConfig, sessionId: string): string {
  return join(sessionsDir(config), 'dev-sessions', sessionId)
}

export function integrationDir(
  config: ForgeLoopConfig,
  reqId: string,
  candidateSha256: string,
): string {
  return join(projectDir(config), 'integrations', reqId, candidateSha256.slice(0, 16))
}

export function reviewDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
  taskId: string,
): string {
  return join(projectDir(config), 'reviews', reqId, `v${planVersion}`, taskId)
}

export function planReviewDir(config: ForgeLoopConfig, reqId: string, planVersion: number): string {
  return join(projectDir(config), 'reviews', reqId, `v${planVersion}`, 'plan')
}

export function verificationPlanDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
): string {
  return join(projectDir(config), 'verifications', reqId, `v${planVersion}`, 'plan')
}

export function verificationDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
  candidateSha256: string,
): string {
  return join(
    projectDir(config),
    'verifications',
    reqId,
    `v${planVersion}`,
    candidateSha256.slice(0, 16),
  )
}

export function businessReviewDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
): string {
  return join(projectDir(config), 'reviews', reqId, `v${planVersion}`, 'business')
}

export function verificationAttemptDir(
  config: ForgeLoopConfig,
  key: {
    readonly reqId: string
    readonly planVersion: number
    readonly candidateSha256: string
    readonly attemptNumber: number
  },
): string {
  return join(
    verificationDir(config, key.reqId, key.planVersion, key.candidateSha256),
    `attempt-${key.attemptNumber}`,
  )
}

export function candidatesDir(config: ForgeLoopConfig, reqId: string, planVersion: number): string {
  return join(projectDir(config), 'candidates', reqId, `v${planVersion}`)
}

export function deliveryDir(
  config: ForgeLoopConfig,
  reqId: string,
  planVersion: number,
  artifactSha256: string,
): string {
  return join(candidatesDir(config, reqId, planVersion), 'delivery', artifactSha256.slice(0, 16))
}

export function sessionsDir(config: ForgeLoopConfig): string {
  return join(projectDir(config), 'sessions')
}

export function opsDir(config: ForgeLoopConfig, eventId: string): string {
  return join(projectDir(config), 'ops', eventId)
}
