#!/usr/bin/env node
/**
 * 架构契约校验（TypeScript）。
 *
 * 契约只描述稳定规则：分层、允许的依赖方向、外部表面、退役路径。
 * 源码文件、工具名和 Web 端点从实现自动发现，避免“新增文件先登记”的重复维护。
 * 用法：node scripts/ts/contracts.ts [--metrics | --report [--target <目录>]]
 *       node scripts/ts/contracts.ts --compare <基线报告> <候选报告> [--markdown]
 */

import { existsSync, readFileSync, readdirSync, statSync, writeSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { waitPrimitiveIssues } from '../../packages/forgeloop/src/domain/wait-primitives.ts'
import { inspectArchitecture } from './support/architecture.ts'
import {
  architectureComparisonMarkdown,
  architectureFitness,
  compareArchitectureReports,
} from './support/architecture-history.ts'
import { requireValue } from './support/runtime.ts'

import { parseImagePin } from './verification-image.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const ARCHITECTURE_POLICY = join(ROOT, 'contracts', 'architecture.json')
const failures: string[] = []

function fail(message: string): void {
  failures.push(message)
}

function printArchitectureReport(): number {
  const targetIndex = process.argv.indexOf('--target')
  const target = targetIndex === -1 ? ROOT : process.argv[targetIndex + 1]
  if (target === undefined || target.startsWith('--')) {
    writeSync(
      1,
      `${JSON.stringify({
        kind: 'architecture-report',
        schemaVersion: 1,
        status: 'unavailable',
        errors: ['--target 需要目录'],
        fitnessFunctions: architectureFitness(null),
      })}\n`,
    )
    return 2
  }
  const report = inspectArchitecture(target, ARCHITECTURE_POLICY)
  const fitnessFunctions = architectureFitness(
    report.status === 'unavailable' ? null : report.violations,
  )
  // 报告常超过 64KB：同步写入 fd 1，避免 process.exit 截断管道里尚未刷出的内容。
  writeSync(1, `${JSON.stringify({ ...report, fitnessFunctions }, null, 2)}\n`)
  return report.status === 'violations' ? 1 : report.status === 'unavailable' ? 2 : 0
}

function printArchitectureComparison(index: number): number {
  try {
    const baselinePath = requireValue(process.argv[index + 1], '基线报告路径')
    const candidatePath = requireValue(process.argv[index + 2], '候选报告路径')
    const baseline: unknown = JSON.parse(readFileSync(baselinePath, 'utf8'))
    const candidate: unknown = JSON.parse(readFileSync(candidatePath, 'utf8'))
    const comparison = compareArchitectureReports(baseline, candidate)
    if (process.argv.includes('--markdown')) {
      writeSync(1, architectureComparisonMarkdown(comparison))
    } else {
      writeSync(1, `${JSON.stringify(comparison, null, 2)}\n`)
    }
    return comparison.status === 'incomparable' ? 2 : 0
  } catch (error) {
    writeSync(
      1,
      `${JSON.stringify(
        {
          kind: 'architecture-comparison',
          schemaVersion: 1,
          status: 'incomparable',
          reason: 'invalid-report',
          detail: messageOf(error),
        },
        null,
        2,
      )}\n`,
    )
    return 2
  }
}

const comparisonIndex = process.argv.indexOf('--compare')
if (comparisonIndex >= 0) {
  process.exit(printArchitectureComparison(comparisonIndex))
} else if (process.argv.includes('--report')) {
  process.exit(printArchitectureReport())
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null
}

function field(value: unknown, key: string): unknown {
  return isObject(value) ? value[key] : undefined
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function isStringArray(value: unknown): value is readonly string[] {
  return isArray(value) && value.every((item) => typeof item === 'string')
}

function readJson(path: string): unknown {
  const parsed: unknown = JSON.parse(readFileSync(join(ROOT, path), 'utf8'))
  return parsed
}

function filesUnder(path: string): string[] {
  const absolute = join(ROOT, path)
  if (!existsSync(absolute)) return []
  if (statSync(absolute).isFile()) return [path]
  const result: string[] = []
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = `${path}/${entry.name}`
    if (entry.isDirectory()) result.push(...filesUnder(child))
    else if (entry.name.endsWith('.ts')) result.push(child)
  }
  return result
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

interface Layer {
  readonly name: string
  readonly path: string
  readonly may_import: readonly string[]
  /** 该层禁止依赖的宿主副作用模块；裸名与 node: 前缀等价，例如 fs 命中 fs/promises。 */
  readonly forbidden_modules?: readonly string[]
}

/** 所有模块说明符：静态导入、副作用导入、动态导入、require 与再导出。 */
function moduleSpecifiers(source: string): string[] {
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  const found = new Set<string>()
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      if (match[1] !== undefined) found.add(match[1])
    }
  }
  return [...found]
}

function hostModule(specifier: string): string {
  return specifier.replace(/^node:/, '').split('/')[0] ?? specifier
}

