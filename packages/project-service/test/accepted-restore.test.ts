import { describe, expect, it, vi } from "vitest";
import { buildCanonicalProjectSource } from "@karst/atlas";
import { encodeRetainedNfModule } from "@karst/nf-core/retained-module";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";
import { admitAcceptedRestoreV1 } from "../src/accepted-restore.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

type RestoreInput = Parameters<typeof admitAcceptedRestoreV1>[0];
const configuration = {
  defaultExecutor: { client: "esm" as const, server: "esm" as const },
  interpreterProfile: "relaxed" as const,
  ssr: false,
  candidateDiscoveryMode: "nf" as const,
};

const APP = "export default function App() { return <p />; }\n";
const SCHEMA = `import { collection } from "karst/db";
export const Todos = collection("todos", { title: { type: "text", required: true } });
`;

/** The retained normal form history keeps for a revision of these modules. */
function normalized(modules: readonly { readonly path: string; readonly source: string }[]) {
  const project = normalizeProjectModulesSync(modules, { catalogRecords: NO_CATALOG_RECORDS_V1 });
  return {
    material: project.files.map((file) => ({
      kind: "module",
      id: file.nf.id,
      bytes: encodeRetainedNfModule(file.nf),
    })),
    nodes: project.files.map((file) => ({
      kind: "leaf",
      value: { kind: "module", path: file.path, nfId: file.nf.id, exports: [] },
    })),
  };
}

async function fixture(
  defaultExecutor: "esm" | "interpreter",
  latestModules = [{ path: "src/app.tsx", source: APP }],
) {
  const source = {
    revision: 1,
    files: [{ path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(APP) }],
  };
  // The restore records the target's source with the dependency files it is given.
  const recorded = { ...source, dependencies: [] };
  const current = {
    admissionConfiguration: configuration,
    acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    sourceManifestId: (await buildCanonicalProjectSource(recorded as never)).manifest.manifestId,
    projectAssetManifestId: `pam1_b3:${"d".repeat(32)}`,
    head: {
      sessionId: "restore-test",
      walEpoch: "restore-epoch",
      seq: 1,
      projectId: `npr2_b3:${"e".repeat(32)}`,
    },
  };
  const assets = { revision: 1, assets: [] };
  const assess = vi.fn(async () => ({ kind: "held", stage: "preparation", diagnostics: [] }));
  const commit = vi.fn();
  const verifyWorkspace = vi.fn(async () => undefined);
  const derivationContext = {
    admissionConfiguration: {
      ...configuration,
      defaultExecutor: { client: defaultExecutor, server: defaultExecutor },
    },
  };
  const input = {
    host: { authoring: { assess, commit } },
    snapshot: { revision: 3, accepted: current, head: current.head },
    current,
    loaded: {
      kind: "loaded",
      value: current,
      material: { source, assets, normalized: normalized([{ path: "src/app.tsx", source: APP }]) },
    },
    latest: { kind: "loaded", value: current, material: { normalized: normalized(latestModules) } },
    derivationContext: async () => derivationContext,
    signal: new AbortController().signal,
    dependencies: [],
    verifyWorkspace,
    unchangedDelivery: { kind: "unknown" },
    deliver: vi.fn(),
    describeDiagnostic: String,
  } as unknown as RestoreInput;
  return { input, assess, commit, verifyWorkspace, derivationContext, source, recorded, assets };
}

