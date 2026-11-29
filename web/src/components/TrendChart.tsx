import { Link } from 'react-router-dom';
import type { TrendPoint } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/**
 * A value over time, drawn as SVG: a line through the points, the printed reference range as a
 * shaded band, and each point coloured by whether it was low, high or in range. No chart library:
 * this is one shape, and a Pi should not load a dependency for it.
 *
 * The same points are in a table beside it (the caller's job), so the chart is never the only way
 * to read them. Each point links to the document it came from.
 */

const W = 640;
const H = 260;
const PAD = { left: 52, right: 16, top: 26, bottom: 34 };

/** The lowest the axis goes: never below zero for values that are all zero or more (a count, a level), which cannot be negative. */
export function axisFloor(yMin: number, values: number[]): number {
  return values.every(v => v >= 0) ? Math.max(0, yMin) : yMin;
}

/** A step that gives a few round tick values across a span: 1, 2, 5 times a power of ten. */
function niceStep(span: number, targetTicks: number): number {
  const rough = span / targetTicks;
  const power = 10 ** Math.floor(Math.log10(rough));
  const unit = rough / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

// The palette's colours (web/palette.js), so each theme draws its own.
const colour = (flag: string | null) => `rgb(var(--c-${flag === 'high' ? 'red-600' : flag === 'low' ? 'amber-600' : 'brand-500'}))`;

/** A point's mark: a triangle up for a high value, down for a low one, a dot in range. The shape says it where the colour cannot: to red-green
 *  colour blindness a high point and one in range differ only in how light they are, and a value can be out of its own range inside the band. */
export function markPath(flag: string | null, x: number, y: number): string | null {
  if (flag !== 'high' && flag !== 'low') return null;
  const s = flag === 'high' ? 1 : -1;
  const at = (dx: number, dy: number) => `${(x + dx).toFixed(1)},${(y + s * dy).toFixed(1)}`;
  return `M${at(0, -8)} L${at(7, 4.5)} L${at(-7, 4.5)} Z`;
}

// A value known only to its month ("2026-03") sits at the start of that month.
const day = (iso: string) => Date.parse(`${iso.length === 7 ? `${iso}-01` : iso}T00:00:00Z`);
const format = (n: number) => String(Number(n.toFixed(3)));

export default function TrendChart({ points, unit, documentHref = id => `/documents/${id}` }: { points: TrendPoint[]; unit: string | null; documentHref?: (documentId: string) => string }) {
  const { t: tr } = useI18n();
  const dates = useFormat();
  const drawn = points.filter(p => p.charted && p.value_num !== null && p.taken_on);
  if (drawn.length === 0) return null;

  const xs = drawn.map(p => day(p.taken_on!));
  const ys = drawn.map(p => p.value_num!);

  // The range of the newest value: what a reader compares against today.
  const latest = drawn[drawn.length - 1];
  const low = latest.ref_low;
  const high = latest.ref_high;

  const yValues = [...ys, ...(low !== null ? [low] : []), ...(high !== null ? [high] : [])];
  let yMin = Math.min(...yValues);
  let yMax = Math.max(...yValues);
  if (yMin === yMax) { yMin -= 1; yMax += 1; }
  const step = niceStep(yMax - yMin, 4);
  const pad = (yMax - yMin) * 0.12;
  yMin = axisFloor(Math.floor((yMin - pad) / step) * step, yValues);
  yMax = Math.ceil((yMax + pad) / step) * step;

  let xMin = Math.min(...xs);
  let xMax = Math.max(...xs);
  if (xMin === xMax) { xMin -= 15 * 86_400_000; xMax += 15 * 86_400_000; } // one point sits in the middle

  const px = (x: number) => PAD.left + ((x - xMin) / (xMax - xMin)) * (W - PAD.left - PAD.right);
  const py = (y: number) => PAD.top + (1 - (y - yMin) / (yMax - yMin)) * (H - PAD.top - PAD.bottom);

  const ticks: number[] = [];
  for (let t = Math.ceil(yMin / step) * step; t <= yMax + step / 1e6; t += step) ticks.push(Number(t.toFixed(10)));

  const line = drawn.map(p => `${px(day(p.taken_on!)).toFixed(1)},${py(p.value_num!).toFixed(1)}`).join(' ');
  const first = drawn[0].taken_on!;
  const last = latest.taken_on!;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={tr('{n} values from {from} to {to}{unit}. A table of the values follows.', { n: drawn.length, from: dates.date(first), to: dates.date(last), unit: unit ? `, ${tr('in {unit}', { unit })}` : '' })}>
      {low !== null || high !== null ? (
        <rect
          x={PAD.left} width={W - PAD.left - PAD.right}
          y={py(high ?? yMax)} height={Math.max(0, py(low ?? yMin) - py(high ?? yMax))}
          className="fill-green-100" opacity={0.7}
        >
          <title>{tr('Reference range {low} to {high}{unit}', { low: low !== null ? format(low) : '…', high: high !== null ? format(high) : '…', unit: unit ? ` ${unit}` : '' })}</title>
        </rect>
      ) : null}

      {ticks.map(t => (
        <g key={t}>
          <line x1={PAD.left} x2={W - PAD.right} y1={py(t)} y2={py(t)} className="stroke-gray-200" strokeWidth={1} />
          <text x={PAD.left - 8} y={py(t) + 4} textAnchor="end" fontSize={11} className="fill-gray-500">{format(t)}</text>
        </g>
      ))}
      {unit && <text x={PAD.left - 44} y={12} fontSize={11} className="fill-gray-400">{unit}</text>}

      <text x={PAD.left} y={H - 10} fontSize={11} className="fill-gray-500">{dates.date(first)}</text>
      {first !== last && <text x={W - PAD.right} y={H - 10} textAnchor="end" fontSize={11} className="fill-gray-500">{dates.date(last)}</text>}

      {drawn.length > 1 && <polyline points={line} fill="none" stroke="rgb(var(--c-brand-400))" strokeWidth={2} strokeLinejoin="round" />}

      {drawn.map(p => {
        const x = px(day(p.taken_on!)), y = py(p.value_num!);
        const title = <title>{`${p.value_text}${p.unit ? ` ${p.unit}` : ''} · ${p.taken_on}${p.taken_on!.length === 7 ? ` (${tr('month only')})` : ''}${p.document_title ? ` · ${p.document_title}` : ''}`}</title>;
        const path = markPath(p.flag, x, y);
        return (
          <Link key={p.id} to={documentHref(p.document_id)}>
            {path
              ? <path d={path} fill={colour(p.flag)} className="stroke-white" strokeWidth={2} strokeLinejoin="round">{title}</path>
              : <circle cx={x} cy={y} r={5.5} fill={colour(p.flag)} className="stroke-white" strokeWidth={2}>{title}</circle>}
          </Link>
        );
      })}
    </svg>
  );
}
