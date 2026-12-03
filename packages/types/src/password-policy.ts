/**
 * Password policy shared by the API (enforcement) and the web app (live feedback).
 * Lengths are counted in characters (code points), so emoji count once.
 */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** Length in characters (code points), not UTF-16 units. */
export function passwordLength(password: string): number {
  return [...password].length;
}

/** True when the password equals the email address, ignoring case and surrounding spaces. */
export function passwordMatchesEmail(password: string, email: string | undefined): boolean {
  return !!email && password.trim().toLowerCase() === email.trim().toLowerCase();
}

/** Returns every rule the password breaks; an empty array means it is acceptable. */
export function passwordPolicyViolations(password: string, email: string): string[] {
  const violations: string[] = [];
  const length = passwordLength(password);

  if (length < PASSWORD_MIN_LENGTH) {
    violations.push(`Password must be at least ${PASSWORD_MIN_LENGTH} characters long`);
  }
  if (length > PASSWORD_MAX_LENGTH) {
    violations.push(`Password must be at most ${PASSWORD_MAX_LENGTH} characters long`);
  }
  if (passwordMatchesEmail(password, email)) {
    violations.push('Password must not be the same as your email address');
  }
  return violations;
}
