/**
 * The notes a saved project write gets about its styling, through the real tool, host and
 * coordinator on the routing harness's adapter: KST_STYLESHEET_RULES (rules the save added carry
 * raw colors) and KST_APP_THEME_DROPPED (the save removed theme values app.update wrote); and on a
 * real project runtime, KST_OFF_TOKEN_COLOR (raw color classes the save added, from the gate
 * assessment).
 */
import { describe, expect, test } from "vitest";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import { offTokenColorNotesV1 } from "../src/app-stylesheet-notes.js";
import { CATALOG_THEME_PALETTES } from "@karst/catalog/theme-palettes";
import { themeColorMatcherV1 } from "../src/theme-color-match.js";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import { routingHarness } from "./helpers/application-write-routing.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  waitForServed,
} from "./helpers/program-lifecycle.js";

const STARTER = '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n';
/** What the chess replay's `app.update` (heading font serif, mode light) wrote into the starter's sheet. */
const THEMED = `${STARTER}
:root {
  --font-heading: ui-serif, Georgia, Cambria, "Times New Roman", Times, serif;
  --karst-color-mode: light;
}

@layer base {
  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    font-family: var(--font-heading);
  }
}
`;
/** Theme material only: tokens, frames and the scopes app.update writes. */
const THEME_MATERIAL = `${THEMED}
:where(:root):not(.dark) {
  --primary: oklch(0.55 0.12 40);
}
@theme {
  --color-board-light: #f0d9b5;
}
@keyframes pulse {
  from { opacity: 1; }
  to { opacity: 0.5; }
}
`;
/** The chess replay's kind of hand-written rules. */
const RULES = `
.chess-shell {
  background: radial-gradient(circle at top, #3b2f2f, #1a1414);
  color: #f5ead6;
}
.board { border: 4px solid #5c4033; }
.square.light { background: #f0d9b5; }
.status { padding: 0.5rem 1rem; }
`;
const COLORS_NOTE =
  'Colors from the theme (semantic classes or `@theme` tokens, topic design section "Theme colors") follow a theme change; rules for markup you do not write or effects utilities cannot express fit the stylesheet.';

function project(css: string, extra: Record<string, string> = {}) {
  return routingHarness({
    files: [
      { path: "src/app.tsx", source: 'import "./app.css";\nexport const value = 1;\n' },
      { path: "src/app.css", source: css },
      ...Object.entries(extra).map(([path, source]) => ({ path, source })),
    ],
  });
}
type Harness = ReturnType<typeof project>;
const writeCss = (h: Harness, source: string, path = "src/app.css") =>
  h.tool("source_edit", { files: [{ kind: "write", path, source }] });
const notes = (result: Record<string, any>, code: string) =>
  (result.diagnostics as { code: string; message: string }[] | undefined)?.filter(
    (row) => row.code === code,
  ) ?? [];

describe("KST_STYLESHEET_RULES", () => {
  test("a write adding class rules with hex colors to the app stylesheet gets the note", async () => {
    const h = project(THEMED);
    const saved = await writeCss(h, `${THEMED}${RULES}`);
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notes(saved, "KST_STYLESHEET_RULES")).toMatchObject([
      {
        code: "KST_STYLESHEET_RULES",
        fault: "user",
        message: `src/app.css adds 4 style rules with 5 raw colors. ${COLORS_NOTE}`,
        repair: { params: { path: "src/app.css", rules: 4, colors: 5 } },
      },
    ]);
  });

  test("one added rule with one raw color reads in the singular", async () => {
    const h = project(THEMED);
    const saved = await writeCss(h, `${THEMED}.board { color: #000; }\n`);
    expect(notes(saved, "KST_STYLESHEET_RULES").map((row) => row.message)).toEqual([
      `src/app.css adds 1 style rule with 1 raw color. ${COLORS_NOTE}`,
    ]);
  });

  test("imports, theme scopes, @theme tokens, @keyframes and the heading-font layer get none", async () => {
    const h = project(STARTER);
    const saved = await writeCss(h, THEME_MATERIAL);
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_STYLESHEET_RULES")).toEqual([]);
  });

  test("added rules without raw colors get none", async () => {
    const h = project(THEMED);
    const saved = await writeCss(
      h,
      `${THEMED}.prose a { text-decoration: underline; }\n.board { color: var(--primary); }\n`,
    );
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_STYLESHEET_RULES")).toEqual([]);
  });

  test("rules the basis already holds get none, a changed color included", async () => {
    const h = project(`${THEMED}${RULES}`);
    const saved = await writeCss(h, `${THEMED}${RULES.replace("#5c4033", "#000000")}`);
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_STYLESHEET_RULES")).toEqual([]);
  });

  test("a stylesheet that does not import the catalog theme gets none", async () => {
    const h = project(THEMED, { "src/board.css": ".x { color: red; }\n" });
    const saved = await writeCss(h, `.board { color: #000; }${RULES}`, "src/board.css");
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_STYLESHEET_RULES")).toEqual([]);
  });
});

