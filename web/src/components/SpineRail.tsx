import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { vertebraPath } from './vertebra';

/**
 * A spine down the left edge of the front page: one vertebra for each section marked `data-rail="Name"` (the sections with one name are one
 * vertebra), widening toward the base as a spine does, with a disc between each pair. The one in view is filled; each is a link to its section.
 * It reads the page's sections once drawn, so a page with fewer than two draws nothing, and it is shown only where the page leaves room beside its
 * column (wider than 1280 px): below that the page is the whole width and has no use for it.
 */
type Stop = { id: string; label: string };

export function SpineRail() {
  const { t, lang } = useI18n();
  const [stops, setStops] = useState<Stop[]>([]);
  const [current, setCurrent] = useState('');

  useEffect(() => {
    let watch: IntersectionObserver | undefined;
    let frame = 0;
    const scan = () => {
      const sections = [...document.querySelectorAll<HTMLElement>('[data-rail]')];
      const list: Stop[] = [];
      sections.forEach((el, i) => {
        if (!el.id) el.id = `section-${i}`;
        if (!list.some(s => s.label === el.dataset.rail)) list.push({ id: el.id, label: el.dataset.rail ?? '' });
      });
      setStops(prev => (prev.length === list.length && prev.every((s, i) => s.id === list[i].id && s.label === list[i].label) ? prev : list));
      // The band across the middle of the screen decides which section is "in view".
      watch?.disconnect();
      watch = new IntersectionObserver(entries => {
        for (const e of entries) if (e.isIntersecting) setCurrent(list.find(s => s.label === (e.target as HTMLElement).dataset.rail)?.id ?? '');
      }, { rootMargin: '-45% 0px -50% 0px' });
      sections.forEach(el => watch?.observe(el));
    };
    scan();
    // A page whose sections arrive after the server has answered (the plans) is read again when they do.
    const main = document.getElementById('main');
    const changes = main ? new MutationObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(scan); }) : undefined;
    if (main) changes?.observe(main, { childList: true, subtree: true });
    return () => { watch?.disconnect(); changes?.disconnect(); cancelAnimationFrame(frame); };
  }, [lang]);

  if (stops.length < 2) return null;
  const go = (id: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(id)?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });
  };
  return (
    <nav aria-label={t('Sections')} className="pointer-events-none fixed inset-y-0 left-0 z-10 hidden w-[72px] items-center justify-center xl:flex">
      <ol className="flex flex-col items-center">
        {stops.map((s, i) => {
          const w = 26 + i * 2.6;
          const here = s.id === current;
          return (
            <li key={s.id} className="flex flex-col items-center">
              <a
                href={`#${s.id}`} onClick={go(s.id)} aria-label={s.label} aria-current={here ? 'true' : undefined}
                className={`group pointer-events-auto relative block rounded-sm transition-colors ${here ? 'text-accent' : 'text-ink/25 hover:text-ink/60 focus-visible:text-ink/60'}`}
              >
                <svg viewBox={`0 0 ${w} 18`} width={w} height={18} aria-hidden="true"><path d={vertebraPath(0, 0, w, 18)} fill="currentColor" /></svg>
                <span className="absolute left-full top-1/2 ml-3 -translate-y-1/2 whitespace-nowrap rounded-sm bg-ink px-2 py-1 text-xs font-medium text-paper opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">{s.label}</span>
              </a>
              {i < stops.length - 1 && <span aria-hidden="true" className="my-[3px] block h-1 rounded-sm bg-ink/15" style={{ width: w * 0.7 }} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
