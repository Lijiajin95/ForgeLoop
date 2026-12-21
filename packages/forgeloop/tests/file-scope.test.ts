import { describe, expect, it } from 'vitest'
import { outsideRequirementFiles, requirementAllowedFiles } from '../src/domain/file-scope.js'
import { changedFilesFromDiff } from '../src/domain/language.js'

const REQUIREMENT = [
  '在看门狗收口挂起请求时，把最后一次可观测进展时间写进收口说明',
  '允许修改的文件（仅限）：',
  '- packages/forgeloop/src/runtime/coordinator.ts',
  '- packages/forgeloop/tests/coordinator-stall.test.ts',
  '',
  '非目标：不改状态机、不改记录表结构。',
].join('\n')

describe('requirement file scope', () => {
  it('parses the allowed files list from the requirement text', () => {
    expect(requirementAllowedFiles(REQUIREMENT)).toEqual([
      'packages/forgeloop/src/runtime/coordinator.ts',
      'packages/forgeloop/tests/coordinator-stall.test.ts',
    ])
  })

  it('returns null when the requirement declares no file scope', () => {
    expect(requirementAllowedFiles('实现一个可验证的小功能')).toBeNull()
    expect(requirementAllowedFiles('允许修改的文件（仅限）：\n\n正文')).toBeNull()
  })

  it('rejects changed files outside the declared scope', () => {
    const allowed = requirementAllowedFiles(REQUIREMENT)
    expect(
      outsideRequirementFiles(allowed, ['packages/forgeloop/src/runtime/coordinator.ts']),
    ).toEqual([])
    expect(outsideRequirementFiles(allowed, ['packages/forgeloop/package.json'])).toEqual([
      'packages/forgeloop/package.json',
    ])
  })

  it('normalizes path separators and leading ./', () => {
    expect(outsideRequirementFiles(['docs/a.md'], ['./docs/a.md'])).toEqual([])
    expect(outsideRequirementFiles(['docs/a.md'], ['docs\\a.md'])).toEqual([])
  })

  it('supports directory prefixes ending with a slash', () => {
    expect(outsideRequirementFiles(['docs/'], ['docs/a.md', 'docs/b.md'])).toEqual([])
    expect(outsideRequirementFiles(['docs/'], ['src/a.ts'])).toEqual(['src/a.ts'])
  })

  it('does not constrain when the requirement declares no scope', () => {
    expect(outsideRequirementFiles(null, ['anything.ts'])).toEqual([])
  })

  it('counts both sides of a rename in changedFilesFromDiff', () => {
    const diff = [
      'diff --git a/packages/forgeloop/src/a.ts b/packages/forgeloop/src/b.ts',
      'similarity index 100%',
      'rename from packages/forgeloop/src/a.ts',
      'rename to packages/forgeloop/src/b.ts',
    ].join('\n')
    expect(changedFilesFromDiff(diff).sort()).toEqual([
      'packages/forgeloop/src/a.ts',
      'packages/forgeloop/src/b.ts',
    ])
  })

  it('counts a deleted file path from the diff header', () => {
    const diff = [
      'diff --git a/packages/forgeloop/src/gone.ts b/packages/forgeloop/src/gone.ts',
      'deleted file mode 100644',
      '--- a/packages/forgeloop/src/gone.ts',
      '+++ /dev/null',
    ].join('\n')
    expect(changedFilesFromDiff(diff)).toContain('packages/forgeloop/src/gone.ts')
  })
})
