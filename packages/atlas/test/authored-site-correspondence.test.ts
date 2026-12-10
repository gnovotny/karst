import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import {
  AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1,
  AuthoredSiteCorrespondenceError,
  deriveAuthoredSiteCorrespondence,
  deriveRecordAuthoredSiteCorrespondenceV1,
  readVerifiedSourceAuthoredSiteCorrespondenceV1,
  type AuthoredSiteCorrespondenceInput,
  type RecordAuthoredSiteCorrespondenceInputV1,
  type AuthoredDeclarationCandidateEdge,
  type DirectAuthoredSiteTransitionRow,
  type VerifiedAuthoredSiteEvidenceEdge,
} from "../src/authored-site-correspondence";
import {
  authoredSiteRoster,
  programAuthoredSiteRosterV1,
  type AuthoredElementAttributes,
  type AuthoredElementHead,
  type AuthoredNfPathStep,
  type AuthoredSiteAddress,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
} from "../src/authored-site-roster";
import type {
  AuthoredDeclarationRef,
  DeclarationCorrespondence,
} from "../src/project-correspondence";
import type { NfRecordId } from "../src/nf-record-id";

const canonical = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
/** The record matcher between two records the test names once. */
const recordMatch = (input: Omit<RecordAuthoredSiteCorrespondenceInputV1, "transition">) =>
  deriveRecordAuthoredSiteCorrespondenceV1({
    ...input,
    transition: {
      previous: canonical("b3:", "a") as NfRecordId,
      next: canonical("b3:", "b") as NfRecordId,
      step: "accepted",
    },
  });
const APP = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "App",
} as const satisfies AuthoredDeclarationRef);
const APP_ALIAS = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "AppAlias",
} as const satisfies AuthoredDeclarationRef);
const HELPER_OLD = Object.freeze({
  scope: "component",
  modulePath: "src/app.tsx",
  componentName: "App",
  localName: "helperOld",
} as const satisfies AuthoredDeclarationRef);
const HELPER_NEXT = Object.freeze({
  scope: "component",
  modulePath: "src/app.tsx",
  componentName: "App",
  localName: "helperNext",
} as const satisfies AuthoredDeclarationRef);
const BUTTON_OLD = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "OldButton",
} as const satisfies AuthoredDeclarationRef);
const BUTTON_NEXT = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "NextButton",
} as const satisfies AuthoredDeclarationRef);

interface Tree {
  readonly name: string;
  readonly head: AuthoredElementHead;
  readonly children?: readonly Tree[];
  readonly attributes?: AuthoredElementAttributes;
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

function headKey(head: AuthoredElementHead): string {
  switch (head.kind) {
    case "intrinsic":
      return `intrinsic:${head.tag}`;
    case "component":
      return `component:${head.binding.localName}`;
    case "control-flow":
      return `control:${head.binding}`;
    case "fragment":
      return "fragment";
    case "lexical":
      return `lexical:${head.name}`;
  }
}

function modelTopology(tree: Tree): string {
  return JSON.stringify(
    (tree.children ?? [])
      .map((child) => JSON.stringify([child.head.kind, headKey(child.head), modelTopology(child)]))
      .sort(),
  );
}

/** Small independent oracle for one parent-local pool; it uses no roster or matcher helper. */
function modelPool(previous: readonly Tree[], next: readonly Tree[]) {
  const remainingPrevious = new Set(previous);
  const remainingNext = new Set(next);
  const rows: { previous: string; next: string; rung: string }[] = [];
  const lockSingletons = (
    previousKey: (tree: Tree) => string,
    nextKey: (tree: Tree) => string,
    rung: string,
    eligible: (tree: Tree) => boolean = () => true,
  ): void => {
    const old = new Map<string, Tree[]>();
    const fresh = new Map<string, Tree[]>();
    for (const tree of remainingPrevious) {
      if (!eligible(tree)) continue;
      old.set(previousKey(tree), [...(old.get(previousKey(tree)) ?? []), tree]);
    }
    for (const tree of remainingNext) {
      if (!eligible(tree)) continue;
      fresh.set(nextKey(tree), [...(fresh.get(nextKey(tree)) ?? []), tree]);
    }
    const selected: [Tree, Tree][] = [];
    for (const [key, oldRows] of old) {
      const nextRows = fresh.get(key);
      if (oldRows.length === 1 && nextRows?.length === 1) {
        selected.push([oldRows[0]!, nextRows[0]!]);
      }
    }
    for (const [oldRow, nextRow] of selected) {
      remainingPrevious.delete(oldRow);
      remainingNext.delete(nextRow);
      rows.push({ previous: oldRow.name, next: nextRow.name, rung });
    }
  };
  const shallow = (tree: Tree) => tree.head.kind;
  lockSingletons(
    (tree) => `${shallow(tree)}:${headKey(tree.head)}`,
    (tree) => `${shallow(tree)}:${headKey(tree.head)}`,
    "equal-head",
  );
  const shallowCounts = (values: ReadonlySet<Tree>): Map<string, number> => {
    const result = new Map<string, number>();
    for (const tree of values) result.set(shallow(tree), (result.get(shallow(tree)) ?? 0) + 1);
    return result;
  };
  const oldCounts = shallowCounts(remainingPrevious);
  const nextCounts = shallowCounts(remainingNext);
  const competing = (tree: Tree) =>
    (oldCounts.get(shallow(tree)) ?? 0) > 1 || (nextCounts.get(shallow(tree)) ?? 0) > 1;
  lockSingletons(
    (tree) => `${shallow(tree)}:${headKey(tree.head)}:${modelTopology(tree)}`,
    (tree) => `${shallow(tree)}:${headKey(tree.head)}:${modelTopology(tree)}`,
    "tie-refinement",
    competing,
  );
  lockSingletons(shallow, shallow, "shallow-fallback");
  return rows.sort((left, right) => left.previous.localeCompare(right.previous));
}

interface ModelTransition {
  readonly kind: "preserve" | "break" | "remove" | "add";
  readonly previous?: string;
  readonly next?: string;
  readonly rung?: string;
}

/**
 * Apply the independent parent-local oracle through the supported structural subset. A broken or
 * unmatched parent closes its child pool; a preserving parent opens the corresponding child pool.
 */
function modelTree(previous: readonly Tree[], next: readonly Tree[]): readonly ModelTransition[] {
  const rows: ModelTransition[] = [];
  const removeTree = (tree: Tree): void => {
    rows.push({ kind: "remove", previous: tree.name });
    for (const child of tree.children ?? []) removeTree(child);
  };
  const addTree = (tree: Tree): void => {
    rows.push({ kind: "add", next: tree.name });
    for (const child of tree.children ?? []) addTree(child);
  };
  const visit = (previousTrees: readonly Tree[], nextTrees: readonly Tree[]): void => {
    const pairs = modelPool(previousTrees, nextTrees);
    const previousByName = new Map(previousTrees.map((tree) => [tree.name, tree]));
    const nextByName = new Map(nextTrees.map((tree) => [tree.name, tree]));
    const pairedPrevious = new Set<string>();
    const pairedNext = new Set<string>();
    for (const pair of pairs) {
      const previousTree = previousByName.get(pair.previous)!;
      const nextTree = nextByName.get(pair.next)!;
      const preserves = headKey(previousTree.head) === headKey(nextTree.head);
      rows.push({
        kind: preserves ? "preserve" : "break",
        previous: previousTree.name,
        next: nextTree.name,
        rung: pair.rung,
      });
      pairedPrevious.add(previousTree.name);
      pairedNext.add(nextTree.name);
      if (preserves) visit(previousTree.children ?? [], nextTree.children ?? []);
      else {
        for (const child of previousTree.children ?? []) removeTree(child);
        for (const child of nextTree.children ?? []) addTree(child);
      }
    }
    for (const tree of previousTrees) {
      if (!pairedPrevious.has(tree.name)) removeTree(tree);
    }
    for (const tree of nextTrees) {
      if (!pairedNext.has(tree.name)) addTree(tree);
    }
  };
  visit(previous, next);
  return rows;
}

function transitionToken(row: ModelTransition): string {
  return [row.kind, row.previous ?? "", row.next ?? "", row.rung ?? ""].join(":");
}

interface GeneratedTreeSpec {
  readonly tag: string;
  readonly children: readonly string[];
}

interface GeneratedCase {
  readonly label: string;
  readonly previous: readonly Tree[];
  readonly next: readonly Tree[];
}

const GENERATED_ATOMS: readonly GeneratedTreeSpec[] = [
  { tag: "section", children: [] },
  { tag: "section", children: ["span"] },
  { tag: "button", children: [] },
  { tag: "aside", children: [] },
];
const GENERATED_INSERTION: GeneratedTreeSpec = { tag: "article", children: [] };

function enumerateGeneratedSequences(maxWidth: number): readonly (readonly GeneratedTreeSpec[])[] {
  const result: GeneratedTreeSpec[][] = [[]];
  const visit = (prefix: GeneratedTreeSpec[]): void => {
    if (prefix.length === maxWidth) return;
    for (const atom of GENERATED_ATOMS) {
      const next = [...prefix, atom];
      result.push(next);
      visit(next);
    }
  };
  visit([]);
  return result;
}

function materializeGeneratedTrees(
  specs: readonly GeneratedTreeSpec[],
  caseIndex: number,
  side: "previous" | "next",
): readonly Tree[] {
  return specs.map((spec, treeIndex) => ({
    name: `${side}-${caseIndex}-${treeIndex}`,
    head: { kind: "intrinsic", tag: spec.tag },
    children: spec.children.map((tag, childIndex) => ({
      name: `${side}-${caseIndex}-${treeIndex}-${childIndex}`,
      head: { kind: "intrinsic", tag },
    })),
  }));
}

function generatedStructuralCases(): readonly GeneratedCase[] {
  const cases: {
    label: string;
    previous: readonly GeneratedTreeSpec[];
    next: readonly GeneratedTreeSpec[];
  }[] = [];
  const seen = new Set<string>();
  const add = (
    label: string,
    previous: readonly GeneratedTreeSpec[],
    next: readonly GeneratedTreeSpec[],
  ): void => {
    const key = `${JSON.stringify(previous)}=>${JSON.stringify(next)}`;
    if (seen.has(key)) return;
    seen.add(key);
    cases.push({ label, previous, next });
  };
  for (const sequence of enumerateGeneratedSequences(2)) {
    add("fixed-point", sequence, sequence);
    if (sequence.length >= 2) add("reorder", sequence, [...sequence].reverse());
    for (let index = 0; index < sequence.length; index += 1) {
      add(
        "remove",
        sequence,
        sequence.filter((_, candidate) => candidate !== index),
      );
    }
    if (sequence.length < 2) {
      for (let index = 0; index <= sequence.length; index += 1) {
        add("insert", sequence, [
          ...sequence.slice(0, index),
          GENERATED_INSERTION,
          ...sequence.slice(index),
        ]);
      }
    }
  }
  const duplicate = GENERATED_ATOMS[0]!;
  add("symmetric-duplicate", [duplicate, duplicate], [duplicate, duplicate]);
  add("asymmetric-duplicate", [duplicate], [duplicate, duplicate]);
  add("asymmetric-duplicate", [duplicate, duplicate], [duplicate]);
  return cases.map((entry, caseIndex) => ({
    label: `${entry.label}-${caseIndex}`,
    previous: materializeGeneratedTrees(entry.previous, caseIndex, "previous"),
    next: materializeGeneratedTrees(entry.next, caseIndex, "next"),
  }));
}

function normalizedProductionRows(
  result: ReturnType<typeof deriveAuthoredSiteCorrespondence>,
  previousNames: ReadonlyMap<string, AuthoredSiteRef>,
  nextNames: ReadonlyMap<string, AuthoredSiteRef>,
): readonly string[] {
  const previousByRef = new Map(
    [...previousNames].map(([name, ref]) => [JSON.stringify(ref), name]),
  );
  const nextByRef = new Map([...nextNames].map(([name, ref]) => [JSON.stringify(ref), name]));
  const tokens: string[] = [];
  for (const row of result.rows) {
    const previous =
      "previous" in row ? previousByRef.get(JSON.stringify(row.previous)) : undefined;
    const next = "next" in row ? nextByRef.get(JSON.stringify(row.next)) : undefined;
    if (previous === "root" || next === "root") continue;
    if (row.kind === "preserve" || row.kind === "break") {
      if (previous === undefined || next === undefined) continue;
      tokens.push(
        transitionToken({
          kind: row.kind,
          previous,
          next,
          rung: row.evidence.kind === "structural" ? row.evidence.rung : undefined,
        }),
      );
    } else if (row.kind === "remove") {
      if (previous !== undefined) tokens.push(transitionToken({ kind: "remove", previous }));
    } else if (next !== undefined) {
      tokens.push(transitionToken({ kind: "add", next }));
    }
  }
  return tokens.sort();
}

function makeRoster(
  seq: number,
  children: readonly Tree[],
  options: {
    readonly contentDigit?: string;
    readonly spanOffset?: number;
    readonly rootValueIndex?: number;
    readonly childIndexOffset?: number;
  } = {},
): { readonly roster: AuthoredSiteRoster; readonly names: ReadonlyMap<string, AuthoredSiteRef> } {
  const rows: AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s0" },
      sourceParent: null,
      occurrencePath: declarationPath,
      contentId: canonical("b3:", options.contentDigit ?? "1"),
      span: { start: options.spanOffset ?? 0, end: (options.spanOffset ?? 0) + 1_000 },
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
    const currentOrdinal = ordinal;
    ordinal += 1;
    rows.push({
      kind: "element",
      ref,
      sourceParent: parent ?? rows[0]!.ref,
      occurrencePath: path,
      contentId: canonical("b3:", options.contentDigit ?? String((currentOrdinal % 8) + 1)),
      span: {
        start: (options.spanOffset ?? 0) + currentOrdinal * 10 + 1,
        end: (options.spanOffset ?? 0) + currentOrdinal * 10 + 9,
      },
      head: tree.head,
      syntacticParent: parent,
      attributes: tree.attributes ?? { literal: [], nonLiteral: false },
      childPath: parent === null ? path.slice(declarationPath.length) : [path[path.length - 1]!],
    });
    tree.children?.forEach((child, index) =>
      visit(
        child,
        [
          ...path,
          step(
            tree.head.kind === "fragment" ? "Fragment" : "Element",
            "content",
            index + (options.childIndexOffset ?? 0),
          ),
        ],
        ref,
      ),
    );
  };
  const actualRootPath =
    options.rootValueIndex === undefined
      ? rootPath
      : [...rootPath.slice(0, -1), step("Return", "value", options.rootValueIndex)];
  visit({ name: "root", head: { kind: "fragment" }, children }, actualRootPath, null);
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

function makeHelperRoster(
  seq: number,
  declaration: AuthoredDeclarationRef | null,
  head: AuthoredElementHead = { kind: "intrinsic", tag: "span" },
): {
  readonly roster: AuthoredSiteRoster;
  readonly helper: AuthoredSiteRef;
  readonly element: AuthoredSiteRef;
} {
  const appRef: AuthoredSiteRef = {
    container: { kind: "module", modulePath: "src/app.tsx" },
    siteId: "s0",
  };
  const helper: AuthoredSiteRef = {
    container: { kind: "declaration", declaration: APP },
    siteId: "s0",
  };
  const element: AuthoredSiteRef = {
    container: { kind: "declaration", declaration: APP },
    siteId: "s1",
  };
  const helperPath = [
    ...declarationPath,
    step("ComponentDecl", "body", 0),
    step("Block", "statement", 0),
  ] as const;
  const elementPath = [
    ...helperPath,
    step("FuncDecl", "body", 0),
    step("Block", "statement", 0),
    step("Return", "value", 0),
  ] as const;
  return {
    roster: authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq,
        projectId: canonical("npr2_b3:", seq === 1 ? "a" : "b"),
      },
      rows: [
        {
          kind: "declaration",
          ref: appRef,
          sourceParent: null,
          occurrencePath: declarationPath,
          contentId: canonical("b3:", "1"),
          span: { start: 0, end: 1_000 },
          nfKind: "ComponentDecl",
          declarations: [APP],
        },
        {
          kind: "declaration",
          ref: helper,
          sourceParent: appRef,
          occurrencePath: helperPath,
          contentId: canonical("b3:", "2"),
          span: { start: 100, end: 800 },
          nfKind: "FuncDecl",
          declarations: declaration === null ? [] : [declaration],
        },
        {
          kind: "element",
          ref: element,
          sourceParent: helper,
          occurrencePath: elementPath,
          contentId: canonical("b3:", "3"),
          span: { start: 200, end: 300 },
          head,
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: elementPath.slice(declarationPath.length),
        },
      ],
    }),
    helper,
    element,
  };
}

