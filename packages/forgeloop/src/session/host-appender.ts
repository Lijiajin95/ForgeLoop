import { asRecord } from '../domain/json.js'
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export type SessionAppender = (
  session: unknown,
  type: string,
  data: Record<string, unknown>,
) => unknown

function isSessionAppender(value: unknown): value is SessionAppender {
  return typeof value === 'function'
}

export async function resolveHostSessionAppender(): Promise<SessionAppender | undefined> {
  try {
    const entry = process.argv[1] ? realpathSync(process.argv[1]) : ''
    const requireFromDsh = createRequire(entry)
    const sessionModule = asRecord(
      await import(pathToFileURL(requireFromDsh.resolve('@deepseek-ai/dsh-session')).href),
    )
    const candidate = sessionModule?.appendPluginRecord
    const SessionConstructor = sessionModule?.Session
    if (!isSessionAppender(candidate)) return undefined
    if (typeof SessionConstructor !== 'function') return candidate
    return (session, type, data) =>
      session instanceof SessionConstructor ? candidate(session, type, data) : false
  } catch {
    return undefined
  }
}
