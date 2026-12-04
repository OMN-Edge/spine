import QRCode from 'qrcode';
import type { CardContent } from 'spine-core/emergency';
import { MARK_PATHS } from './components/Logo';

/**
 * The emergency card as a picture for the phone's lock screen (T-58, DESIGN-6 section 4): made on the device at the screen's own size, nothing
 * sent. The top two fifths stay clear for the phone's clock, the lines sit under it, the code below them, and the foot stays clear for the
 * phone's buttons. The name is always on it; the owner ticks the rest.
 */
export type LockLine = 'allergies' | 'contact' | 'code' | 'medications' | 'conditions' | 'blood';

/** Ticked to begin with: what a helper needs first, and the code (only where the card is online). */
export const LOCK_DEFAULT: LockLine[] = ['allergies', 'contact', 'code'];

/** The lines the picture shows, from the card and the ticks, in the order a helper reads them; an empty line is left out. */
export function lockLines(card: Pick<CardContent, 'allergies' | 'medications' | 'conditions' | 'contacts' | 'blood_type'>, ticked: LockLine[], labels: Record<'allergies' | 'contact' | 'medications' | 'conditions' | 'blood', string>): Array<{ label: string; value: string; alert: boolean }> {
  const on = new Set(ticked);
  const first = card.contacts[0];
  return [
    on.has('allergies') && card.allergies.length > 0 && { label: labels.allergies, value: card.allergies.join(' · '), alert: true },
    on.has('contact') && first && { label: labels.contact, value: [first.name, first.relation && `(${first.relation})`].filter(Boolean).join(' ') + (first.phone ? `\n${first.phone}` : ''), alert: false },
    on.has('medications') && card.medications.length > 0 && { label: labels.medications, value: card.medications.join(' · '), alert: false },
    on.has('conditions') && card.conditions.length > 0 && { label: labels.conditions, value: card.conditions.join(' · '), alert: false },
    on.has('blood') && card.blood_type && { label: labels.blood, value: card.blood_type, alert: false },
  ].filter((x): x is { label: string; value: string; alert: boolean } => !!x);
}

/** Sixteen bits of a text (FNV-1a, folded): enough to notice a change, and too few to say what the text was, since countless others give the same. */
const fold = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (((h >>> 16) ^ h) & 0xffff).toString(16).padStart(4, '0');
};

/**
 * A short mark of what the picture shows, so the page can say when the card has changed since it was made. It stays in this browser after the
 * person signs out, so it holds none of the card's words and not the card's address (SECURITY.md S-86).
 */
export const lockStamp = (name: string, lines: Array<{ value: string }>, code: string | null) => fold([name, ...lines.map(l => l.value), code ?? ''].join('\u0001'));

/** What was kept when the picture was made. An earlier version kept the words themselves: those are replaced by their mark. */
export const madeOf = (kept: { on: string; stamp: string } | null) => (kept && kept.stamp.length > 4 ? { on: kept.on, stamp: fold(kept.stamp) } : kept);

/** The app's dark theme, whichever the person has: a lock screen is read under the phone's white clock. Copies of `palette.js`, which a canvas cannot read (`palette.test.ts`). */
export const LOCK_COLOURS = { ground: '#1d2021', card: '#282828', line: '#3c3836', words: '#ebdbb2', name: '#fbf1c7', label: '#a89984', mark: '#8ec07c', alert: '#fb5a43' };

const SANS = '"Inter Variable", system-ui, sans-serif';
const DISPLAY = 'Literata, Georgia, serif';

