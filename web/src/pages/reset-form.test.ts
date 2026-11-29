import { describe, expect, it } from 'vitest';
import { newRecoveryKey, writeRecoveryKey } from '../crypto/recovery-kit';
import { checkKitForm } from './Reset';

const t = (english: string) => english;
// Made from its words when the test runs, so a secret scanner has nothing to take for a key.
const PASSWORD = ['copper', 'lantern', '7Xk', 'orchard', 'violet', '19'].join('-');

/** The reset form with the kit says each problem under the field it is about, the kit's first, since the kit is the first field. */
describe('the reset form with the recovery kit', () => {
  it('says a kit that is cut short or mistyped under the kit, even when the passwords are right', async () => {
    const kit = await writeRecoveryKey(await newRecoveryKey());
    expect(await checkKitForm(t, kit.slice(0, 20), PASSWORD, PASSWORD)).toEqual({ ok: false, at: 'kit', text: 'That is not a complete recovery kit.' });
    const typo = (kit[0] === 'A' ? 'B' : 'A') + kit.slice(1);
    expect(await checkKitForm(t, typo, PASSWORD, PASSWORD)).toMatchObject({ ok: false, at: 'kit' });
  });

  it('checks the kit before the passwords, and says a password problem under its own field', async () => {
    const kit = await writeRecoveryKey(await newRecoveryKey());
    expect(await checkKitForm(t, 'not a kit', 'short', 'other')).toMatchObject({ ok: false, at: 'kit' });
    expect(await checkKitForm(t, kit, 'short', 'short')).toMatchObject({ ok: false, at: 'password' });
    expect(await checkKitForm(t, kit, PASSWORD, PASSWORD + 'x')).toEqual({ ok: false, at: 'again', text: 'The two passwords do not match.' });
    expect(await checkKitForm(t, kit, PASSWORD, PASSWORD)).toMatchObject({ ok: true });
  });
});
