import { execFileSync } from 'node:child_process'
import { nextAction, verifyProtection, type Queue, type Ticket } from './branch-queue.ts'
import {
  evaluateRun,
  ghApi,
  readJobs,
  readRun,
  readRemoteBranchSha,
  readRuns,
  selectWorkflowRun,
} from './ci-gate.ts'
import { retryInfrastructure } from './ci-dispatch.ts'
import {
  arrayFieldOf,
  errorOf,
  isRecord,
  numberFieldOf,
  recordFieldOf,
  recordOf,
  stringFieldOf,
} from './support/runtime.ts'
import {
  allowRemoval,
  checkWorkspace,
  ensureClean,
  fastForward,
  git,
  removeLocal,
} from './worktree-local.ts'

function apiChange(path: string, method: string, body: Record<string, unknown>) {
  const raw = execFileSync('gh', ['api', path, '--method', method, '--input', '-'], {
    input: JSON.stringify(body),
    encoding: 'utf8',
    timeout: 90000,
  })
  const data: unknown = JSON.parse(raw)
  return recordOf(data)
}

function readRef(root: string, name: string): string {
  for (let attempt = 1; ; attempt++) {
    try {
      return git(root, 'ls-remote', '--heads', 'origin', name)
    } catch (error) {
      if (
        attempt >= 3 ||
        !(error instanceof Error) ||
        !/SSL_ERROR_SYSCALL|connection reset by peer|TLS handshake timeout/iu.test(error.message)
      )
        throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * attempt)
    }
  }
}

function ref(root: string, branch: string): string {
  const name = 'refs/heads/' + branch
  const result = readRef(root, name)
  if (result === '') return ''
  const [hash, path] = result.split('\t')
  if (hash === undefined || path !== name || !/^[a-f0-9]{40}$/.test(hash))
    throw new Error('无法核对远端引用 ' + branch)
  return hash
}

function fetchBranch(root: string, branch: string, expected: string) {
  git(
    root,
    'fetch',
    '--no-tags',
    'origin',
    'refs/heads/' + branch + ':refs/remotes/origin/' + branch,
  )
  if (git(root, 'rev-parse', 'refs/remotes/origin/' + branch) !== expected)
    throw new Error('远端分支已变化 ' + branch)
}

function ancestor(root: string, sha: string, tip: string) {
  return git(root, 'merge-base', sha, tip) === sha
}

export function checkUpdate(data: unknown, head: string, base: string, tree: string) {
  const parents = arrayFieldOf(data, 'parents')
  const observed = recordFieldOf(recordFieldOf(data, 'commit'), 'tree')
  if (
    parents.length !== 2 ||
    stringFieldOf(parents[0], 'sha') !== head ||
    stringFieldOf(parents[1], 'sha') !== base ||
    observed['sha'] !== tree
  )
    throw new Error('远端更新不匹配，保留提交')
}

export function assertPull(data: unknown, t: Ticket, base: string) {
  const pr = recordOf(data)
  const tip = recordFieldOf(pr, 'head')
  const target = recordFieldOf(pr, 'base')
  if (
    pr['number'] !== t.pr ||
    pr['state'] !== 'open' ||
    pr['draft'] !== false ||
    pr['mergeable'] !== true ||
    pr['mergeable_state'] !== 'clean'
  )
    throw new Error('PR 状态不可合并')
  if (
    tip['sha'] !== t.head ||
    tip['ref'] !== t.branch ||
    recordFieldOf(tip, 'repo')['full_name'] !== t.repo ||
    target['ref'] !== 'main' ||
    target['sha'] !== base
  )
    throw new Error('PR 仓库、提交或基线不匹配')
}

function gate(repo: string, branch: string, sha: string, pr = 0) {
  const event = pr === 0 ? 'push' : 'pull_request'
  const selected = selectWorkflowRun(readRuns(repo, sha, branch, event), {
    sha,
    branch,
    event,
    workflow: 'quality.yml',
  })
  if (!selected || selected.status !== 'completed') return 'pending'
  const jobs = readJobs(repo, selected.id, selected.runAttempt)
  const evaluation = evaluateRun({ run: selected, jobs, required: ['quality', 'security'] })
  if (evaluation.state !== 'pass') {
    if (retryInfrastructure(repo, selected)) return 'pending'
    throw new Error(`运行 ${selected.id} 第 ${selected.runAttempt} 次未通过，请核对证据后恢复`)
  }
  if (pr !== 0) {
    const run = ghApi(`repos/${repo}/actions/runs/${selected.id}`)
    const matches = arrayFieldOf(run, 'pull_requests').some(
      (item) => isRecord(item) && item['number'] === pr,
    )
    if (!matches) throw new Error('运行不能绑定目标 PR')
  }
  const latest = readRun(repo, selected.id)
  if (
    latest.runAttempt !== selected.runAttempt ||
    latest.status !== 'completed' ||
    latest.conclusion !== 'success'
  )
    throw new Error('检查期间工作流发生变化')
  if (readRemoteBranchSha(repo, branch) !== sha) throw new Error('检查期间分支发生变化')
  return 'pass'
}

