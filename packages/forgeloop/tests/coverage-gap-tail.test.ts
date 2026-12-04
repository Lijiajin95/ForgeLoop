import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.js'
import { type ForgeLoopConfig, type RawConfig, resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { SessionIntake, type PreStepDecision } from '../src/session/intake.js'
import type { WorkspaceIdentity } from '../src/runtime/workspace-tenants.js'
import { asyncResult } from './support/runtime.js'

const hostLogs = vi.hoisted((): { lines: string[] } => ({ lines: [] }))

vi.mock('../src/runtime/log.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime/log.js')>()
  return {
    ...actual,
    createHostLogger: () => ({
      debug: () => undefined,
      info: (message: string) => {
        hostLogs.lines.push(`INFO ${message}`)
      },
      warn: (message: string) => {
        hostLogs.lines.push(`WARN ${message}`)
      },
      error: (message: string) => {
        hostLogs.lines.push(`ERROR ${message}`)
      },
    }),
  }
})

type AnyRecord = Record<string, unknown>
type Cleanup = () => Promise<void> | void
type Inject = (dependencies: readonly string[], callback: (scope: AnyRecord) => void) => unknown

const IDENTITY_FILE = resolve(import.meta.dirname, '../runtime-identity.json')
const FAST_MODE = { modeWait: { pollMs: 5, plainTimeoutMs: 30, webTimeoutMs: 30 } }

let root = ''
let cleanups: Cleanup[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-tail-'))
  cleanups = []
})

afterEach(async () => {
  for (const cleanup of cleanups.reverse()) {
    try {
      await cleanup()
    } catch {
      continue
    }
  }
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function rawConfig(): RawConfig {
  return {
    project: 'tail',
    projectPath: join(root, 'project'),
    recordsRoot: join(root, 'records'),
    owner: 'owner',
    pollSeconds: 3600,
    autoAdvance: false,
    agent: { provider: 'fake', model: 'fake', timeoutSeconds: 10 },
    formalTestTimeoutSeconds: 10,
  }
}

function isCleanup(value: unknown): value is Cleanup {
  return typeof value === 'function'
}

function trackCleanup(cleanup: unknown): void {
  if (isCleanup(cleanup)) cleanups.push(cleanup)
}

function hostEffect(callback: () => unknown): () => void {
  trackCleanup(callback())
  return () => undefined
}

function singleProjectHost(): AnyRecord {
  return {
    tools: { register: () => () => undefined },
    effect: hostEffect,
  }
}

function workspaceHost(workspaces: readonly WorkspaceIdentity[]): AnyRecord {
  const registry = {
    list: () => [...workspaces],
    resolveByPath: (path: string) =>
      asyncResult(() => workspaces.find((item) => item.path === path)),
  }
  const inject: Inject = (dependencies, callback) => {
    if (dependencies.includes('agents')) {
      callback({
        effect: hostEffect,
      })
      return
    }
    if (dependencies.includes('agentPresets')) {
      callback({
        agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
      })
    }
  }
  return {
    tools: { register: () => () => undefined },
    get: (name: string) => (name === 'workspaceRegistry' ? registry : undefined),
    effect: hostEffect,
    inject,
  }
}

function workspace(id: string): WorkspaceIdentity {
  return { id, path: join(root, `workspace-${id}`), title: id }
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) throw new Error('等待条件超时')
    await new Promise((done) => setTimeout(done, 20))
  }
}

describe('plugin entry tail branches', () => {
  it('logs a warning when the runtime identity cannot be written', () => {
    const existed = existsSync(IDENTITY_FILE)
    if (!existed) writeFileSync(IDENTITY_FILE, '', 'utf8')
    const mode = statSync(IDENTITY_FILE).mode & 0o777
    hostLogs.lines.length = 0
    try {
      chmodSync(IDENTITY_FILE, 0o444)
      apply(singleProjectHost(), rawConfig(), FAST_MODE)
      expect(hostLogs.lines.join('\n')).toContain('WARN [forgeloop] 无法写入运行身份')
    } finally {
      chmodSync(IDENTITY_FILE, mode)
      if (!existed) rmSync(IDENTITY_FILE, { force: true })
    }
  })

  it('recovers tenants from the injected child effect after the reconcile delay', async () => {
    const recovery = vi.spyOn(ForgeLoopRuntime.prototype, 'recoverInterruptedSubagentAnalyses')
    apply(workspaceHost([workspace('a')]), rawConfig(), FAST_MODE)

    await waitFor(() => recovery.mock.calls.length >= 1)
    recovery.mockClear()

    await waitFor(() => recovery.mock.calls.length >= 1)
    const outcome: unknown = recovery.mock.results[0]?.value
    if (outcome instanceof Promise) await outcome
    await new Promise((done) => setTimeout(done, 20))
    expect(recovery).toHaveBeenCalledTimes(1)
  })

  it('keeps the recovery link when the delayed tenant check rejects', async () => {
    let calls = 0
    const recovery = vi.spyOn(ForgeLoopRuntime.prototype, 'recoverInterruptedSubagentAnalyses')
    recovery.mockImplementation(() =>
      asyncResult(() => {
        calls += 1
        if (calls === 1) return []
        throw new Error('租户恢复失败')
      }),
    )
    apply(workspaceHost([workspace('a')]), rawConfig(), FAST_MODE)

    await waitFor(() => calls >= 2)
    await new Promise((done) => setTimeout(done, 50))
    expect(calls).toBe(2)
  })
})

function intakeConfig(): ForgeLoopConfig {
  return resolveConfig(
    {
      project: 'tail',
      projectPath: join(root, 'project'),
      recordsRoot: join(root, 'records'),
      owner: 'owner',
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 10 },
    },
    root,
  )
}

function intakeSession(): AnyRecord {
  return { id: 'session-tail', header: { agentPreset: 'forgeloop' } }
}

function humanMessage(text: string): AnyRecord {
  return {
    id: 'message-1',
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

describe('session intake tail branches', () => {
  it('runs the default no-op logger when the session cannot record an event', async () => {
    const config = intakeConfig()
    const runtime = new ForgeLoopRuntime({ ctx: {}, config })
    try {
      const intake = new SessionIntake({ runtime, config })
      const next = vi.fn(() =>
        asyncResult<PreStepDecision>(() => ({ kind: 'enter', messages: [] })),
      )

      const decision = await intake.handlePreStep(
        {
          agent: { session: intakeSession() },
          messages: [humanMessage('新需求：   ')],
          turn: 1,
        },
        next,
      )

      expect(decision).toEqual({ kind: 'reject' })
      expect(next).not.toHaveBeenCalled()
    } finally {
      runtime.close()
    }
  })

  it('swallows a rejected startup recovery before taking over the step', async () => {
    const config = intakeConfig()
    const runtime = new ForgeLoopRuntime({ ctx: {}, config })
    const recovery = vi
      .spyOn(runtime, 'recoverInterruptedSubagentAnalyses')
      .mockRejectedValue(new Error('恢复失败'))
    try {
      const intake = new SessionIntake({ runtime, config })
      const next = vi.fn(() =>
        asyncResult<PreStepDecision>(() => ({ kind: 'enter', messages: [] })),
      )

      const decision = await intake.handlePreStep(
        { agent: { session: intakeSession() }, messages: [], turn: 2 },
        next,
      )
      await new Promise((done) => setTimeout(done, 20))

      expect(recovery).toHaveBeenCalled()
      expect(decision).toEqual({ kind: 'reject' })
      expect(next).not.toHaveBeenCalled()
    } finally {
      runtime.close()
    }
  })
})
