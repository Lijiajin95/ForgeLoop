/**
 * Code complexity metrics for the architecture collector, built on the TypeScript compiler API.
 *
 * Algorithm identity: `COMPLEXITY_ALGORITHM` (`forgeloop-architecture-complexity` 1.0.0).
 * Cyclomatic complexity is McCabe's CC (1976): 1 + decision points.
 * Cognitive complexity is `forgeloop-cognitive-v1`, a documented SonarSource-inspired variant,
 * not a byte-for-byte reproduction of SonarSource cognitive complexity.
 *
 * Measured functions: function declarations, function expressions, arrow functions, class/object
 * methods, constructors, getters and setters that have a body. Overload/ambient signatures,
 * abstract methods, function types and class static blocks are not functions. Every nested
 * function-like node (callbacks, arrow callbacks, nested declarations, class methods) is measured
 * as its own function and excluded from its enclosing function's counters; a parent never
 * double-counts a nested function. Module top-level statements and class field initializers are
 * not attributed to any function. Parameter default initializers belong to the function whose
 * parameters they are.
 *
 * Decision points (cyclomatic +1, conditionalBranchCount +1): `if` (including `else if`),
 * `for`/`for-in`/`for-of`/`while`/`do-while`, each non-default `case`, `catch`, ternary `?:`,
 * each `&&`/`||`/`??` logical expression, and each optional-chain link (`?.` property/element
 * access or optional call). `else`, `default`, `switch` itself, `try`/`finally`, `await`, `async`,
 * `yield` and `new` add no cyclomatic branch; logical assignment (`&&=`/`||=`/`??=`) is an
 * assignment, not a logical expression.
 *
 * Cognitive complexity `forgeloop-cognitive-v1` (base 0):
 * - +1 + current nesting for `if`, loops, `switch`, ternary and `catch`; `else if` is evaluated
 *   at the same nesting as its `if` (so it contributes +1 flat), plain `else` contributes +1 flat.
 * - `switch` contributes +1 + nesting and each non-default `case` contributes +1 flat.
 * - Each maximal sequence of the same logical operator (`&&`, `||` or `??`) contributes +1 flat,
 *   so `a && b && c` is one sequence while `a && b || c` is two.
 * - Each optional-chain link contributes +1 flat.
 * - Nesting increments inside the bodies of `if`, loops, `switch` cases, `try`, `catch`, `finally`
 *   and `else`; nested functions restart at nesting 0. Ternaries, logical operators and optional
 *   chains do not increase nesting. Recursion and jump statements are not scored (difference from
 *   SonarSource).
 *
 * Max nesting depth counts nested control constructs (if, loops, switch, try/catch/finally) inside
 * a function, whether or not braces are used; else-if stays at the same depth as its if. Ternary,
 * logical and optional-chain expressions do not add nesting.
 *
 * Other function metrics: parameterCount excludes a TypeScript `this` parameter and counts a
 * destructured/rest/default parameter as one; returnPathCount counts explicit `return` statements
 * (an expression-bodied arrow counts as one; implicit fall-through is not counted); tryCatchCount
 * counts `try` statements (with catch and/or finally); directCallCount counts `CallExpression`
 * nodes (optional calls included; `new` excluded); internalStateMutationCount counts assignment
 * and update (`++`/`--`) targets rooted at `this`/`super` or at a binding declared outside the
 * function (module-level or enclosing function scope, including destructuring targets). Mutations
 * of local variables/parameters, property mutations rooted at locals/parameters, method calls
 * such as `push`/`set`, `for...of` loop-head targets, and `delete` are not counted.
 *
 * SLOC = physical lines containing at least one non-whitespace, non-comment token. File SLOC
 * covers the whole file (including imports/types); function SLOC covers lines intersecting the
 * function node's span. Blank and comment-only lines are excluded; lines with only braces count.
 *
 * File summaries use nearest-rank percentiles: sorted ascending, index ceil(p/100 * n) - 1
 * (clamped), so P90/P95 are always observed values; median averages the two middle values for
 * even counts. Empty sets yield null for min/median/P90/P95/max/mean and 0 for sum.
 *
 * Thresholds are configurable; defaults and sources are exported as
 * `DEFAULT_COMPLEXITY_THRESHOLDS` / `COMPLEXITY_THRESHOLD_SOURCES`. `highCyclomatic` follows
 * McCabe's 10 and ESLint's default; `highCognitive` follows SonarSource's default 15;
 * `hugeFunctionSloc` is ForgeLoop experimental (60 effective lines). highComplexity means
 * cyclomatic > highCyclomatic; huge means function SLOC > hugeFunctionSloc; highCognitive is
 * reported separately. Ratios are null when there are no functions.
 *
 * Graph input: fanIn/fanOut count distinct non-self files; transitiveImpactedFiles is the count of
 * other files that transitively depend on the file (reverse reachability, excluding itself).
 * Files absent from a supplied graph get null graph fields. Layers come from graph nodes.
 *
 * Growth hook: `complexityGrowth` compares baseline/current file snapshots (added/removed/net
 * cyclomatic and cognitive, growth rate null when baseline cyclomatic is 0); per-file status is
 * added/removed/changed/unchanged by cyclomatic sum delta. When given added line ranges, it
 * reports new-code complexity as the sum over current functions intersecting any added line
 * (whole-function attribution; a touched function is counted in full).
 */
import { Buffer } from 'node:buffer'
import ts from 'typescript'

export interface ComplexityThresholds {
  readonly highCyclomatic: number
  readonly highCognitive: number
  readonly hugeFunctionSloc: number
}

export const DEFAULT_COMPLEXITY_THRESHOLDS: ComplexityThresholds = {
  highCyclomatic: 10,
  highCognitive: 15,
  hugeFunctionSloc: 60,
}

