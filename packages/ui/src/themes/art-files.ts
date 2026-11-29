/** Default build: no character artwork. vite.config swaps in art-files.local.ts when VITE_AF_ART=1. */
export const artFiles: Record<string, () => Promise<string>> = {};
