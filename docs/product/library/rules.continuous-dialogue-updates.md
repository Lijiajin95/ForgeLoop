<!-- library
{
  "id": "rules.continuous-dialogue-updates",
  "title": "ForgeLoop 更新以连续对话呈现",
  "status": "draft",
  "topics": [
    "conversation.continuous",
    "chat.presentation",
    "product.experience"
  ],
  "summary": "业务会话将 ForgeLoop 的进度更新组织成一段连续对话，使用户沿同一叙事线看到状态变化，而不是被拆散的通知。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.continuous-dialogue-updates",
  "updatedAt": "2026-12-01"
}
-->

# ForgeLoop 更新以连续对话呈现

## 业务目标

降低理解成本，让用户在同一对话上下文中跟进 ForgeLoop 的进展。

## 用户与角色

- 业务对话用户
- ForgeLoop 更新发布者

## 触发与前提

ForgeLoop 产生进度、状态或结果更新。

## 预期行为

更新按对话方式连续呈现在会话中；桌面与移动端保持一致的连续叙事。

## 业务规则

- 更新不拆散为互不关联的独立通知
- 同一任务的更新沿会话时间线连续呈现

## 例外与边界

- 证据未说明哪些更新可打断连续线

## 可观察验收

- 用户在业务会话中按时间顺序看到 ForgeLoop 的连续更新
- 桌面端与移动端都能看到连续呈现的更新

## 适用范围与版本

业务对话界面，2026-11 版本

## 业务归属与知识类型

conversation.continuous-dialogue · goal

## 证据

- [EV-2b2ae138e70c] [git] 01ce609ca77eb40ce54165b75ec78f85eee73ede · docs/verification/status.md · 2026-11-30 · sha256:1383b2fb17fd395f26f82dc59a621bd5
  摘录：docs(status): record continuous dialogue candidate verification
- [EV-74f9959b34eb] [git] 23f99a3494c3b8f54aa7e7e53a50c50645299006 · CONTEXT.md, docs/development/architecture.md, docs/product/business-conversation-ui.md, docs/product/product.md, docs/verification/status.md · 2026-11-30 · sha256:3cc28b5c4424f4e26091f49a9ec0ec1f
  摘录：fix(chat): present ForgeLoop updates as a continuous dialogue
- [EV-308c0e5b0143] [git] 65b0c1b93f8c9cd68484e7c29d8d6f55e4eff470 · docs/README.md, docs/product/assets/business-conversation/continuous-dialogue-desktop.png, docs/product/assets/business-conversation/continuous-dialogue-mobile.png, docs/product/business-conversation-ui.md · 2026-11-30 · sha256:ffa08717710bab4dbb027460c879c964
  摘录：docs(product): add continuous dialogue design and prototype images

## 证据缺口与待澄清

- 连续呈现的具体交互与更新粒度未在证据中说明
- 仅有设计与提交标题，未给出可核对的行为细节
