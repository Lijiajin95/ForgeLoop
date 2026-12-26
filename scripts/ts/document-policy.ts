import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const entryFiles = new Set([
  'AGENTS.md',
  'CONTRIBUTING.md',
  'README.md',
  'packages/forgeloop/README.md',
  '.agents/skills/frontend-design/SKILL.md',
  '.agents/skills/frontend-design/LICENSE.txt',
])

export function documentViolations(paths: readonly string[]): string[] {
  const tracked = new Set(paths)
  const missing = Array.from(entryFiles).filter((path) => !tracked.has(path))
  const extra = paths.filter(
    (path) =>
      !entryFiles.has(path) &&
      (/^(?:docs|documentation)\//iu.test(path) ||
        /\.(?:md|mdx|markdown|rst|adoc|txt|html?|pdf|docx?|pptx?|png|jpe?g|gif|webp)$/iu.test(
          path,
        )),
  )
  return [...missing, ...extra]
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = execFileSync('git', ['ls-files', '--cached', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  const violations = documentViolations(files)
  if (violations.length > 0)
    throw new Error(
      '仓库文档与保留清单不一致，请将项目资料保存到 ForgeLoop 记录目录。\n' + violations.join('\n'),
    )
}
