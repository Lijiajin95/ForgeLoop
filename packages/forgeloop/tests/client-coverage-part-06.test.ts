import { describe, expect, it } from 'vitest'
import { apply } from '../src/client/parts/part-06'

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
      inject: (_name: string, callback: () => void) => callback(),
      register: (definition: unknown) => {
        registrations.push(definition)
      },
    },
    ...(options.events === undefined
      ? {}
      : { uiConversation: { events: { register: options.register } } }),
  }
  apply(ctx as never)
  return { registrations, effects }
}

describe('client entry registration', () => {
  it('registers the requirements tail and board view without conversation events', () => {
    const { registrations, effects } = host()
    expect(effects).toEqual(['forgeloop: dictionaries'])
    expect(registrations).toHaveLength(2)
    expect(registrations[0]).toMatchObject({ id: 'forgeloop-requirements', order: 80 })
    expect(registrations[1]).toMatchObject({ id: 'forgeloop', order: 20 })
    expect((registrations[1] as { label: () => string }).label()).toBe('view.label')
  })

  it('skips flow nodes when the event registry is absent or unusable', () => {
    expect(host({ events: {} }).registrations).toHaveLength(2)
    expect(host({ events: { register: undefined } }).registrations).toHaveLength(2)
  })

  it('registers every flow node when the host exposes an event registry', () => {
    const { registrations, effects } = host({
      events: { register: () => () => undefined },
      register: () => () => undefined,
    })
    expect(registrations).toHaveLength(8)
    expect(
      effects.filter(
        (label) => label.startsWith('forgeloop: ') && label !== 'forgeloop: dictionaries',
      ),
    ).toHaveLength(6)
  })
})
