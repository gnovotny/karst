#!/usr/bin/env node
/**
 * scripts/lint-ui-drift.mjs — the UI drift lint (UI redesign, Stage 4).
 *
 * Karst's UI takes its colours from the semantic tokens in `packages/catalog/src/theme.css` (shadcn
 * names, R1) through Tailwind utilities, and Helm and chat take their primitives from the catalog.
 *
 * Checks, each reported per site as `file:line: check: what`:
 *
 * - `import-boundary`: Helm and chat (`BOUNDARY_ROOTS`) import no `@kobalte/*`, `lucide*` or
 *   `@lucide/*` module (static, type-only, re-export, `import()`, `require`): catalog only.
 * - `colour-literal`: no hex, `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()` or `oklch()`,
 *   and no Tailwind palette variable (`--color-red-500`, `--color-white`), in any string or
 *   template chunk of a TS/TSX file, nor in a CSS declaration value. A named
 *   colour (`white`, `rebeccapurple`) counts where the string is a style value: a JSX `style`, an
 *   assignment to `x.style.*`, `style.setProperty`, `Object.assign(x.style, …)`,
 *   `setAttribute("style", …)`, an SVG paint attribute, or a CSS colour property. Comments and JSX
 *   text are prose and are not read.
 * - `colour-class`: no class token naming a Tailwind palette colour (`text-red-500`,
 *   `hover:bg-slate-100/50`, `border-white`) or an arbitrary value holding a colour
 *   (`bg-[#0d1117]`, `[color:red]`, `text-(--color-red-500)`, `shadow-[0_1px_rgb(0_0_0/0.1)]`).
 *   Every string is split on
 *   whitespace and each token must parse as a whole utility, so `cn()`, `cva` variants, `classList`
 *   keys and template chunks are covered and prose is not. A class built from a template hole
 *   (`bg-${hue}-500`) is not seen.
 * - `foundation`: no literal `font`, `font-size`, `border-radius` or `transition` duration in a style
 *   value or stylesheet; they come from the theme's keys (`text-xs`, `rounded-md`, `duration-*`).
 *   Arbitrary-value classes (`text-[13px]`, `duration-[160ms]`) are not read.
 * - `composite-role` (ratchet): JSX `role` values naming a composite widget the catalog implements
 *   (dialog, menu, tabs, listbox, tree, …) outside the primitive layer `catalog/src/solid/ui`.
 * - `native-control` (ratchet): intrinsic `<button>`, `<input>`, `<textarea>`, `<select>` outside
 *   the primitive layer.
 *
 * Scope (`ROOTS`): Helm, chat, all catalog source (primitives, composites, stories, templates) and
 * starters (they ship into generated apps), except `EXCLUDED_ROOTS`. Not read: tests, `.d.ts`, and
 * generated `*.gen.*` files.
 * `ui-style.gen.css` is generated from `theme.css`, the classes of scanned source and the
 * hand-written rules in `gen-ui-style.mts`, whose strings are read as CSS too
 * (`CSS_STRING_FILES`). Stories are read: they are the visual reference. `TOKEN_SOURCES` are where
 * colour values are defined and may hold literals.
 *
 * `ALLOWLIST` rows are `[file, check, sites, reason]`: the file's sites of that check must equal
 * `sites` (their `what` texts, as a multiset, line numbers aside). A new or changed site fails; an
 * allowed site that is gone fails as stale. A row needs a design decision behind it, not a missing
 * token swap. `RATCHETS` hold the debt counts of the two ratchets: the total may only go down, and
 * must be lowered when it does. Exact rows and budgets mean two branches that each lower one can
 * merge cleanly and fail together; rebase and set the new value.
 *
 * Run: node scripts/lint-ui-drift.mjs (CI `checks`); self-test scripts/lint-ui-drift.test.mjs.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "@typescript/typescript6";

const DEFAULT_REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const ROOTS = Object.freeze([
  "packages/helm/src",
  "packages/chat/src",
  "packages/catalog/src",
  "packages/catalog/starters",
]);
/**
 * Directories under `ROOTS` that are not catalog UI, with the reason. Melty Karts is a verbatim
 * third-party game (the starter plan's A7): its HUD and models draw their own colours and sizes.
 */
export const EXCLUDED_ROOTS = Object.freeze({
  "packages/catalog/starters/melty-karts":
    "verbatim third-party game port (A7), not catalog UI; its colours and sizes are the game's",
  "packages/catalog/src/themes":
    "the catalog themes, token files generated from tweakcn's presets (gen-catalog-themes.mts)",
  "packages/catalog/src/vendor/tweakcn":
    "tweakcn's theme presets, a verbatim copy the theme generator reads as colour data",
});
/** Files outside `ROOTS` whose strings are CSS rules (`"  font-size: 1rem;"`). */
export const CSS_STRING_FILES = Object.freeze(["scripts/gen-ui-style.mts"]);
export const BOUNDARY_ROOTS = Object.freeze(["packages/helm/src/", "packages/chat/src/"]);
/** The primitive layer: it wraps Kobalte and may hand-roll roles and native controls. */
export const PRIMITIVE_ROOT = "packages/catalog/src/solid/ui/";

