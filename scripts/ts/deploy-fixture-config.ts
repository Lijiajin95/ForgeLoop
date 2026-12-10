import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RawConfig } from '../../packages/forgeloop/src/config.js'

export interface RealOpsConfigInput {
  readonly projectPath: string
  readonly recordsRoot: string
  readonly serverLog: string
  readonly targetDir: string
  readonly installScript: string
  readonly checkScript: string
  readonly restartScript: string
  readonly agentProvider: string
  readonly agentModel: string
  readonly toolKind: string
  readonly interrupt: boolean
}

export function realOpsRuntimeConfig(input: RealOpsConfigInput): RawConfig {
  return {
    project: 'real-ops',
    projectPath: input.projectPath,
    activeRoots: [
      'src/',
      'scripts/',
      'docs/',
      'evidence/',
      'server.mjs',
      'README.md',
      'package.json',
    ],
    recordsRoot: input.recordsRoot,
    pollSeconds: 2,
    owner: 'real-ops-e2e',
    autoAdvance: true,
    ops: {
      enabled: true,
      intervalSeconds: 30,
      resources: [{ id: 'svc', kind: 'app', label: 'M1 受控服务' }],
      artifacts: [
        {
          id: 'svc',
          label: 'M1 受控服务',
          logs: [{ id: 'svc-log', path: input.serverLog }],
        },
      ],
      checks: [
        {
          id: 'svc-health',
          resourceId: 'svc',
          command: ['node', input.checkScript],
          timeoutSeconds: 15,
          severity: 'major',
        },
      ],
      actions: [
        {
          id: 'restart-svc',
          resourceId: 'svc',
          command: ['node', input.restartScript],
          params: [],
          timeoutSeconds: 20,
          auto: true,
          verifyCheckId: 'svc-health',
        },
      ],
    },
    autonomy: {
      enabled: true,
      allowAnySource: true,
      allowCodeCommit: true,
      requireOwner: false,
      // 提交检查必须是真正验证候选的命令；失败时不得提交（config 只读 autonomy.commitCheckCommand）。
      commitCheckCommand: ['node', 'scripts/check.mjs'],
    },
    formalTestTimeoutSeconds: 900,
    candidateBuildCommand: ['node', '-e', 'process.exit(0)'],
    candidatePackageCommand: ['node', 'scripts/package.mjs'],
    candidateArtifactPath: 'dist/artifact.json',
    candidateVersionFile: 'package.json',
    failureRoundsPerGrant: 3,
    maxVerificationAttempts: 3,
    maxTaskAttempts: 3,
    agent: {
      provider: input.agentProvider,
      model: input.agentModel,
      timeoutSeconds: 2400,
      maxTurnSeconds: 2400,
    },
    deployments: {
      enabled: true,
      verifyTimeoutSeconds: input.interrupt ? 35 : 120,
      alerts: { webhook: 'http://127.0.0.1:9/unreachable', timeoutSeconds: 5 },
      tools: [
        {
          id: 'ops-install',
          kind: input.toolKind,
          path: input.installScript,
          capabilities: ['preflight', 'apply', 'status', 'rollback', 'data-rollback'],
          timeoutSeconds: 120,
        },
      ],
      targets: [
        {
          id: 'ops-target',
          toolId: 'ops-install',
          requirementId: '',
          autoDeliver: true,
          approval: 'auto',
          params: { target: input.targetDir },
        },
      ],
    },
  }
}

export function realModelProjectSkeleton(projectDir: string): void {
  writeFileSync(
    join(projectDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'forgeloop-real-model',
        private: true,
        version: '1.0.0',
        workspaces: ['packages/*'],
      },
      null,
      2,
    )}\n`,
  )
  mkdirSync(join(projectDir, 'packages', 'forgeloop'), { recursive: true })
  writeFileSync(
    join(projectDir, 'packages', 'forgeloop', 'package.json'),
    `${JSON.stringify(
      {
        name: 'forgeloop-dsh',
        version: '1.0.0',
        scripts: {
          check:
            "node -e \"const fs=require('node:fs');const p=require('node:path').resolve(process.cwd(),'../..','docs/real-model-e2e.md');const t=fs.readFileSync(p,'utf8');if(!t.includes('real model e2e ok')){console.log('missing');process.exit(1)}console.log('real-model-e2e-ok')\"",
        },
      },
      null,
      2,
    )}\n`,
  )
}

export interface RealModelDeployConfigInput {
  readonly toolPath: string
  readonly targetDir: string
  readonly rollbackKeep: number
  readonly toolKind: string
}

export function realModelDeployConfig(input: RealModelDeployConfigInput): RawConfig {
  return {
    candidateBuildCommand: ['node', '-e', 'process.exit(0)'],
    candidatePackageCommand: ['node', 'scripts/package.mjs'],
    candidateArtifactPath: 'dist/artifact.json',
    candidateVersionFile: 'package.json',
    deployments: {
      enabled: true,
      alerts: { webhook: 'http://127.0.0.1:9/unreachable', timeoutSeconds: 5 },
      tools: [
        {
          id: 'real-model-tool',
          kind: input.toolKind,
          path: input.toolPath,
          capabilities: ['preflight', 'apply', 'status', 'rollback', 'data-rollback'],
          timeoutSeconds: 60,
        },
      ],
      targets: [
        {
          id: 'real-model-target',
          toolId: 'real-model-tool',
          requirementId: '',
          approval: 'auto',
          autoDeliver: true,
          params: { target: input.targetDir },
          rollback: { keep: input.rollbackKeep },
        },
      ],
    },
  }
}
