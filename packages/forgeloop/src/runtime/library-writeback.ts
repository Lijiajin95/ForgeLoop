import { relative } from 'node:path'
import { sha256OfText } from '../domain/delivery.js'
import { errorMessage } from '../domain/errors.js'
import {
  LIBRARY_DOC_DIR,
  LIBRARY_MAX_BODY_BYTES,
  LibraryError,
  parseLibraryEntry,
  parseLibraryReview,
  type LibraryGap,
} from '../domain/library.js'
import type { LibraryStore, LibrarySyncEntry } from '../records/library-store.js'
import {
  publishLibraryDocuments,
  type LibraryDocumentChange,
  type LoadedLibrary,
} from './library-docs.js'
import { libraryEntryPath, publishLibraryEntry } from './library-storage.js'
import { resolveProjectDoc } from './project-docs.js'

interface DecisionTarget {
  readonly recordsRoot: string
  readonly repo: { readonly libraryStore: LibraryStore }
  readonly reqId: string
  readonly now: string
}

interface ProjectDecisionTarget {
  readonly projectPath: string
  readonly reqId: string
  readonly now: string
}

interface AnswerDecisionFields {
  readonly questionId: string
  readonly question: string
  readonly answer: string
  readonly topic: string
}

type AnswerDecisionOneInput =
  (DecisionTarget & AnswerDecisionFields) | (ProjectDecisionTarget & AnswerDecisionFields)

interface AnswerDecisionListFields {
  readonly answers: ReadonlyArray<{
    readonly questionId: string
    readonly question: string
    readonly answer: string
  }>
  readonly gaps: readonly LibraryGap[]
  readonly existing: ReadonlyArray<{
    readonly id: string
    readonly status: string
    readonly topics: readonly string[]
  }>
}

export type AnswerDecisionInput =
  (DecisionTarget & AnswerDecisionListFields) | (ProjectDecisionTarget & AnswerDecisionListFields)

export interface AnswerDecisionResult {
  readonly written: readonly string[]
  readonly skipped: readonly string[]
}

export function gapsFromReviewText(text: string): readonly LibraryGap[] {
  if (!text.trim()) return []
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return []
  }
  try {
    return parseLibraryReview(raw)?.gaps ?? []
  } catch {
    return []
  }
}

function normalizeTopic(value: string): string {
  return value.trim().toLowerCase()
}

function decisionId(reqId: string, questionId: string): string {
  return `decision.${reqId}.${questionId}`.toLowerCase().replace(/[^a-z0-9._-]/g, '-')
}

function oneLine(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
}

function headerOf(input: {
  id: string
  question: string
  topic: string
  answer: string
  reqId: string
  questionId: string
  updatedAt: string
}): string {
  return JSON.stringify(
    {
      id: input.id,
      title: `决策：${oneLine(input.question, 80)}`,
      status: 'confirmed',
      domain: 'decision',
      topics: [input.topic],
      summary: oneLine(input.answer, 200),
      source: `owner-answer:${input.reqId}#${input.questionId}`,
      updatedAt: input.updatedAt,
    },
    null,
    2,
  )
}

function decisionContent(input: {
  readonly reqId: string
  readonly now: string
  readonly questionId: string
  readonly question: string
  readonly answer: string
  readonly topic: string
}): { readonly id: string; readonly content: string; readonly changedBy: string } {
  const id = decisionId(input.reqId, input.questionId)
  const changedBy = `owner-answer:${input.reqId}#${input.questionId}`
  const body = [
    `# 决策：${oneLine(input.question, 80)}`,
    '',
    `- 问题：${input.question}`,
    `- 来源：${changedBy}`,
    '',
    '所有者回答（原文）：',
    '',
    ...input.answer.split(/\r?\n/).map((line) => `> ${line}`),
    '',
  ].join('\n')
  const content = `<!-- library\n${headerOf({
    id,
    question: input.question,
    topic: input.topic,
    answer: input.answer,
    reqId: input.reqId,
    questionId: input.questionId,
    updatedAt: input.now.slice(0, 10),
  })}\n-->\n\n${body}\n`
  if (Buffer.byteLength(content, 'utf8') > LIBRARY_MAX_BODY_BYTES)
    throw new LibraryError('需求库条目超过读取上限')
  return { id, content, changedBy }
}

interface PreparedRecordsDecision {
  readonly id: string
  readonly body: string
  readonly changedBy: string
}

function prepareRecordsDecision(
  input: DecisionTarget & AnswerDecisionFields,
): PreparedRecordsDecision {
  const built = decisionContent(input)
  const entry = parseLibraryEntry(built.content, '')
  if (input.repo.libraryStore.byId(built.id))
    throw new LibraryError('需求库条目 id 重复：' + built.id)
  const full = libraryEntryPath(input.recordsRoot, built.id, 1, sha256OfText(built.content))
  const path = relative(input.recordsRoot, full).replaceAll('\\', '/')
  const target = resolveProjectDoc(input.recordsRoot, path)
  if (!target.ok || target.relative !== path) throw new LibraryError('决策正文路径无效')
  return { id: built.id, body: built.content, changedBy: entry.source }
}

function buildProjectDecision(
  input: ProjectDecisionTarget & AnswerDecisionFields,
): LibraryDocumentChange {
  const built = decisionContent(input)
  return {
    path: `${LIBRARY_DOC_DIR}/decisions/${built.id}.md`,
    content: built.content,
  }
}

