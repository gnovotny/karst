import { Buffer } from "node:buffer";
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import type { NormProject } from "@karst/nf-transform";
import {
  admitPatchManifest,
  asReleaseImageId,
  certifiedSourceTargetV1,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  runtimeSignalPlanV1,
  type CertifiedSourceTargetV1,
  type PatchManifest,
  type ReleaseImageId,
  type RevisionManifest,
  type RuntimeSignalPlanV1,
  type SlotId,
} from "@karst/atlas";

import { deriveProject } from "../../authoring/src/project-derive";
import { clientInputForRevision, type EmitRevisionInput, type EmittedModule } from "../src";
import {
  emitRevision as emitRevisionWithAuthority,
  type EcosystemBundleBuilder,
} from "../src/compile/emit-revision";
import { frozenClientLibraryFixture } from "./frozen-client-library-fixture";
import { linkedDelta } from "./linked-deltas";
// @ts-expect-error serve.mjs is an untyped ESM browser-harness helper.
import { serveMemory } from "./differential/serve.mjs";
import { newChromeContext } from "./shared-chrome";

const PROJECT_ID = `npr2_b3:${"1".repeat(32)}` as const;
const MAIN = "app/main.tsx";

function acceptedSource(label: string): string {
  return `import { createSignal } from "solid-js";

export function App() {
  const [seen, setSeen] = createSignal("idle-${label}");
  function makeHandler(
    context: { readonly label: string },
    write: (value: string) => void,
  ): () => void {
    let calls = 0;
    return () => {
      calls += 1;
      write(context.label + ":" + String(calls));
    };
  }
  const context = { label: "${label}" };
  const handler = makeHandler(context, setSeen);
  return <main>
    <button id="invoke" onClick={handler}>Invoke ${label}</button>
    <output id="seen">{seen()}</output>
  </main>;
}
`;
}

const INVALID_SUCCESSOR_SOURCE = `import { createSignal } from "solid-js";

export function App() {
  const [seen, setSeen] = createSignal("idle-invalid");
  if (true) {
    const siblingOnly = { label: "invalid" };
    void siblingOnly;
  }
  const handler = () => setSeen(siblingOnly.label);
  return <main>
    <button id="invoke" onClick={handler}>Invoke invalid</button>
    <output id="seen">{seen()}</output>
  </main>;
}
`;

function normalizedProject(derived: Awaited<ReturnType<typeof deriveProject>>): NormProject {
  return {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
}

async function admittedInput(source: string): Promise<{
  readonly input: EmitRevisionInput;
  readonly retainedDependencies: readonly string[];
}> {
  const derived = await deriveProject([{ path: MAIN, source }]);
  const input = clientInputForRevision({
    routing: undefined,
    project: normalizedProject(derived),
    projectId: PROJECT_ID,
  });
  if (input === undefined) throw new Error("clientInputForRevision returned undefined");
  const retainedDependencies = derived.files.flatMap((file) =>
    [...file.module.admittedClosures.values()].flatMap((closure) =>
      closure.disposition === "retained-compiled"
        ? closure.dependencies.map((dependency) => dependency.reference.name)
        : [],
    ),
  );
  return { input, retainedDependencies };
}

async function frozenAuthority(): Promise<EcosystemBundleBuilder> {
  const library = await frozenClientLibraryFixture();
  return Object.assign(
    async () => {
      throw new Error("retained-closure lifecycle fixture has no ecosystem imports");
    },
    { library },
  );
}

const ROSTER_ID = `b3:${"4".repeat(32)}` as const;

/** The cold target carries no correspondence: it continues nothing. */
function coldTarget(): CertifiedSourceTargetV1 {
  return certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "retained", walEpoch: "epoch", seq: 0, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    rosterId: ROSTER_ID,
  });
}

/**
 * A hand-built runtime signal plan for the ONE `createSignal` the fixture's `App` declares.
 *
 * `client-runtime` cannot derive a plan; that a supplier really emits these facts is the daemon
 * suite's job. What this probe needs from the plan is only that it names the token the compiled
 * module actually carries — which the case asserts against the emitted bytes before using it.
 */
