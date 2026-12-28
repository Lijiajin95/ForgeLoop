import type { DatabaseSync } from 'node:sqlite'

const sources = [
  ['requirement_task_runs', 'tasks', 'updated_at'],
  ['requirement_code_candidates', 'candidates', 'created_at'],
  ['requirement_verification_attempts', 'verifications', 'verified_at'],
  ['requirement_business_reviews', 'reviews', 'reviewed_at'],
  ['requirement_candidate_builds', 'builds', 'built_at'],
  ['requirement_commits', 'commits', 'committed_at'],
  ['deployment_attempts', 'deployments', 'finished_at'],
] as const

function owner(table: string, alias: string) {
  return table === 'deployment_attempts'
    ? `deployment_intents r WHERE r.intent_id=${alias}.intent_id`
    : `requirements r WHERE r.req_id=${alias}.req_id`
}

function trigger(table: string, op: string, alias: string) {
  return `CREATE TRIGGER IF NOT EXISTS architecture_revision_${table}_${op}
 AFTER ${op} ON ${table} BEGIN
 INSERT INTO architecture_activity_revision(project,revision)
 SELECT r.project,1 FROM ${owner(table, alias)}
 ON CONFLICT(project) DO UPDATE SET revision=revision+1;
 END;`
}

export const ACTIVITY_SCHEMA = `
 CREATE TABLE IF NOT EXISTS architecture_activity_revision(project TEXT PRIMARY KEY,revision INTEGER NOT NULL);
 ${sources.map(([table]) => [trigger(table, 'INSERT', 'NEW'), trigger(table, 'UPDATE', 'NEW'), trigger(table, 'DELETE', 'OLD')].join('\n')).join('\n')}
`

export function activityRevision(db: DatabaseSync, project: string) {
  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='architecture_activity_revision'",
      )
      .get()
  )
    return ''
  return String(
    db
      .prepare('SELECT revision FROM architecture_activity_revision WHERE project=?')
      .get(project)?.['revision'] ?? '',
  )
}

const totals = sources
  .map(([table, kind, stamp]) => {
    const filter =
      table === 'deployment_attempts'
        ? "AND t.op='apply' AND t.state IN ('applied_pending_verify','failed')"
        : ''
    return `(SELECT COUNT(*) FROM ${table} t WHERE julianday(t.${stamp}) BETWEEN julianday(?1) AND julianday(?2) ${filter}
 AND EXISTS(SELECT 1 FROM ${owner(table, 't')} AND r.project=?3)) AS ${kind}`
  })
  .join(', ')

export function architectureActivity(
  db: DatabaseSync,
  project: string,
  range: { from: string | null; to: string },
) {
  return db
    .prepare('SELECT ' + totals)
    .all({ '?1': range.from ?? '0001-01-01T00:00:00Z', '?2': range.to, '?3': project })
    .reduce<Record<string, unknown>>((_result, row) => row, {})
}