function rounded(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** The scale a card is set at so that it ends above `room`: its own size where it fits, else smaller, never under half. */
export function fitScale(heightAt: (scale: number) => number, room: number): number {
  let scale = 1;
  while (scale > 0.5 && heightAt(scale) > room) scale = Math.max(0.5, scale - 0.05);
  return scale;
}

/** Draws the picture as the app looks in the dark: the mark, the name as a heading, the lines in a card with the allergies in red, and the code; returns a PNG. */
export async function drawLockPicture(o: { width: number; height: number; heading: string; name: string; lines: Array<{ label: string; value: string; alert: boolean }>; code: string | null; codeLine: string }): Promise<Blob> {
  const c = LOCK_COLOURS;
  const canvas = document.createElement('canvas');
  canvas.width = o.width; canvas.height = o.height;
  const g = canvas.getContext('2d')!;
  const u = o.width / 390; // the prototype's phone is 390 wide
  // The app's typefaces, with the letters this card needs; a canvas does not wait for one by itself.
  const written = [o.heading, o.name, o.codeLine, ...o.lines.flatMap(l => [l.label, l.value])].join(' ');
  await Promise.all([`500 32px ${DISPLAY}`, `400 16px ${SANS}`, `600 16px ${SANS}`].map(f => document.fonts.load(f, written).catch(() => []))).catch(() => undefined);
  g.fillStyle = c.ground; g.fillRect(0, 0, o.width, o.height);
  /** Words whose line starts `y` down, `size` tall. From the letters' own foot, which every browser puts in one place; their top it does not. */
  const put = (text: string, x: number, y: number, size: number) => g.fillText(text, x, y + size * 0.95);

  const left = 24 * u, width = o.width - 48 * u, top = o.height * 0.344;
  const side = 140 * u, codeTop = o.height - 153 * u - side;
  const wrapped = (text: string, maxWidth: number) => text.split('\n').flatMap(par => {
    const out: string[] = []; let line = '';
    for (const word of par.split(' ')) { const next = line ? `${line} ${word}` : word; if (g.measureText(next).width > maxWidth && line) { out.push(line); line = word; } else line = next; }
    return [...out, line];
  });
  /** The card laid out at a size: what each row holds, and where everything ends. */
  const layout = (scale: number) => {
    const s = u * scale;
    // A card that has to shrink gives up its air before its words.
    const [title, gap, pad] = scale < 1 ? [26, 8, 5] : [32, 12, 11];
    g.font = `500 ${title * s}px ${DISPLAY}`;
    const name = wrapped(o.name, width);
    g.font = `400 ${13 * s}px ${SANS}`;
    const labels = Math.max(74 * s, ...o.lines.map(l => g.measureText(l.label).width)) + 12 * s;
    const rows = o.lines.map(l => { g.font = `${l.alert ? 600 : 400} ${16 * s}px ${SANS}`; const lines = wrapped(l.value, width - 32 * s - labels); return { ...l, lines, height: lines.length * 21 * s + 2 * pad * s }; });
    const card = top + 26 * s + name.length * title * 1.16 * s + gap * s;
    return { s, title, pad, name, labels, rows, card, end: card + rows.reduce((sum, r) => sum + r.height, 0) };
  };
  const at = layout(fitScale(scale => layout(scale).end, (o.code ? codeTop : o.height - 130 * u) - 16 * u));
  const { s, title, pad } = at;

  g.save();
  g.translate(left - 6 * s, top - 2 * s); g.scale((20 * s) / 32, (20 * s) / 32);
  g.fillStyle = c.mark; for (const d of MARK_PATHS) g.fill(new Path2D(d));
  g.restore();
  g.fillStyle = c.label; g.font = `400 ${13 * s}px ${SANS}`; put(o.heading, left + 20 * s, top + 1.5 * s, 13 * s);
  g.fillStyle = c.name; g.font = `500 ${title * s}px ${DISPLAY}`;
  at.name.forEach((line, i) => put(line, left, top + 26 * s + i * title * 1.16 * s, title * s));

  if (at.rows.length > 0) {
    rounded(g, left, at.card, width, at.end - at.card, 8 * u);
    g.fillStyle = c.card; g.fill(); g.strokeStyle = c.line; g.lineWidth = u; g.stroke();
  }
  let y = at.card;
  at.rows.forEach((row, i) => {
    if (i > 0) { g.fillStyle = c.line; g.fillRect(left + 16 * s, y, width - 32 * s, u); }
    g.fillStyle = row.alert ? c.alert : c.label; g.font = `400 ${13 * s}px ${SANS}`; put(row.label, left + 16 * s, y + (pad + 4.4) * s, 13 * s);
    g.fillStyle = row.alert ? c.alert : c.words; g.font = `${row.alert ? 600 : 400} ${16 * s}px ${SANS}`;
    row.lines.forEach((line, n) => put(line, left + 16 * s + at.labels, y + (pad + 1.5) * s + n * 21 * s, 16 * s));
    y += row.height;
  });

  if (o.code) {
    // The code above the phone's two buttons, dark on cream so any camera reads it. Drawn straight onto a canvas: the page's security policy loads no
    // picture from a data: address, so one made that way never arrived.
    const x = (o.width - side) / 2;
    const image = document.createElement('canvas');
    await QRCode.toCanvas(image, o.code, { margin: 2, width: Math.round(side), errorCorrectionLevel: 'M', color: { dark: `${c.ground}ff`, light: `${c.name}ff` } });
    g.save(); rounded(g, x, codeTop, side, side, 8 * u); g.clip(); g.drawImage(image, x, codeTop, side, side); g.restore();
    g.fillStyle = c.label; g.font = `400 ${12.5 * u}px ${SANS}`; g.textAlign = 'center'; put(o.codeLine, o.width / 2, codeTop + side + 10 * u, 12.5 * u); g.textAlign = 'start';
  }
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('the picture could not be made'))), 'image/png'));
}
