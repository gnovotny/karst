import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, it } from "vitest";

import {
  asReleaseImageId,
  authoredSiteRoster,
  certifiedSourceTargetV1,
  deriveDirectProjectCorrespondenceV3,
  type AuthoredDeclarationRef,
  type AuthoredSiteRef,
  type AuthoredSiteRoster,
  type AuthoredSiteRosterRow,
  type CertifiedSourceTargetV1,
  type DeclarationCorrespondence,
  type RuntimeSignalPlanV1,
  type SlotId,
  type DirectProjectCorrespondenceV3,
} from "@karst/atlas";
import type { SignalContinuityDefinitionFacts } from "@karst/nf-effects";

import {
  deriveRuntimeSignalPlanV1,
  type RuntimeSignalPlanDerivationInputV1,
} from "../src/runtime-signal-plan-derivation";

const id = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;

const MODULE = "src/app.tsx";
const FP_A = id("b3:", "a") as `b3:${string}`;
const FP_B = id("b3:", "b") as `b3:${string}`;
const IMAGE = asReleaseImageId(id("b3:", "6"));
const PREDECESSOR_IMAGE = asReleaseImageId(id("b3:", "7"));

type SignalFacts = RuntimeSignalPlanDerivationInputV1["current"]["signalFacts"];
type EmittedOrigin = SignalFacts["origins"][number];
type EmittedLink = SignalFacts["links"][number];
type EmittedBindings = RuntimeSignalPlanDerivationInputV1["current"]["authoredSiteBindings"];

/** One `const [x, setX] = createSignal(...)` statement inside one component. */
interface DeclSpec {
  readonly local: string;
  readonly nfKind?: "VarDecl" | "FuncDecl";
}

interface ComponentSpec {
  readonly name: string;
  /** NF kind of the component's OWN declaration row. Defaults to `ComponentDecl`. */
  readonly nfKind?: "ComponentDecl" | "FuncDecl";
  readonly decls: readonly DeclSpec[];
}

const moduleRef = (localName: string): AuthoredDeclarationRef => ({
  scope: "module",
  modulePath: MODULE,
  localName,
});
const componentRef = (componentName: string, localName: string): AuthoredDeclarationRef => ({
  scope: "component",
  modulePath: MODULE,
  componentName,
  localName,
});

const componentSiteRef = (index: number): AuthoredSiteRef => ({
  container: { kind: "module", modulePath: MODULE },
  siteId: `s${index}`,
});
const declSiteRef = (component: string, index: number): AuthoredSiteRef => ({
  container: { kind: "declaration", declaration: moduleRef(component) },
  siteId: `s${index}`,
});

/**
 * Build a roster of module-level components, each holding statement-level
 * declaration rows in source order. That is the exact shape a tagged
 * `createSignal` sits in: a statement row nested under its component row.
 */
function roster(
  seq: number,
  digit: string,
  components: readonly ComponentSpec[],
): AuthoredSiteRoster {
  const rows: AuthoredSiteRosterRow[] = [];
  components.forEach((component, index) => {
    rows.push({
      kind: "declaration",
      ref: componentSiteRef(index),
      sourceParent: null,
      occurrencePath: [{ parentKind: "Module", role: "statement", index }],
      contentId: id("b3:", "1"),
      span: { start: index * 1000, end: index * 1000 + 900 },
      nfKind: component.nfKind ?? "ComponentDecl",
      declarations: [moduleRef(component.name)],
    });
    component.decls.forEach((decl, position) => {
      rows.push({
        kind: "declaration",
        ref: declSiteRef(component.name, position),
        sourceParent: componentSiteRef(index),
        occurrencePath: [
          { parentKind: "Module", role: "statement", index },
          { parentKind: "ComponentDecl", role: "body", index: 2 },
          { parentKind: "Block", role: "statement", index: position },
        ],
        contentId: id("b3:", "2"),
        span: { start: index * 1000 + position * 10, end: index * 1000 + position * 10 + 5 },
        nfKind: decl.nfKind ?? "VarDecl",
        declarations: [componentRef(component.name, decl.local)],
      });
    });
  });
  return authoredSiteRoster({
    revision: 1,
    head: { sessionId: "session", walEpoch: "epoch", seq, projectId: id("npr2_b3:", digit) },
    rows,
  });
}

