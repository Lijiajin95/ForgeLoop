import { RuleViolationError } from './errors.js'
import { asRecord } from './json.js'

export interface SubagentModelRoute {
  readonly provider: string
  readonly model: string
}

export interface SubagentModelSetting {
  readonly enabled: boolean
  readonly allowedModels: readonly SubagentModelRoute[]
  readonly defaultModel: SubagentModelRoute | null
}

export type SubagentSelection =
  | {
      readonly source: 'parent' | 'default' | 'requested'
      readonly provider: string
      readonly model: string
    }
  | { readonly source: 'none' }

export function modelRouteKey(route: SubagentModelRoute): string {
  return `${route.provider}\u0000${route.model}`
}

export function sameModelRoute(left: SubagentModelRoute, right: SubagentModelRoute): boolean {
  return left.provider === right.provider && left.model === right.model
}

function routeOf(value: unknown, field: string): SubagentModelRoute {
  const record = asRecord(value)
  if (record === undefined) {
    throw new RuleViolationError(`配置 ${field} 必须是 { provider, model } 对象`)
  }
  const provider = record['provider']
  const model = record['model']
  if (typeof provider !== 'string' || provider === '') {
    throw new RuleViolationError(`配置 ${field}.provider 必须是非空字符串`)
  }
  if (typeof model !== 'string' || model === '') {
    throw new RuleViolationError(`配置 ${field}.model 必须是非空字符串`)
  }
  return { provider, model }
}

function routesOf(value: unknown, field: string): readonly SubagentModelRoute[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new RuleViolationError(`配置 ${field} 必须是对象数组`)
  const seen = new Set<string>()
  const routes: SubagentModelRoute[] = []
  value.forEach((entry, index) => {
    const route = routeOf(entry, `${field}[${index}]`)
    const key = modelRouteKey(route)
    if (seen.has(key)) {
      throw new RuleViolationError(`配置 ${field} 重复了路由 ${route.provider}/${route.model}`)
    }
    seen.add(key)
    routes.push(route)
  })
  return routes
}

export function parseSubagentModelSetting(value: unknown): SubagentModelSetting {
  if (value === undefined) return { enabled: false, allowedModels: [], defaultModel: null }
  const record = asRecord(value)
  if (record === undefined) {
    throw new RuleViolationError('配置 agent.subagentModels 必须是对象')
  }
  const enabled = record['enabled']
  if (enabled !== undefined && typeof enabled !== 'boolean') {
    throw new RuleViolationError('配置 agent.subagentModels.enabled 必须是布尔值')
  }
  const defaultModel =
    record['defaultModel'] === undefined
      ? null
      : routeOf(record['defaultModel'], 'agent.subagentModels.defaultModel')
  return {
    enabled: enabled === true,
    allowedModels: routesOf(record['allowedModels'], 'agent.subagentModels.allowedModels'),
    defaultModel,
  }
}

function allowsRoute(setting: SubagentModelSetting, route: SubagentModelRoute): boolean {
  return setting.allowedModels.some((allowed) => sameModelRoute(allowed, route))
}

/**
 * 运行时优先采用 agent.provider/model，其次才是 defaultModel；启用白名单后，
 * 这条旧路由同样必须落在 allowedModels 内，否则会绕过授权。
 */
export function assertLegacyRouteAllowed(
  setting: SubagentModelSetting,
  legacy: SubagentModelRoute | null,
): void {
  if (!setting.enabled || legacy === null || allowsRoute(setting, legacy)) return
  throw new RuleViolationError(
    `配置 agent.provider/model ${legacy.provider}/${legacy.model} 未被 allowedModels 允许`,
  )
}

export function assertSubagentModelSetting(setting: SubagentModelSetting): void {
  if (!setting.enabled) return
  if (setting.allowedModels.length === 0) {
    throw new RuleViolationError('启用 agent.subagentModels 时至少要授权一条模型路由')
  }
  const defaultModel = setting.defaultModel
  if (defaultModel !== null && !allowsRoute(setting, defaultModel)) {
    throw new RuleViolationError(
      `配置 agent.subagentModels.defaultModel ${defaultModel.provider}/${defaultModel.model} 未被 allowedModels 允许`,
    )
  }
}

export interface SubagentSelectionRequest {
  readonly setting: SubagentModelSetting
  readonly parent: SubagentModelRoute | null
  readonly requested?: SubagentModelRoute | null
}

export function resolveSubagentSelection(request: SubagentSelectionRequest): SubagentSelection {
  const requested = request.requested ?? null
  if (requested !== null) {
    const allowed = request.setting.enabled
      ? allowsRoute(request.setting, requested)
      : request.parent !== null && sameModelRoute(request.parent, requested)
    if (!allowed) {
      throw new RuleViolationError(
        `子 Agent 模型路由 ${requested.provider}/${requested.model} 未被当前 agent.subagentModels 配置允许`,
      )
    }
    return { source: 'requested', provider: requested.provider, model: requested.model }
  }
  const parent = request.parent
  if (parent !== null) return { source: 'parent', provider: parent.provider, model: parent.model }
  const fallback = request.setting.defaultModel
  if (fallback !== null)
    return { source: 'default', provider: fallback.provider, model: fallback.model }
  return { source: 'none' }
}
