/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __BUILD_COMMIT__: string;
declare const __BUILD_DATE__: string;

interface ImportMetaEnv {
  /** "1" = the phone / standalone build: no desktop server (src/local). */
  readonly VITE_LOCAL?: string;
}
