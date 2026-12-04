import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Database } from '../src/records/db.js'
import { RequirementHistoryStore } from '../src/records/requirement-history-store.js'

function store(): RequirementHistoryStore {
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-history-'))
  return new RequirementHistoryStore(Database.open(join(dir, 'records.sqlite')))
}

describe('requirement history fallbacks', () => {
  it('returns null for an unknown spec check and coerces malformed JSON to empty values', () => {
    const history = store()
    expect(history.specCheck('req-missing', 1)).toBeNull()

    history.recordChangeImpact({
      reqId: 'req-1',
      fromAnalysisVersion: 1,
      toAnalysisVersion: 2,
      fromRequirementVersion: 1,
      toRequirementVersion: 2,
      kind: 'invalid',
      changedGroups: ['BP-1'],
      changes: {
        addedPoints: ['BP-2'],
        changedPoints: [],
        removedPoints: [],
        addedAcceptance: [],
        changedAcceptance: [],
        removedAcceptance: [],
        resolvedClarifications: [],
        remainingClarifications: [],
        newClarifications: [],
        addedAssumptions: [],
        changedAssumptions: [],
      },
      createdAt: '2026-11-26T00:00:00.000Z',
    })
    history.db
      .prepare(
        "UPDATE requirement_change_impacts SET changes_json = 'null', changed_groups_json = '{}' , kind = 'other'",
      )
      .run()

    const record = history.changeImpacts('req-1').at(0)
    expect(record?.kind).toBe('none')
    expect(record?.changedGroups).toEqual([])
    expect(record?.changes.addedPoints).toEqual([])
    expect(record?.changes.addedAssumptions).toEqual([])
  })
})
