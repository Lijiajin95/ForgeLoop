import { createHash } from 'node:crypto'
import {
  cpSync,
  openSync,
  closeSync,
  readSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '../..')

export const BASE_PIN_PATH = 'scripts/docker/verification/base-pin.json'
export const BASE_DOCKERFILE = 'scripts/docker/verification/Dockerfile.base'
export const CANDIDATE_DOCKERFILE = 'scripts/docker/verification/Dockerfile'
export const BASE_NODE_IMAGE =
  'node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c'
export const BASE_DSH_VERSION = '0.3.0-rc.2'
export const BASE_PNPM_VERSION = '11.28.5'
const BASE_JUST_VERSION = '1.59.0'

export interface VerificationImagePin {
  readonly tag: string
  readonly imageId: string
  readonly nodeImage: string
  readonly dshVersion: string
  readonly pnpmVersion: string
  readonly justVersion: string
  readonly lockfileSha256: string
  readonly dockerfileSha256: string
  readonly builtAt: string
  readonly repoDigest?: string
}

export interface ImagePinExpectation {
  readonly lockfileSha256: string
  readonly dshVersion: string
  readonly pnpmVersion: string
  readonly observedImageId?: string
}

const IMAGE_ID = /^sha256:[0-9a-f]{64}$/u

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function parseDigest(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value) ? value : undefined
}

