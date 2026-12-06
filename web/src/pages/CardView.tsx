import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n';
import { useFormat } from '../format';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { ThemeSwitcher } from '../components/ThemeSwitcher';
import LinkUnavailable from '../components/LinkUnavailable';
import { openPart, sharePassCheck } from '../core/share/keys';
import { DETAIL_LABELS } from '../detailLabels';
import { CARD_LABELS, cardDirection, normaliseCard, cardIsEmpty, type CardContent } from 'spine-core/emergency';
import { isSupportedLanguage } from 'spine-core/languages';
import { languageName } from '../i18n/useTranslation';
import { Loading } from '../components/ui';

const keyName = (id: string) => `spine-card-key:${id}`;

/** The key in the address after the `#`, read once and taken out of the address bar; kept for this tab so a reload still opens it. */
function keyFor(id: string): string | null {
  const hash = window.location.hash.replace(/^#/, '');
  if (/^[A-Za-z0-9_-]{43}$/.test(hash)) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    try { sessionStorage.setItem(keyName(id), hash); } catch { /* a private window: the code is scanned again */ }
    return hash;
  }
  try { return sessionStorage.getItem(keyName(id)); } catch { return null; }
}

/** A card's half: what it says in one language, with that language's own headings. */
export interface CardHalf { language: string; heading: { allergies: string; medicines: string; conditions: string; notes: string } | null; allergies: string[]; medications: string[]; conditions: string[]; notes: string; original: boolean }

/**
 * The card's two halves in the order its reader needs them: the half in the reader's language first, where the card has one, else the card as
 * written (T-53). A card with no second language has one half. The first half's headings are its own language's where they are known, else the page's.
 */
export function cardHalves(card: CardContent, readerLanguage: string): CardHalf[] {
  const original: CardHalf = {
    language: card.language, heading: isSupportedLanguage(card.language) ? CARD_LABELS[card.language] : null,
    allergies: card.allergies, medications: card.medications, conditions: card.conditions, notes: card.notes, original: true,
  };
  if (!card.second) return [original];
  const second: CardHalf = { language: card.second.language, heading: CARD_LABELS[card.second.language], allergies: card.second.allergies, medications: card.second.medications, conditions: card.second.conditions, notes: card.second.notes, original: false };
  return card.second.language === readerLanguage && card.language !== readerLanguage ? [second, original] : [original, second];
}

/** The age on a day, from a whole birth date (YYYY-MM-DD); null for a year alone or a date that is not one (T-55). */
export function ageOn(born: string, today: Date = new Date()): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(born.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const age = today.getUTCFullYear() - y - (today.getUTCMonth() + 1 < mo || (today.getUTCMonth() + 1 === mo && today.getUTCDate() < d) ? 1 : 0);
  return age >= 0 && age < 130 ? age : null;
}

/** Only what a phone can dial: digits, a leading plus and the usual separators. */
const dialable = (phone: string) => (/^\+?[\d\s().-]{3,40}$/.test(phone) ? `tel:${phone.replace(/[^\d+]/g, '')}` : null);

/**
 * What someone sees who scans the owner's emergency card (FR-EMG, SECURITY.md **M-47**): the card, opened in this browser with the key in the
 * address, with no account and no question asked. It says who wrote it, tells the reader what Spine is, in their language, and lets the
 * server know it was opened (a count and a country, for the owner). Nothing here is medical advice.
 */
export default function CardView({ id }: { id: string }) {
  const { t } = useI18n();
  const [card, setCard] = useState<CardContent | null>(null);
  const [state, setState] = useState<'loading' | 'gone' | 'locked'>('loading');

  useEffect(() => {
    let live = true;
    void (async () => {
      const key = keyFor(id);
      if (!key) return live && setState('locked');
      try {
        const res = await fetch(`/api/shared/${encodeURIComponent(id)}/bundle`);
        if (!res.ok) return live && setState('gone');
        const plain = await openPart(key, id, 'card', new Uint8Array(await res.arrayBuffer()));
        if (!live) return;
        setCard(normaliseCard(JSON.parse(new TextDecoder().decode(plain))));
        // Said once the card is open; the owner is told when and from which country, never from which address.
        void sharePassCheck(key, id).then(check => fetch(`/api/shared/${encodeURIComponent(id)}/opened`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ check }) })).catch(() => undefined);
      } catch {
        if (live) setState('locked');
      }
    })();
    return () => { live = false; };
  }, [id]);


  // A card that does not open is said as a link that does not open is: whose it was, what happened and what to do.
  if (state !== 'loading' && !card) return <LinkUnavailable title={t('This card is not available.')} message={state === 'locked' ? t('Scan the code on the card again, or ask its owner.') : t('Its owner may have turned it off.')} />;

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto px-4 py-6">
        <div className="flex justify-end gap-2 mb-4"><LanguageSwitcher list="all" /><ThemeSwitcher /></div>
        {state === 'loading' && !card && <Loading className="text-center text-gray-500" />}
        {card && (
          <CardBody card={card} />
        )}
        <aside className="mt-6 text-xs text-gray-500 text-center">
          <p>{t('Spine keeps a person’s medical records so that only they can open them, and lets them show a doctor exactly what they choose. This card is part of it.')}</p>
          <p className="mt-2"><Link to="/?ref=card" className="underline">{t('Learn about Spine')}</Link></p>
        </aside>
      </div>
    </div>
  );
}