function makeComponentRoster(
  seq: number,
  binding: AuthoredDeclarationRef,
): { readonly roster: AuthoredSiteRoster; readonly element: AuthoredSiteRef } {
  const appRef: AuthoredSiteRef = {
    container: { kind: "module", modulePath: "src/app.tsx" },
    siteId: "s0",
  };
  const bindingRef: AuthoredSiteRef = {
    container: { kind: "module", modulePath: "src/app.tsx" },
    siteId: "s1",
  };
  const element: AuthoredSiteRef = {
    container: { kind: "declaration", declaration: APP },
    siteId: "s0",
  };
  return {
    roster: authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq,
        projectId: canonical("npr2_b3:", seq === 1 ? "a" : "b"),
      },
      rows: [
        {
          kind: "declaration",
          ref: appRef,
          sourceParent: null,
          occurrencePath: declarationPath,
          contentId: canonical("b3:", "1"),
          span: { start: 0, end: 500 },
          nfKind: "ComponentDecl",
          declarations: [APP],
        },
        {
          kind: "declaration",
          ref: bindingRef,
          sourceParent: null,
          occurrencePath: [step("Module", "statement", 1)],
          contentId: canonical("b3:", "2"),
          span: { start: 501, end: 800 },
          nfKind: "ComponentDecl",
          declarations: [binding],
        },
        {
          kind: "element",
          ref: element,
          sourceParent: appRef,
          occurrencePath: rootPath,
          contentId: canonical("b3:", "3"),
          span: { start: 100, end: 200 },
          head: { kind: "component", binding },
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: rootPath.slice(declarationPath.length),
        },
      ],
    }),
    element,
  };
}

function withAppBindings(
  roster: AuthoredSiteRoster,
  bindings: readonly AuthoredDeclarationRef[],
): AuthoredSiteRoster {
  return authoredSiteRoster({
    revision: 1,
    head: roster.head,
    rows: roster.rows.map((row) =>
      row.kind === "declaration" && row.ref.container.kind === "module" && row.ref.siteId === "s0"
        ? { ...row, declarations: bindings }
        : row,
    ),
  });
}

function declarations(identity: "equal" | "break" = "equal"): readonly DeclarationCorrespondence[] {
  return [
    {
      previous: APP,
      next: APP,
      identity,
      evidence: "stable-identity",
    },
  ];
}

function input(
  previous: AuthoredSiteRoster,
  next: AuthoredSiteRoster,
  evidence: readonly VerifiedAuthoredSiteEvidenceEdge[] = [],
  declarationRows = declarations(),
  declarationCandidates: readonly AuthoredDeclarationCandidateEdge[] = [],
  carriedModulePaths: readonly string[] = [],
): AuthoredSiteCorrespondenceInput {
  return {
    previousRoster: previous,
    nextRoster: next,
    declarations: declarationRows,
    declarationCandidates,
    carriedModulePaths,
    evidence,
  };
}

function address(roster: AuthoredSiteRoster, ref: AuthoredSiteRef): AuthoredSiteAddress {
  return { rosterId: roster.rosterId, ref };
}

function withStatement(roster: AuthoredSiteRoster, digit: string): AuthoredSiteRoster {
  return authoredSiteRoster({
    revision: 1,
    head: roster.head,
    rows: [
      ...roster.rows,
      {
        kind: "statement",
        ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s1" },
        sourceParent: null,
        occurrencePath: [step("Module", "statement", 1)],
        contentId: canonical("b3:", digit),
        span: { start: 2_000, end: 2_100 },
        nfKind: "ExprStmt",
      },
    ],
  });
}

function restampRoster(
  roster: AuthoredSiteRoster,
  patch: Partial<AuthoredSiteRoster["head"]>,
): AuthoredSiteRoster {
  return authoredSiteRoster({
    revision: 1,
    head: { ...roster.head, ...patch },
    rows: roster.rows,
  });
}

function paired(
  result: ReturnType<typeof deriveAuthoredSiteCorrespondence>,
  previous: AuthoredSiteRef,
) {
  return result.rows.find(
    (row) =>
      "previous" in row &&
      row.previous.siteId === previous.siteId &&
      JSON.stringify(row.previous.container) === JSON.stringify(previous.container),
  );
}

function nameFor(names: ReadonlyMap<string, AuthoredSiteRef>, ref: AuthoredSiteRef): string {
  return [...names].find(([, candidate]) => JSON.stringify(candidate) === JSON.stringify(ref))![0];
}

