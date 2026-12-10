// Class effects of the color and size edits of one element, and of hide and show. Pure: element
// facts and picked values in; out either `unsupported` with a one-clause reason, or the property
// values to write on that element. The capabilities (`element-edits.ts`) plan each edit on the
// element as the earlier ones leave it, so a color and a size edit of one element compose into one
// `class` value.
//
// Three things are read: the classes written at the use (`class` as a string literal), the classes
// the element's catalog component applies before them (the generated table), and what each class
// token styles (the role module). Where a role's value comes from decides the write: a token at
// the use is replaced, a component's own background is changed through a variant that gives exactly
// the asked one and differs in colors only, and otherwise classes are added at the use, which the
// component merges last.
// Anything the host cannot read is `unsupported`; nothing is guessed, and the tag never changes.
import type { CatalogComponentClassesV1 } from "@karst/catalog/component-classes";
import { CATALOG_THEME_COLOR_NAMES, CATALOG_THEME_COLORS } from "@karst/catalog/theme-colors";
import {
  classRoleOf,
  classSetsBackgroundImage,
  classSetsBorderWidth,
  classVariantsOf,
  TAILWIND_FONT_SIZES,
  TAILWIND_PALETTE_NAMES,
  TAILWIND_PALETTE_STEPS,
  type ClassRole,
  type ClassRoleV1,
  type ClassUnreadV1,
} from "@karst/style-engine/class-roles";

import type { HostCatalogValuesV1, HostElementFactsV1 } from "./host-types.js";

/**
 * The color names the catalog theme defines. A class such as `bg-primary` is a color only because
 * the theme defines `--color-primary`; any other name (an app's own `bg-brand`) is read as unread.
 */
const THEME_COLOR_NAMES: ReadonlySet<string> = new Set(CATALOG_THEME_COLOR_NAMES);

// ── Effective classes ──────────────────────────────────────────────────────────────────────────

/** One class token that styles the element, with what it styles and where it is written. */
export interface ElementClass {
  readonly token: string;
  /** `use`: in the element's own `class`. `component`: applied by its catalog component before that. */
  readonly source: "use" | "component";
  /**
   * The role module's answer: the role the token sets, the roles it may set when its value cannot
   * be read, or undefined when it sets none. A color name the catalog theme does not define is
   * unread: it may set that color, and on `text-` a font size.
   */
  readonly role: ClassRoleV1 | ClassUnreadV1 | undefined;
}

/** What is known of the classes the element's component applies before the use's own. */
type ElementComponentClasses =
  /** An intrinsic element: there is no component, and its `class` lands on the element itself. */
  | { readonly kind: "none" }
  /** A catalog component with a table entry; `values` is each variant's value at the use, its prop or else the default. */
  | {
      readonly kind: "read";
      readonly entry: CatalogComponentClassesV1;
      readonly values: Readonly<Record<string, string>>;
    }
  /** Not known, so only a token already at the use can be changed: `detail` says why. */
  | { readonly kind: "unread"; readonly detail: string };

export type ElementClasses =
  | { readonly kind: "unsupported"; readonly detail: string }
  /**
   * The component's tokens in the order it applies them (base, then each variant in key order),
   * then the use's. A component token is left out when a later token of the same role, variants
   * and utility replaces it, as the component's class merge does (`size-*` also replaces a height
   * and a width, not the reverse); the use's tokens are all kept.
   */
  | {
      readonly kind: "read";
      readonly tokens: readonly ElementClass[];
      readonly component: ElementComponentClasses;
    };

type RoleClass = ElementClass & { readonly role: ClassRoleV1 };

const unsupported = (detail: string) => ({ kind: "unsupported" as const, detail });
const tokensOf = (classes: string): string[] =>
  classes.split(/\s+/u).filter((token) => token !== "");
const plain = (row: RoleClass): boolean => row.role.variants === "";
const withRole = (tokens: readonly ElementClass[], role: ClassRole): RoleClass[] =>
  tokens.filter((row): row is RoleClass => row.role?.role === role);
const unreadFor = (tokens: readonly ElementClass[], role: ClassRole): ElementClass | undefined =>
  tokens.find((row) => row.role?.unread?.includes(role) === true);

function roleOf(token: string): ElementClass["role"] {
  const read = classRoleOf(token);
  if (
    read?.role === undefined ||
    read.color?.kind !== "token" ||
    THEME_COLOR_NAMES.has(read.color.name)
  )
    return read;
  return {
    unread: read.utility === "text" ? [read.role, "font-size"] : [read.role],
    variants: read.variants,
    ...(read.modifier === undefined ? {} : { modifier: read.modifier }),
    important: read.important,
  };
}

/** The tokens a component applies for these variant values, with those a later one replaces left out. */
function componentClasses(
  entry: CatalogComponentClassesV1,
  values: Readonly<Record<string, string>>,
  use: readonly ElementClass[] = [],
): ElementClass[] {
  /** The earlier tokens a token replaces, its own kind first: the same role, variants and utility; `size-*` also a height and a width. */
  const replaces = (row: ElementClass): string[] => {
    const { role } = row;
    if (role?.role === undefined) return [];
    return [role.utility, ...(role.utility === "size" ? ["h", "w"] : [])].map(
      (utility) => `${role.role}\0${role.variants}\0${utility}\0${role.important}`,
    );
  };
  const own = [
    entry.base,
    ...Object.entries(entry.variants).map(([prop, classes]) => classes[values[prop] ?? ""] ?? ""),
  ]
    .flatMap(tokensOf)
    .map((token): ElementClass => ({ token, source: "component", role: roleOf(token) }));
  const replaced = new Set(use.flatMap(replaces));
  return own.reduceRight<ElementClass[]>((kept, row) => {
    const [kind, ...others] = replaces(row);
    if (kind === undefined || !replaced.has(kind)) kept.unshift(row);
    for (const id of [kind, ...others]) if (id !== undefined) replaced.add(id);
    return kept;
  }, []);
}

/**
 * The classes that style an element: those of its `class` and, for a catalog component the table
 * reads, the component's own for the use's variant props. `unsupported` when the use itself cannot
 * be read: a spread, a `class` that is not a string literal, a `classList`, an inline `style`, or
 * `as` on a catalog component.
 */
