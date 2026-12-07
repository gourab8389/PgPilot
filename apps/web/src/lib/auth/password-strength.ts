import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordLength,
  passwordMatchesEmail,
} from '@pg-pilot/types';

// The hard rules come from @pg-pilot/types, the same module the API enforces.
export { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordLength };

export interface PasswordRule {
  id: 'length' | 'not-email';
  label: string;
  met: boolean;
}

export type StrengthScore = 0 | 1 | 2 | 3 | 4;

export interface PasswordStrength {
  score: StrengthScore;
  label: 'Too short' | 'Not allowed' | 'Weak' | 'Fair' | 'Good' | 'Strong';
}

/** The hard rules the API enforces, for the live checklist under the password field. */
export function passwordRules(password: string, email?: string): PasswordRule[] {
  const length = passwordLength(password);
  return [
    {
      id: 'length',
      label: `${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
      met: length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH,
    },
    {
      id: 'not-email',
      label: 'Different from your email address',
      met: length > 0 && !passwordMatchesEmail(password, email),
    },
  ];
}

const COMMON_PATTERNS = /password|passw0rd|qwerty|letmein|welcome|admin|1234|abcd|spernix/i;

/**
 * Rough strength estimate for feedback only (the API enforces the hard rules). A password that
 * breaks a rule scores 0; otherwise length and character variety raise the score from 1 to 4,
 * and repeats or common patterns lower it.
 */
export function passwordStrength(password: string, email?: string): PasswordStrength {
  const length = passwordLength(password);
  if (length < PASSWORD_MIN_LENGTH) return { score: 0, label: 'Too short' };
  if (length > PASSWORD_MAX_LENGTH || passwordMatchesEmail(password, email)) {
    return { score: 0, label: 'Not allowed' };
  }

  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  let points = 1;
  if (length >= 12) points++;
  if (length >= 16) points++;
  if (length >= 20) points++;
  if (classes >= 3) points++;
  if (/(.)\1{3,}/.test(password)) points--;
  if (COMMON_PATTERNS.test(password)) points -= 2;
  if (classes === 1 && length < 16) points--;

  const score = Math.min(4, Math.max(1, points)) as 1 | 2 | 3 | 4;
  const labels = { 1: 'Weak', 2: 'Fair', 3: 'Good', 4: 'Strong' } as const;
  return { score, label: labels[score] };
}
