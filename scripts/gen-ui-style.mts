#!/usr/bin/env -S pnpm exec tsx
// The UI stylesheet: Helm and the other Karst UI outside the project.
//
// The panel uses Tailwind classes and `karst/catalog` components, but it is not project source,
// so the project's own Tailwind compile never sees its classes. This generator compiles, at
// Karst build time, one frozen stylesheet from the panel sources plus the runtime closure of
// the catalog components they import, with the pinned Tailwind over the starter theme. The
// project shell links it before the project stylesheet is adopted.
//
// The stylesheet must lose to the project wherever the project styles the same thing:
//
// - Starter theme values (`--sidebar`, `--background`, ...) move from unlayered `:root` into
//   `@layer theme`. The UI stylesheet is linked, so it precedes every adopted stylesheet and
//   declares the layer order; `theme` is its lowest layer. A project value in any layer, or
//   unlayered, therefore wins; a name the project never defines keeps the starter value.
// - Preflight and the starter's base rules apply only inside Helm/history/settings hosts, the launcher view and chat
//   roots (`@scope`), so a project without Tailwind is not reset by Karst outside them. Their
//   `html`, `:host` and `body` rules (font, line height, text color) target a Helm host scope root
//   (`:scope`) instead. A chat root is a component inside the application, not a page, so it
//   inherits those from the project: a chat in a card keeps the card's background and the page's
//   font, and only its elements are reset.
// - Utilities stay ordinary global classes in `@layer utilities`; the project's own utilities
//   come later in the same layer.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import * as ts from "@typescript/typescript6";
import { compile as compileTailwind } from "tailwindcss";

import { writeFileIfChanged } from "./write-if-changed.mjs";
import { PINNED_TAILWIND_ASSETS } from "../packages/style-engine/src/tailwind-assets.gen.ts";
import { discoverProjectCandidates } from "../packages/style-engine/src/oxide-scanner.ts";
import {
  catalogRuntimeSourceClosure,
  deriveCandidatesAndRequirements,
  generatorTailwindLoader,
  loadCatalogProgram,
  readCatalogThemeCss,
  type LoadedCatalogProgram,
} from "./gen-catalog-style.mts";
import { CATALOG_THEMES } from "../packages/catalog/src/themes.gen.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
/**
 * The scanned source trees: the panel, the chat package, whose transcript, tool cards and
 * question forms the panel renders, and the browser runtime's launcher view.
 */
const PANEL_ROOTS: readonly string[] = Object.freeze([
  join(REPO, "packages/helm/src/panel"),
  join(REPO, "packages/chat/src"),
  join(REPO, "packages/browser-runtime/web/page-view"),
]);
const CATALOG_ROOT = join(REPO, "packages/catalog");
export const DEFAULT_OUTPUT = join(REPO, "packages/helm/src/ui-style.gen.css");
const CATALOG_SPECIFIER = "@karst/catalog";
/** The element the panel renders into (`HELM_ELEMENT_ATTRIBUTE` in the panel). */
export const PANEL_SCOPE = "[data-helm]";
/** A chat root (`ChatRoot` in `packages/chat/src/chat.tsx`), in Helm or in an application page. */
const CHAT_SCOPE = "[data-chat]";
/** The launcher view's root (`page-view.tsx` in `packages/browser-runtime/web/page-view`), a page like a Helm host. */
const LAUNCHER_SCOPE = "[data-launcher]";
/** A Helm overlay portalled to the body (`data-helm-overlay`): a popover, menu or tooltip. */
const OVERLAY_SCOPE = "[data-helm-overlay]";
/**
 * What stacks a Helm overlay: its content; the body child that holds it (Solid's Portal adds no
 * wrapper, so a Dialog's or AlertDialog's overlay, a Sheet's layer and a popover's positioner are
 * body children); a Sheet's or Drawer's catalog overlay, the content's previous sibling; and the
 * content of an unmarked popper opened after a Helm dialog (a catalog Select in the agent question
 * modal's form: the catalog overlay is the body child, its content nested directly), so its list
 * draws over the dialog. Only a dialog: Kobalte copies the content's z-index onto the positioner's
 * inline style once, so a popper opened under a passing Helm tooltip would keep it. The rule names
 * the content, since that inline style beats a rule on the positioner.
 */
const HELM_OVERLAY_STACKS =
  "[data-helm-overlay], body > :has(> [data-helm-overlay]), :where([data-catalog-overlay]):has(+ [data-helm-overlay]), body > :where([data-catalog-overlay]):has(> [data-helm-overlay]) ~ :where([data-popper-positioner]) > *";
/** The dock's host, a body child after the aside (`helm-shell.ts`), which each panel portals its dock into. */
const DOCK_SCOPE = "[data-helm-dock]";
const PANEL_BASE_SCOPE = `:is([data-helm-shell], [data-helm], [data-history], [data-settings], ${LAUNCHER_SCOPE}, ${CHAT_SCOPE}, ${OVERLAY_SCOPE}, ${DOCK_SCOPE})`;
/**
 * Body children that take Helm's own theme and palette from the marks on `<html>` (`helm-theme.ts`).
 * Not from the aside's through `:root:has()`, which restyles the page on every change in it.
 */
const THEME_FOLLOWERS = `:is([data-helm-overlay], [data-helm-shell-resize], ${DOCK_SCOPE})`;
/** The document-root rules' target: a scope root that is a Helm host, not a chat root. */
const PANEL_ROOT_SELECTOR = `:scope:where(:not(${CHAT_SCOPE}))`;
/** The Other tab's Programs section host, which each panel portals its workspace into (`helm-shell.ts`). */
const PROGRAMS_SCOPE = "[data-programs]";
/** The footer's link status slot, which each panel portals its status into (`helm-shell.ts`). */
const FOOTER_STATUS_SCOPE = "[data-helm-footer-status]";
/** The shell's standalone wrapper inside the panel element (`project-browser-helm.ts`). */
export const STANDALONE_ATTRIBUTE = "data-helm-standalone";
/** Panel-owned custom properties (`--host-helm-width`) set by the panel at runtime. */
const PANEL_VARIABLE_PREFIX = "--host-helm-";
/** Helm Logs' ANSI tokens, which this stylesheet declares from `logs-theme.css`. */
const LOGS_VARIABLE_PREFIX = "--ansi-";
/** Chat's custom properties, which this stylesheet declares for Helm (`--chat-message-fill`). */
const CHAT_VARIABLE_PREFIX = "--chat-";
/** The application's toast stack offset, which the catalog Toaster sets on `<html>` for Helm's. */
const APP_TOASTS_VARIABLE = "--app-toasts-offset";
const HEADER = "/* Generated by scripts/gen-ui-style.mts; do not edit. */\n";
/**
 * Rules Studio's frame keeps whatever the application's stylesheet says. The layer comes first in
 * the document, and an earlier layer's `!important` beats every later layer's and every unlayered
 * one, so only an inline `!important` outranks it. The frame's elements are ones an application
 * may style by type (`aside`, `div`, `footer`). The header and footer, and the rows in them, drop
 * every property they would take from the page and state their own. Studio's element keeps the
 * place, size, fill, overflow and edge Helm sets per mode and animates as it slides, so only its
 * flex column and the properties Helm leaves at their defaults are fixed on it.
 */
