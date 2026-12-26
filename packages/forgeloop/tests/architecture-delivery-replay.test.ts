import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { replayDelivery } from '../../../scripts/ts/architecture-delivery-replay.ts'
import { projectDeliveryCosts } from '../src/records/architecture-delivery.js'
import { SCHEMA } from '../src/records/db.js'

it('preserves blocked requirements, separates records from identities and rejects altered verification evidence', () => {
  const db = new DatabaseSync(':memory:')
  const out = new DatabaseSync(':memory:')
  try {
    db.exec(SCHEMA)
    const at = '2026-12-20T00:00:00Z'
    db.prepare(
      "INSERT INTO requirements(req_id,project,created_at,status) VALUES('r','p',?,'blocked')",
    ).run(at)
    const candidate = 'a'.repeat(64)
    for (const v of [1, 2])
      db.prepare(
        "INSERT INTO requirement_code_candidates(req_id,plan_version,candidate_version,candidate_sha256,requirement_version,diff_path,diff_sha256,created_at) VALUES('r',1,?,?,1,'',?,?)",
      ).run(v, candidate, 'b'.repeat(64), at)
    const raw = JSON.stringify({
      reqId: 'r',
      candidateSha256: candidate,
      planVersion: 1,
      requirementVersion: 1,
      verdict: 'block',
      commands: [{ durationMs: 8 }, { durationMs: 0, reusedFrom: 'earlier' }],
    })
    const digest = createHash('sha256').update(raw).digest('hex')
    db.prepare(
      "INSERT INTO requirement_verification_attempts(attempt_id,req_id,plan_version,candidate_sha256,attempt_number,requirement_version,verdict,report_json,report_path,report_sha256,evidence_dir,verified_at) VALUES ('a','r',1,?,1,1,'block',?,'',?,'',?)",
    ).run(candidate, raw, digest, at)
    const run = () => replayDelivery(db, out, 'run')
    expect(run()[0]).toMatchObject({
      status: 'blocked',
      candidateRecords: 2,
      candidates: 1,
      attempts: 1,
      committed: false,
      leadMs: null,
      files: null,
      commandMs: 8,
      reused: 1,
    })
    run()
    expect(out.prepare('select count(*) as n from architecture_delivery_replay').get()?.['n']).toBe(
      1,
    )
    db.prepare(
      "INSERT INTO requirements(req_id,project,created_at,status) VALUES('other','external',?,'committed')",
    ).run(at)
    const read = () => projectDeliveryCosts(db, 'p', { from: at, to: at })
    expect(read().items.map((item) => item.id)).toEqual(['r'])
    expect(read().items[0]).toMatchObject({
      attempts: 1,
      firstCandidateCommitted: false,
      files: null,
    })
    expect(
      projectDeliveryCosts(db, 'p', { from: null, to: '2026-12-19T00:00:00Z' }).items,
    ).toHaveLength(0)
    db.exec("update requirement_verification_attempts set report_json='{}'")
    expect(run).toThrow('摘要')
    expect(read().exclusions).toEqual([{ id: 'r', reason: '报告摘要不匹配' }])
    expect(out.prepare('select count(*) as n from architecture_delivery_replay').get()?.['n']).toBe(
      1,
    )
  } finally {
    db.close()
    out.close()
  }
})
