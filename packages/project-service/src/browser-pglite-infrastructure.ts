import { join, relative } from "node:path";

import { parseProjectInstanceId, type ProjectInstanceId } from "./project-lifecycle.js";
import { nodeDuplexChannel } from "@karst/os/node";

import { canonicalDigest, type AtomicEnvelopeCodec } from "./atomic-store.js";
import { BrowserPGliteStateStore } from "./browser-pglite-state-store.js";
import {
  BrowserPGliteWriterError,
  probeBrowserPGliteStore,
  openBrowserPGliteRemote,
  type BrowserPGliteRemote,
} from "./browser-pglite-remote.js";
import {
  BROWSER_PGLITE_STORE_NAME,
  ownBorrowedPgliteBinding,
  type BorrowedPgliteBindingV1,
} from "./pglite-runtime-manifest.js";
import {
  connectBorrowedPGlite,
  startPGliteWorkerServer,
  type RunningPGliteWorkerServer,
} from "./pglite-transport.js";
import { startPublishedBrowserChannel } from "./published-channel.js";
import { ownPGliteWorkerBinding, samePGliteWorkerBinding } from "./pglite-protocol.js";
import type { ValidatedProjectRoot } from "./project-root.js";

export interface BrowserPGliteState {
  readonly revision: 1;
  readonly generation: number;
  readonly projectRoot: ".";
  readonly projectInstanceId: ProjectInstanceId;
  readonly storeName: string;
  readonly incarnation: number;
  readonly phase:
    | Readonly<{ readonly kind: "stopped" }>
    | Readonly<{ readonly kind: "launching"; readonly borrowed: BorrowedPgliteBindingV1 }>
    | Readonly<{ readonly kind: "ready"; readonly borrowed: BorrowedPgliteBindingV1 }>;
}

const TAILS = new Map<string, Promise<void>>();
const LIVE = new Map<
  string,
  Readonly<{
    borrowed: BorrowedPgliteBindingV1;
    server: RunningPGliteWorkerServer;
    remote: BrowserPGliteRemote;
  }>
>();

function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("browser PGlite state is malformed");
  const row = value as Record<string, unknown>;
  if (
    keys.some((key) => !Object.hasOwn(row, key)) ||
    Object.keys(row).some((key) => !keys.includes(key))
  ) {
    throw new TypeError("browser PGlite state keys are malformed");
  }
  return row;
}

function resourceDigest(
  state: Pick<BrowserPGliteState, "projectRoot" | "projectInstanceId" | "storeName">,
): `b3:${string}` {
  return canonicalDigest({
    revision: 1,
    projectRoot: state.projectRoot,
    projectInstanceId: state.projectInstanceId,
    storeName: state.storeName,
  });
}

function launchDigest(
  state: BrowserPGliteState,
  incarnation: number,
  token: string,
  socketPath: string,
): `b3:${string}` {
  return canonicalDigest({
    revision: 1,
    projectRoot: state.projectRoot,
    projectInstanceId: state.projectInstanceId,
    storeName: state.storeName,
    incarnation: String(incarnation),
    token,
    socketPath,
  });
}

