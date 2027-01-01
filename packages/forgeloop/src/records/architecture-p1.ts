import { deflateSync, inflateSync } from 'node:zlib'
import type { DatabaseSync } from 'node:sqlite'
import type {
  EvolutionHotspotFile,
  EvolutionHotspotReport,
  EvolutionPropagationReport,
} from '../domain/architecture-evolution.js'
import type { ArchitectureRiskDetection } from '../domain/architecture-risks.js'

export interface P1FileComplexity {
  readonly path: string
  readonly layer: string | null
  readonly sloc: number
  readonly functionCount: number
  readonly classCount: number
  readonly interfaceCount: number
  readonly typeAliasCount: number
  readonly publicExports: number
  readonly cyclomatic: {
    readonly sum: number
    readonly median: number | null
    readonly p90: number | null
    readonly p95: number | null
    readonly max: number | null
  }
  readonly cognitive: {
    readonly sum: number
    readonly median: number | null
    readonly p90: number | null
    readonly p95: number | null
    readonly max: number | null
  }
  readonly maxNestingDepth: number
  readonly hugeFunctionCount: number
  readonly hugeFunctionRatio: number | null
  readonly highComplexityFunctionCount: number
  readonly highComplexityFunctionRatio: number | null
  readonly highCognitiveFunctionCount: number
  readonly highCognitiveFunctionRatio: number | null
  readonly fanIn: number | null
  readonly fanOut: number | null
  readonly transitiveImpactedFiles: number | null
  readonly functions: readonly P1FunctionComplexity[]
}

export interface P1FunctionComplexity {
  readonly name: string
  readonly kind: string
  readonly async: boolean
  readonly line: number
  readonly endLine: number
  readonly sloc: number
  readonly parameterCount: number
  readonly cyclomaticComplexity: number
  readonly cognitiveComplexity: number
  readonly conditionalBranchCount: number
  readonly maxNestingDepth: number
  readonly returnPathCount: number
  readonly tryCatchCount: number
  readonly directCallCount: number
  readonly internalStateMutationCount: number
  readonly huge: boolean
  readonly highComplexity: boolean
  readonly highCognitive: boolean
}

export const ARCHITECTURE_P1_SCHEMA = `
CREATE TABLE IF NOT EXISTS architecture_p1_cache (
    project TEXT NOT NULL,
    scope TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    checksum TEXT NOT NULL,
    payload BLOB NOT NULL,
    PRIMARY KEY(project,scope,cache_key)
);
CREATE TABLE IF NOT EXISTS architecture_p1_snapshots (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, algorithm_version)
);
CREATE TABLE IF NOT EXISTS architecture_file_complexity (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    path TEXT NOT NULL,
    layer TEXT,
    sloc INTEGER NOT NULL,
    function_count INTEGER NOT NULL,
    class_count INTEGER NOT NULL,
    interface_count INTEGER NOT NULL,
    type_alias_count INTEGER NOT NULL,
    public_exports INTEGER NOT NULL,
    cyclomatic_sum INTEGER NOT NULL,
    cyclomatic_median REAL,
    cyclomatic_p90 REAL,
    cyclomatic_p95 REAL,
    cyclomatic_max INTEGER,
    cognitive_sum INTEGER NOT NULL,
    cognitive_median REAL,
    cognitive_p90 REAL,
    cognitive_p95 REAL,
    cognitive_max INTEGER,
    max_nesting_depth INTEGER NOT NULL,
    huge_function_count INTEGER NOT NULL,
    huge_function_ratio REAL,
    high_complexity_count INTEGER NOT NULL,
    high_complexity_ratio REAL,
    high_cognitive_count INTEGER NOT NULL,
    high_cognitive_ratio REAL,
    fan_in INTEGER,
    fan_out INTEGER,
    transitive_impacted_files INTEGER,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, path)
);
CREATE TABLE IF NOT EXISTS architecture_function_complexity (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    path TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    async INTEGER NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    sloc INTEGER NOT NULL,
    parameter_count INTEGER NOT NULL,
    cyclomatic INTEGER NOT NULL,
    cognitive INTEGER NOT NULL,
    conditional_branches INTEGER NOT NULL,
    max_nesting INTEGER NOT NULL,
    return_paths INTEGER NOT NULL,
    try_catch INTEGER NOT NULL,
    direct_calls INTEGER NOT NULL,
    state_mutations INTEGER NOT NULL,
    huge INTEGER NOT NULL,
    high_complexity INTEGER NOT NULL,
    high_cognitive INTEGER NOT NULL,
    PRIMARY KEY (project, commit_sha, path, ordinal)
);
CREATE TABLE IF NOT EXISTS architecture_evolution_windows (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    window_key TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, window_key)
);
CREATE TABLE IF NOT EXISTS architecture_evolution_hotspots (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    window_key TEXT NOT NULL,
    path TEXT NOT NULL,
    rank INTEGER NOT NULL,
    modification_frequency INTEGER NOT NULL,
    lines_added INTEGER,
    lines_removed INTEGER,
    code_churn INTEGER,
    relative_code_churn REAL,
    net_growth INTEGER,
    size_growth_rate REAL,
    complexity_growth REAL,
    complexity_growth_rate REAL,
    dependency_growth INTEGER,
    transitive_impact_growth INTEGER,
    consecutive_change_rounds INTEGER NOT NULL,
    trailing_change_rounds INTEGER NOT NULL,
    high_frequency INTEGER NOT NULL,
    high_complexity INTEGER,
    high_propagation INTEGER,
    high_frequency_high_complexity INTEGER NOT NULL,
    high_frequency_high_propagation INTEGER NOT NULL,
    co_change_count INTEGER NOT NULL,
    cross_component_co_change_ratio REAL,
    high_frequency_duration_days REAL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, window_key, path)
);
CREATE TABLE IF NOT EXISTS architecture_weighted_propagation (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    window_key TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    status TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, window_key)
);
CREATE TABLE IF NOT EXISTS architecture_risk_instances (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    finding_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    detection_object TEXT NOT NULL,
    status TEXT NOT NULL,
    classification TEXT NOT NULL,
    confidence_min REAL,
    confidence_max REAL,
    sustained_commit_count INTEGER NOT NULL DEFAULT 0,
    first_seen TEXT,
    last_seen TEXT,
    observed_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha, finding_id)
);
CREATE TABLE IF NOT EXISTS architecture_semantic_mappings (
    project TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, commit_sha)
);
CREATE TABLE IF NOT EXISTS architecture_p1_runs (
    project TEXT NOT NULL,
    ref_commit TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    PRIMARY KEY (project, ref_commit)
);
`

