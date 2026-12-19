import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, type OwnPractice, type PracticePatient, type PracticeProfileFields, type PracticeRegisterBody, type RegisterEntry } from '../api';
import { doctorName, openAddressedLink, practiceAddress, practiceChanged, readShares, sharesOf, usePractice, type ShareChoice } from '../practice';
import { practiceKeyCode, practiceKeyPrint } from '../crypto/practice';
import { useI18n, msg } from '../i18n';
import { useFormat } from '../format';
import { action } from '../components/buttons';
import { Field, Notice } from '../components/AuthCard';
import { Loading } from '../components/ui';
import VertebraMark from '../components/VertebraMark';
import CardQr from '../components/CardQr';
import Thread from '../components/practice/Thread';
import CodeScreen from '../components/practice/CodeScreen';
import ChooseRecords from '../components/practice/ChooseRecords';
import EndConnection from '../components/practice/EndConnection';
import InviteLink from '../components/InviteLink';
import PickList from '../components/PickList';
import { ANSWERS, answersText, languageChoices, spokenText } from '../practice-words';

/**
 * A doctor's practice, beside their own records in the same account (docs/doctors.md, SECURITY.md M-60): opening one (who you are, your entry
 * in the college's register, your profile), the patients connected with it and what each shares now, the conversations, and the profile with
 * the sign for the desk. Every patient here came by their own move: the sign's code, the profile's address, or a yes to an ask.
 */
export default function Practice() {
  return (
    <Routes>
      <Route index element={<Home />} />
      <Route path="register" element={<RegisterPage />} />
      <Route path="profile" element={<ProfilePage />} />
      <Route path="sign" element={<Sign />} />
      <Route path="conversations" element={<Conversations />} />
      <Route path="conversations/:id" element={<Conversations />} />
    </Routes>
  );
}

const PAGE = 'mx-auto max-w-5xl px-4 py-6 sm:px-6';

/** The practice could not be read: said, with a way to ask again, and never the form that opens one (saving it would write over the profile). */
function NotRead() {
  const { t } = useI18n();
  return (
    <div className={PAGE}>
      <p role="alert" className="text-sm text-red-600">{t('Your practice could not be loaded. Check your connection.')}</p>
      <button type="button" onClick={practiceChanged} className={`mt-3 ${action({ kind: 'outlined' })}`}>{t('Try again')}</button>
    </div>
  );
}

function Home() {
  const { practice, failed } = usePractice();
  // A read that failed, the first or one after a change, is said: what was read before (no practice, say) may no longer be so.
  if (failed) return <NotRead />;
  if (practice === undefined) return <div className={PAGE}><Loading /></div>;
  if (!practice || !practice.register?.body) return <OpenPractice practice={practice} />;
  if (practice.state !== 'open') return <Waiting practice={practice} />;
  return <Patients practice={practice} />;
}

// ---- Opening a practice ----

/** The steps of opening a practice, as a spine: done, this one, to come. */
function Steps({ at }: { at: 1 | 2 | 3 | 4 }) {
  const { t } = useI18n();
  const steps = [msg('Who you are'), msg('Your entry in the register'), msg('Your profile'), msg('Your sign for the desk')];
  return (
    <ol className="space-y-3" aria-label={t('Steps')}>
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-3 text-sm" aria-current={i + 1 === at ? 'step' : undefined}>
          <VertebraMark state={i + 1 < at ? 'done' : i + 1 === at ? 'waiting' : 'ahead'} className="h-[13px] w-[22px]" />
          <span className={i + 1 === at ? 'font-medium text-gray-900' : 'text-gray-600'}>{t(s)}</span>
        </li>
      ))}
    </ol>
  );
}

function OpenPractice({ practice }: { practice: OwnPractice | null }) {
  const { t } = useI18n();
  const [title, setTitle] = useState(practice?.title ?? 'Dr.');
  const [name, setName] = useState(practice?.name ?? '');
  const [practises, setPractises] = useState(practice?.practises ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const step = practice?.name ? 2 : 1;
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api.practice.save({ title: title.trim(), name: name.trim(), practises: practises.trim(), about: '', languages: [], hours: '', places: [], photo: null });
      practiceChanged();
    } catch { setError(t('It was not saved. Check your connection and try again.')); } finally { setBusy(false); }
  };
  return (
    <div className={`${PAGE} grid gap-10 md:grid-cols-[14rem_minmax(0,36rem)]`}>
      <div className="md:pt-14"><Steps at={step} /></div>
      <div>
        <h1 className="font-display text-3xl text-gray-900">{t('Open a practice on Spine')}</h1>
        <p className="mt-2 text-gray-700">{t('A practice sits beside your own records, in this account. Patients who choose you can connect with it, write to you and share what you need to see. It is free for doctors.')}</p>
        {step === 1 ? (
          <form className="mt-6 rounded-lg border border-gray-200 bg-white p-5" onSubmit={e => { e.preventDefault(); void save(); }}>
            <div className="grid gap-x-4 sm:grid-cols-[6rem_minmax(0,1fr)]">
              <Field label={t('Title')} value={title} maxLength={20} onChange={e => setTitle(e.target.value)} />
              <Field label={t('Name')} value={name} maxLength={80} required onChange={e => setName(e.target.value)} hint={t('As the college’s register has it.')} />
            </div>
            <Field label={t('What you practise')} value={practises} maxLength={120} onChange={e => setPractises(e.target.value)} placeholder={t('Dentist, endodontics')} />
            {error && <Notice kind="error">{error}</Notice>}
            <button type="submit" disabled={busy || !name.trim()} className={action()}>{t('Next: your entry in the register')}</button>
          </form>
        ) : (
          <div className="mt-6"><RegisterForm practice={practice!} /></div>
        )}
      </div>
    </div>
  );
}

