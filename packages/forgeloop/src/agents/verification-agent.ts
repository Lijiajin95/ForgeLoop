import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MalformedError, errorMessage } from '../domain/errors.js'
import type { Requirement, RequirementAnalysis } from '../domain/requirement.js'
import type { TaskPlan } from '../domain/task-plan.js'
import {
  parseRequirementVerificationPlan,
  validatePlanModuleDependencies,
  validateRequirementVerificationPlan,
  type VerificationPlan,
} from '../domain/verification.js'

function structuredPrompt(analysis: RequirementAnalysis): string {
  const points = (analysis.businessPoints ?? [])
    .map((point) => {
      const exceptions =
        point.exceptions.status === 'assessed'
          ? point.exceptions.items.join('；') || '（已评估，无额外项目）'
          : `${point.exceptions.status}：${point.exceptions.reason}`
      return `- ${point.id}｜${point.actor}｜${point.trigger}｜${point.behavior}
  规则：${point.rules.join('；') || '（无）'}；异常与边界：${exceptions}`
    })
    .join('\n')
  if (!points) return ''
  const acceptance = (analysis.acceptanceItems ?? [])
    .map(
      (item) =>
        `- ${item.id}｜覆盖 ${item.pointIds.join('、')}｜给定 ${item.given}；当 ${item.when}；则 ${item.then}`,
    )
    .join('\n')
  const samples = (analysis.samples ?? [])
    .map(
      (sample) =>
        `- ${sample.id}｜${sample.kind}｜关联 ${sample.acceptanceIds.join('、')}｜数据：${sample.data}｜前置：${sample.precondition}｜步骤：${sample.steps.join(' → ')}｜预期：${sample.expected}｜观察点：${sample.observeAt}`,
    )
    .join('\n')
  const quality = (analysis.quality ?? [])
    .map(
      (item) =>
        `- ${item.id}｜${item.kind}｜指标 ${item.metric}｜目标 ${item.target}｜测量 ${item.measure}｜关联 ${item.pointIds.join('、')}/${item.acceptanceIds.join('、')}`,
    )
    .join('\n')
  const data = (analysis.data ?? [])
    .map(
      (item) =>
        `- ${item.id}｜实体 ${item.entity}｜字段 ${item.fields.map((field) => `${field.name}:${field.type}(${field.constraints})`).join('、')}｜保留 ${item.retention}｜PII ${item.pii ? '是' : '否'}｜关联 ${item.pointIds.join('、')}/${item.acceptanceIds.join('、')}`,
    )
    .join('\n')
  return `
结构化业务要点（验证必须按编号覆盖）：
${points}
可观察验收：
${acceptance || '（无）'}
验收样例（SMP，测试用例应复用其数据、前置、步骤、预期与观察点）：
${samples || '（无）'}
质量属性（QA，适用时必须给出可执行检查；不适用时在 method 说明理由）：
${quality || '（无）'}
数据要求（DATA，涉及实体、字段、保留期或个人信息时给出检查；不适用时说明理由）：
${data || '（无）'}`
}

function correctionIdentity(attempt: number): string {
  return `这是第 ${attempt + 1} 次尝试（上一次是第 ${attempt} 次尝试）。`
}

export interface VerificationSessionResult {
  readonly status: 'completed' | 'aborted' | 'timeout' | 'error'
  readonly text: string
  readonly reason: string
}

export interface VerificationSessionTurn {
  readonly prompt: string
  readonly timeoutMs: number
  readonly transcriptPath: string
  readonly signal?: AbortSignal
}

export interface VerificationSession {
  readonly sessionId: string
  send(turn: VerificationSessionTurn): Promise<VerificationSessionResult>
}

export interface VerificationAgentOptions {
  readonly session: VerificationSession
  readonly timeoutMs: number
}

