import { passwordPolicyViolations } from './password.policy';

describe('passwordPolicyViolations', () => {
  const email = 'ada@example.com';

  it('accepts a password between 10 and 128 characters that differs from the email', () => {
    expect(passwordPolicyViolations('correct horse battery', email)).toEqual([]);
    expect(passwordPolicyViolations('a'.repeat(10), email)).toEqual([]);
    expect(passwordPolicyViolations('a'.repeat(128), email)).toEqual([]);
  });

  it('rejects passwords shorter than 10 characters', () => {
    expect(passwordPolicyViolations('a'.repeat(9), email)).toEqual([
      'Password must be at least 10 characters long',
    ]);
  });

  it('rejects passwords longer than 128 characters', () => {
    expect(passwordPolicyViolations('a'.repeat(129), email)).toEqual([
      'Password must be at most 128 characters long',
    ]);
  });

  it('counts characters, not UTF-16 code units', () => {
    // 10 emoji are 20 UTF-16 units but 10 characters.
    expect(passwordPolicyViolations('🔑'.repeat(10), email)).toEqual([]);
    expect(passwordPolicyViolations('🔑'.repeat(9), email)).toHaveLength(1);
  });

  it('rejects a password equal to the email, ignoring case and surrounding spaces', () => {
    expect(passwordPolicyViolations(' ADA@example.com ', email)).toEqual([
      'Password must not be the same as your email address',
    ]);
  });
});