export const COMPLEXITY_THRESHOLD_SOURCES: Readonly<Record<keyof ComplexityThresholds, string>> = {
  highCyclomatic:
    'McCabe (1976) recommends cyclomatic complexity <= 10; ESLint complexity rule default max is 10. Experimental for ForgeLoop, configurable.',
  highCognitive:
    'SonarSource cognitive complexity rule S3776 default threshold is 15; ForgeLoop cognitive v1 is a variant, so the threshold is experimental and configurable.',
  hugeFunctionSloc:
    'ForgeLoop experimental: 60 effective lines (ESLint max-lines-per-function default 50; this repository oxlint limit 300). Configurable.',
}

export const COMPLEXITY_ALGORITHM = {
  id: 'forgeloop-architecture-complexity',
  version: '1.0.0',
  cyclomatic: 'mccabe-cc-v1',
  cognitive: 'forgeloop-cognitive-v1',
  percentile: 'nearest-rank',
} as const

const LOGICAL_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
])

const ASSIGNMENT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
])

export type FunctionKind =
  'function' | 'function-expression' | 'arrow' | 'method' | 'constructor' | 'getter' | 'setter'

export interface FunctionComplexity {
  readonly name: string
  readonly kind: FunctionKind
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

export interface NumericDistribution {
  readonly count: number
  readonly sum: number
  readonly min: number | null
  readonly mean: number | null
  readonly median: number | null
  readonly p90: number | null
  readonly p95: number | null
  readonly max: number | null
}

export interface ComplexityGraphNode {
  readonly path: string
  readonly layer?: string
  readonly dependsOn: readonly string[]
}

export interface FileComplexity {
  readonly path: string
  readonly bytes: number
  readonly totalLines: number
  readonly sloc: number
  readonly functionCount: number
  readonly classCount: number
  readonly interfaceCount: number
  readonly typeAliasCount: number
  readonly publicExports: number
  readonly cyclomatic: NumericDistribution
  readonly cognitive: NumericDistribution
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
  readonly layer: string | null
  readonly functions: readonly FunctionComplexity[]
}

export interface ComplexityShare {
  readonly count: number
  readonly ratio: number | null
  readonly threshold: number
}

export interface ComplexityConcentration {
  readonly gini: number | null
  readonly topFileShare: number | null
  readonly topDecileShare: number | null
}

export interface TopContributor {
  readonly path: string
  readonly cyclomatic: number
  readonly cognitive: number
  readonly sloc: number
  readonly functionCount: number
  readonly share: number
}

export interface LayerComplexity {
  readonly layer: string
  readonly fileCount: number
  readonly functionCount: number
  readonly sloc: number
  readonly cyclomatic: NumericDistribution
  readonly cognitive: NumericDistribution
  readonly maxNestingDepth: number
  readonly highComplexity: ComplexityShare
  readonly hugeFunctions: ComplexityShare
}

export interface ProjectComplexity {
  readonly algorithm: typeof COMPLEXITY_ALGORITHM
  readonly thresholds: ComplexityThresholds
  readonly fileCount: number
  readonly functionCount: number
  readonly sloc: number
  readonly fileSize: NumericDistribution
  readonly functionSize: NumericDistribution
  readonly cyclomatic: NumericDistribution
  readonly cognitive: NumericDistribution
  readonly maxNestingDepth: number
  readonly highComplexity: ComplexityShare
  readonly highCognitive: ComplexityShare
  readonly hugeFunctions: ComplexityShare
  readonly concentration: ComplexityConcentration
  readonly topContributors: readonly TopContributor[]
  readonly growth: ComplexityGrowth | null
  readonly layers: readonly LayerComplexity[]
}

export interface LineRange {
  readonly start: number
  readonly end: number
}

export interface ComplexityGrowthInput {
  readonly baseline: readonly FileComplexity[]
  readonly current: readonly FileComplexity[]
  readonly addedLines?: Readonly<Record<string, readonly LineRange[]>>
}

export interface ComplexityGrowthFile {
  readonly path: string
  readonly status: 'added' | 'removed' | 'changed' | 'unchanged'
  readonly baselineCyclomatic: number
  readonly currentCyclomatic: number
  readonly added: number
  readonly removed: number
  readonly net: number
}

export interface NewCodeComplexity {
  readonly paths: readonly string[]
  readonly addedLines: number
  readonly functions: number
  readonly sloc: number
  readonly cyclomatic: number
  readonly cognitive: number
  readonly unmatchedPaths: readonly string[]
}

export interface ComplexityGrowth {
  readonly baselineCyclomatic: number
  readonly currentCyclomatic: number
  readonly baselineCognitive: number
  readonly currentCognitive: number
  readonly added: number
  readonly removed: number
  readonly net: number
  readonly addedCognitive: number
  readonly removedCognitive: number
  readonly netCognitive: number
  readonly growthRate: number | null
  readonly cognitiveGrowthRate: number | null
  readonly files: readonly ComplexityGrowthFile[]
  readonly newCode: NewCodeComplexity | null
}

export interface ComplexitySource {
  readonly path: string
  readonly source: string
}

export interface MeasureFileOptions {
  readonly thresholds?: Partial<ComplexityThresholds>
  readonly graph?: readonly ComplexityGraphNode[]
}

export interface MeasureFilesOptions {
  readonly thresholds?: Partial<ComplexityThresholds>
  readonly graph?: readonly ComplexityGraphNode[]
}

export interface AggregateComplexityOptions {
  readonly thresholds?: Partial<ComplexityThresholds>
  readonly graph?: readonly ComplexityGraphNode[]
  readonly baseline?: readonly FileComplexity[]
  readonly addedLines?: Readonly<Record<string, readonly LineRange[]>>
  readonly topN?: number
}

export interface GraphComplexityMetrics {
  readonly fanIn: Readonly<Record<string, number>>
  readonly fanOut: Readonly<Record<string, number>>
  readonly transitiveImpactedFiles: Readonly<Record<string, number>>
  readonly layerByPath: Readonly<Record<string, string>>
}

function resolveThresholds(
  overrides: Partial<ComplexityThresholds> | undefined,
): ComplexityThresholds {
  return { ...DEFAULT_COMPLEXITY_THRESHOLDS, ...overrides }
}

function comparePaths(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function sumOf(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

function maxOf(values: readonly number[]): number {
  return values.reduce((maximum, value) => Math.max(maximum, value), 0)
}

function medianOf(sorted: readonly number[]): number | null {
  const count = sorted.length
  if (count === 0) return null
  const middle = Math.floor(count / 2)
  if (count % 2 === 1) return sorted[middle] ?? null
  const lower = sorted[middle - 1]
  const upper = sorted[middle]
  if (lower === undefined || upper === undefined) return null
  return (lower + upper) / 2
}

function percentileOf(sorted: readonly number[], percent: number): number | null {
  if (sorted.length === 0) return null
  const rank = Math.ceil((percent / 100) * sorted.length)
  const index = Math.min(Math.max(rank, 1), sorted.length) - 1
  return sorted[index] ?? null
}

export function numericDistribution(values: readonly number[]): NumericDistribution {
  const sorted = [...values].sort((left, right) => left - right)
  const count = sorted.length
  if (count === 0) {
    return {
      count: 0,
      sum: 0,
      min: null,
      mean: null,
      median: null,
      p90: null,
      p95: null,
      max: null,
    }
  }
  const sum = sumOf(sorted)
  return {
    count,
    sum,
    min: sorted[0] ?? null,
    mean: sum / count,
    median: medianOf(sorted),
    p90: percentileOf(sorted, 90),
    p95: percentileOf(sorted, 95),
    max: sorted[count - 1] ?? null,
  }
}

function shareOf(count: number, total: number, threshold: number): ComplexityShare {
  return { count, ratio: total === 0 ? null : count / total, threshold }
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function propertyNameText(name: ts.PropertyName): string | undefined {
  if (
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text
  }
  return undefined
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false
}

function addBindingNames(name: ts.BindingName, names: Set<string>): void {
  if (ts.isIdentifier(name)) {
    names.add(name.text)
    return
  }
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue
    addBindingNames(element.name, names)
  }
}

function bindingNameCount(name: ts.BindingName): number {
  if (ts.isIdentifier(name)) return 1
  let total = 0
  for (const element of name.elements) {
    if (ts.isOmittedExpression(element)) continue
    total += bindingNameCount(element.name)
  }
  return total
}

function countPublicExports(sourceFile: ts.SourceFile): number {
  let total = 0
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement)) {
      total += 1
      continue
    }
    if (ts.isExportDeclaration(statement)) {
      total += exportDeclarationCount(statement)
      continue
    }
    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        total += bindingNameCount(declaration.name)
      }
      continue
    }
    if (isExportableDeclaration(statement)) total += 1
  }
  return total
}

