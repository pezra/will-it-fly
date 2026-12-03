/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_RELEASE?: string;
  readonly VITE_SENTRY_DSN?: string;
}

declare module "virtual:site-tiles" {
  const manifest: import("../core/sites/tiles").TileManifest;
  export default manifest;
}
