import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import { productionRules } from './eslint.rules.ts'

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/lib/**', '**/dist/**', '**/coverage/**', '.cache/**'],
  },
  js.configs.recommended,
  {
    files: ['packages/forgeloop/src/client/**/*.ts'],
    extends: [...tseslint.configs.strictTypeChecked],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    languageOptions: {
      parserOptions: {
        project: ['./packages/forgeloop/tsconfig.client.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      ...productionRules,
      '@typescript-eslint/require-await': 'error',
      'no-useless-assignment': 'error',
    },
  },
)
