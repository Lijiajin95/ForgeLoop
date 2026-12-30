import { relative } from 'node:path'
import { sha256OfText } from '../domain/delivery.js'
import { errorMessage } from '../domain/errors.js'
import {
  LIBRARY_MAX_BODY_BYTES,
  LibraryError,
  confirmedTopicMap,
  normalizeLibraryTopic,
  parseLibraryEntry,
  parseLibraryReview,
  type LibraryGap,
} from '../domain/library.js'
import type { LibraryStore } from '../records/library-store.js'
import { libraryEntryPath, publishLibraryEntry } from './library-storage.js'
import { resolveLibraryVersion } from './library-versions.js'
import { resolveProjectDoc } from './project-docs.js'

interface DecisionTarget {
  readonly recordsRoot: string
  readonly repo: { readonly libraryStore: LibraryStore }
  readonly reqId: string
  readonly now: string
}

export interface AnswerDecisionInput extends DecisionTarget {
  readonly answers: ReadonlyArray<{
    readonly questionId: string
    readonly question: string
    readonly answer: string
  }>
  readonly gaps: readonly (LibraryGap & { readonly questionId?: string })[]
  readonly existing: ReadonlyArray<{
    readonly id: string
    readonly status: string
    readonly domain?: string | undefined
    readonly topics: readonly string[]
  }>
}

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

function answerDecision(
  input: DecisionTarget & {
    questionId: string
    question: string
    answer: string
    topic: string
  },
) {
  const id = decisionId(input.reqId, input.questionId)
  const body = [
    `# 决策：${oneLine(input.question, 80)}`,
    '',
    `- 问题：${input.question}`,
    `- 来源：owner-answer:${input.reqId}#${input.questionId}`,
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
  const entry = parseLibraryEntry(content, '')
  if (input.repo.libraryStore.byId(id)) throw new LibraryError('需求库条目 id 重复：' + id)
  const full = libraryEntryPath(input.recordsRoot, id, 1, sha256OfText(content))
  const path = relative(input.recordsRoot, full).replaceAll('\\', '/')
  const target = resolveProjectDoc(input.recordsRoot, path)
  if (!target.ok || target.relative !== path) throw new LibraryError('决策正文路径无效')
  return { id, body: content, changedBy: entry.source }
}

function publishDecision(
  target: DecisionTarget,
  decision: ReturnType<typeof answerDecision>,
): string {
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

export function writeAnswerDecision(input: Parameters<typeof answerDecision>[0]): string {
  return publishDecision(input, answerDecision(input))
}

export function writeAnswerDecisions(input: AnswerDecisionInput): AnswerDecisionResult {
  const confirmed = new Set(confirmedTopicMap(input.existing).keys())
  const written: string[] = []
  const skipped: string[] = []
  const documents: ReturnType<typeof answerDecision>[] = []
  for (const answer of input.answers) {
    const [gap, duplicate] = input.gaps.filter(
      (item) =>
        item.question === answer.question &&
        (item.questionId === undefined || item.questionId === answer.questionId),
    )
    if (duplicate) throw new LibraryError(`问题 ${answer.questionId} 对应多个库缺口`)
    if (!gap) {
      skipped.push(`${answer.questionId}：没有对应的库缺口`)
      continue
    }
    const key = normalizeLibraryTopic(gap.topic)
    if (confirmed.has(key)) {
      skipped.push(`${answer.questionId}：主题 ${gap.topic} 已有 confirmed 结论`)
      continue
    }
    documents.push(
      answerDecision({
        ...input,
        questionId: answer.questionId,
        question: answer.question,
        answer: answer.answer,
        topic: gap.topic,
      }),
    )
    confirmed.add(key)
    written.push(answer.questionId)
  }
  if (new Set(documents.map((document) => document.id)).size !== documents.length)
    throw new LibraryError('需求库条目 id 重复')
  for (const document of documents) publishDecision(input, document)
  return { written, skipped }
}

export function writeBackClarificationAnswers(
  input: DecisionTarget & {
    readonly repo: {
      libraryReviewForQuestion(reqId: string, questionId: string, question: string): string
    }
    readonly questions: ReadonlyArray<{ readonly questionId: string; readonly text: string }>
    readonly answer: string
  },
): string {
  try {
    const gaps = input.questions.flatMap(({ questionId, text }) => {
      const review = input.repo.libraryReviewForQuestion(input.reqId, questionId, text)
      return gapsFromReviewText(review)
        .filter((gap) => gap.question === text)
        .map((gap) => ({ ...gap, questionId }))
    })
    if (gaps.length === 0) return ''
    const library = input.repo.libraryStore
    const existing = library
      .list()
      .filter((row) => !row.missing)
      .map((row) => {
        if (row.status !== 'draft' || row.entryVersion <= 1) return row
        const version = resolveLibraryVersion({ recordsRoot: input.recordsRoot, library, row })
        if (!version.ok) throw new LibraryError(`无法核对 ${row.id} 的生效版本`)
        return version.value.entry
      })

    writeAnswerDecisions({
      ...input,
      answers: input.questions.map((question) => ({
        questionId: question.questionId,
        question: question.text,
        answer: input.answer,
      })),
      gaps,
      existing,
    })
    return ''
  } catch (error) {
    return '澄清回答已记录，需求库回写失败：' + errorMessage(error)
  }
}
