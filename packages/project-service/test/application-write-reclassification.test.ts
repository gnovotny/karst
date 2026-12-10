/**
 * One export change written by `source_edit` and by an application write batch, on a real runtime,
 * over a module neither call writes that reads the changed export's data classification.
 * `src/load.ts`'s `action(fetchX)` becomes a server action once `fetchX` names a server function: a
 * source edit's warm admission re-derives the importer, and the batch's executor rewrites it. An
 * importer that only calls an export whose kind class changes keeps its NF either way. Each pair
 * saves the same revision. The batch is a host `nf-edit` entry, as the classifier sends one: an
 * `application_write` names nodes by address, and these expressions are not listed values.
 */
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  isCanonicalProjectModulePath,
  moduleStatements,
  nodeAtPath,
  type NormNode,
} from "@karst/nf-core";
import {
  acceptedSourceAuthorImportableMembership,
  catalogRecordResolverOfHistoryV1,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { Ident, VarDecl } from "@karst/nf-core/nodes";
import {
  createProjectSourceTargetAdapterV1,
  readProjectAcceptedNormV1,
} from "../src/project-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { ownApplicationWriteRequestV1 } from "@karst/authoring-surface/application-projection-contract";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { historySourcedFixture, startHistorySourcedRuntime } from "./history-sourced-fixture.js";

type Json = Record<string, any>;
const REMOTE = (value: string) =>
  'export const remote = async (id: string): Promise<string> => {\n  "use server";\n  return id;\n};\n\n' +
  "export async function local(id: string): Promise<string> {\n  return id;\n}\n\n" +
  `export const fetchX = ${value};\n`;
const LOAD =
  'import { action } from "@solidjs/router";\nimport { fetchX } from "./remote";\n\n' +
  'export const save = action(fetchX, "save");\n';
const kinds = (module: NormNode) => moduleStatements(module).map((node) => node.kind);

describe("an export change that reclassifies an unchanged importer", () => {
  let fixture: Awaited<ReturnType<typeof historySourcedFixture>>;
  let started: Awaited<ReturnType<typeof startHistorySourcedRuntime>>;
  let agent: Awaited<ReturnType<typeof openAgent>>;
  let calls = 0;
  const send = (name: string, args: object): Promise<Json> =>
    agent.call(name, args, 0x4000 + ++calls);
  const write = (path: string, source: string) =>
    send("source_edit", { target: { kind: "project" }, files: [{ kind: "write", path, source }] });
  /** Each module's NF at the accepted head. */
  const accepted = async () => {
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("No project session");
    const read = await session.useAuthoring((final) =>
      readProjectAcceptedNormV1(
        { host: final.host, derivationContext: final.derivationContext },
        session.acceptedSnapshot(),
      ),
    );
    if (read.kind !== "available") throw new Error(JSON.stringify(read));
    const files = new Map(read.project.files.map((file) => [file.path, file.nf]));
    return (path: string) => files.get(path)!;
  };
  /**
   * An application write batch of one host `nf-edit` entry, an `expression.replace` of the node at
   * `occurrence` of `path` at the accepted head.
   */
  const replace = async (path: string, occurrence: readonly number[], source: string) => {
    const id = nodeAtPath((await accepted())(path), occurrence)!.id;
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("No project session");
    const written = await session.useAuthoring(async (final) => {
      const templates = createProjectTemplateFillerV1({
        templates: {
          library: libraryTemplateRecords(),
          serving: createProjectCatalogServing().servingProjection,
          catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
        },
        history: session.acceptedHistory,
        currentSnapshot: () => session.acceptedSnapshot(),
        acceptedNormProject: (snapshot) =>
          readProjectAcceptedNormV1(
            { host: final.host, derivationContext: final.derivationContext },
            snapshot,
          ),
        normalize: (files) =>
          normalizeProjectSourcesForDerive(
            files.filter((file) => isCanonicalProjectModulePath(file.path)),
            {
              catalogRecords: catalogRecordResolverOfHistoryV1(session.acceptedHistory),
              authorImportableMembership: acceptedSourceAuthorImportableMembership(),
              nodeBuiltinImports: "admitted",
            },
          ),
      });
      const adapter = createProjectSourceTargetAdapterV1({
        entryModule: "src/app.tsx",
        host: final.host,
        history: session.acceptedHistory,
        derivationContext: final.derivationContext,
        deliver: async () => {},
        templates,
      });
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: { kind: "project" },
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
      return host.mutate(
        { kind: "project" },
        {
          operation: "application-write",
          applicationWrite: ownApplicationWriteRequestV1(
            {
              operations: [
                {
                  kind: "nf-edit",
                  nfEdit: {
                    operations: [
                      {
                        kind: "expression.replace",
                        target: { kind: "node", path, id, occurrence },
                        source,
                      },
                    ],
                    scope: "all",
                  },
                },
              ],
            },
            { host: true },
          ),
          context: {
            revision: 1,
            transport: "mcp",
            invocationId: `ati1_b3:${(++calls).toString(16).padStart(32, "0")}`,
            attachment: { revision: 1, client: "other", key: "reclassification" },
          },
        },
      );
    });
    // The agent's clean draft is at the basis this save moved past: discarding it takes the head.
    await send("discard_draft", { target: { kind: "project" } });
    return written;
  };

  beforeAll(async () => {
    fixture = await historySourcedFixture({ opening: true, protocols: ["source-edit"] });
    started = await startHistorySourcedRuntime(fixture);
    agent = await openAgent(fixture.project);
  }, 300_000);
  afterAll(async () => {
    agent?.close();
    await started?.service.close();
    if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
  }, 120_000);

  test("source_edit and an application write batch of `fetchX = remote` both save it, with the importer's action now server", async () => {
    for (const [path, source] of [
      ["src/remote.ts", REMOTE("local")],
      ["src/load.ts", LOAD],
    ] as const)
      expect((await write(path, source)).status).toBe("saved");
    const before = await accepted();
    expect(kinds(before("src/load.ts"))).toContain("RouterClientActionDecl");
    const edited = await send("source_edit", {
      target: { kind: "project" },
      files: [
        {
          kind: "replace",
          path: "src/remote.ts",
          replacements: [{ oldText: "fetchX = local;", newText: "fetchX = remote;" }],
        },
      ],
    });
    expect(edited.status, JSON.stringify(edited)).toBe("saved");
    const viaEdit = await accepted();
    expect(kinds(viaEdit("src/load.ts"))).toContain("RouterServerActionDecl");

    expect((await write("src/remote.ts", REMOTE("local"))).status).toBe("saved");
    const basis = await accepted();
    expect(basis("src/load.ts").id).toBe(before("src/load.ts").id);
    const fetchX = moduleStatements(basis("src/remote.ts")).findIndex((node) => {
      const name = VarDecl.is(node) ? VarDecl.target(node) : undefined;
      return name !== undefined && Ident.is(name) && Ident.name(name) === "fetchX";
    });
    const written = await replace("src/remote.ts", [fetchX, VarDecl.slots.init], "remote");
    expect(written.status, JSON.stringify(written)).toBe(edited.status);
    const viaWrite = await accepted();
    expect(viaWrite("src/remote.ts").id).toBe(viaEdit("src/remote.ts").id);
    expect(viaWrite("src/load.ts").id).toBe(viaEdit("src/load.ts").id);
  }, 120_000);

  // `save` goes from Router action to query: its kind class changes, and an importer calling it
  // in a handler is a kind dependent, which warm admission re-derives to the same NF.
  test("a kind class change keeps a calling importer's NF, through source_edit or an application write batch", async () => {
    // `one` is declared beside its query: a cross-module query source needs GET at its definition,
    // which an action refuses.
    const actions = (callee: string) =>
      'import { action, query } from "@solidjs/router";\nimport { three, two } from "./server";\n\n' +
      `export const save = ${callee}(one, "save");\nexport const a2 = action(two, "a2");\n` +
      'export const q2 = query(three, "q2");\n\n' +
      'async function one(id: string): Promise<string> {\n  "use server";\n  return id;\n}\n';
    const server = (name: string) =>
      `export async function ${name}(id: string): Promise<string> {\n  "use server";\n  return id;\n}\n`;
    const getServer = (name: string) =>
      `export const ${name} = GET(async (id: string): Promise<string> => {\n  "use server";\n  return id;\n});\n`;
    for (const [path, source] of [
      [
        "src/server.ts",
        'import { GET } from "@solidjs/web/server-functions";\n\n' +
          `${server("two")}\n${getServer("three")}`,
      ],
      ["src/actions.ts", actions("action")],
      [
        "src/use.tsx",
        'import { save } from "./actions";\n\nexport function Use() {\n  return <button onClick={() => save("x")}>Go</button>;\n}\n',
      ],
    ] as const)
      expect((await write(path, source)).status).toBe("saved");
    const before = await accepted();
    const edited = await write("src/actions.ts", actions("query"));
    expect(edited.status, JSON.stringify(edited)).toBe("saved");
    const viaEdit = await accepted();
    expect(kinds(viaEdit("src/actions.ts"))[2]).toBe("RouterServerQueryDecl");
    expect(viaEdit("src/use.tsx").id).toBe(before("src/use.tsx").id);

    expect((await write("src/actions.ts", actions("action"))).status).toBe("saved");
    // `save`'s callee: the declaration's call, then its callee.
    const written = await replace("src/actions.ts", [2, 0, 0], "query");
    expect(written.status, JSON.stringify(written)).toBe(edited.status);
    const viaWrite = await accepted();
    expect(viaWrite("src/actions.ts").id).toBe(viaEdit("src/actions.ts").id);
    expect(viaWrite("src/use.tsx").id).toBe(before("src/use.tsx").id);
  }, 120_000);
});