const HELM_OVERRIDE_LAYER = `@layer helm-override {
  [data-helm-shell] {
    display: flex !important;
    flex-direction: column !important;
    box-sizing: border-box !important;
    padding: 0 !important;
    margin-top: 0 !important;
    margin-bottom: 0 !important;
    margin-left: 0 !important;
    border-top-width: 0 !important;
    border-bottom-width: 0 !important;
    border-left-width: 0 !important;
    max-width: none !important;
    max-height: none !important;
    flex-wrap: nowrap !important;
    align-items: stretch !important;
    justify-content: normal !important;
    gap: 0 !important;
    float: none !important;
    opacity: 1 !important;
    filter: none !important;
    outline: none !important;
    font-size: 1rem !important;
    font-style: normal !important;
    font-weight: 400 !important;
    line-height: 1.5 !important;
    letter-spacing: normal !important;
    word-spacing: normal !important;
    text-align: start !important;
    text-decoration: none !important;
    text-indent: 0 !important;
    text-shadow: none !important;
    text-transform: none !important;
    white-space: normal !important;
  }
  :is([data-helm-chrome], [data-helm-header], [data-helm-footer], [data-helm-footer-row]) {
    all: unset !important;
    box-sizing: border-box !important;
  }
  [data-helm-chrome] {
    display: block !important;
    position: relative !important;
    flex-shrink: 0 !important;
  }
  [data-helm-header] {
    position: absolute !important;
    top: 0 !important;
    left: 0 !important;
    z-index: 20 !important;
    display: flex !important;
    align-items: center !important;
    gap: calc(var(--spacing) * 1) !important;
    width: 100% !important;
    max-width: 452px !important;
    height: calc(var(--spacing) * 15) !important;
    padding-inline: calc(var(--spacing) * 3) !important;
  }
  [data-helm-footer] {
    display: block !important;
    flex-shrink: 0 !important;
    order: 1 !important;
  }
  [data-helm-footer][hidden] {
    display: none !important;
  }
  [data-helm-footer-row] {
    position: relative !important;
    z-index: 55 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: space-between !important;
    gap: calc(var(--spacing) * 2) !important;
    padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3) !important;
  }
}
`;

const decoder = new TextDecoder();

export class UiStyleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UiStyleError";
  }
}

function bytewise(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function toPosix(path: string): string {
  return path.replaceAll(sep, "/");
}

export interface PanelSource {
  /** Repository-relative POSIX path. */
  readonly path: string;
  readonly content: string;
}

/** Every `.ts`/`.tsx` file under the scanned trees but stories, in bytewise path order. */
export function panelSources(roots: readonly string[] = PANEL_ROOTS): readonly PanelSource[] {
  const found: PanelSource[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else if (
        entry.isFile() &&
        /\.tsx?$/u.test(entry.name) &&
        !/\.(?:d\.ts|stories\.tsx)$/u.test(entry.name)
      ) {
        found.push({
          path: toPosix(relative(REPO, absolute)),
          content: readFileSync(absolute, "utf8"),
        });
      }
    }
  };
  for (const root of roots) {
    const before = found.length;
    walk(root);
    if (found.length === before)
      throw new UiStyleError(`no panel sources under ${toPosix(relative(REPO, root))}`);
  }
  return Object.freeze(found.sort((left, right) => bytewise(left.path, right.path)));
}

/**
 * Catalog subpaths that add no classes: the app mode, Studio's look, the theme list, and the icons, the Karst
 * mark and `internal` (constants and the GitHub mark), which draw SVG and take their classes from the caller.
 * A class string added to `internal` would need its file scanned instead.
 */
const CATALOG_PLAIN_SUBPATHS: ReadonlySet<string> = new Set([
  `${CATALOG_SPECIFIER}/color-mode`,
  `${CATALOG_SPECIFIER}/helm-look`,
  `${CATALOG_SPECIFIER}/icons`,
  `${CATALOG_SPECIFIER}/internal`,
  `${CATALOG_SPECIFIER}/karst-mark`,
  `${CATALOG_SPECIFIER}/karst-mark/solid`,
  `${CATALOG_SPECIFIER}/themes`,
]);

/**
 * The catalog export names the panel imports at runtime. A namespace import or a catalog subpath
 * cannot name its components, so it refuses instead of silently widening or narrowing the scan;
 * the plain subpaths are skipped.
 */
export function catalogImportNames(sources: readonly PanelSource[]): readonly string[] {
  const names = new Set<string>();
  for (const source of sources) {
    const file = ts.createSourceFile(source.path, source.content, ts.ScriptTarget.Latest, true);
    for (const statement of file.statements) {
      const declaration =
        ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
          ? statement
          : undefined;
      if (
        declaration?.moduleSpecifier === undefined ||
        !ts.isStringLiteral(declaration.moduleSpecifier)
      )
        continue;
      const specifier = declaration.moduleSpecifier.text;
      if (
        (specifier !== CATALOG_SPECIFIER && !specifier.startsWith(`${CATALOG_SPECIFIER}/`)) ||
        CATALOG_PLAIN_SUBPATHS.has(specifier)
      )
        continue;
      if (specifier !== CATALOG_SPECIFIER) {
        throw new UiStyleError(`${source.path} imports a catalog subpath: ${specifier}`);
      }
      if (ts.isImportDeclaration(declaration)) {
        const clause = declaration.importClause;
        if (clause === undefined || clause.isTypeOnly) continue;
        if (clause.name !== undefined) {
          throw new UiStyleError(`${source.path} default-imports ${CATALOG_SPECIFIER}`);
        }
        const bindings = clause.namedBindings;
        if (bindings === undefined) continue;
        if (ts.isNamespaceImport(bindings)) {
          throw new UiStyleError(`${source.path} namespace-imports ${CATALOG_SPECIFIER}`);
        }
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) names.add((element.propertyName ?? element.name).text);
        }
      } else {
        if (declaration.isTypeOnly) continue;
        const clause = declaration.exportClause;
        if (clause === undefined || !ts.isNamedExports(clause)) {
          throw new UiStyleError(`${source.path} star-exports ${CATALOG_SPECIFIER}`);
        }
        for (const element of clause.elements) {
          if (!element.isTypeOnly) names.add((element.propertyName ?? element.name).text);
        }
      }
    }
  }
  return Object.freeze([...names].sort(bytewise));
}

/** The catalog runtime source closure of the named public exports, in logical-path order. */
export function catalogComponentSources(
  names: readonly string[],
  catalogProgram?: LoadedCatalogProgram,
): readonly PanelSource[] {
  const loaded = catalogProgram ?? loadCatalogProgram();
  const module = loaded.checker.getSymbolAtLocation(loaded.publicRoot);
  if (module === undefined) throw new UiStyleError("catalog public root is not a module");
  const exports = new Map(
    loaded.checker.getExportsOfModule(module).map((symbol) => [symbol.getName(), symbol]),
  );
  const byPath = new Map<string, PanelSource>();
  for (const name of names) {
    const exported = exports.get(name);
    if (exported === undefined)
      throw new UiStyleError(`${CATALOG_SPECIFIER} has no export ${name}`);
    const symbol =
      (exported.flags & ts.SymbolFlags.Alias) !== 0
        ? loaded.checker.getAliasedSymbol(exported)
        : exported;
    const declaration = symbol.declarations?.[0];
    if (declaration === undefined)
      throw new UiStyleError(`${CATALOG_SPECIFIER} export ${name} has no declaration`);
    const closure = catalogRuntimeSourceClosure({
      program: loaded.program,
      parsed: loaded.parsed,
      publicRoot: declaration.getSourceFile(),
    });
    for (const source of closure) {
      const path = toPosix(relative(REPO, join(CATALOG_ROOT, source.logicalPath)));
      byPath.set(path, { path, content: source.content });
    }
  }
  return Object.freeze([...byPath.values()].sort((left, right) => bytewise(left.path, right.path)));
}

interface TopLevelStatement {
  readonly prelude: string;
  readonly text: string;
}

/**
 * Split CSS into top-level statements (`@rule ...;` or `prelude { ... }`) with their exact text.
 * A comment's text is skipped, so a quote or brace in it is not read as code.
 */
function topLevelStatements(css: string): readonly TopLevelStatement[] {
  const statements: TopLevelStatement[] = [];
  let start = 0;
  let depth = 0;
  let prelude: string | undefined;
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (char === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      if (end === -1) throw new UiStyleError("starter theme has an unterminated comment");
      index = end + 1;
    } else if (char === '"' || char === "'") {
      const end = css.indexOf(char, index + 1);
      if (end === -1) throw new UiStyleError("starter theme has an unterminated string");
      index = end;
    } else if (char === "{") {
      if (depth === 0) prelude = css.slice(start, index).trim();
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth < 0) throw new UiStyleError("starter theme has an unbalanced block");
      if (depth === 0) {
        statements.push({ prelude: prelude!, text: css.slice(start, index + 1).trim() });
        start = index + 1;
      }
    } else if (char === ";" && depth === 0) {
      const text = css.slice(start, index + 1).trim();
      statements.push({ prelude: text.slice(0, -1), text });
      start = index + 1;
    }
  }
  if (depth !== 0 || css.slice(start).trim() !== "") {
    throw new UiStyleError("starter theme has trailing or unbalanced text");
  }
  return Object.freeze(statements);
}

