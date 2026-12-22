export const ATTRIBUTION_CONTRACT = `失败归因（verdict=block 时必须给出 attribution，verdict=pass 时可省略）：
在 JSON 顶层增加 "attribution": {"kind": "...", "requires_code_change": true 或 false, "reason": "归因依据"}。
kind 取值：implementation_defect（候选实现确实违反已批准需求）、missing_evidence（命令输出缺少可核对证据）、verification_script_error（验证脚本自身报错）、verification_plan_error（验证计划错误）、environment_error（环境故障）、tool_error（工具故障）、requirement_ambiguity（需求不清）、authorization_required（等待授权）、unknown（无法判断）。
只有确认候选实现违反已批准需求时 requires_code_change 才能为 true；证据不足、脚本错误、环境/工具故障、需求不清或无法判断时必须为 false。不得为了触发修复把证据不足归为 implementation_defect。`
