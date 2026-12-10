import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { __unstable__loadDesignSystem } from "tailwindcss";
import {
  classColorOf,
  classRoleOf,
  classSetsBackgroundImage,
  classSetsBorderWidth,
  TAILWIND_FONT_SIZES,
  TAILWIND_PALETTE_NAMES,
  TAILWIND_PALETTE_STEPS,
  type ClassRole,
} from "../src/class-roles";

const theme = readFileSync(createRequire(import.meta.url).resolve("tailwindcss/theme.css"), "utf8");
/** The pinned compiler over the default theme and an app's own colors, three of them named like other utilities. */
const compiler = __unstable__loadDesignSystem(
  `${theme}\n@theme { --color-primary: #111; --color-muted-foreground: #777; --color-shadow: #222; --color-px: #333; --color-opacity-50: #444; }\n@tailwind utilities;`,
);
const SETS: Readonly<Record<ClassRole, RegExp>> = {
  "background-color": /(?:^|[\s{;])background(?:-color)?:/u,
  "text-color": /(?:^|[\s{;])color:/u,
  "border-color":
    /(?:^|[\s{;])border(?:-(?:top|right|bottom|left|(?:inline|block)(?:-(?:start|end))?))?(?:-color)?:/u,
  "font-size": /(?:^|[\s{;])font(?:-size)?:/u,
  "element-size": /(?:^|[\s{;])(?:min-|max-)?(?:width|height|inline-size|block-size):/u,
};
const ROLES = Object.keys(SETS) as ClassRole[];
/** The declarations a class sets on its own element; rules for children and pseudo-elements do not count. */
const ownCss = (css: string): string => css.replace(/(?<=^|[{};])[^{};]*&[^{};]*\{[^{}]*\}/gu, "");
/** The roles whose property the class sets on its own element. */
const rolesSetBy = (css: string): ClassRole[] =>
  ROLES.filter((role) => SETS[role].test(ownCss(css)));
/** A border width other than zero on the class's own element, on every side or one. */
const BORDER_WIDTH =
  /(?:^|[\s{;])border(?:-(?:top|right|bottom|left|(?:inline|block)(?:-(?:start|end))?))?-width:\s*(?!\s|0(?:px)?\s*[;}])/u;
/** A background image other than none on the class's own element. */
const BACKGROUND_IMAGE = /(?:^|[\s{;])background-image:\s*(?!\s|none\s*[;}])/u;
/** The module's answer as the roles the class may set. */
const rolesReadFrom = (candidate: string): readonly ClassRole[] => {
  const read = classRoleOf(candidate);
  return read === undefined ? [] : read.role !== undefined ? [read.role] : read.unread;
};

/** Arbitrary values and properties: the one role, the roles an unread value may set, or none. */
const ARBITRARY: readonly (readonly [string, ClassRole | readonly ClassRole[] | undefined])[] = [
  ["bg-[#123456]", "background-color"],
  ["bg-[color:red]", "background-color"],
  ["bg-[color:red]/50", "background-color"],
  ["bg-[foo:bar]", "background-color"],
  ["bg-(--brand)", "background-color"],
  ["bg-[var(--brand)]", "background-color"],
  ["bg-[red]", ["background-color"]],
  ["bg-[rebeccapurple]", ["background-color"]],
  ["bg-[color-mix(in_oklab,red,blue)]", ["background-color"]],
  ["hover:bg-[red]/50", ["background-color"]],
  ["bg-[center_top]", ["background-color"]],
  ["bg-[url(/a.png)]", undefined],
  ["bg-[linear-gradient(red,blue)]", undefined],
  ["bg-[10px]", undefined],
  ["bg-[50%]", undefined],
  ["bg-[length:10px]", undefined],
  ["bg-[position:10px]", undefined],
  ["bg-[image:var(--x)]", undefined],
  ["bg-(image:--x)", undefined],
  ["text-[#fff]", "text-color"],
  ["text-[color:red]", "text-color"],
  ["text-[foo:bar]", "text-color"],
  ["text-(color:--x)", "text-color"],
  ["text-[var(--x)]", "text-color"],
  ["text-[14px]", "font-size"],
  ["text-[50%]", "font-size"],
  ["text-[20px]/[30px]", "font-size"],
  ["text-[length:var(--size)]", "font-size"],
  ["text-[size:10px]", "font-size"],
  ["text-(length:--x)", "font-size"],
  ["text-[red]", ["text-color", "font-size"]],
  ["text-[clamp(1rem,2vw,2rem)]", ["text-color", "font-size"]],
  ["text-[calc(1rem+2px)]", ["text-color", "font-size"]],
  ["text-[large]", ["text-color", "font-size"]],
  ["border-[#123456]", "border-color"],
  ["border-[color:red]", "border-color"],
  ["border-(--x)", "border-color"],
  ["border-[red]", ["border-color"]],
  ["border-x-[red]", ["border-color"]],
  ["border-[thin]", ["border-color"]],
  ["border-[3px]", undefined],
  ["border-[length:var(--w)]", undefined],
  ["border-(length:--x)", undefined],
  ["border-[line-width:var(--w)]", undefined],
  ["w-[x]", "element-size"],
  ["min-h-[80px]", "element-size"],
  ["size-(--x)", "element-size"],
  ["inline-[10px]", "element-size"],
  ["[color:red]", ["text-color"]],
  ["[background:red]", ["background-color"]],
  ["[background-color:red]", ["background-color"]],
  ["[border:1px_solid_red]", ["border-color"]],
  ["[border-color:red]", ["border-color"]],
  ["[border-top-color:red]", ["border-color"]],
  ["[border-inline-start:1px_solid_red]", ["border-color"]],
  ["[font:inherit]", ["font-size"]],
  ["[font-size:20px]", ["font-size"]],
  ["[width:10px]", ["element-size"]],
  ["[max-height:10px]", ["element-size"]],
  ["[inline-size:10px]", ["element-size"]],
  ["[all:unset]", ROLES],
  ["[border-width:2px]", undefined],
  ["[font-weight:600]", undefined],
  ["[--x:1]", undefined],
  ["[mask-type:luminance]", undefined],
];

describe("class roles", () => {
  test("the palette, its steps and the font sizes are the pinned Tailwind defaults", () => {
    const steps = [...theme.matchAll(/--color-([a-z]+)-(\d+):/gu)];
    expect([...new Set(steps.map((match) => match[1]!))].sort()).toEqual([
      ...TAILWIND_PALETTE_NAMES,
    ]);
    expect(
      [...new Set(steps.map((match) => match[2]!))].sort(
        (left, right) => Number(left) - Number(right),
      ),
    ).toEqual([...TAILWIND_PALETTE_STEPS]);
    const sizes = [...theme.matchAll(/--text-([a-z0-9]+): ([\d.]+)rem/gu)].sort(
      (left, right) => Number(left[2]) - Number(right[2]),
    );
    expect(sizes.map((match) => match[1]!)).toEqual([...TAILWIND_FONT_SIZES]);
  });

  test("theme tokens and palette steps take a color role with their variants and modifier", () => {
    expect(classRoleOf("bg-primary")).toEqual({
      role: "background-color",
      variants: "",
      utility: "bg",
      value: "primary",
      important: false,
      color: { kind: "token", name: "primary" },
    });
    expect(classRoleOf("hover:bg-primary/90")).toEqual({
      role: "background-color",
      variants: "hover:",
      utility: "bg",
      value: "primary",
      modifier: "90",
      important: false,
      color: { kind: "token", name: "primary" },
    });
    expect(classRoleOf("md:dark:hover:text-sky-300/80")).toMatchObject({
      role: "text-color",
      variants: "md:dark:hover:",
      modifier: "80",
      color: { kind: "palette", hue: "sky", step: "300" },
    });
    expect(classRoleOf("[&>svg]:text-destructive")).toMatchObject({
      role: "text-color",
      variants: "[&>svg]:",
      color: { kind: "token", name: "destructive" },
    });
    expect(classRoleOf("border-input")).toMatchObject({
      role: "border-color",
      utility: "border",
      color: { kind: "token", name: "input" },
    });
    expect(classRoleOf("border-x-stone-200!")).toMatchObject({
      role: "border-color",
      utility: "border-x",
      value: "stone-200",
      important: true,
    });
    expect(classRoleOf("!bg-white")).toMatchObject({
      role: "background-color",
      important: true,
      color: { kind: "keyword", name: "white" },
    });
    expect(classRoleOf("bg-[#123456]")).toMatchObject({
      role: "background-color",
      value: "[#123456]",
      color: { kind: "literal" },
    });
    expect(classRoleOf("text-(--brand)")).toMatchObject({
      role: "text-color",
      color: { kind: "variable" },
    });
  });

  test("a font size and a text color are told apart by value", () => {
    expect(classRoleOf("text-lg")).toEqual({
      role: "font-size",
      variants: "",
      utility: "text",
      value: "lg",
      important: false,
    });
    expect(classRoleOf("sm:text-2xl/8")).toMatchObject({
      role: "font-size",
      variants: "sm:",
      value: "2xl",
      modifier: "8",
    });
    expect(classRoleOf("text-[14px]")).toMatchObject({ role: "font-size", value: "[14px]" });
    expect(classRoleOf("text-[length:var(--size)]")).toMatchObject({ role: "font-size" });
    for (const color of [
      "text-primary",
      "text-red-500",
      "text-black",
      "text-[#fff]",
      "text-muted-foreground",
    ])
      expect(classRoleOf(color)?.role, color).toBe("text-color");
  });

  test("width and height utilities are the element's size", () => {
    expect(classRoleOf("h-10")).toEqual({
      role: "element-size",
      variants: "",
      utility: "h",
      value: "10",
      important: false,
    });
    expect(classRoleOf("w-3/4")).toMatchObject({
      role: "element-size",
      utility: "w",
      value: "3",
      modifier: "4",
    });
    expect(classRoleOf("[&_svg]:size-4")).toMatchObject({
      role: "element-size",
      variants: "[&_svg]:",
      utility: "size",
    });
    expect(classRoleOf("min-h-[80px]")).toMatchObject({
      role: "element-size",
      utility: "min-h",
      value: "[80px]",
    });
    expect(classRoleOf("max-inline-4")).toMatchObject({
      role: "element-size",
      utility: "max-inline",
      value: "4",
    });
    expect(classRoleOf("block-10")).toMatchObject({
      role: "element-size",
      utility: "block",
      value: "10",
    });
    for (const display of [
      "inline-flex",
      "inline-block",
      "inline-grid",
      "inline-table",
      "inline",
      "block",
    ])
      expect(classRoleOf(display), display).toBeUndefined();
  });

  test("a token whose value cannot be read names the roles it may set", () => {
    for (const [candidate, expected] of ARBITRARY) {
      const read = classRoleOf(candidate);
      if (expected === undefined) expect(read, candidate).toBeUndefined();
      else if (typeof expected === "string") expect(read?.role, candidate).toBe(expected);
      else expect(read?.unread, candidate).toEqual(expected);
    }
    expect(classRoleOf("md:hover:!text-[red]/50")).toEqual({
      unread: ["text-color", "font-size"],
      variants: "md:hover:",
      modifier: "50",
      important: true,
    });
    expect(classRoleOf("text-[color:red]")).toMatchObject({
      role: "text-color",
      value: "[color:red]",
      color: { kind: "other" },
    });
    expect(classRoleOf("text-[color:rgb(1_2_3)]")).toMatchObject({ color: { kind: "literal" } });
    expect(classRoleOf("text-[color:var(--x)]")).toMatchObject({ color: { kind: "variable" } });
    for (const utility of ["container", "sr-only", "not-sr-only"])
      expect(classRoleOf(`md:${utility}`), utility).toEqual({
        unread: ["element-size"],
        variants: "md:",
        important: false,
      });
    // KST_OFF_TOKEN_COLOR reads only a palette step, a color literal or a keyword; an unread value is none of them.
    for (const candidate of [
      "bg-[red]",
      "text-[color:red]",
      "bg-[color-mix(in_oklab,red,blue)]",
      "[color:#123456]",
    ])
      expect(classColorOf(candidate), candidate).toBeUndefined();
  });

  test("other values of the same utilities and other utilities have no role, and a border width is told from them", () => {
    for (const [candidate, width] of [
      ["border", true],
      ["border-2", true],
      ["md:hover:border-x", true],
      ["border-t-4!", true],
      ["border-be", true],
      ["border-[3px]", true],
      ["border-[length:var(--w)]", true],
      ["border-(length:--x)", true],
      ["border-[line-width:var(--w)]", true],
      ["border-0", false],
      ["border-x-0", false],
      ["border-dashed", false],
      ["border-red-500", false],
      ["border-b-primary", false],
      ["border-black", false],
      ["border-collapse", false],
      ["border-spacing-2", false],
      ["border-[thin]", false],
      ["border-[#123456]", false],
      ["divide-x", false],
      ["outline", false],
    ] as const)
      expect(classSetsBorderWidth(candidate), candidate).toBe(width);
    for (const candidate of [
      "text-center",
      "text-nowrap",
      "text-shadow-red-500",
      "bg-cover",
      "bg-linear-to-r",
      "bg-[url(/a.png)]",
      "border",
      "border-2",
      "border-b",
      "border-x-2",
      "border-dashed",
      "border-[3px]",
      "p-4",
      "px-3",
      "font-medium",
      "ring-ring",
      "outline-red-400",
      "rounded-md",
      "leading-none",
      "inline-flex",
    ])
      expect(classRoleOf(candidate), candidate).toBeUndefined();
    // A color on a utility without a role is still a color.
    expect(classColorOf("ring-rose-500")).toEqual({ kind: "palette", hue: "rose", step: "500" });
    expect(classColorOf("ring-ring")).toBeUndefined();
  });

  test("every class of the pinned Tailwind class list sets what its role names, and no other role", async () => {
    const design = await compiler;
    const wrong: string[] = [];
    const roles = new Set<string>();
    const widths: string[] = [];
    const images: string[] = [];
    const names = design.getClassList().map(([name]) => name);
    // The list holds the theme's own tokens beside the palette.
    expect(names).toEqual(
      expect.arrayContaining([
        "bg-primary",
        "text-muted-foreground",
        "border-red-500",
        "text-lg",
        "inline-4",
        "container",
      ]),
    );
    for (const name of names) {
      const css = design.candidatesToCss([name])[0];
      if (css == null) continue;
      const set = rolesSetBy(css);
      const read = rolesReadFrom(name);
      const role = classRoleOf(name)?.role;
      if (role !== undefined) roles.add(role);
      if (role !== undefined && !set.includes(role)) wrong.push(`${name} is not ${role}`);
      if (read.length > 0 && set.length === 0)
        wrong.push(`${name} sets none of ${read.join(", ")}`);
      for (const unnamed of set.filter((entry) => !read.includes(entry)))
        wrong.push(`${name} sets ${unnamed}`);
      if (classSetsBorderWidth(name) !== BORDER_WIDTH.test(ownCss(css)))
        wrong.push(`${name} ${classSetsBorderWidth(name) ? "sets no" : "sets a"} border width`);
      if (classSetsBorderWidth(name)) widths.push(name);
      if (classSetsBackgroundImage(name) !== BACKGROUND_IMAGE.test(ownCss(css)))
        wrong.push(
          `${name} ${classSetsBackgroundImage(name) ? "sets no" : "sets a"} background image`,
        );
      if (classSetsBackgroundImage(name)) images.push(name);
    }
    expect(wrong).toEqual([]);
    expect([...roles].sort()).toEqual([...ROLES].sort());
    expect(widths).toEqual(
      expect.arrayContaining([
        "border",
        "border-2",
        "border-x",
        "border-t-4",
        "border-s",
        "border-bs-2",
      ]),
    );
    expect(images).toEqual(
      expect.arrayContaining([
        "bg-linear-to-r",
        "bg-linear-30",
        "bg-radial",
        "bg-conic",
        "-bg-conic-30",
      ]),
    );
  });

  test("the pinned compiler writes an arbitrary value to no role the module leaves unnamed", async () => {
    const design = await compiler;
    const wrong: string[] = [];
    for (const [candidate] of ARBITRARY) {
      const css = design.candidatesToCss([candidate])[0];
      if (css == null) {
        wrong.push(`${candidate} is rejected`);
        continue;
      }
      const set = rolesSetBy(css);
      const read = rolesReadFrom(candidate);
      const role = classRoleOf(candidate)?.role;
      if (role !== undefined && !set.includes(role)) wrong.push(`${candidate} is not ${role}`);
      for (const unnamed of set.filter((entry) => !read.includes(entry)))
        wrong.push(`${candidate} sets ${unnamed}`);
      if (classSetsBorderWidth(candidate) && !BORDER_WIDTH.test(ownCss(css)))
        wrong.push(`${candidate} sets no border width`);
    }
    // A background image: the compiler writes one exactly where the module says so, with variants, a modifier and arbitrary values.
    for (const [candidate, image] of [
      ["bg-linear-to-r", true],
      ["md:hover:bg-linear-to-r/oklch", true],
      ["bg-gradient-to-r", true],
      ["bg-radial-[at_50%_75%]", true],
      ["bg-conic-180", true],
      ["bg-linear-[25deg,red_5%,yellow_60%]", true],
      ["bg-[url(/a.png)]", true],
      ["bg-[linear-gradient(red,blue)]", true],
      ["bg-[image-set(url(a.png)_1x)]", true],
      ["bg-[image:var(--x)]", true],
      ["bg-(image:--x)", true],
      ["[background-image:url(/a.png)]", true],
      ["bg-none", false],
      ["bg-cover", false],
      ["bg-[length:10px]", false],
      ["bg-[center_top]", false],
      ["bg-(--x)", false],
      ["bg-red-500", false],
      ["from-blue-500", false],
      ["to-green-500", false],
      ["bg-[#123456]", false],
    ] as const) {
      const css = design.candidatesToCss([candidate])[0];
      if (css == null) {
        wrong.push(`${candidate} is rejected`);
        continue;
      }
      if (
        classSetsBackgroundImage(candidate) !== image ||
        BACKGROUND_IMAGE.test(ownCss(css)) !== image
      )
        wrong.push(`${candidate} ${image ? "sets a" : "sets no"} background image`);
    }
    expect(wrong).toEqual([]);
  });

  test("a token name is a color exactly when the theme defines it", async () => {
    const design = await compiler;
    // None of these is another utility: the compiler writes the color once the theme names it.
    for (const [candidate, role] of [
      ["text-shadow", "text-color"],
      ["border-px", "border-color"],
      ["bg-opacity-50", "background-color"],
    ] as const) {
      expect(classRoleOf(candidate), candidate).toMatchObject({ role, color: { kind: "token" } });
      expect(rolesSetBy(design.candidatesToCss([candidate])[0]!), candidate).toEqual([role]);
    }
    // The module holds no theme, so it reads a name the theme lacks the same way; the compiler rejects it.
    expect(classRoleOf("bg-red-550")).toMatchObject({
      role: "background-color",
      color: { kind: "token", name: "red-550" },
    });
    expect(design.candidatesToCss(["bg-red-550"])[0]).toBeNull();
  });
});