function signalPlanFor(input: {
  readonly sourceTarget: CertifiedSourceTargetV1;
  readonly imageId: ReleaseImageId;
  readonly predecessorImageId: ReleaseImageId | null;
  readonly slot: SlotId;
}): RuntimeSignalPlanV1 {
  return runtimeSignalPlanV1({
    revision: 1,
    sourceTarget: input.sourceTarget,
    imageId: input.imageId,
    predecessorImageId: input.predecessorImageId,
    origins: [
      {
        originId: "o0",
        declarationSlot: input.slot,
        declaration: {
          rosterId: ROSTER_ID,
          ref: {
            container: {
              kind: "declaration",
              declaration: { scope: "module", modulePath: MAIN, localName: "App" },
            },
            siteId: "s1",
          },
        },
        fingerprint: `b3:${"9".repeat(32)}`,
        transferable: true,
        predecessor:
          input.predecessorImageId === null
            ? { kind: "none", reason: "unmatched-target" }
            : { kind: "preserved", originId: "o0", declarationSlot: input.slot },
      },
    ],
    links: [],
    untagged: [],
    moves: [],
  });
}

function revisionManifest(
  input: EmitRevisionInput,
  emitted: Awaited<ReturnType<typeof emitRevisionWithAuthority>>,
  /** Carried only by the continuity probe; the lifecycle case boots without correspondence. */
  correspondence?: "signal-plan",
): RevisionManifest {
  const imageId = asReleaseImageId(emitted.cold.hash);
  const sourceTarget = coldTarget();
  return {
    imageId,
    compilerExecutionId: emitted.cold.hash,
    projectId: input.projectId,
    library: [{ url: emitted.library.url, hash: emitted.library.hash }],
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.entry,
    ecosystemTouched: [...emitted.ecosystemTouched],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
    ...(correspondence === undefined
      ? {}
      : {
          sourceTarget,
          applicationPlan: currentClientApplicationPlanV1({
            revision: 1,
            sourceTarget,
            imageId,
            predecessorImageId: null,
            bindings: [],
            renames: [],
            disposals: [],
          }),
          signalPlan: signalPlanFor({
            sourceTarget,
            imageId,
            predecessorImageId: null,
            slot: input.entry,
          }),
        }),
  };
}

function patchManifest(
  predecessor: RevisionManifest,
  input: EmitRevisionInput,
  emitted: Awaited<ReturnType<typeof emitRevisionWithAuthority>>,
  entryDelta: EmittedModule,
  /** A preserving plan for the probe; the lifecycle case keeps the empty one. */
  signalPlan?: (target: CertifiedSourceTargetV1, imageId: ReleaseImageId) => RuntimeSignalPlanV1,
): PatchManifest {
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: { sessionId: "retained", walEpoch: "epoch", seq: 1, projectId: PROJECT_ID },
    acceptedRevisionId: `apr2_b3:${"2".repeat(32)}`,
    acceptedTransitionId: `apt3_b3:${"3".repeat(32)}`,
    correspondenceId: `pci1_b3:${"7".repeat(32)}`,
    rosterId: ROSTER_ID,
  });
  return admitPatchManifest({
    imageId: asReleaseImageId(emitted.cold.hash),
    compilerExecutionId: emitted.cold.hash,
    projectId: input.projectId,
    library: [{ url: emitted.library.url, hash: emitted.library.hash }],
    cold: { url: emitted.cold.url, hash: emitted.cold.hash },
    entry: input.entry,
    ecosystemTouched: [],
    authoredImportTables: emitted.authoredImportTables,
    projectNamespaces: emitted.projectNamespaces,
    predecessorImageId: predecessor.imageId,
    deltas: [{ slot: input.entry, url: entryDelta.url, hash: entryDelta.hash }],
    removed: [],
    sourceTarget,
    applicationPlan: currentClientApplicationPlanV1({
      revision: 1,
      sourceTarget,
      imageId: asReleaseImageId(emitted.cold.hash),
      predecessorImageId: predecessor.imageId,
      bindings: [],
      renames: [],
      disposals: [],
    }),
    signalPlan:
      signalPlan === undefined
        ? emptyRuntimeSignalPlanV1(
            sourceTarget,
            asReleaseImageId(emitted.cold.hash),
            predecessor.imageId,
          )
        : signalPlan(sourceTarget, asReleaseImageId(emitted.cold.hash)),
  });
}

