import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { Wordmark } from '../components/Logo';
import { readInvitation } from '../crypto/vault-client';
import { readInviteCode } from '../crypto/delegation';
import { keepInvite } from '../invite';
import { invitationText, inviterName } from '../invitation-text';
import { useI18n } from '../i18n';

/**
 * Where a link to an invitation lands (`/invite#<code>`): the code is taken out of the address and kept for this tab, and the person reads
 * whose records and from whom (the names the invitation carries, opened here with the code), then signs in or makes an account (counted as
 * coming from an invitation) or, if already signed in, goes to the page where it is used.
 */
export default function Invite() {
  const { t } = useI18n();
  const { authenticated } = useAuth();
  const [code] = useState(() => window.location.hash.replace(/^#/, ''));
  const [seen, setSeen] = useState<Awaited<ReturnType<typeof readInvitation>> | 'unknown'>('unknown');
  useEffect(() => {
    if (/^[A-Za-z0-9-]{18,30}$/.test(code)) {
      keepInvite(code);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [code]);
  useEffect(() => {
    if (authenticated) return;
    let live = true;
    void (async () => {
      const read = await readInviteCode(code);
      if (!read.ok) { if (live) setSeen(null); return; }
      try { const found = await readInvitation(read.code); if (live) setSeen(found); } catch { /* said as an invitation with no names */ }
    })();
    return () => { live = false; };
  }, [authenticated, code]);
  if (authenticated) return <Navigate to="/profiles#invitations" replace />;
  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-8">
        <Link to="/" aria-label={t('Spine, home')} className="inline-block mb-6"><Wordmark /></Link>
        <article className="bg-white border border-gray-200 rounded-lg p-6 space-y-4 text-sm text-gray-700">
          <h1 className="font-display text-2xl font-normal text-gray-900">{t('You have been invited')}</h1>
          {seen === null ? (
            <p>{t('This invitation cannot be used: it was already used or cancelled, or it has expired. Ask for a new one.')}</p>
          ) : (
            <>
              <p className="text-base text-gray-900">
                {seen !== 'unknown' && seen.names?.person
                  ? invitationText(t, seen.role, inviterName(seen.names.owner, null, t('Someone')), seen.names.person, seen.names.person === seen.names.owner)
                  : t('Someone has let you open the records of a person they look after. Sign in, or make an account, and you will be offered to join.')}
              </p>
              {seen !== 'unknown' && seen.names?.person && <p>{t('To open them you need a Spine account of your own, which only you can open.')}</p>}
              <p className="flex gap-4">
                <Link to="/register?ref=invite" className="rounded bg-brand-600 px-4 py-2 font-medium text-white hover:bg-brand-700">{t('Create an account')}</Link>
                <Link to="/login" className="self-center text-brand-600 hover:underline">{t('Sign in')}</Link>
              </p>
            </>
          )}
        </article>
      </div>
    </div>
  );
}
