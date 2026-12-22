export const metricsEvidenceZh = {
  'reliability.evidence.title': '验收场景与验证证据',
  'reliability.evidence.requiredScenario': '必过场景通过覆盖率',
  'reliability.evidence.acceptance': '验收标准覆盖率',
  'reliability.evidence.negative': '有效负向对照覆盖率',
  'reliability.evidence.identity': '身份不一致',
  'reliability.evidence.evaluatedRequirements': '已评估需求（最新尝试）',
  'reliability.evidence.attemptsWithReport': '可解析验证报告',
  'reliability.evidence.unreadableReports': '不可解析报告',
  'reliability.evidence.positiveCovered': '有效正向检查的必过场景',
  'reliability.evidence.integrityViolations': '候选完整性违规',
  'reliability.evidence.planChangeReasons': '已说明原因的计划变更',
  'reliability.evidence.planChangesWithoutReason': '缺原因的计划变更',
  'reliability.evidence.noSample': '窗口内没有可解析的验证证据报告。',
  'reliability.evidence.footnote':
    '按窗口内每个需求最新验证尝试的 report_json 统计：必过场景需 status=pass；有效正向/负向要求 plan 中相应 check；身份不一致 = 报告内 candidate/version/attempt 与行记录不符。',
}

export const metricsEvidenceEn = {
  'reliability.evidence.title': 'Acceptance scenarios and verification evidence',
  'reliability.evidence.requiredScenario': 'Required scenario pass coverage',
  'reliability.evidence.acceptance': 'Acceptance criterion coverage',
  'reliability.evidence.negative': 'Valid negative-control coverage',
  'reliability.evidence.identity': 'Identity mismatches',
  'reliability.evidence.evaluatedRequirements': 'Evaluated requirements (latest attempt)',
  'reliability.evidence.attemptsWithReport': 'Parsable verification reports',
  'reliability.evidence.unreadableReports': 'Unreadable reports',
  'reliability.evidence.positiveCovered': 'Required scenarios with valid positive checks',
  'reliability.evidence.integrityViolations': 'Candidate integrity violations',
  'reliability.evidence.planChangeReasons': 'Plan changes with a reason',
  'reliability.evidence.planChangesWithoutReason': 'Plan changes without a reason',
  'reliability.evidence.noSample': 'No parsable verification evidence reports in this window.',
  'reliability.evidence.footnote':
    'From the latest verification attempt per requirement in this window: required scenarios need status=pass; valid positive and negative coverage require the matching plan check; identity mismatch means the report candidate/version/attempt differs from the stored attempt row.',
}
