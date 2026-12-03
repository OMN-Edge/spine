import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api';
import { stopRecordsAccess } from './stop-access';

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
