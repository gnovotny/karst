// Split from project-template-gate.test.ts so its exact work counters run in their own process:
// `observeWork` counts through a process-global sink, and a timed-out sibling case keeps running
// after Vitest moves on (its cold restart once added a `recovery` owner pass to these counts).
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import * as projectSourceTargets from "../src/project-source-target.js";
import { decodeNfRecordV1 } from "@karst/nf-core";
import {
  createSourceTargetAuthoringCoordinatorV1,
  createMemorySourceTargetAuthoringBackingV1,
} from "../src/source-target-authoring.js";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import * as projectSession from "@karst/authoring/project-session";
import { clientRevisionApplicationClientV1 } from "../../authoring/src/client-revision-core.js";
import { validateProjectRoot } from "../src/project-root.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import {
  HISTORY_SOURCED_ROUTING,
  HOME_PAGE_PATH,
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
} from "./history-sourced-fixture.js";
import {
  installTestBuiltCatalog,
  installTestDependencies,
  TEST_KARST_SOLID_PEER_EDGES,
} from "./project-dependencies-fixture.js";

/** Counters by name while `run` executes (the `@karst/crypto/work` sink); the service runs in this process. */
async function observeWork<T>(
  run: () => Promise<T>,
  paused: () => boolean = () => false,
): Promise<{ readonly value: T; readonly counts: ReadonlyMap<string, number> }> {
  const counts = new Map<string, number>();
  const global = globalThis as { __karstWorkSinkV1?: unknown };
  global.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => {
      if (!paused()) counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: () => {},
    mark: () => {},
  };
  try {
    return { value: await run(), counts };
  } finally {
    delete global.__karstWorkSinkV1;
  }
}

