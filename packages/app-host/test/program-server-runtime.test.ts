// Program server runtime in the real module-executor Worker.
// Admission refusals (roster, image, partition, alias, digest) are
// `program-server-admission.test.ts`'s; this file covers instantiation,
// dispatch, failure isolation, shared module ownership and pins.
import { mkdtemp, rm } from "node:fs/promises";
import { nodeWorkerFactory } from "@karst/os/node";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NfExecutionProfile } from "@karst/nf-core";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { projectShape } from "@karst/db/shape";

import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import {
  ModuleExecutor,
  type FloatingRejection,
  type ProgramActivationFault,
  type ModuleExecutorOptions,
} from "../src/module-executor.js";
import {
  admitSelectedArtifactForServing,
  type AdmittedSelectedArtifact,
} from "../src/selected-artifact-admission.js";
import { TEST_EMITTER_ABI } from "./fixtures/test-emitter-abi.js";
import {
  interpretedRecordOf,
  interpretedRouteOf,
  NF_TEST_PROFILE,
  nfArtifact,
} from "./fixtures/nf.js";
import {
  PROGRAM_SERVER_PROFILE,
  programServerSuccessor,
  reissued,
  successorOf,
  updateOf,
  type ProgramServerFixture,
} from "./fixtures/program-server-successor.js";
import { nativeImage, REIMPORT_TENANT, type NativeImage } from "./fixtures/server-reimport.js";
import { serverInterpreterEnvironmentModulePath } from "../src/shared-server-bindings.js";
import { RequestMeter } from "../src/metering.js";
import { makeNowPin } from "../src/serve-helpers.js";
import { verifiedAssertionUser } from "../src/me-stage.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import { runMutationServe } from "../src/serve-runner.js";
import { PROGRAM_RELAXED_V1_PROFILES } from "../../project-service/src/program-assembly.js";

const TENANT = "tenant-program-runtime";
const NOW_MS = 1_704_067_200_000;
const EVENT = Object.freeze({
  url: "http://karst.test/_server",
  method: "POST",
  headers: [] as const,
});
const APP_PATH = "app/main.ts";
const PROGRAM_PATH = "program/panel.tsx";

/** The application's own server module, as its NF project sees it. */
const APP_SOURCE = `"use server";
export let count = 0;
export const marker = new Error("marker");
let saved: ((value: number) => number) | undefined;
export function bump(): number { count = count + 1; return count; }
export function boom(): number { throw marker; }
export function catches(fn: () => unknown): string {
  try { fn(); return "none"; } catch (error) { return error === marker ? "same" : "other"; }
}
export function applyEach(values: number[], fn: (value: number) => number): number[] { return values.map(fn); }
export function same(left: unknown, right: unknown): boolean { return left === right; }
export function remember(fn: (value: number) => number): boolean { saved = fn; return true; }
export function callSaved(value: number): number | null { return saved === undefined ? null : saved(value); }
export function later(fn: () => unknown): boolean { setTimeout(fn, 20); return true; }
export function soon(fn: () => unknown): boolean { queueMicrotask(fn); return true; }
// The served module returns a Promise that never settles.
export function hang(): number { return 0; }
export function block(ms: number): number { return ms; }
export function gone(): number { return 0; }
// Served: a Promise of the value after ms milliseconds, and the invocation's current user.
export function settle(value: number, ms: number): number { return value; }
export function whoami(): string | null { return null; }
// Served: a Promise released only by the openGate route; a crash the pending call observes.
export function gate(): number { return 0; }
export function openGate(): boolean { return true; }
export function explodePending(): boolean { return true; }
export function rejectFloating(): boolean { return true; }
export function reset(): boolean { return true; }
// Served: an async iterator of 1, 2, ..., each after ms; its return bumps the count.
export function ticks(ms: number): number[] { return [ms]; }
`;

/** The served module: the same exports except `gone`, which the image does not serve. */
const APP_JS = `"use server";
import { AsyncLocalStorage } from "node:async_hooks";
import { createCapabilityNamespace } from "../__karst/runtime.js";
const me = createCapabilityNamespace(["me"]);
export let count = 0;
export const marker = new Error("marker");
let saved;
export function bump() { count = count + 1; return count; }
export function boom() { throw marker; }
export function catches(fn) {
  try { fn(); return "none"; } catch (error) { return error === marker ? "same" : "other"; }
}
export function applyEach(values, fn) { return values.map(fn); }
export function same(left, right) { return left === right; }
export function remember(fn) { saved = fn; return true; }
export function callSaved(value) { return saved === undefined ? null : saved(value); }
export function later(fn) { setTimeout(fn, 20); return true; }
export function soon(fn) { queueMicrotask(fn); return true; }
export function hang() { return new Promise(() => undefined); }
export function block(ms) { const end = Date.now() + ms; while (Date.now() < end); return ms; }
export function settle(value, ms) { return new Promise((resolve) => setTimeout(() => resolve(value), ms)); }
export function whoami() { const user = me(); return user === null ? null : [user.id, user.name, user.email, Object.isFrozen(user)].join("|"); }
let release;
const gated = new Promise((resolve) => { release = resolve; });
export function gate() { return gated; }
export function openGate() { release(0); return true; }
// Crash the Worker while this invocation is pending, so the caller observes the crash itself: the
// timer runs outside every invocation's async context (taken at load), as a Worker fault would.
const outside = AsyncLocalStorage.snapshot();
export function explodePending() { outside(() => setTimeout(() => { throw new Error("unattributed timer failure"); }, 0)); return new Promise(() => undefined); }
export function rejectFloating() { Promise.reject(new Error("application rejection")); return true; }
export function ticks(ms) {
  let index = 0;
  return {
    [Symbol.asyncIterator]() { return this; },
    next() { index = index + 1; const value = index; return new Promise((resolve) => setTimeout(() => resolve({ value, done: false }), ms)); },
    return() { bump(); return Promise.resolve({ done: true }); },
  };
}
// Test control: the shared executor returns the module to its loaded state between cases.
export function reset() { count = 0; saved = undefined; return true; }
`;

const LIVE = ["count", "marker"];

function programSource(localStart: number): string {
  return `import { applyEach, boom, bump, catches, count, marker, remember, same } from "../app/main";
let local = ${localStart};
const factor = 3;
export function tick() { "use server"; local = local + 1; return [local, bump(), count]; }
export function scaled(values: number[]) { "use server"; return applyEach(values, (value) => value * factor + local); }
export function stable() { "use server"; const callback = (value: number) => value; return same(callback, callback); }
export function caught() { "use server"; try { boom(); return "none"; } catch (error) { return error === marker; } }
export function passThrough() { "use server"; return catches(() => boom()); }
export function fail(message: string) { "use server"; throw new Error(message); }
export function keep() { "use server"; return remember((value) => value + local); }
export function echo(input: { name: string; tags: string[] }) { "use server"; return { greeting: "hi " + input.name, size: input.tags.length }; }
`;
}

const FAILING_SOURCE = `import { bump } from "../app/main";
const empty: { value: number } | undefined = undefined;
const broken = empty.value;
export function run() { "use server"; return broken + bump(); }
`;

/** Relaxed module initialization whose spread of a number raises an interpreter TypeError. */
const SPREAD_INIT_SOURCE = `const spread: unknown[] = [...(5 as any)];
export function run() { "use server"; return spread.length; }
`;

/** Callbacks that outlive their invocation, and a host Promise that never settles. */
const LATE_SOURCE = `import { bump, hang, later, soon } from "../app/main";
export function schedule() { "use server"; return later(() => 0); }
export function micro() { "use server"; return soon(() => 0); }
export function wait() { "use server"; return hang(); }
export function tick() { "use server"; return bump(); }
`;

/** Module initialization whose host calls run interpreted callbacks. */
const INIT_CALLBACK_SOURCE = `import { applyEach, remember } from "../app/main";
const doubled = applyEach([1, 2], (value) => value * 2);
const listed = Array.from(Object.entries({ a: 1, b: 2 }), ([key, value]) => key + value);
const kept = remember((value) => value + 1);
export function run() { "use server"; return [doubled, listed, kept]; }
`;

/** Server module initialization that outlasts a short activation deadline in host code. */
const SLOW_INIT_SOURCE = `import { block } from "../app/main";
const waited = block(400);
export function run() { "use server"; return waited; }
`;

/** JSX in a server-owned helper: normalization refuses JSX only when a server function returns it. */
const JSX_SOURCE = `function view() { return <b>server</b>; }
export function page() { "use server"; const node = view(); return node === undefined; }
`;

/** A library package import the image links, which the server runtime does not bind yet. */
const PACKAGE_SOURCE = `import { stringify } from "yaml";
export function dump() { "use server"; return stringify({ a: 1 }); }
`;

const assertionSigner = createUserAssertionSigner("program-server-runtime");
/** A `me` as a request's verified assertion makes one: a program call projects only such a value. */
function verifiedMe(sub: string) {
  const now = Date.now();
  const name = sub.charAt(0).toUpperCase() + sub.slice(1);
  const token = assertionSigner.mint(
    {
      sub,
      sid: `session-${sub}`,
      name,
      email: `${sub}@example.test`,
      platformRole: null,
      roles: [],
    },
    now,
  );
  return verifiedAssertionUser(
    token,
    createUserAssertionVerifier(assertionSigner.verification),
    now,
  )!;
}

/** Statement-level await in server roots. */
const ASYNC_SOURCE = `import { applyEach, bump, remember, settle, whoami } from "../app/main";
let local = 0;
export async function across(ms: number) {
  "use server";
  const before = whoami();
  const first = await settle(1, ms);
  const mapped = applyEach([first, 2], (value) => value * 10);
  const second = await settle(2, ms);
  return [before, whoami(), mapped, first + second];
}
export async function plain() { "use server"; return 5; }
export function direct() { "use server"; const pending = plain(); return typeof pending.then; }
export async function stepped(ms: number) {
  "use server";
  let total = 0;
  for (const value of [1, 2, 3]) {
    const settled = await settle(value, ms);
    total = total + settled;
  }
  return total;
}
export async function slow(ms: number) {
  "use server";
  await settle(0, ms);
  local = local + 1;
  return bump();
}
async function background(ms: number) {
  await settle(0, ms);
  local = local + 1;
  bump();
}
export function detach(ms: number) { "use server"; background(ms); return "started"; }
export function continued(ms: number) { "use server"; return settle(3, ms).then((value) => value + local); }
export async function keepAfter() { "use server"; await settle(0, 0); return remember((value) => value + 1); }
export function readLocal() { "use server"; return local; }
`;

/** `for await` over an application iterator, awaited and detached. */
const FOR_AWAIT_SOURCE = `import { ticks } from "../app/main";
let seen = 0;
export async function loop(ms: number) {
  "use server";
  for await (const value of ticks(ms)) {
    seen = value;
    if (value === 2) break;
  }
  return seen;
}
async function background(ms: number) {
  for await (const value of ticks(ms)) {
    seen = value;
    break;
  }
}
export function detach(ms: number) { "use server"; background(ms); return "started"; }
`;

/** Authored rejections nobody handles: an async call's, before and after an await, and a `.then` derivative's. */
const LOOSE_SOURCE = `import { bump, settle } from "../app/main";
async function failNow() { throw new Error("failed now"); }
async function failLater() { await settle(0, 0); throw new Error("failed later"); }
export async function looseNow() { "use server"; failNow(); await settle(0, 100); return bump(); }
export async function looseLater() { "use server"; failLater(); await settle(0, 100); return bump(); }
export async function looseThen() {
  "use server";
  settle(0, 0).then(() => { throw new Error("failed then"); });
  await settle(0, 100);
  return bump();
}
export function looseAfter() { "use server"; failLater(); return "answered"; }
export function readOk() { "use server"; return "ok"; }
`;

/** Module initialization starting an async call whose continuation runs after initialization. */
const INIT_ASYNC_SOURCE = `import { bump, gate } from "../app/main";
async function warm() { await gate(); return bump(); }
const warming = warm();
export function readOk() { "use server"; return typeof warming.then; }
`;

/** One revision of a program whose `save` body differs between revisions and whose `load` does not. */
function revisionSource(tag: string): string {
  return `import { bump } from "../app/main";
export function load() { "use server"; return bump(); }
export function save(value: number) { "use server"; return "${tag}:" + value; }
`;
}

/** A loop whose fuel grows with `n`, and a loop whose host work outlasts any deadline. */
const BUDGET_SOURCE = `export function countDown(n: number) {
  "use server";
  let remaining = n;
  while (remaining > 0) remaining = remaining - 1;
  return remaining;
}
export function heavy() {
  "use server";
  const pattern = new RegExp("^(a+)+$");
  while (true) pattern.test("aaaaaaaaaaaaaaaaaaaa!");
}
`;

const MISSING_EXPORT_SOURCE = `import { gone } from "../app/main";
export function run() { "use server"; return gone(); }
`;

const NATIVE_QUERY_SOURCE = `import { query } from "@solidjs/router";
import { bump } from "../app/main";
export const observed = query(bump, "observed");
export function label() { "use server"; return "r"; }
`;

function route(name: string, params: readonly string[] = []): RouteEntry {
  return Object.freeze({
    path: name,
    handler: Object.freeze({
      kind: "module" as const,
      module: "app/main.js",
      export: name,
      id: `nf:decl:${name}@base`,
    }),
    envelope: Object.freeze({ name, effects: Object.freeze([]) }),
    params: Object.freeze([...params]),
    projectionVersion: 1,
  });
}

function artifact(
  v: string,
  serverPackages: readonly string[] = [],
  routerBridge = false,
  extraServerModules: Readonly<Record<string, string>> = {},
): VersionArtifact {
  return Object.freeze({
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: Object.freeze([
      route("bump"),
      route("callSaved", ["value"]),
      route("openGate"),
      route("explodePending"),
      route("rejectFloating"),
      route("reset"),
    ]),
    residue: Object.freeze([]),
    serverModules: Object.freeze({
      "app/main.js": APP_JS,
      "__karst/db-schema.js": "export {};\n",
      ...(routerBridge
        ? {
            [serverInterpreterEnvironmentModulePath("@solidjs/router")]:
              "export function query(source) { return source; }\n",
          }
        : {}),
      ...extraServerModules,
    }),
    serverPackages: Object.freeze([...serverPackages]),
    ...(serverPackages.length === 0 ? {} : { serverPackageIdentity: "test-dependency-state" }),
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new Uint8Array(),
  });
}

interface SourceImage {
  readonly v: string;
  readonly artifact: VersionArtifact;
  readonly selected: AdmittedSelectedArtifact;
  readonly releaseImageId: string;
}

