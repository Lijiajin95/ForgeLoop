import { copyFileSync, chmodSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CREDENTIALS_FILE = '.credentials.yaml'

export interface CredentialSeedResult {
  readonly copied: boolean
  readonly source: string
  readonly reason: string
}

/**
 * 隔离验证要复现正式环境的模型接入，但隔离 DSH_HOME 不会自动继承认证。
 * 这里把正式凭据只读复制一份给隔离 home：隔离实例自行读写它的副本，
 * 正式凭据库不参与隔离运行；已有副本时不覆盖，避免覆盖隔离期间产生的改动。
 */
export function seedCredentialsInto(input: {
  readonly home: string
  readonly env?: NodeJS.ProcessEnv
}): CredentialSeedResult {
  const source = credentialsSourcePath(input.env)
  if (!existsSync(source)) return { copied: false, source, reason: '正式凭据文件不存在' }
  const target = join(input.home, CREDENTIALS_FILE)
  if (existsSync(target)) return { copied: false, source, reason: '隔离 home 已有凭据副本' }
  copyFileSync(source, target)
  chmodSync(target, 0o600)
  return { copied: true, source, reason: '已复制正式凭据副本' }
}

export function credentialsSourcePath(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = (env['FORGELOOP_VERIFICATION_CREDENTIALS'] ?? '').trim()
  if (explicit !== '') return explicit
  return join(realDshHome(env), CREDENTIALS_FILE)
}

export function realDshHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = (env['DSH_HOME'] ?? '').trim()
  return configured === '' ? join(homedir(), '.dsh') : configured
}

/**
 * 成功路径的模型认证来源：环境里导出的密钥，或正式 DSH 的凭据副本。
 * 两者都没有时隔离实例无法认证，调用方应报告环境未就绪。
 */
export function credentialSourceAvailable(
  env: NodeJS.ProcessEnv,
  keyEnvs: readonly string[],
): boolean {
  if (keyEnvs.some((name) => (env[name] ?? '').trim() !== '')) return true
  return existsSync(credentialsSourcePath(env))
}