function exportDeclarationCount(statement: ts.ExportDeclaration): number {
  const clause = statement.exportClause
  if (clause === undefined) return 1
  if (ts.isNamedExports(clause)) return clause.elements.length
  return 1
}

function isExportableDeclaration(statement: ts.Statement): boolean {
  return (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement)
  )
}

function countDeclarations(sourceFile: ts.SourceFile): {
  readonly classes: number
  readonly interfaces: number
  readonly typeAliases: number
} {
  let classes = 0
  let interfaces = 0
  let typeAliases = 0
  function visit(node: ts.Node): void {
    if (ts.isClassDeclaration(node)) classes += 1
    else if (ts.isInterfaceDeclaration(node)) interfaces += 1
    else if (ts.isTypeAliasDeclaration(node)) typeAliases += 1
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(sourceFile, visit)
  return { classes, interfaces, typeAliases }
}

function codeLinePrefix(sourceFile: ts.SourceFile): readonly number[] {
  const totalLines = sourceFile.getLineStarts().length
  const marked = new Array<boolean>(totalLines).fill(false)
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    sourceFile.languageVariant,
    sourceFile.text,
  )
  let token = scanner.scan()
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    const start = scanner.getTokenPos()
    const end = scanner.getTextPos()
    const firstLine = sourceFile.getLineAndCharacterOfPosition(start).line
    const lastLine = sourceFile.getLineAndCharacterOfPosition(Math.max(start, end - 1)).line
    for (let line = firstLine; line <= lastLine; line += 1) marked[line] = true
    token = scanner.scan()
  }
  const prefix: number[] = [0]
  for (const flag of marked) prefix.push((prefix.at(-1) ?? 0) + (flag ? 1 : 0))
  return prefix
}

function codeSloc(prefix: readonly number[], startLine: number, endLine: number): number {
  return (prefix[endLine] ?? 0) - (prefix[startLine - 1] ?? 0)
}

function lineAt(sourceFile: ts.SourceFile, position: number): number {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1
}

function scriptKindOf(path: string): ts.ScriptKind {
  const lower = path.toLowerCase()
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return ts.ScriptKind.JS
  }
  if (lower.endsWith('.json')) return ts.ScriptKind.JSON
  return ts.ScriptKind.TS
}

function createSourceFile(path: string, source: string): ts.SourceFile {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKindOf(path))
}

type MeasuredFunction =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.ConstructorDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration

function isMeasuredFunction(node: ts.Node): node is MeasuredFunction {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    return node.body !== undefined
  }
  if (
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    return node.body !== undefined
  }
  return false
}

