import { AppProviders } from '@/components/app-providers';
export default function DashboardProviders({ children }: { children: React.ReactNode }) {
  return <AppProviders>{children}</AppProviders>;
}
