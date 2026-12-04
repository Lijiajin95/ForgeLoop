import { describe, expect, it } from 'vitest'
import {
  OPS_AWAITING_DECISION,
  OPS_CLOSED,
  OPS_RECOVERED,
  OPS_UNRESOLVED,
  actionArgv,
  authorizeOpsAction,
  opsSignatureOf,
  opsStats,
  parseOpsDiagnosis,
  serializeOpsDiagnosis,
  parseOpsInterruptionReport,
  recoveryPassed,
  validateOpsCatalog,
  type OpsAction,
  type OpsCatalog,
  type OpsDiagnosis,
  type OpsSeverity,
} from '../src/domain/ops.js'
import { requireValue } from './support/runtime.js'

const CATALOG: OpsCatalog = {
  resources: [
    { id: 'web', kind: 'app', label: '天工页面' },
    { id: 'db', kind: 'database', label: '业务库' },
  ],
  checks: [
    {
      id: 'web-health',
      resourceId: 'web',
      command: ['node', '-e', 'process.exit(0)'],
      timeoutSeconds: 20,
      severity: 'major',
    },
    {
      id: 'db-ping',
      resourceId: 'db',
      command: ['node', '-e', 'process.exit(0)'],
      timeoutSeconds: 20,
      severity: 'critical',
    },
  ],
  actions: [
    {
      id: 'restart-web',
      resourceId: 'web',
      command: ['node', '-e', 'process.exit(0)', '--', '{mode}'],
      params: [{ name: 'mode', values: ['graceful', 'force'] }],
      timeoutSeconds: 30,
      auto: true,
      verifyCheckId: 'web-health',
    },
    {
      id: 'restart-db',
      resourceId: 'db',
      command: ['node', '-e', 'process.exit(0)'],
      params: [],
      timeoutSeconds: 30,
      auto: false,
      verifyCheckId: 'db-ping',
    },
  ],
}

function diagnosis(overrides: Partial<OpsDiagnosis> = {}): OpsDiagnosis {
  return {
    impact: '用户无法打开天工页',
    facts: ['健康检查退出码 1'],
    hypotheses: [{ statement: '进程已退出', confidence: 'medium' }],
    proposedAction: { actionId: 'restart-web', params: { mode: 'graceful' } },
    proposedDeployment: null,
    decisionRequired: false,
    fixRequired: false,
    summary: '先重启进程恢复服务',
    ...overrides,
  }
}

/** 装载期目录来自外部 JSON，可能带类型系统不允许的枚举值；校验器必须拒绝它。 */
function withUnsupportedValue<T>(target: T, key: string, value: string): T {
  Object.defineProperty(target, key, { value, configurable: true })
  return target
}

describe('ops catalog validation', () => {
  it('accepts a registered resource, check and action catalog', () => {
    expect(() => {
      validateOpsCatalog(CATALOG)
    }).not.toThrow()
  })

  it('rejects duplicate ids and unknown resource references', () => {
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        resources: [...CATALOG.resources, requireValue(CATALOG.resources[0])],
      })
    }).toThrow('重复')
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        checks: [{ ...requireValue(CATALOG.checks[0]), resourceId: 'missing' }],
      })
    }).toThrow('未登记的资源')
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        actions: [{ ...requireValue(CATALOG.actions[0]), verifyCheckId: 'missing' }],
      })
    }).toThrow('恢复校验检查')
  })

  it('rejects a placeholder without a declared parameter and an unused parameter', () => {
    const action = requireValue(CATALOG.actions[0])
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        actions: [{ ...action, command: ['node', '-e', 'process.exit(0)', '{other}'] }],
      })
    }).toThrow('未声明的参数')
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        actions: [{ ...action, command: ['node', '-e', 'process.exit(0)'] }],
      })
    }).toThrow('未在命令中使用')
  })

  it('rejects an empty parameter value set or a duplicated parameter', () => {
    const action = requireValue(CATALOG.actions[0])
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        actions: [{ ...action, params: [{ name: 'mode', values: [] }] }],
      })
    }).toThrow('允许值')
    expect(() => {
      validateOpsCatalog({
        ...CATALOG,
        actions: [
          {
            ...action,
            params: [
              { name: 'mode', values: ['graceful'] },
              { name: 'mode', values: ['force'] },
            ],
          },
        ],
      })
    }).toThrow('重复')
  })
})