function collectFunctionNodes(sourceFile: ts.SourceFile): MeasuredFunction[] {
  const found: MeasuredFunction[] = []
  function visit(node: ts.Node): void {
    if (isMeasuredFunction(node)) found.push(node)
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(sourceFile, visit)
  return found.sort((left, right) => left.getStart(sourceFile) - right.getStart(sourceFile))
}

function functionKindOf(node: MeasuredFunction): FunctionKind {
  if (ts.isFunctionDeclaration(node)) return 'function'
  if (ts.isFunctionExpression(node)) return 'function-expression'
  if (ts.isArrowFunction(node)) return 'arrow'
  if (ts.isConstructorDeclaration(node)) return 'constructor'
  if (ts.isGetAccessorDeclaration(node)) return 'getter'
  if (ts.isSetAccessorDeclaration(node)) return 'setter'
  return 'method'
}

function inferredNameOf(node: ts.Node): string | undefined {
  const parent = node.parent
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isMethodDeclaration(parent)
  ) {
    return propertyNameText(parent.name)
  }
  if (ts.isBinaryExpression(parent) && parent.right === node && ts.isIdentifier(parent.left)) {
    return parent.left.text
  }
  if (ts.isExportAssignment(parent)) return 'default'
  if (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent)
  ) {
    return inferredNameOf(parent)
  }
  return undefined
}

function ownerNameOf(node: ts.Node): string | undefined {
  const parent = node.parent
  if (ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) {
    if (parent.name !== undefined) return parent.name.text
    return inferredNameOf(parent)
  }
  if (ts.isObjectLiteralExpression(parent)) return inferredNameOf(parent)
  return undefined
}

function functionDisplayName(node: MeasuredFunction, sourceFile: ts.SourceFile): string {
  if (ts.isConstructorDeclaration(node)) {
    const owner = ownerNameOf(node)
    return owner === undefined ? 'constructor' : owner + '.constructor'
  }
  if (
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    const member = propertyNameText(node.name) ?? '<computed>'
    const owner = ownerNameOf(node)
    return owner === undefined ? member : owner + '.' + member
  }
  const declared = ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)
  if (declared && node.name !== undefined) return node.name.text
  const inferred = inferredNameOf(node)
  if (inferred !== undefined) return inferred
  return '<anonymous@' + lineAt(sourceFile, node.getStart(sourceFile)) + '>'
}

function addImportBindings(statement: ts.ImportDeclaration, names: Set<string>): void {
  const clause = statement.importClause
  if (clause === undefined) return
  if (clause.name !== undefined) names.add(clause.name.text)
  const bindings = clause.namedBindings
  if (bindings === undefined) return
  if (ts.isNamespaceImport(bindings)) {
    names.add(bindings.name.text)
    return
  }
  for (const element of bindings.elements) names.add(element.name.text)
}

function collectTopLevelBindings(sourceFile: ts.SourceFile, names: Set<string>): void {
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, names)
      }
    } else if (ts.isImportDeclaration(statement)) {
      addImportBindings(statement, names)
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isImportEqualsDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      names.add(statement.name.text)
    } else if (ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name)) {
      names.add(statement.name.text)
    }
  }
}

function collectDeclarations(node: ts.Node, names: Set<string>): void {
  if (isMeasuredFunction(node)) {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) names.add(node.name.text)
    return
  }
  if (ts.isVariableDeclaration(node)) addBindingNames(node.name, names)
  else if (ts.isClassDeclaration(node) && node.name !== undefined) names.add(node.name.text)
  else if (ts.isEnumDeclaration(node)) names.add(node.name.text)
  else if (ts.isCatchClause(node) && node.variableDeclaration !== undefined) {
    addBindingNames(node.variableDeclaration.name, names)
  }
  ts.forEachChild(node, (child) => collectDeclarations(child, names))
}

function collectEnclosingBindings(node: MeasuredFunction, names: Set<string>): void {
  for (const parameter of node.parameters) addBindingNames(parameter.name, names)
  if (node.body !== undefined) collectDeclarations(node.body, names)
}

function externalBindingsOf(node: MeasuredFunction): Set<string> {
  const names = new Set<string>()
  let current: ts.Node = node
  while (!ts.isSourceFile(current)) current = current.parent
  collectTopLevelBindings(current, names)
  let ancestor: ts.Node = node.parent
  while (!ts.isSourceFile(ancestor)) {
    if (isMeasuredFunction(ancestor)) collectEnclosingBindings(ancestor, names)
    ancestor = ancestor.parent
  }
  return names
}

function assignmentTargets(node: ts.Expression): ts.Expression[] {
  const expression = unwrapExpression(node)
  if (ts.isArrayLiteralExpression(expression)) {
    return expression.elements.flatMap((element) => {
      if (ts.isOmittedExpression(element)) return []
      if (ts.isSpreadElement(element)) return assignmentTargets(element.expression)
      return assignmentTargets(element)
    })
  }
  if (ts.isObjectLiteralExpression(expression)) {
    return expression.properties.flatMap((property) => {
      if (ts.isShorthandPropertyAssignment(property)) return [property.name]
      if (ts.isPropertyAssignment(property)) return assignmentTargets(property.initializer)
      if (ts.isSpreadAssignment(property)) return assignmentTargets(property.expression)
      return []
    })
  }
  return [expression]
}

function rootExpressionOf(node: ts.Expression): ts.Expression {
  let current = unwrapExpression(node)
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    current = unwrapExpression(current.expression)
  }
  return current
}

function isInternalStateTarget(target: ts.Expression, external: ReadonlySet<string>): boolean {
  const expression = unwrapExpression(target)
  if (ts.isIdentifier(expression)) return external.has(expression.text)
  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) {
    const root = rootExpressionOf(expression)
    if (root.kind === ts.SyntaxKind.ThisKeyword || root.kind === ts.SyntaxKind.SuperKeyword) {
      return true
    }
    return ts.isIdentifier(root) && external.has(root.text)
  }
  return false
}

