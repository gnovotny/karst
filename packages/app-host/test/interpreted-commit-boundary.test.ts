// An interpreted server function's commit mode is decided at run time, at its own entry: the
// interpreter sends every server function call through the Worker's commit boundary. The cases run
// with effects analysis off; with it on, the crossings that publication admits answer the same.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";
import { projectShape } from "@karst/db/shape";

import { deriveProject } from "../../authoring/src/project-derive";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish";
import { FsArtifactStore } from "../src/artifact-store.js";
import { moduleCapabilityCall } from "../src/host.js";
import { mintModuleDatabaseAuthority } from "../src/module-database.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import { interpretedRecordOf, interpretedRouteOf } from "./fixtures/nf.js";

const resources: Array<{ executor: ModuleExecutor; root: string }> = [];
afterEach(async () => {
  for (const { executor, root } of resources.splice(0)) {
    await executor.disposeAll();
    await rm(root, { recursive: true, force: true });
  }
});

const SCHEMA = {
  path: "app/schema.ts",
  source:
    'import { collection } from "karst/db"; export const task = collection("task", { title: { type: "text", required: true } });',
};
const ID = "00000000-0000-8000-8000-000000000001";
const READ = `find({ collection: "task", select: { title: true } })`;
const WRITE = `update({ collection: "task", id, data: { title: "renamed" }, select: { title: true } })`;
const MODES = [undefined, "explicit-browser"] as const;

async function open(
  files: readonly { readonly path: string; readonly source: string }[],
  options: {
    readonly profile: "relaxed" | "strict";
    readonly contextMode: (typeof MODES)[number];
    readonly commit?: "autocommit";
    /** Off unless stated: with analysis on, publication refuses a writing callee across modes. */
    readonly effectsAnalysis?: true;
  },
) {
  const effectsAnalysis = options.effectsAnalysis ?? false;
  // With effects analysis on, publication refuses a writing interpreted callee that a caller in
  // another mode reaches (KST_COMMIT_MODE_CONFLICT interpreted-direct-call); off mode leaves it to the run time.
  const project = await deriveProject([...files, SCHEMA], { routing: undefined, effectsAnalysis });
  const artifact = await buildPartitionedVersionArtifact({
    project,
    tenantId: `interpreted-commit-${options.profile}`,
    profile: BOUNDED_SERVER_NF_PROFILE,
    admissionConfiguration: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: options.profile,
      ssr: false,
      candidateDiscoveryMode: "nf",
      ...(effectsAnalysis ? {} : { effectsAnalysis }),
      ...(options.commit === undefined ? {} : { commit: options.commit }),
    },
    base: {
      modulePath: files[0]!.path,
      imports: project.files.find((file) => file.path === files[0]!.path)!.imports,
      ...(options.contextMode === undefined ? {} : { contextMode: options.contextMode }),
    },
  });
  expect(artifact.effectsAnalysis).toBe(effectsAnalysis ? undefined : false);
  const interpreted = interpretedRecordOf(artifact)!;
  const root = await mkdtemp(join(tmpdir(), "karst-interpreted-commit-"));
  const image = await new FsArtifactStore(root).publish(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: image,
      artifactPins: { programId: "interpreted-commit", activationId: "interpreted-commit" },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    },
  });
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 8000,
    ...(options.contextMode === undefined ? {} : { contextMode: options.contextMode }),
  });
  resources.push({ executor, root });
  await executor.loadVersion(
    image,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    interpreted,
    selected,
  );
  const authority = mintModuleDatabaseAuthority(
    artifact.serverTableEntities!,
    artifact.serverTableEntities!,
    projectShape(artifact.entities ?? []),
  );
  const invoke = async (entry: string, immediate: boolean, args: readonly unknown[] = []) => {
    const events: string[] = [];
    const databaseQuery = Object.assign(
      async (query: { operation?: { kind?: string } }) => {
        const kind = query.operation?.kind ?? "?";
        events.push(`statement:${kind}`);
        return kind === "select" ? [["first"]] : [[ID, "renamed"]];
      },
      {
        collectionOperations: {
          statement: <T>(operation: number, opened: boolean, run: () => Promise<T>): Promise<T> => {
            if (opened) events.push(`open:${operation}`);
            return run();
          },
          rollback: async (operation: number) => void events.push(`rollback:${operation}`),
          end: async (operation: number) => void events.push(`end:${operation}`),
          transactionOpen: async (t: number) => void events.push(`begin:${t}`),
          transactionCommit: async (t: number) => void events.push(`commit:${t}`),
          transactionRollback: async (t: number) => void events.push(`discard:${t}`),
        },
      },
    );
    const route = interpretedRouteOf(artifact, entry);
    const insertPreparation = {
      mutationId: `interpreted-commit-${entry}`,
      contexts: Object.freeze({
        "public.task": Object.freeze({
          entity: artifact.entities!.find((row) => row.name === "task")!,
        }),
      }),
    };
    const outcome = await executor
      .invoke(image, route.handler.id, args, {
        event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        nowMs: 1234,
        insertPreparation,
        ...(immediate ? { immediate: true as const } : {}),
        capabilityCall: moduleCapabilityCall(
          {},
          {
            version: artifact.v,
            route,
            serverTableEntities: artifact.serverTableEntities,
            moduleAuthority: authority,
            collectionGeneration: artifact.serverCollectionFacts!.generation,
            insertPreparation,
            databaseQuery: databaseQuery as never,
          },
        ),
      })
      .then(
        (value) => ({ ok: true as const, value }),
        (error: { code?: string; repair?: { params?: { reason?: string } } }) => ({
          ok: false as const,
          code: error.code,
          reason: error.repair?.params?.reason,
        }),
      );
    // Ordinals count per Worker; read them relative to the invocation's first.
    const first = Number(events.find((event) => !event.startsWith("statement"))?.split(":")[1]);
    const boundaries = events
      .filter((event) => !event.startsWith("statement"))
      .map((event) => {
        const [kind, value] = event.split(":");
        return `${kind}:${Number(value) - first + 1}`;
      });
    return {
      outcome,
      boundaries,
      statements: events.filter((event) => event.startsWith("statement")),
      writes: events.filter((event) => /statement:(update|insert|delete)/.test(event)),
    };
  };
  return { invoke };
}

