import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, type AppForConsent, type AppScope, type PublicPractice } from '../api';
import { device } from '../core/client';
import { vaultState } from '../crypto/vault-state';
import { newInbox, pinAppKey } from '../crypto/inbox';
import { sealForApp, sealMemberKeys, type AppPayload } from '../crypto/apps';
import { allowedScopes, errorTo, fixedScope, isStaffSignIn, refusalTo, requestOf, withMemberKeys } from '../app-requests';
import { copyKeyParts, copyKeyPublic, NotPinned, unlockable, unlockRedirect } from '../copy-key';
import { appKeyState, pageKeySigned, rememberAppKey, sealAppPin } from '../crypto/app-pin';
import { rememberable, rememberedRedirect } from '../remembered';
import { summaryOf } from 'spine-core/share-overview';
import { normaliseCard } from 'spine-core/emergency';
import { doctorName } from '../practice';
import { afterDrain, drainBeforeConsent, needsTelling, trouble, type Drained } from '../inbox-intake';
import { Notice } from '../components/AuthCard';
import { useI18n } from '../i18n';
import { action } from '../components/buttons';
import { Loading } from '../components/ui';

/**
 * "Sign in with Spine" (docs/integrations.md, SECURITY.md **M-61**): the page a clinic's app sends a person to. It names the app as Spine registered it,
 * lists what the app asks for, each a tick the person can take off, and on "Allow" seals on this device what only it can read (the name, the health
 * summary, the address of an inbox made for the app) to the app's box key, then sends the person back to the address the app registered with a
 * one-time code. "Not now" sends them back with nothing. A doctor the app names is connected only if the person ticks it (the patient's move).
 */
