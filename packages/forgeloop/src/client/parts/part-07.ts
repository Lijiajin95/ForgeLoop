import { h } from './runtime'
import {
  firstText,
  hasText,
  conversationBody,
  conversationMessage,
  conversationMeta,
} from './shared'

export type DialogueNodeData = {
  shape?: string
  text?: string
  answer?: string
  evidence?: {
    reqId?: string
    status?: string
    version?: number
    stage?: string
    recordedAt?: string
    missing?: readonly string[]
  }
}

function shapeLabel(translator: Translator, shape: string): string {
  if (shape === 'query') return translator('node.dialogue.query')
  if (shape === 'discussion') return translator('node.dialogue.discussion')
  if (shape === 'compound') return translator('node.dialogue.compound')
  return translator('node.dialogue.statement')
}

function evidenceMeta(translator: Translator, data: DialogueNodeData): string {
  const evidence = data.evidence
  if (evidence === undefined) return ''
  return [
    shapeLabel(translator, String(data.shape)),
    hasText(evidence.reqId) ? translator('node.intake.req', { reqId: evidence.reqId }) : '',
    evidence.version !== undefined && evidence.version !== 0 ? `v${evidence.version}` : '',
    hasText(evidence.status) ? translator(`status.${evidence.status}`) : '',
    hasText(evidence.recordedAt) ? evidence.recordedAt : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function DialogueNodeView(props: { t: Translator; node?: { data?: DialogueNodeData } }) {
  const translator = props.t
  const data = props.node?.data || {}
  const missing = data.evidence?.missing
  return conversationMessage(
    'receipt',
    h('strong', { className: 'flb-conversation-author' }, 'ForgeLoop'),
    conversationBody(firstText(data.answer)),
    conversationMeta(evidenceMeta(translator, data)),
    Array.isArray(missing) && missing.length
      ? conversationMeta(
          `${translator('node.dialogue.missing')} · ${missing.map(String).join('、')}`,
        )
      : null,
  )
}
type StageNodeData = {
  reqId?: string
  title?: string
  stage?: string
  previousStage?: string
  at?: string
}
function stageLabel(translator: Translator, status: string): string {
  const key = `status.${status}`
  const label = translator(key)
  return label === key ? status || '—' : label
}
export function StageNodeView(props: { t: Translator; node?: { data?: StageNodeData } }) {
  const translator = props.t
  const data = props.node?.data || {}
  const reqId = hasText(data.reqId) ? data.reqId : ''
  const title = hasText(data.title) ? data.title : reqId
  const body = hasText(data.stage)
    ? translator(hasText(data.previousStage) ? 'chat.backgroundStage' : 'chat.backgroundProgress', {
        reqId,
        title,
        stage: stageLabel(translator, data.stage),
        previousStage: hasText(data.previousStage)
          ? stageLabel(translator, data.previousStage)
          : '',
      })
    : translator('chat.backgroundUpdateHint')
  return conversationMessage(
    'plan-progress',
    h('strong', { className: 'flb-conversation-author' }, translator('chat.backgroundUpdate')),
    conversationBody(body),
    hasText(reqId) ? conversationMeta(translator('node.intake.req', { reqId })) : null,
    conversationMeta(translator('chat.backgroundUpdateHint')),
  )
}
