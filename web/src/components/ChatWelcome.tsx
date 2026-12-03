import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { HELP_TOPICS, START_TOPICS, helpTopic, HELP_VALUES } from 'spine-core/help';
import { api } from '../api';
import { useOnDataChanged } from '../dataChanged';
import { useGuide } from '../guide';
import { useI18n } from '../i18n';

// A question is a link, an action a 4px rectangle (docs/design.md): no pill here, which is what a state or a filter looks like.
const question = 'block text-left text-sm text-brand-700 hover:underline disabled:opacity-50';
const action = 'rounded px-3.5 py-1.5 text-sm font-medium';

/** The greeting stands while the person has nothing of their own and has not looked around with the sample: once the sample is in, there are records to ask about. */
export const showsGreeting = (welcomeDone: boolean, uploads: number, samplesIn: boolean): boolean => !welcomeDone && uploads === 0 && !samplesIn;

/** The four questions the greeting offers, of the seven about how Spine works: what a person with nothing here yet asks first. */
export const GREETING_TOPICS = ['adding', 'checking', 'sharing', 'privacy'];

/**
 * What an empty conversation shows, apart from how it is decided. `greeting`: a welcome, the two first things to do as buttons, four
 * questions about how Spine works. Otherwise questions about the person's records, and the questions about Spine underneath. Under
 * either, one line on what an answer is, with the rest folded.
 */
export function WelcomeCard({ greeting, suggestions, busy, onAsk, onHelp, onAdd }: {
  greeting: boolean;
  suggestions: string[];
  busy: boolean;
  onAsk: (question: string) => void;
  onHelp: (topic: string) => void;
  onAdd: () => void;
}) {
  const { t } = useI18n();
  const topics = (ids: string[]) => (
    <ul className="space-y-1.5">
      {HELP_TOPICS.filter(topic => ids.includes(topic.id)).map(topic => (
        <li key={topic.id}><button type="button" disabled={busy} onClick={() => onHelp(topic.id)} className={question}>{t(topic.question)}</button></li>
      ))}
    </ul>
  );
  const about = (
    <div className="text-xs leading-relaxed text-gray-500">
      <p>{t('Answers come only from your own documents, and are not medical advice.')}</p>
      <details className="mt-1">
        <summary className="cursor-pointer text-brand-700 hover:underline">{t('More about answers')}</summary>
        <p className="mt-1.5">{t('Answers come only from your own documents, with links to where they came from. They are a reading of what the documents say, not medical advice: ask your doctor what they mean for you.')}</p>
        <p className="mt-1.5">{t('Each question sends your words, the conversation so far, and the summaries, notes, results, details and doctors of the matching documents (and the text of a few pages when the assistant reads them) to the AI model this server uses. Your conversations are kept in your archive, in History, until you delete them.')}</p>
      </details>
    </div>
  );

  if (greeting) {
    return (
      <div className="space-y-4">
        <div className="space-y-2 text-sm text-gray-900">
          <p className="font-medium">{t('Welcome to Spine')}</p>
          <p>{t('Spine keeps your medical records in one place, reads them for you, and lets you share them with a doctor when you choose.')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onAdd} className={`${action} bg-brand-600 text-white hover:bg-brand-700`}>{t('Add a document')}</button>
          <a href="/demo" target="_blank" rel="noopener" className={`${action} border border-gray-300 text-gray-800 hover:bg-gray-50`}>{t('Look around the demo')}</a>
        </div>
        <p className="pt-1 text-xs text-gray-500">{t('Or ask how it works:')}</p>
        {topics(GREETING_TOPICS)}
        {about}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ul className="space-y-1.5">
        {suggestions.map(q => <li key={q}><button type="button" disabled={busy} onClick={() => onAsk(q)} className={question}>{q}</button></li>)}
      </ul>
      <p className="text-xs text-gray-500">{t('How Spine works:')}</p>
      {topics(START_TOPICS)}
      {about}
    </div>
  );
}

/**
 * What an empty conversation shows. To someone who has not added anything yet: a welcome. To everyone else: questions about their
 * records. None of it calls a model: the answers about Spine are fixed text (core's help.ts), written into the conversation when asked for.
 */
export function ChatWelcome({ suggestions, onAsk, onHelp, onLeave, busy }: {
  suggestions: string[];
  onAsk: (question: string) => void;
  onHelp: (topic: string) => void;
  /** The person went somewhere from here: on a phone the panel covers the page, so it closes. */
  onLeave: () => void;
  busy: boolean;
}) {
  const guide = useGuide();
  const navigate = useNavigate();
  // An account that took the sample records in before they moved to the demo has records to ask about.
  const [samplesIn, setSamplesIn] = useState(false);
  const greeting = !!guide?.state && showsGreeting(guide.isDone('welcome'), guide.state.progress.uploads, samplesIn);
  const readSamples = () => { api.demo.state().then(s => setSamplesIn(s.loaded)).catch(() => undefined); };
  useEffect(readSamples, []);
  useOnDataChanged(readSamples);
  const finish = () => guide?.done('welcome');
  return (
    <WelcomeCard
      greeting={greeting} suggestions={suggestions} busy={busy} onAsk={onAsk}
      onHelp={topic => { finish(); onHelp(topic); }}
      onAdd={() => { finish(); navigate('/upload'); onLeave(); }}
    />
  );
}

/** A question about Spine as the person asked it, or its fixed answer, in their language. */
export function HelpMessage({ topic, role }: { topic: string; role: 'user' | 'assistant' }) {
  const { t } = useI18n();
  const found = helpTopic(topic);
  if (!found) return null;
  if (role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-xl rounded-br-md bg-brand-50 px-3.5 py-2 text-sm text-gray-900">{t(found.question)}</p>
      </div>
    );
  }
  return (
    <div className="space-y-2 text-sm text-gray-900">
      {found.paragraphs.map(p => <p key={p}>{t(p, HELP_VALUES)}</p>)}
      <p className="text-xs text-gray-500">{t('From Spine’s own help, not written by the AI model.')}</p>
    </div>
  );
}
