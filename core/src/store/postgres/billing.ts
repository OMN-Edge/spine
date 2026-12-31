import type { BillingEventsRepository, MetricsRepository, OperatorSettingsRepository, WaitlistRepository, SignupAllowanceRepository } from '../types.js';
import { changed, countOf, many, one, type Begin, type Query } from './query.js';

export function billingEventsRepository(q: Query): BillingEventsRepository {
  return {
    async seen(id) { return (await one(q, 'SELECT 1 AS n FROM billing_events WHERE id = $1', [id])) !== null; },
    async record(id, at) { return (await changed(q, 'INSERT INTO billing_events (id, at) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, at])) === 1; },
    async prune(before) { return changed(q, 'DELETE FROM billing_events WHERE at < $1', [before]); },
  };
}

export function metricsRepository(q: Query): MetricsRepository {
  return {
    async bump(name, day) { await q('INSERT INTO metrics (name, day, n) VALUES ($1, $2, 1) ON CONFLICT (name, day) DO UPDATE SET n = metrics.n + 1', [name, day]); },
    async totals(sinceDay) { return (await many<{ name: string; total: number }>(q, 'SELECT name, SUM(n) AS total FROM metrics WHERE day >= $1 GROUP BY name ORDER BY name', [sinceDay])).map(r => ({ name: r.name, total: Number(r.total) })); },
  };
}

export function waitlistRepository(q: Query): WaitlistRepository {
  return {
    async count() { return countOf(q, 'SELECT COUNT(*) AS n FROM waitlist', []); },
    async add(email, at, source) { return (await changed(q, 'INSERT INTO waitlist (email, created_at, source) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [email, at, source])) === 1; },
    async list() { return many<{ email: string; created_at: string; source: string | null }>(q, 'SELECT email, created_at, source FROM waitlist ORDER BY created_at, email'); },
    async remove(email) { return (await changed(q, 'DELETE FROM waitlist WHERE lower(email) = lower($1)', [email])) === 1; },
  };
}

export function allowanceRepository(q: Query): SignupAllowanceRepository {
  return {
    async allow(email, at, until) {
      await q('INSERT INTO signup_allowances (email, created_at, until) VALUES ($1, $2, $3) ON CONFLICT (lower(email)) DO UPDATE SET until = excluded.until', [email, at, until]);
    },
    async list(now) { return many<{ email: string; created_at: string; until: string }>(q, 'SELECT email, created_at, until FROM signup_allowances WHERE until > $1 ORDER BY created_at, email', [now]); },
    async count() { return countOf(q, 'SELECT COUNT(*) AS n FROM signup_allowances', []); },
    async remove(email) { return (await changed(q, 'DELETE FROM signup_allowances WHERE lower(email) = lower($1)', [email])) === 1; },
    async take(email, now) {
      const rows = await many<{ until: string }>(q, 'DELETE FROM signup_allowances WHERE lower(email) = lower($1) RETURNING until', [email]);
      return rows.length === 1 && rows[0]!.until > now;
    },
    async prune(now) { return changed(q, 'DELETE FROM signup_allowances WHERE until <= $1', [now]); },
  };
}

export function settingsRepository(q: Query): OperatorSettingsRepository {
  return {
    async all() { return many<{ key: string; value: string; updated_at: string }>(q, 'SELECT key, value, updated_at FROM operator_settings ORDER BY key'); },
    async set(key, value, at) { await q('INSERT INTO operator_settings (key, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', [key, value, at]); },
    async clear(key) { await q('DELETE FROM operator_settings WHERE key = $1', [key]); },
  };
}
