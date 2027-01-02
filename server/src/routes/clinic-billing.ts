import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { getAccountsStore } from 'spine-core/store/index.js';
import type { AppBilling, ClinicAppRecord } from 'spine-core/store/types.js';
import { requireAuth } from 'spine-core/routes/middleware.js';
import { billing, forgetCustomer, pricesNow } from '../billing/client.js';
import { clinicBillingView, clinicCustomer, isLive, reviewApp } from '../billing/clinics.js';
import { billingOn } from '../billing/settings.js';
import { serverKey } from '../config.js';
import { logFailure } from '../failure.js';
import { recipientLanguage } from '../mail/i18n.js';
import { clinicOfferOf } from '../plans/clinic-prices.js';
import { asking, NO_PLANS, sendInvoicePdf } from './billing-answers.js';
import { pageInfo, pagingOf } from './paging.js';
import { linkIsValid, signedLink } from './signed-link.js';

/** The least and the most a developer may say a month may cost, in the minor unit: a bound against a slip of the hand, not a price. */
export const CEILING_MIN = 1_000;
export const CEILING_MAX = 10_000_000;

type Req = FastifyRequest<{ Params: { id: string } }>;
/** What the handlers need of the app asked about: set by `developers`, which refuses anyone who did not register it. */
declare module 'fastify' { interface FastifyRequest { payingFor?: { app: ClinicAppRecord; billing: AppBilling } } }

/**
 * Paying for the clinics of an app (docs/billing.md, "Clinics"): the account that registered the app, and no other, sees what each clinic used and what the month comes to, sets billing up,
 * changes the most a month may cost, the card and whether it goes on, and reads the invoices. The company's details, the card and the agreement to a sum are asked for on the billing
 * service's own pages.
 */
