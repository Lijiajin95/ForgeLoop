/**
 * 付费模型验收前的无密钥网络预检：只在真实验收镜像、真实隔离网络与真实模型代理下
 * 验证解析、隧道、TLS 证书、域名白名单、代理鉴权和直连封锁，不发起任何模型推理。
 */
import { lookup } from 'node:dns/promises'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join, resolve } from 'node:path'
import { connect as tlsConnect } from 'node:tls'
import type { Duplex } from 'node:stream'
import { parsePinnedUpstreams } from './verification-model-egress.ts'

const ROOT = resolve(import.meta.dirname, '../..')
const CONNECT_TIMEOUT_MS = 35_000
const TLS_TIMEOUT_MS = 10_000
const DIRECT_TIMEOUT_MS = 3_000

export type PreflightKind =
  | 'ok'
  | 'invalid_configuration'
  | 'dns_resolution_failed'
  | 'proxy_unreachable'
  | 'proxy_auth_failed'
  | 'proxy_auth_bypass'
  | 'proxy_target_rejected'
  | 'proxy_whitelist_open'
  | 'upstream_timeout'
  | 'upstream_unreachable'
  | 'upstream_closed'
  | 'tls_handshake_failed'
  | 'tls_certificate_failed'
  | 'direct_egress_open'
  | 'isolation_violated'

export interface PreflightCheck {
  readonly id: string
  readonly ok: boolean
  readonly kind: PreflightKind
  readonly detail?: string
}

export interface PreflightReport {
  readonly mode: 'model-preflight'
  readonly ok: boolean
  readonly checks: readonly PreflightCheck[]
}

export interface ProxyAuthority {
  readonly host: string
  readonly port: number
  readonly authorization: string
}

const HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u
const CONTAINER_HOST = /^[a-z0-9][a-z0-9._-]{0,252}$/u
const DETAIL = /^[A-Za-z0-9_,.-]{1,80}$/u

export function proxyAuthority(raw: string | undefined): ProxyAuthority | undefined {
  if (raw === undefined || raw === '') return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:') return undefined
  const port = url.port === '' ? 80 : Number(url.port)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) return undefined
  const host = url.hostname.replace(/^\[|\]$/gu, '')
  if (!CONTAINER_HOST.test(host)) return undefined
  let username: string
  let password: string
  try {
    username = decodeURIComponent(url.username)
    password = decodeURIComponent(url.password)
  } catch {
    return undefined
  }
  if (username === '' || password === '') return undefined
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  return { host, port, authorization }
}

export function modelHostsOf(raw: string | undefined): readonly string[] {
  const hosts = (raw ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== '')
  return [...new Set(hosts)].filter((host) => HOSTNAME.test(host))
}

export function sanitizedDetail(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return DETAIL.test(value) ? value : 'error'
}

const CERTIFICATE_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REVOKED',
  'CERT_CHAIN_TOO_LONG',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED',
  'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
])

export function classifyTlsFailure(code: string | undefined, message: string): PreflightKind {
  const text = `${code ?? ''} ${message}`
  if (code !== undefined && CERTIFICATE_CODES.has(code)) return 'tls_certificate_failed'
  if (/certificate|cert_|self.signed|altname|unknown ca/i.test(text))
    return 'tls_certificate_failed'
  if (/ECONNRESET|EPIPE|other side closed|socket hang up/i.test(text)) return 'upstream_closed'
  if (/ETIMEDOUT|timed? ?out/i.test(text)) return 'upstream_timeout'
  return 'tls_handshake_failed'
}

export function preflightSummary(checks: readonly PreflightCheck[]): PreflightReport {
  return { mode: 'model-preflight', ok: checks.every((check) => check.ok), checks }
}

interface TunnelOutcome {
  readonly status: number
  readonly socket?: Duplex
  readonly code?: string
}

