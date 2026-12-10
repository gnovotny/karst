/**
 * A project with `admission.effectsAnalysis: false` on a real runtime: it opens, takes a server
 * function under confirmations, previews a server edit and upgrades between the two modes through
 * startup admission, with no effects analysis while it is off. The server runs ES modules; the
 * interpreted server's off mode is covered by `effects-analysis-off-reach.test.ts`.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as effects from "../../nf-effects/src/index.js";
import {
  abandonProjectAuthoringAttemptV1,
  type BoundProjectChange,
  type SourceChangeV1,
} from "@karst/authoring/project-session";
import { sourceContentHash } from "@karst/nf-transform";
import { afterAll, describe, expect, it, vi } from "vitest";

import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { retainedProjectPublicationFromAcceptedRevision } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  startRuntime,
  stop,
  submitSource,
  waitForServed,
  type Fixture,
  type Lane,
  type Selector,
} from "./helpers/program-lifecycle.js";

// The analyzers authoring and app-host import as `@karst/nf-effects`: the same module.
vi.mock("../../nf-effects/src/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../nf-effects/src/index.js")>();
  return {
    ...actual,
    analyzeProjectCallables: vi.fn(actual.analyzeProjectCallables),
    analyzeModule: vi.fn(actual.analyzeModule),
    analyzeLinkedModuleFacts: vi.fn(actual.analyzeLinkedModuleFacts),
  };
});

const OPEN = ["reads ctx.* (envelope)", "reads db.* (envelope)", "writes db.* (envelope)"];

const configuration = (effectsAnalysis: boolean) => ({
  data: { database: { kind: "sqlite" } },
  agent: { protocols: ["source-edit"] },
  execution: { defaultExecutor: { client: "interpreter", server: "esm" } },
  admission: { confirmations: true, ...(effectsAnalysis ? {} : { effectsAnalysis: false }) },
});

const SCHEMA = `import { collection } from "karst/db";
export const Task = collection("task", { title: { type: "text", required: true } });
`;
const tasks = (query = "") => `import { GET } from "@solidjs/web/server-functions";
import { create, find } from "karst/db";
export const listTasks = GET(async (): Promise<number> => {
  "use server";
  ${query}
  const rows = await find({ collection: "task", select: { id: true }, limit: null });
  return rows.length;
});
`;
const data = (body: string) => `"use server";
import { create, find } from "karst/db";
export async function addTask(title: string): Promise<boolean> {
  ${body}
  await create({ collection: "task", data: { title } });
  return true;
}
`;
const APP = `import { action, query } from "@solidjs/router";
import { createMemo } from "solid-js";
import { addTask } from "./data";
import { listTasks } from "./tasks";
const tasks = query(listTasks, "tasks");
const add = action(addTask, "add");
export default function App() {
  const count = createMemo(() => tasks());
  return <main><button onClick={() => { void add("t"); }}>add</button><p>{count()}</p></main>;
}
`;
const SOURCES = {
  "src/schema.ts": SCHEMA,
  "src/tasks.ts": tasks(),
  "src/data.ts": data(""),
  "src/app.tsx": APP,
};

const analyzerCalls = () =>
  [effects.analyzeProjectCallables, effects.analyzeModule, effects.analyzeLinkedModuleFacts].map(
    (spy) => vi.mocked(spy).mock.calls.length,
  );

/** The served server artifact's operation versions and effects, by meaning. */
async function served(lane: Lane, selector: Selector) {
  const loaded = await lane.history.loadAcceptedRevision(selector);
  if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined) {
    throw new Error(JSON.stringify(loaded));
  }
  const publication = await retainedProjectPublicationFromAcceptedRevision({
    loaded,
    intent: loaded.material.deliveryIntent,
  });
  const serverFile = publication.material.files.find((file) => file.role === "server-artifact")!;
  const artifact = acceptedServerArtifactOfPublishedFile(serverFile, publication.material.files);
  const rows = (artifact.serverOperations ?? []).map((row) => ({
    operationVersion: row.operationVersion,
    contract: row.contract as { readonly meaning: string; readonly effects: unknown },
  }));
  return {
    effectsAnalysis: artifact.effectsAnalysis,
    versions: Object.fromEntries(rows.map((row) => [row.contract.meaning, row.operationVersion])),
    effects: Object.fromEntries(rows.map((row) => [row.contract.meaning, row.contract.effects])),
    envelopes: artifact.routes.flatMap((route) =>
      route.envelope === undefined ? [] : [route.envelope.effects.map(effects.renderEffect).sort()],
    ),
  };
}

