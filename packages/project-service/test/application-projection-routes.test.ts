/**
 * Helm's projection routes through the browser gateway, over a
 * real source target host and coordinator on an in-memory project whose batches the project's real
 * filler plans and executes, as `application-write.test.ts` builds it. The writer holds are the
 * real holds over recording ports; the runtime's ports and a folder-mode save racing a repair are
 * proven on the real runtime (`helm-application-conversations-runtime.test.ts`).
 */
import { createAuthoringGateway } from "./helpers/author-gateway.js";
import { describe, expect, test, vi } from "vitest";
import {
  authoredSiteRoster,
  formatAuthoredSiteHandle,
  type AuthoredSiteAddress,
} from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  APPLICATION_PROJECTION_PATHS_V1,
  APPLICATION_PROJECTION_REQUEST_MAX_BYTES_V1,
  parseApplicationProjectionReplyV1,
  type ApplicationProjectionGraphReplyV1,
  type ApplicationProjectionPathV1,
  type ApplicationProjectionReadReplyV1,
  type ApplicationProjectionWriteReplyV1,
} from "@karst/helm/projection-protocol";
import {
  APP_STYLESHEET_PATHS_V1,
  isAppStylesheetPathV1,
  parseAppStylesheetReplyV1,
  type AppStylesheetPathV1,
  type AppStylesheetReplyV1,
} from "@karst/helm/app-stylesheet-protocol";
import type { ApplicationOverviewV1 } from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import { SOURCE_EDIT_ADAPTER_V2 } from "@karst/authoring-surface/source-format-adapters";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";
import { createPatchSourceObservationToolsV1 } from "@karst/authoring-surface/patch-source-observation";
import type { AcceptedSourceSnapshotV1 } from "@karst/authoring/project-authoring-wire";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform/project-correspondence";
import { ownRetainedApplicationBatchV1 } from "../src/application-write.js";
import {
  handleApplicationProjectionRoute,
  type ApplicationProjectionPortV1,
} from "../src/application-projection-routes.js";
import {
  createApplicationProjectionPortV1,
  helmProjectionInvocationIdV1,
  HELM_PROJECTION_ATTACHMENT_KEY,
} from "../src/application-projection-port.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createConversationWriterHolds } from "../src/conversation-writer-holds.js";
import { confirmHelmOperationV1 } from "../src/project-patch-control.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";