interface Counters {
  cyclomatic: number
  cognitive: number
  branches: number
  maxNesting: number
  returns: number
  tryCatches: number
  calls: number
  mutations: number
}

interface WalkContext {
  readonly counters: Counters
  readonly external: ReadonlySet<string>
}

function createCounters(): Counters {
  return {
    cyclomatic: 1,
    cognitive: 0,
    branches: 0,
    maxNesting: 0,
    returns: 0,
    tryCatches: 0,
    calls: 0,
    mutations: 0,
  }
}

function hasQuestionDot(node: ts.Node): boolean {
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node) ||
    ts.isCallExpression(node)
  ) {
    return node.questionDotToken !== undefined
  }
  return false
}

function addBranch(counters: Counters, cognitive: number): void {
  counters.cyclomatic += 1
  counters.branches += 1
  counters.cognitive += cognitive
}

function bumpNesting(counters: Counters, depth: number): void {
  counters.maxNesting = Math.max(counters.maxNesting, depth)
}

function walkChildren(node: ts.Node, depth: number, context: WalkContext): void {
  ts.forEachChild(node, (child) => walkNode(child, depth, context))
}

function isLogicalExpression(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && LOGICAL_OPERATORS.has(node.operatorToken.kind)
}

function continuesLogicalSequence(node: ts.BinaryExpression): boolean {
  let parent: ts.Node = node.parent
  while (ts.isParenthesizedExpression(parent)) parent = parent.parent
  return isLogicalExpression(parent) && parent.operatorToken.kind === node.operatorToken.kind
}

function walkLogical(node: ts.BinaryExpression, depth: number, context: WalkContext): void {
  context.counters.cyclomatic += 1
  context.counters.branches += 1
  if (!continuesLogicalSequence(node)) context.counters.cognitive += 1
  walkNode(node.left, depth, context)
  walkNode(node.right, depth, context)
}

function walkIf(node: ts.IfStatement, depth: number, context: WalkContext): void {
  addBranch(context.counters, 1 + depth)
  bumpNesting(context.counters, depth + 1)
  walkNode(node.expression, depth, context)
  walkNode(node.thenStatement, depth + 1, context)
  const otherwise = node.elseStatement
  if (otherwise === undefined) return
  if (ts.isIfStatement(otherwise)) {
    walkNode(otherwise, depth, context)
    return
  }
  context.counters.cognitive += 1
  walkNode(otherwise, depth + 1, context)
}

function walkIteration(node: ts.IterationStatement, depth: number, context: WalkContext): void {
  addBranch(context.counters, 1 + depth)
  bumpNesting(context.counters, depth + 1)
  ts.forEachChild(node, (child) =>
    walkNode(child, child === node.statement ? depth + 1 : depth, context),
  )
}

function walkSwitch(node: ts.SwitchStatement, depth: number, context: WalkContext): void {
  context.counters.cognitive += 1 + depth
  bumpNesting(context.counters, depth + 1)
  walkNode(node.expression, depth, context)
  for (const clause of node.caseBlock.clauses) {
    if (!ts.isDefaultClause(clause)) addBranch(context.counters, 1)
    walkNode(clause, depth + 1, context)
  }
}

function walkTry(node: ts.TryStatement, depth: number, context: WalkContext): void {
  context.counters.tryCatches += 1
  bumpNesting(context.counters, depth + 1)
  walkNode(node.tryBlock, depth + 1, context)
  if (node.catchClause !== undefined) {
    addBranch(context.counters, 1 + depth)
    walkNode(node.catchClause, depth + 1, context)
  }
  if (node.finallyBlock !== undefined) walkNode(node.finallyBlock, depth + 1, context)
}

function isUpdateExpression(
  node: ts.Node,
): node is ts.PrefixUnaryExpression | ts.PostfixUnaryExpression {
  if (ts.isPrefixUnaryExpression(node)) {
    return (
      node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken
    )
  }
  return ts.isPostfixUnaryExpression(node)
}

function countMutationTargets(target: ts.Expression, context: WalkContext): void {
  for (const leaf of assignmentTargets(target)) {
    if (isInternalStateTarget(leaf, context.external)) context.counters.mutations += 1
  }
}

function walkNode(node: ts.Node, depth: number, context: WalkContext): void {
  if (isMeasuredFunction(node) || ts.isClassLike(node)) return
  if (hasQuestionDot(node)) addBranch(context.counters, 1)
  if (ts.isIfStatement(node)) {
    walkIf(node, depth, context)
    return
  }
  if (ts.isIterationStatement(node, false)) {
    walkIteration(node, depth, context)
    return
  }
  if (ts.isSwitchStatement(node)) {
    walkSwitch(node, depth, context)
    return
  }
  if (ts.isTryStatement(node)) {
    walkTry(node, depth, context)
    return
  }
  if (ts.isConditionalExpression(node)) {
    addBranch(context.counters, 1 + depth)
    walkChildren(node, depth, context)
    return
  }
  if (isLogicalExpression(node)) {
    walkLogical(node, depth, context)
    return
  }
  if (ts.isReturnStatement(node)) {
    context.counters.returns += 1
    walkChildren(node, depth, context)
    return
  }
  if (ts.isCallExpression(node)) {
    context.counters.calls += 1
    walkChildren(node, depth, context)
    return
  }
  if (isUpdateExpression(node)) {
    countMutationTargets(node.operand, context)
    walkChildren(node, depth, context)
    return
  }
  if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind)) {
    countMutationTargets(node.left, context)
    walkChildren(node, depth, context)
    return
  }
  walkChildren(node, depth, context)
}