function layerOf(file: string, layers: readonly Layer[]): Layer | undefined {
  const candidates = layers.filter(
    (layer) => file === layer.path || file.startsWith(`${layer.path}/`),
  )
  candidates.sort((left, right) => right.path.length - left.path.length)
  return candidates[0]
}

function localImport(fromFile: string, specifier: string): string | null {
  let target = resolve(dirname(join(ROOT, fromFile)), specifier)
  if (target.endsWith('.js')) target = `${target.slice(0, -3)}.ts`
  else if (!target.endsWith('.ts')) {
    if (existsSync(`${target}.ts`)) target = `${target}.ts`
    else if (existsSync(join(target, 'index.ts'))) target = join(target, 'index.ts')
  }
  const rel = relative(ROOT, target).split(sep).join('/')
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return existsSync(join(ROOT, rel)) ? rel : null
}

function importSpecifiers(source: string): string[] {
  const staticImports = [...source.matchAll(/(?:from|import)\s+['"](\.[^'"]+)['"]/g)].map((match) =>
    requireValue(match[1]),
  )
  const dynamicImports = [...source.matchAll(/import\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)].map(
    (match) => requireValue(match[1]),
  )
  const reExports = [
    ...source.matchAll(/export\s+(?:\*|\{[^}]*\})\s+from\s+['"](\.[^'"]+)['"]/g),
  ].map((match) => requireValue(match[1]))
  return [...new Set([...staticImports, ...dynamicImports, ...reExports])]
}

function parseLayer(
  raw: unknown,
  sourceRoot: string,
  names: Set<string>,
  paths: Set<string>,
): Layer | null {
  const name = field(raw, 'name')
  if (typeof name !== 'string' || !name.trim()) {
    fail('layers.name 必须是非空字符串')
    return null
  }
  const layerPath = field(raw, 'path')
  if (typeof layerPath !== 'string' || !layerPath.trim()) {
    fail(`分层 ${name} 缺少 path`)
    return null
  }
  if (names.has(name)) fail(`分层名称重复：${name}`)
  if (paths.has(layerPath)) fail(`分层路径重复：${layerPath}`)
  names.add(name)
  paths.add(layerPath)
  const mayImport = field(raw, 'may_import')
  if (!isStringArray(mayImport)) {
    fail(`分层 ${name} 的 may_import 必须是字符串数组`)
    return null
  }
  const absolute = join(ROOT, layerPath)
  if (!existsSync(absolute)) fail(`分层路径不存在：${layerPath}`)
  if (!inside(join(ROOT, sourceRoot), absolute))
    fail(`分层路径必须位于 ${sourceRoot} 内：${layerPath}`)
  const forbiddenField = field(raw, 'forbidden_modules')
  const forbidden = isStringArray(forbiddenField) ? forbiddenField : undefined
  if (forbiddenField !== undefined && !forbidden) {
    fail(`分层 ${name} 的 forbidden_modules 必须是字符串数组`)
    return null
  }
  return {
    name,
    path: layerPath,
    may_import: mayImport,
    ...(forbidden ? { forbidden_modules: forbidden } : {}),
  }
}

function checkLayers(
  contract: unknown,
): { sourceRoot: string; layers: Layer[]; sourceFiles: string[] } | null {
  const packagePath = field(field(contract, 'runtime'), 'package')
  if (typeof packagePath !== 'string' || !packagePath) {
    fail('runtime.package 缺失')
    return null
  }
  const sourceRoot = `${packagePath}/src`
  if (!existsSync(join(ROOT, sourceRoot))) {
    fail(`活动源码目录不存在：${sourceRoot}`)
    return null
  }
  const rawLayers = field(contract, 'layers')
  if (!isArray(rawLayers) || rawLayers.length === 0) {
    fail('layers 不能为空')
    return null
  }
  const layers: Layer[] = []
  const names = new Set<string>()
  const paths = new Set<string>()
  for (const raw of rawLayers) {
    const layer = parseLayer(raw, sourceRoot, names, paths)
    if (layer) layers.push(layer)
  }
  for (const layer of layers) {
    for (const dependency of layer.may_import) {
      if (!names.has(dependency)) fail(`分层 ${layer.name} 引用了不存在的依赖层 ${dependency}`)
    }
  }
  const sourceFiles = filesUnder(sourceRoot).sort()
  if (sourceFiles.length === 0) fail(`没有扫描到源码：${sourceRoot}`)
  return { sourceRoot, layers, sourceFiles }
}

function checkDependencies(
  sourceRoot: string,
  layers: Layer[],
  sourceFiles: string[],
): ReadonlyMap<string, readonly string[]> {
  const graph = new Map<string, string[]>()
  const used = new Set<string>()
  for (const file of sourceFiles) {
    const layer = layerOf(file, layers)
    if (!layer) {
      fail(`无法判定分层：${file}`)
      continue
    }
    used.add(layer.name)
    const text = readFileSync(join(ROOT, file), 'utf8')
    checkForbiddenModules(file, layer, text)
    graph.set(file, dependencyEdges({ file, sourceRoot, layers, layer, text }))
  }
  for (const layer of layers) {
    if (!used.has(layer.name)) fail(`分层 ${layer.name} 没有覆盖任何源码文件`)
  }
  detectCycles(graph)
  return graph
}

