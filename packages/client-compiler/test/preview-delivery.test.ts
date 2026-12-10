// @vitest-environment jsdom
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";
import { describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import type { PreparedNfRecord } from "@karst/nf-interpreter";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import { admittedNativeClientInput } from "../../authoring/src/client-revision-core";
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import { prepareApplicationClient } from "../src/session-compile";
import {
  clientUsageSnapshot,
  defineInterpretedSlots,
  revertClientPreview,
} from "@karst/client-runtime/application-client";
import { installClientExecution } from "../../client-runtime/src/image/install";
import { setClientDiagnosticSink } from "../../client-runtime/src/image/faults";
import {
  installOpenedInterpretedRecord,
  interpretedRecordOf,
} from "../../client-runtime/src/image/interpreted-delivery";
import { previewInterpretedSuccessor } from "../../client-runtime/src/image/boot";
import { mountPreviewOverlay } from "../../client-runtime/src/image/preview-overlay";
import {
  issuedRecordOfPreparedV1,
  issuedRosterOfV1,
  issueInterpretedSuccessorV1,
} from "../../project-service/src/interpreted-successor-issuer";
import { createProjectBrowserGateway } from "../../project-service/src/project-browser-service";
import { createServedRelease } from "../../project-service/src/served-release";
import { createPostedIssuedRecordRetentionV1 } from "../../project-service/src/publication-crossing";
import { createAuthoringEvents } from "../../project-service/src/authoring-events";
import {
  descriptorBlocksOf,
  ownPostedPublicationV1,
  publicationMaterialDigestOf,
} from "../../project-service/src/publication-reader";
import {
  projectBrowserReopenRequest,
  type ProjectPromotionRecord,
} from "../../project-service/src/project-promotion";
import type { ProjectSnapshotV3 } from "../../authoring/src/project-session";
import { ProjectShellAssets } from "../../browser-shell/src/project-shell-assets";
import { createProjectBrowserTransport } from "../../browser-shell/src/project-browser-transport";
import { createProjectBrowserClient } from "../../browser-shell/src/project-browser-client";
import {
  createPreviewController,
  previewRefusalDiagnosticV1,
} from "../../browser-shell/src/preview-controller";
import { PREVIEW_PATH_V1 } from "../../browser-shell/src/preview-protocol";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
} from "../../browser-shell/src/project-browser-protocol";
import type { ProjectBrowserBootstrapV1 } from "../../browser-shell/src/project-bootstrap-protocol";

/** The installed image the preview reads (`installedClientImagePort.current()`); undefined: none booted. */
const image = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("../../client-runtime/src/image/program-client-image", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../client-runtime/src/image/program-client-image")>();
  return {
    ...actual,
    installedClientImagePort: Object.freeze({
      ...actual.installedClientImagePort,
      current: () => image.current,
    }),
  };
});

const UTF8 = new TextEncoder();
const digest = (text: string) => hashCanonicalId("b3:", UTF8.encode(text));
const ORIGIN = "http://127.0.0.1:3010";
const PROJECT = `npr2_b3:${"a".repeat(32)}` as const;
const CALL = `ati1_b3:${"b".repeat(32)}`;
const defaults = {
  defaultExecutor: { client: "interpreter", server: "interpreter" },
  interpreterProfile: "relaxed",
} as const;
const SOURCE =
  'import { createSignal } from "solid-js"; export default function App() { const [n, set] = createSignal(0); return <main><p title="saved">{n()}</p><button onClick={() => set(n() + 1)}>add</button></main>; }';
const native = Object.freeze({
  ...web,
  ...solid,
  // A Router query's public value, as the client library makes it.
  _$createGeneratedSolidServerReference: (
    id: string,
    _transport: string,
    invoke: (...args: unknown[]) => unknown,
  ) => Object.assign((...args: unknown[]) => invoke(...args), { id }),
});
function releaseFixture(seq: number) {
  const head = { sessionId: "session", walEpoch: "wal", seq, projectId: PROJECT };
  const acceptedRevisionId = `apr2_b3:${String(seq).repeat(32)}` as const;
  const acceptedRecordId = `aprr3_b3:${String(seq).repeat(32)}` as const;
  const versionId = digest(`version${seq}`),
    publicationRef = `pp1_b3:${digest(`publication${seq}`).slice(3)}` as const;
  const styleArtifact = digest(`stylesheet${seq}`),
    styleDigest = digest("body{}");
  // Sorted by storage key, as a publication lists its files.
  const files = Object.freeze([
    {
      storageKey: "assets/client-revision.json",
      servedPath: "/assets/client-revision.json",
      role: "client-manifest",
      encoding: "utf8",
      content: JSON.stringify({ revision: 1, versionId, library: [] }),
      digest: digest(JSON.stringify({ revision: 1, versionId, library: [] })),
    },
    {
      storageKey: `assets/style.${styleArtifact.slice(3)}.css`,
      servedPath: `/__karst/stylesheet/${styleDigest.slice(3)}`,
      role: "browser-asset",
      encoding: "utf8",
      content: "body{}",
      digest: styleDigest,
    },
  ] as const);
  // An owned publication, as serving re-owns one from its posted delta. Digests serving does not
  // read are test-local stand-ins.
  const publication = ownPostedPublicationV1({
    receipt: {
      publicationRef,
      versionId,
      projectId: PROJECT,
      acceptedHead: head,
      acceptedRevisionId,
      checkpointDigest: digest(`checkpoint${seq}`),
      carrier: { path: "app/main.tsx", moduleId: "app" },
      clientImageId: digest(`image${seq}`),
      coldModule: null,
      styleAuthorityDigest: digest(`style-authority${seq}`),
      stylesheetGraph: {
        selectedEntries: [],
        graphId: "graph",
        compileInputId: `sci2_b3:${"e".repeat(32)}`,
        artifactId: styleArtifact,
        cssDigest: styleDigest,
      },
      compilerInputs: {
        installedGraphIdentity: digest(`installed-graph${seq}`),
        sortedRequestedSpecifiers: [],
        baseClientLibraryHash: digest(`base-library${seq}`),
        ecosystemCandidateDigest: null,
        ecosystemModuleHash: null,
        ecosystemModuleUrl: null,
        browserShellDigest: digest(`browser-shell${seq}`),
      },
      builderInputDigest: digest(`builder-input${seq}`),
      sourceOnly: { server: false, database: false, schema: false, zero: false, docker: false },
    },
    checkpoint: {},
    material: Object.freeze({
      versionId,
      checkpointId: PROJECT,
      files,
      publicationDigest: publicationMaterialDigestOf(
        { versionId, checkpointId: PROJECT },
        descriptorBlocksOf([], files, []),
      ),
    }),
    environmentNames: [],
  });
  const receipt = publication.receipt;
  const record = {
    promotionCursor: { epoch: "saved-epoch", seq },
    publicEnvironment: {},
    acceptedHead: head,
    acceptedRevisionId,
    acceptedRecordId,
    publication,
    publicationReceipt: receipt,
    browserRelease: {
      publicationRef,
      versionId,
      acceptedHead: head,
      acceptedRevisionId,
      acceptedRecordId,
      clientImageId: receipt.clientImageId,
      coldModule: receipt.coldModule,
      stylesheetGraph: receipt.stylesheetGraph,
      artifactDigests: receipt.artifactDigests,
    },
    lifecycle: {
      generation: seq + 1,
      manifestDigest: digest(`manifest${seq}`),
      readinessDigest: digest(`readiness${seq}`),
    },
  } as unknown as ProjectPromotionRecord;
  const basis: ProjectSnapshotV3 = {
    revision: 3,
    head,
    accepted: { acceptedRevisionId, acceptedRecordId },
    derivationContextId: `dc1_b3:${"f".repeat(32)}`,
  };
  return { record, publication, basis, request: projectBrowserReopenRequest(record) };
}
const LIBRARY = `b3:${"1".repeat(32)}`;
/** The installed `@solidjs/router` of `serverProgramOf` records: `ROUTER_LIBRARY_VALUE`. */
const ROUTER_LIBRARY = `b3:${"3".repeat(32)}`;
/** What `ROUTER_LIBRARY_VALUE`'s `query` and `action` were given, in call order. */
const routerMade: { readonly kind: string; readonly name: string; readonly source: unknown }[] = [];
/** A Router whose `query` and `action` record what they were given (`routerMade`). */
const ROUTER_LIBRARY_VALUE = Object.freeze({
  query: (source: (...args: unknown[]) => unknown, key: string) => {
    routerMade.push({ kind: "query", name: key, source });
    return Object.assign((...args: unknown[]) => source(...args), { key });
  },
  action: (source: (...args: unknown[]) => unknown, name: string) => {
    routerMade.push({ kind: "action", name, source });
    return Object.assign((...args: unknown[]) => source(...args), { url: `action:${name}` });
  },
});
/** One side's single cold preparation, with its authored-site roster. */
async function programOf(
  source: string,
  seq: number,
  installedLibraryIdOf: (specifier: string) => string = () => LIBRARY,
  /** More modules beside `app/main.tsx`. */
  others: readonly { readonly path: string; readonly source: string }[] = [],
): Promise<PreparedNfRecord> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }, ...others], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "session",
    walEpoch: "wal",
    seq,
    projectId: PROJECT,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: "app/main.tsx#App",
    installedLibraryIdOf,
    transport: {
      declarations: [],
      recordNames: new Map(),
      fileRemaps: new Map(),
      authoredSiteRoster: roster,
    } as unknown as InterpretedClientTransportV1,
  });
  if (prepared === undefined) throw new Error("missing NF record");
  return prepared;
}
/**
 * As `programOf`, for modules that declare server functions: the record's cross-host rows come
 * from the derived server references, as a release's do.
 */
