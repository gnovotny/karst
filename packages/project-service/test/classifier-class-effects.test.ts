import { describe, expect, it } from "vitest";

import { CATALOG_COMPONENT_CLASSES } from "@karst/catalog/component-classes";
import { CATALOG_THEME_COLORS } from "@karst/catalog/theme-colors";
import {
  classRoleOf,
  TAILWIND_PALETTE_NAMES,
  type ClassRole,
} from "@karst/style-engine/class-roles";
// The catalog's own class merge: what a component does with its classes and the caller's.
import { cn } from "../../catalog/src/solid/lib/utils.js";
import {
  classEditOptionValue,
  COLOR_ROLE_OPTIONS,
  COLOR_SHADE_OPTIONS,
  COLOR_SHADE_STEPS,
  colorHueOptions,
  elementClasses as elementClassesIn,
  planColorEdit as planColorEditIn,
  planHideEdit as planHideEditIn,
  planShowEdit as planShowEditIn,
  planSizeEdit as planSizeEditIn,
  SIZE_AMOUNT_OPTIONS,
  SIZE_DIRECTION_OPTIONS,
  SIZE_ROLE_OPTIONS,
  type ClassEffectPlan,
  type ColorPick,
  type ColorRole,
  type ColorShade,
  type ElementClass,
  type SizePick,
  type VisibilityPlan,
} from "@karst/classifier/class-effects";
import {
  classEffectPlan,
  elementWithChangedProperties,
  lowerElementChange,
  moveIntoTag,
  moveIntoUnsupported,
  NO_ELEMENT_CHANGE,
  visibilityEffectPlan,
  type ElementChange,
} from "@karst/classifier/element-edits";
import {
  STATIC_SESSION_CATALOG_VALUES_V1,
  type SessionCatalogValuesV1,
} from "../src/session-catalog-values.js";
import type { HostElementFactsV1 } from "@karst/classifier/host-types";
import type { SourceElementFactsV1 } from "../src/source-element-edit.js";

/** The planners over the generated catalog values unless a case passes its own. */
const elementClasses = (facts: HostElementFactsV1, catalog = STATIC_SESSION_CATALOG_VALUES_V1) =>
  elementClassesIn(facts, catalog);
const planColorEdit = (
  facts: HostElementFactsV1,
  pick: ColorPick,
  catalog = STATIC_SESSION_CATALOG_VALUES_V1,
) => planColorEditIn(facts, pick, catalog);
const planSizeEdit = (facts: HostElementFactsV1, pick: SizePick) =>
  planSizeEditIn(facts, pick, STATIC_SESSION_CATALOG_VALUES_V1);
const planHideEdit = (facts: HostElementFactsV1) =>
  planHideEditIn(facts, STATIC_SESSION_CATALOG_VALUES_V1);
const planShowEdit = (facts: HostElementFactsV1) =>
  planShowEditIn(facts, STATIC_SESSION_CATALOG_VALUES_V1);

/** Attribute values: a string literal, `true` for a bare flag, `null` for an expression. */
type Attributes = Readonly<Record<string, string | true | null>>;
const element = (
  tag: SourceElementFactsV1["tag"],
  attributes: Attributes = {},
  spread = false,
): SourceElementFactsV1 => ({
  element: { kind: "node", path: "src/app.tsx", id: "n1", occurrence: [0, 1] },
  tag,
  attributes: Object.entries(attributes).map(([name, value]) =>
    value === null
      ? { name, spreadAfter: false, value: "expression" }
      : value === true
        ? { name, spreadAfter: false, value: "boolean", boolean: true }
        : { name, spreadAfter: false, value: "string", text: value },
  ),
  spread,
  content: { kind: "none" },
  holder: { kind: "other" },
  writable: true,
  executor: "esm",
  renderScope: { scope: "once" },
});
const intrinsic = (tag: string, attributes?: Attributes) =>
  element({ kind: "intrinsic", tag }, attributes);
const catalog = (component: string, attributes?: Attributes) =>
  element({ kind: "catalog", tag: component, component }, attributes);
const project = (name: string, attributes?: Attributes) =>
  element({ kind: "project", tag: name, component: { path: "src/parts.tsx", name } }, attributes);

const color = (
  hue: string,
  shade: ColorShade = "mid",
  role: ColorRole = "background",
): ColorPick => ({ role, hue: { kind: "palette", hue }, shade });
const themed = (name: string, role: ColorRole = "background"): ColorPick => ({
  role,
  hue: { kind: "theme", name },
  shade: "same",
});
const text = (
  direction: SizePick["direction"] = "bigger",
  steps: SizePick["steps"] = 1,
): SizePick => ({ role: "text", direction, steps });
const itself = (
  direction: SizePick["direction"] = "bigger",
  steps: SizePick["steps"] = 1,
): SizePick => ({ role: "element", direction, steps });

/** The property values a ready plan sets on the element. */
const written = (plan: ClassEffectPlan): Readonly<Record<string, string>> => {
  if (plan.kind !== "ready") throw new Error(`unsupported: ${plan.detail}`);
  return plan.properties;
};
const refusal = (plan: ClassEffectPlan): string =>
  plan.kind === "unsupported" ? plan.detail : `ready: ${plan.line}`;
const noteOf = (plan: ClassEffectPlan): string | undefined =>
  plan.kind === "ready" ? plan.note : undefined;

/** The class a catalog component renders: its base, each variant's classes in key order, then the caller's, through the catalog's merge. */
const rendered = (
  component: string,
  props: Readonly<Record<string, string>> = {},
  use = "",
): string[] => {
  const entry = CATALOG_COMPONENT_CLASSES[component]!;
  return cn(
    entry.base,
    ...Object.keys(entry.variants).map(
      (prop) => entry.variants[prop]![props[prop] ?? entry.defaults[prop]!],
    ),
    use,
  ).split(" ");
};
const read = (facts: SourceElementFactsV1): readonly ElementClass[] => {
  const classes = elementClasses(facts);
  if (classes.kind !== "read") throw new Error(classes.detail);
  return classes.tokens;
};
const find = (tokens: readonly ElementClass[], token: string) =>
  tokens.find((row) => row.token === token);
/** Every combination of a component's variant values. */
const combinations = (component: string): Record<string, string>[] => {
  const { variants } = CATALOG_COMPONENT_CLASSES[component]!;
  return Object.keys(variants).reduce<Record<string, string>[]>(
    (rows, prop) =>
      rows.flatMap((row) =>
        Object.keys(variants[prop]!).map((value) => ({ ...row, [prop]: value })),
      ),
    [{}],
  );
};