function ownState(value: unknown): BrowserPGliteState {
  const row = exact(value, [
    "revision",
    "generation",
    "projectRoot",
    "projectInstanceId",
    "storeName",
    "incarnation",
    "phase",
  ]);
  const projectId = parseProjectInstanceId(row.projectInstanceId);
  if (
    row.revision !== 1 ||
    row.projectRoot !== "." ||
    !projectId.ok ||
    !Number.isSafeInteger(row.generation) ||
    (row.generation as number) < 1 ||
    !Number.isSafeInteger(row.incarnation) ||
    (row.incarnation as number) < 0 ||
    typeof row.storeName !== "string" ||
    !BROWSER_PGLITE_STORE_NAME.test(row.storeName)
  ) {
    throw new TypeError("browser PGlite durable identity is invalid");
  }
  const phase = row.phase as Record<string, unknown>;
  if (typeof phase !== "object" || phase === null)
    throw new TypeError("browser PGlite phase is invalid");
  let ownedPhase: BrowserPGliteState["phase"];
  if (phase.kind === "stopped") {
    exact(phase, ["kind"]);
    ownedPhase = Object.freeze({ kind: "stopped" });
  } else if (phase.kind === "launching" || phase.kind === "ready") {
    exact(phase, ["kind", "borrowed"]);
    const borrowed = ownBorrowedPgliteBinding(phase.borrowed);
    const incarnation = Number(borrowed.binding.incarnation);
    const projection: BrowserPGliteState = {
      revision: 1,
      generation: row.generation as number,
      projectRoot: ".",
      projectInstanceId: projectId.value,
      storeName: row.storeName,
      incarnation: row.incarnation as number,
      phase: { kind: "stopped" },
    };
    if (
      borrowed.storeName !== row.storeName ||
      borrowed.binding.projectInstanceId !== projectId.value ||
      incarnation !== row.incarnation ||
      !Number.isSafeInteger(incarnation) ||
      incarnation < 1 ||
      borrowed.resourceManifestDigest !== resourceDigest(projection) ||
      borrowed.binding.manifestDigest !==
        launchDigest(projection, incarnation, borrowed.binding.token, borrowed.socketPath)
    ) {
      throw new TypeError("browser PGlite launch differs from durable store identity");
    }
    ownedPhase =
      phase.kind === "launching"
        ? Object.freeze({ kind: "launching", borrowed })
        : Object.freeze({ kind: "ready", borrowed });
  } else {
    throw new TypeError("browser PGlite phase is invalid");
  }
  return Object.freeze({
    revision: 1,
    generation: row.generation as number,
    projectRoot: ".",
    projectInstanceId: projectId.value,
    storeName: row.storeName,
    incarnation: row.incarnation as number,
    phase: ownedPhase,
  });
}

const CODEC: AtomicEnvelopeCodec<BrowserPGliteState> = Object.freeze({
  format: 1,
  kind: "browser-project-pglite-infrastructure",
  maxBytes: 16_000,
  own: ownState,
});

/** This project's registry record: the service's own and the kind-change inspection's. */
export const browserPGliteRegistry = (
  projectRoot: string,
): BrowserPGliteStateStore<BrowserPGliteState> => new BrowserPGliteStateStore(projectRoot, CODEC);

function next(
  state: BrowserPGliteState,
  phase: BrowserPGliteState["phase"],
  incarnation = state.incarnation,
): BrowserPGliteState {
  return ownState({ ...state, generation: state.generation + 1, incarnation, phase });
}

/**
 * A just-terminated writer may still hold the store (KST_BROWSER_RUNTIME_DATABASE_LOCKED). Chrome ends a Worker inside a long
 * statement only 2 s after its terminate, and 4 s after it when its parent sits in `Atomics.wait` too
 * (measured on SQLite's Worker), and frees its
 * access handles asynchronously, possibly after its lock. So 26 attempts, at least 5 s: each is also a
 * fresh Worker's start, and the lock probe and the open each get their own.
 */
const HELD_STORE_ATTEMPTS = 26;
const HELD_STORE_RETRY_MS = 200;

async function whileStoreHeld<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof BrowserPGliteWriterError) || attempt === HELD_STORE_ATTEMPTS)
        throw error;
      await new Promise((resolve) => setTimeout(resolve, HELD_STORE_RETRY_MS));
    }
  }
}

export interface BrowserPGliteInfrastructureOptions {
  readonly project: ValidatedProjectRoot;
  readonly readinessTimeoutMs?: number;
}

/**
 * Browser-only owner for one signed OPFS store and its current Worker incarnation, serving's
 * (`browser-store-port.ts`); authoring verified its lease before each request.
 */
export class BrowserPGliteInfrastructure {
  readonly #project: ValidatedProjectRoot;
  readonly #store: BrowserPGliteStateStore<BrowserPGliteState>;
  readonly #socketPath: string;
  readonly #timeoutMs: number;

