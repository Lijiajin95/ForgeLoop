import { defineConfig } from 'vitest/config'
import { SLOW_TEST_FILES } from './vitest.fast.config.js'

/**
 * 非 runtime 分片的变异配置：与快速 CI 一致，额外排除沙箱不具备条件的用例
 * （monitor 依赖宿主进程表，requirement-detail-view 依赖构建产物 client.js）。
 *
 * domain/records/config/session 的行为断言都在快速用例里；把候选构建、完整流水线等
 * 慢用例再跑一遍只会拖慢分片，不会显著增加杀伤。runtime 分片使用全量配置。
 */
const SANDBOX_UNAVAILABLE = ['tests/requirement-detail-view.test.ts', 'tests/monitor.test.ts']

export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: [...SLOW_TEST_FILES, ...SANDBOX_UNAVAILABLE],
    environment: 'node',
    pool: 'forks',
    testTimeout: 120_000,
  },
})
