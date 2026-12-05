import { useEffect, useState } from 'react';
import { visitorCode } from 'spine-core/share-code';
import { sodium, toB64 } from '../crypto/sodium';
import { Link } from 'react-router-dom';
import { device } from '../core/client';
import { joinedFrom, keeperOf, openPerson, personLabel, useProfiles } from '../profiles';
import { YouMark } from '../components/YouMark';
import SelfQuestion from '../components/SelfQuestion';
import { planNeed, planRefusal, requestUpgrade } from '../billing';
import { api, type FamilyView } from '../api';
import { buttonClass, Field, inputClass, Notice, secondaryButtonClass } from '../components/AuthCard';
import { DateInput } from '../components/DateInput';
import { VaultSession, type Delegations } from '../crypto/vault-client';
import { vaultState } from '../crypto/vault-state';
import { readInviteCode, type InviteNote } from '../crypto/delegation';
import { invitationText, inviterName } from '../invitation-text';
import { pendingInvite, forgetInvite, rememberJoined, recentlyJoined } from '../invite';
import { ageOn, isAdult, parseBorn } from 'spine-core/family';
import { useI18n } from '../i18n';
import type { DelegationRole } from 'spine-core/store/types';
import { useFormat } from '../format';

/**
 * The people whose records this account keeps (FR-PRF-01): a child, a parent, oneself, and those someone else lets it open. Each has records,
 * search, shares and an emergency card of their own, and a key of their own. The list says for each who else can open them; a person's own
 * page (`Person.tsx`) holds the rest: opening, letting someone in, the name, deleting, leaving and taking over.
 */
