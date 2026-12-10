import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  admitWireProject,
  normalizeProjectModules,
  printProject,
  type ProjectSource,
} from "@karst/nf-transform";
import { describe, expect, test } from "vitest";
import { deriveProject } from "../src/project-derive";
import {
  D13_NESTED_SOURCE,
  D13_OUTER_SOURCE,
  HANDLER_AUTHORING_PINS,
  RETAINED_CLOSURE_FACTORY_RESULT_SOURCE,
  RETAINED_CLOSURE_HANDLER_WRITE_SOURCE,
  RETAINED_CLOSURE_MODULE_LOCAL_SOURCE,
  RETAINED_CLOSURE_NAMED_CLEANUP_SOURCE,
  RETAINED_CLOSURE_NESTED_INLINE_SOURCE,
  RETAINED_CLOSURE_NESTED_NAMED_SOURCE,
  RETAINED_CLOSURE_READ_WRITE_SOURCE,
  handlerAuthoringSources,
  retainedClosureManagedSources,
} from "./fixtures/solid-handler-authoring";
import { TSRS_EXECUTABLE } from "../../ts-checker/test/installed-checker-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const runFile = promisify(execFile);
const checkout = join(import.meta.dirname, "../../..");
// Stock solid-js as the published package installs it; pnpm names a patched store entry by its
// patch hash, so the store path is not derivable from the version alone.
const solid = realpathSync(join(checkout, "packages/karst/node_modules/solid-js"));
const signals = realpathSync(join(dirname(solid), "@solidjs/signals"));
const router = realpathSync(
  join(checkout, "packages/client-compiler/node_modules/@solidjs/router"),
);
const web = realpathSync(join(checkout, "packages/client-compiler/node_modules/@solidjs/web"));

/** Real pinned compiler and stock declarations; no installed-product authority claim. */
async function checkSources(sources: ProjectSource): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "karst-handler-authoring-types-"));
  try {
    for (const file of sources) {
      const path = join(root, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.source);
    }
    const config = join(root, "tsconfig.json");
    writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          jsxImportSource: "@solidjs/web",
          types: [],
          lib: ["ES2022", "DOM", "DOM.Iterable"],
          paths: {
            "solid-js": [join(solid, "types/index.d.ts")],
            "solid-js/*": [join(solid, "types/*.d.ts")],
            "@solidjs/signals": [join(signals, "dist/types/index.d.ts")],
            "@solidjs/signals/*": [join(signals, "dist/types/*.d.ts")],
            "@solidjs/router": [join(router, "dist/index.d.ts")],
            "@solidjs/web": [join(web, "types/index.d.ts")],
            "@solidjs/web/jsx-runtime": [join(web, "types/jsx.d.ts")],
          },
        },
        include: ["**/*.tsx"],
      }),
    );
    const result = await runFile(TSRS_EXECUTABLE, ["--project", config, "--pretty", "false"]);
    return result.stdout + result.stderr;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const cases = [
  ...(["d11", "d12", "d13", "d15", "object-event"] as const).map((variant) => ({
    name: variant,
    sources: handlerAuthoringSources(variant),
  })),
  { name: "d13 outer", sources: [{ path: "src/App.tsx", source: D13_OUTER_SOURCE }] },
  { name: "d13 nested", sources: [{ path: "src/App.tsx", source: D13_NESTED_SOURCE }] },
];

