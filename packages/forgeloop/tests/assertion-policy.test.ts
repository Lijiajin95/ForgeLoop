import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../../..')
const SRC = resolve(ROOT, 'packages/forgeloop/src')
const OXLINT = join(ROOT, 'node_modules/oxlint/bin/oxlint')

function lintFile(relative: string): { status: number | null; output: string } {
  const result = spawnSync(
    process.execPath,
    [
      OXLINT,
      `--config=${join(ROOT, '.oxlintrc.json')}`,
      `--tsconfig=${join(ROOT, 'packages/forgeloop/tsconfig.json')}`,
      '--type-aware',
      '--deny-warnings',
      relative,
    ],
    { cwd: ROOT, encoding: 'utf8', timeout: 60_000 },
  )
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

function probe(directory: string, body: string): { status: number | null; output: string } {
  const relative = `packages/forgeloop/src/${directory}/__assertion_probe_${randomUUID()}.ts`
  const file = join(SRC, relative.slice('packages/forgeloop/src/'.length))
  try {
    writeFileSync(file, body)
    return lintFile(relative)
  } finally {
    rmSync(file, { force: true })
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