const REFUSED = {
  ok: false,
  code: "KST_COMMIT_MODE_CONFLICT",
  reason: "immediate-inside-transaction",
};

test.each(MODES)(
  "relaxed (%s): an interpreted callee runs in its own mode, decided by what it does",
  async (contextMode) => {
    const host = await open(
      [
        {
          path: "app/main.tsx",
          source: `import { find, update, transaction } from "karst/db";
import { strictKept, strictSent } from "./strict";
import { exportedWhole } from "./actions";
export async function kept(id: string) { "use server"; "use autocommit"; return ${WRITE}; }
export async function keptLate(id: string) { "use server"; "use autocommit"; await ${READ}; await ${READ}; return ${WRITE}; }
export async function reader() { "use server"; "use autocommit"; return ${READ}; }
export async function wholeReader() { "use server"; "use transaction"; await ${READ}; return ${READ}; }
export async function wholeWriter(id: string) { "use server"; "use transaction"; await ${WRITE}; return "whole"; }
export async function callKept(id: string) { "use server"; return kept(id); }
export async function keptUnawaited(id: string) { "use server"; "use autocommit"; ${WRITE}; return "sent"; }
export async function callKeptUnawaited(id: string) { "use server"; return keptUnawaited(id); }
export function syncKept() { "use server"; "use autocommit"; throw new Error("sync"); }
export async function catchSync() { "use server"; try { syncKept(); return "none"; } catch (error) { return "caught " + (error as Error).message; } }
export async function callKeptLate(id: string) { "use server"; return keptLate(id); }
export async function mapped(id: string) { "use server"; return Promise.all([id].map(kept)); }
export async function callReader(id: string) { "use server"; const rows = await reader(); await ${WRITE}; return rows; }
export async function groupedKept(id: string) { "use server"; "use autocommit"; return transaction(async () => kept(id)); }
export async function groupedReader() { "use server"; "use autocommit"; return transaction(async () => reader()); }
export async function groupedStrict(id: string) { "use server"; "use autocommit"; return transaction(async () => strictKept(id)); }
export async function groupedSent(id: string) { "use server"; "use autocommit"; return transaction(async () => strictSent(id)); }
export async function immediateWhole() { "use server"; "use autocommit"; return wholeReader(); }
export async function immediateWholeWriter(id: string) { "use server"; "use autocommit"; return wholeWriter(id); }
export async function immediateKept(id: string) { "use server"; "use autocommit"; return kept(id); }
export const inlineKept = async (id: string) => { "use server"; "use autocommit"; return ${WRITE}; };
export async function callInlineKept(id: string) { "use server"; return inlineKept(id); }
export async function callExportedWhole(id: string) { "use server"; "use autocommit"; return exportedWhole(id); }
`,
        },
        {
          path: "app/actions.ts",
          source: `"use server";
import { update } from "karst/db";
export async function actionKept(id: string) { "use autocommit"; return ${WRITE}; }
export const exportedWhole = async (id: string) => { "use transaction"; return actionKept(id); };
`,
        },
        {
          path: "app/strict.ts",
          source: `"use strict-profile";
import { find, update } from "karst/db";
export function strictKept(id: string) { "use server"; "use autocommit"; return ${WRITE}; }
export function strictSent(id: string) { "use server"; "use autocommit"; ${WRITE}; return "sent"; }
`,
        },
      ],
      { profile: "relaxed", contextMode },
    );
    // An immediate callee that writes, in a whole-handler request: refused at its first write,
    // nothing written; also after two awaits, and when reached as a callback.
    const kept = await host.invoke("callKept", false, [ID]);
    expect(kept.outcome).toEqual(REFUSED);
    expect(kept.writes).toEqual([]);
    const late = await host.invoke("callKeptLate", false, [ID]);
    expect(late.outcome).toEqual(REFUSED);
    expect(late.statements).toEqual(["statement:select", "statement:select"]);
    const mapped = await host.invoke("mapped", false, [ID]);
    expect(mapped.outcome).toEqual(REFUSED);
    expect(mapped.writes).toEqual([]);
    // Unawaited, the refused write still ends its request refused.
    const unawaited = await host.invoke("callKeptUnawaited", false, [ID]);
    expect(unawaited.outcome).toEqual(REFUSED);
    expect(unawaited.writes).toEqual([]);
    // A synchronous throw of a callee that crossed modes reaches the caller's catch.
    expect((await host.invoke("catchSync", false)).outcome).toEqual({
      ok: true,
      value: "caught sync",
    });
    // An inline server function bound by a top-level const, and an exported arrow of a
    // "use server" module, keep their own directive: the arrow opens a transaction for the
    // immediate request, in which its immediate callee refuses.
    for (const [name, immediate] of [
      ["callInlineKept", false],
      ["callExportedWhole", true],
    ] as const) {
      const refused = await host.invoke(name, immediate, [ID]);
      expect(refused.outcome, name).toEqual(REFUSED);
      expect(refused.writes, name).toEqual([]);
    }
    // A read-only immediate callee runs in the caller's transaction; the caller's later write lands.
    const reader = await host.invoke("callReader", false, [ID]);
    expect(reader.outcome).toEqual({ ok: true, value: [{ title: "first" }] });
    expect(reader.writes).toEqual(["statement:update"]);
    // Inside an authored transaction() of an immediate request: a writing immediate callee refuses,
    // and a read-only one runs.
    const grouped = await host.invoke("groupedKept", true, [ID]);
    expect(grouped.outcome).toEqual(REFUSED);
    expect(grouped.writes).toEqual([]);
    const groupedReader = await host.invoke("groupedReader", true);
    expect(groupedReader.outcome).toEqual({ ok: true, value: [{ title: "first" }] });
    // A strict callee reached from the relaxed callback refuses at its first write too, and nothing
    // is written. The request fails KST_INTERPRETED_FORM_UNSUPPORTED: a strict result that is a Promise cannot cross into
    // relaxed code (the strict-data/v1 adapter), whatever its commit mode.
    const groupedStrict = await host.invoke("groupedStrict", true, [ID]);
    expect(groupedStrict.outcome).toEqual({
      ok: false,
      code: "KST_INTERPRETED_FORM_UNSUPPORTED",
      reason: undefined,
    });
    expect(groupedStrict.writes).toEqual([]);
    // One that returns data and leaves its write unawaited ends the transaction refused KST_COMMIT_MODE_CONFLICT.
    const groupedSent = await host.invoke("groupedSent", true, [ID]);
    expect(groupedSent.outcome).toEqual(REFUSED);
    expect(groupedSent.writes).toEqual([]);
    // A transaction-mode callee of an immediate request opens at its first database call.
    const whole = await host.invoke("immediateWhole", true);
    expect(whole.outcome).toEqual({ ok: true, value: [{ title: "first" }] });
    expect(whole.boundaries).toEqual(["begin:1", "open:2", "open:3", "commit:1"]);
    const wholeWriter = await host.invoke("immediateWholeWriter", true, [ID]);
    expect(wholeWriter.outcome).toEqual({ ok: true, value: "whole" });
    expect(wholeWriter.boundaries).toEqual(["begin:1", "open:2", "commit:1"]);
    // In the same mode the immediate callee's write commits alone.
    const same = await host.invoke("immediateKept", true, [ID]);
    expect(same.outcome).toMatchObject({ ok: true });
    expect(same.boundaries).toEqual(["open:1", "end:1"]);
  },
  120_000,
);

