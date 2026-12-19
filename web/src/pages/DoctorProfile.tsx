import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, type PatientConnection, type PublicPractice } from '../api';
import { useAuth } from '../auth';
import { doctorName, handOver, keyPrintFromAddress, keyForConnection, LinkLeftLive } from '../practice';
import { practiceKeyCode, practiceKeyPrint, sealLinkKeyFor, sealPracticeMessage } from '../crypto/practice';
import { vaultState } from '../crypto/vault-state';
import { useI18n } from '../i18n';
import AssistantTick from '../components/practice/AssistantTick';
import { action } from '../components/buttons';
import { Loading } from '../components/ui';
import { PublicPage, usePublicOptions } from '../components/PublicPage';
import { ProfileCard } from './Practice';

/**
 * A doctor's practice profile at `/dr/<slug>` (SECURITY.md M-60): public, written by the doctor to be read before connecting, with their register
 * entry as they stated it and a link to look it up. The code on a doctor's sign opens it with the whole fingerprint of their key after the `#` (`#k=`),
 * which this page compares with the key the server hands out before anything is connected.
 */
function useProfile(slug: string | undefined) {
  const [practice, setPractice] = useState<PublicPractice | null | undefined>(undefined);
  const [code, setCode] = useState('');
  // Undefined until the key's fingerprint is worked out (sodium's first load), '' for a practice with no key.
  const [print, setPrint] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!slug) return;
    void api.practice.profile(slug).then(async r => {
      setPractice(r.practice);
      if (r.practice.public_key) { setCode(await practiceKeyCode(r.practice.public_key)); setPrint(await practiceKeyPrint(r.practice.public_key)); } else setPrint('');
    }).catch(() => { setPractice(null); setPrint(''); });
  }, [slug]);
  return { practice, code, print };
}

/**
 * What the scanned code said of the key, against the key the server gives: none to compare, the same, or not (the whole fingerprint is compared);
 * `pending` while the fingerprint of the server's key is still worked out (`print` undefined), when nothing may be connected yet.
 */
export function keyCheck(hash: string, print: string | undefined): 'none' | 'pending' | 'same' | 'different' {
  const scanned = keyPrintFromAddress(hash);
  if (!scanned) return 'none';
  if (print === undefined) return 'pending';
  if (!print) return 'none';
  return scanned === print ? 'same' : 'different';
}

export default function DoctorProfile() {
  const { t } = useI18n();
  const { slug } = useParams();
  const location = useLocation();
  const { authenticated } = useAuth();
  const options = usePublicOptions();
  const { practice, code, print } = useProfile(slug);
  const check = keyCheck(location.hash, print);
  return (
    <PublicPage options={options}>
      <div className="mx-auto max-w-xl px-4 py-10 sm:px-6">
        {practice === undefined ? <Loading /> : practice === null ? (
          <>
            <h1 className="font-display text-3xl text-ink">{t('No practice at this address')}</h1>
            <p className="mt-3 text-ink/80">{t('It may have closed, or the address was copied wrong.')}</p>
          </>
        ) : (
          <ProfileCard practice={practice}>
            {check === 'different' ? (
              <p role="alert" className="mt-5 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{t('The key code on the sign you scanned is not this practice’s. Do not connect; tell the doctor.')}</p>
            ) : (
              <>
                <Link to={`/dr/${slug}/connect${location.hash}`} className={`mt-6 flex justify-center ${action({ size: 'lg', full: true })}`}>
                  {authenticated ? t('Connect with {name}', { name: doctorName(practice) }) : t('Sign in to connect')}
                </Link>
                <p className="mt-2 text-center text-xs text-gray-500">{t('You choose what they see. Not for emergencies: call 112.')}</p>
                {check === 'same' && <p className="mt-2 text-center text-xs text-green-700">{t('The key code matches the sign: {code}.', { code })}</p>}
              </>
            )}
          </ProfileCard>
        )}
        {!authenticated && practice && <p className="mt-4 text-center text-sm text-ink/70">{t('No account yet?')} <Link to="/register" className="underline">{t('Start with three months free')}</Link></p>}
      </div>
    </PublicPage>
  );
}

type Choice = 'nothing' | 'visit' | 'more';

