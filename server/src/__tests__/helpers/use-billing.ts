import { useBillingFetch } from '../../billing/client.js';
import { StandInBilling } from '../../testing/stand-in-billing.js';

// A test that turns plans on calls the stand-in, never the network, whether or not it looks at what was asked (`helpers/billing.ts` for one that does).
useBillingFetch(new StandInBilling().fetch);
