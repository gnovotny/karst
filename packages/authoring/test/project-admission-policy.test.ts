import { describe, expect, it } from "vitest";
import type { EffectEdge } from "@karst/nf-effects";
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { acceptedProjectCorrespondence, type AuthoredDeclarationRef } from "@karst/atlas";
import {
  admissionReasonSubjectsV1,
  admissionReasonsDiagnosticV1,
  createProjectAdmissionPolicyV1,
  evaluateProjectAdmissionPolicyFactsV1 as evaluatePolicy,
} from "../src/project-admission-policy.js";
import type { PreparedProjectAdmissionPolicyFactsV1 } from "../src/project-admission-policy-facts.js";
import { authoredRefKey } from "../src/authored-ref-key.js";

/** Every verdict asserted here also checks that its reasons' subjects come from the same rows. */
function evaluateProjectAdmissionPolicyFactsV1(
  input: PreparedProjectAdmissionPolicyFactsV1,
  configuration: Parameters<typeof evaluatePolicy>[1],
): ReturnType<typeof evaluatePolicy> {
  const verdict = evaluatePolicy(input, configuration);
  const carried = verdict.diagnostics?.find((row) => row.code === "KST_ADMISSION_REASONS_REPORTED")
    ?.params[0]?.value;
  const reasons: readonly string[] =
    verdict.outcome === "confirmation-required"
      ? verdict.reasons
      : carried === undefined
        ? []
        : (JSON.parse(carried) as string[]);
  const subjects = admissionReasonSubjectsV1(input, reasons);
  expect(subjects).toBeDefined();
  expect([...new Set(subjects!.map((row) => row.reason))]).toEqual(reasons);
  return verdict;
}

type Callable = PreparedProjectAdmissionPolicyFactsV1["current"]["callables"][number];
/** Confirmations are a project setting; these rows assert with it on. */
const ON = Object.freeze({ confirmations: true });
const OFF = Object.freeze({ confirmations: false });
const ON_WITH_REMOVALS = Object.freeze({
  confirmations: Object.freeze({ enabled: true, removals: true }),
});
const ON_WITH_BLAST_RADIUS = Object.freeze({
  confirmations: Object.freeze({ enabled: true, blastRadius: true }),
});
const moduleRef = (name: string): AuthoredDeclarationRef => ({
  scope: "module",
  modulePath: "src/App.tsx",
  localName: name,
});
const edge = (kind: EffectEdge["kind"], subject: string): EffectEdge => ({
  kind,
  subject,
  tier: "exact",
});
const callable = (effects: readonly EffectEdge[], options: Partial<Callable> = {}): Callable => ({
  origin: "current-affected",
  ref: moduleRef("save"),
  effects,
  ...options,
});
const snapshot = (
  callables: readonly Callable[],
): PreparedProjectAdmissionPolicyFactsV1["current"] => ({
  projectFactSnapshotId: hashCanonicalId("b3:", new TextEncoder().encode("policy facts")),
  origin: "current-affected",
  addressedPaths: ["src/App.tsx"],
  callables,
  objects: [],
  impactGaps: [],
  diagnostics: [],
});
async function facts(
  before: readonly Callable[],
  after: readonly Callable[],
  rename?: {
    previous: AuthoredDeclarationRef;
    next: AuthoredDeclarationRef;
  },
): Promise<PreparedProjectAdmissionPolicyFactsV1> {
  const head = {
    sessionId: "policy-session",
    walEpoch: "policy-wal",
    seq: 0,
    projectId: hashCanonicalId("npr2_b3:", new TextEncoder().encode("policy project")),
  };
  return {
    revision: 1,
    current: snapshot(after),
    accepted: {
      ...snapshot(before),
      origin: "accepted-counterpart",
      callables: before.map((row) => ({ ...row, origin: "accepted-counterpart" })),
    },
    correspondence: {
      kind: "successor",
      value: acceptedProjectCorrespondence({
        fromHead: head,
        toHead: { ...head, seq: 1 },
        previousRosterId: hashCanonicalId(
          "b3:",
          new TextEncoder().encode("policy previous roster"),
        ),
        nextRosterId: hashCanonicalId("b3:", new TextEncoder().encode("policy next roster")),
        declarations:
          rename === undefined ? [] : [{ ...rename, identity: "equal", evidence: "name-contract" }],
        authoredSites: [],
      }),
    },
  };
}

