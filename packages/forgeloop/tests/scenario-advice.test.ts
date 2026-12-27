import { describe, expect, it } from 'vitest'
import type { VerificationPlan } from '../src/domain/verification.js'
import { verificationPreparationPrompt } from '../src/runtime/verification-preparation-prompt.js'

describe('verification preparation prompt scenario boundaries', () => {
  it('renders optional scenarios as not mandatory with explicit coverage ids', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '必过主路径',
          acceptanceCriterion: '主路径成功',
          method: '运行主路径命令并核对输出',
          required: true,
          pointIds: ['BP-1'],
          acceptanceIds: ['AC-1'],
          checks: [
            {
              label: 'main-path',
              argv: ['node', 'verification/check.js'],
              expectedOutput: 'ok',
              expectFailure: false,
              category: 'acceptance',
            },
          ],
        },
        {
          scenario: '可选边界路径',
          acceptanceCriterion: '边界输入得到明确结果',
          method: '运行边界命令并核对输出',
          required: false,
          pointIds: ['BP-2'],
          acceptanceIds: ['AC-2'],
          checks: [
            {
              label: 'optional-edge',
              argv: ['node', 'verification/check.js', '--edge'],
              expectedOutput: 'rejected',
              expectFailure: false,
              category: 'integration',
            },
          ],
        },
      ],
    }

    const prompt = verificationPreparationPrompt({
      reqId: 'req-optional-1',
      candidateSha256: 'a'.repeat(64),
      plan,
      interfaceFacts: ['scripts.test: vitest run'],
    })

    expect(prompt).toContain('需求身份：req-optional-1')
    expect(prompt).toContain(`候选：${'a'.repeat(64)}`)
    expect(prompt).toContain('1. 场景：必过主路径')
    expect(prompt).toContain('2. 场景：可选边界路径')
    expect(prompt).toContain('验收标准：边界输入得到明确结果')
    expect(prompt).toContain('方法/预期：运行边界命令并核对输出')
    expect(prompt).toContain('必过：是')
    expect(prompt).toContain('必过：否')
    expect(prompt).toContain('覆盖：BP-1、AC-1')
    expect(prompt).toContain('覆盖：BP-2、AC-2')
    expect(prompt).toContain('- scripts.test: vitest run')
    expect(prompt).not.toContain('同一候选上一次测试执行未通过')
    expect(prompt).not.toContain('项目配置了确定性工程静态门禁命令')
  })

  it('keeps legacy coverage fallback, prior issue guidance and engineering checks', () => {
    const plan: VerificationPlan = {
      scenarios: [
        {
          scenario: '必过回归',
          acceptanceCriterion: '回归通过',
          method: '运行回归命令',
          required: true,
          checks: [
            {
              label: 'regression-main',
              argv: ['pnpm', 'run', 'check:static'],
              expectedOutput: '',
              expectFailure: false,
              category: 'regression',
            },
          ],
        },
        {
          scenario: '可选补充',
          acceptanceCriterion: '补充检查通过',
          method: '运行补充命令',
          required: false,
          checks: [
            {
              label: 'optional-main',
              argv: ['node', 'verification/extra.js'],
              expectedOutput: 'ok',
              expectFailure: false,
              category: 'integration',
            },
          ],
        },
      ],
    }

    const prompt = verificationPreparationPrompt({
      reqId: 'req-optional-2',
      candidateSha256: 'b'.repeat(64),
      plan,
      interfaceFacts: [],
      previousIssues: ['check-1（退出码 1）: 找不到入口'],
      engineeringCheck: ['pnpm', 'run', 'check:static'],
    })

    expect(prompt).toContain('1. 场景：必过回归')
    expect(prompt).toContain('2. 场景：可选补充')
    expect(prompt).toContain('必过：是')
    expect(prompt).toContain('必过：否')
    expect(prompt).toContain('覆盖：（旧文本覆盖）')
    expect(prompt).toContain('- （未发现 package.json scripts 或根目录说明）')
    expect(prompt).toContain('同一候选上一次测试执行未通过')
    expect(prompt).toContain('- check-1（退出码 1）: 找不到入口')
    expect(prompt).toContain(
      '项目配置了确定性工程静态门禁命令（与研发预检同源）：["pnpm","run","check:static"]',
    )
  })
})
