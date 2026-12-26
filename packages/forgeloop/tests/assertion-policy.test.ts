import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../../..')
const OXLINT = join(ROOT, 'node_modules/oxlint/bin/oxlint')

function lintFile(root: string, relative: string): { status: number | null; output: string } {
  const result = spawnSync(
    process.execPath,
    [
      OXLINT,
      `--config=${join(root, '.oxlintrc.json')}`,
      `--tsconfig=${join(root, 'packages/forgeloop/tsconfig.json')}`,
      '--type-aware',
      '--deny-warnings',
      relative,
    ],
    { cwd: root, encoding: 'utf8', timeout: 60_000 },
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

function probe(directory: string, body: string): { status: number | null; output: string } {
  const root = mkdtempSync(join(ROOT, '.assertion-policy-'))
  const relative = 'packages/forgeloop/src/' + directory + '/probe.ts'
  try {
    mkdirSync(join(root, 'packages/forgeloop/src', directory), { recursive: true })
    for (const name of ['.oxlintrc.json', 'packages/forgeloop/tsconfig.json'])
      copyFileSync(join(ROOT, name), join(root, name))
    writeFileSync(join(root, relative), body)
    return lintFile(root, relative)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('type assertion policy', () => {
  for (const directory of ['domain', 'records']) {
    it(`blocks plain \`as\` and \`as any\` in ${directory}`, () => {
      const { status, output } = probe(
        directory,
        [
          "export const plain = JSON.parse('{}') as { value: string }",
          'export const anyValue = {} as any',
        ].join('\n'),
      )
      expect(status).not.toBe(0)
      expect(output).toContain('consistent-type-assertions')
      expect(output).toContain('no-explicit-any')
    })
  }

  it('allows `as const` in business code', () => {
    const { status, output } = probe('domain', "export const literal = { value: 'x' } as const\n")
    expect(status, output).toBe(0)
  })
})
