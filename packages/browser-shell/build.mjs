// Browser-shell production bundle. The entry consumes only
// served artifact assets and the runtime renderer; it never reaches the authoring
// ladder or TypeScript compiler.
import { BROWSER_SHELL_ASSET_KINDS, BROWSER_SHELL_ASSET_ROOT } from "@karst/os/browser-layout";
import { build } from "esbuild";
import { asciiJavaScript } from "../../scripts/ascii-javascript.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

export const browserShellBuildOptions = Object.freeze({
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  minify: true,
  metafile: true,
});

/** Retired runtime modules that must be absent from the compiled graph. */
export const FORBIDDEN_RUNTIME_INPUTS = Object.freeze([
  "/component-instances.ts",
  "/packages/nf-interpreter/",
  "/packages/nf-transform/",
  "/packages/authoring/",
  "/normalize-source.ts",
  "/packages/client-runtime/src/index.ts",
]);

/** String literals that must not appear in emitted JS even if DCE hid the module. */
export const FORBIDDEN_EMITTED_TEXT = Object.freeze([
  "accepted-component-runtime",
  "accepted-forest-runtime",
  "createProjectRuntimeLadder",
  "bootBrowserShell",
  "project-snapshot",
  "/assets/nf.json",
  "/assets/routes.json",
  "/assets/catalog.json",
  "InterpNodeEvaluator",
  "expandComponentInstances",
]);

/**
 * Identifiers that DCE can keep as live names even when the input scan is green
 * at `bytesInOutput: 0`. Matched on word boundaries so `ProjectRuntimeDiagnostic`
 * is not a hit for `ProjectRuntime`.
 */
export const FORBIDDEN_EMITTED_IDENTIFIERS = Object.freeze([
  "ProjectRuntime",
  "SignalStore",
  "renderApp",
]);

/**
 * Map every esbuild metafile input key to one package identity:
 * `/packages/<name>/...`. Production `node build.mjs` cwd is this package, so
 * keys are `../nf-interpreter/...`, not `packages/nf-interpreter/...`. Workspace links also
 * appear as `node_modules/@karst/<name>/...` and pnpm virtual-store paths.
 * Query suffixes (`?commonjs-proxy`) and `dist/*.js` are the same module as
 * `src/*.ts`. Matching happens after this rewrite; minify-surviving identifiers
 * are not the compile-graph check.
 */
function packageIdentityPath(name, rest) {
  const suffix = String(rest ?? "").replace(/^\/+|\/+$/g, "");
  return suffix === "" ? `/packages/${name}/` : `/packages/${name}/${suffix}`;
}

function lastMatch(path, regex) {
  let found = null;
  for (const match of path.matchAll(regex)) found = match;
  return found;
}

function canonicalizeMetafileInput(file) {
  let path = String(file).replace(/\\/g, "/");
  const query = path.indexOf("?");
  if (query >= 0) path = path.slice(0, query);

  const scoped = lastMatch(path, /(?:^|\/)node_modules\/@karst\/([^/]+)(?:\/(.*))?/g);
  if (scoped) {
    path = packageIdentityPath(scoped[1], scoped[2]);
  } else {
    const inPackages = path.match(/(?:^|\/)packages\/([^/]+)(?:\/(.*))?$/);
    if (inPackages) {
      path = packageIdentityPath(inPackages[1], inPackages[2]);
    } else {
      const parent = path.match(/(?:^|\/)\.\.\/([^./][^/]*)(?:\/(.*))?$/);
      if (parent) {
        path = packageIdentityPath(parent[1], parent[2]);
      } else {
        path = `/${path}`.replace(/\/{2,}/g, "/");
      }
    }
  }

  path = path.replace("/dist/", "/src/");
  // Module identity, not a particular suffix. `.js`/`.mjs`/`.cjs` already
  // rewrite to `.ts`; `.tsx`/`.mts`/`.cts`/`.jsx` must as well so a renamed
  // retired file does not evade the census.
  path = path.replace(/\.(?:[cm]?tsx?|[cm]?jsx?)$/, ".ts");
  return path;
}

function fileNeedleMatches(normalized, withSlash) {
  if (normalized === withSlash || normalized.endsWith(withSlash)) return true;
  const needleStem = withSlash.replace(/\.ts$/, "");
  const pathStem = normalized.replace(/\.ts$/, "");
  const indexIdentity = `${needleStem}/index`;
  return pathStem === indexIdentity || pathStem.endsWith(indexIdentity);
}

function inputIsForbidden(file) {
  const normalized = canonicalizeMetafileInput(file);
  return FORBIDDEN_RUNTIME_INPUTS.some((needle) => {
    const fragment = needle.replace(/\\/g, "/");
    const withSlash = fragment.startsWith("/") ? fragment : `/${fragment}`;
    if (withSlash.endsWith("/")) {
      return normalized.includes(withSlash) || normalized === withSlash.slice(0, -1);
    }
    return fileNeedleMatches(normalized, withSlash);
  });
}

function identifierRe(name) {
  return new RegExp(`\\b${name}\\b`);
}

/**
 * Census against the compiled graph (`metafile.inputs`) AND the emitted JS.
 *
 * Omitted from `metafile.inputs` means the module was never parsed — that is
 * the success case. Presence, including `bytesInOutput: 0` DCE, means the
 * compiler loaded retired authority even if the minifier later dropped it.
 * Scanning only output text, or skipping zero-byte output inputs, is vacuous:
 * `import { createStyleReceiver } from "@karst/client-runtime"` parses
 * `project-runtime.ts` and then emits none of it.
 */
