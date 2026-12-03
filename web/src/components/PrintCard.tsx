import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CARD_LABELS, cardDirection, type CardContent } from 'spine-core/emergency';
import { isSupportedLanguage } from 'spine-core/languages';
import CardQr from './CardQr';
import { LogoMark } from './Logo';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { languageName } from '../i18n/useTranslation';
import { DETAIL_LABELS } from '../detailLabels';
import { fitBack, fitFront, leftOut, startPlan, twoLanguages, type CardPlan, type CardRow, type Kind, type LeftOut } from '../card-fit';

/** An item of a row, with a contact's phone number kept on one line: a number broken across two is misread or misdialled. */
function Item({ item, phones }: { item: string; phones: string[] }) {
  const phone = phones.find(p => p && item.endsWith(p));
  if (!phone) return <>{item}</>;
  return <>{item.slice(0, item.length - phone.length)}<span className="card-phone">{phone}</span></>;
}

/** A language's name in itself, capitalised ("Română"), for the back's captions. */
const ownName = (code: string) => { const name = languageName(code, code); return name.charAt(0).toLocaleUpperCase(code) + name.slice(1); };

/** The curved arrow that says "turn the card", a drawing so it prints the same in every typeface; mirrored on a card set right to left. */
const TURN = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>;

/** The foot's words with the arrow after the last of them, the two kept on one line when the words wrap. */
const turn = (text: string) => { const at = text.lastIndexOf(' ') + 1; return <>{text.slice(0, at)}<span className="card-turn-end">{text.slice(at)}{TURN}</span></>; };

/** The most a card is measured and changed before it is printed as it is: more steps than any card has lines. */
const MAX_STEPS = 200;

/**
 * The card on paper, the size of a bank card (85.6 by 54 mm, landscape), as chosen (T-52, DESIGN-6 section 3). The front: "Emergency card", the
 * name, born and blood, then the rows (allergies in red, medicines, conditions, whom to call, the ticked details, notes), the words wrapping
 * around the 20 mm code that opens the card in the top corner under "Full card"; whole lines only. The back is words only. A card in one language
 * continues there in whole rows ("Continues on the back", with an arrow); a card in two languages is one language a side, the back the second, nothing mixed
 * (the owner, 2026-11-26), and the front says which ("On the back: Română"). A face that is still full takes a smaller type, then leaves lines
 * out and counts them, and the page is told what was left out (`onFit`), to say so before it is printed. Without a card online the code that holds the whole card is on the back at 30 mm.
 * The card is laid out at its real size off the screen and fitted by what is drawn (`card-fit.ts`). Printed one of two ways (`printCard`):
 *  - at home: a page (A4 or Letter) with numbered steps, a 5 cm line to check the printer kept the size, and the card to cut out and fold,
 *    front and back joined along a long edge inside one dashed line to cut, a dotted line to fold along, the back upside down so it reads the
 *    right way once folded behind the front;
 *  - for a print shop: each side alone on a page of exactly its size, with no line, so the PDF a browser saves is what a card printer prints.
 * Made from the card others read, so a detail that is off is not on the paper.
 */
