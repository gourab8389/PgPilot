import globals from 'globals';
import tseslint from 'typescript-eslint';
import base from './base.js';

/** NestJS apps: Node globals; type-only imports would break decorator metadata, so the rule is off. */
export default tseslint.config(...base, {
  languageOptions: {
    globals: { ...globals.node },
  },
  rules: {
    '@typescript-eslint/consistent-type-imports': 'off',
  },
});