function parameterCountOf(node: MeasuredFunction): number {
  return node.parameters.filter(
    (parameter) => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'),
  ).length
}

function measureFunction(
  node: MeasuredFunction,
  sourceFile: ts.SourceFile,
  codePrefix: readonly number[],
  thresholds: ComplexityThresholds,
): FunctionComplexity {
  const counters = createCounters()
  const context: WalkContext = { counters, external: externalBindingsOf(node) }
  for (const parameter of node.parameters) {
    if (parameter.initializer !== undefined) walkNode(parameter.initializer, 0, context)
  }
  const body = node.body
  if (body !== undefined) {
    if (!ts.isBlock(body)) context.counters.returns += 1
    walkNode(body, 0, context)
  }
  const start = node.getStart(sourceFile)
  const end = node.getEnd()
  const line = lineAt(sourceFile, start)
  const endLine = lineAt(sourceFile, Math.max(start, end - 1))
  const sloc = codeSloc(codePrefix, line, endLine)
  return {
    name: functionDisplayName(node, sourceFile),
    kind: functionKindOf(node),
    async: hasModifier(node, ts.SyntaxKind.AsyncKeyword),
    line,
    endLine,
    sloc,
    parameterCount: parameterCountOf(node),
    cyclomaticComplexity: counters.cyclomatic,
    cognitiveComplexity: counters.cognitive,
    conditionalBranchCount: counters.branches,
    maxNestingDepth: counters.maxNesting,
    returnPathCount: counters.returns,
    tryCatchCount: counters.tryCatches,
    directCallCount: counters.calls,
    internalStateMutationCount: counters.mutations,
    huge: sloc > thresholds.hugeFunctionSloc,
    highComplexity: counters.cyclomatic > thresholds.highCyclomatic,
    highCognitive: counters.cognitive > thresholds.highCognitive,
  }
}

function measureSource(
  path: string,
  source: string,
  thresholds: ComplexityThresholds,
): FileComplexity {
  const sourceFile = createSourceFile(path, source)
  const codePrefix = codeLinePrefix(sourceFile)
  const totalLines = source.length === 0 ? 0 : sourceFile.getLineStarts().length
  const functions = collectFunctionNodes(sourceFile).map((node) =>
    measureFunction(node, sourceFile, codePrefix, thresholds),
  )
  const cyclomaticValues = functions.map((fn) => fn.cyclomaticComplexity)
  const cognitiveValues = functions.map((fn) => fn.cognitiveComplexity)
  const declarations = countDeclarations(sourceFile)
  const hugeCount = functions.filter((fn) => fn.huge).length
  const highCount = functions.filter((fn) => fn.highComplexity).length
  const highCognitiveCount = functions.filter((fn) => fn.highCognitive).length
  return {
    path,
    bytes: Buffer.byteLength(source, 'utf8'),
    totalLines,
    sloc: codePrefix[totalLines] ?? 0,
    functionCount: functions.length,
    classCount: declarations.classes,
    interfaceCount: declarations.interfaces,
    typeAliasCount: declarations.typeAliases,
    publicExports: countPublicExports(sourceFile),
    cyclomatic: numericDistribution(cyclomaticValues),
    cognitive: numericDistribution(cognitiveValues),
    maxNestingDepth: maxOf(functions.map((fn) => fn.maxNestingDepth)),
    hugeFunctionCount: hugeCount,
    hugeFunctionRatio: shareOf(hugeCount, functions.length, thresholds.hugeFunctionSloc).ratio,
    highComplexityFunctionCount: highCount,
    highComplexityFunctionRatio: shareOf(highCount, functions.length, thresholds.highCyclomatic)
      .ratio,
    highCognitiveFunctionCount: highCognitiveCount,
    highCognitiveFunctionRatio: shareOf(
      highCognitiveCount,
      functions.length,
      thresholds.highCognitive,
    ).ratio,
    fanIn: null,
    fanOut: null,
    transitiveImpactedFiles: null,
    layer: null,
    functions,
  }
}

export function measureFileComplexity(
  path: string,
  source: string,
  options: MeasureFileOptions = {},
): FileComplexity {
  const measured = measureSource(path, source, resolveThresholds(options.thresholds))
  if (options.graph === undefined) return measured
  return applyGraphComplexity([measured], options.graph)[0] ?? measured
}

export function measureFilesComplexity(
  sources: readonly ComplexitySource[],
  options: MeasureFilesOptions = {},
): FileComplexity[] {
  const thresholds = resolveThresholds(options.thresholds)
  const measured = sources.map(({ path, source }) => measureSource(path, source, thresholds))
  if (options.graph === undefined) return measured
  return applyGraphComplexity(measured, options.graph)
}

export function graphComplexity(graph: readonly ComplexityGraphNode[]): GraphComplexityMetrics {
  const nodeByPath = new Map<string, ComplexityGraphNode>()
  for (const node of graph) nodeByPath.set(node.path, node)
  const paths = [...nodeByPath.keys()].sort(comparePaths)
  const outgoing = new Map<string, Set<string>>()
  const incoming = new Map<string, Set<string>>()
  for (const path of paths) {
    const node = nodeByPath.get(path)
    if (node === undefined) continue
    const targets = new Set(node.dependsOn.filter((target) => target !== path))
    outgoing.set(path, targets)
    for (const target of targets) {
      const dependents = incoming.get(target) ?? new Set<string>()
      dependents.add(path)
      incoming.set(target, dependents)
    }
  }
  const fanIn: Record<string, number> = {}
  const fanOut: Record<string, number> = {}
  const transitiveImpactedFiles: Record<string, number> = {}
  const layerByPath: Record<string, string> = {}
  for (const path of paths) {
    fanIn[path] = incoming.get(path)?.size ?? 0
    fanOut[path] = outgoing.get(path)?.size ?? 0
    transitiveImpactedFiles[path] = reverseReachable(path, incoming).size
    const layer = nodeByPath.get(path)?.layer
    if (layer !== undefined) layerByPath[path] = layer
  }
  return { fanIn, fanOut, transitiveImpactedFiles, layerByPath }
}

