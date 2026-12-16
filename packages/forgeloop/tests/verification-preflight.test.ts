import { expect, it } from 'vitest'
import {
  classifyTlsFailure,
  modelHostsOf,
  preflightSummary,
  proxyAuthority,
  runPreflight,
  sanitizedDetail,
  tunnelFailure,
} from '../../../scripts/ts/verification-preflight.ts'
import { verificationSettings } from '../../../scripts/ts/verification-container.ts'

const PROXY = 'http://forge:secret-token@model-proxy:8123'

it('parses the proxy authority without carrying the password', () => {
  const authority = proxyAuthority(PROXY)
  expect(authority?.host).toBe('model-proxy')
  expect(authority?.port).toBe(8123)
  expect(authority?.authorization).toBe(
    `Basic ${Buffer.from('forge:secret-token').toString('base64')}`,
  )
  expect(JSON.stringify(authority)).not.toContain('secret-token')
})

it.each([
  [undefined, undefined],
  ['', undefined],
  ['socks5://forge:token@proxy:1080', undefined],
  ['http://forge:token@proxy:not-a-port', undefined],
  ['http://forge:token@proxy', 80],
  ['http://proxy:8123', undefined],
  ['http://forge:%zz@proxy:8123', undefined],
] as const)('rejects a proxy URL that is not a plain HTTP CONNECT endpoint (%s)', (raw, port) => {
  expect(proxyAuthority(raw)?.port).toBe(port)
})

it('keeps only well formed, unique model hosts', () => {
  expect(
    modelHostsOf('amr-link.open-design.ai, API.DeepSeek.com ,,bad host,amr-link.open-design.ai'),
  ).toEqual(['amr-link.open-design.ai', 'api.deepseek.com'])
})

it.each([
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', '', 'tls_certificate_failed'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', '', 'tls_certificate_failed'],
  ['ERR_SSL_TLSV1_ALERT_UNKNOWN_CA', '', 'tls_certificate_failed'],
  [undefined, 'unable to verify the first certificate', 'tls_certificate_failed'],
  ['ECONNRESET', 'socket hang up', 'upstream_closed'],
  ['ETIMEDOUT', '', 'upstream_timeout'],
  ['EPROTO', 'wrong version number', 'tls_handshake_failed'],
] as const)('classifies a TLS failure %s %s as %s', (code, message, kind) => {
  expect(classifyTlsFailure(code, message)).toBe(kind)
})

it('summarizes the preflight from its checks', () => {
  expect(
    preflightSummary([
      { id: 'tunnel:host', ok: true, kind: 'ok' },
      { id: 'tls:host', ok: true, kind: 'ok' },
    ]).ok,
  ).toBe(true)
  expect(
    preflightSummary([
      { id: 'tunnel:host', ok: false, kind: 'proxy_unreachable' },
      { id: 'isolation', ok: true, kind: 'ok' },
    ]),
  ).toEqual({
    mode: 'model-preflight',
    ok: false,
    checks: [
      { id: 'tunnel:host', ok: false, kind: 'proxy_unreachable' },
      { id: 'isolation', ok: true, kind: 'ok' },
    ],
  })
})

it('keeps error tokens but drops paths and free text from details', () => {
  expect(sanitizedDetail('EAI_AGAIN')).toBe('EAI_AGAIN')
  expect(sanitizedDetail('/private/path with space')).toBe('error')
  expect(sanitizedDetail('https://user:secret@host')).toBe('error')
  expect(sanitizedDetail(undefined)).toBeUndefined()
})

it('separates an upstream tunnel failure from an unreachable proxy', () => {
  expect(tunnelFailure({ status: 502 })).toBe('upstream_unreachable')
  expect(tunnelFailure({ status: 0, code: 'ETIMEDOUT' })).toBe('upstream_timeout')
  expect(tunnelFailure({ status: -1, code: 'ECONNREFUSED' })).toBe('proxy_unreachable')
  expect(tunnelFailure({ status: 407 })).toBe('proxy_auth_failed')
  expect(tunnelFailure({ status: 403 })).toBe('proxy_target_rejected')
})

it('fails closed when the preflight has no proxy or model hosts', async () => {
  const { report, lines } = await runPreflight({})
  expect(report.ok).toBe(false)
  expect(report.checks).toEqual([{ id: 'configuration', ok: false, kind: 'invalid_configuration' }])
  expect(lines.join('\n')).toContain('invalid_configuration')
})

it('registers a credential-free preflight target for the approved model host only', () => {
  expect(
    verificationSettings('model-preflight', {
      FORGELOOP_TEST_MODEL_HOSTS: 'amr-link.open-design.ai',
    }),
  ).toEqual({ env: {}, modelHosts: ['amr-link.open-design.ai'] })
  expect(() => verificationSettings('model-preflight', {})).toThrow('FORGELOOP_TEST_MODEL_HOSTS')
  expect(() =>
    verificationSettings('model-preflight', {
      FORGELOOP_TEST_MODEL_HOSTS: 'evil.example',
    }),
  ).toThrow('FORGELOOP_TEST_MODEL_HOSTS')
})
