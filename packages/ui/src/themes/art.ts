import { useEffect, useState } from 'react';
import { artFiles } from './art-files.ts';

/**
 * Character artwork is not ours to redistribute, so it lives in the gitignored `packages/ui/art/` and only reaches a
 * bundle built with VITE_AF_ART=1 (personal builds). Loaders are lazy: a theme fetches its images only once chosen.
 */
/** URL of `<theme>/<file>` under art/, or null when this build has none: the theme then does without it. */
export function useArt(name: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void artFiles[`../../art/${name}`]?.().then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [name]);
  return url;
}
