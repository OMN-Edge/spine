import type { BillingClient } from 'billing-client/index.js';
import type { BillingContext } from '../context.js';
import * as admin from './admin.js';
import * as app from './app.js';
import { providerWebhook } from './webhook.js';

/**
 * The client of an app that runs billing in its own process (step 1 of docs/billing-service.md): each call is the API's function, with the context the app makes for it (its store, the
 * settings, its profile, and its handler for the events, which it is given at once). The HTTP client of step 2 has the same interface, so the app changes nothing but which it makes.
 */
export function localClient(context: () => BillingContext): BillingClient {
  const c = context;
  return {
    prices: options => app.prices(c(), options),
    seller: () => app.seller(c()),
    rate: currency => app.rate(currency),
    customer: (ref, options) => app.customer(c(), ref, options),
    withdrawal: ref => app.withdrawal(c(), ref),
    details: ref => app.details(c(), ref),
    saveDetails: (ref, input) => app.saveDetails(c(), ref, input),
    checkoutPreview: (ref, input) => app.checkoutPreview(c(), ref, input),
    checkout: (ref, input) => app.checkout(c(), ref, input),
    changePreview: (ref, input) => app.changePreview(c(), ref, input),
    change: (ref, input) => app.change(c(), ref, input),
    retry: ref => app.retry(c(), ref),
    portal: (ref, action) => app.portal(c(), ref, action),
    requestWithdrawal: ref => app.requestWithdrawal(c(), ref),
    endSubscription: ref => app.endSubscription(c(), ref),
    invoices: (ref, page) => app.invoices(c(), ref, page),
    invoicePdf: (ref, id) => app.invoicePdf(c(), ref, id),
    grant: (ref, input) => app.grant(c(), ref, input),
    revokeGrant: ref => app.revokeGrant(c(), ref),
    admin: {
      invoices: page => admin.invoices(c(), page),
      invoiceAction: (ref, action) => admin.invoiceAction(c(), ref, action),
      findInvoices: (filter, page) => admin.findInvoices(c(), filter, page),
      invoiceFile: (id, which) => admin.invoiceFile(c(), id, which),
      journal: (period, format) => admin.journal(c(), period, format),
      taxLink: action => admin.taxLink(c(), action),
      taxLinkView: id => admin.taxLinkView(c(), id),
      taxLinkComplete: (code, state) => admin.taxLinkComplete(c(), code, state),
      catalog: () => admin.catalog(c()),
      catalogProduct: (id, patch) => admin.catalogProduct(c(), id, patch),
      catalogPrice: (id, input) => admin.catalogPrice(c(), id, input),
      catalogPublish: () => admin.catalogPublish(c()),
      catalogCheck: () => admin.catalogCheck(c()),
      codes: () => admin.codes(c()),
      createCode: body => admin.createCode(c(), body),
      codeOff: id => admin.codeOff(c(), id),
      codeEnd: id => admin.codeEnd(c(), id),
      withdrawals: page => admin.withdrawals(c(), page),
      refundWithdrawal: (id, amount) => admin.refundWithdrawal(c(), id, amount),
      seller: () => admin.seller(c()),
      saveSeller: body => admin.saveSeller(c(), body),
      vat: () => admin.vat(c()),
      saveVat: body => admin.saveVat(c(), body),
      subscriptions: page => admin.subscriptions(c(), page),
      checklist: now => admin.checklist(c(), now),
      counts: () => admin.counts(c()),
      euSales: () => admin.euSales(c()),
      providerWebhook: (headers, body) => providerWebhook(c(), headers, body),
    },
  };
}
