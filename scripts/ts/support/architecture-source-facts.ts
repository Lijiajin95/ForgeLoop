import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { importsOf, type inspectArchitecture } from './architecture.ts'
import {
  completeGraph,
  detail,
  percentage,
  reading,
  type Evidence,
} from './architecture-measurements.ts'
import { isRecord, parseJsonRecord } from './runtime.ts'

type Report = ReturnType<typeof inspectArchitecture>
type Text = readonly [string, string]
type ClassSample = { readonly methods: number; readonly lcom: number | null }
type LayerTypes = {
  readonly interfaces: number
  readonly abstractClasses: number
  readonly classes: number
}
type ApiSurface = { readonly label: Text; readonly names: readonly string[] }

const sourceLabel = 'TypeScript · Git'

function sourceFile(root: string, path: string): ts.SourceFile {
  return ts.createSourceFile(
    path,
    readFileSync(join(root, path), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  )
}

function propertyName(node: ts.PropertyName): string | undefined {
  return ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteral(node)
    ? node.text
    : undefined
}

function staticMember(node: ts.ClassElement): boolean {
  return (
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.StaticKeyword) ?? false)
  )
}

function accessedFields(body: ts.Block, declared: ReadonlySet<string>): Set<string> {
  const fields = new Set<string>()
  function visit(node: ts.Node): void {
    if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassLike(node))
      return
    if (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword) {
      if (declared.has(node.name.text)) fields.add(node.name.text)
    }
    if (
      ts.isElementAccessExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      declared.has(node.argumentExpression.text)
    ) {
      fields.add(node.argumentExpression.text)
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(body, visit)
  return fields
}

function classSample(node: ts.ClassDeclaration): ClassSample {
  const declared = new Set<string>()
  const bodies: ts.Block[] = []
  for (const member of node.members) {
    if (staticMember(member)) continue
    if (ts.isPropertyDeclaration(member)) {
      const name = propertyName(member.name)
      if (name !== undefined) declared.add(name)
    }
    if (ts.isMethodDeclaration(member) && member.body) bodies.push(member.body)
  }
  if (declared.size === 0 || bodies.length < 2) return { methods: bodies.length, lcom: null }
  const fields = bodies.map((body) => accessedFields(body, declared))
  let disconnected = 0
  let shared = 0
  for (const [index, first] of fields.entries()) {
    for (const second of fields.slice(index + 1)) {
      if ([...first].some((field) => second.has(field))) shared += 1
      else disconnected += 1
    }
  }
  return { methods: bodies.length, lcom: Math.max(0, disconnected - shared) }
}

function typeSamples(source: ts.SourceFile) {
  let interfaces = 0
  let abstractClasses = 0
  const classes: ClassSample[] = []
  function visit(node: ts.Node): void {
    if (ts.isInterfaceDeclaration(node)) interfaces += 1
    if (ts.isClassDeclaration(node) && node.name) {
      if (
        ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.AbstractKeyword) === true
      ) {
        abstractClasses += 1
      }
      classes.push(classSample(node))
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return { interfaces, abstractClasses, classes }
}

function classDistribution(values: readonly number[]): string {
  const sorted = [...values].sort((left, right) => left - right)
  const mid = Math.floor(sorted.length / 2)
  const right = sorted[mid]
  if (right === undefined) return '— / — / 0'
  const median = sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? right) + right) / 2 : right
  return median + ' / ' + String(sorted.at(-1)) + ' / ' + sorted.length
}

function abstractionValues(report: Report, typeLayers: ReadonlyMap<string, LayerTypes>) {
  const paths = new Map(report.moduleGraph.map(({ path, layer }) => [path, layer]))
  const pairs = report.moduleGraph.flatMap(({ layer, dependsOn }) =>
    dependsOn.flatMap((path) => {
      const target = paths.get(path)
      return target === undefined || target === layer ? [] : [{ from: layer, to: target }]
    }),
  )
  return [...typeLayers]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([layer, counts]) => {
      const denominator = counts.interfaces + counts.classes
      const numerator = counts.interfaces + counts.abstractClasses
      const inbound = new Set(pairs.filter(({ to }) => to === layer).map(({ from }) => from))
      const outbound = new Set(pairs.filter(({ from }) => from === layer).map(({ to }) => to))
      const peers = inbound.size + outbound.size
      const distance =
        denominator === 0 || peers === 0
          ? '—'
          : percentage(Math.abs(numerator / denominator + outbound.size / peers - 1), 1)
      return detail([layer, layer], percentage(numerator, denominator) + ' / ' + distance)
    })
}

export function sourceCatalogEvidence(
  root: string,
  report: Report,
): Readonly<Record<string, Evidence>> {
  if (!completeGraph(report)) return {}
  const external = new Map<string, { files: number; layers: Set<string> }>()
  const classes: ClassSample[] = []
  const typeLayers = new Map<string, LayerTypes>()
  for (const { path, layer } of report.moduleGraph) {
    const source = sourceFile(root, path)
    const sample = typeSamples(source)
    const previous = typeLayers.get(layer)
    typeLayers.set(layer, {
      interfaces: (previous?.interfaces ?? 0) + sample.interfaces,
      abstractClasses: (previous?.abstractClasses ?? 0) + sample.abstractClasses,
      classes: (previous?.classes ?? 0) + sample.classes.length,
    })
    for (const item of sample.classes) classes.push(item)
    for (const specifier of importsOf(source).keys()) {
      if (ts.isExternalModuleNameRelative(specifier) || specifier.startsWith('#')) continue
      const dependency = external.get(specifier) ?? { files: 0, layers: new Set<string>() }
      dependency.files += 1
      dependency.layers.add(layer)
      external.set(specifier, dependency)
    }
  }
  const top = [...external].sort(
    ([a, left], [b, right]) => right.files - left.files || a.localeCompare(b),
  )
  return {
    'abstractness-distance': reading(
      sourceLabel,
      [
        '按契约层观察 A / D。接口和抽象类计入 A，孤立层的 D 留空。',
        'A / D by contract layer. A counts interfaces and abstract classes. Isolated layers have no D.',
      ],
      abstractionValues(report, typeLayers),
    ),
    'external-dependency-concentration': reading(
      sourceLabel,
      [
        '按非相对字面导入汇总，各项为直接引用文件数 / 涉及架构层数。',
        'Non-relative literal imports, shown as direct source files / contract layers.',
      ],
      [
        detail(['不同导入说明符', 'Distinct import specifiers'], external.size),
        ...top
          .slice(0, 5)
          .map(([name, item]) => detail([name, name], item.files + ' / ' + item.layers.size)),
      ],
    ),
    ...classCatalogEvidence(classes),
  }
}