describe("canonical authored-site correspondence", () => {
  test("agrees with an independent model over bounded generated structural trees", () => {
    const cases = generatedStructuralCases();
    expect(cases.length).toBeGreaterThan(20);

    for (const entry of cases) {
      const previous = makeRoster(1, entry.previous);
      const next = makeRoster(2, entry.next);
      const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
      const expected = modelTree(entry.previous, entry.next).map(transitionToken).sort();
      expect(normalizedProductionRows(result, previous.names, next.names), entry.label).toEqual(
        expected,
      );
    }
  });

  test("refuses a noncontiguous accepted head sequence", () => {
    const previous = makeRoster(1, [intrinsic("section")]);
    const next = makeRoster(3, [intrinsic("section")]);

    expect(() =>
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster)),
    ).toThrowError(/invalid-heads|exact contiguous accepted successor/);
  });

  test.each([
    ["session", { sessionId: "other-session" }],
    ["WAL epoch", { walEpoch: "other-epoch" }],
  ] as const)("refuses a successor with a different %s", (_label, patch) => {
    const previous = makeRoster(1, [intrinsic("section")]);
    const nextBase = makeRoster(2, [intrinsic("section")]);
    const next = restampRoster(nextBase.roster, patch);

    expect(() => deriveAuthoredSiteCorrespondence(input(previous.roster, next))).toThrowError(
      /invalid-heads|exact contiguous accepted successor/,
    );
  });

  test("preserves unique reordered JSX by equal head without consulting ids, content, spans, or order", () => {
    const previous = makeRoster(1, [intrinsic("section"), intrinsic("button")]);
    const next = makeRoster(2, [intrinsic("aside"), intrinsic("button"), intrinsic("section")], {
      contentDigit: "f",
      spanOffset: 5_000,
    });
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));

    expect(paired(result, previous.names.get("section")!)).toMatchObject({
      kind: "preserve",
      next: next.names.get("section"),
      evidence: { kind: "structural", rung: "equal-head" },
    });
    expect(paired(result, previous.names.get("button")!)).toMatchObject({
      kind: "preserve",
      next: next.names.get("button"),
    });
    expect(result.rows).toContainEqual({ kind: "add", next: next.names.get("aside") });
    expect(result.ambiguity.groupCount).toBe(0);
  });

  test.each([
    ["DOM id", { contentDigit: "2" }],
    ["attribute", { contentDigit: "3" }],
    ["text", { contentDigit: "4" }],
    ["content id", { contentDigit: "5" }],
    ["source span", { spanOffset: 8_000 }],
    ["source position", { rootValueIndex: 7 }],
    ["DOM position", { spanOffset: 9_000 }],
    ["child ordinal", { childIndexOffset: 9 }],
  ] as const)("does not use a changed %s signal", (_signal, options) => {
    const previous = makeRoster(1, [intrinsic("section")]);
    // DOM id, attributes, and text have no matcher field; their only roster-visible consequence is
    // changed diagnostic content/span provenance, exercised independently here.
    const next = makeRoster(2, [intrinsic("section")], options);
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
    expect(paired(result, previous.names.get("section")!)).toMatchObject({
      kind: "preserve",
      next: next.names.get("section"),
      evidence: { kind: "structural", rung: "equal-head" },
    });
  });

  test("does not use site token or stable sibling order", () => {
    const previous = makeRoster(1, [intrinsic("section"), intrinsic("button")]);
    const next = makeRoster(2, [intrinsic("button"), intrinsic("aside"), intrinsic("section")]);
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
    expect(paired(result, previous.names.get("section")!)).toMatchObject({
      kind: "preserve",
      next: next.names.get("section"),
    });
    expect(paired(result, previous.names.get("button")!)).toMatchObject({
      kind: "preserve",
      next: next.names.get("button"),
    });
  });

  test("uses descendant topology only to refine a competing shallow component", () => {
    const previousTrees = [
      intrinsic("section", [intrinsic("span")]),
      { ...intrinsic("section", [intrinsic("button")]), name: "section-b" },
    ];
    const nextTrees = [
      intrinsic("section", [intrinsic("button")]),
      { ...intrinsic("section", [intrinsic("span")]), name: "section-b" },
    ];
    const previous = makeRoster(1, previousTrees);
    const next = makeRoster(2, nextTrees);
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
    const sections = result.rows.filter(
      (row): row is Extract<DirectAuthoredSiteTransitionRow, { kind: "preserve" | "break" }> =>
        (row.kind === "preserve" || row.kind === "break") &&
        row.evidence.kind === "structural" &&
        row.evidence.rung === "tie-refinement",
    );

    expect(sections).toHaveLength(2);
    expect(sections.every((row) => row.kind === "preserve")).toBe(true);
    expect(
      sections
        .map((row) => ({
          previous: nameFor(previous.names, row.previous),
          next: nameFor(next.names, row.next),
          rung: row.evidence.kind === "structural" ? row.evidence.rung : "wrong",
        }))
        .sort((left, right) => left.previous.localeCompare(right.previous)),
    ).toEqual(modelPool(previousTrees, nextTrees));
    expect(result.ambiguity.groupCount).toBe(0);
  });

  test.each([false, true])(
    "matches deep reordered subtrees without expanding escaped descendants (duplicates: %s)",
    (duplicate) => {
      const chain = (name: string, leaf: string): Tree => {
        let tree: Tree = { ...intrinsic(leaf), name: `${name}-leaf` };
        for (let depth = 39; depth >= 0; depth -= 1) {
          tree = { ...intrinsic("div", [tree]), name: `${name}-${depth}` };
        }
        return tree;
      };
      const previous = makeRoster(1, [
        chain("old-a", "span"),
        chain("old-b", duplicate ? "span" : "button"),
      ]);
      const next = makeRoster(2, [
        chain("new-b", duplicate ? "span" : "button"),
        chain("new-a", "span"),
      ]);
      const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
      if (duplicate) {
        // Compact representations must not invent identity for indistinguishable occurrences.
        expect(result.rows.filter((row) => row.kind === "remove")).toHaveLength(82);
        expect(result.rows.filter((row) => row.kind === "add")).toHaveLength(82);
        expect(result.ambiguity.groupCount).toBeGreaterThan(0);
      } else {
        for (const branch of ["a", "b"]) {
          expect(paired(result, previous.names.get(`old-${branch}-0`)!)).toMatchObject({
            kind: "preserve",
            next: next.names.get(`new-${branch}-0`),
            evidence: { kind: "structural", rung: "tie-refinement" },
          });
          expect(paired(result, previous.names.get(`old-${branch}-leaf`)!)).toMatchObject({
            kind: "preserve",
            next: next.names.get(`new-${branch}-leaf`),
          });
        }
        expect(result.rows.every((row) => row.kind === "preserve")).toBe(true);
        expect(result.ambiguity.groupCount).toBe(0);
      }
    },
  );

  test("refuses to guess an indistinguishable equal-count group", () => {
    const previous = makeRoster(1, [
      { ...intrinsic("section"), name: "old-a" },
      { ...intrinsic("section"), name: "old-b" },
    ]);
    const next = makeRoster(2, [
      { ...intrinsic("section"), name: "new-a" },
      { ...intrinsic("section"), name: "new-b" },
    ]);
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));

    expect(result.rows.filter((row) => row.kind === "remove")).toHaveLength(2);
    expect(result.rows.filter((row) => row.kind === "add")).toHaveLength(2);
    expect(result.ambiguity).toMatchObject({
      groupCount: 1,
      candidateCount: 4,
      truncated: false,
      groups: [{ previousCount: 2, nextCount: 2, candidateCount: 4 }],
    });
  });

  test("keeps an unwitnessed relocation unresolved and locks the same move from verified lineage", () => {
    const previous = makeRoster(1, [
      intrinsic("section", [{ ...intrinsic("span"), name: "moved" }]),
      intrinsic("aside"),
    ]);
    const next = makeRoster(2, [
      intrinsic("section"),
      intrinsic("aside", [{ ...intrinsic("span"), name: "moved" }]),
    ]);
    const without = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
    expect(paired(without, previous.names.get("moved")!)).toMatchObject({ kind: "remove" });
    expect(without.ambiguity.candidateCount).toBe(1);

    const evidence: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: address(previous.roster, previous.names.get("moved")!),
      next: address(next.roster, next.names.get("moved")!),
      witnessId: canonical("aslw1_b3:", "c"),
    };
    const withEvidence = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [evidence]),
    );
    expect(paired(withEvidence, previous.names.get("moved")!)).toMatchObject({
      kind: "preserve",
      evidence: { kind: "lineage", witnessId: evidence.witnessId },
    });
    expect(withEvidence.ambiguity.groupCount).toBe(0);
  });

  test("opens child pools beneath a witnessed preserving parent", () => {
    const previous = makeRoster(1, [
      intrinsic("section", [{ ...intrinsic("span"), name: "carried" }]),
    ]);
    const next = makeRoster(2, [
      intrinsic("section", [{ ...intrinsic("span"), name: "carried" }, intrinsic("button")]),
    ]);
    const parentEvidence: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: address(previous.roster, previous.names.get("section")!),
      next: address(next.roster, next.names.get("section")!),
      witnessId: canonical("aslw1_b3:", "d"),
    };
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [parentEvidence]),
    );

    expect(paired(result, previous.names.get("carried")!)).toMatchObject({
      kind: "preserve",
      evidence: { kind: "structural", rung: "equal-head" },
    });
    expect(result.rows).toContainEqual({ kind: "add", next: next.names.get("button") });
  });

  test("projects declaration breaks and does not recurse through the broken owner", () => {
    const previous = makeRoster(1, [intrinsic("section")]);
    const next = makeRoster(2, [intrinsic("section")]);
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], declarations("break")),
    );

    expect(result.rows[0]).toMatchObject({
      kind: "break",
      evidence: { kind: "declaration" },
    });
    expect(paired(result, previous.names.get("root")!)).toMatchObject({ kind: "remove" });
    expect(result.ambiguity.groupCount).toBe(0);
  });

  test("does not structurally pair source-only rows but accepts their verified lineage edge", () => {
    const previousBase = makeRoster(1, []);
    const nextBase = makeRoster(2, []);
    const previous = withStatement(previousBase.roster, "3");
    const next = withStatement(nextBase.roster, "e");
    const without = deriveAuthoredSiteCorrespondence(input(previous, next));

    expect(without.rows.filter((row) => row.kind === "remove")).toContainEqual({
      kind: "remove",
      previous: previous.rows.find((row) => row.kind === "statement")!.ref,
    });
    expect(without.rows.filter((row) => row.kind === "add")).toContainEqual({
      kind: "add",
      next: next.rows.find((row) => row.kind === "statement")!.ref,
    });

    const previousStatement = previous.rows.find((row) => row.kind === "statement")!;
    const nextStatement = next.rows.find((row) => row.kind === "statement")!;
    const edit: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: address(previous, previousStatement.ref),
      next: address(next, nextStatement.ref),
      witnessId: canonical("aslw1_b3:", "4"),
    };
    expect(
      paired(
        deriveAuthoredSiteCorrespondence(input(previous, next, [edit])),
        previousStatement.ref,
      ),
    ).toMatchObject({ kind: "preserve", evidence: { kind: "lineage" } });
  });

  test("keeps nested-helper roots behind their exact sourceParent declaration chain", () => {
    const previous = makeHelperRoster(1, HELPER_OLD, { kind: "intrinsic", tag: "span" });
    const next = makeHelperRoster(2, HELPER_NEXT, { kind: "intrinsic", tag: "span" });
    const declarationRows: readonly DeclarationCorrespondence[] = [
      ...declarations(),
      {
        previous: HELPER_OLD,
        next: HELPER_NEXT,
        identity: "break",
        evidence: "structural",
      },
    ];
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], declarationRows),
    );

    expect(paired(result, previous.helper)).toMatchObject({ kind: "break" });
    expect(paired(result, previous.element)).toEqual({
      kind: "remove",
      previous: previous.element,
    });
    expect(result.rows).toContainEqual({ kind: "add", next: next.element });
    expect(result.ambiguity.groupCount).toBe(0);
  });

  test("lets verified source-only declaration evidence establish the descendant chain", () => {
    const previous = makeHelperRoster(1, null);
    const next = makeHelperRoster(2, null);
    const helperEvidence: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: address(previous.roster, previous.helper),
      next: address(next.roster, next.helper),
      witnessId: canonical("aslw1_b3:", "8"),
    };
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [helperEvidence]),
    );

    expect(paired(result, previous.helper)).toMatchObject({
      kind: "preserve",
      evidence: { kind: "lineage" },
    });
    expect(paired(result, previous.element)).toMatchObject({
      kind: "preserve",
      evidence: { kind: "structural", rung: "equal-head" },
    });
  });

  test("pairs lexical heads by spelling", () => {
    const helperEvidence = (
      previous: ReturnType<typeof makeHelperRoster>,
      next: ReturnType<typeof makeHelperRoster>,
    ): VerifiedAuthoredSiteEvidenceEdge => ({
      kind: "lineage",
      previous: address(previous.roster, previous.helper),
      next: address(next.roster, next.helper),
      witnessId: canonical("aslw1_b3:", "8"),
    });
    const derive = (previousHead: AuthoredElementHead, nextHead: AuthoredElementHead) => {
      const previous = makeHelperRoster(1, null, previousHead);
      const next = makeHelperRoster(2, null, nextHead);
      const result = deriveAuthoredSiteCorrespondence(
        input(previous.roster, next.roster, [helperEvidence(previous, next)]),
      );
      return { result, previous, next };
    };

    const same = derive(
      { kind: "lexical", name: "item", members: ["icon"] },
      { kind: "lexical", name: "item", members: ["icon"] },
    );
    expect(paired(same.result, same.previous.element)).toMatchObject({
      kind: "preserve",
      next: same.next.element,
      evidence: { kind: "structural", rung: "equal-head" },
    });

    // A lexical binding has no declaration correspondence, so another spelling is another head.
    for (const nextHead of [
      { kind: "lexical", name: "row", members: ["icon"] },
      { kind: "lexical", name: "item" },
      { kind: "lexical", name: "item", members: ["glyph"] },
    ] as const) {
      const changed = derive({ kind: "lexical", name: "item", members: ["icon"] }, nextHead);
      expect(paired(changed.result, changed.previous.element)).not.toMatchObject({
        evidence: { kind: "structural", rung: "equal-head" },
      });
    }
  });

  test("rejects partial and mixed multi-binding declaration projections", () => {
    const previous = makeRoster(1, []);
    const next = makeRoster(2, []);
    const previousRoster = withAppBindings(previous.roster, [APP, APP_ALIAS]);
    const nextRoster = withAppBindings(next.roster, [APP, APP_ALIAS]);
    expect(() =>
      deriveAuthoredSiteCorrespondence(input(previousRoster, nextRoster, [], declarations())),
    ).toThrowError(/partially paired/);
    expect(() =>
      deriveAuthoredSiteCorrespondence(
        input(
          previousRoster,
          nextRoster,
          [],
          [
            ...declarations(),
            {
              previous: APP_ALIAS,
              next: APP_ALIAS,
              identity: "break",
              evidence: "structural",
            },
          ],
        ),
      ),
    ).toThrowError(/disagree on source-row identity/);
  });

  test("uses equal declaration correspondence for component heads", () => {
    const previous = makeComponentRoster(1, BUTTON_OLD);
    const next = makeComponentRoster(2, BUTTON_NEXT);
    const result = deriveAuthoredSiteCorrespondence(
      input(
        previous.roster,
        next.roster,
        [],
        [
          ...declarations(),
          {
            previous: BUTTON_OLD,
            next: BUTTON_NEXT,
            identity: "equal",
            evidence: "stable-identity",
          },
        ],
      ),
    );
    expect(paired(result, previous.element)).toMatchObject({
      kind: "preserve",
      next: next.element,
      evidence: { kind: "structural", rung: "equal-head" },
    });
  });

  test("reads an unfrozen declaration ref again on every derivation", () => {
    const previous = makeComponentRoster(1, BUTTON_OLD);
    const next = makeComponentRoster(2, BUTTON_NEXT);
    const nextBinding: { scope: "module"; modulePath: string; localName: string } = {
      ...BUTTON_NEXT,
    };
    const rows = [
      ...declarations(),
      {
        previous: BUTTON_OLD,
        next: nextBinding,
        identity: "equal" as const,
        evidence: "stable-identity" as const,
      },
    ];
    expect(
      paired(
        deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, [], rows)),
        previous.element,
      ),
    ).toMatchObject({ kind: "preserve", next: next.element });
    nextBinding.localName = "OtherButton";
    expect(() =>
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, [], rows)),
    ).toThrowError(/not in its exact roster/);
  });

  test.each([
    [1, 2],
    [2, 1],
  ] as const)(
    "keeps symmetric %i-to-%i degree competition unresolved",
    (previousCount, nextCount) => {
      const previous = makeRoster(
        1,
        Array.from({ length: previousCount }, (_, index) => ({
          ...intrinsic("section"),
          name: `old-${index}`,
        })),
      );
      const next = makeRoster(
        2,
        Array.from({ length: nextCount }, (_, index) => ({
          ...intrinsic("section"),
          name: `new-${index}`,
        })),
      );
      const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
      expect(result.rows.filter((row) => row.kind === "remove")).toHaveLength(previousCount);
      expect(result.rows.filter((row) => row.kind === "add")).toHaveLength(nextCount);
      expect(result.ambiguity.groups).toContainEqual(
        expect.objectContaining({
          rowKind: "element",
          previousCount,
          nextCount,
          candidateCount: previousCount * nextCount,
        }),
      );
    },
  );

  test("reports canonical declaration candidate components without pairing them", () => {
    const previous = makeRoster(1, []);
    const next = makeRoster(2, []);
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], [], [{ previous: APP, next: APP }]),
    );
    expect(result.rows).toContainEqual({ kind: "remove", previous: previous.roster.rows[0]!.ref });
    expect(result.rows).toContainEqual({ kind: "add", next: next.roster.rows[0]!.ref });
    expect(result.ambiguity.groups).toEqual([
      expect.objectContaining({
        rowKind: "declaration",
        previousCount: 1,
        nextCount: 1,
        candidateCount: 1,
      }),
    ]);
  });

  test("uses shallow fallback only for a mutually unique remaining pair and records a break", () => {
    const previous = makeRoster(1, [intrinsic("section")]);
    const next = makeRoster(2, [intrinsic("article")]);
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));

    expect(paired(result, previous.names.get("section")!)).toMatchObject({
      kind: "break",
      evidence: { kind: "structural", rung: "shallow-fallback" },
    });
  });

  test("rejects conflicting asserted proof edges and evidence that overrides a declaration break", () => {
    const previous = makeRoster(1, [intrinsic("section"), intrinsic("aside")]);
    const next = makeRoster(2, [intrinsic("section"), intrinsic("aside")]);
    const one: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: address(previous.roster, previous.names.get("section")!),
      next: address(next.roster, next.names.get("section")!),
      witnessId: canonical("aslw1_b3:", "1"),
    };
    const conflict: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: one.previous,
      next: address(next.roster, next.names.get("aside")!),
      witnessId: canonical("aslw1_b3:", "2"),
    };
    expect(() =>
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, [one, conflict])),
    ).toThrowError(AuthoredSiteCorrespondenceError);
    expect(() =>
      deriveAuthoredSiteCorrespondence(
        input(previous.roster, next.roster, [one], declarations("break")),
      ),
    ).toThrowError(/cannot override/);
  });

  test("canonicalizes verified edge arrival order", () => {
    const previous = makeRoster(1, [intrinsic("section"), intrinsic("aside")]);
    const next = makeRoster(2, [intrinsic("aside"), intrinsic("section")]);
    const edges: readonly VerifiedAuthoredSiteEvidenceEdge[] = ["section", "aside"].map(
      (name, index) => ({
        kind: "lineage" as const,
        previous: address(previous.roster, previous.names.get(name)!),
        next: address(next.roster, next.names.get(name)!),
        witnessId: canonical("aslw1_b3:", String(7 + index)),
      }),
    );

    expect(deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, edges))).toEqual(
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, [...edges].reverse())),
    );
  });

  test("bounds evidence input while truncating ambiguity detail without blocking complete rows", () => {
    const previous = makeRoster(
      1,
      Array.from({ length: 47 }, (_, index) => ({
        ...intrinsic("section"),
        name: `old-${index}`,
      })),
    );
    const next = makeRoster(
      2,
      Array.from({ length: 47 }, (_, index) => ({
        ...intrinsic("section"),
        name: `new-${index}`,
      })),
    );
    const result = deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster));
    expect(result.rows.filter((row) => row.kind === "remove")).toHaveLength(47);
    expect(result.rows.filter((row) => row.kind === "add")).toHaveLength(47);
    expect(result.ambiguity).toMatchObject({ candidateCount: 2_209, truncated: true });
    expect(result.ambiguity.groups[0]!.candidates).toHaveLength(
      AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.ambiguityEdges,
    );
    const omittedFromDiagnostic = Object.freeze({
      previous: address(previous.roster, previous.names.get("old-46")!),
      next: address(next.roster, next.names.get("new-46")!),
    });
    expect(result.ambiguity.groups[0]!.candidates).not.toContainEqual(omittedFromDiagnostic);

    const oversized = new Array(AUTHORED_SITE_CORRESPONDENCE_LIMITS_V1.evidenceEdges + 1).fill(
      undefined,
    ) as VerifiedAuthoredSiteEvidenceEdge[];
    expect(() =>
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, oversized)),
    ).toThrowError(/exceeds/);
  });
});