async function match(
  previousRoster: AuthoredSiteRoster,
  nextRoster: AuthoredSiteRoster,
  declarations: readonly DeclarationCorrespondence[],
): Promise<DirectProjectCorrespondenceV3> {
  return (
    await deriveDirectProjectCorrespondenceV3({
      previousRoster,
      nextRoster,
      declarations,
      declarationCandidates: [],
      carriedModulePaths: [],
      retainedEvidence: [],
    })
  ).correspondence;
}

const equalDeclaration = (
  previous: AuthoredDeclarationRef,
  next: AuthoredDeclarationRef,
  identity: "equal" | "break" = "equal",
): DeclarationCorrespondence => ({ previous, next, identity, evidence: "stable-identity" });

/** An identity break with the evidence the certifier actually recorded. */
const brokenDeclaration = (
  previous: AuthoredDeclarationRef,
  next: AuthoredDeclarationRef,
  evidence: DeclarationCorrespondence["evidence"],
): DeclarationCorrespondence => ({ previous, next, identity: "break", evidence });

function sourceTargetFor(
  currentRoster: AuthoredSiteRoster,
  correspondence?: DirectProjectCorrespondenceV3,
): CertifiedSourceTargetV1 {
  return certifiedSourceTargetV1({
    revision: 1,
    head: currentRoster.head,
    acceptedRevisionId: id("apr2_b3:", "4"),
    acceptedTransitionId: id("apt3_b3:", "5"),
    ...(correspondence === undefined ? {} : { correspondenceId: correspondence.correspondenceId }),
    rosterId: currentRoster.rosterId,
  });
}

function origin(input: {
  readonly roster: AuthoredSiteRoster;
  readonly component: string;
  readonly position: number;
  readonly originId: string;
  readonly fingerprint?: `b3:${string}` | null;
  readonly transferable?: boolean;
}): EmittedOrigin {
  return {
    originId: input.originId,
    declarationSlot: `${MODULE}#${input.component}`,
    declaration: {
      ref: declSiteRef(input.component, input.position),
      contentId: input.roster.rows.find(
        (row) =>
          row.ref.siteId === declSiteRef(input.component, input.position).siteId &&
          JSON.stringify(row.ref.container) ===
            JSON.stringify(declSiteRef(input.component, input.position).container),
      )!.contentId,
    },
    fingerprint: input.fingerprint === undefined ? FP_A : input.fingerprint,
    transferable: input.transferable ?? true,
  };
}

const facts = (over: Partial<SignalFacts> = {}): SignalFacts => ({
  origins: over.origins ?? [],
  links: over.links ?? [],
  untagged: over.untagged ?? [],
});

const proven = (
  over: Partial<SignalContinuityDefinitionFacts> = {},
): SignalContinuityDefinitionFacts => ({ childrenReadOnce: over.childrenReadOnce ?? true });

function derive(input: {
  readonly currentRoster: AuthoredSiteRoster;
  readonly current: SignalFacts;
  readonly currentBindings?: EmittedBindings;
  readonly currentAttributes?: RuntimeSignalPlanDerivationInputV1["current"]["authoredSiteAttributes"];
  readonly receiverFacts?: ReadonlyMap<SlotId, SignalContinuityDefinitionFacts>;
  readonly previousRoster?: AuthoredSiteRoster;
  readonly previous?: { readonly signalFacts?: SignalFacts };
  readonly previousBindings?: EmittedBindings;
  readonly correspondence?: DirectProjectCorrespondenceV3;
}): RuntimeSignalPlanV1 {
  return deriveRuntimeSignalPlanV1({
    sourceTarget: sourceTargetFor(input.currentRoster, input.correspondence),
    imageId: IMAGE,
    predecessorImageId: input.previous === undefined ? null : PREDECESSOR_IMAGE,
    current: {
      signalFacts: input.current,
      receiverFacts: input.receiverFacts ?? new Map(),
      authoredSiteBindings: input.currentBindings ?? [],
      authoredSiteAttributes: input.currentAttributes ?? [],
    },
    currentRoster: input.currentRoster,
    ...(input.previous === undefined
      ? {}
      : {
          previous: {
            ...input.previous,
            ...(input.previousBindings === undefined
              ? {}
              : { authoredSiteBindings: input.previousBindings }),
          },
          previousRoster: input.previousRoster!,
          correspondence: input.correspondence!,
        }),
  });
}

