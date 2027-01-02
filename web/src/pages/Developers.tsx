import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { CLINIC_EXTRA_BYTES, CLINIC_FREE_BYTES, CLINIC_FREE_MONTHS } from 'spine-core/billing/clinic-plans';
import { api, type GuideName, type Pricing } from '../api';
import { ClinicPrices } from '../components/ClinicBilling';
import LegalText from '../components/LegalText';
import { BUTTON, BUTTON_LINK, P, PageIntro, PublicPage, Section, TextLink, usePublicOptions } from '../components/PublicPage';
import { ConsentCard, WhereItGoes } from '../components/PracticeDrawings';
import { Loading } from '../components/ui';
import { useFormat } from '../format';
import { useI18n } from '../i18n';
import { EnglishOnly } from './LegalPage';

/**
 * For whoever builds a clinic's app (docs/integrations.md, "For developers"): what an app can do with Spine, the steps to start, the two guides
 * rendered from the repository's own text, and where the same is for machines (the route description, the documentation's MCP server). Public.
 */
export default function Developers() {
  const options = usePublicOptions();
  const [clinics, setClinics] = useState<Pricing['clinics']>(null);
  useEffect(() => { if (options?.billing) api.billing.pricing().then(p => setClinics(p.clinics ?? null)).catch(() => undefined); }, [options?.billing]);
  return <DevelopersPage clinics={clinics} />;
}

