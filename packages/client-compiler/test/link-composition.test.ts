import { beforeAll, describe, expect, it } from "vitest";
import { parseSync, types as t } from "@babel/core";
import { normalizeProjectModules } from "@karst/nf-transform";
import { nativeServerReferenceIdOf, type SlotId } from "@karst/atlas";

import { clientInputForRevision, type EmitRevisionInput, type EmittedModule } from "../src";
import {
  clientCompiledOwnerCompileUnitV1,
  clientLinkScanCompileUnitV1,
  emitClaimPartition,
  emitClientClaimAuthorityArtifactV1,
  emitRevision,
  materializeClientIslandLinkMetadataV1,
  materializeClientLinkCompositionV1,
  type EcosystemBundleBuilder,
} from "../src/compile/emit-revision";
import { restoreClientCompileJobsV1 } from "../src/compile/compile-job-restore";
import { clientClaimPartitionInputAtPathV1 } from "../src/compile/client-input";
import { ADMITTED_SERVER_OPERATION_BINDER } from "../../client-runtime/src/image-shared/module-execution";
import { frozenClientLibraryFixture } from "./frozen-client-library-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

let library: Awaited<ReturnType<typeof frozenClientLibraryFixture>>;
let builder: EcosystemBundleBuilder;

beforeAll(async () => {
  library = await frozenClientLibraryFixture();
  builder = Object.assign(
    async () => {
      throw new Error("unexpected ecosystem request");
    },
    { library },
  );
});

const SERVER_NAMES = ["addTask", "completeTask", "listTasks", "removeTask"] as const;
const SERVER_SCOPE = "src/operations.tsx#<module-scope>" as const;

function byCallableKey(
  left: { readonly callableKey: string },
  right: { readonly callableKey: string },
): number {
  return left.callableKey < right.callableKey ? -1 : left.callableKey > right.callableKey ? 1 : 0;
}