async function serverProgramOf(
  files: readonly { readonly path: string; readonly source: string }[],
  seq: number,
): Promise<PreparedNfRecord> {
  const derived = await deriveProject([...files], {
    routing: undefined,
    artifactPins: { programId: "overlay", activationId: "overlay" },
  });
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "session",
    walEpoch: "wal",
    seq,
    projectId: PROJECT,
  });
  const { revision } = await admittedNativeClientInput({
    project: project as never,
    projectId: PROJECT,
    authoredSiteRoster: roster,
    admittedServerReferences: derived.nativeServerReferences,
    nativeSolidDataProjection: derived.nativeSolidDataCompileWitness!,
    nativeRouterActions: derived.nativeRouterActions!,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults,
    ssr: false,
    entry: revision.entryCarrier ?? revision.entry,
    transport: interpretedClientTransportOfLaneInputV1(revision),
    installedLibraryIdOf: (specifier) =>
      specifier === "@solidjs/router" ? ROUTER_LIBRARY : LIBRARY,
  });
  if (prepared === undefined) throw new Error("missing NF record");
  return prepared;
}
const unexpected = (): never => {
  throw new Error("unexpected binder");
};
const noPorts = Object.freeze({
  bindServerOperation: unexpected,
  bindManagedRouterAction: unexpected,
  bindNativeRouterQuery: unexpected,
});
/** The library's preview surface, as the shell's controller binds it. */
const previewLibrary = (store: ReturnType<typeof installClientExecution>) => ({
  interpretedRecordOf,
  previewInterpretedSuccessor,
  revertClientPreview,
  installedClientImagePort: { current: () => ({ installation: store }) },
});

