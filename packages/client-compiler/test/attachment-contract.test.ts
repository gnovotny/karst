// Syntactic binding kinds in compiled support tables,
// attachment contract derivation and requalification through verified correspondence.
import { describe, expect, it } from "vitest";
import { normalizeProjectModules } from "@karst/nf-transform";
import { hashCanonicalId } from "@karst/crypto";
import {
  authoredSiteRefKey,
  attachmentCompositionWitnessV1,
  type AttachmentOperationV1,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type SlotId,
} from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveColdSemanticProject } from "../../authoring/src/project-derive";
import {
  declarationCorrespondenceEvidenceV1,
  prepareDirectAuthoredSiteCorrespondenceV2,
} from "../../authoring/src/project-revision-preparer";
import {
  deriveAttachmentContractV1,
  requalifyAttachmentEntryV1,
  type AttachmentContractRefusalV1,
  type AttachmentDeclaredOperationV1,
} from "../src/compile/attachment-contract";
import type { AttachmentSupportTableV1 } from "../src/compile/attachment-hooks";
import {
  attachmentSupportFromTablesV1,
  type AttachmentSupportV1,
} from "../src/compile/attachment-support";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import { interpretedAttachmentSupportV1 } from "../src/compile/interpreted-attachment-support";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

type Sources = readonly { readonly path: string; readonly source: string }[];

const head = (seq: number, id: string) =>
  Object.freeze({
    sessionId: "attachment-contract",
    walEpoch: "t05",
    seq,
    projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode(id)),
  });

interface CompiledBase {
  readonly roster: AuthoredSiteRoster;
  readonly tables: ReadonlyMap<SlotId, AttachmentSupportTableV1>;
}

/** One real hooked compile per (sources, seq); rosters share the correspondence's heads. */
const compiled = new Map<string, Promise<CompiledBase>>();
function compile(sources: Sources, seq = 0): Promise<CompiledBase> {
  const key = JSON.stringify([sources, seq]);
  let result = compiled.get(key);
  if (result === undefined) {
    result = (async () => {
      const project = await normalizeProjectModules(sources, {
        catalogRecords: NO_CATALOG_RECORDS_V1,
        admitsVehicleSpecifier: () => true,
      });
      const roster = deriveAuthenticatedAuthoredSiteRoster(
        project,
        head(seq, JSON.stringify(sources)),
      );
      const input = clientInputForRevision({
        routing: undefined,
        project,
        projectId: "attachment-contract",
        authoredSiteRoster: roster,
        attachmentHooks: true,
      });
      const library = await frozenClientLibraryFixture();
      const ecosystem = await frozenEcosystemModuleFixture();
      const output = await emitRevision(
        input,
        Object.assign(async () => ecosystem, { library }),
      );
      return { roster, tables: output.attachmentSupport! };
    })();
    compiled.set(key, result);
  }
  return result;
}

/**
 * Declaration pairs come from the preparer's own pairing. The production authored-site
 * matcher then pairs sites over the same rosters the compiles use.
 */