function reverseReachable(
  path: string,
  incoming: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const seen = new Set<string>()
  const queue = [path]
  while (queue.length > 0) {
    const current = queue.pop()
    if (current === undefined) break
    for (const dependent of incoming.get(current) ?? []) {
      if (dependent === path || seen.has(dependent)) continue
      seen.add(dependent)
      queue.push(dependent)
    }
  }
  return seen
}

export function applyGraphComplexity(
  files: readonly FileComplexity[],
  graph: readonly ComplexityGraphNode[],
): FileComplexity[] {
  const metrics = graphComplexity(graph)
  return files.map((file) => ({
    ...file,
    fanIn: metrics.fanIn[file.path] ?? null,
    fanOut: metrics.fanOut[file.path] ?? null,
    transitiveImpactedFiles: metrics.transitiveImpactedFiles[file.path] ?? null,
    layer: metrics.layerByPath[file.path] ?? null,
  }))
}

function growthFile(
  path: string,
  baseline: FileComplexity | undefined,
  current: FileComplexity | undefined,
): ComplexityGrowthFile {
  const baselineCyclomatic = baseline?.cyclomatic.sum ?? 0
  const currentCyclomatic = current?.cyclomatic.sum ?? 0
  const net = currentCyclomatic - baselineCyclomatic
  let status: ComplexityGrowthFile['status'] = 'unchanged'
  if (baseline === undefined) status = 'added'
  else if (current === undefined) status = 'removed'
  else if (net !== 0) status = 'changed'
  return {
    path,
    status,
    baselineCyclomatic,
    currentCyclomatic,
    added: Math.max(net, 0),
    removed: Math.max(-net, 0),
    net,
  }
}

function mergeLineRanges(ranges: readonly LineRange[]): LineRange[] {
  const normalized = ranges
    .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end))
    .map((range) => ({
      start: Math.max(1, Math.trunc(range.start)),
      end: Math.max(1, Math.trunc(range.end)),
    }))
    .filter((range) => range.end >= range.start)
    .sort((left, right) => left.start - right.start || left.end - right.end)
  const merged: LineRange[] = []
  for (const range of normalized) {
    const last = merged[merged.length - 1]
    if (last !== undefined && range.start <= last.end + 1) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) }
    } else {
      merged.push(range)
    }
  }
  return merged
}

function functionTouchesRange(
  functionComplexity: FunctionComplexity,
  ranges: readonly LineRange[],
): boolean {
  return ranges.some(
    (range) => functionComplexity.line <= range.end && functionComplexity.endLine >= range.start,
  )
}

function newCodeComplexity(
  current: ReadonlyMap<string, FileComplexity>,
  addedLines: Readonly<Record<string, readonly LineRange[]>>,
): NewCodeComplexity {
  const paths: string[] = []
  const unmatchedPaths: string[] = []
  let lineCount = 0
  let functionCount = 0
  let sloc = 0
  let cyclomatic = 0
  let cognitive = 0
  for (const path of Object.keys(addedLines).sort(comparePaths)) {
    const file = current.get(path)
    if (file === undefined) {
      unmatchedPaths.push(path)
      continue
    }
    const ranges = mergeLineRanges(addedLines[path] ?? [])
    if (ranges.length === 0) continue
    paths.push(path)
    lineCount += ranges.reduce((total, range) => total + range.end - range.start + 1, 0)
    for (const functionComplexity of file.functions) {
      if (!functionTouchesRange(functionComplexity, ranges)) continue
      functionCount += 1
      sloc += functionComplexity.sloc
      cyclomatic += functionComplexity.cyclomaticComplexity
      cognitive += functionComplexity.cognitiveComplexity
    }
  }
  return {
    paths,
    addedLines: lineCount,
    functions: functionCount,
    sloc,
    cyclomatic,
    cognitive,
    unmatchedPaths,
  }
}

export function complexityGrowth(input: ComplexityGrowthInput): ComplexityGrowth {
  const baseline = new Map(input.baseline.map((file) => [file.path, file]))
  const current = new Map(input.current.map((file) => [file.path, file]))
  const paths = [...new Set([...baseline.keys(), ...current.keys()])].sort(comparePaths)
  const files = paths.map((path) => growthFile(path, baseline.get(path), current.get(path)))
  const baselineCyclomatic = sumOf(input.baseline.map((file) => file.cyclomatic.sum))
  const currentCyclomatic = sumOf(input.current.map((file) => file.cyclomatic.sum))
  const baselineCognitive = sumOf(input.baseline.map((file) => file.cognitive.sum))
  const currentCognitive = sumOf(input.current.map((file) => file.cognitive.sum))
  const cognitiveDeltas = paths.map(
    (path) => (current.get(path)?.cognitive.sum ?? 0) - (baseline.get(path)?.cognitive.sum ?? 0),
  )
  const net = currentCyclomatic - baselineCyclomatic
  const netCognitive = currentCognitive - baselineCognitive
  return {
    baselineCyclomatic,
    currentCyclomatic,
    baselineCognitive,
    currentCognitive,
    added: sumOf(files.map((file) => file.added)),
    removed: sumOf(files.map((file) => file.removed)),
    net,
    addedCognitive: sumOf(cognitiveDeltas.map((delta) => Math.max(delta, 0))),
    removedCognitive: sumOf(cognitiveDeltas.map((delta) => Math.max(-delta, 0))),
    netCognitive,
    growthRate: baselineCyclomatic === 0 ? null : net / baselineCyclomatic,
    cognitiveGrowthRate: baselineCognitive === 0 ? null : netCognitive / baselineCognitive,
    files,
    newCode: input.addedLines === undefined ? null : newCodeComplexity(current, input.addedLines),
  }
}