describe("literal attribute and child overlap rungs", () => {
  /** Literal attributes by name; a value is one hex digit standing for its content id. */
  const attrs = (
    values: Readonly<Record<string, string>>,
    nonLiteral = false,
  ): AuthoredElementAttributes => ({
    literal: Object.keys(values)
      .sort()
      .map((name) => ({ name, valueId: canonical("b3:", values[name]!) })),
    nonLiteral,
  });
  /** A `div` holding one intrinsic child per tag, each named `name.tag.ordinal`. */
  const div = (
    name: string,
    tags: readonly string[],
    attributes?: AuthoredElementAttributes,
  ): Tree => ({
    ...intrinsic(
      "div",
      tags.map((tag, at) => ({ ...intrinsic(tag), name: `${name}.${tag}.${at}` })),
    ),
    name,
    ...(attributes === undefined ? {} : { attributes }),
  });
  /** The paired rows as `previous>next:rung`. */
  const pairsOf = (previousTrees: readonly Tree[], nextTrees: readonly Tree[]) => {
    const previous = makeRoster(1, previousTrees);
    const next = makeRoster(2, nextTrees);
    return normalizedProductionRows(
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster)),
      previous.names,
      next.names,
    ).flatMap((token) => {
      const [kind, from, to, rung] = token.split(":");
      if (kind === "remove" || kind === "add") return [];
      expect(kind).toBe("preserve");
      return [`${from}>${to}:${rung}`];
    });
  };

  test("the attribute rung pairs the #1269 columns; a moved child starts fresh and its sibling pairs", () => {
    const named = (name: string, value: string): Tree => ({
      ...intrinsic("counter"),
      name,
      attributes: attrs({ name: value }),
    });
    const column = (name: string, value: string, children: readonly Tree[]): Tree => ({
      ...intrinsic("div", children),
      name,
      attributes: attrs({ class: value }),
    });
    expect(
      pairsOf(
        [
          column("counters", "a", [
            named("solo", "1"),
            { ...intrinsic("p"), name: "p" },
            named("right", "2"),
          ]),
          column("empty", "b", [{ ...intrinsic("i"), name: "i" }]),
        ],
        [
          column("counters", "a", [{ ...intrinsic("p"), name: "p" }, named("right", "2")]),
          column("empty", "b", [{ ...intrinsic("i"), name: "i" }, named("solo", "1")]),
        ],
      ),
    ).toEqual([
      "counters>counters:literal-attributes",
      "empty>empty:literal-attributes",
      "i>i:equal-head",
      "p>p:equal-head",
      "right>right:literal-attributes",
    ]);
  });

  test("compares the complete literal set: one differing value gives no attribute evidence", () => {
    expect(
      pairsOf(
        [div("a", ["x"], attrs({ class: "1", id: "2" })), div("b", ["y"], attrs({ class: "3" }))],
        [div("c", ["u"], attrs({ class: "1", id: "4" })), div("d", ["v"], attrs({ class: "5" }))],
      ),
    ).toEqual([]);
  });

  test("the attribute rung ties when a literal set repeats on either side", () => {
    const same = attrs({ class: "1" });
    expect(
      pairsOf([div("a", ["x"], same)], [div("b", ["y"], same), div("c", ["z"], same)]),
    ).toEqual([]);
    expect(
      pairsOf([div("b", ["y"], same), div("c", ["z"], same)], [div("a", ["x"], same)]),
    ).toEqual([]);
  });

  test("empty attributes are no evidence", () => {
    const none = attrs({});
    // The only row without attributes on each side is not a pair.
    expect(
      pairsOf(
        [div("a", ["x"], none), div("b", ["y"], attrs({ class: "1" }))],
        [div("c", ["u"], none), div("d", ["v"], attrs({ class: "2" }))],
      ),
    ).toEqual([]);
  });

  test("a row with a non-literal attribute never pairs by attributes and still claims its literals", () => {
    const literal = attrs({ class: "1" });
    const dynamic = attrs({ class: "1" }, true);
    // Its literal twin ties instead of pairing past it, on either side.
    expect(
      pairsOf([div("a", ["x"], literal)], [div("b", ["y"], literal), div("c", ["z"], dynamic)]),
    ).toEqual([]);
    expect(
      pairsOf([div("b", ["y"], literal), div("c", ["z"], dynamic)], [div("a", ["x"], literal)]),
    ).toEqual([]);
    // Equal literal parts held once on each side are not evidence while either row is non-literal.
    expect(
      pairsOf(
        [div("a", ["x"], dynamic), div("b", ["y"], attrs({ class: "2" }, true))],
        [div("c", ["u"], dynamic), div("d", ["v"], attrs({ class: "2" }, true))],
      ),
    ).toEqual([]);
    expect(
      pairsOf(
        [div("a", ["x"], dynamic), div("b", ["y"], attrs({ class: "2" }))],
        [div("c", ["u"], literal), div("d", ["v"], attrs({ class: "2" }, true))],
      ),
    ).toEqual([]);
    // A spread alone holds no literals, so it claims none.
    expect(
      pairsOf(
        [div("a", ["x", "w"], literal)],
        [div("b", ["x"], literal), div("c", ["z"], attrs({}, true))],
      ),
    ).toEqual(["a.x.0>b.x.0:equal-head", "a>b:literal-attributes"]);
    // It can still pair by child overlap.
    expect(
      pairsOf(
        [div("a", ["x"], dynamic), div("b", [], dynamic)],
        [div("c", ["x", "z"], dynamic), div("d", ["y"], dynamic)],
      ),
    ).toEqual(["a.x.0>c.x.0:equal-head", "a>c:child-overlap", "b>d:shallow-fallback"]);
  });

  test("the overlap rung pairs a unique best both ways and leaves the rest to the fallback", () => {
    expect(
      pairsOf(
        [div("a", ["x", "y", "z"]), div("b", ["w"])],
        [div("c", ["x", "y"]), div("d", ["w", "z"])],
      ),
    ).toEqual([
      "a.x.0>c.x.0:equal-head",
      "a.y.1>c.y.1:equal-head",
      "a>c:child-overlap",
      "b.w.0>d.w.0:equal-head",
      "b>d:shallow-fallback",
    ]);
  });

  test("the overlap rung ties when the best match is not unique, each way", () => {
    // Two previous rows are equally best for the one next row.
    expect(pairsOf([div("a", ["x"]), div("b", ["x"])], [div("c", ["x", "y"])])).toEqual([]);
    // Two next rows are equally best for the one previous row.
    expect(pairsOf([div("c", ["x", "y"])], [div("a", ["x"]), div("b", ["x"])])).toEqual([]);
    // `c` is best for both `a` and `b`, and ties between them, so `a`'s best is not mutual; `d` is
    // `a`'s second choice and stays unpaired.
    expect(
      pairsOf(
        [div("a", ["x", "y", "z"]), div("b", ["x", "y"])],
        [div("c", ["x", "y", "w"]), div("d", ["z", "q"])],
      ),
    ).toEqual([]);
  });

  test("zero overlap is no evidence", () => {
    expect(pairsOf([div("a", ["x"]), div("b", ["y"])], [div("c", ["u"]), div("d", ["v"])])).toEqual(
      [],
    );
  });

  test("a repeated child type does not count toward overlap", () => {
    // `a` shares one distinct type with `c` and one with `d`, however often `c` repeats it.
    expect(
      pairsOf(
        [div("a", ["x", "q"]), div("b", ["y"])],
        [div("c", ["x", "x", "x"]), div("d", ["x", "y"])],
      ),
    ).toEqual([]);
  });

  test("equal-head and tie-refinement stay ahead of both rungs", () => {
    expect(
      pairsOf(
        [div("a", ["s"], attrs({ class: "1" })), div("b", ["t"], attrs({ class: "2" }))],
        [div("c", ["s"], attrs({ class: "2" })), div("d", ["t"], attrs({ class: "1" }))],
      ),
    ).toEqual([
      "a.s.0>c.s.0:equal-head",
      "a>c:tie-refinement",
      "b.t.0>d.t.0:equal-head",
      "b>d:tie-refinement",
    ]);
    expect(pairsOf([div("a", ["x"], attrs({ class: "1" }))], [div("b", [])])).toEqual([
      "a>b:equal-head",
    ]);
  });

  describe("a card moved between columns", () => {
    const todo = (cards: number, attributes?: AuthoredElementAttributes) =>
      div("todo", Array<string>(cards).fill("card"), attributes);
    const done = (cards: number, attributes?: AuthoredElementAttributes) =>
      div("done", Array<string>(cards).fill("card"), attributes);

    test("pairs each column by its class, and no card crosses", () => {
      const a = attrs({ class: "1" });
      const b = attrs({ class: "2" });
      expect(pairsOf([todo(2, a), done(1, b)], [todo(1, a), done(2, b)])).toEqual([
        "done>done:literal-attributes",
        "todo>todo:literal-attributes",
      ]);
    });

    test("ties and resets without attributes, never pairing old todo with new done", () => {
      expect(pairsOf([todo(2), done(1)], [todo(1), done(2)])).toEqual([]);
    });

    test("does not pair by duplicate counts when a third equal column keeps the tie open", () => {
      const third = (cards: number) => div("third", Array<string>(cards).fill("card"));
      expect(pairsOf([todo(2), done(1), third(1)], [todo(1), done(2), third(1)])).toEqual([]);
    });

    test("still pairs unchanged columns told apart only by duplicate counts", () => {
      expect(pairsOf([todo(2), done(1)], [todo(2), done(1)])).toEqual(
        expect.arrayContaining(["todo>todo:tie-refinement", "done>done:tie-refinement"]),
      );
    });

    test("ties when the difference is duplicates further down", () => {
      const nested = (name: string, cards: number): Tree => ({
        ...intrinsic("div", [div(`${name}.inner`, Array<string>(cards).fill("card"))]),
        name,
      });
      expect(
        pairsOf([nested("todo", 2), nested("done", 1)], [nested("todo", 1), nested("done", 2)]),
      ).toEqual([]);
    });
  });
});

describe("sites inside an edited declaration", () => {
  // Panel: <section><h1/><Show><input/></Show><footer/></section>; the edit inserts <nav/> first.
  const panel = (inserted: boolean): readonly Tree[] => [
    intrinsic("section", [
      ...(inserted ? [intrinsic("nav")] : []),
      intrinsic("h1"),
      {
        name: "show",
        head: { kind: "control-flow", binding: "Show" },
        children: [intrinsic("input")],
      },
      intrinsic("footer"),
    ]),
  ];
  const edited = (
    evidence: DeclarationCorrespondence["evidence"],
  ): readonly DeclarationCorrespondence[] => [
    { previous: APP, next: APP, identity: "break", evidence },
  ];
  const kinds = (
    result: ReturnType<typeof deriveAuthoredSiteCorrespondence>,
    previous: ReadonlyMap<string, AuthoredSiteRef>,
  ) =>
    Object.fromEntries(
      ["section", "h1", "show", "input", "footer"].map((name) => [
        name,
        paired(result, previous.get(name)!)?.kind,
      ]),
    );

  test("a body edit keeps its declaration row break and matches the sites inside it", () => {
    const previous = makeRoster(1, panel(false));
    const next = makeRoster(2, panel(true));
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], edited("name-contract")),
    );
    expect(paired(result, previous.roster.rows[0]!.ref)).toMatchObject({ kind: "break" });
    expect(kinds(result, previous.names)).toEqual({
      section: "preserve",
      h1: "preserve",
      show: "preserve",
      input: "preserve",
      footer: "preserve",
    });
    expect(result.rows).toContainEqual({ kind: "add", next: next.names.get("nav") });
    expect(paired(result, previous.names.get("show")!)).toMatchObject({
      next: next.names.get("show"),
      evidence: { kind: "structural", rung: "equal-head" },
    });
  });

  test.each([
    ["an explicit break hint", "explicit-break"],
    ["a structural (moved) pair", "structural"],
  ] as const)("%s retires every site inside the declaration", (_label, evidence) => {
    const previous = makeRoster(1, panel(false));
    const next = makeRoster(2, panel(true));
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], edited(evidence)),
    );
    expect(kinds(result, previous.names)).toEqual({
      section: "remove",
      h1: "remove",
      show: "remove",
      input: "remove",
      footer: "remove",
    });
  });

  test("an explicit break hint cannot claim equal identity", () => {
    const previous = makeRoster(1, panel(false));
    const next = makeRoster(2, panel(false));
    expect(() =>
      deriveAuthoredSiteCorrespondence(
        input(
          previous.roster,
          next.roster,
          [],
          [{ previous: APP, next: APP, identity: "equal", evidence: "explicit-break" }],
        ),
      ),
    ).toThrowError(/explicit break hint must break identity/u);
  });

  test("a renamed declaration is not continuous even with name-contract evidence", () => {
    // Swapping the two bindings of one source row pairs each name with a different name.
    const previous = makeRoster(1, panel(false));
    const next = makeRoster(2, panel(true));
    const result = deriveAuthoredSiteCorrespondence(
      input(
        withAppBindings(previous.roster, [APP, APP_ALIAS]),
        withAppBindings(next.roster, [APP, APP_ALIAS]),
        [],
        [
          { previous: APP, next: APP_ALIAS, identity: "break", evidence: "name-contract" },
          { previous: APP_ALIAS, next: APP, identity: "break", evidence: "name-contract" },
        ],
      ),
    );
    expect(kinds(result, previous.names)).toEqual({
      section: "remove",
      h1: "remove",
      show: "remove",
      input: "remove",
      footer: "remove",
    });
  });

  const withButton = (
    identity: "equal" | "break",
    evidence: DeclarationCorrespondence["evidence"],
  ): readonly DeclarationCorrespondence[] => [
    ...edited("name-contract"),
    { previous: BUTTON_OLD, next: BUTTON_OLD, identity, evidence },
  ];

  test("a component usage pairs by head while its component is unchanged or edited under its name", () => {
    const previous = makeComponentRoster(1, BUTTON_OLD);
    const next = makeComponentRoster(2, BUTTON_OLD);
    for (const declarations of [
      withButton("equal", "exact-content"),
      withButton("break", "name-contract"),
    ]) {
      expect(
        paired(
          deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster, [], declarations)),
          previous.element,
        ),
      ).toMatchObject({
        kind: "preserve",
        evidence: { kind: "structural", rung: "equal-head" },
      });
    }
  });

  test("a usage of an explicit-break hinted component does not pair by head", () => {
    const previous = makeComponentRoster(1, BUTTON_OLD);
    const next = makeComponentRoster(2, BUTTON_OLD);
    // The hint is not continuous, so the head never compares equal; the unique shallow candidate
    // still pairs, and breaks.
    expect(
      paired(
        deriveAuthoredSiteCorrespondence(
          input(previous.roster, next.roster, [], withButton("break", "explicit-break")),
        ),
        previous.element,
      ),
    ).toMatchObject({
      kind: "break",
      evidence: { kind: "structural", rung: "shallow-fallback" },
    });
  });
});

