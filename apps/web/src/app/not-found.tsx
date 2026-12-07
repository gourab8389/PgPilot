import { SiteFooter } from '@/components/marketing/site-footer';
import { SiteHeader } from '@/components/marketing/site-header';
import { NotFoundState } from '@/components/states/states';

export default function RootNotFound() {
  return (
    <div className="flex min-h-svh flex-col">
      <SiteHeader />
      <main id="main" className="flex-1">
        <NotFoundState />
      </main>
      <SiteFooter />
    </div>
  );
}
