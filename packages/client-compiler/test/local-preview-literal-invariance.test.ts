// Local preview P2 (docs/specs/execution.md#previews): unit derivation, issuer
// qualification and the browser's host checks read a literal at a slot (a literal JSX attribute
// value, or an element's sole text child) only as node content. Two projects that differ in one
// such literal derive units and records equal in every field but ids, site `contentId`s and site
// spans, with the same verdicts; and the candidate nf-core's local builder (`localLiteralCandidateV1`)
// makes from the running unit and the value the save writes is the saved unit except for the site
// spans.
import { describe, expect, it } from "vitest";
import {
  encodeNfUnitV1,
  localLiteralCandidateV1,
  type NfRecordV1,
  type NfUnitV1,
  type LocalLiteralSlotV1,
  type LocalLiteralValueV1,
  type NormNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  admitNfRecordView,
  createSharedHostBindingRegistry,
  qualifyNfUnitAtIssuer,
  createNfHostUnitStore,
  qualifyNfRecordForHost,
  type PreparedNfRecord,
} from "@karst/nf-interpreter";
import { nfUnitIdOf } from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";

const PROJECT_ID = `npr2_b3:${"a".repeat(32)}` as const;
const MAIN =
  'import { Board } from "./cards";\nexport default function App() { return <main><Board /></main>; }\n';
const CARDS = `import { createSignal } from "solid-js";
const TITLE = "Cards";
export function Card(props: { n: number; label: string }) {
  return (
    <article class="card">
      <h2 title="t">Card {props.n}</h2>
      <p>body</p>
      <button disabled={false} tabIndex={7}>
        Go
      </button>
      <span>{props.label}</span>
    </article>
  );
}
export function Board() {
  const [n] = createSignal(1);
  return (
    <section>
      <h1>{TITLE}</h1>
      <Card n={n()} label="first" />
      <Card n={2} label="second" />
    </section>
  );
}
`;

/** Native data a project carries: extra modules and the transport rows its release issues. */
interface Native {
  readonly files: readonly { readonly path: string; readonly source: string }[];
  readonly transport: Readonly<Record<string, unknown>>;
}

async function prepare(
  cards: string,
  native: Native = { files: [], transport: {} },
): Promise<PreparedNfRecord> {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: MAIN },
      { path: "app/cards.tsx", source: cards },
      ...native.files,
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 0,
    projectId: PROJECT_ID,
  });
  // Runs cold preparation and issuer qualification (`qualifyNfRecordAtIssuer`); throws on a refusal.
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: "app/main.tsx#App",
    transport: {
      declarations: [],
      fileRemaps: new Map(),
      authoredSiteRoster: roster,
      ...native.transport,
    } as never,
    installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
  });
  if (prepared === undefined) throw new Error("no NF record");
  return prepared;
}

/** Every unit field except the ids a literal edit changes and the source spans. */
function literalInvariantFields(unit: NfUnitV1) {
  return {
    ...unit,
    moduleId: null,
    owned: unit.owned.map((row) => ({ ...row, nodeId: null })),
    // An element row's `attributes` name literal value ids, so they follow the edit as ids do.
    sites: unit.sites.map((row) => ({
      ...row,
      contentId: null,
      span: null,
      ...("attributes" in row ? { attributes: null } : {}),
    })),
  };
}

function recordInvariantFields(record: NfRecordV1) {
  return {
    ...record,
    units: record.units.map((row) => ({ ...row, unitId: null })),
    siteRosterId: null,
  };
}

