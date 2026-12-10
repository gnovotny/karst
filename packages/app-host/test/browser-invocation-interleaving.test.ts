/**
 * Overlapping requests on the real ModuleExecutor worker in `explicit-browser` mode. Each request
 * records `currentUser()` at every point of loops, `for await`, `switch`, promise chains and
 * combinators, closures another request stored, exceptions and `finally` across `await`, recursion
 * and timers; every record must be its own user. The same module also runs on Node emission
 * (AsyncLocalStorage) as the native reference. `KARST_INTERLEAVING_ROUNDS` raises the rounds per
 * scenario for a stress run.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { ModuleExecutor } from "../src/module-executor.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";

const SOURCE = `"use server";
import { currentUser } from "karst/auth";
import { getRequestEvent } from "@solidjs/web";

// Server-operation admission admits capability reads only inside a server function's body, so
// each one defines its own reader; helpers and classes receive it.
type Reader = () => string;
// Server function bodies read the request directly, so a lost request shows as "<none>".
// ms < 0 yields one microtask turn; otherwise a timer.
function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (ms < 0) {
      queueMicrotask(() => resolve());
      return;
    }
    setTimeout(() => resolve(), ms);
  });
}
async function later(ms: number, me: Reader): Promise<string> {
  await sleep(ms);
  return me();
}

// Server-operation admission keeps capability reads out of class bodies; members reach them
// through top-level helpers.
class Holder {
  ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  async method(me: Reader): Promise<string> {
    await sleep(this.ms);
    const first = await later(-1, me);
    await sleep(this.ms);
    return first + ":" + (await later(-1, me));
  }
  static async make(ms: number, me: Reader): Promise<string> {
    await sleep(ms);
    return later(ms, me);
  }
}

let stored: (() => string) | undefined;
const shared: Array<() => Promise<string>> = [];

export async function loops(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const seen: string[] = [];
  for (let i = 0; i < d.length; i++) {
    seen.push((currentUser()?.id ?? "<none>"));
    await sleep(d[i]!);
    seen.push((currentUser()?.id ?? "<none>"));
  }
  let j = 0;
  while (j < d.length) {
    await sleep(d[j++]!);
    seen.push((currentUser()?.id ?? "<none>"));
  }
  for (const ms of d) {
    await sleep(ms);
    seen.push((currentUser()?.id ?? "<none>"));
  }
  for (const ms of d) {
    for (const again of d) {
      await sleep(again);
      seen.push((currentUser()?.id ?? "<none>"));
      if (again === ms) break;
    }
    if (ms > 100) continue;
    seen.push((currentUser()?.id ?? "<none>"));
  }
  for (let i = 0; i < d.length && (await later(d[i]!, me)) !== ""; i++) seen.push((currentUser()?.id ?? "<none>"));
  seen.push((currentUser()?.id ?? "<none>"));
  return seen;
}

export async function forAwaitLoops(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const ticks = (): AsyncIterable<string> => ({
    [Symbol.asyncIterator]: () => {
      let index = 0;
      return {
        next: async (): Promise<IteratorResult<string>> => {
          if (index >= d.length) return { done: true, value: undefined };
          await sleep(d[index++]!);
          return { done: false, value: currentUser()?.id ?? "<none>" };
        },
        return: async (): Promise<IteratorResult<string>> => {
          await sleep(-1);
          return { done: true, value: undefined };
        },
      };
    },
  });
  const seen: string[] = [];
  for await (const value of ticks()) seen.push(value, (currentUser()?.id ?? "<none>"));
  for await (const value of d.map((ms) => later(ms, me))) seen.push(value, (currentUser()?.id ?? "<none>"));
  for await (const value of ticks()) {
    seen.push(value, (currentUser()?.id ?? "<none>"));
    break;
  }
  try {
    for await (const value of ticks()) {
      seen.push(value, (currentUser()?.id ?? "<none>"));
      throw new Error("leave");
    }
  } catch (error) {
    seen.push((currentUser()?.id ?? "<none>"), (error as Error).message === "leave" ? (currentUser()?.id ?? "<none>") : "");
  }
  seen.push((currentUser()?.id ?? "<none>"));
  return seen;
}

export async function switches(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const seen: string[] = [];
  for (const ms of d) {
    switch ((ms + 3) % 3) {
      case 0:
        await sleep(ms);
        seen.push((currentUser()?.id ?? "<none>"));
        break;
      case 1:
        seen.push((currentUser()?.id ?? "<none>"));
        await sleep(ms);
      // falls through
      default:
        seen.push((currentUser()?.id ?? "<none>"));
        switch (await later(ms, me)) {
          case (currentUser()?.id ?? "<none>"):
            seen.push((currentUser()?.id ?? "<none>"));
            break;
          default:
            seen.push("<switched>");
        }
    }
  }
  seen.push((currentUser()?.id ?? "<none>"));
  return seen;
}

export async function promiseChains(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const seen: string[] = [];
  const value = await sleep(d[0]!)
    .then(() => {
      seen.push((currentUser()?.id ?? "<none>"));
      return sleep(d[1] ?? 0);
    })
    .then(() => (currentUser()?.id ?? "<none>"))
    .catch(() => "<caught>")
    .finally(() => {
      seen.push((currentUser()?.id ?? "<none>"));
    });
  seen.push(value, (currentUser()?.id ?? "<none>"));
  const rejected = await sleep(d[0]!)
    .then(() => {
      throw new Error((currentUser()?.id ?? "<none>"));
    })
    .catch((error: Error) => error.message + ":" + (currentUser()?.id ?? "<none>"));
  seen.push(rejected, (currentUser()?.id ?? "<none>"));
  return seen;
}

export async function combinators(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const one = async (ms: number): Promise<string> => {
    await sleep(ms);
    const first = (currentUser()?.id ?? "<none>");
    await sleep(ms);
    return first === (currentUser()?.id ?? "<none>") ? first : "<split>";
  };
  const all = await Promise.all(d.map((ms) => one(ms)));
  const race = await Promise.race(d.map((ms) => one(ms)));
  const settled = await Promise.allSettled(d.map((ms) => one(ms)));
  const any = await Promise.any(d.map((ms) => one(ms)));
  return [
    ...all,
    race,
    ...settled.map((entry) => (entry.status === "fulfilled" ? entry.value : "<rejected>")),
    any,
    (currentUser()?.id ?? "<none>"),
  ];
}

export async function store(d: number[]): Promise<string> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  stored = () => (currentUser()?.id ?? "<none>");
  shared.push(async () => {
    await sleep(d[0]!);
    return (currentUser()?.id ?? "<none>");
  });
  await sleep(d[0]!);
  return (currentUser()?.id ?? "<none>");
}

export async function callStored(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  await sleep(d[0]!);
  const direct = stored === undefined ? (currentUser()?.id ?? "<none>") : stored();
  const fns = shared.splice(0);
  const awaited = await Promise.all(fns.map((fn) => fn()));
  return [direct, ...awaited, (currentUser()?.id ?? "<none>")];
}

// Solid's request event is a second slot the frames enter and leave with the request.
export async function events(d: number[]): Promise<string[]> {
  const seen: string[] = [];
  const event = getRequestEvent();
  for (const ms of d) {
    await sleep(ms);
    seen.push(getRequestEvent() === event && event !== undefined ? (currentUser()?.id ?? "<none>") : "<event>");
  }
  return seen;
}

// A RangeError can strike inside a frame's own exit; the frames below it still put the slot back.
export async function overflow(d: number[]): Promise<string[]> {
  const seen: string[] = [];
  const deep = (n: number): number => deep(n + 1) + 1;
  for (const ms of d) {
    try {
      deep(0);
    } catch {
      seen.push((currentUser()?.id ?? "<none>"));
    }
    await sleep(ms);
    seen.push((currentUser()?.id ?? "<none>"));
  }
  return seen;
}

export async function errors(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const seen: string[] = [];
  const fail = async (ms: number): Promise<never> => {
    await sleep(ms);
    throw new Error((currentUser()?.id ?? "<none>"));
  };
  try {
    await fail(d[0]!);
  } catch (error) {
    seen.push((currentUser()?.id ?? "<none>"), (error as Error).message);
  }
  try {
    try {
      await fail(d[0]!);
    } finally {
      seen.push((currentUser()?.id ?? "<none>"));
      await sleep(d[1] ?? 0);
      seen.push((currentUser()?.id ?? "<none>"));
    }
  } catch (error) {
    seen.push((currentUser()?.id ?? "<none>"), (error as Error).message);
  }
  try {
    for (const ms of d) await fail(ms);
  } catch {
    seen.push((currentUser()?.id ?? "<none>"));
  }
  try {
    await fail(d[0]!);
  } catch ({ message, who = (currentUser()?.id ?? "<none>") }: any) {
    seen.push(message, who);
  }
  const result = await fail(d[0]!).then(
    () => "<fulfilled>",
    (error: Error) => error.message + ":" + (currentUser()?.id ?? "<none>"),
  );
  seen.push(result, (currentUser()?.id ?? "<none>"));
  return seen;
}

export async function recursion(n: number, d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  if (n === 0) return [(currentUser()?.id ?? "<none>")];
  const before = (currentUser()?.id ?? "<none>");
  await sleep(d[n % d.length]!);
  const inner = await recursion(n - 1, d);
  await sleep(d[(n + 1) % d.length]!);
  return [before, (currentUser()?.id ?? "<none>"), ...inner, (currentUser()?.id ?? "<none>")];
}

export async function timers(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const seen: string[] = [];
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      seen.push((currentUser()?.id ?? "<none>"));
      resolve();
    }, Math.max(0, d[0]!));
  });
  await new Promise<void>((resolve) => {
    queueMicrotask(() => {
      seen.push((currentUser()?.id ?? "<none>"));
      resolve();
    });
  });
  const sorted = [...d].sort((a, b) => {
    seen.push((currentUser()?.id ?? "<none>"));
    return a - b;
  });
  const mapped = await Promise.all(
    sorted.map(async (ms) => {
      await sleep(ms);
      return (currentUser()?.id ?? "<none>");
    }),
  );
  seen.push(...mapped, (currentUser()?.id ?? "<none>"));
  return seen;
}

export async function expressions(d: number[]): Promise<string[]> {
  const me: Reader = () => currentUser()?.id ?? "<none>";
  const seen: string[] = [];
  seen.push((await sleep(d[0]!), (currentUser()?.id ?? "<none>")));
  seen.push(d[0]! > 2 ? await later(d[0]!, me) : await later(0, me));
  seen.push((d.length > 0 && (await later(d[0]!, me))) || "<short>");
  seen.push(\`\${(currentUser()?.id ?? "<none>")}:\${await later(d[0]!, me)}:\${(currentUser()?.id ?? "<none>")}\`);
  const withDefault = async (x: string = (currentUser()?.id ?? "<none>")): Promise<string[]> => {
    await sleep(d[0]!);
    return [x, (currentUser()?.id ?? "<none>")];
  };
  seen.push(...(await withDefault()));
  seen.push(await (await Promise.resolve(later(d[0]!, me))));
  const object = {
    async method(): Promise<string> {
      await sleep(d[0]!);
      return (currentUser()?.id ?? "<none>");
    },
    plain(): string {
      return (currentUser()?.id ?? "<none>");
    },
  };
  seen.push(await object.method(), object.plain());
  seen.push(await new Holder(d[0]!).method(me), await Holder.make(d[0]!, me));
  const { a = await later(d[0]!, me) } = {} as { a?: string };
  seen.push(a, (currentUser()?.id ?? "<none>"));
  return seen;
}
`;

/** A server module's start: \`who()\` names the request's user from its URL, or "<none>". */
const PRELUDE_WHO = `"use server";
import { getRequestEvent } from "@solidjs/web";
function who(): string {
  const url = getRequestEvent()?.request.url;
  return url === undefined ? "<none>" : (new URL(url).searchParams.get("u") ?? "<none>");
}
`;

