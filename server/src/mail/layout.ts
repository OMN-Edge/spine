import { publicUrl } from 'spine-core/config.js';
import type { InterfaceLanguage } from 'spine-core/languages.js';
import { tm, recipientEmail, recipientLanguage, recipientName, recipientTimeZone, type Recipient } from './i18n.js';
import { mailMoment } from './when.js';
import type { MailMessage } from './types.js';
import { operatorContactSetting } from '../config.js';

/**
 * What an account message says, once: `composeMail` makes the plain-text part and the HTML part from it, so the two cannot drift.
 * Nothing here carries medical content (SECURITY.md P8); the layout is the public pages' own stone, ink and pine (web/tailwind.config.js).
 *
 * The HTML is written for mail clients, not browsers: tables, inline styles, no script, no web font and no image but the mark (below). The dark theme is a `prefers-color-scheme` block for the clients that honour it; the others show the light one.
 */
export interface MailContent {
  /** Who it is for; the account's language, if the mail is written in it, is the message's (i18n.ts). Every string below is already in it. */
  to: Recipient;
  subject: string;
  /** The line an inbox shows beside the subject, hidden in the message itself: what the subject does not say. The first paragraph where none is written. */
  preheader?: string;
  heading: string;
  /** Paragraphs before the button, one string each. */
  intro: string[];
  /** A code to type somewhere else, shown large on its own (the sign-in code). */
  code?: string;
  /**
   * The one thing to do, named for the page it opens (one label for one page in all the mails), or none where there is nothing to do. The URL is also printed
   * under the button, for a client that does not show buttons and for a reader who checks where a link leads before pressing it.
   */
  action?: { label: string; url: string };
  /** Facts about what happened (when, from where), shown as a quiet list. */
  details?: Array<[label: string, value: string]>;
  /** Paragraphs after the button: what to do if it was not the reader, how long a link lasts. */
  outro?: string[];
  /**
   * Why the reader gets it, said in the footer: `account` (something happened to the account: the default), `purchase` (a payment, an invoice, a withdrawal),
   * `news` (the welcome, reminders and the trial's mail, which carry `unsubscribe`, the address that stops them), or `clinic` (someone who works in a clinic's app and has no Spine account).
   */
  kind?: 'account' | 'purchase' | 'news' | 'clinic';
  unsubscribe?: string;
}

/** The site's own colours (web/palette.js: the stone ground, the pine accent, the near-black ink), light here and dark in STYLE: a mail has
 *  no stylesheet of ours, so they are copies, and web/src/palette.test.ts holds them to the palette. */
const PAPER = '#f1f2ee';
const SURFACE = '#fdfdfb';
const TINT = '#e5e9e3';
const INK = '#15221e';
const MUTED = '#4e544f';
const ACCENT = '#1f4a3d';
const LINE = '#dcdfd9';

/** The card's padding plus its border: where its words start, which the mark above it and the footer below it start at too. */
const INSET = '29px';

const SERIF = "Literata, Georgia, 'Times New Roman', serif";
const SANS = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";

/** The address the reader can write to (`SPINE_OPERATOR_CONTACT`), or null where the instance names none. */
export const operatorContact = (): string | null => operatorContactSetting();

