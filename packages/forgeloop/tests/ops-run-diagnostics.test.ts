import { describe, expect, it } from 'vitest'
import { runCommand } from '../../../scripts/ts/support/run-command.ts'

const STDOUT_MARKER = 'run-command-stdout-marker'
const STDERR_MARKER = 'run-command-stderr-marker'

function failingCommand(): string[] {
  return [
    '-e',
    `process.stdout.write(${JSON.stringify(STDOUT_MARKER)}); process.stderr.write(${JSON.stringify(STDERR_MARKER)}); process.exit(3)`,
  ]
}

describe('runCommand 失败诊断', () => {
  it('失败时错误消息包含退出码、命令、stdout 与 stderr', () => {
    let caught: unknown
    try {
      runCommand(process.execPath, failingCommand(), { cwd: process.cwd() })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    const message = caught instanceof Error ? caught.message : String(caught)
    expect(message).toContain('exit=3')
    expect(message).toContain(process.execPath)
    expect(message).toContain(STDOUT_MARKER)
    expect(message).toContain(STDERR_MARKER)
  })

  it('成功命令不抛错', () => {
    expect(() =>
      runCommand(process.execPath, ['-e', 'process.stdout.write("ok")'], { cwd: process.cwd() }),
    ).not.toThrow()
  })
})
