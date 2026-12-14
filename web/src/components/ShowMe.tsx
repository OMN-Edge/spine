import { useLocation } from 'react-router-dom';
import { ShowMe as KitShowMe } from '@omn-edge/chat-kit';
import { screenWords, useI18n } from '../i18n';
import { SPINE_SCREEN } from '../screen-controls';

/**
 * Under an answer that names something to press: "Show me „Link nou”" (chat-kit), for Spine's screens in the person's language. A button that erases is
 * shown only to someone who asked about deleting (T-181).
 */
export default function ShowMe({ answer, question = '', onLeave }: { answer: string; question?: string; onLeave: () => boolean }) {
  const { lang } = useI18n();
  useLocation(); // drawn again on another page, where other controls are
  return <KitShowMe answer={answer} question={question} app={screenWords(lang)} rules={SPINE_SCREEN} onLeave={onLeave} />;
}
