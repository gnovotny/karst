import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Transform, type Readable, type Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { BoundProjectPublication } from "../src/publication-store.js";
import { acceptedServerArtifactOfPublishedFile } from "../src/publication-reader.js";
import { nodeHttpEndpoints } from "@karst/os/node";
import type { ProjectServiceHostSuccessorV1 } from "@karst/app-host/project-service-child";
import { issuedServerRecordOf } from "@karst/app-host/publication";
import {
  localProcessServerSide,
  MemoryProjectLifecycleStore,
  type LocalProcessResourceManifestV2,
  type ProjectLocalProcessLifecycle,
} from "../src/local-process-lifecycle.js";
import { candidateServerSuccessorBytes } from "../src/production-host-activation.js";
import { observeChildWorkCounters } from "./host-work-counters.js";
import {
  bootLineIds,
  endpointOf,
  first,
  generationPorts,
  interpretedCalled,
  interpretedFirst,
  interpretedSecond,
  interpretedStoredFirst,
  interpretedStoredSecond,
  interpretedThird,
  interpretedThrowing,
  lifecycle,
  lineIdsOf,
  outsideOf,
  pgliteLifecycle,
  ports,
  projectFixture,
  realHostProcess,
  sameVersionSecondReceipt,
  second,
  selectorFor,
  sqliteLifecycle,
  storedInterpreted,
  TEST_INSTALLED_EPOCH,
  useLocalProcessSuite,
} from "./local-process-fixture.js";

useLocalProcessSuite([
  "first",
  "second",
  "sameVersionSecondReceipt",
  "interpretedFirst",
  "interpretedSecond",
  "interpretedCalled",
  "interpretedThird",
  "interpretedThrowing",
  "storedInterpreted",
  "interpretedStoredFirst",
  "interpretedStoredSecond",
]);

/** The number of content ids the host child last reported holding. */
const retainedIds = async (child: Awaited<ReturnType<typeof observeChildWorkCounters>>) =>
  (await child.marks("server-host.content.retained")).at(-1)?.["ids"];

