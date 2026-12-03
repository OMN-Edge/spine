/**
 * What kind of failure a stored message describes, so the page can say it in plain words (and translated) instead of showing the message.
 * The message stays for the log and the operator; a person is told what to do.
 */
export type FailureKind = 'reading_off' | 'damaged' | 'limit' | 'plan' | 'allowance' | 'fair_use' | 'service' | 'other';

export function failureKind(message: string | null | undefined): FailureKind {
  const text = message ?? '';
  if (/image reading is switched off/i.test(text)) return 'reading_off';
  // PDF.js's words for a file that says it is a PDF and cannot be opened as one (cut short, or damaged).
  if (/invalid pdf structure|InvalidPDFException|bad xref|missing pdf/i.test(text)) return 'damaged';
  if (/daily limit|model calls is reached|answered 429/i.test(text)) return 'limit';
  // The plan, not the day: what the account's plan leaves out, and the plan's AI processing used up (billing/plans.ts).
  if (/plan.s AI processing is used up|trial.s total for this is used up/i.test(text)) return 'allowance';
  // The account's hidden ceiling: no plan lifts it, so it is not offered one.
  if (/fair-use limit/i.test(text)) return 'fair_use';
  if (/not part of the account.s plan|answered 402/i.test(text)) return 'plan';
  if (/model service|answered 5\d\d|answered 40[13]|no pass|failed to fetch|network|timed out|aborted/i.test(text)) return 'service';
  return 'other';
}