const SCENARIOS = [
  "loops",
  "forAwaitLoops",
  "switches",
  "promiseChains",
  "combinators",
  "errors",
  "timers",
  "expressions",
  "events",
  "overflow",
] as const;

const roots: string[] = [];
const executors: ModuleExecutor[] = [];
type Loaded = {
  executor: ModuleExecutor;
  imageId: string;
  routes: Map<string, string>;
  mode: string;
};
let browser: Loaded;
let node: Loaded;

const probeRoute = (name: string): RouteEntry =>
  Object.freeze({
    path: name,
    handler: Object.freeze({ kind: "module", module: "app/probe.js", export: name, id: name }),
    envelope: Object.freeze({ name, effects: Object.freeze([]) }),
    capabilityImports: Object.freeze([]),
    params: Object.freeze([]),
    projectionVersion: 1,
  });

// Hand-written and never rewritten: sample the request slot at macrotask boundaries, where it
// must be empty, and (positive control) leave it set in a microtask, as a frame that skipped its
// exit would.
const PROBE = `import { captureInvocation, enterInvocation } from "../__karst/runtime.js";
let hits = 0;
const sampler = setInterval(() => {
  try {
    if (captureInvocation() !== undefined) hits += 1;
  } catch {
    hits += 1;
  }
}, 1);
sampler.unref?.();
export function leaks() { return hits; }
export function leakOnce() {
  const token = captureInvocation();
  Promise.resolve().then(() => { enterInvocation(token, undefined); });
  return 0;
}
`;

