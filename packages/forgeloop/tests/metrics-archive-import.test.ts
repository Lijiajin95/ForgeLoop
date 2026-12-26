import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, copyFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'

it('retains runs, repairs interrupted manifests and rejects conflicting identities', () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-import-'))
  try {
    const script = 'scripts/ts/metrics-archive-import.ts'
    for (const file of [
      script,
      'packages/forgeloop/src/domain/delivery-archive.ts',
      'packages/forgeloop/src/domain/fault-injection.ts',
      'packages/forgeloop/src/domain/order-statistics.ts',
    ]) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      copyFileSync(resolve(import.meta.dirname, '../../..', file), join(dir, file))
    }
    const ledger = join(dir, 'reports/test-metrics/ledger')
    const target = join(ledger, 'real-delivery-ledger.json')
    const manifest = join(ledger, 'import-manifest.json')
    const ingest = (run: string, main = 'abc') => {
      const input = join(dir, 'input.json')
      writeFileSync(input, JSON.stringify({ runs: [{ run, main, outcome: 'fail', exitCode: 1 }] }))
      execFileSync(process.execPath, [join(dir, script), '--kind', 'delivery', '--from', input], {
        stdio: 'pipe',
      })
    }
    ingest('one')
    ingest('two')
    const content = readFileSync(target, 'utf8')
    expect(JSON.parse(content)).toMatchObject({ runs: [{ run: 'one' }, { run: 'two' }] })
    rmSync(manifest)
    ingest('two')
    expect(readFileSync(manifest, 'utf8')).toContain('real-delivery-ledger.json')
    expect(() => ingest('one', 'different')).toThrow()
    expect(readFileSync(target, 'utf8')).toBe(content)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('indexes interrupted self runs once without inferring business success', () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-index-'))
  try {
    const script = 'scripts/ts/metrics-archive-import.ts'
    for (const file of [
      script,
      'packages/forgeloop/src/domain/delivery-archive.ts',
      'packages/forgeloop/src/domain/fault-injection.ts',
      'packages/forgeloop/src/domain/order-statistics.ts',
    ]) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      copyFileSync(resolve(import.meta.dirname, '../../..', file), join(dir, file))
    }
    const run = 'forgeloop-verify-12345678-1111-2222-3333-111111111111'
    const path = join(dir, 'reports/docker-verification', run)
    mkdirSync(path, { recursive: true })
    writeFileSync(
      join(path, 'container.json'),
      JSON.stringify({
        run,
        target: 'real-self-e2e',
        exitCode: 143,
        identity: { sourceSha256: 'a'.repeat(64) },
      }),
    )
    for (let index = 0; index < 2; index++)
      execFileSync(process.execPath, [join(dir, script), '--scan'])
    const content = readFileSync(
      join(dir, 'reports/test-metrics/ledger/container-runs.json'),
      'utf8',
    )
    expect(JSON.parse(content)).toMatchObject({
      runs: [{ run, exitCode: 143, sourceSha256: 'a'.repeat(64) }],
    })
    expect(content).not.toContain('"outcome":"pass"')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