describe("project checkpoint restore configuration", () => {
  it("keeps equal source unchanged only under the same admitted current configuration", async () => {
    const f = await fixture("esm");
    expect(await admitAcceptedRestoreV1(f.input)).toMatchObject({
      acceptedRecordId: f.input.current.acceptedRecordId,
    });
    expect(f.verifyWorkspace).toHaveBeenCalledOnce();
    expect(f.assess).not.toHaveBeenCalled();
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("re-admits equal historical source under current startup settings and leaves a refused restore unwritten", async () => {
    const f = await fixture("interpreter");
    await expect(admitAcceptedRestoreV1(f.input)).rejects.toThrow("Restore admission ended held");
    expect(f.assess).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "project-restore",
        source: f.recorded,
        assets: f.assets,
        derivationContext: f.derivationContext,
      }),
      f.input.signal,
    );
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.input.current.admissionConfiguration.defaultExecutor).toEqual({
      client: "esm",
      server: "esm",
    });
    expect(f.input.loaded.material.source).toEqual(f.source);
  });

  it("accepts and delivers a restore that removes a collection", async () => {
    const f = await fixture("interpreter", [
      { path: "src/app.tsx", source: APP },
      { path: "src/schema.ts", source: SCHEMA },
    ]);
    const accepted = {
      ...f.input.current,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
      head: { ...f.input.current.head, seq: 2 },
    };
    const candidate = {
      occurrence: {
        sourceManifestId: f.input.current.sourceManifestId,
        projectAssetManifestId: f.input.current.projectAssetManifestId,
      },
      gate: { kind: "ready" },
    };
    f.assess.mockResolvedValueOnce({ kind: "ready", candidate } as never);
    f.commit.mockResolvedValueOnce({
      kind: "accepted",
      accepted,
    });
    vi.mocked(f.input.deliver).mockResolvedValueOnce({ kind: "served" } as never);
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: accepted.acceptedRecordId,
      delivery: { kind: "served" },
    });
    expect(f.commit).toHaveBeenCalledWith(candidate, undefined, f.input.signal, "restore");
  });

  it("recovers the accepted basis once when admission is cold-required, then restores", async () => {
    const f = await fixture("interpreter");
    const accepted = {
      ...f.input.current,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
      head: { ...f.input.current.head, seq: 2 },
    };
    const candidate = {
      occurrence: {
        sourceManifestId: f.input.current.sourceManifestId,
        projectAssetManifestId: f.input.current.projectAssetManifestId,
      },
      gate: { kind: "ready" },
    };
    const recoverAccepted = vi.fn(async () => ({ outcome: { kind: "recovered" }, work: {} }));
    const input = {
      ...f.input,
      host: { ...f.input.host, recovery: { recoverAccepted } },
    } as unknown as RestoreInput;
    f.assess
      .mockResolvedValueOnce({ kind: "cold-required", reason: "accepted-facts-missing" } as never)
      .mockResolvedValueOnce({ kind: "ready", candidate } as never);
    f.commit.mockResolvedValueOnce({ kind: "accepted", accepted });
    vi.mocked(f.input.deliver).mockResolvedValueOnce({ kind: "served" } as never);
    await expect(admitAcceptedRestoreV1(input)).resolves.toMatchObject({
      acceptedRecordId: accepted.acceptedRecordId,
    });
    expect(recoverAccepted).toHaveBeenCalledWith(
      {
        snapshot: f.input.snapshot,
        derivationContext: f.derivationContext,
        reason: "accepted-facts-missing",
      },
      f.input.signal,
    );
    expect(f.assess).toHaveBeenCalledTimes(2);
  });

  it("refuses a cold-required restore whose recovery does not complete, naming the reason", async () => {
    const f = await fixture("interpreter");
    const recoverAccepted = vi.fn(async () => ({
      outcome: { kind: "held", diagnostics: [] },
      work: {},
    }));
    const input = {
      ...f.input,
      host: { ...f.input.host, recovery: { recoverAccepted } },
    } as unknown as RestoreInput;
    f.assess.mockResolvedValueOnce({
      kind: "cold-required",
      reason: "derivation-context-changed",
    } as never);
    await expect(admitAcceptedRestoreV1(input)).rejects.toThrow(
      "Restore admission ended cold-required (derivation-context-changed); recovery ended held",
    );
    expect(f.assess).toHaveBeenCalledOnce();
    expect(f.commit).not.toHaveBeenCalled();
  });

  it.each(["undo", "redo", "restore"] as const)(
    "commits a restore with its annotation's origin %s",
    async (origin) => {
      const f = await fixture("interpreter", [{ path: "src/app.tsx", source: APP }]);
      const candidate = {
        occurrence: {
          sourceManifestId: f.input.current.sourceManifestId,
          projectAssetManifestId: f.input.current.projectAssetManifestId,
        },
        gate: { kind: "ready" },
      };
      f.assess.mockResolvedValueOnce({ kind: "ready", candidate } as never);
      f.commit.mockResolvedValueOnce({
        kind: "accepted",
        accepted: { ...f.input.current, head: { ...f.input.current.head, seq: 2 } },
      });
      vi.mocked(f.input.deliver).mockResolvedValueOnce({ kind: "served" } as never);
      await admitAcceptedRestoreV1({
        ...f.input,
        annotation: { origin } as RestoreInput["annotation"],
      });
      expect(f.commit).toHaveBeenCalledWith(candidate, undefined, f.input.signal, origin);
    },
  );

  it("surfaces a commit held after acceptance: delivers history's record, the fault a warning", async () => {
    const fault = {
      code: "KST_AUTHORING_COORDINATION_FAILED",
      fault: "system",
      message: "settlement failed after acceptance",
      repair: { id: "report-system-fault", params: { component: "project-authoring" } },
    };
    const exact = await (async () => {
      const f = await fixture("interpreter", [
        { path: "src/app.tsx", source: APP },
        { path: "src/schema.ts", source: SCHEMA },
      ]);
      f.assess.mockResolvedValueOnce({
        kind: "ready",
        candidate: {
          occurrence: {
            sourceManifestId: f.input.current.sourceManifestId,
            projectAssetManifestId: f.input.current.projectAssetManifestId,
          },
          gate: { kind: "ready" },
        },
      } as never);
      vi.mocked(f.input.deliver).mockResolvedValue({ kind: "served" } as never);
      return f;
    })();
    const stored = {
      ...exact.input.current,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
      head: { ...exact.input.current.head, seq: 2 },
    };
    exact.commit.mockResolvedValueOnce({
      kind: "held-after-commit",
      stage: "commit",
      diagnostics: [fault],
      accepted: { kind: "accepted", accepted: stored },
    });
    await expect(admitAcceptedRestoreV1(exact.input)).resolves.toMatchObject({
      acceptedRecordId: stored.acceptedRecordId,
      warnings: [fault],
    });
    expect(exact.input.deliver).toHaveBeenCalledWith(stored);
  });

  it("refuses a restore whose COMMIT failed with the history's diagnostic and delivers nothing", async () => {
    const f = await fixture("interpreter", [
      { path: "src/app.tsx", source: APP },
      { path: "src/schema.ts", source: SCHEMA },
    ]);
    f.assess.mockResolvedValueOnce({
      kind: "ready",
      candidate: {
        occurrence: {
          sourceManifestId: f.input.current.sourceManifestId,
          projectAssetManifestId: f.input.current.projectAssetManifestId,
        },
        gate: { kind: "ready" },
      },
    } as never);
    const quota = {
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
    };
    f.commit.mockResolvedValueOnce({ kind: "held", diagnostics: [quota] });
    const refused = await admitAcceptedRestoreV1(f.input).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(Error);
    expect(refused).toMatchObject({
      ...quota,
      message: "restore commit failed; nothing was restored",
    });
    expect(f.input.deliver).not.toHaveBeenCalled();
  });
});