describe('registered action invocation', () => {
  const action = requireValue(CATALOG.actions[0])

  it('substitutes only enumerated parameter values into the registered argv', () => {
    expect(actionArgv(action, { mode: 'force' })).toEqual([
      'node',
      '-e',
      'process.exit(0)',
      '--',
      'force',
    ])
  })

  it('rejects missing, unknown and non-enumerated values', () => {
    expect(() => actionArgv(action, {})).toThrow('缺少参数')
    expect(() => actionArgv(action, { mode: 'force', extra: 'x' })).toThrow('未登记')
    expect(() => actionArgv(action, { mode: 'rm -rf /' })).toThrow('不在允许值')
  })
})

describe('failure signature and recovery verdict', () => {
  it('merges identical failures and separates different output', () => {
    const base = {
      resourceId: 'web',
      checkId: 'web-health',
      exitCode: 1,
      output: 'Error: connect ECONNREFUSED 127.0.0.1:3080\n    at ...',
    }
    expect(opsSignatureOf(base)).toBe(opsSignatureOf({ ...base }))
    expect(opsSignatureOf(base)).not.toBe(
      opsSignatureOf({ ...base, output: 'Error: timeout after 5000ms' }),
    )
    expect(opsSignatureOf(base)).not.toBe(opsSignatureOf({ ...base, exitCode: 2 }))
  })

  it('treats only exit code 0 as passed recovery', () => {
    expect(recoveryPassed({ code: 0, timedOut: false })).toBe(true)
    expect(recoveryPassed({ code: 1, timedOut: false })).toBe(false)
    expect(recoveryPassed({ code: 0, timedOut: true })).toBe(false)
  })
})

describe('ops diagnosis parsing', () => {
  it('parses facts, hypotheses and a registered-action proposal', () => {
    const parsed = parseOpsDiagnosis(
      JSON.stringify({
        impact: '用户无法打开天工页',
        facts: ['健康检查退出码 1'],
        hypotheses: [{ statement: '进程已退出', confidence: 'medium' }],
        proposed_action: { action_id: 'restart-web', params: { mode: 'graceful' } },
        decision_required: false,
        fix_required: true,
        summary: '先重启进程恢复服务',
      }),
    )
    expect(parsed).toEqual(diagnosis({ fixRequired: true }))
  })

  it('parses a registered deployment proposal and round-trips it', () => {
    const text = JSON.stringify({
      impact: '用户无法打开天工页',
      facts: [],
      hypotheses: [],
      proposed_action: null,
      proposed_deployment: { target_id: 'forgeloop-web' },
      decision_required: true,
      fix_required: false,
      summary: '重启后提议部署回退版本',
    })
    const parsed = parseOpsDiagnosis(text)
    expect(parsed.proposedDeployment).toEqual({ targetId: 'forgeloop-web' })
    expect(parseOpsDiagnosis(serializeOpsDiagnosis(parsed))).toEqual(parsed)
    expect(() =>
      parseOpsDiagnosis(
        JSON.stringify({
          impact: 'x',
          facts: [],
          hypotheses: [],
          proposed_action: null,
          proposed_deployment: { target_id: '' },
          decision_required: true,
          summary: 'x',
        }),
      ),
    ).toThrow('target_id')
    expect(() =>
      parseOpsDiagnosis(
        JSON.stringify({
          impact: 'x',
          facts: [],
          hypotheses: [],
          proposed_action: null,
          proposed_deployment: 'web',
          decision_required: true,
          summary: 'x',
        }),
      ),
    ).toThrow('proposed_deployment')
  })

  it('accepts no proposed action and rejects malformed structures', () => {
    const parsed = parseOpsDiagnosis(
      JSON.stringify({
        impact: '日志显示磁盘已满',
        facts: [],
        hypotheses: [],
        proposed_action: null,
        decision_required: true,
        fix_required: false,
        summary: '需要人工确认是否扩容',
      }),
    )
    expect(parsed.proposedAction).toBeNull()
    expect(parsed.decisionRequired).toBe(true)

    expect(() => parseOpsDiagnosis('not json')).toThrow()
    expect(() =>
      parseOpsDiagnosis(
        JSON.stringify({
          impact: '',
          facts: [],
          hypotheses: [],
          proposed_action: null,
          decision_required: true,
          fix_required: false,
          summary: 'x',
        }),
      ),
    ).toThrow('影响')
    expect(() =>
      parseOpsDiagnosis(
        JSON.stringify({
          impact: 'x',
          facts: [],
          hypotheses: [{ statement: 'y', confidence: 'certain' }],
          proposed_action: null,
          decision_required: true,
          fix_required: false,
          summary: 'x',
        }),
      ),
    ).toThrow('置信度')
  })
})

