/**
 * ForgeLoop Web 客户端：在会话区「对话 / 轨迹」旁增加「需求」页。
 *
 * 看板从本插件 Host 半的认证路由 `/api/forgeloop/board` 读取状态，并展示需求、任务与
 * 待处理问题；需求卡支持批准/推进/取消，失败任务卡展示原因与解决方案并支持重试。
 *
 * 信任边界：页面不提供验收入口；批准、推进、重试、取消、停止都由宿主路由校验规则并以
 * 配置的 owner 记录决定，模型工具不能调用这些路径。
 *
 * 作为普通 dsh.client 模块加载：`factory(require)` 只注册，副作用在 apply 内由
 * ctx.effect / slot 生命周期持有；样式随组件挂载渲染并在卸载时移除。
 */
window.__ModuleLoader__.load({
  id: 'forgeloop-dsh',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'forgeloop-board'
    const BOARD_PATH = '/api/forgeloop/board'
    /** 与服务端 TERMINAL_STATUSES 保持一致：committed 也是终态，不再算“进行中”。 */
    const TERMINAL_STATUSES = new Set(['committed', 'accepted', 'rejected', 'cancelled'])
    /** 一级页面顺序：工作台（复用 hierarchy 入口）、产品、度量、运维。 */
    const PAGE_VIEWS = ['hierarchy', 'product', 'reliability', 'ops']
    /** 页面请求的默认条数；服务端上限同为 100。 */
    const BOARD_LIMIT = 100
    /** 待办队列每页条数；服务端另有 1..100 的校验。 */
    const QUEUE_PAGE_SIZE = 20
    const STAGE_ACTION_ORDER = {
      all: ['plan', 'retry-analysis', 'approve', 'advance', 'requeue', 'verify'],
      product: ['plan', 'retry-analysis'],
      development: ['approve', 'advance', 'requeue'],
      verification: ['verify'],
    }
    const STAGE_ACTIONS = new Set(Object.values(STAGE_ACTION_ORDER).flat())
    const STAGE_ACTION_LABEL = {
      plan: 'stage.action.plan',
      approve: 'stage.action.approve',
      advance: 'stage.action.advance',
      verify: 'stage.action.verify',
      requeue: 'stage.action.requeue',
      'retry-analysis': 'stage.action.retryAnalysis',
    }

    function stageActionsFor(actions, stage) {
      const available = Array.isArray(actions) ? actions : []
      return (STAGE_ACTION_ORDER[stage] || []).filter((action) => available.includes(action))
    }

    function isTerminalStatus(status) {
      return TERMINAL_STATUSES.has(status)
    }

    function filterRequirements(requirements, filter, issues) {
      if (filter === 'active')
        return requirements.filter((requirement) => !isTerminalStatus(requirement.status))
      if (filter === 'attention') {
        return requirements.filter(
          (requirement) =>
            ['plan_proposed', 'blocked', 'executing'].includes(requirement.status) ||
            issues.some((issue) => issue.reqId === requirement.reqId),
        )
      }
      return requirements
    }

    /** 取消需求的任务仍保留为历史，但不计入“已交付/总数”进度。 */
    function tasksForProgress(requirement, tasks) {
      return requirement.status === 'cancelled' ? [] : tasks
    }

    /** 终态需求只展示最终状态，不再回放历史批准/评审/验证警告。 */
    function showsLegacyGateWarnings(status) {
      return !isTerminalStatus(status)
    }

    function searchScopeText(t, limit = BOARD_LIMIT) {
      return t('overview.searchScope', { limit })
    }

    /** 需求树里用短身份，完整 reqId 仍保留在详情与面包屑。 */
    function shortReqId(reqId) {
      const text = String(reqId || '')
      const at = text.lastIndexOf('-')
      return at >= 0 ? '…' + text.slice(at + 1) : text
    }

    /**
     * 待办行：服务端聚合好的条目只做展示映射，客户端不再二次聚合。
     * 影响对象优先用任务目标，其次需求标题；缺失时保留原身份。
     */
    function attentionRows(t, items) {
      return (Array.isArray(items) ? items : []).map((item) => ({
        key: item.issueId,
        priorityLabel: t(
          item.priority === 'blocked' ? 'queue.priority.blocked' : 'queue.priority.input',
        ),
        reason: item.title,
        detail: item.detail || '',
        target: item.taskId ? item.taskGoal || item.taskId : item.requirementTitle || item.reqId,
        stage: item.taskId ? t('wb.task') : t('wb.requirement'),
        tone: item.severity === 'blocking' ? 'error' : 'warn',
        actionLabel: t(item.taskId ? 'queue.openTask' : 'queue.openRequirement'),
        reqId: item.reqId,
        taskId: item.taskId || '',
      }))
    }

    function libraryTypes(entries) {
      const values = new Set()
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (entry.type) values.add(entry.type)
      }
      return [...values].sort()
    }

    function filterLibraryEntries(entries, filter) {
      const query = String((filter && filter.query) || '')
        .trim()
        .toLowerCase()
      const status = (filter && filter.status) || 'current'
      const topic = (filter && filter.topic) || 'all'
      const domain = (filter && filter.domain) || 'all'
      const type = (filter && filter.type) || 'all'
      return (Array.isArray(entries) ? entries : []).filter((entry) => {
        if (status === 'current' && entry.status === 'superseded') return false
        if (status !== 'all' && status !== 'current' && entry.status !== status) return false
        if (topic !== 'all' && !(entry.topics || []).includes(topic)) return false
        if (domain !== 'all' && entry.domain !== domain) return false
        if (type !== 'all' && entry.type !== type) return false
        if (!query) return true
        return `${entry.title || ''}\n${entry.summary || ''}`.toLowerCase().includes(query)
      })
    }

    function libraryTopicDirectory(entries, nodes) {
      const counts = new Map(nodes.map((node) => [node.id, 0]))
      let unclassified = 0
      for (const entry of entries) {
        if (counts.has(entry.domain)) counts.set(entry.domain, counts.get(entry.domain) + 1)
        else unclassified += 1
      }
      const roots = nodes.filter((node) => !node.parent).map((node) => {
        const children = nodes.filter((child) => child.parent === node.id).map((child) => ({
          ...child,
          count: counts.get(child.id),
        }))
        return {
          ...node,
          children,
          count: children.reduce((count, child) => count + child.count, counts.get(node.id)),
        }
      })
      return { roots, unclassified }
    }

    function filterLibraryTopic(entries, nodes, selected) {
      if (selected === '*') return entries
      if (selected === '') {
        const assigned = new Set(nodes.map((node) => node.id))
        return entries.filter((entry) => !assigned.has(entry.domain))
      }
      const included = new Set(nodes
        .filter((node) => node.id === selected || node.parent === selected)
        .map((node) => node.id))
      return entries.filter((entry) => included.has(entry.domain))
    }

    /** 小于 5 个样本时不把比率判成红/绿，统一标为“样本不足”。 */
    function reliabilityRateTone(rate, threshold) {
      if (!rate || typeof rate.rate !== 'number') return 'idle'
      if ((rate.total || 0) < 5) return 'warn'
      if (rate.rate >= threshold) return 'success'
      return rate.rate >= threshold - 10 ? 'warn' : 'error'
    }

    /** 需求焦点：把状态、动作与阻断归纳成一句话，放在标题下方。 */
    function requirementFocus(t, requirement, analysisProgress) {
      const status = requirement.status
      if (status === 'cancelled' || (analysisProgress && analysisProgress.phase !== 'ready')) {
        return null
      }
      const actions = Array.isArray(requirement.actions) ? requirement.actions : []
      if (actions.includes('plan')) return { tone: 'brand', text: t('focus.plan') }
      if (actions.includes('approve')) return { tone: 'brand', text: t('focus.approve') }
      if (actions.includes('advance')) return { tone: 'brand', text: t('focus.advance') }
      if (actions.includes('verify')) return { tone: 'brand', text: t('focus.verify') }
      if (actions.includes('deploy')) return { tone: 'success', text: t('focus.deploy') }
      if (actions.includes('build')) return { tone: 'brand', text: t('focus.build') }
      if (actions.includes('requeue')) return { tone: 'warn', text: t('focus.requeue') }
      if (actions.includes('retry-analysis')) return { tone: 'warn', text: t('focus.analyze') }
      if (status === 'accepted') return { tone: 'success', text: t('focus.accepted') }
      if (status === 'committed') return { tone: 'success', text: t('focus.committed') }
      if (status === 'blocked') return { tone: 'error', text: t('focus.blocked') }
      if (status === 'analysis_failed' || status === 'awaiting_clarification') {
        return { tone: 'warn', text: t('focus.needsInput') }
      }
      return { tone: 'idle', text: t('focus.running') }
    }

    /** 质量结论：把快照可用性、门禁/测试/覆盖率失败归成一个可读状态。 */
    function reliabilityVerdict(report) {
      const snapshot = (report && report.snapshot) || {}
      const availability = snapshot.availability || 'missing'
      if (availability === 'missing') return { tone: 'idle', code: 'missing' }
      if (availability === 'invalid') return { tone: 'error', code: 'invalid' }
      const gates = Array.isArray(snapshot.gates) ? snapshot.gates : []
      const failedGates = gates.filter((gate) => gate.status === 'fail').length
      const tests = snapshot.tests || null
      const failedTests = tests ? Number(tests.failed) || 0 : 0
      const coverage = snapshot.coverage || null
      const lowCoverage = coverage
        ? ['lines', 'statements', 'functions', 'branches'].filter(
            (key) =>
              typeof coverage[key] === 'number' &&
              coverage.thresholds &&
              typeof coverage.thresholds[key] === 'number' &&
              coverage[key] < coverage.thresholds[key],
          ).length
        : 0
      if (failedGates > 0 || failedTests > 0 || lowCoverage > 0) {
        return { tone: 'error', code: 'failed', failedGates, failedTests, lowCoverage }
      }
      if (availability === 'stale') return { tone: 'warn', code: 'stale' }
      return { tone: 'success', code: 'pass' }
    }

    /**
     * 业务要点与验收的对应：按分析里的 BP 编号分组。
     * 没有 point_ids 的验收归为“尚未关联”，保留原文而不猜测归属。
     */
    function businessPointRows(analysis, planTasks) {
      const points =
        analysis && Array.isArray(analysis.businessPoints) ? analysis.businessPoints : []
      const acceptance =
        analysis && Array.isArray(analysis.acceptanceItems) ? analysis.acceptanceItems : []
      const tasks = Array.isArray(planTasks) ? planTasks : []
      const rows = points.map((point) => ({
        id: point.id,
        text: point.behavior || '',
        acceptance: acceptance
          .filter((item) => (item.pointIds || []).includes(point.id))
          .map((item) => item.then || item.when || ''),
        covers: tasks
          .filter((task) => (task.covers || []).includes(point.id))
          .map((task) => task.taskId),
      }))
      const unlinked = acceptance
        .filter((item) => !(item.pointIds || []).length)
        .map((item) => item.then || item.when || '')
      return { rows, unlinked }
    }

    /**
     * 三列阶段状态：只根据已有记录判读，读取中、失败与无记录分别呈现。
     * 状态词与颜色由同一 tone 决定，不把未采集写成通过。
     */
    const ANALYSIS_PROGRESS_TONES = {
      waiting: 'idle',
      queued: 'warn',
      analyzing: 'brand',
      awaiting_retry: 'warn',
      retry_queued: 'warn',
      retrying: 'brand',
      blocked_dependency: 'error',
      failed: 'error',
      awaiting_clarification: 'warn',
      ready: 'success',
      stopped: 'idle',
      cancelled: 'idle',
    }
    const ACTIVE_ANALYSIS_PHASES = new Set([
      'queued',
      'analyzing',
      'awaiting_retry',
      'retry_queued',
      'retrying',
    ])

    function analysisProgressStatus(t, progress) {
      const tone = ANALYSIS_PROGRESS_TONES[progress?.phase]
      return typeof tone === 'string'
        ? {
            tone,
            label: t(`analysis.progress.${progress.phase}`, { attempt: progress.activeAttempt }),
          }
        : null
    }

    function unfinishedAnalysisStatus(t, progress) {
      return progress?.phase === 'ready' ? null : analysisProgressStatus(t, progress)
    }

    function requirementActions(actions, progress) {
      return arrayOf(actions).filter(
        (action) => action !== 'retry-analysis' || !progress || ['failed', 'blocked_dependency'].includes(progress.phase),
      )
    }

    function stageStatuses(t, requirement, tasks, detail) {
      const phase = detail && detail.phase ? detail.phase : 'idle'
      const data = (detail && detail.data) || {}
      if (phase === 'idle' || phase === 'loading') {
        return {
          product: { tone: 'idle', label: t('stage.loading') },
          development: { tone: 'idle', label: t('stage.loading') },
          verification: { tone: 'idle', label: t('stage.loading') },
        }
      }
      if (phase === 'error') {
        return {
          product: { tone: 'error', label: t('wb.error') },
          development: { tone: 'error', label: t('wb.error') },
          verification: { tone: 'error', label: t('wb.error') },
        }
      }
      const analysis = data.analysis || null
      const activity = Array.isArray(data.analysisActivity) ? data.analysisActivity : []
      const latestAttempt = activity[activity.length - 1] || null
      const product =
        analysisProgressStatus(t, data.analysisProgress) ||
        (() => {
          if (analysis) return { tone: 'success', label: t('stage.product.ready') }
          if (requirement && requirement.status === 'awaiting_clarification') {
            return { tone: 'warn', label: t('stage.product.clarify') }
          }
          if (latestAttempt && latestAttempt.outcome === 'failed') {
            return { tone: 'error', label: t('stage.product.failed') }
          }
          return { tone: 'idle', label: t('stage.product.empty') }
        })()
      const development = (() => {
        if (requirement && requirement.status === 'cancelled') {
          return { tone: 'idle', label: t('stage.dev.cancelled') }
        }
        const list = Array.isArray(tasks) ? tasks : []
        if (list.length === 0) return { tone: 'idle', label: t('stage.dev.planning') }
        const delivered = list.filter((task) => task.state === 'delivered').length
        if (delivered === list.length) return { tone: 'success', label: t('stage.dev.delivered') }
        if (list.some((task) => task.state === 'failed')) {
          return { tone: 'error', label: t('stage.dev.failed') }
        }
        if (list.some((task) => task.state === 'blocked')) {
          return { tone: 'error', label: t('stage.dev.blocked') }
        }
        if (list.some((task) => task.state === 'running')) {
          return { tone: 'brand', label: t('stage.dev.running') }
        }
        return { tone: 'idle', label: t('stage.dev.pending') }
      })()
      const verification = data.verification
      const verificationStatus = (() => {
        if (!verification) return { tone: 'idle', label: t('stage.verify.none') }
        if (verification.fresh === false) return { tone: 'warn', label: t('stage.verify.stale') }
        if (verification.verdict === 'pass') {
          return { tone: 'success', label: t('stage.verify.pass') }
        }
        return { tone: 'error', label: t('stage.verify.block') }
      })()
      return { product, development, verification: verificationStatus }
    }

    /**
     * 当前候选之外的最近验证异常：只引用记录里能确认的失败分类与阻塞原因，
     * 与“尚无结论”并存显示，不改写成“验证未通过”。
     */
    function verificationAnomaly(detail) {
      const data = (detail && detail.data) || {}
      const activity = Array.isArray(data.verificationActivity) ? data.verificationActivity : []
      const latest = activity[activity.length - 1]
      if (!latest) return null
      const current = data.verification
      if (current && current.candidateSha256 === latest.candidateSha256) return null
      return {
        blocking: Array.isArray(latest.blocking) ? latest.blocking : [],
        failureKind: latest.failureKind || '',
        verifiedAt: latest.verifiedAt || '',
      }
    }

    /** 验证场景与结论：报告只有场景文字时留在候选层级，不冒充业务要点覆盖。 */
    function verificationScenarioRows(detail) {
      const data = (detail && detail.data) || {}
      const verification = data.verification || null
      const scenarios =
        verification && Array.isArray(verification.scenarios) ? verification.scenarios : []
      return scenarios.map((scenario) => ({
        name: scenario.scenario,
        status: scenario.status,
        evidence: scenario.evidence || '',
      }))
    }

    /** 阶段活动窗口：产品分析与验证尝试的公开记录，不展示推理与原始日志。 */
    function StageActivity(props) {
      const t = props.t
      const stage = props.stage
      const detail = props.detail || {}
      const data = detail.data || {}
      const attempts =
        stage === 'product'
          ? Array.isArray(data.analysisActivity)
            ? data.analysisActivity
            : []
          : Array.isArray(data.verificationActivity)
            ? data.verificationActivity
            : []
      return h(
        'div',
        { className: 'flb-stage-activity' },
        detail.phase === 'error'
          ? h(
              'div',
              { className: 'flb-error-inline', role: 'alert' },
              detail.error || t('wb.error'),
            )
          : null,
        attempts.length === 0
          ? h(
              'div',
              { className: 'flb-stage-activity-empty' },
              h('div', null, t('stage.activity.empty')),
              h('div', { className: 'flb-muted' }, t('stage.activity.emptyHint')),
            )
          : h(
              'ol',
              { className: 'flb-stage-activity-list' },
              attempts
                .slice()
                .reverse()
                .map((attempt, index) =>
                  stage === 'product'
                    ? h(AnalysisAttemptRow, {
                        t,
                        key: `a-${attempt.attempt}-${index}`,
                        attempt,
                      })
                    : h(VerificationAttemptRow, {
                        t,
                        key: `v-${attempt.attemptId || index}-${index}`,
                        attempt,
                      }),
                ),
            ),
      )
    }

    function AnalysisAttemptRow(props) {
      const t = props.t
      const attempt = props.attempt
      const outcomeKey = `stage.activity.outcome.${attempt.outcome}`
      const outcomeLabel = t(outcomeKey)
      const tone =
        attempt.outcome === 'failed' ? 'error' : attempt.outcome === 'stale' ? 'warn' : 'success'
      return h(
        'li',
        { className: 'flb-activity-row', 'data-tone': tone },
        h(
          'div',
          { className: 'flb-activity-head' },
          h(
            'span',
            { className: 'flb-activity-title' },
            t('stage.activity.attempt', { attempt: attempt.attempt }),
          ),
          h(Chip, { tone }, outcomeLabel === outcomeKey ? String(attempt.outcome) : outcomeLabel),
          h(
            'span',
            { className: 'flb-muted' },
            `v${attempt.requirementVersion} · ${attempt.kind} · ${formatMoment(attempt.createdAt)}`,
          ),
        ),
        attempt.detail ? h('p', { className: 'flb-activity-text' }, attempt.detail) : null,
        Array.isArray(attempt.toolCalls) && attempt.toolCalls.length > 0
          ? h(
              'div',
              { className: 'flb-activity-tools' },
              h('span', { className: 'flb-muted' }, t('stage.activity.tools')),
              attempt.toolCalls.map((name) =>
                h('span', { className: 'flb-chip', key: name }, name),
              ),
            )
          : null,
        attempt.model
          ? h(
              'div',
              { className: 'flb-muted' },
              t('stage.activity.model', { model: attempt.model }),
            )
          : null,
      )
    }

    function VerificationAttemptRow(props) {
      const t = props.t
      const attempt = props.attempt
      const blocking = Array.isArray(attempt.blocking) ? attempt.blocking : []
      return h(
        'li',
        {
          className: 'flb-activity-row',
          'data-tone': attempt.verdict === 'pass' ? 'success' : 'error',
        },
        h(
          'div',
          { className: 'flb-activity-head' },
          h(
            'span',
            { className: 'flb-activity-title' },
            t('stage.activity.attempt', { attempt: attempt.attemptNumber }),
          ),
          h(
            Chip,
            { tone: attempt.verdict === 'pass' ? 'success' : 'error' },
            t(
              attempt.verdict === 'pass'
                ? 'stage.activity.verdict.pass'
                : 'stage.activity.verdict.block',
            ),
          ),
          h(
            'span',
            { className: 'flb-muted' },
            `v${attempt.planVersion} · ${shortSha(attempt.candidateSha256 || '')} · ${formatMoment(attempt.verifiedAt)}`,
          ),
        ),
        attempt.failureKind
          ? h(
              'div',
              { className: 'flb-muted' },
              `${t('stage.activity.failureKind')}：${attempt.failureKind}`,
            )
          : null,
        blocking.length > 0
          ? h(
              'div',
              { className: 'flb-activity-blocking' },
              h('div', { className: 'flb-label' }, t('stage.activity.blocking')),
              h(
                'ul',
                { className: 'flb-bullets' },
                blocking.map((reason, index) => h('li', { key: index }, reason)),
              ),
            )
          : null,
        attempt.sessionId
          ? h('div', { className: 'flb-muted' }, `${t('wb.session')}：${attempt.sessionId}`)
          : null,
      )
    }

    const zh = {
      'view.label': '天工',
      'page.title': '天工',
      'page.subtitle': '{project} · 更新于 {time}',
      'page.refresh': '刷新',
      'page.loading': '正在读取记录…',
      'page.retry': '重试',
      'page.empty': '这个项目还没有需求记录。',
      'page.footer': '交互式看板：已准入需求自动推进；停止、取消、重试、构建与上线保持显式动作。',
      'build.version': '运行 {version}',
      'build.started': '启动于 {time}',
      'build.client': '客户端 {sha}',
      'build.sourceMatch': '与源码一致',
      'build.sourceMismatch': '界面与源码不一致',
      'build.sourceSha': '源码 {sha}',
      'build.missing': '运行版本未记录',
      'page.project': '{project}',
      'page.readAt': '上次读取 {time}',
      'focus.deploy': '可以核对上线',
      'focus.build': '可以构建候选安装包',
      'focus.plan': '可生成任务包进入研发',
      'focus.approve': '任务包待批准',
      'focus.advance': '已批准，可执行任务',
      'focus.verify': '任务已交付，可运行验证',
      'focus.requeue': '任务失败后可重新执行',
      'focus.analyze': '分析失败，可重新分析',
      'focus.accepted': '已验收',
      'focus.committed': '已完成并提交',
      'focus.blocked': '需求被阻塞',
      'focus.needsInput': '等待澄清或人工输入',
      'focus.running': '正在推进',
      'reliability.verdict.missing': '质量快照未采集',
      'reliability.verdict.missingHint':
        '运行 make reliability-report 生成门禁、覆盖率与变异数据。',
      'reliability.verdict.invalid': '质量快照不可读',
      'reliability.verdict.invalidHint': '快照存在但无法解析；查看告警或重新生成。',
      'reliability.verdict.failed': '质量门禁未通过',
      'reliability.verdict.failedHint':
        '门禁失败 {gates} 项、测试失败 {tests} 项、覆盖率低于门槛 {coverage} 项。',
      'reliability.verdict.gatesPart': '门禁失败 {count} 项',
      'reliability.verdict.testsPart': '测试失败 {count} 项',
      'reliability.verdict.coveragePart': '覆盖率低于门槛 {count} 项',
      'reliability.verdict.join': '、',
      'reliability.verdict.stale': '质量快照已过期',
      'reliability.verdict.staleHint': '快照落后于当前提交；结论仅作参考。',
      'reliability.verdict.pass': '质量门禁通过',
      'reliability.verdict.passHint': '门禁、测试与覆盖率均达到当前门槛。',
      'reliability.sampleSmall': '样本不足（n={count}）',
      'action.approve': '批准任务包',
      'action.advance': '推进任务',
      'action.plan': '重新生成任务包',
      'action.planHelp': '实现前评审缺失或阻断时重新生成任务包；新任务包仍需评审与批准。',
      'action.verify': '独立验证',
      'action.verifyHelp': '对全部已交付任务的固定候选执行验证计划，通过后才能验收。',
      'action.cancel': '取消需求',
      'action.busy': '处理中…',
      'action.approved': '任务包已批准',
      'action.advanced': '已受理推进请求',
      'action.planned': '已受理重新生成任务包请求',
      'action.verified': '已受理独立验证请求',
      'action.requeue': '重新执行',
      'action.requeueHelp': '任务失败后重新排队一次执行；任务包不变、失败额度照常累计。',
      'action.requeued': '已重新排队执行',
      'action.requeueBlocked': '暂不能重新执行',
      'action.extendBudget': '延长工时',
      'action.extendBudgetHelp': '延长该需求的执行工时；只加上限、不清零已消耗，延长后可重新执行。',
      'action.extendBudgetPrompt': '延长多少小时？（0.5–24；输入 MAX 表示不限）',
      'action.extendedBudget': '已延长工时',
      'action.grantRounds': '追加授权',
      'action.grantRoundsHelp': '失败轮次额度用尽后追加一份授权；累计失败保留，不清零。',
      'action.grantedRounds': '已追加授权',
      'action.retryAnalysis': '重新分析',
      'action.retryAnalysisHelp': '产品分析失败后重新排队一次分析；不改需求版本，失败记录保留。',
      'action.retryAnalysisQueued': '已受理重新分析',
      'action.build': '构建安装包',
      'action.buildHelp': '只从已通过验证的候选工作区构建安装包；验收后才能构建。',
      'action.built': '候选包已构建',
      'action.deploy': '核对上线',
      'action.deployHelp': '安装后核对安装文件、运行版本、需求模块与业务记录。',
      'action.deployPrompt': '输入目标 DSH profile 名称（例如 web）：',
      'action.deployed': '上线核对通过',
      'action.cancelled': '需求已取消',
      'error.transport': '当前页面没有连接服务，无法读取看板。',
      'error.request': '读取看板失败。',
      'filter.all': '全部',
      'filter.active': '进行中',
      'filter.accepted': '已验收',
      'column.requirements': '需求',
      'column.tasks': '任务',
      'column.issues': '问题',
      'summary.requirements': '需求 {count}',
      'summary.active': '进行中 {count}',
      'summary.tasks': '任务 {count}',
      'summary.delivered': '已交付 {count}',
      'summary.issues': '问题 {count}',
      'summary.blocking': '阻断 {count}',
      'status.analysis_pending': '待分析',
      'status.analysis_failed': '产品分析失败',
      'status.awaiting_clarification': '待澄清',
      'status.blocked': '阻塞',
      'status.specified': '已澄清',
      'status.developing': '研发中',
      'status.awaiting_dev_session': '等待研发会话',
      'status.verifying': '验证中',
      'status.committed': '已提交',
      'status.plan_proposed': '待批准',
      'status.approved': '已批准',
      'status.executing': '执行中',
      'status.accepted': '已验收',
      'status.rejected': '已驳回',
      'status.cancelled': '已取消',
      'task.delivered': '已交付',
      'task.pending': '待执行',
      'task.running': '执行中',
      'task.lastActivity': '最后活动 {time}',
      'task.detail': '任务执行详情',
      'task.open': '查看执行过程',
      'task.activity': 'Agent 执行过程',
      'task.noActivity': '暂无活动记录',
      'task.files': '文件',
      'task.acceptance': '验收标准',
      'task.testCommand': '测试命令',
      'task.testLog': '正式测试日志',
      'task.close': '关闭',
      'task.runningTask': '正在执行：{taskId} · {goal} · 最后活动 {time}',
      'task.failed': '失败',
      'task.blocked': '阻塞',
      'task.awaiting_user': '待决定',
      'task.failureReason': '失败原因',
      'task.solution': '解决方案',
      'task.retry': '重试任务',
      'task.retrying': '排队中…',
      'task.retryQueued': '已受理重试请求，等待宿主执行。',
      'task.retryHelp': '重试只重排一次推进：保留失败轮次、证据与批准，不清零。',
      'task.failureRounds': '失败轮次',
      'issue.clarification': '待澄清',
      'issue.blocked': '阻塞',
      'issue.failure_round': '失败轮次',
      'issue.request': '请求',
      'issue.approval': '待批准',
      'issue.severity.blocking': '阻断',
      'issue.severity.attention': '需关注',
      'requirement.version': '需求 v{version}',
      'requirement.plan': '任务包 v{plan}',
      'requirement.noPlan': '未规划',
      'requirement.progress': '{delivered}/{total} 已交付',
      'requirement.approved': '已批准',
      'requirement.approvalAdmitted': '系统准入',
      'requirement.approvalMissing': '未批准',
      'requirement.approvalStale': '批准过期',
      'requirement.planReviewMissing': '未评审',
      'requirement.planReviewPassed': '评审通过',
      'requirement.planReviewBlocked': '评审阻断',
      'requirement.verificationMissing': '未验证',
      'requirement.verificationPassed': '验证通过',
      'requirement.verificationBlocked': '验证阻断',
      'requirement.verificationStale': '验证过期',
      'requirement.failureRounds': '失败轮次 {count}（剩余 {remaining}）',
      'requirement.failureRoundsUnlimited': '失败轮次 {count}（额度 MAX）',
      'requirement.expand': '展开详情',
      'requirement.collapse': '收起详情',
      'task.meta': '{reqId} · 任务包 v{plan}',
      'task.goal': '{taskId} · {goal}',
      'issue.meta': '{reqId} · {kind}',
      'empty.requirements': '没有需求记录',
      'empty.tasks': '还没有任务包',
      'empty.issues': '没有待处理问题',
      'detail.loading': '正在读取需求详情…',
      'detail.error': '读取需求详情失败。',
      'detail.goal': '分析目标',
      'detail.noAnalysis': '尚未分析',
      'detail.clarifications': '待澄清',
      'detail.acceptance': '验收标准',
      'detail.tasks': '任务状态',
      'detail.approval': '批准',
      'detail.approvedBy': '{by} 于 {at} 批准任务包 v{plan}',
      'detail.notApproved': '任务包未批准或批准已过期；不能推进',
      'detail.failures': '失败轮次',
      'detail.requests': '待处理请求',
      'detail.noRequests': '没有待处理请求',
      'node.intake.req': '需求 {reqId}',
      'node.intake.status': '已收到你的需求，我来梳理。',
      'node.intake.duplicate': '这份需求已经收到，继续使用原来的记录。',
      'node.intake.revised': '已收到修订，接着处理这条需求。',
      'node.analysis.title': '我先整理了一下你的需求。',
      'node.analysis.problemIntro': '我梳理了问题现象，以及怎么确认修好了。',
      'node.analysis.details': '查看需求说明',
      'node.analysis.version': '分析 v{analysisVersion} · 需求 v{requirementVersion}',
      'kind.requirement': '需求',
      'kind.problem': '问题',
      'detail.analysisKind': '输入类型',
      'node.analysis.prototype': '原型演练',
      'node.analysis.scopeList': '本次范围内',
      'node.analysis.scenarios': '业务场景',
      'node.analysis.rules': '业务规则',
      'node.analysis.exceptions': '异常与边界',
      'node.analysis.nonGoals': '非目标',
      'node.analysis.acceptance': '验收标准',
      'node.analysis.clarifications': '待澄清',
      'node.analysis.meta': '模型 {model} · 提示词 {promptVersion}',
      'node.error.title': '需求受理失败。',
      'node.error.analysisTitle': '本轮产品分析未完成。',
      'node.error.reviewTitle': '评审失败。',
      'node.error.details': '查看关联需求',
      'node.error.req': '需求 {reqId}',
      'node.clarification.title': '查看当时提出的问题',
      'node.clarification.questions': '需要回答',
      'node.answer.title': '已收到你的回答。',
      'chat.analysisPending': '「{title}」已受理，等待产品分析。',
      'chat.specified': '「{title}」的需求说明已整理好。',
      'chat.clarify': '关于「{title}」，我还想确认下面的问题。',
      'chat.progress': '「{title}」当前进度为「{status}」。',
      'chat.seeProgress': '可以在「天工」查看进展。',
      'chat.currentSummary': '查看需求摘要',
      'chat.otherProgress': '查看其他需求进展',
      'chat.progressUnavailable': '暂时读不到需求进展，可以稍后再看。',
      'chat.answerLabel': '回答「{question}」',
      'chat.answerPlaceholder': '在这里写下回答…',
      'chat.answerSubmit': '提交回答',
      'chat.answerSaving': '正在提交…',
      'chat.answer.saved': '已收到你的回答。',
      'chat.answer.analysisFailed': '回答已保存。产品分析稍后可以在天工重试。',
      'chat.answer.failed': '暂时无法确认提交结果。回答已保留，可以重试。',
      'chat.answer.stale': '问题已更新。回答已保留，请核对当前问题。',
      'chat.answerRetained': '查看更新前保留的回答',
      'chat.yourAnswer': '你的回答',
      'analysis.progress.waiting': '等待分析',
      'analysis.progress.queued': '分析已排队',
      'analysis.progress.analyzing': '正在分析（第 {attempt} 次）',
      'analysis.progress.awaiting_retry': '等待自动重试',
      'analysis.progress.retry_queued': '重试已排队',
      'analysis.progress.retrying': '正在重试（第 {attempt} 次分析）',
      'analysis.progress.blocked_dependency': '分析准备受阻',
      'analysis.progress.dependencyReason': '本轮尚未调用模型',
      'analysis.progress.failed': '分析失败，需手动重试',
      'analysis.progress.awaiting_clarification': '等待澄清',
      'analysis.progress.ready': '已形成说明',
      'analysis.progress.stopped': '已停止',
      'analysis.progress.cancelled': '已取消',
      'analysis.progress.reason': '最近失败原因',
      'analysis.progress.stopReason': '停止原因',
      'analysis.progress.blocked_dependency': '分析准备受阻',
      'analysis.progress.retryAt': '最早可重试时间 {time}',
      'analysis.progress.history': '分析记录（{count} 次）',
      'analysis.progress.recentHistory': '分析记录（最近 {shown} 次，共 {count} 次）',
      'analysis.progress.kind.initial': '初次分析',
      'analysis.progress.kind.auto': '自动重试',
      'analysis.progress.kind.manual': '手动重试',
      'analysis.progress.staleRead': '刷新未成功，显示上次读取的进展。',
      'analysis.progress.previousSpec': '以下为历史需求 v{version} 的说明。',
      'chat.answerLabel': '回答「{question}」',
      'chat.answerPlaceholder': '在这里写下回答…',
      'chat.answerSubmit': '提交回答',
      'chat.answerSaving': '正在提交…',
      'chat.answer.saved': '已收到你的回答。',
      'chat.answer.analysisFailed': '回答已保存。产品分析稍后可以在天工重试。',
      'chat.answer.failed': '暂时无法确认提交结果。回答已保留，可以重试。',
      'chat.answer.stale': '问题已更新。回答已保留，请核对当前问题。',
      'chat.answerRetained': '查看更新前保留的回答',
      'chat.yourAnswer': '你的回答',
      'chat.newRequirement': '想提另一条需求时，在输入框以「新需求：」开头。',
      'node.plan.title': '研发方案已整理好。',
      'node.plan.summary': '我把这条需求拆成了 {count} 项研发任务。',
      'node.plan.details': '查看方案和任务',
      'node.plan.version': '任务包 v{planVersion} · 需求 v{requirementVersion}',
      'node.plan.approach': '实施方案',
      'node.plan.risks': '风险',
      'node.plan.files': '文件',
      'node.plan.depends': '依赖',
      'node.plan.verification': '验证任务',
      'node.plan.busy': '处理中…',
      'node.plan.stop': '停止需求',
      'node.plan.stopped': '已请求停止',
      'node.plan.candidate': '候选产物 SHA-256',
      'node.plan.review': '实现前评审',
      'node.plan.verificationState': '独立验证',
      'node.plan.verificationMissing': '全部任务已交付，但尚未独立验证。',
    }

    const en = {
      'view.label': 'Forge',
      'page.title': 'Forge',
      'page.subtitle': '{project} · updated {time}',
      'page.refresh': 'Refresh',
      'page.loading': 'Reading records…',
      'page.retry': 'Retry',
      'page.empty': 'No requirements yet.',
      'page.footer':
        'Interactive board: admitted requirements advance automatically; stop, cancel, retry, build and deploy remain explicit actions.',
      'build.version': 'Running {version}',
      'build.started': 'started {time}',
      'build.client': 'client {sha}',
      'build.sourceMatch': 'matches source',
      'build.sourceMismatch': 'UI differs from source',
      'build.sourceSha': 'source {sha}',
      'build.missing': 'running version not recorded',
      'page.project': '{project}',
      'page.readAt': 'Read at {time}',
      'focus.deploy': 'Ready to verify deployment',
      'focus.build': 'Ready to build a candidate package',
      'focus.plan': 'Ready to plan development',
      'focus.approve': 'Task plan awaiting approval',
      'focus.advance': 'Approved; ready to execute tasks',
      'focus.verify': 'Tasks delivered; ready to verify',
      'focus.requeue': 'Task failed; retry when ready',
      'focus.analyze': 'Analysis failed; retry analysis',
      'focus.accepted': 'Accepted',
      'focus.committed': 'Committed',
      'focus.blocked': 'Requirement blocked',
      'focus.needsInput': 'Waiting for clarification or input',
      'focus.running': 'In progress',
      'reliability.verdict.missing': 'Quality snapshot missing',
      'reliability.verdict.missingHint':
        'Run make reliability-report to collect gates, coverage and mutation data.',
      'reliability.verdict.invalid': 'Quality snapshot unreadable',
      'reliability.verdict.invalidHint':
        'The snapshot exists but cannot be parsed; inspect warnings or regenerate.',
      'reliability.verdict.failed': 'Quality gates failed',
      'reliability.verdict.failedHint':
        '{gates} gate(s) failed, {tests} test(s) failed, {coverage} coverage metric(s) below threshold.',
      'reliability.verdict.gatesPart': '{count} gate(s) failed',
      'reliability.verdict.testsPart': '{count} test(s) failed',
      'reliability.verdict.coveragePart': '{count} coverage metric(s) below threshold',
      'reliability.verdict.join': ', ',
      'reliability.verdict.stale': 'Quality snapshot stale',
      'reliability.verdict.staleHint':
        'The snapshot is behind the current commit; treat it as reference only.',
      'reliability.verdict.pass': 'Quality gates passing',
      'reliability.verdict.passHint': 'Gates, tests and coverage all meet the current thresholds.',
      'reliability.sampleSmall': 'small sample (n={count})',
      'action.approve': 'Approve task package',
      'action.advance': 'Advance tasks',
      'action.plan': 'Regenerate task package',
      'action.planHelp':
        'Regenerate the task package when the pre-implementation review is missing or blocking; the new package still needs review and approval.',
      'action.verify': 'Independent verification',
      'action.verifyHelp':
        'Run the verification plan against the fixed candidate after every task is delivered; acceptance requires a passing result.',
      'action.cancel': 'Cancel requirement',
      'action.busy': 'Working…',
      'action.approved': 'Task package approved',
      'action.advanced': 'Advance request accepted',
      'action.planned': 'Regeneration request accepted',
      'action.verified': 'Verification request accepted',
      'action.requeue': 'Re-run',
      'action.requeueHelp':
        'Queue one more execution after a failure; the plan stays the same and failure rounds still count.',
      'action.requeued': 'Re-execution queued',
      'action.requeueBlocked': 'Cannot re-run yet',
      'action.extendBudget': 'Extend budget',
      'action.extendBudgetHelp':
        'Extend this requirement’s work budget; consumed time is preserved and it can be re-run afterwards.',
      'action.extendBudgetPrompt': 'How many hours to extend? (0.5–24; type MAX for unlimited)',
      'action.extendedBudget': 'Budget extended',
      'action.grantRounds': 'Grant more rounds',
      'action.grantRoundsHelp':
        'Grant one more failure-round allowance after the quota is exhausted; history is preserved.',
      'action.grantedRounds': 'Failure rounds granted',
      'action.retryAnalysis': 'Retry analysis',
      'action.retryAnalysisHelp':
        'Queue one more product analysis after a failure; the requirement version stays the same and failure records are kept.',
      'action.retryAnalysisQueued': 'Analysis retry queued',
      'action.build': 'Build installable candidate',
      'action.buildHelp':
        'Build only from the verified candidate workspace; acceptance is required first.',
      'action.built': 'Candidate package built',
      'action.deploy': 'Check deployment',
      'action.deployHelp':
        'After installation, check installed files, running version, requirement modules and business records.',
      'action.deployPrompt': 'Target DSH profile name (for example web):',
      'action.deployed': 'Deployment checks passed',
      'action.cancelled': 'Requirement cancelled',
      'error.transport': 'This page has no connection service, so the board cannot be read.',
      'error.request': 'Reading the board failed.',
      'filter.all': 'All',
      'filter.active': 'Active',
      'filter.accepted': 'Accepted',
      'column.requirements': 'Requirements',
      'column.tasks': 'Tasks',
      'column.issues': 'Issues',
      'summary.requirements': 'Requirements {count}',
      'summary.active': 'Active {count}',
      'summary.tasks': 'Tasks {count}',
      'summary.delivered': 'Delivered {count}',
      'summary.issues': 'Issues {count}',
      'summary.blocking': 'Blocking {count}',
      'status.analysis_pending': 'Analysis pending',
      'status.analysis_failed': 'Product analysis failed',
      'status.awaiting_clarification': 'Awaiting answers',
      'status.blocked': 'Blocked',
      'status.specified': 'Specified',
      'status.developing': 'Developing',
      'status.awaiting_dev_session': 'Awaiting dev session',
      'status.verifying': 'Verifying',
      'status.committed': 'Committed',
      'status.plan_proposed': 'Awaiting approval',
      'status.approved': 'Approved',
      'status.executing': 'Executing',
      'status.accepted': 'Accepted',
      'status.rejected': 'Rejected',
      'status.cancelled': 'Cancelled',
      'task.delivered': 'Delivered',
      'task.pending': 'Pending',
      'task.running': 'Running',
      'task.lastActivity': 'Last activity {time}',
      'task.detail': 'Task execution detail',
      'task.open': 'View execution',
      'task.activity': 'Agent execution',
      'task.noActivity': 'No activity yet',
      'task.files': 'Files',
      'task.acceptance': 'Acceptance',
      'task.testCommand': 'Test command',
      'task.testLog': 'Formal test log',
      'task.close': 'Close',
      'task.runningTask': 'Running: {taskId} · {goal} · last activity {time}',
      'task.failed': 'Failed',
      'task.blocked': 'Blocked',
      'task.awaiting_user': 'Awaiting decision',
      'task.failureReason': 'Failure reason',
      'task.solution': 'Solution',
      'task.retry': 'Retry task',
      'task.retrying': 'Queuing…',
      'task.retryQueued': 'Retry request accepted; waiting for the host.',
      'task.retryHelp':
        'A retry queues one more advance; failure rounds, evidence and approval are kept.',
      'task.failureRounds': 'Failure rounds',
      'issue.clarification': 'Clarification',
      'issue.blocked': 'Blocked',
      'issue.failure_round': 'Failure round',
      'issue.request': 'Request',
      'issue.approval': 'Approval',
      'issue.severity.blocking': 'Blocking',
      'issue.severity.attention': 'Attention',
      'requirement.version': 'Requirement v{version}',
      'requirement.plan': 'Plan v{plan}',
      'requirement.noPlan': 'No plan',
      'requirement.progress': '{delivered}/{total} delivered',
      'requirement.approved': 'Approved',
      'requirement.approvalAdmitted': 'System-admitted',
      'requirement.approvalMissing': 'Not approved',
      'requirement.approvalStale': 'Approval stale',
      'requirement.planReviewMissing': 'Not reviewed',
      'requirement.planReviewPassed': 'Review passed',
      'requirement.planReviewBlocked': 'Review blocked',
      'requirement.verificationMissing': 'Not verified',
      'requirement.verificationPassed': 'Verified',
      'requirement.verificationBlocked': 'Verification blocked',
      'requirement.verificationStale': 'Verification stale',
      'requirement.failureRounds': '{count} failure rounds ({remaining} left)',
      'requirement.failureRoundsUnlimited': '{count} failure rounds (quota MAX)',
      'requirement.expand': 'Show details',
      'requirement.collapse': 'Hide details',
      'task.meta': '{reqId} · plan v{plan}',
      'task.goal': '{taskId} · {goal}',
      'issue.meta': '{reqId} · {kind}',
      'empty.requirements': 'No requirements',
      'empty.tasks': 'No task plan yet',
      'empty.issues': 'No open issues',
      'detail.loading': 'Reading requirement details…',
      'detail.error': 'Reading requirement details failed.',
      'detail.goal': 'Goal',
      'detail.noAnalysis': 'Not analyzed yet',
      'detail.clarifications': 'Clarifications',
      'detail.acceptance': 'Acceptance criteria',
      'detail.tasks': 'Task status',
      'detail.approval': 'Approval',
      'detail.approvedBy': '{by} approved plan v{plan} at {at}',
      'detail.notApproved':
        'The plan is not approved (or the approval is stale); it cannot advance',
      'detail.failures': 'Failure rounds',
      'detail.requests': 'Pending requests',
      'detail.noRequests': 'No pending requests',
      'node.intake.req': 'Requirement {reqId}',
      'node.intake.status': 'I received your requirement and will review it.',
      'node.intake.duplicate': 'I already have this requirement and will use the existing record.',
      'node.intake.revised': 'I received your revision and will continue on this requirement.',
      'node.analysis.title': 'I’ve summarized your requirement.',
      'node.analysis.problemIntro': 'I’ve summarized the issue and how to tell when it’s fixed.',
      'node.analysis.details': 'View requirement notes',
      'node.analysis.version': 'Analysis v{analysisVersion} · requirement v{requirementVersion}',
      'kind.requirement': 'Requirement',
      'kind.problem': 'Problem',
      'detail.analysisKind': 'Input type',
      'node.analysis.prototype': 'Prototype run',
      'node.analysis.scopeList': 'In scope',
      'node.analysis.scenarios': 'Scenarios',
      'node.analysis.rules': 'Business rules',
      'node.analysis.exceptions': 'Exceptions and boundaries',
      'node.analysis.nonGoals': 'Non-goals',
      'node.analysis.acceptance': 'Acceptance criteria',
      'node.analysis.clarifications': 'Clarifications',
      'node.analysis.meta': 'Model {model} · prompt {promptVersion}',
      'node.error.title': 'Requirement intake failed.',
      'node.error.analysisTitle': 'This round of product analysis did not complete.',
      'node.error.reviewTitle': 'Review failed.',
      'node.error.details': 'View related requirement',
      'node.error.req': 'Requirement {reqId}',
      'node.clarification.title': 'View the earlier questions',
      'node.clarification.questions': 'Questions to answer',
      'node.answer.title': 'I received your answer.',
      'chat.analysisPending': '“{title}” was received and is waiting for product analysis.',
      'chat.specified': 'The requirement notes for “{title}” are ready.',
      'chat.clarify': 'I have a few questions about “{title}”.',
      'chat.progress': '“{title}” is currently marked “{status}”.',
      'chat.seeProgress': 'You can follow its progress in Forge.',
      'chat.currentSummary': 'View requirement summary',
      'chat.otherProgress': 'View progress on other requirements',
      'chat.progressUnavailable': 'Progress is temporarily unavailable. Check back in a moment.',
      'chat.answerLabel': 'Answer “{question}”',
      'chat.answerPlaceholder': 'Write your answer here…',
      'chat.answerSubmit': 'Submit answer',
      'chat.answerSaving': 'Submitting…',
      'chat.answer.saved': 'I received your answer.',
      'chat.answer.analysisFailed': 'Your answer was saved. You can retry the analysis in Forge.',
      'chat.answer.failed': 'Submission could not be confirmed. Your answer is still here and can be retried.',
      'chat.answer.stale': 'The question changed. Your answer is still here. Check the latest question.',
      'chat.answerRetained': 'View the saved draft for the earlier question',
      'chat.yourAnswer': 'Your answer',
      'analysis.progress.waiting': 'Waiting for analysis',
      'analysis.progress.queued': 'Analysis queued',
      'analysis.progress.analyzing': 'Analyzing (attempt {attempt})',
      'analysis.progress.awaiting_retry': 'Waiting for automatic retry',
      'analysis.progress.retry_queued': 'Retry queued',
      'analysis.progress.retrying': 'Retrying (attempt {attempt})',
      'analysis.progress.blocked_dependency': 'Analysis preparation blocked',
      'analysis.progress.dependencyReason': 'No model call started for this run',
      'analysis.progress.failed': 'Analysis failed. Retry manually.',
      'analysis.progress.awaiting_clarification': 'Waiting for clarification',
      'analysis.progress.ready': 'Spec ready',
      'analysis.progress.stopped': 'Stopped',
      'analysis.progress.cancelled': 'Cancelled',
      'analysis.progress.reason': 'Latest failure',
      'analysis.progress.stopReason': 'Reason for stopping',
      'analysis.progress.blocked_dependency': 'Analysis preparation blocked',
      'analysis.progress.retryAt': 'Eligible for retry from {time}',
      'analysis.progress.history': 'Analysis history ({count} attempts)',
      'analysis.progress.recentHistory': 'Analysis history (latest {shown} of {count} attempts)',
      'analysis.progress.kind.initial': 'Initial analysis',
      'analysis.progress.kind.auto': 'Automatic retry',
      'analysis.progress.kind.manual': 'Manual retry',
      'analysis.progress.staleRead': 'Refresh failed. Showing the last recorded progress.',
      'analysis.progress.previousSpec': 'The specification below belongs to requirement v{version}.',
      'chat.answerLabel': 'Answer “{question}”',
      'chat.answerPlaceholder': 'Write your answer here…',
      'chat.answerSubmit': 'Submit answer',
      'chat.answerSaving': 'Submitting…',
      'chat.answer.saved': 'I received your answer.',
      'chat.answer.analysisFailed': 'Your answer was saved. You can retry the analysis in Forge.',
      'chat.answer.failed': 'Submission could not be confirmed. Your answer is still here and can be retried.',
      'chat.answer.stale': 'The question changed. Your answer is still here. Check the latest question.',
      'chat.answerRetained': 'View the saved draft for the earlier question',
      'chat.yourAnswer': 'Your answer',
      'chat.newRequirement': 'To submit a separate requirement, start your message with “新需求:”.',
      'node.plan.title': 'The development plan is ready.',
      'node.plan.summary': 'I broke this requirement down into {count} development tasks.',
      'node.plan.details': 'View plan and tasks',
      'node.plan.version': 'Plan v{planVersion} · Requirement v{requirementVersion}',
      'node.plan.approach': 'Approach',
      'node.plan.risks': 'Risks',
      'node.plan.files': 'Files',
      'node.plan.depends': 'Depends on',
      'node.plan.verification': 'Verification task',
      'node.plan.busy': 'Working…',
      'node.plan.stop': 'Stop requirement',
      'node.plan.stopped': 'Stop requested',
      'node.plan.candidate': 'Candidate artifact SHA-256',
      'node.plan.review': 'Pre-implementation review',
      'node.plan.verificationState': 'Independent verification',
      'node.plan.verificationMissing':
        'Every task is delivered but no independent verification exists yet.',
    }

    const workbenchZh = {
      'nav.overview': '总览',
      'nav.requirements': '需求',
      'nav.tasks': '任务',
      'nav.issues': '问题',
      'nav.product': '产品',
      'nav.reliability': '度量',
      'nav.ops': '运维',
      'nav.label': '天工页面',
      'search.placeholder': '搜索需求、任务、问题…',
      'search.label': '搜索工作台',
      'search.clear': '清除搜索',
      'search.results': '搜索“{query}”：匹配 {count} 条需求{truncated}',
      'search.truncated': '，仅显示前 {limit} 条',
      'search.noResults': '没有匹配“{query}”的记录',
      'page.refreshing': '刷新中…',
      'page.source': '事实来自 SQLite 与登记证据',
      'requirement.runningTask': '正在执行：{taskId} · {goal} · 最后活动 {time}',
      'requirement.failedTasks': '失败任务 {count}',
      'requirement.clarifications': '待澄清 {count}',
      'requirement.stopRequested': '停止请求',
      'task.awaiting_input': '等待输入',
      'task.waitingCard': '等待输入：{taskId} · {goal} · 最后活动 {time}',
      'task.goalTitle': '目标',
      'task.dependsOn': '依赖',
      'task.verification': '验证任务',
      'task.openDetail': '查看执行',
      'task.openRequirement': '查看需求',
      'task.heartbeatStale': '心跳超过 60 秒，可能已停滞；需核对现场',
      'task.heartbeatNote': '最后活动/心跳只证明观测时间，不是任务正常推进或已完成的证明。',
      'task.waitingInputBanner':
        '最近活动显示 Agent 可能在等待人工输入（ask_user_question）；需要人工回答，不能把心跳当作推进。',
      'task.stopBanner': '已记录停止请求；请求停止不等于已经停稳，仍可能有未收口动作。',
      'task.activityMeta': '仅显示最近 {shown} 条，共 {total} 条活动记录。',
      'task.testLogMeta': '路径：{path} · {bytes} 字节',
      'task.testLogTruncated': '日志已截断：仅显示末尾 4000 字符；完整内容见上方路径。',
      'task.review': '独立审查',
      'task.reviewVerdict': '结论',
      'task.reviewSummary': '摘要',
      'task.reviewFindings': '发现',
      'task.reviewBlocking': '阻断项',
      'task.reviewNone': '尚无独立审查结论（可能未执行、失败或证据未落盘）。',
      'task.reviewNote':
        '这是最近一次落盘的审查记录；不一定是当前失败的直接原因，请结合失败原因与日志判断。',
      'task.evidence': '证据身份',
      'task.artifact': '交付产物',
      'task.artifactMissing': '尚无交付产物；任务可能未交付或证据未落盘。',
      'task.evidenceMissing': '尚无证据路径记录。',
      'task.retryNotAllowed': '当前不能重试：{reason}',
      'hint.paths': '证据路径与会话',
      'detail.original': '原始需求',
      'detail.currentVersion': '当前版本 v{version}',
      'detail.history': '查看版本历史（{count} 个旧版本）',
      'detail.versionMeta': 'v{version} · {time} · {by}',
      'detail.analysis': '分析结果',
      'detail.spec': '需求说明',
      'detail.specScope': '范围与待决定事项',
      'detail.prototypeStatus': '原型演练',
      'detail.prototypePending': '待演练',
      'detail.prototypeExecuted': '已演练',
      'detail.prototypeNotApplicable': '不适用',
      'detail.prototypeLocator': '原型位置',
      'detail.prototypeObserved': '观察结果',
      'detail.problemPhenomenon': '现象',
      'detail.problemImpact': '影响',
      'detail.problemRepro': '复现线索',
      'detail.problemFix': '修复判据',
      'detail.problemObservation': '观察位置',
      'detail.scope': '本次范围内',
      'detail.specPoints': '业务要点与验收',
      'detail.specAssumptions': '假设与依据',
      'detail.specCheck': '规格校验',
      'detail.specCheckPass': '通过',
      'detail.specImpactHistory': '变更影响归档',
      'detail.specChangeImpact': '变更影响',
      'detail.specChangeNone': '没有结构性变化，无需重新验证',
      'detail.specChangeInvalid': '需要重新验证',
      'detail.specChanges': '本次澄清后的变化',
      'detail.specHistory': '分析与澄清历史',
      'detail.specFirst': '首次结构化说明。',
      'detail.specNoChanges': '本次没有新增或修改的业务要点。',
      'detail.specAdded': '新增',
      'detail.specChanged': '修改',
      'detail.specRemoved': '移除',
      'detail.specResolved': '已解决澄清',
      'detail.specOpen': '仍待澄清',
      'detail.specConflicts': '与已有承诺的冲突（需要决定取舍）',
      'detail.specOptions': '可选择的取舍',
      'detail.specDecision': '需要决定',
      'detail.specNewQuestions': '新待澄清',
      'detail.specAssumption': '假设',
      'detail.specReviews': '需求评审',
      'detail.specNoReviews': '尚未评审',
      'detail.specReviewPass': '通过',
      'detail.specReviewFail': '不通过',
      'detail.specReviewCheck': '检查项',
      'detail.specDiscovery': '发现层',
      'detail.specNoDiscovery': '没有记录机会与备选方案',
      'detail.specOpportunity': '机会',
      'detail.specSolution': '方案',
      'detail.specSolutionChosen': '选中',
      'detail.specSolutionTradeoffs': '取舍',
      'detail.specSolutionRationale': '理由',
      'detail.specTraceability': '追踪矩阵',
      'detail.specTracePoint': '业务要点',
      'detail.specTraceAcceptance': '验收',
      'detail.specTraceSamples': '样例',
      'detail.specTraceEvidence': '依据',
      'detail.specTraceTasks': '任务',
      'detail.specTraceUncovered': '缺样例',
      'detail.specAssumptionStatus': '验证结果',
      'detail.specAssumptionEvidence': '证据',
      'detail.specAssumptionCategory': '类别',
      'detail.specAssumptionTest': '验证',
      'detail.specAssumptionThreshold': '通过阈值',
      'detail.specNeedsConfirm': '待确认',
      'detail.specReferences': '查证依据',
      'detail.specUiMap': '功能地图与界面',
      'detail.specQuality': '质量属性',
      'detail.specNoQuality': '没有记录非功能约束',
      'detail.specQualityTarget': '目标',
      'detail.specQualityMeasure': '测量',
      'detail.specData': '数据要求',
      'detail.specNoData': '没有记录数据变化',
      'detail.specDataFields': '字段',
      'detail.specDataRetention': '保留',
      'detail.specDataPii': '个人信息',
      'detail.specSamples': '验收样例',
      'detail.specGaps': '待补材料',
      'detail.specRefVersion': '适用版本',
      'detail.specRefExcerpt': '摘录',
      'detail.specRefMapped': '关联',
      'detail.specUiStates': '适用状态',
      'detail.specUiPrototype': '原型',
      'detail.specSampleNormal': '正常样例',
      'detail.specSampleCounter': '反例',
      'detail.specSampleData': '数据',
      'detail.specSamplePrecondition': '前置',
      'detail.specSampleSteps': '操作',
      'detail.specSampleExpected': '预期',
      'detail.specSampleObserve': '观察位置',
      'detail.specNoReferences': '尚未提供带适用版本与摘录的查证依据。',
      'detail.specNoUiMap': '本需求未声明界面或用户路径变化。',
      'detail.specNoSamples': '尚未提供固定数据、操作与独立预期的验收样例。',
      'detail.specWorkingAssumption': '工作假设',
      'detail.specPoint': '用户/角色',
      'detail.specTrigger': '触发',
      'detail.specBehavior': '预期行为',
      'detail.specSource': '依据',
      'detail.specExceptions': '异常与边界',
      'detail.specAcceptance': '可观察验收',
      'detail.answer': '回答',
      'detail.specGiven': '前置条件',
      'detail.specWhen': '操作',
      'detail.specThen': '可观察结果',
      'detail.specAnalysisRecord': '分析记录',
      'spec.basis.user_requirement': '用户明确要求',
      'spec.basis.project_convention': '项目约定',
      'spec.basis.external_material': '外部资料',
      'spec.exceptions.assessed': '已评估',
      'spec.exceptions.not_applicable': '已评估且不适用',
      'spec.exceptions.unanalyzed': '尚未分析',
      'detail.rules': '业务规则',
      'detail.exceptions': '异常与边界',
      'detail.nonGoals': '非目标',
      'detail.analysisMeta': '模型与提示词',
      'detail.toolCalls': '分析工具调用',
      'detail.scenarios': '业务场景',
      'detail.technicalSolution': '技术方案',
      'detail.approach': '实施步骤',
      'detail.risks': '风险',
      'detail.plan': '任务包 v{plan}',
      'detail.planTasks': '任务包',
      'detail.noPlanDetail': '尚无任务包，或任务包正文不可读。',
      'detail.openTask': '查看执行',
      'detail.dependsOn': '依赖',
      'detail.files': '允许文件',
      'detail.evidence': '系统准入与受控提交',
      'detail.admission': '最近一次系统准入',
      'detail.admissionDecision': '决策',
      'detail.admissionCode': '代码',
      'detail.admissionReason': '原因',
      'detail.admissionAt': '准入时间',
      'detail.admissionEmpty': '没有系统准入记录',
      'detail.commitEvidence': '最近一次受控提交',
      'detail.commitSha': '提交',
      'detail.commitMessage': '提交信息',
      'detail.commitFiles': '文件',
      'detail.commitAt': '提交时间',
      'detail.commitEmpty': '没有受控提交记录',
      'detail.decision.admit': '准入通过',
      'detail.decision.block': '拒绝准入',
      'detail.delivery': '交付进度与验收依据',
      'detail.progressNote':
        '已交付 {delivered}/{total} · 失败 {failed} · 执行中 {running} · 等待输入 {awaitingInput}',
      'detail.artifacts': '交付物与证据身份',
      'detail.noArtifacts': '尚无交付产物。',
      'detail.artifactTask': '任务 {taskId}',
      'detail.candidate': '候选摘要',
      'detail.testEvidence': '测试证据',
      'detail.reviewEvidence': '审查证据',
      'detail.authorization': '授权来源',
      'detail.recordedAt': '记录时间',
      'detail.baseline': '基线',
      'detail.acceptanceRecord': '验收记录',
      'detail.acceptedMeta': '{by} · {time} · {source}',
      'detail.notAccepted': '未验收；验收仍在任务包会话完成。',
      'detail.candidatePackage': '候选包',
      'detail.planReview': '实现前评审',
      'detail.noPlanReview': '尚未取得实现前评审结论；不能批准。',
      'detail.verification': '独立验证',
      'detail.noVerification': '尚未完成独立验证；不能验收。',
      'detail.verificationFresh': '结论绑定当前候选',
      'detail.verificationStale': '结论不绑定当前候选，需重新验证',
      'detail.verdict.pass': '通过',
      'detail.verdict.block': '阻断',
      'detail.blocking': '阻断原因',
      'detail.scenarios': '验证场景',
      'detail.clarificationHint': '回答请在 ForgeLoop 业务会话输入；本页不提供回答入口。',
      'wb.release': '发布与运行',
      'wb.businessReview': '业务终审',
      'wb.candidate': '候选包',
      'wb.deployment': '部署核对',
      'action.stop': '请求停止',
      'action.stopHelp': '请求停止会撤销待执行请求；完成前不能认定已经停稳。',
      'action.stopConfirm': '确认请求停止该需求？停止请求会撤销待执行请求，结果仍需核对。',
      'action.stopReason': '从天工工作台请求停止',
      'action.cancelReason': '从天工工作台取消',
      'action.stopped': '已请求停止；结果需核对',
      'issue.openTask': '查看任务',
      'issue.openRequirement': '查看需求',
      'issue.taskMeta': '任务 {taskId}',
      'overview.stat.requirements': '需求',
      'overview.stat.active': '进行中',
      'overview.stat.tasks': '任务',
      'overview.stat.delivered': '已交付',
      'overview.stat.issues': '问题',
      'overview.stat.blocking': '阻断',
      'overview.autonomyTitle': '自主率统计',
      'overview.autonomy.devInvolvement': '研发人工介入率',
      'overview.autonomy.devSuccess': '研发自主成功率',
      'overview.autonomy.opsInvolvement': '运维人工介入率',
      'overview.autonomy.opsSuccess': '运维自主恢复率',
      'overview.autonomy.sample': '{numerator}/{denominator}',
      'overview.autonomy.noSample': '无样本',
      'overview.autonomyHint':
        '人工介入包括追加授权、延长工时、停止/取消、人工请求与多版本修订；自主成功率只统计验证通过且受控提交的需求。',
      'overview.runningTitle': '当前执行与等待输入',
      'overview.runningEmpty': '当前没有执行中或等待输入的任务。',
      'overview.attentionTitle': '需要处理',
      'overview.attentionEmpty': '当前没有待处理问题。',
      'overview.attentionMore': '查看全部 {count} 个问题',
      'overview.nextTitle': '下一步可以做什么',
      'overview.featuresTitle': '工作台能力与边界',
      'overview.feature.nav': '统一导航：总览 / 需求 / 任务 / 问题',
      'overview.feature.search': '搜索需求、分析、任务、失败与请求说明',
      'overview.feature.detail': '需求原文/版本、任务包、交付进度与验收依据',
      'overview.feature.debug': '执行状态、心跳、日志、审查结论与证据身份',
      'overview.feature.actions': '批准、推进、重试、请求停止与取消；验收仍在任务包会话',
      'overview.boundaryHeartbeat': '心跳/最后活动不是推进证明；超过 60 秒未更新时标记可能停滞。',
      'overview.boundarySource': '事实来自 SQLite 与已登记证据；页面不另存业务状态。',
      'overview.boundaryStop': '停止请求不等于已经停稳；未交付任务按失败收口，可重新执行。',
      'overview.boundaryAccept': '天工页不提供验收；验收仍在任务包会话完成。',
      'overview.boundaryClarification': '待澄清回答仍在 ForgeLoop 业务会话输入；本页只读展示问题。',
      'overview.boundaryGrant': '追加授权与重新规划尚无页面入口；额度用尽时重试会被明确拒绝。',
      'overview.searchScope':
        '搜索范围：需求身份/状态/原文与版本、分析结论、任务目标/文件/验收标准、运行原因、失败轮次、请求说明与问题文字；最多显示 {limit} 条。',
      'overview.next.approvals': '{count} 个任务包待批准',
      'overview.next.failures': '{count} 个失败任务待查看证据/重试',
      'overview.next.requestFailures': '{count} 条请求失败待处理',
      'overview.next.clarifications': '{count} 条待澄清问题',
      'overview.next.running': '{count} 个任务在执行或等待输入',
      'overview.next.none': '当前没有阻断项；可以继续跟踪任务或提交新需求。',
      'overview.next.submit': '还没有需求记录；在 ForgeLoop 业务会话输入第一条需求。',
      'common.yes': '是',
      'common.no': '否',
      'filter.task.all': '全部',
      'filter.task.running': '执行中',
      'filter.task.awaiting_input': '等待输入',
      'filter.task.failed': '失败',
      'filter.task.blocked': '阻塞',
      'filter.task.awaiting_user': '待决定',
      'filter.task.delivered': '已交付',
      'filter.task.pending': '待执行',
      'filter.issue.all': '全部',
      'filter.issue.blocking': '阻断',
      'filter.issue.attention': '需关注',
      'filter.requirement.all': '全部',
      'filter.requirement.active': '进行中',
      'filter.requirement.attention': '需处理',
      'task.failureAction': '下一步',
      'task.noTestLog': '尚未记录正式测试日志。',
      'wb.hierarchy': '工作台',
      'wb.attention': '需要处理',
      'wb.mode.label': '工作台浏览方式',
      'wb.mode.requirement': '按需求',
      'wb.mode.tasks': '按任务',
      'wb.queue': '需要处理 {count} 项',
      'selector.label': '选择需求',
      'selector.count': '{count} 个需求',
      'selector.detail': '查看详情',
      'tasks.title': '研发任务',
      'queue.title': '需要处理',
      'queue.scope': '当前项目 · {count} 项',
      'queue.filter.stage': '全部阶段 ▾',
      'queue.blockedOnly': '仅阻塞',
      'queue.loading': '正在读取待办…',
      'queue.more': '加载更多',
      'queue.priority': '优先程度',
      'queue.reason': '需要处理的原因',
      'queue.target': '影响对象 › 阶段',
      'queue.next': '下一步',
      'queue.priority.blocked': '阻塞',
      'queue.priority.input': '待输入',
      'queue.empty': '当前没有需要处理的事项。',
      'queue.openTask': '查看任务 ↗',
      'queue.openRequirement': '查看需求 ↗',
      'queue.back.requirement': '‹ 返回按需求',
      'queue.back.tasks': '‹ 返回按任务',
      'stage.product': '产品',
      'stage.development': '研发',
      'stage.verification': '验证',
      'stage.product.ready': '已形成说明',
      'stage.product.failed': '分析失败',
      'stage.product.clarify': '待澄清',
      'stage.product.empty': '尚无说明',
      'stage.dev.planning': '尚无任务',
      'stage.dev.pending': '待执行',
      'stage.dev.running': '执行中',
      'stage.dev.delivered': '已交付',
      'stage.dev.failed': '失败',
      'stage.dev.blocked': '阻塞',
      'stage.dev.cancelled': '已取消',
      'stage.verify.none': '尚无结论',
      'stage.verify.pass': '验证通过',
      'stage.verify.block': '验证未通过',
      'stage.verify.stale': '需重新验证',
      'stage.loading': '读取中…',
      'stage.points': '业务要点',
      'stage.acceptance': '验收要点',
      'stage.unlinked': '尚未关联',
      'stage.noPoints': '这次分析没有结构化业务要点，正文见需求详情。',
      'stage.showAll': '显示全部',
      'stage.selected': '已选 {id}',
      'stage.tasks': '研发任务',
      'stage.covers': '覆盖 {ids}',
      'stage.noCovers': '未关联业务要点',
      'stage.execution': 'Agent 执行过程 ↗',
      'stage.next': '下一步',
      'stage.action.plan': '进入研发',
      'stage.action.approve': '批准任务包',
      'stage.action.advance': '执行任务',
      'stage.action.verify': '运行验证',
      'stage.action.requeue': '重新执行',
      'stage.action.retryAnalysis': '重新分析',
      'stage.openDetail': '查看详情 ↗',
      'stage.noActivity': '没有可读的执行记录',
      'stage.deliveredCount': '{delivered} / {total} 个任务已交付',
      'stage.verification.candidate': '候选 {sha}',
      'stage.verification.scenarios': '验证场景',
      'stage.verification.more': '显示其余 {count} 项',
      'stage.verification.anomaly': '最近异常',
      'stage.verification.history': '历史尝试 {count} 次',
      'stage.verification.empty': '交付后才会有当前候选的验证结论。',
      'stage.scenario.pass': '通过',
      'stage.scenario.fail': '失败',
      'stage.scenario.not_verified': '未验证',
      'stage.activity.product': '产品 Agent 执行过程',
      'stage.activity.verification': '验证 Agent 执行过程',
      'stage.activity.empty': '没有可读的阶段执行记录。',
      'stage.activity.emptyHint': '该阶段尚未运行，或记录未保留。',
      'stage.activity.attempt': '第 {attempt} 次',
      'stage.activity.outcome.done': '完成',
      'stage.activity.outcome.failed': '失败',
      'stage.activity.outcome.stale': '已过期',
      'stage.activity.tools': '工具',
      'stage.activity.blocking': '阻塞原因',
      'stage.activity.failureKind': '失败分类',
      'stage.activity.model': '模型 {model}',
      'stage.activity.verdict.pass': '通过',
      'stage.activity.verdict.block': '阻断',
      'stage.issues': '需要处理 {count} 项',
      'stage.queue': '查看待办',
      'overlay.close': '关闭',
      'overlay.detail': '详情',
      'wb.requirement': '需求',
      'wb.task': '任务',
      'wb.issue': '问题',
      'wb.back': '返回列表',
      'wb.backWorkbench': '返回工作台',
      'wb.full': '展开详情',
      'wb.close': '关闭',
      'wb.overview': '概览',
      'wb.relations': '前后序',
      'wb.activity': 'Agent 执行过程',
      'wb.tests': '测试与审查',
      'wb.activityEmpty': '该需求还没有可执行任务；Agent 执行过程从任务开始执行后记录。',
      'wb.testsHint':
        '测试与审查展示任务执行后的正式测试日志、独立审查结论与证据摘要；当前需求还没有任务，暂无内容。',
      'wb.changes': '变更记录',
      'wb.taskList': '任务列表',
      'wb.dependencies': '依赖关系',
      'wb.noSelection': '选择一个需求、任务或问题',
      'wb.noMatch': '没有匹配记录',
      'wb.clear': '清除搜索与筛选',
      'wb.progress': '{delivered}/{total} 个任务已交付',
      'wb.cancelledBanner': '需求已取消；取消后不再执行任务，历史记录保留。',
      'wb.cancelledTasks': '已取消，{count} 个任务不再执行',
      'wb.cancelledTasksHistory': '查看已取消的 {count} 个任务',
      'wb.plan': '任务包 v{plan}',
      'wb.planLabel': '任务包',
      'wb.version': '需求 v{version}',
      'wb.attempt': '执行尝试',
      'wb.session': '会话',
      'wb.started': '开始时间',
      'wb.lastActivity': '最后活动',
      'wb.noExecution': '没有可展示的 Agent 执行记录。',
      'wb.noExecutionHint': '任务尚未开始执行，或该次执行记录未保留。',
      'wb.steps': '折叠步骤 {count} 个',
      'wb.loadMore': '加载更多',
      'wb.newEvents': '有新活动到达',
      'wb.pause': '暂停自动刷新',
      'wb.resume': '恢复自动刷新',
      'wb.auto': '自动刷新',
      'wb.predecessors': '前置任务',
      'wb.successors': '后继任务',
      'wb.wait': '等待 {tasks} 交付',
      'wb.dependencyReady': '依赖条件已满足',
      'wb.noPredecessors': '无前置任务',
      'wb.noSuccessors': '无后继任务',
      'wb.openExecution': '查看 Agent 执行过程',
      'wb.related': '关联对象',
      'wb.copy': '复制路径',
      'wb.copied': '已复制',
      'wb.copyFailed': '复制不可用，请手动选择路径',
      'wb.truncated': '已截断，仅展示可取得范围',
      'wb.testCommand': '实际命令',
      'wb.exitCode': '退出码',
      'wb.duration': '耗时',
      'wb.path': '路径',
      'wb.size': '大小',
      'wb.taskInput': '任务输入',
      'wb.publicMessage': '公开消息',
      'wb.tool': '工具调用',
      'wb.toolInput': '输入',
      'wb.toolOutput': '输出',
      'wb.toolPending': '待返回',
      'wb.toolFailed': '失败',
      'wb.toolCompleted': '完成',
      'wb.phase': '阶段事件',
      'wb.attemptUnavailable': '该历史尝试只保留摘要，没有独立执行记录',
      'wb.history': '历史尝试',
      'wb.sessionUnavailable': '未记录会话身份',
      'wb.noAttempt': '没有可切换的执行尝试',
      'wb.more': '更多',
      'wb.selected': '已选中',
      'wb.taskCount': '{count} 个任务',
      'wb.issueCount': '{count} 个问题',
      'wb.reqCount': '{count} 个需求',
      'wb.workbench': '层级工作台',
      'wb.execution': '执行记录',
      'wb.taskGoal': '任务目标',
      'wb.acceptance': '验收标准',
      'wb.files': '允许文件',
      'wb.dependsOn': '前置任务',
      'wb.artifact': '交付产物',
      'wb.failureRounds': '失败轮次',
      'wb.versionHistory': '版本历史',
      'wb.approval': '批准',
      'wb.planReview': '实现前评审',
      'wb.verification': '独立验证',
      'wb.approved': '批准有效',
      'wb.stale': '旧批准已过期',
      'wb.missing': '未记录',
      'wb.stopRequested': '停止请求待核对',
      'wb.waitingInput': '等待回答',
      'wb.failed': '失败',
      'wb.blocked': '阻塞',
      'wb.running': '执行中',
      'wb.pendingState': '待执行',
      'wb.deliveredState': '已交付',
      'wb.awaitingUser': '待决定',
      'wb.awaitingInput': '等待回答',
      'wb.executionTotal': '共 {count} 条公开事件',
      'wb.attemptNote': '只展示公开文本、工具调用与结果；隐藏推理不展示。',
      'wb.loading': '加载中…',
      'wb.error': '读取失败',
      'wb.breadcrumb': '路径',
      'wb.noActions': '当前没有可用的客户动作',
      'wb.openTask': '打开任务',
      'wb.openRequirement': '打开需求',
      'wb.openIssue': '打开问题',
      'wb.noIssues': '当前没有待处理事项',
      'wb.planPending': '等待批准',
      'ops.title': '运维事件',
      'ops.subtitle': '登记资源、只读诊断、授权处置与恢复复核',
      'ops.all': '全部',
      'ops.active': '处理中',
      'ops.total': '事件',
      'ops.human': '人工介入',
      'ops.recovered': '已恢复',
      'ops.unresolved': '未解决',
      'ops.awaiting': '待决定',
      'ops.fix': '修复需求',
      'ops.noEvents': '没有匹配的运维事件。',
      'ops.empty': '当前项目还没有运维事件。',
      'ops.emptyHint': '启用 ops 并登记检查后，失败的巡检会在这里形成事件。',
      'ops.loading': '正在读取运维事件…',
      'ops.error': '运维事件读取失败',
      'ops.severity.critical': '严重',
      'ops.severity.major': '重要',
      'ops.severity.minor': '一般',
      'ops.state.open': '已发现',
      'ops.state.diagnosed': '已诊断',
      'ops.state.awaiting_decision': '待决定',
      'ops.state.recovering': '处置中',
      'ops.state.recovered': '已恢复',
      'ops.state.unresolved': '未解决',
      'ops.state.closed': '已关闭',
      'ops.impact': '业务影响',
      'ops.noImpact': '尚无诊断结论',
      'ops.facts': '事实',
      'ops.hypotheses': '推断',
      'ops.proposed': '建议处置',
      'ops.noAction': '没有可执行的登记动作；需要人工处理或生成修复需求。',
      'ops.attempts': '处置记录',
      'ops.noAttempts': '尚未执行处置动作',
      'ops.attempt.running': '执行中',
      'ops.attempt.succeeded': '成功',
      'ops.attempt.failed': '失败',
      'ops.attempt.interrupted': '中断（无结果记录）',
      'ops.obs.interruption': '中断事实',
      'ops.obs.interruption_report': '中断根因',
      'ops.obs.interruption_error': '根因分析失败',
      'ops.observations': '证据与观测',
      'ops.evidence': '证据',
      'ops.action': '动作',
      'ops.exit': '退出码',
      'ops.resource': '资源',
      'ops.check': '检查',
      'ops.opened': '首次发现',
      'ops.updated': '最近更新',
      'ops.recoveredAt': '恢复时间',
      'ops.lastObservation': '最近观测',
      'ops.humanNote': '人工介入',
      'ops.approve': '批准处置',
      'ops.decline': '拒绝处置',
      'ops.close': '关闭事件',
      'ops.requestFix': '生成修复需求',
      'ops.approveConfirm': '批准后由协调器执行登记动作，页面不会立即执行。确认批准？',
      'ops.declineConfirm': '拒绝后事件保留为未解决，不执行动作。确认拒绝？',
      'ops.closeConfirm': '关闭会保留证据并结束事件，不会撤销已发生的动作。确认关闭？',
      'ops.done': '已受理；等待协调器处理',
      'ops.fixCreated': '已关联修复需求 {req}',
      'ops.fixPending': '修复需求处理中',
      'ops.monitor': '主动监控',
      'ops.monitor.idle': '等待首轮扫描',
      'ops.monitor.never': '尚未扫描',
      'ops.monitor.last': '最近扫描 {time}',
      'ops.monitor.disabled': '主动监控未启用；只按登记检查产生事件。',
      'ops.monitor.disabledHint':
        '在 profile 的 ops.monitor 配置检查与阈值后，这里会显示主机指标、最近扫描与心跳。',
      'ops.monitor.cpuLabel': 'CPU',
      'ops.monitor.memoryLabel': '内存',
      'ops.monitor.loadLabel': '负载',
      'ops.monitor.issuesLabel': '异常项',
      'ops.monitor.healthy': '正常',
      'ops.monitor.degraded': '有问题',
      'ops.monitor.critical': '严重',
      'ops.monitor.error': '扫描失败',
      'ops.monitor.incomplete': '采集不完整',
      'ops.monitor.stale': '扫描已过期',
      'ops.monitor.cpu': 'CPU {value}%',
      'ops.monitor.memory': '内存 {value}%',
      'ops.monitor.load': '负载 {value}',
      'ops.monitor.issues': '问题 {count}',
      'ops.monitor.sources':
        '进程 {processes} · 延迟 {latency} · 日志 {logs} · 告警 {alerts} · 检查 {checks}',
      'ops.monitor.providers': '提供方 {ids}',
      'ops.monitor.heartbeat': '心跳 {state}',
      'ops.monitor.heartbeatOk': '已上报 {time}',
      'ops.monitor.heartbeatFail': '上报失败',
      'ops.monitor.heartbeatNever': '未配置',
      'ops.monitor.heartbeatPending': '等待上报',
      'ops.alert': '外部告警',
      'ops.alert.on': '已配置',
      'ops.alert.off': '未配置',
      'ops.obs.monitor': '主动监控',
      'ops.obs.alert': '告警已发送',
      'ops.obs.alert_error': '告警失败',
      'reliability.title': '度量',
      'reliability.dev.title': '研发过程',
      'reliability.dispatch.title': '派发与重试',
      'reliability.dispatch.empty': '当前窗口没有派发记录',
      'reliability.dispatch.notCollected': '未采集',
      'reliability.dispatch.total': '派发请求',
      'reliability.dispatch.autoAdvance': '自动推进（auto-advance）',
      'reliability.dispatch.autoRetry': '自动重排（auto-retry）',
      'reliability.dispatch.failed': '失败请求',
      'reliability.dispatch.resumed': '显式恢复',
      'reliability.dispatch.wait': '派发等待',
      'reliability.dispatch.earlyRequeue': '提前重排',
      'reliability.dispatch.duplicate': '重复派发',
      'reliability.dispatch.retryExhausted': '重试耗尽',
      'reliability.scenario.total': '必过场景总数',
      'reliability.scenario.passed': '场景通过数',
      'reliability.scenario.executed': '有命令执行的场景数',
      'reliability.scenario.attempts': '验证尝试数',
      'reliability.scenario.counterexample': '关键反例检出',
      'reliability.delivery.title': '交付与准出',
      'reliability.delivery.accepted': '受理需求',
      'reliability.delivery.delivered': '可安装交付',
      'reliability.delivery.rate': '可安装交付率',
      'reliability.delivery.duration': '受理到可用',
      'reliability.delivery.pending': '未交付',
      'reliability.delivery.noSample': '无样本',
      'reliability.delivery.release': '正式研发准出',
      'reliability.delivery.source': '样本来源',
      'reliability.delivery.sourceUnmarked': '未标记（样本未记录真实/演练来源）',
      'reliability.delivery.releasePending': '待接入',
      'reliability.compare.title': '质量与架构对比',
      'reliability.compare.current': '当前快照',
      'reliability.compare.baseline': '基准快照',
      'reliability.compare.metric': '指标',
      'reliability.compare.delta': '变化',
      'reliability.compare.commit': '提交',
      'reliability.compare.generatedAt': '生成时间',
      'reliability.compare.missing': '未采集',
      'reliability.compare.incomparable': '口径不可比',
      'reliability.compare.incomparableHint':
        '两份快照的 schemaVersion 不同，字段口径可能已变化；保留原值但不比较变化量。',
      'reliability.compare.sameSnapshot': '当前与基准是同一份快照',
      'reliability.compare.needTwo': '至少需要两份历史快照才能对比',
      'reliability.compare.gates': '门禁通过率',
      'reliability.compare.gatesFail': '门禁失败数',
      'reliability.compare.testsPassed': '测试通过',
      'reliability.compare.testsFailed': '测试失败',
      'reliability.compare.testsSkipped': '测试跳过',
      'reliability.compare.lines': '行覆盖',
      'reliability.compare.functions': '函数覆盖',
      'reliability.compare.branches': '分支覆盖',
      'reliability.compare.mutation': '变异得分',
      'reliability.compare.gateDuration': '门禁总耗时',
      'reliability.compare.testDuration': '测试耗时',
      'reliability.compare.assertions': '断言预算',
      'reliability.compare.tokensOverLimit': '超预算文件数',
      'reliability.compare.modules': '模块数',
      'reliability.compare.localEdges': '本地依赖边',
      'reliability.compare.crossLayerRatio': '跨层依赖占比',
      'reliability.dev.metric': '指标',
      'reliability.dev.current': '当前',
      'reliability.dev.baseline': '基准',
      'reliability.dev.delta': '变化',
      'reliability.dev.samples': '样本',
      'reliability.dev.state': '状态',
      'reliability.dev.noBaseline': '无基准',
      'reliability.dev.windowAll': '全部历史',
      'reliability.dev.window': '窗口 {from} → {to}；基准 {base}',
      'reliability.dev.startup': '准入后启动率',
      'reliability.dev.startupWait': '启动等待',
      'reliability.dev.commit': '受控提交率',
      'reliability.dev.cycle': '研发周期',
      'reliability.dev.firstPass': '首轮测试通过率',
      'reliability.dev.manualRate': '人工介入率',
      'reliability.dev.manualMinutes': '人工人分钟',
      'reliability.dev.state.measured': '已测',
      'reliability.dev.state.no-sample': '无样本',
      'reliability.dev.state.not-run': '未运行',
      'reliability.dev.state.stale': '数据过期',
      'reliability.dev.state.incomparable': '口径不可比',
      'reliability.dev.failures': '失败阶段（当前 / 基准）',
      'reliability.dev.failuresEmpty': '当前窗口没有失败轮次记录',
      'reliability.dev.empty':
        '当前窗口没有研发事实；判定需要准入、研发绑定、候选、提交与验证记录。',
      'product.title': '产品需求库',
      'product.subtitle': '当前项目的需求库条目：产品目标、已确认决策与指标口径',
      'product.loading': '正在读取需求库…',
      'product.error': '需求库读取失败',
      'product.retry': '重试',
      'product.empty': '需求库为空；在 docs/product/library/ 下新增条目后刷新',
      'product.warnings': '扫描提醒',
      'product.status.confirmed': '已确认',
      'product.status.draft': '草稿',
      'product.status.superseded': '已被取代',
      'product.topics': '主题',
      'product.always': '每次注入',
      'product.ref': '引用文档',
      'product.source': '来源',
      'product.updatedAt': '更新',
      'product.bytes': '字节',
      'product.search': '搜索条目标题或摘要',
      'product.searchLabel': '搜索需求库',
      'product.filter.domain': '领域',
      'product.filter.type': '类型',
      'product.suggestions': '归并建议',
      'product.filter.status': '状态',
      'product.filter.current': '当前条目',
      'product.filter.all': '全部条目',
      'product.filter.topicAll': '全部主题',
      'product.topicsTitle': '主题目录',
      'product.topicSelector': '主题',
      'product.subtopicSelector': '子主题',
      'product.subtopicsAll': '全部子主题',
      'product.unclassified': '待归类',
      'product.topicOption': '{name}（{count}）',
      'product.rawTopics': '原始标签',
      'product.kind.goal': '目标',
      'product.kind.rule': '行为规则',
      'product.kind.constraint': '约束',
      'product.kind.decision': '决策',
      'product.kind.glossary': '术语与数据口径',
      'product.kind.data': '数据要求',
      'product.kind.metric': '指标口径',
      'product.count': '{count} 条',
      'product.page': '第 {from}–{to} 条，共 {total} 条',
      'product.previousPage': '上一页',
      'product.nextPage': '下一页',
      'product.unclassified': '待归类',
      'product.indexSummary': '已确认 {confirmed} · 草稿 {draft} · 历史 {superseded}',
      'product.indexStale': '需求库刷新受阻，显示上次有效索引。',
      'product.rebuild.resume': '续跑 {count} 条材料',
      'product.rebuild.report': '本轮覆盖与发布记录',
      'product.rebuild.materials': '{domain} · {count} 条材料',
      'product.kind.goal': '目标',
      'product.kind.rule': '行为规则',
      'product.kind.constraint': '约束',
      'product.kind.decision': '决策',
      'product.kind.glossary': '术语与数据口径',
      'product.kind.data': '数据要求',
      'product.kind.metric': '指标口径',
      'product.noMatch': '没有匹配当前条件的条目',
      'product.clear': '清除筛选',
      'product.noTopic': '未分主题',
      'product.detail': '需求库条目',
      'product.open': '查看详情 ↗',
      'product.dblclick': '双击查看详情',
      'product.body.loading': '正在读取正文…',
      'product.body.error': '正文读取失败',
      'product.body.ref': '正文来自引用文档',
      'product.body.truncated': '正文已截断',
      'product.rebuild.start': '重建需求库',
      'product.rebuild.starting': '正在启动重建…',
      'product.rebuild.progress': '重建中：{stage} · 批次 {done}/{total} · 材料 {materials}',
      'product.rebuild.done': '已重建 {published} 条草案；冲突 {conflicts}，未决 {unresolved}',
      'product.rebuild.failed': '重建失败',
      'product.rebuild.cancelled': '已取消重建',
      'product.rebuild.cancel': '取消重建',
      'product.rebuild.stage.archive': '归档原库',
      'product.rebuild.stage.collect': '取证',
      'product.rebuild.stage.synthesize': '提炼',
      'product.rebuild.stage.review': '核对',
      'product.rebuild.stage.publish': '发布',
      'product.rebuild.current': '提炼第 {index}/{total} 批 · 材料 {materials}',
      'product.rebuild.process': 'Agent 过程',
      'product.rebuild.process.empty': '正在等待第 1 批完成…',
      'product.rebuild.batch': '第 {index} 批 · 材料 {materials} · 候选 {candidates} · {seconds}s',
      'product.rebuild.batch.failed': '第 {index} 批失败：{error}',
      'product.rebuild.confirm': '确认本轮草案',
      'product.rebuild.confirming': '正在确认…',
      'product.rebuild.confirmed': '已确认 {count} 条（跳过 {skipped}）',
      'product.rebuild.confirmError': '确认失败',
      'reliability.loading': '正在读取可靠性数据…',
      'reliability.error': '可靠性数据读取失败',
      'reliability.retry': '重试',
      'reliability.window.label': '时间窗口',
      'reliability.window.7d': '7 天',
      'reliability.window.30d': '30 天',
      'reliability.window.90d': '90 天',
      'reliability.window.all': '全部',
      'reliability.window.range': '窗口 {from} 至 {to}',
      'reliability.window.allRange': '全部记录，截至 {to}',
      'reliability.snapshot.fresh': '快照有效',
      'reliability.snapshot.stale': '快照过期',
      'reliability.snapshot.missing': '未采集',
      'reliability.snapshot.invalid': '快照不可用',
      'reliability.snapshot.meta': '{branch}@{commit} · 快照 {time}',
      'reliability.snapshot.behind': '落后当前 HEAD {count} 个提交',
      'reliability.snapshot.dirty': '包含未提交改动',
      'reliability.snapshot.missingHint':
        '运行 make reliability-report 生成质量快照；生成前门禁与覆盖率显示为未采集。',
      'reliability.snapshot.invalidHint':
        '快照损坏或格式不符；修正后重新生成，页面不渲染半份数据。',
      'reliability.snapshot.path': '快照路径',
      'reliability.warnings': '提醒',
      'reliability.kpi.gates': '门禁通过',
      'reliability.kpi.tests': '测试通过',
      'reliability.kpi.lines': '行覆盖',
      'reliability.kpi.mutation': '变异得分',
      'reliability.kpi.verification': '验证通过',
      'reliability.kpi.deployment': '上线核对',
      'reliability.value.none': '—（无样本）',
      'reliability.value.notRun': '未运行',
      'reliability.value.notCollected': '未采集',
      'reliability.value.unavailable': '不可用',
      'reliability.sample': 'n={count}',
      'reliability.smallSample': '样本少于 5，趋势仅供参考',
      'reliability.tests.summary':
        '{passed} 通过 · {failed} 失败 · {skipped} 跳过 · {files} 个文件',
      'reliability.gates.title': '质量门禁',
      'reliability.gates.summary': '通过 {pass} · 失败 {fail} · 跳过 {skipped} · 未运行 {notRun}',
      'reliability.gates.empty': '没有门禁记录。',
      'reliability.gates.status': '状态',
      'reliability.gates.gate': '门禁',
      'reliability.gates.measured': '实测',
      'reliability.gates.threshold': '门槛',
      'reliability.gates.duration': '耗时',
      'reliability.gates.at': '最近执行',
      'reliability.gates.details': '详情',
      'reliability.gates.command': '命令',
      'reliability.gates.evidence': '证据路径',
      'reliability.gates.staleTag': '过期',
      'reliability.status.pass': '通过',
      'reliability.status.fail': '失败',
      'reliability.status.skipped': '跳过',
      'reliability.status.not_run': '未运行',
      'reliability.unit.errors': '错误',
      'reliability.unit.warnings': '警告',
      'reliability.unit.files': '个文件',
      'reliability.coverage.title': '覆盖率',
      'reliability.coverage.lines': '行',
      'reliability.coverage.statements': '语句',
      'reliability.coverage.functions': '函数',
      'reliability.coverage.branches': '分支',
      'reliability.coverage.threshold': '门槛 {value}%',
      'reliability.coverage.key': '关键文件 {passed}/{total} 达标',
      'reliability.coverage.keyTitle': '关键文件覆盖率',
      'reliability.coverage.expand': '展开关键文件明细',
      'reliability.coverage.notCollected': '覆盖率未采集。',
      'reliability.coverage.file': '文件',
      'reliability.coverage.recorded': '有记录',
      'reliability.coverage.absent': '缺少记录',
      'reliability.budget.title': '预算与抑制',
      'reliability.budget.assertions': '断言 {current}/{baseline}',
      'reliability.budget.tokens': 'Token 超限文件 {over} · 最大 {max}',
      'reliability.budget.suppressions': 'ESLint 抑制 {count} 条',
      'reliability.runtime.title': '交付可靠性',
      'reliability.runtime.all': '全部记录',
      'reliability.runtime.range': '记录窗口 {from} 至 {to}',
      'reliability.runtime.verification': '独立验证',
      'reliability.runtime.firstPass': '首轮验证',
      'reliability.runtime.businessReview': '业务终审',
      'reliability.runtime.deployment': '上线核对',
      'reliability.runtime.failureRounds': '失败轮次',
      'reliability.runtime.perRequirement': '每需求 {value} 次',
      'reliability.runtime.stages': '失败阶段分布',
      'reliability.runtime.tasks': '任务当前状态',
      'reliability.runtime.tasksSummary':
        '已交付 {delivered}/{total} · 失败 {failed} · 阻塞 {blocked} · 待决定 {awaitingUser} · 执行中 {running}',
      'reliability.runtime.tasksNote': '任务运行只表示当前状态，不用于回放历史趋势。',
      'reliability.runtime.ops': '运维恢复',
      'reliability.runtime.opsSummary': '恢复 {recovered}/{closed} · 未解决 {unresolved}',
      'reliability.runtime.mttr': 'MTTR 中位数',
      'reliability.runtime.mttrMissing': '—（无恢复样本）',
      'reliability.runtime.candidateBuilds': '候选构建数',
      'reliability.runtime.deploymentFailures': '上线失败检查项',
      'reliability.runtime.deploymentIntents': '部署通道（intent）',
      'reliability.runtime.deploymentIntentsNote':
        '已核对 {verified} · 失败 {failed} · 回退 {rolledBack} · 进行中 {pending}',
      'reliability.runtime.noDeploymentFailures': '窗口内没有失败的上线检查。',
      'reliability.runtime.noSamples': '当前窗口没有交付可靠性记录。',
      'reliability.runtime.ratesNote': '率按记录计；首轮验证按需求计。',
      'reliability.trend.title': '最近 8 周趋势',
      'reliability.trend.summary':
        '8 周内验证通过 {pass}、阻断 {block}、失败轮次 {rounds}、上线通过 {verified}、上线失败 {failed}。',
      'reliability.trend.week': '周',
      'reliability.trend.verificationPass': '验证通过',
      'reliability.trend.verificationBlock': '验证阻断',
      'reliability.trend.failureRounds': '失败轮次',
      'reliability.trend.deploymentsVerified': '上线通过',
      'reliability.trend.deploymentsFailed': '上线失败',
      'reliability.trend.table': '展开数据表',
      'reliability.trend.noSamples': '最近 8 周没有验证、失败轮次或上线记录。',
      'reliability.events.title': '最近可靠性事件',
      'reliability.events.empty': '当前窗口没有阻断或失败事件。',
      'reliability.events.open': '打开需求 {reqId}',
      'reliability.events.verification': '独立验证阻断',
      'reliability.events.deployment': '上线核对失败',
      'reliability.events.ops': '运维事件',
      'reliability.events.unknownReq': '未关联需求',
      'reliability.stage.planning': '计划',
      'reliability.stage.implementation_review': '实现评审',
      'reliability.stage.formal_test': '正式测试',
      'reliability.stage.interrupted': '中断',
      'reliability.stage.verification': '独立验证',
      'reliability.stage.business_review': '业务终审',
      'reliability.stage.user_acceptance': '用户验收',
      'reliability.duration.seconds': '{value} 秒',
      'reliability.duration.minutes': '{value} 分钟',
      'reliability.duration.hours': '{value} 小时',
      'reliability.checkedAt': '最后检查 {time}',
      'reliability.measurement.meta': '测量点 {branch}@{commit} · {time}',
      'reliability.measurement.current': '未绑定质量快照 · 运行指标截至 {time}',
      'reliability.measurement.note': '门禁、运行指标、趋势与事件均截至测量点；任务当前状态除外。',
      'reliability.history.samples': '指标历史',
      'reliability.history.samplesMeta': '显示最近 {count} 条（上限 {limit}）',
      'reliability.history.samplesNote':
        '每行记录采样时的测量点；指标变化时追加一条，长期没有变化时每 6 小时留一条心跳。历史只增不改。',
      'reliability.history.emptySamples': '还没有指标样本；协调器运行后会在指标变化时记录。',
      'reliability.history.snapshots': '快照历史',
      'reliability.history.snapshotsMeta': '显示最近 {count} 份（上限 {limit}）',
      'reliability.history.emptySnapshots': '还没有历史快照；每次生成快照会追加一份。',
      'reliability.history.time': '时间',
      'reliability.history.measurement': '测量点',
      'reliability.history.unresolvedOps': '未解决运维',
      'reliability.history.commit': '提交',
      'reliability.history.gates': '门禁',
      'reliability.history.tests': '测试',
      'reliability.history.mutation': '变异',
      'reliability.footnote':
        '口径：未采集或未运行不算通过；样本少于 5 标注“样本不足”；所有时间按本地时区显示。',
      'wb.stopHelp': '停止请求会撤销待执行请求；完成前不能认定已经停稳。',
    }

    const workbenchEn = {
      'nav.overview': 'Overview',
      'nav.requirements': 'Requirements',
      'nav.tasks': 'Tasks',
      'nav.issues': 'Issues',
      'nav.product': 'Product',
      'nav.reliability': 'Metrics',
      'nav.ops': 'Ops',
      'nav.label': 'Forge pages',
      'search.placeholder': 'Search requirements, tasks, issues…',
      'search.label': 'Search workbench',
      'search.clear': 'Clear search',
      'search.results': 'Search “{query}”: {count} matching requirements{truncated}',
      'search.truncated': ', showing first {limit}',
      'search.noResults': 'No records match “{query}”',
      'page.refreshing': 'Refreshing…',
      'page.source': 'facts from SQLite and registered evidence',
      'requirement.runningTask': 'Running: {taskId} · {goal} · last activity {time}',
      'requirement.failedTasks': '{count} failed tasks',
      'requirement.clarifications': '{count} clarifications',
      'requirement.stopRequested': 'Stop requested',
      'task.awaiting_input': 'Waiting input',
      'task.waitingCard': 'Waiting for input: {taskId} · {goal} · last activity {time}',
      'task.goalTitle': 'Goal',
      'task.dependsOn': 'Depends on',
      'task.verification': 'Verification task',
      'task.openDetail': 'View execution',
      'task.openRequirement': 'View requirement',
      'task.heartbeatStale': 'Heartbeat older than 60s; may be stalled, verify on site',
      'task.heartbeatNote':
        'Last activity/heartbeat only proves observation time, not progress or completion.',
      'task.waitingInputBanner':
        'Recent activity indicates the Agent may be waiting for input (ask_user_question); a heartbeat is not progress.',
      'task.stopBanner':
        'A stop request is recorded; a stop request is not proof that work has actually stopped.',
      'task.activityMeta': 'Showing the latest {shown} of {total} activity records.',
      'task.testLogMeta': 'Path: {path} · {bytes} bytes',
      'task.testLogTruncated':
        'Log truncated: only the last 4000 characters are shown; open the path above for the full log.',
      'task.review': 'Independent review',
      'task.reviewVerdict': 'Verdict',
      'task.reviewSummary': 'Summary',
      'task.reviewFindings': 'Findings',
      'task.reviewBlocking': 'Blocking',
      'task.reviewNone':
        'No independent review conclusion (not run, failed, or evidence not on disk).',
      'task.reviewNote':
        'This is the latest review persisted on disk; it may not be the direct cause of the current failure.',
      'task.evidence': 'Evidence identity',
      'task.artifact': 'Delivery artifact',
      'task.artifactMissing':
        'No delivery artifact yet; the task may be undelivered or evidence not on disk.',
      'task.evidenceMissing': 'No evidence paths recorded.',
      'task.retryNotAllowed': 'Retry not available: {reason}',
      'hint.paths': 'Evidence paths and sessions',
      'detail.original': 'Original requirement',
      'detail.currentVersion': 'Current version v{version}',
      'detail.history': 'Version history ({count} older versions)',
      'detail.versionMeta': 'v{version} · {time} · {by}',
      'detail.analysis': 'Analysis',
      'detail.spec': 'Requirement specification',
      'detail.specScope': 'Scope and decisions needed',
      'detail.prototypeStatus': 'Prototype run',
      'detail.prototypePending': 'pending',
      'detail.prototypeExecuted': 'executed',
      'detail.prototypeNotApplicable': 'not applicable',
      'detail.prototypeLocator': 'Prototype location',
      'detail.prototypeObserved': 'Observed result',
      'detail.problemPhenomenon': 'Phenomenon',
      'detail.problemImpact': 'Impact',
      'detail.problemRepro': 'Reproduction clues',
      'detail.problemFix': 'Fix criteria',
      'detail.problemObservation': 'Observation point',
      'detail.scope': 'In scope',
      'detail.specPoints': 'Business points and acceptance',
      'detail.specAssumptions': 'Assumptions and basis',
      'detail.specCheck': 'Spec check',
      'detail.specCheckPass': 'pass',
      'detail.specImpactHistory': 'Archived change impact',
      'detail.specChangeImpact': 'Change impact',
      'detail.specChangeNone': 'No structural change; no revalidation needed',
      'detail.specChangeInvalid': 'Revalidation required',
      'detail.specChanges': 'Changes after this clarification',
      'detail.specHistory': 'Analysis and clarification history',
      'detail.specFirst': 'First structured specification.',
      'detail.specNoChanges': 'No business point was added or changed in this round.',
      'detail.specAdded': 'Added',
      'detail.specChanged': 'Changed',
      'detail.specRemoved': 'Removed',
      'detail.specResolved': 'Resolved clarifications',
      'detail.specOpen': 'Still open',
      'detail.specConflicts': 'Conflicts with existing commitments (decision needed)',
      'detail.specOptions': 'Options',
      'detail.specDecision': 'Decision needed',
      'detail.specNewQuestions': 'New clarifications',
      'detail.specAssumption': 'Assumption',
      'detail.specReviews': 'Requirement review',
      'detail.specNoReviews': 'Not reviewed yet',
      'detail.specReviewPass': 'pass',
      'detail.specReviewFail': 'fail',
      'detail.specReviewCheck': 'Check',
      'detail.specDiscovery': 'Discovery',
      'detail.specNoDiscovery': 'No opportunities or options recorded',
      'detail.specOpportunity': 'Opportunity',
      'detail.specSolution': 'Solution',
      'detail.specSolutionChosen': 'chosen',
      'detail.specSolutionTradeoffs': 'Tradeoffs',
      'detail.specSolutionRationale': 'Rationale',
      'detail.specTraceability': 'Traceability',
      'detail.specTracePoint': 'Point',
      'detail.specTraceAcceptance': 'Acceptance',
      'detail.specTraceSamples': 'Samples',
      'detail.specTraceEvidence': 'Evidence',
      'detail.specTraceUncovered': 'Missing sample',
      'detail.specTraceTasks': 'Tasks',
      'detail.specAssumptionStatus': 'Result',
      'detail.specAssumptionEvidence': 'Evidence',
      'detail.specAssumptionCategory': 'Category',
      'detail.specAssumptionTest': 'Test',
      'detail.specAssumptionThreshold': 'Success threshold',
      'detail.specNeedsConfirm': 'Needs confirmation',
      'detail.specReferences': 'Evidence and references',
      'detail.specUiMap': 'Functional map and UI',
      'detail.specQuality': 'Quality attributes',
      'detail.specNoQuality': 'No non-functional constraints recorded',
      'detail.specQualityTarget': 'Target',
      'detail.specQualityMeasure': 'Measure',
      'detail.specData': 'Data requirements',
      'detail.specNoData': 'No data changes recorded',
      'detail.specDataFields': 'Fields',
      'detail.specDataRetention': 'Retention',
      'detail.specDataPii': 'Personal data',
      'detail.specSamples': 'Acceptance samples',
      'detail.specGaps': 'Missing material',
      'detail.specRefVersion': 'Applies to',
      'detail.specRefExcerpt': 'Excerpt',
      'detail.specRefMapped': 'Mapped to',
      'detail.specUiStates': 'States',
      'detail.specUiPrototype': 'Prototype',
      'detail.specSampleNormal': 'Normal sample',
      'detail.specSampleCounter': 'Counter-example',
      'detail.specSampleData': 'Data',
      'detail.specSamplePrecondition': 'Precondition',
      'detail.specSampleSteps': 'Steps',
      'detail.specSampleExpected': 'Expected',
      'detail.specSampleObserve': 'Observe at',
      'detail.specNoReferences': 'No reference with an applicable version and excerpt yet.',
      'detail.specNoUiMap': 'This requirement declares no interface or user-path change.',
      'detail.specNoSamples':
        'No acceptance sample with fixed data, steps and an independent expectation yet.',
      'detail.specWorkingAssumption': 'Working assumption',
      'detail.specPoint': 'Actor',
      'detail.specTrigger': 'Trigger',
      'detail.specBehavior': 'Expected behavior',
      'detail.specSource': 'Basis',
      'detail.specExceptions': 'Exceptions and boundaries',
      'detail.specAcceptance': 'Observable acceptance',
      'detail.answer': 'Answer',
      'detail.specGiven': 'Given',
      'detail.specWhen': 'When',
      'detail.specThen': 'Then',
      'detail.specAnalysisRecord': 'Analysis records',
      'spec.basis.user_requirement': 'Explicit user requirement',
      'spec.basis.project_convention': 'Project convention',
      'spec.basis.external_material': 'External material',
      'spec.exceptions.assessed': 'Assessed',
      'spec.exceptions.not_applicable': 'Assessed, not applicable',
      'spec.exceptions.unanalyzed': 'Not analyzed',
      'detail.rules': 'Business rules',
      'detail.exceptions': 'Exceptions and boundaries',
      'detail.nonGoals': 'Non-goals',
      'detail.analysisMeta': 'Model and prompt',
      'detail.toolCalls': 'Analysis tool calls',
      'detail.scenarios': 'Scenarios',
      'detail.technicalSolution': 'Technical solution',
      'detail.approach': 'Approach',
      'detail.risks': 'Risks',
      'detail.plan': 'Task package v{plan}',
      'detail.planTasks': 'Task package',
      'detail.noPlanDetail': 'No task package, or the plan body is unreadable.',
      'detail.openTask': 'View execution',
      'detail.dependsOn': 'Depends on',
      'detail.files': 'Allowed files',
      'detail.evidence': 'System admission and controlled commit',
      'detail.admission': 'Latest system admission',
      'detail.admissionDecision': 'Decision',
      'detail.admissionCode': 'Code',
      'detail.admissionReason': 'Reason',
      'detail.admissionAt': 'Admitted at',
      'detail.admissionEmpty': 'No system admission recorded',
      'detail.commitEvidence': 'Latest controlled commit',
      'detail.commitSha': 'Commit',
      'detail.commitMessage': 'Commit message',
      'detail.commitFiles': 'Files',
      'detail.commitAt': 'Committed at',
      'detail.commitEmpty': 'No controlled commit recorded',
      'detail.decision.admit': 'Admitted',
      'detail.decision.block': 'Blocked',
      'detail.delivery': 'Delivery progress and acceptance basis',
      'detail.progressNote':
        'Delivered {delivered}/{total} · failed {failed} · running {running} · waiting input {awaitingInput}',
      'detail.artifacts': 'Artifacts and evidence identity',
      'detail.noArtifacts': 'No delivery artifacts yet.',
      'detail.artifactTask': 'Task {taskId}',
      'detail.candidate': 'Candidate digest',
      'detail.testEvidence': 'Test evidence',
      'detail.reviewEvidence': 'Review evidence',
      'detail.authorization': 'Authorization',
      'detail.recordedAt': 'Recorded at',
      'detail.baseline': 'Baseline',
      'detail.acceptanceRecord': 'Acceptance record',
      'detail.acceptedMeta': '{by} · {time} · {source}',
      'detail.notAccepted':
        'Not accepted; acceptance still happens in the task-package conversation.',
      'detail.candidatePackage': 'Candidate package',
      'detail.planReview': 'Pre-implementation review',
      'detail.noPlanReview': 'No pre-implementation review yet; approval is blocked.',
      'detail.verification': 'Independent verification',
      'detail.noVerification': 'Independent verification has not completed; acceptance is blocked.',
      'detail.verificationFresh': 'Result bound to the current candidate',
      'detail.verificationStale': 'Result is not bound to the current candidate; verify again',
      'detail.verdict.pass': 'pass',
      'detail.verdict.block': 'block',
      'detail.blocking': 'Blocking reasons',
      'detail.scenarios': 'Verification scenarios',
      'detail.clarificationHint':
        'Answer in the ForgeLoop business conversation; this page has no answer entry.',
      'wb.release': 'Release and runtime',
      'wb.businessReview': 'Business review',
      'wb.candidate': 'Candidate package',
      'wb.deployment': 'Deployment check',
      'action.stop': 'Request stop',
      'action.stopHelp':
        'A stop request dismisses pending requests; it does not prove the task has stopped.',
      'action.stopConfirm':
        'Request stop for this requirement? Pending requests are dismissed and the result still needs verification.',
      'action.stopReason': 'Stop requested from the Forge workbench',
      'action.cancelReason': 'Cancelled from the Forge workbench',
      'action.stopped': 'Stop requested; verify the result',
      'issue.openTask': 'View task',
      'issue.openRequirement': 'View requirement',
      'issue.taskMeta': 'Task {taskId}',
      'overview.stat.requirements': 'Requirements',
      'overview.stat.active': 'Active',
      'overview.stat.tasks': 'Tasks',
      'overview.stat.delivered': 'Delivered',
      'overview.stat.issues': 'Issues',
      'overview.stat.blocking': 'Blocking',
      'overview.autonomyTitle': 'Autonomy rates',
      'overview.autonomy.devInvolvement': 'Dev human involvement',
      'overview.autonomy.devSuccess': 'Dev autonomous success',
      'overview.autonomy.opsInvolvement': 'Ops human involvement',
      'overview.autonomy.opsSuccess': 'Ops autonomous recovery',
      'overview.autonomy.sample': '{numerator}/{denominator}',
      'overview.autonomy.noSample': 'No samples',
      'overview.autonomyHint':
        'Human involvement counts extra grants, budget extensions, stop/cancel, human requests and revised versions; autonomous success counts verified requirements that reached a controlled commit.',
      'overview.runningTitle': 'Running and waiting for input',
      'overview.runningEmpty': 'No running or waiting-for-input tasks.',
      'overview.attentionTitle': 'Needs attention',
      'overview.attentionEmpty': 'No pending issues.',
      'overview.attentionMore': 'View all {count} issues',
      'overview.nextTitle': 'What can I do next',
      'overview.featuresTitle': 'Workbench capabilities and boundaries',
      'overview.feature.nav': 'Unified navigation: overview / requirements / tasks / issues',
      'overview.feature.search': 'Search requirements, analysis, tasks, failures and request text',
      'overview.feature.detail':
        'Requirement text/versions, task package, delivery progress and acceptance basis',
      'overview.feature.debug':
        'Execution state, heartbeat, logs, review conclusions and evidence identity',
      'overview.feature.actions':
        'Approve, advance, retry, request stop and cancel; acceptance stays in the task-package conversation',
      'overview.boundaryHeartbeat':
        'Heartbeat/last activity is not proof of progress; stale heartbeats are marked as possibly stalled.',
      'overview.boundarySource':
        'Facts come from SQLite and registered evidence; the page keeps no separate business state.',
      'overview.boundaryStop':
        'A stop request is not proof of a stopped task; undelivered work closes as failed and can be re-executed.',
      'overview.boundaryAccept':
        'The Forge page does not provide acceptance; acceptance stays in the task-package conversation.',
      'overview.boundaryClarification':
        'Clarification answers still go through the ForgeLoop business conversation; this page only lists the questions.',
      'overview.boundaryGrant':
        'Extra grants and re-planning have no page entry yet; retry is explicitly rejected when the budget is exhausted.',
      'overview.searchScope':
        'Search scope: requirement id/status/text/versions, analysis, task goals/files/acceptance, run reasons, failure rounds, request text and issue text; at most {limit} results.',
      'overview.next.approvals': '{count} task packages waiting for approval',
      'overview.next.failures': '{count} failed tasks to inspect/retry',
      'overview.next.requestFailures': '{count} failed requests to handle',
      'overview.next.clarifications': '{count} clarifications to answer',
      'overview.next.running': '{count} tasks running or waiting for input',
      'overview.next.none':
        'No blocking items; continue tracking tasks or submit a new requirement.',
      'overview.next.submit':
        'No requirements yet; submit the first one in a ForgeLoop business conversation.',
      'common.yes': 'Yes',
      'common.no': 'No',
      'filter.task.all': 'All',
      'filter.task.running': 'Running',
      'filter.task.awaiting_input': 'Waiting input',
      'filter.task.failed': 'Failed',
      'filter.task.blocked': 'Blocked',
      'filter.task.awaiting_user': 'Awaiting decision',
      'filter.task.delivered': 'Delivered',
      'filter.task.pending': 'Pending',
      'filter.issue.all': 'All',
      'filter.issue.blocking': 'Blocking',
      'filter.issue.attention': 'Attention',
      'filter.requirement.all': 'All',
      'filter.requirement.active': 'Active',
      'filter.requirement.attention': 'Attention',
      'task.failureAction': 'Next step',
      'task.noTestLog': 'No formal test log recorded yet.',
      'wb.hierarchy': 'Workbench',
      'wb.attention': 'Needs attention',
      'wb.mode.label': 'Workbench browsing mode',
      'wb.mode.requirement': 'By requirement',
      'wb.mode.tasks': 'By task',
      'wb.queue': '{count} need attention',
      'selector.label': 'Select requirement',
      'selector.count': '{count} requirements',
      'selector.detail': 'View details',
      'tasks.title': 'Development tasks',
      'queue.title': 'Needs attention',
      'queue.scope': 'Current project · {count} items',
      'queue.filter.stage': 'All stages ▾',
      'queue.blockedOnly': 'Blocked only',
      'queue.loading': 'Reading the queue…',
      'queue.more': 'Load more',
      'queue.priority': 'Priority',
      'queue.reason': 'Reason',
      'queue.target': 'Object › stage',
      'queue.next': 'Next step',
      'queue.priority.blocked': 'Blocked',
      'queue.priority.input': 'Needs input',
      'queue.empty': 'Nothing needs attention right now.',
      'queue.openTask': 'View task ↗',
      'queue.openRequirement': 'View requirement ↗',
      'queue.back.requirement': '‹ Back to requirements',
      'queue.back.tasks': '‹ Back to tasks',
      'stage.product': 'Product',
      'stage.development': 'Development',
      'stage.verification': 'Verification',
      'stage.product.ready': 'Spec ready',
      'stage.product.failed': 'Analysis failed',
      'stage.product.clarify': 'Needs clarification',
      'stage.product.empty': 'No spec yet',
      'stage.dev.planning': 'No tasks yet',
      'stage.dev.pending': 'Pending',
      'stage.dev.running': 'Running',
      'stage.dev.delivered': 'Delivered',
      'stage.dev.failed': 'Failed',
      'stage.dev.blocked': 'Blocked',
      'stage.dev.cancelled': 'Cancelled',
      'stage.verify.none': 'No verdict',
      'stage.verify.pass': 'Verification passed',
      'stage.verify.block': 'Verification blocked',
      'stage.verify.stale': 'Needs re-verification',
      'stage.loading': 'Reading…',
      'stage.points': 'Business points',
      'stage.acceptance': 'Acceptance',
      'stage.unlinked': 'Not linked',
      'stage.noPoints':
        'This analysis has no structured business points; read the detail for the text.',
      'stage.showAll': 'Show all',
      'stage.selected': '{id} selected',
      'stage.tasks': 'Development tasks',
      'stage.covers': 'Covers {ids}',
      'stage.noCovers': 'No linked business point',
      'stage.execution': 'Agent execution ↗',
      'stage.next': 'Next step',
      'stage.action.plan': 'Start development',
      'stage.action.approve': 'Approve plan',
      'stage.action.advance': 'Execute tasks',
      'stage.action.verify': 'Run verification',
      'stage.action.requeue': 'Retry task',
      'stage.action.retryAnalysis': 'Retry analysis',
      'stage.openDetail': 'View details ↗',
      'stage.noActivity': 'No readable execution record',
      'stage.deliveredCount': '{delivered} of {total} tasks delivered',
      'stage.verification.candidate': 'Candidate {sha}',
      'stage.verification.scenarios': 'Verification scenarios',
      'stage.verification.more': 'Show {count} more',
      'stage.verification.anomaly': 'Latest anomaly',
      'stage.verification.history': '{count} earlier attempts',
      'stage.verification.empty': 'A verification verdict appears after delivery.',
      'stage.scenario.pass': 'Passed',
      'stage.scenario.fail': 'Failed',
      'stage.scenario.not_verified': 'Not verified',
      'stage.activity.product': 'Product agent execution',
      'stage.activity.verification': 'Verification agent execution',
      'stage.activity.empty': 'No readable stage execution record.',
      'stage.activity.emptyHint': 'The stage has not run, or its record was not retained.',
      'stage.activity.attempt': 'Attempt {attempt}',
      'stage.activity.outcome.done': 'Done',
      'stage.activity.outcome.failed': 'Failed',
      'stage.activity.outcome.stale': 'Stale',
      'stage.activity.tools': 'Tools',
      'stage.activity.blocking': 'Blocking reasons',
      'stage.activity.failureKind': 'Failure kind',
      'stage.activity.model': 'Model {model}',
      'stage.activity.verdict.pass': 'Pass',
      'stage.activity.verdict.block': 'Block',
      'stage.issues': '{count} need attention',
      'stage.queue': 'Open queue',
      'overlay.close': 'Close',
      'overlay.detail': 'Details',
      'wb.requirement': 'Requirement',
      'wb.task': 'Task',
      'wb.issue': 'Issue',
      'wb.back': 'Back to list',
      'wb.backWorkbench': 'Back to workbench',
      'wb.full': 'Expand details',
      'wb.close': 'Close',
      'wb.overview': 'Overview',
      'wb.relations': 'Dependencies',
      'wb.activity': 'Agent execution',
      'wb.tests': 'Tests & review',
      'wb.activityEmpty':
        'This requirement has no executable task yet; Agent execution is recorded once a task starts.',
      'wb.testsHint':
        'Tests & review shows the formal test log, independent review and evidence digests after a task runs; nothing exists until then.',
      'wb.changes': 'Changes',
      'wb.taskList': 'Task list',
      'wb.dependencies': 'Dependencies',
      'wb.noSelection': 'Select a requirement, task or issue',
      'wb.noMatch': 'No matching records',
      'wb.clear': 'Clear search and filters',
      'wb.progress': '{delivered}/{total} tasks delivered',
      'wb.cancelledBanner':
        'Requirement cancelled; its tasks no longer run and are kept as history.',
      'wb.cancelledTasks': 'Cancelled; {count} tasks will not run',
      'wb.cancelledTasksHistory': 'Show the {count} cancelled tasks',
      'wb.plan': 'Task package v{plan}',
      'wb.planLabel': 'Task package',
      'wb.version': 'Requirement v{version}',
      'wb.attempt': 'Attempt',
      'wb.session': 'Session',
      'wb.started': 'Started',
      'wb.lastActivity': 'Last activity',
      'wb.noExecution': 'No Agent execution record to show.',
      'wb.noExecutionHint': 'The task has not started, or this attempt record was not retained.',
      'wb.steps': '{count} collapsed steps',
      'wb.loadMore': 'Load more',
      'wb.newEvents': 'New activity arrived',
      'wb.pause': 'Pause auto-refresh',
      'wb.resume': 'Resume auto-refresh',
      'wb.auto': 'Auto refresh',
      'wb.predecessors': 'Predecessors',
      'wb.successors': 'Successors',
      'wb.wait': 'Waiting for {tasks}',
      'wb.dependencyReady': 'Dependency condition met',
      'wb.noPredecessors': 'No predecessors',
      'wb.noSuccessors': 'No successors',
      'wb.openExecution': 'View Agent execution',
      'wb.related': 'Related objects',
      'wb.copy': 'Copy path',
      'wb.copied': 'Copied',
      'wb.copyFailed': 'Copy unavailable; select the path manually',
      'wb.truncated': 'Truncated; showing available range',
      'wb.testCommand': 'Actual command',
      'wb.exitCode': 'Exit code',
      'wb.duration': 'Duration',
      'wb.path': 'Path',
      'wb.size': 'Size',
      'wb.taskInput': 'Task input',
      'wb.publicMessage': 'Public message',
      'wb.tool': 'Tool call',
      'wb.toolInput': 'Input',
      'wb.toolOutput': 'Output',
      'wb.toolPending': 'Pending',
      'wb.toolFailed': 'Failed',
      'wb.toolCompleted': 'Completed',
      'wb.phase': 'Phase event',
      'wb.attemptUnavailable':
        'This historical attempt only has a summary; no separate execution record was retained',
      'wb.history': 'Historical attempts',
      'wb.sessionUnavailable': 'No session identity recorded',
      'wb.noAttempt': 'No attempt to switch',
      'wb.more': 'More',
      'wb.selected': 'Selected',
      'wb.taskCount': '{count} tasks',
      'wb.issueCount': '{count} issues',
      'wb.reqCount': '{count} requirements',
      'wb.workbench': 'Hierarchy workbench',
      'wb.execution': 'Execution record',
      'wb.taskGoal': 'Task goal',
      'wb.acceptance': 'Acceptance',
      'wb.files': 'Allowed files',
      'wb.dependsOn': 'Predecessors',
      'wb.artifact': 'Delivery artifact',
      'wb.failureRounds': 'Failure rounds',
      'wb.versionHistory': 'Version history',
      'wb.approval': 'Approval',
      'wb.planReview': 'Pre-implementation review',
      'wb.verification': 'Independent verification',
      'wb.approved': 'Approval valid',
      'wb.stale': 'Previous approval is stale',
      'wb.missing': 'Not recorded',
      'wb.stopRequested': 'Stop requested; verify',
      'wb.waitingInput': 'Waiting for answer',
      'wb.failed': 'Failed',
      'wb.blocked': 'Blocked',
      'wb.running': 'Running',
      'wb.pendingState': 'Pending',
      'wb.deliveredState': 'Delivered',
      'wb.awaitingUser': 'Awaiting decision',
      'wb.awaitingInput': 'Waiting for answer',
      'wb.executionTotal': '{count} public events',
      'wb.attemptNote':
        'Only public text, tool calls and results are shown; hidden reasoning is excluded.',
      'wb.loading': 'Loading…',
      'wb.error': 'Read failed',
      'wb.breadcrumb': 'Path',
      'wb.noActions': 'No customer action is available',
      'wb.openTask': 'Open task',
      'wb.openRequirement': 'Open requirement',
      'wb.openIssue': 'Open issue',
      'wb.noIssues': 'No pending items',
      'wb.planPending': 'Awaiting approval',
      'ops.title': 'Operations events',
      'ops.subtitle':
        'Registered resources, read-only diagnosis, authorized recovery and verification',
      'ops.all': 'All',
      'ops.active': 'In progress',
      'ops.total': 'Events',
      'ops.human': 'Human involved',
      'ops.recovered': 'Recovered',
      'ops.unresolved': 'Unresolved',
      'ops.awaiting': 'Awaiting decision',
      'ops.fix': 'Fix requirement',
      'ops.noEvents': 'No matching operations events.',
      'ops.empty': 'No operations events in this project yet.',
      'ops.emptyHint': 'Enable ops and register checks; failing checks will open events here.',
      'ops.loading': 'Reading operations events…',
      'ops.error': 'Could not read operations events',
      'ops.severity.critical': 'Critical',
      'ops.severity.major': 'Major',
      'ops.severity.minor': 'Minor',
      'ops.state.open': 'Detected',
      'ops.state.diagnosed': 'Diagnosed',
      'ops.state.awaiting_decision': 'Awaiting decision',
      'ops.state.recovering': 'Recovering',
      'ops.state.recovered': 'Recovered',
      'ops.state.unresolved': 'Unresolved',
      'ops.state.closed': 'Closed',
      'ops.impact': 'Business impact',
      'ops.noImpact': 'No diagnosis yet',
      'ops.facts': 'Facts',
      'ops.hypotheses': 'Hypotheses',
      'ops.proposed': 'Proposed action',
      'ops.noAction':
        'No registered action is available; handle it manually or file a fix requirement.',
      'ops.attempts': 'Recovery attempts',
      'ops.noAttempts': 'No recovery action executed',
      'ops.attempt.running': 'Running',
      'ops.attempt.succeeded': 'Succeeded',
      'ops.attempt.failed': 'Failed',
      'ops.attempt.interrupted': 'Interrupted (no result recorded)',
      'ops.obs.interruption': 'Interruption facts',
      'ops.obs.interruption_report': 'Interruption root cause',
      'ops.obs.interruption_error': 'Root-cause analysis failed',
      'ops.observations': 'Evidence and observations',
      'ops.evidence': 'Evidence',
      'ops.action': 'Action',
      'ops.exit': 'Exit code',
      'ops.resource': 'Resource',
      'ops.check': 'Check',
      'ops.opened': 'First seen',
      'ops.updated': 'Updated',
      'ops.recoveredAt': 'Recovered at',
      'ops.lastObservation': 'Latest observation',
      'ops.humanNote': 'Human involvement',
      'ops.approve': 'Approve action',
      'ops.decline': 'Decline action',
      'ops.close': 'Close event',
      'ops.requestFix': 'File fix requirement',
      'ops.approveConfirm':
        'The coordinator will execute the registered action; the page will not run it directly. Approve?',
      'ops.declineConfirm': 'The event stays unresolved and no action runs. Decline?',
      'ops.closeConfirm':
        'Closing keeps the evidence and ends the event; it does not undo actions already taken. Close?',
      'ops.done': 'Accepted; waiting for the coordinator',
      'ops.fixCreated': 'Linked fix requirement {req}',
      'ops.fixPending': 'Fix requirement in progress',
      'ops.monitor': 'Active monitoring',
      'ops.monitor.idle': 'Awaiting first scan',
      'ops.monitor.never': 'Not scanned yet',
      'ops.monitor.last': 'Last scan {time}',
      'ops.monitor.disabled': 'Active monitoring is off; only registered checks open events.',
      'ops.monitor.disabledHint':
        'Configure ops.monitor checks and thresholds in the profile to show host metrics, last scan and heartbeat here.',
      'ops.monitor.cpuLabel': 'CPU',
      'ops.monitor.memoryLabel': 'Memory',
      'ops.monitor.loadLabel': 'Load',
      'ops.monitor.issuesLabel': 'Findings',
      'ops.monitor.healthy': 'Healthy',
      'ops.monitor.degraded': 'Degraded',
      'ops.monitor.critical': 'Critical',
      'ops.monitor.error': 'Scan failed',
      'ops.monitor.incomplete': 'Collection incomplete',
      'ops.monitor.stale': 'Scan stale',
      'ops.monitor.cpu': 'CPU {value}%',
      'ops.monitor.memory': 'Memory {value}%',
      'ops.monitor.load': 'Load {value}',
      'ops.monitor.issues': 'Issues {count}',
      'ops.monitor.sources':
        'Processes {processes} · Latency {latency} · Logs {logs} · Alerts {alerts} · Checks {checks}',
      'ops.monitor.providers': 'Providers {ids}',
      'ops.monitor.heartbeat': 'Heartbeat {state}',
      'ops.monitor.heartbeatOk': 'sent {time}',
      'ops.monitor.heartbeatFail': 'failed',
      'ops.monitor.heartbeatNever': 'off',
      'ops.monitor.heartbeatPending': 'waiting',
      'ops.alert': 'External alerts',
      'ops.alert.on': 'configured',
      'ops.alert.off': 'not configured',
      'ops.obs.monitor': 'Active monitoring',
      'ops.obs.alert': 'Alert sent',
      'ops.obs.alert_error': 'Alert failed',
      'reliability.title': 'Metrics',
      'reliability.dev.title': 'Development',
      'reliability.dispatch.title': 'Dispatch and retries',
      'reliability.dispatch.empty': 'No dispatch records in this window',
      'reliability.dispatch.notCollected': 'Not collected',
      'reliability.dispatch.total': 'Dispatch requests',
      'reliability.dispatch.autoAdvance': 'Auto advance',
      'reliability.dispatch.autoRetry': 'Auto retry',
      'reliability.dispatch.failed': 'Failed requests',
      'reliability.dispatch.resumed': 'Explicit resumes',
      'reliability.dispatch.wait': 'Dispatch wait',
      'reliability.dispatch.earlyRequeue': 'Early requeue',
      'reliability.dispatch.duplicate': 'Duplicate dispatch',
      'reliability.dispatch.retryExhausted': 'Retries exhausted',
      'reliability.scenario.total': 'Required scenarios',
      'reliability.scenario.passed': 'Scenarios passed',
      'reliability.scenario.executed': 'Scenarios with commands',
      'reliability.scenario.attempts': 'Verification attempts',
      'reliability.scenario.counterexample': 'Counterexample detected',
      'reliability.delivery.title': 'Delivery and release',
      'reliability.delivery.accepted': 'Accepted requirements',
      'reliability.delivery.delivered': 'Installable deliveries',
      'reliability.delivery.rate': 'Installable delivery rate',
      'reliability.delivery.duration': 'Accepted to available',
      'reliability.delivery.pending': 'Pending delivery',
      'reliability.delivery.noSample': 'No sample',
      'reliability.delivery.release': 'Formal development release',
      'reliability.delivery.source': 'Sample sources',
      'reliability.delivery.sourceUnmarked': 'Unmarked (samples carry no real/drill flag)',
      'reliability.delivery.releasePending': 'Not connected',
      'reliability.compare.title': 'Quality and architecture comparison',
      'reliability.compare.current': 'Current snapshot',
      'reliability.compare.baseline': 'Baseline snapshot',
      'reliability.compare.metric': 'Metric',
      'reliability.compare.delta': 'Delta',
      'reliability.compare.commit': 'Commit',
      'reliability.compare.generatedAt': 'Generated at',
      'reliability.compare.missing': 'Not collected',
      'reliability.compare.incomparable': 'Incomparable definition',
      'reliability.compare.incomparableHint':
        'The two snapshots use different schema versions; values are kept but deltas are not compared.',
      'reliability.compare.sameSnapshot': 'Current and baseline are the same snapshot',
      'reliability.compare.needTwo': 'At least two snapshots are required for comparison',
      'reliability.compare.gates': 'Gate pass rate',
      'reliability.compare.gatesFail': 'Failed gates',
      'reliability.compare.testsPassed': 'Tests passed',
      'reliability.compare.testsFailed': 'Tests failed',
      'reliability.compare.testsSkipped': 'Tests skipped',
      'reliability.compare.lines': 'Line coverage',
      'reliability.compare.functions': 'Function coverage',
      'reliability.compare.branches': 'Branch coverage',
      'reliability.compare.mutation': 'Mutation score',
      'reliability.compare.gateDuration': 'Gate duration',
      'reliability.compare.testDuration': 'Test duration',
      'reliability.compare.assertions': 'Assertion budget',
      'reliability.compare.tokensOverLimit': 'Files over token limit',
      'reliability.compare.modules': 'Modules',
      'reliability.compare.localEdges': 'Local dependency edges',
      'reliability.compare.crossLayerRatio': 'Cross-layer edge share',
      'reliability.dev.metric': 'Metric',
      'reliability.dev.current': 'Current',
      'reliability.dev.baseline': 'Baseline',
      'reliability.dev.delta': 'Delta',
      'reliability.dev.samples': 'Samples',
      'reliability.dev.state': 'State',
      'reliability.dev.noBaseline': 'No baseline',
      'reliability.dev.windowAll': 'All history',
      'reliability.dev.window': 'Window {from} → {to}; baseline {base}',
      'reliability.dev.startup': 'Start rate after admission',
      'reliability.dev.startupWait': 'Start wait',
      'reliability.dev.commit': 'Controlled commit rate',
      'reliability.dev.cycle': 'Development cycle',
      'reliability.dev.firstPass': 'First-pass verification rate',
      'reliability.dev.manualRate': 'Human intervention rate',
      'reliability.dev.manualMinutes': 'Human minutes',
      'reliability.dev.state.measured': 'Measured',
      'reliability.dev.state.no-sample': 'No sample',
      'reliability.dev.state.not-run': 'Not run',
      'reliability.dev.state.stale': 'Stale',
      'reliability.dev.state.incomparable': 'Incomparable definition',
      'reliability.dev.failures': 'Failure stages (current / baseline)',
      'reliability.dev.failuresEmpty': 'No failure rounds in this window',
      'reliability.dev.empty':
        'No development facts in this window; admission, binding, candidate, commit and verification records are required.',
      'product.title': 'Product requirement library',
      'product.subtitle':
        'Current project library entries: goals, confirmed decisions and metric definitions',
      'product.loading': 'Loading requirement library…',
      'product.error': 'Failed to read requirement library',
      'product.retry': 'Retry',
      'product.empty': 'The library is empty; add entries under docs/product/library/ and refresh',
      'product.warnings': 'Scan warnings',
      'product.status.confirmed': 'Confirmed',
      'product.status.draft': 'Draft',
      'product.status.superseded': 'Superseded',
      'product.topics': 'Topics',
      'product.always': 'Always injected',
      'product.ref': 'Referenced document',
      'product.source': 'Source',
      'product.updatedAt': 'Updated',
      'product.bytes': 'bytes',
      'product.search': 'Search entry titles or summaries',
      'product.searchLabel': 'Search the requirement library',
      'product.filter.domain': 'Domain',
      'product.filter.type': 'Type',
      'product.suggestions': 'Merge suggestions',
      'product.filter.status': 'Status',
      'product.filter.current': 'Current entries',
      'product.filter.all': 'All entries',
      'product.filter.topicAll': 'All topics',
      'product.topicsTitle': 'Topics',
      'product.topicSelector': 'Theme',
      'product.subtopicSelector': 'Subtopic',
      'product.subtopicsAll': 'All subtopics',
      'product.unclassified': 'Unclassified',
      'product.topicOption': '{name} ({count})',
      'product.rawTopics': 'Original tags',
      'product.kind.goal': 'Goal',
      'product.kind.rule': 'Behavior rule',
      'product.kind.constraint': 'Constraint',
      'product.kind.decision': 'Decision',
      'product.kind.glossary': 'Glossary',
      'product.kind.data': 'Data requirement',
      'product.kind.metric': 'Metric definition',
      'product.count': '{count} entries',
      'product.page': '{from}–{to} of {total}',
      'product.previousPage': 'Previous page',
      'product.nextPage': 'Next page',
      'product.unclassified': 'Unclassified',
      'product.indexSummary': '{confirmed} confirmed · {draft} drafts · {superseded} superseded',
      'product.indexStale': 'The library could not refresh. Showing the last valid index.',
      'product.rebuild.resume': 'Continue with {count} sources',
      'product.rebuild.report': 'Coverage and publication record',
      'product.rebuild.materials': '{domain} · {count} sources',
      'product.kind.goal': 'Goal',
      'product.kind.rule': 'Behavior rule',
      'product.kind.constraint': 'Constraint',
      'product.kind.decision': 'Decision',
      'product.kind.glossary': 'Glossary',
      'product.kind.data': 'Data requirement',
      'product.kind.metric': 'Metric definition',
      'product.noMatch': 'No entry matches the current filters',
      'product.clear': 'Clear filters',
      'product.noTopic': 'No topic',
      'product.detail': 'Library entry',
      'product.open': 'View details ↗',
      'product.dblclick': 'Double-click for details',
      'product.body.loading': 'Reading full text…',
      'product.body.error': 'Failed to read full text',
      'product.body.ref': 'Full text comes from the referenced document',
      'product.body.truncated': 'Text truncated',
      'product.rebuild.start': 'Rebuild library',
      'product.rebuild.starting': 'Starting rebuild…',
      'product.rebuild.progress':
        'Rebuilding: {stage} · batch {done}/{total} · materials {materials}',
      'product.rebuild.done':
        'Rebuilt {published} draft(s); conflicts {conflicts}, unresolved {unresolved}',
      'product.rebuild.failed': 'Rebuild failed',
      'product.rebuild.cancelled': 'Rebuild cancelled',
      'product.rebuild.cancel': 'Cancel rebuild',
      'product.rebuild.stage.archive': 'Archive previous library',
      'product.rebuild.stage.collect': 'collect',
      'product.rebuild.stage.synthesize': 'synthesize',
      'product.rebuild.stage.review': 'review',
      'product.rebuild.stage.publish': 'publish',
      'product.rebuild.current': 'Batch {index}/{total} · materials {materials}',
      'product.rebuild.process': 'Agent progress',
      'product.rebuild.process.empty': 'Waiting for batch 1 to finish…',
      'product.rebuild.batch':
        'Batch {index} · materials {materials} · candidates {candidates} · {seconds}s',
      'product.rebuild.batch.failed': 'Batch {index} failed: {error}',
      'product.rebuild.confirm': 'Confirm run drafts',
      'product.rebuild.confirming': 'Confirming…',
      'product.rebuild.confirmed': 'Confirmed {count} (skipped {skipped})',
      'product.rebuild.confirmError': 'Confirm failed',
      'reliability.loading': 'Reading reliability data…',
      'reliability.error': 'Failed to read reliability data',
      'reliability.retry': 'Retry',
      'reliability.window.label': 'Time window',
      'reliability.window.7d': '7 days',
      'reliability.window.30d': '30 days',
      'reliability.window.90d': '90 days',
      'reliability.window.all': 'All',
      'reliability.window.range': 'Window {from} to {to}',
      'reliability.window.allRange': 'All records through {to}',
      'reliability.snapshot.fresh': 'Fresh snapshot',
      'reliability.snapshot.stale': 'Stale snapshot',
      'reliability.snapshot.missing': 'Not collected',
      'reliability.snapshot.invalid': 'Snapshot unavailable',
      'reliability.snapshot.meta': '{branch}@{commit} · snapshot {time}',
      'reliability.snapshot.behind': '{count} commits behind HEAD',
      'reliability.snapshot.dirty': 'Includes uncommitted changes',
      'reliability.snapshot.missingHint':
        'Run make reliability-report to generate a quality snapshot; gates and coverage show as not collected until then.',
      'reliability.snapshot.invalidHint':
        'The snapshot is corrupt or malformed; fix and regenerate it. Partial data is not rendered.',
      'reliability.snapshot.path': 'Snapshot path',
      'reliability.warnings': 'Warnings',
      'reliability.kpi.gates': 'Gates passed',
      'reliability.kpi.tests': 'Tests passed',
      'reliability.kpi.lines': 'Line coverage',
      'reliability.kpi.mutation': 'Mutation score',
      'reliability.kpi.verification': 'Verification pass',
      'reliability.kpi.deployment': 'Deployment checks',
      'reliability.value.none': '— (no samples)',
      'reliability.value.notRun': 'Not run',
      'reliability.value.notCollected': 'Not collected',
      'reliability.value.unavailable': 'Unavailable',
      'reliability.sample': 'n={count}',
      'reliability.smallSample': 'Fewer than 5 samples; trend is indicative only',
      'reliability.tests.summary':
        '{passed} passed · {failed} failed · {skipped} skipped · {files} files',
      'reliability.gates.title': 'Quality gates',
      'reliability.gates.summary':
        'Passed {pass} · failed {fail} · skipped {skipped} · not run {notRun}',
      'reliability.gates.empty': 'No gates recorded.',
      'reliability.gates.status': 'Status',
      'reliability.gates.gate': 'Gate',
      'reliability.gates.measured': 'Measured',
      'reliability.gates.threshold': 'Threshold',
      'reliability.gates.duration': 'Duration',
      'reliability.gates.at': 'Last run',
      'reliability.gates.details': 'Details',
      'reliability.gates.command': 'Command',
      'reliability.gates.evidence': 'Evidence path',
      'reliability.gates.staleTag': 'Stale',
      'reliability.status.pass': 'Pass',
      'reliability.status.fail': 'Fail',
      'reliability.status.skipped': 'Skipped',
      'reliability.status.not_run': 'Not run',
      'reliability.unit.errors': 'errors',
      'reliability.unit.warnings': 'warnings',
      'reliability.unit.files': 'files',
      'reliability.coverage.title': 'Coverage',
      'reliability.coverage.lines': 'Lines',
      'reliability.coverage.statements': 'Statements',
      'reliability.coverage.functions': 'Functions',
      'reliability.coverage.branches': 'Branches',
      'reliability.coverage.threshold': 'Threshold {value}%',
      'reliability.coverage.key': 'Key files {passed}/{total} passing',
      'reliability.coverage.keyTitle': 'Key file coverage',
      'reliability.coverage.expand': 'Expand key file details',
      'reliability.coverage.notCollected': 'Coverage was not collected.',
      'reliability.coverage.file': 'File',
      'reliability.coverage.recorded': 'Recorded',
      'reliability.coverage.absent': 'Missing record',
      'reliability.budget.title': 'Budgets and suppressions',
      'reliability.budget.assertions': 'Assertions {current}/{baseline}',
      'reliability.budget.tokens': 'Token over-limit files {over} · max {max}',
      'reliability.budget.suppressions': 'ESLint suppressions {count}',
      'reliability.runtime.title': 'Delivery reliability',
      'reliability.runtime.all': 'All records',
      'reliability.runtime.range': 'Record window {from} to {to}',
      'reliability.runtime.verification': 'Independent verification',
      'reliability.runtime.firstPass': 'First-pass verification',
      'reliability.runtime.businessReview': 'Business review',
      'reliability.runtime.deployment': 'Deployment checks',
      'reliability.runtime.failureRounds': 'Failure rounds',
      'reliability.runtime.perRequirement': '{value} per requirement',
      'reliability.runtime.stages': 'Failure stages',
      'reliability.runtime.tasks': 'Task status (current)',
      'reliability.runtime.tasksSummary':
        'Delivered {delivered}/{total} · failed {failed} · blocked {blocked} · awaiting decision {awaitingUser} · running {running}',
      'reliability.runtime.tasksNote':
        'Task runs show current status only; they cannot replay historical trends.',
      'reliability.runtime.ops': 'Ops recovery',
      'reliability.runtime.opsSummary': 'Recovered {recovered}/{closed} · unresolved {unresolved}',
      'reliability.runtime.mttr': 'Median MTTR',
      'reliability.runtime.mttrMissing': '— (no recovery samples)',
      'reliability.runtime.candidateBuilds': 'Candidate builds',
      'reliability.runtime.deploymentFailures': 'Failed deployment checks',
      'reliability.runtime.deploymentIntents': 'Deployment channel (intents)',
      'reliability.runtime.deploymentIntentsNote':
        'Verified {verified} · failed {failed} · rolled back {rolledBack} · pending {pending}',
      'reliability.runtime.noDeploymentFailures': 'No failed deployment checks in this window.',
      'reliability.runtime.noSamples': 'No delivery reliability records in this window.',
      'reliability.runtime.ratesNote':
        'Rates count records; first-pass verification counts requirements.',
      'reliability.trend.title': 'Last 8 weeks',
      'reliability.trend.summary':
        'In 8 weeks: verification passed {pass}, blocked {block}, failure rounds {rounds}, deployments verified {verified}, failed {failed}.',
      'reliability.trend.week': 'Week',
      'reliability.trend.verificationPass': 'Verification pass',
      'reliability.trend.verificationBlock': 'Verification block',
      'reliability.trend.failureRounds': 'Failure rounds',
      'reliability.trend.deploymentsVerified': 'Deployments verified',
      'reliability.trend.deploymentsFailed': 'Deployments failed',
      'reliability.trend.table': 'Expand data table',
      'reliability.trend.noSamples':
        'No verification, failure-round, or deployment records in 8 weeks.',
      'reliability.events.title': 'Recent reliability events',
      'reliability.events.empty': 'No blocking or failed events in this window.',
      'reliability.events.open': 'Open requirement {reqId}',
      'reliability.events.verification': 'Independent verification blocked',
      'reliability.events.deployment': 'Deployment check failed',
      'reliability.events.ops': 'Ops event',
      'reliability.events.unknownReq': 'No linked requirement',
      'reliability.stage.planning': 'Planning',
      'reliability.stage.implementation_review': 'Implementation review',
      'reliability.stage.formal_test': 'Formal test',
      'reliability.stage.interrupted': 'Interrupted',
      'reliability.stage.verification': 'Verification',
      'reliability.stage.business_review': 'Business review',
      'reliability.stage.user_acceptance': 'User acceptance',
      'reliability.duration.seconds': '{value}s',
      'reliability.duration.minutes': '{value} min',
      'reliability.duration.hours': '{value} h',
      'reliability.checkedAt': 'Checked {time}',
      'reliability.measurement.meta': 'Measurement {branch}@{commit} · {time}',
      'reliability.measurement.current': 'No quality snapshot bound · metrics through {time}',
      'reliability.measurement.note':
        'Gates, delivery metrics, trend and events all stop at the measurement point; current task state is excluded.',
      'reliability.history.samples': 'Metric history',
      'reliability.history.samplesMeta': 'Showing {count} (limit {limit})',
      'reliability.history.samplesNote':
        'Each row records its measurement point; a sample is appended when metrics change, and idle periods keep one heartbeat every 6 hours. History is append-only.',
      'reliability.history.emptySamples':
        'No metric samples yet; the coordinator records them when metrics change.',
      'reliability.history.snapshots': 'Snapshot history',
      'reliability.history.snapshotsMeta': 'Showing {count} (limit {limit})',
      'reliability.history.emptySnapshots':
        'No snapshot history yet; each generated snapshot is appended.',
      'reliability.history.time': 'Time',
      'reliability.history.measurement': 'Measurement',
      'reliability.history.unresolvedOps': 'Unresolved ops',
      'reliability.history.commit': 'Commit',
      'reliability.history.gates': 'Gates',
      'reliability.history.tests': 'Tests',
      'reliability.history.mutation': 'Mutation',
      'reliability.footnote':
        'Not collected or not run is never a pass; fewer than 5 samples is marked as a small sample; times use the local time zone.',
      'wb.stopHelp':
        'A stop request dismisses pending requests; it does not prove the task has stopped.',
    }

    Object.assign(zh, workbenchZh)
    Object.assign(en, workbenchEn)

    const REQUIREMENT_TONES = {
      analysis_pending: 'idle',
      analysis_failed: 'error',
      awaiting_clarification: 'warn',
      blocked: 'error',
      specified: 'info',
      developing: 'brand',
      awaiting_dev_session: 'warn',
      verifying: 'warn',
      committed: 'success',
      plan_proposed: 'brand',
      approved: 'brand',
      executing: 'brand',
      accepted: 'success',
      rejected: 'idle',
      cancelled: 'idle',
    }

    const TASK_TONES = {
      delivered: 'success',
      pending: 'idle',
      running: 'warn',
      awaiting_input: 'warn',
      failed: 'error',
      blocked: 'error',
      awaiting_user: 'warn',
    }

    const ISSUE_TONES = { blocking: 'error', attention: 'warn' }

    const ANALYSIS_PROGRESS_CSS = `
.flb-analysis-progress{margin:4px 0;font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.flb-analysis-progress summary{width:fit-content;max-width:100%;cursor:pointer;color:var(--dsw-alias-state-business-primary)}
.flb-analysis-progress summary:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.flb-analysis-progress p{margin:4px 0;white-space:pre-wrap}
.flb-analysis-progress ol{margin:4px 0 0;padding-inline-start:1.45em}
.flb-analysis-progress li+li{margin-top:6px}
.flb-analysis-progress time,.flb-analysis-note{color:var(--dsw-alias-label-secondary)}
.flb-stagecol[data-stage=product] .flb-stagecol-head{flex-wrap:wrap}
.flb-stagecol[data-stage=product] .flb-stagecol-head [role=status]{min-width:0;max-width:100%}
.flb-stagecol[data-stage=product] .flb-stagecol-head .flb-chip{box-sizing:border-box;height:auto;max-width:100%;white-space:normal}
`

    function AnalysisProgressDetails({ t, progress }) {
      if (!progress) return null
      const attempts = progress.attempts || []
      if (!progress.reason && !progress.retryNotBefore && !attempts.length) return null
      const count = progress.attemptCount ?? attempts.length
      const reasonLabel = progress.phase === 'stopped' ? 'analysis.progress.stopReason'
        : progress.phase === 'blocked_dependency' ? 'analysis.progress.dependencyReason'
        : 'analysis.progress.reason'
      return h(
        'div',
        { className: 'flb-analysis-progress' },
        progress.reason
          ? h(
              'p',
              null,
              h(
                'strong',
                null,
                t(reasonLabel),
              ),
              ' · ',
              progress.reason,
            )
          : null,
        progress.retryNotBefore
          ? h(
              'p',
              { className: 'flb-analysis-note' },
              t('analysis.progress.retryAt', { time: formatMoment(progress.retryNotBefore) }),
            )
          : null,
        attempts.length
          ? h(
              'details',
              null,
              h(
                'summary',
                null,
                t(
                  count > attempts.length
                    ? 'analysis.progress.recentHistory'
                    : 'analysis.progress.history',
                  { count, shown: attempts.length },
                ),
              ),
              h(
                'ol',
                null,
                attempts.map((attempt) =>
                  h(
                    'li',
                    { key: attempt.attempt },
                    h('strong', null, t('stage.activity.attempt', { attempt: attempt.attempt })),
                    ' · ',
                    t(`analysis.progress.kind.${attempt.kind}`),
                    ' · ',
                    t(`stage.activity.outcome.${attempt.outcome}`),
                    ' · ',
                    h('time', { dateTime: attempt.createdAt }, formatMoment(attempt.createdAt)),
                    attempt.detail ? h('p', null, attempt.detail) : null,
                  ),
                ),
              ),
            )
          : null,
      )
    }

    const CONVERSATION_CSS = `
${ANALYSIS_PROGRESS_CSS}
.flb-conversation{margin:6px 0 14px;color:inherit;font-size:14px;line-height:1.65;overflow-wrap:anywhere}
.flb-conversation[data-kind=receipt]{font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-conversation[data-kind=progress]{margin-top:10px}
.flb-conversation[data-kind=error] .flb-conversation-text:first-of-type{color:var(--dsw-alias-state-error-primary)}
.flb-conversation-author{font-size:12px;font-weight:650}
.flb-conversation-text{margin:0 0 5px;white-space:pre-wrap}
.flb-conversation-text[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.flb-conversation-meta{margin:4px 0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-conversation :is(ol,ul){margin:4px 0 8px;padding-inline-start:1.45em}
.flb-conversation li{margin-block:3px}
.flb-conversation details>section{margin-block:8px}
.flb-conversation :is(summary,.flb-conversation-action){color:var(--dsw-alias-state-business-primary);cursor:pointer;font-size:12px}
.flb-conversation summary{width:fit-content;max-width:100%;padding-block:3px}
.flb-conversation-action{display:inline-flex;align-items:center;margin-inline-start:5px;padding:4px 6px;border:0;background:none;font-family:inherit;text-decoration:underline;text-underline-offset:3px}
.flb-conversation-action:disabled{opacity:.55;cursor:wait}
.flb-conversation :is(summary,button):focus-visible{outline:2px solid currentColor;outline-offset:2px}
.flb-clarification-form{display:flex;align-items:flex-end;flex-wrap:wrap;gap:8px;margin-block:6px 12px}
.flb-clarification-form textarea{flex:1 1 230px;min-width:0;max-width:100%;padding:8px 10px;resize:vertical;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:transparent;color:inherit;font:inherit;line-height:1.5}
.flb-clarification-form textarea:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.flb-clarification-submit{margin-inline-start:auto;min-height:36px;padding:6px 11px;border:1px solid currentColor;border-radius:6px;background:transparent;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:13px;cursor:pointer}
.flb-clarification-submit:disabled{opacity:.55;cursor:default}
.flb-inline-answer{padding-inline-start:10px;margin-block:8px 14px;border-inline-start:2px solid var(--dsw-alias-border-l2)}
@media(max-width:520px){.flb-clarification-form textarea{flex-basis:100%}}
`

    function flowNodeDefinition(kind, eventType) {
      return {
        kind,
        target: 'chat',
        match(event) {
          if (!event || event.type !== eventType) return null
          const data = event.data || {}
          const id = data.eventId || data.reqId || data.seq || 'unidentified'
          return { id: String(id), role: 'start' }
        },
        start(_context, match) {
          return match.event.data || {}
        },
        update(_context, match) {
          return match.event.data || {}
        },
        buildViewNode(context) {
          if (!context.start) return null
          return {
            key: context.key,
            kind,
            id: context.id,
            target: 'chat',
            anchorSeq: context.start.event.seq,
            location: context.start.location,
            visibility: 'visible',
            groupTree: 'turn',
            data: context.state || {},
          }
        },
      }
    }

    function conversationMessage(kind, ...children) {
      return h(
        'div',
        { className: 'flb-conversation', 'data-kind': kind },
        h('style', null, CONVERSATION_CSS),
        ...children,
      )
    }

    function conversationDetails(title, ...children) {
      return h('details', null, h('summary', null, title), ...children)
    }

    function conversationBody(text) {
      return text ? h('p', { className: 'flb-conversation-text' }, text) : null
    }

    function conversationMeta(text) {
      return text ? h('div', { className: 'flb-conversation-meta' }, text) : null
    }

    function listItems(title, items, key) {
      if (!Array.isArray(items) || items.length === 0) return null
      return h(
        'section',
        { key },
        h('strong', null, title),
        h(
          'ul',
          null,
          items.map((item, index) => h('li', { key: index }, String(item))),
        ),
      )
    }

    function IntakeNodeView(props) {
      const data = props.node?.data || {}
      const key =
        data.status === 'duplicate'
          ? 'node.intake.duplicate'
          : data.document?.outcome === 'revised'
            ? 'node.intake.revised'
            : 'node.intake.status'
      return conversationMessage('receipt', conversationBody(props.t(key)))
    }

    function AnalysisNodeView(props) {
      const t = props.t
      const data = props.node?.data || {}
      const problem = data.inputKind === 'problem' ? data.problem : null
      const prototypeStatus = {
        pending: 'detail.prototypePending',
        executed: 'detail.prototypeExecuted',
        not_applicable: 'detail.prototypeNotApplicable',
      }[data.prototype?.status]
      return conversationMessage(
        'analysis',
        h('strong', { className: 'flb-conversation-author' }, 'ForgeLoop'),
        conversationBody(t(problem ? 'node.analysis.problemIntro' : 'node.analysis.title')),
        conversationBody(problem?.phenomenon || data.goal),
        conversationBody(problem?.fixCriteria),
        conversationDetails(
          t('node.analysis.details'),
          conversationMeta(
            [
              t(data.inputKind === 'problem' ? 'kind.problem' : 'kind.requirement'),
              data.reqId ? t('node.intake.req', { reqId: data.reqId }) : '',
              data.analysisVersion
                ? t('node.analysis.version', {
                    analysisVersion: data.analysisVersion,
                    requirementVersion: data.requirementVersion,
                  })
                : '',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
          prototypeStatus
            ? conversationMeta([t('node.analysis.prototype'), t(prototypeStatus)].join(' · '))
            : null,
          listItems(t('node.analysis.scopeList'), data.scope, 'scope'),
          listItems(t('node.analysis.scenarios'), data.scenarios, 'scenarios'),
          listItems(t('node.analysis.rules'), data.businessRules, 'business-rules'),
          listItems(t('node.analysis.exceptions'), data.exceptions, 'exceptions'),
          listItems(t('node.analysis.nonGoals'), data.nonGoals, 'non-goals'),
          listItems(t('node.analysis.acceptance'), data.acceptanceCriteria, 'acceptance'),
          listItems(t('node.analysis.clarifications'), data.clarifications, 'clarifications'),
          data.model || data.promptVersion
            ? conversationMeta(
                t('node.analysis.meta', {
                  model: data.model || '—',
                  promptVersion: data.promptVersion || '—',
                }),
              )
            : null,
        ),
      )
    }

    function ErrorNodeView(props) {
      const t = props.t
      const data = props.node?.data || {}
      const title =
        data.kind === 'analysis'
          ? 'node.error.analysisTitle'
          : data.kind === 'review'
            ? 'node.error.reviewTitle'
            : 'node.error.title'
      return conversationMessage(
        'error',
        conversationBody(t(title)),
        conversationBody(data.message),
        data.reqId
          ? conversationDetails(
              t('node.error.details'),
              conversationMeta(t('node.error.req', { reqId: data.reqId })),
            )
          : null,
      )
    }

    function ClarificationNodeView(props) {
      const data = props.node?.data || {}
      const t = props.t
      return conversationMessage(
        'receipt',
        conversationDetails(
          t('node.clarification.title'),
          listItems(t('node.clarification.questions'), data.questions, 'questions'),
          data.reqId ? conversationMeta(t('node.intake.req', { reqId: data.reqId })) : null,
        ),
      )
    }

    function AnswerNodeView(props) {
      return conversationMessage('receipt', conversationBody(props.t('node.answer.title')))
    }

    function PlanNodeView(props) {
      const t = props.t
      const data = props.node?.data || {}
      const solution = data.technicalSolution
      const tasks = Array.isArray(data.tasks) ? data.tasks : []
      const [detail, setDetail] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [message, setMessage] = React.useState('')

      const readDetail = React.useCallback(
        async (signal) => {
          try {
            const reader = createReader(t, props.sessionId)
            const value = await reader('detail', { reqId: data.reqId }, signal)
            if (!signal?.aborted) setDetail(value)
          } catch (error) {
            if (!signal?.aborted) setMessage(error.message || String(error))
          }
        },
        [data.reqId, props.sessionId, t],
      )

      React.useEffect(() => {
        if (!data.reqId || !props.sessionId) return undefined
        const controller = new AbortController()
        readDetail(controller.signal)
        return () => controller.abort()
      }, [data.reqId, props.sessionId, readDetail])

      const accepted = detail?.status === 'accepted'
      const running = detail?.status === 'executing' || detail?.status === 'approved'
      const review = detail?.planReview
      const verification = detail?.verification

      React.useEffect(() => {
        if (!running) return undefined
        const controller = new AbortController()
        const timer = setInterval(() => readDetail(controller.signal), 3000)
        return () => {
          controller.abort()
          clearInterval(timer)
        }
      }, [running, readDetail])

      const stop = async () => {
        if (busy) return
        setBusy(true)
        setMessage('')
        try {
          const reader = createReader(t, props.sessionId)
          await reader('stop', {
            reqId: data.reqId,
            planVersion: data.planVersion,
            reason: '从业务对话请求停止',
          })
          setMessage(t('node.plan.stopped'))
          await readDetail()
        } catch (error) {
          setMessage(error.message || String(error))
        } finally {
          setBusy(false)
        }
      }

      return conversationMessage(
        'plan',
        conversationBody(
          t(tasks.length ? 'node.plan.summary' : 'node.plan.title', { count: tasks.length }),
        ),
        conversationBody(solution?.summary),
        conversationDetails(
          t('node.plan.details'),
          conversationMeta(
            [
              data.reqId ? t('node.intake.req', { reqId: data.reqId }) : '',
              t('node.plan.version', {
                planVersion: data.planVersion || 0,
                requirementVersion: data.requirementVersion || 0,
              }),
            ]
              .filter(Boolean)
              .join(' · '),
          ),
          listItems(t('node.plan.approach'), solution?.approach, 'approach'),
          listItems(t('node.plan.risks'), solution?.risks, 'risks'),
          tasks.length
            ? h(
                'ol',
                null,
                tasks.map((task, index) =>
                  h(
                    'li',
                    { key: index },
                    `${task.taskId} · ${task.goal}`,
                    task.verification ? ` · ${t('node.plan.verification')}` : '',
                    Array.isArray(task.files) && task.files.length
                      ? conversationMeta(`${t('node.plan.files')} · ${task.files.join(', ')}`)
                      : null,
                    Array.isArray(task.dependsOn) && task.dependsOn.length
                      ? conversationMeta(
                          `${t('node.plan.depends')} · ${task.dependsOn.join(', ')}`,
                        )
                      : null,
                  ),
                ),
              )
            : null,
          review
            ? conversationMeta(
                [t('node.plan.review'), t(`detail.verdict.${review.verdict}`), review.summary]
                  .filter(Boolean)
                  .join(' · '),
              )
            : null,
          listItems(t('detail.blocking'), review?.blocking, 'review-blocking'),
          detail
            ? conversationMeta(
                verification
                  ? [
                      t('node.plan.verificationState'),
                      t(`detail.verdict.${verification.verdict}`),
                      t(
                        verification.fresh
                          ? 'detail.verificationFresh'
                          : 'detail.verificationStale',
                      ),
                      verification.summary,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : t('node.plan.verificationMissing'),
              )
            : null,
          listItems(t('detail.blocking'), verification?.blocking, 'verification-blocking'),
          listItems(
            t('detail.scenarios'),
            Array.isArray(verification?.scenarios)
              ? verification.scenarios.map(
                  (scenario) => `${scenario.scenario}（${scenario.status}）`,
                )
              : null,
            'verification-scenarios',
          ),
          detail?.candidate?.sha256
            ? conversationMeta(`${t('node.plan.candidate')} · ${detail.candidate.sha256}`)
            : null,
        ),
        detail?.approval && !accepted
          ? h(
              'button',
              {
                type: 'button',
                className: 'flb-conversation-action',
                disabled: busy,
                onClick: stop,
              },
              busy ? t('node.plan.busy') : t('node.plan.stop'),
            )
          : null,
        message
          ? h('p', { className: 'flb-conversation-meta', role: 'status' }, message)
          : null,
      )
    }

    const FLOW_NODES = [
      {
        definition: flowNodeDefinition('forgeloop-intake', 'plugin:forgeloop/intake'),
        key: 'forgeloop-intake',
        component: IntakeNodeView,
      },
      {
        definition: flowNodeDefinition('forgeloop-analysis', 'plugin:forgeloop/analysis'),
        key: 'forgeloop-analysis',
        component: AnalysisNodeView,
      },
      {
        definition: flowNodeDefinition('forgeloop-error', 'plugin:forgeloop/error'),
        key: 'forgeloop-error',
        component: ErrorNodeView,
      },
      {
        definition: flowNodeDefinition(
          'forgeloop-clarification',
          'plugin:forgeloop/clarification-request',
        ),
        key: 'forgeloop-clarification',
        component: ClarificationNodeView,
      },
      {
        definition: flowNodeDefinition('forgeloop-answer', 'plugin:forgeloop/clarification-answer'),
        key: 'forgeloop-answer',
        component: AnswerNodeView,
      },
      {
        definition: flowNodeDefinition('forgeloop-plan', 'plugin:forgeloop/plan'),
        key: 'forgeloop-plan',
        component: PlanNodeView,
      },
    ]

    function statusLabel(t, status) {
      const key = `status.${status}`
      const label = t(key)
      return label === key ? String(status || '—') : label
    }

    /** 评审与验证是批/验收的硬门禁；没有结论时显示“未评审/未验证”，不冒充通过。 */
    function planReviewChip(t, review) {
      if (!review) return h(Chip, { tone: 'warn' }, t('requirement.planReviewMissing'))
      return h(
        Chip,
        { tone: review.verdict === 'pass' ? 'success' : 'error' },
        t(
          review.verdict === 'pass'
            ? 'requirement.planReviewPassed'
            : 'requirement.planReviewBlocked',
        ),
      )
    }

    function verificationChip(t, verification) {
      if (!verification) return h(Chip, { tone: 'warn' }, t('requirement.verificationMissing'))
      if (verification.verdict !== 'pass') {
        return h(Chip, { tone: 'error' }, t('requirement.verificationBlocked'))
      }
      return h(
        Chip,
        { tone: verification.fresh ? 'success' : 'warn' },
        t(verification.fresh ? 'requirement.verificationPassed' : 'requirement.verificationStale'),
      )
    }

    /** 页脚运行身份：版本、启动时间、客户端摘要；与源码不一致时明确告警。 */
    function BuildStamp(props) {
      const t = props.t
      const build = props.build
      if (!build || !build.version) {
        return h('span', { className: 'flb-build' }, t('build.missing'))
      }
      const parts = [t('build.version', { version: build.version })]
      if (build.startedAt) parts.push(t('build.started', { time: formatMoment(build.startedAt) }))
      if (build.clientSha256) parts.push(t('build.client', { sha: shortSha(build.clientSha256) }))
      return h(
        'span',
        { className: 'flb-build' },
        parts.join(' · '),
        build.sourceMatches === 'match'
          ? h(Chip, { tone: 'success' }, t('build.sourceMatch'))
          : build.sourceMatches === 'mismatch'
            ? h(
                Chip,
                { tone: 'warn' },
                build.sourceClientSha256
                  ? `${t('build.sourceMismatch')}（${t('build.sourceSha', {
                      sha: shortSha(build.sourceClientSha256),
                    })}）`
                  : t('build.sourceMismatch'),
              )
            : null,
      )
    }

    function formatTime(value) {
      if (!value) return '—'
      const date = new Date(value)
      return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString()
    }

    function Chip(props) {
      return h('span', { className: 'flb-chip', 'data-tone': props.tone || 'idle' }, props.children)
    }

    /**
     * 读取看板与需求详情：只走本插件注册的认证 Fetch 路由。
     * 宿主连接层负责 Host/Origin 检查与浏览器凭据准入；页面不直接访问记录库。
     * 每次请求都带当前会话身份，服务端据此只读写该会话所属的 DSH 工作区。
     */
    function createReader(t, sessionId) {
      return async function read(endpoint, body, signal) {
        const response = await fetch(BOARD_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint, ...(sessionId ? { sessionId } : {}), ...(body || {}) }),
          credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        })
        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        if (!response.ok) {
          const message = payload && payload.error && payload.error.message
          const error = new Error(message || `${t('error.request')}（HTTP ${response.status}）`)
          error.code = payload && payload.error && payload.error.code
          throw error
        }
        if (!payload || payload.ok !== true) {
          const message = payload && payload.error && payload.error.message
          const error = new Error(message || t('error.request'))
          error.code = payload && payload.error && payload.error.code
          throw error
        }
        return payload.value
      }
    }

    /**
     * 界面显示的工作区名：优先 DSH 工作区标题（项目名），单项目模式回退到项目键。
     * 租户键 `ws-<id>` 只用于内部分离，不直接当项目名展示。
     */
    function boardProjectLabel(board) {
      const title = board && board.workspace && board.workspace.title
      return typeof title === 'string' && title.trim() ? title : board.project
    }

    /**
     * 统一的动作请求体：卡片与工作台共用，避免两处入口漂移。
     * 返回 null 表示用户取消或输入非法，调用方不得发请求。
     */
    function actionRequest(t, requirement, endpoint, sessionId) {
      const body = { reqId: requirement.reqId, sessionId }
      if (endpoint === 'approve') body.planVersion = requirement.planVersion
      if (endpoint === 'cancel') body.reason = t('action.cancelReason')
      if (endpoint === 'stop') body.reason = t('action.stopReason')
      if (endpoint === 'build') body.planVersion = requirement.planVersion
      if (endpoint === 'deploy') {
        const raw =
          typeof window === 'undefined' || typeof window.prompt !== 'function'
            ? ''
            : window.prompt(t('action.deployPrompt'), 'web')
        if (raw === null) return null
        const targetProfile = String(raw).trim()
        if (!targetProfile) return null
        body.targetProfile = targetProfile
      }
      if (endpoint === 'extend-budget') {
        const raw =
          typeof window === 'undefined' || typeof window.prompt !== 'function'
            ? ''
            : window.prompt(t('action.extendBudgetPrompt'), '1')
        if (raw === null) return null
        const value = String(raw).trim()
        if (value.toUpperCase() === 'MAX' || value === '-1') {
          body.seconds = -1
          return body
        }
        const hours = Number(value)
        if (!Number.isFinite(hours) || hours < 0.5 || hours > 24) return null
        body.seconds = Math.round(hours * 3600)
      }
      return body
    }

    /** 动作成功后的提示 key；未知动作回退为取消文案。 */
    function actionSuccessKey(endpoint) {
      const keys = {
        approve: 'approved',
        advance: 'advanced',
        plan: 'planned',
        verify: 'verified',
        requeue: 'requeued',
        'extend-budget': 'extendedBudget',
        'grant-rounds': 'grantedRounds',
        'retry-analysis': 'retryAnalysisQueued',
        build: 'built',
        deploy: 'deployed',
        stop: 'stopped',
        cancel: 'cancelled',
      }
      return keys[endpoint] || 'cancelled'
    }


    function shouldRenderSessionTail(preset, turn, latestTurn) {
      if (preset !== 'forgeloop') return false
      const turnNumber = typeof turn === 'number' ? turn : turn?.turn
      if (typeof turnNumber !== 'number' || typeof latestTurn !== 'number') return true
      return turnNumber === latestTurn
    }

    function inlineAnswerText(t, answer) {
      return answer
        ? h(
            'div',
            { className: 'flb-inline-answer' },
            conversationMeta(t('chat.yourAnswer')),
            conversationBody(answer),
          )
        : null
    }

    function ConversationQuestion({
      t,
      question,
      answer,
      previousAnswer,
      blocked,
      onChange,
      onSave,
      feedback,
    }) {
      return h(
        'li',
        null,
        conversationBody(question),
        inlineAnswerText(t, previousAnswer),
        h(
          'form',
          {
            className: 'flb-clarification-form',
            onSubmit: (event) => {
              event.preventDefault()
              if (answer.trim() && !blocked) return onSave()
              return undefined
            },
          },
          h('textarea', {
            'aria-label': t('chat.answerLabel', { question }),
            placeholder: t('chat.answerPlaceholder'),
            rows: 2,
            value: answer,
            disabled: feedback === 'saving',
            onChange: (event) => onChange(event.target.value),
          }),
          h(
            'button',
            {
              className: 'flb-clarification-submit',
              type: 'submit',
              disabled: blocked || !answer.trim(),
            },
            t(feedback === 'saving' ? 'chat.answerSaving' : 'chat.answerSubmit'),
          ),
        ),
        feedback && feedback !== 'saving'
          ? h(
              'p',
              { className: 'flb-conversation-meta', role: 'status' },
              t(`chat.answer.${feedback}`),
            )
          : null,
      )
    }

    function RequirementsTail(props) {
      const t = props.t
      const sessionId = props.sessionId
      const preset =
        typeof props.useProjection === 'function'
          ? props.useProjection('agentPreset')
          : undefined
      const latestTurn =
        typeof props.useChat === 'function'
          ? props.useChat((snapshot) => {
              const order = snapshot?.timeline?.turnOrder
              return Array.isArray(order) ? order.at(-1) : undefined
            })
          : undefined
      const visible = Boolean(
        sessionId && shouldRenderSessionTail(preset, props.turn, latestTurn),
      )
      const [state, setState] = React.useState({ phase: 'idle', sessionId: '', data: null })
      const [drafts, setDrafts] = React.useState({})
      const [reply, setReply] = React.useState(null)
      const inFlight = React.useRef(false)
      const saving = reply?.phase === 'saving'
      React.useEffect(() => {
        if (!visible || saving) return undefined
        const controller = new AbortController()
        const reader = createReader(t, sessionId)
        let timer
        const tick = async () => {
          try {
            const value = await reader('session', {}, controller.signal)
            if (!controller.signal.aborted && !inFlight.current) {
              setState({ phase: 'ready', sessionId, data: value })
            }
          } catch {
            if (!controller.signal.aborted && !inFlight.current) {
              setState((previous) => ({
                phase: 'error',
                sessionId,
                data: previous.sessionId === sessionId ? previous.data : null,
              }))
            }
          } finally {
            if (!controller.signal.aborted) timer = setTimeout(tick, 4000)
          }
        }
        tick()
        return () => {
          controller.abort()
          clearTimeout(timer)
        }
      }, [visible, sessionId, props.seq, t, saving])

      if (!visible || state.sessionId !== sessionId) return null
      if (state.phase === 'error' && !state.data) {
        return conversationMessage('receipt', conversationBody(t('chat.progressUnavailable')))
      }
      const requirements = Array.isArray(state.data?.requirements)
        ? state.data.requirements
        : []
      if (!requirements.length) return null
      const pending = Array.isArray(state.data.pendingClarifications)
        ? state.data.pendingClarifications
        : []
      const latestReply = state.data.latestInlineReply
      const save = async (target, draftKey, question, answer) => {
        if (inFlight.current) return
        inFlight.current = true
        const intent = { ...target, draftKey, question, answer }
        setReply({ ...intent, phase: 'saving' })
        try {
          const read = createReader(t, sessionId)
          const value = await read('answer-clarification', { ...target, answer })
          setDrafts((previous) => ({ ...previous, [draftKey]: '' }))
          setReply({
            ...intent,
            phase: value.analysisFailed ? 'analysisFailed' : 'saved',
            answeredVersion: value.answeredVersion,
          })
        } catch (error) {
          setReply({
            ...intent,
            phase: error.code === 'stale_clarification' ? 'stale' : 'failed',
          })
        } finally {
          inFlight.current = false
        }
      }

      const current = requirements.filter((item) => !pending.some((target) => target.reqId === item.reqId))
      const progressText = (item) => {
        const title = item.title || item.reqId
        const progress = unfinishedAnalysisStatus(t, item.analysisProgress)
        if (progress) {
          return t('chat.progress', { title, status: progress.label })
        }
        if (item.status === 'draft') return t('chat.draft', { title })
        if (item.status === 'specified') return t('chat.specified', { title })
        return t('chat.progress', { title, status: statusLabel(t, item.status) })
      }
      const hasQuestion = (target) =>
        target &&
        pending.some(
          (item) => item.reqId === target.reqId && item.questionIds.includes(target.questionId),
        )
      const recordedAfterError =
        latestReply &&
        reply &&
        reply.reqId === latestReply.reqId &&
        reply.questionId === latestReply.questionId &&
        reply.requirementVersion === latestReply.requirementVersion &&
        reply.answer === latestReply.answer
      const retainedDraft =
        reply &&
        !hasQuestion(reply) &&
        !recordedAfterError &&
        (reply.phase === 'failed' || reply.phase === 'stale')
          ? conversationDetails(
              t('chat.answerRetained'),
              conversationBody(reply.question),
              conversationBody(drafts[reply.draftKey]),
            )
          : null
      const receipt =
        latestReply && !hasQuestion(latestReply)
          ? h(
              'div',
              null,
              conversationBody(latestReply.question),
              inlineAnswerText(t, latestReply.answer),
            )
          : null
      const completedNotice =
        reply?.phase === 'analysisFailed' || reply?.phase === 'saved'
          ? h(
              'p',
              { className: 'flb-conversation-meta', role: 'status' },
              t(`chat.answer.${reply.phase}`),
            )
          : null

      const clarification = pending.map((item) =>
            h(
              'div',
              { key: item.reqId },
              conversationBody(t('chat.clarify', { title: item.title || item.reqId })),
              requirements.find((entry) => entry.reqId === item.reqId)?.analysisProgress?.phase === 'blocked_dependency'
                ? h('p', { className: 'flb-conversation-text', role: 'status' }, t('analysis.progress.blocked_dependency'))
                : null,
              h(AnalysisProgressDetails, {
                t,
                progress: requirements.find((entry) => entry.reqId === item.reqId)?.analysisProgress,
                key: item.requirementVersion,
              }),
              h(
                'ol',
                null,
                item.questions.map((question, index) => {
                  const questionId = item.questionIds[index]
                  const target = {
                    reqId: item.reqId,
                    requirementVersion: item.requirementVersion,
                    questionId,
                  }
                  const draftKey = `${sessionId}:${item.reqId}:${questionId}`
                  const feedback =
                    reply?.draftKey === draftKey && !recordedAfterError ? reply.phase : ''
                  const waitingForRefresh =
                    reply?.reqId === item.reqId &&
                    reply.answeredVersion > item.requirementVersion
                  return h(ConversationQuestion, {
                    key: draftKey,
                    t,
                    question,
                    previousAnswer:
                      latestReply?.reqId === item.reqId && latestReply.questionId === questionId
                        ? latestReply.answer
                        : '',
                    feedback:
                      feedback === 'saved' || feedback === 'analysisFailed' ? '' : feedback,
                    answer:
                      recordedAfterError &&
                      reply.draftKey === draftKey &&
                      drafts[draftKey]?.trim() === reply.answer
                        ? ''
                        : drafts[draftKey] || '',
                    blocked: saving || waitingForRefresh,
                    onChange: (value) => {
                      setDrafts((previous) => ({ ...previous, [draftKey]: value }))
                      if (reply?.draftKey === draftKey && !saving && !waitingForRefresh)
                        setReply(null)
                    },
                    onSave: () => save(target, draftKey, question, drafts[draftKey].trim()),
                  })
                }),
              ),
            ),
          )
      const item = current[0]

      return conversationMessage(
        'progress',
        state.phase === 'error' ? conversationMeta(t('analysis.progress.staleRead')) : null,
        receipt,
        completedNotice,
        retainedDraft,
        clarification,
        pending.length ? conversationMeta(t('chat.newRequirement')) : null,
        item
          ? h('p', { className: 'flb-conversation-text', role: 'status' }, progressText(item))
          : null,
        item?.analysisProgress
          ? h(AnalysisProgressDetails, {
              t,
              progress: item.analysisProgress,
              key: `${item.reqId}:${item.version}`,
            })
          : null,
        !item?.analysisProgress && item?.status === 'analysis_failed' && item.blockedReason
          ? h(
              'p',
              { className: 'flb-conversation-text', 'data-tone': 'error' },
              String(item.blockedReason),
            )
          : null,
        conversationMeta(t('chat.seeProgress')),
        item?.goal
          ? conversationDetails(t('chat.currentSummary'), conversationBody(item.goal))
          : null,
        current.length > 1
          ? conversationDetails(
              t('chat.otherProgress'),
              h(
                'ul',
                null,
                current
                  .slice(1)
                  .map((other) =>
                    h(
                      'li',
                      { key: other.reqId },
                      progressText(other),
                      h(AnalysisProgressDetails, {
                        t,
                        progress: other.analysisProgress,
                        key: other.version,
                      }),
                    ),
                  ),
              ),
            )
          : null,
      )
    }

    function isFailureState(state) {
      return state === 'failed' || state === 'blocked' || state === 'awaiting_user'
    }

    function shortSha(value) {
      if (!value) return '—'
      return value.length > 16 ? `${value.slice(0, 16)}…` : value
    }

    function formatMoment(value) {
      if (!value) return '—'
      const date = new Date(value)
      return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
    }

    /**
     * 受控提交信息为空或纯空白时显示“无提交信息”，非空时保留原文。
     * 详情接口已在组装时格式化；这里兜底直接渲染的旧数据，避免又出现“—”。
     */
    function commitMessageText(value) {
      return typeof value === 'string' && value.trim() !== '' ? value : '无提交信息'
    }

    function heartbeatStale(lastActivity) {
      if (!lastActivity) return false
      const at = Date.parse(lastActivity)
      return Number.isFinite(at) && Date.now() - at > 60_000
    }

    function Banner(props) {
      return h(
        'div',
        {
          className: 'flb-banner',
          'data-tone': props.tone || 'info',
          role: props.role || 'status',
        },
        props.children,
      )
    }

    function Muted(props) {
      return h('div', { className: 'flb-muted' }, props.children)
    }

    function Section(props) {
      return h(
        'section',
        { className: 'flb-section' },
        h('div', { className: 'flb-section-title' }, props.title),
        ...(Array.isArray(props.children) ? props.children : [props.children]),
      )
    }

    function BulletList(props) {
      const items = Array.isArray(props.items) ? props.items : []
      if (items.length === 0) return h('div', { className: 'flb-muted' }, props.empty || '—')
      return h(
        'ul',
        { className: 'flb-bullets' },
        items.map((item, index) => h('li', { key: index }, String(item))),
      )
    }

    function Kv(props) {
      return h(
        'div',
        { className: 'flb-kv' },
        h('span', { className: 'flb-kv-label' }, props.label),
        h(
          'span',
          { className: 'flb-kv-value' },
          props.children === undefined ? '—' : props.children,
        ),
      )
    }

    function ActionButtons(props) {
      const t = props.t
      const skip = props.skip instanceof Set ? props.skip : null
      const actions = (Array.isArray(props.actions) ? props.actions : []).filter(
        (action) => skip === null || !skip.has(action),
      )
      const labels = {
        plan: t('action.plan'),
        approve: t('action.approve'),
        advance: t('action.advance'),
        verify: t('action.verify'),
        requeue: t('action.requeue'),
        'extend-budget': t('action.extendBudget'),
        'grant-rounds': t('action.grantRounds'),
        'retry-analysis': t('action.retryAnalysis'),
        build: t('action.build'),
        deploy: t('action.deploy'),
        stop: t('action.stop'),
        cancel: t('action.cancel'),
      }
      const titles = {
        plan: t('action.planHelp'),
        verify: t('action.verifyHelp'),
        requeue: t('action.requeueHelp'),
        'extend-budget': t('action.extendBudgetHelp'),
        'grant-rounds': t('action.grantRoundsHelp'),
        'retry-analysis': t('action.retryAnalysisHelp'),
        build: t('action.buildHelp'),
        deploy: t('action.deployHelp'),
        stop: t('action.stopHelp'),
      }
      return h(
        'div',
        { className: 'flb-card-actions' },
        actions.map((action) =>
          h(
            'button',
            {
              type: 'button',
              key: action,
              className: 'flb-card-action',
              'data-tone': action === 'cancel' || action === 'stop' ? 'danger' : undefined,
              disabled: props.busy,
              title: titles[action],
              onClick: (event) => {
                event.stopPropagation()
                props.onAction(action)
              },
            },
            props.busy === action ? t('action.busy') : labels[action] || action,
          ),
        ),
      )
    }

    function StageActions(props) {
      const t = props.t
      const actions = stageActionsFor(props.actions, props.stage)
      if (actions.length === 0) return null
      return h(
        'div',
        { className: 'flb-stage-actions' },
        actions.map((action) =>
          h(
            'button',
            {
              type: 'button',
              key: action,
              className: 'flb-stage-action',
              'data-action': action,
              disabled: Boolean(props.busy),
              onClick: () => props.onAction(action),
            },
            props.busy === action
              ? t('action.busy')
              : t(STAGE_ACTION_LABEL[action] || 'action.' + action),
          ),
        ),
      )
    }

    function RequirementCard(props) {
      const t = props.t
      const requirement = props.requirement
      const open = props.open
      const progress = requirement.progress || { total: 0, delivered: 0 }
      const ratio = progress.total > 0 ? Math.round((progress.delivered / progress.total) * 100) : 0
      const runningTask = (props.tasks || []).find(
        (task) => task.state === 'running' || task.state === 'awaiting_input',
      )
      const failedTasks = (props.tasks || []).filter((task) => isFailureState(task.state))
      const actions = Array.isArray(requirement.actions) ? requirement.actions : []
      const head = h(
        'button',
        {
          type: 'button',
          className: 'flb-card-head flb-card-toggle',
          'aria-expanded': open,
          title: open ? t('requirement.collapse') : t('requirement.expand'),
          onClick: () => props.onToggle(requirement.reqId),
        },
        h(
          Chip,
          { tone: REQUIREMENT_TONES[requirement.status] || 'idle' },
          statusLabel(t, requirement.status),
        ),
        h(
          'span',
          { className: 'flb-card-meta' },
          t('requirement.version', { version: requirement.version }),
        ),
        requirement.planVersion === null
          ? h('span', { className: 'flb-card-meta' }, t('requirement.noPlan'))
          : h(
              'span',
              { className: 'flb-card-meta' },
              t('requirement.plan', { plan: requirement.planVersion }),
            ),
        requirement.planVersion === null || !requirement.planReview
          ? null
          : planReviewChip(t, requirement.planReview),
        requirement.verification
          ? verificationChip(t, requirement.verification)
          : progress.total > 0 && progress.delivered === progress.total
            ? verificationChip(t, null)
            : null,
        requirement.stopRequested
          ? h(Chip, { tone: 'warn' }, t('requirement.stopRequested'))
          : null,
        h('span', { className: 'flb-chevron', 'aria-hidden': 'true' }, open ? '▾' : '▸'),
      )

      return h(
        'article',
        { className: 'flb-card', 'data-open': open, key: requirement.reqId },
        head,
        h('div', { className: 'flb-card-title', title: requirement.title }, requirement.title),
        h(
          'div',
          { className: 'flb-card-meta' },
          h('span', null, requirement.reqId),
          h('span', null, formatMoment(requirement.updatedAt)),
          requirement.failureRounds > 0
            ? h(
                'span',
                null,
                t(
                  requirement.remainingRounds === null || requirement.remainingRounds === undefined
                    ? 'requirement.failureRoundsUnlimited'
                    : 'requirement.failureRounds',
                  {
                    count: requirement.failureRounds,
                    remaining: requirement.remainingRounds,
                  },
                ),
              )
            : null,
          requirement.clarifications > 0
            ? h(
                'span',
                null,
                t('requirement.clarifications', { count: requirement.clarifications }),
              )
            : null,
        ),
        progress.total > 0
          ? h(
              'div',
              { className: 'flb-progress', title: t('requirement.progress', progress) },
              h('span', { style: { width: `${ratio}%` } }),
            )
          : null,
        progress.total > 0
          ? h(
              'div',
              { className: 'flb-card-meta' },
              t('requirement.progress', progress),
              failedTasks.length > 0
                ? ` · ${t('requirement.failedTasks', { count: failedTasks.length })}`
                : '',
            )
          : null,
        runningTask
          ? h(
              'div',
              { className: 'flb-card-running' },
              runningTask.state === 'awaiting_input'
                ? t('task.waitingCard', {
                    taskId: runningTask.taskId,
                    goal: runningTask.goal,
                    time: runningTask.lastActivity ? formatTime(runningTask.lastActivity) : '—',
                  })
                : t('task.runningTask', {
                    taskId: runningTask.taskId,
                    goal: runningTask.goal,
                    time: runningTask.lastActivity ? formatTime(runningTask.lastActivity) : '—',
                  }),
            )
          : null,
        actions.length > 0
          ? h(ActionButtons, {
              t,
              actions,
              busy: props.busy,
              onAction: (endpoint) => props.onAction(requirement, endpoint),
            })
          : null,
        props.actionMessage
          ? h('div', { className: 'flb-card-action-message' }, props.actionMessage)
          : null,
        open ? h(RequirementDetail, props) : null,
      )
    }

    function changeList(t, label, ids) {
      if (!Array.isArray(ids) || ids.length === 0) return null
      return h(
        'div',
        { key: label },
        h('span', { className: 'flb-label' }, `${label}：`),
        ids.join('、'),
      )
    }

    function specChangeView(t, changes, hasHistory) {
      if (!changes) return null
      const rows = [
        changeList(t, t('detail.specAdded'), changes.addedPoints),
        changeList(t, t('detail.specChanged'), changes.changedPoints),
        changeList(t, t('detail.specRemoved'), changes.removedPoints),
        changeList(t, t('detail.specResolved'), changes.resolvedClarifications),
        changeList(t, t('detail.specOpen'), changes.remainingClarifications),
        changeList(t, t('detail.specNewQuestions'), changes.newClarifications),
      ].filter(Boolean)
      if (rows.length === 0) {
        return hasHistory ? h('div', { className: 'flb-muted' }, t('detail.specNoChanges')) : null
      }
      return h('div', { className: 'flb-subsection', key: 'changes' }, ...rows)
    }

    function clarificationHistoryView(t, history) {
      const questions = history && Array.isArray(history.questions) ? history.questions : []
      const answers = history && Array.isArray(history.answers) ? history.answers : []
      if (questions.length === 0) return null
      const answersFor = (question) =>
        answers.filter((answer) => answer.questionId === question.questionId)
      return h(
        'details',
        { className: 'flb-details', key: 'clarification-history' },
        h('summary', null, t('detail.specHistory')),
        ...questions.map((question) => {
          const questionAnswers = answersFor(question)
          return h(
            'div',
            { className: 'flb-version', key: question.questionId },
            h(
              'div',
              { className: 'flb-card-meta' },
              `${question.questionId} · ${question.status === 'resolved' ? t('detail.specResolved') : t('detail.specOpen')}`,
            ),
            h('div', null, question.text),
            ...questionAnswers.map((answer) =>
              h(
                'div',
                { className: 'flb-muted', key: `answer-${answer.answerSeq}` },
                `${t('detail.answer')} ${answer.answerSeq}：${answer.answer}`,
              ),
            ),
            question.status === 'resolved' && question.resolution
              ? h('div', { className: 'flb-muted' }, question.resolution)
              : null,
          )
        }),
      )
    }

    function referenceView(t, analysis) {
      const items = Array.isArray(analysis.references) ? analysis.references : []
      return h(
        'div',
        { className: 'flb-subsection', key: 'references' },
        h('div', { className: 'flb-label' }, t('detail.specReferences')),
        items.length === 0
          ? h('div', { className: 'flb-muted' }, t('detail.specNoReferences'))
          : items.map((item) =>
              h(
                'div',
                { key: item.id },
                `${item.id} · ${item.kind} · ${item.locator}`,
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specRefVersion')}：${item.version} · ${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
                ),
                h('div', null, `${t('detail.specRefExcerpt')}：${item.excerpt}`),
              ),
            ),
      )
    }

    function uiMapView(t, analysis) {
      const items = Array.isArray(analysis.uiMap) ? analysis.uiMap : []
      return h(
        'div',
        { className: 'flb-subsection', key: 'ui-map' },
        h('div', { className: 'flb-label' }, t('detail.specUiMap')),
        items.length === 0
          ? h('div', { className: 'flb-muted' }, t('detail.specNoUiMap'))
          : items.map((item) =>
              h(
                'div',
                { key: item.id },
                `${item.id} · ${item.entry} → ${item.path}`,
                h('div', null, item.feedback),
                item.states && item.states.length > 0
                  ? h(
                      'div',
                      { className: 'flb-muted' },
                      `${t('detail.specUiStates')}：${item.states.join('、')}`,
                    )
                  : null,
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
                  item.prototypeRef
                    ? ` · ${t('detail.specUiPrototype')}：${item.prototypeRef}${item.prototypeVersion ? ` (${item.prototypeVersion})` : ''}`
                    : '',
                ),
              ),
            ),
      )
    }

    function sampleView(t, analysis) {
      const items = Array.isArray(analysis.samples) ? analysis.samples : []
      return h(
        'div',
        { className: 'flb-subsection', key: 'samples' },
        h('div', { className: 'flb-label' }, t('detail.specSamples')),
        items.length === 0
          ? h('div', { className: 'flb-muted' }, t('detail.specNoSamples'))
          : items.map((item) =>
              h(
                'div',
                { key: item.id },
                `${item.id} · ${item.kind === 'counter_example' ? t('detail.specSampleCounter') : t('detail.specSampleNormal')} · ${(item.acceptanceIds || []).join('、')}`,
                h('div', { className: 'flb-muted' }, `${t('detail.specSampleData')}：${item.data}`),
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specSamplePrecondition')}：${item.precondition}`,
                ),
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specSampleSteps')}：${(item.steps || []).join(' → ')}`,
                ),
                h('div', null, `${t('detail.specSampleExpected')}：${item.expected}`),
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specSampleObserve')}：${item.observeAt}`,
                ),
              ),
            ),
      )
    }

    function qualityView(t, analysis) {
      const items = Array.isArray(analysis.quality) ? analysis.quality : []
      return h(
        'div',
        { className: 'flb-subsection', key: 'quality' },
        h('div', { className: 'flb-label' }, t('detail.specQuality')),
        items.length === 0
          ? h('div', { className: 'flb-muted' }, t('detail.specNoQuality'))
          : items.map((item) =>
              h(
                'div',
                { key: item.id },
                `${item.id} · ${item.kind} · ${item.metric}`,
                h('div', null, `${t('detail.specQualityTarget')}：${item.target}`),
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specQualityMeasure')}：${item.measure}`,
                ),
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
                ),
              ),
            ),
      )
    }

    function dataView(t, analysis) {
      const items = Array.isArray(analysis.data) ? analysis.data : []
      return h(
        'div',
        { className: 'flb-subsection', key: 'data' },
        h('div', { className: 'flb-label' }, t('detail.specData')),
        items.length === 0
          ? h('div', { className: 'flb-muted' }, t('detail.specNoData'))
          : items.map((item) =>
              h(
                'div',
                { key: item.id },
                `${item.id} · ${item.entity}`,
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specDataFields')}：${(item.fields || []).map((field) => `${field.name}:${field.type}${field.constraints ? `(${field.constraints})` : ''}`).join('、')}`,
                ),
                item.retention
                  ? h('div', null, `${t('detail.specDataRetention')}：${item.retention}`)
                  : null,
                item.pii
                  ? h('div', { className: 'flb-block-warn' }, t('detail.specDataPii'))
                  : null,
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${t('detail.specRefMapped')}：${[...(item.pointIds || []), ...(item.acceptanceIds || [])].join('、')}`,
                ),
              ),
            ),
      )
    }

    function traceabilityView(t, rows) {
      const items = Array.isArray(rows) ? rows : []
      if (items.length === 0) return null
      return h(
        'div',
        { className: 'flb-subsection', key: 'traceability' },
        h('div', { className: 'flb-label' }, t('detail.specTraceability')),
        ...items.map((row) =>
          h(
            'div',
            { key: row.pointId, className: 'flb-muted' },
            `${row.pointId} · ${t('detail.specTraceAcceptance')}：${(row.acceptanceIds || []).join('、') || '—'} · ${t('detail.specTraceSamples')}：${(row.sampleIds || []).join('、') || '—'} · ${t('detail.specTraceTasks')}：${(row.taskIds || []).join('、') || '—'} · ${t('detail.specTraceEvidence')}：${[...(row.referenceIds || []), ...(row.uiIds || []), ...(row.qualityIds || []), ...(row.dataIds || [])].join('、') || '—'}`,
            row.uncoveredAcceptance && row.uncoveredAcceptance.length > 0
              ? ` · ${t('detail.specTraceUncovered')}：${row.uncoveredAcceptance.join('、')}`
              : null,
          ),
        ),
      )
    }

    function discoveryView(t, analysis) {
      const opportunities = Array.isArray(analysis.opportunities) ? analysis.opportunities : []
      const solutions = Array.isArray(analysis.solutions) ? analysis.solutions : []
      return h(
        'div',
        { className: 'flb-subsection', key: 'discovery' },
        h('div', { className: 'flb-label' }, t('detail.specDiscovery')),
        opportunities.length === 0
          ? h('div', { className: 'flb-muted' }, t('detail.specNoDiscovery'))
          : opportunities.map((item) =>
              h(
                'div',
                { key: item.id },
                `${item.id} · ${t('detail.specOpportunity')} · ${item.statement}`,
                h(
                  'div',
                  { className: 'flb-muted' },
                  `${item.kind} · ${item.status}${item.outcome ? ` · ${item.outcome}` : ''}`,
                ),
                item.evidence
                  ? h(
                      'div',
                      { className: 'flb-muted' },
                      `${t('detail.specSource')}：${item.evidence}`,
                    )
                  : null,
                ...solutions
                  .filter((solution) => solution.opportunityId === item.id)
                  .map((solution) =>
                    h(
                      'div',
                      { key: solution.id },
                      `${solution.id} · ${t('detail.specSolution')} · ${solution.summary}${solution.chosen ? ` · ${t('detail.specSolutionChosen')}` : ''}`,
                      h(
                        'div',
                        { className: 'flb-muted' },
                        `${t('detail.specSolutionTradeoffs')}：${solution.tradeoffs}`,
                      ),
                      solution.rationale
                        ? h(
                            'div',
                            { className: 'flb-muted' },
                            `${t('detail.specSolutionRationale')}：${solution.rationale}`,
                          )
                        : null,
                    ),
                  ),
              ),
            ),
      )
    }

    function reviewView(t, reviews) {
      const items = Array.isArray(reviews) ? reviews : []
      const latest = items[items.length - 1]
      return h(
        'div',
        { className: 'flb-subsection', key: 'reviews' },
        h('div', { className: 'flb-label' }, t('detail.specReviews')),
        !latest
          ? h('div', { className: 'flb-muted' }, t('detail.specNoReviews'))
          : h(
              'div',
              null,
              h(
                'div',
                null,
                `v${latest.reviewVersion} · ${latest.verdict === 'pass' ? t('detail.specReviewPass') : t('detail.specReviewFail')} · ${latest.summary}`,
              ),
              ...(latest.checks || [])
                .filter((check) => check.status !== 'pass')
                .map((check) =>
                  h(
                    'div',
                    { key: check.check, className: 'flb-muted' },
                    `${t('detail.specReviewCheck')} ${check.check} · ${check.status}：${check.detail}`,
                  ),
                ),
            ),
      )
    }

    function pointView(t, point, acceptance) {
      const items = acceptance.filter(
        (item) => Array.isArray(item.pointIds) && item.pointIds.includes(point.id),
      )
      const exceptionText =
        point.exceptions && point.exceptions.status === 'assessed'
          ? arrayOf(point.exceptions.items).join('；') || '—'
          : point.exceptions
            ? `${t(`spec.exceptions.${point.exceptions.status}`)}：${point.exceptions.reason || '—'}`
            : '—'
      return h(
        'div',
        { className: 'flb-subsection', key: point.id },
        h('div', { className: 'flb-label' }, `${point.id} · ${t(`spec.basis.${point.basis}`)}`),
        h('div', { className: 'flb-muted' }, `${t('detail.specSource')}：${point.source}`),
        h('div', null, `${t('detail.specPoint')}：${point.actor}`),
        h('div', null, `${t('detail.specTrigger')}：${point.trigger}`),
        h('div', null, `${t('detail.specBehavior')}：${point.behavior}`),
        arrayOf(point.rules).length > 0
          ? h('div', null, `${t('detail.rules')}：${arrayOf(point.rules).join('；')}`)
          : null,
        h('div', null, `${t('detail.specExceptions')}：${exceptionText}`),
        h(
          'div',
          { className: 'flb-muted' },
          ...items.map((item) =>
            h(
              'div',
              { key: item.id },
              `${item.id}：${t('detail.specGiven')} ${item.given}；${t('detail.specWhen')} ${item.when}；${t('detail.specThen')} ${item.then}`,
            ),
          ),
        ),
      )
    }

    function requirementSpecSection(t, data, analysis) {
      const points =
        analysis && Array.isArray(analysis.businessPoints) ? analysis.businessPoints : []
      if (points.length === 0) return null
      const acceptance = Array.isArray(analysis.acceptanceItems) ? analysis.acceptanceItems : []
      const assumptions = Array.isArray(analysis.assumptions) ? analysis.assumptions : []
      const history = Array.isArray(data.analysisHistory) ? data.analysisHistory : []
      const children = [
        h(Kv, { key: 'goal', label: t('detail.goal') }, analysis.goal),
        h('div', { className: 'flb-label', key: 'scope-label' }, t('detail.specScope')),
        analysis.scope && analysis.scope.length > 0
          ? h('div', { key: 'in-scope' }, `${t('detail.scope')}：${analysis.scope.join('；')}`)
          : null,
        h(
          'div',
          { key: 'scope' },
          analysis.nonGoals && analysis.nonGoals.length > 0
            ? `${t('detail.nonGoals')}：${analysis.nonGoals.join('；')}`
            : '—',
        ),
        analysis.problem
          ? h(
              'div',
              { key: 'problem' },
              h('div', null, `${t('detail.problemPhenomenon')}：${analysis.problem.phenomenon}`),
              analysis.problem.impact
                ? h('div', null, `${t('detail.problemImpact')}：${analysis.problem.impact}`)
                : null,
              analysis.problem.repro
                ? h('div', null, `${t('detail.problemRepro')}：${analysis.problem.repro}`)
                : null,
              h('div', null, `${t('detail.problemFix')}：${analysis.problem.fixCriteria}`),
              analysis.problem.observation
                ? h(
                    'div',
                    null,
                    `${t('detail.problemObservation')}：${analysis.problem.observation}`,
                  )
                : null,
            )
          : null,
        analysis.prototype
          ? h(
              'div',
              { key: 'prototype' },
              h(
                'div',
                null,
                `${t('detail.prototypeStatus')}：${
                  analysis.prototype.status === 'pending'
                    ? t('detail.prototypePending')
                    : analysis.prototype.status === 'executed'
                      ? t('detail.prototypeExecuted')
                      : t('detail.prototypeNotApplicable')
                }`,
              ),
              analysis.prototype.locator
                ? h('div', null, `${t('detail.prototypeLocator')}：${analysis.prototype.locator}`)
                : null,
              analysis.prototype.observed
                ? h('div', null, `${t('detail.prototypeObserved')}：${analysis.prototype.observed}`)
                : null,
            )
          : null,
        analysis.conflicts && analysis.conflicts.length > 0
          ? h(
              'div',
              { className: 'flb-block-warn', key: 'conflicts' },
              h('div', { className: 'flb-label' }, t('detail.specConflicts')),
              ...analysis.conflicts.map((conflict) =>
                h(
                  'div',
                  { key: `${conflict.existingReqId}-${conflict.conflict}` },
                  `${conflict.existingReqId}：${conflict.commitment} ↔ ${conflict.conflict}`,
                  h(
                    'div',
                    { className: 'flb-muted' },
                    `${t('detail.specOptions')}：${(conflict.options || []).join(' / ')}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-muted' },
                    `${t('detail.specDecision')}：${conflict.decisionNeeded}`,
                  ),
                ),
              ),
            )
          : null,
        analysis.clarifications && analysis.clarifications.length > 0
          ? h(
              'div',
              { className: 'flb-block-warn', key: 'open' },
              h('div', { className: 'flb-label' }, t('detail.specOpen')),
              h(BulletList, { items: analysis.clarifications }),
            )
          : null,
        h('div', { className: 'flb-label', key: 'points-label' }, t('detail.specPoints')),
        ...points.map((point) => pointView(t, point, acceptance)),
        referenceView(t, analysis),
        traceabilityView(t, data.traceability),
        discoveryView(t, analysis),
        reviewView(t, data.reviews),
        discoveryView(t, analysis),
        traceabilityView(t, data.traceability),
        referenceView(t, analysis),
        uiMapView(t, analysis),
        qualityView(t, analysis),
        dataView(t, analysis),
        sampleView(t, analysis),
        Array.isArray(data.stageGaps) && data.stageGaps.length > 0
          ? h(
              'div',
              { className: 'flb-block-warn', key: 'gaps' },
              h('div', { className: 'flb-label' }, t('detail.specGaps')),
              h(BulletList, { items: data.stageGaps.map((gap) => gap.detail) }),
            )
          : null,
        assumptions.length > 0
          ? h(
              'div',
              { className: 'flb-subsection', key: 'assumptions' },
              h('div', { className: 'flb-label' }, t('detail.specAssumptions')),
              ...assumptions.map((item) =>
                h(
                  'div',
                  { key: item.id },
                  `${item.id} · ${item.basis} · ${item.statement} · ${item.impact} · ${item.needsConfirmation ? t('detail.specNeedsConfirm') : t('detail.specWorkingAssumption')}`,
                  item.category
                    ? h(
                        'div',
                        { className: 'flb-muted' },
                        `${t('detail.specAssumptionCategory')}：${item.category}`,
                      )
                    : null,
                  item.testMethod
                    ? h(
                        'div',
                        { className: 'flb-muted' },
                        `${t('detail.specAssumptionTest')}：${item.testMethod}；${t('detail.specAssumptionThreshold')}：${item.successThreshold}`,
                      )
                    : null,
                  (() => {
                    const result = (data.assumptionResults || []).find(
                      (entry) =>
                        entry.assumptionId === item.id &&
                        entry.analysisVersion === analysis.analysisVersion,
                    )
                    return result
                      ? h(
                          'div',
                          { className: 'flb-muted' },
                          `${t('detail.specAssumptionStatus')}：${result.status} · ${t('detail.specAssumptionEvidence')}：${result.evidence}`,
                        )
                      : null
                  })(),
                ),
              ),
            )
          : null,
        h('div', { className: 'flb-label', key: 'changes-label' }, t('detail.specChanges')),
        data.changeImpact
          ? h(
              'div',
              { className: 'flb-muted', key: 'change-impact' },
              `${t('detail.specChangeImpact')}：${
                data.changeImpact.kind === 'none'
                  ? t('detail.specChangeNone')
                  : `${t('detail.specChangeInvalid')}（${(data.changeImpact.changed || []).join('、')}）`
              }`,
            )
          : null,
        data.specCheck
          ? h(
              'div',
              { className: 'flb-muted', key: 'spec-check' },
              `${t('detail.specCheck')}：${data.specCheck.findings.length === 0 ? t('detail.specCheckPass') : data.specCheck.findings.join('；')} · ${data.specCheck.checkedAt}`,
            )
          : null,
        ...(data.changeImpactHistory || [])
          .slice(-1)
          .map((impact) =>
            h(
              'div',
              { className: 'flb-muted', key: `impact-${impact.toAnalysisVersion}` },
              `${t('detail.specImpactHistory')}：v${impact.fromAnalysisVersion}→v${impact.toAnalysisVersion} · ${impact.kind === 'none' ? t('detail.specChangeNone') : t('detail.specChangeInvalid')}（${(impact.changedGroups || []).join('、')}）`,
            ),
          ),
        specChangeView(t, data.specChanges, history.length > 1),
        clarificationHistoryView(t, data.clarificationHistory),
        history.length > 1
          ? h(
              'details',
              { className: 'flb-details', key: 'analysis-history' },
              h('summary', null, `${t('detail.specHistory')}（${history.length}）`),
              ...history.map((item) =>
                h(
                  'div',
                  { className: 'flb-version', key: item.analysisVersion },
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `v${item.analysisVersion} · ${t('detail.specAnalysisRecord')} · ${formatMoment(item.createdAt)}`,
                  ),
                  h('div', null, item.goal),
                  Array.isArray(item.businessPoints)
                    ? h(
                        'div',
                        { className: 'flb-muted' },
                        item.businessPoints.map((point) => point.id).join('、'),
                      )
                    : null,
                ),
              ),
            )
          : null,
      ].filter(Boolean)
      return Section({ title: t('detail.spec'), children })
    }

    function arrayOf(value) {
      return Array.isArray(value) ? value : []
    }

    function RequirementDetail(props) {
      const t = props.t
      const detail = props.detail

      if (detail.phase === 'loading') {
        return h(
          'div',
          { className: 'flb-detail' },
          h('div', { className: 'flb-empty' }, t('detail.loading')),
        )
      }
      if (detail.phase === 'error') {
        return h(
          'div',
          { className: 'flb-detail' },
          h(
            'div',
            { className: 'flb-error-inline', role: 'alert' },
            detail.error || t('detail.error'),
          ),
        )
      }
      if (detail.phase !== 'ready' || !detail.data) {
        return h(
          'div',
          { className: 'flb-detail' },
          h('div', { className: 'flb-empty' }, t('detail.loading')),
        )
      }

      const data = detail.data
      const analysis = data.analysis || null
      const plan = data.latestPlan || null
      const versions = Array.isArray(data.versions) ? data.versions : []
      const latestText = versions.length > 0 ? versions[versions.length - 1].text : ''
      const planTasks = plan && Array.isArray(plan.tasks) ? plan.tasks : []
      const boardTaskById = new Map((props.tasks || []).map((task) => [task.taskId, task]))
      const artifacts = Array.isArray(data.artifacts) ? data.artifacts : []
      const artifactByTask = new Map(artifacts.map((artifact) => [artifact.taskId, artifact]))
      const failures = Array.isArray(data.failureRoundDetails) ? data.failureRoundDetails : []
      const requests = Array.isArray(data.pendingRequests) ? data.pendingRequests : []
      const progress = data.progress || { total: 0, delivered: 0 }
      const acceptance = data.acceptanceRecord || {}
      const review = data.planReview || null
      const verification = data.verification || null
      const admission = data.admission && typeof data.admission === 'object' ? data.admission : null
      const commit = data.commit && typeof data.commit === 'object' ? data.commit : null
      const admissionDecision = admission
        ? `${admission.decision === 'admit' ? t('detail.decision.admit') : admission.decision === 'block' ? t('detail.decision.block') : '—'} (${admission.decision || '—'})`
        : '—'
      const sections = []

      sections.push(
        Section({
          title: t('detail.original'),
          children: [
            h(
              'div',
              { className: 'flb-card-meta', key: 'meta' },
              t('detail.currentVersion', { version: versions.length || 1 }),
              h('span', null, formatMoment(versions[versions.length - 1]?.createdAt)),
            ),
            h('pre', { className: 'flb-text-block', key: 'text' }, latestText || '—'),
            versions.length > 1
              ? h(
                  'details',
                  { className: 'flb-details', key: 'history' },
                  h('summary', null, t('detail.history', { count: versions.length - 1 })),
                  versions.map((version) =>
                    h(
                      'div',
                      { className: 'flb-version', key: version.version },
                      h(
                        'div',
                        { className: 'flb-card-meta' },
                        t('detail.versionMeta', {
                          version: version.version,
                          time: formatMoment(version.createdAt),
                          by: version.revisedBy || '—',
                        }),
                      ),
                      h('pre', { className: 'flb-text-block' }, version.text),
                    ),
                  ),
                )
              : null,
          ],
        }),
      )

      const specSection = requirementSpecSection(t, data, analysis)
      if (
        analysis &&
        data.analysisProgress &&
        analysis.requirementVersion !== data.analysisProgress.requirementVersion
      ) {
        sections.push(
          h(
            'p',
            { key: 'previous-spec', className: 'flb-muted' },
            t('analysis.progress.previousSpec', { version: analysis.requirementVersion }),
          ),
        )
      }
      if (specSection) sections.push(specSection)

      sections.push(
        Section({
          title:
            analysis && Array.isArray(analysis.businessPoints) && analysis.businessPoints.length > 0
              ? t('detail.specAnalysisRecord')
              : t('detail.analysis'),
          children: analysis
            ? [
                h(
                  Kv,
                  { key: 'input-kind', label: t('detail.analysisKind') },
                  t(`kind.${analysis.inputKind || 'requirement'}`),
                ),
                h(Kv, { key: 'goal', label: t('detail.goal') }, analysis.goal),
                h('div', { className: 'flb-label', key: 'scenarios' }, t('detail.scenarios')),
                h(BulletList, { key: 'scenario-list', items: analysis.scenarios }),
                analysis.businessRules && analysis.businessRules.length > 0
                  ? h(
                      'div',
                      { key: 'rules' },
                      h('div', { className: 'flb-label' }, t('detail.rules')),
                      h(BulletList, { items: analysis.businessRules }),
                    )
                  : null,
                analysis.exceptions && analysis.exceptions.length > 0
                  ? h(
                      'div',
                      { key: 'exceptions' },
                      h('div', { className: 'flb-label' }, t('detail.exceptions')),
                      h(BulletList, { items: analysis.exceptions }),
                    )
                  : null,
                analysis.nonGoals && analysis.nonGoals.length > 0
                  ? h(
                      'div',
                      { key: 'non-goals' },
                      h('div', { className: 'flb-label' }, t('detail.nonGoals')),
                      h(BulletList, { items: analysis.nonGoals }),
                    )
                  : null,
                h('div', { className: 'flb-label', key: 'acceptance' }, t('detail.acceptance')),
                h(BulletList, { key: 'acceptance-list', items: analysis.acceptanceCriteria }),
                analysis.clarifications.length > 0
                  ? h(
                      'div',
                      { className: 'flb-block-warn', key: 'clarifications' },
                      h('div', { className: 'flb-label' }, t('detail.clarifications')),
                      h(BulletList, { items: analysis.clarifications }),
                      h('div', { className: 'flb-muted' }, t('detail.clarificationHint')),
                    )
                  : null,
                analysis.model || analysis.promptVersion
                  ? h(
                      'div',
                      { className: 'flb-muted', key: 'meta' },
                      `${t('detail.analysisMeta')}：${analysis.model || '—'} · ${analysis.promptVersion || '—'}`,
                    )
                  : null,
                analysis.toolCalls && analysis.toolCalls.length > 0
                  ? h(
                      'div',
                      { className: 'flb-muted', key: 'tool-calls' },
                      `${t('detail.toolCalls')}：${analysis.toolCalls.join('、')}`,
                    )
                  : null,
              ]
            : [h('div', { className: 'flb-muted', key: 'none' }, t('detail.noAnalysis'))],
        }),
      )

      sections.push(
        Section({
          title: plan ? t('detail.plan', { plan: plan.planVersion }) : t('detail.planTasks'),
          children: plan
            ? [
                plan.technicalSolution
                  ? h(
                      'div',
                      { className: 'flb-subsection', key: 'solution' },
                      h('div', { className: 'flb-label' }, t('detail.technicalSolution')),
                      h('div', { className: 'flb-text' }, plan.technicalSolution.summary),
                      h('div', { className: 'flb-label' }, t('detail.approach')),
                      h(BulletList, { items: plan.technicalSolution.approach }),
                      plan.technicalSolution.risks.length > 0
                        ? h('div', { className: 'flb-label' }, t('detail.risks'))
                        : null,
                      plan.technicalSolution.risks.length > 0
                        ? h(BulletList, { items: plan.technicalSolution.risks })
                        : null,
                    )
                  : null,
                ...planTasks.map((task) => {
                  const boardTask = boardTaskById.get(task.taskId)
                  const state = boardTask
                    ? boardTask.state
                    : artifactByTask.has(task.taskId)
                      ? 'delivered'
                      : 'pending'
                  return h(
                    'div',
                    { className: 'flb-plan-task', key: task.taskId },
                    h(
                      'div',
                      { className: 'flb-plan-task-head' },
                      h(Chip, { tone: TASK_TONES[state] || 'idle' }, t(`task.${state}`)),
                      h('span', { className: 'flb-detail-code' }, task.taskId),
                      task.verification ? h(Chip, { tone: 'idle' }, t('task.verification')) : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'flb-link-button',
                          onClick: (event) => {
                            event.stopPropagation()
                            props.onOpenTask(
                              boardTask || {
                                reqId: data.reqId,
                                planVersion: plan.planVersion,
                                taskId: task.taskId,
                                goal: task.goal,
                              },
                            )
                          },
                        },
                        t('detail.openTask'),
                      ),
                    ),
                    h('div', { className: 'flb-text' }, task.goal),
                    h(
                      'div',
                      { className: 'flb-card-meta' },
                      `${t('detail.dependsOn')}: ${task.dependsOn.join('、') || '—'} · ${t(
                        'detail.files',
                      )}: ${task.files.join('、') || '—'}`,
                    ),
                    h(
                      'div',
                      { className: 'flb-muted' },
                      `${t('task.acceptance')}: ${task.acceptance}`,
                    ),
                  )
                }),
              ]
            : [h('div', { className: 'flb-muted', key: 'no-plan' }, t('detail.noPlanDetail'))],
        }),
      )

      const ratio = progress.total > 0 ? Math.round((progress.delivered / progress.total) * 100) : 0
      sections.push(
        Section({
          title: t('detail.verification'),
          children: [
            h('div', { className: 'flb-label', key: 'review-label' }, t('detail.planReview')),
            review
              ? h(
                  'div',
                  { className: 'flb-text', key: 'review-summary' },
                  `${t(`detail.verdict.${review.verdict}`)} · ${review.summary || '—'}`,
                )
              : h('div', { className: 'flb-muted', key: 'no-review' }, t('detail.noPlanReview')),
            review && Array.isArray(review.blocking) && review.blocking.length > 0
              ? h(
                  'div',
                  { className: 'flb-label', key: 'review-blocking-label' },
                  t('detail.blocking'),
                )
              : null,
            review && Array.isArray(review.blocking) && review.blocking.length > 0
              ? h(BulletList, { key: 'review-blocking', items: review.blocking })
              : null,
            h(
              'div',
              { className: 'flb-label', key: 'verification-label' },
              t('detail.verification'),
            ),
            verification
              ? h(
                  'div',
                  { className: 'flb-text', key: 'verification-summary' },
                  [
                    t(`detail.verdict.${verification.verdict}`),
                    verification.fresh
                      ? t('detail.verificationFresh')
                      : t('detail.verificationStale'),
                    verification.summary || '—',
                  ].join(' · '),
                )
              : h(
                  'div',
                  { className: 'flb-muted', key: 'no-verification' },
                  t('detail.noVerification'),
                ),
            verification && Array.isArray(verification.blocking) && verification.blocking.length > 0
              ? h(
                  'div',
                  { className: 'flb-label', key: 'verification-blocking-label' },
                  t('detail.blocking'),
                )
              : null,
            verification && Array.isArray(verification.blocking) && verification.blocking.length > 0
              ? h(BulletList, { key: 'verification-blocking', items: verification.blocking })
              : null,
            verification &&
            Array.isArray(verification.scenarios) &&
            verification.scenarios.length > 0
              ? h('div', { className: 'flb-label', key: 'scenarios-label' }, t('detail.scenarios'))
              : null,
            verification &&
            Array.isArray(verification.scenarios) &&
            verification.scenarios.length > 0
              ? h(
                  'div',
                  { key: 'scenarios' },
                  verification.scenarios.map((scenario) =>
                    h(
                      'div',
                      { className: 'flb-evidence', key: scenario.scenario },
                      h(
                        'div',
                        { className: 'flb-text' },
                        `${scenario.scenario} · ${scenario.status}`,
                      ),
                      scenario.evidence
                        ? h('div', { className: 'flb-card-meta' }, scenario.evidence)
                        : null,
                    ),
                  ),
                )
              : null,
          ],
        }),
      )
      sections.push(
        Section({
          title: t('detail.evidence'),
          children: [
            h(
              'div',
              {
                className: 'flb-evidence',
                key: 'admission-evidence',
                'data-evidence': 'admission',
              },
              h('div', { className: 'flb-label' }, t('detail.admission')),
              admission
                ? h(
                    'div',
                    { className: 'flb-evidence-fields' },
                    h(
                      Kv,
                      { label: t('detail.admissionDecision'), key: 'decision' },
                      admissionDecision,
                    ),
                    h(Kv, { label: t('detail.admissionCode'), key: 'code' }, admission.code || '—'),
                    h(
                      Kv,
                      { label: t('detail.admissionReason'), key: 'reason' },
                      admission.reason || '—',
                    ),
                    h(
                      Kv,
                      { label: t('detail.admissionAt'), key: 'at' },
                      formatMoment(admission.createdAt),
                    ),
                  )
                : h(
                    'div',
                    { className: 'flb-muted', 'data-evidence-empty': 'admission' },
                    t('detail.admissionEmpty'),
                  ),
            ),
            h(
              'div',
              { className: 'flb-evidence', key: 'commit-evidence', 'data-evidence': 'commit' },
              h('div', { className: 'flb-label' }, t('detail.commitEvidence')),
              commit
                ? h(
                    'div',
                    { className: 'flb-evidence-fields' },
                    h(
                      'div',
                      { className: 'flb-card-meta', key: 'sha' },
                      `${t('detail.commitSha')}: `,
                      h('span', { className: 'flb-detail-code' }, commit.commitSha || '—'),
                    ),
                    h(
                      'div',
                      { className: 'flb-card-meta', key: 'message' },
                      `${t('detail.commitMessage')}: ${commitMessageText(commit.commitMessage)}`,
                    ),
                    h(
                      'div',
                      { className: 'flb-card-meta', key: 'files' },
                      `${t('detail.commitFiles')}: ${
                        Array.isArray(commit.files) && commit.files.length > 0
                          ? commit.files.join('、')
                          : '—'
                      }`,
                    ),
                    h(
                      'div',
                      { className: 'flb-card-meta', key: 'at' },
                      `${t('detail.commitAt')}: ${formatMoment(commit.committedAt)}`,
                    ),
                  )
                : h(
                    'div',
                    { className: 'flb-muted', 'data-evidence-empty': 'commit' },
                    t('detail.commitEmpty'),
                  ),
            ),
          ],
        }),
      )
      sections.push(
        Section({
          title: t('detail.delivery'),
          children: [
            h(
              'div',
              { className: 'flb-progress', key: 'progress' },
              h('span', { style: { width: `${ratio}%` } }),
            ),
            h(
              'div',
              { className: 'flb-card-meta', key: 'progress-meta' },
              t('detail.progressNote', {
                delivered: progress.delivered,
                total: progress.total,
                failed: progress.failed || 0,
                running: progress.running || 0,
                awaitingInput: progress.awaitingInput || 0,
              }),
            ),
            h('div', { className: 'flb-label', key: 'artifacts-label' }, t('detail.artifacts')),
            artifacts.length === 0
              ? h('div', { className: 'flb-muted', key: 'no-artifacts' }, t('detail.noArtifacts'))
              : artifacts.map((artifact) =>
                  h(
                    'div',
                    { className: 'flb-evidence', key: artifact.taskId },
                    h(
                      'div',
                      { className: 'flb-text' },
                      t('detail.artifactTask', { taskId: artifact.taskId }),
                    ),
                    h(
                      'div',
                      { className: 'flb-card-meta' },
                      `${t('detail.candidate')}: ${shortSha(artifact.candidateSha256)} · ${t(
                        'detail.testEvidence',
                      )}: ${shortSha(artifact.testEvidenceSha256)} · ${t('detail.reviewEvidence')}: ${shortSha(
                        artifact.reviewSha256,
                      )}`,
                    ),
                    h(
                      'div',
                      { className: 'flb-card-meta' },
                      `${t('detail.authorization')}: ${artifact.authorizationSource || '—'} · ${t(
                        'detail.recordedAt',
                      )}: ${formatMoment(artifact.recordedAt)} · ${t('detail.baseline')}: ${shortSha(
                        artifact.baselineCommit,
                      )}`,
                    ),
                  ),
                ),
            acceptance.accepted_at
              ? h(
                  'div',
                  { className: 'flb-label', key: 'acceptance-label' },
                  t('detail.acceptanceRecord'),
                )
              : null,
            acceptance.accepted_at
              ? h(
                  'div',
                  { className: 'flb-text', key: 'accepted' },
                  t('detail.acceptedMeta', {
                    by: acceptance.accepted_by || '—',
                    time: formatMoment(acceptance.accepted_at),
                    source: acceptance.acceptance_source || '—',
                  }),
                )
              : null,
            data.candidate
              ? h(
                  'div',
                  { className: 'flb-evidence', key: 'candidate' },
                  h('div', { className: 'flb-text' }, t('detail.candidatePackage')),
                  h('div', { className: 'flb-card-meta' }, `SHA-256: ${data.candidate.sha256}`),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${data.candidate.tarball || '—'} · ${formatMoment(data.candidate.builtAt)}`,
                  ),
                )
              : null,
          ],
        }),
      )

      if (data.approval) {
        sections.push(
          Section({
            title: t('detail.approval'),
            children: [
              h(
                'div',
                { className: 'flb-text', key: 'approval' },
                t('detail.approvedBy', {
                  by: data.approval.approvedBy,
                  at: formatMoment(data.approval.approvedAt),
                  plan: data.approval.planVersion,
                }),
              ),
            ],
          }),
        )
      }

      if (failures.length > 0) {
        sections.push(
          Section({
            title: t('detail.failures'),
            children: failures.map((round) =>
              h(
                'div',
                { className: 'flb-list-item', key: round.roundId },
                h(
                  'div',
                  { className: 'flb-card-meta' },
                  `${round.stage} · ${formatMoment(round.occurredAt)}${round.taskId ? ` · ${round.taskId}` : ''}`,
                ),
                h('div', { className: 'flb-text' }, round.summary),
                round.taskId
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-link-button',
                        onClick: (event) => {
                          event.stopPropagation()
                          const boardTask = boardTaskById.get(round.taskId)
                          if (boardTask) props.onOpenTask(boardTask)
                        },
                      },
                      t('detail.openTask'),
                    )
                  : null,
              ),
            ),
          }),
        )
      }

      sections.push(
        Section({
          title: t('detail.requests'),
          children:
            requests.length === 0
              ? [h('div', { className: 'flb-muted', key: 'none' }, t('detail.noRequests'))]
              : requests.map((request) =>
                  h(
                    'div',
                    { className: 'flb-list-item', key: request.requestId },
                    h(
                      'div',
                      { className: 'flb-card-meta' },
                      `${request.action} · ${request.state} · ${formatMoment(request.createdAt)}`,
                    ),
                    h('div', { className: 'flb-text' }, request.detail || '—'),
                  ),
                ),
        }),
      )

      return h('div', { className: 'flb-detail' }, ...sections)
    }

    function TaskMeta(props) {
      const t = props.t
      const task = props.task
      return h(
        'div',
        { className: 'flb-task-meta' },
        h(Kv, { label: t('task.goalTitle') }, task.goal || '—'),
        h(Kv, { label: t('task.acceptance') }, task.acceptance || '—'),
        h(
          Kv,
          { label: t('task.dependsOn') },
          task.dependsOn && task.dependsOn.length ? task.dependsOn.join('、') : '—',
        ),
        h(
          Kv,
          { label: t('task.files') },
          task.files && task.files.length ? task.files.join('、') : '—',
        ),
        h(
          Kv,
          { label: t('task.testCommand') },
          task.testCommand && task.testCommand.length ? task.testCommand.join(' ') : '—',
        ),
        h(
          Kv,
          { label: t('task.verification') },
          task.verification ? t('common.yes') : t('common.no'),
        ),
      )
    }

    function TaskCard(props) {
      const t = props.t
      const task = props.task
      const failed = isFailureState(task.state)
      const advice =
        task.failureAdvice && Array.isArray(task.failureAdvice.actions) ? task.failureAdvice : null
      const key = `${task.reqId}:${task.planVersion}:${task.taskId}`
      const retry = props.retry && props.retry.key === key ? props.retry : null
      const stale =
        heartbeatStale(task.lastActivity) &&
        (task.state === 'running' || task.state === 'awaiting_input')
      return h(
        'article',
        { className: 'flb-card', key },
        h(
          'button',
          {
            type: 'button',
            className: 'flb-card-head flb-card-toggle',
            title: t('task.openDetail'),
            onClick: () => props.onOpen(task),
          },
          h(Chip, { tone: TASK_TONES[task.state] || 'idle' }, t(`task.${task.state}`)),
          h(
            'span',
            { className: 'flb-card-meta' },
            t('task.meta', { reqId: task.reqId, plan: task.planVersion }),
          ),
        ),
        h(
          'div',
          { className: 'flb-card-title', title: task.goal },
          t('task.goal', { taskId: task.taskId, goal: task.goal }),
        ),
        task.dependsOn && task.dependsOn.length > 0
          ? h(
              'div',
              { className: 'flb-card-meta' },
              `${t('task.dependsOn')}: ${task.dependsOn.join('、')}`,
            )
          : null,
        task.lastActivity
          ? h(
              'div',
              { className: 'flb-card-meta' },
              t('task.lastActivity', { time: formatTime(task.lastActivity) }),
              stale ? ` · ${t('task.heartbeatStale')}` : '',
            )
          : null,
        failed && task.failureReason
          ? h('div', { className: 'flb-card-failure' }, task.failureReason)
          : null,
        failed && advice && advice.actions.length > 0
          ? h(
              'div',
              { className: 'flb-card-advice' },
              `${t('task.solution')}：${advice.actions[0]}`,
            )
          : null,
        h(
          'div',
          { className: 'flb-card-actions' },
          h(
            'button',
            {
              type: 'button',
              className: 'flb-link-button',
              onClick: () => props.onOpenRequirement(task.reqId),
            },
            t('task.openRequirement'),
          ),
          failed && props.canRetry
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-card-action',
                  disabled: Boolean(retry && retry.busy),
                  title: t('task.retryHelp'),
                  onClick: (event) => {
                    event.stopPropagation()
                    props.onRetry(task)
                  },
                },
                retry && retry.busy ? t('task.retrying') : t('task.retry'),
              )
            : null,
        ),
        retry && retry.message
          ? h('div', { className: 'flb-card-action-message' }, retry.message)
          : null,
      )
    }

    function TaskDetailPanel(props) {
      const t = props.t
      const state = props.state
      const close = (event) => {
        event.stopPropagation()
        props.onClose()
      }
      return h(
        'div',
        { className: 'flb-task-overlay', role: 'presentation', onClick: props.onClose },
        h(
          'aside',
          {
            className: 'flb-task-panel',
            role: 'dialog',
            'aria-label': t('task.detail'),
            key: props.task
              ? `${props.task.reqId}:${props.task.planVersion}:${props.task.taskId}`
              : 'task',
            onClick: (event) => event.stopPropagation(),
          },
          h(
            'div',
            { className: 'flb-task-head' },
            h(
              'div',
              null,
              h('div', { className: 'flb-task-title' }, t('task.detail')),
              props.task
                ? h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${props.task.taskId} · ${props.task.reqId} · v${props.task.planVersion}`,
                  )
                : null,
            ),
            h(
              'button',
              { type: 'button', className: 'flb-task-close', onClick: close },
              t('task.close'),
            ),
          ),
          state.phase === 'loading'
            ? h('div', { className: 'flb-empty' }, t('page.loading'))
            : state.phase === 'error'
              ? h(
                  'div',
                  { className: 'flb-error-inline', role: 'alert' },
                  state.error || t('page.retry'),
                )
              : state.data
                ? h(TaskDetailBody, {
                    t,
                    data: state.data,
                    task: props.task,
                    retry: props.retry,
                    onRetry: props.onRetry,
                    onOpenRequirement: props.onOpenRequirement,
                  })
                : null,
        ),
      )
    }

    function TaskDetailBody(props) {
      const t = props.t
      const data = props.data
      const task = data.task || {}
      const run = data.run || null
      const activity = Array.isArray(data.activity) ? data.activity : []
      const advice = data.advice || null
      const rounds = Array.isArray(data.failureRounds) ? data.failureRounds : []
      const failed = run && isFailureState(run.state)
      const retry = props.retry || null
      const stale =
        run && (run.state === 'running' || data.waitingForInput) && heartbeatStale(run.updatedAt)
      const review = data.review || null
      const artifact = data.artifact || null
      const evidence = data.evidence || null
      const sections = []

      sections.push(
        h(
          'div',
          { className: 'flb-task-section', key: 'status' },
          h(
            'div',
            { className: 'flb-card-meta' },
            h(
              Chip,
              {
                tone:
                  TASK_TONES[
                    data.waitingForInput ? 'awaiting_input' : run ? run.state : 'pending'
                  ] || 'idle',
              },
              t(
                data.waitingForInput
                  ? 'task.awaiting_input'
                  : `task.${run ? run.state : 'pending'}`,
              ),
            ),
            h(
              'span',
              null,
              t('task.lastActivity', {
                time: run && run.updatedAt ? formatTime(run.updatedAt) : '—',
              }),
            ),
          ),
          data.waitingForInput ? h(Banner, { tone: 'warn' }, t('task.waitingInputBanner')) : null,
          data.requirement && data.requirement.stopRequested
            ? h(Banner, { tone: 'warn' }, t('task.stopBanner'))
            : null,
          stale ? h(Banner, { tone: 'warn' }, t('task.heartbeatStale')) : null,
          h('div', { className: 'flb-muted' }, t('task.heartbeatNote')),
        ),
      )

      sections.push(h(TaskMeta, { key: 'meta', t, task }))

      if (failed && run.reason) {
        sections.push(
          Section({
            title: t('task.failureReason'),
            children: [h('div', { className: 'flb-text', key: 'reason' }, run.reason)],
          }),
        )
      }
      if (advice) {
        sections.push(
          Section({
            title: t('task.solution'),
            children: [
              h('div', { className: 'flb-text', key: 'cause' }, advice.cause || ''),
              h(
                'ol',
                { className: 'flb-task-advice', key: 'actions' },
                (advice.actions || []).map((action, index) => h('li', { key: index }, action)),
              ),
              Array.isArray(advice.scope) && advice.scope.length > 0
                ? h(
                    'div',
                    { className: 'flb-muted', key: 'scope' },
                    `${t('task.files')}: ${advice.scope.join('、')}`,
                  )
                : null,
            ],
          }),
        )
      }
      if (rounds.length > 0) {
        sections.push(
          Section({
            title: t('task.failureRounds'),
            children: rounds.map((round) =>
              h(
                'div',
                { className: 'flb-list-item', key: round.roundId },
                h(
                  'div',
                  { className: 'flb-card-meta' },
                  `${round.stage} · ${formatMoment(round.occurredAt)}`,
                ),
                h('div', { className: 'flb-text' }, round.summary || ''),
              ),
            ),
          }),
        )
      }

      if (data.testLogTail) {
        sections.push(
          Section({
            title: t('task.testLog'),
            children: [
              h(
                'div',
                { className: 'flb-muted', key: 'meta' },
                t('task.testLogMeta', {
                  path: data.testLogPath || '—',
                  bytes: data.testLogBytes || 0,
                }),
              ),
              data.testLogTruncated
                ? h('div', { className: 'flb-muted', key: 'truncated' }, t('task.testLogTruncated'))
                : null,
              h('pre', { className: 'flb-task-log', key: 'log' }, data.testLogTail),
            ],
          }),
        )
      }

      sections.push(
        Section({
          title: t('task.review'),
          children: review
            ? [
                h(Kv, { key: 'verdict', label: t('task.reviewVerdict') }, review.verdict || '—'),
                h(Kv, { key: 'summary', label: t('task.reviewSummary') }, review.summary || '—'),
                h(
                  'div',
                  { className: 'flb-label', key: 'findings-label' },
                  t('task.reviewFindings'),
                ),
                h(BulletList, { key: 'findings', items: review.findings || [] }),
                h(
                  'div',
                  { className: 'flb-label', key: 'blocking-label' },
                  t('task.reviewBlocking'),
                ),
                h(BulletList, { key: 'blocking', items: review.blocking || [] }),
                h('div', { className: 'flb-muted', key: 'note' }, t('task.reviewNote')),
              ]
            : [h('div', { className: 'flb-muted', key: 'none' }, t('task.reviewNone'))],
        }),
      )

      sections.push(
        Section({
          title: t('task.evidence'),
          children: [
            artifact
              ? h(
                  'div',
                  { className: 'flb-evidence', key: 'artifact' },
                  h('div', { className: 'flb-label' }, t('task.artifact')),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${t('detail.candidate')}: ${artifact.candidateSha256}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${t('detail.testEvidence')}: ${artifact.testEvidenceSha256}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${t('detail.reviewEvidence')}: ${artifact.reviewSha256}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${t('detail.authorization')}: ${artifact.authorizationSource || '—'}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${t('detail.baseline')}: ${artifact.baselineCommit}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `${t('detail.recordedAt')}: ${formatMoment(artifact.recordedAt)}`,
                  ),
                )
              : h('div', { className: 'flb-muted', key: 'no-artifact' }, t('task.artifactMissing')),
            evidence
              ? h(
                  'div',
                  { className: 'flb-evidence', key: 'evidence' },
                  h('div', { className: 'flb-label' }, t('hint.paths')),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `workspace: ${evidence.workspacePath || '—'}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `candidate: ${evidence.candidatePath || '—'}`,
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `test log: ${evidence.testLogPath || '—'}`,
                  ),
                  h('div', { className: 'flb-card-meta' }, `review: ${evidence.reviewPath || '—'}`),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    `sessions: ${evidence.devSession || '—'} / ${evidence.reviewSession || '—'}`,
                  ),
                )
              : h('div', { className: 'flb-muted', key: 'no-evidence' }, t('task.evidenceMissing')),
          ],
        }),
      )

      sections.push(
        Section({
          title: t('task.activity'),
          children: [
            data.activityTruncated
              ? h(
                  'div',
                  { className: 'flb-muted', key: 'meta' },
                  t('task.activityMeta', {
                    shown: activity.length,
                    total: data.activityTotal || activity.length,
                  }),
                )
              : null,
            activity.length === 0
              ? h('div', { className: 'flb-muted', key: 'none' }, t('task.noActivity'))
              : h(
                  'div',
                  { className: 'flb-task-activity', key: 'list' },
                  activity.map((item, index) =>
                    h(
                      'div',
                      { className: 'flb-task-activity-item', key: `${item.type}:${index}` },
                      h(
                        'div',
                        { className: 'flb-task-activity-time' },
                        `${item.at ? formatMoment(item.at) : ''} · ${item.type}`,
                      ),
                      h('div', null, item.summary || ''),
                    ),
                  ),
                ),
          ],
        }),
      )

      sections.push(
        h(
          'div',
          { className: 'flb-task-actions', key: 'actions' },
          data.retry && data.retry.allowed && props.onRetry && props.task
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-card-action',
                  disabled: Boolean(retry && retry.busy),
                  title: t('task.retryHelp'),
                  onClick: () => props.onRetry(props.task),
                },
                retry && retry.busy ? t('task.retrying') : t('task.retry'),
              )
            : null,
          data.retry && !data.retry.allowed && data.retry.reason
            ? h(
                'span',
                { className: 'flb-muted' },
                t('task.retryNotAllowed', { reason: data.retry.reason }),
              )
            : null,
          props.onOpenRequirement && props.task
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-link-button',
                  onClick: () => props.onOpenRequirement(props.task.reqId),
                },
                t('task.openRequirement'),
              )
            : null,
          retry && retry.message ? h('span', { className: 'flb-muted' }, retry.message) : null,
        ),
      )

      return h('div', null, ...sections)
    }

    function IssueCard(props) {
      const t = props.t
      const issue = props.issue
      const target = () => props.onOpen(issue)
      return h(
        'article',
        { className: 'flb-card', key: issue.issueId, 'data-severity': issue.severity },
        h(
          'button',
          {
            type: 'button',
            className: 'flb-card-head flb-card-toggle',
            title: issue.taskId ? t('issue.openTask') : t('issue.openRequirement'),
            onClick: target,
          },
          h(
            Chip,
            { tone: ISSUE_TONES[issue.severity] || 'warn' },
            t(`issue.severity.${issue.severity}`),
          ),
          h(Chip, { tone: 'idle' }, t(`issue.${issue.kind}`)),
          h('span', { className: 'flb-card-meta' }, issue.reqId),
          issue.taskId
            ? h(
                'span',
                { className: 'flb-card-meta' },
                t('issue.taskMeta', { taskId: issue.taskId }),
              )
            : null,
        ),
        h('div', { className: 'flb-card-title', title: issue.title }, issue.title),
        issue.detail ? h('div', { className: 'flb-card-meta' }, issue.detail) : null,
        h(
          'div',
          { className: 'flb-card-actions' },
          h(
            'button',
            { type: 'button', className: 'flb-link-button', onClick: target },
            issue.taskId ? t('issue.openTask') : t('issue.openRequirement'),
          ),
        ),
      )
    }

    function Overview(props) {
      const t = props.t
      const { board, tasks, issues } = props
      const requirements = board.requirements || []
      const running = tasks.filter(
        (task) => task.state === 'running' || task.state === 'awaiting_input',
      )
      const attention = issues.slice(0, 4)
      const autonomy = board.autonomy || {
        requirements: { involvementRate: null, autonomousSuccessRate: null },
        ops: { involvementRate: null, autonomousSuccessRate: null },
      }
      const autonomyCells = [
        ['overview.autonomy.devInvolvement', autonomy.requirements.involvementRate],
        ['overview.autonomy.devSuccess', autonomy.requirements.autonomousSuccessRate],
        ['overview.autonomy.opsInvolvement', autonomy.ops.involvementRate],
        ['overview.autonomy.opsSuccess', autonomy.ops.autonomousSuccessRate],
      ]
      const counts = {
        approvals: issues.filter((issue) => issue.kind === 'approval').length,
        failures: issues.filter((issue) => issue.kind === 'failure_round').length,
        requestFailures: issues.filter((issue) => issue.kind === 'request').length,
        clarifications: issues.filter((issue) => issue.kind === 'clarification').length,
        running: running.length,
      }
      const next = []
      if (counts.approvals > 0)
        next.push({
          key: 'approvals',
          text: t('overview.next.approvals', { count: counts.approvals }),
          view: 'requirements',
        })
      if (counts.failures > 0)
        next.push({
          key: 'failures',
          text: t('overview.next.failures', { count: counts.failures }),
          view: 'tasks',
        })
      if (counts.requestFailures > 0)
        next.push({
          key: 'requestFailures',
          text: t('overview.next.requestFailures', { count: counts.requestFailures }),
          view: 'issues',
        })
      if (counts.clarifications > 0)
        next.push({
          key: 'clarifications',
          text: t('overview.next.clarifications', { count: counts.clarifications }),
          view: 'requirements',
        })
      if (counts.running > 0)
        next.push({
          key: 'running',
          text: t('overview.next.running', { count: counts.running }),
          view: 'tasks',
        })
      if (next.length === 0) {
        next.push({
          key: 'none',
          text: requirements.length === 0 ? t('overview.next.submit') : t('overview.next.none'),
          view: requirements.length === 0 ? 'requirements' : 'tasks',
        })
      }

      return h(
        'div',
        { className: 'flb-overview' },
        h(
          'div',
          { className: 'flb-stat-grid' },
          h(
            'div',
            { className: 'flb-stat' },
            h('span', { className: 'flb-stat-value' }, String(board.summary.requirements)),
            h('span', { className: 'flb-stat-label' }, t('overview.stat.requirements')),
          ),
          h(
            'div',
            { className: 'flb-stat' },
            h('span', { className: 'flb-stat-value' }, String(board.summary.active)),
            h('span', { className: 'flb-stat-label' }, t('overview.stat.active')),
          ),
          h(
            'div',
            { className: 'flb-stat' },
            h('span', { className: 'flb-stat-value' }, String(board.summary.tasks)),
            h('span', { className: 'flb-stat-label' }, t('overview.stat.tasks')),
          ),
          h(
            'div',
            { className: 'flb-stat' },
            h('span', { className: 'flb-stat-value' }, String(board.summary.delivered)),
            h('span', { className: 'flb-stat-label' }, t('overview.stat.delivered')),
          ),
          h(
            'div',
            { className: 'flb-stat' },
            h('span', { className: 'flb-stat-value' }, String(board.summary.issues)),
            h('span', { className: 'flb-stat-label' }, t('overview.stat.issues')),
          ),
          h(
            'div',
            {
              className: 'flb-stat',
              'data-tone': board.summary.blocking > 0 ? 'error' : undefined,
            },
            h('span', { className: 'flb-stat-value' }, String(board.summary.blocking)),
            h('span', { className: 'flb-stat-label' }, t('overview.stat.blocking')),
          ),
        ),
        h(
          'section',
          { className: 'flb-panel' },
          h('div', { className: 'flb-panel-title' }, t('overview.autonomyTitle')),
          h(
            'div',
            { className: 'flb-autonomy-grid' },
            autonomyCells.map(([label, sample]) =>
              h(
                'div',
                { className: 'flb-autonomy-cell', key: label },
                h(
                  'span',
                  { className: 'flb-stat-value' },
                  sample && sample.rate !== null
                    ? `${Math.round(sample.rate * 100)}%`
                    : t('overview.autonomy.noSample'),
                ),
                h('span', { className: 'flb-stat-label' }, t(label)),
                h(
                  'span',
                  { className: 'flb-card-meta' },
                  sample
                    ? t('overview.autonomy.sample', {
                        numerator: sample.numerator,
                        denominator: sample.denominator,
                      })
                    : '',
                ),
              ),
            ),
          ),
          h('div', { className: 'flb-muted' }, t('overview.autonomyHint')),
        ),
        h(
          'div',
          { className: 'flb-overview-grid' },
          h(
            'section',
            { className: 'flb-panel' },
            h('div', { className: 'flb-panel-title' }, t('overview.runningTitle')),
            running.length === 0
              ? h('div', { className: 'flb-muted' }, t('overview.runningEmpty'))
              : running.map((task) =>
                  h(
                    'div',
                    { className: 'flb-list-item', key: `${task.reqId}:${task.taskId}` },
                    h(
                      'div',
                      { className: 'flb-list-head' },
                      h(Chip, { tone: TASK_TONES[task.state] || 'idle' }, t(`task.${task.state}`)),
                      h('span', { className: 'flb-detail-code' }, task.taskId),
                      h('span', { className: 'flb-card-meta' }, task.reqId),
                    ),
                    h('div', { className: 'flb-text' }, task.goal),
                    h(
                      'div',
                      { className: 'flb-card-meta' },
                      t('task.lastActivity', {
                        time: task.lastActivity ? formatTime(task.lastActivity) : '—',
                      }),
                      heartbeatStale(task.lastActivity) ? ` · ${t('task.heartbeatStale')}` : '',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-link-button',
                        onClick: () => props.onOpenTask(task),
                      },
                      t('task.openDetail'),
                    ),
                  ),
                ),
            h('div', { className: 'flb-muted' }, t('overview.boundaryHeartbeat')),
          ),
          h(
            'section',
            { className: 'flb-panel' },
            h('div', { className: 'flb-panel-title' }, t('overview.attentionTitle')),
            attention.length === 0
              ? h('div', { className: 'flb-muted' }, t('overview.attentionEmpty'))
              : attention.map((issue) =>
                  h(
                    'div',
                    { className: 'flb-list-item', key: issue.issueId },
                    h(
                      'div',
                      { className: 'flb-list-head' },
                      h(
                        Chip,
                        { tone: ISSUE_TONES[issue.severity] || 'warn' },
                        t(`issue.severity.${issue.severity}`),
                      ),
                      h(Chip, { tone: 'idle' }, t(`issue.${issue.kind}`)),
                      h('span', { className: 'flb-card-meta' }, issue.reqId),
                    ),
                    h('div', { className: 'flb-text' }, issue.title),
                    issue.detail ? h('div', { className: 'flb-muted' }, issue.detail) : null,
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-link-button',
                        onClick: () => props.onOpenIssue(issue),
                      },
                      issue.taskId ? t('issue.openTask') : t('issue.openRequirement'),
                    ),
                  ),
                ),
            issues.length > attention.length
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => props.onNavigate('issues'),
                  },
                  t('overview.attentionMore', { count: issues.length }),
                )
              : null,
          ),
          h(
            'section',
            { className: 'flb-panel' },
            h('div', { className: 'flb-panel-title' }, t('overview.nextTitle')),
            next.map((item) =>
              h(
                'button',
                {
                  type: 'button',
                  className: 'flb-next-item',
                  key: item.key,
                  onClick: () => props.onNavigate(item.view),
                },
                item.text,
              ),
            ),
          ),
          h(
            'section',
            { className: 'flb-panel' },
            h('div', { className: 'flb-panel-title' }, t('overview.featuresTitle')),
            h(BulletList, {
              items: [
                t('overview.feature.nav'),
                t('overview.feature.search'),
                t('overview.feature.detail'),
                t('overview.feature.debug'),
                t('overview.feature.actions'),
              ],
            }),
            h('div', { className: 'flb-muted' }, t('overview.boundarySource')),
            h('div', { className: 'flb-muted' }, t('overview.boundaryStop')),
            h('div', { className: 'flb-muted' }, t('overview.boundaryAccept')),
            h('div', { className: 'flb-muted' }, t('overview.boundaryClarification')),
            h('div', { className: 'flb-muted' }, t('overview.boundaryGrant')),
            h('div', { className: 'flb-muted' }, searchScopeText(t)),
          ),
        ),
      )
    }

    const BOARD_CSS = `
${ANALYSIS_PROGRESS_CSS}
.flb-root{box-sizing:border-box;min-height:100%;display:flex;flex-direction:column;overflow:visible;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:13px;line-height:20px}
.flb-head{position:sticky;top:0;z-index:3;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 16px 0;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.flb-head-main{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;min-width:0}
.flb-title{font-size:15px;font-weight:600}
.flb-sub{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-head-tools{display:flex;align-items:center;gap:8px;margin-left:auto}
.flb-search{position:relative;display:flex;align-items:center;min-width:220px;max-width:360px;flex:1}
.flb-search input{box-sizing:border-box;width:100%;height:28px;padding:0 26px 0 26px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px}
.flb-search input:focus{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.flb-search-icon{position:absolute;left:8px;color:var(--dsw-alias-label-secondary);font-size:14px;pointer-events:none}
.flb-search-clear{position:absolute;right:4px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:16px;cursor:pointer;padding:2px 5px;line-height:16px}
.flb-refresh{box-sizing:border-box;height:28px;padding:0 10px;border-radius:6px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer;white-space:nowrap}
.flb-refresh:hover{background:var(--dsw-alias-bg-layer-2)}
.flb-refresh:disabled{opacity:.6;cursor:default}
.flb-tabs{display:flex;align-items:stretch;gap:2px;width:100%;overflow-x:auto;margin-top:2px}
.flb-tab{display:inline-flex;align-items:center;gap:6px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:7px 10px;cursor:pointer;white-space:nowrap}
.flb-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}
.flb-tab[aria-selected=true]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.flb-tab-count{font-size:10px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-radius:999px;padding:0 6px;line-height:15px}
.flb-search-meta{width:100%;padding:6px 0 8px;font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;gap:8px;flex-wrap:wrap;align-items:baseline}
.flb-body{box-sizing:border-box;flex:1;min-height:0;overflow:visible;padding:12px 16px 0}
.flb-toolbar{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:10px}
.flb-filter{border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;padding:1px 9px;font:inherit;font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);cursor:pointer}
.flb-filter[aria-pressed=true]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.flb-col-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px;align-items:start}
.flb-card{box-sizing:border-box;display:flex;flex-direction:column;gap:5px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.flb-card[data-open=true]{border-color:var(--dsw-alias-brand-primary);grid-column:1/-1}
.flb-card[data-severity=blocking]{border-color:var(--dsw-alias-state-error-primary)}
.flb-card-head{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.flb-card-toggle{width:100%;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;border-radius:4px}
.flb-card-toggle:hover{background:var(--dsw-alias-bg-layer-2)}
.flb-card-toggle:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-chevron{margin-left:auto;color:var(--dsw-alias-label-secondary);font-size:11px}
.flb-card-title{color:var(--dsw-alias-label-primary);font-size:13px;line-height:19px;overflow-wrap:anywhere}
.flb-card-meta{display:flex;flex-wrap:wrap;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-card-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:4px}
.flb-card-action{padding:2px 8px;border:.5px solid var(--dsw-alias-state-business-primary);border-radius:5px;background:transparent;color:var(--dsw-alias-state-business-primary);font-size:11px;cursor:pointer}
.flb-card-action[data-tone=danger]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.flb-card-action:disabled{opacity:.5;cursor:default}
.flb-card-action-message{margin-top:3px;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-card-running{margin-top:3px;font-size:11px;color:var(--dsw-alias-state-warning-primary);overflow-wrap:anywhere}
.flb-card-failure{margin-top:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.flb-card-advice{margin-top:2px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-link-button{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;cursor:pointer;padding:2px 0;text-align:left}
.flb-link-button:hover{text-decoration:underline}
.flb-muted{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-empty{padding:10px 12px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:7px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.flb-empty-large{display:flex;flex-direction:column;gap:8px;align-items:flex-start;padding:22px;margin-top:12px}
.flb-error{margin-bottom:12px;padding:8px 10px;border:.5px solid var(--dsw-alias-state-error-primary);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary);font-size:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flb-error-inline{padding:6px 8px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-error-primary);font-size:12px}
.flb-overview{display:flex;flex-direction:column;gap:12px}
.flb-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:8px}
.flb-stat{display:flex;flex-direction:column;gap:2px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1)}
.flb-stat[data-tone=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-stat-value{font-size:19px;font-weight:600;line-height:24px}
.flb-stat-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-autonomy-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:8px}
.flb-autonomy-cell{display:flex;flex-direction:column;gap:2px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2)}
.flb-overview-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start}
.flb-panel{border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);padding:10px;min-width:0}
.flb-panel-title{font-size:12px;font-weight:600;margin-bottom:7px}
.flb-list-item{padding:7px 0;border-top:.5px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:4px}
.flb-list-item:first-of-type{border-top:0;padding-top:0}
.flb-list-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-next-item{display:block;width:100%;text-align:left;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:17px;padding:7px 9px;margin-top:6px;cursor:pointer}
.flb-next-item:hover{border-color:var(--dsw-alias-brand-primary)}
.flb-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:4px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.flb-chip[data-tone=success]{color:var(--dsw-alias-state-success-primary)}
.flb-chip[data-tone=error]{color:var(--dsw-alias-state-error-primary)}
.flb-chip[data-tone=warn]{color:var(--dsw-alias-state-warn-primary)}
.flb-chip[data-tone=brand]{color:var(--dsw-alias-brand-primary)}
.flb-progress{height:3px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-progress>span{display:block;height:100%;background:var(--dsw-alias-state-success-primary)}
.flb-detail{margin-top:8px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:12px}
.flb-section{display:flex;flex-direction:column;gap:5px;min-width:0}
.flb-section-title{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.04em}
.flb-subsection{display:flex;flex-direction:column;gap:4px;padding:7px 0;border-top:.5px dashed var(--dsw-alias-border-l1)}
.flb-label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);margin-top:4px}
.flb-text{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-text-block{margin:0;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;line-height:17px;background:var(--dsw-alias-bg-layer-2);padding:7px 8px;border-radius:5px}
.flb-bullets{margin:0;padding-left:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.flb-bullets li{margin:1px 0}
.flb-kv{display:grid;grid-template-columns:88px minmax(0,1fr);gap:7px;font-size:12px;line-height:18px}
.flb-kv-label{color:var(--dsw-alias-label-secondary)}
.flb-kv-value{overflow-wrap:anywhere}
.flb-evidence{border-left:2px solid var(--dsw-alias-border-l2);padding:2px 0 2px 8px;display:flex;flex-direction:column;gap:2px}
.flb-version{border-top:.5px dashed var(--dsw-alias-border-l1);padding-top:6px;margin-top:6px}
.flb-details{margin-top:5px}
.flb-details summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary);padding:3px 0}
.flb-plan-task{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:7px 8px;margin-top:6px;display:flex;flex-direction:column;gap:3px}
.flb-plan-task-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-block-warn{border-left:2px solid var(--dsw-alias-state-warning-primary);padding-left:8px}
.flb-banner{padding:8px 10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-banner[data-tone=warn]{border-color:var(--dsw-alias-state-warning-primary);color:var(--dsw-alias-state-warning-primary)}
.flb-banner[data-tone=error]{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.flb-task-meta{display:flex;flex-direction:column;gap:4px}
.flb-task-overlay{position:fixed;top:0;right:0;bottom:160px;left:0;z-index:200;background:rgba(0,0,0,.28);display:flex;justify-content:flex-end}
.flb-task-panel{width:min(820px,94vw);height:100%;overflow:auto;background:var(--dsw-alias-bg-layer-1);border-left:.5px solid var(--dsw-alias-border-l2);padding:14px;box-sizing:border-box}
.flb-task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;position:sticky;top:0;background:var(--dsw-alias-bg-layer-1);padding-bottom:8px;z-index:1}
.flb-task-title{font-size:14px;font-weight:600}
.flb-task-close{border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);padding:2px 8px;cursor:pointer}
.flb-task-section{margin-top:12px;display:flex;flex-direction:column;gap:5px}
.flb-task-label{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px}
.flb-task-text{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-task-advice{margin:0;padding-left:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.flb-task-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:14px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l1)}
.flb-task-activity{display:flex;flex-direction:column;gap:5px}
.flb-task-activity-item{border-left:2px solid var(--dsw-alias-border-l2);padding:2px 0 2px 8px;font-size:11px;line-height:16px}
.flb-task-activity-time{color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px}
.flb-task-log{margin:0;max-height:280px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:10px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--dsw-alias-bg-layer-2);padding:6px;border-radius:4px}
.flb-footer{margin-top:16px;font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;flex-wrap:wrap;align-items:center;gap:6px 12px}
.flb-build{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-bottom-spacer{height:24px;flex:none}
.flb-workbench[data-full=true]{grid-template-columns:minmax(0,1fr)}
.flb-workbench[data-full=true] .flb-main-pane{display:none}
.flb-workbench[data-full=true] .flb-side{grid-column:1/-1;max-height:none}
.flb-workbench{display:grid;grid-template-columns:minmax(0,1fr) minmax(340px,440px);gap:10px;align-items:start;margin-top:10px;min-width:0}
.flb-main-pane,.flb-side{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);min-width:0;max-height:calc(100vh - 420px);overflow:auto}
.flb-main-pane{padding:12px}
.flb-side{padding:10px}
.flb-wb-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px}
.flb-wb-title{font-size:12px;font-weight:600}
.flb-wb-sub{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-wb-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0}
.flb-wb-spacer{flex:1}
/* 需求树已由需求选择器替代；节点样式随组件移除。 */
.flb-hier-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap}
.flb-hier-title{font-size:15px;font-weight:600;line-height:22px;overflow-wrap:anywhere;margin:2px 0}
.flb-hier-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-hier-progress{margin:8px 0 3px}
.flb-hier-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px}
.flb-hier-tabs{display:flex;gap:4px;overflow-x:auto;border-bottom:.5px solid var(--dsw-alias-border-l1);margin:8px 0 9px}
.flb-hier-tab{border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:5px 7px;cursor:pointer;white-space:nowrap}
.flb-hier-tab[aria-selected=true]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.flb-hier-card{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-base);padding:8px 9px;margin-top:7px;min-width:0}
.flb-hier-card[data-selected=true]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}
.flb-hier-card-head{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.flb-hier-card-title{border:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:17px;text-align:left;padding:2px 0;cursor:pointer;overflow-wrap:anywhere}
.flb-hier-card-title:hover{color:var(--dsw-alias-brand-primary)}
.flb-hier-card-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);margin-top:3px}
.flb-hier-card-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:5px}
.flb-hier-issue{margin-top:5px;display:flex;align-items:flex-start;gap:4px;font-size:11px;line-height:16px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.flb-side-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);padding-bottom:6px}
.flb-side-close{border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:2px 6px;cursor:pointer}
.flb-side-tabs{display:flex;gap:2px;overflow-x:auto;border-bottom:.5px solid var(--dsw-alias-border-l1);margin-bottom:7px}
.flb-side-tab{border:0;border-bottom:2px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:5px;cursor:pointer;white-space:nowrap}
.flb-side-tab[aria-selected=true]{color:var(--dsw-alias-brand-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.flb-breadcrumb{display:flex;align-items:center;gap:3px;flex-wrap:wrap;font-size:10px;color:var(--dsw-alias-label-secondary);margin-bottom:3px}
.flb-breadcrumb button{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:10px;padding:0;cursor:pointer;overflow-wrap:anywhere}
.flb-relations{display:flex;flex-direction:column;gap:5px}
.flb-rel-node{display:block;width:100%;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;padding:6px 7px;cursor:pointer;min-width:0}
.flb-rel-node[data-current=true]{border-color:var(--dsw-alias-brand-primary)}
.flb-rel-node:hover{border-color:var(--dsw-alias-brand-primary)}
.flb-rel-edge{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:4px;align-items:stretch;margin:3px 0}
.flb-rel-arrow{align-self:center;color:var(--dsw-alias-label-secondary);font-size:14px}
.flb-rel-label{font-size:10px;color:var(--dsw-alias-label-secondary);margin:6px 0 2px}
.flb-exec{display:flex;flex-direction:column;gap:7px}
.flb-exec-toolbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 0;border-bottom:.5px solid var(--dsw-alias-border-l1)}
.flb-exec-identity{display:flex;flex-direction:column;gap:2px;font-size:10px;line-height:15px}
.flb-exec-identity .flb-kv{font-size:10px;line-height:15px}
.flb-exec-identity .flb-kv-value{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-exec-attempt{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 0}
.flb-exec-attempt select{box-sizing:border-box;max-width:100%;height:26px;border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;padding:0 5px}
.flb-exec-stages{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}
.flb-exec-stage{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-exec-stage-title{font-size:10px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.03em}
.flb-exec-stage-text{font-size:11px;line-height:16px;margin-top:2px;overflow-wrap:anywhere}
.flb-exec-timeline{display:flex;flex-direction:column;gap:5px;max-height:520px;overflow:auto;padding-right:2px}
.flb-exec-event{border-left:2px solid var(--dsw-alias-border-l2);padding:4px 0 4px 7px;min-width:0}
.flb-exec-event[data-kind=tool]{border-left-color:var(--dsw-alias-brand-primary)}
.flb-exec-event[data-kind=phase]{border-left-style:dashed}
.flb-exec-event-head{display:flex;align-items:baseline;justify-content:space-between;gap:6px;flex-wrap:wrap}
.flb-exec-event-title{font-size:11px;font-weight:600}
.flb-exec-event-time{font-size:10px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-exec-event-text{margin:3px 0 0;font-size:11px;line-height:17px;white-space:pre-wrap;overflow-wrap:anywhere;max-height:180px;overflow:auto}
.flb-exec-event details{margin-top:3px}
.flb-exec-event summary{cursor:pointer;font-size:10px;color:var(--dsw-alias-brand-primary);padding:2px 0}
.flb-exec-pre{margin:3px 0 0;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word;font:10px ui-monospace,SFMono-Regular,Menlo,monospace;line-height:15px;background:var(--dsw-alias-bg-layer-2);padding:5px;border-radius:4px}
.flb-exec-tool-status{font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-exec-tool-status[data-error=true]{color:var(--dsw-alias-state-error-primary)}
.flb-exec-notice{padding:5px 7px;border:.5px solid var(--dsw-alias-state-warning-primary);border-radius:5px;background:var(--dsw-alias-bg-layer-2);font-size:11px;color:var(--dsw-alias-state-warning-primary)}
.flb-exec-empty{padding:8px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-exec-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-copy{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:10px;cursor:pointer;padding:1px 0}
.flb-copy:hover{text-decoration:underline}
.flb-side-empty{padding:14px 8px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-mobile-back{display:none}
.flb-hidden{display:none!important}
@media (max-width:1180px){.flb-workbench{grid-template-columns:minmax(0,1fr)}.flb-side{grid-column:1/-1;max-height:none}}
@media (max-width:820px){
  .flb-workbench{display:block}
  .flb-main-pane,.flb-side{max-height:none;margin-bottom:8px}
  .flb-side{display:none}
  .flb-workbench[data-mobile-detail=true] .flb-main-pane{display:none}
  .flb-workbench[data-mobile-detail=true] .flb-side{display:block}
  .flb-mobile-back{display:inline-block}
  .flb-rel-edge{grid-template-columns:minmax(0,1fr)}
  .flb-rel-arrow{display:none}
  .flb-exec-stages{grid-template-columns:minmax(0,1fr)}
  .flb-exec-timeline{max-height:none}
  .flb-head-tools{width:100%}
  .flb-search{flex:1 1 140px;min-width:0}
  .flb-head-tools label.flb-muted{flex:none;white-space:nowrap;font-size:10px}
  .flb-side{scroll-margin-top:270px}
}
@media (max-width:900px){.flb-overview-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:760px){
  .flb-head{padding:10px 12px 0}
  .flb-head-main{width:100%}
  .flb-head-tools{width:100%;margin-left:0}
  .flb-search{max-width:none}
  .flb-body{box-sizing:border-box;padding:10px 12px 0}
  .flb-col-grid{grid-template-columns:minmax(0,1fr)}
  .flb-task-panel{width:100%;padding:12px}
  .flb-stat-grid{grid-template-columns:repeat(3,minmax(0,1fr))}
  .flb-kv{grid-template-columns:78px minmax(0,1fr)}
}
@media (max-width:480px){.flb-stat-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
`

    const OPS_CSS = `
.flb-ops-head{padding:2px 0 8px}
.flb-ops-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:8px;margin:6px 0 12px}
.flb-ops-stat{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;background:var(--dsw-alias-bg-layer-1)}
.flb-ops-stat-value{font-size:18px;font-weight:600;line-height:22px}
.flb-ops-stat-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-ops-monitor{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;margin:0 0 12px;background:var(--dsw-alias-bg-layer-1)}
.flb-ops-monitor[data-status=critical],.flb-ops-monitor[data-status=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-ops-monitor[data-status=degraded]{border-color:var(--dsw-alias-state-warn-primary)}
.flb-ops-monitor-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.flb-ops-monitor-metrics{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:6px;font-size:12px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-ops-monitor-summary{font-size:12px;margin-top:6px;overflow-wrap:anywhere}
.flb-ops-grid{display:grid;grid-template-columns:minmax(260px,360px) minmax(0,1fr);gap:12px;align-items:start}
.flb-ops-list{display:flex;flex-direction:column;gap:8px;max-height:70vh;overflow:auto;padding-right:2px}
.flb-ops-card{display:block;width:100%;text-align:left;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-layer-1);cursor:pointer;font:inherit;color:inherit}
.flb-ops-card[data-selected=true]{border-color:var(--dsw-alias-state-info-primary);box-shadow:0 0 0 1px var(--dsw-alias-state-info-primary) inset}
.flb-ops-card-head{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px}
.flb-ops-card-title{font-weight:600;margin-bottom:2px;overflow-wrap:anywhere}
.flb-ops-card-impact{font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-ops-card-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:4px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-ops-detail-pane{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:12px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.flb-ops-detail-head{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px}
.flb-ops-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.flb-ops-note{font-size:12px;color:var(--dsw-alias-label-secondary);margin-top:6px;overflow-wrap:anywhere}
.flb-ops-evidence{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-ops-obs{border-top:.5px solid var(--dsw-alias-border-l1);padding:6px 0;font-size:12px}
.flb-ops-obs:first-of-type{border-top:none}
@media (max-width:820px){.flb-ops-grid{grid-template-columns:minmax(0,1fr)}.flb-ops-list{max-height:40vh}}
`

    const PRODUCT_CSS = `
.flb-product-pane{min-width:0}
.flb-product-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:2px 0 10px}
.flb-product-head-text{min-width:0}
.flb-product-rebuild{display:flex;flex-direction:column;align-items:flex-end;gap:4px;flex-shrink:0}
.flb-product-rebuild-status{font-size:11px;color:var(--dsw-alias-label-secondary);max-width:320px;text-align:right;overflow-wrap:anywhere}
.flb-product-rebuild-process{margin-top:2px;font-size:11px;color:var(--dsw-alias-label-secondary);max-width:360px;text-align:right}
.flb-product-rebuild-process summary{cursor:pointer}
.flb-product-rebuild-batches{margin:4px 0 0;padding-left:16px;max-height:240px;overflow:auto;text-align:left}
.flb-product-rebuild-batches li{margin:2px 0;overflow-wrap:anywhere}
.flb-product-rebuild-batches li[data-status=failed]{color:var(--dsw-alias-state-error-primary)}
.flb-product-title{margin:0 0 4px;font-size:16px;font-weight:600}
.flb-product-list{display:flex;flex-direction:column;gap:8px}
.flb-product-card{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:10px;background:var(--dsw-alias-bg-layer-1)}
.flb-product-card-head{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.flb-product-badge{font-size:11px;line-height:18px;border:.5px solid var(--dsw-alias-border-l2);border-radius:999px;padding:0 8px;color:var(--dsw-alias-label-secondary)}
.flb-product-badge[data-status=confirmed]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.flb-product-badge[data-status=draft]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.flb-product-badge[data-status=superseded]{color:var(--dsw-alias-label-secondary);text-decoration:line-through}
.flb-product-id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px}
.flb-product-summary{margin-top:6px;font-size:13px;overflow-wrap:anywhere}
.flb-product-meta{font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:3px;overflow-wrap:anywhere}
.flb-product-warnings{font-size:12px;color:var(--dsw-alias-state-warn-primary);margin:0 0 8px;overflow-wrap:anywhere}
.flb-product-error{color:var(--dsw-alias-state-error-primary);font-size:13px}
.flb-product-actions{display:flex;align-items:center;gap:8px;margin-top:8px}
.flb-product-body{margin-top:8px;border-top:.5px solid var(--dsw-alias-border-l1);padding-top:8px}
.flb-product-body-text{margin:6px 0 0;max-height:360px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.55;background:var(--dsw-alias-bg-layer-2);border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:8px}
/* 需求库：左侧主题目录 + 右侧单栏阅读列表；窗口先给正文，再给来源与时间。 */
.flb-library{display:grid;grid-template-columns:200px minmax(0,1fr);gap:16px;align-items:start}
.flb-library-topics{display:flex;flex-direction:column;gap:2px;padding-right:12px;border-right:.5px solid var(--dsw-alias-border-l1);min-width:0}
.flb-library-topics-title{font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px}
.flb-library-topic{display:flex;align-items:center;justify-content:space-between;gap:6px;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;text-align:left;padding:4px 6px;border-radius:5px;cursor:pointer;min-width:0}
.flb-library-topic:hover{background:var(--dsw-alias-bg-layer-2)}
.flb-library-topic[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.flb-library-topic span{overflow-wrap:anywhere}
.flb-library-topic-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.flb-library-topic-list .flb-library-topic{width:100%}
.flb-library-topic-children{margin:2px 0 4px 12px;padding-left:8px;border-left:.5px solid var(--dsw-alias-border-l1)}
.flb-library-topic-name{display:flex;align-items:flex-start;gap:4px;min-width:0}
.flb-library-topic-caret{flex:none;color:var(--dsw-alias-label-secondary)}
.flb-library-topic:focus-visible,.flb-library-topic-select:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-library-topic-count{flex:none;font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-library-topic-select{display:none}
.flb-library-main{display:flex;flex-direction:column;gap:8px;min-width:0}
.flb-library[data-reading=true]{grid-template-columns:clamp(132px,16vw,190px) minmax(220px,1fr) minmax(300px,1.25fr)}
.flb-library-detail{min-width:0;overflow-wrap:anywhere;border-left:.5px solid var(--dsw-alias-border-l1);padding-left:16px}
.flb-library-pagination{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.flb-product-card[data-selected=true]{border-color:var(--dsw-alias-brand-primary)}
.flb-library :is(button,select):focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.flb-library-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.flb-library-search{flex:1 1 240px;min-width:0;max-width:none}
.flb-library-status{display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-library-status select,.flb-library-topic-select{box-sizing:border-box;height:26px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 6px}
.flb-product-card-title{border:0;background:transparent;color:inherit;font:inherit;font-size:14px;font-weight:600;text-align:left;padding:0;cursor:pointer;overflow-wrap:anywhere}
.flb-product-card-title:hover{color:var(--dsw-alias-brand-primary)}
.flb-product-summary{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;max-width:46em;line-height:20px}
.flb-product-window{display:flex;flex-direction:column;gap:6px;max-width:44em}
.flb-product-window .flb-product-body-text{max-height:none}
@media (max-width:819px){
  .flb-library{display:block}
  .flb-library[data-reading=true] :is(.flb-library-topics,.flb-library-main){display:none}
  .flb-library-detail{border:0;padding:0}
  .flb-library-topics{display:block;border-right:0;padding-right:0;margin-bottom:8px}
  .flb-library-topics-title,.flb-library-topic-list{display:none}
  .flb-library-topic-select{display:block;width:100%;margin-bottom:8px}
  .flb-library-search{flex:1 1 100%}
}
`

    const RELIABILITY_CSS = `
.flb-rel-pane{display:flex;flex-direction:column;gap:12px;max-height:none;overflow:visible}
.flb-rel-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}
.flb-rel-head-title{font-size:15px;font-weight:600}
.flb-rel-meta{font-size:11px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-rel-window-range{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-window{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.flb-rel-window-label{font-size:11px;color:var(--dsw-alias-label-secondary);margin-right:2px}
.flb-rel-window button{border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;padding:1px 9px;font:inherit;font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);cursor:pointer}
.flb-rel-window button[aria-pressed=true]{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.flb-rel-warnings{border:.5px solid var(--dsw-alias-state-warning-primary);border-radius:7px;padding:7px 10px;background:var(--dsw-alias-bg-layer-1);font-size:12px;color:var(--dsw-alias-state-warning-primary)}
.flb-rel-warnings ul{margin:3px 0 0;padding-left:18px}
.flb-rel-warnings li{overflow-wrap:anywhere}
.flb-rel-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
.flb-rel-kpi{border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;padding:8px 10px;background:var(--dsw-alias-bg-layer-1);min-width:0}
.flb-rel-kpi[data-tone=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-rel-kpi[data-tone=warn]{border-color:var(--dsw-alias-state-warning-primary)}
.flb-rel-kpi-value{font-size:18px;font-weight:600;line-height:23px;overflow-wrap:anywhere}
.flb-rel-kpi-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-kpi-note{font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-rel-section{border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1);padding:10px 11px;min-width:0}
.flb-rel-section-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;margin-bottom:8px}
.flb-rel-section-title{font-size:12px;font-weight:600}
.flb-rel-section-meta{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-rel-table{width:100%;border-collapse:collapse;font-size:11px;line-height:16px}
.flb-rel-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-secondary);border-bottom:.5px solid var(--dsw-alias-border-l2);padding:5px 6px;white-space:nowrap}
.flb-rel-table td{border-bottom:.5px solid var(--dsw-alias-border-l1);padding:5px 6px;vertical-align:top;overflow-wrap:anywhere}
.flb-rel-table tr:last-child td{border-bottom:0}
.flb-rel-table details summary{cursor:pointer;color:var(--dsw-alias-brand-primary);font-size:10px;white-space:nowrap}
.flb-rel-gate-detail{display:flex;flex-direction:column;gap:3px;margin-top:5px;max-width:420px}
.flb-rel-status{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.flb-rel-empty{padding:8px 10px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:6px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-error{border:.5px solid var(--dsw-alias-state-error-primary);border-radius:6px;padding:7px 9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary);font-size:12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flb-rel-bars{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 14px}
.flb-rel-bar-row{display:flex;flex-direction:column;gap:3px;min-width:0}
.flb-rel-bar-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:11px}
.flb-rel-bar-value{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.flb-rel-bar{height:7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-rel-bar-fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.flb-rel-bar-fill[data-tone=success]{background:var(--dsw-alias-state-success-primary)}
.flb-rel-bar-fill[data-tone=warn]{background:var(--dsw-alias-state-warning-primary)}
.flb-rel-bar-fill[data-tone=error]{background:var(--dsw-alias-state-error-primary)}
.flb-rel-bar[data-empty=true]{opacity:.5}
.flb-rel-key{margin-top:10px}
.flb-rel-key summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary)}
.flb-rel-budgets{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.flb-rel-rates{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.flb-rel-rate{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:7px 9px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-rel-rate[data-tone=error]{border-color:var(--dsw-alias-state-error-primary)}
.flb-rel-rate[data-tone=warn]{border-color:var(--dsw-alias-state-warning-primary)}
.flb-rel-rate-value{font-size:16px;font-weight:600;line-height:21px}
.flb-rel-rate-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-rel-rate-note{font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-rel-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.flb-rel-block{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;padding:8px 9px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-rel-block-title{font-size:11px;font-weight:600;margin-bottom:5px}
.flb-rel-big{font-size:18px;font-weight:600;line-height:23px}
.flb-rel-stages{display:flex;flex-direction:column;gap:4px;margin-top:6px}
.flb-rel-stage{display:grid;grid-template-columns:minmax(92px,auto) minmax(0,1fr) 26px;gap:6px;align-items:center;font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-rel-stage-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-rel-stage-fill{height:100%;border-radius:999px;background:var(--dsw-alias-state-warning-primary)}
.flb-rel-stage-count{text-align:right;font-variant-numeric:tabular-nums}
.flb-rel-note{font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);margin-top:6px}
.flb-rel-chart{width:100%;height:auto;display:block}
.flb-rel-chart text{fill:var(--dsw-alias-label-secondary);font-size:9px}
.flb-rel-chart .flb-rel-chart-grid{stroke:var(--dsw-alias-border-l1);stroke-width:.5}
.flb-rel-chart rect[data-tone=success]{fill:var(--dsw-alias-state-success-primary)}
.flb-rel-chart rect[data-tone=error]{fill:var(--dsw-alias-state-error-primary)}
.flb-rel-chart rect[data-tone=warn]{fill:var(--dsw-alias-state-warning-primary)}
.flb-rel-chart rect[data-tone=brand]{fill:var(--dsw-alias-brand-primary)}
.flb-rel-chart rect[data-tone=info]{fill:var(--dsw-alias-state-info-primary)}
.flb-rel-legend{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:4px;font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-rel-legend span{display:inline-flex;align-items:center;gap:4px}
.flb-rel-legend i{display:inline-block;width:8px;height:8px;border-radius:2px;background:var(--dsw-alias-brand-primary)}
.flb-rel-legend i[data-tone=success]{background:var(--dsw-alias-state-success-primary)}
.flb-rel-legend i[data-tone=error]{background:var(--dsw-alias-state-error-primary)}
.flb-rel-legend i[data-tone=warn]{background:var(--dsw-alias-state-warning-primary)}
.flb-rel-legend i[data-tone=brand]{background:var(--dsw-alias-brand-primary)}
.flb-rel-legend i[data-tone=info]{background:var(--dsw-alias-state-info-primary)}
.flb-rel-trend-table{margin-top:6px}
.flb-rel-table{width:100%;border-collapse:collapse;font-size:11px}
.flb-rel-table th,.flb-rel-table td{text-align:left;padding:4px 6px;border-top:.5px solid var(--dsw-alias-border-l1);white-space:nowrap}
.flb-rel-table th{font-weight:600;color:var(--dsw-alias-label-secondary);font-size:10px}
.flb-rel-table tbody tr:first-child td{border-top:0}
.flb-rel-table td:first-child{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-secondary)}
.flb-rel-table-wrap{overflow-x:auto}
.flb-rel-trend-table summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary)}
.flb-rel-events{display:flex;flex-direction:column;gap:6px}
.flb-rel-event{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;padding:6px 0;border-top:.5px solid var(--dsw-alias-border-l1)}
.flb-rel-event:first-child{border-top:0;padding-top:0}
.flb-rel-event-time{font-size:10px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-rel-event-title{font-size:12px;font-weight:600;overflow-wrap:anywhere}
.flb-rel-event-detail{font-size:11px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-rel-event button{border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;cursor:pointer;padding:0}
.flb-rel-event button:hover{text-decoration:underline}
.flb-rel-footnote{font-size:10px;line-height:15px;color:var(--dsw-alias-label-secondary);border-top:.5px solid var(--dsw-alias-border-l1);padding-top:8px}
@media (max-width:1100px){.flb-rel-kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.flb-rel-rates{grid-template-columns:repeat(2,minmax(0,1fr))}.flb-rel-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:820px){.flb-rel-bars{grid-template-columns:minmax(0,1fr)}.flb-rel-table{display:block;overflow-x:auto}}
@media (max-width:480px){.flb-rel-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}}
`

    /** 本轮视觉整理：状态轨、页签栏、进度强调、质量结论与运维指标。 */
    const POLISH_CSS = `
.flb-tabs{flex:1;width:auto;margin-top:0}
.flb-search-meta{padding:4px 0 8px;min-height:0}
.flb-progress{height:4px;border-radius:2px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.flb-progress>span{display:block;height:100%;background:var(--dsw-alias-brand-primary);transition:width .2s ease}
.flb-progress[data-tone=success]>span{background:var(--dsw-alias-state-success-primary)}
.flb-progress-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:3px}
.flb-progress-value{font-size:16px;font-weight:650;line-height:20px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-warning-primary)}
.flb-progress-value[data-tone=success]{color:var(--dsw-alias-state-success-primary)}
.flb-rel-verdict{display:flex;gap:11px;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);margin:2px 0}
.flb-rel-verdict-bar{flex:none;width:3px;border-radius:2px;background:var(--dsw-alias-label-secondary)}
.flb-rel-verdict[data-tone=success] .flb-rel-verdict-bar{background:var(--dsw-alias-state-success-primary)}
.flb-rel-verdict[data-tone=warn] .flb-rel-verdict-bar{background:var(--dsw-alias-state-warning-primary)}
.flb-rel-verdict[data-tone=error] .flb-rel-verdict-bar{background:var(--dsw-alias-state-error-primary)}
.flb-rel-verdict-title{font-size:15px;font-weight:650;line-height:21px}
.flb-rel-verdict-detail{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);margin-top:2px;overflow-wrap:anywhere}
.flb-rel-kpis{grid-template-columns:repeat(4,minmax(0,1fr))}
.flb-rel-kpi-value{font-size:24px;line-height:30px}
.flb-rel-bar{position:relative;height:8px}
.flb-rel-bar-threshold{position:absolute;top:-2px;bottom:-2px;width:1.5px;background:var(--dsw-alias-label-secondary);opacity:.75;z-index:1}
.flb-rel-bar-fill{position:relative;z-index:0;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary)}
.flb-ops-stats{grid-template-columns:repeat(4,minmax(0,1fr))}
.flb-ops-monitor{padding:12px}
.flb-ops-monitor-note{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);margin-top:5px}
.flb-ops-monitor-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:10px;font-family:inherit;color:inherit}
.flb-ops-metric{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-ops-metric-value{font-size:18px;font-weight:650;line-height:23px;font-variant-numeric:tabular-nums}
.flb-ops-metric-label{font-size:10px;color:var(--dsw-alias-label-secondary)}
.flb-ops-metric[data-tone=warn] .flb-ops-metric-value{color:var(--dsw-alias-state-warning-primary)}
.flb-ops-metric[data-tone=error] .flb-ops-metric-value{color:var(--dsw-alias-state-error-primary)}
.flb-ops-metric[data-tone=success] .flb-ops-metric-value{color:var(--dsw-alias-state-success-primary)}
.flb-ops-monitor-sources{font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);margin-top:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-ops-empty{padding:30px 18px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:8px;text-align:center;margin-top:4px}
.flb-ops-empty-title{font-size:13px;font-weight:600;margin-bottom:4px}
.flb-ops-card[data-severity=critical]{border-left:2px solid var(--dsw-alias-state-error-primary)}
.flb-ops-card[data-severity=major]{border-left:2px solid var(--dsw-alias-state-warning-primary)}
.flb-detail-actions{display:none}
@media (max-width:820px){.flb-detail-actions{display:block}}
.flb-focus{display:inline-flex;align-items:center;margin:6px 0 2px;padding:3px 9px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:3px;background:var(--dsw-alias-bg-layer-2);font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary)}
.flb-focus[data-tone=success]{border-left-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.flb-focus[data-tone=warn]{border-left-color:var(--dsw-alias-state-warning-primary);color:var(--dsw-alias-state-warning-primary)}
.flb-focus[data-tone=error]{border-left-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.flb-focus[data-tone=brand]{border-left-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
@media (max-width:900px){.flb-rel-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.flb-ops-monitor-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){.flb-tabs{flex-wrap:wrap}}
`

    /**
     * 四页与工作台三视图的版面：页面导航、需求选择器、队列与宿主底栏隐藏。
     * 输入区按活动视图隐藏；离开天工后组件卸载，草稿与附件仍由宿主持有。
     */
    const PAGE_CSS = `
.flb-readat{font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.flb-auto{display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--dsw-alias-label-secondary);white-space:nowrap;cursor:pointer}
.flb-pagenav{display:flex;align-items:flex-end;gap:10px;padding:0 16px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.flb-pagenav .flb-tabs{width:auto;flex:1;margin-top:0}
.flb-pagebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 16px 0}
.flb-modebar{display:flex;align-items:center;gap:12px;width:100%}
.flb-switch{display:inline-flex;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;padding:2px;background:var(--dsw-alias-bg-layer-1)}
.flb-switch-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:4px 12px;border-radius:4px;cursor:pointer;white-space:nowrap}
.flb-switch-btn[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600}
.flb-queue-link{margin-left:auto;border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;cursor:pointer;padding:4px 0;white-space:nowrap}
.flb-queue-link:hover{text-decoration:underline}
.flb-reqpick{display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%}
.flb-reqpick-label{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1 1 320px}
.flb-select{box-sizing:border-box;max-width:100%;min-width:220px;height:28px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:0 6px}
.flb-queue{display:flex;flex-direction:column;gap:6px}
.flb-queue-head{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.flb-queue-title{font-size:15px;font-weight:600;margin:0}
.flb-queue-filters{display:flex;gap:16px;margin:2px 0 4px;font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-queue-table{width:100%;border-collapse:collapse;font-size:12px}
.flb-queue-table th{text-align:left;font-size:11px;font-weight:600;color:var(--dsw-alias-label-secondary);padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);white-space:nowrap}
.flb-queue-table td{padding:8px;border-bottom:.5px solid var(--dsw-alias-border-l1);vertical-align:top;overflow-wrap:anywhere}
.flb-queue-table tr:hover td{background:var(--dsw-alias-bg-layer-1)}
.flb-queue-table .flb-card-action{white-space:nowrap}
.flb-queue-toggle{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:var(--dsw-alias-label-primary)}
.flb-queue-more{margin-top:8px;display:flex;justify-content:center}
/* 天工页隐藏宿主输入区（发送、附件、模型选择与统计占位）；回到对话时组件卸载即恢复。 */
[data-conversation-content]:has(.flb-root) [data-composer-seat]{display:none}
@media (max-width:820px){
  .flb-pagenav{padding:0 12px}
  .flb-pagebar{padding:8px 12px 0}
  .flb-reqpick-label{flex:1 1 100%}
}
@media (max-width:760px){
  .flb-queue-table thead{display:none}
  .flb-queue-table tr{display:block;padding:8px 0;border-bottom:.5px solid var(--dsw-alias-border-l1)}
  .flb-queue-table td{display:block;border:0;padding:2px 0}
  .flb-queue-table td:before{content:attr(data-label);display:inline-block;width:7em;color:var(--dsw-alias-label-secondary);font-size:11px}
}
/* 按需求：产品 / 研发 / 验证三列；验证状态在首屏可见，窄屏先给三项摘要。 */
.flb-stageboard-wrap{margin-top:10px}
.flb-stageboard{display:grid;grid-template-columns:30fr 36fr 34fr;gap:10px;align-items:start}
.flb-stagecol{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:12px;min-width:0}
.flb-stagecol-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.flb-stagecol-title{font-size:13px;font-weight:600;margin:0}
.flb-stage-list{display:flex;flex-direction:column;gap:7px;min-width:0}
.flb-stage-foot{margin-top:auto;padding-top:8px;border-top:.5px dashed var(--dsw-alias-border-l1);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.flb-stage-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-right:auto}
.flb-stagebar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:2px 0 6px;padding:6px 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-1)}
.flb-stagebar-label{font-size:11px;color:var(--dsw-alias-label-secondary)}
.flb-stage-action{padding:3px 10px;border:.5px solid var(--dsw-alias-brand-primary);border-radius:5px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base);font:inherit;font-size:11px;cursor:pointer}
.flb-stage-action:disabled{cursor:default;opacity:.6}
.flb-stage-action[data-action=approve]{background:transparent;color:var(--dsw-alias-brand-primary)}
.flb-stage-action[data-action=requeue]{border-color:var(--dsw-alias-state-warning-primary);background:transparent;color:var(--dsw-alias-state-warning-primary)}
.flb-stage-progress{display:flex;flex-direction:column;gap:4px}
.flb-point{box-sizing:border-box;width:100%;display:flex;flex-direction:column;gap:2px;text-align:left;font:inherit;color:inherit;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);padding:7px 9px;cursor:pointer;min-width:0}
.flb-point:hover{border-color:var(--dsw-alias-brand-primary)}
.flb-point[aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}
.flb-point-id{font-size:10px;line-height:14px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.flb-point-text{font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-point-accept,.flb-point-covers{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.flb-stage-task{border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);padding:7px 9px;display:flex;flex-direction:column;gap:3px;min-width:0}
.flb-stage-task[data-dim=true]{opacity:.55}
.flb-stage-task-head{display:flex;align-items:flex-start;justify-content:space-between;gap:6px}
.flb-stage-task-title{border:0;background:transparent;color:inherit;font:inherit;font-size:12px;line-height:18px;text-align:left;padding:0;cursor:pointer;overflow-wrap:anywhere}
.flb-stage-task-title:hover{color:var(--dsw-alias-brand-primary)}
.flb-stage-task-meta{font-size:10px;line-height:14px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.flb-stage-task-actions{display:flex;gap:8px;flex-wrap:wrap}
.flb-covers{display:flex;gap:4px;flex-wrap:wrap}
.flb-stage-candidate{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}
.flb-stage-anomaly{border-left:2px solid var(--dsw-alias-state-warning-primary);border-radius:3px;background:var(--dsw-alias-bg-layer-2);padding:5px 8px;font-size:11px;line-height:16px;overflow-wrap:anywhere}
.flb-stage-scenarios{display:flex;flex-direction:column;gap:4px}
.flb-verify-scenario{display:flex;align-items:flex-start;justify-content:space-between;gap:6px;font-size:11px;line-height:16px;border-bottom:.5px dashed var(--dsw-alias-border-l1);padding-bottom:3px}
.flb-verify-name{overflow-wrap:anywhere}
.flb-stage-unlinked{display:flex;flex-direction:column;gap:3px;margin-top:4px}
.flb-narrow-stages{display:none}
.flb-narrow-stage{display:inline-flex;align-items:center;gap:6px;border:.5px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;font-size:11px;padding:3px 9px;cursor:pointer}
.flb-narrow-stage-label{font-weight:600}
.flb-actions-menu{position:relative;display:inline-flex}
.flb-actions-menu summary{cursor:pointer;font-size:11px;color:var(--dsw-alias-brand-primary);padding:2px 6px;border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;list-style:none;white-space:nowrap}
.flb-actions-menu summary::-webkit-details-marker{display:none}
.flb-actions-menu .flb-card-actions{position:absolute;top:100%;right:0;z-index:5;display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 6px 18px rgba(0,0,0,.16);min-width:140px}
/* 详情与阶段活动窗口：覆盖主体，关闭后回到发起的位置。 */
.flb-overlay{position:fixed;inset:0;z-index:300;background:rgba(0,0,0,.32);display:flex;justify-content:flex-end}
.flb-overlay-panel{box-sizing:border-box;width:min(920px,96vw);height:100%;overflow:auto;background:var(--dsw-alias-bg-layer-1);border-left:.5px solid var(--dsw-alias-border-l2);box-shadow:-8px 0 24px rgba(0,0,0,.2);padding:14px}
.flb-overlay-head{display:flex;align-items:center;justify-content:space-between;gap:10px;position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-layer-1);padding-bottom:8px;border-bottom:.5px solid var(--dsw-alias-border-l1);margin-bottom:10px}
.flb-overlay-kind{font-size:12px;font-weight:600;overflow-wrap:anywhere}
.flb-overlay-close{border:.5px solid var(--dsw-alias-border-l2);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;padding:3px 10px;cursor:pointer;white-space:nowrap}
.flb-overlay-panel .flb-side{max-height:none;border:0;background:transparent;padding:0}
.flb-stage-activity{display:flex;flex-direction:column;gap:8px}
.flb-stage-activity-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.flb-activity-row{display:flex;flex-direction:column;gap:3px;border-left:2px solid var(--dsw-alias-border-l2);border-radius:3px;padding:5px 9px;background:var(--dsw-alias-bg-base);min-width:0}
.flb-activity-row[data-tone=error]{border-left-color:var(--dsw-alias-state-error-primary)}
.flb-activity-row[data-tone=success]{border-left-color:var(--dsw-alias-state-success-primary)}
.flb-activity-row[data-tone=warn]{border-left-color:var(--dsw-alias-state-warning-primary)}
.flb-activity-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.flb-activity-title{font-size:12px;font-weight:600}
.flb-activity-text{margin:0;font-size:12px;line-height:18px;overflow-wrap:anywhere}
.flb-activity-tools{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.flb-activity-blocking{display:flex;flex-direction:column;gap:2px}
.flb-stage-activity-empty{padding:14px;border:.5px dashed var(--dsw-alias-border-l1);border-radius:7px}
@media (max-width:1199px){
  .flb-stageboard{grid-template-columns:1fr 1fr}
  .flb-stagecol[data-stage=verification]{grid-column:1/-1}
}
@media (max-width:819px){
  .flb-stageboard{display:block}
  .flb-stagecol{margin-bottom:10px}
  .flb-narrow-stages{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}
  .flb-overlay-panel{width:100vw}
}
`

    /** 注册页面；组件只在会话视图槽展开时渲染。 */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'forgeloop: dictionaries')
      const t = ctx.locale.bind(NS)

      function LegacyBoardView(props) {
        const read = React.useMemo(() => createReader(t, props.sessionId), [t, props.sessionId])
        const [state, setState] = React.useState({ phase: 'loading', board: null, error: '' })
        const [view, setView] = React.useState('overview')
        const [query, setQuery] = React.useState('')
        const [appliedQuery, setAppliedQuery] = React.useState('')
        const [filter, setFilter] = React.useState('all')
        const [taskFilter, setTaskFilter] = React.useState('all')
        const [issueFilter, setIssueFilter] = React.useState('all')
        const [openReq, setOpenReq] = React.useState('')
        const [detail, setDetail] = React.useState({
          phase: 'idle',
          reqId: '',
          data: null,
          error: '',
        })
        const [action, setAction] = React.useState({ reqId: '', busy: '', message: '' })
        const [detailNonce, setDetailNonce] = React.useState(0)
        const [taskOpen, setTaskOpen] = React.useState(null)
        const [taskNonce, setTaskNonce] = React.useState(0)
        const [taskDetail, setTaskDetail] = React.useState({ phase: 'idle', data: null, error: '' })
        const [retry, setRetry] = React.useState({ key: '', busy: false, message: '' })
        const inflight = React.useRef(null)
        const detailInflight = React.useRef(null)

        const load = React.useCallback(() => {
          if (inflight.current) inflight.current.abort()
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          inflight.current = controller
          setState((previous) => ({
            phase: previous.board ? 'refreshing' : 'loading',
            board: previous.board,
            error: '',
          }))
          read(
            'board',
            { query: appliedQuery, limit: 50 },
            controller ? controller.signal : undefined,
          )
            .then((board) => {
              if (controller && controller.signal.aborted) return
              setState({ phase: 'ready', board, error: '' })
            })
            .catch((error) => {
              if (controller && controller.signal.aborted) return
              setState((previous) => ({
                phase: previous.board ? 'ready' : 'error',
                board: previous.board,
                error: (error && error.message) || String(error),
              }))
            })
        }, [appliedQuery])

        React.useEffect(() => {
          const timer = setTimeout(() => setAppliedQuery(query.trim()), 300)
          return () => clearTimeout(timer)
        }, [query])

        React.useEffect(() => {
          load()
          const timer = setInterval(load, 15000)
          return () => {
            clearInterval(timer)
            if (inflight.current) inflight.current.abort()
          }
        }, [load])

        const runAction = React.useCallback(
          (requirement, endpoint) => {
            if (action.busy) return
            if (endpoint === 'stop') {
              const confirmed =
                typeof window === 'undefined' || typeof window.confirm !== 'function'
                  ? true
                  : window.confirm(t('action.stopConfirm'))
              if (!confirmed) return
            }
            const body = actionRequest(t, requirement, endpoint, props.sessionId)
            if (!body) return
            setAction({ reqId: requirement.reqId, busy: endpoint, message: '' })
            read(endpoint, body)
              .then(() => {
                const key = actionSuccessKey(endpoint)
                setAction({ reqId: requirement.reqId, busy: '', message: t(`action.${key}`) })
                load()
                setDetailNonce((value) => value + 1)
              })
              .catch((error) => {
                setAction({
                  reqId: requirement.reqId,
                  busy: '',
                  message: (error && error.message) || String(error),
                })
              })
          },
          [action.busy, load, props.sessionId, read, t],
        )

        const retryTask = React.useCallback(
          (task) => {
            const key = `${task.reqId}:${task.planVersion}:${task.taskId}`
            if (retry.busy && retry.key === key) return
            setRetry({ key, busy: true, message: '' })
            read('retry', {
              reqId: task.reqId,
              planVersion: task.planVersion,
              taskId: task.taskId,
              sessionId: props.sessionId,
            })
              .then(() => {
                setRetry({ key, busy: false, message: t('task.retryQueued') })
                load()
                setDetailNonce((value) => value + 1)
                setTaskNonce((value) => value + 1)
              })
              .catch((error) => {
                setRetry({
                  key,
                  busy: false,
                  message: (error && error.message) || String(error),
                })
              })
          },
          [retry, load, props.sessionId, read, t],
        )

        React.useEffect(() => {
          if (!openReq) {
            setDetail({ phase: 'idle', reqId: '', data: null, error: '' })
            return undefined
          }
          if (detailInflight.current) detailInflight.current.abort()
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          detailInflight.current = controller
          setDetail({ phase: 'loading', reqId: openReq, data: null, error: '' })
          read('detail', { reqId: openReq }, controller ? controller.signal : undefined)
            .then((data) => {
              if (controller && controller.signal.aborted) return
              setDetail({ phase: 'ready', reqId: openReq, data, error: '' })
            })
            .catch((error) => {
              if (controller && controller.signal.aborted) return
              if (controller) controller.abort()
              setDetail((previous) => ({
                phase: 'error',
                reqId: openReq,
                data: previous.data,
                error: (error && error.message) || String(error),
              }))
            })
          return () => {
            if (controller) controller.abort()
          }
        }, [openReq, detailNonce, read])

        const openTask = React.useCallback((task) => {
          setTaskOpen(task)
          setView('tasks')
        }, [])

        const openRequirement = React.useCallback((reqId) => {
          setTaskOpen(null)
          setView('requirements')
          setFilter('all')
          setOpenReq(reqId)
        }, [])

        const openIssue = React.useCallback(
          (issue) => {
            if (issue.taskId) {
              const task = (state.board ? state.board.tasks : []).find(
                (candidate) => candidate.reqId === issue.reqId && candidate.taskId === issue.taskId,
              )
              if (task) {
                openTask(task)
                return
              }
            }
            openRequirement(issue.reqId)
          },
          [openRequirement, openTask, state.board],
        )

        React.useEffect(() => {
          if (!taskOpen) {
            setTaskDetail({ phase: 'idle', data: null, error: '' })
            return undefined
          }
          let active = true
          let controller = typeof AbortController === 'function' ? new AbortController() : null
          const loadTask = () => {
            read(
              'task',
              { reqId: taskOpen.reqId, planVersion: taskOpen.planVersion, taskId: taskOpen.taskId },
              controller ? controller.signal : undefined,
            )
              .then((data) => {
                if (active) setTaskDetail({ phase: 'ready', data, error: '' })
              })
              .catch((error) => {
                if (active)
                  setTaskDetail({
                    phase: 'error',
                    data: null,
                    error: (error && error.message) || String(error),
                  })
              })
          }
          loadTask()
          const timer = setInterval(loadTask, 2000)
          return () => {
            active = false
            clearInterval(timer)
            if (controller) controller.abort()
          }
        }, [taskOpen, taskNonce])

        const board = state.board
        const requirements = board ? board.requirements : []
        const allTasks = board ? board.tasks : []
        const allIssues = board ? board.issues : []
        const requirementById = new Map(
          requirements.map((requirement) => [requirement.reqId, requirement]),
        )

        const visible = requirements.filter((requirement) => {
          if (filter === 'active') return !isTerminalStatus(requirement.status)
          if (filter === 'accepted') return requirement.status === 'accepted'
          return true
        })
        const tasks = allTasks.sort((left, right) => {
          const order = {
            awaiting_input: 0,
            running: 1,
            failed: 2,
            blocked: 3,
            awaiting_user: 4,
            pending: 5,
            delivered: 6,
          }
          const byState = (order[left.state] ?? 9) - (order[right.state] ?? 9)
          if (byState !== 0) return byState
          return `${left.reqId}:${left.taskId}`.localeCompare(`${right.reqId}:${right.taskId}`)
        })
        const filteredTasks =
          taskFilter === 'all' ? tasks : tasks.filter((task) => task.state === taskFilter)
        const issues = allIssues
        const filteredIssues =
          issueFilter === 'all' ? issues : issues.filter((issue) => issue.severity === issueFilter)
        const busy = state.phase === 'loading' || state.phase === 'refreshing'
        const queryActive = Boolean(board && board.query)
        const noResults = Boolean(board && queryActive && board.requirements.length === 0)
        const canRetryTask = (task) => {
          const requirement = requirementById.get(task.reqId)
          return Boolean(
            requirement &&
            !isTerminalStatus(requirement.status) &&
            (requirement.approval === 'approved' || requirement.approval === 'admitted') &&
            (requirement.remainingRounds === null ||
              requirement.remainingRounds === undefined ||
              requirement.remainingRounds > 0) &&
            isFailureState(task.state),
          )
        }
        const counts = {
          requirements: requirements.length,
          tasks: tasks.length,
          issues: issues.length,
        }

        const tabs = [
          { key: 'overview', label: t('nav.overview'), count: board ? board.summary.active : 0 },
          { key: 'requirements', label: t('nav.requirements'), count: counts.requirements },
          { key: 'tasks', label: t('nav.tasks'), count: counts.tasks },
          { key: 'issues', label: t('nav.issues'), count: counts.issues },
        ]

        return h(
          'section',
          { className: 'flb-root', 'data-dsh-plugin': 'forgeloop', 'aria-label': t('page.title') },
          h('style', null, BOARD_CSS),
          h(
            'header',
            { className: 'flb-head' },
            h(
              'div',
              { className: 'flb-head-main' },
              h('span', { className: 'flb-title' }, t('page.title')),
              board
                ? h(
                    'span',
                    { className: 'flb-sub', 'aria-live': 'polite' },
                    t('page.subtitle', {
                      project: boardProjectLabel(board),
                      time: formatTime(board.generatedAt),
                    }),
                    ` · ${t('page.source')}`,
                  )
                : null,
            ),
            h(
              'div',
              { className: 'flb-head-tools' },
              h(
                'label',
                { className: 'flb-search' },
                h('span', { className: 'flb-search-icon', 'aria-hidden': 'true' }, '⌕'),
                h('input', {
                  type: 'search',
                  value: query,
                  placeholder: t('search.placeholder'),
                  'aria-label': t('search.label'),
                  title: searchScopeText(t),
                  onChange: (event) => setQuery(event.target.value),
                }),
                query
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-search-clear',
                        onClick: () => setQuery(''),
                        title: t('search.clear'),
                      },
                      '×',
                    )
                  : null,
              ),
              h(
                'button',
                { type: 'button', className: 'flb-refresh', onClick: load, disabled: busy },
                busy ? t('page.refreshing') : t('page.refresh'),
              ),
            ),
            h(
              'nav',
              { className: 'flb-tabs', role: 'tablist', 'aria-label': t('nav.label') },
              tabs.map((tab) =>
                h(
                  'button',
                  {
                    type: 'button',
                    key: tab.key,
                    role: 'tab',
                    className: 'flb-tab',
                    'aria-selected': view === tab.key,
                    onClick: () => setView(tab.key),
                  },
                  tab.label,
                  h('span', { className: 'flb-tab-count' }, String(tab.count)),
                ),
              ),
            ),
            board && queryActive
              ? h(
                  'div',
                  { className: 'flb-search-meta' },
                  t('search.results', {
                    query: board.query,
                    count: board.summary.requirements,
                    truncated: board.truncated ? t('search.truncated', { limit: board.limit }) : '',
                  }),
                  h('span', { className: 'flb-muted' }, searchScopeText(t)),
                )
              : null,
          ),
          h(
            'div',
            { className: 'flb-body' },
            state.error
              ? h(
                  'div',
                  { className: 'flb-error', role: 'alert' },
                  h('span', null, state.error),
                  h(
                    'button',
                    { type: 'button', className: 'flb-refresh', onClick: load },
                    t('page.retry'),
                  ),
                )
              : null,
            !board && state.phase === 'loading'
              ? h('div', { className: 'flb-empty' }, t('page.loading'))
              : null,
            board && noResults
              ? h(
                  'div',
                  { className: 'flb-empty flb-empty-large' },
                  h('div', null, t('search.noResults', { query: board.query })),
                  h('div', { className: 'flb-muted' }, searchScopeText(t)),
                  h(
                    'button',
                    { type: 'button', className: 'flb-refresh', onClick: () => setQuery('') },
                    t('search.clear'),
                  ),
                )
              : null,
            board && !noResults && board.summary.requirements === 0 && !queryActive
              ? h(
                  'div',
                  { className: 'flb-empty flb-empty-large' },
                  h('div', null, t('page.empty')),
                  h('div', { className: 'flb-muted' }, t('overview.next.submit')),
                  h(BulletList, {
                    items: [
                      t('overview.feature.nav'),
                      t('overview.feature.search'),
                      t('overview.feature.detail'),
                      t('overview.feature.debug'),
                      t('overview.feature.actions'),
                    ],
                  }),
                  h('div', { className: 'flb-muted' }, t('overview.boundarySource')),
                  h('div', { className: 'flb-muted' }, t('overview.boundaryHeartbeat')),
                  h('div', { className: 'flb-muted' }, t('overview.boundaryStop')),
                  h('div', { className: 'flb-muted' }, t('overview.boundaryAccept')),
                  h('div', { className: 'flb-muted' }, t('overview.boundaryClarification')),
                  h('div', { className: 'flb-muted' }, t('overview.boundaryGrant')),
                )
              : null,
            board && !noResults && board.summary.requirements > 0
              ? view === 'overview'
                ? h(Overview, {
                    t,
                    board,
                    tasks: allTasks,
                    issues: allIssues,
                    onOpenTask: openTask,
                    onOpenIssue: openIssue,
                    onNavigate: setView,
                  })
                : view === 'requirements'
                  ? h(
                      'div',
                      null,
                      h(
                        'div',
                        { className: 'flb-toolbar' },
                        ['all', 'active', 'accepted'].map((key) =>
                          h(
                            'button',
                            {
                              type: 'button',
                              key,
                              className: 'flb-filter',
                              'aria-pressed': filter === key,
                              onClick: () => setFilter(key),
                            },
                            t(`filter.${key}`),
                          ),
                        ),
                        h('span', { className: 'flb-muted' }, searchScopeText(t)),
                      ),
                      visible.length === 0
                        ? h('div', { className: 'flb-empty' }, t('empty.requirements'))
                        : h(
                            'div',
                            { className: 'flb-col-grid' },
                            visible.map((requirement) =>
                              h(RequirementCard, {
                                t,
                                key: requirement.reqId,
                                requirement,
                                open: openReq === requirement.reqId,
                                detail:
                                  detail.reqId === requirement.reqId
                                    ? detail
                                    : { phase: 'loading', data: null, error: '' },
                                tasks: allTasks.filter((task) => task.reqId === requirement.reqId),
                                onToggle: (reqId) =>
                                  setOpenReq((previous) => (previous === reqId ? '' : reqId)),
                                onAction: runAction,
                                onOpenTask: openTask,
                                busy: action.reqId === requirement.reqId ? action.busy : '',
                                actionMessage:
                                  action.reqId === requirement.reqId ? action.message : '',
                              }),
                            ),
                          ),
                    )
                  : view === 'tasks'
                    ? h(
                        'div',
                        null,
                        h(
                          'div',
                          { className: 'flb-toolbar' },
                          [
                            'all',
                            'running',
                            'awaiting_input',
                            'failed',
                            'blocked',
                            'awaiting_user',
                            'delivered',
                            'pending',
                          ].map((key) =>
                            h(
                              'button',
                              {
                                type: 'button',
                                key,
                                className: 'flb-filter',
                                'aria-pressed': taskFilter === key,
                                onClick: () => setTaskFilter(key),
                              },
                              t(`filter.task.${key}`),
                            ),
                          ),
                        ),
                        filteredTasks.length === 0
                          ? h('div', { className: 'flb-empty' }, t('empty.tasks'))
                          : h(
                              'div',
                              { className: 'flb-col-grid' },
                              filteredTasks.map((task) =>
                                h(TaskCard, {
                                  t,
                                  key: `${task.reqId}:${task.planVersion}:${task.taskId}`,
                                  task,
                                  onOpen: openTask,
                                  onOpenRequirement: openRequirement,
                                  canRetry: canRetryTask(task),
                                  retry,
                                  onRetry: retryTask,
                                }),
                              ),
                            ),
                      )
                    : h(
                        'div',
                        null,
                        h(
                          'div',
                          { className: 'flb-toolbar' },
                          ['all', 'blocking', 'attention'].map((key) =>
                            h(
                              'button',
                              {
                                type: 'button',
                                key,
                                className: 'flb-filter',
                                'aria-pressed': issueFilter === key,
                                onClick: () => setIssueFilter(key),
                              },
                              t(`filter.issue.${key}`),
                            ),
                          ),
                        ),
                        filteredIssues.length === 0
                          ? h('div', { className: 'flb-empty' }, t('empty.issues'))
                          : h(
                              'div',
                              { className: 'flb-col-grid' },
                              filteredIssues.map((issue) =>
                                h(IssueCard, { t, key: issue.issueId, issue, onOpen: openIssue }),
                              ),
                            ),
                      )
              : null,
          ),
          taskOpen
            ? h(TaskDetailPanel, {
                t,
                task: taskOpen,
                state: taskDetail,
                retry:
                  retry.key === `${taskOpen.reqId}:${taskOpen.planVersion}:${taskOpen.taskId}`
                    ? retry
                    : null,
                onRetry: retryTask,
                onOpenRequirement: openRequirement,
                onClose: () => setTaskOpen(null),
              })
            : null,
          board
            ? h(
                'div',
                { className: 'flb-footer' },
                t('page.footer'),
                ' ',
                t('overview.boundarySource'),
              )
            : null,
          h('div', { className: 'flb-bottom-spacer', 'aria-hidden': 'true' }),
        )
      }

      function wbStateLabel(t, state) {
        const key = {
          running: 'task.running',
          failed: 'task.failed',
          blocked: 'task.blocked',
          awaiting_input: 'task.awaiting_input',
          awaiting_user: 'task.awaiting_user',
          delivered: 'task.delivered',
          pending: 'task.pending',
        }[state]
        return key ? t(key) : statusLabel(t, state)
      }

      function wbStateTone(state) {
        return TASK_TONES[state] || 'idle'
      }

      function wbIssueFor(issues, task) {
        return issues.find((issue) => issue.reqId === task.reqId && issue.taskId === task.taskId)
      }

      function wbTasksOf(tasks, requirement) {
        return tasks.filter(
          (task) =>
            task.reqId === requirement.reqId && task.planVersion === requirement.planVersion,
        )
      }

      function wbPredecessors(tasks, task) {
        return task.dependsOn
          .map((taskId) => tasks.find((candidate) => candidate.taskId === taskId))
          .filter(Boolean)
      }

      function wbSuccessors(tasks, task) {
        return tasks.filter((candidate) => candidate.dependsOn.includes(task.taskId))
      }

      function wbCopy(text, t, notify) {
        if (!text) return
        if (
          typeof navigator !== 'undefined' &&
          navigator.clipboard &&
          typeof navigator.clipboard.writeText === 'function'
        ) {
          navigator.clipboard.writeText(text).then(
            () => notify(t('wb.copied')),
            () => notify(t('wb.copyFailed') + ': ' + text),
          )
        } else {
          notify(t('wb.copyFailed') + ': ' + text)
        }
      }

      function TaskRow(props) {
        const t = props.t
        const task = props.task
        const tasks = props.tasks
        const issue = props.issue
        const predecessors = wbPredecessors(tasks, task)
        const successors = wbSuccessors(tasks, task)
        return h(
          'article',
          { className: 'flb-hier-card', 'data-selected': props.selected ? 'true' : undefined },
          h(
            'div',
            { className: 'flb-hier-card-head' },
            h('span', { className: 'flb-tree-kind' }, task.taskId),
            h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
            h(
              'button',
              {
                type: 'button',
                className: 'flb-hier-card-title',
                onClick: () => props.onOpenTask(task.reqId, task.taskId, 'overview'),
              },
              task.goal,
            ),
          ),
          h(
            'div',
            { className: 'flb-hier-card-meta' },
            task.lastActivity
              ? t('wb.lastActivity') + ': ' + formatMoment(task.lastActivity)
              : t('wb.pendingState'),
          ),
          h(
            'div',
            { className: 'flb-hier-card-meta' },
            h('span', null, t('wb.predecessors') + ':'),
            predecessors.length > 0
              ? predecessors.map((predecessor) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      key: predecessor.taskId,
                      className: 'flb-link-button',
                      onClick: () => props.onOpenTask(task.reqId, predecessor.taskId, 'relations'),
                    },
                    predecessor.taskId + ' · ' + wbStateLabel(t, predecessor.state),
                  ),
                )
              : h('span', null, t('wb.noPredecessors')),
            successors.length > 0
              ? h(
                  'span',
                  null,
                  t('wb.successors') + ': ' + successors.map((next) => next.taskId).join('、'),
                )
              : null,
          ),
          task.failureReason
            ? h('div', { className: 'flb-card-failure' }, task.failureReason)
            : null,
          issue
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-hier-issue',
                  onClick: () => props.onOpenIssue(issue),
                },
                '⚠ ' + issue.title,
              )
            : null,
          h(
            'div',
            { className: 'flb-hier-card-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-card-action',
                onClick: () => props.onOpenTask(task.reqId, task.taskId, 'activity'),
              },
              t('wb.openExecution'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => props.onOpenTask(task.reqId, task.taskId, 'overview'),
              },
              t('wb.openTask'),
            ),
          ),
        )
      }

      function RelationsPanel(props) {
        const t = props.t
        const requirement = props.requirement
        const tasks = props.tasks
        const current = props.current || null
        const node = (task, isCurrent = false) =>
          h(
            'button',
            {
              type: 'button',
              className: 'flb-rel-node',
              'data-current': isCurrent ? 'true' : undefined,
              onClick: () => props.onOpenTask(requirement.reqId, task.taskId, 'relations'),
            },
            h(
              'span',
              { className: 'flb-hier-card-head' },
              h('span', { className: 'flb-tree-kind' }, task.taskId),
              h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
            ),
            h('div', { className: 'flb-task-text' }, task.goal),
            h(
              'div',
              { className: 'flb-wb-sub' },
              wbPredecessors(tasks, task).length === 0
                ? t('wb.noPredecessors')
                : wbPredecessors(tasks, task).some(
                      (predecessor) => predecessor.state !== 'delivered',
                    )
                  ? t('wb.wait', {
                      tasks: wbPredecessors(tasks, task)
                        .filter((predecessor) => predecessor.state !== 'delivered')
                        .map((predecessor) => predecessor.taskId)
                        .join('、'),
                    })
                  : t('wb.dependencyReady'),
            ),
          )
        if (current) {
          const before = wbPredecessors(tasks, current)
          const after = wbSuccessors(tasks, current)
          return h(
            'div',
            { className: 'flb-relations' },
            h('div', { className: 'flb-rel-label' }, t('wb.predecessors')),
            before.length > 0
              ? before.map((task) =>
                  h(
                    'div',
                    { className: 'flb-rel-edge', key: task.taskId },
                    node(task),
                    h('span', { className: 'flb-rel-arrow' }, '→'),
                    node(current, true),
                  ),
                )
              : h('div', { className: 'flb-wb-sub' }, t('wb.noPredecessors')),
            h('div', { className: 'flb-rel-label' }, t('wb.successors')),
            after.length > 0
              ? after.map((task) =>
                  h(
                    'div',
                    { className: 'flb-rel-edge', key: task.taskId },
                    node(current, true),
                    h('span', { className: 'flb-rel-arrow' }, '→'),
                    node(task),
                  ),
                )
              : h('div', { className: 'flb-wb-sub' }, t('wb.noSuccessors')),
          )
        }
        const edges = []
        for (const task of tasks) {
          for (const predecessorId of task.dependsOn) {
            const predecessor = tasks.find((candidate) => candidate.taskId === predecessorId)
            if (predecessor) edges.push({ predecessor, task })
          }
        }
        return h(
          'div',
          { className: 'flb-relations' },
          h(
            'div',
            { className: 'flb-wb-sub' },
            t('wb.dependencies') + ' · ' + tasks.length + ' / ' + edges.length,
          ),
          edges.length > 0
            ? edges.map(({ predecessor, task }) =>
                h(
                  'div',
                  { className: 'flb-rel-edge', key: predecessor.taskId + ':' + task.taskId },
                  node(predecessor),
                  h('span', { className: 'flb-rel-arrow' }, '→'),
                  node(task),
                ),
              )
            : h('div', { className: 'flb-wb-sub' }, t('wb.noPredecessors')),
          tasks
            .filter((task) => task.dependsOn.length === 0 && wbSuccessors(tasks, task).length === 0)
            .map((task) => h('div', { key: task.taskId }, node(task))),
        )
      }

      function TaskOverview(props) {
        const t = props.t
        const task = props.task
        const detail = props.detail
        if (detail.phase === 'loading' || detail.phase === 'idle') {
          return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
        }
        if (detail.phase === 'error') {
          return h(
            'div',
            { className: 'flb-error-inline', role: 'alert' },
            detail.error || t('wb.error'),
          )
        }
        const data = detail.data || {}
        const run = data.run || null
        const advice = data.advice || null
        const retry = data.retry || null
        const stale =
          run && (run.state === 'running' || data.waitingForInput) && heartbeatStale(run.updatedAt)
        return h(
          'div',
          null,
          h(
            'div',
            { className: 'flb-hier-card-head' },
            h('span', { className: 'flb-tree-kind' }, task.taskId),
            h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
            stale ? h(Chip, { tone: 'warn' }, t('task.heartbeatStale')) : null,
          ),
          data.waitingForInput
            ? h(
                'div',
                { className: 'flb-banner', 'data-tone': 'warn', style: { marginTop: '6px' } },
                t('task.waitingInputBanner'),
              )
            : null,
          data.requirement && data.requirement.stopRequested
            ? h(
                'div',
                { className: 'flb-banner', 'data-tone': 'warn', style: { marginTop: '6px' } },
                t('task.stopBanner'),
              )
            : null,
          h(
            'div',
            { className: 'flb-section', style: { marginTop: '8px' } },
            h('div', { className: 'flb-label' }, t('wb.taskGoal')),
            h('div', { className: 'flb-task-text' }, task.goal),
            h(Kv, { label: t('wb.acceptance') }, task.acceptance || '—'),
            h(Kv, { label: t('task.testCommand') }, (task.testCommand || []).join(' ')),
            h(
              Kv,
              { label: t('wb.files') },
              (task.files || []).length ? (task.files || []).join('、') : '—',
            ),
            h(
              Kv,
              { label: t('wb.dependsOn') },
              (task.dependsOn || []).length
                ? (task.dependsOn || []).join('、')
                : t('wb.noPredecessors'),
            ),
            task.verification ? h(Kv, { label: t('task.verification') }, t('common.yes')) : null,
          ),
          run
            ? h(
                'div',
                { className: 'flb-section' },
                h('div', { className: 'flb-label' }, t('task.lastActivity')),
                h('div', { className: 'flb-task-text' }, run.reason || wbStateLabel(t, run.state)),
                h('div', { className: 'flb-wb-sub' }, formatMoment(run.updatedAt)),
              )
            : null,
          advice
            ? h(
                'div',
                { className: 'flb-section' },
                h('div', { className: 'flb-label' }, t('task.failureReason')),
                h('div', { className: 'flb-task-text' }, advice.cause || '—'),
                h('div', { className: 'flb-label' }, t('task.failureAction')),
                h(BulletList, { items: advice.actions || [] }),
              )
            : null,
          h(
            'div',
            { className: 'flb-hier-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-card-action',
                onClick: () => props.onOpenExecution(task, 'activity'),
              },
              t('wb.openExecution'),
            ),
            retry && retry.allowed
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-card-action',
                    disabled: Boolean(props.retry && props.retry.busy),
                    onClick: () => props.onRetry(task),
                  },
                  props.retry && props.retry.busy ? t('task.retrying') : t('task.retry'),
                )
              : retry && retry.reason
                ? h(
                    'span',
                    { className: 'flb-muted' },
                    t('task.retryNotAllowed', { reason: retry.reason }),
                  )
                : null,
            h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => props.onOpenRequirement(task.reqId),
              },
              t('wb.openRequirement'),
            ),
          ),
          props.retry && props.retry.message
            ? h('div', { className: 'flb-card-action-message' }, props.retry.message)
            : null,
        )
      }

      function IssueOverview(props) {
        const t = props.t
        const issue = props.issue
        if (!issue) return h('div', { className: 'flb-side-empty' }, t('wb.noSelection'))
        const task = props.task
        return h(
          'div',
          null,
          h(
            'div',
            { className: 'flb-hier-card-head' },
            h(
              Chip,
              { tone: ISSUE_TONES[issue.severity] || 'warn' },
              t(`issue.severity.${issue.severity}`),
            ),
            h(Chip, { tone: 'idle' }, t(`issue.${issue.kind}`)),
            h('span', { className: 'flb-tree-kind' }, issue.issueId),
          ),
          h('div', { className: 'flb-hier-title' }, issue.title),
          h('div', { className: 'flb-task-text' }, issue.detail || '—'),
          h(
            'div',
            { className: 'flb-section', style: { marginTop: '8px' } },
            h('div', { className: 'flb-label' }, t('wb.related')),
            task
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => props.onOpenTask(issue.reqId, task.taskId, 'overview'),
                  },
                  t('wb.openTask') + ' ' + task.taskId,
                )
              : h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => props.onOpenRequirement(issue.reqId),
                  },
                  t('wb.openRequirement') + ' ' + issue.reqId,
                ),
          ),
          task
            ? h(
                'div',
                { className: 'flb-hier-actions' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-card-action',
                    onClick: () => props.onOpenTask(issue.reqId, task.taskId, 'activity'),
                  },
                  t('wb.openExecution'),
                ),
              )
            : null,
          h('div', { className: 'flb-wb-sub', style: { marginTop: '8px' } }, t('wb.attemptNote')),
        )
      }

      function TestsPanel(props) {
        const t = props.t
        const detail = props.detail
        const [message, setMessage] = React.useState('')
        if (!detail || detail.phase === 'loading' || detail.phase === 'idle') {
          return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
        }
        if (detail.phase === 'error') {
          return h(
            'div',
            { className: 'flb-error-inline', role: 'alert' },
            detail.error || t('wb.error'),
          )
        }
        const data = detail.data || {}
        const review = data.review
        const evidence = data.evidence
        const artifact = data.artifact
        return h(
          'div',
          { className: 'flb-section' },
          h(
            'div',
            { className: 'flb-hier-card-head' },
            h('span', { className: 'flb-label' }, t('wb.tests')),
            data.testLogTail ? h(Chip, { tone: 'brand' }, t('task.testLog')) : null,
          ),
          data.testLogPath ? h(Kv, { label: t('wb.path') }, data.testLogPath) : null,
          h(
            Kv,
            { label: t('task.testCommand') },
            (data.task && data.task.testCommand ? data.task.testCommand : []).join(' '),
          ),
          data.testLogBytes !== undefined
            ? h(Kv, { label: t('wb.size') }, String(data.testLogBytes) + ' B')
            : null,
          data.testExitCode !== undefined && data.testExitCode !== null
            ? h(Kv, { label: t('wb.exitCode') }, String(data.testExitCode))
            : null,
          data.testDurationMs !== undefined && data.testDurationMs !== null
            ? h(Kv, { label: t('wb.duration') }, String(data.testDurationMs) + ' ms')
            : null,
          data.testStartedAt
            ? h(Kv, { label: t('wb.started') }, formatMoment(data.testStartedAt))
            : null,
          message ? h('div', { className: 'flb-card-action-message' }, message) : null,
          data.testLogPath
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-copy',
                  onClick: () => wbCopy(data.testLogPath, t, setMessage),
                },
                t('wb.copy') + ' · ' + t('task.testLog'),
              )
            : null,
          data.testLogTail
            ? h(
                'details',
                { className: 'flb-details', open: false },
                h('summary', null, t('task.testLog')),
                data.testLogTruncated
                  ? h('div', { className: 'flb-wb-sub' }, t('task.testLogTruncated'))
                  : null,
                h('pre', { className: 'flb-exec-pre' }, data.testLogTail),
              )
            : h('div', { className: 'flb-wb-sub' }, t('task.noTestLog')),
          h(
            'div',
            { className: 'flb-section', style: { marginTop: '10px' } },
            h('div', { className: 'flb-label' }, t('task.review')),
            review
              ? h(
                  'div',
                  null,
                  h(Kv, { label: t('task.reviewVerdict') }, review.verdict || '—'),
                  h(Kv, { label: t('task.reviewSummary') }, review.summary || '—'),
                  h('div', { className: 'flb-label' }, t('task.reviewFindings')),
                  h(BulletList, { items: review.findings || [] }),
                  h('div', { className: 'flb-label' }, t('task.reviewBlocking')),
                  h(BulletList, { items: review.blocking || [] }),
                  h('div', { className: 'flb-wb-sub' }, t('task.reviewNote')),
                )
              : h('div', { className: 'flb-wb-sub' }, t('task.reviewNone')),
          ),
          h(
            'div',
            { className: 'flb-section', style: { marginTop: '10px' } },
            h('div', { className: 'flb-label' }, t('task.evidence')),
            artifact
              ? h(
                  'div',
                  { className: 'flb-evidence' },
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'candidate: ' + artifact.candidateSha256,
                  ),
                  h('div', { className: 'flb-card-meta' }, 'test: ' + artifact.testEvidenceSha256),
                  h('div', { className: 'flb-card-meta' }, 'review: ' + artifact.reviewSha256),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'authorization: ' + (artifact.authorizationSource || '—'),
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'baseline: ' + (artifact.baselineCommit || '—'),
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    t('detail.recordedAt') + ': ' + formatMoment(artifact.recordedAt),
                  ),
                )
              : h('div', { className: 'flb-wb-sub' }, t('task.artifactMissing')),
            evidence
              ? h(
                  'div',
                  { className: 'flb-evidence', style: { marginTop: '6px' } },
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'workspace: ' + (evidence.workspacePath || '—'),
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'candidate: ' + (evidence.candidatePath || '—'),
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'test log: ' + (evidence.testLogPath || '—'),
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'review: ' + (evidence.reviewPath || '—'),
                  ),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'sessions: ' +
                      (evidence.devSession || '—') +
                      ' / ' +
                      (evidence.reviewSession || '—'),
                  ),
                )
              : h('div', { className: 'flb-wb-sub' }, t('task.evidenceMissing')),
          ),
        )
      }

      function ExecutionProcess(props) {
        const t = props.t
        const read = props.read
        const task = props.task
        const [state, setState] = React.useState({ phase: 'idle', data: null, error: '' })
        const [attemptId, setAttemptId] = React.useState('')
        const [paused, setPaused] = React.useState(false)
        const [incoming, setIncoming] = React.useState(null)
        const [message, setMessage] = React.useState('')
        const inflight = React.useRef(false)
        const dataRef = React.useRef(null)
        const scrollRef = React.useRef(null)
        const scrollTop = React.useRef(0)

        React.useEffect(() => {
          dataRef.current = state.data
        }, [state.data])

        const load = React.useCallback(
          (offset, limit, replace) => {
            if (!task || inflight.current) return
            inflight.current = true
            if (replace)
              setState((previous) => ({
                phase: previous.data ? 'refreshing' : 'loading',
                data: previous.data,
                error: '',
              }))
            read('execution', {
              reqId: task.reqId,
              planVersion: task.planVersion,
              taskId: task.taskId,
              offset,
              limit,
            })
              .then((data) => {
                inflight.current = false
                if (replace) {
                  if (scrollRef.current) scrollTop.current = scrollRef.current.scrollTop
                  setState({ phase: 'ready', data, error: '' })
                  setAttemptId(data.attempts && data.attempts[0] ? data.attempts[0].attemptId : '')
                } else {
                  setState((previous) => ({
                    phase: 'ready',
                    data: previous.data
                      ? {
                          ...previous.data,
                          events: [...(previous.data.events || []), ...(data.events || [])],
                          offset: 0,
                          limit: (previous.data.limit || 0) + (data.limit || 0),
                          truncated: data.truncated,
                          total: data.total,
                        }
                      : data,
                    error: '',
                  }))
                }
              })
              .catch((error) => {
                inflight.current = false
                setState((previous) => ({
                  phase: 'error',
                  data: previous.data,
                  error: error.message || String(error),
                }))
              })
          },
          [read, task && task.reqId, task && task.taskId, task && task.planVersion],
        )

        React.useEffect(() => {
          if (!task) return
          setState({ phase: 'loading', data: null, error: '' })
          setAttemptId('')
          setIncoming(null)
          setPaused(false)
          load(0, 100, true)
        }, [task && task.reqId, task && task.taskId, task && task.planVersion])

        React.useEffect(() => {
          const data = state.data
          if (!data || !data.attempts || !data.attempts[0] || paused || !props.active) return
          if (attemptId && data.attempts[0].attemptId !== attemptId) return
          if (!data.attempts[0].available) return
          const timer = setInterval(() => {
            if (inflight.current) return
            const current = dataRef.current
            if (!current) return
            read('execution', {
              reqId: task.reqId,
              planVersion: task.planVersion,
              taskId: task.taskId,
              offset: 0,
              limit: Math.max(100, (current.events || []).length),
            })
              .then((next) => {
                if (next.total > current.total) setIncoming(next)
                else {
                  setState((previous) =>
                    previous.data
                      ? {
                          phase: 'ready',
                          data: {
                            ...previous.data,
                            stages: next.stages,
                            run: next.run,
                            lastActivity: next.lastActivity,
                          },
                          error: '',
                        }
                      : previous,
                  )
                }
              })
              .catch(() => {})
          }, 4000)
          return () => clearInterval(timer)
        }, [paused, state.data && state.data.total, attemptId, props.active, task && task.taskId])

        const data = state.data
        if (state.phase === 'loading' && !data)
          return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
        if (state.phase === 'error' && !data)
          return h('div', { className: 'flb-error-inline', role: 'alert' }, state.error)
        if (!data) return h('div', { className: 'flb-side-empty' }, t('wb.noExecution'))
        const attempts = data.attempts || []
        const currentAttempt = attempts[0] || null
        const historical =
          attemptId && currentAttempt && currentAttempt.attemptId !== attemptId
            ? attempts.find((attempt) => attempt.attemptId === attemptId)
            : null
        const showEvents = !historical && currentAttempt && currentAttempt.available
        const events = data.events || []
        const stages = data.stages || []
        const test = data.test || {}
        const session = data.session || {}
        return h(
          'div',
          { className: 'flb-exec' },
          h(
            'div',
            { className: 'flb-exec-toolbar' },
            h('span', { className: 'flb-wb-title' }, t('wb.execution')),
            h(
              'span',
              { className: 'flb-wb-sub' },
              t('wb.executionTotal', { count: data.total || 0 }),
            ),
            h('div', { className: 'flb-wb-spacer' }),
            h(
              'button',
              {
                type: 'button',
                className: 'flb-filter',
                onClick: () => setPaused((value) => !value),
              },
              paused ? t('wb.resume') : t('wb.pause'),
            ),
            h(
              'button',
              { type: 'button', className: 'flb-filter', onClick: () => load(0, 100, true) },
              t('page.refresh'),
            ),
          ),
          incoming
            ? h(
                'div',
                { className: 'flb-exec-notice' },
                t('wb.newEvents') + ' · ' + t('wb.executionTotal', { count: incoming.total }),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => {
                      setState({ phase: 'ready', data: incoming, error: '' })
                      setIncoming(null)
                      requestAnimationFrame(() => {
                        if (scrollRef.current) scrollRef.current.scrollTop = scrollTop.current
                      })
                    },
                  },
                  t('page.refresh'),
                ),
              )
            : null,
          h(
            'div',
            { className: 'flb-exec-identity' },
            h(
              Kv,
              { label: t('wb.requirement') },
              data.reqId + ' · v' + (data.requirement ? data.requirement.version : '?'),
            ),
            h(Kv, { label: t('wb.planLabel') }, t('wb.plan', { plan: data.planVersion })),
            h(Kv, { label: t('wb.task') }, task.taskId + ' / v' + task.planVersion),
            h(Kv, { label: t('wb.attempt') }, attemptId || t('wb.missing')),
            h(Kv, { label: t('wb.session') }, session.dev || t('wb.sessionUnavailable')),
            h(Kv, { label: t('wb.started') }, formatMoment(data.startedAt)),
            h(Kv, { label: t('wb.lastActivity') }, formatMoment(data.lastActivity)),
          ),
          h(
            'div',
            { className: 'flb-exec-attempt' },
            h('span', { className: 'flb-wb-sub' }, t('wb.attempt')),
            h(
              'select',
              {
                value: attemptId,
                'aria-label': t('wb.attempt'),
                onChange: (event) => setAttemptId(event.target.value),
              },
              attempts.map((attempt) =>
                h(
                  'option',
                  { key: attempt.attemptId, value: attempt.attemptId },
                  attempt.label + (attempt.available ? '' : ' · ' + t('wb.missing')),
                ),
              ),
            ),
            session.dev
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-copy',
                    onClick: () => wbCopy(session.dev, t, setMessage),
                  },
                  t('wb.copy'),
                )
              : null,
            h('span', { className: 'flb-wb-sub' }, t('wb.attemptNote')),
          ),
          message ? h('div', { className: 'flb-card-action-message' }, message) : null,
          h(
            'div',
            { className: 'flb-exec-stages' },
            stages.map((stage) =>
              h(
                'div',
                { className: 'flb-exec-stage', key: stage.id },
                h('div', { className: 'flb-exec-stage-title' }, stage.label),
                h(
                  'div',
                  { className: 'flb-exec-stage-text' },
                  stage.id === 'dev'
                    ? (stage.state || '—') +
                        (stage.total ? ' · ' + t('wb.executionTotal', { count: stage.total }) : '')
                    : stage.id === 'review'
                      ? (stage.available ? stage.verdict || '—' : t('wb.missing')) +
                        (stage.sessionId ? ' · ' + stage.sessionId : '')
                      : stage.id === 'formal_test'
                        ? stage.available
                          ? t('wb.exitCode') +
                            ': ' +
                            (stage.exitCode === null ? '—' : stage.exitCode) +
                            (stage.durationMs !== null ? ' · ' + stage.durationMs + 'ms' : '')
                          : t('wb.missing')
                        : stage.delivered
                          ? t('wb.deliveredState') + ' · ' + formatMoment(stage.recordedAt)
                          : t('wb.missing'),
                ),
              ),
            ),
          ),
          historical
            ? h('div', { className: 'flb-exec-empty' }, t('wb.attemptUnavailable'))
            : showEvents
              ? h(
                  'div',
                  {
                    className: 'flb-exec-timeline',
                    ref: scrollRef,
                    onScroll: (event) => {
                      scrollTop.current = event.currentTarget.scrollTop
                    },
                  },
                  h(
                    'div',
                    { className: 'flb-wb-sub' },
                    t('wb.steps', { count: data.stepCount || 0 }),
                  ),
                  events.map((event) =>
                    h(
                      'div',
                      { className: 'flb-exec-event', key: event.id, 'data-kind': event.kind },
                      h(
                        'div',
                        { className: 'flb-exec-event-head' },
                        h(
                          'span',
                          { className: 'flb-exec-event-title' },
                          event.kind === 'tool'
                            ? t('wb.tool') + ' · ' + event.tool.name
                            : event.kind === 'phase'
                              ? event.title
                              : event.role === 'user'
                                ? t('wb.taskInput')
                                : t('wb.publicMessage'),
                        ),
                        h('time', { className: 'flb-exec-event-time' }, formatMoment(event.at)),
                      ),
                      event.kind === 'tool' && event.tool
                        ? h(
                            'div',
                            null,
                            h(
                              'div',
                              {
                                className: 'flb-exec-tool-status',
                                'data-error': event.tool.isError ? 'true' : undefined,
                              },
                              event.tool.status === 'completed'
                                ? t('wb.toolCompleted')
                                : event.tool.status === 'failed'
                                  ? t('wb.toolFailed')
                                  : t('wb.toolPending'),
                            ),
                            h(
                              'details',
                              null,
                              h('summary', null, t('wb.toolInput')),
                              h('pre', { className: 'flb-exec-pre' }, event.tool.input || '—'),
                            ),
                            h(
                              'details',
                              null,
                              h('summary', null, t('wb.toolOutput')),
                              h('pre', { className: 'flb-exec-pre' }, event.tool.output || '—'),
                            ),
                            event.tool.outputTruncated
                              ? h('div', { className: 'flb-wb-sub' }, t('wb.truncated'))
                              : null,
                          )
                        : event.text
                          ? event.role === 'user' || event.text.length > 500
                            ? h(
                                'details',
                                null,
                                h('summary', null, event.text.slice(0, 80)),
                                h('pre', { className: 'flb-exec-event-text' }, event.text),
                                event.textTruncated
                                  ? h('div', { className: 'flb-wb-sub' }, t('wb.truncated'))
                                  : null,
                              )
                            : h('pre', { className: 'flb-exec-event-text' }, event.text)
                          : null,
                    ),
                  ),
                  data.truncated
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'flb-card-action',
                          onClick: () => load(events.length, 100, false),
                        },
                        t('wb.loadMore') + ' · ' + t('wb.executionTotal', { count: data.total }),
                      )
                    : null,
                )
              : h(
                  'div',
                  { className: 'flb-exec-empty' },
                  t('wb.noExecution') +
                    ' ' +
                    (currentAttempt && currentAttempt.reason ? currentAttempt.reason : ''),
                ),
          h(
            'div',
            { className: 'flb-hier-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => wbCopy(data.reviewPath || '', t, setMessage),
              },
              t('wb.copy') + ' · ' + t('task.review'),
            ),
            test.path
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => wbCopy(test.path, t, setMessage),
                  },
                  t('wb.copy') + ' · ' + t('task.testLog'),
                )
              : null,
            h('span', { className: 'flb-wb-sub' }, t('task.reviewNote')),
          ),
        )
      }

      function RequirementActivity(props) {
        const t = props.t
        return h(
          'div',
          { className: 'flb-section' },
          props.tasks.length === 0
            ? h(
                'div',
                { className: 'flb-side-empty' },
                t('wb.activityEmpty'),
                props.requirement && props.requirement.blockedReason
                  ? h(
                      'div',
                      { className: 'flb-card-meta', style: { marginTop: '6px' } },
                      props.requirement.blockedReason,
                    )
                  : null,
              )
            : props.tasks.map((task) =>
                h(
                  'div',
                  { className: 'flb-list-item', key: task.taskId },
                  h(
                    'div',
                    { className: 'flb-hier-card-head' },
                    h('span', { className: 'flb-tree-kind' }, task.taskId),
                    h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state)),
                    h('span', { className: 'flb-wb-sub' }, formatMoment(task.lastActivity)),
                  ),
                  h('div', { className: 'flb-task-text' }, task.goal),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'flb-link-button',
                      onClick: () => props.onOpenTask(task.reqId, task.taskId, 'activity'),
                    },
                    t('wb.openExecution'),
                  ),
                ),
              ),
        )
      }

      function VersionPanel(props) {
        const t = props.t
        const requirement = props.requirement
        const detail = props.reqDetail
        const task = props.task
        return h(
          'div',
          { className: 'flb-section' },
          requirement
            ? h(
                'div',
                null,
                h('div', { className: 'flb-label' }, t('wb.versionHistory')),
                detail && detail.data && Array.isArray(detail.data.versions)
                  ? detail.data.versions.map((version) =>
                      h(
                        'div',
                        { className: 'flb-subsection', key: version.version },
                        h(
                          'div',
                          { className: 'flb-label' },
                          'v' + version.version + ' · ' + formatMoment(version.createdAt),
                        ),
                        h('div', { className: 'flb-task-text' }, version.text),
                      ),
                    )
                  : h('div', { className: 'flb-wb-sub' }, t('wb.loading')),
                h(
                  Kv,
                  { label: t('wb.approval') },
                  requirement.approval === 'approved'
                    ? t('wb.approved')
                    : requirement.approval === 'admitted'
                      ? t('requirement.approvalAdmitted')
                      : requirement.approval === 'stale'
                        ? t('wb.stale')
                        : t('requirement.approvalMissing'),
                ),
                h(
                  Kv,
                  { label: t('wb.planReview') },
                  requirement.planReview
                    ? `${t(`detail.verdict.${requirement.planReview.verdict}`)} · ${requirement.planReview.summary || '—'}`
                    : t('requirement.planReviewMissing'),
                ),
                h(
                  Kv,
                  { label: t('wb.verification') },
                  requirement.verification
                    ? [
                        t(`detail.verdict.${requirement.verification.verdict}`),
                        requirement.verification.fresh
                          ? t('detail.verificationFresh')
                          : t('detail.verificationStale'),
                        requirement.verification.summary || '—',
                      ].join(' · ')
                    : t('requirement.verificationMissing'),
                ),
                h(
                  Kv,
                  { label: t('wb.businessReview') },
                  requirement.businessReview
                    ? [
                        t(`detail.verdict.${requirement.businessReview.verdict}`),
                        requirement.businessReview.fresh
                          ? t('detail.verificationFresh')
                          : t('detail.verificationStale'),
                        requirement.businessReview.summary || '—',
                      ].join(' · ')
                    : t('wb.missing'),
                ),
                h(
                  Kv,
                  { label: t('wb.candidate') },
                  requirement.candidate
                    ? [
                        'v' + requirement.candidate.packageVersion,
                        String(requirement.candidate.artifactSha256 || '').slice(0, 16) + '…',
                        formatMoment(requirement.candidate.builtAt),
                      ].join(' · ')
                    : t('wb.missing'),
                ),
                h(
                  Kv,
                  { label: t('wb.deployment') },
                  requirement.deployment
                    ? [
                        requirement.deployment.state,
                        requirement.deployment.targetProfile,
                        'v' + requirement.deployment.runtimeVersion,
                        ...[].concat(requirement.deployment.failedChecks || []).slice(0, 2),
                      ].join(' · ')
                    : t('wb.missing'),
                ),
              )
            : null,
          task && props.taskDetail && props.taskDetail.data
            ? h(
                'div',
                { className: 'flb-section' },
                h('div', { className: 'flb-label' }, t('wb.failureRounds')),
                props.taskDetail.data.failureRounds.length === 0
                  ? h('div', { className: 'flb-wb-sub' }, t('wb.missing'))
                  : props.taskDetail.data.failureRounds.map((round) =>
                      h(
                        'div',
                        { className: 'flb-list-item', key: round.roundId },
                        h(
                          'div',
                          { className: 'flb-wb-sub' },
                          round.stage + ' · ' + formatMoment(round.occurredAt),
                        ),
                        h('div', { className: 'flb-task-text' }, round.summary),
                      ),
                    ),
              )
            : null,
          props.issue ? h('div', { className: 'flb-wb-sub' }, t('wb.attemptNote')) : null,
        )
      }

      function RequirementTests(props) {
        const t = props.t
        const detail = props.reqDetail
        if (!detail || detail.phase !== 'ready' || !detail.data) {
          return h('div', { className: 'flb-side-empty' }, t('wb.loading'))
        }
        const data = detail.data
        const artifacts = Array.isArray(data.artifacts) ? data.artifacts : []
        return h(
          'div',
          { className: 'flb-section' },
          h('div', { className: 'flb-wb-sub' }, t('wb.testsHint')),
          h('div', { className: 'flb-label' }, t('task.evidence')),
          artifacts.length === 0
            ? h('div', { className: 'flb-wb-sub' }, t('detail.noArtifacts'))
            : artifacts.map((artifact) =>
                h(
                  'div',
                  { className: 'flb-evidence', key: artifact.taskId },
                  h('div', { className: 'flb-label' }, artifact.taskId),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    'candidate: ' + artifact.candidateSha256,
                  ),
                  h('div', { className: 'flb-card-meta' }, 'test: ' + artifact.testEvidenceSha256),
                  h('div', { className: 'flb-card-meta' }, 'review: ' + artifact.reviewSha256),
                  h(
                    'div',
                    { className: 'flb-card-meta' },
                    t('detail.recordedAt') + ': ' + formatMoment(artifact.recordedAt),
                  ),
                ),
              ),
          data.acceptanceRecord && data.acceptanceRecord.accepted_at
            ? h(
                'div',
                { className: 'flb-section', style: { marginTop: '10px' } },
                h('div', { className: 'flb-label' }, t('detail.acceptanceRecord')),
                h(
                  'div',
                  { className: 'flb-task-text' },
                  t('detail.acceptedMeta', {
                    by: data.acceptanceRecord.accepted_by,
                    time: formatMoment(data.acceptanceRecord.accepted_at),
                    source: data.acceptanceRecord.acceptance_source || '—',
                  }),
                ),
              )
            : null,
        )
      }

      function DetailPane(props) {
        const t = props.t
        const selection = props.selection
        const requirement = props.requirement
        const selectionKind = selection.kind || 'requirement'
        const task = selectionKind === 'task' ? props.task : null
        const issueTask = selectionKind === 'issue' ? props.task : null
        const issue = selectionKind === 'issue' ? props.issue : null
        if (!requirement) {
          return h(
            'aside',
            { className: 'flb-side' },
            h('div', { className: 'flb-side-empty' }, t('wb.noSelection')),
          )
        }
        const kind = selectionKind
        const tabs = [
          ['overview', t('wb.overview')],
          ['relations', t('wb.relations')],
          ['activity', t('wb.activity')],
          ['tests', t('wb.tests')],
          ['changes', t('wb.changes')],
        ]
        const title = task ? task.goal : issue ? issue.title : requirement.title
        const state = task ? task.state : issue ? issue.kind : requirement.status
        const requirementData =
          props.reqDetail?.reqId === requirement.reqId ? props.reqDetail.data : null
        const productProgress = requirementData?.analysisProgress
        const requirementStatus = requirementData?.status ?? requirement.status
        const productStatus = unfinishedAnalysisStatus(t, productProgress)
        const executionTask = task || issueTask
        const stateChip = task
          ? h(Chip, { tone: wbStateTone(task.state) }, wbStateLabel(t, task.state))
          : issue
            ? h(
                Chip,
                { tone: ISSUE_TONES[issue.severity] || 'warn' },
                t(`issue.severity.${issue.severity}`),
              )
            : h(
                Chip,
                { tone: productStatus?.tone ?? REQUIREMENT_TONES[requirementStatus] ?? 'idle' },
                productStatus?.label ?? statusLabel(t, requirementStatus),
              )
        return h(
          'aside',
          { className: 'flb-side', 'aria-label': t(`wb.${kind}`) },
          h(
            'div',
            { className: 'flb-side-head' },
            h(
              'div',
              { className: 'flb-breadcrumb' },
              h(
                'button',
                { type: 'button', onClick: () => props.onOpenRequirement(requirement.reqId) },
                requirement.reqId,
              ),
              task ? h('span', null, '›') : null,
              task
                ? h(
                    'button',
                    {
                      type: 'button',
                      onClick: () => props.onOpenTask(task.reqId, task.taskId, 'overview'),
                    },
                    task.taskId,
                  )
                : null,
              issue ? h('span', null, '› ' + issue.issueId) : null,
            ),
            h(
              'div',
              { className: 'flb-hier-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'flb-side-close flb-mobile-back',
                  onClick: props.onBack,
                },
                t('wb.back'),
              ),
              h(
                'button',
                { type: 'button', className: 'flb-side-close', onClick: props.onToggleFull },
                props.fullDetail ? t('wb.backWorkbench') : t('wb.full'),
              ),
            ),
          ),
          h(
            'div',
            { className: 'flb-hier-card-head' },
            h('span', { className: 'flb-tree-kind' }, t(`wb.${kind}`)),
            stateChip,
            h(
              'span',
              { className: 'flb-tree-kind' },
              kind === 'requirement' ? requirement.reqId : task ? task.taskId : issue.issueId,
            ),
          ),
          h('h2', { className: 'flb-hier-title' }, title),
          kind === 'requirement'
            ? h(AnalysisProgressDetails, {
                t,
                progress: productProgress,
                key: productProgress?.requirementVersion,
              })
            : null,
          props.actionMessage
            ? h(
                'div',
                { className: 'flb-card-action-message', role: 'status' },
                props.actionMessage,
              )
            : null,
          kind === 'requirement'
            ? h(
                'div',
                { className: 'flb-detail-actions' },
                h(ActionButtons, {
                  t,
                  actions: requirementActions(requirement.actions, productProgress),
                  busy: props.busy,
                  onAction: (action) => props.onAction(requirement, action),
                }),
              )
            : kind === 'task'
              ? h(
                  'div',
                  { className: 'flb-hier-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'flb-card-action',
                      onClick: () => props.onOpenTask(task.reqId, task.taskId, 'activity'),
                    },
                    t('wb.openExecution'),
                  ),
                  props.taskDetail &&
                    props.taskDetail.data &&
                    props.taskDetail.data.retry &&
                    props.taskDetail.data.retry.allowed
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'flb-card-action',
                          disabled: Boolean(props.retry && props.retry.busy),
                          onClick: () => props.onRetry(task),
                        },
                        props.retry && props.retry.busy ? t('task.retrying') : t('task.retry'),
                      )
                    : null,
                )
              : h(
                  'div',
                  { className: 'flb-hier-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'flb-card-action',
                      onClick: () => props.onOpenRequirement(issue.reqId),
                    },
                    t('wb.openRequirement'),
                  ),
                  issueTask
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'flb-card-action',
                          onClick: () =>
                            props.onOpenTask(issueTask.reqId, issueTask.taskId, 'activity'),
                        },
                        t('wb.openExecution'),
                      )
                    : null,
                ),
          h(
            'div',
            { className: 'flb-side-tabs', role: 'tablist' },
            tabs.map(([key, label]) =>
              h(
                'button',
                {
                  type: 'button',
                  key,
                  role: 'tab',
                  className: 'flb-side-tab',
                  'aria-selected': props.tab === key,
                  onClick: () => props.onTab(key),
                },
                label,
              ),
            ),
          ),
          h(
            'div',
            { className: 'flb-side-body' },
            h(
              'div',
              { className: props.tab === 'activity' ? 'flb-exec-slot' : 'flb-hidden' },
              executionTask
                ? h(ExecutionProcess, {
                    t,
                    read: props.read,
                    task: executionTask,
                    active: props.tab === 'activity',
                  })
                : null,
            ),
            props.tab === 'activity'
              ? executionTask
                ? null
                : h(RequirementActivity, { t, tasks: props.tasks, onOpenTask: props.onOpenTask })
              : props.tab === 'overview'
                ? kind === 'requirement'
                  ? h(RequirementDetail, { t, detail: props.reqDetail, tasks: props.tasks })
                  : kind === 'task'
                    ? h(TaskOverview, {
                        t,
                        task,
                        detail: props.taskDetail,
                        retry: props.retry,
                        onRetry: props.onRetry,
                        onOpenExecution: props.onOpenTask,
                        onOpenRequirement: props.onOpenRequirement,
                      })
                    : h(IssueOverview, {
                        t,
                        issue,
                        task: issueTask,
                        onOpenTask: props.onOpenTask,
                        onOpenRequirement: props.onOpenRequirement,
                      })
                : props.tab === 'relations'
                  ? h(RelationsPanel, {
                      t,
                      requirement,
                      tasks: props.tasks,
                      current: task || issueTask || null,
                      onOpenTask: props.onOpenTask,
                    })
                  : props.tab === 'activity'
                    ? task
                      ? h(ExecutionProcess, {
                          t,
                          read: props.read,
                          task,
                          active: props.active,
                        })
                      : kind === 'issue' && issueTask
                        ? h(ExecutionProcess, {
                            t,
                            read: props.read,
                            task: issueTask,
                            active: props.active,
                          })
                        : h(RequirementActivity, {
                            t,
                            tasks: props.tasks,
                            requirement,
                            onOpenTask: props.onOpenTask,
                          })
                    : props.tab === 'tests'
                      ? task
                        ? h(TestsPanel, { t, detail: props.taskDetail })
                        : kind === 'issue' && issueTask
                          ? h(TestsPanel, { t, detail: props.taskDetail })
                          : h(RequirementTests, { t, reqDetail: props.reqDetail })
                      : h(VersionPanel, {
                          t,
                          requirement,
                          reqDetail: props.reqDetail,
                          task,
                          taskDetail: props.taskDetail,
                          issue,
                        }),
          ),
        )
      }

      function AllTasksPane(props) {
        const t = props.t
        return h(
          'main',
          { className: 'flb-main-pane' },
          h('h2', { className: 'flb-hier-title' }, t('tasks.title')),
          h('div', { className: 'flb-wb-sub' }, searchScopeText(t)),
          props.requirements.length === 0
            ? h('div', { className: 'flb-side-empty' }, t('wb.noMatch'))
            : props.requirements.map((requirement) => {
                const tasks = wbTasksOf(props.tasks, requirement)
                return h(
                  'section',
                  { key: requirement.reqId, style: { marginTop: '10px' } },
                  h(
                    'div',
                    { className: 'flb-wb-head' },
                    h('span', { className: 'flb-tree-kind' }, requirement.reqId),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-link-button',
                        onClick: () => props.onOpenRequirement(requirement.reqId),
                      },
                      requirement.title,
                    ),
                  ),
                  tasks.length > 0
                    ? tasks.map((task) =>
                        h(TaskRow, {
                          t,
                          key: task.taskId,
                          task,
                          tasks,
                          issue: wbIssueFor(props.issues, task),
                          selected: props.selectedTaskId === task.taskId,
                          onOpenTask: props.onOpenTask,
                          onOpenIssue: props.onOpenIssue,
                        }),
                      )
                    : h('div', { className: 'flb-wb-sub' }, t('wb.noExecutionHint')),
                )
              }),
        )
      }

      /** 需要处理队列：全项目待办按优先程度排列，下一步只给查看入口。 */
      /** 需要处理队列：服务端聚合分页，行给出原因、影响对象与一个查看动作。 */
      function QueuePane(props) {
        const t = props.t
        const rows = Array.isArray(props.rows) ? props.rows : []
        const loading = props.phase === 'loading' || props.phase === 'refreshing'
        return h(
          'main',
          { className: 'flb-queue' },
          h(
            'div',
            { className: 'flb-queue-head' },
            h(
              'button',
              { type: 'button', className: 'flb-link-button', onClick: props.onBack },
              t(props.from === 'tasks' ? 'queue.back.tasks' : 'queue.back.requirement'),
            ),
            h('h2', { className: 'flb-queue-title' }, t('queue.title')),
            h('span', { className: 'flb-muted' }, t('queue.scope', { count: props.total })),
          ),
          h(
            'div',
            { className: 'flb-queue-filters' },
            h('span', null, t('queue.filter.stage')),
            h(
              'label',
              { className: 'flb-queue-toggle' },
              h('input', {
                type: 'checkbox',
                checked: Boolean(props.blockedOnly),
                onChange: (event) => props.onBlockedOnly(event.target.checked),
              }),
              ' ' + t('queue.blockedOnly'),
            ),
            h(
              'button',
              { type: 'button', className: 'flb-link-button', onClick: props.onRefresh },
              t('page.refresh'),
            ),
          ),
          props.error ? h('div', { className: 'flb-error', role: 'alert' }, props.error) : null,
          rows.length === 0
            ? loading
              ? h('div', { className: 'flb-empty' }, t('queue.loading'))
              : h('div', { className: 'flb-empty' }, t('queue.empty'))
            : h(
                'table',
                { className: 'flb-queue-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    ['queue.priority', 'queue.reason', 'queue.target', 'queue.next'].map((key) =>
                      h('th', { key, scope: 'col' }, t(key)),
                    ),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row) =>
                    h(
                      'tr',
                      { key: row.key },
                      h(
                        'td',
                        { 'data-label': t('queue.priority') },
                        h(Chip, { tone: row.tone }, row.priorityLabel),
                      ),
                      h(
                        'td',
                        { 'data-label': t('queue.reason') },
                        row.reason,
                        row.detail ? h('div', { className: 'flb-muted' }, row.detail) : null,
                      ),
                      h(
                        'td',
                        { 'data-label': t('queue.target') },
                        row.target,
                        h('div', { className: 'flb-muted' }, row.stage),
                      ),
                      h(
                        'td',
                        { 'data-label': t('queue.next') },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'flb-card-action',
                            onClick: () => props.onOpen(row),
                          },
                          row.actionLabel,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          loading && rows.length > 0
            ? h('div', { className: 'flb-muted' }, t('queue.loading'))
            : null,
          props.hasMore
            ? h(
                'div',
                { className: 'flb-queue-more' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-card-action',
                    onClick: props.onLoadMore,
                    disabled: loading,
                  },
                  t('queue.more'),
                ),
              )
            : null,
        )
      }

      const OPS_STATE_TONE = {
        open: 'warn',
        diagnosed: 'warn',
        awaiting_decision: 'warn',
        recovering: 'warn',
        recovered: 'success',
        unresolved: 'error',
        closed: 'idle',
      }
      const OPS_SEVERITY_TONE = { critical: 'error', major: 'warn', minor: 'idle' }
      const OPS_MONITOR_TONE = {
        healthy: 'success',
        degraded: 'warn',
        critical: 'error',
        error: 'error',
        idle: 'idle',
      }

      const GATE_TONES = {
        pass: 'success',
        fail: 'error',
        skipped: 'warn',
        not_run: 'idle',
      }

      const RELIABILITY_WINDOW_KEYS = ['7d', '30d', '90d', 'all']

      function reliabilityPercent(value) {
        return typeof value === 'number' && Number.isFinite(value)
          ? `${Math.round(value * 10) / 10}%`
          : null
      }

      function reliabilityUnit(t, gate, value) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
        if (!gate.unit) return String(value)
        const key = 'reliability.unit.' + gate.unit
        const label = t(key)
        return `${value} ${label === key ? gate.unit : label}`
      }

      function reliabilityDuration(value) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
        if (value < 1000) return `${Math.round(value)}ms`
        if (value < 60000) return `${Math.round(value / 100) / 10}s`
        return `${Math.round((value / 60000) * 10) / 10}m`
      }

      function reliabilitySeconds(t, value) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          return t('reliability.runtime.mttrMissing')
        }
        if (value < 60) return t('reliability.duration.seconds', { value: Math.round(value) })
        if (value < 3600) {
          return t('reliability.duration.minutes', { value: Math.round(value / 60) })
        }
        return t('reliability.duration.hours', { value: Math.round((value / 3600) * 10) / 10 })
      }

      function reliabilityWeek(value) {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return value
        return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(
          2,
          '0',
        )}`
      }

      function ReliabilityKpi(props) {
        return h(
          'div',
          { className: 'flb-rel-kpi', 'data-tone': props.tone || 'idle' },
          h('div', { className: 'flb-rel-kpi-value' }, props.value),
          h('div', { className: 'flb-rel-kpi-label' }, props.label),
          props.note ? h('div', { className: 'flb-rel-kpi-note' }, props.note) : null,
        )
      }

      function ReliabilityBar(props) {
        const value =
          typeof props.value === 'number' && Number.isFinite(props.value) ? props.value : null
        const width = value === null ? 0 : Math.max(0, Math.min(100, value))
        return h(
          'div',
          {
            className: 'flb-rel-bar',
            role: 'progressbar',
            'aria-label': props.label,
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': value === null ? undefined : width,
            'data-empty': value === null ? 'true' : 'false',
          },
          props.threshold !== undefined && props.threshold !== null
            ? h('span', {
                className: 'flb-rel-bar-threshold',
                style: { left: `${Math.max(0, Math.min(100, props.threshold))}%` },
                'aria-hidden': 'true',
              })
            : null,
          h('div', {
            className: 'flb-rel-bar-fill',
            'data-tone': props.tone || 'brand',
            style: { width: `${width}%` },
          }),
        )
      }

      /** 8 周趋势：内联 SVG 柱状图 + 可展开数据表，不依赖颜色单独表达状态。 */
      function ReliabilityTrend(props) {
        const t = props.t
        const rows = Array.isArray(props.rows) ? props.rows : []
        const series = [
          {
            key: 'verificationPass',
            label: t('reliability.trend.verificationPass'),
            tone: 'success',
          },
          {
            key: 'verificationBlock',
            label: t('reliability.trend.verificationBlock'),
            tone: 'error',
          },
          { key: 'failureRounds', label: t('reliability.trend.failureRounds'), tone: 'warn' },
          {
            key: 'deploymentsVerified',
            label: t('reliability.trend.deploymentsVerified'),
            tone: 'brand',
          },
          {
            key: 'deploymentsFailed',
            label: t('reliability.trend.deploymentsFailed'),
            tone: 'error',
          },
        ]
        const total = (key) => rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0)
        const summary = t('reliability.trend.summary', {
          pass: total('verificationPass'),
          block: total('verificationBlock'),
          rounds: total('failureRounds'),
          verified: total('deploymentsVerified'),
          failed: total('deploymentsFailed'),
        })
        const hasSamples = series.some((item) => total(item.key) > 0)
        if (rows.length === 0 || !hasSamples) {
          return h('div', { className: 'flb-rel-empty' }, t('reliability.trend.noSamples'))
        }
        const width = 680
        const height = 170
        const left = 26
        const right = 6
        const top = 10
        const bottom = 26
        const plotWidth = width - left - right
        const plotHeight = height - top - bottom
        const group = plotWidth / rows.length
        const barWidth = Math.max(3, Math.min(9, (group - 8) / series.length))
        const max = Math.max(
          2,
          ...rows.flatMap((row) => series.map((item) => Number(row[item.key]) || 0)),
        )
        const ticks = [0, 0.5, 1].map((ratio) => ({
          ratio,
          value: Math.round(max * ratio),
          y: top + plotHeight - ratio * plotHeight,
        }))
        return h(
          'div',
          null,
          h(
            'svg',
            {
              className: 'flb-rel-chart',
              viewBox: `0 0 ${width} ${height}`,
              role: 'img',
              'aria-label': summary,
              preserveAspectRatio: 'none',
            },
            ticks.map((tick) =>
              h(
                'g',
                { key: `tick-${tick.ratio}` },
                h('line', {
                  className: 'flb-rel-chart-grid',
                  x1: left,
                  x2: width - right,
                  y1: tick.y,
                  y2: tick.y,
                }),
                h('text', { x: 0, y: tick.y + 3 }, String(tick.value)),
              ),
            ),
            rows.map((row, index) => {
              const groupStart =
                left +
                group * index +
                group / 2 -
                (series.length * barWidth + (series.length - 1) * 2) / 2
              return h(
                'g',
                { key: row.weekStart },
                series.map((item, seriesIndex) => {
                  const value = Number(row[item.key]) || 0
                  const barHeight = (value / max) * plotHeight
                  return h('rect', {
                    key: item.key,
                    x: groupStart + seriesIndex * (barWidth + 2),
                    y: top + plotHeight - barHeight,
                    width: barWidth,
                    height: barHeight,
                    rx: 1,
                    'data-tone': item.tone,
                  })
                }),
                h(
                  'text',
                  {
                    x: left + group * index + group / 2,
                    y: height - 8,
                    textAnchor: 'middle',
                  },
                  reliabilityWeek(row.weekStart),
                ),
              )
            }),
          ),
          h(
            'div',
            { className: 'flb-rel-legend' },
            series.map((item) =>
              h('span', { key: item.key }, h('i', { 'data-tone': item.tone }), item.label),
            ),
          ),
          h(
            'details',
            { className: 'flb-rel-trend-table' },
            h('summary', null, t('reliability.trend.table')),
            h(
              'table',
              { className: 'flb-rel-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, t('reliability.trend.week')),
                  series.map((item) => h('th', { key: item.key }, item.label)),
                ),
              ),
              h(
                'tbody',
                null,
                rows.map((row) =>
                  h(
                    'tr',
                    { key: row.weekStart },
                    h('td', null, reliabilityWeek(row.weekStart)),
                    series.map((item) =>
                      h('td', { key: item.key }, String(Number(row[item.key]) || 0)),
                    ),
                  ),
                ),
              ),
            ),
          ),
        )
      }

      function LibraryTopicNavigation({ t, directory, total, selected, selectedParent, parent, onSelect }) {
        const all = { id: '*', name: t('product.filter.topicAll'), count: total }
        const unclassified = { id: '', name: t('product.unclassified'), count: directory.unclassified }
        const showUnclassified = unclassified.count > 0 || selected === unclassified.id
        const button = (topic) => {
          const expanded = topic.children?.length ? selectedParent === topic.id : undefined
          return h(
            'button',
            {
              type: 'button',
              className: 'flb-library-topic',
              'aria-pressed': selected === topic.id,
              'aria-expanded': expanded,
              onClick: () => onSelect(expanded && selected === topic.id ? all.id : topic.id),
            },
            h(
              'span',
              { className: 'flb-library-topic-name' },
              expanded !== undefined
                ? h('span', { className: 'flb-library-topic-caret', 'aria-hidden': 'true' }, expanded ? '▾' : '▸')
                : null,
              h('span', null, topic.name),
            ),
            h('span', { className: 'flb-library-topic-count' }, String(topic.count)),
          )
        }
        const option = (topic) =>
          h('option', { value: topic.id, key: topic.id }, t('product.topicOption', topic))
        return h(
          'aside',
          { className: 'flb-library-topics', 'aria-label': t('product.topicsTitle') },
          h('div', { className: 'flb-library-topics-title' }, t('product.topicsTitle')),
          h(
            'ul',
            { className: 'flb-library-topic-list' },
            h('li', null, button(all)),
            ...directory.roots.map((topic) =>
              h(
                'li',
                { key: topic.id },
                button(topic),
                selectedParent === topic.id && topic.children.length
                  ? h(
                      'ul',
                      { className: 'flb-library-topic-list flb-library-topic-children' },
                      ...topic.children.map((child) => h('li', { key: child.id }, button(child))),
                    )
                  : null,
              ),
            ),
            showUnclassified ? h('li', null, button(unclassified)) : null,
          ),
          h(
            'select',
            {
              className: 'flb-library-topic-select',
              value: selectedParent,
              'aria-label': t('product.topicSelector'),
              onChange: (event) => onSelect(event.target.value),
            },
            option(all),
            ...directory.roots.map(option),
            showUnclassified ? option(unclassified) : null,
          ),
          parent?.children.length
            ? h(
                'select',
                {
                  className: 'flb-library-topic-select',
                  value: selected,
                  'aria-label': t('product.subtopicSelector'),
                  onChange: (event) => onSelect(event.target.value),
                },
                h('option', { value: parent.id }, t('product.subtopicsAll')),
                ...parent.children.map(option),
              )
            : null,
        )
      }

      /** 产品视图：只读展示当前需求库条目；默认只给摘要，正文按需展开。 */
      function ProductPane(props) {
        const t = props.t
        const read = props.read
        const [bodies, setBodies] = React.useState({})
        const [query, setQuery] = React.useState('')
        const [status, setStatus] = React.useState('confirmed')
        const [topic, setTopic] = React.useState('all')
        const [domain, setDomain] = React.useState('all')
        const [type, setType] = React.useState('all')
        const [offset, setOffset] = React.useState(0)
        const [openEntry, setOpenEntry] = React.useState('')
        const [rebuild, setRebuild] = React.useState(null)
        const [confirmState, setConfirmState] = React.useState(null)
        const rebuildTimer = React.useRef(null)
        const data = props.data || {}
        const entries = Array.isArray(data.entries) ? data.entries : []
        const warnings = Array.isArray(data.warnings) ? data.warnings : []
        const topics = data.facets?.topics ?? libraryTopics(entries)
        const types = data.facets?.types ?? libraryTypes(entries)
        const nodes = data.taxonomy?.nodes ?? []
        const domains = (parent, depth = 0) => nodes
          .filter((node) => node.parent === parent)
          .flatMap((node) => [{ ...node, depth }, ...domains(node.id, depth + 1)])
        const domainOptions = [
          { id: 'all', name: t('product.filter.all'), depth: 0 },
          ...domains(''),
          ...(data.taxonomy?.unclassified?.length
            ? [{ id: 'unclassified', name: t('product.unclassified'), depth: 0 }] : []),
        ]
        const domainName = (id) => domainOptions.find((option) => option.id === id)?.name ?? id
        const total = data.total ?? entries.length
        const limit = data.limit ?? 20
        const pageOffset = data.offset ?? 0
        const filterActive =
          query.trim() !== '' ||
          status !== 'confirmed' ||
          topic !== 'all' ||
          domain !== 'all' ||
          type !== 'all'
        const open = openEntry ? entries.find((entry) => entry.id === openEntry) || null : null

        React.useEffect(() => {
          if (typeof props.onQuery !== 'function') return undefined
          const timer = setTimeout(() => {
            props.onQuery({ query, status, topic, domain, type, offset, limit: 20 })
          }, 180)
          return () => clearTimeout(timer)
        }, [query, status, topic, domain, type, offset, props.onQuery])

        const updateFilter = (setter, value) => {
          setOffset(0)
          setOpenEntry('')
          setter(value)
        }

        React.useEffect(
          () => () => {
            if (rebuildTimer.current) clearInterval(rebuildTimer.current)
          },
          [],
        )

        // 切回产品页时恢复最近一次重建：运行中继续轮询，结束则显示结果。
        React.useEffect(() => {
          if (typeof read !== 'function') return undefined
          let alive = true
          read('library-rebuild-status', {})
            .then((run) => {
              if (!alive || !run) return
              setRebuild({ runId: run.runId, run })
              if (run.status === 'queued' || run.status === 'running') pollRebuild(run.runId)
            })
            .catch(() => undefined)
          return () => {
            alive = false
          }
        }, [])

        const clearRebuildTimer = () => {
          if (rebuildTimer.current) clearInterval(rebuildTimer.current)
          rebuildTimer.current = null
        }

        // 重建在后台运行：点击后按运行 id 轮询，结束后刷新库列表。
        const pollRebuild = (runId) => {
          if (typeof read !== 'function') return
          clearRebuildTimer()
          const tick = () => {
            read('library-rebuild-status', { runId })
              .then((run) => {
                setRebuild({ runId, run })
                if (
                  run.status === 'done' ||
                  run.status === 'failed' ||
                  run.status === 'cancelled'
                ) {
                  clearRebuildTimer()
                  if (run.status === 'done' && typeof props.onRebuildDone === 'function') {
                    props.onRebuildDone()
                  }
                }
              })
              .catch((error) => {
                clearRebuildTimer()
                setRebuild({ runId, phase: 'error', error: error.message || String(error) })
              })
          }
          tick()
          rebuildTimer.current = setInterval(tick, 2000)
        }

        const startRebuild = (resumeFrom) => {
          if (typeof read !== 'function') return
          setRebuild({ phase: 'starting' })
          read('library-rebuild-run', resumeFrom ? { resumeFrom } : {})
            .then((started) => {
              setRebuild({ runId: started.runId, run: started.status })
              pollRebuild(started.runId)
            })
            .catch((error) => setRebuild({ phase: 'error', error: error.message || String(error) }))
        }

        const cancelRebuild = () => {
          const runId = rebuild && rebuild.runId
          if (!runId || typeof read !== 'function') return
          read('library-rebuild-cancel', { runId }).catch(() => undefined)
        }

        // 一次授权整批确认本轮草稿，减少逐条操作；来源与日期写进条目头。
        const confirmRebuild = () => {
          const runId = rebuild && rebuild.runId
          if (!runId || typeof read !== 'function') return
          setConfirmState({ phase: 'loading' })
          read('library-rebuild-confirm', { runId })
            .then((result) => {
              setConfirmState({
                phase: 'done',
                confirmed: Array.isArray(result.confirmed) ? result.confirmed.length : 0,
                skipped: Array.isArray(result.skipped) ? result.skipped.length : 0,
              })
              if (typeof props.onRebuildDone === 'function') props.onRebuildDone()
            })
            .catch((error) =>
              setConfirmState({ phase: 'error', error: error.message || String(error) }),
            )
        }

        const rebuildRunning =
          rebuild !== null &&
          (rebuild.phase === 'starting' ||
            Boolean(
              rebuild.run && (rebuild.run.status === 'queued' || rebuild.run.status === 'running'),
            ))

        const rebuildStatusText = (() => {
          if (!rebuild) return ''
          if (rebuild.phase === 'error') return `${t('product.rebuild.failed')}：${rebuild.error}`
          if (rebuild.phase === 'starting') return t('product.rebuild.starting')
          const run = rebuild.run
          if (!run) return ''
          if (run.status === 'queued' || run.status === 'running') {
            if (run.stage === 'synthesize' && run.batches > 0) {
              return t('product.rebuild.current', {
                index: Math.min(run.batchesDone + 1, run.batches),
                total: run.batches,
                materials: run.materials,
              })
            }
            return t('product.rebuild.progress', {
              stage: t(`product.rebuild.stage.${run.stage}`),
              done: run.batchesDone,
              total: run.batches,
              materials: run.materials,
            })
          }
          if (run.status === 'done') {
            return t('product.rebuild.done', {
              published: run.published,
              conflicts: run.conflicts,
              unresolved: run.unresolved,
            })
          }
          if (run.status === 'cancelled') return t('product.rebuild.cancelled')
          return `${t('product.rebuild.failed')}${run.error ? `：${run.error}` : ''}`
        })()

        const rebuildBatchLog = (() => {
          const raw = rebuild && rebuild.run && rebuild.run.batchLogJson
          if (typeof raw !== 'string' || !raw) return []
          try {
            const parsed = JSON.parse(raw)
            return Array.isArray(parsed) ? parsed : []
          } catch {
            return []
          }
        })()

        // 正文只在第一次展开时读取；失败后再次点击可重试。
        const loadBody = (entry) => {
          if (typeof read !== 'function') return
          const current = bodies[entry.id]
          if (current && (current.phase === 'loading' || current.phase === 'ready')) return
          setBodies((previous) => ({ ...previous, [entry.id]: { phase: 'loading' } }))
          read('library-entry', { entryId: entry.id })
            .then((value) => {
              setBodies((previous) => ({
                ...previous,
                [entry.id]: {
                  phase: 'ready',
                  content: typeof value.content === 'string' ? value.content : '',
                  ref: typeof value.ref === 'string' ? value.ref : '',
                },
              }))
            })
            .catch((error) => {
              setBodies((previous) => ({
                ...previous,
                [entry.id]: { phase: 'error', error: error.message || String(error) },
              }))
            })
        }

        const openWindow = (entry) => {
          setOpenEntry(entry.id)
          loadBody(entry)
        }
        const closeWindow = () => setOpenEntry('')

        const bodyBlock = (entry) => {
          const state = bodies[entry.id]
          if (!state || state.phase === 'loading') {
            return h(
              'div',
              { className: 'flb-product-body' },
              h('div', { className: 'flb-product-meta' }, t('product.body.loading')),
            )
          }
          if (state.phase === 'error') {
            return h(
              'div',
              { className: 'flb-product-body' },
              h(
                'div',
                { className: 'flb-product-error' },
                t('product.body.error'),
                '：',
                state.error,
              ),
            )
          }
          return h(
            'div',
            { className: 'flb-product-body' },
            entry.ref
              ? h('div', { className: 'flb-product-meta' }, t('product.body.ref'), '：', entry.ref)
              : null,
            h('pre', { className: 'flb-product-body-text' }, state.content),
          )
        }

        if (!props.data) {
          return h(
            'main',
            { className: 'flb-main-pane flb-product-pane' },
            props.error
              ? h(
                  'div',
                  { className: 'flb-product-error' },
                  t('product.error'),
                  '：',
                  props.error,
                  props.onRetry
                    ? h(
                        'button',
                        { type: 'button', className: 'flb-card-action', onClick: props.onRetry },
                        t('product.retry'),
                      )
                    : null,
                )
              : h('div', { className: 'flb-empty' }, t('product.loading')),
          )
        }
        return h(
          'main',
          { className: 'flb-product-pane' },
          h(
            'div',
            { className: 'flb-product-head' },
            h(
              'div',
              { className: 'flb-product-head-text' },
              h('h2', { className: 'flb-product-title' }, t('product.title')),
              data.facets ? h('p', { className: 'flb-muted' }, t('product.indexSummary', data.facets)) : null,
              data.facets?.updatedAt ? h('div', { className: 'flb-product-meta' },
                t('product.updatedAt') + ' ' + formatMoment(data.facets.updatedAt)) : null,
              h('div', { className: 'flb-muted' }, t('product.subtitle')),
            ),
            h(
              'div',
              { className: 'flb-product-rebuild' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'flb-card-action',
                  disabled: rebuild !== null && rebuild.phase === 'starting',
                  onClick: rebuildRunning ? cancelRebuild : () => startRebuild(),
                },
                rebuildRunning ? t('product.rebuild.cancel') : t('product.rebuild.start'),
              ),
              !rebuildRunning && data.rebuild?.runId && data.rebuild.remainingMaterials > 0
                ? h('button', {
                    type: 'button',
                    className: 'flb-card-action',
                    disabled: rebuild?.phase === 'starting',
                    onClick: () => startRebuild(data.rebuild.runId),
                  }, t('product.rebuild.resume', { count: data.rebuild.remainingMaterials }))
                : null,
              rebuildStatusText
                ? h('div', { className: 'flb-product-rebuild-status' }, rebuildStatusText)
                : null,
              rebuild && rebuild.run && rebuild.run.status === 'done' && rebuild.run.published > 0
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'flb-card-action',
                      disabled: confirmState !== null && confirmState.phase === 'loading',
                      onClick: confirmRebuild,
                    },
                    t('product.rebuild.confirm'),
                  )
                : null,
              confirmState
                ? h(
                    'div',
                    { className: 'flb-product-rebuild-status' },
                    confirmState.phase === 'loading'
                      ? t('product.rebuild.confirming')
                      : confirmState.phase === 'error'
                        ? `${t('product.rebuild.confirmError')}：${confirmState.error}`
                        : t('product.rebuild.confirmed', {
                            count: confirmState.confirmed,
                            skipped: confirmState.skipped,
                          }),
                  )
                : null,
              rebuildBatchLog.length > 0
                ? h(
                    'details',
                    { className: 'flb-product-rebuild-process' },
                    h(
                      'summary',
                      null,
                      `${t('product.rebuild.process')}（${rebuildBatchLog.length}）`,
                    ),
                    h(
                      'ul',
                      { className: 'flb-product-rebuild-batches' },
                      rebuildBatchLog.map((batch) =>
                        h(
                          'li',
                          { key: `rebuild-batch-${batch.index}`, 'data-status': batch.status },
                          batch.status === 'failed'
                            ? t('product.rebuild.batch.failed', {
                                index: batch.index,
                                error: batch.error,
                              })
                            : t('product.rebuild.batch', {
                                index: batch.index,
                                materials: batch.materials,
                                candidates: batch.candidates,
                                seconds: (Number(batch.durationMs) / 1000).toFixed(1),
                              }),
                        ),
                      ),
                    ),
                  )
                : rebuildRunning
                  ? h(
                      'div',
                      { className: 'flb-product-rebuild-process' },
                      t('product.rebuild.process.empty'),
                    )
                  : null,
            ),
          ),
          data.stale ? h('p', { className: 'flb-product-warnings', role: 'status' }, t('product.indexStale')) : null,
          warnings.length > 0
            ? h(
                'div',
                { className: 'flb-product-warnings' },
                t('product.warnings'),
                '：',
                warnings.join('；'),
              )
            : null,
          h(
            'div',
            { className: 'flb-library', 'data-reading': Boolean(open) },
            h(
              'aside',
              { className: 'flb-library-topics', 'aria-label': t('product.filter.domain') },
              h('div', { className: 'flb-library-topics-title' }, t('product.filter.domain')),
              ...domainOptions.map((option) =>
                h('button', {
                  type: 'button',
                  key: option.id,
                  className: 'flb-library-topic',
                  'aria-pressed': domain === option.id,
                  style: { paddingInlineStart: 8 + option.depth * 12 },
                  onClick: () => updateFilter(setDomain, option.id),
                }, h('span', null, option.name)),
              ),
              h(
                'select',
                {
                  className: 'flb-library-topic-select',
                  value: domain,
                  'aria-label': t('product.filter.domain'),
                  onChange: (event) => updateFilter(setDomain, event.target.value),
                },
                ...domainOptions.map((option) =>
                  h('option', { value: option.id, key: option.id },
                    option.depth ? '　'.repeat(option.depth) + option.name : option.name),
                ),
              ),
            ),
            h(
              'div',
              { className: 'flb-library-main' },
              h(
                'div',
                { className: 'flb-library-toolbar' },
                h(
                  'label',
                  { className: 'flb-search flb-library-search' },
                  h('input', {
                    type: 'search',
                    value: query,
                    placeholder: t('product.search'),
                    'aria-label': t('product.searchLabel'),
                    onChange: (event) => updateFilter(setQuery, event.target.value),
                  }),
                ),
                h(
                  'label',
                  { className: 'flb-library-status' },
                  h('span', { className: 'flb-muted' }, t('product.filter.status')),
                  h(
                    'select',
                    { value: status, onChange: (event) => updateFilter(setStatus, event.target.value) },
                    ...[
                      ['current', t('product.filter.current')],
                      ['all', t('product.filter.all')],
                      ['confirmed', t('product.status.confirmed')],
                      ['draft', t('product.status.draft')],
                      ['superseded', t('product.status.superseded')],
                    ].map(([value, label]) => h('option', { value, key: value }, label)),
                  ),
                ),
                h(
                  'label',
                  { className: 'flb-library-status' },
                  h('span', { className: 'flb-muted' }, t('product.topicsTitle')),
                  h(
                    'select',
                    { value: topic, onChange: (event) => updateFilter(setTopic, event.target.value) },
                    h('option', { value: 'all' }, t('product.filter.topicAll')),
                    ...topics.map((value) => h('option', { value, key: value }, value)),
                  ),
                ),
                h(
                  'label',
                  { className: 'flb-library-status' },
                  h('span', { className: 'flb-muted' }, t('product.filter.type')),
                  h(
                    'select',
                    { value: type, onChange: (event) => updateFilter(setType, event.target.value) },
                    h('option', { value: 'all' }, t('product.filter.all')),
                    ...types.map((value) => h('option', { value, key: value }, t(`product.kind.${value}`))),
                  ),
                ),
                h(
                  'span',
                  { className: 'flb-muted' },
                  t('product.count', { count: total }),
                ),
              ),
              data.rebuild?.runId
                ? h('details', { className: 'flb-product-rebuild-record' },
                    h('summary', null, t('product.rebuild.report')),
                    h('ul', null, ...(data.rebuild.domains?.materials ?? []).map(({ domainId, count }) =>
                      h('li', { key: domainId }, t('product.rebuild.materials', {
                        domain: domainName(domainId) || t('product.unclassified'), count,
                      })),
                    )),
                    ...(data.rebuild.errors ?? []).map((error, index) =>
                      h('p', { key: index, className: 'flb-product-warnings' }, error),
                    ),
                  )
                : null,
              data.rebuild &&
                Array.isArray(data.rebuild.mergeSuggestions) &&
                data.rebuild.mergeSuggestions.length > 0
                ? h(
                    'div',
                    { className: 'flb-block-warn' },
                    h('div', { className: 'flb-label' }, t('product.suggestions')),
                    ...data.rebuild.mergeSuggestions.map((item) =>
                      h(
                        'div',
                        { className: 'flb-muted', key: `${item.id}-${item.matchedId}` },
                        `${item.id} → ${item.matchedId} · ${item.kind}：${item.reason}`,
                      ),
                    ),
                  )
                : null,
              entries.length === 0
                ? h(
                    'div',
                    { className: 'flb-empty' },
                    h('div', null, filterActive ? t('product.noMatch') : t('product.empty')),
                    filterActive
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'flb-card-action',
                            onClick: () => {
                              setQuery('')
                              setStatus('confirmed')
                              setTopic('all')
                              setDomain('all')
                              setType('all')
                              setOffset(0)
                            },
                          },
                          t('product.clear'),
                        )
                      : null,
                  )
                : h(
                    'div',
                    { className: 'flb-product-list' },
                    ...entries.map((entry) =>
                      h(
                        'article',
                        {
                          key: entry.id,
                          className: 'flb-product-card',
                          'data-selected': open?.id === entry.id,
                          title: t('product.dblclick'),
                          onDoubleClick: () => openWindow(entry),
                        },
                        h(
                          'div',
                          { className: 'flb-product-card-head' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'flb-product-card-title',
                              onClick: () => openWindow(entry),
                            },
                            entry.title,
                          ),
                          h(
                            'span',
                            { className: 'flb-product-badge', 'data-status': entry.status },
                            t(`product.status.${entry.status}`),
                            entry.domain ? ` · ${domainName(entry.domain)}` : '',
                            entry.type ? ` · ${t(`product.kind.${entry.type}`)}` : '',
                          ),
                          entry.always
                            ? h('span', { className: 'flb-product-badge' }, t('product.always'))
                            : null,
                        ),
                        h('div', { className: 'flb-product-summary' }, entry.summary),
                        h(
                          'div',
                          { className: 'flb-product-meta' },
                          `${
                            entry.topics && entry.topics.length > 0
                              ? entry.topics.join('、')
                              : t('product.noTopic')
                          } · ${t('product.updatedAt')} ${entry.updatedAt}`,
                        ),
                        h(
                          'div',
                          { className: 'flb-product-actions' },
                          h(
                            'button',
                            {
                              type: 'button',
                              className: 'flb-link-button',
                              onClick: () => openWindow(entry),
                            },
                            t('product.open'),
                          ),
                        ),
                      ),
                    ),
                  ),
              total > limit
                ? h('nav', { className: 'flb-library-pagination', 'aria-label': t('product.count', { count: total }) },
                    h('button', {
                      className: 'flb-card-action', type: 'button', disabled: pageOffset === 0,
                      onClick: () => { setOpenEntry(''); setOffset(Math.max(0,pageOffset - limit)) },
                    }, t('product.previousPage')),
                    h('span', { role: 'status', className: 'flb-muted' },
                      t('product.page', { from: pageOffset + 1, to: Math.min(total,pageOffset+limit), total })),
                    h('button', {
                      className: 'flb-card-action', type: 'button', disabled: pageOffset + limit >= total,
                      onClick: () => { setOpenEntry(''); setOffset(pageOffset + limit) },
                    }, t('product.nextPage')),
                  )
                : null,
            ),
            open
              ? h(
                  'aside',
                  { className: 'flb-library-detail', 'aria-label': t('product.detail') },
                h(
                  'div',
                  { className: 'flb-library-detail-panel' },
                  h(
                    'div',
                    { className: 'flb-overlay-head' },
                    h('span', { className: 'flb-overlay-kind' }, t('product.detail')),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-overlay-close',
                        onClick: closeWindow,
                        autoFocus: true,
                      },
                      t('overlay.close'),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'flb-product-window' },
                    h('h2', { className: 'flb-product-title' }, open.title),
                    h(
                      'div',
                      { className: 'flb-product-card-head' },
                      h(
                        'span',
                        { className: 'flb-product-badge', 'data-status': open.status },
                        t(`product.status.${open.status}`),
                      ),
                      h('span', { className: 'flb-product-id' }, open.id),
                    ),
                    h(
                      'div',
                      { className: 'flb-product-meta' },
                      `${
                        open.topics && open.topics.length > 0
                          ? open.topics.join('、')
                          : t('product.noTopic')
                      } · ${t('product.updatedAt')} ${open.updatedAt} · ${t('product.source')} ${open.source}`,
                    ),
                    bodyBlock(open),
                    open.ref
                      ? h(
                          'div',
                          { className: 'flb-product-meta' },
                          `${t('product.ref')}：${open.ref}`,
                        )
                      : null,
                  ),
                ),
              )
            : null,
          ),
        )
      }
      /** 代码可靠性视图：质量快照 + 只读运行记录；没有快照时局部降级，不清空整页。 */
      function ReliabilityPane(props) {
        const t = props.t
        const report = props.data
        const [compareCurrent, setCompareCurrent] = React.useState(0)
        const [compareBaseline, setCompareBaseline] = React.useState(1)
        if (!report) {
          return h(
            'main',
            { className: 'flb-main-pane flb-rel-pane' },
            props.error
              ? h(
                  'div',
                  { className: 'flb-rel-error' },
                  t('reliability.error'),
                  '：',
                  props.error,
                  props.onRetry
                    ? h(
                        'button',
                        { type: 'button', className: 'flb-card-action', onClick: props.onRetry },
                        t('reliability.retry'),
                      )
                    : null,
                )
              : h('div', { className: 'flb-empty' }, t('reliability.loading')),
          )
        }
        const snapshot = report.snapshot || {}
        const runtime = report.runtime || {}
        const availability = snapshot.availability || 'missing'
        const gates = Array.isArray(snapshot.gates) ? snapshot.gates : []
        const tests = snapshot.tests || null
        const coverage = snapshot.coverage || null
        const keyCoverage = snapshot.keyCoverage || null
        const mutation = snapshot.mutation || null
        const budgets = snapshot.budgets || null
        const snapshotMissing = availability === 'missing'
        const snapshotInvalid = availability === 'invalid'
        const snapshotStale = availability === 'stale'
        const qualityReady = !snapshotMissing && !snapshotInvalid
        const unavailableValue = snapshotInvalid
          ? t('reliability.value.unavailable')
          : t('reliability.value.notCollected')

        const gateCounts = { pass: 0, fail: 0, skipped: 0, not_run: 0 }
        for (const gate of gates) {
          if (Object.hasOwn(gateCounts, gate.status)) gateCounts[gate.status] += 1
        }
        const gateDenominator = gateCounts.pass + gateCounts.fail
        const gateSummaryText = t('reliability.gates.summary', {
          pass: gateCounts.pass,
          fail: gateCounts.fail,
          skipped: gateCounts.skipped,
          notRun: gateCounts.not_run,
        })
        const gateValue =
          snapshotMissing || snapshotInvalid
            ? unavailableValue
            : gateDenominator === 0
              ? t('reliability.value.none')
              : `${gateCounts.pass}/${gateDenominator}`
        const gateTone =
          snapshotMissing || snapshotInvalid
            ? 'idle'
            : gateCounts.fail > 0
              ? 'error'
              : gateCounts.pass + gateCounts.fail + gateCounts.skipped + gateCounts.not_run ===
                  gateCounts.pass
                ? 'success'
                : 'warn'

        const testValue = tests
          ? tests.passed === null || tests.passed === undefined
            ? '—'
            : String(tests.passed)
          : unavailableValue
        const testNote = tests
          ? t('reliability.tests.summary', {
              passed: tests.passed === null ? '—' : tests.passed,
              failed: tests.failed === null ? '—' : tests.failed,
              skipped: tests.skipped === null ? '—' : tests.skipped,
              files: tests.files === null ? '—' : tests.files,
            })
          : ''
        const testTone = tests ? ((tests.failed || 0) > 0 ? 'error' : 'success') : 'idle'

        const lineValue = coverage ? reliabilityPercent(coverage.lines) : null
        const lineThreshold = coverage ? coverage.thresholds.lines : 0
        const lineTone =
          lineValue === null ? 'idle' : (coverage.lines ?? 0) >= lineThreshold ? 'success' : 'warn'
        const mutationValue = mutation
          ? mutation.score === null
            ? t('reliability.value.none')
            : `${mutation.score}%`
          : snapshotMissing || snapshotInvalid
            ? unavailableValue
            : t('reliability.value.notRun')
        const mutationTone = mutation
          ? mutation.score === null
            ? 'idle'
            : mutation.score >= mutation.thresholds.break
              ? 'success'
              : mutation.score >= mutation.thresholds.low
                ? 'warn'
                : 'error'
          : 'idle'

        const verification = runtime.verification || { pass: 0, total: 0, rate: null }
        const firstPass = runtime.firstPassVerification || { pass: 0, total: 0, rate: null }
        const businessReview = runtime.businessReview || { pass: 0, total: 0, rate: null }
        const deployment = runtime.deployment || { pass: 0, total: 0, rate: null }
        const failureRounds = runtime.failureRounds || {
          total: 0,
          requirements: 0,
          perRequirement: null,
          byStage: {},
        }
        const tasks = runtime.tasks || {
          total: 0,
          delivered: 0,
          failed: 0,
          blocked: 0,
          awaitingUser: 0,
          running: 0,
        }
        const ops = runtime.ops || {
          opened: 0,
          closed: 0,
          recovered: 0,
          unresolved: 0,
          mttrSeconds: null,
        }
        const events = Array.isArray(runtime.recentEvents) ? runtime.recentEvents : []
        const deploymentFailures = Array.isArray(runtime.deploymentFailures)
          ? runtime.deploymentFailures
          : []
        const deploymentIntents = runtime.deploymentIntents || {
          verified: 0,
          failed: 0,
          rolledBack: 0,
          pending: 0,
        }
        const trend = Array.isArray(runtime.trend) ? runtime.trend : []
        const history = report.history || {}
        const samples = Array.isArray(history.samples) ? history.samples : []
        const snapshotHistory = Array.isArray(history.snapshots) ? history.snapshots : []
        const rates = [verification, firstPass, businessReview, deployment]
        const hasSamples = rates.some((rate) => (rate.total || 0) > 0)
        const warnings = Array.isArray(report.warnings) ? [...new Set(report.warnings)] : []
        const ratesNote = t('reliability.runtime.ratesNote')
        const smallSample = rates.some((rate) => (rate.total || 0) > 0 && (rate.total || 0) < 5)
        const verdict = reliabilityVerdict(report)
        const verdictDetail = (() => {
          if (verdict.code === 'failed') {
            const parts = []
            if (verdict.failedGates > 0)
              parts.push(t('reliability.verdict.gatesPart', { count: verdict.failedGates }))
            if (verdict.failedTests > 0)
              parts.push(t('reliability.verdict.testsPart', { count: verdict.failedTests }))
            if (verdict.lowCoverage > 0)
              parts.push(t('reliability.verdict.coveragePart', { count: verdict.lowCoverage }))
            return parts.join(t('reliability.verdict.join'))
          }
          if (verdict.code === 'stale') return t('reliability.verdict.staleHint')
          if (verdict.code === 'invalid') return t('reliability.verdict.invalidHint')
          if (verdict.code === 'pass') return t('reliability.verdict.passHint')
          return t('reliability.verdict.missingHint')
        })()

        const rateCard = (label, rate, threshold) => {
          const value =
            typeof rate.rate === 'number' ? `${rate.rate}%` : t('reliability.value.none')
          const total = rate.total || 0
          const note =
            total === 0
              ? ratesNote
              : total < 5
                ? t('reliability.sampleSmall', { count: total })
                : t('reliability.sample', { count: total })
          return h(
            'div',
            { className: 'flb-rel-rate', 'data-tone': reliabilityRateTone(rate, threshold) },
            h('div', { className: 'flb-rel-rate-value' }, value),
            h('div', { className: 'flb-rel-rate-label' }, label),
            h('div', { className: 'flb-rel-rate-note' }, note),
          )
        }

        const stages = failureRounds.byStage || {}
        const stageNames = [
          'planning',
          'implementation_review',
          'formal_test',
          'interrupted',
          'verification',
          'business_review',
          'user_acceptance',
        ]
        const maxStage = Math.max(1, ...stageNames.map((name) => Number(stages[name]) || 0))
        const recoveryRate =
          (ops.closed || 0) > 0 ? Math.round(((ops.recovered || 0) / ops.closed) * 1000) / 10 : null

        const measurement = report.measurement || {
          asOf: report.generatedAt,
          commit: '',
          branch: '',
          source: 'current',
        }
        const measurementMeta =
          measurement.source === 'snapshot'
            ? t('reliability.measurement.meta', {
                branch: measurement.branch || '—',
                commit: shortSha(measurement.commit),
                time: formatMoment(measurement.asOf),
              })
            : t('reliability.measurement.current', {
                time: formatMoment(measurement.asOf),
              })
        const windowText =
          report.window && report.window.from
            ? t('reliability.window.range', {
                from: formatMoment(report.window.from),
                to: formatMoment(report.window.to),
              })
            : t('reliability.window.allRange', {
                to: formatMoment(report.window && report.window.to),
              })

        const coverageRows = coverage
          ? [
              ['lines', coverage.lines, coverage.thresholds.lines],
              ['statements', coverage.statements, coverage.thresholds.statements],
              ['functions', coverage.functions, coverage.thresholds.functions],
              ['branches', coverage.branches, coverage.thresholds.branches],
            ]
          : []

        const rateCell = (rate) => (rate && typeof rate.rate === 'number' ? `${rate.rate}%` : '—')
        const historyTable = (headers, rows) =>
          h(
            'div',
            { className: 'flb-rel-table-wrap' },
            h(
              'table',
              { className: 'flb-rel-table' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  headers.map((header) => h('th', { key: header }, header)),
                ),
              ),
              h(
                'tbody',
                null,
                rows.map((cells, index) =>
                  h(
                    'tr',
                    { key: index },
                    cells.map((cell, cellIndex) => h('td', { key: cellIndex }, cell)),
                  ),
                ),
              ),
            ),
          )
        const sampleRows = samples.map((sample) => [
          formatMoment(sample.sampledAt),
          sample.commit ? `${shortSha(sample.commit)} · ${formatMoment(sample.asOf)}` : '—',
          rateCell(sample.verification),
          rateCell(sample.firstPassVerification),
          rateCell(sample.businessReview),
          rateCell(sample.deployment),
          String((sample.failureRounds && sample.failureRounds.total) || 0),
          String((sample.ops && sample.ops.unresolved) || 0),
        ])
        const snapshotRows = snapshotHistory.map((point) => {
          const gates = point.gates || { pass: 0, fail: 0 }
          return [
            formatMoment(point.generatedAt),
            `${shortSha(point.commit)}${point.dirty ? ' *' : ''}`,
            `${gates.pass}/${Number(gates.pass) + Number(gates.fail)}`,
            point.tests
              ? `${point.tests.passed === null ? '—' : point.tests.passed}/${
                  point.tests.total === null ? '—' : point.tests.total
                }`
              : '—',
            point.coverage ? reliabilityPercent(point.coverage.lines) || '—' : '—',
            point.mutation && typeof point.mutation.score === 'number'
              ? `${point.mutation.score}%`
              : '—',
          ]
        })
        const samplesLimit = Number(history.sampleLimit) || samples.length
        const snapshotsLimit = Number(history.snapshotHistoryLimit) || snapshotHistory.length

        return h(
          'main',
          { className: 'flb-main-pane flb-rel-pane' },
          props.error
            ? h(
                'div',
                { className: 'flb-rel-error' },
                t('reliability.error'),
                '：',
                props.error,
                props.onRetry
                  ? h(
                      'button',
                      { type: 'button', className: 'flb-card-action', onClick: props.onRetry },
                      t('reliability.retry'),
                    )
                  : null,
              )
            : null,
          h(
            'div',
            { className: 'flb-rel-head' },
            h('span', { className: 'flb-rel-head-title' }, t('reliability.title')),
            h(
              Chip,
              {
                tone: snapshotStale
                  ? 'warn'
                  : snapshotMissing || snapshotInvalid
                    ? 'idle'
                    : 'success',
              },
              t(
                snapshotStale
                  ? 'reliability.snapshot.stale'
                  : snapshotMissing
                    ? 'reliability.snapshot.missing'
                    : snapshotInvalid
                      ? 'reliability.snapshot.invalid'
                      : 'reliability.snapshot.fresh',
              ),
            ),
            h('span', { className: 'flb-rel-meta flb-rel-measurement' }, measurementMeta),
            snapshot.behindCommits !== null && snapshot.behindCommits > 0
              ? h(
                  Chip,
                  { tone: 'warn' },
                  t('reliability.snapshot.behind', { count: snapshot.behindCommits }),
                )
              : null,
            snapshot.dirty ? h(Chip, { tone: 'warn' }, t('reliability.snapshot.dirty')) : null,
            h('span', { className: 'flb-rel-window-range' }, windowText),
            h('span', { className: 'flb-rel-meta' }, t('reliability.measurement.note')),
            props.checkedAt
              ? h(
                  'span',
                  { className: 'flb-rel-meta' },
                  t('reliability.checkedAt', { time: formatMoment(props.checkedAt) }),
                )
              : null,
          ),
          h(
            'div',
            { className: 'flb-rel-verdict', 'data-tone': verdict.tone },
            h('span', { className: 'flb-rel-verdict-bar', 'aria-hidden': 'true' }),
            h(
              'div',
              { className: 'flb-rel-verdict-body' },
              h(
                'div',
                { className: 'flb-rel-verdict-title' },
                t(`reliability.verdict.${verdict.code}`),
              ),
              h('div', { className: 'flb-rel-verdict-detail' }, verdictDetail),
            ),
          ),
          warnings.length > 0 && verdict.code !== 'missing'
            ? h(
                'div',
                { className: 'flb-rel-warnings', role: 'status' },
                h('strong', null, t('reliability.warnings')),
                h(
                  'ul',
                  null,
                  warnings.slice(0, 8).map((warning) => h('li', { key: warning }, warning)),
                ),
              )
            : null,
          (function devSection(dev) {
            if (!dev) return null
            const percent = (value) =>
              value === null || value === undefined ? '—' : `${Math.round(value * 1000) / 10}%`
            const ratioText = (metric) =>
              metric.denominator === 0
                ? t('reliability.dev.state.no-sample')
                : `${percent(metric.value)}（${metric.numerator}/${metric.denominator}）`
            const quantileText = (metric) =>
              metric.samples === 0
                ? t('reliability.dev.state.no-sample')
                : `P50 ${metric.p50Minutes} / P90 ${metric.p90Minutes} min`
            const deltaText = (current, previous, unit) => {
              if (current === null || current === undefined) return '—'
              if (previous === null || previous === undefined)
                return t('reliability.dev.noBaseline')
              const diff = Math.round((current - previous) * 1000) / 10
              if (diff === 0) return unit === 'pp' ? '0 pp' : '0 min'
              return `${diff > 0 ? '+' : ''}${diff} ${unit}`
            }
            const baselineOf = (key) => (dev.previous ? dev.previous[key] : null)
            const rows = [
              {
                key: 'startup',
                label: t('reliability.dev.startup'),
                current: dev.startup.started,
                base: baselineOf('startup')?.started,
                text: ratioText,
                unit: 'pp',
                metricKey: 'value',
              },
              {
                key: 'startupWait',
                label: t('reliability.dev.startupWait'),
                current: dev.startup.waits,
                base: baselineOf('startup')?.waits,
                text: quantileText,
                unit: 'min',
                metricKey: 'p50Minutes',
              },
              {
                key: 'commit',
                label: t('reliability.dev.commit'),
                current: dev.commit.completed,
                base: baselineOf('commit')?.completed,
                text: ratioText,
                unit: 'pp',
                metricKey: 'value',
              },
              {
                key: 'cycle',
                label: t('reliability.dev.cycle'),
                current: dev.commit.cycle,
                base: baselineOf('commit')?.cycle,
                text: quantileText,
                unit: 'min',
                metricKey: 'p50Minutes',
              },
              {
                key: 'firstPass',
                label: t('reliability.dev.firstPass'),
                current: dev.firstPass.passed,
                base: baselineOf('firstPass')?.passed,
                text: ratioText,
                unit: 'pp',
                metricKey: 'value',
              },
              {
                key: 'manualRate',
                label: t('reliability.dev.manualRate'),
                current: dev.manual.rate,
                base: baselineOf('manual')?.rate,
                text: ratioText,
                unit: 'pp',
                metricKey: 'value',
              },
              {
                key: 'manualMinutes',
                label: t('reliability.dev.manualMinutes'),
                current: {
                  state: dev.manual.state,
                  samples: dev.manual.samples,
                  value: dev.manual.minutes,
                },
                base: baselineOf('manual')
                  ? {
                      state: dev.previous.manual.state,
                      samples: dev.previous.manual.samples,
                      value: dev.previous.manual.minutes,
                    }
                  : null,
                text: (metric) =>
                  metric.samples === 0
                    ? t('reliability.dev.state.no-sample')
                    : `${metric.value} min`,
                unit: 'min',
                metricKey: 'value',
              },
            ]
            const windowFrom = report.window.from || t('reliability.dev.windowAll')
            const windowMeta = t('reliability.dev.window', {
              from: windowFrom,
              to: report.window.to,
              base: dev.previous ? dev.previous.window.to : t('reliability.dev.noBaseline'),
            })
            return h(
              'section',
              { className: 'flb-rel-section' },
              h(
                'div',
                { className: 'flb-rel-section-head' },
                h('span', { className: 'flb-rel-section-title' }, t('reliability.dev.title')),
                h('span', { className: 'flb-rel-section-meta' }, windowMeta),
              ),
              dev.startup.state === 'not-run'
                ? h('div', { className: 'flb-rel-empty' }, t('reliability.dev.empty'))
                : h(
                    'table',
                    { className: 'flb-rel-table' },
                    h(
                      'thead',
                      null,
                      h(
                        'tr',
                        null,
                        h('th', null, t('reliability.dev.metric')),
                        h('th', null, t('reliability.dev.current')),
                        h('th', null, t('reliability.dev.baseline')),
                        h('th', null, t('reliability.dev.delta')),
                        h('th', null, t('reliability.dev.samples')),
                        h('th', null, t('reliability.dev.state')),
                      ),
                    ),
                    h(
                      'tbody',
                      null,
                      rows.map((row) =>
                        h(
                          'tr',
                          { key: row.key },
                          h('td', null, row.label),
                          h('td', null, row.text(row.current)),
                          h(
                            'td',
                            null,
                            row.base ? row.text(row.base) : t('reliability.dev.noBaseline'),
                          ),
                          h(
                            'td',
                            null,
                            deltaText(
                              row.current?.[row.metricKey],
                              row.base?.[row.metricKey],
                              row.unit,
                            ),
                          ),
                          h(
                            'td',
                            null,
                            row.current?.samples === undefined
                              ? String(row.current?.denominator ?? '—')
                              : String(row.current.samples),
                          ),
                          h(
                            'td',
                            null,
                            h(
                              Chip,
                              {
                                tone:
                                  row.current?.state === 'measured'
                                    ? 'success'
                                    : row.current?.state === 'not-run'
                                      ? 'idle'
                                      : 'warn',
                              },
                              t(`reliability.dev.state.${row.current?.state || 'no-sample'}`),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
            )
          })(report.dev),
          (function failureStages(stages) {
            if (!Array.isArray(stages) || stages.length === 0) {
              return h(
                'section',
                { className: 'flb-rel-section' },
                h(
                  'div',
                  { className: 'flb-rel-section-head' },
                  h('span', { className: 'flb-rel-section-title' }, t('reliability.dev.failures')),
                ),
                h('div', { className: 'flb-rel-empty' }, t('reliability.dev.failuresEmpty')),
              )
            }
            const rows = stages.map((item) => ({
              key: item.stage,
              label: item.stage,
              current: item.current,
              previous: item.previous,
            }))
            return h(
              'section',
              { className: 'flb-rel-section' },
              h(
                'div',
                { className: 'flb-rel-section-head' },
                h('span', { className: 'flb-rel-section-title' }, t('reliability.dev.failures')),
              ),
              h(
                'table',
                { className: 'flb-rel-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, t('reliability.dev.metric')),
                    h('th', null, t('reliability.dev.current')),
                    h('th', null, t('reliability.dev.baseline')),
                    h('th', null, t('reliability.dev.delta')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row) =>
                    h(
                      'tr',
                      { key: row.key },
                      h('td', null, row.label),
                      h('td', null, String(row.current)),
                      h('td', null, String(row.previous)),
                      h('td', null, String(row.current - row.previous)),
                    ),
                  ),
                ),
              ),
            )
          })(report.failureStages),
          (function dispatchSection(rows) {
            if (!Array.isArray(rows)) return null
            const labels = {
              'requests.total': t('reliability.dispatch.total'),
              'requests.autoAdvance': t('reliability.dispatch.autoAdvance'),
              'requests.autoRetry': t('reliability.dispatch.autoRetry'),
              'requests.failed': t('reliability.dispatch.failed'),
              'stops.resumed': t('reliability.dispatch.resumed'),
              'dispatch.wait': t('reliability.dispatch.wait'),
              'dispatch.earlyRequeue': t('reliability.dispatch.earlyRequeue'),
              'dispatch.duplicate': t('reliability.dispatch.duplicate'),
              'dispatch.retryExhausted': t('reliability.dispatch.retryExhausted'),
              'scenarios.total': t('reliability.scenario.total'),
              'scenarios.passed': t('reliability.scenario.passed'),
              'scenarios.executed': t('reliability.scenario.executed'),
              'scenarios.attempts': t('reliability.scenario.attempts'),
              'scenarios.counterexample': t('reliability.scenario.counterexample'),
            }
            const show = (value) =>
              value === null || value === undefined
                ? t('reliability.dispatch.notCollected')
                : String(value)
            const delta = (row) =>
              row.current === null || row.previous === null
                ? '—'
                : String(row.current - row.previous)
            return h(
              'section',
              { className: 'flb-rel-section' },
              h(
                'div',
                { className: 'flb-rel-section-head' },
                h('span', { className: 'flb-rel-section-title' }, t('reliability.dispatch.title')),
              ),
              h(
                'table',
                { className: 'flb-rel-table' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, t('reliability.dev.metric')),
                    h('th', null, t('reliability.dev.current')),
                    h('th', null, t('reliability.dev.baseline')),
                    h('th', null, t('reliability.dev.delta')),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  rows.map((row) =>
                    h(
                      'tr',
                      { key: row.key },
                      h('td', null, labels[row.key] || row.key),
                      h('td', null, show(row.current)),
                      h('td', null, show(row.previous)),
                      h('td', null, delta(row)),
                    ),
                  ),
                ),
              ),
            )
          })([].concat(report.dispatch || [], report.scenarioCoverage || [])),
          (function deliverySection(value) {
            if (!value) return null
            const groups = Array.isArray(value.groups) ? value.groups : []
            const durations = value.durations || {}
            const accepted = groups.reduce((sum, group) => sum + (group.accepted || 0), 0)
            const delivered = groups.reduce((sum, group) => sum + (group.delivered || 0), 0)
            const percent =
              accepted === 0
                ? t('reliability.delivery.noSample')
                : `${Math.round((delivered / accepted) * 1000) / 10}%（${delivered}/${accepted}）`
            const samples = durations.samples || 0
            const p50 = durations.medianMinutes
            const p90 = durations.p90Minutes
            const durationText =
              samples === 0
                ? t('reliability.delivery.noSample')
                : `P50 ${p50} / P90 ${p90} min（n=${samples}）`
            const pending = Array.isArray(durations.pending) ? durations.pending.length : 0
            const rows = [
              {
                key: 'accepted',
                label: t('reliability.delivery.accepted'),
                value: String(accepted),
              },
              {
                key: 'delivered',
                label: t('reliability.delivery.delivered'),
                value: String(delivered),
              },
              { key: 'rate', label: t('reliability.delivery.rate'), value: percent },
              { key: 'duration', label: t('reliability.delivery.duration'), value: durationText },
              { key: 'pending', label: t('reliability.delivery.pending'), value: String(pending) },
              {
                key: 'source',
                label: t('reliability.delivery.source'),
                value: t('reliability.delivery.sourceUnmarked'),
              },
              {
                key: 'release',
                label: t('reliability.delivery.release'),
                value: t('reliability.delivery.releasePending'),
              },
            ]
            return h(
              'section',
              { className: 'flb-rel-section' },
              h(
                'div',
                { className: 'flb-rel-section-head' },
                h('span', { className: 'flb-rel-section-title' }, t('reliability.delivery.title')),
                h('span', { className: 'flb-rel-section-meta' }, `asOf ${value.cutoff || '—'}`),
              ),
              h(
                'table',
                { className: 'flb-rel-table' },
                h(
                  'tbody',
                  null,
                  rows.map((row) =>
                    h('tr', { key: row.key }, h('td', null, row.label), h('td', null, row.value)),
                  ),
                ),
              ),
            )
          })(report.delivery),
          (function compareSection(points) {
            if (!Array.isArray(points) || points.length === 0) return null
            if (points.length < 2) {
              return h(
                'section',
                { className: 'flb-rel-section' },
                h(
                  'div',
                  { className: 'flb-rel-section-head' },
                  h('span', { className: 'flb-rel-section-title' }, t('reliability.compare.title')),
                ),
                h('div', { className: 'flb-rel-empty' }, t('reliability.compare.needTwo')),
              )
            }
            const currentIndex = Math.min(compareCurrent, points.length - 1)
            const baselineIndex = Math.min(compareBaseline, points.length - 1)
            const currentPoint = points[currentIndex]
            const baselinePoint = points[baselineIndex]
            const same = currentPoint === baselinePoint
            const incomparable = currentPoint.schemaVersion !== baselinePoint.schemaVersion
            const valueOf = (point, key, unit) => {
              const gates = point.gates || {}
              const tests = point.tests || {}
              const coverage = point.coverage || {}
              const mutation = point.mutation || {}
              if (key === 'gates.rate') {
                const pass = gates.pass || 0
                const fail = gates.fail || 0
                return pass + fail === 0 ? null : pass / (pass + fail)
              }
              if (key === 'gates.fail') return gates.fail ?? null
              if (key === 'tests.passed') return tests.passed ?? null
              if (key === 'tests.failed') return tests.failed ?? null
              if (key === 'tests.skipped') return tests.skipped ?? null
              if (key === 'coverage.lines') return coverage.lines ?? null
              if (key === 'coverage.functions') return coverage.functions ?? null
              if (key === 'coverage.branches') return coverage.branches ?? null
              if (key === 'mutation.score') return mutation.score ?? null
              if (key === 'gates.durationMs') return point.gateDurationMs ?? null
              if (key === 'tests.durationMs') return tests.durationMs ?? null
              if (key === 'budgets.assertions') {
                return point.budgets ? point.budgets.assertionsCurrent : null
              }
              if (key === 'budgets.tokensOverLimit') {
                return point.budgets ? point.budgets.tokensOverLimit : null
              }
              const architecture = point.architecture || null
              if (key === 'architecture.modules') return architecture?.modules ?? null
              if (key === 'architecture.localEdges') return architecture?.localEdges ?? null
              if (key === 'architecture.crossLayerRatio') {
                return architecture ? Math.round(architecture.crossLayerRatio * 1000) / 10 : null
              }
              return null
            }
            const show = (value, unit) =>
              value === null || value === undefined
                ? t('reliability.compare.missing')
                : unit === 'ratio' || unit === 'percent'
                  ? `${Math.round(value * 10) / 10}%`
                  : String(value)
            const delta = (current, baseline, unit) => {
              if (current === null || baseline === null) return '—'
              const diff =
                unit === 'ratio'
                  ? Math.round((current - baseline) * 1000) / 10
                  : Math.round((current - baseline) * 10) / 10
              if (diff === 0) return unit === 'count' ? '0' : '0 pp'
              const suffix = unit === 'count' ? '' : ' pp'
              return `${diff > 0 ? '+' : ''}${diff}${suffix}`
            }
            const rows = [
              { key: 'gates.rate', label: t('reliability.compare.gates'), unit: 'ratio' },
              { key: 'gates.fail', label: t('reliability.compare.gatesFail'), unit: 'count' },
              { key: 'tests.passed', label: t('reliability.compare.testsPassed'), unit: 'count' },
              { key: 'tests.failed', label: t('reliability.compare.testsFailed'), unit: 'count' },
              { key: 'tests.skipped', label: t('reliability.compare.testsSkipped'), unit: 'count' },
              { key: 'coverage.lines', label: t('reliability.compare.lines'), unit: 'percent' },
              {
                key: 'coverage.functions',
                label: t('reliability.compare.functions'),
                unit: 'percent',
              },
              {
                key: 'coverage.branches',
                label: t('reliability.compare.branches'),
                unit: 'percent',
              },
              { key: 'mutation.score', label: t('reliability.compare.mutation'), unit: 'percent' },
              {
                key: 'architecture.modules',
                label: t('reliability.compare.modules'),
                unit: 'count',
              },
              {
                key: 'architecture.localEdges',
                label: t('reliability.compare.localEdges'),
                unit: 'count',
              },
              {
                key: 'architecture.crossLayerRatio',
                label: t('reliability.compare.crossLayerRatio'),
                unit: 'ratio',
              },
            ]
            const select = (value, onChange) =>
              h(
                'select',
                {
                  className: 'flb-card-action',
                  value: String(value),
                  onChange: (event) => onChange(Number(event.target.value)),
                },
                points.map((point, index) =>
                  h(
                    'option',
                    { key: index, value: String(index) },
                    `${(point.commit || '').slice(0, 12) || '—'} · ${point.generatedAt}`,
                  ),
                ),
              )
            return h(
              'section',
              { className: 'flb-rel-section' },
              h(
                'div',
                { className: 'flb-rel-section-head' },
                h('span', { className: 'flb-rel-section-title' }, t('reliability.compare.title')),
                h('span', { className: 'flb-rel-section-meta' }, t('reliability.compare.current')),
                select(currentIndex, setCompareCurrent),
                h('span', { className: 'flb-rel-section-meta' }, t('reliability.compare.baseline')),
                select(baselineIndex, setCompareBaseline),
              ),
              same
                ? h('div', { className: 'flb-rel-empty' }, t('reliability.compare.sameSnapshot'))
                : incomparable
                  ? h(
                      'div',
                      { className: 'flb-rel-empty' },
                      t('reliability.compare.incomparableHint'),
                    )
                  : h(
                      'table',
                      { className: 'flb-rel-table' },
                      h(
                        'thead',
                        null,
                        h(
                          'tr',
                          null,
                          h('th', null, t('reliability.compare.metric')),
                          h('th', null, t('reliability.compare.current')),
                          h('th', null, t('reliability.compare.baseline')),
                          h('th', null, t('reliability.compare.delta')),
                        ),
                      ),
                      h(
                        'tbody',
                        null,
                        rows.map((row) => {
                          const current = valueOf(currentPoint, row.key, row.unit)
                          const baseline = valueOf(baselinePoint, row.key, row.unit)
                          return h(
                            'tr',
                            { key: row.key },
                            h('td', null, row.label),
                            h('td', null, show(current, row.unit)),
                            h('td', null, show(baseline, row.unit)),
                            h(
                              'td',
                              null,
                              incomparable
                                ? t('reliability.compare.incomparable')
                                : delta(current, baseline, row.unit),
                            ),
                          )
                        }),
                      ),
                    ),
            )
          })(report.history && report.history.snapshots),
          qualityReady
            ? h(
                'div',
                { className: 'flb-rel-kpis' },
                h(ReliabilityKpi, {
                  label: t('reliability.kpi.gates'),
                  value: gateValue,
                  note: gates.length > 0 ? gateSummaryText : '',
                  tone: gateTone,
                }),
                h(ReliabilityKpi, {
                  label: t('reliability.kpi.tests'),
                  value: testValue,
                  note: testNote,
                  tone: testTone,
                }),
                h(ReliabilityKpi, {
                  label: t('reliability.kpi.lines'),
                  value: lineValue === null ? unavailableValue : lineValue,
                  note: coverage
                    ? t('reliability.coverage.threshold', { value: lineThreshold })
                    : t('reliability.value.notCollected'),
                  tone: lineTone,
                }),
                h(ReliabilityKpi, {
                  label: t('reliability.kpi.mutation'),
                  value: mutationValue,
                  note: mutation
                    ? `break ${mutation.thresholds.break}`
                    : t('reliability.value.notRun'),
                  tone: mutationTone,
                }),
              )
            : null,
          qualityReady
            ? h(
                'section',
                { className: 'flb-rel-section' },
                h(
                  'div',
                  { className: 'flb-rel-section-head' },
                  h('span', { className: 'flb-rel-section-title' }, t('reliability.gates.title')),
                  gates.length > 0
                    ? h('span', { className: 'flb-rel-section-meta' }, gateSummaryText)
                    : null,
                  snapshotStale ? h(Chip, { tone: 'warn' }, t('reliability.gates.staleTag')) : null,
                ),
                snapshotMissing
                  ? h(
                      'div',
                      { className: 'flb-rel-empty' },
                      t('reliability.snapshot.missing'),
                      '：',
                      t('reliability.snapshot.missingHint'),
                    )
                  : snapshotInvalid
                    ? h(
                        'div',
                        { className: 'flb-rel-error' },
                        t('reliability.snapshot.invalidHint'),
                        snapshot.error ? ` ${snapshot.error}` : '',
                      )
                    : gates.length === 0
                      ? h('div', { className: 'flb-rel-empty' }, t('reliability.gates.empty'))
                      : h(
                          'table',
                          { className: 'flb-rel-table' },
                          h(
                            'thead',
                            null,
                            h(
                              'tr',
                              null,
                              h('th', null, t('reliability.gates.status')),
                              h('th', null, t('reliability.gates.gate')),
                              h('th', null, t('reliability.gates.measured')),
                              h('th', null, t('reliability.gates.threshold')),
                              h('th', null, t('reliability.gates.duration')),
                              h('th', null, t('reliability.gates.at')),
                              h('th', null, t('reliability.gates.details')),
                            ),
                          ),
                          h(
                            'tbody',
                            null,
                            gates.map((gate) =>
                              h(
                                'tr',
                                { key: gate.id },
                                h(
                                  'td',
                                  null,
                                  h(
                                    'div',
                                    { className: 'flb-rel-status' },
                                    h(
                                      Chip,
                                      { tone: GATE_TONES[gate.status] || 'idle' },
                                      t(`reliability.status.${gate.status}`),
                                    ),
                                    snapshotStale
                                      ? h(Chip, { tone: 'warn' }, t('reliability.gates.staleTag'))
                                      : null,
                                  ),
                                ),
                                h('td', null, gate.label || gate.id),
                                h('td', null, reliabilityUnit(t, gate, gate.measured)),
                                h('td', null, reliabilityUnit(t, gate, gate.threshold)),
                                h('td', null, reliabilityDuration(gate.durationMs)),
                                h('td', null, formatMoment(gate.at)),
                                h(
                                  'td',
                                  null,
                                  h(
                                    'details',
                                    { className: 'flb-rel-gate-detail' },
                                    h('summary', null, t('reliability.gates.details')),
                                    h(
                                      'div',
                                      null,
                                      h(
                                        Kv,
                                        { label: t('reliability.gates.command') },
                                        gate.command || '—',
                                      ),
                                      h(
                                        Kv,
                                        { label: t('reliability.gates.evidence') },
                                        snapshot.path || '—',
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
              )
            : null,
          qualityReady
            ? h(
                'section',
                { className: 'flb-rel-section' },
                h(
                  'div',
                  { className: 'flb-rel-section-head' },
                  h(
                    'span',
                    { className: 'flb-rel-section-title' },
                    t('reliability.coverage.title'),
                  ),
                  coverage
                    ? h(
                        'span',
                        { className: 'flb-rel-section-meta' },
                        t('reliability.coverage.key', {
                          passed: keyCoverage ? keyCoverage.passed : '—',
                          total: keyCoverage ? keyCoverage.total : '—',
                        }),
                      )
                    : null,
                ),
                !coverage
                  ? h(
                      'div',
                      { className: 'flb-rel-empty' },
                      snapshotMissing || snapshotInvalid
                        ? `${unavailableValue}：${t('reliability.snapshot.missingHint')}`
                        : t('reliability.coverage.notCollected'),
                    )
                  : h(
                      'div',
                      null,
                      h(
                        'div',
                        { className: 'flb-rel-bars' },
                        coverageRows.map(([key, value, threshold]) =>
                          h(
                            'div',
                            { className: 'flb-rel-bar-row', key },
                            h(
                              'div',
                              { className: 'flb-rel-bar-head' },
                              h('span', null, t(`reliability.coverage.${key}`)),
                              h(
                                'span',
                                { className: 'flb-rel-bar-value' },
                                `${value === null ? '—' : reliabilityPercent(value)} · ${t(
                                  'reliability.coverage.threshold',
                                  { value: threshold },
                                )}`,
                              ),
                            ),
                            h(ReliabilityBar, {
                              label: t(`reliability.coverage.${key}`),
                              value,
                              threshold,
                              tone:
                                value === null ? 'brand' : value >= threshold ? 'success' : 'warn',
                            }),
                          ),
                        ),
                      ),
                      keyCoverage
                        ? h(
                            'details',
                            { className: 'flb-rel-key' },
                            h(
                              'summary',
                              null,
                              `${t('reliability.coverage.keyTitle')}：${t(
                                'reliability.coverage.key',
                                {
                                  passed: keyCoverage.passed,
                                  total: keyCoverage.total,
                                },
                              )}`,
                            ),
                            h(
                              'table',
                              { className: 'flb-rel-table' },
                              h(
                                'thead',
                                null,
                                h(
                                  'tr',
                                  null,
                                  h('th', null, t('reliability.coverage.file')),
                                  h('th', null, t('reliability.coverage.lines')),
                                  h('th', null, t('reliability.coverage.functions')),
                                  h('th', null, t('reliability.coverage.branches')),
                                  h('th', null, t('reliability.gates.status')),
                                ),
                              ),
                              h(
                                'tbody',
                                null,
                                keyCoverage.files.map((file) =>
                                  h(
                                    'tr',
                                    { key: file.path },
                                    h('td', null, file.path),
                                    h(
                                      'td',
                                      null,
                                      `${file.lines === null ? '—' : reliabilityPercent(file.lines)} / ≥${
                                        file.thresholds.lines
                                      }%`,
                                    ),
                                    h(
                                      'td',
                                      null,
                                      `${file.functions === null ? '—' : reliabilityPercent(file.functions)} / ≥${
                                        file.thresholds.functions
                                      }%`,
                                    ),
                                    h(
                                      'td',
                                      null,
                                      `${file.branches === null ? '—' : reliabilityPercent(file.branches)} / ≥${
                                        file.thresholds.branches
                                      }%`,
                                    ),
                                    h(
                                      'td',
                                      null,
                                      h(
                                        Chip,
                                        {
                                          tone: file.passed
                                            ? 'success'
                                            : file.present
                                              ? 'error'
                                              : 'idle',
                                        },
                                        t(
                                          file.present
                                            ? 'reliability.coverage.recorded'
                                            : 'reliability.coverage.absent',
                                        ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          )
                        : null,
                      budgets || snapshot.suppressions
                        ? h(
                            'div',
                            { className: 'flb-rel-budgets' },
                            budgets
                              ? h(
                                  Chip,
                                  {
                                    tone:
                                      budgets.assertions.current <= budgets.assertions.baseline
                                        ? 'success'
                                        : 'error',
                                  },
                                  t('reliability.budget.assertions', {
                                    current: budgets.assertions.current,
                                    baseline: budgets.assertions.baseline,
                                  }),
                                )
                              : null,
                            budgets
                              ? h(
                                  Chip,
                                  { tone: budgets.tokens.overLimit === 0 ? 'success' : 'error' },
                                  t('reliability.budget.tokens', {
                                    over: budgets.tokens.overLimit,
                                    max: budgets.tokens.maxFile
                                      ? `${budgets.tokens.maxFile} · ${budgets.tokens.maxTokens ?? '—'}`
                                      : '—',
                                  }),
                                )
                              : null,
                            h(
                              Chip,
                              { tone: 'idle' },
                              t('reliability.budget.suppressions', {
                                count: snapshot.suppressions || 0,
                              }),
                            ),
                          )
                        : null,
                    ),
              )
            : null,
          h(
            'section',
            { className: 'flb-rel-section' },
            h(
              'div',
              { className: 'flb-rel-section-head' },
              h('span', { className: 'flb-rel-section-title' }, t('reliability.runtime.title')),
              h('span', { className: 'flb-rel-section-meta' }, windowText),
              smallSample ? h(Chip, { tone: 'warn' }, t('reliability.smallSample')) : null,
            ),
            !hasSamples
              ? h('div', { className: 'flb-rel-empty' }, t('reliability.runtime.noSamples'))
              : null,
            h(
              'div',
              { className: 'flb-rel-rates' },
              rateCard(t('reliability.runtime.verification'), verification, 90),
              rateCard(t('reliability.runtime.firstPass'), firstPass, 80),
              rateCard(t('reliability.runtime.businessReview'), businessReview, 100),
              rateCard(t('reliability.runtime.deployment'), deployment, 100),
            ),
            h(
              'div',
              { className: 'flb-rel-note' },
              `${t('reliability.runtime.ratesNote')} ${t('reliability.runtime.tasksNote')}`,
            ),
            h(
              'div',
              { className: 'flb-rel-grid', style: { marginTop: '10px' } },
              h(
                'div',
                { className: 'flb-rel-block' },
                h(
                  'div',
                  { className: 'flb-rel-block-title' },
                  t('reliability.runtime.failureRounds'),
                ),
                h('div', { className: 'flb-rel-big' }, String(failureRounds.total || 0)),
                h(
                  'div',
                  { className: 'flb-rel-rate-note' },
                  failureRounds.perRequirement === null
                    ? t('reliability.value.none')
                    : t('reliability.runtime.perRequirement', {
                        value: failureRounds.perRequirement,
                      }),
                ),
                h(
                  'div',
                  { className: 'flb-rel-stages' },
                  stageNames.map((name) => {
                    const count = Number(stages[name]) || 0
                    return h(
                      'div',
                      { className: 'flb-rel-stage', key: name },
                      h('span', null, t(`reliability.stage.${name}`)),
                      h(
                        'span',
                        { className: 'flb-rel-stage-bar' },
                        h('span', {
                          className: 'flb-rel-stage-fill',
                          style: { width: `${(count / maxStage) * 100}%` },
                        }),
                      ),
                      h('span', { className: 'flb-rel-stage-count' }, String(count)),
                    )
                  }),
                ),
              ),
              h(
                'div',
                { className: 'flb-rel-block' },
                h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.tasks')),
                h(
                  'div',
                  { className: 'flb-rel-big' },
                  `${tasks.delivered || 0}/${tasks.total || 0}`,
                ),
                h(
                  'div',
                  { className: 'flb-rel-rate-note' },
                  t('reliability.runtime.tasksSummary', {
                    delivered: tasks.delivered || 0,
                    total: tasks.total || 0,
                    failed: tasks.failed || 0,
                    blocked: tasks.blocked || 0,
                    awaitingUser: tasks.awaitingUser || 0,
                    running: tasks.running || 0,
                  }),
                ),
              ),
              h(
                'div',
                { className: 'flb-rel-block' },
                h('div', { className: 'flb-rel-block-title' }, t('reliability.runtime.ops')),
                h(
                  'div',
                  { className: 'flb-rel-big' },
                  recoveryRate === null ? '—' : `${recoveryRate}%`,
                ),
                h(
                  'div',
                  { className: 'flb-rel-rate-note' },
                  t('reliability.runtime.opsSummary', {
                    recovered: ops.recovered || 0,
                    closed: ops.closed || 0,
                    unresolved: ops.unresolved || 0,
                  }),
                ),
                h(
                  'div',
                  { className: 'flb-rel-note' },
                  `${t('reliability.runtime.mttr')}：${reliabilitySeconds(t, ops.mttrSeconds)}`,
                ),
              ),
              h(
                'div',
                { className: 'flb-rel-block' },
                h(
                  'div',
                  { className: 'flb-rel-block-title' },
                  t('reliability.runtime.candidateBuilds'),
                ),
                h('div', { className: 'flb-rel-big' }, String(runtime.candidateBuilds || 0)),
                h('div', { className: 'flb-rel-rate-note' }, windowText),
              ),
            ),
            h(
              'div',
              { className: 'flb-rel-block', style: { marginTop: '10px' } },
              h(
                'div',
                { className: 'flb-rel-block-title' },
                t('reliability.runtime.deploymentIntents'),
              ),
              h(
                'div',
                { className: 'flb-rel-rate-note' },
                t('reliability.runtime.deploymentIntentsNote', {
                  verified: deploymentIntents.verified || 0,
                  failed: deploymentIntents.failed || 0,
                  rolledBack: deploymentIntents.rolledBack || 0,
                  pending: deploymentIntents.pending || 0,
                }),
              ),
            ),
            h(
              'div',
              { className: 'flb-rel-block', style: { marginTop: '10px' } },
              h(
                'div',
                { className: 'flb-rel-block-title' },
                t('reliability.runtime.deploymentFailures'),
              ),
              deploymentFailures.length === 0
                ? h(
                    'div',
                    { className: 'flb-rel-rate-note' },
                    t('reliability.runtime.noDeploymentFailures'),
                  )
                : h(
                    'div',
                    { className: 'flb-rel-budgets' },
                    deploymentFailures.map((failure) =>
                      h(
                        Chip,
                        { key: failure.checkId, tone: 'warn' },
                        `${failure.checkId} × ${failure.count}`,
                      ),
                    ),
                  ),
            ),
          ),
          h(
            'section',
            { className: 'flb-rel-section' },
            h(
              'div',
              { className: 'flb-rel-section-head' },
              h('span', { className: 'flb-rel-section-title' }, t('reliability.history.samples')),
              h(
                'span',
                { className: 'flb-rel-section-meta' },
                t('reliability.history.samplesMeta', {
                  count: samples.length,
                  limit: samplesLimit,
                }),
              ),
            ),
            samples.length === 0
              ? h('div', { className: 'flb-rel-empty' }, t('reliability.history.emptySamples'))
              : historyTable(
                  [
                    t('reliability.history.time'),
                    t('reliability.history.measurement'),
                    t('reliability.runtime.verification'),
                    t('reliability.runtime.firstPass'),
                    t('reliability.runtime.businessReview'),
                    t('reliability.runtime.deployment'),
                    t('reliability.runtime.failureRounds'),
                    t('reliability.history.unresolvedOps'),
                  ],
                  sampleRows,
                ),
            h('div', { className: 'flb-rel-note' }, t('reliability.history.samplesNote')),
          ),
          h(
            'section',
            { className: 'flb-rel-section' },
            h(
              'div',
              { className: 'flb-rel-section-head' },
              h('span', { className: 'flb-rel-section-title' }, t('reliability.history.snapshots')),
              h(
                'span',
                { className: 'flb-rel-section-meta' },
                t('reliability.history.snapshotsMeta', {
                  count: snapshotHistory.length,
                  limit: snapshotsLimit,
                }),
              ),
            ),
            snapshotHistory.length === 0
              ? h('div', { className: 'flb-rel-empty' }, t('reliability.history.emptySnapshots'))
              : historyTable(
                  [
                    t('reliability.history.time'),
                    t('reliability.history.commit'),
                    t('reliability.history.gates'),
                    t('reliability.history.tests'),
                    t('reliability.coverage.lines'),
                    t('reliability.history.mutation'),
                  ],
                  snapshotRows,
                ),
          ),
          h(
            'section',
            { className: 'flb-rel-section' },
            h(
              'div',
              { className: 'flb-rel-section-head' },
              h('span', { className: 'flb-rel-section-title' }, t('reliability.trend.title')),
            ),
            h(ReliabilityTrend, { t, rows: trend }),
          ),
          h(
            'section',
            { className: 'flb-rel-section' },
            h(
              'div',
              { className: 'flb-rel-section-head' },
              h('span', { className: 'flb-rel-section-title' }, t('reliability.events.title')),
            ),
            events.length === 0
              ? h('div', { className: 'flb-rel-empty' }, t('reliability.events.empty'))
              : h(
                  'div',
                  { className: 'flb-rel-events' },
                  events.map((event) =>
                    h(
                      'div',
                      {
                        className: 'flb-rel-event',
                        key: `${event.kind}:${event.at}:${event.title}`,
                      },
                      h(
                        Chip,
                        { tone: event.kind === 'ops' ? 'warn' : 'error' },
                        t(`reliability.events.${event.kind}`),
                      ),
                      h('span', { className: 'flb-rel-event-time' }, formatMoment(event.at)),
                      h('span', { className: 'flb-rel-event-title' }, event.title),
                      event.detail
                        ? h('span', { className: 'flb-rel-event-detail' }, event.detail)
                        : null,
                      event.reqId && props.onOpenRequirement
                        ? h(
                            'button',
                            {
                              type: 'button',
                              onClick: () => props.onOpenRequirement(event.reqId),
                            },
                            t('reliability.events.open', { reqId: event.reqId }),
                          )
                        : h(
                            'span',
                            { className: 'flb-rel-event-detail' },
                            t('reliability.events.unknownReq'),
                          ),
                    ),
                  ),
                ),
          ),
          h('div', { className: 'flb-rel-footnote' }, t('reliability.footnote')),
        )
      }

      /** 运维视图：只读事实 + 所有者动作（批准/拒绝/关闭/生成修复需求）。 */
      function OpsPane(props) {
        const t = props.t
        const data = props.data
        if (!data) {
          return h(
            'main',
            { className: 'flb-main-pane' },
            h(
              'div',
              { className: props.error ? 'flb-error' : 'flb-empty' },
              props.error || t('ops.loading'),
            ),
          )
        }
        const summary = data.summary || {}
        const stats = summary.stats || {}
        const events = data.events || []
        const active = events.filter((event) => !['recovered', 'closed'].includes(event.state))
        const visible = props.filter === 'active' ? active : events
        const selected =
          events.find((event) => event.eventId === props.selectedId) ||
          visible[0] ||
          events[0] ||
          null
        const detail =
          props.detail && props.detail.eventId === (selected && selected.eventId)
            ? props.detail
            : null
        const stateLabel = (state) => {
          const key = 'ops.state.' + state
          const value = t(key)
          return value === key ? state : value
        }
        const labeled = (prefix, value) => {
          const key = prefix + value
          const text = t(key)
          return text === key ? value : text
        }
        const stat = (label, value) =>
          h(
            'div',
            { className: 'flb-ops-stat', key: label },
            h('div', { className: 'flb-ops-stat-value' }, String(value)),
            h('div', { className: 'flb-ops-stat-label' }, label),
          )
        const busy =
          props.busy && props.busy.eventId === (selected && selected.eventId)
            ? props.busy.message
            : ''
        const actionButton = (event, label, endpoint, extra) =>
          h(
            'button',
            {
              type: 'button',
              className: 'flb-card-action',
              key: endpoint + label,
              disabled: Boolean(props.busy && props.busy.eventId),
              onClick: () => props.onAction(event, endpoint, extra || {}),
            },
            label,
          )
        const actionRow = (event) => {
          const items = []
          if (event.state === 'awaiting_decision') {
            items.push(actionButton(event, t('ops.approve'), 'ops-decide', { decision: 'approve' }))
            items.push(actionButton(event, t('ops.decline'), 'ops-decide', { decision: 'decline' }))
          }
          if (event.state !== 'closed') {
            items.push(actionButton(event, t('ops.close'), 'ops-close', {}))
          }
          if (
            !event.fixRequirementId &&
            detail &&
            detail.data &&
            detail.data.diagnosis &&
            ['recovered', 'unresolved'].includes(event.state)
          ) {
            items.push(actionButton(event, t('ops.requestFix'), 'ops-request-fix', {}))
          }
          return items.length === 0 ? null : h('div', { className: 'flb-ops-actions' }, items)
        }
        const detailBody = (event) => {
          if (!detail) return h('div', { className: 'flb-empty' }, t('ops.loading'))
          if (detail.error) return h('div', { className: 'flb-error' }, detail.error)
          const value = detail.data || {}
          const diagnosis = value.diagnosis || event.diagnosis || null
          const attempts = value.attempts || []
          const observations = value.observations || []
          const resource = value.resource || {}
          const proposed = diagnosis && diagnosis.proposedAction
          return h(
            'section',
            { className: 'flb-ops-detail-pane' },
            h(
              'div',
              { className: 'flb-ops-detail-head' },
              h(
                Chip,
                { tone: OPS_SEVERITY_TONE[event.severity] || 'idle' },
                t('ops.severity.' + event.severity),
              ),
              h(Chip, { tone: OPS_STATE_TONE[event.state] || 'idle' }, stateLabel(event.state)),
              h('strong', null, event.title),
            ),
            h(Kv, { label: t('ops.resource') }, resource.label || event.resourceLabel),
            h(Kv, { label: t('ops.check') }, event.checkId),
            h(Kv, { label: t('ops.opened') }, formatMoment(event.openedAt)),
            h(Kv, { label: t('ops.updated') }, formatMoment(event.updatedAt)),
            event.recoveredAt
              ? h(Kv, { label: t('ops.recoveredAt') }, formatMoment(event.recoveredAt))
              : null,
            event.fixRequirementId ? h(Kv, { label: t('ops.fix') }, event.fixRequirementId) : null,
            h(
              Section,
              { title: t('ops.impact') },
              h('div', null, event.impact || t('ops.noImpact')),
            ),
            diagnosis
              ? h(
                  Section,
                  { title: t('ops.proposed') },
                  h(
                    'div',
                    null,
                    proposed
                      ? proposed.actionId + ' ' + JSON.stringify(proposed.params || {})
                      : t('ops.noAction'),
                  ),
                  h('div', { className: 'flb-muted' }, diagnosis.summary || ''),
                )
              : null,
            diagnosis && diagnosis.facts && diagnosis.facts.length > 0
              ? h(
                  Section,
                  { title: t('ops.facts') },
                  h(BulletList, { items: diagnosis.facts, empty: '—' }),
                )
              : null,
            diagnosis && diagnosis.hypotheses && diagnosis.hypotheses.length > 0
              ? h(
                  Section,
                  { title: t('ops.hypotheses') },
                  h(BulletList, {
                    items: diagnosis.hypotheses.map(
                      (item) => `${item.statement}（${item.confidence}）`,
                    ),
                    empty: '—',
                  }),
                )
              : null,
            h(
              Section,
              { title: t('ops.attempts') },
              attempts.length === 0
                ? h('div', { className: 'flb-muted' }, t('ops.noAttempts'))
                : attempts.map((attempt) =>
                    h(
                      'div',
                      { className: 'flb-ops-obs', key: attempt.actionId },
                      h(
                        'div',
                        null,
                        `${attempt.actionDefId} · ${labeled('ops.attempt.', attempt.state)}${
                          attempt.exitCode === null
                            ? ''
                            : ' · ' + t('ops.exit') + ' ' + attempt.exitCode
                        }`,
                      ),
                      h('div', { className: 'flb-ops-evidence' }, attempt.authorizationSource),
                      attempt.detail
                        ? h('div', { className: 'flb-ops-note' }, attempt.detail)
                        : null,
                      attempt.evidencePath
                        ? h('div', { className: 'flb-ops-evidence' }, attempt.evidencePath)
                        : null,
                    ),
                  ),
            ),
            h(
              Section,
              { title: t('ops.observations') },
              observations.length === 0
                ? h('div', { className: 'flb-muted' }, '—')
                : observations.map((item) =>
                    h(
                      'div',
                      { className: 'flb-ops-obs', key: String(item.seq) },
                      h(
                        'div',
                        null,
                        `${formatMoment(item.at)} · ${labeled('ops.obs.', item.kind)}`,
                      ),
                      h('div', null, item.summary),
                      item.evidencePath
                        ? h('div', { className: 'flb-ops-evidence' }, item.evidencePath)
                        : null,
                    ),
                  ),
            ),
            actionRow(event),
            busy ? h('div', { className: 'flb-ops-note' }, busy) : null,
            event.humanInvolved
              ? h(
                  'div',
                  { className: 'flb-ops-note' },
                  `${t('ops.humanNote')}：${value.event ? value.event.humanReason : ''}`,
                )
              : null,
          )
        }
        const monitor = summary.monitor || null
        const monitorStatus = monitor && monitor.enabled ? monitor.status || 'idle' : 'idle'
        const monitorStatusKey = 'ops.monitor.' + monitorStatus
        const monitorStatusLabel =
          t(monitorStatusKey) === monitorStatusKey ? monitorStatus : t(monitorStatusKey)
        const monitorHost = (monitor && monitor.host) || {}
        const monitorSources = (monitor && monitor.sources) || {}
        const monitorHeartbeat = (monitor && monitor.heartbeat) || {}
        const heartbeatState = !monitorHeartbeat.configured
          ? t('ops.monitor.heartbeatNever')
          : monitorHeartbeat.at
            ? monitorHeartbeat.ok
              ? t('ops.monitor.heartbeatOk', { time: formatMoment(monitorHeartbeat.at) })
              : t('ops.monitor.heartbeatFail')
            : t('ops.monitor.heartbeatPending')
        const metric = (label, value, unit, tone) =>
          h(
            'div',
            { className: 'flb-ops-metric', 'data-tone': tone || 'idle' },
            h('span', { className: 'flb-ops-metric-value' }, `${value}${unit || ''}`),
            h('span', { className: 'flb-ops-metric-label' }, label),
          )
        const cpu = Number(monitorHost.cpuPercent) || 0
        const memory = Number(monitorHost.memoryUsedPercent) || 0
        const load = Number(monitorHost.load1) || 0
        const monitorBar = !monitor
          ? null
          : !monitor.enabled
            ? h(
                'div',
                { className: 'flb-ops-monitor', 'data-status': 'idle' },
                h(
                  'div',
                  { className: 'flb-ops-monitor-head' },
                  h(Chip, { tone: 'idle' }, t('ops.monitor')),
                  h('strong', null, t('ops.monitor.disabled')),
                ),
                h('div', { className: 'flb-ops-monitor-note' }, t('ops.monitor.disabledHint')),
              )
            : h(
                'div',
                { className: 'flb-ops-monitor', 'data-status': monitorStatus },
                h(
                  'div',
                  { className: 'flb-ops-monitor-head' },
                  h(Chip, { tone: OPS_MONITOR_TONE[monitorStatus] || 'idle' }, t('ops.monitor')),
                  h('strong', null, monitorStatusLabel),
                  h(
                    'span',
                    { className: 'flb-muted' },
                    monitor.lastScanAt
                      ? t('ops.monitor.last', { time: formatMoment(monitor.lastScanAt) })
                      : t('ops.monitor.never'),
                  ),
                  h(
                    'span',
                    { className: 'flb-muted' },
                    `${t('ops.alert')}：${summary.alerts && summary.alerts.webhook ? t('ops.alert.on') : t('ops.alert.off')}`,
                  ),
                ),
                h(
                  'div',
                  { className: 'flb-ops-monitor-metrics' },
                  metric(
                    t('ops.monitor.cpuLabel'),
                    cpu,
                    '%',
                    cpu >= 85 ? 'error' : cpu >= 70 ? 'warn' : 'success',
                  ),
                  metric(
                    t('ops.monitor.memoryLabel'),
                    memory,
                    '%',
                    memory >= 90 ? 'error' : memory >= 75 ? 'warn' : 'success',
                  ),
                  metric(
                    t('ops.monitor.loadLabel'),
                    load.toFixed(1),
                    '',
                    load >= 4 ? 'warn' : 'success',
                  ),
                  metric(
                    t('ops.monitor.issuesLabel'),
                    monitor.issues || 0,
                    '',
                    (monitor.issues || 0) > 0 ? 'warn' : 'idle',
                  ),
                ),
                h(
                  'div',
                  { className: 'flb-ops-monitor-sources' },
                  t('ops.monitor.sources', {
                    processes: monitorSources.processes || 0,
                    latency: monitorSources.latency || 0,
                    logs: monitorSources.logs || 0,
                    alerts: monitorSources.alerts || 0,
                    checks: monitorSources.checks || 0,
                  }),
                  ' · ',
                  t('ops.monitor.providers', {
                    ids: (monitor.providers || []).join(', ') || '—',
                  }),
                  ' · ',
                  t('ops.monitor.heartbeat', { state: heartbeatState }),
                ),
                monitor.summary
                  ? h('div', { className: 'flb-ops-monitor-summary' }, monitor.summary)
                  : null,
                monitor.error ? h('div', { className: 'flb-error' }, monitor.error) : null,
              )
        return h(
          'main',
          { className: 'flb-main-pane' },
          h(
            'div',
            { className: 'flb-ops-head' },
            h('h2', { className: 'flb-hier-title' }, t('ops.title')),
            h('div', { className: 'flb-wb-sub' }, t('ops.subtitle')),
            h(
              'div',
              { className: 'flb-toolbar' },
              ['all', 'active'].map((key) =>
                h(
                  'button',
                  {
                    type: 'button',
                    key,
                    className: 'flb-filter',
                    'aria-pressed': props.filter === key,
                    onClick: () => props.onFilter(key),
                  },
                  t('ops.' + key),
                ),
              ),
            ),
          ),
          events.length > 0
            ? h(
                'div',
                { className: 'flb-ops-stats' },
                stat(t('ops.active'), stats.active || 0),
                stat(t('ops.awaiting'), stats.awaitingDecision || 0),
                stat(t('ops.recovered'), stats.recovered || 0),
                stat(t('ops.unresolved'), stats.unresolved || 0),
              )
            : null,
          monitorBar,
          events.length === 0
            ? h(
                'div',
                { className: 'flb-ops-empty' },
                h('div', { className: 'flb-ops-empty-title' }, t('ops.empty')),
                h('div', { className: 'flb-muted' }, t('ops.emptyHint')),
              )
            : visible.length === 0
              ? h('div', { className: 'flb-empty' }, t('ops.noEvents'))
              : h(
                  'div',
                  { className: 'flb-ops-grid' },
                  h(
                    'div',
                    { className: 'flb-ops-list' },
                    visible.map((event) =>
                      h(
                        'button',
                        {
                          type: 'button',
                          key: event.eventId,
                          className: 'flb-ops-card',
                          'data-selected': String(selected && selected.eventId === event.eventId),
                          onClick: () => props.onSelect(event.eventId),
                        },
                        h(
                          'div',
                          { className: 'flb-ops-card-head' },
                          h(
                            Chip,
                            { tone: OPS_SEVERITY_TONE[event.severity] || 'idle' },
                            t('ops.severity.' + event.severity),
                          ),
                          h(
                            Chip,
                            { tone: OPS_STATE_TONE[event.state] || 'idle' },
                            stateLabel(event.state),
                          ),
                        ),
                        h('div', { className: 'flb-ops-card-title' }, event.title),
                        h(
                          'div',
                          { className: 'flb-ops-card-impact' },
                          event.impact || event.lastObservation || '',
                        ),
                        h(
                          'div',
                          { className: 'flb-ops-card-meta' },
                          `${event.resourceLabel} · ${formatMoment(event.updatedAt)}`,
                        ),
                      ),
                    ),
                  ),
                  selected
                    ? detailBody(selected)
                    : h('div', { className: 'flb-empty' }, t('ops.empty')),
                ),
        )
      }

      /** 研发任务行：目标、状态、覆盖的业务要点与执行过程入口。 */
      function StageTaskRow(props) {
        const t = props.t
        const task = props.task
        const run = task.run
        const dim = Boolean(props.selected && !task.covers.includes(props.selected))
        return h(
          'div',
          { className: 'flb-stage-task', 'data-dim': String(dim) },
          h(
            'div',
            { className: 'flb-stage-task-head' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-stage-task-title',
                onClick: () => props.onOpenTask(task.taskId),
              },
              task.goal || task.taskId,
            ),
            run
              ? h(Chip, { tone: wbStateTone(run.state) }, wbStateLabel(t, run.state))
              : h(Chip, { tone: 'idle' }, t('stage.dev.pending')),
          ),
          h('div', { className: 'flb-stage-task-meta' }, task.taskId),
          task.covers.length > 0
            ? h(
                'div',
                { className: 'flb-covers' },
                task.covers.map((id) => h('span', { className: 'flb-chip', key: id }, id)),
              )
            : h('div', { className: 'flb-muted' }, t('stage.noCovers')),
          run && run.failureReason
            ? h('div', { className: 'flb-card-failure' }, run.failureReason)
            : null,
          h(
            'div',
            { className: 'flb-stage-task-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'flb-link-button',
                onClick: () => props.onOpenTaskActivity(task.taskId),
              },
              t('stage.execution'),
            ),
          ),
        )
      }

      /**
       * 按需求：产品、研发、验证三列在同一屏对齐事实与阶段入口。
       * 选中业务要点时突出声明覆盖它的任务，其他行保留并提供“显示全部”。
       */
      function StageBoard(props) {
        const t = props.t
        const requirement = props.requirement
        const detail = props.detail || { phase: 'idle', data: null, error: '' }
        const data = detail.data || {}
        const productProgress = data.analysisProgress
        const analysis =
          !productProgress || data.analysis?.requirementVersion === productProgress.requirementVersion
            ? data.analysis || null
            : null
        const plan = data.latestPlan || null
        const planTasks = plan && Array.isArray(plan.tasks) ? plan.tasks : []
        const boardTasks = Array.isArray(props.tasks) ? props.tasks : []
        const statuses = stageStatuses(t, requirement, boardTasks, detail)
        const points = businessPointRows(analysis, planTasks)
        const selected = props.selectedPoint || ''
        const scenarios = verificationScenarioRows(detail)
        const anomaly = verificationAnomaly(detail)
        const verification = data.verification || null
        const progress = data.progress || { total: 0, delivered: 0 }
        const [allScenarios, setAllScenarios] = React.useState(false)
        const tasks = planTasks.length
          ? planTasks.map((task) => ({
              taskId: task.taskId,
              goal: task.goal,
              covers: Array.isArray(task.covers) ? task.covers : [],
              run: boardTasks.find((run) => run.taskId === task.taskId) || null,
            }))
          : boardTasks.map((run) => ({
              taskId: run.taskId,
              goal: run.goal,
              covers: [],
              run,
            }))
        const jump = (stage) => {
          if (typeof document === 'undefined') return
          const node = document.querySelector(`.flb-stagecol[data-stage="${stage}"]`)
          if (node && typeof node.scrollIntoView === 'function') {
            node.scrollIntoView({ block: 'start' })
          }
        }
        const activityButton = (stage, count, label) =>
          count > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-link-button',
                  onClick: () => props.onStageActivity(stage),
                },
                label,
              )
            : h('span', { className: 'flb-muted' }, t('stage.noActivity'))
        const activityCount = (stage) => {
          const list = stage === 'product' ? data.analysisActivity : data.verificationActivity
          return Array.isArray(list) ? list.length : 0
        }
        const pointRows = points.rows.map((point) =>
          h(
            'button',
            {
              type: 'button',
              key: point.id,
              className: 'flb-point',
              'aria-pressed': selected === point.id,
              onClick: () => props.onSelectPoint(selected === point.id ? '' : point.id),
            },
            h('span', { className: 'flb-point-id' }, point.id),
            h('span', { className: 'flb-point-text' }, point.text),
            point.acceptance.length > 0
              ? h(
                  'span',
                  { className: 'flb-point-accept' },
                  `${t('stage.acceptance')}：${point.acceptance.join('；')}`,
                )
              : null,
            h(
              'span',
              { className: 'flb-point-covers' },
              point.covers.length > 0
                ? t('stage.covers', { ids: point.covers.join('、') })
                : t('stage.noCovers'),
            ),
          ),
        )
        const unlinked =
          points.unlinked.length > 0
            ? h(
                'div',
                { className: 'flb-stage-unlinked' },
                h('div', { className: 'flb-label' }, t('stage.unlinked')),
                h(
                  'ul',
                  { className: 'flb-bullets' },
                  points.unlinked.map((text, index) => h('li', { key: index }, text)),
                ),
              )
            : null
        const productBody =
          detail.phase === 'idle' || detail.phase === 'loading'
            ? h('div', { className: 'flb-muted' }, t('stage.loading'))
            : detail.phase === 'error'
              ? h(
                  'div',
                  { className: 'flb-error-inline', role: 'alert' },
                  detail.error || t('wb.error'),
                )
              : h(
                  'div',
                  { className: 'flb-stage-list' },
                  detail.error
                    ? h(
                        'div',
                        { className: 'flb-muted', role: 'status' },
                        t('analysis.progress.staleRead'),
                      )
                    : null,
                  h(AnalysisProgressDetails, {
                    t,
                    progress: productProgress,
                    key: productProgress?.requirementVersion,
                  }),
                  points.rows.length === 0 &&
                  !unlinked &&
                  (!productProgress || productProgress.phase === 'ready')
                    ? h('div', { className: 'flb-muted' }, t('stage.noPoints'))
                    : null,
                  ...pointRows,
                  unlinked,
                )
        const deliveredCount = progress.delivered || 0
        const totalCount = progress.total || tasks.length
        const devBody =
          tasks.length === 0
            ? h('div', { className: 'flb-muted' }, t('wb.noExecutionHint'))
            : h(
                'div',
                { className: 'flb-stage-list' },
                h(
                  'div',
                  { className: 'flb-stage-progress' },
                  h(
                    'div',
                    { className: 'flb-progress-head' },
                    h(
                      'span',
                      { className: 'flb-muted' },
                      t('stage.deliveredCount', {
                        delivered: deliveredCount,
                        total: totalCount,
                      }),
                    ),
                    selected
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'flb-link-button',
                            onClick: () => props.onSelectPoint(''),
                          },
                          t('stage.showAll'),
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'flb-progress' },
                    h('span', {
                      style: {
                        width: `${
                          totalCount > 0 ? Math.round((deliveredCount / totalCount) * 100) : 0
                        }%`,
                      },
                    }),
                  ),
                ),
                ...tasks.map((task) =>
                  h(StageTaskRow, {
                    t,
                    key: task.taskId,
                    task,
                    selected,
                    onOpenTask: (taskId) => props.onOpenTask(taskId, 'overview'),
                    onOpenTaskActivity: (taskId) => props.onOpenTask(taskId, 'activity'),
                  }),
                ),
              )
        const shownScenarios = allScenarios ? scenarios : scenarios.slice(0, 5)
        const verificationBody =
          detail.phase === 'idle' || detail.phase === 'loading'
            ? h('div', { className: 'flb-muted' }, t('stage.loading'))
            : detail.phase === 'error'
              ? h(
                  'div',
                  { className: 'flb-error-inline', role: 'alert' },
                  detail.error || t('wb.error'),
                )
              : h(
                  'div',
                  { className: 'flb-stage-list' },
                  verification
                    ? h(
                        'div',
                        { className: 'flb-stage-candidate' },
                        h(
                          'span',
                          { className: 'flb-muted' },
                          t('stage.verification.candidate', {
                            sha: shortSha(verification.candidateSha256 || ''),
                          }),
                        ),
                        verification.verifiedAt
                          ? h(
                              'span',
                              { className: 'flb-muted' },
                              formatMoment(verification.verifiedAt),
                            )
                          : null,
                      )
                    : h('div', { className: 'flb-muted' }, t('stage.verification.empty')),
                  verification && verification.summary
                    ? h('p', { className: 'flb-text' }, verification.summary)
                    : null,
                  verification &&
                    Array.isArray(verification.blocking) &&
                    verification.blocking.length > 0
                    ? h(
                        'div',
                        { className: 'flb-banner', 'data-tone': 'error' },
                        verification.blocking[0],
                      )
                    : null,
                  anomaly
                    ? h(
                        'div',
                        { className: 'flb-stage-anomaly' },
                        h('div', { className: 'flb-label' }, t('stage.verification.anomaly')),
                        h('div', null, anomaly.blocking[0] || anomaly.failureKind || t('wb.error')),
                      )
                    : null,
                  scenarios.length > 0
                    ? h(
                        'div',
                        { className: 'flb-stage-scenarios' },
                        h('div', { className: 'flb-label' }, t('stage.verification.scenarios')),
                        ...shownScenarios.map((scenario) =>
                          h(
                            'div',
                            { className: 'flb-verify-scenario', key: scenario.name },
                            h('span', { className: 'flb-verify-name' }, scenario.name),
                            h(
                              Chip,
                              {
                                tone:
                                  scenario.status === 'pass'
                                    ? 'success'
                                    : scenario.status === 'fail'
                                      ? 'error'
                                      : 'idle',
                              },
                              t(`stage.scenario.${scenario.status}`),
                            ),
                          ),
                        ),
                        scenarios.length > shownScenarios.length
                          ? h(
                              'button',
                              {
                                type: 'button',
                                className: 'flb-link-button',
                                onClick: () => setAllScenarios(true),
                              },
                              t('stage.verification.more', {
                                count: scenarios.length - shownScenarios.length,
                              }),
                            )
                          : null,
                      )
                    : null,
                  activityCount('verification') > 0
                    ? h(
                        'div',
                        { className: 'flb-muted' },
                        t('stage.verification.history', {
                          count: activityCount('verification'),
                        }),
                      )
                    : null,
                )
        const summaryBar = h(
          'div',
          { className: 'flb-narrow-stages', role: 'group', 'aria-label': t('nav.label') },
          [
            ['product', t('stage.product'), statuses.product],
            ['development', t('stage.development'), statuses.development],
            ['verification', t('stage.verification'), statuses.verification],
          ].map(([stage, label, status]) =>
            h(
              'button',
              {
                type: 'button',
                key: stage,
                className: 'flb-narrow-stage',
                onClick: () => jump(stage),
              },
              h('span', { className: 'flb-narrow-stage-label' }, label),
              h(Chip, { tone: status.tone }, status.label),
            ),
          ),
        )
        return h(
          'div',
          { className: 'flb-stageboard-wrap' },
          summaryBar,
          h(
            'div',
            { className: 'flb-stageboard' },
            h(
              'section',
              { className: 'flb-stagecol', 'data-stage': 'product', key: 'product' },
              h(
                'header',
                { className: 'flb-stagecol-head' },
                h('h3', { className: 'flb-stagecol-title' }, t('stage.product')),
                h(
                  'span',
                  { role: 'status' },
                  h(Chip, { tone: statuses.product.tone }, statuses.product.label),
                ),
              ),
              productBody,
              h(
                'footer',
                { className: 'flb-stage-foot' },
                activityButton('product', activityCount('product'), t('stage.execution')),
              ),
            ),
            h(
              'section',
              { className: 'flb-stagecol', 'data-stage': 'development', key: 'development' },
              h(
                'header',
                { className: 'flb-stagecol-head' },
                h('h3', { className: 'flb-stagecol-title' }, t('stage.development')),
                h(Chip, { tone: statuses.development.tone }, statuses.development.label),
              ),
              devBody,
              h(
                'footer',
                { className: 'flb-stage-foot' },
                props.issues.length > 0
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-link-button',
                        onClick: () => props.onOpenQueue(),
                      },
                      t('stage.issues', { count: props.issues.length }),
                    )
                  : null,
              ),
            ),
            h(
              'section',
              { className: 'flb-stagecol', 'data-stage': 'verification', key: 'verification' },
              h(
                'header',
                { className: 'flb-stagecol-head' },
                h('h3', { className: 'flb-stagecol-title' }, t('stage.verification')),
                h(Chip, { tone: statuses.verification.tone }, statuses.verification.label),
              ),
              verificationBody,
              h(
                'footer',
                { className: 'flb-stage-foot' },
                activityButton('verification', activityCount('verification'), t('stage.execution')),
              ),
            ),
          ),
        )
      }

      function BoardView(props) {
        const read = React.useMemo(() => createReader(t, props.sessionId), [t, props.sessionId])
        const [state, setState] = React.useState({ phase: 'loading', board: null, error: '' })
        const [query, setQuery] = React.useState('')
        const [appliedQuery, setAppliedQuery] = React.useState('')
        const [view, setView] = React.useState('hierarchy')
        const [filter, setFilter] = React.useState('all')
        const [mode, setMode] = React.useState('requirement')
        const [queueFrom, setQueueFrom] = React.useState('requirement')
        const [queueState, setQueueState] = React.useState({
          phase: 'idle',
          data: null,
          error: '',
        })
        const [queuePriority, setQueuePriority] = React.useState('all')
        const [queueNonce, setQueueNonce] = React.useState(0)
        const [selection, setSelection] = React.useState({
          kind: 'requirement',
          reqId: '',
          taskId: '',
          issueId: '',
        })
        const [tab, setTab] = React.useState('overview')
        const [selectedPoint, setSelectedPoint] = React.useState('')
        const [overlay, setOverlay] = React.useState('')
        const [activityStage, setActivityStage] = React.useState('product')
        const [auto, setAuto] = React.useState(true)
        const [readAt, setReadAt] = React.useState('')
        const [opsReadAt, setOpsReadAt] = React.useState('')
        const [productReadAt, setProductReadAt] = React.useState('')
        const [action, setAction] = React.useState({ busy: '', message: '' })
        const [retry, setRetry] = React.useState({ key: '', busy: false, message: '' })
        const [reqDetail, setReqDetail] = React.useState({
          phase: 'idle',
          reqId: '',
          data: null,
          error: '',
        })
        const [taskDetail, setTaskDetail] = React.useState({
          phase: 'idle',
          key: '',
          data: null,
          error: '',
        })
        const [detailNonce, setDetailNonce] = React.useState(0)
        const [taskNonce, setTaskNonce] = React.useState(0)
        const [ops, setOps] = React.useState({ phase: 'idle', data: null, error: '' })
        const [opsSelected, setOpsSelected] = React.useState('')
        const [opsDetail, setOpsDetail] = React.useState({
          phase: 'idle',
          eventId: '',
          data: null,
          error: '',
        })
        const [opsFilter, setOpsFilter] = React.useState('active')
        const [opsBusy, setOpsBusy] = React.useState({ eventId: '', message: '' })
        const [opsNonce, setOpsNonce] = React.useState(0)
        const [reliabilityWindow, setReliabilityWindow] = React.useState('all')
        const [reliability, setReliability] = React.useState({
          phase: 'idle',
          data: null,
          error: '',
          checkedAt: '',
        })
        const reliabilityRevision = React.useRef('')
        const [reliabilityNonce, setReliabilityNonce] = React.useState(0)
        const [product, setProduct] = React.useState({ phase: 'idle', data: null, error: '' })
        const [productQuery, setProductQuery] = React.useState({ status: 'confirmed', offset: 0, limit: 20 })
        const [productNonce, setProductNonce] = React.useState(0)
        const inflight = React.useRef(null)
        const taskInflight = React.useRef(null)
        const lastFocus = React.useRef(null)

        const load = React.useCallback(() => {
          if (inflight.current) inflight.current.abort()
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          inflight.current = controller
          setState((previous) => ({
            phase: previous.board ? 'refreshing' : 'loading',
            board: previous.board,
            error: '',
          }))
          read(
            'board',
            { query: appliedQuery, limit: 100 },
            controller ? controller.signal : undefined,
          )
            .then((board) => {
              if (controller && controller.signal.aborted) return
              setState({ phase: 'ready', board, error: '' })
              setReadAt(board.generatedAt || new Date().toISOString())
            })
            .catch((error) => {
              if (controller && controller.signal.aborted) return
              setState((previous) => ({
                phase: 'error',
                board: previous.board,
                error: error.message || String(error),
              }))
            })
        }, [appliedQuery])

        React.useEffect(() => {
          const timer = setTimeout(() => setAppliedQuery(query.trim()), 300)
          return () => clearTimeout(timer)
        }, [query])

        React.useEffect(() => {
          load()
        }, [load])

        React.useEffect(() => {
          if (!auto) return
          const timer = setInterval(load, 15000)
          return () => clearInterval(timer)
        }, [auto, load])

        const board = state.board
        const requirements = board ? board.requirements || [] : []
        const allTasks = board ? board.tasks || [] : []
        const allIssues = board ? board.issues || [] : []
        const visible = filterRequirements(requirements, filter, allIssues)
        const requirementIssues = (reqId) => allIssues.filter((issue) => issue.reqId === reqId)
        const selectedRequirement =
          requirements.find((requirement) => requirement.reqId === selection.reqId) || null
        const selectedTask = selection.taskId
          ? allTasks.find(
              (task) => task.taskId === selection.taskId && task.reqId === selection.reqId,
            ) || null
          : null
        const selectedIssue = selection.issueId
          ? allIssues.find((issue) => issue.issueId === selection.issueId) || null
          : null
        const activeTask =
          selectedTask ||
          (selectedIssue && selectedIssue.taskId
            ? allTasks.find(
                (task) =>
                  task.taskId === selectedIssue.taskId && task.reqId === selectedIssue.reqId,
              ) || null
            : null)
        const activeRequirement =
          selectedRequirement ||
          (activeTask
            ? requirements.find((requirement) => requirement.reqId === activeTask.reqId) || null
            : null)
        const stageBarTarget = activeRequirement || visible[0] || null
        const stageDetail =
          reqDetail.reqId === stageBarTarget?.reqId
            ? reqDetail
            : { phase: 'loading', data: null, error: '' }
        const selectedAnalysisProgress = stageDetail.data?.analysisProgress
        const selectedActions = requirementActions(stageBarTarget?.actions, selectedAnalysisProgress)
        const stageBarActions = stageActionsFor(selectedActions, 'all')
        const stageBar =
          stageBarTarget !== null && stageBarActions.length > 0
            ? h(
                'div',
                { className: 'flb-stagebar' },
                h('span', { className: 'flb-stagebar-label' }, t('stage.next')),
                h(StageActions, {
                  t,
                  stage: 'all',
                  actions: stageBarActions,
                  busy: action.busy,
                  onAction: (endpoint) => runAction(stageBarTarget, endpoint),
                }),
              )
            : null

        React.useEffect(() => {
          if (selection.reqId || requirements.length === 0) return
          setSelection({
            kind: 'requirement',
            reqId: requirements[0].reqId,
            taskId: '',
            issueId: '',
          })
        }, [selection.reqId, requirements.length])

        // 搜索或筛选把当前需求移出可见列表时，选择器跟到第一条可见需求，
        // 不让下拉框停在一个不在选项里的值上。
        const visibleKey = visible.map((requirement) => requirement.reqId).join('|')
        React.useEffect(() => {
          if (visible.length === 0) return
          if (visible.some((requirement) => requirement.reqId === selection.reqId)) return
          setSelection({
            kind: 'requirement',
            reqId: visible[0].reqId,
            taskId: '',
            issueId: '',
          })
        }, [visibleKey, selection.reqId])

        const detailReqId = activeRequirement?.reqId
        const detailReqVersion = activeRequirement?.version
        const pollDetail = auto && view === 'hierarchy' && mode === 'requirement'
        React.useEffect(() => {
          if (!detailReqId) return undefined
          const controller = new AbortController()
          let timer
          let interval = 4000
          setReqDetail((previous) =>
            previous.reqId === detailReqId &&
            previous.phase === 'ready' &&
            previous.data?.analysisProgress?.requirementVersion === detailReqVersion
              ? previous
              : { phase: 'loading', reqId: detailReqId, data: null, error: '' },
          )
          const refreshDetail = async () => {
            try {
              const data = await read('detail', { reqId: detailReqId }, controller.signal)
              if (controller.signal.aborted) return
              const progressPhase = data.analysisProgress?.phase
              interval =
                progressPhase === 'waiting' || ACTIVE_ANALYSIS_PHASES.has(progressPhase)
                  ? 4000
                  : 15000
              setReqDetail({ phase: 'ready', reqId: detailReqId, data, error: '' })
            } catch (error) {
              if (controller.signal.aborted) return
              setReqDetail((previous) => ({
                ...previous,
                phase: previous.phase === 'ready' ? 'ready' : 'error',
                error: error.message || String(error),
              }))
            } finally {
              if (pollDetail && !controller.signal.aborted) {
                timer = setTimeout(refreshDetail, interval)
              }
            }
          }
          refreshDetail()
          return () => {
            controller.abort()
            clearTimeout(timer)
          }
        }, [read, detailReqId, detailReqVersion, detailNonce, pollDetail])

        React.useEffect(() => {
          const task = activeTask
          if (!task) {
            setTaskDetail({ phase: 'idle', key: '', data: null, error: '' })
            return
          }
          const key = task.reqId + ':' + task.planVersion + ':' + task.taskId
          if (taskDetail.key === key && taskDetail.phase === 'ready') return
          if (taskInflight.current) taskInflight.current.abort()
          const controller = typeof AbortController === 'function' ? new AbortController() : null
          taskInflight.current = controller
          setTaskDetail({ phase: 'loading', key, data: null, error: '' })
          read(
            'task',
            { reqId: task.reqId, taskId: task.taskId, planVersion: task.planVersion },
            controller ? controller.signal : undefined,
          )
            .then((data) => setTaskDetail({ phase: 'ready', key, data, error: '' }))
            .catch((error) => {
              if (controller && controller.signal.aborted) return
              setTaskDetail({
                phase: 'error',
                key,
                data: null,
                error: error.message || String(error),
              })
            })
        }, [
          activeTask && activeTask.reqId,
          activeTask && activeTask.taskId,
          activeTask && activeTask.planVersion,
          taskNonce,
        ])

        React.useEffect(() => {
          if (view !== 'ops') return undefined
          let alive = true
          const loadOps = () => {
            read('ops', {}, undefined)
              .then((value) => {
                if (!alive) return
                setOps({ phase: 'ready', data: value, error: '' })
                setOpsReadAt(new Date().toISOString())
                setOpsSelected(
                  (current) =>
                    current || (value.events && value.events[0] ? value.events[0].eventId : ''),
                )
              })
              .catch((error) => {
                if (!alive) return
                setOps((previous) => ({
                  phase: 'error',
                  data: previous.data,
                  error: error.message || String(error),
                }))
              })
          }
          loadOps()
          const timer = auto ? setInterval(loadOps, 15000) : null
          return () => {
            alive = false
            if (timer) clearInterval(timer)
          }
        }, [view, auto, opsNonce])

        React.useEffect(() => {
          if (view !== 'ops' || !opsSelected) return undefined
          let alive = true
          setOpsDetail({ phase: 'loading', eventId: opsSelected, data: null, error: '' })
          read('ops-detail', { eventId: opsSelected }, undefined)
            .then((value) => {
              if (alive)
                setOpsDetail({ phase: 'ready', eventId: opsSelected, data: value, error: '' })
            })
            .catch((error) => {
              if (alive)
                setOpsDetail({
                  phase: 'error',
                  eventId: opsSelected,
                  data: null,
                  error: error.message || String(error),
                })
            })
          return () => {
            alive = false
          }
        }, [view, opsSelected, opsNonce])

        React.useEffect(() => {
          if (view !== 'reliability') return undefined
          let alive = true
          const checkedAt = () => new Date().toISOString()
          const loadReliability = () => {
            read('reliability', { window: reliabilityWindow }, undefined)
              .then((value) => {
                if (!alive) return
                const revision = value && typeof value.revision === 'string' ? value.revision : ''
                // 版本一致说明指标没变：保留当前数据，不重渲染也不闪动。
                // 窗口必须参与比较：revision 只由事实决定，切换窗口后同一版本仍是不同视图。
                const key = revision === '' ? '' : `${reliabilityWindow}:${revision}`
                if (key !== '' && key === reliabilityRevision.current) {
                  setReliability((previous) => ({
                    ...previous,
                    phase: 'ready',
                    error: '',
                    checkedAt: checkedAt(),
                  }))
                  return
                }
                reliabilityRevision.current = key
                setReliability({
                  phase: 'ready',
                  data: value,
                  error: '',
                  checkedAt: checkedAt(),
                })
              })
              .catch((error) => {
                if (!alive) return
                setReliability((previous) => ({
                  phase: 'error',
                  data: previous.data,
                  error: error.message || String(error),
                  checkedAt: previous.checkedAt,
                }))
              })
          }
          loadReliability()
          const timer = auto ? setInterval(loadReliability, 10000) : null
          return () => {
            alive = false
            if (timer) clearInterval(timer)
          }
        }, [view, auto, reliabilityWindow, reliabilityNonce])

        React.useEffect(() => {
          if (view !== 'product') return undefined
          let alive = true
          read('library', productQuery, undefined)
            .then((value) => {
              if (!alive) return
              setProduct({ phase: 'ready', data: value, error: '' })
              setProductReadAt(new Date().toISOString())
            })
            .catch((error) => {
              if (!alive) return
              setProduct((previous) => ({
                phase: 'error',
                data: previous.data,
                error: error.message || String(error),
              }))
            })
          return () => {
            alive = false
          }
        }, [view, productNonce, productQuery, read])

        // 进入待办队列时读取服务端聚合：分页、优先程度筛选与入口计数同源。
        React.useEffect(() => {
          if (view !== 'hierarchy' || mode !== 'issues') return undefined
          let alive = true
          const loadQueue = () => {
            read('attention', { offset: 0, limit: QUEUE_PAGE_SIZE, priority: queuePriority })
              .then((value) => {
                if (!alive) return
                setQueueState({ phase: 'ready', data: value, error: '' })
              })
              .catch((error) => {
                if (!alive) return
                setQueueState((previous) => ({
                  phase: 'error',
                  data: previous.data,
                  error: error.message || String(error),
                }))
              })
          }
          setQueueState((previous) => ({
            phase: previous.data ? 'refreshing' : 'loading',
            data: previous.data,
            error: '',
          }))
          loadQueue()
          const timer = auto ? setInterval(loadQueue, 15000) : null
          return () => {
            alive = false
            if (timer) clearInterval(timer)
          }
        }, [view, mode, queuePriority, queueNonce, auto])

        /** 追加下一页；翻页失败保留已读行，只显示错误。 */
        const loadQueueMore = () => {
          const current = queueState.data
          if (!current || current.nextOffset === null) return
          if (queueState.phase === 'loading' || queueState.phase === 'refreshing') return
          const offset = current.nextOffset
          setQueueState((previous) => ({ ...previous, phase: 'loading' }))
          read('attention', { offset, limit: QUEUE_PAGE_SIZE, priority: queuePriority })
            .then((value) => {
              setQueueState((previous) => {
                const items = Array.isArray(previous.data?.items) ? previous.data.items : []
                return {
                  phase: 'ready',
                  data: { ...value, offset: 0, items: [...items, ...value.items] },
                  error: '',
                }
              })
            })
            .catch((error) =>
              setQueueState((previous) => ({
                phase: 'error',
                data: previous.data,
                error: error.message || String(error),
              })),
            )
        }

        const openRequirement = (reqId) => {
          setMode('requirement')
          setSelection({ kind: 'requirement', reqId, taskId: '', issueId: '' })
          setSelectedPoint('')
          setTab('overview')
          setOverlay('')
        }
        // 打开窗口前记住发起控件，关闭后把焦点还回去；对象消失时浏览器忽略即可。
        const captureFocus = () => {
          if (overlay) return
          if (typeof document !== 'undefined') lastFocus.current = document.activeElement
        }
        const openRequirementDetail = (reqId) => {
          captureFocus()
          openRequirement(reqId)
          setOverlay('detail')
        }
        const openTask = (reqId, taskId, nextTab) => {
          captureFocus()
          setMode('requirement')
          setSelection({ kind: 'task', reqId, taskId, issueId: '' })
          setTab(nextTab || 'overview')
          setOverlay('detail')
        }
        const openIssue = (issue) => {
          captureFocus()
          setMode('requirement')
          setSelection({
            kind: 'issue',
            reqId: issue.reqId,
            taskId: issue.taskId || '',
            issueId: issue.issueId,
          })
          setTab('overview')
          setOverlay('detail')
        }
        const openStageActivity = (stage) => {
          captureFocus()
          setActivityStage(stage)
          setOverlay('activity')
        }
        const closeOverlay = () => {
          setOverlay('')
          const node = lastFocus.current
          if (
            node &&
            typeof node.focus === 'function' &&
            typeof requestAnimationFrame === 'function'
          ) {
            requestAnimationFrame(() => node.focus())
          }
        }

        React.useEffect(() => {
          if (!overlay) return undefined
          const onKey = (event) => {
            if (event.key === 'Escape') setOverlay('')
          }
          if (typeof document !== 'undefined') document.addEventListener('keydown', onKey)
          return () => {
            if (typeof document !== 'undefined') document.removeEventListener('keydown', onKey)
          }
        }, [overlay])

        const runAction = (requirement, endpoint) => {
          if (action.busy) return
          if (endpoint === 'stop') {
            const confirmed =
              typeof window === 'undefined' || typeof window.confirm !== 'function'
                ? true
                : window.confirm(t('action.stopConfirm'))
            if (!confirmed) return
          }
          const body = actionRequest(t, requirement, endpoint, props.sessionId)
          if (!body) return
          setAction({ busy: endpoint, message: '' })
          read(endpoint, body)
            .then(() => {
              const key = actionSuccessKey(endpoint)
              setAction({ busy: '', message: t(`action.${key}`) })
              load()
              setDetailNonce((value) => value + 1)
            })
            .catch((error) => setAction({ busy: '', message: error.message || String(error) }))
        }

        const runOpsAction = (event, endpoint, extra) => {
          if (opsBusy.eventId) return
          const confirmKey =
            endpoint === 'ops-decide'
              ? extra.decision === 'approve'
                ? 'ops.approveConfirm'
                : 'ops.declineConfirm'
              : endpoint === 'ops-close'
                ? 'ops.closeConfirm'
                : ''
          if (confirmKey) {
            const confirmed =
              typeof window === 'undefined' || typeof window.confirm !== 'function'
                ? false
                : window.confirm(t(confirmKey))
            if (!confirmed) return
          }
          setOpsBusy({ eventId: event.eventId, message: '' })
          const body = { eventId: event.eventId, sessionId: props.sessionId, ...extra }
          read(endpoint, body)
            .then(() => {
              setOpsBusy({ eventId: event.eventId, message: t('ops.done') })
              setOpsNonce((value) => value + 1)
            })
            .catch((error) =>
              setOpsBusy({ eventId: event.eventId, message: error.message || String(error) }),
            )
        }

        const retryTask = (task) => {
          const key = task.reqId + ':' + task.planVersion + ':' + task.taskId
          if (retry.busy && retry.key === key) return
          setRetry({ key, busy: true, message: '' })
          read('retry', {
            reqId: task.reqId,
            planVersion: task.planVersion,
            taskId: task.taskId,
            sessionId: props.sessionId,
          })
            .then(() => {
              setRetry({ key, busy: false, message: t('task.retryQueued') })
              load()
              setDetailNonce((value) => value + 1)
              setTaskNonce((value) => value + 1)
            })
            .catch((error) => {
              setRetry({ key, busy: false, message: error.message || String(error) })
            })
        }

        const attentionTotal =
          board && board.summary && typeof board.summary.attention === 'number'
            ? board.summary.attention
            : 0

        const pageLabels = {
          hierarchy: t('wb.hierarchy'),
          product: t('nav.product'),
          reliability: t('nav.reliability'),
          ops: t('nav.ops'),
        }
        const pageTabs = PAGE_VIEWS.map((key) => [key, pageLabels[key]])

        const refresh = () => {
          if (view === 'reliability') setReliabilityNonce((value) => value + 1)
          else if (view === 'ops') setOpsNonce((value) => value + 1)
          else if (view === 'product') setProductNonce((value) => value + 1)
          else if (mode === 'issues') {
            load()
            setQueueNonce((value) => value + 1)
          } else {
            load()
            setDetailNonce((value) => value + 1)
          }
        }
        const refreshing = state.phase === 'loading' || state.phase === 'refreshing'
        const pageReadAt =
          view === 'reliability'
            ? reliability.checkedAt
            : view === 'ops'
              ? opsReadAt
              : view === 'product'
                ? productReadAt
                : readAt

        const searchBox = h(
          'label',
          { className: 'flb-search' },
          h('span', { className: 'flb-search-icon' }, '⌕'),
          h('input', {
            type: 'search',
            value: query,
            placeholder: t('search.placeholder'),
            'aria-label': t('search.label'),
            title: searchScopeText(t, board ? board.limit : BOARD_LIMIT),
            onChange: (event) => setQuery(event.target.value),
          }),
          query
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'flb-search-clear',
                  onClick: () => setQuery(''),
                  'aria-label': t('search.clear'),
                },
                '×',
              )
            : null,
        )

        /** 按需求：需求选择器与总状态同一行，详情入口就在旁边。 */
        const requirementPicker = () => {
          const current = stageBarTarget
          const currentStatus = stageDetail.data?.status ?? current?.status
          const currentAnalysis = unfinishedAnalysisStatus(t, selectedAnalysisProgress)
          const pendingAnalysisRead =
            currentStatus === 'analysis_failed' && stageDetail.phase === 'loading'
          const focus =
            current && !pendingAnalysisRead
              ? requirementFocus(
                  t,
                  { ...current, status: currentStatus, actions: selectedActions },
                  selectedAnalysisProgress,
                )
              : null
          const displayStatus = (requirement) => {
            if (requirement.reqId !== current?.reqId) return statusLabel(t, requirement.status)
            if (pendingAnalysisRead) return t('stage.loading')
            return currentAnalysis?.label ?? statusLabel(t, currentStatus)
          }
          return h(
            'div',
            { className: 'flb-reqpick' },
            h(
              'label',
              { className: 'flb-reqpick-label' },
              h('span', { className: 'flb-muted' }, t('selector.label')),
              h(
                'select',
                {
                  className: 'flb-select',
                  value: current ? current.reqId : '',
                  'aria-label': t('selector.label'),
                  onChange: (event) => {
                    if (event.target.value) openRequirement(event.target.value)
                  },
                },
                visible.map((requirement) =>
                  h(
                    'option',
                    { value: requirement.reqId, key: requirement.reqId },
                    `${requirement.title} · ${displayStatus(requirement)}`,
                  ),
                ),
              ),
            ),
            h('span', { className: 'flb-muted' }, t('selector.count', { count: visible.length })),
            current &&
            !currentAnalysis &&
            !pendingAnalysisRead &&
            showsLegacyGateWarnings(currentStatus)
              ? h(
                  Chip,
                  { tone: REQUIREMENT_TONES[currentStatus] || 'idle' },
                  statusLabel(t, currentStatus),
                )
              : null,
            focus && showsLegacyGateWarnings(currentStatus)
              ? h('span', { className: 'flb-focus', 'data-tone': focus.tone }, focus.text)
              : null,
            current
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'flb-link-button',
                    onClick: () => openRequirementDetail(current.reqId),
                  },
                  `${t('selector.detail')} ›`,
                )
              : null,
            current &&
              Array.isArray(current.actions) &&
              current.actions.some((action) => !STAGE_ACTIONS.has(action))
              ? h(
                  'details',
                  { className: 'flb-actions-menu' },
                  h('summary', null, t('wb.more')),
                  h(ActionButtons, {
                    t,
                    actions: current.actions,
                    skip: STAGE_ACTIONS,
                    busy: action.busy,
                    onAction: (endpoint) => runAction(current, endpoint),
                  }),
                )
              : null,
            action.message
              ? h('span', { className: 'flb-card-action-message', role: 'status' }, action.message)
              : null,
          )
        }

        const modeBar = h(
          'div',
          { className: 'flb-modebar' },
          h(
            'div',
            { className: 'flb-switch', role: 'group', 'aria-label': t('wb.mode.label') },
            [
              ['requirement', t('wb.mode.requirement')],
              ['tasks', t('wb.mode.tasks')],
            ].map(([key, label]) =>
              h(
                'button',
                {
                  type: 'button',
                  key,
                  className: 'flb-switch-btn',
                  'aria-pressed': mode === key,
                  onClick: () => setMode(key),
                },
                label,
              ),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'flb-queue-link',
              onClick: () => {
                setQueueFrom(mode === 'tasks' ? 'tasks' : 'requirement')
                setMode('issues')
              },
            },
            `${t('wb.queue', { count: attentionTotal })} ›`,
          ),
        )

        const body = () => {
          if (!board) {
            return state.error
              ? h('div', { className: 'flb-error', role: 'alert' }, state.error)
              : h('div', { className: 'flb-empty' }, t('wb.loading'))
          }
          if (view === 'ops') {
            return h(OpsPane, {
              t,
              data: ops.data,
              error: ops.error,
              detail: opsDetail,
              selectedId: opsSelected,
              filter: opsFilter,
              busy: opsBusy,
              onSelect: setOpsSelected,
              onFilter: setOpsFilter,
              onAction: runOpsAction,
            })
          }
          if (view === 'product') {
            return h(ProductPane, {
              t,
              data: product.data,
              error: product.error,
              onQuery: setProductQuery,
              read,
              onRetry: () => setProductNonce((value) => value + 1),
              onRebuildDone: () => setProductNonce((value) => value + 1),
            })
          }
          if (view === 'reliability') {
            return h(ReliabilityPane, {
              t,
              data: reliability.data,
              error: reliability.error,
              checkedAt: reliability.checkedAt,
              onRetry: () => setReliabilityNonce((value) => value + 1),
              onOpenRequirement: (reqId) => {
                setView('hierarchy')
                openRequirement(reqId)
              },
            })
          }
          if (requirements.length === 0) {
            if (board.query) {
              return h(
                'div',
                { className: 'flb-empty flb-empty-large' },
                h('div', null, t('wb.noMatch')),
                h('div', { className: 'flb-muted' }, t('search.noResults', { query: board.query })),
                h(
                  'button',
                  { type: 'button', className: 'flb-card-action', onClick: () => setQuery('') },
                  t('search.clear'),
                ),
              )
            }
            return h(
              'div',
              { className: 'flb-empty flb-empty-large' },
              h('div', null, t('page.empty')),
              h('div', { className: 'flb-muted' }, t('overview.next.submit')),
            )
          }
          if (mode === 'issues') {
            const data = queueState.data
            return h(QueuePane, {
              t,
              rows: attentionRows(t, data && data.items ? data.items : []),
              total: data && typeof data.total === 'number' ? data.total : attentionTotal,
              hasMore: Boolean(data && data.nextOffset !== null && data.nextOffset !== undefined),
              phase: queueState.phase,
              error: queueState.error,
              blockedOnly: queuePriority === 'blocked',
              onBlockedOnly: (value) => setQueuePriority(value ? 'blocked' : 'all'),
              onRefresh: () => setQueueNonce((value) => value + 1),
              onLoadMore: loadQueueMore,
              from: queueFrom,
              onBack: () => setMode(queueFrom),
              onOpen: (row) =>
                row.taskId
                  ? openTask(row.reqId, row.taskId, 'overview')
                  : openRequirementDetail(row.reqId),
            })
          }
          if (visible.length === 0) {
            return h(
              'div',
              { className: 'flb-empty flb-empty-large' },
              h('div', null, t('wb.noMatch')),
              h(
                'button',
                {
                  type: 'button',
                  className: 'flb-card-action',
                  onClick: () => {
                    setQuery('')
                    setFilter('all')
                  },
                },
                t('wb.clear'),
              ),
            )
          }
          if (mode === 'tasks') {
            return h(AllTasksPane, {
              t,
              requirements: visible,
              tasks: allTasks,
              issues: allIssues,
              selectedTaskId: selection.taskId,
              onOpenRequirement: openRequirement,
              onOpenTask: openTask,
              onOpenIssue: openIssue,
            })
          }
          const stageRequirement = activeRequirement || visible[0] || null
          return h(StageBoard, {
            t,
            requirement: stageRequirement,
            tasks: stageRequirement ? wbTasksOf(allTasks, stageRequirement) : [],
            issues: stageRequirement ? requirementIssues(stageRequirement.reqId) : [],
            detail: stageDetail,
            selectedPoint,
            onSelectPoint: setSelectedPoint,
            onOpenTask: (taskId, nextTab) => openTask(stageRequirement.reqId, taskId, nextTab),
            onStageActivity: openStageActivity,
            onOpenQueue: () => {
              setQueueFrom('requirement')
              setMode('issues')
            },
          })
        }

        return h(
          'section',
          { className: 'flb-root' },
          h('style', null, BOARD_CSS),
          h('style', null, OPS_CSS),
          h('style', null, PRODUCT_CSS),
          h('style', null, RELIABILITY_CSS),
          h('style', null, POLISH_CSS),
          h('style', null, PAGE_CSS),
          h(
            'header',
            { className: 'flb-head' },
            h(
              'div',
              { className: 'flb-head-main' },
              h('span', { className: 'flb-title' }, t('view.label')),
              h(
                'span',
                { className: 'flb-sub' },
                board
                  ? t('page.project', { project: boardProjectLabel(board) })
                  : t('page.loading'),
              ),
            ),
            h(
              'div',
              { className: 'flb-head-tools' },
              h(
                'span',
                { className: 'flb-readat' },
                t('page.readAt', { time: pageReadAt ? formatMoment(pageReadAt) : '—' }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'flb-refresh',
                  onClick: refresh,
                  disabled: refreshing,
                },
                state.phase === 'refreshing' ? t('page.refreshing') : t('page.refresh'),
              ),
              view === 'product'
                ? null
                : h(
                    'label',
                    { className: 'flb-auto' },
                    h('input', {
                      type: 'checkbox',
                      checked: auto,
                      onChange: (event) => setAuto(event.target.checked),
                    }),
                    ' ' + t('wb.auto'),
                  ),
            ),
          ),
          h(
            'div',
            { className: 'flb-pagenav' },
            h(
              'nav',
              { className: 'flb-tabs', role: 'tablist', 'aria-label': t('nav.label') },
              pageTabs.map(([key, label]) =>
                h(
                  'button',
                  {
                    type: 'button',
                    key,
                    role: 'tab',
                    className: 'flb-tab',
                    'aria-selected': view === key,
                    onClick: () => {
                      setView(key)
                      setOverlay('')
                    },
                  },
                  label,
                ),
              ),
            ),
          ),
          h(
            'div',
            { className: 'flb-pagebar' },
            view === 'hierarchy' ? modeBar : null,
            view === 'hierarchy' && mode === 'requirement' ? requirementPicker() : null,
            view === 'hierarchy' && mode === 'requirement' ? stageBar : null,
            view === 'hierarchy' ? searchBox : null,
            view === 'hierarchy' && mode === 'requirement'
              ? h(
                  'div',
                  { className: 'flb-toolbar' },
                  ['all', 'active', 'attention'].map((key) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        key,
                        className: 'flb-filter',
                        'aria-pressed': filter === key,
                        onClick: () => setFilter(key),
                      },
                      t(`filter.requirement.${key}`),
                    ),
                  ),
                )
              : null,
            query && view === 'hierarchy'
              ? h(
                  'span',
                  { className: 'flb-search-meta' },
                  t('search.results', {
                    query,
                    count: requirements.length,
                    truncated:
                      board && board.truncated
                        ? t('search.truncated', { limit: board.limit || BOARD_LIMIT })
                        : '',
                  }),
                )
              : null,
            view === 'reliability'
              ? h(
                  'div',
                  {
                    className: 'flb-rel-window',
                    role: 'group',
                    'aria-label': t('reliability.window.label'),
                  },
                  h('span', { className: 'flb-rel-window-label' }, t('reliability.window.label')),
                  RELIABILITY_WINDOW_KEYS.map((key) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        key,
                        'aria-pressed': reliabilityWindow === key,
                        onClick: () => setReliabilityWindow(key),
                      },
                      t(`reliability.window.${key}`),
                    ),
                  ),
                  h('span', { className: 'flb-muted' }, t('reliability.footnote')),
                )
              : null,
          ),
          h(
            'div',
            { className: 'flb-body' },
            state.error && board
              ? h(
                  'div',
                  { className: 'flb-error', role: 'alert' },
                  state.error,
                  h(
                    'button',
                    { type: 'button', className: 'flb-card-action', onClick: load },
                    t('page.retry'),
                  ),
                )
              : null,
            body(),
            h(
              'div',
              { className: 'flb-footer' },
              h(BuildStamp, { t, build: board ? board.build : null }),
              h('span', null, t('overview.boundarySource')),
            ),
            h('div', { className: 'flb-bottom-spacer', 'aria-hidden': 'true' }),
          ),
          overlay
            ? h(
                'div',
                {
                  className: 'flb-overlay',
                  role: 'dialog',
                  'aria-modal': 'true',
                  'aria-label': t(
                    overlay === 'activity'
                      ? activityStage === 'product'
                        ? 'stage.activity.product'
                        : 'stage.activity.verification'
                      : 'overlay.detail',
                  ),
                  onClick: (event) => {
                    if (event.target === event.currentTarget) setOverlay('')
                  },
                },
                h(
                  'div',
                  { className: 'flb-overlay-panel' },
                  h(
                    'div',
                    { className: 'flb-overlay-head' },
                    h(
                      'span',
                      { className: 'flb-overlay-kind' },
                      t(
                        overlay === 'activity'
                          ? activityStage === 'product'
                            ? 'stage.activity.product'
                            : 'stage.activity.verification'
                          : 'overlay.detail',
                      ),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'flb-overlay-close',
                        onClick: closeOverlay,
                        autoFocus: true,
                      },
                      t('overlay.close'),
                    ),
                  ),
                  overlay === 'activity'
                    ? h(StageActivity, { t, stage: activityStage, detail: reqDetail })
                    : h(DetailPane, {
                        t,
                        read,
                        selection: {
                          ...selection,
                          kind: selectedTask ? 'task' : selectedIssue ? 'issue' : 'requirement',
                          reqId:
                            (activeRequirement || selectedRequirement || visible[0] || {}).reqId ||
                            selection.reqId,
                        },
                        requirement: activeRequirement || visible[0] || null,
                        task:
                          selectedTask ||
                          (selectedIssue && selectedIssue.taskId
                            ? allTasks.find(
                                (task) =>
                                  task.taskId === selectedIssue.taskId &&
                                  task.reqId === selectedIssue.reqId,
                              ) || null
                            : null),
                        issue: selectedIssue,
                        tasks: activeRequirement ? wbTasksOf(allTasks, activeRequirement) : [],
                        reqDetail,
                        taskDetail,
                        tab,
                        fullDetail: true,
                        active: tab === 'activity',
                        busy: action.busy,
                        actionMessage: action.message,
                        retry,
                        onOpenRequirement: openRequirement,
                        onOpenTask: openTask,
                        onOpenIssue: openIssue,
                        onTab: setTab,
                        onAction: runAction,
                        onRetry: retryTask,
                        onBack: closeOverlay,
                        onToggleFull: closeOverlay,
                      }),
                ),
              )
            : null,
        )
      }

      if (
        ctx.uiConversation &&
        ctx.uiConversation.events &&
        typeof ctx.uiConversation.events.register === 'function'
      ) {
        for (const node of FLOW_NODES) {
          ctx.effect(
            () => ctx.uiConversation.events.register(node.definition),
            `forgeloop: ${node.key}`,
          )
          ctx.slots.inject('conversation.chat.node', () =>
            ctx.slots.register(
              { name: 'conversation.chat.node', key: node.key, locale: NS },
              node.component,
            ),
          )
        }
      }

      ctx.slots.inject('conversation.chat.turnTail', () =>
        ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: 'forgeloop-requirements',
            order: 80,
            locale: NS,
          },
          RequirementsTail,
        ),
      )

      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
          {
            name: 'conversation.view',
            id: 'forgeloop',
            order: 20,
            locale: NS,
            label: () => t('view.label'),
          },
          BoardView,
        ),
      )
    }

    return {
      name: 'forgeloop-board',
      inject: ['slots', 'locale', 'uiConversation'],
      apply,
      // 无浏览器视图测试的只读入口；宿主只消费 name/inject/apply。
      __components: { RequirementDetail, BuildStamp },
      __views: PAGE_VIEWS,
      __rules: {
        isTerminalStatus,
        filterRequirements,
        tasksForProgress,
        showsLegacyGateWarnings,
        searchScopeText,
        attentionRows,
        stageActionsFor,
        STAGE_ACTIONS,
        filterLibraryEntries,
        libraryTopicDirectory,
        filterLibraryTopic,
        businessPointRows,
        stageStatuses,
        verificationAnomaly,
        verificationScenarioRows,
        reliabilityVerdict,
        reliabilityRateTone,
        shortReqId,
        requirementFocus,
        boardProjectLabel,
        shouldRenderSessionTail,
      },
      __actions: { body: actionRequest, successKey: actionSuccessKey },
    }
  },
})