export function elementClasses(
  facts: HostElementFactsV1,
  catalog: HostCatalogValuesV1,
): ElementClasses {
  const attribute = (name: string) => facts.attributes.find((row) => row.name === name);
  if (facts.spread)
    return unsupported("it spreads properties, so its classes cannot be read from its source");
  const written = attribute("class");
  if (written !== undefined && written.value !== "string")
    return unsupported("its class is computed, not written as one literal text");
  if (attribute("classList") !== undefined)
    return unsupported(
      "it also sets classes through classList, which cannot be read from its source",
    );
  if (attribute("style") !== undefined)
    return unsupported(
      "it has an inline style, which may set its colors and sizes and cannot be read",
    );
  const use = tokensOf(written?.text ?? "").map((token): ElementClass => ({
    token,
    source: "use",
    role: roleOf(token),
  }));
  const { tag } = facts;
  if (tag.kind === "intrinsic") return { kind: "read", tokens: use, component: { kind: "none" } };
  const unread = (detail: string): ElementClasses => ({
    kind: "read",
    tokens: use,
    component: { kind: "unread", detail },
  });
  if (tag.kind === "project")
    return unread(
      `it is the project's own component ${tag.component.name}, whose classes are not known`,
    );
  if (tag.kind === "unknown")
    return unread(`its tag ${tag.tag} is not a component whose classes are known`);
  if (attribute("as") !== undefined)
    return unsupported(
      `it renders ${tag.component} as another element or component, so its classes may land elsewhere`,
    );
  const entry = Object.hasOwn(catalog.componentClasses, tag.component)
    ? catalog.componentClasses[tag.component]
    : undefined;
  if (entry === undefined) return unread(`the classes ${tag.component} applies are not known`);
  const values: Record<string, string> = {};
  for (const prop of Object.keys(entry.variants)) {
    const set = attribute(prop);
    const value =
      set === undefined ? entry.defaults[prop] : set.value === "string" ? set.text : undefined;
    // A computed value may be `null`, and an undeclared one matches nothing: the component then applies no class of the variant.
    if (set !== undefined && value === undefined)
      return unread(
        `its ${prop} is computed, so the classes ${tag.component} applies cannot be read`,
      );
    if (value === undefined) continue;
    if (!Object.hasOwn(entry.variants[prop]!, value))
      return unread(`its ${prop} ${JSON.stringify(value)} is not one ${tag.component} declares`);
    values[prop] = value;
  }
  return {
    kind: "read",
    tokens: [...componentClasses(entry, values, use), ...use],
    component: { kind: "read", entry, values },
  };
}

// ── Options ────────────────────────────────────────────────────────────────────────────────────

/** One entry of a question's list: the wording classifier reads, the short label a person reads, and the value its key stands for. */
export interface ClassEditOption<Value> {
  readonly key: string;
  readonly criterion: string;
  readonly label: string;
  readonly value: Value;
}
/** The value of a picked key; undefined for a key the list does not hold, such as the round's "none of these". */
export function classEditOptionValue<Value>(
  options: readonly ClassEditOption<Value>[],
  key: string,
): Value | undefined {
  return options.find((option) => option.key === key)?.value;
}

export type ColorRole = "background" | "text" | "border";
export type ColorHue =
  | { readonly kind: "palette"; readonly hue: string }
  | { readonly kind: "keyword"; readonly name: "black" | "white" }
  /** A row of the catalog's theme colors; the token written depends on the role. */
  | { readonly kind: "theme"; readonly name: string };
export type ColorShade = "very-light" | "light" | "mid" | "dark" | "very-dark" | "same";
/**
 * The color a request asks for. `shade` applies to a palette hue only. `named` is the request's own
 * phrase for the color, when the classifier read one.
 */
export interface ColorPick {
  readonly role: ColorRole;
  readonly hue: ColorHue;
  readonly shade: ColorShade;
  readonly named?: string;
}

export type SizeRole = "text" | "element";
export type SizeDirection = "bigger" | "smaller";
export interface SizePick {
  readonly role: SizeRole;
  readonly direction: SizeDirection;
  readonly steps: 1 | 2 | 3;
}

/** The palette step of each shade word. "Same as now" keeps the current step, or is mid where there is none. */
export const COLOR_SHADE_STEPS: Readonly<Record<Exclude<ColorShade, "same">, string>> =
  Object.freeze({
    "very-light": "100",
    light: "300",
    mid: "500",
    dark: "700",
    "very-dark": "900",
  });

export const COLOR_ROLE_OPTIONS: readonly ClassEditOption<ColorRole>[] = Object.freeze([
  {
    key: "background",
    criterion: "The background: the color that fills the element",
    label: "background",
    value: "background",
  },
  {
    key: "text",
    criterion: "The text: the color of the element's words",
    label: "text",
    value: "text",
  },
  {
    key: "border",
    criterion: "The border: the color of the line around the element's edge",
    label: "border",
    value: "border",
  },
]);

/** Each palette hue in plain words; a hue whose name says it all has none. */
const HUE_WORDS: Readonly<Record<(typeof TAILWIND_PALETTE_NAMES)[number], string | undefined>> = {
  amber: "a yellow leaning to orange",
  blue: undefined,
  cyan: "a light blue leaning to green",
  emerald: "a green leaning slightly to blue",
  fuchsia: "a vivid purple leaning to pink",
  gray: "a gray with a faint blue tint",
  green: undefined,
  indigo: "a deep blue leaning to violet",
  lime: "a green leaning to yellow",
  mauve: "a gray with a purple tint",
  mist: "a gray with a blue-green tint",
  neutral: "a pure gray with no tint",
  olive: "a gray with a yellow-green tint",
  orange: undefined,
  pink: undefined,
  purple: undefined,
  red: undefined,
  rose: "a red leaning to pink",
  sky: "a light blue",
  slate: "a gray with a blue tint",
  stone: "a gray with a faint warm tint",
  taupe: "a gray with a brown tint",
  teal: "a blue-green",
  violet: "a purple leaning to blue",
  yellow: undefined,
  zinc: "a nearly pure gray, faintly cool",
};
const capitalized = (word: string): string => `${word[0]!.toUpperCase()}${word.slice(1)}`;

/**
 * The colors a request may name for one role: every palette hue, black and white, and each theme
 * color the catalog offers for the role, worded by its description.
 */
