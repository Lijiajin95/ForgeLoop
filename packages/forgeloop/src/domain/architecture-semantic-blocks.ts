import { capturedValues } from './pattern-values.js'

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  return Object.fromEntries(Object.entries(value))
}

export type SymbolReference = { readonly path: string; readonly symbol: string }

export type SemanticRef =
  | { readonly kind: 'requirement'; readonly id: string }
  | { readonly kind: 'capability'; readonly id: string }
  | { readonly kind: 'rule'; readonly id: string }
  | { readonly kind: 'component'; readonly id: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'symbol'; readonly path: string; readonly symbol: string }

export type SemanticMappingBlock =
  | { readonly kind: 'capability'; readonly id: string; readonly goal?: string | null }
  | {
      readonly kind: 'rule'
      readonly id: string
      readonly capability?: string | null
      readonly files?: readonly string[]
      readonly symbols?: readonly SymbolReference[]
      readonly components?: readonly string[]
    }
  | {
      readonly kind: 'component'
      readonly id: string
      readonly files: readonly string[]
      readonly capabilities?: readonly string[]
      readonly rules?: readonly string[]
    }
  | { readonly kind: 'mapping'; readonly from: SemanticRef; readonly to: SemanticRef }

export type ParsedSemanticBlocks = {
  readonly blocks: readonly SemanticMappingBlock[]
  readonly errors: readonly string[]
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  return text === '' ? null : text
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const values: unknown[] = value
  const items: string[] = []
  for (const item of values) {
    const text = nonEmptyString(item)
    if (text === null) return null
    items.push(text)
  }
  return items
}

function optionalStringArray(value: unknown): string[] | null {
  if (value === undefined || value === null) return []
  return stringArray(value)
}

function optionalSymbolArray(value: unknown): SymbolReference[] | null {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return null
  const values: unknown[] = value
  const items: SymbolReference[] = []
  for (const item of values) {
    const record = asRecord(item)
    if (record === undefined) return null
    const path = nonEmptyString(record['path'])
    const symbol = nonEmptyString(record['symbol'])
    if (path === null || symbol === null) return null
    items.push({ path, symbol })
  }
  return items
}

function semanticRefOf(raw: unknown): SemanticRef | null {
  const record = asRecord(raw)
  if (record === undefined) return null
  const kind = record['kind']
  if (kind === 'requirement' || kind === 'capability' || kind === 'rule' || kind === 'component') {
    const id = nonEmptyString(record['id'])
    return id === null ? null : { kind, id }
  }
  if (kind === 'file') {
    const path = nonEmptyString(record['path'])
    return path === null ? null : { kind: 'file', path }
  }
  if (kind === 'symbol') {
    const path = nonEmptyString(record['path'])
    const symbol = nonEmptyString(record['symbol'])
    return path === null || symbol === null ? null : { kind: 'symbol', path, symbol }
  }
  return null
}

function capabilityBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const id = nonEmptyString(record['id'])
  return id === null ? null : { kind: 'capability', id, goal: nonEmptyString(record['goal']) }
}

function ruleBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const id = nonEmptyString(record['id'])
  const files = optionalStringArray(record['files'])
  const symbols = optionalSymbolArray(record['symbols'])
  const components = optionalStringArray(record['components'])
  if (id === null || files === null || symbols === null || components === null) return null
  return {
    kind: 'rule',
    id,
    capability: nonEmptyString(record['capability']),
    files,
    symbols,
    components,
  }
}

function componentBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const id = nonEmptyString(record['id'])
  const files = stringArray(record['files'])
  const capabilities = optionalStringArray(record['capabilities'])
  const rules = optionalStringArray(record['rules'])
  if (id === null || files === null || capabilities === null || rules === null) return null
  return { kind: 'component', id, files, capabilities, rules }
}

function mappingBlockOf(record: Record<string, unknown>): SemanticMappingBlock | null {
  const from = semanticRefOf(record['from'])
  const to = semanticRefOf(record['to'])
  return from === null || to === null ? null : { kind: 'mapping', from, to }
}

function blockOf(raw: unknown): SemanticMappingBlock | null {
  const record = asRecord(raw)
  if (record === undefined) return null
  const kind = record['kind']
  if (kind === 'capability') return capabilityBlockOf(record)
  if (kind === 'rule') return ruleBlockOf(record)
  if (kind === 'component') return componentBlockOf(record)
  if (kind === 'mapping') return mappingBlockOf(record)
  return null
}

/** Parse fenced `forgeloop-semantic-mapping` blocks from a library entry body. */
export function parseSemanticMappingBlocks(body: string): ParsedSemanticBlocks {
  const blocks: SemanticMappingBlock[] = []
  const errors: string[] = []
  const pattern = /^```forgeloop-semantic-mapping[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm
  let index = 0
  for (const raw of capturedValues(body, pattern)) {
    index += 1
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      errors.push(`block ${index}: invalid JSON`)
      continue
    }
    const values: unknown[] = Array.isArray(parsed) ? parsed : [parsed]
    for (const value of values) {
      const block = blockOf(value)
      if (block === null) errors.push(`block ${index}: invalid semantic mapping block`)
      else blocks.push(block)
    }
  }
  return { blocks, errors }
}
