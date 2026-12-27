import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { designDocumentIntakeOf } from '../src/runtime/design-document-intake.js'
import type { OperationResult } from '../src/runtime/operation-result.js'
import { numberFieldOf, recordOf, requireValue, stringFieldOf } from './support/runtime.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
  }
})

const DOC = '# 输入边界\n\n第一版设计文档正文。'
const CHANGED_DOC = '# 输入边界\n\n第二版设计文档正文。'

function projectRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-input-'))
  roots.push(root)
  return root
}

function writeDoc(root: string, path: string, body: string): void {
  const target = join(root, ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, body, 'utf8')
}

function runtimeFor(root: string): ForgeLoopRuntime {
  return new ForgeLoopRuntime({
    ctx: {},
    config: resolveConfig(
      {
        project: 'testproj',
        projectPath: root,
        recordsRoot: join(root, '.forgeloop'),
        agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      },
      root,
    ),
    runner: {
      run() {
        return Promise.reject(new Error('设计文档受理测试不应调用分析代理'))
      },
    },
    now: () => new Date('2026-11-16T10:00:00.000Z'),
  })
}

function dataOf(result: OperationResult): Record<string, unknown> {
  if (!result.ok) throw new Error(result.message)
  return recordOf(result.data, '受理结果')
}

describe('设计文档受理输入边界', () => {
  it('并发创建同一文档时复用先落库的需求而不重复写入', () => {
    const root = projectRoot()
    const path = 'docs/product/race.md'
    writeDoc(root, path, DOC)
    const winner = runtimeFor(root)
    const loser = runtimeFor(root)
    winner.coordinatorOwner = false
    loser.coordinatorOwner = false
    try {
      const input = { path, by: 'owner', source: 'dsh-session:s1:m1', analyze: false }
      let winnerData: Record<string, unknown> | undefined
      const loserIntake = designDocumentIntakeOf(loser, () => {
        winnerData = dataOf(designDocumentIntakeOf(winner).intake(input))
        return loser.now()
      })

      const repeated = dataOf(loserIntake.intake(input))
      const first = requireValue(winnerData, '先落库的需求')
      expect(stringFieldOf(first, 'outcome')).toBe('created')
      expect(stringFieldOf(repeated, 'outcome')).toBe('duplicate')
      expect(stringFieldOf(repeated, 'reqId')).toBe(stringFieldOf(first, 'reqId'))
      expect(numberFieldOf(repeated, 'requirementVersion')).toBe(1)
      const reqId = stringFieldOf(first, 'reqId')
      expect(loser.repo.listRequirements('testproj')).toHaveLength(1)
      expect(loser.repo.versions(reqId)).toHaveLength(1)
      expect(loser.repo.documentsOf(reqId)).toHaveLength(1)
    } finally {
      loser.close()
      winner.close()
    }
  })

  it('同一交办键引用不同文档正文时原样抛出幂等冲突且不写入第二份快照', () => {
    const root = projectRoot()
    writeDoc(root, 'docs/product/first.md', DOC)
    writeDoc(root, 'docs/product/second.md', CHANGED_DOC)
    const runtime = runtimeFor(root)
    try {
      const intake = designDocumentIntakeOf(runtime)
      const source = 'dsh-session:s1:m1'
      const created = dataOf(
        intake.intake({
          path: 'docs/product/first.md',
          by: 'owner',
          source,
          clientKey: source,
          analyze: false,
        }),
      )
      const reqId = stringFieldOf(created, 'reqId')

      expect(() =>
        intake.intake({
          path: 'docs/product/second.md',
          by: 'owner',
          source,
          clientKey: source,
          analyze: false,
        }),
      ).toThrow(/客户端幂等键/)
      expect(runtime.repo.listRequirements('testproj').map((item) => item.reqId)).toEqual([reqId])
      expect(runtime.repo.documentsOf(reqId)).toHaveLength(1)
      expect(runtime.repo.latestDocumentByPath('testproj', 'docs/product/second.md')).toBeNull()
    } finally {
      runtime.close()
    }
  })
})