function activeRuns(t: Ticket): boolean {
  const search = new URLSearchParams({ branch: t.branch, per_page: '100' })
  const result = ghApi(`repos/${t.repo}/actions/runs?${search.toString()}`)
  const runs = arrayFieldOf(result, 'workflow_runs')
  if (runs.length === 100) throw new Error('运行清单需进一步核对，保留分支')
  return runs.some((r) => stringFieldOf(r, 'status') !== 'completed')
}

function openPulls(t: Ticket) {
  const value = ghApi('repos/' + t.repo + '/pulls?state=open&per_page=100')
  if (!Array.isArray(value) || value.length === 100) throw new Error('PR 清单不完整')
  const pulls: readonly unknown[] = value
  return pulls
    .filter(
      (p) =>
        recordFieldOf(p, 'head')['ref'] === t.branch ||
        recordFieldOf(p, 'base')['ref'] === t.branch,
    )
    .map((p) => recordOf(p))
}

function ensurePull(root: string, q: Queue, t: Ticket) {
  const body = 'ForgeLoop task ' + t.sha + ' (' + t.branch + ')'
  const pulls = openPulls(t)
  if (pulls.length > 1) throw new Error('其他 PR 正在使用该分支')
  const found = pulls.at(0)
  if (
    found &&
    (found['body'] !== body ||
      recordFieldOf(found, 'head')['sha'] !== t.head ||
      recordFieldOf(recordFieldOf(found, 'head'), 'repo')['full_name'] !== t.repo ||
      found['draft'] !== false ||
      recordFieldOf(found, 'base')['ref'] !== 'main')
  )
    throw new Error('保留未登记的在途 PR')
  checkWorkspace(t)
  const pr =
    found ??
    apiChange('repos/' + t.repo + '/pulls', 'POST', {
      base: 'main',
      head: t.branch,
      body,
      title: git(root, 'show', '-s', '--format=%s', t.sha).slice(0, 200),
    })
  const number = numberFieldOf(pr, 'number')
  q.update({ ...t, pr: number })
  console.log('https://github.com/' + t.repo + '/pull/' + String(number))
}

function verifySource(root: string, t: Ticket, base: string) {
  ensureClean(root)
  checkWorkspace(t)
  if (
    git(root, 'rev-parse', 'HEAD') !== base ||
    readRemoteBranchSha(t.repo, 'main') !== base ||
    ref(root, t.branch) !== t.head
  )
    throw new Error('提交或基线已变化，拒绝写入')
  verifyProtection(ghApi('repos/' + t.repo + '/branches/main/protection'))
}

export function assertUpdate(root: string, t: Ticket, base: string, value: unknown) {
  const pr = recordOf(value)
  const target = recordFieldOf(pr, 'base')
  const head = recordFieldOf(pr, 'head')
  if (
    pr['number'] !== t.pr ||
    pr['draft'] !== false ||
    pr['state'] !== 'open' ||
    head['sha'] !== t.head ||
    head['ref'] !== t.branch ||
    recordFieldOf(head, 'repo')['full_name'] !== t.repo ||
    target['ref'] !== 'main' ||
    recordFieldOf(target, 'repo')['full_name'] !== t.repo
  )
    throw new Error('PR 仓库、提交或状态不允许更新')
  checkUpdateBase(root, base, pr, stringFieldOf(target, 'sha'))
}

class PendingMergeability extends Error {}

function checkUpdateBase(
  root: string,
  base: string,
  pr: Record<string, unknown>,
  recorded: string,
) {
  if (pr['mergeable_state'] === 'dirty' || pr['mergeable'] === false)
    throw new Error('PR 存在合并冲突，请保留现场并核对合并树')
  if (recorded !== base && (!/^[a-f0-9]{40}$/u.test(recorded) || !ancestor(root, recorded, base)))
    throw new Error('PR 基线不是已核验主线的可更新祖先')
  if (pr['mergeable'] === null || pr['mergeable_state'] === 'unknown')
    throw new PendingMergeability('GitHub 尚未确认 PR 可合并状态')
  if (pr['mergeable'] !== true || (recorded !== base && pr['mergeable_state'] !== 'behind'))
    throw new Error('PR 状态不允许更新基线')
}

