export function* capturedValues(text: string, pattern: RegExp): IterableIterator<string> {
  const matches = pattern.global ? text.matchAll(pattern) : [pattern.exec(text)]
  for (const match of matches) {
    const value = match?.[1]
    if (value !== undefined) yield value
  }
}
