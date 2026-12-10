// @vitest-environment jsdom
//
// Live placement of attached programs on interpreted bases (`program-attachment-activation.ts`,
// INTERPRETED BASES). The base runs as the application instance of a client NF record prepared
// with attachment hooks (dormant registration, `interpreted-attachment-registry.ts`); contracts
// come from the production derivation over the interpreted provider
// (`interpretedAttachmentSupportV1`); activation is the production program runtime, reading the
// registrations through the production image port (`interpretedAttachmentBase`). The page receives
// no table. The same program on the same source compiled as ESM reaches the same DOM and dispatch.
// A base edit outside a reveal that re-runs a host closes its environment, reported (KST_ATTACHED_PROGRAM_CONTINUITY_LOST
// `host-rerun`), and reopens it fresh; a preview or an open hold holds it until it ends.
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { createComponent, createSignal, flush, type Component } from "solid-js";
import { render } from "@solidjs/web";
import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  asReleaseImageId,
  clientModuleUrl,
  type AttachmentEntryV1,
  type AuthoredSiteRef,
  type AuthoredSiteRosterRow,
  type SlotId,
} from "@karst/atlas";
import { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type {
  ProgramClientImagePort,
  ProgramClientImageSuccessor,
  ProgramClientInstalledImage,
} from "@karst/client-runtime/program-client-binding";
import {
  prepareProgramAttachment,
  type PreparedProgramAttachmentResultV1,
  type ProgramAttachmentEventV1,
  type ProgramAttachmentV1,
} from "@karst/client-runtime/program-attachment-activation";
import {
  defineInterpretedSlots,
  interpretedAttachmentBaseOf,
  interpretedAttachmentsOf,
  previewInterpretedCandidate,
  revertClientPreview,
} from "@karst/client-runtime/application-client";
import { installInterpreterInstance } from "@karst/client-runtime/shared-client-adapter";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import {
  deriveAttachmentContractV1,
  type AttachmentDeclaredOperationV1,
} from "../src/compile/attachment-contract";
import {
  attachmentSupportFromTablesV1,
  type AttachmentSupportV1,
} from "../src/compile/attachment-support";
import { interpretedAttachmentSupportV1 } from "../src/compile/interpreted-attachment-support";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import {
  liveAttachmentInstances,
  markAttachmentPlacementRange,
  onAttachmentElementRetained,
  onAttachmentInstancesSettled,
} from "../../client-runtime/src/image/attachment-port";
import {
  clientHostDiagnostic,
  installedClientImagePort,
  resolveClientImageExport,
} from "../../client-runtime/src/image/program-client-image";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";
import {
  PROGRAM_CLIENT_LIBRARY_ID,
  programClientSuccessorFor,
} from "../../client-runtime/test/image/fixtures/program-client-successor";
import type { InterpretedAttachmentRegistryV1 } from "../../client-runtime/src/interpreted-attachment-registry";

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
  flush();
  document.body.replaceChildren();
});

const HEAD = Object.freeze({
  sessionId: "attachment-interpreted-activation",
  walEpoch: "t06",
  seq: 0,
  projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});
const MAIN = "app/main.tsx";
const SLOT = `${MAIN}#App` as SlotId;
const IMAGE = asReleaseImageId(`b3:${"7".repeat(32)}`);
const REVISION = `mpr1_b3:${"c".repeat(32)}` as const;
const RELEASE = Object.freeze({
  versionId: `b3:${"9".repeat(32)}` as const,
  clientImageId: `b3:${"d".repeat(32)}` as const,
});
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

type Row = AuthoredSiteRosterRow;

