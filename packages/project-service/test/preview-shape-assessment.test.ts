/**
 * A streamed preview's data shape assessment on the real project service over SQLite: a candidate
 * whose save would ask a rename question, list a misfit or refuse a retype is held, read-only,
 * and one that adds a collection or a defaulted field is not. One service runs the whole file;
 * its customers and orders hold rows, and only the last two cases save.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";

import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  type Fixture,
  type Lane,
} from "./helpers/program-lifecycle.js";
import { openAgent } from "./helpers/ephemeral-runtime.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { confirmProjectControl } from "../../cli/src/project/control-client.js";
import { createProjectSourceTargetAdapterV1 } from "../src/project-source-target.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetPreviewShapeInputV1,
  type SourceTargetPreviewShapeV1,
} from "../src/source-target-authoring.js";
import type { ShapeRename } from "@karst/app-host/shape-activation";
import type { JsonValue } from "@karst/nf-core";
import {
  assessPublishedProjectShapeTransition,
  type ProjectShapeTransitionAssessmentV1,
} from "../src/project-shape-misfits.js";
import { SqliteInfrastructure } from "../src/sqlite-infrastructure.js";
import { SQLITE_DATABASE_RELATIVE_PATH } from "../src/pglite-runtime-manifest.js";
import { PRODUCTION_HOST_PROCESS_TENANT_ID } from "../src/production-host-activation.js";
import { publicationAt } from "../src/publication-store.js";

type Json = Record<string, any>;

const NAME = '  name: { type: "text", required: true },\n';
const LEGACY = '  legacy: { type: "text" },\n';
const TOTAL = '  total: { type: "number", required: true },\n';
const schema = (customers: string, orders = TOTAL, extra = "") =>
  'import { collection } from "karst/db";\n' +
  `export const Customers = collection("customers", {\n${customers}});\n` +
  `export const Orders = collection("orders", {\n${orders}});\n` +
  extra;
const APP = (text: string) => `export default function App() { return <main>${text}</main>; }\n`;
const write = (path: string, source: string) => ({ kind: "write", path, source });

let selected: Fixture;
let lane: Lane;
let agent: Awaited<ReturnType<typeof openAgent>>;
let invocation = 0;
const counts: Record<string, number> = {};
const holder = globalThis as { __karstWorkSinkV1?: unknown };

beforeAll(async () => {
  holder.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => void (counts[name] = (counts[name] ?? 0) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  selected = await lifecycleFixture({
    "src/app.tsx": APP("Rows"),
    "src/schema.ts": schema(NAME + LEGACY),
  });
  lane = await startRuntime(selected);
  // `expect.poll` runs only inside a test.
  for (const deadline = Date.now() + 120_000; ;) {
    const delivery = (await lane.runtime.status()).delivery as Json;
    if (delivery.kind === "served" && delivery.acceptedHead?.seq === 0) break;
    if (Date.now() > deadline) throw new Error(`not served: ${JSON.stringify(delivery)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  agent = await openAgent(selected.project);
  for (const [collection, data] of [
    ["customers", [{ name: "Ada", legacy: "kept" }, { name: "Bo" }]],
    ["orders", [{ total: 5 }]],
  ] as const) {
    const created = await agent.call("data_create", { collection, data }, ++invocation);
    expect(created, JSON.stringify(created)).toMatchObject({ outcome: "created" });
  }
}, 240_000);

afterAll(async () => {
  agent?.close();
  await cleanupLifecycle();
  delete holder.__karstWorkSinkV1;
});

/** Every application table's rows: what a preview must not write. */
async function durable() {
  const db = new DatabaseSync(join(selected.project.root, SQLITE_DATABASE_RELATIVE_PATH), {
    readOnly: true,
  });
  try {
    const tables = (
      db.prepare("select name from sqlite_master where type = 'table' order by name").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    const rows = Object.fromEntries(
      tables.map((name) => [
        name,
        db.prepare(`select * from "${name.replaceAll('"', '""')}"`).all(),
      ]),
    );
    return { rows };
  } finally {
    db.close();
  }
}

const shapeHolds = (diff: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(diff).filter(([name]) => name.startsWith("project-service.preview.held.shape-")),
  );

/**
 * Streams a `source_edit` call writing `files`, one delta per file, waiting after each until
 * `settled(diff)` holds; then waits for the target's queue (a `source_list` call queues behind
 * the preparation) and cancels the call. Returns the counts it added.
 */
async function stream(
  files: readonly ReturnType<typeof write>[],
  settled: (diff: Record<string, number>, index: number) => boolean,
): Promise<Record<string, number>> {
  const before = { ...counts };
  const diff = () =>
    Object.fromEntries(
      Object.entries(counts)
        .map(([name, value]) => [name, value - (before[name] ?? 0)] as const)
        .filter(([, value]) => value !== 0),
    );
  const id = ++invocation;
  agent.notify({ phase: "start", toolName: "source_edit" }, id);
  for (const [index, file] of files.entries()) {
    agent.notify(
      {
        phase: "delta",
        delta:
          (index === 0 ? '{"files":[' : ",") +
          JSON.stringify(file) +
          (index === files.length - 1 ? "]}" : ""),
      },
      id,
    );
    await expect.poll(() => settled(diff(), index), { timeout: 120_000, interval: 50 }).toBe(true);
  }
  const listed = await agent.call("source_list", {}, ++invocation);
  expect(listed.outcome, JSON.stringify(listed)).not.toBe("refused");
  const reverted = counts["project-service.preview.reverted"] ?? 0;
  agent.notify({ phase: "cancel" }, id);
  await expect
    .poll(() => counts["project-service.preview.reverted"] ?? 0, { timeout: 60_000 })
    .toBe(reverted + 1);
  return diff();
}

describe("a streamed candidate's shape on the project database", () => {
  it("a remove with an add holds as a rename question", async () => {
    const before = await durable();
    const diff = await stream(
      [write("src/schema.ts", schema(NAME + '  nickname: { type: "text" },\n'))],
      (now) => (now["project-service.preview.held.shape-question"] ?? 0) > 0,
    );
    expect(shapeHolds(diff)).toEqual({ "project-service.preview.held.shape-question": 1 });
    expect(diff["project-service.shape-read.preview"]).toBe(1);
    expect(diff["project-service.shape-read.admission"]).toBeUndefined();
    expect(await durable()).toEqual(before);
  });

  it("a required field without a default on a populated collection holds as a misfit; a later candidate with the same declarations reads nothing", async () => {
    const before = await durable();
    const diff = await stream(
      [
        write(
          "src/schema.ts",
          schema(NAME + LEGACY + '  email: { type: "text", required: true },\n'),
        ),
        write("src/app.tsx", APP("Misfit")),
      ],
      (now, index) => (now["project-service.preview.held.shape-misfit"] ?? 0) > index,
    );
    // Both candidates hold; the second's equal assessment is the call's memo.
    expect(shapeHolds(diff)).toEqual({ "project-service.preview.held.shape-misfit": 2 });
    expect(diff["project-service.shape-read.preview"]).toBe(1);
    expect(await durable()).toEqual(before);
  });

  it("a retype holds `shape-retype`", async () => {
    const diff = await stream(
      [
        write(
          "src/schema.ts",
          schema(NAME + LEGACY, '  total: { type: "text", required: true },\n'),
        ),
      ],
      (now) => (now["project-service.preview.held.shape-retype"] ?? 0) > 0,
    );
    expect(shapeHolds(diff)).toEqual({ "project-service.preview.held.shape-retype": 1 });
  });

  it("an added collection and an added field with a default are previewable", async () => {
    const before = await durable();
    const diff = await stream(
      [
        write(
          "src/schema.ts",
          schema(
            NAME +
              LEGACY +
              '  tier: { type: "enum", values: ["basic", "gold"], required: true, default: "basic" },\n',
            TOTAL,
            'export const Notes = collection("notes", { body: { type: "text" } });\n',
          ),
        ),
      ],
      (now) => (now["project-service.shape-read.preview"] ?? 0) > 0,
    );
    // Read, not held: what delivery then does with the server change is its own.
    expect(diff["project-service.shape-read.preview"]).toBe(1);
    expect(shapeHolds(diff)).toEqual({});
    expect(await durable()).toEqual(before);
  });

  it("an unchanged shape reads nothing", async () => {
    const diff = await stream(
      [write("src/app.tsx", APP("Client only"))],
      // Painted or held by delivery: the candidate passed its shape step.
      (now) =>
        Object.keys(now).some(
          (name) =>
            name === "project-service.preview.successor-bytes" ||
            name.startsWith("project-service.preview.held."),
        ),
    );
    expect(diff["project-service.shape-read.preview"]).toBeUndefined();
    expect(shapeHolds(diff)).toEqual({});
  });
});

describe("what a held shape lists, and what its read writes", () => {
  /** The SQLite port the runtime's lifecycle opens, over the project's own file. */
  function projectDatabase() {
    const db = new DatabaseSync(join(selected.project.root, SQLITE_DATABASE_RELATIVE_PATH), {
      readOnly: true,
    });
    let instance: string;
    try {
      instance = (
        db.prepare("select value from karst_control where key = 'project-instance'").get() as {
          value: string;
        }
      ).value;
    } finally {
      db.close();
    }
    return new SqliteInfrastructure(selected.project, instance);
  }

  /**
   * Prepares a candidate writing `source` as the schema through an adapter over the runtime's
   * host and the given port; returns its preview shape and, when `save`, what its save answers.
   */
  async function prepareListed(
    shapeTransition: ProjectShapeTransitionAssessmentV1,
    source: string,
    save = true,
  ) {
    return withPrepared(shapeTransition, source, async (prepared, adapter) => {
      const shape = await prepared.shape();
      const saved: Json = save ? ((await adapter.save(prepared.plan)) as Json) : {};
      return { shape, saved };
    });
  }

  /** Runs `use` with a candidate writing `source` as the schema, prepared over the runtime's host. */
  async function withPrepared<T>(
    shapeTransition: ProjectShapeTransitionAssessmentV1,
    source: string,
    use: (
      prepared: {
        readonly plan: JsonValue;
        readonly shape: (given?: SourceTargetPreviewShapeInputV1) => Promise<unknown>;
      },
      adapter: ReturnType<typeof createProjectSourceTargetAdapterV1>,
    ) => Promise<T>,
    renames?: readonly ShapeRename[],
  ): Promise<T> {
    const runtime = await lane.session.useAuthoring((authoring) => authoring);
    const adapter = createProjectSourceTargetAdapterV1({
      entryModule: "src/app.tsx",
      host: runtime.host,
      history: lane.history,
      derivationContext: runtime.derivationContext,
      deliver: async () => {},
      shapeTransition,
    });
    const coordinator = createSourceTargetAuthoringCoordinatorV1({
      target: { kind: "project" },
      adapter,
      backing: createMemorySourceTargetAuthoringBackingV1(),
    });
    return coordinator.withPreparedCandidate(
      {
        attachmentKey: "listed-rows",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [write("src/schema.ts", source)] },
        ...(renames === undefined ? {} : { renames }),
      },
      async (prepared) => {
        if (prepared.kind !== "prepared") throw new Error(JSON.stringify(prepared));
        return use(prepared, adapter);
      },
    );
  }

  /** The runtime's assessment, without its unchanged short-cut, over the project's file and history. */
  function realAssessment(): ProjectShapeTransitionAssessmentV1 {
    const database = projectDatabase();
    return (target, { choices: _choices, ...renames }, signal) =>
      database.withDatabasePort((port) =>
        assessPublishedProjectShapeTransition({
          port,
          tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
          publicationAt: (selector) => publicationAt(lane.history, selector),
          target,
          renames,
          signal,
        }),
      );
  }

  it("a refused read holds `shape-refused`; only an uncoded error carries its fault for the log", async () => {
    const fault = new TypeError("port broke");
    const coded = Object.assign(new Error("busy"), { code: "KST_DATABASE_EXECUTION_FAILED" });
    const thrower =
      (error: Error): ProjectShapeTransitionAssessmentV1 =>
      async () => {
        throw error;
      };
    const source = schema(NAME + LEGACY + '  email: { type: "text", required: true },\n');
    expect((await prepareListed(thrower(fault), source, false)).shape).toEqual({
      kind: "held",
      reason: "shape-refused",
      renameQuestions: [],
      misfits: [],
      fault,
    });
    expect((await prepareListed(thrower(coded), source, false)).shape).toEqual({
      kind: "held",
      reason: "shape-refused",
      renameQuestions: [],
      misfits: [],
    });
  });

  it("a held shape lists the rename questions and misfits the save would list, with the same ids", async () => {
    const listed = (source: string) => prepareListed(realAssessment(), source);

    const question = await listed(schema(NAME + '  nickname: { type: "text" },\n'));
    expect(question.saved.kind).toBe("confirmation-required");
    expect(question.saved.confirmation.renameQuestions).toHaveLength(1);
    expect(question.shape).toEqual({
      kind: "held",
      reason: "shape-question",
      renameQuestions: question.saved.confirmation.renameQuestions,
      misfits: [],
    });

    const misfit = await listed(
      schema(NAME + LEGACY + '  email: { type: "text", required: true },\n'),
    );
    expect(misfit.saved.kind).toBe("confirmation-required");
    expect(misfit.saved.confirmation.misfits).toHaveLength(1);
    expect(misfit.shape).toEqual({
      kind: "held",
      reason: "shape-misfit",
      renameQuestions: [],
      misfits: misfit.saved.confirmation.misfits,
      // A required field added to a populated collection: its delete selects every row.
      selections: { [misfit.saved.confirmation.misfits[0].id]: "where:all" },
    });
  });

  it("a declared rename and an answered rename question are previewable with their renames", async () => {
    const renamed = schema(NAME + '  nickname: { type: "text" },\n');
    const rename = { kind: "field", entity: "Customers", from: "legacy", to: "nickname" } as const;
    const asked = await withPrepared(realAssessment(), renamed, async (prepared) => {
      const held = (await prepared.shape()) as SourceTargetPreviewShapeV1;
      if (held.kind !== "held") throw new Error(JSON.stringify(held));
      const [question] = held.renameQuestions;
      expect(question).toMatchObject({ kind: "field", from: "legacy" });
      const entity = (question as { entity: string }).entity;
      expect(
        await prepared.shape({ answers: { [question!.id]: { action: "rename", to: "nickname" } } }),
      ).toEqual({ kind: "previewable", renames: [{ ...rename, entity }], rowRules: [] });
      return { entity, id: question!.id };
    });
    const { entity } = asked;
    // A streamed call's declared renames are in the prepared plan, as its save declares them.
    const declared = [{ ...rename, entity }];
    await withPrepared(
      realAssessment(),
      renamed,
      async (prepared) => {
        expect(await prepared.shape()).toEqual({
          kind: "previewable",
          renames: declared,
          rowRules: [],
        });
      },
      declared,
    );
    // A later prefix that keeps the field asks nothing: the earlier answer, whose question is gone,
    // is not taken.
    const kept = schema(NAME + LEGACY + '  nickname: { type: "text" },\n');
    await withPrepared(realAssessment(), kept, async (prepared) => {
      expect(
        await prepared.shape({ answers: { [asked.id]: { action: "rename", to: "nickname" } } }),
      ).toEqual({ kind: "previewable", renames: [], rowRules: [] });
    });
  });

  it("answered misfits are previewable with their rules; a delete only with the selection listed", async () => {
    const required = schema(NAME + LEGACY + '  email: { type: "text", required: true },\n');
    await withPrepared(realAssessment(), required, async (prepared) => {
      const held = (await prepared.shape()) as SourceTargetPreviewShapeV1;
      if (held.kind !== "held") throw new Error(JSON.stringify(held));
      const [misfit] = held.misfits;
      expect(misfit).toMatchObject({ kind: "not-null", field: "email" });
      const id = misfit!.id;
      expect(
        await prepared.shape({ choices: { [id]: { action: "set-value", value: "a@b" } } }),
      ).toEqual({
        kind: "previewable",
        renames: [],
        rowRules: [{ misfit: id, action: "set-value", value: "a@b" }],
      });
      const selection = held.selections?.[id];
      expect(selection).toEqual(expect.any(String));
      const deleting = { [id]: { action: "delete-rows" } } as const;
      expect(await prepared.shape({ choices: deleting })).toMatchObject({
        kind: "held",
        reason: "shape-misfit",
      });
      expect(await prepared.shape({ choices: deleting, selections: { [id]: selection! } })).toEqual(
        { kind: "previewable", renames: [], rowRules: [{ misfit: id, action: "delete-rows" }] },
      );
    });
  });
});

