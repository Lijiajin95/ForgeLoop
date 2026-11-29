export const DEFAULT_MUTATION_TIMEOUT_MINUTES = 60

export const MAX_MUTATION_TIMEOUT_MINUTES = 480

export type MutationTimeoutResolution =
  { readonly ok: true; readonly minutes: number } | { readonly ok: false; readonly error: string }

export function resolveMutationTimeoutMinutes(raw: string | undefined): MutationTimeoutResolution {
  const value = (raw ?? '').trim()
  if (value === '') return { ok: true, minutes: DEFAULT_MUTATION_TIMEOUT_MINUTES }
  if (!/^\d+$/.test(value)) {
    return {
      ok: false,
      error: `必须是以分钟为单位的正整数，收到：${value}`,
    }
  }
  const minutes = Number(value)
  if (minutes < 1 || minutes > MAX_MUTATION_TIMEOUT_MINUTES) {
    return {
      ok: false,
      error: `必须在 1..${MAX_MUTATION_TIMEOUT_MINUTES} 分钟之间，收到：${value}`,
    }
  }
  return { ok: true, minutes }
}
