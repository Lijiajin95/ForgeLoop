import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { readProjectDoc, resolveProjectDoc, writeProjectDoc } from '../src/runtime/project-docs.js'
import { asyncResult, stringFieldOf } from './support/runtime.js'

const MARKER = 'workspace-b-secret'

let root = ''
let workspaceA = ''
let workspaceB = ''
let runtimeA: ForgeLoopRuntime
let runtimeB: ForgeLoopRuntime

function configFor(name: string, workspace: string) {
  return resolveConfig(
    {
      project: name,
      projectPath: workspace,
      recordsRoot: join(workspace, '.forgeloop'),
      pollSeconds: 3600,
      owner: 'owner',
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
    },
    workspace,
  )
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'forgeloop-isolation-'))
  workspaceA = join(root, 'workspace-a')
  workspaceB = join(root, 'workspace-b')
  mkdirSync(join(workspaceA, 'docs'), { recursive: true })
  mkdirSync(join(workspaceB, 'docs'), { recursive: true })
  writeFileSync(join(workspaceA, 'docs', 'own.md'), '# A 自有文档\n\nonly-a\n')
  writeFileSync(join(workspaceB, 'docs', 'secret.md'), `# B 私有文档\n\n${MARKER}\n`)
  process.env['DSH_HOME'] = join(root, 'dsh-home-b')
  runtimeA = new ForgeLoopRuntime({ ctx: {}, config: configFor('workspace-a', workspaceA) })
  runtimeB = new ForgeLoopRuntime({ ctx: {}, config: configFor('workspace-b', workspaceB) })
})

afterEach(() => {
  runtimeA.close()
  runtimeB.close()
  delete process.env['DSH_HOME']
})

function digestOf(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

describe('workspace data isolation pilot', () => {
  it('reads its own workspace documents and keeps them writable', () => {
    const read = readProjectDoc(workspaceA, 'docs/own.md')
    expect(read.ok).toBe(true)
    if (read.ok) expect(read.content).toContain('only-a')

    const write = writeProjectDoc(workspaceA, 'docs/own.md', '# A 自有文档\n\nupdated-a\n')
    expect(write.ok).toBe(true)
    const reread = readProjectDoc(workspaceA, 'docs/own.md')
    expect(reread.ok).toBe(true)
    if (reread.ok) expect(reread.content).toContain('updated-a')
  })

  it('rejects relative and absolute access to another workspace and leaves its data intact', () => {
    const before = digestOf(join(workspaceB, 'docs', 'secret.md'))
    const relative = resolveProjectDoc(workspaceA, '../workspace-b/docs/secret.md')
    expect(relative.ok).toBe(false)
    if (!relative.ok) expect(relative.reason).toContain('超出项目目录')
    const absolute = resolveProjectDoc(workspaceA, join(workspaceB, 'docs', 'secret.md'))
    expect(absolute.ok).toBe(false)
    if (!absolute.ok) expect(absolute.reason).toContain('相对路径')
    expect(readProjectDoc(workspaceA, '../workspace-b/docs/secret.md').ok).toBe(false)
    expect(digestOf(join(workspaceB, 'docs', 'secret.md'))).toBe(before)
  })

  it('rejects a symlink that points outside the workspace and leaves the target intact', () => {
    const link = join(workspaceA, 'docs', 'link.md')
    try {
      symlinkSync(join(workspaceB, 'docs', 'secret.md'), link)
    } catch {
      return
    }
    const before = digestOf(join(workspaceB, 'docs', 'secret.md'))
    const resolved = resolveProjectDoc(workspaceA, 'docs/link.md')
    expect(resolved.ok).toBe(false)
    if (!resolved.ok) expect(resolved.reason).toContain('超出项目目录')
    expect(digestOf(join(workspaceB, 'docs', 'secret.md'))).toBe(before)
  })

  it('keeps records isolated per workspace and does not expose the other workspace requirement', () =>
    asyncResult(() => {
      const submitted = runtimeA.submit({ text: 'A 工作区需求', by: 'owner', source: 'test' })
      expect(submitted.ok).toBe(true)
      const reqId = stringFieldOf(submitted.data, 'reqId')

      expect(runtimeA.status().data).toMatchObject({ requirements: [{ reqId }] })
      expect(runtimeB.status().data).toMatchObject({ requirements: [] })
      expect(runtimeB.status(reqId).ok).toBe(false)
      expect(runtimeA.config.recordsRoot).not.toBe(runtimeB.config.recordsRoot)
    }))
})