describe("live successor issuer channel", () => {
  it.each([false, true])(
    "serves inline successors with serving verification %s",
    async (verifyServing) => {
      // Each mode needs a fresh adapter because verification is fixed by its composition options.
      const { project, lease } = await projectFixture();
      const [port] = await ports(1);
      const commands: Array<{ revision: number; successor: ProjectServiceHostSuccessorV1 }> = [];
      const content = await observeChildWorkCounters("server-host.");
      let launches = 0;
      let afterReply = false;
      let proofRequests = 0;
      const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
        verifyServing,
        dependencies: {
          checkpoint: async (point, manifest) => {
            if (manifest.generation === 1) return;
            if (point === "readiness-channel") afterReply = true;
            if (point === "readiness-accepted") afterReply = false;
          },
          httpEndpoints: {
            ...nodeHttpEndpoints,
            fetch: async (...args) => {
              if (afterReply) proofRequests += 1;
              return nodeHttpEndpoints.fetch(...args);
            },
          },
          launch: (input) => {
            launches += 1;
            const launched = realHostProcess(input);
            const activationCommand = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                commands.push(JSON.parse(chunk.toString("utf8")));
                callback(null, chunk);
              },
            });
            activationCommand.pipe(launched.activationCommand!);
            return { ...launched, activationCommand };
          },
        },
      });
      try {
        const opening = await service.reconcileAccepted(first, selectorFor(first));
        expect(opening.ok, JSON.stringify(opening)).toBe(true);
        if (!opening.ok) return;
        const launchManifest = opening.active.manifest as LocalProcessResourceManifestV2;
        const boot = await bootLineIds(project.root, launchManifest);
        // A boot carries every id inline.
        expect(boot.inline).toEqual(boot.ids);
        const launch = JSON.parse(
          await readFile(join(project.root, launchManifest.payloadPath), "utf8"),
        );
        expect(launch.runtimeManifest).toEqual(launchManifest);
        const publicationRoot = join(
          project.root,
          dirname(launchManifest.pidPath),
          "artifacts",
          launch.productionHostBootEnvelope.payload.projectShapeActivationInput.tenantId,
          launch.versionId,
        );
        const publicationIdentity = JSON.parse(
          await readFile(join(publicationRoot, "publication.json"), "utf8"),
        );
        expect(publicationIdentity).toMatchObject({
          revision: 4,
          versionId: launch.versionId,
          ...launch.productionHostBootEnvelope.payload.publication,
        });
        expect(launch.productionHostBootEnvelope.seal).toMatch(/^ed25519:/u);
        expect(launch.productionHostBootEnvelope.payload.publication.artifactDigest).toMatch(
          /^b3:[0-9a-f]{32}$/u,
        );

        const successor = await service.reconcileAccepted(second, selectorFor(second));
        expect(successor.ok, JSON.stringify(successor)).toBe(true);
        if (!successor.ok) return;
        const manifest = successor.active.manifest as LocalProcessResourceManifestV2;
        expect(launches).toBe(1);
        // The re-proof asks the host for its `/health` identity only.
        expect(proofRequests).toBe(verifyServing ? 1 : 0);
        expect(successor.active.readiness.evidence).toMatchObject(
          verifyServing ? { httpStatus: 200 } : { basis: "activation-reply" },
        );
        expect(await endpointOf(successor)).toBe(await endpointOf(opening));
        await expect(readFile(join(project.root, manifest.payloadPath))).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(commands).toHaveLength(1);
        const command = commands[0]!;
        expect(command.revision).toBe(2);
        expect(command).not.toHaveProperty("payloadPath");
        expect(command).not.toHaveProperty("pidPath");
        expect(command.successor).not.toHaveProperty("runtimeManifest");
        expect(command.successor).not.toHaveProperty("productionHostBootEnvelope");
        expect(command.successor).not.toHaveProperty("artifactBase64");
        expect(command.successor.activation.publication).not.toHaveProperty("artifactDigest");
        expect(command.successor.activation.publication).not.toHaveProperty(
          "serverSuccessorDigest",
        );
        expect(command.successor.activation.activationInput.acceptedSelector).toEqual(
          selectorFor(second),
        );
        // The successor relies on the boot image's ids: only the ids it lacks travel inline, and
        // the host took exactly those inline and the rest from what it holds.
        const line = lineIdsOf(command.successor.artifact);
        expect(line.inline).toEqual(outsideOf(line.ids, boot.ids));
        expect(line.inline.size).toBeGreaterThan(0);
        expect(line.inline.size).toBeLessThan(line.ids.size);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const counts = await content.counts();
        expect(counts["server-host.inline-content.ids"]).toBe(boot.ids.size + line.inline.size);
        expect(counts["server-host.retained-content.ids"]).toBe(line.ids.size - line.inline.size);
        // The local host serves no client module: the gateway serves them from the publication.
        const response = await fetch(
          `${await endpointOf(successor)}${second.receipt.coldModule!.url}`,
        );
        expect(response.status).toBe(405);
        expect(await response.json()).toMatchObject({
          ok: false,
          code: "KST_HTTP_METHOD_NOT_ALLOWED",
        });
        await expect(service.inspect()).resolves.toMatchObject({ ok: true, status: "active" });
      } finally {
        await service.stop();
        await content.close();
      }
    },
  );

  it("a successor after its early line relies on that line's ids: each id the host lacks travels inline once", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const lines: Record<string, unknown>[] = [];
    const content = await observeChildWorkCounters("server-host.");
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        launch: (input) => {
          const launched = realHostProcess(input);
          const activationCommand = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              lines.push(JSON.parse(chunk.toString("utf8")) as Record<string, unknown>);
              callback(null, chunk);
            },
          });
          activationCommand.pipe(launched.activationCommand!);
          return { ...launched, activationCommand };
        },
      },
    });
    try {
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      const boot = await bootLineIds(
        project.root,
        opening.active.manifest as LocalProcessResourceManifestV2,
      );
      // `first` to `second` changes one module: as a save does, the early line precedes its
      // activation.
      service.prepareEarlyCandidate(second);
      const activated = await service.reconcileAccepted(second, selectorFor(second));
      expect(activated.ok, JSON.stringify(activated)).toBe(true);
      const early = lineIdsOf(
        lines.find((line) => line["kind"] === "prepare-candidate")!["artifact"],
      );
      const successor = lineIdsOf(
        (
          lines.find((line) => line["revision"] === 2)!["successor"] as {
            readonly artifact: unknown;
          }
        ).artifact,
      );
      expect(early.inline).toEqual(outsideOf(early.ids, boot.ids));
      expect(early.inline.size).toBeGreaterThan(0);
      // The successor names the same ids and carries none of them again.
      expect(successor.ids).toEqual(early.ids);
      expect(successor.inline.size).toBe(0);
      await expect.poll(content.counts, { timeout: 10_000 }).toMatchObject({
        "server-host.inline-content.ids": boot.ids.size + early.inline.size,
        "server-host.deploy-piece-cache.miss": boot.ids.size + early.inline.size,
        "server-host.early.slot.adopted": 1,
      });
      // Once the boot image retires, the host holds exactly the active image's content.
      await expect.poll(() => retainedIds(content), { timeout: 10_000 }).toBe(successor.ids.size);
    } finally {
      await service.stop();
      await content.close();
    }
  });

  // Each database's lifecycle wraps the process lifecycle and must hand the callback through.
  it.each(["process", "pglite", "sqlite"] as const)(
    "runs a reconcile's whileActivating once, after the live host has its successor line and before its reply; never for a launch (%s)",
    async (database) => {
      const { project, lease } = await projectFixture(database === "sqlite" ? "sqlite" : undefined);
      const [port] = await ports(1);
      let lines = 0;
      let replies = 0;
      const seen: Array<{ readonly lines: number; readonly replies: number }> = [];
      const launch = (input: Parameters<typeof realHostProcess>[0]) => {
        const launched = realHostProcess(input);
        const activationCommand = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            lines += 1;
            callback(null, chunk);
          },
        });
        activationCommand.pipe(launched.activationCommand!);
        const activationReply = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            replies += 1;
            callback(null, chunk);
          },
        });
        launched.activationReply!.pipe(activationReply);
        return { ...launched, activationCommand, activationReply };
      };
      const store = new MemoryProjectLifecycleStore();
      const service =
        database === "process"
          ? lifecycle(project, lease, store, () => port!, { dependencies: { launch } })
          : database === "pglite"
            ? pgliteLifecycle(project, lease, store, () => port!, {
                processDependencies: { launch },
              })
            : sqliteLifecycle(project, lease, store, () => port!, { dependencies: { launch } });
      const record = () => seen.push({ lines, replies });
      try {
        const opening = await service.reconcileAccepted(
          first,
          selectorFor(first),
          undefined,
          false,
          record,
        );
        expect(opening.ok, JSON.stringify(opening)).toBe(true);
        expect(seen).toEqual([]);
        const repliesBefore = replies;
        const successor = await service.reconcileAccepted(
          second,
          selectorFor(second),
          undefined,
          false,
          record,
        );
        expect(successor.ok, JSON.stringify(successor)).toBe(true);
        expect(seen).toEqual([{ lines: 1, replies: repliesBefore }]);
        expect(replies).toBeGreaterThan(repliesBefore);
      } finally {
        await service.stop();
      }
    },
  );

  it("refuses a missing channel reply instead of accepting the child's receipt file", async () => {
    // Fresh state is required because this case deliberately severs its host's activation channel.
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let activationReply: Readable | undefined;
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      readinessTimeoutMs: 10_000,
      dependencies: {
        launch: (input) => {
          const launched = realHostProcess(input);
          activationReply = launched.activationReply;
          return launched;
        },
        checkpoint: async (point) => {
          if (point === "successor-reply-before") activationReply!.destroy();
        },
      },
    });
    const opening = await service.reconcileAccepted(first, selectorFor(first));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) return;
    const successor = await service.reconcileAccepted(second, selectorFor(second));
    expect(successor.ok, JSON.stringify(successor)).toBe(false);
    expect(successor).toMatchObject({ code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" });
  });

  // The host's server-side value reaches the documents of the publication it activated; the page
  // compares it to skip reads, so an unknown value is the safe answer.
  it("a launch's publication has no server-side value; a successor's has the host's, for its own publication only", async () => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!);
    try {
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      if (!opening.ok) return;
      const launched = opening.active.manifest as LocalProcessResourceManifestV2;
      expect(localProcessServerSide(project.root, launched, first.receipt.publicationRef)).toBe(
        undefined,
      );
      const successor = await service.reconcileAccepted(second, selectorFor(second));
      expect(successor.ok, JSON.stringify(successor)).toBe(true);
      if (!successor.ok) return;
      const manifest = successor.active.manifest as LocalProcessResourceManifestV2;
      expect(localProcessServerSide(project.root, manifest, second.receipt.publicationRef)).toEqual(
        expect.any(String),
      );
      expect(localProcessServerSide(project.root, manifest, first.receipt.publicationRef)).toBe(
        undefined,
      );
    } finally {
      await service.stop();
    }
  });

  it.each([
    ["revision 1", (receipt: Record<string, unknown>): void => void (receipt["revision"] = 1)],
    [
      "no server-side value",
      (receipt: Record<string, unknown>): void => void delete receipt["serverSide"],
    ],
    [
      "an empty server-side value",
      (receipt: Record<string, unknown>): void => void (receipt["serverSide"] = ""),
    ],
    [
      "a server-side value that is not a string",
      (receipt: Record<string, unknown>): void => void (receipt["serverSide"] = 7),
    ],
  ] as const)("refuses a successor reply whose receipt has %s", async (_case, alter) => {
    const { project, lease } = await projectFixture();
    const [port] = await ports(1);
    let armed = false;
    const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
      dependencies: {
        launch: (input) => {
          const launched = realHostProcess(input);
          // Rewrites the successor's reply line once armed; every other line passes unchanged.
          let pending = "";
          const reply = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              pending += chunk.toString("utf8");
              const lines = pending.split("\n");
              pending = lines.pop()!;
              callback(
                null,
                lines
                  .map((line) => {
                    const row = JSON.parse(line) as Record<string, unknown>;
                    if (armed && typeof row["receipt"] === "object" && row["receipt"] !== null)
                      alter(row["receipt"] as Record<string, unknown>);
                    return `${JSON.stringify(row)}\n`;
                  })
                  .join(""),
              );
            },
          });
          launched.activationReply!.pipe(reply);
          return { ...launched, activationReply: reply };
        },
      },
    });
    try {
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      armed = true;
      // A reply its owner refuses proves no activation, as a missing one.
      const successor = await service.reconcileAccepted(second, selectorFor(second));
      expect(successor).toMatchObject({
        ok: false,
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        reason: "runtime-unproved",
      });
    } finally {
      await service.stop();
    }
  });

  it("a successor the child fails after committing its reply is the host's image: a line in that window relies on its ids, and the next activation after the host ends activates", async () => {
    const { project, lease } = await projectFixture();
    const portOf = await generationPorts(2);
    const host = await observeChildWorkCounters("server-host.");
    const successors: unknown[] = [];
    const early: unknown[] = [];
    let armed = false;
    let corrupt = false;
    let launches = 0;
    const service: ReturnType<typeof lifecycle> = lifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      portOf,
      {
        // The failed successor ends only when the activation row the child never writes times
        // out; the case's healthy activations take well under a second.
        readinessTimeoutMs: 3_000,
        dependencies: {
          launch: (input) => {
            launches += 1;
            const launched = realHostProcess(input);
            const activationCommand = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                const line = JSON.parse(chunk.toString("utf8")) as Record<string, unknown>;
                if (line["revision"] === 2 && "successor" in line)
                  successors.push((line["successor"] as { artifact: unknown }).artifact);
                if (line["kind"] === "prepare-candidate") early.push(line["artifact"]);
                callback(null, chunk);
              },
            });
            activationCommand.pipe(launched.activationCommand!);
            // The child's read of this acknowledgement throws once its reply state is committed.
            const progressAcknowledgement = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                const text = chunk.toString("utf8");
                callback(null, corrupt ? text.replace(/[^\n]/gu, "x") : text);
                corrupt = false;
              },
            });
            progressAcknowledgement.pipe(launched.progressAcknowledgement!);
            // Once the service has read the child's failure reply, an early line follows.
            const activationReply = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                const text = chunk.toString("utf8");
                if (text.includes('"ok":false') && text.includes('"receipt"'))
                  setTimeout(() => service.prepareEarlyCandidate(first), 50);
                callback(null, chunk);
              },
            });
            launched.activationReply!.pipe(activationReply);
            return { ...launched, activationCommand, progressAcknowledgement, activationReply };
          },
          checkpoint: async (point) => {
            if (point !== "successor-reply-before" || armed) return;
            armed = true;
            corrupt = true;
          },
        },
      },
    );
    try {
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      // The reply names the committed image; the activation row the child never writes then ends
      // the host.
      const failed = await service.reconcileAccepted(second, selectorFor(second));
      expect(armed).toBe(true);
      expect(failed).toMatchObject({ ok: false, code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN" });
      expect(successors).toHaveLength(1);
      expect(early).toHaveLength(1);
      const committedIds = lineIdsOf(successors[0]!).ids;
      const line = lineIdsOf(early[0]!);
      expect(line.inline).toEqual(outsideOf(line.ids, committedIds));
      expect(line.inline.size).toBeLessThan(line.ids.size);
      const next = await service.reconcileAccepted(second, selectorFor(second));
      expect(next.ok, JSON.stringify(next)).toBe(true);
      expect(launches).toBe(2);
      // The host child flushes its counters within 100 ms.
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The early line decoded against what the host held: prepared, not discarded.
      const counts = await host.counts();
      expect(counts["server-host.early.slot.prepared"]).toBe(1);
      expect(
        Object.keys(counts).filter((name) =>
          name.startsWith("server-host.early.slot.discarded.failed"),
        ),
      ).toEqual([]);
    } finally {
      await service.stop();
      await host.close();
    }
  }, 60_000);

  /**
   * Opens `opened`, sends `candidate` early through the lifecycle (its activation command passed
   * through `rewrite`), then activates it; with `freshLaunch` the installation epoch changes in
   * between, so a new process activates it. Returns the host's early counters, the activation's
   * disposition and the launch count.
   */
  const earlyThenActivate = async (
    candidate: BoundProjectPublication,
    rewrite: (line: Record<string, unknown>) => Record<string, unknown> = (line) => line,
    freshLaunch = false,
    opened: BoundProjectPublication = first,
  ) => {
    const child = await observeChildWorkCounters("server-host.early.");
    try {
      // SQLite: an interpreted candidate's server needs the project database.
      const { project, lease } = await projectFixture("sqlite");
      const portOf = await generationPorts(2);
      const dispositions: unknown[] = [];
      let epoch = TEST_INSTALLED_EPOCH;
      let launches = 0;
      const service = sqliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), portOf, {
        installationEpochIdentity: () => epoch,
        onRuntimeSuccessorActivated: (disposition, stateReset) =>
          dispositions.push(stateReset === undefined ? disposition : [disposition, stateReset]),
        dependencies: {
          launch: (input) => {
            launches += 1;
            const launched = realHostProcess(input);
            const activationCommand = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                const line = JSON.parse(chunk.toString("utf8")) as Record<string, unknown>;
                callback(
                  null,
                  line["kind"] === "prepare-candidate"
                    ? `${JSON.stringify(rewrite(line))}\n`
                    : chunk,
                );
              },
            });
            activationCommand.pipe(launched.activationCommand!);
            return { ...launched, activationCommand };
          },
        },
      });
      const opening = await service.reconcileAccepted(opened, selectorFor(opened));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      // The fixture's publications are archived: this is a delivery's handoff (b).
      service.prepareEarlyCandidate(candidate);
      if (freshLaunch) epoch = `b3:${"f".repeat(32)}`;
      const activated = await service.reconcileAccepted(candidate, selectorFor(candidate));
      expect(activated.ok, JSON.stringify(activated)).toBe(true);
      // The host child flushes its counters within 100 ms.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const host = await child.counts();
      await service.stop();
      return { host, dispositions, launches };
    } finally {
      await child.close();
    }
  };

  /** The server successor message an early line carries, parsed. */
  const successorOf = (line: Record<string, unknown>) =>
    JSON.parse(line["serverSuccessorJson"] as string) as {
      readonly basis: string | null;
      readonly units: readonly unknown[];
    };

  it("adopts an archived candidate prepared early at the activation", async () => {
    const { host, dispositions } = await earlyThenActivate(second);
    // `second` has no server module: the slot holds its decoded candidate only.
    expect(host).toEqual({
      "server-host.early.slot.prepared": 1,
      "server-host.early.slot.adopted": 1,
    });
    expect(dispositions).toEqual(["none"]);
  });

  it("prepares only the admission early for a candidate whose image is live, and its activation adopts it", async () => {
    let earlyLines = 0;
    const { host, dispositions } = await earlyThenActivate(sameVersionSecondReceipt, (line) => {
      earlyLines += 1;
      return line;
    });
    expect(earlyLines).toBe(1);
    // Another accepted revision of `first`'s source: `first`'s image, live on the host. Only its
    // admission was prepared early, and its activation took it.
    expect(host).toEqual({
      "server-host.early.live-image": 1,
      "server-host.early.slot.prepared": 1,
      "server-host.early.slot.adopted": 1,
    });
    // `first` has no server module.
    expect(dispositions).toEqual(["none"]);
  });

  it("discards a candidate prepared early on the live host when a new process activates it", async () => {
    const { host, launches } = await earlyThenActivate(second, undefined, true);
    expect(launches).toBe(2);
    expect(host).toEqual({
      "server-host.early.slot.prepared": 1,
      "server-host.early.slot.discarded.refused": 1,
    });
  });

  it("admits an early line that omits the units of the record the host holds", async () => {
    let units: number | undefined;
    // `storedInterpreted` runs `interpretedFirst`'s units under another record.
    const { host } = await earlyThenActivate(
      storedInterpreted,
      (line) => {
        const message = successorOf(line);
        // Against the live record: the units it holds stay out.
        expect(message.basis).toBe(recordIdOf(interpretedFirst));
        units = message.units.length;
        return line;
      },
      false,
      interpretedFirst,
    );
    expect(units).toBe(0);
    // The slot and the executor's early generation it prepared.
    expect(host).toEqual({
      "server-host.early.prepared": 1,
      "server-host.early.adopted": 1,
      "server-host.early.slot.prepared": 1,
      "server-host.early.slot.adopted": 1,
    });
  });

  it("discards an early line whose server message relies on a record the host lacks, and activates late", async () => {
    const { host, dispositions } = await earlyThenActivate(storedInterpreted, (line) => {
      expect(successorOf(line).basis).toBe(null);
      // Against `interpretedFirst`'s record, which `first`'s host never held: its units stay out.
      return {
        ...line,
        serverSuccessorJson: Buffer.from(
          candidateServerSuccessorBytes(storedInterpreted, recordIdOf(interpretedFirst))!,
        ).toString("utf8"),
      };
    });
    // KST_HISTORY_INTEGRITY_FAILED missing-closure: a unit it omits is not held.
    expect(host).toEqual({
      "server-host.early.slot.discarded.failed.KST_HISTORY_INTEGRITY_FAILED": 1,
    });
    // The late path admits the successor's own record: a new generation with no prior state.
    expect(dispositions).toEqual(["created"]);
  });

  it("a superseded early slot whose discard fails still releases its content, and the next early line's successor relies on that line", async () => {
    const host = await observeChildWorkCounters("server-host.");
    // SQLite: the interpreted candidates' server needs the project database.
    const { project, lease } = await projectFixture("sqlite");
    const portOf = await generationPorts(2);
    const lines: Record<string, unknown>[] = [];
    let armed = false;
    let corrupt = false;
    const service = sqliteLifecycle(project, lease, new MemoryProjectLifecycleStore(), portOf, {
      dependencies: {
        checkpoint: async (point) => {
          if (point === "early-discard-before" && armed) corrupt = true;
        },
        launch: (input) => {
          const launched = realHostProcess(input);
          const activationCommand = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              lines.push(JSON.parse(chunk.toString("utf8")) as Record<string, unknown>);
              callback(null, chunk);
            },
          });
          activationCommand.pipe(launched.activationCommand!);
          // The child's read of this acknowledgement throws: the slot's discard rejects.
          const progressAcknowledgement = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              const text = chunk.toString("utf8");
              callback(null, corrupt ? text.replace(/[^\n]/gu, "x") : text);
              corrupt = false;
            },
          });
          progressAcknowledgement.pipe(launched.progressAcknowledgement!);
          return { ...launched, activationCommand, progressAcknowledgement };
        },
      },
    });
    try {
      const opening = await service.reconcileAccepted(
        interpretedFirst,
        selectorFor(interpretedFirst),
      );
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      service.prepareEarlyCandidate(storedInterpreted);
      await expect
        .poll(host.counts, { timeout: 10_000 })
        .toMatchObject({ "server-host.early.slot.prepared": 1 });
      armed = true;
      service.prepareEarlyCandidate(interpretedSecond);
      const activated = await service.reconcileAccepted(
        interpretedSecond,
        selectorFor(interpretedSecond),
      );
      expect(activated.ok, JSON.stringify(activated)).toBe(true);
      const early = lineIdsOf(
        lines.filter((line) => line["kind"] === "prepare-candidate").at(-1)!["artifact"],
      );
      const successor = lineIdsOf(
        (
          lines.find((line) => line["revision"] === 2)!["successor"] as {
            readonly artifact: unknown;
          }
        ).artifact,
      );
      expect(early.inline.size).toBeGreaterThan(0);
      expect(successor.inline.size).toBe(0);
      await expect.poll(host.counts, { timeout: 10_000 }).toMatchObject({
        "server-host.early.slot.discarded.superseded": 1,
        "server-host.early.slot.discard-failed": 1,
        "server-host.early.slot.adopted": 1,
      });
      // Neither the superseded line's content nor the boot image's outlives them.
      await expect.poll(() => retainedIds(host), { timeout: 10_000 }).toBe(successor.ids.size);
    } finally {
      await service.stop();
      await host.close();
    }
  });

  it("counts a failed early candidate by its error and ignores a malformed line", async () => {
    const child = await observeChildWorkCounters("server-host.early.");
    try {
      const { project, lease } = await projectFixture();
      const [port] = await ports(1);
      let command: Writable | undefined;
      const service = lifecycle(project, lease, new MemoryProjectLifecycleStore(), () => port!, {
        dependencies: {
          launch: (input) => {
            const launched = realHostProcess(input);
            command = launched.activationCommand;
            return launched;
          },
        },
      });
      const opening = await service.reconcileAccepted(first, selectorFor(first));
      expect(opening.ok, JSON.stringify(opening)).toBe(true);
      const prepare = (fields: Record<string, unknown>) =>
        new Promise<void>((resolve, reject) =>
          command!.write(
            `${JSON.stringify({
              revision: 1,
              kind: "prepare-candidate",
              artifact: {},
              ...fields,
            })}\n`,
            (error) => (error ? reject(error) : resolve()),
          ),
        );
      // A line whose server message is not text is not a candidate; an undecodable one fails.
      await prepare({ serverSuccessorJson: true });
      await prepare({ artifact: 1 });
      await prepare({});
      await expect.poll(child.counts, { timeout: 10_000 }).toEqual({
        "server-host.early.slot.discarded.failed.TypeError": 1,
      });
      // Neither changed the host: the next successor activates.
      const successor = await service.reconcileAccepted(second, selectorFor(second));
      expect(successor.ok, JSON.stringify(successor)).toBe(true);
      await service.stop();
    } finally {
      await child.close();
    }
  });
});

