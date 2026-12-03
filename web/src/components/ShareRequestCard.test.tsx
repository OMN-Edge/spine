import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ShareRequest } from '../api';
import { I18nProvider } from '../i18n';
import ShareRequestCard from './ShareRequestCard';

/** A browser asking to open a link is let in only after its code was compared (SECURITY.md S-40, S-82). Invented request. */
const draw = (code: string | null) => renderToStaticMarkup(
  <I18nProvider><ShareRequestCard onDecided={() => {}} request={{ id: 'r', share_link_id: 'l', link_label: 'Invented', link_active: true, status: 'pending', note: null, ip_address: null, requested_at: '2026-12-01T10:00:00Z', decided_at: null, code } as unknown as ShareRequest} /></I18nProvider>,
);

describe('a request to open a link', () => {
  it('cannot be approved before its code was compared, nor where it has none', () => {
    for (const code of ['ABCD-1234', null]) expect(draw(code)).toMatch(/<button disabled=""[^>]*>Approve</);
    expect(draw(null)).not.toMatch(/<button disabled=""[^>]*>Deny</);
  });
});