function checkForbiddenModules(file: string, layer: Layer, text: string): void {
  const forbidden = layer.forbidden_modules ?? []
  if (forbidden.length === 0) return
  const allowed = new Set(forbidden.map(hostModule))
  for (const specifier of moduleSpecifiers(text)) {
    if (allowed.has(hostModule(specifier))) {
      fail(`${file}（${layer.name}）不得依赖宿主副作用模块 ${specifier}`)
      break
    }
  }
}

function dependencyEdges(input: {
  file: string
  sourceRoot: string
  layers: readonly Layer[]
  layer: Layer
  text: string
}): string[] {
  const { file, sourceRoot, layers, layer, text } = input
  const dependencies: string[] = []
  for (const specifier of importSpecifiers(text)) {
    const target = localImport(file, specifier)
    if (target === null) {
      fail(`${file} 的相对导入无法解析：${specifier}`)
      continue
    }
    if (!inside(join(ROOT, sourceRoot), join(ROOT, target))) {
      fail(`${file} 导入了活动源码外模块：${specifier}`)
      continue
    }
    dependencies.push(target)
    if (target === file) continue
    const targetLayer = layerOf(target, layers)
    if (!targetLayer) {
      fail(`${file} 导入了契约外模块 ${target}`)
      continue
    }
    if (targetLayer.name !== layer.name && !layer.may_import.includes(targetLayer.name)) {
      fail(`${file}（${layer.name}）不得依赖 ${targetLayer.name}（${specifier}）`)
    }
  }
  return dependencies
}

function detectCycles(graph: Map<string, string[]>): void {
  const state = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []
  const reported = new Set<string>()
  const visit = (file: string): void => {
    state.set(file, 1)
    stack.push(file)
    for (const dependency of graph.get(file) ?? []) {
      const status = state.get(dependency)
      if (status === 1) {
        const start = stack.indexOf(dependency)
        const cycle = [...stack.slice(start), dependency].join(' -> ')
        if (!reported.has(cycle)) {
          reported.add(cycle)
          fail(`循环依赖：${cycle}`)
        }
      } else if (status !== 2) {
        visit(dependency)
      }
    }
    stack.pop()
    state.set(file, 2)
  }
  for (const file of graph.keys()) {
    if (!state.has(file)) visit(file)
  }
}

function checkPersistence(contract: unknown): void {
  const persistence = field(contract, 'persistence')
  if (!isObject(persistence)) {
    fail('persistence 缺失')
    return
  }
  for (const key of requireValue(['engine', 'driver', 'database'])) {
    if (typeof persistence[key] !== 'string' || !persistence[key])
      fail(`persistence.${key} 必须是非空字符串`)
  }
  const dbSource = readFileSync(join(ROOT, 'packages/forgeloop/src/records/db.ts'), 'utf8')
  const driver = persistence['driver']
  if (typeof driver === 'string' && !dbSource.includes(`'${driver}'`)) {
    fail(`db.ts 未使用 persistence.driver：${driver}`)
  }
  const database = persistence['database']
  if (typeof database === 'string' && !database.includes('records.sqlite')) {
    fail('persistence.database 必须指向 records.sqlite')
  }
  const configSource = readFileSync(join(ROOT, 'packages/forgeloop/src/config.ts'), 'utf8')
  if (!configSource.includes('records.sqlite') || !configSource.includes('projects')) {
    fail('config.ts 未实现 recordsRoot/projects/records.sqlite 路径')
  }
}

