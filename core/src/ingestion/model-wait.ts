import { modelWait, type ModelWait } from '../llm/availability.js';

/**
 * Work on an upload that the model could not be asked for is tried again by itself, not given up on (`llm/availability.ts` says which
 * failures those are): after midnight UTC for a daily limit, otherwise after 1, 5 and 15 minutes and then every hour, while this core runs.
 * A core that starts again picks the work up at once (`resumeStalledJobs`, `resumeUnreadDocuments`). In memory, by key: one plan per piece
 * of work, so asking again replaces the plan rather than adding a second.
 */
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

/** What the screens are told about work that waits: why, and when it is tried again. */
export interface ModelWaiting {
  reason: ModelWait['reason'];
  retry_at: string;
}

const plans = new Map<string, { attempts: number; timer: ReturnType<typeof setTimeout>; again: () => void; reason: ModelWait['reason'] }>();

/** Plans `again` for when the model can be asked, if `err` is a failure to wait out; null (and nothing planned) if it is not. */
export function waitForModel(key: string, err: unknown, again: () => void, now: number = Date.now()): ModelWaiting | null {
  const wait = modelWait(err, now);
  if (!wait) return null;
  const previous = plans.get(key);
  if (previous) clearTimeout(previous.timer);
  const attempts = (previous?.attempts ?? 0) + 1;
  const at = wait.until ?? now + BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1];
  plans.set(key, { attempts, timer: setTimeout(again, Math.max(0, at - now)), again, reason: wait.reason });
  return { reason: wait.reason, retry_at: new Date(at).toISOString() };
}

/** The work got its answer: the next failure starts the wait from the beginning. */
export function modelAnswered(key: string): void {
  const plan = plans.get(key);
  if (!plan) return;
  clearTimeout(plan.timer);
  plans.delete(key);
}

/**
 * Tries now what waits for the model to answer again (`unavailable`), not what waits for a limit or a plan. Called when the page comes back to
 * the front: a phone drops a call that is out while its page is in the background, the model having answered it, and that reads as the service
 * not answering. Asking again at once, rather than in up to fifteen minutes, is the same call the wait would have made. With `plan`, what waits for the
 * plan too: the plan changed (a plan chosen, pages added), and what the screens promised ("read when you choose a plan") is done now, not tomorrow.
 * Answers how many.
 */
export function retryWaitingNow(opts: { plan?: boolean } = {}): number {
  let n = 0;
  for (const plan of plans.values()) {
    if (plan.reason !== 'unavailable' && !(opts.plan && plan.reason === 'plan')) continue;
    clearTimeout(plan.timer);
    plan.timer = setTimeout(plan.again, 0);
    n++;
  }
  return n;
}

/** Forgets the plans whose key mentions this piece of work (an upload deleted while it waited): nothing is tried for it again. */
export function forgetWaits(id: string): void {
  for (const [key, plan] of plans) {
    if (!key.includes(id)) continue;
    clearTimeout(plan.timer);
    plans.delete(key);
  }
}
