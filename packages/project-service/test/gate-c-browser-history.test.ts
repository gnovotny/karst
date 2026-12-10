import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { emitProjectDialectDts, sourceContentHash } from "@karst/nf-transform";
import { asReleaseImageId } from "@karst/atlas";
import { sourceOnlyRequestedEcosystemSpecifiers } from "@karst/client-compiler/source-only";
import {
  ecosystemCandidateIdentityOf,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "@karst/client-compiler/session-compile";
import {
  createFileAcceptedProjectHistory,
  createProjectAuthoringSessionFifo,
  openFileAcceptedProjectHistory,
  projectInstalledCheckerAuthorityComponentV1,
  SolidCatalogSurface,
  type NativeAcceptedProjectHistory,
  type ProjectInstalledCheckerBackendFactoryV1,
} from "@karst/authoring/project-session";
import {
  createInstalledCheckerVerdictBackendV1,
  installedCheckerProjectDialectV1,
  type InstalledCheckerVerdictBackendV1,
} from "@karst/ts-checker";
import { EMPTY_COLD_STYLE_ADMITTED_MANIFEST } from "@karst/style-engine/cold-style-runtime";
import { productionStyleEngineAuthority } from "@karst/style-engine/project-authority";

import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "../../client-compiler/test/frozen-client-library-fixture.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";
import {
  derivationAuthorityV1,
  resolvedDerivationContextV1,
} from "../../authoring/src/project-revision-codecs.js";
import { styleCompileNativeAuthority } from "../../style-engine/test/native-fixture.js";
import { createProjectAuthoringHostV2 } from "../src/project-authoring-host.js";
import { createFinalProjectPublicationBuilderV2 } from "../src/project-delivery-materializer.js";
import { createFsEcosystemMaterialStore } from "../src/ecosystem-material.js";
import { installedTypeCheckerAuthority } from "../src/installed-checker-authority.js";
import {
  retainedProjectPublicationFromAcceptedRevision,
  type BoundProjectPublication,
} from "../src/publication-store.js";
import { projectPublishedFileBytes } from "../src/publication-reader.js";
import { startProjectBrowserService } from "../src/project-browser-service.js";
import { loadFrozenProjectShellAssets } from "../src/frozen-project-shell.js";
import { createServedRelease } from "../src/served-release.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import {
  projectBrowserReopenRequest,
  type ProjectPromotionRecord,
} from "../src/project-promotion.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_INSTALLED_RUNTIME_AUTHORITY,
  testCheckerInputs,
} from "./project-dependencies-fixture.js";

const encoder = new TextEncoder();
const roots: string[] = [];
const backends = new Set<InstalledCheckerVerdictBackendV1>();
let checkerFactory: ProjectInstalledCheckerBackendFactoryV1;
const requireClient = createRequire(
  join(import.meta.dirname, "../../client-compiler/package.json"),
);
const { chromium } = requireClient("playwright") as {
  chromium: {
    launch(options: { channel: "chrome"; headless: true; args: readonly string[] }): Promise<{
      newPage(): Promise<{
        close(): Promise<void>;
        on(event: "pageerror", callback: (error: Error) => void): void;
        on(
          event: "response",
          callback: (response: { url(): string; status(): number }) => void,
        ): void;
        on(
          event: "requestfailed",
          callback: (request: { url(): string; failure(): { errorText: string } | null }) => void,
        ): void;
        on(event: "console", callback: (message: { type(): string; text(): string }) => void): void;
        goto(url: string): Promise<unknown>;
        route(
          url: string,
          callback: (route: { continue(): Promise<void> }) => Promise<void>,
        ): Promise<void>;
        evaluate<T>(fn: () => T): Promise<T>;
        locator(selector: string): {
          fill(value: string): Promise<void>;
          inputValue(): Promise<string>;
          click(): Promise<void>;
        };
        waitForFunction(
          fn: () => boolean,
          arg?: undefined,
          options?: { timeout?: number },
        ): Promise<unknown>;
        waitForFunction<A>(
          fn: (arg: A) => boolean,
          arg: A,
          options?: { timeout?: number },
        ): Promise<unknown>;
      }>;
      close(): Promise<void>;
    }>;
  };
};

