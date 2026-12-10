// @vitest-environment jsdom
//
// Live placement of attached programs. The native
// module and its support tables come from the production compiler (`emitRevision` with
// `attachmentHooks`); operations from the production contract derivation
// (`deriveAttachmentContractV1`); the program from a program client successor message issued as
// project-service issues it; activation from the production program runtime
// (`prepareProgramAttachment`, then commit). Only ESM import delivery and the installed-image port
// are test-local.
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createComponent, createSignal, flush, type Component } from "solid-js";
import { render } from "@solidjs/web";
import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  runtimeSignalPlanV1,
  type AttachmentEntryV1,
  type ClientRevealParticipant,
  type PatchManifest,
  type SlotId,
} from "@karst/atlas";
import type {
  ProgramClientCrossHostDispatchPort,
  ProgramClientEnvironmentRefresh,
  ProgramClientImagePort,
  ProgramClientImageSuccessor,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  prepareProgramAttachment,
  type ProgramAttachmentEventV1,
  type ProgramAttachmentInputV1,
  type ProgramAttachmentResultV1,
  type ProgramAttachmentV1,
} from "@karst/client-runtime/program-attachment-activation";
import type { ProgramClientSuccessorMessage } from "@karst/client-runtime/program-client-mount";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import { linkedDelta } from "./linked-deltas";
import type { BeginNativeRouterQueryBindings } from "../../client-runtime/src/image-shared/module-execution";
import { applyReservedPatch, createPatchLoader } from "../../client-runtime/src/image/patch-loader";
import type { AttachmentSupportTableV1 } from "../src/compile/attachment-hooks";
import {
  deriveAttachmentContractV1,
  type AttachmentDeclaredOperationV1,
} from "../src/compile/attachment-contract";
import { attachmentSupportFromTablesV1 } from "../src/compile/attachment-support";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import {
  beginAttachmentReveal,
  clearAttachmentInstances,
  createAttachmentPort,
  liveAttachmentInstances,
  markAttachmentPlacementRange,
  onAttachmentElementRetained,
  onAttachmentInstancesSettled,
} from "../../client-runtime/src/image/attachment-port";
import {
  beginDocumentHydration,
  endDocumentHydration,
} from "../../client-runtime/src/image/document-hydration";
import {
  clientHostDiagnostic,
  resolveClientImageExport,
} from "../../client-runtime/src/image/program-client-image";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";
import {
  PROGRAM_CLIENT_LIBRARY_ID,
  programClientSuccessorFor,
} from "../../client-runtime/test/image/fixtures/program-client-successor";
import { bindProgramClientSuccessor } from "@karst/client-runtime/program-client-binding";
import { qualifyProgramClientBinding } from "@karst/client-runtime/program-client-mount";
import {
  createClientInterpreterInstance,
  clientSolidWebOf,
} from "@karst/client-runtime/shared-client-adapter";
import { createRoot } from "solid-js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
});

const IMAGE = asReleaseImageId(`b3:${"7".repeat(32)}`);
const REVISION = `mpr1_b3:${"c".repeat(32)}` as const;
const libraryBytes = new TextEncoder().encode("export {};\n");
const LIBRARY_REF = Object.freeze({
  bytes: libraryBytes,
  hash: hashCanonicalId("b3:", libraryBytes),
  url: clientModuleUrl(hashCanonicalId("b3:", libraryBytes)),
  map: new Uint8Array(),
});
/** The served library as activation reads it: Solid, the web runtime and the dormant port. */
const LIBRARY = Object.freeze({
  ...solidWeb,
  ...solid,
  liveAttachmentInstances,
  onAttachmentInstancesSettled,
  onAttachmentElementRetained,
  markAttachmentPlacementRange,
}) as unknown as Readonly<Record<string, unknown>>;

type Install = (client: ClientExecutionContext) => void;
interface Compiled {
  readonly install: Install;
  readonly tables: ReadonlyMap<SlotId, AttachmentSupportTableV1>;
}

const compiled = new Map<string, Promise<Compiled>>();
/** Prepare and commit one attachment, as the browser-shell attachment controller does. */
async function attachProgram(
  message: ProgramClientSuccessorMessage,
  input: ProgramAttachmentInputV1,
): Promise<ProgramAttachmentResultV1> {
  const prepared = await prepareProgramAttachment(message, input);
  if (!prepared.ok) return prepared;
  if (!prepared.prepared.valid()) throw new Error("attachment preparation was superseded");
  return { ok: true, attachment: prepared.prepared.commit() };
}

function compile(source: string): Promise<Compiled> {
  let result = compiled.get(source);
  if (result === undefined) compiled.set(source, (result = compileOnce(source)));
  return result;
}

async function compileOnce(source: string): Promise<Compiled> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    Object.freeze({
      sessionId: "attachment-activation",
      walEpoch: "t07",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  const out = await emitRevision(
    clientInputForRevision({
      routing: undefined,
      project,
      attachmentHooks: true,
      projectId: "attachment-activation",
      authoredSiteRoster: roster,
    }),
    Object.assign(
      async () => {
        throw new Error("fixture has no ecosystem import");
      },
      { library: LIBRARY_REF },
    ),
  );
  const code = new TextDecoder().decode(out.cold.bytes);
  vi.stubGlobal("__attachmentImports", { ...solid, ...backend });
  const delivered = transformSync(code, {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            path.replaceWith(
              t.variableDeclaration(
                "const",
                path.node.specifiers.map((spec) => {
                  if (!t.isImportSpecifier(spec)) throw new Error("expected named import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.identifier("globalThis"),
                        t.identifier("__attachmentImports"),
                      ),
                      t.stringLiteral(imported),
                      true,
                    ),
                  );
                }),
              ),
            );
          },
        },
      }),
    ],
  })!.code!;
  const module = (await import(`data:text/javascript,${encodeURIComponent(delivered)}`)) as {
    default: Install;
  };
  return { install: module.default, tables: out.attachmentSupport! };
}