export function verificationPlanPrompt(input: {
  readonly requirement: Requirement
  readonly analysis: RequirementAnalysis
  readonly plan: TaskPlan
}): string {
  const versions = input.requirement.versions
    .map((version) => `### 版本 ${version.version}（${version.createdAt}）\n${version.text}`)
    .join('\n\n')
  const rules = input.analysis.businessRules ?? []
  const exceptions = input.analysis.exceptions ?? []
  const nonGoals = input.analysis.nonGoals ?? []
  const tasks = input.plan.tasks.map((task) => `- ${task.taskId}：${task.goal}`).join('\n')
  const structured = structuredPrompt(input.analysis)
  return `你是 ForgeLoop 的测试 Agent。现在只依据需求说明与已准入任务包的任务目标设计测试方案：不读取实现代码、不接触候选 diff，也不要调用任何工具。研发产物交付后，你会在同一个会话里通过工具执行这份方案并做业务验收。

需求身份：${input.requirement.reqId}
项目：${input.requirement.project}

原始需求：
${versions}

需求说明（分析 v${input.analysis.analysisVersion}，依据需求 v${input.analysis.requirementVersion}）：
- 目标：${input.analysis.goal}
- 业务场景：
${input.analysis.scenarios.map((scenario) => `  - ${scenario}`).join('\n')}
- 业务规则：
${rules.map((rule) => `  - ${rule}`).join('\n') || '  - （没有额外业务规则）'}
- 异常与边界：
${exceptions.map((item) => `  - ${item}`).join('\n') || '  - （没有额外异常或边界）'}
- 非目标（只作背景，不得写成验收场景）：
${nonGoals.map((item) => `  - ${item}`).join('\n') || '  - （未声明非目标）'}
- 验收标准：
${input.analysis.acceptanceCriteria.map((criterion) => `  - ${criterion}`).join('\n')}${structured}

已准入任务包 v${input.plan.planVersion} 的任务目标（只用于核对覆盖面，不要按实现方式设计验证）：
${tasks}

请设计正常、异常/边界与回归场景，并只输出一个 JSON 对象：
{
  "scenarios": [
    {
      "scenario": "业务场景原文（必须逐字包含需求说明中的场景，可补充说明）",
      "acceptance_criterion": "验收标准原文（必须逐字包含需求说明中的标准，可补充说明）",
      "method": "如何执行：前置条件、操作、预期结果与证据",
      "required": true,
      "point_ids": ["本场景覆盖的业务要点编号，例如 BP-1"],
      "acceptance_ids": ["本场景覆盖的验收项编号，例如 AC-1"],
      "checks": []
    }
  ]
}

规则：
- 有结构化业务要点时，每个必过场景必须用 point_ids 和 acceptance_ids 明确引用它覆盖的要点与验收项；所有要点和验收项都必须至少被一个 required=true 的场景覆盖，编号必须真实存在。不要重排或编造编号。
- 每条验收项（AC-*）都必须由至少一个必过场景引用，且该场景自己至少有一条 category=acceptance 的正向检查（expect_failure=false）真正核对验收项本身；不同 AC 不能借别的场景的检查凑数，引用编号却没有自己的正向检查会被判“缺少本次验收检查”。
- 方案还必须覆盖需求说明中的每条业务规则、每条异常与边界：把原文写进对应场景的 scenario、acceptance_criterion 或 method（可附带补充说明）。非目标不是验收项。
- 用例设计方法：输入分区与阈值用等价类与边界值；权限、角色或状态组合用判定表；停止、取消、恢复用状态迁移；SMP 给出可复用数据、前置与观察点时直接复用；QA 转成带数值阈值与测量位置的检查；DATA 覆盖字段约束、保留期与 PII 处置。
- 缺少可执行阈值或依据时，在 method 中明确指出具体 AC、QA 或 DATA 条目并沿用已有澄清规则，不要自行编造数值或编造依据。
- 异常与边界必须可被命令观测，不能只写在 method 的文字里：如果异常描述某个命令应失败、应输出某个标记（例如“输出 missing”“退出码非零”），必须写一条命令显式制造并观测该分支，并在命令内部把“观测到的失败行为”转换为退出码 0 后打印该标记，把标记填进该命令的 expected_output。示例：在临时目录中不放目标文件，捕获失败并打印 missing，命令正常退出 0，expected_output 为 missing。
- 这类异常断言命令必须自包含：用 \`mkdtemp\`/\`mktemp\`/\`tempfile\` 在临时目录里自建或删除输入，不要读取候选仓库当前状态；候选工作区在验证期间会写入 \`verification/\` 目录，任何“工作区只有目标文件被改动”的检查都必须排除该目录。
- 异常断言可参考这个骨架（把 <被测命令> 换成需求给出的命令文本，断言成立才打印 expected_output）：
  const {spawnSync}=require('node:child_process');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'edge-'));
  const run=()=>spawnSync(process.execPath,['-e',<被测命令>],{cwd:dir,encoding:'utf8'});
  // 分支一：不创建输入 -> 断言退出码非零
  // 分支二：创建内容不符合要求的输入 -> 断言退出码非零且输出包含异常标记
  // 两个分支都符合预期才打印异常标记；否则以非零退出
- 至少包含一个 required=true 的场景。本阶段只固定场景、编号、输入、预期与反例，checks 必须为空数组；候选交付后在同一会话里再依据只读公开接口准备可执行命令。
- 预算：场景最多 20 个、命令最多 30 条；每个 required 场景执行准备后至少需要一条正向检查加一条 expect_failure 错误对照（2 条命令），因此 required 场景不要超过 15 个。超出时把同类验收项合并到同一场景，不要靠增加 required 场景堆积覆盖。
- 执行准备时每条命令用 category 标注证据类别：本次验收（acceptance）、回归（regression）、真实集成（integration）或制品检查（artifact）；每个 required 场景至少一条 acceptance 检查。
- 命令会在独立的候选工作区直接执行，不允许交互输入、网络依赖或修改被验证代码；验证脚本可以放在 \`verification/\`。
- expected_output 省略时只按退出码判定；填写时必须是命令正常输出里会逐字出现的片段。
- 本阶段只设计划，不执行命令；不要臆造实现细节或候选状态。
- 只输出 JSON，不要输出解释或 Markdown 围栏。`
}

