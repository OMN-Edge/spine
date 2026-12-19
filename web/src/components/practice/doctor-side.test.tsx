import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import ChooseRecords from './ChooseRecords';
import EndConnection from './EndConnection';
import { askingPractice } from './AskToConnect';
import { DoctorRows, DoctorView } from './Doctors';
import type { OwnPractice, PatientConnection } from '../../api';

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

  it('is outlined under each shared message, as in the conversation’s header and the patients’ list: one filled button on a screen (docs/design.md, "Shapes")', () => {
    const thread = readFileSync(new URL('./Thread.tsx', import.meta.url), 'utf8');
    expect(thread).toContain("className={`mt-2 ${action({ kind: 'outlined', size: 'sm' })}`}>{t('Open records')}</button>");
    expect(page.match(/action\(\{ kind: 'outlined', size: 'sm' \}\)\}>\{t\('Open records'\)\}/g)).toHaveLength(2);
  });
});

/** The doctor ends a connection (M-60): the server allowed it and the key-change warning told the doctor to, but no screen offered it. */
describe('ending a connection from the doctor’s side', () => {
  it('says what it does before it is done, with the red button of a confirmed ending and a way back', () => {
    const html = renderToStaticMarkup(<EndConnection busy={false} onEnd={() => undefined} onCancel={() => undefined} />);
    expect(html).toContain('The patient will no longer be able to write to you, and Open records will no longer open what they shared.');
    expect(html).toContain('They cannot connect with you again.');
    // Exact about when the links stop: the patient's device ends them, the next time it opens Spine.
    expect(html).toContain('The links themselves stop opening the next time the patient opens Spine, when their device ends them.');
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

/** The doctor ended the connection and the patient's device could not end a link shared with them: the panel says so and keeps it listed as live. */
describe('the patient’s panel after a doctor’s ending', () => {
  const doctor = { slug: 'abcdefghij', title: 'Dr.', name: 'Ioana Exemplu', practises: 'Dentist', hours: '', places: [], languages: [], about: '', photo: null, register: null, public_key: null };
  const connection = (grants: Array<{ share_id: string; ends_at: string }>) => ({
    id: 'c1', state: 'ended', via: 'code', created_at: '2026-12-01T09:00:00.000Z', ended_at: '2026-12-02T09:00:00.000Z', last_at: null, last_mine: false, unread: false, pin: null, doctor, grants,
  }) as unknown as PatientConnection;

  it('says a link still live with a try again, and lists the doctor as still seeing it', () => {
    const live = connection([{ share_id: 'link-0001', ends_at: '2026-12-30T10:00:00.000Z' }]);
    const panel = renderToStaticMarkup(<DoctorView connection={live} startSharing={false} onChanged={() => undefined} />);
    expect(panel).toMatch(/role="alert"[^>]*><span[^>]*>The connection has ended, but what you shared with Dr\. Ioana Exemplu could not be ended and stays open to them until /);
    expect(panel).toContain('>Try again</button>');
    const rows = renderToStaticMarkup(<DoctorRows connections={[live]} asks={[]} current={null} onOpen={() => undefined} onAsk={() => undefined} />);
    expect(rows).toContain('Sees what you shared until');
    expect(rows).not.toContain('No longer connected');
  });

  it('says every link ended once none is left, however it ended (by the device, or by Spine when the practice was closed or its account deleted)', () => {
    const done = connection([]);
    const panel = renderToStaticMarkup(<DoctorView connection={done} startSharing={false} onChanged={() => undefined} />);
    expect(panel).not.toContain('could not be ended');
    expect(panel).toContain('The connection has ended, and nothing you shared with Dr. Ioana Exemplu opens for them any more.');
    expect(renderToStaticMarkup(<DoctorRows connections={[done]} asks={[]} current={null} onOpen={() => undefined} onAsk={() => undefined} />)).toContain('No longer connected');
  });
});

/** A doctor reads a link of a patient already connected with the practice: "Ask to connect" asked for what they have. */
describe('the ask on a patient’s link', () => {
  const practice = { state: 'open', name: 'Ioana Exemplu', title: 'Dr.' } as unknown as OwnPractice;
  const reader = (p: OwnPractice | null, connected: boolean | 'fails') => ({
    mine: async () => ({ practice: p }),
    linkPatient: async () => { if (connected === 'fails') throw new Error('offline'); return { connected }; },
  });

  it('is not offered when the link’s patient is connected with this practice', async () => {
    expect(await askingPractice('share-0001', reader(practice, true))).toBeNull();
  });

  it('is offered to an open practice the patient is not connected with, and when the question fails (as before)', async () => {
    expect(await askingPractice('share-0001', reader(practice, false))).toBe(practice);
    expect(await askingPractice('share-0001', reader(practice, 'fails'))).toBe(practice);
  });

  it('is offered to nobody without an open practice', async () => {
    expect(await askingPractice('share-0001', reader({ ...practice, state: 'review' } as OwnPractice, false))).toBeNull();
    expect(await askingPractice('share-0001', reader(null, false))).toBeNull();
  });
});
