import { asRecord as recordOf } from './json.js'
import { MalformedError, NotFoundError, RuleViolationError, errorMessage } from './errors.js'

export const DEFAULT_TASK_LIMIT_SECONDS = -1
export const DEFAULT_MAX_FAILURE_ROUNDS = -1

export interface TaskLimits {
  readonly limitSeconds: number
  readonly maxFailureRounds: number
}

export const DEFAULT_TASK_LIMITS: TaskLimits = {
  limitSeconds: DEFAULT_TASK_LIMIT_SECONDS,
  maxFailureRounds: DEFAULT_MAX_FAILURE_ROUNDS,
}

export interface PlannedTask {
  readonly taskId: string
  readonly goal: string
  readonly files: readonly string[]
  readonly acceptance: string
  readonly testCommand: readonly string[]
  readonly dependsOn: readonly string[]
  readonly limits: TaskLimits
  readonly covers?: readonly string[]
  readonly authorizationSource: string
}

export interface TechnicalSolution {
  readonly summary: string
  readonly approach: readonly string[]
  readonly risks: readonly string[]
}

export function planLimitSeconds(tasks: readonly PlannedTask[]): number {
  if (tasks.some((task) => task.limits.limitSeconds < 0)) return -1
  return tasks.reduce((sum, task) => sum + task.limits.limitSeconds, 0)
}

export interface TaskPlan {
  readonly taskPlanId: string
  readonly requirementId: string
  readonly project: string
  readonly planVersion: number
  readonly requirementVersion: number
  readonly tasks: readonly PlannedTask[]
  readonly technicalSolution?: TechnicalSolution
  readonly createdAt: string
}

export function planForRevision(plan: TaskPlan | null | undefined, version: number) {
  return plan?.requirementVersion === version ? plan : null
}

function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new RuleViolationError(`任务包字段 ${field} 必须是非空字符串`)
  }
  return value.trim()
}

function toStringList(value: unknown, field: string, allowEmpty: boolean): string[] {
  if (!Array.isArray(value)) throw new RuleViolationError(`任务包字段 ${field} 必须是字符串数组`)
  const items: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new RuleViolationError(`任务包字段 ${field} 只能包含非空字符串`)
    }
    items.push(item.trim())
  }
  if (!allowEmpty && items.length === 0) {
    throw new RuleViolationError(`任务包字段 ${field} 不能为空`)
  }
  if (new Set(items).size !== items.length) {
    throw new RuleViolationError(`任务包字段 ${field} 不能包含重复项`)
  }
  return items
}

export function validateFiles(files: readonly string[]): void {
  if (files.length === 0) throw new RuleViolationError('任务的准许修改文件清单不能为空')
  for (const relative of files) {
    if (relative.startsWith('/') || relative.startsWith('\\')) {
      throw new RuleViolationError(`文件清单必须是项目内相对路径: ${relative}`)
    }
    const parts = relative.split(/[\\/]+/)
    if (parts.some((part) => part === '' || part === '..')) {
      throw new RuleViolationError(`文件清单不得越出项目根: ${relative}`)
    }
  }
}

function normalizeCovers(covers: readonly string[]): string[] {
  const ids: string[] = []
  for (const item of covers) {
    for (const id of item.split(/[:：,，;；\s]+/)) {
      if (id === '') continue
      if (/^AC-\d+$/.test(id)) continue
      if (ids.includes(id)) continue
      ids.push(id)
    }
  }
  return ids
}

function validateCovers(covers: readonly string[] | undefined): void {
  if (covers === undefined) return
  // 因此不再保留一条永远走不到的重复检查（受控变异中它是不可达分支）。
  for (const pointId of covers) {
    if (!/^BP-\d+$/.test(pointId)) {
      throw new RuleViolationError(`任务覆盖的业务要点编号必须形如 BP-1: ${pointId}`)
    }
  }
}

