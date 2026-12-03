<!-- library
{
  "id": "rules.session-event-fallback",
  "title": "宿主拒绝会话追加时保留回退",
  "status": "draft",
  "topics": [
    "session.event",
    "host.compatibility",
    "fallback.persistence"
  ],
  "summary": "向宿主追加会话记录时，若宿主只接受真实会话对象并拒绝当前会话，系统改用会话回退追加，保证事件不被丢弃。",
  "source": "library-rebuild:lrb-20261201032354-bbc02883#rules.session-event-fallback",
  "updatedAt": "2026-12-01"
}
-->

# 宿主拒绝会话追加时保留回退

## 业务目标

避免宿主接口收紧导致会话事件静默丢失。

## 用户与角色

- 插件运行时
- 宿主
- 会话使用者

## 触发与前提

插件向宿主追加会话事件，宿主拒绝该会话。

## 预期行为

优先使用宿主追加；被拒绝时保持会话追加回退，使事件仍写入会话。

## 业务规则

- 宿主拒绝追加时不得直接丢弃事件
- 回退路径保持会话事件可读

## 例外与边界

- 证据未说明回退也失败时的处理

## 可观察验收

- 宿主拒绝追加时事件仍可在会话中读到
- 使用测试替身时会话事件不因宿主不接受而丢失

## 适用范围与版本

会话事件记录，兼容测试替身与旧宿主，2026-11 版本

## 业务归属与知识类型

platform.session-events · constraint

## 证据

- [EV-4268bbb4c61c] [git] 3e2578a0e8ea3b23fefbb789392ae49ca5576005 · packages/forgeloop/src/session/events.ts, packages/forgeloop/src/session/host-appender.ts, packages/forgeloop/tests/coverage-session-events-host.test.ts, packages/forgeloop/tests/coverage-small-modules.test.ts · 2026-11-30 · sha256:7a3b3fc4e9dcf8e94de6782965f40e6e
  摘录：DSH appendPluginRecord only accepts a real Session instance; keep the session append fallback for test doubles and older hosts instead of dropping the event.

## 证据缺口与待澄清

- 回退持久化位置与宿主版本边界未在证据中说明
