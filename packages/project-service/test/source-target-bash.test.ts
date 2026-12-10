/**
 * The `bash` tool on the source-target surface over a real target coordinator and tool host: what a
 * run returns, how its write set lands, invocation identity, target admission and composition.
 */
import { describe, expect, test, vi } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type {
  SourceTargetBasisV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  createSourceTargetToolSurfaceV1,
  SOURCE_TARGET_RESULT_SCHEMAS_V1,
  type SourceTargetScopeV1,
  type SourceTargetToolHostV1,
} from "@karst/authoring-surface/source-target-tools";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import { PATCH_LIMITS_V1 } from "@karst/authoring-surface/agent-protocol-patch";
import { projectionFor } from "../../authoring-surface/src/serving.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { fixtureSnapshotV1 } from "./helpers/source-target-snapshot.js";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
  type SourceTargetAdapterV1,
  type SourceTargetSaveOutcomeV1,
} from "../src/source-target-authoring.js";
import {
  bindProjectAgentComposition,
  createProjectAgentCompositionMaterial,
  programTargetAdmission,
} from "../src/agent-composition.js";
import { validateKarstConfiguration } from "../src/definition.js";
import { invocationLogV1 } from "./helpers/invocation-log.js";

const target = { kind: "project" } as const;
const path = "src/app.tsx";
const initial = [{ path, source: 'const create = "title";\nconst edit = "title";\n' }];
const invocation = (n: number) => `ati1_b3:${n.toString(16).padStart(32, "0")}` as const;
const context = (n: number) => ({
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: invocation(n),
  attachment: { revision: 1 as const, client: "other" as const, key: "conversation" },
});
/** The whole result; the model's text omits its envelope. */
const unwrap = (value: unknown) =>
  (value as { structuredContent: Record<string, any> }).structuredContent;
const wireBytes = (value: unknown) =>
  Buffer.byteLength((value as { content: { text: string }[] }).content[0]!.text);

/** A project target whose admission refuses source containing BAD, and MANY with 2,000 diagnostics; writes are members under src/. */
function harness(
  options: {
    readonly scope?: SourceTargetScopeV1;
    readonly bashNetwork?: Parameters<typeof createSourceTargetToolSurfaceV1>[0]["bashNetwork"];
    /** Rewrites what the host's mutate returns, after the real write landed. */
    readonly mutated?: (result: Record<string, unknown>) => Record<string, unknown>;
  } = {},
) {
  let files: readonly TargetSourceFileV1[] = initial;
  let proposed = files;
  let seq = 0;
  let saved: SourceTargetSaveOutcomeV1 | null = null;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: { sessionId: "bash", walEpoch: "epoch", seq, projectId: `npr2_b3:${"c".repeat(32)}` },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const prepare = vi.fn<SourceTargetAdapterV1["prepare"]>(async (candidate) => {
    proposed = candidate.files;
    if (proposed.some((file) => file.source.includes("BAD")))
      return {
        kind: "refused",
        diagnostics: [
          {
            code: "KST_INTERNAL_FAULT",
            fault: "system",
            message: "fixture admission refusal",
            repair: { id: "report-system-fault" },
          },
        ],
      };
    if (proposed.some((file) => file.source.includes("MANY")))
      return {
        kind: "refused",
        diagnostics: Array.from({ length: 2000 }, (_, index) => ({
          code: "KST_INTERNAL_FAULT",
          fault: "system" as const,
          message: `fixture admission refusal ${index} ${"x".repeat(80)}`,
          repair: { id: "report-system-fault" },
        })),
      };
    return { kind: "prepared", plan: { source: true } };
  });
  const log = invocationLogV1();
  const save = vi.fn<SourceTargetAdapterV1["save"]>(async (_plan, options) => {
    files = proposed;
    seq++;
    saved = { kind: "saved", basis: basis() };
    log.record(options, basis());
    return saved;
  });
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => fixtureSnapshotV1(files, { target, basis: basis() }),
    allowsWrite: (name) => name.startsWith("src/"),
    prepare,
    save,
    ...log.lookups,
    heads: async () => null,
    ended: async () => null,
    describePrepared: async () => ({
      files: proposed,
      assessment: { outcome: "qualified" },
      confirmation: { required: false },
      diagnostics: [],
    }),
  };
  const backing = createMemorySourceTargetAuthoringBackingV1();
  const coordinator = createSourceTargetAuthoringCoordinatorV1({ target, adapter, backing });
  const real = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  /** Each observation waits for this before it returns, when set. */
  let gate: (() => Promise<void>) | undefined;
  const observe = vi.fn<SourceTargetToolHostV1["observe"]>(async (...args) => {
    const observed = await real.observe(...args);
    await gate?.();
    return observed;
  });
  /** Each preview waits for this before it prepares, when set. */
  let beforePreview: (() => Promise<void>) | undefined;
  const preview = vi.fn<NonNullable<SourceTargetToolHostV1["preview"]>>(async (...args) => {
    await beforePreview?.();
    return real.preview!(...args);
  });
  const mutated = options.mutated;
  type Settled = Awaited<ReturnType<SourceTargetToolHostV1["mutate"]>>;
  const rewritten = (result: Settled) =>
    mutated!(result as unknown as Record<string, unknown>) as unknown as Settled;
  const host: SourceTargetToolHostV1 = {
    ...real,
    observe,
    preview,
    ...(mutated === undefined
      ? {}
      : {
          mutate: async (...args) => rewritten(await real.mutate(...args)),
          recover: async (...args) => {
            const stored = await real.recover(...args);
            return stored === null ? null : rewritten(stored);
          },
        }),
  };
  const surface = () =>
    createSourceTargetToolSurfaceV1({
      host,
      protocols: ["bash", "source-edit"],
      ...(options.scope === undefined ? {} : { scope: options.scope }),
      ...(options.bashNetwork === undefined ? {} : { bashNetwork: options.bashNetwork }),
    });
  return {
    host,
    coordinator,
    surface,
    prepare,
    save,
    observe,
    preview,
    accepted: () => files,
    gate: (next: (() => Promise<void>) | undefined) => {
      gate = next;
    },
    beforePreview: (next: (() => Promise<void>) | undefined) => {
      beforePreview = next;
    },
  };
}