export function assertSolidOnlyCensus(result, emittedText, label) {
  const outputs = Object.values(result.metafile?.outputs ?? {});
  if (outputs.length === 0) {
    throw new Error(`${label} census missing metafile outputs`);
  }
  const graphInputs = Object.keys(result.metafile?.inputs ?? {});
  if (graphInputs.length === 0) {
    throw new Error(`${label} census missing metafile inputs`);
  }
  // Compile-graph decision: presence in `metafile.inputs`, including
  // `bytesInOutput: 0` DCE. Minified identifiers and output-byte counts are
  // not this check; the emitted-text scan below is only a backup.
  for (const file of graphInputs) {
    if (inputIsForbidden(file)) {
      throw new Error(`${label} census admitted compile-graph input ${file}`);
    }
  }
  let reachableBytes = 0;
  for (const output of outputs) {
    const inputs = output.inputs ?? {};
    for (const [file, meta] of Object.entries(inputs)) {
      const bytes = meta?.bytesInOutput ?? 0;
      reachableBytes += bytes;
      if (inputIsForbidden(file)) {
        throw new Error(
          bytes === 0
            ? `${label} census admitted compile-graph input ${file}`
            : `${label} census admitted ${file} (${bytes} bytesInOutput)`,
        );
      }
    }
  }
  if (reachableBytes === 0) {
    throw new Error(`${label} census was vacuous: no input contributed output bytes`);
  }
  if (typeof emittedText !== "string" || emittedText.length === 0) {
    throw new Error(`${label} census missing emitted JavaScript`);
  }
  for (const needle of FORBIDDEN_EMITTED_TEXT) {
    if (emittedText.includes(needle)) {
      throw new Error(`${label} census admitted emitted text ${needle}`);
    }
  }
  for (const name of FORBIDDEN_EMITTED_IDENTIFIERS) {
    if (identifierRe(name).test(emittedText)) {
      throw new Error(`${label} census admitted emitted identifier ${name}`);
    }
  }
}

export async function buildBundle() {
  const outfile = join(here, "dist", "assets", "shell.js");
  const result = await build({
    ...browserShellBuildOptions,
    entryPoints: [join(here, "src", "entry.ts")],
    outfile,
    logLevel: "info",
  });
  const emittedText = await readFile(outfile, "utf8");
  assertSolidOnlyCensus(result, emittedText, "product shell");
  return result;
}

/**
 * The out-of-module boot guard. A SEPARATE bundle on purpose
 * sharing an entry with the shell would put it in the graph it exists to report
 * on. It has no imports, so this build is a transpile.
 */
export async function buildBootGuard() {
  return build({
    ...browserShellBuildOptions,
    entryPoints: [join(here, "src", "boot-guard.ts")],
    outfile: join(here, "dist", "assets", "boot-guard.js"),
    logLevel: "info",
  });
}

