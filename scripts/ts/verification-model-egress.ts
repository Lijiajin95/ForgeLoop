import { lookup } from 'node:dns/promises'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'
import { QWEN_TOKEN_PLAN_CN_HOSTS } from './verification-container.ts'

export function modelHostFor(
  authority: string | undefined,
  hosts: readonly string[],
): string | undefined {
  return hosts.find((host) => authority?.toLowerCase() === `${host}:443`)
}

export function parsePinnedUpstreams(
  raw: string | undefined,
): Map<string, { address: string; family: number }> {
  const pinned = new Map<string, { address: string; family: number }>()
  for (const entry of (raw ?? '').split(',')) {
    const separator = entry.indexOf('=')
    if (separator <= 0) continue
    const host = entry.slice(0, separator).trim().toLowerCase()
    const address = entry.slice(separator + 1).trim()
    if (host === '' || address === '') continue
    pinned.set(host, { address, family: address.includes(':') ? 6 : 4 })
  }
  return pinned
}

export function egressFailureLine(target: string, code: string): string {
  return `[egress] fail target=${target} code=${code}`
}

export function egressCrashLine(code: string): string {
  return `[egress] crash code=${code}`
}

function errorCodeOf(error: unknown): string {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : 'unknown'
}

export function egressLine(
  verdict: 'allow' | 'reject',
  target: string | undefined,
  reason: 'host' | 'auth' | '',
  authPresent: boolean,
): string {
  const auth = authPresent ? 'present' : 'absent'
  return reason
    ? `[egress] ${verdict} target=${target ?? ''} reason=${reason} auth=${auth}`
    : `[egress] ${verdict} target=${target ?? ''} auth=${auth}`
}

const DNS_ATTEMPTS = 5
const DNS_RETRY_MS = 500
const resolvedHosts = new Map<string, { address: string; family: number }>()
const pendingLookups = new Map<
  string,
  Promise<{ address: string; family: number } | { code: string }>
>()

function errnoCode(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code
  }
  return 'unknown'
}

async function lookupWithRetry(
  host: string,
): Promise<{ address: string; family: number } | { code: string }> {
  for (let attempt = 0; attempt < DNS_ATTEMPTS; attempt += 1) {
    try {
      const result = await lookup(host)
      return { address: result.address, family: result.family }
    } catch (error) {
      if (attempt === DNS_ATTEMPTS - 1) return { code: errnoCode(error) }
      await new Promise((resolve) => setTimeout(resolve, DNS_RETRY_MS * (attempt + 1)))
    }
  }
  return { code: 'unknown' }
}

async function resolveUpstream(
  host: string,
  pinned: Map<string, { address: string; family: number }>,
): Promise<{ address: string; family: number } | { code: string }> {
  const fixed = pinned.get(host.toLowerCase())
  if (fixed) return fixed
  const cached = resolvedHosts.get(host)
  if (cached) return cached
  const pending = pendingLookups.get(host)
  if (pending) return pending
  const lookupPromise = lookupWithRetry(host)
  pendingLookups.set(host, lookupPromise)
  const result = await lookupPromise
  pendingLookups.delete(host)
  if ('address' in result) resolvedHosts.set(host, result)
  return result
}

function start(): void {
  const hosts = (process.env['FORGELOOP_MODEL_HOSTS'] ?? '').split(',').filter(Boolean)
  const password = process.env['FORGELOOP_MODEL_PROXY_PASSWORD'] ?? ''
  const extra = (process.env['FORGELOOP_MODEL_EXTRA_HOSTS'] ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean)
  const approved = new Set(['api.deepseek.com', ...QWEN_TOKEN_PLAN_CN_HOSTS, ...extra])
  if (password === '' || hosts.length === 0 || hosts.some((host) => !approved.has(host))) {
    throw new Error('模型代理需要本轮授权令牌和已登记的模型域名')
  }
  const pinned = parsePinnedUpstreams(process.env['FORGELOOP_MODEL_PINNED_UPSTREAM'])
  const authorization = `Basic ${Buffer.from(`forge:${password}`).toString('base64')}`
  const server = createServer((_request, response) => {
    response.writeHead(403).end()
  })
  server.on('clientError', (error, socket) => {
    process.stdout.write(`${egressCrashLine(errorCodeOf(error))}\n`)
    socket.destroy()
  })
  process.on('uncaughtException', (error) => {
    process.stdout.write(`${egressCrashLine(errorCodeOf(error))}\n`)
  })
  server.on('connect', (request, client, head) => {
    client.on('error', () => {})
    const host = modelHostFor(request.url, hosts)
    const authPresent = request.headers['proxy-authorization'] !== undefined
    if (host === undefined || request.headers['proxy-authorization'] !== authorization) {
      const reason = host === undefined ? 'host' : 'auth'
      process.stdout.write(`${egressLine('reject', request.url, reason, authPresent)}\n`)
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    process.stdout.write(`${egressLine('allow', request.url, '', authPresent)}\n`)
    void tunnel(host, client, head)
  })

  async function tunnel(host: string, client: Duplex, head: Buffer): Promise<void> {
    const resolved = await resolveUpstream(host, pinned)
    if ('code' in resolved) {
      process.stdout.write(`${egressFailureLine(host, resolved.code)}\n`)
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      return
    }
    const upstream = connect({ host: resolved.address, port: 443, family: resolved.family })
    let established = false
    let failed = false
    const fail = (code: string) => {
      if (failed) return
      failed = true
      clearTimeout(deadline)
      process.stdout.write(`${egressFailureLine(host, code)}\n`)
      if (established) {
        client.destroy()
        return
      }
      client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
      upstream.destroy()
    }
    const deadline = setTimeout(() => {
      fail('connect_timeout')
    }, 30_000)
    upstream.once('close', () => {
      clearTimeout(deadline)
      client.destroy()
    })
    upstream.on('error', (error: Error) => {
      fail(errorCodeOf(error))
    })
    client.on('error', () => upstream.destroy())
    client.once('close', () => upstream.destroy())
    upstream.once('connect', () => {
      clearTimeout(deadline)
      established = true
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client).pipe(upstream)
    })
  }
  server.listen(8123, '0.0.0.0')
}

if (import.meta.main) start()
