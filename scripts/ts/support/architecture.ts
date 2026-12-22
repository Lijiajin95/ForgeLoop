import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { isRecord, requireValue } from './runtime.ts'

interface Layer {
  readonly name: string
  readonly path: string
  readonly mayImport: readonly string[]
  readonly forbiddenModules: readonly string[]
}

interface ModuleNode {
  readonly path: string
  readonly layer: string
  readonly dependsOn: readonly string[]
}

interface Finding {
  readonly rule: string
  readonly source: string
  readonly target: string
  readonly line: number | null
  readonly message: string
}

interface ArchitectureReport {
  readonly kind: 'architecture-report'
  readonly schemaVersion: 1
  readonly policySha256: string | null
  readonly sourceSha256: string | null
  readonly checkerSha256: string
  readonly status: 'passed' | 'violations' | 'unavailable'
  readonly layerCount: number
  readonly moduleGraph: readonly ModuleNode[]
  readonly violations: readonly (Finding & { readonly id: string })[]
  readonly errors: readonly string[]
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function readStringList(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(label + ' 必须是字符串数组')
  }
  return value
}

function readPath(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.includes('\\') ||
    isAbsolute(value) ||
    /^[a-z]:/i.test(value) ||
    value.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw new Error(label + ' 必须是项目内相对路径')
  }
  return value
}

function parsePolicy(text: string): { sourceRoot: string; layers: readonly Layer[] } {
  const contract: unknown = JSON.parse(text)
  if (!isRecord(contract) || contract['schema_version'] !== 3 || !isRecord(contract['runtime'])) {
    throw new Error('架构契约缺少 schema_version 或 runtime')
  }
  const sourceRoot = readPath(contract['runtime']['package'], 'runtime.package') + '/src'
  const rawLayers = contract['layers']
  if (!Array.isArray(rawLayers) || rawLayers.length === 0) {
    throw new Error('layers 不能为空')
  }
  const names = new Set<string>()
  const paths = new Set<string>()
  const layers: Layer[] = rawLayers.map((raw: unknown) => {
    if (!isRecord(raw) || typeof raw['name'] !== 'string' || !raw['name'].trim()) {
      throw new Error('layers.name 必须是非空字符串')
    }
    const name = raw['name']
    const path = readPath(raw['path'], 'layers.path')
    if (path !== sourceRoot && !path.startsWith(sourceRoot + '/')) {
      throw new Error('分层路径必须位于 ' + sourceRoot + ' 内：' + path)
    }
    if (names.has(name) || paths.has(path)) throw new Error('分层名称或路径重复：' + name)
    names.add(name)
    paths.add(path)
    return {
      name,
      path,
      mayImport: readStringList(raw['may_import'], name + '.may_import'),
      forbiddenModules:
        raw['forbidden_modules'] === undefined
          ? []
          : readStringList(raw['forbidden_modules'], name + '.forbidden_modules'),
    }
  })
  for (const layer of layers) {
    for (const name of layer.mayImport) {
      if (!names.has(name)) throw new Error('分层 ' + layer.name + ' 引用了不存在的依赖层 ' + name)
    }
  }
  return { sourceRoot, layers: layers.sort((left, right) => right.path.length - left.path.length) }
}

function filesUnder(root: string, path: string): string[] {
  const entries = readdirSync(join(root, path), { withFileTypes: true })
  return entries.flatMap((entry) => {
    const child = path + '/' + entry.name
    if (entry.isSymbolicLink()) throw new Error('活动源码含符号链接：' + child)
    if (entry.isDirectory()) return filesUnder(root, child)
    return entry.isFile() && entry.name.endsWith('.ts') ? [child] : []
  })
}

function importedLiteral(node: ts.Node): ts.StringLiteralLike | undefined {
  let value: ts.Node | undefined
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    value = node.moduleSpecifier
  } else if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    value = node.moduleReference.expression
  } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    value = node.argument.literal
  } else if (ts.isCallExpression(node)) {
    const callee = node.expression
    if (
      callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) && callee.text === 'require')
    ) {
      value = node.arguments[0]
    }
  }
  return value && ts.isStringLiteralLike(value) ? value : undefined
}

