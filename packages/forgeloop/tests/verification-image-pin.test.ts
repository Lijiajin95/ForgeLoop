import { describe, expect, it } from 'vitest'
import {
  BASE_NODE_IMAGE,
  candidateBuildArgs,
  imagePinIssues,
  parseImagePin,
  type VerificationImagePin,
} from '../../../scripts/ts/verification-image.ts'

const PIN: VerificationImagePin = {
  tag: 'forgeloop-verification-base:0.3.0-rc.2',
  imageId: `sha256:${'a'.repeat(64)}`,
  nodeImage: BASE_NODE_IMAGE,
  dshVersion: '0.3.0-rc.2',
  pnpmVersion: '11.28.5',
  lockfileSha256: 'b'.repeat(64),
  builtAt: '2026-12-16T00:00:00.000Z',
}

const EXPECTED = {
  lockfileSha256: 'b'.repeat(64),
  dshVersion: '0.3.0-rc.2',
  pnpmVersion: '11.28.5',
  observedImageId: `sha256:${'a'.repeat(64)}`,
}

describe('verification base image pin', () => {
  it('accepts a complete pin with a digest-addressed node image', () => {
    expect(parseImagePin(JSON.stringify(PIN))).toEqual(PIN)
  })

  it('rejects a pin that lost its digest, lockfile or version fields', () => {
    expect(parseImagePin('{}')).toBeNull()
    expect(parseImagePin('not json')).toBeNull()
    expect(parseImagePin(JSON.stringify({ ...PIN, imageId: 'forgeloop-base:latest' }))).toBeNull()
    expect(parseImagePin(JSON.stringify({ ...PIN, nodeImage: 'node:26' }))).toBeNull()
    expect(parseImagePin(JSON.stringify({ ...PIN, lockfileSha256: 'abc' }))).toBeNull()
  })

  it('references the base by tag locally, or by registry digest when published', () => {
    expect(candidateBuildArgs(PIN)).toEqual(['--build-arg', `BASE_IMAGE=${PIN.tag}`])
    const digest = `forgeloop-verification-base@sha256:${'e'.repeat(64)}`
    const published = { ...PIN, repoDigest: digest }
    expect(candidateBuildArgs(published)).toEqual(['--build-arg', `BASE_IMAGE=${digest}`])
  })

  it('passes only when the local image, lockfile and tool versions match', () => {
    expect(imagePinIssues(PIN, EXPECTED)).toEqual([])
  })

  it('fails closed on a different local image, lockfile or tool version', () => {
    const { observedImageId: _observed, ...withoutImage } = EXPECTED
    expect(imagePinIssues(PIN, withoutImage)).toEqual([])
    expect(
      imagePinIssues(PIN, { ...EXPECTED, observedImageId: `sha256:${'c'.repeat(64)}` }),
    ).toContain('本地 base 镜像摘要与 pin 不一致')
    expect(imagePinIssues(PIN, { ...EXPECTED, lockfileSha256: 'd'.repeat(64) })).toContain(
      'base pin 的 lockfile 摘要与当前仓库不一致',
    )
    expect(imagePinIssues(PIN, { ...EXPECTED, dshVersion: '0.3.0-rc.3' })).toContain(
      'base 的 dsh 版本 0.3.0-rc.2 与要求 0.3.0-rc.3 不一致',
    )
  })
})
