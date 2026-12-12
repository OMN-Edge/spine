import { api, type ClinicInbox } from './api';
import { device } from './core/client';
import { keptFilesChanged } from './kept-files';
import { openDelivery, openInboxKey, refusalReason, VISIT_ITEMS, type ClinicSaid } from './crypto/inbox';
import type { UnlockedKeys } from './crypto/keys';
import { forEachWaiting, offerStudies, takeInVisit, visitOutcome } from './clinic-visit';
import type { useI18n } from './i18n';

/**
 * Taking in what a clinic's app sent to an inbox (docs/integrations.md, SECURITY.md M-60): each delivery is opened with the inbox's key, checked against the
 * key the inbox pinned, and its files go to the device's core with who sent them; a request for a link waits for the person's answer. Two places do it: the
 * clinic's own list in the chat panel, which asks every few minutes, and the consent page, which takes in what waits in an app's inbox before a new
 * approval ends it, since the device still holds that inbox's key.
 */
export interface LinkRequest { inbox: ClinicInbox; delivery: string; clinic: ClinicSaid; hours: number; note: string; at: string }

type Words = Pick<ReturnType<typeof useI18n>, 't' | 'tn'>;

/**
 * Takes in one inbox's waiting deliveries. What it says of each goes to `say`; the requests for a link it finds are answered. `failed` counts the deliveries it
 * could not deal with (its files did not upload, the connection dropped): they stay in the inbox, and the next round tries again.
 */
export async function takeInWaiting(unlocked: UnlockedKeys, inbox: ClinicInbox, say: (text: string) => void, { t, tn }: Words): Promise<{ requests: LinkRequest[]; failed: number }> {
  const requests: LinkRequest[] = [];
  let failed = 0;
  const key = await openInboxKey(unlocked, inbox.id, inbox.sealed_private_key);
  if (!key) return { requests, failed: inbox.waiting };
  let pin = inbox.clinic_pin;
  await forEachWaiting(() => api.inboxes.deliveries(inbox.id), async d => { try {
    const opened = await openDelivery(unlocked, { id: inbox.id, public_key: inbox.public_key, clinic_pin: pin, app_id: inbox.app_id }, key, d.body, Date.parse(d.created_at));
    if (!opened.ok) {
      // Not from the clinic this inbox was connected to, or not a delivery at all: taken out, and said.
      await api.inboxes.take(inbox.id, d.id, { outcome: 'refused', reason: refusalReason(opened.why) });
      say(opened.why === 'malformed'
        ? t('Something sent to “{name}” was not in a form Spine takes, and was not taken in.', { name: inbox.label })
        : t('Something sent to “{name}” was not signed by the clinic you connected, and was not taken in.', { name: inbox.label }));
      return;
    }
    if (opened.pinNow) { await api.inboxes.pin(inbox.id, opened.pinNow).catch(() => undefined); pin = opened.pinNow; }
    const e = opened.envelope;
    if (e.kind === 'visit') {
      // Each file goes to the device's core with who sent it, the inbox's name (an app's reviewed one), never what the envelope calls itself;
      // one with its record, or a record alone, is read from the record (`clinic-record.ts`). A refusal of the whole request throws: not taken, tried again.
      // A visit signed with a cabinet's key says which cabinet, and through which app: the cabinet's name is the app's word, the app's name is the reviewed one.
      const from = opened.via ? `${opened.via.name} via ${inbox.label}` : inbox.label;
      // Its key, and the earlier visit of this inbox it corrects, if it says so: a correction can only name a delivery of the inbox it came to.
      const version = { delivery: `${inbox.id}/${d.id}`, ...(e.visit.replaces ? { replaces: `${inbox.id}/${e.visit.replaces}` } : {}) };
      const got = await takeInVisit(e, from, (file, record, sender, v) => api.sourceFiles.uploadVisit(file, record, sender, v), version);
      // Large files it offers are kept with what taking them in needs (sealed in the vault with the rest), for the person to take in or decline; the delivery can then go.
      const largeFiles = await offerStudies(e, inbox.id, from, body => api.keptFiles.offer(body), d.id);
      if (largeFiles.length > 0) keptFilesChanged();
      await api.inboxes.take(inbox.id, d.id, visitOutcome(got, largeFiles.length, !!e.visit.replaces));
      const clinic = from;
      const said = [
        got.taken > 0 ? t('{clinic} sent {n} documents of a visit on {date}. They are being read.', { clinic, n: got.taken, date: e.visit.date }) : null,
        got.already > 0 ? tn(got.already, '{n} document {clinic} sent was already in your records, and was left as it was.', '{n} documents {clinic} sent were already in your records, and were left as they were.', { clinic }) : null,
        got.refused > 0 ? tn(got.refused, '{n} file {clinic} sent could not be taken in.', '{n} files {clinic} sent could not be taken in.', { clinic }) : null,
        largeFiles.length > 0 ? tn(largeFiles.length, '{clinic} sent {n} large file to keep. Open Upload to take it in or decline it.', '{clinic} sent {n} large files to keep. Open Upload to take them in or decline them.', { clinic }) : null,
        got.dropped > 0 ? tn(got.dropped, '{n} more was not taken in: one visit holds at most {max} documents.', '{n} more were not taken in: one visit holds at most {max} documents.', { max: VISIT_ITEMS }) : null,
      ].filter(Boolean).join(' ');
      if (said) say(said);
    } else {
      requests.push({ inbox, delivery: d.id, clinic: e.clinic, hours: Math.min(720, Math.max(1, Math.round(e.request.hours || 2))), note: (e.request.note ?? '').slice(0, 300), at: e.at });
    }
  } catch {
    // One delivery that fails here (its files did not upload, the connection dropped) is tried again next round; the others go on.
    failed++;
  } });
  return { requests, failed };
}

/** What waited in an app's inbox when a new approval was about to end it, and what is left of it: `left` is null when that could not be found out. */
export interface Drained { had: number; left: number | null }

/**
 * Before a new approval ends the inbox an app already has (the person allows it again, or changes what they ticked), takes in what waits there: the device
 * still holds that inbox's key, and what the new inbox does not carry over is lost. It never throws and never keeps the approval back; it says how much
 * was left, so the page can tell the person plainly. What waits for records other than the ones open now cannot be taken into these, and counts as left, as
 * do the requests for a link, which are asked again by the app.
 */
export async function drainBeforeConsent(unlocked: UnlockedKeys, appId: string, say: (text: string) => void, words: Words): Promise<Drained> {
  let had = 0;
  try {
    const find = async () => (await api.inboxes.list()).inboxes.find(i => i.app_id === appId && i.state === 'open') ?? null;
    const inbox = await find();
    if (!inbox || inbox.waiting === 0) return { had: 0, left: 0 };
    had = inbox.waiting;
    if (!device.isOpen() || inbox.profile_id !== (await device.profiles()).current) return { had, left: had };
    const done = await takeInWaiting(unlocked, inbox, say, words);
    const after = await find();
    return { had, left: after ? after.waiting : done.failed + done.requests.length };
  } catch {
    // Not knowing is not the same as nothing waiting: what was seen waiting counts as left.
    return { had, left: null };
  }
}
