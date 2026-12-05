import { h } from './runtime'

type Node = React.ReactNode

type BlockHandler = (lines: readonly string[], index: number, nodes: Node[]) => number

function lineAt(lines: readonly string[], index: number): string {
  return lines.slice(index, index + 1).join('')
}

/** 把 Markdown 文本渲染成节点树；只做只读展示所需的子集，不做任意 HTML 注入。 */
export function renderMarkdown(text: string): Node[] {
  const lines = text.split(/\r?\n/)
  const nodes: Node[] = []
  let index = 0
  while (index < lines.length) {
    const line = lineAt(lines, index)
    if (line.trim() === '') {
      index += 1
      continue
    }
    index += renderBlock(lines, index, nodes)
  }
  return nodes
}

function renderBlock(lines: readonly string[], index: number, nodes: Node[]): number {
  const handlers: readonly BlockHandler[] = [
    renderFence,
    renderHeading,
    renderTable,
    renderBulletList,
    renderOrderedList,
  ]
  for (const handler of handlers) {
    const consumed = handler(lines, index, nodes)
    if (consumed > 0) return consumed
  }
  return renderParagraph(lines, index, nodes)
}

function renderFence(lines: readonly string[], index: number, nodes: Node[]): number {
  if (!lineAt(lines, index).startsWith('```')) return 0
  const body: string[] = []
  let cursor = index + 1
  while (cursor < lines.length && !lineAt(lines, cursor).startsWith('```')) {
    body.push(lineAt(lines, cursor))
    cursor += 1
  }
  nodes.push(h('pre', { className: 'flb-md-code' }, body.join('\n')))
  return cursor - index + 1
}

function renderHeading(lines: readonly string[], index: number, nodes: Node[]): number {
  const line = lineAt(lines, index)
  const heading = /^(#{1,6})\s+(.*)$/.exec(line)
  if (!heading) return 0
  const level = line.search(/\s/)
  const text = line.replace(/^#{1,6}\s+/, '')
  nodes.push(h(`h${Math.min(level + 1, 6)}`, { className: 'flb-md-heading' }, inline(text)))
  return 1
}

function renderTable(lines: readonly string[], index: number, nodes: Node[]): number {
  if (!isTableHead(lines, index)) return 0
  return consumeTable(lines, index, nodes)
}

function renderBulletList(lines: readonly string[], index: number, nodes: Node[]): number {
  return renderList(lines, index, nodes, { marker: /^[-*+]\s+/, tag: 'ul' })
}

function renderOrderedList(lines: readonly string[], index: number, nodes: Node[]): number {
  return renderList(lines, index, nodes, { marker: /^\d+\.\s+/, tag: 'ol' })
}

function renderList(
  lines: readonly string[],
  index: number,
  nodes: Node[],
  options: { readonly marker: RegExp; readonly tag: 'ul' | 'ol' },
): number {
  const { marker, tag } = options
  if (!marker.test(lineAt(lines, index))) return 0
  const items: Node[] = []
  let cursor = index
  while (cursor < lines.length) {
    const line = lineAt(lines, cursor)
    if (!marker.test(line)) break
    items.push(h('li', {}, inline(line.replace(marker, ''))))
    cursor += 1
  }
  nodes.push(h(tag, { className: 'flb-md-list' }, ...items))
  return cursor - index
}

function renderParagraph(lines: readonly string[], index: number, nodes: Node[]): number {
  const paragraph: string[] = []
  let cursor = index
  while (cursor < lines.length) {
    const current = lineAt(lines, cursor)
    if (startsBlock(lines, cursor, current)) break
    paragraph.push(current)
    cursor += 1
  }
  nodes.push(h('p', { className: 'flb-md-text' }, inline(paragraph.join('\n'))))
  return cursor - index
}

function startsBlock(lines: readonly string[], index: number, line: string): boolean {
  return (
    line.trim() === '' ||
    line.startsWith('```') ||
    /^(#{1,6})\s+/.test(line) ||
    /^[-*+]\s+/.test(line) ||
    /^\d+\.\s+/.test(line) ||
    isTableHead(lines, index)
  )
}

function isTableHead(lines: readonly string[], index: number): boolean {
  const head = lineAt(lines, index)
  const next = lineAt(lines, index + 1)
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
  rows.push(cells(lineAt(lines, index)))
  index += 2
  while (index < lines.length && lineAt(lines, index).includes('|')) {
    rows.push(cells(lineAt(lines, index)))
    index += 1
  }
  const head = rows.slice(0, 1).flat()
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
  let match = pattern.exec(text)
  while (match !== null) {
    if (match.index > last) out.push(text.slice(last, match.index))
    const code = match.slice(1, 2).join('')
    const bold = match.slice(2, 3).join('')
    const link = match.slice(3, 4).join('')
    if (code !== '') out.push(h('code', { className: 'flb-md-inline-code' }, code))
    else if (bold !== '') out.push(h('strong', {}, bold))
    else out.push(link)
    last = pattern.lastIndex
    match = pattern.exec(text)
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}
