import { generateProjectRef, PROJECT_REF_PATTERN } from './project-ref';

describe('generateProjectRef', () => {
  it('returns 20 lowercase alphanumerics, different every time', () => {
    const refs = new Set(Array.from({ length: 1000 }, generateProjectRef));
    expect(refs.size).toBe(1000);
    for (const ref of refs) expect(ref).toMatch(PROJECT_REF_PATTERN);
  });
});
