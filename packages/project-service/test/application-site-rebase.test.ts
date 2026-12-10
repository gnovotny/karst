/**
 * Helm's selection rebase over real accepted-history links: direct certificates the preparer
 * derives from each pair of sources, retained as index and parts and walked backwards by the
 * runtime's attachment rebaser. The route's HTTP guards are in `application-projection-routes.test.ts`.
 */
import { describe, expect, test } from "vitest";
import {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  type AcceptedProjectRevisionV3,
} from "@karst/authoring";
import {
  decodeProjectCorrespondencePartV1,
  encodeProjectCorrespondencePartV1,
  projectCorrespondenceIndexOfV1,
  type AuthoredSiteAddress,
  type AuthoredSiteRoster,
} from "@karst/atlas";
import {
  deriveAuthoredSiteCorrespondence,
  rebindAuthoredSiteCorrespondenceEvidence,
} from "../../atlas/src/authored-site-correspondence";
import { carryAttachmentContractV1 } from "../src/attachment-qualification.js";
import { deriveColdSemanticProject } from "../../authoring/src/project-derive";
import { acceptedSourceAuthorImportableMembership } from "../../authoring/src/accepted-source-membership.js";
import {
  declarationCorrespondenceEvidenceV1,
  prepareDirectAuthoredSiteCorrespondenceV2,
} from "../../authoring/src/project-revision-preparer";
import {
  createAttachmentSiteRebaserV1,
  type AttachmentCorrespondenceHistoryV1,
} from "../src/attachment-correspondence.js";
import {
  rebaseApplicationSitesV1,
  type ApplicationSiteRebaseRequestV1,
} from "../src/application-site-rebase.js";
import { NO_CATALOG_RECORDS_V1, forEachChild, type NormNode } from "@karst/nf-core";
import {
  applyNfOperationsV1,
  type NfElementTargetV1,
  type NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import { normalizeProjectSourcesForDerive } from "@karst/authoring/program-admission";
import { savedKeptNodesV1 } from "../../authoring/src/project-revision-preparer";
import type { ProjectKeptNodesV1 } from "../../authoring/src/project-template-fill";

type Sources = readonly { readonly path: string; readonly source: string }[];
const rows = (body: string): Sources => [
  { path: "app/rows.tsx", source: `export default function Rows() { return ${body}; }\n` },
];
const hex = (digit: string) => digit.repeat(32);
const options = {
  catalogRecords: NO_CATALOG_RECORDS_V1,
  authorImportableMembership: acceptedSourceAuthorImportableMembership(),
};
const headAt = (seq: number) =>
  Object.freeze({
    sessionId: "selection-rebase",
    walEpoch: "ve7",
    seq,
    projectId: `npr2_b3:${hex((seq + 1).toString())}`,
  });

/**
 * The direct certificate from `previous` to `next`, as the preparer derives it for an accepted
 * save: its own declaration pairing and carried modules.
 */
async function certificate(
  previous: Sources,
  next: Sources,
  seq: number,
  kept?: readonly ProjectKeptNodesV1[],
) {
  const before = await deriveColdSemanticProject(previous, options);
  const after = await deriveColdSemanticProject(next, options);
  const heads = {
    previous: before,
    next: after,
    previousHead: headAt(seq - 1),
    nextHead: headAt(seq),
  };
  const { rows: declarations, candidates } = declarationCorrespondenceEvidenceV1(heads);
  // As the preparer keeps them: a module the batch observed as `previous` and saved as `next`.
  const nfId = (project: typeof before) => (path: string) =>
    project.files.find((file) => file.path === path)?.module.nf.id;
  const keptNodes = savedKeptNodesV1(kept, nfId(before), nfId(after));
  return prepareDirectAuthoredSiteCorrespondenceV2({
    ...heads,
    ...(keptNodes === undefined ? {} : { keptNodes }),
    // As the preparer computes them: the modules whose source bytes are unchanged.
    carriedModulePaths: previous
      .filter((file) => next.some((row) => row.path === file.path && row.source === file.source))
      .map((file) => file.path)
      .sort(),
    declarations,
    declarationCandidates: candidates,
  });
}

function record(
  seq: number,
  rosterId: string,
  correspondenceId?: string,
): AcceptedProjectRevisionV3 {
  const head = headAt(seq);
  const occurrence = {
    head,
    sourceManifestId: `sm1_b3:${hex("8")}`,
    projectAssetManifestId: `pam1_b3:${hex("9")}`,
    normalizedProjectRevisionId: head.projectId,
  };
  const acceptedRevisionId = acceptedProjectRevisionIdV2(occurrence as never);
  return acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration: {
      defaultExecutor: { client: "esm", server: "esm" },
      interpreterProfile: "relaxed",
      ssr: false,
      candidateDiscoveryMode: "tailwind-scanner",
    },
    acceptedRevisionId,
    ...occurrence,
    derivedManifestId: `dm2_b3:${hex("a")}`,
    derivationAuthority: { kind: "derivation-context", derivationContextId: `dc1_b3:${hex("b")}` },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: `prep3_b3:${hex("c")}`,
      assessment: { kind: "admission-assessment", admissionAssessmentId: `aa2_b3:${hex("d")}` },
    }),
    authoredSites: {
      rosterId,
      lineageWitnessIds: [],
      ...(correspondenceId === undefined ? {} : { correspondenceId }),
    },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  } as never);
}

