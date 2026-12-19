import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import ChooseRecords from './ChooseRecords';
import EndConnection from './EndConnection';

const page = readFileSync(new URL('../../pages/Practice.tsx', import.meta.url), 'utf8');

/** A patient who shares more than one thing: the doctor sees each and chooses, where before only the one that ends last opened. */
describe('choosing which share to open', () => {
  it('lists each share with what it holds and until when, and a way back', () => {
    const html = renderToStaticMarkup(<ChooseRecords name="Ana Exemplu" onPick={() => undefined} onClose={() => undefined} shares={[
      { grant: { share_id: 's1', wrapped_key: 'w', ends_at: '2026-04-03T09:30:00.000Z' }, what: { kind: 'documents', count: 3 } },
      { grant: { share_id: 's2', wrapped_key: 'w', ends_at: '2026-03-04T11:30:00.000Z' }, what: { kind: 'visit' } },
      { grant: { share_id: 's3', wrapped_key: 'w', ends_at: '2026-03-05T11:30:00.000Z' }, what: { kind: 'all' } },
      { grant: { share_id: 's4', wrapped_key: 'w', ends_at: '2026-03-06T11:30:00.000Z' }, what: null },
    ]} />);
    expect(html).toContain('More than one thing is shared with you now. Choose what to open.');
    for (const words of ['3 chosen documents', 'Today’s visit', 'Everything', 'Something they shared', 'Cancel']) expect(html).toContain(words);
    expect(html.match(/Shared until/g)).toHaveLength(4);
  });

  it('is offered by "Open records" in both places that have it: the patients’ list and a conversation', () => {
    expect(page.match(/= useOpenRecords\(\)/g)).toHaveLength(2);
    expect(page.match(/\{chooser\(p\)\}|\{chooser\(current\)\}/g)).toHaveLength(2);
    expect(page).toContain('if (p.grants.length === 1)');
  });

  it('starts clean in another conversation and after an ending: no list of shares from before, no late answer landing there', () => {
    expect(page).toContain('useEffect(() => { setEnding(null); setEndFailure(null); reset(); }, [id, reset]);');
    expect(page).toContain("choosing?.patient.id !== p.id || p.state !== 'open' ? null");
    expect(page).toContain('if (mine === turn.current) setChoosing({ patient: p, shares });');
  });

  it('is offered under a shared message only while the connection is open and something is shared (it did nothing after an ending)', () => {
    expect(page).toContain("onOpenRecords={current.state === 'open' && current.grants.length > 0 ? () => void open(current) : undefined}");
  });
});

/** The doctor ends a connection (M-60): the server allowed it and the key-change warning told the doctor to, but no screen offered it. */
describe('ending a connection from the doctor’s side', () => {
  it('says what it does before it is done, with the red button of a confirmed ending and a way back', () => {
    const html = renderToStaticMarkup(<EndConnection busy={false} onEnd={() => undefined} onCancel={() => undefined} />);
    expect(html).toContain('The patient will no longer be able to write to you, and Open records will no longer open what they shared.');
    expect(html).toContain('They cannot connect with you again.');
    expect(html).toMatch(/<button[^>]*class="[^"]*bg-red-600[^"]*"[^>]*>End the connection<\/button>/);
    expect(html).toContain('Cancel');
  });

  it('is asked quietly in a conversation’s header first, and a failure is said on the conversation’s alert line', () => {
    expect(page).toMatch(/onClick=\{\(\) => setEnding\(current\.id\)\} className="text-sm text-gray-600 hover:underline">\{t\('End the connection'\)\}/);
    expect(page).toContain('<EndConnection ');
    expect(page).toContain('api.connections.end(p.id)');
    expect(page).toContain('{(failure || endFailed) && <p role="alert"');
  });
});
