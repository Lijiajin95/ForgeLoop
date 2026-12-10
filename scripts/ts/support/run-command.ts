import { execFileSync } from 'node:child_process'
import { launch } from '../platform.ts'
import { isRecord } from './runtime.ts'

export interface RunCommandOptions {
  readonly cwd?: string
  readonly env?: NodeJS.ProcessEnv
}

const MAX_OUTPUT_CHARS = 2000

function summary(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return '（空）'
  return text.length <= MAX_OUTPUT_CHARS
    ? text
    : `…（仅保留末尾 ${MAX_OUTPUT_CHARS} 字符）\n${text.slice(-MAX_OUTPUT_CHARS)}`
}

function failureFields(error: unknown): Record<string, unknown> {
  return isRecord(error) ? error : {}
}

export function runCommand(
  file: string,
  args: readonly string[],
  options: RunCommandOptions = {},
): void {
  const launched = launch(file, [...args])
  try {
    execFileSync(launched.file, [...launched.args], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 300_000,
      maxBuffer: 8 * 1024 * 1024,
      ...(launched.spawnOptions ?? {}),
    })
  } catch (error) {
    const fields = failureFields(error)
    const status = typeof fields['status'] === 'number' ? String(fields['status']) : 'null'
    const signal = typeof fields['signal'] === 'string' ? `，signal=${fields['signal']}` : ''
    throw new Error(
      `命令失败（exit=${status}${signal}）：${launched.file} ${launched.args.join(' ')}\nstdout:\n${summary(fields['stdout'])}\nstderr:\n${summary(fields['stderr'])}`,
      { cause: error },
    )
  }
}
