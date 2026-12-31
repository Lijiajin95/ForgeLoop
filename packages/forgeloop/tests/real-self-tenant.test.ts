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

it.each(['bound', 'wrong-workspace', 'missing-session'] as const)(
  'checks tenant binding without a prompt: %s',
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'fl-tenant-init-'))
    let timer: NodeJS.Timeout | undefined
    try {
      const coordinatorLog = join(root, 'web.log')
      const dbPath = join(root, 'records.sqlite')
      writeFileSync(coordinatorLog, 'dsh web: http://127.0.0.1:9888/?token=fixture')
      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(null, {
            status: 303,
            headers: { 'set-cookie': 'dsh-auth-local=isolated; HttpOnly; Path=/' },
          }),
        )
        .mockImplementationOnce(() => {
          timer = setTimeout(() => writeFileSync(dbPath, 'ready'), 5)
          return Promise.resolve(
            Response.json({
              result: { ok: true, value: { workspace: { workspaceId: 'registered' } } },
            }),
          )
        })
        .mockResolvedValueOnce(
          Response.json({
            result: {
              ok: true,
              value: { sessionId: mode === 'missing-session' ? '' : 'isolated-session' },
            },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            ok: true,
            value: { workspace: { id: mode === 'bound' ? 'registered' : 'unrelated' } },
          }),
        )
      vi.stubGlobal('fetch', request)
      const result = attachCoordinatorTenant(
        { exitCode: null },
        { coordinatorHome: root, coordinatorLog, dbPath, project: root },
      )
      if (mode === 'bound') await expect(result).resolves.toBeUndefined()
      else await expect(result).rejects.toThrow(/工作区|会话/)
      const session = request.mock.calls[2]
      expect(session?.[0]).toBe('http://127.0.0.1:9888/api/session/create')
      expect(session?.[1]?.body).toContain('"workspaceId":"registered"')
      expect(request).toHaveBeenCalledTimes(mode === 'missing-session' ? 3 : 4)
      if (mode !== 'missing-session')
        expect(request).toHaveBeenNthCalledWith(
          4,
          'http://127.0.0.1:9888/api/forgeloop/board',
          expect.objectContaining({
            redirect: 'error',
            body: JSON.stringify({ endpoint: 'board', limit: 1, sessionId: 'isolated-session' }),
          }),
        )
    } finally {
      clearTimeout(timer)
      rmSync(root, { recursive: true, force: true })
    }
  },
)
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
