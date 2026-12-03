import { useState } from 'react';
import { useI18n } from '../i18n';
import { markSelf, personLabel, selfQuestion, type Person } from '../profiles';

/**
 * Asked once of an account from before the account holder's own person was marked: which of the people is you. The one picked is "Me" from then on (renamed, never
 * deleted) and its name is the account's. Someone who keeps only others' records (a parent who keeps a child's) adds themselves, as a person with no records yet.
 */
export function SelfQuestionView({ people, busy, onPick }: { people: Person[]; busy: boolean; onPick: (choice: { id: string } | { add: string }) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const own = people.filter(p => !p.shared);
  return (
    <section className="bg-white border border-gray-200 rounded-lg p-5 mb-6">
      <h2 className="font-medium text-gray-900 mb-1">{t('Which of these is you?')}</h2>
      <p className="text-sm text-gray-500 mb-3">{t('Your name is shown to the people you invite and share a plan with, in place of your email address. The others’ names stay in your records only.')}</p>
      <div className="flex flex-wrap gap-2 mb-3">
        {own.map(p => <button key={p.id} type="button" disabled={busy} onClick={() => onPick({ id: p.id })} className="rounded border border-gray-300 px-4 py-1.5 text-sm text-gray-700 hover:bg-gray-50">{personLabel(p.name, t)}</button>)}
      </div>
      <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (name.trim()) onPick({ add: name }); }}>
        <label className="text-sm text-gray-700" htmlFor="self-name">{t('Not on the list? Add yourself:')}</label>
        <input id="self-name" value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder={t('Your name')} className="rounded border border-gray-300 px-3 py-1.5 text-sm" />
        <button type="submit" disabled={busy || !name.trim()} className="text-sm text-brand-600 hover:underline disabled:opacity-50">{t('Add me')}</button>
      </form>
    </section>
  );
}

export default function SelfQuestion({ people, done }: { people: Person[] | null; done: () => void }) {
  const [busy, setBusy] = useState(false);
  if (selfQuestion(people) !== 'ask' || !people) return null;
  const pick = (choice: { id: string } | { add: string }) => { setBusy(true); void markSelf(choice).then(done).catch(() => undefined).finally(() => setBusy(false)); };
  return <SelfQuestionView people={people} busy={busy} onPick={pick} />;
}
