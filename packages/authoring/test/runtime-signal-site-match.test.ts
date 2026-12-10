// The signal-only matcher on deep JSX. Its content-free topology rung compares whole descendant
// shapes; a deep tree must cost linear work, not a string that re-escapes every level below it.

import { describe, expect, it } from "vitest";

import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  authoredSiteRoster,
  deriveAuthoredSiteCorrespondence,
  type AuthoredDeclarationRef,
  type AuthoredElementHead,
  type AuthoredNfPathStep,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type DeclarationCorrespondence,
} from "@karst/atlas";

import { matchRuntimeSignalSitesV1, refKey } from "../src/runtime-signal-site-match";

const canonical = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

const APP: AuthoredDeclarationRef = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "App",
});

interface Tree {
  readonly name: string;
  readonly head: AuthoredElementHead;
  readonly children?: readonly Tree[];
}

const intrinsic = (name: string, children: readonly Tree[] = []): Tree => ({
  name,
  head: { kind: "intrinsic", tag: name },
  children,
});

const step = (
  parentKind: AuthoredNfPathStep["parentKind"],
  role: AuthoredNfPathStep["role"],
  index: number,
): AuthoredNfPathStep => ({ parentKind, role, index });

const declarationPath = [step("Module", "statement", 0)] as const;
const rootPath = [
  ...declarationPath,
  step("ComponentDecl", "body", 0),
  step("Block", "statement", 0),
  step("Return", "value", 0),
] as const;

/** `App` returning a fragment of `children`, each row named for lookup. */
function makeRoster(
  seq: number,
  children: readonly Tree[],
): { readonly roster: AuthoredSiteRoster; readonly names: ReadonlyMap<string, AuthoredSiteRef> } {
  const rows: AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s0" },
      sourceParent: null,
      occurrencePath: declarationPath,
      contentId: canonical("b3:", "1"),
      span: { start: 0, end: 1_000_000 },
      nfKind: "ComponentDecl",
      declarations: [APP],
    },
  ];
  const names = new Map<string, AuthoredSiteRef>();
  let ordinal = 0;
  const visit = (
    tree: Tree,
    path: readonly AuthoredNfPathStep[],
    parent: AuthoredSiteRef | null,
  ): void => {
    const ref: AuthoredSiteRef = {
      container: { kind: "declaration", declaration: APP },
      siteId: `s${ordinal}`,
    };
    names.set(tree.name, ref);
    const current = ordinal;
    ordinal += 1;
    rows.push({
      kind: "element",
      ref,
      sourceParent: parent ?? rows[0]!.ref,
      occurrencePath: path,
      contentId: canonical("b3:", String((current % 8) + 1)),
      span: { start: current * 10 + 1, end: current * 10 + 9 },
      head: tree.head,
      syntacticParent: parent,
      attributes: { literal: [], nonLiteral: false },
      childPath: parent === null ? path.slice(declarationPath.length) : [path[path.length - 1]!],
    });
    tree.children?.forEach((child, index) =>
      visit(
        child,
        [...path, step(tree.head.kind === "fragment" ? "Fragment" : "Element", "content", index)],
        ref,
      ),
    );
  };
  visit({ name: "root", head: { kind: "fragment" }, children }, rootPath, null);
  return {
    roster: authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq,
        projectId: canonical("npr2_b3:", seq === 1 ? "a" : "b"),
      },
      rows,
    }),
    names,
  };
}

const DECLARATIONS: readonly DeclarationCorrespondence[] = [
  // A body edit: `App` breaks by the name contract, which keeps its sites continuous.
  { previous: APP, next: APP, identity: "break", evidence: "name-contract" },
];

describe("matchRuntimeSignalSitesV1 on deep JSX", () => {
  it("pairs two 60-deep reordered chains told apart only by their deepest leaf", () => {
    // Two `div` chains under one fragment, each ending in a different leaf. The equal-head rung
    // sees two `div`s on each side, so only the topology rung, which compares the whole descendant
    // shape, can pair them. A fingerprint that embedded its children's serialized fingerprints
    // re-escaped them per level: its length doubled with depth and a deep page ran the authoring
    // thread out of memory.
    const chain = (name: string, leaf: string): Tree => {
      let tree: Tree = { ...intrinsic(leaf), name: `${name}-leaf` };
      for (let depth = 59; depth >= 0; depth -= 1) {
        tree = { ...intrinsic("div", [tree]), name: `${name}-${depth}` };
      }
      return tree;
    };
    const previous = makeRoster(1, [chain("old-a", "span"), chain("old-b", "button")]);
    const next = makeRoster(2, [intrinsic("p"), chain("new-b", "button"), chain("new-a", "span")]);
    const correspondence = deriveAuthoredSiteCorrespondence({
      previousRoster: previous.roster,
      nextRoster: next.roster,
      declarations: DECLARATIONS,
      declarationCandidates: [],
      carriedModulePaths: [],
      evidence: [],
    });
    const paired = matchRuntimeSignalSitesV1({
      previousRoster: previous.roster,
      currentRoster: next.roster,
      authoredSites: correspondence.rows,
      declarations: DECLARATIONS,
      previousAttributes: new Map(),
      currentAttributes: new Map(),
    });
    for (const branch of ["a", "b"]) {
      for (const level of ["0", "30", "59", "leaf"]) {
        const from = previous.names.get(`old-${branch}-${level}`)!;
        const to = next.names.get(`new-${branch}-${level}`)!;
        expect(paired.get(refKey(from)), `${branch}-${level}`).toEqual(to);
      }
    }
  });
});
