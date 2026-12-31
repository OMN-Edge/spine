import type { LightMyRequestResponse } from 'fastify';
import type { BillingEvent } from '../../billing/client.js';
import { useBillingFetch } from '../../billing/client.js';
import { StandInBilling, STAND_IN_ENV } from '../../testing/stand-in-billing.js';

export { STAND_IN, STAND_IN_ENV } from '../../testing/stand-in-billing.js';
type App = { inject: (request: { method: 'POST'; url: string; headers: Record<string, string>; payload: string }) => Promise<LightMyRequestResponse> };

/** Plans on, with a billing service of this test's own: what it holds and what it was asked are the test's to set and read. */
export function standInBilling(): StandInBilling {
  Object.assign(process.env, STAND_IN_ENV);
  const service = new StandInBilling();
  useBillingFetch(service.fetch);
  return service;
}

/** Posts an event to Spine as the service does, signed. */
export function tell(app: App, service: StandInBilling, event: BillingEvent, over: { secret?: string; at?: number } = {}): Promise<LightMyRequestResponse> {
  const { body, headers } = service.posted(event, over);
  return app.inject({ method: 'POST', url: '/api/billing/events', headers, payload: body });
}