test.each(MODES)(
  "strict (%s): an interpreted callee runs in its own mode, decided by what it does",
  async (contextMode) => {
    const host = await open(
      [
        {
          path: "app/main.tsx",
          source: `"use strict-profile";
import { find, update } from "karst/db";
export function kept(id: string) { "use server"; "use autocommit"; return ${WRITE}; }
export function reader() { "use server"; "use autocommit"; return ${READ}; }
export function wholeReader() { "use server"; "use transaction"; return ${READ}; }
export function callKept(id: string) { "use server"; return kept(id); }
export function mapped(id: string) { "use server"; return [id].map(kept)[0]; }
export function callReader(id: string) { "use server"; reader(); return ${WRITE}; }
export function immediateWhole() { "use server"; "use autocommit"; return wholeReader(); }
export function plain() { "use server"; "use transaction"; return 1; }
export function immediatePlain() { "use server"; "use autocommit"; return plain() + 1; }
`,
        },
      ],
      { profile: "strict", contextMode },
    );
    for (const name of ["callKept", "mapped"]) {
      const refused = await host.invoke(name, false, [ID]);
      expect(refused.outcome, name).toEqual(REFUSED);
      expect(refused.writes, name).toEqual([]);
    }
    const reader = await host.invoke("callReader", false, [ID]);
    expect(reader.outcome).toEqual({ ok: true, value: { title: "renamed" } });
    expect(reader.statements).toEqual(["statement:select", "statement:update"]);
    const whole = await host.invoke("immediateWhole", true);
    expect(whole.outcome).toEqual({ ok: true, value: [{ title: "first" }] });
    expect(whole.boundaries).toEqual(["begin:1", "open:2", "commit:1"]);
    // A transaction-mode callee that uses no database stays synchronous for a strict caller.
    const plain = await host.invoke("immediatePlain", true);
    expect(plain.outcome).toEqual({ ok: true, value: 2 });
    expect(plain.boundaries).toEqual([]);
  },
  120_000,
);

