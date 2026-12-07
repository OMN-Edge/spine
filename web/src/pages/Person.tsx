import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { device, UnsavedChangesError } from '../core/client';
import { takeCardOver } from '../card-takeover';
import { changeProfile, keeperOf, LastPersonError, openPerson, personLabel, removePerson, SelfPersonError, useProfiles } from '../profiles';
import { askForPassword } from '../reauth';
import { inputClass, Notice } from '../components/AuthCard';
import { action, buttonClass } from '../components/buttons';
import { DateInput } from '../components/DateInput';
import ProfileAccess from '../components/ProfileAccess';
import { YouMark } from '../components/YouMark';
import { vaultState } from '../crypto/vault-state';
import { recentlyTookOver, rememberTookOver, whereGone } from '../invite';
import { ageOn, isAdult, parseBorn } from 'spine-core/family';
import { useI18n } from '../i18n';
import { OWN_DEFAULT_NAME, realName } from '../own-name';
import { Loading } from '../components/ui';

/**
 * One person's page, opened from the list of people (`/people/:id`): opening their records, who else can open them and letting someone in,
 * their name and birth date, and deleting them; for records someone else keeps, what this account may do with them, leaving, and at
 * eighteen taking them over. A mail, the invitation's screens and the strip that someone is waiting land here.
 */
