/**
 * Write before naming: a path that returns printed text stores the catalog records the text names
 * in its owner's store first. The helpers on a real history database and a memory program store,
 * and the project operations and drafted batch paths over a filler stand-in.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  assemblyRecordSealV1,
  catalogRecordDigestV1,
  makeNode,
  withAssemblyRecordV1,
  type AssemblyRecordV1,
  type NormNode,
} from "@karst/nf-core";
import {
  createFileAcceptedProjectHistory,
  type NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";

import {
  writeProgramCatalogRecordsV1,
  writeProjectCatalogRecordsV1,
} from "../src/catalog-record-writes.js";
import { programMaterialCodecV1 } from "../src/program-assembly.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import {
  createProjectOperationsServiceV1,
  draftProjectBatchV1,
} from "../src/project-source-target.js";
import type { ProjectTemplateFillerV1 } from "../src/program-template-fill.js";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function history(): NativeAcceptedProjectHistory {
  const root = mkdtempSync(join(tmpdir(), "karst-record-writes-"));
  roots.push(root);
  return createFileAcceptedProjectHistory(root, {
    sessionId: "record-writes",
    walEpoch: "record-writes-epoch",
    mode: "serving",
  }).history;
}

function record(key: string): AssemblyRecordV1 {
  const fields = {
    id: `a:${key}`,
    blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
    params: { collection: key },
    parts: { create: { state: "off" as const } },
    borrowed: {},
  };
  return { ...fields, seal: assemblyRecordSealV1(fields) };
}
/** A record-only assembly module, as NF holds it. */
const moduleOf = (held: AssemblyRecordV1): NormNode =>
  withAssemblyRecordV1(makeNode("Module", [], []), held);

/** Counts the history's record writes. */
function counted(target: NativeAcceptedProjectHistory) {
  const writes: string[][] = [];
  return {
    writes,
    readCatalogRecords: (digests: readonly string[]) => target.readCatalogRecords(digests),
    writeCatalogRecords: async (rows: Parameters<typeof target.writeCatalogRecords>[0]) => {
      writes.push(rows.map((row) => row.digest));
      await target.writeCatalogRecords(rows);
    },
  };
}

describe("project record writes", () => {
  it("stores the records the modules name that the history lacks, in one write", async () => {
    const project = history();
    const port = counted(project);
    const [one, two] = [record("one"), record("two")];
    await writeProjectCatalogRecordsV1(port, [moduleOf(one)]);
    // `one` is stored: only `two` is written, and both modules naming `two` give one row.
    await writeProjectCatalogRecordsV1(port, [moduleOf(one), moduleOf(two), moduleOf(two)]);
    // Nothing missing, or no record named: no write.
    await writeProjectCatalogRecordsV1(port, [moduleOf(one), moduleOf(two)]);
    await writeProjectCatalogRecordsV1(port, [makeNode("Module", [], [])]);
    expect(port.writes).toEqual([[catalogRecordDigestV1(one)], [catalogRecordDigestV1(two)]]);
    const digests = [one, two].map(catalogRecordDigestV1);
    expect(project.readCatalogRecords(digests)).toEqual(
      new Map([
        [digests[0], one],
        [digests[1], two],
      ]),
    );
  });
});

describe("program record writes", () => {
  it("stores the records the modules name in the program's store", async () => {
    const store = new MemoryProgramStore({
      projectId: "local-app:record-writes" as ProjectInstanceId,
      material: programMaterialCodecV1(),
    });
    const held = record("one");
    await writeProgramCatalogRecordsV1(store, [moduleOf(held), moduleOf(held)]);
    const digest = catalogRecordDigestV1(held);
    expect(await store.readCatalogRecords([digest])).toEqual(new Map([[digest, held]]));
  });
});

describe("project paths that return text", () => {
  const snapshot = {
    revision: 3,
    accepted: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    },
    head: { seq: 1, digest: `b3:${"c".repeat(32)}` },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  } as const;
  const PATH = "src/Issues.assembly.ts";
  const held = record("issues");
  const digest = catalogRecordDigestV1(held);
  const source = `/** @assembly ${held.id} ${digest} */\n`;
  /** A filler stand-in whose batch prints one module naming `held`; it never stores a record. */
  const filler = {
    applyBatch: async () => ({
      kind: "applied" as const,
      executed: {
        outcome: {
          kind: "applied" as const,
          changed: [{ path: PATH, created: true, file: { path: PATH, nf: moduleOf(held) } }],
        },
      },
      files: [{ path: PATH, source }],
      covered: true,
      unqualified: false,
      projectTemplates: [],
      modules: [],
      entries: [{ changed: true }],
    }),
  } as unknown as ProjectTemplateFillerV1;
  const batch = { entries: [{ kind: "instance.update", id: "i:issues", changes: { fills: {} } }] };

  it("a project batch's preparation stores its records before returning its change, and accepts nothing", async () => {
    const project = history();
    const port = counted(project);
    const operations = createProjectOperationsServiceV1({
      templates: filler,
      history: {
        loadAcceptedRevision: async () =>
          ({
            kind: "loaded",
            value: {
              ...snapshot.accepted,
              head: snapshot.head,
              derivationAuthority: { derivationContextId: snapshot.derivationContextId },
            },
            material: { source: { files: [] } },
          }) as never,
        readCatalogRecords: port.readCatalogRecords,
        writeCatalogRecords: port.writeCatalogRecords,
      },
    });
    const executed = await operations.execute(
      { snapshot, batch } as never,
      new AbortController().signal,
      { files: [] } as never,
    );
    expect(executed).toMatchObject({ kind: "applied", files: [{ path: PATH, source }] });
    expect(project.readCatalogRecords([digest])).toEqual(new Map([[digest, held]]));
    expect(project.accepted()).toBeNull();
    expect(port.writes).toEqual([[digest]]);
  });

  it("a drafted project batch stores its records before returning its text", async () => {
    const project = history();
    const port = counted(project);
    const drafted = await draftProjectBatchV1(
      filler,
      port,
      batch as never,
      {
        basis: { kind: "project", snapshot },
      } as never,
    );
    expect(drafted).toMatchObject({ kind: "drafted", files: [{ path: PATH, source }] });
    expect(project.readCatalogRecords([digest])).toEqual(new Map([[digest, held]]));
    expect(project.accepted()).toBeNull();
    expect(port.writes).toEqual([[digest]]);
  });
});
