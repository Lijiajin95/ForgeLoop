import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Queue, verifyProtection } from './branch-queue.ts'
import { acquireMergeLock, MergeBusy } from './merge-lock.ts'
import { errorOf, requireValue } from './support/runtime.ts'
import { ghApi, readOriginRepo, readRemoteBranchSha } from './ci-gate.ts'
import { advance, syncMain } from './worktree-remote.ts'
import { git, ensureClean, inspectTask } from './worktree-local.ts'

function repoRoot() {
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel')
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  if (common !== join(root, '.git') || git(root, 'branch', '--show-current') !== 'main')
    throw new Error('请从主工作树 main 运行')
  return { root, common, repo: requireValue(readOriginRepo(), 'GitHub origin') }
}

export function processOne(q: Queue, root: string, repo: string) {
  const t = q.first()
  if (!t) return false
  if (t.repo !== repo) throw new Error('仓库身份已改变')
  ensureClean(root)
  verifyProtection(ghApi('repos/' + repo + '/branches/main/protection'))
  try {
    const state = advance(root, q, t)
    console.log('[归并]', t.branch, t.sha.slice(0, 12), state)
    return state === 'wait'
  } catch (error) {
    const message = errorOf(error).message
    const active = q.pending().find((x) => x.id === t.id)
    if (active) q.update({ ...active, blocked: message })
    console.error('[归并] 已保留 ' + t.branch + '，' + message)
    return false
  }
}

function drain(q: Queue, context: ReturnType<typeof repoRoot>, branch: string) {
  const { root, common, repo } = context
  let submitted = branch === '--resume'
  const deadline = Date.now() + 8 * 3600_000
  for (;;) {
    if (Date.now() > deadline)
      throw new Error('等待超时，已保留任务，执行 just worktree-resume 继续')
    let pause = true
    try {
      const lock = acquireMergeLock(common)
      try {
        if (!submitted) {
          const existing = q.pending().find((t) => t.branch === branch)
          if (existing) {
            q.update({ ...existing, blocked: '' })
          } else {
            const task = inspectTask(root, branch, repo)
            if (readRemoteBranchSha(repo, branch) !== task.sha)
              throw new Error('请先按授权推送准确的任务分支')
            q.submit(task)
          }
          submitted = true
        }
        const pending = q.pending()
        if (!pending.some((t) => t.blocked === '')) {
          if (pending.length > 0) throw new Error('仍有阻塞任务，请用 just worktree-status 查看')
          console.log('[归并] 队列已完成')
          return
        }
        pause = processOne(q, root, repo)
      } finally {
        lock.release()
      }
    } catch (error) {
      if (!(error instanceof MergeBusy)) throw error
    }
    if (pause) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000)
  }
}

function run(branch: string) {
  const { root, common, repo } = repoRoot()
  const q = new Queue(common)
  try {
    if (branch === '--status') {
      console.log(JSON.stringify(q.pending(), null, 2))
      return
    }
    if (branch === '--withdraw' || branch === '--sync') {
      const lock = acquireMergeLock(common)
      try {
        if (branch === '--withdraw') q.withdraw(process.argv[3] ?? '', process.argv[4] ?? '')
        else {
          verifyProtection(ghApi('repos/' + repo + '/branches/main/protection'))
          const head = syncMain(root, repo)
          if (head === null) throw new Error('当前主线仍在验证')
          console.log('main', head)
        }
      } finally {
        lock.release()
      }
      return
    }
    drain(q, { root, common, repo }, branch)
  } finally {
    q.close()
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run(process.argv[2] ?? '')
  } catch (error) {
    console.error('[worktree-merge] ' + errorOf(error).message)
    process.exitCode = 1
  }
}