function checkModelSurface(contract: unknown): void {
  const prefix = field(field(contract, 'model_surface'), 'prefix')
  if (typeof prefix !== 'string' || !prefix) {
    fail('model_surface.prefix 缺失')
    return
  }
  const source = readFileSync(join(ROOT, 'packages/forgeloop/src/tools.ts'), 'utf8')
  const names = [...source.matchAll(/name:\s*'([^']+)'/g)].map((match) => requireValue(match[1]))
  if (names.length === 0) fail('tools.ts 没有发现工具注册')
  if (new Set(names).size !== names.length) fail('tools.ts 存在重复工具名')
  for (const name of names) {
    if (!name.startsWith(prefix)) fail(`模型工具 ${name} 未使用命名前缀 ${prefix}`)
  }
  if (!source.includes('tools.register')) fail('tools.ts 未调用 tools.register')
  const mutation =
    /\.(approvePlan|accept|requestOperation|retryTask|replanTask|cancel|stop)\s*\(/.exec(source)
  if (mutation) fail(`模型工具不得调用决定入口：${mutation[1]}`)
}

function checkUiFields(ui: JsonObject): void {
  for (const key of requireValue(['slot', 'view_id', 'data_path'])) {
    if (typeof ui[key] !== 'string' || !ui[key]) fail(`ui_surface.${key} 必须是非空字符串`)
  }
  if (!Number.isInteger(ui['order'])) fail('ui_surface.order 必须是整数')
}

function clientEntryOf(pkg: unknown): { clientRel: string; clientText: string } | null {
  if (field(field(field(pkg, 'dsh'), 'client'), 'platform') !== 'web')
    fail('package.json 的 dsh.client.platform 必须是 web')
  const clientRel = field(field(pkg, 'exports'), './client')
  if (typeof clientRel !== 'string') {
    fail('package.json 未导出 ./client')
    return null
  }
  const clientPath = join(ROOT, 'packages/forgeloop', clientRel)
  if (!existsSync(clientPath)) {
    fail(`客户端入口不存在：${clientRel}`)
    return null
  }
  // esbuild 统一输出双引号；契约只关心字符串身份，不绑定引号风格。
  return { clientRel, clientText: readFileSync(clientPath, 'utf8').replace(/"/g, "'") }
}

function checkClientEntry(clientText: string, ui: JsonObject): void {
  const expected: Array<[string, string]> = [
    ['槽位', `name: '${String(ui['slot'])}'`],
    ['视图身份', `id: '${String(ui['view_id'])}'`],
    ['排序', `order: ${String(ui['order'])}`],
    ['客户端数据路径', `BOARD_PATH = '${String(ui['data_path'])}'`],
  ]
  for (const [label, needle] of expected) {
    if (!clientText.includes(needle)) fail(`client.js 与 ui_surface 不一致：缺少${label} ${needle}`)
  }
  for (const surface of [
    'conversation.view',
    'conversation.chat.node',
    'conversation.chat.turnTail',
  ]) {
    if (!clientText.includes(`'${surface}'`)) fail(`client.js 未注册会话表面 ${surface}`)
  }
}

function checkPackageFiles(pkg: unknown, clientRel: string): void {
  const rawFiles = field(pkg, 'files')
  const files = isStringArray(rawFiles) ? rawFiles : []
  const clientFile = clientRel.replace(/^\.\//, '')
  for (const required of [clientFile, 'icon.svg', 'locale/*.json']) {
    if (!files.includes(required)) fail(`package.json files 未包含 ${required}`)
  }
}

const NODE_ANCHOR_FILES = [
  '.github/workflows/local-full.yml',
  '.github/workflows/local-win.yml',
  '.github/workflows/quality.yml',
  '.github/workflows/release.yml',
] as const

/**
 * 只支持 Node 26。仓库不再保存精确版本锚点（.nvmrc 已删除），
 * 因此锚点之间的一致性必须由这里强制：CI、镜像与包声明的下界都取 26，
 * 否则「验证过的版本」与「发布的版本」会悄悄分叉。
 */
function checkNodeAnchors(): void {
  const lower = engineLowerBound()
  if (lower === null) return
  checkWorkflowNodeAnchors(lower)
  checkDockerNodeAnchor(lower)
  checkEngineStrict()
  checkTextEncoding()
}

/**
 * 中文字符被错误编码截断后会静默通过类型检查与 lint，只在 GitHub 解析
 * workflow 时才暴露。这里对会被机器直接消费的文本先做一次 UTF-8 校验。
 */
function checkTextEncoding(): void {
  const targets = [
    ...NODE_ANCHOR_FILES,
    'pnpm-workspace.yaml',
    'scripts/docker/verification/Dockerfile',
  ]
  for (const file of targets) {
    const path = join(ROOT, file)
    if (!existsSync(path)) continue
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path))
    } catch {
      fail(`${file} 不是合法 UTF-8：中文可能已被错误编码截断`)
    }
  }
}

/** pnpm 11 只从 pnpm-workspace.yaml 读取 engineStrict；写在 .npmrc 里会被忽略。 */
function checkEngineStrict(): void {
  const workspace = join(ROOT, 'pnpm-workspace.yaml')
  if (!existsSync(workspace)) {
    fail('缺少 pnpm-workspace.yaml：engineStrict 无处声明')
    return
  }
  const declared = readFileSync(workspace, 'utf8')
    .split('\n')
    .some((line) => /^engineStrict:\s*true\s*$/.test(line))
  if (!declared) fail('pnpm-workspace.yaml 必须声明 engineStrict: true，让 engines.node 真正生效')
  if (existsSync(join(ROOT, '.npmrc')))
    fail('.npmrc 不应承担 engineStrict：pnpm 11 忽略该键，会造成「看起来设了」的假象')
}

function engineLowerBound(): string | null {
  const lower = new Set<string>()
  for (const file of ['package.json', 'packages/forgeloop/package.json']) {
    const engine = field(field(readJson(file), 'engines'), 'node')
    if (typeof engine !== 'string') {
      fail(`${file} 缺少 engines.node`)
      continue
    }
    const matched = /^>=\s*(\d+\.\d+\.\d+)$/.exec(engine.trim())
    if (!matched) {
      fail(`${file} 的 engines.node 必须是从 26 起的确切下界（>=x.y.z），实际为 ${engine}`)
      continue
    }
    lower.add(String(matched[1]))
  }
  if (lower.size === 0) return null
  const only = [...lower]
  if (only.length > 1) {
    fail(`两处 engines.node 下界不一致：${only.join(' 与 ')}`)
    return null
  }
  const value = only[0] ?? null
  if (value !== null && majorOf(value) !== '26') {
    fail(`engines.node 下界 ${value} 必须落在 Node 26 主版本`)
    return null
  }
  return value
}

function majorOf(version: string): string {
  return version.split('.')[0] ?? ''
}

function checkWorkflowNodeAnchors(lower: string): void {
  for (const file of NODE_ANCHOR_FILES) {
    const path = join(ROOT, file)
    if (!existsSync(path)) {
      fail(`Node 锚点文件缺失：${file}`)
      continue
    }
    const lines = readFileSync(path, 'utf8').split('\n')
    lines.forEach((line, index) => {
      const where = `${file}:${index + 1}`
      const version = /^\s*node-version:\s*(.+)$/.exec(line)
      if (!version) return
      const declared = (version[1] ?? '').trim().replaceAll('"', '').replaceAll("'", '')
      if (majorOf(declared) !== majorOf(lower)) {
        fail(`${where} 的 node-version ${declared} 必须与 engines.node 同属 Node 26`)
      }
    })
  }
}

function firstFromLine(path: string): string | undefined {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('FROM '))
}