  constructor(options: BrowserPGliteInfrastructureOptions) {
    this.#project = options.project;
    this.#store = browserPGliteRegistry(options.project.root);
    this.#socketPath = join(options.project.socketsDirectory, "pglite.sock");
    this.#timeoutMs = options.readinessTimeoutMs ?? 30_000;
  }

  #serialized<T>(operation: () => Promise<T>): Promise<T> {
    const key = this.#store.path;
    const previous = TAILS.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    TAILS.set(key, tail);
    void tail.then(() => {
      if (TAILS.get(key) === tail) TAILS.delete(key);
    });
    return result;
  }

  async #initial(): Promise<BrowserPGliteState> {
    const projectId = parseProjectInstanceId(
      `local-app:${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
    );
    if (!projectId.ok) throw new TypeError("browser PGlite project id could not be minted");
    const state = ownState({
      revision: 1,
      generation: 1,
      projectRoot: ".",
      projectInstanceId: projectId.value,
      storeName: `opfs-ahp://.karst-pglite-${globalThis.crypto.randomUUID().replaceAll("-", "")}`,
      incarnation: 0,
      phase: { kind: "stopped" },
    });
    if ((await this.#store.createNew(state)).kind === "created") return state;
    const retained = await this.#store.read();
    if (retained === null) throw new TypeError("browser PGlite registry creation was not durable");
    return retained;
  }

  async #probeLock(state: BrowserPGliteState): Promise<void> {
    await whileStoreHeld(() =>
      probeBrowserPGliteStore({ storeName: state.storeName, timeoutMs: this.#timeoutMs }),
    );
  }

  async #stop(state: BrowserPGliteState): Promise<BrowserPGliteState> {
    if (state.phase.kind === "stopped") return state;
    const held = LIVE.get(this.#store.path);
    if (held !== undefined) {
      try {
        await held.server.close();
      } finally {
        held.remote.terminate();
        LIVE.delete(this.#store.path);
      }
    }
    // A service process crash may leave its Worker running in an old SDK client. Never clear the durable
    // incarnation until the lock proves that client was destroyed by the supervisor.
    await this.#probeLock(state);
    const stopped = next(state, { kind: "stopped" });
    await this.#store.replace(state, stopped);
    return stopped;
  }

  async #launch(state: BrowserPGliteState): Promise<BorrowedPgliteBindingV1> {
    const incarnation = state.incarnation + 1;
    const token = globalThis.crypto.randomUUID().replaceAll("-", "");
    const socketPath = relative(this.#project.root, this.#socketPath);
    const binding = ownPGliteWorkerBinding({
      revision: 1,
      projectInstanceId: state.projectInstanceId,
      incarnation: String(incarnation),
      token,
      manifestDigest: launchDigest(state, incarnation, token, socketPath),
    });
    const borrowed = ownBorrowedPgliteBinding({
      kind: "pglite-project",
      storeName: state.storeName,
      resourceManifestDigest: resourceDigest(state),
      socketPath,
      binding,
    });
    const launching = next(state, { kind: "launching", borrowed }, incarnation);
    await this.#store.replace(state, launching);
    let remote: BrowserPGliteRemote | undefined;
    let server: RunningPGliteWorkerServer | undefined;
    try {
      remote = await whileStoreHeld(() =>
        openBrowserPGliteRemote({
          storeName: state.storeName,
          workerIdentity: token,
          timeoutMs: this.#timeoutMs,
        }),
      );
      server = await startPGliteWorkerServer({
        dataDir: state.storeName,
        socketPath: this.#socketPath,
        binding,
        database: remote.database,
        publish: (onConnection) =>
          startPublishedBrowserChannel({
            channel: nodeDuplexChannel,
            socketPath: this.#socketPath,
            onConnection,
          }),
      });
      const probe = await connectBorrowedPGlite({ socketPath: this.#socketPath, binding });
      await probe.close();
      const ready = next(launching, { kind: "ready", borrowed });
      await this.#store.replace(launching, ready);
      LIVE.set(this.#store.path, Object.freeze({ borrowed, remote, server }));
      // A storage failure stops the Worker. Drop its binding so the next ensure() probes the lock
      // and reopens from the OPFS store.
      const liveServer = server;
      void remote.stopped.then(async () => {
        if (LIVE.get(this.#store.path)?.remote !== remote) return;
        LIVE.delete(this.#store.path);
        await liveServer.close().catch(() => undefined);
      });
      return borrowed;
    } catch (error) {
      try {
        await server?.close();
      } finally {
        remote?.terminate();
      }
      const stopped = next(launching, { kind: "stopped" });
      await this.#store.replace(launching, stopped);
      throw error;
    }
  }

  inspect() {
    return this.#serialized(async () => {
      const state = await this.#store.read();
      if (state === null) return Object.freeze({ status: "absent" as const });
      const base = { projectInstanceId: state.projectInstanceId };
      if (state.phase.kind === "stopped") {
        return Object.freeze({ status: "stopped" as const, ...base });
      }
      if (state.phase.kind === "launching") {
        return Object.freeze({
          status: "launching" as const,
          ...base,
          binding: state.phase.borrowed,
        });
      }
      const held = LIVE.get(this.#store.path);
      if (
        held === undefined ||
        !samePGliteWorkerBinding(held.borrowed.binding, state.phase.borrowed.binding)
      ) {
        return Object.freeze({ status: "unavailable" as const, ...base });
      }
      try {
        const probe = await connectBorrowedPGlite({
          socketPath: this.#socketPath,
          binding: held.borrowed.binding,
        });
        await probe.close();
        return Object.freeze({ status: "ready" as const, ...base, binding: held.borrowed });
      } catch {
        return Object.freeze({ status: "unavailable" as const, ...base });
      }
    });
  }

  ensure(): Promise<BorrowedPgliteBindingV1> {
    return this.#serialized(async () => {
      let state = (await this.#store.read()) ?? (await this.#initial());
      if (state.phase.kind === "ready") {
        const held = LIVE.get(this.#store.path);
        if (
          held !== undefined &&
          samePGliteWorkerBinding(held.borrowed.binding, state.phase.borrowed.binding)
        ) {
          const probe = await connectBorrowedPGlite({
            socketPath: this.#socketPath,
            binding: held.borrowed.binding,
          });
          await probe.close();
          return held.borrowed;
        }
      }
      state = await this.#stop(state);
      return this.#launch(state);
    });
  }

  binding(): Promise<BorrowedPgliteBindingV1> {
    return this.#serialized(async () => {
      const state = await this.#store.read();
      const held = LIVE.get(this.#store.path);
      if (
        state?.phase.kind !== "ready" ||
        held === undefined ||
        !samePGliteWorkerBinding(state.phase.borrowed.binding, held.borrowed.binding)
      ) {
        throw new TypeError("browser PGlite has no exact live worker binding");
      }
      return held.borrowed;
    });
  }

  validateRetainedBinding(value: BorrowedPgliteBindingV1): Promise<void> {
    return this.#serialized(async () => {
      const borrowed = ownBorrowedPgliteBinding(value);
      const state = await this.#store.read();
      const incarnation = Number(borrowed.binding.incarnation);
      if (
        state === null ||
        borrowed.storeName !== state.storeName ||
        borrowed.binding.projectInstanceId !== state.projectInstanceId ||
        borrowed.resourceManifestDigest !== resourceDigest(state) ||
        !Number.isSafeInteger(incarnation) ||
        incarnation < 1 ||
        incarnation > state.incarnation ||
        borrowed.binding.manifestDigest !==
          launchDigest(state, incarnation, borrowed.binding.token, borrowed.socketPath) ||
        ((state.phase.kind === "launching" || state.phase.kind === "ready") &&
          incarnation === state.incarnation &&
          canonicalDigest(borrowed) !== canonicalDigest(state.phase.borrowed))
      ) {
        throw new TypeError(
          "retained PGlite binding names another OPFS store or worker incarnation",
        );
      }
    });
  }

  stop(): Promise<void> {
    return this.#serialized(async () => {
      const state = await this.#store.read();
      if (state !== null) await this.#stop(state);
    });
  }
}
