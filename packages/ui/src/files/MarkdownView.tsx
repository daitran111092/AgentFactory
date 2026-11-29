import { memo, useLayoutEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { openTab, updateView } from './state.ts';
import { resolveRel } from './viewMode.ts';

/** GitHub-style: lowercase, keep letters/numbers/_/-/spaces, each space becomes '-'. */
const slug = (s: string) => s.trim().toLowerCase().replace(/[^\p{L}\p{N}_\s-]/gu, '').replace(/\s/g, '-');

function scrollToId(from: Element, id: string) {
  try { id = decodeURIComponent(id); } catch { /* keep raw */ }
  from.closest('.fs-md')?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView?.();
}

export const MarkdownView = memo(function MarkdownView({ root, path, content }: { root: string; path: string; content: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Ids are assigned from the rendered DOM in document order, so duplicates get -1, -2 … deterministically.
  useLayoutEffect(() => {
    const seen = new Map<string, number>();
    ref.current?.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
      const base = slug(h.textContent ?? '');
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      h.id = n ? `${base}-${n}` : base;
    });
  }, [content]);
  return (
    <div className="fs-md" data-testid="fs-md-view" ref={ref}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ href, children }) => {
            const h = href ?? '';
            if (/^(https?:|mailto:)/i.test(h)) return <a href={h} target="_blank" rel="noopener noreferrer">{children}</a>;
            return (
              <a
                href={h}
                onClick={(e) => {
                  e.preventDefault();
                  if (h.startsWith('#')) { scrollToId(e.currentTarget, h.slice(1)); return; }
                  const to = resolveRel(path, h);
                  if (!to) return;
                  if (to === path) {
                    const i = h.indexOf('#');
                    if (i >= 0) scrollToId(e.currentTarget, h.slice(i + 1));
                    return;
                  }
                  updateView(root, (v) => openTab(v, to, true));
                }}
              >{children}</a>
            );
          },
          img: ({ alt }) => <span className="fs-md-img">{alt}</span>,
        }}
      >{content}</ReactMarkdown>
    </div>
  );
});