describe("bash runs and lands its write set", () => {
  test("an explore-only call returns its output and no edit", async () => {
    const h = harness();
    const result = unwrap(
      await h
        .surface()
        .call("bash", { script: "rg -n 'edit' src; wc -l < src/app.tsx" }, context(1)),
    );
    expect(result).toMatchObject({
      revision: 1,
      target,
      outcome: "ran",
      diagnostics: [],
      rows: [
        {
          stdout: 'src/app.tsx:2:const edit = "title";\n2\n',
          stderr: "",
          exitCode: 0,
          truncated: false,
        },
      ],
    });
    expect(result.rows[0]).not.toHaveProperty("edit");
    expect(result.rows[0]).not.toHaveProperty("discardedPaths");
    expect(h.save).not.toHaveBeenCalled();
  });

  test("an editing call is saved as one source_edit", async () => {
    const h = harness();
    const result = unwrap(
      await h.surface().call("bash", { script: "sed -i 's/title/name/g' src/app.tsx" }, context(2)),
    );
    expect(result.rows[0]).toMatchObject({
      exitCode: 0,
      truncated: false,
      edit: { status: "saved", target, paths: [path] },
    });
    expect(h.accepted()).toEqual([
      { path, source: 'const create = "name";\nconst edit = "name";\n' },
    ]);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("an admission refusal is drafted with the edit kept", async () => {
    const h = harness();
    const result = unwrap(
      await h.surface().call("bash", { script: "sed -i 's/title/BAD/' src/app.tsx" }, context(3)),
    );
    expect(result.rows[0]).toMatchObject({
      exitCode: 0,
      edit: { status: "drafted", draft: { dirty: true }, paths: [path] },
    });
    expect(result.rows[0]).not.toHaveProperty("discardedPaths");
    expect((await h.coordinator.observe("conversation")).files[0]!.source).toContain("BAD");
    expect(h.accepted()).toEqual(initial);
  });

  test("a non-zero exit submits nothing and lists the paths it changed", async () => {
    const h = harness();
    const result = unwrap(
      await h.surface().call("bash", { script: "echo x > src/new.ts; false" }, context(4)),
    );
    expect(result.rows[0]).toMatchObject({ exitCode: 1, discardedPaths: ["src/new.ts"] });
    expect(result.rows[0]).not.toHaveProperty("edit");
    expect(h.prepare).not.toHaveBeenCalled();
  });

  test("a large output with a saved edit fits the result bound and reports saved", async () => {
    const h = harness();
    const wire = await h.surface().call(
      "bash",
      {
        script:
          "sed -i 's/title/name/' src/app.tsx; yes 'line \"quoted\"' | head -n 40000; " +
          "yes err | head -n 30000 >&2; echo last-error >&2",
      },
      context(5),
    );
    expect(wireBytes(wire)).toBeLessThanOrEqual(PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes);
    const row = unwrap(wire).rows[0];
    expect(row).toMatchObject({ exitCode: 0, truncated: true, edit: { status: "saved" } });
    expect(row.stdout.startsWith('line "quoted"\n')).toBe(true);
    expect(row.stderr.endsWith("last-error\n")).toBe(true);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  // A saved edit whose result cannot be served whole: the run still reports the save, never a refusal.
  test.each([
    [
      "its material fields exceed the result bound",
      (result: Record<string, unknown>) => ({
        ...result,
        confirmation: {
          operationId: "op",
          assessmentId: `aa2_b3:${"f".repeat(32)}`,
          reasons: ["x".repeat(70_000)],
        },
      }),
      ["confirmation"],
    ],
    // An unregistered code: serving the edit's diagnostics throws.
    [
      "cannot be served",
      (result: Record<string, unknown>) => ({
        ...result,
        diagnostics: [{ code: "lower_case", fault: "user", message: "x" }],
      }),
      [],
    ],
  ])(
    "a saved edit whose result %s, with output over the bound, reports saved with output cut",
    async (_case, mutated, omitted) => {
      const h = harness({ mutated });
      const surface = h.surface();
      const script = "sed -i 's/title/name/' src/app.tsx; yes output | head -n 40000";
      const wire = await surface.call("bash", { script }, context(62));
      expect(wireBytes(wire)).toBeLessThanOrEqual(PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes);
      const result = unwrap(wire);
      expect(result).toMatchObject({
        outcome: "ran",
        rows: [{ exitCode: 0, truncated: true, edit: { status: "saved", savedBasis: {} } }],
      });
      expect(result.rows[0].stdout.startsWith("output\n")).toBe(true);
      expect(result.rows[0].edit.omitted.fields).toEqual(expect.arrayContaining(omitted));
      // An unregistered code fails the output schema at the client; recover_write serves what conforms.
      if (omitted.length > 0) expect(bashConforms(surface, result)).toBe(true);
      // A re-delivery, one after a restart (a fresh surface) and a recovery, each from the same record, report the save.
      for (const delivered of [surface, h.surface()])
        expect(unwrap(await delivered.call("bash", { script }, context(62)))).toMatchObject({
          outcome: "ran",
          rows: [{ edit: { status: "saved" } }],
        });
      expect(unwrap(await surface.call("recover_write", {}, context(62)))).toMatchObject({
        outcome: "recovered",
        result: { status: "saved" },
      });
      expect(h.save).toHaveBeenCalledTimes(1);
    },
  );

  test("interleaved calls from one observation: the second write set refuses draft-moved and applies nothing", async () => {
    const h = harness();
    let observed = 0;
    let release!: () => void;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.gate(async () => {
      observed += 1;
      if (observed === 2) release();
      await both;
    });
    const surface = h.surface();
    const [first, second] = (
      await Promise.all([
        surface.call("bash", { script: "sed -i 's/create/made/' src/app.tsx" }, context(6)),
        surface.call("bash", { script: "sed -i 's/edit/changed/' src/app.tsx" }, context(7)),
      ])
    ).map(unwrap);
    const rows = [first.rows[0], second.rows[0]];
    const statuses = rows.map((row) => row.edit.status).sort();
    expect(statuses).toEqual(["refused", "saved"]);
    const refused = rows.find((row) => row.edit.status === "refused");
    expect(refused).toMatchObject({
      discardedPaths: [path],
      edit: {
        paths: [path],
        diagnostics: [
          { code: "KST_SOURCE_TARGET_STALE", repair: { params: { reason: "draft-moved" } } },
        ],
      },
    });
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("an edit fitted to the bound does not report cut output; with long output both are fitted", async () => {
    const h = harness();
    const surface = h.surface();
    const short = await surface.call(
      "bash",
      { script: "sed -i 's/title/MANY/' src/app.tsx; echo ok" },
      context(60),
    );
    expect(wireBytes(short)).toBeLessThanOrEqual(PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes);
    const fitted = unwrap(short);
    expect(fitted.rows[0]).toMatchObject({
      stdout: "ok\n",
      stderr: "",
      truncated: false,
      edit: { status: "drafted" },
    });
    expect(fitted.rows[0].edit.diagnostics.length).toBeLessThan(2000);
    expect(fitted.rows[0].edit.omitted).toBeDefined();
    expect(bashConforms(surface, fitted)).toBe(true);
    const long = await harness()
      .surface()
      .call(
        "bash",
        { script: "sed -i 's/title/MANY/' src/app.tsx; yes output | head -n 20000" },
        context(61),
      );
    expect(wireBytes(long)).toBeLessThanOrEqual(PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes);
    const both = unwrap(long);
    expect(both).toMatchObject({
      outcome: "ran",
      rows: [{ truncated: true, edit: { status: "drafted" } }],
    });
    expect(both.rows[0].stdout.startsWith("output\n")).toBe(true);
    expect(bashConforms(surface, both)).toBe(true);
  });

  test("an execution limit refuses KST_BASH_LIMIT_EXCEEDED with the discarded paths in its repair", async () => {
    const h = harness();
    const surface = h.surface();
    const result = unwrap(
      await surface.call(
        "bash",
        { script: "echo 'export {}' > src/new.ts; while true; do :; done" },
        context(62),
      ),
    );
    expect(result).toMatchObject({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_BASH_LIMIT_EXCEEDED",
          fault: "user",
          repair: { id: "narrow-bash-script", params: { discardedPaths: ["src/new.ts"] } },
        },
      ],
    });
    expect(bashConforms(surface, result)).toBe(true);
    expect(h.prepare).not.toHaveBeenCalled();
  });

  test("a write set over the source edit bounds refuses KST_SOURCE_EDIT_REQUEST_TOO_LARGE and lists every path", async () => {
    const h = harness();
    const surface = h.surface();
    const result = unwrap(
      await surface.call(
        "bash",
        { script: "for i in $(seq 1 65); do echo 'export {}' > src/f$i.ts; done" },
        context(63),
      ),
    );
    expect(result.rows[0]).toMatchObject({
      exitCode: 0,
      edit: {
        status: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_EDIT_REQUEST_TOO_LARGE",
            repair: { params: { axis: "file-operations", limit: 64, actual: 65 } },
          },
        ],
      },
    });
    expect(result.rows[0].discardedPaths).toHaveLength(65);
    expect(bashConforms(surface, result)).toBe(true);
    expect(h.save).not.toHaveBeenCalled();
  });

  test("a cancelled script is the call's cancellation and submits nothing", async () => {
    const h = harness();
    const abort = new AbortController();
    const call = h
      .surface()
      .call(
        "bash",
        { script: "sed -i 's/title/name/' src/app.tsx; sleep 5" },
        context(8),
        abort.signal,
      );
    setTimeout(() => abort.abort(), 50);
    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(h.prepare).not.toHaveBeenCalled();
  });
});

/** The value conforms to the advertised bash output schema, as the MCP client checks it. */
const bashConforms = (surface: ReturnType<ReturnType<typeof harness>["surface"]>, value: unknown) =>
  new AjvJsonSchemaValidator().getValidator(
    surface.specs.find((spec) => spec.name === "bash")!.outputSchema as never,
  )(value).valid;
type HostFetch = NonNullable<
  NonNullable<Parameters<typeof createSourceTargetToolSurfaceV1>[0]["bashNetwork"]>["fetch"]
>;

describe("bash with dryRun", () => {
  test.each([
    ["previewed", "sed -i 's/title/name/g' src/app.tsx; echo changed"],
    ["refused", "sed -i 's/title/BAD/' src/app.tsx"],
    ["ran", "echo x > src/new.ts; echo no >&2; false"],
    ["unchanged", "cat src/app.tsx > /tmp/copy"],
  ])("reports %s and changes nothing", async (outcome, script) => {
    const h = harness();
    const surface = h.surface();
    const draft = (await h.coordinator.observe("conversation")).draft;
    const dry = unwrap(await surface.call("bash", { dryRun: true, script }, context(120)));
    expect(dry.outcome, JSON.stringify(dry)).toBe(outcome);
    expect(bashConforms(surface, dry)).toBe(true);
    expect(h.save).not.toHaveBeenCalled();
    expect(h.accepted()).toEqual(initial);
    expect((await h.coordinator.observe("conversation")).draft).toEqual(draft);
    expect(await h.coordinator.recover(invocation(120))).toBeNull();
  });

  test("a later write saves, even under the dry run's invocation id", async () => {
    const h = harness();
    const surface = h.surface();
    const script = "sed -i 's/title/name/g' src/app.tsx; echo changed";
    expect(
      unwrap(await surface.call("bash", { dryRun: true, script }, context(122))),
    ).toMatchObject({
      outcome: "previewed",
    });
    expect(unwrap(await surface.call("recover_write", {}, context(122)))).toMatchObject({
      outcome: "unknown-invocation",
    });
    const ran = unwrap(await surface.call("bash", { script }, context(122)));
    expect(ran.rows[0]).toMatchObject({ stdout: "changed\n", edit: { status: "saved" } });
    expect(bashConforms(surface, ran)).toBe(true);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("only a script that submits meets the write's admission", async () => {
    const h = harness();
    const admitDryRun = vi.fn(async () => {
      throw Object.assign(new Error("Return to latest before editing source or drafts."), {
        code: "KST_HISTORY_STATE_CONFLICT",
        fault: "user",
        repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
      });
    });
    const surface = createSourceTargetToolSurfaceV1({
      host: { ...h.host, admitDryRun },
      protocols: ["bash", "source-edit"],
    });
    const writes = "sed -i 's/title/name/g' src/app.tsx";
    expect(
      unwrap(await surface.call("bash", { dryRun: true, script: "cat src/app.tsx" }, context(124))),
    ).toMatchObject({ outcome: "unchanged" });
    expect(
      unwrap(await surface.call("bash", { dryRun: true, script: "false" }, context(125))),
    ).toMatchObject({ outcome: "ran", exitCode: 1 });
    expect(admitDryRun).not.toHaveBeenCalled();
    const refused = unwrap(
      await surface.call("bash", { dryRun: true, script: writes }, context(126)),
    );
    expect(refused).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_HISTORY_STATE_CONFLICT" }],
    });
    expect(bashConforms(surface, refused)).toBe(true);
    expect(admitDryRun).toHaveBeenCalledTimes(1);
    expect(h.preview).not.toHaveBeenCalled();
  });

  test("dryRun false is the run itself, under the same request fingerprint", async () => {
    const h = harness();
    const surface = h.surface();
    const script = "sed -i 's/title/name/g' src/app.tsx";
    const first = unwrap(await surface.call("bash", { dryRun: false, script }, context(123)));
    expect(first.rows[0].edit.status).toBe("saved");
    expect(unwrap(await surface.call("bash", { script }, context(123))).rows[0].edit.status).toBe(
      "saved",
    );
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  // A model that wrote `\b` in JSON for a sed word boundary sent U+0008.
  test("refuses a script holding a control character other than tab, LF and CR before running it", async () => {
    const h = harness();
    const surface = h.surface();
    const refused = unwrap(
      await surface.call(
        "bash",
        { script: "sed -i 's/\btitle\b/name/g' src/app.tsx" },
        context(129),
      ),
    );
    expect(refused).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message:
            "bash.script holds U+0008 at line:column 1:11; only tab, line feed and carriage return are allowed. A backslash is \\\\ in JSON.",
          repair: { params: { component: "bash", reason: "request-shape", field: "script" } },
        },
      ],
    });
    expect(bashConforms(surface, refused)).toBe(true);
    expect(h.observe).not.toHaveBeenCalled();
  });

  test("refuses view accepted and a non-boolean dryRun before running anything", async () => {
    const h = harness();
    const surface = h.surface();
    for (const [args, field] of [
      [{ dryRun: true, script: "ls", view: "accepted" }, "view"],
      [{ dryRun: "true", script: "ls" }, "dryRun"],
    ] as const) {
      const refused = unwrap(await surface.call("bash", args, context(125)));
      expect(refused).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { component: "bash", reason: "request-shape", field } },
          },
        ],
      });
      expect(bashConforms(surface, refused)).toBe(true);
    }
    expect(h.observe).not.toHaveBeenCalled();
    // view draft is the default, stated.
    expect(
      unwrap(
        await surface.call("bash", { dryRun: true, script: "ls", view: "draft" }, context(128)),
      ).outcome,
    ).toBe("unchanged");
  });

  test("assesses the write set a later bash call lands, through the replace preview, and saves nothing", async () => {
    const h = harness();
    const surface = h.surface();
    const script = "sed -i 's/title/name/g' src/app.tsx; echo changed";
    const draft = (await h.coordinator.observe("conversation")).draft;
    const previewed = unwrap(await surface.call("bash", { dryRun: true, script }, context(40)));
    expect(previewed).toMatchObject({
      revision: 1,
      target,
      outcome: "previewed",
      stdout: "changed\n",
      stderr: "",
      exitCode: 0,
      truncated: false,
      changed: { created: [], updated: [path], deleted: [] },
      assessment: { outcome: "qualified" },
      confirmation: { required: false },
      diagnostics: [],
    });
    expect(previewed).not.toHaveProperty("discardedPaths");
    expect(bashConforms(surface, previewed)).toBe(true);
    const after = 'const create = "name";\nconst edit = "name";\n';
    expect(previewed.sourcePreview.items).toEqual([{ path, before: initial[0]!.source, after }]);
    expect(h.preview).toHaveBeenCalledWith(
      target,
      expect.objectContaining({
        adapter: SOURCE_EDIT_ADAPTER_V2,
        expectedDraft: draft,
        request: { files: [{ kind: "write", path, source: after }] },
      }),
    );
    // Nothing saved: no save, the same draft, no invocation record.
    expect(h.save).not.toHaveBeenCalled();
    expect(h.accepted()).toEqual(initial);
    expect((await h.coordinator.observe("conversation")).draft).toEqual(draft);
    expect(await h.coordinator.recover(invocation(40))).toBeNull();
    const ran = unwrap(await surface.call("bash", { script }, context(41)));
    expect(ran.rows[0]).toMatchObject({
      stdout: "changed\n",
      edit: { status: "saved", diagnostics: [] },
    });
    expect(h.accepted()).toEqual([{ path, source: after }]);
  });

  test("a refused assessment carries the diagnostics the later bash edit drafts with", async () => {
    const h = harness();
    const surface = h.surface();
    const script = "sed -i 's/title/BAD/' src/app.tsx";
    const previewed = unwrap(await surface.call("bash", { dryRun: true, script }, context(42)));
    expect(previewed).toMatchObject({
      outcome: "refused",
      exitCode: 0,
      diagnostics: [{ code: "KST_INTERNAL_FAULT" }],
    });
    expect(bashConforms(surface, previewed)).toBe(true);
    const ran = unwrap(await surface.call("bash", { script }, context(43)));
    expect(ran.rows[0].edit.status).toBe("drafted");
    expect(ran.rows[0].edit.diagnostics).toEqual(previewed.diagnostics);
  });

  test("a non-zero exit returns its output and changed paths with nothing assessed", async () => {
    const h = harness();
    const surface = h.surface();
    const result = unwrap(
      await surface.call(
        "bash",
        { dryRun: true, script: "echo x > src/new.ts; echo no >&2; false" },
        context(44),
      ),
    );
    expect(result).toMatchObject({
      outcome: "ran",
      target,
      stdout: "",
      stderr: "no\n",
      exitCode: 1,
      truncated: false,
      discardedPaths: ["src/new.ts"],
      diagnostics: [],
    });
    expect(result).not.toHaveProperty("assessment");
    expect(bashConforms(surface, result)).toBe(true);
    expect(bashConforms(surface, { ...result, stdout: undefined })).toBe(false);
    // An exit-0 script that changes nothing is unchanged, also with nothing assessed.
    const unchanged = unwrap(
      await surface.call(
        "bash",
        { dryRun: true, script: "cat src/app.tsx > /tmp/copy" },
        context(57),
      ),
    );
    expect(unchanged).toMatchObject({ outcome: "unchanged", exitCode: 0, stdout: "" });
    expect(unchanged).not.toHaveProperty("discardedPaths");
    expect(bashConforms(surface, unchanged)).toBe(true);
    expect(h.preview).not.toHaveBeenCalled();
    expect(h.prepare).not.toHaveBeenCalled();
  });

  test("an execution limit or a non-UTF-8 write refuses with its diagnostic and discardedPaths, nothing assessed", async () => {
    const h = harness();
    const surface = h.surface();
    for (const [n, script, code, discardedPaths] of [
      [
        58,
        "echo 'export {}' > src/new.ts; while true; do :; done",
        "KST_BASH_LIMIT_EXCEEDED",
        ["src/new.ts"],
      ],
      [
        59,
        "echo /w== | base64 -d > src/bad.ts; sed -i 's/title/name/' src/app.tsx",
        "KST_BASH_WROTE_NON_UTF8",
        ["src/app.tsx", "src/bad.ts"],
      ],
    ] as const) {
      const result = unwrap(await surface.call("bash", { dryRun: true, script }, context(n)));
      expect(result, code).toMatchObject({
        outcome: "refused",
        target,
        discardedPaths,
        diagnostics: [{ code }],
      });
      expect(result).not.toHaveProperty("assessment");
      expect(bashConforms(surface, result)).toBe(true);
    }
    expect(h.preview).not.toHaveBeenCalled();
  });

  test("an unnamed program target refuses as bash does, with or without a basis", async () => {
    const h = harness();
    const surface = h.surface();
    const unnamed = { kind: "program" } as const;
    for (const [n, args, message] of [
      [60, { target: unnamed }, "This call names an existing program by its Program ID"],
      [
        61,
        { target: unnamed, basis: { kind: "program", intent: "create", head: null } },
        "Observation requests do not supply a mutation basis",
      ],
    ] as const) {
      const refused = unwrap(
        await surface.call("bash", { dryRun: true, script: "ls", ...args }, context(n)),
      );
      expect(refused).toMatchObject({
        outcome: "refused",
        diagnostics: [
          { code: "KST_SOURCE_REQUEST_INVALID", message: expect.stringContaining(message) },
        ],
      });
      expect(bashConforms(surface, refused)).toBe(true);
    }
    expect(h.observe).not.toHaveBeenCalled();
  });

  test("a draft moved between the run and the preparation refuses draft-moved", async () => {
    const h = harness();
    h.beforePreview(async () => {
      const moved = await h.coordinator.mutate({
        invocationId: invocation(45),
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [{ kind: "write", path: "src/other.ts", source: "BAD\n" }] },
      });
      expect(moved.status).toBe("drafted");
    });
    const surface = h.surface();
    const result = unwrap(
      await surface.call(
        "bash",
        { dryRun: true, script: "sed -i 's/title/name/' src/app.tsx; echo ran" },
        context(46),
      ),
    );
    expect(bashConforms(surface, result)).toBe(true);
    expect(result).toMatchObject({
      outcome: "refused",
      stdout: "ran\n",
      exitCode: 0,
      diagnostics: [
        { code: "KST_SOURCE_TARGET_STALE", repair: { params: { reason: "draft-moved" } } },
      ],
    });
    expect(h.save).not.toHaveBeenCalled();
  });

  test("a dry run takes only its own tool's fields, and only bash's result has run fields", async () => {
    const files = [{ kind: "write", path, source: "export {};\n" }];
    const h = harness();
    const surface = h.surface();
    expect(
      unwrap(await surface.call("bash", { dryRun: true, script: "ls", files }, context(50))),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: "bash", reason: "request-shape", field: "files" } },
        },
      ],
    });
    expect(h.observe).not.toHaveBeenCalled();
    expect(
      unwrap(await surface.call("source_edit", { dryRun: true, files, script: "ls" }, context(49))),
    ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
    expect(h.preview).not.toHaveBeenCalled();
    const sourceEdit = surface.specs.find((spec) => spec.name === "source_edit")!;
    expect(sourceEdit.outputSchema).toBe(SOURCE_TARGET_RESULT_SCHEMAS_V1.source_edit);
    expect(JSON.stringify(sourceEdit.outputSchema)).not.toMatch(/"stdout"|"ran"/u);
  });

  test("curl in a dry run exits non-zero and sends nothing, even with agent.network full", async () => {
    const fetch = vi.fn<HostFetch>(async (url) => ({
      status: 200,
      statusText: "OK",
      headers: {},
      body: new TextEncoder().encode("export const x = 1;\n"),
      url,
    }));
    const global = vi.fn();
    vi.stubGlobal("fetch", global);
    try {
      const h = harness({ bashNetwork: { network: { mode: "full" }, fetch } });
      const surface = h.surface();
      const script = "curl -sf https://example.com/x.ts -o src/x.ts";
      const result = unwrap(await surface.call("bash", { dryRun: true, script }, context(53)));
      expect(result).toMatchObject({ outcome: "ran" });
      expect(result.exitCode).not.toBe(0);
      expect(fetch).not.toHaveBeenCalled();
      expect(global).not.toHaveBeenCalled();
      // The same script without dryRun reaches the host fetch: the dry run's silence is the network being off.
      expect(unwrap(await surface.call("bash", { script }, context(54))).rows[0]).toMatchObject({
        exitCode: 0,
        edit: { status: "saved" },
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a large output is cut to fit the result bound", async () => {
    const h = harness();
    const surface = h.surface();
    const wire = await surface.call(
      "bash",
      {
        dryRun: true,
        script:
          "sed -i 's/title/name/' src/app.tsx; yes out | head -n 40000; yes err | head -n 30000 >&2; echo last-error >&2",
      },
      context(55),
    );
    expect(wireBytes(wire)).toBeLessThanOrEqual(PATCH_LIMITS_V1.sourceObservationResultUtf8Bytes);
    const result = unwrap(wire);
    expect(result).toMatchObject({ outcome: "previewed", truncated: true, exitCode: 0 });
    expect(bashConforms(surface, result)).toBe(true);
    expect(result.stdout.startsWith("out\n")).toBe(true);
    expect(result.stderr.endsWith("last-error\n")).toBe(true);
  });

  test("a cancelled dry run is the call's cancellation and assesses nothing", async () => {
    const h = harness();
    const abort = new AbortController();
    const call = h
      .surface()
      .call(
        "bash",
        { dryRun: true, script: "sed -i 's/title/name/' src/app.tsx; sleep 5" },
        context(56),
        abort.signal,
      );
    setTimeout(() => abort.abort(), 50);
    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(h.preview).not.toHaveBeenCalled();
  });

  test("a cancelled source_edit dry run keeps its coded refusal", async () => {
    const h = harness();
    expect(
      unwrap(
        await h
          .surface()
          .call("source_edit", { dryRun: true, files: "x" }, context(62), AbortSignal.abort()),
      ),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_EDIT_REQUEST_INVALID" }],
    });
  });
});