const PROJECT_CSS_RULES = `
/* Helm and the application keep their own trees and scroll areas outside each other's fence. */
:root { height: 100%; }
:root body {
  display: flex; height: 100dvh; margin: 0; padding: 0; overflow: hidden;
}
:root body > [data-project-layout], [data-helm-layout] {
  width: 100%; height: 100%; min-width: 0; min-height: 0;
}
[data-helm-pane], [data-application-pane] { min-width: 0; min-height: 0; }
/* Fixed application navigation belongs to its pane, including beside pinned Helm. */
[data-application-pane] { flex: 1 !important; contain: layout; }
:root [data-project-application] { min-width: 0; min-height: 0; height: 100%; overflow: auto; }
/* The shown dock covers the page's bottom edge. What scrolls into view stops above it (the height
   it covers, \`--host-helm-dock-inset\`), and a spacer after the root gives content under it the
   room to scroll clear (\`--host-helm-dock-room\`, measured by the dock; unset where nothing needs
   it). A full-height root ends above the resting dock itself (the catalog theme's \`h-dvh\` takes
   off \`--host-helm-dock-rest\`) and needs the spacer only under the open card.
   While the dock resizes, the spacer glides with it (\`--host-helm-dock-room-glide\`: duration and
   easing), so a page scrolled to its end follows the dock's edge. The spacer lies after the root,
   so it takes the colour the page shows at its bottom edge (\`--host-helm-dock-room-fill\`, read by
   the dock; unset where the page paints none). */
:root [data-project-application] { scroll-padding-bottom: var(--host-helm-dock-inset, 0px); }
:root [data-project-application]::after {
  content: ""; display: block; height: var(--host-helm-dock-room, 0px);
  background: var(--host-helm-dock-room-fill, transparent);
  transition: height var(--host-helm-dock-room-glide, 0s);
}
:root body > [data-project-application] { flex: 1; }
:root [data-helm-shell] {
  min-width: 0; min-height: 0; height: 100%; overflow-x: visible; overflow-y: clip;
  background: var(--color-sidebar); color: var(--color-sidebar-foreground);
  font-family: var(--font-sans);
}
:root body > [data-helm-shell] { width: var(--host-helm-width, 520px); }
/* The dock's host takes no box; the dock places itself. Its frame colour is the page's primary,
   resolved here under the page's theme, whatever Helm's own palette sets inside the dock. */
:root body > [data-helm-dock] { display: contents; }
:root body {
  --helm-dock-frame: var(--color-primary, CanvasText);
}
/* The standalone panel's wrapper only: its Programs and footer-status copies lay out as their hosts do. */
[data-helm-shell] > [role="tabpanel"]:not([hidden]),
[data-helm] > [data-helm-standalone] {
  display: flex; flex: 1; flex-direction: column; min-height: 0; min-width: 0;
}
[data-helm-shell] > [hidden] { display: none; }
/* Open, Studio clips its sections at its right edge, but not its footer, whose sheet juts past it
   (\`studioFooterPaths\`). Pinned, Studio draws its edge line just past its box, over the resize
   handle's column, and the handle's hover strip just inside it, both under the footer (z-index
   55), which covers them where it juts; the handle, above Studio for its grip, draws neither. */
[data-helm-layout][data-state="open"] [data-helm-shell] > :not([data-helm-footer]) { overflow-x: clip; }
[data-helm-layout][data-state="open"] > [data-helm-pane] {
  overflow-x: visible !important; overflow-y: clip !important;
}
[data-helm-layout][data-mode="pinned"][data-state="open"] [data-helm-shell]::after {
  content: ""; position: absolute; inset: 0 -1px 0 auto; width: 1px; z-index: 25;
  background: var(--color-border); pointer-events: none;
}
[data-helm-layout][data-mode="pinned"][data-state="open"]:has(> [data-helm-shell-resize]:hover) [data-helm-shell]::before {
  content: ""; position: absolute; inset: 0 0 0 auto; width: 2px; z-index: 25;
  background: var(--color-sidebar-border); pointer-events: none;
}
/* Studio's header (60 px, \`[data-helm-header]\` in \`gen-ui-style.mts\`) floats over the panels' top, which reach
   Studio's top edge beside and under it. A panel whose top scrolls starts its content 60 px down
   inside the scroller, so the scrollbar and scrolled content reach the top; any other panel starts
   60 px down. */
[data-helm-shell] > [role="tabpanel"] { padding-top: 60px; }
[data-helm-shell] > [role="tabpanel"]:has(> * > :is([data-helm-panel], [data-history-body], [data-settings-drawer]), > * > * > [data-helm-program-list]) { padding-top: 0; }
[data-helm-shell] > [role="tabpanel"] > * > :is([data-helm-panel], [data-history-body], [data-settings-drawer]),
[data-helm-shell] > [role="tabpanel"] > * > * > [data-helm-program-list] { scroll-padding-top: 60px; }
[data-helm-shell] > [role="tabpanel"] > * > :is([data-helm-panel], [data-history-body], [data-settings-drawer])::before,
[data-helm-shell] > [role="tabpanel"] > * > * > [data-helm-program-list]::before {
  content: ""; display: block; flex-shrink: 0; height: 60px;
}
/* Above the open pane (52), whose edge its grip straddles. */
[data-helm-shell-resize] { z-index: 53; padding: 0; border: 0; }
/* Open, Studio's edge casts the dock sheets' shadow, to the right; the dark one follows the page's
   theme, as the dock's does. A box-shadow blur is twice a drop-shadow's, so the dock's 4 px and
   6 px are 8 px and 12 px here. */
[data-helm-layout] > [data-helm-pane] { box-shadow: 1px 0 8px rgb(0 0 0 / 0.04); }
:is(.dark, [data-kb-theme="dark"]) [data-helm-layout] > [data-helm-pane] { box-shadow: 1px 0 12px rgb(0 0 0 / 0.25); }
/* Helm's roots stack above an application's modal overlay (the catalog's, z-index 50) and under
   Helm's own overlays (z-index 60, \`gen-ui-style.mts\`): the dock's wrapper 51, the pane 51 closed
   and 52 open, the resize handle 53. A modal's \`body { pointer-events: none }\` would leave them
   unreachable; they take the pointer back, the application pane beside them does not. Open, the
   pane stacks one above the dock's wrapper, so Studio's side panels (Graph, Files, the activity),
   which it contains, overlap the dock. Closed, it holds only the launcher. */
[data-helm-layout] > :is([data-helm-pane], [data-helm-shell-resize]),
:root body > :is([data-helm-shell], [data-helm]) { pointer-events: auto; }
[data-helm-layout][data-mode="pinned"][data-state="open"] > [data-helm-pane] { position: relative; z-index: 52; }
[data-helm-layout][data-mode="overlay"] > [data-helm-pane] {
  position: fixed; inset: 0 auto 0 0; width: min(var(--host-helm-width, 520px), 100vw);
  z-index: 52;
}
/* Closed, the pane holds only the launcher, whose outline and shadow pass its box; the panel
   library writes \`overflow: hidden\` inline. */
[data-helm-layout][data-state="closed"] > [data-helm-pane] {
  position: fixed; inset: auto auto 0 0; width: auto; height: auto; z-index: 51; box-shadow: none;
  overflow: visible !important;
}
/* While Helm is raised (\`HELM_RAISED_ATTRIBUTE\`: the agent overlay shows), the closed pane's
   launcher stands above the agent frame's layer, so the frame's edge goes under its hill. */
:root[data-helm-raised] [data-helm-layout][data-state="closed"] > [data-helm-pane] { z-index: 2147483646; }
/* So Studio's element drops its fill and its clip. The layout closes once the slide out ends; the
   element's own \`data-state\` changes at the click, while Studio still shows. */
[data-helm-layout][data-state="closed"] [data-helm-shell] { background: none; overflow: visible; }
[data-helm-layout]:is([data-mode="overlay"], [data-state="closed"]) > [data-helm-shell-resize] { display: none; }
/* Retained images keep their exact panel bytes; their fixed geometry stays inside Controls. */
[data-helm-shell] :is([data-helm-panel], [data-settings-panel], [data-history-panel]) {
  position: static; inset: auto; width: auto; max-height: none; flex: 1; min-height: 0;
  border: 0; box-shadow: none;
}
/* The page's notice (\`project-notice.ts\`): a card at the application area's top right, clear of
   Helm's dock, launcher and toasts. The pane's layout containment makes the pane its containing
   block; without Helm's chrome the viewport is. Karst's colours, not the app's theme, which may be
   what failed. An act looks through it (\`PAGE_CAPTURE_EXCLUDED_ROOTS\`). */
:root output[data-project-diagnostic] {
  position: fixed; top: 12px; right: 12px; z-index: 2147483000; box-sizing: border-box;
  display: flex; align-items: flex-start; gap: 8px;
  width: max-content; max-width: min(420px, calc(100% - 24px)); max-height: calc(100% - 24px);
  overflow: auto; margin: 0; padding: 9px 8px 9px 14px;
  border: 1px solid rgb(0 0 0 / 0.12); border-left: 3px solid #e5484d; border-radius: 10px;
  background: #fff; color: #1f2328; box-shadow: 0 8px 24px rgb(0 0 0 / 0.16);
  font: 13px/1.45 ui-sans-serif, system-ui, sans-serif; text-align: start;
  white-space: pre-wrap; overflow-wrap: anywhere; pointer-events: auto;
}
:root.dark output[data-project-diagnostic] {
  border-color: rgb(255 255 255 / 0.12); border-left-color: #e5484d;
  background: #1f2023; color: #e8e8ea; box-shadow: 0 8px 24px rgb(0 0 0 / 0.45);
}
:root [data-project-diagnostic-dismiss] {
  flex: none; display: grid; place-items: center; width: 22px; height: 22px; margin: -2px 0 0;
  padding: 0; border: 0; border-radius: 6px; background: none; color: inherit; opacity: 0.6;
  cursor: pointer;
}
:root [data-project-diagnostic-dismiss]:hover { opacity: 1; background: rgb(127 127 127 / 0.16); }
:root [data-project-diagnostic-dismiss] svg {
  width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round;
}
@media (max-width: 1023px) {
  :root body > [data-helm-shell] { position: fixed; inset: 0 auto 0 0; width: min(520px, 100vw); z-index: 51; }
}
/* A karstbox editor's stored layout before its chrome mounts (\`applyStoredHelmLayout\`), placing
   the application where the chrome's rules above will. The margin stands for the resize handle. */
:root body > [data-helm-shell][data-mode="pinned"] { margin-right: 1px; }
:root body > [data-helm-shell][data-mode="overlay"] {
  position: fixed; inset: 0 auto 0 0; width: var(--host-helm-width, 520px); z-index: 51;
  box-shadow: 1px 0 8px rgb(0 0 0 / 0.04);
}
:root body > [data-helm-shell][data-state="closed"] {
  position: fixed; inset: auto auto 0 0; width: auto; height: auto; z-index: 51; box-shadow: none;
}
:root body > [data-helm-shell][data-state="closed"] > [data-helm] { display: none; }
/* The agent frame (\`project-page-port.ts\`): a layer over the viewport, under the status output.
   Only its Stop takes pointer input, so nothing in it covers an application control. The colours
   are the page theme's primary pair, which contrasts with itself and the page in light and dark. */
[data-agent-frame] { position: fixed; inset: 0; z-index: 2147483645; pointer-events: none; }
[data-agent-frame] > a { display: none; }
[data-agent-frame-box], [data-agent-highlight], [data-agent-cursor] { position: absolute; box-sizing: border-box; }
/* Rounded 16px, the corners outside the curve filled by the spread shadow, which the clip keeps
   inside the box; a glow inside the border. */
[data-agent-frame-box] {
  border: 3px solid var(--color-primary, CanvasText); border-radius: 16px;
  box-shadow: 0 0 0 16px var(--color-primary, CanvasText),
    inset 0 0 16px 0 color-mix(in srgb, var(--color-primary, CanvasText) 40%, transparent);
  clip-path: inset(0);
  animation: karst-agent-frame-in 150ms ease-out; transition: opacity 150ms ease-in;
}
[data-agent-frame-box][data-leaving], [data-agent-cursor][data-leaving] { opacity: 0; }
[data-agent-frame-box][data-leaving] button { pointer-events: none; }
@keyframes karst-agent-frame-in { from { opacity: 0; } }
[data-agent-frame-box] > div, [data-agent-cursor-label], [data-agent-follow],
[data-agent-overlay-bar] {
  white-space: nowrap;
  background: var(--color-primary, CanvasText); color: var(--color-primary-foreground, Canvas);
  font: 500 13px/1.4 var(--font-sans, ui-sans-serif, sans-serif);
}
/* While a dock shows it carries the words and buttons of the frame's tab and both bars. */
html[data-helm-dock-shown] :is([data-agent-frame-box] > div, [data-agent-follow], [data-agent-overlay-bar]) {
  display: none;
}
[data-agent-frame-box] > div {
  position: absolute; top: 0; left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 0.5rem; max-width: 100%;
  padding: 0.125rem 0.5rem 0.25rem; border-radius: 0 0 0.5rem 0.5rem;
}
/* The bar's text is the run's intent, cut when it does not fit; the whole text is its title. */
[data-agent-frame-box] > div > span, [data-agent-cursor-label] { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* The agent cursor: its origin is the arrow's tip, moved by \`translate\`, gliding 250 ms.
   The tooltip's \`left\` and \`top\` are \`CURSOR_LABEL_OFFSET\`; flipped, it sits left of or above the tip. */
[data-agent-cursor] {
  left: 0; top: 0;
  animation: karst-agent-frame-in 150ms ease-out; transition: transform 250ms ease-out, opacity 150ms ease-in;
}
[data-agent-cursor] > svg { position: absolute; left: -1px; top: -1px; overflow: visible; display: block; }
[data-agent-cursor] > svg > path {
  fill: var(--color-primary, CanvasText); stroke: var(--color-primary-foreground, Canvas);
  stroke-width: 1.5; stroke-linejoin: round;
}
[data-agent-cursor-label] {
  position: absolute; left: 14px; top: 22px; max-width: 20rem;
  padding: 0.125rem 0.5rem; border-radius: 0.375rem;
}
[data-agent-cursor-label][hidden] { display: none; }
[data-agent-cursor-label][data-flip-x] { left: auto; right: 4px; }
[data-agent-cursor-label][data-flip-y] { top: auto; bottom: 4px; }
@media (prefers-reduced-motion: reduce) {
  [data-agent-frame-box], [data-agent-cursor] { animation: none; transition: none; }
}
/* The bar a followed navigation shows (\`preview-follow.ts\`): bottom centre, its Stay here takes input. */
[data-agent-follow] {
  position: absolute; bottom: 1rem; left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 0.5rem; max-width: calc(100% - 2rem);
  padding: 0.25rem 0.5rem; border-radius: 0.5rem;
}
[data-agent-follow] > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* The overlay (\`preview-follow.ts\`): a panel over the app mount showing a component no page
   mounts yet. It takes pointer input, so the page under it gets none; its body is inert and its
   bar, which stays at the top as the panel scrolls, holds Show page and Stay here. */
[data-agent-overlay] {
  position: absolute; box-sizing: border-box; overflow: auto; pointer-events: auto;
  border: 3px solid var(--color-primary, CanvasText);
  background: var(--color-background, Canvas); color: var(--color-foreground, CanvasText);
}
[data-agent-overlay-bar] {
  position: sticky; top: 0; z-index: 1;
  display: flex; align-items: center; gap: 0.5rem; padding: 0.125rem 0.5rem 0.25rem;
}
[data-agent-overlay-bar] > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
[data-agent-overlay-bar] code { font-family: var(--font-mono, ui-monospace, monospace); }
[data-agent-frame-box] button, [data-agent-follow] button, [data-agent-overlay-bar] button {
  flex: none; pointer-events: auto; cursor: pointer; margin: 0; padding: 0 0.5rem;
  border: 1px solid currentColor; border-radius: 0.375rem;
  background: transparent; color: inherit; font: inherit;
}
:is([data-agent-frame-box], [data-agent-follow], [data-agent-overlay-bar]) button:is(:hover, :focus-visible) {
  background: var(--color-primary-foreground, Canvas); color: var(--color-primary, CanvasText);
}
[data-agent-highlight] {
  border-radius: 4px; outline: 2px solid var(--color-primary, CanvasText); outline-offset: 2px;
  box-shadow: 0 0 0 4px var(--color-primary-foreground, Canvas);
}
[data-project-application][inert] { cursor: progress; }
[data-project-state="stopped"] { white-space: pre-wrap; font: 14px/1.4 ui-monospace, monospace; }
[data-history-reload-blocked] {
  position: fixed; inset: 0 0 auto 0; z-index: 2147483647;
  padding: 0.5rem; background: Canvas; color: CanvasText;
  border: 1px solid CanvasText; font: 14px/1.4 ui-sans-serif, sans-serif;
}
`;