function checkDockerNodeAnchor(lower: string): void {
  const base = join(ROOT, 'scripts/docker/verification/Dockerfile.base')
  const candidate = join(ROOT, 'scripts/docker/verification/Dockerfile')
  const pinPath = join(ROOT, 'scripts/docker/verification/base-pin.json')
  if (!existsSync(base) || !existsSync(candidate)) {
    fail('缺少验证容器 Dockerfile.base 或 Dockerfile')
    return
  }
  if (!existsSync(pinPath)) {
    fail('缺少验证镜像 base pin：scripts/docker/verification/base-pin.json')
    return
  }
  const baseLine = firstFromLine(base)
  if (baseLine === undefined) {
    fail('验证容器 base Dockerfile 未以 node 官方镜像作为基础层')
    return
  }
  const from = /^FROM\s+node:([^\s@]+)@sha256:([0-9a-f]{64})/u.exec(baseLine)
  if (!from) {
    fail('base Dockerfile 基础层必须是 node 官方镜像并固定 digest')
    return
  }
  const tag = String(from[1] ?? '')
  if (majorOf(tag) !== majorOf(lower)) {
    fail(`base Dockerfile 基础层 node:${tag} 必须与 engines.node 同属 Node 26`)
  }
  const pin = parseImagePin(readFileSync(pinPath, 'utf8'))
  if (pin === null) {
    fail('验证镜像 base pin 无法解析')
    return
  }
  if (!baseLine.includes(pin.nodeImage)) {
    fail('base pin 的 nodeImage 必须与 base Dockerfile 的基础层一致')
  }
  const candidateFrom = firstFromLine(candidate)
  if (candidateFrom !== 'FROM ${BASE_IMAGE}') {
    fail('候选 Dockerfile 必须以 FROM ${BASE_IMAGE} 复用固定 base')
  }
}

function checkUiAssets(): void {
  const iconPath = join(ROOT, 'packages/forgeloop/icon.svg')
  if (!existsSync(iconPath)) fail('缺少插件图标 icon.svg')
  else if (!readFileSync(iconPath, 'utf8').trimStart().startsWith('<svg'))
    fail('icon.svg 不是 SVG 文档')
  for (const locale of ['zh', 'en']) {
    const localePath = join(ROOT, 'packages/forgeloop', `locale/${locale}.json`)
    if (!existsSync(localePath)) {
      fail(`缺少 locale/${locale}.json`)
      continue
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(localePath, 'utf8'))
      const meta = field(parsed, 'meta')
      if (
        typeof field(meta, 'title') !== 'string' ||
        typeof field(meta, 'description') !== 'string'
      ) {
        fail(`locale/${locale}.json 缺少 meta.title/description`)
      }
    } catch (error) {
      fail(`locale/${locale}.json 不是合法 JSON：${messageOf(error)}`)
    }
  }
}

