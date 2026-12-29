import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BASE_DOCKERFILE,
  BASE_PIN_PATH,
  BASE_NODE_IMAGE,
  loadImagePin,
  candidateBuildArgs,
  imagePinIssues,
  isVerificationCandidateHistory,
  lockfileSha256,
  parseImagePin,
  staticPinIssues,
  verifyArchiveDigest,
  type VerificationImagePin,
} from '../../../scripts/ts/verification-image.ts'

const PIN: VerificationImagePin = {
  tag: 'forgeloop-verification-base:0.3.0-rc.2',
  imageId: `sha256:${'a'.repeat(64)}`,
  nodeImage: BASE_NODE_IMAGE,
  dshVersion: '0.3.0-rc.2',
  pnpmVersion: '11.28.5',
  justVersion: '1.59.0',
  lockfileSha256: 'b'.repeat(64),
  dockerfileSha256: 'e'.repeat(64),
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

  it('rejects a base without the hook runner or with a different just release', () => {
    for (const justVersion of [undefined, '', '1.58.0']) {
      expect(parseImagePin(JSON.stringify({ ...PIN, justVersion }))).toBeNull()
    }
    expect(parseImagePin(JSON.stringify(PIN))?.justVersion).toBe('1.59.0')
  })

  it('requires a full base definition digest in the pin', () => {
    for (const digest of [undefined, '', 'invalid', 'a'.repeat(63)]) {
      expect(parseImagePin(JSON.stringify({ ...PIN, dockerfileSha256: digest }))).toBeNull()
    }
  })

  it('verifies the entire base definition on load and tolerates CRLF checkouts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-base-pin-'))
    try {
      const definition = 'FROM ' + BASE_NODE_IMAGE + '\nRUN echo original\n'
      const path = join(dir, BASE_DOCKERFILE)
      mkdirSync(join(dir, 'scripts/docker/verification'), { recursive: true })
      const pin = {
        ...PIN,
        dockerfileSha256: createHash('sha256').update(definition).digest('hex'),
      }
      writeFileSync(join(dir, BASE_PIN_PATH), JSON.stringify(pin))
      writeFileSync(path, definition.replaceAll('\n', '\r\n'))
      expect(loadImagePin(dir)).toEqual(pin)
      writeFileSync(path, definition.replace('original', 'changed'))
      expect(() => loadImagePin(dir)).toThrow(/Dockerfile\.base.*verify-image-build/u)
      const repo = join(import.meta.dirname, '../../..')
      const script = 'scripts/ts/verification-image.ts'
      mkdirSync(join(dir, 'scripts/ts'))
      copyFileSync(join(repo, script), join(dir, script))
      const result = spawnSync(
        process.execPath,
        [join(repo, 'scripts/ts/check-repo.ts'), '--static'],
        {
          cwd: dir,
          encoding: 'utf8',
          timeout: 10000,
        },
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Dockerfile.base')
      expect(result.stdout).not.toContain('build-server')
      rmSync(path)
      expect(() => loadImagePin(dir)).toThrow(/Dockerfile\.base/u)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses the downloaded image identity but checks the staged definition too', () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-image-artifact-'))
    try {
      const staged = join(root, 'snapshot')
      const content = 'FROM ' + BASE_NODE_IMAGE + '\n'
      const digest = createHash('sha256').update(content).digest('hex')
      for (const dir of [root, staged]) {
        mkdirSync(join(dir, 'scripts/docker/verification'), { recursive: true })
        writeFileSync(join(dir, BASE_DOCKERFILE), content)
      }
      const pin = { ...PIN, dockerfileSha256: digest }
      const downloaded = { ...pin, imageId: 'sha256:' + 'd'.repeat(64) }
      writeFileSync(join(staged, BASE_PIN_PATH), JSON.stringify(pin))
      writeFileSync(join(root, BASE_PIN_PATH), JSON.stringify(downloaded))
      expect(loadImagePin(root, staged)).toEqual(downloaded)
      writeFileSync(join(staged, BASE_DOCKERFILE), content + 'RUN echo drift\n')
      expect(() => loadImagePin(root, staged)).toThrow(/Dockerfile\.base/u)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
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

describe('verification base static gate', () => {
  const CANDIDATE = [
    'ARG BASE_IMAGE',
    'FROM ${BASE_IMAGE}',
    'RUN pnpm install --frozen-lockfile --offline',
    'COPY . .',
    '',
  ].join('\n')

  it('accepts a pin that matches the lockfile, versions and offline candidate layer', () => {
    expect(
      staticPinIssues(PIN, {
        lockfileSha256: PIN.lockfileSha256,
        dshVersion: PIN.dshVersion,
        pnpmVersion: PIN.pnpmVersion,
        candidateDockerfile: CANDIDATE,
      }),
    ).toEqual([])
  })

  it('fails when the lockfile or tool versions drift from the pin', () => {
    const issues = staticPinIssues(PIN, {
      lockfileSha256: 'd'.repeat(64),
      dshVersion: '0.3.0-rc.3',
      pnpmVersion: '11.28.6',
      candidateDockerfile: CANDIDATE,
    })
    expect(issues).toContain('base pin 的 lockfile 摘要与当前仓库不一致')
    expect(issues.some((issue) => issue.includes('dsh 版本'))).toBe(true)
    expect(issues.some((issue) => issue.includes('pnpm 版本'))).toBe(true)
  })

  it('rejects mirror build arguments in the candidate layer', () => {
    const issues = staticPinIssues(PIN, {
      lockfileSha256: PIN.lockfileSha256,
      dshVersion: PIN.dshVersion,
      pnpmVersion: PIN.pnpmVersion,
      candidateDockerfile: `ARG BASE_IMAGE\nFROM \${BASE_IMAGE}\nARG NPM_REGISTRY\nRUN pnpm install --frozen-lockfile --offline\n`,
    })
    expect(issues.some((issue) => issue.includes('APT_MIRROR 或 NPM_REGISTRY'))).toBe(true)
  })

  it('rejects a candidate layer that installs from the network', () => {
    const issues = staticPinIssues(PIN, {
      lockfileSha256: PIN.lockfileSha256,
      dshVersion: PIN.dshVersion,
      pnpmVersion: PIN.pnpmVersion,
      candidateDockerfile: `ARG BASE_IMAGE\nFROM \${BASE_IMAGE}\nRUN pnpm install --frozen-lockfile\n`,
    })
    expect(issues.some((issue) => issue.includes('--offline'))).toBe(true)
  })
})

describe('verification candidate image fingerprint', () => {
  it('recognises the candidate Dockerfile entrypoint and rejects unrelated images', () => {
    expect(
      isVerificationCandidateHistory([
        'ENTRYPOINT ["node" "scripts/ts/docker-verify.ts" "--inside"]',
        'ENV npm_config_offline=true FORGELOOP_VERIFICATION_CONTAINER=1',
      ]),
    ).toBe(true)
    expect(isVerificationCandidateHistory(['/bin/sh -c #(nop) CMD ["nginx"]'])).toBe(false)
    expect(isVerificationCandidateHistory(['ENTRYPOINT ["node" "scripts/ts/other.ts"]'])).toBe(
      false,
    )
  })
})

describe('lockfileSha256', () => {
  it('hashes LF and CRLF checkouts to the same digest', () => {
    const lf = mkdtempSync(join(tmpdir(), 'forgeloop-lockfile-lf-'))
    const crlf = mkdtempSync(join(tmpdir(), 'forgeloop-lockfile-crlf-'))
    try {
      const content = 'lockfileVersion: 9.0\nimporters:\n  .:\n'
      writeFileSync(join(lf, 'pnpm-lock.yaml'), content, 'utf8')
      writeFileSync(join(crlf, 'pnpm-lock.yaml'), content.replaceAll('\n', '\r\n'), 'utf8')
      const expected = createHash('sha256').update(content, 'utf8').digest('hex')
      expect(lockfileSha256(lf)).toBe(expected)
      expect(lockfileSha256(crlf)).toBe(expected)
    } finally {
      rmSync(lf, { recursive: true, force: true })
      rmSync(crlf, { recursive: true, force: true })
    }
  })
})

describe('verification base archive digest', () => {
  it('accepts a matching archive digest and rejects missing or mismatched digests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'forgeloop-base-archive-'))
    try {
      const archive = join(dir, 'base.tar')
      const digestFile = join(dir, 'base.tar.sha256')
      writeFileSync(archive, 'base image archive')
      const digest = createHash('sha256').update('base image archive').digest('hex')
      writeFileSync(digestFile, `${digest}\n`)
      expect(() => verifyArchiveDigest(archive, digestFile)).not.toThrow()
      writeFileSync(digestFile, `${'0'.repeat(64)}\n`)
      expect(() => verifyArchiveDigest(archive, digestFile)).toThrow(
        '离线 base 工件摘要与摘要文件不一致',
      )
      rmSync(digestFile)
      expect(() => verifyArchiveDigest(archive, digestFile)).toThrow('离线工件缺少摘要文件')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
