import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  asReleaseImageId,
  authoredSiteRoster,
  certifiedSourceTargetV1,
  deriveDirectProjectCorrespondenceV3,
  type AuthoredDeclarationRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
} from "@karst/atlas";
import type { ClientRevisionPublicationOwnerV1 } from "@karst/authoring/project-session";

import { deriveCurrentClientApplicationPlanV1 } from "../src/current-client-application-plan.js";

const id = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const APP = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "App",
} as const satisfies AuthoredDeclarationRef);
const CHILD = Object.freeze({
  scope: "module",
  modulePath: "src/app.tsx",
  localName: "Child",
} as const satisfies AuthoredDeclarationRef);
const declarationRef = (siteId: string) => ({
  container: { kind: "module" as const, modulePath: "src/app.tsx" },
  siteId,
});
const elementRef = Object.freeze({
  container: { kind: "declaration" as const, declaration: APP },
  siteId: "s0",
});

function roster(seq: number, digit: string): AuthoredSiteRoster {
  const declarationPath = [{ parentKind: "Module", role: "statement", index: 0 }] as const;
  const childDeclarationPath = [{ parentKind: "Module", role: "statement", index: 1 }] as const;
  const elementPath = [
    ...declarationPath,
    { parentKind: "ComponentDecl", role: "body", index: 2 },
    { parentKind: "Block", role: "statement", index: 0 },
    { parentKind: "Return", role: "value", index: 0 },
  ] as const;
  const rows: readonly AuthoredSiteRosterRow[] = [
    {
      kind: "declaration",
      ref: declarationRef("s0"),
      sourceParent: null,
      occurrencePath: declarationPath,
      contentId: id("b3:", "1"),
      span: { start: 0, end: 100 },
      nfKind: "ComponentDecl",
      declarations: [APP],
    },
    {
      kind: "declaration",
      ref: declarationRef("s1"),
      sourceParent: null,
      occurrencePath: childDeclarationPath,
      contentId: id("b3:", "2"),
      span: { start: 101, end: 180 },
      nfKind: "ComponentDecl",
      declarations: [CHILD],
    },
    {
      kind: "element",
      ref: elementRef,
      sourceParent: declarationRef("s0"),
      occurrencePath: elementPath,
      contentId: id("b3:", "3"),
      span: { start: 20, end: 40 },
      head: { kind: "component", binding: CHILD },
      syntacticParent: null,
      attributes: { literal: [], nonLiteral: false },
      childPath: elementPath.slice(declarationPath.length),
    },
  ];
  return authoredSiteRoster({
    revision: 1,
    head: {
      sessionId: "session",
      walEpoch: "epoch",
      seq,
      projectId: id("npr2_b3:", digit),
    },
    rows,
  });
}

function publication(
  sourceRoster: AuthoredSiteRoster,
  runtimePath: readonly { readonly kind: "site"; readonly site: string }[],
  contentId = id("b3:", "3"),
) {
  return Object.freeze({
    authoredSiteBindings: Object.freeze([
      Object.freeze({
        ref: elementRef,
        contentId,
        head: sourceRoster.rows.find(
          (row): row is Extract<typeof row, { kind: "element" }> => row.kind === "element",
        )!.head,
        declarationSlot: "src/app.tsx#App",
        runtimePath: Object.freeze(runtimePath),
      }),
    ]),
  }) as unknown as ClientRevisionPublicationOwnerV1;
}