export async function clinicBillingRoutes(app: FastifyInstance): Promise<void> {
  const store = () => getAccountsStore();
  const mine = async (req: Req): Promise<ClinicAppRecord | undefined> => (await store().apps.mine(req.userId)).find(a => a.id === req.params.id);
  /** Before every route but the first: the app is the account's own, and plans are sold here. */
  const payer = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!billingOn()) return reply.status(404).send(NO_PLANS);
    const a = await mine(req as Req);
    const b = a ? await store().clinicBilling.get(a.id) : null;
    if (!a || !b) return reply.status(404).send({ error: 'no such app' });
    req.payingFor = { app: a, billing: b };
  };
  const url = '/api/clinic-apps/:id/billing';
  const changing = { preHandler: [requireAuth, payer], config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const ref = (req: FastifyRequest) => clinicCustomer(req.payingFor!.billing);

  // `paid=1` is the page the developer comes back to: billing then asks the payment provider.
  app.get<{ Params: { id: string }; Querystring: { paid?: string } }>(url, { preHandler: [requireAuth], config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const a = await mine(req);
    if (!a) return reply.status(404).send({ error: 'no such app' });
    if (!billingOn()) return reply.send({ enabled: false });
    const view = await asking(reply, () => clinicBillingView(store(), a.id, { paid: req.query.paid === '1' }));
    return view ? reply.send(view.value ?? { enabled: false }) : reply;
  });

  app.post<{ Params: { id: string }; Body: { ceiling_minor?: unknown } | null }>(`${url}/checkout`, changing, async (req, reply) => {
    const { app: a, billing: b } = req.payingFor!;
    const ceiling = req.body?.ceiling_minor;
    if (typeof ceiling !== 'number' || !Number.isInteger(ceiling) || ceiling < CEILING_MIN || ceiling > CEILING_MAX) return reply.status(400).send({ error: `ceiling_minor: a whole number from ${CEILING_MIN} to ${CEILING_MAX}`, code: 'invalid' });
    // One that waits for a second review was opened before: its clinics work, so it may be paid for.
    if (a.state === 'declined') return reply.status(409).send({ error: 'the app is not open', code: 'app_not_open' });
    if (isLive(b)) return reply.status(409).send({ error: 'billing is set up for this app already', code: 'already_subscribed' });
    if (b.month_unpaid) return reply.status(409).send({ error: 'a month of this app was never paid: write to support to pay it first', code: 'month_unpaid' });
    const user = await store().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const offer = await asking(reply, async () => clinicOfferOf(await pricesNow({ fresh: true })));
    if (!offer) return reply;
    if (!offer.value) return reply.status(400).send({ error: 'this is not sold here', code: 'plan_not_offered' });
    const price = offer.value.price;
    const started = await asking(reply, () => billing().checkout(ref(req), { price, email: user.email, language: recipientLanguage(user), ceiling_minor: ceiling }));
    return started ? reply.send({ url: started.value.url }) : reply;
  });

  // Where a month above the maximum is agreed to, or the maximum changed.
  app.post<{ Params: { id: string } }>(`${url}/ceiling`, changing, async (req, reply) => {
    const user = await store().users.findById(req.userId);
    if (!user) return reply.status(404).send({ error: 'not found' });
    const page = await asking(reply, () => billing().usePage(ref(req), { language: recipientLanguage(user) }));
    return page ? reply.header('Cache-Control', 'no-store').send({ url: page.value.url }) : reply;
  });

  app.post<{ Params: { id: string } }>(`${url}/portal`, changing, async (req, reply) => {
    const opened = await asking(reply, () => billing().portal(ref(req), 'payment_method'));
    return opened ? reply.send({ url: opened.value.url }) : reply;
  });

  app.post<{ Params: { id: string } }>(`${url}/retry`, { ...changing, config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const tried = await asking(reply, () => billing().retry(ref(req)));
    forgetCustomer(ref(req));
    if (!tried) return reply;
    if (tried.value.status !== 'confirm') await clinicBillingView(store(), req.params.id, { paid: true }).catch(logFailure('reading how an app stands after a payment was tried again'));
    return reply.send(tried.value);
  });

  // Stopping at the end of the month, which is still charged for, and going on until then.
  app.put<{ Params: { id: string }; Body: { renews?: unknown } | null }>(`${url}/renewal`, changing, async (req, reply) => {
    const renews = req.body?.renews;
    if (typeof renews !== 'boolean') return reply.status(400).send({ error: 'renews must be true or false' });
    const { app: a, billing: b } = req.payingFor!;
    const set = await asking(reply, () => billing().setRenewal(ref(req), renews));
    forgetCustomer(ref(req));
    if (!set) return reply;
    const now = set.value;
    await store().clinicBilling.keep(a.id, b.payer, { status: now.status, current_period_end: now.current_period_end, cancel_scheduled: now.cancel_scheduled }, new Date(now.updated_at).toISOString());
    await reviewApp(store(), a.id).catch(logFailure('reviewing an app whose plan was stopped or taken up again'));
    return reply.send({ renews: !now.cancel_scheduled, ends_at: now.cancel_scheduled ? now.current_period_end : null });
  });

  app.get<{ Params: { id: string }; Querystring: { page?: string; limit?: string } }>(`${url}/invoices`, { preHandler: [requireAuth, payer] }, async (req, reply) => {
    const paging = pagingOf(req.query, 20);
    const found = await asking(reply, () => billing().invoices(ref(req), { limit: paging.limit, offset: paging.offset }));
    return found ? reply.header('Cache-Control', 'no-store').send({ ...pageInfo(paging, found.value.total), invoices: found.value.invoices }) : reply;
  });

  /** What a link to a PDF is signed over: the customer too, so a link for one app's invoice is none for another's. */
  const signed = (req: FastifyRequest, invoice: string) => `${ref(req)}/${invoice}`;
  const PDF_KEY = () => serverKey('invoice-pdf-links');
  app.post<{ Params: { id: string }; Body: { ref?: unknown } | null }>(`${url}/invoices/pdf`, { ...changing, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const invoice = req.body?.ref;
    if (typeof invoice !== 'string' || invoice.length === 0 || invoice.length > 200) return reply.status(400).send({ error: 'ref is needed' });
    const pdf = await asking(reply, () => billing().invoicePdf(ref(req), invoice));
    if (!pdf) return reply;
    if (!pdf.value) return reply.status(404).send({ error: 'not found' });
    return reply.send({ url: `/api/clinic-apps/${req.params.id}/billing/invoice-pdf/${encodeURIComponent(invoice)}?t=${signedLink(PDF_KEY(), signed(req, invoice), new Date())}` });
  });
  app.get<{ Params: { id: string; invoice: string }; Querystring: { t?: string } }>(`${url}/invoice-pdf/:invoice`, { preHandler: [requireAuth, payer], config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { invoice } = req.params;
    if (typeof req.query.t !== 'string' || !linkIsValid(PDF_KEY(), signed(req, invoice), req.query.t, new Date())) return reply.status(404).send({ error: 'not found' });
    const pdf = await asking(reply, () => billing().invoicePdf(ref(req), invoice));
    return pdf ? sendInvoicePdf(reply, pdf.value) : reply;
  });
}