function validateTestCommand(argv: readonly string[]) {
  const executable = argv[0]
  if (executable === undefined) throw new RuleViolationError('任务必须给出可执行的正式测试命令')
  for (const argument of argv) requireNonEmpty(argument, 'test_command')
  if (
    argv.some((part) => part.includes('\u0000')) ||
    /[\r\n]/u.test(executable) ||
    (/\s/u.test(executable) && !/^(?:[a-z]:[\\/]|[\\/]|\.\.?[\\/])/iu.test(executable))
  ) {
    throw new RuleViolationError(
      'test_command 必须是一条命令的 argv，如 ["npm","run","test"]；不要将多条完整命令作为数组元素',
    )
  }
}

export function validateTask(task: PlannedTask): void {
  requireNonEmpty(task.taskId, 'task_id')
  requireNonEmpty(task.goal, 'goal')
  requireNonEmpty(task.acceptance, 'acceptance')
  validateFiles(task.files)
  validateTestCommand(task.testCommand)
  if (task.dependsOn.includes(task.taskId)) {
    throw new RuleViolationError(`任务不能依赖自身: ${task.taskId}`)
  }
  if (new Set(task.files).size !== task.files.length) {
    throw new RuleViolationError('任务的准许修改文件清单不能包含重复项')
  }
  if (new Set(task.dependsOn).size !== task.dependsOn.length) {
    throw new RuleViolationError('任务依赖不能包含重复项')
  }
  validateCovers(task.covers)
  for (const dependency of task.dependsOn) requireNonEmpty(dependency, 'depends_on')
  if (
    !Number.isFinite(task.limits.limitSeconds) ||
    (task.limits.limitSeconds !== -1 && task.limits.limitSeconds <= 0)
  ) {
    throw new RuleViolationError('任务执行限额必须为 -1 或正数（-1 表示不限）')
  }
  if (
    !Number.isInteger(task.limits.maxFailureRounds) ||
    (task.limits.maxFailureRounds !== -1 && task.limits.maxFailureRounds <= 0)
  ) {
    throw new RuleViolationError('任务失败轮次上限必须为 -1 或正整数（-1 表示不限）')
  }
}

export function executionOrder(plan: Pick<TaskPlan, 'tasks'>): string[] {
  const order: string[] = []
  const remaining = new Map(plan.tasks.map((task) => [task.taskId, new Set(task.dependsOn)]))
  while (remaining.size > 0) {
    const ready = plan.tasks
      .filter((task) => remaining.get(task.taskId)?.size === 0)
      .map((task) => task.taskId)
    if (ready.length === 0) throw new RuleViolationError('任务包依赖存在环，无法形成执行顺序')
    for (const taskId of ready) {
      order.push(taskId)
      remaining.delete(taskId)
    }
    for (const dependencies of remaining.values()) {
      for (const taskId of ready) dependencies.delete(taskId)
    }
  }
  return order
}

export function validateTaskPlan(plan: TaskPlan): void {
  requireNonEmpty(plan.taskPlanId, 'task_plan_id')
  if (plan.technicalSolution !== undefined) {
    requireNonEmpty(plan.technicalSolution.summary, 'technical_solution.summary')
    toStringList(plan.technicalSolution.approach, 'technical_solution.approach', false)
    toStringList(plan.technicalSolution.risks, 'technical_solution.risks', true)
  }
  requireNonEmpty(plan.requirementId, 'requirement_id')
  requireNonEmpty(plan.project, 'project')
  if (plan.planVersion < 1) throw new RuleViolationError('任务包版本号必须从 1 开始')
  if (plan.requirementVersion < 1) throw new RuleViolationError('任务包必须绑定一个需求版本')
  if (plan.tasks.length === 0) throw new RuleViolationError('任务包至少要有一个任务')
  const ids = plan.tasks.map((task) => task.taskId)
  if (new Set(ids).size !== ids.length)
    throw new RuleViolationError('同一任务包内 task_id 必须唯一')
  const known = new Set(ids)
  for (const task of plan.tasks) {
    validateTask(task)
    for (const dependency of task.dependsOn) {
      if (!known.has(dependency)) {
        throw new RuleViolationError(`任务 ${task.taskId} 依赖不存在的任务: ${dependency}`)
      }
    }
  }
  executionOrder(plan)
}

