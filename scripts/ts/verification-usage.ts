import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseJsonRecord, recordOf } from './support/runtime.ts'

type Phase = 'analysis' | 'development' | 'plan' | 'preparation' | 'execution' | 'review' | 'other'
type Tokens = { totalTokens: number; outputTokens: number | null; cacheReadTokens: number | null }
type Reply = Tokens & { id: string; phase: Phase; end: number }

function phaseOf(name: string): Phase {
  if (name.startsWith('verify-plan')) return 'plan'
  if (name.startsWith('verification-prep')) return 'preparation'
  if (name.startsWith('verification-execution')) return 'execution'
  if (name.startsWith('business-review')) return 'review'
  if (/^dev[.-]|-plan-/.test(name)) return 'development'
  if (/-analyze-|-review-auto-/.test(name)) return 'analysis'
  return 'other'
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw Error('用量无效')
  return value
}

function optional(value: unknown): number | null {
  return value === undefined ? null : count(value)
}

function replyOf(event: Record<string, unknown>, phase: Phase): Reply {
  const data = recordOf(event['data'])
  const id = recordOf(data['message'])['id']
  if (typeof id !== 'string' || !id.trim()) throw Error('缺少消息身份')
  const usage = recordOf(data['usage'])
  const totalTokens = count(usage['totalTokens'])
  const outputTokens = optional(usage['outputTokens'])
  const cacheReadTokens = optional(usage['cacheReadTokens'])
  if ((outputTokens ?? 0) + (cacheReadTokens ?? 0) > totalTokens) throw Error('用量不一致')
  const cache =
    cacheReadTokens ??
    (outputTokens !== null && usage['inputTokens'] === totalTokens - outputTokens ? 0 : null)
  return { id, phase, end: 0, totalTokens, outputTokens, cacheReadTokens: cache }
}

function sum(replies: Reply[]) {
  if (!replies.length) return null
  let totalTokens = 0
  let outputTokens: number | null = 0
  let cacheReadTokens: number | null = 0
  for (const reply of replies) {
    totalTokens = count(totalTokens + reply.totalTokens)
    outputTokens =
      outputTokens === null || reply.outputTokens === null
        ? null
        : outputTokens + reply.outputTokens
    cacheReadTokens =
      cacheReadTokens === null || reply.cacheReadTokens === null
        ? null
        : cacheReadTokens + reply.cacheReadTokens
  }
  return { messages: replies.length, totalTokens, outputTokens, cacheReadTokens }
}

class Observations {
  readonly replies = new Map<string, Reply>()
  readonly conflicts = new Set<string>()
  invalid = 0
  duplicates = 0
  files = 0

  add(text: string, phase: Phase): void {
    const snapshot: Reply[] = []
    let end = 0
    for (const line of text.split(/\r?\n/u)) {
      if (!line.trim()) continue
      try {
        const event = parseJsonRecord(line)
        if (typeof event['time'] === 'number') end = Math.max(end, count(event['time']))
        if (event['type'] === 'assistant/message') snapshot.push(replyOf(event, phase))
      } catch {
        this.invalid++
      }
    }
    for (const reply of snapshot) this.observe({ ...reply, end })
  }

  private observe(reply: Reply) {
    const { id } = reply
    if (this.conflicts.has(id)) return
    const seen = this.replies.get(id)
    if (seen) {
      if (
        seen.totalTokens !== reply.totalTokens ||
        seen.outputTokens !== reply.outputTokens ||
        seen.cacheReadTokens !== reply.cacheReadTokens
      ) {
        this.invalid++
        this.replies.delete(id)
        this.conflicts.add(id)
        return
      }
      this.duplicates++
      if (seen.end <= reply.end) return
    }
    this.replies.set(id, reply)
  }

  scan(root: string) {
    const projects = join(root, 'projects')
    if (
      lstatSync(root, { throwIfNoEntry: false })?.isDirectory() !== true ||
      lstatSync(projects, { throwIfNoEntry: false })?.isDirectory() !== true
    )
      return
    for (const project of readdirSync(projects, { withFileTypes: true })) {
      if (!project.isDirectory()) continue
      for (const group of ['sessions', 'evidence', 'verifications', 'ops']) {
        const dir = join(projects, project.name, group)
        if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true) this.folder(dir)
      }
    }
  }

  private folder(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = entry.name
      const file = join(dir, name)
      if (
        entry.isDirectory() &&
        !['workspace', 'node_modules', '.git', 'controls'].includes(name)
      ) {
        this.folder(file)
      } else if (entry.isFile() && name.endsWith('.jsonl')) {
        this.files++
        try {
          if (lstatSync(file).size > 32 * 1024 * 1024) throw Error('轨迹过大')
          this.add(readFileSync(file, 'utf8'), phaseOf(name))
        } catch {
          this.invalid++
        }
      }
    }
  }
}

export function summarizeUsage(roots: readonly string[], direct?: string) {
  const observed = new Observations()
  for (const root of roots) {
    try {
      observed.scan(root)
    } catch {
      observed.invalid++
    }
  }
  if (direct !== undefined && direct !== '') observed.add(direct, 'other')
  const replies = [...observed.replies.values()]
  const stage = (phase: Phase) => sum(replies.filter((reply) => reply.phase === phase))
  return {
    status: !replies.length ? 'unknown' : observed.invalid ? 'partial' : 'observed',
    transcriptFiles: observed.files,
    invalid: observed.invalid,
    duplicates: observed.duplicates,
    total: sum(replies),
    verification: sum(
      replies.filter((r) => ['plan', 'preparation', 'execution', 'review'].includes(r.phase)),
    ),
    byStage: {
      analysis: stage('analysis'),
      development: stage('development'),
      plan: stage('plan'),
      preparation: stage('preparation'),
      execution: stage('execution'),
      review: stage('review'),
      other: stage('other'),
    },
  }
}

export function writeUsage(reports: string, roots: readonly string[], direct?: string): void {
  const usage = summarizeUsage(roots, direct)
  mkdirSync(reports, { recursive: true })
  writeFileSync(join(reports, 'verification-usage.json'), JSON.stringify(usage, null, 2) + '\n')
}
