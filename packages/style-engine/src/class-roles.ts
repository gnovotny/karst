/**
 * What one class token styles: a background, text or border colour, a font size, or the element's
 * width and height. One table of the pinned Tailwind 4.3.2 utilities serves KST_OFF_TOKEN_COLOR and the colour
 * and size edits of an existing element. A token has one of three answers: the role it sets, the
 * roles it may set when its value cannot be read, or none. This module imports nothing.
 */

/** The pinned Tailwind 4.3.2 default palette (`tailwindcss/theme.css`). */
export const TAILWIND_PALETTE_NAMES = Object.freeze([
  "amber",
  "blue",
  "cyan",
  "emerald",
  "fuchsia",
  "gray",
  "green",
  "indigo",
  "lime",
  "mauve",
  "mist",
  "neutral",
  "olive",
  "orange",
  "pink",
  "purple",
  "red",
  "rose",
  "sky",
  "slate",
  "stone",
  "taupe",
  "teal",
  "violet",
  "yellow",
  "zinc",
] as const);
/** The steps of every palette hue, lightest first. */
export const TAILWIND_PALETTE_STEPS = Object.freeze([
  "50",
  "100",
  "200",
  "300",
  "400",
  "500",
  "600",
  "700",
  "800",
  "900",
  "950",
] as const);
/** The default font sizes (`--text-*`), smallest first. */
export const TAILWIND_FONT_SIZES = Object.freeze([
  "xs",
  "sm",
  "base",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
  "8xl",
  "9xl",
] as const);

export type ClassRole =
  | "background-color"
  | "text-color"
  | "border-color"
  | "font-size"
  | "element-size";

export type ClassColorV1 =
  /** A default palette step: `red-500`. */
  | { readonly kind: "palette"; readonly hue: string; readonly step: string }
  /** An arbitrary color literal: `[#123456]`, `[color:rgb(1_2_3)]`. */
  | { readonly kind: "literal" }
  /** `black`, `white`, `transparent`, `current` or `inherit`. */
  | { readonly kind: "keyword"; readonly name: string }
  /** A variable read: `[var(--brand)]`, `(--brand)`. */
  | { readonly kind: "variable" }
  /** Any other arbitrary value whose type hint makes it the color: `[color:red]`. */
  | { readonly kind: "other" }
  /**
   * Any other name: `primary`, `muted-foreground`, `brand-500`. It is a color only when the theme
   * defines `--color-<name>`; the caller holds the theme.
   */
  | { readonly kind: "token"; readonly name: string };

export interface ClassRoleV1 {
  readonly role: ClassRole;
  /** The variants as written, colons kept (`hover:`, `md:dark:hover:`); empty for a plain token. */
  readonly variants: string;
  /** The utility without its value: `bg`, `text`, `border-x`, `h`, `min-w`, `size`, `inline`. */
  readonly utility: string;
  /** The value: `primary`, `red-500`, `lg`, `10`, `[14px]`. */
  readonly value: string;
  /** The part after `/`: a color's opacity, a font size's line height, a fraction's denominator. */
  readonly modifier?: string;
  readonly important: boolean;
  /** Present on the three color roles. */
  readonly color?: ClassColorV1;
  readonly unread?: undefined;
}

/**
 * A token whose value cannot be read: an arbitrary value without a deciding type hint (`bg-[red]`,
 * `text-[clamp(1rem,2vw,2rem)]`), an arbitrary property (`[color:red]`, `[font-size:20px]`), or a
 * utility that sets a size among other things (`container`). It may set any of the roles named and
 * sets no other role.
 */
export interface ClassUnreadV1 {
  /** The roles the token may set, at least one. */
  readonly unread: readonly ClassRole[];
  readonly variants: string;
  readonly modifier?: string;
  readonly important: boolean;
  readonly role?: undefined;
}

const PALETTE_STEP = new RegExp(
  `^(${TAILWIND_PALETTE_NAMES.join("|")})-(${TAILWIND_PALETTE_STEPS.join("|")})$`,
  "u",
);
const ARBITRARY_COLOR =
  /^\[(?:color:)?(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()\]]*\))\]$/u;