/** `source` as `app/main.ts`, published for the browser runtime or (undefined) for Node. */
async function published(
  source: string,
  contextMode: "explicit-browser" | undefined,
  effectsAnalysis: boolean,
): Promise<VersionArtifact> {
  const project = await deriveProject([{ path: "app/main.ts", source }], {
    routing: undefined,
    effectsAnalysis,
  });
  const carrier = project.files[0]!;
  return buildPartitionedVersionArtifact({
    project,
    tenantId: "tenant-interleaving",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      ...(effectsAnalysis ? {} : { effectsAnalysis: false as const }),
      imports: carrier.imports,
      modulePath: carrier.path,
      ...(contextMode === undefined ? {} : { contextMode }),
    },
  });
}

async function loaded(
  contextMode: "explicit-browser" | undefined,
  source = SOURCE,
  // Effects analysis off (`admission.effectsAnalysis: false`) is the widest admitted project: it
  // lets a request keep an authority-bearing closure in module state for another to call.
  effectsAnalysis = false,
): Promise<Loaded> {
  const artifact = await served(
    await published(source, contextMode, effectsAnalysis),
    contextMode,
    source === SOURCE,
  );
  return started(artifact, contextMode);
}

/** The artifact to serve: browser mode with the default source adds the hand-written probe. */
async function served(
  artifact: VersionArtifact,
  contextMode: "explicit-browser" | undefined,
  probe: boolean,
): Promise<VersionArtifact> {
  return contextMode === undefined || !probe
    ? artifact
    : Object.freeze({
        ...artifact,
        routes: Object.freeze([...artifact.routes, probeRoute("leaks"), probeRoute("leakOnce")]),
        serverModules: Object.freeze({ ...artifact.serverModules, "app/probe.js": PROBE }),
      });
}

async function started(
  artifact: VersionArtifact,
  contextMode: "explicit-browser" | undefined,
): Promise<Loaded> {
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: { releaseImageId: imageId, runtimePackageMaterialIdentity: `b3:${"c".repeat(32)}` },
  });
  const root = await mkdtemp(join(tmpdir(), "karst-browser-interleaving-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: artifact.tenantId,
    deadlineMs: 20_000,
    ...(contextMode === undefined ? {} : { contextMode }),
    onFloatingRejection: (rejection) => floating.push({ mode: contextMode ?? "node", rejection }),
  });
  executors.push(executor);
  await executor.loadVersion(
    imageId,
    artifact.serverModules,
    artifact.routes,
    artifact.serverPackages,
    artifact.v,
    undefined,
    selected,
  );
  const routes = new Map<string, string>();
  for (const entry of artifact.routes) {
    if (entry.handler.kind === "module")
      routes.set(entry.path.split("/").at(-1)!, entry.handler.id);
  }
  return { executor, imageId, routes, mode: contextMode ?? "node" };
}

/** Floating rejections and exceptions the workers reported: work that outlived its request. */
const floating: { mode: string; rejection: unknown }[] = [];

/** Each call's request id is its user and a serial, so a floating report names its request. */
let calls = 0;

function call(
  target: Loaded,
  name: string,
  user: string,
  args: readonly unknown[],
): Promise<unknown> {
  const id = target.routes.get(name);
  if (id === undefined) throw new Error(`no route ${name}`);
  return target.executor
    .invoke(target.imageId, id, args, {
      event: { url: `http://karst.test/_server?u=${user}`, method: "POST" },
      requestId: `${user}#${calls++}`,
      currentUser: { id: user, name: user, email: `${user}@example.test` },
    })
    .catch((error: unknown) => {
      throw Object.assign(new Error(`${target.mode} ${name} ${user}`), {
        cause: error,
      });
    });
}

/** Delays in [-1, max]: -1 is a microtask turn, so timer and microtask orders both vary. */
function randomDelays(count: number, max: number): number[] {
  return Array.from({ length: count }, () => Math.floor(Math.random() * (max + 2)) - 1);
}

/** Every observation a request returned, flattened. */
function observations(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap(observations) : [String(value)];
}

/** Each request's observations, with every entry that is not its own user. */
function foreign(user: string, value: unknown): string[] {
  // "a:b" entries join several reads.
  return observations(value).filter((entry) => !entry.split(":").every((part) => part === user));
}

async function leaks(): Promise<number> {
  return (await call(browser, "leaks", "probe", [])) as number;
}

beforeAll(async () => {
  browser = await loaded("explicit-browser");
  node = await loaded(undefined);
}, 120_000);

