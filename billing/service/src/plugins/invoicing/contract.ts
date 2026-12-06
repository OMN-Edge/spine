import { describe, expect, it } from 'vitest';
import { InvoiceError, type InvoiceDraft, type InvoiceIssuer, type IssuedInvoice } from './issuer.js';

/**
 * What every invoicing plugin must do, as the invoice queue (`domain/queue.ts`) relies on it (docs/billing-service.md, "Plugins"). `describeInvoicingContract` is run once for each
 * plugin with a stand-in of the service outside it (the invoicing service's API, or the tax authority behind the company's own numbering), scripted as the real one answers; a new
 * plugin is finished when this passes for it. What a plugin cannot do it declares (`reversesPart`, `reversesFromCopy`), and the suite then checks it refuses cleanly: an
 * `InvoiceError` that is not to be tried again, before anything is made.
 */

/** The service outside a plugin, scripted, as the suite drives it. */
export interface OutsideService {
  /** The requests the plugin has made of it so far. */
  calls(): number;
  /** The invoices and credit notes it holds (for the company's own numbering, the documents numbered). */
  documents(): number;
  /**
   * The next request for the document itself (to make it, reverse it, fetch its PDF, send it or ask after it; not a lookup on the way, such as finding the buyer's record) goes and
   * is done, and its answer never comes back: the plugin's wait runs out.
   */
  loseNextAnswer(): void;
  /** Answers every request again (a loss asked for and not used is dropped), and says whether an answer was lost since `loseNextAnswer`. */
  keepAnswers(): boolean;
  /** What the tax authority says of what is sent to it from now on. */
  taxAuthority(verdict: 'accept' | 'refuse'): void;
}

export interface InvoicingHarness {
  plugin: InvoiceIssuer;
  outside: OutsideService;
  /**
   * The copy billing keeps of an invoice another plugin numbered (the document as the buyer reads it, JSON: `domain/invoices/copy.ts`), with the number it was given there: what a
   * credit note is made from by a plugin that did not number the invoice.
   */
  keptCopy(draft: InvoiceDraft, printed: string): string;
}

const PAID = '2026-11-20T10:00:00.000Z';
let drafts = 0;
/** A payment as the queue turns it into a draft: a person in Romania (sent to e-Factura), or abroad (not), with no VAT charged. */
export function draftFor(where: 'RO' | 'DE' = 'RO', amountMinor = 4900): InvoiceDraft {
  return {
    id: `pay_contract_${++drafts}_${Date.now()}`, paidAt: PAID, currency: 'RON', sendEmail: false,
    buyer: where === 'RO'
      ? { name: 'Ana Exemplu', email: `ana.${drafts}@example.test`, country: 'RO', city: 'Cluj-Napoca', region: 'CJ', address: 'Strada Exemplu 1', postalCode: '400001' }
      : { name: 'Erika Beispiel', email: `erika.${drafts}@example.test`, country: 'DE', city: 'Berlin', address: 'Beispielstraße 2', postalCode: '10115' },
    lines: [{ name: 'Plan, yearly', amountMinor, quantity: 1, vatPercent: 0, period: { from: PAID, to: '2027-11-20T10:00:00.000Z' } }],
  };
}

/** An invoice's own words for itself, so two answers can be compared. */
const same = (a: IssuedInvoice | null) => (a ? { id: a.id, series: a.series, number: a.number } : null);

/** Expects `call` to end as an invoice not made: an `InvoiceError` that is not to be tried again, with nothing asked of the service outside. */
async function refusesCleanly(outside: OutsideService, call: () => Promise<unknown>): Promise<void> {
  const before = { calls: outside.calls(), documents: outside.documents() };
  const err = await call().then(() => null, (e: unknown) => e);
  expect(err, 'refused').toBeInstanceOf(InvoiceError);
  expect((err as InvoiceError).retry).toBe(false);
  expect(outside.documents()).toBe(before.documents);
  expect(outside.calls()).toBe(before.calls);
}

/**
 * Expects an answer lost on the way back never to be taken for success: either the plugin did not need the service (nothing was asked, so nothing was lost) and answers as usual,
 * or it says so as the error the queue tries again (`retry`, no status or the service's own fault), or, for the tax authority, as sent with no answer (code 3), which the queue
 * leaves for a person. Answers what the call gave where it gave anything.
 */
async function neverSuccessWhenLost<T>(outside: OutsideService, call: () => Promise<T>, unanswered?: (value: T) => boolean): Promise<{ value: T } | null> {
  outside.loseNextAnswer();
  const result = await call().then(value => ({ value }), (error: unknown) => ({ error }));
  const lost = outside.keepAnswers();
  if ('error' in result) {
    expect(lost, 'it failed with no answer lost').toBe(true);
    expect(result.error).toBeInstanceOf(InvoiceError);
    const err = result.error as InvoiceError;
    expect(err.retry).toBe(true);
    expect(err.status === null || err.status >= 500).toBe(true);
    return null;
  }
  // An answer was lost and the plugin answered all the same: only the tax authority's "sent, no answer" may stand for that. None lost: it answered from what it holds.
  if (lost) expect(unanswered?.(result.value) ?? false, 'a lost answer was taken for an answer').toBe(true);
  return result;
}

