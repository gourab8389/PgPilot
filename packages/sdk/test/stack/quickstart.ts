import { provision } from './provision';
// @ts-expect-error The dev-only example is intentionally plain JavaScript.
import { runBasic } from '../../examples/basic/main.mjs';

const { state, cleanup } = await provision();
try {
  await runBasic(state.gatewayUrl, state.anonKey);
} finally {
  await cleanup();
}