let browser: Awaited<ReturnType<typeof chromium.launch>>;

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-gate-c-browser-checker-"));
  roots.push(root);
  await installTestReleasePackages(root);
  const acquired = installedTypeCheckerAuthority(
    ...testCheckerInputs(await installTestDependencies(root)),
    installedCheckerProjectDialectV1(emitProjectDialectDts({ topicNames: [] })),
    "tsrs",
  );
  checkerFactory = Object.freeze({
    authorityId: acquired.authorityId,
    servingProjection: { topicNames: [] },
    acquisitionWork: acquired.work,
    async create() {
      const attempt = await createInstalledCheckerVerdictBackendV1(acquired.authority);
      if (attempt.kind === "ready") backends.add(attempt.backend);
      return attempt;
    },
  });
  browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await Promise.all([...backends].map((backend) => backend.close()));
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function context() {
  const authority = <K extends Parameters<typeof derivationAuthorityV1>[0]["kind"]>(
    kind: K,
    n: number,
  ) =>
    derivationAuthorityV1({
      revision: 1,
      kind,
      components: [
        { revision: 1, name: kind, version: "1", bytes: encoder.encode(`${kind}:${n}`) },
      ],
    });
  return resolvedDerivationContextV1({
    revision: 1,
    parserCompiler: derivationAuthorityV1({
      revision: 1,
      kind: "parser-compiler",
      components: [
        {
          revision: 1,
          name: "parser-compiler",
          version: "1",
          bytes: encoder.encode("parser-compiler"),
        },
        projectInstalledCheckerAuthorityComponentV1(checkerFactory.authorityId),
      ],
    }),
    catalogContracts: authority("catalog-contracts", 2),
    importResolution: authority("import-resolution", 4),
    correspondenceImpact: authority("correspondence-impact", 5),
    claimExtraction: authority("claim-extraction", 6),
    authorityInputDerivation: authority("authority-input-derivation", 7),
    preparationAlgorithm: authority("preparation-algorithm", 8),
  });
}

async function ecosystemBuilder(root: string): Promise<EcosystemBundleBuilder> {
  const store = createFsEcosystemMaterialStore(join(root, "ecosystem"));
  const library = await frozenClientLibraryFixture();
  const realRouterModule = await frozenEcosystemModuleFixture();
  const installedGraphIdentity = `b3:${"1".repeat(32)}` as const;
  const candidates = new Map<string, EcosystemCandidateIdentityV1>();
  const key = (options: Parameters<EcosystemBundleBuilder>[0], hash: string) =>
    JSON.stringify([options.libraryHash, hash, [...options.specifiers].sort()]);
  return Object.assign(
    async (options: Parameters<EcosystemBundleBuilder>[0]) => {
      if (
        options.libraryHash !== library.hash ||
        options.libraryUrl !== library.url ||
        JSON.stringify(sourceOnlyRequestedEcosystemSpecifiers(options.specifiers)) !==
          '["@solidjs/router"]'
      ) {
        throw new TypeError(
          `Gate C browser ecosystem request is not the retained router graph: ${JSON.stringify(options.specifiers)}`,
        );
      }
      const module = realRouterModule;
      const material = await store.putCandidate({
        installedGraphIdentity,
        sortedRequestedSpecifiers: sourceOnlyRequestedEcosystemSpecifiers(options.specifiers),
        baseClientLibraryHash: options.libraryHash as `b3:${string}`,
        module,
      });
      candidates.set(key(options, module.hash), ecosystemCandidateIdentityOf(material));
      return module;
    },
    {
      library,
      installedGraphIdentity,
      candidateFor: (
        options: Parameters<EcosystemBundleBuilder>[0],
        module: Parameters<NonNullable<EcosystemBundleBuilder["candidateFor"]>>[1],
      ) => candidates.get(key(options, module.hash)),
    },
  );
}

