import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const runtimeDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runtime')

function source(name: string): string {
  return readFileSync(join(runtimeDir, name), 'utf8')
}

describe('单一验证执行路径', () => {
  it('连续推进不调用并行材料执行器，改用黑盒执行', () => {
    const advance = source('advance-pipeline.ts')
    const legacyStart = advance.indexOf('async executeAdvance(')
    expect(legacyStart).toBeGreaterThan(-1)
    const continuous = advance.slice(0, legacyStart)
    expect(continuous).not.toContain('verificationPipeline.executeVerification(')
    expect(continuous).toContain('this.verifyCandidate(')
    expect(advance).toContain('return this.deps.legacyVerification.verifyCandidate(input)')
    expect(advance.slice(legacyStart)).toContain('verificationPipeline.executeVerification(')
  })

  it('显式 verify 与自动验证共用同一黑盒执行与业务终审', () => {
    const service = source('service.ts')
    expect(service).toContain('this.verificationPipeline.executeVerificationBlackBox(')
    expect(service).toContain('verifyCandidateBlackBox')
    const legacy = source('legacy-verification.ts')
    const verifyBody = legacy.slice(legacy.indexOf('async verifyCandidate('))
    expect(verifyBody).toContain('runLegacyBusinessReview')
    expect(verifyBody).toContain('judgeVerificationResult')
    expect(verifyBody).toContain('candidateIntegrity')
  })
})
