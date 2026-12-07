import config from '@pg-pilot/config/eslint/next';

// public/monaco is the vendored Monaco runtime (copied by scripts/copy-monaco.mjs).
const eslintConfig = [...config, { ignores: ['public/monaco/**'] }];

export default eslintConfig;
