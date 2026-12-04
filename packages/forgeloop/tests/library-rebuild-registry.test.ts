import { describe, expect, it } from 'vitest'
import type { ForgeLoopConfig } from '../src/config.js'
import type { LibraryRebuildStore } from '../src/records/library-rebuild-store.js'
import type { LibraryRebuildService } from '../src/runtime/library-rebuild.js'
import {
  libraryRebuildOf,
  type LibraryRebuildHost,
} from '../src/runtime/library-rebuild-registry.js'
import { asyncResult } from './support/runtime.js'

function isForgeLoopConfig(value: unknown): value is ForgeLoopConfig {
  return typeof value === 'object' && value !== null
}

function configStub(value: Record<string, unknown>): ForgeLoopConfig {
  if (!isForgeLoopConfig(value)) throw new Error('配置桩必须是对象')
  return value
}

function isLibraryRebuildStore(value: unknown): value is LibraryRebuildStore {
  return typeof value === 'object' && value !== null
}

function storeStub(value: Record<string, unknown>): LibraryRebuildStore {
  if (!isLibraryRebuildStore(value)) throw new Error('重建存储桩必须是对象')
  return value
}

function isLibraryRebuildService(value: unknown): value is LibraryRebuildService {
  return typeof value === 'object' && value !== null
}

function serviceStub(value: Record<string, unknown>): LibraryRebuildService {
  if (!isLibraryRebuildService(value)) throw new Error('重建服务桩必须是对象')
  return value
}

function host(overrides: Partial<LibraryRebuildHost> = {}): LibraryRebuildHost {
  return {
    config: configStub({
      project: 'p',
      projectPath: '/tmp/p',
      recordsRoot: '/tmp/r',
      owner: 'owner',
    }),
    repo: { libraryRebuildStore: storeStub({}), syncLibrary: () => undefined },
    runner: {
      run: () =>
        asyncResult(() => ({
          status: 'completed',
          text: '{"candidates":[]}',
          sessionId: '',
          reason: '',
          transcriptPath: '',
          durationMs: 0,
          toolCalls: [],
        })),
    },
    ...overrides,
  }
}

describe('library rebuild registry', () => {
  it('creates one service per runtime and reuses it across requests', () => {
    const first = host()
    const created = libraryRebuildOf(first)
    expect(libraryRebuildOf(first)).toBe(created)
    expect(libraryRebuildOf(host())).not.toBe(created)
  })

  it('returns an injected service without creating another', () => {
    const injected = serviceStub({
      status: () => null,
      start: () => ({ runId: 'run-x', status: {} }),
      cancel: () => false,
    })
    const runtime = host({ libraryRebuild: injected })
    expect(libraryRebuildOf(runtime)).toBe(injected)
    expect(libraryRebuildOf(runtime)).toBe(injected)
  })
})
