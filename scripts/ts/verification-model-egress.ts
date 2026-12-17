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

export interface UpstreamAddress {
  readonly address: string
  readonly family: number
}

export function parsePinnedUpstreams(
  raw: string | undefined,
): Map<string, readonly UpstreamAddress[]> {
  const pinned = new Map<string, readonly UpstreamAddress[]>()
  for (const entry of (raw ?? '').split(',')) {
    const separator = entry.indexOf('=')
    if (separator <= 0) continue
    const host = entry.slice(0, separator).trim().toLowerCase()
    if (host === '') continue
    const addresses = entry
      .slice(separator + 1)
      .split('|')
      .map((value) => value.trim())
      .filter((value) => value !== '')
      .map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
    if (addresses.length > 0) pinned.set(host, addresses)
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
const resolvedHosts = new Map<string, readonly UpstreamAddress[]>()
const pendingLookups = new Map<
  string,
  Promise<{ addresses: readonly UpstreamAddress[] } | { code: string }>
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
): Promise<{ addresses: readonly UpstreamAddress[] } | { code: string }> {
  for (let attempt = 0; attempt < DNS_ATTEMPTS; attempt += 1) {
    try {
      const results = await lookup(host, { all: true })
      if (results.length > 0) {
        return { addresses: results.map((result) => ({ ...result })) }
      }
    } catch (error) {
      if (attempt === DNS_ATTEMPTS - 1) return { code: errnoCode(error) }
      await new Promise((resolve) => setTimeout(resolve, DNS_RETRY_MS * (attempt + 1)))
    }
  }
  return { code: 'unknown' }
}

async function resolveUpstream(
  host: string,
  refresh = false,
): Promise<{ addresses: readonly UpstreamAddress[] } | { code: string }> {
  if (!refresh) {
    const cached = resolvedHosts.get(host)
    if (cached !== undefined) return { addresses: cached }
  }
  const pending = pendingLookups.get(host)
  if (pending) return pending
  const lookupPromise = lookupWithRetry(host)
  pendingLookups.set(host, lookupPromise)
  const result = await lookupPromise
  pendingLookups.delete(host)
  if ('addresses' in result) resolvedHosts.set(host, result.addresses)
  return result
}

export async function connectAnyAddress(
  addresses: readonly UpstreamAddress[],
  attempt: (address: UpstreamAddress) => Promise<{ ok: true } | { ok: false; code: string }>,
): Promise<{ ok: true; address: UpstreamAddress } | { ok: false; code: string }> {
  let code = 'no_address'
  for (const address of addresses) {
    const outcome = await attempt(address)
    if (outcome.ok) return { ok: true, address }
    code = outcome.code
  }
  return { ok: false, code }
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

  function connectUpstream(
    host: string,
    address: UpstreamAddress,
    client: Duplex,
    head: Buffer,
  ): Promise<{ ok: true } | { ok: false; code: string }> {
    return new Promise((done) => {
      let state: 'connecting' | 'connected' | 'failed' = 'connecting'
      let deadline: ReturnType<typeof setTimeout> | undefined
      const upstream = connect({ host: address.address, port: 443, family: address.family })
      const onClientClose = (): void => {
        upstream.destroy()
      }
      const onClientError = (): void => {
        upstream.destroy()
      }
      client.once('close', onClientClose)
      client.on('error', onClientError)
      const settle = (value: { ok: true } | { ok: false; code: string }): void => {
        if (state !== 'connecting') return
        if (deadline !== undefined) clearTimeout(deadline)
        state = value.ok ? 'connected' : 'failed'
        if (!value.ok) {
          client.off('close', onClientClose)
          client.off('error', onClientError)
        }
        done(value)
      }
      deadline = setTimeout(() => {
        settle({ ok: false, code: 'connect_timeout' })
        upstream.destroy()
      }, 30_000)
      upstream.once('connect', () => {
        settle({ ok: true })
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length > 0) upstream.write(head)
        upstream.pipe(client).pipe(upstream)
      })
      upstream.on('error', (error: Error) => {
        if (state === 'connecting') settle({ ok: false, code: errorCodeOf(error) })
        else if (state === 'connected') {
          process.stdout.write(`${egressFailureLine(host, errorCodeOf(error))}\n`)
          client.destroy()
        }
      })
      upstream.once('close', () => {
        if (state === 'connecting') settle({ ok: false, code: 'ECONNCLOSED' })
        else if (state === 'connected') client.destroy()
      })
    })
  }

  async function tunnel(host: string, client: Duplex, head: Buffer): Promise<void> {
    const attempt = (addresses: readonly UpstreamAddress[]) =>
      connectAnyAddress(addresses, (address) => connectUpstream(host, address, client, head))
    let code = 'no_address'
    const pinnedAddresses = pinned.get(host.toLowerCase())
    if (pinnedAddresses !== undefined) {
      const outcome = await attempt(pinnedAddresses)
      if (outcome.ok) return
      code = outcome.code
    }
    for (let round = 0; round < 2; round += 1) {
      const resolved = await resolveUpstream(host, round > 0 || pinnedAddresses !== undefined)
      if ('code' in resolved) {
        code = resolved.code
        break
      }
      const outcome = await attempt(resolved.addresses)
      if (outcome.ok) return
      code = outcome.code
      resolvedHosts.delete(host)
    }
    process.stdout.write(`${egressFailureLine(host, code)}\n`)
    client.destroy()
  }
  server.listen(8123, '0.0.0.0')
}

if (import.meta.main) start()