describe("restore misfit confirmation", () => {
  const assessmentId = `aa2_b3:${"f".repeat(32)}` as const;
  const archived = {
    id: "enum/todo/status/archived",
    kind: "enum" as const,
    entity: "todo",
    field: "status",
    value: "archived",
    rows: 3,
    options: [
      { action: "map-value" as const, to: "open", rows: 3 },
      { action: "map-value" as const, to: "done", rows: 3 },
    ],
    blockedBy: [{ entity: "comment", field: "todo", rows: 1 }],
  };
  /** A restore the policy allows (confirmations off) whose target misfits current rows. */
  async function misfitFixture(
    misfits: readonly unknown[],
    confirmation?: unknown,
    reasons: readonly string[] = [],
  ) {
    const f = await fixture("interpreter");
    const accepted = {
      ...f.input.current,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
      head: { ...f.input.current.head, seq: 2 },
    };
    const held = reasons.length > 0;
    const candidate = {
      occurrence: {
        sourceManifestId: f.input.current.sourceManifestId,
        projectAssetManifestId: f.input.current.projectAssetManifestId,
      },
      gate: held
        ? { kind: "confirmation-required", assessment: { assessmentId, reasons } }
        : { kind: "allow", assessment: { assessmentId } },
    };
    f.assess.mockResolvedValue({
      kind: held ? "confirmation-required" : "ready",
      candidate,
    } as never);
    f.commit.mockResolvedValue({
      kind: "accepted",
      accepted,
    });
    vi.mocked(f.input.deliver).mockResolvedValue({ kind: "served" } as never);
    const shapeMisfits = vi.fn(async () => misfits);
    const input = {
      ...f.input,
      shapeMisfits,
      annotation: {
        operationId: "undo-1",
        ...(confirmation === undefined ? {} : { confirmation }),
      },
    } as unknown as RestoreInput;
    return { ...f, input, shapeMisfits, accepted, candidate };
  }

  it("asks with the misfits although the policy allows, and commits nothing", async () => {
    const f = await misfitFixture([archived]);
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toEqual({
      kind: "confirmation-required",
      confirmation: { assessmentId, reasons: [], misfits: [archived] },
    });
    // The target is the restored revision's declarations (none in this fixture).
    expect(f.shapeMisfits).toHaveBeenCalledWith([], f.input.signal);
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("commits the person's choices as row rules", async () => {
    const f = await misfitFixture([archived], {
      assessmentId,
      reasons: [],
      choices: { [archived.id]: { action: "map-value", to: "done" } },
    });
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: f.accepted.acceptedRecordId,
    });
    expect(f.commit).toHaveBeenCalledWith(
      f.candidate,
      {
        assessmentId,
        confirmationId: expect.stringMatching(/^restore-confirmation-v1:/),
        rowRules: [{ misfit: archived.id, action: "map-value", to: "done" }],
      },
      f.input.signal,
      "restore",
    );
  });

  it("asks again, marked rejected, when the misfits changed since the person chose", async () => {
    const f = await misfitFixture([archived], {
      assessmentId,
      reasons: [],
      choices: { "enum/todo/status/stale": { action: "delete-rows" } },
    });
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toEqual({
      kind: "confirmation-required",
      confirmation: { assessmentId, reasons: [], misfits: [archived] },
      rejectedConfirmation: true,
    });
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("refuses a delete the references block with KST_SHAPE_ROW_RULE_INVALID naming them", async () => {
    const f = await misfitFixture([archived], {
      assessmentId,
      reasons: [],
      choices: { [archived.id]: { action: "delete-rows" } },
    });
    await expect(admitAcceptedRestoreV1(f.input)).rejects.toMatchObject({
      code: "KST_SHAPE_ROW_RULE_INVALID",
      repair: {
        params: { reason: "delete-blocked", misfit: archived.id, blockedBy: archived.blockedBy },
      },
    });
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("carries policy reasons and misfits in one confirmation and commits both answers", async () => {
    const reasons = ["data-change"];
    const asked = await misfitFixture([archived], undefined, reasons);
    await expect(admitAcceptedRestoreV1(asked.input)).resolves.toEqual({
      kind: "confirmation-required",
      confirmation: { assessmentId, reasons, misfits: [archived] },
    });
    // Answering only the reasons leaves the misfits unanswered: it asks again.
    const partial = await misfitFixture([archived], { assessmentId, reasons }, reasons);
    await expect(admitAcceptedRestoreV1(partial.input)).resolves.toMatchObject({
      kind: "confirmation-required",
      rejectedConfirmation: true,
    });
    const f = await misfitFixture(
      [archived],
      { assessmentId, reasons, choices: { [archived.id]: { action: "map-value", to: "open" } } },
      reasons,
    );
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: f.accepted.acceptedRecordId,
    });
    expect(f.commit).toHaveBeenCalledWith(
      f.candidate,
      {
        assessmentId,
        confirmationId: expect.stringMatching(/^restore-confirmation-v1:/),
        rowRules: [{ misfit: archived.id, action: "map-value", to: "open" }],
      },
      f.input.signal,
      "restore",
    );
  });

  it("refuses coded instead of producing a confirmation its channels cannot parse", async () => {
    const many = Array.from({ length: 257 }, (_, index) => ({
      ...archived,
      id: `enum/todo/status/v${String(index).padStart(3, "0")}`,
      value: `v${index}`,
    }));
    const f = await misfitFixture(many);
    await expect(admitAcceptedRestoreV1(f.input)).rejects.toMatchObject({
      code: "KST_SHAPE_ROW_RULE_INVALID",
      repair: { params: { reason: "confirmation-too-large" } },
    });
    expect(f.commit).not.toHaveBeenCalled();
    // Fewer than 256 misfits can still be more bytes than every channel's reply carries beside them.
    const wide = Array.from({ length: 120 }, (_, index) => ({
      ...archived,
      id: `enum/todo/status/w${String(index).padStart(3, "0")}`,
      value: `w${index}-${"x".repeat(200)}`,
    }));
    const g = await misfitFixture(wide);
    await expect(admitAcceptedRestoreV1(g.input)).rejects.toMatchObject({
      code: "KST_SHAPE_ROW_RULE_INVALID",
      repair: { params: { reason: "confirmation-too-large" } },
      message: expect.stringMatching(/more than 24576/u),
    });
    expect(g.commit).not.toHaveBeenCalled();
  });

  it("accepts without asking when no rows misfit", async () => {
    const f = await misfitFixture([]);
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: f.accepted.acceptedRecordId,
    });
    expect(f.commit).toHaveBeenCalledWith(f.candidate, undefined, f.input.signal, "restore");
  });
});

