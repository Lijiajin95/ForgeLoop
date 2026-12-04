import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { inspectRuntimeIdentity } from '../src/runtime/deployment-inspect.js'

const dirs: string[] = []

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function installed(artifactSha256?: string): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-running-artifact-'))
  dirs.push(root)
  mkdirSync(join(root, 'lib/runtime'), { recursive: true })
  const index = 'export const index = 1\n'
  const service = 'export const service = 1\n'
  writeFileSync(join(root, 'lib/index.js'), index, 'utf8')
  writeFileSync(join(root, 'lib/runtime/service.js'), service, 'utf8')
  writeFileSync(
    join(root, 'runtime-identity.json'),
    JSON.stringify({
      kind: 'forgeloop-runtime-identity',
      version: '1.0.0',
      pid: process.pid,
      indexSha256: sha(index),
      serviceSha256: sha(service),
      ...(artifactSha256 !== undefined ? { artifactSha256 } : {}),
    }),
    'utf8',
  )
  return root
}

describe('实际运行包摘要核对', () => {
  it('运行身份记录的包摘要与候选包一致时通过', async () => {
    const root = installed('a'.repeat(64))
    const check = await inspectRuntimeIdentity(root, {
      packageVersion: '1.0.0',
      artifactSha256: 'a'.repeat(64),
    })
    expect(check?.ok).toBe(true)
  })

  it('运行身份记录的包摘要与候选包不一致时不通过', async () => {
    const root = installed('a'.repeat(64))
    const check = await inspectRuntimeIdentity(root, {
      packageVersion: '1.0.0',
      artifactSha256: 'b'.repeat(64),
    })
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('运行包摘要')
  })

  it('旧版运行身份没有包摘要时不伪造通过，也不阻断无摘要的旧包核对', async () => {
    const root = installed()
    const legacy = await inspectRuntimeIdentity(root, { packageVersion: '1.0.0' })
    expect(legacy?.ok).toBe(true)
    const expected = await inspectRuntimeIdentity(root, {
      packageVersion: '1.0.0',
      artifactSha256: 'b'.repeat(64),
    })
    expect(expected?.ok).toBe(false)
  })
})
