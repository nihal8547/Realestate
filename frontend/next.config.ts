import type { NextConfig } from 'next';

const policy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

const config: NextConfig = {
  poweredByHeader: false,
  experimental: { proxyTimeout: 120_000 }, // a photo on a slow phone line
  // The browser talks only to this site; API calls are passed to the backend.
  rewrites: async () => [{ source: '/api/:path*', destination: `${process.env.BACKEND_URL ?? 'http://localhost:4000'}/api/:path*` }],
  headers: async () => [{ source: '/((?!api/).*)', headers: [{ key: 'Content-Security-Policy', value: policy }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }] }, { source: '/:path*', headers: [{ key: 'X-Frame-Options', value: 'SAMEORIGIN' }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'same-origin' }] }],
};
export default config;