/** Files that define colour values. Exempt from the colour checks; a row whose file is gone fails. */
export const TOKEN_SOURCES = Object.freeze({
  "packages/catalog/src/theme.css":
    "the semantic token file (R1); Helm's [data-helm-theme] rules are generated from it",
  "packages/catalog/src/solid/lib/shiki-highlighter.ts":
    "the code highlighter's light and dark themes: Shiki token colours, the code block's palette",
  "packages/helm/src/panel/logs-theme.css":
    "Helm Logs' sixteen `--ansi-*` colours, light and dark (Helm-only; the UI stylesheet reads it)",
});

const PHOTO =
  "a stand-in photograph drawn as an SVG data URI: picture content, not UI colour, and an <img> " +
  "cannot read theme variables";
const SCRIM = "the modal scrim: black at 12% over either scheme";
const MENU_SHADOW = "the dark menu shadow colour: black at 42% (popover and menu)";
const DIALOG_SHADOW =
  "the dark overlay shadow: black at 45% (dialog, sheet and drawer), ruled in 7.2";
const PAGE =
  "boxes drawn on the application's page, outside every Karst theme scope: the app's own tokens " +
  "may be anything, so the picker's blue, purple and green and its geometry are fixed (design decision)";
const SOLID_UI_DEMO =
  "the solid-ui demo's own look, ported with the starter; the nearest token changes it visibly " +
  "(design decision for the composites and templates group)";

const SHADOW_OVERLAY = "dark:shadow-[0_10px_30px_rgb(0_0_0/0.45)]";
// A medium shadow in black at 42%: a literal, since a theme's `--shadow-md` takes no shadow
// colour (the catalog theme maps the shadow scale to variables).
const MENU = "dark:shadow-[0_4px_8px_-1px_rgb(0_0_0/0.42),0_2px_4px_-2px_rgb(0_0_0/0.42)]";
const times = (n, what) => Array.from({ length: n }, () => what);

/**
 * `[file, check, sites, reason]`; `sites` are the allowed `what` texts, as a multiset.
 * @type {ReadonlyArray<readonly [string, string, readonly string[], string]>}
 */
