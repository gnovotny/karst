/**
 * The Cloudflare Worker build a deploy uploads: what `vite build --mode cloudflare` writes for an
 * exported SQLite app (`dist/client/` and `dist/server/` with its `wrangler.json`), and what the
 * tab build (native and browser runtime) produces from the exporter's in-memory tree. The deploy client
 * (`deploy.ts`) reads only this.
 */
/** One file, by its path inside its folder (no leading `/`, `/`-separated). */
export interface CloudflareBuildFileV1 {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/**
 * The Worker's configuration, as the tree's `wrangler.jsonc` states it (the Vite plugin's
 * `dist/server/wrangler.json` carries the same fields).
 */
export interface CloudflareWorkerConfigV1 {
  /** `name`: the script name, and the first label of its `workers.dev` host. */
  readonly name: string;
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  /** `d1_databases`: created at deploy (a temporary account holds one D1 database). */
  readonly d1Databases: readonly { readonly binding: string; readonly databaseName: string }[];
  /** `durable_objects.bindings`. */
  readonly durableObjects: readonly { readonly name: string; readonly className: string }[];
  /**
   * `migrations`, in order. The tab build refuses a migration with any step but
   * `new_sqlite_classes` (renamed, deleted or KV-backed classes) with KST_CLOUDFLARE_BUILD_UNSUPPORTED.
   */
  readonly migrations: readonly {
    readonly tag: string;
    readonly newSqliteClasses: readonly string[];
  }[];
}

export interface CloudflareWorkerBuildV1 {
  readonly worker: CloudflareWorkerConfigV1;
  /**
   * The Worker's ES modules (`dist/server/` without `wrangler.json`); `main` names one of them.
   * The tab build emits one, `server.js`.
   */
  readonly main: string;
  readonly modules: readonly CloudflareBuildFileV1[];
  /** The static assets (`dist/client/`), served at `/<path>`. */
  readonly assets: readonly CloudflareBuildFileV1[];
}