function checkBoardRoutes(ui: JsonObject): void {
  const entry = readFileSync(join(ROOT, 'packages/forgeloop/src/index.ts'), 'utf8')
  const route = readFileSync(join(ROOT, 'packages/forgeloop/src/runtime/board-route.ts'), 'utf8')
  if (!entry.includes(`BOARD_HTTP_PATH = '${String(ui['data_path'])}'`)) {
    fail('index.ts 的看板路径与 ui_surface.data_path 不一致')
  }
  const arrayMatch = /const BOARD_ENDPOINTS\s*=\s*\[([\s\S]*?)\]/.exec(route)
  if (!arrayMatch) {
    fail('board-route.ts 未声明 BOARD_ENDPOINTS')
    return
  }
  const endpoints = [...requireValue(arrayMatch[1]).matchAll(/'([^']+)'/g)].map((match) =>
    requireValue(match[1]),
  )
  if (endpoints.length === 0) fail('BOARD_ENDPOINTS 不能为空')
  if (new Set(endpoints).size !== endpoints.length) fail('BOARD_ENDPOINTS 存在重复项')
  if (!endpoints.includes('board')) fail('BOARD_ENDPOINTS 必须包含 board 默认端点')
  for (const endpoint of endpoints) {
    if (!/^[a-z][a-z0-9_-]*$/.test(endpoint)) fail(`BOARD_ENDPOINTS 端点名不合法：${endpoint}`)
  }
  const branches = [...route.matchAll(/endpoint === '([^']+)'/g)].map((match) =>
    requireValue(match[1]),
  )
  for (const branch of branches) {
    if (!endpoints.includes(branch)) fail(`board-route.ts 处理了未声明的端点：${branch}`)
  }
  for (const endpoint of endpoints) {
    if (endpoint !== 'board' && !branches.includes(endpoint)) {
      fail(`BOARD_ENDPOINTS 声明了 ${endpoint}，但 board-route.ts 没有对应分支（board 为默认分支）`)
    }
  }
}

function checkUiSurface(contract: unknown): void {
  const ui = field(contract, 'ui_surface')
  if (!isObject(ui)) {
    fail('ui_surface 缺失')
    return
  }
  checkUiFields(ui)
  const pkg = readJson('packages/forgeloop/package.json')
  const client = clientEntryOf(pkg)
  if (!client) return
  checkClientEntry(client.clientText, ui)
  checkPackageFiles(pkg, client.clientRel)
  checkUiAssets()
  checkBoardRoutes(ui)
  checkNodeAnchors()
}

function clientSource(): string {
  const dir = join(ROOT, 'packages/forgeloop/src/client')
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
    .sort()
    .join('\n')
}

function sessionEvents(source: string): string[] {
  return [
    ...new Set(
      [...source.matchAll(/'(plugin:forgeloop\/[^']+)'/g)].map((match) => requireValue(match[1])),
    ),
  ]
}

function assertClientRegisters(events: readonly string[], client: string): void {
  for (const event of events) {
    if (!client.includes(`'${event}'`)) fail(`client.js 未注册会话事件 ${event}`)
  }
}

function assertEventsDeclared(events: readonly string[], clientEvents: readonly string[]): void {
  for (const event of clientEvents) {
    if (!events.includes(event)) fail(`client.js 注册了 events.ts 未声明的事件 ${event}`)
  }
}

function checkSessionSurface(contract: unknown): void {
  const session = field(contract, 'session_surface')
  if (!isObject(session)) {
    fail('session_surface 缺失')
    return
  }
  const presetId = session['preset_id']
  const interception = session['interception']
  if (typeof presetId !== 'string' || !presetId) fail('session_surface.preset_id 缺失')
  if (typeof interception !== 'string' || !interception) fail('session_surface.interception 缺失')

  const intake = readFileSync(join(ROOT, 'packages/forgeloop/src/session/intake.ts'), 'utf8')
  const surface = readFileSync(join(ROOT, 'packages/forgeloop/src/session/index.ts'), 'utf8')
  const eventsSource = readFileSync(join(ROOT, 'packages/forgeloop/src/session/events.ts'), 'utf8')
  const client = clientSource()
  if (typeof presetId === 'string' && !intake.includes(`FORGELOOP_PRESET_ID = '${presetId}'`)) {
    fail(`session_surface.preset_id 与 intake.ts 不一致：${presetId}`)
  }
  if (typeof interception === 'string' && !surface.includes(`'${interception}'`)) {
    fail(`session_surface.interception 与 session/index.ts 不一致：${interception}`)
  }
  if (!intake.includes(`role === 'user'`) && !intake.includes(`role'] === 'user'`))
    fail("intake.ts 必须只处理 role === 'user' 的人类输入")

  const events = sessionEvents(eventsSource)
  if (events.length === 0) fail('session/events.ts 没有发现会话事件')
  assertClientRegisters(events, client)
  assertEventsDeclared(events, sessionEvents(client))
  checkSubagentSurface(contract)
}

function checkSubagentSurface(contract: unknown): void {
  const surface = field(contract, 'subagent_surface')
  if (!isObject(surface)) {
    fail('subagent_surface 缺失')
    return
  }
  const runner = readFileSync(join(ROOT, 'packages/forgeloop/src/runtime/agent-runner.ts'), 'utf8')
  const parent = readFileSync(
    join(ROOT, 'packages/forgeloop/src/runtime/parent-session.ts'),
    'utf8',
  )
  const agents = readFileSync(join(ROOT, 'packages/forgeloop/src/domain/agents.ts'), 'utf8')
  const db = readFileSync(join(ROOT, 'packages/forgeloop/src/records/db.ts'), 'utf8')
  const provider = surface['provider']
  if (typeof provider !== 'string' || !runner.includes(`'${provider}'`)) {
    fail(`subagent_surface.provider 未出现在 agent-runner.ts：${String(provider)}`)
  }
  const delivery = surface['delivery']
  if (typeof delivery !== 'string' || !runner.includes(`delivery: '${delivery}'`)) {
    fail(`subagent_surface.delivery 未出现在 agent-runner.ts：${String(delivery)}`)
  }
  const parentPrefix = surface['auto_parent_prefix']
  if (
    typeof parentPrefix !== 'string' ||
    !parent.includes(`session-fl-parent-`) ||
    !parent.includes(parentPrefix)
  ) {
    fail('subagent_surface.auto_parent_prefix 与 parent-session.ts 不一致')
  }
  checkSubagentSourcePrefixes(surface, parent)
  checkSubagentPresets(surface, agents)
  checkSubagentTables(surface, db)
}

