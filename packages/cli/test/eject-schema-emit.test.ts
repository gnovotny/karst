/**
 * `emitStandaloneSchemaFiles` over what `collection()` returns at runtime equals the `db/schema.ts`
 * and `karst-env.d.ts` the native eject writes from the accepted declarations, byte for byte.
 */
import { hashCanonicalId } from "@karst/crypto";
import ts from "@typescript/typescript6";
import { describe, expect, it } from "vitest";

import { collection } from "../../karst/src/exports/db.js";
import {
  collectCollectionDeclarations,
  emitStandaloneSchemaFiles,
} from "../../karst/src/exports/db/schema-emit.js";
import { projectManifest } from "../src/create-templates.js";
import { ejectAcceptedProjectV2, NATIVE_SCHEMA_MODULE_PATH } from "../src/eject-v5.js";
import { acceptedRevisionFixture } from "./helpers/accepted-revision-fixture.js";
import { RUNTIME_ARCHIVE } from "./helpers/runtime-archive.js";
import { SANS_FONT_FIXTURE } from "./helpers/sans-font.js";

const APP = "export default function App() { return <main>Hello</main>; }\n";
const LOCAL_KARST = "file:.karst-release/karst.tgz";
const encoded = (text: string) => new TextEncoder().encode(text);

/** A forward reference (`work-items` before `users`), and a relationship with its join. */
const WORK = `import { collection } from "karst/db";
export const Tasks = collection("work-items", {
  title: { type: "text", required: true, unique: true, default: "Untitled" },
  estimate: { type: "number", default: -1.5 },
  done: { type: "boolean", required: true, default: false },
  due: { type: "date", default: 86400000 },
  status: {
    type: "enum",
    values: ["todo", "doing", "done"],
    colors: { done: "green", todo: "blue" },
    required: true,
    default: "todo",
  },
  attachment: { type: "blob" },
  meta: { type: "json", default: { z: [1, { b: null, a: "x" }], a: true } },
  owner: { type: "relationship", collection: "users", required: true },
  reviewer: { type: "relationship", collection: "users", unique: true },
}, { title: "title" });
const Users = collection("users", {
  name: { type: "text", required: true },
  tasks: { type: "join", collection: "work-items", on: "owner" },
  review: { type: "join", collection: "work-items", on: "reviewer", hasMany: false },
});
collection("visits", { path: { type: "text" }, optional: { type: "text", required: false } });
`;

/** A second module, as the accepted projection and the export's manifest both read several. */
const AUDIT = `import { collection } from "karst/db";
export const Audit = collection("audit", { user: { type: "relationship", collection: "users" } });
`;

const SOURCES = [
  { path: "src/App.tsx", kind: "module", text: APP },
  { path: "src/audit.ts", kind: "module", text: AUDIT },
  { path: "src/work.ts", kind: "module", text: WORK },
] as const;

/** Runs an authored module with `karst/db` bound to the runtime `collection()`. */
function evaluateAuthored(source: string): void {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function("require", "exports", outputText)((specifier: string) => {
    if (specifier !== "karst/db") throw new Error(`unexpected import ${specifier}`);
    return { collection };
  }, {});
}

async function ejectedFiles(sources: typeof SOURCES) {
  const css = encoded("/* accepted */\n");
  const result = await ejectAcceptedProjectV2({
    loaded: acceptedRevisionFixture(sources, [], undefined, [
      {
        path: "package.json",
        bytes: encoded(projectManifest("portable-app", LOCAL_KARST, "pnpm", "12.3.4", [])),
      },
      { path: "pnpm-lock.yaml", bytes: encoded("lockfileVersion: '9.0'\n\nimporters:\n  .: {}\n") },
    ]),
    name: "Portable App",
    stylesheet: { contentId: hashCanonicalId("b3:", css), bytes: css },
    release: {
      allowBuilds: [],
      packages: { packages: {}, pins: [], patches: [] },
      sansFont: () => SANS_FONT_FIXTURE,
      runtimeArchive: async () => RUNTIME_ARCHIVE,
    },
    native: { karst: "runtime" },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  const generated = (path: string): string => {
    const body = result.files.get(path);
    if (body === undefined) throw new Error(`${path} is absent`);
    return typeof body === "string" ? body : new TextDecoder().decode(body);
  };
  return {
    [NATIVE_SCHEMA_MODULE_PATH]: generated(NATIVE_SCHEMA_MODULE_PATH),
    "karst-env.d.ts": generated("karst-env.d.ts"),
  };
}

describe("emitStandaloneSchemaFiles", () => {
  it("equals the eject's generated files over every field kind and several modules", async () => {
    const declarations = await collectCollectionDeclarations(() => {
      for (const { path, text } of SOURCES) if (path.endsWith(".ts")) evaluateAuthored(text);
    });
    const files = await ejectedFiles(SOURCES);
    expect(files[NATIVE_SCHEMA_MODULE_PATH]).toContain('"work-items"');
    expect(files[NATIVE_SCHEMA_MODULE_PATH]).toContain('"visits"');
    expect(files["karst-env.d.ts"]).toContain('readonly "visits"');
    expect(emitStandaloneSchemaFiles(declarations)).toEqual(files);
  });

  it("equals them when a module's import makes evaluation order differ from path order", async () => {
    // As if `src/audit.ts` imported `src/work.ts`: `work.ts` evaluates first; the eject reads paths.
    const declarations = await collectCollectionDeclarations(() => {
      for (const { path, text } of [...SOURCES].reverse())
        if (path.endsWith(".ts")) evaluateAuthored(text);
    });
    expect(declarations.map(({ name }) => name)).toEqual([
      "work-items",
      "users",
      "visits",
      "audit",
    ]);
    const files = await ejectedFiles(SOURCES);
    // Positional table names would differ without the name order.
    expect(files[NATIVE_SCHEMA_MODULE_PATH]).toContain('__karstTable0 as "audit"');
    expect(emitStandaloneSchemaFiles(declarations)).toEqual(files);
  });

  it("equals them for a project without collections", async () => {
    const files = await ejectedFiles([SOURCES[0]] as unknown as typeof SOURCES);
    expect(emitStandaloneSchemaFiles([])).toEqual(files);
  });
});