const VARIABLE = /^(?:\[(?:color:)?var\(.+\)\]|\((?:color:)?--[\w-]+\))$/u;
const KEYWORD = new Set(["black", "white", "transparent", "current", "inherit"]);
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const FONT_SIZES: ReadonlySet<string> = new Set(TAILWIND_FONT_SIZES);
/** The type hint of an arbitrary value: `length` in `[length:var(--size)]`, `color` in `(color:--brand)`. */
const HINT = /^[[(]([a-z-]+):/u;
/** The hints that send an arbitrary value to another property than the color. Any other hint is the color. */
const NOT_COLOR_HINT = {
  "background-color": new Set([
    "image",
    "url",
    "position",
    "percentage",
    "bg-size",
    "size",
    "length",
  ]),
  "text-color": new Set(["size", "length", "percentage", "absolute-size", "relative-size"]),
  "border-color": new Set(["line-width", "length"]),
} as const;
/** A bare length or percentage: a font size on `text-`, a position on `bg-`, a width on `border-`. */
const ARBITRARY_LENGTH = /^\[[+-]?(?:\d+\.?\d*|\.\d+)(?:[a-z]+|%)\]$/u;
const ARBITRARY_IMAGE =
  /^\[(?:url|image|image-set|cross-fade|element|(?:repeating-)?(?:linear|radial|conic)-gradient)\(/u;
/** A gradient, with any angle, direction or arbitrary value: `bg-linear-to-r`, `-bg-conic-30`, `bg-radial-[at_50%_75%]`, and the older `bg-gradient-to-r`. */
const GRADIENT = /^-?bg-(?:linear|radial|conic|gradient)(?:-.+)?$/u;
/** The hints that make an arbitrary value of `bg-` its image. */
const IMAGE_HINT = new Set(["image", "url"]);
/** Every utility that takes a color, longest prefix first; a border side is part of the utility. */
const COLOR_UTILITY =
  /^(text-shadow|inset-shadow|drop-shadow|inset-ring|ring-offset|border-(?:bs|be|[xytrblse])|bg|text|border|outline|ring|shadow|from|via|to|fill|stroke|decoration|caret|accent|divide|placeholder)-(.+)$/u;
/** A border width on every side or one: `border`, `border-x`, `border-t-4`, `border-[3px]`. */
const BORDER_WIDTH = /^border(?:-(?:bs|be|[xytrblse]))?(?:-(.+))?$/u;
/** The hints that make an arbitrary value of `border-` its width. */
const BORDER_WIDTH_HINT = new Set(["length", "line-width"]);
/** Width and height, physical or logical. */
const ELEMENT_SIZE = /^((?:min-|max-)?(?:[wh]|inline|block)|size)-(.+)$/u;
/** The displays that share the `inline-` prefix with the logical width. */
const INLINE_DISPLAY = /^inline-(?:block|flex|grid|table)$/u;
/** Utilities that set a width or height among other properties. */
const UNREAD_SIZE = new Set(["container", "sr-only", "not-sr-only"]);
const EVERY_ROLE = [
  "background-color",
  "text-color",
  "border-color",
  "font-size",
  "element-size",
] as const;
/** The roles an arbitrary property (`[color:red]`) may set, by property name. */
const PROPERTY_ROLES: readonly (readonly [RegExp, readonly ClassRole[]])[] = [
  [/^color$/u, ["text-color"]],
  [/^background(?:-color)?$/u, ["background-color"]],
  [
    /^border(?:-(?:top|right|bottom|left|(?:inline|block)(?:-(?:start|end))?))?(?:-color)?$/u,
    ["border-color"],
  ],
  [/^font(?:-size)?$/u, ["font-size"]],
  [/^(?:min-|max-)?(?:width|height|inline-size|block-size)$/u, ["element-size"]],
  [/^all$/u, EVERY_ROLE],
];
/** The values of a role utility that are not colors, so that any other name is a theme token. */
const OTHER_VALUE = {
  "background-color":
    /^(?:auto|cover|contain|fixed|local|scroll|none|center|repeat|no-repeat|(?:top|bottom|left|right)(?:-(?:top|bottom|left|right))?|repeat-(?:x|y|round|space)|(?:clip|origin|blend|size|position)-.+|(?:linear|radial|conic|gradient)(?:-.+)?)$/u,
  "text-color":
    /^(?:left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$/u,
  "border-color":
    /^(?:\d+|[xytrblse]|bs|be|solid|dashed|dotted|double|hidden|none|collapse|separate|spacing(?:-.+)?)$/u,
} as const;

interface ClassToken {
  readonly variants: string;
  readonly utility: string;
  readonly modifier?: string;
  readonly important: boolean;
}

/** Variants, the important flag and the modifier split from the utility. */
function tokenOf(candidate: string): ClassToken {
  let depth = 0;
  let start = 0;
  let slash = -1;
  for (let index = 0; index < candidate.length; index += 1) {
    const char = candidate[index];
    if (char === "[" || char === "(") depth += 1;
    else if (char === "]" || char === ")") depth -= 1;
    else if (depth === 0 && char === ":") {
      start = index + 1;
      slash = -1;
    } else if (depth === 0 && char === "/") slash = index;
  }
  const lead = candidate[start] === "!" ? start + 1 : start;
  const end = candidate.endsWith("!") ? candidate.length - 1 : candidate.length;
  return {
    variants: candidate.slice(0, start),
    utility: candidate.slice(lead, slash === -1 ? end : slash),
    ...(slash === -1 ? {} : { modifier: candidate.slice(slash + 1, end) }),
    important: lead !== start || end !== candidate.length,
  };
}

/** A value that is a color whatever the theme defines. */
function fixedColorOf(value: string): ClassColorV1 | undefined {
  const step = PALETTE_STEP.exec(value);
  if (step !== null) return { kind: "palette", hue: step[1]!, step: step[2]! };
  if (ARBITRARY_COLOR.test(value)) return { kind: "literal" };
  return KEYWORD.has(value) ? { kind: "keyword", name: value } : undefined;
}

/**
 * The palette step, color literal or keyword a color utility sets (`ring-rose-500`,
 * `hover:bg-[#123456]`, `fill-current`), on any utility that takes a color.
 */
export function classColorOf(candidate: string): ClassColorV1 | undefined {
  const value = COLOR_UTILITY.exec(tokenOf(candidate).utility)?.[2];
  return value === undefined ? undefined : fixedColorOf(value);
}

/**
 * The role of one class token, the roles it may set when its value cannot be read, or undefined
 * when it sets none of the five. Font size and text color share `text-` and are told apart by
 * value: `text-lg` is a size, `text-primary` a color. An arbitrary value follows the pinned
 * compiler: a type hint decides the property, a bare length is never a color, and any other value
 * without a hint is unread.
 */
export function classRoleOf(candidate: string): ClassRoleV1 | ClassUnreadV1 | undefined {
  const { utility: core, ...token } = tokenOf(candidate);
  const property = /^\[([a-z-]+):.+\]$/u.exec(core)?.[1];
  if (property !== undefined) {
    const unread = PROPERTY_ROLES.find(([name]) => name.test(property))?.[1];
    return unread === undefined ? undefined : { unread, ...token };
  }
  if (UNREAD_SIZE.has(core)) return { unread: ["element-size"], ...token };
  const size = INLINE_DISPLAY.test(core) ? null : ELEMENT_SIZE.exec(core);
  if (size !== null) return { role: "element-size", utility: size[1]!, value: size[2]!, ...token };
  const [, utility, value] = COLOR_UTILITY.exec(core) ?? [];
  if (utility === undefined || value === undefined) return undefined;
  const role =
    utility === "bg"
      ? "background-color"
      : utility === "text"
        ? "text-color"
        : utility.startsWith("border")
          ? "border-color"
          : undefined;
  if (role === undefined) return undefined;
  const fontSize =
    role === "text-color" ? ({ role: "font-size", utility, value, ...token } as const) : undefined;
  if (!value.startsWith("[") && !value.startsWith("(")) {
    if (fontSize !== undefined && FONT_SIZES.has(value)) return fontSize;
    const color =
      fixedColorOf(value) ??
      (NAME.test(value) && !OTHER_VALUE[role].test(value)
        ? ({ kind: "token", name: value } as const)
        : undefined);
    return color === undefined ? undefined : { role, utility, value, ...token, color };
  }
  const hint = HINT.exec(value)?.[1];
  const notColor =
    hint === undefined
      ? ARBITRARY_LENGTH.test(value) || (role === "background-color" && ARBITRARY_IMAGE.test(value))
      : NOT_COLOR_HINT[role].has(hint);
  if (notColor) return fontSize;
  const color =
    fixedColorOf(value) ??
    (VARIABLE.test(value) ? ({ kind: "variable" } as const) : undefined) ??
    (hint === undefined ? undefined : ({ kind: "other" } as const));
  if (color !== undefined) return { role, utility, value, ...token, color };
  return { unread: fontSize === undefined ? [role] : [role, "font-size"], ...token };
}

/** A class's variants as written, colons kept (`md:hover:`); empty for a plain class. */
export function classVariantsOf(candidate: string): string {
  return tokenOf(candidate).variants;
}

/**
 * `classes` taken one utility at a time (`bg-…`, `text-…`, `border-…`, by each utility's first
 * class, variants ignored), each utility's classes in their given order, so that any prefix of the
 * result names every utility it can.
 */
export function interleaveByUtilityV1(classes: readonly string[]): string[] {
  const groups = new Map<string, string[]>();
  for (const name of classes) {
    const key = /^!?([^-]*)/u.exec(name.slice(classVariantsOf(name).length))![1]!;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(name);
  }
  const out: string[] = [];
  for (let turn = 0; out.length < classes.length; turn += 1)
    for (const group of groups.values()) if (turn < group.length) out.push(group[turn]!);
  return out;
}

/**
 * Whether a class gives its own element a border width other than zero, under whatever variants
 * it carries: `border`, `border-2`, `md:border-x`, `border-t-4`, `border-[3px]`,
 * `border-(length:--w)`. A border color shows only where one does. `border-0`, a border style and
 * a border color are not one, and neither is an arbitrary value the module cannot read.
 */
export function classSetsBorderWidth(candidate: string): boolean {
  const width = BORDER_WIDTH.exec(tokenOf(candidate).utility);
  if (width === null) return false;
  const value = width[1];
  if (value === undefined) return true;
  if (/^\d+$/u.test(value)) return Number(value) !== 0;
  const hint = HINT.exec(value)?.[1];
  return hint === undefined ? ARBITRARY_LENGTH.test(value) : BORDER_WIDTH_HINT.has(hint);
}

/**
 * Whether a class gives its own element a background image, under whatever variants it carries:
 * a gradient (`bg-linear-to-r`, `md:bg-conic-180`), an arbitrary image (`bg-[url(/a.png)]`,
 * `bg-[linear-gradient(red,blue)]`, `bg-(image:--x)`) or the arbitrary property
 * (`[background-image:url(/a.png)]`). The image paints over the element's background color.
 * `bg-none` sets none.
 */
export function classSetsBackgroundImage(candidate: string): boolean {
  const { utility } = tokenOf(candidate);
  if (GRADIENT.test(utility) || /^\[background-image:.+\]$/u.test(utility)) return true;
  const value = /^bg-([[(].+)$/u.exec(utility)?.[1];
  if (value === undefined) return false;
  const hint = HINT.exec(value)?.[1];
  return hint === undefined ? ARBITRARY_IMAGE.test(value) : IMAGE_HINT.has(hint);
}
