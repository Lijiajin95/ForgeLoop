import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { runDeploymentTool } from '../src/runtime/deployment-tools.js'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (load) => ({
  ...(await load<typeof import('node:child_process')>()),
  spawn,
}))

async function capture(stdout: string[], stderr: string[]) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  })
  spawn.mockReturnValueOnce(child)
  const pending = runDeploymentTool(
    {
      id: 'fixture',
      kind: 'shell',
      path: import.meta.filename,
      capabilities: ['preflight'],
      timeoutSeconds: 5,
      env: [],
    },
    'preflight',
    'fixture-plan.json',
  )
  for (const data of stdout) child.stdout.emit('data', Buffer.from(data))
  for (const data of stderr) child.stderr.emit('data', Buffer.from(data))
  child.emit('close', 0)
  return pending
}

const full = 'x'.repeat(65536)

it('retains an exact-limit output without reporting loss', async () => {
  const result = await capture([full], ['ok'])
  expect(result).toMatchObject({ stdout: full, stderr: 'ok', truncated: false, exitCode: 0 })
})

it('discards a later chunk after stdout is full while retaining stderr', async () => {
  const result = await capture([full, 'discard me'], ['diagnostic'])
  expect(result).toMatchObject({ stdout: full, stderr: 'diagnostic', truncated: true, exitCode: 0 })
})

it('reports excess stderr when its last chunk only partially fits', async () => {
  const prefix = 'a'.repeat(65535)
  const result = await capture(['ok'], [prefix, 'bc'])
  expect(result).toMatchObject({ stdout: 'ok', stderr: prefix + 'b', truncated: true, exitCode: 0 })
})