/** The host checks a page runs on a received record, as `prepareInterpreterInstanceFromUnits`. */
function hostVerdicts(prepared: PreparedNfRecord) {
  const registry = createSharedHostBindingRegistry(
    prepared.record.hostBindings.map((binding) => ({ binding, value: {} })),
    prepared.record.callGrants,
  );
  const units = new Map(
    [...prepared.units].map(([path, unit]) => [path, { unit: unit.unit, node: unit.node }]),
  );
  const admitted = admitNfRecordView({ record: prepared.record, id: prepared.id, units });
  if (!admitted.ok) return { admitted: false };
  const host = qualifyNfRecordForHost({
    store: createNfHostUnitStore(),
    admitted: admitted.record,
    record: prepared.record,
    units,
    hostRegistry: registry,
  });
  return {
    admitted: true,
    host: host.ok ? "ok" : host.diagnostics,
    issuer: [...prepared.units.values()].map((unit) => {
      const result = qualifyNfUnitAtIssuer({ unit, profile: prepared.record.profile });
      return result.ok ? "ok" : result.diagnostics;
    }),
  };
}

/** The path of the one node of `kind` with `atoms` in `root`. */
function pathOf(root: NormNode, kind: string, atoms: readonly string[]): readonly number[] {
  const found: number[][] = [];
  const visit = (node: NormNode, path: number[]): void => {
    if (node.kind === kind && JSON.stringify(node.atoms) === JSON.stringify(atoms))
      found.push(path);
    node.children.forEach((child, at) => visit(child, [...path, at]));
  };
  visit(root, []);
  expect(found, `${kind} ${JSON.stringify(atoms)}`).toHaveLength(1);
  return found[0]!;
}

interface Slot {
  readonly label: string;
  /** The running literal node, unique in the module. */
  readonly kind: string;
  readonly atoms: readonly string[];
  readonly target: LocalLiteralSlotV1["target"];
  /** The value the save writes. */
  readonly value: LocalLiteralValueV1;
  readonly edit: (source: string) => string;
  /** Whether the edit keeps the source length: then the site spans are unchanged too. */
  readonly sameLength?: true;
}

const SLOTS: readonly Slot[] = [
  {
    label: "string attribute",
    kind: "StrLit",
    atoms: ["t"],
    target: { kind: "attribute", name: "title" },
    value: { kind: "string", text: "A longer title" },
    edit: (s) => s.replace('title="t"', 'title="A longer title"'),
  },
  {
    label: "string attribute, same length",
    kind: "StrLit",
    atoms: ["t"],
    target: { kind: "attribute", name: "title" },
    value: { kind: "string", text: "u" },
    edit: (s) => s.replace('title="t"', 'title="u"'),
    sameLength: true,
  },
  {
    label: "class attribute",
    kind: "StrLit",
    atoms: ["card"],
    target: { kind: "attribute", name: "class" },
    value: { kind: "string", text: "card bg-amber-200" },
    edit: (s) => s.replace('class="card"', 'class="card bg-amber-200"'),
  },
  {
    label: "component string prop",
    kind: "StrLit",
    atoms: ["first"],
    target: { kind: "attribute", name: "label" },
    value: { kind: "string", text: "the first" },
    edit: (s) => s.replace('label="first"', 'label="the first"'),
  },
  {
    label: "number attribute",
    kind: "NumLit",
    atoms: ["7"],
    target: { kind: "attribute", name: "tabIndex" },
    value: { kind: "number", number: 12 },
    edit: (s) => s.replace("tabIndex={7}", "tabIndex={12}"),
  },
  {
    label: "number attribute made negative (the slot becomes a Unary minus)",
    kind: "NumLit",
    atoms: ["7"],
    target: { kind: "attribute", name: "tabIndex" },
    value: { kind: "number", number: -7 },
    edit: (s) => s.replace("tabIndex={7}", "tabIndex={-7}"),
  },
  {
    label: "component number prop",
    kind: "NumLit",
    atoms: ["2"],
    target: { kind: "attribute", name: "n" },
    value: { kind: "number", number: 3 },
    edit: (s) => s.replace("n={2}", "n={3}"),
    sameLength: true,
  },
  {
    label: "boolean attribute",
    kind: "BoolLit",
    atoms: ["false"],
    target: { kind: "attribute", name: "disabled" },
    value: { kind: "boolean", boolean: true },
    edit: (s) => s.replace("disabled={false}", "disabled={true}"),
  },
  {
    label: "text",
    kind: "JsxText",
    atoms: ["body"],
    target: { kind: "text" },
    value: { kind: "text", text: "a longer body" },
    edit: (s) => s.replace("<p>body</p>", "<p>a longer body</p>"),
  },
  {
    label: "text on its own lines",
    kind: "JsxText",
    atoms: ["Go"],
    target: { kind: "text" },
    value: { kind: "text", text: "Stop" },
    edit: (s) => s.replace("        Go\n", "        Stop\n"),
  },
];