describe("final prepared-fact admission policy", () => {
  it("permits data effects and ordinary open-tier authority while holding new external effects", async () => {
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        await facts(
          [],
          [
            callable([
              edge("writes", "Task.title"),
              edge("calls", "foreign:package#export"),
              edge("calls", "grant:node"),
            ]),
          ],
        ),
        ON,
      ),
    ).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        await facts(
          [],
          [callable([edge("calls", "storage.grantUpload"), edge("reads", "ctx.me.role")])],
        ),
        ON,
      ),
    ).toEqual({ outcome: "confirmation-required", reasons: ["external-auth-effect-widening"] });
    // `currentUser()` is a `calls me` edge: a new callable that reads request identity asks too.
    expect(
      evaluateProjectAdmissionPolicyFactsV1(await facts([], [callable([edge("calls", "me")])]), ON),
    ).toEqual({ outcome: "confirmation-required", reasons: ["external-auth-effect-widening"] });
  });

  it("reuses the existing authority envelope across an exact declaration move", async () => {
    const previous = moduleRef("save");
    const next: AuthoredDeclarationRef = {
      scope: "module",
      modulePath: "src/actions.ts",
      localName: "persist",
    };
    const effects = [edge("calls", "storage.grantUpload")];
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        await facts([callable(effects, { ref: previous })], [callable(effects, { ref: next })], {
          previous,
          next,
        }),
        ON,
      ),
    ).toEqual({ outcome: "allow" });
  });

  it("establishes opening authority and retains a prepared static refusal", () => {
    const opening: PreparedProjectAdmissionPolicyFactsV1 = {
      revision: 1,
      current: snapshot([callable([edge("calls", "storage.grantUpload")])]),
      correspondence: { kind: "opening" },
    };
    expect(evaluateProjectAdmissionPolicyFactsV1(opening, ON)).toEqual({ outcome: "allow" });
    const diagnostic = {
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      fault: "user" as const,
      repairId: "fix-auth-predicate",
      params: [{ key: "predicate", value: "canWrite" }],
    };
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        { ...opening, current: { ...opening.current, diagnostics: [diagnostic] } },
        ON,
      ),
    ).toEqual({ outcome: "refuse", diagnostics: [diagnostic] });
  });

  // A held start's upgrade has no facts of the head it succeeds. One that changes authored source
  // has an unknown impact, so it asks as any relevant impact gap does; one that changes none allows.
  it("asks for a successor of an unrecovered head that changes authored source", () => {
    const upgrade: PreparedProjectAdmissionPolicyFactsV1 = {
      revision: 1,
      current: snapshot([]),
      correspondence: { kind: "opening" },
      unknownImpact: true,
    };
    expect(evaluatePolicy(upgrade, ON)).toEqual({
      outcome: "confirmation-required",
      reasons: ["impact-gaps-relevant"],
    });
    expect(evaluatePolicy(upgrade, OFF)).toEqual({
      outcome: "allow",
      diagnostics: [admissionReasonsDiagnosticV1(["impact-gaps-relevant"])],
    });
    // Its subjects are unknown, so no prior confirmation covers it.
    expect(admissionReasonSubjectsV1(upgrade, ["impact-gaps-relevant"])).toBeUndefined();
    const { unknownImpact: _, ...unchanged } = upgrade;
    expect(evaluatePolicy(unchanged, ON)).toEqual({ outcome: "allow" });
  });

  it("holds removals only when explicitly selected while blast-radius confirmation is disabled", async () => {
    const base = await facts([], []);
    const objects = Array.from({ length: 33 }, (_, index) => ({
      key: authoredRefKey({ kind: "file", path: `src/object-${index}.ts` }),
      revision: "before",
    }));
    expect(
      evaluateProjectAdmissionPolicyFactsV1({ ...base, current: { ...base.current, objects } }, ON),
    ).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...base,
          accepted: { ...base.accepted!, objects },
          current: { ...base.current, objects: objects.slice(0, 32) },
        },
        ON,
      ),
    ).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...base,
          accepted: { ...base.accepted!, objects },
          current: { ...base.current, objects: objects.slice(0, 32) },
        },
        ON_WITH_REMOVALS,
      ),
    ).toEqual({ outcome: "confirmation-required", reasons: ["removes-authored-objects"] });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...base,
          accepted: { ...base.accepted!, objects },
          current: { ...base.current, objects: objects.slice(0, 32) },
        },
        OFF,
      ),
    ).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...base,
          accepted: { ...base.accepted!, objects },
          current: {
            ...base.current,
            objects: objects.map((row) => ({ ...row, revision: "after" })),
          },
        },
        ON,
      ),
    ).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...base,
          accepted: { ...base.accepted!, objects },
          current: {
            ...base.current,
            objects: objects.map((row) => ({ ...row, revision: "after" })),
          },
        },
        ON_WITH_BLAST_RADIUS,
      ),
    ).toEqual({
      outcome: "confirmation-required",
      reasons: ["blast-radius-budget-exceeded"],
    });
  });

  it("compares site objects only through roster-bound V2 preservation", async () => {
    const base = await facts([], []);
    if (base.correspondence.kind !== "successor") throw new Error("successor required");
    const previous = {
      container: { kind: "declaration" as const, declaration: moduleRef("Old") },
      siteId: "s7",
    };
    const next = {
      container: { kind: "declaration" as const, declaration: moduleRef("New") },
      siteId: "s2",
    };
    const acceptedObject = {
      key: "same-bare-site-key",
      revision: "same-content",
      authoredSite: { ref: previous, siteKind: "element" as const },
    };
    const currentObject = {
      key: "same-bare-site-key",
      revision: "same-content",
      authoredSite: { ref: next, siteKind: "element" as const },
    };
    const preserved = {
      ...base,
      accepted: { ...base.accepted!, objects: [acceptedObject] },
      current: { ...base.current, objects: [currentObject] },
      correspondence: {
        kind: "successor" as const,
        value: {
          ...base.correspondence.value,
          authoredSites: [
            {
              kind: "preserve" as const,
              previous,
              next,
              evidence: { kind: "structural" as const, rung: "equal-head" as const },
            },
          ],
        },
      },
    } as PreparedProjectAdmissionPolicyFactsV1;
    expect(evaluateProjectAdmissionPolicyFactsV1(preserved, ON)).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...preserved,
          correspondence: {
            kind: "successor",
            value: { ...base.correspondence.value, authoredSites: [] },
          },
        } as PreparedProjectAdmissionPolicyFactsV1,
        ON_WITH_REMOVALS,
      ),
    ).toEqual({
      outcome: "confirmation-required",
      reasons: ["removes-authored-objects"],
    });
  });

  it("distinguishes unresolved site replacement from a real removal", async () => {
    const base = await facts([], []);
    if (base.correspondence.kind !== "successor") throw new Error("successor required");
    const declaration = moduleRef("App");
    const previous = (siteId: string) => ({
      container: { kind: "declaration" as const, declaration },
      siteId,
    });
    const next = previous("s2");
    const acceptedObjects = ["s0", "s1"].map((siteId) => ({
      key: `previous-${siteId}`,
      revision: `previous-${siteId}`,
      authoredSite: { ref: previous(siteId), siteKind: "element" as const },
    }));
    const currentObject = {
      key: "next-s2",
      revision: "next-s2",
      authoredSite: { ref: next, siteKind: "element" as const },
    };
    const declarations = [
      {
        previous: declaration,
        next: declaration,
        identity: "break" as const,
        evidence: "name-contract" as const,
      },
    ];
    const removedSites = acceptedObjects.map((row) => ({
      kind: "remove" as const,
      previous: row.authoredSite.ref,
    }));
    const replacement = {
      ...base,
      accepted: { ...base.accepted!, objects: acceptedObjects },
      current: { ...base.current, objects: [currentObject] },
      correspondence: {
        kind: "successor" as const,
        value: {
          ...base.correspondence.value,
          declarations,
          authoredSites: [...removedSites, { kind: "add" as const, next }],
        },
      },
    } as PreparedProjectAdmissionPolicyFactsV1;
    expect(evaluateProjectAdmissionPolicyFactsV1(replacement, ON)).toEqual({ outcome: "allow" });
    expect(
      evaluateProjectAdmissionPolicyFactsV1(
        {
          ...replacement,
          current: { ...base.current, objects: [] },
          correspondence: {
            kind: "successor",
            value: { ...base.correspondence.value, declarations, authoredSites: removedSites },
          },
        } as PreparedProjectAdmissionPolicyFactsV1,
        ON_WITH_REMOVALS,
      ),
    ).toEqual({
      outcome: "confirmation-required",
      reasons: ["removes-authored-objects"],
    });
  });

  it("requires confirmation for a relevant gap retained on either side of the edit", async () => {
    const base = await facts([], []);
    const gap = {
      id: hashCanonicalId("b3:", new TextEncoder().encode("missing imported module")),
      ownerPath: "src/App.tsx",
      axis: "imports" as const,
      phase: "resolution" as const,
      reason: "missing target",
      mayTargetPaths: ["src/missing.ts"],
    };
    for (const side of ["current", "accepted"] as const) {
      expect(
        evaluateProjectAdmissionPolicyFactsV1(
          { ...base, [side]: { ...base[side]!, impactGaps: [gap] } },
          ON,
        ),
      ).toEqual({ outcome: "confirmation-required", reasons: ["impact-gaps-relevant"] });
    }
  });
});