const predecessorOf = (plan: RuntimeSignalPlanV1, originId: string) =>
  plan.origins.find((row) => row.originId === originId)?.predecessor;

describe("deriveRuntimeSignalPlanV1 origins", () => {
  it("refuses an emitted origin whose content id disagrees with the roster", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const emitted = origin({
      roster: currentRoster,
      component: "Editor",
      position: 0,
      originId: "o0",
    });
    expect(() =>
      derive({
        currentRoster,
        current: facts({
          origins: [
            {
              ...emitted,
              declaration: {
                ...emitted.declaration,
                contentId: id("b3:", "9"),
              },
            },
          ],
        }),
      }),
    ).toThrow(/signal origin differs from its roster row/);
  });

  it("refuses static attributes that name a non-element roster row", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [] }]);
    const row = currentRoster.rows[0]!;
    expect(() =>
      derive({
        currentRoster,
        current: facts(),
        currentAttributes: [
          {
            ref: row.ref,
            contentId: row.contentId,
            head: { kind: "intrinsic", tag: "div" },
            staticAttributes: id("b3:", "8"),
          },
        ],
      }),
    ).toThrow(/static attributes differ from their roster row/);
  });

  it("pairs through the preserve row, not by binder name or creation order", async () => {
    // `draft` is renamed to `value` and a second signal is inserted ABOVE it.
    // Creation order now says previous[0] is `count`; the binder name says
    // nothing pairs. Only the certified preserve row says `draft` -> `value`.
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [
      {
        name: "Editor",
        decls: [{ local: "count" }, { local: "value" }],
      },
    ]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "value")),
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      current: facts({
        origins: [
          origin({
            roster: currentRoster,
            component: "Editor",
            position: 0,
            originId: "o-count",
            fingerprint: FP_B,
          }),
          origin({ roster: currentRoster, component: "Editor", position: 1, originId: "o-value" }),
        ],
      }),
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
    });

    expect(predecessorOf(plan, "o-value")).toEqual({
      kind: "preserved",
      originId: "o-draft",
      declarationSlot: `${MODULE}#Editor`,
    });
    // The inserted signal has no predecessor at all; a creation-order matcher
    // would have handed it `o-draft`'s state.
    expect(predecessorOf(plan, "o-count")).toEqual({ kind: "none", reason: "unmatched-target" });
  });

  it("refuses transfer when a fingerprint is unequal or null", async () => {
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);
    const previous = {
      signalFacts: facts({
        origins: [
          origin({ roster: previousRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    };

    const unequal = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous,
      current: facts({
        origins: [
          origin({
            roster: currentRoster,
            component: "Editor",
            position: 0,
            originId: "o-draft",
            fingerprint: FP_B,
          }),
        ],
      }),
    });
    expect(predecessorOf(unequal, "o-draft")).toEqual({
      kind: "none",
      reason: "state-incompatible",
    });

    const unknown = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous,
      current: facts({
        origins: [
          origin({
            roster: currentRoster,
            component: "Editor",
            position: 0,
            originId: "o-draft",
            fingerprint: null,
          }),
        ],
      }),
    });
    expect(predecessorOf(unknown, "o-draft")).toEqual({
      kind: "none",
      reason: "state-incompatible",
    });
  });

  it("refuses a declaration that was added rather than preserved", async () => {
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [
      {
        name: "Editor",
        decls: [{ local: "draft" }, { local: "extra" }],
      },
    ]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
          origin({ roster: currentRoster, component: "Editor", position: 1, originId: "o-extra" }),
        ],
      }),
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
    });
    expect(predecessorOf(plan, "o-draft")).toMatchObject({ kind: "preserved" });
    expect(predecessorOf(plan, "o-extra")).toEqual({ kind: "none", reason: "unmatched-target" });
  });

  it("refuses two tagged origins in one declaration row on either side", async () => {
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);
    const one = origin({
      roster: previousRoster,
      component: "Editor",
      position: 0,
      originId: "o-draft",
    });

    const twoCurrent = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: { signalFacts: facts({ origins: [one] }) },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-left" }),
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-right" }),
        ],
      }),
    });
    expect(predecessorOf(twoCurrent, "o-left")).toEqual({
      kind: "none",
      reason: "unmatched-target",
    });
    expect(predecessorOf(twoCurrent, "o-right")).toEqual({
      kind: "none",
      reason: "unmatched-target",
    });

    const twoPrevious = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            one,
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-second",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(twoPrevious, "o-draft")).toEqual({
      kind: "none",
      reason: "unmatched-target",
    });
  });

  it("refuses a preserved row whose declaration kind changed", async () => {
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [
      {
        name: "Editor",
        decls: [{ local: "draft", nfKind: "FuncDecl" }],
      },
    ]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({ kind: "none", reason: "kind-incompatible" });
  });

  it("refuses a preserved row whose ENCLOSING declaration kind changed", async () => {
    // The signal's own statement row is untouched (`VarDecl` on both sides) and
    // its fingerprint agrees; only `Editor` itself stopped being a component. A
    // kind check that only ran at the leaf would miss this and still grant the
    // instance's live state to a declaration that is no longer a component.
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [
      {
        name: "Editor",
        nfKind: "FuncDecl",
        decls: [{ local: "draft" }],
      },
    ]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({ kind: "none", reason: "kind-incompatible" });
  });

  it("blocks transfer when the enclosing declaration is not preserved", async () => {
    // `Editor`'s identity breaks; `Sidebar` beside it does not. The broken
    // component's signal resets even though its own statement row pairs.
    const previousRoster = roster(0, "a", [
      { name: "Editor", decls: [{ local: "draft" }] },
      { name: "Sidebar", decls: [{ local: "open" }] },
    ]);
    const currentRoster = roster(1, "b", [
      { name: "Editor", decls: [{ local: "draft" }] },
      { name: "Sidebar", decls: [{ local: "open" }] },
    ]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor"), "break"),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
      equalDeclaration(moduleRef("Sidebar"), moduleRef("Sidebar")),
      equalDeclaration(componentRef("Sidebar", "open"), componentRef("Sidebar", "open")),
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
            origin({
              roster: previousRoster,
              component: "Sidebar",
              position: 0,
              originId: "o-open",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
          origin({ roster: currentRoster, component: "Sidebar", position: 0, originId: "o-open" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({
      kind: "none",
      reason: "explicit-policy-reset",
    });
    expect(predecessorOf(plan, "o-open")).toMatchObject({ kind: "preserved" });
  });

  it("keeps a body edit continuous: a name-contract break still transfers", async () => {
    // Name contract: `Editor` is edited, so the certifier breaks its row and every row
    // under it, with `declaration` evidence. Both pairs name the same
    // declaration in the same scope, so the signal's state still transfers;
    // requiring `preserve` here would make every ordinary body edit reset.
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      brokenDeclaration(moduleRef("Editor"), moduleRef("Editor"), "name-contract"),
      {
        ...equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
        evidence: "exact-content",
      },
    ]);
    const editorRow = correspondence.authoredSites.find(
      (row) =>
        (row.kind === "preserve" || row.kind === "break") &&
        row.previous.container.kind === "module",
    );
    expect(editorRow?.kind).toBe("break");

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({
      kind: "preserved",
      originId: "o-draft",
      declarationSlot: `${MODULE}#Editor`,
    });
  });

  it("resets on an explicit break hint, even for the same declaration name", async () => {
    // A hinted break is recorded as `explicit-break`, never as `name-contract`, so it is not
    // continuous: the hint says the component is a new identity and its signal must not transfer.
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      brokenDeclaration(moduleRef("Editor"), moduleRef("Editor"), "explicit-break"),
      {
        ...equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
        evidence: "exact-content",
      },
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({
      kind: "none",
      reason: "unmatched-target",
    });
  });

  it("resets when an enclosing declaration breaks on structural evidence", async () => {
    // The signal's own row is continuous (`exact-content`), but the component
    // above it was matched structurally, not by the name contract. A structural
    // match is a relocation, and a relocated component is not the same
    // instance, so nothing transfers.
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      brokenDeclaration(moduleRef("Editor"), moduleRef("Editor"), "structural"),
      {
        ...equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
        evidence: "exact-content",
      },
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({
      kind: "none",
      reason: "unmatched-target",
    });
  });

  it("refuses a declaration preserved under a different enclosing declaration", async () => {
    // `draft` moved from `Editor` to `Sidebar`. The certifier already turns a
    // container-changing pair into a `break` row; the derivation's own nesting
    // check is the second fence behind it.
    const previousRoster = roster(0, "a", [
      { name: "Editor", decls: [{ local: "draft" }] },
      { name: "Sidebar", decls: [] },
    ]);
    const currentRoster = roster(1, "b", [
      { name: "Editor", decls: [] },
      { name: "Sidebar", decls: [{ local: "draft" }] },
    ]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(moduleRef("Sidebar"), moduleRef("Sidebar")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Sidebar", "draft")),
    ]);
    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {
        signalFacts: facts({
          origins: [
            origin({
              roster: previousRoster,
              component: "Editor",
              position: 0,
              originId: "o-draft",
            }),
          ],
        }),
      },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Sidebar", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({
      kind: "none",
      reason: "explicit-policy-reset",
    });
  });

  it("refuses an origin whose ref names a non-statement roster row", async () => {
    // The compiler emits only statement-level origin refs. A block ref is a
    // compiler/roster wiring contradiction even when its content id agrees.
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = authoredSiteRoster({
      revision: 1,
      head: { sessionId: "session", walEpoch: "epoch", seq: 1, projectId: id("npr2_b3:", "b") },
      rows: [
        {
          kind: "declaration",
          ref: componentSiteRef(0),
          sourceParent: null,
          occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
          contentId: id("b3:", "1"),
          span: { start: 0, end: 900 },
          nfKind: "ComponentDecl",
          declarations: [moduleRef("Editor")],
        },
        {
          kind: "declaration",
          ref: declSiteRef("Editor", 0),
          sourceParent: componentSiteRef(0),
          occurrencePath: [
            { parentKind: "Module", role: "statement", index: 0 },
            { parentKind: "ComponentDecl", role: "body", index: 2 },
            { parentKind: "Block", role: "statement", index: 0 },
          ],
          contentId: id("b3:", "2"),
          span: { start: 0, end: 5 },
          nfKind: "VarDecl",
          declarations: [componentRef("Editor", "draft")],
        },
        {
          // A `block` roster row: present, but not a statement or declaration.
          kind: "block",
          ref: declSiteRef("Editor", 1),
          sourceParent: componentSiteRef(0),
          occurrencePath: [
            { parentKind: "Module", role: "statement", index: 0 },
            { parentKind: "ComponentDecl", role: "body", index: 2 },
            { parentKind: "Block", role: "statement", index: 1 },
          ],
          contentId: id("b3:", "3"),
          span: { start: 10, end: 15 },
        },
      ],
    });
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);

    expect(() =>
      derive({
        currentRoster,
        previousRoster,
        correspondence,
        previous: { signalFacts: facts() },
        current: facts({
          // The origin's declaration names the `block` row (position 1), not the
          // `draft` statement row.
          origins: [
            origin({
              roster: currentRoster,
              component: "Editor",
              position: 1,
              originId: "o-block",
            }),
          ],
        }),
      }),
    ).toThrow(/non-statement roster row/);
  });

  it("gives every origin a cold predecessor when there is no predecessor image", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const plan = derive({
      currentRoster,
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(plan.predecessorImageId).toBeNull();
    expect(predecessorOf(plan, "o-draft")).toEqual({ kind: "none", reason: "unmatched-target" });
  });

  it("refuses transfer against a release-upgrade predecessor that retained no signal facts", async () => {
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: {},
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(plan.predecessorImageId).toBe(PREDECESSOR_IMAGE);
    expect(predecessorOf(plan, "o-draft")).toEqual({ kind: "none", reason: "unmatched-target" });
  });

  it("grants nothing from preserve rows alone when the predecessor emitted no origin", async () => {
    const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);
    expect(correspondence.authoredSites.some((row) => row.kind === "preserve")).toBe(true);

    const plan = derive({
      currentRoster,
      previousRoster,
      correspondence,
      previous: { signalFacts: facts() },
      current: facts({
        origins: [
          origin({ roster: currentRoster, component: "Editor", position: 0, originId: "o-draft" }),
        ],
      }),
    });
    expect(predecessorOf(plan, "o-draft")).toEqual({ kind: "none", reason: "unmatched-target" });
  });

  it("copies fingerprint and transferability through unchanged", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const plan = derive({
      currentRoster,
      current: facts({
        origins: [
          origin({
            roster: currentRoster,
            component: "Editor",
            position: 0,
            originId: "o-draft",
            fingerprint: null,
            transferable: false,
          }),
        ],
      }),
    });
    expect(plan.origins[0]?.fingerprint).toBeNull();
    expect(plan.origins[0]?.transferable).toBe(false);
  });
});