describe("bash invocation identity", () => {
  test("a re-delivered invocation without an edit returns its first run and does not rerun", async () => {
    const h = harness();
    const surface = h.surface();
    const first = unwrap(
      await surface.call("bash", { script: "echo $RANDOM$RANDOM" }, context(10)),
    );
    const again = unwrap(
      await surface.call("bash", { script: "echo $RANDOM$RANDOM" }, context(10)),
    );
    expect(again).toEqual(first);
    expect(h.observe).toHaveBeenCalledTimes(1);
    expect(unwrap(await surface.call("bash", { script: "echo other" }, context(10)))).toMatchObject(
      {
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { component: "bash", reason: "request-shape" } },
          },
        ],
      },
    );
    expect(bashConforms(surface, first)).toBe(true);
  });

  test("concurrent deliveries of one invocation share one run", async () => {
    const h = harness();
    const surface = h.surface();
    const script = "sed -i 's/title/name/' src/app.tsx; echo $RANDOM$RANDOM";
    const [first, second] = (
      await Promise.all([
        surface.call("bash", { script }, context(12)),
        surface.call("bash", { script }, context(12)),
      ])
    ).map(unwrap);
    expect(second.rows[0].stdout).toBe(first.rows[0].stdout);
    expect(second.rows[0].edit).toEqual(first.rows[0].edit);
    expect(h.observe).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledTimes(1);
  });

  test("recover_write waits for a script still running under its invocation", async () => {
    const h = harness();
    const surface = h.surface();
    let observing!: () => void;
    const observed = new Promise<void>((resolve) => {
      observing = resolve;
    });
    let release!: () => void;
    h.gate(() => {
      observing();
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const running = surface.call(
      "bash",
      { script: "sed -i 's/title/name/' src/app.tsx" },
      context(13),
    );
    await observed;
    h.gate(undefined);
    const recovering = surface.call("recover_write", {}, context(13));
    release();
    const [ran, recovered] = (await Promise.all([running, recovering])).map(unwrap);
    expect(ran.rows[0].edit.status).toBe("saved");
    expect(recovered).toMatchObject({
      outcome: "recovered",
      result: { status: "saved", savedBasis: ran.rows[0].edit.savedBasis },
    });
  });

  test("the durable record binds the script: after a restart a different script under a stored id refuses", async () => {
    const h = harness();
    await h.surface().call("bash", { script: "sed -i 's/title/name/' src/app.tsx" }, context(14));
    const changed = unwrap(
      await h
        .surface()
        .call("bash", { script: "sed -i 's/title/other/' src/app.tsx" }, context(14)),
    );
    expect(changed).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: "bash", reason: "request-shape" } },
        },
      ],
    });
    const otherView = unwrap(
      await h
        .surface()
        .call(
          "bash",
          { script: "sed -i 's/title/name/' src/app.tsx", view: "accepted" },
          context(14),
        ),
    );
    expect(otherView).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.observe).toHaveBeenCalledTimes(1);
    // An id another tool recorded is not a bash run.
    await h
      .surface()
      .call(
        "source_edit",
        { files: [{ kind: "write", path: "src/x.ts", source: "export {};\n" }] },
        context(15),
      );
    expect(unwrap(await h.surface().call("bash", { script: "ls" }, context(15)))).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
  });

  test("a re-delivered invocation with an edit answers from the record, after a restart without its output", async () => {
    const h = harness();
    const script = "sed -i 's/title/name/' src/app.tsx; echo done";
    const first = unwrap(await h.surface().call("bash", { script }, context(11)));
    expect(first.rows[0]).toMatchObject({ stdout: "done\n", edit: { status: "saved" } });
    // A fresh surface (a restart) remembers nothing: the coordinator's record answers.
    const restarted = unwrap(await h.surface().call("bash", { script }, context(11)));
    expect(restarted.rows[0]).toMatchObject({
      stdout: "",
      exitCode: 0,
      truncated: false,
      stderr: "bash: this invocation already ran; its output was not retained\n",
      edit: { status: "saved", savedBasis: first.rows[0].edit.savedBasis },
    });
    expect(h.save).toHaveBeenCalledTimes(1);
    expect(h.accepted()).toEqual([
      { path, source: 'const create = "name";\nconst edit = "name";\n' },
    ]);
    // recover_write returns the same edit for a lost reply.
    expect(unwrap(await h.surface().call("recover_write", {}, context(11)))).toMatchObject({
      outcome: "recovered",
      result: { status: "saved", savedBasis: first.rows[0].edit.savedBasis },
    });
  });

  test("an interpreter that does not load refuses KST_MALFORMED_WIRE_INPUT and leaves the invocation free to run on retry", async () => {
    const h = harness();
    const surface = h.surface();
    const script = "sed -i 's/title/name/' src/app.tsx; echo done";
    // The runner's import of just-bash rejects, as a chunk the release could not deliver.
    vi.doMock("../../authoring-surface/node_modules/just-bash", () => {
      throw new Error("Failed to fetch dynamically imported module: just-bash");
    });
    try {
      expect(unwrap(await surface.call("bash", { script }, context(16)))).toMatchObject({
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_INTERNAL_FAULT",
            fault: "system",
            repair: {
              id: "report-system-fault",
              params: { reason: "bash-interpreter-unavailable" },
            },
          },
        ],
      });
    } finally {
      vi.doUnmock("../../authoring-surface/node_modules/just-bash");
    }
    expect(h.save).not.toHaveBeenCalled();
    const retried = unwrap(await surface.call("bash", { script }, context(16)));
    expect(retried.rows[0]).toMatchObject({
      stdout: "done\n",
      exitCode: 0,
      edit: { status: "saved" },
    });
    expect(h.save).toHaveBeenCalledTimes(1);
  });
});