export default function PrintCard({ card, qr, onFit }: { card: CardContent; qr: { text: string; online: boolean }; onFit?: (left: LeftOut[]) => void }) {
  const { t } = useI18n();
  const format = useFormat();
  const labels = CARD_LABELS[isSupportedLanguage(card.language) ? card.language : 'en'];
  const second = card.second;
  const [firstRows, secondRows] = useMemo((): [CardRow[], CardRow[]] => [
    [
      { kind: 'allergies', items: card.allergies }, { kind: 'medicines', items: card.medications }, { kind: 'conditions', items: card.conditions },
      { kind: 'contact', items: card.contacts.map(c => [c.name, c.relation && `(${c.relation})`, c.phone].filter(Boolean).join(' ')) },
      { kind: 'id', items: card.details.filter(d => d.on_card).map(d => `${d.kind === 'other' ? d.label || t('Something else') : t(DETAIL_LABELS[d.kind])} ${d.value}`) },
      { kind: 'notes', items: card.notes ? [card.notes] : [] },
    ],
    second ? [{ kind: 'allergies', items: second.allergies }, { kind: 'medicines', items: second.medications }, { kind: 'conditions', items: second.conditions }, { kind: 'notes', items: second.notes ? [second.notes] : [] }] : [],
  ], [card, second, t]);
  const start = useMemo(() => startPlan(firstRows, secondRows), [firstRows, secondRows]);
  const [plan, setPlan] = useState<CardPlan>(start);
  const [steps, setSteps] = useState(0);
  const front = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  // A new card starts again from every line on the front.
  const seen = useRef(start);
  if (seen.current !== start) { seen.current = start; setPlan(start); setSteps(0); }

  // Measured as drawn: while a face's lines run past its foot, one more step of the fitting rule.
  useLayoutEffect(() => {
    if (!front.current || !back.current) return;
    if (foot.current) front.current.style.setProperty('--foot', `${foot.current.getBoundingClientRect().height}px`);
    for (const face of [front.current, back.current]) {
      const widest = Math.max(0, ...[...face.querySelectorAll('dt')].map(dt => { const r = document.createRange(); r.selectNodeContents(dt); return r.getBoundingClientRect().width; }));
      if (widest > 0) face.style.setProperty('--label', `${Math.ceil(widest) + 2}px`);
    }
    const next = steps >= MAX_STEPS ? null : (overflows(front.current) ? fitFront(plan) : null) ?? (overflows(back.current) ? fitBack(plan) : null);
    if (next) { setPlan(next); setSteps(s => s + 1); } else onFit?.(leftOut(start, plan));
  }, [plan, steps]);

  const heading = (kind: Kind, words: typeof labels): string =>
    kind === 'allergies' ? words.allergies : kind === 'medicines' ? words.medicines : kind === 'conditions' ? words.conditions : kind === 'notes' ? words.notes : kind === 'contact' ? t('Contact') : t('ID');
  const rows = (list: CardRow[], words: typeof labels) => list.map(r => (
    <div key={r.kind} className={r.kind === 'allergies' ? 'card-row card-alert' : 'card-row'}>
      <dt>{heading(r.kind, words)}</dt>
      <dd>{r.items.map((item, j) => <Fragment key={j}>{j > 0 && ' · '}<Item item={item} phones={card.contacts.map(c => c.phone)} /></Fragment>)}</dd>
    </div>
  ));
  const two = twoLanguages(plan) && !!second;
  // What a face left out is counted on it, and says where the code is.
  const moreFront = plan.omitted.front > 0 ? (qr.online ? t('+{n} more: scan the code', { n: plan.omitted.front }) : t('+{n} more: scan the code on the back', { n: plan.omitted.front })) : '';
  const moreBack = plan.omitted.back > 0 ? (qr.online ? t('+{n} more: scan the code on the front', { n: plan.omitted.back }) : t('+{n} more: scan the code', { n: plan.omitted.back })) : '';
  const code = (mm: number) => (
    <div className="card-side" style={{ width: `${mm}mm` }}>
      <p className="card-full">{t('Full card')}</p>
      {/* The code's square is held before its picture is drawn, so the lines are fitted around the size it will have. */}
      <div className="card-qr-box"><CardQr text={qr.text} level={qr.online ? 'M' : 'L'} label={t('Code on the card')} className="card-qr" /></div>
    </div>
  );

  return (
    <div className="print-card" aria-hidden="true">
      <div className="card-sheet">
        <p className="card-sheet-brand"><LogoMark className="card-mark" /><span>Spine</span></p>
        <h1>{card.name ? t('Emergency card for {name}', { name: card.name }) : t('Emergency card')}</h1>
        <ol>
          <li>{t('Print this page at 100% (“Actual size”), not “Fit to page”. The line below should measure 5 cm; if it does not, print it again.')}</li>
          <li>{t('Cut the card out along the dashed line.')}</li>
          <li>{t('Fold it along the dotted line, with the printed sides facing out.')}</li>
          <li>{t('Glue the two halves together, or laminate the card.')}</li>
          <li>{t('Keep it with your ID, where a helper looks first. Print another for the other places you might need it: inside a riding jacket, in the bag you always carry, in the car’s glove box.')}</li>
        </ol>
        <div className="card-ruler"><span className="card-ruler-line" /><span>5 cm</span></div>
      </div>
      <div className="card-strip">
        <div ref={front} className={`card-face card-front${plan.small.front ? ' small' : ''}`} lang={card.language || undefined}>
          {qr.online && code(20)}
          <p className="card-head">{t('Emergency card')}</p>
          {card.name && <p className="card-name">{card.name}</p>}
          {(card.born || card.blood_type) && (
            <p className="card-vital">{card.born && <span><b>{t('Born')}</b>{card.born}</span>}{card.blood_type && <span><b>{t('Blood')}</b>{card.blood_type}</span>}</p>
          )}
          <dl className="card-rows">{rows(plan.front, labels)}</dl>
          {moreFront && <p className="card-more">{moreFront}</p>}
          {/* A card in two languages is one a side: the front says which is on the back; a card in one says that it continues there. */}
          <div ref={foot} className="card-foot">
            {two ? <p className="card-turn" dir={cardDirection(card.language)}>{turn(t('On the back: {language}', { language: ownName(second.language) }))}</p>
              : plan.moved.length > 0 && <p className="card-turn" dir={cardDirection(card.language)}>{turn(t('Continues on the back'))}</p>}
            <p className="card-brand front-brand">{card.checked_on && <span className="card-checked">{t('Checked {date}', { date: format.date(card.checked_on) })}</span>}<LogoMark className="card-mark" /><span>Spine</span></p>
          </div>
        </div>
        <div ref={back} className={`card-face card-back${plan.small.back ? ' small' : ''}`}>
          {!qr.online && code(30)}
          <dl className="card-rows">
            {two && (
              <div lang={second.language} dir={cardDirection(second.language)} className="card-part-rows">
                <p className="card-part">{ownName(second.language)}</p>
                {rows(plan.second, CARD_LABELS[second.language])}
              </div>
            )}
            {!two && plan.moved.length > 0 && (
              <div lang={card.language || undefined} className="card-part-rows">
                <p className="card-part">{t('Continued from the front')}</p>
                {rows(plan.moved, labels)}
              </div>
            )}
          </dl>
          {moreBack && <p className="card-more">{moreBack}</p>}
          {!qr.online && <p className="card-say">{t('This code holds the card. Anyone who sees it can read it.')}</p>}
        </div>
      </div>
      <p className="card-sheet-foot">{t('Anyone who reads the card reads what is on it. If you lose it, make a new code on the emergency card page: the old one stops working.')}</p>
    </div>
  );
}

