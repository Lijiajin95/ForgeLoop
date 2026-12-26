import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

declare global {
  var __forgeloopRecords: unknown[] | undefined
}

let dir = ''
let originalArgv = ''
let originalInstallDir: string | undefined

afterEach(() => {
  vi.resetModules()
  if (originalArgv) process.argv[1] = originalArgv
  if (originalInstallDir === undefined) delete process.env['DSH_INSTALL_DIR']
  else process.env['DSH_INSTALL_DIR'] = originalInstallDir
  originalInstallDir = undefined
  if (dir) rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  dir = ''
  originalArgv = ''
  Reflect.deleteProperty(globalThis, '__forgeloopRecords')
})

describe('host session append record', () => {
  it('uses the DSH appendPluginRecord when the host module resolves', async () => {
    dir = mkdtempSync(join(tmpdir(), 'forgeloop-events-'))
    originalInstallDir = process.env['DSH_INSTALL_DIR']
    delete process.env['DSH_INSTALL_DIR']
    originalArgv = process.argv[1] ?? ''
    const entry = join(dir, 'entry.mjs')
    writeFileSync(entry, '', 'utf8')
    const hostPackage = join(dir, 'node_modules', '@deepseek-ai', 'dsh-session-store')
    mkdirSync(hostPackage, { recursive: true })
    writeFileSync(
      join(hostPackage, 'package.json'),
      JSON.stringify({
        name: '@deepseek-ai/dsh-session-store',
        type: 'module',
        main: 'index.js',
      }),
      'utf8',
    )
    writeFileSync(
      join(hostPackage, 'index.js'),
      [
        'export function appendPluginRecord(session, type, data) {',
        '  globalThis.__forgeloopRecords = [...(globalThis.__forgeloopRecords ?? []), { session, type, data }]',
        '}',
      ].join('\n'),
      'utf8',
    )
    process.argv[1] = entry
    vi.resetModules()
    const events = await import('../src/session/events.js')
    const session = { id: 's' }
    expect(events.appendSessionEvent(session, 'plugin:test', { a: 1 })).toBe(true)
    const records = globalThis.__forgeloopRecords
    expect(records).toHaveLength(1)
    expect(records?.[0]).toMatchObject({ session, type: 'plugin:test', data: { a: 1 } })
  })

  it('falls back to session.append when the host entry is unknown', async () => {
    originalArgv = process.argv[1] ?? ''
    process.argv.splice(1, 1)
    vi.resetModules()
    const events = await import('../src/session/events.js')
    const appended: unknown[] = []
    const session = { append: (...args: unknown[]) => appended.push(args) }
    expect(events.appendSessionEvent(session, 'plugin:test', { a: 1 })).toBe(true)
    expect(appended).toHaveLength(1)
    expect(events.appendSessionEvent({}, 'plugin:test', { a: 1 })).toBe(false)
  })

  it('ignores a host module that does not export appendPluginRecord', async () => {
    dir = mkdtempSync(join(tmpdir(), 'forgeloop-events-'))
    originalInstallDir = process.env['DSH_INSTALL_DIR']
    delete process.env['DSH_INSTALL_DIR']
    originalArgv = process.argv[1] ?? ''
    const entry = join(dir, 'entry.mjs')
    writeFileSync(entry, '', 'utf8')
    const hostPackage = join(dir, 'node_modules', '@deepseek-ai', 'dsh-session-store')
    mkdirSync(hostPackage, { recursive: true })
    writeFileSync(
      join(hostPackage, 'package.json'),
      JSON.stringify({
        name: '@deepseek-ai/dsh-session-store',
        type: 'module',
        main: 'index.js',
      }),
      'utf8',
    )
    writeFileSync(join(hostPackage, 'index.js'), 'export const unrelated = true\n', 'utf8')
    process.argv[1] = entry
    vi.resetModules()
    const events = await import('../src/session/events.js')
    const appended: unknown[] = []
    const session = { append: (...args: unknown[]) => appended.push(args) }
    expect(events.appendSessionEvent(session, 'plugin:test', { a: 1 })).toBe(true)
    expect(appended).toHaveLength(1)
  })
})