export function colorHueOptions(role: ColorRole): readonly ClassEditOption<ColorHue>[] {
  return [
    ...TAILWIND_PALETTE_NAMES.map((hue): ClassEditOption<ColorHue> => ({
      key: hue,
      label: hue,
      value: { kind: "palette", hue },
      criterion:
        HUE_WORDS[hue] === undefined ? capitalized(hue) : `${capitalized(hue)}: ${HUE_WORDS[hue]}`,
    })),
    ...(["black", "white"] as const).map((name): ClassEditOption<ColorHue> => ({
      key: name,
      label: name,
      value: { kind: "keyword", name },
      criterion: capitalized(name),
    })),
    ...Object.entries(CATALOG_THEME_COLORS).flatMap(([name, color]): ClassEditOption<ColorHue>[] =>
      color[role] === undefined
        ? []
        : [
            {
              key: `theme-${name}`,
              label: `${name} (theme color)`,
              value: { kind: "theme", name },
              criterion: `The app's theme color "${name}": ${color.description}`,
            },
          ],
    ),
  ];
}

export const COLOR_SHADE_OPTIONS: readonly ClassEditOption<ColorShade>[] = Object.freeze([
  {
    key: "very-light",
    criterion: "Very light: a pale tint, close to white",
    label: "very light",
    value: "very-light",
  },
  {
    key: "light",
    criterion: "Light: clearly lighter than the plain color, like a pastel",
    label: "light",
    value: "light",
  },
  {
    key: "mid",
    criterion: "Mid: the request says in words that the color is medium, neither light nor dark",
    label: "mid",
    value: "mid",
  },
  {
    key: "dark",
    criterion: "Dark: clearly darker than the plain color, as crimson is to red or navy to blue",
    label: "dark",
    value: "dark",
  },
  {
    key: "very-dark",
    criterion: "Very dark: close to black",
    label: "very dark",
    value: "very-dark",
  },
  {
    key: "same",
    criterion:
      "Same as now: the request names a color and says nothing about how light or dark it is",
    label: "same as now",
    value: "same",
  },
]);

export const SIZE_ROLE_OPTIONS: readonly ClassEditOption<SizeRole>[] = Object.freeze([
  {
    key: "text",
    criterion: "The text: how big the element's letters are",
    label: "the text",
    value: "text",
  },
  {
    key: "element",
    criterion: "The element itself: how big the whole element is, such as how tall a button is",
    label: "the element itself",
    value: "element",
  },
]);

export const SIZE_DIRECTION_OPTIONS: readonly ClassEditOption<SizeDirection>[] = Object.freeze([
  { key: "bigger", criterion: "Bigger: larger than it is now", label: "bigger", value: "bigger" },
  {
    key: "smaller",
    criterion: "Smaller: smaller than it is now",
    label: "smaller",
    value: "smaller",
  },
]);

export const SIZE_AMOUNT_OPTIONS: readonly ClassEditOption<SizePick["steps"]>[] = Object.freeze([
  {
    key: "one",
    criterion: "One step: a little, or the request names no amount",
    label: "one step",
    value: 1,
  },
  {
    key: "two",
    criterion: "Two steps: clearly more, such as much bigger or much smaller",
    label: "two steps",
    value: 2,
  },
  {
    key: "three",
    criterion: "Three steps: a lot, such as huge or tiny",
    label: "three steps",
    value: 3,
  },
]);

// ── Planners ───────────────────────────────────────────────────────────────────────────────────

/** What a color or size edit does on one element. */
export type ClassEffectPlan =
  /** `absent`: the element has nothing of the asked kind to change (no size option), rather than one that cannot be read or stepped. */
  | { readonly kind: "unsupported"; readonly detail: string; readonly absent?: true }
  | {
      readonly kind: "ready";
      /** The interpretation: the change in words, and what is written or that the element already has it. */
      readonly line: string;
      /** A sentence the user is shown beside the result: something the change leaves as it was. */
      readonly note?: string;
      /**
       * The string-literal property values to set on the element: variant props, and `class` whole,
       * with its tokens replaced and added. Empty when the element already has the asked value.
       */
      readonly properties: Readonly<Record<string, string>>;
    };

interface ClassWrite {
  readonly properties?: Readonly<Record<string, string>>;
  /** Tokens of `class` to replace, old to new. */
  readonly replace?: ReadonlyMap<string, string>;
  /** Tokens to append to `class`. */
  readonly add?: readonly string[];
  /** Tokens to write after every other: moved there when `class` holds them, else appended. */
  readonly last?: readonly string[];
}

function ready(
  facts: HostElementFactsV1,
  change: string,
  note: string | undefined,
  write: ClassWrite,
): ClassEffectPlan {
  const { properties = {}, replace = new Map<string, string>(), add = [], last = [] } = write;
  const classes = [...replace.values(), ...add, ...last];
  const written = [
    ...Object.entries(properties).map(([name, value]) => `${name}=${JSON.stringify(value)}`),
    ...(classes.length === 0 ? [] : [`class ${classes.join(" ")}`]),
  ].join(", ");
  // `elementClasses` read the class as absent or one string literal.
  const own = facts.attributes.find((attribute) => attribute.name === "class");
  const tokens = tokensOf(own?.value === "string" ? own.text : "")
    .filter((token) => !last.includes(token))
    .map((token) => replace.get(token) ?? token);
  for (const token of add) if (!tokens.includes(token)) tokens.push(token);
  tokens.push(...last);
  return {
    kind: "ready",
    line: `${change} (${written})`,
    ...(note === undefined ? {} : { note }),
    properties: classes.length === 0 ? properties : { ...properties, class: tokens.join(" ") },
  };
}

const COLOR_UTILITY: Readonly<Record<ColorRole, string>> = {
  background: "bg",
  text: "text",
  border: "border",
};
const SHADE_WORDS: Readonly<Record<ColorShade, string>> = {
  "very-light": "very light",
  light: "light",
  mid: "mid",
  dark: "dark",
  "very-dark": "very dark",
  same: "as light or dark as now",
};
const TEXT_UNCHANGED_NOTE =
  "The text color is unchanged, so check that it still reads well on the new background.";

/** The value to write for a pick, as `red-500`, `black` or `destructive`; a palette color also has its hue and step. */
interface ColorTarget {
  readonly value: string;
  readonly hue?: string;
  readonly step?: string;
  readonly words: string;
}