describe("carried modules", () => {
  const CARRIED = Object.freeze(["src/app.tsx"]);
  const twins = (seq: number) =>
    makeRoster(seq, [
      { ...intrinsic("section"), name: "a" },
      { ...intrinsic("section"), name: "b" },
    ]);

  test("pairs each unlocked row with the row at its occurrence path where structure cannot choose", () => {
    const previous = twins(1);
    const next = twins(2);
    expect(
      deriveAuthoredSiteCorrespondence(input(previous.roster, next.roster)).ambiguity.groupCount,
    ).toBe(1);
    const result = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], declarations(), [], CARRIED),
    );
    for (const name of ["root", "a", "b"]) {
      expect(paired(result, previous.names.get(name)!)).toEqual({
        kind: "preserve",
        previous: previous.names.get(name),
        next: next.names.get(name),
        evidence: { kind: "carried" },
      });
    }
    // The named declaration row stays on the declaration lane.
    expect(paired(result, previous.roster.rows[0]!.ref)).toMatchObject({
      evidence: { kind: "declaration" },
    });
    expect(result.ambiguity.groupCount).toBe(0);
  });

  test("breaks an element whose component head does not continue", () => {
    const previous = makeComponentRoster(1, BUTTON_OLD);
    const next = makeComponentRoster(2, BUTTON_OLD);
    const rows = [
      ...declarations(),
      {
        previous: BUTTON_OLD,
        next: BUTTON_OLD,
        identity: "break",
        evidence: "explicit-break",
      } as const,
    ];
    expect(
      paired(
        deriveAuthoredSiteCorrespondence(
          input(previous.roster, next.roster, [], rows, [], CARRIED),
        ),
        previous.element,
      ),
    ).toMatchObject({ kind: "break", evidence: { kind: "carried" } });
  });

  test("leaves rows under a broken declaration and evidence-locked rows to their own lanes", () => {
    const previous = twins(1);
    const next = twins(2);
    const broken = deriveAuthoredSiteCorrespondence(
      input(previous.roster, next.roster, [], declarations("break"), [], CARRIED),
    );
    expect(paired(broken, previous.names.get("a")!)?.kind).toBe("remove");

    const lineage: VerifiedAuthoredSiteEvidenceEdge = {
      kind: "lineage",
      previous: address(previous.roster, previous.names.get("a")!),
      next: address(next.roster, next.names.get("a")!),
      witnessId: canonical("aslw1_b3:", "c"),
    };
    expect(
      paired(
        deriveAuthoredSiteCorrespondence(
          input(previous.roster, next.roster, [lineage], declarations(), [], CARRIED),
        ),
        previous.names.get("a")!,
      ),
    ).toMatchObject({ evidence: { kind: "lineage" } });
  });

  test("does not carry rows under a relocated parent", () => {
    const nested = (seq: number) =>
      makeRoster(seq, [
        { ...intrinsic("section", [{ ...intrinsic("span"), name: "a.child" }]), name: "a" },
        { ...intrinsic("section", [{ ...intrinsic("span"), name: "b.child" }]), name: "b" },
      ]);
    const previous = nested(1);
    const next = nested(2);
    // Lineage moves `a` onto `b`'s position. Its child then pairs under the moved parent by structure,
    // never with the row at its old position.
    const moved = deriveAuthoredSiteCorrespondence(
      input(
        previous.roster,
        next.roster,
        [
          {
            kind: "lineage",
            previous: address(previous.roster, previous.names.get("a")!),
            next: address(next.roster, next.names.get("b")!),
            witnessId: canonical("aslw1_b3:", "c"),
          },
        ],
        declarations(),
        [],
        CARRIED,
      ),
    );
    expect(paired(moved, previous.names.get("a.child")!)).toMatchObject({
      kind: "preserve",
      next: next.names.get("b.child"),
      evidence: { kind: "structural" },
    });
    expect(
      moved.rows.some(
        (row) =>
          (row.kind === "preserve" || row.kind === "break") &&
          row.evidence.kind === "carried" &&
          ["a.child", "b.child"].some(
            (name) =>
              row.previous.siteId === previous.names.get(name)!.siteId &&
              JSON.stringify(row.previous.container) ===
                JSON.stringify(previous.names.get(name)!.container),
          ),
      ),
    ).toBe(false);
  });

  test("derives from rosters carried across an edit sequence what fresh rosters derive", () => {
    // Each module holds one App declaration and a fragment of intrinsic children. An unchanged
    // module keeps its row objects in the successor roster, as the session's roster does.
    const appOf = (modulePath: string) =>
      Object.freeze({
        scope: "module",
        modulePath,
        localName: "App",
      } as const satisfies AuthoredDeclarationRef);
    const moduleRows = (modulePath: string, tags: readonly string[]): AuthoredSiteRosterRow[] => {
      const declaration = appOf(modulePath);
      const owner: AuthoredSiteRef = { container: { kind: "module", modulePath }, siteId: "s0" };
      const root: AuthoredSiteRef = {
        container: { kind: "declaration", declaration },
        siteId: "s0",
      };
      return [
        {
          kind: "declaration",
          ref: owner,
          sourceParent: null,
          occurrencePath: declarationPath,
          contentId: canonical("b3:", "1"),
          span: { start: 0, end: 1_000 },
          nfKind: "ComponentDecl",
          declarations: [declaration],
        },
        {
          kind: "element",
          ref: root,
          sourceParent: owner,
          occurrencePath: rootPath,
          contentId: canonical("b3:", "2"),
          span: { start: 1, end: 999 },
          head: { kind: "fragment" },
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: rootPath.slice(declarationPath.length),
        },
        ...tags.map((tag, index): AuthoredSiteRosterRow => ({
          kind: "element",
          ref: { container: { kind: "declaration", declaration }, siteId: `s${index + 1}` },
          sourceParent: root,
          occurrencePath: [...rootPath, step("Fragment", "content", index)],
          contentId: canonical("b3:", String(index + 3)),
          span: { start: 10 * index + 2, end: 10 * index + 9 },
          head: { kind: "intrinsic", tag },
          syntacticParent: root,
          attributes: { literal: [], nonLiteral: false },
          childPath: [step("Fragment", "content", index)],
        })),
      ];
    };
    const modulePathOf = (ref: AuthoredSiteRef) =>
      ref.container.kind === "module"
        ? ref.container.modulePath
        : ref.container.declaration.modulePath;
    type State = Readonly<Record<string, readonly string[]>>;
    const states: readonly State[] = [
      { "src/a.tsx": ["section", "span"], "src/b.tsx": ["button"] },
      { "src/a.tsx": ["section", "span"], "src/b.tsx": ["button", "aside"], "src/c.tsx": ["p"] },
      { "src/a.tsx": ["span"], "src/b.tsx": ["button", "aside"], "src/c.tsx": ["p"] },
      { "src/a.tsx": ["span"], "src/b.tsx": ["button", "aside"] },
      { "src/a.tsx": ["span"], "src/b.tsx": ["button", "aside"] },
    ];
    const rosters: AuthoredSiteRoster[] = [];
    states.forEach((state, index) => {
      const previous = rosters[index - 1];
      const rows = Object.entries(state).flatMap(([path, tags]) =>
        previous !== undefined && JSON.stringify(states[index - 1]![path]) === JSON.stringify(tags)
          ? previous.rows.filter((row) => modulePathOf(row.ref) === path)
          : moduleRows(path, tags),
      );
      rosters.push(
        authoredSiteRoster({
          revision: 1,
          rows,
          head: {
            sessionId: "session",
            walEpoch: "epoch",
            seq: index + 1,
            projectId: canonical("npr2_b3:", String(index + 1)),
          },
        }),
      );
    });
    const fresh = (roster: AuthoredSiteRoster) =>
      authoredSiteRoster(
        JSON.parse(JSON.stringify({ revision: 1, head: roster.head, rows: roster.rows })),
      );
    let carriedRows = 0;
    for (let index = 1; index < states.length; index += 1) {
      const [before, after] = [states[index - 1]!, states[index]!];
      const shared = Object.keys(after)
        .filter((path) => Object.hasOwn(before, path))
        .sort();
      const carried = shared.filter(
        (path) => JSON.stringify(before[path]) === JSON.stringify(after[path]),
      );
      const declarationRows = shared.map((path): DeclarationCorrespondence => ({
        previous: appOf(path),
        next: appOf(path),
        identity: "equal",
        evidence: "stable-identity",
      }));
      for (const path of carried) {
        const kept = rosters[index - 1]!.rows.filter((row) => modulePathOf(row.ref) === path);
        expect(
          rosters[index]!.rows.filter((row) => modulePathOf(row.ref) === path).every(
            (row, at) => row === kept[at],
          ),
        ).toBe(true);
      }
      const result = deriveAuthoredSiteCorrespondence(
        input(rosters[index - 1]!, rosters[index]!, [], declarationRows, [], carried),
      );
      const expected = deriveAuthoredSiteCorrespondence(
        input(fresh(rosters[index - 1]!), fresh(rosters[index]!), [], declarationRows, [], carried),
      );
      expect(JSON.stringify(result)).toBe(JSON.stringify(expected));
      carriedRows += result.rows.filter(
        (row) => row.kind !== "remove" && row.kind !== "add" && row.evidence.kind === "carried",
      ).length;
      expect(result.rows.some((row) => row.kind === "remove" || row.kind === "add")).toBe(
        index <= 3,
      );
    }
    expect(carriedRows).toBeGreaterThan(0);
  });

  describe("an isolated carried module emits its self-pairs as the full match derives them", () => {
    // Under KARST_REUSE_ASSERT=assert (every Vitest lane) a derivation that emits self-pairs also
    // matches every module and throws on any difference in rows or ambiguity, so each case below
    // is a differential test against the full match.
    const LIB = "src/lib.tsx";
    const BUTTON = Object.freeze({
      scope: "module",
      modulePath: LIB,
      localName: "Button",
    } as const satisfies AuthoredDeclarationRef);
    const ownerOf = (modulePath: string) =>
      Object.freeze({
        scope: "module",
        modulePath,
        localName: "Main",
      } as const satisfies AuthoredDeclarationRef);
    const innerOf = (modulePath: string) =>
      Object.freeze({
        scope: "component",
        modulePath,
        componentName: "Main",
        localName: "inner",
      } as const satisfies AuthoredDeclarationRef);
    const unnamedPath = [...declarationPath, step("ComponentDecl", "body", 0)] as const;
    const blockPath = [...unnamedPath, step("Block", "statement", 0)] as const;
    const innerPath = [...blockPath, step("VarDecl", "initializer", 0)] as const;
    const fragmentPath = [
      ...unnamedPath,
      step("Block", "statement", 1),
      step("Return", "value", 0),
    ] as const;
    /**
     * `Main` holds a binderless declaration around a named `inner` with a block of its own, and a
     * fragment of `<span/>` plus, outside the library, `<Button/>`; the library's `Button` renders
     * a fragment. `digit` stands for the module's content.
     */
    const moduleRows = (modulePath: string, digit: string): AuthoredSiteRosterRow[] => {
      const owner = modulePath === LIB ? BUTTON : ownerOf(modulePath);
      const inMain = (siteId: string): AuthoredSiteRef => ({
        container: { kind: "declaration", declaration: owner },
        siteId,
      });
      const ownerRef: AuthoredSiteRef = { container: { kind: "module", modulePath }, siteId: "s0" };
      const id = (index: number) =>
        `b3:${(digit + index.toString(16)).repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}` as const;
      const element = (
        ref: AuthoredSiteRef,
        occurrencePath: readonly AuthoredNfPathStep[],
        head: AuthoredElementHead,
        parent: AuthoredSiteRef | null,
        sourceParent: AuthoredSiteRef,
        childPath: readonly AuthoredNfPathStep[],
        index: number,
      ): AuthoredSiteRosterRow => ({
        kind: "element",
        ref,
        sourceParent,
        occurrencePath,
        contentId: id(index),
        span: { start: index * 10, end: index * 10 + 5 },
        head,
        syntacticParent: parent,
        attributes: { literal: [], nonLiteral: false },
        childPath,
      });
      const declaration: AuthoredSiteRosterRow = {
        kind: "declaration",
        ref: ownerRef,
        sourceParent: null,
        occurrencePath: declarationPath,
        contentId: id(0),
        span: { start: 0, end: 1_000 },
        nfKind: "ComponentDecl",
        declarations: [owner],
      };
      if (modulePath === LIB) {
        return [
          declaration,
          element(
            inMain("s0"),
            fragmentPath,
            { kind: "fragment" },
            null,
            ownerRef,
            fragmentPath.slice(declarationPath.length),
            1,
          ),
        ];
      }
      // Only `c`'s `inner` sits directly in `Main`, with no binderless row around it.
      const wrapped = modulePath !== "src/c.tsx";
      let site = 0;
      const unnamed = wrapped ? inMain(`s${site++}`) : undefined;
      const inner = inMain(`s${site++}`);
      const fragment = inMain(`s${site++}`);
      const at = wrapped ? innerPath : blockPath;
      const heads: readonly AuthoredElementHead[] = [
        { kind: "intrinsic", tag: "span" },
        ...(modulePath === "src/a.tsx" ? [{ kind: "component", binding: BUTTON } as const] : []),
      ];
      return [
        declaration,
        ...(unnamed === undefined
          ? []
          : [
              {
                kind: "declaration",
                ref: unnamed,
                sourceParent: ownerRef,
                occurrencePath: blockPath,
                contentId: id(1),
                span: { start: 10, end: 90 },
                nfKind: "VarDecl",
                declarations: [],
              } as const,
            ]),
        {
          kind: "declaration",
          ref: inner,
          sourceParent: unnamed ?? ownerRef,
          occurrencePath: at,
          contentId: id(2),
          span: { start: 20, end: 80 },
          nfKind: "FuncDecl",
          declarations: [innerOf(modulePath)],
        },
        {
          kind: "block",
          ref: {
            container: { kind: "declaration", declaration: innerOf(modulePath) },
            siteId: "s0",
          },
          sourceParent: inner,
          occurrencePath: [...at, step("FuncDecl", "body", 0)],
          contentId: id(3),
          span: { start: 30, end: 70 },
        },
        element(
          fragment,
          fragmentPath,
          { kind: "fragment" },
          null,
          ownerRef,
          fragmentPath.slice(declarationPath.length),
          4,
        ),
        ...heads.map((head, index) =>
          element(
            inMain(`s${site++}`),
            [...fragmentPath, step("Fragment", "content", index)],
            head,
            fragment,
            fragment,
            [step("Fragment", "content", index)],
            index + 5,
          ),
        ),
      ];
    };
    const PATHS = ["src/a.tsx", "src/b.tsx", "src/c.tsx", LIB] as const;
    const refPath = (ref: AuthoredSiteRef) =>
      ref.container.kind === "module"
        ? ref.container.modulePath
        : ref.container.declaration.modulePath;
    const pathOf = (row: AuthoredSiteRosterRow) => refPath(row.ref);
    /**
     * A roster at `seq` of `paths`; a path in `kept` keeps `from`'s row objects, every other gets
     * new ones.
     */
    const roster = (
      seq: number,
      digits: Readonly<Record<string, string>>,
      from?: AuthoredSiteRoster,
      kept: readonly string[] = [],
      paths: readonly string[] = PATHS,
    ) =>
      authoredSiteRoster({
        revision: 1,
        head: {
          sessionId: "session",
          walEpoch: "epoch",
          seq,
          projectId: canonical("npr2_b3:", String(seq)),
        },
        rows: paths.flatMap((path) =>
          from !== undefined && kept.includes(path)
            ? from.rows.filter((row) => pathOf(row) === path)
            : moduleRows(path, digits[path] ?? "1"),
        ),
      });
    const self = (
      ref: AuthoredDeclarationRef,
      evidence: DeclarationCorrespondence["evidence"] = "exact-content",
    ): DeclarationCorrespondence => ({
      previous: ref,
      next: ref,
      identity: evidence === "explicit-break" ? "break" : "equal",
      evidence,
    });
    const selfPairs = (except: readonly string[] = []) =>
      [
        ...PATHS.filter((path) => path !== LIB).flatMap((path) => [ownerOf(path), innerOf(path)]),
        BUTTON,
      ]
        .filter((ref) => !except.includes(`${ref.modulePath}:${ref.localName}`))
        .map((ref) => self(ref));
    const CARRIED_PATHS = ["src/a.tsx", "src/c.tsx", LIB];
    const previous = roster(1, {});
    /**
     * The derivation from `from`, how many modules it wrote directly (`emitted`, rows derived now
     * or read back), and how many of those it read back from an earlier derivation (`reused`).
     */
    const derive = (
      next: AuthoredSiteRoster,
      rows: readonly DeclarationCorrespondence[],
      carried: readonly string[] = CARRIED_PATHS,
      candidates: readonly AuthoredDeclarationCandidateEdge[] = [],
      from: AuthoredSiteRoster = previous,
      evidence: readonly VerifiedAuthoredSiteEvidenceEdge[] = [],
    ) => {
      const counts = new Map<string, number>();
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          // The first derivation's counts: under the audit the full match derives again.
          if (!counts.has(name)) counts.set(name, amount);
        },
        span: () => undefined,
        mark: () => undefined,
      };
      try {
        const result = deriveAuthoredSiteCorrespondence(
          input(from, next, evidence, rows, candidates, carried),
        );
        const reused = counts.get("atlas.authored-site-correspondence.modules-carried");
        const emitted = counts.get("atlas.authored-site-correspondence.modules-emitted");
        return {
          result,
          emitted: emitted === undefined ? undefined : emitted + (reused ?? 0),
          reused,
        };
      } finally {
        delete global.__karstWorkSinkV1;
      }
    };
    const rowAt = (
      result: ReturnType<typeof deriveAuthoredSiteCorrespondence>,
      modulePath: string,
      at: number,
    ) => paired(result, previous.rows.filter((row) => pathOf(row) === modulePath)[at]!.ref);

    test("the full-match audit is on", () => {
      expect(process.env["KARST_REUSE_ASSERT"]).toBe("assert");
    });

    test("one row array, or fresh arrays of equal rows as after a restart, emit alike", () => {
      const edited = { "src/b.tsx": "2" };
      const shared = derive(roster(2, edited, previous, CARRIED_PATHS), selfPairs());
      const fresh = derive(roster(2, edited), selfPairs());
      expect([shared.emitted, fresh.emitted]).toEqual([3, 3]);
      expect(JSON.stringify(fresh.result)).toBe(JSON.stringify(shared.result));
      // A binderless declaration around `inner` locks only on the carried lane, so `inner`'s chain
      // is unproved on the declaration lane and it breaks; its continuous pair still carries its block.
      expect(rowAt(fresh.result, "src/a.tsx", 2)).toMatchObject({
        kind: "break",
        evidence: { kind: "declaration" },
      });
      // Rows in ref order: Main's row, then Main's sites (the binderless row, `inner`, the fragment,
      // `<span/>`, `<Button/>`), then `inner`'s block.
      for (const at of [0, 1, 3, 4, 5, 6]) {
        expect(rowAt(fresh.result, "src/a.tsx", at)?.kind).toBe("preserve");
      }
      // In `c` no binderless row encloses `inner`: every row preserves.
      expect(
        fresh.result.rows.flatMap((row) =>
          "previous" in row && refPath(row.previous) === "src/c.tsx" ? [row.kind] : [],
        ),
      ).toEqual(["preserve", "preserve", "preserve", "preserve", "preserve"]);
    });

    test("a carried module's rows are read back while its parts and pairs stand", () => {
      const edited = { "src/b.tsx": "2" };
      const next = roster(2, edited, previous, CARRIED_PATHS);
      /** The same derivation over fresh row arrays, which read nothing back. */
      const cold = (rows: readonly DeclarationCorrespondence[]) => {
        const from = roster(1, {});
        const result = derive(
          roster(2, edited, from, CARRIED_PATHS),
          rows,
          CARRIED_PATHS,
          [],
          from,
        );
        expect(result.reused).toBe(0);
        return JSON.stringify(result.result);
      };
      derive(next, selfPairs());
      // Equal pairs in new objects: every carried module is read back.
      const warm = derive(next, selfPairs());
      expect([warm.emitted, warm.reused]).toEqual([3, 3]);
      expect(JSON.stringify(warm.result)).toBe(cold(selfPairs()));
      // The same parts with `c`'s `inner` pair turned into a break (`c` is then matched), or
      // removed (`c` writes `inner` and its block as removed and added): `c` derives again.
      const broken = [
        ...selfPairs(["src/c.tsx:inner"]),
        self(innerOf("src/c.tsx"), "explicit-break"),
      ];
      const unpaired = selfPairs(["src/c.tsx:inner"]);
      for (const [rows, emitted] of [
        [broken, 2],
        [unpaired, 3],
      ] as const) {
        const changed = derive(next, rows);
        expect([changed.emitted, changed.reused]).toEqual([emitted, 2]);
        expect(JSON.stringify(changed.result)).toBe(cold(rows));
        expect(JSON.stringify(changed.result)).not.toBe(JSON.stringify(warm.result));
      }
    });

    test("an evidence edge into an unchanged module matches it and reads the others back", () => {
      const edited = { "src/b.tsx": "2" };
      const fragmentOf = (of: AuthoredSiteRoster, modulePath: string) =>
        of.rows.find(
          (row) =>
            pathOf(row) === modulePath && row.kind === "element" && row.head.kind === "fragment",
        )!.ref;
      // A lineage witness inside `a`, and another inside `c`: each names one unchanged module.
      const edges = (from: AuthoredSiteRoster, to: AuthoredSiteRoster) =>
        [
          {
            kind: "lineage",
            previous: address(from, fragmentOf(from, "src/a.tsx")),
            next: address(to, fragmentOf(to, "src/a.tsx")),
            witnessId: canonical("aslw1_b3:", "e"),
          },
          {
            kind: "lineage",
            previous: address(from, fragmentOf(from, "src/c.tsx")),
            next: address(to, fragmentOf(to, "src/c.tsx")),
            witnessId: canonical("aslw1_b3:", "f"),
          },
        ] as const satisfies readonly VerifiedAuthoredSiteEvidenceEdge[];
      const next = roster(2, edited, previous, CARRIED_PATHS);
      derive(next, selfPairs());
      for (const [index, edge] of edges(previous, next).entries()) {
        const coldFrom = roster(1, {});
        const coldNext = roster(2, edited, coldFrom, CARRIED_PATHS);
        const warm = derive(next, selfPairs(), CARRIED_PATHS, [], previous, [edge]);
        // The named module is matched; the other carried module and the library are read back.
        expect([warm.emitted, warm.reused]).toEqual([2, 2]);
        expect(paired(warm.result, edge.previous.ref)).toMatchObject({
          evidence: { kind: edge.kind },
        });
        const cold = derive(coldNext, selfPairs(), CARRIED_PATHS, [], coldFrom, [
          edges(coldFrom, coldNext)[index]!,
        ]);
        expect(cold.reused).toBe(0);
        expect(JSON.stringify(warm.result)).toBe(JSON.stringify(cold.result));
      }
    });

    test("a carried path whose rows differ falls back to matching", () => {
      const { emitted } = derive(roster(2, { "src/b.tsx": "2", "src/c.tsx": "2" }), selfPairs());
      expect(emitted).toBe(2);
    });

    test("a head binding broken in another module falls back to matching", () => {
      const next = roster(2, { "src/b.tsx": "2", [LIB]: "2" }, previous, [
        "src/a.tsx",
        "src/c.tsx",
      ]);
      const { result, emitted } = derive(
        next,
        [...selfPairs(["src/lib.tsx:Button"]), self(BUTTON, "explicit-break")],
        ["src/a.tsx", "src/c.tsx"],
      );
      expect(emitted).toBe(1);
      expect(rowAt(result, "src/a.tsx", 5)).toMatchObject({
        kind: "break",
        evidence: { kind: "carried" },
      });
    });

    test("a row whose bindings have no pair, and every other row it encloses, is removed and added", () => {
      // As for a plain `const`, which no authored declaration kind classifies.
      const next = roster(2, { "src/b.tsx": "2" }, previous, CARRIED_PATHS);
      const { result, emitted } = derive(next, selfPairs(["src/c.tsx:Main"]));
      expect(emitted).toBe(3);
      // `inner` still locks on the declaration lane; its chain through `Main` is unproved. Rows in
      // ref order: `Main`'s row, `inner`, the fragment, `<span/>`, `inner`'s block.
      expect([0, 1, 2, 3, 4].map((at) => rowAt(result, "src/c.tsx", at)?.kind)).toEqual([
        "remove",
        "break",
        "remove",
        "remove",
        "remove",
      ]);
      expect(
        result.rows.filter((row) => row.kind === "add" && refPath(row.next) === "src/c.tsx"),
      ).toHaveLength(4);
    });

    test("a declaration candidate on a nested unpaired row falls back to matching", () => {
      // `c`'s `inner` has no pair; a candidate names it. Matched, its group stands in the report.
      const next = roster(2, { "src/b.tsx": "2" }, previous, CARRIED_PATHS);
      const { result, emitted } = derive(next, selfPairs(["src/c.tsx:inner"]), CARRIED_PATHS, [
        { previous: innerOf("src/c.tsx"), next: innerOf("src/c.tsx") },
      ]);
      expect(emitted).toBe(2);
      expect(result.ambiguity.groups.map((group) => group.rowKind)).toEqual(["declaration"]);
    });

    test("a declaration row paired across modules, either way, falls back to matching", () => {
      const next = roster(2, { "src/b.tsx": "2" }, previous, CARRIED_PATHS);
      const across = (from: string, to: string): DeclarationCorrespondence => ({
        previous: ownerOf(from),
        next: ownerOf(to),
        identity: "equal",
        evidence: "structural",
      });
      const except = ["src/b.tsx:Main", "src/c.tsx:Main"];
      const out = derive(next, [...selfPairs(except), across("src/c.tsx", "src/b.tsx")]);
      expect(out.emitted).toBe(2);
      expect(rowAt(out.result, "src/c.tsx", 0)).toMatchObject({
        kind: "break",
        next: { container: { kind: "module", modulePath: "src/b.tsx" } },
      });
      // `c`'s previous `Main` has no pair, but another module's binding pairs into its next one.
      const into = derive(next, [...selfPairs(except), across("src/b.tsx", "src/c.tsx")]);
      expect(into.emitted).toBe(2);
      expect(rowAt(into.result, "src/b.tsx", 0)).toMatchObject({
        kind: "break",
        next: { container: { kind: "module", modulePath: "src/c.tsx" } },
      });
    });

    test("a break whose pair is not continuous falls back to matching", () => {
      const next = roster(2, { "src/b.tsx": "2" }, previous, CARRIED_PATHS);
      const { result, emitted } = derive(next, [
        ...selfPairs(["src/a.tsx:inner"]),
        self(innerOf("src/a.tsx"), "stable-identity"),
      ]);
      expect(emitted).toBe(2);
      // The block under the unproved `inner` pairs on no lane.
      expect(rowAt(result, "src/a.tsx", 6)?.kind).toBe("remove");
    });

    test("a module on one side only is removed or added without matching", () => {
      const without = PATHS.filter((path) => path !== "src/b.tsx");
      const removed = derive(
        roster(2, {}, previous, CARRIED_PATHS, without),
        selfPairs(["src/b.tsx:Main", "src/b.tsx:inner"]),
      );
      expect(removed.emitted).toBe(4);
      expect(
        removed.result.rows
          .filter((row) => "previous" in row && refPath(row.previous) === "src/b.tsx")
          .map((row) => row.kind),
      ).toEqual(["remove", "remove", "remove", "remove", "remove", "remove"]);
      const from = roster(1, {}, undefined, [], without);
      const added = derive(
        roster(2, { "src/b.tsx": "7" }, from, CARRIED_PATHS),
        selfPairs(["src/b.tsx:Main", "src/b.tsx:inner"]),
        CARRIED_PATHS,
        [],
        from,
      );
      expect(added.emitted).toBe(4);
      expect(
        added.result.rows.filter((row) => row.kind === "add" && refPath(row.next) === "src/b.tsx"),
      ).toHaveLength(6);
    });

    test("a module on one side only whose declaration pairs across is matched", () => {
      const without = PATHS.filter((path) => path !== "src/b.tsx");
      const moved: DeclarationCorrespondence = {
        previous: ownerOf("src/b.tsx"),
        next: ownerOf("src/c.tsx"),
        identity: "equal",
        evidence: "structural",
      };
      const { result, emitted } = derive(
        roster(2, { "src/c.tsx": "8" }, previous, ["src/a.tsx", LIB], without),
        [...selfPairs(["src/b.tsx:Main", "src/b.tsx:inner", "src/c.tsx:Main"]), moved],
        ["src/a.tsx", LIB],
      );
      expect(emitted).toBe(2);
      expect(rowAt(result, "src/b.tsx", 0)).toMatchObject({
        kind: "break",
        next: { container: { kind: "module", modulePath: "src/c.tsx" } },
      });
      // Into a module on the next side only.
      const from = roster(1, {}, undefined, [], without);
      const into = derive(
        roster(2, { "src/c.tsx": "8" }, from, ["src/a.tsx", LIB]),
        [
          ...selfPairs(["src/b.tsx:Main", "src/b.tsx:inner", "src/c.tsx:Main"]),
          { ...moved, previous: ownerOf("src/c.tsx"), next: ownerOf("src/b.tsx") },
        ],
        ["src/a.tsx", LIB],
        [],
        from,
      );
      expect(into.emitted).toBe(2);
      expect(
        paired(into.result, from.rows.find((row) => pathOf(row) === "src/c.tsx")!.ref),
      ).toMatchObject({
        kind: "break",
        next: { container: { kind: "module", modulePath: "src/b.tsx" } },
      });
    });
  });

  test("refuses unsorted or repeated carried paths", () => {
    const previous = twins(1);
    const next = twins(2);
    for (const paths of [
      ["src/b.tsx", "src/a.tsx"],
      ["src/app.tsx", "src/app.tsx"],
    ]) {
      expect(() =>
        deriveAuthoredSiteCorrespondence(
          input(previous.roster, next.roster, [], declarations(), [], paths),
        ),
      ).toThrowError(expect.objectContaining({ reason: "invalid-evidence" }));
    }
  });
});

