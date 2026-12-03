import type { AgentSession } from './agent-runner.js'
import type { ProgressTracker } from '../domain/progress.js'

type TrackedSession = Omit<AgentSession, 'parentSessionId'> & { parentSessionId?: string }

export function withProgressTracking(
  session: AgentSession,
  reqId: string | undefined,
  tracker: ProgressTracker,
): AgentSession {
  if (reqId === undefined || reqId === '') return session
  const wrapped: TrackedSession = {
    sessionId: session.sessionId,
    send: (turn) =>
      session.send({
        ...turn,
        onActivity: (events) => {
          tracker.note(reqId)
          turn.onActivity?.(events)
        },
      }),
    close: () => session.close(),
  }
  if (session.parentSessionId !== undefined && session.parentSessionId !== '') {
    wrapped.parentSessionId = session.parentSessionId
  }
  if (session.ensureReady) {
    wrapped.ensureReady = async () => {
      if (session.ensureReady) await session.ensureReady()
      if (session.parentSessionId !== undefined && session.parentSessionId !== '') {
        wrapped.parentSessionId = session.parentSessionId
      }
    }
  }
  return wrapped
}
