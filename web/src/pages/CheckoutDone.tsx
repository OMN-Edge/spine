import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, type BillingView } from '../api';
import { useAuth } from '../auth';
import { planChanged, useBilling } from '../billing';
import type { InvoiceRow } from '../components/InvoiceList';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { Wordmark } from '../components/Logo';
import ReceiptSpine, { type ReceiptFact } from '../components/ReceiptSpine';
import { ThemeSwitcher } from '../components/ThemeSwitcher';
import { useFormat } from '../format';
import { useI18n } from '../i18n';
import { useOperator } from '../operator';
import { importLeft } from '../reading-estimate';
import { wherePersonWas } from '../safe-path';

/**
 * Where the payment provider sends the person back after paying, and the first thing they read: that the payment arrived, what was paid, where the invoice is and when the plan
 * renews. The page is a full load, so the records are locked again; it is drawn before the password is asked, since all it shows is the account's plan and its invoice, which
 * the server tells a signed-in session (`/api/billing`, `/api/billing/invoices`). It asks nothing of the device's core and opens nothing of the vault.
 *
 * A plan is the account's only once the provider has told this server (a signed message that takes a few seconds), so the page says it is waiting, asks again every two seconds,
 * and says what was bought once it is there. After a minute it says how it will know, and goes on asking, more slowly, so that it corrects itself. The day of the renewal
 * is the provider's to say, in a second message: until the server has it the page names none (`renewalAwaited`) and goes on asking, so the line appears with the true day.
 */
const EVERY_MS = 2000;
const SLOWLY_MS = 10_000;
const LATE_AFTER_MS = 60_000;
/** An invoice that has not come by now is not waited for here: the account page has it when it is made. */
const INVOICE_WAIT_MS = 5 * 60_000;
/** Where the address names no payment (an older link), the invoice is the account's newest, if it was made in the last minutes. */
const RECENT_MS = 10 * 60_000;

/** Whether what was bought is the account's: a plan the provider bills, or pages of a top-up left to use. */
export function arrived(bought: string, billing: BillingView | null): boolean {
  if (!billing) return false;
  if (bought === 'page_topup') return (billing.addons?.page_topup.pages_left ?? 0) > 0;
  const paid = billing.plan === 'essential' || billing.plan === 'premium' || billing.plan === 'family';
  return paid && billing.subscription?.provider === 'stripe';
}

/** Whether a plan that has arrived still has no day for its renewal: the provider's word of the subscription is not here yet (a plan that is ending has none to come). */
export function renewalAwaited(bought: string, billing: BillingView | null): boolean {
  const sub = billing?.subscription;
  return bought === 'plan' && arrived(bought, billing) && !!sub && !sub.renews_at && !sub.ends_at;
}

/**
 * The page, from what is known: the plan as the server has it, the invoice of this payment once it is in the account's list, whether a minute has passed with no word from the
 * provider, and whether the password is still to be asked.
 */
