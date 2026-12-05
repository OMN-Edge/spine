import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import PasswordConfirm from './PasswordConfirm';

const source = (file: string) => readFileSync(join(__dirname, file), 'utf8');

/** A field's name stays above it (docs/design.md); the password asked again and its code were named only by a placeholder (the review of 2026-12-06). */
describe('the password asked again, and its code', () => {
  it('are each named by a label tied to the field, with no placeholder standing in for it', () => {
    const html = renderToStaticMarkup(<PasswordConfirm password="" onPassword={() => undefined} code="" onCode={() => undefined} withCode="Code" />);
    const ids = [...html.matchAll(/<label for="([^"]+)"[^>]*>([^<]+)<\/label><input id="([^"]+)"/g)].map(m => [m[2], m[1] === m[3]]);
    expect(ids).toEqual([['Your password', true], ['Code', true]]);
    expect(html).not.toContain('placeholder=');
    expect(renderToStaticMarkup(<PasswordConfirm password="" onPassword={() => undefined} />)).not.toContain('one-time-code');
  });

  it('is what the settings that ask for it use, none naming a password or a code by its placeholder alone', () => {
    for (const file of ['TwoFactor.tsx', 'EmailTwoFactor.tsx', 'RecoveryKitSettings.tsx', 'ReauthDialog.tsx', '../pages/Account.tsx']) {
      expect(source(file), file).not.toMatch(/placeholder=\{t\('(Your password|Password|Current password|New password[^']*|Code|6-digit code)'\)\}/);
    }
  });
});
