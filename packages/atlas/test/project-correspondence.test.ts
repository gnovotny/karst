import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";
import {
  acceptedProjectCorrespondence,
  decodeAcceptedProjectCorrespondence,
  deriveDirectProjectCorrespondenceV3,
  encodeAcceptedProjectCorrespondence,
  decodeProjectCorrespondencePartV1,
  encodeProjectCorrespondencePartV1,
  projectCorrespondenceTreeV1,
  readProjectCorrespondenceRowsV1,
  validateAcceptedProjectCorrespondence,
  type DirectProjectCorrespondenceV3,
} from "../src/accepted-project-correspondence";
import { partTreeNodeBytesV1, partTreeObjectsV1, type PartTreeV1 } from "../src/part-tree";
import {
  authoredSiteRoster,
  encodeAuthoredSiteRoster,
  decodeAuthoredSiteRoster,
  decodeSourceAuthoredSiteRosterV1,
  encodeAuthoredSiteRosterIndexV1,
  authoredSiteRosterTreeV1,
  validateAuthoredSiteRoster,
  type AuthoredNfPathStep,
  type AuthoredElementAttributes,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
} from "../src/authored-site-roster";
import {
  compareAuthoredDeclarationRefs,
  encodeAuthoredDeclarationRef,
  type AuthoredDeclarationRef,
} from "../src/project-correspondence";
const canonical = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

const APP = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "App",
} as const satisfies AuthoredDeclarationRef);

const step = (
  parentKind: AuthoredNfPathStep["parentKind"],
  role: AuthoredNfPathStep["role"],
  index: number,
): AuthoredNfPathStep => ({ parentKind, role, index });

function roster(seq: number, digit: string): AuthoredSiteRoster {
  const declarationRef: AuthoredSiteRef = {
    container: { kind: "module", modulePath: "src/app.tsx" },
    siteId: "s0",
  };
  const rows: AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      ref: declarationRef,
      sourceParent: null,
      occurrencePath: [step("Module", "statement", 0)],
      contentId: canonical("b3:", digit),
      span: { start: 0, end: 100 },
      nfKind: "ComponentDecl",
      declarations: [APP],
    },
    {
      kind: "statement",
      ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s1" },
      sourceParent: null,
      occurrencePath: [step("Module", "statement", 1)],
      contentId: canonical("b3:", digit),
      span: { start: 101, end: 110 },
      nfKind: "ExprStmt",
    },
    {
      kind: "element",
      ref: { container: { kind: "declaration", declaration: APP }, siteId: "s0" },
      sourceParent: declarationRef,
      occurrencePath: [
        step("Module", "statement", 0),
        step("ComponentDecl", "body", 0),
        step("Block", "statement", 0),
        step("Return", "value", 0),
      ],
      contentId: canonical("b3:", digit),
      span: { start: 20, end: 30 },
      head: { kind: "intrinsic", tag: "div" },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: [
        step("ComponentDecl", "body", 0),
        step("Block", "statement", 0),
        step("Return", "value", 0),
      ],
    },
  ];
  return authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq,
      projectId: canonical("npr2_b3:", digit),
    },
    rows,
  });
}

function mapping(seq = 1) {
  const previous = roster(seq - 1, "1"),
    next = roster(seq, "1");
  return deriveDirectProjectCorrespondenceV3({
    previousRoster: previous,
    nextRoster: next,
    declarations: Object.freeze([
      {
        previous: APP,
        next: APP,
        identity: "equal" as const,
        evidence: "stable-identity" as const,
      },
    ]),
    declarationCandidates: [],
    retainedEvidence: [],
    carriedModulePaths: ["src/app.tsx"],
  });
}
interface Tree {
  readonly name: string;
  readonly tag: string;
  readonly children?: readonly Tree[];
  readonly attributes?: AuthoredElementAttributes;
}
const el = (name: string, tag: string, children: readonly Tree[] = []): Tree => ({
  name,
  tag,
  children,
});
const appOf = (modulePath: string) =>
  Object.freeze({
    scope: "module",
    modulePath,
    localName: "App",
  } as const satisfies AuthoredDeclarationRef);
const COMPONENT_ROOT = [
  step("ComponentDecl", "body", 0),
  step("Block", "statement", 0),
  step("Return", "value", 0),
];