export const ALLOWLIST = Object.freeze([
  [
    "packages/helm/src/panel/logs-ansi.ts",
    "colour-literal",
    times(3, "rgb("),
    "256-colour and true-colour SGR codes computed from log text to rgb(); data, not a palette",
  ],
  [
    "packages/helm/src/panel/projection-graph.tsx",
    "colour-literal",
    ["#000", "rgba("],
    "converts a computed token colour to rgba() through a canvas for G6, which cannot parse " +
      "oklch(); `#000` is the probe's reset, not a displayed colour",
  ],
  [
    "packages/chat/src/page-highlight.ts",
    "colour-literal",
    [
      ...times(5, "#2563eb"),
      "rgba(37,99,235,0.08)",
      "rgba(37,99,235,0.55)",
      ...times(2, "#9333ea"),
      "rgba(147,51,234,0.08)",
      ...times(2, "#16a34a"),
      "rgba(22,163,74,0.12)",
      "color: white",
    ],
    PAGE,
  ],
  [
    "packages/chat/src/page-highlight.ts",
    "foundation",
    ["border-radius: 2px", "border-radius: 3px", "font: 12px/18px ui-monospace,monospace"],
    PAGE,
  ],
  [
    "packages/chat/src/chat.tsx",
    "colour-class",
    [
      "shadow-[0_1px_2px_oklch(0_0_0/0.04),0_10px_28px_-14px_oklch(0_0_0/0.22)]",
      "focus-within:shadow-[0_1px_2px_oklch(0_0_0/0.045),0_10px_28px_-14px_oklch(0_0_0/0.25)]",
      "dark:focus-within:shadow-[0_1px_2px_oklch(1_0_0/0.025),0_10px_28px_-14px_oklch(1_0_0/0.08)]",
    ],
    "the composer drop shadow (two black alphas), deeper while focused and a white glow in dark mode; no shadow token carries it",
  ],
  [
    "packages/helm/src/panel/helm-dock.tsx",
    "colour-class",
    ["drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)]", "dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]"],
    "the dock's upward shadow on the bottom edge (black alphas, light and dark): no shadow token " +
      "casts upward",
  ],
  [
    "packages/helm/src/panel/helm-chrome.tsx",
    "colour-class",
    [
      "drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)]",
      "dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]",
      "drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)]",
      "dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]",
    ],
    "Studio's footer hill (a0b2b4502c) and the GitHub hill (06f4b5736d) cast the dock's upward " +
      "shadow: no shadow token casts upward",
  ],
  [
    "packages/helm/src/panel/section-sheet.tsx",
    "colour-class",
    [
      "drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)]",
      "dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]",
      "drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)]",
      "dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]",
    ],
    "a section sheet's hill casts the dock's upward shadow (242123372f): no shadow token casts upward",
  ],
  [
    "packages/helm/src/panel/settings-panel.tsx",
    "colour-class",
    [
      "sm:shadow-[1px_0_8px_rgb(0_0_0/0.04)]",
      "sm:dark:shadow-[1px_0_12px_rgb(0_0_0/0.25)]",
      "shadow-[0_1px_8px_rgb(0_0_0/0.04)]",
      "dark:shadow-[0_1px_12px_rgb(0_0_0/0.25)]",
    ],
    "Settings' edge and header take the dock's edge shadow (a0b2b4502c), sideways and downward in " +
      "black alphas: no shadow token casts one way",
  ],
  [
    "packages/helm/src/panel/side-panel.tsx",
    "colour-class",
    [
      ...times(3, "shadow-[1px_0_8px_rgb(0_0_0/0.04)]"),
      ...times(3, "dark:shadow-[1px_0_12px_rgb(0_0_0/0.25)]"),
      "drop-shadow-[0_-1px_4px_rgb(0_0_0/0.04)]",
      "dark:drop-shadow-[0_-1px_6px_rgb(0_0_0/0.25)]",
    ],
    "the panel's edge takes the dock's edge shadow (a0b2b4502c), sideways in black alphas, and its " +
      "body's curved top casts the dock's upward shadow (3e27a0e821): no shadow token casts one way",
  ],
  [
    "packages/helm/src/panel/helm-dock.stories.tsx",
    "colour-literal",
    ["#18181b", "#2563eb", "#7c3aed", "#fafafa"],
    "the three app primaries the dock prototype is tried with and their foreground: an " +
      "application's colours, outside every Karst theme (design decision, dock R18)",
  ],
  [
    "packages/helm/src/panel/helm-dock.stories.tsx",
    "foundation",
    ["border-radius: 16px"],
    "the mock agent frame's corners, rounded at the screen's: the page shell's frame, not a Helm " +
      "surface, so no radius token applies",
  ],
  [
    "scripts/gen-ui-style.mts",
    "foundation",
    [
      ...times(2, "font-size: 1rem"),
      "font-size: 1rem !important",
      "transition: grid-template-rows 220ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 180ms ease-out",
    ],
    "the composer's 1rem is the iOS focus-zoom floor, not a theme size (a project's --text-base " +
      "would override it); Studio's frame fixes its text at 16 px over an application's type rules " +
      "(6d231a2c7a), so a project's --text-base must not reach it either; no theme key for EmDash " +
      "Build's live-row fold (7.3: durations stay literals)",
  ],
  [
    "scripts/gen-ui-style.mts",
    "colour-literal",
    ["rgb(0 0 0 / "],
    "the composer input's scroll-fade mask stops (02e3078edb): a mask reads only their alpha, so " +
      "the colour is never displayed",
  ],
  [
    "packages/catalog/src/solid/ui/charts-impl.tsx",
    "colour-literal",
    times(2, "rgba(0,0,0,0.1)"),
    "recognises Chart.js's own default colours to replace them with tokens; not a displayed value",
  ],
  [
    "packages/catalog/src/solid/ui/dialog.tsx",
    "colour-class",
    ["bg-black/12", SHADOW_OVERLAY],
    `${SCRIM}; ${DIALOG_SHADOW}`,
  ],
  ["packages/catalog/src/solid/ui/alert-dialog.tsx", "colour-class", ["bg-black/12"], SCRIM],
  [
    "packages/catalog/src/solid/ui/sheet.tsx",
    "colour-class",
    ["bg-black/12", SHADOW_OVERLAY],
    `${SCRIM}; ${DIALOG_SHADOW}`,
  ],
  [
    "packages/catalog/src/solid/ui/drawer.tsx",
    "colour-class",
    ["bg-black/12", SHADOW_OVERLAY],
    `${SCRIM}; ${DIALOG_SHADOW}`,
  ],
  [
    "packages/catalog/src/solid/ui/tooltip.tsx",
    "colour-class",
    ["dark:shadow-[0_10px_30px_rgb(0_0_0/0.12)]"],
    "the tooltip's overlay shadow at 12% black; no shadow token carries it",
  ],
  ["packages/catalog/src/solid/ui/menubar.tsx", "colour-class", times(2, MENU), MENU_SHADOW],
  ["packages/catalog/src/solid/ui/context-menu.tsx", "colour-class", times(2, MENU), MENU_SHADOW],
  ["packages/catalog/src/solid/ui/dropdown-menu.tsx", "colour-class", times(2, MENU), MENU_SHADOW],
  ["packages/catalog/src/solid/ui/navigation-menu.tsx", "colour-class", [MENU], MENU_SHADOW],
  [
    "packages/catalog/src/solid/ui/avatar.stories.tsx",
    "colour-literal",
    ["#c9b8a6", "#7a5c48", "#3f5d7a"],
    PHOTO,
  ],
  [
    "packages/catalog/src/solid/ui/image.stories.tsx",
    "colour-literal",
    ["hsl(210 40% 82%)", "hsl(210 40% 60%)"],
    PHOTO,
  ],
  ["packages/catalog/src/solid/ui/carousel.stories.tsx", "colour-literal", times(2, "hsl("), PHOTO],
  [
    "packages/catalog/src/solid/composite/image-gallery.stories.tsx",
    "colour-literal",
    ["f4d58d", "a7c7e7", "4f7d5c", "f2c6a0", "8c5a3c", "c8d6e5", "576574"]
      .concat(["d5e8d4", "2e6b3f", "e8d5f0", "6d4c7d"])
      .map((hex) => `#${hex}`),
    PHOTO,
  ],
  [
    "packages/catalog/starters/ui-demo/src/authentication/index.tsx",
    "colour-class",
    ["text-white", "bg-zinc-900"],
    `${SOLID_UI_DEMO}: the sign-in page's brand panel is near-black with white text in both schemes`,
  ],
  [
    "packages/catalog/starters/ui-demo/src/cards/solid-ui.tsx",
    "colour-class",
    ["text-sky-400"],
    `${SOLID_UI_DEMO}: the TypeScript mark's sky blue`,
  ],
  [
    "packages/catalog/starters/ui-demo/src/mail/index.tsx",
    "colour-class",
    [...times(2, "text-zinc-600"), ...times(2, "dark:text-zinc-200")],
    `${SOLID_UI_DEMO}: zinc tab labels over the catalog Tabs' own colours`,
  ],
  [
    "packages/catalog/starters/ui-demo/src/mail/mail-list.tsx",
    "colour-class",
    ["bg-blue-600"],
    `${SOLID_UI_DEMO}: the unread dot's blue`,
  ],
]);