describe("project-wide admission confirmation setting", () => {
  const IMPACT_GAP = {
    id: hashCanonicalId("b3:", new TextEncoder().encode("missing imported module")),
    ownerPath: "src/App.tsx",
    axis: "imports" as const,
    phase: "resolution" as const,
    reason: "missing target",
    mayTargetPaths: ["src/missing.ts"],
  };

  async function widening(reason: string): Promise<PreparedProjectAdmissionPolicyFactsV1> {
    if (reason === "external-auth-effect-widening") {
      return facts([], [callable([edge("calls", "storage.grantUpload")])]);
    }
    const base = await facts([], []);
    return { ...base, current: { ...base.current, impactGaps: [IMPACT_GAP] } };
  }

  it.each(["external-auth-effect-widening", "impact-gaps-relevant"])(
    "computes %s under both settings and only holds when confirmations are on",
    async (reason) => {
      const input = await widening(reason);
      expect(evaluateProjectAdmissionPolicyFactsV1(input, ON)).toEqual({
        outcome: "confirmation-required",
        reasons: [reason],
      });
      expect(evaluateProjectAdmissionPolicyFactsV1(input, OFF)).toEqual({
        outcome: "allow",
        diagnostics: [
          {
            code: "KST_ADMISSION_REASONS_REPORTED",
            fault: "user",
            repairId: "review-admission-reasons",
            params: [{ key: "reasons", value: JSON.stringify([reason]) }],
          },
        ],
      });
    },
  );

  it("reports every computed reason once, sorted, on one informational diagnostic", async () => {
    const base = await facts(
      [],
      [
        callable([edge("calls", "storage.grantUpload")], { ref: moduleRef("first") }),
        callable([edge("calls", "storage.grantUpload")], { ref: moduleRef("second") }),
      ],
    );
    const input = { ...base, current: { ...base.current, impactGaps: [IMPACT_GAP] } };
    expect(evaluateProjectAdmissionPolicyFactsV1(input, ON)).toEqual({
      outcome: "confirmation-required",
      reasons: ["external-auth-effect-widening", "impact-gaps-relevant"],
    });
    expect(evaluateProjectAdmissionPolicyFactsV1(input, OFF)).toEqual({
      outcome: "allow",
      diagnostics: [
        admissionReasonsDiagnosticV1(["external-auth-effect-widening", "impact-gaps-relevant"]),
      ],
    });
  });

  it("allows a change with no reason without reporting an admission diagnostic", async () => {
    const input = await facts([], [callable([edge("writes", "Task.title")])]);
    for (const configuration of [ON, OFF]) {
      expect(evaluateProjectAdmissionPolicyFactsV1(input, configuration)).toEqual({
        outcome: "allow",
      });
    }
  });

  it("keeps a prepared static refusal refusing with confirmations off", () => {
    const diagnostic = {
      code: "KST_IMPORT_EXPORT_FORM_UNSUPPORTED",
      fault: "user" as const,
      repairId: "fix-auth-predicate",
      params: [{ key: "predicate", value: "canWrite" }],
    };
    const opening: PreparedProjectAdmissionPolicyFactsV1 = {
      revision: 1,
      current: {
        ...snapshot([callable([edge("calls", "storage.grantUpload")])]),
        diagnostics: [diagnostic],
      },
      correspondence: { kind: "opening" },
    };
    expect(evaluateProjectAdmissionPolicyFactsV1(opening, OFF)).toEqual({
      outcome: "refuse",
      diagnostics: [diagnostic],
    });
  });

  it("binds the setting into the shared policy context identity", () => {
    const on = createProjectAdmissionPolicyV1({ confirmations: true });
    const off = createProjectAdmissionPolicyV1({ confirmations: false });
    const removals = createProjectAdmissionPolicyV1(ON_WITH_REMOVALS);
    const blastRadius = createProjectAdmissionPolicyV1(ON_WITH_BLAST_RADIUS);
    expect(on.policyContextId).not.toBe(off.policyContextId);
    expect(removals.policyContextId).not.toBe(on.policyContextId);
    expect(blastRadius.policyContextId).not.toBe(on.policyContextId);
    expect(blastRadius.policyContextId).not.toBe(removals.policyContextId);
    expect(on.gateRuleEpoch).toBe(off.gateRuleEpoch);
    expect(createProjectAdmissionPolicyV1({ confirmations: false }).policyContextId).toBe(
      off.policyContextId,
    );
  });
});

