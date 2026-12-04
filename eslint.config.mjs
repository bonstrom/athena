import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import unusedImports from 'eslint-plugin-unused-imports';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      'node_modules/',
      'build/',
      'dist/',
      'coverage/',
      '**/__mocks__/',
      '**/*.min.*',
      '**/*.bundle.*',
      '**/*.generated.*',
      'public/',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  react.configs.flat.recommended,
  react.configs.flat['jsx-runtime'],
  reactHooks.configs.flat['recommended-latest'] ?? reactHooks.configs['recommended-latest'],
  jsxA11y.flatConfigs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        ecmaFeatures: { jsx: true },
        project: ['./tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { 'unused-imports': unusedImports },
    settings: { react: { version: '19.1' } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/explicit-function-return-type': 'warn',
      '@typescript-eslint/no-unused-vars': 'off',
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'warn',
        { vars: 'all', varsIgnorePattern: '^_', args: 'after-used', argsIgnorePattern: '^_' },
      ],
      'react/prop-types': 'off',
      'react/jsx-boolean-value': ['warn', 'never'],
      'react/self-closing-comp': 'warn',
      'react/react-in-jsx-scope': 'off',

      // Keep typescript-eslint v5's default for this rule (numbers were allowed in template literals).
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],

      // typescript-eslint v5's `strict` preset reported these as warnings; v8's `strictTypeChecked` makes them errors.
      // Keep the previous severity.
      ...Object.fromEntries(
        [
          'no-base-to-string',
          'no-duplicate-enum-values',
          'no-dynamic-delete',
          'no-extraneous-class',
          'no-invalid-void-type',
          'no-meaningless-void-operator',
          'no-mixed-enums',
          'no-non-null-asserted-nullish-coalescing',
          'no-unnecessary-boolean-literal-compare',
          'no-unnecessary-condition',
          'no-unnecessary-type-arguments',
          'no-unsafe-declaration-merging',
          'no-unsafe-enum-comparison',
          'no-useless-constructor',
          'prefer-literal-enum-member',
          'prefer-reduce-type-parameter',
          'prefer-return-this-type',
          'unified-signatures',
        ].map((rule) => [`@typescript-eslint/${rule}`, 'warn']),
      ),

      // Rules newly enabled by the ESLint 10 / typescript-eslint 8 / react-hooks 7 presets that were not part of the
      // previous lint policy. Turned off so the toolchain upgrade does not change what is enforced; adopt them one at a
      // time in follow-up work (hit counts as of the upgrade in parentheses).
      'no-useless-assignment': 'off', // (4)
      'preserve-caught-error': 'off', // (3)
      '@typescript-eslint/no-confusing-void-expression': 'off', // (280)
      '@typescript-eslint/no-deprecated': 'off', // (38)
      '@typescript-eslint/no-generated-empty-object-type': 'off', // (2)
      '@typescript-eslint/no-misused-spread': 'off', // (1)
      '@typescript-eslint/no-unnecessary-template-expression': 'off', // (1)
      '@typescript-eslint/no-unnecessary-type-conversion': 'off', // (5)
      '@typescript-eslint/no-unnecessary-type-parameters': 'off', // (2)
      '@typescript-eslint/no-useless-default-assignment': 'off', // (2)
      '@typescript-eslint/prefer-promise-reject-errors': 'off', // (2)
      '@typescript-eslint/return-await': 'off', // (1)
      '@typescript-eslint/use-unknown-in-catch-callback-variable': 'off', // (2)
      'react-hooks/immutability': 'off', // (2)
      'react-hooks/refs': 'off', // (23)
      'react-hooks/set-state-in-effect': 'off', // (25)
    },
  },
  {
    files: ['**/*.js', '**/*.cjs', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