describe("handler authoring source and canonical checker types", () => {
  test("props.handler survives source, derive, canonical reparse, and wire admission", async () => {
    const sources = [
      {
        path: "src/App.tsx",
        source: [
          "export function App(props: { handler: () => void }) {",
          "  return <button onClick={props.handler}>Save</button>;",
          "}",
          "",
        ].join("\n"),
      },
    ];
    await expect(checkSources(sources)).resolves.toBe("");
    const derived = await deriveProject(sources);
    const canonical = printProject({
      files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
      autofixCount: derived.autofixCount,
      rewrites: derived.rewrites,
      classDegrades: [],
    }).map(({ path, text }) => ({ path, source: text }));
    const reparsed = await normalizeProjectModules(canonical, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const wire = reparsed.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
    await expect(admitWireProject(wire, "wire")).resolves.toBeTruthy();
    await expect(checkSources(canonical)).resolves.toBe("");
  }, 30_000);

  test.each([
    ["typo", "props.hanlder", "TS2551"],
    ["incompatible member", "props.label", "TS2322"],
  ])(
    "installed JSX types, not capture admission, reject a %s",
    async (_name, value, code) => {
      const sources = [
        {
          path: "src/App.tsx",
          source: [
            "export function App(props: { handler: () => void; label: string }) {",
            `  return <button onClick={${value}}>Save</button>;`,
            "}",
            "",
          ].join("\n"),
        },
      ];
      const normalized = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      });
      const canonical = printProject(normalized).map(({ path, text }) => ({ path, source: text }));
      const wire = normalized.files.map(({ path, nf, imports }) => ({ path, nf, imports }));
      await expect(admitWireProject(wire, "wire")).resolves.toBeTruthy();
      for (const candidate of [sources, canonical]) {
        await expect(checkSources(candidate)).rejects.toMatchObject({
          code: 2,
          stdout: expect.stringContaining(code),
        });
      }
    },
    30_000,
  );

  test.each(cases)(
    "$name accepts authored and canonical source",
    async ({ sources }) => {
      await expect(checkSources(sources)).resolves.toBe("");
      const derived = await deriveProject(sources, {
        routing: undefined,
        artifactPins: HANDLER_AUTHORING_PINS,
      });
      const canonical = printProject({
        files: derived.files.map((file) => ({ ...file, nf: file.module.nf })),
        autofixCount: derived.autofixCount,
        rewrites: Object.freeze([]),
        classDegrades: [],
      }).map(({ path, text }) => ({ path, source: text }));
      await expect(checkSources(canonical)).resolves.toBe("");
    },
    30_000,
  );

  test.each([
    ["inline managed submissions", retainedClosureManagedSources()],
    ["named cleanup", [{ path: "src/App.tsx", source: RETAINED_CLOSURE_NAMED_CLEANUP_SOURCE }]],
    [
      "general factory result",
      [{ path: "src/App.tsx", source: RETAINED_CLOSURE_FACTORY_RESULT_SOURCE }],
    ],
    ["nested inline", [{ path: "src/App.tsx", source: RETAINED_CLOSURE_NESTED_INLINE_SOURCE }]],
    ["nested named", [{ path: "src/App.tsx", source: RETAINED_CLOSURE_NESTED_NAMED_SOURCE }]],
    ["module local", [{ path: "src/App.tsx", source: RETAINED_CLOSURE_MODULE_LOCAL_SOURCE }]],
    ["read-position write", [{ path: "src/App.tsx", source: RETAINED_CLOSURE_READ_WRITE_SOURCE }]],
    ["handler write", [{ path: "src/App.tsx", source: RETAINED_CLOSURE_HANDLER_WRITE_SOURCE }]],
  ] as const)(
    "stock types accept %s",
    async (_name, sources) => {
      await expect(checkSources(sources)).resolves.toBe("");
    },
    30_000,
  );

  test.each([
    ["noncallback result", "function makeHandler() { return 42; }"],
    [
      "incompatible native payload",
      "function makeHandler() { return (_event: KeyboardEvent) => undefined; }",
    ],
  ])(
    "installed JSX types reject %s after structural admission",
    async (_name, factory) => {
      const sources = [
        {
          path: "src/App.tsx",
          source: `${factory}\nexport function App() { return <button onClick={makeHandler()}>Save</button>; }\n`,
        },
      ];
      // The grammar accepts an ordinary call; only the installed types decide
      // whether its result can be used for this native event.
      const canonical = printProject(
        await normalizeProjectModules(sources, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
      ).map(({ path, text }) => ({ path, source: text }));
      for (const candidate of [sources, canonical]) {
        await expect(checkSources(candidate)).rejects.toMatchObject({
          code: 2,
          stdout: expect.stringContaining("TS2322"),
        });
      }
    },
    30_000,
  );
});
