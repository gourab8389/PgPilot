import { cn } from 'cn';
import { Check, X } from '@/components/icons';
import { passwordRules, passwordStrength } from '@/lib/auth/password-strength';

const BAR_COLORS = ['bg-muted', 'bg-destructive', 'bg-amber-500', 'bg-primary', 'bg-primary'];

/** Strength bar plus the live checklist of rules the API enforces. */
export function PasswordStrengthMeter({
  id,
  password,
  email,
}: {
  id: string;
  password: string;
  email?: string;
}) {
  const strength = passwordStrength(password, email);
  const rules = passwordRules(password, email);

  return (
    <div id={id} className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <div className="flex flex-1 gap-1" aria-hidden="true">
          {[1, 2, 3, 4].map((step) => (
            <span
              key={step}
              className={cn(
                'h-1.5 flex-1 rounded-full transition-colors',
                strength.score >= step ? BAR_COLORS[strength.score] : 'bg-muted',
              )}
            />
          ))}
        </div>
        <p className="text-muted-foreground w-20 text-right text-xs" aria-live="polite">
          {password ? strength.label : ''}
          <span className="sr-only"> password strength</span>
        </p>
      </div>
      <ul className="flex flex-col gap-1 text-xs">
        {rules.map((rule) => (
          <li
            key={rule.id}
            className={cn(
              'flex items-center gap-1.5',
              rule.met ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {rule.met ? (
              <Check className="text-primary size-3.5" aria-hidden="true" />
            ) : (
              <X className="size-3.5" aria-hidden="true" />
            )}
            {rule.label}
            <span className="sr-only">{rule.met ? ' (met)' : ' (not met)'}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