async function normalized(source: string) {
  const project = await normalizeProjectModules([{ path: MAIN, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return { project, roster: deriveAuthenticatedAuthoredSiteRoster(project, HEAD) };
}

/** One rendered base: its store, the support the host would answer, and its roster rows. */
interface Base {
  readonly store: ClientExecutionContext;
  readonly host: HTMLElement;
  readonly support: AttachmentSupportV1;
  readonly rows: readonly Row[];
  /** Interpreted bases only: the store's registrations; the page receives no table. */
  readonly registry?: InterpretedAttachmentRegistryV1;
  /** ESM bases only: the compiled tables the page receives. */
  readonly tables?: ReadonlyMap<SlotId, unknown>;
  /**
   * Interpreted bases only: `source` installed as an edit of the running record, synchronously.
   * `claimed`: the record its state evidence names as the predecessor (default: the running one).
   */
  readonly edit?: (source: string, claimed?: string) => Promise<Edit>;
}

/** A prepared edit of an interpreted base. */
interface Edit {
  /**
   * Apply it in place as a release does (inside a reveal when one is open). `fail`: the release
   * fails after the graph applied, so the application update reverts (a failed reveal's abort).
   */
  release(fail?: boolean): void;
  /** Open it as the store's agent preview; `revertClientPreview` ends it. */
  preview(): void;
}

/** `source`'s hooks-on client NF record. */
async function interpretedRecord(source: string) {
  const { project, roster } = await normalized(source);
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      attachmentHooks: true,
    },
    ssr: false,
    entry: SLOT,
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  return {
    recordId: prepared.id,
    record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
    units: new Map(
      [...prepared.units.values()].map((row) => [
        row.id,
        decodeNfUnitV1(row.bytes, { verify: "issuer" }),
      ]),
    ),
    support: interpretedAttachmentSupportV1(prepared.units),
    rows: roster.rows,
  };
}

/** Render `source`'s `App` as the interpreted application instance of a hooks-on NF record. */
async function interpretedBase(source: string, props: object): Promise<Base> {
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  const native = { ...solidWeb, ...solid };
  const unexpected = (): never => {
    throw new Error("unexpected host port use");
  };
  let running: Awaited<ReturnType<typeof interpretedRecord>> | undefined;
  /** Install `source` over the running record (none: the first install). */
  const install = async (next: Awaited<ReturnType<typeof interpretedRecord>>, claimed?: string) => {
    const { successor } = await installInterpreterInstance({
      kind: "application",
      recordId: next.recordId,
      release: RELEASE,
      record: next.record,
      units: next.units,
      library: native,
      importLibrary: async () => native,
      store: store._$clientStore!,
      ref: store._$ref,
      correspondence:
        running === undefined
          ? null
          : {
              previous: claimed ?? running.recordId,
              next: next.recordId,
              step: "accepted",
              breaks: [],
            },
    } as never);
    // A later install moves the graph only: its slots are already defined and read through it.
    return (fail = false) => {
      const client =
        running === undefined
          ? store
          : {
              _$define() {
                if (fail) throw new Error("the release failed after the graph applied");
              },
            };
      defineInterpretedSlots(
        successor,
        client as never,
        {
          bindServerOperation: unexpected,
          bindManagedRouterAction: unexpected,
          bindNativeRouterQuery: unexpected,
        } as never,
      );
      running = next;
    };
  };
  const first = await interpretedRecord(source);
  (await install(first))();
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => createComponent(store._$ref(SLOT) as Component, props), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return {
    store,
    host,
    support: first.support,
    rows: first.rows,
    registry: interpretedAttachmentsOf(store._$clientStore!),
    async edit(source: string, claimed?: string): Promise<Edit> {
      const next = await interpretedRecord(source);
      const apply = await install(next, claimed);
      return {
        release(fail = false) {
          try {
            apply(fail);
          } finally {
            flush();
          }
        },
        preview() {
          previewInterpretedCandidate({
            store: store._$clientStore!,
            epoch: next.recordId,
            recordId: next.recordId,
            record: next.record,
            units: new Map([...next.units.values()].map((unit) => [unit.unit.path, unit])),
            correspondence: {
              previous: running!.recordId,
              next: next.recordId,
              step: "candidate",
              breaks: [],
            },
          });
          flush();
        },
      };
    },
  };
}

/** Compile `source` as ESM with attachment hooks and render its `App`. */
async function esmBase(source: string, props: object): Promise<Base> {
  const { project, roster } = await normalized(source);
  const out = await emitRevision(
    clientInputForRevision({
      routing: undefined,
      project,
      attachmentHooks: true,
      projectId: "attachment-interpreted-activation",
      authoredSiteRoster: roster,
    }),
    Object.assign(
      async () => {
        throw new Error("fixture has no ecosystem import");
      },
      { library: LIBRARY_REF },
    ),
  );
  vi.stubGlobal("__attachmentImports", { ...solid, ...backend });
  // The compiled module's imports read the stubbed Solid and web runtime.
  const delivered = transformSync(new TextDecoder().decode(out.cold.bytes), {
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
    default: (store: ClientExecutionContext) => void;
  };
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  setSiteModuleUrl(MAIN);
  module.default(store);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => createComponent(store._$ref(SLOT) as Component, props), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return {
    store,
    host,
    support: attachmentSupportFromTablesV1(out.attachmentSupport!),
    rows: roster.rows,
    tables: out.attachmentSupport!,
  };
}

/** The `nth` intrinsic element row with `tag`. */
function anchorOf(base: Base, tag: string, nth = 0): AuthoredSiteRef {
  const rows = base.rows.filter(
    (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === tag,
  );
  const row = rows[nth];
  if (row === undefined) throw new Error(`no <${tag}> row ${nth}`);
  return row.ref;
}

type Declared = AttachmentDeclaredOperationV1 extends infer Op
  ? Op extends AttachmentDeclaredOperationV1
    ? Omit<Op, "entry"> & { readonly exportName: string }
    : never
  : never;

const programPath = (programId: string) => `karst-programs/${programId}/Main.tsx`;

/** Derive `program`'s contract against `support`, as admission does. */
function derive(
  programId: string,
  program: string,
  support: AttachmentSupportV1,
  declared: readonly Declared[],
) {
  const modulePath = programPath(programId);
  return deriveAttachmentContractV1({
    modules: [{ path: modulePath, source: program }],
    operations: declared.map(
      ({ exportName, ...op }) =>
        ({ ...op, entry: { modulePath, exportName } }) as AttachmentDeclaredOperationV1,
    ),
    support,
  });
}

/** One selection entry for `program` on `base`. */
function entryFor(
  programId: string,
  program: string,
  base: Base,
  declared: readonly Declared[],
): AttachmentEntryV1 {
  const derived = derive(programId, program, base.support, declared);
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

/**
 * The installed image of `base`. `reveal()` starts a native reveal with a successor (nothing
 * re-runs); the attachment settles itself at the next microtask.
 */
function imagePort(store: ClientExecutionContext, library = LIBRARY) {
  const listeners = new Set<(successor?: ProgramClientImageSuccessor) => void>();
  const installed: {
    -readonly [K in keyof ProgramClientInstalledImage]: ProgramClientInstalledImage[K];
  } = {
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
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hostDiagnostic: clientHostDiagnostic,
    // The production port: the page's own registrations of the installation's interpreted instance.
    interpretedAttachmentBase: installedClientImagePort.interpretedAttachmentBase!,
  };
  return {
    port,
    reveal() {
      const generation = (installed.revealGeneration += 1);
      const pending = [...listeners];
      listeners.clear();
      for (const listener of pending)
        listener({ imageId: IMAGE, generation, changedSlots: new Set() });
    },
  };
}

interface AttachOptions {
  readonly events?: ProgramAttachmentEventV1[];
  readonly image?: ReturnType<typeof imagePort>;
}

/**
 * Prepare `entry` on `base` as the page controller does: an interpreted base passes no table, an
 * ESM base its compiled tables.
 */
async function prepare(
  base: Base,
  program: string,
  entry: AttachmentEntryV1,
  options: AttachOptions = {},
): Promise<PreparedProgramAttachmentResultV1> {
  const { bytes } = await programClientSuccessorFor({
    app: {},
    programPath: programPath(entry.programId),
    program,
    image: IMAGE,
  });
  const events = options.events ?? [];
  return prepareProgramAttachment(bytes, {
    image: (options.image ?? imagePort(base.store)).port,
    entry,
    supportTables: () => base.tables as never,
    onEvent: (event) => events.push(event),
  });
}

/** Prepare and commit `entry` on `base`. */
async function attach(
  base: Base,
  program: string,
  entry: AttachmentEntryV1,
  events: ProgramAttachmentEventV1[] = [],
  options: Omit<AttachOptions, "events"> = {},
): Promise<ProgramAttachmentV1> {
  const prepared = await prepare(base, program, entry, { ...options, events });
  if (!prepared.ok) throw new Error(`attach refused: ${JSON.stringify(prepared.diagnostics)}`);
  const attachment = prepared.prepared.commit();
  cleanups.push(() => attachment.detach());
  return attachment;
}

const settle = async (): Promise<void> => {
  for (let index = 0; index < 4; index += 1) await Promise.resolve();
  flush();
};

/** Elements and non-empty text in document order, without comment markers: what a user sees. */
function outline(node: Node): string {
  if (node.nodeType === 3) return node.textContent === "" ? "" : JSON.stringify(node.textContent);
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const cls = element.getAttribute("class");
  const children = [...element.childNodes].map(outline).filter((part) => part.length > 0);
  return `<${element.tagName.toLowerCase()}${cls === null ? "" : `.${cls}`}>${children.join("")}`;
}

const events = (list: readonly ProgramAttachmentEventV1[]) =>
  list.map((event) => [
    event.kind,
    event.diagnostic.code,
    (event.diagnostic.params as { reason?: string }).reason,
    (event.diagnostic.params as { operationId?: string }).operationId,
    ...(event.kind === "elements-refused" ? [event.elements] : []),
  ]);

// ---------------------------------------------------------------------------------------------

const ORDERS = `import { createSignal, For } from "solid-js";
export default function App(props: { rows: { id: string }[]; log: (entry: string) => void }) {
  const title = "orders";
  return <table><caption>{title}</caption><tbody><For each={props.rows}>{(row) => {
    const [editing, setEditing] = createSignal(false);
    return <tr><td><input /><button onClick={() => { setEditing(!editing()); props.log("native:" + row.id); }}>Edit</button></td><td>{editing() ? "editing" : "idle"}</td></tr>;
  }}</For></tbody></table>;
}
`;

const ROW_PROGRAM = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Before(scope: { row: { id: string }; title: string }) {
  return <i class="before">{scope.title + ":" + scope.row.id}</i>;
}
export function After(scope: { editing: () => boolean }) {
  return <b class="after" onClick={() => setCount(count() + 1)}>{(scope.editing() ? "E" : "-") + count()}</b>;
}
export function edit(scope: { setEditing: (value: boolean) => void }, event: Event) {
  scope.setEditing(true);
}
`;

const rowOps = (base: Base): Declared[] => [
  {
    kind: "insert-before",
    operationId: "before",
    priority: 0,
    anchor: anchorOf(base, "button"),
    exportName: "Before",
  },
  {
    kind: "insert-after",
    operationId: "after",
    priority: 0,
    anchor: anchorOf(base, "button"),
    exportName: "After",
  },
  {
    kind: "replace-handler",
    operationId: "edit",
    priority: 0,
    anchor: anchorOf(base, "button"),
    event: "onClick",
    exportName: "edit",
  },
];

/** Run the same row program on `base` and record what a user sees at each step. */
async function rowJourney(make: (source: string, props: object) => Promise<Base>) {
  const [rows, setRows] = createSignal([{ id: "a" }, { id: "b" }]);
  const log: string[] = [];
  const base = await make(ORDERS, {
    get rows() {
      return rows();
    },
    log: (entry: string) => log.push(entry),
  });
  const seen: string[] = [];
  const look = () => seen.push(outline(base.host.firstElementChild!));
  const click = (row: number, selector: string) => {
    (base.host.querySelectorAll("tbody > tr")[row]!.querySelector(selector) as HTMLElement).click();
    flush();
  };
  look();
  const attachment = await attach(
    base,
    ROW_PROGRAM,
    entryFor("rows", ROW_PROGRAM, base, rowOps(base)),
  );
  await settle();
  look();
  click(0, ".after");
  click(1, "button");
  look();
  setRows([{ id: "a" }, { id: "b" }, { id: "c" }]);
  flush();
  await settle();
  look();
  click(2, "button");
  look();
  attachment.detach();
  flush();
  look();
  click(0, "button");
  look();
  return { seen, log };
}

describe("interpreted attachment activation", () => {
  it("inserts before and after and replaces a handler with the same results as on ESM", async () => {
    const interpreted = await rowJourney(interpretedBase);
    const esm = await rowJourney(esmBase);
    expect(interpreted.seen).toEqual(esm.seen);
    expect(interpreted.log).toEqual(esm.log);
    // Per-row placements read each row's own scope; the replaced Edit wrote the row's state.
    expect(interpreted.seen[2]).toContain(`<i.before>"orders:b"<button>"Edit"<b.after>"E0"`);
    expect(interpreted.seen[4]).toContain(`<i.before>"orders:c"<button>"Edit"<b.after>"E0"`);
    expect(interpreted.log).toEqual(["native:a"]);
  }, 60_000);

  it("opens at host settle before its anchored element renders and places when the element is announced, re-running no host", async () => {
    const [on, setOn] = createSignal(false);
    const base = await interpretedBase(SHOW, { on });
    const registered = base.registry!.counts.hosts;
    const attachment = await attach(
      base,
      TAG,
      entryFor("tag", TAG, base, [insertAfter(anchorOf(base, "b"))]),
    );
    await settle();
    // The selection installed after the host rendered: its dormant registration opened, unrun.
    expect(base.registry!.counts.hosts).toBe(registered);
    expect(attachment.environments()).toBe(1);
    expect(base.host.querySelector(".tag")).toBeNull();
    setOn(true);
    flush();
    expect(base.host.querySelector("b")!.nextSibling!.nextSibling).toBe(
      base.host.querySelector(".tag"),
    );
    expect(base.host.querySelector(".tag")!.textContent).toBe("app");
    // The element goes with its branch and comes back as a new record.
    setOn(false);
    flush();
    expect(base.host.querySelector(".tag")).toBeNull();
    setOn(true);
    flush();
    expect(base.host.querySelector(".tag")!.textContent).toBe("app");
    expect(base.registry!.counts.hosts).toBe(registered);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("opens an environment in a host registered after the selection installed, once it settles", async () => {
    const [more, setMore] = createSignal(false);
    const base = await interpretedBase(CARD, { more });
    const seen: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      TAG,
      entryFor("tag", TAG, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
    );
    await settle();
    expect(attachment.environments()).toBe(0);
    setMore(true);
    flush();
    expect(attachment.environments()).toBe(0);
    await settle();
    expect(attachment.environments()).toBe(1);
    expect(base.host.querySelector(".tag")!.textContent).toBe("card");
    // Its own app removed the host: the environment closes unreported, as on ESM.
    setMore(false);
    flush();
    expect(attachment.environments()).toBe(0);
    expect(base.host.querySelector(".tag")).toBeNull();
    await settle();
    expect(seen).toEqual([]);
  }, 60_000);

  it("places at each element of a .map anchor, also later ones, and refuses a dependency on its item", async () => {
    const [items, setItems] = createSignal(["p", "q"]);
    const base = await interpretedBase(LIST, { items });
    const anchor = anchorOf(base, "button");
    const item = derive("item", ITEM, base.support, [insertAfter(anchor)]);
    expect(
      item.kind === "refused" ? item.refusals.map((row) => [row.code, row.params]) : [],
    ).toEqual([
      [
        "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
        expect.objectContaining({ reason: "unaddressable", name: "item" }),
      ],
    ]);
    await attach(base, TAG, entryFor("tag", TAG, base, [insertAfter(anchor)]));
    await settle();
    const tags = () => [...base.host.querySelectorAll("li")].map((li) => outline(li));
    expect(tags()).toEqual([`<li><button>"p"<i.tag>"app"`, `<li><button>"q"<i.tag>"app"`]);
    setItems(["p", "q", "r"]);
    flush();
    expect(tags()).toEqual([
      `<li><button>"p"<i.tag>"app"`,
      `<li><button>"q"<i.tag>"app"`,
      `<li><button>"r"<i.tag>"app"`,
    ]);
    setItems(["r"]);
    flush();
    expect(tags()).toEqual([`<li><button>"r"<i.tag>"app"`]);
  }, 60_000);

  it("reads a block-scoped binding that shadows an outer one of the same name", async () => {
    const base = await interpretedBase(SHADOW, {});
    const entry = entryFor("tag", TAG, base, [insertAfter(anchorOf(base, "u"))]);
    await attach(base, TAG, entry);
    await settle();
    expect(base.host.querySelector(".tag")!.textContent).toBe("inner");
  }, 60_000);

  it("keeps a placement beside a hole adjacent to its anchor whatever the hole's value", async () => {
    const [value, setValue] = createSignal<unknown>("v");
    const base = await interpretedBase(HOLES, { value });
    await attach(
      base,
      TAG,
      entryFor("tag", TAG, base, [
        insertAfter(anchorOf(base, "s")),
        { ...insertAfter(anchorOf(base, "em")), kind: "insert-before", operationId: "before" },
      ]),
    );
    await settle();
    const [after, before] = [...base.host.querySelectorAll("div")];
    const check = (text: string) => {
      const s = base.host.querySelector("s")!;
      const em = base.host.querySelector("em")!;
      // start marker, the placed node, end marker, then the hole
      expect(s.nextSibling!.nextSibling).toBe(after!.querySelector(".tag"));
      expect(em.previousSibling!.previousSibling).toBe(before!.querySelector(".tag"));
      expect(outline(after!)).toBe(`<div><s>"s"<i.tag>"app"${text}`);
      expect(outline(before!)).toBe(`<div>${text}<i.tag>"app"<em>"e"`);
    };
    check(`"v"`);
    setValue(["a", "b"]);
    flush();
    check(`"a""b"`);
    setValue("");
    flush();
    check("");
    setValue(null);
    flush();
    check("");
    setValue([]);
    flush();
    check("");
    setValue(7);
    flush();
    check(`"7"`);
  }, 60_000);

  it("refuses a replacement on each element without a dispatcher, also one announced later", async () => {
    const calls: string[] = [];
    const [items, setItems] = createSignal<{ name: string; run: unknown }[]>([
      { name: "x", run: () => calls.push("native:x") },
      { name: "z", run: undefined },
    ]);
    const base = await interpretedBase(HANDLERS, { items, calls });
    const seen: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      EDIT,
      entryFor("edit", EDIT, base, [
        {
          kind: "replace-handler",
          operationId: "edit",
          priority: 0,
          anchor: anchorOf(base, "button"),
          event: "onClick",
          exportName: "edit",
        },
      ]),
      seen,
    );
    await settle();
    const click = (name: string) => {
      [...base.host.querySelectorAll("button")].find((node) => node.textContent === name)!.click();
      flush();
    };
    const refused = (elements: number) =>
      [
        "elements-refused",
        "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
        "no-dispatcher",
        "edit",
        elements,
      ] as const;
    expect(events(seen)).toEqual([refused(1)]);
    setItems([
      ...items(),
      { name: "y", run: undefined },
      { name: "w", run: () => calls.push("native:w") },
    ]);
    flush();
    await settle();
    // `.map` re-evaluates every element: the re-created `z` replaces the old one in the count,
    // and the late `y` adds one; the page hears the live count once.
    expect(events(seen)).toEqual([refused(1), refused(2)]);
    // Re-rendering the same refusing elements reports nothing new.
    setItems([...items()]);
    flush();
    await settle();
    expect(events(seen)).toEqual([refused(1), refused(2)]);
    for (const name of ["x", "z", "y", "w"]) click(name);
    expect(calls).toEqual(["replaced:app", "replaced:app"]);
    expect(attachment.environments()).toBe(1);
    attachment.detach();
    for (const name of ["x", "w"]) click(name);
    expect(calls).toEqual(["replaced:app", "replaced:app", "native:x", "native:w"]);
  }, 60_000);

  it("adds no release watch when a settlement re-installs its replacements", async () => {
    const [items] = createSignal<{ name: string; run: unknown }[]>(
      ["x", "y", "z"].map((name) => ({ name, run: () => undefined })),
    );
    const base = await interpretedBase(HANDLERS, { items, calls: [] });
    let cleanups = 0;
    const library = Object.freeze({
      ...LIBRARY,
      onCleanup: (fn: () => void) => {
        cleanups += 1;
        return solid.onCleanup(fn);
      },
    });
    const entry = entryFor("edit", EDIT, base, [
      {
        kind: "replace-handler",
        operationId: "edit",
        priority: 0,
        anchor: anchorOf(base, "button"),
        event: "onClick",
        exportName: "edit",
      },
    ]);
    const attachment = await attach(base, EDIT, entry, [], {
      image: imagePort(base.store, library),
    });
    await settle();
    attachment.settle(entry);
    const after = cleanups;
    for (let index = 0; index < 5; index += 1) attachment.settle(entry);
    expect(cleanups).toBe(after);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("renders a placement afresh beside the new element when a .map re-evaluates inside a reveal", async () => {
    const [items, setItems] = createSignal(["p", "q"]);
    const base = await interpretedBase(LIST, { items });
    const image = imagePort(base.store);
    await attach(
      base,
      COUNTED,
      entryFor("tag", COUNTED, base, [insertAfter(anchorOf(base, "button"))]),
      [],
      { image },
    );
    await settle();
    const tags = () => [...base.host.querySelectorAll("li")].map((li) => outline(li));
    expect(tags()).toEqual([`<li><button>"p"<i.tag>"app1"`, `<li><button>"q"<i.tag>"app2"`]);
    // The host does not re-run; its `.map` replaces both elements while the reveal is open.
    image.reveal();
    setItems(["p", "q"]);
    flush();
    await settle();
    // Each placement closed with its retired element and rendered beside the new one, with the
    // new element's scope; none moved.
    expect(tags()).toEqual([`<li><button>"p"<i.tag>"app3"`, `<li><button>"q"<i.tag>"app4"`]);
    expect(base.host.querySelectorAll(".tag")).toHaveLength(2);
  }, 60_000);

  it("runs an entry on the interpreted base only for a declaration the image runs interpreted", async () => {
    // An ESM image without its table: refused, not routed to the (empty) registrations.
    const esm = await esmBase(SHOW, { on: () => true });
    const entry = entryFor("tag", TAG, esm, [insertAfter(anchorOf(esm, "b"))]);
    const unrouted = await prepare({ ...esm, tables: new Map() }, TAG, entry);
    expect(unrouted.ok ? [] : unrouted.diagnostics.map((row) => row.params)).toEqual([
      expect.objectContaining({ reason: "no-support-table" }),
    ]);
    // An interpreted entry whose anchors leave the host's declaration refuses `multi-host`.
    const base = await interpretedBase(CARD, { more: () => true });
    const card = entryFor("tag", TAG, base, [insertAfter(anchorOf(base, "b"))]);
    const forged: AttachmentEntryV1 = {
      ...card,
      operations: [
        ...card.operations,
        { ...card.operations[0]!, operationId: "tag-2", anchor: anchorOf(base, "main") },
      ],
    };
    const crossing = await prepare(base, TAG, forged);
    expect(crossing.ok ? [] : crossing.diagnostics.map((row) => row.params)).toEqual([
      expect.objectContaining({ operationId: "tag-2", reason: "multi-host" }),
    ]);
  }, 60_000);

  it("refuses a placement its element's skeleton contradicts, there only", async () => {
    const [value] = createSignal<unknown>("v");
    const base = await interpretedBase(HOLES, { value });
    const seen: ProgramAttachmentEventV1[] = [];
    const entry = entryFor("tag", TAG, base, [
      insertAfter(anchorOf(base, "s")),
      { ...insertAfter(anchorOf(base, "em")), operationId: "tail" },
    ]);
    // Forced: `s` is not its parent's last child, `em` is.
    const forced: AttachmentEntryV1 = {
      ...entry,
      operations: entry.operations.map((op) =>
        op.kind === "insert-after"
          ? { ...op, placement: op.placement === "parent-tail" ? "static-sibling" : "parent-tail" }
          : op,
      ),
    };
    const attachment = await attach(base, TAG, forced, seen);
    await settle();
    expect(events(seen)).toEqual([
      [
        "elements-refused",
        "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
        "skeleton-mismatch",
        "tag",
        1,
      ],
      [
        "elements-refused",
        "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
        "skeleton-mismatch",
        "tail",
        1,
      ],
    ]);
    expect(base.host.querySelector(".tag")).toBeNull();
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("continues a re-run host's environment in a reveal, and closes it, reported, outside one", async () => {
    const log: string[] = [];
    const base = await interpretedBase(PANELS, { log });
    const image = imagePort(base.store);
    const [card, panel] = await panels(base, image);
    await settle();
    expect(tags(base)).toEqual(["card", "panel"]);
    log.length = 0;
    // A release in its reveal re-runs Card only: the successor host takes Card's token, and the
    // environment continues there, refreshed with the released scope.
    const release = await base.edit!(PANELS.replace('"card"', '"card2"'));
    image.reveal();
    release.release();
    await settle();
    expect(tags(base)).toEqual(["card2", "panel"]);
    expect(reruns(card.events)).toEqual([]);
    // The refresh re-renders the placement with the successor scope; the environment stays open.
    expect(log).toEqual(["close:card2", "open:card2"]);
    // An in-place update outside any reveal: the host's release says the update re-ran it.
    log.length = 0;
    const edit = await base.edit!(PANELS.replace('"card"', '"card3"'));
    edit.release();
    await settle();
    expect(tags(base)).toEqual(["card3", "panel"]);
    expect(reruns(card.events)).toEqual([HOST_RERUN]);
    // Every closed environment was reported: one close per report, none silent.
    expect(log).toEqual(["close:card2", "open:card3"]);
    // Panel's host never re-ran: its environment kept running.
    expect(panel.events).toEqual([]);
    expect([card.attachment.environments(), panel.attachment.environments()]).toEqual([1, 1]);
  }, 60_000);

  it("closes a host its own app removes during a preview unreported, and opens none until the preview ends", async () => {
    const log: string[] = [];
    const [more, setMore] = createSignal(true);
    const [extra, setExtra] = createSignal(false);
    const base = await interpretedBase(SHOWN, { log, more, extra });
    const image = imagePort(base.store);
    const events: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      LOGGED,
      entryFor("card", LOGGED, base, [insertAfter(anchorOf(base, "b"))]),
      events,
      { image },
    );
    await settle();
    log.length = 0;
    // The preview re-runs Panel only: Card keeps its environment.
    (await base.edit!(SHOWN.replace('"panel"', '"draft"'))).preview();
    await settle();
    expect(attachment.environments()).toBe(1);
    // The app hides the first Card: closed unreported, as outside a preview.
    setMore(false);
    flush();
    await settle();
    expect(log).toEqual(["close:card"]);
    // A Card the app shows during the preview opens nothing until it ends.
    setExtra(true);
    flush();
    await settle();
    expect(attachment.environments()).toBe(0);
    revertClientPreview(base.store._$clientStore!);
    flush();
    await settle();
    expect(log).toEqual(["close:card", "open:card"]);
    expect(attachment.environments()).toBe(1);
    expect(events).toEqual([]);
  }, 60_000);

  it("closes the environment of a host whose executor a reveal changes, reported, and opens on the other executor", async () => {
    // The same source as an ESM image and as an interpreted one; a reveal switches which of the
    // two runs `App`, as a `"use esm"` edit would, and the attachment follows it.
    const esm = await esmBase(SHOW, { on: () => true });
    const interpreted = await interpretedBase(SHOW, { on: () => true });
    let switched = false;
    const both: Base = {
      ...esm,
      get tables() {
        return switched ? undefined : esm.tables;
      },
    };
    const base = interpretedAttachmentBaseOf(interpreted.store._$clientStore!);
    const image = imagePort(esm.store);
    image.port.interpretedAttachmentBase = () => ({
      registry: base.registry,
      runs: () => switched,
    });
    const events: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      both,
      TAG,
      entryFor("tag", TAG, esm, [insertAfter(anchorOf(esm, "b"))]),
      events,
      { image },
    );
    await settle();
    const tags = () =>
      [esm, interpreted].map((side) => side.host.querySelector(".tag")?.textContent ?? null);
    expect(tags()).toEqual(["app", null]);
    for (const [to, seen] of [
      [true, [null, "app"]],
      [false, ["app", null]],
    ] as const) {
      switched = to;
      image.reveal();
      await settle();
      expect(tags()).toEqual(seen);
      expect(attachment.environments()).toBe(1);
    }
    expect(reruns(events)).toEqual([HOST_RERUN, HOST_RERUN]);
  }, 60_000);

  it("holds a preview: a re-run host's placements hide and dispatch reaches the base, nothing settles, and revert restores placements, dispatch and state", async () => {
    const log: string[] = [];
    const base = await interpretedBase(PREVIEWED, { log });
    const image = imagePort(base.store);
    const { card, panel } = await counters(base, image);
    await settle();
    clickAll(base, ".tag", [1, 2]);
    clickAll(base, "button", [1]);
    expect(tags(base)).toEqual(["card:1", "panel:2"]);
    expect(log).toEqual(["press:card:1"]);
    log.length = 0;
    const settlements = countSettlements();
    try {
      // The preview re-runs Card on unaccepted source: its environment waits, orphaned, with its
      // state; its placement left the document with Card's old elements and the preview's button
      // dispatches to its own base handler. Panel's host is not re-run and keeps running.
      (await base.edit!(PREVIEWED.replace('"card"', '"draft"'))).preview();
      await settle();
      expect(tags(base)).toEqual(["panel:2"]);
      clickAll(base, "button", [1]);
      clickAll(base, ".tag", [1]);
      expect(log).toEqual(["native"]);
      expect(tags(base)).toEqual(["panel:3"]);
      expect([card.attachment.environments(), panel.attachment.environments()]).toEqual([1, 1]);
      // A reveal no participant settles while the preview is open: its self-settlement waits too.
      image.reveal();
      await settle();
      expect(settlements()).toBe(0);
      expect(tags(base)).toEqual(["panel:3"]);
      // Reverted: the saved Card took back its token; the environment continues there with its
      // state, its placement back beside the restored element and its replacement installed.
      log.length = 0;
      revertClientPreview(base.store._$clientStore!);
      flush();
      await settle();
      expect(settlements()).toBe(2);
    } finally {
      settlements.stop();
    }
    expect(tags(base)).toEqual(["card:1", "panel:3"]);
    clickAll(base, "button", [1]);
    expect(log).toEqual(["press:card:1"]);
    expect([card.events, panel.events]).toEqual([[], []]);
    expect([card.attachment.environments(), panel.attachment.environments()]).toEqual([1, 1]);
  }, 60_000);

  it("holds across a preview that replaces the open one: nothing settles between them, and the revert restores the environment with its state", async () => {
    const log: string[] = [];
    const base = await interpretedBase(PREVIEWED, { log });
    const image = imagePort(base.store);
    const { card, panel } = await counters(base, image);
    await settle();
    clickAll(base, ".tag", [1, 2]);
    expect(tags(base)).toEqual(["card:1", "panel:2"]);
    const settlements = countSettlements();
    try {
      (await base.edit!(PREVIEWED.replace('"card"', '"draft"'))).preview();
      await settle();
      // The second candidate takes the page from the first: the saved Card does not run in
      // between, so its environment stays orphaned and the hold never ends.
      (await base.edit!(PREVIEWED.replace('"card"', '"draft2"'))).preview();
      await settle();
      expect(settlements()).toBe(0);
      expect(tags(base)).toEqual(["panel:2"]);
      expect([card.attachment.environments(), panel.attachment.environments()]).toEqual([1, 1]);
      revertClientPreview(base.store._$clientStore!);
      flush();
      await settle();
      expect(settlements()).toBe(2);
    } finally {
      settlements.stop();
    }
    expect(tags(base)).toEqual(["card:1", "panel:2"]);
    clickAll(base, "button", [1]);
    expect(log).toEqual(["press:card:1"]);
    expect([card.events, panel.events]).toEqual([[], []]);
    expect([card.attachment.environments(), panel.attachment.environments()]).toEqual([1, 1]);
  }, 60_000);

  it("ends a preview's hold with the release that replaces it: the release's reveal settles, carrying state", async () => {
    const log: string[] = [];
    const base = await interpretedBase(PREVIEWED, { log });
    const image = imagePort(base.store);
    const { card, panel } = await counters(base, image);
    await settle();
    clickAll(base, ".tag", [1, 2]);
    (await base.edit!(PREVIEWED.replace('"card"', '"draft"'))).preview();
    await settle();
    expect(tags(base)).toEqual(["panel:2"]);
    const settlements = countSettlements();
    try {
      // The release ends the preview inside its reveal, displaced: the released Card re-runs once,
      // and the reveal's settlement pairs the held environment with the released host.
      await released(base, image, PREVIEWED.replace('"card"', '"card2"'));
      expect(settlements()).toBe(2);
    } finally {
      settlements.stop();
    }
    expect(tags(base)).toEqual(["card2:1", "panel:2"]);
    clickAll(base, "button", [1]);
    expect(log).toEqual(["press:card2:1"]);
    expect([card.events, panel.events]).toEqual([[], []]);
  }, 60_000);

  it("ends a preview's hold when the release replacing it throws as it applies: the saved Card re-runs and settles", async () => {
    const log: string[] = [];
    const base = await interpretedBase(PREVIEWED, { log });
    const image = imagePort(base.store);
    const { card, panel } = await counters(base, image);
    await settle();
    clickAll(base, ".tag", [1, 2]);
    (await base.edit!(PREVIEWED.replace('"card"', '"draft"'))).preview();
    await settle();
    expect(tags(base)).toEqual(["panel:2"]);
    const settlements = countSettlements();
    try {
      // State evidence naming another predecessor refuses inside the apply, after the preview ended.
      const edit = await base.edit!(PREVIEWED.replace('"card"', '"card2"'), "npr2_other");
      image.reveal();
      expect(() => edit.release()).toThrow("state evidence names different installed NF records");
      await settle();
      expect(settlements()).toBe(2);
    } finally {
      settlements.stop();
    }
    expect(tags(base)).toEqual(["card:1", "panel:2"]);
    clickAll(base, "button", [1]);
    expect(log).toEqual(["press:card:1"]);
    expect([card.events, panel.events]).toEqual([[], []]);
  }, 60_000);

  it("holds while the page's hold is open: a reveal's re-run host waits orphaned and settles when it ends", async () => {
    const log: string[] = [];
    const base = await interpretedBase(PREVIEWED, { log });
    const image = imagePort(base.store);
    const { card, panel } = await counters(base, image);
    await settle();
    clickAll(base, ".tag", [1, 2]);
    const release = [card, panel].map(({ attachment }) => attachment.hold());
    const settlements = countSettlements();
    try {
      await released(base, image, PREVIEWED.replace('"card"', '"card2"'));
      // Nothing settles: Card's environment waits with its state, out of the document, and the
      // released button dispatches to its base; Panel was not re-run.
      expect(settlements()).toBe(0);
      expect(tags(base)).toEqual(["panel:2"]);
      clickAll(base, "button", [1]);
      expect(log).toEqual(["native"]);
      for (const end of release) end();
      expect(settlements()).toBe(2);
    } finally {
      settlements.stop();
    }
    flush();
    expect(tags(base)).toEqual(["card2:1", "panel:2"]);
    log.length = 0;
    clickAll(base, "button", [1]);
    expect(log).toEqual(["press:card2:1"]);
    expect([card.events, panel.events]).toEqual([[], []]);
  }, 60_000);
});

describe("in-place program updates under a hold", () => {
  it("applies a moved revision to an orphaned environment only on its successor host, keeping state", async () => {
    // The running revision prints the label; the moved one reads `label.name`, which only the
    // released base has. Applied against the retired run, it would throw and reset the program.
    const P1 = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Tag(scope: { label: any }) {
  return <i class="tag" onClick={() => setCount(count() + 1)}>{String(scope.label) + ":" + count()}</i>;
}
`;
    const P2 = P1.replace("String(scope.label)", "scope.label.name.toUpperCase()");
    const base = await interpretedBase(PREVIEWED, { log: [] });
    const image = imagePort(base.store);
    const events: ProgramAttachmentEventV1[] = [];
    const declared = [insertAfter(anchorOf(base, "b"))];
    const attachment = await attach(base, P1, entryFor("card", P1, base, declared), events, {
      image,
    });
    await settle();
    clickAll(base, ".tag", [1]);
    expect(tags(base)).toEqual(["card:1"]);
    const end = attachment.hold();
    await released(
      base,
      image,
      PREVIEWED.replace('const label = "card";', 'const label = { name: "card2" };'),
    );
    expect(tags(base)).toEqual([]);
    // The page's requalification answer moves the program: the update commits under the hold.
    const moved = `mpr1_b3:${"9".repeat(32)}` as const;
    const { bytes } = await programClientSuccessorFor({
      app: {},
      programPath: programPath("card"),
      program: P2,
      image: IMAGE,
      activationId: "6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b",
      programRevisionId: moved,
      predecessorProgramRevisionId: REVISION,
    });
    const entry = { ...entryFor("card", P2, base, declared), revisionId: moved };
    const prepared = await attachment.prepareRevision(bytes as never, entry);
    if (!prepared.ok) throw new Error(JSON.stringify(prepared.diagnostics));
    const begun = prepared.revision.begin();
    if (!begun.ok) throw new Error(JSON.stringify(begun.diagnostics));
    begun.commit();
    attachment.settle(entry);
    end();
    await settle();
    expect(tags(base)).toEqual(["CARD2:1"]);
    expect(events).toEqual([]);
    expect(attachment.programRevisionId).toBe(moved);
  }, 60_000);
});

/** Count settlements through the work sink (the counting test port) until `stop()`. */
function countSettlements(): (() => number) & { stop(): void } {
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  const previous = global.__karstWorkSinkV1;
  let count = 0;
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      if (name === "program-attachment.settle") count += amount;
    },
    span: () => {},
    mark: () => {},
  };
  return Object.assign(() => count, {
    stop() {
      if (previous === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = previous;
    },
  });
}

