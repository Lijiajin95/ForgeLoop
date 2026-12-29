import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pnpmLaunch } from '../../../scripts/ts/platform.js'
import { parseJsonRecord, recordFieldOf, stringFieldOf } from './support/runtime.js'

it('builds a candidate from fresh outputs without carrying retired modules into packaging', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fl-candidate-output-'))
  try {
    const manifest = parseJsonRecord(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    )
    const candidate = stringFieldOf(recordFieldOf(manifest, 'scripts'), 'candidate')
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'candidate-output',
        version: '1.0.0',
        scripts: { candidate, build: 'node build.cjs' },
      }),
    )
    writeFileSync(
      join(dir, 'build.cjs'),
      [
        "const { mkdirSync, writeFileSync } = require('node:fs')",
        "mkdirSync('lib/cli', { recursive: true })",
        "writeFileSync('lib/cli/pack.js', `require('node:fs').writeFileSync('packed',require('node:fs').readdirSync('lib').join(','))`)",
      ].join('\n'),
    )
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'lib/retired.js'), '')
    writeFileSync(join(dir, 'lib/retired.d.ts'), '')
    writeFileSync(join(dir, 'preserve.js'), '')
    const command = pnpmLaunch(['run', 'candidate'])
    execFileSync(command.file, command.args, { cwd: dir, stdio: 'pipe', timeout: 30000 })
    expect(readFileSync(join(dir, 'packed'), 'utf8')).toBe('cli')
    expect(existsSync(join(dir, 'preserve.js'))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