function tunnel(authority: ProxyAuthority, target: string): Promise<TunnelOutcome> {
  return new Promise((done) => {
    const socket = connect({ host: authority.host, port: authority.port })
    let settled = false
    let buffer = Buffer.alloc(0)
    const finish = (outcome: TunnelOutcome) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      done(outcome)
    }
    const deadline = setTimeout(() => {
      socket.destroy()
      finish({ status: 0, code: 'ETIMEDOUT' })
    }, CONNECT_TIMEOUT_MS)
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      const headerEnd = buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) return
      socket.removeListener('data', onData)
      socket.pause()
      const statusLine = buffer.subarray(0, buffer.indexOf('\r\n')).toString('latin1')
      const status = Number(/^HTTP\/1\.[01] (\d{3})/u.exec(statusLine)?.[1] ?? 0)
      if (status !== 200) {
        socket.destroy()
        finish({ status })
        return
      }
      finish({ status, socket })
    }
    socket.once('connect', () => {
      socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${authority.authorization}\r\n\r\n`,
      )
    })
    socket.on('data', onData)
    socket.once('error', (error) => {
      const code = errorCode(error)
      finish(code === undefined ? { status: -1 } : { status: -1, code })
    })
    socket.once('close', () => {
      finish({ status: -1, code: 'ECONNRESET' })
    })
  })
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (typeof code === 'string' && code !== '') return code
  }
  return undefined
}

export function tunnelFailure(outcome: {
  readonly status: number
  readonly code?: string
}): PreflightCheck['kind'] {
  if (outcome.code === 'ETIMEDOUT') return 'upstream_timeout'
  if (outcome.status === 407) return 'proxy_auth_failed'
  if (outcome.status === 403) return 'proxy_target_rejected'
  if (outcome.status === 502) return 'upstream_unreachable'
  if (outcome.status === 0 || outcome.status === -1) return 'proxy_unreachable'
  if (outcome.status >= 500) return 'upstream_closed'
  return 'proxy_unreachable'
}

function tlsOver(socket: Duplex, host: string): Promise<PreflightCheck['kind']> {
  return new Promise((done) => {
    let settled = false
    const finish = (kind: PreflightCheck['kind']) => {
      if (settled) return
      settled = true
      done(kind)
    }
    const secured = tlsConnect({ socket, servername: host, rejectUnauthorized: true })
    socket.resume()
    const deadline = setTimeout(() => {
      secured.destroy()
      finish('upstream_timeout')
    }, TLS_TIMEOUT_MS)
    secured.once('secureConnect', () => {
      clearTimeout(deadline)
      secured.destroy()
      finish('ok')
    })
    secured.once('close', () => {
      clearTimeout(deadline)
      finish('upstream_closed')
    })
    secured.once('error', (error: Error) => {
      clearTimeout(deadline)
      finish(classifyTlsFailure(errorCode(error), error.message))
    })
  })
}

function tcpReachable(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((done) => {
    let settled = false
    const finish = (reachable: boolean) => {
      if (settled) return
      settled = true
      done(reachable)
    }
    const socket = connect({ host, port })
    const deadline = setTimeout(() => {
      socket.destroy()
      finish(false)
    }, timeoutMs)
    socket.once('connect', () => {
      clearTimeout(deadline)
      socket.destroy()
      finish(true)
    })
    socket.once('error', () => {
      clearTimeout(deadline)
      finish(false)
    })
  })
}

function isolationChecks(): PreflightCheck[] {
  const home = process.env['HOME'] ?? ''
  const violations: string[] = []
  if (process.getuid?.() === 0) violations.push('root')
  if (process.env['DOCKER_HOST'] !== undefined) violations.push('docker-host')
  if (process.env['FORGELOOP_VERIFICATION_CREDENTIALS'] !== undefined)
    violations.push('credentials-mount')
  const forbidden = [
    '/var/run/docker.sock',
    '/run/docker.sock',
    '/Users',
    '/home/node/.dsh/profiles',
  ].filter((path) => existsSync(path))
  violations.push(...forbidden)
  if (home !== '/home/node') violations.push('home')
  return violations.length === 0
    ? [check('isolation', true, 'ok')]
    : [check('isolation', false, 'isolation_violated', violations.join(','))]
}

function check(id: string, ok: boolean, kind: PreflightKind, detail?: string): PreflightCheck {
  const safe = sanitizedDetail(detail)
  return { id, ok, kind, ...(safe === undefined ? {} : { detail: safe }) }
}

async function resolutionCheck(authority: ProxyAuthority): Promise<PreflightCheck> {
  try {
    await lookup(authority.host)
    return check('proxy_resolution', true, 'ok')
  } catch (error) {
    return check('proxy_resolution', false, 'dns_resolution_failed', errorCode(error))
  }
}

async function hostChecks(
  authority: ProxyAuthority,
  host: string,
): Promise<readonly PreflightCheck[]> {
  const outcome = await tunnel(authority, `${host}:443`)
  if (outcome.status !== 200) {
    return [check(`tunnel:${host}`, false, tunnelFailure(outcome), outcome.code)]
  }
  const tunneled = check(`tunnel:${host}`, true, 'ok')
  if (outcome.socket === undefined) {
    return [tunneled, check(`tls:${host}`, false, 'tls_handshake_failed')]
  }
  const kind = await tlsOver(outcome.socket, host)
  if (kind !== 'ok') outcome.socket.destroy()
  return [tunneled, check(`tls:${host}`, kind === 'ok', kind)]
}

async function whitelistCheck(authority: ProxyAuthority): Promise<PreflightCheck> {
  const rejected = await tunnel(authority, 'preflight.invalid:443')
  rejected.socket?.destroy()
  return rejected.status === 403
    ? check('whitelist', true, 'ok')
    : check('whitelist', false, 'proxy_whitelist_open', String(rejected.status))
}

async function proxyAuthCheck(raw: string | undefined, target: string): Promise<PreflightCheck> {
  const wrong = proxyAuthority((raw ?? '').replace(/:[^:@/]*@/u, ':preflight-wrong@'))
  if (wrong === undefined) return check('proxy_auth', false, 'invalid_configuration')
  const outcome = await tunnel(wrong, target)
  outcome.socket?.destroy()
  return outcome.status === 403
    ? check('proxy_auth', true, 'ok')
    : check('proxy_auth', false, 'proxy_auth_bypass', String(outcome.status))
}

async function directEgressChecks(env: NodeJS.ProcessEnv): Promise<readonly PreflightCheck[]> {
  const pinned = parsePinnedUpstreams(env['FORGELOOP_MODEL_PINNED_UPSTREAM'])
  const pinnedAddress = [...pinned.values()][0]?.[0]?.address
  const targets = ['1.1.1.1', ...(pinnedAddress === undefined ? [] : [pinnedAddress])]
  const checks: PreflightCheck[] = []
  for (const address of targets) {
    const reachable = await tcpReachable(address, 443, DIRECT_TIMEOUT_MS)
    checks.push(
      check(`direct_egress:${address}`, !reachable, reachable ? 'direct_egress_open' : 'ok'),
    )
  }
  return checks
}

export async function runPreflight(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ readonly report: PreflightReport; readonly lines: readonly string[] }> {
  const raw = env['HTTPS_PROXY'] ?? env['HTTP_PROXY']
  const authority = proxyAuthority(raw)
  const hosts = modelHostsOf(env['FORGELOOP_MODEL_HOSTS'])
  if (authority === undefined || hosts.length === 0) {
    return finish([check('configuration', false, 'invalid_configuration')])
  }
  const checks: PreflightCheck[] = [check('configuration', true, 'ok')]
  checks.push(await resolutionCheck(authority))
  for (const host of hosts) checks.push(...(await hostChecks(authority, host)))
  checks.push(await whitelistCheck(authority))
  checks.push(await proxyAuthCheck(raw, `${hosts[0] ?? ''}:443`))
  checks.push(...(await directEgressChecks(env)))
  checks.push(...isolationChecks())
  return finish(checks)
}

function finish(checks: readonly PreflightCheck[]) {
  const report = preflightSummary(checks)
  return {
    report,
    lines: checks.map(
      (check) =>
        `[preflight] ${check.ok ? 'ok' : 'fail'} ${check.id}${check.ok ? '' : ` kind=${check.kind}${check.detail === undefined ? '' : ` detail=${check.detail}`}`}`,
    ),
  }
}

function persist(report: PreflightReport): void {
  const dir = join(ROOT, 'reports')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'model-preflight.json'), `${JSON.stringify(report, null, 2)}\n`)
}

if (import.meta.main) {
  const { report, lines } = await runPreflight()
  for (const line of lines) process.stdout.write(`${line}\n`)
  persist(report)
  if (!report.ok) {
    const failed = report.checks.filter((check) => !check.ok).map((check) => check.kind)
    process.stderr.write(`[preflight] 网络预检未通过：${[...new Set(failed)].join(',')}\n`)
    process.exitCode = 1
  }
}
