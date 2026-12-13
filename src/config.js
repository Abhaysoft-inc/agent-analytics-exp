import path from 'node:path';
import { engineConfig } from './engines.js';

const root = path.resolve(import.meta.dirname, '..');

const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

export const config = {
  root,
  port: Number(process.env.PORT || 8787),
  host: process.env.HOST || '127.0.0.1',
  dbPath: process.env.DB_PATH || path.join(root, 'data', 'agent-analytics.db'),
  // When set, the dashboard and its API need "Authorization: Bearer <token>".
  // Collection endpoints use per-site keys instead.
  adminToken: process.env.ADMIN_TOKEN || '',
  // Public URL of this server, used in setup snippets. Falls back to the request's Host.
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/$/, ''),
  refreshHours: Number(process.env.REFRESH_HOURS || 24),
  dnsTimeoutMs: Number(process.env.DNS_TIMEOUT_MS || 2000),
  // DNS servers for reverse-DNS checks (comma separated). Empty = system resolver, with a
  // public fallback when the system one cannot answer PTR queries.
  dnsServers: list(process.env.DNS_SERVERS),
  // Read the client IP from X-Forwarded-For when this server sits behind a proxy (always on Vercel).
  trustProxy: process.env.TRUST_PROXY === '1' || !!process.env.VERCEL,
  // Turso database. When set, data goes to Turso instead of the local SQLite file.
  tursoUrl: process.env.TURSO_DATABASE_URL || '',
  tursoToken: process.env.TURSO_AUTH_TOKEN || '',
  // Vercel Cron sends "Authorization: Bearer <CRON_SECRET>" when this is set in the project.
  cronSecret: process.env.CRON_SECRET || '',
  // Extra Signature-Agent origins whose key directories may be fetched (comma separated).
  // Only allowlisted origins are fetched, so request headers cannot point the server anywhere.
  extraSignatureAgents: list(process.env.SIGNATURE_AGENTS),
  // Prompt tracking: API keys and models of the AI engines (see src/engines.js).
  engines: engineConfig(process.env),
  // Google Search Console service account key, raw JSON or base64 (see src/gsc.js).
  gscServiceAccount: process.env.GSC_SERVICE_ACCOUNT || '',
  // Skip the vendor IP list download on startup (tests, offline use).
  noRefresh: process.env.NO_REFRESH === '1',
};