/**
 * DM Sans, the face the catalog theme's `--font-sans` names (`@fontsource-variable/dm-sans`, OFL,
 * at the `catalog:font` version): the latin and latin-ext subsets of the variable weight axis,
 * upright only. They are shell assets at content-addressed paths, so a page keeps the same font
 * URL across every accepted revision.
 */
export const SANS_FONT_PACKAGE = Object.freeze({
  name: "@fontsource-variable/dm-sans",
  family: "DM Sans Variable",
});
/**
 * The font as a native export takes it, in `sans-font/` beside the shell assets: the faces under
 * their package names, the package's OFL text, and an `@font-face` stylesheet naming the faces by
 * relative URL. `karst eject --native` copies every file of the directory into the export's
 * `karst/fonts/` (`NATIVE_SANS_FONT_STYLESHEET` in `packages/cli/src/eject-v5.ts`).
 */
export const SANS_FONT_EXPORT = Object.freeze({
  directory: "sans-font",
  stylesheet: "dm-sans.css",
  license: "OFL.txt",
});
const SANS_FONT_FILES = Object.freeze([
  ["sansFontLatinExt", "dm-sans-latin-ext-wght-normal.woff2"],
  ["sansFontLatin", "dm-sans-latin-wght-normal.woff2"],
]);