export default function ConnectApp() {
  const { t, tn } = useI18n();
  const location = useLocation();
  const request = useMemo(() => requestOf(location.search), [location.search]);
  const [app, setApp] = useState<AppForConsent | null | undefined>(undefined);
  const [doctor, setDoctor] = useState<PublicPractice | null>(null);
  const [who, setWho] = useState('');
  const [ticked, setTicked] = useState<Set<AppScope>>(new Set(request?.scope ?? []));
  // Off until the patient ticks it: a connection is always the patient's move (M-60).
  const [withDoctor, setWithDoctor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // What waited in this app's inbox, which a new approval ends: taken in first, the device still holding its key. Null until it is known whether there was any.
  const [drained, setDrained] = useState<Drained | 'running' | null>(null);
  const drain = useRef(false);
  const staff = !!request && isStaffSignIn(request);
  // The drain that runs when the page opens, awaited at the click; and what the person has been shown of it.
  const drainRun = useRef<Promise<Drained> | null>(null);
  const told = useRef('');
  const askedRemembered = useRef(false);
  // A returning patient, and an app that asks only who they are: answered with no window when the server says they allowed it before (`remembered.ts`). One whose
  // app's page sent its key gets the key for the app's copies of the chart with it (`copy-key.ts`), and `prompt=unlock` is only ever answered that way.
  const [going, setGoing] = useState<'trying' | 'no'>(() => (request && (rememberable(request) || unlockable(request) || request.prompt === 'unlock') ? 'trying' : 'no'));
  const cancelled = useRef(false);
  // The app's signing key is not the one the person approved before (`crypto/app-pin.ts`): said on the window, before Allow.
  const [keyChanged, setKeyChanged] = useState(false);
  // The key the notice was shown for: Allow goes on for it, and asks again for any other.
  const changeShownFor = useRef<string | null>(null);
  // A clinic sign-in whose page sent a key: whether this account may keep the person's clinic keys (a second step at sign-in), asked when the window opens.
  const [memberKeys, setMemberKeys] = useState<{ second_step: boolean } | null>(null);

  useEffect(() => {
    if (!request || !app || going !== 'trying' || askedRemembered.current || !(unlockable(request) || request.prompt === 'unlock')) return;
    askedRemembered.current = true;
    const only = request.prompt === 'unlock';
    const go = (to: string) => { if (!cancelled.current) window.location.replace(to); };
    if (!unlockable(request)) { go(errorTo(request, window.location.origin, 'invalid_request')); return; }
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) { if (only) go(errorTo(request, window.location.origin, 'login_required')); else setGoing('no'); return; }
    void unlockRedirect(request, app, unlocked, { copyKey: id => api.apps.copyKey(id), unlock: body => api.apps.unlock(body) }).then(to => {
      // No approval that covers it: `prompt=unlock` goes back with the server's error; otherwise the window, which approves it.
      if (only || new URL(to).searchParams.has('code')) go(to); else if (!cancelled.current) setGoing('no');
    }, err => {
      // The app's key not pinned, changed since, or a page key it did not sign: the window for a request that may show it, `consent_required` for one that may not.
      if (only) go(errorTo(request, window.location.origin, err instanceof NotPinned ? 'consent_required' : 'server_error'));
      else if (!cancelled.current) setGoing('no');
    });
  }, [request, app, going]);

  useEffect(() => {
    if (!request || going !== 'trying' || askedRemembered.current || unlockable(request) || request.prompt === 'unlock') return;
    askedRemembered.current = true;
    void rememberedRedirect(request, body => api.apps.silent(body)).then(to => {
      if (cancelled.current) return;
      if (to) window.location.replace(to); else setGoing('no');
    });
  }, [request, going]);

  useEffect(() => {
    const unlocked = vaultState.session()?.unlocked;
    // A clinic sign-in leaves the person's own inbox at the app as it is: nothing there is about to be lost.
    if (!app || !unlocked || drain.current || going !== 'no' || staff) return;
    drain.current = true;
    setDrained('running');
    drainRun.current = drainBeforeConsent(unlocked, app.id, () => undefined, { t, tn }).then(d => { if (needsTelling(d)) told.current = trouble(d); setDrained(d); return d; });
  }, [app, going, staff, t, tn]);

  useEffect(() => {
    const unlocked = vaultState.session()?.unlocked;
    if (!app || !unlocked || going !== 'no') return;
    let live = true;
    setKeyChanged(false);
    // A failure here shows nothing: Allow asks again, and stops if it fails then.
    void api.apps.copyKey(app.id).then(r => appKeyState(unlocked, app, r.pin)).then(k => {
      if (!live) return;
      setKeyChanged(k.changed);
      if (k.changed) changeShownFor.current = `${app.sign_key}.${app.box_key}`;
    }).catch(() => undefined);
    return () => { live = false; };
  }, [app, going]);

  useEffect(() => {
    if (!app || !request?.member_page_key) return;
    void api.apps.memberKeys(app.id).then(r => setMemberKeys({ second_step: r.second_step })).catch(() => setMemberKeys(null));
  }, [app, request]);

  useEffect(() => {
    if (!request) return;
    void api.apps.forConsent(request.client_id, request.redirect_uri).then(r => setApp(r.app)).catch(() => setApp(null));
    if (request.doctor) void api.practice.profile(request.doctor).then(r => setDoctor(r.practice)).catch(() => setDoctor(null));
    void device.profiles().then(p => setWho(p.profiles.find(x => x.id === p.current)?.name ?? '')).catch(() => undefined);
  }, [request]);

  if (!request) return <Page><h1 className="font-display text-3xl text-gray-900">{t('This request is not complete')}</h1><p className="mt-3 text-gray-700">{t('Go back to the app and try again. If it happens again, tell the clinic.')}</p></Page>;
  if (app === undefined) return <Page><Loading /></Page>;
  if (app === null) return <Page><h1 className="font-display text-3xl text-gray-900">{t('This app is not open on Spine')}</h1><p className="mt-3 text-gray-700">{t('It is not registered with Spine, or it sent you from an address it did not register. Nothing was shared.')}</p></Page>;

  // Not the window: the person is on their way back, and can say no.
  if (going === 'trying') {
    return (
      <Page>
        <h1 className="font-display text-3xl leading-tight text-gray-900" role="status">{t('Continuing to {app}…', { app: app.name })}</h1>
        <p className="mt-2 text-sm text-gray-600">{t('You allowed it before. You can end this at any time from Account.')}</p>
        <div className="mt-5">
          <button type="button" onClick={() => { cancelled.current = true; window.location.assign(refusalTo(request, window.location.origin)); }} className={action({ kind: 'outlined', size: 'lg' })}>{t('Cancel')}</button>
        </div>
      </Page>
    );
  }

  const LABELS: Record<AppScope, string> = {
    openid: t('Sign you in'),
    email: t('Know your email address'),
    profile: t('Know your name and date of birth'),
    health: t('See your allergies, medicines and conditions, as your emergency card has them'),
    visits: t('Send each visit’s documents to these records'),
    links: t('Ask you for a link to these records when you book an appointment. You give each one.'),
    practice: t('Know your practice on Spine'),
    clinic: t('Work in the clinic’s own records with this app, as one of its staff'),
  };
  const toggle = (s: AppScope) => setTicked(prev => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });

  const allow = async () => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    // Whether the person had seen the notice for this key when they pressed: read now, since the page's own check can show it while this press waits.
    const seenAtPress = changeShownFor.current;
    setBusy(true);
    setError('');
    try {
      // The drain that ran when the page opened is waited for, and whatever came since is taken in too. It does not keep the approval back for good: when it brings
      // trouble the person has not been shown, it is shown first, and the next press goes on.
      if (drainRun.current) await drainRun.current;
      if (!staff) {
        const now = await drainBeforeConsent(unlocked, app.id, () => undefined, { t, tn });
        const next = afterDrain(told.current, now);
        if (!next.proceed) { told.current = next.told; setDrained(now); setBusy(false); return; }
      }
      // The app's key against the one pinned with the person's approval, checked here and not only when the page opened: a request that fails stops the approval, and a
      // key that changed is said on the window before Allow goes on (`crypto/app-pin.ts`).
      const { version, pin } = await api.apps.copyKey(app.id);
      const known = await appKeyState(unlocked, app, pin);
      // Both keys: a swap of the box key alone asks again too.
      if (known.changed && seenAtPress !== `${app.sign_key}.${app.box_key}`) {
        changeShownFor.current = `${app.sign_key}.${app.box_key}`;
        setKeyChanged(true);
        setBusy(false);
        return;
      }
      const scope = allowedScopes(request, ticked);
      const payload: AppPayload = { v: 1, at: new Date().toISOString(), client_id: app.id, nonce: request.nonce ?? null };
      if (scope.includes('profile') || scope.includes('health')) {
        const view = await api.emergency.get();
        if (scope.includes('profile')) payload.profile = { name: view.from_profile.name, born: view.from_profile.born };
        if (scope.includes('health')) { const sum = summaryOf(normaliseCard(view.card), view.checked_on); if (sum) payload.health = sum; }
      }
      let inbox;
      if (scope.includes('visits') || scope.includes('links')) {
        const made = await newInbox(unlocked, window.location.origin);
        const profile = (await device.profiles()).current;
        inbox = { id: made.id, profile_id: profile, public_key: made.publicKey, sealed_private_key: made.sealedPrivateKey, token_hash: made.tokenHash, clinic_pin: await pinAppKey(unlocked, made.id, app.sign_key, app.id) };
        payload.inbox = made.code;
      }
      // The key for the app's copies of the chart, at the version this approval carries: its public half always, so the app can sign page keys for this patient; its seed
      // sealed to the page too, when the page sent a key the app signed for this sign-in, for this patient (or, at an approval of an app this account never pinned, unbound).
      if (app.id !== request.client_id) throw new Error('not the app the request names');
      const mine = await copyKeyPublic(unlocked, app, version, request.nonce ?? null);
      payload.copy_key = mine;
      let page: { page_sealed: string } | null = null;
      if (request.page_key) {
        const r = { ...request, page_key: request.page_key, page_key_sig: request.page_key_sig ?? '' };
        if (!(await pageKeySigned(r, app.sign_key, { public_key: mine.public_key, version })) && (known.known || !(await pageKeySigned(r, app.sign_key)))) {
          setError(t('This app’s request could not be checked. Go back to the app and try again.'));
          setBusy(false);
          return;
        }
        const parts = await copyKeyParts(unlocked, app, request.page_key, version, request.nonce ?? null);
        payload.copy_key = parts.copy_key;
        page = { page_sealed: parts.page_sealed };
      }
      // A clinic sign-in whose page sent a key: the person's keys for the app's clinics that they keep in their account, made here from the account's key and each
      // label, with a new one when the page asked for it (a clinic it sets up or joins), sealed to the page. Only with a second step at sign-in; without one, none.
      // They go to the page in the fragment of the address it gets back, which no request carries: never through Spine's server, which could otherwise keep them.
      let memberSealed: string | null = null;
      if (request.member_page_key && scope.includes('clinic') && (await api.apps.memberKeys(app.id)).second_step) {
        const slots = [...(await api.apps.openMemberKeys(app.id)).slots, ...(request.member_key ? [request.member_key] : [])];
        if (slots.length > 0) memberSealed = await sealMemberKeys(unlocked, app.id, slots, request.member_page_key);
      }
      const sealed = await sealForApp(unlocked, app, payload);
      const { redirect } = await api.apps.consent({
        client_id: request.client_id, version: app.version, redirect_uri: request.redirect_uri, scope, state: request.state, nonce: request.nonce, code_challenge: request.code_challenge, code_challenge_method: 'S256',
        sealed, ...(inbox ? { inbox } : {}), ...(doctor && withDoctor ? { practice: request.doctor! } : {}), ...(page ?? {}), copy_key_version: version, app_pin: await sealAppPin(unlocked, app),
      });
      rememberAppKey(unlocked, app);
      // Only to the address the app's request named: the keys go nowhere else, whatever the answer says.
      const sameBack = (() => { try { const u = new URL(redirect); u.hash = ''; u.search = ''; return u.toString() === new URL(request.redirect_uri).toString(); } catch { return false; } })();
      window.location.assign(memberSealed && sameBack ? withMemberKeys(redirect, memberSealed) : redirect);
    } catch (err) {
      // The app changed after this page showed it (its name, its addresses or its keys): it is shown again as it is now, and nothing was allowed.
      // Or the key for the copies moved on while the page was open (the person ended and approved the app again elsewhere): the same, look again and nothing was allowed.
      if ((err as { code?: string }).code === 'changed' || (err as { code?: string }).code === 'copy_key_version') {
        try { setApp((await api.apps.forConsent(request.client_id, request.redirect_uri)).app); } catch { setApp(null); }
        setError(t('This app changed since the page opened. Look at it again: nothing was allowed yet.'));
        setBusy(false);
        return;
      }
      setError((err as { code?: string }).code === 'too_many' ? t('Ten clinics at most can send you visits. Disconnect one in the chat panel first.') : t('Nothing was allowed. Check your connection and try again.'));
      setBusy(false);
    }
  };

  const optional = request.scope.filter(s => !fixedScope(s));
  return (
    <Page>
      <h1 className="font-display text-3xl leading-tight text-gray-900">{t('{app} wants to connect to your Spine', { app: app.name })}</h1>
      <p className="mt-2 text-gray-700">{t('Tick what it may have. Untick what it may not.')}</p>
      <p className="mt-1 text-sm text-gray-600">{t('You go back to {host} afterwards.', { host: new URL(request.redirect_uri).host })}</p>
      <ul className="mt-5 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
        {request.scope.filter(s => fixedScope(s)).map(s => (
          <li key={s} className="flex items-start gap-3 px-4 py-3"><input type="checkbox" checked disabled className="mt-1" aria-label={LABELS[s]} /><span className="text-gray-900">{LABELS[s]}</span></li>
        ))}
        {optional.map(s => (
          <li key={s}><label className="flex cursor-pointer items-start gap-3 px-4 py-3"><input type="checkbox" className="mt-1" checked={ticked.has(s)} onChange={() => toggle(s)} /><span className="text-gray-900">{LABELS[s]}</span></label></li>
        ))}
        {doctor && (
          <li><label className="flex cursor-pointer items-start gap-3 px-4 py-3"><input type="checkbox" className="mt-1" checked={withDoctor} onChange={e => setWithDoctor(e.target.checked)} /><span className="text-gray-900">{t('Connect me with {name} on Spine', { name: doctorName(doctor) })}<span className="block text-sm text-gray-600">{t('You can write to each other. They see nothing of your records until you share it.')}</span></span></label></li>
        )}
      </ul>
      {(ticked.has('visits') || ticked.has('links')) && who && <p className="mt-3 text-sm text-gray-700">{t('Visits go into the records open now: {name}. To choose another person, open their records first.', { name: who })}</p>}
      <p className="mt-3 text-sm text-gray-600">{t('You can end this at any time from Account. What {app} has already received, it keeps.', { app: app.name })}</p>
      {request.member_key && memberKeys?.second_step && <div className="mt-3"><Notice kind="notice">{t('Your key for this clinic will be kept in your Spine account, so any device you sign in on opens the clinic. Anyone who gets into your account could too: keep your password and your second step to yourself.')}</Notice></div>}
      {request.member_page_key && memberKeys && !memberKeys.second_step && <div className="mt-3"><Notice kind="notice">{t('To keep your clinic keys in your Spine account, turn on a second step at sign-in under Account first. Until then {app} keeps them on this device.', { app: app.name })}</Notice></div>}
      {keyChanged && <div className="mt-3"><Notice kind="notice">{t('{app} has changed its keys since you allowed it. If you did not expect that, ask the clinic before you allow it again.', { app: app.name })}</Notice></div>}
      <DrainNote drained={drained} app={app.name} />
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" disabled={busy || drained === 'running'} onClick={() => void allow()} className={action({ size: 'lg' })}>{t('Allow')}</button>
        <button type="button" disabled={busy} onClick={() => window.location.assign(refusalTo(request, window.location.origin))} className={action({ kind: 'outlined', size: 'lg' })}>{t('Not now')}</button>
      </div>
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-lg px-4 py-8">{children}</div>;
}

