import type { AccountsStore } from 'spine-core/store/types.js';
import { meterKey } from 'spine-core/billing/plans.js';
import { logger } from 'spine-core/logger.js';
import { alertJob } from '../staff/notices.js';
import { getMailer } from '../mail/index.js';
import { fairUseOf, watchOf } from './fair-use.js';
import { linkPosition } from './links.js';
import { ACCOUNT_FAMILIES, costKey, euroKey, poolCostKey, readersEuroKey } from './cost.js';
import { euroCeiling } from './ceiling.js';
import { windowMonths } from './window.js';
import type { Standing } from './seat.js';
import { settingOf } from '../operator-settings.js';

/**
 * What the operator is told, and when (SECURITY.md **M-45**): an account whose AI use costs more than a set amount in a month, and one that reaches a set
 * fraction of any hidden fair-use ceiling, so an abuse is seen as it starts and not when the bill comes. Each is said once for its month (or, for a
 * yearly ceiling, its window), in the log as a warning and, where `SPINE_ALERT_EMAIL` names an address and there is a mailer, by mail: the account's id
 * and what was reached, never a word of what the account holds. Looked at for an account at most once in five minutes, however many calls it makes.
 */
const EVERY_MS = 5 * 60 * 1000;
const looked = new Map<string, number>();
export const resetWatch = (): void => looked.clear();

interface Alert { userId: string; lines: string[] }
/** The settings an alert waits under when the process that noticed it cannot send mail. */
const WAITING = 'watch.waiting:';
const mail = (a: Alert) => alertJob('service', 'an account needs a look', a.lines, `/admin/support/accounts/${encodeURIComponent(a.userId)}`);

/** The hourly work: sends what the relay noticed since. Each is forgotten once it was handed to the mailer. */
export async function mailWaitingAlerts(store: AccountsStore): Promise<number> {
  if (!getMailer().enabled) return 0;
  const waiting = (await store.settings.all()).filter(r => r.key.startsWith(WAITING));
  for (const row of waiting) {
    await mail(JSON.parse(row.value) as Alert);
    await store.settings.clear(row.key);
  }
  return waiting.length;
}

interface Reading { label: string; used: number; limit: number; window: string }

export async function watchAccount(store: AccountsStore, userId: string, standing: Standing, now: Date): Promise<number> {
  const last = looked.get(userId) ?? 0;
  if (now.getTime() - last < EVERY_MS) return 0;
  looked.set(userId, now.getTime());
  const e = standing.entitlements;
  const fair = fairUseOf(e.plan);
  const { fractionOfCeiling } = watchOf();
  const aiEurosPerMonth = (await settingOf(store, 'ai.account_alert')) ?? Infinity;
  const month = now.toISOString().slice(0, 7);
  const pooled = !!e.memberCap;
  const holder = pooled ? standing.holder : userId;
  const used = (user: string, key: string) => store.usage.aiUsed(user, key);
  const year = windowMonths(standing.subscription, now);

  const yearly = (meter: 'messages' | 'translated') => store.usage.aiUsedMany(holder, year.map(m => meterKey(meter, e, new Date(`${m}-15T00:00:00Z`), pooled)));
  const euros = (await Promise.all(ACCOUNT_FAMILIES.map(f => used(userId, costKey(f, month))))).reduce((a, b) => a + b, 0) / 1e6;
  const links = await linkPosition(userId, now, standing);
  const ceiling = await euroCeiling(store, standing, userId, fair, now);
  const readings: Reading[] = [
    { label: 'AI cost, this month', used: pooled ? await used(holder, poolCostKey(month)) : await used(userId, euroKey(month)), limit: pooled ? ceiling.pool! : ceiling.account, window: month },
    { label: 'AI cost of the links’ readers, this month', used: await used(holder, readersEuroKey(month)), limit: fair.monthly.baseEuros * 1e6, window: month },
    { label: 'questions, this year', used: await yearly('messages'), limit: fair.yearly.messages, window: `year-${year[0]}` },
    { label: 'translated pages, this year', used: await yearly('translated'), limit: fair.yearly.translatedPages, window: `year-${year[0]}` },
    ...(links ? [
      { label: 'link opens, this month', used: links.views, limit: links.ceiling.views, window: month },
      { label: 'link traffic, this month', used: links.bytes, limit: links.ceiling.bytes, window: month },
      { label: 'link traffic, this year', used: links.yearBytes, limit: links.ceiling.yearBytes, window: `year-${year[0]}` },
    ] : []),
  ];

  const said: string[] = [];
  const say = async (kind: string, window: string, detail: Record<string, unknown>) => {
    const marker = `alerted:${window}:${kind}`;
    if ((await used(userId, marker)) > 0) return;
    await store.usage.aiAdd(userId, marker, 1);
    said.push(kind);
    logger.warn('an account is near a fair-use ceiling or its AI cost is high', { event: 'fair_use_watch', account: userId, plan: e.plan, kind, ...detail });
    const alert: Alert = { userId, lines: [`Account ${userId} (plan ${e.plan}): ${kind}.`, ...Object.entries(detail).map(([k, v]) => `${k}: ${v}`)] };
    // The relay sees the calls and has no mailer: it leaves the mail to the server's hourly work (`mailWaitingAlerts`).
    if (getMailer().enabled) await mail(alert).catch(() => undefined);
    else await store.settings.set(`${WAITING}${marker}:${userId}`, JSON.stringify(alert), now.toISOString());
  };
  if (euros >= aiEurosPerMonth) await say('AI cost this month', month, { estimated_eur: euros.toFixed(2) });
  for (const r of readings) {
    if (r.limit > 0 && Number.isFinite(r.limit) && r.used >= r.limit * fractionOfCeiling) await say(`${r.label}, ${Math.round(fractionOfCeiling * 100)}% of its ceiling`, r.window, { used: r.used, ceiling: r.limit });
  }
  return said.length;
}