/** What the printed card leaves out, said on the card's page beside its print buttons, before anything is printed: row by row, of each language. */
export function CardFitNotice({ left, card, online }: { left: LeftOut[]; card: Pick<CardContent, 'language' | 'second'>; online: boolean }) {
  const { t, tn, lang } = useI18n();
  if (left.length === 0) return null;
  // The rows called what the paper calls them, in the page's language.
  const words = CARD_LABELS[isSupportedLanguage(lang) ? lang : 'en'];
  const names: Record<Kind, string> = { allergies: words.allergies, medicines: words.medicines, conditions: words.conditions, contact: t('Contact'), id: t('ID'), notes: words.notes };
  const two = !!card.second?.language;
  const lines = (['first', 'second'] as const).flatMap(side => {
    const rows = left.filter(x => x.side === side);
    const n = rows.reduce((sum, x) => sum + x.n, 0);
    if (n === 0) return [];
    const what = rows.map(x => `${names[x.kind]} (${x.n})`).join(', ');
    if (!two) return [tn(n, 'The printed card leaves out {n} line: {what}.', 'The printed card leaves out {n} lines: {what}.', { what })];
    const language = languageName(side === 'first' ? card.language || 'en' : card.second!.language, lang);
    return [tn(n, 'The printed card leaves out {n} line on its side in {language}: {what}.', 'The printed card leaves out {n} lines on its side in {language}: {what}.', { what, language })];
  });
  const then = two ? t('A card in one language has room for more, on its back.') : online ? t('Whoever scans the code on it reads all of it.') : '';
  return <div role="status" className="text-xs text-amber-800 space-y-0.5">{lines.map(line => <p key={line}>{line}</p>)}{then && <p>{then}</p>}</div>;
}

/** Whether a face's lines run past its foot (its bottom padding is where the foot line and the mark are). */
function overflows(face: HTMLElement): boolean {
  const box = face.getBoundingClientRect();
  if (box.height === 0) return false;
  const pad = parseFloat(getComputedStyle(face).paddingBottom) || 0;
  const bottoms = [...face.querySelectorAll('.card-row, .card-more, .card-side, .card-part, .card-vital, .card-name')].map(n => n.getBoundingClientRect().bottom);
  return bottoms.length > 0 && Math.max(...bottoms) > box.bottom - pad + 0.5;
}

/** Prints only the card: at home (a page with the steps and the card to fold) or for a print shop (one side to a page of the card's size). */
export function printCard(layout: 'home' | 'shop' = 'home', named = ''): void {
  document.body.classList.add('printing-card', `printing-${layout}`);
  // The page's title is what a saved PDF is named after: "Emergency card for Ana Exemplu", in the page's language (T-57).
  const title = document.title;
  if (named) document.title = named;
  // For a print shop every page is the card's own size. The stylesheet says so with a named page; this says it to a browser that does not
  // know named pages, for this print only.
  const size = layout === 'shop' ? document.head.appendChild(Object.assign(document.createElement('style'), { textContent: '@page { size: 85.6mm 54mm; margin: 0; }' })) : null;
  const done = () => { document.body.classList.remove('printing-card', 'printing-home', 'printing-shop'); size?.remove(); document.title = title; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  // A browser that prints without telling us (some do) must not leave the page marked.
  setTimeout(done, 2000);
}