function colorTarget(pick: ColorPick, base: ClassRoleV1 | undefined): ColorTarget | undefined {
  const { hue, shade, role } = pick;
  if (hue.kind === "keyword") return { value: hue.name, words: hue.name };
  if (hue.kind === "theme") {
    const token = Object.hasOwn(CATALOG_THEME_COLORS, hue.name)
      ? CATALOG_THEME_COLORS[hue.name]![role]
      : undefined;
    return token === undefined ? undefined : { value: token, words: `the theme color ${hue.name}` };
  }
  const step =
    shade === "same"
      ? base?.color?.kind === "palette"
        ? base.color.step
        : COLOR_SHADE_STEPS.mid
      : COLOR_SHADE_STEPS[shade];
  return {
    value: `${hue.hue}-${step}`,
    hue: hue.hue,
    step,
    words: `${hue.hue}, ${SHADE_WORDS[shade]}`,
  };
}

/**
 * How the built line names a request's color the list does not name: `"crimson" as red, dark` when
 * the request's phrase for the color has a word the line's own words (`written`, as "red, dark")
 * lack, so the review reads the request's color as the one built. `written` alone when the line
 * says every word ("dark red" for red, dark) or no phrase was read; "crimson red" and "bright red"
 * are named.
 */
function namedAs(named: string | undefined, written: string): string {
  if (named === undefined) return written;
  const words = (text: string): string[] =>
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word !== "");
  const said = new Set(words(written));
  return words(named).every((word) => said.has(word))
    ? written
    : `${JSON.stringify(named)} as ${written}`;
}

/**
 * The variants of a pointer or keyboard interaction, or of an open popup: the states a recolor
 * carries the new color into. A checked, selected, pressed, current or invalid state, a
 * placeholder, a child or a theme is not one.
 */
const INTERACTION_VARIANTS: ReadonlySet<string> = new Set([
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "aria-expanded",
  "data-[expanded]",
  "data-[highlighted]",
  "data-[state=open]",
]);

/**
 * A variant that picks where or how the page shows (a breakpoint, dark mode, print, a media
 * feature), not a state: the element's colours there are its colours, so a recolor sees through it.
 * A breakpoint is one of Tailwind's or named as Tailwind names them (`xs`, `3xl`); the project's
 * theme is not read here, so a breakpoint of another name (`tablet`) reads as a variant of
 * another kind and its token is kept.
 */
function contextVariant(part: string): boolean {
  return (
    /^(?:dark|xs|sm|md|lg|\d*xl|print|rtl|ltr|portrait|landscape)$/u.test(part) ||
    /^(?:max-|min-|@|motion-|contrast-)/u.test(part)
  );
}

/**
 * Whether `variants` (`hover:`, `md:`, `dark:hover:`) is context and interaction variants and
 * nothing else: a token the recolor carries the new color into.
 */
function recolorable(variants: string): boolean {
  const parts = variantParts(variants);
  return (
    parts.length > 0 &&
    parts.every((part) => contextVariant(part) || INTERACTION_VARIANTS.has(part))
  );
}

/** The variants of `variants` (`dark:hover:` holds `dark` and `hover`), brackets kept whole. */
function variantParts(variants: string): readonly string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < variants.length; at += 1) {
    const char = variants[at];
    if (char === "[") depth += 1;
    else if (char === "]") depth -= 1;
    else if (char === ":" && depth === 0) {
      parts.push(variants.slice(from, at));
      from = at + 1;
    }
  }
  return parts;
}

/**
 * A role token with its color changed and its variants, utility and opacity kept (`same`), the
 * new color in an interaction state that cannot keep its difference from the base (`flattened`),
 * or the token as it is (`kept`). A token of the base's own value takes the new color. An
 * interaction state of another palette step of the base's hue keeps its step distance; any other
 * (another hue, a theme color, a distance off the scale or toward a color with no steps) takes
 * the new color too, since left as it is the hover would show the old color. A token of another
 * color in any other variant (checked, invalid, a placeholder, a child) is kept: that state's
 * color is not the one the request changes.
 */
function recolored(
  row: RoleClass,
  base: RoleClass | undefined,
  target: ColorTarget,
): { readonly token: string; readonly kind: "same" | "flattened" | "kept" } {
  const write = (value: string): string =>
    `${row.role.variants}${row.role.utility}-${value}${row.role.modifier === undefined ? "" : `/${row.role.modifier}`}`;
  if (row === base || row.role.value === base?.role.value)
    return { token: write(target.value), kind: "same" };
  if (!recolorable(row.role.variants)) return { token: row.token, kind: "kept" };
  const flattened = { token: write(target.value), kind: "flattened" } as const;
  const from = base?.role.color;
  const at = row.role.color;
  if (
    from?.kind !== "palette" ||
    at?.kind !== "palette" ||
    from.hue !== at.hue ||
    target.step === undefined
  )
    return flattened;
  const steps: readonly string[] = TAILWIND_PALETTE_STEPS;
  const step =
    steps[steps.indexOf(target.step) + steps.indexOf(at.step) - steps.indexOf(from.step)];
  return step === undefined ? flattened : { token: write(`${target.hue}-${step}`), kind: "same" };
}

const COLOR_ROLES: readonly ClassRole[] = ["background-color", "text-color", "border-color"];

/**
 * The one variant value, other than the use's own, under which the component's own background is
 * exactly `token` and whose classes differ from the current ones in color tokens only (a
 * background, text or border color, in any state or on a child). A swap that also changes a border
 * width, an underline, a shadow or spacing is not a color change. `also` names the other colors
 * that change with the background.
 */
function variantGiving(
  component: ElementComponentClasses & { readonly kind: "read" },
  use: readonly ElementClass[],
  token: string,
):
  | {
      readonly prop: string;
      readonly value: string;
      readonly also: readonly Exclude<ColorRole, "background">[];
    }
  | undefined {
  const now = componentClasses(component.entry, component.values, use);
  const found = Object.entries(component.entry.variants).flatMap(([prop, values]) =>
    Object.keys(values).flatMap((value) => {
      if (value === component.values[prop]) return [];
      const classes = componentClasses(
        component.entry,
        { ...component.values, [prop]: value },
        use,
      );
      const bases = withRole(classes, "background-color").filter(plain);
      if (
        unreadFor(classes, "background-color") !== undefined ||
        bases.length !== 1 ||
        bases[0]!.token !== token
      )
        return [];
      const differing = [
        ...now.filter((row) => !classes.some((other) => other.token === row.token)),
        ...classes.filter((row) => !now.some((other) => other.token === row.token)),
      ];
      if (
        !differing.every(
          (row) => row.role?.role !== undefined && COLOR_ROLES.includes(row.role.role),
        )
      )
        return [];
      return [
        {
          prop,
          value,
          also: (["text", "border"] as const).filter((role) =>
            differing.some((row) => row.role?.role === `${role}-color`),
          ),
        },
      ];
    }),
  );
  return found.length === 1 ? found[0] : undefined;
}