async function sourceImage(
  v: string,
  serverPackages: readonly string[] = [],
  routerBridge = false,
  extraServerModules: Readonly<Record<string, string>> = {},
): Promise<SourceImage> {
  const value = artifact(v, serverPackages, routerBridge, extraServerModules);
  const releaseImageId = await releaseImageIdOfArtifact(value);
  const selected = await admitSelectedArtifactForServing({
    artifact: value,
    authority: {
      releaseImageId,
      // A server package needs an exact installed runtime material identity.
      ...(serverPackages.length === 0
        ? {}
        : { runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` }),
    },
  });
  return { v, artifact: value, selected, releaseImageId };
}

const roots: string[] = [];
const executors: ModuleExecutor[] = [];

afterEach(async () => {
  // Claim this test's executors and roots before any await: a disposal that
  // outlives the hook must never remove a later test's root.
  const own = executors.splice(0);
  const ownRoots = roots.splice(0);
  await Promise.all(own.map((executor) => executor.disposeAll()));
  await Promise.all(ownRoots.map((root) => rm(root, { recursive: true, force: true })));
});

/** Records program faults; `count(n)` resolves once `n` were reported. */
function faultLog() {
  const faults: ProgramActivationFault[] = [];
  const waiters: { readonly n: number; readonly resolve: () => void }[] = [];
  return {
    faults,
    onProgramFault(fault: ProgramActivationFault): void {
      faults.push(fault);
      for (const waiter of waiters.filter((candidate) => faults.length >= candidate.n)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
    count(n: number): Promise<void> {
      return faults.length >= n
        ? Promise.resolve()
        : new Promise((resolve) => waiters.push({ n, resolve }));
    },
  };
}

async function executorFor(
  options: Partial<
    Pick<
      ModuleExecutorOptions,
      | "deadlineMs"
      | "disposeWaitMs"
      | "watchdogGraceMs"
      | "onProgramFault"
      | "onFloatingRejection"
      | "contextMode"
      | "bundlerProvider"
      | "holdProgramSource"
      | "projectEnvironmentNames"
      | "workerFactory"
    >
  > = {},
): Promise<ModuleExecutor> {
  const root = await mkdtemp(join(tmpdir(), "karst-program-runtime-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: TENANT,
    deadlineMs: 20_000,
    disposeWaitMs: 10_000,
    ...options,
  });
  executors.push(executor);
  return executor;
}

/**
 * One default-option executor with image v1 loaded, shared by every case that
 * neither crashes nor disposes its Worker nor needs other executor options.
 * Each case starts from `reset` (application `count` 0, no saved callback) and
 * routes program faults to its own log. Activations are per case.
 */
let shared:
  | Promise<{
      readonly executor: ModuleExecutor;
      readonly image: SourceImage;
      readonly root: string;
    }>
  | undefined;
let sharedFaultSink: ((fault: ProgramActivationFault) => void) | undefined;

async function sharedRuntime(
  onProgramFault?: (fault: ProgramActivationFault) => void,
): Promise<{ readonly executor: ModuleExecutor; readonly image: SourceImage }> {
  shared ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-program-runtime-shared-"));
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: TENANT,
      deadlineMs: 20_000,
      disposeWaitMs: 10_000,
      onProgramFault: (fault) => sharedFaultSink?.(fault),
    });
    const image = await sourceImage("v1");
    await load(executor, image);
    return { executor, image, root };
  })();
  const { executor, image } = await shared;
  sharedFaultSink = onProgramFault;
  expect(await base(executor, image, "reset")).toBe(true);
  return { executor, image };
}

afterAll(async () => {
  if (shared === undefined) return;
  const { executor, root } = await shared;
  await executor.disposeAll();
  await rm(root, { recursive: true, force: true });
});

async function load(
  executor: ModuleExecutor,
  image: SourceImage,
  immediatePredecessorImageKey?: string,
): Promise<void> {
  await executor.activateVersion(
    image.releaseImageId,
    image.artifact.serverModules,
    image.artifact.routes,
    image.artifact.serverPackages,
    image.v,
    undefined,
    image.selected,
    immediatePredecessorImageKey,
  );
}

function envelope(
  image: SourceImage,
  source: string,
  programRevisionId: `mpr1_b3:${string}` = `mpr1_b3:${"1".repeat(32)}`,
  profile: typeof PROGRAM_SERVER_PROFILE = PROGRAM_SERVER_PROFILE,
): Promise<ProgramServerFixture> {
  return programServerSuccessor({
    selected: image.selected,
    appFiles: [{ path: APP_PATH, source: APP_SOURCE }],
    programPath: PROGRAM_PATH,
    programSource: source,
    live: LIVE,
    programRevisionId,
    profile,
  });
}

/** The fixture profile with other committed resources. */
function profileWith(resources: {
  readonly activationDeadlineMs?: number;
  readonly activationFuel?: number;
  readonly invocationDeadlineMs?: number;
}): typeof PROGRAM_SERVER_PROFILE {
  const { activationResources, invocationResources } = PROGRAM_SERVER_PROFILE;
  return {
    ...PROGRAM_SERVER_PROFILE,
    activationResources: {
      ...activationResources,
      deadlineMs: resources.activationDeadlineMs ?? activationResources.deadlineMs,
      fuel: resources.activationFuel ?? activationResources.fuel,
    },
    invocationResources: {
      ...invocationResources,
      deadlineMs: resources.invocationDeadlineMs ?? invocationResources.deadlineMs,
    },
  };
}

async function until(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolveWait) => setTimeout(resolveWait, 5));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/** Settles `promise` to its rejection, or fails if it fulfills. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

function base(
  executor: ModuleExecutor,
  image: SourceImage,
  name: string,
  args: readonly unknown[] = [],
) {
  return executor.invoke(image.releaseImageId, `nf:decl:${name}@base`, args, { event: EVENT });
}

function call(
  executor: ModuleExecutor,
  fixture: ProgramServerFixture,
  name: string,
  args: readonly unknown[] = [],
) {
  const entryId = fixture.entries.get(name);
  if (entryId === undefined) throw new Error(`fixture has no server entry ${name}`);
  return executor.invokeProgram(fixture.binding.activationId, entryId, args, { nowMs: NOW_MS });
}

async function value(result: Promise<{ readonly value: unknown }>): Promise<unknown> {
  return (await result).value;
}

function coded(code: string, reason: string) {
  return expect.objectContaining({
    code,
    repair: expect.objectContaining({ params: expect.objectContaining({ reason }) }),
  });
}

describe("Program server activation in the source image's Worker", () => {
  it("keeps an authentic native query source fenced through deadline, update and retirement", async () => {
    const image = await sourceImage("v1", [], true);
    const executor = await executorFor({ disposeWaitMs: 50 });
    await load(executor, image);
    const r = await envelope(
      image,
      NATIVE_QUERY_SOURCE,
      `mpr1_b3:${"a".repeat(32)}`,
      profileWith({ activationDeadlineMs: 150, invocationDeadlineMs: 100 }),
    );
    expect(r.binding.querySources).toHaveLength(1);
    const querySourceId = r.binding.querySources[0]!.querySourceId;
    const unknownSourceId = `b3:${"0".repeat(32)}`;
    const activated = await executor.activateProgram(r.bytes);
    expect(activated.querySourceIds).toEqual([querySourceId]);

    let ran = false;
    await expect(
      executor.invokeProgramNativeQuery(
        r.binding.activationId,
        unknownSourceId,
        [],
        { nowMs: NOW_MS },
        async () => {
          ran = true;
          return 1;
        },
      ),
    ).rejects.toMatchObject({
      code: "KST_PROGRAM_DISPATCH_REFUSED",
      reason: "unknown-entry",
      repair: {
        params: {
          reason: "unknown-entry",
          activationId: r.binding.activationId,
          querySourceId: unknownSourceId,
        },
      },
    });
    expect(ran).toBe(false);

    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finish!: (value: number) => void;
    const held = new Promise<number>((resolve) => {
      finish = resolve;
    });
    const pending = executor.invokeProgramNativeQuery(
      r.binding.activationId,
      querySourceId,
      [],
      { nowMs: NOW_MS },
      async () => {
        started();
        return held;
      },
    );
    await entered;
    await expect(pending).rejects.toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED" });

    const t = await updateEnvelope(
      image,
      NATIVE_QUERY_SOURCE.replace('return "r"', 'return "t"'),
      `mpr1_b3:${"b".repeat(32)}`,
      r.binding.activationId,
      profileWith({ activationDeadlineMs: 150, invocationDeadlineMs: 100 }),
    );
    await expect(executor.updateProgram(updateOf(t, r))).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
      reason: "invocation-in-flight",
    });
    finish(1);
    const updated = await executor.updateProgram(updateOf(t, r));
    expect(updated.programRevisionId).toBe(t.binding.programRevisionId);
    expect(updated.querySourceIds).toEqual([querySourceId]);

    let secondStart!: () => void;
    const secondEntered = new Promise<void>((resolve) => {
      secondStart = resolve;
    });
    let secondFinish!: (value: number) => void;
    const secondHeld = new Promise<number>((resolve) => {
      secondFinish = resolve;
    });
    const retiringCall = executor.invokeProgramNativeQuery(
      r.binding.activationId,
      querySourceId,
      [],
      { nowMs: NOW_MS },
      async () => {
        secondStart();
        return secondHeld;
      },
    );
    await secondEntered;
    await executor.retireProgram(r.binding.activationId);
    secondFinish(2);
    await expect(retiringCall).rejects.toMatchObject({
      code: "KST_PROGRAM_DISPATCH_REFUSED",
      reason: "abandoned-in-flight",
    });
  });
  it("runs helpers, live bindings, callbacks, exceptions and results through exact entries", async () => {
    const { executor, image } = await sharedRuntime();
    const a = await envelope(image, programSource(0));
    const activation = await executor.activateProgram(a.bytes);
    expect(activation).toMatchObject({
      activationId: a.binding.activationId,
      programRevisionId: a.binding.programRevisionId,
      sourceReleaseImageId: image.releaseImageId,
      pinnedReleaseImageId: image.releaseImageId,
      binding: "exact",
    });
    expect([...activation.entryIds].sort()).toEqual([...a.entries.values()].sort());

    // Server helper and live binding: `count` is read at use, not snapshotted.
    expect(await value(call(executor, a, "tick"))).toEqual([1, 1, 1]);
    expect(await base(executor, image, "bump")).toBe(2);
    expect(await value(call(executor, a, "tick"))).toEqual([2, 3, 3]);
    // A callback crosses to the helper and re-enters inside the same invocation.
    expect(await value(call(executor, a, "scaled", [[1, 2]]))).toEqual([5, 8]);
    expect(await value(call(executor, a, "stable"))).toBe(true);
    // Exception identity: a host throw reaches the
    // interpreted catch as the same object, and passes an interpreted callback
    // back to the host as the same object.
    expect(await value(call(executor, a, "caught"))).toBe(true);
    expect(await value(call(executor, a, "passThrough"))).toBe("same");
    await expect(call(executor, a, "fail", ["authored failure"])).rejects.toMatchObject({
      message: "authored failure",
    });
    // Request and result: plain data in, plain data out, with exact meters.
    const echoed = await call(executor, a, "echo", [{ name: "ada", tags: ["x", "y"] }]);
    expect(echoed.value).toEqual({ greeting: "hi ada", size: 2 });
    expect(echoed.meters.fuelUsed).toBeGreaterThan(0);

    // A retained callback outside its invocation refuses; after retirement it is stale.
    expect(await value(call(executor, a, "keep"))).toBe(true);
    await expect(base(executor, image, "callSaved", [1])).rejects.toMatchObject({
      code: "KST_CALLABLE_OUTSIDE_INVOCATION",
      repair: { id: "read-during-invocation", params: { reason: "no-invocation" } },
    });
    await executor.retireProgram(a.binding.activationId);
    await expect(base(executor, image, "callSaved", [1])).rejects.toMatchObject({
      code: "KST_CALLABLE_HANDLE_INVALID",
      reason: "retired-instance",
    });
    // Stale and unknown dispatch identities refuse before the Worker.
    await expect(call(executor, a, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    await expect(
      executor.invokeProgram(globalThis.crypto.randomUUID(), "entry", [], { nowMs: NOW_MS }),
    ).rejects.toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"));
    // The source image's modules are untouched by the retirement.
    expect(await base(executor, image, "bump")).toBe(4);
  });

  it("runs a program server invocation under 100,000 fuel and ends a host-heavy loop at its deadline", async () => {
    const { executor, image } = await sharedRuntime();
    const program = await envelope(
      image,
      BUDGET_SOURCE,
      undefined,
      PROGRAM_RELAXED_V1_PROFILES.server,
    );
    await executor.activateProgram(program.bytes);
    const fits = await call(executor, program, "countDown", [5_000]);
    expect(fits.value).toBe(0);
    expect(fits.meters.fuelUsed).toBeGreaterThan(10_000);
    // A loop application code would finish refuses at the program's budget.
    await expect(call(executor, program, "countDown", [50_000])).rejects.toMatchObject({
      code: "KST_FUEL_EXHAUSTED",
    });
    await executor.retireProgram(program.binding.activationId);

    // A host-heavy loop spends little fuel per iteration: the deadline (25 ms for the
    // production 5 s) ends it, KST_SERVER_DEADLINE_EXCEEDED.
    const { invocationResources } = PROGRAM_RELAXED_V1_PROFILES.server;
    const short = await envelope(image, BUDGET_SOURCE, `mpr1_b3:${"2".repeat(32)}`, {
      ...PROGRAM_RELAXED_V1_PROFILES.server,
      invocationResources: { ...invocationResources, deadlineMs: 25 },
    });
    await executor.activateProgram(short.bytes);
    await expect(call(executor, short, "heavy")).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
      fault: "user",
    });
    await executor.retireProgram(short.binding.activationId);
  });

  it("gives two revisions one shared ESM module instance and separate program locals", async () => {
    const { executor, image } = await sharedRuntime();
    const first = await envelope(image, programSource(0), `mpr1_b3:${"1".repeat(32)}`);
    const second = await envelope(image, programSource(100), `mpr1_b3:${"2".repeat(32)}`);
    const one = await executor.activateProgram(first.bytes);
    const two = await executor.activateProgram(second.bytes);
    expect(one.programInstanceId).not.toBe(two.programInstanceId);

    expect(await value(call(executor, first, "tick"))).toEqual([1, 1, 1]);
    expect(await value(call(executor, second, "tick"))).toEqual([101, 2, 2]);
    expect(await value(call(executor, first, "tick"))).toEqual([2, 3, 3]);
    // The source image's module writes the same module state both revisions read.
    expect(await base(executor, image, "bump")).toBe(4);
    expect(await value(call(executor, second, "tick"))).toEqual([102, 5, 5]);

    // Disposing one activation releases only its own pin and instance.
    await executor.retireProgram(first.binding.activationId);
    await expect(call(executor, first, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect(await value(call(executor, second, "tick"))).toEqual([103, 6, 6]);
    expect(await base(executor, image, "bump")).toBe(7);
    await executor.retireProgram(second.binding.activationId);
  });

  it("keys entries by declaration content: a client holding R's id reaches R's body, never T's", async () => {
    const { executor, image } = await sharedRuntime();
    const r = await envelope(image, revisionSource("r"), `mpr1_b3:${"8".repeat(32)}`);
    const t = await envelope(image, revisionSource("t"), `mpr1_b3:${"9".repeat(32)}`);
    // Only the changed body gets a new entry id.
    expect(t.entries.get("load")).toBe(r.entries.get("load"));
    expect(t.entries.get("save")).not.toBe(r.entries.get("save"));
    await executor.activateProgram(r.bytes);
    await executor.activateProgram(t.bytes);

    expect(await value(call(executor, r, "save", [1]))).toBe("r:1");
    expect(await value(call(executor, t, "save", [1]))).toBe("t:1");
    // R's id names no entry of T: there is no name fallback to T's body.
    await expect(
      executor.invokeProgram(t.binding.activationId, r.entries.get("save")!, [1], {
        nowMs: NOW_MS,
      }),
    ).rejects.toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"));
    // The unchanged entry answers under its one id in both activations.
    expect(await value(call(executor, r, "load"))).toBe(1);
    expect(await value(call(executor, t, "load"))).toBe(2);
    await executor.retireProgram(r.binding.activationId);
    await executor.retireProgram(t.binding.activationId);
  });

  it("refuses arguments JSON cannot carry exactly before the entry runs (KST_PROGRAM_CALL_VALUE_NOT_JSON)", async () => {
    const { executor, image } = await sharedRuntime();
    const a = await envelope(image, programSource(0));
    await executor.activateProgram(a.bytes);
    await expect(
      call(executor, a, "echo", [{ name: "ada", tags: [new Map()] }]),
    ).rejects.toMatchObject({
      code: "KST_PROGRAM_CALL_VALUE_NOT_JSON",
      fault: "user",
      repair: {
        id: "resubmit-program",
        params: {
          reason: "argument-not-json",
          activationId: a.binding.activationId,
          entryId: a.entries.get("echo"),
          path: "$[0].tags[0]",
        },
      },
    });
    // Nothing ran: the entry's first call still sees fresh state.
    expect(await value(call(executor, a, "tick"))).toEqual([1, 1, 1]);
    await executor.retireProgram(a.binding.activationId);
  });

  it("runs callbacks a host call makes during module initialization on the activation frame", async () => {
    const { executor, image } = await sharedRuntime();
    const init = await envelope(image, INIT_CALLBACK_SOURCE);
    await executor.activateProgram(init.bytes);
    expect(await value(call(executor, init, "run"))).toEqual([[2, 4], ["a1", "b2"], true]);
    // The initialization frame drained with initialization: a callback kept then refuses later.
    await expect(base(executor, image, "callSaved", [1])).rejects.toMatchObject({
      code: "KST_CALLABLE_OUTSIDE_INVOCATION",
      repair: { id: "read-during-invocation", params: { reason: "no-invocation" } },
    });
    await executor.retireProgram(init.binding.activationId);
  });

  it("disposes a failed candidate without touching the source image or a predecessor", async () => {
    const { executor, image } = await sharedRuntime();
    const predecessor = await envelope(image, programSource(0));
    await executor.activateProgram(predecessor.bytes);
    expect(await value(call(executor, predecessor, "tick"))).toEqual([1, 1, 1]);

    const failing = await envelope(image, FAILING_SOURCE, `mpr1_b3:${"3".repeat(32)}`);
    await expect(executor.activateProgram(failing.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "initialization-threw",
      repair: {
        id: "resubmit-program",
        // KST_INTERPRETED_FORM_UNSUPPORTED: the runtime type error `empty.value` raises during module initialization.
        params: {
          reason: "initialization-threw",
          activationId: failing.binding.activationId,
          programRevisionId: failing.binding.programRevisionId,
          causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
        },
      },
    });
    // Nothing was published for the failed candidate.
    await expect(
      executor.invokeProgram(failing.binding.activationId, failing.entries.get("run")!, [], {
        nowMs: NOW_MS,
      }),
    ).rejects.toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"));
    expect(await base(executor, image, "bump")).toBe(2);
    expect(await value(call(executor, predecessor, "tick"))).toEqual([2, 3, 3]);
    await executor.retireProgram(predecessor.binding.activationId);
  });

  it("reports an uncaught interpreter-raised TypeError at initialization by its origin's code", async () => {
    const { executor, image } = await sharedRuntime();
    const failing = await envelope(image, SPREAD_INIT_SOURCE, `mpr1_b3:${"4".repeat(32)}`);
    // The program threw a realm TypeError; KST_PROGRAM_SERVER_INIT_FAILED names the interpreter code it carries.
    await expect(executor.activateProgram(failing.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "initialization-threw",
      repair: {
        params: { reason: "initialization-threw", causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED" },
      },
    });
  });

  it("refuses at instantiation: a missing export, a reused activation id and a missed deadline", async () => {
    const { executor, image } = await sharedRuntime();

    // The program's project exports `gone`; the pinned image does not serve it.
    const missing = await envelope(image, MISSING_EXPORT_SOURCE);
    await expect(executor.activateProgram(missing.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_EXTERNAL_BINDING_MISSING",
      reason: "export-missing",
      repair: { params: { reason: "export-missing", module: APP_PATH, export: "gone" } },
    });

    const a = await envelope(image, programSource(0));
    await executor.activateProgram(a.bytes);
    // A reused id refuses in the parent owner, including the id of a failed attempt.
    for (const bytes of [a.bytes, missing.bytes]) {
      await expect(executor.activateProgram(bytes)).rejects.toMatchObject({
        code: "KST_PROGRAM_SERVER_BINDING_REFUSED",
        reason: "activation-reused",
      });
    }
    // Concurrent activations under one id: exactly one proceeds.
    const shared = reissued(a);
    const racing = await Promise.allSettled([
      executor.activateProgram(shared),
      executor.activateProgram(shared),
    ]);
    expect(racing.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);

    const late = await programServerSuccessor({
      selected: image.selected,
      appFiles: [{ path: APP_PATH, source: APP_SOURCE }],
      programPath: PROGRAM_PATH,
      programSource: programSource(0),
      live: LIVE,
      profile: {
        ...PROGRAM_SERVER_PROFILE,
        activationResources: { ...PROGRAM_SERVER_PROFILE.activationResources, deadlineMs: 0 },
      },
    });
    await expect(executor.activateProgram(late.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "deadline-exceeded",
    });
    // A source image this executor does not serve.
    const foreign = await sourceImage("v9");
    const unserved = await envelope(foreign, programSource(0));
    await expect(executor.activateProgram(unserved.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_ACTIVATION_NOT_STARTED",
      reason: "source-image-not-loaded",
    });
    expect(await value(call(executor, a, "tick"))).toEqual([1, 1, 1]);
    const raced = racing.find((result) => result.status === "fulfilled");
    if (raced?.status === "fulfilled") await executor.retireProgram(raced.value.activationId);
    await executor.retireProgram(a.binding.activationId);
  });

  it("binds an unchanged-execution alias and pins the generation until its activation retires", async () => {
    const v1 = await sourceImage("v1");
    const v2 = await sourceImage("v2");
    expect(v2.releaseImageId).not.toBe(v1.releaseImageId);
    const executor = await executorFor();
    await load(executor, v1);
    // v2 has the same server execution: the live generation serves it as an alias.
    await load(executor, v2, v1.releaseImageId);
    const a = await envelope(v2, programSource(0));
    const activation = await executor.activateProgram(a.bytes);
    expect(activation).toMatchObject({
      sourceReleaseImageId: v2.releaseImageId,
      pinnedReleaseImageId: v1.releaseImageId,
      binding: "unchanged-execution-alias",
    });
    expect(await value(call(executor, a, "tick"))).toEqual([1, 1, 1]);

    // Releasing both aliases starts final disposal; the live activation pins it.
    await executor.disposeVersion(v1.releaseImageId);
    let disposed = false;
    const disposal = executor.disposeVersion(v2.releaseImageId).then(() => {
      disposed = true;
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    expect(disposed).toBe(false);
    expect(await value(call(executor, a, "tick"))).toEqual([2, 2, 2]);
    await executor.retireProgram(a.binding.activationId);
    await disposal;
    expect(disposed).toBe(true);
  });

  it("bounds the pin by the disposal wait, and a restart issues fresh instance ids", async () => {
    const image = await sourceImage("v1");
    const first = await executorFor({ disposeWaitMs: 300 });
    await load(first, image);
    const a = await envelope(image, programSource(0));
    const before = await first.activateProgram(a.bytes);
    const started = Date.now();
    await first.disposeVersion(image.releaseImageId);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    await expect(call(first, a, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );

    // Restart: a new executor knows no earlier activation and mints fresh ids.
    const second = await executorFor();
    await load(second, image);
    await expect(call(second, a, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"),
    );
    const after = await second.activateProgram(reissued(a));
    expect(after.programInstanceId).not.toBe(before.programInstanceId);
    expect(
      await second.invokeProgram(after.activationId, a.entries.get("tick")!, [], { nowMs: NOW_MS }),
    ).toMatchObject({ value: [1, 1, 1] });
    await second.retireProgram(after.activationId);
  });
});

/** Server calls that block in host code, for the parent watchdog. */
const SPIN_SOURCE = `import { block } from "../app/main";
export function spin(ms: number) { "use server"; return block(ms); }
`;

/** Records every hold the executor takes and every release call on it. */
function holdLog() {
  const holds: { readonly image: string; releases: number }[] = [];
  const control = { refuse: false, fault: undefined as Error | undefined };
  return {
    holds,
    control,
    holdProgramSource(image: string) {
      if (control.fault !== undefined) throw control.fault;
      if (control.refuse) return undefined;
      const hold = { image, releases: 0 };
      holds.push(hold);
      return {
        release: () => {
          hold.releases += 1;
        },
      };
    },
    /** Holds not yet released. */
    live: () => holds.filter((hold) => hold.releases === 0).length,
    /** Every hold was released, and exactly once. */
    releasedOnce: () => holds.every((hold) => hold.releases === 1),
  };
}

describe("Program source-image hold", () => {
  it("releases each hold exactly once however the activation ends", async () => {
    const { onProgramFault, count } = faultLog();
    const log = holdLog();
    const image = await sourceImage("v1");
    const executor = await executorFor({
      onProgramFault,
      holdProgramSource: log.holdProgramSource,
    });
    await load(executor, image);

    const live = await envelope(image, programSource(0), `mpr1_b3:${"a".repeat(32)}`);
    await executor.activateProgram(live.bytes);
    expect(log.holds.map((hold) => hold.image)).toEqual([image.releaseImageId]);
    expect(log.live()).toBe(1);
    // A candidate whose initialization throws, and one past its activation deadline.
    const failing = await envelope(image, FAILING_SOURCE, `mpr1_b3:${"b".repeat(32)}`);
    await expect(executor.activateProgram(failing.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
    });
    const slow = await envelope(
      image,
      SLOW_INIT_SOURCE,
      `mpr1_b3:${"9".repeat(32)}`,
      profileWith({ activationDeadlineMs: 200 }),
    );
    await expect(executor.activateProgram(slow.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "deadline-exceeded",
    });
    expect(log.holds).toHaveLength(3);
    expect(log.live()).toBe(1);
    // An activation the Worker retired on its own.
    const late = await envelope(image, LATE_SOURCE, `mpr1_b3:${"c".repeat(32)}`);
    await executor.activateProgram(late.bytes);
    expect(await value(call(executor, late, "schedule"))).toBe(true);
    await count(1);
    expect(log.live()).toBe(1);
    // Retirement, then a second retirement of the same id.
    await executor.retireProgram(live.binding.activationId);
    await expect(executor.retireProgram(live.binding.activationId)).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect(log.holds).toHaveLength(4);
    expect(log.releasedOnce()).toBe(true);

    // An image the serving state takes no hold on activates nothing.
    log.control.refuse = true;
    const refused = await envelope(image, programSource(0), `mpr1_b3:${"d".repeat(32)}`);
    await expect(executor.activateProgram(refused.bytes)).rejects.toEqual(
      coded("KST_PROGRAM_ACTIVATION_NOT_STARTED", "source-image-not-loaded"),
    );
    await expect(call(executor, refused, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    // Any other hold failure (a serving machine fault) propagates as itself.
    const fault = Object.assign(new Error("serving machine stopped"), {
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    log.control.fault = fault;
    const faulted = await envelope(image, programSource(0), `mpr1_b3:${"e".repeat(32)}`);
    await expect(executor.activateProgram(faulted.bytes)).rejects.toBe(fault);
    expect(log.holds).toHaveLength(4);
    expect(await base(executor, image, "bump")).toBe(1);
  });

  it("releases the holds of a generation that crashed or its watchdog retired", async () => {
    const log = holdLog();
    const image = await sourceImage("v1");
    const executor = await executorFor({ holdProgramSource: log.holdProgramSource });
    await load(executor, image);
    const a = await envelope(image, programSource(0), `mpr1_b3:${"e".repeat(32)}`);
    const b = await envelope(image, programSource(0), `mpr1_b3:${"f".repeat(32)}`);
    await executor.activateProgram(a.bytes);
    await executor.activateProgram(b.bytes);
    expect(executor.programActivations().map((row) => row.activationId)).toEqual([
      a.binding.activationId,
      b.binding.activationId,
    ]);
    await expect(base(executor, image, "explodePending")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    expect(log.holds).toHaveLength(2);
    expect(log.releasedOnce()).toBe(true);
    expect(executor.programActivations()).toEqual([]);

    // A synchronous hang in host code past the invocation deadline: the parent watchdog retires the Worker.
    const watched = await executorFor({
      deadlineMs: 300,
      watchdogGraceMs: 50,
      holdProgramSource: log.holdProgramSource,
    });
    await load(watched, image);
    const spin = await envelope(
      image,
      SPIN_SOURCE,
      `mpr1_b3:${"0".repeat(32)}`,
      profileWith({ invocationDeadlineMs: 300 }),
    );
    await watched.activateProgram(spin.bytes);
    expect(log.live()).toBe(1);
    await expect(call(watched, spin, "spin", [3_000])).rejects.toMatchObject({
      code: expect.stringMatching(
        /^(?:KST_SERVER_DEADLINE_EXCEEDED|KST_SERVER_MODULE_UNAVAILABLE)$/u,
      ),
    });
    expect(log.holds).toHaveLength(3);
    expect(log.releasedOnce()).toBe(true);
  });

  it("closeProgram waits for a starting activation, retires every activation and refuses new ones", async () => {
    const log = holdLog();
    const image = await sourceImage("v1");
    const executor = await executorFor({ holdProgramSource: log.holdProgramSource });
    await load(executor, image);
    const a = await envelope(image, programSource(0), `mpr1_b3:${"1".repeat(32)}`);
    const starting = await envelope(image, SLOW_INIT_SOURCE, `mpr1_b3:${"2".repeat(32)}`);
    await executor.activateProgram(a.bytes);
    // Holding its hold, not yet published when shutdown begins.
    const pending = executor.activateProgram(starting.bytes);
    await until(() => log.holds.length === 2);
    await executor.closeProgram();
    expect(await pending).toMatchObject({ activationId: starting.binding.activationId });
    expect(log.holds).toHaveLength(2);
    expect(log.releasedOnce()).toBe(true);
    const late = await envelope(image, programSource(0), `mpr1_b3:${"3".repeat(32)}`);
    await expect(executor.activateProgram(late.bytes)).rejects.toEqual(
      coded("KST_PROGRAM_ACTIVATION_NOT_STARTED", "source-image-retiring"),
    );
  });
});

describe("Program server await", () => {
  it("keeps the invocation frame across segments and returns an async root's Promise", async () => {
    const { executor, image } = await sharedRuntime();
    const a = await envelope(image, ASYNC_SOURCE);
    await executor.activateProgram(a.bytes);
    const entry = (name: string) => a.entries.get(name)!;

    // Request and current user survive both awaits; a host callback after an
    // await re-enters on the same invocation frame.
    const across = await executor.invokeProgram(a.binding.activationId, entry("across"), [5], {
      nowMs: NOW_MS,
      currentUser: verifiedMe("ada"),
    });
    // The call projects the verified `me` to the three values, frozen in the Worker.
    expect(across.value).toEqual([
      "ada|Ada|ada@example.test|true",
      "ada|Ada|ada@example.test|true",
      [10, 20],
      3,
    ]);
    // An async root without await returns a Promise to a direct server caller,
    // and its settled value to the host.
    expect(await value(call(executor, a, "direct"))).toBe("function");
    expect(await value(call(executor, a, "plain"))).toBe(5);
    // A `.then` callback enters with the invocation frame too.
    expect(await value(call(executor, a, "continued", [5]))).toBe(3);

    // A callback retained after an await refuses once the invocation ended.
    expect(await value(call(executor, a, "keepAfter"))).toBe(true);
    await expect(base(executor, image, "callSaved", [1])).rejects.toMatchObject({
      code: "KST_CALLABLE_OUTSIDE_INVOCATION",
      repair: { id: "read-during-invocation", params: { reason: "no-invocation" } },
    });
    await executor.retireProgram(a.binding.activationId);
  });

  it("runs an inline site's reserved entry through the issued envelope", async () => {
    const { executor, image } = await sharedRuntime();
    const inline = await envelope(
      image,
      `import { bump, settle } from "../app/main";
const local = 7;
export function Panel(props: { id: number }) {
  return <button onClick={() => (async (n: number) => { "use server"; const step = await settle(n, 1); return [step, local, bump()]; })(props.id)}>x</button>;
}
`,
    );
    const name = [...inline.entries.keys()].find((candidate) =>
      candidate.startsWith("$karstInline_"),
    );
    expect(name).toMatch(/^\$karstInline_[0-9a-f]{32}$/u);
    await executor.activateProgram(inline.bytes);
    const [step, local, counted] = (await value(call(executor, inline, name!, [4]))) as [
      number,
      number,
      number,
    ];
    expect([step, local]).toEqual([4, 7]);
    expect(typeof counted).toBe("number");
    await executor.retireProgram(inline.binding.activationId);
  });

  it("charges fuel per segment to the invocation, deterministically", async () => {
    const { executor, image } = await sharedRuntime();
    const a = await envelope(image, ASYNC_SOURCE);
    await executor.activateProgram(a.bytes);
    const fast = await call(executor, a, "stepped", [0]);
    const slow = await call(executor, a, "stepped", [40]);
    expect(fast.value).toBe(6);
    expect(slow.value).toBe(6);
    expect(slow.meters.fuelUsed).toBe(fast.meters.fuelUsed);
    // The three continuations are charged too: more than the first segment alone.
    const plain = await call(executor, a, "plain");
    expect(fast.meters.fuelUsed).toBeGreaterThan(plain.meters.fuelUsed);
    await executor.retireProgram(a.binding.activationId);
  });

  it("settles at the invocation deadline across an await; the late continuation refuses without running", async () => {
    const faults: ProgramActivationFault[] = [];
    const image = await sourceImage("v1");
    const executor = await executorFor({
      deadlineMs: 2_000,
      watchdogGraceMs: 50,
      onProgramFault: (fault) => faults.push(fault),
    });
    await load(executor, image);
    const a = await envelope(
      image,
      ASYNC_SOURCE,
      undefined,
      profileWith({ invocationDeadlineMs: 200 }),
    );
    await executor.activateProgram(a.bytes);

    const started = Date.now();
    await expect(call(executor, a, "slow", [500])).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
      name: "ModuleDeadlineError",
    });
    expect(Date.now() - started).toBeLessThan(500);
    await sleep(600);
    // The continuation found its frame drained: no write, no host call, no Worker crash.
    expect(await value(call(executor, a, "readLocal"))).toBe(0);
    expect(await base(executor, image, "bump")).toBe(1);
    // The rejection reached its (settled) invocation, so nothing was routed as a fault.
    expect(faults).toEqual([]);
    await executor.retireProgram(a.binding.activationId);
  });

  it("finishes a continuation that outlives its invocation", async () => {
    const { faults, onProgramFault } = faultLog();
    const { executor, image } = await sharedRuntime(onProgramFault);
    const detached = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"8".repeat(32)}`);
    await executor.activateProgram(detached.bytes);

    // Nobody awaits `background`: the invocation answers at once and keeps its frame until the
    // continuation, which writes the module cell and calls the application, has run.
    expect(await value(call(executor, detached, "detach", [50]))).toBe("started");
    await expect.poll(async () => value(call(executor, detached, "readLocal"))).toBe(1);
    expect(await base(executor, image, "bump")).toBe(2);
    expect(faults).toEqual([]);
    await executor.retireProgram(detached.binding.activationId);
  });

  it("closes a for await iterator on break, awaited and detached", async () => {
    const { faults, onProgramFault } = faultLog();
    const { executor, image } = await sharedRuntime(onProgramFault);
    const awaited = await envelope(image, FOR_AWAIT_SOURCE, `mpr1_b3:${"e".repeat(32)}`);
    const detached = await envelope(image, FOR_AWAIT_SOURCE, `mpr1_b3:${"f".repeat(32)}`);
    for (const fixture of [awaited, detached]) await executor.activateProgram(fixture.bytes);

    // `break` awaits the iterator's `return`, which bumps the application count once.
    expect(await value(call(executor, awaited, "loop", [0]))).toBe(2);
    expect(await base(executor, image, "bump")).toBe(2);
    // The detached loop's first step settles after its invocation answered, on its tail.
    expect(await value(call(executor, detached, "detach", [50]))).toBe("started");
    await sleep(150);
    expect(await base(executor, image, "bump")).toBe(4);
    expect(faults).toEqual([]);
    for (const fixture of [awaited, detached]) {
      await executor.retireProgram(fixture.binding.activationId);
    }
  });

  it("refuses a continuation past its invocation deadline, retiring only its activation, and never calls a for await iterator's return", async () => {
    const { faults, onProgramFault, count } = faultLog();
    const image = await sourceImage("v1");
    const executor = await executorFor({ deadlineMs: 2_000, onProgramFault });
    await load(executor, image);
    const short = profileWith({ invocationDeadlineMs: 200 });
    const detached = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"8".repeat(32)}`, short);
    const looped = await envelope(image, FOR_AWAIT_SOURCE, `mpr1_b3:${"f".repeat(32)}`, short);
    const other = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"9".repeat(32)}`, short);
    for (const fixture of [detached, looped, other]) await executor.activateProgram(fixture.bytes);

    // Each tail awaits past the 200 ms deadline: its continuation refuses KST_SERVER_DEADLINE_EXCEEDED without
    // running, so no write, no application call and no iterator `return`.
    expect(await value(call(executor, detached, "detach", [500]))).toBe("started");
    expect(await value(call(executor, looped, "detach", [500]))).toBe("started");
    await count(2);
    expect(faults).toEqual(
      expect.arrayContaining(
        [detached, looped].map((fixture) => ({
          activationId: fixture.binding.activationId,
          error: expect.objectContaining({ code: "KST_SERVER_DEADLINE_EXCEEDED" }),
        })),
      ),
    );
    expect(faults).toHaveLength(2);
    await expect(call(executor, detached, "readLocal")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect(await base(executor, image, "bump")).toBe(1);
    expect(await value(call(executor, other, "readLocal"))).toBe(0);
    await executor.retireProgram(other.binding.activationId);
  });

  it("refuses a continuation after its activation retired, without crashing the Worker", async () => {
    const faults: ProgramActivationFault[] = [];
    const image = await sourceImage("v1");
    // Retirement waits this long for in-flight invocations, then disposes.
    const executor = await executorFor({
      disposeWaitMs: 100,
      onProgramFault: (fault) => faults.push(fault),
    });
    await load(executor, image);
    const a = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"a".repeat(32)}`);
    const b = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"b".repeat(32)}`);
    await executor.activateProgram(a.bytes);
    await executor.activateProgram(b.bytes);

    // An awaited continuation and a detached one, both pending at retirement.
    const pending = rejection(call(executor, a, "slow", [400]));
    expect(await value(call(executor, a, "detach", [400]))).toBe("started");
    await executor.retireProgram(a.binding.activationId);
    expect(await pending).toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"));
    await sleep(600);
    // Neither continuation ran: `bump` was never called, and the Worker serves.
    expect(await base(executor, image, "bump")).toBe(1);
    expect(await value(call(executor, b, "slow", [0]))).toBe(2);
    expect(faults).toEqual([]);
    await executor.retireProgram(b.binding.activationId);
  });

  it("retires only the activation whose authored rejection nobody handled", async () => {
    const faults: ProgramActivationFault[] = [];
    const floating: FloatingRejection[] = [];
    const image = await sourceImage("v1");
    const executor = await executorFor({
      onProgramFault: (fault) => faults.push(fault),
      onFloatingRejection: (rejection) => floating.push(rejection),
    });
    await load(executor, image);
    const shapes = [
      ["looseNow", "failed now", "3"],
      ["looseLater", "failed later", "4"],
      ["looseThen", "failed then", "5"],
    ] as const;
    const other = await envelope(image, LOOSE_SOURCE, `mpr1_b3:${"6".repeat(32)}`);
    await executor.activateProgram(other.bytes);
    for (const [entry, message, digit] of shapes) {
      const loose = await envelope(image, LOOSE_SOURCE, `mpr1_b3:${digit.repeat(32)}`);
      await executor.activateProgram(loose.bytes);
      // The rejection retires the activation while its root still awaits:
      // the pending invocation, which already ran, settles coded and its continuation never runs.
      expect(await rejection(call(executor, loose, entry))).toEqual(
        coded("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"),
      );
      expect(faults.at(-1)).toEqual({
        activationId: loose.binding.activationId,
        error: expect.objectContaining({ message }),
      });
      await expect(call(executor, loose, "readOk")).rejects.toEqual(
        coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
      );
      // The shared Worker, the source image and the other activation keep serving.
      expect(await value(call(executor, other, "readOk"))).toBe("ok");
    }
    expect(faults).toHaveLength(3);
    await sleep(150);
    expect(await base(executor, image, "bump")).toBe(1);
    await executor.retireProgram(other.binding.activationId);

    // An application rejection nobody handled is a floating rejection: reported, and the Worker
    // keeps serving.
    expect(floating).toEqual([]);
    expect(await base(executor, image, "rejectFloating")).toBe(true);
    await expect.poll(() => floating.length).toBe(1);
    expect(floating[0]!.error.message).toBe("application rejection");
    expect(await base(executor, image, "bump")).toBe(2);
    expect(faults).toHaveLength(3);
  });

  it("retires an activation whose floating call throws in its invocation's tail, after the answer", async () => {
    const { faults, onProgramFault, count } = faultLog();
    const floating: FloatingRejection[] = [];
    const image = await sourceImage("v1");
    const executor = await executorFor({
      onProgramFault,
      onFloatingRejection: (rejection) => floating.push(rejection),
    });
    await load(executor, image);
    const loose = await envelope(image, LOOSE_SOURCE, `mpr1_b3:${"7".repeat(32)}`);
    const other = await envelope(image, LOOSE_SOURCE, `mpr1_b3:${"6".repeat(32)}`);
    await executor.activateProgram(loose.bytes);
    await executor.activateProgram(other.bytes);
    // The invocation answered before its floating call threw.
    expect(await value(call(executor, loose, "looseAfter"))).toBe("answered");
    await count(1);
    expect(faults).toEqual([
      {
        activationId: loose.binding.activationId,
        error: expect.objectContaining({ message: "failed later" }),
      },
    ]);
    await expect(call(executor, loose, "readOk")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect(await value(call(executor, other, "readOk"))).toBe("ok");
    expect(floating).toEqual([]);
    await executor.retireProgram(other.binding.activationId);
  });

  it("activates a module whose initialization starts an async call, then retires it when the continuation refuses", async () => {
    const { faults, onProgramFault, count } = faultLog();
    const { executor, image } = await sharedRuntime(onProgramFault);
    const a = await envelope(image, INIT_ASYNC_SOURCE, `mpr1_b3:${"c".repeat(32)}`);
    const other = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"d".repeat(32)}`);
    await executor.activateProgram(a.bytes);
    await executor.activateProgram(other.bytes);
    // Initialization's continuation waits on the application's gate: the
    // activation serves until the test opens it.
    expect(await value(call(executor, a, "readOk"))).toBe("function");
    expect(faults).toEqual([]);
    expect(await base(executor, image, "openGate")).toBe(true);
    await count(1);
    // The continuation ran after initialization, outside any invocation.
    expect(faults).toEqual([
      {
        activationId: a.binding.activationId,
        error: expect.objectContaining({
          code: "KST_CALLABLE_OUTSIDE_INVOCATION",
          repair: { id: "read-during-invocation", params: { reason: "no-invocation" } },
        }),
      },
    ]);
    await expect(call(executor, a, "readOk")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect(await base(executor, image, "bump")).toBe(1);
    expect(await value(call(executor, other, "readLocal"))).toBe(0);
    await executor.retireProgram(other.binding.activationId);
  });
});

describe("Program server failures stay inside their activation", () => {
  it("retires only the activation whose callback ran after its invocation ended", async () => {
    const { faults, onProgramFault, count } = faultLog();
    const image = await sourceImage("v1");
    const executor = await executorFor({ onProgramFault });
    await load(executor, image);
    const late = await envelope(image, LATE_SOURCE, `mpr1_b3:${"4".repeat(32)}`);
    const micro = await envelope(image, LATE_SOURCE, `mpr1_b3:${"5".repeat(32)}`);
    const other = await envelope(image, programSource(0));
    for (const fixture of [late, micro, other]) await executor.activateProgram(fixture.bytes);

    // The async context carries the drained frame into the timer; the callable
    // refuses there with no host caller to receive it.
    expect(await value(call(executor, late, "schedule"))).toBe(true);
    await count(1);
    expect(faults).toEqual([
      {
        activationId: late.binding.activationId,
        error: expect.objectContaining({
          code: "KST_CALLABLE_OUTSIDE_INVOCATION",
          repair: { id: "read-during-invocation", params: { reason: "drained-invocation" } },
        }),
      },
    ]);
    // A microtask always runs after the synchronous invocation ended.
    expect(await value(call(executor, micro, "micro"))).toBe(true);
    await count(2);
    expect(faults.map((fault) => fault.activationId)).toEqual([
      late.binding.activationId,
      micro.binding.activationId,
    ]);

    await expect(call(executor, late, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    await expect(call(executor, micro, "tick")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    // The shared Worker, the source image and the other activation keep serving.
    expect(await base(executor, image, "bump")).toBe(1);
    expect(await value(call(executor, other, "tick"))).toEqual([1, 2, 2]);
    await executor.retireProgram(other.binding.activationId);

    // An uncaught error raised outside every invocation still crashes the Worker: the call
    // pending when it happens receives the crash.
    await expect(base(executor, image, "explodePending")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    await expect(base(executor, image, "bump")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
  });

  it("settles a never-settling await at the invocation deadline without retiring the Worker", async () => {
    const image = await sourceImage("v1");
    const executor = await executorFor({ deadlineMs: 1_000, watchdogGraceMs: 50 });
    await load(executor, image);
    const a = await envelope(
      image,
      LATE_SOURCE,
      undefined,
      profileWith({ invocationDeadlineMs: 300 }),
    );
    await executor.activateProgram(a.bytes);

    const started = Date.now();
    await expect(call(executor, a, "wait")).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
      name: "ModuleDeadlineError",
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    // Past the executor deadline plus the watchdog grace: the Worker is still serving.
    await sleep(1_300 - (Date.now() - started));
    expect(await base(executor, image, "bump")).toBe(1);
    expect(await value(call(executor, a, "tick"))).toBe(2);
    await executor.retireProgram(a.binding.activationId);
  });

  it("settles pending invocations when their activation retires or final disposal fences it", async () => {
    const image = await sourceImage("v1");
    const executor = await executorFor({ disposeWaitMs: 300 });
    await load(executor, image);
    const retired = await envelope(image, LATE_SOURCE, `mpr1_b3:${"6".repeat(32)}`);
    const fenced = await envelope(image, LATE_SOURCE, `mpr1_b3:${"7".repeat(32)}`);
    await executor.activateProgram(retired.bytes);
    await executor.activateProgram(fenced.bytes);

    const pending = rejection(call(executor, retired, "wait"));
    await executor.retireProgram(retired.binding.activationId);
    expect(await pending).toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"));
    expect(await base(executor, image, "bump")).toBe(1);

    // One disposal wait bounds the pin and the drain together; the fenced
    // activation's pending invocation settles coded instead of timing out.
    const stuck = rejection(call(executor, fenced, "wait"));
    const started = Date.now();
    await executor.disposeVersion(image.releaseImageId);
    const elapsed = Date.now() - started;
    expect(await stuck).toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"));
    expect(elapsed).toBeGreaterThanOrEqual(250);
    expect(elapsed).toBeLessThan(600);
  });

  it("refuses the server constructs and executors it does not run, and a missed deadline on a real timer", async () => {
    const { executor, image } = await sharedRuntime();

    const jsx = await envelope(image, JSX_SOURCE);
    await executor.activateProgram(jsx.bytes);
    await expect(call(executor, jsx, "page")).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED",
      repair: {
        id: "rewrite-unsupported-program-form",
        params: { reason: "jsx-unsupported", specifier: null },
      },
    });
    await executor.retireProgram(jsx.binding.activationId);

    // Initialization blocks in host code past the activation deadline; the
    // parent's timer raises the cancel cell and the candidate is refused.
    const slow = await envelope(
      image,
      SLOW_INIT_SOURCE,
      undefined,
      profileWith({ activationDeadlineMs: 200 }),
    );
    await expect(executor.activateProgram(slow.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "deadline-exceeded",
    });
    expect(await base(executor, image, "bump")).toBe(1);

    const packaged = await sourceImage("v2", ["yaml"]);
    const packagedExecutor = await executorFor();
    await load(packagedExecutor, packaged);
    const library = await envelope(packaged, PACKAGE_SOURCE);
    await expect(packagedExecutor.activateProgram(library.bytes)).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });

    // A failed runtime build refuses coded and is not cached: the next activation rebuilds.
    let failRuntimeBuild = true;
    const rebuilding = await executorFor({
      bundlerProvider: {
        build: (async (options: Parameters<(typeof import("esbuild"))["build"]>[0]) => {
          const entry = String((options.entryPoints as string[] | undefined)?.[0] ?? "");
          if (failRuntimeBuild && entry.includes("nf-worker-runtime")) {
            failRuntimeBuild = false;
            throw new Error("injected runtime build failure");
          }
          return (await import("esbuild")).build(options);
        }) as (typeof import("esbuild"))["build"],
      },
    });
    await load(rebuilding, image);
    const first = await envelope(image, programSource(0));
    await expect(rebuilding.activateProgram(first.bytes)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "package-unavailable" } },
    });
    const retried = await rebuilding.activateProgram(reissued(first));
    expect(
      await rebuilding.invokeProgram(retried.activationId, first.entries.get("tick")!, [], {
        nowMs: NOW_MS,
      }),
    ).toMatchObject({ value: [1, 1, 1] });
    await rebuilding.retireProgram(retried.activationId);

    const browser = await executorFor({ contextMode: "explicit-browser" });
    const unsupported = await envelope(image, programSource(0));
    await expect(browser.activateProgram(unsupported.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_ACTIVATION_NOT_STARTED",
      reason: "executor-unsupported",
      repair: { id: "readmit-program", params: { reason: "executor-unsupported" } },
    });
  });
});

/** Revision `tag` of a program whose `hit` reaches `helper` and whose `stay` and `load` do not. */
function updatableSource(tag: string): string {
  return `import { bump } from "../app/main";
let visits = 0;
function helper(value: number) { return "${tag}:" + value; }
export function hit() { "use server"; visits = visits + 1; return helper(visits); }
export function stay() { "use server"; visits = visits + 1; return visits; }
export function load() { "use server"; return bump(); }
`;
}

/** The revision is `factor`'s initializer: `empty.value` throws while it re-evaluates, a spin outlasts a short deadline. */
function factorSource(initializer: string): string {
  return `import { block } from "../app/main";
let visits = 0;
const empty: { value: number } | undefined = undefined;
const factor = ${initializer};
export function hit() { "use server"; visits = visits + 1; return visits * factor; }
// Every revision binds \`block\`, so its external roster stays the same.
export function pause() { "use server"; return block(0); }
`;
}

/** A call that never settles (`wait`) beside one that reads the revision (`now`). */
function hangingSource(tag: string): string {
  return `import { hang } from "../app/main";
function tag() { return "${tag}"; }
export function wait() { "use server"; return hang(); }
export function now() { "use server"; return tag(); }
`;
}

/**
 * `keep` stores a handler it creates in module state; `fire` runs it. `fire`
 * reaches only `handlers`, so its entry id survives a change to `tag`.
 */
function handlerSource(tag: string): string {
  return `let handlers: (() => string)[] = [];
function tag() { return "${tag}"; }
export function keep() { "use server"; const own = tag(); handlers = [() => own + ":" + tag()]; return own; }
export function fire() { "use server"; return handlers[0](); }
`;
}

/** A call that awaits across an update: `tag` is read before and after the await. */
function awaitingSource(tag: string): string {
  return `import { settle } from "../app/main";
function tag() { return "${tag}"; }
export async function slow(ms: number) { "use server"; const before = tag(); await settle(0, ms); return [before, tag()]; }
export function now() { "use server"; return tag(); }
`;
}

/** A second application server module that exports `bump` too; its count starts at 100. */
const ALT_PATH = "app/alt.ts";
const ALT_SOURCE = `"use server";
let count = 100;
export function bump(): number { count = count + 1; return count; }
`;
const ALT_JS = `"use server";
let count = 100;
export function bump() { count = count + 1; return count; }
`;

/** Calls `bump` once at initialization and once per `next`, imported from application module `from`. */
function retargetedSource(from: "main" | "alt"): string {
  return `import { bump } from "../app/${from}";
const first = bump();
export function next() { "use server"; return [first, bump()]; }
`;
}

/** A target revision's envelope for the live activation `activationId`. */
function updateEnvelope(
  image: SourceImage,
  source: string,
  programRevisionId: `mpr1_b3:${string}`,
  activationId: string,
  profile: typeof PROGRAM_SERVER_PROFILE = PROGRAM_SERVER_PROFILE,
): Promise<ProgramServerFixture> {
  return programServerSuccessor({
    selected: image.selected,
    appFiles: [{ path: APP_PATH, source: APP_SOURCE }],
    programPath: PROGRAM_PATH,
    programSource: source,
    live: LIVE,
    programRevisionId,
    activationId,
    profile,
  });
}

describe("Program server in-place update", () => {
  const R = `mpr1_b3:${"a".repeat(32)}` as const;
  const T = `mpr1_b3:${"b".repeat(32)}` as const;

  it("lets an invocation's tail finish on the running revision before it applies", async () => {
    const { executor, image } = await sharedRuntime();
    const r = await envelope(image, ASYNC_SOURCE, `mpr1_b3:${"7".repeat(32)}`);
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "detach", [200]))).toBe("started");
    const t = await updateEnvelope(
      image,
      ASYNC_SOURCE.replace('return "started"', 'return "restarted"'),
      `mpr1_b3:${"5".repeat(32)}`,
      r.binding.activationId,
    );
    // The update waits for the floating call instead of refusing `invocation-in-flight`; its
    // write lands in the kept module cell.
    await executor.updateProgram(updateOf(t, r));
    expect(await value(call(executor, t, "readLocal"))).toBe(1);
    expect(await value(call(executor, t, "detach", [0]))).toBe("restarted");
    await executor.retireProgram(r.binding.activationId);
  });

  it("keeps unchanged state, moves changed entries to the target, and refuses the superseded ids", async () => {
    const { executor, image } = await sharedRuntime();
    const r = await envelope(image, updatableSource("r"), R);
    const activated = await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe("r:1");
    expect(await value(call(executor, r, "stay"))).toBe(2);

    const t = await updateEnvelope(image, updatableSource("t"), T, r.binding.activationId);
    // `hit` reaches the changed helper; `stay` and `load` keep their ids.
    expect(t.entries.get("hit")).not.toBe(r.entries.get("hit"));
    expect(t.entries.get("stay")).toBe(r.entries.get("stay"));
    const updated = await executor.updateProgram(updateOf(t, r));
    expect(updated).toMatchObject({
      activationId: activated.activationId,
      programInstanceId: activated.programInstanceId,
      programRevisionId: T,
      sourceReleaseImageId: image.releaseImageId,
    });
    expect([...updated.entryIds].sort()).toEqual([...t.entries.values()].sort());

    // The module state `visits` survives; the changed entry runs T's helper.
    expect(await value(call(executor, t, "hit"))).toBe("t:3");
    expect(await value(call(executor, t, "stay"))).toBe(4);
    expect(await value(call(executor, t, "load"))).toBe(1);
    // R's id of the changed entry never reaches T's body.
    await expect(call(executor, r, "hit")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "superseded-entry"),
    );

    // A client still running R is served by an activation of R itself: its
    // own module state, R's body and helper, never a mix.
    const straggler = await executor.activateProgram(reissued(r));
    expect(
      await value(
        executor.invokeProgram(straggler.activationId, r.entries.get("hit")!, [], {
          nowMs: NOW_MS,
        }),
      ),
    ).toBe("r:1");
    expect(await value(call(executor, t, "hit"))).toBe("t:5");
    await executor.retireProgram(straggler.activationId);

    // Updating back republishes R's entries and supersedes T's.
    const back = await updateEnvelope(image, updatableSource("r"), R, r.binding.activationId);
    await executor.updateProgram(updateOf(back, t));
    expect(await value(call(executor, r, "hit"))).toBe("r:6");
    await expect(call(executor, t, "hit")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "superseded-entry"),
    );
    await executor.retireProgram(r.binding.activationId);
  });

  it("reverts a failed or overdue update in place and keeps running R with its state", async () => {
    const { executor, image } = await sharedRuntime();
    // Fuel enough that the spin below outlasts the deadline rather than the budget.
    const profile = profileWith({ activationDeadlineMs: 200, activationFuel: 1e9 });
    const r = await envelope(image, factorSource("2"), R, profile);
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe(2);

    const failing = await updateEnvelope(
      image,
      factorSource("empty.value"),
      T,
      r.binding.activationId,
      profile,
    );
    await expect(executor.updateProgram(updateOf(failing, r))).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "initialization-threw",
      repair: {
        id: "resubmit-program",
        params: {
          reason: "initialization-threw",
          activationId: r.binding.activationId,
          programRevisionId: T,
        },
      },
    });
    // R still runs with its state; T's entries were never published.
    expect(await value(call(executor, r, "hit"))).toBe(4);
    await expect(call(executor, failing, "hit")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"),
    );

    // Re-evaluation that runs past the activation deadline reverts too. (A host call such as
    // `block(400)` would fall back before it runs: the update guard admits no host call.)
    const blocking = await updateEnvelope(
      image,
      factorSource(
        "((ms: number) => { const end = Date.now() + ms; while (Date.now() < end); return 1; })(400)",
      ),
      T,
      r.binding.activationId,
      profile,
    );
    await expect(executor.updateProgram(updateOf(blocking, r))).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "deadline-exceeded",
    });
    expect(await value(call(executor, r, "hit"))).toBe(6);

    // The reverted instance still updates.
    const good = await updateEnvelope(
      image,
      factorSource("10"),
      `mpr1_b3:${"c".repeat(32)}`,
      r.binding.activationId,
      profile,
    );
    await executor.updateProgram(updateOf(good, r));
    expect(await value(call(executor, good, "hit"))).toBe(40);
    await executor.retireProgram(r.binding.activationId);
  });

  it("refuses a closure an R call stored in module state once T runs, instead of mixing revisions", async () => {
    const { executor, image } = await sharedRuntime();
    const r = await envelope(image, handlerSource("r"), R);
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "keep"))).toBe("r");
    expect(await value(call(executor, r, "fire"))).toBe("r:r");

    const t = await updateEnvelope(image, handlerSource("t"), T, r.binding.activationId);
    expect(t.entries.get("fire")).toBe(r.entries.get("fire"));
    await executor.updateProgram(updateOf(t, r));
    // R's handler would run R's body against T's `tag` ("r:t"); it refuses coded.
    await expect(call(executor, t, "fire")).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringContaining("superseded-run"),
    });
    // The activation keeps running: a handler T creates runs on T.
    expect(await value(call(executor, t, "keep"))).toBe("t");
    expect(await value(call(executor, t, "fire"))).toBe("t:t");
    await executor.retireProgram(r.binding.activationId);
  });

  it("keeps closures an earlier update created across a later one; call-created closures refuse after each", async () => {
    const { executor, image } = await sharedRuntime();
    // `f` and `h` change in the first update, `g` in the second.
    const source = (fv: number, gv: number) => `let handlers: (() => string)[] = [];
function f() { return "f${fv}"; }
const h = () => "h${fv}";
function g() { return "g${gv}"; }
export function both() { "use server"; return f() + h() + g(); }
export function keep() { "use server"; handlers = [() => f() + g()]; return true; }
export function fire() { "use server"; return handlers[0](); }
`;
    const r = await envelope(image, source(1, 1), R);
    const activationId = r.binding.activationId;
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "keep"))).toBe(true);
    expect(await value(call(executor, r, "fire"))).toBe("f1g1");

    const first = await updateEnvelope(image, source(2, 1), T, activationId);
    await executor.updateProgram(updateOf(first, r));
    expect(await value(call(executor, first, "both"))).toBe("f2h2g1");
    await expect(call(executor, first, "fire")).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(await value(call(executor, first, "keep"))).toBe(true);
    expect(await value(call(executor, first, "fire"))).toBe("f2g1");

    const second = await updateEnvelope(
      image,
      source(2, 2),
      `mpr1_b3:${"c".repeat(32)}`,
      activationId,
    );
    await executor.updateProgram(updateOf(second, first));
    // `f` and `h` were created by the first update and are unchanged by the second: they still run.
    expect(await value(call(executor, second, "both"))).toBe("f2h2g2");
    await expect(call(executor, second, "fire")).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
    });
    expect(await value(call(executor, second, "keep"))).toBe(true);
    expect(await value(call(executor, second, "fire"))).toBe("f2g2");
    await executor.retireProgram(activationId);
  });

  it("settles a never-settling in-flight call at its deadline (KST_SERVER_DEADLINE_EXCEEDED), then applies the update", async () => {
    const { executor, image } = await sharedRuntime();
    const profile = profileWith({ invocationDeadlineMs: 300 });
    const r = await envelope(image, hangingSource("r"), R, profile);
    await executor.activateProgram(r.bytes);
    const waiting = rejection(call(executor, r, "wait"));
    await sleep(50);
    const t = await updateEnvelope(image, hangingSource("t"), T, r.binding.activationId, profile);
    const updating = executor.updateProgram(updateOf(t, r));
    expect(await waiting).toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED" });
    expect((await updating).programRevisionId).toBe(T);
    expect(await value(call(executor, t, "now"))).toBe("t");
    await executor.retireProgram(r.binding.activationId);
  });

  it("refuses an update whose activation is shed or retired while it drains", async () => {
    const image = await sourceImage("v1");
    const executor = await executorFor({ disposeWaitMs: 100 });
    await load(executor, image);
    for (const reason of ["pin-width-shed", "retired-activation"] as const) {
      const r = await envelope(image, hangingSource("r"), R);
      await executor.activateProgram(r.bytes);
      const waiting = rejection(call(executor, r, "wait"));
      await sleep(50);
      const t = await updateEnvelope(image, hangingSource("t"), T, r.binding.activationId);
      const updating = rejection(executor.updateProgram(updateOf(t, r)));
      await executor.retireProgram(
        r.binding.activationId,
        reason === "pin-width-shed" ? { reason: "pin-width-shed" } : {},
      );
      expect(await waiting).toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"));
      expect(await updating).toEqual(coded("KST_PROGRAM_DISPATCH_REFUSED", reason));
      await expect(call(executor, t, "now")).rejects.toEqual(
        coded("KST_PROGRAM_DISPATCH_REFUSED", reason),
      );
    }
  });

  it("lets an in-flight call finish on R before applying, then runs held calls on T", async () => {
    const { executor, image } = await sharedRuntime();
    const r = await envelope(image, awaitingSource("r"), R);
    await executor.activateProgram(r.bytes);
    const order: string[] = [];
    const slow = value(call(executor, r, "slow", [300])).then((result) => {
      order.push("slow");
      return result;
    });
    // Let the call reach the Worker and its first await.
    await sleep(50);
    const t = await updateEnvelope(image, awaitingSource("t"), T, r.binding.activationId);
    const updating = executor.updateProgram(updateOf(t, r)).then((result) => {
      order.push("update");
      return result;
    });
    // Arrives while the update is pending: it waits and runs on T.
    const held = value(call(executor, t, "now")).then((result) => {
      order.push("held");
      return result;
    });
    // The call that started on R finishes wholly on R across its await.
    expect(await slow).toEqual(["r", "r"]);
    expect((await updating).programRevisionId).toBe(T);
    expect(await held).toBe("t");
    expect(order).toEqual(["slow", "update", "held"]);
    await executor.retireProgram(r.binding.activationId);
  });

  it("refuses an update that cannot apply in place and keeps the activation running R", async () => {
    const { executor, image } = await sharedRuntime();
    const other = await sourceImage("v2");
    await load(executor, other);
    const r = await envelope(image, updatableSource("r"), R);
    await executor.activateProgram(r.bytes);
    const activationId = r.binding.activationId;
    const refusedUpdate = (reason: string) =>
      expect.objectContaining({
        code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
        fault: "system",
        reason,
        repair: {
          id: "readmit-program",
          params: expect.objectContaining({ reason, activationId }),
        },
      });

    // Another source image: a source edit moves the client's route, not this instance.
    const moved = await updateEnvelope(other, updatableSource("t"), T, activationId);
    await expect(executor.updateProgram(updateOf(moved, r))).rejects.toEqual(
      refusedUpdate("image-mismatch"),
    );
    const reprofiled = await updateEnvelope(
      image,
      updatableSource("t"),
      T,
      activationId,
      profileWith({ invocationDeadlineMs: 1_234 }),
    );
    await expect(executor.updateProgram(updateOf(reprofiled, r))).rejects.toEqual(
      refusedUpdate("profile-changed"),
    );
    // A newly bound application export changes the external roster (an
    // import nothing references binds nothing and adds no row).
    const rostered = await updateEnvelope(
      image,
      `${updatableSource("t").replace(`import { bump } from "../app/main";`, `import { bump, marker } from "../app/main";`)}` +
        `export function mark() { "use server"; return marker === undefined; }\n`,
      T,
      activationId,
    );
    await expect(executor.updateProgram(updateOf(rostered, r))).rejects.toEqual(
      refusedUpdate("roster-changed"),
    );
    expect(await value(call(executor, r, "hit"))).toBe("r:1");
    // A concurrent second update refuses; the first applies.
    const t = await updateEnvelope(image, updatableSource("t"), T, activationId);
    const first = executor.updateProgram(updateOf(t, r));
    await expect(executor.updateProgram(updateOf(t, r))).rejects.toEqual(
      refusedUpdate("update-in-progress"),
    );
    await first;
    expect(await value(call(executor, t, "hit"))).toBe("t:2");

    // Unknown and retired activations refuse before the Worker.
    const unknown = await updateEnvelope(
      image,
      updatableSource("t"),
      T,
      globalThis.crypto.randomUUID(),
    );
    await expect(executor.updateProgram(unknown.bytes)).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"),
    );
    await executor.retireProgram(activationId);
    await expect(executor.updateProgram(updateOf(t, r))).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
  });

  it("updates a program that adds a module and drops another in place; a failed added module reverts (KST_PROGRAM_SERVER_INIT_FAILED)", async () => {
    const { executor, image } = await sharedRuntime();
    const PANEL = `let visits = 0;
export function hit() { "use server"; visits = visits + 1; return visits; }
`;
    const OLD = `let n = 0;
export function oldHit() { "use server"; n = n + 1; return "old:" + n; }
`;
    const EXTRA = (initializer: string) => `const start: number = ${initializer};
let n = start;
export function extraHit() { "use server"; n = n + 1; return "extra:" + n; }
`;
    const revision = (
      files: Readonly<Record<string, string>>,
      programRevisionId: `mpr1_b3:${string}`,
      activationId?: string,
    ) =>
      programServerSuccessor({
        selected: image.selected,
        appFiles: [{ path: APP_PATH, source: APP_SOURCE }],
        programPath: PROGRAM_PATH,
        programSource: PANEL,
        programFiles: Object.entries(files).map(([path, source]) => ({ path, source })),
        live: LIVE,
        programRevisionId,
        ...(activationId === undefined ? {} : { activationId }),
      });
    const r = await revision({ "program/old.tsx": OLD }, R);
    const activated = await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe(1);
    expect(await value(call(executor, r, "oldHit"))).toBe("old:1");

    // The added module's initializer throws: the update reverts and R keeps running.
    const failing = await revision(
      { "program/extra.tsx": EXTRA("(undefined as unknown as { value: number }).value") },
      T,
      r.binding.activationId,
    );
    await expect(executor.updateProgram(updateOf(failing, r))).rejects.toMatchObject({
      code: "KST_PROGRAM_SERVER_INIT_FAILED",
      reason: "initialization-threw",
      repair: { params: { activationId: r.binding.activationId, programRevisionId: T } },
    });
    expect(await value(call(executor, r, "hit"))).toBe(2);
    expect(await value(call(executor, r, "oldHit"))).toBe("old:2");
    await expect(call(executor, failing, "extraHit")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"),
    );

    const t = await revision({ "program/extra.tsx": EXTRA("10") }, T, r.binding.activationId);
    const updated = await executor.updateProgram(updateOf(t, r));
    expect(updated).toMatchObject({
      programInstanceId: activated.programInstanceId,
      programRevisionId: T,
    });
    // The retained module keeps its state, the added one initialized, the dropped entry refuses.
    expect(await value(call(executor, t, "hit"))).toBe(3);
    expect(await value(call(executor, t, "extraHit"))).toBe("extra:11");
    await expect(call(executor, r, "oldHit")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "superseded-entry"),
    );
    await executor.retireProgram(r.binding.activationId);
  });

  it("refuses an import retargeted to another module's same-named export (roster-changed) and keeps running R", async () => {
    // Its own image and Worker: both application modules export `bump`, in the one ESM partition.
    const image = await sourceImage("v1", [], false, { "app/alt.js": ALT_JS });
    const executor = await executorFor();
    await load(executor, image);
    const revision = (
      from: "main" | "alt",
      programRevisionId: `mpr1_b3:${string}`,
      activationId?: string,
    ) =>
      programServerSuccessor({
        selected: image.selected,
        appFiles: [
          { path: APP_PATH, source: APP_SOURCE },
          { path: ALT_PATH, source: ALT_SOURCE },
        ],
        programPath: PROGRAM_PATH,
        programSource: retargetedSource(from),
        live: LIVE,
        programRevisionId,
        ...(activationId === undefined ? {} : { activationId }),
      });
    const r = await revision("main", R);
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "next"))).toEqual([1, 2]);

    const t = await revision("alt", T, r.binding.activationId);
    // The one external row differs between the records only in the module that declares `bump`.
    expect(r.record.externalTargets).toEqual([
      expect.objectContaining({ targetModulePath: APP_PATH, exportName: "bump" }),
    ]);
    expect(t.record.externalTargets).toEqual([
      { ...r.record.externalTargets[0]!, targetModulePath: ALT_PATH },
    ]);
    await expect(executor.updateProgram(updateOf(t, r))).rejects.toEqual(
      expect.objectContaining({
        code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
        fault: "system",
        reason: "roster-changed",
        repair: {
          id: "readmit-program",
          params: expect.objectContaining({
            reason: "roster-changed",
            activationId: r.binding.activationId,
          }),
        },
      }),
    );
    // Applied in place, T would keep `first` from app/main beside app/alt's `bump`. R keeps running.
    expect(await value(call(executor, r, "next"))).toEqual([1, 3]);

    // T as its own activation binds app/alt: initialization and calls read that module's count.
    const fresh = await executor.activateProgram(reissued(t));
    expect(
      await value(
        executor.invokeProgram(fresh.activationId, t.entries.get("next")!, [], { nowMs: NOW_MS }),
      ),
    ).toEqual([101, 102]);
    await executor.retireProgram(fresh.activationId);
    await executor.retireProgram(r.binding.activationId);
  });

  it("keeps each concurrent activation's staged record until it binds, so later messages can name it", async () => {
    const { executor, image } = await sharedRuntime();
    const a = await envelope(image, updatableSource("a"), R);
    const b = await envelope(image, updatableSource("b"), R);
    expect(b.recordId).not.toBe(a.recordId);
    // Both messages are staged before either Worker answers; B's must not evict A's record.
    const [first, second] = await Promise.all([
      executor.activateProgram(a.bytes),
      executor.activateProgram(b.bytes),
    ]);
    expect([first.recordId, second.recordId]).toEqual([a.recordId, b.recordId]);

    // A second activation of A's program names A's record and carries no unit.
    const again = await envelope(image, updatableSource("a"), R);
    const shared = successorOf(again, a);
    expect(JSON.parse(new TextDecoder().decode(shared)).units).toEqual([]);
    expect((await executor.activateProgram(shared)).recordId).toBe(a.recordId);

    // A revision of A with A's units carries none of them; the update installs from the held units.
    const revised = await updateEnvelope(image, updatableSource("a"), T, a.binding.activationId);
    expect(revised.recordId).toBe(a.recordId);
    const message = updateOf(revised, a);
    expect(JSON.parse(new TextDecoder().decode(message)).units).toEqual([]);
    expect((await executor.updateProgram(message)).programRevisionId).toBe(T);
    expect(await value(call(executor, a, "hit"))).toBe("a:1");

    // And an update to another program moves A while B keeps running its own.
    const t = await updateEnvelope(image, updatableSource("t"), R, a.binding.activationId);
    expect((await executor.updateProgram(updateOf(t, a))).recordId).toBe(t.recordId);
    expect(await value(call(executor, t, "hit"))).toBe("t:2");
    expect(await value(call(executor, b, "hit"))).toBe("b:1");
    for (const id of [a.binding.activationId, b.binding.activationId, again.binding.activationId]) {
      await executor.retireProgram(id);
    }
  });

  it("refuses a successor computed against a record the host does not run (KST_SERVER_SUCCESSOR_BASIS_MISMATCH) and admits the resend", async () => {
    const { executor, image } = await sharedRuntime();
    const r = await envelope(image, updatableSource("r"), R);
    // A basis the host never held: refused before the activation id is spent, naming the record
    // the host staged last (an earlier activation's on this shared runtime, or none).
    const bogus = `b3:${"f".repeat(32)}` as typeof r.recordId;
    const unknownBasis = successorOf(r, { recordId: bogus, record: r.record });
    const refusedBasis = await executor.activateProgram(unknownBasis).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refusedBasis).toMatchObject({
      code: "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
      reason: "program",
      repair: { params: { reason: "program", basis: bogus } },
    });
    expect(
      (refusedBasis as { repair: { params: { runningRecordId: unknown } } }).repair.params
        .runningRecordId,
    ).not.toBe(bogus);
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe("r:1");

    // An update against no record (or another one) is not against the activation's record.
    const t = await updateEnvelope(image, updatableSource("t"), T, r.binding.activationId);
    await expect(executor.updateProgram(successorOf(t, null))).rejects.toMatchObject({
      code: "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
      reason: "program",
      repair: { params: { reason: "program", basis: null, runningRecordId: r.recordId } },
    });
    expect(await value(call(executor, r, "hit"))).toBe("r:2");
    // Resent against the record it names, carrying only the units that record lacks.
    const resent = updateOf(t, r);
    expect(JSON.parse(new TextDecoder().decode(resent)).units).toHaveLength(
      t.record.units.filter((row) => !r.record.units.some((held) => held.unitId === row.unitId))
        .length,
    );
    expect((await executor.updateProgram(resent)).recordId).toBe(t.recordId);
    expect(await value(call(executor, t, "hit"))).toBe("t:3");

    // A second activation of the same program names the record the host already holds and
    // carries no unit.
    const again = await envelope(image, updatableSource("t"), T);
    const shared = successorOf(again, t);
    expect(JSON.parse(new TextDecoder().decode(shared)).units).toEqual([]);
    expect((await executor.activateProgram(shared)).recordId).toBe(t.recordId);
    await executor.retireProgram(again.binding.activationId);
    await executor.retireProgram(r.binding.activationId);
  });
});

describe("Program rekey to an unchanged-execution alias of its generation", () => {
  const R = `mpr1_b3:${"a".repeat(32)}` as const;
  /** Pure module state, no application import: it runs on any image. */
  const COUNTER = `let visits = 0;
export function hit() { "use server"; visits = visits + 1; return visits; }
`;

  it("rekeys to an alias the generation reused, keeping instance and state; the hold moves", async () => {
    const log = holdLog();
    const v1 = await sourceImage("v1");
    const v2 = await sourceImage("v2");
    const executor = await executorFor({ holdProgramSource: log.holdProgramSource });
    await load(executor, v1);
    // The application import retargets with the image: the rekey's record differs, its roster does not.
    const r = await envelope(v1, updatableSource("r"), R);
    const activated = await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe("r:1");
    await load(executor, v2, v1.releaseImageId);

    const moved = await updateEnvelope(v2, updatableSource("r"), R, r.binding.activationId);
    expect(moved.recordId).not.toBe(r.recordId);
    const rekeyed = await executor.updateProgram(updateOf(moved, r));
    expect(rekeyed).toMatchObject({
      activationId: activated.activationId,
      programInstanceId: activated.programInstanceId,
      programRevisionId: R,
      sourceReleaseImageId: v2.releaseImageId,
      pinnedReleaseImageId: v1.releaseImageId,
      binding: "unchanged-execution-alias",
      recordId: moved.recordId,
    });
    expect(executor.programActivations()).toEqual([
      { activationId: activated.activationId, sourceReleaseImageId: v2.releaseImageId },
    ]);
    // v2 was held before v1's hold ended; only v2's remains.
    expect(log.holds.map((hold) => [hold.image, hold.releases])).toEqual([
      [v1.releaseImageId, 1],
      [v2.releaseImageId, 0],
    ]);
    expect(await value(call(executor, moved, "hit"))).toBe("r:2");
    // v1's alias retires without waiting for the activation; it keeps serving on v2.
    await executor.disposeVersion(v1.releaseImageId);
    expect(await value(call(executor, moved, "hit"))).toBe("r:3");
    await executor.retireProgram(activated.activationId);
    expect(log.releasedOnce()).toBe(true);
  });

  it("an environment apply on an image with no server code answers no-server-code, retires the program Worker started for it, and the next activation starts another", async () => {
    const base = artifact("v-clientonly");
    const clientOnly = Object.freeze({
      ...base,
      routes: Object.freeze([]),
      serverModules: Object.freeze({}),
    });
    const releaseImageId = await releaseImageIdOfArtifact(clientOnly);
    const selected = await admitSelectedArtifactForServing({
      artifact: clientOnly,
      authority: { releaseImageId },
    });
    const workers: string[] = [];
    const root = await mkdtemp(join(tmpdir(), "karst-program-runtime-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: TENANT,
      deadlineMs: 20_000,
      disposeWaitMs: 10_000,
      onWorkerCreated: (id) => workers.push(id),
    });
    executors.push(executor);
    const active = {
      imageKey: releaseImageId,
      serverModules: clientOnly.serverModules,
      routes: clientOnly.routes,
      serverPackages: clientOnly.serverPackages ?? [],
      logicalVersion: clientOnly.v,
      interpreted: undefined,
      selectedArtifact: selected,
    };
    await expect(
      executor.activateVersion(
        releaseImageId,
        clientOnly.serverModules,
        clientOnly.routes,
        clientOnly.serverPackages,
        clientOnly.v,
        undefined,
        selected,
      ),
    ).resolves.toMatchObject({ kind: "none" });
    const program = () =>
      programServerSuccessor({
        selected,
        appFiles: [],
        programPath: PROGRAM_PATH,
        programSource: COUNTER,
        live: [],
        programRevisionId: R,
      });
    // No Worker yet: the apply has nothing to replace.
    await expect(executor.applyEnvironment({ changes: [], names: [], active })).resolves.toEqual({
      outcome: "no-server-code",
    });
    expect(workers).toHaveLength(0);
    const r = await program();
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe(1);
    expect(workers).toHaveLength(1);
    await expect(executor.applyEnvironment({ changes: [], names: [], active })).resolves.toEqual({
      outcome: "no-server-code",
    });
    await expect(call(executor, r, "hit")).rejects.toEqual(
      coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
    );
    expect(executor.dispositionFor(releaseImageId)).toBeUndefined();
    const next = await program();
    await executor.activateProgram(next.bytes);
    expect(await value(call(executor, next, "hit"))).toBe(1);
    expect(workers).toHaveLength(2);
    await executor.retireProgram(next.binding.activationId);
  });

  describe("on an interpreted generation", () => {
    const ENTRY = `"use server";
import { helper } from "./helper";
let visits = 0;
export function hit() { visits += 1; return { visits, helper: helper() }; }
`;
    const helperOf = (tag: string) => `export function helper() { return "${tag}"; }\n`;
    let version = 0;
    async function interpreted(
      helper: string,
      extra: Readonly<Record<string, string>> = {},
      profile?: NfExecutionProfile,
    ) {
      version += 1;
      const value = await nfArtifact({
        v: `rekey-${version}`,
        tenantId: TENANT,
        source: ENTRY,
        ...(profile === undefined ? {} : { profile }),
        additionalSources: [
          { path: "app/helper.tsx", source: helper },
          ...Object.entries(extra).map(([path, source]) => ({ path, source })),
        ],
      });
      const releaseImageId = await releaseImageIdOfArtifact(value);
      const selected = await admitSelectedArtifactForServing({
        artifact: value,
        authority: { releaseImageId, runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}` },
      });
      return {
        v: value.v,
        artifact: value,
        selected,
        releaseImageId,
        interpreted: interpretedRecordOf(value)!,
      };
    }
    type Interpreted = Awaited<ReturnType<typeof interpreted>>;
    const publish = (executor: ModuleExecutor, image: Interpreted, predecessor?: Interpreted) =>
      executor.activateVersion(
        image.releaseImageId,
        image.artifact.serverModules,
        image.artifact.routes,
        image.artifact.serverPackages ?? [],
        image.v,
        image.interpreted,
        image.selected,
        predecessor?.releaseImageId,
      );
    const counter = (image: Interpreted, activationId?: string) =>
      programServerSuccessor({
        selected: image.selected,
        appFiles: [],
        programPath: PROGRAM_PATH,
        programSource: COUNTER,
        live: [],
        programRevisionId: R,
        ...(activationId === undefined ? {} : { activationId }),
      });

    it("reads a .env name in the project module and an empty process.env in the program", async () => {
      // The Worker copies this process's environment when the generation starts.
      process.env.KARST_PROGRAM_ENV_PROBE = "from-env-file";
      try {
        const executor = await executorFor({
          projectEnvironmentNames: ["KARST_PROGRAM_ENV_PROBE"],
        });
        const a = await interpreted(helperOf("a"), {
          "app/env.tsx": `"use server";\nexport function projectEnv() { return process.env.KARST_PROGRAM_ENV_PROBE ?? null; }\n`,
        });
        await publish(executor, a);
        expect(
          await executor.invoke(
            a.releaseImageId,
            interpretedRouteOf(a.artifact, "projectEnv").handler.id,
            [],
            { event: EVENT, nowMs: NOW_MS },
          ),
        ).toBe("from-env-file");
        const r = await programServerSuccessor({
          selected: a.selected,
          appFiles: [],
          programPath: PROGRAM_PATH,
          programSource: `export function programEnv() { "use server"; return [process.env.KARST_PROGRAM_ENV_PROBE ?? null, Object.keys(process.env).length]; }\n`,
          live: [],
          programRevisionId: R,
        });
        await executor.activateProgram(r.bytes);
        expect(await value(call(executor, r, "programEnv"))).toEqual([null, 0]);
        await executor.retireProgram(r.binding.activationId);
      } finally {
        delete process.env.KARST_PROGRAM_ENV_PROBE;
      }
    });

    it("an environment apply retires the generation's programs: the next call refuses KST_PROGRAM_DISPATCH_REFUSED retired-activation, the hold is released, and a new activation on the active image binds the successor", async () => {
      process.env.KARST_PROGRAM_ENV_PROBE = "sk_test_clientOnly0";
      try {
        const log = holdLog();
        const executor = await executorFor({
          holdProgramSource: log.holdProgramSource,
          projectEnvironmentNames: ["KARST_PROGRAM_ENV_PROBE"],
        });
        // An authored ESM server module: the change takes a new generation.
        const a = await interpreted(helperOf("a"), {
          "app/env.tsx": `"use server";\nimport { same } from "./same";\nexport function projectEnv() { return same(process.env.KARST_PROGRAM_ENV_PROBE ?? null); }\n`,
          "app/same.tsx": `"use esm";\nexport function same(value) { return value; }\n`,
        });
        const projectEnv = () =>
          executor.invoke(
            a.releaseImageId,
            interpretedRouteOf(a.artifact, "projectEnv").handler.id,
            [],
            { event: EVENT, nowMs: NOW_MS },
          );
        const created = await publish(executor, a);
        const r = await counter(a);
        await executor.activateProgram(r.bytes);
        expect(await value(call(executor, r, "hit"))).toBe(1);
        const applied = await executor.applyEnvironment({
          changes: [["KARST_PROGRAM_ENV_PROBE", "sk_test_clientOnly1"]],
          names: ["KARST_PROGRAM_ENV_PROBE"],
          active: {
            imageKey: a.releaseImageId,
            serverModules: a.artifact.serverModules,
            routes: a.artifact.routes,
            serverPackages: a.artifact.serverPackages ?? [],
            logicalVersion: a.v,
            interpreted: a.interpreted,
            selectedArtifact: a.selected,
          },
        });
        expect(applied).toMatchObject({
          outcome: "generation",
          disposition: { kind: "created", stateReset: { reason: "environment-changed" } },
        });
        // Retired as its owner's retirement, never as a shed pin; its hold ended with it.
        await expect(call(executor, r, "hit")).rejects.toEqual(
          coded("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"),
        );
        expect(executor.programActivations()).toEqual([]);
        expect(log.holds.map((hold) => [hold.image, hold.releases])).toEqual([
          [a.releaseImageId, 1],
        ]);
        // A new activation on the same image runs on the successor, with fresh state.
        const next = await counter(a);
        await executor.activateProgram(next.bytes);
        expect(await value(call(executor, next, "hit"))).toBe(1);
        const serving = executor.dispositionFor(a.releaseImageId);
        if (serving === undefined || serving.kind === "none" || created.kind === "none")
          throw new Error("no generation");
        expect(serving.instanceId).not.toBe(created.instanceId);
        expect(await projectEnv()).toBe("sk_test_clientOnly1");
        await executor.retireProgram(next.binding.activationId);
      } finally {
        delete process.env.KARST_PROGRAM_ENV_PROBE;
      }
    });

    describe("an environment apply in place", () => {
      const SECRET = "KARST_PROGRAM_ENV_SECRET";
      const PUBLIC = "PUBLIC_KARST_PROGRAM_ENV";
      const APP = {
        "app/env.tsx": `"use server";
const secretAtLoad = process.env.${SECRET} ?? null;
const publicAtLoad = import.meta.env.${PUBLIC} ?? null;
export function projectEnv() {
  return [process.env.${SECRET} ?? null, secretAtLoad, import.meta.env.${PUBLIC} ?? null, publicAtLoad];
}
`,
      };
      /** `hit` answers the program's own state, its `import.meta.env` row live and as a `const` saw it, and its empty `process.env`. */
      const programOf = (extra = "") => `let visits = 0;
const atLoad = import.meta.env.${PUBLIC} ?? null;
${extra}
export function hit() {
  "use server";
  visits = visits + 1;
  return [visits, import.meta.env.${PUBLIC} ?? null, atLoad, Object.keys(process.env).length];
}
`;
      const activeOf = (image: Interpreted) => ({
        imageKey: image.releaseImageId,
        serverModules: image.artifact.serverModules,
        routes: image.artifact.routes,
        serverPackages: image.artifact.serverPackages ?? [],
        logicalVersion: image.v,
        interpreted: image.interpreted,
        selectedArtifact: image.selected,
      });
      const projectEnv = (executor: ModuleExecutor, image: Interpreted) =>
        executor.invoke(
          image.releaseImageId,
          interpretedRouteOf(image.artifact, "projectEnv").handler.id,
          [],
          { event: EVENT, nowMs: NOW_MS },
        );
      const programFor = (image: Interpreted, programSource: string) =>
        programServerSuccessor({
          selected: image.selected,
          appFiles: [],
          programPath: PROGRAM_PATH,
          programSource,
          live: [],
          programRevisionId: R,
        });
      const set = (secret: string, pub: string) => {
        process.env[SECRET] = secret;
        process.env[PUBLIC] = pub;
      };
      afterEach(() => {
        delete process.env[SECRET];
        delete process.env[PUBLIC];
      });

      it("a change no program can read keeps the program's instance and state; a PUBLIC_ change reaches the live program instance, which answers as one activated under the new environment", async () => {
        set("sk_test_value_0", "public-0");
        const log = holdLog();
        const executor = await executorFor({
          holdProgramSource: log.holdProgramSource,
          projectEnvironmentNames: [SECRET, PUBLIC],
        });
        const a = await interpreted(helperOf("a"), APP);
        const created = await publish(executor, a);
        const r = await programFor(a, programOf());
        await executor.activateProgram(r.bytes);
        expect(await value(call(executor, r, "hit"))).toEqual([1, "public-0", "public-0", 0]);
        // The secret alone: the program's rows do not change.
        await expect(
          executor.applyEnvironment({
            changes: [[SECRET, "sk_test_value_1"]],
            names: [SECRET, PUBLIC],
            active: activeOf(a),
          }),
        ).resolves.toEqual({ outcome: "in-place" });
        expect(await projectEnv(executor, a)).toEqual([
          "sk_test_value_1",
          "sk_test_value_1",
          "public-0",
          "public-0",
        ]);
        expect(await value(call(executor, r, "hit"))).toEqual([2, "public-0", "public-0", 0]);
        await expect(
          executor.applyEnvironment({
            changes: [[PUBLIC, "public-1"]],
            names: [SECRET, PUBLIC],
            active: activeOf(a),
          }),
        ).resolves.toEqual({ outcome: "in-place" });
        expect(executor.dispositionFor(a.releaseImageId)).toEqual(created);
        expect(await projectEnv(executor, a)).toEqual([
          "sk_test_value_1",
          "sk_test_value_1",
          "public-1",
          "public-1",
        ]);
        // The same activation, with its state, its hold never released.
        const warm = await value(call(executor, r, "hit"));
        expect(warm).toEqual([3, "public-1", "public-1", 0]);
        expect(executor.programActivations()).toHaveLength(1);
        expect(log.holds.map((hold) => hold.releases)).toEqual([0]);
        // Cold: an executor started under the new environment answers the same, state apart.
        const cold = await executorFor({ projectEnvironmentNames: [SECRET, PUBLIC] });
        await publish(cold, a);
        const fresh = await programFor(a, programOf());
        await cold.activateProgram(fresh.bytes);
        expect(await value(call(cold, fresh, "hit"))).toEqual([1, ...(warm as unknown[]).slice(1)]);
        expect(await projectEnv(cold, a)).toEqual(await projectEnv(executor, a));
        await cold.retireProgram(fresh.binding.activationId);
        await executor.retireProgram(r.binding.activationId);
      });

      it("a program call that meets a PUBLIC_ apply refuses KST_PREVIEW_BLOCKS_DATA_ACCESS with the apply's own reason and message, and runs once the apply ends", async () => {
        set("sk_test_value_0", "public-0");
        const executor = await executorFor({ projectEnvironmentNames: [SECRET, PUBLIC] });
        // An application call that runs for a while: the apply's drain waits for it.
        const a = await interpreted(
          helperOf("a"),
          {
            ...APP,
            "app/spin.tsx": `"use server";
export function spin(ms: number) { const end = Date.now() + ms; while (Date.now() < end) {} return ms; }
`,
          },
          {
            ...NF_TEST_PROFILE,
            invocationResources: { ...NF_TEST_PROFILE.invocationResources, fuel: 1_000_000_000 },
          },
        );
        await publish(executor, a);
        const r = await programFor(a, programOf());
        await executor.activateProgram(r.bytes);
        expect(await value(call(executor, r, "hit"))).toEqual([1, "public-0", "public-0", 0]);
        const spinning = executor.invoke(
          a.releaseImageId,
          interpretedRouteOf(a.artifact, "spin").handler.id,
          [300],
          { event: EVENT, nowMs: NOW_MS },
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        let ended = false;
        const applying = executor
          .applyEnvironment({
            changes: [[PUBLIC, "public-1"]],
            names: [SECRET, PUBLIC],
            active: activeOf(a),
          })
          .finally(() => {
            ended = true;
          });
        // Program calls until one meets the apply's turn, which holds until the Worker answered.
        let refused: unknown;
        while (refused === undefined && !ended) {
          await call(executor, r, "hit").catch((error: unknown) => {
            refused = error;
          });
        }
        expect(refused).toMatchObject({
          code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
          fault: "user",
          message: expect.stringContaining("a change to this app's environment is being applied"),
          repair: { id: "retry-after", params: { reason: "environment-apply", use: "program" } },
        });
        await expect(applying).resolves.toEqual({ outcome: "in-place" });
        await expect(spinning).resolves.toBe(300);
        expect(await value(call(executor, r, "hit"))).toMatchObject({
          1: "public-1",
          2: "public-1",
        });
        await executor.retireProgram(r.binding.activationId);
      });

      it("a program instance that cannot take the change reverts the application instance already applied: every instance keeps its rows and state, and the apply takes the generation path", async () => {
        set("sk_test_value_0", "https://one.test");
        // The successor's Worker cannot be created: the generation path fails and the old
        // generation, which the in-place update left as it was, keeps serving.
        let workers = 0;
        const executor = await executorFor({
          projectEnvironmentNames: [SECRET, PUBLIC],
          workerFactory: (url, options) => {
            workers += 1;
            if (workers > 1) throw new Error("no second Worker");
            return nodeWorkerFactory(url, options);
          },
        });
        const a = await interpreted(helperOf("a"), APP);
        const created = await publish(executor, a);
        const r = await programFor(
          a,
          programOf(`function required(value: string | undefined): string {
  if (value === undefined || !value.startsWith("https://")) throw new Error("bad origin " + value);
  return value;
}
const origin = required(import.meta.env.${PUBLIC});
export function originOf() {
  "use server";
  return origin;
}`),
        );
        await executor.activateProgram(r.bytes);
        const before = [1, "https://one.test", "https://one.test", 0];
        expect(await value(call(executor, r, "hit"))).toEqual(before);
        const failed = await executor.applyEnvironment({
          changes: [
            [SECRET, "sk_test_value_1"],
            [PUBLIC, "sk_test_value_2"],
          ],
          names: [SECRET, PUBLIC],
          active: activeOf(a),
        });
        expect(failed).toMatchObject({ outcome: "failed" });
        expect(JSON.stringify(failed)).not.toContain("sk_test_value");
        // The generation path ran: it asked for a second Worker.
        expect(workers).toBe(2);
        expect(executor.dispositionFor(a.releaseImageId)).toEqual(created);
        // The application instance applied first and was reverted with the Worker's environment.
        expect(await projectEnv(executor, a)).toEqual([
          "sk_test_value_0",
          "sk_test_value_0",
          "https://one.test",
          "https://one.test",
        ]);
        expect(await value(call(executor, r, "hit"))).toEqual([2, ...before.slice(1)]);
        expect(await value(call(executor, r, "originOf"))).toBe("https://one.test");
        await executor.retireProgram(r.binding.activationId);
      });
    });

    it("answers an uncaught interpreter-raised TypeError as KST_INTERPRETED_FORM_UNSUPPORTED user; a caught one returns", async () => {
      const spreads = {
        "app/spread.tsx": `"use server";
export function spread() { return [...(5 as any)]; }
export function spreadCaught() {
  try { return [...(5 as any)]; } catch (error) { return [error instanceof TypeError, (error as Error).name]; }
}
`,
      };
      const executor = await executorFor();
      const a = await interpreted(helperOf("a"), spreads);
      await publish(executor, a);
      const invoke = (id: string, args: readonly unknown[]) =>
        executor.invoke(a.releaseImageId, id, args, { event: EVENT, nowMs: NOW_MS });
      expect(await invoke(interpretedRouteOf(a.artifact, "spreadCaught").handler.id, [])).toEqual([
        true,
        "TypeError",
      ]);
      // Uncaught, the Worker reports the error's interpreter code and the serve runner classifies it.
      const outcome = await runMutationServe(
        interpretedRouteOf(a.artifact, "spread"),
        { tenantId: TENANT, me: null, requestId: "req-spread" },
        {},
        { v: a.v },
        {
          invokeLinked: (handler, args) => invoke(handler.id, args),
          meter: new RequestMeter({ allocPerRequest: 100_000_000, residueDeadlineMs: 1000 }),
          fetchRow: async () => null,
          entities: new Map(),
          writeDrain: async () => undefined,
          recordSink: async () => undefined,
          nowPin: makeNowPin(() => NOW_MS),
          mutationId: "req-spread",
        },
      );
      expect(outcome).toMatchObject({
        kind: "abort",
        code: "KST_INTERPRETED_FORM_UNSUPPORTED",
        fault: "user",
      });
      // An in-place update whose initializer raises one reverts naming that code (KST_SERVER_MODULE_INIT_FAILED).
      const b = await interpreted(
        'const spread: unknown[] = [...(5 as any)];\nexport function helper() { return "b" + spread.length; }\n',
        spreads,
      );
      await expect(publish(executor, b, a)).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_INIT_FAILED",
        reason: "initialization-threw",
        repair: {
          params: { reason: "initialization-threw", causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED" },
        },
      });
    });

    it("keeps serving after the ordinary in-place publication; the rekey keeps its state", async () => {
      const log = holdLog();
      const executor = await executorFor({ holdProgramSource: log.holdProgramSource });
      const a = await interpreted(helperOf("a"));
      const b = await interpreted(helperOf("b"));
      await publish(executor, a);
      const r = await counter(a);
      const activated = await executor.activateProgram(r.bytes);
      expect(await value(call(executor, r, "hit"))).toBe(1);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      // Until its page rebinds, the activation still serves on a.
      expect(await value(call(executor, r, "hit"))).toBe(2);

      const moved = await counter(b, r.binding.activationId);
      const rekeyed = await executor.updateProgram(updateOf(moved, r));
      expect(rekeyed).toMatchObject({
        programInstanceId: activated.programInstanceId,
        sourceReleaseImageId: b.releaseImageId,
        pinnedReleaseImageId: a.releaseImageId,
        binding: "unchanged-execution-alias",
      });
      expect(await value(call(executor, moved, "hit"))).toBe(3);
      expect(log.holds.map((hold) => [hold.image, hold.releases])).toEqual([
        [a.releaseImageId, 1],
        [b.releaseImageId, 0],
      ]);
      await executor.disposeVersion(a.releaseImageId);
      expect(await value(call(executor, moved, "hit"))).toBe(4);
      await executor.retireProgram(activated.activationId);
    });

    it("after a fallback generation the rekey refuses KST_PROGRAM_SERVER_UPDATE_REFUSED image-mismatch and keeps the activation", async () => {
      const log = holdLog();
      const executor = await executorFor({ holdProgramSource: log.holdProgramSource });
      // b drops a module that declares a class, which takes the coded-reset path: b runs on a new
      // generation.
      const a = await interpreted(helperOf("a"), {
        "app/old.tsx":
          '"use server";\nclass Box { n = 0; }\nconst box = new Box();\nexport function oldHit() { box.n += 1; return box.n; }\n',
      });
      const b = await interpreted(helperOf("b"));
      await publish(executor, a);
      const r = await counter(a);
      await executor.activateProgram(r.bytes);
      expect(await value(call(executor, r, "hit"))).toBe(1);
      await expect(publish(executor, b, a)).resolves.toMatchObject({
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "class-changed" },
      });
      const moved = await counter(b, r.binding.activationId);
      await expect(executor.updateProgram(updateOf(moved, r))).rejects.toMatchObject({
        code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
        reason: "image-mismatch",
        repair: {
          id: "readmit-program",
          params: { reason: "image-mismatch", detail: b.releaseImageId },
        },
      });
      // No hold was taken on b; the activation keeps a, its hold and its state.
      expect(log.holds.map((hold) => [hold.image, hold.releases])).toEqual([[a.releaseImageId, 0]]);
      expect(executor.programActivations()).toEqual([
        { activationId: r.binding.activationId, sourceReleaseImageId: a.releaseImageId },
      ]);
      expect(await value(call(executor, r, "hit"))).toBe(2);
      await executor.retireProgram(r.binding.activationId);
    });

    it("counts each record's binding of an ESM module from send to its end", async () => {
      // The `server-host.module-bindings` marks: the module's count after each change.
      const history: number[] = [];
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: () => {},
        span: () => {},
        mark: (name: string, fields?: { modulePath?: unknown; count?: unknown }) => {
          if (name === "server-host.module-bindings" && fields?.modulePath === "app/tools.js")
            history.push(fields.count as number);
        },
      };
      try {
        const TOOLS = '"use esm";\nexport function tool() { return 1; }\n';
        const tools = {
          "app/tools.tsx": TOOLS,
          "app/use.tsx": `"use server";\nimport { tool } from "./tools";\nexport function useTool() { return tool(); }\n`,
        };
        const executor = await executorFor();
        const a = await interpreted(helperOf("a"), tools);
        const b = await interpreted(helperOf("b"), tools);
        await publish(executor, a);
        expect(history).toEqual([1]);

        const program = (tag: string, revision: `mpr1_b3:${string}`, activationId?: string) =>
          programServerSuccessor({
            selected: a.selected,
            appFiles: [{ path: "app/tools.tsx", source: TOOLS }],
            programPath: PROGRAM_PATH,
            programSource: `import { tool } from "../app/tools";\nexport function hit() { "use server"; return "${tag}" + tool(); }\n`,
            live: [],
            programRevisionId: revision,
            ...(activationId === undefined ? {} : { activationId }),
          });
        const r = await program("r", R);
        await executor.activateProgram(r.bytes);
        expect(await value(call(executor, r, "hit"))).toBe("r1");
        // A program update reserves its target on send; its commit releases the running record's.
        const t = await program("t", `mpr1_b3:${"b".repeat(32)}`, r.binding.activationId);
        await executor.updateProgram(updateOf(t, r));
        expect(await value(call(executor, t, "hit"))).toBe("t1");
        // So does an in-place interpreted update.
        await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
        expect(history).toEqual([1, 2, 3, 2, 3, 2]);
        // A discarded in-place prepare releases its reservation.
        const c = await interpreted(helperOf("c"), tools);
        const prepared = await executor.prepareVersion(
          c.releaseImageId,
          c.artifact.serverModules,
          c.artifact.routes,
          c.artifact.serverPackages ?? [],
          c.v,
          c.interpreted,
          c.selected,
          b.releaseImageId,
        );
        await prepared.discard();
        expect(history).toEqual([1, 2, 3, 2, 3, 2, 3, 2]);
        // Retirement releases the program record's; the generation's end the program's.
        await executor.retireProgram(r.binding.activationId);
        await executor.disposeAll();
        expect(history).toEqual([1, 2, 3, 2, 3, 2, 3, 2, 1, 0]);
      } finally {
        delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      }
    });
  });
});

