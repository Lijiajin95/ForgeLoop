export const ATTRIBUTION_CONTRACT = `失败归因（verdict=block 时必须给出 attribution，verdict=pass 时可省略）：
在 JSON 顶层增加 "attribution": {"kind": "...", "requires_code_change": true 或 false, "reason": "归因依据"}。
kind 取值：implementation_defect（候选实现确实违反已批准需求）、missing_evidence（命令输出缺少可核对证据）、verification_script_error（验证脚本自身报错）、verification_plan_error（验证计划错误）、environment_error（环境故障）、tool_error（工具故障）、requirement_ambiguity（需求不清）、authorization_required（等待授权）、unknown（无法判断）。
只有确认候选实现违反已批准需求时 requires_code_change 才能为 true；证据不足、脚本错误、环境/工具故障、需求不清或无法判断时必须为 false。不得为了触发修复把证据不足归为 implementation_defect。`

export const ACCEPTANCE_EVIDENCE_CONTRACT = `验收证据契约（研发、测试、终审共同遵守）：
- 需求点名的业务字段（如 state、evidence、waitingFor、handler）必须给出命令输出中逐字可核对的实际取值，不能只写「测试通过」计数或模型自述。
- 每个业务场景 / 验收项的 evidence 必须引用命令输出原文（至少 8 个字符）。
- 错误对照必须命中业务断言（期望的字段或状态值）；准备失败、缺脚本、缺文件不算反例通过。
- 非功能要求（只读性、权限拒绝、幂等）同样需要可核对证据：操作前后快照、403 响应不含四字段等。
- 可以脱敏，但脱敏不得破坏字段名与取值的可核对性。`
