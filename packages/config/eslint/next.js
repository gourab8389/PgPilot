import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';
import tseslint from 'typescript-eslint';
import base from './base.js';

/** Next.js apps: shared base rules plus Next's core-web-vitals and TypeScript presets. */
export default tseslint.config(...base, ...nextVitals, ...nextTs, {
  ignores: ['next-env.d.ts'],
});
