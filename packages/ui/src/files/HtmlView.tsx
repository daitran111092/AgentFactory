import { memo, useEffect, useState } from 'react';

/**
 * Served from a blob: URL, not srcDoc: a srcDoc document inherits the app's base URL, so relative links would navigate
 * the frame to the Agent Factory app itself (a blob: base fails harmlessly instead). Chrome also refuses `#fragment`
 * navigation inside a sandboxed blob document, so a small appended script scrolls to fragment targets itself.
 * Scripts may run, but without allow-same-origin the page is an opaque origin: no access to the app, its token or cookies.
 */
const FRAGMENT_LINKS = `<script>document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href^="#"]');if(!a)return;e.preventDefault();var id=a.getAttribute('href').slice(1);try{id=decodeURIComponent(id)}catch(_){}var t=id?document.getElementById(id)||document.getElementsByName(id)[0]:document.documentElement;if(t)t.scrollIntoView()});</script>`;

export const HtmlView = memo(function HtmlView({ path, content }: { path: string; content: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([content + FRAGMENT_LINKS], { type: 'text/html' }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [content]);
  return (
    <iframe
      className="fs-html"
      data-testid="fs-html-view"
      sandbox="allow-scripts"
      src={url ?? undefined}
      title={path.slice(path.lastIndexOf('/') + 1)}
    />
  );
});
