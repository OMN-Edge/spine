import { useEffect, useId, useState, type ReactNode } from 'react';
import { vertebraPath } from './vertebra';

/**
 * A payment's receipt drawn as a short spine, for the page a person comes back to after paying: one vertebral body for each fact, in the
 * order it happens, with a disc between two and the dotted axis running on below the last, since the plan goes on.
 *
 *   done     solid: it has happened (the payment, the invoice once it is made)
 *   waiting  part filled, breathing: asked for and not here yet
 *   ahead    an outline: it is to come (the renewal)
 *
 * The one motion of its page: a body that is done fills from the bottom and its words come with it, each fact a little after the one
 * above, once; a body that was waiting fills the rest of the way when its fact arrives. It is the timeline's vertebra (`SpineLog.tsx`)
 * drawn larger; like it, the drawing is decoration around real text, hidden from assistive technology.
 */
export interface ReceiptFact { id: string; state: 'done' | 'waiting' | 'ahead'; children: ReactNode }

// Drawn in these units, and scaled by `--u` (two thirds on a phone, one and a third on a wide screen), so the bodies, the discs and the axis keep their proportions.
const COLUMN = 72;
const BODY_HEIGHT = 30;
const GAP = 34; // between two facts; the disc sits in the middle of it
const DISC_HEIGHT = 7;
const STAGGER_MS = 240;
const u = (units: number) => `calc(var(--u) * ${units}px)`;

/** Slightly wider down the column, as real vertebrae are. */
const bodyWidth = (index: number) => 52 + Math.min(index, 4) * 4;

function Fact({ fact, index, last }: { fact: ReceiptFact; index: number; last: boolean }) {
  // Empty at the first paint and full from the next, so a fact that is already so when the page is drawn still fills before the eye.
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setDrawn(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const clip = `receipt-${useId().replace(/:/g, '')}`;
  const width = bodyWidth(index);
  const d = vertebraPath((COLUMN - width) / 2, 1, width, BODY_HEIGHT);
  const filled = fact.state === 'done' ? (drawn ? 1 : 0) : fact.state === 'waiting' ? 0.4 : 0;
  const delay = `${index * STAGGER_MS}ms`;
  const discWidth = ((width + bodyWidth(index + 1)) / 2) * 0.82;
  return (
    <li className="relative flex items-center" style={{ gap: u(22) }}>
      {!last && (
        <span
          aria-hidden="true"
          className="absolute rounded-full bg-brand-200"
          style={{ left: u((COLUMN - discWidth) / 2), width: u(discWidth), height: u(DISC_HEIGHT), bottom: u(-(GAP + DISC_HEIGHT) / 2) }}
        />
      )}
      <svg viewBox={`0 0 ${COLUMN} ${BODY_HEIGHT + 2}`} className="block h-auto shrink-0" style={{ width: u(COLUMN) }} aria-hidden="true" focusable="false">
        <defs><clipPath id={clip}><path d={d} /></clipPath></defs>
        <path d={d} className="fill-gray-50" />
        <g clipPath={`url(#${clip})`}>
          <rect
            x={0} y={1} width={COLUMN} height={BODY_HEIGHT} fill="rgb(var(--vertebra))"
            className={`origin-bottom transition-transform duration-700 ease-out [transform-box:fill-box] motion-reduce:transition-none ${fact.state === 'waiting' ? 'animate-pulse motion-reduce:animate-none' : ''}`}
            style={{ transform: `scaleY(${filled})`, transitionDelay: fact.state === 'done' ? delay : undefined }}
          />
        </g>
        <path d={d} fill="none" stroke="rgb(var(--vertebra-line))" strokeWidth={1.5} />
      </svg>
      <div className={`min-w-0 flex-1 transition-opacity duration-700 motion-reduce:transition-none ${drawn ? 'opacity-100' : 'opacity-0'}`} style={{ transitionDelay: delay }}>{fact.children}</div>
    </li>
  );
}

export default function ReceiptSpine({ facts }: { facts: ReceiptFact[] }) {
  return (
    <ol className="relative flex flex-col [--u:0.667] sm:[--u:1] lg:[--u:1.333]" style={{ gap: u(GAP) }}>
      {/* the axis: from the first body down through the last and on, fading: the plan goes on */}
      <span
        aria-hidden="true"
        className="absolute -bottom-10 top-4 border-l-2 border-dotted border-brand-300 [mask-image:linear-gradient(to_bottom,black_60%,transparent)] lg:-bottom-56"
        style={{ left: `calc(var(--u) * ${COLUMN / 2}px - 1px)` }}
      />
      {facts.map((fact, index) => <Fact key={fact.id} fact={fact} index={index} last={index === facts.length - 1} />)}
    </ol>
  );
}