/**
 * Prepare `cards` and its edit; check the record and units differ only in the ids and spans the
 * literal changes, the verdicts are equal, and the builder's candidate is the saved unit but for
 * spans. Returns both records.
 */
async function expectLiteralInvariance(cards: string, slot: Slot, native?: Native) {
  const before = await prepare(cards, native);
  const after = await prepare(slot.edit(cards), native);

  // The record: equal but for its units' ids and the roster id.
  expect(recordInvariantFields(after.record)).toEqual(recordInvariantFields(before.record));
  // The record's roster id hashes its units' site rows (contentIds and spans).
  expect(after.record.siteRosterId).not.toBe(before.record.siteRosterId);

  // Units: the unedited module's unit is unchanged; the edited one differs in ids only.
  expect(after.units.get("app/main.tsx")!.bytes).toEqual(before.units.get("app/main.tsx")!.bytes);
  const was = before.units.get("app/cards.tsx")!;
  const now = after.units.get("app/cards.tsx")!;
  expect(literalInvariantFields(now.unit)).toEqual(literalInvariantFields(was.unit));
  expect(now.unit.moduleId).not.toBe(was.unit.moduleId);
  // The declaration that holds the slot changes its id; its owned row's `nodeId` follows.
  expect(
    now.unit.owned.filter((row, at) => row.nodeId !== was.unit.owned[at]!.nodeId),
  ).toHaveLength(1);
  const spansMoved = now.unit.sites.some(
    (row, at) => JSON.stringify(row.span) !== JSON.stringify(was.unit.sites[at]!.span),
  );
  expect(spansMoved).toBe(slot.sameLength !== true);

  // Every verdict is the same: issuer qualification per unit, view admission and host checks.
  expect(hostVerdicts(after)).toEqual(hostVerdicts(before));
  expect(hostVerdicts(after).host).toBe("ok");

  // The browser's candidate: nf-core alone rebuilds the saved unit, all but the spans.
  const built = localLiteralCandidateV1(
    { unit: was.unit, node: was.node },
    {
      target: slot.target,
      kind: slot.value.kind,
      moduleId: was.unit.moduleId,
      unitId: was.id,
      path: pathOf(was.node, slot.kind, slot.atoms),
    },
    slot.value,
  );
  if (!built.ok) throw new Error(`builder refused: ${built.reason}`);
  const candidate = built.unit;
  expect(candidate.node.id).toBe(now.node.id);
  expect(candidate.unit.moduleId).toBe(now.unit.moduleId);
  expect({
    ...candidate.unit,
    sites: candidate.unit.sites.map((row) => ({ ...row, span: null })),
  }).toEqual({ ...now.unit, sites: now.unit.sites.map((row) => ({ ...row, span: null })) });
  // Its bytes encode, and its unit id is the saved one exactly when no span moved.
  const id = nfUnitIdOf(encodeNfUnitV1(candidate.unit, candidate.node));
  expect(id === now.id).toBe(!spansMoved);
  return { before, after, was, now };
}

describe("P2: a literal at a slot is read only as node content", () => {
  it.each(SLOTS)("$label", async (slot) => {
    await expectLiteralInvariance(CARDS, slot);
  });
});

