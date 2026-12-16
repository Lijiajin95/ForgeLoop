import { createServer } from 'node:http'
import { connect, type Socket } from 'node:net'
import { QWEN_TOKEN_PLAN_CN_HOSTS } from './verification-container.ts'

export function modelHostFor(
  authority: string | undefined,
  hosts: readonly string[],
): string | undefined {
  return hosts.find((host) => authority?.toLowerCase() === `${host}:443`)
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

export function trackConnection(
  socket: Socket,
  record: (event: 'connect' | 'timeout' | 'error' | 'close') => void,
  ms = 30000,
) {
  let done = false
  const timer = setTimeout(() => {
    finish('timeout')
    socket.destroy()
  }, ms)
  function finish(event: 'connect' | 'timeout' | 'error' | 'close') {
    if (done) return
    done = true
    clearTimeout(timer)
    record(event)
  }
  socket.once('connect', () => finish('connect'))
  socket.once('error', () => finish('error'))
  socket.once('close', () => finish('close'))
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
  const authorization = `Basic ${Buffer.from(`forge:${password}`).toString('base64')}`
  const server = createServer((_request, response) => {
    response.writeHead(403).end()
  })
  server.on('connect', (request, client, head) => {
    const host = modelHostFor(request.url, hosts)
    const authPresent = request.headers['proxy-authorization'] !== undefined
    if (host === undefined || request.headers['proxy-authorization'] !== authorization) {
      const reason = host === undefined ? 'host' : 'auth'
      process.stdout.write(`${egressLine('reject', host, reason, authPresent)}\n`)
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    process.stdout.write(`${egressLine('allow', request.url, '', authPresent)}\n`)
    const upstream = connect({ host, port: 443 })
    trackConnection(upstream, (event) =>
      process.stdout.write('[egress] upstream=' + event + ' host=' + host + '\n'),
    )
    upstream.once('close', () => {
      client.destroy()
    })
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
    client.once('close', () => upstream.destroy())
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client).pipe(upstream)
    })
  })
  server.listen(8123, '0.0.0.0')
}

if (import.meta.main) start()
