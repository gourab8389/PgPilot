import base from '@pg-pilot/config/eslint/base';

const node = { process: 'readonly', console: 'readonly', Buffer: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', URL: 'readonly', fetch: 'readonly', Response: 'readonly', Blob: 'readonly', AbortSignal: 'readonly', AbortController: 'readonly', DOMException: 'readonly' };

export default [
  ...base,
  { ignores: ['dist/**', '.stack-build/**', 'playwright-report/**', 'test-results/**'] },
  { files: ['scripts/**', 'test/**', 'examples/**', '*.config.ts'], languageOptions: { globals: node } },
  { files: ['test/**'], rules: { '@typescript-eslint/no-explicit-any': 'off' } },
];
