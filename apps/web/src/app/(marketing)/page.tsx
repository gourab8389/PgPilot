import Link from 'next/link';
import { IconBolt, IconDatabase, IconShieldCheck } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const FEATURES = [
  {
    icon: IconDatabase,
    title: 'Managed Postgres',
    description:
      'Create Postgres projects, connect through TLS poolers, and manage encrypted backups.',
  },
  {
    icon: IconShieldCheck,
    title: 'Secure by default',
    description:
      'Organization roles, database row security and bucket access policies with explicit limits.',
  },
  {
    icon: IconBolt,
    title: 'Built for developers',
    description:
      'A query editor, typed JavaScript SDK, Data API, realtime subscriptions and S3-compatible storage.',
  },
];

export default function LandingPage() {
  return (
    <>
      <section className="bg-brand-gradient border-b">
        <div className="max-w-content mx-auto flex flex-col items-center gap-6 px-4 py-24 text-center sm:px-6 sm:py-32">
          <span className="bg-background/70 text-muted-foreground rounded-full border px-3 py-1 text-xs font-medium">
            Postgres platform · Early access
          </span>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
            Postgres and application data tools in one workspace.
          </h1>
          <p className="text-muted-foreground max-w-2xl text-lg text-balance">
            PG Pilot gives every project a managed Postgres database, team access controls and a
            developer-friendly API.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            <Button size="lg" asChild>
              <Link href="/signup">Create an account</Link>
            </Button>
            <Button size="lg" variant="outline" asChild>
              <Link href="/docs">Read the docs</Link>
            </Button>
          </div>
        </div>
      </section>

      <section aria-labelledby="features" className="max-w-content mx-auto px-4 py-20 sm:px-6">
        <h2 id="features" className="sr-only">
          Features
        </h2>
        <div className="grid gap-6 md:grid-cols-3">
          {FEATURES.map(({ icon: Icon, title, description }) => (
            <Card key={title} className="shadow-card">
              <CardHeader className="gap-3">
                <span className="bg-accent text-primary flex size-10 items-center justify-center rounded-lg">
                  <Icon className="size-5" aria-hidden="true" />
                </span>
                <CardTitle>{title}</CardTitle>
                <CardDescription>{description}</CardDescription>
              </CardHeader>
              <CardContent />
            </Card>
          ))}
        </div>
      </section>
    </>
  );
}
