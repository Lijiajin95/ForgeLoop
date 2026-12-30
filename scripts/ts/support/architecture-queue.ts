export function reachablePaths(
  seeds: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const queue = [...seeds]
  const visited = new Set<string>()
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]
    if (item === undefined || visited.has(item)) continue
    visited.add(item)
    for (const successor of adjacency.get(item) ?? []) {
      if (!visited.has(successor)) queue.push(successor)
    }
  }
  return visited
}
