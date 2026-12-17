import { describe, expect, it } from 'vitest'
import {
  connectAnyAddress,
  egressCrashLine,
  egressFailureLine,
  egressLine,
  modelHostFor,
  parsePinnedUpstreams,
} from '../../../scripts/ts/verification-model-egress.ts'

describe('verification model egress', () => {
  it('matches only the registered model hosts on port 443', () => {
    const hosts = ['api.deepseek.com', 'token-plan.cn-beijing.maas.aliyuncs.com']
    expect(modelHostFor('api.deepseek.com:443', hosts)).toBe('api.deepseek.com')
    expect(modelHostFor('API.DEEPSEEK.COM:443', hosts)).toBe('api.deepseek.com')
    expect(modelHostFor('api.deepseek.com:8443', hosts)).toBeUndefined()
    expect(modelHostFor('example.com:443', hosts)).toBeUndefined()
    expect(modelHostFor(undefined, hosts)).toBeUndefined()
  })

  it('reports rejected targets and whether the proxy credential was present', () => {
    expect(egressLine('reject', 'example.com:443', 'host', false)).toBe(
      '[egress] reject target=example.com:443 reason=host auth=absent',
    )
    expect(egressLine('reject', 'api.deepseek.com:443', 'auth', true)).toBe(
      '[egress] reject target=api.deepseek.com:443 reason=auth auth=present',
    )
    expect(egressLine('allow', 'api.deepseek.com:443', '', true)).toBe(
      '[egress] allow target=api.deepseek.com:443 auth=present',
    )
  })

  it('reports why an allowed tunnel could not reach its upstream', () => {
    expect(egressFailureLine('opencode.ai', 'ENETUNREACH')).toBe(
      '[egress] fail target=opencode.ai code=ENETUNREACH',
    )
    expect(egressFailureLine('opencode.ai', 'connect_timeout')).toBe(
      '[egress] fail target=opencode.ai code=connect_timeout',
    )
  })

  it('records a socket crash without the credential or host details', () => {
    expect(egressCrashLine('ECONNRESET')).toBe('[egress] crash code=ECONNRESET')
  })

  it('parses pinned upstream addresses handed over by the host', () => {
    const pinned = parsePinnedUpstreams(
      'opencode.ai=198.18.0.41, API.DEEPSEEK.COM=2001:2::e,broken,=x,host=',
    )
    expect(pinned.get('opencode.ai')).toEqual([{ address: '198.18.0.41', family: 4 }])
    expect(pinned.get('api.deepseek.com')).toEqual([{ address: '2001:2::e', family: 6 }])
    expect(pinned.size).toBe(2)
    expect(parsePinnedUpstreams(undefined).size).toBe(0)
  })

  it('parses every pinned address of a host so a refused one can be skipped', () => {
    const pinned = parsePinnedUpstreams('opencode.ai=198.18.0.41|198.18.0.42')
    expect(pinned.get('opencode.ai')).toEqual([
      { address: '198.18.0.41', family: 4 },
      { address: '198.18.0.42', family: 4 },
    ])
  })

  it('falls back to the next pinned address when the first refuses the connection', async () => {
    const tried: string[] = []
    const result = await connectAnyAddress(
      [
        { address: '198.18.0.41', family: 4 },
        { address: '198.18.0.42', family: 4 },
      ],
      (address) => {
        tried.push(address.address)
        return Promise.resolve(
          address.address === '198.18.0.41' ? { ok: false, code: 'ECONNREFUSED' } : { ok: true },
        )
      },
    )
    expect(result).toEqual({ ok: true, address: { address: '198.18.0.42', family: 4 } })
    expect(tried).toEqual(['198.18.0.41', '198.18.0.42'])
  })

  it('reports the last failure code when every pinned address refuses', async () => {
    const result = await connectAnyAddress(
      [
        { address: '198.18.0.41', family: 4 },
        { address: '198.18.0.42', family: 4 },
      ],
      () => Promise.resolve({ ok: false, code: 'ECONNREFUSED' }),
    )
    expect(result).toEqual({ ok: false, code: 'ECONNREFUSED' })
  })

  it('never writes the proxy credential into the log line', () => {
    const line = egressLine('reject', 'api.deepseek.com:443', 'auth', true)
    expect(line).not.toMatch(/Basic|forge:|password/)
  })
})