/** `COUNTER` on Card (insert after `<b>`, `press` on its button) and on Panel (after `<u>`). */
async function counters(base: Base, image: ReturnType<typeof imagePort>) {
  const [card, panel] = await Promise.all(
    (
      [
        [
          "card",
          [
            insertAfter(anchorOf(base, "b")),
            {
              kind: "replace-handler",
              operationId: "press",
              priority: 0,
              anchor: anchorOf(base, "button"),
              event: "onClick",
              exportName: "press",
            } as Declared,
          ],
        ],
        ["panel", [insertAfter(anchorOf(base, "u"))]],
      ] as const
    ).map(async ([programId, declared]) => {
      const events: ProgramAttachmentEventV1[] = [];
      const entry = entryFor(programId, COUNTER, base, declared);
      const attachment = await attach(base, COUNTER, entry, events, { image });
      return { attachment, events };
    }),
  );
  return { card: card!, panel: panel! };
}

/** KST_ATTACHED_PROGRAM_CONTINUITY_LOST as a re-run host's environment closes: `[code, phase, cause]`. */
const HOST_RERUN = ["KST_ATTACHED_PROGRAM_CONTINUITY_LOST", "refresh", "host-rerun"] as const;

const reruns = (list: readonly ProgramAttachmentEventV1[]) =>
  list
    .filter((event) => event.kind === "environment-failed")
    .map((event) => {
      const params = event.diagnostic.params as { phase?: string; cause?: string };
      return [event.diagnostic.code, params.phase, params.cause];
    });