describe("unchanged source rows across a top-level index shift", () => {
  const MODULE = { kind: "module", modulePath: "src/app.tsx" } as const;
  const X = Object.freeze({
    scope: "module",
    modulePath: "src/app.tsx",
    localName: "x",
  } as const satisfies AuthoredDeclarationRef);
  type Top =
    | { readonly kind: "import" }
    | { readonly kind: "app" }
    | { readonly kind: "call"; readonly content: string }
    | { readonly kind: "if"; readonly content: string; readonly inner: string };

  type RowFields = AuthoredSiteRosterRow extends infer R
    ? R extends AuthoredSiteRosterRow
      ? Omit<R, "ref" | "span">
      : never
    : never;

  /** Named refs: `app`, `log`, `return`, and `<content>`, `<content>.block`, `<content>.inner` per top statement. */
  function sourceRoster(revision: string, top: readonly Top[]) {
    const rows: AuthoredSiteRosterRow[] = [];
    const names = new Map<string, AuthoredSiteRef>();
    const sites = new Map<string, number>();
    let cursor = 0;
    const add = (
      name: string,
      container: AuthoredSiteRef["container"],
      row: RowFields,
    ): AuthoredSiteRef => {
      const key = JSON.stringify(container);
      const site = sites.get(key) ?? 0;
      sites.set(key, site + 1);
      const ref = { container, siteId: `s${site}` };
      rows.push({ ...row, ref, span: { start: cursor, end: cursor + 1 } } as AuthoredSiteRosterRow);
      cursor += 2;
      names.set(name, ref);
      return ref;
    };
    top.forEach((statement, index) => {
      const path = [step("Module", "statement", index)];
      if (statement.kind === "import") {
        add("import", MODULE, {
          kind: "declaration",
          sourceParent: null,
          occurrencePath: path,
          contentId: canonical("b3:", "7"),
          nfKind: "ImportDecl",
          declarations: [X],
        });
      } else if (statement.kind === "app") {
        const app = add("app", MODULE, {
          kind: "declaration",
          sourceParent: null,
          occurrencePath: path,
          contentId: canonical("b3:", "1"),
          nfKind: "ComponentDecl",
          declarations: [APP],
        });
        const body = [...path, step("ComponentDecl", "body", 0)];
        const owned = (name: string, nfKind: "ExprStmt" | "Return", at: number, content: string) =>
          add(
            name,
            { kind: "declaration", declaration: APP },
            {
              kind: "statement",
              sourceParent: app,
              occurrencePath: [...body, step("Block", "statement", at)],
              contentId: canonical("b3:", content),
              nfKind,
            },
          );
        owned("log", "ExprStmt", 0, "2");
        owned("return", "Return", 1, "3");
      } else if (statement.kind === "call") {
        add(statement.content, MODULE, {
          kind: "statement",
          sourceParent: null,
          occurrencePath: path,
          contentId: canonical("b3:", statement.content),
          nfKind: "ExprStmt",
        });
      } else {
        const ifRef = add(statement.content, MODULE, {
          kind: "statement",
          sourceParent: null,
          occurrencePath: path,
          contentId: canonical("b3:", statement.content),
          nfKind: "If",
        });
        const blockPath = [...path, step("If", "consequent", 0)];
        const block = add(`${statement.content}.block`, MODULE, {
          kind: "block",
          sourceParent: ifRef,
          occurrencePath: blockPath,
          contentId: canonical("b3:", "9"),
        });
        add(`${statement.content}.inner`, MODULE, {
          kind: "statement",
          sourceParent: block,
          occurrencePath: [...blockPath, step("Block", "statement", 0)],
          contentId: canonical("b3:", statement.inner),
          nfKind: "ExprStmt",
        });
      }
    });
    const roster = programAuthoredSiteRosterV1({
      basis: {
        kind: "program",
        programId: "demo",
        revisionId: canonical("mpr1_b3:", revision),
        sourceId: canonical("b3:", revision),
      },
      rows,
    });
    return { roster, names };
  }

  function derive(
    previous: ReturnType<typeof sourceRoster>,
    next: ReturnType<typeof sourceRoster>,
  ) {
    return readVerifiedSourceAuthoredSiteCorrespondenceV1(
      recordMatch({
        previousRoster: previous.roster,
        nextRoster: next.roster,
        declarations: previous.names.has("app")
          ? [{ previous: APP, next: APP, identity: "equal", evidence: "exact-content" }]
          : [],
        declarationCandidates: [],
      }),
    );
  }

  const pairs = (
    facts: ReturnType<typeof derive>,
    previous: ReturnType<typeof sourceRoster>,
    next: ReturnType<typeof sourceRoster>,
  ) =>
    Object.fromEntries(
      [...previous.names].map(([name, ref]) => {
        const row = paired(facts, ref);
        return [name, row?.kind === "preserve" ? nameFor(next.names, row.next) : row?.kind];
      }),
    );

  test("an import inserted above keeps every unchanged statement and block lock", () => {
    const top: readonly Top[] = [
      { kind: "app" },
      { kind: "call", content: "a" },
      { kind: "if", content: "c", inner: "e" },
    ];
    const previous = sourceRoster("1", top);
    const next = sourceRoster("2", [{ kind: "import" }, ...top]);
    expect(next.names.get("a")).not.toEqual(previous.names.get("a"));
    expect(pairs(derive(previous, next), previous, next)).toEqual({
      app: "app",
      log: "log",
      return: "return",
      a: "a",
      c: "c",
      "c.block": "c.block",
      "c.inner": "c.inner",
    });
  });

  test("distinct sibling statements keep their own successors and equal ones stay unpaired", () => {
    const previous = sourceRoster("1", [
      { kind: "call", content: "a" },
      { kind: "call", content: "b" },
      { kind: "if", content: "c", inner: "e" },
      { kind: "if", content: "d", inner: "e" },
    ]);
    const next = sourceRoster("2", [
      { kind: "import" },
      { kind: "call", content: "b" },
      { kind: "call", content: "a" },
      { kind: "if", content: "c", inner: "e" },
      { kind: "if", content: "d", inner: "e" },
    ]);
    // Without the top-level index the two blocks and inner calls share one key, so neither pairs.
    expect(pairs(derive(previous, next), previous, next)).toEqual({
      a: "a",
      b: "b",
      c: "c",
      d: "d",
      "c.block": "remove",
      "c.inner": "remove",
      "d.block": "remove",
      "d.inner": "remove",
    });
    const twice = sourceRoster("3", [
      { kind: "call", content: "a" },
      { kind: "call", content: "a" },
    ]);
    const twiceNext = sourceRoster("4", [
      { kind: "import" },
      { kind: "call", content: "a" },
      { kind: "call", content: "a" },
    ]);
    expect(derive(twice, twiceNext).rows.filter((row) => row.kind === "preserve")).toEqual([]);
  });

  test("record matching reads unit row sets like whole rosters and names its records and step", () => {
    const top: readonly Top[] = [
      { kind: "app" },
      { kind: "call", content: "a" },
      { kind: "if", content: "c", inner: "e" },
    ];
    const previous = sourceRoster("1", top);
    const next = sourceRoster("2", [{ kind: "import" }, ...top]);
    const record = (digit: string) => canonical("b3:", digit) as NfRecordId;
    // A host holds only the unit rows and the issuer's roster ids: no head, no program basis.
    const rows = (roster: typeof previous.roster) => ({
      rosterId: roster.rosterId,
      rows: [...roster.rows],
    });
    const byRecords = (
      step: "accepted" | "candidate",
      transition = { previous: record("a"), next: record("b"), step },
    ) =>
      readVerifiedSourceAuthoredSiteCorrespondenceV1(
        deriveRecordAuthoredSiteCorrespondenceV1({
          previousRoster: rows(previous.roster),
          nextRoster: rows(next.roster),
          declarations: [
            { previous: APP, next: APP, identity: "equal", evidence: "exact-content" },
          ],
          declarationCandidates: [],
          transition,
        }),
      );
    const whole = derive(previous, next);
    for (const step of ["accepted", "candidate"] as const) {
      const facts = byRecords(step);
      expect({ rows: facts.rows, ambiguity: facts.ambiguity }).toEqual({
        rows: whole.rows,
        ambiguity: whole.ambiguity,
      });
      expect(facts).toMatchObject({
        previousRosterId: previous.roster.rosterId,
        nextRosterId: next.roster.rosterId,
        previousSourceId: record("a"),
        nextSourceId: record("b"),
        step,
      });
    }
    expect(() =>
      byRecords("accepted", {
        previous: "b3:short" as NfRecordId,
        next: record("b"),
        step: "accepted",
      }),
    ).toThrow(AuthoredSiteCorrespondenceError);
    expect(() =>
      byRecords("accepted", {
        previous: record("a"),
        next: record("b"),
        step: "preview" as "accepted",
      }),
    ).toThrow("unknown step");
  });

  test("a proof is readable only as retained", () => {
    const previous = sourceRoster("1", [{ kind: "app" }, { kind: "call", content: "a" }]);
    const next = sourceRoster("2", [{ kind: "app" }, { kind: "call", content: "a" }]);
    const proof = recordMatch({
      previousRoster: previous.roster,
      nextRoster: next.roster,
      declarations: [{ previous: APP, next: APP, identity: "equal", evidence: "exact-content" }],
      declarationCandidates: [],
    });
    expect(readVerifiedSourceAuthoredSiteCorrespondenceV1(proof)).toMatchObject({
      previousRosterId: previous.roster.rosterId,
      nextRosterId: next.roster.rosterId,
    });
    expect(() => readVerifiedSourceAuthoredSiteCorrespondenceV1({ ...proof })).toThrow(
      "retained matcher proof",
    );
  });
});