// An interpreted project needs its own configuration, so this case
// starts its own project service. Each save publishes only the units of its changed modules plus
// new NF records, and a cold preparation of the same facts by the same owner provider names
// the same records and units.
it("an interpreted project publishes only changed units and its NF records, equal to cold", async () => {
  const base = await historySourcedFixture({ opening: true });
  await writeFile(
    join(base.root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
      routing: HISTORY_SOURCED_ROUTING,
      execution: { defaultExecutor: "interpreter" },
    }),
  );
  await installTestBuiltCatalog(base.root);
  const fixture = {
    ...base,
    project: await validateProjectRoot(base.root, nodeProjectRootFileSystem),
    installed: await installTestDependencies(base.root, TEST_KARST_SOLID_PEER_EDGES),
  };
  // The cold oracle: before the session's owner provider prepares an affected successor, the same
  // provider prepares those exact facts cold, so both share its activation, installed libraries
  // and successor roster head. It runs first, so the successor's retained basis stays the warm one.
  type OwnerProvider = ReturnType<typeof projectSession.createProjectOwnerProviderV1>;
  type ColdOwners = Extract<
    Awaited<ReturnType<OwnerProvider["emit"]>>,
    { readonly kind: "prepared" }
  >["owners"];
  const coldOwners = new Map<string, ColdOwners | Error>();
  let oracleRunning = false;
  const createOwners = projectSession.createProjectOwnerProviderV1;
  const ownerProviders = vi
    .spyOn(projectSession, "createProjectOwnerProviderV1")
    .mockImplementation((options) => {
      const provider = createOwners(options);
      return Object.freeze({
        ...provider,
        prepareAffected: async (
          request: Parameters<NonNullable<OwnerProvider["prepareAffected"]>>[0],
          signal: AbortSignal,
        ) => {
          const facts = request.prospective;
          oracleRunning = true;
          try {
            const prepared = await provider.prepare(facts, new AbortController().signal);
            if (prepared.kind !== "prepared")
              throw new Error(`cold owner preparation ${prepared.kind}`);
            const emitted = await provider.emit(
              facts,
              prepared.prepared,
              new AbortController().signal,
            );
            if (emitted.kind !== "prepared") throw new Error(`cold owner emission ${emitted.kind}`);
            coldOwners.set(facts.normalized.revision.normalizedProjectRevisionId, emitted.owners);
          } catch (error) {
            coldOwners.set(facts.normalized.revision.normalizedProjectRevisionId, error as Error);
          } finally {
            oracleRunning = false;
          }
          return provider.prepareAffected!(request, signal);
        },
      });
    });
  // The runtime's own adapter delivers each save, so every successor is served.
  const runtimeAdapters = vi.spyOn(projectSourceTargets, "createProjectSourceTargetAdapterV1");
  const started = await startHistorySourcedRuntime(fixture);
  try {
    await waitForServed(started.runtime, 0);
    const session = started.runtime.session;
    if (session.kind !== "ready") throw new Error("Expected project source owner");
    /** The current accepted delivery's interpreted closure, with each record's unit id per path. */
    const delivered = async () => {
      const snapshot = session.acceptedSnapshot();
      const accepted = await session.acceptedHistory.loadAcceptedRevision(snapshot.accepted);
      if (accepted.kind !== "loaded") throw new Error("No durable interpreted delivery");
      const interpreted = accepted.material.deliveryIntent?.interpreted;
      if (interpreted === undefined)
        throw new Error("The accepted delivery carries no interpreted closure");
      const unitsOf = (recordId: string | null): Readonly<Record<string, string>> => {
        if (recordId === null) return {};
        const record = accepted.material.sidecars.find(
          (row) => row.kind === "artifact" && row.id === recordId,
        );
        if (record === undefined || record.kind !== "artifact")
          throw new Error(`Accepted delivery omits record ${recordId}`);
        return Object.fromEntries(
          decodeNfRecordV1(
            record.bytes,
            { verify: "stored" },
            (partId) => accepted.material.sidecars.find((row) => row.id === partId)?.bytes,
          ).units.map((row) => [row.path, row.unitId]),
        );
      };
      return {
        projectId: snapshot.head.projectId,
        seq: snapshot.head.seq,
        interpreted,
        client: unitsOf(interpreted.clientRecordId),
        server: unitsOf(interpreted.serverRecordId),
      };
    };
    /** Paths whose unit id is new in `next`; every other unit keeps its id. */
    const changedUnits = (
      before: Readonly<Record<string, string>>,
      next: Readonly<Record<string, string>>,
    ) =>
      Object.keys(next)
        .filter((path) => before[path] !== next[path])
        .sort();
    /**
     * One save, its complete owner passes by reason (none when warm), and the modules whose units
     * it published new. The cold owners of its facts name the delivered records and units.
     */
    const save = async <T extends { readonly status: string }>(
      mutate: () => Promise<T>,
      complete: Record<string, number> = {},
    ) => {
      const before = await delivered();
      const { value, counts } = await observeWork(mutate, () => oracleRunning);
      expect(value.status, JSON.stringify(value)).toBe("saved");
      expect(
        Object.fromEntries([...counts].filter(([name]) => name.startsWith("gate.complete-owners"))),
      ).toEqual(complete);
      // Each prepared unit and each new record is hashed once in
      // total, by its preparation; publication, history commit and release issue add no hashing.
      expect(counts.get("program.nf-unit-id.bytes") ?? 0).toBe(
        counts.get("nf.unit-encode.bytes") ?? 0,
      );
      expect(counts.get("program.nf-record-id.bytes") ?? 0).toBe(
        counts.get("nf.record-root.bytes") ?? 0,
      );
      const next = await delivered();
      expect(next.seq).toBe(before.seq + 1);
      await waitForServed(started.runtime, next.seq);
      const cold = coldOwners.get(next.projectId);
      if (cold === undefined) throw new Error(`No affected owner preparation for seq ${next.seq}`);
      if (cold instanceof Error) throw cold;
      const client = clientRevisionApplicationClientV1(cold.client);
      expect(client?.id ?? null).toBe(next.interpreted.clientRecordId);
      expect(cold.server.artifact.serverRecordId ?? null).toBe(next.interpreted.serverRecordId);
      expect(
        [
          ...new Set(
            [...(client?.units.values() ?? []), ...(cold.nf?.prepared?.units.values() ?? [])].map(
              (unit) => unit.id,
            ),
          ),
        ].sort(),
      ).toEqual(next.interpreted.unitIds);
      return {
        value,
        client: changedUnits(before.client, next.client),
        server: changedUnits(before.server, next.server),
        records: [
          next.interpreted.clientRecordId !== before.interpreted.clientRecordId,
          next.interpreted.serverRecordId !== before.interpreted.serverRecordId,
        ],
        // Host-binding parts (one per module and record) the save published new.
        parts: next.interpreted.partIds.filter((id) => !before.interpreted.partIds.includes(id))
          .length,
      };
    };
    await session.useAuthoring(async (final) => {
      const runtimeAdapter =
        runtimeAdapters.mock.results[
          runtimeAdapters.mock.calls.findIndex(([input]) => input.host === final.host)
        ];
      if (runtimeAdapter?.type !== "return")
        throw new Error("The runtime constructed no project source adapter");
      const adapter = runtimeAdapter.value;
      const coordinator = createSourceTargetAuthoringCoordinatorV1({
        target: { kind: "project" },
        adapter,
        backing: createMemorySourceTargetAuthoringBackingV1(),
      });
      const replace = (digit: string, path: string, oldText: string, newText: string) => () =>
        coordinator.mutate({
          invocationId: `ati1_b3:${digit.repeat(16)}`,
          attachmentKey: "templates",
          adapter: SOURCE_EDIT_ADAPTER_V2,
          request: { files: [{ kind: "replace", path, replacements: [{ oldText, newText }] }] },
        });
      // The starter's entry imports `karst/catalog` (`provideApp`); an entry without it leaves the
      // client ecosystem without the catalog, which the covered fill below grows again.
      expect(
        await save(
          () =>
            coordinator.mutate({
              invocationId: `ati1_b3:${"10".repeat(16)}`,
              attachmentKey: "templates",
              adapter: SOURCE_EDIT_ADAPTER_V2,
              request: {
                files: [
                  {
                    kind: "write",
                    path: "src/app.tsx",
                    source:
                      'import "./app.css";\nimport { Router } from "./router";\n\nexport default function App() {\n  return <Router>{(props) => props.children}</Router>;\n}\n',
                  },
                ],
              },
            }),
          // Dropping a library from the client ecosystem takes the complete owner pass.
          { "gate.complete-owners": 1, "gate.complete-owners.global-rebuild": 1 },
        ),
      ).toMatchObject({ client: ["src/app.tsx"], server: [] });
      // A server module: the server record starts with a unit for it alone. The server runs
      // nothing of the client-only app, Router and page modules, which have no server unit.
      expect(
        await save(() =>
          coordinator.mutate({
            invocationId: `ati1_b3:${"11".repeat(16)}`,
            attachmentKey: "templates",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [
                {
                  kind: "write",
                  path: "src/ops.ts",
                  source:
                    '"use server";\nexport async function count(): Promise<number> { return 1; }\n',
                },
              ],
            },
          }),
        ),
      ).toMatchObject({
        client: ["src/ops.ts"],
        server: ["src/ops.ts"],
        records: [true, true],
      });
      // Plain edits: a UI module, then a server body. A client unit withholds server statements,
      // so the server body edit publishes no client unit.
      // The home page's text edit rewrites the client record's root, no host-binding part, and
      // leaves the server record.
      expect(
        await save(
          replace(
            "12",
            HOME_PAGE_PATH,
            'class="min-h-screen" />',
            'class="min-h-screen">EDITED</main>',
          ),
        ),
      ).toMatchObject({
        client: [HOME_PAGE_PATH],
        server: [],
        records: [true, false],
        parts: 0,
      });
      expect(await save(replace("13", "src/ops.ts", "return 1;", "return 2;"))).toMatchObject({
        client: [],
        server: ["src/ops.ts"],
        records: [true, true],
      });
      // A covered UI fill importing `karst/catalog`, which the client ecosystem lacks: the grown
      // roster is linked by change as cold links it (`clientRevisionGrownLinkV1`), so no complete
      // owner pass runs; it publishes only its own client unit and the one host-binding part of its
      // module: the server runs nothing of it, so the server record stays.
      const badgePath = "src/NewBadge.tsx";
      expect(
        await save(() =>
          coordinator.mutate({
            invocationId: `ati1_b3:${"14".repeat(16)}`,
            attachmentKey: "templates",
            operation: "fill-template",
            templateFill: {
              template: { library: "BadgeElement" },
              fills: { round: { kind: "literal", value: false } },
              name: "NewBadge",
              placement: { kind: "new-module", path: badgePath },
            },
          }),
        ),
      ).toMatchObject({
        client: [badgePath],
        server: [],
        records: [true, false],
        parts: 1,
      });
      // A new collection: its server effects reach every interpreted unit, which are prepared
      // again; only the new module's units are new.
      expect(
        await save(() =>
          coordinator.mutate({
            invocationId: `ati1_b3:${"16".repeat(16)}`,
            attachmentKey: "templates",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [
                {
                  kind: "write",
                  path: "src/Tasks.ts",
                  source:
                    'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n',
                },
              ],
            },
          }),
        ),
      ).toMatchObject({
        client: ["src/Tasks.ts"],
        server: ["src/Tasks.ts"],
        records: [true, true],
      });
      // An ESM module in an interpreted project changes no interpreted unit.
      const screenPath = "src/TaskScreen.tsx";
      const unchanged = { client: [], server: [] };
      expect(
        await save(() =>
          coordinator.mutate({
            invocationId: `ati1_b3:${"17".repeat(16)}`,
            attachmentKey: "templates",
            adapter: SOURCE_EDIT_ADAPTER_V2,
            request: {
              files: [
                {
                  kind: "write",
                  path: screenPath,
                  source:
                    '"use esm";\nexport function TaskScreen() {\n  return <section id="task-screen"></section>;\n}\n',
                },
              ],
            },
          }),
        ),
      ).toMatchObject(unchanged);
    });
  } finally {
    ownerProviders.mockRestore();
    runtimeAdapters.mockRestore();
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 180_000);
