import { expect, it, vi } from 'vitest';
import type { BillingView } from './api';

/** What waited for a plan is read once there is one, also when it was bought on a page drawn without the app's frame. */
const core = vi.hoisted(() => ({ retried: [] as unknown[] }));
vi.mock('./core/client', () => ({ device: { setPlanLimits: async () => undefined } }));
vi.mock('./api', () => ({ api: { sourceFiles: { retryWaiting: async (what: unknown) => { core.retried.push(what); return { retried: 1 }; } } } }));
const { followPlan } = await import('./billing');
const view = (plan: string, allowance: number, left = 0) => ({ enabled: true, plan, ai: { reading: { allowance } }, addons: { page_topup: { pages_left: left } } }) as unknown as BillingView;

it('reads what waited when the plan or its pages grew since the core was last told, and not when they stand as they were', async () => {
  await followPlan(view('trial', 20));
  await followPlan(view('trial', 20));
  expect(core.retried).toEqual([]);
  await followPlan(view('premium', 30));
  expect(core.retried).toEqual([{ plan: true }]);
  await followPlan(view('premium', 30, 100));
  expect(core.retried).toHaveLength(2);
});
