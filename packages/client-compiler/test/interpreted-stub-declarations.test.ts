import { describe, expect, it } from "vitest";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { deriveProject } from "../../authoring/src/project-derive";
import { clientEcosystemBuilderFixture } from "../../authoring/test/fixtures";
import { planApplicationClient } from "../src/compile/application-interpreter";
import { emitRevision } from "../src/compile/emit-revision";
import { isInterpretedClientStubDeclarationV1 } from "../src/compile/emit-revision-core";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";

// An interpreted module's generated stubs (`_$query_*`, `_$action_*`, server function stubs) are
// read by nothing in the browser: its unit binds server calls through its own rows, the Router
// initializer and every `"use esm"` importer read its module-scope slot, and an ESM importer of a
// server function declares and binds that stub in its own prelude. The lane input keeps them (the
// interpreter's transport reads their rows); emission compiles none of them.
const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const DEFAULTS = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;

const FILES = [
  {
    path: "app/server.ts",
    source:
      'import { GET } from "@solidjs/web/server-functions"; ' +
      'export const load = GET(async (): Promise<string> => { "use server"; return "rows"; }); ' +
      'export async function save(title: string): Promise<string> { "use server"; return title; } ' +
      'export async function ping(): Promise<number> { "use server"; return 1; }',
  },
  {
    path: "app/data.ts",
    source:
      'import { query, action } from "@solidjs/router"; import { load, save } from "./server"; ' +
      'export const todos = query(load, "todos"); export const add = action(save, "add");',
  },
  {
    path: "app/esm.tsx",
    source:
      '"use esm"; import { createAsync, useAction } from "@solidjs/router"; import { todos, add } from "./data"; ' +
      'import { ping } from "./server"; export function EsmView() { const rows = createAsync(() => todos()); ' +
      'const run = useAction(add); return <button id="esm" onClick={() => { void run("x"); void ping(); }}>{String(rows())}</button>; }',
  },
  {
    path: "app/main.tsx",
    source:
      'import { createRouter, query, action, useAction } from "@solidjs/router"; ' +
      'import { createMemo } from "solid-js"; import { todos, add } from "./data"; import { load, save } from "./server"; ' +
      'import { EsmView } from "./esm"; const local = query(load, "local"); const localAdd = action(save, "local-add"); ' +
      "export function Home() { const t = createMemo(async () => (await todos()) + (await local())); " +
      "const run = useAction(localAdd); const other = useAction(add); " +
      'return <main><p>{t()}</p><button onClick={() => { void run("a"); void other("b"); }}>go</button><EsmView /></main>; } ' +
      'const Router = createRouter({ routes: [{ path: "/", component: Home, preload: () => { void todos(); void local(); } }] }); ' +
      "export default function App() { return <div><Router>{(props) => props.children}</Router></div>; }",
  },
];

async function laneInputAndPlan() {
  const derived = await deriveProject(FILES, {
    routing: undefined,
    artifactPins: { programId: "stubs", activationId: "stubs" },
  });
  const project = {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  const { revision } = await admittedNativeClientInput({
    project: project as never,
    projectId,
    admittedServerReferences: derived.nativeServerReferences,
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(derived, {
      sessionId: "stubs",
      walEpoch: "epoch",
      seq: 0,
      projectId,
    }),
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
    nativeRouterActions: derived.nativeRouterActions!,
  });
  const plan = planApplicationClient({
    project: project as never,
    defaults: DEFAULTS,
    ssr: false,
    entry: revision.entryCarrier ?? revision.entry,
  })!;
  return { revision, plan };
}

describe("an interpreted module's generated stubs", () => {
  it('are compiled nowhere; a mixed "use esm" importer of its query, action and server function still binds', async () => {
    const { revision, plan } = await laneInputAndPlan();
    const stubs = revision.declarations.filter((decl) =>
      isInterpretedClientStubDeclarationV1(decl, plan.slots),
    );
    // The lane input keeps every stub of the interpreted modules; the ESM importer owns none.
    expect(stubs.map((decl) => decl.def).sort()).toEqual([
      "app/data.ts#_$action_add",
      "app/data.ts#_$query_todos",
      "app/main.tsx#_$action_localAdd",
      "app/main.tsx#_$query_local",
      "app/server.ts#ping",
      "app/server.ts#save",
    ]);
    const emitted = await emitRevision(
      {
        ...revision,
        interpretedClient: {
          slots: plan.slots,
          prepare: (ids) => plan.prepare(ids, interpretedClientTransportOfLaneInputV1(revision)),
        },
      },
      await clientEcosystemBuilderFixture(),
    );
    // Modules left with only interpreted slots and stubs own no compiled chunk.
    expect(emitted.linkOwners.map((owner) => owner.path)).toEqual(["app/esm.tsx", "app/main.tsx"]);
    const cold = new TextDecoder().decode(emitted.cold!.bytes);
    // No stub is declared, except the server function the ESM importer declares itself.
    for (const decl of stubs) {
      if (decl.def === "app/server.ts#ping") continue;
      const name = decl.admittedServerStub?.emittedName ?? decl.nativeRouterQueryStub!.emittedName;
      expect(cold).not.toContain(`var ${name}`);
      expect(cold).not.toContain(`${name}._$`);
    }
    expect(cold).not.toContain("_$createTransportQuery");
    // The ESM importer declares and binds the imported server function in its own prelude, and
    // reads the query and action through the interpreted module-scope slot.
    const ping = stubs.find((decl) => decl.def === "app/server.ts#ping")!.admittedServerStub!
      .emittedName;
    expect(cold).toContain(`var ${ping};`);
    expect(cold).toContain(`${ping} = (function (bind) {`);
    expect(cold).toMatch(/\} = _\$ref\("app\/data\.ts#<module-scope>"\)\(\{\}\)\(\);/);
    // The interpreted units still carry the rows the stubs described.
    const unit = (path: string) =>
      (
        emitted.interpreted!.units.get(path) as unknown as {
          unit: {
            queries: readonly unknown[];
            actions: readonly unknown[];
            operations: readonly unknown[];
          };
        }
      ).unit;
    expect(unit("app/data.ts").queries).toHaveLength(1);
    expect(unit("app/data.ts").actions).toHaveLength(1);
    expect(unit("app/main.tsx").queries).toHaveLength(1);
    expect(unit("app/server.ts").operations.length).toBeGreaterThan(0);
    // Home's two reads bind through its unit's read rows, one per census use; the carrier's
    // compiled module plans no managed read for them.
    const homeReads = revision.managedQueryReads!.filter(
      (plan) => plan.ownerSlot === "app/main.tsx#Home",
    );
    expect(homeReads).toHaveLength(2);
    const reads = (
      emitted.interpreted!.units.get("app/main.tsx") as unknown as {
        unit: { reads: readonly { queryUseSiteId: string; occurrencePath: string }[] };
      }
    ).unit.reads;
    expect(reads.map((row) => [row.queryUseSiteId, row.occurrencePath])).toEqual(
      homeReads
        .map((plan) => [plan.queryUseSiteId, plan.sourceUse.occurrencePath])
        .sort(([left], [right]) => (left! < right! ? -1 : 1)),
    );
    for (const plan of homeReads) expect(cold).not.toContain(plan.queryUseSiteId);
  }, 120_000);
});
