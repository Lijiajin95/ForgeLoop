import { afterEach, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attachCoordinatorTenant } from '../../../scripts/ts/real-self-tenant.ts'

afterEach(() => vi.unstubAllGlobals())
async function attach(host: string) {
  const root = mkdtempSync(join(tmpdir(), 'fl-web-'))
  try {
    const coordinatorLog = join(root, 'web.log')
    writeFileSync(coordinatorLog, 'dsh web: http://' + host + ':9978/?token=fixture')
    await attachCoordinatorTenant(
      { exitCode: null },
      { coordinatorHome: root, coordinatorLog, dbPath: coordinatorLog, project: root },
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
it('registers with a fresh isolated browser session without a preexisting credential', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 303,
        headers: { 'set-cookie': 'dsh-auth-test=local; HttpOnly; Path=/' },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ result: { ok: true, value: { workspace: { workspaceId: 'w' } } } }),
    )
  vi.stubGlobal('fetch', request)
  await attach('127.0.0.1')
  expect(request).toHaveBeenNthCalledWith(
    1,
    'http://127.0.0.1:9978/?token=fixture',
    expect.objectContaining({ redirect: 'manual' }),
  )
  expect(request).toHaveBeenNthCalledWith(
    2,
    'http://127.0.0.1:9978/api/workspace/create',
    expect.objectContaining({
      headers: {
        cookie: 'dsh-auth-test=local',
        origin: 'http://127.0.0.1:9978',
        'content-type': 'application/json',
      },
    }),
  )
})
it('rejects nonlocal web addresses before sending requests', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  await expect(attach('example.org')).rejects.toThrow('回环')
  expect(request).not.toHaveBeenCalled()
})
it('does not follow an unauthenticated redirect or leak its token', async () => {
  const request = vi
    .fn()
    .mockResolvedValue(
      new Response(null, { status: 303, headers: { location: 'https://example.org' } }),
    )
  vi.stubGlobal('fetch', request)
  await expect(attach('127.0.0.1')).rejects.toThrow('未返回会话')
  expect(request).toHaveBeenCalledTimes(1)
})