describe("admission reason subjects", () => {
  const declaration = moduleRef("App");
  const owner = {
    kind: "module-declaration" as const,
    path: "src/App.tsx",
    declarationKind: "component" as const,
    name: "App",
  };
  const site = (siteId: string) => ({
    container: { kind: "declaration" as const, declaration },
    siteId,
  });
  /** A row as the object projection writes it: its key holds its own snapshot's site id. */
  const element = (siteId: string, revision: string) => ({
    key: authoredRefKey({ kind: "site", owner, siteKind: "element", siteId }),
    revision,
    authoredSite: { ref: site(siteId), siteKind: "element" as const },
  });
  const preserve = (previous: string, next: string) => ({
    kind: "preserve" as const,
    previous: site(previous),
    next: site(next),
    evidence: { kind: "structural" as const, rung: "equal-head" as const },
  });
  type Row = ReturnType<typeof element>;
  type SiteRow = PreparedProjectAdmissionPolicyFactsV1["correspondence"] extends infer C
    ? C extends { kind: "successor"; value: { authoredSites: readonly (infer R)[] } }
      ? R
      : never
    : never;
  async function candidate(
    accepted: readonly Row[],
    current: readonly Row[],
    authoredSites: readonly SiteRow[],
    nextRoster = "policy next roster",
  ): Promise<PreparedProjectAdmissionPolicyFactsV1> {
    const base = await facts([], []);
    if (base.correspondence.kind !== "successor") throw new Error("successor required");
    return {
      ...base,
      accepted: { ...base.accepted!, objects: accepted },
      current: { ...base.current, objects: current },
      correspondence: {
        kind: "successor",
        value: {
          ...base.correspondence.value,
          nextRosterId: hashCanonicalId("b3:", new TextEncoder().encode(nextRoster)),
          authoredSites,
        },
      },
    } as PreparedProjectAdmissionPolicyFactsV1;
  }
  const keys = (input: PreparedProjectAdmissionPolicyFactsV1, reason: string) =>
    admissionReasonSubjectsV1(input, [reason])?.map((row) => row.key);
  const accepted = [element("s0", "a"), element("s1", "b"), element("s2", "c")];

  it("names a removed object by its accepted key in every candidate at the basis", async () => {
    // Candidate 1 removes s1; candidate 2 also removes s1 and edits s2, at another roster.
    const first = await candidate(
      accepted,
      [element("s0", "a"), element("s1", "c")],
      [preserve("s0", "s0"), { kind: "remove", previous: site("s1") }, preserve("s2", "s1")],
    );
    const second = await candidate(
      accepted,
      [element("s0", "a"), element("s1", "c2")],
      [preserve("s0", "s0"), { kind: "remove", previous: site("s1") }, preserve("s2", "s1")],
      "another next roster",
    );
    expect(evaluatePolicy(first, ON_WITH_REMOVALS)).toEqual({
      outcome: "confirmation-required",
      reasons: ["removes-authored-objects"],
    });
    expect(keys(first, "removes-authored-objects")).toEqual([accepted[1]!.key]);
    expect(keys(second, "removes-authored-objects")).toEqual([accepted[1]!.key]);
    expect(admissionReasonSubjectsV1(first, ["removes-authored-objects"])).toEqual([
      {
        reason: "removes-authored-objects",
        key: accepted[1]!.key,
        label: { kind: "element", path: "src/App.tsx", name: "App", site: "s1" },
      },
    ]);
  });

  it("names both of two removed objects, apart", async () => {
    const input = await candidate(
      accepted,
      [element("s0", "c")],
      [
        { kind: "remove", previous: site("s0") },
        { kind: "remove", previous: site("s1") },
        preserve("s2", "s0"),
      ],
    );
    const subjects = admissionReasonSubjectsV1(input, ["removes-authored-objects"]);
    expect(subjects?.map((row) => row.key)).toEqual([accepted[0]!.key, accepted[1]!.key]);
    expect(subjects?.map((row) => row.label.site)).toEqual(["s0", "s1"]);
  });

  it("gives a non-blocking replacement no subject", async () => {
    const replaced = await candidate(
      [element("s0", "a")],
      [element("s0", "x")],
      [
        { kind: "remove", previous: site("s0") },
        { kind: "add", next: site("s0") },
      ],
    );
    if (replaced.correspondence.kind !== "successor") throw new Error("successor required");
    const input = {
      ...replaced,
      correspondence: {
        kind: "successor" as const,
        value: {
          ...replaced.correspondence.value,
          declarations: [
            {
              previous: declaration,
              next: declaration,
              identity: "break" as const,
              evidence: "name-contract" as const,
            },
          ],
        },
      },
    } as PreparedProjectAdmissionPolicyFactsV1;
    expect(evaluatePolicy(input, ON_WITH_REMOVALS)).toEqual({ outcome: "allow" });
    expect(admissionReasonSubjectsV1(input, ["removes-authored-objects"])).toBeUndefined();
    expect(admissionReasonSubjectsV1(input, ["blast-radius-budget-exceeded"])).toBeUndefined();
  });

  it("keys an updated object by its accepted counterpart, across insertions and rosters", async () => {
    // Accepted s1 is updated; in the second candidate an inserted element takes position s1.
    const plain = await candidate(
      accepted,
      [element("s0", "a"), element("s1", "b-edited"), element("s2", "c")],
      [preserve("s0", "s0"), preserve("s1", "s1"), preserve("s2", "s2")],
    );
    const inserted = await candidate(
      accepted,
      [element("s0", "a"), element("s1", "new"), element("s2", "b-edited"), element("s3", "c")],
      [
        preserve("s0", "s0"),
        { kind: "add", next: site("s1") },
        preserve("s1", "s2"),
        preserve("s2", "s3"),
      ],
      "inserted next roster",
    );
    const rerostered = await candidate(
      accepted,
      [element("s0", "a"), element("s1", "b-edited"), element("s2", "c")],
      [preserve("s0", "s0"), preserve("s1", "s1"), preserve("s2", "s2")],
      "another next roster",
    );
    for (const input of [plain, inserted, rerostered]) {
      expect(keys(input, "blast-radius-budget-exceeded")).toEqual([accepted[1]!.key]);
    }
    // Never the current row's key, which is its position in that candidate.
    expect(keys(inserted, "blast-radius-budget-exceeded")).not.toContain(element("s2", "").key);
    // An element inserted at an unchanged object's old position is an addition: it does not
    // take that object's key as an update.
    const insertedOnly = await candidate(
      accepted,
      [element("s0", "a"), element("s1", "new"), element("s2", "b"), element("s3", "c")],
      [
        preserve("s0", "s0"),
        { kind: "add", next: site("s1") },
        preserve("s1", "s2"),
        preserve("s2", "s3"),
      ],
    );
    expect(
      admissionReasonSubjectsV1(insertedOnly, ["blast-radius-budget-exceeded"]),
    ).toBeUndefined();
    const roster = (input: PreparedProjectAdmissionPolicyFactsV1) =>
      input.correspondence.kind === "successor" ? input.correspondence.value.nextRosterId : "";
    for (const row of admissionReasonSubjectsV1(inserted, ["blast-radius-budget-exceeded"])!) {
      expect(row.key).not.toContain(roster(inserted));
    }
  });

  it("reads each site transition row once, however many objects it compares", async () => {
    // 400 elements: s7 removed, s12 edited, the rest preserved one position down.
    const size = 400;
    const all = Array.from({ length: size }, (_, index) => element(`s${index}`, `r${index}`));
    const sites: SiteRow[] = all.map((_, index) =>
      index === 7
        ? { kind: "remove", previous: site("s7") }
        : preserve(`s${index}`, `s${index < 7 ? index : index - 1}`),
    );
    let reads = 0;
    const counted = new Proxy(sites, {
      get(target, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) reads += 1;
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const current = all
      .filter((_, index) => index !== 7)
      .map((row, index) =>
        element(`s${index}`, row.revision === "r12" ? "r12-edited" : row.revision),
      );
    const input = await candidate(all, current, counted);
    expect(evaluatePolicy(input, ON_WITH_REMOVALS)).toEqual({
      outcome: "confirmation-required",
      reasons: ["removes-authored-objects"],
    });
    expect(reads).toBe(size);
    expect(keys(input, "removes-authored-objects")).toEqual([all[7]!.key]);
    expect(keys(input, "blast-radius-budget-exceeded")).toEqual(
      [all[7]!.key, all[12]!.key].sort(canonicalBytewiseCompare),
    );
  });

  it("names widening callables with their new edge and gaps with their side", async () => {
    const base = await facts(
      [callable([edge("calls", "storage.grantUpload")])],
      [callable([edge("calls", "storage.grantUpload"), edge("reads", "env.SECRET")])],
    );
    const gap = {
      id: hashCanonicalId("b3:", new TextEncoder().encode("missing imported module")),
      ownerPath: "src/App.tsx",
      axis: "imports" as const,
      phase: "resolution" as const,
      reason: "missing target",
      mayTargetPaths: ["src/missing.ts"],
    };
    const input = { ...base, accepted: { ...base.accepted!, impactGaps: [gap] } };
    const reasons = ["external-auth-effect-widening", "impact-gaps-relevant"];
    expect(evaluatePolicy(input, ON)).toEqual({ outcome: "confirmation-required", reasons });
    expect(admissionReasonSubjectsV1(input, reasons)).toEqual([
      {
        reason: "external-auth-effect-widening",
        key: JSON.stringify([
          ["src/App.tsx", "save"],
          ["reads", "env.SECRET"],
        ]),
        label: {
          kind: "callable",
          path: "src/App.tsx",
          name: "save",
          edge: { kind: "reads", subject: "env.SECRET" },
        },
      },
      {
        reason: "impact-gaps-relevant",
        key: JSON.stringify(["accepted", gap.id]),
        label: { kind: "gap", path: "src/App.tsx", name: "missing target" },
      },
    ]);
  });

  it("labels removed module and component declarations from their keys", async () => {
    const removed = [
      authoredRefKey({
        kind: "module-declaration",
        path: "src/App.tsx",
        declarationKind: "component",
        name: "App",
      }),
      authoredRefKey({
        kind: "component-declaration",
        path: "src/C.tsx",
        component: "C",
        declarationKind: "signal",
        name: "x",
      }),
    ].map((key) => ({ key, revision: "before" }));
    const base = await facts([], []);
    const input = { ...base, accepted: { ...base.accepted!, objects: removed } };
    expect(
      admissionReasonSubjectsV1(input, ["removes-authored-objects"])?.map((row) => row.label),
    ).toEqual([
      { kind: "declaration", path: "src/App.tsx", name: "App" },
      { kind: "declaration", path: "src/C.tsx", name: "C.x" },
    ]);
  });

  it("returns every subject beyond 64 and undefined for a reason with none", async () => {
    const many = Array.from({ length: 70 }, (_, index) => ({
      key: authoredRefKey({ kind: "file", path: `src/f${String(index).padStart(2, "0")}.ts` }),
      revision: "before",
    }));
    const base = await facts([], []);
    const input = { ...base, accepted: { ...base.accepted!, objects: many } };
    const subjects = admissionReasonSubjectsV1(input, ["removes-authored-objects"]);
    expect(subjects).toHaveLength(70);
    expect(subjects?.[0]?.label).toEqual({ kind: "file", path: "src/f00.ts" });
    expect(admissionReasonSubjectsV1(input, ["external-auth-effect-widening"])).toBeUndefined();
    expect(admissionReasonSubjectsV1(input, ["an-unknown-reason"])).toBeUndefined();
    expect(admissionReasonSubjectsV1(input, [])).toEqual([]);
  });
});