const tags = (base: Base) =>
  [...base.host.querySelectorAll(".tag")].map((node) => node.textContent);

/** `LOGGED` attached after Card's `<b>` and after Panel's `<u>`, as two programs. */
async function panels(base: Base, image: ReturnType<typeof imagePort>) {
  return Promise.all(
    (
      [
        ["card", "b"],
        ["panel", "u"],
      ] as const
    ).map(async ([programId, tag]) => {
      const events: ProgramAttachmentEventV1[] = [];
      const entry = entryFor(programId, LOGGED, base, [insertAfter(anchorOf(base, tag))]);
      const attachment = await attach(base, LOGGED, entry, events, { image });
      return { attachment, events };
    }),
  );
}

/** An insert-after of `Tag` at `anchor`. */
const insertAfter = (anchor: AuthoredSiteRef): Declared => ({
  kind: "insert-after",
  operationId: "tag",
  priority: 0,
  anchor,
  exportName: "Tag",
});

const TAG = `export function Tag(scope: { label: string }) {
  return <i class="tag">{scope.label}</i>;
}
`;
const COUNTED = `let renders = 0;
export function Tag(scope: { label: string }) {
  renders = renders + 1;
  return <i class="tag">{scope.label + renders}</i>;
}
`;
const LOGGED = `import { onCleanup } from "solid-js";
export function Tag(scope: { label: string; log: string[] }) {
  scope.log.push("open:" + scope.label);
  onCleanup(() => scope.log.push("close:" + scope.label));
  return <i class="tag">{scope.label}</i>;
}
`;
const ITEM = `export function Tag(scope: { item: string }) {
  return <i class="tag">{scope.item}</i>;
}
`;
const EDIT = `export function edit(scope: { label: string; calls: string[] }, event: Event) {
  scope.calls.push("replaced:" + scope.label);
}
`;