function updateBranch(root: string, q: Queue, t: Ticket, base: string) {
  git(root, 'merge-tree', '--write-tree', t.head, base)
  for (let attempt = 1; ; attempt++) {
    const pr = ghApi(`repos/${t.repo}/pulls/${t.pr}`)
    try {
      assertUpdate(root, t, base, pr)
      break
    } catch (error) {
      if (!(error instanceof PendingMergeability) || attempt >= 3) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000 * attempt)
    }
  }
  verifySource(root, t, base)
  q.update({ ...t, updating: base })
  apiChange(`repos/${t.repo}/pulls/${t.pr}/update-branch`, 'PUT', { expected_head_sha: t.head })
}

function reconcileUpdate(root: string, q: Queue, t: Ticket, head: string) {
  if (head === t.head) return 'wait'
  const tree = git(root, 'merge-tree', '--write-tree', t.head, t.updating)
  checkUpdate(ghApi('repos/' + t.repo + '/commits/' + head), t.head, t.updating, tree)
  fetchBranch(root, t.branch, head)
  q.update({ ...t, head, updating: '' })
  return 'updated'
}

function merge(root: string, t: Ticket, base: string) {
  verifySource(root, t, base)
  const path = `repos/${t.repo}/pulls/${t.pr}`
  const pr = ghApi(path)
  assertPull(pr, t, base)
  if (openPulls(t).some((p) => p['number'] !== t.pr) || activeRuns(t))
    throw new Error('分支另有在途任务')
  const result = apiChange(path + '/merge', 'PUT', { sha: t.head, merge_method: 'merge' })
  if (result['merged'] !== true) throw new Error('远端未确认合并')
  console.log('GitHub main', stringFieldOf(result, 'sha'))
}

function clean(root: string, q: Queue, t: Ticket, base: string) {
  if (!ancestor(root, t.sha, base) || !ancestor(root, t.head, base))
    throw new Error('候选未完整进入 main')
  if (openPulls(t).length > 0 || activeRuns(t)) return 'wait'
  const remote = ref(root, t.branch)
  allowRemoval(root, t, base)
  if (git(root, 'rev-parse', 'HEAD') !== base || readRemoteBranchSha(t.repo, 'main') !== base)
    throw new Error('清理前主线发生变化')
  const ticket = q.update({ ...t, cleaning: base })
  if (remote !== '') {
    checkWorkspace(ticket)
    if (remote !== t.head) throw new Error('保留已移动的分支')
    const name = 'refs/heads/' + t.branch
    git(root, 'push', '--force-with-lease=' + name + ':' + remote, 'origin', ':' + name)
  }
  if (ref(root, t.branch) !== '') throw new Error('未能核实远端清理')
  removeLocal(root, ticket)
  q.update({ ...ticket, done: true })
  return 'done'
}

export function syncMain(root: string, repo: string) {
  const base = readRemoteBranchSha(repo, 'main')
  const local = git(root, 'rev-parse', 'HEAD')
  if (gate(repo, 'main', base) !== 'pass') return null
  if (local !== base) {
    fetchBranch(root, 'main', base)
    fastForward(root, local, base)
  }
  return base
}

export function advance(root: string, q: Queue, t: Ticket): string {
  let base: string | null
  try {
    base = syncMain(root, t.repo)
  } catch (error) {
    console.error('[归并] 暂停整条队列，等待主线核验恢复，' + errorOf(error).message)
    return 'wait'
  }
  if (base === null) return 'wait'
  if (t.cleaning !== '') return clean(root, q, t, base)
  return processBranch(root, q, t, base)
}

function processBranch(root: string, q: Queue, t: Ticket, base: string) {
  const local = base
  checkWorkspace(t)
  const head = ref(root, t.branch)
  if (t.updating !== '') return reconcileUpdate(root, q, t, head)
  const contained = ancestor(root, t.head, base)
  const upToDate = ancestor(root, base, t.head)
  if (head !== t.head && !(contained && head === ''))
    throw new Error('分支在提交后改变，保留原任务')
  const busy = activeRuns(t)
  const prGate =
    t.pr !== 0 && !busy && !contained && upToDate ? gate(t.repo, t.branch, t.head, t.pr) : 'pending'
  const action = nextAction({
    base,
    local,
    head: head || t.head,
    expected: t.head,
    contained,
    upToDate,
    busy,
    mainGate: 'pass',
    prGate,
    pr: t.pr,
  })
  return executeAction({ root, q, t, base }, action)
}

function executeAction(
  context: { root: string; q: Queue; t: Ticket; base: string },
  action: ReturnType<typeof nextAction>,
) {
  const { root, q, t, base } = context
  switch (action) {
    case 'blocked':
      throw new Error('归并条件不满足')
    case 'wait':
      return 'wait'
    case 'clean':
      return clean(root, q, t, base)
    case 'open':
      ensurePull(root, q, t)
      break
    case 'update':
      updateBranch(root, q, t, base)
      break
    case 'merge':
      merge(root, t, base)
      break
    case 'sync':
      throw new Error('主线发生变化')
  }
  return action
}