/** The inner text of a `prelude { inner }` statement. */
function blockBody(statement: TopLevelStatement): string {
  return statement.text.slice(statement.text.indexOf("{") + 1, statement.text.lastIndexOf("}"));
}

/** Rewrites exactly one document-root rule prelude to the Helm host scope root; a changed source refuses. */
function scopeRootRule(css: string, prelude: RegExp, what: string): string {
  const matches = css.match(new RegExp(prelude.source, `${prelude.flags}g`)) ?? [];
  if (matches.length !== 1) {
    throw new UiStyleError(
      `${what} rule is not present exactly once; review the panel scope mapping`,
    );
  }
  return css.replace(
    prelude,
    (_, indent: string | undefined) =>
      `${typeof indent === "string" ? indent : ""}${PANEL_ROOT_SELECTOR} {`,
  );
}

/** Drops the background from the starter's `body` rule; a changed rule refuses. */
function pageColorOnly(css: string): string {
  const rule = /^(\s*)body \{\n\s*@apply bg-background text-foreground;\n\s*\}$/mu;
  if ((css.match(new RegExp(rule.source, `${rule.flags}g`)) ?? []).length !== 1) {
    throw new UiStyleError("starter base body rule changed; review the panel page colors");
  }
  return css.replace(
    rule,
    (_, indent: string) => `${indent}body {\n${indent}  @apply text-foreground;\n${indent}}`,
  );
}

/**
 * The panel compile input derived from the starter theme. Every starter statement must be one
 * of the known kinds; a starter change that adds another refuses until this mapping is reviewed.
 */
/** What a starter project's stylesheet compiles: Tailwind, then the catalog theme it imports. */
function starterThemeCss(): string {
  return `@import "tailwindcss";\n${readCatalogThemeCss()}`;
}

/** The starter's statements by kind, its root values without the project-only declarations. */
function starterKinds(starter: string): ReadonlyMap<string, TopLevelStatement> {
  const statements = topLevelStatements(starter);
  const kinds = new Map<string, TopLevelStatement>();
  // Registered properties and authored utilities (`shimmer`) pass through after the theme.
  const utilities: string[] = [];
  for (const statement of statements) {
    if (/^@(?:property|utility) /u.test(statement.prelude)) {
      utilities.push(statement.text);
      continue;
    }
    const kind =
      statement.prelude === '@import "tailwindcss"'
        ? "tailwind"
        : statement.prelude === '@import "tw-animate-css"'
          ? "animate"
          : statement.prelude.startsWith("@custom-variant dark ")
            ? "dark-variant"
            : statement.prelude === ":root"
              ? "root-values"
              : statement.prelude.replace(/\s+/gu, " ") === '.dark, [data-kb-theme="dark"]'
                ? "dark-values"
                : statement.prelude === "@theme"
                  ? "theme"
                  : statement.prelude === "@theme inline reference"
                    ? "theme-inline"
                    : statement.prelude === "@layer base"
                      ? "base"
                      : undefined;
    if (kind === undefined || kinds.has(kind)) {
      throw new UiStyleError(
        `starter theme statement is not mapped for the panel: ${statement.prelude}`,
      );
    }
    kinds.set(kind, statement);
  }
  const expected = [
    "tailwind",
    "animate",
    "dark-variant",
    "root-values",
    "dark-values",
    "theme",
    "theme-inline",
    "base",
  ];
  if (expected.some((kind) => !kinds.has(kind))) {
    throw new UiStyleError(
      `starter theme lacks a mapped statement: ${expected.filter((kind) => !kinds.has(kind)).join(",")}`,
    );
  }
  // The app's default mode (`--karst-color-mode`) and theme (`--karst-theme`) are the project
  // stylesheet's alone: declared on the shell document's root, they would read as the project's
  // before that sheet arrives.
  const rootValues = kinds.get("root-values")!;
  let rootText = rootValues.text;
  for (const name of ["--karst-color-mode: system;", "--karst-theme: default;"]) {
    const declared = new RegExp(`\\n\\s*/\\*[^*]*\\*/\\n\\s*${name}`, "u");
    if (!declared.test(rootText))
      throw new UiStyleError(
        `starter theme :root lacks its commented ${name.split(":")[0]!} default`,
      );
    rootText = rootText.replace(declared, "");
  }
  kinds.set("root-values", { prelude: rootValues.prelude, text: rootText });
  kinds.set("utilities", { prelude: "", text: utilities.join("\n") });
  return kinds;
}

/**
 * One CSS block as output lines: its selectors one per line, joined by commas, then its body
 * indented two spaces. A body line can itself come from a nested block.
 */
function cssBlock(selectors: readonly string[], body: readonly string[]): string[] {
  const opening = selectors.map((selector, index) =>
    index === selectors.length - 1 ? `${selector} {` : `${selector},`,
  );
  return [...opening, ...body.map((line) => `  ${line}`), "}"];
}

/** A keyframes rule whose stops each set the given declarations. */
function keyframesBlock(
  name: string,
  stops: readonly (readonly [readonly string[], readonly string[]])[],
): string[] {
  return cssBlock(
    [`@keyframes ${name}`],
    stops.flatMap(([at, declarations]) => cssBlock(at, declarations)),
  );
}

// Dictation in the composer (`packages/chat/src/dictation-controls.tsx`, `composer-input.tsx`).
// While recording, the microphone's slot grows into a bar holding the status, the waveform and the
// finish button. It opens on a damped spring that overshoots by about 8% and settles within its
// duration, and closes on a plain ease-out. The waveform is laid out left to right in every
// writing direction, so its newest dot is always at the right. While recognized words show, the
// real input stays in place, transparent, under a read-only copy of the text.

/** The opening spring: stiffness and damping per unit mass, sampled over the opening duration. */
const DICTATION_SPRING = { stiffness: 260, damping: 20, steps: 20, durationMs: 520 };

/**
 * A spring released from 0 towards 1 at rest, as `linear()` stops evenly spaced over its
 * duration, rounded to thousandths; the last stop is exactly 1. Under-damped:
 * x(t) = 1 - e^(-z w t) (cos(wd t) + (z w / wd) sin(wd t)).
 */
export function springEasing(spring: typeof DICTATION_SPRING): string {
  const natural = Math.sqrt(spring.stiffness);
  const decay = spring.damping / 2;
  // The formula below is the under-damped solution; a spring that does not oscillate has another.
  if (decay >= natural)
    throw new UiStyleError("a spring easing needs damping below 2 * sqrt(stiffness)");
  const damped = Math.sqrt(natural * natural - decay * decay);
  const stops: string[] = [];
  for (let step = 0; step <= spring.steps; step += 1) {
    const seconds = (step / spring.steps) * (spring.durationMs / 1000);
    const away =
      Math.exp(-decay * seconds) *
      (Math.cos(damped * seconds) + (decay / damped) * Math.sin(damped * seconds));
    stops.push(step === spring.steps ? "1" : String(Math.round((1 - away) * 1000) / 1000));
  }
  return `linear(${stops.join(", ")})`;
}

/**
 * The bar's width: the waveform takes what the controls leave. The controls need 72 px (start
 * padding 12, two 24 px buttons, two 4 px gaps, end padding 4), so 160 px leaves the waveform 88
 * px, about 17 dots. The time left needs 36 px more.
 */
const DICTATION_BAR_PX = 160;
const DICTATION_COUNTDOWN_BAR_PX = 196;

/** A waveform dot: its width, which is also its height in silence, the gap and its full height. */
const VOICE_DOT_PX = 3;
const VOICE_DOT_GAP_PX = 2;
const VOICE_DOT_MAX_PX = 16;

/** The bar's contents fade in after it starts to open: the status first, then the finish button. */
const DICTATION_CONTENT_DELAYS: readonly (readonly [string, string])[] = [
  ["status", "100ms"],
  ["finish", "180ms"],
];

