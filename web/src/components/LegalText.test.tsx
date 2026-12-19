import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import LegalText, { anchorOf } from './LegalText';

/**
 * The small Markdown the legal texts and the developer guides are written in. The guides have code blocks with blank lines in them, `code`, numbered
 * steps and headings the route description links to by anchor (the server's `apps/guides.ts` makes the same anchors), so a link from a route lands on
 * its section.
 */
const draw = (markdown: string) => renderToStaticMarkup(<MemoryRouter><LegalText markdown={markdown} /></MemoryRouter>);

describe('the guides’ Markdown', () => {
  it('keeps a code block whole across blank lines, as text, and marks code, numbered steps and anchors', () => {
    const html = draw('### 5. A link for an appointment, when it is booked\n\n1. `sig` = sign it.\n2. Send it.\n\n```json\n{ "a": 1 }\n\n<script>x</script>\n```\n\nSee [the step](#4-sending-a-visit).');
    expect(html).toContain('<h3 id="5-a-link-for-an-appointment-when-it-is-booked"');
    expect(html).toContain('<ol');
    expect(html).toContain('<code class="rounded');
    expect(html).toMatch(/<pre[^>]*><code>\{ &quot;a&quot;: 1 \}\n\n&lt;script&gt;x&lt;\/script&gt;<\/code><\/pre>/);
    expect(html).toContain('href="#4-sending-a-visit"');
    expect(html).not.toContain('target="_blank" rel="noopener noreferrer" class="text-brand-600 hover:underline">the step');
  });

  it('loads the server\'s pointers to the repository as pages, and moves to a page of the app within it', () => {
    const html = draw('[setup](/docs) [guide](/developers/clinic-backbone)');
    expect(html).toContain('<a href="/docs" rel="external"');
    const guide = html.match(/<a [^>]*href="\/developers\/clinic-backbone"[^>]*>/)?.[0] ?? '';
    expect(guide).not.toBe('');
    expect(guide).not.toContain('rel="external"');
  });

  it('links only to the app, this page, https or mail, and shows anything else as text', () => {
    const html = draw('[a](javascript:alert(1)) [b](//evil.example/x) [c](https://example.com) [d](mailto:x@example.com)');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('evil.example');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('href="mailto:x@example.com"');
  });

  it('gives every heading of the guides the anchor the server gives it', () => {
    // One rule written twice (the device cannot import the server's file): held to the same text.
    const rule = String.raw`heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')`;
    for (const file of ['../../../server/src/apps/guides.ts', './LegalText.tsx']) expect(fs.readFileSync(path.resolve(__dirname, file), 'utf8')).toContain(rule);
    expect(anchorOf('3. Is the inbox open?')).toBe('3-is-the-inbox-open');
  });
});
