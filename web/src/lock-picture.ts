import QRCode from 'qrcode';
import type { CardContent } from 'spine-core/emergency';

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

/** Draws the picture: pine ground, white type, allergies in red; returns a PNG. */
export async function drawLockPicture(o: { width: number; height: number; heading: string; name: string; lines: Array<{ label: string; value: string; alert: boolean }>; code: string | null; codeLine: string }): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = o.width; canvas.height = o.height;
  const g = canvas.getContext('2d')!;
  const u = o.width / 390; // the prototype's phone is 390 wide
  g.fillStyle = '#12241f'; g.fillRect(0, 0, o.width, o.height);
  const left = 28 * u, right = o.width - 28 * u;
  let y = o.height * 0.355;
  const font = (size: number, weight = 400) => `${weight} ${size * u}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const wrapped = (text: string, maxWidth: number) => text.split('\n').flatMap(par => {
    const out: string[] = []; let line = '';
    for (const word of par.split(' ')) { const next = line ? `${line} ${word}` : word; if (g.measureText(next).width > maxWidth && line) { out.push(line); line = word; } else line = next; }
    return [...out, line];
  });
  g.textBaseline = 'top';
  g.fillStyle = '#ff8f85'; g.font = font(13, 700); g.fillText(o.heading, left, y); y += 20 * u;
  g.fillStyle = '#f4f4f1'; g.font = font(30, 700);
  for (const line of wrapped(o.name, right - left)) { g.fillText(line, left, y); y += 34 * u; }
  y += 10 * u;
  const labelWidth = 94 * u;
  for (const l of o.lines) {
    g.font = font(13, l.alert ? 700 : 400); g.fillStyle = l.alert ? '#ff8f85' : 'rgba(244,244,241,0.7)';
    g.fillText(l.label, left, y + 3 * u);
    g.font = font(17, l.alert ? 700 : 400); g.fillStyle = l.alert ? '#ffb4ab' : '#f4f4f1';
    for (const line of wrapped(l.value, right - left - labelWidth)) { g.fillText(line, left + labelWidth, y); y += 21 * u; }
    y += 10 * u;
  }
  if (o.code) {
    // The code above the phone's two buttons, on white so any camera reads it.
    const side = 150 * u, x = (o.width - side) / 2, top = o.height - 150 * u - side;
    const url = await QRCode.toDataURL(o.code, { margin: 2, width: Math.round(side), errorCorrectionLevel: 'M' });
    const image = new Image(); image.src = url; await image.decode();
    g.fillStyle = '#ffffff'; g.fillRect(x, top, side, side); g.drawImage(image, x, top, side, side);
    g.fillStyle = 'rgba(244,244,241,0.8)'; g.font = font(13); g.textAlign = 'center'; g.fillText(o.codeLine, o.width / 2, top + side + 10 * u); g.textAlign = 'start';
  }
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('the picture could not be made'))), 'image/png'));
}
