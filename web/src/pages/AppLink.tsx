import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, type AppForConsent, type AppGrant, type ClinicInbox } from '../api';
import { device } from '../core/client';
import { vaultState } from '../crypto/vault-state';
import { clinicDropbox, openInboxKey, sealReply, sealToClinic } from '../crypto/inbox';
import { pinnedSignKey } from '../crypto/app-pin';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { action } from '../components/buttons';
import { Loading } from '../components/ui';
import { backTo, linkRequestOf, windowOf } from '../app-requests';

/**
 * A link for an appointment, made when the person books it in a clinic's app (docs/integrations.md, SECURITY.md **M-61**). The app sends the person
 * here with the appointment's time; they give the link or not. The link is of everything in the records the app sends visits to, opens 2 hours before
 * the appointment and ends 2 hours after it (the server gives nothing of it outside that), and refreshes like any link while the person's Spine is
 * open. It is for one of the app's clinics, which the person is shown: its address is sealed to that clinic's drop box, so the app's server carries it
 * and only the clinic's reviewers open it, and that goes back to the app boxed from the inbox made for it to the app's box key, after the `#` of the
 * address the app registered, so it is in no server's log; a no goes back the same way.
 */
export default function AppLink() {
  const { t } = useI18n();
  const format = useFormat();
  const location = useLocation();
  const request = useMemo(() => linkRequestOf(location.search), [location.search]);
  const [app, setApp] = useState<AppForConsent | null | undefined>(undefined);
  const [grant, setGrant] = useState<AppGrant | null>(null);
  const [inbox, setInbox] = useState<ClinicInbox | null>(null);
  const [open, setOpen] = useState<{ id: string; name: string } | null>(null);
  /** The clinic the link is for, with its drop box's key; 'unknown' when it is not one of this app's, 'unavailable' when its drop box takes nothing now. */
  const [clinic, setClinic] = useState<{ id: string; name: string; dropbox: { version: number; public_key: string; certificate: string | null } } | 'unknown' | 'unavailable' | null>(null);
  /** The drop box's key Spine gave is not one the app's pinned key vouched for: no link is given, and the person goes back to the app. */
  const [unvouched, setUnvouched] = useState(false);
  const [busy, setBusy] = useState(false);
  // What failed, in the device's own words, for the person to give support; shown apart from the sentence, which is in their language.
  const [reason, setReason] = useState('');
  // The link was given without some pages' pictures: the person reads which (the app's notice above) before going back, rather than being taken away.
  const [givenWithout, setGivenWithout] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!request) return;
    void (async () => {
      try {
        const [{ app: a }, { grants }, { inboxes }, people] = await Promise.all([api.apps.forConsent(request.client_id, request.redirect_uri), api.apps.grants(), api.inboxes.list(), device.profiles()]);
        const g = grants.find(x => x.app?.id === a.id && x.state === 'open' && x.scopes.includes('links')) ?? null;
        setGrant(g);
        setInbox(inboxes.find(i => i.id === g?.inbox_id && i.state === 'open') ?? null);
        const current = people.profiles.find(p => p.id === people.current);
        setOpen(current ? { id: current.id, name: current.name } : null);
        if (g) {
          try {
            const found = await api.apps.clinic(a.id, request.clinic);
            // The clinic asked for, or nothing: an answer about another clinic of the app is not one the person was asked about.
            if (found.clinic.id !== request.clinic) setClinic('unknown');
            else setClinic(found.dropbox ? { ...found.clinic, dropbox: found.dropbox } : 'unavailable');
          } catch (err) {
            const refused = err as { status?: number; code?: string };
            // Links are not allowed any more, or the app changed since they were: the person allows them again from the app.
            if (refused.code === 'links') { setGrant(null); setApp(a); return; }
            if (refused.status !== 404) throw err;
            setClinic('unknown');
          }
        }
        setApp(a);
      } catch { setApp(null); }
    })();
  }, [request]);

  if (!request) return <Page><h1 className="font-display text-3xl text-gray-900">{t('This request is not complete')}</h1><p className="mt-3 text-gray-700">{t('Go back to the app and try again. If it happens again, tell the clinic.')}</p></Page>;
  if (app === undefined) return <Page><Loading /></Page>;
  if (app === null) return <Page><h1 className="font-display text-3xl text-gray-900">{t('This app is not open on Spine')}</h1><p className="mt-3 text-gray-700">{t('It is not registered with Spine, or it sent you from an address it did not register. Nothing was shared.')}</p></Page>;
  if (!grant || !inbox) return <Page><h1 className="font-display text-3xl text-gray-900">{t('{app} cannot ask for links', { app: app.name })}</h1><p className="mt-3 text-gray-700">{t('You did not allow it to ask for links, or you ended what you allowed. Sign in to it with Spine again to allow it.')}</p><button type="button" onClick={() => window.location.assign(backTo(request, { refused: true }))} className={`mt-5 ${action({ kind: 'outlined' })}`}>{t('Back to {app}', { app: app.name })}</button></Page>;

  if (clinic === 'unknown') return <Page><h1 className="font-display text-3xl text-gray-900">{t('This request is not complete')}</h1><p className="mt-3 text-gray-700">{t('{app} asked for a link for a clinic it does not have on Spine. Nothing was shared.', { app: app.name })}</p><button type="button" onClick={() => window.location.assign(backTo(request, { error: 'invalid_request' }))} className={`mt-5 ${action({ kind: 'outlined' })}`}>{t('Back to {app}', { app: app.name })}</button></Page>;
  if (clinic === 'unavailable' || clinic === null) return <Page><h1 className="font-display text-3xl text-gray-900">{t('The clinic cannot take a link now')}</h1><p className="mt-3 text-gray-700">{t('{app} has not set up who at the clinic may open it. Nothing was shared. Tell the clinic, or try again later.', { app: app.name })}</p><button type="button" onClick={() => window.location.assign(backTo(request, { error: 'clinic_unavailable' }))} className={`mt-5 ${action({ kind: 'outlined' })}`}>{t('Back to {app}', { app: app.name })}</button></Page>;

  if (givenWithout) return <Page><h1 className="font-display text-3xl text-gray-900">{t('The link for {clinic} is ready', { clinic: clinic.name })}</h1><p className="mt-3 text-gray-700">{t('Some pages go without their picture, as the note above says. Go back to {app} to give the clinic the link.', { app: app.name })}</p><button type="button" onClick={() => window.location.assign(givenWithout)} className={`mt-5 ${action()}`}>{t('Back to {app}', { app: app.name })}</button></Page>;
  if (unvouched) return <Page><h1 className="font-display text-3xl text-gray-900">{t('The clinic cannot take a link now')}</h1><p className="mt-3 text-gray-700">{t('{app} has not vouched for the key {clinic} opens links with, so nothing was shared. Tell the clinic; it can set its key up again in {app}.', { app: app.name, clinic: clinic.name })}</p><button type="button" onClick={() => window.location.assign(backTo(request, { error: 'clinic_unavailable' }))} className={`mt-5 ${action({ kind: 'outlined' })}`}>{t('Back to {app}', { app: app.name })}</button></Page>;

  const w = windowOf(request);
  const wrongRecords = open?.id !== inbox.profile_id;
  const give = async () => {
    const unlocked = vaultState.session()?.unlocked;
    if (!unlocked) return;
    setBusy(true);
    setError('');
    try {
      const key = await openInboxKey(unlocked, inbox.id, inbox.sealed_private_key);
      if (!key) throw new Error('the inbox does not open');
      // The link's address goes sealed to the app's box key: only the one pinned when the person allowed the app (`crypto/app-pin.ts`), before any link is made.
      const pinned = await pinnedSignKey(unlocked, app, (await api.apps.copyKey(app.id)).pin);
      if (!pinned) {
        setError(t('{app} has changed its keys since you allowed it. Allow it again from the app before you give it a link.', { app: app.name }));
        setBusy(false);
        return;
      }
      // And to the clinic's drop box only if the app's key pinned here vouched for the key Spine gave (M-62), before any link is made.
      const dropbox = await clinicDropbox(pinned, { app: app.id, clinic: request.clinic }, { clinic, dropbox: clinic.dropbox });
      if (!dropbox) {
        setUnvouched(true);
        setBusy(false);
        return;
      }
      // The window as it is now, with the exact end the person was shown: a link given later does not last longer.
      const now = windowOf(request);
      const made = await api.share.create({ label: clinic.name, scope: 'all', expires_at: now.until.toISOString(), include_scans: true, require_approval: false, ...(now.opens ? { opens_at: now.opens.toISOString() } : {}) });
      // The address only the clinic's reviewers open; the app's server is given it sealed, with the times it checks against the appointment.
      const sealedAddress = await sealToClinic(made.url, dropbox);
      const sealed = await sealReply(key, app.box_key, { v: 2, kind: 'link', clinic: clinic.id, dropbox_version: dropbox.version, sealed_address: sealedAddress, until: made.expires_at, ...(now.opens ? { opens: now.opens.toISOString() } : {}), appointment: request.starts.toISOString() });
      const back = backTo(request, { sealed });
      if (made.left_out?.length) { setGivenWithout(back); setBusy(false); return; }
      window.location.assign(back);
    } catch (err) {
      const e = err as { code?: string; message?: string; status?: number };
      // Written down where the person can copy it for support: what failed, never a record or a key (the message is the device's own).
      console.error('the link for the clinic was not made:', e.code ?? '', e.status ?? '', e.message ?? '');
      const offline = e.code === 'unreachable' || err instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false);
      setError(e.code === 'nothing_to_share'
        ? t('There is nothing in these records to share yet. Add your documents first, then give the link from the app again.')
        : offline
          ? t('The link was not made. Check your connection and try again.')
          : t('The link was not made: something in these records could not be prepared, so trying again may not help. Write to support and say what failed.'));
      setReason(offline || e.code === 'nothing_to_share' ? '' : e.message || t('no reason was given'));
      setBusy(false);
    }
  };

  return (
    <Page>
      <h1 className="font-display text-3xl leading-tight text-gray-900">{t('A link for your appointment at {app}', { app: app.name })}</h1>
      <p className="mt-3 text-gray-700">{t('Your appointment is on {when}.', { when: format.dateTime(request.starts.toISOString()) })}</p>
      {request.note && <p className="mt-2 rounded-lg border border-gray-200 bg-white px-4 py-3 text-gray-900">{request.note}</p>}
      <p className="mt-3 text-gray-700">{w.opens
        ? t('{clinic} will be able to open everything in these records from {opens} until {until}. Until then, nobody can read it.', { clinic: clinic.name, opens: format.dateTime(w.opens.toISOString()), until: format.dateTime(w.until.toISOString()) })
        : t('{clinic} will be able to open everything in these records from now until {until}.', { clinic: clinic.name, until: format.dateTime(w.until.toISOString()) })}</p>
      <p className="mt-2 text-sm text-gray-600">{t('You see each time it is opened, and you can end it sooner from Share.')}</p>
      {wrongRecords && <p role="alert" className="mt-3 text-sm text-red-700">{t('This app sends visits to other records than the ones open now. Open those records first, then come back from the app.')}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
      {error && reason && <p className="mt-1 text-xs text-gray-600">{t('What failed:')} <code className="break-words font-mono">{reason}</code></p>}
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" disabled={busy || wrongRecords} onClick={() => void give()} className={action({ size: 'lg' })}>{t('Give the link')}</button>
        <button type="button" disabled={busy} onClick={() => window.location.assign(backTo(request, { refused: true }))} className={action({ kind: 'outlined', size: 'lg' })}>{t('No')}</button>
      </div>
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-lg px-4 py-8">{children}</div>;
}