/** The installed font package's root, for its files and its licence notice. */
export function sansFontPackageRoot() {
  const requireFromShell = createRequire(join(here, "package.json"));
  return dirname(requireFromShell.resolve(`${SANS_FONT_PACKAGE.name}/package.json`));
}

/** Each face's bytes and the `unicode-range` the package's own `wght.css` gives it. */
async function readSansFontFaces() {
  const root = sansFontPackageRoot();
  const css = await readFile(join(root, "wght.css"), "utf8");
  return Promise.all(
    SANS_FONT_FILES.map(async ([member, file]) => {
      const rule = new RegExp(
        `url\\(\\./files/${file.replaceAll(".", "\\.")}\\)[^;]*;\\s*unicode-range:\\s*([^;]+);`,
        "u",
      ).exec(css);
      if (rule === null) throw new Error(`${SANS_FONT_PACKAGE.name} has no face for ${file}`);
      return {
        member,
        file,
        bytes: new Uint8Array(await readFile(join(root, "files", file))),
        unicodeRange: rule[1],
      };
    }),
  );
}

/** One `@font-face` rule per face, each naming its file by `url(face)`. */
function sansFontFaceRules(faces, url) {
  return faces
    .map(
      (face) =>
        `@font-face {\n  font-family: "${SANS_FONT_PACKAGE.family}"; font-style: normal; font-display: swap;\n` +
        `  font-weight: 100 1000; src: url("${url(face)}") format("woff2");\n` +
        `  unicode-range: ${face.unicodeRange};\n}\n`,
    )
    .join("");
}