/** One `App` component per module returning a fragment of `trees`; names map to element refs. */
function elementRoster(seq: number, modules: Readonly<Record<string, readonly Tree[]>>) {
  const rows: AuthoredSiteRosterRow[] = [];
  const names = new Map<string, AuthoredSiteRef>();
  for (const [modulePath, trees] of Object.entries(modules)) {
    const declaration: AuthoredSiteRef = {
      container: { kind: "module", modulePath },
      siteId: "s0",
    };
    rows.push({
      kind: "declaration",
      ref: declaration,
      sourceParent: null,
      occurrencePath: [step("Module", "statement", 0)],
      contentId: canonical("b3:", "1"),
      span: { start: 0, end: 1_000 },
      nfKind: "ComponentDecl",
      declarations: [appOf(modulePath)],
    });
    let ordinal = 0;
    const visit = (
      tree: Tree,
      at: readonly AuthoredNfPathStep[],
      parent: AuthoredSiteRef | null,
    ): void => {
      const ref: AuthoredSiteRef = {
        container: { kind: "declaration", declaration: appOf(modulePath) },
        siteId: `s${ordinal}`,
      };
      names.set(`${modulePath}:${tree.name}`, ref);
      rows.push({
        kind: "element",
        ref,
        sourceParent: parent ?? declaration,
        occurrencePath: at,
        contentId: canonical("b3:", String((ordinal % 8) + 1)),
        span: { start: ordinal * 10 + 1, end: ordinal * 10 + 9 },
        head: parent === null ? { kind: "fragment" } : { kind: "intrinsic", tag: tree.tag },
        syntacticParent: parent,
        attributes: tree.attributes ?? { literal: [], nonLiteral: false },
        childPath: parent === null ? COMPONENT_ROOT : [at[at.length - 1]!],
      });
      ordinal += 1;
      tree.children?.forEach((child, index) =>
        visit(
          child,
          [...at, step(parent === null ? "Fragment" : "Element", "content", index)],
          ref,
        ),
      );
    };
    visit(el("root", "", trees), [step("Module", "statement", 0), ...COMPONENT_ROOT], null);
  }
  const roster = authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq,
      projectId: canonical("npr2_b3:", String(seq % 10)),
    },
    rows,
  });
  return { roster, names };
}
const sameApps = (paths: readonly string[]) =>
  paths.map((path) => ({
    previous: appOf(path),
    next: appOf(path),
    identity: "equal" as const,
    evidence: "stable-identity" as const,
  }));

/** The node bytes of an in-memory part tree, by id. */
function treeNodes(tree: PartTreeV1<object>): ReadonlyMap<string, Uint8Array> {
  return new Map(
    partTreeObjectsV1(tree).nodes.map((node) => [node.id, partTreeNodeBytesV1(node)] as const),
  );
}
/** The index as history stores it: its bytes and its part tree's nodes. */
function decodeStored(correspondence: DirectProjectCorrespondenceV3) {
  const nodes = treeNodes(projectCorrespondenceTreeV1(correspondence));
  return decodeAcceptedProjectCorrespondence(
    encodeAcceptedProjectCorrespondence(correspondence),
    (id) => nodes.get(id),
  );
}
/** Rows read back the way restart rebasing reads them: decoded index, then each part by id. */
function readStored(correspondence: DirectProjectCorrespondenceV3) {
  const index = validateAcceptedProjectCorrespondence(decodeStored(correspondence));
  expect(index.correspondenceId).toBe(correspondence.correspondenceId);
  const bodies = new Map(
    correspondence.parts.map((part) => [part.partId, encodeProjectCorrespondencePartV1(part)]),
  );
  return readProjectCorrespondenceRowsV1(index, (id) => bodies.get(id));
}
const reduced = (row: DirectProjectCorrespondenceV3["authoredSites"][number]) =>
  row.kind === "add"
    ? { kind: row.kind, next: row.next }
    : row.kind === "remove"
      ? { kind: row.kind, previous: row.previous }
      : {
          kind: row.kind,
          previous: row.previous,
          next: row.next,
          evidence: { kind: row.evidence.kind },
        };