describe('ops catalog rejection paths', () => {
  const resource = requireValue(CATALOG.resources[0])
  const check = requireValue(CATALOG.checks[0])
  const action = requireValue(CATALOG.actions[0])

  function catalog(overrides: Partial<OpsCatalog>): OpsCatalog {
    return { ...CATALOG, ...overrides }
  }

  it('rejects identifiers that are not path-safe', () => {
    expect(() => {
      validateOpsCatalog(catalog({ resources: [{ ...resource, id: 'bad id' }] }))
    }).toThrow('资源身份只能使用字母、数字、下划线和连字符')
    expect(() => {
      validateOpsCatalog(
        catalog({ checks: [{ ...check, id: 'bad/id' }], resources: [resource], actions: [] }),
      )
    }).toThrow('检查身份只能使用字母、数字、下划线和连字符')
    expect(() => {
      validateOpsCatalog(catalog({ actions: [{ ...action, id: 'bad id' }] }))
    }).toThrow('动作身份只能使用字母、数字、下划线和连字符')
    expect(() => {
      validateOpsCatalog(
        catalog({ actions: [{ ...action, params: [{ name: 'bad name', values: ['a'] }] }] }),
      )
    }).toThrow('参数名只能使用字母、数字、下划线和连字符')
  })

  it('rejects unsupported resource kinds and check severities', () => {
    const unsupportedKind = withUnsupportedValue({ ...resource }, 'kind', 'service')
    expect(() => {
      validateOpsCatalog(catalog({ resources: [unsupportedKind] }))
    }).toThrow('类型不受支持')
    const unsupportedSeverity = withUnsupportedValue({ ...check }, 'severity', 'blocker')
    expect(() => {
      validateOpsCatalog(
        catalog({
          checks: [unsupportedSeverity],
          resources: [resource],
          actions: [],
        }),
      )
    }).toThrow('严重度不受支持')
  })

  it('rejects empty argv entries and non-positive timeouts', () => {
    expect(() => {
      validateOpsCatalog(
        catalog({
          checks: [{ ...check, command: [''] }],
          resources: [resource],
          actions: [],
        }),
      )
    }).toThrow('命令参数必须是非空字符串')
    expect(() => {
      validateOpsCatalog(
        catalog({
          checks: [{ ...check, timeoutSeconds: 0 }],
          resources: [resource],
          actions: [],
        }),
      )
    }).toThrow('必须是正数')
    expect(() => {
      validateOpsCatalog(catalog({ actions: [{ ...action, command: [] }] }))
    }).toThrow('命令不能为空')
  })

  it('rejects actions that reference an unknown resource', () => {
    expect(() => {
      validateOpsCatalog(catalog({ actions: [{ ...action, resourceId: 'ghost' }] }))
    }).toThrow('引用了未登记的资源：ghost')
    expect(() => {
      validateOpsCatalog(
        catalog({
          checks: [{ ...check, resourceId: 'ghost' }],
          resources: [resource],
          actions: [],
        }),
      )
    }).toThrow('检查 web-health 引用了未登记的资源：ghost')
  })

  it('rejects empty or duplicated parameter allowed values', () => {
    expect(() => {
      validateOpsCatalog(
        catalog({ actions: [{ ...action, params: [{ name: 'mode', values: [''] }] }] }),
      )
    }).toThrow('允许值必须是非空字符串')
    expect(() => {
      validateOpsCatalog(
        catalog({ actions: [{ ...action, params: [{ name: 'mode', values: ['a', 'a'] }] }] }),
      )
    }).toThrow('存在重复的允许值')
    expect(() => {
      validateOpsCatalog(
        catalog({ actions: [{ ...action, params: [{ name: 'mode', values: [] }] }] }),
      )
    }).toThrow('缺少允许值')
  })
})