function authoringHost(history: NativeAcceptedProjectHistory, builder: EcosystemBundleBuilder) {
  const catalog = SolidCatalogSurface.open();
  return createProjectAuthoringHostV2({
    session: createProjectAuthoringSessionFifo(),
    history,
    authorities: {
      tenantId: "gate-c-browser",
      clientEcosystemBuilder: builder,
      solidCatalog: catalog,
      createCheckerBackend: checkerFactory,
    },
    producers: {
      projectId: "gate-c-browser",
      activationId: hashCanonicalId("b3:", encoder.encode("gate-c-browser-activation")),
      linkedProfile: BOUNDED_SERVER_NF_PROFILE,
      preferredModule: "app/main.tsx",
      clientPorts: {
        publish: async (modules: readonly { readonly hash: string }[]) => ({
          imageId: asReleaseImageId(
            hashCanonicalId("b3:", encoder.encode(modules.map((module) => module.hash).join("\0"))),
          ),
        }),
      },
    },
    style: {
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native: styleCompileNativeAuthority(),
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
      catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
    },
    policy: {
      revision: 1,
      gateRuleEpoch: "gate-c-browser/1",
      policyContextId: hashCanonicalId("b3:", encoder.encode("gate-c-browser-policy")),
      evaluate: () => ({ outcome: "allow" }),
    },
    delivery: {
      workspacePrecondition: () => ({ kind: "absent" }),
      publication: createFinalProjectPublicationBuilderV2({
        authorities: async () =>
          ({
            styleAuthority: productionStyleEngineAuthority(
              styleCompileNativeAuthority(),
              STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
            ),
            finalStyle: {
              native: styleCompileNativeAuthority(),
              admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
              catalogContract: STATIC_SESSION_CATALOG_VALUES_V1.styleContract,
            },
          }) as never,
        installedRuntimeAuthority: TEST_INSTALLED_RUNTIME_AUTHORITY,
      }),
    },
  });
}

function source(
  title: string,
  wrapper: "div" | "section",
  mode: "normal" | "throw-after-removal" = "normal",
  twins: "none" | "two" | "shifted" = "none",
) {
  const prefix = twins === "shifted" ? '<span data-before="twins" />' : "";
  const twinGroupSite = twins === "none" ? "" : "<TwinGroup />";
  return Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      {
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: encoder.encode(
          [
            'import { createSignal } from "solid-js";',
            "export function Editor() {",
            '  const [draft, setDraft] = createSignal("");',
            `  return <${wrapper}><input aria-label="Draft" value={draft()} onInput={(e) => setDraft(e.target.value)} /><output data-draft>{draft()}</output></${wrapper}>;`,
            "}",
            "export function Stable() {",
            "  const [count, setCount] = createSignal(0);",
            '  return <button aria-label="Stable" onClick={() => setCount(count() + 1)}>{count()}</button>;',
            "}",
            "export function Twin(props: { marker: string }) {",
            '  const [text, setText] = createSignal("");',
            "  return <input data-marker={props.marker} value={text()} onInput={(e) => setText(e.target.value)} />;",
            "}",
            "export function TwinGroup() {",
            '  const [left] = createSignal("left"); const [right] = createSignal("right");',
            `  return <aside>${prefix}<Twin marker={left()} /><Twin marker={right()} /></aside>;`,
            "}",
            mode === "throw-after-removal"
              ? 'export default function App() { throw new Error("gate-c-child-removed"); return <main><Stable /></main>; }'
              : `export default function App() { return <main><h1>${title}</h1>${twinGroupSite}<Editor /><Stable /></main>; }`,
            "",
          ].join("\n"),
        ),
      },
    ]),
  });
}

function promotion(
  publication: BoundProjectPublication,
  seq: number,
  acceptedRecordId: `aprr3_b3:${string}`,
): ProjectPromotionRecord {
  const receipt = publication.receipt;
  const manifest = JSON.parse(
    new TextDecoder().decode(
      projectPublishedFileBytes(
        publication.material.files.find(
          (file) => file.storageKey === "assets/client-revision.json",
        )!,
      ),
    ),
  ) as { cold: { url: string; hash: `b3:${string}` } };
  return {
    promotionCursor: { epoch: "gate-c-browser", seq },
    publicEnvironment: {},
    acceptedHead: receipt.acceptedHead,
    acceptedRevisionId: receipt.acceptedRevisionId!,
    acceptedRecordId,
    checkpointDigest: publication.material.publicationDigest,
    publication,
    publicationReceipt: receipt,
    lifecycle: {
      generation: seq + 1,
      manifestDigest: `b3:${"1".repeat(64)}`,
      readinessDigest: `b3:${"2".repeat(64)}`,
      manifest: {} as never,
      readiness: {} as never,
    },
    browserRelease: {
      publicationRef: receipt.publicationRef,
      versionId: receipt.versionId,
      acceptedHead: receipt.acceptedHead,
      acceptedRevisionId: receipt.acceptedRevisionId!,
      acceptedRecordId,
      clientImageId: receipt.clientImageId,
      coldModule: manifest.cold,
      stylesheetGraph: receipt.stylesheetGraph,
      artifactDigests: receipt.artifactDigests,
    },
  };
}

