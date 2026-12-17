/// <reference types="vite/client" />

/** ids of every control in the window, read from the source at build time (electron.vite.config.ts, BACKLOG 26) */
declare module 'virtual:ui-catalog' {
  const ids: string[];
  export default ids;
}