export interface TaskPlanApproval {
  readonly requirementId: string
  readonly planVersion: number
  readonly approvedBy: string
  readonly approvedAt: string
  readonly source: string
}

export function authorizationSourceOf(approval: TaskPlanApproval): string {
  return `plan-approval:${approval.requirementId}:v${approval.planVersion}:${approval.approvedBy}`
}

export type AuthorizationStatus = 'missing' | 'stale' | 'approved'

export interface PlanAuthorization {
  readonly status: AuthorizationStatus
  readonly approval: TaskPlanApproval | null
  readonly reason: string
}

export function authorizePlan(
  plan: TaskPlan,
  approval: TaskPlanApproval | null,
): PlanAuthorization {
  if (approval === null) {
    return { status: 'missing', approval: null, reason: '未找到该需求的任务包批准；未批准不执行' }
  }
  if (approval.requirementId !== plan.requirementId) {
    return { status: 'stale', approval, reason: '批准不绑定该需求；不能驱动本任务包' }
  }
  if (approval.planVersion !== plan.planVersion) {
    return {
      status: 'stale',
      approval,
      reason: `批准绑定任务包 v${approval.planVersion}，当前任务包 v${plan.planVersion}；旧版本批准不能驱动新任务包`,
    }
  }
  return { status: 'approved', approval, reason: '' }
}

export function bindAuthorization(plan: TaskPlan, approval: TaskPlanApproval): TaskPlan {
  const authorization = authorizePlan(plan, approval)
  if (authorization.status !== 'approved') {
    throw new RuleViolationError(authorization.reason)
  }
  const source = authorizationSourceOf(approval)
  return {
    ...plan,
    tasks: plan.tasks.map((task) => ({ ...task, authorizationSource: source })),
  }
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  const record = recordOf(value)
  if (!record) throw new MalformedError(`任务包字段 ${field} 必须是对象`)
  return record
}

function limitsFrom(value: unknown): TaskLimits {
  if (value === undefined || value === null) return DEFAULT_TASK_LIMITS
  const data = asRecord(value, 'limits')
  const limitSeconds = data['limit_seconds'] ?? DEFAULT_TASK_LIMIT_SECONDS
  if (
    typeof limitSeconds !== 'number' ||
    !Number.isFinite(limitSeconds) ||
    (limitSeconds !== -1 && limitSeconds <= 0)
  ) {
    throw new MalformedError('任务包字段 limits.limit_seconds 必须为 -1 或正数（-1 表示不限）')
  }
  const maxFailureRounds = data['max_failure_rounds'] ?? DEFAULT_MAX_FAILURE_ROUNDS
  if (
    typeof maxFailureRounds !== 'number' ||
    !Number.isInteger(maxFailureRounds) ||
    (maxFailureRounds !== -1 && maxFailureRounds <= 0)
  ) {
    throw new MalformedError(
      '任务包字段 limits.max_failure_rounds 必须为 -1 或正整数（-1 表示不限）',
    )
  }
  return { limitSeconds, maxFailureRounds }
}

function parseTechnicalSolution(value: unknown): TechnicalSolution {
  const data = asRecord(value, 'technical_solution')
  return {
    summary: requireNonEmpty(data['summary'], 'technical_solution.summary'),
    approach: toStringList(data['approach'], 'technical_solution.approach', false),
    risks: toStringList(data['risks'] ?? [], 'technical_solution.risks', true),
  }
}

function sameArgv(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index])
}

