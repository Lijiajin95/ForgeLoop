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

## 已知缺口

测试与脚本已与服务端共用同一套规则（`typescript/no-unsafe-*`、`consistent-type-assertions: never`、
`no-non-null-assertion`、`no-unnecessary-condition`、`strict-boolean-expressions`、`require-await`、
`await-thenable`、复杂度与行长限制），`.oxlintrc.json` 的 tests/scripts override 不再保留规则缺口；
`tsconfig.tests.json` 同时打开 `skipLibCheck: false`。

客户端为避免 tsgolint 的索引访问误报，暂时关闭
`typescript/no-unnecessary-condition` 与 `typescript/strict-boolean-expressions`，其余规则照常；
上游修复后应移除这两个客户端关闭项，不需要改动客户端源码。

## 变更要求

新增规则先进入 `.oxlintrc.json`，并先在变更文件上通过；不得用目录 ignore、规则关闭或
disable 注释绕过。确属规则缺陷的抑制必须写明原因，并优先登记到本节的已知缺口。
