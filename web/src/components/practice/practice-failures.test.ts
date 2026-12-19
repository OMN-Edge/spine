import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { endSharesWith } from './Doctors';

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
    expect(source('./Clinics.tsx')).toMatch(/onChanged\(\);\n {4}\} catch \(err\) \{\n {6}setError\(/);
    expect(source('./Doctors.tsx')).toMatch(/onAnswered\(r\.connection\?\.id \?\? null\); \} catch \(err\) \{\n {6}setError\(/);
    expect(source('./Clinics.tsx')).toContain('if (!key) { setError(');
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
