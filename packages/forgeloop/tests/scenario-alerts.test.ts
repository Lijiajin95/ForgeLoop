import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig, type ForgeLoopConfig, type RawConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { OpsMonitor } from '../src/runtime/ops-monitor.js'
import { readArtifactLog } from '../src/runtime/ops-artifacts.js'
import {
  OPS_DIAGNOSED,
  actionArgv,
  validateOpsCatalog,
  type OpsAction,
  type OpsCatalog,
} from '../src/domain/ops.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { parseJsonRecord, requireValue } from './support/runtime.js'

const PROJECT = 'forgeloop'
const clock = new Date('2026-11-02T10:00:00.000Z')
let dir = ''
let repository: Repository
let server: Server | null = null
let bodies: string[] = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-scenario-alerts-'))
  repository = new Repository(Database.open(join(dir, '.forgeloop', 'records.sqlite')))
  bodies = []
})

afterEach(async () => {
  repository.close()
  if (server !== null) {
    const closing = server
    await new Promise<void>((resolve) => closing.close(() => resolve()))
  }
  server = null
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

async function listen(): Promise<string> {
  const next = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8')
    })
    request.on('end', () => {
      if (request.method === 'POST' && raw !== '') bodies.push(raw)
      response.writeHead(204)
      response.end()
    })
  })
  server = next
  await new Promise<void>((resolve) => next.listen(0, '127.0.0.1', resolve))
  const address = next.address()
  if (address === null || typeof address === 'string') throw new Error('测试服务器地址不可用')
  return `http://127.0.0.1:${address.port}/heartbeat`
}

function runnerOf(text: string, status: AgentRunResult['status'] = 'completed') {
  return {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return Promise.resolve({
        status,
        text,
        sessionId: 'session-monitor',
        reason: status === 'completed' ? '' : 'fake failure',
        transcriptPath: request.transcriptPath,
        durationMs: 1,
        toolCalls: [],
      })
    },
  }
}

function monitorConfig(heartbeatUrl: string): ForgeLoopConfig {
  const raw: RawConfig = {
    project: PROJECT,
    projectPath: dir,
    recordsRoot: join(dir, '.forgeloop'),
    dshProfilesRoot: join(dir, 'profiles'),
    ops: {
      enabled: true,
      intervalSeconds: 60,
      resources: [{ id: 'web', kind: 'app', label: '页面' }],
      checks: [
        {
          id: 'web-health',
          resourceId: 'web',
          command: ['node', '-e', 'process.exit(0)'],
          timeoutSeconds: 5,
          severity: 'major',
        },
      ],
      actions: [
        {
          id: 'restart-web',
          resourceId: 'web',
          command: ['node', '-e', 'process.exit(0)', '{mode}'],
          params: [{ name: 'mode', values: ['graceful', 'force'] }],
          timeoutSeconds: 5,
          auto: true,
          verifyCheckId: 'web-health',
        },
      ],
      monitor: {
        enabled: true,
        intervalSeconds: 60,
        heartbeat: { url: heartbeatUrl, method: 'POST', timeoutSeconds: 2 },
      },
    },
  }
  return resolveConfig(raw, dir)
}