describe("restore rename questions", () => {
  const assessmentId = `aa2_b3:${"f".repeat(32)}` as const;
  const question = {
    id: "rename/field/Todo/title",
    kind: "field" as const,
    entity: "Todo",
    from: "title",
    options: [{ action: "rename" as const, to: "name" }, { action: "unrelated" as const }],
  };
  const renamed = { kind: "field" as const, entity: "Todo", from: "title", to: "name" };
  const archived = {
    id: "enum/Todo/status/archived",
    kind: "enum" as const,
    entity: "Todo",
    field: "status",
    value: "archived",
    rows: 1,
    options: [{ action: "map-value" as const, to: "open", rows: 1 }],
  };
  const record = (letter: string, renames?: readonly unknown[]) => ({
    acceptedRevisionId: `apr2_b3:${letter.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${letter.repeat(32)}`,
    admission: renames === undefined ? {} : { renames },
  });
  /**
   * A restore of target `b` from latest `a` (records newest first: a, m, b); `m` stored `renames`.
   * The rename assessment answers what `resolution` says.
   */
  async function renameFixture(
    resolution: {
      renames: readonly unknown[];
      questions: readonly unknown[];
      answered: object;
      dropped?: readonly unknown[];
    },
    misfits: readonly unknown[],
    confirmation?: unknown,
    middle?: readonly unknown[],
  ) {
    const f = await fixture("interpreter");
    const latest = { ...f.input.current, ...record("a") };
    const target = { ...f.input.loaded.value, ...record("b") };
    const accepted = {
      ...f.input.current,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
      head: { ...f.input.current.head, seq: 2 },
    };
    const candidate = {
      occurrence: {
        sourceManifestId: f.input.current.sourceManifestId,
        projectAssetManifestId: f.input.current.projectAssetManifestId,
      },
      gate: { kind: "allow", assessment: { assessmentId } },
    };
    f.assess.mockResolvedValue({ kind: "ready", candidate } as never);
    f.commit.mockResolvedValue({
      kind: "accepted",
      accepted,
    });
    vi.mocked(f.input.deliver).mockResolvedValue({ kind: "served" } as never);
    const entry = (row: ReturnType<typeof record>, sequence: number) => ({
      sequence,
      annotation: {
        accepted: {
          acceptedRevisionId: row.acceptedRevisionId,
          acceptedRecordId: row.acceptedRecordId,
        },
      },
    });
    const history = {
      readHistoryPage: vi.fn(async () => ({
        observationVersion: 1,
        order: "newest-first",
        entries: [entry(latest, 3), entry(record("m"), 2), entry(target, 1)],
        nextCursor: null,
      })),
      loadAcceptedRecord: vi.fn(async () => ({
        kind: "loaded",
        value: record("m", middle),
      })),
    };
    const shapeRenames = vi.fn(async () => ({ dropped: [], ...resolution }));
    const shapeMisfits = vi.fn(async () => misfits);
    const input = {
      ...f.input,
      current: latest,
      loaded: { ...f.input.loaded, value: target },
      history,
      shapeRenames,
      shapeMisfits,
      annotation: {
        operationId: "undo-1",
        ...(confirmation === undefined ? {} : { confirmation }),
      },
    } as unknown as RestoreInput;
    return { ...f, input, history, shapeRenames, shapeMisfits, accepted, candidate };
  }

  it("asks the rename questions alone, before misfits, and commits nothing", async () => {
    const f = await renameFixture({ renames: [], questions: [question], answered: {} }, [archived]);
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toEqual({
      kind: "confirmation-required",
      confirmation: { assessmentId, reasons: [], renameQuestions: [question] },
    });
    expect(f.shapeMisfits).not.toHaveBeenCalled();
    expect(f.commit).not.toHaveBeenCalled();
  });

  it("answers the questions with the inverse of the crossed records' renames", async () => {
    const f = await renameFixture({ renames: [], questions: [], answered: {} }, [], undefined, [
      renamed,
    ]);
    await admitAcceptedRestoreV1(f.input);
    // Only the record between latest and the target is loaded; its title→name runs back as name→title.
    expect(f.history.loadAcceptedRecord).toHaveBeenCalledOnce();
    expect(f.shapeRenames).toHaveBeenCalledWith(
      [],
      { composed: [{ kind: "field", entity: "Todo", from: "name", to: "title" }] },
      f.input.signal,
    );
  });

  it("counts misfits under the answered renames and repeats the answers beside them, unmarked", async () => {
    const answers = { [question.id]: { action: "rename", to: "name" } };
    const f = await renameFixture(
      { renames: [renamed], questions: [], answered: answers },
      [archived],
      { assessmentId, reasons: [], renames: answers },
    );
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toEqual({
      kind: "confirmation-required",
      confirmation: { assessmentId, reasons: [], misfits: [archived], renames: answers },
    });
    expect(f.shapeRenames).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ answers }),
      f.input.signal,
    );
    expect(f.shapeMisfits).toHaveBeenCalledWith([], f.input.signal, [renamed]);
  });

  it("stores the renames it took in the record, with the person's choices", async () => {
    const answers = { [question.id]: { action: "rename", to: "name" } };
    const f = await renameFixture(
      { renames: [renamed], questions: [], answered: answers },
      [archived],
      {
        assessmentId,
        reasons: [],
        renames: answers,
        choices: { [archived.id]: { action: "map-value", to: "open" } },
      },
    );
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: f.accepted.acceptedRecordId,
    });
    expect(f.commit).toHaveBeenCalledWith(
      f.candidate,
      {
        assessmentId,
        confirmationId: expect.stringMatching(/^restore-confirmation-v1:/),
        rowRules: [{ misfit: archived.id, action: "map-value", to: "open" }],
        renames: [renamed],
      },
      f.input.signal,
      "restore",
    );
  });

  it("stores composed renames without asking when nothing else asks", async () => {
    const f = await renameFixture({ renames: [renamed], questions: [], answered: {} }, []);
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: f.accepted.acceptedRecordId,
    });
    expect(f.commit).toHaveBeenCalledWith(
      f.candidate,
      {
        assessmentId,
        confirmationId: expect.stringMatching(/^restore-confirmation-v1:/),
        renames: [renamed],
      },
      f.input.signal,
      "restore",
    );
  });

  it("accepts with a coded warning for each composed rename that did not fit, naming where its values stay", async () => {
    const dropped = {
      rename: { kind: "field", entity: "Todo", from: "b", to: "a" },
      because: "to-already-existed",
    };
    const f = await renameFixture(
      { renames: [], questions: [], answered: {}, dropped: [dropped] },
      [],
    );
    await expect(admitAcceptedRestoreV1(f.input)).resolves.toMatchObject({
      acceptedRecordId: f.accepted.acceptedRecordId,
      warnings: [
        {
          code: "KST_RENAME_ANSWERS_INVALID",
          fault: "user",
          message: expect.stringContaining("its values stay under Todo.b"),
          repair: {
            id: "answer-shape-rename-questions",
            params: {
              reason: "composed-rename-dropped",
              rename: dropped.rename,
              because: "to-already-existed",
              keptAs: { entity: "Todo", field: "b" },
            },
          },
        },
      ],
    });
    expect(f.commit).toHaveBeenCalledWith(f.candidate, undefined, f.input.signal, "restore");
  });

  it("refuses when a crossed record cannot be read, rather than restoring without its renames", async () => {
    const f = await renameFixture({ renames: [], questions: [], answered: {} }, []);
    f.history.loadAcceptedRecord.mockResolvedValueOnce({ kind: "missing" } as never);
    await expect(admitAcceptedRestoreV1(f.input)).rejects.toThrow("cannot read the renames");
    expect(f.commit).not.toHaveBeenCalled();
  });
});
