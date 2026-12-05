import { useCallback, useEffect, useState } from 'react';
import { VaultSession, type Delegations } from '../crypto/vault-client';
import { showInviteCode } from '../crypto/delegation';
import { vaultState } from '../crypto/vault-state';
import { device } from '../core/client';
import { personLabel } from '../profiles';
import { planNeed, planRefusal, requestUpgrade } from '../billing';
import type { Person } from '../core/client';
import { OWN_DEFAULT_NAME, realName } from '../own-name';
import type { DelegationRole } from 'spine-core/store/types';
import { mayHaveOwnAccount } from 'spine-core/family';
import { buttonClass, Field, Notice, outlinedButtonClass } from './AuthCard';
import { canShare, copyLink, shareLink } from '../share-link';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/**
 * Who else may open one person's records (SECURITY.md **M-49**): invite someone with a code, see who is let in, pause or end it. Ending it
 * replaces the person's key, which takes a moment and signs the account out of its other devices. Nothing here sees a record.
 */
export default function ProfileAccess({ person }: { person: Person }) {
  const { t } = useI18n();
  const format = useFormat();
  const { id: profileId, name } = person;
  const label = personLabel(name, t);
  // A child may have an account of their own from sixteen, with their guardian's consent: making the invitation is that consent.
  const ownAccount = person.kind !== 'child' || mayHaveOwnAccount(person.born);
  const [data, setData] = useState<Delegations | null>(null);
  const [role, setRole] = useState<DelegationRole>('viewer');
  // Ending someone's access asks first, in place: it gives the records a new key and signs this account out of its other devices.
  const [ending, setEnding] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; expiresAt: string; guest: string; role: DelegationRole } | null>(null);
  // The name she gives the one she lets in: it travels in the invitation, sealed, and names them in her list.
  const [guest, setGuest] = useState('');
  const [copied, setCopied] = useState(false);
  // Who was let in, by the name the invitation carried; the address where it carried none.
  const [names, setNames] = useState<Record<string, string>>({});
  const [inviting, setInviting] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const session = vaultState.session();
  // The code each waiting person's key makes, to compare with the one they read out (SECURITY.md S-39).
  const [codes, setCodes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!session) return;
    try { setData(await session.delegations()); } catch { setError(t('Could not load who is let in')); }
  }, [session, t]);
  useEffect(() => { void load(); }, [load]);
  // Someone who accepts an invitation appears here, waiting for the code to be confirmed, without the page being opened again.
  useEffect(() => {
    const timer = window.setInterval(() => { void load(); }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    if (!session || !data) return;
    let live = true;
    void (async () => {
      const named: Record<string, string> = {};
      for (const item of [...data.owned, ...data.invites]) if (item.profile_id === profileId) { const n = await session.inviteNames(item); if (n?.guest) named[item.id] = n.guest; }
      if (live) setNames(named);
    })();
    return () => { live = false; };
  }, [session, data, profileId]);
  useEffect(() => {
    if (!session || !data) return;
    let live = true;
    void (async () => {
      const found: Record<string, string> = {};
      for (const g of data.owned) if (g.profile_id === profileId && VaultSession.needsConfirmation(g)) { const c = await session.pendingCode(g); if (c) found[g.id] = c; }
      if (live) setCodes(found);
    })();
    return () => { live = false; };
  }, [session, data, profileId]);

  const run = async (work: () => Promise<unknown>, failed: string) => {
    setError(''); setBusy(true);
    try { await work(); await load(); } catch (err) { const plan = planRefusal(err); setError(plan ? t(plan) : failed); const need = planNeed(err); if (need) requestUpgrade({ need }); } finally { setBusy(false); }
  };

  if (!session) return null;
  const mine = (data?.owned ?? []).filter(g => g.profile_id === profileId);
  const waiting = (data?.invites ?? []).filter(i => i.profile_id === profileId);
  const link = code ? `${window.location.origin}/invite#${code.code}` : '';

  return (
    <div className="text-sm">
      {/* "Me" is what an account calls its own first records; the person marked as the account's own is "your records" too, whatever its name. */}
      <h3 className="font-medium text-gray-800">{name === OWN_DEFAULT_NAME || person.self ? t('Who else can open your records') : t('Who else can open {name}’s records', { name })}</h3>
      {mine.length === 0 && waiting.length === 0 && <p className="text-gray-500 mt-1">{t('No one else.')}</p>}
      <ul className="mt-1 divide-y divide-gray-100">
        {mine.map(g => VaultSession.needsConfirmation(g) ? (
          <li key={g.id} className="py-1.5">
            <span className="text-gray-800 break-words">{names[g.id] ?? g.delegate_email} · {g.role === 'self' ? t('has an account of their own') : g.role === 'guardian' ? t('can change them') : t('can only read them')}</span>
            {names[g.id] && <span className="block text-xs text-gray-500 break-all">{g.delegate_email}</span>}
            <div className="mt-1 rounded-lg bg-gray-50 border border-gray-200 p-2">
              <p className="text-xs text-gray-500">{t('Code')}</p>
              <p className="font-mono text-base tracking-widest text-gray-900" data-testid="grant-code">{codes[g.id] ?? '…'}</p>
              <p className="text-xs text-gray-500 mt-1">{t('Ask {email} for the code on their screen. Their access starts when you say it is the same.', { email: names[g.id] ?? g.delegate_email })}</p>
              <span className="mt-2 flex gap-4">
                <button disabled={busy || !codes[g.id]} className="text-brand-600 hover:underline" onClick={() => void run(async () => { await session.confirmGrant(g); await device.reloadKeys(); }, t('Could not change this'))}>{t('It is the same')}</button>
                <button disabled={busy} className="text-red-600 hover:underline" onClick={() => void run(async () => { await session.revoke(g.id); await device.reloadKeys(); }, t('Could not end this'))}>{t('It is not the same')}</button>
              </span>
            </div>
          </li>
        ) : (
          <li key={g.id} className="py-1.5">
            {/* The name and the address keep the row's width; where it is narrow (a phone, German), Pause and End access go under them. */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="text-gray-800 min-w-[12rem] flex-1 break-words">
                {names[g.id] ?? g.delegate_email} · {g.role === 'self' ? t('has an account of their own') : g.role === 'guardian' ? t('can change them') : t('can only read them')}{g.state === 'paused' && ` · ${t('paused')}`}
                {names[g.id] && <span className="block text-xs text-gray-500 break-all">{g.delegate_email}</span>}
              </span>
              {ending !== g.id && (
                <span className="shrink-0 flex gap-3">
                  <button disabled={busy} className="text-brand-600 hover:underline" onClick={() => void run(() => session.setGrantState(g.id, g.state === 'paused' ? 'active' : 'paused'), t('Could not change this'))}>{g.state === 'paused' ? t('Resume') : t('Pause')}</button>
                  <button disabled={busy} className="text-red-600 hover:underline" onClick={() => setEnding(g.id)}>{t('End access')}</button>
                </span>
              )}
            </div>
            {ending === g.id && (
              <div role="alertdialog" aria-label={t('End {email}’s access?', { email: names[g.id] ?? g.delegate_email })} className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-red-900">
                <p className="font-medium">{t('End {email}’s access?', { email: names[g.id] ?? g.delegate_email })}</p>
                <p className="mt-1">{t('They will no longer open these records. What they already read cannot be taken back. The records get a new key, so your other devices will ask you to sign in again.')}</p>
                <span className="mt-2 flex gap-4">
                  <button disabled={busy} className="font-medium text-red-700 hover:underline" onClick={() => void run(async () => { await session.revoke(g.id); await device.reloadKeys(); setEnding(null); }, t('Could not end this'))}>{t('End access')}</button>
                  <button disabled={busy} className="text-gray-600 hover:underline" onClick={() => setEnding(null)}>{t('Cancel')}</button>
                </span>
              </div>
            )}
          </li>
        ))}
        {waiting.map(i => (
          <li key={i.id} className="py-1.5 flex items-center justify-between gap-2">
            <span className="text-gray-500">{names[i.id] ? t('An invitation for {name} is waiting, until {when}', { name: names[i.id], when: format.date(i.expires_at) }) : t('An invitation is waiting, until {when}', { when: format.date(i.expires_at) })}</span>
            <button disabled={busy} className="text-red-600 hover:underline" onClick={() => void run(() => session.cancelInvite(i.id), t('Could not cancel this'))}>{t('Cancel')}</button>
          </li>
        ))}
      </ul>
      {error && <Notice kind="error">{error}</Notice>}
      {code ? (
        <div className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
          <h4 className="font-medium text-gray-900">{code.role === 'viewer' ? t('An invitation for {guest} to read {name}’s records', { guest: code.guest, name: label }) : code.role === 'guardian' ? t('An invitation for {guest} to read and change {name}’s records', { guest: code.guest, name: label }) : t('An invitation for {guest} to keep their own records', { guest: code.guest })}</h4>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {canShare() && <button type="button" className={buttonClass.replace('w-full', '')} onClick={() => void shareLink({ url: link, title: 'Spine' })}>{t('Send the link')}</button>}
            <button type="button" className={canShare() ? outlinedButtonClass : buttonClass.replace('w-full', '')} onClick={() => void copyLink(link).then(ok => setCopied(ok))}>{copied ? t('Copied') : t('Copy the link')}</button>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-brand-700">{t('Or read them a code')}</summary>
            <p className="mt-2 font-mono text-lg tracking-wide text-gray-900" data-testid="invite-code">{showInviteCode(code.code)}</p>
          </details>
          <p className="mt-3 text-gray-700">{t('It works once, until {when}. {guest} will read you a short code back; you compare it here, and that is when they get in.', { when: format.date(code.expiresAt), guest: code.guest })}</p>
          <p className="mt-1 text-xs text-gray-500">{t('The link is not shown again once you leave this page.')}</p>
          <button className="mt-3 text-brand-600 hover:underline" onClick={() => { setCode(null); setInviting(false); setGuest(''); setCopied(false); }}>{t('Done')}</button>
        </div>
      ) : !inviting ? (
        <button className="mt-2 text-brand-600 hover:underline" onClick={() => setInviting(true)}>{t('Let someone in')}</button>
      ) : (
        <form className="mt-3" onSubmit={e => { e.preventDefault(); if (!guest.trim()) return; void run(async () => {
          // The names go in the invitation, sealed under its code: whose records, the name this account goes by (its own person's), and theirs.
          const mine = await session.loadProfiles();
          const own = mine.find(p => p.self) ?? mine[0];
          const named = (n?: string) => realName(n) || null;
          const made = await session.invite(profileId, role, { person: named(name) ?? '', owner: named(own?.name), guest: guest.trim() });
          setCode({ ...made, guest: guest.trim(), role });
        }, t('Could not make a code')); }}>
          <Field label={t('Their name')} hint={t('As you call them. They see it in the invitation.')} value={guest} maxLength={60} onChange={e => setGuest(e.target.value)} autoFocus />
          <fieldset className="mb-3">
            <legend className="mb-1 text-gray-700">{t('They may')}</legend>
            {([['viewer', t('Read the records')], ['guardian', t('Read and change them')], ...(ownAccount ? [['self', t('Keep them as their own: these are their records')]] : [])] as Array<[DelegationRole, string]>).map(([value, text]) => (
              <label key={value} className="flex items-start gap-2 py-1 text-gray-800">
                <input type="radio" name={`role-${profileId}`} value={value} checked={role === value} onChange={() => setRole(value)} className="mt-1" />{text}
              </label>
            ))}
            {!ownAccount && <p className="mt-1 text-xs text-gray-500">{t('A child can have an account of their own from sixteen, with a guardian’s consent.')}</p>}
          </fieldset>
          <button type="submit" disabled={busy || !guest.trim()} className={buttonClass.replace('w-full', '')}>{t('Make the invitation')}</button>
          <button type="button" className="ml-3 text-gray-500 hover:underline" onClick={() => { setInviting(false); setGuest(''); }}>{t('Cancel')}</button>
        </form>
      )}
    </div>
  );
}
