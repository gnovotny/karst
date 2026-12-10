import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  CATALOG_COMPONENT_CLASSES,
  CATALOG_COMPONENT_ROOTS,
  CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE,
} from "../src/component-classes.gen";
import { CATALOG_THEME_COLOR_NAMES, CATALOG_THEME_COLORS } from "../src/theme-colors";

const source = (path: string): string =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

describe("catalog component classes", () => {
  it("reads Button's base, variants and defaults as its recipe writes them", () => {
    const button = CATALOG_COMPONENT_CLASSES.Button!;
    const written = source("solid/ui/button.tsx");
    expect(Object.keys(button.variants)).toEqual(["variant", "size"]);
    expect(Object.keys(button.variants.variant!)).toEqual([
      "default",
      "destructive",
      "outline",
      "secondary",
      "ghost",
      "link",
      "unstyled",
    ]);
    expect(Object.keys(button.variants.size!)).toEqual([
      "xs",
      "sm",
      "default",
      "lg",
      "icon-xs",
      "icon-sm",
      "icon",
      "icon-lg",
    ]);
    expect(button.variants.variant!.default).toBe(
      "rounded-md border border-transparent bg-primary text-primary-foreground hover:bg-primary/85 active:scale-[0.965]",
    );
    expect(button.variants.size!.sm).toBe(
      "h-8 px-[11px] text-xs [&_svg:not([class*='size-'])]:size-3.5",
    );
    expect(button.defaults).toEqual({ variant: "default", size: "default" });
    expect(button.mergesCallerClassLast).toBe(true);
    expect(button.base).toMatch(/^inline-flex .*\btext-base\b/u);
    // The base is written as a list of class groups; the reading joins them in order.
    const baseList = /cva\(\s*\[([\s\S]*?)\],\s*\{/u.exec(written)?.[1] ?? "";
    const groups = [...baseList.matchAll(/"([^"]*)"/gu)].map((match) => match[1]);
    expect(groups.length).toBeGreaterThan(1);
    expect(groups.join(" ")).toBe(button.base);
    for (const classes of Object.values(button.variants).flatMap((values) =>
      Object.values(values),
    )) {
      expect(written).toContain(JSON.stringify(classes));
    }
  });

  it("reads CardTitle's one class string", () => {
    expect(CATALOG_COMPONENT_CLASSES.CardTitle).toEqual({
      component: "CardTitle",
      base: "text-lg font-semibold leading-none tracking-tight",
      variants: {},
      defaults: {},
      mergesCallerClassLast: true,
      callerClassOnRoot: true,
    });
    expect(source("solid/ui/card.tsx")).toContain(
      '"text-lg font-semibold leading-none tracking-tight"',
    );
  });

  it("says whether the caller's class is on what the component renders: not under a portal with a backdrop, or inside a wrapper", () => {
    expect(CATALOG_COMPONENT_CLASSES.Button!.callerClassOnRoot).toBe(true);
    // A portal holding a backdrop around the content, and a heading wrapped around the trigger button.
    for (const name of [
      "DialogContent",
      "AlertDialogContent",
      "DrawerContent",
      "AccordionTrigger",
    ]) {
      expect(CATALOG_COMPONENT_CLASSES[name]?.callerClassOnRoot, name).toBe(false);
    }
    expect(source("solid/ui/dialog.tsx")).toMatch(/<DialogPrimitive\.Portal>\s*<DialogOverlay\b/u);
  });

  it("reads a lazy facade's export from its implementation module", () => {
    expect(source("solid/ui/date-picker.tsx")).toContain('lazyExport(module, "DatePicker")');
    expect(CATALOG_COMPONENT_CLASSES.DatePicker?.base).toBe("grid gap-2");
    expect(source("solid/ui/date-picker-impl.tsx")).toContain('cn("grid gap-2", props.class)');
  });

  it("lists a component whose children reach one host tag or one unstyled primitive, and no other", () => {
    const once = new Set(CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE);
    expect(once.size).toBe(CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE.length);
    // A spread onto one host tag, one `props.children` read, a Kobalte part read from its source,
    // an alias of one, a primitive told `as` a component that renders them once, `Dynamic` with
    // the caller's `as` and a fallback tag, Kobalte's `children()` helper rendered once, a
    // collection provider, a menu's exclusive `Show` branches, a function child's ternary, and the
    // exclusive `Match`es of a `Switch`.
    for (const name of [
      "Card",
      "Button",
      "DialogContent",
      "PopoverTrigger",
      "IconButton",
      "Text",
      "Toggle",
      "SelectValue",
      "Tabs",
      "ToggleGroup",
      "DropdownMenu",
      "MenubarContent",
      "Resizable",
      "Sidebar",
      // Exclusive `Show` branches: a Kobalte `Polymorphic` and a tooltip trigger, each given
      // `as="button"` with the caller's `as` spread over it.
      "SidebarMenuButton",
    ])
      expect(once.has(name), name).toBe(true);
    // Children that feed a per-item render or a presence wrapper are not proven; a part that
    // writes its own content (a value label) or an element given JSX children of its own (a
    // spinner's circle, a checkbox's indicator) never shows the caller's.
    for (const name of [
      "DataTable",
      "Motion",
      "Presence",
      "SliderValueLabel",
      "ProgressValueLabel",
      "Spinner",
      "Checkbox",
    ])
      expect(once.has(name), name).toBe(false);
  });
});

describe("catalog component roots and children elements", () => {
  const plain = (tag: string) => ({
    rootTag: tag,
    rootPolymorphic: false,
    childrenTag: tag,
    childrenPolymorphic: false,
  });
  const polymorphic = (tag: string) => ({
    rootTag: tag,
    rootPolymorphic: true,
    childrenTag: tag,
    childrenPolymorphic: true,
  });

  it("reads a host tag root and one reached through Kobalte's source", () => {
    expect(source("solid/ui/card.tsx")).toMatch(
      /const Card: [^\n]*\n[^\n]*\n  return \(\n    <div\n/u,
    );
    expect(CATALOG_COMPONENT_ROOTS.Card).toEqual({ component: "Card", ...plain("div") });
    // `Button.Root` renders `<Polymorphic as="button">`, and Button spreads the caller's `as` onto it.
    expect(CATALOG_COMPONENT_ROOTS.Button).toEqual({
      component: "Button",
      ...polymorphic("button"),
    });
    // An alias of a Kobalte part that renders `Button.Root`.
    expect(CATALOG_COMPONENT_ROOTS.DialogTrigger).toEqual({
      component: "DialogTrigger",
      ...polymorphic("button"),
    });
  });

  it("reads where children land when that is not the root", () => {
    // `<div><table {...others} /></div>`.
    expect(CATALOG_COMPONENT_ROOTS.Table).toEqual({
      component: "Table",
      rootTag: "div",
      rootPolymorphic: false,
      childrenTag: "table",
      childrenPolymorphic: false,
    });
    // `<Header class="flex"><Trigger {...others}>{props.children}</Trigger></Header>`: an `h3`, and the
    // caller's `as` reaches the Kobalte button.
    expect(CATALOG_COMPONENT_ROOTS.AccordionTrigger).toEqual({
      component: "AccordionTrigger",
      rootTag: "h3",
      rootPolymorphic: false,
      childrenTag: "button",
      childrenPolymorphic: true,
    });
    // A portal under `Show` has no root here, but the content element is read.
    expect(CATALOG_COMPONENT_ROOTS.DialogContent).toEqual({
      component: "DialogContent",
      childrenTag: "div",
      childrenPolymorphic: false,
    });
  });

  it("has no tag for an element rendered elsewhere, only sometimes, or through unread code", () => {
    // A root that renders no element of its own: its use's root is the trigger it is given.
    expect(CATALOG_COMPONENT_ROOTS.Tooltip).toBeUndefined();
    // An `as` that names a component renders that component's root: FormCheckbox is a Field, and
    // IconButton the Button its tooltip trigger renders, beside the portalled content.
    expect(CATALOG_COMPONENT_ROOTS.FormCheckbox).toEqual({
      component: "FormCheckbox",
      rootTag: "div",
      rootPolymorphic: false,
    });
    expect(CATALOG_COMPONENT_ROOTS.IconButton).toEqual({
      component: "IconButton",
      rootTag: "button",
      rootPolymorphic: false,
      childrenTag: "button",
      childrenPolymorphic: false,
    });
    // `Dynamic` given the caller's `as` or "p": Text's `as` takes only tags, so `p`, polymorphic.
    expect(CATALOG_COMPONENT_ROOTS.Text).toEqual({ component: "Text", ...polymorphic("p") });
    // Kobalte's Checkbox renders its children through a `children()` helper in a fragment.
    expect(CATALOG_COMPONENT_ROOTS.Checkbox).toEqual({
      component: "Checkbox",
      rootTag: "div",
      rootPolymorphic: true,
    });
    for (const [name, row] of Object.entries(CATALOG_COMPONENT_ROOTS)) {
      expect(row!.component, name).toBe(name);
      expect(row!.rootTag === undefined, name).toBe(row!.rootPolymorphic === undefined);
      expect(row!.childrenTag === undefined, name).toBe(row!.childrenPolymorphic === undefined);
      expect(row!.rootTag !== undefined || row!.childrenTag !== undefined, name).toBe(true);
    }
  });
});

describe("catalog theme colors", () => {
  const theme = source("theme.css");
  const defined = new Set(
    [...theme.slice(theme.indexOf("@theme {")).matchAll(/--color-([\w-]+):/gu)].map(
      (match) => match[1]!,
    ),
  );
  /**
   * The lightness of each variable in the light block and in the dark one. A translucent color
   * (`--accent`, `--border`) shows the page through it, so its lightness is blended over the page's.
   */
  const lightness = [
    theme.slice(theme.indexOf(":root {"), theme.indexOf("\n.dark,")),
    theme.slice(theme.indexOf("\n.dark,"), theme.indexOf("@theme {")),
  ].map((block) => {
    const colors = [...block.matchAll(/--([\w-]+): oklch\(([\d.]+) [^/)]*(?:\/ ([\d.]+))?\)/gu)];
    const page = Number(colors.find((match) => match[1] === "background")![2]);
    return new Map(
      colors.map((match) => [match[1]!, page + (Number(match[2]) - page) * Number(match[3] ?? 1)]),
    );
  });

  it("lists exactly the color names the theme defines", () => {
    expect(CATALOG_THEME_COLOR_NAMES).toEqual([...defined]);
  });

  it("describes only colors the theme defines and names only tokens it defines", () => {
    for (const [name, { description, ...tokens }] of Object.entries(CATALOG_THEME_COLORS)) {
      expect(defined, name).toContain(name);
      expect(description, name).toMatch(/^\S[^\n]*\S$/u);
      expect(Object.keys(tokens).length, name).toBeGreaterThan(0);
      for (const token of Object.values(tokens))
        expect(defined, `${name}: ${token}`).toContain(token);
    }
    expect(CATALOG_THEME_COLORS).not.toHaveProperty("sidebar-primary-foreground");
  });

  it("offers as text only a token that stands out from the page background in both themes", () => {
    expect(lightness.map((block) => block.get("background"))).toEqual([0.965, 0.212]);
    for (const [name, { text }] of Object.entries(CATALOG_THEME_COLORS)) {
      if (text === undefined) continue;
      for (const block of lightness)
        expect(
          Math.abs(block.get(text)! - block.get("background")!),
          `${name}: text-${text}`,
        ).toBeGreaterThan(0.2);
    }
    // The surface colors are near the page background, so their own name is not a text color.
    for (const surface of ["secondary", "muted", "accent", "info", "success", "warning", "error"]) {
      expect(CATALOG_THEME_COLORS[surface]!.text, surface).not.toBe(surface);
      expect(
        lightness.some((block) => Math.abs(block.get(surface)! - block.get("background")!) < 0.2),
        surface,
      ).toBe(true);
    }
  });
});