export default function Profiles() {
  const { t, tn } = useI18n();
  const format = useFormat();
  const ageLine = (born?: string) => { const age = ageOn(born); return age === null ? t('child') : tn(age, 'child, {n} year old', 'child, {n} years old'); };
  const { people, refresh } = useProfiles(true);
  const [name, setName] = useState('');
  const [child, setChild] = useState(false);
  const [born, setBorn] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // An invitation followed from a link, or a code typed below: who it is from is looked up before anything is used.
  const [pending, setPending] = useState(pendingInvite() ?? '');
  const [invitation, setInvitation] = useState<{ ownerEmail: string; role: DelegationRole; expiresAt: string; names: InviteNote | null } | 'invalid' | null>(null);
  const [typed, setTyped] = useState('');
  const [joined, setJoined] = useState(recentlyJoined());
  // Invitations this account accepted whose owner has not yet confirmed the code its key makes: the code is read to them (SECURITY.md S-39).
  const [waitingFor, setWaitingFor] = useState<Array<{ owner: string; shown?: string; code: string; grantId: string; role: DelegationRole }>>([]);
  // Who else can open each of this account's own people, for the list's one line, and who is waiting for a code to be confirmed.
  const [access, setAccess] = useState<Delegations | null>(null);
  // Who was let in, by the name the invitation carried (opened with the key this account keeps for it).
  const [guestNames, setGuestNames] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  // A birth date missing or not a date is said under its field, and goes as the field changes.
  const [bornError, setBornError] = useState('');
  // How many people the plan keeps and how many it holds now (on a shared plan, over every account in it), where billing is on.
  const [plan, setPlan] = useState<FamilyView | null>(null);
  useEffect(() => { void api.family.get().then(setPlan).catch(() => undefined); }, [people?.profiles.length]);
  const [joining, setJoining] = useState(false);

  // The page's own session needs the people's keys to make an invitation. Who was let in, paused or let back in by someone else changes
  // nothing in this account's vault, so the device would not notice: the people are read afresh whenever this page opens.
  useEffect(() => {
    void vaultState.session()?.loadProfiles().catch(() => undefined);
    if (device.isOpen()) void device.reloadKeys().catch(() => undefined);
    const session = vaultState.session();
    if (!session) return;
    void (async () => {
      const mine = await visitorCode(toB64(await sodium(), session.unlocked.publicKey));
      const held = (await session.delegations()).received.filter(g => g.state === 'paused' && !!g.owner_pin && !g.delegate_pinned);
      setWaitingFor(held.map(g => ({ owner: g.owner_email, code: mine, grantId: g.id, role: g.role })));
    })().catch(() => undefined);
  }, []);

  useEffect(() => {
    const read = () => {
      const session = vaultState.session();
      void session?.delegations().then(async d => {
        setAccess(d);
        const named: Record<string, string> = {};
        for (const g of d.owned) { const n = await session.inviteNames(g); if (n?.guest) named[g.id] = n.guest; }
        setGuestNames(named);
      }).catch(() => undefined);
    };
    read();
    const timer = window.setInterval(read, 5000);
    return () => window.clearInterval(timer);
  }, []);

  // While an owner has not yet confirmed the code, the page asks now and then; once they have, the records open as they do for an invitation accepted at once.
  useEffect(() => {
    if (waitingFor.length === 0) return;
    const timer = window.setInterval(() => {
      void (async () => {
        const session = vaultState.session();
        if (!session) return;
        const received = (await session.delegations()).received;
        const started = waitingFor.filter(w => received.some(g => g.id === w.grantId && g.state === 'active'));
        if (started.length === 0) return;
        setWaitingFor(w => w.filter(x => !started.some(s => s.grantId === x.grantId)));
        for (const w of started) {
          rememberJoined(w.owner);
          await device.reloadKeys();
          await openPerson(`grant:${w.grantId}`, false, w.role === 'self');
          await refresh();
          setJoined(w.owner);
        }
      })().catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingFor]);

  // Who the invitation is from and what it allows, before the person decides. Looking changes nothing.
  useEffect(() => {
    if (!pending) { setInvitation(null); return; }
    let live = true;
    void (async () => {
      const read = await readInviteCode(pending);
      const session = vaultState.session();
      if (!read.ok || !session) { if (live) setInvitation('invalid'); return; }
      try { const seen = await session.previewInvite(read.code); if (live) setInvitation(seen); } catch { if (live) setInvitation('invalid'); }
    })();
    return () => { live = false; };
  }, [pending]);

  // A code typed wrong is said under its field; only one the server does not know (used, cancelled, run out) is said as the invitation.
  const [typedWrong, setTypedWrong] = useState(false);
  const lookUp = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    void readInviteCode(typed.trim()).then(read => {
      if (!read.ok) { setTypedWrong(true); return; }
      setTypedWrong(false);
      setPending(typed.trim());
      setTyped('');
      setJoining(false);
    });
  };

  const decline = () => { forgetInvite(); setPending(''); };

  const accept = async () => {
    setError(''); setBusy(true);
    try {
      const read = await readInviteCode(pending);
      const session = vaultState.session();
      if (!read.ok || !session) { setError(t('That code is not right. Check it and try again.')); return; }
      const accepted = await session.accept(read.code);
      forgetInvite();
      setPending('');
      if (accepted.waiting) {
        // The owner confirms the code this account's key makes before the access starts: nothing to open yet.
        setWaitingFor(w => [...w, { owner: accepted.ownerEmail, shown: inviterName(invitation && invitation !== 'invalid' ? invitation.names?.owner : null, accepted.ownerEmail, accepted.ownerEmail), code: accepted.code, grantId: accepted.grantId, role: accepted.role }]);
        await refresh();
        return;
      }
      rememberJoined(accepted.ownerEmail); // before the keys are reloaded: the page is drawn again then, and starts from this
      await device.reloadKeys();
      // Someone joining their own records does not need the empty ones the account started with: those go as the records open.
      await openPerson(`grant:${accepted.grantId}`, false, accepted.role === 'self');
      await refresh();
      setJoined(accepted.ownerEmail);
    } catch (err) {
      const status = (err as { status?: number }).status;
      setError(status === 404 ? t('That code is not valid, or it has been used or has expired.') : t('Could not use this code'));
    } finally { setBusy(false); }
  };

  // At eighteen the records are the person's own: they take them into their own vault under a new key, and the guardians' access waits for their choice.
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (child && !parseBorn(born)) { setBornError(t('A child’s records need a birth date, written year-month-day.')); return; }
    setError(''); setBusy(true);
    try {
      await device.createProfile(name, child ? { born } : undefined);
      setName(''); setBorn(''); setChild(false); setAdding(false);
      await refresh();
    } catch (err) {
      const plan = planRefusal(err);
      setError(plan ? t(plan) : t('Could not add this person'));
      // What the plan does not give is offered at once, with the plan that gives it and what it costs now.
      const need = planNeed(err);
      if (need) requestUpgrade({ need });
    } finally { setBusy(false); }
  };

  if (!people) return <p className="text-gray-500">{t('Loading…')}</p>;
  const room = plan?.enabled ? plan.profiles : null;
  const current = people.profiles.find(p => p.id === people.current);
  const grantsOf = (id: string) => (access?.owned ?? []).filter(g => g.profile_id === id && g.state !== 'revoked');
  // Someone accepted an invitation and waits for the owner to compare codes: said at the top, leading to that person's page.
  const confirming = (access?.owned ?? []).filter(g => VaultSession.needsConfirmation(g));
  const who = (id: string) => {
    // A paused access opens nothing, and one waiting for its code has not started: neither is someone who can open them.
    const grants = grantsOf(id).filter(g => g.state === 'active');
    if (grants.length === 0) return t('Only you can open these');
    const first = guestNames[grants[0].id] ?? grants[0].delegate_email;
    return grants.length === 1
      ? (grants[0].role === 'viewer' ? t('{who} can also read these', { who: first }) : t('{who} can also open these', { who: first }))
      : tn(grants.length - 1, '{who} and {n} more can also open these', '{who} and {n} more can also open these', { who: first });
  };

  return (
    <div className="max-w-md mx-auto">
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900 mb-1">{t('People')}</h1>
      <p className="text-sm text-gray-500 mb-6">{t('Each person’s records are kept apart from the others’.')}</p>
      <SelfQuestion people={people?.profiles ?? null} done={() => void refresh()} />

      {pending && (
        <section id="invitations" className="bg-white border border-brand-200 rounded-lg p-5 mb-6">
          <h2 className="font-medium text-gray-900 mb-2">{t('Pending invitation')}</h2>
          {invitation === null && <p className="text-sm text-gray-500">{t('Loading…')}</p>}
          {invitation === 'invalid' && (
            <>
              <p className="text-sm text-gray-700">{t('This invitation cannot be used: it was already used or cancelled, or it has expired. Ask for a new one.')}</p>
              <button className="mt-3 text-sm text-gray-500 hover:underline" onClick={decline}>{t('Dismiss')}</button>
            </>
          )}
          {invitation && invitation !== 'invalid' && (
            <>
              <p className="text-sm text-gray-700">{invitationText(t, invitation.role, inviterName(invitation.names?.owner, invitation.ownerEmail, t('Someone')), invitation.names?.person ?? '', !!invitation.names?.person && invitation.names.person === invitation.names.owner)}</p>
              <p className="mt-1 text-xs text-gray-500">{t('It can be used until {when}.', { when: format.date(invitation.expiresAt) })}</p>
              <div className="mt-3 flex items-center gap-4">
                <button disabled={busy} onClick={() => void accept()} className="rounded bg-brand-600 px-4 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-50">{t('Accept')}</button>
                <button disabled={busy} onClick={decline} className="text-sm text-gray-500 hover:underline">{t('Decline')}</button>
              </div>
            </>
          )}
        </section>
      )}
      {waitingFor.map((w, i) => (
        <section key={`${w.owner}-${i}`} className="mb-4 rounded-lg border border-gray-200 bg-white p-4" aria-live="polite">
          <p className="text-sm text-gray-800">{t('Read this code to {owner}. Your access starts when they confirm it is the same as the one on their screen.', { owner: w.shown ?? w.owner })}</p>
          <p className="mt-2 font-mono text-lg tracking-widest text-gray-900" data-testid="grant-own-code">{w.code}</p>
        </section>
      ))}
      {joined && current?.shared && <Notice kind="ok">{current.name === joined ? t('You are now in the records {owner} shared with you. Switch between people from the menu at the top of the page.', { owner: joinedFrom(joined, current.shared) }) : t('You are now in {name}’s records, shared by {owner}. Switch between people from the menu at the top of the page.', { name: current.name, owner: joinedFrom(joined, current.shared) })}</Notice>}

      {confirming.map(g => {
        const person = people.profiles.find(x => x.id === g.profile_id);
        return (
          <section key={g.id} className="mb-4 rounded-lg border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900" aria-live="polite">
            <p>{t('{who} is waiting for you to compare a code, to open {name}’s records.', { who: guestNames[g.id] ?? g.delegate_email, name: person ? personLabel(person.name, t) : '' })}</p>
            <Link to={`/people/${encodeURIComponent(g.profile_id)}`} className="mt-2 inline-block font-medium text-brand-700 underline">{t('Compare the codes')}</Link>
          </section>
        );
      })}

      <ul className="bg-white border border-gray-200 rounded-lg divide-y divide-gray-100">
        {people.profiles.map(p => (
          <li key={p.id}>
            <Link to={`/people/${encodeURIComponent(p.id)}`} className="flex items-center justify-between gap-3 p-4 hover:bg-gray-50">
              <span className="min-w-0">
                <span className="text-gray-900">
                  {personLabel(p.name, t)}{p.self && <YouMark />}{p.kind === 'child' && p.shared?.role !== 'self' && <span className="ml-2 text-xs text-gray-500 whitespace-nowrap">{ageLine(p.born)}</span>}
                  {p.id === people.current && <span className="ml-2 text-xs text-green-700 whitespace-nowrap">{t('Open now')}</span>}
                </span>
                <span className="block text-sm text-gray-500 break-words">
                  {p.shared
                    ? (p.shared.role === 'self' ? t('Your own records, kept by {owner}', { owner: keeperOf(p.shared) })
                      : p.shared.role === 'guardian' ? t('Kept by {owner}, you can change them', { owner: keeperOf(p.shared) }) : t('Kept by {owner}, you can read them', { owner: keeperOf(p.shared) }))
                    : p.kind === 'child' && isAdult(p.born) ? t('Old enough to keep these themselves') : who(p.id)}
                </span>
              </span>
              <span aria-hidden className="shrink-0 text-gray-500">›</span>
            </Link>
          </li>
        ))}
      </ul>
      {error && <Notice kind="error">{error}</Notice>}

      {adding ? (
        <form onSubmit={e => void add(e)} className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
          <h2 className="font-medium text-gray-900 mb-3">{t('Add a person')}</h2>
          <Field label={t('Name')} value={name} maxLength={60} onChange={e => setName(e.target.value)} autoFocus />
          <label className="flex items-center gap-2 text-sm text-gray-700 mb-3"><input type="checkbox" checked={child} onChange={e => setChild(e.target.checked)} />{t('This is a child I look after')}</label>
          {child && (
            <label className="block text-sm text-gray-700 mb-3">{t('Born (year-month-day)')}
              <DateInput className={inputClass} value={born} onChange={v => { setBorn(v); setBornError(''); }} placeholder="YYYY-MM-DD" min="1900-01-01" max={new Date().toISOString().slice(0, 10)} />
              {bornError && <span role="alert" className="mt-1 block text-sm text-red-600">{bornError}</span>}
            </label>
          )}
          <p className="text-xs text-gray-500 mb-3">{t('Their records start empty. The name is kept with them, sealed like everything else.')}</p>
          <button type="submit" disabled={busy || !name.trim()} className={buttonClass}>{t('Add')}</button>
          <button type="button" className="ml-3 text-sm text-gray-500 hover:underline" onClick={() => setAdding(false)}>{t('Cancel')}</button>
        </form>
      ) : room && room.used >= room.limit ? (
        <div className="mt-6">
          <Notice kind="notice">
            {plan?.enabled && plan.role === 'member'
              ? t('Your plan keeps records for {limit} people, and {used} are in it. To add someone, remove a person here, or ask {organizer}, who pays for it.', { limit: room.limit, used: room.used, organizer: plan.organizer_email })
              : plan?.enabled && plan.role === 'organizer'
                ? t('Your plan keeps records for {limit} people, and {used} are in it, over every account that shares it. To add someone, remove a person here or ask one of them to.', { limit: room.limit, used: room.used })
                : t('Your plan keeps records for {limit} people, and {used} are in it. To add someone, remove a person here, or choose a plan that keeps more.', { limit: room.limit, used: room.used })}
            {plan?.enabled && plan.role === 'none' && <> <button type="button" className="underline" onClick={() => requestUpgrade({ need: 'people' })}>{t('See the plans')}</button></>}
          </Notice>
        </div>
      ) : (
        <>
          {/* The one filled button of the screen is Accept while an invitation waits, and See the invitation while a code is typed. */}
          <button type="button" onClick={() => setAdding(true)} className={`${pending || joining ? secondaryButtonClass : buttonClass} mt-6`}>{t('Add a person')}</button>
          {/* Not for an account whose only people are kept by others: "0 of 6" beside a listed person reads as wrong. */}
          {room && room.limit > 1 && room.used > 0 && <p className="mt-2 text-sm text-gray-500">{t('{used} of {limit} people in your plan', { used: room.used, limit: room.limit })}</p>}
        </>
      )}

      {joining ? (
        <form onSubmit={lookUp} className="bg-white border border-gray-200 rounded-lg p-5 mt-6">
          <h2 className="font-medium text-gray-900 mb-1">{t('Join with a code')}</h2>
          <p className="text-sm text-gray-500 mb-3">{t('Someone who looks after a person can give you a code instead of a link. Type it here to see the invitation.')}</p>
          <input className={inputClass} value={typed} onChange={e => { setTyped(e.target.value); setTypedWrong(false); }} placeholder={t('The code')} aria-label={t('The code')} autoComplete="off" aria-invalid={typedWrong || undefined} autoFocus />
          {typedWrong && <p role="alert" className="-mt-2 mb-3 text-sm text-red-600">{t('The code is not right. Check each character.')}</p>}
          <button type="submit" disabled={!typed.trim()} className={buttonClass}>{t('See the invitation')}</button>
        </form>
      ) : <p className="mt-6 text-sm"><button type="button" onClick={() => setJoining(true)} className="text-brand-600 hover:underline">{t('Have a code from someone?')}</button></p>}
    </div>
  );
}