function checkSubagentSourcePrefixes(surface: JsonObject, parent: string): void {
  const prefixes = surface['source_prefixes']
  if (!isArray(prefixes)) {
    fail('subagent_surface.source_prefixes 缺失')
    return
  }
  for (const prefix of prefixes) {
    if (typeof prefix !== 'string' || !parent.includes(prefix.replace(/-$/, ''))) {
      fail(`subagent_surface.source_prefixes 与 parent-session.ts 不一致：${String(prefix)}`)
    }
  }
}

function checkSubagentPresets(surface: JsonObject, agents: string): void {
  const presets = surface['presets']
  if (!isObject(presets)) {
    fail('subagent_surface.presets 缺失')
    return
  }
  for (const [role, preset] of Object.entries(presets)) {
    if (typeof preset !== 'string' || !agents.includes(`'${preset}'`)) {
      fail(`subagent_surface.presets.${role} 未出现在 domain/agents.ts：${String(preset)}`)
    }
  }
}

function checkSubagentTables(surface: JsonObject, db: string): void {
  const tables = surface['tables']
  if (!isArray(tables)) {
    fail('subagent_surface.tables 缺失')
    return
  }
  for (const table of tables) {
    if (typeof table !== 'string' || !db.includes(`CREATE TABLE IF NOT EXISTS ${table}`)) {
      fail(`subagent_surface.tables 未出现在 db.ts：${String(table)}`)
    }
  }
}

/**
 * 部署工具把外部解释器的名字写进登记表与调用命令（python3 只是被调用的外部程序），
 * 这不是退役的 Python 实现回到活动代码；只放行这两个文件，其余仍按原规则检查。
 */
const PYTHON_TOOL_REFERENCE_FILES = new Set([
  'packages/forgeloop/src/domain/deployment.ts',
  'packages/forgeloop/src/runtime/deployment-tools.ts',
  // M0 闭环 E2E 在临时目录登记一个外部 python 部署工具（与 deployment-tools 的 kind 一致），
  // 不是把 Python 实现带回活动代码。
  'scripts/ts/m0-loop-e2e.ts',
  // 真实模型 E2E 的部署 leg 同样登记外部 python 部署工具，理由同上。
  'scripts/ts/real-model-e2e.ts',
  // 运维闭环 E2E 的修复部署同样登记外部 python 部署工具，理由同上。
  'scripts/ts/real-ops-e2e.ts',
  // 自身需求到运行 E2E 的目标 profile 安装/启动同样由外部 python 工具完成，理由同上。
  'scripts/ts/real-self-e2e.ts',
])

function checkWaitPrimitives(contract: unknown): void {
  const spec = field(contract, 'wait_primitives')
  const declared = field(spec, 'scan_root')
  const scanRoot = typeof declared === 'string' ? declared : ''
  if (!scanRoot) {
    fail('architecture.json 缺少 wait_primitives.scan_root')
    return
  }
  const sources = new Map<string, string>()
  for (const file of filesUnder(scanRoot)) {
    const name = relative(join(ROOT, scanRoot), join(ROOT, file)).split(sep).join('/')
    sources.set(name, readFileSync(join(ROOT, file), 'utf8'))
  }
  for (const issue of waitPrimitiveIssues(spec, sources)) fail(issue)
}

function checkNoPython(): void {
  const files = [
    ...filesUnder('packages/forgeloop/src'),
    ...filesUnder('scripts/ts'),
    'package.json',
    'Makefile',
  ].filter((file) => existsSync(join(ROOT, file)))
  const pattern =
    /['"`]python[0-9.]*['"`]|\bpython3?\s+-m\b|\buv\s+run\b|\.venv\/bin\/python|forgeloop\.cli/i
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8')
    if (pattern.test(text) && !PYTHON_TOOL_REFERENCE_FILES.has(file)) {
      fail(`活动文件仍引用 Python/旧虚拟环境：${file}`)
    }
  }
}

