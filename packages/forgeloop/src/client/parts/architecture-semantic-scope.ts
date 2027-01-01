import { h } from './runtime'

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object') return {}
  return Object.fromEntries(Object.entries(value))
}

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function names(value: unknown) {
  return items(value).filter((v): v is string => typeof v === 'string')
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : '—'
}

function subject(value: unknown, zh: boolean, rule: boolean) {
  const row = record(value)
  const title = typeof row['id'] === 'string' ? row['id'] : '—'
  const files = names(row['files'])
  const components = names(row['components'])
  const measurement = rule
    ? (zh ? '核对条件 ' : 'Conditions checked ') + count(row['conditions'])
    : (zh ? '涉及组件 ' : 'Components ') + components.length
  return h(
    'details',
    { key: title, className: 'flb-arch-guide' },
    h(
      'summary',
      null,
      title,
      ' · ',
      measurement,
      ' · ',
      zh ? '文件 ' : 'Files ',
      String(files.length),
    ),
    rule ? null : h('p', null, components.join(' · ')),
    h(
      'ul',
      null,
      files.map((file) => h('li', { key: file }, h('code', null, file))),
    ),
  )
}

function ruleSummary(zh: boolean, scope: Record<string, unknown>, size: number) {
  return size === 0
    ? h(
        'p',
        null,
        zh
          ? '缺少可比较的规则实现。请核实至少两个不同文件中的规则判断。'
          : 'No comparable rule implementations. Verify conditions in at least two separate files.',
      )
    : h(
        'p',
        null,
        zh ? '可比规则 ' : 'Comparable rules ',
        String(size),
        ' · ',
        zh ? '重复条件组 ' : 'Duplicate condition groups ',
        count(scope['duplicateMatches']),
      )
}

function spreadSummary(zh: boolean, scope: Record<string, unknown>, size: number) {
  return size === 0
    ? h(
        'p',
        null,
        zh
          ? '缺少完整的能力与组件映射。请核实组件及其生产文件。'
          : 'No complete capability mappings. Verify components and their production files.',
      )
    : h(
        'p',
        null,
        zh ? '已测能力 ' : 'Measured capabilities ',
        String(size),
        ' · ',
        zh ? '组件阈值 ' : 'Component threshold ',
        count(scope['componentThreshold']),
        ' · ',
        zh ? '职责扩散候选 ' : 'Spread candidates ',
        count(scope['spreadMatches']),
      )
}

export function semanticScopePanel(zh: boolean, value: unknown) {
  if (value === null || value === undefined) return null
  const scope = record(value)
  const rules = items(scope['rules'])
  const capabilities = items(scope['capabilities'])
  return h(
    'section',
    { 'data-semantic-scope': true },
    h('h6', null, zh ? '业务语义覆盖' : 'Business semantic coverage'),
    h(
      'p',
      { className: 'flb-rel-note' },
      zh
        ? '范围限于提交时有效的映射。只比较同一规则在不同文件中的相同校验条件。职责跨组件可能是合理分工，命中后请复核。'
        : 'Only mappings effective at this commit count. Checks compare identical conditions across files for the same rule. Responsibilities can legitimately span components. Review the findings.',
    ),
    h('strong', null, zh ? '业务规则重复' : 'Duplicated business rules'),
    ruleSummary(zh, scope, rules.length),
    rules.map((item) => subject(item, zh, true)),
    h('strong', null, zh ? '跨组件职责扩散' : 'Cross-component responsibility spread'),
    spreadSummary(zh, scope, capabilities.length),
    capabilities.map((item) => subject(item, zh, false)),
  )
}