describe('ops diagnosis rejection paths', () => {
  function payload(overrides: Record<string, unknown> = {}): string {
    return JSON.stringify({
      impact: '影响',
      facts: [],
      hypotheses: [],
      proposed_action: null,
      decision_required: false,
      fix_required: false,
      summary: '摘要',
      ...overrides,
    })
  }

  it('rejects hypotheses that are not an array of objects', () => {
    expect(() => parseOpsDiagnosis(payload({ hypotheses: 'none' }))).toThrow(
      '运维诊断的推断必须是数组',
    )
    expect(() => parseOpsDiagnosis(payload({ hypotheses: ['x'] }))).toThrow(
      '运维诊断的推断[0]必须是对象',
    )
  })

  it('rejects a proposed action that is not an object', () => {
    expect(() => parseOpsDiagnosis(payload({ proposed_action: 'restart' }))).toThrow(
      'proposed_action 必须是对象或 null',
    )
  })

  it('rejects a top-level JSON array or scalar', () => {
    expect(() => parseOpsDiagnosis('[]')).toThrow('运维诊断必须是 JSON 对象')
    expect(() => parseOpsDiagnosis('"text"')).toThrow('运维诊断必须是 JSON 对象')
  })

  it('rejects invalid facts, decision and fix flags', () => {
    expect(() => parseOpsDiagnosis(payload({ facts: 'none' }))).toThrow('运维诊断的事实必须是数组')
    expect(() => parseOpsDiagnosis(payload({ decision_required: 'no' }))).toThrow(
      '缺少 decision_required 布尔值',
    )
    expect(() => parseOpsDiagnosis(payload({ fix_required: 'no' }))).toThrow(
      'fix_required 必须是布尔值',
    )
  })

  it('rejects a proposed action whose id or params are empty', () => {
    expect(() =>
      parseOpsDiagnosis(payload({ proposed_action: { action_id: '', params: {} } })),
    ).toThrow('proposed_action.action_id必须是非空字符串')
    expect(() =>
      parseOpsDiagnosis(
        payload({ proposed_action: { action_id: 'restart-web', params: { mode: '' } } }),
      ),
    ).toThrow('proposed_action.params.mode必须是非空字符串')
  })
})

describe('action authorization', () => {
  const webAction: OpsAction = requireValue(CATALOG.actions[0])
  const severity: OpsSeverity = 'major'
  const event = {
    resourceId: 'web',
    severity,
    state: OPS_AWAITING_DECISION,
  }

  it('allows a registered auto action when the model does not require a decision', () => {
    expect(authorizeOpsAction({ event, action: webAction, diagnosis: diagnosis() })).toEqual({
      auto: true,
      source: 'ops-action:auto:restart-web',
      reason: '',
    })
  })

  it('keeps every other case with the owner', () => {
    expect(
      authorizeOpsAction({
        event,
        action: webAction,
        diagnosis: diagnosis({ decisionRequired: true }),
      }).auto,
    ).toBe(false)
    expect(
      authorizeOpsAction({
        event,
        action: requireValue(CATALOG.actions[1]),
        diagnosis: diagnosis({ proposedAction: { actionId: 'restart-db', params: {} } }),
      }).auto,
    ).toBe(false)
    expect(
      authorizeOpsAction({
        event: { ...event, resourceId: 'db' },
        action: webAction,
        diagnosis: diagnosis(),
      }).auto,
    ).toBe(false)
  })
})