/** Mount the compiled native application under a client store; `before` runs ahead of rendering. */
function mount(app: Compiled, slot: SlotId, props: object, before?: () => void) {
  vi.stubGlobal("__attachmentImports", { ...solid, ...backend });
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("app/main.tsx");
  app.install(store);
  const host = document.body.appendChild(document.createElement("div"));
  before?.();
  const dispose = render(() => createComponent(store._$ref(slot) as Component, props), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { store, host };
}

function imagePort(
  store: ClientExecutionContext,
  library: Readonly<Record<string, unknown>> = LIBRARY,
) {
  const listeners = new Set<() => void>();
  let installed: ProgramClientInstalledImage | undefined = {
    releaseImageId: IMAGE,
    installation: store,
    revealGeneration: 0,
    libraryId: PROGRAM_CLIENT_LIBRARY_ID,
    library,
  };
  const port: ProgramClientImagePort = {
    current: () => installed,
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: (_installation, listener) => {
      const run = () => listener();
      listeners.add(run);
      return () => {
        listeners.delete(run);
      };
    },
    hostDiagnostic: clientHostDiagnostic,
  };
  return {
    port,
    /** The image is replaced without a successor (a cold replacement): it stops being current. */
    supersede() {
      installed = undefined;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** A declared operation naming its entry by export name in the program's one module. */
type Declared = AttachmentDeclaredOperationV1 extends infer Op
  ? Op extends AttachmentDeclaredOperationV1
    ? Omit<Op, "entry"> & { readonly exportName: string }
    : never
  : never;

/** One selection entry for `program`, its operations derived by the production contract derivation. */
function entryFor(
  programId: string,
  program: string,
  tables: Compiled["tables"],
  declared: readonly Declared[],
  priority?: number,
): AttachmentEntryV1 {
  const modulePath = `karst-programs/${programId}/Main.tsx`;
  const derived = deriveAttachmentContractV1({
    modules: [{ path: modulePath, source: program }],
    operations: declared.map(
      ({ exportName, ...op }) =>
        ({
          ...op,
          ...(priority === undefined ? {} : { priority }),
          entry: { modulePath, exportName },
        }) as AttachmentDeclaredOperationV1,
    ),
    support: attachmentSupportFromTablesV1(tables),
  });
  if (derived.kind !== "derived")
    throw new Error(`contract refused: ${JSON.stringify(derived.refusals)}`);
  return Object.freeze({
    programId,
    revisionId: REVISION,
    compatibilityId: `mpc1_b3:${"b".repeat(32)}`,
    profile: { interpreter: "relaxed" as const, hostProfileId: "relaxed/v10" },
    host: derived.host,
    operations: derived.operations,
  });
}

async function attach(
  programId: string,
  program: string,
  image: ReturnType<typeof imagePort>,
  tables: Compiled["tables"],
  entry: AttachmentEntryV1,
  events: ProgramAttachmentEventV1[] = [],
) {
  const { bytes } = await programClientSuccessorFor({
    app: {},
    programPath: `karst-programs/${programId}/Main.tsx`,
    program,
    image: IMAGE,
  });
  const result = await attachProgram(bytes, {
    image: image.port,
    entry,
    supportTables: (id) => (id === IMAGE ? tables : undefined),
    onEvent: (event) => events.push(event),
  });
  if (result.ok) cleanups.push(() => result.attachment.detach());
  return result;
}

function attached(result: Awaited<ReturnType<typeof attach>>): ProgramAttachmentV1 {
  if (!result.ok) throw new Error(`attach refused: ${JSON.stringify(result.diagnostics)}`);
  return result.attachment;
}

const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
  flush();
};

// ---------------------------------------------------------------------------------------------

const ORDERS = `import { createSignal, For } from "solid-js";
export default function Orders(props: { rows: { id: string }[]; log: (entry: string) => void }) {
  const [title, setTitle] = createSignal("orders");
  return <table><caption>{title()}</caption><tbody><For each={props.rows}>{(row) => {
    const [editing, setEditing] = createSignal(false);
    const [meta, setMeta] = createSignal<{ text: string } | null>({ text: row.id });
    return <tr><td><input /><button onClick={() => { setEditing(!editing()); props.log("native:" + row.id); }}>Edit</button></td><td><b onClick={() => setMeta(null)}>clear</b></td><td>{editing() ? "editing" : "idle"}</td></tr>;
  }}</For></tbody></table>;
}
`;

const ORDERS_SLOT = "app/main.tsx#Orders" as SlotId;
const refOf = (app: Compiled, siteId: string) =>
  app.tables.get(ORDERS_SLOT)!.anchors.find((row) => row.ref.siteId === siteId)!.ref;
/** `s14` is the row's Edit button, `s5` the table's `<tbody>`, `s11` the row's `<tr>` (a value position). */
const EDIT = "s14";
const TBODY = "s5";

const DELETE = `import { createSignal } from "solid-js";
const [confirming, setConfirming] = createSignal(false);
export function Delete(scope: { meta: () => { text: string }; editing: () => boolean }) {
  return <button class="delete" onClick={() => setConfirming(!confirming())}>{(confirming() ? "Confirm " : "Delete ") + scope.meta().text + (scope.editing() ? "*" : "")}</button>;
}
export function edit(scope: { setEditing: (value: boolean) => void }, event: Event) {
  scope.setEditing(true);
}
`;
const deleteOps = (app: Compiled): Declared[] => [
  {
    kind: "insert-after",
    operationId: "delete",
    priority: 10,
    anchor: refOf(app, EDIT),
    exportName: "Delete",
  },
  {
    kind: "replace-handler",
    operationId: "edit",
    priority: 0,
    anchor: refOf(app, EDIT),
    event: "onClick",
    exportName: "edit",
  },
];

const NOTE = `export function Note(scope: { row: { id: string } }) { return "note " + scope.row.id; }
`;
const SUMMARY = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Summary(scope: { title: () => string }) {
  return <thead class="summary" onClick={() => setCount(count() + 1)}>{scope.title() + ":" + count()}</thead>;
}
`;

function table(app: Compiled, rows: { id: string }[], before?: () => void) {
  const [list, setRows] = createSignal(rows);
  const log: string[] = [];
  const mounted = mount(
    app,
    ORDERS_SLOT,
    {
      get rows() {
        return list();
      },
      log: (entry: string) => log.push(entry),
    },
    before,
  );
  const image = imagePort(mounted.store);
  const tr = () => [...mounted.host.querySelectorAll("tbody > tr")] as HTMLTableRowElement[];
  const cell = (row: number) => tr()[row]!.querySelector("td")!;
  const click = (row: number, selector: string) => {
    (tr()[row]!.querySelector(selector) as HTMLElement).click();
    flush();
  };
  return {
    ...mounted,
    image,
    log,
    setRows,
    tr,
    cell,
    click,
    state: () => tr().map((row) => row.lastElementChild!.textContent),
    deletes: () => [...mounted.host.querySelectorAll(".delete")].map((node) => node.textContent),
  };
}

describe("live placement of an attached program", () => {
  it("attaches to a running table, keeps per-row state, and detaches to the exact native children and dispatch", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }]);
    (page.cell(0).querySelector("input") as HTMLInputElement).value = "draft";
    page.click(1, "button");
    expect(page.state()).toEqual(["idle", "editing"]);
    expect(page.log).toEqual(["native:b"]);
    const native = page.tr().map((row) => [...row.querySelector("td")!.childNodes]);

    const result = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    await settle();
    expect(result.environments()).toBe(2);
    expect(page.deletes()).toEqual(["Delete a", "Delete b*"]);
    // After Edit, at the cell's tail, between the attachment's own markers.
    expect([...page.cell(0).childNodes].map((node) => node.nodeName)).toEqual([
      "INPUT",
      "BUTTON",
      "#comment",
      "BUTTON",
      "#comment",
    ]);

    // Per-row attachment state, and the replaced Edit dispatch reading and writing the row's scope.
    page.click(0, ".delete");
    expect(page.deletes()).toEqual(["Confirm a", "Delete b*"]);
    page.click(0, "button");
    page.click(0, "button");
    expect(page.state()).toEqual(["editing", "editing"]);
    expect(page.log).toEqual(["native:b"]);
    expect(page.deletes()).toEqual(["Confirm a*", "Delete b*"]);

    result.detach();
    flush();
    expect(page.deletes()).toEqual([]);
    expect(page.tr().map((row) => [...row.querySelector("td")!.childNodes])).toEqual(native);
    expect((page.cell(0).querySelector("input") as HTMLInputElement).value).toBe("draft");
    expect(page.state()).toEqual(["editing", "editing"]);
    page.click(0, "button");
    expect(page.state()).toEqual(["idle", "editing"]);
    expect(page.log).toEqual(["native:b", "native:a"]);
    // Detach is idempotent.
    result.detach();
  }, 60_000);

  it("keeps its own range markers under the served library's wrapped insert, so detach removes every placement node", async () => {
    // The served library exports the stable-host `insert` (`web-backend.ts`), whose `noteInsert`
    // scans back from the marker for a native host's live run when handed no initial nodes. Given
    // none, it claimed the range's start marker, and a later close left the placement behind.
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }]);
    const native = page.tr().map((row) => [...row.querySelector("td")!.childNodes]);
    const image = imagePort(page.store, { ...LIBRARY, insert: backend.insert });
    const result = attached(
      await attach(
        "row-delete",
        DELETE,
        image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    await settle();
    expect(page.deletes()).toEqual(["Delete a", "Delete b"]);
    expect([...page.cell(0).childNodes].map((node) => node.nodeName)).toEqual([
      "INPUT",
      "BUTTON",
      "#comment",
      "BUTTON",
      "#comment",
    ]);
    result.detach();
    flush();
    expect(page.deletes()).toEqual([]);
    expect(page.tr().map((row) => [...row.querySelector("td")!.childNodes])).toEqual(native);
  }, 60_000);

  it("activates rows added later, follows reordered duplicate-valued keyed rows, and releases removed ones", async () => {
    const app = await compile(ORDERS);
    const first = { id: "x" };
    const second = { id: "x" };
    const page = table(app, [first, second]);
    const result = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    await settle();
    page.click(1, ".delete");
    const confirmed = page.tr()[1]!.querySelector(".delete");
    expect(page.deletes()).toEqual(["Delete x", "Confirm x"]);

    page.setRows([second, first]);
    flush();
    expect(page.deletes()).toEqual(["Confirm x", "Delete x"]);
    expect(page.tr()[0]!.querySelector(".delete")).toBe(confirmed);

    page.setRows([second, first, { id: "y" }]);
    flush();
    await settle();
    expect(page.deletes()).toEqual(["Confirm x", "Delete x", "Delete y"]);
    expect(result.environments()).toBe(3);
    page.setRows([first]);
    flush();
    expect(page.deletes()).toEqual(["Delete x"]);
    expect(result.environments()).toBe(1);
  }, 60_000);

  it("refuses anchors the running image does not support before anything activates", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }]);
    const html = page.host.innerHTML;
    const valid = entryFor("row-delete", DELETE, app.tables, deleteOps(app));
    const [handler, insert] = [
      valid.operations.find((op) => op.kind === "replace-handler")!,
      valid.operations.find((op) => op.kind !== "replace-handler")!,
    ];
    // The row's `<tr>` is a value position (placement case 3, not in V1); `s99` is no anchor at all.
    const refused = await attach("row-delete", DELETE, page.image, app.tables, {
      ...valid,
      operations: [handler, { ...insert, anchor: refOf(app, "s11") }],
    });
    const unknown = await attach("row-delete", DELETE, page.image, app.tables, {
      ...valid,
      operations: [handler, { ...insert, anchor: { ...insert.anchor, siteId: "s99" } }],
    });
    const noTables = await attachProgram(
      (
        await programClientSuccessorFor({
          app: {},
          programPath: "karst-programs/row-delete/Main.tsx",
          program: DELETE,
          image: IMAGE,
        })
      ).bytes,
      {
        image: page.image.port,
        entry: valid,
        supportTables: () => undefined,
        onEvent: () => undefined,
      },
    );
    expect(
      [refused, unknown, noTables].map((result) =>
        result.ok
          ? []
          : result.diagnostics.map((row) => [row.code, (row.params as { reason: string }).reason]),
      ),
    ).toEqual([
      [["KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE", "unsupported"]],
      [["KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE", "unknown-anchor"]],
      [
        ["KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE", "no-support-table"],
        ["KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE", "no-support-table"],
      ],
    ]);
    await settle();
    expect(page.host.innerHTML).toBe(html);
    expect([...liveAttachmentInstances(page.store)].every((instance) => instance.o === null)).toBe(
      true,
    );
    page.click(0, "button");
    expect(page.log).toEqual(["native:a"]);
  }, 60_000);

  it("places a text-valued attachment at a tail and orders placements at one position by priority, whatever their attach order", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }]);
    const deleting = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    await settle();
    const noting = attached(
      await attach(
        "row-note",
        NOTE,
        page.image,
        app.tables,
        entryFor("row-note", NOTE, app.tables, [
          {
            kind: "insert-after",
            operationId: "note",
            priority: 5,
            anchor: refOf(app, EDIT),
            exportName: "Note",
          },
        ]),
      ),
    );
    await settle();
    expect(
      [...page.cell(0).childNodes].map((node) =>
        node.nodeName === "#text" ? node.textContent : node.nodeName,
      ),
    ).toEqual([
      "INPUT",
      "BUTTON",
      "#comment",
      "note a",
      "#comment",
      "#comment",
      "BUTTON",
      "#comment",
    ]);
    // The native cells around it keep updating.
    page.click(0, "button");
    expect(page.state()).toEqual(["editing"]);
    noting.detach();
    deleting.detach();
    flush();
    expect([...page.cell(0).childNodes].map((node) => node.nodeName)).toEqual(["INPUT", "BUTTON"]);
  }, 60_000);

  it("gives every native owner its own environment: rows apart from each other and from the table", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }]);
    const rows = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    const summary = attached(
      await attach(
        "table-summary",
        SUMMARY,
        page.image,
        app.tables,
        entryFor("table-summary", SUMMARY, app.tables, [
          {
            kind: "insert-before",
            operationId: "summary",
            priority: 0,
            anchor: refOf(app, TBODY),
            exportName: "Summary",
          },
        ]),
      ),
    );
    await settle();
    expect([rows.environments(), summary.environments()]).toEqual([2, 1]);
    const head = page.host.querySelector(".summary") as HTMLElement;
    expect(head.parentElement?.nodeName).toBe("TABLE");
    expect(head.nextElementSibling?.nodeName).toBe("TBODY");
    expect(head.textContent).toBe("orders:0");
    head.click();
    flush();
    page.click(1, ".delete");
    expect(head.textContent).toBe("orders:1");
    expect(page.deletes()).toEqual(["Delete a", "Confirm b"]);
  }, 60_000);

  it("waits for the document's hydration to end; events before it reach the base handler", async () => {
    const app = await compile(ORDERS);
    let hydrating = false;
    const page = table(app, [{ id: "a" }], () => {
      beginDocumentHydration();
      hydrating = true;
    });
    try {
      const result = attached(
        await attach(
          "row-delete",
          DELETE,
          page.image,
          app.tables,
          entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
        ),
      );
      await settle();
      expect(result.environments()).toBe(0);
      expect(page.deletes()).toEqual([]);
      page.click(0, "button");
      expect(page.log).toEqual(["native:a"]);
      endDocumentHydration(true);
      hydrating = false;
      await vi.waitFor(() => expect(result.environments()).toBe(1));
      flush();
      expect(page.deletes()).toEqual(["Delete a*"]);
      page.click(0, "button");
      expect(page.log).toEqual(["native:a"]);
    } finally {
      if (hydrating) endDocumentHydration(false);
    }
  }, 60_000);

  it("contains a failing render to its owner's environment: native dispatch, rows and drafts stay, causes aggregate", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }, { id: "c" }]);
    const events: ProgramAttachmentEventV1[] = [];
    const result = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
        events,
      ),
    );
    await settle();
    (page.cell(0).querySelector("input") as HTMLInputElement).value = "draft";
    // The native row clears its `meta` signal: the attachment's `scope.meta().text` now throws.
    page.click(0, "b");
    page.click(1, "b");
    await settle();
    expect(page.deletes()).toEqual(["Delete c"]);
    expect(result.environments()).toBe(1);
    expect(page.tr()).toHaveLength(3);
    expect((page.cell(0).querySelector("input") as HTMLInputElement).value).toBe("draft");
    expect([...page.cell(0).childNodes].map((node) => node.nodeName)).toEqual(["INPUT", "BUTTON"]);
    // Edit is native again in the failed rows, replaced in the healthy one.
    page.click(0, "button");
    page.click(2, "button");
    page.click(2, "button");
    expect(page.log).toEqual(["native:a"]);
    expect(page.state()).toEqual(["editing", "idle", "editing"]);
    const failures = events
      .filter((event) => event.kind === "environment-failed")
      .map((event) => event.diagnostic);
    expect(failures).toHaveLength(2);
    expect(failures.map((row) => [row.code, row.params])).toEqual(
      [0, 1].map(() => [
        "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        {
          programId: "row-delete",
          revisionId: REVISION,
          phase: "render",
          stopCode: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
          cause: "KST_INTERPRETED_FORM_UNSUPPORTED",
        },
      ]),
    );
  }, 60_000);

  it("refuses a replacement in a handler slot whose lowering received no function", async () => {
    const source = `export default function Orders(props: { onEdit?: () => void }) {
  return <table><tbody><tr><td><button onClick={props.onEdit}>Edit</button></td></tr></tbody></table>;
}
`;
    const app = await compile(source);
    const mounted = mount(app, ORDERS_SLOT, {});
    const image = imagePort(mounted.store);
    const button = app.tables.get(ORDERS_SLOT)!.anchors.find((row) => row.handlers.length > 0)!.ref;
    const events: ProgramAttachmentEventV1[] = [];
    const handlerOnly = `export function edit(scope: {}, event: Event) {}\n`;
    const result = attached(
      await attach(
        "row-delete",
        handlerOnly,
        image,
        app.tables,
        entryFor("row-delete", handlerOnly, app.tables, [
          {
            kind: "replace-handler",
            operationId: "edit",
            priority: 0,
            anchor: button,
            event: "onClick",
            exportName: "edit",
          },
        ]),
        events,
      ),
    );
    await settle();
    expect(
      events.map((event) => [
        event.kind,
        event.diagnostic.code,
        (event.diagnostic.params as { reason?: string }).reason,
      ]),
    ).toEqual([
      ["environment-failed", "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE", "no-dispatcher"],
    ]);
    expect(result.environments()).toBe(0);
    expect(
      [...liveAttachmentInstances(mounted.store)].every((instance) =>
        (instance.o ?? []).every((slot) => slot === undefined),
      ),
    ).toBe(true);
  }, 60_000);

  it("refuses a replaced public environment while an environment is live, and stops hearing it once detached", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }]);
    // The page's runtime asks every owner of a program instance (`refreshClientEnvironment`).
    const owners = new Set<() => ProgramClientEnvironmentRefresh | undefined>();
    const port: ProgramClientImagePort = {
      ...page.image.port,
      onEnvironmentReplaced: (owner) => {
        owners.add(owner);
        return () => {
          owners.delete(owner);
        };
      },
    };
    const result = attached(
      await attach(
        "row-delete",
        DELETE,
        { ...page.image, port },
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    await settle();
    expect(result.environments()).toBe(1);
    // An environment's instance holds the object it activated with: the page reloads.
    expect([...owners].map((owner) => owner()?.ok)).toEqual([false]);
    result.detach();
    flush();
    expect(owners.size).toBe(0);
  }, 60_000);

  it("disposes every environment synchronously when the image it ran against is replaced without a successor", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }]);
    const events: ProgramAttachmentEventV1[] = [];
    const result = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
        events,
      ),
    );
    await settle();
    expect(page.deletes()).toHaveLength(2);
    page.image.supersede();
    expect(page.deletes()).toEqual([]);
    expect(result.environments()).toBe(0);
    page.click(0, "button");
    expect(page.log).toEqual(["native:a"]);
    await settle();
    expect(events.map((event) => [event.kind, event.diagnostic.code])).toEqual([
      ["stopped", "KST_ATTACHED_PROGRAM_START_FAILED"],
    ]);
  }, 60_000);
});

const PANEL = `import { createSignal, Show } from "solid-js";
export default function Panel(props: { open: () => boolean }) {
  const [label, setLabel] = createSignal("panel");
  return <section><Show when={props.open()}><div class="branch"><p class="anchor" onClick={() => setLabel("clicked")}>{label()}</p></div></Show><footer>end</footer></section>;
}
`;
const PANEL_SLOT = "app/main.tsx#Panel" as SlotId;
/** `s6` is the `<p>` inside the `Show` branch: retained again each time the branch is shown. */
const PANEL_ANCHOR = "s6";

describe("attached program lifetimes", () => {
  it("places into an element retained again after its owner settled, as a Show branch is re-shown", async () => {
    const app = await compile(PANEL);
    const [open, setOpen] = createSignal(true);
    const mounted = mount(app, PANEL_SLOT, { open });
    const image = imagePort(mounted.store);
    const anchor = app.tables
      .get(PANEL_SLOT)!
      .anchors.find((row) => row.ref.siteId === PANEL_ANCHOR)!.ref;
    const source = `export function Note(scope: { label: () => string }) { return <span>{"note " + scope.label()}</span>; }\n`;
    const result = attached(
      await attach(
        "panel-note",
        source,
        image,
        app.tables,
        entryFor("panel-note", source, app.tables, [
          { kind: "insert-after", operationId: "note", priority: 0, anchor, exportName: "Note" },
        ]),
      ),
    );
    await settle();
    const branch = () => mounted.host.querySelector(".branch")?.textContent ?? null;
    expect(branch()).toBe("panelnote panel");
    for (let index = 0; index < 3; index += 1) {
      setOpen(false);
      flush();
      expect(branch()).toBeNull();
      setOpen(true);
      flush();
      await settle();
      expect(branch()).toBe("panelnote panel");
    }
    (mounted.host.querySelector(".anchor") as HTMLElement).click();
    flush();
    expect(branch()).toBe("clickednote clicked");
    expect(result.environments()).toBe(1);
  }, 60_000);

  it("never resolves a handler export to a local of that name: a renamed export is not admitted", async () => {
    // Program normalization refuses `export { real as edit }` (KST_IMPORT_EXPORT_FORM_UNSUPPORTED), so an export name always
    // names its own declaration; activation resolves it through the module's export table.
    const aliased = `function edit(scope: { setEditing: (value: boolean) => void }, event: Event) { scope.setEditing(false); }
function real(scope: { setEditing: (value: boolean) => void }, event: Event) { scope.setEditing(true); }
export { real as edit };
`;
    await expect(
      programClientSuccessorFor({
        app: {},
        programPath: "karst-programs/row-edit/Main.tsx",
        program: aliased,
        image: IMAGE,
      }),
    ).rejects.toThrow(/KST_IMPORT_EXPORT_FORM_UNSUPPORTED/);
  }, 60_000);

  it("disposes the environment whose replacement threw at dispatch, so the owner's next event is native", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }]);
    const throwing = `export function edit(scope: { setEditing: (value: boolean) => void }, event: Event) { scope.setEditing(true); throw new Error("edit failed"); }\n`;
    const events: ProgramAttachmentEventV1[] = [];
    const result = attached(
      await attach(
        "row-edit",
        throwing,
        page.image,
        app.tables,
        entryFor("row-edit", throwing, app.tables, [
          {
            kind: "replace-handler",
            operationId: "edit",
            priority: 0,
            anchor: refOf(app, EDIT),
            event: "onClick",
            exportName: "edit",
          },
        ]),
        events,
      ),
    );
    await settle();
    const reported: unknown[] = [];
    const swallow = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", swallow);
    try {
      page.click(0, "button");
    } finally {
      window.removeEventListener("error", swallow);
    }
    await settle();
    // The throw propagated as a native handler's would, after the replacement's own write.
    expect(reported).toHaveLength(1);
    expect(page.state()).toEqual(["editing", "idle"]);
    expect(result.environments()).toBe(1);
    expect(
      events.map((event) => [
        event.diagnostic.code,
        (event.diagnostic.params as { phase?: string }).phase,
      ]),
    ).toEqual([["KST_ATTACHED_PROGRAM_OWNER_FAILED", "handler"]]);
    page.click(0, "button");
    expect(page.state()).toEqual(["idle", "idle"]);
    expect(page.log).toEqual(["native:a"]);
  }, 60_000);

  it("contains failing top-level statements and top-level effects to their environment", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }, { id: "b" }]);
    const deleting = attached(
      await attach(
        "row-delete",
        DELETE,
        page.image,
        app.tables,
        entryFor("row-delete", DELETE, app.tables, deleteOps(app)),
      ),
    );
    const statements = `const first = ([] as { size: number }[])[0];
const size = first!.size;
export function Note(scope: {}) { return "note " + size; }
`;
    const statementEvents: ProgramAttachmentEventV1[] = [];
    const broken = attached(
      await attach(
        "row-broken",
        statements,
        page.image,
        app.tables,
        entryFor("row-broken", statements, app.tables, [
          {
            kind: "insert-after",
            operationId: "note",
            priority: 5,
            anchor: refOf(app, EDIT),
            exportName: "Note",
          },
        ]),
        statementEvents,
      ),
    );
    const effect = `import { createEffect, createSignal } from "solid-js";
const [clicks, setClicks] = createSignal(0);
createEffect(() => clicks(), (value) => { if (value > 0) throw new Error("effect failed"); });
export function Tally(scope: {}) { return <i class="tally" onClick={() => setClicks(clicks() + 1)}>tally</i>; }
`;
    const effectEvents: ProgramAttachmentEventV1[] = [];
    const tallies = attached(
      await attach(
        "row-tally",
        effect,
        page.image,
        app.tables,
        entryFor("row-tally", effect, app.tables, [
          {
            kind: "insert-after",
            operationId: "tally",
            priority: 20,
            anchor: refOf(app, EDIT),
            exportName: "Tally",
          },
        ]),
        effectEvents,
      ),
    );
    await settle();
    expect([deleting.environments(), broken.environments(), tallies.environments()]).toEqual([
      2, 0, 2,
    ]);
    expect(
      statementEvents.map((event) => [
        event.diagnostic.code,
        (event.diagnostic.params as { phase: string }).phase,
      ]),
    ).toEqual([
      ["KST_ATTACHED_PROGRAM_OWNER_FAILED", "statements"],
      ["KST_ATTACHED_PROGRAM_OWNER_FAILED", "statements"],
    ]);

    page.click(0, ".tally");
    await settle();
    expect(tallies.environments()).toBe(1);
    expect(page.host.querySelectorAll(".tally")).toHaveLength(1);
    expect(
      effectEvents.map((event) => [
        event.diagnostic.code,
        (event.diagnostic.params as { phase: string }).phase,
      ]),
    ).toEqual([["KST_ATTACHED_PROGRAM_OWNER_FAILED", "effect"]]);
    // The other programs and the native rows keep running.
    expect(page.deletes()).toEqual(["Delete a", "Delete b"]);
    page.click(1, ".delete");
    expect(page.deletes()).toEqual(["Delete a", "Confirm b"]);
  }, 60_000);

  it("stops an environment's top-level effects when it detaches", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }]);
    // A top-level effect tracks the native row's `editing` once the attachment's own handler hands
    // it a reader, and writes what it saw into the table's caption through the native setter.
    const watcher = `import { createEffect, createSignal } from "solid-js";
const [reader, setReader] = createSignal<(() => boolean) | undefined>(undefined);
let write: ((text: string) => void) | undefined;
createEffect(() => { const read = reader(); return read === undefined ? undefined : read(); }, (editing) => {
  if (editing !== undefined) write?.("seen " + String(editing));
});
export function Seen(scope: { editing: () => boolean; setTitle: (text: string) => void }) {
  write = (text) => scope.setTitle(text);
  return <i class="seen" onClick={() => setReader(() => () => scope.editing())}>seen</i>;
}
`;
    const watchEvents: ProgramAttachmentEventV1[] = [];
    const result = attached(
      await attach(
        "row-watch",
        watcher,
        page.image,
        app.tables,
        entryFor("row-watch", watcher, app.tables, [
          {
            kind: "insert-after",
            operationId: "seen",
            priority: 0,
            anchor: refOf(app, EDIT),
            exportName: "Seen",
          },
        ]),
        watchEvents,
      ),
    );
    await settle();
    const caption = () => page.host.querySelector("caption")!.textContent;
    expect(watchEvents).toEqual([]);
    page.click(0, ".seen");
    await settle();
    expect(caption()).toBe("seen false");
    page.click(0, "button");
    await settle();
    expect(caption()).toBe("seen true");
    result.detach();
    flush();
    expect(page.host.querySelector(".seen")).toBeNull();
    page.click(0, "button");
    await settle();
    expect(page.state()).toEqual(["idle"]);
    expect(caption()).toBe("seen true");
  }, 60_000);

  it("forgets a multiple-view instance's view when the owner that rendered it is disposed", async () => {
    const app = await compile(ORDERS);
    const page = table(app, [{ id: "a" }]);
    const source = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Counter(scope: {}) { return <i class="counter" onClick={() => setCount(count() + 1)}>{String(count())}</i>; }
`;
    const { bytes } = await programClientSuccessorFor({
      app: {},
      programPath: "karst-programs/views/Main.tsx",
      program: source,
      image: IMAGE,
    });
    const bound = bindProgramClientSuccessor(bytes, { image: page.image.port });
    if (!bound.ok) throw new Error("bind refused");
    const binding = bound.binding;
    cleanups.push(() => binding.release());
    const qualified = await qualifyProgramClientBinding(binding);
    if (!qualified.ok) throw new Error("qualify refused");
    const web = clientSolidWebOf(LIBRARY);
    if (!web.ok) throw new Error("library incomplete");
    const { prepared } = qualified;
    const created = createClientInterpreterInstance({
      web: web.web,
      execution: prepared.execution,
      hostRegistry: prepared.registry,
      sourceOrigins: prepared.sourceOrigins,
      view: prepared.view,
      profile: prepared.profile,
      identity: {
        activationId: binding.activationId,
        revisionId: binding.programRevisionId,
      },
      multipleViews: true,
      resolveEnvironment: (slot) => binding.resolveEnvironment(slot),
      resolveExternal: (slot) => binding.externalBindings.resolve(slot),
      resolveCrossHost: (slot) => binding.resolveCrossHost(slot),
      hostDiagnostic: (error) => page.image.port.hostDiagnostic(error),
      onFailure: () => undefined,
    });
    if (!created.ok) throw new Error("instance refused");
    const instance = created.instance;
    cleanups.push(() => instance.dispose());
    const entryId = prepared.view.partition.entries.find(
      (row) => row.exportName === "Counter",
    )!.entryId;
    // One key re-shown three times: each show after a disposal renders a view of its own.
    const key = {};
    const shown: unknown[] = [];
    for (let index = 0; index < 3; index += 1) {
      createRoot((dispose) => {
        shown.push(instance.render(entryId, {}, key));
        expect(instance.render(entryId, {}, key)).toBe(shown.at(-1));
        dispose();
      });
    }
    expect(new Set(shown).size).toBe(3);
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// Scope and interpreter updates settle with the native reveal. The native application,
// its successor deltas and their support tables come from the production compiler; the reveal is
// the real patch loader's prepared commit (signal continuity and rollback capture included); the
// image port follows the loader as `boot.ts`'s installed-image port does.

const T08_ACTIVATION_R1 = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";
const T08_ACTIVATION_R2 = "6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b";
const T08_PROJECT = `npr2_b3:${"8".repeat(CANONICAL_DIGEST_HEX_LENGTH)}` as const;
const T08_ROWS = (meta: string) => `import { createSignal, createStore, For } from "solid-js";
function Row(props: { row: { id: string }; log: (entry: string) => void }) {
  const [editing, setEditing] = createSignal(false);
  const [meta, setMeta] = createSignal<{ text: string } | null>(${meta});
  const [draft, setDraft] = createStore({ nested: { edits: 0 } });
  return <tr><td><button onClick={() => { setEditing(!editing()); setDraft((d) => { d.nested.edits += 1; }); props.log("native:" + props.row.id); }}>Edit</button></td><td>{editing() ? "editing" : "idle"}</td><td>{props.row.id + ":" + draft.nested.edits}</td></tr>;
}
export function label() { return "label"; }
export default function Orders(props: { rows: { id: string }[]; log: (entry: string) => void }) {
  const [title, setTitle] = createSignal("orders");
  return <table><caption>{title()}</caption><tbody><For each={props.rows}>{(row) => <Row row={row} log={props.log} />}</For></tbody></table>;
}
`;
const T08_ROW_SLOT = "app/main.tsx#Row" as SlotId;
/** The running source, a compatible body edit (a static cell), and one whose row body throws for row `c`. */
const T08_V1 = T08_ROWS("{ text: props.row.id }");
const T08_V2 = T08_V1.replace(`<td>{editing()`, `<td class="v2">{editing()`);
const T08_META = T08_ROWS(`props.row.id === "c" ? null : { text: props.row.id + "2" }`);
const T08_BROKEN = T08_V1.replace(
  `const [draft, setDraft]`,
  `if (props.row.id === "c") throw new TypeError("row c");\n  const [draft, setDraft]`,
);

interface T08Compiled {
  readonly input: Parameters<typeof emitRevision>[0];
  readonly roster: ReturnType<typeof deriveAuthenticatedAuthoredSiteRoster>;
  readonly emitted: Awaited<ReturnType<typeof emitRevision>>;
  readonly imageId: ReturnType<typeof asReleaseImageId>;
}

const t08Builder = Object.assign(
  async () => {
    throw new Error("fixture has no ecosystem import");
  },
  { library: LIBRARY_REF },
);

const t08Compiled = new Map<string, Promise<T08Compiled>>();
function t08Compile(source: string, seq: number): Promise<T08Compiled> {
  const key = `${seq}\u0000${source}`;
  let result = t08Compiled.get(key);
  if (result === undefined) {
    t08Compiled.set(
      key,
      (result = (async () => {
        const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
          catalogRecords: NO_CATALOG_RECORDS_V1,
          admitsVehicleSpecifier: () => true,
        });
        const roster = deriveAuthenticatedAuthoredSiteRoster(
          project,
          Object.freeze({
            sessionId: "attachment-t08",
            walEpoch: "t08",
            seq,
            projectId: T08_PROJECT,
          }),
        );
        const input = clientInputForRevision({
          routing: undefined,
          project,
          attachmentHooks: true,
          projectId: T08_PROJECT,
          authoredSiteRoster: roster,
        });
        const emitted = await emitRevision(input, t08Builder);
        return { input, roster, emitted, imageId: asReleaseImageId(emitted.cold.hash) };
      })()),
    );
  }
  return result;
}

/** Evaluate one emitted module in this realm, its library imports bound to the test's Solid. */
async function t08Evaluate(bytes: Uint8Array): Promise<unknown> {
  const code = new TextDecoder().decode(bytes);
  const delivered = transformSync(code, {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            path.replaceWith(
              t.variableDeclaration(
                "const",
                path.node.specifiers.map((spec) => {
                  if (!t.isImportSpecifier(spec)) throw new Error("expected named import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.identifier("globalThis"),
                        t.identifier("__attachmentImports"),
                      ),
                      t.stringLiteral(imported),
                      true,
                    ),
                  );
                }),
              ),
            );
          },
        },
      }),
    ],
  })!.code!;
  return import(`data:text/javascript,${encodeURIComponent(delivered)}`);
}

