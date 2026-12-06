import { useCallback, useEffect, useState } from 'react';
import { api, type FamilyView } from '../api';
import { planChanged } from '../billing';
import { seatLink, pendingSeatInvite, forgetSeatInvite } from '../seat';
import { msg, useI18n } from '../i18n';
import { useFormat } from '../format';
import { Notice } from './AuthCard';
import { action, outlinedButtonClass, secondaryButtonClass } from './buttons';
import InviteLink from './InviteLink';

/**
 * The accounts that share one plan (SECURITY.md M-52): for the account that pays, who holds the seats and the way to invite another; for
 * one that holds a seat, whose plan it is and the way to give it up; and, for either, an invitation waiting to be taken. Shows nothing on an
 * instance with no plans or for an account with nothing to share and nothing offered.
 */
/** The card's heading: for the account that pays, the seats are its family's to give; for anyone else it is a plan shared with them. */
export const seatsTitle = (role: 'organizer' | 'member' | 'none'): string => (role === 'organizer' ? msg('Your family’s seats') : msg('Shared plan'));

/** Someone the family plan names: their own name with their address, or the address alone where they have given no name. */
export const who = (name: string | null | undefined, email: string): string => (name ? `${name} (${email})` : email);

export default function SeatsCard() {
  const { t } = useI18n();
  const format = useFormat();
  const [view, setView] = useState<FamilyView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  const [offer, setOffer] = useState<{ organizer_email: string; organizer_name?: string | null; cooldown_days: number } | null>(null);
  const [offerError, setOfferError] = useState('');
  const [offered, setOffered] = useState(() => pendingSeatInvite());

  const load = useCallback(() => api.family.get().then(setView).catch(() => setView({ enabled: false })), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!offered) { setOffer(null); return; }
    let live = true;
    api.family.preview(offered.id, offered.secret)
      .then(v => live && setOffer(v))
      .catch(err => { if (live) { setOfferError(err instanceof Error ? t(err.message) : t('This invitation is not valid')); forgetSeatInvite(); } });
    return () => { live = false; };
  }, [offered, t]);

  const run = async (work: () => Promise<unknown>) => {
    setError('');
    setBusy(true);
    try { await work(); await load(); planChanged(); } catch (err) { setError(err instanceof Error ? t(err.message) : t('That did not work')); } finally { setBusy(false); }
  };
  const take = () => run(async () => {
    if (!offered) return;
    await api.family.join(offered.id, offered.secret);
    forgetSeatInvite();
    setOffered(null);
  });
  const decline = () => { forgetSeatInvite(); setOffered(null); setOfferError(''); };

  if (!view?.enabled) return null;
  if (view.role === 'none' && !offered && !offerError) return null;
  const day = (iso: string) => format.date(iso);

  return (
    <section id="shared" className="bg-white border border-gray-200 rounded-lg p-5 mt-6 scroll-mt-6">
      <h3 className="font-medium text-gray-900 mb-1">{t(seatsTitle(view.role))}</h3>
      {error && <Notice kind="error">{error}</Notice>}

      {offerError && <Notice kind="error">{offerError}</Notice>}
      {offered && offer && (
        <div className="rounded-lg bg-brand-50 border border-brand-100 p-3 mb-3 text-sm text-brand-900 space-y-2">
          <p>{t('{email} has offered you a seat in their plan.', { email: who(offer.organizer_name, offer.organizer_email) })}</p>
          <p>{t('You would have the features of their plan and share its AI reading. They would see that you hold a seat and how many people the plan has, and nothing you keep.')}</p>
          <p>{t('If you give the seat up, or it is ended, you can take a seat in another plan only after {days} days.', { days: offer.cooldown_days })}</p>
          <div className="flex gap-3 items-center">
            <button disabled={busy} onClick={() => void take()} className={`${action({ size: 'lg' })} flex-1`}>{t('Take the seat')}</button>
            <button disabled={busy} onClick={decline} className={`${outlinedButtonClass} whitespace-nowrap`}>{t('Not now')}</button>
          </div>
        </div>
      )}

      {view.role === 'member' && (
        <>
          <p className="text-sm text-gray-500 mb-3">{t('You hold a seat in the plan of {email}.', { email: who(view.organizer_name, view.organizer_email) })}</p>
          <ul className="text-sm text-gray-700 space-y-1 mb-3">
            <li>{t('People in the plan: {used} of {limit}', { used: view.profiles.used, limit: view.profiles.limit })}</li>
          </ul>
          {asking === 'leave' ? (
            <div className="text-sm space-y-2">
              <p>{t('Give up the seat? Your records stay with you and your account goes back to its own plan. You can take a seat in another plan only after {days} days.', { days: view.cooldown_days })}</p>
              <button disabled={busy} onClick={() => void run(async () => { await api.family.leave(); setAsking(null); })} className={secondaryButtonClass}>{t('Yes, give it up')}</button>
              <button onClick={() => setAsking(null)} className="ml-3 underline">{t('No')}</button>
            </div>
          ) : (
            <button onClick={() => setAsking('leave')} className="text-sm text-brand-600 hover:underline">{t('Give up this seat')}</button>
          )}
        </>
      )}

      {view.role === 'organizer' && (
        <>
          <p className="text-sm text-gray-500 mb-3">{t('Other accounts can hold a seat in your plan. They have its features and share its AI reading. A seat gives you no access to what they keep: to see a person’s records, they let you into that person.')}</p>
          <ul className="text-sm text-gray-700 space-y-1 mb-3">
            <li>{t('Seats: {used} of {limit}', { used: view.seats.used, limit: view.seats.limit })}</li>
            <li>{t('People in the plan: {used} of {limit}', { used: view.profiles.used, limit: view.profiles.limit })}</li>
          </ul>
          {view.members.length > 0 && (
            <ul className="divide-y divide-gray-100 border border-gray-100 rounded-lg mb-3">
              {view.members.map(m => (
                <li key={m.id} className="p-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0">{m.name && <span className="block">{m.name}</span>}<span className={`block break-all ${m.name ? 'text-xs text-gray-500' : ''}`}>{m.email}</span><span className="block text-xs text-gray-500">{day(m.joined_at)}</span></span>
                    {asking !== m.id && <button onClick={() => setAsking(m.id)} className="shrink-0 text-xs text-brand-600 hover:underline">{t('Remove')}</button>}
                  </div>
                  {/* The same shape as giving up a seat: ending someone's plan is a sentence and a full button, not a link beside a link (F-20). */}
                  {asking === m.id && (
                    <div className="mt-2 space-y-2 text-sm">
                      <p className="text-gray-700">{t('Their records stay with them.')}</p>
                      <button disabled={busy} onClick={() => void run(async () => { await api.family.remove(m.id); setAsking(null); })} className={secondaryButtonClass}>{t('Yes, remove')}</button>
                      <button onClick={() => setAsking(null)} className="ml-3 underline">{t('No')}</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {view.invites.length > 0 && (
            <ul className="text-sm text-gray-600 space-y-1 mb-3">
              {view.invites.map(i => (
                <li key={i.id} className="flex items-center justify-between gap-2">
                  <span>{t('An invitation waits until {when}', { when: day(i.expires_at) })}</span>
                  <button disabled={busy} onClick={() => void run(() => api.family.cancelInvite(i.id))} className="text-xs text-brand-600 hover:underline">{t('Cancel')}</button>
                </li>
              ))}
            </ul>
          )}
          {link && (
            <div className="rounded-lg bg-gray-50 border border-gray-200 p-3 mb-3 text-sm space-y-2">
              <p>{t('Send this link to the person. It is shown only now, works once, and lasts {days} days: whoever opens it first, signed in, takes the seat.', { days: view.invite_days })}</p>
              {/* Sent or copied with a button, as a person's invitation is, not read off a field that cuts it. */}
              <InviteLink url={link} />
            </div>
          )}
          {view.seats.used < view.seats.limit
            ? <button disabled={busy} onClick={() => void run(async () => { const made = await api.family.invite(); setLink(seatLink(window.location.origin, made.id, made.secret)); })} className={secondaryButtonClass}>{t('Invite a family member')}</button>
            : <p className="text-sm text-gray-500">{t('Every seat is taken.')}</p>}
        </>
      )}
    </section>
  );
}
