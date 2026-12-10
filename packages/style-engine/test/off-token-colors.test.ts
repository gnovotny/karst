import { describe, expect, test } from "vitest";
import {
  isOffTokenColorCandidate,
  offTokenDiagnostics,
  offTokenFileOf,
  offTokenThemeOf,
  OFF_TOKEN_FILE_LIMIT,
} from "../src/off-token-colors";
import { parseCssGraph } from "../src/css-graph";
import type { ResolvedCssClosure } from "../src/resolver";

describe("KST_OFF_TOKEN_COLOR off-token color classification", () => {
  test("palette steps and arbitrary color literals on color utilities are off-token, with variants and modifiers", () => {
    for (const candidate of [
      "bg-emerald-600",
      "text-sky-800",
      "from-amber-200",
      "via-rose-50",
      "to-rose-950",
      "shadow-rose-200",
      "border-stone-200",
      "border-x-stone-200",
      "border-bs-stone-200",
      "ring-rose-500",
      "ring-offset-rose-500",
      "fill-teal-300",
      "stroke-zinc-700",
      "outline-red-400",
      "decoration-pink-500",
      "divide-gray-100",
      "hover:bg-emerald-700",
      "md:dark:hover:text-sky-300/80",
      "!bg-rose-600",
      "group-hover:bg-rose-600!",
      "bg-[#123456]",
      "text-[rgb(1_2_3)]",
      "bg-[oklch(0.7_0.1_200)]",
      "[&>p]:text-rose-600",
      "bg-[color:#fff]",
    ])
      expect(isOffTokenColorCandidate(candidate), candidate).toBe(true);
  });

  test("semantic tokens, neutrals, variable references and non-color values are not", () => {
    for (const candidate of [
      "bg-primary",
      "text-muted-foreground",
      "border-border",
      "bg-white",
      "text-black",
      "bg-transparent",
      "text-current",
      "bg-inherit",
      "bg-black/50",
      "bg-[var(--brand)]",
      "bg-(--brand)",
      "text-[14px]",
      "shadow-[0_0_4px_#000]",
      "p-4",
      "rotate-12",
      "bg-brand-500",
      "text-emerald-650",
      "font-rose-600",
      "bg-[url(/a.png)]",
      "bg-[rgb(1_2_3)_url(x.png)]",
    ])
      expect(isOffTokenColorCandidate(candidate), candidate).toBe(false);
  });

  test("a file aggregates its occurrences; notes are bounded per file and in number", () => {
    // A scanner corpus also records NF rows (string sites) for the same classes; they are not recounted.
    const file = offTokenFileOf(
      [
        ["a.tsx", "bg-rose-600", 1],
        ["a.tsx", "bg-rose-600", 9],
        ["a.tsx", "bg-primary", 3],
        ["a.tsx", "text-sky-800", 4],
        ["a.tsx", "bg-rose-600", "0.1/value//token/0"],
      ],
      "tailwind-scanner",
    );
    expect(file).toEqual({ count: 3, classes: ["bg-rose-600", "text-sky-800"] });
    expect(offTokenFileOf([["a.tsx", "bg-rose-600", "0.1/value//token/0"]], "nf")).toEqual({
      count: 1,
      classes: ["bg-rose-600"],
    });
    expect(offTokenFileOf([["a.tsx", "bg-primary", 1]], "tailwind-scanner")).toBeNull();
    const theme = {
      tokens: ["primary", "primary-foreground", "muted"],
      variables: ["--primary", "--primary-foreground", "--muted"],
      stylesheet: "src/App.css",
    };
    const files = Array.from({ length: OFF_TOKEN_FILE_LIMIT + 2 }, (_, index) => ({
      path: `src/f${index}.tsx`,
      file: file!,
    }));
    const notes = offTokenDiagnostics(theme, files);
    expect(notes).toHaveLength(OFF_TOKEN_FILE_LIMIT);
    expect(notes[0]).toMatchObject({
      code: "KST_OFF_TOKEN_COLOR",
      fault: "user",
      repair: {
        id: "map-to-token",
        params: {
          path: "src/f0.tsx",
          count: 3,
          classes: ["bg-rose-600", "text-sky-800"],
          classCount: 2,
          fileCount: OFF_TOKEN_FILE_LIMIT + 2,
          tokens: ["primary", "primary-foreground", "muted"],
          variables: ["--primary", "--primary-foreground", "--muted"],
          stylesheet: "src/App.css",
        },
      },
    });
    // The theme facts are shared, so later rows omit them.
    expect(Object.keys(notes[1]!.repair.params).sort()).toEqual([
      "classCount",
      "classes",
      "count",
      "fileCount",
      "path",
    ]);
    const many = offTokenFileOf(
      Array.from({ length: 200 }, (_, index) => [
        "a.tsx",
        `bg-[#${String(index).padStart(6, "0")}]`,
        index,
      ]),
      "tailwind-scanner",
    )!;
    const bounded = offTokenDiagnostics(theme, [{ path: "a.tsx", file: many }])[0]!.repair.params;
    expect(bounded.classCount).toBe(200);
    expect(JSON.stringify(bounded.classes).length).toBeLessThanOrEqual(256);
  });

  test("the token samples lead with the core page tokens", () => {
    // The catalog theme's semantic tokens: the page pair and every -foreground partner come first.
    const names = ["card", "primary", "secondary", "muted", "accent", "destructive", "popover"]
      .concat(["info", "success", "warning", "error", "sidebar"])
      .flatMap((name) => [name, `${name}-foreground`])
      .concat(["background", "foreground", "border", "input", "ring", "tag-blue", "tag-amber"]);
    const declarations = [...names]
      .sort()
      .map((name) => `--color-${name}: var(--${name});`)
      .join("\n");
    const parsed = parseCssGraph({ source: `@theme inline {\n${declarations}\n}\n` });
    if (!parsed.ok) throw new Error("the theme does not parse");
    const closure = { files: [{ graph: parsed.value.graph }], edges: [] };
    const theme = offTokenThemeOf(closure as unknown as ResolvedCssClosure)!;
    const file = offTokenFileOf([["a.tsx", "bg-[#f6f5f0]", 0]], "tailwind-scanner")!;
    const params = offTokenDiagnostics(theme, [{ path: "a.tsx", file }])[0]!.repair.params;
    expect((params.tokens as string[]).slice(0, 15)).toEqual([
      "background",
      "foreground",
      "card",
      "card-foreground",
      "primary",
      "primary-foreground",
      "secondary",
      "secondary-foreground",
      "muted",
      "muted-foreground",
      "accent",
      "accent-foreground",
      "destructive",
      "destructive-foreground",
      "border",
    ]);
    expect((params.variables as string[]).slice(0, 2)).toEqual(["--background", "--foreground"]);
    expect(JSON.stringify(params.tokens).length).toBeLessThanOrEqual(384);
  });
});