it("preserves a live signal across accepted source and wrapper changes in Chrome", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-gate-c-browser-history-"));
  roots.push(root);
  let history = createFileAcceptedProjectHistory(root, {
    sessionId: "gate-c-browser",
    walEpoch: "gate-c-browser-epoch",
    mode: "serving",
  }).history;
  const builder = await ecosystemBuilder(root);
  let host = authoringHost(history, builder);
  const sources = [
    source("First", "div", "normal", "two"),
    source("First", "section", "normal", "two"),
    source("First", "section", "normal", "shifted"),
    source("unused", "section", "throw-after-removal"),
    source("Recovered", "section", "normal", "shifted"),
  ] as const;
  const publications: BoundProjectPublication[] = [];
  const acceptedRecordIds: `aprr3_b3:${string}`[] = [];
  const acceptedRevisions: Parameters<typeof history.loadAcceptedRevision>[0][] = [];
  let refusedAtSeq2 = false;
  for (let index = 0; index < sources.length; index += 1) {
    const request =
      index === 0
        ? {
            kind: "project-opening" as const,
            source: sources[index]!,
            assets: { revision: 1 as const, assets: [] },
            derivationContext: context(),
          }
        : {
            kind: "project-source" as const,
            derivationContext: context(),
            change: {
              kind: "source-change" as const,
              version: 1 as const,
              basis: host.acceptedSnapshot()!,
              changes: [
                {
                  operation: "replace-source-unit" as const,
                  path: "app/main.tsx",
                  expectedContentHash: await sourceContentHash(sources[index - 1]!.files[0]!.bytes),
                  source: sources[index]!.files[0]!.bytes,
                },
              ] as const,
            },
          };
    const assessed = await host.authoring.assess(request, new AbortController().signal);
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const committed = await host.authoring.commit(
      assessed.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    acceptedRecordIds.push(committed.accepted.acceptedRecordId);
    acceptedRevisions.push(committed.accepted);
    const loaded = await history.loadAcceptedRevision(committed.accepted);
    if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
      throw new Error("accepted publication missing");
    publications.push(
      await retainedProjectPublicationFromAcceptedRevision({
        loaded,
        intent: loaded.material.deliveryIntent,
      }),
    );
    if (
      committed.accepted.deliveryIntentId === undefined ||
      !(await history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: committed.accepted.deliveryIntentId,
      }))
    )
      throw new Error("exact delivery acknowledgement refused");
    if (index === 1) {
      const before = publications[index]!.material.files.map((file) => ({
        path: file.storageKey,
        bytes: Buffer.from(projectPublishedFileBytes(file)),
      }));
      await history.close();
      history = openFileAcceptedProjectHistory(root).history;
      expect(await history.recover()).toMatchObject({
        kind: "recovered",
        accepted: committed.accepted,
      });
      const reopened = await history.loadAcceptedRevision(committed.accepted);
      if (reopened.kind !== "loaded" || reopened.material.deliveryIntent === undefined) {
        throw new Error("reopened accepted publication missing");
      }
      const retained = await retainedProjectPublicationFromAcceptedRevision({
        loaded: reopened,
        intent: reopened.material.deliveryIntent,
      });
      expect(retained.receipt).toEqual(publications[index]!.receipt);
      expect(
        retained.material.files.map((file) => ({
          path: file.storageKey,
          bytes: Buffer.from(projectPublishedFileBytes(file)),
        })),
      ).toEqual(before);
      publications[index] = retained;
      host = authoringHost(history, builder);
      const snapshot = host.acceptedSnapshot();
      if (snapshot === null) throw new Error("reopened authoring snapshot missing");
      const recovery = await host.recovery.recoverAccepted(
        {
          snapshot,
          derivationContext: context(),
          reason: "accepted-facts-missing",
        },
        new AbortController().signal,
      );
      expect(recovery.outcome.kind).toBe("recovered");
    }
    if (index === 2) {
      const refused = await host.authoring.assess(
        {
          kind: "project-source",
          derivationContext: context(),
          change: {
            kind: "source-change",
            version: 1,
            basis: host.acceptedSnapshot()!,
            changes: [
              {
                operation: "replace-source-unit",
                path: "app/main.tsx",
                expectedContentHash: await sourceContentHash(sources[index]!.files[0]!.bytes),
                source: encoder.encode("export default function App("),
              },
            ],
          },
        },
        new AbortController().signal,
      );
      refusedAtSeq2 = refused.kind !== "ready";
      expect(refusedAtSeq2).toBe(true);
      expect(host.acceptedSnapshot()?.head.seq).toBe(2);
    }
  }
  // The first revision's contract is no longer retained in memory: it reloads from its v5
  // serving contract and the published-file sidecars in history.
  const firstLoaded = await history.loadAcceptedRevision(acceptedRevisions[0]!);
  if (firstLoaded.kind !== "loaded" || firstLoaded.material.deliveryIntent === undefined) {
    throw new Error("first accepted publication missing");
  }
  const reloaded = await retainedProjectPublicationFromAcceptedRevision({
    loaded: firstLoaded,
    intent: firstLoaded.material.deliveryIntent,
  });
  expect(reloaded).not.toBe(publications[0]);
  expect(reloaded).toEqual(publications[0]);
  const records = publications.map((publication, seq) =>
    promotion(publication, seq, acceptedRecordIds[seq]!),
  );
  const port = await reserveLoopbackPort();
  const browserOrigin = `http://127.0.0.1:${port}`;
  const shell = await loadFrozenProjectShellAssets(TEST_INSTALLED_RUNTIME_AUTHORITY);
  const events = createAuthoringEvents(() => undefined);
  const served = createServedRelease({ events });
  const gateway = createAuthoringGateway({
    events,
    browserOrigin,
    shell,
  });
  const service = await startProjectBrowserService({ gateway, port });
  const page = await browser.newPage();
  try {
    expect(
      await served.reopen(projectBrowserReopenRequest(records[0]!), { record: records[0]! }),
    ).toMatchObject({ kind: "reopened" });
    const pageErrors: string[] = [];
    const responses: string[] = [];
    const consoleMessages: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("response", (response) => responses.push(`${response.status()} ${response.url()}`));
    page.on("requestfailed", (request) =>
      responses.push(`failed ${request.url()}: ${request.failure()?.errorText}`),
    );
    page.on("console", (message) => consoleMessages.push(`${message.type()}: ${message.text()}`));
    await page.goto(service.browserUrl);
    try {
      await page.waitForFunction(
        () => document.querySelector("h1")?.textContent === "First",
        undefined,
        { timeout: 10_000 },
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        html: document.querySelector("[data-project-application]")?.outerHTML,
        body: document.body.textContent?.slice(0, 500),
      }));
      throw new Error(
        JSON.stringify({
          state,
          pageErrors,
          responses,
          consoleMessages,
          diagnostics: gateway.diagnostics,
        }),
        { cause: error },
      );
    }
    const openingTwinCount = await page.evaluate(
      () => document.querySelectorAll("input[data-marker]").length,
    );
    expect(openingTwinCount).toBe(2);
    await page.locator("input[aria-label='Draft']").fill("retained draft");
    expect(await page.locator("input[aria-label='Draft']").inputValue()).toBe("retained draft");
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "1",
    );
    await page.evaluate(() => {
      const button = document.querySelector("button[aria-label='Stable']");
      if (button === null) throw new Error("stable sibling missing");
      Reflect.set(button, "gateCIdentity", "opening-button");
    });
    const successorManifest = JSON.parse(
      new TextDecoder().decode(
        projectPublishedFileBytes(
          publications[1]!.material.files.find(
            (file) => file.storageKey === "assets/client-revision.json",
          )!,
        ),
      ),
    ) as { deltas: readonly { slot: string; url: string }[] };
    const editorDelta = successorManifest.deltas.find((delta) => delta.slot.endsWith("#Editor"));
    if (editorDelta === undefined) throw new Error("accepted successor has no Editor delta");
    let releaseEditorImport: (() => void) | undefined;
    const heldEditorImport = new Promise<void>((resolve) => {
      releaseEditorImport = resolve;
    });
    let editorImportReached = false;
    await page.route(`${browserOrigin}${editorDelta.url}`, async (route) => {
      editorImportReached = true;
      await heldEditorImport;
      await route.continue();
    });
    expect(
      await served.reopen(projectBrowserReopenRequest(records[1]!), { record: records[1]! }),
    ).toMatchObject({ kind: "reopened" });
    await expect.poll(() => editorImportReached, { timeout: 10_000 }).toBe(true);
    try {
      await page.locator("input[aria-label='Draft']").fill("during preparation");
      await page.waitForFunction(
        () => document.querySelector("output[data-draft]")?.textContent === "during preparation",
        undefined,
        { timeout: 10_000 },
      );
    } finally {
      releaseEditorImport?.();
    }
    try {
      await page.waitForFunction(
        () =>
          (document.querySelector("section input[aria-label='Draft']") as HTMLInputElement | null)
            ?.value === "during preparation",
        undefined,
        { timeout: 10_000 },
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        html: document.querySelector("[data-project-application]")?.outerHTML.slice(0, 900),
        body: document.body.textContent?.slice(0, 700),
        draft: (document.querySelector("input[aria-label='Draft']") as HTMLInputElement | null)
          ?.value,
        signal: document.querySelector("output[data-draft]")?.textContent,
      }));
      throw new Error(
        JSON.stringify({
          state,
          pageErrors,
          responses,
          consoleMessages,
          diagnostics: gateway.diagnostics,
        }),
        { cause: error },
      );
    }
    expect(
      await page.evaluate(() => document.querySelector("section output[data-draft]")?.textContent),
    ).toBe("during preparation");
    expect(
      await page.evaluate(() =>
        Reflect.get(document.querySelector("button[aria-label='Stable']")!, "gateCIdentity"),
      ),
    ).toBe("opening-button");
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "2",
    );
    const openingTwinHtml = await page.evaluate(() =>
      document.querySelector("[data-project-application]")?.innerHTML.slice(0, 1000),
    );
    expect(
      await page.evaluate(() => document.querySelectorAll("input[data-marker]").length),
      openingTwinHtml,
    ).toBe(2);
    await page.locator('input[data-marker="left"]').fill("left draft");
    await page.locator('input[data-marker="right"]').fill("right draft");
    expect(
      await served.reopen(projectBrowserReopenRequest(records[2]!), { record: records[2]! }),
    ).toMatchObject({ kind: "reopened" });
    await page.waitForFunction(
      () => document.querySelector("[data-before='twins']") !== null,
      undefined,
      { timeout: 30_000 },
    );
    expect(await page.locator('input[data-marker="left"]').inputValue()).toBe("");
    expect(await page.locator('input[data-marker="right"]').inputValue()).toBe("");
    await expect
      .poll(() =>
        gateway.diagnostics.find(
          (diagnostic) => diagnostic.code === "KST_SIGNAL_STATE_REINITIALIZED",
        ),
      )
      .toBeDefined();
    expect(
      await page.evaluate(() =>
        Reflect.get(document.querySelector("button[aria-label='Stable']")!, "gateCIdentity"),
      ),
    ).toBe("opening-button");
    expect(
      await page.evaluate(() => document.querySelector("button[aria-label='Stable']")?.textContent),
    ).toBe("2");
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "3",
    );
    await page.locator("input[aria-label='Draft']").fill("before failure");
    expect(refusedAtSeq2).toBe(true);
    expect(gateway.activeRecord?.promotionCursor.seq).toBe(2);
    expect(await page.locator("input[aria-label='Draft']").inputValue()).toBe("before failure");
    const countBeforeFailure = Number(
      await page.evaluate(() => document.querySelector("button[aria-label='Stable']")?.textContent),
    );
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      (expected: string) =>
        document.querySelector("button[aria-label='Stable']")?.textContent === expected,
      String(countBeforeFailure + 1),
    );
    expect(
      await served.reopen(projectBrowserReopenRequest(records[3]!), { record: records[3]! }),
    ).toMatchObject({ kind: "reopened" });
    try {
      await page.waitForFunction(
        () => (document.querySelector("[data-project-diagnostic]")?.textContent ?? "") !== "",
        undefined,
        { timeout: 10_000 },
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        html: document.querySelector("[data-project-application]")?.outerHTML,
        body: document.body.textContent?.slice(0, 700),
      }));
      throw new Error(
        JSON.stringify({
          state,
          pageErrors,
          responses,
          consoleMessages,
          diagnostics: gateway.diagnostics,
        }),
        { cause: error },
      );
    }
    await expect
      .poll(
        () =>
          gateway.diagnostics.find((diagnostic) => diagnostic.params.recovery === "halted")?.params,
      )
      .toMatchObject({
        recovery: "halted",
        remainingKnown: 0,
        remainingPossible: 0,
      });
    // Native rollback capture restores the predecessor's signals after the failed reveal.
    expect(
      await page.locator("input[aria-label='Draft']").inputValue(),
      JSON.stringify({
        diagnostics: gateway.diagnostics,
        pageErrors,
        consoleMessages,
      }),
    ).toBe("before failure");
    expect(await page.evaluate(() => document.querySelector("h1")?.textContent)).toBe("First");
    const countAfterFailure = Number(
      await page.evaluate(() => document.querySelector("button[aria-label='Stable']")?.textContent),
    );
    expect(countAfterFailure).toBe(countBeforeFailure + 1);
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      (expected: string) =>
        document.querySelector("button[aria-label='Stable']")?.textContent === expected,
      String(countAfterFailure + 1),
    );
    expect(
      await served.reopen(projectBrowserReopenRequest(records[4]!), { record: records[4]! }),
    ).toMatchObject({ kind: "reopened" });
    await page.waitForFunction(
      () => document.querySelector("h1")?.textContent === "Recovered",
      undefined,
      { timeout: 30_000 },
    );
    const countAfterRecovery = Number(
      await page.evaluate(() => document.querySelector("button[aria-label='Stable']")?.textContent),
    );
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      (expected: string) =>
        document.querySelector("button[aria-label='Stable']")?.textContent === expected,
      String(countAfterRecovery + 1),
    );
    expect(pageErrors).toEqual([]);
  } finally {
    await page.close();
    await service.close();
    await history.close();
  }
}, 240_000);

