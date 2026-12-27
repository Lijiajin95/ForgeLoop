import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, unlinkSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { sha256OfBytes } from '../src/domain/delivery.js'
import * as logs from '../src/runtime/log-tail.js'
import { readArtifactLog, readArtifactState } from '../src/runtime/ops-artifacts.js'
import { sendOpsHeartbeat } from '../src/runtime/ops-heartbeat.js'
import { OpsMonitor } from '../src/runtime/ops-monitor.js'
import { collectMonitorSnapshot } from '../src/runtime/monitor.js'

const now = new Date('2026-12-10T00:00:00Z')
let root: string
let repo: Repository
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-monitor-'))
  repo = new Repository(Database.open(join(root, 'records.sqlite')))
})
afterEach(() => {
  vi.restoreAllMocks()
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
})
function settings() {
  return resolveConfig(
    {
      project: 'checkout',
      projectPath: root,
      recordsRoot: join(root, '.forgeloop'),
      dshProfilesRoot: join(root, 'profiles'),
      ops: {
        enabled: true,
        resources: [{ id: 'api', label: 'Invoice API', kind: 'app' }],
        artifacts: [
          { id: 'audit', logs: [{ id: 'archive', path: 'audit.log', errorPattern: 'ERROR' }] },
          { id: 'unconfigured', profile: 'test', entryFiles: [] },
          { id: 'single', profile: 'test', entryFiles: ['index.js'] },
        ],
        monitor: {
          enabled: true,
          heartbeat: { url: 'http://127.0.0.1:1/test', method: 'POST', timeoutSeconds: 1 },
          processes: [{ id: 'api', resourceId: 'api', match: 'fl-test-missing-process' }],
        },
      },
    },
    root,
  )
}

it('does not claim a match without an entry point and verifies a single configured entry by digest', async () => {
  const config = settings()
  const installed = join(config.dshProfilesRoot, 'test', 'node_modules', 'forgeloop-dsh')
  mkdirSync(installed, { recursive: true })
  const script = 'export const invoice=1'
  writeFileSync(
    join(installed, 'package.json'),
    JSON.stringify({ name: 'forgeloop-dsh', version: '2.3.0' }),
  )
  writeFileSync(join(installed, 'index.js'), script)
  writeFileSync(
    join(installed, 'runtime-identity.json'),
    JSON.stringify({
      kind: 'forgeloop-runtime-identity',
      version: '2.3.0',
      pid: process.pid,
      indexSha256: sha256OfBytes(Buffer.from(script)),
    }),
  )
  const unset = await readArtifactState(config, 'unconfigured')
  expect(unset).toMatchObject({
    ok: true,
    data: { runtime: { identityPresent: true, matchesInstalled: false } },
  })
  if (unset.ok) expect(unset.data.runtime?.detail).toContain('未配置入口文件')
  expect(await readArtifactState(config, 'single')).toMatchObject({
    ok: true,
    data: { runtime: { matchesInstalled: true } },
  })
  writeFileSync(join(installed, 'index.js'), 'export const invoice=2')
  expect(await readArtifactState(config, 'single')).toMatchObject({
    ok: true,
    data: { runtime: { matchesInstalled: false } },
  })
})

it('preserves a tail already read when the file rotates out before metadata collection', () => {
  const config = settings()
  writeFileSync(join(root, 'audit.log'), 'ready\nERROR disconnected\n')
  const read = logs.readLogTail
  vi.spyOn(logs, 'readLogTail').mockImplementationOnce((path, maxBytes) => {
    const result = read(path, maxBytes)
    unlinkSync(path)
    return result
  })
  expect(readArtifactLog(config, { artifactId: 'audit', logId: 'archive' })).toMatchObject({
    ok: true,
    data: { sizeBytes: 0, modifiedAt: '', errorMatches: 1, lines: ['ready', 'ERROR disconnected'] },
  })
})
it('bounds heartbeat errors and records only the endpoint origin', async () => {
  const failure = 'connection refused: ' + 'x'.repeat(400)
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error(failure))
  const result = await sendOpsHeartbeat({
    url: 'https://example.test/events/private',
    project: 'checkout',
    at: now,
    status: 'healthy',
    issues: 0,
    timeoutSeconds: 1,
    method: 'GET',
  })
  expect(result).toEqual({
    ok: false,
    status: 0,
    error: '心跳上报失败（https://example.test）：' + failure.slice(0, 300) + '…',
  })
})
it('preserves a signalled process collection and suppresses heartbeat when the scan is cancelled during diagnosis', async () => {
  const config = settings()
  const controller = new AbortController()
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected delivery'))
  const snapshot = await collectMonitorSnapshot({ config, repo, now, signal: controller.signal })
  expect(snapshot.processes).toMatchObject([
    { id: 'api', resourceId: 'api', match: 'fl-test-missing-process' },
  ])
  const monitor = new OpsMonitor({
    config,
    repo,
    now: () => now,
    runner: {
      run: (request) => {
        controller.abort()
        return Promise.resolve({
          status: 'error',
          reason: 'cancelled',
          text: '',
          sessionId: 's',
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        })
      },
    },
  })
  const result = await monitor.scan(controller.signal)
  expect(result).toMatchObject({
    scanned: true,
    status: 'error',
    errors: ['主动监控未完成：cancelled'],
  })
  expect(fetch).not.toHaveBeenCalled()
  expect(repo.getMeta('ops_heartbeat_last')).toBeNull()
})
