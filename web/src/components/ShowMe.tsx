import { useLocation } from 'react-router-dom';
import { screenWords, useI18n } from '../i18n';
import { controlsToShow, findControl, quotedWords, readControls, showControl } from '../screen-controls';

/**
 * Under an answer that names something to press: "Show me „Link nou”", for each control it quotes that is on the screen now (two at most). Pressed,
 * the control is brought into view and marked as with a highlighter; on a phone, where the chat covers the page, the chat first goes back to its
 * bubble (`onLeave`), so the person sees the mark and the button together. A control that erases is offered only when the question was about deleting.
 */
export default function ShowMe({ answer, question = '', onLeave }: { answer: string; question?: string; onLeave: () => boolean }) {
  const { t, lang } = useI18n();
  useLocation(); // drawn again on another page, where other controls are
  const app = screenWords(lang);
  // A button that erases is shown only to someone who asked about deleting (T-181).
  const found = controlsToShow(readControls(app), quotedWords(answer), question).slice(0, 2);
  if (found.length === 0) return null;
  const show = (words: string) => {
    const left = onLeave();
    // The page under the chat is let go of first on a phone, then the control is found again where it now is.
    window.setTimeout(() => { const el = findControl(words, app); if (el) showControl(el); }, left ? 300 : 0);
  };
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {found.map(words => (
        <button key={words} type="button" onClick={() => show(words)} className="rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs font-medium text-brand-800 hover:bg-brand-100">
          {t('Show me “{control}”', { control: words })}
        </button>
      ))}
    </div>
  );
}
