import type { ReactNode } from 'react';
import { helpTopic, HELP_TOPICS, HELP_VALUES } from 'spine-core/help';
import { useI18n } from '../i18n';
import { Closing, P, PageIntro, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import { FolderSplit, ReadingPaper, ShareSlip, ValueOverYears } from '../components/PublicDrawings';
import { vertebraPath } from '../components/vertebra';

/**
 * What happens to a document from the moment it is added, in the four things a person does with it: add, check, find and ask, share. Each
 * is a heading, a sentence or two and a picture, with the long explanation folded under it, one tap down, so the page can be read from its
 * headings and pictures. Where the help the assistant gives (core/src/help.ts) already says a thing, the fold shows those very paragraphs
 * under the help's own question, translated by the same dictionaries, so the page and the assistant cannot say different things. The rest
 * is said here once; keep it true of the code. The ids are addresses other pages link to (`#card` from the front page and /families): a
 * link to a folded part opens it (`scroll-to-hash.tsx`).
 */
const ASKED = ['password', 'results', 'doctors', 'connections', 'episodes', 'library'];

export default function HowItWorks() {
  const { t } = useI18n();
  const options = usePublicOptions();
  const help = (id: string) => (helpTopic(id)?.paragraphs ?? []).map(p => <P key={p}>{t(p, HELP_VALUES)}</P>);
  const asked = (id: string) => t(helpTopic(id)?.question ?? '');
  const steps = [
    { id: 'adding', title: t('Add your papers') },
    { id: 'reading', title: t('Check what was read') },
    { id: 'finding', title: t('Find and ask') },
    { id: 'sharing', title: t('Share with a doctor') },
  ];
  const title = (id: string) => steps.find(s => s.id === id)!.title;

  return (
    <PublicPage options={options}>
      <PageIntro title={t('How Spine works')}>
        {t('What happens to a document from the moment you add it, and everything you can do with it after.')}
      </PageIntro>
      <nav aria-label={t('On this page')} className="mx-auto max-w-6xl px-4 pb-4 sm:px-6">
        <ol className="relative grid gap-4 md:grid-cols-4 md:gap-6">
          <span aria-hidden="true" className="absolute bottom-2 left-[13px] top-2 w-1 rounded-sm bg-ink/15 md:bottom-auto md:left-0 md:right-0 md:top-[6px] md:h-1 md:w-auto" />
          {steps.map((step, i) => (
            <li key={step.id} className="relative pl-11 md:pl-0 md:pt-8">
              <svg viewBox="0 0 28 16" aria-hidden="true" className="absolute left-0 top-1 h-4 w-7 text-accent md:top-0"><path d={vertebraPath(0, 0, 28, 16)} fill="currentColor" /></svg>
              <a href={`#${step.id}`} className="font-display text-lg underline decoration-ink/25 decoration-[1.5px] underline-offset-4 hover:decoration-accent"><span className="text-ink/50">{i + 1}.</span> {step.title}</a>
            </li>
          ))}
        </ol>
        {options.billing && (
          <p className="mt-8 text-sm text-ink/60">
            {t('Some of what is described here depends on an account’s plan, such as translation and asking questions:')} <TextLink to="/pricing">{t('Plans and prices')}</TextLink>
          </p>
        )}
      </nav>

      <Section id="adding" title={title('adding')} lead={t('Upload a PDF, a photo or a zip, or scan paper with your phone. A scan of a whole folder is parted into the documents it holds, and you confirm the split.')}>
        <Picture><FolderSplit /></Picture>
        <Folds>
          <Fold title={t('What you can add')}>
            <P>{t('Upload PDFs, Word documents, text files and photos, including those from an iPhone, or a zip of them. Word and text files become PDFs as they arrive. A file you have already added is recognised, and not added twice.')}</P>
            <P>{t('On your phone, Scan photographs paper page by page. The edges of each page are found and it is straightened, and you choose how each page looks, from the photo as taken to clean black and white. The photos as you took them are kept too.')}</P>
            <P>{t('A photo or a scan with no text in it has to be read from the picture: by text recognition on your device, or by an AI model, depending on how the service you use is set up. Your account page lists what is sent where.')}</P>
          </Fold>
          <Fold id="grouping" title={asked('grouping')}>{help('grouping')}</Fold>
        </Folds>
      </Section>

      <Section id="reading" title={title('reading')} lead={t('Each document is read: its date, its clinic, its doctors and its results, each with the range printed beside it. A value Spine is not sure of is marked “check”, for you to compare with the page.')}>
        <Picture><ReadingPaper /></Picture>
        <Folds>
          <Fold title={t('What is read from each document')}>
            <P>{t('Once you confirm the grouping, each document is read: its title, date and type, the clinic, the doctors it names, its details and its results, each with its unit and the range printed beside it.')}</P>
            <P>{t('Where a file carries its own text, Spine takes it from the file, on your device. Reading the document itself needs an AI model, which gets the text through a relay that does not store or log it.')}</P>
          </Fold>
          <Fold title={asked('checking')}>{help('checking')}</Fold>
        </Folds>
      </Section>

      <Section id="finding" title={title('finding')} lead={t('A timeline of every document, a search that finds any word on any page, and each test charted over the years, whichever laboratory printed it. The documents of one stretch of care are kept together as an episode, and an assistant answers questions from your own documents.')}>
        <Picture><ValueOverYears /></Picture>
        <Folds>
          <Fold title={t('Finding things later')}>
            <P>{t('The timeline shows every document in order of date. Search finds any word on any page, with or without accents. Each test is charted over time on Trends, against the range printed on the reports, and the doctors your documents name are gathered on a page of their own.')}</P>
            <P>{t('Documents that belong together, such as a consultation and the tests it asked for, are connected, and a stretch of care can be kept together as an episode. Spine suggests both from the documents themselves, and nothing counts until you confirm it.')}</P>
          </Fold>
          <Fold id="asking" title={asked('assistant')}>
            <P>{t('Spine has an assistant you can ask about your records, in your own words.')}</P>
            {help('assistant')}
          </Fold>
        </Folds>
      </Section>

      <Section id="sharing" title={title('sharing')} lead={t('A link to the documents you pick or to one episode of care, read in the doctor’s language, that ends when you say. And for each person a card for an emergency, read by whoever scans its code.')}>
        <Picture><ShareSlip /></Picture>
        <Folds>
          <Fold title={asked('sharing')}>
            {help('sharing')}
            <P>{t('The doctor reads what you shared in their own language, and can ask questions about it if you allow that for the link.')}</P>
          </Fold>
          <Fold id="card" title={t('The emergency card')}>
            <P>{t('For each person, write a short card: allergies, medicines, conditions and who to call. Official numbers, such as an insurance number, are kept with it and appear on it only if you tick them.')}</P>
            <P>{t('Turn it on and print it the size of a bank card. Whoever scans its code reads it in their language, with no account. Every opening is recorded and you are told. If the card is lost, make a new code: the old one stops working at once.')}</P>
            <P>{t('A second code holds the card itself as plain text, for a phone with no signal. Anyone who sees that code can read it, and it cannot be turned off.')}</P>
            <P>{t('Once a year, Spine asks you to look at the card again.')}</P>
          </Fold>
        </Folds>
        <p className="mt-6"><TextLink to="/for-doctors">{t('What the doctor sees')}</TextLink></p>
      </Section>

      <Section id="questions" title={t('Questions people ask')}>
        <Folds>
          <Fold id="languages" title={t('Your language, and taking everything with you')}>
            <P>{t('Spine is in English, Romanian, French and German. A document’s details and your notes are translated into the reader’s language when they open it, and the translation is kept.')}</P>
            <P>{t('You can export one document, or everything, as a file that Spine reads back without any AI, on this service or on another.')}</P>
          </Fold>
          {HELP_TOPICS.filter(topic => ASKED.includes(topic.id)).map(topic => (
            <Fold key={topic.id} title={t(topic.question)}>{topic.paragraphs.map(p => <P key={p}>{t(p, HELP_VALUES)}</P>)}</Fold>
          ))}
        </Folds>
        <p className="mt-8 leading-relaxed text-ink/70">
          {t('How your records are kept private has a page of its own:')} <TextLink to="/protection">{t('How your records are protected')}</TextLink>
        </p>
      </Section>

      <Closing options={options} title={t('See it with invented records first.')} />
    </PublicPage>
  );
}

/** A step's picture: one of the drawings, at the width of the text it stands under. */
function Picture({ children }: { children: ReactNode }) {
  return <div className="max-w-md pb-2 pt-2">{children}</div>;
}

function Folds({ children }: { children: ReactNode }) {
  return <div className="mt-8 divide-y divide-ink/10 border-y border-ink/10">{children}</div>;
}

/** The long explanation of one thing, closed until it is asked for; an `id` makes it a place a link can name. */
function Fold({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <details id={id} className="group scroll-mt-6 py-4">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden="true" className="text-xl text-accent transition-transform group-open:rotate-45">+</span>
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}
