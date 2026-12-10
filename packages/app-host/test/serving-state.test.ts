import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Signature } from "@karst/nf-effects";
import {
  FsArtifactStore,
  PinImageNotLiveError,
  PinSetFullError,
  ServingState,
  releaseImageIdOfArtifact,
  type VersionArtifact,
  type VersionMaterialization,
} from "@karst/app-host";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import { nativeModuleFields } from "./fixtures/native-module.js";
import { interpretedRecordOf, interpretedRoutesOf, nfArtifact } from "./fixtures/nf.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";

const sig = (name: string): Signature => ({ name, effects: [] });

function fixture(v: string, marker = v): VersionArtifact {
  return {
    v,
    tenantId: "tenant-a",
    emitterAbi: TEST_EMITTER_ABI,
    routes: [
      {
        path: "tasks:add",
        handler: { kind: "module", module: "tasks.js", export: "add", id: "tasks:add" },
        envelope: sig("tasks:add"),
      },
    ],
    ...nativeModuleFields("export function add() {}\n", ["add"], "tasks.js"),
    nfProto: new TextEncoder().encode(marker),
  };
}

async function prepared(artifact: VersionArtifact): Promise<VersionMaterialization> {
  return {
    artifact,
    releaseImageId: await releaseImageIdOfArtifact(artifact),
    materialize: async (): Promise<void> => {},
  };
}

async function stored(source: FsArtifactStore, v: string): Promise<VersionMaterialization> {
  return prepared(await source.get("tenant-a", v));
}

// ServingState still owns same-logical-version image swaps (KST_PIN_SET_FULL). Each
// image now comes from its own immutable durable store, never a repointed IMAGE.
async function replacementSource(artifact: VersionArtifact): Promise<FsArtifactStore> {
  const sourceRoot = await mkdtemp(join(root, "prepared-"));
  const source = new FsArtifactStore(sourceRoot);
  const image = await source.publish(artifact);
  // The executor reads its content-addressed linked files from the host root;
  // copying an absent immutable image never changes that root's IMAGE selection.
  await cp(
    join(sourceRoot, artifact.tenantId, artifact.v, "images", image),
    join(root, artifact.tenantId, artifact.v, "images", image),
    { recursive: true, force: false, errorOnExist: true },
  );
  return source;
}

async function mutatingMaterialization(
  artifact: VersionArtifact,
  replacement: VersionArtifact,
): Promise<VersionMaterialization> {
  const replacementImage = await releaseImageIdOfArtifact(replacement);
  const candidate = {
    artifact,
    releaseImageId: await releaseImageIdOfArtifact(artifact),
    materialize: async (): Promise<void> => {
      await Promise.resolve();
      Object.defineProperty(artifact, "nfProto", {
        value: replacement.nfProto,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      candidate.artifact = replacement;
      candidate.releaseImageId = replacementImage;
    },
  };
  return candidate;
}

let root: string;
let store: FsArtifactStore;
const openExecutors: ModuleExecutor[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-serving-"));
  store = new FsArtifactStore(root);
  await store.publish(fixture("v1"));
  await store.publish(fixture("v2"));
  await store.publish(fixture("v3"));
});

afterEach(async () => {
  await Promise.all(openExecutors.splice(0).map((executor) => executor.disposeAll()));
  await rm(root, { recursive: true, force: true });
});

const LINKED_NOW_MS = 1_700_000_123_456;
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;
const LINKED_SOURCE = `"use server";
let calls = 0;
export function first(label) {
  calls += 1;
  return { entry: "first", label, calls };
}
export function second() {
  calls += 1;
  return { entry: "second", calls };
}
export function requires() {
  calls += 1;
  return { entry: "requires", calls };
}
export function fail() { throw new Error("linked-dark-failure"); }
`;

async function linkedFixture(v: string, source = LINKED_SOURCE): Promise<VersionArtifact> {
  return nfArtifact({
    v,
    tenantId: "tenant-a",
    source,
  });
}

function linkedExecutor(): ModuleExecutor {
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-a",
    deadlineMs: 2_000,
  });
  openExecutors.push(executor);
  return executor;
}

function linkedMaterializer(executor: ModuleExecutor, source = store) {
  return async (v: string): Promise<VersionMaterialization> => {
    const candidate = await source.getImage("tenant-a", v);
    const selected = await admitSelectedArtifactForServing({
      artifact: candidate.artifact,
      authority: {
        releaseImageId: candidate.releaseImageId,
        runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
      },
    });
    return {
      ...candidate,
      selected,
      interpretedRoutes: interpretedRoutesOf(candidate.artifact),
      materialize: () =>
        executor.loadVersion(
          candidate.releaseImageId,
          candidate.artifact.serverModules,
          candidate.artifact.routes,
          candidate.artifact.serverPackages ?? [],
          candidate.artifact.v,
          interpretedRecordOf(candidate.artifact),
          selected,
        ),
    };
  };
}

type DarkPin = Awaited<ReturnType<ServingState["pin"]>> & {
  /** Invokes the fixture function `name`; its derived route path is `app/linked.tsx/name`. */
  invoke(name: string, args?: readonly unknown[]): Promise<unknown>;
};

async function withDarkPin<T>(
  serving: ServingState,
  executor: ModuleExecutor,
  run: (pin: DarkPin) => Promise<T>,
): Promise<T> {
  const pinned = serving.pin();
  try {
    const invoke = async (name: string, args: readonly unknown[] = []): Promise<unknown> => {
      const path = `app/linked.tsx/${name}`;
      const handler = pinned.artifact.routes.find((row) => row.path === path)?.handler;
      if (handler?.kind !== "nf") {
        throw new Error(`interpreted route is not in the pinned roster: ${path}`);
      }
      return executor.invoke(pinned.releaseImageId, handler.id, args, {
        event: {
          url: `http://karst.test/__dark/${encodeURIComponent(path)}`,
          method: "POST",
          headers: [],
        },
        requestId: `dark:${path}`,
        nowMs: LINKED_NOW_MS,
      });
    };
    return await run(Object.assign(pinned, { invoke }));
  } finally {
    pinned.release();
  }
}