/** The shell stylesheet: the font faces at their shell asset paths, then the layout rules. */
function projectStylesheet(faces) {
  return new TextEncoder().encode(
    `${sansFontFaceRules(faces, (face) => face.asset.path)}${PROJECT_CSS_RULES}`,
  );
}

/** The export copy of the font (`SANS_FONT_EXPORT`). */
async function writeSansFontExport(directory, faces) {
  await mkdir(directory, { recursive: true });
  await Promise.all([
    ...faces.map((face) => writeFile(join(directory, face.file), face.bytes)),
    writeFile(
      join(directory, SANS_FONT_EXPORT.stylesheet),
      `/* ${SANS_FONT_PACKAGE.name}, SIL Open Font License 1.1 (${SANS_FONT_EXPORT.license}). */\n` +
        sansFontFaceRules(faces, (face) => `./${face.file}`),
    ),
    writeFile(
      join(directory, SANS_FONT_EXPORT.license),
      await readFile(join(sansFontPackageRoot(), "LICENSE")),
    ),
  ]);
}

export const PROJECT_BROWSER_REQUIRED_INPUTS = Object.freeze([
  "/project-browser-entry.ts",
  "/project-browser-runtime-adapter.ts",
  "/project-browser-client.ts",
  "/project-browser-protocol.ts",
  "/project-browser-transport.ts",
  "/project-browser-settings.ts",
  "/closed-sse.ts",
]);

/** The project build must execute the neutral coordinator. */
export function assertProjectBrowserCensus(result, emittedText, label = "project browser") {
  assertSolidOnlyCensus(result, emittedText, label);
  const inputs = Object.keys(result.metafile?.inputs ?? {}).map((file) =>
    canonicalizeMetafileInput(file),
  );
  const missing = PROJECT_BROWSER_REQUIRED_INPUTS.filter(
    (required) => !inputs.some((file) => file.endsWith(required)),
  );
  if (missing.length > 0) {
    throw new Error(`${label} census missing required input(s): ${missing.join(", ")}`);
  }
}

let canonicalHasherFlight;

async function canonicalHasher() {
  canonicalHasherFlight ??= build({
    stdin: {
      contents: 'export { hashCanonicalId } from "@karst/crypto";',
      resolveDir: here,
      sourcefile: "canonical-content-hasher.ts",
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    write: false,
    logLevel: "silent",
  }).then(async (result) => {
    const code = result.outputFiles?.[0]?.contents;
    if (code === undefined) throw new Error("canonical content hasher build emitted no module");
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    return (await import(moduleUrl)).hashCanonicalId;
  });
  return canonicalHasherFlight;
}

function projectAsset(bytes, mediaType, hashCanonicalId) {
  const contentId = hashCanonicalId("b3:", bytes);
  const digest = contentId.slice(3);
  const { kind, extension } = BROWSER_SHELL_ASSET_KINDS[mediaType];
  return Object.freeze({
    contentId,
    path: `${BROWSER_SHELL_ASSET_ROOT}${kind}/${contentId}`,
    file: `project.${digest}.${extension}`,
    bytes: bytes.byteLength,
    mediaType,
  });
}

const helmRoot = join(here, "..", "helm");
const solidKernelRoot = join(here, "..", "solid-kernel");

/** The frozen UI stylesheet, generated by `scripts/gen-ui-style.mts`. */
export const UI_STYLESHEET = join(helmRoot, "src", "ui-style.gen.css");

/** Upstream rollup tokens in the fork source; the client library replaces them the same way. */
const SOLID_BUILD_TOKENS = Object.freeze(['"_SOLID_DEV_"', '"_SOLID_OBSERVE_"']);

export function solidSourcePlugin() {
  // Babel and the Solid JSX plugin are the panel package's own compile toolchain.
  const requireFromHelm = createRequire(join(helmRoot, "package.json"));
  const { transformAsync } = requireFromHelm("@babel/core");
  const solidJsx = requireFromHelm("@solidjs/babel-plugin");
  const typescript = requireFromHelm("@babel/preset-typescript");
  return {
    name: "helm-standalone-solid-source",
    setup(api) {
      api.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        const jsx = /\.[jt]sx$/u.test(args.path) && !args.path.includes("/node_modules/");
        const tokens = args.path.startsWith(`${solidKernelRoot}/`);
        if (!jsx && !tokens) return undefined;
        let contents = await readFile(args.path, "utf8");
        if (tokens)
          for (const token of SOLID_BUILD_TOKENS) contents = contents.replaceAll(token, "false");
        if (!jsx) return { contents, loader: /\.[cm]?tsx?$/u.test(args.path) ? "ts" : "js" };
        const transformed = await transformAsync(contents, {
          filename: args.path,
          babelrc: false,
          configFile: false,
          sourceMaps: false,
          plugins: [[solidJsx, { moduleName: "@solidjs/web", generate: "dom" }]],
          presets: [[typescript, { isTSX: true, allExtensions: true }]],
        });
        if (transformed?.code == null)
          throw new Error(`Solid JSX transform returned no code: ${args.path}`);
        return { contents: transformed.code, loader: "js", resolveDir: dirname(args.path) };
      });
    },
  };
}

