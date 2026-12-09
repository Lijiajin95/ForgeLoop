import { describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import type { AnalysisAttempt } from '../src/domain/analysis.js'

const BASE: AnalysisAttempt = {
  reqId: 'req-attempt',
  requirementVersion: 1,
  attempt: 1,
  kind: 'auto',
  outcome: 'failed',
  detail: '',
  model: 'model-a',
  promptVersion: 'v1',
  transcriptPath: '',
  toolCalls: [],
  createdAt: '2026-12-09T00:00:00.000Z',
}

function attemptOf(overrides: Partial<AnalysisAttempt> = {}): AnalysisAttempt {
  return { ...BASE, ...overrides }
}

describe('analysis attempt numbering', () => {
  it('调用方重复提交同一序号时自动顺延，不触发唯一约束', () => {
    const repo = new Repository(Database.open(':memory:'))
    repo.recordAnalysisAttempt(attemptOf({ attempt: 1, detail: '第一次' }))
    repo.recordAnalysisAttempt(attemptOf({ attempt: 1, detail: '重试却复用了同一序号' }))

    const rows = repo.analysisAttempts('req-attempt', 1)
    expect(rows.map((row) => row.attempt)).toEqual([1, 2])
    expect(rows[1]?.detail).toBe('重试却复用了同一序号')
  })

  it('序号不冲突时按调用方给出的值记录，包括乱序写入', () => {
    const repo = new Repository(Database.open(':memory:'))
    repo.recordAnalysisAttempt(attemptOf({ attempt: 5 }))
    repo.recordAnalysisAttempt(attemptOf({ attempt: 1 }))

    expect(repo.analysisAttempts('req-attempt', 1).map((row) => row.attempt)).toEqual([1, 5])
  })

  it('不同需求版本各自维护序号', () => {
    const repo = new Repository(Database.open(':memory:'))
    repo.recordAnalysisAttempt(attemptOf({ requirementVersion: 1, attempt: 1 }))
    repo.recordAnalysisAttempt(attemptOf({ requirementVersion: 2, attempt: 1 }))

    expect(repo.analysisAttempts('req-attempt', 1)).toHaveLength(1)
    expect(repo.analysisAttempts('req-attempt', 2)).toHaveLength(1)
  })
})