/** Debt counts. The total may only go down; a lower total must lower its budget. */
export const RATCHETS = Object.freeze({
  // 8 for Helm's two distinct trees, Structure's and Files' (`tree` and `treeitem` each,
  // docs/specs/projection.md#structure-tab): the catalog has no tree component.
  "composite-role": 8,
  "native-control": 20,
});

// ── Patterns ────────────────────────────────────────────────────────────────────────────────────

const PALETTE_HUE =
  "slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const PALETTE_COLOUR = `(?:(?:${PALETTE_HUE})-(?:50|[1-9]00|950)|black|white)`;
const PALETTE_VARIABLE = new RegExp(`(?<![\\w-])--color-${PALETTE_COLOUR}(?![\\w-])`, "giu");
// `_` is a space inside a Tailwind arbitrary value (`shadow-[0_1px_#000]`), so it bounds a literal.
const HEX = /(?<![a-z0-9&#/.-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![a-z0-9-])/giu;
const FUNCTIONAL = /(?<![a-z0-9-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/giu;
// CSS Color 4 named colours; `transparent` and `currentcolor` are not literals.
const NAMED = new Set(
  (
    "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet " +
    "brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan " +
    "darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta " +
    "darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue " +
    "darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey " +
    "dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray " +
    "green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush " +
    "lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray " +
    "lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
    "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon " +
    "mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue " +
    "mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin " +
    "navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen " +
    "paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
    "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna " +
    "silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle " +
    "tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
  ).split(" "),
);
/** A CSS property that paints a colour (kebab-case), or a custom property. */
const COLOUR_PROPERTY =
  /^(?:--.+|color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline(?:-color)?|fill|stroke|(?:box|text)-shadow|caret-color|accent-color|text-decoration(?:-color)?|column-rule(?:-color)?|stop-color|flood-color|lighting-color|scrollbar-color)$/u;
const FOUNDATION_PROPERTY =
  /^(?:font(?:-size)?|border(?:-(?:top|bottom)-(?:left|right))?-radius|transition(?:-duration)?|animation-duration)$/u;
const SVG_PAINT_ATTRIBUTE = new Set([
  "fill",
  "stroke",
  "color",
  "stop-color",
  "flood-color",
  "lighting-color",
]);

/** Tailwind 4 utilities that take a colour. */
const COLOUR_UTILITY =
  "bg|text|border(?:-[xytrblse])?|outline|ring(?:-offset)?|inset-ring|shadow|inset-shadow|drop-shadow|text-shadow|decoration|accent|caret|fill|stroke|from|via|to|divide|placeholder";
const PALETTE_CLASS = new RegExp(
  `^!?(?:${COLOUR_UTILITY})-${PALETTE_COLOUR}(?:/[\\w.%-]+|/\\[[^\\]]*\\])?!?$`,
  "u",
);
const ARBITRARY_UTILITY = new RegExp(
  `^!?(-?[a-z][\\w-]*?)-(?:\\[(.+)\\]|\\((.+)\\))(?:/[\\w.%-]+)?!?$`,
  "u",
);
const COLOUR_UTILITY_ONLY = new RegExp(`^(?:${COLOUR_UTILITY})$`, "u");
const ARBITRARY_PROPERTY = /^!?\[(--[\w-]+|[a-z-]+):(.+)\]!?$/u;

export const COMPOSITE_ROLES = new Set([
  "dialog",
  "alertdialog",
  "menu",
  "menubar",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tablist",
  "tab",
  "tabpanel",
  "listbox",
  "option",
  "combobox",
  "switch",
  "radiogroup",
  "radio",
  "slider",
  "tree",
  "treeitem",
  "treegrid",
  "grid",
]);
const NATIVE_CONTROLS = new Set(["button", "input", "textarea", "select"]);
const BOUNDARY_MODULE = /^(?:@kobalte\/|@lucide\/|lucide(?:-[\w-]+)?(?:\/|$))/u;

// ── Pure detectors ──────────────────────────────────────────────────────────────────────────────

/** Hex, functional and palette-variable colour literals in `text`, as `{ index, literal }`. */
export function colourLiterals(text) {
  const out = [];
  for (const m of text.matchAll(HEX)) out.push({ index: m.index, literal: m[0] });
  for (const m of text.matchAll(PALETTE_VARIABLE)) out.push({ index: m.index, literal: m[0] });
  for (const m of text.matchAll(FUNCTIONAL)) {
    // The whole call, or up to the end of a template chunk.
    let depth = 0;
    let end = m.index + m[0].length - 1;
    do {
      if (text[end] === "(") depth += 1;
      else if (text[end] === ")") depth -= 1;
      end += 1;
    } while (depth > 0 && end < text.length);
    out.push({ index: m.index, literal: text.slice(m.index, end) });
  }
  return out.sort((a, b) => a.index - b.index);
}

const namedIn = (value) =>
  value
    .toLowerCase()
    .split(/[\s,()/_]+/u)
    .filter((word) => NAMED.has(word));

/** The utility after the variants: `dark:hover:bg-x` -> `bg-x`; brackets may hold colons. */
function utilityOf(token) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    const c = token[i];
    if (c === "[" || c === "(") depth += 1;
    else if (c === "]" || c === ")") depth -= 1;
    else if (c === ":" && depth === 0) start = i + 1;
  }
  return token.slice(start);
}

/** Why one whitespace-free class token names a non-semantic colour, or null. */
export function colourClass(token) {
  const utility = utilityOf(token);
  if (PALETTE_CLASS.test(utility)) return "palette colour";
  const property = ARBITRARY_PROPERTY.exec(utility);
  if (property) {
    const [, name, value] = property;
    if (colourLiterals(value).length > 0) return "colour literal in an arbitrary property";
    if (COLOUR_PROPERTY.test(name) && namedIn(value).length > 0)
      return "named colour in an arbitrary property";
    return null;
  }
  const arbitrary = ARBITRARY_UTILITY.exec(utility);
  if (arbitrary) {
    const [, prefix, bracket, paren] = arbitrary;
    const value = bracket ?? paren;
    if (colourLiterals(value).length > 0) return "colour literal in an arbitrary value";
    if (COLOUR_UTILITY_ONLY.test(prefix.replace(/^-/u, "")) && namedIn(value).length > 0)
      return "named colour in an arbitrary value";
  }
  return null;
}

/** `prop: value` pairs of a CSS declaration list (a style string or a template chunk of one). */
function declarations(text) {
  const out = [];
  for (const m of text.matchAll(/(?:^|[;{\s])(-{0,2}[a-zA-Z][\w-]*)\s*:\s*([^;{}]*)/gu)) {
    out.push({ property: m[1].toLowerCase(), value: m[2], index: m.index + m[0].indexOf(m[1]) });
  }
  return out;
}

const kebab = (name) =>
  name.startsWith("--") ? name : name.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);

/** A literal style value of `property` that should be a theme key, or null. */
function foundationValue(property, value) {
  if (!FOUNDATION_PROPERTY.test(property)) return null;
  const v = value.trim();
  if (v === "" || /^(?:var\(|0(?:\s|$)|none\b|inherit\b|initial\b|unset\b)/u.test(v)) return null;
  if (property.startsWith("transition") && !/\d(?:m?s)\b/u.test(v)) return null;
  return `${property}: ${v}`;
}

/**
 * Named colours and foundation values in one CSS declaration list, as `{ check, index, what }`;
 * with `literals`, hex and functional colours too (a TS string's are counted by the string scan).
 */
function declarationSites(text, { literals, colours }) {
  const out = [];
  for (const { property, value, index } of declarations(text)) {
    if (literals)
      for (const { literal } of colourLiterals(value))
        out.push({ check: "colour-literal", index, what: `${property}: ${literal}` });
    if (colours && COLOUR_PROPERTY.test(property))
      for (const word of namedIn(value))
        out.push({ check: "colour-literal", index, what: `${property}: ${word}` });
    const foundation = foundationValue(property, value);
    if (foundation !== null) out.push({ check: "foundation", index, what: foundation });
  }
  return out;
}

// ── Source scan ─────────────────────────────────────────────────────────────────────────────────

const stringish = (node) =>
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node);

/** The raw characters between a string node's delimiters, and the offset of the first. */
function rawContent(node, source, sf) {
  const start = node.getStart(sf);
  const raw = source.slice(start, node.getEnd());
  const tail = ts.isTemplateHead(node) || ts.isTemplateMiddle(node) ? 2 : 1;
  return { text: raw.slice(1, raw.length - tail), offset: start + 1 };
}

const isModuleSpecifier = (node) => {
  const p = node.parent;
  return (
    ((ts.isImportDeclaration(p) || ts.isExportDeclaration(p)) && p.moduleSpecifier === node) ||
    (ts.isExternalModuleReference(p) && p.expression === node) ||
    (ts.isLiteralTypeNode(p) && ts.isImportTypeNode(p.parent)) ||
    (ts.isCallExpression(p) &&
      p.arguments[0] === node &&
      (p.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(p.expression) && p.expression.text === "require")))
  );
};

const propertyNameText = (name) =>
  ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)
    ? name.text
    : ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)
      ? name.expression.text
      : null;

