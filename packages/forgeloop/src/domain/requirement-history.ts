import type { SpecChangeKind, SpecChanges } from './spec.js'

export interface ChangeImpactRecord {
  readonly reqId: string
  readonly fromAnalysisVersion: number
  readonly toAnalysisVersion: number
  readonly fromRequirementVersion: number
  readonly toRequirementVersion: number
  readonly kind: SpecChangeKind
  readonly changedGroups: readonly string[]
  readonly changes: SpecChanges
  readonly createdAt: string
}

export interface SpecCheckRecord {
  readonly reqId: string
  readonly analysisVersion: number
  readonly findings: readonly string[]
  readonly checkedAt: string
}
