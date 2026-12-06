import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { requestError } from '../auth-errors';
import AuthCard, { Field, Notice } from '../components/AuthCard';
import { buttonClass } from '../components/buttons';
import { useI18n } from '../i18n';

export default function Forgot() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await api.auth.forgot(email);
      // The same sentence whether or not the address has an account, as the server's answer is the same (SECURITY.md M-6).
      setDone(true);
    } catch (err) {
      setError(requestError(t, err, t('Could not send the link')));
    }
  };

  return (
    <AuthCard title={t('Reset your password')} footer={<p><Link to="/login" className="text-brand-600">{t('Back to sign in')}</Link></p>}>
      {done ? (
        <Notice kind="ok">{t('If that address can receive mail, a link is on its way. Nothing after a few minutes? Ask for another.')}</Notice>
      ) : (
        <form onSubmit={submit}>
          <Field label={t('Email')} type="email" autoComplete="username" autoFocus value={email} onChange={e => setEmail(e.target.value)} />
          {error && <Notice kind="error">{error}</Notice>}
          <button type="submit" className={buttonClass}>{t('Send a link')}</button>
        </form>
      )}
    </AuthCard>
  );
}