/** A node handle to the `index`th element with tag `tag` in the batch's module, in source order. */
type Pick = (tag: string, index?: number) => NfElementTargetV1;
/** The `index`th NF node of `kind` (an expression, a statement) in document order. */
type PickNode = (kind: string, index?: number) => NfElementTargetV1;
/**
 * An NF operation batch over the previous version, as the agent's and Helm's edits run it: the
 * saved sources are the executor's texts, and its kept nodes reach the preparer. `observedOn`
 * runs it on other sources than the previous version (a batch prepared on another basis).
 */
interface Batch {
  readonly operations: (pick: Pick, node: PickNode) => readonly NfOperationV1[];
  readonly observedOn?: Sources;
}
type Version = Sources | Batch;

async function applyBatch(previous: Sources, batch: Batch) {
  const observed = batch.observedOn ?? previous;
  const path = observed[0]!.path;
  const norm = await normalizeProjectSourcesForDerive(observed, options);
  const find = (match: (node: NormNode) => boolean, name: string, index: number) => {
    const found: { id: string; occurrence: number[] }[] = [];
    const visit = (node: NormNode, occurrence: number[]): void => {
      if (match(node)) found.push({ id: node.id, occurrence });
      forEachChild(node, (child, at) => visit(child, [...occurrence, at]));
    };
    visit(norm.files.find((file) => file.path === path)!.nf as NormNode, []);
    const at = found[index];
    if (at === undefined) throw new Error(`no ${name} ${String(index)} in ${path}`);
    return { kind: "node" as const, path, ...at };
  };
  const pick: Pick = (tag, index = 0) =>
    find((node) => node.kind === "Element" && node.atoms[0] === tag, `<${tag}>`, index);
  const node: PickNode = (kind, index = 0) => find((nf) => nf.kind === kind, kind, index);
  const outcome = applyNfOperationsV1({
    catalogRecords: NO_CATALOG_RECORDS_V1,
    files: norm.files,
    operations: batch.operations(pick, node),
  });
  if (outcome.kind !== "applied") throw new Error(JSON.stringify(outcome));
  const changed = new Map(outcome.changed.map((row) => [row.path, row]));
  const next = observed.map((file) => {
    const row = changed.get(file.path);
    return row === undefined ? file : { path: file.path, source: row.text };
  });
  const kept = outcome.changed.flatMap((row) =>
    row.kept === undefined ? [] : [{ path: row.path, root: row.file.nf.id, kept: row.kept }],
  );
  return { next, kept };
}

