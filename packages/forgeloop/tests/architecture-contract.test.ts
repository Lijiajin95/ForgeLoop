import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  arrayFieldOf,
  numberFieldOf,
  parseJsonRecord,
  recordOf,
  requireValue,
} from './support/runtime.js'

const root = resolve(import.meta.dirname, '../../..')
let fixture = ''

beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'forgeloop-contract-'))
  const dependencies = join(fixture, 'node_modules')
  mkdirSync(dependencies)
  symlinkSync(
    realpathSync(join(root, 'node_modules/typescript')),
    join(dependencies, 'typescript'),
    'junction',
  )
  for (const path of [
    'packages/forgeloop/src',
    'packages/forgeloop/client.js',
    'packages/forgeloop/package.json',
    'packages/forgeloop/icon.svg',
    'packages/forgeloop/locale',
    'scripts/ts/contracts.ts',
    'scripts/ts/support',
    'contracts/architecture.json',
    'package.json',
    'pnpm-workspace.yaml',
    'scripts/docker/verification/Dockerfile',
    '.github/workflows/quality.yml',
    '.github/workflows/local-full.yml',
    '.github/workflows/local-win.yml',
    '.github/workflows/release.yml',
  ]) {
    const target = join(fixture, path)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(join(root, path), target, { recursive: true })
  }
})

