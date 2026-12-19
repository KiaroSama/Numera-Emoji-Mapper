import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [...(cloudflare.ignorePatterns ?? []), 'dist/**', '.wrangler/**'],
  options: {
    // TypeScript compilation is enforced separately by `tsc --noEmit` and `tsc -p tsconfig.workerd.json --noEmit`.
    typeCheck: false,
  },
  rules: {
    // Passing baseline adoption of @cloudflare/oxlint-config (migrate-oxlint-config Step 1).
    // Remove these temporary overrides one rule per reviewable commit in follow-up passes.
    'eslint/curly': 'off',
    'eslint/eqeqeq': 'off',
    'eslint/no-console': 'off',
    'eslint/no-misleading-character-class': 'off',
    'eslint/no-promise-executor-return': 'off',
    'eslint/no-unexpected-multiline': 'off',
    'eslint/no-useless-assignment': 'off',
    'eslint/no-useless-escape': 'off',
    'import/consistent-type-specifier-style': 'off',
    'quality/no-array-filter-map': 'off',
    'quality/no-chained-type-assertions': 'off',
    'quality/no-conditional-empty-object-spread': 'off',
    'quality/no-unknown-returns': 'off',
    'quality/no-unsafe-dictionary-type': 'off',
    'typescript/array-type': 'off',
    'typescript/consistent-type-imports': 'off',
    'typescript/no-floating-promises': 'off',
    'typescript/no-misused-promises': 'off',
    'typescript/no-non-null-assertion': 'off',
    'typescript/no-unnecessary-type-assertion': 'off',
    'typescript/no-unsafe-assignment': 'off',
    'typescript/no-unsafe-call': 'off',
    'typescript/no-unsafe-member-access': 'off',
    'typescript/no-unsafe-return': 'off',
    'typescript/no-unsafe-type-assertion': 'off',
    'typescript/use-unknown-in-catch-callback-variable': 'off',
    'unicorn/catch-error-name': 'off',
    'unicorn/consistent-function-scoping': 'off',
    'unicorn/numeric-separators-style': 'off',
    'unicorn/prefer-import-meta-properties': 'off',
    'unicorn/prefer-single-call': 'off',
    'unicorn/prefer-string-replace-all': 'off',
  },
  overrides: [
    {
      // Preset's test override re-enables no-floating-promises on node:test registrations.
      files: ['test/**'],
      rules: {
        'typescript/no-floating-promises': 'off',
      },
    },
  ],
});