describe("a held save's result", () => {
  // Live-brief run 20261127T131321246Z-ee94d6, hand-written.plant-stock.1 frames 3617-3729: one
  // source_edit replaced the text field potSize with a required number potLitres over 3 rows. The
  // result listed only the person's options (one value for every row, or delete them), and the
  // model stopped because each row needed its own value.
  it("a not-null misfit with a set-value option names the steps that give each row its own value, and those steps save", async () => {
    // This socket serves apply_patch; the note is the same on every source save.
    await agent.call("source_read", { selections: [{ path: "src/schema.ts" }] }, ++invocation);
    const held = await agent.call(
      "apply_patch",
      {
        patch: [
          "*** Begin Patch",
          "*** Update File: src/schema.ts",
          "@@",
          '-  legacy: { type: "text" },',
          '+  potLitres: { type: "number", required: true },',
          "*** End Patch",
        ].join("\n"),
      },
      ++invocation,
    );
    expect(held.status, JSON.stringify(held)).toBe("confirmation-required");
    expect(held.confirmation.misfits).toMatchObject([
      { kind: "not-null", entity: "customers", field: "potLitres", rows: 2 },
    ]);
    expect(held.diagnostics).toEqual([
      {
        code: "KST_REQUIRED_FIELD_ROW_VALUES",
        fault: "user",
        message:
          "2 customers rows have no potLitres, which this change makes required. This confirmation can only give every row the same value or delete those rows, and only the person answers it. " +
          "To give each row its own value instead: " +
          "1. Edit the pending change (the draft keeps it) so potLitres is declared without required: true, and declare again any field you read the old values from; that save asks nothing. " +
          '2. If data_find is not loaded, call load_tools with {"groups":["data"]}. Call data_find with collection "customers"; once the save is live it lists every row with its id, and the 2 rows without a value show potLitres: null (if no row shows potLitres yet, call data_find again; pass nextOffset as offset for more rows). ' +
          'For each row, call data_update with collection "customers", where {"id":{"equals":"<that row\'s id>"}} and data {"potLitres":<its number>}; filling an empty value runs at once. ' +
          'Rows that take the same value can share one call with where {"id":{"in":[<their ids>]}}. ' +
          "3. Edit the collection's declaration in source: declare potLitres with required: true and remove the field it replaced, if any. " +
          'Check: step 3 returns status "saved" (or asks to delete the removed field\'s values, when data.database.removedData is "delete").',
        repair: {
          id: "fill-required-field-per-row",
          params: { entity: "customers", field: "potLitres", rows: 2 },
        },
      },
    ]);

    // The steps save: the field optional beside the one its values come from, each row's own
    // value, then the field required without the old one.
    const patch = (...lines: string[]) =>
      agent.call(
        "apply_patch",
        {
          patch: [
            "*** Begin Patch",
            "*** Update File: src/schema.ts",
            "@@",
            ...lines,
            "*** End Patch",
          ].join("\n"),
        },
        ++invocation,
      );
    const optional = await patch(
      '-  potLitres: { type: "number", required: true },',
      '+  legacy: { type: "text" },',
      '+  potLitres: { type: "number" },',
    );
    expect(optional.status, JSON.stringify(optional)).toBe("saved");
    const listed = async () =>
      (await agent.call("data_find", { collection: "customers" }, ++invocation)) as Json;
    await expect
      .poll(async () => (await listed()).rows?.[0] ?? {}, { timeout: 60_000 })
      .toHaveProperty("potLitres", null);
    const { rows } = await listed();
    expect(rows).toHaveLength(2);
    for (const [index, row] of (rows as Json[]).entries()) {
      const filled = await agent.call(
        "data_update",
        {
          collection: "customers",
          where: { id: { equals: row.id } },
          data: { potLitres: index + 2 },
        },
        ++invocation,
      );
      expect(filled, JSON.stringify(filled)).toMatchObject({ outcome: "completed" });
    }
    const required = await patch(
      '-  legacy: { type: "text" },',
      '-  potLitres: { type: "number" },',
      '+  potLitres: { type: "number", required: true },',
    );
    expect(required.status, JSON.stringify(required)).toBe("saved");
    expect((await listed()).rows.map((row: Json) => row.potLitres)).toEqual([2, 3]);
  }, 120_000);
});