afterEach(() => {
  rmSync(fixture, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function check(...args: string[]) {
  return spawnSync(process.execPath, [join(fixture, 'scripts/ts/contracts.ts'), ...args], {
    cwd: fixture,
    encoding: 'utf8',
  })
}

function addFile(path: string): void {
  const target = join(fixture, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, 'retired implementation fixture\n')
}

function addFileContent(path: string, content: string): void {
  const target = join(fixture, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

describe('retired implementation admission', () => {
  it('accepts the current TypeScript plugin without retired product paths', () => {
    const result = check()
    expect(result.status, result.stderr).toBe(0)
  })

  it.each([
    ['legacy', 'legacy/python/src/forgeloop/__init__.py'],
    ['src/forgeloop', 'src/forgeloop/__init__.py'],
    ['frontend', 'frontend/src/app.ts'],
    ['scripts/install_local_service.sh', 'scripts/install_local_service.sh'],
  ])('rejects reintroducing %s', (path, file) => {
    addFile(file)
    const result = check()
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain(path)
  })

  it('auto-discovers a new source file without a manual modules registration', () => {
    addFileContent('packages/forgeloop/src/domain/extra.ts', 'export const extra = 1\n')
    const result = check()
    expect(result.status, result.stderr).toBe(0)
  })

  it('reports unique local dependencies and distinguishes cross-layer dependencies', () => {
    const baseline = check('--metrics')
    expect(baseline.status, baseline.stderr).toBe(0)
    const before = parseJsonRecord(requireValue(baseline.stdout, '基线指标输出'))
    const beforeModules = numberFieldOf(before, 'moduleCount')
    const beforeDependencies = numberFieldOf(before, 'dependencyCount')
    const beforeCrossLayer = numberFieldOf(before, 'crossLayerDependencyCount')

    const domain = 'packages/forgeloop/src/domain/metrics-probe.ts'
    const runtime = 'packages/forgeloop/src/runtime/metrics-probe.ts'
    const workspace = 'packages/forgeloop/src/runtime/workspace.ts'
    addFileContent(domain, 'export const probe = 1\n')
    addFileContent(
      runtime,
      [
        "export { probe } from '../domain/metrics-probe.js'",
        "export const load = () => import('../domain/metrics-probe.ts')",
        "export { git } from './workspace.js'",
      ].join('\n'),
    )
    const result = check('--metrics', '--days', '7')
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject<Record<string, unknown>>({
      kind: 'architecture-metrics',
      schemaVersion: 1,
      window: { days: 7 },
      modules: beforeModules + 2,
      localEdges: beforeDependencies + 2,
      crossLayerEdges: beforeCrossLayer + 1,
      moduleCount: beforeModules + 2,
      dependencyCount: beforeDependencies + 2,
      crossLayerDependencyCount: beforeCrossLayer + 1,
      moduleGraph: expect.arrayContaining([
        { path: domain, layer: 'domain', dependsOn: [] },
        { path: runtime, layer: 'runtime', dependsOn: [domain, workspace] },
      ]),
    })
  })

  it('rejects a cross-layer import', () => {
    addFileContent(
      'packages/forgeloop/src/domain/bad-layer.ts',
      "import type { ForgeLoopRuntime } from '../runtime/service.js'\nexport type Bad = ForgeLoopRuntime\n",
    )
    const result = check('--metrics')
    expect(result.status, result.stderr).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('domain')
    expect(result.stderr).toContain('runtime')
  })
})

describe('architecture evidence', () => {
  it('reports a compliant source graph and its policy and source identities', () => {
    const result = check('--report')
    expect(result.status, result.stderr).toBe(0)
    const report = parseJsonRecord(result.stdout)
    expect(report).toMatchObject<Record<string, unknown>>({
      kind: 'architecture-report',
      schemaVersion: 1,
      status: 'passed',
      policySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      checkerSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      sourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      violations: [],
      errors: [],
    })
    expect(report['moduleGraph']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'packages/forgeloop/src/runtime/workspace.ts' }),
      ]),
    )
  })

  it('retains the graph and blocked edge when a candidate violates a rule', () => {
    const source = 'packages/forgeloop/src/domain/report-edge.ts'
    const target = 'packages/forgeloop/src/runtime/workspace.ts'
    addFileContent(source, "export { git } from '../runtime/workspace.js'\n")
    const result = check('--report')
    expect(result.status, result.stderr).toBe(1)
    const report = parseJsonRecord(result.stdout)
    expect(report).toMatchObject<Record<string, unknown>>({
      status: 'violations',
      errors: [],
      moduleGraph: expect.arrayContaining([{ path: source, layer: 'domain', dependsOn: [target] }]),
    })
    const violations = arrayFieldOf(report, 'violations')
    expect(violations).toHaveLength(1)
    const violation = recordOf(requireValue(violations[0]))
    expect(violation).toMatchObject({ rule: 'dependency-direction', source, target, line: 1 })
    expect(violation['id']).toMatch(/^[a-f0-9]{64}$/)
  })

  it('distinguishes an unavailable scan from a code violation', () => {
    addFileContent('contracts/architecture.json', '{')
    const result = check('--report')
    expect(result.status).toBe(2)
    expect(parseJsonRecord(result.stdout)).toMatchObject<Record<string, unknown>>({
      status: 'unavailable',
      policySha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      sourceSha256: null,
      violations: [],
      errors: [expect.any(String)],
    })
  })

  it('uses syntax to find imports and skips dependency-looking comments and strings', () => {
    const source = 'packages/forgeloop/src/domain/report-parser.ts'
    addFileContent(
      source,
      [
        "// export { git } from '../runtime/workspace.js'",
        'export const example = \'import("../runtime/workspace.js")\'',
        "export type Example = import('../domain/json.js').JsonObject",
      ].join('\n'),
    )
    const result = check('--report')
    expect(result.status, result.stderr).toBe(0)
    expect(parseJsonRecord(result.stdout)).toMatchObject<Record<string, unknown>>({
      status: 'passed',
      moduleGraph: expect.arrayContaining([
        { path: source, layer: 'domain', dependsOn: ['packages/forgeloop/src/domain/json.ts'] },
      ]),
    })
  })

  it('compares added and removed edges and keeps a moved violation under the same identity', () => {
    const domain = 'packages/forgeloop/src/domain/'
    const target = 'packages/forgeloop/src/runtime/workspace.ts'
    const invalid = "export { git } from '../runtime/workspace.js'\n"
    const baselineOnly = domain + 'baseline-only.ts'
    const shared = domain + 'shared-edge.ts'
    const candidateOnly = domain + 'candidate-only.ts'
    addFileContent(baselineOnly, invalid)
    addFileContent(shared, invalid)
    addFileContent('architecture-baseline.json', check('--report').stdout)
    addFileContent(baselineOnly, 'export const valid = 1\n')
    addFileContent(shared, '\n\n' + invalid)
    addFileContent(candidateOnly, invalid)
    addFileContent('architecture-candidate.json', check('--report').stdout)

    const comparison = check(
      '--compare',
      'architecture-baseline.json',
      'architecture-candidate.json',
    )
    expect(comparison.status, comparison.stderr).toBe(0)
    const outcome = parseJsonRecord(comparison.stdout)
    expect(outcome).toMatchObject<Record<string, unknown>>({
      kind: 'architecture-comparison',
      schemaVersion: 1,
      status: 'compared',
      edges: {
        added: [{ source: candidateOnly, target }],
        removed: [{ source: baselineOnly, target }],
      },
    })
    const violations = recordOf(outcome['violations'])
    for (const [key, source, line] of [
      ['introduced', candidateOnly, 1],
      ['persistent', shared, 3],
      ['resolved', baselineOnly, 1],
    ] as const) {
      const matches = arrayFieldOf(violations, key)
      expect(matches).toHaveLength(1)
      expect(matches[0]).toMatchObject({ source, target, line })
    }
  })

  it('reports an unavailable comparison when the rule version differs', () => {
    addFileContent('architecture-baseline.json', check('--report').stdout)
    const path = join(fixture, 'contracts/architecture.json')
    writeFileSync(path, readFileSync(path, 'utf8') + '\n', 'utf8')
    addFileContent('architecture-candidate.json', check('--report').stdout)

    const result = check('--compare', 'architecture-baseline.json', 'architecture-candidate.json')
    expect(result.status).toBe(2)
    expect(parseJsonRecord(result.stdout)).toMatchObject({
      status: 'incomparable',
      reason: 'policy-changed',
    })
  })

  it('reports an unavailable comparison when a snapshot cannot be assessed', () => {
    addFileContent('architecture-baseline.json', check('--report').stdout)
    const candidate = check('--report', '--target', join(fixture, 'missing'))
    expect(candidate.status).toBe(2)
    addFileContent('architecture-candidate.json', candidate.stdout)
    const result = check('--compare', 'architecture-baseline.json', 'architecture-candidate.json')
    expect(result.status).toBe(2)
    expect(parseJsonRecord(result.stdout)).toMatchObject({
      status: 'incomparable',
      reason: 'scan-unavailable',
    })
  })

  it('does not publish deltas for a different checker or malformed evidence', () => {
    const baseline = parseJsonRecord(check('--report').stdout)
    addFileContent('architecture-baseline.json', JSON.stringify(baseline))
    addFileContent(
      'architecture-candidate.json',
      JSON.stringify({ ...baseline, checkerSha256: '1'.repeat(64) }),
    )
    const different = check(
      '--compare',
      'architecture-baseline.json',
      'architecture-candidate.json',
    )
    expect(different.status).toBe(2)
    expect(parseJsonRecord(different.stdout)).toMatchObject({ reason: 'checker-changed' })

    addFileContent('architecture-candidate.json', JSON.stringify({ ...baseline, moduleGraph: [] }))
    const invalid = check('--compare', 'architecture-baseline.json', 'architecture-candidate.json')
    expect(invalid.status).toBe(2)
    expect(parseJsonRecord(invalid.stdout)).toMatchObject({ reason: 'invalid-report' })
  })

  it('reads the checker policy rather than the policy in the measured workspace', () => {
    const relative = 'packages/forgeloop/src/domain/report-target.ts'
    const target = join(fixture, 'candidate')
    cpSync(join(fixture, 'packages/forgeloop/src'), join(target, 'packages/forgeloop/src'), {
      recursive: true,
    })
    addFileContent('candidate/' + relative, "export { git } from '../runtime/workspace.js'\n")
    addFileContent('candidate/contracts/architecture.json', '{')
    const baseline = parseJsonRecord(check('--report').stdout)
    const result = check('--report', '--target', target)
    expect(result.status, result.stderr).toBe(1)
    const report = parseJsonRecord(result.stdout)
    expect(report['policySha256']).toEqual(baseline['policySha256'])
    expect(report['sourceSha256']).not.toEqual(baseline['sourceSha256'])
    expect(arrayFieldOf(report, 'violations')[0]).toMatchObject({
      rule: 'dependency-direction',
      source: relative,
    })
  })
})

describe('architecture boundaries', () => {
  it('rejects a source import cycle', () => {
    addFileContent(
      'packages/forgeloop/src/domain/cycle-a.ts',
      "import { b } from './cycle-b.js'\nexport const a = b\n",
    )
    addFileContent(
      'packages/forgeloop/src/domain/cycle-b.ts',
      "import { a } from './cycle-a.js'\nexport const b = a\n",
    )
    const result = check()
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('循环依赖')
    expect(result.stderr).toContain('cycle-a.ts')
  })

  it('rejects an endpoint added to the server allowlist without a dispatch branch', () => {
    const route = join(fixture, 'packages/forgeloop/src/runtime/board-route.ts')
    const source = readFileSync(route, 'utf8')
    const patched = source.replace(
      /const BOARD_ENDPOINTS = \[([^\]]*)\]/,
      (_match, body: string) => `const BOARD_ENDPOINTS = [${body}, 'fake']`,
    )
    expect(patched).not.toBe(source)
    writeFileSync(route, patched)
    const result = check()
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('fake')
  })

  it('rejects a model tool without the contract prefix', () => {
    const tools = join(fixture, 'packages/forgeloop/src/tools.ts')
    writeFileSync(tools, `${readFileSync(tools, 'utf8')}\nconst badTool = { name: 'bad_tool' }\n`)
    const result = check()
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('bad_tool')
    expect(result.stderr).toContain('forgeloop_')
  })

  it('rejects a session event that the client does not register', () => {
    const events = join(fixture, 'packages/forgeloop/src/session/events.ts')
    writeFileSync(
      events,
      `${readFileSync(events, 'utf8')}\nexport const EXTRA = 'plugin:forgeloop/extra'\n`,
    )
    const result = check()
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('plugin:forgeloop/extra')
  })

  it('rejects old active source even when a legacy snapshot is also present', () => {
    addFile('src/forgeloop/__init__.py')
    addFile('legacy/python/src/forgeloop/__init__.py')
    const result = check()
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('src/forgeloop')
  })

  describe('host side-effect modules in the domain layer', () => {
    it.each([
      ['bare fs import', "import { readFileSync } from 'fs'\n"],
      ['node:fs side-effect import', "import 'node:fs'\n"],
      ['fs/promises bare import', "import { readFile } from 'fs/promises'\n"],
      ['node:fs dynamic import', "export const load = () => import('node:fs')\n"],
      ['require form', "const fs = require('fs')\n"],
    ])('rejects %s', (_label, content) => {
      addFile('packages/forgeloop/src/domain/probe.ts')
      addFileContent('packages/forgeloop/src/domain/probe.ts', `${content}export const value = 1\n`)
      const result = check()
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('不得依赖宿主副作用模块')
    })

    it('accepts legal domain imports and other layers using fs', () => {
      addFileContent(
        'packages/forgeloop/src/domain/probe.ts',
        [
          "import { asRecord } from './json.js'",
          'export const value = asRecord({}) ?? {}',
          '',
        ].join('\n'),
      )
      addFileContent(
        'packages/forgeloop/src/records/probe.ts',
        ["import { readFileSync } from 'node:fs'", 'export const read = readFileSync', ''].join(
          '\n',
        ),
      )
      const result = check()
      expect(result.status, result.stderr).toBe(0)
    })
  })

  describe('Node 26 toolchain anchors', () => {
    function setWorkflowVersion(file: string, value: string): void {
      const path = join(fixture, file)
      const text = readFileSync(path, 'utf8')
      writeFileSync(path, text.replaceAll('node-version: 26', `node-version: ${value}`))
    }

    it('accepts anchors that all stay on Node 26', () => {
      const result = check()
      expect(result.status, result.stderr).toBe(0)
    })

    it('rejects a workflow anchored to another major version', () => {
      setWorkflowVersion('.github/workflows/quality.yml', '24')
      const result = check()
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('必须与 engines.node 同属 Node 26')
    })

    it('rejects a Docker base layer on another major version', () => {
      const path = join(fixture, 'scripts/docker/verification/Dockerfile')
      const text = readFileSync(path, 'utf8')
      writeFileSync(path, text.replace('node:26.', 'node:24.'))
      const result = check()
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('Dockerfile 基础层')
    })

    it('rejects two engines declarations that disagree', () => {
      const path = join(fixture, 'packages/forgeloop/package.json')
      const text = readFileSync(path, 'utf8')
      writeFileSync(path, text.replace('"node": ">=26.13.1"', '"node": ">=26.14.0"'))
      const result = check()
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('engines.node 下界不一致')
    })

    it('rejects an engine range that is not a fixed lower bound', () => {
      const path = join(fixture, 'package.json')
      const text = readFileSync(path, 'utf8')
      writeFileSync(path, text.replace('"node": ">=26.13.1"', '"node": "^26.13.1"'))
      const result = check()
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('必须是从 26 起的确切下界')
    })
  })
})