export function DoneView({ bought, billing, invoice, late, locked, contact }: {
  bought: 'plan' | 'page_topup';
  billing: BillingView | null;
  invoice: InvoiceRow | null;
  late: boolean;
  locked: boolean;
  contact: string | null;
}) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const here = arrived(bought, billing);
  const plan = billing?.plan ?? '';
  const NAME: Record<string, string> = { essential: t('Essential'), premium: t('Premium'), family: t('Family') };
  const GIVES: Record<string, string> = {
    essential: t('You can add 10 pages a month and ask about your records.'),
    premium: t('You can add 30 pages a month, and translation is on.'),
    family: t('You can add 60 pages a month for the household, and keep the records of up to six people.'),
  };
  const sub = billing?.subscription;
  const statement = 'text-lg leading-snug text-gray-900 lg:text-xl lg:leading-snug';
  const aside = 'mt-1 text-sm text-gray-600 lg:text-base';

  const facts: ReceiptFact[] = [];
  if (!here) {
    facts.push({ id: 'paid', state: 'waiting', children: <p className={statement}>{t('Waiting for Stripe’s confirmation')}</p> });
  } else {
    const paidSum = invoice && typeof invoice.total_minor === 'number' && invoice.currency ? format.money(invoice.total_minor, invoice.currency) : null;
    facts.push({
      id: 'paid', state: 'done', children: <>
        <p className={statement}>{paidSum ? t('You paid {amount} today.', { amount: paidSum }) : t('Your payment arrived.')}</p>
        {invoice?.what && <p className={aside}>{invoice.what}</p>}
      </>,
    });
    // Where the operator issues invoices: this payment's, by its number once it is made.
    if (billing?.billing_details) {
      facts.push(invoice
        ? { id: 'invoice', state: 'done', children: <><p className={statement}>{t('Invoice {number} is on your account page.', { number: invoice.number })}</p><p className={aside}>{t('As a PDF, to download whenever you need it.')}</p></> }
        : { id: 'invoice', state: 'waiting', children: <><p className={statement}>{t('Your invoice is being made.')}</p><p className={aside}>{t('It will be on your account page, and we send you an email when it is ready.')}</p></> });
    }
    if (bought === 'plan' && sub?.renews_at && !sub.ends_at) {
      const when = format.date(sub.renews_at);
      facts.push({
        id: 'renewal', state: 'ahead', children: <>
          <p className={statement}>{typeof sub.renews_minor === 'number' && sub.currency ? t('Renews on {when} at {amount}.', { when, amount: format.money(sub.renews_minor, sub.currency) }) : t('Renews on {when}.', { when })}</p>
          <p className={aside}>{t('Cancel at any time from your account.')}</p>
        </>,
      });
    }
  }

  const heading = here
    ? bought === 'page_topup' ? t('100 pages added.') : t('{plan} is active.', { plan: NAME[plan] ?? '' })
    : late ? t('The payment is not confirmed yet.') : t('Confirming your payment…');
  const archive = here && bought === 'plan' ? importLeft(billing) : 0;
  return (
    <div className="min-h-screen bg-gray-50">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Wordmark />
        <div className="flex items-center gap-2"><LanguageSwitcher list="screens" /><ThemeSwitcher /></div>
      </header>
      <main className="mx-auto grid max-w-6xl gap-x-20 gap-y-12 px-5 pb-28 pt-8 sm:px-8 sm:pt-[10vh] lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] lg:pt-[14vh]">
        <div className="lg:row-start-1" aria-live="polite">
          <h1 className="font-display text-[2.5rem] font-normal leading-[1.05] text-gray-900 text-balance sm:text-[3.5rem] lg:text-[4rem]">{heading}</h1>
          <p className="mt-6 max-w-xl text-lg text-gray-700 lg:text-xl lg:leading-relaxed">
            {here && (bought === 'page_topup' ? t('They are used once this month’s pages are, and do not run out at the end of the month.') : GIVES[plan] ?? '')}
            {here && archive > 0 && <> {tn(archive, 'And {n} more page once, to bring in the papers you already have.', 'And {n} more pages once, to bring in the papers you already have.')}</>}
            {!here && !late && t('Stripe usually confirms a payment within seconds. This page says so when it does.')}
            {!here && late && <>
              {t('Stripe usually confirms a payment within seconds, and this page says so when it does; nothing more is needed from you. If you were charged and nothing changes within an hour, write to us.')}
              {contact && <> {contact.includes('@') ? <a href={`mailto:${contact}`} className="text-brand-600 underline">{contact}</a> : contact}</>}
            </>}
          </p>
        </div>
        <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:pt-4"><ReceiptSpine facts={facts} /></div>
        <div className="lg:row-start-2 lg:self-start">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <Link to="/" className="rounded bg-brand-600 px-5 py-2.5 font-medium text-white hover:bg-brand-700">{t('Open your records')}</Link>
            {here && <Link to="/account" className="text-sm text-brand-600 hover:underline">{t('See your plan')}</Link>}
          </div>
          {locked && <p className="mt-4 max-w-md text-sm text-gray-500">{t('Your password is asked next, or a passkey that opens your records: they open only with one of them, on this device.')}</p>}
        </div>
      </main>
    </div>
  );
}

export default function CheckoutDone() {
  const { authenticated, demo, deviceState } = useAuth();
  const location = useLocation();
  const billing = useBilling();
  const operator = useOperator();
  const [params] = useSearchParams();
  const bought = params.get('bought') === 'page_topup' ? 'page_topup' : 'plan';
  // The checkout's own reference, which the provider puts in the address it sends the person back to: the invoice of this payment carries it.
  const ref = params.get('ref');
  const here = arrived(bought, billing);
  const [invoice, setInvoice] = useState<InvoiceRow | null>(null);
  const [late, setLate] = useState(false);
  const since = useRef(Date.now());
  const invoiceAwaited = here && !!billing?.billing_details && !invoice;
  const renewalWaited = renewalAwaited(bought, billing);
  const signedIn = authenticated && !demo;

  useEffect(() => {
    if (!signedIn || (here && !invoiceAwaited && !renewalWaited)) return;
    let timer = 0;
    const ask = () => {
      const waited = Date.now() - since.current;
      if (!here) { planChanged(); if (waited > LATE_AFTER_MS) setLate(true); }
      else if (waited > INVOICE_WAIT_MS) return;
      else {
        // The plan is here: its invoice and the day it renews follow, each asked for until it is known.
        if (renewalWaited) planChanged();
        if (invoiceAwaited) void api.billing.invoices(1, 5).then(r => { const found = r.invoices.find(i => (ref ? i.ref === ref : !i.credit_note && Date.now() - Date.parse(i.at) < RECENT_MS)); if (found) setInvoice(found); }).catch(() => undefined);
      }
      timer = window.setTimeout(ask, waited > LATE_AFTER_MS ? SLOWLY_MS : EVERY_MS);
    };
    // The invoice is usually made by the time the plan is here: asked for at once, the plan after the first wait.
    timer = window.setTimeout(ask, here && invoiceAwaited ? 0 : EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [signedIn, here, invoiceAwaited, renewalWaited, ref]);

  if (demo) return <Navigate to="/" replace />;
  if (!authenticated) return <Navigate to="/login" replace state={{ from: wherePersonWas(location) }} />;
  return <DoneView bought={bought} billing={billing} invoice={invoice} late={late && !here} locked={deviceState === 'locked'} contact={operator?.contact ?? null} />;
}
