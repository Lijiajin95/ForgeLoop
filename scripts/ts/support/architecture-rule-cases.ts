import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { asRecord } from '../../../packages/forgeloop/src/domain/json.ts'
import type {
  MappingDeclaration,
  TestEvidence,
} from '../../../packages/forgeloop/src/domain/architecture-semantic-mapping.ts'

export const ruleCases = [
  {
    id: 'rules.installable-delivery',
    version: 1,
    digest: '477be6700bf1cd736440162f0b5dd2bd5d9b3db1107eb07b0535cb9366cd462d',
    cases: [
      {
        path: 'tests/installable-delivery.test.ts',
        name: 'installable delivery verdict > lists every missing material in a stable order',
      },
      {
        path: 'tests/installable-delivery.test.ts',
        name: 'installable delivery record > refuses material that belongs to an older requirement version',
      },
    ],
  },
  {
    id: 'rules.delivery-metrics',
    version: 1,
    digest: '535a87522ef844c4313a7372dbd1763a38469ae72a2f84e8b0fec761e81b713b',
    cases: [
      {
        path: 'tests/delivery-metrics.test.ts',
        name: 'delivery metrics domain > groups by acceptance date and keeps failed, blocked and cancelled requirements in the denominator',
      },
      {
        path: 'tests/delivery-metrics.test.ts',
        name: 'delivery metrics domain > does not count a delivery bound to an older requirement version or one after the cutoff',
      },
    ],
  },
  {
    id: 'rules.human-intervention-interval',
    version: 1,
    digest: 'be0a439fa4c67a3b9d6768399072307ec00c94b0c638a43654b688b32ae4b247',
    cases: [
      {
        path: 'tests/delivery-metrics.test.ts',
        name: 'delivery metrics domain > merges overlapping handling intervals per actor and reports unknown durations',
      },
    ],
  },
  {
    id: 'ops.logging.secret-redaction',
    version: 1,
    digest: 'a06a7e0cc6d0b6105ceddef39e4e72794c801019707b3f56bec5873d56483906',
    cases: [
      {
        path: 'tests/log.test.ts',
        name: 'plugin logger > records correlation fields, error stacks and redacts secrets',
      },
    ],
  },
  {
    id: 'rules.library-rebuild-safe-publish',
    version: 1,
    digest: '985cdc8e4b7b59974bcceae5f039c2c3687592a24aed022163dd0153a2d675ac',
    cases: [
      {
        path: 'tests/library-rebuild.test.ts',
        name: 'rebuild planning against the existing library > never overwrites a confirmed or manually authored entry',
      },
    ],
  },
  {
    id: 'intake.document-path-safety',
    version: 1,
    digest: '4702e1aee28369a6c3fef24db6913fa576abd0d6c9a09e58686aa02f2a2e9098',
    cases: [
      {
        path: 'tests/design-document.test.ts',
        name: 'design document intake > rejects unusable document references without creating a requirement',
      },
    ],
  },
  {
    id: 'intake.document-submission',
    version: 1,
    digest: 'f0c9c4a51f209c02ac446f4bfb2eb8f7bf000a2a95bf7952de07cdd14413c8df',
    cases: [
      {
        path: 'tests/design-document.test.ts',
        name: 'design document intake > creates one requirement from a project document and snapshots it',
      },
      {
        path: 'tests/design-document.test.ts',
        name: 'design document intake > appends a new requirement version when the document is revised',
      },
    ],
  },
  {
    id: 'library.rebuild-single-run',
    version: 1,
    digest: '7bd3474e00b2f9ba4aa43a11bc1d15c616f48b69a6fb996694f981e9901386f5',
    cases: [
      {
        path: 'tests/library-rebuild-runtime.test.ts',
        name: 'library rebuild run > rejects a second run while one is active',
      },
    ],
  },
  {
    id: 'rules.library-rebuild-evidence-sources',
    version: 1,
    digest: '3816b9843f3f1418b52307840d91dc24544cc084587dbf492cc4ad1c1124262e',
    cases: [
      {
        path: 'tests/library-extract.test.ts',
        name: 'multi-source extraction > redacts before bounding a document and omits headings outside the excerpt',
      },
    ],
  },
  {
    id: 'rules.tool-allowlist-fail-closed',
    version: 1,
    digest: '42c96062b93b072911348822f70c9c25dd8b8987448949e522b63bb497e41fad',
    cases: [
      {
        path: 'tests/native-agent-runner-extra.test.ts',
        name: 'restrictToolNames > denies every registered tool when no allowlist is given',
      },
    ],
  },
  {
    id: 'rules.ops-registered-only',
    version: 1,
    digest: 'c69db8146c4a5d17890551b7bfb5b851bc3e3baa68ccf3d2d461bc1f1e767bec',
    cases: [
      {
        path: 'tests/ops-artifacts.test.ts',
        name: 'artifact logs > reports unknown artifacts, unknown logs, bad bounds and unreadable files',
      },
    ],
  },
  {
    id: 'rules.workspace-tenant-lifecycle',
    version: 1,
    digest: 'ad2c53c272a1e3e613bb155a7cdeb12c05af5967dbda93fcd0a7fcbe8b7a5544',
    cases: [
      {
        path: 'tests/workspace-tenants.test.ts',
        name: 'workspace tenant binding > creates exactly one runtime and coordinator per workspace',
      },
      {
        path: 'tests/workspace-tenants.test.ts',
        name: 'workspace tenant binding > derives an isolated project, record root and deployment root per workspace',
      },
    ],
  },
  {
    id: 'project.config-overrides',
    version: 1,
    digest: '566ca4549bb29faa025ca14aa0b96568b7e8ef888c38a3b73c65cfe7a92736b7',
    cases: [
      {
        path: 'tests/project-profile.test.ts',
        name: 'project profile > merges deployment fields declared by the project with the global section',
      },
      {
        path: 'tests/project-profile.test.ts',
        name: 'project profile > merges ops fields declared by the project with the global section',
      },
    ],
  },
  {
    id: 'verification.blackbox-evidence',
    version: 1,
    digest: '2fe61da266ae02540e04458992dab4620c33dfc5144967c0ab2f711b201e49d0',
    cases: [
      {
        path: 'tests/verification-blackbox-path.test.ts',
        name: 'black box verification path > hands the delivered candidate to the restricted session and reports success',
      },
    ],
  },
  {
    id: 'rules.archive-requirement-evidence-binding',
    version: 1,
    digest: '467cdc7ea3affaed55026b1e8a212c7d157e1ee67d9a098c4aa61379d3b718ae',
    cases: [
      {
        path: 'tests/m1-archive.test.ts',
        name: 'run evidence archive > checks verification and deployment records when a requirement is given',
      },
    ],
  },
]

