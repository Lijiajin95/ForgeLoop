import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '../..')
const OXLINT = join(ROOT, 'node_modules', 'oxlint', 'bin', 'oxlint')
const CONFIG = join(ROOT, '.oxlintrc.json')
const CLIENT_TYPES = [
  join(ROOT, 'packages', 'forgeloop', 'src', 'client', 'types.d.ts'),
  join(ROOT, 'packages', 'forgeloop', 'src', 'client', 'reliability-contract.d.ts'),
]

interface Invocation {
  readonly tsconfig: string
  readonly paths: readonly string[]
  readonly ignorePatterns?: readonly string[]
}

const invocations: readonly Invocation[] = [
  {
    tsconfig: 'packages/forgeloop/tsconfig.json',
    paths: ['packages/forgeloop/src'],
    ignorePatterns: ['packages/forgeloop/src/client/**'],
  },
  {
    tsconfig: 'tsconfig.tests.json',
    paths: [
      'packages/forgeloop/tests',
      'packages/forgeloop/scripts',
      'scripts/ts',
      ...CLIENT_TYPES,
    ],
  },
  {
    tsconfig: 'packages/forgeloop/tsconfig.client.json',
    paths: ['packages/forgeloop/src/client', ...CLIENT_TYPES],
  },
]

for (const invocation of invocations) {
  const ignoreArgs = (invocation.ignorePatterns ?? []).map(
    (pattern) => `--ignore-pattern=${pattern}`,
  )
  const result = spawnSync(
    process.execPath,
    [
      OXLINT,
      `--config=${CONFIG}`,
      `--tsconfig=${join(ROOT, invocation.tsconfig)}`,
      '--type-aware',
      '--deny-warnings',
      ...ignoreArgs,
      ...invocation.paths,
    ],
    { cwd: ROOT, stdio: 'inherit' },
  )
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