describe('monitor alerts and catalog boundaries', () => {
  it('posts critical scan facts and persists the auto authorization summary', async () => {
    const report = JSON.stringify({
      status: 'critical',
      summary: '磁盘将满',
      issues: [
        {
          key: 'disk-full',
          resource_id: 'web',
          severity: 'critical',
          title: '磁盘将满',
          impact: '写入失败',
          facts: ['剩余 1%'],
          hypotheses: [{ statement: '日志增长', confidence: 'medium' }],
          proposed_action: { action_id: 'restart-web', params: { mode: 'graceful' } },
          decision_required: false,
          fix_required: false,
          alert: false,
          summary: '按目录重启 Web',
        },
      ],
    })
    const monitor = new OpsMonitor({
      config: monitorConfig(await listen()),
      repo: repository,
      runner: runnerOf(report),
      now: () => clock,
    })
    const outcome = await monitor.scan()
    expect(outcome).toMatchObject({ scanned: true, status: 'critical', issues: 1, opened: 1 })
    expect(outcome.errors).toEqual([])
    const heartbeat = parseJsonRecord(requireValue(bodies[0]))
    expect(heartbeat).toMatchObject({ project: PROJECT, status: 'critical', issues: 1 })
    expect(heartbeat['at']).toBe(clock.toISOString())
    const event = requireValue(repository.listOpsEvents(PROJECT)[0])
    expect(event.state).toBe(OPS_DIAGNOSED)
    expect(event.decision).toBe('auto')
    expect(repository.opsObservations(event.eventId).map((item) => item.summary)).toContain(
      '按目录自动授权处置 restart-web（ops-action:auto:restart-web）',
    )
    expect(monitor.summary().heartbeat).toMatchObject({
      configured: true,
      at: clock.toISOString(),
      ok: true,
    })
  })

  it('reports a failed scan outcome to the heartbeat with zero issues', async () => {
    const monitor = new OpsMonitor({
      config: monitorConfig(await listen()),
      repo: repository,
      runner: runnerOf('', 'error'),
      now: () => clock,
    })
    const outcome = await monitor.scan()
    expect(outcome).toMatchObject({ scanned: true, status: 'error', issues: 0 })
    expect(outcome.errors.join(' ')).toContain('未完成')
    const heartbeat = parseJsonRecord(requireValue(bodies[0]))
    expect(heartbeat).toMatchObject({ project: PROJECT, status: 'error', issues: 0 })
    expect(monitor.summary()).toMatchObject({
      status: 'error',
      heartbeat: { at: clock.toISOString(), ok: true },
    })
    expect(repository.listOpsEvents(PROJECT)).toEqual([])
  })

  it('substitutes repeated placeholders literally without expanding enumerated values', () => {
    const action: OpsAction = {
      id: 'deploy-web',
      resourceId: 'web',
      command: ['apply', '--mode', '{mode}', '--ticket', '{ticket}', '--again', '{mode}'],
      params: [
        { name: 'mode', values: ['safe', '{ticket}'] },
        { name: 'ticket', values: ['T-1'] },
      ],
      timeoutSeconds: 5,
      auto: false,
      verifyCheckId: 'web-health',
    }
    const catalog: OpsCatalog = {
      resources: [{ id: 'web', kind: 'app', label: '页面' }],
      checks: [
        {
          id: 'web-health',
          resourceId: 'web',
          command: ['true'],
          timeoutSeconds: 5,
          severity: 'major',
        },
      ],
      actions: [action],
    }
    expect(() => {
      validateOpsCatalog(catalog)
    }).not.toThrow()
    expect(actionArgv(action, { mode: '{ticket}', ticket: 'T-1' })).toEqual([
      'apply',
      '--mode',
      '{ticket}',
      '--ticket',
      'T-1',
      '--again',
      '{ticket}',
    ])
    expect(() => actionArgv(action, { mode: 'safe' })).toThrow('缺少参数：ticket')
  })

  it('stops artifact log lines at the text budget and returns none when filtered out', () => {
    mkdirSync(join(dir, 'logs'), { recursive: true })
    const lines = Array.from(
      { length: 120 },
      (_, index) => `L${String(index).padStart(3, '0')}-${'x'.repeat(495)}`,
    )
    writeFileSync(join(dir, 'logs', 'budget.log'), `${lines.join('\n')}\n`, 'utf8')
    const config = resolveConfig(
      {
        project: 'testproj',
        projectPath: dir,
        recordsRoot: join(dir, '.forgeloop'),
        dshProfilesRoot: join(dir, 'profiles'),
        ops: {
          enabled: true,
          monitor: { enabled: true },
          artifacts: [{ id: 'budget', logs: [{ id: 'run', path: 'logs/budget.log' }] }],
        },
      },
      dir,
    )
    const read = readArtifactLog(config, { artifactId: 'budget', logId: 'run', lines: 500 })
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.data.totalLines).toBe(120)
    expect(read.data.lines).toHaveLength(119)
    expect(read.data.lines[0]?.startsWith('L001-')).toBe(true)
    expect(read.data.lines.at(-1)?.startsWith('L119-')).toBe(true)
    expect(read.data.lines.some((line) => line.startsWith('L000-'))).toBe(false)
    expect(read.data.lines.reduce((sum, line) => sum + line.length, 0)).toBe(59_500)
    const none = readArtifactLog(config, {
      artifactId: 'budget',
      logId: 'run',
      contains: 'no-such-line',
    })
    expect(none).toMatchObject({
      ok: true,
      data: { totalLines: 120, matchedLines: 0, lines: [] },
    })
  })
})
