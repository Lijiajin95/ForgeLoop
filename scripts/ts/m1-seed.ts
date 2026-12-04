#!/usr/bin/env node
/**
 * M1-1 种子证据（不调用模型）：把当前插件打成 tarball，装进隔离 profile，
 * 启动真实 DSH 宿主，从运行进程写出的 runtime-identity.json 核对版本与进程身份，
 * 并把证据归档到 reports/m1/seed-<stamp>/。
 *
 * 用法：node scripts/ts/m1-seed.ts
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pnpmLaunch, terminate } from './platform.ts'

import { requireVerificationContainer } from './verification-container.ts'
import { numberFieldOf, parseJsonRecord, stringFieldOf } from './support/runtime.ts'

requireVerificationContainer()

const ROOT = resolve(import.meta.dirname, '../..')
const PROFILE = 'm1-seed'
const DSH_CLI = process.env['FORGELOOP_DSH_CLI']?.trim() ?? ''
const PATCH = process.env['FORGELOOP_REAL_MODEL_PATCH']?.trim() ?? ''

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

interface Site {
  readonly root: string
  readonly home: string
  readonly project: string
  readonly records: string
  readonly config: string
  readonly tarball: string
  readonly tarballSha256: string
  readonly version: string
}

function dshCommand(args: string[]): {
  file: string
  args: string[]
  spawnOptions?: { shell: boolean }
} {
  return DSH_CLI
    ? { file: process.execPath, args: [DSH_CLI, ...args] }
    : { file: 'dsh', args, spawnOptions: { shell: process.platform === 'win32' } }
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms))
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const port = numberFieldOf(server.address(), '监听端口')
      server.close(() => {
        done(port)
      })
    })
  })
}

function prepare(): Site {
  const root = mkdtempSync(join(tmpdir(), 'forgeloop-m1-seed-'))
  const home = join(root, 'dsh-home')
  const project = join(root, 'project')
  const records = join(root, 'records')
  const config = join(root, 'forgeloop.json')
  mkdirSync(home, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(records, { recursive: true })
  const build = pnpmLaunch(['--filter', 'forgeloop-dsh', 'run', 'build'])
  execFileSync(build.file, [...build.args], {
    cwd: ROOT,
    stdio: 'inherit',
    ...build.spawnOptions,
  })
  const pack = pnpmLaunch(['pack', '--json', '--pack-destination', root])
  const packedOutput = execFileSync(pack.file, [...pack.args], {
    cwd: join(ROOT, 'packages', 'forgeloop'),
    encoding: 'utf8',
    ...pack.spawnOptions,
  })
  const packed = parseJsonRecord(packedOutput, 'pnpm pack 输出')
  const tarball = resolve(stringFieldOf(packed, 'filename'))
  const tarballSha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')
  const version = stringFieldOf(
    parseJsonRecord(
      readFileSync(join(ROOT, 'packages/forgeloop/package.json'), 'utf8'),
      '插件包清单',
    ),
    'version',
  )
  writeFileSync(
    config,
    `${JSON.stringify(
      {
        project: 'm1-seed',
        projectPath: project,
        recordsRoot: records,
        deployments: { enabled: false },
      },
      null,
      2,
    )}\n`,
  )
  return { root, home, project, records, config, tarball, tarballSha256, version }
}

async function waitForIdentity(
  identityPath: string,
  failures: string[],
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline && !existsSync(identityPath)) await sleep(500)
  if (!existsSync(identityPath)) {
    failures.push('宿主启动后没有写出 runtime-identity.json')
    return {}
  }
  return parseJsonRecord(readFileSync(identityPath, 'utf8'), '运行身份')
}

function collectIdentityFailures(
  identity: Record<string, unknown>,
  site: Site,
  host: { readonly child: ChildProcess },
  failures: string[],
): void {
  if (textOf(identity['version']) !== site.version) {
    failures.push(`运行身份版本与安装包不一致：${String(identity['version'])} != ${site.version}`)
  }
  if (Number(identity['pid'] ?? 0) !== (host.child.pid ?? 0)) {
    failures.push(
      `运行身份 pid 与宿主进程不一致：${String(identity['pid'])} != ${String(host.child.pid)}`,
    )
  }
  try {
    process.kill(Number(identity['pid'] ?? host.child.pid ?? 0), 0)
  } catch {
    failures.push('运行身份记录的进程已不在运行')
  }
  const startedAt = Date.parse(textOf(identity['startedAt']))
  if (!Number.isFinite(startedAt)) failures.push('运行身份缺少可信启动时间')
  for (const field of ['indexSha256', 'serviceSha256', 'clientSha256']) {
    if (!/^[0-9a-f]{64}$/.test(textOf(identity[field]))) {
      failures.push(`运行身份缺少 ${field}`)
    }
  }
  if (!/^[0-9a-f]{64}$/.test(textOf(identity['artifactSha256']))) {
    failures.push('运行身份缺少本次制品摘要（artifact.sha256 未写入）')
  }
}

interface Evidence {
  readonly dir: string
  readonly site: Site
  readonly port: number
  readonly hostPid: number | undefined
  readonly identityPath: string
  readonly identity: Record<string, unknown>
  readonly failures: readonly string[]
}

function writeEvidence(input: Evidence): void {
  mkdirSync(input.dir, { recursive: true })
  writeFileSync(join(input.dir, 'identity.json'), `${JSON.stringify(input.identity, null, 2)}\n`)
  // 归档要能独立复核：宿主日志与生效配置一起复制，不依赖临时目录。
  for (const name of ['host.log', 'forgeloop.json']) {
    const from = join(input.site.root, name)
    if (existsSync(from)) writeFileSync(join(input.dir, name), readFileSync(from))
  }
  writeFileSync(
    join(input.dir, 'summary.json'),
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(),
        pluginVersion: input.site.version,
        tarball: input.site.tarball,
        tarballSha256: input.site.tarballSha256,
        profile: PROFILE,
        port: input.port,
        hostPid: input.hostPid,
        identityPath: input.identityPath,
        identity: input.identity,
        failures: input.failures,
      },
      null,
      2,
    )}\n`,
  )
  writeFileSync(
    join(input.dir, 'index.md'),
    [
      '# M1-1 种子安装与运行身份',
      '',
      `- 插件 tarball：${input.site.tarball} sha256 ${input.site.tarballSha256}`,
      `- 隔离 profile：${PROFILE}，DSH_HOME=${input.site.home}`,
      `- 宿主 pid：${String(input.hostPid)}，端口 ${String(input.port)}`,
      `- 运行身份文件：${input.identityPath}`,
      '',
      '## 核对',
      '',
      '- 版本、pid、启动时间、入口/服务/客户端摘要均来自运行进程写出的文件，不是计划值。',
      `- 失败项：${input.failures.length === 0 ? '无' : input.failures.join('；')}`,
      '',
    ].join('\n'),
  )
}

async function main(): Promise<void> {
  const site = prepare()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DSH_HOME: site.home,
    FORGELOOP_CONFIG: site.config,
  }
  const created = dshCommand([
    '--profile',
    PROFILE,
    '--from-default-profile',
    'web',
    '--dump-config',
  ])
  execFileSync(created.file, created.args, { cwd: ROOT, env, stdio: 'ignore' })
  const add = dshCommand(['plugin', '--profile', PROFILE, 'add', '--offline', site.tarball])
  execFileSync(add.file, add.args, { cwd: ROOT, env, stdio: 'ignore' })
  // 安装器职责：把本次制品摘要写进安装目录，运行身份据此报告实际装载的制品。
  const installedRoot = join(site.home, 'profiles', PROFILE, 'node_modules', 'forgeloop-dsh')
  if (!existsSync(installedRoot)) throw new Error(`profile ${PROFILE} 没有安装 forgeloop-dsh`)
  writeFileSync(join(installedRoot, 'artifact.sha256'), `${site.tarballSha256}\n`)

  const port = await freePort()
  const spec = dshCommand([
    '--profile',
    PROFILE,
    ...(PATCH ? ['--patch', PATCH] : []),
    '--port',
    String(port),
    '--no-open',
  ])
  const logPath = join(site.root, 'host.log')
  const logFd = openSync(logPath, 'a')
  const child: ChildProcess = spawn(spec.file, spec.args, {
    cwd: ROOT,
    env,
    stdio: ['ignore', logFd, logFd],
    ...(spec.spawnOptions ?? {}),
  })
  const host = { child, logPath }
  const identityPath = join(
    site.home,
    'profiles',
    PROFILE,
    'node_modules',
    'forgeloop-dsh',
    'runtime-identity.json',
  )
  const failures: string[] = []
  try {
    const identity = await waitForIdentity(identityPath, failures)
    collectIdentityFailures(identity, site, host, failures)

    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const dir = join(ROOT, 'reports', 'm1', `seed-${stamp}`)
    writeEvidence({
      dir,
      site,
      port,
      hostPid: host.child.pid,
      identityPath,
      identity,
      failures,
    })
    process.stdout.write(`证据已写入 ${dir}\n${JSON.stringify({ failures })}\n`)
  } finally {
    terminate(host.child)
    closeSync(logFd)
  }
  if (failures.length > 0) process.exitCode = 1
}

await main()