describe("preview production browser delivery", () => {
  it("delivers through the actual authenticated gateway/feed into the native store and restores saved state on cancel", async () => {
    const first = releaseFixture(0),
      second = releaseFixture(1);
    let nextClient = 0;
    const events = createAuthoringEvents(() => undefined);
    // Authoring's retention, as the materializer leases a built release's record; the gateway
    // holds its copy from the events this posts.
    const retention = createPostedIssuedRecordRetentionV1((event) => events.post(event));
    const served = createServedRelease({ events, interpreted: retention });
    const gateway = createProjectBrowserGateway({
      events,
      browserOrigin: ORIGIN,
      mintClientId: () => `pbc1_${String(++nextClient).padStart(32, "0")}`,
      shell: new ProjectShellAssets({
        javascript: UTF8.encode("export const shell=1"),
        stylesheet: UTF8.encode("body{}"),
        uiStylesheet: UTF8.encode("aside{}"),
        graphJavascript: UTF8.encode("export class Graph {}"),
        highlighterJavascript: UTF8.encode("export const highlighter=1"),
        sansFontLatin: new Uint8Array([1]),
        sansFontLatinExt: new Uint8Array([2]),
        programRuntimeJavascript: UTF8.encode("export const program=1"),
      }),
    });
    expect(await served.reopen(first.request, { record: first.record })).toMatchObject({
      kind: "reopened",
    });
    const request = (path: string, init: RequestInit = {}) =>
      gateway.handle(
        new Request(new URL(path, ORIGIN), {
          ...init,
          headers: {
            ...Object.fromEntries(new Headers(init.headers)),
            host: new URL(ORIGIN).host,
            origin: ORIGIN,
          },
        }),
      );
    const documentResponse = await request("/");
    const match = /data-project-bootstrap>([^<]+)<\/script>/.exec(await documentResponse.text());
    const bootstrap = JSON.parse(match![1]!) as ProjectBrowserBootstrapV1;
    const transport = createProjectBrowserTransport({
      bootstrap,
      fetch: ((path: string | URL, init?: RequestInit) =>
        request(String(path), init)) as typeof fetch,
    });
    const saved = await programOf(SOURCE, 0);
    const draft = await programOf(SOURCE.replace('title="saved"', 'title="preview"'), 0);
    const store = installClientExecution();
    // The page's opening: the saved record and its units, installed and retained by id.
    const opened = installOpenedInterpretedRecord(
      {
        recordId: saved.id,
        record: decodeNfRecordV1(saved.recordBytes, { verify: "issuer" }, saved.recordParts),
        units: new Map(
          [...saved.units.values()].map((row) => [
            row.id,
            decodeNfUnitV1(row.bytes, { verify: "issuer" }),
          ]),
        ),
      },
      {
        store: store._$clientStore!,
        ref: store._$ref,
        library: native,
        libraries: new Map([[LIBRARY, native]]),
      },
    );
    defineInterpretedSlots(opened.successor, store, noPorts);
    opened.retain();
    expect(interpretedRecordOf(store._$clientStore!)).toBe(saved.id);
    // Serving resolves the units a preview does not post from the saved record it holds.
    const savedIssued = issuedRecordOfPreparedV1(saved);
    retention.retain(savedIssued);
    const interpreted = {
      saved: savedIssued,
      next: issuedRecordOfPreparedV1(draft, saved),
      transition: { predecessor: saved.id, step: "candidate" as const, breaks: [] },
    };
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = web.render(() => store._$ref("app/main.tsx#App")({}) as Element, root);
    let client!: ReturnType<typeof createProjectBrowserClient>;
    const failures: unknown[] = [],
      statuses: string[] = [];
    const preview = createPreviewController({
      fetch: ((path: string | URL, init?: RequestInit) =>
        request(String(path), init)) as typeof fetch,
      browserClientId: bootstrap.browserClientId,
      installed: () => client.activeRelease,
      eligible: () => client.phase === "active",
      stopped: (error) => failures.push(error),
      status: (status) => statuses.push(status),
    });
    const library = previewLibrary(store);
    const unbind = preview.bindLibrary(library);
    const unbindDuplicate = preview.bindLibrary(library);
    client = createProjectBrowserClient({
      transport,
      fence: { setFenced: () => {} },
      bounds: bootstrap.bounds,
      installer: {
        prepare: async () => ({ commit: () => ({ outcome: "committed" }), abort: () => {} }),
        prepareFresh: async () => {
          throw new Error("unexpected fresh boot");
        },
        discardPoisoned: () => {},
      },
      onPreviewChange: () => {
        void preview.refresh();
      },
      onFeedOpen: () => {
        void preview.refresh();
      },
    });
    const installed = await transport.requestSnapshot();
    await client.installSnapshot(installed);
    const running = client.start();
    const observers: ReadableStreamDefaultReader<Uint8Array>[] = [];
    const observe = async () => {
      const page = await request("/");
      const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(await page.text())![1]!;
      const boot = JSON.parse(payload) as ProjectBrowserBootstrapV1;
      const port = createProjectBrowserTransport({
        bootstrap: boot,
        fetch: ((path: string | URL, init?: RequestInit) =>
          request(String(path), init)) as typeof fetch,
      });
      const snapshot = await port.requestSnapshot();
      await port.postClientState(
        {
          revision: 1,
          kind: "installed",
          cursor: snapshot.cursor,
          projectId: snapshot.release.projectId,
          versionId: snapshot.release.versionId,
        },
        snapshot.release,
      );
      const feed = await port.openEvents(undefined, new AbortController().signal);
      const reader = feed.body!.getReader();
      observers.push(reader);
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: release");
      return { reader, port, snapshot, clientId: boot.browserClientId };
    };
    const viewer = await observe();
    try {
      root.querySelector("button")!.click();
      solid.flush();
      expect(root.textContent).toBe("1add");
      expect(
        served.publishApplicationPreview(
          first.basis,
          { revision: 1, kind: "preview", epoch: "draft-call", callId: CALL },
          interpreted,
        ),
      ).toBe(true);
      expect(new TextDecoder().decode((await viewer.reader.read()).value)).toContain(
        "event: preview",
      );
      await vi.waitFor(() => expect(root.querySelector("p")!.title).toBe("preview"));
      expect(root.textContent).toBe("1add");
      expect(statuses).toContain("streaming/unsaved");
      unbindDuplicate();
      expect(root.querySelector("p")!.title).toBe("preview");
      unbind();
      expect(root.querySelector("p")!.title).toBe("saved");
      preview.bindLibrary(library);
      await preview.refresh();
      expect(root.querySelector("p")!.title).toBe("preview");
      const joined = await observe();
      // A newly joined browser receives its saved release before the current compatible preview.
      expect(new TextDecoder().decode((await joined.reader.read()).value)).toContain(
        "event: preview",
      );
      root.querySelector("button")!.click();
      solid.flush();
      served.revertApplicationPreview("draft-call");
      await vi.waitFor(() => expect(root.querySelector("p")!.title).toBe("saved"));
      expect(root.textContent).toBe("2add");
      expect(failures).toEqual([]);
      expect(await served.reopen(second.request, { record: second.record })).toMatchObject({
        kind: "reopened",
      });
      expect(
        served.publishApplicationPreview(
          first.basis,
          { revision: 1, kind: "preview", epoch: "stale", callId: CALL },
          interpreted,
        ),
      ).toBe(false);
      // H0 cannot read H1's candidate even if it names H1 in forged release headers.
      const h1 = await transport.requestSnapshot();
      const headers = {
        [PROJECT_BROWSER_CLIENT_HEADER]: viewer.clientId,
        [PROJECT_BROWSER_PROJECT_HEADER]: h1.release.projectId,
        [PROJECT_BROWSER_VERSION_HEADER]: h1.release.versionId,
        [PROJECT_BROWSER_PUBLICATION_HEADER]: h1.release.publicationRef,
        [PROJECT_BROWSER_REVISION_HEADER]: h1.release.revision.digest,
        [PROJECT_BROWSER_STYLESHEET_HEADER]: h1.release.stylesheet.digest,
      };
      const fresh = await request(PREVIEW_PATH_V1, { headers });
      expect(fresh.status).toBe(409);
    } finally {
      preview.dispose();
      await client.stop();
      for (const reader of observers) await reader.cancel();
      served.reset();
      await running;
      dispose();
      store.dispose();
      root.remove();
    }
  });

  /**
   * A running saved record (`saved`, else `SOURCE` alone) and the preview message of `candidate`
   * against it.
   */
  async function previewOf(
    candidate: PreparedNfRecord,
    saved?: PreparedNfRecord,
    ports: Parameters<typeof defineInterpretedSlots>[2] = noPorts,
  ) {
    saved ??= await programOf(SOURCE, 0);
    const store = installClientExecution();
    const opened = installOpenedInterpretedRecord(
      {
        recordId: saved.id,
        record: decodeNfRecordV1(saved.recordBytes, { verify: "issuer" }, saved.recordParts),
        units: new Map(
          [...saved.units.values()].map((row) => [
            row.id,
            decodeNfUnitV1(row.bytes, { verify: "issuer" }),
          ]),
        ),
      },
      {
        store: store._$clientStore!,
        ref: store._$ref,
        library: native,
        libraries: new Map<string, Readonly<Record<string, unknown>>>([
          [LIBRARY, native],
          [ROUTER_LIBRARY, ROUTER_LIBRARY_VALUE],
        ]),
      },
    );
    defineInterpretedSlots(opened.successor, store, ports);
    opened.retain();
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = web.render(() => store._$ref("app/main.tsx#App")({}) as Element, root);
    const issued = issueInterpretedSuccessorV1({
      target: issuedRecordOfPreparedV1(candidate),
      basis: { id: saved.id, roster: issuedRosterOfV1(saved.record) },
      transition: { predecessor: saved.id, step: "candidate", breaks: [] },
      binding: {
        kind: "preview",
        epoch: "library-preview",
        callId: CALL,
        release: { revision: 1 } as never,
      },
    });
    return {
      store,
      root,
      message: issued.bytes,
      close() {
        revertClientPreview(store._$clientStore!);
        dispose();
        store.dispose();
        root.remove();
      },
    };
  }
  /**
   * BUGS #1576: a preview mounts `over.tsx`'s component on the page, which works through a saved
   * module (`shared.tsx`, the candidate's `previewShared` when it changes it); the preview reverts
   * and the saved page keeps using that module.
   */
  async function sharedModulePage(
    shared: string,
    main: string,
    mounts: string,
    over: string,
    previewShared = shared,
  ) {
    const page = await previewOf(
      await programOf(mounts, 0, undefined, [
        { path: "app/shared.tsx", source: previewShared },
        { path: "app/over.tsx", source: over },
      ]),
      await programOf(main, 0, undefined, [{ path: "app/shared.tsx", source: shared }]),
    );
    const published: { code: string; params: object }[] = [];
    setClientDiagnosticSink(({ code, params }) => published.push({ code, params }));
    const escaped: unknown[] = [];
    const escape = (error: unknown): void => void escaped.push(error);
    window.addEventListener("error", escape);
    const click = (selector: string) => {
      (page.root.querySelector(selector) as HTMLElement).click();
      solid.flush();
    };
    const text = (selector: string) => page.root.querySelector(selector)!.textContent;
    return {
      page,
      published,
      escaped,
      click,
      text,
      close() {
        window.removeEventListener("error", escape);
        setClientDiagnosticSink(undefined);
        page.close();
      },
    };
  }

  it("finishes shared async work a reverted preview's component started in a saved module", async () => {
    // Saved code the previewed component called: an `await` continuation, a closure made before
    // the `await` and a promise reaction all run after the revert. The component's own
    // continuation is the preview's code: it refuses, and no notice blames correct code for it.
    const SHARED = `let state = "idle"; let cached = "idle"; const notes: string[] = [];
      export const status = () => [state, cached, ...notes].join(" ");
      export const note = (text: string) => { notes.push(text); };
      export async function loadOnce() { if (state !== "idle") return; state = "loading"; const done = () => { state = "ready"; }; await new Promise((r) => setTimeout(r, 20)); done(); }
      export function loadCached() { if (cached !== "idle") return; cached = "loading"; new Promise((r) => setTimeout(r, 20)).then(() => { cached = "ready"; }); }`;
    const MAIN = `import { createSignal } from "solid-js"; import { status } from "./shared";
      export default function App() { const [s, setS] = createSignal("-"); return <main><b>{s()}</b><button id="read" onClick={() => setS(status())}>read</button></main>; }`;
    const MOUNTS = MAIN.replace(
      'import { status } from "./shared";',
      'import { status } from "./shared"; import { Loader } from "./over";',
    ).replace("</main>", "<Loader /></main>");
    const OVER = `import { loadOnce, loadCached, note } from "./shared";
      export function Loader() { loadCached(); (async () => { await loadOnce(); note("loader"); })(); return <i>loader</i>; }`;
    const h = await sharedModulePage(SHARED, MAIN, MOUNTS, OVER);
    try {
      expect(previewInterpretedSuccessor(h.page.store._$clientStore!, h.page.message)).toBe(true);
      solid.flush();
      expect(h.text("main")).toContain("loader");
      revertClientPreview(h.page.store._$clientStore!);
      solid.flush();
      expect(h.text("main")).not.toContain("loader");
      await new Promise((resolve) => setTimeout(resolve, 60));
      h.click("#read");
      expect(h.text("b")).toBe("ready ready");
      expect(h.published).toEqual([]);
      expect(h.escaped).toEqual([]);
    } finally {
      h.close();
    }
  });

  it("keeps the page running when it calls a listener a reverted preview left in a saved module", async () => {
    const SHARED = `const listeners: (() => void)[] = []; export const on = (fn: () => void) => { listeners.push(fn); };
      export const emit = () => { for (const l of listeners) l(); };`;
    const MAIN = `import { createSignal } from "solid-js"; import { emit } from "./shared";
      export default function App() { const [n, set] = createSignal(0); return <main><p>{n()}</p><button id="add" onClick={() => { emit(); set(n() + 1); }}>add</button><button id="inc" onClick={() => set(n() + 10)}>inc</button></main>; }`;
    const MOUNTS = MAIN.replace(
      'import { emit } from "./shared";',
      'import { emit } from "./shared"; import { Listener } from "./over";',
    ).replace("</main>", "<Listener /></main>");
    const OVER = `import { on } from "./shared"; export function Listener() { on(() => undefined); return <i>listener</i>; }`;
    const h = await sharedModulePage(SHARED, MAIN, MOUNTS, OVER);
    try {
      expect(previewInterpretedSuccessor(h.page.store._$clientStore!, h.page.message)).toBe(true);
      solid.flush();
      revertClientPreview(h.page.store._$clientStore!);
      solid.flush();
      // The listener is the reverted preview's code: each call refuses to `emit`'s caller only.
      h.click("#add");
      h.click("#add");
      expect(h.text("p")).toBe("0");
      h.click("#inc");
      expect(h.text("p")).toBe("10");
      expect(h.published).toEqual([
        { code: "KST_APP_RETIRED_CALLBACK", params: { declaration: "app/over.tsx#Listener" } },
      ]);
      expect(h.escaped).toHaveLength(2);
      for (const event of h.escaped)
        expect(String((event as ErrorEvent).error)).toContain("(superseded-run)");
    } finally {
      h.close();
    }
  });

  it("contains a render that calls a callback a reverted preview left in a saved module", async () => {
    // BUGS #1579: the call is a render's, so it fails that component's render; remounting the
    // component cannot help (the module still holds the closure) and must not escalate to a stop.
    const SHARED = `let r: ((x: number) => string) | undefined; export const setR = (f: (x: number) => string) => { r = f; };
      export const show = (x: number) => (r ? r(x) : String(x));`;
    const MAIN = `import { createSignal } from "solid-js"; import { show } from "./shared";
      function Shown(props: { n: number }) { return <p>{show(props.n)}</p>; }
      export default function App() { const [n, set] = createSignal(0); return <main><Shown n={n()} /><b>{n()}</b><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`;
    const MOUNTS = MAIN.replace(
      'import { show } from "./shared";',
      'import { show } from "./shared"; import { Setter } from "./over";',
    ).replace("</main>", "<Setter /></main>");
    const OVER = `import { setR } from "./shared"; export function Setter() { setR((x) => "v" + x); return <i>setter</i>; }`;
    const h = await sharedModulePage(SHARED, MAIN, MOUNTS, OVER);
    try {
      expect(previewInterpretedSuccessor(h.page.store._$clientStore!, h.page.message)).toBe(true);
      solid.flush();
      revertClientPreview(h.page.store._$clientStore!);
      solid.flush();
      h.click("#add");
      await Promise.resolve();
      solid.flush();
      // Only `Shown` fails, shown by its own boundary; the rest of the page keeps working.
      expect(h.page.root.querySelector("main")).not.toBeNull();
      expect(
        h.page.root.querySelector('[data-component-error="app/main.tsx#Shown"]'),
      ).not.toBeNull();
      expect(h.text("b")).toBe("1");
      h.click("#add");
      await Promise.resolve();
      solid.flush();
      expect(h.text("b")).toBe("2");
      const codes = h.published.map((row) => row.code);
      expect(codes).toContain("KST_APP_RETIRED_CALLBACK");
      expect(codes).not.toContain("KST_PROGRAM_CLIENT_RENDER_REFUSED");
    } finally {
      h.close();
    }
  });

  it("refuses a callback a reverted preview's version of a saved function created", async () => {
    // The preview changes the saved `on` into a wrapper; the wrapper it made is the preview's code
    // although the function is saved: after the revert it refuses and its body does not run.
    const SHARED = `const listeners: (() => void)[] = []; const notes: string[] = [];
      export function on(fn: () => void) { listeners.push(fn); }
      export const note = (text: string) => { notes.push(text); };
      export const emit = () => { for (const l of listeners) l(); };
      export const status = () => notes.join(" ");`;
    const PREVIEW_SHARED = SHARED.replace(
      "listeners.push(fn);",
      'listeners.push(() => { note("wrapped"); fn(); });',
    );
    const MAIN = `import { createSignal } from "solid-js"; import { emit, status } from "./shared";
      export default function App() { const [s, setS] = createSignal("-"); return <main><b>{s()}</b><button id="emit" onClick={() => { emit(); }}>emit</button><button id="read" onClick={() => setS(status())}>read</button></main>; }`;
    const MOUNTS = MAIN.replace(
      'import { emit, status } from "./shared";',
      'import { emit, status } from "./shared"; import { Listener } from "./over";',
    ).replace("</main>", "<Listener /></main>");
    const OVER = `import { on, note } from "./shared"; export function Listener() { on(() => note("listener")); return <i>listener</i>; }`;
    const h = await sharedModulePage(SHARED, MAIN, MOUNTS, OVER, PREVIEW_SHARED);
    try {
      expect(previewInterpretedSuccessor(h.page.store._$clientStore!, h.page.message)).toBe(true);
      solid.flush();
      revertClientPreview(h.page.store._$clientStore!);
      solid.flush();
      h.click("#emit");
      h.click("#read");
      expect(h.text("b")).toBe("");
      expect(h.published).toEqual([
        { code: "KST_APP_RETIRED_CALLBACK", params: { declaration: "app/over.tsx#Listener" } },
      ]);
      expect(h.escaped).toHaveLength(1);
    } finally {
      h.close();
    }
  });

  const KIT = `b3:${"2".repeat(32)}`,
    ALT = `b3:${"3".repeat(32)}`;
  const kitIds = (specifier: string) =>
    specifier === "ui-kit" ? KIT : specifier === "ui-alt" ? ALT : LIBRARY;

  it("refuses a candidate binding a library the running page does not link", async () => {
    // A first import of a library (as of `karst/catalog`): the saved release linked none, so the
    // page holds no namespace for it. Project preview delivery (`project-source-preview-delivery.ts`)
    // withholds such a preview; a page that receives one refuses it.
    const page = await previewOf(
      await programOf(
        SOURCE.replace("<main>", "<main><Card>new</Card>").replace(
          'import { createSignal } from "solid-js";',
          'import { createSignal } from "solid-js"; import { Card } from "ui-kit";',
        ),
        0,
        kitIds,
      ),
    );
    try {
      expect(() => previewInterpretedSuccessor(page.store._$clientStore!, page.message)).toThrow(
        expect.objectContaining({
          code: "KST_INTERPRETER_EVALUATION_INVALID",
          message: expect.stringContaining("preview changed a saved native host binding"),
        }),
      );
      expect(page.root.querySelector("p")!.title).toBe("saved");
    } finally {
      page.close();
    }
  });

  it("declines, applying nothing, a candidate the running instance cannot update in place", async () => {
    // A changed module-level statement that is not a declaration has no in-place update (KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE):
    // its save mounts it fresh, so the page shows no preview and reports no failure.
    const page = await previewOf(
      await programOf(
        `${SOURCE.replace('title="saved"', 'title="preview"')} globalThis.marker = 1;`,
        0,
      ),
    );
    try {
      expect(previewInterpretedSuccessor(page.store._$clientStore!, page.message)).toBe(false);
      solid.flush();
      expect(page.root.querySelector("p")!.title).toBe("saved");
    } finally {
      page.close();
    }
  });

  it("reports a candidate that throws while running in place as the runtime's coded diagnostic", async () => {
    // The page reports the update's own diagnostic, never the candidate's thrown value.
    const page = await previewOf(
      await programOf(
        SOURCE.replace(
          "return <main>",
          'if (n() >= 0) throw new TypeError("candidate failed"); return <main>',
        ),
        0,
      ),
    );
    try {
      let thrown: unknown;
      try {
        previewInterpretedSuccessor(page.store._$clientStore!, page.message);
      } catch (error) {
        thrown = error;
      }
      const diagnostic = previewRefusalDiagnosticV1(thrown);
      // The application repair, without the program activation ids.
      expect(diagnostic).toMatchObject({
        code: "KST_APP_CLIENT_UPDATE_FAILED",
        fault: "user",
        repairId: "fix-client-update",
        params: { reason: "component-failed", detail: "TypeError: candidate failed" },
      });
      expect(Object.keys(diagnostic.params)).not.toContain("activationId");
      solid.flush();
      expect(page.root.querySelector("p")!.title).toBe("saved");
    } finally {
      page.close();
    }
  });

  /** One overlay mount's request and what its `closed` heard. */
  const overlayOf = (path: string) => {
    const panel = document.createElement("div");
    document.body.append(panel);
    const closed: string[] = [];
    return {
      panel,
      closed,
      request: (name: string, props: Record<string, unknown> = {}) => ({
        slot: `${path}#${name}`,
        props,
        into: panel,
        closed: (reason: string) => closed.push(`${name} ${reason}`),
      }),
    };
  };
  /** What Node would report: an error thrown into a timer, a rejection nobody handled. */
  const escapes = () => {
    const escaped: unknown[] = [];
    const escape = (error: unknown): void => void escaped.push(error);
    process.on("uncaughtException", escape);
    process.on("unhandledRejection", escape);
    return {
      escaped,
      stop() {
        process.off("uncaughtException", escape);
        process.off("unhandledRejection", escape);
      },
    };
  };
  const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("mounts a candidate's unmounted component in an overlay instance of its own: quiet on a throw, replaced by the next mount, gone with its preview", async () => {
    const CARD = `export function Card(props: { rows: string[]; onPick: (row: string) => void }) {
      return <ul title="card">{props.rows.length} rows</ul>;
    }
    export function Broken(props: { rows: string[] }) {
      return <p>{(props as unknown as { missing: { length: number } }).missing.length}</p>;
    }`;
    const page = await previewOf(
      await programOf(SOURCE, 0, undefined, [{ path: "app/card.tsx", source: CARD }]),
    );
    const store = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/card.tsx");
    const published: unknown[] = [];
    setClientDiagnosticSink((diagnostic) => published.push(diagnostic));
    const props = { rows: [], onPick: () => undefined };
    try {
      // No preview is open: nothing to mount from.
      expect(mountPreviewOverlay(page.store, request("Card", props))).toBeUndefined();
      expect(previewInterpretedSuccessor(store, page.message)).toBe(true);
      solid.flush();
      // An entry the candidate does not have.
      expect(mountPreviewOverlay(page.store, request("Missing", props))).toBeUndefined();
      const usage = JSON.stringify(clientUsageSnapshot(store));
      expect(mountPreviewOverlay(page.store, request("Card", props))).toBeTypeOf("function");
      expect(panel.querySelector("ul")?.textContent).toBe("0 rows");
      // The page keeps its own output and counts none of the overlay's work.
      expect(page.root.querySelector("p")!.title).toBe("saved");
      expect(JSON.stringify(clientUsageSnapshot(store))).toBe(usage);
      // A second overlay replaces the first; one that throws closes itself and reports nothing.
      expect(mountPreviewOverlay(page.store, request("Broken", props))).toBeTypeOf("function");
      expect(closed).toEqual(["Card ended"]);
      await Promise.resolve();
      expect(closed).toEqual(["Card ended", "Broken failed"]);
      expect(panel.childNodes).toHaveLength(0);
      expect(published).toEqual([]);
      // The caller's dispose tells nothing.
      const dispose = mountPreviewOverlay(page.store, request("Card", props))!;
      expect(panel.querySelector("ul")).not.toBeNull();
      dispose();
      expect(panel.childNodes).toHaveLength(0);
      expect(closed).toHaveLength(2);
      // The preview's end takes the overlay with it.
      mountPreviewOverlay(page.store, request("Card", props));
      expect(panel.querySelector("ul")).not.toBeNull();
      revertClientPreview(store);
      solid.flush();
      expect(closed.at(-1)).toBe("Card ended");
      expect(panel.childNodes).toHaveLength(0);
      expect(published).toEqual([]);
      expect(page.root.querySelector("p")!.title).toBe("saved");
    } finally {
      setClientDiagnosticSink(undefined);
      panel.remove();
      page.close();
    }
  });

  it("an overlay component that never ends with empty props, at its mount, on a later run, after an await or in a timer, ends the overlay on its own budget and never the page", async () => {
    // `columns` fills as 0: `n % 0` is NaN, so the loop runs until its budget ends.
    const LOOP = `import { onCleanup } from "solid-js";
    const cellsOf = (columns: number) => {
      const cells = [1];
      while (cells.length % columns !== 0) cells.push(0);
      return cells.length;
    };
    export function Loop(props: { columns: number }) {
      return <ol>{cellsOf(props.columns)}</ol>;
    }
    export function Later(props: { columns: () => number }) {
      return <ol>{cellsOf(props.columns())}</ol>;
    }
    export function AsyncLoop(props: { columns: number }) {
      const run = async () => {
        await 0;
        return cellsOf(props.columns);
      };
      run();
      return <ol title="async" />;
    }
    export function Timer(props: { columns: number }) {
      setTimeout(() => cellsOf(props.columns), 20);
      return <ol title="timer" />;
    }
    export function Thrower(props: { rows: string[] }) {
      setTimeout(() => {
        throw new Error("thrown into a timer");
      }, 20);
      Promise.reject(new Error("nobody handles this"));
      return <ol title="thrower" />;
    }
    export function Ticker(props: { rows: string[] }) {
      const tick = () => {
        document.body.dataset.ticks = String(Number(document.body.dataset.ticks ?? "0") + 1);
      };
      setInterval(tick, 5);
      document.addEventListener("overlay-probe", tick);
      Promise.resolve().then(tick);
      return <ol title="ticker" />;
    }
    export function Chart(props: { rows: string[] }) {
      onCleanup(() => {
        throw new Error("no chart to destroy");
      });
      return <ol title="chart">{props.rows.length}</ol>;
    }
    export function Card(props: { rows: string[] }) {
      return <ul>{props.rows.length} rows</ul>;
    }`;
    const page = await previewOf(
      await programOf(SOURCE, 0, undefined, [{ path: "app/loop.tsx", source: LOOP }]),
    );
    const store = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/loop.tsx");
    const published: unknown[] = [];
    setClientDiagnosticSink((diagnostic) => published.push(diagnostic));
    const escaping = escapes();
    /** The page's own counter still runs: its instance was not stopped. */
    let clicks = 0;
    const pageRuns = () => {
      page.root.querySelector("button")!.click();
      solid.flush();
      expect(page.root.querySelector("p")!.textContent).toBe(String(++clicks));
    };
    try {
      expect(previewInterpretedSuccessor(store, page.message)).toBe(true);
      solid.flush();
      const started = performance.now();
      expect(mountPreviewOverlay(page.store, request("Loop", { columns: 0 }))).toBeTypeOf(
        "function",
      );
      // Its own budget, a twentieth of the page's: the page's would hold the thread far longer.
      const spent = performance.now() - started;
      await Promise.resolve();
      expect(closed).toEqual(["Loop aborted"]);
      expect(panel.childNodes).toHaveLength(0);
      pageRuns();
      // A later run of the mounted component, outside the mount's own call.
      const [columns, setColumns] = solid.createSignal(1);
      expect(mountPreviewOverlay(page.store, request("Later", { columns }))).toBeTypeOf("function");
      expect(panel.querySelector("ol")?.textContent).toBe("1");
      setColumns(0);
      solid.flush();
      await Promise.resolve();
      expect(closed).toEqual(["Loop aborted", "Later aborted"]);
      expect(panel.childNodes).toHaveLength(0);
      pageRuns();
      // After an `await`, from a Promise reaction.
      mountPreviewOverlay(page.store, request("AsyncLoop", { columns: 0 }));
      expect(panel.querySelector("ol")?.title).toBe("async");
      await later(0);
      expect(closed.at(-1)).toBe("AsyncLoop aborted");
      pageRuns();
      // In a timer while the overlay is open: it ends the overlay, and nothing is thrown into
      // the timer.
      mountPreviewOverlay(page.store, request("Timer", { columns: 0 }));
      expect(panel.querySelector("ol")?.title).toBe("timer");
      await later(60);
      expect(closed.at(-1)).toBe("Timer aborted");
      pageRuns();
      // A timer that fires after its overlay was disposed does nothing.
      const dispose = mountPreviewOverlay(page.store, request("Timer", { columns: 0 }))!;
      dispose();
      expect(panel.childNodes).toHaveLength(0);
      const before = closed.length;
      await later(60);
      expect(closed).toHaveLength(before);
      pageRuns();
      // What a disposed overlay left with host code, an interval, a document listener and a
      // Promise reaction, runs none of its code again.
      const ticks = () => Number(document.body.dataset["ticks"] ?? "0");
      const ticking = mountPreviewOverlay(page.store, request("Ticker", { rows: [] }))!;
      await later(30);
      document.dispatchEvent(new Event("overlay-probe"));
      expect(ticks()).toBeGreaterThan(2);
      ticking();
      const ticked = ticks();
      document.dispatchEvent(new Event("overlay-probe"));
      await later(30);
      expect(ticks()).toBe(ticked);
      // Disposed in the task that mounted it: its queued reaction does not run either.
      mountPreviewOverlay(page.store, request("Ticker", { rows: [] }))!();
      await later(30);
      expect(ticks()).toBe(ticked);
      expect(closed).toHaveLength(before);
      pageRuns();
      // An error thrown into a timer, and a rejection nobody handles, stay the overlay's.
      mountPreviewOverlay(page.store, request("Thrower", { rows: [] }));
      expect(panel.querySelector("ol")?.title).toBe("thrower");
      await later(60);
      expect(closed.at(-1)).toBe("Thrower failed");
      pageRuns();
      // A cleanup that throws: the next mount replaces the overlay all the same, and so does the
      // preview's end.
      mountPreviewOverlay(page.store, request("Chart", { rows: [] }));
      expect(panel.querySelector("ol")?.title).toBe("chart");
      mountPreviewOverlay(page.store, request("Chart", { rows: [] }));
      expect(closed.at(-1)).toBe("Chart ended");
      expect(panel.querySelectorAll("ol")).toHaveLength(1);
      revertClientPreview(store);
      solid.flush();
      expect(closed.slice(-2)).toEqual(["Chart ended", "Chart ended"]);
      expect(panel.childNodes).toHaveLength(0);
      expect(page.root.querySelector("p")!.title).toBe("saved");
      pageRuns();
      await later(0);
      expect(published).toEqual([]);
      expect(escaping.escaped).toEqual([]);
      expect(spent).toBeLessThan(1_000);
    } finally {
      escaping.stop();
      setClientDiagnosticSink(undefined);
      panel.remove();
      page.close();
    }
  });

  it("an overlay evaluates its own module records: a saved module's state and listeners in the page's instance are untouched, and the page uses them afterwards", async () => {
    // Review probes: shared async work the overlay starts (`loadOnce`) and a listener it leaves.
    const STORE = `let state = "idle";
    const listeners: (() => void)[] = [];
    export async function loadOnce(): Promise<string> {
      if (state !== "idle") return state;
      state = "loading";
      await 0;
      state = "ready";
      return state;
    }
    export const stateOf = (): string => state;
    export const listen = (fn: () => void): void => void listeners.push(fn);
    export const emit = (): number => {
      for (const fn of listeners) fn();
      return listeners.length;
    };`;
    const PAGE = `import { createSignal } from "solid-js";
    import { emit, loadOnce, stateOf } from "./store";
    export default function App() {
      const [shown, show] = createSignal("");
      return <main><p title="saved">{shown()}</p>
        <button id="load" onClick={() => void loadOnce().then((state) => show(state))}>load</button>
        <button id="emit" onClick={() => show(stateOf() + ":" + emit())}>emit</button></main>;
    }`;
    const WIDGET = `import { listen, loadOnce, stateOf } from "./store";
    export function Widget(props: { label: string }) {
      void loadOnce();
      listen(() => { throw new Error("the overlay's listener ran"); });
      return <aside>{stateOf()}{props.label}</aside>;
    }`;
    const store = { path: "app/store.ts", source: STORE };
    const page = await previewOf(
      await programOf(PAGE, 0, undefined, [store, { path: "app/widget.tsx", source: WIDGET }]),
      await programOf(PAGE, 0, undefined, [store]),
    );
    const client = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/widget.tsx");
    const published: unknown[] = [];
    setClientDiagnosticSink((diagnostic) => published.push(diagnostic));
    const escaping = escapes();
    const shown = () => page.root.querySelector("p")!.textContent;
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, request("Widget", { label: "" }));
      // The overlay's copy of the module started loading; the page's did not.
      expect(panel.querySelector("aside")?.textContent).toBe("loading");
      page.root.querySelector<HTMLButtonElement>("#emit")!.click();
      solid.flush();
      expect(shown()).toBe("idle:0");
      // The overlay closes with its preview, mid-load.
      revertClientPreview(client);
      solid.flush();
      expect(closed).toEqual(["Widget ended"]);
      await later(0);
      // The page's own load runs to its end, and its listener array holds nothing of the overlay.
      page.root.querySelector<HTMLButtonElement>("#load")!.click();
      await later(0);
      solid.flush();
      expect(shown()).toBe("ready");
      page.root.querySelector<HTMLButtonElement>("#emit")!.click();
      solid.flush();
      expect(shown()).toBe("ready:0");
      expect(published).toEqual([]);
      expect(escaping.escaped).toEqual([]);
    } finally {
      escaping.stop();
      setClientDiagnosticSink(undefined);
      panel.remove();
      page.close();
    }
  });

  it("an overlay runs only its component's modules; a page call of a function one of them left on the page throws to the page after the overlay closes, and the page keeps running", async () => {
    // Review probe: a page module that writes a global as it loads, read by the page's button.
    const FORMAT = `(globalThis as unknown as { fmtRuns: number }).fmtRuns =
      ((globalThis as unknown as { fmtRuns?: number }).fmtRuns ?? 0) + 1;
    (globalThis as unknown as { fmt: (x: string) => string }).fmt = (x: string) => "page:" + x;
    export const loaded = true;`;
    // Its render, not its top level, puts a function on the page (a top level that writes a
    // global gives no overlay).
    const LEAK = `export function Leak(props: { label: string }) {
      (globalThis as unknown as { leaked: () => string }).leaked = () => "leak";
      return <aside title="leak">{props.label}</aside>;
    }`;
    const PAGE = `import { createSignal } from "solid-js";
    import { loaded } from "./format";
    import { Leak } from "./leak";
    export default function App() {
      const [shown, show] = createSignal("");
      return <main><p title="saved">{shown()}</p>{loaded && false ? <Leak label="" /> : null}
        <button id="fmt" onClick={() => show((globalThis as unknown as { fmt: (x: string) => string }).fmt("a"))}>fmt</button>
        <button id="leaked" onClick={() => show((globalThis as unknown as { leaked: () => string }).leaked())}>leaked</button>
        <button id="count" onClick={() => show("counted")}>count</button></main>;
    }`;
    const BADGE = `export function Badge(props: { label: string }) {
      return <aside title="badge">{props.label}</aside>;
    }`;
    const others = [
      { path: "app/format.ts", source: FORMAT },
      { path: "app/leak.tsx", source: LEAK },
    ];
    const page = await previewOf(
      await programOf(PAGE, 0, undefined, [...others, { path: "app/badge.tsx", source: BADGE }]),
      await programOf(PAGE, 0, undefined, others),
    );
    const client = page.store._$clientStore!;
    const scope = globalThis as unknown as { fmtRuns?: number };
    const badge = overlayOf("app/badge.tsx");
    const leak = overlayOf("app/leak.tsx");
    const published: unknown[] = [];
    setClientDiagnosticSink((diagnostic) => published.push(diagnostic));
    const shown = () => page.root.querySelector("p")!.textContent;
    /** What the page's click handler threw to the browser. */
    const thrown: unknown[] = [];
    const uncaught = (event: ErrorEvent): void => {
      event.preventDefault();
      thrown.push(event.error);
    };
    window.addEventListener("error", uncaught);
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      const runs = scope.fmtRuns;
      // The badge's module imports nothing: no other module runs again.
      mountPreviewOverlay(page.store, badge.request("Badge", { label: "b" }));
      expect(badge.panel.querySelector("aside")?.title).toBe("badge");
      mountPreviewOverlay(page.store, badge.request("Badge", { label: "b" }));
      expect(scope.fmtRuns).toBe(runs);
      revertClientPreview(client);
      solid.flush();
      page.root.querySelector<HTMLButtonElement>("#fmt")!.click();
      solid.flush();
      expect(shown()).toBe("page:a");
      expect(published).toEqual([]);

      // The overlay's render replaces the page's global with the overlay's function.
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, leak.request("Leak", { label: "" }));
      expect(leak.panel.querySelector("aside")?.title).toBe("leak");
      revertClientPreview(client);
      solid.flush();
      expect(leak.closed).toEqual(["Leak ended"]);
      // The page's call reaches the closed overlay's function: the overlay's refusal is an
      // ordinary throw to the page's handler, never `undefined`, and the browser hears it as an
      // uncaught error. The page reports nothing and keeps running.
      page.root.querySelector<HTMLButtonElement>("#leaked")!.click();
      solid.flush();
      expect(shown()).toBe("page:a");
      expect(thrown).toEqual([expect.any(Error)]);
      expect((thrown[0] as Error).message).toMatch(
        /^interpreter instance .*:preview-overlay stopped this call: KST_INTERPRETER_EVALUATION_INVALID: interpreter instance is retired$/u,
      );
      expect(published).toEqual([]);
      page.root.querySelector<HTMLButtonElement>("#count")!.click();
      solid.flush();
      expect(shown()).toBe("counted");
    } finally {
      window.removeEventListener("error", uncaught);
      setClientDiagnosticSink(undefined);
      badge.panel.remove();
      leak.panel.remove();
      page.close();
    }
  });

  it("a page call into an overlay function that exhausts the overlay's budget closes the overlay and throws to the page, which keeps running; a page abort of its own still stops the page", async () => {
    // `n % 0` is NaN: each loop runs until its instance's budget ends.
    const SPIN = `export function Spin(props: { label: string }) {
      (globalThis as unknown as { spin: (n: number) => number }).spin = (n: number) => {
        const xs = [1];
        while (xs.length % n !== 0) xs.push(0);
        return xs.length;
      };
      return <aside title="spin">{props.label}</aside>;
    }`;
    const PAGE = `import { createSignal } from "solid-js";
    export default function App() {
      const [shown, show] = createSignal(0);
      const own = (n: number) => {
        const xs = [1];
        while (xs.length % n !== 0) xs.push(0);
        return xs.length;
      };
      return <main><p title="saved">{shown()}</p>
        <button id="spin" onClick={() => show((globalThis as unknown as { spin: (n: number) => number }).spin(0))}>spin</button>
        <button id="count" onClick={() => show(shown() + 1)}>count</button>
        <button id="own" onClick={() => show(own(0))}>own</button></main>;
    }`;
    // Saved too, so the page's module set is unchanged; the candidate adds `Card`.
    const spin = [{ path: "app/spin.tsx", source: SPIN }];
    const page = await previewOf(
      await programOf(PAGE, 0, undefined, [
        ...spin,
        { path: "app/card.tsx", source: "export function Card() { return <p>card</p>; }" },
      ]),
      await programOf(PAGE, 0, undefined, spin),
    );
    const client = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/spin.tsx");
    const published: unknown[] = [];
    setClientDiagnosticSink((diagnostic) => published.push(diagnostic));
    const thrown: unknown[] = [];
    const uncaught = (event: ErrorEvent): void => {
      event.preventDefault();
      thrown.push(event.error);
    };
    window.addEventListener("error", uncaught);
    const click = (id: string) => {
      page.root.querySelector<HTMLButtonElement>(`#${id}`)!.click();
      solid.flush();
    };
    const shown = () => page.root.querySelector("p")!.textContent;
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, request("Spin", { label: "" }));
      expect(panel.querySelector("aside")?.title).toBe("spin");
      // The page's handler calls the overlay's function while it is open: the overlay's budget
      // runs out, the overlay closes, and the page's handler gets an ordinary throw.
      click("spin");
      expect(thrown).toEqual([expect.any(Error)]);
      expect((thrown[0] as Error).message).toMatch(
        /^interpreter instance .*:preview-overlay stopped this call: KST_FUEL_EXHAUSTED: /u,
      );
      await Promise.resolve();
      expect(closed).toEqual(["Spin aborted"]);
      expect(panel.childNodes).toHaveLength(0);
      expect(published).toEqual([]);
      // The page instance runs on.
      click("count");
      expect(shown()).toBe("1");
      // The page's own abort stops it, as before.
      click("own");
      expect(published).toEqual([
        expect.objectContaining({
          code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
          params: expect.objectContaining({ causeCode: "KST_FUEL_EXHAUSTED" }),
        }),
      ]);
      click("count");
      expect(shown()).toBe("1");
    } finally {
      window.removeEventListener("error", uncaught);
      setClientDiagnosticSink(undefined);
      panel.remove();
      page.close();
    }
  });

  it("a page render whose native code calls a closed overlay's function shows that component's fallback and reports it; the page runs on", async () => {
    // Review probe (H-A): a JSX child reads a global the overlay's render replaced; Solid calls it.
    const LEAK = `export function Leak(props: { label: string }) {
      (globalThis as unknown as { leaked: () => string }).leaked = () => "leak";
      return <aside title="leak">{props.label}</aside>;
    }`;
    const PAGE = `import { createSignal, Show } from "solid-js";
    function Probe(props: { on: boolean }) {
      return <section id="probe"><Show when={props.on}><i>{(globalThis as unknown as { leaked: unknown }).leaked}</i></Show></section>;
    }
    export default function App() {
      const [on, setOn] = createSignal(false);
      const [shown, show] = createSignal("");
      return <main><p title="saved">{shown()}</p><Probe on={on()} />
        <button id="on" onClick={() => setOn(true)}>on</button>
        <button id="count" onClick={() => show("counted")}>count</button></main>;
    }`;
    const leak = [{ path: "app/leak.tsx", source: LEAK }];
    const page = await previewOf(
      await programOf(PAGE, 0, undefined, [
        ...leak,
        { path: "app/card.tsx", source: "export function Card() { return <p>card</p>; }" },
      ]),
      await programOf(PAGE, 0, undefined, leak),
    );
    const client = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/leak.tsx");
    const published: { code?: string; params?: Record<string, unknown> }[] = [];
    setClientDiagnosticSink((diagnostic) =>
      published.push(diagnostic as (typeof published)[number]),
    );
    const thrown: unknown[] = [];
    const uncaught = (event: ErrorEvent): void => {
      event.preventDefault();
      thrown.push(event.error);
    };
    window.addEventListener("error", uncaught);
    const click = (id: string) => {
      page.root.querySelector<HTMLButtonElement>(`#${id}`)!.click();
      solid.flush();
    };
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, request("Leak", { label: "" }));
      expect(panel.querySelector("aside")?.title).toBe("leak");
      revertClientPreview(client);
      solid.flush();
      expect(closed).toEqual(["Leak ended"]);
      click("on");
      // Not blank: the component whose render met the refusal shows its fallback, reported with
      // the refusal's text; the page's instance does not stop.
      expect(page.root.innerHTML).not.toBe("");
      expect(page.root.querySelector("main")).not.toBeNull();
      expect(published).not.toEqual([]);
      expect(JSON.stringify(published)).toContain("stopped this call");
      expect(published.map((row) => row.code)).not.toContain("KST_PROGRAM_CLIENT_INSTANCE_STOPPED");
      expect(published.map((row) => row.code)).not.toContain("KST_PROGRAM_CLIENT_RENDER_REFUSED");
      expect(published.map((row) => row.code)).not.toContain("KST_APP_RETIRED_CALLBACK");
      click("count");
      expect(page.root.querySelector("p")!.textContent).toBe("counted");
    } finally {
      window.removeEventListener("error", uncaught);
      setClientDiagnosticSink(undefined);
      panel.remove();
      page.close();
    }
  });

  it("an overlay whose module top level writes a global is not shown, and every global it wrote is put back at once", async () => {
    // Review probe (M-A): a function and a non-function global, replaced and added.
    const TOP = `(globalThis as unknown as { cart: string[] }).cart = ["overlay"];
    (globalThis as unknown as { fmt: (x: string) => string }).fmt = (x: string) => "overlay:" + x;
    (globalThis as unknown as { added: number }).added = 1;
    export function Top(props: { label: string }) {
      return <aside title="top">{props.label}</aside>;
    }`;
    // Saved too (the page's own boot ran it); the candidate adds `Card`.
    const top = [{ path: "app/top.tsx", source: TOP }];
    const page = await previewOf(
      await programOf(SOURCE, 0, undefined, [
        ...top,
        { path: "app/card.tsx", source: "export function Card() { return <p>card</p>; }" },
      ]),
      await programOf(SOURCE, 0, undefined, top),
    );
    const client = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/top.tsx");
    const scope = globalThis as unknown as Record<string, unknown>;
    const cart: string[] = [];
    const fmt = (x: string) => `page:${x}`;
    scope["cart"] = cart;
    scope["fmt"] = fmt;
    delete scope["added"];
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, request("Top", { label: "" }));
      // Put back before the mount returns.
      expect(scope["cart"]).toBe(cart);
      expect(scope["fmt"]).toBe(fmt);
      expect(Object.hasOwn(globalThis, "added")).toBe(false);
      expect(panel.querySelector("aside")).toBeNull();
      await Promise.resolve();
      expect(closed).toEqual(["Top failed"]);
      expect(panel.childNodes).toHaveLength(0);
    } finally {
      delete scope["cart"];
      delete scope["fmt"];
      delete scope["added"];
      panel.remove();
      page.close();
    }
  });

  it("an overlay's browser writes stand in: no console error or warning, storage, history, location, window or POST", async () => {
    const WRITER = `import { createSignal } from "solid-js";
    export function Writer(props: { label: string }) {
      const [posted, setPosted] = createSignal("pending");
      console.error("overlay error");
      console.warn("overlay warning");
      sessionStorage.setItem("overlay", "written");
      history.pushState(null, "", "/overlay-moved");
      location.assign("/overlay-assigned");
      const opened = window.open("/overlay-opened");
      fetch("/overlay-post", { method: "POST" }).then(
        () => setPosted("sent"),
        (error) => setPosted(error instanceof Error ? error.message : "failed"),
      );
      return <aside title={String(opened)}>{posted()}{props.label}</aside>;
    }`;
    const page = await previewOf(
      await programOf(SOURCE, 0, undefined, [{ path: "app/writer.tsx", source: WRITER }]),
    );
    const client = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/writer.tsx");
    const heard: unknown[] = [];
    const error = console.error;
    const warn = console.warn;
    console.error = (...args: unknown[]) => void heard.push(args);
    console.warn = (...args: unknown[]) => void heard.push(args);
    const address = location.href;
    const entries = history.length;
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, request("Writer", { label: "" }));
      await later(0);
      solid.flush();
      expect(panel.querySelector("aside")?.textContent).toBe("a preview overlay sends no write");
      expect(panel.querySelector("aside")?.title).toBe("null");
      expect(heard).toEqual([]);
      expect(sessionStorage.getItem("overlay")).toBeNull();
      expect(location.href).toBe(address);
      expect(history.length).toBe(entries);
      expect(closed).toEqual([]);
    } finally {
      console.error = error;
      console.warn = warn;
      panel.remove();
      page.close();
    }
  });

  it("an overlay sends no server operation: its calls reject in its own instance, unreported, while the page's own call is sent", async () => {
    const SERVER = `export async function save(value: string): Promise<string> {
      "use server";
      return value;
    }
    export async function stamp(value: string): Promise<string> {
      "use server";
      return value;
    }`;
    const PAGE = `import { createSignal } from "solid-js";
    import { save } from "./server";
    export default function App() {
      const [shown, show] = createSignal("idle");
      return <main><p title="saved">{shown()}</p>
        <button id="save" onClick={() => void save("page").then((value) => show("sent " + value))}>save</button></main>;
    }`;
    const BADGE = `import { createSignal } from "solid-js";
    import { save, stamp } from "./server";
    export function Badge(props: { label: string }) {
      const [state, setState] = createSignal("pending");
      // Two operations: each has a cell of its own.
      void stamp(props.label).catch(() => undefined);
      save(props.label).then(
        () => setState("written"),
        (error) => setState(error instanceof Error ? error.message : "failed"),
      );
      // Nobody handles this one.
      save(props.label + " again");
      return <aside>{state()}</aside>;
    }`;
    const files = [
      { path: "app/main.tsx", source: PAGE },
      { path: "app/server.ts", source: SERVER },
    ];
    const sent: unknown[][] = [];
    // The saved record holds the module too, unmounted: the candidate's unit keeps the saved
    // unit's transport cells, which this harness can bind (a new unit's need the booted runtime).
    const page = await previewOf(
      await serverProgramOf(
        [
          ...files,
          { path: "app/badge.tsx", source: BADGE.replace("<aside>", '<aside title="next">') },
        ],
        0,
      ),
      await serverProgramOf([...files, { path: "app/badge.tsx", source: BADGE }], 0),
      {
        ...noPorts,
        bindServerOperation:
          () =>
          (...args: unknown[]) => {
            sent.push(args);
            return Promise.resolve(args[0]);
          },
      },
    );
    const client = page.store._$clientStore!;
    const { panel, closed, request } = overlayOf("app/badge.tsx");
    const published: unknown[] = [];
    setClientDiagnosticSink((diagnostic) => published.push(diagnostic));
    const escaping = escapes();
    try {
      expect(previewInterpretedSuccessor(client, page.message)).toBe(true);
      solid.flush();
      mountPreviewOverlay(page.store, request("Badge", { label: "" }));
      await later(0);
      solid.flush();
      expect(panel.querySelector("aside")?.textContent).toBe(
        "a preview overlay sends no server operation",
      );
      expect(sent).toEqual([]);
      // The page's own call goes out while the overlay is open.
      page.root.querySelector<HTMLButtonElement>("#save")!.click();
      await later(0);
      solid.flush();
      expect(sent).toEqual([["page"]]);
      expect(page.root.querySelector("p")!.textContent).toBe("sent page");
      expect(closed).toEqual([]);
      revertClientPreview(client);
      solid.flush();
      await later(0);
      expect(closed).toEqual(["Badge ended"]);
      expect(sent).toHaveLength(1);
      expect(published).toEqual([]);
      expect(escaping.escaped).toEqual([]);
    } finally {
      escaping.stop();
      setClientDiagnosticSink(undefined);
      panel.remove();
      page.close();
    }
  });

  it("binds a Router query and action declared through a namespace import, and an overlay of their module gets the Router stand-ins (BUGS #1582)", async () => {
    // The server functions live in another module: a namespace import of the Router beside a
    // "use server" function refuses on the server (KST_IMPORT_EXPORT_FORM_UNSUPPORTED `use-named`).
    const GATE = `import { GET } from "@solidjs/web/server-functions";
    export const guardGate = GET(async (): Promise<string> => { "use server"; return "gate"; });
    export async function save(title: string): Promise<string> { "use server"; return title; }`;
    const GUARD = `import * as Router from "@solidjs/router";
    import { guardGate, save } from "./gate";
    export const spare = Router.query(guardGate, "guard-spare");
    export const add = Router.action(save, "guard-add");
    export function Guard() {
      return <aside title={String(add.url)}>{spare.key}</aside>;
    }`;
    const MAIN = `import { spare, add } from "./guard";
    export default function App() { return <main><p title={String(add.url)}>{spare.key}</p></main>; }`;
    const files = [
      { path: "app/main.tsx", source: MAIN },
      { path: "app/gate.ts", source: GATE },
    ];
    const saved = await serverProgramOf([...files, { path: "app/guard.tsx", source: GUARD }], 0);
    // Each row names the namespace's slot; the host binds its member.
    const unit = saved.units.get("app/guard.tsx")!.unit;
    expect(unit.queries.map((row) => [row.routerKey, row.constructorSlot])).toEqual([
      ["guard-spare", "app/guard.tsx#Router"],
    ]);
    expect(unit.actions.map((row) => row.constructorSlot)).toEqual(["app/guard.tsx#Router"]);
    const correlated: unknown[] = [];
    const managed = () => Promise.resolve("managed");
    routerMade.length = 0;
    const page = await previewOf(
      await serverProgramOf(
        [...files, { path: "app/guard.tsx", source: GUARD.replace("<aside", '<aside id="next"') }],
        1,
      ),
      saved,
      {
        ...noPorts,
        bindServerOperation: () => () => Promise.resolve("plain"),
        bindManagedRouterAction: () => managed,
        bindNativeRouterQuery: (plan) => (query: unknown) => {
          correlated.push([
            (plan as { routerKey: string }).routerKey,
            (query as { key: string }).key,
          ]);
          return () => Promise.resolve("read");
        },
      },
    );
    const { panel, closed, request } = overlayOf("app/guard.tsx");
    try {
      // The page's instance calls the installed Router through the namespace: the query is
      // correlated, and the action receives its managed binding as its source.
      const shown = page.root.querySelector("p")!;
      expect([shown.textContent, shown.title]).toEqual(["guard-spare", "action:guard-add"]);
      expect(routerMade.map((row) => [row.kind, row.name])).toEqual([
        ["query", "guard-spare"],
        ["action", "guard-add"],
      ]);
      expect(routerMade[1]!.source).toBe(managed);
      expect(correlated).toEqual([["guard-spare", "guard-spare"]]);
      expect(previewInterpretedSuccessor(page.store._$clientStore!, page.message)).toBe(true);
      solid.flush();
      // The overlay's code reaches the Router through the namespace too: its stand-ins answer.
      routerMade.length = 0;
      expect(mountPreviewOverlay(page.store, request("Guard"))).toBeTypeOf("function");
      solid.flush();
      const aside = panel.querySelector("aside")!;
      expect([aside.id, aside.textContent, aside.title]).toEqual([
        "next",
        "preview-overlay:guard-spare",
        "https://action/preview-overlay/guard-add",
      ]);
      expect(routerMade).toEqual([]);
      expect(closed).toEqual([]);
    } finally {
      panel.remove();
      page.close();
    }
  });

  it("binds a newly imported linked library by its exact root namespace, as a release does", async () => {
    // The link re-exports both roots with `export *`: that aggregate drops `Badge`, which
    // both roots export. Only each root's own namespace binds it.
    const roots = {
      "ui-alt": Object.freeze({ Badge: () => "alt-badge" }),
      "ui-kit": Object.freeze({ Badge: () => "kit-badge" }),
    };
    const ids = { "ui-alt": ALT, "ui-kit": KIT };
    const page = await previewOf(
      await programOf(
        SOURCE.replace('title="saved"', 'title="preview"')
          .replace("<main>", "<main><Kit /><Badge />")
          .replace(
            'import { createSignal } from "solid-js";',
            'import { createSignal } from "solid-js"; import { Badge as Kit } from "ui-kit"; import { Badge } from "ui-alt";',
          ),
        0,
        kitIds,
      ),
    );
    image.current = {
      installation: page.store,
      libraryId: LIBRARY,
      library: native,
      ecosystem: {
        libraryIds: ids,
        namespace: Object.freeze({
          __karstEcosystemLibraryIdsV1: ids,
          __karstEcosystemLibraryNamespacesV1: roots,
        }),
      },
    };
    try {
      expect(previewInterpretedSuccessor(page.store._$clientStore!, page.message)).toBe(true);
      solid.flush();
      expect(page.root.querySelector("p")!.title).toBe("preview");
      expect(page.root.textContent).toContain("kit-badgealt-badge");
    } finally {
      image.current = undefined;
      page.close();
    }
  });
});