/** "When" in the table of facts: where a time is evidence (a sign-in, a change, a card opened, a request), it is a row of its own, not words in a sentence. */
export const whenRow = (to: Recipient, at: string): [string, string] => [tm(recipientLanguage(to), 'When'), mailMoment(recipientLanguage(to), at, recipientTimeZone(to))];

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * The mark is the real logo (web/public/favicon.svg), as two small PNGs on this site's own origin, one in each theme's teal: a mail client
 * strips inline SVG, so a picture is the only way to show it. Opening a message therefore asks this server for them, which it can see in its
 * own log and nobody else can (a mail client that proxies images, as Gmail does, asks once and hides the reader's address).
 * The dark one is shown only where `prefers-color-scheme` is honoured.
 */
const markImg = (file: string, extra: string, cls: string) =>
  `<img class="${cls}" src="${escapeHtml(publicUrl(`/icons/${file}`))}" width="28" height="28" alt="" style="${extra || 'display:block;'}border:0;width:28px;height:28px;">`;
// A function, not a constant: the address comes from the settings, which a process registers after its modules load (the CLI starts that way).
const mark = () => markImg('mail-mark.png', '', 'mk-l') + markImg('mail-mark-dark.png', 'display:none;max-height:0;overflow:hidden;mso-hide:all;', 'mk-d');

// The dark button is the app's (web/palette.js `--button` and `--button-fg` in dark, since 0ad67784): its quiet green with cream words, not the bright
// aqua with dark ones, which was the brightest thing in a dark mail. The address under it stays aqua; the stop link the footer's grey, as in light.
const STYLE = `
  body { margin:0; padding:0; background:${PAPER}; }
  a { color:${ACCENT}; }
  @media (prefers-color-scheme: dark) {
    .bg { background:#1d2021 !important; }
    .card { background:#282828 !important; border-color:#3c3836 !important; }
    .tint { background:#32302f !important; }
    .ink { color:#ebdbb2 !important; }
    .muted { color:#a89984 !important; }
    .rule { border-color:#3c3836 !important; }
    .mk-l { display:none !important; }
    .mk-d { display:block !important; max-height:none !important; }
    .btn { background:#466549 !important; }
    .btn a { color:#fbf1c7 !important; }
    a.link { color:#8ec07c !important; }
    a.stop { color:#a89984 !important; }
  }
`

/**
 * After the preview line, a run of characters a mail program shows as nothing: without it the inbox goes on with the next text it finds in the body (the
 * mark's name, "Spine", the heading, which is the subject again), so the line it shows is the one written for it and no more.
 */
const PREVIEW_STOP = '&#847;&zwnj;&nbsp;'.repeat(90);

/**
 * A line of words as the reader's language sets it: French keeps its high punctuation and its guillemets on the word they belong to (a no-break space, as
 * French type does), so a phone's narrow line never starts with "»" or "?". The text part gets the same.
 */
export function typeset(text: string, lang: InterfaceLanguage): string {
  return lang === 'fr' ? text.replace(/ ([:;?!»])/g, '\u00a0$1').replace(/« /g, '«\u00a0') : text;
}

/**
 * The HTML of a line: escaped, a short hyphenated word kept whole ("e-mail", "Spine-Konto" broke at the hyphen on a phone; a long one, "Zwei-Faktor-Anmeldung", may
 * still break, or it pushes the word before it onto a line alone), and the last two words held together so a
 * paragraph never ends on one short word alone.
 */
export function setLine(text: string, lang: InterfaceLanguage, hold = true): string {
  // The last space first: once a word is wrapped in a span, the line's last space would be the span's own. A heading holds nothing: it is a few words, and
  // holding its last two together left its first ones alone ("Had an / appointment lately?").
  const escaped = escapeHtml(typeset(text, lang));
  return (hold ? escaped.replace(/ (\S{1,12})$/u, '&nbsp;$1') : escaped).replace(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)+/gu, word => (word.length <= 14 ? `<span style="white-space:nowrap;">${word}</span>` : word));
}

function paragraph(text: string, lang: InterfaceLanguage): string {
  return `<p class="ink" style="margin:0 0 16px;font:400 16px/1.6 ${SANS};color:${INK};">${setLine(text, lang)}</p>`;
}

/** Why the reader gets this mail, in the footer, and how to reach the people who run Spine: the same lines in the HTML and the text. */
function footerLines(c: MailContent, lang: InterfaceLanguage): string[] {
  const why = c.kind === 'purchase'
    ? tm(lang, 'You get this email because of a purchase on your Spine account.')
    : c.kind === 'news'
      ? tm(lang, 'You get this email because you have a Spine account.')
      : c.kind === 'clinic'
        ? tm(lang, 'You get this email because you use a clinic’s app that keeps its records with Spine.')
        : tm(lang, 'You get this email because it is about your Spine account.');
  const contact = operatorContact();
  return [why, tm(lang, 'Spine never puts what is in your records in an email.'), ...(contact ? [tm(lang, 'Questions? Write to {contact}.', { contact })] : [])];
}

/** "Hello Ana," above the first sentence, where the account has a name; nothing where it has none. */
const greeting = (c: MailContent, lang: InterfaceLanguage): string[] => {
  const name = recipientName(c.to);
  return name ? [tm(lang, 'Hello {name},', { name })] : [];
};