describe("ServingState pin/swap/drain", () => {
  it("activate loads the artifact and pin() hands out the current version", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");
    const p = serving.pin();
    expect(p.v).toBe("v1");
    expect(p.artifact.v).toBe("v1");
    expect(new TextDecoder().decode(p.artifact.nfProto)).toContain("v1");
    expect(serving.inflight("v1")).toBe(1);
    p.release();
    expect(serving.inflight("v1")).toBe(0);
  });

  it("activate installs the exact candidate captured before materialization yields", async () => {
    const serving = new ServingState(store, "tenant-a");
    const accepted = fixture("v1", "accepted");
    const replacement = fixture("v1", "replacement");
    const acceptedImage = await releaseImageIdOfArtifact(accepted);

    await serving.activate("v1", async () => mutatingMaterialization(accepted, replacement));

    const pin = serving.pin();
    expect(pin.releaseImageId).toBe(acceptedImage);
    expect(await releaseImageIdOfArtifact(pin.artifact)).toBe(acceptedImage);
    expect(new TextDecoder().decode(pin.artifact.nfProto)).toBe("accepted");
    expect(new TextDecoder().decode(accepted.nfProto)).toBe("replacement");
    expect(pin.selected).toBeUndefined();
    pin.release();
  });

  it("materialize has no receiver authority and a receiver read installs nothing", async () => {
    const serving = new ServingState(store, "tenant-a");
    const accepted = fixture("v1", "accepted");
    const acceptedImage = await releaseImageIdOfArtifact(accepted);
    let halfMaterialized = false;
    const candidate = {
      artifact: accepted,
      releaseImageId: acceptedImage,
      async materialize(this: unknown): Promise<void> {
        const artifact = (this as VersionMaterialization).artifact;
        await Promise.resolve();
        halfMaterialized = artifact.nfProto.length >= 0;
      },
    };

    await expect(
      serving.activate("v1", async () => candidate as unknown as VersionMaterialization),
    ).rejects.toBeInstanceOf(TypeError);
    expect(halfMaterialized).toBe(false);
    expect(serving.currentArtifact()).toBeNull();
    expect(() => serving.pin()).toThrow(/no active version/);
  });

  it("pin and current artifact byte reads cannot mutate retained image bytes", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");
    const image = serving.currentReleaseImageId();
    const pin = serving.pin();
    expect(Object.isFrozen(pin.artifact)).toBe(true);
    expect(Object.isFrozen(pin.artifact.routes)).toBe(true);
    expect(Object.isFrozen(pin.artifact.routes[0])).toBe(true);
    const pinBytes = pin.artifact.nfProto;
    pinBytes.fill(0xff);
    const currentBytes = serving.currentArtifact()!.nfProto;
    currentBytes.fill(0);

    expect(pin.artifact.nfProto).not.toBe(pinBytes);
    expect(serving.currentArtifact()!.nfProto).not.toBe(currentBytes);
    expect(new TextDecoder().decode(pin.artifact.nfProto)).toBe("v1");
    expect(await releaseImageIdOfArtifact(pin.artifact)).toBe(image);
    expect(await releaseImageIdOfArtifact(serving.currentArtifact()!)).toBe(image);
    pin.release();
  });

  it("a pin's artifact routes are the image's module routes followed by its interpreted routes", async () => {
    const serving = new ServingState(store, "tenant-a");
    const image = fixture("v1");
    const interpreted = Object.freeze([
      Object.freeze({
        path: "dark",
        handler: Object.freeze({
          kind: "nf",
          partitionId: "nf",
          entryId: "dark",
          id: "nf:decl:dark@m",
        }),
        envelope: sig("dark"),
      }),
    ]) as unknown as VersionArtifact["routes"];
    await serving.activate("v1", async () =>
      Object.freeze({
        ...(await prepared(image)),
        interpretedRoutes: interpreted,
      }),
    );

    const pin = serving.pin();
    expect(pin.artifact.routes.map((route) => route.path)).toEqual(["tasks:add", "dark"]);
    expect(pin.artifact.routes[0]).toEqual(image.routes[0]);
    expect(pin.artifact.routes[1]).toEqual(interpreted[0]);
    expect(Object.isFrozen(pin.artifact.routes)).toBe(true);
    expect(serving.currentArtifact()!.routes.map((route) => route.path)).toEqual([
      "tasks:add",
      "dark",
    ]);
    pin.release();
  });

  it("refuses accessor and Proxy materialization records without running adapter code", async () => {
    const serving = new ServingState(store, "tenant-a");
    const accepted = fixture("v1", "accepted");
    const acceptedImage = await releaseImageIdOfArtifact(accepted);
    let adapterRuns = 0;
    const accessor = Object.defineProperties(
      {},
      {
        artifact: {
          enumerable: true,
          get: () => {
            adapterRuns += 1;
            return accepted;
          },
        },
        releaseImageId: { enumerable: true, value: acceptedImage },
        materialize: { enumerable: true, value: async (): Promise<void> => {} },
      },
    ) as VersionMaterialization;
    const proxied = new Proxy(await prepared(accepted), {
      get: (target, key, receiver) => {
        // Promise resolution necessarily probes `then` before ServingState
        // receives the value; ownership itself must not read adapter fields.
        if (key !== "then") adapterRuns += 1;
        return Reflect.get(target, key, receiver);
      },
      ownKeys: (target) => {
        adapterRuns += 1;
        return Reflect.ownKeys(target);
      },
    });
    const nestedProxy = new Proxy(accepted.routes, {
      get: (target, key, receiver) => {
        adapterRuns += 1;
        return Reflect.get(target, key, receiver);
      },
      getPrototypeOf: (target) => {
        adapterRuns += 1;
        return Reflect.getPrototypeOf(target);
      },
      ownKeys: (target) => {
        adapterRuns += 1;
        return Reflect.ownKeys(target);
      },
    });
    const nestedHostile = {
      artifact: { ...accepted, routes: nestedProxy },
      releaseImageId: acceptedImage,
      materialize: async (): Promise<void> => {},
    };

    for (const hostile of [accessor, proxied, nestedHostile]) {
      await expect(serving.activate("v1", async () => hostile)).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
        repair: {
          id: "republish-version",
          params: { version: "v1", reason: "activation-failed" },
        },
      });
    }
    expect(adapterRuns).toBe(0);
    expect(() => serving.pin()).toThrow(/no active version/);
  });

  it("a pin taken before activate(v2) resolves against v1 to completion; new pins get v2", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");

    const p1 = serving.pin(); // pinned on v1
    expect(p1.v).toBe("v1");

    await serving.activate("v2"); // swap while p1 in flight

    const p2 = serving.pin(); // new pin gets v2
    expect(p2.v).toBe("v2");
    expect(p2.artifact.v).toBe("v2");

    // p1 still resolves against v1 for its whole lifetime
    expect(p1.v).toBe("v1");
    expect(p1.artifact.v).toBe("v1");
    expect(serving.inflight("v1")).toBe(1);
    expect(serving.inflight("v2")).toBe(1);
  });

  it("same-v prepared activation keeps old pins and never repoints the prior durable image", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");
    const old = serving.pin();
    const replacement: VersionArtifact = fixture("v1", "replacement");
    await expect(store.publish(replacement)).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
    });
    const next = await replacementSource(replacement);
    await serving.activate("v1", () => stored(next, "v1"));
    const current = serving.pin();
    expect(current.releaseImageId).not.toBe(old.releaseImageId);
    expect(new TextDecoder().decode(current.artifact.nfProto)).toContain("replacement");
    expect(new TextDecoder().decode(old.artifact.nfProto)).not.toContain("replacement");
    expect((await store.getImage("tenant-a", "v1")).releaseImageId).toBe(old.releaseImageId);
    old.release();
    current.release();
  });

  it("width one admits an idle same-v replacement whose resulting live set is one", async () => {
    const serving = new ServingState(store, "tenant-a", { width: 1 });
    await serving.activate("v1");
    const priorImage = serving.currentReleaseImageId();
    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);

    await serving.activate("v1", () => stored(next, "v1"));
    expect(serving.currentReleaseImageId()).not.toBe(priorImage);
    expect(serving.liveSet()).toEqual({ current: "v1", draining: [], policy: [] });
  });

  it("width one admits replacing an idle current image with a different logical version", async () => {
    const serving = new ServingState(store, "tenant-a", { width: 1 });
    await serving.activate("v1");

    await serving.activate("v2");
    expect(serving.liveSet()).toEqual({ current: "v2", draining: [], policy: [] });
  });

  it("width two discounts an idle outgoing current while retaining one warmed image", async () => {
    const serving = new ServingState(store, "tenant-a", { width: 2 });
    await serving.activate("v1");
    await serving.warm("v2");

    await serving.activate("v3");
    expect(serving.liveSet()).toEqual({ current: "v3", draining: ["v2"], policy: [] });
  });

  it("awaits async retirement before reactivating the same logical version", async () => {
    const serving = new ServingState(store, "tenant-a");
    let finishDisposal!: () => void;
    const disposal = new Promise<void>((resolve) => {
      finishDisposal = resolve;
    });
    serving.onRetire((v) => (v === "v1" ? disposal : undefined));
    await serving.activate("v1");
    const old = serving.pin();
    await serving.activate("v2");
    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);
    old.release();

    const materialize = vi.fn(async (): Promise<void> => {});
    const candidate = await stored(next, "v1");
    const activating = serving.activate("v1", async () => ({ ...candidate, materialize }));
    await Promise.resolve();
    expect(materialize).not.toHaveBeenCalled();
    finishDisposal();
    await activating;
    expect(materialize).toHaveBeenCalledOnce();
  });

  it("disposeAll awaits a retirement already removed from the live image map", async () => {
    const serving = new ServingState(store, "tenant-a");
    let finishDisposal!: () => void;
    const disposal = new Promise<void>((resolve) => {
      finishDisposal = resolve;
    });
    serving.onRetire((v) => (v === "v1" ? disposal : undefined));
    await serving.activate("v1");
    const old = serving.pin();
    await serving.activate("v2");
    old.release();

    let closed = false;
    const closing = serving.disposeAll().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    finishDisposal();
    await closing;
    expect(closed).toBe(true);
  });

  it("onRetire(v1) fires only after the last v1 release", async () => {
    const serving = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    serving.onRetire((v) => {
      retired.push(v);
    });

    await serving.activate("v1");
    const a = serving.pin();
    const b = serving.pin();

    await serving.activate("v2"); // v1 begins draining, count 2
    expect(retired).toEqual([]);

    a.release();
    expect(retired).toEqual([]); // still one v1 pin in flight

    b.release();
    expect(retired).toEqual(["v1"]); // last v1 pin gone → retire
  });

  it("does not retire the current version even at zero pins", async () => {
    const serving = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    serving.onRetire((v) => {
      retired.push(v);
    });

    await serving.activate("v1");
    const p = serving.pin();
    p.release(); // v1 is current with zero pins — must NOT retire
    expect(retired).toEqual([]);
    expect(serving.inflight("v1")).toBe(0);
  });

  it("retires a version with zero pins at swap time synchronously during activate", async () => {
    const serving = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    serving.onRetire((v) => {
      retired.push(v);
    });

    await serving.activate("v1"); // v1 current, never pinned
    await serving.activate("v2"); // v1 swapped out at zero pins → retire synchronously
    expect(retired).toEqual(["v1"]);
  });

  it("re-entrant activate: v3 while v1 drains, v2 never pinned — retires v2 immediately, keeps v1 draining", async () => {
    const serving = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    serving.onRetire((v) => {
      retired.push(v);
    });

    await serving.activate("v1");
    const p1 = serving.pin(); // v1 count 1

    await serving.activate("v2"); // v1 draining (count 1); v2 current, never pinned
    expect(retired).toEqual([]);

    await serving.activate("v3"); // v2 swapped out at zero pins → retire now; v1 still draining
    expect(retired).toEqual(["v2"]);
    expect(serving.inflight("v1")).toBe(1); // v1 still draining
    expect(serving.inflight("v3")).toBe(0);

    p1.release(); // last v1 pin → retire v1
    expect(retired).toEqual(["v2", "v1"]);
  });

  it("activate awaits store.get before flipping the pointer — a failed load leaves the current version intact", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");
    const p = serving.pin();
    expect(p.v).toBe("v1");

    await expect(serving.activate("does-not-exist")).rejects.toMatchObject({
      code: "KST_VERSION_NOT_FOUND",
    });

    // pointer never flipped — new pins still resolve to the loaded v1
    const p2 = serving.pin();
    expect(p2.v).toBe("v1");
    expect(p2.artifact.v).toBe("v1");
  });

  it("release() is idempotent — a double release does not underflow or double-retire", async () => {
    const serving = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    serving.onRetire((v) => {
      retired.push(v);
    });

    await serving.activate("v1");
    const p = serving.pin();
    await serving.activate("v2"); // v1 draining, count 1

    p.release();
    p.release(); // no-op
    expect(retired).toEqual(["v1"]);
    expect(serving.inflight("v1")).toBe(0);
  });

  it("inflight() of an unknown/retired version is 0", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");
    expect(serving.inflight("nope")).toBe(0);
  });

  it("serializes concurrent activates — last CALLED wins even if its load would resolve first", async () => {
    const loads: string[] = [];
    let releaseV1!: () => void;
    const v1Gate = new Promise<void>((resolve) => {
      releaseV1 = resolve;
    });
    // Controllable fake store: v1's load hangs on a gate; v2's resolves instantly.
    const fake = {
      async getImage(_tenantId: string, v: string) {
        loads.push(v);
        if (v === "v1") await v1Gate;
        return prepared(fixture(v));
      },
    } as unknown as FsArtifactStore;

    const serving = new ServingState(fake, "tenant-a");
    const p1 = serving.activate("v1");
    const p2 = serving.activate("v2"); // called last — must end up current
    releaseV1();
    await Promise.all([p1, p2]);

    // Serialization: v2's load did not even start until v1's completed.
    expect(loads).toEqual(["v1", "v2"]);
    expect(serving.pin().v).toBe("v2"); // last-called version is current
  });

  it("a failed activate rejects its caller but does not poison the serial queue", async () => {
    const serving = new ServingState(store, "tenant-a");
    await serving.activate("v1");
    await expect(serving.activate("does-not-exist")).rejects.toMatchObject({
      code: "KST_VERSION_NOT_FOUND",
    });
    await serving.activate("v2"); // queue still alive after the rejection
    expect(serving.pin().v).toBe("v2");
  });

  it("tracks a throwing onRetire subscriber and refuses same-v reuse without an uncaught throw", async () => {
    const serving = new ServingState(store, "tenant-a");
    const after = vi.fn();
    serving.onRetire(() => {
      throw new Error("boom");
    });
    serving.onRetire(after);

    await serving.activate("v1");
    const p = serving.pin();
    await serving.activate("v2");

    expect(() => p.release()).not.toThrow();
    expect(after).toHaveBeenCalled();
    await expect(serving.activate("v1")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
  });

  it("rejects the activation transition when retirement disposal fails", async () => {
    const serving = new ServingState(store, "tenant-a");
    serving.onRetire(async () => {
      throw new Error("dispose failed");
    });
    const stops: unknown[] = [];
    serving.onStop((fault) => {
      stops.push(fault);
    });
    await serving.activate("v1");
    const prior = serving.currentReleaseImageId();

    await expect(serving.activate("v2")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: {
        id: "republish-version",
        params: { version: "v1", reason: "worker-crashed" },
      },
    });
    // Retirement runs after the pointer moved: it names v2, and neither version can be pinned.
    // The project-service host child reports this rejection as a refusal on that ground.
    expect(serving.currentReleaseImageId()).not.toBe(prior);
    expect(() => serving.pin()).toThrowError(
      expect.objectContaining({ code: "KST_SERVER_MODULE_UNAVAILABLE" }),
    );
    await expect(serving.activate("v3")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    // The owner is told once, when the state stops; later refusals are not new stops.
    expect(stops).toEqual([expect.objectContaining({ code: "KST_SERVER_MODULE_UNAVAILABLE" })]);
  });

  it("stops when a version pinned at the switch fails its later retirement", async () => {
    const serving = new ServingState(store, "tenant-a");
    serving.onRetire(async () => {
      throw new Error("dispose failed");
    });
    const stops: unknown[] = [];
    serving.onStop((fault) => {
      stops.push(fault);
    });
    await serving.activate("v1");
    const draining = serving.pin();

    // v1 is still pinned, so this activation has nothing to retire and succeeds.
    await serving.activate("v2");
    expect(stops).toEqual([]);
    serving.pin().release();

    // The last v1 pin has no channel to report the failed disposal on; the stop listener does.
    draining.release();
    await vi.waitFor(() => {
      expect(stops).toHaveLength(1);
    });
    expect(stops[0]).toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { id: "republish-version", params: { version: "v1" } },
    });
    expect(() => serving.pin()).toThrowError(
      expect.objectContaining({ code: "KST_SERVER_MODULE_UNAVAILABLE" }),
    );
  });

  it("supports multiple onRetire subscribers", async () => {
    const serving = new ServingState(store, "tenant-a");
    const a = vi.fn();
    const b = vi.fn();
    serving.onRetire(a);
    serving.onRetire(b);
    await serving.activate("v1");
    await serving.activate("v2"); // v1 retires (zero pins)
    expect(a).toHaveBeenCalledWith("v1", expect.stringMatching(/^b3:/));
    expect(b).toHaveBeenCalledWith("v1", expect.stringMatching(/^b3:/));
  });
});