export function cohesionPanel(zh: boolean, raw: unknown) {
  const rows = items(raw)
    .map(record)
    .filter((row) => Array.isArray(row['ruleIds']))
  if (!rows.length) return null
  return h(
    'section',
    { 'data-capability-cohesion': true },
    h('h6', null, zh ? '能力与规则直接归属' : 'Direct rule attribution'),
    h(
      'p',
      { className: 'flb-rel-note' },
      zh
        ? '按文件计算归属本能力的规则占比，再取平均。无规则证据的文件（如仅负责存储的文件）不计入均值。缺少归属的能力单独列示。'
        : 'Average the share of rules belonging to this capability across files with rule evidence. Storage-only files without rules are excluded. Missing attribution is listed separately.',
    ),

    h(
      'div',
      { className: 'flb-rel-table-wrap' },
      h(
        'table',
        { className: 'flb-rel-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            ...(zh
              ? ['业务能力', '直接归属规则', '可比较文件 / 生产文件', '语义内聚度']
              : [
                  'Capability',
                  'Attributed rules',
                  'Comparable / production files',
                  'Semantic cohesion',
                ]
            ).map((label) => h('th', { key: label, scope: 'col' }, label)),
          ),
        ),
        h(
          'tbody',
          null,
          rows.map((row) => cohesionRow(zh, row)),
        ),
      ),
    ),
  )
}

function cohesionRow(zh: boolean, row: Record<string, unknown>) {
  const rules = names(row['ruleIds'])
  const id = String(row['capabilityId'])
  const value = row['cohesion']
  const reading =
    rules.length === 0
      ? zh
        ? '缺少直接归属'
        : 'No direct rule attribution'
      : typeof value !== 'number'
        ? zh
          ? '缺少可比较文件'
          : 'No comparable files'
        : (value * 100).toFixed(2) + '%'
  return h(
    'tr',
    { key: id },
    h('th', { scope: 'row' }, id),
    h('td', null, rules.join(' · ') || '—'),
    h('td', null, count(row['comparableFileCount']) + ' / ' + count(row['productionFileCount'])),
    h('td', null, reading),
  )
}

function testOutcome(value: unknown, zh: boolean) {
  if (value === 'passed') return zh ? '通过' : 'Passed'
  if (value === 'failed') return zh ? '失败' : 'Failed'
  if (value === 'skipped') return zh ? '跳过' : 'Skipped'
  return zh ? '未执行' : 'Not run'
}

export function ruleTestPanel(zh: boolean, raw: unknown) {
  const rows = items(raw).map(record)
  if (rows.length === 0)
    return h(
      'p',
      { className: 'flb-rel-note' },
      zh ? '当前提交尚无规则用例执行证据。' : 'No rule test evidence for this commit.',
    )
  return h(
    'details',
    { className: 'flb-arch-guide', 'data-rule-tests': true },
    h('summary', null, zh ? '规则与测试证据' : 'Rule test evidence', ' · ', String(rows.length)),
    h(
      'p',
      { className: 'flb-rel-note' },
      zh
        ? '只统计本提交有通过用例的规则，每条规则计一次。单个用例通过只代表该场景。'
        : 'Only rules with a passing case on this commit count, once per rule. A pass covers that scenario only.',
    ),
    h(
      'div',
      { className: 'flb-rel-table-wrap' },
      h(
        'table',
        { className: 'flb-rel-table' },
        h(
          'thead',
          null,
          h(
            'tr',
            null,
            ...(zh
              ? ['规则', '用例与文件', '结果', '执行时间（UTC）']
              : ['Rule', 'Case and file', 'Outcome', 'Run time (UTC)']
            ).map((label) => h('th', { key: label, scope: 'col' }, label)),
          ),
        ),
        h(
          'tbody',
          null,
          rows.map((row, index) =>
            h(
              'tr',
              { key: index },
              h('th', { scope: 'row' }, String(row['ruleId'])),
              h(
                'td',
                null,
                h('div', null, String(row['caseName'] ?? '—')),
                h('code', null, String(row['testPath'])),
              ),
              h('td', null, testOutcome(row['status'], zh)),
              h('td', null, String(row['observedAt'] ?? '—')),
            ),
          ),
        ),
      ),
    ),
  )
}