function classCatalogEvidence(classes: readonly ClassSample[]): Readonly<Record<string, Evidence>> {
  const lcom = classes.flatMap(({ lcom }) => (lcom === null ? [] : [lcom]))
  return {
    ...(lcom.length === 0
      ? {}
      : {
          'class-cohesion': reading(
            sourceLabel,
            [
              'LCOM 使用同类已声明实例字段的直接访问。',
              'LCOM uses direct access to declared instance fields in each class.',
            ],
            [
              detail(
                ['LCOM 中位数 / 最大值 / 样本', 'LCOM median / max / sample'],
                classDistribution(lcom),
              ),
            ],
          ),
        }),
    ...(classes.length === 0
      ? {}
      : {
          'object-oriented-metrics': reading(
            sourceLabel,
            [
              'WMC 对有实现的实例方法各计 1。',
              'WMC gives each implemented instance method unit weight.',
            ],
            [
              detail(
                ['WMC 中位数 / 最大值 / 样本', 'WMC median / max / sample'],
                classDistribution(classes.map(({ methods }) => methods)),
              ),
            ],
          ),
        }),
  }
}

function packageSurfaces(root: string, manifest: string): readonly ApiSurface[] {
  const path = join(root, manifest)
  if (!existsSync(path)) return []
  let pkg: Record<string, unknown>
  try {
    pkg = parseJsonRecord(readFileSync(path, 'utf8'))
  } catch {
    return []
  }
  const exposed = pkg['exports']
  const explicit = isRecord(exposed)
    ? Object.keys(exposed).filter((key) => key.startsWith('.'))
    : []
  const exports = explicit.length > 0 ? explicit : exposed == null ? [] : ['.']
  const bin = pkg['bin']
  const commands = isRecord(bin)
    ? Object.keys(bin)
    : typeof bin === 'string' && typeof pkg['name'] === 'string'
      ? [pkg['name']]
      : []
  return [
    { label: ['npm 公开导出', 'npm exports'], names: exports },
    { label: ['公开命令', 'Package commands'], names: commands },
  ]
}

function endpointsOf(source: ts.SourceFile): readonly string[] | undefined {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    const endpoints = statement.declarationList.declarations.find(
      ({ name }) => ts.isIdentifier(name) && name.text === 'BOARD_ENDPOINTS',
    )
    const initializer = endpoints?.initializer
    if (!initializer || !ts.isArrayLiteralExpression(initializer)) continue
    const names = initializer.elements.flatMap((item) =>
      ts.isStringLiteralLike(item) ? [item.text] : [],
    )
    if (names.length === initializer.elements.length) return names
  }
  return undefined
}

function toolNames(source: ts.SourceFile, prefix: string): readonly string[] {
  const names = new Set<string>()
  function visit(node: ts.Node): void {
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'name' &&
      ts.isStringLiteralLike(node.initializer) &&
      node.initializer.text.startsWith(prefix)
    ) {
      names.add(node.initializer.text)
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(source, visit)
  return [...names]
}

export function apiSurface(
  root: string,
  source: string,
  manifest: string,
  toolPrefix: string | undefined,
): readonly ApiSurface[] {
  const result = [...packageSurfaces(root, manifest)]
  const boardPath = source + '/runtime/board-route.ts'
  const toolsPath = source + '/tools.ts'
  if (existsSync(join(root, boardPath))) {
    const names = endpointsOf(sourceFile(root, boardPath))
    if (names) result.push({ label: ['看板公开入口', 'Board endpoints'], names })
  }
  if (toolPrefix !== undefined && existsSync(join(root, toolsPath))) {
    result.push({
      label: ['登记的模型工具', 'Registered model tools'],
      names: toolNames(sourceFile(root, toolsPath), toolPrefix),
    })
  }
  return result
}

export function apiCatalogEvidence(
  current: readonly ApiSurface[],
  previous: readonly ApiSurface[] | undefined,
): Readonly<Record<string, Evidence>> {
  if (current.length === 0) return {}
  return {
    'api-surface': reading(
      sourceLabel,
      [
        '按已声明名称统计当前数量 / 相对第一父提交新增 / 删除。',
        'Declared name count / added / removed compared with the first parent.',
      ],
      current.map(({ label, names }) => {
        const before = previous?.find((item) => item.label[1] === label[1])
        if (!before) return detail(label, names.length)
        const currentNames = new Set(names)
        const previousNames = new Set(before.names)
        const added = names.filter((name) => !previousNames.has(name)).length
        const removed = before.names.filter((name) => !currentNames.has(name)).length
        return detail(label, names.length + ' / +' + added + ' / −' + removed)
      }),
    ),
  }
}