/**
 * Set color. The route follows where the role's value comes from:
 *
 * 1. A token at the use holds it: that token and every state token of the role at the use are
 *    replaced. No variant is used, because the class at the use would override it.
 * 2. The component holds a background, nothing at the use does, and one other variant value
 *    gives exactly the asked one while differing from the current value in colors only: that
 *    variant prop is set, and `note` names the text or border color that changes with it. A
 *    variant is designed around its background, so a text or border color never takes this route.
 * 3. The component holds it and no variant is set: tokens are added at the use, one for the base
 *    and one for every state token of the role the component applies. With the role absent
 *    everywhere the one base token is added, on an intrinsic element or such a component. A
 *    border color is added only where a class without variants gives the element a border: it
 *    shows nowhere else, or only in some state.
 *
 * A role colored at the use only with variants (`hover:bg-accent`, `dark:bg-gray-800`), or only so
 * by the component, has no color to replace: the asked one is added as its color, and the role's
 * other colors stay as they are; `note` names them, as for the text color. The component's
 * own color, if any, is the one "as light or dark as now" and "already has" read.
 *
 * A background under a gradient or an image would not show, so it is not changed. A background
 * changed through classes leaves the text color, and `note` says so. An element that already
 * has the asked color is ready with nothing to write.
 */
export function planColorEdit(
  facts: HostElementFactsV1,
  pick: ColorPick,
  catalog: HostCatalogValuesV1,
): ClassEffectPlan {
  const read = elementClasses(facts, catalog);
  if (read.kind === "unsupported") return read;
  const role: ClassRole = `${pick.role}-color`;
  const { component } = read;
  const unread = unreadFor(read.tokens, role);
  if (unread !== undefined)
    return unsupported(
      `its class ${unread.token} may set the ${pick.role} color in a way that cannot be read`,
    );
  const image =
    pick.role === "background"
      ? read.tokens.find((row) => classSetsBackgroundImage(row.token))
      : undefined;
  if (image !== undefined)
    return unsupported(
      `its class ${image.token} paints a gradient or an image over its background color`,
    );
  const tokens = withRole(read.tokens, role);
  const important = tokens.find((row) => row.role.important);
  if (important !== undefined)
    return unsupported(
      `its class ${important.token} is marked important, so another class may not override it`,
    );
  const atUse = tokens.filter((row) => row.source === "use");
  const own = tokens.filter((row) => row.source === "component");
  const holders = atUse.length > 0 ? atUse : own;
  const bases = holders.filter(plain);
  if (bases.length > 1)
    return unsupported(
      `it sets its ${pick.role} color more than once (${bases.map((row) => row.token).join(", ")})`,
    );
  const base = bases[0];
  if (atUse.length === 0 && component.kind === "unread") return unsupported(component.detail);
  // With only variant tokens at the use, the component's one plain color is what shows now.
  const ownBases = own.filter(plain);
  const now = base ?? (ownBases.length === 1 ? ownBases[0] : undefined);
  const target = colorTarget(pick, now?.role);
  if (target === undefined)
    return unsupported(
      `the theme color ${pick.hue.kind === "theme" ? pick.hue.name : ""} is not offered as a ${pick.role} color`,
    );
  const change = `${pick.role} color: ${namedAs(pick.named, target.words)}`;
  if (now?.role.value === target.value)
    return { kind: "ready", line: `${change} (it already has ${now.token})`, properties: {} };
  if (atUse.length === 0 && component.kind === "read") {
    const variant =
      pick.role === "background" && base !== undefined
        ? variantGiving(
            component,
            read.tokens.filter((row) => row.source === "use"),
            `${COLOR_UTILITY.background}-${target.value}`,
          )
        : undefined;
    if (variant !== undefined) {
      const also = variant.also.map((other) => `${other} color`);
      return ready(
        facts,
        change,
        also.length === 0
          ? undefined
          : `Its ${also.join(" and ")} also ${also.length === 1 ? "changes" : "change"}.`,
        { properties: { [variant.prop]: variant.value } },
      );
    }
    if (!component.entry.mergesCallerClassLast)
      return unsupported(
        `${component.entry.component} does not let a class at the use override its own`,
      );
  }
  const textNote = pick.role === "background" ? TEXT_UNCHANGED_NOTE : undefined;
  if (base === undefined && holders.length > 0) {
    // An added class at the use shows only over a component whose classes are known and merged before it.
    if (component.kind === "unread") return unsupported(component.detail);
    if (component.kind === "read" && !component.entry.mergesCallerClassLast)
      return unsupported(
        `${component.entry.component} does not let a class at the use override its own`,
      );
    const refused = borderless(read.tokens, pick.role);
    if (refused !== undefined) return refused;
    const others = tokens.filter((row) => !plain(row)).map((row) => row.token);
    const kept = `Its other ${pick.role} ${others.length === 1 ? "color" : "colors"} (${others.join(", ")}) ${others.length === 1 ? "is" : "are"} unchanged.`;
    return ready(facts, change, textNote === undefined ? kept : `${kept} ${textNote}`, {
      add: [`${COLOR_UTILITY[pick.role]}-${target.value}`],
    });
  }
  const written = new Map<string, string>();
  // Flattened tokens under an interaction state, and under context variants alone.
  const states: string[] = [];
  const contexts: string[] = [];
  const kept: string[] = [];
  for (const row of holders) {
    const { token, kind } = recolored(row, base, target);
    if (kind === "kept") {
      kept.push(row.token);
      continue;
    }
    if (kind === "flattened")
      (variantParts(row.role.variants).some((part) => INTERACTION_VARIANTS.has(part))
        ? states
        : contexts
      ).push(row.token);
    written.set(row.token, token);
  }
  const statesNote =
    states.length === 0
      ? undefined
      : states.length === 1
        ? `In a state it showed another ${pick.role} color (${states[0]}); it shows the new one there too.`
        : `In its states it showed other ${pick.role} colors (${states.join(", ")}); they show the new one there too.`;
  const contextsNote =
    contexts.length === 0
      ? undefined
      : contexts.length === 1
        ? `Under another screen size or display mode it showed another ${pick.role} color (${contexts[0]}); it shows the new one there too.`
        : `Under other screen sizes or display modes it showed other ${pick.role} colors (${contexts.join(", ")}); they show the new one there too.`;
  const keptNote =
    kept.length === 0
      ? undefined
      : `Its other ${pick.role} ${kept.length === 1 ? "color" : "colors"} (${kept.join(", ")}) ${kept.length === 1 ? "is" : "are"} unchanged.`;
  const note =
    [statesNote, contextsNote, keptNote, textNote].filter((part) => part !== undefined).join(" ") ||
    undefined;
  if (atUse.length > 0) return ready(facts, change, note, { replace: written });
  const refused = borderless(read.tokens, pick.role);
  if (refused !== undefined) return refused;
  return ready(facts, change, note, {
    add:
      holders.length === 0
        ? [`${COLOR_UTILITY[pick.role]}-${target.value}`]
        : [...written.values()],
  });
}

