import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api';
import { answerSilent } from '../silent-answer';
import { useI18n } from '../i18n';

/**
 * "Sign in with Spine" asked to answer with no window (`prompt=none`, docs/integrations.md, SECURITY.md **M-61**): a person who allowed the app before goes
 * straight back to it. It is outside the gate that opens the records, since the answer needs only the session, and it shows nothing but that it is going back.
 * What the app sent is given to the server as it is; the server says where to go (the app's registered address, with a code or an error), and when it could not
 * be asked the person gets the normal window rather than a dead end. Only when Spine knows no such app or address is there nowhere to go back to (`silent-answer.ts`).
 */
export default function SilentSignIn() {
  const { t } = useI18n();
  const location = useLocation();
  const asked = useRef(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void answerSilent(location.search, body => api.apps.silent(body)).then(outcome => {
      if ('go' in outcome) window.location.replace(outcome.go);
      else if ('normal' in outcome) window.location.replace(outcome.normal);
      else setFailed(true);
    });
  }, [location.search]);
  return (
    <div className="mx-auto max-w-lg px-4 py-8">
      {failed
        ? <><h1 className="font-display text-3xl text-gray-900">{t('This request is not complete')}</h1><p className="mt-3 text-gray-700">{t('Go back to the app and try again. If it happens again, tell the clinic.')}</p></>
        : <p className="text-gray-600" role="status">{t('Going back to the app…')}</p>}
    </div>
  );
}