describe("effective classes of an element", () => {
  it("reads a default Button's own classes with their roles and source", () => {
    const classes = elementClasses(catalog("Button"));
    expect(classes).toMatchObject({
      kind: "read",
      component: { kind: "read", values: { variant: "default", size: "default" } },
    });
    const tokens = read(catalog("Button"));
    expect(tokens.every((row) => row.source === "component")).toBe(true);
    expect(find(tokens, "bg-primary")!.role).toMatchObject({
      role: "background-color",
      variants: "",
      color: { kind: "token", name: "primary" },
    });
    expect(find(tokens, "hover:bg-primary/85")!.role).toMatchObject({
      role: "background-color",
      variants: "hover:",
      value: "primary",
      modifier: "85",
    });
    // `primary-foreground` is a color because the catalog theme defines it.
    expect(find(tokens, "text-primary-foreground")!.role).toMatchObject({
      role: "text-color",
      color: { kind: "token", name: "primary-foreground" },
    });
    expect(find(tokens, "text-base")!.role).toMatchObject({ role: "font-size", value: "base" });
    expect(find(tokens, "h-9")!.role).toMatchObject({
      role: "element-size",
      utility: "h",
      value: "9",
    });
    expect(find(tokens, "inline-flex")!.role).toBeUndefined();
    // A child selector is a variant like any other: the token does not size the button itself.
    expect(find(tokens, "[&_svg:not([class*='size-'])]:size-4")!.role).toMatchObject({
      role: "element-size",
      variants: "[&_svg:not([class*='size-'])]:",
    });
  });

  it("takes the variant props of the use, and leaves out a component class a later one replaces", () => {
    const small = read(catalog("Button", { variant: "destructive", size: "sm" }));
    expect(find(small, "bg-destructive/12")!.source).toBe("component");
    expect(find(small, "bg-primary")).toBeUndefined();
    // `sm` adds `text-xs` after the base's `text-sm`.
    expect(find(small, "text-xs")!.role).toMatchObject({ role: "font-size" });
    expect(find(small, "text-sm")).toBeUndefined();
    expect(rendered("Button", { size: "sm" })).toContain("text-xs");
    expect(rendered("Button", { size: "sm" })).not.toContain("text-sm");
  });

  it("puts the use's classes last, each replacing the component's of the same role and variants", () => {
    const tokens = read(catalog("Button", { class: "bg-green-500 px-8" }));
    expect(tokens.slice(-2)).toMatchObject([
      { token: "bg-green-500", source: "use", role: { role: "background-color" } },
      { token: "px-8", source: "use" },
    ]);
    expect(find(tokens, "bg-primary")).toBeUndefined();
    expect(find(tokens, "hover:bg-primary/85")!.source).toBe("component");
    const merged = rendered("Button", {}, "bg-green-500 px-8");
    expect(merged).toContain("bg-green-500");
    expect(merged).toContain("hover:bg-primary/85");
    expect(merged).not.toContain("bg-primary");
  });

  it("reads CardTitle's one class string, and an intrinsic element's and an unread component's class at the use only", () => {
    expect(
      read(catalog("CardTitle")).map((row) => [row.token, row.source, row.role?.role]),
    ).toEqual([
      ["text-lg", "component", "font-size"],
      ["font-semibold", "component", undefined],
      ["leading-none", "component", undefined],
      ["tracking-tight", "component", undefined],
    ]);
    expect(
      read(catalog("CardTitle", { class: "text-2xl" }))
        .filter((row) => row.role?.role === "font-size")
        .map((row) => [row.token, row.source]),
    ).toEqual([["text-2xl", "use"]]);
    expect(elementClasses(intrinsic("h2", { class: "text-xl  font-bold" }))).toEqual({
      kind: "read",
      component: { kind: "none" },
      tokens: [
        { token: "text-xl", source: "use", role: classRoleOf("text-xl") },
        { token: "font-bold", source: "use", role: undefined },
      ],
    });
    expect(elementClasses(project("Fancy", { class: "p-2" }))).toMatchObject({
      kind: "read",
      tokens: [{ token: "p-2", source: "use" }],
      component: { kind: "unread" },
    });
  });

  it("keeps the same color and size classes as the catalog's merge, for every component and variant value", () => {
    // Among them a height or width that a later `size-*` replaces, which the merge does one way only.
    const roles = (tokens: readonly ElementClass[]): string[] =>
      tokens.filter((row) => row.role?.role !== undefined).map((row) => row.token);
    let checked = 0;
    for (const name of Object.keys(CATALOG_COMPONENT_CLASSES)) {
      for (const values of combinations(name)) {
        expect(roles(read(catalog(name, values))), `${name} ${JSON.stringify(values)}`).toEqual(
          roles(read(intrinsic("div", { class: rendered(name, values).join(" ") }))),
        );
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(Object.keys(CATALOG_COMPONENT_CLASSES).length);
  });
});

describe("session catalog values", () => {
  it("reads the component classes, roots and children-once list it is passed", () => {
    const session: SessionCatalogValuesV1 = {
      ...STATIC_SESSION_CATALOG_VALUES_V1,
      componentClasses: {
        Badge: {
          ...CATALOG_COMPONENT_CLASSES.Button!,
          component: "Badge",
          base: "bg-secondary",
          variants: {},
          defaults: {},
        },
      },
      componentsRenderingChildrenOnce: [],
    };
    expect(elementClasses(catalog("Badge"))).toMatchObject({ component: { kind: "unread" } });
    expect(elementClasses(catalog("Badge"), session)).toMatchObject({
      kind: "read",
      tokens: [{ token: "bg-secondary", source: "component" }],
      component: { kind: "read" },
    });
    expect(elementClasses(catalog("Button"), session)).toMatchObject({
      component: { kind: "unread" },
    });
    expect(written(planColorEdit(catalog("Badge"), themed("primary"), session))).toEqual({
      class: "bg-primary",
    });
    const card = { kind: "catalog", tag: "Card", component: "Card" } as const;
    expect(moveIntoTag(card, STATIC_SESSION_CATALOG_VALUES_V1)).toBeUndefined();
    expect(moveIntoTag(card, session)).toBe(
      "Card is a catalog component that does not show what is written inside it exactly once",
    );
  });

  it("refuses a move into a value label, which writes its own text in place of its children", () => {
    // Kobalte's slider and progress value labels render the value, never what is written inside.
    for (const component of ["SliderValueLabel", "ProgressValueLabel"]) {
      expect(
        moveIntoTag(
          { kind: "catalog", tag: component, component },
          STATIC_SESSION_CATALOG_VALUES_V1,
        ),
      ).toBe(
        `${component} is a catalog component that does not show what is written inside it exactly once`,
      );
    }
  });

  it("refuses a block moved into Text, which shows what is written inside it in a <p>", () => {
    const into = {
      ...catalog("Text"),
      element: { ...catalog("Text").element, occurrence: [1, 1] },
    };
    const around = { ancestors: [], inside: [] };
    const move = (facts: SourceElementFactsV1) =>
      moveIntoUnsupported(facts, into, "the text", around, STATIC_SESSION_CATALOG_VALUES_V1);
    // A <p> cannot hold a <div>; a <span> it can.
    expect(moveIntoTag(into.tag, STATIC_SESSION_CATALOG_VALUES_V1, into)).toBeUndefined();
    expect(move(intrinsic("div"))).toMatch(/^HTML does not allow it there: /u);
    expect(move(intrinsic("span"))).toBeUndefined();
  });
});

describe("option lists", () => {
  it("lists the color roles, the shades with their palette steps, and the size questions", () => {
    expect(COLOR_ROLE_OPTIONS.map((option) => [option.key, option.value])).toEqual([
      ["background", "background"],
      ["text", "text"],
      ["border", "border"],
    ]);
    expect(COLOR_SHADE_OPTIONS.map((option) => option.label)).toEqual([
      "very light",
      "light",
      "mid",
      "dark",
      "very dark",
      "same as now",
    ]);
    expect(COLOR_SHADE_STEPS).toEqual({
      "very-light": "100",
      light: "300",
      mid: "500",
      dark: "700",
      "very-dark": "900",
    });
    expect(SIZE_ROLE_OPTIONS.map((option) => option.label)).toEqual([
      "the text",
      "the element itself",
    ]);
    expect(SIZE_DIRECTION_OPTIONS.map((option) => option.value)).toEqual(["bigger", "smaller"]);
    expect(SIZE_AMOUNT_OPTIONS.map((option) => option.value)).toEqual([1, 2, 3]);
    for (const list of [
      COLOR_ROLE_OPTIONS,
      COLOR_SHADE_OPTIONS,
      SIZE_ROLE_OPTIONS,
      SIZE_DIRECTION_OPTIONS,
      SIZE_AMOUNT_OPTIONS,
    ]) {
      for (const option of list) expect(option.criterion, option.key).toMatch(/^[A-Z][^:]*: \S/u);
    }
  });

  it("offers every palette hue, black and white, and the theme colors of the asked role by their descriptions", () => {
    const themeKeys = (role: ColorRole): string[] =>
      colorHueOptions(role)
        .map((option) => option.key)
        .filter((key) => key.startsWith("theme-"));
    for (const role of ["background", "text", "border"] as const) {
      const options = colorHueOptions(role);
      expect(options.slice(0, TAILWIND_PALETTE_NAMES.length).map((option) => option.value)).toEqual(
        TAILWIND_PALETTE_NAMES.map((hue) => ({ kind: "palette", hue })),
      );
      expect(
        options
          .slice(TAILWIND_PALETTE_NAMES.length, TAILWIND_PALETTE_NAMES.length + 2)
          .map((option) => option.key),
      ).toEqual(["black", "white"]);
      expect(new Set(options.map((option) => option.key)).size).toBe(options.length);
      expect(themeKeys(role)).toEqual(
        Object.keys(CATALOG_THEME_COLORS)
          .filter((name) => CATALOG_THEME_COLORS[name]![role] !== undefined)
          .map((name) => `theme-${name}`),
      );
    }
    expect(themeKeys("text")).toContain("theme-muted");
    expect(themeKeys("text")).not.toContain("theme-secondary");
    expect(themeKeys("border")).not.toContain("theme-muted");
    const options = colorHueOptions("background");
    expect(options.find((option) => option.key === "theme-destructive")).toEqual({
      key: "theme-destructive",
      label: "destructive (theme color)",
      value: { kind: "theme", name: "destructive" },
      criterion: `The app's theme color "destructive": ${CATALOG_THEME_COLORS.destructive!.description}`,
    });
  });

  it("maps a picked key to its value, and a key outside the list to nothing", () => {
    expect(classEditOptionValue(colorHueOptions("text"), "white")).toEqual({
      kind: "keyword",
      name: "white",
    });
    expect(classEditOptionValue(COLOR_SHADE_OPTIONS, "very-dark")).toBe("very-dark");
    expect(classEditOptionValue(SIZE_AMOUNT_OPTIONS, "two")).toBe(2);
    expect(classEditOptionValue(SIZE_ROLE_OPTIONS, "none")).toBeUndefined();
  });
});

describe("color: a token at the use holds the role", () => {
  it("replaces the token and writes no variant", () => {
    const plan = planColorEdit(
      catalog("Button", { class: "bg-green-500 px-8", onClick: null }),
      color("red"),
    );
    expect(written(plan)).toEqual({ class: "bg-red-500 px-8" });
    expect(plan).toMatchObject({
      kind: "ready",
      line: "background color: red, mid (class bg-red-500)",
    });
    expect(noteOf(plan)).toMatch(/^The text color is unchanged/u);
  });

  it("takes replacement, not the variant that gives the color: the class at the use would override it", () => {
    expect(
      written(planColorEdit(catalog("Button", { class: "bg-green-500" }), themed("destructive"))),
    ).toEqual({ class: "bg-destructive" });
    const overridden = rendered("Button", { variant: "destructive" }, "bg-green-500");
    expect(overridden).toContain("bg-green-500");
    expect(overridden).not.toContain("bg-destructive");
  });

  it("replaces on any tag, and without reading a component it cannot read", () => {
    expect(
      written(planColorEdit(project("Fancy", { class: "bg-green-500 p-2" }), color("red"))),
    ).toEqual({ class: "bg-red-500 p-2" });
    expect(
      written(
        planColorEdit(
          element({ kind: "unknown", tag: "Parts.Row" }, { class: "bg-green-500" }),
          color("red"),
        ),
      ),
    ).toEqual({ class: "bg-red-500" });
    expect(CATALOG_COMPONENT_CLASSES.Badge).toBeUndefined();
    expect(
      written(planColorEdit(catalog("Badge", { class: "bg-green-500" }), color("red"))),
    ).toEqual({ class: "bg-red-500" });
    expect(
      written(
        planColorEdit(catalog("Button", { variant: null, class: "bg-green-500" }), color("red")),
      ),
    ).toEqual({ class: "bg-red-500" });
  });

  it("names the request's own word for a color the list does not name, and nothing more when the word names the listed color", () => {
    const save = catalog("Button", { class: "bg-green-500" });
    const crimson = planColorEdit(save, { ...color("red", "dark"), named: "crimson" });
    expect(written(crimson)).toEqual({ class: "bg-red-700" });
    expect(crimson).toMatchObject({
      kind: "ready",
      line: 'background color: "crimson" as red, dark (class bg-red-700)',
    });
    expect(planColorEdit(save, { ...color("red", "dark"), named: "dark red" })).toMatchObject({
      line: "background color: red, dark (class bg-red-700)",
    });
    expect(planColorEdit(save, { ...color("red", "dark"), named: "Dark Red" })).toMatchObject({
      line: "background color: red, dark (class bg-red-700)",
    });
    // A word the line does not say is named, even beside the listed color's name.
    expect(planColorEdit(save, { ...color("red", "dark"), named: "crimson red" })).toMatchObject({
      line: 'background color: "crimson red" as red, dark (class bg-red-700)',
    });
    expect(planColorEdit(save, { ...themed("destructive"), named: "red" })).toMatchObject({
      line: 'background color: "red" as the theme color destructive (class bg-destructive)',
    });
    expect(planColorEdit(save, color("red", "dark"))).toMatchObject({
      line: "background color: red, dark (class bg-red-700)",
    });
  });

  it("keeps the token's utility and opacity", () => {
    expect(
      written(planColorEdit(intrinsic("div", { class: "bg-green-500/50" }), color("red"))),
    ).toEqual({ class: "bg-red-500/50" });
    expect(
      written(
        planColorEdit(
          intrinsic("div", { class: "border border-t-gray-200" }),
          color("blue", "same", "border"),
        ),
      ),
    ).toEqual({ class: "border border-t-blue-200" });
  });
});

describe("color: state tokens of the role", () => {
  it("gives a state token of the base's own value the new color and keeps its opacity", () => {
    expect(
      written(
        planColorEdit(
          intrinsic("a", { class: "bg-primary hover:bg-primary/90 focus:bg-primary" }),
          color("red"),
        ),
      ),
    ).toEqual({ class: "bg-red-500 hover:bg-red-500/90 focus:bg-red-500" });
  });

  it("keeps a state token's step distance from the base", () => {
    const button = catalog("Button", { class: "bg-green-500 hover:bg-green-600" });
    expect(written(planColorEdit(button, color("red", "same")))).toEqual({
      class: "bg-red-500 hover:bg-red-600",
    });
    expect(written(planColorEdit(button, color("red", "dark")))).toEqual({
      class: "bg-red-700 hover:bg-red-800",
    });
    const merged = rendered("Button", {}, "bg-red-500 hover:bg-red-600");
    expect(merged).toEqual(expect.arrayContaining(["bg-red-500", "hover:bg-red-600"]));
    expect(merged.filter((token) => classRoleOf(token)?.role === "background-color")).toEqual([
      "bg-red-500",
      "hover:bg-red-600",
    ]);
  });

  it("gives a state token whose step distance leaves the scale the new color, and says so", () => {
    expect(
      written(
        planColorEdit(
          intrinsic("a", { class: "bg-green-900 hover:bg-green-950" }),
          color("red", "same"),
        ),
      ),
    ).toEqual({ class: "bg-red-900 hover:bg-red-950" });
    const dark = planColorEdit(
      intrinsic("a", { class: "bg-green-800 hover:bg-green-950" }),
      color("red", "very-dark"),
    );
    expect(written(dark)).toEqual({ class: "bg-red-900 hover:bg-red-900" });
    expect(noteOf(dark)).toMatch(
      /^In a state it showed another background color \(hover:bg-green-950\); it shows the new one there too\./u,
    );
    expect(
      written(
        planColorEdit(
          intrinsic("a", { class: "bg-green-200 hover:bg-green-50" }),
          color("red", "very-light"),
        ),
      ),
    ).toEqual({ class: "bg-red-100 hover:bg-red-100" });
    expect(
      written(
        planColorEdit(
          intrinsic("a", { class: "bg-green-200 hover:bg-green-100" }),
          color("red", "very-light"),
        ),
      ),
    ).toEqual({ class: "bg-red-100 hover:bg-red-50" });
  });

  it("gives any other state token the new color, and a step distance toward a color with no steps", () => {
    for (const [classes, pick, now] of [
      ["bg-green-500 hover:bg-blue-600", color("red"), "bg-red-500 hover:bg-red-500"],
      ["bg-primary hover:bg-accent", color("red"), "bg-red-500 hover:bg-red-500"],
      [
        "bg-green-500 hover:bg-green-600",
        themed("destructive"),
        "bg-destructive hover:bg-destructive",
      ],
      [
        "bg-green-500 hover:bg-green-600",
        { role: "background", hue: { kind: "keyword", name: "black" }, shade: "mid" },
        "bg-black hover:bg-black",
      ],
    ] as const) {
      const plan = planColorEdit(intrinsic("a", { class: classes }), pick);
      expect(written(plan), classes).toEqual({ class: now });
      expect(noteOf(plan), classes).toContain(
        `(${classes.split(" ")[1]}); it shows the new one there too.`,
      );
    }
    // A ghost Button's text: the component's own text color and its hover and open ones, which
    // the new one overrides at the use, and the result says which states change with it.
    const ghost = planColorEdit(
      catalog("Button", { variant: "ghost" }),
      color("red", "mid", "text"),
    );
    expect(written(ghost)).toEqual({
      class: "text-red-500 hover:text-red-500 aria-expanded:text-red-500",
    });
    expect(noteOf(ghost)).toBe(
      "In its states it showed other text colors (hover:text-foreground, aria-expanded:text-foreground); they show the new one there too.",
    );
    const shown = rendered("Button", { variant: "ghost" }, written(ghost).class);
    expect(shown.filter((token) => classRoleOf(token)?.role === "text-color")).toEqual([
      "text-red-500",
      "hover:text-red-500",
      "aria-expanded:text-red-500",
    ]);
  });

  it("leaves a token of another color in any other variant as it is, and names it", () => {
    // An invalid field keeps its invalid border; focus takes the new color.
    const input = planColorEdit(catalog("TextFieldInput"), color("blue", "mid", "border"));
    expect(written(input)).toEqual({
      class: "border-blue-500 focus-visible:border-blue-500",
    });
    expect(noteOf(input)).toContain(
      "(data-[invalid]:border-destructive, group-data-[invalid=true]/field:border-destructive, group-data-[invalid=true]/field:focus-visible:border-destructive) are unchanged.",
    );
    // A checked, selected or pressed color, a placeholder's and a child's stay, even a step of
    // the base's hue; a hover beside them still takes the new color.
    for (const [classes, kept] of [
      ["bg-gray-200 data-[checked]:bg-primary hover:bg-gray-300", "data-[checked]:bg-primary"],
      ["bg-gray-200 aria-selected:bg-gray-400", "aria-selected:bg-gray-400"],
      ["text-gray-900 placeholder:text-gray-400", "placeholder:text-gray-400"],
      ["text-gray-900 [&>svg]:text-blue-500", "[&>svg]:text-blue-500"],
    ] as const) {
      const role = classes.startsWith("bg") ? "background" : "text";
      const plan = planColorEdit(intrinsic("a", { class: classes }), color("green", "mid", role));
      const tokens = written(plan).class!.split(" ");
      expect(tokens, classes).toContain(kept);
      expect(tokens, classes).toContain(`${role === "background" ? "bg" : "text"}-green-500`);
      expect(noteOf(plan), classes).toContain(`(${kept}) is unchanged.`);
    }
    expect(
      written(
        planColorEdit(
          intrinsic("a", { class: "bg-gray-200 data-[checked]:bg-primary hover:bg-gray-300" }),
          color("green"),
        ),
      ),
    ).toEqual({ class: "bg-green-500 data-[checked]:bg-primary hover:bg-green-600" });
    // A breakpoint, dark mode or another context is no state: its token follows the base's rule,
    // and an interaction state under it follows the interaction rule. A state of another element
    // (`group-hover:`) stays.
    for (const [classes, pick, now] of [
      [
        "text-gray-900 md:text-gray-700",
        color("red", "mid", "text"),
        "text-red-500 md:text-red-300",
      ],
      ["bg-gray-200 dark:bg-gray-700", color("green"), "bg-green-500 dark:bg-green-950"],
      [
        "bg-gray-200 dark:hover:bg-gray-300",
        color("green"),
        "bg-green-500 dark:hover:bg-green-600",
      ],
      [
        "text-gray-900 group-hover:text-gray-700",
        color("red", "mid", "text"),
        "text-red-500 group-hover:text-gray-700",
      ],
    ] as const) {
      expect(written(planColorEdit(intrinsic("a", { class: classes }), pick)), classes).toEqual({
        class: now,
      });
    }
    // A breakpoint named as Tailwind names them (`xs`, `3xl`) is one too, configured or not; any
    // other name may be a state, so its token stays and the result names it.
    for (const [classes, now] of [
      ["text-gray-900 3xl:text-gray-700", "text-red-500 3xl:text-red-300"],
      ["text-gray-900 xs:text-gray-700", "text-red-500 xs:text-red-300"],
      ["text-gray-900 tablet:text-gray-700", "text-red-500 tablet:text-gray-700"],
    ] as const) {
      const plan = planColorEdit(intrinsic("a", { class: classes }), color("red", "mid", "text"));
      expect(written(plan), classes).toEqual({ class: now });
      if (classes.includes("tablet"))
        expect(noteOf(plan)).toBe("Its other text color (tablet:text-gray-700) is unchanged.");
    }
    // A destructive Button made blue is blue in dark mode too, and the result says so as a
    // display mode, not a state.
    const destructive = planColorEdit(
      catalog("Button", { variant: "destructive" }),
      color("blue", "mid", "text"),
    );
    expect(written(destructive).class!.split(" ")).toContain("dark:text-blue-500");
    expect(noteOf(destructive)).toContain(
      "Under another screen size or display mode it showed another text color (dark:text-tag-red-foreground); it shows the new one there too.",
    );
    expect(noteOf(destructive)).not.toContain("state");
    // A hover and a breakpoint of other hues: each is said as what it is.
    const both = planColorEdit(
      intrinsic("a", {
        class: "text-gray-900 hover:text-blue-700 md:text-blue-700 lg:text-sky-700",
      }),
      color("red", "mid", "text"),
    );
    expect(written(both)).toEqual({
      class: "text-red-500 hover:text-red-500 md:text-red-500 lg:text-red-500",
    });
    expect(noteOf(both)).toBe(
      "In a state it showed another text color (hover:text-blue-700); it shows the new one there too. " +
        "Under other screen sizes or display modes it showed other text colors (md:text-blue-700, lg:text-sky-700); they show the new one there too.",
    );
    // A background only on hover has no color to replace: the asked one is added, and the hover one stays.
    const hoverOnly = planColorEdit(intrinsic("a", { class: "hover:bg-gray-100" }), color("red"));
    expect(written(hoverOnly)).toEqual({ class: "hover:bg-gray-100 bg-red-500" });
    expect(noteOf(hoverOnly)).toBe(
      "Its other background color (hover:bg-gray-100) is unchanged. The text color is unchanged, so check that it still reads well on the new background.",
    );
    // A component whose classes are not known may paint over the added color.
    expect(
      refusal(planColorEdit(project("MyButton", { class: "hover:bg-gray-100" }), color("red"))),
    ).toContain("whose classes are not known");
    // A use with only a state over the component's own color: that color is the one it has now, and every other one is named.
    expect(
      planColorEdit(catalog("Button", { class: "focus:bg-gray-100" }), themed("primary")),
    ).toMatchObject({
      kind: "ready",
      line: expect.stringContaining("it already has bg-primary"),
      properties: {},
    });
    const focus = planColorEdit(catalog("Button", { class: "focus:bg-gray-100" }), color("red"));
    expect(written(focus)).toEqual({ class: "focus:bg-gray-100 bg-red-500" });
    expect(noteOf(focus)).toMatch(
      /^Its other background colors \(hover:bg-primary\/85, focus:bg-gray-100\) are unchanged\./u,
    );
  });
});

describe("color: the component holds the role", () => {
  it("sets the one variant that gives exactly the asked color", () => {
    const plan = planColorEdit(catalog("Callout"), themed("warning"));
    expect(written(plan)).toEqual({ variant: "warning" });
    expect(plan).toMatchObject({
      line: 'background color: the theme color warning (variant="warning")',
    });
    // The two variants differ in colors only; the note names the ones that change beside the background.
    expect(noteOf(plan)).toBe("Its text color and border color also change.");
    expect(
      written(
        planColorEdit(
          catalog("Button", { variant: "destructive", class: "px-8" }),
          themed("primary"),
        ),
      ),
    ).toEqual({ variant: "default" });
    // A text color at the use overrides both variants' own, so it does not change with the background.
    expect(
      planColorEdit(catalog("Callout", { class: "text-white" }), themed("warning")),
    ).toMatchObject({ kind: "ready", properties: { variant: "warning" } });
    expect(
      noteOf(planColorEdit(catalog("Callout", { class: "text-white" }), themed("warning"))),
    ).toBe("Its border color also changes.");
    // Button's `destructive` is a tint (`bg-destructive/12`), so no variant gives `bg-destructive`.
    expect(written(planColorEdit(catalog("Button"), themed("destructive")))).toEqual({
      class: "bg-destructive hover:bg-destructive/85",
    });
  });

  it("sets no variant from one that holds no background, or when the swap changes more than colors", () => {
    // `ghost` holds only state backgrounds: the asked background is added at the use.
    expect(
      written(planColorEdit(catalog("Button", { variant: "ghost" }), themed("destructive"))),
    ).toEqual({ class: "bg-destructive" });
    // `outline` has its own background and hover and open ones of another color, which take the new one.
    expect(
      written(planColorEdit(catalog("Button", { variant: "outline" }), themed("destructive"))),
    ).toEqual({
      class: "bg-destructive hover:bg-destructive aria-expanded:bg-destructive",
    });
    // Alert's `destructive` wash is `bg-error`, and no variant gives `bg-background`: the asked one is
    // added at the use, and its text and border colors stay.
    const alert = planColorEdit(catalog("Alert", { variant: "destructive" }), themed("background"));
    expect(written(alert)).toEqual({ class: "bg-background" });
    expect(noteOf(alert)).toMatch(/^The text color is unchanged/u);
    expect(rendered("Alert", { variant: "destructive" }, "bg-background")).toEqual(
      expect.arrayContaining(["text-error-foreground", "border-error", "bg-background"]),
    );
    // Button's `link` holds no background either: the asked one is added at the use, and its underline stays.
    expect(
      written(planColorEdit(catalog("Button", { variant: "link" }), themed("primary"))),
    ).toEqual({ class: "bg-primary" });
  });

  it("sets no variant for a text or border color, which would restyle more than was asked", () => {
    // Callout's `success` variant gives exactly this text color, and its background and border with it.
    expect(CATALOG_COMPONENT_CLASSES.Callout!.variants.variant!.success).toContain(
      "text-success-foreground",
    );
    expect(written(planColorEdit(catalog("Callout"), themed("success", "text")))).toEqual({
      class: "text-success-foreground",
    });
    expect(written(planColorEdit(catalog("Callout"), themed("success", "border")))).toEqual({
      class: "border-success-foreground",
    });
    expect(written(planColorEdit(catalog("Button"), themed("primary", "text")))).toEqual({
      class: "text-primary",
    });
    expect(
      written(
        planColorEdit(catalog("Button"), {
          role: "text",
          hue: { kind: "keyword", name: "white" },
          shade: "same",
        }),
      ),
    ).toEqual({ class: "text-white" });
    expect(
      rendered("Button", {}, "text-white").filter(
        (token) => classRoleOf(token)?.role === "text-color",
      ),
    ).toEqual(["text-white"]);
    expect(
      written(
        planColorEdit(catalog("Button", { variant: "outline" }), themed("destructive", "border")),
      ),
    ).toEqual({ class: "border-destructive" });
  });

  it("adds a token for the base and one for every state token when no variant fits", () => {
    const plan = planColorEdit(catalog("Button"), color("red"));
    expect(written(plan)).toEqual({ class: "bg-red-500 hover:bg-red-500/85" });
    expect(plan).toMatchObject({
      line: "background color: red, mid (class bg-red-500 hover:bg-red-500/85)",
    });
    expect(noteOf(plan)).toBe(
      "The text color is unchanged, so check that it still reads well on the new background.",
    );
    expect(
      written(planColorEdit(catalog("Button", { class: "px-8" }), color("red", "dark"))),
    ).toEqual({ class: "px-8 bg-red-700 hover:bg-red-700/85" });
    // The component merges the caller's class last, so the added tokens replace its own.
    expect(
      rendered("Button", {}, "bg-red-500 hover:bg-red-500/85").filter(
        (token) => classRoleOf(token)?.role === "background-color",
      ),
    ).toEqual(["bg-red-500", "hover:bg-red-500/85"]);
  });

  it("maps the component's state tokens by the same rule", () => {
    // A menu item colors its icon apart from its text: `[&>svg]:text-muted-foreground`, and
    // `focus:[&>svg]:text-foreground` while focused. It has no text color of its own, so the asked
    // one is added and its child-selector and state tokens stay, named in the note.
    const item = planColorEdit(catalog("DropdownMenuItem"), color("red", "dark", "text"));
    expect(written(item)).toEqual({ class: "text-red-700" });
    expect(noteOf(item)).toBe(
      "Its other text colors (focus:text-accent-foreground, [&>svg]:text-muted-foreground, focus:[&>svg]:text-foreground) are unchanged.",
    );
    expect(
      rendered("DropdownMenuItem", {}, "text-red-700").filter(
        (token) => classRoleOf(token)?.role === "text-color",
      ),
    ).toEqual([
      "focus:text-accent-foreground",
      "[&>svg]:text-muted-foreground",
      "focus:[&>svg]:text-foreground",
      "text-red-700",
    ]);
    // A child-selector or state token in the element's own text color follows it.
    expect(
      written(
        planColorEdit(
          intrinsic("div", { class: "text-gray-500 [&>svg]:text-gray-500 hover:text-gray-500" }),
          color("red", "dark", "text"),
        ),
      ),
    ).toEqual({ class: "text-red-700 [&>svg]:text-red-700 hover:text-red-700" });
    expect(written(planColorEdit(catalog("Callout"), color("red", "mid", "border")))).toEqual({
      class: "border-red-500",
    });
    // `ghost` has state backgrounds and no background of its own: the base is added, and the states stay.
    const ghost = planColorEdit(catalog("Button", { variant: "ghost" }), color("red"));
    expect(written(ghost)).toEqual({ class: "bg-red-500" });
    expect(noteOf(ghost)).toMatch(
      /^Its other background colors \(hover:bg-accent, aria-expanded:bg-accent\) are unchanged\. The text color is unchanged/u,
    );
    expect(rendered("Button", { variant: "ghost" }, "bg-red-500")).toEqual(
      expect.arrayContaining(["bg-red-500", "hover:bg-accent"]),
    );
  });

  it("reads IconButton as the Button it renders, at its own default size", () => {
    // "Make this icon button red": IconButton hands its class to Button, so the same plan applies.
    const ghost = planColorEdit(catalog("IconButton", { variant: "ghost" }), color("red"));
    expect(written(ghost)).toEqual({ class: "bg-red-500" });
    expect(written(planColorEdit(catalog("IconButton"), color("red")))).toEqual({
      class: "bg-red-500 hover:bg-red-500/85",
    });
    expect(rendered("IconButton", {}, "")).toEqual(expect.arrayContaining(["size-8"]));
    expect(rendered("IconButton", { size: "icon-lg" }, "")).toEqual(
      expect.arrayContaining(["size-10"]),
    );
  });
});

describe("color: the role is absent everywhere", () => {
  it("adds the token on an intrinsic element", () => {
    const plan = planColorEdit(intrinsic("h2", { class: "text-xl" }), color("red", "dark", "text"));
    expect(written(plan)).toEqual({ class: "text-xl text-red-700" });
    expect(plan).toMatchObject({ line: "text color: red, dark (class text-red-700)" });
    expect(noteOf(plan)).toBeUndefined();
    expect(written(planColorEdit(intrinsic("div"), color("red")))).toEqual({ class: "bg-red-500" });
    expect(noteOf(planColorEdit(intrinsic("div"), color("red")))).toMatch(
      /^The text color is unchanged/u,
    );
  });

  it("adds a border color only where a class gives the element a border", () => {
    const plan = planColorEdit(
      intrinsic("div", { class: "border rounded" }),
      color("red", "mid", "border"),
    );
    expect(written(plan)).toEqual({ class: "border rounded border-red-500" });
    expect(noteOf(plan)).toBeUndefined();
    // Card's own classes hold `border`.
    expect(written(planColorEdit(catalog("Card"), color("red", "mid", "border")))).toEqual({
      class: "border-red-500",
    });
    // A border under a breakpoint, or on the rows inside a table header, is not the element's own border in every state.
    expect(
      refusal(
        planColorEdit(intrinsic("div", { class: "md:border-b-2" }), color("red", "mid", "border")),
      ),
    ).toBe("it has a border only in some state or on what is inside it (md:border-b-2)");
    expect(refusal(planColorEdit(catalog("TableHeader"), color("red", "mid", "border")))).toBe(
      "it has a border only in some state or on what is inside it ([&_tr]:border-b)",
    );
    for (const facts of [
      intrinsic("div"),
      intrinsic("div", { class: "p-4 border-0 border-dashed" }),
      catalog("CardTitle"),
    ]) {
      expect(refusal(planColorEdit(facts, color("red", "mid", "border")))).toBe("it has no border");
    }
    // A border color already at the use is replaced like for like.
    expect(
      written(
        planColorEdit(
          intrinsic("div", { class: "border-gray-200" }),
          color("red", "same", "border"),
        ),
      ),
    ).toEqual({ class: "border-red-200" });
  });

  it("adds the token on a catalog component that merges the caller's class last", () => {
    expect(written(planColorEdit(catalog("CardTitle"), color("red", "mid", "text")))).toEqual({
      class: "text-red-500",
    });
    expect(rendered("CardTitle", {}, "text-red-500")).toEqual(
      expect.arrayContaining(["text-lg", "text-red-500"]),
    );
    expect(written(planColorEdit(catalog("Button", { variant: "link" }), color("red")))).toEqual({
      class: "bg-red-500",
    });
  });
});

describe("color: shade, roles and theme colors", () => {
  it("maps the five shade words to fixed steps", () => {
    const steps = (["very-light", "light", "mid", "dark", "very-dark"] as const).map(
      (shade) =>
        written(planColorEdit(intrinsic("div", { class: "bg-green-400" }), color("blue", shade)))
          .class,
    );
    expect(steps).toEqual([
      "bg-blue-100",
      "bg-blue-300",
      "bg-blue-500",
      "bg-blue-700",
      "bg-blue-900",
    ]);
  });

  it("keeps the current step for same as now, and is mid where the current value is no palette step", () => {
    expect(
      written(planColorEdit(intrinsic("div", { class: "bg-green-200" }), color("blue", "same"))),
    ).toEqual({ class: "bg-blue-200" });
    expect(
      written(planColorEdit(intrinsic("div", { class: "bg-primary" }), color("blue", "same"))),
    ).toEqual({ class: "bg-blue-500" });
    expect(
      written(planColorEdit(intrinsic("div", { class: "bg-[#123456]" }), color("blue", "same"))),
    ).toEqual({ class: "bg-blue-500" });
    expect(
      written(planColorEdit(intrinsic("div", { class: "bg-white" }), color("blue", "same"))),
    ).toEqual({ class: "bg-blue-500" });
    expect(written(planColorEdit(intrinsic("div"), color("blue", "same")))).toEqual({
      class: "bg-blue-500",
    });
    expect(written(planColorEdit(catalog("Button"), color("blue", "same")))).toEqual({
      class: "bg-blue-500 hover:bg-blue-500/85",
    });
  });

  it("gives black, white and a theme color no shade", () => {
    for (const shade of ["very-light", "same", "very-dark"] as const) {
      expect(
        written(
          planColorEdit(intrinsic("div", { class: "bg-green-200" }), {
            role: "background",
            hue: { kind: "keyword", name: "black" },
            shade,
          }),
        ),
      ).toEqual({ class: "bg-black" });
      expect(
        written(
          planColorEdit(intrinsic("div", { class: "bg-green-200" }), { ...themed("muted"), shade }),
        ),
      ).toEqual({ class: "bg-muted" });
    }
    expect(
      written(
        planColorEdit(intrinsic("p", { class: "text-gray-600" }), {
          role: "text",
          hue: { kind: "keyword", name: "white" },
          shade: "dark",
        }),
      ),
    ).toEqual({ class: "text-white" });
  });

  it("changes the text and the border color, each leaving the other roles of the same prefix", () => {
    expect(
      written(
        planColorEdit(
          intrinsic("p", { class: "text-lg text-gray-600 hover:text-gray-900" }),
          color("red", "same", "text"),
        ),
      ),
    ).toEqual({ class: "text-lg text-red-600 hover:text-red-900" });
    expect(
      written(
        planColorEdit(
          intrinsic("div", { class: "border-2 border-gray-200 bg-white" }),
          color("blue", "dark", "border"),
        ),
      ),
    ).toEqual({ class: "border-2 border-blue-700 bg-white" });
    expect(
      noteOf(
        planColorEdit(intrinsic("p", { class: "text-gray-600" }), color("red", "same", "text")),
      ),
    ).toBeUndefined();
  });

  it("writes the token the catalog names for a theme color in each role, and refuses a role it is not offered for", () => {
    expect(written(planColorEdit(intrinsic("div"), themed("muted", "background")))).toEqual({
      class: "bg-muted",
    });
    expect(written(planColorEdit(intrinsic("div"), themed("muted", "text")))).toEqual({
      class: "text-muted-foreground",
    });
    expect(refusal(planColorEdit(intrinsic("div"), themed("muted", "border")))).toBe(
      "the theme color muted is not offered as a border color",
    );
    expect(
      written(planColorEdit(intrinsic("div", { class: "border" }), themed("info", "border"))),
    ).toEqual({ class: "border border-info-foreground" });
    expect(refusal(planColorEdit(intrinsic("div"), themed("secondary", "text")))).toBe(
      "the theme color secondary is not offered as a text color",
    );
    expect(
      refusal(planColorEdit(intrinsic("div"), themed("sidebar-primary-foreground", "text"))),
    ).toContain("is not offered as a text color");
  });
});

describe("text size", () => {
  it("adds the stepped size at the use when the component holds it", () => {
    // The merge drops a line height before a font size, so CardTitle's own `leading-none` is written again after the size.
    expect(cn("leading-none", "text-xl")).toBe("text-xl");
    const plan = planSizeEdit(catalog("CardTitle"), text());
    expect(written(plan)).toEqual({ class: "text-xl leading-none" });
    expect(plan).toMatchObject({
      kind: "ready",
      line: "text size: 1 step bigger (class text-xl leading-none)",
    });
    expect(
      rendered("CardTitle", {}, "text-xl leading-none").filter((token) =>
        /^(?:text|leading)-/u.test(token),
      ),
    ).toEqual(["text-xl", "leading-none"]);
    expect(
      written(planSizeEdit(catalog("CardTitle", { class: "mb-2" }), text("smaller", 2))),
    ).toEqual({ class: "mb-2 text-sm leading-none" });
    // The use's own line height is the one in effect: it moves after the size.
    expect(
      written(planSizeEdit(catalog("CardTitle", { class: "leading-tight mb-2" }), text())),
    ).toEqual({ class: "mb-2 text-xl leading-tight" });
    // A size replaced at the use keeps its place, and the classes around it are as they were.
    expect(
      written(planSizeEdit(catalog("CardTitle", { class: "text-2xl leading-tight" }), text())),
    ).toEqual({ class: "text-3xl leading-tight" });
    expect(written(planSizeEdit(catalog("Button"), text()))).toEqual({ class: "text-lg" });
    // `sm` replaces the base's `text-base` with `text-xs`, so one step bigger is `text-sm`.
    expect(written(planSizeEdit(catalog("Button", { size: "sm" }), text()))).toEqual({
      class: "text-sm",
    });
    expect(
      rendered("Button", { size: "sm" }, "text-sm").filter(
        (token) => classRoleOf(token)?.role === "font-size",
      ),
    ).toEqual(["text-sm"]);
  });

  it("replaces the size at the use, on any tag", () => {
    expect(
      written(planSizeEdit(catalog("CardTitle", { class: "text-2xl" }), text("smaller", 2))),
    ).toEqual({ class: "text-lg" });
    expect(
      written(planSizeEdit(intrinsic("h2", { class: "text-xl font-bold" }), text("bigger", 3))),
    ).toEqual({ class: "text-4xl font-bold" });
    expect(written(planSizeEdit(project("Fancy", { class: "text-sm" }), text()))).toEqual({
      class: "text-base",
    });
  });

  it("steps every font-size token together, each keeping its variants and line height", () => {
    expect(
      written(planSizeEdit(intrinsic("p", { class: "text-base md:text-sm" }), text())),
    ).toEqual({ class: "text-lg md:text-base" });
    expect(
      written(planSizeEdit(intrinsic("p", { class: "text-sm/6 text-red-500" }), text())),
    ).toEqual({ class: "text-base/6 text-red-500" });
    // The use's breakpoint size is replaced; the component's base is overridden by an added one.
    expect(written(planSizeEdit(catalog("CardTitle", { class: "md:text-2xl" }), text()))).toEqual({
      class: "md:text-3xl text-xl leading-none",
    });
  });

  it("lands on the end of the scale when the steps overshoot it, and says so", () => {
    const plan = planSizeEdit(intrinsic("p", { class: "text-8xl" }), text("bigger", 3));
    expect(written(plan)).toEqual({ class: "text-9xl" });
    expect(plan).toMatchObject({
      line: "text size: 1 step bigger, the largest standard size (class text-9xl)",
    });
    // Each token stops at the end by itself; one already there stays.
    expect(
      written(planSizeEdit(intrinsic("p", { class: "text-lg md:text-xs" }), text("smaller", 2))),
    ).toEqual({ class: "text-sm md:text-xs" });
  });

  it("refuses a text already at the end of the scale, a size off the scale and an absent base", () => {
    expect(refusal(planSizeEdit(intrinsic("p", { class: "text-9xl" }), text()))).toBe(
      "its text is already the largest standard size (text-9xl)",
    );
    expect(refusal(planSizeEdit(intrinsic("p", { class: "text-xs" }), text("smaller", 3)))).toBe(
      "its text is already the smallest standard size (text-xs)",
    );
    expect(refusal(planSizeEdit(intrinsic("p", { class: "text-[14px]" }), text()))).toBe(
      "its text size text-[14px] is not one of the standard sizes",
    );
    expect(refusal(planSizeEdit(intrinsic("h2"), text()))).toBe(
      "no class sets its text size, so there is no size to step from",
    );
    expect(refusal(planSizeEdit(intrinsic("h2", { class: "md:text-lg" }), text()))).toBe(
      "no class sets its text size, so there is no size to step from",
    );
    expect(refusal(planSizeEdit(catalog("CardHeader"), text()))).toBe(
      "no class sets its text size, so there is no size to step from",
    );
    expect(refusal(planSizeEdit(project("Fancy", { class: "p-2" }), text()))).toBe(
      "it is the project's own component Fancy, whose classes are not known",
    );
  });
});

describe("element size", () => {
  it("steps along the size variant's scale, ordered by the default value's utility", () => {
    // The heights order the text sizes xs (6), sm (8), default (9), lg (10); the square sizes are no steps.
    expect(Object.keys(CATALOG_COMPONENT_CLASSES.Button!.variants.size!)).toEqual([
      "xs",
      "sm",
      "default",
      "lg",
      "icon-xs",
      "icon-sm",
      "icon",
      "icon-lg",
    ]);
    const plan = planSizeEdit(catalog("Button"), itself());
    expect(written(plan)).toEqual({ size: "lg" });
    expect(plan).toMatchObject({ kind: "ready", line: 'element size: 1 step bigger (size="lg")' });
    expect(written(planSizeEdit(catalog("Button"), itself("smaller")))).toEqual({ size: "sm" });
    expect(written(planSizeEdit(catalog("Button", { size: "sm" }), itself()))).toEqual({
      size: "default",
    });
    expect(
      written(planSizeEdit(catalog("Button", { size: "sm", class: "px-8" }), itself("bigger", 2))),
    ).toEqual({ size: "lg" });
    expect(written(planSizeEdit(catalog("Toggle", { size: "sm" }), itself("bigger", 2)))).toEqual({
      size: "lg",
    });
  });

  it("lands on the end of the size variant's scale, and refuses a value already there or one that is not a step", () => {
    const plan = planSizeEdit(catalog("Button"), itself("bigger", 3));
    expect(written(plan)).toEqual({ size: "lg" });
    expect(plan).toMatchObject({
      line: 'element size: 1 step bigger, the largest size of Button (size="lg")',
    });
    expect(refusal(planSizeEdit(catalog("Button", { size: "lg" }), itself()))).toBe(
      'its size "lg" is already the largest size of Button',
    );
    expect(written(planSizeEdit(catalog("Button", { size: "sm" }), itself("smaller", 2)))).toEqual({
      size: "xs",
    });
    expect(refusal(planSizeEdit(catalog("Button", { size: "xs" }), itself("smaller")))).toBe(
      'its size "xs" is already the smallest size of Button',
    );
    // `icon` sizes with `size-9`, not a height.
    expect(refusal(planSizeEdit(catalog("Button", { size: "icon" }), itself()))).toBe(
      'its size "icon" is not a step of the sizes of Button',
    );
  });

  it("refuses a size class at the use on the variant's axis, which the merge would let override it", () => {
    for (const classes of ["h-12", "size-12", "min-h-12", "md:h-12", "[height:3rem]"]) {
      expect(refusal(planSizeEdit(catalog("Button", { class: classes }), itself())), classes).toBe(
        `its class ${classes} sets its size at the use, which would override the size option`,
      );
    }
    expect(rendered("Button", { size: "lg" }, "h-12")).not.toContain("h-10");
    // The merge is one-way: `size-*` replaces an earlier height, a height does not replace `size-*`.
    expect(rendered("Button", { size: "lg" }, "size-12")).not.toContain("h-10");
    expect(cn("size-10", "h-11")).toBe("size-10 h-11");
    expect(written(planSizeEdit(catalog("Button", { class: "w-full" }), itself()))).toEqual({
      size: "lg",
    });
    expect(rendered("Button", { size: "lg" }, "w-full")).toContain("h-10");
  });

  it("refuses an element without one size variant", () => {
    expect(refusal(planSizeEdit(catalog("CardTitle"), itself()))).toBe(
      "CardTitle has no size option",
    );
    // Field's variant places its children; none of its values sizes the field itself.
    expect(refusal(planSizeEdit(catalog("Field"), itself()))).toBe("Field has no size option");
    expect(refusal(planSizeEdit(intrinsic("button", { class: "h-10" }), itself()))).toBe(
      "it is a plain element with no size option; only its text size can be stepped",
    );
    expect(refusal(planSizeEdit(project("Fancy"), itself()))).toBe(
      "it is the project's own component Fancy, whose classes are not known",
    );
    expect(refusal(planSizeEdit(catalog("Badge"), itself()))).toBe(
      "the classes Badge applies are not known",
    );
    expect(refusal(planSizeEdit(catalog("Button", { size: null }), itself()))).toBe(
      "its size is computed, so the classes Button applies cannot be read",
    );
  });
});

describe("color and size on one element", () => {
  type Planned = ReturnType<typeof classEffectPlan>;
  const colored = (facts: SourceElementFactsV1, pick: ColorPick): Planned =>
    classEffectPlan(facts, (element) => planColorEdit(element, pick));
  const sized = (facts: SourceElementFactsV1, pick: SizePick): Planned =>
    classEffectPlan(facts, (element) => planSizeEdit(element, pick));
  /** A change of string-literal properties, as `properties` writes them. */
  const strings = (
    properties: Readonly<Record<string, string>>,
    content?: string,
  ): ElementChange => ({
    properties: Object.fromEntries(
      Object.entries(properties).map(([name, text]) => [name, { kind: "string" as const, text }]),
    ),
    ...(content === undefined ? {} : { content }),
  });
  /** A change's property texts by name; every class-effect write is a string literal. */
  const texts = (change: ElementChange): Record<string, string> =>
    Object.fromEntries(
      Object.entries(change.properties).map(([name, value]) => {
        if (value.kind !== "string") throw new Error(`${name} is not set to a string`);
        return [name, value.text];
      }),
    );
  /** The plans folded into one change, as the edit round folds its capabilities. */
  const fold = (
    plans: readonly Planned[],
    before: ElementChange = NO_ELEMENT_CHANGE,
  ): ElementChange =>
    plans.reduce((change, plan) => {
      if (plan.kind === "structural" || plan.kind === "move")
        throw new Error("a class effect is no structural change");
      const next = plan.kind === "ready" ? plan.apply(change) : plan;
      if ("kind" in next) throw new Error(`unsupported: ${next.detail}`);
      return next;
    }, before);
  /** Color then size, and size then color. */
  const both = (
    facts: SourceElementFactsV1,
    pick: ColorPick,
    size: SizePick,
    before?: ElementChange,
  ) =>
    [
      fold([colored(facts, pick), sized(facts, size)], before),
      fold([sized(facts, size), colored(facts, pick)], before),
    ] as const;
  const tokens = (change: ElementChange): string[] => texts(change).class!.split(" ").sort();

  it("gives one class value in either order", () => {
    const facts = catalog("CardTitle", { class: "mb-2 text-gray-600" });
    const [colorFirst, sizeFirst] = both(facts, color("red", "same", "text"), text());
    expect(texts(colorFirst)).toEqual({ class: "mb-2 text-red-600 text-xl leading-none" });
    expect(texts(sizeFirst)).toEqual({ class: "mb-2 text-red-600 text-xl leading-none" });
    expect(lowerElementChange(facts, colorFirst)).toEqual([
      {
        kind: "jsx.property.set",
        target: facts.element,
        name: "class",
        valueExpression: '"mb-2 text-red-600 text-xl leading-none"',
      },
    ]);
    const added = both(catalog("CardTitle"), color("red", "mid", "text"), text());
    expect(added.map((change) => Object.keys(change.properties))).toEqual([["class"], ["class"]]);
    expect(tokens(added[0])).toEqual(["leading-none", "text-red-500", "text-xl"]);
    expect(tokens(added[1])).toEqual(["leading-none", "text-red-500", "text-xl"]);
    const replaced = both(
      intrinsic("h2", { class: "text-base md:text-sm bg-green-500 hover:bg-green-600" }),
      color("red", "same"),
      text("smaller"),
    );
    expect(texts(replaced[0])).toEqual({ class: "text-sm md:text-xs bg-red-500 hover:bg-red-600" });
    expect(replaced[1]).toEqual(replaced[0]);
  });

  it("builds on a change that already holds a class and other properties", () => {
    const before = strings({ class: "mb-4 text-gray-600", title: "Orders" }, "Welcome home!");
    const [colorFirst, sizeFirst] = both(
      catalog("CardTitle", { class: "text-gray-600" }),
      color("red", "same", "text"),
      text(),
      before,
    );
    expect(colorFirst).toEqual(
      strings(
        { class: "mb-4 text-red-600 text-xl leading-none", title: "Orders" },
        "Welcome home!",
      ),
    );
    expect(sizeFirst).toEqual(colorFirst);
  });

  it("sets a color variant and a size variant as two properties and no class", () => {
    const destructive = catalog("Button", { variant: "destructive" });
    const [colorFirst, sizeFirst] = both(destructive, themed("primary"), itself());
    expect(texts(colorFirst)).toEqual({ variant: "default", size: "lg" });
    expect(texts(sizeFirst)).toEqual({ variant: "default", size: "lg" });
    const [added] = both(catalog("Button"), color("red"), itself("smaller"));
    expect(texts(added)).toEqual({ class: "bg-red-500 hover:bg-red-500/85", size: "sm" });
    const bigger = both(catalog("Button"), color("red"), text());
    expect(texts(bigger[0])).toEqual({ class: "bg-red-500 hover:bg-red-500/85 text-lg" });
    expect(tokens(bigger[1])).toEqual(tokens(bigger[0]));
  });

  it("leaves the change as it was for a color the element already has", () => {
    const before = strings({ title: "Orders" });
    for (const [facts, pick, token] of [
      [catalog("Button", { class: "bg-red-500" }), color("red"), "bg-red-500"],
      [
        intrinsic("div", { class: "bg-red-200/50 hover:bg-blue-500" }),
        color("red", "same"),
        "bg-red-200/50",
      ],
      [catalog("Button"), themed("primary"), "bg-primary"],
      [
        catalog("Callout", { variant: "warning" }),
        themed("warning", "text"),
        "text-warning-foreground",
      ],
    ] as const) {
      const plan = planColorEdit(facts, pick);
      expect(plan, token).toMatchObject({
        kind: "ready",
        line: expect.stringContaining(`(it already has ${token})`),
        properties: {},
      });
      expect(noteOf(plan)).toBeUndefined();
      expect(fold([colored(facts, pick)], before)).toBe(before);
      expect(lowerElementChange(facts, fold([colored(facts, pick)]))).toEqual([]);
    }
    // A property that already has the value a plan sets is not written again.
    const same = classEffectPlan(catalog("Button", { size: "lg" }), () => ({
      kind: "ready",
      line: "same",
      properties: { size: "lg", variant: "outline" },
    }));
    expect(texts(fold([same]))).toEqual({ variant: "outline" });
  });

  it("plans each write on the element as the change so far leaves it", () => {
    const facts = catalog("Button", { class: "px-8", title: "Save" });
    const overlaid = elementWithChangedProperties(
      facts,
      strings({ class: "px-8 bg-red-500", variant: "outline" }, "Store"),
    );
    expect(overlaid).toEqual({
      ...facts,
      attributes: [
        { name: "title", spreadAfter: false, value: "string", text: "Save" },
        { name: "class", spreadAfter: false, value: "string", text: "px-8 bg-red-500" },
        { name: "variant", spreadAfter: false, value: "string", text: "outline" },
      ],
    });
    // A set property keeps its place before a spread; a new one goes after it.
    const spread = {
      ...facts,
      spread: true,
      attributes: facts.attributes.map((attribute) => ({ ...attribute, spreadAfter: true })),
    };
    expect(
      elementWithChangedProperties(spread, strings({ class: "px-2", variant: "outline" }))
        .attributes,
    ).toEqual([
      { name: "title", spreadAfter: true, value: "string", text: "Save" },
      { name: "class", spreadAfter: true, value: "string", text: "px-2" },
      { name: "variant", spreadAfter: false, value: "string", text: "outline" },
    ]);
    expect(elementWithChangedProperties(facts, NO_ELEMENT_CHANGE)).toBe(facts);
    // The size is planned once on the element as it is, then again under the variant the color set.
    const seen: (string | undefined)[] = [];
    const destructive = catalog("Button", { variant: "destructive" });
    const watching = classEffectPlan(destructive, (element) => {
      const variant = element.attributes.find((row) => row.name === "variant");
      seen.push(variant?.value === "string" ? variant.text : undefined);
      return planSizeEdit(element, text());
    });
    expect(texts(fold([colored(destructive, themed("primary")), watching]))).toEqual({
      variant: "default",
      class: "text-lg",
    });
    expect(seen).toEqual(["destructive", "default"]);
  });

  it("lowers each typed value as its literal and a removal as jsx.property.remove, and plans later writes on the element without the removed property", () => {
    const facts = intrinsic("input", { class: "px-2", hidden: true, title: "Name" });
    const change: ElementChange = {
      properties: {
        class: { kind: "string", text: "px-4" },
        maxlength: { kind: "number", number: -5 },
        required: { kind: "boolean", boolean: false },
        disabled: { kind: "flag" },
        hidden: { kind: "removed" },
      },
    };
    expect(lowerElementChange(facts, change)).toEqual([
      { kind: "jsx.property.set", target: facts.element, name: "class", valueExpression: '"px-4"' },
      { kind: "jsx.property.set", target: facts.element, name: "maxlength", valueExpression: "-5" },
      {
        kind: "jsx.property.set",
        target: facts.element,
        name: "required",
        valueExpression: "false",
      },
      // NF holds a bare attribute as `{true}` and prints it bare.
      {
        kind: "jsx.property.set",
        target: facts.element,
        name: "disabled",
        valueExpression: "true",
      },
      { kind: "jsx.property.remove", target: facts.element, name: "hidden" },
    ]);
    expect(elementWithChangedProperties(facts, change).attributes).toEqual([
      { name: "title", spreadAfter: false, value: "string", text: "Name" },
      { name: "class", spreadAfter: false, value: "string", text: "px-4" },
      { name: "maxlength", spreadAfter: false, value: "number", number: -5 },
      { name: "required", spreadAfter: false, value: "boolean", boolean: false },
      { name: "disabled", spreadAfter: false, value: "boolean", boolean: true },
    ]);
  });

  it("refuses a write that an earlier change of the same request makes unsupported or different", () => {
    const refused = (plan: Planned, before: ElementChange) =>
      plan.kind === "ready" ? plan.apply(before) : plan;
    const set = (properties: Readonly<Record<string, string>>) => strings(properties);
    // A default Button's text is `text-sm`; under size="sm" it is `text-xs`, so one step bigger would write another class than the line says.
    expect(refused(sized(catalog("Button"), text()), set({ size: "sm" }))).toEqual({
      kind: "unsupported",
      detail: "another change of the same request alters what it would write",
    });
    expect(refused(sized(catalog("Button"), itself()), set({ class: "h-12" }))).toEqual({
      kind: "unsupported",
      detail: "its class h-12 sets its size at the use, which would override the size option",
    });
    expect(refused(colored(catalog("Button"), color("red")), set({ class: "bg-brand" }))).toEqual({
      kind: "unsupported",
      detail: "its class bg-brand may set the background color in a way that cannot be read",
    });
    // A property an earlier change removes is not written back.
    expect(
      refused(colored(intrinsic("p", { class: "px-2" }), color("red")), {
        properties: { class: { kind: "removed" } },
      }),
    ).toEqual({ kind: "unsupported", detail: "another change already removes class" });
  });

  it("holds because no variant prop of a catalog component carries both a color and a size class", () => {
    // A prop that set both would make a size write depend on the color's variant; such a write is refused, not made (above).
    const colors: readonly ClassRole[] = ["background-color", "text-color", "border-color"];
    for (const [name, entry] of Object.entries(CATALOG_COMPONENT_CLASSES)) {
      for (const [prop, values] of Object.entries(entry!.variants)) {
        const roles = Object.values(values)
          .flatMap((classes) => classes.split(/\s+/u))
          .flatMap((token): readonly ClassRole[] => {
            const role = classRoleOf(token);
            return role?.unread ?? (role?.role === undefined ? [] : [role.role]);
          });
        expect(
          roles.some((role) => colors.includes(role)) &&
            roles.some((role) => role === "font-size" || role === "element-size"),
          `${name}.${prop}`,
        ).toBe(false);
      }
    }
  });
});

describe("every planned write, rendered through the catalog's merge", () => {
  const COLORS: readonly ClassRole[] = ["background-color", "text-color", "border-color"];
  /** The rendered classes that set none of `roles`, sorted. */
  const outside = (tokens: readonly string[], roles: readonly ClassRole[]): string[] =>
    tokens
      .filter((token) => {
        const role = classRoleOf(token);
        return !(role?.unread ?? (role?.role === undefined ? [] : [role.role])).some((set) =>
          roles.includes(set),
        );
      })
      .sort();
  const backgrounds = Object.entries(CATALOG_THEME_COLORS).flatMap(([name, row]) =>
    row.background === undefined ? [] : [name],
  );
  const plans: readonly (readonly [
    string,
    (facts: SourceElementFactsV1) => ClassEffectPlan,
    readonly ClassRole[],
  ])[] = [
    ...(["background", "text", "border"] as const).map(
      (role) =>
        [
          `${role} red`,
          (facts: SourceElementFactsV1) => planColorEdit(facts, color("red", "mid", role)),
          [`${role}-color`],
        ] as const,
    ),
    ...backgrounds.map(
      (name) =>
        [
          `background ${name}`,
          (facts: SourceElementFactsV1) => planColorEdit(facts, themed(name)),
          ["background-color"],
        ] as const,
    ),
    ...(["bigger", "smaller"] as const).flatMap((direction) =>
      ([1, 3] as const).map(
        (steps) =>
          [
            `text ${steps} ${direction}`,
            (facts: SourceElementFactsV1) => planSizeEdit(facts, text(direction, steps)),
            ["font-size"],
          ] as const,
      ),
    ),
  ];

  it("changes no effective class outside the edited role, for every component, variant value and planner", () => {
    const written = { class: 0, variant: 0 };
    for (const name of Object.keys(CATALOG_COMPONENT_CLASSES))
      for (const values of combinations(name)) {
        // Without a class at the use, and with one whose line height is the element's own.
        for (const use of ["", "leading-tight mb-2"])
          for (const [what, plan, roles] of plans) {
            const planned = plan(catalog(name, use === "" ? values : { ...values, class: use }));
            if (planned.kind !== "ready" || Object.keys(planned.properties).length === 0) continue;
            const { class: after = use, ...props } = planned.properties;
            const swapped = Object.keys(props).length > 0;
            written[swapped ? "variant" : "class"] += 1;
            // A variant swap brings the colors made for its background, and nothing else.
            const edited = swapped ? COLORS : roles;
            expect(
              outside(rendered(name, { ...values, ...props }, after), edited),
              `${name} ${JSON.stringify(values)} class="${use}" ${what}: ${JSON.stringify(planned.properties)}`,
            ).toEqual(outside(rendered(name, values, use), edited));
          }
      }
    expect(written.class).toBeGreaterThan(500);
    expect(written.variant).toBeGreaterThan(10);
  });

  it("writes an element size as one other value of the size variant and no class, leaving every color, for every component and variant value", () => {
    let checked = 0;
    for (const name of Object.keys(CATALOG_COMPONENT_CLASSES))
      for (const values of combinations(name)) {
        for (const direction of ["bigger", "smaller"] as const)
          for (const steps of [1, 3] as const) {
            const planned = planSizeEdit(catalog(name, values), itself(direction, steps));
            if (planned.kind !== "ready") continue;
            const [[prop, value], ...rest] = Object.entries(planned.properties) as [
              [string, string],
            ];
            expect(
              [rest, prop === "class", value === values[prop]],
              `${name} ${JSON.stringify(values)}`,
            ).toEqual([[], false, false]);
            expect(Object.keys(CATALOG_COMPONENT_CLASSES[name]!.variants[prop]!), name).toContain(
              value,
            );
            const colors = (tokens: readonly string[]): string[] =>
              tokens.filter((token) => !outside([token], COLORS).includes(token));
            expect(
              colors(rendered(name, { ...values, [prop]: value })),
              `${name} ${JSON.stringify(values)} ${steps} ${direction}`,
            ).toEqual(colors(rendered(name, values)));
            checked += 1;
          }
      }
    expect(checked).toBeGreaterThan(10);
  });
});

describe("what cannot be read is unsupported", () => {
  const plans = (facts: SourceElementFactsV1): string[] =>
    [
      planColorEdit(facts, color("red")),
      planSizeEdit(facts, text()),
      planSizeEdit(facts, itself()),
    ].map(refusal);

  it("refuses a spread, a class that is not a string literal, a classList, as on a catalog component, and an inline style", () => {
    expect(
      plans(
        element(
          { kind: "catalog", tag: "Button", component: "Button" },
          { class: "bg-green-500 text-sm" },
          true,
        ),
      ),
    ).toEqual(
      Array(3).fill("it spreads properties, so its classes cannot be read from its source"),
    );
    expect(plans(catalog("Button", { class: null }))).toEqual(
      Array(3).fill("its class is computed, not written as one literal text"),
    );
    expect(plans(intrinsic("div", { class: true }))).toEqual(
      Array(3).fill("its class is computed, not written as one literal text"),
    );
    expect(plans(catalog("Button", { class: "bg-green-500 text-sm", classList: null }))).toEqual(
      Array(3).fill("it also sets classes through classList, which cannot be read from its source"),
    );
    expect(plans(catalog("Button", { class: "bg-green-500 text-sm", as: "a" }))).toEqual(
      Array(3).fill(
        "it renders Button as another element or component, so its classes may land elsewhere",
      ),
    );
    expect(
      written(planColorEdit(project("Fancy", { class: "bg-green-500", as: "a" }), color("red"))),
    ).toEqual({ class: "bg-red-500" });
    // An inline style may set any of them, as a literal or computed.
    for (const style of ["color: red", null]) {
      expect(plans(intrinsic("div", { class: "bg-green-500 text-sm", style }))).toEqual(
        Array(3).fill(
          "it has an inline style, which may set its colors and sizes and cannot be read",
        ),
      );
    }
  });

  it("refuses a background color under a gradient or an image, which would paint over it", () => {
    for (const [classes, token] of [
      ["bg-linear-to-r from-blue-500 to-green-500", "bg-linear-to-r"],
      ["bg-green-500 md:bg-[url(/a.png)]", "md:bg-[url(/a.png)]"],
    ] as const) {
      expect(
        refusal(planColorEdit(intrinsic("div", { class: classes }), color("red"))),
        classes,
      ).toBe(`its class ${token} paints a gradient or an image over its background color`);
    }
    expect(
      written(
        planColorEdit(
          intrinsic("div", { class: "bg-linear-to-r text-gray-600" }),
          color("red", "same", "text"),
        ),
      ),
    ).toEqual({ class: "bg-linear-to-r text-red-600" });
    expect(
      written(
        planColorEdit(intrinsic("div", { class: "bg-cover bg-none bg-green-500" }), color("red")),
      ),
    ).toEqual({ class: "bg-cover bg-none bg-red-500" });
  });

  it("refuses a class at the use that may set the edited role in a way the role module cannot read", () => {
    expect(
      refusal(
        planColorEdit(intrinsic("div", { class: "bg-green-500 [background:red]" }), color("red")),
      ),
    ).toBe("its class [background:red] may set the background color in a way that cannot be read");
    expect(refusal(planColorEdit(intrinsic("div", { class: "bg-[red]" }), color("red")))).toContain(
      "bg-[red]",
    );
    expect(
      refusal(
        planSizeEdit(intrinsic("p", { class: "text-lg text-[clamp(1rem,2vw,2rem)]" }), text()),
      ),
    ).toBe(
      "its class text-[clamp(1rem,2vw,2rem)] may set the text size in a way that cannot be read",
    );
    // An unread token of another role does not block the edit.
    expect(
      written(
        planColorEdit(intrinsic("div", { class: "bg-green-500 [font-size:20px]" }), color("red")),
      ),
    ).toEqual({ class: "bg-red-500 [font-size:20px]" });
  });

  it("reads a color name the catalog theme does not define as unread", () => {
    // `bg-brand` is a color only if the app's theme defines it; `text-brand` may also be a font size.
    expect(refusal(planColorEdit(intrinsic("div", { class: "bg-brand" }), color("red")))).toBe(
      "its class bg-brand may set the background color in a way that cannot be read",
    );
    expect(
      refusal(planColorEdit(intrinsic("p", { class: "text-brand" }), color("red", "mid", "text"))),
    ).toContain("text-brand");
    expect(refusal(planSizeEdit(intrinsic("p", { class: "text-lg text-brand" }), text()))).toBe(
      "its class text-brand may set the text size in a way that cannot be read",
    );
    expect(written(planColorEdit(intrinsic("p", { class: "text-brand" }), color("red")))).toEqual({
      class: "text-brand bg-red-500",
    });
    expect(
      find(read(intrinsic("p", { class: "hover:text-brand/50" })), "hover:text-brand/50")!.role,
    ).toEqual({
      unread: ["text-color", "font-size"],
      variants: "hover:",
      modifier: "50",
      important: false,
    });
    expect(
      find(read(intrinsic("p", { class: "border-brand" })), "border-brand")!.role,
    ).toMatchObject({ unread: ["border-color"] });
    // Every color name in a catalog component's own classes is one the theme defines.
    for (const [name, entry] of Object.entries(CATALOG_COMPONENT_CLASSES)) {
      const classes = [
        entry!.base,
        ...Object.values(entry!.variants).flatMap((values) => Object.values(values)),
      ].join(" ");
      for (const row of read(intrinsic("div", { class: classes })))
        expect(
          classRoleOf(row.token)?.role !== undefined && row.role?.unread !== undefined,
          `${name}: ${row.token}`,
        ).toBe(false);
    }
  });

  it("refuses to add a class where the component's own classes are not known", () => {
    expect(refusal(planColorEdit(project("Fancy", { class: "p-2" }), color("red")))).toBe(
      "it is the project's own component Fancy, whose classes are not known",
    );
    expect(
      refusal(planColorEdit(element({ kind: "unknown", tag: "Parts.Row" }), color("red"))),
    ).toBe("its tag Parts.Row is not a component whose classes are known");
    expect(refusal(planColorEdit(catalog("Badge"), color("red")))).toBe(
      "the classes Badge applies are not known",
    );
  });

  it("refuses a variant prop it must read that is not a declared string literal", () => {
    // `variant={null}` is an expression: the component then applies no variant class at all.
    expect(refusal(planColorEdit(catalog("Button", { variant: null }), color("red")))).toBe(
      "its variant is computed, so the classes Button applies cannot be read",
    );
    expect(refusal(planColorEdit(catalog("Button", { variant: true }), color("red")))).toBe(
      "its variant is computed, so the classes Button applies cannot be read",
    );
    expect(refusal(planColorEdit(catalog("Button", { variant: "loud" }), color("red")))).toBe(
      'its variant "loud" is not one Button declares',
    );
    expect(refusal(planSizeEdit(catalog("CardTitle", { class: "p-2" }), text()))).not.toContain(
      "computed",
    );
    expect(refusal(planSizeEdit(catalog("Button", { size: null, class: "p-2" }), text()))).toBe(
      "its size is computed, so the classes Button applies cannot be read",
    );
  });

  it("refuses a role set more than once or marked important", () => {
    expect(
      refusal(planColorEdit(intrinsic("div", { class: "bg-green-500 bg-blue-500" }), color("red"))),
    ).toBe("it sets its background color more than once (bg-green-500, bg-blue-500)");
    expect(
      refusal(planColorEdit(intrinsic("div", { class: "!bg-green-500" }), color("red"))),
    ).toContain("marked important");
    expect(refusal(planSizeEdit(intrinsic("p", { class: "text-lg!" }), text()))).toContain(
      "marked important",
    );
  });
});

describe("hide and show", () => {
  /** The facts with `hidden` written as given: a literal, an expression (`null`), and whether a spread follows it. */
  const withHidden = (
    facts: SourceElementFactsV1,
    hidden: boolean | string | null,
    spreadAfter = false,
  ): SourceElementFactsV1 => ({
    ...facts,
    spread: facts.spread || spreadAfter,
    attributes: [
      ...facts.attributes,
      hidden === null
        ? { name: "hidden", spreadAfter, value: "expression" }
        : typeof hidden === "boolean"
          ? { name: "hidden", spreadAfter, value: "boolean", boolean: hidden }
          : { name: "hidden", spreadAfter, value: "string", text: hidden },
    ],
  });
  const outcome = (plan: VisibilityPlan) =>
    plan.kind === "ready" ? { line: plan.line, properties: plan.properties } : plan.detail;
  const hide = (facts: SourceElementFactsV1) => outcome(planHideEdit(facts));
  const show = (facts: SourceElementFactsV1) => outcome(planShowEdit(facts));

  it("hides an HTML element with the bare hidden attribute over its display classes, and a hidden={false} too", () => {
    const flag = { line: "hide (hidden attribute)", properties: { hidden: { kind: "flag" } } };
    expect(hide(intrinsic("div", { class: "flex gap-2" }))).toEqual(flag);
    expect(hide(intrinsic("section"))).toEqual(flag);
    expect(hide(withHidden(intrinsic("div"), false))).toEqual(flag);
    // A display class beside class hidden may win over it in the stylesheet; the attribute wins by its important rule.
    expect(hide(intrinsic("span", { class: "hidden inline-flex" }))).toEqual(flag);
  });

  it("adds class hidden last on a catalog component that merges the caller's class last, which the merge lets win over its own display", () => {
    expect(hide(catalog("Button"))).toEqual({
      line: "hide (class hidden)",
      properties: { class: { kind: "string", text: "hidden" } },
    });
    expect(hide(catalog("Button", { class: "px-8 flex" }))).toEqual({
      line: "hide (class hidden)",
      properties: { class: { kind: "string", text: "px-8 flex hidden" } },
    });
    // The merge keeps the last display class: a hidden before another moves to the end.
    expect(hide(catalog("Button", { class: "hidden flex" }))).toEqual({
      line: "hide (class hidden)",
      properties: { class: { kind: "string", text: "flex hidden" } },
    });
    expect(rendered("Button", {}, "hidden flex")).not.toContain("hidden");
    // The catalog's merge drops the component's `inline-flex` and the use's `flex` for the added class.
    const merged = rendered("Button", {}, "px-8 flex hidden");
    expect(merged).toContain("hidden");
    expect(merged.filter((token) => ["inline-flex", "flex"].includes(token))).toEqual([]);
  });

  it("is already hidden only by the flag, hidden={true} or the written class, and says so with nothing to write", () => {
    const already = { line: "hide (it is already hidden)", properties: {} };
    expect(hide(intrinsic("div", { hidden: true }))).toEqual(already);
    expect(hide(intrinsic("div", { class: "p-2 hidden" }))).toEqual(already);
    expect(hide(withHidden(intrinsic("div", { class: "hidden" }), false))).toEqual(already);
    expect(hide(catalog("Button", { class: "hidden px-8" }))).toEqual(already);
    expect(hide(catalog("Button", { class: "flex px-8 hidden" }))).toEqual(already);
    // Any text value of hidden hides it; until-found until a search finds it, which the line names.
    expect(hide(withHidden(intrinsic("div"), ""))).toEqual(already);
    expect(hide(withHidden(intrinsic("div"), "until-found"))).toEqual({
      line: 'hide (it is already hidden, until a search finds it: hidden="until-found")',
      properties: {},
    });
    // A component's `hidden` property is not what the classifier writes on it: the class is added.
    expect(hide(withHidden(catalog("Button"), true))).toEqual({
      line: "hide (class hidden)",
      properties: { class: { kind: "string", text: "hidden" } },
    });
    // What is otherwise unsupported is never said to be hidden already.
    expect(hide(intrinsic("div", { hidden: true, class: "md:flex" }))).toBe(
      "its class md:flex sets how it displays under md, so whether it shows there cannot be read from its source",
    );
  });

  it("refuses what it cannot read: a spread after hidden, a computed hidden, class or classList, an inline style, and as on a catalog component", () => {
    for (const plan of [hide, show]) {
      expect(plan(withHidden(intrinsic("div"), true, true))).toBe(
        "a spread after its hidden may set it again",
      );
      expect(plan(withHidden(intrinsic("div"), null))).toBe(
        "its hidden is computed, so whether it is hidden cannot be read from its source",
      );
      expect(
        plan({
          ...intrinsic("div"),
          attributes: [{ name: "hidden", spreadAfter: false, value: "number", number: 0 }],
        }),
      ).toBe("its hidden is a number, so whether it is hidden cannot be read from its source");
      expect(plan(element({ kind: "intrinsic", tag: "div" }, { hidden: true }, true))).toBe(
        "it spreads properties, so its classes cannot be read from its source",
      );
      expect(plan(intrinsic("div", { hidden: true, class: null }))).toBe(
        "its class is computed, not written as one literal text",
      );
      expect(plan(catalog("Button", { class: "hidden", classList: null }))).toBe(
        "it also sets classes through classList, which cannot be read from its source",
      );
      expect(plan(intrinsic("div", { hidden: true, style: "display: flex" }))).toBe(
        "it has an inline style, which may set its colors and sizes and cannot be read",
      );
      expect(plan(catalog("Button", { class: "hidden", as: "a" }))).toBe(
        "it renders Button as another element or component, so its classes may land elsewhere",
      );
    }
  });

  it("refuses a display class with variants, marked important or arbitrary, at the use or the component's own; hide reads a hidden with variants as no override", () => {
    expect(hide(intrinsic("div", { class: "hidden md:flex" }))).toBe(
      "its class md:flex sets how it displays under md, so whether it shows there cannot be read from its source",
    );
    expect(hide(catalog("Button", { class: "!flex" }))).toBe(
      "its class !flex sets how it displays and is marked important, so whether it shows cannot be read from its source",
    );
    expect(hide(intrinsic("div", { class: "[display:grid]" }))).toBe(
      "its class [display:grid] sets how it displays in a way that cannot be read",
    );
    expect(hide(catalog("SidebarRail"))).toBe(
      "its class sm:flex sets how it displays under sm, so whether it shows there cannot be read from its source",
    );
    // `md:hidden` only hides it in more places; show would leave it hidden there.
    expect(hide(intrinsic("div", { class: "md:hidden" }))).toEqual({
      line: "hide (hidden attribute)",
      properties: { hidden: { kind: "flag" } },
    });
    expect(show(intrinsic("div", { class: "hidden md:hidden" }))).toBe(
      "its class md:hidden sets how it displays under md, so whether it shows there cannot be read from its source",
    );
    expect(show(intrinsic("div", { hidden: true, class: "md:flex" }))).toBe(
      "its class md:flex sets how it displays under md, so whether it shows there cannot be read from its source",
    );
  });

  it("refuses a project component, an unknown tag and a catalog component whose classes are not known", () => {
    for (const plan of [hide, show]) {
      expect(plan(project("Panel", { class: "hidden" }))).toBe(
        "it is the project's own component Panel; the classifier hides and shows only an HTML element, or a catalog component that applies a class given at its use",
      );
      expect(plan(element({ kind: "unknown", tag: "Parts.Row" }))).toBe(
        "its tag Parts.Row is neither an HTML element nor a catalog component, so the classifier cannot hide or show it",
      );
      expect(plan(catalog("Badge", { class: "hidden" }))).toBe(
        "the classes Badge applies are not known",
      );
    }
    // A class that reaches only part of what the component renders cannot hide it; showing removes the class as written.
    expect(hide(catalog("DialogContent"))).toBe(
      "DialogContent renders more than the part its class reaches, such as a backdrop or a wrapper, so a hidden class would hide only part of it",
    );
    expect(hide(catalog("AccordionTrigger"))).toContain("would hide only part of it");
    expect(show(catalog("DialogContent", { class: "hidden" }))).toEqual({
      line: "show (removes class hidden)",
      properties: { class: { kind: "removed" } },
    });
    // The table says whether a component merges the caller's class last; every component it lists does today.
    expect(
      Object.values(CATALOG_COMPONENT_CLASSES).every((entry) => entry!.mergesCallerClassLast),
    ).toBe(true);
  });

  it("shows by removing the hidden attribute and the hidden class at the use, and never says an element is shown already", () => {
    expect(show(intrinsic("div", { hidden: true }))).toEqual({
      line: "show (removes the hidden attribute)",
      properties: { hidden: { kind: "removed" } },
    });
    expect(show(withHidden(intrinsic("div"), "until-found"))).toEqual({
      line: "show (removes the hidden attribute)",
      properties: { hidden: { kind: "removed" } },
    });
    expect(show(intrinsic("div", { class: "p-2 hidden flex" }))).toEqual({
      line: "show (removes class hidden)",
      properties: { class: { kind: "string", text: "p-2 flex" } },
    });
    expect(show(intrinsic("div", { hidden: true, class: "hidden" }))).toEqual({
      line: "show (removes the hidden attribute and class hidden)",
      properties: { hidden: { kind: "removed" }, class: { kind: "removed" } },
    });
    expect(show(catalog("Button", { class: "hidden px-8" }))).toEqual({
      line: "show (removes class hidden)",
      properties: { class: { kind: "string", text: "px-8" } },
    });
    const nothing =
      "nothing written in its source hides it (no hidden attribute or hidden class), so the classifier cannot tell what hides it";
    expect(show(intrinsic("div", { class: "flex" }))).toBe(nothing);
    expect(show(withHidden(intrinsic("div"), false))).toBe(nothing);
    expect(show(catalog("Button"))).toBe(nothing);
    expect(show(withHidden(catalog("Button", { class: "hidden" }), true))).toBe(
      "it also has a hidden property, which the classifier does not change on a component",
    );
    // A class that keeps it unseen in another way stays, so show would not show it.
    for (const token of ["invisible", "sr-only", "opacity-0"]) {
      expect(show(intrinsic("div", { hidden: true, class: `p-2 ${token}` }))).toBe(
        `its class ${token} also keeps it from being seen, and show removes only what hides it`,
      );
    }
    expect(show(intrinsic("div", { hidden: true, class: "md:opacity-0" }))).toEqual({
      line: "show (removes the hidden attribute)",
      properties: { hidden: { kind: "removed" } },
    });
  });

  it("composes with an earlier change: a class it builds on, a hidden it does not write twice, and a class removed before it", () => {
    const button = catalog("Button", { class: "px-8" });
    const colored = classEffectPlan(button, (facts) => planColorEdit(facts, color("red")));
    if (colored.kind !== "ready") throw new Error("color unsupported");
    const first = colored.apply(NO_ELEMENT_CHANGE) as ElementChange;
    const hidden = visibilityEffectPlan(button, planHideEdit);
    if (hidden.kind !== "ready") throw new Error("hide unsupported");
    expect(hidden.apply(first)).toEqual({
      properties: { class: { kind: "string", text: "px-8 bg-red-500 hover:bg-red-500/85 hidden" } },
    });
    const div = intrinsic("div");
    const flagged = visibilityEffectPlan(div, planHideEdit);
    if (flagged.kind !== "ready") throw new Error("hide unsupported");
    expect(flagged.apply({ properties: { hidden: { kind: "boolean", boolean: false } } })).toEqual({
      kind: "unsupported",
      detail: "another change already sets hidden",
    });
    expect(hidden.apply({ properties: { class: { kind: "removed" } } })).toEqual({
      kind: "unsupported",
      detail: "another change already removes class",
    });
    // The flag is the bare attribute; a removal is jsx.property.remove.
    expect(lowerElementChange(div, flagged.apply(NO_ELEMENT_CHANGE) as ElementChange)).toEqual([
      { kind: "jsx.property.set", target: div.element, name: "hidden", valueExpression: "true" },
    ]);
    const shown = visibilityEffectPlan(intrinsic("div", { hidden: true }), planShowEdit);
    if (shown.kind !== "ready") throw new Error("show unsupported");
    expect(lowerElementChange(div, shown.apply(NO_ELEMENT_CHANGE) as ElementChange)).toEqual([
      { kind: "jsx.property.remove", target: div.element, name: "hidden" },
    ]);
  });
});
