/**
 * What keeping a clinic's records costs the app that keeps them here (docs/billing.md, "Clinics"): three sizes by the patients treated in a month and the room, and 100 GB more as often as
 * needed. The one place these limits are written; the prices are the billing service's. Nobody chooses a size: each month, each clinic is put in the one that costs the least for what it did.
 */
const GB = 1024 ** 3;

export type ClinicPlan = 'small' | 'medium' | 'large';
export const CLINIC_PLANS: ReadonlyArray<{ plan: ClinicPlan; patients: number; bytes: number }> = [
  { plan: 'small', patients: 100, bytes: 50 * GB },
  { plan: 'medium', patients: 400, bytes: 200 * GB },
  { plan: 'large', patients: 1200, bytes: 500 * GB },
];
/** What one "100 GB more" adds: to what the clinic keeps and, as the plan's own room does, to what may be downloaded in the month. */
export const CLINIC_EXTRA_BYTES = 100 * GB;
/** A clinic with no patient on file costs nothing while it keeps less than this: one being tried out. */
export const CLINIC_FREE_BYTES = GB;
/** The free months an app has for its clinics, from the day it is opened (or the day clinic plans were first on sale here, for one open before). */
export const CLINIC_FREE_MONTHS = 3;
/** How long an app's clinics go on writing after something is owed for them and not paid. Reading never stops. */
export const CLINIC_GRACE_DAYS = 30;

/** What a clinic did in a month: the patients with anything written to their file in it, all on file, what it keeps, and what was downloaded. */
export interface ClinicUse { treated: number; patients: number; stored_bytes: number; read_bytes: number }
/** The price of one of each for a month, in the minor unit. */
export interface ClinicPrices { small: number; medium: number; large: number; storage: number }
/** What a clinic is charged for in a month: null where it costs nothing. */
export interface ClinicCharge { plan: ClinicPlan; extra: number; total_minor: number | null }

/**
 * The size a clinic is charged for. Of those its patients fit in, the one that costs the least with the room it needs; at the same price, the larger. More patients than the largest holds stay
 * in the largest. Without prices (one is off sale), the smallest it fits in whole.
 */
export function chargeFor(use: ClinicUse, prices: ClinicPrices | null): ClinicCharge | null {
  if (use.patients === 0 && use.stored_bytes < CLINIC_FREE_BYTES) return null;
  const fitting = CLINIC_PLANS.filter(p => use.treated <= p.patients);
  const options = (fitting.length > 0 ? fitting : CLINIC_PLANS.slice(-1)).map(p => {
    // Downloads are included up to the room paid for, so one extra covers whichever of the two goes further over.
    const extra = Math.ceil(Math.max(0, Math.max(use.stored_bytes, use.read_bytes) - p.bytes) / CLINIC_EXTRA_BYTES);
    return { plan: p.plan, extra, total_minor: prices ? prices[p.plan] + extra * prices.storage : null };
  });
  if (!prices) return options.find(o => o.extra === 0) ?? options.at(-1)!;
  return options.reduce((best, o) => (o.total_minor! <= best.total_minor! ? o : best));
}

/** The day so many calendar months after another, at the same time; a month too short for it ends on its last day. */
export function monthsAfter(from: Date, months: number): Date {
  const day = new Date(from);
  day.setUTCDate(1);
  day.setUTCMonth(day.getUTCMonth() + months);
  const last = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
  day.setUTCDate(Math.min(from.getUTCDate(), last));
  return day;
}