/**
 * The card as whoever opens it reads it: the page a code or the address opens, and the owner's preview before they turn it on, so the preview is what an
 * online reader sees and not the text the offline code holds.
 */
export function CardBody({ card, heading: Name = 'h1' }: { card: CardContent; /** The level of the name: the card's own page has no other first heading; the owner's preview is a part of their page. */ heading?: 'h1' | 'h3' }) {
  const { t, lang } = useI18n();
  const format = useFormat();
  // Allergies in the red the paper uses, to the eye first (T-55).
  const section = (label: string, items: string[], alert = false) => items.length === 0 ? null : (
    <section className={alert ? 'border-l-4 border-red-700 pl-3' : undefined}>
      <h2 className={`text-xs font-semibold uppercase tracking-wide ${alert ? 'text-red-700' : 'text-gray-500'}`}>{label}</h2>
      <ul className={`mt-1 space-y-0.5 ${alert ? 'font-semibold text-red-700' : 'text-gray-900'}`}>{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </section>
  );
  return (
    <article className="bg-white border-2 border-red-500 rounded-lg p-5 space-y-4">
      <header>
        <p className="text-xs font-semibold uppercase tracking-wide text-red-600">{t('Emergency card')}</p>
        <Name className="font-display text-2xl font-normal text-gray-900">{card.name || t('Name not given')}</Name>
        <p className="text-sm text-gray-600">{[card.born && `${t('Born')} ${format.dateOrAsIs(card.born)}${ageOn(card.born) !== null ? ` (${ageOn(card.born)})` : ''}`, card.blood_type && `${t('Blood type')} ${card.blood_type}`].filter(Boolean).join(' · ')}</p>
        {card.checked_on && <p className="mt-1 text-xs text-gray-500">{t('Checked by its owner on {date}', { date: format.date(card.checked_on) })}</p>}
      </header>
      {cardIsEmpty(card) && <p className="text-gray-500">{t('Nothing is written on this card.')}</p>}
      {(() => {
        const halves = cardHalves(card, lang);
        return halves.map((half, n) => {
          // One half reads under the page's headings; of two, each under its own language's, so a half reads whole in one language.
          const words = (halves.length > 1 || !half.original) && half.heading ? half.heading : { allergies: t('Allergies'), medicines: t('Medications'), conditions: t('Conditions'), notes: t('Notes') };
          // Named only where there are two: "In Romanian (Română)", "In English, as written".
          const name = half.language ? `${languageName(half.language, lang)}${languageName(half.language, half.language) !== languageName(half.language, lang) ? ` (${languageName(half.language, half.language)})` : ''}` : '';
          return (
            <div key={half.original ? 'original' : 'second'} lang={half.language || undefined} dir={half.original ? undefined : cardDirection(half.language)} className={`space-y-4 ${n > 0 ? 'border-t border-gray-200 pt-4' : ''}`} data-testid={half.original ? undefined : 'second-language'}>
              {halves.length > 1 && <p lang={lang} dir="auto" className="text-xs text-gray-500">{half.original ? (name ? t('In {language}, as written', { language: name }) : t('As written')) : t('In {language}', { language: name })}</p>}
              {section(words.allergies, half.allergies, true)}
              {section(words.medicines, half.medications)}
              {section(words.conditions, half.conditions)}
              {half.notes && <section><h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{words.notes}</h2><p className="mt-1 text-gray-900 whitespace-pre-wrap">{half.notes}</p></section>}
            </div>
          );
        });
      })()}
      {card.contacts.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('Emergency contacts')}</h2>
          <ul className="mt-1 space-y-1">
            {card.contacts.map((c, i) => {
              const href = dialable(c.phone);
              return <li key={i} className="text-gray-900">{c.name}{c.relation && ` (${c.relation})`}{c.phone && <> · {/* a number to dial is read as one, never broken across lines */}{href ? <a href={href} className="whitespace-nowrap text-brand-600 underline">{c.phone}</a> : <span className="whitespace-nowrap">{c.phone}</span>}</>}</li>;
            })}
          </ul>
        </section>
      )}
      {card.details.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('Identification')}</h2>
          <ul className="mt-1 space-y-0.5 text-gray-900">
            {card.details.map((d, i) => <li key={i}>{d.kind === 'other' ? d.label || t('Something else') : t(DETAIL_LABELS[d.kind])}: {d.value}</li>)}
          </ul>
        </section>
      )}
      <p className="text-xs text-gray-500 border-t border-gray-100 pt-3">{t('The owner of this card wrote it. Check what it says with them, or with a doctor, before you rely on it.')}</p>
    </article>
  );
}