describe("deriveRuntimeSignalPlanV1 links and effects", () => {
  const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
  const link = (over: Partial<EmittedLink> = {}): EmittedLink => ({
    declarationSlot: over.declarationSlot ?? `${MODULE}#Editor`,
    site: over.site ?? "s0",
    kind: over.kind ?? "site",
    placement: over.placement ?? { kind: "body" },
  });

  it("proves receiversSingleShot only when every receiver reads its children once", () => {
    const receiverFacts = new Map<SlotId, SignalContinuityDefinitionFacts>([
      [`${MODULE}#Card`, proven()],
      [`${MODULE}#Twice`, proven({ childrenReadOnce: false })],
    ]);
    const plan = derive({
      currentRoster,
      receiverFacts,
      current: facts({
        links: [
          link({
            site: "s0",
            placement: { kind: "passed-children", receivers: [`${MODULE}#Card`] },
          }),
          link({
            site: "s1",
            placement: { kind: "passed-children", receivers: [`${MODULE}#Twice`] },
          }),
          link({
            site: "s2",
            placement: {
              kind: "passed-children",
              receivers: [`${MODULE}#Card`, `${MODULE}#Twice`],
            },
          }),
          link({
            site: "s3",
            placement: { kind: "passed-children", receivers: [`${MODULE}#Absent`] },
          }),
          link({ site: "s4", placement: { kind: "passed-children", receivers: [] } }),
        ],
      }),
    });
    const placementAt = (site: string) => plan.links.find((row) => row.site === site)?.placement;
    expect(placementAt("s0")).toEqual({ kind: "passed-children", receiversSingleShot: true });
    expect(placementAt("s1")).toEqual({ kind: "passed-children", receiversSingleShot: false });
    expect(placementAt("s2")).toEqual({ kind: "passed-children", receiversSingleShot: false });
    expect(placementAt("s3")).toEqual({ kind: "passed-children", receiversSingleShot: false });
    expect(placementAt("s4")).toEqual({ kind: "passed-children", receiversSingleShot: false });
  });

  it("copies body and unproved placements through", () => {
    const plan = derive({
      currentRoster,
      current: facts({
        links: [
          link({ site: "s0", kind: "for" }),
          link({ site: "s1", kind: "index", placement: { kind: "unproved", why: "render-prop" } }),
        ],
      }),
    });
    expect(plan.links).toEqual([
      { declarationSlot: `${MODULE}#Editor`, site: "s0", kind: "for", placement: { kind: "body" } },
      {
        declarationSlot: `${MODULE}#Editor`,
        site: "s1",
        kind: "index",
        placement: { kind: "unproved", why: "render-prop" },
      },
    ]);
  });

  it("copies untagged creations through", () => {
    const plan = derive({
      currentRoster,
      current: facts({
        untagged: [{ declarationSlot: `${MODULE}#Editor`, site: null }],
      }),
    });
    expect(plan.untagged).toEqual([{ declarationSlot: `${MODULE}#Editor`, site: null }]);
  });
});