export default function Person() {
  const { t, tn } = useI18n();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const { people, refresh } = useProfiles(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [editing, setEditing] = useState<{ name: string; born: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [taking, setTaking] = useState(false);
  const [tookOver] = useState(recentlyTookOver());

  if (!people) return <Loading className="text-gray-500" />;
  const p = people.profiles.find(x => x.id === id);
  // Gone from this account (taken over, access ended, deleted elsewhere): the list, where the strip at the top says why, or the records just taken over.
  if (!p) return <Navigate to={whereGone(id, people.profiles.map(x => x.id))} replace />;
  const label = personLabel(p.name, t);
  const age = ageOn(p.born);
  const ownCount = people.profiles.filter(x => !x.shared).length;

  const open = async (force = false) => {
    setError(''); setBusy(true);
    try { await openPerson(p.id, force); setUnsaved(false); navigate('/'); } catch (err) {
      if (err instanceof UnsavedChangesError) setUnsaved(true); else setError(t('Could not open these records'));
    } finally { setBusy(false); }
  };

  // Who a person is can be corrected: the name, and a child's birth date. The record is sealed again; the list is read again.
  const saveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !editing.name.trim()) return;
    if (p.kind === 'child' && !parseBorn(editing.born)) { setError(t('A child’s records need a birth date, written year-month-day.')); return; }
    // An adult's is optional, and the emergency card and a share start from it: written, it is a date.
    if (p.kind !== 'child' && editing.born.trim() && !parseBorn(editing.born)) { setError(t('The birth date is written year-month-day.')); return; }
    setError(''); setBusy(true);
    try {
      if (!vaultState.session()) { setError(t('Open your records first.')); return; }
      await changeProfile(p.id, { name: editing.name.trim().slice(0, 60), born: editing.born.trim() });
      await refresh();
      setEditing(null);
    } catch { setError(t('Could not save this change')); } finally { setBusy(false); }
  };

  /** The password, if it has not been typed lately: asked for before anything is erased, as the erase of the account does. */
  const typedLately = async (): Promise<boolean> => {
    try { const { fresh } = await api.auth.reauthStatus(); return fresh || (await askForPassword()); } catch { return false; }
  };

  const erase = async () => {
    setError('');
    if (!(await typedLately())) return;
    setBusy(true);
    try { await removePerson(p.id); await refresh(); navigate('/profiles'); } catch (err) {
      setError(err instanceof UnsavedChangesError ? t('Some of the latest changes are not saved yet.') : err instanceof SelfPersonError ? t('This is you: your own person can be renamed, not deleted.') : err instanceof LastPersonError ? t('The only person this account keeps cannot be deleted. To start over, erase the records on the Account page.') : t('Could not delete these records. Try again.'));
    } finally { setBusy(false); }
  };

  const leave = async () => {
    setError(''); setBusy(true);
    try { await vaultState.session()?.leave(p.id.replace(/^grant:/, '')); await device.reloadKeys(); await refresh(); navigate('/profiles'); } catch { setError(t('Could not leave')); } finally { setBusy(false); }
  };

  const takeOver = async () => {
    setError(''); setBusy(true);
    try {
      const session = vaultState.session();
      if (!session) { setError(t('Open your records first.')); return; }
      const grantId = p.id.replace(/^grant:/, '');
      const entry = (await session.openReceived((await session.delegations()).received)).find(e => e.grant.id === grantId);
      if (!entry) { setError(t('Could not take over these records')); return; }
      // The records open on this device are the ones being moved: leave them first, on one of this account's own.
      const own = people.profiles.find(x => !x.shared);
      if (people.current === p.id && own) await openPerson(own.id);
      await session.promote(entry);
      rememberTookOver(entry.grant.profile_id); // before the records open: the page is drawn anew then, and starts from this
      await device.reloadKeys();
      await openPerson(entry.grant.profile_id);
      // A card the old owner's account published for this person becomes this account's, so its printed code is theirs to replace or turn off.
      // A failure is remembered, and the card's page asks again and says so until the card has moved (`card-takeover.ts`).
      await takeCardOver(entry.grant.profile_id, { takeOver: () => api.emergency.takeOver() });
      await refresh();
      navigate(`/people/${encodeURIComponent(entry.grant.profile_id)}`);
    } catch (err) {
      setError(err instanceof UnsavedChangesError ? t('Some of the latest changes are not saved yet.') : t('Could not take over these records'));
    } finally { setBusy(false); }
  };

  const outlined = 'rounded border border-brand-600 px-4 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50 disabled:opacity-50';

  return (
    <div className="max-w-md mx-auto">
      <p className="mb-4 text-sm"><Link to="/profiles" className="text-brand-600 hover:underline">← {t('People')}</Link></p>
      <h1 className="font-display text-[1.75rem] leading-tight font-normal text-gray-900">{label}{p.self && <YouMark />}</h1>
      <p className="mt-1 text-sm text-gray-500">
        {p.shared
          ? (p.shared.role === 'self'
            ? t('Your own records, kept by {owner}', { owner: keeperOf(p.shared) })
            : p.shared.role === 'guardian' ? t('Kept by {owner}, you can change them', { owner: keeperOf(p.shared) }) : t('Kept by {owner}, you can read them', { owner: keeperOf(p.shared) }))
          : p.kind === 'child' ? (age === null ? t('child') : tn(age, 'child, {n} year old', 'child, {n} years old')) : null}
      </p>

      {tookOver && !p.shared && <Notice kind="ok">{t('These records are yours now. The person who kept them before is paused until you let them back in, and anyone else who looked after them has to be invited again by you.')}</Notice>}
      <div className="mt-5">
        {p.id === people.current
          ? <p className="text-sm text-green-700">{t('Open now')}</p>
          : <button type="button" disabled={busy} onClick={() => void open()} className={outlined}>{p.self ? t('Open your records') : t('Open {name}’s records', { name: label })}</button>}
      </div>
      {unsaved && (
        <Notice kind="error">
          {t('Some of the latest changes are not saved yet. If you open someone else’s records now, they will be lost.')}{' '}
          <button className="underline" onClick={() => void open(true)}>{t('Open anyway')}</button>
        </Notice>
      )}

      {p.shared?.role === 'self' && isAdult(p.born) && (
        <section className="mt-6 rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-900">
          <p className="font-medium">{t('You are 18: these records can be yours.')}</p>
          <p className="mt-1">{t('Taking them over moves them into your own account, under a new key of your own. {owner} keeps that key but is paused, and reads nothing, until you let them back in, and anyone else who looked after you has to be invited again. This cannot be undone.', { owner: keeperOf(p.shared) })}</p>
          {taking
            ? <span className="mt-3 flex flex-wrap items-center gap-4">
                <button disabled={busy} className={action({ size: 'sm' })} onClick={() => void takeOver()}>{t('Yes, they are mine now')}</button>
                <button disabled={busy} className="hover:underline" onClick={() => setTaking(false)}>{t('Not now')}</button>
              </span>
            : <button className={`mt-3 ${outlined}`} onClick={() => setTaking(true)}>{t('Take over my records')}</button>}
        </section>
      )}
      {!p.shared && p.kind === 'child' && isAdult(p.born) && <p className="mt-6 rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-800">{t('{name} is now 18, and these records should be theirs. Let them in as themselves, below.', { name: p.name })}</p>}

      {!p.shared && (
        <section className="mt-6 bg-white border border-gray-200 rounded-lg p-4">
          <ProfileAccess person={p} />
        </section>
      )}

      {!p.shared && (
        <section className="mt-6 bg-white border border-gray-200 rounded-lg p-4 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-medium text-gray-800">{t('Name and birth date')}</h2>
              <p className="mt-1 text-gray-600">{label}{p.born ? ` · ${p.born}` : ''}</p>
            </div>
            {!editing && <button type="button" className="text-brand-600 hover:underline" onClick={() => setEditing({ name: realName(p.name), born: p.born ?? '' })}>{t('Change')}</button>}
          </div>
          {editing && (
            <form onSubmit={e => void saveEdit(e)} className="mt-3 space-y-2">
              <label className="block text-sm text-gray-700">{t('Name')}
                <input className={inputClass} value={editing.name} maxLength={60} placeholder={p.name === OWN_DEFAULT_NAME ? t('Your name') : undefined} onChange={e => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <label className="block text-sm text-gray-700">{p.kind === 'child' ? t('Born (year-month-day)') : t('Born (year-month-day), optional')}
                <DateInput className={inputClass} value={editing.born} onChange={born => setEditing({ ...editing, born })} placeholder={p.kind === 'child' ? t('Born (year-month-day)') : t('Born (year-month-day), optional')} min="1900-01-01" max={new Date().toISOString().slice(0, 10)} />
              </label>
              <button type="submit" disabled={busy} className={buttonClass}>{t('Save')}</button>
              <button type="button" className="ml-3 text-sm text-gray-500 hover:underline" onClick={() => setEditing(null)}>{t('Cancel')}</button>
            </form>
          )}
        </section>
      )}

      {error && <Notice kind="error">{error}</Notice>}

      {p.shared && (
        <section className="mt-8 text-sm">
          {leaving ? (
            <div role="alertdialog" aria-label={t('Leave these records?')} className="rounded-lg bg-red-50 px-3 py-2 text-red-900">
              <p>{t('Leave these records? You will not be able to open them until {owner} invites you again.', { owner: keeperOf(p.shared) })}</p>
              <span className="mt-2 flex gap-4">
                <button disabled={busy} onClick={() => void leave()} className="font-medium text-red-700 hover:underline">{t('Yes, leave')}</button>
                <button disabled={busy} onClick={() => setLeaving(false)} className="text-gray-600 hover:underline">{t('Cancel')}</button>
              </span>
            </div>
          ) : <button disabled={busy} onClick={() => setLeaving(true)} className="text-red-600 hover:underline">{t('Leave these records')}</button>}
        </section>
      )}

      {!p.shared && ownCount > 1 && (
        <section className="mt-8 text-sm">
          {removing !== null ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-900">
              <p className="font-medium">{t('Delete {name} for good?', { name: label })}</p>
              <p className="mt-1">{t('Everything kept for them is erased: the documents, files and notes, their share links and emergency card, and the access of anyone you let in. This cannot be undone. Export their records first if you want a copy.')}</p>
              <label className="mt-2 block">{t('Type {name} to confirm', { name: label })}
                <input className={inputClass} value={removing} autoComplete="off" onChange={e => setRemoving(e.target.value)} />
              </label>
              <button type="button" disabled={busy || removing.trim().toLowerCase() !== label.toLowerCase()} onClick={() => void erase()} className={`${action({ kind: 'danger' })} mt-2`}>{busy ? t('Deleting…') : t('Delete for good')}</button>
              <button type="button" disabled={busy} className="ml-3 text-gray-700 hover:underline" onClick={() => setRemoving(null)}>{t('Cancel')}</button>
            </div>
          ) : p.self
            ? <p className="text-gray-500">{t('This is you. Your name is shown to the people you invite and share a plan with; your own person is renamed, not deleted.')}</p>
            : <button type="button" className="text-red-600 hover:underline" onClick={() => setRemoving('')}>{t('Delete {name}’s records', { name: label })}</button>}
        </section>
      )}
    </div>
  );
}