/** A border color shows only where a class without variants gives the element a border. Undefined for another role, or when one does. */
function borderless(tokens: readonly ElementClass[], role: ColorRole): ClassEffectPlan | undefined {
  if (role !== "border") return undefined;
  const widths = tokens.filter((row) => classSetsBorderWidth(row.token));
  if (widths.length === 0) return unsupported("it has no border");
  if (widths.every((row) => classVariantsOf(row.token) !== ""))
    return unsupported(
      `it has a border only in some state or on what is inside it (${widths[0]!.token})`,
    );
  return undefined;
}

const stepsOf = (count: number, direction: SizeDirection): string =>
  `${count} ${count === 1 ? "step" : "steps"} ${direction}`;
/** The index `pick` moves `at` to on a scale of `length` steps: a count past the end lands on the end. */
const stepped = (at: number, length: number, pick: SizePick): number =>
  Math.min(
    length - 1,
    Math.max(0, pick.direction === "bigger" ? at + pick.steps : at - pick.steps),
  );
/** The axes an element-size utility sets: `h` and `block` the height, `w` and `inline` the width, `size` both. */
const axesOf = (utility: string): string => {
  const side = utility.replace(/^(?:min|max)-/u, "");
  return side === "size" ? "hw" : side === "h" || side === "block" ? "h" : "w";
};
/** A line height (`leading-none`, `md:leading-6`) that is not marked important, without its variants. */
const LINE_HEIGHT = /^leading-.*[^!]$/u;

/**
 * Text size: every font-size token that styles the element moves the same number of
 * steps along the font-size scale and keeps its state or breakpoint variants. A count past the end
 * of the scale lands on the end. A token at the use is replaced; a component's own is overridden
 * by one added at the use.
 *
 * The component's class merge drops a line height that precedes a font size of the same variants,
 * though in CSS the line-height class would still win. So the line height in effect under an added
 * size, the component's or the use's, is written again after it.
 */
function fontSizeEdit(
  facts: HostElementFactsV1,
  pick: SizePick,
  catalog: HostCatalogValuesV1,
): ClassEffectPlan {
  const read = elementClasses(facts, catalog);
  if (read.kind === "unsupported") return read;
  const { component } = read;
  const unread = unreadFor(read.tokens, "font-size");
  if (unread !== undefined)
    return unsupported(
      `its class ${unread.token} may set the text size in a way that cannot be read`,
    );
  const tokens = withRole(read.tokens, "font-size");
  const important = tokens.find((row) => row.role.important);
  if (important !== undefined)
    return unsupported(
      `its class ${important.token} is marked important, so another class may not override it`,
    );
  if (!tokens.some(plain)) {
    return unsupported(
      component.kind === "unread"
        ? component.detail
        : "no class sets its text size, so there is no size to step from",
    );
  }
  const scale: readonly string[] = TAILWIND_FONT_SIZES;
  const replace = new Map<string, string>();
  const add: string[] = [];
  const last: string[] = [];
  let moved = 0;
  for (const row of tokens) {
    const at = scale.indexOf(row.role.value);
    if (at === -1)
      return unsupported(`its text size ${row.token} is not one of the standard sizes`);
    const to = stepped(at, scale.length, pick);
    moved = Math.max(moved, Math.abs(to - at));
    if (to === at) continue;
    const token = `${row.role.variants}text-${scale[to]}${row.role.modifier === undefined ? "" : `/${row.role.modifier}`}`;
    if (row.source === "use") {
      replace.set(row.token, token);
      continue;
    }
    add.push(token);
    const height = read.tokens
      .slice(read.tokens.indexOf(row) + 1)
      .filter(
        (other) =>
          classVariantsOf(other.token) === row.role.variants &&
          LINE_HEIGHT.test(other.token.slice(row.role.variants.length)),
      )
      .at(-1);
    if (height !== undefined && !last.includes(height.token)) last.push(height.token);
  }
  const end = `the ${pick.direction === "bigger" ? "largest" : "smallest"} standard size`;
  if (moved === 0) return unsupported(`its text is already ${end} (${tokens.find(plain)!.token})`);
  if (add.length > 0 && component.kind === "read" && !component.entry.mergesCallerClassLast) {
    return unsupported(
      `${component.entry.component} does not let a class at the use override its own`,
    );
  }
  return ready(
    facts,
    `text size: ${stepsOf(moved, pick.direction)}${moved < pick.steps ? `, ${end}` : ""}`,
    undefined,
    { replace, add, last },
  );
}

/**
 * The element's own size, through its component's size variant only: a variant prop
 * whose every value carries an element-size class. Its scale is the values that size with the
 * default value's utility, ordered by that utility's number; a value that sizes with another
 * utility is not a step. A count past the end of the scale lands on the end. Padding, width and
 * height classes are not edited.
 */