describe("deriveCurrentClientApplicationPlanV1", () => {
  it("downgrades a source-preserved wrap or unwrap to disposal and fresh initialization", async () => {
    const previousRoster = roster(0, "a");
    const currentRoster = roster(1, "b");
    const declarations = [
      {
        previous: APP,
        next: APP,
        identity: "equal" as const,
        evidence: "stable-identity" as const,
      },
      {
        previous: CHILD,
        next: CHILD,
        identity: "equal" as const,
        evidence: "stable-identity" as const,
      },
    ];
    const { correspondence } = await deriveDirectProjectCorrespondenceV3({
      previousRoster,
      nextRoster: currentRoster,
      declarations,
      declarationCandidates: [],
      carriedModulePaths: [],
      retainedEvidence: [],
    });
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: currentRoster.head,
      acceptedRevisionId: id("apr2_b3:", "4"),
      acceptedTransitionId: id("apt3_b3:", "5"),
      correspondenceId: correspondence.correspondenceId,
      rosterId: currentRoster.rosterId,
    });

    const plan = deriveCurrentClientApplicationPlanV1({
      sourceTarget,
      imageId: asReleaseImageId(id("b3:", "6")),
      predecessorImageId: asReleaseImageId(id("b3:", "7")),
      current: publication(currentRoster, [
        { kind: "site", site: "s0" },
        { kind: "site", site: "s1" },
      ]),
      currentRoster,
      previous: publication(previousRoster, [{ kind: "site", site: "s0" }]),
      previousRoster,
      correspondence,
    });

    expect(plan.renames).toEqual([]);
    expect(plan.disposals).toEqual([
      {
        path: [{ kind: "site", site: "s0" }],
        declarationSlot: "src/app.tsx#App",
      },
    ]);
    expect(plan.bindings[0]?.runtimePath).toEqual([
      { kind: "site", site: "s0" },
      { kind: "site", site: "s1" },
    ]);
  });

  it("stamps equal source facts at the current head and refuses a stale content id", () => {
    const staleRoster = roster(0, "a");
    const currentRoster = roster(0, "b");
    const sourceTarget = certifiedSourceTargetV1({
      revision: 1,
      head: currentRoster.head,
      acceptedRevisionId: id("apr2_b3:", "4"),
      acceptedTransitionId: id("apt3_b3:", "5"),
      rosterId: currentRoster.rosterId,
    });

    const opening = deriveCurrentClientApplicationPlanV1({
      sourceTarget,
      imageId: asReleaseImageId(id("b3:", "6")),
      predecessorImageId: null,
      current: publication(currentRoster, [{ kind: "site", site: "s0" }]),
      currentRoster,
    });
    expect(opening.bindings[0]!.address.rosterId).toBe(currentRoster.rosterId);

    expect(
      deriveCurrentClientApplicationPlanV1({
        sourceTarget,
        imageId: asReleaseImageId(id("b3:", "6")),
        predecessorImageId: null,
        current: publication(staleRoster, [{ kind: "site", site: "s0" }]),
        currentRoster,
      }).bindings[0]!.address.rosterId,
    ).toBe(currentRoster.rosterId);

    expect(() =>
      deriveCurrentClientApplicationPlanV1({
        sourceTarget,
        imageId: asReleaseImageId(id("b3:", "6")),
        predecessorImageId: null,
        current: publication(staleRoster, [{ kind: "site", site: "s0" }], id("b3:", "8")),
        currentRoster,
      }),
    ).toThrow(/binding differs from its roster row/);
  });

  it("pairs a row placed twice per placement after the placing declaration is edited", async () => {
    // App places Child in a <section> and an <aside>; Child renders <Leaf />. App is edited, so its
    // runtime tokens shift (s9, s10 -> s10, s11), and a third placement appears in a <footer>.
    const LEAF = Object.freeze({
      scope: "module",
      modulePath: "src/app.tsx",
      localName: "Leaf",
    } as const satisfies AuthoredDeclarationRef);
    const step = (parentKind: string, role: string, index: number) =>
      ({ parentKind, role, index }) as AuthoredSiteRosterRow["occurrencePath"][number];
    const declarationRow = (
      index: number,
      declaration: AuthoredDeclarationRef,
    ): AuthoredSiteRosterRow => ({
      kind: "declaration",
      ref: declarationRef(`s${index}`),
      sourceParent: null,
      occurrencePath: [step("Module", "statement", index)],
      contentId: id("b3:", String(index + 1)),
      span: { start: index * 1_000, end: index * 1_000 + 900 },
      nfKind: "ComponentDecl",
      declarations: [declaration],
    });
    const rootPath = (index: number) => [
      step("Module", "statement", index),
      step("ComponentDecl", "body", 2),
      step("Block", "statement", 0),
      step("Return", "value", 0),
    ];
    const appSite = (siteId: string) => ({
      container: { kind: "declaration" as const, declaration: APP },
      siteId,
    });
    const leafSite = {
      container: { kind: "declaration" as const, declaration: CHILD },
      siteId: "s0",
    };
    const placing = (seq: number, digit: string, wrappers: readonly string[]) => {
      const root = appSite("s0");
      const rows: AuthoredSiteRosterRow[] = [
        declarationRow(0, APP),
        declarationRow(1, CHILD),
        declarationRow(2, LEAF),
        {
          kind: "element",
          ref: root,
          sourceParent: declarationRef("s0"),
          occurrencePath: rootPath(0),
          contentId: id("b3:", "a"),
          span: { start: 10, end: 800 },
          head: { kind: "fragment" },
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: rootPath(0).slice(1),
        },
        {
          kind: "element",
          ref: leafSite,
          sourceParent: declarationRef("s1"),
          occurrencePath: rootPath(1),
          contentId: id("b3:", "b"),
          span: { start: 1_010, end: 1_020 },
          head: { kind: "component", binding: LEAF },
          syntacticParent: null,
          attributes: { literal: [], nonLiteral: false },
          childPath: rootPath(1).slice(1),
        },
      ];
      wrappers.forEach((tag, index) => {
        const wrapperPath = [...rootPath(0), step("Fragment", "content", index)];
        const wrapper = appSite(`s${index * 2 + 1}`);
        const usage = appSite(`s${index * 2 + 2}`);
        rows.push(
          {
            kind: "element",
            ref: wrapper,
            sourceParent: root,
            occurrencePath: wrapperPath,
            contentId: id("b3:", "c"),
            span: { start: 20 + index * 100, end: 90 + index * 100 },
            head: { kind: "intrinsic", tag },
            syntacticParent: root,
            attributes: { literal: [], nonLiteral: false },
            childPath: [wrapperPath.at(-1)!],
          },
          {
            kind: "element",
            ref: usage,
            sourceParent: wrapper,
            occurrencePath: [...wrapperPath, step("Element", "content", 3)],
            contentId: id("b3:", "d"),
            span: { start: 30 + index * 100, end: 40 + index * 100 },
            head: { kind: "component", binding: CHILD },
            syntacticParent: wrapper,
            attributes: { literal: [], nonLiteral: false },
            childPath: [step("Element", "content", 3)],
          },
        );
      });
      return authoredSiteRoster({
        revision: 1,
        head: { sessionId: "session", walEpoch: "epoch", seq, projectId: id("npr2_b3:", digit) },
        rows,
      });
    };
    const bindings = (value: AuthoredSiteRoster, tokens: readonly string[]) =>
      Object.freeze({
        authoredSiteBindings: Object.freeze(
          tokens.flatMap((token, index) => {
            const usage = value.rows.find(
              (row) =>
                row.kind === "element" &&
                JSON.stringify(row.ref) === JSON.stringify(appSite(`s${index * 2 + 2}`)),
            )!;
            const leaf = value.rows.find(
              (row) => JSON.stringify(row.ref) === JSON.stringify(leafSite),
            )!;
            const binding = (
              row: AuthoredSiteRosterRow,
              slot: string,
              runtimePath: readonly string[],
            ) =>
              Object.freeze({
                ref: row.ref,
                contentId: row.contentId,
                head: row.kind === "element" ? row.head : undefined,
                declarationSlot: slot,
                runtimePath: Object.freeze(
                  runtimePath.map((site) => Object.freeze({ kind: "site" as const, site })),
                ),
              });
            return [
              binding(usage, "src/app.tsx#App", [token]),
              binding(leaf, "src/app.tsx#Child", [token, "s0"]),
            ];
          }),
        ),
      }) as unknown as ClientRevisionPublicationOwnerV1;

    const previousRoster = placing(0, "a", ["section", "aside"]);
    const currentRoster = placing(1, "b", ["section", "aside", "footer"]);
    const declarations = [
      { previous: APP, next: APP, identity: "break" as const, evidence: "name-contract" as const },
      {
        previous: CHILD,
        next: CHILD,
        identity: "equal" as const,
        evidence: "exact-content" as const,
      },
      {
        previous: LEAF,
        next: LEAF,
        identity: "equal" as const,
        evidence: "exact-content" as const,
      },
    ];
    const basis = {
      kind: "direct" as const,
      previousRoster,
      nextRoster: currentRoster,
      declarations,
      declarationCandidates: [],
      carriedModulePaths: [],
      retainedEvidence: [],
    };
    const { correspondence } = await deriveDirectProjectCorrespondenceV3(basis);
    const plan = deriveCurrentClientApplicationPlanV1({
      sourceTarget: certifiedSourceTargetV1({
        revision: 1,
        head: currentRoster.head,
        acceptedRevisionId: id("apr2_b3:", "4"),
        acceptedTransitionId: id("apt3_b3:", "5"),
        correspondenceId: correspondence.correspondenceId,
        rosterId: currentRoster.rosterId,
      }),
      imageId: asReleaseImageId(id("b3:", "6")),
      predecessorImageId: asReleaseImageId(id("b3:", "7")),
      current: bindings(currentRoster, ["s10", "s11", "s12"]),
      currentRoster,
      previous: bindings(previousRoster, ["s9", "s10"]),
      previousRoster,
      correspondence,
    });
    const path = (...sites: string[]) => sites.map((site) => ({ kind: "site", site }));
    // Each placement keeps its own instances; the added placement disposes nothing.
    expect(plan.disposals).toEqual([]);
    expect(plan.renames).toHaveLength(4);
    expect(plan.renames).toEqual(
      expect.arrayContaining([
        { from: path("s9"), to: path("s10"), declarationSlot: "src/app.tsx#App" },
        { from: path("s10"), to: path("s11"), declarationSlot: "src/app.tsx#App" },
        { from: path("s10", "s0"), to: path("s11", "s0"), declarationSlot: "src/app.tsx#Child" },
        { from: path("s9", "s0"), to: path("s10", "s0"), declarationSlot: "src/app.tsx#Child" },
      ]),
    );
  });
});
