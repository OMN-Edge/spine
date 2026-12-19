import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { endSharesWith } from './Doctors';
import { rememberAnswered, unanswered, type LinkRequest } from './Clinics';

const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

describe('ending what a patient shared with a doctor', () => {
  it('tries every link and says when one could not be ended, instead of showing it ended', async () => {
    const revoke = vi.fn(async (id: string) => { if (id === 'link-0002') throw new Error('offline'); });
    expect(await endSharesWith([{ share_id: 'link-0001' }, { share_id: 'link-0002' }, { share_id: 'link-0003' }], revoke)).toBe(false);
    expect(revoke).toHaveBeenCalledTimes(3);
    expect(await endSharesWith([{ share_id: 'link-0001' }], async () => undefined)).toBe(true);
  });
});

describe('the actions of a connection with a doctor or a clinic', () => {
  it('say when they fail: no handler is left to throw past the screen', () => {
    for (const file of ['./Doctors.tsx', './Clinics.tsx']) {
      expect(source(file)).not.toMatch(/onClick=\{async/);
      expect(source(file)).not.toMatch(/revoke\([^)]*\)\.catch\(\(\) => undefined\)/);
    }
    // A clinic's request and a doctor's ask, answered: the failure is said.
    expect(source('./Clinics.tsx')).toMatch(/onChanged\(\);\n {4}\} catch \(err\) \{\n {6}if \(sent\) \{[^]*?\n {6}\}\n {6}setError\(/);
    expect(source('./Doctors.tsx')).toMatch(/onAnswered\(r\.connection\?\.id \?\? null\); \} catch \(err\) \{\n {6}setError\(/);
    expect(source('./Clinics.tsx')).toContain('if (!key) { setError(');
  });
});

describe('a clinic’s request answered when marking it taken then fails', () => {
  const stored = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) } });
  const request = (delivery: string) => ({ inbox: { id: 'inbox-0001' }, delivery, clinic: { name: 'Clinica Exemplu' }, hours: 2, note: '', at: '2026-12-01T10:00:00.000Z' }) as unknown as LinkRequest;

  it('is not offered again, so a second press cannot give a second link, and is marked taken at a later round', async () => {
    rememberAnswered('delivery-0001');
    const take = vi.fn(async () => { throw new Error('offline'); });
    expect((await unanswered([request('delivery-0001'), request('delivery-0002')], take)).map(r => r.delivery)).toEqual(['delivery-0002']);
    expect(take).toHaveBeenCalledWith('inbox-0001', 'delivery-0001');
    // Taken at last: forgotten here, so a later request with another delivery is not hidden by it.
    expect((await unanswered([request('delivery-0001')], async () => undefined)).map(r => r.delivery)).toEqual([]);
    expect(JSON.parse(stored.get('spine.inbox-answered')!)).toEqual([]);
  });

  it('says the answer was sent, not that it was not', () => {
    const clinics = source('./Clinics.tsx');
    expect(clinics).toMatch(/if \(sent\) \{\n {8}rememberAnswered\(r\.delivery\);\n {8}setNote\(t\('Your answer was sent\./);
    expect(clinics).toContain('setRequests(await unanswered(waiting));');
    expect(clinics).toContain('!held.includes(r.delivery)');
  });
});

describe('counts in the words of doctors and clinics', () => {
  it('are said in the form that fits the number (one, and Romanian’s three forms), not one sentence for every number', () => {
    const counted: Array<[string, string]> = [
      ['../../inbox-intake.ts', "'{clinic} sent {n} documents of a visit on {date}. They are being read.'"],
      ['./Clinics.tsx', "'{clinic} asks for a link for the visit, for {n} hours'"],
      ['../../pages/Practice.tsx', "'You asked {n} people who sent you a link to connect. They appear here if they say yes.'"],
      ['./ShareWithDoctor.tsx', "'I shared {n} documents with you.'"],
    ];
    for (const [file, other] of counted) {
      expect(source(file), file).toContain(`', ${other}`);
      expect(source(file), file).toMatch(new RegExp(`tn\\([\\w.]+, '[^']+', ${other.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
  });
});

describe('a conversation', () => {
  it('loads with the connection as it is now: its pin arrives after the first load, and an old one would read as a changed key', () => {
    const thread = source('./Thread.tsx');
    expect(thread).toContain('loading.current = latest.current().finally(');
    expect(thread).toContain('latest.current = async () => {');
    expect(thread).not.toContain('eslint-disable-line react-hooks/exhaustive-deps');
  });
});