function publishDecision(target: DecisionTarget, decision: PreparedRecordsDecision): string {
  const result = publishLibraryEntry({
    recordsRoot: target.recordsRoot,
    repo: target.repo,
    body: decision.body,
    changedBy: decision.changedBy,
    now: target.now,
    triggerReq: target.reqId,
    changeReason: '记录澄清问题的回答',
    expected: null,
  })
  if (!result.ok) throw new LibraryError(result.reason)
  return result.path
}

export function writeAnswerDecision(input: AnswerDecisionOneInput): string {
  if ('recordsRoot' in input) {
    return publishDecision(input, prepareRecordsDecision(input))
  }
  const change = buildProjectDecision(input)
  publishLibraryDocuments(input.projectPath, [change])
  return change.path
}

interface PendingDecision {
  readonly questionId: string
  readonly question: string
  readonly answer: string
  readonly topic: string
}

export function writeAnswerDecisions(
  input: AnswerDecisionInput,
  sync?: (library: LoadedLibrary) => void,
): AnswerDecisionResult {
  const confirmed = new Set<string>()
  for (const entry of input.existing) {
    if (entry.status !== 'confirmed') continue
    for (const topic of entry.topics) confirmed.add(normalizeTopic(topic))
  }
  const written: string[] = []
  const skipped: string[] = []
  const pending: PendingDecision[] = []
  for (const answer of input.answers) {
    const gap = input.gaps.find((item) => item.question === answer.question)
    if (!gap) {
      skipped.push(`${answer.questionId}：没有对应的库缺口`)
      continue
    }
    const key = normalizeTopic(gap.topic)
    if (confirmed.has(key)) {
      skipped.push(`${answer.questionId}：主题 ${gap.topic} 已有 confirmed 结论`)
      continue
    }
    pending.push({
      questionId: answer.questionId,
      question: answer.question,
      answer: answer.answer,
      topic: gap.topic,
    })
    confirmed.add(key)
    written.push(answer.questionId)
  }
  const ids = new Set(pending.map((item) => decisionId(input.reqId, item.questionId)))
  if (ids.size !== pending.length) throw new LibraryError('需求库条目 id 重复')
  if ('recordsRoot' in input) {
    const documents = pending.map((item) => prepareRecordsDecision({ ...input, ...item }))
    for (const document of documents) publishDecision(input, document)
    return { written, skipped }
  }
  const changes = pending.map((item) => buildProjectDecision({ ...input, ...item }))
  if (changes.length) publishLibraryDocuments(input.projectPath, changes, sync)
  return { written, skipped }
}

export interface LibraryWriteBackRepo {
  readonly libraryStore?: Pick<LibraryStore, 'syncProjectFiles'>
  latestLibraryReview(reqId: string): string
  libraryEntries(): ReadonlyArray<{
    readonly id: string
    readonly status: string
    readonly topics: readonly string[]
  }>
  syncLibrary(entries: readonly LibrarySyncEntry[], now: string): void
}

interface ClarificationFields {
  readonly reqId: string
  readonly now: string
  readonly questions: ReadonlyArray<{ readonly questionId: string; readonly text: string }>
  readonly answer: string
}

interface RecordsClarificationTarget extends ClarificationFields {
  readonly recordsRoot: string
  readonly repo: {
    readonly libraryStore: LibraryStore
    latestLibraryReview(reqId: string): string
  }
}

interface ProjectClarificationTarget extends ClarificationFields {
  readonly projectPath: string
  readonly repo: LibraryWriteBackRepo
}

export type ClarificationWriteBackInput = RecordsClarificationTarget | ProjectClarificationTarget

function recordsClarification(input: RecordsClarificationTarget): void {
  writeAnswerDecisions({
    recordsRoot: input.recordsRoot,
    repo: input.repo,
    reqId: input.reqId,
    now: input.now,
    answers: input.questions.map((question) => ({
      questionId: question.questionId,
      question: question.text,
      answer: input.answer,
    })),
    gaps: gapsFromReviewText(input.repo.latestLibraryReview(input.reqId)),
    existing: input.repo.libraryStore.list().filter((entry) => !entry.missing),
  })
}

function projectClarification(input: ProjectClarificationTarget): void {
  const repo = input.repo
  writeAnswerDecisions(
    {
      projectPath: input.projectPath,
      reqId: input.reqId,
      now: input.now,
      answers: input.questions.map((question) => ({
        questionId: question.questionId,
        question: question.text,
        answer: input.answer,
      })),
      gaps: gapsFromReviewText(repo.latestLibraryReview(input.reqId)),
      existing: repo.libraryEntries(),
    },
    (loaded) => {
      if (repo.libraryStore) {
        repo.libraryStore.syncProjectFiles(loaded.entries, input.now)
        return
      }
      const ids = new Set(loaded.entries.map(({ entry }) => entry.id))
      if (repo.libraryEntries().some(({ id }) => !ids.has(id))) {
        throw new Error('目录不能覆盖已有需求库条目')
      }
      repo.syncLibrary(loaded.entries, input.now)
    },
  )
}

export function writeBackClarificationAnswers(input: ClarificationWriteBackInput): string {
  try {
    if ('recordsRoot' in input) recordsClarification(input)
    else projectClarification(input)
    return ''
  } catch (error) {
    return '澄清回答已记录，需求库回写失败：' + errorMessage(error)
  }
}