/** Each line of `chunk`, parsed, carrying any partial line over in `carry`. */
function linesOf(carry: { text: string }, chunk: Buffer): Record<string, unknown>[] {
  carry.text += chunk.toString("utf8");
  const complete = carry.text.split("\n");
  carry.text = complete.pop()!;
  return complete.map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** What a preview case drives: a lifecycle's activation and preview surface. */
type PreviewService = Pick<
  ProjectLocalProcessLifecycle,
  | "reconcileAccepted"
  | "prepareEarlyCandidate"
  | "applyPreview"
  | "previewBasis"
  | "abortPreview"
  | "onPreviewEnded"
  | "stop"
>;

/** The interpreted server record `publication`'s accepted server artifact names. */
function recordIdOf(publication: BoundProjectPublication): string {
  const server = publication.material.files.find((file) => file.role === "server-artifact")!;
  return acceptedServerArtifactOfPublishedFile(server, publication.material.files).serverRecordId!;
}

describe("server previews on the live host child", () => {
  /**
   * Opens `saved` on a fresh host (each case moves its host: a save, a preview, its
   * command channel). `onCommand` sees each line the service writes once it has passed to the
   * host; `replies` holds every line the host answered, in order; `inject` adds a reply line.
   */
  const previewHost = async (
    onCommand: (line: Record<string, unknown>, service: PreviewService) => void = () => undefined,
    saved: BoundProjectPublication = interpretedFirst,
  ) => {
    const child = await observeChildWorkCounters("server-host.");
    // SQLite: a server function call needs the project database (`saved` with a collection).
    const { project, lease } = await projectFixture("sqlite");
    const portOf = await generationPorts(2);
    const replies: Record<string, unknown>[] = [];
    const ended: [string, string][] = [];
    let command: Writable | undefined;
    let reply: Transform | undefined;
    let holding = false;
    let gate: Promise<void> | undefined;
    const service: PreviewService = sqliteLifecycle(
      project,
      lease,
      new MemoryProjectLifecycleStore(),
      portOf,
      {
        dependencies: {
          launch: (input) => {
            const launched = realHostProcess(input);
            const commands = { text: "" };
            const activationCommand = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                callback(null, chunk);
                for (const line of linesOf(commands, chunk)) onCommand(line, service);
              },
            });
            activationCommand.pipe(launched.activationCommand!);
            const answers = { text: "" };
            const activationReply = new Transform({
              transform(chunk: Buffer, _encoding, callback) {
                if (holding) return callback();
                const pass = () => {
                  replies.push(...linesOf(answers, chunk));
                  callback(null, chunk);
                };
                if (gate === undefined) pass();
                else void gate.then(pass);
              },
            });
            launched.activationReply!.pipe(activationReply);
            command = activationCommand;
            reply = activationReply;
            return { ...launched, activationCommand, activationReply };
          },
        },
      },
    );
    service.onPreviewEnded((epoch, reason) => ended.push([epoch, reason]));
    const opening = await service.reconcileAccepted(saved, selectorFor(saved));
    expect(opening.ok, JSON.stringify(opening)).toBe(true);
    if (!opening.ok) throw new Error("the host did not open");
    const launch = JSON.parse(
      await readFile(
        join(project.root, (opening.active.manifest as LocalProcessResourceManifestV2).payloadPath),
        "utf8",
      ),
    ) as { productionHostBootEnvelope: { payload: { publication: { releaseImageId: string } } } };
    const basis = Object.freeze({
      recordId: recordIdOf(saved),
      releaseImageId: launch.productionHostBootEnvelope.payload.publication.releaseImageId,
    });
    // The lifecycle's own preview basis of the launched publication is the launch's; another
    // publication's has none.
    expect(service.previewBasis(saved)).toEqual(basis);
    expect(service.previewBasis(saved === interpretedFirst ? second : interpretedFirst)).toBe(
      undefined,
    );
    return {
      service,
      opening,
      project,
      child,
      replies,
      ended,
      binding: (epoch: string) => Object.freeze({ epoch, callId: `call-${epoch}`, basis }),
      command: () => command!,
      inject: (line: Record<string, unknown>) => reply!.write(`${JSON.stringify(line)}\n`),
      /** Ends the reply channel as the host's exit does. */
      severReply: () => reply!.destroy(),
      /** Withholds every later host answer from the service, as a channel cut in flight does. */
      holdReplies: () => {
        holding = true;
      },
      /** Delays every later host answer, in order, until the returned function runs. */
      delayReplies: (): (() => void) => {
        let release!: () => void;
        gate = new Promise((resolve) => {
          release = () => {
            gate = undefined;
            resolve();
          };
        });
        return release;
      },
      /** The host's counters, once flushed (within 100 ms). */
      counts: async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        return child.counts();
      },
    };
  };
  type PreviewHost = Awaited<ReturnType<typeof previewHost>>;
  const withPreviewHost = async (
    run: (host: PreviewHost) => Promise<void>,
    onCommand?: Parameters<typeof previewHost>[0],
    saved?: BoundProjectPublication,
  ) => {
    let host: PreviewHost | undefined;
    try {
      host = await previewHost(onCommand, saved);
      await run(host);
    } finally {
      await host?.service.stop();
      await host?.child.close();
    }
  };
  /** `readCount`'s answer from the host serving `opening` of `saved`, by its interpreted route. */
  const readCount = async (
    opening: PreviewHost["opening"],
    saved: BoundProjectPublication,
  ): Promise<unknown> => {
    const route = [...issuedServerRecordOf(recordIdOf(saved))!.units.values()]
      .flatMap(
        (bytes) =>
          (
            JSON.parse(new TextDecoder().decode(bytes)) as {
              server?: { routes?: readonly { path: string }[] };
            }
          ).server?.routes ?? [],
      )
      .find((row) => row.path.endsWith("readCount"));
    if (route === undefined) throw new Error("readCount has no route");
    const response = await fetch(`${await endpointOf(opening)}/${route.path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${(opening.active.manifest as LocalProcessResourceManifestV2).token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    const body = (await response.json()) as { readonly value?: unknown };
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.value;
  };
  const isSuccessorReply = (line: Record<string, unknown>) =>
    line["kind"] === undefined && line["ok"] === true && "receipt" in line;

  it("a preview applies and aborts through the live host child; the saved server itself applies nothing", async () => {
    await withPreviewHost(async ({ service, binding, counts, replies, ended }) => {
      await expect(service.applyPreview(interpretedFirst, binding("e0"))).resolves.toEqual({
        kind: "unchanged",
      });
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      await expect(service.abortPreview("e1")).resolves.toBeUndefined();
      // A second abort of the same epoch is a no-op.
      await expect(service.abortPreview("e1")).resolves.toBeUndefined();
      expect(await counts()).toMatchObject({
        "server-host.preview.unchanged": 1,
        "server-host.preview.applied": 1,
        "server-host.preview.aborted": 1,
      });
      expect(replies.filter((line) => line["kind"] === "preview-result")).toEqual([
        {
          revision: 1,
          kind: "preview-result",
          epoch: "e0",
          op: "apply",
          ok: true,
          unchanged: true,
        },
        { revision: 1, kind: "preview-result", epoch: "e1", op: "apply", ok: true },
        { revision: 1, kind: "preview-result", epoch: "e1", op: "abort", ok: true },
        { revision: 1, kind: "preview-result", epoch: "e1", op: "abort", ok: true },
      ]);
      expect(ended).toEqual([]);
    });
  });

  it("a candidate of the applied preview's epoch replaces it and an equal one answers unchanged", async () => {
    await withPreviewHost(async ({ service, binding, counts, ended }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      await expect(service.applyPreview(interpretedThird, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      await expect(service.applyPreview(interpretedThird, binding("e1"))).resolves.toEqual({
        kind: "unchanged",
      });
      await service.abortPreview("e1");
      expect(ended).toEqual([]);
      expect(await counts()).toMatchObject({
        "server-host.preview.applied": 2,
        "server-host.preview.current": 1,
        "server-host.preview.aborted": 2,
      });
    });
  });

  it("a candidate refused after its replace's abort re-applies the first", async () => {
    await withPreviewHost(async ({ service, binding, counts, ended }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      await expect(service.applyPreview(interpretedThrowing, binding("e1"))).resolves.toEqual({
        kind: "held",
        reason: "initialization-threw",
      });
      await service.abortPreview("e1");
      expect(ended).toEqual([]);
      // The first apply, and the first again after the refused candidate.
      expect(await counts()).toMatchObject({
        "server-host.preview.applied": 2,
        "server-host.preview.replace.reapplied": 1,
      });
    });
  });

  it("a preview-apply whose pins differ from its artifact's refuses KST_SERVER_OPERATION_ARTIFACT_MISMATCH operation-pins-mismatch; a malformed pins shape is a malformed line", async () => {
    let captured: Record<string, unknown> | undefined;
    await withPreviewHost(
      async ({ service, binding, command, replies }) => {
        await service.applyPreview(interpretedCalled, binding("e1"));
        if (captured === undefined) throw new Error("no preview-apply line was written");
        const send = (line: Record<string, unknown>) =>
          new Promise<void>((resolve, reject) =>
            command().write(`${JSON.stringify(line)}\n`, (error) =>
              error ? reject(error) : resolve(),
            ),
          );
        expect(captured["artifactPins"]).toEqual({
          programId: expect.any(String),
          activationId: expect.any(String),
        });
        await send({
          ...captured,
          epoch: "e2",
          artifactPins: { programId: "another-program", activationId: "another-activation" },
        });
        await send({ ...captured, epoch: "e3", artifactPins: { programId: 1 } });
        const answer = (epoch: string) =>
          replies.find((line) => line["kind"] === "preview-result" && line["epoch"] === epoch);
        await expect
          .poll(() => answer("e2") !== undefined && answer("e3") !== undefined)
          .toBe(true);
        expect(answer("e2")).toMatchObject({ op: "apply", ok: false });
        expect(JSON.stringify(answer("e2"))).toContain("KST_SERVER_OPERATION_ARTIFACT_MISMATCH");
        expect(JSON.stringify(answer("e2"))).toContain("operation-pins-mismatch");
        expect(answer("e3")).toMatchObject({ op: "apply", ok: false, refused: false });
        expect(JSON.stringify(answer("e3"))).toContain("malformed");
        await service.abortPreview("e1");
      },
      (line) => {
        if (line["kind"] === "preview-apply" && line["epoch"] === "e1") captured = line;
      },
    );
  });

  it("a preview-apply line carries the candidate's renames and row rules; a malformed shape is a malformed line", async () => {
    let captured: Record<string, unknown> | undefined;
    await withPreviewHost(
      async ({ service, binding, command, replies }) => {
        await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
          kind: "applied",
        });
        await service.abortPreview("e1");
        // Absent, the line carries no renames and no rules.
        expect(captured?.["shape"]).toEqual({ renames: [], rowRules: [] });
        // The host reads the lists as activation does (`host-preview-requests.test.ts` shows them
        // reaching its views): a rename from an entity it neither declares nor retains refuses.
        const shape = {
          renames: [{ kind: "entity", from: "Absent", to: "Present" }],
          rowRules: [{ misfit: "not-null/Present/title", action: "delete-rows" }],
        } as const;
        await expect(
          service.applyPreview(interpretedSecond, binding("e2"), shape),
        ).rejects.toMatchObject({ code: "KST_SHAPE_RENAMES_INVALID" });
        command().write(
          `${JSON.stringify({ ...captured, epoch: "e3", shape: { renames: "Task" } })}\n`,
        );
        const answer = () =>
          replies.find((line) => line["kind"] === "preview-result" && line["epoch"] === "e3");
        await expect.poll(() => answer() !== undefined).toBe(true);
        expect(answer()).toMatchObject({ op: "apply", ok: false, refused: false });
        expect(JSON.stringify(answer())).toContain("malformed");
      },
      (line) => {
        if (line["kind"] === "preview-apply" && line["epoch"] === "e1") captured = line;
        if (line["kind"] === "preview-apply" && line["epoch"] === "e2")
          expect(line["shape"]).toEqual({
            renames: [{ kind: "entity", from: "Absent", to: "Present" }],
            rowRules: [{ misfit: "not-null/Present/title", action: "delete-rows" }],
          });
      },
    );
  });

  it("an apply for a new epoch sent right after the previous epoch's abort runs after that abort", async () => {
    await withPreviewHost(async ({ service, binding, counts }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      // Not awaited: a second apply that overtook it would refuse `preview-applied`.
      const aborted = service.abortPreview("e1");
      const applied = service.applyPreview(interpretedSecond, binding("e2"));
      await expect(applied).resolves.toEqual({ kind: "applied" });
      await expect(aborted).resolves.toBeUndefined();
      await service.abortPreview("e2");
      expect(await counts()).toMatchObject({
        "server-host.preview.applied": 2,
        "server-host.preview.aborted": 2,
      });
    });
  });

  it("a preview sent after a save's successor is refused activation-pending", async () => {
    let applied: ReturnType<PreviewService["applyPreview"]> | undefined;
    let bindingOf: PreviewHost["binding"] | undefined;
    await withPreviewHost(
      async ({ service, binding, counts }) => {
        bindingOf = binding;
        const saved = await service.reconcileAccepted(
          interpretedSecond,
          selectorFor(interpretedSecond),
        );
        expect(saved.ok, JSON.stringify(saved)).toBe(true);
        expect(await applied).toEqual({ kind: "held", reason: "activation-pending" });
        const host = await counts();
        expect(host).toMatchObject({ "server-host.preview.refused.activation-pending": 1 });
        expect(host).not.toHaveProperty("server-host.preview.applied");
      },
      (line, service) => {
        // Written after the successor line: the activation it starts is pending at the host.
        if (line["revision"] === 2 && applied === undefined)
          applied = service.applyPreview(interpretedSecond, bindingOf!("e1"));
      },
    );
  });

  it("an abort sent while an equal save activates runs after it and is a no-op", async () => {
    let aborted: Promise<void> | undefined;
    let armed = false;
    await withPreviewHost(
      async ({ service, binding, replies }) => {
        await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
          kind: "applied",
        });
        armed = true;
        // The save of the previewed candidate itself: its record and execution image are equal.
        const saved = await service.reconcileAccepted(
          interpretedSecond,
          selectorFor(interpretedSecond),
        );
        expect(saved.ok, JSON.stringify(saved)).toBe(true);
        await expect(aborted).resolves.toBeUndefined();
        const successor = replies.findIndex(isSuccessorReply);
        const abort = replies.findIndex(
          (line) => line["kind"] === "preview-result" && line["op"] === "abort",
        );
        expect(successor).toBeGreaterThan(-1);
        // The abort waited out the activation, which ended or committed the preview first.
        expect(abort).toBeGreaterThan(successor);
        expect(replies[abort]).toMatchObject({ epoch: "e1", ok: true });
      },
      (line, service) => {
        if (armed && line["revision"] === 2 && aborted === undefined)
          aborted = service.abortPreview("e1");
      },
    );
  });

  it("an executor-started end's reason (activation, worker-lost) reaches onPreviewEnded unchanged", async () => {
    await withPreviewHost(async ({ service, binding, inject, ended }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      // The child writes these when its host's `onPreviewEnded` runs.
      inject({ revision: 1, kind: "preview-ended", epoch: "e1", reason: "worker-lost" });
      inject({ revision: 1, kind: "preview-ended", epoch: "e9", reason: "activation" });
      await expect.poll(() => ended.length).toBe(2);
      expect(ended).toEqual([
        ["e1", "worker-lost"],
        ["e9", "activation"],
      ]);
      // The host's own preview is still applied; its abort answers in order.
      await expect(service.abortPreview("e1")).resolves.toBeUndefined();
    });
  });

  it("a lost host ends its applied preview as host-lost and rejects the answers it owed", async () => {
    await withPreviewHost(async ({ service, binding, severReply, ended }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      severReply();
      await expect.poll(() => ended).toEqual([["e1", "host-lost"]]);
      // A host-loss error, whether or not the service has noticed the loss yet.
      await expect(service.applyPreview(interpretedSecond, binding("e2"))).rejects.toThrow(
        /no live host|preview host lost/u,
      );
    });
  });

  it("a reply channel cut while an abort and an apply are in flight rejects each once with the host-loss error", async () => {
    let sever: (() => void) | undefined;
    let armed = false;
    await withPreviewHost(
      async ({ service, binding, severReply, holdReplies, ended }) => {
        await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
          kind: "applied",
        });
        sever = severReply;
        armed = true;
        // The abort's answer could otherwise arrive before the apply's line is written.
        holdReplies();
        const outcomes: string[] = [];
        const settled = (name: string, promise: Promise<unknown>) =>
          promise.then(
            () => outcomes.push(`${name}:resolved`),
            (error: Error) => outcomes.push(`${name}:${error.message}`),
          );
        await Promise.all([
          settled("abort", service.abortPreview("e1")),
          settled("apply", service.applyPreview(interpretedSecond, binding("e2"))),
        ]);
        expect(outcomes.sort()).toEqual([
          expect.stringMatching(/^abort:.*preview host lost/u),
          expect.stringMatching(/^apply:.*preview host lost/u),
        ]);
        expect(ended).toEqual([["e1", "host-lost"]]);
      },
      (line) => {
        // Both lines have reached the host; their answers never reach the service.
        if (armed && line["kind"] === "preview-apply") sever!();
      },
    );
  });

  it("a host-started abort reaches onPreviewEnded", async () => {
    await withPreviewHost(async ({ service, binding, ended, counts }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      // A save of another record aborts the preview first.
      const saved = await service.reconcileAccepted(
        storedInterpreted,
        selectorFor(storedInterpreted),
      );
      expect(saved.ok, JSON.stringify(saved)).toBe(true);
      expect(ended).toEqual([["e1", "activation"]]);
      // The successor's commit moved the preview basis to its record and release image.
      const moved = service.previewBasis(storedInterpreted);
      expect(moved?.recordId).toBe(recordIdOf(storedInterpreted));
      expect(moved?.releaseImageId).not.toBe(binding("e0").basis.releaseImageId);
      expect(service.previewBasis(interpretedFirst)).toBeUndefined();
      expect(await counts()).toMatchObject({ "server-host.preview.aborted": 1 });
      // The epoch is gone: its abort is a no-op.
      await expect(service.abortPreview("e1")).resolves.toBeUndefined();
    });
  });

  it("early preparation after a preview abort is adopted", async () => {
    await withPreviewHost(async ({ service, binding, counts }) => {
      await expect(service.applyPreview(interpretedSecond, binding("e1"))).resolves.toEqual({
        kind: "applied",
      });
      await service.abortPreview("e1");
      service.prepareEarlyCandidate(interpretedSecond);
      const saved = await service.reconcileAccepted(
        interpretedSecond,
        selectorFor(interpretedSecond),
      );
      expect(saved.ok, JSON.stringify(saved)).toBe(true);
      const host = await counts();
      expect(host["server-host.early.slot.prepared"]).toBe(1);
      expect(host["server-host.early.slot.adopted"]).toBe(1);
    });
  });

  it("ending the activation-command channel with a preview applied aborts it and the host keeps serving the saved image", async () => {
    await withPreviewHost(
      async ({ service, binding, child, command, opening, replies, ended }) => {
        await expect(service.applyPreview(interpretedStoredSecond, binding("e1"))).resolves.toEqual(
          {
            kind: "applied",
          },
        );
        const answered = replies.length;
        command().end();
        await expect
          .poll(async () => (await child.counts())["server-host.preview.aborted"], {
            timeout: 10_000,
          })
          .toBe(1);
        // No one is left to tell: nothing is written.
        expect(replies.length).toBe(answered);
        expect(ended).toEqual([]);
        // The saved record runs again.
        expect(await readCount(opening, interpretedStoredFirst)).toBe(1);
      },
      undefined,
      interpretedStoredFirst,
    );
  });

  it("an early line sent while a successor is in flight relies only on ids both images hold, its slot is adopted after that successor settles, and a later preview relies on the active image's ids", async () => {
    let release: (() => void) | undefined;
    let delay: (() => () => void) | undefined;
    const successors: unknown[] = [];
    const early: unknown[] = [];
    const previews: ReturnType<typeof lineIdsOf>[] = [];
    await withPreviewHost(
      async (host) => {
        const { service, opening, project, counts } = host;
        delay = host.delayReplies;
        const s1 = await bootLineIds(
          project.root,
          opening.active.manifest as LocalProcessResourceManifestV2,
        );
        // S2's answer waits until the early line of S3 was written behind its successor line.
        const s2 = await service.reconcileAccepted(
          interpretedSecond,
          selectorFor(interpretedSecond),
        );
        expect(s2.ok, JSON.stringify(s2)).toBe(true);
        expect(early).toHaveLength(1);
        const s2Ids = lineIdsOf(successors[0]!).ids;
        const line = lineIdsOf(early[0]!);
        // S1 (`interpretedCalled`) to S2 (`interpretedSecond`) changes the page and the server
        // module; S3 (`interpretedFirst`) has S1's server module and S2's page. A base of S1's ids
        // alone would omit that module, though the host may have moved to S2.
        expect([...line.ids].some((id) => s1.ids.has(id) && !s2Ids.has(id))).toBe(true);
        const both = new Set([...s2Ids].filter((id) => s1.ids.has(id)));
        expect(line.inline).toEqual(outsideOf(line.ids, both));
        // S3's successor line relies on S2's ids, so it omits S2's page that its early line
        // carried: other bytes, the same image.
        const s3 = await service.reconcileAccepted(interpretedFirst, selectorFor(interpretedFirst));
        expect(s3.ok, JSON.stringify(s3)).toBe(true);
        expect(successors).toHaveLength(2);
        expect([...line.ids].some((id) => s2Ids.has(id) && !s1.ids.has(id))).toBe(true);
        expect(successors[1]).not.toBe(early[0]);
        expect(await counts()).toMatchObject({
          "server-host.early.slot.prepared": 1,
          "server-host.early.slot.adopted": 1,
        });
        const s3Ids = lineIdsOf(successors[1]!).ids;
        const basis = service.previewBasis(interpretedFirst)!;
        await expect(
          service.applyPreview(interpretedSecond, { epoch: "e1", callId: "call-e1", basis }),
        ).resolves.toEqual({ kind: "applied" });
        await service.abortPreview("e1");
        expect(previews).toHaveLength(1);
        expect(previews[0]!.inline).toEqual(outsideOf(previews[0]!.ids, s3Ids));
        expect([...previews[0]!.ids].some((id) => s3Ids.has(id))).toBe(true);
      },
      (line, service) => {
        if (line["revision"] === 2 && "successor" in line) {
          successors.push((line["successor"] as { artifact: unknown }).artifact);
          if (release === undefined) {
            release = delay!();
            service.prepareEarlyCandidate(interpretedFirst);
          }
        }
        if (line["kind"] === "prepare-candidate") {
          early.push(line["artifact"]);
          release?.();
        }
        if (line["kind"] === "preview-apply") previews.push(lineIdsOf(line["artifact"]));
      },
      interpretedCalled,
    );
  });

  it("a refused successor after its early line releases that line's content, and the next line carries every id inline", async () => {
    const successors: ReturnType<typeof lineIdsOf>[] = [];
    await withPreviewHost(
      async ({ service, opening, project, child }) => {
        const boot = await bootLineIds(
          project.root,
          opening.active.manifest as LocalProcessResourceManifestV2,
        );
        service.prepareEarlyCandidate(interpretedThrowing);
        const refused = await service.reconcileAccepted(
          interpretedThrowing,
          selectorFor(interpretedThrowing),
        );
        expect(refused.ok, JSON.stringify(refused)).toBe(false);
        // It relied on its early line, and the host holds only the boot image's content again.
        expect(successors[0]!.inline.size).toBe(0);
        await expect.poll(() => retainedIds(child), { timeout: 10_000 }).toBe(boot.ids.size);
        const next = await service.reconcileAccepted(
          interpretedThird,
          selectorFor(interpretedThird),
        );
        expect(next.ok, JSON.stringify(next)).toBe(true);
        expect(successors[1]!.inline).toEqual(successors[1]!.ids);
        await expect
          .poll(() => retainedIds(child), { timeout: 10_000 })
          .toBe(successors[1]!.ids.size);
      },
      (line) => {
        if (line["revision"] === 2 && "successor" in line)
          successors.push(lineIdsOf((line["successor"] as { artifact: unknown }).artifact));
      },
    );
  });

  it("after a successor the host refuses, the next line carries every id inline and activates", async () => {
    const successors: ReturnType<typeof lineIdsOf>[] = [];
    await withPreviewHost(
      async ({ service }) => {
        const refused = await service.reconcileAccepted(
          interpretedThrowing,
          selectorFor(interpretedThrowing),
        );
        expect(refused.ok, JSON.stringify(refused)).toBe(false);
        const next = await service.reconcileAccepted(
          interpretedThird,
          selectorFor(interpretedThird),
        );
        expect(next.ok, JSON.stringify(next)).toBe(true);
        // The same host received both successor lines; the second had no base.
        expect(successors).toHaveLength(2);
        expect(successors[1]!.inline).toEqual(successors[1]!.ids);
      },
      (line) => {
        if (line["revision"] === 2 && "successor" in line)
          successors.push(lineIdsOf((line["successor"] as { artifact: unknown }).artifact));
      },
    );
  });
});
