/// <reference types="vite/client" />
/** Personal builds only (VITE_AF_ART=1); nothing imports this otherwise, so the art stays out of the bundle. */
export const artFiles = import.meta.glob<string>('../../art/*/*', { query: '?url', import: 'default' });
