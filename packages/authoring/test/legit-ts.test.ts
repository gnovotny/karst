/**
 * Conformance family: legit-ts (multi-file substrate).
 *
 * Printed project files + karst-env.d.ts typecheck as ordinary TS via the
 * pinned @typescript/typescript6 program API (not a shell/global compiler).
 */
import {
  emitProjectDialectDts,
  NormalizeError,
  normalizeProjectModules,
  printProject,
} from "@karst/nf-transform";
import {
  formatDiagnostics,
  typecheckProjectFiles as sharedTypecheck,
} from "@karst/nf-transform/testing";
import type ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

import { deriveProject } from "../src/project-derive";
import { BOUNDED_SERVER_NF_PROFILE, buildPartitionedVersionArtifact } from "../src/publish";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// Every call builds one fresh program (`@karst/nf-transform/testing`). Probes that share a declaration
// surface go into one call as separate module files and their diagnostics are attributed per file.
const typecheckProjectFiles = (
  files: ReadonlyArray<{ path: string; text: string }>,
  dts: string,
): readonly ts.Diagnostic[] =>
  sharedTypecheck(files, dts, "karst-legit-ts-", { jsxImportSource: "@solidjs/web" });

const formatDiags = (diags: readonly ts.Diagnostic[]): string => formatDiagnostics(diags);

const inFile = (diags: readonly ts.Diagnostic[], path: string): readonly ts.Diagnostic[] =>
  diags.filter((diagnostic) => diagnostic.file?.fileName.endsWith(`/${path}`) === true);

/** Diagnostics anywhere except the named probe files, the env declarations and global ones included. */
const outside = (
  diags: readonly ts.Diagnostic[],
  paths: readonly string[],
): readonly ts.Diagnostic[] =>
  diags.filter(
    (diagnostic) => !paths.some((path) => diagnostic.file?.fileName.endsWith(`/${path}`) === true),
  );

describe("legit-ts", () => {
  it("non-ASCII-leading component values retain same-file collision refusal", async () => {
    let caught: unknown;
    try {
      await normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source: `
function Étag() {
  return null;
}
const root = <Étag label="Go" />;
`,
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1 },
      );
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(NormalizeError);
    const err = caught as NormalizeError;
    expect(err.code).toBe("KST_GENERATED_NAME_COLLISION");
    expect(err.fault).toBe("user");
    expect(err.repair?.id).toBe("rename-declaration");
    expect(err.repair?.params).toEqual(expect.objectContaining({ name: "Étag" }));
  });

  // ─── Sol fix5: module marker · identifier-aware JSX · children dedup ───────

  it("private-only files print as external modules (duplicate private names typecheck)", async () => {
    // Without a derived module marker, private-only .tsx files are global scripts:
    // two files each with private `function same()` would be TS2393 without a
    // derived module marker. A locally declared `ctx` remains ordinary
    // shadowing even though the free ambient authority has retired.
    const project = await normalizeProjectModules(
      [
        {
          path: "app/a.tsx",
          source: `
function same() {
  return 1;
}
function ctx() {
  return null;
}
`,
        },
        {
          path: "app/b.tsx",
          source: `
function same() {
  return 2;
}
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const printed = printProject(project);
    const a = printed.find((f) => f.path === "app/a.tsx")!.text;
    const b = printed.find((f) => f.path === "app/b.tsx")!.text;
    // Exact empty export marker — derived print dressing, not NF content.
    expect(a).toMatch(/export\s*\{\s*\}\s*;?\s*$/m);
    expect(b).toMatch(/export\s*\{\s*\}\s*;?\s*$/m);
    // Marker only where the file would otherwise be a script.
    expect(a).not.toMatch(/^import\b/m);
    expect(b).not.toMatch(/^import\b/m);

    const dts = emitProjectDialectDts({ topicNames: ["storage"] });
    const diags = typecheckProjectFiles(printed, dts);
    expect(diags, formatDiags(diags)).toHaveLength(0);
  });

  it("native tags delegate their complete prop bags to installed Solid", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `
const root = <div aria-label="region"><span id="label">Hello</span></div>;
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const dts = emitProjectDialectDts({ topicNames: ["storage"] });
    expect(dts).not.toMatch(/IntrinsicElements\s*\{[^}]*\[\s*[^:\]]+\s*\]\s*:/s);

    const diags = typecheckProjectFiles(
      [
        ...printProject(project),
        { path: "app/excess.tsx", text: `const bad = <div notARealProp="nope" />;\nexport {};\n` },
      ],
      dts,
    );
    expect(inFile(diags, "app/excess.tsx").length, formatDiags(diags)).toBeGreaterThan(0);
    const rest = outside(diags, ["app/excess.tsx"]);
    expect(rest, formatDiags(rest)).toHaveLength(0);
  });

  it("keyword-named native tags use quoted keys and installed Solid props", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: `
const root = <var title="value">value</var>;
`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const dts = emitProjectDialectDts({ topicNames: ["storage"] });

    // This was the old positive fixture. Installed Solid correctly rejects
    // both names instead of admitting observed native props as `unknown`.
    const diags = typecheckProjectFiles(
      [
        ...printProject(project),
        {
          path: "app/excess-var.tsx",
          text: `const bad = <var zeta="z" childrenExtra="ordinary" />;\nexport {};\n`,
        },
      ],
      dts,
    );
    const excessDiags = inFile(diags, "app/excess-var.tsx");
    expect(excessDiags.map((diagnostic) => diagnostic.code)).toEqual([2322]);
    expect(formatDiags(excessDiags)).toMatch(/Property 'zeta' does not exist/);
    const rest = outside(diags, ["app/excess-var.tsx"]);
    expect(rest, formatDiags(rest)).toHaveLength(0);
  });
});