it("adds two distinct Twin sites through an accepted successor", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-gate-c-twins-"));
  roots.push(root);
  const history = createFileAcceptedProjectHistory(root, {
    sessionId: "gate-c-browser",
    walEpoch: "gate-c-browser-epoch",
    mode: "serving",
  }).history;
  const host = authoringHost(history, await ecosystemBuilder(root));
  const sources = [source("First", "div"), source("First", "div", "normal", "two")] as const;
  const publications: BoundProjectPublication[] = [];
  const recordIds: `aprr3_b3:${string}`[] = [];
  for (let index = 0; index < sources.length; index += 1) {
    const request =
      index === 0
        ? {
            kind: "project-opening" as const,
            source: sources[index]!,
            assets: { revision: 1 as const, assets: [] },
            derivationContext: context(),
          }
        : {
            kind: "project-source" as const,
            derivationContext: context(),
            change: {
              kind: "source-change" as const,
              version: 1 as const,
              basis: host.acceptedSnapshot()!,
              changes: [
                {
                  operation: "replace-source-unit" as const,
                  path: "app/main.tsx",
                  expectedContentHash: await sourceContentHash(sources[index - 1]!.files[0]!.bytes),
                  source: sources[index]!.files[0]!.bytes,
                },
              ] as const,
            },
          };
    const assessed = await host.authoring.assess(request, new AbortController().signal);
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const committed = await host.authoring.commit(
      assessed.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    recordIds.push(committed.accepted.acceptedRecordId);
    const loaded = await history.loadAcceptedRevision(committed.accepted);
    if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
      throw new Error("accepted publication missing");
    publications.push(
      await retainedProjectPublicationFromAcceptedRevision({
        loaded,
        intent: loaded.material.deliveryIntent,
      }),
    );
    if (
      committed.accepted.deliveryIntentId === undefined ||
      !(await history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: committed.accepted.deliveryIntentId,
      }))
    )
      throw new Error("exact delivery acknowledgement refused");
  }
  const records = publications.map((publication, index) =>
    promotion(publication, index, recordIds[index]!),
  );
  const port = await reserveLoopbackPort();
  const browserOrigin = `http://127.0.0.1:${port}`;
  const events = createAuthoringEvents(() => undefined);
  const served = createServedRelease({ events });
  const gateway = createAuthoringGateway({
    events,
    browserOrigin,
    shell: await loadFrozenProjectShellAssets(TEST_INSTALLED_RUNTIME_AUTHORITY),
  });
  const service = await startProjectBrowserService({ gateway, port });
  const page = await browser.newPage();
  try {
    expect(
      await served.reopen(projectBrowserReopenRequest(records[0]!), { record: records[0]! }),
    ).toMatchObject({ kind: "reopened" });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.stack ?? error.message));
    await page.goto(service.browserUrl);
    await page.waitForFunction(() => document.querySelector("h1")?.textContent === "First");
    expect(
      await served.reopen(projectBrowserReopenRequest(records[1]!), { record: records[1]! }),
    ).toMatchObject({ kind: "reopened" });
    try {
      await page.waitForFunction(
        () => document.querySelectorAll("input[data-marker]").length === 2,
        undefined,
        { timeout: 10_000 },
      );
    } catch (error) {
      const html = await page.evaluate(() => document.body.innerHTML.slice(0, 1200));
      throw new Error(JSON.stringify({ html, pageErrors, diagnostics: gateway.diagnostics }), {
        cause: error,
      });
    }
  } finally {
    await page.close();
    await service.close();
    await history.close();
  }
}, 120_000);