afterAll(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const ROUNDS = Number(process.env.KARST_INTERLEAVING_ROUNDS ?? "3");

describe("browser request context on the real browser-mode worker", () => {
  it("publishes and serves a request", async () => {
    // A request that resolves proves the frames' runtime exports exist in the worker.
    await expect(call(browser, "loops", "solo", [[0, -1]])).resolves.toEqual(
      expect.arrayContaining(["solo"]),
    );
  });

  for (const scenario of SCENARIOS) {
    it(`keeps each request on its own user: ${scenario}, 2 and 3 overlapping, random delays`, async () => {
      for (let round = 0; round < ROUNDS; round++) {
        const width = round % 2 === 0 ? 2 : 3;
        const users = Array.from({ length: width }, (_, index) => `${scenario}-${round}-${index}`);
        const delays = users.map(() => randomDelays(3, 4));
        const results = await Promise.all(
          users.map((user, index) => call(browser, scenario, user, [delays[index]])),
        );
        users.forEach((user, index) => {
          expect(
            foreign(user, results[index]),
            `${user} ${JSON.stringify(results[index])}`,
          ).toEqual([]);
        });
        // The admitted forms behave as on Node with AsyncLocalStorage: the same observations.
        if (round < 3) {
          const native = await Promise.all(
            users.map((user, index) => call(node, scenario, user, [delays[index]])),
          );
          expect(results.map((entry) => observations(entry).length)).toEqual(
            native.map((entry) => observations(entry).length),
          );
          users.forEach((user, index) => expect(foreign(user, native[index])).toEqual([]));
        }
      }
    }, 120_000);
  }

  it("keeps recursion with await on its request", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const users = ["r-a", "r-b", "r-c"].map((user) => `${user}-${round}`);
      const results = await Promise.all(
        users.map((user) => call(browser, "recursion", user, [6, randomDelays(4, 3)])),
      );
      users.forEach((user, index) => {
        expect(observations(results[index])).toHaveLength(6 * 3 + 1);
        expect(foreign(user, results[index])).toEqual([]);
      });
    }
  }, 120_000);

  it("runs a closure another request stored in the calling request", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const [owner, caller] = [`owner-${round}`, `caller-${round}`];
      const delays = randomDelays(1, 3);
      const stored = call(browser, "store", owner, [delays]);
      const called = call(browser, "callStored", caller, [randomDelays(1, 3)]);
      expect(await stored).toBe(owner);
      // Each stored function either ran in the caller's request or was not yet stored.
      expect(foreign(caller, await called)).toEqual([]);
    }
  }, 120_000);

  it("refuses a generator at publication: a callback inside one ran in the next caller's request", async () => {
    // The leak a review found under the prototype, which admitted generators: Alice pushes and
    // her timer is set for 20 ms, Bob pushes at 5 ms. Alice's callback starts with no caller and
    // fell back to the generator's frame, whose request Bob's next() had replaced, so the browser
    // recorded { alice: "bob" } where Node records alice.
    const leaks = [
      `"use server";
      import { currentUser } from "karst/auth";
      const seen = new Map<string, string | undefined>();
      let worker: Generator<undefined, never, string> | undefined;
      function sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => { setTimeout(() => resolve(), ms); });
      }
      export async function start(delay: number): Promise<void> {
        function* run(): Generator<undefined, never, string> {
          for (;;) {
            const tag = yield;
            setTimeout(() => { seen.set(tag, currentUser()?.id); }, delay);
          }
        }
        worker = run();
        worker.next("");
      }
      export async function push(tag: string, wait: number): Promise<string | undefined> {
        worker!.next(tag);
        await sleep(wait);
        return seen.get(tag);
      }`,
      `"use server";
      import { currentUser } from "karst/auth";
      const seen = new Map<string, string | undefined>();
      let worker: AsyncGenerator<undefined, never, string> | undefined;
      export async function start(): Promise<void> {
        async function* run(): AsyncGenerator<undefined, never, string> {
          for (;;) {
            const tag = yield;
            Promise.resolve().then(() => { seen.set(tag, currentUser()?.id); });
          }
        }
        worker = run();
        await worker.next("");
      }
      export async function push(tag: string): Promise<string | undefined> {
        await worker!.next(tag);
        return seen.get(tag);
      }`,
    ];
    for (const source of leaks) {
      const project = await deriveProject([{ path: "app/main.ts", source }], {
        routing: undefined,
        effectsAnalysis: false,
      });
      const carrier = project.files[0]!;
      const publish = (contextMode?: "explicit-browser") =>
        buildPartitionedVersionArtifact({
          project,
          tenantId: "tenant-interleaving",
          profile: BOUNDED_SERVER_NF_PROFILE,
          base: {
            effectsAnalysis: false,
            imports: carrier.imports,
            modulePath: carrier.path,
            ...(contextMode === undefined ? {} : { contextMode }),
          },
        });
      await expect(publish("explicit-browser")).rejects.toMatchObject({
        code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
        repair: {
          id: "rewrite-browser-context-flow",
          params: { module: "app/main.ts", reason: "unsupported-function-form" },
        },
      });
      // Node publication, whose AsyncLocalStorage follows each resumption, is unchanged.
      await expect(publish()).resolves.toMatchObject({ serverModules: expect.any(Object) });
    }
  }, 60_000);

  describe("request selection, against Node, with effects analysis on and off", () => {
    // `who()` reads the request event, which the browser frames carry with the request.
    const PRELUDE = `"use server";
      import { getRequestEvent } from "@solidjs/web";
      function who(): string {
        const url = getRequestEvent()?.request.url;
        return url === undefined ? "<none>" : (new URL(url).searchParams.get("u") ?? "<none>");
      }
      function sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => { setTimeout(() => resolve(), ms); });
      }
    `;
    /** Each source's browser outcome, or why its browser publication refused. */
    type Outcome = { refused: unknown } | { browser: Loaded; node: Loaded };
    const outcome = async (body: string, effectsAnalysis: boolean): Promise<Outcome> => {
      const source = PRELUDE + body;
      let artifacts: [VersionArtifact, VersionArtifact];
      try {
        artifacts = [
          await published(source, undefined, effectsAnalysis),
          await published(source, "explicit-browser", effectsAnalysis),
        ];
      } catch (refused) {
        return { refused };
      }
      return {
        node: await started(artifacts[0], undefined),
        browser: await started(artifacts[1], "explicit-browser"),
      };
    };
    const both = async (
      loaded: { browser: Loaded; node: Loaded },
      run: (target: Loaded) => Promise<unknown>,
    ): Promise<{ browser: unknown; node: unknown }> => ({
      browser: await run(loaded.browser),
      node: await run(loaded.node),
    });

    for (const effectsAnalysis of [true, false]) {
      const mode = effectsAnalysis ? "on" : "off";

      it(`runs a method a job calls with no request, never the defining one (effects ${mode})`, async () => {
        // The review's source: Array.fromAsync calls next() first synchronously, then from jobs.
        // A job's call has no current request, so the method runs with none; it fell back to
        // define's frame, alice's, giving bob ["bob", "alice", "alice"].
        const loaded = await outcome(
          `type Step = { value: string; done: boolean };
          let sharedIterator: { next(): Step } | undefined;
          export async function define(hold: number): Promise<string> {
            let n = 0;
            sharedIterator = { next(): Step { return n++ < 3 ? { value: who(), done: false } : { value: "", done: true }; } };
            await sleep(hold);
            return who();
          }
          export async function useFromAsync(): Promise<string[]> {
            const it = sharedIterator!;
            return await Array.fromAsync({ [Symbol.asyncIterator]: () => it } as unknown as AsyncIterable<string>);
          }`,
          effectsAnalysis,
        );
        expect("refused" in loaded, "publishes").toBe(false);
        if ("refused" in loaded) return;
        const { browser, node } = await both(loaded, async (target) => {
          const alice = call(target, "define", "alice", [100]);
          const bob = await call(target, "useFromAsync", "bob", []);
          return { alice: await alice, bob };
        });
        expect(node).toEqual({ alice: "alice", bob: ["bob", "bob", "bob"] });
        expect(browser).toEqual({ alice: "alice", bob: ["bob", "<none>", "<none>"] });
      }, 60_000);

      it(`schedules a parameter default's callback in the calling request (effects ${mode})`, async () => {
        // Parameters run in the caller's request, before the callee's frame. The `.then` callback
        // fell back to the defining frame, alice's.
        const loaded = await outcome(
          `let byDefault: ((p?: Promise<string>) => Promise<string>) | undefined;
          export async function define(hold: number): Promise<string> {
            byDefault = (p = sleep(10).then(() => who())) => p;
            await sleep(hold);
            return who();
          }
          export async function useDefault(): Promise<string> { return await byDefault!(); }`,
          effectsAnalysis,
        );
        if ("refused" in loaded) {
          // Effects analysis keeps a function out of module state, for Node too (KST_VALUE_HELD_IN_MODULE_STATE).
          expect(effectsAnalysis).toBe(true);
          expect(String(loaded.refused)).toContain("KST_VALUE_HELD_IN_MODULE_STATE");
          await expect(published(PRELUDE, undefined, true)).resolves.toBeDefined();
          return;
        }
        const { browser, node } = await both(loaded, async (target) => {
          const alice = call(target, "define", "alice", [100]);
          const bob = await call(target, "useDefault", "bob", []);
          return { alice: await alice, bob };
        });
        expect(node).toEqual({ alice: "alice", bob: "bob" });
        expect(browser).toEqual(node);
      }, 60_000);

      it(`keeps inline timer, microtask and then callbacks on their request (effects ${mode})`, async () => {
        const loaded = await outcome(
          `export async function inline(ms: number): Promise<string[]> {
            const seen: string[] = [];
            await new Promise<void>((resolve) => { setTimeout(() => { seen.push(who()); resolve(); }, ms); });
            await new Promise<void>((resolve) => { queueMicrotask(() => { seen.push(who()); resolve(); }); });
            seen.push(await sleep(ms).then(() => who()));
            seen.push(await Promise.reject(new Error("x")).catch(() => who()).finally(() => undefined));
            return seen;
          }`,
          effectsAnalysis,
        );
        expect("refused" in loaded, "publishes").toBe(false);
        if ("refused" in loaded) return;
        for (let round = 0; round < ROUNDS; round++) {
          const { browser, node } = await both(loaded, async (target) => {
            const [a, b] = await Promise.all([
              call(target, "inline", "alice", [3]),
              call(target, "inline", "bob", [1]),
            ]);
            return { a, b };
          });
          expect(node).toEqual({ a: Array(4).fill("alice"), b: Array(4).fill("bob") });
          expect(browser).toEqual(node);
        }
      }, 60_000);

      it(`refuses a named function passed to a scheduler (effects ${mode})`, async () => {
        // A named callback could be any function, so only an inline one gets the scheduling
        // request; a named one refuses at publication rather than run with a request it chose.
        const loaded = await outcome(
          `function tick(): void {}
          export async function run(): Promise<string> { setTimeout(tick, 1); return who(); }`,
          effectsAnalysis,
        );
        expect(loaded).toMatchObject({
          refused: {
            code: "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED",
            repair: { params: { module: "app/main.ts", reason: "opaque-callback-boundary" } },
          },
        });
      }, 60_000);
    }
  });

  describe("every engine entry with no current request, against Node", () => {
    // Each function reads the request where the engine or a job calls authored code. Alice and Bob
    // run it overlapped; every browser read must be Node's, or "<none>" (a lost request), and
    // never the other user.
    // Who and sleep, then one export per case; a case refused at derivation is left out.
    const HEADER = `"use server";
      import { getRequestEvent } from "@solidjs/web";
      function who(): string {
        const url = getRequestEvent()?.request.url;
        return url === undefined ? "<none>" : (new URL(url).searchParams.get("u") ?? "<none>");
      }
      function sleep(ms: number): Promise<void> {
        return new Promise<void>((resolve) => { setTimeout(() => resolve(), ms); });
      }
    `;
    const CASES: Readonly<Record<string, string>> = {
      streamCallbacks: `
      export async function streamCallbacks(d: number): Promise<string[]> {
        const seen: string[] = [];
        let n = 0;
        const stream = new ReadableStream<string>({
          start(c) { c.enqueue(who()); },
          async pull(c) { await sleep(d); c.enqueue(who()); n += 1; if (n === 3) c.close(); },
          cancel() { seen.push(who()); },
        });
        const reader = stream.getReader();
        for (let i = 0; i < 3; i++) seen.push((await reader.read()).value ?? "");
        await sleep(d);
        await reader.cancel();
        return seen;
      }
      `,
      responseBody: `
      export async function responseBody(d: number): Promise<string[]> {
        const response = new Response(new ReadableStream<Uint8Array>({
          async pull(c) { await sleep(d); c.enqueue(new TextEncoder().encode(who())); c.close(); },
        }));
        return [await response.text()];
      }
      `,
      transformStream: `
      export async function transformStream(d: number): Promise<string[]> {
        const stream = new TransformStream<string, string>({ transform(_chunk, c) { c.enqueue(who()); } });
        const writer = stream.writable.getWriter();
        const reader = stream.readable.getReader();
        void writer.write("a");
        await sleep(d);
        const first = (await reader.read()).value ?? "";
        void writer.write("b");
        return [first, (await reader.read()).value ?? ""];
      }
      `,
      writableStream: `
      export async function writableStream(d: number): Promise<string[]> {
        const seen: string[] = [];
        const writer = new WritableStream<string>({ write() { seen.push(who()); } }).getWriter();
        await writer.write("a");
        await sleep(d);
        await writer.write("b");
        return seen;
      }
      `,
      fromAsync: `
      export async function fromAsync(d: number): Promise<string[]> {
        let n = 0;
        const iterator = { next() { return n++ < 3 ? { value: who(), done: false } : { value: "", done: true }; } };
        await sleep(d);
        return await Array.fromAsync({ [Symbol.asyncIterator]: () => iterator } as unknown as AsyncIterable<string>);
      }
      `,
      forAwaitReturn: `
      export async function forAwaitReturn(d: number): Promise<string[]> {
        const seen: string[] = [];
        let i = 0;
        const iterable = {
          [Symbol.iterator]: () => ({
            next: () => (i++ === 0 ? { value: Promise.reject(new Error("x")), done: false } : { value: undefined, done: true }),
            return: () => { seen.push(who()); return { value: undefined, done: true }; },
          }),
        };
        await sleep(d);
        try {
          for await (const value of iterable as unknown as Iterable<Promise<unknown>>) seen.push(String(value));
        } catch {
          seen.push(who());
        }
        await sleep(1);
        return seen;
      }
      `,
      eventTarget: `
      export async function eventTarget(d: number): Promise<string[]> {
        const seen: string[] = [];
        const target = new EventTarget();
        target.addEventListener("x", () => { seen.push(who()); });
        target.dispatchEvent(new Event("x"));
        await new Promise<void>((resolve) => { setTimeout(() => { target.dispatchEvent(new Event("x")); resolve(); }, d); });
        return seen;
      }
      `,
      abortSignals: `
      export async function abortSignals(d: number): Promise<string[]> {
        const seen: string[] = [];
        const controller = new AbortController();
        controller.signal.addEventListener("abort", () => { seen.push(who()); });
        controller.abort();
        const timed = AbortSignal.timeout(d + 1);
        await new Promise<void>((resolve) => { timed.addEventListener("abort", () => { seen.push(who()); resolve(); }); });
        return seen;
      }
      `,
      schedulers: `
      export async function schedulers(d: number): Promise<string[]> {
        const seen: string[] = [];
        await new Promise<void>((resolve) => { queueMicrotask(() => { seen.push(who()); resolve(); }); });
        await new Promise<void>((resolve) => { process.nextTick(() => { seen.push(who()); resolve(); }); });
        await new Promise<void>((resolve) => { setImmediate(() => { seen.push(who()); resolve(); }); });
        await new Promise<void>((resolve) => { setTimeout(() => { seen.push(who()); resolve(); }, d); });
        seen.push(await Promise.resolve().then(() => who()));
        seen.push(await Promise.reject(new Error("x")).catch(() => who()));
        return seen;
      }
      `,
      toJson: `
      // The normal form refuses an object getter (KST_UNSUPPORTED_SOURCE_FORM), and cloning reads no prototype
      // getter, so \`structuredClone\` and the host's result clone call no authored code.
      export async function toJson(d: number): Promise<string[]> {
        await sleep(d);
        return [JSON.parse(JSON.stringify({ toJSON: () => who() })) as string];
      }
      `,
      finalization: `
      export async function finalization(d: number): Promise<string[]> {
        const registry = new FinalizationRegistry<string>(() => { void who(); });
        registry.register({}, "held");
        await sleep(d);
        return [who()];
      }
      `,
      throwFromJob: `
      // Request-less frames that throw or reject: each floats, and the Worker keeps serving.
      export async function throwFromJob(d: number): Promise<string[]> {
        let n = 0;
        const iterator = {
          next() {
            if (n === 1) setTimeout(() => { throw new Error("late job throw"); }, 5);
            if (n === 2) queueMicrotask(() => { throw new Error("late job microtask"); });
            if (n === 2) Promise.reject(new Error("late job rejection"));
            try { return n++ < 3 ? { value: who(), done: false } : { value: "", done: true }; }
            finally { if (n === 3) setTimeout(() => { throw new Error("late job finally"); }, 1); }
          },
        };
        const got = await Array.fromAsync({ [Symbol.asyncIterator]: () => iterator } as unknown as AsyncIterable<string>);
        await sleep(d + 30);
        return got;
      }
      `,
      throwFromStreams: `
      export async function throwFromStreams(d: number): Promise<string[]> {
        const transform = new TransformStream<string, string>({
          transform(chunk, c) { setTimeout(() => { throw new Error("late transform"); }, 1); c.enqueue(chunk); },
        });
        const writer = transform.writable.getWriter();
        void writer.write("a");
        const read = (await transform.readable.getReader().read()).value ?? "";
        const sink = new WritableStream<string>({ write() { setTimeout(() => { throw new Error("late write"); }, 1); } });
        await sink.getWriter().write("b");
        await sleep(d + 20);
        return [read];
      }
      `,
      listenerThrow: `
      // A listener's throw: the target reports it on a later tick, outside every frame.
      export async function listenerThrow(d: number): Promise<string> {
        const target = new EventTarget();
        target.addEventListener("x", () => { throw new Error("listener " + who()); });
        target.dispatchEvent(new Event("x"));
        await sleep(d + 20);
        return who();
      }
      `,
      abortThrow: `
      export async function abortThrow(d: number): Promise<string> {
        const controller = new AbortController();
        controller.signal.addEventListener("abort", () => { throw new Error("abort " + who()); });
        controller.abort();
        await sleep(d + 20);
        return who();
      }
      `,
      timeoutThrow: `
      export async function timeoutThrow(d: number): Promise<string> {
        const signal = AbortSignal.timeout(d);
        signal.addEventListener("abort", () => { throw new Error("timeout one " + who()); });
        signal.addEventListener("abort", () => { throw new Error("timeout two " + who()); });
        await sleep(d + 30);
        return who();
      }
      `,
      timeoutThrowOne: `
      export async function timeoutThrowOne(d: number): Promise<string> {
        const signal = AbortSignal.timeout(d);
        signal.addEventListener("abort", () => { throw new Error("single timeout " + who()); });
        await sleep(d + 30);
        return who();
      }
      `,
      primitiveThrow: `
      export async function primitiveThrow(d: number): Promise<string> {
        const target = new EventTarget();
        target.addEventListener("x", () => { throw "primitive " + who(); });
        target.dispatchEvent(new Event("x"));
        await sleep(d + 20);
        return who();
      }
      `,
      health: `
      export function health(): string { return who(); }
      `,
    };
    const cases = [
      "streamCallbacks",
      "responseBody",
      "transformStream",
      "writableStream",
      "fromAsync",
      "forAwaitReturn",
      "eventTarget",
      "abortSignals",
      "schedulers",
      "toJson",
      "finalization",
    ] as const;
    /** What each case read, per runtime and mode, for the report. */
    const table: string[] = [];
    afterAll(() => {
      console.log(`request selection table:\n${table.join("\n")}`);
    });

    for (const effectsAnalysis of [true, false]) {
      const mode = effectsAnalysis ? "on" : "off";
      let pair: { browser: Loaded; node: Loaded };
      /** Cases derivation refuses in this mode, on both runtimes alike. */
      const refused = new Set<string>();
      beforeAll(async () => {
        for (const [name, body] of Object.entries(CASES)) {
          const alone = `${HEADER}${body}`;
          const outcomes = await Promise.all(
            [undefined, "explicit-browser" as const].map((contextMode) =>
              published(alone, contextMode, effectsAnalysis).then(
                () => "published",
                (error: Error & { code?: string }) => error.code ?? error.message,
              ),
            ),
          );
          // A refusal here is the effects analysis's (KST_UNSUPPORTED_SOURCE_FORM), and Node's is the same.
          expect(outcomes[1], name).toBe(outcomes[0]);
          if (outcomes[0] !== "published") {
            expect(outcomes[0], name).toBe("KST_UNSUPPORTED_SOURCE_FORM");
            refused.add(name);
          }
        }
        table.push(
          `effects ${mode} · refused at derivation on both: ${JSON.stringify([...refused])}`,
        );
        const source = `${HEADER}${Object.entries(CASES)
          .filter(([name]) => !refused.has(name))
          .map(([, body]) => body)
          .join("\n")}`;
        pair = {
          node: await started(await published(source, undefined, effectsAnalysis), undefined),
          browser: await started(
            await published(source, "explicit-browser", effectsAnalysis),
            "explicit-browser",
          ),
        };
      }, 120_000);

      for (const name of cases) {
        it(`${name} reads Node's request or none (effects ${mode})`, async () => {
          if (refused.has(name)) return;
          const read = async (target: Loaded): Promise<string[][]> => {
            const results = await Promise.all([
              call(target, name, "alice", [7]),
              call(target, name, "bob", [3]),
            ]);
            return results as string[][];
          };
          for (let round = 0; round < Math.min(ROUNDS, 10); round++) {
            const [browser, node] = [await read(pair.browser), await read(pair.node)];
            ["alice", "bob"].forEach((user, index) => {
              const own = node[index]!;
              const got = browser[index]!;
              expect(
                own.every((entry) => entry === user),
                `node ${user} ${JSON.stringify(own)}`,
              ).toBe(true);
              expect(got, `browser ${user}`).toHaveLength(own.length);
              expect(
                got.every((entry, at) => entry === own[at] || entry === "<none>"),
                `browser ${user} ${JSON.stringify(got)} node ${JSON.stringify(own)}`,
              ).toBe(true);
              if (round === 0 && index === 0)
                table.push(
                  `effects ${mode} · ${name} · browser ${JSON.stringify(got)} · node ${JSON.stringify(own)}`,
                );
            });
          }
        }, 120_000);
      }

      it(`floats every event listener's throw, and keeps serving (effects ${mode})`, async () => {
        for (const target of [pair.node, pair.browser]) {
          const before = floating.filter((entry) => entry.mode === target.mode).length;
          // Two requests' listeners throw concurrently, beside an unrelated request in flight.
          const runs: [string, string, number][] = [
            ["listenerThrow", "alice", 7],
            ["listenerThrow", "bob", 3],
            ["abortThrow", "carol", 5],
            ["timeoutThrow", "dave", 4],
            ["timeoutThrowOne", "hank", 2],
            ["primitiveThrow", "erin", 6],
          ];
          const settled = await Promise.allSettled([
            ...runs
              .filter(([name]) => !refused.has(name))
              .map(([name, user, d]) => call(target, name, user, [d]).then((got) => [user, got])),
            call(target, "toJson", "frank", [60]).then((got) => ["frank", (got as string[])[0]]),
          ]);
          await new Promise((resolve) => setTimeout(resolve, 100));
          const reported = floating
            .filter((entry) => entry.mode === target.mode)
            .slice(before)
            .map((entry) => {
              const rejection = entry.rejection as {
                requestId?: string;
                error: Error & { thrown?: unknown };
              };
              return {
                requestId: rejection.requestId,
                text: `${rejection.error.message} ${JSON.stringify(rejection.error.thrown ?? null)}`,
              };
            });
          table.push(
            `effects ${mode} · listener throws · ${target.mode} · ${JSON.stringify(reported.map((entry) => `${entry.text.trim()} @${entry.requestId ?? "none"}`))}`,
          );
          expect(
            settled.map((result) =>
              result.status === "fulfilled"
                ? result.value
                : String(result.reason?.cause ?? result.reason),
            ),
            target.mode,
          ).toEqual([
            ...runs.filter(([name]) => !refused.has(name)).map(([, user]) => [user, user]),
            ["frank", "frank"],
          ]);
          // What each source floats; a request-less timeout listener may name no user.
          const floats: Record<string, (user: string) => string[]> = {
            listenerThrow: (user) => [`listener ${user}`],
            abortThrow: (user) => [`abort ${user}`],
            timeoutThrow: () => ["timeout one", "timeout two"],
            timeoutThrowOne: () => ["single timeout"],
            primitiveThrow: (user) => [`primitive ${user}`],
          };
          const expected = runs
            .filter(([name]) => !refused.has(name))
            .flatMap(([name, user]) =>
              floats[name]!(user).map((message) => [message, user] as const),
            );
          for (const [message, user] of expected) {
            const found = reported.find((entry) => entry.text.includes(message));
            expect(found, `${target.mode} ${message} in ${JSON.stringify(reported)}`).toBeDefined();
            // Reported against the request whose code added the listener, as on Node: the
            // dispatching request, or for the timeout the one that created the signal.
            expect(found!.requestId, `${target.mode} ${message}`).toMatch(
              new RegExp(`^${user}#`, "u"),
            );
          }
          await expect(call(target, "health", "gina", [])).resolves.toBe("gina");
        }
      }, 120_000);

      it(`floats every throw and rejection from a request-less frame, and keeps serving (effects ${mode})`, async () => {
        for (const target of [pair.browser, pair.node]) {
          const runtime = target.mode;
          const before = floating.filter((entry) => entry.mode === runtime).length;
          await Promise.all([
            ...["throwFromJob", "throwFromStreams"]
              .filter((name) => !refused.has(name))
              .map((name, index) => call(target, name, ["alice", "bob"][index]!, [7 - 4 * index])),
            call(target, "health", "carol", []),
          ]);
          await new Promise((resolve) => setTimeout(resolve, 100));
          const reported = floating
            .filter((entry) => entry.mode === runtime)
            .slice(before)
            .map((entry) => String((entry.rejection as { error: Error }).error.message));
          const expected = [
            ...(refused.has("throwFromJob")
              ? []
              : ["late job throw", "late job microtask", "late job rejection", "late job finally"]),
            ...(refused.has("throwFromStreams") ? [] : ["late transform", "late write"]),
          ];
          for (const message of expected) {
            expect(
              reported.some((entry) => entry.includes(message)),
              `${runtime} ${message} in ${JSON.stringify(reported)}`,
            ).toBe(true);
          }
          await expect(call(target, "health", "dave", [])).resolves.toBe("dave");
        }
      }, 120_000);
    }

    it("runs a stream kept in module state as the request that reads it, as Node does", async () => {
      // Alice creates the streams, then Bob reads them: the review's source, one with start and
      // cancel, and a helper's Response body. Each pull, start and cancel must read Node's user.
      const source = `${PRELUDE_WHO}
        function sleep(ms: number): Promise<void> {
          return new Promise<void>((resolve) => { setTimeout(() => resolve(), ms); });
        }
        let stream: ReadableStream<string> | undefined;
        let full: ReadableStream<string> | undefined;
        let cached: Response | undefined;
        const calls: string[] = [];
        function body(): Response {
          return new Response(new ReadableStream<Uint8Array>({
            async pull(c) { await sleep(2); c.enqueue(new TextEncoder().encode(who())); },
          }));
        }
        export async function define(hold: number): Promise<string[]> {
          calls.length = 0;
          stream = new ReadableStream<string>({ async pull(c) { await sleep(2); c.enqueue(who()); } });
          full = new ReadableStream<string>({
            start() { calls.push(\`start \${who()}\`); },
            async pull(c) { await sleep(2); c.enqueue(who()); },
            cancel() { calls.push(\`cancel \${who()}\`); },
          });
          cached = body();
          await sleep(hold);
          return [who()];
        }
        export async function use(): Promise<string[]> {
          const out: string[] = [];
          for (const kept of [stream!, full!]) {
            const reader = kept.getReader();
            for (let i = 0; i < 4; i++) out.push((await reader.read()).value ?? "");
            if (kept === full) await reader.cancel();
          }
          const bytes = cached!.body!.getReader();
          for (let i = 0; i < 3; i++) out.push(new TextDecoder().decode((await bytes.read()).value));
          return [...out, ...calls];
        }`;
      for (const effectsAnalysis of [true, false]) {
        const read = async (target: Loaded): Promise<unknown[]> => {
          const defined = call(target, "define", "alice", [40]);
          await new Promise((resolve) => setTimeout(resolve, 10));
          return [await call(target, "use", "bob", []), await defined];
        };
        const browserPair = await started(
          await published(source, "explicit-browser", effectsAnalysis),
          "explicit-browser",
        );
        const nodePair = await started(
          await published(source, undefined, effectsAnalysis),
          undefined,
        );
        const [browserRead, nodeRead] = [await read(browserPair), await read(nodePair)];
        table.push(
          `effects ${effectsAnalysis ? "on" : "off"} · shared stream (bob, alice) · browser ${JSON.stringify(browserRead)} · node ${JSON.stringify(nodeRead)}`,
        );
        // Node's reads name Bob for some pulls, so a creator-only rule would differ from them.
        expect((nodeRead[0] as string[]).slice(0, 8)).toContain("bob");
        expect(nodeRead[0]).toContain("cancel bob");
        expect(browserRead).toEqual(nodeRead);
      }
    }, 120_000);

    it("publishes no authored thenable, EventEmitter listener or cloned getter in the browser", async () => {
      const refusals = {
        thenable: `export async function thenable(): Promise<string> { return await { then(resolve: (v: string) => void) { resolve(who()); } }; }`,
        emitter: `import { EventEmitter } from "node:events";
        export async function emitter(): Promise<string[]> {
          const seen: string[] = []; const e = new EventEmitter();
          e.on("x", () => { seen.push(who()); }); e.emit("x"); return seen;
        }`,
        getter: `export function getter(): string { return structuredClone({ get a() { return who(); } }).a; }`,
      };
      const outcome = (
        source: string,
        contextMode: "explicit-browser" | undefined,
        effectsAnalysis: boolean,
      ) =>
        published(source, contextMode, effectsAnalysis).then(
          () => "published",
          (error: Error & { code?: string }) => error.code ?? error.message,
        );
      for (const effectsAnalysis of [true, false]) {
        for (const [name, body] of Object.entries(refusals)) {
          const source = `${PRELUDE_WHO}\n${body}`;
          const [browserOutcome, nodeOutcome] = [
            await outcome(source, "explicit-browser", effectsAnalysis),
            await outcome(source, undefined, effectsAnalysis),
          ];
          table.push(
            `effects ${effectsAnalysis ? "on" : "off"} · ${name} · browser ${browserOutcome} · node ${nodeOutcome}`,
          );
          // An authored thenable refuses in the browser only; \`node:events\` and an object
          // getter (the normal form) refuse on both.
          expect([browserOutcome, nodeOutcome], name).toEqual(
            {
              thenable: ["KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED", "published"],
              emitter: ["KST_NODE_BUILTIN_IMPORT", "KST_NODE_BUILTIN_IMPORT"],
              getter: ["KST_UNSUPPORTED_SOURCE_FORM", "KST_UNSUPPORTED_SOURCE_FORM"],
            }[name],
          );
        }
      }
    }, 120_000);

    it("runs module-load callbacks with no request, and floats their throw (browser)", async () => {
      const source = `${PRELUDE_WHO}
        const seen: string[] = [];
        setTimeout(() => { seen.push(who()); }, 0);
        queueMicrotask(() => { seen.push(who()); });
        export async function atLoad(): Promise<string[]> { await new Promise<void>((resolve) => { setTimeout(() => resolve(), 5); }); return [...seen]; }`;
      for (const effectsAnalysis of [true, false]) {
        const pairAtLoad = {
          browser: await started(
            await published(source, "explicit-browser", effectsAnalysis),
            "explicit-browser",
          ),
          node: await started(await published(source, undefined, effectsAnalysis), undefined),
        };
        for (const target of [pairAtLoad.browser, pairAtLoad.node]) {
          const [a, b] = await Promise.all([
            call(target, "atLoad", "alice", []),
            call(target, "atLoad", "bob", []),
          ]);
          expect([a, b]).toEqual([
            ["<none>", "<none>"],
            ["<none>", "<none>"],
          ]);
        }
      }
      // A module-load throw has no request on either runtime. Node's Worker ends; the browser's
      // floats it with no request and keeps serving.
      const throwing = `${PRELUDE_WHO}
        setTimeout(() => { throw new Error("load throw"); }, 0);
        export function health(): string { return who(); }`;
      const before = floating.length;
      const browser = await started(
        await published(throwing, "explicit-browser", false),
        "explicit-browser",
      );
      await expect(call(browser, "health", "erin", [])).resolves.toBe("erin");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        floating
          .slice(before)
          .map((entry) => entry.rejection as { requestId?: unknown; error: Error }),
      ).toEqual([
        expect.objectContaining({
          requestId: undefined,
          error: expect.objectContaining({ message: expect.stringContaining("load throw") }),
        }),
      ]);
      await expect(call(browser, "health", "frank", [])).resolves.toBe("frank");
    }, 120_000);
  });

  it("mixes every scenario across eight overlapping requests", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const calls = Array.from({ length: 8 }, (_, index) => {
        const scenario = SCENARIOS[(round + index) % SCENARIOS.length]!;
        const user = `mix-${round}-${index}`;
        return { user, result: call(browser, scenario, user, [randomDelays(3, 5)]) };
      });
      for (const { user, result } of calls) expect(foreign(user, await result)).toEqual([]);
    }
  }, 240_000);

  it("counts a request left set at a macrotask boundary (positive control, fresh worker)", async () => {
    const fresh = await loaded("explicit-browser");
    await call(fresh, "leakOnce", "leaker", []);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await call(fresh, "leaks", "probe", [])).toBeGreaterThan(0);
  }, 60_000);

  it("never found a request still set at a macrotask boundary", async () => {
    expect(await leaks()).toBe(0);
  });
});
