import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  // The browser talks only to this site; API calls are passed to the backend.
  rewrites: async () => [{ source: '/api/:path*', destination: `${process.env.BACKEND_URL ?? 'http://localhost:4000'}/api/:path*` }],
  headers: async () => [{ source: '/:path*', headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'same-origin' }] }],
};
export default config;
