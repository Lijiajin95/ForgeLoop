import {
  FORGELOOP_PRESET_DESCRIPTION,
  FORGELOOP_PRESET_ID,
  FORGELOOP_PRESET_NAME,
} from './intake.js'

import { errorMessage } from '../domain/errors.js'
import { asRecord } from '../domain/json.js'
import { PRODUCT_TOOL_ALLOWLIST } from '../domain/analysis.js'
import {
  FORGELOOP_OPS_PRESET,
  FORGELOOP_PRODUCT_PRESET,
  FORGELOOP_REVIEW_PRESET,
  FORGELOOP_ROUTER_PRESET,
  FORGELOOP_VERIFY_PRESET,
} from '../domain/agents.js'
import {
  VERIFICATION_CHECK_TOOL,
  VERIFICATION_CONTROL_TOOL,
  VERIFICATION_EVIDENCE_TOOL,
  VERIFICATION_MATERIAL_TOOL,
} from '../runtime/verification-checks.js'
import { OPS_ARTIFACT_TOOL_NAMES } from '../runtime/ops-artifacts.js'

type AnyRecord = Record<string, unknown>

export interface AgentPresetDefinitionLike {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly plugins: readonly unknown[]
}

export interface AgentPresetRegistryLike {
  register(definition: AgentPresetDefinitionLike): Promise<() => Promise<void>>
  composedPreset?(ctx: unknown): string | undefined
}

export interface PresetRegistration {
  readonly ok: boolean
  readonly reason: string
  readonly dispose?: () => Promise<void>
}

function serviceOf(ctx: AnyRecord, name: string): unknown {
  const getter = ctx['get']
  if (typeof getter === 'function') return Reflect.apply(getter, ctx, [name])
  return ctx[name]
}

export function presetRegistryOf(ctx: AnyRecord): AgentPresetRegistryLike | undefined {
  const registry = serviceOf(ctx, 'agentPresets')
  return isPresetRegistry(registry) ? registry : undefined
}

function isPresetRegistry(value: unknown): value is AgentPresetRegistryLike {
  const record = asRecord(value)
  if (record === undefined) return false
  if (typeof record['register'] !== 'function') return false
  const composedPreset = record['composedPreset']
  return composedPreset === undefined || typeof composedPreset === 'function'
}

export async function registerForgeLoopPreset(
  ctx: AnyRecord,
  log: (message: string) => void = () => undefined,
): Promise<PresetRegistration> {
  const registry = presetRegistryOf(ctx)
  if (!registry)
    return { ok: false, reason: '宿主没有 agentPresets 服务；ForgeLoop 业务会话 preset 未注册' }
  try {
    const dispose = await registry.register({
      id: FORGELOOP_PRESET_ID,
      name: FORGELOOP_PRESET_NAME,
      description: FORGELOOP_PRESET_DESCRIPTION,
      plugins: [],
    })
    return { ok: true, reason: '', dispose }
  } catch (error) {
    const reason = errorMessage(error)
    log(`注册 ForgeLoop 业务会话 preset 失败：${reason}`)
    return { ok: false, reason }
  }
}

/** 各原生子角色的 preset：只组合一个工具守卫，不创建第二份 ForgeLoop 运行时。 */
const SUBAGENT_PRESETS: ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly description: string
  readonly allow: readonly string[]
}> = [
  {
    id: FORGELOOP_PRODUCT_PRESET,
    name: 'ForgeLoop 产品分析',
    description: '产品分析与独立评审：只暴露只读业务工具',
    allow: PRODUCT_TOOL_ALLOWLIST,
  },
  {
    id: FORGELOOP_REVIEW_PRESET,
    name: 'ForgeLoop 独立评审',
    description: '需求与计划评审：不持有工具',
    allow: [],
  },
  {
    id: FORGELOOP_ROUTER_PRESET,
    name: 'ForgeLoop 研发路由',
    description: '研发会话路由：不持有工具',
    allow: [],
  },
  {
    id: FORGELOOP_VERIFY_PRESET,
    name: 'ForgeLoop 独立验证',
    description: '独立设计、执行检查与业务复审：只暴露登记检查和材料工具',
    allow: [
      VERIFICATION_CHECK_TOOL,
      VERIFICATION_MATERIAL_TOOL,
      VERIFICATION_CONTROL_TOOL,
      VERIFICATION_EVIDENCE_TOOL,
    ],
  },
  {
    id: FORGELOOP_OPS_PRESET,
    name: 'ForgeLoop 运维诊断',
    description: '运维诊断与中断复盘：只读取登记制品和日志',
    allow: OPS_ARTIFACT_TOOL_NAMES,
  },
]

export async function registerForgeLoopSubagentPresets(
  ctx: AnyRecord,
  log: (message: string) => void = () => undefined,
): Promise<PresetRegistration> {
  const registry = presetRegistryOf(ctx)
  if (!registry) {
    return { ok: false, reason: '宿主没有 agentPresets 服务；ForgeLoop 子 Agent preset 未注册' }
  }
  const disposers: Array<() => Promise<void>> = []
  try {
    for (const preset of SUBAGENT_PRESETS) {
      const dispose = await registry.register({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        plugins: [
          {
            id: `forgeloop-${preset.id.replace(/[^a-z0-9-]/gu, '-')}-guard`,
            name: 'forgeloop-dsh',
            config: { roleGuard: { allow: [...preset.allow] } },
          },
        ],
      })
      disposers.push(dispose)
    }
    return {
      ok: true,
      reason: '',
      dispose: async () => {
        for (const dispose of disposers.reverse()) await dispose().catch(() => undefined)
      },
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) await dispose().catch(() => undefined)
    const reason = errorMessage(error)
    log(`注册 ForgeLoop 子 Agent preset 失败：${reason}`)
    return { ok: false, reason }
  }
}

/** 兼容旧调用：只注册产品分析 preset。 */
export async function registerForgeLoopProductPreset(
  ctx: AnyRecord,
  log: (message: string) => void = () => undefined,
): Promise<PresetRegistration> {
  const registry = presetRegistryOf(ctx)
  if (!registry) {
    return { ok: false, reason: '宿主没有 agentPresets 服务；ForgeLoop 产品分析 preset 未注册' }
  }
  const preset = SUBAGENT_PRESETS.find((item) => item.id === FORGELOOP_PRODUCT_PRESET)
  if (!preset) return { ok: false, reason: 'ForgeLoop 产品分析 preset 定义缺失' }
  try {
    const dispose = await registry.register({
      id: preset.id,
      name: preset.name,
      description: preset.description,
      plugins: [
        {
          id: 'forgeloop-product-guard',
          name: 'forgeloop-dsh',
          config: { roleGuard: { allow: [...preset.allow] } },
        },
      ],
    })
    return { ok: true, reason: '', dispose }
  } catch (error) {
    const reason = errorMessage(error)
    log(`注册 ForgeLoop 产品分析 preset 失败：${reason}`)
    return { ok: false, reason }
  }
}