describe("deriveRuntimeSignalPlanV1 closure", () => {
  it("refuses a roster that is not the source target's", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const other = roster(0, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    expect(() =>
      deriveRuntimeSignalPlanV1({
        sourceTarget: sourceTargetFor(other),
        imageId: IMAGE,
        predecessorImageId: null,
        current: {
          signalFacts: facts(),
          receiverFacts: new Map(),
          authoredSiteBindings: [],
          authoredSiteAttributes: [],
        },
        currentRoster,
      }),
    ).toThrow(/roster differs from source target/u);
  });

  it("refuses an incomplete predecessor closure", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    expect(() =>
      deriveRuntimeSignalPlanV1({
        sourceTarget: sourceTargetFor(currentRoster),
        imageId: IMAGE,
        predecessorImageId: PREDECESSOR_IMAGE,
        current: {
          signalFacts: facts(),
          receiverFacts: new Map(),
          authoredSiteBindings: [],
          authoredSiteAttributes: [],
        },
        currentRoster,
      }),
    ).toThrow(/predecessor closure is incomplete/u);
  });

  it("refuses an origin whose declaration is not in the current roster", () => {
    const currentRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
    const known = origin({
      roster: currentRoster,
      component: "Editor",
      position: 0,
      originId: "o-ghost",
    });
    const ghost = {
      ...known,
      declaration: { ...known.declaration, ref: declSiteRef("Editor", 4) },
    };
    expect(() => derive({ currentRoster, current: facts({ origins: [ghost] }) })).toThrow(
      /current signal origin names an absent roster row/,
    );
  });
});