describe("a streamed application write's shape on the project database", () => {
  it("a field add leaving out an enum value a row holds holds `shape-refused` and asks nothing; once no row holds it, the same call previews", async () => {
    const made = (await agent.call(
      "application_write",
      {
        operations: [
          {
            kind: "collection.create",
            name: "tags",
            fields: [
              { name: "label", type: "text", required: true },
              { name: "kind", type: "enum", values: ["a", "b"], required: true, default: "a" },
            ],
          },
        ],
      },
      ++invocation,
    )) as Json;
    expect(made.status, JSON.stringify(made)).toBe("saved");
    // The row is created once the saved collection is served.
    let created: Json = {};
    for (const deadline = Date.now() + 60_000; created.outcome !== "created";) {
      if (Date.now() > deadline) throw new Error(JSON.stringify(created));
      created = (await agent.call(
        "data_create",
        { collection: "tags", data: [{ label: "held", kind: "b" }] },
        ++invocation,
      )) as Json;
      if (created.outcome !== "created") await new Promise((resolve) => setTimeout(resolve, 200));
    }
    // The save would refuse: "b" is left out unnamed and a row holds it.
    const before = { ...counts };
    const held = (name: string) => (counts[name] ?? 0) - (before[name] ?? 0);
    const id = ++invocation;
    agent.notify({ phase: "start", toolName: "application_write" }, id);
    // The first entry alone, then a second that changes no collection.
    agent.notify(
      {
        phase: "delta",
        delta: `{"operations":[${JSON.stringify({
          kind: "collection.field.add",
          collection: "tags",
          fields: [{ name: "kind", type: "enum", values: ["a", "c"] }],
        })}`,
      },
      id,
    );
    await expect
      .poll(() => held("project-service.preview.held.shape-refused"), {
        timeout: 120_000,
        interval: 50,
      })
      .toBeGreaterThan(0);
    const reads = held("project-service.shape-read.preview");
    // Held with no misfit for the person to answer: no other hold reason counted.
    expect(
      Object.keys(counts).filter(
        (name) => name.startsWith("project-service.preview.held.shape-") && held(name) > 0,
      ),
    ).toEqual(["project-service.preview.held.shape-refused"]);
    // Once the person confirms the row's change no row holds "b": the refused read was not
    // memoized, so the next candidate of the same declarations reads again and previews.
    const updated = (await agent.call(
      "data_update",
      { collection: "tags", where: { kind: { equals: "b" } }, data: { kind: "a" } },
      ++invocation,
    )) as Json;
    expect(updated.outcome, JSON.stringify(updated)).toBe("confirmation-required");
    const confirmed = await confirmProjectControl(
      selected.project,
      nodeDuplexChannel,
      updated.operationId,
    );
    expect(confirmed.outcome, JSON.stringify(confirmed)).toMatchObject({
      result: { outcome: "completed" },
    });
    agent.notify(
      {
        phase: "delta",
        delta: `,${JSON.stringify({ kind: "area.create", slug: "tags", name: "Tags" })}]}`,
      },
      id,
    );
    await expect
      .poll(() => held("project-service.shape-read.preview"), { timeout: 120_000, interval: 50 })
      .toBeGreaterThan(reads);
    const listed = await agent.call("source_list", {}, ++invocation);
    expect(listed.outcome, JSON.stringify(listed)).not.toBe("refused");
    agent.notify({ phase: "cancel" }, id);
    expect(
      Object.keys(counts).filter(
        (name) => name.startsWith("project-service.preview.held.shape-") && held(name) > 0,
      ),
    ).toEqual(["project-service.preview.held.shape-refused"]);
    expect(held("project-service.preview.held.shape-refused")).toBe(1);
  }, 240_000);
});
