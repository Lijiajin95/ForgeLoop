const readDocuments = `
const fs = require('node:fs')
for (const file of process.argv.slice(1)) {
  if (!fs.existsSync(file)) {
    console.error('AssertionError: expected document missing: ' + file)
    process.exit(1)
  }
  fs.readFileSync(file, 'utf8')
}
console.log('verified ok')
`

export function m0DocumentChecks(failing: boolean) {
  const reader = ['node', '-e', readDocuments, 'docs/a.txt']
  return [
    {
      label: 'smoke',
      argv: [...reader, failing ? 'docs/required-but-missing.txt' : 'docs/b.txt'],
      expected_output: 'verified ok',
    },
    {
      label: 'smoke-negative',
      argv: [...reader, 'docs/missing.txt'],
      expect_failure: true,
      expected_output: 'expected document missing: docs/missing.txt',
    },
  ] as const
}

export function measureRepairLimit(
  attempts: readonly { readonly candidateSha256: string; readonly verdict: string }[],
  repairRounds: number,
  limitReason: string,
) {
  if (
    attempts.length !== 4 ||
    repairRounds !== 3 ||
    new Set(attempts.map((item) => item.candidateSha256)).size !== attempts.length ||
    !attempts.every((item) => item.verdict === 'block') ||
    !limitReason.includes('单次推进自动修复达到 3 轮上限')
  ) {
    throw new Error(
      `M0-7 未证实单次推进修复上限，验证 ${attempts.length} 次，修复 ${repairRounds} 轮，原因 ${limitReason}`,
    )
  }
  return { verificationAttempts: attempts.length, repairRounds, limitReason }
}
