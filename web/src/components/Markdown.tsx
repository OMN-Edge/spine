import type { ReactNode } from 'react';
import { Markdown as KitMarkdown } from '@omn-edge/chat-kit';

/** The citations Spine asks its model to write: a document, a test, a chain or a share's section ([D1.results]), which the caller turns into links. */
export const CITATION = '[DTCS]\\d+(?:\\.[a-z0-9_]+)?';

/** An answer's Markdown (chat-kit), with Spine's citations. */
export default function Markdown({ text, cite }: { text: string; cite: (label: string) => ReactNode }) {
  return <KitMarkdown text={text} cite={cite} citation={CITATION} />;
}
