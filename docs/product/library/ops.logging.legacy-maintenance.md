<!-- library
{
  "id": "ops.logging.legacy-maintenance",
  "title": "日志维护兼容旧命名并压缩陈旧主日志",
  "status": "draft",
  "topics": [
    "logging.maintenance",
    "logging.legacy",
    "logging.compression",
    "logging.cleanup"
  ],
  "summary": "日志维护识别旧日期命名日志及压缩文件，过期清理覆盖旧文件；陈旧主日志满足条件时压缩，压缩期间大小变化则保留原文件。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#ops.logging.legacy-maintenance",
  "updatedAt": "2026-12-01"
}
-->

# 日志维护兼容旧命名并压缩陈旧主日志

## 业务目标

避免历史命名差异导致日志残留，同时不丢失仍在写入的主日志。

## 用户与角色

- 运维人员
- 日志维护任务
- 查看日志的用户

## 触发与前提

执行日志维护、清理或压缩时

## 预期行为

系统识别旧日期命名日志及其压缩文件；过期删除覆盖旧压缩文件；旧主日志在同目录已有新命名文件或最后修改早于当天时压缩；压缩期间大小变化则保留原文件。

## 业务规则

- 旧日期命名日志及其压缩文件都纳入维护。
- 过期删除同样覆盖旧压缩文件。
- 同目录已有新命名文件，或旧主日志最后修改早于当天时执行压缩。
- 压缩期间大小变化则保留原文件，不替换。

## 例外与边界

- 压缩期间文件仍在变化时保留原文件。
- 未过期的旧命名日志不删除。

## 可观察验收

- 旧命名的过期日志及对应压缩文件会被清理。
- 陈旧主日志被压缩；压缩期间有写入时原文件保留。

## 适用范围与版本

运行日志维护，2026-11 版本

## 业务归属与知识类型

operations · rule

## 证据

- [EV-bc751c4c2de5] [git] 2fdb0d491363ed21a3c223f3f1f96f2990672e89 · docs/development/architecture.md, docs/verification/status.md, packages/forgeloop/coverage/coverage-summary.json, packages/forgeloop/src/runtime/execution-plan.ts, packages/forgeloop/src/runtime/log.ts · 2026-11-25 · sha256:e80d71db331d891dc931d5de0046873e
  摘录：识别旧命名 plugin-<date>[-<n>].log 及其 .gz，过期删除同样覆盖旧压缩文件；旧 plugin.log 在同目录已有新命名文件或最后修改早于今天时压缩，压缩期间大小变化则保留原文件。

## 证据缺口与待澄清

- 与已确认的“保留全部历史，不删除或覆盖既有日志”存在口径差异，需确认本规则适用的日志范围。
- 旧命名可识别的起始时间未说明。
