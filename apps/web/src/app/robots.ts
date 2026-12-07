import type { MetadataRoute } from 'next';
import { env } from '@/env';
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/docs/'],
      disallow: ['/dashboard/', '/login', '/signup', '/reset-password', '/verify-email'],
    },
    sitemap: env.appUrl + '/sitemap.xml',
  };
}
