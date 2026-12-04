export interface DocCandidate {
  readonly path: string
  readonly coveredBy: readonly string[]
}

export interface SlimInput {
  readonly docs: readonly DocCandidate[]
  readonly keepPaths: readonly string[]
}

export interface SlimEntries {
  readonly deletable: readonly DocCandidate[]
  readonly blocked: readonly DocCandidate[]
  readonly keep: readonly DocCandidate[]
}

export interface SlimPlan extends SlimEntries {
  /** 计划永远不声明已执行：删除必须单独获得授权后由其调用方执行。 */
  readonly executed: false
}

/** 只做分类，不删除任何文件。删除动作必须由获得授权的调用方执行。 */
export function planSlimming(input: SlimInput): SlimPlan {
  const keepSet = new Set(input.keepPaths)
  const deletable: DocCandidate[] = []
  const blocked: DocCandidate[] = []
  const keep: DocCandidate[] = []
  for (const doc of input.docs) {
    if (keepSet.has(doc.path)) keep.push(doc)
    else if (doc.coveredBy.length > 0) deletable.push(doc)
    else blocked.push(doc)
  }
  return { deletable, blocked, keep, executed: false }
}

export function renderSlimPlan(plan: SlimPlan): string {
  const lines = ['# 仓库瘦身计划（dry-run，不删除任何文件）', '']
  lines.push(`可删 ${plan.deletable.length} 个；阻塞 ${plan.blocked.length} 个；保留 ${plan.keep.length} 个。`, '')
  lines.push(`## 可删（系统已承载，${plan.deletable.length} 个）`, '')
  for (const doc of plan.deletable) {
    lines.push(`- \`${doc.path}\`｜承载：${doc.coveredBy.join('、')}`)
  }
  lines.push('', `## 阻塞（系统尚无承载，${plan.blocked.length} 个）`, '')
  for (const doc of plan.blocked) {
    lines.push(`- \`${doc.path}\`｜尚无承载，删除会丢内容`)
  }
  lines.push('', `## 保留（${plan.keep.length} 个）`, '')
  for (const doc of plan.keep) {
    lines.push(`- \`${doc.path}\``)
  }
  return lines.join('\n')
}
