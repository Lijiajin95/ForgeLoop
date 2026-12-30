import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { assertProofCommit, assertStatusTurn } from '../../../scripts/ts/verification-assertions.ts'

const session = { type: 'session', sessionId: 's1' }
const call = { type: 'tool_call', tool: 'forgeloop_status', callId: 'c1', input: {} }
const result = {
  type: 'tool_result',
  callId: 'c1',
  status: 'completed',
  result: '状态\n\n```json\n{"ok":true,"data":{}}\n```',
}
const final = { type: 'final', sessionId: 's1', reason: { kind: 'completed' }, text: 'ok' }
function stream(...events: unknown[]) {
  return events.map((event) => JSON.stringify(event)).join('\n') + '\n'
}
it('accepts the structured result of the requested headless status call', () => {
  expect(
    assertStatusTurn(stream(session, { type: 'status', phase: 'turn_start' }, call, result, final)),
  ).toEqual({ sessionId: 's1', callId: 'c1' })
})
it.each([
  [call, result, final],
  [session, call, final],
  [session, call, result],
  [session, result, call, final],
  [session, call, final, result],
  [session, { ...call, tool: 'other' }, result, final],
  [session, { ...call, input: { req_id: 'different' } }, result, final],
  [session, call, { ...result, callId: 'c2' }, final],
  [session, call, { ...result, status: 'error' }, final],
  [session, call, { ...result, error: { message: 'failed' } }, final],
  [session, call, { ...result, result: '"ok":true' }, final],
  [session, call, { ...result, result: result.result.replace('true', 'false') }, final],
  [session, call, { ...result, result: result.result.replace('true', '"true"') }, final],
  [session, call, result, { ...final, sessionId: 's2' }],
  [session, call, result, { ...final, reason: { kind: 'aborted' } }],
  [session, call, session, result, final],
  [session, call, call, result, final],
  [session, call, result, result, final],
  [session, call, { type: 'text', text: JSON.stringify(result) }, final],
])('rejects unmatched or incomplete headless proof %#', (...events) => {
  expect(() => assertStatusTurn(stream(...events))).toThrow()
})

it.each([
  { first: 'proof E2E-123', extra: false, pass: true },
  { first: 'proof\r\nE2E-123', extra: false, pass: false },
  { first: '\nE2E-123', extra: false, pass: false },
  { first: 'E2E-123', extra: true, pass: false },
])(
  'checks the first line and the complete diff against the original baseline %#',
  ({ first, extra, pass }) => {
    const root = mkdtempSync(join(tmpdir(), 'fl-proof-'))
    const git = (args: readonly string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' })
    try {
      git(['init', '-q'])
      git(['config', 'user.name', 'Proof'])
      git(['config', 'user.email', 'proof@example.org'])
      git(['commit', '-qm', 'initial', '--allow-empty'])
      const base = git(['rev-parse', 'HEAD']).trim()
      mkdirSync(join(root, 'docs'))
      writeFileSync(join(root, 'docs', 'e2e-proof.md'), first + '\nnotes')
      if (extra) writeFileSync(join(root, 'other.txt'), 'unrequested')
      git(['add', '-A'])
      git(['commit', '-qm', 'delivery'])
      const sha = git(['rev-parse', 'HEAD']).trim()
      const verify = () => assertProofCommit(git, base, sha, 'E2E-123')
      if (pass) {
        expect(verify).not.toThrow()
        git(['commit', '-qm', 'stale', '--allow-empty'])
        expect(verify).toThrow()
      } else expect(verify).toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)