describe("import statement rows", () => {
  const MODULE = { kind: "module", modulePath: "src/app.tsx" } as const;
  const ref = (localName: string): AuthoredDeclarationRef =>
    Object.freeze({ scope: "module", modulePath: "src/app.tsx", localName });
  type Top =
    | { readonly kind: "import"; readonly locals: readonly string[]; readonly content: string }
    | { readonly kind: "local"; readonly name: string; readonly content: string }
    | { readonly kind: "app"; readonly head: string };

  /** Named refs: `import:<locals>`, `local:<name>`, `app` and `button` (its root element). */
  function sourceRoster(revision: string, top: readonly Top[]) {
    const rows: AuthoredSiteRosterRow[] = [];
    const names = new Map<string, AuthoredSiteRef>();
    top.forEach((statement, index) => {
      const ref = { container: MODULE, siteId: `s${index}` };
      const path = [step("Module", "statement", index)];
      const span = { start: index * 100, end: index * 100 + 50 };
      if (statement.kind === "import") {
        names.set(`import:${statement.locals.join(",")}`, ref);
        rows.push({
          kind: "declaration",
          ref,
          sourceParent: null,
          occurrencePath: path,
          span,
          contentId: canonical("b3:", statement.content),
          nfKind: "ImportDecl",
          declarations: statement.locals.map(refOf),
        });
      } else if (statement.kind === "local") {
        names.set(`local:${statement.name}`, ref);
        rows.push({
          kind: "declaration",
          ref,
          sourceParent: null,
          occurrencePath: path,
          span,
          contentId: canonical("b3:", statement.content),
          nfKind: "VarDecl",
          declarations: [refOf(statement.name)],
        });
      } else {
        names.set("app", ref);
        rows.push({
          kind: "declaration",
          ref,
          sourceParent: null,
          occurrencePath: path,
          span,
          contentId: canonical("b3:", "1"),
          nfKind: "ComponentDecl",
          declarations: [APP],
        });
        const button = {
          container: { kind: "declaration", declaration: APP } as const,
          siteId: "s0",
        };
        names.set("button", button);
        const inner = [
          step("ComponentDecl", "body", 0),
          step("Block", "statement", 0),
          step("Return", "value", 0),
        ];
        rows.push({
          kind: "element",
          ref: button,
          sourceParent: ref,
          occurrencePath: [...path, ...inner],
          contentId: canonical("b3:", "2"),
          span: { start: span.start + 10, end: span.start + 20 },
          head: { kind: "component", binding: refOf(statement.head) },
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: inner,
        });
      }
    });
    const roster = programAuthoredSiteRosterV1({
      basis: {
        kind: "program",
        programId: "demo",
        revisionId: canonical("mpr1_b3:", revision),
        sourceId: canonical("b3:", revision),
      },
      rows,
    });
    return { roster, names };
  }
  const refOf = ref;

  /** Bindings pair by name, as interpreter source origins derive them from two rosters. */
  function derive(
    previous: ReturnType<typeof sourceRoster>,
    next: ReturnType<typeof sourceRoster>,
  ) {
    const inventory = (roster: typeof previous.roster) =>
      new Map(
        roster.rows.flatMap((row) =>
          row.kind === "declaration"
            ? row.declarations.map((binding) => [binding.localName, { binding, row }] as const)
            : [],
        ),
      );
    const before = inventory(previous.roster);
    const after = inventory(next.roster);
    const declarations: DeclarationCorrespondence[] = [...before].flatMap(([name, old]) => {
      const fresh = after.get(name);
      if (fresh === undefined) return [];
      const kindChanged = old.row.nfKind !== fresh.row.nfKind;
      return [
        {
          previous: old.binding,
          next: fresh.binding,
          identity: kindChanged ? "break" : "equal",
          evidence: kindChanged
            ? "explicit-break"
            : old.row.contentId === fresh.row.contentId
              ? "exact-content"
              : "name-contract",
        },
      ];
    });
    return readVerifiedSourceAuthoredSiteCorrespondenceV1(
      recordMatch({
        previousRoster: previous.roster,
        nextRoster: next.roster,
        declarations,
        declarationCandidates: [],
      }),
    );
  }

  const pairs = (
    previous: ReturnType<typeof sourceRoster>,
    next: ReturnType<typeof sourceRoster>,
  ) => {
    const facts = derive(previous, next);
    return {
      previous: Object.fromEntries(
        [...previous.names].map(([name, at]) => {
          const row = paired(facts, at);
          return [
            name,
            row?.kind === "preserve" || row?.kind === "break"
              ? `${row.kind}:${nameFor(next.names, row.next)}`
              : row?.kind,
          ];
        }),
      ),
      added: facts.rows
        .flatMap((row) => (row.kind === "add" ? [nameFor(next.names, row.next)] : []))
        .sort(),
    };
  };

  test("adding a binding to an import keeps the statement and every element bound through it", () => {
    const previous = sourceRoster("1", [
      { kind: "import", locals: ["Button"], content: "a" },
      { kind: "app", head: "Button" },
    ]);
    const next = sourceRoster("2", [
      { kind: "import", locals: ["Button", "tick"], content: "b" },
      { kind: "app", head: "Button" },
    ]);
    expect(pairs(previous, next)).toEqual({
      previous: {
        "import:Button": "preserve:import:Button,tick",
        app: "preserve:app",
        button: "preserve:button",
      },
      added: [],
    });
    const row = paired(derive(previous, next), previous.names.get("import:Button")!);
    expect(row).toMatchObject({
      evidence: { kind: "declaration", pairs: [{ previous: ref("Button"), next: ref("Button") }] },
    });
  });

  test("removing a binding from an import keeps the statement", () => {
    const previous = sourceRoster("1", [
      { kind: "import", locals: ["Button", "tick"], content: "a" },
      { kind: "app", head: "Button" },
    ]);
    const next = sourceRoster("2", [
      { kind: "import", locals: ["Button"], content: "b" },
      { kind: "app", head: "Button" },
    ]);
    expect(pairs(previous, next).previous).toEqual({
      "import:Button,tick": "preserve:import:Button",
      app: "preserve:app",
      button: "preserve:button",
    });
  });

  test("an inserted import statement is added and reordered statements keep their pairs", () => {
    const previous = sourceRoster("1", [
      { kind: "import", locals: ["Button"], content: "a" },
      { kind: "import", locals: ["tick"], content: "b" },
      { kind: "app", head: "Button" },
    ]);
    const next = sourceRoster("2", [
      { kind: "import", locals: ["record"], content: "c" },
      { kind: "import", locals: ["tick"], content: "b" },
      { kind: "import", locals: ["Button"], content: "a" },
      { kind: "app", head: "Button" },
    ]);
    expect(pairs(previous, next)).toEqual({
      previous: {
        "import:Button": "preserve:import:Button",
        "import:tick": "preserve:import:tick",
        app: "preserve:app",
        button: "preserve:button",
      },
      added: ["import:record"],
    });
  });

  test("bindings that merge or split across import statements leave those rows unpaired, not refused", () => {
    const split = sourceRoster("1", [
      { kind: "import", locals: ["Button"], content: "a" },
      { kind: "import", locals: ["tick"], content: "b" },
      { kind: "app", head: "Button" },
    ]);
    const merged = sourceRoster("2", [
      { kind: "import", locals: ["Button", "tick"], content: "c" },
      { kind: "app", head: "Button" },
    ]);
    expect(pairs(split, merged)).toEqual({
      previous: {
        "import:Button": "remove",
        "import:tick": "remove",
        app: "preserve:app",
        button: "preserve:button",
      },
      added: ["import:Button,tick"],
    });
    const back = sourceRoster("3", [
      { kind: "import", locals: ["Button"], content: "a" },
      { kind: "import", locals: ["tick"], content: "b" },
      { kind: "app", head: "Button" },
    ]);
    expect(pairs(merged, back)).toEqual({
      previous: { "import:Button,tick": "remove", app: "preserve:app", button: "preserve:button" },
      added: ["import:Button", "import:tick"],
    });
  });

  test("a local that becomes an import binding is a remove plus an add; the import keeps its row", () => {
    const previous = sourceRoster("1", [
      { kind: "local", name: "tick", content: "d" },
      { kind: "import", locals: ["Button"], content: "a" },
      { kind: "app", head: "Button" },
    ]);
    const next = sourceRoster("2", [
      { kind: "import", locals: ["Button", "tick"], content: "b" },
      { kind: "app", head: "Button" },
    ]);
    expect(pairs(previous, next).previous).toEqual({
      "local:tick": "remove",
      "import:Button": "preserve:import:Button,tick",
      app: "preserve:app",
      button: "preserve:button",
    });
    expect(pairs(next, previous).previous).toEqual({
      "import:Button,tick": "preserve:import:Button",
      app: "preserve:app",
      button: "preserve:button",
    });
  });
});

