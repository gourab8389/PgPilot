import type { NextConfig } from 'next';
import redirects from './docs-redirects.json';
// Validates NEXT_PUBLIC_* variables; a missing or invalid one fails `next dev` / `next build`.
import './src/env';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    agentUpgrade: 'security',
  },
  async redirects() {
    return redirects;
  },
};

export default nextConfig;