test("a server function without a directive runs in the project default the record carries", async () => {
  const host = await open(
    [
      {
        path: "app/main.tsx",
        source: `import { update } from "karst/db";
export async function kept(id: string) { "use server"; return ${WRITE}; }
export async function whole(id: string) { "use server"; "use transaction"; return kept(id); }
`,
      },
    ],
    { profile: "relaxed", contextMode: undefined, commit: "autocommit" },
  );
  const refused = await host.invoke("whole", false, [ID]);
  expect(refused.outcome).toEqual(REFUSED);
  expect(refused.writes).toEqual([]);
  const kept = await host.invoke("kept", true, [ID]);
  expect(kept.outcome).toMatchObject({ ok: true });
  expect(kept.boundaries).toEqual(["open:1", "end:1"]);
}, 120_000);

test("with effects analysis on, a crossing publication admits runs as it does with analysis off", async () => {
  const host = await open(
    [
      {
        path: "app/main.tsx",
        source: `import { find, update } from "karst/db";
export async function reader() { "use server"; "use autocommit"; return ${READ}; }
export async function wholeReader() { "use server"; "use transaction"; await ${READ}; return ${READ}; }
export async function wholeWriter(id: string) { "use server"; "use transaction"; await ${WRITE}; return "whole"; }
export async function callReader(id: string) { "use server"; const rows = await reader(); await ${WRITE}; return rows; }
export async function immediateWhole() { "use server"; "use autocommit"; return wholeReader(); }
export async function immediateWholeWriter(id: string) { "use server"; "use autocommit"; return wholeWriter(id); }
`,
      },
    ],
    { profile: "relaxed", contextMode: undefined, effectsAnalysis: true },
  );
  const reader = await host.invoke("callReader", false, [ID]);
  expect(reader.outcome).toEqual({ ok: true, value: [{ title: "first" }] });
  expect(reader.writes).toEqual(["statement:update"]);
  const whole = await host.invoke("immediateWhole", true);
  expect(whole.outcome).toEqual({ ok: true, value: [{ title: "first" }] });
  expect(whole.boundaries).toEqual(["begin:1", "open:2", "open:3", "commit:1"]);
  const wholeWriter = await host.invoke("immediateWholeWriter", true, [ID]);
  expect(wholeWriter.outcome).toEqual({ ok: true, value: "whole" });
  expect(wholeWriter.boundaries).toEqual(["begin:1", "open:2", "commit:1"]);
}, 120_000);