/** `x.style` */
const isStyleObject = (node) => ts.isPropertyAccessExpression(node) && node.name.text === "style";

/**
 * Every style context in a file: `{ kind: "css", node }` for a subtree whose strings are CSS
 * declaration lists, `{ kind: "value", property, node }` for a subtree whose strings are values of
 * one property.
 */
function styleContexts(sf) {
  const out = [];
  const consts = new Map();
  // Top-level `const`s only, so a parameter or inner name does not take an outer object's sites.
  for (const statement of sf.statements)
    if (ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const)
      for (const d of statement.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
  const read = new Set();
  const objectProps = (object) => {
    if (read.has(object)) return;
    read.add(object);
    for (const p of object.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      const name = propertyNameText(p.name);
      if (name !== null) out.push({ kind: "value", property: kebab(name), node: p.initializer });
    }
  };
  const fromExpression = (expr) => {
    if (
      ts.isParenthesizedExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isSatisfiesExpression(expr)
    )
      return fromExpression(expr.expression);
    if (ts.isConditionalExpression(expr)) {
      fromExpression(expr.whenTrue);
      return fromExpression(expr.whenFalse);
    }
    // A top-level `const` object: `style={panelStyle}`. Resolved by name: a parameter or local that shadows it
    // still reads the top-level object (accepted; a false site is fixed with a row).
    const object = ts.isIdentifier(expr) ? consts.get(expr.text) : expr;
    if (object && ts.isObjectLiteralExpression(object)) objectProps(object);
    else out.push({ kind: "css", node: expr });
  };
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      const init = node.initializer;
      if (name === "style") {
        if (ts.isJsxExpression(init)) {
          if (init.expression) fromExpression(init.expression);
        } else out.push({ kind: "css", node: init });
      } else if (SVG_PAINT_ATTRIBUTE.has(name)) {
        const element = node.parent.parent;
        const tag = element.tagName?.getText(sf) ?? "";
        if (/^[a-z]/u.test(tag)) out.push({ kind: "value", property: name, node: init });
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      isStyleObject(node.left.expression)
    ) {
      const prop = node.left.name.text;
      if (prop === "cssText") out.push({ kind: "css", node: node.right });
      else out.push({ kind: "value", property: kebab(prop), node: node.right });
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      const [first, second] = node.arguments;
      if (
        callee.name.text === "setProperty" &&
        isStyleObject(callee.expression) &&
        first &&
        second &&
        ts.isStringLiteralLike(first)
      ) {
        out.push({ kind: "value", property: kebab(first.text), node: second });
      } else if (
        callee.name.text === "assign" &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "Object" &&
        first &&
        isStyleObject(first) &&
        second &&
        ts.isObjectLiteralExpression(second)
      ) {
        objectProps(second);
      } else if (
        callee.name.text === "setAttribute" &&
        first &&
        second &&
        ts.isStringLiteralLike(first) &&
        first.text === "style"
      ) {
        out.push({ kind: "css", node: second });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** @returns {{ check: string, line: number, what: string }[]} every site in one TS/TSX file */
export function scanSource(source, file, { tokenSource = false, cssStrings = false } = {}) {
  const tsx = file.endsWith(".tsx");
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out = [];
  const lineAt = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const add = (check, pos, what) => out.push({ check, line: lineAt(pos), what });
  const boundary = BOUNDARY_ROOTS.some((root) => file.startsWith(root));
  const primitive = file.startsWith(PRIMITIVE_ROOT);

  // Strings: colour classes and colour literals.
  const visit = (node) => {
    if (stringish(node)) {
      if (isModuleSpecifier(node)) {
        if (boundary && BOUNDARY_MODULE.test(node.text))
          add("import-boundary", node.getStart(sf), `imports ${node.text}; use @karst/catalog`);
      } else if (!tokenSource) {
        const { text, offset } = rawContent(node, source, sf);
        let rest = text;
        for (const m of text.matchAll(/\S+/gu)) {
          const why = colourClass(m[0]);
          if (why === null) continue;
          add("colour-class", offset + m.index, m[0]);
          rest =
            rest.slice(0, m.index) + " ".repeat(m[0].length) + rest.slice(m.index + m[0].length);
        }
        for (const { index, literal } of colourLiterals(rest))
          add("colour-literal", offset + index, literal);
        // A CSS string file's strings are rules: named colours and foundation values too.
        if (cssStrings)
          for (const site of declarationSites(text, { literals: false, colours: true }))
            add(site.check, offset + site.index, site.what);
      }
    }
    if (tsx && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && !primitive) {
      const tag = node.tagName.getText(sf);
      if (NATIVE_CONTROLS.has(tag)) add("native-control", node.getStart(sf), `<${tag}>`);
    }
    if (tsx && ts.isJsxAttribute(node) && node.initializer && !primitive) {
      if (node.name.getText(sf) === "role") {
        // The values a role can take: a conditional's branches, never its condition.
        const roles = [];
        const collect = (n) => {
          if (ts.isStringLiteralLike(n)) roles.push(n);
          else if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n)) {
            if (n.expression) collect(n.expression);
          } else if (ts.isConditionalExpression(n)) {
            collect(n.whenTrue);
            collect(n.whenFalse);
          } else if (
            ts.isBinaryExpression(n) &&
            /^(?:\|\||\?\?|&&)$/u.test(n.operatorToken.getText(sf))
          ) {
            collect(n.left);
            collect(n.right);
          }
        };
        collect(node.initializer);
        for (const r of roles)
          if (COMPOSITE_ROLES.has(r.text))
            add("composite-role", r.getStart(sf), `role="${r.text}"`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // Style contexts: named colours and untokenized foundation values.
  for (const context of styleContexts(sf)) {
    const strings = [];
    const collect = (n) => {
      if (stringish(n)) strings.push(n);
      ts.forEachChild(n, collect);
    };
    collect(context.node);
    for (const node of strings) {
      const { text, offset } = rawContent(node, source, sf);
      const flags = { literals: false, colours: !tokenSource };
      if (context.kind === "css") {
        for (const site of declarationSites(text, flags))
          add(site.check, offset + site.index, site.what);
        continue;
      }
      // One property's value. Part-built from a template hole, it holds no literal foundation value.
      const whole = ts.isStringLiteralLike(node);
      for (const site of declarationSites(`${context.property}: ${text}`, flags))
        if (whole || site.check !== "foundation") add(site.check, offset, site.what);
    }
  }
  return out.sort((a, b) => a.line - b.line || a.check.localeCompare(b.check));
}

/** @returns {{ check: string, line: number, what: string }[]} the sites in one stylesheet */
export function scanCss(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//gu, (c) => c.replace(/[^\n]/gu, " "));
  const lineAt = (pos) => text.slice(0, pos).split("\n").length;
  return declarationSites(text, { literals: true, colours: true }).map(
    ({ check, index, what }) => ({
      check,
      line: lineAt(index),
      what,
    }),
  );
}

// ── Tree ────────────────────────────────────────────────────────────────────────────────────────

const SKIPPED = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\.d\.[cm]?ts|\.gen\.[\w]+)$/u;

/** Scanned files under `ROOTS`, repo-relative and sorted. */
export function listFiles(repo, roots = ROOTS) {
  const files = [];
  const walk = (rel) => {
    for (const e of readdirSync(join(repo, rel), { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "test" || e.name === "__tests__") continue;
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!Object.hasOwn(EXCLUDED_ROOTS, path)) walk(path);
      } else if (/\.(?:[cm]?tsx?|css)$/u.test(e.name) && !SKIPPED.test(e.name)) files.push(path);
    }
  };
  for (const root of roots) if (existsSync(join(repo, root))) walk(root);
  return files.sort();
}

const RATCHETED = new Set(Object.keys(RATCHETS));

/**
 * @returns {{ violations: string[], stale: string[], ratchets: { check: string, count: number,
 *   budget: number, sites: string[] }[], scanned: number }}
 */
export function scan(
  repo = DEFAULT_REPO,
  {
    allowlist = ALLOWLIST,
    ratchets = RATCHETS,
    tokenSources = TOKEN_SOURCES,
    roots = ROOTS,
    cssStringFiles = CSS_STRING_FILES,
  } = {},
) {
  const allowed = new Map(); // `${file}\t${check}` -> allowed `what` texts, consumed as matched
  const stale = [];
  for (const [file, check, list, reason] of allowlist) {
    const key = `${file}\t${check}`;
    if (allowed.has(key)) stale.push(`${file} ${check}: duplicate row`);
    else if (!Array.isArray(list) || list.length === 0 || !reason)
      stale.push(`${file} ${check}: a row needs its sites and a reason`);
    else allowed.set(key, [...list]);
  }
  const violations = [];
  const ratchetSites = new Map(Object.keys(ratchets).map((check) => [check, []]));
  const extra = cssStringFiles.filter((file) => existsSync(join(repo, file)));
  const files = [...listFiles(repo, roots), ...extra];
  for (const file of files) {
    const source = readFileSync(join(repo, file), "utf8");
    const tokenSource = file in tokenSources;
    const found = file.endsWith(".css")
      ? tokenSource
        ? []
        : scanCss(source)
      : scanSource(source, file, { tokenSource, cssStrings: extra.includes(file) });
    for (const site of found) {
      const line = `${file}:${site.line}: ${site.check}: ${site.what}`;
      if (RATCHETED.has(site.check)) {
        ratchetSites.get(site.check)?.push(line);
        continue;
      }
      const left = allowed.get(`${file}\t${site.check}`) ?? [];
      const at = left.indexOf(site.what);
      if (at >= 0) left.splice(at, 1);
      else violations.push(line);
    }
  }
  for (const [key, left] of allowed)
    for (const what of left)
      stale.push(`${key.replace("\t", " ")}: allowed site gone: ${what}; delete it from the row`);
  for (const file of Object.keys(tokenSources))
    if (!existsSync(join(repo, file))) stale.push(`${file}: token source is gone`);

  const ratchetReport = [...ratchetSites].map(([check, list]) => ({
    check,
    count: list.length,
    budget: ratchets[check],
    sites: list,
  }));
  return { violations, stale, ratchets: ratchetReport, scanned: files.length };
}

export function main(repo = DEFAULT_REPO, options = {}) {
  const { violations, stale, ratchets, scanned } = scan(repo, options);
  let failed = false;
  if (violations.length > 0) {
    failed = true;
    console.error(
      "lint-ui-drift: colours come from the semantic tokens in packages/catalog/src/theme.css " +
        "(bg-background, text-muted-foreground, bg-destructive/12, …) and Helm and chat import UI " +
        "only from @karst/catalog:",
    );
    for (const v of violations) console.error(`  ${v}`);
  }
  if (stale.length > 0) {
    failed = true;
    console.error("lint-ui-drift: stale ALLOWLIST or TOKEN_SOURCES rows:");
    for (const s of stale) console.error(`  ${s}`);
  }
  for (const { check, count, budget, sites } of ratchets) {
    if (count > budget) {
      failed = true;
      console.error(
        `lint-ui-drift: ${check}: ${count} (budget ${budget}; the count may only go down). ` +
          "Use the catalog primitive. Sites:",
      );
      for (const s of sites) console.error(`  ${s}`);
    } else if (count < budget) {
      failed = true;
      console.error(
        `lint-ui-drift: ${check}: ${count}, below its budget ${budget}; lower RATCHETS["${check}"] to ${count}.`,
      );
    }
  }
  if (failed) return 1;
  console.log(
    `lint-ui-drift: ok — ${scanned} files, ${options.allowlist?.length ?? ALLOWLIST.length} allowlist rows, ` +
      ratchets.map((r) => `${r.check} ${r.count}/${r.budget}`).join(", "),
  );
  return 0;
}

if (resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url))) {
  process.exit(main());
}