export function importsOf(source: ts.SourceFile): ReadonlyMap<string, number> {
  const imports = new Map<string, number>()
  const visit = (node: ts.Node): void => {
    const imported = importedLiteral(node)
    if (imported && !imports.has(imported.text)) {
      imports.set(imported.text, source.getLineAndCharacterOfPosition(imported.getStart()).line + 1)
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return imports
}

function resolveImport(root: string, file: string, specifier: string): string | null {
  let target = resolve(root, dirname(file), specifier)
  const initial = relative(root, target).split(sep).join('/')
  if (initial === '..' || initial.startsWith('../') || isAbsolute(initial)) return initial
  if (target.endsWith('.js')) target = target.slice(0, -3) + '.ts'
  else if (!target.endsWith('.ts')) {
    if (existsSync(target + '.ts')) target += '.ts'
    else if (existsSync(join(target, 'index.ts'))) target = join(target, 'index.ts')
  }
  if (!existsSync(target) || !lstatSync(target).isFile()) return null
  return relative(root, target).split(sep).join('/')
}

function hostModule(specifier: string): string {
  return specifier.replace(/^node:/, '').split('/')[0] ?? specifier
}

function dependencyFindings(input: {
  readonly root: string
  readonly file: string
  readonly text: string
  readonly layer: Layer
  readonly layerByFile: ReadonlyMap<string, Layer>
  readonly findings: Finding[]
}): string[] {
  const { root, file, text, layer, layerByFile, findings } = input
  const targets = new Set<string>()
  const forbidden = new Set(layer.forbiddenModules.map(hostModule))
  for (const [specifier, line] of importsOf(
    ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
  )) {
    const module = hostModule(specifier)
    if (forbidden.has(module)) {
      findings.push({
        rule: 'forbidden-module',
        source: file,
        target: module,
        line,
        message: file + '（' + layer.name + '）不得依赖宿主副作用模块 ' + specifier,
      })
    }
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) continue
    const target = resolveImport(root, file, specifier)
    if (target === null) {
      findings.push({
        rule: 'unresolved-import',
        source: file,
        target: specifier,
        line,
        message: file + ' 的相对导入无法解析：' + specifier,
      })
      continue
    }
    const targetLayer = layerByFile.get(target)
    if (!targetLayer) {
      findings.push({
        rule: 'outside-source',
        source: file,
        target,
        line,
        message: file + ' 导入了活动源码外模块或契约外模块：' + specifier,
      })
      continue
    }
    targets.add(target)
    if (layer.name !== targetLayer.name && !layer.mayImport.includes(targetLayer.name)) {
      findings.push({
        rule: 'dependency-direction',
        source: file,
        target,
        line,
        message:
          file + '（' + layer.name + '）不得依赖 ' + targetLayer.name + '（' + specifier + '）',
      })
    }
  }
  return [...targets].sort()
}

function cycleFindings(modules: readonly ModuleNode[]): Finding[] {
  const outgoing = new Map(modules.map((module) => [module.path, module.dependsOn]))
  const incoming = new Map(modules.map((module): [string, string[]] => [module.path, []]))
  for (const { path, dependsOn } of modules) {
    for (const dependency of dependsOn) requireValue(incoming.get(dependency)).push(path)
  }
  const visited = new Set<string>()
  const ordered: string[] = []
  const visit = (path: string): void => {
    if (visited.has(path)) return
    visited.add(path)
    for (const next of requireValue(outgoing.get(path))) visit(next)
    ordered.push(path)
  }
  for (const { path } of modules) visit(path)
  visited.clear()
  const collect = (path: string, group: string[]): void => {
    if (visited.has(path)) return
    visited.add(path)
    group.push(path)
    for (const next of requireValue(incoming.get(path))) collect(next, group)
  }
  const findings: Finding[] = []
  for (const path of ordered.reverse()) {
    const group: string[] = []
    collect(path, group)
    if (
      group.length > 1 ||
      (group.length === 1 && requireValue(outgoing.get(path)).includes(path))
    ) {
      group.sort()
      findings.push({
        rule: 'dependency-cycle',
        source: requireValue(group[0]),
        target: JSON.stringify(group),
        line: null,
        message: '循环依赖：' + group.join('、'),
      })
    }
  }
  return findings
}

function scan(root: string, policyText: string) {
  const { sourceRoot, layers } = parsePolicy(policyText)
  const sourceDirectory = join(root, sourceRoot)
  if (realpathSync(sourceDirectory) !== sourceDirectory) {
    throw new Error('活动源码目录指向其他位置：' + sourceRoot)
  }
  const files = filesUnder(root, sourceRoot).sort()
  if (files.length === 0) throw new Error('没有扫描到源码：' + sourceRoot)
  const layerByFile = new Map<string, Layer>()
  const used = new Set<string>()
  const findings: Finding[] = []
  for (const file of files) {
    const layer = layers.find(({ path }) => file === path || file.startsWith(path + '/'))
    if (!layer) {
      findings.push({
        rule: 'unassigned-layer',
        source: file,
        target: '',
        line: null,
        message: '无法判定分层：' + file,
      })
      continue
    }
    layerByFile.set(file, layer)
    used.add(layer.name)
  }
  for (const layer of layers) {
    if (!used.has(layer.name)) {
      findings.push({
        rule: 'empty-layer',
        source: layer.path,
        target: layer.name,
        line: null,
        message: '分层 ' + layer.name + ' 没有覆盖任何源码文件：' + layer.path,
      })
    }
  }
  const identity = createHash('sha256')
  const modules: ModuleNode[] = []
  for (const file of files) {
    const text = readFileSync(join(root, file), 'utf8')
    identity.update(JSON.stringify([file, sha256(text)]))
    const layer = layerByFile.get(file)
    if (!layer) continue
    const dependsOn = dependencyFindings({ root, file, text, layer, layerByFile, findings })
    modules.push({ path: file, layer: layer.name, dependsOn })
  }
  findings.push(...cycleFindings(modules))
  const unique = new Map<string, Finding>()
  for (const finding of findings) {
    const id = sha256(JSON.stringify([finding.rule, finding.source, finding.target]))
    if (!unique.has(id)) unique.set(id, finding)
  }
  return {
    sourceSha256: identity.digest('hex'),
    layerCount: layers.length,
    moduleGraph: modules,
    violations: [...unique].map(([id, finding]) => ({ id, ...finding })),
  }
}

declare const __forgeloopCheckerSha256: string | undefined

export function inspectArchitecture(root: string, policyPath: string): ArchitectureReport {
  const checkerSha256 =
    typeof __forgeloopCheckerSha256 === 'string'
      ? __forgeloopCheckerSha256
      : sha256(ts.version + '\n' + readFileSync(import.meta.filename, 'utf8'))
  const identity = { kind: 'architecture-report', schemaVersion: 1, checkerSha256 } as const
  let policySha256: string | null = null
  try {
    const policyText = readFileSync(policyPath, 'utf8')
    policySha256 = sha256(policyText)
    const result = scan(realpathSync(root), policyText)
    return {
      ...identity,
      ...result,
      policySha256,
      status: result.violations.length === 0 ? 'passed' : 'violations',
      errors: [],
    }
  } catch (error) {
    return {
      ...identity,
      policySha256,
      sourceSha256: null,
      status: 'unavailable',
      layerCount: 0,
      moduleGraph: [],
      violations: [],
      errors: [error instanceof Error ? error.message : String(error)],
    }
  }
}

export function measureDependencies(modules: readonly ModuleNode[]) {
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
  }
}
