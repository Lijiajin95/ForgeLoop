import { h } from './runtime'

type Node = React.ReactNode

/** 把 Markdown 文本渲染成节点树；只做只读展示所需的子集，不做任意 HTML 注入。 */
export function renderMarkdown(text: string): Node[] {
  const lines = text.split(/\r?\n/)
  const nodes: Node[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      index += 1
      continue
    }
    if (line.startsWith('```')) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      index += 1
      nodes.push(h('pre', { className: 'flb-md-code' }, body.join('\n')))
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = (heading[1] ?? '#').length
      nodes.push(
        h(`h${Math.min(level + 1, 6)}`, { className: 'flb-md-heading' }, inline(heading[2] ?? '')),
      )
      index += 1
      continue
    }
    if (isTableHead(lines, index)) {
      const consumed = consumeTable(lines, index, nodes)
      index += consumed
      continue
    }
    if (/^[-*+]\s+/.test(line)) {
      const items: Node[] = []
      while (index < lines.length && /^[-*+]\s+/.test(lines[index] ?? '')) {
        items.push(h('li', {}, inline((lines[index] ?? '').replace(/^[-*+]\s+/, ''))))
        index += 1
      }
      nodes.push(h('ul', { className: 'flb-md-list' }, ...items))
      continue
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: Node[] = []
      while (index < lines.length && /^\d+\.\s+/.test(lines[index] ?? '')) {
        items.push(h('li', {}, inline((lines[index] ?? '').replace(/^\d+\.\s+/, ''))))
        index += 1
      }
      nodes.push(h('ol', { className: 'flb-md-list' }, ...items))
      continue
    }
    const paragraph: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ''
      if (
        current.trim() === '' ||
        current.startsWith('```') ||
        /^(#{1,6})\s+/.test(current) ||
        /^[-*+]\s+/.test(current) ||
        /^\d+\.\s+/.test(current) ||
        isTableHead(lines, index)
      ) {
        break
      }
      paragraph.push(current)
      index += 1
    }
    nodes.push(h('p', { className: 'flb-md-text' }, inline(paragraph.join('\n'))))
  }
  return nodes
}

function isTableHead(lines: readonly string[], index: number): boolean {
  const head = lines[index] ?? ''
  const next = lines[index + 1] ?? ''
  return head.includes('|') && /^\s*\|?\s*[-:]+\s*(\|\s*[-:]+\s*)*\|?\s*$/.test(next)
}

function consumeTable(lines: readonly string[], start: number, nodes: Node[]): number {
  const rows: string[][] = []
  let index = start
  const cells = (line: string): string[] =>
    line
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((cell) => cell.trim())
  rows.push(cells(lines[index] ?? ''))
  index += 2
  while (index < lines.length && (lines[index] ?? '').includes('|')) {
    rows.push(cells(lines[index] ?? ''))
    index += 1
  }
  const head = rows[0] ?? []
  const body = rows.slice(1)
  nodes.push(
    h(
      'table',
      { className: 'flb-md-table' },
      h('thead', {}, h('tr', {}, ...head.map((cell) => h('th', {}, inline(cell))))),
      h(
        'tbody',
        {},
        ...body.map((row) => h('tr', {}, ...row.map((cell) => h('td', {}, inline(cell))))),
      ),
    ),
  )
  return index - start
}

function inline(text: string): Node[] {
  const out: Node[] = []
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  let match: RegExpExecArray | null = null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index))
    if (match[1] !== undefined) out.push(h('code', { className: 'flb-md-inline-code' }, match[1]))
    else if (match[2] !== undefined) out.push(h('strong', {}, match[2]))
    else out.push(match[3] ?? '')
    last = pattern.lastIndex
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