export function parseTaskPlanDraft(
  raw: unknown,
  context: {
    requirementId: string
    project: string
    planVersion: number
    requirementVersion: number
    now: string
    fullSuiteCommand?: readonly string[]
  },
): TaskPlan {
  let payload = raw
  if (typeof payload === 'string') {
    payload = (() => {
      const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(payload)
      const body = fenced?.[1] ?? payload
      try {
        const parsed: unknown = JSON.parse(body)
        return parsed
      } catch (error) {
        // 不猜测多个候选，也不放宽任务包校验。
        const start = body.indexOf('{')
        const end = body.lastIndexOf('}')
        if (start >= 0 && end > start) {
          let parsed: unknown
          try {
            parsed = JSON.parse(body.slice(start, end + 1))
          } catch {
            parsed = undefined
          }
          if (parsed !== undefined) return parsed
        }
        throw new MalformedError(`任务包不是可解析的 JSON：${errorMessage(error)}`)
      }
    })()
  }
  const data = asRecord(payload, 'payload')
  if (!Array.isArray(data['tasks']) || data['tasks'].length === 0) {
    throw new MalformedError('任务包必须给出非空 tasks 数组')
  }
  const tasks = data['tasks'].map((item, index) => {
    const task = asRecord(item, `tasks[${index}]`)
    if ('authorization_source' in task) {
      throw new MalformedError('任务包不得自带 authorization_source；授权来源由真实批准绑定')
    }
    if ('verification' in task) {
      throw new MalformedError('验证任务类型已删除；请按实际实现拆任务并给出可修改文件')
    }
    return {
      taskId: requireNonEmpty(task['task_id'] ?? task['taskId'], 'task_id'),
      goal: requireNonEmpty(task['goal'], 'goal'),
      files: toStringList(task['files'], 'files', false),
      acceptance: requireNonEmpty(task['acceptance'], 'acceptance'),
      testCommand: toStringList(task['test_command'] ?? task['testCommand'], 'test_command', false),
      dependsOn: toStringList(task['depends_on'] ?? task['dependsOn'] ?? [], 'depends_on', true),
      limits: limitsFrom(task['limits']),
      authorizationSource: '',
      ...(task['covers'] === undefined
        ? {}
        : { covers: normalizeCovers(toStringList(task['covers'], 'covers', true)) }),
    } satisfies PlannedTask
  })
  if (context.fullSuiteCommand) {
    const fullSuite = context.fullSuiteCommand
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    for (const task of tasks) {
      if (sameArgv(task.testCommand, fullSuite)) {
        throw new MalformedError(
          `任务 ${task.taskId} 的测试命令等于提交门全量命令 ${JSON.stringify(fullSuite)}；研发阶段只能跑定向测试，全量命令只在提交门执行`,
        )
      }
    }
  }
  const solution =
    data['technical_solution'] === undefined
      ? undefined
      : parseTechnicalSolution(data['technical_solution'])
  const plan: TaskPlan = {
    taskPlanId: `plan-${context.requirementId}-${context.planVersion}`,
    requirementId: context.requirementId,
    project: context.project,
    planVersion: context.planVersion,
    requirementVersion: context.requirementVersion,
    tasks,
    ...(solution === undefined ? {} : { technicalSolution: solution }),
    createdAt: context.now,
  }
  validateTaskPlan(plan)
  return plan
}

export function findTask(plan: TaskPlan, taskId: string): PlannedTask {
  const task = plan.tasks.find((candidate) => candidate.taskId === taskId)
  if (!task) throw new NotFoundError(`任务包内没有任务 ${taskId}`)
  return task
}

export function ancestorTaskIds(plan: TaskPlan, taskId: string): string[] {
  const target = findTask(plan, taskId)
  const seen = new Set<string>()
  const visit = (id: string): void => {
    const task = findTask(plan, id)
    for (const dependency of task.dependsOn) {
      if (!seen.has(dependency)) {
        seen.add(dependency)
        visit(dependency)
      }
    }
  }
  visit(target.taskId)
  return executionOrder(plan).filter((id) => seen.has(id))
}