const SHOW = `export default function App(props: { on: () => boolean }) {
  const label = "app";
  return <main>{props.on() ? <p><b>x</b></p> : null}</main>;
}
`;
const SHOWN = `function Card(props: { log: string[] }) {
  const label = "card";
  const log = props.log;
  return <article><b>x</b></article>;
}
function Panel(props: { log: string[] }) {
  const label = "panel";
  const log = props.log;
  return <aside><u>y</u></aside>;
}
export default function App(props: { log: string[]; more: () => boolean; extra: () => boolean }) {
  return <main>{props.more() ? <Card log={props.log} /> : null}<Panel log={props.log} />{props.extra() ? <Card log={props.log} /> : null}</main>;
}
`;
const PREVIEWED = `function Card(props: { log: string[] }) {
  const label = "card";
  const log = props.log;
  return <article><b>x</b><button onClick={() => log.push("native")}>go</button></article>;
}
function Panel(props: { log: string[] }) {
  const label = "panel";
  const log = props.log;
  return <aside><u>y</u></aside>;
}
export default function App(props: { log: string[] }) {
  return <main><Card log={props.log} /><Panel log={props.log} /></main>;
}
`;
const CARD = `function Card() {
  const label = "card";
  return <article><h2><b>x</b></h2></article>;
}
export default function App(props: { more: () => boolean }) {
  return <main>{props.more() ? <Card /> : null}</main>;
}
`;
const PANELS = `function Card(props: { log: string[] }) {
  const label = "card";
  const log = props.log;
  return <article><b>x</b></article>;
}
function Panel(props: { log: string[] }) {
  const label = "panel";
  const log = props.log;
  return <aside><u>y</u></aside>;
}
export default function App(props: { log: string[] }) {
  return <main><Card log={props.log} /><Panel log={props.log} /></main>;
}
`;
const LIST = `export default function App(props: { items: () => string[] }) {
  const label = "app";
  return <ul>{props.items().map((item) => <li><button>{item}</button></li>)}</ul>;
}
`;
const SHADOW = `export default function App() {
  const label = "outer";
  if (label.length > 0) {
    const label = "inner";
    return <section><p><u>in</u></p></section>;
  }
  return <section><p><u>out</u></p></section>;
}
`;
const HOLES = `export default function App(props: { value: () => unknown }) {
  const label = "app";
  return <main><div><s>s</s>{props.value()}</div><div>{props.value()}<em>e</em></div></main>;
}
`;
const HANDLERS = `export default function App(props: { items: () => { name: string; run: unknown }[]; calls: string[] }) {
  const label = "app";
  const calls = props.calls;
  return <nav>{props.items().map((item) => <p><button onClick={item.run}>{item.name}</button></p>)}</nav>;
}
`;

