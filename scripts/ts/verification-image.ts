import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '../..')

export const BASE_PIN_PATH = 'scripts/docker/verification/base-pin.json'
export const BASE_DOCKERFILE = 'scripts/docker/verification/Dockerfile.base'
export const CANDIDATE_DOCKERFILE = 'scripts/docker/verification/Dockerfile'
export const BASE_NODE_IMAGE =
  'node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c'
export const BASE_DSH_VERSION = '0.3.0-rc.2'
export const BASE_PNPM_VERSION = '11.28.5'

export interface VerificationImagePin {
  readonly tag: string
  readonly imageId: string
  readonly nodeImage: string
  readonly dshVersion: string
  readonly pnpmVersion: string
  readonly lockfileSha256: string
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

export function lockfileSha256(root = ROOT): string {
  return createHash('sha256')
    .update(readFileSync(join(root, 'pnpm-lock.yaml')))
    .digest('hex')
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
  const lockfileSha256Value = text(record['lockfileSha256'])
  const builtAt = text(record['builtAt'])
  if (
    tag === undefined ||
    imageId === undefined ||
    !IMAGE_ID.test(imageId) ||
    nodeImage === undefined ||
    !nodeImage.includes('@sha256:') ||
    dshVersion === undefined ||
    pnpmVersion === undefined ||
    lockfileSha256Value === undefined ||
    !/^[0-9a-f]{64}$/u.test(lockfileSha256Value) ||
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
    lockfileSha256: lockfileSha256Value,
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

export function loadImagePin(root = ROOT): VerificationImagePin {
  const path = join(root, BASE_PIN_PATH)
  if (!existsSync(path)) {
    throw new Error(`验证镜像 base 未固定：缺少 ${BASE_PIN_PATH}；先运行 just verify-image-build`)
  }
  const pin = parseImagePin(readFileSync(path, 'utf8'))
  if (pin === null) {
    throw new Error(`验证镜像 base pin 无法解析：${BASE_PIN_PATH}`)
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
  return ['--build-arg', `BASE_IMAGE=${pin.repoDigest ?? pin.imageId}`]
}

function dockerText(args: readonly string[]): string {
  const result = spawnSync('docker', args, { cwd: ROOT, encoding: 'utf8' })
  if (result.error !== undefined)
    throw new Error(`docker ${args[0] ?? ''} 无法执行：${result.error.message}`)
  if (result.status !== 0) throw new Error(`docker ${args.join(' ')} 失败：${result.stderr.trim()}`)
  return result.stdout.trim()
}

function buildBase(): VerificationImagePin {
  const tag = 'forgeloop-verification-base:0.3.0-rc.2'
  const npmRegistry = process.env['FORGELOOP_VERIFICATION_NPM_REGISTRY']?.trim() ?? ''
  const aptMirror = process.env['FORGELOOP_VERIFICATION_APT_MIRROR']?.trim() ?? ''
  const context = mkdtempSync(join(tmpdir(), 'forgeloop-base-'))
  try {
    dockerText([
      'build',
      '--file',
      join(ROOT, BASE_DOCKERFILE),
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
  const pin: VerificationImagePin = {
    tag,
    imageId,
    nodeImage: BASE_NODE_IMAGE,
    dshVersion: BASE_DSH_VERSION,
    pnpmVersion: BASE_PNPM_VERSION,
    lockfileSha256: lockfileSha256(),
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

function save(): void {
  const pin = loadImagePin()
  verify()
  const artifact = join(ROOT, 'reports', 'verification-base', `${pin.tag.replace(':', '-')}.tar`)
  dockerText(['save', '--output', artifact, pin.imageId])
  const digest = createHash('sha256').update(readFileSync(artifact)).digest('hex')
  writeFileSync(`${artifact}.sha256`, `${digest}\n`)
  process.stdout.write(`[verify-image] 已离线导出 ${artifact}（sha256 ${digest}）\n`)
}

function load(archive: string): void {
  const pin = loadImagePin()
  const digestFile = `${archive}.sha256`
  if (!existsSync(digestFile)) throw new Error(`离线工件缺少摘要文件：${digestFile}`)
  const expected = readFileSync(digestFile, 'utf8').trim()
  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex')
  if (expected !== actual) throw new Error('离线 base 工件摘要与摘要文件不一致')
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

const [command, argument] = process.argv.slice(2)
if (!import.meta.main) {
  // 被测试或其它模块导入时只导出纯函数
} else if (command === 'build-base') {
  const pin = buildBase()
  process.stdout.write(`[verify-image] base 已固定：${pin.tag} ${pin.imageId}\n`)
} else if (command === 'check') {
  verify()
} else if (command === 'save') {
  save()
} else if (command === 'load') {
  if (argument === undefined)
    throw new Error('用法：node scripts/ts/verification-image.ts load <tar>')
  load(argument)
} else {
  process.stdout.write(
    '用法：node scripts/ts/verification-image.ts <build-base|check|save|load <tar>>\n',
  )
}
