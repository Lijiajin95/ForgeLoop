export interface DeploymentIntentFact {
  readonly intentId: string
  readonly artifactSha256: string
  readonly state: string
}

export interface DeploymentIntentFacts {
  readonly enabled: boolean
  readonly artifactSha256: string
  readonly intents: readonly DeploymentIntentFact[]
}

export type DeploymentIntentDecision = { ok: true } | { ok: false; detail: string }

export function deploymentIntentDecision(facts: DeploymentIntentFacts): DeploymentIntentDecision {
  if (!facts.enabled) return { ok: true }
  const matching = facts.intents.filter((intent) => intent.artifactSha256 === facts.artifactSha256)
  if (matching.length === 0) return { ok: true }
  const latest = matching.reduce((left, right) => (right.intentId > left.intentId ? right : left))
  if (latest.state !== 'verified') {
    return {
      ok: false,
      detail: `部署意图 ${latest.intentId} 当前状态 ${latest.state}；部署意图未核对通过前不能做上线核对`,
    }
  }
  return { ok: true }
}
