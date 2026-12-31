import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { helpTopic } from 'spine-core/help';
import { PLANS } from 'spine-core/billing/plans';
import Landing from './Landing';
import HowItWorks from './HowItWorks';
import Protection from './Protection';
import Families, { FamiliesPage } from './Families';
import ForDoctors from './ForDoctors';
import Developers from './Developers';
import Encryption from './Encryption';
import SecurityChecks from './SecurityChecks';
import Trust from './Trust';
import { EnglishOnly } from './LegalPage';
import { PricingPage } from './Pricing';
import { I18nProvider } from '../i18n';
import italian from '../i18n/it.json';
import { SHARED_PAGE_IT } from '../components/PublicDrawings';
import type { Pricing as PricingData } from '../api';

/**
 * The pages a visitor reads before an account: each opens on its own title inside the one header and footer, offers the demo as the
 * first step, and links to the others. What the instance allows (registration, plans) arrives from the server after the first draw, so
 * the first draw is the closed instance with no plans: no sign-up and no prices are offered before the server has said so.
 */
// What the pages read while they are drawn, and nothing more: the theme the page has, whether the device prefers dark, and the address's
// query (a `ref` passed on to the sign-up). There is no DOM in these tests, so these three are given.
Object.assign(globalThis, {
  document: { documentElement: { getAttribute: () => null } },
  window: { matchMedia: () => ({ matches: false }), location: { search: '' } },
});

const render = (page: JSX.Element, path = '/') => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>);

/** A page as a browser that remembers a language draws it: the provider reads the choice from where the app keeps it. */
const renderIn = (lang: string, page: JSX.Element, path = '/') => {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => lang, setItem: () => {} }, configurable: true });
  try { return render(<I18nProvider>{page}</I18nProvider>, path); } finally { Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true }); }
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const main = (html: string) => /<main[^>]*>(.*)<\/main>/s.exec(html)?.[1] ?? '';
const words = (html: string) => text(html).match(/\S+/g)?.length ?? 0;

const PAGES = [
  { name: 'the front page', page: <Landing />, path: '/', title: 'All your medical records, in one place only you can open.' },
  { name: 'how it works', page: <HowItWorks />, path: '/how-it-works', title: 'How Spine works' },
  { name: 'protection', page: <Protection />, path: '/protection', title: 'How your records are protected' },
  { name: 'families', page: <Families />, path: '/families', title: 'Spine for families' },
  { name: 'encryption', page: <Encryption />, path: '/encryption', title: 'Encryption, in detail' },
  { name: 'security checks', page: <SecurityChecks />, path: '/security-checks', title: 'Security checks' },
];