function elementSizeEdit(
  facts: HostElementFactsV1,
  pick: SizePick,
  catalog: HostCatalogValuesV1,
): ClassEffectPlan {
  const read = elementClasses(facts, catalog);
  if (read.kind === "unsupported") return read;
  const { component } = read;
  if (component.kind === "none")
    return {
      ...unsupported(
        "it is a plain element with no size option; only its text size can be stepped",
      ),
      absent: true,
    };
  if (component.kind === "unread") return unsupported(component.detail);
  const { entry } = component;
  /** The one plain element-size token of a variant value's classes. */
  const sizeOf = (prop: string, value: string): ClassRoleV1 | undefined => {
    const sizes = withRole(
      tokensOf(entry.variants[prop]![value]!).map((token): ElementClass => ({
        token,
        source: "component",
        role: roleOf(token),
      })),
      "element-size",
    ).filter((row) => plain(row) && !row.role.important);
    return sizes.length === 1 ? sizes[0]!.role : undefined;
  };
  const props = Object.entries(entry.variants)
    .map(([prop, values]) => ({ prop, values: Object.keys(values) }))
    .filter(
      ({ prop, values }) =>
        values.length > 0 && values.every((value) => sizeOf(prop, value) !== undefined),
    )
    .map(({ prop }) => prop);
  if (props.length === 0)
    return { ...unsupported(`${entry.component} has no size option`), absent: true };
  if (props.length !== 1) return unsupported(`${entry.component} has more than one size option`);
  const prop = props[0]!;
  const current = component.values[prop];
  const fallback = entry.defaults[prop];
  // The use's value is a declared one; a default the table does not declare gives no scale.
  const utility =
    fallback !== undefined && Object.hasOwn(entry.variants[prop]!, fallback)
      ? sizeOf(prop, fallback)!.utility
      : undefined;
  const scale = Object.keys(entry.variants[prop]!)
    .flatMap((value) => {
      const size = sizeOf(prop, value)!;
      return size.utility === utility && /^\d+(?:\.\d+)?$/u.test(size.value)
        ? [{ value, size: Number(size.value) }]
        : [];
    })
    .sort((left, right) => left.size - right.size);
  if (utility === undefined || scale.some((step, index) => step.size === scale[index + 1]?.size)) {
    return unsupported(`the sizes of ${entry.component} cannot be put in order`);
  }
  const at = scale.findIndex((step) => step.value === current);
  if (at === -1)
    return unsupported(
      `its ${prop} ${JSON.stringify(current)} is not a step of the sizes of ${entry.component}`,
    );
  const to = stepped(at, scale.length, pick);
  const end = `the ${pick.direction === "bigger" ? "largest" : "smallest"} size of ${entry.component}`;
  if (to === at) return unsupported(`its ${prop} ${JSON.stringify(current)} is already ${end}`);
  // A size class at the use is merged after the variant's and would override it.
  const atUse = read.tokens.filter((row) => row.source === "use");
  const over =
    unreadFor(atUse, "element-size") ??
    withRole(atUse, "element-size").find((row) =>
      axesOf(row.role.utility)
        .split("")
        .some((axis) => axesOf(utility).includes(axis)),
    );
  if (over !== undefined)
    return unsupported(
      `its class ${over.token} sets its size at the use, which would override the size option`,
    );
  const moved = Math.abs(to - at);
  return ready(
    facts,
    `element size: ${stepsOf(moved, pick.direction)}${moved < pick.steps ? `, ${end}` : ""}`,
    undefined,
    { properties: { [prop]: scale[to]!.value } },
  );
}

/** Set size: the text's font size, or the element's own size through its component's size variant. */
export function planSizeEdit(
  facts: HostElementFactsV1,
  pick: SizePick,
  catalog: HostCatalogValuesV1,
): ClassEffectPlan {
  return pick.role === "text"
    ? fontSizeEdit(facts, pick, catalog)
    : elementSizeEdit(facts, pick, catalog);
}

// ── Hide and show ──────────────────────────────────────────────────────────────────────────────

/**
 * A display utility: Tailwind's display keywords, and an arbitrary `[display:…]`. A `hidden` class
 * hides the element only where no other display class wins over it.
 */
const DISPLAY =
  /^(?:block|inline|inline-block|flex|inline-flex|table|inline-table|table-(?:caption|cell|column|column-group|footer-group|header-group|row|row-group)|flow-root|grid|inline-grid|contents|list-item|hidden|\[display:.+\])$/u;

/**
 * Why a display class makes whether the element shows unreadable beside a written `hidden`: it
 * has variants (`md:flex`, `hover:block`), is marked important (`!flex`), or is an arbitrary value
 * the class merge does not compare. Hide reads a `hidden` with variants (`md:hidden`) as no
 * override: it only hides the element in more places. Undefined for a plain display class and any
 * other class.
 */
function displayOverride(token: string, hiding: boolean): string | undefined {
  const variants = classVariantsOf(token);
  const utility = token.slice(variants.length);
  const bare = utility.replace(/^!|!$/gu, "");
  if (!DISPLAY.test(bare) || (hiding && bare === "hidden" && bare === utility)) return undefined;
  if (variants !== "")
    return `its class ${token} sets how it displays under ${variants.slice(0, -1)}, so whether it shows there cannot be read from its source`;
  if (bare !== utility)
    return `its class ${token} sets how it displays and is marked important, so whether it shows cannot be read from its source`;
  return bare.startsWith("[")
    ? `its class ${token} sets how it displays in a way that cannot be read`
    : undefined;
}

/** What a hide or show writes to one property: the bare `hidden` attribute, a removal, or a whole `class`. */
type VisibilityWrite =
  | { readonly kind: "flag" }
  | { readonly kind: "removed" }
  | { readonly kind: "string"; readonly text: string };

/** What hide or show does on one element. */
export type VisibilityPlan =
  | { readonly kind: "unsupported"; readonly detail: string }
  /** `line` as a class effect's; `properties` is empty when the element already is as asked. */
  | {
      readonly kind: "ready";
      readonly line: string;
      readonly properties: Readonly<Record<string, VisibilityWrite>>;
    };

/**
 * What hide and show read of an element: its written `hidden`, the class written at the use, and
 * how the change is written (`attribute` on an HTML element, `class` on a catalog component that
 * merges the caller's class last). Unsupported when any of that cannot be read from its source, or
 * when a display class makes whether the element shows unreadable (`displayOverride`). Hide also
 * needs the class to reach everything the component renders (`callerClassOnRoot`).
 */
