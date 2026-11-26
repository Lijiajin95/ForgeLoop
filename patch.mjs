import { readFileSync, writeFileSync } from 'node:fs'

const path = 'packages/forgeloop/src/runtime/reliability.ts'
let text = readFileSync(path, 'utf8')

if (!text.includes('historicalDevBaseline')) {
  const method = `  private historicalDevBaseline(window: ReliabilityWindow): { from: string; to: string } | null {
    if (window !== 'all') return null
    const samples = this.repository.reliabilitySamples(this.project, 2)
    const latest = samples.find((sample) => Number.isFinite(Date.parse(sample.asOf)))
    if (!latest) return null
    return { from: latest.asOf, to: latest.asOf }
  }

  private devMetricsOf(`
  text = text.replace('  private devMetricsOf(', method)
  text = text.replace(
    '      previous: previousWindow({ from: bounded.from, to: bounded.to }),',
    '      previous: previousWindow({ from: bounded.from, to: bounded.to }) ?? this.historicalDevBaseline(window),',
  )
}
writeFileSync(path, text)
console.log('patched:', text.includes('historicalDevBaseline'))