async function serverCarrierInput(hookedUp: boolean): Promise<EmitRevisionInput> {
  const project = await normalizeProjectModules(
    [
      {
        path: "src/operations.tsx",
        source: SERVER_NAMES.map(
          (name) =>
            `export async function ${name}(): Promise<boolean> { "use server"; return true; }`,
        ).join("\n"),
      },
      {
        path: "src/App.tsx",
        source: hookedUp
          ? `import { addTask } from "./operations";
export function App() { return <button onClick={() => addTask()}>Add task</button>; }`
          : `export function App() { return <div>Tasks</div>; }`,
      },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const pins = { programId: "program:carrier", activationId: "activation:carrier" };
  const references = SERVER_NAMES.map((name) => {
    const declaration = project.files
      .find((file) => file.path === "src/operations.tsx")!
      .nf.children.find((node) => node.atoms[0] === name)!;
    const callableVersion = `${name}.v1`;
    const callableId = `src/operations.tsx#${name}`;
    return {
      serverReferenceId: nativeServerReferenceIdOf({
        callableId,
        callableVersion,
        transport: "operation",
        ...pins,
      }),
      transport: "operation" as const,
      callableId,
      callableVersion,
      declarationId: declaration.id,
      modulePath: "src/operations.tsx",
      exportName: name,
    };
  });
  return clientInputForRevision({
    routing: undefined,
    project,
    projectId: "server-carrier-transition",
    admittedServerReferences: {
      pins,
      references,
      bindings: references.map(({ modulePath, exportName, serverReferenceId }) => ({
        modulePath,
        exportName,
        serverReferenceId,
      })),
      occurrences: references.map((reference) => ({
        declarationId: reference.declarationId,
        ownerId: reference.serverReferenceId,
        occurrence: reference.declarationId,
        callableId: reference.callableId,
        operationVersion: reference.callableVersion,
      })),
    },
  });
}

/** Evaluate registration without rendering: DOM library imports are inert test doubles. */
async function registerModule(module: EmittedModule) {
  let source = new TextDecoder().decode(module.bytes);
  const ast = parseSync(source, { babelrc: false, configFile: false });
  if (ast === null) throw new Error("emitted module did not parse");
  for (const statement of [...ast.program.body].reverse()) {
    if (!t.isImportDeclaration(statement)) continue;
    const exports = statement.specifiers
      .map((specifier) => {
        if (!t.isImportSpecifier(specifier)) throw new Error("unexpected fixture import");
        const name = t.isIdentifier(specifier.imported)
          ? specifier.imported.name
          : specifier.imported.value;
        return `export const ${name} = () => () => ({});`;
      })
      .join("\n");
    const href = `data:text/javascript,${encodeURIComponent(exports)}`;
    source =
      source.slice(0, statement.source.start!) +
      JSON.stringify(href) +
      source.slice(statement.source.end!);
  }
  const loaded: { default(client: Record<string, unknown>): void } = await import(
    `data:text/javascript,${encodeURIComponent(source)}`
  );
  const slots: string[] = [];
  const bindings: { readonly callableKey: string }[] = [];
  loaded.default({
    _$at: (value: unknown) => value,
    _$define: (slot: string) => slots.push(slot),
    _$ref: () => () => undefined,
    _$sites: () => undefined,
    _$import: () => {
      throw new Error("unexpected authored import");
    },
    _$namespace: () => undefined,
    [ADMITTED_SERVER_OPERATION_BINDER]: (binding: { readonly callableKey: string }) => {
      bindings.push(binding);
      return () => undefined;
    },
  });
  return { slots, bindings };
}

describe("client link composition", () => {
  it("binds the selected entry in the composition authority", () => {
    const shared = {
      partitionRoot: null,
      runtimeHash: "b3:runtime",
      ecosystemHash: null,
    } as const;
    expect(
      emitClientClaimAuthorityArtifactV1({
        ...shared,
        entry: "app/a.tsx#App" as const,
      }).authorityId,
    ).not.toBe(
      emitClientClaimAuthorityArtifactV1({
        ...shared,
        entry: "app/b.tsx#App" as const,
      }).authorityId,
    );
  });

  it("materializes the published bytes from source and generated owner chunks", async () => {
    const input: EmitRevisionInput = Object.freeze({
      projectId: "link-composition",
      declarations: Object.freeze([
        Object.freeze({
          def: "link-composition#_$nativeRouter" as const,
          ownerAuthoredSlot: "link-composition#_$nativeRouter" as const,
          source: "var _$nativeRouter = 1;\n",
          nfIdOf: () => undefined,
          placement: "scope" as const,
        }),
        Object.freeze({
          def: "app/main.tsx#App" as const,
          source: "export function App() { return _$nativeRouter; }\n",
          nfIdOf: () => undefined,
        }),
      ]),
      entry: "app/main.tsx#App" as const,
      foreignSpecifiers: Object.freeze([]),
    });
    const emitted = await emitRevision(input, builder);

    expect(emitted.linkOwners.map((owner) => owner.path)).toEqual([
      "app/main.tsx",
      "link-composition",
    ]);
    const materialized = await materializeClientLinkCompositionV1({
      owners: emitted.linkOwners,
      entry: input.entry,
      libraryUrl: emitted.library.url,
    });
    expect(materialized.module.hash).toBe(emitted.cold.hash);
    expect(materialized.module.bytes).toEqual(emitted.cold.bytes);
    expect([...materialized.deltas.keys()]).toEqual([input.entry]);
    expect([...materialized.registeredSlots]).toEqual([input.entry]);
    // An island UI projection publishes no deltas, so its metadata links none and keeps the slots.
    const island = await materializeClientIslandLinkMetadataV1({
      owners: emitted.linkOwners,
      entry: input.entry,
      libraryUrl: emitted.library.url,
    });
    expect(island.deltas.size).toBe(0);
    expect([...island.registeredSlots]).toEqual([input.entry]);
    expect(island.authoredSiteBindings).toEqual(materialized.authoredSiteBindings);
    // A delta linked again to the same code keeps its issued module. The cold module keys its
    // composition by identity, so it is issued again.
    const again = await materializeClientLinkCompositionV1({
      owners: emitted.linkOwners,
      entry: input.entry,
      libraryUrl: emitted.library.url,
    });
    expect(again.deltas.get(input.entry)).toBe(materialized.deltas.get(input.entry));
    expect(again.module).not.toBe(materialized.module);
    expect(again.module.bytes).toEqual(materialized.module.bytes);
  });

  it("retains unused server exports in their module record without publishing carrier slots, including after restore", async () => {
    const input = await serverCarrierInput(false);
    const carriers = input.declarations.filter(
      (declaration) => declaration.admittedServerDeclarationCarrier,
    );
    expect(carriers).toHaveLength(4);
    expect(carriers.every((declaration) => declaration.source === "")).toBe(true);
    // Adding the server owner brings both its module record and its inert carriers.
    const before = await emitRevision(
      {
        ...input,
        declarations: input.declarations.filter(
          (declaration) => !declaration.def.startsWith("src/operations.tsx#"),
        ),
      },
      builder,
    );
    const addition = await emitClaimPartition(
      clientClaimPartitionInputAtPathV1(input, "src/operations.tsx")!,
      "src/operations.tsx",
      builder,
    );
    const owners = [...before.linkOwners, ...addition.owners];
    const warm = await materializeClientLinkCompositionV1({
      owners,
      entry: input.entry,
      libraryUrl: library.url,
    });
    const cold = await emitRevision(input, builder);
    expect(warm.module.bytes).toEqual(cold.cold.bytes);
    expect([...warm.deltas.keys()]).toEqual([input.entry, SERVER_SCOPE]);
    // Emission registers admitted stubs in callable key order.
    const bindings = carriers
      .map((carrier) => carrier.admittedServerStub!.binding)
      .sort(byCallableKey);
    expect(await registerModule(warm.module)).toEqual({
      slots: [SERVER_SCOPE, input.entry],
      bindings,
    });
    expect(await registerModule(warm.deltas.get(input.entry)!)).toEqual({
      slots: [input.entry],
      bindings: [],
    });
    expect(await registerModule(warm.deltas.get(SERVER_SCOPE)!)).toEqual({
      slots: [SERVER_SCOPE],
      bindings,
    });
    expect(addition.owners.map((owner) => owner.path)).toEqual(["src/operations.tsx"]);
    expect(JSON.parse(new TextDecoder().decode(addition.owners[0]!.authorityBytes))).toMatchObject({
      chunks: [
        { slot: SERVER_SCOPE },
        ...carriers.map((carrier) => ({ slot: carrier.def, registersSlot: false })),
      ],
    });

    const units = [
      ...cold.linkOwners.map((owner) => clientCompiledOwnerCompileUnitV1(owner)!),
      clientLinkScanCompileUnitV1(cold.cold)!,
    ];
    expect(units.every((unit) => unit instanceof Uint8Array)).toBe(true);
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let restored: Awaited<ReturnType<typeof emitRevision>>;
    try {
      restored = await emitRevision(input, builder, undefined, restoreClientCompileJobsV1(units), {
        hash: cold.cold.hash,
      });
    } finally {
      delete global.__karstWorkSinkV1;
    }
    // Every job comes from the snapshot: none is issued, and store reuse counts none of them.
    expect(counts.get("client-executor.compile-jobs.issued")).toBe(0);
    expect(counts.get("client-executor.compile-jobs.reused")).toBe(0);
    expect(counts.get("client-executor.compile-jobs.restored")).toBe(
      counts.get("client-executor.compile-jobs.declarations"),
    );
    expect(counts.get("client-executor.compile-jobs.declarations")).toBeGreaterThan(0);
    expect(restored.linkOwners.map((owner) => owner.authorityId)).toEqual(
      cold.linkOwners.map((owner) => owner.authorityId),
    );
    const restoredLink = await materializeClientLinkCompositionV1({
      owners: restored.linkOwners,
      entry: input.entry,
      libraryUrl: library.url,
    });
    expect(restoredLink.module.bytes).toEqual(cold.cold.bytes);
    expect([...restoredLink.deltas]).toEqual([...warm.deltas]);
  });

  it("binds the exact native operation when a later client partition consumes the retained server carrier", async () => {
    const unused = await emitRevision(await serverCarrierInput(false), builder);
    const input = await serverCarrierInput(true);
    const hookup = await emitClaimPartition(
      clientClaimPartitionInputAtPathV1(input, "src/App.tsx")!,
      "src/App.tsx",
      builder,
    );
    const owners = [
      ...unused.linkOwners.filter((owner) => owner.path !== "src/App.tsx"),
      ...hookup.owners,
    ];
    const linked = await materializeClientLinkCompositionV1({
      owners,
      entry: input.entry,
      libraryUrl: library.url,
    });
    const cold = await emitRevision(input, builder);
    expect(linked.module.bytes).toEqual(cold.cold.bytes);
    expect([...linked.deltas.keys()]).toEqual([input.entry, SERVER_SCOPE]);
    const addTask = input.declarations.find(
      (declaration) => declaration.def === "src/operations.tsx#addTask",
    )!;
    const bindings = input.declarations
      .filter((declaration) => declaration.admittedServerDeclarationCarrier)
      .map((declaration) => declaration.admittedServerStub!.binding)
      .sort(byCallableKey);
    const usedBinding = { callableKey: addTask.admittedServerStub!.callableKey };
    expect(await registerModule(linked.module)).toEqual({
      slots: [SERVER_SCOPE, input.entry],
      bindings,
    });
    expect(await registerModule(linked.deltas.get(SERVER_SCOPE)!)).toEqual({
      slots: [SERVER_SCOPE],
      bindings,
    });
    expect(await registerModule(linked.deltas.get(input.entry)!)).toEqual({
      slots: [input.entry],
      bindings: [usedBinding],
    });
  });

  it("still publishes registering module-scope records and generated initializers", async () => {
    const initializer = "generated#initialize" as const;
    const project = await normalizeProjectModules(
      [
        {
          path: "src/App.tsx",
          source: "export const value = 1; export function App() { return <div>{value}</div>; }",
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const authored = clientInputForRevision({
      routing: undefined,
      project,
      projectId: "registering-scope-records",
    });
    const scope = "src/App.tsx#<module-scope>" as const;
    const input: EmitRevisionInput = {
      ...authored,
      declarations: [
        ...authored.declarations,
        {
          def: initializer,
          source: `export default client => { const { _$define } = client; _$define(${JSON.stringify(initializer)}, () => 1); };`,
          placement: "initializer",
          nfIdOf: () => undefined,
        },
      ],
    };
    const cold = await emitRevision(input, builder);
    const linked = await materializeClientLinkCompositionV1({
      owners: cold.linkOwners,
      entry: input.entry,
      libraryUrl: library.url,
    });
    expect([...linked.deltas.keys()]).toEqual([initializer, scope, input.entry]);
    for (const [slot, module] of linked.deltas) {
      expect(await registerModule(module)).toEqual({ slots: [slot], bindings: [] });
    }
  });

  it("keeps a materialized publication bound after borrowed linker inputs are mutated", async () => {
    const publication: { revision: 2; routerSlot: SlotId; renderedBy: SlotId } = {
      revision: 2,
      routerSlot: "app/main.tsx#App",
      renderedBy: "app/main.tsx#Before",
    };
    const input: EmitRevisionInput = {
      projectId: "immutable-link-composition",
      declarations: [
        {
          def: "app/main.tsx#App" as const,
          source: "export function App() { return 1; }\n",
          nfIdOf: () => undefined,
        },
      ],
      entry: "app/main.tsx#App" as const,
      foreignSpecifiers: [],
      nativeSingleFlightPublication: publication,
    };
    const emitted = await emitRevision(input, builder);
    const before = await materializeClientLinkCompositionV1({
      owners: emitted.linkOwners,
      entry: input.entry,
      libraryUrl: emitted.library.url,
    });
    // The publication travels beside the whole-root module, which does not export it.
    expect(before.singleFlightPublication).toEqual({
      revision: 2,
      routerSlot: "app/main.tsx#App",
      renderedBy: "app/main.tsx#Before",
    });
    expect(new TextDecoder().decode(before.module.bytes)).not.toContain(
      "_$nativeSingleFlightPublication",
    );

    publication.renderedBy = "app/main.tsx#After";
    expect("chunks" in emitted.linkOwners[0]!).toBe(false);
    expect("compileInput" in emitted.linkOwners[0]!).toBe(false);

    const after = await materializeClientLinkCompositionV1({
      owners: emitted.linkOwners,
      entry: input.entry,
      libraryUrl: emitted.library.url,
    });
    expect(after.singleFlightPublication?.renderedBy).toBe("app/main.tsx#Before");
    expect(after.module.bytes).toEqual(emitted.cold.bytes);
    const changed = await emitRevision(input, builder);
    const relinked = await materializeClientLinkCompositionV1({
      owners: changed.linkOwners,
      entry: input.entry,
      libraryUrl: changed.library.url,
    });
    expect(relinked.singleFlightPublication?.renderedBy).toBe("app/main.tsx#After");
  });

  it("returns current generated linker owners with the changed source owner", async () => {
    const revisionInput = (generated: number): EmitRevisionInput => ({
      projectId: "generated-owner-transition",
      declarations: [
        {
          def: "app/main.tsx#App" as const,
          source: "export function App() { return _$nativeRouter; }\n",
          nfIdOf: () => undefined,
        },
        {
          def: "generated-owner-transition#_$nativeRouter" as const,
          ownerAuthoredSlot: "generated-owner-transition#_$nativeRouter" as const,
          source: `var _$nativeRouter = ${generated};\n`,
          nfIdOf: () => undefined,
          placement: "scope" as const,
        },
      ],
      entry: "app/main.tsx#App" as const,
      foreignSpecifiers: [],
    });
    const before = await emitClaimPartition(revisionInput(1), "app/main.tsx", builder);
    const currentInput = revisionInput(2);
    const current = await emitClaimPartition(currentInput, "app/main.tsx", builder);
    const cold = await emitRevision(currentInput, builder);

    expect(current.owners.map((owner) => owner.path)).toEqual([
      "app/main.tsx",
      "generated-owner-transition",
    ]);
    expect(current.owners[1]!.authorityId).not.toBe(before.owners[1]!.authorityId);
    const materialized = await materializeClientLinkCompositionV1({
      owners: current.owners,
      entry: currentInput.entry,
      libraryUrl: cold.library.url,
    });
    expect(materialized.module.bytes).toEqual(cold.cold.bytes);
  });
});
