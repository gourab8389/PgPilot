import type { MetadataRoute } from 'next';
import data from '@/lib/docs/generated.json';
import { env } from '@/env';
export default function sitemap(): MetadataRoute.Sitemap {
  return ['', '/status', ...data.pages.map((p) => p.url)].map((path) => ({
    url: env.appUrl + (path || '/'),
    changeFrequency: 'monthly',
    priority: path === '/docs' ? 1 : 0.7,
  }));
}
