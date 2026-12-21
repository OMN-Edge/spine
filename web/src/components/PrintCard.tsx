import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CARD_LABELS, cardDirection, type CardContent } from 'spine-core/emergency';
import { isSupportedLanguage } from 'spine-core/languages';
import { drawFace, homePdf, shopPdf } from '../card-pdf';
import { pdfName } from '../page-pdf';
import { saveBlob } from '../save-blob';
import { paperFonts } from '../pdf-style';
import CardQr from './CardQr';
import { LogoMark } from './Logo';
import { useI18n, wordsIn, type LanguageCode } from '../i18n';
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
 * The card is laid out at its real size off the screen and fitted by what is drawn (`card-fit.ts`); `CardPdfButtons` makes a PDF of it as it stands
 * there (`card-pdf.ts`): one page to print at home, or each side on a page of its size for a print shop.
 * Made from the card others read, so a detail that is off is not on the paper.
 */
export default function PrintCard({ card, qr, onFit }: { card: CardContent; qr: { text: string; online: boolean }; onFit?: (left: LeftOut[]) => void }) {
  const { lang } = useI18n();
  const format = useFormat();
  // Each side is one language, every word on it (T-52): the front in the card's own language where it has one, else the page's (a card saved
  // before it kept its language has none); the back of a card in two languages in the second. Not the screens' language beside the card's.
  const frontLanguage: LanguageCode = isSupportedLanguage(card.language) ? card.language : lang;
  const second = card.second;
  const { t, tn } = useMemo(() => wordsIn(frontLanguage), [frontLanguage]);
  const backWords = useMemo(() => (second ? wordsIn(second.language) : { t, tn }), [second, t, tn]);
  const labels = CARD_LABELS[frontLanguage];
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
  const moreFront = plan.omitted.front > 0 ? (qr.online ? tn(plan.omitted.front, '{n} more line: scan the code', '{n} more lines: scan the code') : tn(plan.omitted.front, '{n} more line: scan the code on the back', '{n} more lines: scan the code on the back')) : '';
  // The back's count is in the back's language: the second where the card has two.
  const backSide = two ? backWords : { t, tn };
  // Called through `t` and `tn` by name, as every screen string is, so the translations' checks find them.
  const moreBack = (({ tn }: typeof backSide) => (plan.omitted.back > 0 ? (qr.online ? tn(plan.omitted.back, '{n} more line: scan the code on the front', '{n} more lines: scan the code on the front') : tn(plan.omitted.back, '{n} more line: scan the code', '{n} more lines: scan the code')) : ''))(backSide);
  const sayBack = (({ t }: typeof backSide) => t('This code holds the card. Anyone who sees it can read it.'))(backSide);
  const code = (mm: number) => (
    <div className="card-side" style={{ width: `${mm}mm` }}>
      <p className="card-full">{t('Full card')}</p>
      {/* The code's square is held before its picture is drawn, so the lines are fitted around the size it will have. */}
      <div className="card-qr-box"><CardQr text={qr.text} level={qr.online ? 'M' : 'L'} label={t('Code on the card')} className="card-qr" /></div>
    </div>
  );

  return (
    <div className="print-card" aria-hidden="true">
      <div className="card-strip">
        <div ref={front} className={`card-face card-front${plan.small.front ? ' small' : ''}`} lang={frontLanguage}>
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
            {two ? <p className="card-turn" dir={cardDirection(frontLanguage)}>{turn(t('On the back: {language}', { language: ownName(second.language) }))}</p>
              : plan.moved.length > 0 && <p className="card-turn" dir={cardDirection(frontLanguage)}>{turn(t('Continues on the back'))}</p>}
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
              <div lang={frontLanguage} className="card-part-rows">
                <p className="card-part">{t('Continued from the front')}</p>
                {rows(plan.moved, labels)}
              </div>
            )}
          </dl>
          {moreBack && <p className="card-more">{moreBack}</p>}
          {!qr.online && <p className="card-say">{sayBack}</p>}
        </div>
      </div>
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
    const language = languageName(side === 'first' ? (isSupportedLanguage(card.language) ? card.language : lang) : card.second!.language, lang);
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

/** The card as a PDF: one page to print at home and fold, or each side alone at the size of a bank card for a print shop. */
export function CardPdfButtons({ name, online }: { name: string; online: boolean }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const make = async (layout: 'home' | 'shop') => {
    setBusy(true); setFailed(false);
    try {
      const [front, back] = ['.card-front', '.card-back'].map(side => document.querySelector<HTMLElement>(`.print-card ${side}`)!);
      const sides = { front: await drawFace(front!), back: await drawFace(back!) };
      const title = name ? t('Emergency card for {name}', { name }) : t('Emergency card');
      const pdf = layout === 'shop' ? await shopPdf(sides, title) : await homePdf(sides, title, {
        steps: [t('Cut along the dashed line, fold along the dotted one, then glue or laminate.'), t('Keep it with your ID.')],
        size: t('Print at 100% (“Actual size”): this line should measure 5 cm.'),
        lost: online ? t('Lost it? Make a new code on the emergency card page: the old one stops working.') : null,
      }, await paperFonts());
      saveBlob(pdf, pdfName(title), 'application/pdf');
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" disabled={busy} className="text-brand-600 hover:underline disabled:opacity-50" onClick={() => void make('home')}>{t('PDF to print at home (A4)')}</button>
      <button type="button" disabled={busy} className="text-brand-600 hover:underline disabled:opacity-50" onClick={() => void make('shop')}>{t('PDF for a print shop')}</button>
      {failed && <span role="alert" className="text-red-700">{t('The PDF could not be made. Try again.')}</span>}
    </>
  );
}
