export function reachablePaths(
  seeds: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const reached = new Set(seeds)
  for (const path of reached) {
    for (const next of adjacency.get(path) ?? []) reached.add(next)
  }
  return reached
}