/** Connecting, signed in and with the records open: what the doctor may see, chosen before anything is sent. */
export function ConnectWithDoctor() {
  const { t } = useI18n();
  const { slug } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { practice, print } = useProfile(slug);
  const [choice, setChoice] = useState<Choice>('visit');
  const [questions, setQuestions] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The whole fingerprint the address carries, against the whole fingerprint of the key: the eight-character code is only what a person reads aloud.
  const check = keyCheck(location.hash, print);
  if (practice === undefined) return <div className="mx-auto max-w-md px-4 py-6"><Loading /></div>;
  if (practice === null) return <div className="mx-auto max-w-md px-4 py-6"><p className="text-gray-700">{t('No practice at this address')}</p></div>;
  const name = doctorName(practice);

  const connect = async () => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked || !slug || check === 'pending' || check === 'different') return;
    setBusy(true);
    setError('');
    try {
      const { connection } = await api.connections.connect(slug, keyPrintFromAddress(location.hash) ? 'code' : 'profile');
      const trusted = await keyForConnection(connection.id, connection.pin, practice.public_key);
      if (!trusted || trusted.key === null) { setError(t('The key Spine gives for {name} is not the one this account kept. Nothing was shared.', { name })); return; }
      if (choice === 'visit') {
        // Connected by now: a visit that was not shared says so, not "You were not connected".
        try { await shareTheVisit(connection, trusted.key, name, t('Today’s visit: everything, for 2 hours.'), unlocked, questions); } catch (err) {
          setError(err instanceof LinkLeftLive ? t('It was not shared, but the link made for it is still open. End it from Share.') : t('You are connected with {name}, but today’s visit was not shared. Check your connection and try again.', { name }));
          return;
        }
      }
      navigate(`/?talk=${connection.id}${choice === 'more' ? '&share=1' : ''}`);
    } catch (err) {
      setError((err as { code?: string }).code === 'own' ? t('This is your own practice.') : (err as { code?: string }).code === 'ended_by_doctor' ? t('This doctor ended the connection with you.') : t('You were not connected. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const options: Array<{ id: Choice; title: string; text: string }> = [
    { id: 'nothing', title: t('Nothing for now'), text: t('You can write to each other, and share something later.') },
    { id: 'visit', title: t('Today’s visit'), text: t('Everything in these records, for 2 hours. It ends on its own.') },
    { id: 'more', title: t('Documents I choose'), text: t('You pick the documents and how long, up to 30 days.') },
  ];
  return (
    <div className="mx-auto max-w-md px-4 py-6">
      <h1 className="font-display text-3xl leading-tight text-gray-900">{t('Connect with {name}', { name })}</h1>
      {check === 'different' && <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{t('The key code on the sign you scanned is not this practice’s. Do not connect; tell the doctor.')}</p>}
      <div className="mt-4 rounded-lg border border-gray-200 bg-white p-4"><p className="font-medium text-gray-900">{practice.practises}</p>{practice.places[0] && <p className="text-sm text-gray-600">{practice.places[0]}</p>}<Link to={`/dr/${slug}`} className="text-sm text-brand-700 underline">{t('Profile')}</Link></div>
      <fieldset className="mt-5">
        <legend className="mb-2 font-medium text-gray-900">{t('What can they see?')}</legend>
        <div className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          {options.map(o => (
            <label key={o.id} className={`flex cursor-pointer gap-3 px-4 py-3 ${choice === o.id ? 'bg-brand-50' : ''}`}>
              <input type="radio" name="see" className="mt-1" checked={choice === o.id} onChange={() => setChoice(o.id)} />
              <span><span className="block font-medium text-gray-900">{o.title}</span><span className="block text-sm text-gray-600">{o.text}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      {choice === 'visit' && <AssistantTick name={name} checked={questions} onChange={setQuestions} />}
      <p className="mt-3 text-sm text-gray-600">{t('What they can see ends on its own. You can end it sooner, or disconnect, from the conversation. What they have already read may have been copied.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      <button type="button" disabled={busy || check === 'pending' || check === 'different'} onClick={() => void connect()} className={`mt-5 ${action({ size: 'lg', full: true })}`}>{t('Connect')}</button>
      <p className="mt-2 text-center text-xs text-gray-500">{t('Not for emergencies: call 112.')}</p>
    </div>
  );
}

/** Today's visit: everything in the open records, for two hours, addressed to the doctor alone and said in the conversation. */
async function shareTheVisit(connection: PatientConnection, doctorKey: Uint8Array, name: string, text: string, unlocked: NonNullable<ReturnType<typeof vaultState.session>>['unlocked'], questions: boolean) {
  const made = await api.share.create({ label: name, scope: 'all', expires_hours: 2, include_scans: true, require_approval: false, allow_chat: questions });
  await handOver(made.id, async () => {
    const key = new URL(made.url).hash.slice(1);
    if (!key) throw new Error('the new link carries no key');
    await api.connections.grant(made.id, connection.id, await sealLinkKeyFor(unlocked, doctorKey, key), made.expires_at);
    await api.connections.write(connection.id, await sealPracticeMessage(unlocked, doctorKey, { by: 'patient', kind: 'shared', text, ask: null, documents: 0, until: made.expires_at, visit: true }));
  });
}