import { createAuthoringEvents } from "../src/authoring-events.js";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import {
  sourceTargetAttachmentIdV1,
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import {
  FIXTURE_CATALOG_RECORDS,
  instanceMarker,
  readFixtureCatalogRecords,
} from "./catalog-record-fixture.js";
import { invocationLogV1 } from "./helpers/invocation-log.js";

type Sources = readonly { readonly path: string; readonly source: string }[];
const target = { kind: "project" } as const;
const head = {
  sessionId: "projection-routes",
  walEpoch: "epoch",
  seq: 0,
  projectId: `npr2_b3:${"c".repeat(32)}`,
} as const;

// Billing has a record and a child; `Bad` is an invalid slug and `lib/badge.tsx` tags two areas in one module.
const APP: Sources = [
  {
    path: "src/app.tsx",
    source:
      'import { Customers } from "./customers";\nexport default function App() { return <Customers />; }\n',
  },
  {
    path: "src/billing/invoice.tsx",
    source:
      "/** @area billing */\nexport function Invoice() { return <p>{total()}</p>; }\nexport function total() { return 1; }\n",
  },
  {
    path: "src/customers.tsx",
    source:
      'import { Invoice } from "./billing/invoice";\nexport function Customers() { return <Invoice />; }\n',
  },
  { path: "src/reports.ts", source: "/** @area Bad */\nexport const report = 1;\n" },
  {
    path: "src/areas/billing.ts",
    source:
      '/** @area-record {"slug":"billing","name":"Billing"} */\n\nexport const billingArea = true;\n',
  },
  {
    path: "src/areas/ledger.ts",
    source:
      '/** @area-record {"slug":"ledger","parent":"billing"} */\n\nexport const ledgerArea = true;\n',
  },
];

// Stylesheets are not modules.
const normOf = (sources: Sources) =>
  normalizeProjectSourcesForDerive(
    sources.filter((file) => !file.path.endsWith(".css")),
    {
      catalogRecords: FIXTURE_CATALOG_RECORDS,
      authorImportableMembership: acceptedSourceAuthorImportableMembership(),
      nodeBuiltinImports: "admitted",
    },
  );

/**
 * One project, its real host behind the gateway's projection routes, and the writer holds the
 * port uses, recorded.
 */
async function harness(initial: Sources = APP) {
  let files = initial;
  let norm = await normOf(files);
  let seq = 0;
  const basis = (): SourceTargetBasisV1 => ({
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${seq.toString(16).padStart(32, "a")}`,
        acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
      },
      head: { ...head, seq },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  });
  const snapshotOf = () => (basis() as Extract<SourceTargetBasisV1, { kind: "project" }>).snapshot;
  const loaded = () => ({
    kind: "loaded",
    value: {
      ...snapshotOf().accepted,
      head: { ...head, seq },
      derivationAuthority: { derivationContextId: snapshotOf().derivationContextId },
      admissionConfiguration: {
        defaultExecutor: { client: "esm", server: "esm" },
        interpreterProfile: "relaxed",
      },
    },
    material: {
      source: {
        files: files.map((file) => ({
          path: file.path,
          bytes: new TextEncoder().encode(file.source),
        })),
      },
    },
  });
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords(),
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    entryModule: "src/app.tsx",
    currentSnapshot: snapshotOf,
    normalize: normOf,
    acceptedNormProject: async () => ({ kind: "available", project: norm }),
    history: {
      readCatalogRecords: readFixtureCatalogRecords,
      readHistoryPage: () => Promise.reject(new Error("no accepted history")),
      loadAcceptedRevision: async () => loaded() as never,
    },
  });
  // `reasons`: the admission policy asks a person while set. `lost`: the next save writes, then its outcome is lost.
  // `unsent`: the next save fails before it writes, so its outcome is unknown and nothing landed.
  const faults: {
    misfit?: true;
    lost?: true;
    unsent?: true;
    refused?: readonly GateDiagnostic[];
    reasons?: { readonly assessmentId: `aa2_b3:${string}`; readonly reasons: readonly [string] };
  } = {};
  const events: string[] = [];
  const log = invocationLogV1();
  const save = vi.fn<SourceTargetAdapterV1["save"]>(async (plan, options) => {
    events.push("save");
    if (faults.refused !== undefined) {
      const diagnostics = faults.refused;
      delete faults.refused;
      return { kind: "refused", diagnostics };
    }
    if (faults.misfit === true) {
      delete faults.misfit;
      return {
        kind: "confirmation-required",
        confirmation: {
          operationId: `ati1_b3:${"0".repeat(32)}`,
          assessmentId: `aa1_b3:${"0".repeat(32)}`,
          reasons: [],
          misfits: [
            {
              id: "enum/notes/kind/old",
              kind: "enum",
              entity: "notes",
              field: "kind",
              value: "old",
              rows: 1,
              options: [{ action: "map-value", to: "new", rows: 1 }],
            },
          ],
        },
      } as never;
    }
    if (faults.unsent === true) {
      delete faults.unsent;
      throw new Error("save not sent");
    }
    files = (plan as { files: Sources }).files;
    norm = await normOf(files);
    seq += 1;
    log.record(options, basis());
    if (faults.lost === true) {
      delete faults.lost;
      throw new Error("save outcome lost");
    }
    return { kind: "saved", basis: basis() };
  });
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => ({
      entryModule: target.kind === "project" ? "src/app.tsx" : null,
      target,
      basis: basis(),
      files,
      context: files,
      roster: authoredSiteRoster({
        revision: 1,
        head: { ...head, seq },
        rows: deriveAuthenticatedAuthoredSiteRows(norm),
      }),
      comments: norm.files.flatMap((file) =>
        file.sourceComments === undefined ? [] : [file.sourceComments],
      ),
      norm,
    }),
    allowsWrite: () => true,
    // A source edit saves the candidate's files.
    prepare: async (candidate) => ({ kind: "prepared", plan: { files: candidate.files } as never }),
    save,
    ...log.lookups,
    heads: async () => null,
    ended: async () => null,
    confirmationPlan: (plan) => plan,
    confirmationForPlan: () => faults.reasons ?? null,
    prepareBatch: async (batch, observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const set = await filler.applyBatch(
        {
          kind: "project",
          snapshot: observed.basis.snapshot,
          batch: ownRetainedApplicationBatchV1(JSON.parse(JSON.stringify(batch))),
        },
        norm,
      );
      if (set.kind !== "applied")
        return set.kind === "unchanged"
          ? set
          : {
              kind: "refused",
              diagnostics: set.diagnostics,
              ...(set.entries === undefined ? {} : { entries: set.entries }),
            };
      return {
        kind: "prepared",
        plan: { files: set.files } as never,
        modules: set.modules,
        entries: set.entries,
      };
    },
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const real = createSourceTargetToolHostV1({ owner: () => ({ adapter, coordinator }) });
  const mutate = vi.fn(real.mutate);
  const host = { ...real, mutate };
  let terminals = 0;
  const holds = createConversationWriterHolds({
    enter: async () => undefined,
    leave: async () => undefined,
    terminalCount: () => terminals,
    drained: async () => undefined,
  });
  const writer = {
    beginUnlessOthersHold: vi.fn(async (key: string) => {
      events.push(`begin ${key}`);
      return holds.beginUnlessOthersHold(key);
    }),
    end: vi.fn(async (key: string) => {
      events.push(`end ${key}`);
      await holds.end(key);
    }),
  };
  const port = createApplicationProjectionPortV1({
    host,
    writer,
    templates: () => filler,
    source: {} as never,
  });
  const post = gatewayOf(port);
  return {
    post,
    events,
    faults,
    save,
    mutate,
    writer,
    holds,
    coordinator,
    basis,
    close: () => filler.close(),
    setTerminals: (count: number) => {
      terminals = count;
    },
    source: (path: string) => files.find((file) => file.path === path)?.source,
  };
}

const origin = "http://127.0.0.1:3000";
const clientId = `pbc1_${"a".repeat(32)}` as const;
const bytes = (value: string) => new TextEncoder().encode(value);
const shell = new ProjectShellAssets({
  javascript: bytes("shell js"),
  stylesheet: bytes("shell css"),
  uiStylesheet: bytes("panel css"),
  graphJavascript: bytes("export class Graph {}"),
  highlighterJavascript: bytes("highlight js"),
  sansFontLatin: new Uint8Array([1]),
  sansFontLatinExt: new Uint8Array([2]),
  programRuntimeJavascript: bytes("program runtime js"),
});

/** A gateway whose one client is issued; `post` sends a page's POST to a projection route. */
function gatewayOf(port: ApplicationProjectionPortV1 | undefined) {
  const gateway = createAuthoringGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: `${origin}/`,
    shell,
    mintClientId: () => clientId,
    projection: () => port,
  });
  const ready = gateway.handle(
    new Request(`${origin}/`, {
      headers: { host: "127.0.0.1:3000", [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
    }),
  );
  return async (
    path: ApplicationProjectionPathV1 | AppStylesheetPathV1,
    value: unknown,
    headers: Record<string, string> = {},
    withOrigin = true,
  ) => {
    await ready;
    const response = await gateway.handle(
      new Request(`${origin}${path}`, {
        method: "POST",
        body: JSON.stringify(value),
        headers: {
          host: "127.0.0.1:3000",
          ...(withOrigin ? { origin } : {}),
          [PROJECT_BROWSER_CLIENT_HEADER]: clientId,
          "content-type": "application/json",
          ...headers,
        },
      }),
    );
    const text = await response.text();
    let body: unknown = text;
    try {
      body = isAppStylesheetPathV1(path)
        ? parseAppStylesheetReplyV1(path, JSON.parse(text))
        : parseApplicationProjectionReplyV1(path, JSON.parse(text));
    } catch {
      /* A plain-text refusal. */
    }
    return { status: response.status, body: body as any };
  };
}

const {
  read,
  graph,
  write,
  rebase,
  element: elementPath,
  catalog: catalogPath,
  check: checkPath,
  sourceList,
  sourceRead,
  sourceAssets,
  sourceAsset,
} = APPLICATION_PROJECTION_PATHS_V1;
const { read: stylesheetPath, write: stylesheetWrite } = APP_STYLESHEET_PATHS_V1;

const siteBasis = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    },
    head,
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  },
} as const;
const site = (siteId: string) =>
  ({
    rosterId: `b3:${"1".repeat(32)}`,
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/app.tsx", localName: "App" },
      },
      siteId,
    },
  }) as const;

describe("projection routes", () => {
  test("answer 404 without a port, and guard origin, client and shape before the port", async () => {
    expect((await gatewayOf(undefined)(graph, {})).status).toBe(404);
    const calls: string[] = [];
    const unreached = async () => {
      calls.push("port");
      throw new Error("unreached");
    };
    const post = gatewayOf({
      read: unreached,
      graph: unreached,
      write: unreached,
      rebase: unreached,
      element: unreached,
      catalog: unreached,
      check: unreached,
      stylesheet: unreached,
      writeStylesheet: unreached,
      source: unreached,
      assets: unreached,
      asset: unreached,
    });
    for (const path of [
      read,
      graph,
      write,
      rebase,
      elementPath,
      catalogPath,
      checkPath,
      stylesheetPath,
      stylesheetWrite,
      sourceList,
      sourceRead,
      sourceAssets,
      sourceAsset,
    ]) {
      expect(await post(path, {}, { origin: "http://evil.test" })).toEqual({
        status: 403,
        body: "project-origin-refused",
      });
      expect(await post(path, {}, {}, false)).toEqual({
        status: 403,
        body: "project-origin-refused",
      });
      expect(
        await post(path, {}, { [PROJECT_BROWSER_CLIENT_HEADER]: `pbc1_${"b".repeat(32)}` }),
      ).toEqual({ status: 403, body: "project-client-refused" });
      expect((await post(path, {}, { "content-type": "text/plain" })).status).toBe(415);
    }
    for (const [path, body] of [
      [read, {}],
      [read, { request: { node: "not a node" } }],
      [graph, { extra: 1 }],
      [write, {}],
      [write, { requestId: "r", basis: {}, operations: [] }],
      [write, { requestId: "", basis: {}, operations: [{ kind: "member.tag" }] }],
      [
        write,
        {
          requestId: "r",
          basis: { kind: "project" },
          operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
        },
      ],
      [elementPath, {}],
      [catalogPath, {}],
      [checkPath, {}],
      [stylesheetPath, { path: "src/app.css" }],
      [stylesheetWrite, {}],
      [stylesheetWrite, { requestId: "r", basis: siteBasis, path: "src/app.css", text: "" }],
      [
        stylesheetWrite,
        { requestId: "r", basis: siteBasis, path: "src/app.css", text: "", title: "" },
      ],
      [
        stylesheetWrite,
        { requestId: "r", basis: { kind: "project" }, path: "src/app.css", text: "", title: "t" },
      ],
      [checkPath, { basis: {}, operation: {}, requestId: "r" }],
      [checkPath, { basis: { kind: "project" }, operation: { kind: "member.tag" } }],
      [rebase, {}],
      [rebase, { to: siteBasis, addresses: [] }],
      [rebase, { to: siteBasis, addresses: Array.from({ length: 65 }, () => site("s0")) }],
      [rebase, { to: { kind: "project" }, addresses: [site("s0")] }],
      [rebase, { to: siteBasis, addresses: [{ rosterId: "b3:x", ref: site("s0").ref }] }],
      [
        rebase,
        {
          to: siteBasis,
          addresses: [site("s0"), { ...site("s1"), rosterId: `b3:${"2".repeat(32)}` }],
        },
      ],
      [sourceList, { match: "app" }],
      [sourceList, []],
      [sourceRead, {}],
      [sourceRead, { path: "src/app.tsx", selections: [] }],
      [sourceAssets, { path: "public/a.png" }],
      [sourceAsset, {}],
      [sourceAsset, { path: 1 }],
    ] as const) {
      const response = await post(path, body);
      expect(response, JSON.stringify(body)).toMatchObject({
        status: 400,
        body: { outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] },
      });
    }
    // A source request's shape refusal names the projection route, not `application_read`.
    expect(await post(sourceRead, { path: "src/app.tsx", match: "a" })).toMatchObject({
      status: 400,
      body: {
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { component: "helm-projection", reason: "request-shape" } },
          },
        ],
      },
    });
    expect(calls).toEqual([]);
  });

  test("only a source route answers the source tools' request refusals 400", async () => {
    const request = {
      code: "KST_PATCH_REQUEST_INVALID",
      fault: "user",
      message: "patch observation request is malformed",
      repair: { id: "fix-patch-request", params: { reason: "request-shape" } },
    } as const;
    const refused = (diagnostics: readonly (typeof request)[]) => async () =>
      ({ revision: 1, outcome: "refused", diagnostics }) as never;
    const unused = async () => {
      throw new Error("unused");
    };
    const port = (diagnostics: readonly (typeof request)[]) =>
      gatewayOf({
        read: refused(diagnostics),
        graph: unused,
        write: refused(diagnostics),
        rebase: unused,
        element: unused,
        catalog: unused,
        check: unused,
        stylesheet: unused,
        writeStylesheet: unused,
        source: refused(diagnostics),
        assets: unused,
        asset: unused,
      });
    const coded = port([request]);
    expect(await coded(sourceList, {})).toMatchObject({
      status: 400,
      body: { diagnostics: [request] },
    });
    expect(await coded(read, { request: {} })).toMatchObject({
      status: 409,
      body: { diagnostics: [request] },
    });
    expect(
      await coded(write, {
        requestId: "r",
        basis: siteBasis,
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      }),
    ).toMatchObject({ status: 409 });
    // A refusal without diagnostics is no request refusal.
    expect((await port([])(sourceList, {})).status).toBe(500);
  });

  test("the asset routes list the accepted head's assets in path order and answer one asset's bytes", async () => {
    const writer = { beginUnlessOthersHold: async () => true, end: async () => undefined };
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>");
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);
    const ref = (path: string, mimeType: string, bytes: Uint8Array) => ({
      path,
      contentId: `pa1_b3:${path.length.toString(16).padStart(64, "0")}` as const,
      byteLength: bytes.byteLength,
      mimeType: mimeType as never,
    });
    let head: { assetRefs: ReturnType<typeof ref>[]; bytes: Uint8Array[] } | null = {
      assetRefs: [
        ref("src/logo.png", "image/png", png),
        ref("public/icon.svg", "image/svg+xml", svg),
      ],
      bytes: [png, svg],
    };
    const port = createApplicationProjectionPortV1({
      host: {} as never,
      writer,
      source: {} as never,
      acceptedAssets: async () =>
        head === null
          ? null
          : {
              assetRefs: head.assetRefs,
              assets: { assets: head.bytes.map((bytes) => ({ bytes })) },
            },
    });
    const route = (path: typeof sourceAssets | typeof sourceAsset, body: unknown) =>
      handleApplicationProjectionRoute(bytes(JSON.stringify(body)), path, port);

    const listed = await route(sourceAssets, {});
    expect(listed.status).toBe(200);
    expect(parseApplicationProjectionReplyV1(sourceAssets, await listed.json())).toEqual({
      revision: 1,
      outcome: "assets",
      assets: [
        {
          path: "public/icon.svg",
          byteLength: svg.byteLength,
          mimeType: "image/svg+xml",
          contentId: head.assetRefs[1]!.contentId,
        },
        {
          path: "src/logo.png",
          byteLength: 4,
          mimeType: "image/png",
          contentId: head.assetRefs[0]!.contentId,
        },
      ],
    });

    const image = await route(sourceAsset, { path: "src/logo.png" });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png);
    const text = await route(sourceAsset, { path: "public/icon.svg" });
    expect(text.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");

    // The author gateway passes the bytes through unchanged.
    expect(await gatewayOf(port)(sourceAsset, { path: "public/icon.svg" })).toEqual({
      status: 200,
      body: new TextDecoder().decode(svg),
    });

    // A path that is no asset refuses as a source read of a missing file does.
    const missing = await route(sourceAsset, { path: "public/gone.png" });
    expect(missing.status).toBe(409);
    expect(await missing.json()).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_PATH_CONFLICT",
          repair: { params: { path: "public/gone.png", reason: "missing-source" } },
        },
      ],
    });

    // No accepted head is a system fault.
    head = null;
    expect((await route(sourceAssets, {})).status).toBe(500);
  });

  test("a rebase answers each address at its basis; a host without accepted history is a system fault", async () => {
    const writer = { beginUnlessOthersHold: async () => true, end: async () => undefined };
    const loaded = {
      kind: "loaded",
      value: { authoredSites: { rosterId: `b3:${"3".repeat(32)}` } },
    };
    const sites = {
      history: {
        loadAcceptedRevision: async () => loaded,
        loadAuthoredSiteRoster: async () => loaded,
      } as never,
      rebase: async ({ refs }: { readonly refs: readonly unknown[] }) =>
        ({
          kind: "paired",
          correspondence: {
            authoredSites: [
              { kind: "preserve", previous: refs[0], next: refs[0] },
              { kind: "remove", previous: refs[1] },
            ],
          },
        }) as never,
    };
    const post = gatewayOf(
      createApplicationProjectionPortV1({ host: {} as never, writer, sites, source: {} as never }),
    );
    expect(await post(rebase, { to: siteBasis, addresses: [site("s0"), site("s1")] })).toEqual({
      status: 200,
      body: {
        revision: 1,
        outcome: "rebased",
        basis: siteBasis,
        sites: [
          {
            address: site("s0"),
            outcome: "preserve",
            next: { ...site("s0"), rosterId: `b3:${"3".repeat(32)}` },
          },
          { address: site("s1"), outcome: "remove" },
        ],
      },
    });
    // Addresses of two revisions name no one `from`.
    expect(
      await post(rebase, {
        to: siteBasis,
        addresses: [site("s0"), { ...site("s1"), rosterId: `b3:${"2".repeat(32)}` }],
      }),
    ).toMatchObject({
      status: 400,
      body: {
        diagnostics: [
          {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { reason: "request-shape", field: "addresses[1].rosterId" } },
          },
        ],
      },
    });
    expect(
      await gatewayOf(
        createApplicationProjectionPortV1({ host: {} as never, writer, source: {} as never }),
      )(rebase, {
        to: siteBasis,
        addresses: [site("s0")],
      }),
    ).toMatchObject({
      status: 500,
      body: { outcome: "refused", diagnostics: [{ code: "KST_INTERNAL_FAULT", fault: "system" }] },
    });
  });

  test("read and graph serve the accepted head; the graph carries area fields and every area diagnostic", async () => {
    const h = await harness();
    try {
      const overview = await h.post(read, { request: {} });
      expect(overview).toMatchObject({
        status: 200,
        body: { outcome: "read", basis: h.basis(), result: { outcome: "overview" } },
      });
      const served = (overview.body as ApplicationProjectionReadReplyV1)
        .result as ApplicationOverviewV1;
      expect(
        await h.post(read, { request: { node: "decl:billing/invoice#Invoice" } }),
      ).toMatchObject({
        status: 200,
        body: {
          result: {
            outcome: "read",
            node: { id: "decl:billing/invoice#Invoice", area: "billing" },
          },
        },
      });
      // A node the projection lacks is the read's own refusal.
      expect(await h.post(read, { request: { node: "decl:app#Nobody" } })).toMatchObject({
        status: 409,
        body: { outcome: "refused", diagnostics: [{ code: "KST_SOURCE_TARGET_NOT_FOUND" }] },
      });

      const response = await h.post(graph, {});
      expect(response.status).toBe(200);
      const body = response.body as ApplicationProjectionGraphReplyV1;
      expect(body.basis).toEqual(h.basis());
      expect(body.areaDiagnostics).toEqual(served.areaDiagnostics);
      expect(body.areaDiagnostics.map((diagnostic) => diagnostic.reason)).toContain("invalid-slug");
      expect(body.graph.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "area:ledger", kind: "area" }),
          expect.objectContaining({
            id: "decl:billing/invoice#total",
            area: "billing",
            areaInferred: expect.objectContaining({ rule: "co-location" }),
          }),
        ]),
      );
      expect(body.graph.edges).toContainEqual({
        kind: "contains",
        from: "area:billing",
        to: "area:ledger",
      });
      expect(body.graph.modules).toMatchObject({
        customers: "src/customers.tsx",
        "billing/invoice": "src/billing/invoice.tsx",
      });
      expect(h.mutate).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  test("a member.tag saves one revision inside the writer hold; a retried requestId returns the stored result", async () => {
    const h = await harness();
    try {
      const request = {
        requestId: "accept-customers",
        basis: h.basis(),
        operations: [{ kind: "member.tag", node: "decl:customers#Customers", area: "billing" }],
      };
      const saved = await h.post(write, request);
      expect(saved).toMatchObject({
        status: 200,
        body: {
          outcome: "saved",
          application: {
            entries: [{ index: 0, outcome: "changed", area: "billing", rule: "tag" }],
          },
        },
      });
      expect((saved.body as ApplicationProjectionWriteReplyV1).basis).toEqual(h.basis());
      expect(h.source("src/customers.tsx")).toContain(
        "/** @area billing */\nexport function Customers()",
      );
      expect(h.events).toEqual([
        `begin ${HELM_PROJECTION_ATTACHMENT_KEY}`,
        "save",
        `end ${HELM_PROJECTION_ATTACHMENT_KEY}`,
      ]);
      expect(h.mutate.mock.calls[0]![1]).toMatchObject({
        operation: "application-write",
        context: {
          invocationId: helmProjectionInvocationIdV1("accept-customers"),
          attachment: { key: HELM_PROJECTION_ATTACHMENT_KEY },
        },
      });

      // The save carries the attachment hashed, as the adapter compares it to record a Studio edit.
      expect(h.save.mock.calls[0]![1]?.invocation?.attachment).toBe(
        sourceTargetAttachmentIdV1(HELM_PROJECTION_ATTACHMENT_KEY),
      );

      // The page retries after a lost reply: the same reply, and nothing is saved again.
      expect(await h.post(write, request)).toEqual(saved);
      expect(h.save).toHaveBeenCalledTimes(1);

      // A second repair against the saved basis saves on the same, still clean, attachment.
      expect(
        await h.post(write, {
          requestId: "move-customers",
          basis: h.basis(),
          operations: [{ kind: "member.move", node: "decl:customers#Customers", area: "ledger" }],
        }),
      ).toMatchObject({
        status: 200,
        body: {
          outcome: "saved",
          application: { entries: [{ outcome: "changed", area: "ledger" }] },
        },
      });
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("another kind refuses KST_SOURCE_REQUEST_INVALID naming it; a stale basis returns KST_SOURCE_TARGET_STALE with the current basis; neither saves", async () => {
    const h = await harness();
    try {
      expect(
        await h.post(write, {
          requestId: "delete",
          basis: h.basis(),
          operations: [
            { kind: "member.tag", node: "decl:app#App", area: "billing" },
            { kind: "area.delete", area: "billing" },
          ],
        }),
      ).toMatchObject({
        status: 400,
        body: {
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              message: expect.stringContaining("area.delete"),
              repair: {
                params: { reason: "request-shape", field: "operations[1].kind", index: 1 },
              },
            },
          ],
        },
      });
      expect(
        await h.post(write, {
          requestId: "remove",
          basis: h.basis(),
          operations: [{ kind: "jsx.remove", target: "an-address" }],
        }),
      ).toMatchObject({
        status: 400,
        body: {
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              repair: { params: { field: "operations[0].kind", index: 0 } },
            },
          ],
        },
      });
      expect(h.mutate).not.toHaveBeenCalled();

      const stale = h.basis();
      await h.post(write, {
        requestId: "first",
        basis: stale,
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      });
      const refused = await h.post(write, {
        requestId: "second",
        basis: stale,
        operations: [{ kind: "area.update", area: "ledger", name: "Ledger" }],
      });
      expect(refused).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          basis: h.basis(),
          diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
        },
      });
      expect(h.save).toHaveBeenCalledTimes(1);
    } finally {
      await h.close();
    }
  });

  test("writes hold the writer one at a time; a refused hold saves nothing; refusals keep their diagnostics", async () => {
    const h = await harness();
    try {
      const [tag, rename] = await Promise.all([
        h.post(write, {
          requestId: "a",
          basis: h.basis(),
          operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
        }),
        h.post(write, {
          requestId: "b",
          basis: h.basis(),
          operations: [{ kind: "area.update", area: "ledger", name: "Ledger" }],
        }),
      ]);
      // Both read the same basis: the second, run after the first saved, is stale.
      expect([tag.status, rename.status]).toEqual([200, 409]);
      const key = HELM_PROJECTION_ATTACHMENT_KEY;
      expect(h.events).toEqual([
        `begin ${key}`,
        "save",
        `end ${key}`,
        `begin ${key}`,
        `end ${key}`,
      ]);

      h.writer.beginUnlessOthersHold.mockRejectedValueOnce(
        Object.assign(new Error("project agent attachment refused (held)"), {
          code: "KST_AGENT_ATTACHMENT_REFUSED",
          fault: "user",
          repair: { id: "release-or-wait-for-agent-attachment", params: { reason: "held" } },
        }),
      );
      const operations = [{ kind: "area.update", area: "ledger", name: "Ledger" }];
      expect(
        await h.post(write, { requestId: "held", basis: h.basis(), operations }),
      ).toMatchObject({
        status: 409,
        body: { diagnostics: [{ code: "KST_AGENT_ATTACHMENT_REFUSED" }] },
      });
      expect(h.mutate).toHaveBeenCalledTimes(2);

      // A refusal keeps its gate diagnostic's location and params. A write's refusal is definite and
      // resending it answers the same, so one of only system faults is a 409 too.
      const located = {
        code: "KST_STORAGE_QUOTA_EXCEEDED",
        fault: "user",
        message: "KST_STORAGE_QUOTA_EXCEEDED: area name refused",
        file: "src/areas/ledger.ts",
        line: 1,
        col: 1,
        params: { cause: "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED" },
        repair: { id: "fix-source-request" },
      } as const;
      h.faults.refused = [located];
      expect(
        await h.post(write, { requestId: "located", basis: h.basis(), operations }),
      ).toMatchObject({ status: 409, body: { outcome: "refused", diagnostics: [located] } });
      h.faults.refused = [
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          message: "KST_MALFORMED_WIRE_INPUT: save failed",
          file: "src/areas/ledger.ts",
        },
      ];
      expect(
        await h.post(write, { requestId: "system", basis: h.basis(), operations }),
      ).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          diagnostics: [
            { code: "KST_INTERNAL_FAULT", fault: "system", file: "src/areas/ledger.ts" },
          ],
        },
      });
    } finally {
      await h.close();
    }
  });
});

describe("projection writes of the visual editor", () => {
  // A CRM page with a panel to edit.
  const CRM: Sources = [
    {
      path: "src/app.tsx",
      source:
        'import { Panel } from "./panel";\nexport default function App() { return <main><h1>CRM</h1><Panel /></main>; }\n',
    },
    {
      path: "src/panel.tsx",
      source:
        'export function Panel() {\n  return <section><h2>Title</h2><p class="lead">Body</p></section>;\n}\n',
    },
  ];
  type Site = { readonly address: AuthoredSiteAddress; readonly head: { readonly tag?: string } };
  /** The handle of the panel's `tag` element, from a projection read at the current head; the route serves address objects. */
  const element = async (h: Awaited<ReturnType<typeof harness>>, tag: string) => {
    const served = await h.post(read, { request: { node: "decl:panel#Panel", elements: true } });
    return formatAuthoredSiteHandle(
      (
        (served.body as ApplicationProjectionReadReplyV1).result as unknown as {
          elements: readonly Site[];
        }
      ).elements.find((site) => site.head.tag === tag)!.address,
    );
  };
  let requests = 0;
  const saveOf = async (h: Awaited<ReturnType<typeof harness>>, operations: readonly object[]) => {
    const saved = await h.post(write, {
      requestId: `edit-${String(++requests)}`,
      basis: h.basis(),
      operations,
    });
    expect(saved, JSON.stringify(saved.body)).toMatchObject({
      status: 200,
      body: { outcome: "saved" },
    });
    return (saved.body as ApplicationProjectionWriteReplyV1).application;
  };

  test("each element kind saves one revision through the route; the catalog and recipe kinds reach application_write as sent", async () => {
    const h = await harness(CRM);
    try {
      await saveOf(h, [
        {
          kind: "jsx.property.set",
          target: await element(h, "p"),
          name: "title",
          valueExpression: '"lead"',
        },
      ]);
      await saveOf(h, [
        { kind: "jsx.property.remove", target: await element(h, "p"), name: "class" },
      ]);
      await saveOf(h, [
        {
          kind: "jsx.content.set",
          target: await element(h, "h2"),
          content: { kind: "text", text: "Clients" },
        },
      ]);
      expect(h.source("src/panel.tsx")!.replace(/\s+/gu, "")).toContain(
        '<section><h2>Clients</h2><ptitle="lead">Body</p></section>',
      );
      expect(h.save).toHaveBeenCalledTimes(3);

      // The route admits each catalog and recipe kind and hands it to application_write unchanged;
      // their execution is application-write.test.ts's. The host answers with the last real save.
      const saved = await h.mutate.mock.results.at(-1)!.value;
      for (const operations of [
        [
          {
            kind: "assembly.create",
            blueprint: "CRUD",
            area: "crm",
            params: {
              collection: "clients",
              fields: [{ name: "name", type: "text", required: true }],
              titleField: "name",
            },
          },
        ],
        [
          {
            kind: "assembly.update",
            id: "a:clients",
            changes: { params: { withRecordPage: true } },
          },
        ],
        [
          { kind: "recipe.expand", recipe: "TaskArea", params: {} },
          {
            kind: "instance.create",
            template: { library: "RecordList" },
            area: "tasks",
            placement: { kind: "new-module", path: "src/tasks/open.tsx" },
            fills: { collection: { ref: 0, key: "tasks" } },
          },
        ],
        [
          {
            kind: "instance.update",
            id: "i:list",
            changes: { fills: { sortDescending: { kind: "literal", value: true } } },
          },
        ],
      ]) {
        h.mutate.mockResolvedValueOnce(saved);
        await saveOf(h, operations);
        expect(h.mutate.mock.lastCall![1]).toMatchObject({
          operation: "application-write",
          applicationWrite: { operations },
        });
      }
      expect(h.save).toHaveBeenCalledTimes(3);
    } finally {
      await h.close();
    }
  });

  /** The `tag` element `node` lists at the current head, as the route serves it. */
  const listed = async (h: Awaited<ReturnType<typeof harness>>, node: string, tag: string) => {
    const served = await h.post(read, { request: { node, elements: true } });
    return (
      (served.body as ApplicationProjectionReadReplyV1).result as unknown as {
        elements: readonly Site[];
      }
    ).elements.find((site) => site.head.tag === tag)!.address;
  };
  const facts = async (h: Awaited<ReturnType<typeof harness>>, address: AuthoredSiteAddress) => {
    const read = await h.post(elementPath, { address });
    expect(read, JSON.stringify(read.body)).toMatchObject({ status: 200 });
    return read.body.element as { address: AuthoredSiteAddress; tag: { tag: string } };
  };

  test("a move saves one revision and names the moved element's address, in the module it moved to", async () => {
    const h = await harness(CRM);
    try {
      // Within its parent: the `p` before the `h2`.
      const within = await saveOf(h, [
        {
          kind: "jsx.move",
          target: await element(h, "p"),
          parent: await element(h, "section"),
          placement: { kind: "before", sibling: await element(h, "h2") },
        },
      ]);
      expect(h.source("src/panel.tsx")!.replace(/\s+/gu, "")).toContain(
        '<section><pclass="lead">Body</p><h2>Title</h2></section>',
      );
      const p = within.entries[0]!.moved!.address;
      expect(within.entries).toEqual([{ index: 0, outcome: "changed", moved: { address: p } }]);
      expect(p).toEqual(await listed(h, "decl:panel#Panel", "p"));
      expect(await facts(h, p)).toMatchObject({ address: p, tag: { kind: "intrinsic", tag: "p" } });

      // Into another module: the `h2` to the end of App's `main`.
      const across = await saveOf(h, [
        {
          kind: "jsx.move",
          target: await element(h, "h2"),
          parent: formatAuthoredSiteHandle(await listed(h, "decl:app#App", "main")),
          placement: { kind: "last" },
        },
      ]);
      expect(h.source("src/app.tsx")!.replace(/\s+/gu, "")).toContain(
        "<main><h1>CRM</h1><Panel/><h2>Title</h2></main>",
      );
      const h2 = across.entries[0]!.moved!.address;
      expect(h2.ref.container).toEqual({
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/app.tsx", localName: "App" },
      });
      expect(h2).toEqual(await listed(h, "decl:app#App", "h2"));
      expect(await facts(h, h2)).toMatchObject({ address: h2, tag: { tag: "h2" } });
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("in a batch, only a move's entry names an address, each its element's final place", async () => {
    const h = await harness([
      {
        path: "src/app.tsx",
        source:
          "export default function App() {\n  return <main><h1>CRM</h1><div><b>1</b><i>2</i></div><section></section></main>;\n}\n",
      },
    ]);
    try {
      const flat = () => h.source("src/app.tsx")!.replace(/\s+/gu, "");
      const at = (tag: string) => listed(h, "decl:app#App", tag);
      const handle = async (tag: string) => formatAuthoredSiteHandle(await at(tag));
      const edited = await saveOf(h, [
        {
          kind: "jsx.content.set",
          target: await handle("h1"),
          content: { kind: "text", text: "Clients" },
        },
        {
          kind: "jsx.move",
          target: await handle("i"),
          parent: await handle("div"),
          placement: { kind: "first" },
        },
      ]);
      expect(flat()).toContain(
        "<main><h1>Clients</h1><div><i>2</i><b>1</b></div><section></section></main>",
      );
      expect(edited.entries).toEqual([
        { index: 0, outcome: "changed" },
        { index: 1, outcome: "changed", moved: { address: await at("i") } },
      ]);

      // The second move takes the `h1` before the `div` into the `section`, so the `b` the first moves ends at another path.
      const both = await saveOf(h, [
        {
          kind: "jsx.move",
          target: await handle("b"),
          parent: await handle("div"),
          placement: { kind: "first" },
        },
        {
          kind: "jsx.move",
          target: await handle("h1"),
          parent: await handle("section"),
          placement: { kind: "last" },
        },
      ]);
      expect(flat()).toContain(
        "<main><div><b>1</b><i>2</i></div><section><h1>Clients</h1></section></main>",
      );
      expect(both.entries.map((entry) => entry.moved?.address)).toEqual([
        await at("b"),
        await at("h1"),
      ]);
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("of two equal elements, the moved one is named", async () => {
    const h = await harness([
      {
        path: "src/app.tsx",
        source:
          "export default function App() {\n  return <ul><li>x</li><li>x</li><li>y</li></ul>;\n}\n",
      },
    ]);
    try {
      const items = async () => {
        const served = await h.post(read, { request: { node: "decl:app#App", elements: true } });
        return (
          (served.body as ApplicationProjectionReadReplyV1).result as unknown as {
            elements: readonly Site[];
          }
        ).elements
          .filter((site) => site.head.tag === "li")
          .map((site) => formatAuthoredSiteHandle(site.address));
      };
      const [, second, third] = await items();
      const moved = await saveOf(h, [
        {
          kind: "jsx.move",
          target: second,
          parent: formatAuthoredSiteHandle(await listed(h, "decl:app#App", "ul")),
          placement: { kind: "after", sibling: third },
        },
      ]);
      const address = moved.entries[0]!.moved!.address;
      expect(formatAuthoredSiteHandle(address)).toBe((await items())[2]);
      // An edit through that address changes the last `li`, not the first.
      await saveOf(h, [
        {
          kind: "jsx.content.set",
          target: formatAuthoredSiteHandle(address),
          content: { kind: "text", text: "z" },
        },
      ]);
      expect(h.source("src/app.tsx")!.replace(/\s+/gu, "")).toContain(
        "<ul><li>x</li><li>y</li><li>z</li></ul>",
      );
    } finally {
      await h.close();
    }
  });

  test("a move's retry after a later revision names the same moved address", async () => {
    const h = await harness(CRM);
    try {
      const move = {
        requestId: "lost-move",
        basis: h.basis(),
        operations: [
          {
            kind: "jsx.move",
            target: await element(h, "h2"),
            parent: await element(h, "section"),
            placement: { kind: "last" },
          },
        ],
      };
      const retried = await h.post(write, move);
      expect(retried, JSON.stringify(retried.body)).toMatchObject({
        status: 200,
        body: { outcome: "saved" },
      });
      const moved = (retried.body as ApplicationProjectionWriteReplyV1).application.entries[0]!
        .moved!;
      expect(moved.address).toEqual(await listed(h, "decl:panel#Panel", "h2"));

      // A later revision changes the roster; the stored reply still names the address the move saved.
      await saveOf(h, [
        {
          kind: "jsx.content.set",
          target: await element(h, "h2"),
          content: { kind: "text", text: "T" },
        },
      ]);
      expect(await listed(h, "decl:panel#Panel", "h2")).not.toEqual(moved.address);
      expect(await h.post(write, move)).toEqual(retried);
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("a move the executor or a host guard refuses reaches the route as its code and saves nothing", async () => {
    const marker = instanceMarker({
      fills: {},
      id: "i:owned",
      item: "library:RecordList",
      seal: `b3:${"1".repeat(32)}`,
      version: `v:${"2".repeat(32)}`,
    });
    const h = await harness([
      {
        path: "src/app.tsx",
        source:
          `import { Panel } from "./panel";\n${marker}\nfunction Owned() { return <b>o</b>; }\n` +
          "function Twice() { return <q>t</q>; }\n" +
          'export default function App() {\n  const label = "Hi";\n  return <main><h1>{label}</h1><Owned /><Twice /><Twice /><Panel /></main>;\n}\n',
      },
      {
        path: "src/panel.tsx",
        source: "export function Panel() {\n  return <section><h2>Title</h2></section>;\n}\n",
      },
    ]);
    try {
      const h2 = await listed(h, "decl:panel#Panel", "h2");
      const into = (target: AuthoredSiteAddress, parent: AuthoredSiteAddress) => ({
        requestId: `refused-${String(++requests)}`,
        basis: h.basis(),
        operations: [
          {
            kind: "jsx.move",
            target: formatAuthoredSiteHandle(target),
            parent: formatAuthoredSiteHandle(parent),
            placement: { kind: "last" },
          },
        ],
      });
      for (const [request, diagnostic] of [
        // The `h1` reads App's local `label`, which Panel does not reach.
        [
          into(
            await listed(h, "decl:app#App", "h1"),
            await listed(h, "decl:panel#Panel", "section"),
          ),
          { code: "KST_EDIT_OPERATION_REFUSED", repair: { params: { reason: "capture" } } },
        ],
        [
          into(h2, await listed(h, "decl:app#Owned", "b")),
          {
            code: "KST_EDIT_INSIDE_TEMPLATE_INSTANCE",
            repair: { params: { instance: "i:owned" } },
          },
        ],
        [
          into(h2, await listed(h, "decl:app#Twice", "q")),
          {
            code: "KST_EDIT_SCOPE_AMBIGUOUS",
            repair: { params: { scope: "repeated", reason: "uses" } },
          },
        ],
      ] as const) {
        const refused = await h.post(write, request);
        expect(refused, JSON.stringify(refused.body)).toMatchObject({
          status: 409,
          body: {
            outcome: "refused",
            diagnostics: [diagnostic],
            application: { entries: [{ index: 0, outcome: "refused" }] },
          },
        });
      }
      expect(h.save).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  test("a check answers a move as its write would, at the accepted head, and saves nothing", async () => {
    const h = await harness([
      {
        path: "src/app.tsx",
        source:
          'import { For } from "solid-js";\nconst rows = ["a", "b"];\n' +
          "export default function App() {\n  return <main><ul><For each={rows}>{(row) => <li><b>{row}</b></li>}</For></ul><section><h2>T</h2></section><footer>F</footer></main>;\n}\n",
      },
    ]);
    try {
      const before = h.source("src/app.tsx");
      const at = async (tag: string) =>
        formatAuthoredSiteHandle(await listed(h, "decl:app#App", tag));
      const move = async (tag: string, parent: string, extra: object = {}) => ({
        kind: "jsx.move",
        target: await at(tag),
        parent: await at(parent),
        placement: { kind: "first" },
        ...extra,
      });
      const footer = await move("footer", "section");
      expect(await h.post(checkPath, { basis: h.basis(), operation: footer })).toEqual({
        status: 200,
        body: { revision: 1, outcome: "ok", basis: h.basis() },
      });
      // The `b` reads the `For` callback's `row`, which the `section` does not reach.
      const captured = await h.post(checkPath, {
        basis: h.basis(),
        operation: await move("b", "section", { scope: "all" }),
      });
      expect(captured, JSON.stringify(captured.body)).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          basis: h.basis(),
          diagnostics: [
            { code: "KST_EDIT_OPERATION_REFUSED", repair: { params: { reason: "capture" } } },
          ],
        },
      });
      expect(
        await h.post(checkPath, {
          basis: h.basis(),
          operation: { kind: "jsx.content.set", target: footer.target, content: { kind: "none" } },
        }),
      ).toMatchObject({
        status: 400,
        body: {
          diagnostics: [
            {
              code: "KST_SOURCE_REQUEST_INVALID",
              message: expect.stringContaining("jsx.content.set"),
              repair: { params: { reason: "request-shape", field: "operation.kind" } },
            },
          ],
        },
      });
      expect(h.save).not.toHaveBeenCalled();

      // A save moves the head: the old basis refuses as the write's stale check does, and an
      // address of the old roster is gone at the new head.
      const old = h.basis();
      await saveOf(h, [
        { kind: "jsx.content.set", target: await at("h2"), content: { kind: "text", text: "U" } },
      ]);
      expect(await h.post(checkPath, { basis: old, operation: footer })).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          basis: h.basis(),
          diagnostics: [
            { code: "KST_SOURCE_TARGET_STALE", repair: { params: { reason: "expected-hash" } } },
          ],
        },
      });
      const gone = await h.post(checkPath, {
        basis: h.basis(),
        operation: { ...footer, parent: await at("section") },
      });
      expect(gone, JSON.stringify(gone.body)).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          basis: h.basis(),
          diagnostics: [
            {
              code: "KST_SOURCE_TARGET_STALE",
              message: expect.stringContaining("operation.target"),
              repair: { params: { reason: "unknown-roster" } },
            },
          ],
        },
      });
      // Only the one save; no check took the writer or reached a mutation.
      expect(h.save).toHaveBeenCalledTimes(1);
      expect(h.mutate).toHaveBeenCalledTimes(1);
      expect(h.writer.beginUnlessOthersHold).toHaveBeenCalledTimes(1);
      expect(h.source("src/app.tsx")).toBe(before!.replace("<h2>T</h2>", "<h2>U</h2>"));
    } finally {
      await h.close();
    }
  });

  test("an edit that changes nothing is unchanged and saves no revision", async () => {
    const h = await harness();
    try {
      const before = h.basis();
      const unchanged = await h.post(write, {
        requestId: "again",
        basis: before,
        operations: [{ kind: "member.tag", node: "decl:billing/invoice#Invoice", area: "billing" }],
      });
      expect(unchanged).toMatchObject({
        status: 200,
        body: {
          outcome: "unchanged",
          basis: before,
          application: { entries: [{ index: 0, outcome: "unchanged" }] },
        },
      });
      expect(h.save).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  test("a new write while a service conversation's turn holds the writer refuses KST_HELM_EDIT_DURING_AGENT_TURN and saves nothing; a terminal attachment does not lock", async () => {
    const h = await harness();
    try {
      const tag = {
        requestId: "tag",
        basis: h.basis(),
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      };
      const saved = await h.post(write, tag);
      expect(saved.status).toBe(200);

      // A turn begun before the write is seen, its hold entered or not (the holds test races the two).
      const turn = h.holds.begin("chat-a");
      const locked = await h.post(write, {
        requestId: "rename",
        basis: h.basis(),
        operations: [{ kind: "area.update", area: "ledger", name: "Ledger" }],
      });
      await turn;
      expect(locked).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_HELM_EDIT_DURING_AGENT_TURN",
              fault: "user",
              repair: { id: "wait-for-agent-turn" },
            },
          ],
        },
      });
      expect(locked.body).not.toHaveProperty("basis");
      // A request with an outcome returns it during the turn; under another body it refuses.
      expect(await h.post(write, tag)).toEqual(saved);
      expect(
        await h.post(write, {
          ...tag,
          operations: [{ kind: "member.tag", node: "decl:app#App", area: "ledger" }],
        }),
      ).toMatchObject({ status: 500, body: { diagnostics: [{ code: "KST_INTERNAL_FAULT" }] } });
      expect([
        h.mutate.mock.calls.length,
        h.save.mock.calls.length,
        h.holds.heldByOthers(HELM_PROJECTION_ATTACHMENT_KEY),
      ]).toEqual([1, 1, true]);
      await h.holds.end("chat-a");

      // A terminal attachment holds the writer throughout, and Helm still saves.
      h.setTerminals(1);
      expect(
        await h.post(write, {
          requestId: "rename",
          basis: h.basis(),
          operations: [{ kind: "area.update", area: "ledger", name: "Ledger" }],
        }),
      ).toMatchObject({ status: 200, body: { outcome: "saved" } });
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("a request whose reply was lost after its commit answers saved without entries, and its retry during a turn the same", async () => {
    const h = await harness();
    try {
      const tag = {
        requestId: "lost",
        basis: h.basis(),
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      };
      h.faults.lost = true;
      // History recorded the request's key: the reply is its revision, its entries lost with the reply.
      const first = await h.post(write, tag);
      expect(first).toMatchObject({
        status: 200,
        body: { outcome: "saved", basis: h.basis(), application: { entries: [] } },
      });
      await h.holds.begin("chat-a");
      expect(await h.post(write, tag)).toEqual(first);
      expect(h.save).toHaveBeenCalledTimes(1);
      await h.holds.end("chat-a");
    } finally {
      await h.close();
    }
  });

  test("a retry whose save did not land meets the turn's refusal without saving, and saves once after it", async () => {
    const h = await harness();
    try {
      const tag = {
        requestId: "unsent",
        basis: h.basis(),
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      };
      h.faults.unsent = true;
      expect(await h.post(write, tag)).toMatchObject({
        status: 500,
        body: { outcome: "uncertain", diagnostics: [{ code: "KST_PROGRAM_SAVE_UNSETTLED" }] },
      });
      await h.holds.begin("chat-a");
      // Nothing of it was kept, and the person's earlier gesture never saves into the turn.
      expect(await h.post(write, tag)).toMatchObject({ status: 409, body: { outcome: "refused" } });
      expect([h.save.mock.calls.length, h.source("src/app.tsx")]).toEqual([1, APP[0]!.source]);
      await h.holds.end("chat-a");
      const saved = await h.post(write, tag);
      expect(saved).toMatchObject({
        status: 200,
        body: {
          outcome: "saved",
          application: { entries: [{ outcome: "changed", area: "billing" }] },
        },
      });
      expect(await h.post(write, tag)).toEqual(saved);
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });

  test("a request with an outcome returns it when the writer cannot be held; a new one meets the hold's refusal", async () => {
    const h = await harness();
    try {
      const tag = {
        requestId: "tag",
        basis: h.basis(),
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      };
      const saved = await h.post(write, tag);
      const held = () =>
        Object.assign(new Error("project agent attachment refused (held)"), {
          code: "KST_AGENT_ATTACHMENT_REFUSED",
          fault: "user",
          repair: { id: "release-or-wait-for-agent-attachment", params: { reason: "held" } },
        });
      h.writer.beginUnlessOthersHold.mockRejectedValueOnce(held());
      expect(await h.post(write, tag)).toEqual(saved);
      h.writer.beginUnlessOthersHold.mockRejectedValueOnce(held());
      expect(
        await h.post(write, {
          requestId: "rename",
          basis: h.basis(),
          operations: [{ kind: "area.update", area: "ledger", name: "Ledger" }],
        }),
      ).toMatchObject({
        status: 409,
        body: { diagnostics: [{ code: "KST_AGENT_ATTACHMENT_REFUSED" }] },
      });

      // One whose save did not land has no outcome: it meets the hold's refusal, and is not saved
      // outside the hold.
      h.faults.unsent = true;
      const unsent = {
        ...tag,
        requestId: "unsent",
        basis: h.basis(),
        operations: [{ kind: "member.move", node: "decl:app#App", area: "ledger" }],
      };
      expect((await h.post(write, unsent)).body).toMatchObject({ outcome: "uncertain" });
      h.writer.beginUnlessOthersHold.mockRejectedValueOnce(held());
      expect(await h.post(write, unsent)).toMatchObject({
        status: 409,
        body: { diagnostics: [{ code: "KST_AGENT_ATTACHMENT_REFUSED" }] },
      });
      expect([h.mutate.mock.calls.length, h.save.mock.calls.length]).toEqual([2, 2]);
    } finally {
      await h.close();
    }
  });

  test("a reasons-only confirmation is answered by sending the write again with it under a fresh requestId", async () => {
    const h = await harness();
    try {
      h.faults.reasons = { assessmentId: `aa2_b3:${"1".repeat(32)}`, reasons: ["remove-route"] };
      const operations = [{ kind: "member.tag", node: "decl:app#App", area: "billing" }];
      const asked = await h.post(write, { requestId: "ask", basis: h.basis(), operations });
      expect(asked).toEqual({
        status: 200,
        body: {
          revision: 1,
          outcome: "confirmation-required",
          basis: h.basis(),
          diagnostics: [],
          confirmation: { ...h.faults.reasons, operationId: helmProjectionInvocationIdV1("ask") },
        },
      });
      expect(h.save).not.toHaveBeenCalled();
      // Choices are the person's through confirm_operation, never a write's.
      expect(
        await h.post(write, {
          requestId: "choose",
          basis: h.basis(),
          operations,
          confirmation: { ...h.faults.reasons, choices: {} },
        }),
      ).toMatchObject({
        status: 400,
        body: {
          diagnostics: [
            { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "confirmation" } } },
          ],
        },
      });
      const confirmed = await h.post(write, {
        requestId: "confirmed",
        basis: h.basis(),
        operations,
        confirmation: h.faults.reasons,
      });
      expect(confirmed).toMatchObject({
        status: 200,
        body: {
          outcome: "saved",
          application: { entries: [{ outcome: "changed", area: "billing" }] },
        },
      });
      expect(h.save).toHaveBeenCalledTimes(1);
    } finally {
      await h.close();
    }
  });

  test("a misfit confirmation is settled through confirm_operation by its operationId", async () => {
    const h = await harness();
    try {
      h.faults.misfit = true;
      const asked = await h.post(write, {
        requestId: "misfit",
        basis: h.basis(),
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
      });
      expect(asked).toMatchObject({
        status: 200,
        body: {
          outcome: "confirmation-required",
          confirmation: {
            operationId: helmProjectionInvocationIdV1("misfit"),
            reasons: [],
            misfits: [{ id: "enum/notes/kind/old", options: [{ action: "map-value", to: "new" }] }],
          },
        },
      });
      const { operationId } = (asked.body as { confirmation: { operationId: string } })
        .confirmation;
      expect(h.source("src/app.tsx")).not.toContain("@area");
      // Helm's confirm_operation command, as the runtime serves it.
      expect(
        await confirmHelmOperationV1(h.coordinator, operationId, {
          "enum/notes/kind/old": { action: "map-value", to: "new" },
        }),
      ).toMatchObject({ status: "saved" });
      expect(h.source("src/app.tsx")).toContain("/** @area billing */");
      expect(h.save).toHaveBeenCalledTimes(2);
    } finally {
      await h.close();
    }
  });
});

describe("app stylesheet routes", () => {
  const CSS = '@import "tailwindcss";\n@import "karst/catalog/theme.css";\n';
  const THEMED = `${CSS}@import "karst/catalog/themes/mono.css";\n`;
  const withCss = (...sheets: readonly (readonly [string, string])[]): Sources => [
    ...APP,
    ...sheets.map(([path, source]) => ({ path, source })),
  ];

  test("a read serves the one stylesheet importing the catalog theme; none or several refuse KST_APP_STYLESHEET_NOT_UNIQUE", async () => {
    const h = await harness(withCss(["src/app.css", CSS], ["src/other.css", "a { color: red }"]));
    try {
      expect(await h.post(stylesheetPath, {})).toEqual({
        status: 200,
        body: {
          revision: 1,
          outcome: "stylesheet",
          basis: h.basis(),
          path: "src/app.css",
          text: CSS,
        },
      });
    } finally {
      await h.close();
    }
    for (const sources of [APP, withCss(["src/app.css", CSS], ["src/admin.css", CSS])]) {
      const bare = await harness(sources);
      try {
        expect(await bare.post(stylesheetPath, {})).toMatchObject({
          status: 409,
          body: {
            outcome: "refused",
            diagnostics: [
              {
                code: "KST_APP_STYLESHEET_NOT_UNIQUE",
                repair: { params: { reason: sources === APP ? "none" : "several" } },
              },
            ],
          },
        });
      } finally {
        await bare.close();
      }
    }
  });

  test("a write saves the text as one titled revision inside the writer hold; a retry returns the stored result", async () => {
    const h = await harness(withCss(["src/app.css", CSS]));
    try {
      const read = (await h.post(stylesheetPath, {})).body as AppStylesheetReplyV1;
      const request = {
        requestId: "theme-mono",
        basis: read.basis,
        path: read.path,
        text: THEMED,
        title: "App theme: Mono",
      };
      const saved = await h.post(stylesheetWrite, request);
      expect(saved).toEqual({
        status: 200,
        body: { revision: 1, outcome: "saved", basis: h.basis(), diagnostics: [] },
      });
      expect(h.source("src/app.css")).toBe(THEMED);
      expect(h.source("src/app.tsx")).toBe(APP[0]!.source);
      expect(h.events).toEqual([
        `begin ${HELM_PROJECTION_ATTACHMENT_KEY}`,
        "save",
        `end ${HELM_PROJECTION_ATTACHMENT_KEY}`,
      ]);
      expect(h.mutate.mock.calls[0]![1]).toMatchObject({
        adapter: { id: "source-edit-v2" },
        request: { metadata: { title: "App theme: Mono" } },
        context: { invocationId: helmProjectionInvocationIdV1("theme-mono") },
      });
      expect(await h.post(stylesheetWrite, request)).toEqual(saved);
      expect(h.save).toHaveBeenCalledTimes(1);
      expect(await h.post(stylesheetPath, {})).toMatchObject({ body: { text: THEMED } });
    } finally {
      await h.close();
    }
  });

  test("a person's theme reset in Settings gets no KST_APP_THEME_DROPPED; an agent's source_edit dropping the same value does", async () => {
    const LIGHT = `${CSS}\n:root {\n  --karst-color-mode: light;\n}\n`;
    const h = await harness(withCss(["src/app.css", LIGHT]));
    try {
      const reset = await h.post(stylesheetWrite, {
        requestId: "mode-system",
        basis: h.basis(),
        path: "src/app.css",
        text: CSS,
        title: "App mode: System",
      });
      expect(reset).toEqual({
        status: 200,
        body: { revision: 1, outcome: "saved", basis: h.basis(), diagnostics: [] },
      });
      // Put the value back as a person would, then an agent's write drops it.
      expect(
        await h.post(stylesheetWrite, {
          requestId: "mode-light",
          basis: h.basis(),
          path: "src/app.css",
          text: LIGHT,
          title: "App mode: Light",
        }),
      ).toMatchObject({ status: 200, body: { outcome: "saved", diagnostics: [] } });
      const dropped = await h.coordinator.mutate({
        invocationId: `ati1_b3:${"7".repeat(32)}`,
        attachmentKey: "conversation",
        adapter: SOURCE_EDIT_ADAPTER_V2,
        request: { files: [{ kind: "write", path: "src/app.css", source: CSS }] },
      });
      expect(dropped).toMatchObject({
        status: "saved",
        diagnostics: [{ code: "KST_APP_THEME_DROPPED", repair: { params: { dropped: ["mode"] } } }],
      });
    } finally {
      await h.close();
    }
  });

  test("a stale basis refuses KST_SOURCE_TARGET_STALE, another path KST_APP_STYLESHEET_NOT_UNIQUE and a turn's hold KST_HELM_EDIT_DURING_AGENT_TURN; none saves", async () => {
    const h = await harness(withCss(["src/app.css", CSS]));
    try {
      const stale = h.basis();
      const send = (requestId: string, extra: Record<string, unknown> = {}) =>
        h.post(stylesheetWrite, {
          requestId,
          basis: h.basis(),
          path: "src/app.css",
          text: THEMED,
          title: "App theme: Mono",
          ...extra,
        });
      expect((await send("first")).status).toBe(200);
      expect(await send("second", { basis: stale, text: CSS })).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          basis: h.basis(),
          diagnostics: [{ code: "KST_SOURCE_TARGET_STALE" }],
        },
      });
      expect(await send("elsewhere", { path: "src/app.tsx" })).toMatchObject({
        status: 409,
        body: {
          diagnostics: [
            { code: "KST_APP_STYLESHEET_NOT_UNIQUE", repair: { params: { reason: "path" } } },
          ],
        },
      });
      const turn = h.holds.begin("chat-a");
      const locked = await send("locked", { text: CSS });
      await turn;
      expect(locked).toMatchObject({
        status: 409,
        body: { diagnostics: [{ code: "KST_HELM_EDIT_DURING_AGENT_TURN" }] },
      });
      await h.holds.end("chat-a");
      expect(h.save).toHaveBeenCalledTimes(1);
      expect(h.source("src/app.css")).toBe(THEMED);
    } finally {
      await h.close();
    }
  });

  test("a gate refusal answers 409 with the gate's diagnostics and leaves Helm's draft clean", async () => {
    const h = await harness(withCss(["src/app.css", CSS]));
    try {
      const gate = {
        code: "KST_STORAGE_QUOTA_EXCEEDED",
        fault: "user",
        message: "KST_STORAGE_QUOTA_EXCEEDED: stylesheet refused",
        file: "src/app.css",
      } as const;
      const send = (requestId: string, text: string) =>
        h.post(stylesheetWrite, {
          requestId,
          basis: h.basis(),
          path: "src/app.css",
          text,
          title: "App theme: Mono",
        });
      h.faults.refused = [gate];
      const refused = await send("refused", THEMED);
      expect(refused).toMatchObject({
        status: 409,
        body: { outcome: "refused", diagnostics: [gate] },
      });
      // Its retry answers the same refusal.
      expect(await send("refused", THEMED)).toEqual(refused);
      // A save asking a person's confirmation refuses too; Settings does not ask.
      h.faults.misfit = true;
      expect(await send("asks", THEMED)).toMatchObject({
        status: 409,
        body: { outcome: "refused", diagnostics: [{ code: "KST_INTERNAL_FAULT" }] },
      });
      expect(h.source("src/app.css")).toBe(CSS);
      // Neither KST_WORKING_DRAFT_PENDING (a dirty draft) nor, once the head moves, KST_SOURCE_TARGET_STALE follows.
      expect(
        await h.post(write, {
          requestId: "after-refusal",
          basis: h.basis(),
          operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
        }),
      ).toMatchObject({ status: 200, body: { outcome: "saved" } });
      expect(await send("again", THEMED)).toMatchObject({
        status: 200,
        body: { outcome: "saved" },
      });
      expect(h.source("src/app.css")).toBe(THEMED);
    } finally {
      await h.close();
    }
  });
});

/** An accepted snapshot of `files` at `seq`, as the runtime's `acceptedSource` reads one. */
async function acceptedSnapshotOf(files: Sources, seq: number): Promise<AcceptedSourceSnapshotV1> {
  const id = (prefix: string, value: string) =>
    hashCanonicalId(prefix, new TextEncoder().encode(`${value}-${String(seq)}`)) as never;
  return {
    revision: 1,
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: id("apr2_b3:", "r"),
        acceptedRecordId: id("aprr3_b3:", "rr"),
      },
      head: { ...head, seq, projectId: id("npr2_b3:", "p") },
      derivationContextId: id("dc1_b3:", "dc"),
    },
    files: await Promise.all(
      files.map(async ({ path, source }) => {
        const bytes = new TextEncoder().encode(source);
        return { path, bytes, contentHash: await sourceContentHash(bytes) };
      }),
    ),
  };
}

describe("source routes", () => {
  // 1,000 lines of 100 bytes: one read of all of them is over the tools' 64 KiB result bound.
  const BIG = `${"x".repeat(99)}\n`.repeat(1_000);
  const FILES: Sources = [
    ...APP,
    { path: "src/app.css", source: '@import "karst/catalog/theme.css";\n' },
    { path: "src/big.ts", source: BIG },
  ];
  const writer = { beginUnlessOthersHold: async () => true, end: async () => undefined };
  /**
   * The routes over the accepted observation tools: `acceptedSource` answers the current snapshot,
   * and a cursor's snapshot only while it is current. No conversation, Pi or attachment exists.
   */
  async function sources() {
    let current = await acceptedSnapshotOf(FILES, 1);
    const host: ProtocolHost = {
      acceptedSource: async (selector) =>
        selector === undefined || JSON.stringify(selector) === JSON.stringify(current.snapshot)
          ? current
          : null,
    };
    const tools = createPatchSourceObservationToolsV1(host);
    return {
      tools,
      post: gatewayOf(
        createApplicationProjectionPortV1({ host: {} as never, writer, source: tools }),
      ),
      move: async () => {
        current = await acceptedSnapshotOf(FILES, 2);
      },
    };
  }
  const paths = FILES.map((file) => file.path).sort();

  test("a listing pages the accepted source with the tool's cursor, its result unchanged", async () => {
    const { tools, post, move } = await sources();
    const first = await post(sourceList, { limit: 5 });
    expect(first).toEqual({
      status: 200,
      body: (await tools.source_list({ limit: 5 })).structuredContent,
    });
    expect(first.body).toMatchObject({ protocolRevision: 2, outcome: "listed" });
    expect(first.body.files[0]).toEqual({
      path: "src/app.css",
      utf8Bytes: 35,
      logicalLines: 1,
      contentHash: expect.stringMatching(/^b3:/u),
    });
    expect(typeof first.body.nextCursor).toBe("string");
    const second = await post(sourceList, { limit: 5, cursor: first.body.nextCursor });
    expect(second).toMatchObject({ status: 200, body: { outcome: "listed", nextCursor: null } });
    expect(
      [...first.body.files, ...second.body.files].map((file: { path: string }) => file.path),
    ).toEqual(paths);
    expect(await post(sourceList, { pathPrefix: "src/areas/" })).toMatchObject({
      status: 200,
      body: { files: [{ path: "src/areas/billing.ts" }, { path: "src/areas/ledger.ts" }] },
    });
    expect(await post(sourceList, { pathPrefix: "../" })).toMatchObject({
      status: 409,
      body: { diagnostics: [{ code: "KST_SOURCE_PATH_CONFLICT" }] },
    });
    // A cursor sent with another request is malformed; once the head moves it is stale.
    expect(await post(sourceList, { limit: 4, cursor: first.body.nextCursor })).toMatchObject({
      status: 400,
      body: {
        outcome: "refused",
        diagnostics: [
          { code: "KST_PATCH_REQUEST_INVALID", repair: { params: { reason: "cursor-shape" } } },
        ],
      },
    });
    await move();
    expect(await post(sourceList, { limit: 5, cursor: first.body.nextCursor })).toMatchObject({
      status: 409,
      body: { outcome: "refused", diagnostics: [{ code: "KST_PATCH_BASIS_STALE", fault: "user" }] },
    });
  });

  test("a read answers one selection; a missing path refuses with the tool's diagnostic", async () => {
    const { tools, post } = await sources();
    const selection = { path: "src/billing/invoice.tsx", startLine: 2, lineCount: 1 };
    // Outside the accepted source's observed paths (`.ts`, `.tsx`, `.css`) is no source path.
    for (const path of ["../package.json", "package.json", "/etc/hosts"])
      expect(await post(sourceRead, { path }), path).toMatchObject({
        status: 409,
        body: { diagnostics: [{ code: "KST_SOURCE_PATH_CONFLICT" }] },
      });
    const read = await post(sourceRead, selection);
    expect(read).toEqual({
      status: 200,
      body: (await tools.source_read({ selections: [selection] })).structuredContent,
    });
    expect(read.body).toMatchObject({
      protocolRevision: 2,
      outcome: "read",
      rows: [
        {
          path: "src/billing/invoice.tsx",
          startLine: 2,
          endLine: 2,
          endOfFile: false,
          text: "export function Invoice() { return <p>{total()}</p>; }\n",
        },
      ],
      nextCursor: null,
    });
    expect(await post(sourceRead, { path: "src/app.tsx" })).toMatchObject({
      status: 200,
      body: { rows: [{ startLine: 1, endLine: 2, endOfFile: true }] },
    });
    expect(await post(sourceRead, { path: "src/missing.tsx" })).toMatchObject({
      status: 409,
      body: {
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_SOURCE_PATH_CONFLICT",
            fault: "user",
            repair: { params: { path: "src/missing.tsx", reason: "missing-source" } },
          },
        ],
      },
    });
  });

  test("an oversized request refuses: 400 over a tool limit, 413 over the body bound, 409 over the result bound", async () => {
    const { post } = await sources();
    expect(await post(sourceRead, { path: "src/big.ts", lineCount: 1_001 })).toMatchObject({
      status: 400,
      body: {
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_PATCH_REQUEST_TOO_LARGE",
            repair: { params: { axis: "read-line-count", limit: 1_000, actual: 1_001 } },
          },
        ],
      },
    });
    expect(await post(sourceList, { limit: 201 })).toMatchObject({
      status: 400,
      body: {
        diagnostics: [
          { code: "KST_PATCH_REQUEST_INVALID", repair: { params: { field: "limit" } } },
        ],
      },
    });
    expect(
      await post(sourceRead, { path: "x".repeat(APPLICATION_PROJECTION_REQUEST_MAX_BYTES_V1) }),
    ).toMatchObject({
      status: 413,
      body: { outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] },
    });
    // 1,000 lines is within the line limit, but the result is over 64 KiB; 500 lines is not.
    expect(await post(sourceRead, { path: "src/big.ts", lineCount: 1_000 })).toMatchObject({
      status: 409,
      body: { outcome: "refused", diagnostics: [{ code: "KST_SOURCE_READ_TOO_LARGE" }] },
    });
    expect(await post(sourceRead, { path: "src/big.ts", lineCount: 500 })).toMatchObject({
      status: 200,
      body: { rows: [{ startLine: 1, endLine: 500, endOfFile: false }] },
    });
    // A path over the tools' 512-byte bound.
    expect(await post(sourceRead, { path: `src/${"a".repeat(512)}.ts` })).toMatchObject({
      status: 400,
      body: { diagnostics: [{ code: "KST_PATCH_REQUEST_TOO_LARGE" }] },
    });
  });

  test("a host with no accepted source answers the tool's system fault 500", async () => {
    const tools = createPatchSourceObservationToolsV1({ acceptedSource: async () => null });
    const post = gatewayOf(
      createApplicationProjectionPortV1({ host: {} as never, writer, source: tools }),
    );
    for (const [path, body] of [
      [sourceList, {}],
      [sourceRead, { path: "src/app.tsx" }],
    ] as const)
      expect(await post(path, body)).toMatchObject({
        status: 500,
        body: {
          outcome: "refused",
          diagnostics: [{ code: "KST_TOOL_INVOCATION_OUTCOME_UNKNOWN", fault: "system" }],
        },
      });
  });
});
