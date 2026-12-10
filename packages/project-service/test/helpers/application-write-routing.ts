/**
 * The `application_write` tool over a real tool host and coordinator, on an adapter that answers each
 * catalog branch from fixed values and records what it was asked: which branch a request reached, and
 * what the served result is. `dirty()` and `draftOnly()` put the conversation where a batch cannot run.
 */
import { vi } from "vitest";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type {
  SourceTargetBasisV1,
  SourceTargetCatalogInstanceResultV1,
  SourceTargetV1,
  TargetSourceFileV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  createSourceTargetToolSurfaceV1,
  SOURCE_TARGET_RESULT_SCHEMAS_V1,
} from "@karst/authoring-surface/source-target-tools";
import {
  createClassifierDraftOnlyModes,
  withClassifierDraftOnly,
} from "@karst/classifier/draft-only";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../../src/source-target-tool-host.js";
import { fixtureSnapshotV1, type FixtureSnapshotOptionsV1 } from "./source-target-snapshot.js";
import { invocationLogV1 } from "./invocation-log.js";

const resultAjv = new AjvJsonSchemaValidator();
const resultValidators = new Map<string, ReturnType<AjvJsonSchemaValidator["getValidator"]>>();
function resultValidator(name: "application_write" | "recover_write") {
  let validator = resultValidators.get(name);
  if (validator === undefined) {
    validator = resultAjv.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never);
    resultValidators.set(name, validator);
  }
  return validator;
}

const ROUTING_FILES: readonly TargetSourceFileV1[] = [
  { path: "src/App.tsx", source: "export const value = 1;\n" },
  { path: "src/Keep.ts", source: "export const keep = true;\n" },
];
export const ROUTED_TEMPLATE = {
  instance: "i:made",
  name: "Card",
  covered: true,
  declared: [{ slot: "title", name: "CardTitle", key: "c:title" }],
  link: "absent",
  skippedChecks: { normalization: [], moduleTypeChecks: ["src/Card.tsx"] },
} as const;
export const ROUTED_ASSEMBLY = {
  covered: true,
  assembly: {
    id: "a:made",
    path: "src/crud.assembly.ts",
    blueprint: { name: "Crud", version: `v:${"0".repeat(32)}` },
    params: { title: "Notes" },
  },
  parts: [
    { part: "list", instance: "i:list", name: "List", declared: [] },
    { part: "collection", state: "borrowed", collection: "notes" },
  ],
} as const;
export const ROUTED_REMOVAL = {
  instances: ["i:k1"],
  declarations: [{ instance: "i:k1", path: "src/App.tsx", name: "Gone" }],
  routes: [],
  collections: [],
  kept: [{ path: "src/App.tsx", reason: "code" }],
  deadLinks: [],
} as const;

const KEY = "conversation";
const PROJECT = { kind: "project" } as const;
export const routingInvocation = (index: number) =>
  `ati1_b3:${index.toString(16).padStart(32, "0")}` as const;