/** A string attribute slot of an `h1` in the component that also holds native data. */
const H1_TITLE: Slot = {
  label: "h1 title",
  kind: "StrLit",
  atoms: ["t"],
  target: { kind: "attribute", name: "title" },
  value: { kind: "string", text: "A longer title" },
  edit: (s) => s.replace('title="t"', 'title="A longer title"'),
};
const SERVER = {
  path: "app/server.ts",
  source:
    '"use server"; export async function load(key: string): Promise<string> { return key; } export async function save(title: string): Promise<string> { return title; }',
};

describe("P2: a literal in a component that also declares native data", () => {
  it("a query declared in the edited component: its row is unchanged and the candidate is the saved unit", async () => {
    const cards = `import { query } from "@solidjs/router";
import { load } from "./server";
export function Board() {
  const tasks = query(load, "Board");
  return (
    <section>
      <h1 title="t">{String(tasks.key)}</h1>
    </section>
  );
}
`;
    const use = {
      ownerSlot: "app/cards.tsx#Board",
      emittedName: "_$query_tasks$Board",
      publicQueryEmittedName: "tasks",
      querySiteId: "site-board",
      queryId: "query-board",
      routerKey: "Board",
      sourceCallableKey: "key:load",
      contract: { arguments: { kind: "none" }, result: { kind: "string" } },
    };
    const { before, after, was } = await expectLiteralInvariance(cards, H1_TITLE, {
      files: [SERVER],
      transport: {
        declarations: [{ def: "app/cards.tsx#Board", nativeRouterQueryUses: [use] }],
        nativeServerIdentities: {
          revision: 2,
          callables: [{ callableKey: "key:load", serverReferenceId: "sr-load" }],
          actions: [],
          queries: [
            {
              queryId: "query-board",
              queryVersion: "v1",
              sourceServerReferenceId: "sr-load",
              routerKey: "Board",
              declarationId: "site-board",
            },
          ],
          routes: [],
          optimisticMappings: [],
        },
      },
    });
    expect(was.unit.queries).toHaveLength(1);
    expect(after.record.callGrants).toEqual(before.record.callGrants);
  });

  it("an action used by the edited component: its row is unchanged and the candidate is the saved unit", async () => {
    const cards = `import { action, useAction } from "@solidjs/router";
import { save } from "./server";
const add = action(save, "add");
export function Board() {
  const run = useAction(add);
  return (
    <section>
      <h1 title="t">Board</h1>
      <button onClick={() => void run("x")}>add</button>
    </section>
  );
}
`;
    const binding = {
      callableKey: "key:save",
      actionProjectionId: "action:add",
      declarationSiteId: "decl:add",
    };
    const { before, after, was } = await expectLiteralInvariance(cards, H1_TITLE, {
      files: [SERVER],
      transport: {
        declarations: [
          {
            def: "app/cards.tsx#add",
            ownerAuthoredSlot: "app/cards.tsx#add",
            admittedServerStub: { callableKey: "key:save", emittedName: "_$save", binding },
          },
          // The source import itself is a plain operation.
          {
            def: "app/cards.tsx#Board",
            admittedServerUses: [
              {
                callableKey: "key:save",
                emittedName: "_$save_op",
                binding: { callableKey: "key:save" },
              },
            ],
          },
        ],
        fileRemaps: new Map([["app/cards.tsx", new Map([["save", "_$save_op"]])]]),
        nativeServerIdentities: {
          revision: 2,
          callables: [{ callableKey: "key:save", serverReferenceId: "sr-save" }],
          actions: [
            {
              actionProjectionId: "action:add",
              declarationSiteId: "decl:add",
              serverReferenceId: "sr-save",
            },
          ],
          queries: [],
          routes: [],
          optimisticMappings: [],
        },
      },
    });
    expect(was.unit.actions).toHaveLength(1);
    expect(after.record.callGrants).toEqual(before.record.callGrants);
  });
});
