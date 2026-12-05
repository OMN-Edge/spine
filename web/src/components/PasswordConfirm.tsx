import { useI18n } from '../i18n';
import { Field } from './AuthCard';

/**
 * The password asked again before a change to how one signs in, and with it, where it is asked for, a code: each field named by a label above it that stays
 * (docs/design.md), not by a placeholder gone at the first letter. `withCode` is the code's own name ("6-digit code", or "Code" where a recovery code is taken too);
 * without it only the password is asked. `passwordLabel` names the password where the screen calls it otherwise.
 */
export default function PasswordConfirm({ password, onPassword, code = '', onCode, withCode, passwordLabel, autoFocus = false }: {
  password: string;
  onPassword: (value: string) => void;
  code?: string;
  onCode?: (value: string) => void;
  withCode?: string | false;
  passwordLabel?: string;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      <Field label={passwordLabel ?? t('Your password')} type="password" autoComplete="current-password" autoFocus={autoFocus} value={password} onChange={e => onPassword(e.target.value)} />
      {withCode && (
        <Field
          label={withCode} type="text" autoComplete="one-time-code" spellCheck={false} inputMode={withCode === t('6-digit code') ? 'numeric' : undefined}
          value={code} onChange={e => onCode?.(e.target.value)}
        />
      )}
    </>
  );
}