/** Assess `changes` through the real authoring host without committing them. */
async function preview(lane: Lane, changes: Readonly<Record<string, string>>) {
  const snapshot = lane.session.acceptedSnapshot();
  const loaded = await lane.history.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const priorByPath = new Map(loaded.material.source.files.map((file) => [file.path, file]));
  const change: BoundProjectChange = Object.freeze({
    kind: "source-change",
    version: 1,
    basis: snapshot,
    changes: Object.freeze(
      await Promise.all(
        Object.entries(changes).map(async ([path, source]) => {
          const prior = priorByPath.get(path)!;
          return Object.freeze({
            operation: "replace-source-unit" as const,
            path: prior.path,
            expectedContentHash: await sourceContentHash(prior.bytes),
            source: new TextEncoder().encode(source),
          });
        }),
      ),
    ) as SourceChangeV1["changes"],
  });
  return lane.session.useAuthoring(async ({ host, derivationContext }) => {
    const assessed = await host.authoring.assess(
      {
        kind: "project-source",
        change,
        derivationContext: await derivationContext(snapshot),
        metadata: Object.freeze({ milestoneId: null }),
      } as never,
      new AbortController().signal,
    );
    if (assessed.kind !== "ready") return { kind: assessed.kind };
    await abandonProjectAuthoringAttemptV1(host.authoring, assessed.candidate);
    return { kind: assessed.kind, assessment: assessed.candidate.gate.assessment };
  });
}

/** Restart the runtime under `effectsAnalysis`: startup admits a project-upgrade successor. */
async function restartUnder(selected: Fixture, effectsAnalysis: boolean): Promise<Lane> {
  await stop();
  const path = join(selected.project.root, "karst.config.json");
  const written = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  await writeFile(path, JSON.stringify({ ...written, ...configuration(effectsAnalysis) }));
  return startRuntime({
    ...selected,
    project: await validateProjectRoot(selected.project.root, nodeProjectRootFileSystem),
  });
}

describe("a project with effects analysis off", () => {
  afterAll(cleanupLifecycle, 120_000);

  it("runs without effects analysis and upgrades between the modes", async () => {
    vi.clearAllMocks();
    const selected = await lifecycleFixture(SOURCES, configuration(false));
    let lane = await startRuntime(selected);
    let selector = await waitForServed(lane, 0);
    const opened = await served(lane, selector);
    expect(opened.effectsAnalysis).toBe(false);
    for (const value of Object.values(opened.effects)) {
      expect(value).toEqual({ direct: [], transitive: OPEN });
    }
    for (const envelope of opened.envelopes) expect(envelope).toEqual(OPEN);

    // With confirmations on, a new server function is allowed: the open authority is no
    // external-auth widening.
    await submitSource(lane, "add a server function", {
      "src/data.ts": `${data("")}export async function countAll(): Promise<number> {
  return (await find({ collection: "task", select: { id: true }, limit: null })).length;
}
`,
    });
    selector = await waitForServed(lane, 1);
    const off = await served(lane, selector);
    expect(Object.keys(off.versions)).toHaveLength(Object.keys(opened.versions).length);

    // A preview of a server edit refuses and holds nothing, even a write inside a query, which
    // analysis refuses statically (KST_ROUTER_QUERY_SOURCE_INVALID effectful) and off mode refuses only at run time.
    const previewed = await preview(lane, {
      "src/data.ts": data("title = title.trim();"),
      "src/tasks.ts": tasks(
        'await create({ collection: "task", data: { title: "from a query" } });',
      ),
    });
    expect(previewed).toMatchObject({ kind: "ready", assessment: { outcome: "allow" } });
    expect(analyzerCalls()).toEqual([0, 0, 0]);

    // Off to on: the upgrade re-derives every operation with analysis.
    lane = await restartUnder(selected, true);
    selector = await waitForServed(lane, 2);
    const on = await served(lane, selector);
    expect(on.effectsAnalysis).toBeUndefined();
    expect(analyzerCalls()[0]).toBeGreaterThan(0);
    expect(Object.keys(on.versions).sort()).toEqual(Object.keys(off.versions).sort());
    for (const [meaning, version] of Object.entries(on.versions)) {
      expect(version).not.toBe(off.versions[meaning]);
      expect(on.effects[meaning]).not.toEqual({ direct: [], transitive: OPEN });
    }

    // On to off: the same source gets the off-mode versions back.
    vi.clearAllMocks();
    lane = await restartUnder(selected, false);
    selector = await waitForServed(lane, 3);
    const again = await served(lane, selector);
    expect(again.effectsAnalysis).toBe(false);
    expect(again.versions).toEqual(off.versions);
    expect(analyzerCalls()).toEqual([0, 0, 0]);
  }, 600_000);
});
