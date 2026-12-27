import { describe, expect, it, afterEach } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import {
  credentialSourceAvailable,
  credentialsSourcePath,
  realDshHome,
  seedCredentialsInto,
} from '../src/runtime/credentials-seed.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, maxRetries: 10, retryDelay: 50, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-cred-'))
  roots.push(root)
  return root
}

describe('credentials seeding for isolated verification', () => {
  it('把正式凭据复制到隔离 home，权限收紧', () => {
    const root = tempRoot()
    const realHome = join(root, 'real')
    mkdirSync(realHome, { recursive: true })
    writeFileSync(join(realHome, '.credentials.yaml'), 'token: secret\n')
    const isolated = join(root, 'isolated')
    mkdirSync(isolated, { recursive: true })

    const result = seedCredentialsInto({ home: isolated, env: { DSH_HOME: realHome } })
    expect(result.copied).toBe(true)
    expect(readFileSync(join(isolated, '.credentials.yaml'), 'utf8')).toBe('token: secret\n')
    // Windows 的 chmod 只切换只读位，POSIX 权限位断言仅在类 Unix 平台成立。
    if (process.platform !== 'win32') {
      expect(statSync(join(isolated, '.credentials.yaml')).mode & 0o777).toBe(0o600)
    }
  })

  it('隔离 home 已有副本时不覆盖', () => {
    const root = tempRoot()
    const realHome = join(root, 'real')
    mkdirSync(realHome, { recursive: true })
    writeFileSync(join(realHome, '.credentials.yaml'), 'token: real\n')
    const isolated = join(root, 'isolated')
    mkdirSync(isolated, { recursive: true })
    writeFileSync(join(isolated, '.credentials.yaml'), 'token: isolated\n')

    const result = seedCredentialsInto({ home: isolated, env: { DSH_HOME: realHome } })
    expect(result.copied).toBe(false)
    expect(result.reason).toContain('已有')
    expect(result.source).toBe(join(realHome, '.credentials.yaml'))
    expect(readFileSync(join(isolated, '.credentials.yaml'), 'utf8')).toBe('token: isolated\n')
    expect(readFileSync(join(realHome, '.credentials.yaml'), 'utf8')).toBe('token: real\n')
  })

  it('正式凭据不存在时不复制，并指出原因', () => {
    const root = tempRoot()
    const isolated = join(root, 'isolated')
    mkdirSync(isolated, { recursive: true })
    const realHome = join(root, 'missing')
    const result = seedCredentialsInto({ home: isolated, env: { DSH_HOME: realHome } })
    expect(result.copied).toBe(false)
    expect(result.source).toBe(join(realHome, '.credentials.yaml'))
    expect(result.reason).toContain('不存在')
    expect(existsSync(join(isolated, '.credentials.yaml'))).toBe(false)
  })

  it('显式指定挂载凭据缺失时同样不复制并指出原因', () => {
    const root = tempRoot()
    const isolated = join(root, 'isolated')
    mkdirSync(isolated, { recursive: true })
    const missing = join(root, 'no-mount', 'credentials.yaml')

    const result = seedCredentialsInto({
      home: isolated,
      env: { FORGELOOP_VERIFICATION_CREDENTIALS: missing },
    })
    expect(result.copied).toBe(false)
    expect(result.source).toBe(missing)
    expect(result.reason).toContain('不存在')
    expect(existsSync(join(isolated, '.credentials.yaml'))).toBe(false)
  })

  it('认证来源判定：环境密钥或正式凭据副本任一可用即成立', () => {
    const root = tempRoot()
    const realHome = join(root, 'real')
    mkdirSync(realHome, { recursive: true })
    writeFileSync(join(realHome, '.credentials.yaml'), 'token: secret\n')
    const env = { DSH_HOME: realHome }

    expect(credentialSourceAvailable(env, ['SOME_KEY'])).toBe(true)
    expect(credentialSourceAvailable({ ...env, SOME_KEY: 'value' }, ['SOME_KEY'])).toBe(true)
    expect(credentialsSourcePath(env)).toBe(join(realHome, '.credentials.yaml'))

    const emptyRoot = tempRoot()
    expect(credentialSourceAvailable({ DSH_HOME: join(emptyRoot, 'none') }, ['SOME_KEY'])).toBe(
      false,
    )
  })

  it('容器内可用 FORGELOOP_VERIFICATION_CREDENTIALS 指定挂载进来的凭据文件', () => {
    const root = tempRoot()
    const mounted = join(root, 'mounted-credentials.yaml')
    writeFileSync(mounted, 'token: mounted\n')
    const isolated = join(root, 'isolated')
    mkdirSync(isolated, { recursive: true })

    const env = { FORGELOOP_VERIFICATION_CREDENTIALS: mounted }
    expect(credentialsSourcePath(env)).toBe(mounted)
    expect(credentialSourceAvailable(env, ['SOME_KEY'])).toBe(true)

    const result = seedCredentialsInto({ home: isolated, env })
    expect(result.copied).toBe(true)
    expect(readFileSync(join(isolated, '.credentials.yaml'), 'utf8')).toBe('token: mounted\n')
  })
})

it('uses the account home only when an isolated DSH home is absent or blank', () => {
  const fallback = join(homedir(), '.dsh')
  expect(realDshHome({})).toBe(fallback)
  expect(realDshHome({ DSH_HOME: '    ' })).toBe(fallback)
  expect(realDshHome({ DSH_HOME: '  profile-1  ' })).toBe('profile-1')
})