function giniCoefficient(values: readonly number[]): number | null {
  const count = values.length
  if (count === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const total = sumOf(sorted)
  if (total === 0) return 0
  let weighted = 0
  for (const [index, value] of sorted.entries()) weighted += (index + 1) * value
  return (2 * weighted) / (count * total) - (count + 1) / count
}

function concentrationOf(files: readonly FileComplexity[]): ComplexityConcentration {
  if (files.length === 0) return { gini: null, topFileShare: null, topDecileShare: null }
  const values = files.map((file) => file.cyclomatic.sum)
  const total = sumOf(values)
  const gini = giniCoefficient(values)
  if (total === 0) return { gini, topFileShare: 0, topDecileShare: 0 }
  const sorted = [...values].sort((left, right) => right - left)
  const decileCount = Math.max(1, Math.ceil(sorted.length * 0.1))
  return {
    gini,
    topFileShare: (sorted[0] ?? 0) / total,
    topDecileShare: sumOf(sorted.slice(0, decileCount)) / total,
  }
}

function topContributorsOf(files: readonly FileComplexity[], limit: number): TopContributor[] {
  const total = sumOf(files.map((file) => file.cyclomatic.sum))
  const sorted = [...files].sort(
    (left, right) =>
      right.cyclomatic.sum - left.cyclomatic.sum || comparePaths(left.path, right.path),
  )
  const size = Math.max(0, Math.trunc(limit))
  return sorted.slice(0, size).map((file) => ({
    path: file.path,
    cyclomatic: file.cyclomatic.sum,
    cognitive: file.cognitive.sum,
    sloc: file.sloc,
    functionCount: file.functionCount,
    share: total === 0 ? 0 : file.cyclomatic.sum / total,
  }))
}

function layerAggregatesOf(
  files: readonly FileComplexity[],
  thresholds: ComplexityThresholds,
): LayerComplexity[] {
  const groups = new Map<string, FileComplexity[]>()
  for (const file of files) {
    const layer = file.layer ?? 'unassigned'
    const group = groups.get(layer) ?? []
    group.push(file)
    groups.set(layer, group)
  }
  return [...groups.keys()].sort(comparePaths).map((layer) => {
    const group = groups.get(layer) ?? []
    const functions = group.flatMap((file) => file.functions)
    return {
      layer,
      fileCount: group.length,
      functionCount: functions.length,
      sloc: sumOf(group.map((file) => file.sloc)),
      cyclomatic: numericDistribution(functions.map((fn) => fn.cyclomaticComplexity)),
      cognitive: numericDistribution(functions.map((fn) => fn.cognitiveComplexity)),
      maxNestingDepth: maxOf(functions.map((fn) => fn.maxNestingDepth)),
      highComplexity: shareOf(
        functions.filter((fn) => fn.cyclomaticComplexity > thresholds.highCyclomatic).length,
        functions.length,
        thresholds.highCyclomatic,
      ),
      hugeFunctions: shareOf(
        functions.filter((fn) => fn.sloc > thresholds.hugeFunctionSloc).length,
        functions.length,
        thresholds.hugeFunctionSloc,
      ),
    }
  })
}

export function aggregateComplexity(
  files: readonly FileComplexity[],
  options: AggregateComplexityOptions = {},
): ProjectComplexity {
  const thresholds = resolveThresholds(options.thresholds)
  const measured = options.graph === undefined ? files : applyGraphComplexity(files, options.graph)
  const sortedFiles = [...measured].sort((left, right) => comparePaths(left.path, right.path))
  const functions = sortedFiles.flatMap((file) => file.functions)
  const cyclomaticValues = functions.map((fn) => fn.cyclomaticComplexity)
  const cognitiveValues = functions.map((fn) => fn.cognitiveComplexity)
  return {
    algorithm: COMPLEXITY_ALGORITHM,
    thresholds,
    fileCount: sortedFiles.length,
    functionCount: functions.length,
    sloc: sumOf(sortedFiles.map((file) => file.sloc)),
    fileSize: numericDistribution(sortedFiles.map((file) => file.sloc)),
    functionSize: numericDistribution(functions.map((fn) => fn.sloc)),
    cyclomatic: numericDistribution(cyclomaticValues),
    cognitive: numericDistribution(cognitiveValues),
    maxNestingDepth: maxOf(functions.map((fn) => fn.maxNestingDepth)),
    highComplexity: shareOf(
      functions.filter((fn) => fn.cyclomaticComplexity > thresholds.highCyclomatic).length,
      functions.length,
      thresholds.highCyclomatic,
    ),
    highCognitive: shareOf(
      functions.filter((fn) => fn.cognitiveComplexity > thresholds.highCognitive).length,
      functions.length,
      thresholds.highCognitive,
    ),
    hugeFunctions: shareOf(
      functions.filter((fn) => fn.sloc > thresholds.hugeFunctionSloc).length,
      functions.length,
      thresholds.hugeFunctionSloc,
    ),
    concentration: concentrationOf(sortedFiles),
    topContributors: topContributorsOf(sortedFiles, options.topN ?? 10),
    growth:
      options.baseline === undefined
        ? null
        : complexityGrowth({
            baseline: options.baseline,
            current: measured,
            ...(options.addedLines === undefined ? {} : { addedLines: options.addedLines }),
          }),
    layers: layerAggregatesOf(sortedFiles, thresholds),
  }
}