/**
 * What became of what waited in the app's inbox, said from what was counted: that everything was taken in only when every delivery was; otherwise what was not,
 * in the words each delivery was told in, and whether something is still waiting (which a new approval loses).
 */
export function DrainNote({ drained, app }: { drained: Drained | 'running' | null; app: string }) {
  const { t } = useI18n();
  if (!drained) return null;
  if (drained === 'running') return <p className="mt-3 text-sm text-gray-700" role="status">{t('Taking in the visits {app} had waiting for you…', { app })}</p>;
  // Nothing waited, and that was found out.
  if (drained.had === 0 && drained.left === 0) return null;
  if (drained.left === 0 && drained.problems === 0) return <p className="mt-3 text-sm text-gray-700" role="status">{t('The visits {app} had waiting for you were taken in.', { app })}</p>;
  const notes = drained.notes.length > 0 ? <ul className="mt-2 list-disc space-y-1 pl-5">{drained.notes.map(n => <li key={n}>{n}</li>)}</ul> : null;
  return (
    <div className="mt-3">
      <Notice kind="notice">
        {drained.left === 0
          ? t('Not everything {app} had waiting for you was taken in:', { app })
          : t('Some visits {app} had waiting for you could not be taken in first. If you allow it again, what is still waiting is lost.', { app })}
        {notes}
      </Notice>
    </div>
  );
}
