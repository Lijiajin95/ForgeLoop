import { describe, expect, it } from 'vitest'
import {
  outsideRequirementFiles,
  requirementAllowedFiles,
  requirementFileScope,
} from '../src/domain/file-scope.js'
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

describe('requirement file scope declaration states', () => {
  it('treats a requirement without the header as undeclared', () => {
    expect(requirementFileScope('实现一个可验证的小功能').kind).toBe('undeclared')
    expect(requirementFileScope('提到允许修改的文件但没有清单的正文').kind).toBe('undeclared')
  })

  it('treats an empty declaration as invalid instead of unrestricted', () => {
    const scope = requirementFileScope('允许修改的文件（仅限）：\n\n正文')
    expect(scope.kind).toBe('invalid')
    if (scope.kind === 'invalid') expect(scope.reason).toContain('清单为空')
  })

  it('treats a malformed declaration as invalid', () => {
    const broken = requirementFileScope('允许修改的文件（仅限）：\n- src/a.ts\n这不是列表项')
    expect(broken.kind).toBe('invalid')
    const badPath = requirementFileScope('允许修改的文件（仅限）：\n- ../outside.ts')
    expect(badPath.kind).toBe('invalid')
    const glob = requirementFileScope('允许修改的文件（仅限）：\n- src/*.ts')
    expect(glob.kind).toBe('invalid')
    const absolute = requirementFileScope('允许修改的文件（仅限）：\n- /etc/passwd')
    expect(absolute.kind).toBe('invalid')
  })

  it('treats a damaged header as invalid', () => {
    const scope = requirementFileScope('允许修改的文件：\n- src/a.ts')
    expect(scope.kind).toBe('invalid')
  })

  it('treats conflicting duplicate declarations as invalid', () => {
    const conflicting = requirementFileScope(
      '允许修改的文件（仅限）：\n- src/a.ts\n\n补充说明\n\n允许修改的文件（仅限）：\n- src/b.ts',
    )
    expect(conflicting.kind).toBe('invalid')
    if (conflicting.kind === 'invalid') expect(conflicting.reason).toContain('冲突')
  })

  it('accepts identical duplicate declarations', () => {
    const same = requirementFileScope(
      '允许修改的文件（仅限）：\n- src/a.ts\n\n补充说明\n\n允许修改的文件（仅限）：\n- src/a.ts',
    )
    expect(same).toEqual({ kind: 'declared', files: ['src/a.ts'] })
  })

  it('keeps requirementAllowedFiles compatible: invalid declarations return null', () => {
    expect(requirementAllowedFiles('允许修改的文件（仅限）：\n\n正文')).toBeNull()
  })
})

describe('requirement file scope header variants and duplicate blocks', () => {
  it('accepts an English colon and a missing colon on the standard title', () => {
    expect(requirementFileScope('允许修改的文件（仅限）:\n- src/a.ts')).toEqual({
      kind: 'declared',
      files: ['src/a.ts'],
    })
    expect(requirementFileScope('允许修改的文件（仅限）\n- src/a.ts')).toEqual({
      kind: 'declared',
      files: ['src/a.ts'],
    })
  })

  it('still treats a damaged title with scope intent as invalid, not undeclared', () => {
    expect(requirementFileScope('允许修改的文件：\n- src/a.ts').kind).toBe('invalid')
    expect(requirementFileScope('允许修改的文件（仅限）如下：\n- src/a.ts').kind).toBe('invalid')
  })

  it('keeps ordinary prose that mentions the phrase undeclared', () => {
    expect(requirementFileScope('允许修改的文件由 owner 决定，见文档。').kind).toBe('undeclared')
  })

  it('compares duplicate declaration blocks as sets symmetrically', () => {
    const forward = requirementFileScope(
      '允许修改的文件（仅限）：\n- a\n- b\n- c\n\n说明\n\n允许修改的文件（仅限）：\n- a\n- a\n- b',
    )
    const reverse = requirementFileScope(
      '允许修改的文件（仅限）：\n- a\n- a\n- b\n\n说明\n\n允许修改的文件（仅限）：\n- a\n- b\n- c',
    )
    expect(forward.kind).toBe('invalid')
    expect(reverse.kind).toBe('invalid')
  })

  it('deduplicates repeated entries inside one block', () => {
    expect(requirementFileScope('允许修改的文件（仅限）：\n- a\n- a\n- b')).toEqual({
      kind: 'declared',
      files: ['a', 'b'],
    })
  })
})
