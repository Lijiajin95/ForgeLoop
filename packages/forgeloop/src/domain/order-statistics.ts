export function nearestRank(sorted: readonly number[], fraction: number): number | null {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index] ?? null
}

export function medianOfSorted(sorted: readonly number[]): number | null {
  const lower = sorted[Math.floor((sorted.length - 1) / 2)]
  const upper = sorted[Math.floor(sorted.length / 2)]
  return lower === undefined || upper === undefined ? null : (lower + upper) / 2
}

export function durationPercentiles(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const milliseconds = (fraction: number) => {
    const value = nearestRank(sorted, fraction)
    return value === null ? null : Math.round(value)
  }
  return { p50: milliseconds(0.5), p95: milliseconds(0.95) }
}
