import React from 'react';
import ReactDOM from 'react-dom/client';
import { api, type RegroupPlanView, type UploadDocument } from '../../src/api';
import { I18nProvider } from '../../src/i18n';
import { RegroupToolbar, useRegroup } from '../../src/components/AutoRegroup';
import Working from '../../src/components/Working';
import UpgradeDialog from '../../src/components/UpgradeDialog';
import { MemoryRouter } from 'react-router-dom';
import '../../src/index.css';

// The card of the grouping screen with invented answers in place of the core's: ?mode= idle | running | plan | empty | failed | locked, &lang=
const q = new URLSearchParams(location.search);
const mode = q.get('mode') ?? 'idle';
try { localStorage.setItem('spine.lang', q.get('lang') ?? 'en'); } catch { /* the language stays the default */ }
const docs: UploadDocument[] = [
  { id: 'd1', title: 'Consultation, Example Clinic', doc_type: 'consult', doc_date: '2026-03-02', provider: 'Example Clinic', page_start: 1, page_end: 3, reviewed: false, needs_reading: true },
  { id: 'd2', title: null, doc_type: null, doc_date: null, provider: null, page_start: 4, page_end: 8, reviewed: false, needs_reading: true },
];
const plan: RegroupPlanView = {
  created_at: new Date().toISOString(), pages_considered: 8, pages_unreadable: 0, unchanged_groups: 0, model_calls: 4,
  groups: [
    { page_ids: ['p1', 'p2', 'p5'], page_numbers: [1, 2, 5], status: 'validated', confidence: 0.94, title: 'Laboratory report', reason: 'The three pages carry the same sample number and continue one table of results.', from_documents: ['d1', 'd2'] },
    { page_ids: ['p3', 'p4'], page_numbers: [3, 4], status: 'uncertain', confidence: 0.58, title: null, reason: 'Both pages come from the same clinic, but the second may start a new letter.', from_documents: ['d1', 'd2'] },
    { page_ids: ['p6', 'p7', 'p8'], page_numbers: [6, 7, 8], status: 'unchecked', confidence: 0, title: null, reason: '', from_documents: ['d2'] },
  ],
};
const running = { status: 'running' as const, step: 'checking', progress: 40, started_at: new Date().toISOString() };
const done = { status: 'done' as const, step: 'done', progress: 100, started_at: new Date().toISOString() };
const sf = api.sourceFiles as unknown as Record<string, unknown>;
sf.regroupAnalyze = async () => (mode === 'running' ? running : done);
sf.regroupState = async () => {
  if (mode === 'running') return { job: running, plan: null };
  if (mode === 'failed') return { job: { ...done, status: 'failed' as const, step: 'failed' }, plan: null };
  return { job: done, plan: mode === 'empty' ? { ...plan, groups: [] } : plan };
};
sf.regroupApply = async () => ({ touched: [] });
// The upgrade dialog: a Premium monthly subscriber (mode=upgrade), a free account (mode=upgrade-free), a member of a family plan (mode=upgrade-member).
const bl = api.billing as unknown as Record<string, unknown>;
const premium = { status: 'active', interval: 'month', founding: false, ends_at: null, renews_at: '2026-12-20T00:00:00Z', provider: 'payments' };
bl.get = async () => ({ enabled: true, plan: mode === 'upgrade-free' ? 'free' : mode === 'upgrade-member' ? 'family' : 'premium', seat: mode === 'upgrade-member' ? 'member' : 'none', subscription: mode === 'upgrade-free' ? null : premium,
  prices: { currency: 'EUR', premium: { year: 49, month: 4.99 }, founding: { year: 39 }, family: { year: 89, month: 8.99 }, essential: { year: 24.9, month: 2.49 } }, family: true, essential: true });
bl.previewChange = async () => ({ plan: 'family', interval: 'month', at: Math.floor(Date.now() / 1000), from: { plan: 'premium', interval: 'month' }, due_now: { minor: 267, currency: 'EUR' }, renews: { minor: 899, currency: 'EUR', at: '2026-12-20T00:00:00Z' }, founding_lost: false });

/** The line above the documents, on its own: the full suggestion is drawn by the real app (`npm run check:sort`). */
function Toolbar() { const regroup = useRegroup('u1'); return <RegroupToolbar regroup={regroup} locked={mode === 'locked'} />; }

ReactDOM.createRoot(document.getElementById('root')!).render(
  mode.startsWith('upgrade') ? <I18nProvider><MemoryRouter><p className="p-6 text-sm text-gray-500">Profiles (the page behind the dialog)</p><UpgradeDialog request={mode === 'upgrade-member' ? { need: 'reading' } : { need: 'people' }} onClose={() => undefined} /></MemoryRouter></I18nProvider> :
  mode === 'working' ? <I18nProvider><p className="p-6 text-sm text-gray-500">Start over (the account page behind the spinner)</p><Working text={q.get('lang') === 'ro' ? 'Se șterg documentele tale…' : 'Erasing your records…'} /></I18nProvider> :
  <I18nProvider><Toolbar /></I18nProvider>,
);
