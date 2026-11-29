/**
 * What to pay back when a buyer withdraws within the fourteen days (Directive 2011/83/EU, Article 14(3), as the Court of Justice read it in C-641/19, and the refund policy in
 * `docs/legal/refunds.md`): the buyer pays an amount in proportion to what has been provided until they told us, compared with the whole of the contract, worked out on the price
 * paid. A plan is provided over its period, so the share kept is the days that have run (a day begun counts) of the days the period has, whatever was used in them. The operator
 * pays it back, or more; a withdrawal within the fourteen days is not refused.
 */
export interface SuggestedRefund {
  /** What to pay back and what is kept, in the minor unit. */
  refundMinor: number;
  keptMinor: number;
  currency: string;
  days: number;
  periodDays: number;
}

const DAY = 86_400_000;
const PERIOD_DAYS = { month: 30, year: 365 } as const;

export function suggestedRefund(input: {
  paidMinor: number; currency: string; interval: 'month' | 'year'; paidAt: Date; asked: Date;
}): SuggestedRefund {
  const periodDays = PERIOD_DAYS[input.interval];
  const days = Math.min(periodDays, Math.max(1, Math.ceil((input.asked.getTime() - input.paidAt.getTime()) / DAY)));
  const keptMinor = Math.min(input.paidMinor, Math.round(input.paidMinor * days / periodDays));
  return { refundMinor: input.paidMinor - keptMinor, keptMinor, currency: input.currency, days, periodDays };
}