describe("legit-ts · v01 profile", () => {
  it("printed fixture typechecks with readonly computed and imported cleanup", async () => {
    const project = await normalizeProjectModules(
      [
        {
          path: "app/main.tsx",
          source: [
            'import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";\nconst [n, setN] = createSignal(0);',
            "const doubled = createMemo(() => n() * 2);",
            "createEffect(() => {",
            "  void doubled();",
            "  onCleanup(() => {",
            "    /* dispose */",
            "  });",
            "}, () => {});",
            "function go() { setN(n() + 1); }",
            "const root = <button onClick={go}>{doubled()}</button>;",
            "",
          ].join("\n"),
        },
      ],
      {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: (specifier) => specifier === "solid-js",
      },
    );
    const dts = emitProjectDialectDts({ topicNames: ["storage"] });
    for (const name of ["createSignal", "createMemo", "createEffect", "onCleanup"]) {
      expect(dts, name).not.toMatch(new RegExp(`declare function ${name}\\b`));
    }

    // A consumer that writes a computed must be a TypeScript error: the emitted
    // declaration exposes the computed as a readonly callable with no `set` member.
    const diags = typecheckProjectFiles(
      [
        ...printProject(project),
        {
          path: "app/computed-write.ts",
          text: `import { createMemo, createSignal } from "solid-js";

const [n, setN] = createSignal(1);
const c = createMemo(() => n());
c.set(9);
`,
        },
      ],
      dts,
    );
    const rest = outside(diags, ["app/computed-write.ts"]);
    expect(rest, formatDiags(rest)).toHaveLength(0);
    const badWrite = inFile(diags, "app/computed-write.ts");
    expect(badWrite.length, formatDiags(badWrite)).toBeGreaterThan(0);
    // Pin the specific error (missing `set` member), not just any mention of set.
    expect(formatDiags(badWrite)).toMatch(/Property 'set' does not exist/);
  });
});

