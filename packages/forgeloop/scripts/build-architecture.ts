import { createHash } from 'node:crypto'
import { copyFileSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ts from 'typescript'

const entry = new URL('../../../scripts/ts/architecture-commits.ts', import.meta.url)
const checker = new URL('./support/architecture.ts', entry)
const measurements = new URL('./support/architecture-measurements.ts', entry)
const checkerSha256 = createHash('sha256')
  .update(ts.version + '\n')
  .update(readFileSync(checker))
  .digest('hex')
const measurementSha256 = createHash('sha256')
  .update(readFileSync(entry))
  .update(
    readFileSync(
      new URL('../../packages/forgeloop/src/domain/architecture-declarations.ts', entry),
    ),
  )
  .update(
    readFileSync(
      new URL('../../packages/forgeloop/src/domain/architecture-reachability.ts', entry),
    ),
  )
  .update(readFileSync(measurements))
  .update(readFileSync(new URL('./support/architecture-source-facts.ts', entry)))
  .update(readFileSync(new URL('./support/architecture-declared-observations.ts', entry)))
  .update(readFileSync(new URL('./support/architecture-observed-source.ts', entry)))
  .digest('hex')

const compiler = new URL(import.meta.resolve('typescript'))
const compilerFile = './architecture-typescript.cjs'
const outdir = 'lib/cli'
await build({
  entryPoints: {
    'architecture-evaluator': fileURLToPath(entry),
    'architecture-compare': fileURLToPath(new URL('./architecture-compare.ts', entry)),
    'architecture-p1': fileURLToPath(new URL('./architecture-p1.ts', entry)),
  },
  outdir,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node26',
  alias: { typescript: compilerFile },
  external: [compilerFile],
  define: {
    __forgeloopCheckerSha256: JSON.stringify(checkerSha256),
    __forgeloopMeasurementSha256: JSON.stringify(measurementSha256),
  },
  legalComments: 'eof',
  logLevel: 'info',
})
copyFileSync(compiler, `${outdir}/${compilerFile}`)
for (const file of ['LICENSE.txt', 'ThirdPartyNoticeText.txt']) {
  copyFileSync(new URL('../' + file, compiler), `${outdir}/typescript-${file}`)
}
await import(pathToFileURL(`${outdir}/architecture-evaluator.js`).href)