describe("ServingState NF dark lifecycle", () => {
  it("NF: one pinned instance serves fixed entries with shared state", async () => {
    const executor = linkedExecutor();
    const serving = new ServingState(store, "tenant-a");
    serving.onRetire((_v, image) => executor.disposeVersion(image));
    await store.publish(await linkedFixture("linked-v1"));
    await serving.activate("linked-v1", linkedMaterializer(executor));

    const invoke = vi.spyOn(executor, "invoke");
    try {
      await withDarkPin(serving, executor, async (pin) => {
        await expect(pin.invoke("first", ["one"])).resolves.toEqual({
          entry: "first",
          label: "one",
          calls: 1,
        });
        await expect(pin.invoke("second")).resolves.toEqual({
          entry: "second",
          calls: 2,
        });
        await expect(pin.invoke("requires")).resolves.toEqual({
          entry: "requires",
          calls: 3,
        });
        await expect(pin.invoke("not-published")).rejects.toThrow(/pinned roster/);
        // A linked throw surfaces as is; it never falls back to the per-function executor.
        await expect(pin.invoke("fail")).rejects.toThrow(/linked-dark-failure/);

        const requires = pin.artifact.routes.find(
          (row) => row.path === "app/linked.tsx/requires",
        )!.handler;
        if (requires.kind !== "nf") throw new Error("requires is not an interpreted route");
        const requiresId = requires.id;
        expect(invoke.mock.calls.filter((call) => call[1] === requiresId)).toHaveLength(1);
      });
    } finally {
      invoke.mockRestore();
    }
  });

  it("NF: a failed candidate leaves the current pinned image untouched", async () => {
    const executor = linkedExecutor();
    const serving = new ServingState(store, "tenant-a");
    serving.onRetire((_v, image) => executor.disposeVersion(image));
    await store.publish(await linkedFixture("linked-current"));
    await serving.activate("linked-current", linkedMaterializer(executor));
    const currentImage = serving.currentReleaseImageId();
    await withDarkPin(serving, executor, async (pin) => {
      await expect(pin.invoke("first", ["before-failure"])).resolves.toMatchObject({ calls: 1 });
    });

    await store.publish(
      await linkedFixture(
        "linked-bad",
        LINKED_SOURCE.replace(
          "let calls = 0;",
          'let calls = JSON.parse("linked-activation-failure");',
        ),
      ),
    );

    await expect(
      serving.activate("linked-bad", linkedMaterializer(executor)),
    ).rejects.toMatchObject({
      // A throw from module initialization is the author's (BUGS #1407).
      code: "KST_SERVER_MODULE_INIT_FAILED",
      fault: "user",
      message: expect.stringMatching(/not valid JSON/),
    });
    expect(serving.currentReleaseImageId()).toBe(currentImage);
    await withDarkPin(serving, executor, async (pin) => {
      expect(pin.v).toBe("linked-current");
      await expect(pin.invoke("second")).resolves.toEqual({ entry: "second", calls: 2 });
    });
  });

  it("NF: a publication failing after its in-place preparation discards it and keeps A serving", async () => {
    const executor = linkedExecutor();
    const serving = new ServingState(store, "tenant-a");
    serving.onRetire((_v, image) => executor.disposeVersion(image));
    await store.publish(await linkedFixture("linked-in-place-a"));
    await store.publish(
      await linkedFixture(
        "linked-in-place-b",
        LINKED_SOURCE.replace('entry: "second"', 'entry: "second-b"'),
      ),
    );
    // As the host's materialization: prepare the execution, run the fallible serving caches,
    // publish last, and discard an unpublished preparation on any failure.
    const materializer =
      (failAfterPrepare: boolean) =>
      async (v: string, predecessor?: string): Promise<VersionMaterialization> => {
        const candidate = await store.getImage("tenant-a", v);
        const selected = await admitSelectedArtifactForServing({
          artifact: candidate.artifact,
          authority: {
            releaseImageId: candidate.releaseImageId,
            runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
          },
        });
        return {
          ...candidate,
          selected,
          interpretedRoutes: interpretedRoutesOf(candidate.artifact),
          materialize: async () => {
            const prepared = await executor.prepareVersion(
              candidate.releaseImageId,
              candidate.artifact.serverModules,
              candidate.artifact.routes,
              candidate.artifact.serverPackages ?? [],
              candidate.artifact.v,
              interpretedRecordOf(candidate.artifact),
              selected,
              predecessor,
            );
            try {
              if (failAfterPrepare) throw new Error("a serving cache refused after preparation");
              await prepared.publish();
            } catch (error) {
              await prepared.discard();
              await executor.disposeVersion(candidate.releaseImageId);
              throw error;
            }
          },
        };
      };
    await serving.activate("linked-in-place-a", materializer(false));
    const imageA = serving.currentReleaseImageId();
    await withDarkPin(serving, executor, async (pin) => {
      await expect(pin.invoke("second")).resolves.toEqual({ entry: "second", calls: 1 });
    });
    await expect(serving.activate("linked-in-place-b", materializer(true))).rejects.toThrow(
      /after preparation/,
    );
    expect(serving.currentReleaseImageId()).toBe(imageA);
    await withDarkPin(serving, executor, async (pin) => {
      await expect(pin.invoke("second")).resolves.toEqual({ entry: "second", calls: 2 });
    });
    // The discarded preparation left nothing pending: the next publication updates in place.
    await serving.activate("linked-in-place-b", materializer(false));
    const imageB = serving.currentReleaseImageId()!;
    expect(imageB).not.toBe(imageA);
    expect(executor.dispositionFor(imageB)).toMatchObject({ kind: "updated" });
    await withDarkPin(serving, executor, async (pin) => {
      await expect(pin.invoke("second")).resolves.toEqual({ entry: "second-b", calls: 3 });
    });
  });

  it("NF: same-version different-image swap keeps old pins on old state", async () => {
    const executor = linkedExecutor();
    const serving = new ServingState(store, "tenant-a");
    serving.onRetire((_v, image) => executor.disposeVersion(image));
    await store.publish(await linkedFixture("linked-same"));
    await serving.activate("linked-same", linkedMaterializer(executor));

    await withDarkPin(serving, executor, async (oldPin) => {
      await expect(oldPin.invoke("first", ["old-before"])).resolves.toMatchObject({
        entry: "first",
        calls: 1,
      });
      const oldImage = oldPin.releaseImageId;
      const replacement = await linkedFixture(
        "linked-same",
        LINKED_SOURCE.replace('entry: "first"', 'entry: "replacement-first"'),
      );
      const next = await replacementSource(replacement);
      await serving.activate("linked-same", linkedMaterializer(executor, next));

      expect(serving.currentReleaseImageId()).not.toBe(oldImage);
      expect(serving.liveSet()).toEqual({
        current: "linked-same",
        draining: ["linked-same"],
        policy: [],
      });
      await expect(oldPin.invoke("second")).resolves.toEqual({
        entry: "second",
        calls: 2,
      });
      await withDarkPin(serving, executor, async (newPin) => {
        expect(newPin.releaseImageId).not.toBe(oldImage);
        await expect(newPin.invoke("first", ["new"])).resolves.toEqual({
          entry: "replacement-first",
          label: "new",
          calls: 1,
        });
      });
    });
    expect(serving.liveSet()).toEqual({ current: "linked-same", draining: [], policy: [] });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The live-pin set. ServingState generalizes:
// warm slots + policy holds join the map; retire adds "no policy hold" to its
// condition (disposal wiring untouched — pinning never strengthens module-
// state lifetime); width W bounds every newly materialized image and never
// silently evicts a version carrying traffic.
// ─────────────────────────────────────────────────────────────────────────────

describe("ServingState live-pin set", () => {
  it("warm(v) loads a slot without flipping current — pin() still serves current", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    await s.warm("v2");

    const p = s.pin();
    expect(p.v).toBe("v1");
    p.release();
    expect(s.isLive("v2")).toBe(true);
    expect(s.liveSet()).toEqual({ current: "v1", draining: ["v2"], policy: [] });
  });

  it("warm installs the exact candidate captured before materialization yields", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const accepted = fixture("v2", "accepted");
    const replacement = fixture("v2", "replacement");
    const acceptedImage = await releaseImageIdOfArtifact(accepted);

    await s.warm("v2", async () => mutatingMaterialization(accepted, replacement));
    s.setPolicyHolds(["v2"]);

    const pin = s.pinTo("v2");
    expect(pin.releaseImageId).toBe(acceptedImage);
    expect(await releaseImageIdOfArtifact(pin.artifact)).toBe(acceptedImage);
    expect(new TextDecoder().decode(pin.artifact.nfProto)).toBe("accepted");
    expect(new TextDecoder().decode(accepted.nfProto)).toBe("replacement");
    expect(pin.selected).toBeUndefined();
    pin.release();
  });

  it("pinTo(v) holds a warmed member for the request's lifetime", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    await s.warm("v2");
    s.setPolicyHolds(["v2"]);

    const p = s.pinTo("v2");
    expect(p.v).toBe("v2");
    expect(p.artifact.v).toBe("v2");
    expect(s.inflight("v2")).toBe(1);
    p.release();
    expect(s.inflight("v2")).toBe(0);
  });

  it("keeps a warmed same-v replacement invisible until the policy commit", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v2");
    await s.warm("v1");
    s.setPolicyHolds(["v1"]);
    const before = s.pinTo("v1");
    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);

    await s.warm("v1", () => stored(next, "v1"));
    const during = s.pinTo("v1");
    expect(during.releaseImageId).toBe(before.releaseImageId);
    during.release();
    before.release();

    s.setPolicyHolds(["v1"]);
    const after = s.pinTo("v1");
    expect(after.releaseImageId).not.toBe(during.releaseImageId);
    expect(new TextDecoder().decode(after.artifact.nfProto)).toContain("replacement");
    after.release();
  });

  it("retains a policy-held same-v image when a transient replacement retires", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    s.setPolicyHolds(["v1"]);
    const held = s.pinTo("v1");
    const heldImage = held.releaseImageId;
    held.release();

    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);
    await s.activate("v1", () => stored(next, "v1"));
    expect(s.currentReleaseImageId()).not.toBe(heldImage);
    const during = s.pinTo("v1");
    expect(during.releaseImageId).toBe(heldImage);
    during.release();

    await s.activate("v2");
    const restored = s.pinTo("v1");
    expect(restored.releaseImageId).toBe(heldImage);
    expect(s.releaseImageIdFor("v1")).toBe(heldImage);
    restored.release();
  });

  it("remaps a logical version to its current same-v image when a prior policy image retires", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    s.setPolicyHolds(["v1"]);
    const held = s.pinTo("v1");
    const heldImage = held.releaseImageId;
    held.release();

    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);
    const replacementImage = await next.imageOf("tenant-a", "v1");
    await s.activate("v1", () => stored(next, "v1"));
    expect(s.currentReleaseImageId()).toBe(replacementImage);
    expect(s.releaseImageIdFor("v1")).toBe(heldImage);

    s.setPolicyHolds([]);

    expect(s.releaseImageIdFor("v1")).toBe(replacementImage);
    const remapped = s.pinTo("v1");
    expect(remapped.releaseImageId).toBe(replacementImage);
    remapped.release();
  });

  it("pinTo(v) on a NON-member throws — policy-before-traffic", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    expect(() => s.pinTo("v2")).toThrow(/live-pin set/);
  });

  it("setPolicyHolds with an unwarmed member throws and leaves prior holds intact (all-or-nothing)", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    await s.warm("v2");
    s.setPolicyHolds(["v2"]);
    expect(() => s.setPolicyHolds(["v2", "v3"])).toThrow(/warm/);
    expect(s.liveSet().policy).toEqual(["v2"]);
  });

  it("warm(v) is width-bounded: a slot past W refuses coded (KST_PIN_SET_FULL) — memory is priced by W", async () => {
    await store.publish(fixture("v4"));
    const s = new ServingState(store, "tenant-a", { width: 3 });
    await s.activate("v1");
    await s.warm("v2");
    await s.warm("v3"); // {v1,v2,v3} = W — admitted
    let err: unknown;
    try {
      await s.warm("v4"); // 4th slot > W
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PinSetFullError);
    expect((err as PinSetFullError).code).toBe("KST_PIN_SET_FULL");
    expect((err as PinSetFullError).fault).toBe("system");
    expect((err as PinSetFullError).name).toBe("PinSetFullError");
    expect(s.isLive("v4")).toBe(false);
  });

  it("activation discounts an idle outgoing current while a prior image drains", async () => {
    const s = new ServingState(store, "tenant-a", { width: 2 });
    await s.activate("v1");
    const p1 = s.pin();
    await s.activate("v2");
    await s.activate("v3");
    expect(s.liveSet()).toEqual({ current: "v3", draining: ["v1"], policy: [] });
    p1.release();
  });

  it("setPolicyHolds sweeps idle unheld slots — idle teardown, no unbounded orphans", async () => {
    const s = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    s.onRetire((v) => {
      retired.push(v);
    });
    await s.activate("v1");
    await s.warm("v2");
    await s.warm("v3");
    s.setPolicyHolds(["v2"]); // v3 is idle + unheld → retires in the same act
    expect(retired).toEqual(["v3"]);
    expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });
  });

  it("a policy hold keeps an idle non-current version alive; releasing the hold retires it", async () => {
    const s = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    s.onRetire((v) => {
      retired.push(v);
    });

    await s.activate("v1");
    await s.warm("v2");
    s.setPolicyHolds(["v2"]);
    expect(retired).toEqual([]);
    expect(s.liveSet().policy).toEqual(["v2"]);

    s.setPolicyHolds([]); // hold released → retires synchronously (disposal fires)
    expect(retired).toEqual(["v2"]);
    expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: [] });
  });

  it("a held version that is ALSO draining retires only when hold AND pins are both gone", async () => {
    const s = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    s.onRetire((v) => {
      retired.push(v);
    });

    await s.activate("v1");
    const p = s.pin();
    await s.activate("v2");
    s.setPolicyHolds(["v1"]);

    p.release();
    expect(retired).toEqual([]);
    s.setPolicyHolds([]);
    expect(retired).toEqual(["v1"]);
  });

  it("activation refuses before materializing a new image past the live width", async () => {
    await store.publish(fixture("v4"));
    const s = new ServingState(store, "tenant-a", { width: 3 });
    await s.activate("v1");
    await s.warm("v2");
    await s.warm("v3");
    s.setPolicyHolds(["v1", "v2", "v3"]); // held set {v1,v2,v3} = W
    const materialize = vi.fn(async (): Promise<void> => {});
    const candidate = await prepared(await store.get("tenant-a", "v4"));

    await expect(
      s.activate("v4", async () => ({ ...candidate, materialize })),
    ).rejects.toBeInstanceOf(PinSetFullError);
    expect(materialize).not.toHaveBeenCalled();
    expect(s.liveSet().current).toBe("v1");
  });

  it("warm(v) of an already-live version is a no-op; default width is 4", async () => {
    await store.publish(fixture("v4"));
    await store.publish(fixture("v5"));
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    await s.warm("v1"); // no-op — never width-refused for a live version
    await s.warm("v2");
    await s.warm("v3");
    await s.warm("v4"); // {v1..v4} = 4 = default W — admitted
    s.setPolicyHolds(["v2", "v3", "v4"]);
    await expect(s.warm("v5")).rejects.toBeInstanceOf(PinSetFullError);
  });

  it("a live image whose instance was retired under it materializes again at its activation, warm and policy, and keeps its slot and pins", async () => {
    const gone = new Set<string>();
    const s = new ServingState(store, "tenant-a", { retired: (image) => gone.has(image) });
    const materialized: string[] = [];
    let failing = false;
    const boom = new Error("boom");
    const counted = async (v: string): Promise<VersionMaterialization> => {
      const candidate = await stored(store, v);
      return {
        ...candidate,
        materialize: async (): Promise<void> => {
          if (failing) throw boom;
          materialized.push(v);
          gone.delete(candidate.releaseImageId);
        },
      };
    };
    const imageOf = async (v: string) => (await stored(store, v)).releaseImageId;
    await s.activate("v1", counted);
    const pin = s.pin();
    await s.activate("v2", counted);
    await s.warm("v3", counted);
    expect(materialized).toEqual(["v1", "v2", "v3"]);
    // Live and not retired: none materializes again.
    await s.warm("v3", counted);
    await s.applyPolicy(["v3"], counted);
    expect(materialized).toEqual(["v1", "v2", "v3"]);

    // Activation: the pinned image materializes again before it serves, and its pin stays.
    gone.add(await imageOf("v1"));
    await s.activate("v1", counted);
    expect(materialized).toEqual(["v1", "v2", "v3", "v1"]);
    expect(s.pin().releaseImageId).toBe(pin.releaseImageId);
    expect(s.inflight("v1")).toBe(2);

    // Warm and policy.
    gone.add(await imageOf("v3"));
    await s.warm("v3", counted);
    gone.add(await imageOf("v3"));
    await s.applyPolicy(["v3"], counted);
    expect(materialized).toEqual(["v1", "v2", "v3", "v1", "v3", "v3"]);
    expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v3"] });

    // One that fails again refuses its act and stays live, to be tried again.
    gone.add(await imageOf("v3"));
    failing = true;
    await expect(s.activate("v3", counted)).rejects.toBe(boom);
    await expect(s.warm("v3", counted)).rejects.toBe(boom);
    await expect(s.applyPolicy(["v3"], counted)).rejects.toBe(boom);
    expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v3"] });
    failing = false;
    await s.activate("v3", counted);
    expect(materialized).toHaveLength(7);
    expect(s.liveSet().current).toBe("v3");
  });

  it("checkPolicyWidth pre-checks without touching state (the transactional apply fence)", async () => {
    const s = new ServingState(store, "tenant-a", { width: 2 });
    await s.activate("v1");
    expect(() => s.checkPolicyWidth(["v2"])).not.toThrow(); // {v1,v2} = 2 fits
    expect(() => s.checkPolicyWidth(["v2", "v3"])).toThrow(PinSetFullError); // 3 > 2
    expect(s.isLive("v2")).toBe(false); // nothing materialized
  });

  it("the width knob rejects non-positive-integer values (NaN would disable enforcement)", () => {
    for (const width of [Number.NaN, 0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => new ServingState(store, "tenant-a", { width })).toThrow(/width/);
    }
  });
});