describe('host appender candidate dispatch', () => {
  it('prefers the source module for a TypeScript host and the built module otherwise', async () => {
    const { sessionModuleCandidates } = await import('../src/session/host-appender.js')
    const created = mkdtempSync(join(tmpdir(), 'forgeloop-candidates-'))
    const root = realpathSync(created)
    try {
      const pkg = join(root, 'node_modules', '@deepseek-ai', 'dsh-session-store')
      mkdirSync(join(pkg, 'src'), { recursive: true })
      mkdirSync(join(pkg, 'lib'), { recursive: true })
      writeFileSync(
        join(pkg, 'package.json'),
        JSON.stringify({
          name: '@deepseek-ai/dsh-session-store',
          type: 'module',
          main: 'lib/index.js',
        }),
        'utf8',
      )
      writeFileSync(join(pkg, 'lib', 'index.js'), '', 'utf8')
      writeFileSync(join(pkg, 'src', 'index.ts'), '', 'utf8')
      const entryTs = join(root, 'entry.ts')
      const entryMjs = join(root, 'entry.mjs')
      writeFileSync(entryTs, '', 'utf8')
      writeFileSync(entryMjs, '', 'utf8')
      expect(sessionModuleCandidates(entryTs)).toEqual([
        join(pkg, 'src', 'index.ts'),
        join(pkg, 'lib', 'index.js'),
      ])
      expect(sessionModuleCandidates(entryMjs)).toEqual([
        join(pkg, 'lib', 'index.js'),
        join(pkg, 'src', 'index.ts'),
      ])
    } finally {
      rmSync(created, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('falls back to the matching module instance on a Session brand mismatch', async () => {
    const { resolveHostSessionAppender } = await import('../src/session/host-appender.js')
    const calls: string[] = []
    const mismatched = () => {
      calls.push('mismatched')
      throw new TypeError('Receiver must be an instance of class Session')
    }
    const matched = (session: unknown, type: string, data: Record<string, unknown>) => {
      calls.push('matched')
      return { session, type, data }
    }
    const appender = await resolveHostSessionAppender({ appenders: [mismatched, matched] })
    expect(appender?.({ id: 's' }, 'plugin:test', { a: 1 })).toMatchObject({ type: 'plugin:test' })
    expect(calls).toEqual(['mismatched', 'matched'])
    // 命中的模块会被记住，后续不再尝试错误实例。
    appender?.({ id: 's' }, 'plugin:test', { a: 2 })
    expect(calls).toEqual(['mismatched', 'matched', 'matched'])
  })

  it('propagates a non-brand failure instead of trying another instance', async () => {
    const { resolveHostSessionAppender } = await import('../src/session/host-appender.js')
    const appender = await resolveHostSessionAppender({
      appenders: [
        () => {
          throw new Error('disk full')
        },
        () => 'should not run',
      ],
    })
    expect(() => appender?.({}, 'plugin:test', {})).toThrow('disk full')
  })
})
describe('host appender guards', () => {
  it('returns no appender when the entry is missing or outside the DSH installation', async () => {
    const { resolveHostSessionAppender } = await import('../src/session/host-appender.js')
    const originalArgv = process.argv[1]
    const originalInstall = process.env['DSH_INSTALL_DIR']
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-guard-'))
    try {
      const install = join(root, 'install')
      mkdirSync(install)
      process.env['DSH_INSTALL_DIR'] = install
      process.argv[1] = join(root, 'entry.mjs')
      writeFileSync(process.argv[1], '', 'utf8')
      expect(await resolveHostSessionAppender()).toBeUndefined()
      process.argv[1] = join(root, 'missing-entry.mjs')
      expect(await resolveHostSessionAppender()).toBeUndefined()
    } finally {
      if (originalArgv === undefined) process.argv.splice(1, 1)
      else process.argv[1] = originalArgv
      if (originalInstall === undefined) delete process.env['DSH_INSTALL_DIR']
      else process.env['DSH_INSTALL_DIR'] = originalInstall
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('skips a module without appendPluginRecord', async () => {
    const { resolveHostSessionAppender, sessionModuleCandidates } =
      await import('../src/session/host-appender.js')
    const created = mkdtempSync(join(tmpdir(), 'forgeloop-empty-module-'))
    const root = realpathSync(created)
    try {
      const entry = join(root, 'entry.mjs')
      writeFileSync(entry, '', 'utf8')
      const pkg = join(root, 'node_modules', '@deepseek-ai', 'dsh-session-store')
      mkdirSync(pkg, { recursive: true })
      writeFileSync(
        join(pkg, 'package.json'),
        JSON.stringify({
          name: '@deepseek-ai/dsh-session-store',
          type: 'module',
          main: 'index.js',
        }),
        'utf8',
      )
      writeFileSync(join(pkg, 'index.js'), 'export const nothing = 1', 'utf8')
      expect(sessionModuleCandidates(entry)).toEqual([join(pkg, 'index.js')])
      expect(await resolveHostSessionAppender({ entry })).toBeUndefined()
    } finally {
      rmSync(created, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })

  it('throws the last brand mismatch when no candidate matches the Session class', async () => {
    const { resolveHostSessionAppender } = await import('../src/session/host-appender.js')
    const brand = () => {
      throw new TypeError('Receiver must be an instance of class Session')
    }
    const appender = await resolveHostSessionAppender({ appenders: [brand, brand] })
    expect(() => appender?.({}, 'plugin:test', {})).toThrow('instance of class Session')
  })

  it('returns undefined without candidates', async () => {
    const { resolveHostSessionAppender } = await import('../src/session/host-appender.js')
    expect(await resolveHostSessionAppender({ appenders: [] })).toBeUndefined()
  })
})

it('tries a working source module when the installed host module fails during import', async () => {
  const { resolveHostSessionAppender } = await import('../src/session/host-appender.js')
  originalInstallDir = process.env['DSH_INSTALL_DIR']
  originalArgv = process.argv[1] ?? ''
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-appender-'))
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, '')
  const pkg = join(dir, 'node_modules', '@deepseek-ai', 'dsh-session-store')
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-session-store', type: 'module', main: 'index.js' }),
  )
  writeFileSync(join(pkg, 'index.js'), "throw new Error('unavailable')")
  writeFileSync(
    join(pkg, 'src', 'index.ts'),
    "export function appendPluginRecord(){return 'loaded'}",
  )
  process.env['DSH_INSTALL_DIR'] = dir
  process.argv[1] = entry
  const appender = await resolveHostSessionAppender()
  expect(appender?.({}, 'plugin:test', {})).toBe('loaded')
})
