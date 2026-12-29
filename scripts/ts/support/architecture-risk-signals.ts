import { createHash } from 'node:crypto'
import ts from 'typescript'

export interface FileSignals {
  path: string
  errors: { concern: string; name: string; line: number }[]
  machines: { name: string; branches: number }[]
  actions: string[]
  guards: { digest: string; name: string; line: number }[]
}

function ownerOf(node: ts.Node): string | undefined {
  if (ts.isClassLike(node)) return node.name?.text
  if (
    ts.isObjectLiteralExpression(node) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
  )
    return node.parent.name.text
  return undefined
}

function scopeName(node: ts.FunctionLikeDeclaration): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
    if (node.name !== undefined) return node.name.text
  }
  const declaration = ts.isMethodDeclaration(node) ? node : node.parent
  if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name))
    return declaration.name.text
  if (
    ts.isMethodDeclaration(declaration) ||
    ts.isPropertyAssignment(declaration) ||
    ts.isPropertyDeclaration(declaration)
  ) {
    const owner = ownerOf(declaration.parent)
    if (owner !== undefined && ts.isIdentifier(declaration.name))
      return owner + '.' + declaration.name.text
  }
  return undefined
}

function uniqueBodies(file: ts.SourceFile): Map<string, ts.ConciseBody | undefined> {
  const bodies = new Map<string, ts.ConciseBody | undefined>()
  function visit(node: ts.Node): void {
    if (ts.isFunctionLike(node) && 'body' in node && node.body !== undefined) {
      const name = scopeName(node)
      if (name !== undefined) bodies.set(name, bodies.has(name) ? undefined : node.body)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return bodies
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    expression = expression.expression
  }
  return expression
}

function reference(expression: ts.Expression): string | undefined {
  const node = unwrap(expression)
  if (ts.isIdentifier(node)) return node.text
  if (node.kind === ts.SyntaxKind.ThisKeyword) return 'this'
  if (!ts.isPropertyAccessExpression(node)) return undefined
  const base = reference(node.expression)
  return base === undefined ? undefined : base + '.' + node.name.text
}

function guardDigest(condition: ts.Expression): string {
  const tokens: string[] = []
  function visit(node: ts.Node): void {
    if (ts.isToken(node)) tokens.push(node.getText())
    else node.getChildren().forEach(visit)
  }
  visit(condition)
  return createHash('sha256').update(JSON.stringify(tokens)).digest('hex')
}

function rejects(statement: ts.Statement): boolean {
  const last = ts.isBlock(statement) ? statement.statements.at(-1) : statement
  if (last === undefined) return false
  if (ts.isThrowStatement(last)) return true
  if (!ts.isReturnStatement(last) || last.expression === undefined) return false
  const result = unwrap(last.expression)
  if (result.kind === ts.SyntaxKind.FalseKeyword) return true
  if (ts.isObjectLiteralExpression(result)) {
    return result.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        ts.isIdentifier(property.name) &&
        property.name.text === 'ok' &&
        property.initializer.kind === ts.SyntaxKind.FalseKeyword,
    )
  }
  if (!ts.isCallExpression(result)) return false
  const callee = reference(result.expression)
  return callee === 'Promise.reject' || callee === 'reject' || callee === 'fail'
}

function lineOf(node: ts.Node): number {
  return node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
}

function rejectionList(value: ts.Expression) {
  return ts.isIdentifier(value) &&
    /^(errors|violations|failures|reasons|mismatches|missing)$/.test(value.text)
    ? value.text
    : undefined
}

function verdictList(body: ts.ConciseBody): string | undefined {
  if (!ts.isBlock(body)) return undefined
  const end = body.statements.at(-1)
  if (!end || !ts.isReturnStatement(end) || !end.expression) return undefined
  const value = unwrap(end.expression)
  if (ts.isIdentifier(value)) return rejectionList(value)
  if (
    !ts.isBinaryExpression(value) ||
    value.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken
  )
    return undefined
  if (!ts.isNumericLiteral(value.right) || value.right.text !== '0') return undefined
  const length = unwrap(value.left)
  if (!ts.isPropertyAccessExpression(length) || length.name.text !== 'length') return undefined
  return rejectionList(length.expression)
}

function collectsVerdict(node: ts.IfStatement, list: string | undefined): boolean {
  if (list === undefined) return false
  const branch = node.thenStatement
  const statement = ts.isBlock(branch) ? branch.statements.at(-1) : branch
  if (!statement || !ts.isExpressionStatement(statement)) return false
  const call = unwrap(statement.expression)
  return (
    ts.isCallExpression(call) &&
    call.arguments.length > 0 &&
    reference(call.expression) === list + '.push'
  )
}

function inspect(
  name: string,
  body: ts.ConciseBody,
  result: FileSignals,
  actions: Set<string>,
): void {
  const list = verdictList(body)
  const machines = new Map<string, Set<string>>()
  function branch(selector: ts.Expression, label: ts.Expression, at: ts.Node): void {
    const target = reference(selector)
    const value = unwrap(label)
    if (target === undefined || !ts.isStringLiteralLike(value) || value.text.length === 0) return
    if (/(^|\.)(?:state|status|phase)$/.test(target)) {
      const values = machines.get(target) ?? new Set<string>()
      values.add(value.text)
      machines.set(target, values)
    } else if (/(^|\.)(?:command|endpoint|action)$/.test(target)) {
      actions.add(value.text)
    } else if (/(^|\.)(?:error|err|e|ex|exception|cause)\.code$/i.test(target)) {
      result.errors.push({ concern: 'code:' + value.text, name, line: lineOf(at) })
    }
  }

  function condition(input: ts.Expression): void {
    const node = unwrap(input)
    if (!ts.isBinaryExpression(node)) return
    const operator = node.operatorToken.kind
    if (
      operator === ts.SyntaxKind.AmpersandAmpersandToken ||
      operator === ts.SyntaxKind.BarBarToken
    ) {
      condition(node.left)
      condition(node.right)
    } else if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      branch(node.left, node.right, node)
      branch(node.right, node.left, node)
    } else if (operator === ts.SyntaxKind.InstanceOfKeyword) {
      const concern = reference(node.right)
      if (concern !== undefined && /(^|\.)[^.]+Error$/.test(concern)) {
        result.errors.push({ concern, name, line: lineOf(node) })
      }
    }
  }

  function visit(node: ts.Node): void {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return
    if (ts.isIfStatement(node)) {
      condition(node.expression)
      if (rejects(node.thenStatement) || collectsVerdict(node, list))
        result.guards.push({ digest: guardDigest(node.expression), name, line: lineOf(node) })
    } else if (ts.isConditionalExpression(node)) {
      condition(node.condition)
    } else if (ts.isSwitchStatement(node)) {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) branch(node.expression, clause.expression, clause)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(body)
  for (const [target, labels] of machines) {
    result.machines.push({ name: name + ':' + target, branches: labels.size })
  }
}

export function riskSignals(path: string, source: string): FileSignals {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const result: FileSignals = { path, errors: [], machines: [], actions: [], guards: [] }
  const actions = new Set<string>()
  for (const [name, body] of uniqueBodies(file)) {
    if (body !== undefined) inspect(name, body, result, actions)
  }
  result.actions = Array.from(actions).sort()
  return result
}