export function describeInvoicingContract(name: string, make: () => Promise<InvoicingHarness>): void {
  describe(`the invoicing contract: ${name}`, () => {
    it('issues an invoice for a payment, with a series and a number', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor());
      expect(invoice.id).not.toBe('');
      expect(invoice.number).toMatch(/\d/);
      expect(outside.documents()).toBe(1);
    });

    it('gives the same invoice for the same payment asked again, and makes no second', async () => {
      const { plugin, outside } = await make();
      const draft = draftFor();
      const first = await plugin.issue(draft);
      const again = await plugin.issue(draft);
      expect(same(again)).toEqual(same(first));
      expect(outside.documents()).toBe(1);
      expect(plugin.repeatSafe).toBe(true);
    });

    it('takes no lost answer for an invoice made, and asked again after one makes no second', async () => {
      const { plugin, outside } = await make();
      const draft = draftFor();
      await neverSuccessWhenLost(outside, () => plugin.issue(draft));
      const invoice = await plugin.issue(draft);
      expect(invoice.number).toMatch(/\d/);
      expect(outside.documents()).toBe(1);
    });

    it('reverses a whole invoice with one credit note, however many times it is asked', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor());
      const credit = await plugin.reverse(invoice, 'Refund', PAID);
      expect(credit).not.toBeNull();
      expect(credit!.id).not.toBe(invoice.id);
      expect(outside.documents()).toBe(2);
      const again = await plugin.reverse(invoice, 'Refund', PAID);
      // The same credit note, or the service's word that it was reversed already: never a second.
      if (again) expect(same(again)).toEqual(same(credit));
      expect(outside.documents()).toBe(2);
    });

    it('takes no lost answer for a credit note made', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor());
      await neverSuccessWhenLost(outside, () => plugin.reverse(invoice, 'Refund', PAID));
      await plugin.reverse(invoice, 'Refund', PAID);
      expect(outside.documents()).toBe(2);
    });

    it('reverses part of an invoice, once for each refund, where it says it can; and otherwise refuses cleanly', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor('RO', 12_000));
      const part = { key: 're_first', grossMinor: 3000 };
      if (!plugin.reversesPart) {
        await refusesCleanly(outside, () => plugin.reverse(invoice, 'Part refund', PAID, part));
        return;
      }
      const first = await plugin.reverse(invoice, 'Part refund', PAID, part);
      expect(first).not.toBeNull();
      const again = await plugin.reverse(invoice, 'Part refund', PAID, part);
      if (again) expect(same(again)).toEqual(same(first));
      const second = await plugin.reverse(invoice, 'Part refund', PAID, { key: 're_second', grossMinor: 2000 });
      expect(second!.id).not.toBe(first!.id);
      expect(outside.documents()).toBe(3);
    });

    it('makes a credit note from billing’s copy of an invoice another plugin numbered, where it says it can; and otherwise refuses cleanly', async () => {
      const { plugin, outside, keptCopy } = await make();
      const draft = draftFor();
      const elsewhere = { id: 'numbered-elsewhere-7', series: 'OLD', number: '00007' };
      const copy = keptCopy(draft, 'OLD-00007');
      if (!plugin.reversesFromCopy) {
        const err = await plugin.reverse(elsewhere, 'Refund', PAID, undefined, copy).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(InvoiceError);
        expect((err as InvoiceError).retry).toBe(false);
        expect(outside.documents()).toBe(0);
        return;
      }
      const credit = await plugin.reverse(elsewhere, 'Refund', PAID, undefined, copy);
      expect(credit).not.toBeNull();
      expect(outside.documents()).toBe(1);
      expect(same(await plugin.reverse(elsewhere, 'Refund', PAID, undefined, copy))).toEqual(same(credit));
      // With no copy there is nothing to make it from.
      await refusesCleanly(outside, () => plugin.reverse({ id: 'numbered-elsewhere-8', series: 'OLD', number: '00008' }, 'Refund', PAID, undefined, null));
    });

    it('gives an address for an invoice’s PDF, and takes no lost answer for one', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor());
      expect(await plugin.pdfUrl(invoice)).toMatch(/^https:\/\/\S+$/);
      const lost = await neverSuccessWhenLost(outside, () => plugin.pdfUrl(invoice));
      if (lost) expect(lost.value).toMatch(/^https:\/\//);
    });

    it('sends to the tax authority in the codes the queue reads: deciding, then accepted', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor());
      outside.taxAuthority('accept');
      const codes: number[] = [];
      for (let i = 0; i < 4 && codes.at(-1) !== 1; i++) codes.push((await plugin.sendToAnaf(invoice)).code);
      expect(codes.at(-1)).toBe(1);
      expect(codes.slice(0, -1).every(c => c === 0)).toBe(true);
      // Asked again once accepted, it is still accepted, and nothing is sent twice.
      expect((await plugin.sendToAnaf(invoice)).code).toBe(1);
    });

    it('says a refusal by the tax authority as code 2, and an invoice to a buyer abroad as not to be sent (-1)', async () => {
      const { plugin, outside } = await make();
      outside.taxAuthority('refuse');
      const refused = await plugin.issue(draftFor());
      let sent = await plugin.sendToAnaf(refused);
      for (let i = 0; i < 3 && sent.code === 0; i++) sent = await plugin.sendToAnaf(refused);
      expect(sent).toMatchObject({ sent: false, code: 2 });
      const abroad = await plugin.issue(draftFor('DE'));
      expect(await plugin.sendToAnaf(abroad)).toMatchObject({ sent: false, code: -1 });
    });

    it('takes no lost answer from the tax authority for an invoice sent', async () => {
      const { plugin, outside } = await make();
      const invoice = await plugin.issue(draftFor());
      outside.taxAuthority('accept');
      await neverSuccessWhenLost(outside, () => plugin.sendToAnaf(invoice), sent => sent.code === 3 && !sent.sent);
    });
  });
}
