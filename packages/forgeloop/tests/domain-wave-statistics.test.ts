import { expect, it } from 'vitest'
import { quantile } from '../src/domain/dev-metrics.js'
import { diffLines, renderLineDiff } from '../src/domain/library-diff.js'
import {
  computeFaultInjectionMetrics,
  parseFaultInjectionArchive,
} from '../src/domain/fault-injection.js'
import { requireValue } from './support/runtime.js'

it('preserves fractional nearest-rank values and keeps a single zero distinct from an empty sample', () => {
  const measurements = [10.1, 5.3, 12, 7.8]
  expect(quantile(measurements)).toEqual({
    state: 'measured',
    samples: 4,
    p50Minutes: 7.8,
    p90Minutes: 12,
  })
  expect(measurements).toEqual([10.1, 5.3, 12, 7.8])
  expect(quantile([0])).toMatchObject({ samples: 1, p50Minutes: 0, p90Minutes: 0 })
  expect(quantile([], 'not-run')).toEqual({
    state: 'not-run',
    samples: 0,
    p50Minutes: null,
    p90Minutes: null,
  })
})
it('rounds recovery times only after ranking eligible nonempty observations', () => {
  const records = requireValue(
    parseFaultInjectionArchive({
      records: [null, 11.4, 0, 89.9, 4.9].map((recoveryMs, i) => ({
        runId: String(i),
        scenarioId: 'claim-crash',
        level: 'simulated',
        recoveryMs,
      })),
    }),
  )
  expect(computeFaultInjectionMetrics(records)).toMatchObject({
    recoverySamples: 4,
    recoveryP50Ms: 5,
    recoveryP95Ms: 90,
  })
  expect(computeFaultInjectionMetrics([])).toMatchObject({
    recoverySamples: 0,
    recoveryP50Ms: null,
    recoveryP95Ms: null,
  })
})
it('aligns the first repeated line while preserving empty lines and the order of unrelated edits', () => {
  expect(renderLineDiff(diffLines('a\na', 'b\na'))).toBe('+ b\n  a\n- a')
  expect(diffLines('a\r\n\r\nb\r\n', 'c\n\nb\n')).toEqual([
    { kind: 'del', text: 'a' },
    { kind: 'add', text: 'c' },
    { kind: 'same', text: '' },
    { kind: 'same', text: 'b' },
    { kind: 'same', text: '' },
  ])
  expect(renderLineDiff(diffLines('a\nb', 'x\ny'))).toBe('- a\n- b\n+ x\n+ y')
})
