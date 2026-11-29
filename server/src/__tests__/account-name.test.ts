import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, loginAs } from './helpers/app.js';
import { createTestUser } from './helpers/seed.js';
import { getAccountsStore } from 'spine-core/store/index.js';

/** The account holder's own name: the app sends the name of the person in the records marked "Me", and nobody else's. */

let app: Awaited<ReturnType<typeof buildTestApp>>;
const EMAIL = 'name@spine.test';
beforeEach(async () => { app = await buildTestApp({ accounts: { registration: 'open' } }); });
afterEach(async () => { await app.close(); });

const setName = (cookie: string | undefined, name: unknown) => app.inject({ method: 'PUT', url: '/api/account/name', payload: { name } as object, headers: cookie ? { cookie } : {} });

describe('the account holder’s name', () => {
  it('is kept as sent, spaces tidied, and cleared', async () => {
    const { id } = await createTestUser(EMAIL);
    const cookie = await loginAs(app, EMAIL);
    expect((await getAccountsStore().users.findById(id))?.display_name ?? null).toBeNull();
    expect((await setName(cookie, '  Maria   Exemplu ')).json()).toEqual({ ok: true, name: 'Maria Exemplu' });
    expect((await getAccountsStore().users.findById(id))?.display_name).toBe('Maria Exemplu');
    expect((await setName(cookie, null)).statusCode).toBe(200);
    expect((await getAccountsStore().users.findById(id))?.display_name).toBeNull();
  });

  it('needs a session and refuses what is not a name', async () => {
    await createTestUser(EMAIL);
    expect((await setName(undefined, 'Maria')).statusCode).toBe(401);
    const cookie = await loginAs(app, EMAIL);
    for (const bad of ['', '   ', 'x'.repeat(81), 5, {}, undefined, '<b>Maria</b>', 'Ma\u0000ria']) expect((await setName(cookie, bad)).statusCode).toBe(400);
  });
});