describe('the pages before an account', () => {
  for (const { name, page, path, title } of PAGES) {
    describe(name, () => {
      const html = render(page, path);

      it('opens on its own title, once', () => {
        expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
        expect(text(html)).toContain(title);
      });

      it('sits in the one header and footer, with every page and every rule a link away', () => {
        for (const href of ['/how-it-works', '/protection', '/families', '/encryption', '/for-doctors', '/login', '/privacy', '/terms', '/purpose', '/refunds', '/trust']) {
          expect(html).toContain(`href="${href}"`);
        }
        expect(html).toContain('href="#main"');
      });

      it('offers the demo first, and no sign-up or prices before the server says they exist', () => {
        expect(text(html)).toContain('Try the demo');
        expect(html).not.toContain('href="/register');
        expect(html).not.toContain('href="/pricing"');
      });
    });
  }

  it('explains with the help the assistant gives, word for word, so the two cannot drift apart', () => {
    const page = text(render(<HowItWorks />, '/how-it-works'));
    for (const id of ['grouping', 'checking', 'assistant', 'sharing']) {
      for (const paragraph of helpTopic(id)!.paragraphs) expect(page).toContain(paragraph);
    }
    expect(page).toContain(helpTopic('password')!.question);
  });

  it('tells a family what deleting the account does to the people let in', () => {
    expect(text(render(<Families />, '/families'))).toContain('If you delete your account, everyone you let in loses the records too.');
  });

  it('names Spine’s support among those who can read the records, and on what terms, on both security pages', () => {
    expect(text(render(<Protection />, '/protection'))).toContain('Only if you allow it, when they ask in a conversation you started: a copy of your records to read, for 24 hours or until you end it.');
    expect(text(render(<Encryption />, '/encryption'))).toContain('If you let them read your records, your device makes a share for them, as for a doctor, and seals its key to the one who asked.');
  });

  it('says the relay sees what passes through it, and does not promise it cannot', () => {
    expect(text(render(<Protection />, '/protection'))).toContain('The relay does see the text while it passes through.');
  });

  it('names the attacks first, then the three stages every version goes through, and the front page links to it', () => {
    const page = text(render(<SecurityChecks />, '/security-checks'));
    for (const heading of ['The attacks it is built to resist', 'On every change', 'Before every release', 'At release']) expect(page).toContain(heading);
    expect(page.indexOf('The attacks it is built to resist')).toBeLessThan(page.indexOf('On every change'));
    expect(render(<Landing />, '/')).toContain('href="/security-checks"');
  });

  it('calls that page by one name: on the page, on the two that link to it, and in the footer, which says who it is for', () => {
    expect(render(<SecurityChecks />, '/security-checks')).toMatch(/<h1[^>]*>Security checks<\/h1>/);
    for (const page of [<Landing />, <Protection />]) expect(render(page)).toMatch(/href="\/security-checks"[^>]*>Security checks</);
    expect(/<footer.*<\/footer>/s.exec(render(<Landing />))?.[0]).toMatch(/href="\/security-checks"[^>]*>Security checks, for specialists</);
  });

  it('draws a link to the repository as it draws a link inside the app, so none of them reads as plain text', () => {
    const links = [...(/See for yourself.*?<\/section>/s.exec(render(<SecurityChecks />, '/security-checks'))?.[0] ?? '').matchAll(/<a [^>]*class="([^"]+)"[^>]*>([^<]+)</g)];
    expect(links.map(l => l[2])).toEqual(['The full security record', 'Open the code', 'How your records are protected', 'How to check this app']);
    expect(new Set(links.map(l => l[1])).size).toBe(1);
  });

  it('puts a section’s heading in the margin, but for the sections whose drawing or table takes the whole width', () => {
    const above = [<HowItWorks />, <Families />, <Protection />, <Encryption />, <SecurityChecks />, <Trust />].flatMap(page =>
      [...render(page).matchAll(/<section [^>]*data-rail="[^"]*"[^>]*>\s*<div[^>]*>\s*<h2 class="([^"]*)">([^<]+)</g)].filter(m => !m[1].includes('lg:col-span-4')).map(m => m[2]));
    expect(above).toEqual(['A child’s records', 'Who can see what', 'At a glance', 'The attacks it is built to resist', 'How it stays that way']);
  });

  it('says who can see what before it says how, on the page about protection', () => {
    const html = render(<Protection />, '/protection');
    expect(html.indexOf('id="who-can-see"')).toBeGreaterThan(0);
    expect(html.indexOf('id="who-can-see"')).toBeLessThan(html.indexOf('Locked on your device'));
  });

  it('ends each page on one closing, the same on all of them', () => {
    for (const page of [<HowItWorks />, <Families />, <Protection />, <Encryption />, <SecurityChecks />, <Trust />]) {
      const html = main(render(page));
      expect(text(html).match(/See it with invented records first\./g)).toHaveLength(1);
      expect(text(html).match(/Try the demo/g)).toHaveLength(1);
    }
  });

  it('says above a legal text that it is in English, in the reader’s language, and nothing to a reader of English', () => {
    expect(render(<EnglishOnly />)).toBe('');
    expect(text(renderIn('ro', <EnglishOnly />))).toContain('Acest text este disponibil doar în engleză.');
    expect(text(renderIn('de', <EnglishOnly />))).toContain('Diesen Text gibt es nur auf Englisch.');
    // The screens of a reader of Italian are in English, as the text is.
    expect(renderIn('it', <EnglishOnly />)).toBe('');
  });

  it('says under the headline what Spine is and what it is not, before the page asks for anything', () => {
    const page = text(render(<Landing />, '/'));
    const line = 'Spine is software for keeping, organising and sharing your own documents. It does not diagnose and does not give medical advice.';
    expect(page).toContain(line);
    expect(page.indexOf('All your medical records')).toBeLessThan(page.indexOf(line));
    expect(page.indexOf(line)).toBeLessThan(page.indexOf('Try the demo'));
  });
});

/**
 * The front page's opening drawing: a lab report in a language the reader of these screens would call foreign, and what was read from it in
 * theirs, with the other languages to choose from. One drawing, so no language sees the same pair twice, and the number in the reading is
 * written as that language writes it. Everything on the paper is invented.
 */
describe('the front page shows a paper read in another language', () => {
  const reading = (html: string) => text(/<ul lang="[a-z]+" aria-live="polite">.*?<\/ul>/s.exec(html)?.[0] ?? '');
  const pressed = (html: string, name: string) => new RegExp(`aria-pressed="(true|false)"[^>]*>${name}<`).exec(html)?.[1];

  it('opens on a Romanian report read in English, with the other languages as buttons and the paper’s own left out', () => {
    const html = render(<Landing />, '/');
    expect(html).toContain('<article lang="ro"');
    for (const printed of ['Clinica Aurora, laborator', 'Hemoglobină', '13,4 g/dL']) expect(text(html)).toContain(printed);
    expect(text(html)).toContain('Read from this page, in');
    for (const read of ['Haemoglobin', '13.4 g/dL', 'Ferritin', 'Low', 'Page 1']) expect(reading(html)).toContain(read);
    expect(pressed(html, 'English')).toBe('true');
    for (const other of ['Italiano', 'Deutsch', 'Français']) expect(pressed(html, other)).toBe('false');
    expect(pressed(html, 'Română')).toBeUndefined();
    // Drawn on the sheet, the chosen language is in the sheet's stamp, not the page's accent (docs/design.md, "Two grounds").
    expect(/<button[^>]*class="([^"]*)"[^>]*aria-pressed="true"|<button[^>]*aria-pressed="true"[^>]*class="([^"]*)"/.exec(html)?.slice(1).join('')).toContain('bg-accent-stamp text-snow');
  });

  it('writes the number as the language of the reading does, under a paper that prints a comma', () => {
    for (const lang of ['ro', 'de', 'fr']) {
      const read = reading(renderIn(lang, <Landing />));
      expect(read).toContain('13,4 g/dL');
      expect(read).not.toContain('13.4');
    }
  });

  it('shows a reader of Romanian a paper that is not in Romanian, read in Romanian', () => {
    const html = renderIn('ro', <Landing />);
    expect(html).toContain('<article lang="it"');
    for (const printed of ['Centro Medico Aurora, laboratorio', 'Referto di analisi', 'Emoglobina']) expect(text(html)).toContain(printed);
    expect(text(html)).not.toContain('Buletin de analize medicale');
    for (const read of ['Hemoglobină', 'Feritină', 'Scăzut', 'Pagina 1']) expect(reading(html)).toContain(read);
    expect(pressed(html, 'Română')).toBe('true');
    expect(pressed(html, 'Italiano')).toBeUndefined();
  });

  it('shows a reader of German the Romanian paper read in German, once', () => {
    const html = renderIn('de', <Landing />);
    expect(html).toContain('<article lang="ro"');
    for (const read of ['Hämoglobin', 'Niedrig', 'Seite 1']) expect(reading(html)).toContain(read);
    expect(text(html).split('Hämoglobin')).toHaveLength(2);
    expect(pressed(html, 'Deutsch')).toBe('true');
  });
});

/**
 * The front page is short: six sections, each a heading, a picture and at most a sentence, and what it left out is one link away, on the page
 * that says it in full. The count is of every word a visitor can read between the header and the footer, the drawings' own included.
 */
describe('the front page shows more than it says', () => {
  const WORDS = 385;

  it('has six sections and stays inside its count of words', () => {
    const html = main(render(<Landing />, '/'));
    expect(html.match(/<section/g)).toHaveLength(6);
    expect(html.match(/<h[12]/g)).toHaveLength(6);
    expect(text(html).match(/\S+/g)!.length).toBeLessThanOrEqual(WORDS);
  });

  it('leads to the page behind each section, and to the two places on them it names', () => {
    const html = main(render(<Landing />, '/'));
    for (const href of ['/how-it-works', '/for-doctors', '/protection', '/protection#who-can-see', '/security-checks', '/families', '/how-it-works#card']) expect(html).toContain(`href="${href}"`);
    expect(render(<Protection />, '/protection')).toContain('id="who-can-see"');
    expect(render(<HowItWorks />, '/how-it-works')).toContain('id="card"');
  });

  it('shows a share link to one episode, named by its clinic and its dates and by nothing about the person', () => {
    const sharing = /<section id="sharing".*?<\/section>/s.exec(render(<Landing />, '/'))?.[0] ?? '';
    expect(text(sharing)).toContain('or to one episode of care');
    const slip = text(/<div role="img".*<\/div>/s.exec(sharing)?.[0] ?? '');
    expect(slip).toMatch(/Clinica Aurora\s*3 Feb – 17 Feb\s*Episode\s*Lab result\s*Investigation\s*Consultation/);
    expect(slip).toMatch(/Blood test\s*2024\s*Vaccinations\s*2020/);
  });
});

/**
 * How Spine works is the four things a person does with a document, each a heading, a sentence or two and a picture; the long explanation is
 * folded under each, one tap down, and still in the page a search engine reads. The count is of what a visitor reads with nothing opened,
 * the drawings' own words and the folds' titles included.
 */
describe('how Spine works, in four steps', () => {
  const html = main(render(<HowItWorks />, '/how-it-works'));
  const closed = html.replace(/<details[^>]*>(<summary.*?<\/summary>).*?<\/details>/gs, '$1');
  const STEPS = [['adding', 'Add your papers'], ['reading', 'Check what was read'], ['finding', 'Find and ask'], ['sharing', 'Share with a doctor']];
  const OPEN_WORDS = 490;

  it('names the four steps at the top, each a link to its place, in the order a document goes through them', () => {
    const line = /<nav aria-label="On this page".*?<\/nav>/s.exec(html)?.[0] ?? '';
    expect([...line.matchAll(/href="#([a-z]+)"/g)].map(m => m[1])).toEqual(STEPS.map(s => s[0]));
    expect(text(line)).toMatch(/1\. Add your papers\s+2\. Check what was read\s+3\. Find and ask\s+4\. Share with a doctor/);
  });

  it('gives each step a heading, a picture and its detail folded under it', () => {
    for (const [id, title] of STEPS) {
      const step = new RegExp(`<section id="${id}".*?</section>`, 's').exec(html)?.[0] ?? '';
      expect(step, id).toMatch(new RegExp(`<h2[^>]*>${title}</h2>`));
      expect(step.match(/role="img"|<article lang=/g)?.length, id).toBeGreaterThanOrEqual(1);
      expect(step.match(/<details/g)?.length, id).toBe(2);
    }
    expect(closed.match(/<h2/g)).toHaveLength(6);
  });

  it('keeps the places other pages link to, and folds none of them open', () => {
    expect([...html.matchAll(/<(section|details)[^>]*id="([^"]+)"/g)].map(m => `${m[1]}#${m[2]}`))
      .toEqual(['section#adding', 'details#grouping', 'section#reading', 'section#finding', 'details#asking', 'section#sharing', 'details#card', 'section#questions', 'details#languages']);
    expect(html).not.toMatch(/<details[^>]* open/);
  });

  it('can be read from its headings and pictures: what is open stays inside its count of words, and the rest is in the page, folded', () => {
    expect(words(closed)).toBeLessThanOrEqual(OPEN_WORDS);
    expect(words(html)).toBeGreaterThan(3 * words(closed));
  });

  it('leads from sharing to what the doctor sees', () => {
    expect(/<section id="sharing".*?<\/section>/s.exec(html)?.[0]).toMatch(/href="\/for-doctors"[^>]*>What the doctor sees</);
  });
});

/**
 * The page for the doctor a link was sent to: the four things a doctor asks before opening it, beside a drawing of what opens. The drawing is
 * true of the product: a reader of Italian reads the documents and the page's own words in Italian, so the sheet is in Italian whatever
 * the visitor's language (one language a side, the owner's rule).
 */
describe('the page for doctors', () => {
  const html = main(render(<ForDoctors />, '/for-doctors'));
  const drawing = (page: string) => /<div role="img".*?<\/div>/s.exec(page)?.[0] ?? '';

  it('keeps its name, and answers what a doctor asks: an account, the language, how much they see, who knows', () => {
    expect(html).toMatch(/<h1[^>]*>For doctors<\/h1>/);
    expect([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt>/g)].map(m => m[1]))
      .toEqual(['No account, nothing to install', 'The documents in your language, the original a tap away', 'Only what your patient chose', 'Your patient sees that you opened it']);
  });

  it('says the translation is a machine’s and not a certified one, and that the original prevails', () => {
    expect(text(html)).toContain('The translation is made by a machine and is not a certified one: the original document prevails');
  });

  it('says what of an opening is recorded as the shared page itself says it', () => {
    expect(text(html)).toContain('The time, the country and which documents you open are recorded for them. Your address is not shown to them and is not recorded with it.');
  });

  it('draws the page a reader of Italian opens all in Italian, in every language of the screens, with the shared page’s own Italian words', () => {
    for (const lang of ['en', 'ro'] as const) {
      const page = text(drawing(lang === 'en' ? html : main(renderIn(lang, <ForDoctors />, '/for-doctors'))));
      for (const words of ['Esame di laboratorio', 'Diagnostica per immagini', 'Visita', 'Vista condivisa in sola lettura', 'Tradotto in italiano.', 'Mostra l’originale', 'Questo link è aperto fino al 14/03/2027.']) expect(page).toContain(words);
      expect(page).not.toMatch(/Read-only|Show original|Translated into|doar pentru citire|Arată originalul/);
    }
    for (const [english, words] of Object.entries(SHARED_PAGE_IT)) expect((italian as Record<string, string>)[english]).toBe(words);
  });

  it('says what Spine is after the answers, and leads to the front page', () => {
    expect(html.indexOf('What Spine is')).toBeGreaterThan(html.lastIndexOf('</dl>'));
    expect(html).toContain('href="/?ref=doctors"');
  });

  it('shows a practice instead of describing it: the sign for the desk, what a patient chooses, a conversation with an ask (the review of 2026-12-11: six sections of text and one drawing)', () => {
    const drawings = [...html.matchAll(/<div role="img" aria-label="([^"]+)"/g)].map(m => m[1]);
    expect(drawings).toHaveLength(4);
    expect(drawings[1]).toContain('The sign a doctor prints for the desk');
    expect(drawings[2]).toContain('What a patient chooses when they connect');
    expect(drawings[3]).toContain('A conversation between a patient and a doctor');
    const page = text(html);
    // The drawings carry the screens' own words, so the page and the app cannot say two things.
    for (const words of ['Scan with Spine to connect', 'What can they see?', 'Nothing for now', 'Today’s visit', 'Documents I choose', 'You asked to see', 'Open records']) expect(page, words).toContain(words);
    expect(page).toContain('The certificate is never shown to patients.');
    expect(page).toContain('Spine does not vouch for anyone.');
    expect(page).toContain('It is not for emergencies, and Spine’s assistant is not in it.');
    expect(html).toContain('href="/practice"');
    expect(html).toContain('href="/developers"');
  });
});

describe('the page for whoever builds a clinic’s app', () => {
  const html = main(render(<Developers />, '/developers'));

  it('opens on what a patient ticks, in the consent screen’s own words, with the way to register beside it', () => {
    const page = text(html);
    expect(html).toMatch(/<div role="img" aria-label="What a patient sees when a clinic’s app asks to connect/);
    for (const words of ['Clinica Aurora wants to connect to your Spine', 'Sign you in', 'Know your name and date of birth', 'Send each visit’s documents to these records', 'Allow', 'Not now']) expect(page, words).toContain(words);
    expect(html.indexOf('href="/clinic-apps"')).toBeLessThan(html.indexOf('What goes where'));
  });

  it('says who can read what passes, and leaves the commands of the test copy to the guide', () => {
    const page = text(html);
    expect(page).toContain('It cannot open a visit.');
    expect(page).toContain('with a key Spine never holds');
    expect(page).not.toContain('docker compose');
    expect(html).toContain('href="/developers/integrations#testing-an-app"');
    expect(html).toContain('id="guides"');
  });
});

/**
 * The families page says each age once, on the line of a child's ages, has a section for an adult, whose records have no ages, and says what
 * a plan keeps only where the family plan is sold, with the numbers the plans themselves hold.
 */
describe('the page for families', () => {
  const options = { registration: 'open' as const, instance: 'public' as const, billing: true, waitlist: false };

  it('says each age once, with what changes at it', () => {
    const page = text(main(render(<Families />, '/families')));
    for (const age of ['From birth', 'From sixteen', 'At eighteen']) expect(page.split(age), age).toHaveLength(2);
    expect(page).toMatch(/From sixteen\s+You can invite your child in as themselves/);
    expect(page).toMatch(/At eighteen\s+The records should be theirs\./);
    expect(page.indexOf('At eighteen')).toBeLessThan(page.indexOf('Looking after them together'));
  });

  it('has a section for an adult, whose records have no ages: after the child’s and the people let in to them, before the card', () => {
    const html = render(<Families />, '/families');
    const page = text(main(html));
    expect(html).toContain('id="adult"');
    expect(page).toContain('A parent, or another adult');
    expect(page).toContain('as you would a child’s, without the ages: nothing changes hands.');
    expect(page).toContain('They can pause it or end it whenever they like.');
    expect(page.indexOf('Looking after them together')).toBeLessThan(page.indexOf('A parent, or another adult'));
    expect(page.indexOf('A parent, or another adult')).toBeLessThan(page.indexOf('A card, and a doctor, for each of them'));
  });

  it('says what the family plan keeps where it is sold, as the plans count it, and nothing about plans before the server has answered', () => {
    const sold = text(main(render(<FamiliesPage options={options} familyPlan />, '/families')));
    expect(sold).toContain(`needs the Family plan: up to ${PLANS.family.profiles} people, each with an account of their own if they want one.`);
    expect(render(<FamiliesPage options={options} familyPlan />, '/families')).toContain('href="/pricing#family"');
    for (const html of [render(<Families />, '/families'), render(<FamiliesPage options={options} familyPlan={false} />, '/families')]) {
      expect(text(main(html))).not.toContain('Family plan');
      expect(main(html)).not.toContain('href="/pricing#family"');
    }
  });
});

/**
 * The plans page, drawn for each thing the server can say. Plans come from Stripe's prices, so the page shows an amount only where it was given one, and
 * says so where it was not.
 */
describe('the plans page', () => {
  const options = { registration: 'open' as const, instance: 'public' as const, billing: true, waitlist: false };
  const prices = { currency: 'EUR', essential: { year: 24.9, month: 2.49 }, premium: { year: 49, month: 4.99 }, founding: { year: 39 }, family: { year: 89, month: 8.99 } };
  const draw = (pricing: PricingData | null, authenticated = false) => text(render(<PricingPage pricing={pricing} authenticated={authenticated} options={options} />, '/pricing'));

  it('shows each plan at the amount it was given, a whole amount without cents, and the import only with a yearly plan', () => {
    const html = draw({ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } });
    for (const shown of ['Free', 'Essential', 'Premium', 'Family', '€24.90', '€49', '€89', '€39']) expect(html).toContain(shown);
    expect(html).not.toContain('€49.00');
    expect(html).toContain('Includes 150 extra pages, once, to read your medical archive');
    expect(html).toContain('Includes 250 extra pages, once, to read your medical archive');
    // The offer is said once: the paragraph says it is for the first 500 (F-05).
    expect(html.match(/first 500/g)).toHaveLength(1);
    expect(html).not.toMatch(/of 500 taken|places left/);
    for (const total of ['100', '50', '30']) expect(html).toContain(total);
  });

  it('reads each plan’s numbers from the plans themselves and says them as it did when they were written by hand, in each language', () => {
    const pricing = { enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } };
    const english = draw(pricing);
    for (const shown of [
      'Up to 50 pages kept', 'About 3 pages of AI reading a month, kept for up to three months', '1 GB of storage',
      'About 10 pages of AI reading a month, kept for up to three months', '2 GB of storage, and no limit on the pages you keep',
      'AI reading within fair use: about 30 pages a month, and what you do not use is kept for up to three months', '5 GB of storage, and no limit on the pages you keep',
      'Shared by all: 25 GB of storage and 60 pages of AI reading a month, with each account held to 30',
    ]) expect(english).toContain(shown);
    const french = text(renderIn('fr', <PricingPage pricing={pricing} authenticated={false} options={options} />, '/pricing'));
    for (const shown of ['Jusqu’à 50 pages conservées', '1 Go de stockage', '5 Go de stockage, sans limite sur les pages conservées', 'Partagés entre tous : 25 Go de stockage et 60 pages de lecture par IA par mois, chaque compte étant limité à 30']) expect(french).toContain(shown);
    const romanian = text(renderIn('ro', <PricingPage pricing={pricing} authenticated={false} options={options} />, '/pricing'));
    for (const shown of ['Până la 50 de pagini păstrate', 'Aproximativ 10 pagini de citire cu IA pe lună', 'aproximativ 30 de pagini pe lună']) expect(romanian).toContain(shown);
  });

  it('goes from the headline straight to the closing when there are no prices, with no empty band between them', () => {
    for (const pricing of [{ enabled: true, essential: true, family: true, founding: null }, { enabled: false }] as PricingData[]) {
      const html = main(render(<PricingPage pricing={pricing} authenticated={false} options={options} />, '/pricing'));
      expect(html).not.toMatch(/<section class="landing-grid border-b/);
      expect(html).not.toContain('<div class="mt-16">');
    }
  });

  it('shows three plans in a row, the founding offer under them, and the family plan in a tile of its own below that the page links to', () => {
    const html = render(<PricingPage pricing={{ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } }} authenticated={false} options={options} />, '/pricing');
    const cards = [...html.matchAll(/<article[\s\S]*?<\/article>/g)].map(m => text(m[0]).trim());
    expect(cards.map(c => c.split(' ')[0])).toEqual(['Free', 'Essential', 'Premium']);
    for (const card of cards) expect(card.toLowerCase(), card.slice(0, 30)).toContain('emergency card');
    expect(html.indexOf('Then keep the plan that fits')).toBeLessThan(html.indexOf('<article'));
    expect(html.indexOf('>Founding members<')).toBeGreaterThan(html.lastIndexOf('</article>'));
    expect(html.indexOf('id="family"')).toBeGreaterThan(html.indexOf('>Founding members<'));
    expect(html).toContain('href="#family"');
    const family = text(html.slice(html.indexOf('id="family"')));
    expect(family).toContain('€89');
    expect(family).toContain('emergency card');
    expect(family).toContain('Includes 500 extra pages, once, to read your medical archive');
    expect(html.match(/Premium for up to six people/g)).toHaveLength(1);
  });

  it('says one short line about the yearly price, how much less it is than twelve months, and nothing beside the monthly one', () => {
    const pricing = { enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } };
    const yearly = text(render(<PricingPage pricing={pricing} authenticated={false} options={options} />, '/pricing'));
    // Rounded down, so the page never claims more than the prices give.
    for (const saving of ['Save 16%', 'Save 18%', 'Save 17%']) expect(yearly).toContain(saving);
    const monthly = text(render(<PricingPage pricing={pricing} authenticated={false} options={options} initialPeriod="month" />, '/pricing'));
    for (const shown of ['€2.49', '€4.99', '€8.99']) expect(monthly).toContain(shown);
    expect(monthly).not.toMatch(/\bor €\d+(\.\d+)? a year/);
    expect(monthly).not.toMatch(/Save \d+%|save \d+%/);
  });

  it('says nothing about a saving where the yearly price is no cheaper than twelve months', () => {
    const pricing = { enabled: true, prices: { ...prices, premium: { year: 60, month: 5 } }, essential: true, family: true, founding: null };
    const html = text(render(<PricingPage pricing={pricing} authenticated={false} options={options} />, '/pricing'));
    expect(html).not.toContain('Save 0%');
    expect(html.match(/Save \d+%/g)).toHaveLength(2);
  });

  it('does not offer the family plan, nor a link to it, where the instance does not sell it', () => {
    const html = render(<PricingPage pricing={{ enabled: true, prices: { ...prices, family: undefined }, family: false, founding: { places: { left: 10, total: 500 } } }} authenticated={false} options={options} />, '/pricing');
    expect(html).not.toContain('id="family"');
    expect(html).not.toContain('href="#family"');
  });

  it('says nothing twice within a plan, and counts the free plan’s pages kept, not its documents', () => {
    const html = render(<PricingPage pricing={{ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } }} authenticated={false} options={options} />, '/pricing');
    for (const card of html.matchAll(/<article[\s\S]*?<\/article>/g)) {
      const lines = [...card[0].matchAll(/<li[\s\S]*?<\/li>/g)].map(m => text(m[0]));
      expect(new Set(lines).size, lines.join(' | ')).toBe(lines.length);
      // Translation and questions are each said once in a card, not once for what they are and again for how often.
      expect(lines.filter(l => /translation of your documents/i.test(l)).length).toBeLessThanOrEqual(1);
    }
    const page = text(html);
    expect(page).toContain('Up to 50 pages kept');
    expect(page).not.toMatch(/50 documents/);
  });

  it('opens with three months free', () => {
    const page = text(render(<PricingPage pricing={{ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } }} authenticated={false} options={options} />, '/pricing'));
    expect(page).toContain('Every account starts with three months of everything, free.');
    expect(page).toContain('Start with three months free');
    expect(page).not.toMatch(/six months/i);
    for (const total of ['100', '50', '30']) expect(page).toContain(total);
  });

  it('says the refund in plain words, and the trial as three months', () => {
    const page = draw({ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } });
    expect(page).toContain('minus the days you already used');
    expect(page).not.toContain('less what the law lets us keep');
  });

  it('says one thing about the trial and a different thing on each plan’s button', () => {
    const html = render(<PricingPage pricing={{ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } }} authenticated={false} options={options} />, '/pricing');
    const page = text(html);
    expect(page.match(/Start with three months free/g)).toHaveLength(1);
    const buttons = [...html.matchAll(/<a[^>]*href="(\/register[^"]*)"[^>]*>([^<]*)<\/a>/g)].map(m => [m[1], m[2]]);
    const labels = buttons.map(b => b[1]);
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of ['Stay free after the trial', 'Choose Essential', 'Choose Premium', 'Choose Family']) expect(page).toContain(label);
    for (const plan of ['free', 'essential', 'premium', 'family']) expect(buttons.some(b => b[0] === `/register?plan=${plan}`)).toBe(true);
  });

  it('keeps the yearly switch’s note on one line, under the word on a phone (it broke over two lines inside the pill)', () => {
    const html = render(<PricingPage pricing={{ enabled: true, prices, essential: true, family: true, founding: { places: { left: 478, total: 500 } } }} authenticated={false} options={options} />, '/pricing');
    const note = html.match(/<span class="([^"]*)">extra pages for your archive<\/span>/)?.[1] ?? '';
    expect(note).toContain('whitespace-nowrap');
    expect(html).toMatch(/flex-col[^"]*sm:flex-row[^"]*">Yearly/);
  });

  it('says nothing is on sale where the catalog has nothing, and asks to try again only where the provider could not be read (F-04)', () => {
    expect(draw({ enabled: true, on_sale: false, prices: null })).toContain('No plans are on sale on this Spine yet.');
    expect(draw({ enabled: true, on_sale: false, prices: null })).not.toContain('Try again in a moment');
    expect(draw({ enabled: true, on_sale: true, prices: null })).toContain('The prices cannot be shown right now. Try again in a moment.');
  });

  it('says nothing of the founding places taken until a hundred are, then how many, then how many are left from a hundred left', () => {
    const founding = (left: number) => draw({ enabled: true, prices, essential: true, family: true, founding: { places: { left: left, total: 500 } } });
    expect(founding(500)).toContain('For the first 500 people only');
    expect(founding(500)).not.toContain('Founding price for the first 500 members');
    expect(founding(500)).not.toMatch(/of 500 taken|left/);
    expect(founding(350)).toContain('150 of 500 taken');
    expect(founding(350)).toContain('350 left');
    expect(founding(80)).toContain('Only 80 founding places left');
    expect(founding(80)).not.toContain('of 500 taken');
  });

  it('leaves out the plans the instance does not sell, and the founding offer once its places are gone', () => {
    const html = draw({ enabled: true, prices: { ...prices, essential: undefined, family: undefined }, founding: null });
    expect(html).not.toContain('Essential');
    expect(html).not.toContain('Family');
    expect(html).not.toContain('Founding members');
    expect(html).toContain('Premium');
  });

  it('shows no amount where Stripe could not say, and says that no plans exist where there are none', () => {
    const none = draw({ enabled: true, prices: null });
    expect(none).toContain('The prices cannot be shown right now');
    expect(none).not.toMatch(/€\s?\d/);
    expect(draw({ enabled: false })).toContain('This Spine has no paid plans');
    expect(draw(null)).not.toMatch(/€\s?\d/);
  });

  it('sends a signed-in person to the account page and a visitor to sign-up', () => {
    const pricing = { enabled: true, prices, essential: true, family: true, founding: { places: { left: 10, total: 500 } } };
    expect(render(<PricingPage pricing={pricing} authenticated options={options} />, '/pricing')).toContain('href="/account"');
    expect(render(<PricingPage pricing={pricing} authenticated={false} options={options} />, '/pricing')).toContain('href="/register"');
  });
});

describe('the page for whoever builds a clinic app', () => {
  it('names the steps, links both guides and the clinic apps page, and gives the description and the MCP server’s address', () => {
    Object.assign(globalThis.window, { location: { search: '', origin: 'https://spine.example' } });
    const html = render(<Developers />, '/developers');
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(text(html)).toContain('Build a clinic app on Spine');
    for (const to of ['/developers/integrations', '/developers/clinic-backbone', '/clinic-apps', '/api/openapi.json']) expect(html).toContain(`href="${to}"`);
    expect(text(html)).toContain('claude mcp add --transport http spine-docs https://spine.example/api/mcp');
    const ro = text(renderIn('ro', <Developers />, '/developers'));
    expect(ro).toContain('Construiește o aplicație de clinică pe Spine');
    expect(ro).not.toContain('How to start');
  });
});