describe("unnamed declaration rows in accepted matching", () => {
  // `App() { if (on) { const mode = …; const helper = () => { const inner = …; }; } }`: block-scoped
  // declarations name no declaration, so no declaration correspondence pairs them.
  const IN_APP = { kind: "declaration", declaration: APP } as const;
  const at = (siteId: number): AuthoredSiteRef => ({ container: IN_APP, siteId: `s${siteId}` });
  /** `statement` is the `if`'s index in App's body; `mode` is the `mode` row's content digit. */
  const blockRoster = (seq: number, options: { statement?: number; mode?: string } = {}) => {
    const body = [...declarationPath, step("ComponentDecl", "body", 0)];
    const ifPath = [...body, step("Block", "statement", options.statement ?? 0)];
    const block = [...ifPath, step("If", "consequent", 0)];
    const helper = [...block, step("Block", "statement", 1)];
    const arrowBody = [...helper, step("VarDecl", "initializer", 0), step("Arrow", "body", 0)];
    const span = (start: number, end: number) => ({ start, end });
    const unnamed = (
      site: number,
      parent: number,
      occurrencePath: readonly AuthoredNfPathStep[],
      content: string,
      range: readonly [number, number],
    ): AuthoredSiteRosterRow => ({
      kind: "declaration",
      ref: at(site),
      sourceParent: at(parent),
      occurrencePath,
      contentId: canonical("b3:", content),
      span: span(...range),
      nfKind: "VarDecl",
      declarations: [],
    });
    const app: AuthoredSiteRosterRow = {
      kind: "declaration",
      ref: { container: { kind: "module", modulePath: "src/app.tsx" }, siteId: "s0" },
      sourceParent: null,
      occurrencePath: declarationPath,
      contentId: canonical("b3:", "1"),
      span: span(0, 1_000),
      nfKind: "ComponentDecl",
      declarations: [APP],
    };
    return authoredSiteRoster({
      revision: 1,
      head: {
        sessionId: "session",
        walEpoch: "epoch",
        seq,
        projectId: canonical("npr2_b3:", seq === 1 ? "a" : "b"),
      },
      rows: [
        app,
        {
          kind: "block",
          ref: at(0),
          sourceParent: app.ref,
          occurrencePath: body,
          contentId: canonical("b3:", "2"),
          span: span(10, 990),
        },
        {
          kind: "statement",
          ref: at(1),
          sourceParent: at(0),
          occurrencePath: ifPath,
          contentId: canonical("b3:", "3"),
          span: span(20, 900),
          nfKind: "If",
        },
        {
          kind: "block",
          ref: at(2),
          sourceParent: at(1),
          occurrencePath: block,
          contentId: canonical("b3:", "4"),
          span: span(30, 890),
        },
        unnamed(3, 2, [...block, step("Block", "statement", 0)], options.mode ?? "c", [40, 60]),
        unnamed(4, 2, helper, "d", [70, 200]),
        {
          kind: "block",
          ref: at(5),
          sourceParent: at(4),
          occurrencePath: arrowBody,
          contentId: canonical("b3:", "5"),
          span: span(80, 190),
        },
        unnamed(6, 5, [...arrowBody, step("Block", "statement", 0)], "e", [90, 100]),
      ],
    });
  };
  const derive = (previous: AuthoredSiteRoster, next: AuthoredSiteRoster, identity?: "break") => {
    const result = deriveAuthoredSiteCorrespondence(
      input(
        previous,
        next,
        [],
        identity === undefined
          ? declarations()
          : [{ previous: APP, next: APP, identity, evidence: "name-contract" }],
      ),
    );
    return (site: number) => paired(result, at(site));
  };

  test("pairs an unchanged row and the rows its chain then admits, inside an edited owner too", () => {
    for (const identity of [undefined, "break"] as const) {
      const row = derive(blockRoster(1), blockRoster(2), identity);
      for (const site of [3, 4, 6])
        expect(row(site), `s${site}`).toMatchObject({
          kind: "preserve",
          next: at(site),
          evidence: { kind: "structural", rung: "equal-head" },
        });
    }
  });

  test("pairs a moved row, and leaves a changed one unpaired", () => {
    const changed = derive(blockRoster(1), blockRoster(2, { mode: "f" }));
    expect(changed(3)).toEqual({ kind: "remove", previous: at(3) });
    expect(changed(4)).toMatchObject({ kind: "preserve" });
    // A statement inserted before the block moves it; position is not part of the key.
    const moved = derive(blockRoster(1), blockRoster(2, { statement: 1 }));
    for (const site of [3, 4, 6]) expect(moved(site)?.kind, `s${site}`).toBe("preserve");
  });

  test("leaves a content repeated within the owner unpaired, never falling back to position", () => {
    // `mode` takes `helper`'s content on one side: `helper`'s key is held twice there.
    const added = derive(blockRoster(1), blockRoster(2, { mode: "d" }));
    for (const site of [3, 4, 6]) expect(added(site)?.kind, `s${site}`).toBe("remove");
    // Held twice on both sides, at unchanged positions: still unpaired, as two swapped equal
    // blocks would be.
    const twice = derive(blockRoster(1, { mode: "d" }), blockRoster(2, { mode: "d" }));
    for (const site of [3, 4, 6]) expect(twice(site)?.kind, `s${site}`).toBe("remove");
  });

  test("record matching keeps its statement and block rule", () => {
    const roster = blockRoster(1);
    const result = recordMatch({
      previousRoster: roster,
      nextRoster: roster,
      declarations: declarations(),
      declarationCandidates: [],
    });
    const rows = readVerifiedSourceAuthoredSiteCorrespondenceV1(result).rows;
    const of = (site: number) =>
      rows.find(
        (row) =>
          "previous" in row &&
          row.previous.siteId === `s${site}` &&
          row.previous.container.kind === "declaration",
      );
    expect(of(3)).toMatchObject({ kind: "remove" });
    expect(of(1)).toMatchObject({ kind: "preserve" });
  });
});
