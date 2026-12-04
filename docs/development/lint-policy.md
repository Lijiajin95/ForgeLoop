# oxlint 门禁策略

## 目标

新增和修改的生产代码从写入时就满足严格规则，不依赖事后大规模重构。

## 分层

- `.oxlintrc.json`：共享规则与忽略项，开启 `typeAware` 与
  `reportUnusedDisableDirectives: error`。
- 根 `tsconfig.json`：solution 式工程引用（`files: []` + 三个子项目），供 `oxlint-tsgolint`
  按文件归属选择正确 program；缺它时 tsgolint 用默认编译选项，会丢失 `noUncheckedIndexedAccess`
  并对 `arr[0]?.x` 报假阳性。
- `scripts/ts/run-oxlint.ts`：按编译器面分三次运行 oxlint：服务端源码用
  `packages/forgeloop/tsconfig.json`，测试与脚本用 `tsconfig.tests.json`，客户端用
  `packages/forgeloop/tsconfig.client.json`。
- `scripts/ts/lint-client.ts`：暂存区含客户端 `.ts` 时只检查这些文件，其余情况检查整个
  客户端目录，使用同一份规则和客户端 `tsconfig`。
- `.githooks/pre-commit`：代码提交经 `make commit-check`、文档提交经
  `make check-static`，两者都包含 `make lint`。

客户端提交门禁要求 **0 错误**；新增客户端文件默认纳入，不存在按目录豁免。

## 已启用的硬约束

- `typescript/no-unsafe-*`（argument、assignment、call、member-access、return 等）
- `typescript/no-floating-promises`、`typescript/no-misused-promises`、`typescript/await-thenable`
- `typescript/no-explicit-any`、`typescript/consistent-type-assertions: never`、`typescript/no-non-null-assertion`
- `typescript/no-unnecessary-condition`、`typescript/strict-boolean-expressions`、`typescript/switch-exhaustiveness-check`
- `typescript/restrict-template-expressions`、`typescript/require-await`
- `complexity: 15`、`max-lines-per-function: 300`、`max-statements: 40`
- `max-lines: 2000`、`max-params: 4`、`max-depth: 7`
- `no-useless-assignment`、`no-unused-vars`
- `reportUnusedDisableDirectives: error`、`--deny-warnings`

## 规则缺口与工具误报

`.oxlintrc.json` 不存在任何 `off` 或降级项（根 `rules` 为空，根 `categories.correctness: off`
只关闭类别预设，不代表单条规则放行）。三个 override 的实际规模：

- `packages/forgeloop/src/**/*.ts`：**28 条**显式规则；
- `packages/forgeloop/tests/**/*.ts`、`scripts/ts/**/*.ts`、`packages/forgeloop/scripts/**/*.ts`：**28 条**，
  与上一面逐条一致（含 `typescript/no-unsafe-*`、`consistent-type-assertions: never`、
  `no-non-null-assertion`、`no-unnecessary-condition`、`strict-boolean-expressions`、`require-await`、
  `await-thenable`、复杂度与行长限制）；
- `packages/forgeloop/src/client/**/*.ts`：**只有 2 条**（`no-unnecessary-condition`、
  `strict-boolean-expressions`），是**在继承根规则之外的追加项**，不是独立的一套 28 条。
  因此客户端的实际受检范围按“根规则 + 这 2 条”理解，不能等同于服务端的 28 条。

`tsconfig.tests.json` 同时打开 `skipLibCheck: false`。

### 已知工具误报：tsgolint 丢失 `noUncheckedIndexedAccess`

- 现象：`oxlint-tsgolint` 解析 program 时若拿不到带严格选项的 tsconfig，会按默认编译选项推断类型，
  `values[0]` 被当成 `T` 而不是 `T | undefined`，于是 `values[0]?.x`、`values[0] ?? fallback`
  被报成 “Unnecessary optional chain/conditional”，并连带触发 `strict-boolean-expressions`。
- 影响面：只影响 type-aware 规则；`--tsconfig` 参数本身不足以修正，因为 tsgolint 读取的是仓库根
  工程。历史上（§386）曾因此对客户端关闭上述两条规则、并让测试/脚本承受 189 条误报。
- 处理：保留规则、修工具输入而不是关规则。仓库根新增 solution 式 `tsconfig.json`
  （`files: []` + 服务端/客户端/测试三个工程引用），tsgolint 据此按文件归属选择正确 program，
  误报消失；三个面因此都能在**不关闭任何规则**的情况下保持 0 错误。
- 代码侧约定：仍按显式 `| undefined` 标注、`.at(i)` 或先判空再访问的方式书写索引访问，
  使代码在“正确类型模型”下就成立，不依赖工具行为。
- 上游记录：<https://github.com/oxc-project/oxc/issues/24772>（同类误报的 issue），
  修复后本节保留为历史说明，规则与根 `tsconfig.json` 不回退。

## 变更要求

新增规则先进入 `.oxlintrc.json`，并先在变更文件上通过；不得用目录 ignore、规则关闭或
disable 注释绕过。确属规则缺陷的抑制必须写明原因，并优先登记到本节的已知缺口。
