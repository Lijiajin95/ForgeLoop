import type { RequirementAnalysis } from './requirement.js'
import { asRecord } from './json.js'
import {
  verificationTraceability,
  type AcceptanceEvidenceRow,
  type VerificationCheckCategory,
  type VerificationEvidenceRun,
  type VerificationPlan,
  type VerificationPlanScenario,
  type VerificationScenarioPlan,
} from './verification.js'

const ACCEPTANCE_CATEGORY: VerificationCheckCategory = 'acceptance'

interface ReportScenario {
  readonly scenario: string
  readonly status: string
  readonly evidence: string
  readonly commands: readonly string[]
}

interface ReportCommand {
  readonly label: string
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly output: string
}

function parseReport(reportJson: string): {
  analysisVersion: number | null
  scenarios: readonly ReportScenario[]
  commands: readonly ReportCommand[]
} {
  let data: unknown
  try {
    data = JSON.parse(reportJson)
  } catch {
    return { analysisVersion: null, scenarios: [], commands: [] }
  }
  if (typeof data !== 'object' || data === null) {
    return { analysisVersion: null, scenarios: [], commands: [] }
  }
  const record = asRecord(data)
  if (!record) return { analysisVersion: null, scenarios: [], commands: [] }
  const scenarios = Array.isArray(record['scenarios'])
    ? record['scenarios'].flatMap((item): ReportScenario[] => {
        if (typeof item !== 'object' || item === null) return []
        const entry = asRecord(item)
        if (!entry) return []
        if (typeof entry['scenario'] !== 'string') return []
        return [
          {
            scenario: entry['scenario'],
            status: typeof entry['status'] === 'string' ? entry['status'] : '',
            evidence: typeof entry['evidence'] === 'string' ? entry['evidence'] : '',
            commands: Array.isArray(entry['commands'])
              ? entry['commands'].filter((label): label is string => typeof label === 'string')
              : [],
          },
        ]
      })
    : []
  const commands = Array.isArray(record['commands'])
    ? record['commands'].flatMap((item): ReportCommand[] => {
        if (typeof item !== 'object' || item === null) return []
        const entry = asRecord(item)
        if (!entry) return []
        if (typeof entry['label'] !== 'string') return []
        return [
          {
            label: entry['label'],
            exitCode: typeof entry['exitCode'] === 'number' ? entry['exitCode'] : null,
            timedOut: entry['timedOut'] === true,
            aborted: entry['aborted'] === true,
            output:
              typeof entry['output'] === 'string'
                ? entry['output']
                : typeof entry['outputTail'] === 'string'
                  ? entry['outputTail']
                  : '',
          },
        ]
      })
    : []
  const artifact = asRecord(record['artifact'])
  return {
    analysisVersion:
      typeof record['analysisVersion'] === 'number'
        ? record['analysisVersion']
        : typeof artifact?.['analysisVersion'] === 'number'
          ? artifact['analysisVersion']
          : null,
    scenarios,
    commands,
  }
}

function scenarioMatches(design: VerificationScenarioPlan, report: ReportScenario): boolean {
  return (
    report.scenario === design.scenario ||
    report.scenario.startsWith(`${design.scenario}：`) ||
    report.scenario.startsWith(design.scenario)
  )
}

export interface VerificationRecordFacts {
  readonly requirementVersion: number
  readonly candidateSha256: string
  readonly reportSha256: string
  readonly verdict: 'pass' | 'block'
  readonly reportJson: string
}

export function traceabilityOfRecord(input: {
  readonly analysis: RequirementAnalysis
  readonly design: readonly VerificationScenarioPlan[]
  readonly record: VerificationRecordFacts | null
}): AcceptanceEvidenceRow[] {
  const { analysis, design, record } = input
  const acceptanceItems = (analysis.acceptanceItems ?? []).map((item) => ({
    id: item.id,
    given: item.given,
    when: item.when,
    then: item.then,
  }))
  if (!record) {
    return verificationTraceability({
      acceptanceItems,
      plan: { scenarios: design.map((scenario) => ({ ...scenario, checks: [] })) },
      evidence: null,
      current: {
        requirementVersion: analysis.requirementVersion,
        analysisVersion: analysis.analysisVersion,
        candidateSha256: '',
        reportSha256: '',
      },
    })
  }
  const report = parseReport(record.reportJson)
  const plan: VerificationPlan = {
    scenarios: design.map((scenario): VerificationPlanScenario => {
      const reported = report.scenarios.find((item) => scenarioMatches(scenario, item))
      return {
        ...scenario,
        checks: (reported?.commands ?? []).map((label) => ({
          label,
          argv: [],
          expectedOutput: '',
          expectFailure: false,
          category: ACCEPTANCE_CATEGORY,
        })),
      }
    }),
  }
  const evidenceRuns: VerificationEvidenceRun[] = report.commands.map((command) => ({
    label: command.label,
    expectFailure: false,
    exitCode: command.exitCode,
    timedOut: command.timedOut,
    aborted: command.aborted,
    output: command.output,
  }))
  const analysisVersion =
    report.analysisVersion ??
    (record.requirementVersion === analysis.requirementVersion ? analysis.analysisVersion : -1)
  return verificationTraceability({
    acceptanceItems,
    plan,
    evidence: {
      requirementVersion: record.requirementVersion,
      analysisVersion,
      candidateSha256: record.candidateSha256,
      reportSha256: record.reportSha256,
      verdict: record.verdict === 'pass' ? 'passed' : 'failed',
      runs: evidenceRuns,
    },
    current: {
      requirementVersion: analysis.requirementVersion,
      analysisVersion: analysis.analysisVersion,
      candidateSha256: record.candidateSha256,
      reportSha256: record.reportSha256,
    },
  })
}

export type { AcceptanceEvidenceRow }
