import type { DatabaseSync } from 'node:sqlite'
import type { MappingDeclaration, SemanticRef } from '../domain/architecture-semantic-mapping.js'

export const ARCHITECTURE_SEMANTIC_REVIEWS_SCHEMA = `
CREATE TABLE IF NOT EXISTS architecture_semantic_reviews (
  revision INTEGER PRIMARY KEY,
  project TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  entry_version INTEGER NOT NULL,
  body_sha256 TEXT NOT NULL,
  original_path TEXT NOT NULL,
  candidate_digest TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('confirm','reject')),
  target_path TEXT NOT NULL,
  capability TEXT NOT NULL,
  component TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  source TEXT NOT NULL,
  reviewed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS architecture_review_window ON architecture_semantic_reviews(project,reviewed_at);
`

export interface ReviewKey {
  readonly id: string
  readonly version: number
  readonly digest: string
  readonly path: string
}

export interface SemanticReview extends ReviewKey {
  readonly revision: number
  readonly commit: string
  readonly action: string
  readonly target: string
  readonly capability: string
  readonly component: string
  readonly reason: string
  readonly reviewedAt: string
}

export function reviewKey(row: ReviewKey): string {
  return JSON.stringify([row.id, row.version, row.digest, row.path])
}

export function reviewHistory(db: DatabaseSync, project: string, cutoff: string): SemanticReview[] {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='architecture_semantic_reviews'",
      )
      .get()
  )
    return []
  const rows = db
    .prepare(
      `SELECT * FROM architecture_semantic_reviews WHERE project=? AND julianday(reviewed_at)<=julianday(?)
   AND actor GLOB 'web-session:?*' AND source='architecture-mapping-review' ORDER BY revision`,
    )
    .all(project, cutoff)
  return rows.map((row) => ({
    id: String(row['entry_id']),
    version: Number(row['entry_version']),
    digest: String(row['body_sha256']),
    path: String(row['original_path']),
    revision: Number(row['revision']),
    action: String(row['action']),
    commit: String(row['commit_sha']),
    target: String(row['target_path']),
    capability: String(row['capability']),
    component: String(row['component']),
    reason: String(row['reason']),
    reviewedAt: String(row['reviewed_at']),
  }))
}

export function appendReview(
  db: DatabaseSync,
  project: string,
  input: Omit<SemanticReview, 'revision'>,
  proof: { candidate: string; sessionId: string },
) {
  const child = db
    .prepare(
      'SELECT 1 FROM session_links WHERE child_session_id=? UNION ALL SELECT 1 FROM dev_sessions WHERE session_id=?',
    )
    .get(proof.sessionId, proof.sessionId)
  if (child) throw new Error('代理会话不可提交人工复核决定')
  db.prepare(
    `INSERT INTO architecture_semantic_reviews (project,commit_sha,entry_id,entry_version,body_sha256,original_path,candidate_digest,
   action,target_path,capability,component,reason,actor,source,reviewed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    project,
    input.commit,
    input.id,
    input.version,
    input.digest,
    input.path,
    proof.candidate,
    input.action,
    input.target,
    input.capability,
    input.component,
    input.reason,
    'web-session:' + proof.sessionId,
    'architecture-mapping-review',
    input.reviewedAt,
  )
}

export function reviewedMappings(decision: SemanticReview): MappingDeclaration[] {
  if (decision.action !== 'confirm') return []
  const file: SemanticRef = { kind: 'file', path: decision.target }
  const component: SemanticRef = { kind: 'component', id: decision.component }
  const capability: SemanticRef = { kind: 'capability', id: decision.capability }
  const pair = (from: SemanticRef, to: SemanticRef): MappingDeclaration => ({
    from,
    to,
    basis: 'confirmed-formal',
    declaredIn: { entryId: decision.id, version: decision.version },
    requirementIds: [decision.id],
    evidence: ['review:' + decision.revision + '@' + decision.commit, 'digest:' + decision.digest],
  })
  return [
    pair({ kind: 'requirement', id: decision.id }, file),
    pair(component, file),
    pair(capability, component),
  ]
}