function textDigest(path: string): string {
  const content = readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

export function lockfileSha256(root = ROOT): string {
  return textDigest(join(root, 'pnpm-lock.yaml'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function parseImagePin(raw: string): VerificationImagePin | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  const record = value
  const tag = text(record['tag'])
  const imageId = text(record['imageId'])
  const nodeImage = text(record['nodeImage'])
  const dshVersion = text(record['dshVersion'])
  const pnpmVersion = text(record['pnpmVersion'])
  const lockfileSha256Value = parseDigest(record['lockfileSha256'])
  const dockerfileSha256 = parseDigest(record['dockerfileSha256'])
  const builtAt = text(record['builtAt'])
  if (
    tag === undefined ||
    imageId === undefined ||
    !IMAGE_ID.test(imageId) ||
    nodeImage === undefined ||
    !nodeImage.includes('@sha256:') ||
    dshVersion === undefined ||
    pnpmVersion === undefined ||
    record['justVersion'] !== BASE_JUST_VERSION ||
    lockfileSha256Value === undefined ||
    dockerfileSha256 === undefined ||
    builtAt === undefined
  ) {
    return null
  }
  const repoDigest = text(record['repoDigest'])
  return {
    tag,
    imageId,
    nodeImage,
    dshVersion,
    pnpmVersion,
    justVersion: BASE_JUST_VERSION,
    lockfileSha256: lockfileSha256Value,
    dockerfileSha256,
    builtAt,
    ...(repoDigest === undefined ? {} : { repoDigest }),
  }
}

export function imagePinIssues(pin: VerificationImagePin, expected: ImagePinExpectation): string[] {
  const issues: string[] = []
  if (pin.dshVersion !== expected.dshVersion) {
    issues.push(`base 的 dsh 版本 ${pin.dshVersion} 与要求 ${expected.dshVersion} 不一致`)
  }
  if (pin.pnpmVersion !== expected.pnpmVersion) {
    issues.push(`base 的 pnpm 版本 ${pin.pnpmVersion} 与要求 ${expected.pnpmVersion} 不一致`)
  }
  if (pin.lockfileSha256 !== expected.lockfileSha256) {
    issues.push('base pin 的 lockfile 摘要与当前仓库不一致')
  }
  if (expected.observedImageId !== undefined && expected.observedImageId !== pin.imageId) {
    issues.push('本地 base 镜像摘要与 pin 不一致')
  }
  return issues
}

export interface StaticPinExpectation {
  readonly lockfileSha256: string
  readonly dshVersion: string
  readonly pnpmVersion: string
  readonly candidateDockerfile: string
}

export function staticPinIssues(
  pin: VerificationImagePin,
  expected: StaticPinExpectation,
): string[] {
  const issues = imagePinIssues(pin, {
    lockfileSha256: expected.lockfileSha256,
    dshVersion: expected.dshVersion,
    pnpmVersion: expected.pnpmVersion,
  })
  if (/^ARG\s+(?:APT_MIRROR|NPM_REGISTRY)\b/mu.test(expected.candidateDockerfile)) {
    issues.push('候选 Dockerfile 不得声明 APT_MIRROR 或 NPM_REGISTRY；镜像源只允许出现在 base 构建')
  }
  if (
    /pnpm install[^\n]*--frozen-lockfile/u.test(expected.candidateDockerfile) &&
    !/pnpm install[^\n]*--offline/u.test(expected.candidateDockerfile)
  ) {
    issues.push('候选 Dockerfile 的 pnpm install 必须使用 --offline，依赖只能来自固定 base')
  }
  return issues
}

export function loadImagePin(root = ROOT, snapshotRoot = root): VerificationImagePin {
  const path = join(root, BASE_PIN_PATH)
  if (!existsSync(path)) {
    throw new Error(`验证镜像 base 未固定：缺少 ${BASE_PIN_PATH}；先运行 just verify-image-build`)
  }
  const pin = parseImagePin(readFileSync(path, 'utf8'))
  if (pin === null) {
    throw new Error(`验证镜像 base pin 无法解析：${BASE_PIN_PATH}，请运行 just verify-image-build`)
  }
  for (const dir of new Set([root, snapshotRoot])) {
    const definition = join(dir, BASE_DOCKERFILE)
    if (!existsSync(definition) || textDigest(definition) !== pin.dockerfileSha256) {
      throw new Error('Dockerfile.base 缺失或与固定摘要不一致，请运行 just verify-image-build')
    }
  }
  return pin
}

export function assertImagePin(pin: VerificationImagePin, expected: ImagePinExpectation): void {
  const issues = imagePinIssues(pin, expected)
  if (issues.length === 0) return
  throw new Error(
    `验证镜像 base 校验失败：${issues.join('；')}；用 just verify-image-build 受控重建并更新 pin`,
  )
}

export function candidateBuildArgs(pin: VerificationImagePin): string[] {
  return ['--build-arg', `BASE_IMAGE=${pin.repoDigest ?? pin.tag}`]
}

function dockerText(args: readonly string[]): string {
  if (args[0] === 'build') {
    const build = spawnSync('docker', args, { cwd: ROOT, stdio: 'inherit' })
    if (build.error) throw build.error
    if (build.status !== 0) throw new Error('验证镜像构建失败')
    return ''
  }
  const result = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8' })
  if (result.error !== undefined)
    throw new Error(`docker ${args[0] ?? ''} 无法执行：${result.error.message}`)
  if (result.status !== 0) throw new Error(`docker ${args.join(' ')} 失败：${result.stderr.trim()}`)
  return result.stdout.trim()
}

function buildBase(): VerificationImagePin {
  const tag = `forgeloop-verification-base:${BASE_DSH_VERSION}-just-${BASE_JUST_VERSION}`
  const npmRegistry = process.env['FORGELOOP_VERIFICATION_NPM_REGISTRY']?.trim() ?? ''
  const aptMirror = process.env['FORGELOOP_VERIFICATION_APT_MIRROR']?.trim() ?? ''
  const context = mkdtempSync(join(tmpdir(), 'forgeloop-base-'))
  let dockerfileSha256: string
  let lockfileDigest: string
  try {
    for (const file of [
      BASE_DOCKERFILE,
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'packages/forgeloop/package.json',
    ]) {
      mkdirSync(dirname(join(context, file)), { recursive: true })
      cpSync(join(ROOT, file), join(context, file))
    }
    const definition = join(context, BASE_DOCKERFILE)
    dockerfileSha256 = textDigest(definition)
    lockfileDigest = lockfileSha256(context)
    dockerText([
      'build',
      '--file',
      definition,
      '--tag',
      tag,
      ...(npmRegistry === '' ? [] : ['--build-arg', `NPM_REGISTRY=${npmRegistry}`]),
      ...(aptMirror === '' ? [] : ['--build-arg', `APT_MIRROR=${aptMirror}`]),
      context,
    ])
  } finally {
    rmSync(context, { recursive: true, force: true })
  }
  const imageId = dockerText(['image', 'inspect', '--format', '{{.Id}}', tag])
  if (!IMAGE_ID.test(imageId)) throw new Error('base 镜像没有有效摘要')
  const justVersion = dockerText([
    'run',
    '--rm',
    '--network',
    'none',
    '--entrypoint',
    'just',
    imageId,
    '--version',
  ])
  if (justVersion !== 'just ' + BASE_JUST_VERSION) throw new Error('验证镜像 just 版本不匹配')
  const pin: VerificationImagePin = {
    tag,
    imageId,
    nodeImage: BASE_NODE_IMAGE,
    dshVersion: BASE_DSH_VERSION,
    pnpmVersion: BASE_PNPM_VERSION,
    justVersion: BASE_JUST_VERSION,
    lockfileSha256: lockfileDigest,
    dockerfileSha256,
    builtAt: new Date().toISOString(),
  }
  writeFileSync(join(ROOT, BASE_PIN_PATH), `${JSON.stringify(pin, null, 2)}\n`)
  return pin
}

function observedImageId(tag: string): string | undefined {
  const result = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', tag], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  return result.status === 0 ? result.stdout.trim() : undefined
}

function verifyStatic(): void {
  const pin = loadImagePin()
  const issues = staticPinIssues(pin, {
    lockfileSha256: lockfileSha256(),
    dshVersion: BASE_DSH_VERSION,
    pnpmVersion: BASE_PNPM_VERSION,
    candidateDockerfile: readFileSync(join(ROOT, CANDIDATE_DOCKERFILE), 'utf8'),
  })
  if (issues.length > 0) throw new Error(`验证镜像静态校验失败：${issues.join('；')}`)
  process.stdout.write(
    `[verify-image] 静态校验通过：${pin.tag}（lockfile ${pin.lockfileSha256.slice(0, 12)}）\n`,
  )
}

function verify(): void {
  const pin = loadImagePin()
  const observed = observedImageId(pin.tag)
  assertImagePin(pin, {
    lockfileSha256: lockfileSha256(),
    dshVersion: BASE_DSH_VERSION,
    pnpmVersion: BASE_PNPM_VERSION,
    ...(observed === undefined ? {} : { observedImageId: observed }),
  })
  process.stdout.write(`[verify-image] base 固定为 ${pin.tag}（${pin.imageId}）\n`)
}

function archiveDigest(path: string): string {
  const sha = createHash('sha256')
  const buffer = Buffer.alloc(1024 * 1024)
  const fd = openSync(path, 'r')
  try {
    for (;;) {
      const size = readSync(fd, buffer, 0, buffer.length, null)
      if (size === 0) return sha.digest('hex')
      sha.update(buffer.subarray(0, size))
    }
  } finally {
    closeSync(fd)
  }
}

export function verifyArchiveDigest(archive: string, digestFile: string): void {
  if (!existsSync(digestFile)) throw new Error(`离线工件缺少摘要文件：${digestFile}`)
  const expected = readFileSync(digestFile, 'utf8').trim()
  const actual = archiveDigest(archive)
  if (expected !== actual) throw new Error('离线 base 工件摘要与摘要文件不一致')
}

function save(): void {
  const pin = loadImagePin()
  verify()
  const artifact = join(ROOT, 'reports', 'verification-base', `${pin.tag.replace(':', '-')}.tar`)
  mkdirSync(dirname(artifact), { recursive: true })
  dockerText(['save', '--output', artifact, pin.tag])
  const digest = archiveDigest(artifact)
  writeFileSync(`${artifact}.sha256`, `${digest}\n`)
  process.stdout.write(`[verify-image] 已离线导出 ${artifact}（sha256 ${digest}）\n`)
}

function load(archive: string): void {
  const pin = loadImagePin()
  const digestFile = `${archive}.sha256`
  verifyArchiveDigest(archive, digestFile)
  dockerText(['load', '--input', archive])
  const observed = observedImageId(pin.tag)
  assertImagePin(pin, {
    lockfileSha256: lockfileSha256(),
    dshVersion: BASE_DSH_VERSION,
    pnpmVersion: BASE_PNPM_VERSION,
    ...(observed === undefined ? {} : { observedImageId: observed }),
  })
  process.stdout.write('[verify-image] 离线 base 已加载并校验\n')
}

/** 旧版候选镜像是 dangling 且无标签：用候选 Dockerfile 的 ENTRYPOINT 指纹认归属。 */
export function isVerificationCandidateHistory(lines: readonly string[]): boolean {
  return lines.some(
    (line) => line.includes('scripts/ts/docker-verify.ts') && line.includes('--inside'),
  )
}

function gcCandidateIds(): string[] {
  const listed = dockerText([
    'image',
    'ls',
    '--filter',
    'label=forgeloop.verification.candidate=1',
    '--format',
    '{{.ID}}',
  ])
  const ids = new Set(listed.split(/\s+/u).filter((value) => value !== ''))
  const dangling = dockerText(['image', 'ls', '--filter', 'dangling=true', '--format', '{{.ID}}'])
  for (const id of new Set(dangling.split(/\s+/u).filter((value) => value !== ''))) {
    const history = dockerText(['history', '--no-trunc', '--format', '{{.CreatedBy}}', id])
    if (isVerificationCandidateHistory(history.split('\n'))) ids.add(id)
  }
  return [...ids]
}

/** 只清理带归属标签或带候选 Dockerfile 指纹、且未被任何容器使用的验证候选镜像。 */
function gc(): void {
  let removed = 0
  let skipped = 0
  for (const id of gcCandidateIds()) {
    const used = dockerText(['ps', '-a', '--filter', `ancestor=${id}`, '--format', '{{.ID}}'])
    if (used !== '') {
      skipped += 1
      continue
    }
    try {
      dockerText(['image', 'rm', id])
      removed += 1
    } catch {
      continue
    }
  }
  process.stdout.write(
    `[verify-image] 已清理 ${removed} 个未被使用的验证候选镜像；跳过 ${skipped} 个仍被容器占用的\n`,
  )
}

const [command, argument] = process.argv.slice(2)
if (!import.meta.main) {
  // 被测试或其它模块导入时只导出纯函数
} else if (command === 'build-base') {
  const pin = buildBase()
  process.stdout.write(`[verify-image] base 已固定：${pin.tag} ${pin.imageId}\n`)
} else if (command === 'check') {
  verify()
} else if (command === 'check-static') {
  verifyStatic()
} else if (command === 'gc') {
  gc()
} else if (command === 'save') {
  save()
} else if (command === 'load') {
  if (argument === undefined)
    throw new Error('用法：node scripts/ts/verification-image.ts load <tar>')
  load(argument)
} else {
  process.stdout.write(
    '用法：node scripts/ts/verification-image.ts <build-base|check|check-static|save|load <tar>|gc>\n',
  )
}