async function correspond(previousSources: Sources, nextSources: Sources) {
  const previous = await deriveColdSemanticProject(previousSources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const next = await deriveColdSemanticProject(nextSources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const heads = {
    previous,
    next,
    previousHead: head(0, JSON.stringify(previousSources)),
    nextHead: head(1, JSON.stringify(nextSources)),
  };
  const { rows: declarations, candidates } = declarationCorrespondenceEvidenceV1(heads);
  const prepared = await prepareDirectAuthoredSiteCorrespondenceV2({
    ...heads,
    carriedModulePaths: [],
    declarations,
    declarationCandidates: candidates,
  });
  const [before, after] = await Promise.all([compile(previousSources, 0), compile(nextSources, 1)]);
  // The compiles saw exactly the rosters the correspondence pairs.
  expect(before.roster.rosterId).toBe(prepared.previousRoster.rosterId);
  expect(after.roster.rosterId).toBe(prepared.nextRoster.rosterId);
  return { correspondence: prepared.correspondence, next: after };
}

function elementRef(roster: AuthoredSiteRoster, tag: string, nth = 0): AuthoredSiteRef {
  const rows = roster.rows.filter(
    (row) => row.kind === "element" && row.head.kind === "intrinsic" && row.head.tag === tag,
  );
  return rows[nth]!.ref;
}

// ---------------------------------------------------------------------------------------------

const THING = {
  path: "app/thing.tsx",
  source: `export function useThing() { return [1, (value: number) => value]; }\n`,
};

const KINDS = `import { createMemo, createOptimistic, createOptimisticStore, createProjection, createSignal, createStore, For,
  getOwner, useContext as readContext } from "solid-js";
import * as Solid from "solid-js";
import { useThing, Ctx } from "./thing";
export default function Kinds(props: { rows: string[]; initial: boolean }) {
  let count = 0;
  const [editing, setEditing] = createSignal(false);
  const [follows, setFollows] = createSignal(() => props.initial);
  const [initial] = createSignal(props.initial);
  const [store, setStore] = createStore({ a: 1 });
  const [derivedStore, setDerivedStore] = createStore((draft: { a: number }) => { draft.a = count; }, { a: 0 });
  const [ns] = Solid.createSignal(1);
  const memo = createMemo(() => count);
  const projection = createProjection((draft: { a: number }) => { draft.a = 1; }, { a: 0 });
  const [optimistic, setOptimistic] = createOptimistic(0);
  const [optimisticFrom] = createOptimistic(() => count);
  const [optimisticStore, setOptimisticStore] = createOptimisticStore({ a: 1 });
  const [optimisticDerived, setOptimisticDerived] = createOptimisticStore((draft: { a: number }) => { draft.a = count; }, { a: 0 });
  const [nsDerived] = Solid.createSignal(() => count);
  const theme = readContext(Ctx);
  const owner = getOwner();
  const [thing, setThing] = useThing();
  const sig = createSignal(0);
  const label = "x";
  function helper() { return 1; }
  const rows = <For each={props.rows}>{(row, index) => {
    const label = "x";
    return <tr><td><button onClick={() => setEditing(index() > 0)}>{row}</button></td></tr>;
  }}</For>;
  const [late, setLate] = createSignal(0);
  return <table><tbody>{rows}</tbody><tfoot><tr><td><b>{label}</b></td></tr></tfoot></table>;
}
`;
const KINDS_THING = {
  path: "app/thing.tsx",
  source: `import { createContext } from "solid-js";
export const Ctx = createContext("light");
export function useThing() { return [1, (value: number) => value]; }
`,
};

describe("syntactic binding kinds in the support table", () => {
  it("record each binding's kind, declaring row and assignability per host", async () => {
    const { roster, tables } = await compile([
      { path: "app/kinds.tsx", source: KINDS },
      KINDS_THING,
    ]);
    const table = tables.get("app/kinds.tsx#Kinds" as SlotId)!;
    const facts = (host: number) =>
      new Map(
        table.hosts
          .find((row) => row.host === host)!
          .bindings.map((fact) => [fact.name, fact] as const),
      );
    const rowSite = (name: string) =>
      roster.rows.find(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((ref) => ref.scope === "component" && ref.localName === name),
      )!.ref;
    const component = facts(0);
    expect(Object.fromEntries([...component].map(([name, fact]) => [name, fact.kind]))).toEqual({
      props: "parameter",
      count: "let",
      editing: "signal-getter",
      setEditing: "signal-setter",
      follows: "derived-signal-getter",
      setFollows: "derived-signal-setter",
      initial: "opaque",
      store: "store",
      setStore: "store-setter",
      derivedStore: "derived-store",
      setDerivedStore: "derived-store-setter",
      ns: "signal-getter",
      memo: "memo",
      projection: "projection",
      optimistic: "optimistic-signal-getter",
      setOptimistic: "optimistic-signal-setter",
      optimisticFrom: "derived-optimistic-signal-getter",
      optimisticStore: "optimistic-store",
      setOptimisticStore: "optimistic-store-setter",
      optimisticDerived: "derived-optimistic-store",
      setOptimisticDerived: "derived-optimistic-store-setter",
      nsDerived: "derived-signal-getter",
      theme: "context-value",
      owner: "opaque",
      thing: "opaque",
      setThing: "opaque",
      sig: "opaque",
      label: "const-value",
      helper: "function",
      rows: "const-value",
      late: "signal-getter",
      setLate: "signal-setter",
    });
    expect(
      [...component.values()].filter((fact) => fact.assignable).map((fact) => fact.name),
    ).toEqual(["count"]);
    // Binder positions within their declaring syntax.
    expect(
      Object.fromEntries(
        ["props", "editing", "setEditing", "helper"].map((name) => [
          name,
          component.get(name)!.position,
        ]),
      ),
    ).toEqual({ props: ["p0"], editing: ["d0", "[0]"], setEditing: ["d0", "[1]"], helper: [] });
    // Destructured positions share their declaring row; props are declared by the component's own row.
    expect(component.get("setEditing")!.site).toEqual(rowSite("editing"));
    const kindsRow = roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some((ref) => ref.scope === "module" && ref.localName === "Kinds"),
    )!.ref;
    expect(component.get("props")!.site).toEqual(kindsRow);

    // The row callback host sees its own parameters, declared by the For element, innermost first.
    const row = facts(1);
    const forRef = roster.rows.find(
      (candidate) => candidate.kind === "element" && candidate.head.kind === "control-flow",
    )!.ref;
    expect(row.get("row")).toEqual({
      name: "row",
      site: forRef,
      kind: "parameter",
      assignable: false,
      position: ["p0"],
    });
    expect(row.get("index")).toMatchObject({ site: forRef, position: ["p1"] });
    // A host is named by its site: the component declaration's row, or its For element's row.
    expect(table.hosts.map((host) => [host.host, host.site])).toEqual([
      [0, kindsRow],
      [1, forRef],
    ]);
    // A binding declared after the row callback is still its declaring row (no TDZ shortcut).
    expect(row.get("late")!.site).toEqual(rowSite("late"));
    // `label` resolves to the callback's own statement, which shares its content with the
    // component's: the compiler cannot name one row, so the binding is unaddressable.
    expect(row.get("label")).toEqual({
      name: "label",
      site: null,
      kind: "const-value",
      assignable: false,
      position: ["d0"],
    });
  }, 120_000);

  it("resolve callees through shadowing, aliases and argument forms", async () => {
    const source = `import { createSignal as signal, createStore } from "solid-js";
export default function Shadow(props: { start: number }) {
  const createSignal = (value: number) => [() => value, (next: number) => next];
  const [local, setLocal] = createSignal(1);
  const [aliased] = signal(1);
  const [fromCall] = signal(props.start + 1);
  const [fromMember] = signal(props.start);
  const [fromCallee] = signal(Math.max(1, 2));
  const [templated] = signal(\`a\${props.start}\`);
  const [store] = createStore(props as { start: number });
  const [first, second, third] = signal(0);
  const element = signal(0)[0];
  const sum = props.start + Math.max(1, 2);
  const choice = props.start > 0 ? "a" : "b";
  const record = { at: Date.now() };
  const lazy = () => Math.max(props.start, 1);
  return <p><i>{local()}</i></p>;
}
`;
    const { tables } = await compile([{ path: "app/shadow.tsx", source }]);
    const facts = tables.get("app/shadow.tsx#Shadow" as SlotId)!.hosts[0]!.bindings;
    // An arrow `const` stays an arrow, so its syntactic kind is `const-value`.
    expect(Object.fromEntries(facts.map((fact) => [fact.name, fact.kind]))).toEqual({
      props: "parameter",
      createSignal: "const-value",
      local: "opaque",
      setLocal: "opaque",
      aliased: "signal-getter",
      fromCall: "signal-getter",
      fromMember: "opaque",
      fromCallee: "opaque",
      templated: "signal-getter",
      store: "opaque",
      first: "signal-getter",
      second: "signal-setter",
      third: "opaque",
      element: "opaque",
      sum: "opaque",
      choice: "const-value",
      record: "opaque",
      lazy: "const-value",
    });
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------

const ROWS = `import { createSignal, For } from "solid-js";
import { useThing } from "./thing";
export default function Rows(props: { rows: string[] }) {
  let count = 0;
  const [editing, setEditing] = createSignal(false);
  const [thing, setThing] = useThing();
  const label = "rows";
  const edit = () => setEditing(true);
  return <table><tbody><For each={props.rows}>{(row, index) => <tr><td>{row}</td><td><button onClick={edit}>Edit</button></td></tr>}</For></tbody>
    <tfoot><tr><td><b>{label}</b></td></tr></tfoot></table>;
}
`;
const BASE: Sources = [{ path: "app/rows.tsx", source: ROWS }, THING];
const ENTRY_PATH = "karst-programs/row-delete/delete.tsx";
const ROWS_SLOT = "app/rows.tsx#Rows" as SlotId;

/** The `Rows` component body host: its declaration row. */
function rowsHost(roster: AuthoredSiteRoster): AuthoredSiteRef {
  return roster.rows.find(
    (row) =>
      row.kind === "declaration" &&
      row.declarations.some((ref) => ref.scope === "module" && ref.localName === "Rows"),
  )!.ref;
}

/** The `For` row callback host: its control-flow element's row. */
function forHost(roster: AuthoredSiteRoster): AuthoredSiteRef {
  return roster.rows.find((row) => row.kind === "element" && row.head.kind === "control-flow")!.ref;
}

const DELETE = `import { createSignal } from "solid-js";
export function Delete(scope) {
  const [confirming, setConfirming] = createSignal(false);
  const { thing } = scope;
  return <button disabled={scope.editing()} onClick={() => { scope.count += 1; scope.setEditing(false); setConfirming(!confirming()); }}>
    Delete {scope.row} {thing()}
  </button>;
}
export const edit = (scope, event: MouseEvent) => { if (!scope.editing()) scope.setEditing(true); };
export function Header({ label }) { return <span>{label}</span>; }
`;

function declared(
  roster: AuthoredSiteRoster,
  entries: Partial<Record<"insert" | "handler" | "header", string>> = {},
): AttachmentDeclaredOperationV1[] {
  const button = elementRef(roster, "button");
  return [
    {
      kind: "insert-after",
      operationId: "delete-button",
      priority: 10,
      anchor: button,
      entry: { modulePath: ENTRY_PATH, exportName: entries.insert ?? "Delete" },
    },
    {
      kind: "replace-handler",
      operationId: "edit-dispatch",
      priority: 0,
      anchor: button,
      event: "onClick",
      entry: { modulePath: ENTRY_PATH, exportName: entries.handler ?? "edit" },
    },
  ];
}

async function derive(
  source: string,
  operations?: (roster: AuthoredSiteRoster) => AttachmentDeclaredOperationV1[],
) {
  const { roster, tables } = await compile(BASE);
  return deriveAttachmentContractV1({
    modules: [{ path: ENTRY_PATH, source }],
    operations: (operations ?? declared)(roster),
    support: attachmentSupportFromTablesV1(tables),
  });
}

function refused(
  result: ReturnType<typeof deriveAttachmentContractV1>,
): readonly AttachmentContractRefusalV1[] {
  if (result.kind !== "refused") throw new Error("expected refusals");
  return result.refusals;
}

describe("attachment contract derivation", () => {
  it("derive placement and read, call and assign uses from the scope parameter", async () => {
    const { roster } = await compile(BASE);
    const result = await derive(DELETE);
    if (result.kind !== "derived") throw new Error(JSON.stringify(result));
    expect(result.host).toEqual(forHost(roster));
    const [insert, handler] = result.operations as [AttachmentOperationV1, AttachmentOperationV1];
    expect(insert).toMatchObject({
      kind: "insert-after",
      placement: "parent-tail",
      anchor: elementRef(roster, "button"),
    });
    const summary = (op: AttachmentOperationV1) =>
      op.dependencies.map((row) => `${row.binding.name}:${row.kind}:${row.uses.join("+")}`);
    expect([...summary(insert)].sort()).toEqual([
      "count:let:read+assign",
      "editing:signal-getter:call",
      "row:parameter:read",
      "setEditing:signal-setter:call",
      "thing:opaque:read",
    ]);
    expect(summary(handler)).toEqual([
      "editing:signal-getter:call",
      "setEditing:signal-setter:call",
    ]);
    // The derived operations are exactly what the selection codec admits.
    const witness = attachmentCompositionWitnessV1({
      revision: 1,
      base: {
        acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
        rosterId: `b3:${"3".repeat(32)}`,
      },
      hookAbi: { version: 1, attachmentHooks: true },
      entries: [
        {
          programId: "row-delete",
          revisionId: `mpr1_b3:${"a".repeat(32)}`,
          compatibilityId: `mpc1_b3:${"b".repeat(32)}`,
          profile: { interpreter: "relaxed", hostProfileId: "relaxed/v10" },
          host: result.host,
          operations: result.operations,
        },
      ],
    });
    expect(witness.entries[0]!.operations.map((op) => op.dependencies)).toEqual(
      [...result.operations]
        .sort((left, right) => (left.operationId < right.operationId ? -1 : 1))
        .map((op) => op.dependencies),
    );
  }, 120_000);

  it("read the names an object pattern parameter destructures", async () => {
    const result = await derive(DELETE, (roster) => [
      {
        kind: "insert-before",
        operationId: "header",
        priority: 0,
        anchor: elementRef(roster, "b"),
        entry: { modulePath: ENTRY_PATH, exportName: "Header" },
      },
    ]);
    if (result.kind !== "derived") throw new Error(JSON.stringify(result));
    expect(result.host).toEqual(rowsHost((await compile(BASE)).roster));
    expect(
      result.operations[0]!.dependencies.map((row) => [row.binding.name, row.kind, row.uses]),
    ).toEqual([["label", "const-value", ["read"]]]);
  }, 120_000);

  it("classify optional chains, updates, destructuring targets, tagged templates and sequence callees", async () => {
    const source = `export function Gaps(scope) {
  scope.editing?.();
  scope?.setEditing(true);
  scope.count++;
  return scope.row?.length;
}
export function Targets(scope) {
  [scope.count] = [1];
  ({ a: scope.count } = { a: 2 });
}
export function Calls(scope) {
  scope.setEditing\`x\`;
  return (0, scope.editing)();
}
`;
    const summary = async (exportName: string) => {
      const result = await derive(source, (roster) => [
        {
          kind: "insert-after",
          operationId: "probe",
          priority: 0,
          anchor: elementRef(roster, "button"),
          entry: { modulePath: ENTRY_PATH, exportName },
        },
      ]);
      if (result.kind !== "derived") throw new Error(JSON.stringify(result));
      return result.operations[0]!.dependencies.map(
        (row) => `${row.binding.name}:${row.uses.join("+")}`,
      ).sort();
    };
    expect(await summary("Gaps")).toEqual([
      "count:read+assign",
      "editing:call",
      "row:read",
      "setEditing:call",
    ]);
    expect(await summary("Targets")).toEqual(["count:assign"]);
    expect(await summary("Calls")).toEqual(["editing:call", "setEditing:call"]);
  }, 120_000);

  it("analyze default exports like named ones", async () => {
    for (const source of [
      `export default function (scope) { return scope.editing(); }\n`,
      `export default function Delete(scope) { return scope.editing(); }\n`,
      `function Delete(scope) { return scope.editing(); }\nexport { Delete as default };\n`,
      `const Delete = (scope) => scope.editing();\nexport default Delete;\n`,
    ]) {
      const result = await derive(source, (roster) => [
        {
          kind: "insert-after",
          operationId: "probe",
          priority: 0,
          anchor: elementRef(roster, "button"),
          entry: { modulePath: ENTRY_PATH, exportName: "default" },
        },
      ]);
      if (result.kind !== "derived") throw new Error(`${source}: ${JSON.stringify(result)}`);
      expect(result.operations[0]!.dependencies.map((row) => row.binding.name)).toEqual([
        "editing",
      ]);
    }
  }, 120_000);

  it("refuse an entry whose export binding is reassigned", async () => {
    for (const [exportName, source] of [
      [
        "edit",
        `export function edit(scope, event) { scope.setEditing(true); }\nedit = (s, e) => s.secret();\n`,
      ],
      [
        "Delete",
        `function Delete(scope) { return scope.editing(); }\nexport { Delete };\nDelete = (s) => s.secret();\n`,
      ],
      ["edit", `export function edit(scope) { edit = () => scope.secret(); }\n`],
    ] as const) {
      const result = await derive(source, (roster) => [
        {
          kind: "insert-after",
          operationId: "probe",
          priority: 0,
          anchor: elementRef(roster, "button"),
          entry: { modulePath: ENTRY_PATH, exportName },
        },
      ]);
      expect(refused(result), source).toEqual([
        {
          code: "KST_ATTACHMENT_ENTRY_NOT_EXPORTED",
          fault: "user",
          repairId: "export-attachment-entry",
          params: {
            reason: "reassigned",
            operationId: "probe",
            entry: { modulePath: ENTRY_PATH, exportName },
          },
        },
      ]);
    }
  }, 120_000);

  it("report entry and binding refusals of an operation whose anchor refuses", async () => {
    const result = await derive(
      `export function Delete(scope) { return scope.missing; }\nexport const edit = (scope) => scope.setEditing(true);\n`,
      (roster) => [
        {
          kind: "insert-before",
          operationId: "on-table",
          priority: 0,
          anchor: elementRef(roster, "table"),
          entry: { modulePath: ENTRY_PATH, exportName: "Delete" },
        },
        {
          kind: "replace-handler",
          operationId: "edit-dispatch",
          priority: 0,
          anchor: elementRef(roster, "button"),
          event: "onClick",
          entry: { modulePath: ENTRY_PATH, exportName: "edit" },
        },
      ],
    );
    expect(
      refused(result).map((row) => [row.code, (row.params as { reason: string }).reason]),
    ).toEqual([
      ["KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED", "value-position"],
      ["KST_ATTACHMENT_SCOPE_BINDING_INVALID", "missing"],
    ]);
  }, 120_000);

  it.each([
    ["computed-member", `export function Delete(scope) { return scope["editing"](); }`, 1, 40],
    ["argument", `export function Delete(scope) { return keep(scope); }`, 1, 45],
    [
      "argument",
      `export function Delete(scope) { return <button onClick={() => keep(scope)}>x</button>; }`,
      1,
      68,
    ],
    ["value", `export function Delete(scope) { const s = scope; return s.editing(); }`, 1, 43],
    ["value", `export function Delete(scope) { return scope; }`, 1, 40],
    ["spread", `export function Delete(scope) { return <b {...scope} />; }`, 1, 47],
    ["spread", `export function Delete(scope) { return keep({ ...scope }); }`, 1, 50],
    [
      "rest",
      `export function Delete(scope) { const { editing, ...rest } = scope; return editing(); }`,
      1,
      50,
    ],
    ["rest", `export function Delete({ editing, ...rest }) { return editing(); }`, 1, 35],
    [
      "computed-key",
      `export function Delete(scope) { const { [key]: value } = scope; return value; }`,
      1,
      41,
    ],
    [
      "array-pattern",
      `export function Delete(scope) { const [first] = scope; return first; }`,
      1,
      39,
    ],
    ["default", `export function Delete(scope = {}) { return 1; }`, 1, 24],
    ["reassignment", `export function Delete(scope) { scope = null; return 1; }`, 1, 33],
    ["delete", `export function Delete(scope) { delete scope.editing; return 1; }`, 1, 33],
    ["arguments", `export function Delete(scope) { return arguments[0].editing(); }`, 1, 40],
    ["arguments", `export function Delete(scope) { return keep(...arguments); }`, 1, 48],
    ["arguments", `export function Delete(scope) { return () => arguments[0]; }`, 1, 46],
    ["arguments", `export function Delete() { return arguments[0]; }`, 1, 35],
  ] as const)(
    "refuse a scope escape: %s",
    async (form, body, line, column) => {
      const result = await derive(
        `declare function keep(value: unknown): unknown;\ndeclare const key: string;\n${body}\n`,
        (roster) => [declared(roster)[0]!],
      );
      expect(refused(result)).toEqual([
        {
          code: "KST_ATTACHMENT_SCOPE_ESCAPES",
          fault: "user",
          repairId: "use-scope-members",
          params: {
            form,
            operationId: "delete-button",
            entry: { modulePath: ENTRY_PATH, exportName: "Delete" },
            at: { modulePath: ENTRY_PATH, line: line + 2, column },
          },
        },
      ]);
    },
    120_000,
  );

  it("refuse missing, unaddressable and non-assignable bindings at their position", async () => {
    const source = `export function Delete(scope) {
  scope.editing = false;
  scope.label = "x";
  return scope.missing();
}
export const edit = (scope) => scope.setEditing(true);
`;
    const host = forHost((await compile(BASE)).roster);
    expect(refused(await derive(source))).toEqual([
      {
        code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
        fault: "user",
        repairId: "use-host-scope-binding",
        params: {
          reason: "non-assignable",
          operationId: "delete-button",
          name: "editing",
          kind: "signal-getter",
          host,
          at: { modulePath: ENTRY_PATH, line: 2, column: 3 },
        },
      },
      {
        code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
        fault: "user",
        repairId: "use-host-scope-binding",
        params: {
          reason: "non-assignable",
          operationId: "delete-button",
          name: "label",
          kind: "const-value",
          host,
          at: { modulePath: ENTRY_PATH, line: 3, column: 3 },
        },
      },
      {
        code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
        fault: "user",
        repairId: "use-host-scope-binding",
        params: {
          reason: "missing",
          operationId: "delete-button",
          name: "missing",
          kind: null,
          host,
          at: { modulePath: ENTRY_PATH, line: 4, column: 10 },
        },
      },
    ]);
    // A content-identical statement in the row callback has no single declaring row.
    const duplicate = [{ path: "app/kinds.tsx", source: KINDS }, KINDS_THING];
    const { roster, tables } = await compile(duplicate);
    const result = deriveAttachmentContractV1({
      modules: [
        { path: ENTRY_PATH, source: `export function Delete(scope) { return scope.label; }\n` },
      ],
      operations: [
        {
          kind: "insert-after",
          operationId: "delete-button",
          priority: 0,
          anchor: elementRef(roster, "button"),
          entry: { modulePath: ENTRY_PATH, exportName: "Delete" },
        },
      ],
      support: attachmentSupportFromTablesV1(tables),
    });
    expect(refused(result)).toMatchObject([
      {
        code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
        params: { reason: "unaddressable", name: "label", kind: "const-value" },
      },
    ]);
  }, 120_000);

  it("check each operation's dependencies against the scope at its own anchor", async () => {
    const { roster, tables } = await compile(BASE);
    const button = elementRef(roster, "button");
    const cell = elementRef(roster, "td");
    const compiled = attachmentSupportFromTablesV1(tables);
    // A provider whose scope differs per anchor: `row` is not visible at the first cell.
    const support: AttachmentSupportV1 = {
      anchor: (ref) => compiled.anchor(ref),
      scope: (ref) =>
        authoredSiteRefKey(ref) === authoredSiteRefKey(cell)
          ? compiled.scope(ref)?.filter((fact) => fact.name !== "row")
          : compiled.scope(ref),
    };
    const entry = { modulePath: ENTRY_PATH, exportName: "Row" };
    const source = `export function Row(scope) { return <i>{scope.row}</i>; }\n`;
    const operations: AttachmentDeclaredOperationV1[] = [
      { kind: "insert-after", operationId: "at-button", priority: 0, anchor: button, entry },
      { kind: "insert-before", operationId: "at-cell", priority: 0, anchor: cell, entry },
    ];
    const run = (provider: AttachmentSupportV1) =>
      deriveAttachmentContractV1({
        modules: [{ path: ENTRY_PATH, source }],
        operations,
        support: provider,
      });
    expect(run(compiled).kind).toBe("derived");
    expect(refused(run(support))).toEqual([
      {
        code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
        fault: "user",
        repairId: "use-host-scope-binding",
        params: {
          reason: "missing",
          operationId: "at-cell",
          name: "row",
          kind: null,
          host: forHost(roster),
          at: { modulePath: ENTRY_PATH, line: 1, column: 41 },
        },
      },
    ]);
  }, 120_000);

  it("refuse anchors without support, a missing table, missing entries and more than one host", async () => {
    const { roster, tables } = await compile(BASE);
    const button = elementRef(roster, "button");
    const entry = { modulePath: ENTRY_PATH, exportName: "Delete" };
    const run = (
      operations: AttachmentDeclaredOperationV1[],
      supportTables = tables,
      source = DELETE,
    ) =>
      refused(
        deriveAttachmentContractV1({
          modules: [{ path: ENTRY_PATH, source }],
          operations,
          support: attachmentSupportFromTablesV1(supportTables),
        }),
      );
    expect(
      run([
        {
          kind: "insert-before",
          operationId: "x",
          priority: 0,
          anchor: elementRef(roster, "table"),
          entry,
        },
      ]),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
        params: { reason: "value-position", operation: "insert-before" },
      },
    ]);
    expect(
      run([
        {
          kind: "replace-handler",
          operationId: "x",
          priority: 0,
          anchor: button,
          event: "onInput",
          entry,
        },
      ]),
    ).toMatchObject([
      {
        code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
        params: { reason: "unsupported-handler", event: "onInput" },
      },
    ]);
    expect(
      run(
        [{ kind: "insert-after", operationId: "x", priority: 0, anchor: button, entry }],
        new Map(),
      ),
    ).toEqual([
      {
        code: "KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING",
        fault: "user",
        repairId: "choose-supported-attachment-anchor",
        params: { reason: "no-support-table", operationId: "x", anchor: button },
      },
    ]);
    expect(
      run([
        {
          kind: "insert-after",
          operationId: "x",
          priority: 0,
          anchor: { ...button, siteId: "s999" },
          entry,
        },
      ]),
    ).toMatchObject([
      { code: "KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING", params: { reason: "unknown-anchor" } },
    ]);
    expect(
      run(
        [
          {
            kind: "insert-after",
            operationId: "a",
            priority: 0,
            anchor: button,
            entry: { modulePath: "karst-programs/row-delete/none.tsx", exportName: "Delete" },
          },
          {
            kind: "insert-after",
            operationId: "b",
            priority: 0,
            anchor: button,
            entry: { modulePath: ENTRY_PATH, exportName: "Absent" },
          },
          {
            kind: "insert-after",
            operationId: "c",
            priority: 0,
            anchor: button,
            entry: { modulePath: ENTRY_PATH, exportName: "value" },
          },
        ],
        tables,
        `${DELETE}export const value = 1;\n`,
      ).map((row) => [row.code, (row.params as { reason: string }).reason]),
    ).toEqual([
      ["KST_ATTACHMENT_ENTRY_NOT_EXPORTED", "module-missing"],
      ["KST_ATTACHMENT_ENTRY_NOT_EXPORTED", "export-missing"],
      ["KST_ATTACHMENT_ENTRY_NOT_EXPORTED", "not-function"],
    ]);
    expect(
      run([
        {
          kind: "insert-after",
          operationId: "row",
          priority: 0,
          anchor: button,
          entry: { modulePath: ENTRY_PATH, exportName: "Header" },
        },
        {
          kind: "insert-before",
          operationId: "footer",
          priority: 0,
          anchor: elementRef(roster, "b"),
          entry: { modulePath: ENTRY_PATH, exportName: "Header" },
        },
      ]),
    ).toEqual([
      {
        code: "KST_ATTACHED_PROGRAM_SPANS_HOSTS",
        fault: "user",
        repairId: "split-attachment-program",
        params: {
          hosts: [
            { host: forHost(roster), operations: ["row"] },
            { host: rowsHost(roster), operations: ["footer"] },
          ],
        },
      },
    ]);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------

/** The headline entry derived against BASE. */
async function headline(): Promise<readonly AttachmentOperationV1[]> {
  const result = await derive(DELETE);
  if (result.kind !== "derived") throw new Error(JSON.stringify(result));
  return result.operations;
}

async function requalify(edit: (source: string) => string, thing: string = THING.source) {
  const next: Sources = [
    { path: "app/rows.tsx", source: edit(ROWS) },
    { path: THING.path, source: thing },
  ];
  const { correspondence, next: base } = await correspond(BASE, next);
  const result = requalifyAttachmentEntryV1({
    programId: "row-delete",
    operations: await headline(),
    support: attachmentSupportFromTablesV1(base.tables),
    correspondence,
    previousSupport: attachmentSupportFromTablesV1((await compile(BASE)).tables),
  });
  // The positions recorded with the derived contract stand in for the previous base's tables.
  const derived = await derive(DELETE);
  if (derived.kind !== "derived") throw new Error(JSON.stringify(derived));
  expect(
    requalifyAttachmentEntryV1({
      programId: "row-delete",
      operations: derived.operations,
      support: attachmentSupportFromTablesV1(base.tables),
      correspondence,
      previousBindings: derived.bindings,
    }),
  ).toEqual(result);
  return { base, result };
}

function reasons(result: ReturnType<typeof requalifyAttachmentEntryV1>) {
  if (result.kind !== "suspended") throw new Error("expected a suspension");
  expect(result.diagnostic).toMatchObject({
    code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST",
    fault: "user",
    repairId: "repair-attached-program",
    params: { programId: "row-delete" },
  });
  return result.diagnostic.params.reasons.map((row) => {
    const subject =
      row.subject === "binding"
        ? row.binding.name
        : row.subject === "anchor"
          ? row.operationId
          : "program";
    return [
      subject,
      row.reason,
      ...("refusal" in row ? [row.refusal] : []),
      ...("nextKind" in row ? [row.previousKind, row.nextKind] : []),
      ...("nextPosition" in row ? [row.previousPosition.join(""), row.nextPosition.join("")] : []),
    ];
  });
}

describe("attachment requalification through verified correspondence", () => {
  it("keep a compatible entry and rebase it onto the new rows", async () => {
    // An unrelated edit, a value-type change of `editing` and a change inside the custom hook.
    const { base, result } = await requalify(
      (source) =>
        source.replace("createSignal(false)", `createSignal("no")`).replace(`"rows"`, `"all rows"`),
      `export function useThing() { return [{ name: "x" }, () => 0]; }\n`,
    );
    if (result.kind !== "requalified") throw new Error(JSON.stringify(result));
    expect(result.host).toEqual(forHost(base.roster));
    const button = elementRef(base.roster, "button");
    expect(result.operations.map((op) => authoredSiteRefKey(op.anchor))).toEqual([
      authoredSiteRefKey(button),
      authoredSiteRefKey(button),
    ]);
    expect(
      result.operations[0]!.dependencies.find((row) => row.binding.name === "editing")!.kind,
    ).toBe("signal-getter");
  }, 120_000);

  it("check each operation's dependencies against the scope at its rebased anchor", async () => {
    const { roster, tables } = await compile(BASE);
    const entry = { modulePath: ENTRY_PATH, exportName: "Row" };
    const source = `export function Row(scope) { return <i>{scope.row}</i>; }\n`;
    const derived = deriveAttachmentContractV1({
      modules: [{ path: ENTRY_PATH, source }],
      operations: [
        {
          kind: "insert-after",
          operationId: "at-button",
          priority: 0,
          anchor: elementRef(roster, "button"),
          entry,
        },
        {
          kind: "insert-before",
          operationId: "at-cell",
          priority: 0,
          anchor: elementRef(roster, "td"),
          entry,
        },
      ],
      support: attachmentSupportFromTablesV1(tables),
    });
    if (derived.kind !== "derived") throw new Error(JSON.stringify(derived));
    const { correspondence, next } = await correspond(BASE, [
      { path: "app/rows.tsx", source: ROWS.replace(`"rows"`, `"all rows"`) },
      THING,
    ]);
    const compiled = attachmentSupportFromTablesV1(next.tables);
    const cell = elementRef(next.roster, "td");
    // `row` is not visible at the rebased cell; the button still sees it.
    const narrowed: AttachmentSupportV1 = {
      anchor: (ref) => compiled.anchor(ref),
      scope: (ref) =>
        authoredSiteRefKey(ref) === authoredSiteRefKey(cell)
          ? compiled.scope(ref)?.filter((fact) => fact.name !== "row")
          : compiled.scope(ref),
    };
    const run = (support: AttachmentSupportV1) =>
      requalifyAttachmentEntryV1({
        programId: "row-delete",
        operations: derived.operations,
        support,
        correspondence,
        previousBindings: derived.bindings,
      });
    expect(run(compiled).kind).toBe("requalified");
    const row = derived.operations[1]!.dependencies[0]!.binding;
    expect(run(narrowed)).toMatchObject({
      kind: "suspended",
      diagnostic: {
        code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST",
        params: {
          reasons: [
            { subject: "binding", operationId: "at-cell", binding: row, reason: "missing" },
          ],
        },
      },
    });
  }, 120_000);

  it("suspend a binding renamed without correspondence, or removed", async () => {
    const renamed = await requalify((source) =>
      source.replaceAll("editing", "isEditing").replaceAll("setEditing", "setIsEditing"),
    );
    expect(reasons(renamed.result)).toEqual([
      ["editing", "removed"],
      ["setEditing", "removed"],
      ["editing", "removed"],
      ["setEditing", "removed"],
    ]);
    const removed = await requalify((source) =>
      source
        .replace("  const [editing, setEditing] = createSignal(false);\n", "")
        .replace("const edit = () => setEditing(true);", "const edit = () => undefined;"),
    );
    expect(reasons(removed.result)).toEqual([
      ["editing", "removed"],
      ["setEditing", "removed"],
      ["editing", "removed"],
      ["setEditing", "removed"],
    ]);
  }, 240_000);

  it("suspend a kind change but not an opaque binding's change", async () => {
    const { result } = await requalify((source) =>
      source
        .replace("createSignal(false)", "createStore({})")
        .replace("import { createSignal, For }", "import { createSignal, createStore, For }")
        .replace("useThing()", "createSignal(1)"),
    );
    expect(reasons(result)).toEqual([
      ["editing", "kind-changed", "signal-getter", "store"],
      ["setEditing", "kind-changed", "signal-setter", "store-setter"],
      ["editing", "kind-changed", "signal-getter", "store"],
      ["setEditing", "kind-changed", "signal-setter", "store-setter"],
    ]);
  }, 120_000);

  it("keep an opaque binding opaque when its declaration now has a concrete kind", async () => {
    const { result } = await requalify((source) => source.replace("useThing()", "createSignal(1)"));
    if (result.kind !== "requalified") throw new Error(JSON.stringify(result));
    // The new base reads it as a signal getter, but it was admitted opaque; a later step must keep
    // requalifying it on correspondence only.
    const thing = result.operations
      .flatMap((op) => op.dependencies)
      .filter((row) => row.binding.name === "thing");
    expect(thing.length).toBeGreaterThan(0);
    expect(thing.map((row) => row.kind)).toEqual(thing.map(() => "opaque"));
  }, 120_000);

  it("suspend an anchor whose operation loses compiled support", async () => {
    const spread = await requalify((source) =>
      source.replace("<td><button", "<td {...props}><button"),
    );
    expect(reasons(spread.result)).toEqual([["delete-button", "unsupported", "spread"]]);
    // The handler attribute is gone, so replacement has no slot; the insert still qualifies.
    const handler = await requalify((source) =>
      source.replace("<button onClick={edit}>", "<button>"),
    );
    expect(reasons(handler.result)).toEqual([
      ["edit-dispatch", "unsupported", "unsupported-handler"],
    ]);
    // An unsupported anchor does not hide failing bindings of the same or other operations.
    const both = await requalify((source) =>
      source
        .replace("<td><button", "<td {...props}><button")
        .replaceAll("editing", "isEditing")
        .replaceAll("setEditing", "setIsEditing"),
    );
    expect(reasons(both.result)).toEqual([
      ["delete-button", "unsupported", "spread"],
      ["editing", "removed"],
      ["setEditing", "removed"],
      ["editing", "removed"],
      ["setEditing", "removed"],
    ]);
  }, 240_000);

  it("suspend an anchor with no unambiguous correspondence", async () => {
    const twice = await requalify((source) =>
      source.replace(
        "<button onClick={edit}>Edit</button>",
        "<button onClick={edit}>Edit</button><button onClick={edit}>Edit</button>",
      ),
    );
    expect(reasons(twice.result)).toEqual([
      ["delete-button", "removed"],
      ["edit-dispatch", "removed"],
    ]);
    // A correspondence that pairs one row twice is ambiguous, whatever the matcher would emit.
    const operations = await headline();
    const { roster, tables } = await compile(BASE);
    const button = elementRef(roster, "button");
    const forged = requalifyAttachmentEntryV1({
      programId: "row-delete",
      operations,
      support: attachmentSupportFromTablesV1(tables),
      previousSupport: attachmentSupportFromTablesV1(tables),
      correspondence: {
        authoredSites: [
          ...roster.rows.map((row) => ({
            kind: "preserve" as const,
            previous: row.ref,
            next: row.ref,
          })),
          { kind: "preserve", previous: button, next: elementRef(roster, "b") },
        ],
      },
    });
    expect(reasons(forged)).toEqual([
      ["delete-button", "ambiguous"],
      ["edit-dispatch", "ambiguous"],
    ]);
    // A site paired identically twice (one row per binder of `const [a, setA] = ...`) is one pairing.
    const repeated = requalifyAttachmentEntryV1({
      programId: "row-delete",
      operations,
      support: attachmentSupportFromTablesV1(tables),
      previousSupport: attachmentSupportFromTablesV1(tables),
      correspondence: {
        authoredSites: [...roster.rows, ...roster.rows].map((row) => ({
          kind: "preserve" as const,
          previous: row.ref,
          next: row.ref,
        })),
      },
    });
    expect(repeated.kind).toBe("requalified");
    const unmatched = requalifyAttachmentEntryV1({
      programId: "row-delete",
      operations,
      support: attachmentSupportFromTablesV1(tables),
      previousSupport: attachmentSupportFromTablesV1(tables),
      correspondence: { authoredSites: [] },
    });
    // Every binding is reported too, not only the anchors.
    expect(reasons(unmatched)).toEqual([
      ["delete-button", "no-correspondence"],
      ...operations[0]!.dependencies.map((row) => [row.binding.name, "no-correspondence"]),
      ["edit-dispatch", "no-correspondence"],
      ...operations[1]!.dependencies.map((row) => [row.binding.name, "no-correspondence"]),
    ]);
    expect(() =>
      requalifyAttachmentEntryV1({
        programId: "row-delete",
        operations,
        support: attachmentSupportFromTablesV1(tables),
        correspondence: { authoredSites: [] },
      }),
    ).toThrow(/previousSupport/u);
  }, 120_000);

  it("resolve a new shadowing binding to its own declaring row", async () => {
    // The row parameter renamed to `editing` shadows the component's signal at the anchor: the
    // accessor would now return the parameter, so the signal dependency is missing there, and
    // the old parameter name is gone from its paired For element.
    const { base, result } = await requalify((source) =>
      source.replace(
        "{(row, index) => <tr><td>{row}</td>",
        "{(editing, index) => <tr><td>{editing}</td>",
      ),
    );
    const host = base.tables.get(ROWS_SLOT)!.hosts.find((row) => row.host === 1)!;
    expect(
      host.bindings.filter((fact) => fact.name === "editing").map((fact) => fact.kind),
    ).toEqual(["parameter"]);
    expect(reasons(result).sort()).toEqual([
      ["editing", "missing"],
      ["editing", "missing"],
      ["row", "missing"],
    ]);
  }, 120_000);

  it("suspend a binding whose binder position changed in its paired row", async () => {
    // Swapped row-callback parameters keep the For row paired and both binders parameters; only
    // the position tells the meaning changed. A swapped opaque tuple in the component body would
    // keep both names opaque, but its declaration row does not pair at all (component-scoped
    // declarations pair only with the same binders in the same order), so it is removed.
    const { result } = await requalify((source) =>
      source
        .replace("(row, index) =>", "(index, row) =>")
        .replace("const [thing, setThing] = useThing();", "const [setThing, thing] = useThing();"),
    );
    expect(reasons(result).sort()).toEqual([
      ["row", "position-changed", "p0", "p1"],
      ["thing", "removed"],
    ]);
    // Should a matcher ever pair such a row, the position check still refuses the opaque swap.
    const { roster, tables } = await compile(BASE);
    const swapped = new Map(
      [...tables].map(([slot, table]) => [
        slot,
        {
          ...table,
          hosts: table.hosts.map((host) => ({
            ...host,
            bindings: host.bindings.map((fact) =>
              fact.name === "thing"
                ? { ...fact, position: ["d0", "[1]"] }
                : fact.name === "setThing"
                  ? { ...fact, position: ["d0", "[0]"] }
                  : fact,
            ),
          })),
        },
      ]),
    );
    const forged = requalifyAttachmentEntryV1({
      programId: "row-delete",
      operations: await headline(),
      support: attachmentSupportFromTablesV1(swapped),
      previousSupport: attachmentSupportFromTablesV1(tables),
      correspondence: {
        authoredSites: roster.rows.map((row) => ({
          kind: "preserve" as const,
          previous: row.ref,
          next: row.ref,
        })),
      },
    });
    expect(reasons(forged)).toEqual([["thing", "position-changed", "d0[0]", "d0[1]"]]);
  }, 120_000);

  it("report a binding that becomes unaddressable on the new base", async () => {
    // A content-identical statement elsewhere in the declaration leaves `editing` no single row.
    const { result } = await requalify((source) =>
      source.replace(
        "const edit = () => setEditing(true);",
        "const edit = () => { const [editing, setEditing] = createSignal(false); setEditing(!editing()); };",
      ),
    );
    expect(reasons(result)).toEqual([
      ["editing", "unaddressable"],
      ["setEditing", "unaddressable"],
      ["editing", "unaddressable"],
      ["setEditing", "unaddressable"],
    ]);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// Executor switch (plan `interpreted-attachment-bases` T10): a declaration moving between ESM and
// the interpreter requalifies through the same walk, at the new base's executor's support. Binding
// facts come from one NF pass for both, so shared shapes requalify unchanged; operations only the
// previous executor supports suspend KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST `unsupported` with the KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED refusal.

const SWITCH_MAIN = "app/main.tsx";
const SWITCH_APP = `import { createSignal, Show } from "solid-js";
export function App(props: { items: string[]; on: boolean; rest: object }) {
  const [editing, setEditing] = createSignal(false);
  const select = (id: number) => setEditing(id > 0);
  const LABEL = "x";
  if (props.on) {
    const mode = props.items.length;
    return <ul><li>{mode}</li><dfn>c</dfn></ul>;
  }
  const cells = [];
  for (const item of props.items) cells.push(<td><kbd>{item}</kbd></td>);
  return <main>
    <section><h1>Title</h1><button onClick={select}>Edit</button></section>
    <ol>{props.items.map((item) => <li><mark>{item}</mark></li>)}</ol>
    <aside {...props.rest}><b>x</b></aside>
    <p><u onClick={[select, 1]}>t</u></p>
    <p><Show when={editing()}>{(on) => <div><s>{String(on())}</s></div>}</Show></p>
    <nav><a>x</a>{LABEL}</nav>
    <table><tbody><tr>{cells}</tr></tbody></table>
  </main>;
}
`;
const SWITCH_ENTRY = "karst-programs/switch/main.tsx";
const SWITCH_PROGRAM = `export function Note(scope) { return <span>{scope.editing() ? "on" : "off"}</span>; }
export function Mode(scope) { return <span>{scope.mode}</span>; }
export const edit = (scope, event: MouseEvent) => { scope.select(1); scope.setEditing(true); };
`;
type Executor = "esm" | "interpreter";
/** The module as each executor runs it through its directive (`"use esm"` opts out of the default). */
const switchSources = (executor: Executor, directive: boolean): Sources => [
  {
    path: SWITCH_MAIN,
    source: executor === "esm" && directive ? `"use esm";\n${SWITCH_APP}` : SWITCH_APP,
  },
];

/** The base's attachment support as `executor` answers it, over the roster `compile` derives. */
async function supportAt(
  sources: Sources,
  seq: number,
  executor: Executor,
): Promise<{ readonly roster: AuthoredSiteRoster; readonly support: AttachmentSupportV1 }> {
  const { roster, tables } = await compile(sources, seq);
  if (executor === "esm") return { roster, support: attachmentSupportFromTablesV1(tables) };
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const ownRoster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    head(seq, JSON.stringify(sources)),
  );
  expect(ownRoster.rosterId).toBe(roster.rosterId);
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      attachmentHooks: true,
    },
    ssr: false,
    entry: `${SWITCH_MAIN}#App`,
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: ownRoster } as never,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  return { roster, support: interpretedAttachmentSupportV1(prepared.units) };
}

/**
 * Derive `operations` at a base run by `from`, then requalify them on the next base, where the
 * module runs on the other executor: through its directive (`directive`, the source changes) or the
 * project's `execution.defaultExecutor` (the source stays).
 */
async function switchExecutor(
  from: Executor,
  directive: boolean,
  operations: (roster: AuthoredSiteRoster) => AttachmentDeclaredOperationV1[],
) {
  const to: Executor = from === "esm" ? "interpreter" : "esm";
  const previousSources = switchSources(from, directive);
  const nextSources = switchSources(to, directive);
  const { correspondence } = await correspond(previousSources, nextSources);
  const previous = await supportAt(previousSources, 0, from);
  const next = await supportAt(nextSources, 1, to);
  const derived = deriveAttachmentContractV1({
    modules: [{ path: SWITCH_ENTRY, source: SWITCH_PROGRAM }],
    operations: operations(previous.roster),
    support: previous.support,
  });
  if (derived.kind !== "derived") throw new Error(JSON.stringify(derived));
  const result = requalifyAttachmentEntryV1({
    programId: "row-delete",
    operations: derived.operations,
    support: next.support,
    correspondence,
    previousBindings: derived.bindings,
  });
  return { derived, result, next };
}

const operation = (
  operationId: string,
  anchor: AuthoredSiteRef,
  exportName = "Note",
  kind: "insert-before" | "insert-after" = "insert-after",
): AttachmentDeclaredOperationV1 => ({
  kind,
  operationId,
  priority: 0,
  anchor,
  entry: { modulePath: SWITCH_ENTRY, exportName },
});

/** Operations both executors support: a static-sibling insert and a plain handler replacement. */
const shared = (roster: AuthoredSiteRoster): AttachmentDeclaredOperationV1[] => [
  operation("note", elementRef(roster, "h1")),
  {
    kind: "replace-handler",
    operationId: "edit",
    priority: 0,
    anchor: elementRef(roster, "button"),
    event: "onClick",
    entry: { modulePath: SWITCH_ENTRY, exportName: "edit" },
  },
];

describe("attachment requalification across an executor switch", () => {
  for (const from of ["esm", "interpreter"] as const) {
    for (const directive of [true, false]) {
      it(`requalify a program both executors express from ${from} (${directive ? "directive" : "default executor"})`, async () => {
        const { derived, result, next } = await switchExecutor(from, directive, shared);
        if (result.kind !== "requalified") throw new Error(JSON.stringify(result));
        // The same contract at the rebased anchors: kinds and binder positions compare equal.
        expect(result.host).toEqual(appHost(next.roster));
        expect(result.operations.map((op) => op.anchor)).toEqual([
          elementRef(next.roster, "h1"),
          elementRef(next.roster, "button"),
        ]);
        const shape = (ops: readonly AttachmentOperationV1[]) =>
          ops.map((op) => ({
            ...op,
            anchor: undefined,
            dependencies: op.dependencies.map((row) => [row.binding.name, row.kind, row.uses]),
          }));
        expect(shape(result.operations)).toEqual(shape(derived.operations));
        expect(result.bindings.map((row) => [row.name, row.position])).toEqual(
          derived.bindings.map((row) => [row.name, row.position]),
        );
        expect(result.bindings.map((row) => row.name)).toEqual(
          expect.arrayContaining(["editing", "select", "setEditing"]),
        );
      }, 120_000);
    }
  }

  it("suspend operations only the interpreter supports when the module switches to ESM", async () => {
    const cases: readonly [
      string,
      (roster: AuthoredSiteRoster) => AttachmentDeclaredOperationV1[],
      readonly (readonly string[])[],
    ][] = [
      // An anchor inside a loop, and inside an arbitrary callback.
      [
        "loop",
        (roster) => [operation("loop", elementRef(roster, "kbd"))],
        [["loop", "unsupported", "no-owner-scope"]],
      ],
      [
        "callback",
        (roster) => [operation("callback", elementRef(roster, "mark"), "Note", "insert-before")],
        [["callback", "unsupported", "no-owner-scope"]],
      ],
      // A block-scoped binding: its anchor refuses, and the binding is missing at the program's
      // other anchor, where ESM reads its host scope.
      [
        "block",
        (roster) => [
          operation("block", elementRef(roster, "dfn"), "Mode"),
          operation("note", elementRef(roster, "h1")),
        ],
        [
          ["block", "unsupported", "no-owner-scope"],
          ["mode", "missing"],
        ],
      ],
      [
        "spread",
        (roster) => [operation("spread", elementRef(roster, "aside"))],
        [["spread", "unsupported", "spread"]],
      ],
      [
        "tuple",
        (roster) => [
          {
            kind: "replace-handler",
            operationId: "tuple",
            priority: 0,
            anchor: elementRef(roster, "u"),
            event: "onClick",
            entry: { modulePath: SWITCH_ENTRY, exportName: "edit" },
          },
        ],
        [["tuple", "unsupported", "tuple-handler"]],
      ],
    ];
    for (const directive of [false, true]) {
      for (const [name, operations, expected] of cases) {
        const { result, next } = await switchExecutor("interpreter", directive, operations);
        expect(reasons(result), `${name} ${directive}`).toEqual(expected);
        // An unsupported operation names the anchor's exact site at the new base.
        if (result.kind !== "suspended") continue;
        for (const row of result.diagnostic.params.reasons) {
          if (row.subject === "anchor" && row.reason === "unsupported")
            expect(next.support.anchor(row.next)).toMatchObject({ ref: row.next });
        }
      }
    }
  }, 240_000);

  it("suspend operations only ESM supports when the module switches to the interpreter", async () => {
    for (const directive of [true, false]) {
      const inShow = await switchExecutor("esm", directive, (roster) => [
        operation("show", elementRef(roster, "s")),
      ]);
      expect(reasons(inShow.result)).toEqual([["show", "unsupported", "control-flow-host"]]);
      const folded = await switchExecutor("esm", directive, (roster) => [
        operation("folded", elementRef(roster, "a")),
      ]);
      expect(reasons(folded.result)).toEqual([["folded", "unsupported", "confident-sibling"]]);
    }
  }, 240_000);
});

/** `operations` derived on an interpreted base of `SWITCH_APP`, requalified after `edit`. */
async function requalifyInterpreted(
  edit: (source: string) => string,
  operations: (roster: AuthoredSiteRoster) => AttachmentDeclaredOperationV1[],
  base: (source: string) => string = (source) => source,
) {
  const previousSources: Sources = [{ path: SWITCH_MAIN, source: base(SWITCH_APP) }];
  const nextSources: Sources = [{ path: SWITCH_MAIN, source: edit(base(SWITCH_APP)) }];
  const { correspondence } = await correspond(previousSources, nextSources);
  const previous = await supportAt(previousSources, 0, "interpreter");
  const next = await supportAt(nextSources, 1, "interpreter");
  const derived = deriveAttachmentContractV1({
    modules: [{ path: SWITCH_ENTRY, source: SWITCH_PROGRAM }],
    operations: operations(previous.roster),
    support: previous.support,
  });
  if (derived.kind !== "derived") throw new Error(JSON.stringify(derived));
  const result = requalifyAttachmentEntryV1({
    programId: "row-delete",
    operations: derived.operations,
    support: next.support,
    correspondence,
    previousBindings: derived.bindings,
  });
  return { derived, result, next };
}

describe("attachment requalification of a block-scoped binding on an interpreted base", () => {
  const inBlock = (roster: AuthoredSiteRoster) => [
    operation("block", elementRef(roster, "dfn"), "Mode"),
  ];

  it("requalify across an unrelated edit, the binding rebased to its unchanged declaring row", async () => {
    const { derived, result, next } = await requalifyInterpreted(
      (source) => source.replace("<h1>Title</h1>", "<h1>Heading</h1>"),
      inBlock,
    );
    if (result.kind !== "requalified") throw new Error(JSON.stringify(result));
    const mode = result.operations[0]!.dependencies.find((row) => row.binding.name === "mode")!;
    expect(mode.binding.site).toEqual(
      next.support.scope(elementRef(next.roster, "dfn"))!.find((row) => row.name === "mode")!.site,
    );
    expect(result.bindings).toEqual(
      derived.bindings.map((row) => ({ ...row, site: mode.binding.site })),
    );
  }, 120_000);

  it("suspend when an edit inside the block removes the binding", async () => {
    const { result } = await requalifyInterpreted(
      (source) =>
        source
          .replace("    const mode = props.items.length;\n", "")
          .replace("<li>{mode}</li>", "<li>{props.items.length}</li>"),
      inBlock,
    );
    expect(reasons(result)).toEqual([["mode", "removed"]]);
  }, 120_000);

  it("requalify when a statement inserted before the block moves its declaring row", async () => {
    // The row pairs by its content within `App`, wherever it now stands.
    const { result } = await requalifyInterpreted(
      (source) => source.replace("  const LABEL", "  const extra = 1;\n  const LABEL"),
      inBlock,
    );
    expect(result.kind).toBe("requalified");
  }, 120_000);

  /** A second block whose `const mode` row has the same content as the first's. */
  const TWIN =
    "  if (props.rest) {\n    const mode = props.items.length;\n    return <ol><li>{mode}</li></ol>;\n  }\n";
  const FIRST =
    "  if (props.on) {\n    const mode = props.items.length;\n    return <ul><li>{mode}</li><dfn>c</dfn></ul>;\n  }\n";

  it("suspend when a second block repeats the declaring row's content", async () => {
    // Two rows hold the key on the next side, so neither pairs: the binding is `removed`.
    const { result } = await requalifyInterpreted(
      (source) => source.replace(FIRST, TWIN + FIRST),
      inBlock,
    );
    expect(reasons(result)).toEqual([["mode", "removed"]]);
  }, 120_000);

  it("never derive a dependency on one of two equal declaring rows, so no swap of them can carry it", async () => {
    // Content-identical statements in one declaration have no site (`site: null`), so the binding
    // is unaddressable on the base and the rows' unpaired swap never reaches requalification.
    await expect(
      requalifyInterpreted(
        (source) => source.replace(FIRST + TWIN, TWIN + FIRST),
        inBlock,
        (source) => source.replace(FIRST, FIRST + TWIN),
      ),
    ).rejects.toThrow(
      /"KST_ATTACHMENT_SCOPE_BINDING_INVALID".*"reason":"unaddressable".*"name":"mode"/u,
    );
  }, 120_000);
});

/** The `App` component body host: its declaration row. */
function appHost(roster: AuthoredSiteRoster): AuthoredSiteRef {
  return roster.rows.find(
    (row) =>
      row.kind === "declaration" &&
      row.declarations.some((ref) => ref.scope === "module" && ref.localName === "App"),
  )!.ref;
}
