import { useId } from 'react';
import { vertebraPath } from './vertebra';

/**
 * One vertebral body, small, as the mark that stands beside a person who answers and never beside the assistant (stage 10): filled for what has happened
 * (an answer came), part filled for what is awaited (a person reads it), an outline for what is to come. Decoration beside real words, hidden from
 * assistive technology.
 */
export default function VertebraMark({ state = 'done', className = 'h-[11px] w-[18px]' }: { state?: 'done' | 'waiting' | 'ahead'; className?: string }) {
  const clip = `vm-${useId().replace(/:/g, '')}`;
  const d = vertebraPath(1, 1, 30, 17);
  const filled = state === 'done' ? 1 : state === 'waiting' ? 0.45 : 0;
  return (
    <svg viewBox="0 0 32 19" className={`block shrink-0 ${className}`} aria-hidden="true" focusable="false">
      <defs><clipPath id={clip}><path d={d} /></clipPath></defs>
      <path d={d} className="fill-white" />
      <g clipPath={`url(#${clip})`}><rect x={0} y={1 + 17 * (1 - filled)} width={32} height={17 * filled} fill="rgb(var(--vertebra))" /></g>
      <path d={d} fill="none" stroke="rgb(var(--vertebra-line))" strokeWidth={1.5} />
    </svg>
  );
}
