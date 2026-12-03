import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { DemoWayOut } from './DemoBanner';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const draw = (registration: 'open' | 'operator' | 'approval', fromAccount = false) =>
  renderToStaticMarkup(<MemoryRouter><DemoWayOut registration={registration} fromAccount={fromAccount} /></MemoryRouter>);

/** A visitor in the demo has no account: the way out is to one, in the words this instance has for getting one. */
describe('where the demo banner leads', () => {
  it('is to making an account where anyone can', () => {
    const html = draw('open');
    expect(text(html)).toBe('Create an account');
    expect(html).toContain('href="/register"');
  });

  it('is to asking for one where accounts are approved', () => {
    const html = draw('approval');
    expect(text(html)).toBe('Ask for an account');
    expect(html).toContain('href="/register"');
  });

  it('is to signing in only where an account cannot be asked for here', () => {
    const html = draw('operator');
    expect(text(html)).toBe('Sign in');
    expect(html).toContain('href="/login"');
  });

  it('is back to the records for someone who opened the demo from their account', () => {
    const html = draw('open', true);
    expect(text(html)).toBe('Back to your records');
    expect(html).toContain('href="/"');
  });
});
