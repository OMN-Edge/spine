import type { Database } from './driver.js';
import type { BillingEventsRepository, MetricsRepository, OperatorSettingsRepository, WaitlistRepository, SignupAllowanceRepository } from '../types.js';
import { countOf } from './sql.js';

export function billingEventsRepository(db: Database): BillingEventsRepository {
  const seen = db.prepare('SELECT 1 FROM billing_events WHERE id = ?');
  const record = db.prepare('INSERT OR IGNORE INTO billing_events (id, at) VALUES (?, ?)');
  const prune = db.prepare('DELETE FROM billing_events WHERE at < ?');
  return {
    async seen(id) { return seen.get(id) !== undefined; },
    async record(id, at) { return record.run(id, at).changes === 1; },
    async prune(before) { return prune.run(before).changes; },
  };
}

export function metricsRepository(db: Database): MetricsRepository {
  const bump = db.prepare('INSERT INTO metrics (name, day, n) VALUES (?, ?, 1) ON CONFLICT (name, day) DO UPDATE SET n = n + 1');
  const totals = db.prepare('SELECT name, SUM(n) AS total FROM metrics WHERE day >= ? GROUP BY name ORDER BY name');
  return {
    async bump(name, day) { bump.run(name, day); },
    async totals(sinceDay) { return (totals.all(sinceDay) as Array<{ name: string; total: number }>).map(r => ({ name: r.name, total: Number(r.total) })); },
  };
}

export function waitlistRepository(db: Database): WaitlistRepository {
  const add = db.prepare('INSERT OR IGNORE INTO waitlist (email, created_at, source) VALUES (?, ?, ?)');
  const list = db.prepare('SELECT email, created_at, source FROM waitlist ORDER BY created_at, email');
  const remove = db.prepare('DELETE FROM waitlist WHERE email = ?');
  const count = db.prepare('SELECT COUNT(*) AS n FROM waitlist');
  return {
    async count() { return countOf(count); },
    async add(email, at, source) { return add.run(email, at, source).changes === 1; },
    async list() { return list.all() as Array<{ email: string; created_at: string; source: string | null }>; },
    async remove(email) { return remove.run(email).changes === 1; },
  };
}

export function allowanceRepository(db: Database): SignupAllowanceRepository {
  const allow = db.prepare('INSERT INTO signup_allowances (email, created_at, until) VALUES (?, ?, ?) ON CONFLICT (email) DO UPDATE SET until = excluded.until');
  const list = db.prepare('SELECT email, created_at, until FROM signup_allowances WHERE until > ? ORDER BY created_at, email');
  const count = db.prepare('SELECT COUNT(*) AS n FROM signup_allowances');
  const remove = db.prepare('DELETE FROM signup_allowances WHERE email = ?');
  const take = db.prepare('DELETE FROM signup_allowances WHERE email = ? RETURNING until');
  const prune = db.prepare('DELETE FROM signup_allowances WHERE until <= ?');
  return {
    async allow(email, at, until) { allow.run(email, at, until); },
    async list(now) { return list.all(now) as Array<{ email: string; created_at: string; until: string }>; },
    async count() { return countOf(count); },
    async remove(email) { return remove.run(email).changes === 1; },
    async take(email, now) { const row = take.get(email) as { until: string } | undefined; return row !== undefined && row.until > now; },
    async prune(now) { return prune.run(now).changes; },
  };
}

export function settingsRepository(db: Database): OperatorSettingsRepository {
  const all = db.prepare('SELECT key, value, updated_at FROM operator_settings ORDER BY key');
  const set = db.prepare('INSERT INTO operator_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
  const clear = db.prepare('DELETE FROM operator_settings WHERE key = ?');
  return {
    async all() { return all.all() as Array<{ key: string; value: string; updated_at: string }>; },
    async set(key, value, at) { set.run(key, value, at); },
    async clear(key) { clear.run(key); },
  };
}
