import { describe, expect, it } from 'vitest'
import { apply } from '../src/client/parts/part-06'
import { requireValue } from './support/runtime.js'

function host(options: { events?: unknown; register?: unknown } = {}) {
  const registrations: unknown[] = []
  const effects: string[] = []
  const ctx = {
    effect: (callback: () => unknown, label: string) => {
      effects.push(label)
      callback()
    },
    locale: {
      register: () => () => undefined,
      bind: () => (key: string) => key,
    },
    slots: {
      inject: (_name: string, callback: () => void) => {
        callback()
      },
      register: (definition: unknown) => {
        registrations.push(definition)
      },
    },
    ...(options.events === undefined
      ? {}
      : { uiConversation: { events: { register: options.register } } }),
  }
  apply(clientContextOf(ctx))
  return { registrations, effects }
}

function isClientContext(value: unknown): value is ClientContext {
  return typeof value === 'object' && value !== null
}

function clientContextOf(value: Record<string, unknown>): ClientContext {
  if (!isClientContext(value)) throw new Error('客户端上下文桩必须是对象')
  return value
}

interface ViewRegistration {
  readonly label: () => string
}

function isViewRegistration(value: unknown): value is ViewRegistration {
  return typeof value === 'object' && value !== null
}

function viewRegistrationOf(value: unknown): ViewRegistration {
  if (!isViewRegistration(value)) throw new Error('客户端登记项必须是对象')
  return value
}

describe('client entry registration', () => {
  it('registers the requirements tail and board view without conversation events', () => {
    const { registrations, effects } = host()
    expect(effects).toEqual(['forgeloop: dictionaries'])
    expect(registrations).toHaveLength(3)
    expect(registrations[0]).toMatchObject({ id: 'forgeloop-requirements', order: 80 })
    expect(registrations[1]).toMatchObject({ id: 'forgeloop', order: 20 })
    expect(viewRegistrationOf(requireValue(registrations[1])).label()).toBe('view.label')
    expect(registrations[2]).toMatchObject({ id: 'forgeloop-reply-target', order: 90 })
  })

  it('skips flow nodes when the event registry is absent or unusable', () => {
    expect(host({ events: {} }).registrations).toHaveLength(3)
    expect(host({ events: { register: undefined } }).registrations).toHaveLength(3)
  })

  it('registers every flow node when the host exposes an event registry', () => {
    const { registrations, effects } = host({
      events: { register: () => () => undefined },
      register: () => () => undefined,
    })
    expect(registrations).toHaveLength(10)
    expect(
      effects.filter(
        (label) => label.startsWith('forgeloop: ') && label !== 'forgeloop: dictionaries',
      ),
    ).toHaveLength(8)
  })
})