/** Accepted history v0 -> v1 -> ...: real rosters and certificates, retained as stored bytes. */
async function history(versions: readonly Version[]) {
  const sources: Sources[] = [versions[0] as Sources];
  const kept: (readonly ProjectKeptNodesV1[] | undefined)[] = [undefined];
  for (const version of versions.slice(1)) {
    if ("operations" in version) {
      const applied = await applyBatch(sources.at(-1)!, version);
      sources.push(applied.next);
      kept.push(applied.kept);
    } else {
      sources.push(version);
      kept.push(undefined);
    }
  }
  const certificates = await Promise.all(
    sources
      .slice(1)
      .map((next, index) => certificate(sources[index]!, next, index + 1, kept[index + 1])),
  );
  const rosters: AuthoredSiteRoster[] = [
    certificates[0]!.previousRoster,
    ...certificates.map((cert) => cert.nextRoster),
  ];
  const records = rosters.map((roster, seq) =>
    record(seq, roster.rosterId, certificates[seq - 1]?.correspondence.correspondenceId),
  );
  const state = { held: false };
  const accepted: AttachmentCorrespondenceHistoryV1 = {
    async loadAcceptedRevision(selector: { readonly acceptedRecordId: string }) {
      if (state.held) return { kind: "held", diagnostics: [], work: {} };
      const seq = records.findIndex((row) => row.acceptedRecordId === selector.acceptedRecordId);
      if (seq < 0) return { kind: "absent", work: {} };
      const cert = certificates[seq - 1]?.correspondence;
      return {
        kind: "loaded",
        value: records[seq],
        material: {
          // History hands over the decoded index and parts it loaded.
          correspondence:
            cert === undefined
              ? undefined
              : { index: projectCorrespondenceIndexOfV1(cert), parts: cert.parts },
          sidecars: [],
        },
      };
    },
    async loadAuthoredSiteRoster(rosterId: string) {
      const value = records.find((row) => row.authoredSites.rosterId === rosterId);
      return value === undefined
        ? { kind: "absent", work: {} }
        : { kind: "loaded", value, roster: null };
    },
  } as unknown as AttachmentCorrespondenceHistoryV1;
  const ports = { history: accepted, rebase: createAttachmentSiteRebaserV1(accepted) };
  const basis = (seq: number): ApplicationSiteRebaseRequestV1["to"] =>
    ({
      kind: "project",
      snapshot: {
        revision: 3,
        accepted: {
          acceptedRevisionId: records[seq]!.acceptedRevisionId,
          acceptedRecordId: records[seq]!.acceptedRecordId,
        },
        head: records[seq]!.head,
        derivationContextId: `dc1_b3:${hex("b")}`,
      },
    }) as never;
  /** The address of the `index`th element with head `tag` (or component `tag`) at revision `seq`. */
  const address = (seq: number, tag: string, index = 0): AuthoredSiteAddress => {
    const row = rosters[seq]!.rows.filter(
      (entry) =>
        entry.kind === "element" &&
        ((entry.head.kind === "intrinsic" && entry.head.tag === tag) ||
          (entry.head.kind === "component" && entry.head.binding.localName === tag)),
    )[index];
    if (row === undefined) throw new Error(`no <${tag}> at v${String(seq)}`);
    return { rosterId: rosters[seq]!.rosterId, ref: row.ref };
  };
  const rebase = (to: number, addresses: readonly AuthoredSiteAddress[]) =>
    rebaseApplicationSitesV1(ports, { to: basis(to), addresses });
  return {
    rosters,
    records,
    state,
    address,
    rebase,
    attachments: ports.rebase,
    certificates,
    sources,
  };
}

/**
 * Where each `tag` element of v0 lands at v1, by source-order index: its index for `preserve`,
 * else the outcome. Every preserved row must answer the expected element, so a wrong pair fails
 * as surely as a lost one.
 */
async function landings(versions: readonly Version[], tag: string) {
  const h = await history(versions);
  const named = (seq: number) =>
    h.rosters[seq]!.rows.filter(
      (row) =>
        row.kind === "element" &&
        ((row.head.kind === "intrinsic" && row.head.tag === tag) ||
          (row.head.kind === "component" && row.head.binding.localName === tag)),
    );
  const after = named(1).map((row) => JSON.stringify(row.ref));
  const rebased = await h.rebase(
    1,
    named(0).map((row) => ({ rosterId: h.rosters[0]!.rosterId, ref: row.ref })),
  );
  return rebased.map((row) =>
    row.outcome === "preserve" ? after.indexOf(JSON.stringify(row.next.ref)) : row.outcome,
  );
}
const setText =
  (tag: string, index: number, value: string): Batch["operations"] =>
  (pick) => [
    { kind: "jsx.content.set", target: pick(tag, index), content: { kind: "text", text: value } },
  ];

