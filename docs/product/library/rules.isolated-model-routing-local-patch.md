<!-- library
{
  "id": "rules.isolated-model-routing-local-patch",
  "title": "隔离验证模型路由由本地 patch 叠加",
  "status": "draft",
  "topics": [
    "isolated.verification",
    "model.routing",
    "local.config",
    "secret.source"
  ],
  "summary": "隔离验证的模型路由属于本机配置，由本地 patch 叠加，未指定时沿用默认模型；密钥按 patch 声明的环境变量从启动环境读取，不硬编码 provider。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.isolated-model-routing-local-patch",
  "updatedAt": "2026-12-01"
}
-->

# 隔离验证模型路由由本地 patch 叠加

## 业务目标

让隔离验证的模型选择与本机配置解耦，避免把 provider 与模型写死。

## 用户与角色

- 验证执行者
- 本机配置维护者

## 触发与前提

启动隔离验证会话。

## 预期行为

未提供本地 patch 时使用派生模板默认模型；提供本地 patch 时叠加其模型路由；成功路径的密钥按 patch 声明的环境变量从启动环境读取。

## 业务规则

- 不把 provider 与 model 写进验证脚本
- 未指定本地 patch 时沿用默认模型
- 本地 patch 叠加模型路由
- 密钥按 patch 声明的环境变量从启动环境读取
- 不硬编码 provider 名称

## 例外与边界

- 缺少密钥时按默认模板或 patch 声明给出明确缺失项并失败

## 可观察验收

- 无本地 patch 时隔离验证按默认模型启动
- 提供本地 patch 时实际生效的模型路由与 patch 一致
- 缺少密钥时错误信息指出缺失项

## 适用范围与版本

隔离会话端到端验证，2026-11 版本

## 业务归属与知识类型

platform.isolated-verification · constraint

## 证据

- [EV-9f96320fd72e] [git] 0b9a2c91b0e6153f4abe909a2e59ac2894e779a0 · docs/verification/status.md, packages/forgeloop/README.md, scripts/ts/isolated-session-e2e.ts · 2026-11-30 · sha256:f12d43eada8d10ae1fb793d6bc85f8fc
  摘录：模型路由属于本机配置，
  由 FORGELOOP_ISOLATED_PATCH 指向的本地 patch 叠加，未指定时沿用派生模板
  默认模型；成功路径的密钥按 patch 的 apiKeyEnv 从启动环境读取，不再硬编码
  provider 名称。

## 证据缺口与待澄清

- 本地 patch 的文件格式与 apiKeyEnv 字段细节未在证据中说明
- 派生模板默认模型的具体值未在证据中列出
