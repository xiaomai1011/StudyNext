import js from '@eslint/js'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'out/**',
      'release/**',
      'coverage/**',
      'test-results/**',
      'playwright-report/**',
      'build/**',
      '.tmp-*/**',
      'scripts/**'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true }
      },
      globals: {
        ...globals.node,
        ...globals.browser
      }
    },
    plugins: {
      'react-hooks': reactHooks
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // Pre-existing non-reassigned `let` bindings live in unowned modules.
      'prefer-const': 'warn',
      // Text sanitizers intentionally strip control characters (\u0000-\u001f)
      // from portal HTML, notes and ICS fields.
      'no-control-regex': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_'
        }
      ]
    }
  },
  {
    files: ['src/shared/download-error.ts'],
    rules: {
      // Redundant escape inside a regex character class.
      'no-useless-escape': 'warn'
    }
  },
  {
    files: ['tests/e2e/**/*.ts'],
    rules: {
      // Existing E2E polling helpers throw from finally; keep them visible as
      // warnings until the owning specs are refactored.
      'no-unsafe-finally': 'warn'
    }
  }
)