function dictationCss(): string[] {
  const rules = [
    cssBlock(
      [".voice-morph-slot"],
      [
        `--voice-morph-duration: ${String(DICTATION_SPRING.durationMs)}ms;`,
        "--voice-morph-exit-duration: 300ms;",
        `--voice-morph-ease: ${springEasing(DICTATION_SPRING)};`,
        `--voice-bar-width: ${String(DICTATION_BAR_PX)}px;`,
        "position: relative;",
        "display: flex;",
        "width: 2rem;",
        "height: 2rem;",
        "flex: 0 0 auto;",
        "justify-content: flex-end;",
        "transition: width var(--voice-morph-exit-duration) var(--ease-out);",
      ],
    ),
    cssBlock(
      [".voice-morph-slot[data-recording]"],
      [
        "width: var(--voice-bar-width);",
        "transition: width var(--voice-morph-duration) var(--voice-morph-ease);",
      ],
    ),
    // Near the time limit the bar is wider, to fit the seconds left.
    cssBlock(
      [".voice-morph-slot[data-countdown]"],
      [`--voice-bar-width: ${String(DICTATION_COUNTDOWN_BAR_PX)}px;`],
    ),
    ...DICTATION_CONTENT_DELAYS.map(([part, delay]) =>
      cssBlock(
        [`.voice-recording-${part}`],
        [`animation: voice-morph-content-in 160ms var(--ease-out) ${delay} both;`],
      ),
    ),
    // The oldest dots fade out at the start edge instead of being cut.
    cssBlock(
      [".voice-waveform"],
      [
        "display: flex;",
        "min-width: 0;",
        `height: ${String(VOICE_DOT_MAX_PX + 2)}px;`,
        "flex: 1;",
        "align-items: center;",
        "justify-content: flex-end;",
        "overflow: hidden;",
        "-webkit-mask-image: linear-gradient(to right, transparent 2px, currentColor 20px);",
        "mask-image: linear-gradient(to right, transparent 2px, currentColor 20px);",
        "direction: ltr;",
      ],
    ),
    cssBlock(
      [".voice-waveform-track"],
      [
        "display: flex;",
        "flex: 0 0 auto;",
        "align-items: center;",
        `gap: ${String(VOICE_DOT_GAP_PX)}px;`,
      ],
    ),
    // A dot's height follows the input level (0 to 1): silence leaves it round, speech a bar.
    cssBlock(
      [".voice-waveform-dot"],
      [
        `width: ${String(VOICE_DOT_PX)}px;`,
        `height: calc(${String(VOICE_DOT_PX)}px + var(--voice-level, 0) * ${String(VOICE_DOT_MAX_PX - VOICE_DOT_PX)}px);`,
        "flex: 0 0 auto;",
        "background: currentColor;",
      ],
    ),
    // Dots added when the recognizer settled words are tinted. Colour does not move, so reduced
    // motion leaves it.
    cssBlock([".voice-waveform-dot[data-word]"], ["background: var(--color-primary);"]),
    cssBlock(
      ['[data-conversation-dictating] > [role="textbox"]'],
      [
        "position: absolute;",
        "inset: 0;",
        "overflow: hidden;",
        "opacity: 0;",
        "pointer-events: none;",
      ],
    ),
    cssBlock([".composer-dictation"], ["--composer-dictation-duration: 180ms;"]),
    cssBlock(
      [".composer-dictation-word"],
      [
        "animation: composer-dictation-word-in var(--composer-dictation-duration) var(--ease-out) both;",
        "transition: color var(--composer-dictation-duration) var(--ease-out);",
      ],
    ),
    cssBlock([".composer-dictation-word[data-interim]"], ["color: var(--color-muted-foreground);"]),
    // The caret is sized in em, so it follows the overlay's text size; it breathes rather than
    // blinks, dimming and returning once every 2.4 s.
    cssBlock(
      [".composer-dictation-caret"],
      [
        "display: inline-block;",
        "width: 2px;",
        "height: 1.15em;",
        "margin-inline-start: 1px;",
        "background: var(--color-primary);",
        "vertical-align: -0.2em;",
        "animation: composer-dictation-caret 1.2s ease-in-out infinite alternate;",
      ],
    ),
    cssBlock([".composer-dictation[data-final] .composer-dictation-caret"], ["display: none;"]),
    cssBlock(
      ["@media (prefers-reduced-motion: reduce)"],
      cssBlock(
        [
          ".voice-morph-slot",
          ".voice-morph-slot *",
          ".composer-dictation-word",
          ".composer-dictation-caret",
        ],
        ["transition: none;", "animation: none;"],
      ),
    ),
  ];
  return [
    "@layer utilities {",
    ...rules.flat(),
    "}",
    ...keyframesBlock("voice-morph-content-in", [[["from"], ["opacity: 0;"]]]),
    ...keyframesBlock("composer-dictation-word-in", [
      [["from"], ["opacity: 0.15;", "filter: blur(1.5px);"]],
    ]),
    ...keyframesBlock("composer-dictation-caret", [[["to"], ["opacity: 0.25;"]]]),
  ];
}

// The composer's input (`packages/chat/src/chat.tsx`, `.chat-composer-input`) reaches behind the
// control row below it (`--chat-composer-row`), and while text is scrolled out of view below it
// (`--chat-composer-below`, which `composer-input.tsx` keeps) the text fades out from 48px above the
// row down through it, so it shows faded behind the row's controls. The folded composer
// (`.chat-composer-input-top`), which has no card border above it, also fades its top 32px while
// text is scrolled out of view above (`--chat-composer-above`). Each fade is shorter by as much as
// less text is hidden, so it is gone at that end of the draft and in a draft that fits.
const COMPOSER_FADE_BELOW =
  "min(calc(var(--chat-composer-row, 0px) + 48px), var(--chat-composer-below, 0px))";
const COMPOSER_FADE_ABOVE = "min(32px, var(--chat-composer-above, 0px))";

/**
 * A fade's stops on an eased curve, from the clear end to the edge: the distance from the edge as a
 * share of the fade's length, and the opacity there.
 */
const COMPOSER_FADE_STOPS: readonly (readonly [number, number])[] = [
  [1, 1],
  [0.85, 0.88],
  [0.72, 0.66],
  [0.6, 0.44],
  [0.5, 0.27],
  [0.4, 0.15],
  [0.3, 0.08],
  [0.18, 0.03],
  [0, 0],
];

function composerFadeStops(edge: "top" | "bottom", length: string): string[] {
  const stops = COMPOSER_FADE_STOPS.map(([share, alpha]) => {
    const fromEdge = `${length} * ${String(share)}`;
    const at = edge === "top" ? `calc(${fromEdge})` : `calc(100% - ${fromEdge})`;
    return `rgb(0 0 0 / ${String(alpha)}) ${at}`;
  });
  return edge === "top" ? [...stops].reverse() : stops;
}

function composerScrollFadeCss(): string[] {
  const below = composerFadeStops("bottom", COMPOSER_FADE_BELOW).join(", ");
  const both = [
    ...composerFadeStops("top", COMPOSER_FADE_ABOVE),
    ...composerFadeStops("bottom", COMPOSER_FADE_BELOW),
  ].join(", ");
  const mask = (stops: string) => [
    `-webkit-mask-image: linear-gradient(to bottom, ${stops});`,
    `mask-image: linear-gradient(to bottom, ${stops});`,
  ];
  return [
    "@layer utilities {",
    ...cssBlock([".chat-composer-input"], mask(below)),
    ...cssBlock([".chat-composer-input.chat-composer-input-top"], mask(both)),
    "}",
  ];
}

function liveMotionKeyframes(): string[] {
  return [
    // Plan tasks (`packages/chat/src/task-list.tsx`): the active task's mark turns and its text
    // dims and returns. Animating opacity avoids repainting a clipped gradient on every frame.
    ...keyframesBlock("task-list-turn", [[["to"], ["transform: rotate(360deg);"]]]),
    ...keyframesBlock("task-list-pulse", [[["50%"], ["opacity: 0.45;"]]]),
    // The composer picker (`packages/chat/src/composer-picker.tsx`) fades in when it opens.
    ...keyframesBlock("composer-picker-in", [[["from"], ["opacity: 0;"]]]),
  ];
}

