import { EventEmitter } from 'node:events';

/**
 * What happens to requests for help, for the parts that act on it without the route waiting: the notices to the people who answer (`staff/notices.ts`),
 * the mail that tells a person an answer waits, and the end of records opened to support (T-174). Ids and times only.
 */
export interface SupportEvents {
  new: [{ userId: string; at: string }];
  answered: [{ requestId: string }];
  closed: [{ userId: string; requestId: string; access: string | null }];
  deleted: [{ userId: string; requestId: string; access: string | null }];
}
export const supportEvents = new EventEmitter<SupportEvents>();
// Each test builds the app afresh; the listeners are added once a process, but a test's own may add more.
supportEvents.setMaxListeners(50);
