import { AppProviders } from '@/components/app-providers';
import { Logo } from '@/components/brand/logo';
import {
  IconBolt,
  IconBucket,
  IconDatabase,
  IconKey,
  IconServer,
  IconShieldCheck,
  IconUsers,
} from '@/components/icons';
import { ThemeSwitcher } from '@/components/theme/theme-switcher';

const VALUE_POINTS = [
  { icon: IconDatabase, text: 'Managed Postgres with backups and upgrades handled' },
  { icon: IconUsers, text: 'Invite your team with role-based access' },
  { icon: IconShieldCheck, text: 'Audit logs and secure sessions by default' },
];

/** Decorative illustration built from product icons. */
function Illustration() {
  const icons = [IconServer, IconDatabase, IconBucket, IconKey, IconBolt, IconShieldCheck];
  return (
    <div className="grid w-fit grid-cols-3 gap-3" aria-hidden="true">
      {icons.map((Icon, index) => (
        <span
          key={index}
          className="bg-background/70 text-primary shadow-card flex size-16 items-center justify-center rounded-2xl border backdrop-blur"
        >
          <Icon className="size-7" />
        </span>
      ))}
    </div>
  );
}

/** Split layout: brand panel on the left (desktop only), form on the right. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppProviders>
      <div className="grid min-h-svh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <aside className="bg-brand-gradient bg-muted/40 relative hidden flex-col justify-between border-r p-10 lg:flex">
          <Logo />
          <div className="flex flex-col gap-8">
            <Illustration />
            <div className="flex max-w-md flex-col gap-4">
              <p className="text-3xl font-semibold tracking-tight text-balance">
                The Postgres platform your team will enjoy using.
              </p>
              <ul className="flex flex-col gap-3">
                {VALUE_POINTS.map(({ icon: Icon, text }) => (
                  <li key={text} className="text-muted-foreground flex items-center gap-3 text-sm">
                    <Icon className="text-primary size-5 shrink-0" aria-hidden="true" />
                    {text}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </aside>

        <div className="flex flex-col">
          <header className="flex h-header items-center justify-between px-4 sm:px-6 lg:justify-end">
            <span className="lg:hidden">
              <Logo />
            </span>
            <ThemeSwitcher />
          </header>
          <main id="main" className="flex flex-1 items-center justify-center px-4 py-8 sm:px-6">
            {children}
          </main>
        </div>
      </div>
    </AppProviders>
  );
}
