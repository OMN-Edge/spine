import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api';
import { allowRecordsAccess, stopRecordsAccess } from './stop-access';

/** Stop on the records card: the conversation is told the access ended only when the link was ended. */
describe('ending support’s access to the records', () => {
  const deps = (revoke: () => Promise<unknown>) => ({ revoke: vi.fn(revoke), endAccess: vi.fn(async () => undefined), say: vi.fn(async () => undefined) });

  it('ends the link, then marks it and says so', async () => {
    const d = deps(async () => undefined);
    await stopRecordsAccess('link-1', d);
    expect(d.revoke).toHaveBeenCalledWith('link-1');
    expect(d.endAccess).toHaveBeenCalledTimes(1);
    expect(d.say).toHaveBeenCalledTimes(1);
  });

  it('says nothing when the link could not be ended: it still opens, and Stop can be pressed again', async () => {
    const d = deps(async () => { throw new ApiError('the server did not answer', 503); });
    await expect(stopRecordsAccess('link-1', d)).rejects.toThrow();
    expect(d.endAccess).not.toHaveBeenCalled();
    expect(d.say).not.toHaveBeenCalled();
  });

  it('takes a link that is no longer there as ended', async () => {
    const d = deps(async () => { throw new ApiError('not found', 404); });
    await stopRecordsAccess('link-1', d);
    expect(d.say).toHaveBeenCalledTimes(1);
  });
});

/** Allow on the records card: the server knows of the share before anyone has its key, and what fails leaves nothing open (SECURITY.md S-119). */
describe('letting support read the records', () => {
  const run = async (fails: string | null) => {
    const did: string[] = [];
    const step = (name: string) => async () => { did.push(name); if (name === fails) throw new ApiError('not found', 404); };
    const done = await allowRecordsAccess({ share: async () => ({ id: 'link-1' }), record: step('record'), grant: step('grant'), endAccess: step('end'), revoke: step('revoke') }).then(() => true, () => false);
    return { did, done };
  };

  it('tells the server of the share before its key is sent', async () => {
    expect(await run(null)).toEqual({ did: ['record', 'grant'], done: true });
  });

  it('sends no key when the server could not be told, and ends the share when either fails', async () => {
    expect(await run('record')).toEqual({ did: ['record', 'end', 'revoke'], done: false });
    expect(await run('grant')).toEqual({ did: ['record', 'grant', 'end', 'revoke'], done: false });
  });
});