/** The page, with what clinics cost where that is on sale. */
export function DevelopersPage({ clinics }: { clinics: Pricing['clinics'] }) {
  const { t, tn } = useI18n();
  const format = useFormat();
  const options = usePublicOptions();
  const server = typeof window === 'undefined' ? 'https://<server>' : window.location.origin;
  return (
    <PublicPage options={options}>
      <PageIntro title={t('Build a clinic app on Spine')}>
        {t('A clinic’s app can sign its patients and doctors in with Spine, send them each visit’s documents, get a link to their records for an appointment, and keep the clinic’s own records on Spine, sealed with a key Spine never holds.')}
      </PageIntro>
      <div className="mx-auto grid max-w-6xl items-start gap-12 px-4 pb-16 pt-4 sm:px-6 lg:grid-cols-[minmax(0,26rem)_1fr] lg:gap-16">
        <figure>
          <ConsentCard />
          <figcaption className="mt-4 text-center text-sm text-ink/60">{t('What a patient meets when your app sends them to Spine. The clinic is invented.')}</figcaption>
        </figure>
        <div className="max-w-xl">
          <dl className="space-y-7">
            {[
              [t('Each person decides'), t('They tick what your app may have, one thing at a time, and can end it from their account.')],
              [t('Spine carries, and cannot read'), t('Your app seals a visit’s documents to the person’s key. Spine keeps the sealed bytes until their device opens them.')],
              [t('Nothing real while you build'), t('A test copy runs on your machine with invented patients and a doctor, and mail written to a file.')],
            ].map(([title, text]) => (
              <div key={title}>
                <dt className="font-display text-xl">{title}</dt>
                <dd className="mt-1.5 leading-relaxed text-ink/80">{text}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2"><Link to="/clinic-apps" className={`inline-block ${BUTTON}`}>{t('Register an app')}</Link><a href="#guides" className={BUTTON_LINK}>{t('Read the guides')}</a></p>
        </div>
      </div>
      <Section title={t('What goes where')} wide>
        <WhereItGoes />
      </Section>
      <Section title={t('How to start')}>
        <ol className="grid gap-8 sm:grid-cols-3">
          {[
            [t('Register the app'), t('Its name and the addresses it sends people back to. The page makes the app’s keys and gives them to you as a file to keep.')],
            [t('A person at Spine opens it'), t('You get the app’s id, and a secret for an app that runs on a server.')],
            [t('Sign people in'), t('Then call the routes the guides describe. Each person decides what the app may have, and can end it.')],
          ].map(([title, text], i) => (
            <li key={title}>
              <p className="font-mono text-sm text-ink/50">{i + 1}</p>
              <h3 className="mt-2 font-display text-xl">{title}</h3>
              <p className="mt-1 leading-relaxed text-ink/80">{text}</p>
            </li>
          ))}
        </ol>
      </Section>
      {clinics && (
        <Section id="cost" title={t('What it costs')}>
          <P>{t('Signing people in, sending visits and building your app are free. For the clinics’ own records you pay each month, by what each clinic used. Each is charged at the size that costs the least for it: nobody has to choose.')}</P>
          <div className="mt-6"><ClinicPrices currency={clinics.currency} prices={clinics.prices} /></div>
          <P>{t('{room} more is {amount} a month. Downloads are included up to the room paid for. A clinic’s staff are not counted. One that treats more patients stays in Large, and one with no patients on file that keeps less than {small} is free.', { room: format.bytes(CLINIC_EXTRA_BYTES), small: format.bytes(CLINIC_FREE_BYTES), amount: format.money(clinics.prices.storage, clinics.currency) })}</P>
          <P>{tn(CLINIC_FREE_MONTHS, 'The first month of an app is free.', 'The first {n} months of an app are free.')} {t('You say the most a month may cost, and get one invoice for all the app’s clinics.')}</P>
        </Section>
      )}
      <Section title={t('Try it on your own machine')}>
        <P>{t('Run a test copy of Spine with Docker: invented patients and a doctor in one command, your app opened with another, and mail written to a file instead of sent. It needs no AI service, and nothing on it is real.')} <TextLink to="/developers/integrations#testing-an-app">{t('How to set it up')}</TextLink></P>
      </Section>
      <Section id="guides" title={t('The guides')}>
        <ul className="space-y-4">
          <li><TextLink to="/developers/integrations">{t('Apps that work with Spine')}</TextLink><span className="mt-1 block text-ink/70">{t('Sign in with Spine, what the person allows, visits, and links for appointments.')}</span></li>
          <li><TextLink to="/developers/clinic-backbone">{t('The clinic backbone')}</TextLink><span className="mt-1 block text-ink/70">{t('The clinic’s own records, sealed on its staff’s devices: keys, members, the log, and recovery.')}</span></li>
        </ul>
      </Section>
      <Section title={t('For your tools')}>
        <P>{t('Every route an app calls, described for machines (OpenAPI 3.1):')} <a href="/api/openapi.json" className="font-mono text-sm text-accent underline">{`${server}/api/openapi.json`}</a></P>
        <P>{t('The same documentation as an MCP server, for a coding assistant: it lists the routes, explains one, and reads or searches the guides. It only reads documentation and needs no key.')}</P>
        <pre className="mt-3 overflow-x-auto rounded-md bg-ink/5 p-3 font-mono text-xs text-ink">{`claude mcp add --transport http spine-docs ${server}/api/mcp`}</pre>
        <P>{t('For JavaScript and TypeScript, in Node or the browser: spine-client does the app’s side of both guides, from signing people in to sealed records and large files. Spine runs its released version against itself on every change.')} <a href="https://github.com/OMN-Edge/spine-client" className="font-mono text-sm text-accent underline">github.com/OMN-Edge/spine-client</a></P>
      </Section>
    </PublicPage>
  );
}

/** One guide, from the server's copy of the repository's text, at the section its address names. */
export function DeveloperGuide() {
  const { t } = useI18n();
  const options = usePublicOptions();
  const { guide } = useParams();
  const { hash } = useLocation();
  const name: GuideName | null = guide === 'integrations' || guide === 'clinic-backbone' ? guide : null;
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setText(null); setFailed(false);
    if (!name) { setFailed(true); return; }
    api.apps.guide(name).then(g => setText(g.markdown)).catch(() => setFailed(true));
  }, [name]);
  // The section the address names, once the text is there.
  useEffect(() => {
    if (text === null || !hash) return;
    let id = hash.slice(1);
    // An address with a broken escape after the # names no section: the page stays at its top.
    try { id = decodeURIComponent(id); } catch { /* as written */ }
    document.getElementById(id)?.scrollIntoView();
  }, [text, hash]);
  return (
    <PublicPage options={options} rail={false}>
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
        <div className="max-w-3xl">
          <p className="mb-6 text-sm"><Link to="/developers" className="text-brand-600 hover:underline">{t('Build a clinic app on Spine')}</Link></p>
          {text === null && !failed && <Loading className="text-sm text-ink/60" />}
          {failed && <p className="text-sm text-red-600">{t('This text could not be loaded.')}</p>}
          {text !== null && <EnglishOnly />}
          {text !== null && <LegalText markdown={text} />}
        </div>
      </div>
    </PublicPage>
  );
}