function t08SignalPlan(
  successor: T08Compiled,
  predecessor: T08Compiled | null,
  reset: (slotLocal: string) => boolean = () => false,
) {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: {
      sessionId: "attachment-t08",
      walEpoch: "t08",
      seq: predecessor === null ? 0 : 1,
      projectId: T08_PROJECT,
    },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    ...(predecessor === null ? {} : { correspondenceId: `pci1_b3:${"7".repeat(32)}` }),
    rosterId: successor.roster.rosterId,
  });
  const facts = successor.emitted.signalFacts;
  const plan = runtimeSignalPlanV1({
    revision: 1,
    sourceTarget,
    imageId: successor.imageId,
    predecessorImageId: predecessor?.imageId ?? null,
    origins: facts.origins.map((origin) => ({
      originId: origin.originId,
      declarationSlot: origin.declarationSlot,
      declaration: { rosterId: sourceTarget.rosterId, ref: origin.declaration.ref },
      fingerprint: origin.fingerprint,
      transferable: origin.transferable,
      // A null fingerprint never transfers.
      predecessor:
        predecessor === null || origin.fingerprint === null || reset(origin.originId)
          ? { kind: "none" as const, reason: "unmatched-target" as const }
          : {
              kind: "preserved" as const,
              originId: origin.originId,
              declarationSlot: origin.declarationSlot,
            },
    })),
    links: facts.links.map((link) => ({
      declarationSlot: link.declarationSlot,
      site: link.site,
      kind: link.kind,
      placement:
        link.placement.kind === "passed-children"
          ? { kind: "passed-children" as const, receiversSingleShot: false }
          : link.placement,
    })),
    untagged: [],
    moves:
      predecessor === null
        ? []
        : successor.emitted.authoredSiteBindings
            .filter((binding) => binding.runtimePath.at(-1)?.kind === "for")
            .map((binding) => ({ from: binding.runtimePath, to: binding.runtimePath })),
  });
  return { plan, sourceTarget };
}