describe("selection rebase over accepted history", () => {
  test("a property set keeps the address; an insert before it in its container renumbers it and the address follows", async () => {
    const h = await history([
      rows(`<div><button class="a">Edit</button></div>`),
      rows(`<div><button class="b">Edit</button></div>`),
      rows(`<div><h1>Rows</h1><button class="b">Edit</button></div>`),
    ]);
    const button = h.address(0, "button");
    expect(await h.rebase(1, [button])).toEqual([
      { address: button, outcome: "preserve", next: h.address(1, "button") },
    ]);
    expect(h.address(1, "button").ref).toEqual(button.ref);

    const renumbered = h.address(2, "button");
    expect(renumbered.ref).not.toEqual(button.ref);
    expect(await h.rebase(2, [h.address(1, "button")])).toEqual([
      { address: h.address(1, "button"), outcome: "preserve", next: renumbered },
    ]);
    // A chain across two revisions follows both links.
    expect(await h.rebase(2, [button])).toEqual([
      { address: button, outcome: "preserve", next: renumbered },
    ]);
    // The same revision is identity.
    expect(await h.rebase(2, [renumbered])).toEqual([
      { address: renumbered, outcome: "preserve", next: renumbered },
    ]);
  }, 60_000);

  test("a head change is break, also when a later link preserves it; a removal is remove; each address answers alone", async () => {
    const h = await history([
      rows(`<div><p>Hi</p><span>Edit</span></div>`),
      rows(`<div><p>Hi</p><b>Edit</b></div>`),
      rows(`<div><p>Hi</p><b class="x">Edit</b></div>`),
      rows(`<div><b class="x">Edit</b></div>`),
    ]);
    const span = h.address(0, "span"),
      p = h.address(0, "p"),
      div = h.address(0, "div");
    expect(await h.rebase(1, [span])).toEqual([{ address: span, outcome: "break" }]);
    expect(await h.rebase(2, [span, div])).toEqual([
      { address: span, outcome: "break" },
      { address: div, outcome: "preserve", next: h.address(2, "div") },
    ]);
    expect(await h.rebase(3, [h.address(2, "p"), p, h.address(2, "b")])).toEqual([
      { address: h.address(2, "p"), outcome: "remove" },
      { address: p, outcome: "remove" },
      { address: h.address(2, "b"), outcome: "preserve", next: h.address(3, "b") },
    ]);
  }, 60_000);

  test("a package-headed element in a module no edit touches keeps its address across edits elsewhere", async () => {
    const files = (other: string): Sources => [
      {
        path: "src/tasks-list.tsx",
        source: `import { Button } from "karst/catalog";\nexport function TasksList() { return <section><Button><b>Open</b></Button></section>; }\n`,
      },
      {
        path: "src/other.tsx",
        source: `export function Other() { return <div>${other}</div>; }\n`,
      },
    ];
    const h = await history([files("one"), files("two"), files("three")]);
    const button = h.address(0, "Button");
    const inside = h.address(0, "b");
    expect(await h.rebase(2, [button, inside])).toEqual([
      { address: button, outcome: "preserve", next: h.address(2, "Button") },
      { address: inside, outcome: "preserve", next: h.address(2, "b") },
    ]);
  }, 60_000);

  test("an element inside a module const in a module no edit touches keeps its address across edits elsewhere", async () => {
    const files = (other: string): Sources => [
      {
        path: "src/rows.tsx",
        source: `const views = { list: (rows: string[]) => <ul>{rows.map((row) => <li><b>{row}</b></li>)}</ul> };\nexport function Rows(props: { rows: string[] }) { return <section>{views.list(props.rows)}</section>; }\n`,
      },
      {
        path: "src/other.tsx",
        source: `export function Other() { return <div>${other}</div>; }\n`,
      },
    ];
    const h = await history([files("one"), files("two"), files("three")]);
    const list = h.address(0, "ul");
    const inside = h.address(0, "b");
    expect(await h.rebase(2, [list, inside])).toEqual([
      { address: list, outcome: "preserve", next: h.address(2, "ul") },
      { address: inside, outcome: "preserve", next: h.address(2, "b") },
    ]);
  }, 60_000);

  test("a later roster, an unknown roster or basis is disconnected; held history is unavailable", async () => {
    const h = await history([
      rows(`<div><button>Edit</button></div>`),
      rows(`<div><button class="b">Edit</button></div>`),
    ]);
    const later = h.address(1, "button");
    expect(await h.rebase(0, [later])).toEqual([
      { address: later, outcome: "disconnected", reason: "not-ancestor" },
    ]);
    const unknown = { ...later, rosterId: `b3:${"0".repeat(32)}` } as AuthoredSiteAddress;
    expect(await h.rebase(1, [unknown])).toEqual([
      { address: unknown, outcome: "disconnected", reason: "history-absent" },
    ]);
    h.state.held = true;
    expect(await h.rebase(1, [h.address(0, "button"), h.address(0, "div")])).toEqual([
      { address: h.address(0, "button"), outcome: "unavailable" },
      { address: h.address(0, "div"), outcome: "unavailable" },
    ]);
  }, 60_000);
});

