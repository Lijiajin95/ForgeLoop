import { NS, en, zh } from './part-01'
import { FLOW_NODES, RequirementsTail } from './part-03'
import { t, setT } from './part-apply-01'
import { BoardView } from './part-apply-05'
import { ReplyReferenceDock } from './reply-target'

export function apply(ctx: ClientContext) {
  ctx.effect(() => {
    ctx.locale.register(NS, { zh, en })
  }, 'forgeloop: dictionaries')
  setT(ctx.locale.bind(NS))

  if (
    ctx.uiConversation &&
    ctx.uiConversation.events &&
    typeof ctx.uiConversation.events.register === 'function'
  ) {
    for (const node of FLOW_NODES) {
      ctx.effect(
        () => ctx.uiConversation?.events?.register(node.definition),
        `forgeloop: ${node.key}`,
      )
      ctx.slots.inject('conversation.chat.node', () => {
        ctx.slots.register(
          { name: 'conversation.chat.node', key: node.key, locale: NS },
          node.component,
        )
      })
    }
  }

  ctx.slots.inject('conversation.chat.turnTail', () => {
    ctx.slots.register(
      {
        name: 'conversation.chat.turnTail',
        id: 'forgeloop-requirements',
        order: 80,
        locale: NS,
      },
      RequirementsTail,
    )
  })

  ctx.slots.inject('conversation.view', () => {
    ctx.slots.register(
      {
        name: 'conversation.view',
        id: 'forgeloop',
        order: 20,
        locale: NS,
        label: () => t('view.label'),
      },
      BoardView,
    )
  })

  ctx.slots.inject('conversation.input.dock', () => {
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'forgeloop-reply-target',
        order: 90,
        locale: NS,
      },
      ReplyReferenceDock,
    )
  })
}
