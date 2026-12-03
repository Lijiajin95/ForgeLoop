import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import { productionRules } from './eslint.rules.ts'

/**
 * 代码可靠性门禁：
 * - src 使用类型感知规则（异步、类型断言、穷尽 switch、复杂度）；
 * - tests / scripts 使用无类型规则，避免为测试再建一套 program 拖慢检查。
 * 未接入的规则（non-null、unnecessary-condition 等）见 docs/verification/status.md 的 ratchet 清单。
 */
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/lib/**',
      '**/dist/**',
      '**/coverage/**',
      '.cache/**',
      'packages/forgeloop/client.js',
      'packages/forgeloop/src/client/**',
    ],
  },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  {
    files: ['packages/forgeloop/scripts/build-client.ts'],
    languageOptions: { parser: tseslint.parser },
  },
  {
    files: ['packages/forgeloop/src/**/*.ts'],
    extends: [...tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ['./packages/forgeloop/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: productionRules,
  },
  {
    files: [
      'packages/forgeloop/tests/**/*.ts',
      'scripts/ts/**/*.ts',
      'packages/forgeloop/scripts/**/*.ts',
      'packages/forgeloop/scripts/*.ts',
    ],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.tests.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/await-thenable': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
)