describe("ServingState.pinImage — exact-image pin", () => {
  it("holds the current image by its exact ReleaseImageId", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const image = s.currentReleaseImageId()!;
    const pin = s.pinImage(image);
    expect(pin.v).toBe("v1");
    expect(pin.releaseImageId).toBe(image);
    expect(s.inflight("v1")).toBe(1);
    pin.release();
    expect(s.inflight("v1")).toBe(0);
  });

  it("refuses a foreign image with a typed, coded-mappable refusal (not-live)", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const foreignImage = await releaseImageIdOfArtifact(fixture("v9", "never-published"));
    let err: unknown;
    try {
      s.pinImage(foreignImage);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PinImageNotLiveError);
    expect((err as PinImageNotLiveError).reason).toBe("not-live");
    expect((err as PinImageNotLiveError).releaseImageId).toBe(foreignImage);
  });

  it("refuses a once-live image after it has drained and retired (not-live)", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const originalImage = s.currentReleaseImageId()!;
    const pin = s.pinImage(originalImage);
    pin.release(); // idle, but still current — not yet retired
    await s.activate("v2"); // v1 is no longer current and idle — retires synchronously
    expect(s.isLive("v1")).toBe(false);
    let err: unknown;
    try {
      s.pinImage(originalImage);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PinImageNotLiveError);
    expect((err as PinImageNotLiveError).reason).toBe("not-live");
  });

  it("refuses a staged same-v replacement invisible before its policy commit — matches pinTo(v)'s blindness", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    s.setPolicyHolds(["v1"]);
    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);
    const replacementImage = await next.imageOf("tenant-a", "v1");

    await s.warm("v1", () => stored(next, "v1")); // staged: v1 already has a committed image
    expect(s.releaseImageIdFor("v1")).not.toBe(replacementImage); // still the old, committed image

    let err: unknown;
    try {
      s.pinImage(replacementImage);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PinImageNotLiveError);
    expect((err as PinImageNotLiveError).reason).toBe("staged-invisible");

    // After the policy commit, the exact same image becomes pinnable — same moment pinTo(v) sees it.
    s.setPolicyHolds(["v1"]);
    expect(s.releaseImageIdFor("v1")).toBe(replacementImage);
    const pin = s.pinImage(replacementImage);
    expect(pin.releaseImageId).toBe(replacementImage);
    pin.release();
  });

  it("keeps holding the exact image a lease started against after a same-v republish moves the logical pointer", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const originalImage = s.currentReleaseImageId()!;
    const lease = s.pinImage(originalImage);

    const replacement: VersionArtifact = fixture("v1", "replacement");
    const next = await replacementSource(replacement);
    await s.activate("v1", () => stored(next, "v1"));

    expect(s.currentReleaseImageId()).not.toBe(originalImage);
    // The exact-image lease still resolves against the original bytes, unaffected by the swap.
    expect(lease.releaseImageId).toBe(originalImage);
    expect(new TextDecoder().decode(lease.artifact.nfProto)).toBe("v1");
    // A fresh pinImage against the same original (now draining) image still succeeds.
    const second = s.pinImage(originalImage);
    expect(second.releaseImageId).toBe(originalImage);
    second.release();
    lease.release();
  });

  it("does not require a policy hold — a draining, unheld image is still pinnable by exact id", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const originalImage = s.currentReleaseImageId()!;
    const held = s.pinImage(originalImage); // keeps v1 draining across the swap below
    await s.activate("v2");
    expect(s.liveSet()).toEqual({ current: "v2", draining: ["v1"], policy: [] });

    const during = s.pinImage(originalImage);
    expect(during.releaseImageId).toBe(originalImage);
    during.release();
    held.release();
  });

  it("never materializes on demand, so an already-live member is pinnable at a full-width set", async () => {
    await store.publish(fixture("v4"));
    const s = new ServingState(store, "tenant-a", { width: 3 });
    await s.activate("v1");
    await s.warm("v2");
    await s.warm("v3"); // {v1,v2,v3} = W — admitted
    const image1 = s.currentReleaseImageId()!;
    const pin = s.pinImage(image1);
    expect(pin.releaseImageId).toBe(image1);
    pin.release();
  });

  it("release is idempotent, as for pin()/pinTo()", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    const pin = s.pinImage(s.currentReleaseImageId()!);
    expect(s.inflight("v1")).toBe(1);
    pin.release();
    pin.release();
    expect(s.inflight("v1")).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ServingState's serial queue is THE serialization
// boundary. `applyPolicy` is the one transactional door (width pre-check on
// the RESULTING set → materialize missing members inside the queue → commit
// holds + idle sweep); the host passes a materializer so exactly ONE
// admitted artifact read backs the installed instance.
// ─────────────────────────────────────────────────────────────────────────────

describe("ServingState.applyPolicy — the transactional door", () => {
  it("replaces a policy at FULL width in one act (was impossible: warm gated on raw slot count)", async () => {
    const s = new ServingState(store, "tenant-a", { width: 2 });
    const retired: string[] = [];
    s.onRetire((v) => {
      retired.push(v);
    });
    await s.activate("v1");
    await s.applyPolicy(["v2"]);
    expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v2"] });

    await s.applyPolicy(["v3"]); // resulting {v1,v3} fits W=2 — must succeed
    expect(s.liveSet()).toEqual({ current: "v1", draining: [], policy: ["v3"] });
    expect(retired).toEqual(["v2"]); // outgoing hold retired at commit
  });

  it("commits the exact policy candidate captured before materialization yields", async () => {
    const s = new ServingState(store, "tenant-a");
    const accepted = fixture("v2", "accepted");
    const replacement = fixture("v2", "replacement");
    const acceptedImage = await releaseImageIdOfArtifact(accepted);

    await s.applyPolicy(["v2"], async () => mutatingMaterialization(accepted, replacement));

    const pin = s.pinTo("v2");
    expect(pin.releaseImageId).toBe(acceptedImage);
    expect(await releaseImageIdOfArtifact(pin.artifact)).toBe(acceptedImage);
    expect(new TextDecoder().decode(pin.artifact.nfProto)).toBe("accepted");
    expect(new TextDecoder().decode(accepted.nfProto)).toBe("replacement");
    expect(pin.selected).toBeUndefined();
    pin.release();
  });

  it("rolls back FRESH staged members on a later failure; committed holds are never touched", async () => {
    const s = new ServingState(store, "tenant-a");
    const retired: string[] = [];
    s.onRetire((v) => {
      retired.push(v);
    });
    await s.activate("v1");
    await s.applyPolicy(["v2"]);

    const boom = new Error("materialize failed");
    const failing = async (v: string): Promise<VersionMaterialization> => {
      const candidate = await prepared(fixture(v));
      return v === "v3"
        ? candidate
        : {
            ...candidate,
            materialize: async () => {
              throw boom;
            },
          };
    };
    await expect(s.applyPolicy(["v3", "vGhost"], failing)).rejects.toBe(boom);
    // v3 was freshly staged this apply → rolled back + disposed; holds untouched.
    expect(retired).toContain("v3");
    expect(s.isLive("v3")).toBe(false);
    expect(s.liveSet().policy).toEqual(["v2"]);
  });

  it("overlapping applies serialize — a fast second apply cannot be erased by a slow first", async () => {
    const s = new ServingState(store, "tenant-a");
    await s.activate("v1");
    let releaseA!: () => void;
    const gate = new Promise<void>((r) => (releaseA = r));
    const slow = async (v: string) => {
      await gate;
      return stored(store, v);
    };
    const a = s.applyPolicy(["v2"], slow); // stalls inside the queue
    const b = s.applyPolicy(["v3"]); // queued BEHIND a — call order wins
    releaseA();
    await Promise.all([a, b]);
    expect(s.liveSet().policy).toEqual(["v3"]); // last-called policy stands
    expect(s.isLive("v2")).toBe(false); // a's hold replaced + swept by b's commit
  });

  it("width refusal happens before candidate materialization — nothing installs or leaks", async () => {
    const s = new ServingState(store, "tenant-a", { width: 1 });
    await s.activate("v1");
    const materialize = vi.fn(async (): Promise<void> => {});
    const counting = async (v: string) => {
      const candidate = await stored(store, v);
      return { ...candidate, materialize };
    };
    await expect(s.applyPolicy(["v2", "v3"], counting)).rejects.toBeInstanceOf(PinSetFullError);
    expect(materialize).not.toHaveBeenCalled();
    await expect(s.warm("v2", counting)).rejects.toBeInstanceOf(PinSetFullError);
    expect(materialize).not.toHaveBeenCalled();
  });

  it("a sweep-retired version re-activates through a FRESH materialization (no residue-less resurrection)", async () => {
    const s = new ServingState(store, "tenant-a");
    let materialized: string[] = [];
    const counting = async (v: string) => {
      materialized.push(v);
      return stored(store, v);
    };
    await s.activate("v1", counting);
    await s.applyPolicy(["v2"], counting);
    expect(materialized).toEqual(["v1", "v2"]);

    // Kick off a re-activation of v2 and SYNCHRONOUSLY sweep it away first —
    // the reuse decision must happen INSIDE the queue, after the sweep.
    const act = s.activate("v2", counting);
    s.setPolicyHolds([]); // sync sweep retires idle v2 before the queued activate runs
    await act;
    expect(materialized).toEqual(["v1", "v2", "v2"]); // fresh install, not a hollow slot
    expect(s.pin().v).toBe("v2");
  });
});