export function renderHtml(c: MailContent, lang: InterfaceLanguage = recipientLanguage(c.to)): string {
  const details = c.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="rule" style="margin:4px 0 20px;border-top:1px solid ${LINE};">${c.details
        .map(
          ([label, value]) =>
            `<tr><td class="muted rule" style="padding:10px 0;border-bottom:1px solid ${LINE};font:400 14px/1.4 ${SANS};color:${MUTED};white-space:nowrap;padding-right:16px;vertical-align:top;">${escapeHtml(label)}</td>` +
            `<td class="ink rule" style="padding:10px 0;border-bottom:1px solid ${LINE};font:500 14px/1.4 ${SANS};color:${INK};">${escapeHtml(value)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const code = c.code
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;"><tr><td class="tint" style="background:${TINT};border-radius:6px;padding:14px 22px;">` +
      `<span class="ink" style="font:600 30px/1.2 ${MONO};letter-spacing:0.18em;color:${INK};">${escapeHtml(c.code)}</span></td></tr></table>`
    : '';
  const action = c.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 12px;"><tr>` +
      `<td class="btn" style="border-radius:6px;background:${ACCENT};">` +
      `<a href="${escapeHtml(c.action.url)}" style="display:inline-block;padding:12px 22px;font:500 15px/1 ${SANS};color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(c.action.label)}</a>` +
      `</td></tr></table>` +
      `<p class="muted" style="margin:0 0 ${c.outro?.length ? 24 : 16}px;font:400 13px/1.5 ${SANS};color:${MUTED};">${setLine(tm(lang, 'Or paste this address into your browser:'), lang)}<br><a class="link" href="${escapeHtml(c.action.url)}" style="color:${ACCENT};word-break:break-all;">${escapeHtml(c.action.url)}</a></p>`
    : '';
  const stop = c.unsubscribe
    ? `<br><a class="stop" href="${escapeHtml(c.unsubscribe)}" style="color:${MUTED};">${escapeHtml(tm(lang, 'Stop these emails'))}</a>`
    : '';
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escapeHtml(c.subject)}</title><style>${STYLE}</style></head>
<body class="bg" style="margin:0;padding:0;background:${PAPER};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${escapeHtml(c.preheader ?? c.intro[0] ?? '')}${PREVIEW_STOP}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" class="bg" style="background:${PAPER};"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
<tr><td style="padding:0 0 20px ${INSET};"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
<td valign="middle" style="padding-right:10px;">${mark()}</td>
<td valign="middle" class="ink" style="font:400 22px/1 ${SERIF};letter-spacing:-0.01em;color:${INK};">Spine</td></tr></table></td></tr>
<tr><td class="card" style="background:${SURFACE};border:1px solid ${LINE};border-radius:8px;padding:32px 28px;">
<h1 class="ink" style="margin:0 0 18px;font:400 26px/1.25 ${SERIF};letter-spacing:-0.01em;hyphens:auto;-webkit-hyphens:auto;color:${INK};">${setLine(c.heading, lang, false)}</h1>
${[...greeting(c, lang), ...c.intro].map(p => paragraph(p, lang)).join('\n')}${code}${details}${action}${(c.outro ?? []).map(p => paragraph(p, lang)).join('\n')}
</td></tr>
<tr><td class="muted" style="padding:20px ${INSET} 0;font:400 12px/1.6 ${SANS};color:${MUTED};text-align:left;">${footerLines(c, lang).map(l => setLine(l, lang)).join('<br>')}${stop}</td></tr>
</table></td></tr></table>
</body></html>`;
}

/** The plain-text part: the same words in order, from the heading (some mails say what happened in it alone), the link on a line of its own so a client makes it tappable, then the footer. */
export function renderText(c: MailContent, lang: InterfaceLanguage = recipientLanguage(c.to)): string {
  const parts = [c.heading, ...greeting(c, lang), ...c.intro];
  if (c.code) parts.push(c.code);
  if (c.details?.length) parts.push(c.details.map(([label, value]) => tm(lang, '{label}: {value}', { label, value })).join('\n'));
  if (c.action) parts.push(c.action.url);
  parts.push(...(c.outro ?? []));
  parts.push(['--', ...footerLines(c, lang), ...(c.unsubscribe ? [`${tm(lang, 'Stop these emails')}: ${c.unsubscribe}`] : [])].join('\n'));
  return `${parts.map(p => typeset(p, lang)).join('\n\n')}\n`;
}

/** Where the mail program's own "unsubscribe" posts (RFC 8058): the same token as the footer's link, in the path, since a mail program posts no body we could read it from. */
export const oneClickUnsubscribe = (link: string): string | null => {
  const token = link.split('#')[1];
  return token ? publicUrl(`/api/mail/unsubscribe/${encodeURIComponent(token)}`) : null;
};

export function composeMail(c: MailContent): MailMessage {
  const replyTo = operatorContact();
  const oneClick = c.unsubscribe ? oneClickUnsubscribe(c.unsubscribe) : null;
  return {
    to: recipientEmail(c.to), subject: c.subject, text: renderText(c), html: renderHtml(c),
    ...(replyTo ? { replyTo } : {}),
    ...(oneClick ? { unsubscribe: { url: oneClick } } : {}),
  };
}
