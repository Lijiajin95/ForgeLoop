import { expect, it } from 'vitest'
import { riskSignals } from '../../../scripts/ts/support/architecture-risk-signals.ts'

it('only attributes concrete error handling branches to their enclosing functions', () => {
  const result = riskSignals(
    'src/service.ts',
    `function read(error) {
    if (error instanceof Error) return
    if (error instanceof io.PathError) return
    if ('ENOENT' === error.code) return
    if (response.code === 'ok') return
    const seen = error instanceof IgnoredError
    switch (error.code) {
      case 'EACCES': return
    }
  }`,
  )
  expect(result.path).toBe('src/service.ts')
  expect(result.errors).toEqual([
    { concern: 'io.PathError', name: 'read', line: 3 },
    { concern: 'code:ENOENT', name: 'read', line: 4 },
    { concern: 'code:EACCES', name: 'read', line: 8 },
  ])
})

it('counts distinct labels per function and discriminant, and routes only by explicit selectors', () => {
  const result = riskSignals(
    'src/router.ts',
    `const route = (task, run, command) => {
    if (task.state === 'done' || 'pending' === task.state) return 1
    if (task.state === 'done') return 2
    switch (run.status) { case 'a': case 'b': case 'c': break }
    if (task.action === 'save') return save()
    switch (command) { case 'save': case 'load': break; default: return }
    if (task.endpoint === '/api') return run()
    if (task.name === 'discard' || task.action !== 'ignore') return
    if (task.phase === dynamicValue) return
    const stop = () => { if (task.state === 'bad') return }
  }`,
  )
  expect(result.machines).toEqual([
    { name: 'route:task.state', branches: 2 },
    { name: 'route:run.status', branches: 3 },
    { name: 'stop:task.state', branches: 1 },
  ])
  expect(result.actions).toEqual(['/api', 'load', 'save'])
})

it('hashes exact condition tokens only on direct rejection and keeps no source text', () => {
  const result = riskSignals(
    'src/input.ts',
    `class Entry {
    create() { if (!input.valid || input.secret === "internal-key") throw new Error() }
    update() { if (! input.valid /* reason */ ||input.secret==="internal-key") {return false} }
    check() { if (!input.valid && input.secret === "internal-key") return { ok:false } }
    log() { if (!input.valid) console.error('skip') }
    run() { if (input) { if (input.disabled) return Promise.reject() } }
  }`,
  )
  expect(result.guards.map(({ name, line }) => [name, line])).toEqual([
    ['Entry.create', 2],
    ['Entry.update', 3],
    ['Entry.check', 4],
    ['Entry.run', 6],
  ])
  const [first, second, different] = result.guards
  expect(first?.digest).toMatch(/^[0-9a-f]{64}$/)
  expect(first?.digest).toBe(second?.digest)
  expect(first?.digest).not.toBe(different?.digest)
  expect(JSON.stringify(result)).not.toContain('internal-key')
})

it('omits ambiguous, top-level and anonymous owners instead of merging their evidence', () => {
  const result = riskSignals(
    'src/mixed.ts',
    `function first() {
    function repeat() { if (state === "deleted") throw Error() }
    list.map(() => { if(action === 'skip') return false })
  }
  function second() {
    function repeat() { if(error instanceof InvalidError) return }
  }
  if (phase === 'setup') throw new Error()`,
  )
  expect(result).toEqual({
    path: 'src/mixed.ts',
    machines: [],
    actions: [],
    guards: [],
    errors: [],
  })
})