it("keeps live signal state on a comment-only successor and reads the accepted note", async () => {
  const root = mkdtempSync(join(tmpdir(), "karst-comment-successor-"));
  roots.push(root);
  const history = createFileAcceptedProjectHistory(root, {
    sessionId: "gate-c-browser",
    walEpoch: "gate-c-browser-epoch",
    mode: "serving",
  }).history;
  const host = authoringHost(history, await ecosystemBuilder(root));
  const opening = source("First", "div");
  const openingText = new TextDecoder().decode(opening.files[0]!.bytes);
  const successorText = openingText.replace(
    "export function Stable() {",
    "// This is the stable counter.\nexport function Stable() {",
  );
  const successor = Object.freeze({
    revision: 1 as const,
    files: Object.freeze([
      {
        path: "app/main.tsx",
        kind: "module" as const,
        bytes: encoder.encode(successorText),
      },
    ]),
  });
  const sources = [opening, successor] as const;
  const publications: BoundProjectPublication[] = [];
  const records: ProjectPromotionRecord[] = [];
  for (let index = 0; index < sources.length; index += 1) {
    const request =
      index === 0
        ? {
            kind: "project-opening" as const,
            source: sources[index]!,
            assets: { revision: 1 as const, assets: [] },
            derivationContext: context(),
          }
        : {
            kind: "project-source" as const,
            derivationContext: context(),
            change: {
              kind: "source-change" as const,
              version: 1 as const,
              basis: host.acceptedSnapshot()!,
              changes: [
                {
                  operation: "replace-source-unit" as const,
                  path: "app/main.tsx",
                  expectedContentHash: await sourceContentHash(sources[index - 1]!.files[0]!.bytes),
                  source: sources[index]!.files[0]!.bytes,
                },
              ] as const,
            },
          };
    const assessed = await host.authoring.assess(request, new AbortController().signal);
    if (assessed.kind !== "ready") throw new Error(JSON.stringify(assessed));
    const committed = await host.authoring.commit(
      assessed.candidate,
      undefined,
      new AbortController().signal,
      "agent",
    );
    if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
    const loaded = await history.loadAcceptedRevision(committed.accepted);
    if (loaded.kind !== "loaded" || loaded.material.deliveryIntent === undefined)
      throw new Error("comment publication missing");
    const publication = await retainedProjectPublicationFromAcceptedRevision({
      loaded,
      intent: loaded.material.deliveryIntent,
    });
    publications.push(publication);
    records.push(promotion(publication, index, committed.accepted.acceptedRecordId));
    if (
      committed.accepted.deliveryIntentId === undefined ||
      !(await history.completeDelivery({
        acceptedRevisionId: committed.accepted.acceptedRevisionId,
        acceptedRecordId: committed.accepted.acceptedRecordId,
        deliveryIntentId: committed.accepted.deliveryIntentId,
      }))
    )
      throw new Error("comment delivery acknowledgement refused");
  }
  expect(records[1]!.acceptedHead.projectId).toBe(records[0]!.acceptedHead.projectId);
  expect(records[1]!.acceptedRevisionId).not.toBe(records[0]!.acceptedRevisionId);

  const selected = await host.acceptedAuthoredSiteRoster();
  if (selected.kind !== "available") throw new Error("accepted comment roster unavailable");
  expect(
    selected.sourceComments
      .find((table) => table.path === "app/main.tsx")
      ?.rows.map((comment) => comment.text),
  ).toContain("// This is the stable counter.");

  const port = await reserveLoopbackPort();
  const browserOrigin = `http://127.0.0.1:${port}`;
  const events = createAuthoringEvents(() => undefined);
  const served = createServedRelease({ events });
  const gateway = createAuthoringGateway({
    events,
    browserOrigin,
    shell: await loadFrozenProjectShellAssets(TEST_INSTALLED_RUNTIME_AUTHORITY),
  });
  const service = await startProjectBrowserService({ gateway, port });
  const page = await browser.newPage();
  try {
    expect(
      await served.reopen(projectBrowserReopenRequest(records[0]!), { record: records[0]! }),
    ).toMatchObject({ kind: "reopened" });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(service.browserUrl);
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "0",
    );
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "1",
    );
    expect(
      await served.reopen(projectBrowserReopenRequest(records[1]!), { record: records[1]! }),
    ).toMatchObject({ kind: "reopened" });
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "1",
    );
    await page.locator("button[aria-label='Stable']").click();
    await page.waitForFunction(
      () => document.querySelector("button[aria-label='Stable']")?.textContent === "2",
    );
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await service.close();
    await history.close();
  }
}, 180_000);