/** The successor's patch manifest for its changed `Orders` declaration, with the delta module staged. */
async function t08Patch(
  modules: Map<string, unknown>,
  predecessor: T08Compiled,
  successor: T08Compiled,
  reset?: (originId: string) => boolean,
): Promise<PatchManifest> {
  const delta = await linkedDelta(successor.input, successor.emitted, T08_ROW_SLOT);
  modules.set(delta.url, await t08Evaluate(delta.bytes));
  const { plan, sourceTarget } = t08SignalPlan(successor, predecessor, reset);
  return admitPatchManifest({
    imageId: successor.imageId,
    compilerExecutionId: successor.imageId,
    projectId: T08_PROJECT,
    library: [{ url: LIBRARY_REF.url, hash: LIBRARY_REF.hash }],
    cold: { url: successor.emitted.cold.url, hash: successor.emitted.cold.hash },
    entry: ORDERS_SLOT,
    ecosystemTouched: [],
    predecessorImageId: predecessor.imageId,
    deltas: [{ slot: T08_ROW_SLOT, url: delta.url, hash: delta.hash }],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: successor.imageId,
      predecessorImageId: predecessor.imageId,
      bindings: successor.emitted.authoredSiteBindings.map((binding) => ({
        address: { rosterId: successor.roster.rosterId, ref: binding.ref },
        declarationSlot: binding.declarationSlot,
        runtimePath: binding.runtimePath,
      })),
      renames: [],
      disposals: [],
    }),
    signalPlan: plan,
  });
}