describe("selection rebase across NF operation batches (BUGS #6505)", () => {
  const twoP = rows(`<div><p>A</p><p>B</p></div>`);
  test("a text set beside alike siblings keeps every sibling; the same bytes saved by hand do not", async () => {
    expect(await landings([twoP, { operations: setText("p", 0, "A!") }], "p")).toEqual([0, 1]);
    expect(await landings([twoP, { operations: setText("p", 0, "A!") }], "div")).toEqual([0]);
    // A hand edit has no kept nodes: the matcher still cannot tell the siblings apart.
    expect(await landings([twoP, rows(`<div><p>A!</p><p>B</p></div>`)], "p")).toEqual([
      "remove",
      "remove",
    ]);
  }, 60_000);

  test.each([
    [
      "three bare p, the middle edited",
      `<section><p>A</p><p>B</p><p>C</p></section>`,
      "p",
      1,
      "p",
      [0, 1, 2],
    ],
    [
      "one shared class",
      `<section><p class="x">A</p><p class="x">B</p></section>`,
      "p",
      1,
      "p",
      [0, 1],
    ],
    [
      "alike divs over p with ids",
      `<main><div style={{ padding: "1px" }}><p id="a">A</p></div><div style={{ padding: "2px" }}><p id="b">B</p></div></main>`,
      "p",
      0,
      "div",
      [0, 1],
    ],
    [
      "alike sections",
      `<main><section><h2>A</h2><p>x</p></section><section><h2>B</h2><p>y</p></section></main>`,
      "h2",
      0,
      "section",
      [0, 1],
    ],
    ["an edit beside two bare p", `<div><h1>T</h1><p>A</p><p>B</p></div>`, "h1", 0, "p", [0, 1]],
    [
      "rows of a map",
      `<ul>{[1, 2].map((n) => <li><span>a</span><span>{n}</span></li>)}</ul>`,
      "span",
      0,
      "span",
      [0, 1],
    ],
  ] as const)(
    "%s: every sibling keeps its element",
    async (_name, body, tag, index, read, expected) => {
      expect(
        await landings([rows(body), { operations: setText(tag, index, "Edited") }], read),
      ).toEqual(expected);
    },
    60_000,
  );

  test("an edit in one component keeps another component's alike elements and same-file uses", async () => {
    const page: Sources = [
      {
        path: "app/rows.tsx",
        source: `function Card() { return <b>T</b>; }\nexport function Head() { return <h1>T</h1>; }\nexport default function Rows() { return <ul><li>A</li><li>B</li><Card /><Card /></ul>; }\n`,
      },
    ];
    expect(await landings([page, { operations: setText("h1", 0, "New") }], "li")).toEqual([0, 1]);
    expect(await landings([page, { operations: setText("b", 0, "New") }], "Card")).toEqual([0, 1]);
    expect(await landings([page, { operations: setText("b", 0, "New") }], "b")).toEqual([0]);
  }, 60_000);

  test("a property set of the first of two bare p keeps both", async () => {
    const batch: Batch["operations"] = (pick) => [
      { kind: "jsx.property.set", target: pick("p", 0), name: "class", valueExpression: '"k"' },
    ];
    expect(await landings([twoP, { operations: batch }], "p")).toEqual([0, 1]);
  }, 60_000);

  test("a multi-entry batch: a text set and an insert after it", async () => {
    const batch: Batch["operations"] = (pick) => [
      { kind: "jsx.content.set", target: pick("p", 0), content: { kind: "text", text: "A!" } },
      {
        kind: "jsx.insert",
        parent: pick("div", 0),
        placement: { kind: "last" },
        source: "<p>B</p>",
      },
    ];
    expect(await landings([twoP, { operations: batch }], "p")).toEqual([0, 1]);
  }, 60_000);

  describe("never a wrong pair", () => {
    test("a move within its parent follows the moved twin, and twins are not crossed", async () => {
      const body = rows(`<div><p>A</p><b>B</b><p>A</p></div>`);
      const move: Batch["operations"] = (pick) => [
        {
          kind: "jsx.move",
          target: pick("p", 1),
          parent: pick("div", 0),
          placement: { kind: "first" },
        },
      ];
      // The second twin moves first: it lands at 0, the first twin at 1.
      expect(await landings([body, { operations: move }], "p")).toEqual([1, 0]);
      expect(await landings([body, { operations: move }], "b")).toEqual([0]);
    }, 60_000);

    test("a move to another parent breaks the moved element and keeps its alike siblings", async () => {
      const body = rows(`<main><div><p>A</p><p>A</p></div><div><p>A</p></div></main>`);
      const move: Batch["operations"] = (pick) => [
        {
          kind: "jsx.move",
          target: pick("p", 0),
          parent: pick("div", 1),
          placement: { kind: "last" },
        },
      ];
      expect(await landings([body, { operations: move }], "p")).toEqual(["break", 0, 1]);
      expect(await landings([body, { operations: move }], "div")).toEqual([0, 1]);
    }, 60_000);

    test("an insert beside twins pairs none with the new element", async () => {
      const twins = rows(`<div><p>A</p><p>A</p></div>`);
      const insert =
        (placement: "first" | "last"): Batch["operations"] =>
        (pick) => [
          {
            kind: "jsx.insert",
            parent: pick("div", 0),
            placement: { kind: placement },
            source: "<p>A</p>",
          },
        ];
      expect(await landings([twins, { operations: insert("first") }], "p")).toEqual([1, 2]);
      expect(await landings([twins, { operations: insert("last") }], "p")).toEqual([0, 1]);
    }, 60_000);

    test("a removal beside twins removes the one removed", async () => {
      const triplets = rows(`<div><p>A</p><p>A</p><p>A</p></div>`);
      const remove =
        (index: number): Batch["operations"] =>
        (pick) => [{ kind: "jsx.remove", target: pick("p", index) }];
      expect(await landings([triplets, { operations: remove(0) }], "p")).toEqual(["remove", 0, 1]);
      expect(await landings([triplets, { operations: remove(1) }], "p")).toEqual([0, "remove", 1]);
    }, 60_000);

    test("an element removed and an equal one inserted at its place are not paired", async () => {
      const body = rows(`<div><p>A</p><b>x</b></div>`);
      const replace: Batch["operations"] = (pick) => [
        { kind: "jsx.remove", target: pick("p", 0) },
        {
          kind: "jsx.insert",
          parent: pick("div", 0),
          placement: { kind: "first" },
          source: "<p>A</p>",
        },
        { kind: "jsx.content.set", target: pick("b", 0), content: { kind: "text", text: "y" } },
      ];
      expect(await landings([body, { operations: replace }], "p")).toEqual(["remove"]);
      expect(await landings([body, { operations: replace }], "b")).toEqual([0]);
    }, 60_000);

    test("an element removed and an equal one moved into its place out of a block-scoped const are not paired", async () => {
      const body: Sources = [
        {
          path: "app/rows.tsx",
          source: `export default function Rows() { const view = <i><p>A</p></i>; return <div><p>A</p><b>x</b>{view}</div>; }\n`,
        },
      ];
      const batch: Batch["operations"] = (pick) => [
        { kind: "jsx.remove", target: pick("p", 1) },
        {
          kind: "jsx.move",
          target: pick("p", 0),
          parent: pick("div"),
          placement: { kind: "first" },
        },
        // A replace beside them in the same list keeps the removal on record.
        { kind: "jsx.replace", target: pick("b"), source: `<b class="k">x</b>` },
      ];
      // The moved `p` leaves its block-scoped chain, so no pair follows it; the removed `p` is not
      // paired with it either. The same text saved by hand pairs the removed one.
      expect(await landings([body, { operations: batch }], "p")).toEqual(["remove", "remove"]);
      expect(await landings([body, { operations: batch }], "b")).toEqual([0]);
    }, 60_000);

    test("a batch that leaves a module's NF as observed reports no kept nodes for it, so a carried module has none", async () => {
      const twins = rows(`<div><p>A</p><p>A</p></div>`);
      const swap: Batch = {
        operations: (pick) => [
          {
            kind: "jsx.move",
            target: pick("p", 1),
            parent: pick("div"),
            placement: { kind: "first" },
          },
        ],
      };
      const { next, kept } = await applyBatch(twins, swap);
      expect(next).toEqual(twins);
      expect(kept).toEqual([]);
      expect((await history([twins, swap])).certificates[0]!.keptNodes).toBeUndefined();
      expect(await landings([twins, swap], "p")).toEqual([0, 1]);
    }, 60_000);

    test("a replaced parent whose children swapped pairs no child by its position", async () => {
      const body = rows(`<main><div><p>A</p><p>B</p></div></main>`);
      const swap: Batch["operations"] = (pick) => [
        { kind: "jsx.replace", target: pick("div"), source: `<div><p>B</p><p>A</p></div>` },
      ];
      // The first p's place now holds the other content: the two are not paired by place.
      expect(await landings([body, { operations: swap }], "p")).toEqual(["remove", "remove"]);
      expect(await landings([body, { operations: swap }], "div")).toEqual([0]);
    }, 60_000);

    test("twins inside a replaced expression pair by no position, as by hand", async () => {
      const body = rows(`<main>{[<p>A</p>, <p>A</p>]}<b>z</b></main>`);
      const replace: Batch["operations"] = (_pick, node) => [
        {
          kind: "expression.replace",
          target: node("ArrayLit"),
          source: `[<p>B</p>, <p>A</p>, <p>A</p>]`,
        },
      ];
      // The second twin's place now holds the first's copy: neither twin pairs by place.
      expect(await landings([body, { operations: replace }], "p")).toEqual(["remove", "remove"]);
      expect(
        await landings([body, rows(`<main>{[<p>B</p>, <p>A</p>, <p>A</p>]}<b>z</b></main>`)], "p"),
      ).toEqual(["remove", "remove"]);
      expect(await landings([body, { operations: replace }], "b")).toEqual([0]);
    }, 60_000);

    test("a batch observed on other sources than the predecessor takes no kept nodes", async () => {
      const previous = rows(`<div><p>A</p><b>x</b><p>A</p></div>`);
      const observedOn = rows(`<div><p>A</p><p>A</p><b>x</b></div>`);
      const batch = { operations: setText("b", 0, "y"), observedOn };
      const byHand = rows(`<div><p>A</p><p>A</p><b>y</b></div>`);
      // It reads as the same bytes saved by hand.
      expect(await landings([previous, batch], "p")).toEqual(
        await landings([previous, byHand], "p"),
      );
      const { kept } = await applyBatch(previous, batch);
      const nfId =
        (project: Awaited<ReturnType<typeof deriveColdSemanticProject>>) => (path: string) =>
          project.files.find((file) => file.path === path)?.module.nf.id;
      const after = nfId(await deriveColdSemanticProject(byHand, options));
      expect(kept.length).toBe(1);
      expect(
        savedKeptNodesV1(kept, nfId(await deriveColdSemanticProject(previous, options)), after),
      ).toBeUndefined();
      // On the sources it observed, the same batch keeps its nodes.
      expect(
        savedKeptNodesV1(kept, nfId(await deriveColdSemanticProject(observedOn, options)), after),
      ).toEqual(kept);
    }, 60_000);
  });

  describe("a replaced node is no node the batch removed or made: the structural rungs match it", () => {
    test("an expression.replace of a conditional keeps both branches' elements", async () => {
      const body = rows(
        `<main><div>{Math.random() > 1 ? <i>e</i> : <p>n</p>}</div><b>z</b></main>`,
      );
      const replace: Batch["operations"] = (_pick, node) => [
        {
          kind: "expression.replace",
          target: node("Cond"),
          source: `Math.random() > 1 ? <i>e</i> : <p>m</p>`,
        },
      ];
      expect(await landings([body, { operations: replace }], "i")).toEqual([0]);
      expect(await landings([body, { operations: replace }], "p")).toEqual([0]);
    }, 60_000);

    test("a jsx.replace keeps the element it replaced and every element inside it", async () => {
      const replace =
        (tag: string, source: string): Batch["operations"] =>
        (pick) => [{ kind: "jsx.replace", target: pick(tag), source }];
      const p = rows(`<div><p>A</p><b>x</b></div>`);
      expect(await landings([p, { operations: replace("p", `<p class="k">A</p>`) }], "p")).toEqual([
        0,
      ]);
      // The unchanged `h2` sits at its old place in the replacement, but its parent is no kept
      // pair: the structural rungs pair it, after its parent (a kept-position pair would break).
      const section = rows(`<main><section><h2>T</h2><input /></section></main>`);
      const container = replace("section", `<section class="k"><h2>T</h2><input /></section>`);
      for (const tag of ["section", "h2", "input"])
        expect(await landings([section, { operations: container }], tag), tag).toEqual([0]);
    }, 60_000);

    test("a replaced element gives no operation pair: replaced twins pair as by hand", async () => {
      const twins = rows(`<div><p>A</p><p>A</p></div>`);
      const replace: Batch["operations"] = (pick) => [
        { kind: "jsx.replace", target: pick("p", 0), source: `<p>B</p>` },
        { kind: "jsx.replace", target: pick("p", 1), source: `<p>C</p>` },
      ];
      // A pair from each replaced node would keep both twins at their places.
      expect(await landings([twins, rows(`<div><p>B</p><p>C</p></div>`)], "p")).toEqual([
        "remove",
        "remove",
      ]);
      expect(await landings([twins, { operations: replace }], "p")).toEqual(["remove", "remove"]);
    }, 60_000);

    test("a replace beside an insert under one parent keeps the replaced element", async () => {
      const body = rows(`<div><p>A</p><b>x</b><i>y</i></div>`);
      const batch: Batch["operations"] = (pick) => [
        { kind: "jsx.replace", target: pick("p"), source: `<p class="k">A</p>` },
        {
          kind: "jsx.insert",
          parent: pick("div"),
          placement: { kind: "last" },
          source: "<i>y</i>",
        },
      ];
      expect(await landings([body, { operations: batch }], "p")).toEqual([0]);
      expect(await landings([body, { operations: batch }], "i")).toEqual([0]);
    }, 60_000);

    test("a declaration.replace keeps the elements of the declaration it replaced", async () => {
      const page: Sources = [
        {
          path: "app/rows.tsx",
          source: `export function make() { return <section><h2>T</h2><input /></section>; }\nexport default function Rows() { return <ul><li>x</li></ul>; }\n`,
        },
      ];
      const replace: Batch["operations"] = (_pick, node) => [
        {
          kind: "declaration.replace",
          target: node("FuncDecl"),
          source: `export function make() { return <section class="k"><h2>T</h2><input /></section>; }`,
        },
      ];
      for (const tag of ["section", "h2", "input"])
        expect(await landings([page, { operations: replace }], tag), tag).toEqual([0]);
    }, 60_000);
  });

  describe("block-scoped declarations (BACKLOG #1444)", () => {
    const file = (source: string): Sources => [{ path: "app/rows.tsx", source }];
    test.each([
      [
        "a plain function's const",
        `export function make() { const cell = () => <i>A</i>; return cell; }\n`,
      ],
      [
        "a const inside an if block",
        `export default function Rows(props: { x: boolean }) { if (props.x) { const cell = () => <i>A</i>; return <p>{cell()}</p>; } return <p>n</p>; }\n`,
      ],
      [
        "a const inside a map callback block",
        `export default function Rows() { return <ul>{[1].map((n) => { const cell = <i>A</i>; return <li>{cell}</li>; })}</ul>; }\n`,
      ],
      [
        "an object's render method",
        `export function make() { const s = { render: () => <i>A</i> }; return s; }\n`,
      ],
      [
        "a module const arrow",
        `export const make = () => { const cell = <i>A</i>; return cell; };\n`,
      ],
      [
        "an event handler's const",
        `export default function Rows() { const f = () => { const x = <i>A</i>; return x; }; return <p>{f()}</p>; }\n`,
      ],
    ])(
      "%s: a text set inside keeps the element",
      async (_name, source) => {
        expect(await landings([file(source), { operations: setText("i", 0, "B") }], "i")).toEqual([
          0,
        ]);
      },
      60_000,
    );

    test("an edit elsewhere in the file keeps an element under a block-scoped const", async () => {
      const source = `export function other() { return <b>1</b>; }\nexport function make() { const cell = () => <i>A</i>; return cell; }\n`;
      expect(await landings([file(source), { operations: setText("b", 0, "2") }], "i")).toEqual([
        0,
      ]);
    }, 60_000);

    test("an attachment anchored there keeps running across an NF edit elsewhere in its file; a hand edit still suspends it", async () => {
      const source = `export function other() { return <b>1</b>; }\nexport function make() { const cell = () => <i>A</i>; return cell; }\n`;
      const carried = async (next: Version) => {
        const h = await history([file(source), next]);
        const anchor = h.address(0, "i").ref;
        return carryAttachmentContractV1(
          { rebase: h.attachments },
          {
            contract: {
              host: anchor,
              operations: [
                {
                  kind: "insert-before",
                  operationId: "badge",
                  priority: 0,
                  anchor,
                  placement: "static-sibling",
                  entry: { modulePath: "karst-programs/badge/Main.tsx", exportName: "Badge" },
                  dependencies: [],
                },
              ],
              bindings: [],
            },
            from: h.records[0]!,
            to: h.records[1]!,
          },
        );
      };
      expect(await carried({ operations: setText("b", 0, "2") })).toMatchObject({
        kind: "requalified",
      });
      expect(await carried(file(source.replace("<b>1</b>", "<b>2</b>")))).toMatchObject({
        kind: "suspended",
      });
    }, 60_000);
  });

  test("stored parts hold `operation` evidence, on pairs and on rows the batch removed or made, and decode to the same rows", async () => {
    const h = await history([
      twoP,
      {
        operations: (pick) => [
          { kind: "jsx.content.set", target: pick("p", 0), content: { kind: "text", text: "A!" } },
          { kind: "jsx.remove", target: pick("p", 1) },
          {
            kind: "jsx.insert",
            parent: pick("div"),
            placement: { kind: "last" },
            source: "<i>new</i>",
          },
        ],
      },
    ]);
    const { parts } = h.certificates[0]!.correspondence;
    const rows = parts.flatMap((part) => part.rows);
    const evidence = (kind: string) =>
      rows.filter((row) => row.kind === kind && row.evidence?.kind === "operation").length;
    expect(evidence("preserve")).toBeGreaterThan(0);
    // The removed `<p>B</p>` and the inserted `<i>` (with its text) say the batch removed or made them.
    expect(evidence("remove")).toBe(1);
    expect(evidence("add")).toBe(1);
    for (const part of parts)
      expect(decodeProjectCorrespondencePartV1(encodeProjectCorrespondencePartV1(part))).toEqual(
        part,
      );
  }, 60_000);

  test("a selection run's result is reused only for the same kept nodes, and equals a cold match (warm = cold)", async () => {
    const h = await history([twoP, { operations: setText("p", 0, "A!") }]);
    const cert = h.certificates[0]!;
    expect(cert.keptNodes).toBeDefined();
    const input = {
      previousRoster: cert.previousRoster,
      nextRoster: cert.nextRoster,
      declarations: cert.declarations,
      declarationCandidates: cert.declarationCandidates,
      carriedModulePaths: Object.freeze([]),
      evidence: Object.freeze([]),
      keptNodes: cert.keptNodes,
    };
    const prior = deriveAuthoredSiteCorrespondence(input);
    const warm = rebindAuthoredSiteCorrespondenceEvidence(prior, { ...input });
    expect(warm.rows).toBe(prior.rows);
    expect(warm).toEqual(deriveAuthoredSiteCorrespondence({ ...input }));
    // Without the kept nodes the prior result does not stand: it derives as cold does.
    const other = rebindAuthoredSiteCorrespondenceEvidence(prior, {
      ...input,
      keptNodes: undefined,
    });
    expect(other).toEqual(deriveAuthoredSiteCorrespondence({ ...input, keptNodes: undefined }));
    expect(other.rows).not.toEqual(prior.rows);
  }, 60_000);
});