describe("legit-ts · native data-operation imports", () => {
  it("omits retired ambient heads and leaves ownership to native Router imports", async () => {
    const files = [
      {
        path: "app/main.tsx",
        source: `import { action as routerAction, query as routerQuery } from "@solidjs/router";
export async function saveName(name: string): Promise<string> {
  "use server";
  return name;
}
export const save = routerAction(saveName);
export async function listTodos(): Promise<readonly string[]> {
  "use server";
  return [];
}
export const todos = routerQuery(listTodos, "todos");
export function Editor() {
  const rows = todos();
  return <div>{rows}</div>;
}
`,
      },
    ];
    const project = await normalizeProjectModules(files, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const dts = emitProjectDialectDts({ topicNames: ["storage"] });
    for (const name of ["action", "query", "submission", "submissions", "onSubmission"]) {
      expect(dts, name).not.toMatch(new RegExp(`declare function ${name}\\b`));
    }
    for (const name of [
      "ActionHandle",
      "SubmissionIdentity",
      "SubmissionState",
      "SubmissionRecord",
      "SubmissionSuccessorBranches",
      "SubmissionList",
      "QueryState",
      "QueryRead",
      "QueryRef",
    ]) {
      expect(dts, name).not.toContain(name);
    }
    const printed = printProject(project);
    expect(printed[0]!.text).toContain(
      'import { action as routerAction, query as routerQuery } from "@solidjs/router";',
    );
    expect(printed[0]!.text).toContain('routerQuery(listTodos, "todos")');
    const positive = typecheckProjectFiles(
      printed,
      `${dts}
declare module "@solidjs/router" {
  export function action<Args extends unknown[], Result>(
    fn: (...args: Args) => Promise<Result>,
  ): (...args: Args) => Promise<Result>;
  export function query<Args extends unknown[], Result>(
    fn: (...args: Args) => Promise<Result>,
    key: string,
  ): (...args: Args) => Promise<Result>;
}
`,
    );
    expect(positive, formatDiags(positive)).toHaveLength(0);
  });
});

describe("legit-ts · formerly reserved binding names", () => {
  // `subject`, `given` and `token` are ordinary lexical names.
  it("normalizes, derives, and type-checks server functions binding subject, given and token", async () => {
    const source = `const token = "Bearer";
export async function sendMail(data: { subject: string; to: string }): Promise<string> {
  "use server";
  const subject = data.subject.trim();
  return token + " " + subject + " " + data.to;
}
export async function title(given: { name: string }): Promise<string> {
  "use server";
  return given.name.toUpperCase();
}
`;
    const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const derived = await deriveProject([{ path: "app/main.tsx", source }]);
    const main = derived.files.find((file) => file.path === "app/main.tsx")!;
    const artifact = await buildPartitionedVersionArtifact({
      project: derived,
      tenantId: "tenant-a",
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: main.imports, modulePath: main.path },
    });
    const routes = artifact.routes.map((route) => route.path).sort();
    expect(routes).toEqual(["app/main.tsx/sendMail", "app/main.tsx/title"]);
    const diags = typecheckProjectFiles(
      printProject(project),
      emitProjectDialectDts({ topicNames: ["storage"] }),
    );
    expect(diags, formatDiags(diags)).toHaveLength(0);
  });

  // The dialect binds none of these names, so each is an unbound free read that normalization
  // refuses, a `token` read outside its parameter's scope included.
  it.each([
    ["subject", "export function first() { return subject; }\n"],
    [
      "given",
      "export function App() { const row = given(1, 2); return <div>{String(row)}</div>; }\n",
    ],
    [
      "token",
      "export function bind(token: string) { return token; }\nexport function read() { return token; }\n",
    ],
  ])("refuses an unbound %s read as an unresolved name", async (name, source) => {
    await expect(
      normalizeProjectModules([{ path: "app/rows.tsx", source }], {
        catalogRecords: NO_CATALOG_RECORDS_V1,
      }),
    ).rejects.toMatchObject({
      code: "KST_UNRESOLVED_IDENTIFIER",
      message: expect.stringContaining(`unresolved identifier ${name}:`),
    });
  });
});

describe("legit-ts · generic declarations", () => {
  const helpers = `export function first<T>(xs: readonly T[]): T | undefined { return xs[0]; }
export const pair = <const K extends string, V = number>(key: K, value: V): { key: K; value: V } => ({ key, value });
`;

  it("type-checks a generic export across modules, re-normalizes to the same ids, and keeps the type parameter as authority", async () => {
    const sources = [
      { path: "app/helpers.tsx", source: helpers },
      {
        path: "app/main.tsx",
        source: `import { first, pair } from "./helpers";
export const head: number | undefined = first([1, 2]);
export const entry: { key: "a"; value: number } = pair("a", 1);
`,
      },
      // A wrong instantiation must fail the printed typecheck.
      {
        path: "app/wrong.tsx",
        source: `import { first } from "./helpers";
export const wrongHead: string | undefined = first<number>([1, 2]);
`,
      },
    ];
    const project = await normalizeProjectModules(sources, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    });
    const printed = printProject(project);
    expect(printed.find((file) => file.path === "app/helpers.tsx")!.text).toContain(
      "function first<T>(xs: readonly T[]): T | undefined",
    );
    const diags = typecheckProjectFiles(
      printed,
      emitProjectDialectDts({ topicNames: ["storage"] }),
    );
    const rest = outside(diags, ["app/wrong.tsx"]);
    expect(rest, formatDiags(rest)).toHaveLength(0);
    expect(formatDiags(inFile(diags, "app/wrong.tsx"))).toMatch(
      /Type 'number \| undefined' is not assignable to type 'string \| undefined'/,
    );
    const again = await normalizeProjectModules(
      printed.map((file) => ({ path: file.path, source: file.text })),
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    expect(again.files.map((file) => file.nf.id)).toEqual(project.files.map((file) => file.nf.id));
  });
});