export function routingHarness(
  options: {
    readonly target?: SourceTargetV1;
    /** What marker changes and removals plan, and a refused plan's diagnostics. */
    readonly plan?: SourceTargetCatalogInstanceResultV1;
    /** The approval a save's assessment asks for. */
    readonly assessment?: { readonly assessmentId: `aa2_b3:${string}`; readonly reasons: string[] };
    /** What the approval covers: the adapter's `confirmationCoverage`; absent, the adapter has none. */
    readonly coverage?: SourceTargetAdapterV1["confirmationCoverage"];
    /** The diagnostics a draft's admission refuses with. */
    readonly admission?: readonly never[] | readonly Record<string, unknown>[];
    /** The project's files at the first revision. */
    readonly files?: readonly TargetSourceFileV1[];
    /** The files a prepared batch saves, from the files before it. */
    readonly batchFiles?: (files: readonly TargetSourceFileV1[]) => readonly TargetSourceFileV1[];
    /** The records the files' markers name; default none. */
    readonly catalogRecords?: FixtureSnapshotOptionsV1["catalogRecords"];
    /** A held start's repair stands (`repairsCleanDraft`). */
    readonly heldRepair?: true;
  } = {},
) {
  const target = options.target ?? PROJECT;
  let files = options.files ?? ROUTING_FILES;
  let preparedFiles = files;
  let seq = 0;
  const faults: { next?: "after" } = {};
  const log = invocationLogV1();
  const basis = (): SourceTargetBasisV1 =>
    target.kind === "program"
      ? { kind: "program", intent: "update", head: `mpr1_b3:${"e".repeat(32)}` }
      : {
          kind: "project",
          snapshot: {
            revision: 3,
            accepted: {
              acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
              acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
            },
            head: {
              sessionId: "routing",
              walEpoch: "epoch",
              seq,
              projectId: `npr2_b3:${"c".repeat(32)}`,
            },
            derivationContextId: `dc1_b3:${"d".repeat(32)}`,
          },
        };
  const plan: SourceTargetCatalogInstanceResultV1 = options.plan ?? {
    kind: "planned",
    basis: "instance-basis",
    files: [{ path: "src/App.tsx", source: "export const value = 2;\n" }],
  };
  const prepare = vi.fn<SourceTargetAdapterV1["prepare"]>(async (candidate) => {
    preparedFiles = candidate.files;
    return options.admission === undefined
      ? { kind: "prepared", plan: { source: true } }
      : { kind: "refused", diagnostics: options.admission as never };
  });
  const save = vi.fn<SourceTargetAdapterV1["save"]>(async (_plan, saveOptions) => {
    files = preparedFiles;
    seq += 1;
    log.record(saveOptions, basis());
    if (faults.next === "after") {
      delete faults.next;
      throw new Error("save outcome lost");
    }
    return { kind: "saved", basis: basis() };
  });
  const instances = vi.fn<NonNullable<SourceTargetAdapterV1["instances"]>>(async (query) =>
    query.kind === "list"
      ? { kind: "listed", instances: [] }
      : plan.kind === "planned" && (query.kind === "remove" || query.kind === "assembly-remove")
        ? { ...plan, removal: ROUTED_REMOVAL as never }
        : plan,
  );
  const prepareInstanceUpdate = vi.fn<NonNullable<SourceTargetAdapterV1["prepareInstanceUpdate"]>>(
    async (query) =>
      plan.kind === "refused"
        ? plan
        : {
            kind: "prepared",
            plan: { update: query.id },
            ...(query.kind === "assembly-update" ? { dropped: { list: ["root/title"] } } : {}),
          },
  );
  const prepareTemplateFills = vi.fn<NonNullable<SourceTargetAdapterV1["prepareTemplateFills"]>>(
    async (fills, _snapshot, { draft }) => {
      // As the filler reports it, an `existing-module` create is unrendered: nothing in its module names it.
      const templates = fills.map((fill) =>
        "blueprint" in fill
          ? ROUTED_ASSEMBLY
          : fill.placement.kind === "existing-module"
            ? { ...ROUTED_TEMPLATE, unrendered: true }
            : ROUTED_TEMPLATE,
      ) as never;
      return draft === undefined
        ? { kind: "prepared", plan: { fill: true }, templates }
        : {
            kind: "drafted",
            files: [...draft, { path: "src/Card.tsx", source: "export const Card = 1;\n" }],
            templates,
          };
    },
  );
  const prepareBatch = vi.fn<NonNullable<SourceTargetAdapterV1["prepareBatch"]>>(async (batch) => {
    if (options.batchFiles !== undefined) preparedFiles = options.batchFiles(files);
    return {
      kind: "prepared",
      plan: { batch: true },
      entries: batch.entries.map(() => ({ changed: true })),
    };
  });
  const confirmationPlan = vi.fn<NonNullable<SourceTargetAdapterV1["confirmationPlan"]>>(
    (held, id) => ({ held, id }) as never,
  );
  const releasePrepared = vi.fn<NonNullable<SourceTargetAdapterV1["releasePrepared"]>>(
    async () => {},
  );
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () =>
      fixtureSnapshotV1(files, {
        target,
        basis: basis(),
        ...(options.catalogRecords === undefined ? {} : { catalogRecords: options.catalogRecords }),
      }),
    allowsWrite: (path) => path.startsWith("src/"),
    prepare,
    save,
    // A project save records its metadata, the default milestone (none) captured.
    ...(target.kind === "project"
      ? {
          captureMetadata: async (metadata) => ({
            ...metadata,
            milestoneId: metadata?.milestoneId ?? null,
          }),
        }
      : {}),
    instances,
    prepareInstanceUpdate,
    prepareTemplateFills,
    prepareBatch,
    confirmationForPlan: () => options.assessment ?? null,
    ...(options.coverage === undefined ? {} : { confirmationCoverage: options.coverage }),
    confirmationPlan,
    releasePrepared,
    ...(options.heldRepair === undefined ? {} : { repairsCleanDraft: () => true }),
    ...log.lookups,
    heads: async () => null,
    ended: async () => null,
  };
  const backing = createMemorySourceTargetAuthoringBackingV1();
  const observeModules = vi.fn();
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing,
    observeModules,
  });
  const host = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  const modes = createClassifierDraftOnlyModes();
  const tools = createSourceTargetToolSurfaceV1({ host: withClassifierDraftOnly(host, modes) });
  let calls = 0;
  const context = (index: number) => ({
    revision: 1 as const,
    transport: "mcp" as const,
    invocationId: routingInvocation(index),
    attachment: { revision: 1 as const, client: "pi" as const, key: KEY },
  });
  const tool = async (name: string, args: object, index = ++calls) =>
    (
      (await tools.call(name, args as never, context(index))) as {
        structuredContent: Record<string, any>;
      }
    ).structuredContent;
  return {
    adapter,
    backing,
    coordinator,
    host,
    tool,
    faults,
    prepare,
    save,
    instances,
    prepareInstanceUpdate,
    prepareTemplateFills,
    prepareBatch,
    confirmationPlan,
    releasePrepared,
    observeModules,
    /** The head moves and no source changes, as a library swap admits. */
    advanceHead: () => {
      seq += 1;
    },
    files: () => files,
    write: (args: object, index?: number) => tool("application_write", args, index),
    recover: (index: number) => tool("recover_write", {}, index),
    /** One operation, and its index for a later recovery. */
    entry: async (operation: object, extra: object = {}) => {
      const index = ++calls;
      return {
        index,
        result: await tool("application_write", { operations: [operation], ...extra }, index),
      };
    },
    /** This conversation's draft holds an edit. */
    dirty: async () => {
      await coordinator.mutate({
        invocationId: routingInvocation(1_000_000 + ++calls),
        attachmentKey: KEY,
        operation: "catalog-instance-detach",
        instanceId: "i:dirty",
        draftOnly: true,
      });
      instances.mockClear();
    },
    /** This conversation's writes are draft-only until the return value runs. */
    draftOnly: () => {
      modes.begin(KEY, "hold");
      return () => modes.end(KEY, "hold");
    },
    draft: async () => (await coordinator.observe(KEY)).draft,
    /** The whole result against the schema the Pi bridge validates `structuredContent` with. */
    validate: (name: "application_write" | "recover_write", value: unknown) =>
      resultValidator(name)(value),
  };
}
