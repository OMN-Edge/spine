import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api';
import { silentBody } from '../app-requests';
import { useI18n } from '../i18n';

/**
 * "Sign in with Spine" asked to answer with no window (`prompt=none`, docs/integrations.md, SECURITY.md **M-61**): a person who allowed the app before goes
 * straight back to it. It is outside the gate that opens the records, since the answer needs only the session, and it shows nothing but that it is going back.
 * What the app sent is given to the server as it is; the server says where to go (the app's registered address, with a code or an error) or that it knows no
 * such app, and then there is nowhere to go back to.
 */
export default function SilentSignIn() {
  const { t } = useI18n();
  const location = useLocation();
  const asked = useRef(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    api.apps.silent(silentBody(location.search)).then(r => window.location.replace(r.redirect), () => setFailed(true));
  }, [location.search]);
  return (
    <div className="mx-auto max-w-lg px-4 py-8">
      {failed
        ? <><h1 className="font-display text-3xl text-gray-900">{t('This request is not complete')}</h1><p className="mt-3 text-gray-700">{t('Go back to the app and try again. If it happens again, tell the clinic.')}</p></>
        : <p className="text-gray-600" role="status">{t('Going back to the app…')}</p>}
    </div>
  );
}