const NO_QUERY_BINDINGS: BeginNativeRouterQueryBindings = () =>
  Object.freeze({
    binderFor: () => () => () => () =>
      Promise.reject(new Error("no native router query in this harness")),
    touchedSlots: new Set<SlotId>(),
    commit() {
      /* nothing bound */
    },
    abort() {
      /* nothing bound */
    },
  });

/** A running `Orders` table under a real patch loader, with the installed-image port it drives. */
async function t08Table(rows: readonly { id: string }[]) {
  const v1 = await t08Compile(T08_V1, 0);
  vi.stubGlobal("__attachmentImports", { ...solid, ...backend });
  const install = ((await t08Evaluate(v1.emitted.cold.bytes)) as { default: Install }).default;
  const initial = rows.map((row) => ({ ...row }));
  const [list, setRows] = createSignal(initial);
  const log: string[] = [];
  const mounted = mount({ install, tables: v1.emitted.attachmentSupport! }, ORDERS_SLOT, {
    get rows() {
      return list();
    },
    log: (entry: string) => log.push(entry),
  });
  const modules = new Map<string, unknown>();
  const reports: string[] = [];
  const listeners = new Set<(successor?: ProgramClientImageSuccessor) => void>();
  let loader!: ReturnType<typeof createPatchLoader>;
  loader = createPatchLoader({
    initialImageId: v1.imageId,
    initialCompilerExecutionId: v1.imageId,
    libraryReloadRequired: (m) => m.library.map((ref) => ref.hash).join(",") !== LIBRARY_REF.hash,
    initialSignalPlan: t08SignalPlan(v1, null).plan,
    moduleBroker: Object.freeze({
      async importServed(ref: { readonly url: string }) {
        const module = modules.get(ref.url);
        if (module === undefined) throw new Error(`missing module: ${ref.url}`);
        return module;
      },
      importAuthored: async () => {
        throw new Error("no authored dynamic import");
      },
    }) as Parameters<typeof createPatchLoader>[0]["moduleBroker"],
    report: (diagnostic) => {
      reports.push(diagnostic.code);
    },
    installErrorHandler: () => ({ uninstall: () => undefined }),
    beginNativeRouterQueryBindings: NO_QUERY_BINDINGS,
    // `boot.ts` `supersedeInstalledClientImage`: every registration fires once.
    onRevealStart: (successor) => {
      const pending = [...listeners];
      listeners.clear();
      for (const listener of pending) listener(successor);
    },
  });
  cleanups.push(() => loader.dispose());
  // `boot.ts` `installedClientImage`, over this loader.
  const port: ProgramClientImagePort = {
    current: () =>
      (loader.failedSuccessorId !== null && !loader.predecessorRestored) ||
      loader.installedImageId === null
        ? undefined
        : {
            releaseImageId: loader.installedImageId,
            installation: mounted.store,
            revealGeneration: loader.revealGeneration,
            libraryId: PROGRAM_CLIENT_LIBRARY_ID,
            library: LIBRARY,
          },
    resolveExport: (installation, modulePath, exportName) =>
      resolveClientImageExport(installation as ClientExecutionContext, modulePath, exportName),
    onSuperseded: (_installation, listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hostDiagnostic: clientHostDiagnostic,
  };
  const tables = new Map<string, Compiled["tables"]>([[v1.imageId, v1.emitted.attachmentSupport!]]);
  const tr = () => [...mounted.host.querySelectorAll("tbody > tr")] as HTMLTableRowElement[];
  const click = (row: number, selector: string) => {
    (tr()[row]!.querySelector(selector) as HTMLElement).click();
    flush();
  };
  return {
    ...mounted,
    v1,
    loader,
    port,
    log,
    reports,
    modules,
    tables,
    setRows,
    tr,
    click,
    rows: initial,
    /** Each row's native `editing` and store cells, as the native row renders them. */
    native: () =>
      tr().map((row) => `${row.children[1]!.textContent} ${row.children[2]!.textContent}`),
    deletes: () => [...mounted.host.querySelectorAll(".delete")].map((node) => node.textContent),
    caption: () => mounted.host.querySelector("caption")!.textContent,
    /** Prepare `successor` as a patch and commit it in one reveal with `participant`. */
    async reveal(
      successor: T08Compiled,
      participant: ClientRevealParticipant,
      reset?: (originId: string) => boolean,
    ) {
      tables.set(successor.imageId, successor.emitted.attachmentSupport!);
      const handle = await applyReservedPatch(
        loader,
        await t08Patch(modules, v1, successor, reset),
      );
      let thrown: unknown;
      try {
        handle.commit(participant);
      } catch (error) {
        thrown = error;
      }
      flush();
      return thrown;
    },
  };
}

const T08_DELETE = (
  label: string,
  server = "removed",
  confirm = "Confirm",
) => `import { createSignal, createStore, onCleanup } from "solid-js";
const [audit, setAudit] = createStore({ entries: [] as string[] });
export async function remove(id: string) { "use server"; return "${server} " + id; }
async function act(id: string) {
  const answer = await remove(id);
  setAudit((state) => { state.entries.push(answer); });
}
export function Delete(scope: {
  editing: () => boolean; setEditing: (value: boolean) => void; meta: () => { text: string } | null;
  draft: { nested: { edits: number } };
}) {
  const editing = scope.editing;
  const setEditing = scope.setEditing;
  const draft = scope.draft;
  const text = scope.meta()!.text;
  const [confirming, setConfirming] = createSignal(false);
  return <button class="delete" onClick={() => {
    if (!confirming()) { setConfirming(true); setAudit((state) => { state.entries.push("confirm"); }); return; }
    setEditing(false);
    void act(text);
  }}>{(confirming() ? "${confirm} " : "${label} ") + text + " " + draft.nested.edits + (editing() ? "*" : "") + " #" + audit.entries.length}</button>;
}
`;

/** One selection entry of `program` at `revisionId`, its operations derived against `tables`. */
function t08Entry(
  program: string,
  tables: Compiled["tables"],
  revisionId = REVISION,
  side: "insert-after" | "insert-before" = "insert-after",
): AttachmentEntryV1 {
  const anchor = tables.get(T08_ROW_SLOT)!.anchors.find((row) => row.handlers.length > 0)!.ref;
  return {
    ...entryFor("row-delete", program, tables, [
      side === "insert-after"
        ? {
            kind: "insert-after",
            operationId: "delete",
            priority: 10,
            anchor,
            exportName: "Delete",
          }
        : {
            kind: "insert-before",
            operationId: "delete",
            priority: 10,
            anchor,
            exportName: "Delete",
          },
    ]),
    revisionId,
  };
}

async function t08Attach(
  page: Awaited<ReturnType<typeof t08Table>>,
  program: string,
  calls: unknown[] = [],
  answer: (call: {
    readonly activationId: string;
    readonly entryId?: string;
  }) => Promise<unknown> = async (call) => `answer ${call.activationId}`,
) {
  const events: ProgramAttachmentEventV1[] = [];
  const { bytes } = await programClientSuccessorFor({
    app: {},
    programPath: "karst-programs/row-delete/Main.tsx",
    program,
    image: page.v1.imageId,
    activationId: T08_ACTIVATION_R1,
  });
  const dispatch: ProgramClientCrossHostDispatchPort = {
    dispatch: (call) => {
      calls.push(call);
      return answer(call);
    },
  };
  const result = attached(
    await attachProgram(bytes, {
      image: page.port,
      dispatch,
      entry: t08Entry(program, page.v1.emitted.attachmentSupport!),
      supportTables: (id) => page.tables.get(id),
      onEvent: (event) => events.push(event),
    }),
  );
  cleanups.push(() => result.detach());
  await settle();
  return { attachment: result, events, dispatch };
}

describe("settling scope and interpreter updates with the native reveal", () => {
  const settleWith = (
    attachment: ProgramAttachmentV1,
    entry: () => AttachmentEntryV1,
    log: string[] = [],
  ): ClientRevealParticipant => ({
    commit: () => {
      log.push("commit");
    },
    settle: () => {
      log.push("settle");
      attachment.settle(entry());
    },
    abort: () => {
      log.push("abort");
      attachment.settle(entry());
    },
  });

  it("keeps each row's confirmation across a native body edit and a row reorder, and rebinds copied getters, setters and proxies", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    const { attachment } = await t08Attach(page, T08_DELETE("Delete"));
    page.click(0, "button");
    page.click(1, ".delete");
    expect(page.native()).toEqual(["editing a:1", "idle b:0"]);
    expect(page.deletes()).toEqual(["Delete a 1* #0", "Confirm b 0 #1"]);
    const stale = page.tr()[1]!.querySelector(".delete") as HTMLElement & {
      _$$click?: (event: unknown) => unknown;
    };
    // The rows move: each environment moves with its row.
    page.setRows([page.rows[1]!, page.rows[0]!]);
    flush();
    expect(page.native()).toEqual(["idle b:0", "editing a:1"]);
    expect(page.deletes()).toEqual(["Confirm b 0 #1", "Delete a 1* #0"]);

    const v2 = await t08Compile(T08_V2, 1);
    const order: string[] = [];
    const thrown = await page.reveal(
      v2,
      settleWith(
        attachment,
        () => t08Entry(T08_DELETE("Delete"), v2.emitted.attachmentSupport!),
        order,
      ),
    );
    expect(thrown).toBeUndefined();
    expect(order).toEqual(["commit", "settle"]);
    expect(page.loader.installedImageId).toBe(v2.imageId);
    expect(page.host.querySelectorAll("td.v2")).toHaveLength(2);
    // Native state carried by native continuity; attachment state by the refresh.
    expect(page.native()).toEqual(["idle b:0", "editing a:1"]);
    expect(page.deletes()).toEqual(["Confirm b 0 #1", "Delete a 1* #0"]);
    expect(attachment.environments()).toBe(2);
    // The copied getter and proxy read the successor's cells: a native edit shows at once.
    page.click(0, "button");
    expect(page.native()).toEqual(["editing b:1", "editing a:1"]);
    expect(page.deletes()).toEqual(["Confirm b 1* #1", "Delete a 1* #0"]);
    // The copied setter writes the successor's cell.
    page.click(0, ".delete");
    await settle();
    expect(page.native()).toEqual(["idle b:1", "editing a:1"]);
    // A predecessor run's callback refuses instead of running against retired scope.
    // The refresh re-ran the entry: the predecessor run's nodes left the document, and their
    // handler refuses instead of writing through retired scope.
    expect(stale.isConnected).toBe(false);
    expect(() => stale._$$click!({ currentTarget: stale })).toThrow(
      /KST_INTERPRETER_EVALUATION_INVALID/,
    );
  }, 60_000);

  it("contains a refresh that fails on the last row to that row, and settles the others in the same reveal", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }, { id: "c" }]);
    const { attachment, events } = await t08Attach(page, T08_DELETE("Delete"));
    for (const row of [0, 1, 2]) page.click(row, ".delete");
    // Module state is per environment: each row counts its own audit entries.
    expect(page.deletes()).toEqual(["Confirm a 0 #1", "Confirm b 0 #1", "Confirm c 0 #1"]);

    // The successor re-initializes `meta` (o1); row c's becomes null, so its entry throws on re-run.
    const meta = await t08Compile(T08_META, 1);
    const thrown = await page.reveal(
      meta,
      settleWith(attachment, () => t08Entry(T08_DELETE("Delete"), meta.emitted.attachmentSupport!)),
      (originId) => originId === "o1",
    );
    await settle();
    expect(thrown).toBeUndefined();
    expect(page.loader.installedImageId).toBe(meta.imageId);
    expect(page.deletes()).toEqual(["Confirm a2 0 #1", "Confirm b2 0 #1"]);
    expect(page.tr()).toHaveLength(3);
    expect(attachment.environments()).toBe(2);
    expect(
      events.map((event) => [event.kind, event.diagnostic.code, event.diagnostic.params]),
    ).toEqual([
      [
        "environment-failed",
        "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        expect.objectContaining({ phase: "refresh", cause: "KST_INTERPRETED_FORM_UNSUPPORTED" }),
      ],
    ]);
    // The settled rows keep working.
    page.click(1, ".delete");
    await settle();
    expect(page.deletes()).toEqual(["Confirm a2 0 #1", "Confirm b2 0 #2"]);
  }, 60_000);

  it("restores every row's environment and state after a failed native reveal, and settles a retry", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }, { id: "c" }]);
    const { attachment, events } = await t08Attach(page, T08_DELETE("Delete"));
    page.click(1, ".delete");
    page.click(2, "button");
    const before = ["Delete a 0 #0", "Confirm b 0 #1", "Delete c 1* #0"];
    expect(page.deletes()).toEqual(before);

    const entry = () => t08Entry(T08_DELETE("Delete"), page.v1.emitted.attachmentSupport!);
    const order: string[] = [];
    const broken = await t08Compile(T08_BROKEN, 1);
    const thrown = await page.reveal(broken, settleWith(attachment, entry, order));
    await settle();
    expect(thrown).toBeDefined();
    expect(order).toEqual(["commit", "abort"]);
    expect(page.loader.installedImageId).toBe(page.v1.imageId);
    expect(page.loader.failedSuccessorId).toBe(broken.imageId);
    expect(page.loader.predecessorRestored).toBe(true);
    expect(page.port.current()?.releaseImageId).toBe(page.v1.imageId);
    expect(page.native()).toEqual(["idle a:0", "idle b:0", "editing c:1"]);
    expect(page.deletes()).toEqual(before);
    expect(attachment.environments()).toBe(3);
    expect(events).toEqual([]);
    page.click(1, ".delete");
    await settle();
    expect(page.deletes()).toEqual(["Delete a 0 #0", "Confirm b 0 #2", "Delete c 1* #0"]);

    // A retry of a good successor settles as usual.
    page.click(0, ".delete");
    const v2 = await t08Compile(T08_V2, 2);
    expect(
      await page.reveal(
        v2,
        settleWith(attachment, () => t08Entry(T08_DELETE("Delete"), v2.emitted.attachmentSupport!)),
      ),
    ).toBeUndefined();
    await settle();
    expect(page.loader.installedImageId).toBe(v2.imageId);
    expect(page.deletes()).toEqual(["Confirm a 0 #1", "Confirm b 0 #2", "Delete c 1* #0"]);
    expect(attachment.environments()).toBe(3);
    expect(events).toEqual([]);
  }, 60_000);

  it("settles a reveal no participant joined at the next microtask", async () => {
    const page = await t08Table([{ id: "a" }]);
    const { attachment } = await t08Attach(page, T08_DELETE("Delete"));
    page.click(0, ".delete");
    const v2 = await t08Compile(T08_V2, 1);
    expect(
      await page.reveal(v2, {
        commit() {
          /* nothing joins */
        },
        abort() {
          /* nothing joins */
        },
      }),
    ).toBeUndefined();
    await settle();
    expect(page.deletes()).toEqual(["Confirm a 0 #1"]);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  const R2 = `mpr1_b3:${"9".repeat(32)}` as const;
  async function t08Revision(
    page: Awaited<ReturnType<typeof t08Table>>,
    attachment: ProgramAttachmentV1,
    program: string,
    options: {
      readonly app?: Readonly<Record<string, string>>;
      readonly side?: "insert-after" | "insert-before";
    } = {},
  ) {
    const image = page.port.current()!.releaseImageId;
    const { bytes } = await programClientSuccessorFor({
      app: options.app ?? {},
      programPath: "karst-programs/row-delete/Main.tsx",
      program,
      image,
      activationId: T08_ACTIVATION_R2,
      programRevisionId: R2,
      predecessorProgramRevisionId: REVISION,
    });
    const prepared = await attachment.prepareRevision(
      bytes,
      t08Entry(program, page.tables.get(image)!, R2, options.side),
    );
    if (!prepared.ok) throw new Error(`revision refused: ${JSON.stringify(prepared.diagnostics)}`);
    return prepared.revision;
  }

  it("updates a selection-only source change in place, carrying each row's state, while a held call completes", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    const calls: { readonly activationId: string; readonly entryId?: string }[] = [];
    const held: Array<(value: unknown) => void> = [];
    const answered: unknown[] = [];
    // The click only issues the call: an R1 continuation would be a retired run's after the update.
    const issueOnly = (source: string) => source.replace("void act(text);", "void remove(text);");
    const { attachment } = await t08Attach(
      page,
      issueOnly(T08_DELETE("Delete")),
      calls,
      (call) =>
        new Promise((resolve) => {
          held.push(() => {
            answered.push(call.activationId);
            resolve(`removed by ${call.activationId}`);
          });
        }),
    );
    page.click(0, ".delete");
    page.click(0, ".delete");
    page.click(1, ".delete");
    expect(calls.map((call) => call.activationId)).toEqual([T08_ACTIVATION_R1]);
    expect(page.deletes()).toEqual(["Confirm a 0 #1", "Confirm b 0 #1"]);
    page.click(0, "button");
    expect(page.deletes()).toEqual(["Confirm a 1* #1", "Confirm b 0 #1"]);

    // The revision is qualified against the running preparation: its host registry is reused.
    const counts = new Map<string, number>();
    const sinkSlot = globalThis as { __karstWorkSinkV1?: unknown };
    const previousSink = sinkSlot.__karstWorkSinkV1;
    sinkSlot.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    let revision: Awaited<ReturnType<typeof t08Revision>>;
    try {
      revision = await t08Revision(
        page,
        attachment,
        issueOnly(T08_DELETE("Remove", "deleted", "Really")),
      );
    } finally {
      sinkSlot.__karstWorkSinkV1 = previousSink;
    }
    expect(counts.get("client-runtime.interpreted-prepare.registry-reused")).toBe(1);
    const begun = revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    begun.commit();
    flush();
    expect(attachment.activationId).toBe(T08_ACTIVATION_R2);
    expect(attachment.programRevisionId).toBe(R2);
    // Module state (the audit store) and each row's confirmation carry by origin.
    expect(page.deletes()).toEqual(["Really a 1* #1", "Really b 0 #1"]);
    expect(attachment.environments()).toBe(2);

    // The R1 call completes after the update; the update neither waited for it nor dropped it.
    held.shift()!(undefined);
    await settle();
    expect(answered).toEqual([T08_ACTIVATION_R1]);
    expect(calls[0]!.activationId).toBe(T08_ACTIVATION_R1);
    // A call after the update runs R2's handler (it clears the native `editing`).
    page.click(0, ".delete");
    expect(page.deletes()).toEqual(["Really a 1 #1", "Really b 0 #1"]);
    expect(calls).toHaveLength(2);
    // R2 changed the server function: its own entry, served through R2's activation.
    expect(calls[1]!.entryId).not.toBe(calls[0]!.entryId);
    expect(calls[1]!.activationId).toBe(T08_ACTIVATION_R2);
    held.shift()!(undefined);
    await settle();
    expect(page.deletes()).toEqual(["Really a 1 #1", "Really b 0 #1"]);
  }, 60_000);

  it("aborts every row's in-place update when the last row's preparation fails, and keeps the running revision", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }, { id: "c" }]);
    const { attachment, events } = await t08Attach(page, T08_DELETE("Delete"));
    page.click(1, ".delete");
    const before = ["Delete a 0 #0", "Confirm b 0 #1", "Delete c 0 #0"];
    expect(page.deletes()).toEqual(before);
    const failing = T08_DELETE("Remove").replace(
      `const [confirming, setConfirming]`,
      `if (text === "c") throw new TypeError("row c");\n  const [confirming, setConfirming]`,
    );
    const revision = await t08Revision(page, attachment, failing);
    const begun = revision.begin();
    expect(begun.ok).toBe(false);
    expect(
      !begun.ok &&
        begun.diagnostics.map((row) => [row.code, (row.params as { reason: string }).reason]),
    ).toEqual([["KST_ATTACHED_PROGRAM_UPDATE_REFUSED", "update-failed"]]);
    flush();
    expect(attachment.programRevisionId).toBe(REVISION);
    expect(attachment.activationId).toBe(T08_ACTIVATION_R1);
    expect(page.deletes()).toEqual(before);
    expect(attachment.environments()).toBe(3);
    expect(events).toEqual([]);
    page.click(1, ".delete");
    await settle();
    expect(page.deletes()).toEqual(["Delete a 0 #0", "Confirm b 0 #2", "Delete c 0 #0"]);
  }, 60_000);

  // A rendered view keeps its scope object across an in-place update, so the
  // update re-shapes it to the target's contract (and an abort back to the running one).
  const KEYS_R1 = `export function Delete(scope: { editing: () => boolean; meta: () => { text: string } | null }) {
  return <span class="delete">{scope.meta()!.text + (scope.editing() ? "*" : "")}</span>;
}
`;
  const KEYS_R2 = `export function Delete(scope: { meta: () => { text: string } | null; setMeta: (value: { text: string }) => void }) {
  return <button class="delete" onClick={() => scope.setMeta({ text: "z" })}>{scope.meta()!.text + "+"}</button>;
}
`;

  it("re-shapes each view's scope to the updated contract: a dependency the update adds is readable and writable", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    const { attachment } = await t08Attach(page, KEYS_R1);
    page.click(0, "button");
    expect(page.deletes()).toEqual(["a*", "b"]);
    const revision = await t08Revision(page, attachment, KEYS_R2);
    const begun = revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    begun.commit();
    flush();
    expect(page.deletes()).toEqual(["a+", "b+"]);
    // The added setter writes the native row's cell.
    page.click(1, ".delete");
    expect(page.deletes()).toEqual(["a+", "z+"]);
  }, 60_000);

  it("re-shapes the scopes back when an update aborts: the running contract's dependency reads again", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    const { attachment, events } = await t08Attach(page, KEYS_R1);
    page.click(0, "button");
    // R2 drops \`editing\`; its re-run throws on row b, so the update reverts and R1's bodies re-run
    // reading \`scope.editing()\`, which exists again.
    const failing = KEYS_R2.replace(
      "return <button",
      `if (scope.meta()!.text === "b") throw new TypeError("row b");\n  return <button`,
    );
    const revision = await t08Revision(page, attachment, failing);
    expect(revision.begin().ok).toBe(false);
    flush();
    expect(page.deletes()).toEqual(["a*", "b"]);
    page.click(1, "button");
    expect(page.deletes()).toEqual(["a*", "b*"]);
    expect(events).toEqual([]);
    expect(attachment.programRevisionId).toBe(REVISION);
  }, 60_000);

  it("contains a cleanup that throws while an update commit moves a placement to its row", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    // Both revisions bind \`onCleanup\`, so the update keeps the host-binding profile.
    const cleanup = (body: string) =>
      `onCleanup(() => { ${body} });\n  const [confirming, setConfirming]`;
    const { attachment, events } = await t08Attach(
      page,
      T08_DELETE("Delete").replace(`const [confirming, setConfirming]`, cleanup("")),
    );
    const throwing = T08_DELETE("Remove").replace(
      `const [confirming, setConfirming]`,
      cleanup(`if (text === "b") throw new TypeError("cleanup b");`),
    );
    const revision = await t08Revision(page, attachment, throwing, { side: "insert-before" });
    const begun = revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    expect(() => begun.commit()).not.toThrow();
    await settle();
    expect(attachment.programRevisionId).toBe(R2);
    expect(
      events.map((event) => [
        event.diagnostic.code,
        (event.diagnostic.params as { phase?: string }).phase,
      ]),
    ).toEqual([["KST_ATTACHED_PROGRAM_OWNER_FAILED", "placement"]]);
    // Row b's environment went alone; row a's runs R2 at its new position.
    expect(page.deletes()).toEqual(["Remove a 0 #0"]);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("resolves application imports through the running revision's binding for a row created after an update", async () => {
    // An update that adds an import refuses in place (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE \`roster-changed\`) and is replaced
    // by the page; here both revisions import \`label\`, and the new row resolves it through R2's binding.
    const importing = (label: string) =>
      `import { label } from "../../app/main";\n` +
      T08_DELETE(label).replace(
        `" #" + audit.entries.length`,
        `" #" + audit.entries.length + " " + label()`,
      );
    const page = await t08Table([{ id: "a" }]);
    const { bytes } = await programClientSuccessorFor({
      app: { "app/main.tsx": T08_V1 },
      programPath: "karst-programs/row-delete/Main.tsx",
      program: importing("Delete"),
      image: page.v1.imageId,
      activationId: T08_ACTIVATION_R1,
    });
    const attachment = attached(
      await attachProgram(bytes, {
        image: page.port,
        entry: t08Entry(importing("Delete"), page.v1.emitted.attachmentSupport!),
        supportTables: (id) => page.tables.get(id),
        onEvent: () => undefined,
        dispatch: { dispatch: async () => "unused" },
      }),
    );
    cleanups.push(() => attachment.detach());
    await settle();
    expect(page.deletes()).toEqual(["Delete a 0 #0 label"]);
    const revision = await t08Revision(page, attachment, importing("Remove"), {
      app: { "app/main.tsx": T08_V1 },
    });
    const begun = revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    begun.commit();
    flush();
    page.setRows([page.rows[0]!, { id: "b" }]);
    flush();
    await settle();
    expect(page.deletes()).toEqual(["Remove a 0 #0 label", "Remove b 0 #0 label"]);
    expect(attachment.environments()).toBe(2);
  }, 60_000);

  it("reports a retired run's callback that host code calls once", async () => {
    // R1's run keeps a callback at module level; after the revision R2's click passes it to host
    // code (Solid's `untrack`), which calls it. The refusal leaves the host's call and the
    // handler: it is reported once.
    const keeping = (label: string) =>
      T08_DELETE(label)
        .replace("onCleanup }", "onCleanup, untrack }")
        .replace(
          "export function Delete(",
          "let kept: (() => number) | undefined;\nexport function Delete(",
        )
        .replace(
          "const [confirming, setConfirming]",
          `${label === "Delete" ? "kept = () => 1;\n  " : ""}const [confirming, setConfirming]`,
        )
        .replace("if (!confirming()) {", "if (kept) untrack(kept);\n    if (!confirming()) {");
    const page = await t08Table([{ id: "a" }]);
    const { attachment, events } = await t08Attach(page, keeping("Delete"));
    const revision = await t08Revision(page, attachment, keeping("Remove"));
    const begun = revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    begun.commit();
    flush();
    await settle();
    expect(events).toEqual([]);
    const reported: unknown[] = [];
    const swallow = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", swallow);
    try {
      page.click(0, ".delete");
    } finally {
      window.removeEventListener("error", swallow);
    }
    await settle();
    // The handler's throw propagates as a native handler's would.
    expect(reported).toHaveLength(1);
    expect(events.map((event) => [event.kind, event.diagnostic.code])).toEqual([
      ["callback-refused", "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK"],
    ]);
  }, 60_000);

  it("reports a retired continuation coded instead of an unhandled rejection, while the server call commits", async () => {
    const page = await t08Table([{ id: "a" }]);
    const calls: { readonly activationId: string }[] = [];
    const answered: string[] = [];
    const held: Array<() => void> = [];
    const { attachment, events } = await t08Attach(
      page,
      T08_DELETE("Delete"),
      calls,
      (call) =>
        new Promise((resolve) => {
          held.push(() => {
            answered.push(call.activationId);
            resolve(`removed ${call.activationId}`);
          });
        }),
    );
    page.click(0, ".delete");
    page.click(0, ".delete");
    expect(calls).toHaveLength(1);
    const revision = await t08Revision(page, attachment, T08_DELETE("Remove"));
    const begun = revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    begun.commit();
    flush();
    held.shift()!();
    await settle();
    await settle();
    // The server committed the call; the R1 continuation that would record it was retired.
    expect(answered).toEqual([T08_ACTIVATION_R1]);
    expect(
      events.map((event) => [
        event.kind,
        event.diagnostic.code,
        (event.diagnostic.params as { cause?: string }).cause,
      ]),
    ).toEqual([
      [
        "callback-refused",
        "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK",
        "KST_INTERPRETER_EVALUATION_INVALID",
      ],
    ]);
    expect(page.deletes()).toEqual(["Confirm a 0 #1"]);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("contains a cleanup that throws while a settlement retires a run to its row, coded", async () => {
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    const throwing = T08_DELETE("Delete").replace(
      `const [confirming, setConfirming]`,
      `onCleanup(() => { if (text === "b") throw new TypeError("cleanup b"); });\n  const [confirming, setConfirming]`,
    );
    const { attachment, events } = await t08Attach(page, throwing);
    page.click(1, ".delete");
    const v2 = await t08Compile(T08_V2, 1);
    expect(
      await page.reveal(
        v2,
        settleWith(attachment, () => t08Entry(throwing, v2.emitted.attachmentSupport!)),
      ),
    ).toBeUndefined();
    await settle();
    // The replaced run's cleanup throws inside the refresh: that refresh fails, its environment
    // goes (every remaining cleanup runs, reported once), and the other row settled.
    expect(
      events.map((event) => [event.kind, event.diagnostic.code, event.diagnostic.params]),
    ).toEqual([
      [
        "environment-failed",
        "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        expect.objectContaining({ phase: "refresh", cause: "TypeError" }),
      ],
    ]);
    expect(page.deletes()).toEqual(["Delete a 0 #0"]);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("keeps its range out of a native insert that replaces the anchor, so detach removes every placement node", async () => {
    // The successor wraps the Edit button in a new `Show`: the reused cell drops the static button
    // and runs a dynamic insert with no marker. Its live run must not include the placement's
    // range, or the insert replaces the range's markers and a later close leaves the placement.
    const page = await t08Table([{ id: "a" }, { id: "b" }]);
    const { attachment } = await t08Attach(page, T08_DELETE("Delete"));
    expect(page.deletes()).toEqual(["Delete a 0 #0", "Delete b 0 #0"]);
    const wrapped = await t08Compile(
      T08_V1.replace(
        "import { createSignal, createStore, For }",
        "import { createSignal, createStore, For, Show }",
      ).replace(
        /<td>(<button [^]*?<\/button>)<\/td>/u,
        "<td><Show when={true}><span>$1</span></Show></td>",
      ),
      1,
    );
    // The release's selection no longer executes the program: it detaches at the settlement.
    const participant: ClientRevealParticipant = {
      commit() {},
      settle: () => attachment.detach(),
      abort() {},
    };
    expect(await page.reveal(wrapped, participant)).toBeUndefined();
    await settle();
    expect(page.loader.installedImageId).toBe(wrapped.imageId);
    expect(page.deletes()).toEqual([]);
    expect(
      page.tr().map((row) => [...row.children[0]!.childNodes].map((node) => node.nodeName)),
    ).toEqual([["SPAN"], ["SPAN"]]);
    page.click(0, "button");
    expect(page.native()).toEqual(["editing a:1", "idle b:0"]);
  }, 60_000);
});

describe("attachment continuity across a prepared reveal", () => {
  it("hands a predecessor's token to every successor at its position, so an ambiguity stays visible; another host takes none", () => {
    const port = createAttachmentPort();
    const store = { _$attach: port };
    const unsubscribe = onAttachmentInstancesSettled(store, () => undefined);
    cleanups.push(() => clearAttachmentInstances(store), unsubscribe);
    const slot = "app/main.tsx#Row" as SlotId;
    let disposePredecessor!: () => void;
    const predecessor = createRoot((dispose) => {
      disposePredecessor = dispose;
      return port(slot, 0, () => ({}));
    });
    const token = predecessor.continuity();
    const attempt = beginAttachmentReveal(store, undefined, []);
    disposePredecessor();
    const [first, second, other] = createRoot(() => [
      port(slot, 0, () => ({})),
      port(slot, 0, () => ({})),
      port(slot, 1, () => ({})),
    ]);
    expect(first!.continuity()).toBe(token);
    expect(second!.continuity()).toBe(token);
    expect(other!.continuity()).not.toBe(token);
    // A failed reveal takes the tokens back from every claimant.
    attempt.rollback();
    expect(first!.continuity()).not.toBe(token);
    attempt.close();
  });
});