describe("KST_APP_THEME_DROPPED", () => {
  test("a whole-file write that leaves out app.update's mode and heading font gets the note", async () => {
    const h = project(THEMED);
    const saved = await writeCss(h, `${STARTER}.board { display: grid; }\n`);
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toMatchObject([
      {
        code: "KST_APP_THEME_DROPPED",
        fault: "user",
        message:
          "src/app.css no longer holds the theme values app.update set: mode light (the app now follows the device), heading font serif. Re-send application_write app.update with theme to restore them, or restore their lines in src/app.css.",
        repair: { params: { path: "src/app.css", dropped: ["mode", "fonts.heading"] } },
      },
    ]);
  });

  test("an edit in place that keeps the values gets none", async () => {
    const h = project(THEMED);
    const saved = await writeCss(h, `${THEMED}.board { display: grid; }\n`);
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toEqual([]);
  });

  test("a write that changes a value rather than removing it gets none", async () => {
    const h = project(THEMED);
    const saved = await writeCss(h, THEMED.replace("light;", "dark;"));
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toEqual([]);
  });

  test("app.update that removes a value gets none", async () => {
    const h = project(THEMED);
    const saved = await h.write({
      operations: [{ kind: "app.update", theme: { mode: "system", fonts: { heading: null } } }],
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(h.files().find((file) => file.path === "src/app.css")!.source).not.toContain(
      "--karst-color-mode",
    );
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toEqual([]);
  });

  test("a project with no theme values gets none", async () => {
    const h = project(STARTER);
    const saved = await writeCss(h, `${STARTER}.board { display: grid; }\n`);
    expect(saved.status).toBe("saved");
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toEqual([]);
  });

  test("an app stylesheet moved to another path without the values gets the note at the new path", async () => {
    const h = project(THEMED);
    const saved = await h.tool("source_edit", {
      files: [
        { kind: "delete", path: "src/app.css" },
        { kind: "write", path: "src/styles.css", source: STARTER },
      ],
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toMatchObject([
      { repair: { params: { path: "src/styles.css", dropped: ["mode", "fonts.heading"] } } },
    ]);
  });

  test("a removed app stylesheet gets the note at its old path", async () => {
    const h = project(THEMED);
    const saved = await h.tool("source_edit", {
      files: [{ kind: "delete", path: "src/app.css" }],
    });
    expect(saved.status, JSON.stringify(saved)).toBe("saved");
    expect(notes(saved, "KST_APP_THEME_DROPPED")).toMatchObject([
      { repair: { params: { path: "src/app.css", dropped: ["mode", "fonts.heading"] } } },
    ]);
  });
});

describe("KST_OFF_TOKEN_COLOR", () => {
  const app = (body: string) =>
    `import "./app.css";\nexport default function App() {\n  return ${body};\n}\n`;
  const THEME_NOTE =
    'Theme classes (bg-primary, text-muted-foreground) follow a theme change; a color the app uses in several places and the theme lacks earns a token (topic design, section "Theme colors"); a one-off color can stay as it is.';

  test("a real save returns the raw color classes it added, none it kept, and none without semantic theme tokens", async () => {
    const selected = await lifecycleFixture(
      {
        "src/app.tsx": app('<main class="p-4 text-primary">Hi</main>'),
        "src/app.css": STARTER,
      },
      {},
      [],
      { builtCatalog: true },
    );
    try {
      const lane = await startRuntime(selected);
      await waitForServed(lane, 0);
      await lane.session.useAuthoring(async (final) => {
        const coordinator = createSourceTargetAuthoringCoordinatorV1({
          target: { kind: "project" },
          adapter: createProjectSourceTargetAdapterV1({
            entryModule: "src/app.tsx",
            host: final.host,
            history: lane.session.acceptedHistory,
            derivationContext: final.derivationContext,
            deliver: async () => {},
          }),
          backing: createMemorySourceTargetAuthoringBackingV1(),
        });
        let index = 0;
        const write = async (files: Readonly<Record<string, string>>) => {
          const result = await coordinator.mutate({
            invocationId: `ati1_b3:${(++index).toString(16).padStart(32, "0")}`,
            attachmentKey: "colors",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: Object.entries(files).map(([path, source]) => ({
                kind: "write",
                path,
                source,
              })),
            },
          });
          expect(result.status, JSON.stringify(result)).toBe("saved");
          return notes(result as Record<string, any>, "KST_OFF_TOKEN_COLOR") as unknown as {
            message: string;
            repair: { params: Record<string, unknown> };
          }[];
        };
        const RAW =
          '<main class="p-4 bg-[#7a5c3e]"><p class="bg-emerald-600 text-primary">Hi</p></main>';
        // An arbitrary hex class and a palette step, both new: one note naming both.
        expect(await write({ "src/app.tsx": app(RAW) })).toMatchObject([
          {
            code: "KST_OFF_TOKEN_COLOR",
            fault: "user",
            message: `src/app.tsx adds raw color classes: bg-[#7a5c3e], bg-emerald-600. ${THEME_NOTE}`,
            repair: {
              id: "map-to-token",
              params: {
                path: "src/app.tsx",
                classes: ["bg-[#7a5c3e]", "bg-emerald-600"],
                stylesheet: "src/app.css",
              },
            },
          },
        ]);
        // The same classes kept through an edit of the file: no note again.
        expect(await write({ "src/app.tsx": app(RAW.replace("Hi", "Hello")) })).toEqual([]);
        // Two files with new raw classes: one note each, by path, the first with the theme facts; a
        // file holding more raw classes than the note lists says how many it holds.
        const BOARD =
          'export function Board() {\n  return <div class="bg-[#112233] text-rose-700">Board</div>;\n}\n';
        const twoFiles = await write({
          "src/app.tsx": `import { Board } from "./board";\n${app(RAW.replace("Hi", '<span class="text-[#445566]">Hi</span><Board />'))}`,
          "src/board.tsx": BOARD,
        });
        expect(twoFiles).toMatchObject([
          {
            message: `src/app.tsx adds raw color classes: text-[#445566] (3 raw color classes in the file). ${THEME_NOTE}`,
            repair: {
              params: {
                path: "src/app.tsx",
                classes: ["text-[#445566]"],
                stylesheet: "src/app.css",
                tokens: expect.arrayContaining(["primary", "muted"]),
              },
            },
          },
          {
            message: `src/board.tsx adds raw color classes: bg-[#112233] (close to bg-primary), text-rose-700 (close to text-destructive). ${THEME_NOTE}`,
            repair: {
              params: { path: "src/board.tsx", classes: ["bg-[#112233]", "text-rose-700"] },
            },
          },
        ]);
        expect(twoFiles[1]!.repair.params).not.toHaveProperty("stylesheet");
        // A theme with no semantic color token (Tailwind alone): no note for a new raw class.
        expect(
          await write({
            "src/app.css": '@import "tailwindcss";\n',
            "src/app.tsx": app(RAW.replace("Hi", '<span class="text-[#123456]">Hi</span>')),
          }),
        ).toEqual([]);
      });
    } finally {
      await stop();
      await cleanupLifecycle();
    }
  }, 180_000);

  describe("which assessment rows a save notes", () => {
    /** An assessment row as the project adapter passes it: params as strings, lists as JSON. */
    const row = (path: string, classes: string[], classCount = classes.length) => ({
      code: "KST_OFF_TOKEN_COLOR",
      fault: "user" as const,
      message: "",
      repair: {
        id: "map-to-token",
        params: { path, classes: JSON.stringify(classes), classCount: String(classCount) },
      },
    });
    const file = (path: string, source: string) => ({ path, source });

    const lead = (notes: readonly { message: string }[]) =>
      notes.map((note) => note.message.split(". Theme classes")[0]);

    test("a file the save left as it was gets none; an edited one names only the classes it added", () => {
      const text = 'const tone = cond("bg-red-500");\n';
      const assessed = [row("src/tone.ts", ["bg-red-500"])];
      expect(
        offTokenColorNotesV1(assessed, [file("src/tone.ts", text)], [file("src/tone.ts", text)]),
      ).toEqual([]);
      const edited = offTokenColorNotesV1(
        [row("src/tone.ts", ["bg-red-500", "text-sky-700"])],
        [file("src/tone.ts", text)],
        [file("src/tone.ts", `${text}const ink = "text-sky-700 p-2";\n`)],
      );
      expect(lead(edited)).toEqual([
        "src/tone.ts adds raw color classes: text-sky-700 (2 raw color classes in the file)",
      ]);
      expect(edited[0]!.repair?.params?.classes).toEqual(["text-sky-700"]);
    });

    test("orders notes by path and states the file's raw class count only when it exceeds the classes listed", () => {
      const saved = [
        file("src/a.tsx", '<p class="bg-[#123456] text-sky-700" />'),
        file("src/b.tsx", '<p class="bg-red-500" />'),
      ];
      const messages = lead(
        offTokenColorNotesV1(
          [
            row("src/b.tsx", ["bg-red-500"], 31),
            row("src/a.tsx", ["bg-[#123456]", "text-sky-700"]),
          ],
          [],
          saved,
        ),
      );
      expect(messages).toEqual([
        "src/a.tsx adds raw color classes: bg-[#123456], text-sky-700",
        "src/b.tsx adds raw color classes: bg-red-500 (31 raw color classes in the file)",
      ]);
    });

    test("a save adding raw classes only past the row's sorted sample still gets its note", () => {
      const board = Array.from(
        { length: 30 },
        (_, index) => `bg-[#${String(index).padStart(6, "0")}]`,
      );
      const basis = `<div class="${board.join(" ")}" />\n`;
      // The row's sample is a sorted prefix of the bg- classes; text-[#26382e] sorts past it.
      const assessed = [row("src/board.tsx", board.slice(0, 16), 31)];
      const notes = offTokenColorNotesV1(
        assessed,
        [file("src/board.tsx", basis)],
        [file("src/board.tsx", `${basis}<p class="text-[#26382e]" />\n`)],
      );
      expect(lead(notes)).toEqual([
        "src/board.tsx adds raw color classes: text-[#26382e] (31 raw color classes in the file)",
      ]);
    });

    test("names the theme class close to each listed color, taking each utility in turn", () => {
      const page = (body: string) =>
        `<main class="min-h-screen bg-[#f6f5f0] text-[#1f2937]">${body}</main>\n`;
      const added = page(
        '<div class="bg-[#7a5c3e] hover:bg-[#f6f5f0]/80 text-gray-900 border-[#e5e7eb]" />',
      );
      const notes = offTokenColorNotesV1(
        [row("src/routes/index.tsx", ["bg-[#7a5c3e]"], 31)],
        [file("src/app.css", THEMED)],
        [file("src/app.css", THEMED), file("src/routes/index.tsx", added)],
      );
      // The page pair is close to the default theme's background and foreground; the brown is
      // close to no background color of the theme.
      expect(lead(notes)).toEqual([
        "src/routes/index.tsx adds raw color classes: bg-[#f6f5f0] (close to bg-background), " +
          "text-[#1f2937] (close to text-foreground), border-[#e5e7eb] (close to border-border), " +
          "bg-[#7a5c3e], text-gray-900 (close to text-foreground), " +
          "hover:bg-[#f6f5f0]/80 (close to hover:bg-background/80) (31 raw color classes in the file)",
      ]);
      // The exact note of the terra chess shape.
      expect(
        offTokenColorNotesV1(
          [row("src/routes/index.tsx", ["bg-[#7a5c3e]"], 31)],
          [file("src/app.css", THEMED)],
          [
            file("src/app.css", THEMED),
            file("src/routes/index.tsx", page('<div class="bg-[#7a5c3e]" />')),
          ],
        )[0]!.message,
      ).toBe(
        "src/routes/index.tsx adds raw color classes: bg-[#f6f5f0] (close to bg-background), text-[#1f2937] (close to text-foreground), bg-[#7a5c3e] (31 raw color classes in the file). " +
          THEME_NOTE,
      );
      // Without an app stylesheet there is no theme to match.
      expect(
        lead(
          offTokenColorNotesV1(
            [row("src/routes/index.tsx", ["bg-[#7a5c3e]"])],
            [],
            [file("src/routes/index.tsx", page(""))],
          ),
        ),
      ).toEqual(["src/routes/index.tsx adds raw color classes: bg-[#f6f5f0], text-[#1f2937]"]);
    });
  });

  describe("the theme class a raw color is close to", () => {
    const matcher = (sheet: string) =>
      themeColorMatcherV1([{ path: "src/app.css", source: sheet }])!;
    const close = (sheet: string, classes: readonly string[]) => {
      const match = matcher(sheet);
      return Object.fromEntries(classes.map((name) => [name, match(name)]));
    };

    test("a light tint is close to a status color or to none, never to the page background", () => {
      expect(
        close(THEMED, [
          "bg-amber-50",
          "bg-blue-50",
          "bg-green-50",
          "bg-[#fff8e1]",
          "bg-[#ecfdf5]",
          "text-green-700",
          "text-slate-700",
          "bg-[#0000000d]",
        ]),
      ).toEqual({
        "bg-amber-50": "bg-warning",
        "bg-blue-50": "bg-info",
        "bg-green-50": "bg-success",
        "bg-[#fff8e1]": "bg-warning",
        "bg-[#ecfdf5]": "bg-success",
        "text-green-700": "text-success-foreground",
        // A slate is within 0.08 of the teal tag's text color but 60° away in hue.
        "text-slate-700": undefined,
        // A translucent overlay shows what is under it: no theme color stands for it.
        "bg-[#0000000d]": undefined,
      });
      // Near-neutral colors still take the page colors.
      expect(close(THEMED, ["bg-[#f6f5f0]", "text-[#1f2937]", "bg-gray-900"])).toEqual({
        "bg-[#f6f5f0]": "bg-background",
        "text-[#1f2937]": "text-foreground",
        "bg-gray-900": "bg-primary",
      });
    });

    test("reads app.update's colors and skips a color the sheet sets by hand", () => {
      // THEME_MATERIAL's app.update rule sets primary to a rust; the hint follows it.
      expect(close(THEME_MATERIAL, ["bg-[oklch(0.56_0.12_40)]", "bg-gray-900"])).toEqual({
        "bg-[oklch(0.56_0.12_40)]": "bg-primary",
        "bg-gray-900": undefined,
      });
      // A hand-written rule renders a primary the theme state does not show: no hint names it.
      for (const rule of [
        ":root {\n  --primary: oklch(0.55 0.2 25);\n}\n",
        "@theme {\n  --color-primary: oklch(0.55 0.2 25);\n}\n",
      ])
        expect(close(`${THEMED}${rule}`, ["bg-gray-900"])).toEqual({ "bg-gray-900": undefined });
    });

    test("a near-neutral color is never close to a destructive, status or tag color, in any theme or mode", () => {
      const neutrals = ["50", "100", "200", "300", "500", "700", "800", "900", "950"]
        .flatMap((step) => [`gray-${step}`, `stone-${step}`, `zinc-${step}`, `neutral-${step}`])
        .concat(["[#1f2937]", "[#f6f5f0]", "[#111111]", "[#fafafa]"])
        .flatMap((value) => [`bg-${value}`, `text-${value}`, `border-${value}`]);
      const accent = /-(?:destructive|info|success|warning|error|tag-[a-z]+)(?:-foreground)?$/u;
      const offending: string[] = [];
      for (const id of CATALOG_THEME_PALETTES.keys())
        for (const mode of ["light", "dark"]) {
          const preset = id === "default" ? "" : `@import "karst/catalog/themes/${id}.css";\n`;
          const match = matcher(`${STARTER}${preset}:root {\n  --karst-color-mode: ${mode};\n}\n`);
          for (const name of neutrals) {
            const hint = match(name);
            if (hint !== undefined && accent.test(hint))
              offending.push(`${id} ${mode}: ${name} -> ${hint}`);
          }
        }
      expect(offending).toEqual([]);
      // The cases that led here: a near-black destructive and a tag-gray in the presets.
      const mocha = matcher(
        `${STARTER}@import "karst/catalog/themes/mocha-mousse.css";\n:root {\n  --karst-color-mode: light;\n}\n`,
      );
      expect([mocha("text-gray-900"), mocha("bg-gray-900")]).not.toContain("text-destructive");
      expect(mocha("bg-gray-900")).not.toBe("bg-destructive");
    });

    test("keeps every variant, replacing only the utility's own value", () => {
      expect(matcher(THEMED)("group-[.bg-gray-900]:bg-gray-900")).toBe(
        "group-[.bg-gray-900]:bg-primary",
      );
    });
  });
});