describe("bash target admission", () => {
  test("a program conversation without project access cannot target the project", async () => {
    const scope: SourceTargetScopeV1 = {
      defaultTarget: { kind: "program", programId: "notes" },
      projectTarget: false,
      admit: programTargetAdmission({
        programId: "notes",
        projectSource: false,
        creatingConversation: async () => undefined,
      }),
    };
    const h = harness({ scope });
    const result = unwrap(
      await h.surface().call("bash", { target, script: "cat src/app.tsx" }, context(20)),
    );
    expect(result).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT" }],
    });
    expect(h.observe).not.toHaveBeenCalled();
  });

  test("an unnamed program target refuses KST_SOURCE_REQUEST_INVALID", async () => {
    const h = harness();
    expect(
      unwrap(
        await h.surface().call("bash", { target: { kind: "program" }, script: "ls" }, context(21)),
      ),
    ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
    expect(h.observe).not.toHaveBeenCalled();
  });
});

describe("bash composition", () => {
  const material = (protocols: readonly string[], agent: Record<string, unknown> = {}) =>
    createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configurationPath: "/project/karst.config.json",
      clientEnabled: true,
      servingProjection: projectionFor(undefined),
      configuration: validateKarstConfiguration({
        data: { database: { kind: "pglite" } },
        agent: { protocols, ...agent },
      }),
    });

  test("bash alone composes the target surface and serves bash from it", async () => {
    const h = harness();
    const composed = material(["bash"]);
    const names = composed.manifest.tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "bash",
        "recover_write",
        "accept_draft",
        "source_read",
        "source_list",
        "source_search",
      ]),
    );
    expect(names.filter((name) => ["apply_patch", "source_edit"].includes(name))).toEqual([]);
    expect(composed.sourceTarget).toBe(true);
    const host: ProtocolHost = { sourceTargetHost: h.host, acceptedSource: async () => null };
    const bound = bindProjectAgentComposition(composed, host);
    expect(
      unwrap(
        await bound.surface.call(
          "bash",
          { script: "sed -i 's/title/name/' src/app.tsx" },
          context(30),
        ),
      ).rows[0],
    ).toMatchObject({ edit: { status: "saved" } });
  });

  test("a composition without bash advertises no bash tool", () => {
    const names = material(["patch", "source-edit"]).manifest.tools.map((tool) => tool.name);
    expect(names).not.toContain("bash");
    expect(names).toEqual(expect.arrayContaining(["apply_patch", "source_edit"]));
  });

  test("the material keeps the agent network setting for bash", () => {
    expect(material(["bash"]).agentNetwork).toEqual({ mode: "full" });
    expect(
      material(["bash"], { network: "allowlist", networkAllow: ["https://registry.npmjs.org/"] })
        .agentNetwork,
    ).toEqual({ mode: "allowlist", prefixes: ["https://registry.npmjs.org/"] });
  });
});
