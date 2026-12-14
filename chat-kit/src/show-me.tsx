import { controlsToShow, findControl, quotedWords, readControls, showControl, type AppWords, type ScreenRules } from './screen.js';
import { useChatKit } from './settings.js';

/**
 * Under an answer that names something to press: "Show me “New link”", for each control it quotes that is on the screen now (two at most). Pressed,
 * the control is brought into view and marked as with a highlighter; on a phone, where the chat covers the page, the chat first goes back to its
 * button (`onLeave`, which says whether it did), so the person sees the mark and the button together. A control that erases is offered only when
 * the question was about deleting. Draw it again when the page changes (another route has other controls).
 */
export function ShowMe({ answer, question = '', app, rules, onLeave }: { answer: string; question?: string; app: AppWords; rules?: ScreenRules; onLeave: () => boolean }) {
  const { words } = useChatKit();
  const found = controlsToShow(readControls(app, rules), quotedWords(answer), question).slice(0, 2);
  if (found.length === 0) return null;
  const show = (control: string) => {
    const left = onLeave();
    // The page under the chat is let go of first on a phone, then the control is found again where it now is.
    window.setTimeout(() => { const el = findControl(control, app, rules); if (el) showControl(el); }, left ? 300 : 0);
  };
  return (
    <div className="ck-show-me-row">
      {found.map(control => (
        <button key={control} type="button" onClick={() => show(control)} className="ck-show-me-button">
          {words('Show me “{control}”', { control })}
        </button>
      ))}
    </div>
  );
}