export function uiStylesheetInput(starter = starterThemeCss()): string {
  const kinds = starterKinds(starter);
  // Inside `@scope`, `html`, `:host` and `body` match nothing: the scope root is the panel
  // element. Their document-level rules (line height, font family, base colors) apply to it, and
  // not to a chat root.
  const preflight = scopeRootRule(
    decoder.decode(PINNED_TAILWIND_ASSETS["tailwindcss/preflight.css"].bytes),
    /^html,\n:host \{$/mu,
    "preflight html, :host",
  );
  // The page background stays the application's: a host is a box on the page, and the Helm
  // surface that needs a fill paints its own (`bg-sidebar`, `bg-popover`). Only the color carries.
  const base = scopeRootRule(
    pageColorOnly(blockBody(kinds.get("base")!)),
    /^(\s*)body \{$/mu,
    "starter base body",
  );
  return [
    "@layer theme, base, components, utilities;",
    '@import "tailwindcss/theme.css" layer(theme);',
    '@import "tailwindcss/utilities.css" layer(utilities);',
    kinds.get("animate")!.text,
    kinds.get("dark-variant")!.text,
    "@layer theme {",
    kinds.get("root-values")!.text,
    kinds.get("dark-values")!.text,
    helmThemeRule("light", blockBody(kinds.get("root-values")!), kinds.get("theme")!.text),
    helmThemeRule("dark", blockBody(kinds.get("dark-values")!), kinds.get("theme")!.text),
    logsThemeRules(),
    "}",
    kinds.get("theme")!.text,
    kinds.get("theme-inline")!.text,
    kinds.get("utilities")!.text,
    "@layer base {",
    `@scope (${PANEL_BASE_SCOPE}) {`,
    preflight,
    base,
    // A Helm host's headings keep its font: a project's `h1`-`h6` base rule (a heading font) is
    // the application's, and loses here to `:scope`. A chat root's headings still take it.
    `${PANEL_ROOT_SELECTOR} :is(h1, h2, h3, h4, h5, h6) {`,
    "  font-family: inherit;",
    "}",
    "}",
    // A forced light theme under a dark `<html>`: the starter's rule would still pick Shiki's dark.
    '[data-helm-theme="light"] :is(.shiki, .shiki span) {',
    "  color: var(--shiki-light);",
    "}",
    "}",
    // The composer input (EmDash Build `index.css:936-972`): 16px text on touch screens, so iOS
    // does not zoom on focus, 14px with a fine pointer, and no scrollbar while it grows. In the
    // utilities layer after Tailwind's, so it wins over the catalog textarea's `text-sm`.
    "@layer utilities {",
    ".chat-text-input {",
    "  font-size: 1rem;",
    "  line-height: 1.5;",
    "}",
    ".chat-composer-input {",
    "  overscroll-behavior: contain;",
    "  scrollbar-width: none;",
    "}",
    ".chat-composer-input::-webkit-scrollbar {",
    "  display: none;",
    "}",
    "@media (hover: hover) and (pointer: fine) {",
    "  .chat-text-input {",
    "    font-size: var(--text-sm);",
    "  }",
    "}",
    "@supports (-webkit-touch-callout: none) {",
    "  .chat-text-input {",
    "    font-size: 1rem;",
    "  }",
    "}",
    // The composer's placeholder after its chips, while the draft holds no text
    // (`packages/chat/src/composer-input.tsx`); the empty alternative keeps it out of the textbox's
    // accessible text, which `aria-placeholder` covers.
    "[data-conversation-input][data-placeholder-after]::after {",
    '  content: attr(data-placeholder-after) / "";',
    "  color: var(--color-muted-foreground);",
    "  pointer-events: none;",
    "}",
    // The dock's composer and its placeholder, collapsed and open: `--text-lg` (18px) against Helm's
    // 14px, on every pointer.
    "[data-helm-dock] :is(.chat-composer-input, [data-conversation-placeholder]) {",
    "  font-size: var(--text-lg);",
    "  line-height: 1.4;",
    "}",
    "}",
    // Helm's overlays (`data-helm-overlay`: its popovers, menus, tooltips and dialogs, with a
    // dialog's or sheet's overlay and layer, `HELM_OVERLAY_STACKS`) stack above Helm's roots
    // (z-index 51 to 53: the shell stylesheet's pane and handle, the dock's and standalone panel's
    // `z-51`), which stack above an application's modal overlay (50). They take the pointer back
    // from an application modal's `body { pointer-events: none }`; a `pointer-events-none` utility
    // on one still wins. Kobalte's positioner copies its content's z-index.
    // While the dock or the closed Studio's hills rise above the agent frame's layer
    // (`HELM_RAISED_ATTRIBUTE`), Helm's overlays and the side panel rise above them (the later
    // rule, more specific); karstbox's GitHub hill is a Helm overlay.
    "@layer utilities {",
    `:root :is(${HELM_OVERLAY_STACKS}) {`,
    "  z-index: 60;",
    "}",
    ":where([data-helm-overlay]) {",
    "  pointer-events: auto;",
    "}",
    `:root[data-helm-raised] :is(${HELM_OVERLAY_STACKS}, [data-helm-side-panel]) {`,
    "  z-index: 2147483647;",
    "}",
    "}",
    ...dictationCss(),
    ...composerScrollFadeCss(),
    // The activity list and summary card (`packages/chat/src/activity-list.tsx`), from EmDash Build
    // `index.css:130-145,157-231,635-716,731-746`, tokens remapped. Global classes, so an
    // application's `[data-chat]` gets them from this stylesheet as Helm does. A step marker's halo
    // knocks out the rail in the host's background, `--chat-surface`: Helm's log and side panel are
    // `bg-sidebar`; another host sets it, or the marker falls back to `--color-background`.
    "@layer utilities {",
    ":is([data-helm], [data-helm-side]) {",
    "  --chat-surface: var(--color-sidebar);",
    "}",
    // The composer card and the person's message bubbles share one fill (`chat.tsx`,
    // `transcript.tsx`): Helm's is its `sidebar` with a little of its text color, since a theme may
    // give `muted` and `sidebar` one value (13 catalog light modes do). `light-dark` reads the
    // `color-scheme` that the theme, Helm's own mode and its palettes set. Mixed in sRGB: in OKLab 6 %
    // leaves a black sidebar black. An application chat keeps `background`.
    ":is([data-helm-shell], [data-helm-dock]) {",
    "  --chat-message-fill: light-dark(",
    "    color-mix(in srgb, var(--color-sidebar), var(--color-sidebar-foreground) 3%),",
    "    color-mix(in srgb, var(--color-sidebar), var(--color-sidebar-foreground) 6%)",
    "  );",
    "}",
    ".build-details-marker {",
    "  position: absolute;",
    "  top: calc(1px + 0.375rem + 0.875rem - 7.5px);",
    "  left: -1.25rem;",
    "  transform: translateX(-50%);",
    "  z-index: 1;",
    "  color: var(--color-muted-foreground);",
    "  background-color: var(--chat-surface, var(--color-background));",
    "  box-shadow: 0 0 0 0.375rem var(--chat-surface, var(--color-background));",
    "  border-radius: var(--radius-xs);",
    "}",
    ".build-details-marker.bg-primary {",
    "  background-color: var(--color-primary);",
    "}",
    // The rail: each entry draws its own segment, through its `mb-3` gap to the next entry, so the
    // line stops at the last marker instead of running down the last row and past it.
    "[data-activity-list][data-rail] > [data-activity-entry]::before {",
    "  content: '';",
    "  position: absolute;",
    "  top: calc(-1 * var(--rail-lead, 0px));",
    "  bottom: -0.75rem;",
    "  left: -1.25rem;",
    "  width: 1px;",
    "  transform: translateX(-50%);",
    "  background-color: var(--color-border);",
    "}",
    "[data-activity-list][data-rail] > [data-activity-entry]:not(:has(~ .build-details-step))::before {",
    "  content: none;",
    "}",
    "[data-activity-list][data-rail] > .build-details-step:not(:has(~ .build-details-step))::before {",
    "  content: '';",
    "  bottom: calc(100% - (1px + 0.375rem + 0.875rem));",
    "}",
    // Under a card, the first entry's segment crosses the gap (`my-3`, `mb-3`) to the card, or to
    // the context between them.
    "[data-activity-card] ~ [data-activity-list][data-rail] > [data-activity-entry]:first-child {",
    "  --rail-lead: 0.75rem;",
    "}",
    // With no card above the list (the Steps panel of a turn without a plan) the line starts at
    // the first marker: nothing is drawn beside the entries before it, nor above it.
    "[data-activity-list][data-rail]:not([data-activity-card] ~ *) > [data-activity-entry]:not(.build-details-step, .build-details-step ~ *)::before {",
    "  content: none;",
    "}",
    "[data-activity-list][data-rail]:not([data-activity-card] ~ *) > .build-details-step:not(.build-details-step ~ *)::before {",
    "  top: calc(1px + 0.375rem + 0.875rem);",
    "}",
    ".timeline-row-in {",
    "  animation: timeline-row-in 200ms cubic-bezier(0.2, 0.8, 0.2, 1) both;",
    "}",
    "@media (prefers-reduced-motion: reduce) {",
    "  .timeline-row-in {",
    "    animation: none;",
    "  }",
    "}",
    ".build-details-step [data-tool-state] {",
    "  border: 1px solid transparent;",
    "  border-radius: var(--radius-lg);",
    "  background: transparent;",
    "  padding: 0.375rem 1rem;",
    "}",
    ".build-details-step [data-tool-state]:hover,",
    ".build-details-step [data-reasoning-state][data-expandable]:hover,",
    ".build-details-step [data-tool-state][data-expanded] {",
    "  border-color: var(--color-border);",
    "  background: var(--color-background);",
    "}",
    // The live line unfolds and folds away instead of popping (`index.css:175-218`).
    ".build-details-live-row {",
    "  display: grid;",
    "  grid-template-rows: 1fr;",
    "  opacity: 1;",
    "  transition: grid-template-rows 220ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 180ms ease-out;",
    "}",
    ".build-details-live-row:not([data-open]) {",
    "  grid-template-rows: 0fr;",
    "  opacity: 0;",
    "}",
    ".build-details-live-row-clip {",
    "  min-height: 0;",
    "  overflow: hidden;",
    "  margin-top: -0.25rem;",
    "  margin-left: -2.5rem;",
    "  padding-left: 2.5rem;",
    "}",
    ".build-details-live-label {",
    "  animation: live-label-in 180ms ease-out;",
    "}",
    "@media (prefers-reduced-motion: reduce) {",
    "  .build-details-live-row {",
    "    transition: none;",
    "  }",
    "  .build-details-live-label {",
    "    animation: none;",
    "  }",
    "}",
    // Live reasoning in a masked viewport that follows the newest text (`index.css:681-716`).
    ".reasoning-stream {",
    "  --reason-step: 500ms;",
    "  --reason-fade: 1rem;",
    "  --reason-ease: cubic-bezier(0.22, 1, 0.36, 1);",
    "  position: relative;",
    "  height: 4.5rem;",
    "  overflow: hidden;",
    "}",
    ".reasoning-stream-viewport {",
    "  position: absolute;",
    "  inset: 0;",
    "  overflow: hidden;",
    "  -webkit-mask-image: linear-gradient(to bottom, transparent 0, black var(--reason-fade), black calc(100% - var(--reason-fade)), transparent 100%);",
    "  mask-image: linear-gradient(to bottom, transparent 0, black var(--reason-fade), black calc(100% - var(--reason-fade)), transparent 100%);",
    "}",
    ".reasoning-stream-scroll {",
    "  position: absolute;",
    "  inset-inline: 0;",
    "  top: 0;",
    "  transform: translateY(0);",
    "  will-change: transform;",
    "}",
    // Reduced motion: a still, scrollable block in place of the moving viewport (`index.css:731-746`).
    "@media (prefers-reduced-motion: reduce) {",
    "  .reasoning-stream {",
    "    height: auto;",
    "    max-height: 9rem;",
    "    overflow-y: auto;",
    "  }",
    "  .reasoning-stream-viewport,",
    "  .reasoning-stream-scroll {",
    "    position: static;",
    "    -webkit-mask-image: none;",
    "    mask-image: none;",
    "    transform: none !important;",
    "    transition: none !important;",
    "    will-change: auto;",
    "  }",
    "}",
    // A streaming writer's lines (`packages/chat/src/writer-stream.tsx`): a viewport up to eight
    // lines tall that follows the newest line. Lines have a fixed height, do not wrap and sit at
    // their index; the viewport's height and the scroll's offset count in `--writer-line`. Once
    // lines scroll out of it, its top edge fades. Reduced motion moves it without a transition.
    ".writer-stream {",
    "  --writer-line: 1.125rem;",
    "  --writer-step: 160ms;",
    "  --writer-fade: 0.75rem;",
    "  --writer-ease: cubic-bezier(0.22, 1, 0.36, 1);",
    "  position: relative;",
    "  overflow: hidden;",
    "}",
    ".writer-stream[data-scrolled] {",
    "  -webkit-mask-image: linear-gradient(to bottom, transparent 0, black var(--writer-fade));",
    "  mask-image: linear-gradient(to bottom, transparent 0, black var(--writer-fade));",
    "}",
    ".writer-stream-scroll {",
    "  position: absolute;",
    "  inset-inline: 0;",
    "  top: 0;",
    "  transition: transform var(--writer-step) var(--writer-ease);",
    "  will-change: transform;",
    "}",
    ".writer-stream-line {",
    "  position: absolute;",
    "  inset-inline: 0;",
    "  height: var(--writer-line);",
    "  line-height: var(--writer-line);",
    "  overflow: hidden;",
    "  white-space: pre;",
    "  text-overflow: ellipsis;",
    "}",
    "@media (prefers-reduced-motion: reduce) {",
    "  .writer-stream-scroll {",
    "    transition: none;",
    "  }",
    "}",
    "}",
    "@keyframes timeline-row-in {",
    "  from {",
    "    opacity: 0;",
    "    transform: translateY(4px);",
    "  }",
    "}",
    "@keyframes live-label-in {",
    "  from {",
    "    opacity: 0;",
    "  }",
    "}",
    ...liveMotionKeyframes(),
    // Structural: while an application's panel is portalled into the panel element, the shell's
    // standalone panel (mounted when no application runs) is hidden rather than shown twice. Each
    // panel's workspace in the Programs tab, its link status in the footer and its dock follow the
    // same rule.
    `:is(${PANEL_SCOPE}, ${PROGRAMS_SCOPE}, ${FOOTER_STATUS_SCOPE}, ${DOCK_SCOPE}):has(> :not([${STANDALONE_ATTRIBUTE}])) > [${STANDALONE_ATTRIBUTE}] {`,
    "  display: none;",
    "}",
    "",
  ].join("\n");
}

/** The aside with `marks` on it, and what follows its theme outside it with `marks` on `<html>`. */
const themed = (marks: string): string =>
  `:is([data-helm-shell]${marks}, :root${marks} ${THEME_FOLLOWERS})`;

/**
 * Helm's own theme (`helm-theme.ts`) in `mode`: the mode's values on Helm's aside and on the overlays
 * Helm portals to the body. `@theme` resolves `--color-*` once on `:root`, so a raw name redefined
 * lower down reaches no utility until the `--color-*` names are bound again here.
 */
function helmThemeRule(mode: "light" | "dark", values: string, theme: string): string {
  const marks = `[data-helm-theme="${mode}"]`;
  const bindings = [...theme.matchAll(/^\s*(--color-[a-z0-9-]+: var\(--[a-z0-9-]+\);)$/gmu)].map(
    (match) => match[1]!,
  );
  return `${themed(marks)} {\n${values}\n${bindings.join("\n")}\n}`;
}

const CATALOG_THEMES_DIR = join(REPO, "packages/catalog/src/themes");
const DARK_PRELUDE = '.dark, [data-kb-theme="dark"]';

/** `name`'s value in a block or `@theme` text; a missing one refuses. */
function declared(text: string, name: string, what: string): string {
  const match = new RegExp(`(?:^|[\\s;{])${name}\\s*:\\s*([^;]+);`, "u").exec(text);
  if (match === null) throw new UiStyleError(`${what} declares no ${name}`);
  return match[1]!.replace(/\s+/gu, " ").trim();
}

/**
 * Variables Helm's scripts read through a probe (`readPalette`, `projection-graph.tsx`), which no
 * rule of the stylesheet reads.
 */
const SCRIPT_READ_VARIABLES = [
  "--background",
  "--foreground",
  "--muted",
  "--muted-foreground",
  "--border",
  "--primary",
];

/**
 * The custom properties `css` reads: those a `var()` outside a custom property's value names, and
 * those a read custom property's value names, to a fixed point.
 */
function readVariables(css: string, roots: readonly string[]): ReadonlySet<string> {
  const custom = /(--[A-Za-z0-9-]+)\s*:\s*([^;{}]*)/gu;
  const values = new Map<string, string[]>();
  for (const match of css.matchAll(custom)) {
    values.set(match[1]!, [...(values.get(match[1]!) ?? []), match[2]!]);
  }
  const live = new Set<string>(roots);
  const pending = [...roots, ...referencedVariables(css.replace(custom, ""))];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (live.has(name) && !roots.includes(name)) continue;
    live.add(name);
    for (const value of values.get(name) ?? [])
      for (const next of referencedVariables(value)) if (!live.has(next)) pending.push(next);
  }
  return live;
}

/** A block's custom property declarations, in order; a later one of a name replaces the earlier. */
function declarationsOf(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of body.replace(/\/\*[\s\S]*?\*\//gu, "").split(";")) {
    const colon = part.indexOf(":");
    const name = part.slice(0, colon).trim();
    if (colon === -1 || !name.startsWith("--")) continue;
    map.set(
      name,
      part
        .slice(colon + 1)
        .replace(/\s+/gu, " ")
        .trim(),
    );
  }
  return map;
}

/**
 * Helm's palettes (`helm-theme.ts`), appended to the compiled `css`: for `default` (the starter's
 * values) and each catalog theme, its light values under `[data-helm-palette]` and its dark values
 * under that and `[data-helm-theme="dark"]`, on the aside, its overlays and its resize handle.
 * Unlayered: a palette is the person's choice for Helm, so it wins over the project's values of
 * the names it declares there, the project's own `[data-kb-theme="dark"]` values included. One rule
 * for every palette binds again the `@theme` names resolved on `:root` from a raw name
 * (`--color-*`, `--radius-*` and the default font families); the shadow utilities read
 * `--shadow-*` where they apply. Fonts and radius, values and bindings, are rules of their own that
 * `data-helm-palette-colors` (a followed application's theme) turns off.
 *
 * Trimmed: a name nothing in `css` reads (nor Helm's scripts) is left out, and so is a dark value
 * equal to the same palette's light one, since the light rule also matches in dark. The
 * `@font-face` rules of the families a kept font stack names come first, once each, renamed
 * `Helm <family>` in the faces and the stacks, so they never replace a family of the application's
 * page.
 */
function helmPaletteRules(kinds: ReadonlyMap<string, TopLevelStatement>, css: string): string {
  const theme = kinds.get("theme")!.text;
  const read = readVariables(css, SCRIPT_READ_VARIABLES);
  const bindings = [
    ...[
      ...theme.matchAll(
        /^\s*((--(?:color|radius)-[a-z0-9-]+): [^;]*var\(--[a-z0-9-]+\)[^;]*;)$/gmu,
      ),
    ]
      .filter((match) => read.has(match[2]!))
      .map((match) => match[1]!),
    ...(read.has("--default-font-family") ? ["--default-font-family: var(--font-sans);"] : []),
    ...(read.has("--default-mono-font-family")
      ? ["--default-mono-font-family: var(--font-mono);"]
      : []),
  ];
  const kept = readVariables(`${css}\n${bindings.join("\n")}`, SCRIPT_READ_VARIABLES);
  const tailwindTheme = decoder.decode(PINNED_TAILWIND_ASSETS["tailwindcss/theme.css"].bytes);
  const defaultLight = declarationsOf(blockBody(kinds.get("root-values")!));
  defaultLight.set("--radius", declared(theme, "--radius", "the starter @theme"));
  defaultLight.set("--font-sans", declared(theme, "--font-sans", "the starter @theme"));
  defaultLight.set(
    "--font-serif",
    declared(tailwindTheme, "--font-serif", "tailwindcss/theme.css"),
  );
  defaultLight.set("--font-mono", declared(tailwindTheme, "--font-mono", "tailwindcss/theme.css"));
  const palettes = [
    {
      id: "default",
      light: defaultLight,
      dark: declarationsOf(blockBody(kinds.get("dark-values")!)),
    },
  ];
  const faces = new Map<string, { readonly family: string; readonly css: string }>();
  const families = new Set<string>();
  for (const { id } of CATALOG_THEMES) {
    const text = readFileSync(join(CATALOG_THEMES_DIR, `${id}.css`), "utf8").replace(
      /\/\*[\s\S]*?\*\//gu,
      "",
    );
    let light: Map<string, string> | undefined;
    let dark: Map<string, string> | undefined;
    for (const statement of topLevelStatements(text)) {
      if (statement.prelude === "@font-face") {
        const family = /font-family:\s*(['"])([^'"]+)\1;/u.exec(statement.text)?.[2];
        if (family === undefined)
          throw new UiStyleError(`catalog theme ${id} has a font face without a quoted family`);
        families.add(family);
        faces.set(statement.text, {
          family,
          css: statement.text.replace(
            /font-family:\s*(['"])[^'"]+\1;/u,
            `font-family: "Helm ${family}";`,
          ),
        });
      } else if (statement.prelude === ":root" && light === undefined)
        light = declarationsOf(blockBody(statement));
      else if (statement.prelude.replace(/\s+/gu, " ") === DARK_PRELUDE && dark === undefined)
        dark = declarationsOf(blockBody(statement));
      else
        throw new UiStyleError(
          `catalog theme ${id} has an unmapped statement: ${statement.prelude}`,
        );
    }
    if (light === undefined || dark === undefined)
      throw new UiStyleError(`catalog theme ${id} lacks its :root or dark block`);
    palettes.push({ id, light, dark });
  }
  /** The families Helm copies that a kept font stack names; only their faces are emitted. */
  const used = new Set<string>();
  /** A font stack with each family Helm copies renamed to its copy. */
  const renamed = (value: string): string =>
    value
      .split(",")
      .map((part) => {
        const family = part.trim().replace(/^(['"])(.*)\1$/u, "$2");
        if (!families.has(family)) return part.trim();
        used.add(family);
        return `"Helm ${family}"`;
      })
      .join(", ");
  const values = (entries: Iterable<readonly [string, string]>): string[] =>
    [...entries]
      .filter(([name]) => kept.has(name))
      .map(([name, value]) => `${name}: ${name.startsWith("--font-") ? renamed(value) : value};`);
  const rule = (marks: string, lines: readonly string[]): string =>
    `${themed(marks)} {\n${lines.join("\n")}\n}`;
  /** A declaration of a font or radius name, which is the same in both modes. */
  const isShape = (line: string): boolean => /^--(?:font|radius|default)(?:-|:)/u.test(line);
  const shapeMarks = (marks: string): string => `${marks}:not([data-helm-palette-colors])`;
  const split = (marks: string, lines: readonly string[], first: readonly string[] = []) => [
    rule(marks, [...first, ...lines.filter((line) => !isShape(line))]),
    rule(shapeMarks(marks), lines.filter(isShape)),
  ];
  const rules = palettes.flatMap(({ id, light, dark }) => {
    const marks = `[data-helm-palette="${id}"]`;
    return [
      ...split(marks, values(light), ["color-scheme: light;"]),
      rule(`${marks}[data-helm-theme="dark"]`, [
        "color-scheme: dark;",
        ...values([...dark].filter(([name, value]) => light.get(name) !== value)),
      ]),
    ];
  });
  return [
    ...[...faces.values()].filter((face) => used.has(face.family)).map((face) => face.css),
    ...split("[data-helm-palette]", bindings),
    ...rules,
    "",
  ].join("\n");
}

const LOGS_THEME = join(REPO, "packages/helm/src/panel/logs-theme.css");
/**
 * Helm Logs' terminal tokens (Helm-only): its light and dark blocks, then Helm's forced themes of
 * them. Each block declares `--ansi-*` custom properties only, so the file cannot restyle the panel.
 */
function logsThemeRules(): string {
  const css = readFileSync(LOGS_THEME, "utf8").replace(/\/\*[\s\S]*?\*\//gu, "");
  const [light, dark, ...rest] = topLevelStatements(css);
  if (
    light?.prelude !== ":root" ||
    dark?.prelude.replace(/\s+/gu, " ") !== '.dark, [data-kb-theme="dark"]' ||
    rest.length > 0
  ) {
    throw new UiStyleError("logs-theme.css must hold exactly a :root block and a dark block");
  }
  for (const block of [light, dark]) {
    for (const declaration of blockBody(block).split(";")) {
      const name = declaration.trim().split(":")[0]!.trim();
      if (declaration.trim() !== "" && !name.startsWith(LOGS_VARIABLE_PREFIX)) {
        throw new UiStyleError(
          `logs-theme.css declares ${name}; it may declare ${LOGS_VARIABLE_PREFIX}* custom properties only`,
        );
      }
    }
  }
  return [
    light.text,
    dark.text,
    helmThemeRule("light", blockBody(light), ""),
    helmThemeRule("dark", blockBody(dark), ""),
  ].join("\n");
}

function referencedVariables(css: string): readonly string[] {
  return [...new Set([...css.matchAll(/var\(\s*(--[A-Za-z0-9-]+)/gu)].map((match) => match[1]!))];
}

/** The tokens that add output to a starter-theme panel compile, found by one cumulative build. */
async function emittingTokens(tokens: readonly string[]): Promise<readonly string[]> {
  const compiler = await compileTailwind(uiStylesheetInput(), generatorTailwindLoader());
  let previous = compiler.build([]);
  const emitting: string[] = [];
  for (const token of tokens) {
    const next = compiler.build([token]);
    if (next !== previous) emitting.push(token);
    previous = next;
  }
  return emitting;
}

export interface UiStylesheet {
  readonly css: string;
  readonly sources: readonly string[];
  readonly catalogExports: readonly string[];
  readonly candidates: readonly string[];
  readonly requiredThemeNames: readonly string[];
}

export async function buildUiStylesheet(
  input: {
    readonly panel?: readonly PanelSource[];
    readonly catalogProgram?: LoadedCatalogProgram;
  } = {},
): Promise<UiStylesheet> {
  const panel = input.panel ?? panelSources();
  const catalogExports = catalogImportNames(panel);
  const sources = [...panel, ...catalogComponentSources(catalogExports, input.catalogProgram)];
  const discovered = discoverProjectCandidates({
    sourceSet: {
      documents: sources.map((source) => ({
        logicalPath: `src/${source.path}`,
        kind: "scanner-document" as const,
        extension: extname(source.path).slice(1),
        content: source.content,
      })),
      sourceNone: false,
      // The scanner refuses a glob that matches nothing, so name only the extensions present.
      includeGlobs: [...new Set(sources.map((source) => `src/**/*${extname(source.path)}`))].sort(
        bytewise,
      ),
      excludeGlobs: [],
      inlineSafelist: [],
    },
  });
  // Panel sources include framework-free TypeScript whose strings (`content-type`) are not
  // classes, so unclassified tokens are skipped rather than refused. The derivation compiles
  // semantic classes against the starter theme, so each semantic name a kept class needs carries a
  // starter fallback by construction; skipped tokens are checked below.
  const derived = await deriveCandidatesAndRequirements(discovered.tokens, readCatalogThemeCss(), {
    unclassifiedCandidates: "skip",
    runtimeVariablePrefixes: [
      PANEL_VARIABLE_PREFIX,
      LOGS_VARIABLE_PREFIX,
      CHAT_VARIABLE_PREFIX,
      APP_TOASTS_VARIABLE,
    ],
  });
  // A skipped token has no classified output under Tailwind's defaults, so the check above never
  // saw its theme names. Every skipped token that emits under the starter compile (a
  // `tw-animate-css` utility such as `running`) must reference only variables the panel
  // stylesheet itself declares, Tailwind's `--tw-*` internals, or panel runtime variables.
  const derivedCandidates = new Set(derived.candidates);
  const skipped = discovered.tokens.filter((token) => !derivedCandidates.has(token));
  const unfallbacked: string[] = [];
  for (const token of await emittingTokens(skipped)) {
    const single = await compileTailwind(uiStylesheetInput(), generatorTailwindLoader());
    const baseline = single.build([]);
    const output = single.build([token]);
    const declared = new Set(
      [...output.matchAll(/(--[A-Za-z0-9-]+)\s*:/gu)].map((match) => match[1]!),
    );
    const before = new Set(referencedVariables(baseline));
    for (const variable of referencedVariables(output)) {
      if (before.has(variable) || declared.has(variable)) continue;
      if (variable.startsWith("--tw-") || variable.startsWith(PANEL_VARIABLE_PREFIX)) continue;
      unfallbacked.push(`${token} -> ${variable}`);
    }
  }
  if (unfallbacked.length > 0) {
    throw new UiStyleError(
      `panel classes reference variables with no panel value: ${unfallbacked.join(",")}`,
    );
  }
  const compiler = await compileTailwind(uiStylesheetInput(), generatorTailwindLoader());
  // Every scanned token goes to the starter-theme compile, which emits exactly what Tailwind
  // recognizes, as the project's own compile does.
  const compiled = compiler.build([...discovered.tokens]);
  const css = `${HEADER}${HELM_OVERRIDE_LAYER}${compiled}${helmPaletteRules(starterKinds(starterThemeCss()), compiled)}`;
  return Object.freeze({
    css,
    sources: Object.freeze(sources.map((source) => source.path)),
    catalogExports,
    candidates: derived.candidates,
    requiredThemeNames: derived.requiredSemanticVariables,
  });
}

export async function main(
  argv: readonly string[],
  catalogProgram?: LoadedCatalogProgram,
): Promise<number> {
  try {
    let check = false;
    let output = DEFAULT_OUTPUT;
    for (let index = 0; index < argv.length; index += 1) {
      const argument = argv[index];
      if (argument === "--check") check = true;
      else if (
        argument === "--output" &&
        argv[index + 1] !== undefined &&
        !argv[index + 1]!.startsWith("--")
      ) {
        output = resolve(REPO, argv[(index += 1)]!);
      } else throw new UiStyleError(`unknown argument: ${argument}`);
    }
    if (PANEL_ROOTS.some((root) => resolve(output).startsWith(`${root}${sep}`))) {
      throw new UiStyleError("the output must not be a scanned panel source");
    }
    const built = await buildUiStylesheet({ catalogProgram });
    const shown = toPosix(relative(REPO, output));
    const summary =
      `${built.sources.length} sources, ${built.catalogExports.length} catalog exports, ` +
      `${built.candidates.length} candidates, ${built.requiredThemeNames.length} theme names`;
    if (check) {
      const existing = existsSync(output) ? readFileSync(output, "utf8") : null;
      if (existing !== built.css) {
        console.error(
          `${shown} is stale relative to the panel sources, their catalog closure, the starter or Logs theme or the Tailwind pin — run: ` +
            `pnpm exec tsx scripts/gen-ui-style.mts${output === DEFAULT_OUTPUT ? "" : ` --output ${shown}`}`,
        );
        return 1;
      }
      console.log(`UI stylesheet up to date (${summary})`);
      return 0;
    }
    console.log(
      `${writeFileIfChanged(output, built.css) ? "wrote" : "unchanged"} ${shown} (${summary})`,
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`gen-ui-style: ${message.split("\n")[0]}`);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