function checkArchitecture():
  { layers: readonly Layer[]; graph: ReadonlyMap<string, readonly string[]> } | undefined {
  const contract = readJson('contracts/architecture.json')
  if (field(contract, 'schema_version') !== 3) fail('architecture.json schema_version 必须是 3')
  const layout = checkLayers(contract)
  if (!layout) return
  const graph = checkDependencies(layout.sourceRoot, layout.layers, layout.sourceFiles)
  checkPersistence(contract)
  checkModelSurface(contract)
  checkUiSurface(contract)
  checkSessionSurface(contract)
  checkWaitPrimitives(contract)

  const retiredPaths = field(contract, 'retired_paths')
  if (!isArray(retiredPaths) || retiredPaths.length === 0) {
    fail('retired_paths 不能为空')
  } else {
    for (const path of retiredPaths) {
      if (typeof path !== 'string' || !path) fail('retired_paths 只能包含非空字符串')
      else if (existsSync(join(ROOT, path))) fail(`已退役路径不得重新进入工作树：${path}`)
    }
  }
  return { layers: layout.layers, graph }
}

function measureDependencies(
  layers: readonly Layer[],
  graph: ReadonlyMap<string, readonly string[]>,
) {
  const modules = Array.from(graph, ([path, dependencies]) => ({
    path,
    layer: layerOf(path, layers)?.name ?? '',
    dependsOn: [...new Set(dependencies.filter((target) => graph.has(target)))].sort(),
  }))
  const layerByPath = new Map(modules.map(({ path, layer }) => [path, layer]))
  return {
    moduleCount: modules.length,
    dependencyCount: modules.reduce((total, module) => total + module.dependsOn.length, 0),
    crossLayerDependencyCount: modules.reduce(
      (total, module) =>
        total +
        module.dependsOn.filter((target) => layerByPath.get(target) !== module.layer).length,
      0,
    ),
    modules,
  }
}

function gitOr(args: readonly string[]): string {
  try {
    return execFileSync('git', [...args], { cwd: ROOT, encoding: 'utf8' })
  } catch {
    return ''
  }
}

function architectureMetrics(
  days: number,
  layout: NonNullable<ReturnType<typeof checkArchitecture>>,
): Record<string, unknown> {
  const contract = readJson('contracts/architecture.json')
  const packagePath = String(field(field(contract, 'runtime'), 'package'))
  const dependencies = measureDependencies(layout.layers, layout.graph)
  const localEdges = dependencies.dependencyCount
  const crossLayerEdges = dependencies.crossLayerDependencyCount
  const since = String(days) + ' days ago'
  const changed = gitOr(['log', '--since=' + since, '--name-only', '--pretty=format:'])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(packagePath))
  const hotspotMap = new Map<string, number>()
  for (const file of changed) hotspotMap.set(file, (hotspotMap.get(file) ?? 0) + 1)
  const hotspots = [...hotspotMap.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 10)
    .map(([path, changes]) => ({ path, changes }))
  const blocks = gitOr(['log', '--since=' + since, '--name-only', '--pretty=format:__COMMIT__'])
    .split('__COMMIT__')
    .map((block) =>
      [
        ...new Set(
          block
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line.startsWith(packagePath)),
        ),
      ].slice(0, 30),
    )
    .filter((files) => files.length > 1)
  const pairMap = new Map<string, number>()
  for (const files of blocks) {
    for (let left = 0; left < files.length; left += 1) {
      for (let right = left + 1; right < files.length; right += 1) {
        const key = `${files[left]} | ${files[right]}`
        pairMap.set(key, (pairMap.get(key) ?? 0) + 1)
      }
    }
  }
  const coChanges = [...pairMap.entries()]
    .filter(([, count]) => count >= 2)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 10)
    .map(([pair, count]) => {
      const parts = pair.split(' | ')
      return { a: parts[0] ?? '', b: parts[1] ?? '', count }
    })
  return {
    kind: 'architecture-metrics',
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    window: { days, since: new Date(Date.now() - days * 86400000).toISOString() },
    git: {
      head: gitOr(['rev-parse', 'HEAD']).trim(),
      branch: gitOr(['rev-parse', '--abbrev-ref', 'HEAD']).trim(),
      dirty: gitOr(['status', '--porcelain']).trim() !== '',
    },
    modules: dependencies.moduleCount,
    layers: layout.layers.length,
    moduleCount: dependencies.moduleCount,
    dependencyCount: localEdges,
    crossLayerDependencyCount: crossLayerEdges,
    moduleGraph: dependencies.modules,
    localEdges,
    crossLayerEdges,
    crossLayerRatio:
      localEdges === 0 ? 0 : Math.round((crossLayerEdges / localEdges) * 1000) / 1000,
    hotspots,
    coChanges,
  }
}

let architecture: ReturnType<typeof checkArchitecture>
try {
  architecture = checkArchitecture()
  checkNoPython()
} catch (error) {
  fail(`契约校验异常：${messageOf(error)}`)
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`[contracts] FAIL ${failure}`)
  process.exitCode = 1
} else if (architecture && process.argv.includes('--metrics')) {
  const index = process.argv.indexOf('--days')
  const raw = index >= 0 ? Number(process.argv[index + 1]) : 30
  const days = Number.isFinite(raw) && raw > 0 ? raw : 30
  console.log(JSON.stringify(architectureMetrics(days, architecture), null, 2))
} else {
  console.log(
    '[contracts] OK：分层、依赖、循环、退役路径、工具、UI 与会话边界一致；活动代码未引用 Python',
  )
}
