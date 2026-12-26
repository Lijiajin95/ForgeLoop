import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { maintainLogFiles } from '../src/runtime/log.js'

const appendDuringCompression = vi.hoisted(() => vi.fn<() => void>())
vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>()
  return {
    ...actual,
    gzipSync: (content: Buffer) => {
      const compressed = actual.gzipSync(content)
      appendDuringCompression()
      return compressed
    },
  }
})

it('retains an active log that grows during compression and preserves new entries on a second pass', () => {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-log-race-'))
  try {
    const active = join(root, 'plugin.log')
    const now = new Date('2026-11-03T10:00:00.000Z')
    const yesterday = new Date('2026-11-02T23:59:00.000Z')
    writeFileSync(active, 'original\n')
    utimesSync(active, yesterday, yesterday)
    appendDuringCompression.mockImplementationOnce(() => appendFileSync(active, 'new event\n'))
    expect(maintainLogFiles(root, { now })).toEqual({ compressed: 1, deleted: 0 })
    expect(readFileSync(active, 'utf8')).toBe('original\nnew event\n')
    expect(gunzipSync(readFileSync(active + '.gz')).toString()).toBe('original\n')
    expect(maintainLogFiles(root, { now })).toEqual({ compressed: 0, deleted: 0 })
    expect(readFileSync(active, 'utf8')).toBe('original\nnew event\n')
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})
