import { describe, expect, it } from 'vitest';
import { passwordLength, passwordRules, passwordStrength } from './password-strength';

describe('passwordRules', () => {
  it('requires 10 to 128 characters', () => {
    const rule = (password: string) => passwordRules(password)[0]?.met;
    expect(rule('a'.repeat(9))).toBe(false);
    expect(rule('a'.repeat(10))).toBe(true);
    expect(rule('a'.repeat(128))).toBe(true);
    expect(rule('a'.repeat(129))).toBe(false);
  });

  it('requires the password to differ from the email, ignoring case and spaces', () => {
    const rule = (password: string) => passwordRules(password, 'ada@example.com')[1]?.met;
    expect(rule(' ADA@example.com ')).toBe(false);
    expect(rule('something else entirely')).toBe(true);
    expect(rule('')).toBe(false);
  });

  it('counts characters, not UTF-16 code units', () => {
    expect(passwordLength('🔑'.repeat(10))).toBe(10);
    expect(passwordRules('🔑'.repeat(10))[0]?.met).toBe(true);
  });
});

describe('passwordStrength', () => {
  it('scores rule-breaking passwords as 0', () => {
    expect(passwordStrength('')).toEqual({ score: 0, label: 'Too short' });
    expect(passwordStrength('Short1!')).toEqual({ score: 0, label: 'Too short' });
    expect(passwordStrength('ada@example.com', 'ada@example.com')).toEqual({
      score: 0,
      label: 'Not allowed',
    });
    expect(passwordStrength('a'.repeat(129)).label).toBe('Not allowed');
  });

  it('rates weak, fair, good and strong passwords in order', () => {
    expect(passwordStrength('meadowlark')).toEqual({ score: 1, label: 'Weak' });
    expect(passwordStrength('password123')).toEqual({ score: 1, label: 'Weak' });
    expect(passwordStrength('meadowlark12')).toEqual({ score: 2, label: 'Fair' });
    expect(passwordStrength('Meadowlark-12')).toEqual({ score: 3, label: 'Good' });
    expect(passwordStrength('Correct-Horse-Battery-9')).toEqual({ score: 4, label: 'Strong' });
  });

  it('penalizes repeated characters and common patterns', () => {
    expect(passwordStrength('aaaaaaaaaaaa').score).toBe(1);
    expect(passwordStrength('Qwerty-Keyboard-2026').score).toBeLessThan(
      passwordStrength('Zebra-Keyboard-2026').score,
    );
  });
});