// ---------------------------------------------------------------------------------------------
// Continuity: tokens from the adapter's pairing carry environments across a release's reveal
// (`program-attachment-activation.ts`, INTERPRETED CONTINUITY).

/** A per-environment click count beside the anchor, and a handler replacement reading the scope. */
const COUNTER = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Tag(scope: { label: string }) {
  if (scope.label === "boom") throw new Error("boom");
  return <i class="tag" onClick={() => setCount(count() + 1)}>{scope.label + ":" + count()}</i>;
}
export function press(scope: { label: string; log: string[] }, event: Event) {
  scope.log.push("press:" + scope.label + ":" + count());
}
`;
/** `COUNTER`, whose placement also calls the host's `bump` each time the host's `tick` moves. */
const RETIRED = `import { createEffect, createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Tag(scope: { label: string; tick: () => number; bump: () => void }) {
  createEffect(() => scope.tick(), (value) => { if (value > 0) scope.bump(); });
  return <i class="tag" onClick={() => setCount(count() + 1)}>{scope.label + ":" + count()}</i>;
}
`;
/** A handler replacement that keeps a closure over its first scope and logs it on every press. */
const KEEPER = `let saved: (() => string) | undefined;
export function press(scope: { label: string; log: string[] }, event: Event) {
  if (saved === undefined) saved = () => scope.label;
  scope.log.push("press:" + scope.label + ":" + saved());
}
`;
/** A handler replacement that reads the scope its previous press kept, then keeps its own. */
const STALE = `let saved: (() => string) | undefined;
export function edit(scope: { label: string }, event: Event) {
  if (saved !== undefined) saved();
  saved = () => scope.label;
}
`;
/** A per-row click count beside the anchor, with the row's id. */
const ROW_COUNTER = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Tag(scope: { row: { id: string } }) {
  return <i class="tag" onClick={() => setCount(count() + 1)}>{scope.row.id + ":" + count()}</i>;
}
`;
/** A per-environment click count beside the anchor, reading no binding. */
const COUNT = `import { createSignal } from "solid-js";
const [count, setCount] = createSignal(0);
export function Tag(scope: {}) {
  return <i class="tag" onClick={() => setCount(count() + 1)}>{"n" + count()}</i>;
}
`;
const CARDS = `function Card(props: { log: string[] }) {
  const label = "card";
  const log = props.log;
  return <article><b>x</b><button onClick={() => log.push("native")}>go</button></article>;
}
export default function App(props: { log: string[] }) {
  return <main><h1>v1</h1><Card log={props.log} /><Card log={props.log} /></main>;
}
`;
/** Two `Card`s told apart by their `tone`, which is their scope's `label`. */
const TONES = `function Card(props: { log: string[]; tone: string }) {
  const label = props.tone;
  const log = props.log;
  return <article><b>x</b></article>;
}
export default function App(props: { log: string[] }) {
  return <main><h1>v1</h1><Card log={props.log} tone="a" /><Card log={props.log} tone="b" /></main>;
}
`;
const ROWS = `import { For } from "solid-js";
export default function App(props: { rows: () => { id: string }[] }) {
  return <ul><h1>v1</h1><For each={props.rows()}>{(row) => <li><b>{row.id}</b></li>}</For></ul>;
}
`;
const KEYED = `import { For } from "solid-js";
export default function App(props: { rows: () => unknown[] }) {
  return <ul><h1>v1</h1><For each={props.rows()} keyed={(row) => row.id}>{(row) => <li><b>x</b></li>}</For></ul>;
}
`;
const HELD = `import { createMemo, createSignal, For, Loading } from "solid-js";
function Row(props: { id: string; tick: () => number }) {
  const label = props.id;
  const tick = props.tick;
  const [n, setN] = createSignal(0);
  const bump = () => setN(n() + 1);
  return <p><b>{label}</b></p>;
}
export default function App(props: { load: () => Promise<string[]> }) {
  const [tick, setTick] = createSignal(0);
  const list = createMemo(async () => props.load());
  return <main><button onClick={() => setTick(tick() + 1)}>tick</button><h1>v1</h1><Loading fallback={<em>loading</em>}><For each={list()}>{(id) => <Row id={id} tick={tick} />}</For></Loading></main>;
}
`;

/** Release `source` inside a native reveal; the attachment settles at the reveal's microtask. */
async function released(
  base: Base,
  image: ReturnType<typeof imagePort>,
  source: string,
  fail = false,
): Promise<void> {
  const edit = await base.edit!(source);
  image.reveal();
  if (fail) expect(() => edit.release(true)).toThrow();
  else edit.release();
  await settle();
}

const clickAll = (base: Base, selector: string, times: readonly number[]) => {
  const nodes = [...base.host.querySelectorAll<HTMLElement>(selector)];
  times.forEach((count, index) => {
    for (let click = 0; click < count; click += 1) {
      nodes[index]!.click();
      flush();
    }
  });
};

const failures = (list: readonly ProgramAttachmentEventV1[]) =>
  list
    .filter((event) => event.kind === "environment-failed")
    .map((event) => {
      const params = event.diagnostic.params as { phase?: string; cause?: string };
      return [params.phase, params.cause];
    });

describe("interpreted attachment continuity", () => {
  it("keeps environment state on paired component hosts, identical siblings each their own", async () => {
    const log: string[] = [];
    const base = await interpretedBase(CARDS, { log });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      COUNTER,
      entryFor("counter", COUNTER, base, [
        insertAfter(anchorOf(base, "b")),
        {
          kind: "replace-handler",
          operationId: "press",
          priority: 0,
          anchor: anchorOf(base, "button"),
          event: "onClick",
          exportName: "press",
        },
      ]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    expect(tags(base)).toEqual(["card:1", "card:2"]);
    // Card's body changes: each instance re-runs in place and keeps its token; its placement
    // moves beside the successor element and refreshes with the successor's scope.
    await released(base, image, CARDS.replace('"card"', '"card2"'));
    expect(outline(base.host.firstElementChild!)).toBe(
      `<main><h1>"v1"<article><b>"x"<i.tag>"card2:1"<button>"go"<article><b>"x"<i.tag>"card2:2"<button>"go"`,
    );
    // App changes: it re-runs, and each identical sibling pairs by its source occurrence.
    await released(base, image, CARDS.replace('"card"', '"card2"').replace("v1", "v2"));
    expect(tags(base)).toEqual(["card2:1", "card2:2"]);
    // Replacements re-installed on the successor elements read their scope.
    clickAll(base, "button", [1, 1]);
    expect(log).toEqual(["press:card2:1", "press:card2:2"]);
    expect(seen).toEqual([]);
    expect(attachment.environments()).toBe(2);
  }, 60_000);

  it("moves the scopes a program kept to the successor element, handlers' included", async () => {
    const log: string[] = [];
    const base = await interpretedBase(CARDS, { log });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      KEEPER,
      entryFor("keeper", KEEPER, base, [
        {
          kind: "replace-handler",
          operationId: "press",
          priority: 0,
          anchor: anchorOf(base, "button"),
          event: "onClick",
          exportName: "press",
        },
      ]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, "button", [1]);
    // A closure over the first scope reads the successor element's scope after the move, never
    // the retired run's.
    await released(base, image, CARDS.replace('"card"', '"card2"'));
    clickAll(base, "button", [1]);
    expect(log).toEqual(["press:card:card", "press:card2:card2"]);
    expect(seen).toEqual([]);
  }, 60_000);

  it("retires the scopes of a repeated anchor's elements: a kept one refuses KST_INTERPRETER_EVALUATION_INVALID", async () => {
    const [items] = createSignal([
      { name: "p", run: () => undefined },
      { name: "q", run: () => undefined },
    ]);
    const base = await interpretedBase(HANDLERS, { items, calls: [] });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      STALE,
      entryFor("edit", STALE, base, [
        {
          kind: "replace-handler",
          operationId: "edit",
          priority: 0,
          anchor: anchorOf(base, "button"),
          event: "onClick",
          exportName: "edit",
        },
      ]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, "button", [1, 1]);
    expect(seen).toEqual([]);
    await released(base, image, HANDLERS.replace('"app"', '"app2"'));
    expect(seen).toEqual([]);
    // The press kept a scope of the predecessor's `q` button, which no element continues. The
    // refusal propagates as a native handler's throw would.
    const reported: unknown[] = [];
    const swallow = (event: ErrorEvent) => {
      reported.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", swallow);
    try {
      clickAll(base, "button", [1]);
    } finally {
      window.removeEventListener("error", swallow);
    }
    await settle();
    expect(reported).toEqual([
      expect.objectContaining({ code: "KST_INTERPRETER_EVALUATION_INVALID" }),
    ]);
    // The program instance contains its own refusal.
    expect(failures(seen)).toEqual([["render", "KST_INTERPRETER_EVALUATION_INVALID"]]);
  }, 60_000);

  it("keeps each moved host's own state where positional pairing would shift it", async () => {
    const source = TONES;
    const base = await interpretedBase(source, { log: [] });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      COUNTER,
      entryFor("counter", COUNTER, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    // A new instance before both, and their order swapped: each pairs by its source occurrence.
    await released(
      base,
      image,
      source.replace(
        '<Card log={props.log} tone="a" /><Card log={props.log} tone="b" />',
        '<Card log={props.log} tone="c" /><Card log={props.log} tone="b" /><Card log={props.log} tone="a" />',
      ),
    );
    expect(tags(base)).toEqual(["c:0", "b:2", "a:1"]);
    expect(seen).toEqual([]);
  }, 60_000);

  it("returns every environment and placement to its predecessor when the reveal fails", async () => {
    const log: string[] = [];
    const base = await interpretedBase(CARDS, { log });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      COUNTER,
      entryFor("counter", COUNTER, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    const before = outline(base.host.firstElementChild!);
    // The release fails after the graph applied: the update reverts, re-running the running bodies.
    await released(base, image, CARDS.replace('"card"', '"card2"').replace("v1", "v2"), true);
    expect(outline(base.host.firstElementChild!)).toBe(before);
    // The update itself fails (KST_PROGRAM_CLIENT_UPDATE_FAILED) and reverts inside the reveal.
    await released(
      base,
      image,
      CARDS.replace(
        "return <main>",
        'if (props.log) throw new Error("app failed");\n  return <main>',
      ),
      true,
    );
    expect(outline(base.host.firstElementChild!)).toBe(before);
    expect(tags(base)).toEqual(["card:1", "card:2"]);
    expect(seen).toEqual([]);
  }, 60_000);

  it("disposes only the environment whose refresh fails, and the base edit stands", async () => {
    const base = await interpretedBase(TONES, { log: [] });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      COUNTER,
      entryFor("counter", COUNTER, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    // Card's body changes: both instances continue, and b's refresh reads the label `boom`; a's
    // reads the edited body's label, so the edit stands.
    await released(
      base,
      image,
      TONES.replace(
        "const label = props.tone;",
        'const label = props.tone === "b" ? "boom" : props.tone + "2";',
      ),
    );
    expect(tags(base)).toEqual(["a2:1"]);
    expect(failures(seen)).toEqual([["refresh", "Error"]]);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("reopens placements at a repeated element fresh, reported, and moves none between elements", async () => {
    const [items, setItems] = createSignal(["p", "q"]);
    const base = await interpretedBase(LIST, { items });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      COUNTED,
      entryFor("tag", COUNTED, base, [insertAfter(anchorOf(base, "button"))]),
      seen,
      { image },
    );
    await settle();
    const tagged = () => [...base.host.querySelectorAll("li")].map((li) => outline(li));
    expect(tagged()).toEqual([`<li><button>"p"<i.tag>"app1"`, `<li><button>"q"<i.tag>"app2"`]);
    const placed = [...base.host.querySelectorAll(".tag")];
    // The host re-runs and its `.map` reorders in the same reveal: index order would hand p's
    // placement to q.
    const edit = await base.edit!(LIST.replace('"app"', '"app2"'));
    image.reveal();
    edit.release();
    setItems(["q", "p"]);
    flush();
    await settle();
    const after = [...base.host.querySelectorAll(".tag")];
    expect(after).toHaveLength(2);
    expect(after.some((node) => placed.includes(node))).toBe(false);
    expect(tagged().map((li) => li.replace(/"app2\d+"/, "TAG"))).toEqual([
      `<li><button>"q"<i.tag>TAG`,
      `<li><button>"p"<i.tag>TAG`,
    ]);
    expect(failures(seen)).toEqual([["placement", "repeated-element"]]);
  }, 60_000);

  /** `HELD` rendered with its rows `a` and `b`, `COUNTER` after each row's `<b>`, clicked 1 and 2. */
  async function heldRows(program = COUNTER) {
    const loads: ((ids: string[]) => void)[] = [];
    const load = () => new Promise<string[]>((resolve) => loads.push(resolve));
    const base = await interpretedBase(HELD, { load });
    loads[0]!(["a", "b"]);
    await settle();
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      program,
      entryFor("counter", program, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    expect(tags(base)).toEqual(["a:1", "b:2"]);
    /** Resolve the newest pending load. */
    const resolve = async (ids: string[]) => {
      loads[loads.length - 1]!(ids);
      await settle();
    };
    return { base, image, seen, attachment, resolve };
  }

  it("holds environments while their rows wait for async data; a claim keeps state, a drop is reported", async () => {
    const { base, image, seen, attachment, resolve } = await heldRows();
    // App re-runs; its list waits for data, so the adapter holds both rows through the commit.
    await released(base, image, HELD.replace("v1", "v2"));
    expect(base.host.querySelector("em")).not.toBeNull();
    expect(attachment.environments()).toBe(2);
    expect(seen).toEqual([]);
    // The list renders `a` only: `a` claims its held row and environment; `b` is dropped.
    await resolve(["a"]);
    expect(tags(base)).toEqual(["a:1"]);
    expect(failures(seen)).toEqual([["refresh", "host-dropped"]]);
    expect(attachment.environments()).toBe(1);
  }, 60_000);

  it("holds environments through a failed reveal whose revert waits for async data", async () => {
    const { base, image, seen, attachment, resolve } = await heldRows();
    // The release fails after the graph applied; the revert re-runs App, whose list waits again.
    await released(base, image, HELD.replace("v1", "v2"), true);
    expect(base.host.querySelector("h1")!.textContent).toBe("v1");
    expect(attachment.environments()).toBe(2);
    expect(seen).toEqual([]);
    await resolve(["a"]);
    expect(tags(base)).toEqual(["a:1"]);
    expect(failures(seen)).toEqual([["refresh", "host-dropped"]]);
  }, 60_000);

  it("reopens a row-callback host whose list awaits data across the edit fresh, reported", async () => {
    const source = HELD.replace(
      "<For each={list()}>{(id) => <Row id={id} tick={tick} />}</For>",
      "<For each={list()}>{(id) => <p><b>{id}</b></p>}</For>",
    );
    const loads: ((ids: string[]) => void)[] = [];
    const base = await interpretedBase(source, {
      load: () => new Promise<string[]>((resolve) => loads.push(resolve)),
    });
    loads[0]!(["a", "b"]);
    await settle();
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      COUNT,
      entryFor("rows", COUNT, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      {
        image,
      },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    expect(tags(base)).toEqual(["n1", "n2"]);
    // The row hosts belong to App's run, which commits without them while its list loads, so
    // nothing holds their tokens: each environment closes reported, and the rows rendered once the
    // data arrives, outside the update, open fresh ones.
    await released(base, image, source.replace("v1", "v2"));
    loads[loads.length - 1]!(["a", "b"]);
    await settle();
    expect(tags(base)).toEqual(["n0", "n0"]);
    expect(failures(seen)).toEqual([
      ["refresh", "host-rerun"],
      ["refresh", "host-rerun"],
    ]);
  }, 60_000);

  it("closes a held environment unreported when its claiming host is removed before it settles", async () => {
    const source = HELD.replace(
      "props: { load: () => Promise<string[]> }",
      "props: { load: () => Promise<string[]>; hidden: () => string[] }",
    ).replace(
      "<For each={list()}>",
      "<For each={list().filter((id) => !props.hidden().includes(id))}>",
    );
    const loads: ((ids: string[]) => void)[] = [];
    const [hidden, setHidden] = createSignal<string[]>([]);
    const base = await interpretedBase(source, {
      load: () => new Promise<string[]>((resolve) => loads.push(resolve)),
      hidden,
    });
    loads[0]!(["a", "b"]);
    await settle();
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    const attachment = await attach(
      base,
      COUNTER,
      entryFor("counter", COUNTER, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2]);
    await released(base, image, source.replace("v1", "v2"));
    expect(attachment.environments()).toBe(2);
    // The list loads and `a` claims its token, but the app hides `a` before the host settles.
    loads[loads.length - 1]!(["a", "b"]);
    await Promise.resolve();
    await Promise.resolve();
    flush();
    setHidden(["a"]);
    flush();
    await settle();
    expect(tags(base)).toEqual(["b:2"]);
    expect(attachment.environments()).toBe(1);
    // Nothing waits for `a`: the next release reports no drop, and `b` keeps its state.
    await released(base, image, source.replace("v1", "v3"));
    loads[loads.length - 1]!(["a", "b"]);
    await settle();
    expect(tags(base)).toEqual(["b:2"]);
    expect(seen).toEqual([]);
  }, 60_000);

  it("disposes a held environment that calls a retired base closure and reopens it fresh at the claim", async () => {
    const { base, image, seen, resolve } = await heldRows(RETIRED);
    await released(base, image, HELD.replace("v1", "v2"));
    expect(seen).toEqual([]);
    // App's tick wakes each held row's effect, which calls its row's retired `bump`.
    (base.host.querySelector("button") as HTMLElement).click();
    flush();
    await settle();
    // The effect runs under its placement's owner, so the failure reports the render phase. The
    // retired refusal belongs to the base instance, so the environment meets an ordinary Error.
    expect(failures(seen)).toEqual([
      ["render", "Error"],
      ["render", "Error"],
    ]);
    await resolve(["a", "b"]);
    expect(tags(base)).toEqual(["a:0", "b:0"]);
  }, 60_000);

  it("keeps environment state on keyed For rows paired by key", async () => {
    const [rows, setRows] = createSignal([{ id: "a" }, { id: "b" }, { id: "c" }]);
    const base = await interpretedBase(ROWS, { rows });
    const image = imagePort(base.store);
    const seen: ProgramAttachmentEventV1[] = [];
    await attach(
      base,
      ROW_COUNTER,
      entryFor("rows", ROW_COUNTER, base, [insertAfter(anchorOf(base, "b"))]),
      seen,
      { image },
    );
    await settle();
    clickAll(base, ".tag", [1, 2, 3]);
    // The App re-runs: its `For` renders every row afresh, each pairing with its key's row.
    await released(base, image, ROWS.replace("v1", "v2"));
    expect(tags(base)).toEqual(["a:1", "b:2", "c:3"]);
    // Rows reordered in the same reveal pair by key, never by position.
    const edit = await base.edit!(ROWS.replace("v1", "v3"));
    image.reveal();
    edit.release();
    setRows([rows()[2]!, rows()[0]!, rows()[1]!]);
    flush();
    await settle();
    expect(tags(base)).toEqual(["c:3", "a:1", "b:2"]);
    expect(seen).toEqual([]);
  }, 60_000);

  it("reopens keyed rows fresh, reported, for duplicate keys, unreadable keys and a changed selector", async () => {
    const reopen = async (rows: unknown[], next: string) => {
      const base = await interpretedBase(KEYED, { rows: () => rows });
      const image = imagePort(base.store);
      const seen: ProgramAttachmentEventV1[] = [];
      await attach(
        base,
        COUNT,
        entryFor("rows", COUNT, base, [insertAfter(anchorOf(base, "b"))]),
        seen,
        {
          image,
        },
      );
      await settle();
      clickAll(base, ".tag", [1, 2]);
      await released(base, image, next);
      return { tags: tags(base), failures: failures(seen) };
    };
    const reopened = {
      tags: ["n0", "n0"],
      failures: [
        ["refresh", "host-rerun"],
        ["refresh", "host-rerun"],
      ],
    };
    const v2 = KEYED.replace("v1", "v2");
    // Duplicate keys: no row is unique in its list.
    expect(await reopen([{ id: "a" }, { id: "a" }], v2)).toEqual(reopened);
    // Unreadable keys: the selector does not reach a key without running more than reads.
    expect(await reopen(["p", "qq"], v2.replace("row.id", "row.length"))).toEqual(reopened);
    // A changed selector.
    expect(
      await reopen(
        [
          { id: "a", name: "x" },
          { id: "b", name: "y" },
        ],
        v2.replace("row.id", "row.name"),
      ),
    ).toEqual(reopened);
    // Control: the same edit with readable unique keys and the same selector keeps state.
    expect(await reopen([{ id: "a" }, { id: "b" }], v2)).toEqual({
      tags: ["n1", "n2"],
      failures: [],
    });
  }, 60_000);
});
