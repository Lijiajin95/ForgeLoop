# ESLint 门禁策略

## 目标

新增和修改的生产代码从写入时就满足严格规则，不依赖事后大规模重构。

## 分层

- `eslint.config.ts`：Node 服务端、测试、脚本。
- `eslint.client.config.ts`：浏览器客户端，使用 `tsconfig.client.json`。
- `eslint.rules.ts`：两侧共享的生产规则，防止规则漂移。
- `.githooks/pre-commit`：暂存区含客户端 `.ts` 时执行 `npm run lint:client -- --staged`。

客户端提交门禁只检查暂存文件，且要求 **0 错误**；新增客户端文件默认纳入，不存在按目录豁免。

## 已启用的硬约束

- `typescript-eslint` `strictTypeChecked`
- `no-explicit-any`、`consistent-type-assertions: never`、`no-non-null-assertion`
- `no-unsafe-*`、`no-floating-promises`、`no-misused-promises`
- `no-unnecessary-condition`、`switch-exhaustiveness-check`
- `complexity: 15`、`max-lines-per-function: 300`、`max-statements: 40`
- `max-lines: 2000`、`max-params: 4`、`max-depth: 7`
- `reportUnusedDisableDirectives: error`
- `--max-warnings=0`

## 全局 ignore 的约束

ESLint flat config 中，全局 `ignores` 必须位于**只包含 `ignores` 的对象**。同一对象再加入 `linterOptions`、`rules` 等键，会把它降级为普通配置，ignore 失效。

## 已知缺口

这些规则尚未启用或尚未全量通过，不能声称零豁免：

- `@typescript-eslint/strict-boolean-expressions`：已启用，客户端与服务端均为 0。
- `@typescript-eslint/require-await`：已开启，客户端与服务端均为 0。
- `no-useless-assignment`：已开启，客户端与服务端均为 0。
- 客户端全量规则当前为 0 错误，`npm run lint:client` 通过；提交门禁仍只检查暂存文件，防止回退。
- 索引签名：客户端与服务端均为 0。
- 测试/脚本已纳入 `tsconfig.tests.json` 与类型感知 ESLint（`recommendedTypeChecked`），`no-explicit-any` 为 error；当前 0 个显式 `any`、0 个类型错误。
- 构建脚本已迁移为 TypeScript，受跟踪 JavaScript 为 0。
- 客户端逐文件覆盖率已纳入 `vitest.config.ts`，当前 lines 99.81%、branches 98.4%、functions 100%，满足 90/95/85。

## 变更要求

新增规则先进入 `eslint.rules.ts` 或客户端配置，并先在变更文件上通过；不得用目录 ignore、规则关闭或 disable 注释绕过。
