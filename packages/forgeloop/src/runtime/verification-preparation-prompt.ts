import type { VerificationPlan } from '../domain/verification.js'

export function verificationPreparationPrompt(input: {
  readonly reqId: string
  readonly candidateSha256: string
  readonly plan: VerificationPlan
  readonly interfaceFacts: readonly string[]
  readonly previousIssues?: readonly string[]
  readonly engineeringCheck?: readonly string[]
}): string {
  const design = input.plan.scenarios
    .map(
      (scenario, index) =>
        `${index + 1}. 场景：${scenario.scenario}
验收标准：${scenario.acceptanceCriterion}
方法/预期：${scenario.method}
必过：${scenario.required ? '是' : '否'}
覆盖：${[...(scenario.pointIds ?? []), ...(scenario.acceptanceIds ?? [])].join('、') || '（旧文本覆盖）'}`,
    )
    .join('\n')
  return `你是 ForgeLoop 的测试 Agent。候选已经固定。现在只做执行准备：依据下面研发前固定的业务设计，以及候选工程公开的只读接口，准备稍后由运行时执行的命令；不要执行命令、不要读取源码、不要修改任何文件。

需求身份：${input.reqId}
候选：${input.candidateSha256}

研发前固定的验证设计：
${design}

候选公开接口（只读）：
${input.interfaceFacts.map((fact) => `- ${fact}`).join('\n') || '- （未发现 package.json scripts 或根目录说明）'}
${
  input.previousIssues && input.previousIssues.length > 0
    ? `
同一候选上一次测试执行未通过；下面是运行时真实得到的阻断原因与输出摘录：
${input.previousIssues.map((issue) => `- ${issue}`).join('\n')}

这些证据说明上一版命令或验证脚本本身有问题（例如找不到入口、错误对照没有真正失败、命令改动了候选、脚本自身报错）。请据此修正命令与脚本，再给出完整 JSON；不要原样重复已经失败的命令或同一套入口猜测。
`
    : ''
}

只输出一个 JSON 对象：
{"scenarios":[{"scenario":"设计里的场景原文","checks":[{"label":"全局唯一标签","argv":["可执行程序","参数"],"expected_output":"输出中逐字出现的片段，可省略","category":"acceptance","expect_failure":false}]}]}

通过校验的最小示例（仅示意结构，必须替换为真实命令）：
{"scenarios":[{"scenario":"设计里的场景原文","checks":[
{"label":"acceptance-main","argv":["node","verification/check.js"],"expected_output":"ok","category":"acceptance","expect_failure":false},
{"label":"acceptance-main-counter","argv":["node","verification/check.js","--invalid"],"expected_output":"INVALID_INPUT","category":"regression","expect_failure":true}]}]}

规则：
- 每个场景必须原样返回，checks 覆盖该场景的预期；每个必过场景至少一条正向 acceptance 检查，并至少一条 \`expect_failure: true\` 的错误对照。错误对照须用同一业务入口处理无效输入、缺失文件或越权操作，预先在 expected_output 声明可核对的业务错误码或原文。必须非零退出且实际输出包含该标记。禁止固定打印错误、直接指定失败退出码或靠脚本异常制造失败。
- 命令总数 1 到 30 条，label 全局唯一；同一场景内合并同类检查，单场景不超过 5 条，避免为每个条目单独造命令。优先引用公开 scripts、bin 或已有测试入口，不按实现细节猜内部函数。
- 命令不得交互、联网或修改候选；需要脚本时在 argv 中明确引用 \`verification/\` 下的路径；方案通过校验后再按提示写入材料，运行时将自动执行全部检查。
${
  input.engineeringCheck !== undefined && input.engineeringCheck.length > 0
    ? `- 项目配置了确定性工程静态门禁命令（与研发预检同源）：${JSON.stringify(input.engineeringCheck)}。验证计划必须至少有一条 category=regression 的检查直接运行它（label 例 engineering-static，argv 原样使用该数组，expect_failure=false）；类型检查、测试类型检查、循环依赖、预算等通用工程检查不得另写脚本重复实现。\n`
    : ''
}
- 正向 acceptance 必须真实调用候选业务入口并检查运行时结果（说明文本、状态、记录）；不得读候选源码文本、正则匹配源码字面量当验收证据——源码里的插值变量或空格与运行结果不同，会误伤正确实现。源码字面量只可作 artifact 类补充。
- 回归检查只引用与本次改动相关的既有测试文件或 package.json 已有的快速入口；不要把整仓 \`pnpm test\` / \`vitest run\` 当成一条回归命令（慢，且包含与本需求无关的既有失败）。
- 过滤测试文件时不要把文件放在 \`--\` 之后：本仓库 \`pnpm ... run test -- tests/x.test.ts\` 不会过滤（vitest 会跑全量套件）；直接写 \`pnpm --filter forgeloop-dsh run test tests/x.test.ts\` 或 \`pnpm --filter forgeloop-dsh exec vitest run tests/x.test.ts\`。
- 候选没有公开 scripts 或 bin 时，用公开接口事实里的真实文件作为入口，不要扫描猜测。
- 候选工作区是已提交的固定快照，\`git status\` 干净；范围检查应与基线提交比较，不能依赖未提交改动。
- 异常/边界断言必须自建临时输入，不能依赖候选仓库当前状态。
- 如果是同一候选的重验并修改了上一版验证计划（命令/脚本/断言），必须在 JSON 顶层提供 "change_reason"：说明上一轮失败原因、为什么这样改、如何保证必要业务断言与覆盖不降低；未提供将被阻断。
- 历史失败的正向检查必须在本轮重新执行原检查（相同 argv）并通过。仅提供说明或其他命令成功不能关闭失败；如需修复测试材料，保留原检查入口和必要断言。
- 执行准备结果会与研发前设计合并，编号和原文不得改写。`
}