function rowsFor(raw: string, project: string, commit: string): unknown[] {
  const payload = asRecord(JSON.parse(raw))
  if (
    payload?.['schemaVersion'] !== 1 ||
    payload['kind'] !== 'vitest-rule-cases' ||
    payload['project'] !== project ||
    payload['commit'] !== commit ||
    !Array.isArray(payload['cases'])
  )
    return []
  return payload['cases']
}

function qualified(rule: (typeof ruleCases)[number], links: readonly MappingDeclaration[]) {
  return links.some(
    ({ from, to, basis, declaredIn, evidence }) =>
      basis === 'confirmed-formal' &&
      from.kind === 'rule' &&
      from.id === rule.id &&
      to.kind === 'file' &&
      declaredIn?.entryId === rule.id &&
      declaredIn.version === rule.version &&
      evidence?.includes('digest:' + rule.digest) === true,
  )
}

export function recordedRuleTests(
  root: string | null,
  project: string,
  commit: string,
  links: readonly MappingDeclaration[],
): TestEvidence[] {
  if (root === null || links.length === 0 || !/^[-a-zA-Z0-9_]+$/.test(project)) return []
  const file = join(root, 'projects', project, 'records.sqlite')
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    if (
      !db
        .prepare(
          "select 1 from sqlite_master where type='table' and name='architecture_metric_evidence'",
        )
        .get()
    )
      return []
    const receipt = db
      .prepare(
        `SELECT s.payload_json,s.sha256,e.observed_at FROM architecture_metric_evidence e JOIN architecture_measurement_sources s
 ON e.commit_sha=s.commit_sha AND e.project=s.project AND s.sha256=e.source_sha256 AND s.kind='audit'
 WHERE e.metric_key='rule-test-execution' AND e.project=? AND e.commit_sha=?`,
      )
      .get(project, commit)
    if (!receipt) return []
    const raw = String(receipt['payload_json'])
    if (createHash('sha256').update(raw).digest('hex') !== receipt['sha256']) return []
    const rows = rowsFor(raw, project, commit).map(asRecord)
    return matchedCases(rows, links, String(receipt['observed_at']))
  } finally {
    db.close()
  }
}

function matchedCases(
  rows: readonly (Record<string, unknown> | undefined)[],
  links: readonly MappingDeclaration[],
  observedAt: string,
) {
  const results: TestEvidence[] = []
  for (const rule of ruleCases) {
    if (!qualified(rule, links)) continue
    for (const { name, path } of rule.cases) {
      const found = rows.filter(
        (item) =>
          item?.['ruleId'] === rule.id &&
          item['digest'] === rule.digest &&
          item['version'] === rule.version &&
          item['testPath'] === path &&
          item['caseName'] === name,
      )
      if (found.length !== 1) continue
      const status = found[0]?.['status']
      if (
        status === 'passed' ||
        status === 'failed' ||
        status === 'unknown' ||
        status === 'skipped'
      )
        results.push({
          testPath: path,
          caseName: name,
          status,
          observedAt: observedAt,
          covers: [{ kind: 'rule', id: rule.id }],
        })
    }
  }
  return results
}