// ---------------------------------------------------------------------------
// Chain moves.
//
// Only the two closure cases live here, because they are the two a real edit
// cannot produce: a predecessor that retained no compiler bindings at all, and a
// cold plan. Every emission rule is measured on really derived rosters,
// correspondence and emitted bindings in `runtime-signal-chain-moves.test.ts`.
// ---------------------------------------------------------------------------

describe("deriveRuntimeSignalPlanV1 chain moves", () => {
  const previousRoster = roster(0, "a", [{ name: "Editor", decls: [{ local: "draft" }] }]);
  const currentRoster = roster(1, "b", [{ name: "Editor", decls: [{ local: "draft" }] }]);

  it("emits nothing when the predecessor carries no bindings (release upgrade)", async () => {
    const correspondence = await match(previousRoster, currentRoster, [
      equalDeclaration(moduleRef("Editor"), moduleRef("Editor")),
      equalDeclaration(componentRef("Editor", "draft"), componentRef("Editor", "draft")),
    ]);
    expect(
      derive({
        currentRoster,
        previousRoster,
        correspondence,
        current: facts(),
        currentBindings: [],
        previous: { signalFacts: facts() },
        previousBindings: [],
      }).moves,
    ).toEqual([]);
  });

  it("emits nothing on a cold plan", () => {
    // A cold plan has no predecessor chain to translate; the codec refuses one
    // that carries a move at all.
    expect(
      derive({
        currentRoster: previousRoster,
        current: facts(),
        currentBindings: [],
      }).moves,
    ).toEqual([]);
  });
});