const BODIES: Array<{ body: PracticeRegisterBody; label: string }> = [
  { body: 'cmsr', label: msg('Dentist (CMSR)') },
  { body: 'cmr', label: msg('Physician (CMR)') },
  { body: 'other', label: msg('Another country') },
];

/** The register step: a dentist's number is looked up once; a physician's QR address and another country's entry wait for a person. */
function RegisterForm({ practice }: { practice: OwnPractice }) {
  const { t } = useI18n();
  const format = useFormat();
  const navigate = useNavigate();
  const [body, setBody] = useState<PracticeRegisterBody>(practice.register?.body ?? 'cmsr');
  const [number, setNumber] = useState(practice.register?.body === 'cmsr' ? practice.register?.number ?? '' : '');
  const [link, setLink] = useState(practice.register?.body === 'cmr' ? practice.register?.link ?? '' : '');
  const [other, setOther] = useState(practice.register?.body === 'other' ? practice.register?.number ?? '' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState<RegisterEntry | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const give = async () => {
    if (!file && !practice.certificate) { setError(t('Add a photo or a PDF of your membership certificate.')); return; }
    setBusy(true);
    setError('');
    try {
      if (file) {
        try { await api.practice.certificate(file); } catch (err) {
          setError((err as { code?: string }).code === 'declined' ? t('This practice was declined. Write to support from the assistant if you think it is a mistake.') : (err as { code?: string }).code === 'type' ? t('The certificate must be a PDF or a photo (JPEG, PNG or WebP).') : (err as { status?: number }).status === 413 ? t('The file is larger than 8 MB. Take a photo of the certificate instead.') : t('It was not saved. Check your connection and try again.'));
          return;
        }
      }
      const done = await api.practice.register(body === 'cmsr' ? { body, number: number.trim() } : body === 'cmr' ? { body, link: link.trim() } : { body, number: other.trim(), link: link.trim() || undefined });
      setFound(done.found);
      practiceChanged();
      navigate('/practice/profile?first=1');
    } catch (err) {
      const code = (err as { code?: string }).code;
      setError(code === 'declined' ? t('This practice was declined. Write to support from the assistant if you think it is a mistake.') : code === 'number' ? t('A CMSR register number is eight digits.') : code === 'link' ? t('That is not an address of the physicians’ register (regmed.cmr.ro).') : t('It was not saved. Check your connection and try again.'));
    } finally { setBusy(false); }
  };
  return (
    <div>
      <h2 className="font-display text-2xl text-gray-900">{t('Your entry in the college’s register')}</h2>
      <p className="mt-2 text-gray-700">{t('A practice on Spine is for doctors registered to practise. Your profile links to your entry in your college’s public register, so a patient can look for themselves.')}</p>
      <p className="mt-2 text-gray-700">{t('A person at Spine looks at every practice before it opens: your certificate, your entry in the register and your name.')}</p>
      <div role="radiogroup" aria-label={t('Your register')} className="mt-4 flex flex-wrap gap-1">
        {BODIES.map(b => (
          <button key={b.body} type="button" role="radio" aria-checked={body === b.body} onClick={() => setBody(b.body)} className={body === b.body ? action({ size: 'sm' }) : action({ kind: 'outlined', size: 'sm' })}>{t(b.label)}</button>
        ))}
      </div>
      <form className="mt-4 rounded-lg border border-gray-200 bg-white p-5" onSubmit={e => { e.preventDefault(); void give(); }}>
        {body === 'cmsr' && <Field label={t('Register number (Cod RU)')} value={number} inputMode="numeric" maxLength={8} onChange={e => setNumber(e.target.value.replace(/\D/g, ''))} hint={t('Eight digits, on your membership certificate. Spine looks it up once in the college’s public register.')} className="font-mono" />}
        {body === 'cmr' && <Field label={t('The address the QR code on your certificate opens')} value={link} onChange={e => setLink(e.target.value)} placeholder="https://regmed.cmr.ro/…" hint={t('Scan the code on your certificate or your annual permit with your phone’s camera and paste the address it opens. A person at Spine opens it once.')} />}
        {body === 'other' && (
          <>
            <Field label={t('Your register and your number in it')} value={other} maxLength={60} onChange={e => setOther(e.target.value)} />
            <Field label={t('An address where it can be looked up (optional)')} value={link} onChange={e => setLink(e.target.value)} placeholder="https://" />
          </>
        )}
        <div className="mb-4">
          <label htmlFor="certificate" className="block text-sm font-medium text-gray-800">{t('Your membership certificate')}</label>
          <input id="certificate" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={e => { setFile(e.target.files?.[0] ?? null); setError(''); }} className="mt-1 block w-full text-sm text-gray-700 file:mr-3 file:rounded file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-brand-800" />
          <p className="mt-1 text-xs text-gray-500">{practice.certificate && !file
            ? t('You gave one on {date}. Choose a file only to replace it.', { date: format.date(practice.certificate.uploaded_at) })
            : t('A photo or a PDF, with this year’s endorsement. Spine keeps it with your account, for its staff to look at; it is not shown to patients.')}</p>
        </div>
        {found && <p className="mb-3 text-sm text-gray-800">{t('The register lists this number as {name}, {college}, {status}.', { name: found.name, college: found.college, status: found.status })}</p>}
        {error && <Notice kind="error">{error}</Notice>}
        <button type="submit" disabled={busy} className={action()}>{t('Next: your profile')}</button>
      </form>
      <p className="mt-3 text-sm text-gray-600">{t('Spine does not confirm who you are. A patient sees your number “as stated by the doctor”, with a link to the register.')}</p>
    </div>
  );
}

function RegisterPage() {
  const { practice, failed } = usePractice();
  if (failed) return <NotRead />;
  if (practice === undefined) return <div className={PAGE}><Loading /></div>;
  if (!practice) return <OpenPractice practice={null} />;
  return <div className={`${PAGE} max-w-2xl`}><RegisterForm practice={practice} /></div>;
}

/** Waiting for a person, or declined with their reason. */
function Waiting({ practice }: { practice: OwnPractice }) {
  const { t } = useI18n();
  return (
    <div className={`${PAGE} grid gap-10 md:grid-cols-[14rem_minmax(0,36rem)]`}>
      <div className="md:pt-14"><Steps at={practice.state === 'declined' ? 2 : 3} /></div>
      <div>
        <h1 className="font-display text-3xl text-gray-900">{practice.state === 'declined' ? t('Your practice is not open yet') : t('We are looking at your certificate')}</h1>
        {practice.state === 'declined' ? (
          <>
            <p className="mt-3 text-gray-700">{t('A person at Spine looked at the entry you gave and wrote:')}</p>
            <blockquote className="mt-2 rounded-lg border border-gray-200 bg-white px-4 py-3 text-gray-900">{practice.review_note}</blockquote>
            {practice.final
              ? <p className="mt-4 text-gray-700">{t('This practice was declined. Write to support from the assistant if you think it is a mistake.')}</p>
              : <div className="mt-6"><RegisterForm practice={practice} /></div>}
          </>
        ) : (
          <>
            <p className="mt-3 text-gray-700">{t('A person at Spine looks at your certificate and your entry in the register, and compares them with your name. You get a mail when your practice is open. Meanwhile you can write your profile; nobody can see it yet.')}</p>
            <p className="mt-6 flex flex-wrap gap-3"><Link to="/practice/profile" className={action()}>{t('Write your profile')}</Link><Link to="/practice/register" className={action({ kind: 'outlined' })}>{t('Change the register entry')}</Link></p>
          </>
        )}
      </div>
    </div>
  );
}

// ---- Patients ----

/**
 * "Open records", the same from the patients' list and a conversation: opens what the patient shares now when it is one share, and lists each
 * share (what it holds, until when) for the doctor to choose when there are more (`chooser`, shown under that patient); says why when it does not
 * open (the patient's key is not the one kept, or the link does not open here).
 */
function useOpenRecords(): { open: (p: PracticePatient) => Promise<void>; failure: string; chooser: (p: PracticePatient) => ReactNode; reset: () => void } {
  const { t } = useI18n();
  const [failure, setFailure] = useState('');
  const [choosing, setChoosing] = useState<{ patient: PracticePatient; shares: ShareChoice[] } | null>(null);
  // Counted up by every open and reset: what an earlier one finds after it is dropped, so it never lands on another patient or after an ending.
  const turn = useRef(0);
  const openGrant = async (p: PracticePatient, grant: PracticePatient['grants'][number]) => {
    const mine = turn.current;
    const done = await openAddressedLink(p.id, p.pin, p.public_key, grant).catch(() => 'broken' as const);
    if (mine !== turn.current) return;
    if (done === 'changed') setFailure(t('The key Spine gives for this patient is not the one kept when you connected. Nothing was opened.'));
    if (done === 'broken') setFailure(t('This link could not be opened. Ask the patient to share it again.'));
  };
  const reset = useCallback(() => { turn.current += 1; setFailure(''); setChoosing(null); }, []);
  const open = async (p: PracticePatient) => {
    reset();
    const mine = turn.current;
    if (p.grants.length === 0) return;
    if (p.grants.length === 1) { await openGrant(p, p.grants[0]); return; }
    // What each holds is read from the patient's sealed messages; when they cannot be read, the shares are still listed, by their end.
    const shares = await readShares(p).catch(() => sharesOf(p.grants, []));
    if (mine === turn.current) setChoosing({ patient: p, shares });
  };
  const chooser = (p: PracticePatient) => choosing?.patient.id !== p.id || p.state !== 'open' ? null : (
    <ChooseRecords name={p.name || t('the patient')} shares={choosing.shares} onClose={() => setChoosing(null)}
      onPick={grant => { setChoosing(null); void openGrant(p, grant); }} />
  );
  return { open, failure, chooser, reset };
}

function Patients({ practice }: { practice: OwnPractice }) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const [list, setList] = useState<{ patients: PracticePatient[]; asks: Array<{ id: string; created_at: string }> } | null>(null);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  useEffect(() => { void api.practice.patients().then(setList).catch(() => setError(t('The list could not be loaded. Check your connection.'))); }, [t]);
  const [print, setPrint] = useState('');
  useEffect(() => { if (practice.public_key) { void practiceKeyCode(practice.public_key).then(setCode); void practiceKeyPrint(practice.public_key).then(setPrint); } }, [practice.public_key]);
  const { open, failure, chooser } = useOpenRecords();
  const address = practiceAddress(practice.slug, print);
  const [showing, setShowing] = useState(false);
  return (
    <div className={`${PAGE} grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]`}>
      {showing && print && <CodeScreen name={doctorName(practice)} practises={practice.practises} address={address} code={code} onClose={() => setShowing(false)} />}
      <div>
        <h1 className="font-display text-3xl text-gray-900">{t('Patients')}</h1>
        <p className="mt-1 text-gray-600">{t('The people who connected with you, and what each lets you see now.')}</p>
        {/* On a phone the column beside the list would fall under it, below every patient: the sign is a ticket above the list instead, the
            code on it large enough to know and one press from the whole screen. Its buttons are in the sheet's own ink, the same in both themes. */}
        <div className="mt-5 lg:hidden">
          <div className="leaf -rotate-[0.6deg] p-4">
            <div className="flex items-center gap-4">
              {print && (
                <button type="button" onClick={() => setShowing(true)} aria-label={t('Show the code')} className="shrink-0 rounded-sm">
                  <CardQr text={address} label={t('Your practice’s code')} className="h-24 w-24" />
                </button>
              )}
              <div className="min-w-0">
                <p className="font-display text-xl leading-tight">{doctorName(practice)}</p>
                <p className="mt-1 font-mono text-xs opacity-70">{practice.practises}</p>
                <p className="mt-2 font-mono text-xs">{code}</p>
              </div>
            </div>
            <div className="mt-4 flex gap-2 border-t border-sheet-ink/15 pt-3">
              {print && <button type="button" onClick={() => setShowing(true)} className="flex-1 rounded bg-sheet-ink px-3 py-2 text-sm font-medium text-sheet">{t('Show the code')}</button>}
              <Link to="/practice/sign" className="flex-1 rounded border border-sheet-ink/30 px-3 py-2 text-center text-sm font-medium">{t('Print the sign')}</Link>
            </div>
          </div>
          <p className="mb-2 mt-5 text-sm text-gray-700">{t('Or send patients your profile’s address.')}</p>
          <InviteLink url={practiceAddress(practice.slug)} size="sm" />
        </div>
        {(error || failure) && <p role="alert" className="mt-3 text-sm text-red-600">{error || failure}</p>}
        {list === null ? <Loading className="mt-6 text-sm text-gray-500" /> : list.patients.length === 0 ? (
          <p className="mt-6 rounded-lg border border-gray-200 bg-white p-5 text-gray-700">{t('Nobody has connected yet. Put your sign on the desk, or give patients your profile’s address.')}</p>
        ) : (
          <ol className="mt-6">
            {list.patients.map((p, i) => {
              const sharing = p.state === 'open' && p.grants.length > 0;
              const until = sharing ? p.grants.map(g => g.ends_at).sort().at(-1)! : null;
              return (
                <li key={p.id} className="grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-2">
                  <div className="flex flex-col items-center">
                    <div className={`w-px border-l-2 border-dotted border-brand-300 ${i === 0 ? 'h-5 opacity-0' : 'h-5'}`} />
                    <VertebraMark state={sharing ? 'done' : p.state === 'open' ? 'ahead' : 'ahead'} className="h-[14px] w-[24px]" />
                    <div className={`w-px flex-1 border-l-2 border-dotted border-brand-300 ${i === list.patients.length - 1 ? 'opacity-0' : ''}`} />
                  </div>
                  <div>
                    <div className={`mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white p-4 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] ${p.state === 'ended' ? 'opacity-70' : ''}`}>
                      <div className="w-full sm:w-auto">
                        <p className="font-medium text-gray-900">{p.name || t('A patient')}</p>
                        <p className="text-sm text-gray-500">{p.via === 'code' ? t('Connected at the desk, {date}', { date: format.date(p.created_at) }) : p.via === 'profile' ? t('Connected from your profile, {date}', { date: format.date(p.created_at) }) : t('Said yes to your ask, {date}', { date: format.date(p.created_at) })}</p>
                      </div>
                      <div>
                        {p.state === 'ended' ? <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-sm text-gray-700">{t('No longer connected')}</span>
                          : sharing ? <span className="rounded-full bg-green-50 px-2.5 py-0.5 text-sm text-green-800">{t('Shares until {when}', { when: format.dateTime(until!) })}</span>
                            : <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-sm text-gray-700">{t('Messages only')}</span>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {sharing && <button type="button" onClick={() => void open(p)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Open records')}</button>}
                        <Link to={`/practice/conversations/${p.id}`} className={action({ kind: 'outlined', size: 'sm' })}>{t('Write')}{p.unread && <span className="ml-1 rounded-full bg-amber-100 px-1.5 text-xs text-amber-800">•</span>}</Link>
                      </div>
                    </div>
                    {sharing && chooser(p) && <div className="-mt-1 mb-3">{chooser(p)}</div>}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
        {list && list.asks.length > 0 && (
          <p className="mt-2 text-sm text-gray-600">{tn(list.asks.length, 'You asked {n} person who sent you a link to connect. They appear here if they say yes.', 'You asked {n} people who sent you a link to connect. They appear here if they say yes.')}</p>
        )}
        <p className="mt-4 max-w-xl text-sm text-gray-500">{t('You cannot look a patient up. Someone appears here when they scan your sign, connect from your profile, or say yes after you ask.')}</p>
      </div>
      <aside className="hidden space-y-4 lg:sticky lg:top-6 lg:block lg:self-start">
        <div className="leaf rotate-1 p-5">
          <p className="font-display text-lg">{doctorName(practice)}</p>
          <p className="font-mono text-xs opacity-70">{practice.practises}</p>
          {print && <CardQr text={address} label={t('Your practice’s code')} className="mx-auto mt-3 h-40 w-40" />}
          <p className="mt-2 text-center font-mono text-xs">{code}</p>
        </div>
        <p className="text-sm text-gray-700">{t('Your sign for the desk. A patient scans it, sees your profile, and chooses what you see.')}</p>
        {print && <button type="button" onClick={() => setShowing(true)} className={action({ full: true })}>{t('Show the code')}</button>}
        <Link to="/practice/sign" className={`flex justify-center ${action({ kind: 'outlined', full: true })}`}>{t('Print the sign')}</Link>
        <div>
          <p className="mb-2 text-sm text-gray-700">{t('Or send patients your profile’s address.')}</p>
          <InviteLink url={practiceAddress(practice.slug)} />
        </div>
      </aside>
    </div>
  );
}

/** The sign for the desk, on a page of its own to print. */
function Sign() {
  const { t } = useI18n();
  const { practice, failed } = usePractice();
  const [code, setCode] = useState('');
  const [print, setPrint] = useState('');
  const [showing, setShowing] = useState(false);
  useEffect(() => { if (practice?.public_key) { void practiceKeyCode(practice.public_key).then(setCode); void practiceKeyPrint(practice.public_key).then(setPrint); } }, [practice?.public_key]);
  if (failed) return <NotRead />;
  if (!practice) return <div className={PAGE}><Loading /></div>;
  return (
    <div className={`${PAGE} max-w-xl text-center`}>
      {showing && print && <CodeScreen name={doctorName(practice)} practises={practice.practises} address={practiceAddress(practice.slug, print)} code={code} onClose={() => setShowing(false)} />}
      {practice.state !== 'open' && <p role="note" className="mb-4 rounded-lg bg-sky-50 px-3 py-2 text-left text-sm text-sky-900 print:hidden">{t('The code works once your practice is open: until then it opens a page saying there is no practice there. You can print it now and put it out when we mail you.')}</p>}
      <div className="leaf mx-auto p-8">
        <p className="font-display text-3xl">{doctorName(practice)}</p>
        <p className="mt-1 font-mono text-sm opacity-70">{practice.practises}</p>
        {print && <CardQr text={practiceAddress(practice.slug, print)} label={t('Your practice’s code')} className="mx-auto mt-6 h-64 w-64" />}
        <p className="mt-4 font-mono text-sm">{t('Scan with Spine to connect')}</p>
        <p className="mt-1 font-mono text-xs opacity-70">{t('Key code {code}', { code })}</p>
        {practice.register?.body && practice.register?.number && <p className="mt-1 font-mono text-xs opacity-70">{practice.register?.body.toUpperCase()} {practice.register?.number}</p>}
      </div>
      <div className="mt-6 flex flex-wrap justify-center gap-2 print:hidden">
        <button type="button" onClick={() => window.print()} className={action()}>{t('Print')}</button>
        {print && practice.state === 'open' && <button type="button" onClick={() => setShowing(true)} className={action({ kind: 'outlined' })}>{t('Show the code')}</button>}
      </div>
    </div>
  );
}

// ---- The profile ----

function ProfilePage() {
  const { t, lang } = useI18n();
  const { practice, failed } = usePractice();
  const navigate = useNavigate();
  const [f, setF] = useState<PracticeProfileFields | null>(null);
  const [languages, setLanguages] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  // Whether "when you answer" is in the doctor's own words: chosen, or what the profile already holds is not one of the ready sentences.
  const [ownWords, setOwnWords] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const first = new URLSearchParams(window.location.search).has('first');
  useEffect(() => {
    if (!practice || f) return;
    setF({ title: practice.title, name: practice.name, practises: practice.practises, about: practice.about, languages: practice.languages, hours: practice.hours, places: practice.places.length ? practice.places : [''], photo: practice.photo });
    setLanguages(practice.languages);
    setOwnWords(!!practice.hours && !ANSWERS.some(a => a.code === practice.hours));
  }, [practice, f]);
  if (failed) return <NotRead />;
  if (practice === undefined) return <div className={PAGE}><Loading /></div>;
  if (!practice || !f) return <OpenPractice practice={null} />;
  const set = <K extends keyof PracticeProfileFields>(k: K, v: PracticeProfileFields[K]) => setF({ ...f, [k]: v });
  const photo = (file: File | undefined) => {
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      // Kept small: a square of 256 pixels, as JPEG.
      const c = document.createElement('canvas');
      const side = Math.min(img.width, img.height);
      c.width = c.height = 256;
      c.getContext('2d')!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
      set('photo', c.toDataURL('image/jpeg', 0.85));
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
  };
  const save = async () => {
    setBusy(true); setError(''); setDone('');
    try {
      await api.practice.save({ ...f, languages, places: f.places.map(p => p.trim()).filter(Boolean) });
      practiceChanged();
      if (first) navigate('/practice/sign'); else setDone(t('Saved.'));
    } catch { setError(t('It was not saved. Check your connection and try again.')); } finally { setBusy(false); }
  };
  const preview = { ...practice, ...f, languages, places: f.places.filter(p => p.trim()) };
  return (
    <div className={`${PAGE} grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]`}>
      <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <h1 className="font-display text-3xl text-gray-900">{t('Your practice profile')}</h1>
        <p className="mt-1 text-gray-600">{practice.state === 'open' ? t('What a patient sees before they connect with you. Anyone with its address or your code can open it.') : t('What a patient will see once your practice is open.')}</p>
        <div className="mt-5 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
          <ProfileSection title={t('You')}>
            <div className="mb-4 flex items-center gap-4">
              <Face practice={preview} size="h-16 w-16 text-2xl" />
              <div>
                <label className={`${action({ kind: 'outlined', size: 'sm' })} cursor-pointer`}>
                  {t('Choose a photo')}<input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={e => photo(e.target.files?.[0])} />
                </label>
                {f.photo && <button type="button" onClick={() => set('photo', null)} className="ml-3 text-sm text-brand-700 underline">{t('Remove')}</button>}
                <p className="mt-1 text-xs text-gray-500">{t('Your face, so a patient knows you at the desk.')}</p>
              </div>
            </div>
            <div className="grid gap-x-4 sm:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)]">
              <Field label={t('Title')} value={f.title} maxLength={20} onChange={e => set('title', e.target.value)} />
              <Field label={t('Name')} value={f.name} maxLength={80} onChange={e => set('name', e.target.value)} />
              <Field label={t('What you practise')} value={f.practises} maxLength={120} onChange={e => set('practises', e.target.value)} />
            </div>
          </ProfileSection>
          <ProfileSection title={t('Register')}>
            <p className="text-sm text-gray-800">{practice.register?.body ? `${practice.register?.body.toUpperCase()} ${practice.register?.number ?? ''}` : t('Not given yet')} <Link to="/practice/register" className="ml-2 text-brand-700 underline">{t('Change')}</Link></p>
            <p className="mt-1 text-xs text-gray-500">{t('Always shown, with “as stated by the doctor” and a link to the college’s register.')}</p>
          </ProfileSection>
          <ProfileSection title={t('Where you see patients (optional)')}>
            {f.places.map((p, i) => (
              <div key={i} className="mb-2 flex gap-2">
                <input aria-label={t('Place')} value={p} maxLength={160} onChange={e => set('places', f.places.map((x, j) => (j === i ? e.target.value : x)))} className="w-full rounded border border-gray-300 px-3 py-2" />
                <button type="button" onClick={() => set('places', f.places.filter((_, j) => j !== i))} className={action({ kind: 'outlined', size: 'sm' })}>{t('Remove')}</button>
              </div>
            ))}
            {f.places.length < 8 && <button type="button" onClick={() => set('places', [...f.places, ''])} className="text-sm text-brand-700 underline">{t('Add another place')}</button>}
            <p className="mt-1 text-xs text-gray-500">{t('List the places you want patients to find you at, or none.')}</p>
          </ProfileSection>
          <ProfileSection title={t('For patients who write')}>
            <fieldset>
              <legend className="text-sm text-gray-700">{t('Languages you speak with patients')}</legend>
              <div className="relative mt-2 flex flex-wrap items-center gap-2">
                {languages.map(l => (
                  <span key={l} className="inline-flex items-center gap-1 rounded-full border border-brand-500 bg-brand-50 py-1 pl-3 pr-1.5 text-sm text-brand-800">
                    {spokenText([l], lang)}
                    <button type="button" onClick={() => setLanguages(languages.filter(x => x !== l))} aria-label={t('Remove {name}', { name: spokenText([l], lang) })} className="rounded-full px-1.5 text-brand-700 hover:bg-brand-100">×</button>
                  </span>
                ))}
                {languages.length < 12 && <button type="button" onClick={() => setPicking(true)} aria-expanded={picking} className={action({ kind: 'outlined', size: 'sm' })}>{languages.length ? t('Add a language') : t('Choose languages')}</button>}
                {picking && (
                  <PickList title={t('Languages you speak with patients')} several done={t('Done')} options={languageChoices(lang)} values={languages} onClose={() => setPicking(false)}
                    onChange={code => setLanguages(languages.includes(code) ? languages.filter(x => x !== code) : languages.length < 12 ? [...languages, code] : languages)} />
                )}
              </div>
            </fieldset>
            <fieldset className="mt-5">
              <legend className="text-sm text-gray-700">{t('When you answer messages')}</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...ANSWERS.map(a => ({ code: a.code as string, label: t(a.label) })), { code: '', label: t('In your own words') }].map(a => {
                  const on = a.code ? !ownWords && f.hours === a.code : ownWords;
                  return (
                    <label key={a.code} className={`cursor-pointer rounded-full border px-3 py-1 text-sm ${on ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-gray-300 text-gray-700'}`}>
                      <input type="radio" name="answers" className="sr-only" checked={on} onChange={() => { setOwnWords(!a.code); set('hours', a.code); }} />{a.label}
                    </label>
                  );
                })}
              </div>
              {ownWords && <div className="mt-3"><Field label={t('In your own words')} value={f.hours} maxLength={120} onChange={e => set('hours', e.target.value)} placeholder={t('Weekdays, usually within a day')} hint={t('Patients read this as you write it, in your language.')} /></div>}
            </fieldset>
            <div className="mt-5" />
            <label className="block text-sm text-gray-700" htmlFor="about">{t('A few words about you (optional)')}</label>
            <textarea id="about" rows={3} maxLength={600} value={f.about} onChange={e => set('about', e.target.value)} className="mt-1 w-full rounded border border-gray-300 px-3 py-2" />
          </ProfileSection>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
        {done && <p className="mt-3 text-sm text-green-700">{done}</p>}
        <button type="submit" disabled={busy} className={`mt-4 ${action()}`}>{first ? t('Save, then print your sign') : t('Save the profile')}</button>
      </form>
      <aside>
        <p className="mb-2 text-sm text-gray-500">{t('What a patient sees')}</p>
        <ProfileCard practice={preview} />
      </aside>
    </div>
  );
}

function ProfileSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="p-5"><h2 className="mb-3 text-sm font-semibold text-gray-900">{title}</h2>{children}</section>;
}

/** A photo kept as a `data:` address, shown through a `blob:` one: the page's content policy lets images come from the page itself and from blobs, not from `data:`. */
function usePhotoUrl(photo: string | null): string | null {
  const url = useMemo(() => {
    const m = photo ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(photo) : null;
    if (!m) return null;
    try { return URL.createObjectURL(new Blob([Uint8Array.from(atob(m[2]), c => c.charCodeAt(0))], { type: m[1] })); } catch { return null; }
  }, [photo]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  return url;
}

/** A doctor's face: their photo, or their initials on the pine. */
export function Face({ practice, size }: { practice: { photo: string | null; name: string }; size: string }) {
  const initials = practice.name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toUpperCase()).join('');
  const photo = usePhotoUrl(practice.photo);
  return photo
    ? <img src={photo} alt="" className={`${size} shrink-0 rounded-full object-cover`} />
    : <span aria-hidden className={`${size} inline-flex shrink-0 items-center justify-center rounded-full border border-brand-200 bg-brand-50 font-display text-brand-700`}>{initials}</span>;
}

/** A practice's profile as a patient reads it; shared by the doctor's preview and the profile's own page. */
export function ProfileCard({ practice, children }: { practice: Pick<OwnPractice, 'title' | 'name' | 'practises' | 'about' | 'languages' | 'hours' | 'places' | 'photo' | 'register'>; children?: ReactNode }) {
  const { t, lang } = useI18n();
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-6">
      <div className="flex items-center gap-4">
        <Face practice={practice} size="h-16 w-16 text-2xl" />
        <div><p className="font-display text-2xl text-gray-900">{doctorName(practice)}</p><p className="text-sm text-gray-700">{practice.practises}</p></div>
      </div>
      {practice.about && <p className="mt-4 whitespace-pre-wrap text-gray-700">{practice.about}</p>}
      <dl className="mt-4 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
        {practice.places.length > 0 && <><dt className="text-gray-500">{t('Where')}</dt><dd className="text-gray-900">{practice.places.map(p => <span key={p} className="block">{p}</span>)}</dd></>}
        {practice.languages.length > 0 && <><dt className="text-gray-500">{t('Speaks')}</dt><dd className="text-gray-900">{spokenText(practice.languages, lang)}</dd></>}
        {practice.hours && <><dt className="text-gray-500">{t('Answers')}</dt><dd className="text-gray-900">{answersText(practice.hours, t)}</dd></>}
        {practice.register?.number && (
          <><dt className="text-gray-500">{t('Register')}</dt><dd className="text-gray-900">
            {t('{body} {number}, as stated by the doctor.', { body: practice.register.body.toUpperCase(), number: practice.register.number })}{' '}
            {practice.register.link && <a href={practice.register.link} target="_blank" rel="noreferrer noopener" className="text-brand-700 underline">{t('Look it up in the college’s register')}</a>}
          </dd></>
        )}
      </dl>
      {children}
    </div>
  );
}

// ---- Conversations ----

function Conversations() {
  const { t } = useI18n();
  const format = useFormat();
  const { id } = useParams();
  const [list, setList] = useState<PracticePatient[] | null>(null);
  const [round, setRound] = useState(0);
  // A list read again that fails keeps the one shown (an ending already marked in it), and only a first read that fails shows none.
  useEffect(() => { void api.practice.patients().then(r => setList(r.patients)).catch(() => setList(l => l ?? [])); }, [id, round]);
  const current = list?.find(p => p.id === id) ?? null;
  const { open, failure, chooser, reset } = useOpenRecords();
  // Ending the connection from the doctor's side: asked once quietly, then said and confirmed; a failure is said on the conversation's alert line.
  const [ending, setEnding] = useState<string | null>(null);
  const [endBusy, setEndBusy] = useState<string | null>(null);
  const [endFailure, setEndFailure] = useState<{ id: string; text: string } | null>(null);
  // Another conversation starts clean: no list of shares, no ending asked, no failure of the one before.
  useEffect(() => { setEnding(null); setEndFailure(null); reset(); }, [id, reset]);
  const end = async (p: PracticePatient) => {
    setEndBusy(p.id);
    setEndFailure(null);
    try {
      await api.connections.end(p.id);
      reset();
      setEnding(null);
      setList(l => l?.map(x => (x.id === p.id ? { ...x, state: 'ended' as const, grants: [] } : x)) ?? l);
      setRound(r => r + 1);
    } catch { setEndFailure({ id: p.id, text: t('The connection was not ended. Check your connection and try again.') }); } finally { setEndBusy(null); }
  };
  const endFailed = endFailure && endFailure.id === id ? endFailure.text : '';
  return (
    <div className={`${PAGE} grid gap-6 md:grid-cols-[16rem_minmax(0,1fr)]`}>
      <nav aria-label={t('Conversations')} className={id ? 'hidden md:block' : ''}>
        <h1 className="mb-3 font-display text-2xl text-gray-900">{t('Conversations')}</h1>
        {list === null ? <Loading /> : list.length === 0 ? <p className="text-sm text-gray-600">{t('Nobody has connected yet.')}</p> : (
          <ul className="space-y-1">
            {list.map(p => (
              <li key={p.id}>
                <Link to={`/practice/conversations/${p.id}`} aria-current={p.id === id ? 'page' : undefined} className={`flex items-center gap-3 rounded-lg px-3 py-2 ${p.id === id ? 'bg-brand-50' : 'hover:bg-gray-100'}`}>
                  <VertebraMark state={p.unread ? 'done' : 'ahead'} />
                  <span className="min-w-0 flex-1"><span className={`block truncate text-sm ${p.unread ? 'font-semibold text-gray-900' : 'text-gray-900'}`}>{p.name || t('A patient')}</span>
                    <span className="block text-xs text-gray-500">{p.last_at ? format.relative(p.last_at) : t('No messages yet')}</span></span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </nav>
      {/* As tall as the screen leaves, so the field is at the bottom and a long conversation scrolls inside it, not the page; on a phone it ends above the assistant’s button, which would sit on the arrow that sends. */}
      <section className="flex h-[calc(100dvh-13.5rem)] min-h-[20rem] flex-col rounded-lg border border-gray-200 bg-white md:h-[min(44rem,calc(100dvh-9rem))]">
        {current ? (
          <>
            <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-gray-100 px-4 py-3">
              <Link to="/practice/conversations" className="md:hidden" aria-label={t('All conversations')}>←</Link>
              <p className="min-w-0 flex-1 font-medium text-gray-900">{current.name || t('A patient')}</p>
              {current.grants.length > 0 && current.state === 'open' && <button type="button" onClick={() => void open(current)} className={action({ kind: 'outlined', size: 'sm' })}>{t('Open records')}</button>}
              {current.state === 'open' && ending !== current.id && <button type="button" onClick={() => setEnding(current.id)} className="text-sm text-gray-600 hover:underline">{t('End the connection')}</button>}
            </header>
            {current.state === 'open' && ending === current.id && <EndConnection busy={endBusy === current.id} onEnd={() => void end(current)} onCancel={() => setEnding(null)} />}
            {(failure || endFailed) && <p role="alert" className="border-b border-gray-100 px-4 py-2 text-sm text-red-600">{failure || endFailed}</p>}
            {chooser(current) && <div className="border-b border-gray-100 p-3">{chooser(current)}</div>}
            <Thread key={current.id} side="doctor" connection={{ id: current.id, state: current.state, pin: current.pin, otherKey: current.public_key, otherName: current.name || t('the patient') }} onOpenRecords={current.state === 'open' && current.grants.length > 0 ? () => void open(current) : undefined} />
          </>
        ) : <p className="m-auto p-6 text-sm text-gray-500">{t('Choose a conversation.')}</p>}
      </section>
    </div>
  );
}