const sortRows = (rows: readonly object[]) => rows.map((row) => JSON.stringify(row)).sort();
function pairsByName(
  rows: ReturnType<typeof readStored>,
  previous: ReadonlyMap<string, AuthoredSiteRef>,
  next: ReadonlyMap<string, AuthoredSiteRef>,
) {
  const key = (ref: AuthoredSiteRef) => JSON.stringify(ref);
  const nextName = new Map([...next].map(([name, ref]) => [key(ref), name]));
  return Object.fromEntries(
    [...previous].map(([name, ref]) => {
      const row = rows.find(
        (candidate) => "previous" in candidate && key(candidate.previous) === key(ref),
      );
      return [name, row?.kind === "preserve" ? nextName.get(key(row.next)) : row?.kind];
    }),
  );
}

describe("per-module accepted correspondence", () => {
  test("stores only the index and reduced rows; live rows retain their identity", async () => {
    const { correspondence } = await mapping();
    const index = decodeStored(correspondence);
    expect(index.correspondenceId).toBe(correspondence.correspondenceId);
    expect(index).not.toHaveProperty("authoredSites");
    expect(index).not.toHaveProperty("declarations");
    const bodies = new Map(
      correspondence.parts.map((part) => [part.partId, encodeProjectCorrespondencePartV1(part)]),
    );
    expect(readProjectCorrespondenceRowsV1(index, (id) => bodies.get(id))).toEqual(
      correspondence.parts.flatMap((part) => part.rows),
    );
    expect(Object.isFrozen(correspondence.authoredSites)).toBe(true);
  });
  test("a row whose endpoints are equal stores its reference once and decodes to the same row", async () => {
    const { correspondence } = await mapping();
    const part = correspondence.parts.find((candidate) =>
      candidate.rows.some((row) => row.kind === "preserve"),
    )!;
    const bytes = encodeProjectCorrespondencePartV1(part);
    const stored = JSON.parse(new TextDecoder().decode(bytes)) as [
      string,
      string,
      string,
      object[],
    ];
    const preserves = stored[3].filter((row) => (row as { kind: string }).kind === "preserve");
    expect(preserves.length).toBeGreaterThan(0);
    for (const row of preserves) expect(row).not.toHaveProperty("next");
    const decoded = decodeProjectCorrespondencePartV1(bytes);
    expect(decoded.partId).toBe(part.partId);
    expect(decoded.rows).toEqual(part.rows);
    // Spelling the equal endpoint out is another encoding of the same part: it is refused.
    const spelled = [
      ...stored.slice(0, 3),
      stored[3].map((row) => {
        const { kind, previous, evidence } = row as Record<string, unknown>;
        return kind === "preserve" ? { kind, previous, next: previous, evidence } : row;
      }),
    ];
    expect(() =>
      decodeProjectCorrespondencePartV1(new TextEncoder().encode(JSON.stringify(spelled))),
    ).toThrow("noncanonical");
  });
  test("equal rows reuse the prior module part but distinct endpoints have distinct index ids", async () => {
    const first = (await mapping(1)).correspondence;
    const second = (await mapping(2)).correspondence;
    expect(second.parts[0]).toBe(first.parts[0]);
    expect(second.correspondenceId).not.toBe(first.correspondenceId);
    // Same roster ids and rows; only the endpoint heads differ.
    const at = (seq: number) =>
      acceptedProjectCorrespondence({
        fromHead: { ...first.fromHead, seq },
        toHead: { ...first.toHead, seq: seq + 1 },
        previousRosterId: first.previousRosterId,
        nextRosterId: first.nextRosterId,
        declarations: first.declarations,
        authoredSites: first.authoredSites,
      });
    const [left, right] = [at(10), at(20)];
    expect(right.entries).toEqual(left.entries);
    expect(right.correspondenceId).not.toBe(left.correspondenceId);
  });
  test("holds a declaration move in the previous module and an addition in the next module", () => {
    const old: AuthoredSiteRef = {
      container: { kind: "declaration", declaration: APP },
      siteId: "s0",
    };
    const moved: AuthoredSiteRef = {
      container: { kind: "declaration", declaration: { ...APP, modulePath: "src/moved.tsx" } },
      siteId: "s0",
    };
    const result = acceptedProjectCorrespondence({
      fromHead: roster(0, "1").head,
      toHead: roster(1, "2").head,
      previousRosterId: roster(0, "1").rosterId,
      nextRosterId: roster(1, "2").rosterId,
      declarations: [],
      authoredSites: [
        { kind: "preserve", previous: old, next: moved, evidence: { kind: "carried" } },
        { kind: "add", next: { ...moved, siteId: "s1" } },
      ],
    });
    expect(result.entries.map(({ side, path }) => ({ side, path }))).toEqual([
      { side: "next", path: "src/moved.tsx" },
      { side: "previous", path: "src/app.tsx" },
    ]);
    expect(result.parts[1]!.rows[0]).toMatchObject({ previous: old, next: moved });
  });
  test("module deletion retains its removals in the previous module part", () => {
    const previous = roster(0, "1"),
      next = authoredSiteRoster({ revision: 1, head: roster(1, "2").head, rows: [] });
    const result = acceptedProjectCorrespondence({
      fromHead: previous.head,
      toHead: next.head,
      previousRosterId: previous.rosterId,
      nextRosterId: next.rosterId,
      declarations: [],
      authoredSites: previous.rows.map((row) => ({ kind: "remove", previous: row.ref })),
    });
    expect(result.entries).toEqual([
      expect.objectContaining({ side: "previous", path: "src/app.tsx" }),
    ]);
    expect(result.parts[0]!.rows.every((row) => row.kind === "remove")).toBe(true);
  });
  test("missing or corrupt parts refuse with KST_HISTORY_INTEGRITY_FAILED", async () => {
    const { correspondence } = await mapping();
    expect(() => readProjectCorrespondenceRowsV1(correspondence, () => undefined)).toThrowError(
      expect.objectContaining({
        code: "KST_HISTORY_INTEGRITY_FAILED",
        reason: "missing-correspondence-part",
      }),
    );
    expect(() =>
      readProjectCorrespondenceRowsV1(correspondence, () => new Uint8Array()),
    ).toThrowError(expect.objectContaining({ code: "KST_HISTORY_INTEGRITY_FAILED" }));
  });
  test("fresh and retained roster rows produce the same mapping", async () => {
    const previousRoster = roster(0, "1"),
      nextRoster = roster(1, "2");
    const input = {
      previousRoster,
      nextRoster,
      declarations: [
        {
          previous: APP,
          next: APP,
          identity: "equal" as const,
          evidence: "stable-identity" as const,
        },
      ],
      declarationCandidates: [],
      retainedEvidence: [],
      carriedModulePaths: [],
    };
    const fresh = await deriveDirectProjectCorrespondenceV3(input);
    const retained = await deriveDirectProjectCorrespondenceV3({
      ...input,
      // A decoded roster is known by identity, so validation narrows it to a project roster.
      previousRoster: validateAuthoredSiteRoster(
        decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(previousRoster)),
      ),
      nextRoster: validateAuthoredSiteRoster(
        decodeAuthoredSiteRoster(encodeAuthoredSiteRoster(nextRoster)),
      ),
    });
    expect(retained).toEqual(fresh);
  });
  test("sibling tie resolution survives the stored index and module parts", async () => {
    // Two equal-head sections swap children; only descendant topology tells them apart, so the
    // positional pairing (old section-a -> new s1) would be the swapped answer.
    const previous = elementRoster(0, {
      "src/app.tsx": [
        el("section-a", "section", [el("span", "span")]),
        el("section-b", "section", [el("button", "button")]),
      ],
    });
    const next = elementRoster(1, {
      "src/app.tsx": [
        el("section-b", "section", [el("button", "button")]),
        el("section-a", "section", [el("span", "span")]),
      ],
    });
    const { correspondence } = await deriveDirectProjectCorrespondenceV3({
      previousRoster: previous.roster,
      nextRoster: next.roster,
      declarations: sameApps(["src/app.tsx"]),
      declarationCandidates: [],
      retainedEvidence: [],
      carriedModulePaths: [],
    });
    const decoded = readStored(correspondence);
    // Durable rows keep endpoints and evidence kind; rung and declaration pairs are edit-local.
    expect(sortRows(decoded)).toEqual(sortRows(correspondence.authoredSites.map(reduced)));
    const tied = correspondence.authoredSites.filter(
      (row) =>
        row.kind === "preserve" &&
        row.evidence.kind === "structural" &&
        row.evidence.rung === "tie-refinement",
    );
    expect(tied).toHaveLength(2);
    for (const row of tied) expect(decoded).toContainEqual(reduced(row));
    const pairs = pairsByName(decoded, previous.names, next.names);
    expect(pairs).toMatchObject({
      "src/app.tsx:section-a": "src/app.tsx:section-a",
      "src/app.tsx:section-b": "src/app.tsx:section-b",
      "src/app.tsx:span": "src/app.tsx:span",
      "src/app.tsx:button": "src/app.tsx:button",
    });
    expect(previous.names.get("src/app.tsx:section-a")).toEqual(
      next.names.get("src/app.tsx:section-b"),
    );
    expect(
      decoded.filter((row) => row.kind === "preserve" && row.evidence.kind === "structural"),
    ).toHaveLength(5);
  });
  test("#1269: same-tag siblings pair by literal attributes and child overlap, and read back from storage", async () => {
    const column = (name: string, digit: string, children: readonly Tree[]): Tree => ({
      ...el(name, "div", children),
      attributes: {
        literal: [{ name: "class", valueId: canonical("b3:", digit) }],
        nonLiteral: false,
      },
    });
    const derive = async (before: readonly Tree[], after: readonly Tree[]) => {
      const previous = elementRoster(0, { "src/app.tsx": before });
      const next = elementRoster(1, { "src/app.tsx": after });
      const { correspondence } = await deriveDirectProjectCorrespondenceV3({
        previousRoster: previous.roster,
        nextRoster: next.roster,
        declarations: sameApps(["src/app.tsx"]),
        declarationCandidates: [],
        retainedEvidence: [],
        carriedModulePaths: [],
      });
      const decoded = readStored(correspondence);
      expect(sortRows(decoded)).toEqual(sortRows(correspondence.authoredSites.map(reduced)));
      return {
        pairs: pairsByName(decoded, previous.names, next.names),
        rungs: correspondence.authoredSites.flatMap((row) =>
          row.kind === "preserve" && row.evidence.kind === "structural" ? [row.evidence.rung] : [],
        ),
        stored: correspondence.parts
          .map((part) => new TextDecoder().decode(encodeProjectCorrespondencePartV1(part)))
          .join(""),
      };
    };
    // Moving `moved` from one `div` to the other changes both `div`s' children.
    const byClass = await derive(
      [
        column("counters", "a", [el("moved", "button"), el("p", "p")]),
        column("empty", "b", [el("i", "i")]),
      ],
      [
        column("counters", "a", [el("p", "p")]),
        column("empty", "b", [el("i", "i"), el("moved", "button")]),
      ],
    );
    expect(byClass.pairs).toMatchObject({
      "src/app.tsx:counters": "src/app.tsx:counters",
      "src/app.tsx:empty": "src/app.tsx:empty",
      "src/app.tsx:p": "src/app.tsx:p",
      "src/app.tsx:i": "src/app.tsx:i",
      "src/app.tsx:moved": "remove",
    });
    expect(byClass.rungs).toContain("literal-attributes");

    const byOverlap = await derive(
      [
        el("left", "div", [el("a", "a"), el("b", "b"), el("moved", "button")]),
        el("right", "div", [el("i", "i")]),
      ],
      [
        el("left", "div", [el("a", "a"), el("b", "b")]),
        el("right", "div", [el("i", "i"), el("moved", "button")]),
      ],
    );
    expect(byOverlap.pairs).toMatchObject({
      "src/app.tsx:left": "src/app.tsx:left",
      "src/app.tsx:right": "src/app.tsx:right",
      "src/app.tsx:a": "src/app.tsx:a",
      "src/app.tsx:i": "src/app.tsx:i",
      "src/app.tsx:moved": "remove",
    });
    expect(byOverlap.rungs).toContain("child-overlap");
    // A stored row holds no rung, so the new rung names leave the part format as it was.
    expect(byOverlap.stored).not.toContain("child-overlap");
    expect(byClass.stored).not.toContain("literal-attributes");
  });
  test("a previous roster decoded from its stored parts maps like the fresh roster and reuses unchanged module parts", async () => {
    const a = [el("section", "section", [el("span", "span")])],
      b = [el("main", "main")];
    const r0 = elementRoster(0, { "src/a.tsx": a, "src/b.tsx": b }).roster,
      r1 = elementRoster(1, { "src/a.tsx": a, "src/b.tsx": b }).roster;
    const r2 = elementRoster(2, {
      "src/a.tsx": a,
      "src/b.tsx": [el("aside", "aside"), ...b],
    }).roster;
    const derive = (previousRoster: AuthoredSiteRoster, nextRoster: AuthoredSiteRoster) =>
      deriveDirectProjectCorrespondenceV3({
        previousRoster,
        nextRoster,
        declarations: sameApps(["src/a.tsx", "src/b.tsx"]),
        declarationCandidates: [],
        retainedEvidence: [],
        carriedModulePaths: [],
      });
    const first = (await derive(r0, r1)).correspondence;
    // Edit 1's next roster as accepted history stores it: an index plus module parts.
    const rosterIndex = encodeAuthoredSiteRosterIndexV1(r1);
    const rosterTree = authoredSiteRosterTreeV1(r1);
    const rosterParts = new Map([
      ...treeNodes(rosterTree),
      ...partTreeObjectsV1(rosterTree).parts.map((part) => [part.partId, part.bytes] as const),
    ]);
    const retained = validateAuthoredSiteRoster(
      decodeSourceAuthoredSiteRosterV1(rosterIndex, (id) => rosterParts.get(id)),
    );
    expect(retained).not.toBe(r1);
    expect(retained.rosterId).toBe(r1.rosterId);
    const fresh = (await derive(r1, r2)).correspondence;
    const second = (await derive(retained, r2)).correspondence;
    expect(second.authoredSites).toEqual(fresh.authoredSites);
    expect(second.correspondenceId).toBe(fresh.correspondenceId);
    expect(sortRows(readStored(second))).toEqual(sortRows(readStored(fresh)));
    const part = (value: DirectProjectCorrespondenceV3, side: "previous" | "next", path: string) =>
      value.parts.find((entry) => entry.side === side && entry.path === path);
    expect(part(second, "previous", "src/a.tsx")).toBe(part(first, "previous", "src/a.tsx"));
    expect(part(second, "previous", "src/b.tsx")!.partId).not.toBe(
      part(first, "previous", "src/b.tsx")!.partId,
    );
    expect(part(first, "next", "src/b.tsx")).toBeUndefined();
    expect(part(second, "next", "src/b.tsx")!.rows).toEqual([
      expect.objectContaining({ kind: "add" }),
    ]);
  });
});
describe("authored reference encoding", () => {
  test("length-prefixes declaration fields that collide under delimiter joins", () => {
    const first = { scope: "module", modulePath: "a|b", localName: "c" } as const;
    const second = { scope: "module", modulePath: "a", localName: "b|c" } as const;
    expect([first.modulePath, first.localName].join("|")).toBe(
      [second.modulePath, second.localName].join("|"),
    );
    expect(encodeAuthoredDeclarationRef(first)).not.toEqual(encodeAuthoredDeclarationRef(second));
    expect(compareAuthoredDeclarationRefs(first, second)).not.toBe(0);
  });

  test("sorts declaration refs by exact length-prefixed encoded bytes", () => {
    const shortRef = { scope: "module", modulePath: "z", localName: "x" } as const;
    const longRef = { scope: "module", modulePath: "aa", localName: "x" } as const;
    expect(compareAuthoredDeclarationRefs(shortRef, longRef)).toBeLessThan(0);
  });

  // Comparison caches the encoding of a frozen plain ref only; any other ref is encoded each time.
  test("compares a mutable ref by its current fields after a frozen one was cached", () => {
    const frozen = Object.freeze({
      scope: "module",
      modulePath: "src/b.ts",
      localName: "x",
    } as const);
    const mutable: { scope: "module"; modulePath: string; localName: string } = {
      scope: "module",
      modulePath: "src/a.ts",
      localName: "x",
    };
    expect(compareAuthoredDeclarationRefs(mutable, frozen)).toBeLessThan(0);
    mutable.modulePath = "src/c.ts";
    expect(compareAuthoredDeclarationRefs(mutable, frozen)).toBeGreaterThan(0);
    expect(compareAuthoredDeclarationRefs(frozen, frozen)).toBe(0);
    const inherited = Object.freeze(
      Object.create(
        { localName: "x" },
        {
          scope: { value: "module", enumerable: true },
          modulePath: { value: "src/b.ts", enumerable: true },
        },
      ) as AuthoredDeclarationRef,
    );
    expect(compareAuthoredDeclarationRefs(inherited, frozen)).toBe(0);
    Object.getPrototypeOf(inherited).localName = "y";
    expect(compareAuthoredDeclarationRefs(inherited, frozen)).toBeGreaterThan(0);
  });
});
