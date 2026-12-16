const CREDENTIAL_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|TOKEN|SECRET|KEY)$/u
const TEST_PREFIX = 'FORGELOOP_TEST_'
const DESIGNATED_KEY_ENVS = new Set(['OPENCODE_GO_API_KEY'])

export function isSafeModelCredentialEnvName(name: string): boolean {
  if (!CREDENTIAL_NAME.test(name)) return false
  if (DESIGNATED_KEY_ENVS.has(name)) return true
  return name.startsWith(TEST_PREFIX)
}

export function explicitModelCredentials(
  names: readonly string[],
  env: NodeJS.ProcessEnv,
): Record<string, string> {
  const values: Record<string, string> = {}
  for (const name of names) {
    if (!isSafeModelCredentialEnvName(name)) {
      throw new Error('模型补丁拒绝不安全的测试凭据环境变量：FORGELOOP_TEST_MODEL_KEY_ENV')
    }
    const value = env[name]?.trim()
    if (value === undefined || value === '') {
      throw new Error(`模型补丁测试凭据缺少非空值：${name}（FORGELOOP_TEST_MODEL_KEY_ENV）`)
    }
    if (/[\u0000\r\n]/u.test(value)) {
      throw new Error('模型补丁测试凭据值包含不安全控制字符（FORGELOOP_TEST_MODEL_KEY_ENV）')
    }
    values[name] = value
  }
  return values
}
