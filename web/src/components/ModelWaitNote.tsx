import { Link } from 'react-router-dom';
import type { BillingView, ModelWaiting } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { requestUpgrade, useBilling } from '../billing';
import { useOperator } from '../operator';

/**
 * Work the reading service could not be asked for (a daily limit, an outage, the plan's pages used up): nothing is lost, and it is done by itself
 * at `retry_at` (core/src/ingestion/model-wait.ts). Said, so a document is not taken for an empty one. At a limit of the plan it says which
 * limit, that the file is kept, and the one thing that reads it sooner: a trial's pages do not start again, a month's do on the first of the next.
 */
export default function ModelWaitNote({ waiting, className = '' }: { waiting: ModelWaiting; className?: string }) {
  const { t } = useI18n();
  const format = useFormat();
  const billing = useBilling();
  const operator = useOperator();
  const time = format.dateTime(waiting.retry_at);
  const box = `rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 ${className}`;
  const action = 'font-medium underline';

  if (waiting.reason === 'fair_use') {
    const contact = operator?.contact;
    return (
      <p role="status" className={box}>
        {t('Reading is paused on this account. This file is kept. Write to us and we will look at it.')}
        {contact && <> {contact.includes('@') ? <a href={`mailto:${contact}`} className={action}>{contact}</a> : contact}</>}
      </p>
    );
  }
  if (waiting.reason === 'plan') {
    const pages = pagesOf(billing);
    if (pages && billing?.enabled && billing.ai?.period === 'trial') {
      return (
        <p role="status" className={box}>
          {t('You have used the {n} pages of the trial. This file is kept and is read when you choose a plan.', { n: pages })}{' '}
          <MorePages billing={billing} className={action} />
        </p>
      );
    }
    if (pages && billing?.enabled) {
      return (
        <p role="status" className={box}>
          {t('You have used this month’s {n} pages. This file is kept and is read on {date}, or now if you add pages.', { n: pages, date: format.date(firstOfNextMonth()) })}{' '}
          <MorePages billing={billing} className={action} />
        </p>
      );
    }
    return <p role="status" className={box}>{t('The reading your plan gives is used up. This file is kept and is read when there is room again.')}</p>;
  }
  return (
    <p role="status" className={box}>
      {waiting.reason === 'limit'
        ? t('The limit on reading for today has been reached. This is read by itself when it starts again, at {time}.', { time })
        : t('The reading service could not be reached. This is tried again by itself at {time}.', { time })}
    </p>
  );
}

/** The one thing that gives more pages: on a trial, a plan (its pages do not start again); on a monthly plan, the plans page, which sells the top-up, where it is sold, else a bigger plan. */
export function MorePages({ billing, className }: { billing: BillingView | null; className?: string }) {
  const { t } = useI18n();
  // Where no plan can be bought here (no prices from the provider), there is nothing to lead to.
  if (billing?.enabled && billing.ai?.period === 'trial') return billing.prices ? <Link to="/plans" className={className}>{t('See the plans')}</Link> : null;
  if (billing?.enabled && billing.addons?.page_topup.buyable) return <Link to="/plans" className={className}>{t('Add pages')}</Link>;
  return <button type="button" onClick={() => requestUpgrade({ need: 'reading' })} className={className}>{t('Add pages')}</button>;
}

/** The pages the plan gives that were used up: the account's own part where a household's plan caps it and that is what ran out, else the plan's. */
function pagesOf(billing: BillingView | null): number | null {
  const reading = billing?.enabled ? billing.ai?.reading : undefined;
  if (!reading || reading.allowance === null) return null;
  if (reading.own_cap !== undefined && (reading.own_used ?? 0) >= reading.own_cap) return reading.own_cap;
  return reading.allowance;
}

/** When a month's pages start again: the first of the next calendar month (UTC, as the plan counts them). */
const firstOfNextMonth = (now = new Date()): string => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