/**
 * `KST_SIGNAL_STATE_REINITIALIZED` is non-blocking success metadata, not a delivery diagnostic.
 *
 * These manifests carry `emptyRuntimeSignalPlanV1`, so the successor's `createSignal` has no
 * origin row to be paired against and its state is initialized rather than transferred — which is
 * exactly what the code reports. The rows are informational (fault `user`, no repair; the
 * registry row's repair cell is `—`), the install still commits, and `patch.failed` is unchanged,
 * so every delivery assertion below stays about delivery. `continuityNotices` is asserted
 * separately where it matters.
 */
const DELIVERY_ONLY = (rows: readonly unknown[]): readonly unknown[] =>
  rows.filter(
    (row) => (row as { readonly code?: unknown }).code !== "KST_SIGNAL_STATE_REINITIALIZED",
  );

/**
 * The harness page both Chrome cases boot: the real built library, the real `bootClientRevision`
 * and `applyPatch`, and nothing else. Diagnostics and the patch outcome are read back through
 * globals rather than reconstructed from the DOM.
 */
function pageHtml(libraryUrl: string): string {
  return `<!doctype html><html><body><div id="root"></div><script type="module">
        const library = await import(${JSON.stringify(libraryUrl)});
        const importModule = (url) => import(url);
        const refuseInvocation = () => Promise.resolve({
          ok: false,
          code: "KST_SERVER_TRANSPORT_UNAVAILABLE",
          fault: "system",
          message: "retained-closure lifecycle fixture has no server operations",
          repair: { id: "retry-after", params: { phase: "pre-accept" } },
        });
        const invocation = {
          accept: refuseInvocation,
          acceptServerReference: refuseInvocation,
        };
        const ports = {
          mount: document.querySelector("#root"),
          moduleBroker: {
            importServed: (ref) => importModule(ref.url),
            importAuthored: async () => { throw new Error("unexpected authored dynamic import"); },
          },
          invocation,
          report: (diagnostic) => {
            globalThis.__T4_DIAGNOSTICS ??= [];
            globalThis.__T4_DIAGNOSTICS.push(diagnostic);
          },
        };
        globalThis.__T4_BOOT = async (manifest) => {
          const boot = await library.bootClientRevision(manifest, ports);
          globalThis.__T4_DISPOSE = boot.dispose;
        };
        globalThis.__T4_PATCH = async (manifest) => {
          const handle = await library.bootClientRevision.applyPatch(manifest, ports);
          const failed = handle.failed.map((row) => row.code);
          let commitError = null;
          if (failed.length === 0) {
            try {
              handle.commit();
              library.flush();
            } catch (error) {
              commitError = {
                name: error?.name,
                message: error?.message,
                code: error?.code,
                params: error?.params,
                repairId: error?.repairId,
                stack: error?.stack,
              };
            }
          }
          globalThis.__T4_PATCH_RESULT = {
            imageId: handle.imageId,
            landed: [...handle.landed],
            failed,
            commitError,
          };
        };
      </script></body></html>`;
}

async function readApplication(page: Page) {
  const read = await page.evaluate(() => ({
    button: document.querySelector("#invoke")?.textContent ?? null,
    seen: document.querySelector("#seen")?.textContent ?? null,
    rootChildren: document.querySelector("#root")?.childElementCount ?? -1,
    diagnostics: (globalThis as unknown as { __T4_DIAGNOSTICS?: unknown[] }).__T4_DIAGNOSTICS ?? [],
    patch: (globalThis as unknown as { __T4_PATCH_RESULT?: unknown }).__T4_PATCH_RESULT ?? null,
  }));
  return {
    ...read,
    continuityNotices: read.diagnostics.filter(
      (row) => (row as { readonly code?: unknown }).code === "KST_SIGNAL_STATE_REINITIALIZED",
    ),
    diagnostics: DELIVERY_ONLY(read.diagnostics),
  };
}