describe('ops statistics', () => {
  it('counts independent events, human involvement and outcomes', () => {
    const stats = opsStats([
      {
        state: OPS_RECOVERED,
        humanInvolved: false,
        openedAt: '2026-10-01T00:00:00.000Z',
        recoveredAt: '2026-10-01T00:05:00.000Z',
        fixRequirementId: '',
      },
      {
        state: OPS_RECOVERED,
        humanInvolved: true,
        openedAt: '2026-10-01T01:00:00.000Z',
        recoveredAt: '2026-10-01T01:10:00.000Z',
        fixRequirementId: 'req-1',
      },
      {
        state: OPS_UNRESOLVED,
        humanInvolved: true,
        openedAt: '2026-10-01T02:00:00.000Z',
        recoveredAt: '',
        fixRequirementId: 'req-2',
      },
      {
        state: OPS_UNRESOLVED,
        humanInvolved: false,
        openedAt: '2026-10-01T03:00:00.000Z',
        recoveredAt: '',
        fixRequirementId: '',
      },
      {
        state: OPS_CLOSED,
        humanInvolved: true,
        openedAt: '2026-10-01T04:00:00.000Z',
        recoveredAt: '',
        fixRequirementId: '',
      },
    ])
    expect(stats.total).toBe(5)
    expect(stats.humanInvolved).toBe(3)
    expect(stats.recovered).toBe(2)
    expect(stats.unresolved).toBe(2)
    expect(stats.fixRequirements).toBe(2)
    expect(stats.averageRecoverySeconds).toBe(450)
  })
})

describe('ops interruption report', () => {
  it('parses a bounded root-cause report for an interrupted action', () => {
    const report = parseOpsInterruptionReport(
      JSON.stringify({
        summary: '动作被宿主中断，没有退出码',
        root_cause: '日志只记录到动作启动，没有退出码；无法判断重启是否生效',
        evidence: ['动作 restart-web 在 10:00 开始', '没有退出码', '没有恢复复核结果'],
        next_step: '人工检查 Web 进程与健康检查，再决定是否重试',
      }),
    )
    expect(report.summary).toContain('中断')
    expect(report.evidence).toHaveLength(3)
    expect(report.nextStep).toContain('人工')
  })

  it('rejects missing, empty and oversized report fields instead of storing a guess', () => {
    expect(() => parseOpsInterruptionReport('not json')).toThrow()
    expect(() => parseOpsInterruptionReport(JSON.stringify([]))).toThrow(/JSON 对象/)
    expect(() =>
      parseOpsInterruptionReport(
        JSON.stringify({ summary: '', root_cause: 'x', evidence: ['y'], next_step: 'z' }),
      ),
    ).toThrow(/结论/)
    expect(() =>
      parseOpsInterruptionReport(
        JSON.stringify({ summary: 'x', root_cause: 'y', evidence: [], next_step: 'z' }),
      ),
    ).toThrow(/至少需要一条事实/)
    expect(() =>
      parseOpsInterruptionReport(
        JSON.stringify({
          summary: 'x',
          root_cause: 'y',
          evidence: Array.from({ length: 21 }, (_, index) => `fact-${index}`),
          next_step: 'z',
        }),
      ),
    ).toThrow(/20/)
    expect(() =>
      parseOpsInterruptionReport(
        JSON.stringify({
          summary: 'x'.repeat(501),
          root_cause: 'y',
          evidence: ['z'],
          next_step: 'w',
        }),
      ),
    ).toThrow(/500/)
    expect(() =>
      parseOpsInterruptionReport(
        JSON.stringify({
          summary: 'x',
          root_cause: 'y',
          evidence: ['z'],
          next_step: 'w'.repeat(2001),
        }),
      ),
    ).toThrow(/2000/)
  })
})