function parsed(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : undefined
}

const maxExpandedBytes = 32 * 1024 * 1024

function encodeWindow(value: object): string {
  const payload = JSON.stringify(value)
  if (payload.length < 2048 || Buffer.byteLength(payload) > maxExpandedBytes) return payload
  const compressed = deflateSync(payload, { level: 1 }).toString('base64')
  return compressed.length < payload.length ? JSON.stringify({ deflateV1: compressed }) : payload
}

function decodeWindow(value: unknown): unknown {
  const raw = parsed(value)
  if (raw === null || typeof raw !== 'object' || !('deflateV1' in raw)) return raw
  try {
    if (typeof raw.deflateV1 !== 'string') throw new Error('invalid encoding')
    const json = inflateSync(Buffer.from(raw.deflateV1, 'base64'), {
      maxOutputLength: maxExpandedBytes,
    })
    return JSON.parse(json.toString('utf8'))
  } catch {
    throw new Error('架构窗口记录损坏，请重新采集所选提交')
  }
}

export class ArchitectureP1Store {
  readonly db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.db = db
  }

  publishStaged(
    path: string,
    project: string,
    selection: string | { commit: string; selected: readonly string[]; cached?: readonly string[] },
    savePoint: () => void,
  ): void {
    const commit = typeof selection === 'string' ? selection : selection.commit
    const selected = typeof selection === 'string' ? [commit] : selection.selected
    if (!selected.includes(commit)) throw new Error('暂存清单缺少目标提交')
    const tables = [
      'architecture_p1_snapshots',
      'architecture_file_complexity',
      'architecture_function_complexity',
      'architecture_evolution_windows',
      'architecture_evolution_hotspots',
      'architecture_weighted_propagation',
      'architecture_risk_instances',
      'architecture_semantic_mappings',
      'architecture_p1_runs',
    ]
    this.db.prepare('ATTACH DATABASE ? AS staged_p1').run(path)
    try {
      const match = this.db
        .prepare(
          `SELECT 1 FROM staged_p1.architecture_p1_snapshots s JOIN staged_p1.architecture_p1_runs r
        ON s.project=r.project AND s.commit_sha=r.ref_commit AND s.generated_at=r.generated_at
        WHERE s.project=? AND s.commit_sha=? AND json_extract(s.payload_json,'$.commit')=s.commit_sha`,
        )
        .get(project, commit)
      if (!match) throw new Error('P1 暂存结果与项目或提交不匹配')
      this.db.exec('BEGIN IMMEDIATE')
      try {
        if (
          typeof selection !== 'string' &&
          selection.cached !== undefined &&
          selection.cached.length > 0
        )
          this.refreshRiskWindow(project, commit, selection.cached)
        for (const table of tables) {
          const key = table === 'architecture_p1_runs' ? 'ref_commit' : 'commit_sha'
          const keys = JSON.stringify(key === 'ref_commit' ? [commit] : selected)
          const filter = ' WHERE project=? AND ' + key + ' IN (SELECT value FROM json_each(?))'
          this.db.prepare('DELETE FROM main.' + table + filter).run(project, keys)
          this.db
            .prepare('INSERT INTO main.' + table + ' SELECT * FROM staged_p1.' + table + filter)
            .run(project, keys)
        }
        if (
          this.db
            .prepare('SELECT 1 FROM staged_p1.architecture_p1_cache WHERE project=?')
            .get(project)
        ) {
          this.db.prepare('DELETE FROM main.architecture_p1_cache WHERE project=?').run(project)
          this.db
            .prepare(
              'INSERT INTO main.architecture_p1_cache SELECT * FROM staged_p1.architecture_p1_cache WHERE project=?',
            )
            .run(project)
        }
        savePoint()
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    } finally {
      this.db.exec('DETACH DATABASE staged_p1')
    }
  }

  private refreshRiskWindow(project: string, commit: string, cached: readonly string[]) {
    const keys = JSON.stringify(cached)
    const filter = ' WHERE project=? AND commit_sha IN (SELECT value FROM json_each(?))'
    const update = this.db
      .prepare(
        `
      UPDATE main.architecture_p1_snapshots AS s
      SET payload_json=json_set(s.payload_json,'$.riskRows',r.rows,'$.riskActive',r.active,
        '$.riskNew',r.new_count,'$.riskSummary',json(r.summary))
      FROM staged_p1.risk_refresh AS r
      WHERE s.project=? AND r.project=s.project AND r.head=? AND r.commit_sha=s.commit_sha
      AND r.commit_sha IN (SELECT value FROM json_each(?))
      AND r.rows=(SELECT count(*) FROM staged_p1.architecture_risk_instances i WHERE i.project=r.project AND i.commit_sha=r.commit_sha)
    `,
      )
      .run(project, commit, keys)
    if (update.changes !== cached.length) throw new Error('缓存风险重放范围或明细不完整')
    this.db.prepare('DELETE FROM main.architecture_risk_instances' + filter).run(project, keys)
    this.db
      .prepare(
        'INSERT INTO main.architecture_risk_instances SELECT * FROM staged_p1.architecture_risk_instances' +
          filter,
      )
      .run(project, keys)
  }

  replaceSnapshot(input: {
    readonly project: string
    readonly commit: string
    readonly algorithmVersion: string
    readonly generatedAt: string
    readonly payload: unknown
  }): void {
    this.db
      .prepare(
        `INSERT INTO architecture_p1_snapshots
          (project, commit_sha, algorithm_version, generated_at, payload_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project, commit_sha, algorithm_version) DO UPDATE SET
           generated_at = excluded.generated_at,
           payload_json = excluded.payload_json`,
      )
      .run(
        input.project,
        input.commit,
        input.algorithmVersion,
        input.generatedAt,
        JSON.stringify(input.payload),
      )
  }

  snapshots(project: string, mainline = false, commit?: string) {
    const filter = commit === undefined ? '' : ' AND commit_sha = ?'
    return this.db
      .prepare(
        mainline
          ? `SELECT s.* FROM architecture_commit_points p JOIN architecture_p1_snapshots s USING(project,commit_sha) WHERE p.project=?${filter} ORDER BY p.position`
          : `SELECT * FROM architecture_p1_snapshots WHERE project = ?${filter}
         ORDER BY json_extract(payload_json, '$.committedAt'), commit_sha`,
      )
      .all(project, ...(commit === undefined ? [] : [commit]))
      .map((row) => ({
        commitSha: String(row['commit_sha']),
        algorithmVersion: String(row['algorithm_version']),
        generatedAt: String(row['generated_at']),
        payload: parsed(row['payload_json']),
      }))
  }

  snapshot(project: string, commit: string) {
    return this.snapshots(project, false, commit)[0] ?? null
  }

  private replaceRows(write: () => void) {
    this.db.exec('SAVEPOINT p1_replace')
    try {
      write()
      this.db.exec('RELEASE p1_replace')
    } catch (error) {
      this.db.exec('ROLLBACK TO p1_replace; RELEASE p1_replace')
      throw error
    }
  }

  replaceFileComplexity(project: string, commit: string, files: readonly P1FileComplexity[]): void {
    this.replaceRows(() => {
      this.db
        .prepare('DELETE FROM architecture_file_complexity WHERE project = ? AND commit_sha = ?')
        .run(project, commit)
      const insert = this.db.prepare(
        `INSERT INTO architecture_file_complexity
          (project, commit_sha, path, layer, sloc, function_count, class_count, interface_count,
           type_alias_count, public_exports, cyclomatic_sum, cyclomatic_median, cyclomatic_p90,
           cyclomatic_p95, cyclomatic_max, cognitive_sum, cognitive_median, cognitive_p90,
           cognitive_p95, cognitive_max, max_nesting_depth, huge_function_count,
           huge_function_ratio, high_complexity_count, high_complexity_ratio,
           high_cognitive_count, high_cognitive_ratio, fan_in, fan_out,
           transitive_impacted_files, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const file of files) {
        const { functions: _functions, ...summary } = file
        insert.run(
          project,
          commit,
          file.path,
          file.layer,
          file.sloc,
          file.functionCount,
          file.classCount,
          file.interfaceCount,
          file.typeAliasCount,
          file.publicExports,
          file.cyclomatic.sum,
          file.cyclomatic.median,
          file.cyclomatic.p90,
          file.cyclomatic.p95,
          file.cyclomatic.max,
          file.cognitive.sum,
          file.cognitive.median,
          file.cognitive.p90,
          file.cognitive.p95,
          file.cognitive.max,
          file.maxNestingDepth,
          file.hugeFunctionCount,
          file.hugeFunctionRatio,
          file.highComplexityFunctionCount,
          file.highComplexityFunctionRatio,
          file.highCognitiveFunctionCount,
          file.highCognitiveFunctionRatio,
          file.fanIn,
          file.fanOut,
          file.transitiveImpactedFiles,
          JSON.stringify(summary),
        )
      }
    })
  }

  files(project: string, commit: string) {
    return this.db
      .prepare(
        `SELECT payload_json FROM architecture_file_complexity WHERE project = ? AND commit_sha = ?
         ORDER BY path`,
      )
      .all(project, commit)
      .map((row) => parsed(row['payload_json']))
  }

  replaceFunctionComplexity(
    project: string,
    commit: string,
    entries: readonly {
      readonly path: string
      readonly ordinal: number
      readonly value: P1FunctionComplexity
    }[],
  ): void {
    this.replaceRows(() => {
      this.db
        .prepare(
          'DELETE FROM architecture_function_complexity WHERE project = ? AND commit_sha = ?',
        )
        .run(project, commit)
      const insert = this.db.prepare(
        `INSERT INTO architecture_function_complexity
          (project, commit_sha, path, ordinal, name, kind, async, start_line, end_line, sloc,
           parameter_count, cyclomatic, cognitive, conditional_branches, max_nesting, return_paths,
           try_catch, direct_calls, state_mutations, huge, high_complexity, high_cognitive)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const entry of entries)
        insert.run(
          project,
          commit,
          entry.path,
          entry.ordinal,
          entry.value.name,
          entry.value.kind,
          Number(entry.value.async),
          entry.value.line,
          entry.value.endLine,
          entry.value.sloc,
          entry.value.parameterCount,
          entry.value.cyclomaticComplexity,
          entry.value.cognitiveComplexity,
          entry.value.conditionalBranchCount,
          entry.value.maxNestingDepth,
          entry.value.returnPathCount,
          entry.value.tryCatchCount,
          entry.value.directCallCount,
          entry.value.internalStateMutationCount,
          Number(entry.value.huge),
          Number(entry.value.highComplexity),
          Number(entry.value.highCognitive),
        )
    })
  }

  functions(project: string, commit: string, path?: string) {
    const rows =
      path === undefined
        ? this.db
            .prepare(
              `SELECT * FROM architecture_function_complexity WHERE project = ? AND commit_sha = ?
               ORDER BY path, ordinal`,
            )
            .all(project, commit)
        : this.db
            .prepare(
              `SELECT * FROM architecture_function_complexity
               WHERE project = ? AND commit_sha = ? AND path = ? ORDER BY ordinal`,
            )
            .all(project, commit, path)
    return rows.map((row) => ({
      path: String(row['path']),
      ordinal: Number(row['ordinal']),
      name: String(row['name']),
      kind: String(row['kind']),
      async: Number(row['async']) === 1,
      startLine: Number(row['start_line']),
      endLine: Number(row['end_line']),
      sloc: Number(row['sloc']),
      parameterCount: Number(row['parameter_count']),
      cyclomatic: Number(row['cyclomatic']),
      cognitive: Number(row['cognitive']),
      conditionalBranches: Number(row['conditional_branches']),
      maxNesting: Number(row['max_nesting']),
      returnPaths: Number(row['return_paths']),
      tryCatch: Number(row['try_catch']),
      directCalls: Number(row['direct_calls']),
      stateMutations: Number(row['state_mutations']),
      huge: Number(row['huge']) === 1,
      highComplexity: Number(row['high_complexity']) === 1,
      highCognitive: Number(row['high_cognitive']) === 1,
    }))
  }

  replaceEvolution(
    project: string,
    commit: string,
    windowKey: string,
    report: EvolutionHotspotReport,
  ): void {
    this.replaceRows(() => {
      this.db
        .prepare(
          'DELETE FROM architecture_evolution_hotspots WHERE project = ? AND commit_sha = ? AND window_key = ?',
        )
        .run(project, commit, windowKey)
      const insert = this.db.prepare(
        `INSERT INTO architecture_evolution_hotspots
          (project, commit_sha, window_key, path, rank, modification_frequency, lines_added,
           lines_removed, code_churn, relative_code_churn, net_growth, size_growth_rate,
           complexity_growth, complexity_growth_rate, dependency_growth, transitive_impact_growth,
           consecutive_change_rounds, trailing_change_rounds, high_frequency, high_complexity,
           high_propagation, high_frequency_high_complexity, high_frequency_high_propagation,
           co_change_count, cross_component_co_change_ratio, high_frequency_duration_days,
           payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const file of report.files)
        insert.run(...hotspotValues(project, commit, windowKey, file))
      this.db
        .prepare(
          `INSERT INTO architecture_evolution_windows
            (project, commit_sha, window_key, algorithm_version, status, payload_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project, commit_sha, window_key) DO UPDATE SET
             algorithm_version = excluded.algorithm_version,
             status = excluded.status,
             payload_json = excluded.payload_json`,
        )
        .run(
          project,
          commit,
          windowKey,
          report.algorithmVersion,
          report.status,
          encodeWindow({
            ...report,
            files: report.files.slice(0, 50),
            coChanges: report.coChanges.slice(0, 50),
          }),
        )
    })
  }

  evolutionWindows(project: string, commit: string) {
    return this.db
      .prepare(
        'SELECT * FROM architecture_evolution_windows WHERE project = ? AND commit_sha = ? ORDER BY window_key',
      )
      .all(project, commit)
      .map((row) => ({
        windowKey: String(row['window_key']),
        algorithmVersion: String(row['algorithm_version']),
        status: String(row['status']),
        payload: decodeWindow(row['payload_json']),
      }))
  }

  evolutionHotspots(project: string, commit: string, windowKey: string) {
    return this.db
      .prepare(
        `SELECT * FROM architecture_evolution_hotspots
         WHERE project = ? AND commit_sha = ? AND window_key = ? ORDER BY rank`,
      )
      .all(project, commit, windowKey)
      .map((row) => decodeWindow(row['payload_json']))
  }

  replaceWeightedPropagation(
    project: string,
    commit: string,
    windowKey: string,
    report: EvolutionPropagationReport,
  ): void {
    this.db
      .prepare(
        `INSERT INTO architecture_weighted_propagation
          (project, commit_sha, window_key, algorithm_version, status, payload_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project, commit_sha, window_key) DO UPDATE SET
           algorithm_version = excluded.algorithm_version,
           status = excluded.status,
           payload_json = excluded.payload_json`,
      )
      .run(project, commit, windowKey, report.algorithmVersion, report.status, encodeWindow(report))
  }

  propagationWindows(project: string, commit: string, keys: readonly string[]) {
    const rows = this.db
      .prepare(
        `SELECT window_key,payload_json FROM architecture_weighted_propagation
   WHERE project=? AND commit_sha=? AND window_key IN (SELECT value FROM json_each(?))`,
      )
      .all(project, commit, JSON.stringify(keys))
    return new Map(
      rows.map((row) => [String(row['window_key']), decodeWindow(row['payload_json'])]),
    )
  }

  weightedPropagation(project: string, commit: string, windowKey: string) {
    return this.propagationWindows(project, commit, [windowKey]).get(windowKey) ?? null
  }

  replaceRisks(project: string, commit: string, detection: ArchitectureRiskDetection): void {
    this.replaceRows(() => {
      this.db
        .prepare('DELETE FROM architecture_risk_instances WHERE project = ? AND commit_sha = ?')
        .run(project, commit)
      const insert = this.db.prepare(
        `INSERT INTO architecture_risk_instances
          (project, commit_sha, finding_id, kind, detection_object, status, classification,
           confidence_min, confidence_max, sustained_commit_count, first_seen, last_seen,
           observed_at, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const finding of [
        ...detection.findings,
        ...detection.resolved,
        ...detection.unobserved.map((item) => ({ ...item, status: 'unobserved' })),
      ])
        insert.run(
          project,
          commit,
          finding.id,
          finding.kind,
          finding.detectionObject,
          finding.status,
          finding.classification,
          finding.confidence.min,
          finding.confidence.max,
          finding.sustainedCommitCount,
          finding.firstSeen,
          finding.lastSeen,
          finding.observedAt,
          JSON.stringify(finding),
        )
    })
  }

  risks(project: string, commit: string) {
    return this.db
      .prepare(
        'SELECT payload_json FROM architecture_risk_instances WHERE project = ? AND commit_sha = ? ORDER BY kind, detection_object',
      )
      .all(project, commit)
      .map((row) => parsed(row['payload_json']))
  }

  replaceSemanticMapping(
    project: string,
    commit: string,
    algorithmVersion: string,
    payload: unknown,
  ): void {
    this.db
      .prepare(
        `INSERT INTO architecture_semantic_mappings (project, commit_sha, algorithm_version, payload_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project, commit_sha) DO UPDATE SET
           algorithm_version = excluded.algorithm_version,
           payload_json = excluded.payload_json`,
      )
      .run(project, commit, algorithmVersion, JSON.stringify(payload))
  }

  semanticMapping(project: string, commit: string) {
    const row = this.db
      .prepare('SELECT * FROM architecture_semantic_mappings WHERE project = ? AND commit_sha = ?')
      .get(project, commit)
    return row === undefined ? null : parsed(row['payload_json'])
  }

  recordRun(input: {
    readonly project: string
    readonly refCommit: string
    readonly generatedAt: string
    readonly payload: unknown
  }): void {
    this.db
      .prepare(
        `INSERT INTO architecture_p1_runs (project, ref_commit, generated_at, payload_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(project, ref_commit) DO UPDATE SET
           generated_at = excluded.generated_at,
           payload_json = excluded.payload_json`,
      )
      .run(input.project, input.refCommit, input.generatedAt, JSON.stringify(input.payload))
  }

  runs(project: string, commit?: string) {
    const scoped = commit !== undefined
    return this.db
      .prepare(
        `SELECT * FROM architecture_p1_runs WHERE project = ?${scoped ? ' AND ref_commit = ?' : ''} ORDER BY ref_commit`,
      )
      .all(project, ...(scoped ? [commit] : []))
      .map((row) => ({
        refCommit: String(row['ref_commit']),
        generatedAt: String(row['generated_at']),
        payload: parsed(row['payload_json']),
      }))
  }
}

function hotspotValues(
  project: string,
  commit: string,
  windowKey: string,
  file: EvolutionHotspotFile,
): (string | number | null)[] {
  return [
    project,
    commit,
    windowKey,
    file.path,
    file.rank,
    file.modificationFrequency,
    file.linesAdded,
    file.linesRemoved,
    file.codeChurn,
    file.relativeCodeChurn,
    file.netGrowth,
    file.sizeGrowthRate,
    file.complexityGrowth,
    file.complexityGrowthRate,
    file.dependencyGrowth,
    file.transitiveImpactGrowth,
    file.consecutiveChangeRounds,
    file.trailingChangeRounds,
    Number(file.highFrequency),
    file.highComplexity === null ? null : Number(file.highComplexity),
    file.highPropagation === null ? null : Number(file.highPropagation),
    Number(file.highFrequencyHighComplexity),
    Number(file.highFrequencyHighPropagation),
    file.coChangeCount,
    file.crossComponentCoChangeRatio,
    file.highFrequencyDurationDays,
    encodeWindow(file),
  ]
}