function visibilityOf(
  facts: HostElementFactsV1,
  hiding: boolean,
  catalog: HostCatalogValuesV1,
):
  | { readonly kind: "unsupported"; readonly detail: string }
  | {
      readonly kind: "read";
      readonly via: "attribute" | "class";
      readonly hidden: HostElementFactsV1["attributes"][number] | undefined;
      /** Every class that styles the element, the component's first; and the ones written at the use. */
      readonly tokens: readonly string[];
      readonly use: readonly string[];
    } {
  const { tag } = facts;
  if (tag.kind === "project")
    return unsupported(
      `it is the project's own component ${tag.component.name}; the classifier hides and shows only an HTML element, or a catalog component that applies a class given at its use`,
    );
  if (tag.kind === "unknown")
    return unsupported(
      `its tag ${tag.tag} is neither an HTML element nor a catalog component, so the classifier cannot hide or show it`,
    );
  const hidden = facts.attributes.find((attribute) => attribute.name === "hidden");
  if (hidden?.spreadAfter === true)
    return unsupported("a spread after its hidden may set it again");
  if (hidden !== undefined && (hidden.value === "expression" || hidden.value === "number")) {
    return unsupported(
      `its hidden is ${hidden.value === "expression" ? "computed" : "a number"}, so whether it is hidden cannot be read from its source`,
    );
  }
  const read = elementClasses(facts, catalog);
  if (read.kind === "unsupported") return read;
  const { component } = read;
  if (component.kind === "unread") return unsupported(component.detail);
  if (component.kind === "read" && !component.entry.mergesCallerClassLast) {
    return unsupported(
      `${component.entry.component} does not let a class at the use override its own, so a hidden class would not hide it`,
    );
  }
  if (hiding && component.kind === "read" && !component.entry.callerClassOnRoot) {
    return unsupported(
      `${component.entry.component} renders more than the part its class reaches, such as a backdrop or a wrapper, so a hidden class would hide only part of it`,
    );
  }
  for (const row of read.tokens) {
    const override = displayOverride(row.token, hiding);
    if (override !== undefined) return unsupported(override);
  }
  return {
    kind: "read",
    via: component.kind === "none" ? "attribute" : "class",
    hidden,
    tokens: read.tokens.map((row) => row.token),
    use: read.tokens.filter((row) => row.source === "use").map((row) => row.token),
  };
}

/** Written as hidden: the bare attribute, `hidden={true}` or a text value; `hidden={false}` is not. */
const hiddenAttribute = (
  attribute: HostElementFactsV1["attributes"][number] | undefined,
): boolean =>
  attribute !== undefined &&
  (attribute.value === "string" || (attribute.value === "boolean" && attribute.boolean));

/** A display class with no variants and not marked important: the only kind `visibilityOf` lets through. */
const plainDisplay = (token: string): boolean =>
  classVariantsOf(token) === "" && DISPLAY.test(token);

/**
 * Hide: an HTML element takes the bare `hidden` attribute, which the catalog stylesheet's
 * base rule hides over any display class; a catalog component that merges the caller's class
 * last takes `hidden` as the last display class of its class, where the merge lets it win.
 *
 * Already hidden, with nothing to write: an HTML element with a written `hidden` attribute (any
 * text value hides it too; `until-found` until a search finds it), or with class `hidden` and no
 * other display class, which could win over it in the stylesheet; a catalog component whose last
 * display class at the use is `hidden`.
 */
export function planHideEdit(
  facts: HostElementFactsV1,
  catalog: HostCatalogValuesV1,
): VisibilityPlan {
  const read = visibilityOf(facts, true, catalog);
  if (read.kind === "unsupported") return read;
  const already = (detail = ""): VisibilityPlan => ({
    kind: "ready",
    line: `hide (it is already hidden${detail})`,
    properties: {},
  });
  const displays = read.use.filter(plainDisplay);
  if (read.via === "class") {
    if (displays.at(-1) === "hidden") return already();
    return {
      kind: "ready",
      line: "hide (class hidden)",
      properties: {
        class: {
          kind: "string",
          text: [...read.use.filter((token) => token !== "hidden"), "hidden"].join(" "),
        },
      },
    };
  }
  if (read.hidden?.value === "string")
    return already(
      read.hidden.text === "until-found" ? ', until a search finds it: hidden="until-found"' : "",
    );
  if (
    (read.hidden?.value === "boolean" && read.hidden.boolean) ||
    (displays.length > 0 && displays.every((token) => token === "hidden"))
  )
    return already();
  return {
    kind: "ready",
    line: "hide (hidden attribute)",
    properties: { hidden: { kind: "flag" } },
  };
}

/** Classes that keep an element from being seen without hiding it: show does not remove them. */
const UNSEEN: ReadonlySet<string> = new Set(["invisible", "sr-only", "opacity-0"]);

/**
 * Show: removes what hides the element in its source, the `hidden` attribute of an HTML
 * element and a `hidden` class at the use. An element with neither is unsupported: what hides it,
 * if anything, is not in its source, so it is never said to be shown already. So is one that a
 * class keeps unseen in another way (`invisible`, `sr-only`, `opacity-0`).
 */
export function planShowEdit(
  facts: HostElementFactsV1,
  catalog: HostCatalogValuesV1,
): VisibilityPlan {
  const read = visibilityOf(facts, false, catalog);
  if (read.kind === "unsupported") return read;
  if (read.via === "class" && hiddenAttribute(read.hidden))
    return unsupported(
      "it also has a hidden property, which the classifier does not change on a component",
    );
  const unseen = read.tokens.find((token) => UNSEEN.has(token));
  if (unseen !== undefined)
    return unsupported(
      `its class ${unseen} also keeps it from being seen, and show removes only what hides it`,
    );
  const attribute = read.via === "attribute" && hiddenAttribute(read.hidden);
  const classed = read.use.includes("hidden");
  if (!attribute && !classed)
    return unsupported(
      "nothing written in its source hides it (no hidden attribute or hidden class), so the classifier cannot tell what hides it",
    );
  const rest = read.use.filter((token) => token !== "hidden");
  const properties: Record<string, VisibilityWrite> = {
    ...(attribute ? { hidden: { kind: "removed" } } : {}),
    ...(classed
      ? {
          class: rest.length === 0 ? { kind: "removed" } : { kind: "string", text: rest.join(" ") },
        }
      : {}),
  };
  return {
    kind: "ready",
    line: `show (removes ${[...(attribute ? ["the hidden attribute"] : []), ...(classed ? ["class hidden"] : [])].join(" and ")})`,
    properties,
  };
}