describe("Program activations across a server module re-import", () => {
  // Each case starts its own executor: it reads one Worker lineage from a fresh predecessor.
  // Images are memoized by version (`nativeImage`).
  const R = `mpr1_b3:${"c".repeat(32)}` as const;
  const STABLE = 'export function stable(): string { return "s"; }\n';
  const toolsOf = (tag: string, fresh = false) =>
    `export function tool(): string { return "t-${tag}"; }\n${
      fresh ? `export function fresh(): string { return "fresh-${tag}"; }\n` : ""
    }`;
  /** `tools` and `stable` reach the server graph through compiled routes. */
  const OPS = `import { tool } from "./tools";
import { stable } from "./stable";
export async function useTool(): Promise<string> { "use server"; return tool(); }
export async function useStable(): Promise<string> { "use server"; return stable(); }
`;
  const APP = `import { action } from "@solidjs/router";
import { useTool, useStable } from "./ops";
const useToolAction = action(useTool, "useTool");
const useStableAction = action(useStable, "useStable");
export function App() { return <main />; }
`;
  const image = (tag: string, fresh = false) =>
    nativeImage(`program-reimport-${tag}${fresh ? "-fresh" : ""}`, {
      "src/tools.ts": toolsOf(tag, fresh),
      "src/stable.ts": STABLE,
      "src/ops.ts": OPS,
      "src/App.tsx": APP,
    });
  const USES_TOOL = `import { tool } from "../src/tools";
export function hit() { "use server"; return tool(); }
`;
  const USES_STABLE = `import { stable } from "../src/stable";
export function hit() { "use server"; return stable(); }
`;
  /** A program against `source`, whose `tools` file is `tools`. */
  const program = (
    source: NativeImage,
    tools: string,
    programSource: string,
    options: { readonly activationId?: string; readonly revision?: `mpr1_b3:${string}` } = {},
  ) =>
    programServerSuccessor({
      selected: source.selected,
      appFiles: [
        { path: "src/tools.ts", source: tools },
        { path: "src/stable.ts", source: STABLE },
      ],
      programPath: PROGRAM_PATH,
      programSource,
      live: [],
      programRevisionId: options.revision ?? R,
      ...(options.activationId === undefined ? {} : { activationId: options.activationId }),
    });
  const reimportExecutor = async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-program-reimport-"));
    roots.push(root);
    const workers: string[] = [];
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: REIMPORT_TENANT,
      deadlineMs: 20_000,
      // A failed case leaves activations bound; disposal must finish inside the hook's bound.
      disposeWaitMs: 2_000,
      onWorkerCreated: (id) => workers.push(id),
    });
    executors.push(executor);
    return { executor, workers };
  };
  const publishImage = (executor: ModuleExecutor, target: NativeImage, predecessor?: NativeImage) =>
    executor.activateVersion(
      target.imageId,
      target.artifact.serverModules,
      target.artifact.routes,
      target.artifact.serverPackages ?? [],
      target.artifact.v,
      undefined,
      target.selected,
      predecessor?.imageId,
    );
  const prepareImage = (executor: ModuleExecutor, target: NativeImage, predecessor: NativeImage) =>
    executor.prepareVersion(
      target.imageId,
      target.artifact.serverModules,
      target.artifact.routes,
      target.artifact.serverPackages ?? [],
      target.artifact.v,
      undefined,
      target.selected,
      predecessor.imageId,
    );
  /**
   * Counter totals while `run` executes, and the `server-host.module-bindings` count of
   * `src/tools.js` after each change (the `@karst/crypto/work` sink).
   */
  async function observed<T>(
    run: (toolBindings: readonly number[]) => Promise<T>,
  ): Promise<{ readonly value: T; readonly counts: ReadonlyMap<string, number> }> {
    const counts = new Map<string, number>();
    const toolBindings: number[] = [];
    (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: (name: string, fields?: { modulePath?: unknown; count?: unknown }) => {
        if (name === "server-host.module-bindings" && fields?.modulePath === "src/tools.js")
          toolBindings.push(fields.count as number);
      },
    };
    try {
      return { value: await run(toolBindings), counts };
    } finally {
      delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
    }
  }

  it("re-imports past an activation that binds nothing reloaded; binding a reloaded module takes a new generation (live-binding)", async () => {
    const { executor, workers } = await reimportExecutor();
    const [a, b, c] = await Promise.all([image("a"), image("b"), image("c")]);
    await publishImage(executor, a);
    const s = await program(a, toolsOf("a"), USES_STABLE);
    await executor.activateProgram(s.bytes);
    expect(await value(call(executor, s, "hit"))).toBe("s");
    const { value: updated, counts: reimported } = await observed(() =>
      publishImage(executor, b, a),
    );
    expect(updated).toMatchObject({ kind: "updated" });
    expect(reimported.get("server-host.reimport.applied")).toBe(1);
    expect(await value(call(executor, s, "hit"))).toBe("s");
    // An activation binding `tools` makes the next edit of `tools` take a new Worker.
    const r = await program(b, toolsOf("b"), USES_TOOL, { revision: `mpr1_b3:${"d".repeat(32)}` });
    await executor.activateProgram(r.bytes);
    expect(await value(call(executor, r, "hit"))).toBe("t-b");
    const { value: fallback, counts } = await observed(() => publishImage(executor, c, b));
    expect(fallback.kind).toBe("created");
    expect(counts.get("server-host.reimport.ineligible.live-binding")).toBe(1);
    expect(workers).toHaveLength(2);
    expect(await value(call(executor, r, "hit"))).toBe("t-b");
    await executor.retireProgram(s.binding.activationId);
    await executor.retireProgram(r.binding.activationId);
  });

  it("falls back when an activation binding a reloaded module is in flight across prepare and publish", async () => {
    const { executor, workers } = await reimportExecutor();
    const [a, b] = await Promise.all([image("a"), image("b")]);
    await publishImage(executor, a);
    const r = await program(a, toolsOf("a"), USES_TOOL);
    const { value: fallback, counts } = await observed(async (toolBindings) => {
      const prepared = await prepareImage(executor, b, a);
      const activating = executor.activateProgram(r.bytes);
      // The activation reserves `tools` when it is sent, before it finishes.
      await until(() => toolBindings.includes(1));
      const published = await prepared.publish();
      await activating;
      return published;
    });
    expect(fallback.kind).toBe("created");
    expect(counts.get("server-host.reimport.fallback.live-binding")).toBe(1);
    expect(workers).toHaveLength(2);
    expect(await value(call(executor, r, "hit"))).toBe("t-a");
    await executor.retireProgram(r.binding.activationId);
  });

  it("binds a new activation after the re-import to the current copy, including a helper new in it; a second admission reuses the descriptor", async () => {
    const { executor } = await reimportExecutor();
    const [a, b] = await Promise.all([image("a"), image("b", true)]);
    await publishImage(executor, a);
    await expect(publishImage(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
    // The first admission verifies revision 1's served descriptor; the second finds it cached.
    const first = await program(
      b,
      toolsOf("b", true),
      `import { tool, fresh } from "../src/tools";
export function hit() { "use server"; return [tool(), fresh()]; }
`,
    );
    await executor.activateProgram(first.bytes);
    expect(await value(call(executor, first, "hit"))).toEqual(["t-b", "fresh-b"]);
    const second = globalThis.crypto.randomUUID();
    await executor.activateProgram(reissued(first, second));
    expect(
      await value(executor.invokeProgram(second, first.entries.get("hit")!, [], { nowMs: NOW_MS })),
    ).toEqual(["t-b", "fresh-b"]);
    await executor.retireProgram(first.binding.activationId);
    await executor.retireProgram(second);
  });

  it("binds an activation that binds nothing reloaded and straddles apply", async () => {
    // The admission starts before publish and is not held, so its proof may read
    // revision 0 and finish after apply; either order must bind.
    const { executor } = await reimportExecutor();
    const [a, b] = await Promise.all([image("a"), image("b")]);
    await publishImage(executor, a);
    const s = await program(a, toolsOf("a"), USES_STABLE);
    const prepared = await prepareImage(executor, b, a);
    const [activated, published] = await Promise.all([
      executor.activateProgram(s.bytes),
      prepared.publish(),
    ]);
    expect(published).toMatchObject({ kind: "updated" });
    expect(activated.sourceReleaseImageId).toBe(a.imageId);
    expect(await value(call(executor, s, "hit"))).toBe("s");
    await executor.retireProgram(s.binding.activationId);
  });

  it("refuses a record naming the older image when a module it binds was reloaded (KST_PROGRAM_SOURCE_IMAGE_UNPROVEN), and binds one whose modules are unchanged", async () => {
    const { executor } = await reimportExecutor();
    const [a, b] = await Promise.all([image("a"), image("b")]);
    await publishImage(executor, a);
    await expect(publishImage(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
    const r = await program(a, toolsOf("a"), USES_TOOL);
    await expect(executor.activateProgram(r.bytes)).rejects.toMatchObject({
      code: "KST_PROGRAM_SOURCE_IMAGE_UNPROVEN",
      reason: "unproved-image-alias",
    });
    const s = await program(a, toolsOf("a"), USES_STABLE, {
      revision: `mpr1_b3:${"e".repeat(32)}`,
    });
    await executor.activateProgram(s.bytes);
    expect(await value(call(executor, s, "hit"))).toBe("s");
    await executor.retireProgram(s.binding.activationId);
  });
});