/** The catalog's Shiki module as a self-contained asset, fetched only when either panel renders a supported code fence. */
export async function buildHelmHighlighterBundle() {
  const result = await build({
    ...browserShellBuildOptions,
    entryPoints: [join(here, "..", "catalog", "src", "solid", "lib", "shiki-highlighter.ts")],
    conditions: ["browser", "import"],
    write: false,
    legalComments: "none",
    logLevel: "silent",
  });
  const output = result.outputFiles?.[0];
  if (output === undefined || result.outputFiles?.length !== 1) {
    throw new Error("helm highlighter build must emit one JavaScript module");
  }
  const imports = Object.values(result.metafile?.outputs ?? {}).flatMap(
    (asset) => asset.imports ?? [],
  );
  if (imports.length !== 0) throw new Error("helm highlighter module must be self-contained");
  return Object.freeze({ result, bytes: output.contents });
}

/** What the projection graph view takes from AntV G6 (`projection-graph-runtime.ts`). */
export const PROJECTION_GRAPH_EXPORTS = Object.freeze(["Graph"]);

/**
 * G6 as a self-contained asset, fetched only when the Projection tab's graph first opens.
 * Shipping it in the shell keeps G6 out of the release's installed
 * dependencies and out of every application's library closure.
 */
export async function buildProjectionGraphBundle() {
  const result = await build({
    ...browserShellBuildOptions,
    entryPoints: [join(helmRoot, "src", "panel", "projection-graph-runtime.ts")],
    conditions: ["browser", "import"],
    write: false,
    legalComments: "none",
    logLevel: "silent",
  });
  const output = result.outputFiles?.[0];
  if (output === undefined || result.outputFiles?.length !== 1) {
    throw new Error("projection graph build must emit one JavaScript module");
  }
  const outputs = Object.values(result.metafile?.outputs ?? {});
  if (outputs.flatMap((asset) => asset.imports ?? []).length !== 0)
    throw new Error("projection graph module must be self-contained");
  const exported = outputs.flatMap((asset) => asset.exports ?? []);
  if (
    exported.length !== PROJECTION_GRAPH_EXPORTS.length ||
    PROJECTION_GRAPH_EXPORTS.some((name) => !exported.includes(name))
  ) {
    throw new Error(
      `projection graph module must export exactly ${PROJECTION_GRAPH_EXPORTS.join(",")}; got ${exported.join(",")}`,
    );
  }
  return Object.freeze({ result, bytes: output.contents });
}

/** The program runtime module's exports (`program-runtime-entry.ts`). */
export const PROGRAM_RUNTIME_EXPORTS = Object.freeze([
  "mountProgramClient",
  "prepareProgramAttachment",
]);

/** Inputs whose absence would mean the module is not the program client mount over the interpreter. */
export const PROGRAM_RUNTIME_REQUIRED_INPUTS = Object.freeze([
  // Package-local, as in PROJECT_BROWSER_REQUIRED_INPUTS: esbuild names the entry relative to the
  // working directory, with no `packages/` prefix when the build runs from this package.
  "/program-runtime-entry.ts",
  "/packages/client-runtime/src/program-client-mount.ts",
  "/packages/client-runtime/src/shared-client-adapter.ts",
  "/packages/client-runtime/src/program-client-binding.ts",
  "/packages/nf-interpreter/src/evaluator/interp.ts",
]);

/**
 * Solid (registry or pinned fork), the client compiler, and the native client image reach this module only through the served
 * library. The compiler (`@karst/nf-transform`) never reaches it: the linker's path and free-reference
 * helpers live in nf-core.
 */
const PROGRAM_RUNTIME_FORBIDDEN_INPUT =
  /(?:^|\/)node_modules\/(?:solid-js|@solidjs\/[^/]+)\/|^\/packages\/(?:solid-kernel|client-compiler|nf-transform|client-runtime\/src\/(?:image|image-shared))(?:\/|$)/u;

/**
 * The program runtime graph is the program client mount with its interpreter, self-contained,
 * importing no Solid package, client compiler, or native client image: it receives Solid through the served
 * library namespace, so the page runs one Solid runtime.
 */
