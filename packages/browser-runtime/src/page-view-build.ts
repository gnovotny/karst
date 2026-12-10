// Compiles the launcher view (`web/page-view/`) for one release at image assembly. Its imports of
// Solid and the catalog become the release library's own `/m/r/` URLs, so the view shares its bytes
// and compiled code with the editor through the HTTP and code caches. Only the view's own files, the
// catalog's Karst mark (`@karst/catalog/karst-mark`), Helm's look (`@karst/catalog/helm-look`) and
// Karst's own shared pieces (`@karst/catalog/internal`) are bundled: any other package import, or a relative import out of `web/page-view/` or those
// sources, fails the build.
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { transformAsync } from "@solidjs/compiler";
import { build } from "esbuild";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const PAGE_VIEW_DIR = join(PACKAGE_ROOT, "web/page-view");
/** The Karst mark's sources in the catalog, which the view bundles instead of binding. */
const MARK_DIR = join(REPOSITORY_ROOT, "packages/catalog/src/karst-mark");
/** Helm's look in the catalog, which the view bundles to show Studio's theme. */
const LOOK_DIR = join(REPOSITORY_ROOT, "packages/catalog/src/helm-look");
/** Karst's own shared pieces outside the public catalog (`@karst/catalog/internal`): the GitHub link. */
const INTERNAL_DIR = join(REPOSITORY_ROOT, "packages/catalog/src/internal");
const BUNDLED_DIRS = [MARK_DIR, LOOK_DIR, INTERNAL_DIR];
const BUNDLED_ENTRIES: Readonly<Record<string, string>> = Object.freeze({
  "@karst/catalog/karst-mark": join(MARK_DIR, "karst-mark.js"),
  "@karst/catalog/karst-mark/solid": join(MARK_DIR, "karst-mark-solid.tsx"),
  "@karst/catalog/helm-look": join(LOOK_DIR, "helm-look.js"),
  "@karst/catalog/internal": join(INTERNAL_DIR, "internal.tsx"),
});

/**
 * What the release binds the view to (`BROWSER_PAGE_VIEW_BINDINGS_FILE`, written by the
 * project-service host child's release library producer).
 */
export interface PageViewBindings {
  /** The base library's URL: `solid-js`, `@solidjs/web` and `@solidjs/signals`. */
  readonly base: string;
  /** The `karst/catalog` partition root's URL. */
  readonly catalog: string;
  /** The shell manifest's UI stylesheet and shell stylesheet paths. */
  readonly stylesheets: readonly string[];
}

const RELEASE_MODULE_URL = /^\/m\/r\/b3-[0-9a-f]{32}\.js$/u;
const SHELL_STYLESHEET_URL = /^\/__karst\/project\/shell\/stylesheet\/b3:[0-9a-f]{32}$/u;

/**
 * Every file under `web/page-view/` and the bundled catalog sources but stories, repository-relative and
 * sorted: the view's assembly inputs. Stories (`*.stories.tsx`, loaded by `tools/storybook`) are
 * never bundled, so editing one keeps the image version.
 */
export async function pageViewSourcePaths(): Promise<string[]> {
  const entries = (
    await Promise.all(
      [PAGE_VIEW_DIR, ...BUNDLED_DIRS].map((dir) =>
        readdir(dir, { recursive: true, withFileTypes: true }),
      ),
    )
  ).flat();
  return entries
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".stories.tsx"))
    .map((entry) => relative(REPOSITORY_ROOT, join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * The view as one ES module whose only imports are the bound release URLs. `root` holds the view's
 * sources, entry `page-view.tsx`; tests pass their own.
 */
export async function buildPageView(
  bindings: PageViewBindings,
  root: string = PAGE_VIEW_DIR,
): Promise<Uint8Array> {
  for (const url of [bindings.base, bindings.catalog]) {
    if (!RELEASE_MODULE_URL.test(url))
      throw new TypeError(`page view binding is not a release module URL: ${url}`);
  }
  if (
    bindings.stylesheets.length === 0 ||
    !bindings.stylesheets.every((url) => SHELL_STYLESHEET_URL.test(url))
  )
    throw new TypeError("page view stylesheets are not shell stylesheet paths");
  // Source specifier to release URL: the view types against the workspace catalog.
  const specifiers: Readonly<Record<string, string>> = {
    "solid-js": bindings.base,
    "@solidjs/web": bindings.base,
    "@solidjs/signals": bindings.base,
    "@karst/catalog": bindings.catalog,
  };
  const result = await build({
    entryPoints: [join(root, "page-view.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    logLevel: "silent",
    // The repository's tsconfig does not reach the build: its settings are the view's own.
    tsconfigRaw: {},
    define: { PAGE_VIEW_STYLESHEETS: JSON.stringify(bindings.stylesheets) },
    plugins: [
      {
        name: "page-view-release",
        setup(api) {
          // esbuild filters are Go regular expressions, which take no `u` flag.
          api.onResolve({ filter: /^[^./]/ }, (args) => {
            const bundled = BUNDLED_ENTRIES[args.path];
            if (bundled !== undefined) return { path: bundled };
            const url = specifiers[args.path];
            if (url === undefined)
              return {
                errors: [
                  {
                    text: `the page view may import only ${[...Object.keys(specifiers), ...Object.keys(BUNDLED_ENTRIES)].join(", ")}`,
                  },
                ],
              };
            return { path: url, external: true };
          });
          api.onResolve({ filter: /^\./ }, (args) => {
            const path = resolve(args.resolveDir, args.path);
            if (![root, ...BUNDLED_DIRS].some((dir) => path.startsWith(`${dir}${sep}`)))
              return { errors: [{ text: `the page view may not import ${args.path}` }] };
            return undefined;
          });
          api.onLoad({ filter: /\.tsx$/ }, async (args) => ({
            // Solid's DOM output with the release's client options: delegated events, no hydration
            // (the view renders on the client only), and conditionals wrapped in memos.
            contents: (
              await transformAsync(await readFile(args.path, "utf8"), {
                filename: args.path,
                generate: "dom",
                hydratable: false,
                moduleName: "@solidjs/web",
                builtIns: [],
                wrapConditionals: true,
                delegateEvents: true,
              })
            ).code,
            loader: "ts",
          }));
        },
      },
    ],
  });
  const output = result.outputFiles[0]?.contents;
  if (output === undefined) throw new Error("page view build emitted no module");
  return output;
}
