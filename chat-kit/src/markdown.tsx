import { Fragment, type ReactNode } from 'react';
import { blocksOf } from './markdown-blocks.js';

/**
 * The small part of Markdown a model's answer uses: paragraphs, bulleted and numbered lists, **bold**, *italic*, `code`, and, when the app gives their
 * form, the citations it asks its model to write (`[D1]`, say), which `cite` turns into links. Rendered as React elements, never as HTML, so nothing in an
 * answer can inject markup. Anything else stays as the text it is.
 */
const MARKS = String.raw`\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\s][^*\n]*\*|` + '`[^`\\n]+`';

/** `citation`: what one citation looks like inside its brackets (a pattern's source, without anchors), or none. */
export function inline(text: string, cite: (label: string) => ReactNode, citation?: string, depth = 0): ReactNode[] {
  const split = new RegExp(`(${MARKS}${citation ? `|\\[(?:${citation})\\]` : ''})`, 'g');
  const cited = citation ? new RegExp(`^\\[(${citation})\\]$`) : null;
  return text.split(split).map((part, i) => {
    if (!part) return null;
    const c = cited?.exec(part);
    if (c) return <Fragment key={i}>{cite(c[1]!)}</Fragment>;
    if (depth < 2 && /^(\*\*|__)[\s\S]+\1$/.test(part)) return <strong key={i}>{inline(part.slice(2, -2), cite, citation, depth + 1)}</strong>;
    if (depth < 2 && /^\*[^*\s][^*\n]*\*$/.test(part)) return <em key={i}>{inline(part.slice(1, -1), cite, citation, depth + 1)}</em>;
    if (/^`[^`\n]+`$/.test(part)) return <code key={i}>{part.slice(1, -1)}</code>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export function Markdown({ text, cite = () => null, citation }: { text: string; cite?: (label: string) => ReactNode; citation?: string }) {
  return (
    <div className="ck-md">
      {blocksOf(text).map((block, i) => {
        if (block.kind === 'p') return <p key={i}>{inline(block.text, cite, citation)}</p>;
        if (block.kind === 'hr') return <hr key={i} />;
        const Tag = block.kind === 'ul' ? 'ul' : 'ol';
        return (
          <Tag key={i}>
            {block.items.map((item, n) => <li key={n} className={item.indent ? 'ck-indent' : undefined}>{inline(item.text, cite, citation)}</li>)}
          </Tag>
        );
      })}
    </div>
  );
}