export function assertProgramRuntimeCensus(result, emittedText, label = "Program runtime") {
  const raw = Object.keys(result.metafile?.inputs ?? {}).map((file) =>
    String(file).replace(/\\/g, "/"),
  );
  if (raw.length === 0) throw new Error(`${label} census missing metafile inputs`);
  const forbidden = raw.find(
    (file) =>
      PROGRAM_RUNTIME_FORBIDDEN_INPUT.test(file) ||
      PROGRAM_RUNTIME_FORBIDDEN_INPUT.test(canonicalizeMetafileInput(file)),
  );
  if (forbidden !== undefined) throw new Error(`${label} census admitted ${forbidden}`);
  const inputs = raw.map(canonicalizeMetafileInput);
  const missing = PROGRAM_RUNTIME_REQUIRED_INPUTS.filter(
    (required) => !inputs.some((file) => file.endsWith(required)),
  );
  if (missing.length > 0)
    throw new Error(`${label} census missing required input(s): ${missing.join(", ")}`);
  const outputs = Object.values(result.metafile?.outputs ?? {});
  if (outputs.flatMap((output) => output.imports ?? []).length !== 0) {
    throw new Error(`${label} must be a self-contained module`);
  }
  const exported = outputs.flatMap((output) => output.exports ?? []);
  if (
    exported.length !== PROGRAM_RUNTIME_EXPORTS.length ||
    PROGRAM_RUNTIME_EXPORTS.some((name) => !exported.includes(name))
  ) {
    throw new Error(
      `${label} must export exactly ${PROGRAM_RUNTIME_EXPORTS.join(",")}; got ${exported.join(",")}`,
    );
  }
  if (typeof emittedText !== "string" || emittedText.length === 0) {
    throw new Error(`${label} census missing emitted JavaScript`);
  }
}

/** The program runtime module, loaded by the page on its first program mount. */
export async function buildProgramRuntimeBundle() {
  const result = await build({
    ...browserShellBuildOptions,
    entryPoints: [join(here, "src", "program-runtime-entry.ts")],
    write: false,
    legalComments: "none",
    logLevel: "silent",
  });
  const output = result.outputFiles?.[0];
  if (output === undefined || result.outputFiles?.length !== 1) {
    throw new Error("Program runtime build must emit one JavaScript module");
  }
  assertProgramRuntimeCensus(result, new TextDecoder().decode(output.contents));
  return Object.freeze({ result, bytes: output.contents });
}

/**
 * `bytes` written in ASCII ({@link asciiJavaScript}): one non-ASCII character makes the browser
 * hold the whole module source at two bytes per character.
 */
function asciiJavascript(bytes) {
  const text = new TextDecoder().decode(bytes);
  const ascii = asciiJavaScript(text);
  return ascii === text ? bytes : new TextEncoder().encode(ascii);
}

function manifestAsset(asset) {
  return Object.freeze({
    contentId: asset.contentId,
    path: asset.path,
    file: asset.file,
    bytes: asset.bytes,
    mediaType: asset.mediaType,
  });
}

/** Content-addressed neutral entry plus a compile-graph census that makes omission fail build. */
export async function buildProjectBrowserBundle({
  assetsDirectory = join(here, "dist", "project", "assets"),
  manifestPath = join(here, "dist", "project-shell-assets.v5.json"),
} = {}) {
  const [result, highlighter, graph, programRuntime, uiCss, fontFaces, hashCanonicalId] =
    await Promise.all([
      build({
        ...browserShellBuildOptions,
        entryPoints: [join(here, "src", "project-browser-entry.ts")],
        write: false,
        legalComments: "none",
        logLevel: "silent",
      }),
      buildHelmHighlighterBundle(),
      buildProjectionGraphBundle(),
      buildProgramRuntimeBundle(),
      readFile(UI_STYLESHEET),
      readSansFontFaces(),
      canonicalHasher(),
    ]);
  const javascriptBytes = result.outputFiles?.[0]?.contents;
  if (javascriptBytes === undefined) throw new Error("project browser build emitted no JavaScript");
  const emittedText = new TextDecoder().decode(javascriptBytes);
  assertProjectBrowserCensus(result, emittedText);
  const uiCssBytes = new Uint8Array(uiCss);
  if (uiCssBytes.byteLength === 0) throw new Error("UI stylesheet is empty");
  const fonts = fontFaces.map((face) => ({
    ...face,
    asset: projectAsset(face.bytes, "font/woff2", hashCanonicalId),
  }));
  const members = [
    ["javascript", javascriptBytes, "text/javascript"],
    ["stylesheet", projectStylesheet(fonts), "text/css"],
    ["uiStylesheet", uiCssBytes, "text/css"],
    ["highlighterJavascript", highlighter.bytes, "text/javascript"],
    ["graphJavascript", graph.bytes, "text/javascript"],
    ["programRuntimeJavascript", programRuntime.bytes, "text/javascript"],
    ...fonts.map(({ member, bytes }) => [member, bytes, "font/woff2"]),
  ].map(([member, contents, mediaType]) => {
    const bytes = mediaType === "text/javascript" ? asciiJavascript(contents) : contents;
    return [member, bytes, projectAsset(bytes, mediaType, hashCanonicalId)];
  });
  if (new Set(members.map(([, , asset]) => asset.path)).size !== members.length) {
    throw new Error("project shell assets must have distinct content-addressed paths");
  }
  await mkdir(assetsDirectory, { recursive: true });
  await Promise.all([
    ...members.map(([, bytes, asset]) => writeFile(join(assetsDirectory, asset.file), bytes)),
    writeSansFontExport(join(assetsDirectory, SANS_FONT_EXPORT.directory), fonts),
  ]);
  const manifest = Object.freeze({
    revision: 5,
    ...Object.fromEntries(members.map(([member, , asset]) => [member, manifestAsset(asset)])),
  });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return Object.freeze({
    result,
    highlighter: highlighter.result,
    graph: graph.result,
    programRuntime: programRuntime.result,
    manifest,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  Promise.all([buildBundle(), buildBootGuard(), buildProjectBrowserBundle()]).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