describe("retained-closure successor lifecycle", () => {
  it("activates a valid emitted successor and keeps it working after the next successor is refused", async () => {
    const v1 = await admittedInput(acceptedSource("v1"));
    const v2 = await admittedInput(acceptedSource("v2"));
    const refused = await admittedInput(acceptedSource("refused"));
    expect(v1.retainedDependencies).toEqual(expect.arrayContaining(["handler"]));
    expect(v2.retainedDependencies).toEqual(expect.arrayContaining(["handler"]));

    const authority = await frozenAuthority();
    const [emittedV1, emittedV2, emittedRefused] = await Promise.all([
      emitRevisionWithAuthority(v1.input, authority),
      emitRevisionWithAuthority(v2.input, authority),
      emitRevisionWithAuthority(refused.input, authority),
    ]);
    const entryDelta = await linkedDelta(v2.input, emittedV2, v2.input.entry);
    const manifestV1 = revisionManifest(v1.input, emittedV1);
    const manifestV2 = patchManifest(manifestV1, v2.input, emittedV2, entryDelta);
    const refusedManifest = patchManifest(
      manifestV2,
      refused.input,
      emittedRefused,
      await linkedDelta(refused.input, emittedRefused, refused.input.entry),
    );
    expect(emittedV2.library.hash).toBe(emittedV1.library.hash);

    const files: Record<string, string | Buffer> = {
      "/index.html": pageHtml(emittedV1.library.url),
      [emittedV1.library.url]: Buffer.from(emittedV1.library.bytes),
      [emittedV1.cold.url]: Buffer.from(emittedV1.cold.bytes),
      [emittedV2.cold.url]: Buffer.from(emittedV2.cold.bytes),
      [entryDelta.url]: Buffer.from(entryDelta.bytes),
    };
    const server = await serveMemory({ files });
    const context = await newChromeContext();
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    let primaryFailure: unknown;
    try {
      await page.goto(`${server.origin}/index.html`);
      await page.waitForFunction(
        () => typeof (globalThis as unknown as { __T4_BOOT?: unknown }).__T4_BOOT === "function",
      );
      await page.evaluate(
        (manifest) =>
          (globalThis as unknown as { __T4_BOOT: (value: unknown) => Promise<void> }).__T4_BOOT(
            manifest,
          ),
        manifestV1,
      );
      await page.locator("#invoke").waitFor({ state: "attached" });
      await page.locator("#invoke").click();
      await page.waitForFunction(() => document.querySelector("#seen")?.textContent === "v1:1");
      expect(await readApplication(page)).toMatchObject({
        button: "Invoke v1",
        seen: "v1:1",
        rootChildren: 1,
        diagnostics: [],
        continuityNotices: [],
      });
      await page.evaluate(() => {
        (globalThis as unknown as { __T4_V1_INVOKE?: Element | null }).__T4_V1_INVOKE =
          document.querySelector("#invoke");
      });

      await page.evaluate(
        (manifest) =>
          (globalThis as unknown as { __T4_PATCH: (value: unknown) => Promise<void> }).__T4_PATCH(
            manifest,
          ),
        manifestV2,
      );
      const applied = await readApplication(page);
      expect(pageErrors).toEqual([]);
      expect(applied.diagnostics).toEqual([]);
      // The install committed and reported its one continuity row beside it (see DELIVERY_ONLY).
      expect(applied.continuityNotices).toMatchObject([
        { code: "KST_SIGNAL_STATE_REINITIALIZED", fault: "user" },
      ]);
      expect(applied).toMatchObject({
        patch: { commitError: null },
      });
      await page.waitForFunction(
        () => document.querySelector("#invoke")?.textContent === "Invoke v2",
      );
      expect(
        await page.evaluate(
          () =>
            (globalThis as unknown as { __T4_V1_INVOKE?: Element | null }).__T4_V1_INVOKE ===
            document.querySelector("#invoke"),
        ),
      ).toBe(true);
      await page.locator("#invoke").click();
      await page.waitForFunction(() => document.querySelector("#seen")?.textContent === "v2:1");
      expect(await readApplication(page)).toMatchObject({
        button: "Invoke v2",
        seen: "v2:1",
        rootChildren: 1,
        diagnostics: [],
        // Still exactly the one row the install published; `__T4_DIAGNOSTICS` accumulates, so a
        // spurious extra would show here rather than hide behind the delivery-only filter.
        continuityNotices: [{ code: "KST_SIGNAL_STATE_REINITIALIZED", fault: "user" }],
        patch: {
          imageId: manifestV2.imageId,
          landed: [v2.input.entry],
          failed: [],
        },
      });

      // Present the next successor to the same live revision boundary, but do
      // not serve its admitted delta. The active loader must refuse it without
      // committing any host/closure bookkeeping over the working v2 image.
      await page.evaluate(
        (manifest) =>
          (globalThis as unknown as { __T4_PATCH: (value: unknown) => Promise<void> }).__T4_PATCH(
            manifest,
          ),
        refusedManifest,
      );

      const afterRefusal = await readApplication(page);
      expect(afterRefusal).toMatchObject({
        button: "Invoke v2",
        seen: "v2:1",
        rootChildren: 1,
        diagnostics: [{ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED", fault: "system" }],
        // A refused delivery reveals nothing, so it publishes no continuity row of its own.
        continuityNotices: [{ code: "KST_SIGNAL_STATE_REINITIALIZED", fault: "user" }],
        patch: {
          imageId: refusedManifest.imageId,
          landed: [],
          failed: ["KST_CLIENT_REVISION_DELIVERY_REFUSED"],
          commitError: null,
        },
      });

      const sourceRefusal = await deriveProject([
        {
          path: MAIN,
          source: INVALID_SUCCESSOR_SOURCE,
        },
      ]).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(sourceRefusal).toMatchObject({
        code: "KST_UNRESOLVED_IDENTIFIER",
        fault: "user",
      });
      expect((sourceRefusal as Error).message).toContain("siblingOnly");

      await page.locator("#invoke").click();
      await page.waitForFunction(() => document.querySelector("#seen")?.textContent === "v2:2");
      expect(await readApplication(page)).toMatchObject({
        button: "Invoke v2",
        seen: "v2:2",
        rootChildren: 1,
        diagnostics: [{ code: "KST_CLIENT_REVISION_DELIVERY_REFUSED", fault: "system" }],
        continuityNotices: [{ code: "KST_SIGNAL_STATE_REINITIALIZED", fault: "user" }],
      });
      expect(pageErrors).toEqual([]);
    } catch (error) {
      primaryFailure = error;
      throw error;
    } finally {
      let cleanupFailure: unknown;
      for (const cleanup of [
        () =>
          page.evaluate(() => {
            (globalThis as unknown as { __T4_DISPOSE?: () => void }).__T4_DISPOSE?.();
          }),
        () => page.close(),
        () => context.close(),
        () => server.close(),
      ]) {
        try {
          await cleanup();
        } catch (error) {
          if (cleanupFailure === undefined) cleanupFailure = error;
        }
      }
      // oxlint-disable-next-line eslint/no-unsafe-finally -- throws only when the body did not, so no primary failure is replaced
      if (primaryFailure === undefined && cleanupFailure !== undefined) throw cleanupFailure;
    }
  }, 60_000);
  it("keeps a typed draft and this very document across a body-edit patch in real Chrome", async () => {
    // THE DISCRIMINATOR BETWEEN RETAINED ROOT AND FULL RELOAD. A reload would also end up
    // showing "Invoke v2". What it could not show is the value the user put into v1's signal
    // still on screen under v2's body, a `window` marker set before the patch, and the same
    // `#root` child element. This is the browser half of the "ordinary patches never
    // reload": everything below is the real built library, the real `applyPatch`, and one real
    // signal plan.
    const v1 = await admittedInput(acceptedSource("v1"));
    const v2 = await admittedInput(acceptedSource("v2"));
    const authority = await frozenAuthority();
    const [emittedV1, emittedV2] = await Promise.all([
      emitRevisionWithAuthority(v1.input, authority),
      emitRevisionWithAuthority(v2.input, authority),
    ]);
    const entryDelta = await linkedDelta(v2.input, emittedV2, v2.input.entry);
    // The hand-built plan below names `o0`. This is the compiled module that has to carry it, so
    // an emission change fails here rather than silently turning the probe into a reset case.
    expect(new TextDecoder().decode(entryDelta.bytes)).toContain(
      `_$origin(${JSON.stringify(v2.input.entry)}, "o0"`,
    );

    const manifestV1 = revisionManifest(v1.input, emittedV1, "signal-plan");
    const manifestV2 = patchManifest(
      manifestV1,
      v2.input,
      emittedV2,
      entryDelta,
      (target, imageId) =>
        signalPlanFor({
          sourceTarget: target,
          imageId,
          predecessorImageId: manifestV1.imageId,
          slot: v2.input.entry,
        }),
    );
    expect(emittedV2.library.hash).toBe(emittedV1.library.hash);

    const server = await serveMemory({
      files: {
        "/index.html": pageHtml(emittedV1.library.url),
        [emittedV1.library.url]: Buffer.from(emittedV1.library.bytes),
        [emittedV1.cold.url]: Buffer.from(emittedV1.cold.bytes),
        [entryDelta.url]: Buffer.from(entryDelta.bytes),
      } as Record<string, string | Buffer>,
    });
    const context = await newChromeContext();
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    let primaryFailure: unknown;
    try {
      await page.goto(`${server.origin}/index.html`);
      await page.waitForFunction(
        () => typeof (globalThis as unknown as { __T4_BOOT?: unknown }).__T4_BOOT === "function",
      );
      await page.evaluate(
        (manifest) =>
          (globalThis as unknown as { __T4_BOOT: (value: unknown) => Promise<void> }).__T4_BOOT(
            manifest,
          ),
        manifestV1,
      );
      await page.locator("#invoke").waitFor({ state: "attached" });

      // The user works in v1: one click writes "v1:1" into the tagged signal.
      await page.locator("#invoke").click();
      await page.waitForFunction(() => document.querySelector("#seen")?.textContent === "v1:1");
      // Marks that only THIS document can still be holding afterwards.
      await page.evaluate(() => {
        const scope = globalThis as unknown as {
          __T5_MARKER?: string;
          __T5_ROOT_CHILD?: Element | null;
          __T5_BUTTON?: Element | null;
        };
        scope.__T5_MARKER = "before-patch";
        scope.__T5_ROOT_CHILD = document.querySelector("#root")?.firstElementChild ?? null;
        scope.__T5_BUTTON = document.querySelector("#invoke");
      });

      await page.evaluate(
        (manifest) =>
          (globalThis as unknown as { __T4_PATCH: (value: unknown) => Promise<void> }).__T4_PATCH(
            manifest,
          ),
        manifestV2,
      );
      await page.waitForFunction(
        () => document.querySelector("#invoke")?.textContent === "Invoke v2",
      );

      const applied = await readApplication(page);
      expect(pageErrors).toEqual([]);
      expect(applied.diagnostics).toEqual([]);
      // Nothing was reset, so there is no `KST_SIGNAL_STATE_REINITIALIZED` row at all.
      expect(applied.continuityNotices).toEqual([]);
      expect(applied.patch).toMatchObject({
        imageId: manifestV2.imageId,
        landed: [v2.input.entry],
        failed: [],
        commitError: null,
      });

      // THE PROBE ITSELF.
      expect(
        await page.evaluate(() => {
          const scope = globalThis as unknown as {
            __T5_MARKER?: string;
            __T5_ROOT_CHILD?: Element | null;
            __T5_BUTTON?: Element | null;
          };
          return {
            seen: document.querySelector("#seen")?.textContent ?? null,
            button: document.querySelector("#invoke")?.textContent ?? null,
            marker: scope.__T5_MARKER ?? null,
            sameRootChild:
              scope.__T5_ROOT_CHILD ===
              (document.querySelector("#root")?.firstElementChild ?? null),
            sameButton: scope.__T5_BUTTON === document.querySelector("#invoke"),
          };
        }),
      ).toEqual({
        // The draft the user typed into v1, read by v2's body.
        seen: "v1:1",
        button: "Invoke v2",
        // A reload would have cleared both of these and rebuilt the tree.
        marker: "before-patch",
        sameRootChild: true,
        sameButton: true,
      });

      // And the SUCCESSOR's handler is the live one now.
      await page.locator("#invoke").click();
      await page.waitForFunction(() => document.querySelector("#seen")?.textContent === "v2:1");
      expect(pageErrors).toEqual([]);
    } catch (error) {
      primaryFailure = error;
      throw error;
    } finally {
      let cleanupFailure: unknown;
      for (const cleanup of [
        () =>
          page.evaluate(() => {
            (globalThis as unknown as { __T4_DISPOSE?: () => void }).__T4_DISPOSE?.();
          }),
        () => page.close(),
        () => context.close(),
        () => server.close(),
      ]) {
        try {
          await cleanup();
        } catch (error) {
          if (cleanupFailure === undefined) cleanupFailure = error;
        }
      }
      // oxlint-disable-next-line eslint/no-unsafe-finally -- throws only when the body did not, so no primary failure is replaced
      if (primaryFailure === undefined && cleanupFailure !== undefined) throw cleanupFailure;
    }
  }, 60_000);
});
