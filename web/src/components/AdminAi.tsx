import { useEffect, useState } from 'react';
import { api, type AdminAiPage } from '../api';
import { useI18n } from '../i18n';
import { useFormat } from '../format';

/**
 * The AI page of the operator: which model each provider answers with, and what each model costs. A model is saved only once the relay has checked that its provider is
 * configured and answers for it (the relay holds the credentials, so it is the one asked); which provider the relay calls is the deployment's. The prices are read from the providers'
 * public pages and only proposed here: nothing changes until the administrator applies one, because the euro ceilings are made of them. For an administrator only.
 */
export default function AdminAi() {
  const { t } = useI18n();
  const [page, setPage] = useState<AdminAiPage | null>(null);
  const [message, setMessage] = useState<{ where: string; text: string; error: boolean } | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  useEffect(() => { api.admin.ai().then(setPage).catch(() => setPage(null)); }, []);
  // While the relay has not taken up a change (it reads it every half minute), the page asks again every ten seconds, so "Switching" ends by itself.
  const waiting = !!page && switchingTo(page) !== null;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => { api.admin.ai().then(setPage).catch(() => undefined); }, 10_000);
    return () => window.clearInterval(timer);
  }, [waiting]);
  if (!page) return null;
  const run = async (where: string, work: () => Promise<AdminAiPage>, done: string) => {
    setMessage(null);
    setWorking(where);
    try { setPage(await work()); setMessage({ where, text: done, error: false }); } catch (err) { setMessage({ where, text: err instanceof Error ? err.message : t('Could not save'), error: true }); } finally { setWorking(null); }
  };
  return (
    <AiPanel
      page={page} working={working} message={message}
      onSetModel={(provider, model) => void run(provider, () => api.admin.setAiModel(provider, model), model ? t('Saved: the provider is configured and answered.') : t('Back to the environment’s model.'))}
      onFetch={() => void run('fetch', () => api.admin.fetchAiPrices(), t('Read the providers’ price pages.'))}
      onApply={model => void run(`price-${model}`, () => api.admin.applyAiPrice(model), t('Applied.'))}
      onForget={model => void run(`price-${model}`, () => api.admin.setAiPrice(model, null), t('Forgotten: the default price applies.'))}
    />
  );
}

/** The model the relay is about to answer with, where a change saved here has not reached it yet (it reads the choice every half minute); null where it runs what is chosen. */
export function switchingTo(page: AdminAiPage): string | null {
  const active = page.providers.find(p => p.running);
  if (!active || !page.relay) return null;
  const wanted = active.model ?? page.relay.environment_model;
  // The model, or only where it comes from (the environment's own model chosen here, or a choice cleared), is not what the relay runs yet.
  return wanted && (wanted !== page.relay.model || !!active.model !== page.relay.chosen) ? wanted : null;
}

export interface AiPanelProps {
  page: AdminAiPage;
  /** What is being done now (a provider's id, `fetch` or `price-<model>`), so its button says so and the others wait. */
  working: string | null;
  message: { where: string; text: string; error: boolean } | null;
  onSetModel: (provider: string, model: string | null) => void;
  onFetch: () => void;
  onApply: (model: string) => void;
  onForget: (model: string) => void;
}