export interface VerificationAgentOptions {
  readonly session: VerificationSession
  readonly timeoutMs: number
  readonly projectPath?: string
}

export class VerificationAgent {
  private readonly session: VerificationSession
  private readonly timeoutMs: number
  private readonly deps: VerificationAgentOptions

  static readonly MAX_PLAN_ATTEMPTS = 3

  constructor(options: VerificationAgentOptions) {
    this.deps = options
    this.session = options.session
    this.timeoutMs = options.timeoutMs
  }

  get sessionId(): string {
    return this.session.sessionId
  }

  async plan(input: {
    readonly requirement: Requirement
    readonly analysis: RequirementAnalysis
    readonly plan: TaskPlan
    readonly transcriptPath: string
    readonly signal?: AbortSignal
  }): Promise<VerificationPlan> {
    let feedback = ''
    const failures: string[] = []
    const projectPath = this.deps.projectPath
    for (let attempt = 1; attempt <= VerificationAgent.MAX_PLAN_ATTEMPTS; attempt += 1) {
      const transcriptPath =
        attempt === 1
          ? input.transcriptPath
          : input.transcriptPath.replace(/\.jsonl$/, `-a${attempt}.jsonl`)
      const run = await this.session.send({
        prompt: verificationPlanPrompt(input) + feedback,
        timeoutMs: this.timeoutMs,
        transcriptPath,
        ...(input.signal ? { signal: input.signal } : {}),
      })
      if (run.status !== 'completed') {
        throw new MalformedError(`测试方案生成未完成（${run.status}）：${run.reason}`)
      }
      let plan: VerificationPlan
      try {
        plan = parseRequirementVerificationPlan(run.text)
      } catch (error) {
        const reason = `测试方案 JSON 畸形：${errorMessage(error)}`
        // 次数仍受 MAX_PLAN_ATTEMPTS 限制，连续畸形同样留证并阻断。
        failures.push(`第${attempt}次：${reason}`)
        feedback = [
          '',
          '',
          correctionIdentity(attempt),
          `上一次输出不是可解析的测试方案 JSON：${errorMessage(error)}`,
          '必须只输出一个 JSON 对象，不要代码围栏、注释或多余文字：scenarios 必须至少一个场景，每个场景必须带布尔 required，本阶段 checks 必须为空数组。',
          '结构参考：{"scenarios":[{"scenario":"...","acceptance_criterion":"...","method":"...","required":true,"checks":[]}]}',
        ].join('\n')
        continue
      }
      const issues = [
        ...validateRequirementVerificationPlan(input.analysis, plan),
        ...(projectPath !== undefined && projectPath !== ''
          ? validatePlanModuleDependencies(plan, {
              dependencies: installedDependencies(projectPath),
            })
          : []),
      ]
      if (issues.length === 0) return plan
      failures.push(`第${attempt}次：${issues.join('；')}`)
      feedback = [
        '',
        '',
        correctionIdentity(attempt),
        '上一次方案未通过覆盖校验。下列条目必须**逐字复制**到指定字段：',
        '保留全部标点与空格，不要改写、不要翻译、不要省略、不要用同义句概括；',
        '每条单独成句即可，可以在前面加“本场景验证：”。',
        ...issues.map((issue) => {
          const field = issue.startsWith('验证计划缺少验收标准')
            ? '`acceptance_criterion`'
            : issue.startsWith('验证计划缺少业务场景')
              ? '`scenario`'
              : '`scenario`、`acceptance_criterion` 或 `method`'
          return `- ${issue}（复制到 ${field} 字段）`
        }),
        '请补全后重新输出完整 JSON。',
      ].join('\n')
    }
    throw new MalformedError(`测试方案未覆盖需求说明：${failures.join('；')}`)
  }
}

function installedDependencies(projectPath: string): string[] {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(projectPath, 'package.json'), 'utf8'))
    if (typeof manifest !== 'object' || manifest === null) return []
    const fields: Record<string, unknown> = { ...manifest }
    const names: string[] = []
    for (const field of ['dependencies', 'devDependencies']) {
      const value = fields[field]
      if (typeof value === 'object' && value !== null) names.push(...Object.keys(value))
    }
    return names
  } catch {
    return []
  }
}
