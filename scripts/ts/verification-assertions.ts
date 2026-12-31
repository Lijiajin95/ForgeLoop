import { parseJsonRecord, recordOf, stringFieldOf } from './support/runtime.ts'

const PROOF = 'docs/e2e-proof.md'

export function assertProofCommit(
  git: (args: readonly string[]) => string,
  base: string,
  sha: string,
  token: string,
): void {
  if (git(['rev-parse', 'HEAD']).trim() !== sha || git(['rev-parse', sha + '^']).trim() !== base)
    throw new Error('受控提交未绑定本轮初始版本和当前 HEAD')
  if (git(['diff', '--no-renames', '--name-only', '-z', base, sha]) !== PROOF + '\0')
    throw new Error('本轮受控提交只允许创建 ' + PROOF)
  if (!/^100(?:644|755) blob /u.test(git(['ls-tree', sha, '--', PROOF])))
    throw new Error('证明文件必须是普通文档')
  const content = git(['show', sha + ':' + PROOF])
  if (
    !content
      .split(/[\r\n]/u, 1)
      .join('')
      .includes(token)
  )
    throw new Error('受控提交的证明文件首行缺少 E2E 标记')
}

function assertSuccessfulResult(event: Record<string, unknown>, id: string) {
  if (event['callId'] !== id || event['status'] !== 'completed' || 'error' in event)
    throw new Error('状态工具没有匹配的成功结果')
  const result = stringFieldOf(event, 'result').trimEnd()
  const marker = '\n\n```json\n'
  const start = result.lastIndexOf(marker)
  if (start < 0 || !result.endsWith('\n```')) throw new Error('状态工具缺少完整的结构化结果')
  const payload = parseJsonRecord(result.slice(start + marker.length, -4))
  if (payload['ok'] !== true) throw new Error('状态工具返回失败')
}

export function assertStatusTurn(text: string) {
  const events = text
    .split(/\r?\n/u)
    .filter((line) => line.trim())
    .map((line) => parseJsonRecord(line))
  const session = recordOf(events.shift())
  const final = recordOf(events.pop())
  const sessionId = stringFieldOf(session, 'sessionId')
  if (
    session['type'] !== 'session' ||
    !sessionId.trim() ||
    final['type'] !== 'final' ||
    final['sessionId'] !== sessionId ||
    recordOf(final['reason'])['kind'] !== 'completed'
  )
    throw new Error('DSH 会话缺少匹配的完成记录')
  const evidence = events.filter((event) =>
    ['session', 'final', 'tool_call', 'tool_result'].includes(String(event['type'])),
  )
  const call = recordOf(evidence[0])
  const result = recordOf(evidence[1])
  if (
    evidence.length !== 2 ||
    call['type'] !== 'tool_call' ||
    call['tool'] !== 'forgeloop_status' ||
    Object.keys(recordOf(call['input'])).length !== 0 ||
    result['type'] !== 'tool_result'
  )
    throw new Error('未找到唯一的空参数 forgeloop_status 调用与结果')
  const callId = stringFieldOf(call, 'callId')
  if (!callId.trim()) throw new Error('工具调用缺少身份')
  assertSuccessfulResult(result, callId)
  return { sessionId, callId }
}
