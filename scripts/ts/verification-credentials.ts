import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function selectedCredentials(names: readonly string[], env: NodeJS.ProcessEnv) {
  const refs: Record<string, string> = {}
  for (const name of names) {
    if (
      !/^(?:(?:QWEN_TOKEN_PLAN_CN|OPENCODE_GO|DEEPSEEK)_API_KEY|FORGELOOP_TEST_[A-Z0-9_]+_API_KEY)$/u.test(
        name,
      )
    )
      throw new Error('FORGELOOP_TEST_MODEL_KEY_ENV 拒绝非测试密钥变量')
    const value = env[name]?.trim()
    if (value === undefined || value === '' || /[\r\n\u0000]/u.test(value))
      throw new Error('FORGELOOP_TEST_MODEL_KEY_ENV 缺少有效的显式测试密钥')
    refs[name] = value
  }
  return refs
}

export function writeVerificationCredentials(
  dir: string,
  names: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  const path = join(dir, '.credentials.yaml')
  const refs = selectedCredentials(names, env)
  writeFileSync(path, JSON.stringify({ version: 1, records: {}, refs }), {
    flag: 'wx',
    mode: 0o600,
  })
  return path
}
