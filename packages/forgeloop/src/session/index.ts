import type { ForgeLoopConfig } from '../config.js'
import { errorMessage } from '../domain/errors.js'
import { asRecord } from '../domain/json.js'
import type { ForgeLoopRuntime } from '../runtime/service.js'
import { createPluginLogger } from '../runtime/log.js'
import { FORGELOOP_ERROR_EVENT, appendSessionEvent } from './events.js'
import { installRecoveredPublisher } from './recovery.js'
import { installStagePublisher } from './stage-progress.js'
import {
  SessionIntake,
  isForgeLoopSession,
  type AgentViewLike,
  type PreStepDecision,
  type PreStepNext,
  type PreStepPayloadLike,
} from './intake.js'
import {
  presetRegistryOf,
  registerForgeLoopPreset,
  registerForgeLoopSubagentPresets,
  type PresetRegistration,
} from './preset.js'

type AnyRecord = Record<string, unknown>

export const UNBOUND_WORKSPACE_MESSAGE =
  '当前会话没有绑定 DSH 工作区：请先在某个工作区中新建 ForgeLoop 业务会话再提交需求；ForgeLoop 不跨工作区读写。'

export interface SessionTenant {
  readonly id: string
  readonly runtime: ForgeLoopRuntime
  readonly config: ForgeLoopConfig
}

export interface SessionTenantSource {
  forCwd(cwd: string): Promise<SessionTenant | undefined>
}

export interface SessionSurfaceOptions {
  readonly runtime?: ForgeLoopRuntime | undefined
  readonly config?: ForgeLoopConfig | undefined
  readonly log?: (message: string) => void
  readonly tenants?: SessionTenantSource | undefined
}

export interface SessionSurface {
  readonly intake: SessionIntake | undefined
  readonly ready: Promise<PresetRegistration>
  dispose(): Promise<void>
}

export function installSessionSurface(
  ctx: AnyRecord,
  options: SessionSurfaceOptions,
): SessionSurface {
  const loggerConfig = options.config ?? options.runtime?.config
  const logger = loggerConfig ? createPluginLogger(loggerConfig) : undefined
  const log =
    options.log ??
    ((message: string) => {
      logger?.warn(`[forgeloop] ${message}`)
    })
  const registry = presetRegistryOf(ctx)
  const presetOf = registry?.composedPreset
    ? (agent: AgentViewLike) => registry.composedPreset?.(agent.ctx)
    : undefined
  if (options.runtime !== undefined) {
    installRecoveredPublisher(ctx, options.runtime)
    installStagePublisher(ctx, options.runtime)
  }

  const intake =
    options.runtime !== undefined && options.config !== undefined
      ? new SessionIntake({
          runtime: options.runtime,
          config: options.config,
          log,
          presetOf,
        })
      : undefined

  const tenantIntakes = new Map<string, SessionIntake>()
  const intakeFor = (tenant: SessionTenant): SessionIntake => {
    const existing = tenantIntakes.get(tenant.id)
    if (existing) return existing
    const created = new SessionIntake({
      runtime: tenant.runtime,
      config: tenant.config,
      log,
      presetOf,
    })
    tenantIntakes.set(tenant.id, created)
    return created
  }

  const handleScoped = async (
    payload: PreStepPayloadLike,
    next: PreStepNext,
  ): Promise<PreStepDecision> => {
    const tenants = options.tenants
    if (!tenants) {
      if (intake) return intake.handlePreStep(payload, next)
      log('ForgeLoop 会话表面没有可用运行时：请检查工作区服务或单项目配置')
      return { kind: 'reject' }
    }
    const agent = payload.agent
    if (!isForgeLoopSession(agent, presetOf)) return next()
    const cwd = agent?.session?.header?.['cwd']
    const tenant = typeof cwd === 'string' && cwd ? await tenants.forCwd(cwd) : undefined
    if (!tenant) {
      appendSessionEvent(
        agent?.session,
        FORGELOOP_ERROR_EVENT,
        {
          eventId: `forgeloop:error:workspace:${payload.turn ?? 0}`,
          reqId: '',
          message: UNBOUND_WORKSPACE_MESSAGE,
          at: new Date().toISOString(),
        },
        log,
      )
      return { kind: 'reject' }
    }
    return intakeFor(tenant).handlePreStep(payload, next)
  }

  const disposers: Array<() => void> = []
  const on = asRecord(ctx)?.['on']
  if (typeof on === 'function') {
    const dispose: unknown = Reflect.apply(on, ctx, [
      'agent/pre-step',
      (payload: PreStepPayloadLike, next: PreStepNext) => handleScoped(payload, next),
    ])
    if (typeof dispose === 'function')
      disposers.push(() => {
        Reflect.apply(dispose, ctx, [])
      })
  } else {
    log('宿主没有 ctx.on，无法安装 agent/pre-step 输入接管')
  }

  let cancelled = false
  const isCancelled = (): boolean => cancelled
  let presetDispose: (() => Promise<void>) | undefined
  let productPresetDispose: (() => Promise<void>) | undefined
  let subagentReady: Promise<PresetRegistration> = Promise.resolve({
    ok: false,
    reason: 'preset 尚未注册',
  })
  const registerProductPresets = (): void => {
    subagentReady = registerForgeLoopSubagentPresets(ctx, log).then(async (result) => {
      if (result.ok && result.dispose) {
        if (cancelled) await result.dispose()
        else productPresetDispose = result.dispose
      }
      return result
    })
  }
  const registerBusiness = (): Promise<PresetRegistration> =>
    registerForgeLoopPreset(ctx, log)
      .then(async (result) => {
        if (result.ok && result.dispose) {
          if (cancelled) await result.dispose()
          else presetDispose = result.dispose
        }
        return result
      })
      .catch((error: unknown) => ({
        ok: false,
        reason: `preset 注册异常：${errorMessage(error)}`,
      }))
  const inject = asRecord(ctx)?.['inject']
  let ready: Promise<PresetRegistration>
  if (typeof inject === 'function') {
    const first = registerBusiness()
    ready = first
    void (async () => {
      let result = await first
      for (let attempt = 0; attempt < 120 && !result.ok && !isCancelled(); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        result = await registerBusiness()
      }
      if (result.ok && !isCancelled()) registerProductPresets()
    })()
  } else {
    ready = registerBusiness()
    registerProductPresets()
  }

  return {
    intake,
    ready,
    async dispose() {
      cancelled = true
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          continue
        }
      }
      /* v8 ignore next -- registerBusiness 内部已捕获注册失败，ready 不会 reject */
      await ready.catch(() => undefined)
      await subagentReady.catch(() => undefined)
      await presetDispose?.().catch(() => undefined)
      presetDispose = undefined
      /* v8 ignore next -- 子角色 preset 的 dispose 在 preset.ts 内逐项 catch，聚合 Promise 不会 reject */
      await productPresetDispose?.().catch(() => undefined)
      productPresetDispose = undefined
    },
  }
}