export function AiPanel({ page, working, message, onSetModel, onFetch, onApply, onForget }: AiPanelProps) {
  const { t } = useI18n();
  const format = useFormat();
  const [typed, setDraft] = useState<string | null>(null);
  const active = page.relay ? page.providers.find(p => p.running) ?? null : null;
  const switching = switchingTo(page);
  const draft = typed ?? active?.model ?? '';
  const changed = !!active && draft.trim() !== '' && draft.trim() !== (active.model ?? '');
  // Up to three decimals, written as they are (no locale's grouping or rounding of a price per million tokens).
  const euro = (n: number) => String(Math.round(n * 1000) / 1000);
  const say = (where: string | ((w: string) => boolean)) => message && (typeof where === 'string' ? message.where === where : where(message.where)) && <p role="status" className={`mt-2 text-sm ${message.error ? 'text-red-700' : 'text-green-700'}`}>{message.text}</p>;
  const labelOf = (id: string | null) => page.providers.find(p => p.id === id)?.label ?? id ?? '?';

  return (
    <section>
      <h2 className="text-lg font-semibold text-gray-900">{t('AI')}</h2>
      <p className="mt-1 text-sm text-gray-600">{t('The model the relay answers with. Which provider it calls is the deployment’s (SPINE_LLM_PROVIDER on the relay); its model is chosen here, and a change is saved only after the relay confirms the provider answers for it.')}</p>
      {/* Only the provider the relay runs: a model kept for another would change nothing until the deployment changed the provider. */}
      {!active && (
        <p className="mt-3 text-sm text-gray-700">
          {page.relay
            ? t('The relay runs {provider} with {model}{source}.', { provider: labelOf(page.relay.provider), model: page.relay.model ?? '?', source: page.relay.chosen ? ` (${t('set here')})` : ` (${t('from the environment')})` })
            : t('The relay did not answer, so what it runs is not shown and a model cannot be saved now.')}
        </p>
      )}
      {active && (
        <div className="mt-5 rounded-xl border border-gray-200 bg-surface px-5 py-4">
          <p className="text-sm font-medium">{active.label}</p>
          <p className="mt-0.5 text-xs text-gray-600">
            {switching
              ? t('Switching to {model}: the relay takes it up within half a minute.', { model: switching })
              : t('Answers with {model}, {source}.', { model: page.relay?.model ?? active.model ?? '?', source: page.relay?.chosen ? t('set here') : t('from the environment') })}
          </p>
          <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); if (changed) onSetModel(active.id, draft.trim()); }}>
            <label className="sr-only" htmlFor={`ai-model-${active.id}`}>{t('Model of {provider}', { provider: active.label })}</label>
            <input id={`ai-model-${active.id}`} list={`ai-suggest-${active.id}`} value={draft} placeholder={t('a model id')} onChange={e => setDraft(e.target.value)} className="w-72 rounded-full border border-gray-300 bg-surface px-4 py-1.5 text-sm focus:border-brand-500" />
            <datalist id={`ai-suggest-${active.id}`}>{active.suggestions.map(s => <option key={s} value={s} />)}</datalist>
            <button type="submit" disabled={!changed || working !== null} className="rounded bg-brand-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40">{working === active.id ? t('Checking…') : t('Check and save')}</button>
            {active.model && <button type="button" disabled={working !== null} onClick={() => { setDraft(null); onSetModel(active.id, null); }} className="rounded px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-100">{t('Use the environment’s model')}</button>}
          </form>
          {say(active.id)}
        </div>
      )}

      <h3 className="mt-10 font-medium">{t('What a model costs')}</h3>
      <p className="mt-1 text-sm text-gray-600">{t('Euros for a million tokens, in and out: the cost estimate, and so the euro ceilings, are counted from these. A model with no price of its own uses {input} in and {output} out.', { input: euro(page.prices.default.input), output: euro(page.prices.default.output) })}</p>
      {page.prices.models.length > 0 && (
        <ul className="mt-3 divide-y divide-gray-200 rounded-xl border border-gray-200 bg-surface text-sm">
          {page.prices.models.map(m => (
            <li key={m.model} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
              <span>{m.model}: {euro(m.input)} {t('in')}, {euro(m.output)} {t('out')}</span>
              <button type="button" disabled={working !== null} onClick={() => onForget(m.model)} className="rounded px-3 py-1 text-gray-700 hover:bg-gray-100">{t('Reset')}</button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="button" disabled={working !== null} onClick={() => onFetch()} className="rounded border border-gray-300 px-4 py-1.5 text-sm font-medium hover:bg-gray-100 disabled:opacity-40">{working === 'fetch' ? t('Reading…') : t('Fetch prices now')}</button>
        <span className="text-sm text-gray-600">{page.prices.fetched_at ? t('Last read {time}. They are read every day.', { time: format.dateTime(page.prices.fetched_at) }) : t('Not read yet. They are read every day.')}</span>
      </div>
      {say(w => w === 'fetch' || w.startsWith('price-'))}
      {page.prices.problems.length > 0 && <ul className="mt-3 list-disc pl-5 text-sm text-red-700">{page.prices.problems.map(p => <li key={p}>{p}</li>)}</ul>}
      {page.prices.proposals.length > 0 && (
        <div className="mt-4">
          <p className="text-sm font-medium">{t('The providers’ pages give other prices for these models. Nothing is changed until you apply one.')}</p>
          <ul className="mt-2 divide-y divide-gray-200 rounded-xl border border-gray-200 bg-surface text-sm">
            {page.prices.proposals.map(p => (
              <li key={p.model} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <span>
                  <span className="font-medium">{p.model}</span>{' '}
                  {p.source === 'model' && <span className="mr-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600" title={t('The page’s layout gave the parser nothing, so the relay’s model read it; both numbers were found on the page next to the model’s name.')}>{t('read by the model')}</span>}
                  <span className="text-gray-600">{t('now {input} in, {output} out', { input: euro(p.current.input), output: euro(p.current.output) })}</span>{' → '}
                  <span>{t('{input} in, {output} out', { input: euro(p.inputPerMillionEur), output: euro(p.outputPerMillionEur) })}</span>
                  <span className="ml-2 text-xs text-gray-500">{t('{inputUsd} / {outputUsd} dollars at {rate} euros a dollar', { inputUsd: p.inputUsd, outputUsd: p.outputUsd, rate: p.rate })}</span>
                </span>
                <button type="button" disabled={working !== null} onClick={() => onApply(p.model)} className="rounded bg-brand-600 px-4 py-1 font-medium text-white hover:bg-brand-700 disabled:opacity-40">{t('Apply')}</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
