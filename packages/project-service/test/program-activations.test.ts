// Program activations (project-service half): gated opens, one shared
// main server activation per (host, program, source image) plus stragglers
// per older revision, exact entry routing, reference-counted retirement,
// host-restart refusal and the production release and image derivation;
// head following (in-place server update, per-client routing). The owner runs against the real
// reconciler, service and memory store, and a real ServerHost's program
// control routes over loopback HTTP.
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { WILD_ADDON, WILD_BASE_LIBRARY, wildLibrary } from "./helpers/wild-library.js";
import { libraryLinkModules } from "@karst/client-compiler/library-partition";
import {
  programClientLibrariesForV1,
  programClientLibraryBytesV1,
} from "../src/program-client-library-material.js";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { ProjectBrowserReleaseV1 } from "@karst/browser-shell/project-browser-protocol";
import type {
  AcceptedProjectProgressEventV1,
  AcceptedProjectRevisionV3,
} from "@karst/authoring/project-session";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import {
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
} from "@karst/authoring/project-session";
import { hashCanonicalId } from "@karst/crypto";
import { decodeNfSuccessorV1 } from "@karst/nf-core";
import { assemblingBasisPort } from "./helpers/program-basis-port.js";
import { programSuccessorFacts } from "./helpers/program-successor.js";

/** A page that runs no client record of the program. */
const NO_RECORD = Object.freeze({ have: null });
import type { ProgramServerHostErrorV1 } from "@karst/app-host/program-server-host-protocol";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  libraryLinkRootUrls,
  clientModuleUrl,
  currentClientApplicationPlanV1,
  emptyRuntimeSignalPlanV1,
  type ReleaseImageId,
} from "@karst/atlas";
import { encodeAcceptedServerArtifact, type VersionArtifact } from "@karst/app-host/publication";

import { FsArtifactStore } from "../../app-host/src/artifact-store.js";
import { ServerHost } from "../../app-host/src/host.js";
import { projectShape } from "../../db/src/shape/index.js";
import { createAcceptedProgressFanout } from "../src/accepted-progress-fanout.js";
import { canonicalDigest } from "../src/atomic-store.js";
import { ownLocalProcessManifest } from "../src/local-process-manifest.js";
import {
  assembleProgram,
  programMaterialCodecV1,
  type ProgramMaterialV1,
} from "../src/program-assembly.js";
import type { ProgramChangeEvent } from "../src/program-activation-port.js";
import {
  createProgramActivations,
  createProgramServerHostClient,
  createPromotionProgramActivationReleases,
  ProgramServerHostTransportError,
  productionProgramServerSourceImage,
  type ProgramActivations,
  type ProgramServerHostClient,
  type ProgramServerHostRef,
} from "../src/program-activations.js";
import {
  createProgramReconciler,
  type ProgramReconciler,
  type ProgramReconcilerPorts,
} from "../src/program-reconciler.js";
import {
  createProgramService,
  type ProgramService,
  type ProgramServicePorts,
} from "../src/program-service.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import {
  PROGRAM_COMPATIBILITY_DIRECTORY,
  PROGRAM_POINTER_DIRECTORY,
  PROGRAM_REVISION_DIRECTORY,
  PROGRAM_SUSPENSION_DIRECTORY,
  MemoryProgramStore,
  type ProgramDiagnostic,
  type ProgramRevisionId,
  type ProjectInstanceId,
} from "../src/program-store.js";
import type { FsProgramGenerationStore } from "../src/program-generation-store.js";
import { createProgramIds } from "../src/program-ids.js";
import { createProgramLifetimes } from "../src/program-lifetimes.js";
import type { ProjectBootstrapClock } from "../src/project-bootstrap-lifetime.js";
import {
  issueProgramServerSuccessor,
  type ProgramServerSourceImage,
} from "../src/program-server-successor-issuer.js";
import {
  bindProductionHostActivationInput,
  createProductionHostActivationPublisher,
  PRODUCTION_HOST_PROCESS_TENANT_ID,
} from "../src/production-host-activation.js";
import type { ProjectPromotionRecord } from "../src/project-promotion.js";
import { prepareFinalBoundProjectPublicationV2 } from "../src/publication-store.js";

type Selector = AcceptedProjectRevisionSelectorV2;

const PROJECT = "local-app:alpha" as ProjectInstanceId;
const TENANT = "tenant-program-activations";
const TOKEN = "program-activations-bearer";
const DRAIN_MS = 200;
const encoder = new TextEncoder();

function selector(digit: string): Selector {
  return Object.freeze({
    acceptedRevisionId: `apr2_b3:${digit.repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${digit.repeat(32)}`,
  }) as Selector;
}

const S1 = selector("a");
const S2 = selector("b");
const CLIENT_IMAGE = asReleaseImageId(`b3:${"1".repeat(32)}`);

const MAIN = "karst-programs/demo/Main.tsx";
const panel = (tag: string) =>
  `export function greet(name: string) { "use server"; return "hi " + name + " ${tag}"; }\n` +
  `export default function Panel() { return <button onClick={() => greet("ada")}>go</button>; }\n`;
const SLOW = "karst-programs/slow/Main.tsx";
const SLOW_SOURCE =
  `export async function hang() { "use server"; await new Promise(() => undefined); return 0; }\n` +
  `export default function Slow() { return <button onClick={() => hang()}>wait</button>; }\n`;
const CARD = "karst-programs/card/Main.tsx";
const CARD_SOURCE = "export default function Card() { return <b>card</b>; }\n";
const APP = { "src/Badge.tsx": "export function AppBadge() { return <b>badge</b>; }\n" };
const BADGE = "karst-programs/badge/Main.tsx";
const BADGE_SOURCE = `import { AppBadge } from "../../src/Badge";\nexport default function Panel() { return <div><AppBadge /></div>; }\n`;

/**
 * Accepted history with one head: `accept` commits an occurrence, makes it current and emits
 * `acceptance`. An unknown occurrence does not load.
 */
function acceptedHistory(roster?: readonly string[]) {
  const occurrences = new Map<string, Readonly<Record<string, string>>>();
  let head: Selector | null = null;
  const listeners = createAcceptedProgressFanout();
  const revision = (at: Selector) => ({ ...at }) as unknown as AcceptedProjectRevisionV3;
  const held = () =>
    ({
      kind: "held",
      diagnostics: [
        {
          code: "KST_HISTORY_INTEGRITY_FAILED",
          fault: "system",
          repair: { id: "report-system-fault", params: { reason: "history-gap" } },
        },
      ],
      work: {},
    }) as never;
  const port: ProgramReconcilerPorts["history"] & ProgramServicePorts["history"] = {
    readCatalogRecords: () => new Map(),
    accepted: () => (head === null ? null : revision(head)),
    loadAcceptedRevision: async (at) => load(at),
  };
  const load = (at: Selector) => {
    const app = occurrences.get(at.acceptedRecordId);
    if (app === undefined) return held();
    return {
      kind: "loaded",
      value: {
        ...at,
        admissionConfiguration: {
          defaultExecutor: { client: "esm", server: "esm" },
          interpreterProfile: "relaxed",
          ssr: false,
          candidateDiscoveryMode: "nf",
        },
        ...(roster === undefined ? {} : { ecosystem: { sortedRequestedSpecifiers: roster } }),
      },
      material: {
        source: {
          revision: 1,
          files: Object.entries(app).map(([path, source]) => ({
            path,
            kind: "module" as const,
            bytes: encoder.encode(source),
          })),
        },
        deliveryIntent: { clientArtifactId: CLIENT_IMAGE },
      },
      work: {},
    } as never;
  };
  const history = {
    port,
    subscribe: listeners.subscribe,
    accept(at: Selector, app: Readonly<Record<string, string>>) {
      occurrences.set(at.acceptedRecordId, app);
      head = at;
      listeners.emit({
        kind: "acceptance",
        accepted: revision(at),
      } as AcceptedProjectProgressEventV1);
    },
  };
  return history;
}

/** `serverModules: null` is a project without a server function of its own: no module projection at all. */
function artifact(
  v: string,
  serverModules: Readonly<Record<string, string>> | null = {
    "app/main.js": "export function tag() { return 1; }\n",
  },
): VersionArtifact {
  if (serverModules === null) {
    return Object.freeze({
      v,
      tenantId: TENANT,
      emitterAbi: "server-module-emitter/2",
      routes: Object.freeze([]),
      residue: Object.freeze([]),
      nfProto: new Uint8Array(),
    }) as VersionArtifact;
  }
  return Object.freeze({
    v,
    tenantId: TENANT,
    emitterAbi: "server-module-emitter/2",
    routes: Object.freeze([
      Object.freeze({
        path: "tag",
        handler: Object.freeze({
          kind: "module" as const,
          module: "app/main.js",
          export: "tag",
          id: "tag",
        }),
        envelope: Object.freeze({ name: "tag", effects: Object.freeze([]) }),
        params: Object.freeze([]),
        projectionVersion: 1,
      }),
    ]),
    residue: Object.freeze([]),
    serverModules: Object.freeze({ ...serverModules, "__karst/db-schema.js": "export {};\n" }),
    serverPackages: Object.freeze([]),
    serverTableEntities: Object.freeze({}),
    serverCollectionFacts: projectShape([]).collectionFacts,
    nfProto: new Uint8Array(),
  }) as VersionArtifact;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** A real ServerHost; `publish` stores a version and returns the source image a release of it names. */
async function servingHost(
  options: { readonly livePinWidth?: number } = {},
  sink: (() => Promise<void>)[] = cleanups,
) {
  const root = await mkdtemp(join(tmpdir(), "karst-program-activations-"));
  const store = new FsArtifactStore(root);
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot: root,
    port: 0,
    pg: { host: "127.0.0.1", port: 5432, user: "u", password: "p", database: "d" },
    authToken: TOKEN,
    budgets: { allocPerRequest: 0, residueDeadlineMs: 20_000 },
    shutdownDrainMs: DRAIN_MS,
    ...(options.livePinWidth === undefined ? {} : { livePinWidth: options.livePinWidth }),
  });
  let closed = false;
  sink.push(async () => {
    if (!closed) await host.close();
    await rm(root, { recursive: true, force: true });
  });
  await host.listen();
  return {
    host,
    port: () => host.port(),
    held: () =>
      host
        .heldVersionArtifacts()
        .map((held) => held.v)
        .sort(),
    async publish(
      v: string,
      modules?: Readonly<Record<string, string>> | null,
    ): Promise<ProgramServerSourceImage> {
      const value = artifact(v, modules);
      const releaseImageId = (await store.publish(value)) as ReleaseImageId;
      return Object.freeze({ releaseImageId });
    },
    async close() {
      closed = true;
      await host.close();
    },
  };
}

/** A ServerHost serving v1, the image the current release names. */
async function servedV1(
  options: { readonly livePinWidth?: number } = {},
  sink: (() => Promise<void>)[] = cleanups,
) {
  const host = await servingHost(options, sink);
  const image = await host.publish("v1");
  await host.host.activate("v1");
  return { host, image };
}

type ServedV1 = Awaited<ReturnType<typeof servedV1>>;

/**
 * One ServerHost serving v1 for the cases of a describe that never publish, activate, close or
 * retarget on it: each case starts a fresh service, reconciler, owner and client over it, and its
 * activations have fresh ids. A case that changes the host, or needs it to hold no records from
 * earlier cases, gets its own from `lane()`.
 */
function describeHost(): () => Promise<ServedV1> {
  const sink: (() => Promise<void>)[] = [];
  let served: Promise<ServedV1> | undefined;
  afterAll(async () => {
    for (const cleanup of sink.splice(0).reverse()) await cleanup();
  });
  return () => (served ??= servedV1({}, sink));
}

const ORIGIN = "http://program-host.test";
const HOST: ProgramServerHostRef = Object.freeze({ key: "host-1", origin: ORIGIN, token: TOKEN });

/**
 * The real host client over a retargetable origin, with counts and injected
 * faults: `hold` blocks `activate` until released; `loseActivate` drops an
 * activation's answer after the host admitted it; `failRetire` fails retires
 * in transport.
 */
function controlledClient(initialPort: number) {
  let port = initialPort;
  const counts = { activate: 0, invoke: 0, retire: 0, update: 0 };
  /** Whether each host invoke said its program is `user`-scope. */
  const userScopes: Array<true | undefined> = [];
  const activated: string[] = [];
  /** Every activation successor posted, in order. */
  const activations: Uint8Array[] = [];
  /** Every update successor posted, in order. */
  const updates: Uint8Array[] = [];
  let gate: Promise<void> | undefined;
  let lose = 0;
  let failRetire = 0;
  /** Canned refusals answered instead of the host's, one per update. */
  const updateRefusals: ProgramServerHostErrorV1[] = [];
  /** Holds an update's answer after the host applied it. */
  let updateAnswerGate: Promise<void> | undefined;
  /** Holds the next invoke before it reaches the host. */
  let invokeGate: Promise<void> | undefined;
  let updateApplied = false;
  let loseUpdate = 0;
  /** Further host origins, each at its own port (a host replaced under the same release). */
  const aliases = new Map<string, number>();
  const base = createProgramServerHostClient({
    fetch: ((input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      for (const [origin, at] of aliases) {
        if (url.startsWith(origin))
          return fetch(url.replace(origin, `http://127.0.0.1:${String(at)}`), init);
      }
      return fetch(url.replace(ORIGIN, `http://127.0.0.1:${String(port)}`), init);
    }) as typeof fetch,
  });
  const client: ProgramServerHostClient = {
    async activate(host, successor) {
      counts.activate += 1;
      activated.push(successorActivationId(successor));
      activations.push(successor);
      if (gate !== undefined) await gate;
      const answer = await base.activate(host, successor);
      if (lose > 0) {
        lose -= 1;
        throw new ProgramServerHostTransportError("host-unreachable", "injected lost answer");
      }
      return answer;
    },
    async invoke(host, request) {
      counts.invoke += 1;
      userScopes.push(request.userScope);
      const held = invokeGate;
      invokeGate = undefined;
      if (held !== undefined) await held;
      return base.invoke(host, request);
    },
    async update(host, successor) {
      counts.update += 1;
      updates.push(successor);
      const refusal = updateRefusals.shift();
      if (refusal !== undefined) return { ok: false, error: refusal };
      const answer = await base.update(host, successor);
      updateApplied = true;
      if (loseUpdate > 0) {
        loseUpdate -= 1;
        throw new ProgramServerHostTransportError(
          "host-unreachable",
          "injected lost update answer",
        );
      }
      if (updateAnswerGate !== undefined) await updateAnswerGate;
      return answer;
    },
    async retire(host, request) {
      counts.retire += 1;
      if (failRetire > 0) {
        failRetire -= 1;
        throw new ProgramServerHostTransportError("host-unreachable", "injected retire failure");
      }
      return base.retire(host, request);
    },
  };
  return {
    client,
    base,
    counts,
    userScopes,
    activated,
    activations,
    updates,
    retarget: (next: number) => {
      port = next;
    },
    alias: (origin: string, at: number) => {
      aliases.set(origin, at);
    },
    hold(): () => void {
      let open!: () => void;
      gate = new Promise((resolve) => {
        open = resolve;
      });
      return () => {
        gate = undefined;
        open();
      };
    },
    /** The next invoke waits until the returned function runs. */
    holdInvoke(): () => void {
      let open!: () => void;
      invokeGate = new Promise((resolve) => {
        open = resolve;
      });
      return () => {
        open();
      };
    },
    loseActivate: () => {
      lose += 1;
    },
    refuseUpdate: (error: ProgramServerHostErrorV1) => {
      updateRefusals.push(error);
    },
    /** The next update applies on the host, but its answer is lost in transport. */
    loseUpdate: () => {
      loseUpdate += 1;
    },
    /** The next update applies on the host, but its answer waits until the returned function runs. */
    holdUpdateAnswer(): () => void {
      let open!: () => void;
      updateApplied = false;
      updateAnswerGate = new Promise((resolve) => {
        open = resolve;
      });
      return () => {
        updateAnswerGate = undefined;
        open();
      };
    },
    updateApplied: () => updateApplied,
    failRetire: () => {
      failRetire += 1;
    },
  };
}

/** The program activation id a server successor message binds. */
function successorActivationId(bytes: Uint8Array): string {
  return (
    JSON.parse(new TextDecoder().decode(bytes)) as {
      binding: { program: { activationId: string } };
    }
  ).binding.program.activationId;
}

function release(ref: string): ProjectBrowserReleaseV1 {
  return { publicationRef: ref } as unknown as ProjectBrowserReleaseV1;
}

interface Lane {
  readonly history: ReturnType<typeof acceptedHistory>;
  readonly service: ProgramService;
  readonly reconciler: ProgramReconciler;
  readonly owner: ProgramActivations;
  readonly releases: Map<
    string,
    {
      readonly selector: Selector;
      readonly image: ProgramServerSourceImage;
      readonly host?: ProgramServerHostRef;
    }
  >;
  readonly retainedOnly: Set<string>;
  readonly host: Awaited<ReturnType<typeof servingHost>>;
  readonly image: ProgramServerSourceImage;
  readonly control: ReturnType<typeof controlledClient>;
  setActiveHost(key: string | null): void;
  /** Holds `resolveRetained` of one release until the returned function runs. */
  holdRetained(ref: string): () => void;
}

async function lane(
  options: {
    readonly recover?: boolean;
    readonly livePinWidth?: number;
    readonly verdictWaitMs?: number;
    /** Interposes on the reconciler the owner reads verdicts from. */
    readonly occurrenceVerdict?: (
      real: ProgramReconciler["occurrenceVerdict"],
    ) => ProgramReconciler["occurrenceVerdict"];
    /** Interposes on the saved-head reads the owner makes before moving a main. */
    readonly programs?: (real: ProgramService["open"]) => ProgramService["open"];
    readonly updateRetryMs?: number;
    readonly previewRetryLimitMs?: number;
    /** The describe's shared host (`describeHost`); without it the lane starts its own. */
    readonly host?: () => Promise<ServedV1>;
    /** The ID registry and durable store the service holds programs with. */
    readonly ids?: ProgramServicePorts["ids"];
    readonly store?: MemoryProgramStore<ProgramMaterialV1>;
    /** The owner's in-process end check. */
    readonly ended?: (programId: string) => ProgramDiagnostic | null;
    /** The owner's program references (`ProgramLifetimes.reference`). */
    readonly reference?: (programId: string) => () => void;
    readonly ownerOf?: (programId: string) => string | null;
    /** Every occurrence's client import roster, and the service's library ports. */
    readonly libraries?: Readonly<{
      roster: readonly string[];
      ports: Pick<ProgramServicePorts, "dependencies" | "hostAuthority" | "clientLibraries">;
    }>;
  } = {},
): Promise<Lane> {
  const history = acceptedHistory(options.libraries?.roster);
  history.accept(S1, APP);
  const service = createProgramService({
    ...options.libraries?.ports,
    ids: options.ids ?? permissiveProgramIdsForTest,
    store:
      options.store ??
      new MemoryProgramStore({
        projectId: PROJECT,
        material: programMaterialCodecV1(),
      }),
    history: history.port,
    dependencies:
      options.libraries?.ports.dependencies ?? (async () => ({ dependsOn: () => false })),
  });
  const reconciler = createProgramReconciler({ service, history: history.port });
  history.subscribe(reconciler.observe);
  const { host, image } = await (options.host?.() ??
    servedV1(options.livePinWidth === undefined ? {} : { livePinWidth: options.livePinWidth }));
  const control = controlledClient(host.port());
  const releases: Lane["releases"] = new Map([["current", { selector: S1, image }]]);
  const retainedOnly = new Set<string>();
  const retainedHolds = new Map<string, Promise<void>>();
  let activeHost: string | null = HOST.key;
  const owner = createProgramActivations({
    reconciler:
      options.occurrenceVerdict === undefined
        ? reconciler
        : {
            activationBasis: reconciler.activationBasis,
            status: reconciler.status,
            observeChanges: reconciler.observeChanges,
            occurrenceVerdict: options.occurrenceVerdict(reconciler.occurrenceVerdict),
          },
    programs:
      options.programs === undefined
        ? service
        : {
            open: options.programs((id) => service.open(id)),
            ended: service.ended,
            programBasisAt: service.programBasisAt,
          },
    ...(options.verdictWaitMs === undefined ? {} : { verdictWaitMs: options.verdictWaitMs }),
    ...(options.updateRetryMs === undefined ? {} : { updateRetryMs: options.updateRetryMs }),
    ...(options.previewRetryLimitMs === undefined
      ? {}
      : { previewRetryLimitMs: options.previewRetryLimitMs }),
    history: history.port,
    // Streamed candidates assemble against the lane's accepted source, as a save does.
    releases: {
      // A release in `retainedOnly` is a recent promotion, not the active one: only rebinds judge it.
      async resolve(page) {
        const at = retainedOnly.has(page.publicationRef)
          ? undefined
          : releases.get(page.publicationRef);
        return at === undefined
          ? null
          : {
              selector: at.selector,
              host: at.host ?? HOST,
              // These Program cases read no styles, so no release publication.
              publication: undefined as never,
              serverImage: async () => at.image,
            };
      },
      async resolveRetained(page) {
        await retainedHolds.get(page.publicationRef);
        const at = releases.get(page.publicationRef);
        return at === undefined
          ? null
          : {
              selector: at.selector,
              host: at.host ?? HOST,
              // These Program cases read no styles, so no release publication.
              publication: undefined as never,
              serverImage: async () => at.image,
            };
      },
      activeHostKey: () => activeHost,
    },
    host: control.client,
    ...(options.ended === undefined ? {} : { ended: options.ended }),
    ...(options.reference === undefined ? {} : { reference: options.reference }),
    ...(options.ownerOf === undefined ? {} : { ownerOf: options.ownerOf }),
  });
  if (options.recover !== false) expect(await reconciler.recover()).toEqual([]);
  return {
    history,
    service,
    reconciler,
    owner,
    releases,
    retainedOnly,
    host,
    image,
    control,
    setActiveHost: (key) => {
      activeHost = key;
    },
    holdRetained(ref) {
      let open!: () => void;
      retainedHolds.set(
        ref,
        new Promise((resolve) => {
          open = resolve;
        }),
      );
      return () => {
        retainedHolds.delete(ref);
        open();
      };
    },
  };
}

async function created(service: ProgramService, programId: string, path: string, source: string) {
  const result = await service.create({ programId, files: [{ path, source }] });
  if (result.kind !== "saved") throw new Error(`create refused: ${JSON.stringify(result)}`);
  return result.revision;
}

/** An open with the page's bounded wait, so a program's first activation at an occurrence requalifies it. */
async function opened(owner: ProgramActivations, browserClientId: string, programId = "demo") {
  const result = await owner.open({
    interpreted: NO_RECORD,
    programId,
    release: release("current"),
    browserClientId,
    waitMs: 5_000,
  });
  if (!result.ok) throw new Error(`open refused: ${JSON.stringify(result.diagnostics)}`);
  return result;
}

const entryOf = (material: ProgramMaterialV1, name = "greet") =>
  material.serverEntries.find((entry) => entry.localName === name)!.entryId;

const refusedCall = (code: string, reason: string) => ({
  ok: false,
  error: expect.objectContaining({ origin: "refusal", code, reason }),
});

/**
 * An application record store outside the host: rows a committed server call wrote. A program
 * activation's loss (and the reset of its module state) never reaches them.
 */
async function rowStore() {
  const rows: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      if (request.method === "POST") rows.push(body);
      response.end(JSON.stringify(rows));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/rows`;
  return {
    rows,
    /** Module state `count`, and the rows the store holds read through the same activation. */
    source: (tag: string) =>
      "let count = 0;\n" +
      `export async function save(text: string) { "use server"; count += 1; await fetch(${JSON.stringify(url)}, { method: "POST", body: text }); return count; }\n` +
      `export async function rows() { "use server"; const response = await fetch(${JSON.stringify(url)}); return "${tag}:" + count + ":" + await response.text(); }\n` +
      `export default function Panel() { return <button onClick={() => { save("x"); rows(); }}>go</button>; }\n`,
  };
}

describe("Program activation open is gated by the reconciler", () => {
  const shared = describeHost();
  it("refuses pending, stale, lagging and suspended opens with codes and activates nothing", async () => {
    const { history, service, reconciler, owner, releases, image, control } = await lane({
      host: shared,
      recover: false,
    });
    const revision = await created(service, "demo", MAIN, panel("v1"));

    expect(
      await owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c1",
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: { params: { reason: "recovery-pending" } },
        },
      ],
    });
    await reconciler.recover();

    // A release that is not the gateway's active one must reload.
    expect(
      await owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("unknown"),
        browserClientId: "c1",
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
          repair: { id: "reload-current-release", params: { reason: "image-not-current" } },
        },
      ],
    });
    // The active release while newer source is not promoted yet retries, once the head qualified at S2.
    history.accept(S2, APP);
    await reconciler.idle();
    expect(
      await owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c1",
        waitMs: 5_000,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: {
            id: "retry-after",
            params: {
              reason: "release-pending",
              acceptedRecordId: S2.acceptedRecordId,
            },
          },
        },
      ],
    });

    // Suspended against the current source: the head stays, activation refuses.
    const badge = await created(service, "badge", BADGE, BADGE_SOURCE);
    history.accept(selector("c"), {});
    await reconciler.idle();
    releases.set("current", { selector: selector("c"), image });
    // The activation requalifies the head there and refuses with the re-admission's own code.
    const suspended = await owner.open({
      interpreted: NO_RECORD,
      programId: "badge",
      release: release("current"),
      browserClientId: "c1",
      waitMs: 5_000,
    });
    expect(suspended.ok ? [] : suspended.diagnostics.map((row) => row.code)).toEqual([
      "KST_PROGRAM_SUSPENDED",
      "KST_UNRESOLVED_IMPORT",
    ]);
    await reconciler.eligibility("demo", { waitMs: 5_000, activate: true });
    expect(
      (await owner.status(["badge", "demo", "missing"])).map((row) => [
        row.programId,
        row.head,
        row.eligibility,
      ]),
    ).toEqual([
      ["badge", badge.revisionId, "suspended"],
      ["demo", revision.revisionId, "eligible"],
    ]);

    expect(control.counts).toEqual({ activate: 0, invoke: 0, retire: 0, update: 0 });
    expect(owner.inspect()).toEqual([]);
  });

  it("issues the client message for the eligible head against the delivered client image", async () => {
    const { service, owner } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const result = await opened(owner, "c1");
    const message = programSuccessorFacts(result.successor);
    expect(message.binding).toMatchObject({
      programRevisionId: revision.revisionId,
      activationId: result.activationId,
      clientReleaseImageId: CLIENT_IMAGE,
      acceptedSelector: S1,
    });
    expect(result.revisionId).toBe(revision.revisionId);
    // The client's cross-host row names the saved server entry it will call.
    expect(message.crossHostLinks.map((row) => row.entryId)).toEqual([entryOf(revision.material)]);
  });

  it("resolves a mount's page observations to the exact source basis of the record it was issued", async () => {
    const { service, owner } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const result = await opened(owner, "c1");
    const siteRosterId = programSuccessorFacts(result.successor).decoded.record.value.siteRosterId;
    if (siteRosterId === null) throw new Error("expected a client source roster");
    const ref = {
      activationId: result.activationId,
      programRevisionId: revision.revisionId,
      siteRosterId,
    };
    expect(owner.observationBasis(ref)).toEqual({
      kind: "program",
      programId: "demo",
      revisionId: revision.revisionId,
      sourceId: expect.stringMatching(/^b3:[0-9a-f]{32}$/u),
    });
    // Another roster, revision or activation is an unknown basis, never the nearest match.
    expect(
      owner.observationBasis({ ...ref, siteRosterId: `b3:${"0".repeat(32)}` }),
    ).toBeUndefined();
    expect(
      owner.observationBasis({ ...ref, programRevisionId: `mpr1_b3:${"0".repeat(32)}` }),
    ).toBeUndefined();
    expect(
      owner.observationBasis({ ...ref, activationId: "00000000-0000-4000-8000-000000000000" }),
    ).toBeUndefined();
  });

  it("refuses an open whose head moved while it ran, and releases what it started", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const r = await created(service, "demo", MAIN, panel("v1"));
    const open = control.hold();
    const pending = owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
    });
    await until(() => control.counts.activate === 1);
    const updated = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    expect(updated.kind).toBe("saved");
    open();
    expect(await pending).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: { id: "retry-after", params: { reason: "head-moved" } },
        },
      ],
    });
    expect(control.counts.retire).toBe(1);
    expect(owner.inspect()).toEqual([]);
  });
});

describe("a pinned revision open", () => {
  const shared = describeHost();
  it("issues exactly the named revision beside the head without moving the main, and refuses one the history lacks", async () => {
    const { service, owner } = await lane({ host: shared });
    const first = await created(service, "demo", MAIN, panel("v1"));
    const head = await opened(owner, "c1");
    const updated = await service.update({
      programId: "demo",
      expectedHead: first.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (updated.kind !== "saved") throw new Error("update refused");
    const pinned = await owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c2",
      revisionId: first.revisionId,
    });
    if (!pinned.ok) throw new Error(`pinned open refused: ${JSON.stringify(pinned.diagnostics)}`);
    expect(pinned.revisionId).toBe(first.revisionId);
    expect(programSuccessorFacts(pinned.successor).binding).toMatchObject({
      programRevisionId: first.revisionId,
      activationId: pinned.activationId,
      acceptedSelector: S1,
    });
    expect(pinned.activationId).not.toBe(head.activationId);
    const missing = await owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c2",
      revisionId: `mpr1_b3:${"e".repeat(32)}`,
    });
    expect(missing.ok).toBe(false);
  });

  it("completes a held call on R1 while the page moved to R2 and a new call reaches R2's server entry", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const first = await created(service, "demo", MAIN, panel("v1"));
    const r1 = await owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
      revisionId: first.revisionId,
    });
    if (!r1.ok) throw new Error(`R1 open refused: ${JSON.stringify(r1.diagnostics)}`);
    const resume = control.holdInvoke();
    const held = owner.call({
      activationId: r1.activationId,
      browserClientId: "c1",
      entryId: entryOf(first.material),
      args: ["ada"],
    });
    await until(() => control.counts.invoke === 1);

    // The selection moves to R2: the page opens R2 for the same client and calls through it.
    const updated = await service.update({
      programId: "demo",
      expectedHead: first.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (updated.kind !== "saved") throw new Error("update refused");
    const second = updated.revision;
    const r2 = await owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
      revisionId: second.revisionId,
    });
    if (!r2.ok) throw new Error(`R2 open refused: ${JSON.stringify(r2.diagnostics)}`);
    expect(r2.activationId).not.toBe(r1.activationId);
    expect(
      await owner.call({
        activationId: r2.activationId,
        browserClientId: "c1",
        entryId: entryOf(second.material),
        args: ["ada"],
      }),
    ).toEqual({ ok: true, value: "hi ada v2" });
    // The page releases R1 only after its call drained; the held call answers from R1.
    resume();
    expect(await held).toEqual({ ok: true, value: "hi ada v1" });
    await owner.release({ browserClientId: "c1", activationIds: [r1.activationId] });
    await until(() => owner.inspect().length === 1);
    expect(owner.inspect()).toEqual([
      expect.objectContaining({ revisionId: second.revisionId, state: "live" }),
    ]);
  });
});

describe("Program server activation sharing and routing", () => {
  const shared = describeHost();
  it("shares one server activation between racing opens of the same triple", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const open = control.hold();
    const racing = [
      owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c1",
      }),
      owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c2",
      }),
    ];
    // Both opens reference the one starting activation before the host answers.
    await until(() => owner.inspect()[0]?.clientActivationIds.length === 2);
    expect(control.counts.activate).toBe(1);
    open();
    const [a, b] = await Promise.all(racing);
    if (!a!.ok || !b!.ok) throw new Error("racing opens refused");
    const c = await opened(owner, "c1");
    expect(control.counts.activate).toBe(1);
    expect(owner.inspect()).toEqual([
      expect.objectContaining({
        programId: "demo",
        revisionId: revision.revisionId,
        state: "live",
        clientActivationIds: expect.arrayContaining([
          a.activationId,
          b.activationId,
          c.activationId,
        ]),
      }),
    ]);
    const entryId = entryOf(revision.material);
    for (const [client, mount] of [
      ["c1", a],
      ["c2", b],
      ["c1", c],
    ] as const) {
      expect(
        await owner.call({
          activationId: mount.activationId,
          browserClientId: client,
          entryId,
          args: ["ada"],
        }),
      ).toEqual({ ok: true, value: "hi ada v1" });
    }
  });

  it("routes only the owning browser client, and refuses a client-only program's call", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    await created(service, "card", CARD, CARD_SOURCE);
    const a = await opened(owner, "c1");
    const card = await opened(owner, "c1", "card");
    const entryId = entryOf(revision.material);
    expect(entryId).toMatch(/^server:karst-programs\/demo\/Main\.tsx#greet@b3:[0-9a-f]{32}$/u);

    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c2", entryId, args: [] }),
    ).toMatchObject({
      ok: false,
      error: {
        origin: "refusal",
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        reason: "unknown-activation",
        repair: { id: "readmit-program" },
      },
    });
    expect(
      await owner.call({
        activationId: card.activationId,
        browserClientId: "c1",
        entryId,
        args: [],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"));
    // A client-only program starts no server activation.
    expect(control.counts.activate).toBe(1);
    expect(owner.inspect().map((row) => row.programId)).toEqual(["demo"]);
    // An entry the activation does not publish refuses on the host.
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: `${entryId}x`,
        args: [],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"));
  });

  it("keeps an old client on its revision while a new client reaches the changed server function", async () => {
    const { service, owner } = await lane({ host: shared });
    const r = await created(service, "demo", MAIN, panel("v1"));
    const old = await opened(owner, "c1");
    const updated = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (updated.kind !== "saved") throw new Error(JSON.stringify(updated));
    const t = updated.revision;
    const fresh = await opened(owner, "c2");
    expect(fresh.revisionId).toBe(t.revisionId);

    const oldEntry = entryOf(r.material);
    const newEntry = entryOf(t.material);
    expect(newEntry).not.toBe(oldEntry);
    expect(
      await owner.call({
        activationId: old.activationId,
        browserClientId: "c1",
        entryId: oldEntry,
        args: ["ada"],
      }),
    ).toEqual({ ok: true, value: "hi ada v1" });
    expect(
      await owner.call({
        activationId: fresh.activationId,
        browserClientId: "c2",
        entryId: newEntry,
        args: ["ada"],
      }),
    ).toEqual({ ok: true, value: "hi ada v2" });
    // Each client reaches only its own revision's entries.
    expect(
      await owner.call({
        activationId: old.activationId,
        browserClientId: "c1",
        entryId: newEntry,
        args: ["ada"],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"));
    expect(
      owner
        .inspect()
        .map((row) => row.revisionId)
        .sort(),
    ).toEqual([r.revisionId, t.revisionId].sort());
  });

  it("hosts a program server entry on an image without a server function of its own", async () => {
    const { service, owner, releases, host } = await lane();
    const revision = await created(service, "demo", MAIN, panel("v1"));
    // No module projection at all: routes.json names no server modules, packages or tables.
    const bare = await host.publish("v0", null);
    // Promoted, the image runs no Worker until a program activation starts one.
    await host.host.activate("v0");
    releases.set("current", { selector: S1, image: bare });
    const [a, b] = await Promise.all([opened(owner, "c1"), opened(owner, "c2")]);
    // Concurrent opens share one activation and one Worker start.
    expect(owner.inspect()).toEqual([
      expect.objectContaining({ sourceReleaseImageId: bare.releaseImageId }),
    ]);
    expect([...owner.inspect()[0]!.clientActivationIds].sort()).toEqual(
      [a.activationId, b.activationId].sort(),
    );
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material),
        args: ["bare"],
      }),
    ).toEqual({ ok: true, value: "hi bare v1" });
  });

  it("keeps a predecessor image's activation until its last client leaves, then the image drains", async () => {
    const { history, service, reconciler, owner, releases, host, image } = await lane();
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const old = await opened(owner, "c1");

    // New source is accepted and promoted to image v2 on the same host.
    const next = await host.publish("v2");
    await host.host.activate("v2");
    history.accept(S2, APP);
    await reconciler.idle();
    releases.set("current", { selector: S2, image: next });
    const fresh = await opened(owner, "c2");
    expect(
      owner
        .inspect()
        .map((row) => row.sourceReleaseImageId)
        .sort(),
    ).toEqual([image.releaseImageId, next.releaseImageId].sort());

    // v1 serves no request, but its activation keeps it past the disposal wait.
    await new Promise((resolve) => setTimeout(resolve, DRAIN_MS * 2));
    expect(host.held()).toEqual(["v1", "v2"]);
    expect(
      await owner.call({
        activationId: old.activationId,
        browserClientId: "c1",
        entryId,
        args: ["old"],
      }),
    ).toEqual({ ok: true, value: "hi old v1" });

    await owner.releaseClient("c1");
    await until(() => host.held().length === 1);
    expect(host.held()).toEqual(["v2"]);
    expect(
      await owner.call({
        activationId: fresh.activationId,
        browserClientId: "c2",
        entryId,
        args: ["new"],
      }),
    ).toEqual({ ok: true, value: "hi new v1" });
  });
});

// A source edit does not reset a live mount. At the rebind after the reveal, the owner
// judges each activation against the successor's occurrence and moves its server route.
describe("Program rebind across a source edit", () => {
  /**
   * New accepted source S2, promoted as release "next" on image v2 of the same host. With the
   * default server modules v2 is an unchanged-execution alias of v1's generation; other modules
   * give it a generation of its own.
   */
  async function promoteNext(
    active: Lane,
    app: Readonly<Record<string, string>> = APP,
    at: Selector = S2,
    modules?: Readonly<Record<string, string>>,
  ) {
    const next = await active.host.publish("v2", modules);
    await active.host.host.activate("v2");
    active.history.accept(at, app);
    await active.reconciler.idle();
    active.releases.set("next", { selector: at, image: next });
    return next;
  }

  it("rebinds a live activation whose running revision is qualified at the successor, and refuses with codes otherwise", async () => {
    const active = await lane();
    const { service, owner, reconciler } = active;
    const r = await created(service, "demo", MAIN, panel("v1"));
    await created(service, "badge", BADGE, BADGE_SOURCE);
    const a = await opened(owner, "c1");
    const badge = await opened(owner, "c1", "badge");
    const next = await promoteNext(active);

    // Ownership: another client's or an unknown activation is not judged.
    expect(
      await owner.rebind({
        browserClientId: "c2",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "unknown-activation" } },
        },
      ],
    });
    // A successor that is not the gateway's retained release is never judged.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("gone"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
          repair: {
            id: "reload-current-release",
            params: { reason: "image-not-current", programId: "demo" },
          },
        },
      ],
    });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: badge.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });

    // A source edit that removes the roster export badge imports: only that mount is refused.
    active.history.accept(selector("c"), {});
    await reconciler.idle();
    active.releases.set("next", { selector: selector("c"), image: next });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: badge.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_SUSPENDED",
          repair: {
            params: {
              reason: "program-suspended",
              programId: "badge",
              acceptedRecordId: selector("c").acceptedRecordId,
            },
          },
        },
        { code: "KST_UNRESOLVED_IMPORT" },
      ],
    });

    // The saved head moved past the running revision: the mount is judged for its own revision.
    const updated = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (updated.kind !== "saved") throw new Error(JSON.stringify(updated));
    await reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
  });

  it("stops a mount needing a successor with KST_PROGRAM_ACTIVATION_NOT_READY at the reveal, which writes the successor the mount reopens on", async () => {
    const active = await lane();
    const { service, owner, reconciler } = active;
    // The application exports a live constant the program reads.
    const L = selector("e");
    active.history.accept(L, { ...APP, "src/limits.ts": "export const LIMIT = 3;\n" });
    active.releases.set("current", { selector: L, image: active.image });
    const LIMITS = "karst-programs/limits/Main.tsx";
    const r = await created(
      service,
      "limits",
      LIMITS,
      `import { LIMIT } from "../../src/limits";\nexport default function Panel() { return <b>{String(LIMIT)}</b>; }\n`,
    );
    const a = await opened(owner, "c1", "limits");
    // The edit makes LIMIT a function: the program's call ABI changes, its source does not.
    await promoteNext(active, {
      ...APP,
      "src/limits.ts": "export function LIMIT() { return 3; }\n",
    });
    expect(await service.history("limits")).toHaveLength(1);
    // The reveal is the head's activation: not KST_PROGRAM_SUSPENDED, which would offer a repair.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: {
            id: "retry-after",
            params: {
              reason: "successor-pending",
              programId: "limits",
              acceptedRevisionId: S2.acceptedRevisionId,
              acceptedRecordId: S2.acceptedRecordId,
            },
          },
        }),
      ],
    });
    await reconciler.idle();
    const head = (await service.open("limits"))!.head;
    expect(head).toMatchObject({
      baseRevisionId: r.revisionId,
      admittedAgainst: S2,
      origin: "requalification",
      material: { modules: r.material.modules },
    });
    // The page's status read (writing nothing) shows the new head; the stopped mount reopens on it.
    expect(await owner.status(["limits"])).toMatchObject([
      { head: head.revisionId, eligibility: "eligible" },
    ]);
    const reopened = await owner.open({
      interpreted: NO_RECORD,
      programId: "limits",
      release: release("next"),
      browserClientId: "c1",
      waitMs: 5_000,
    });
    if (!reopened.ok) throw new Error(JSON.stringify(reopened.diagnostics));
    expect(await service.history("limits")).toHaveLength(2);
  });

  it("judges a mount behind the saved head for its own revision, writing nothing", async () => {
    const active = await lane();
    const { service, owner, reconciler } = active;
    const r = await created(service, "badge", BADGE, BADGE_SOURCE);
    const a = await opened(owner, "c1", "badge");
    // The head no longer imports the application's badge; the mount still runs R, which does.
    const t = await service.update({
      programId: "badge",
      expectedHead: r.revisionId,
      files: [{ path: BADGE, source: "export default function Panel() { return <i>t</i>; }\n" }],
    });
    if (t.kind !== "saved") throw new Error(JSON.stringify(t));
    await reconciler.eligibility("badge", { waitMs: 1_000, activate: true });

    // An edit outside R's roster: R qualifies there, so the mount survives the reveal.
    const next = await promoteNext(active);
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    // An edit removing the export R imports: refused for R, although the head qualifies there.
    const C = selector("c");
    active.history.accept(C, {});
    await reconciler.idle();
    active.releases.set("next", { selector: C, image: next });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_SUSPENDED",
          repair: { params: { revisionId: r.revisionId, acceptedRecordId: C.acceptedRecordId } },
        },
        { code: "KST_UNRESOLVED_IMPORT" },
      ],
    });
    await reconciler.eligibility("badge", { waitMs: 5_000, activate: true });
    expect(await owner.status(["badge"])).toMatchObject([
      { head: t.revision.revisionId, eligibility: "eligible" },
    ]);
    // Nothing was recorded for R: requalification of a non-head revision writes nothing.
    expect(
      await service.compatibilityFor({ programId: "badge", revisionId: r.revisionId, selector: C }),
    ).toBeNull();
    expect(
      await service.compatibilityFor({
        programId: "badge",
        revisionId: r.revisionId,
        selector: S2,
      }),
    ).toBeNull();
  });

  it("a rebind waits for a verdict that is not prepared yet, and refuses KST_PROGRAM_ACTIVATION_NOT_READY when the bound passes", async () => {
    let withheld = true;
    const active = await lane({
      verdictWaitMs: 150,
      occurrenceVerdict: (real) => async (programId, at, revision) =>
        withheld ? null : real(programId, at, revision),
    });
    const { service, owner, image } = active;
    await created(service, "demo", MAIN, panel("v1"));
    const a = await opened(owner, "c1");
    const next = await promoteNext(active);

    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ACTIVATION_NOT_READY",
          repair: {
            id: "retry-after",
            params: { reason: "compatibility-pending", acceptedRecordId: S2.acceptedRecordId },
          },
        },
      ],
    });
    expect(owner.inspect()).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: image.releaseImageId,
        clientActivationIds: [a.activationId],
      }),
    ]);

    // Settled within the bound: the next reconciler change report re-reads the verdict.
    const waiting = owner.rebind({
      browserClientId: "c1",
      activationId: a.activationId,
      successor: release("next"),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    withheld = false;
    await created(service, "card", CARD, CARD_SOURCE);
    expect(await waiting).toEqual({ ok: true });
    expect(
      owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => row.sourceReleaseImageId),
    ).toEqual([next.releaseImageId]);
  });

  it("rekeys the route's activation to an alias image in place, keeping its module state for every client", async () => {
    const active = await lane();
    const { service, owner, host, control } = active;
    const store = await rowStore();
    const revision = await created(service, "demo", MAIN, store.source("r"));
    const save = entryOf(revision.material, "save");
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: save,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: 1 });
    const before = owner.inspect()[0]!.serverActivationId;
    const next = await promoteNext(active);

    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    // One host update of the same activation; nothing activated, nothing retired.
    expect(control.counts).toMatchObject({ activate: 1, update: 1, retire: 0 });
    expect(owner.inspect()).toEqual([
      expect.objectContaining({
        serverActivationId: before,
        role: "main",
        sourceReleaseImageId: next.releaseImageId,
        clientActivationIds: [a.activationId, b.activationId],
      }),
    ]);
    // The module state survived; b shares the moved activation before and after its own rebind.
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId: save,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: 2 });
    expect(
      await owner.rebind({
        browserClientId: "c2",
        activationId: b.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(control.counts).toMatchObject({ activate: 1, update: 1, retire: 0 });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: save,
        args: ["c"],
      }),
    ).toEqual({ ok: true, value: 3 });
    expect(owner.routeResets()).toEqual([]);
    // The predecessor image's hold moved with the activation: v1 drains.
    await until(() => host.held().length === 1);
    expect(host.held()).toEqual(["v2"]);
    expect(store.rows).toEqual(["a", "b", "c"]);
  });

  it("a rekey the host refuses (KST_PROGRAM_SERVER_UPDATE_REFUSED image-mismatch) claims a fresh activation and records the reset", async () => {
    const active = await lane();
    const { service, owner, host, image, control } = active;
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const lost = owner.inspect()[0]!.serverActivationId;
    // Other server modules: v2 runs on a generation of its own, so it is no alias of a's.
    const next = await promoteNext(active, APP, S2, {
      "app/main.js": "export function tag() { return 2; }\n",
    });

    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    // The fresh activation on the same host process names the record that process still runs as
    // its basis and carries no unit it already holds.
    const first = decodeNfSuccessorV1(control.activations[0]!, { verify: "stored" });
    const second = decodeNfSuccessorV1(control.activations[1]!, { verify: "stored" });
    expect(first.basis).toBeNull();
    expect(first.units.length).toBe(first.record.value.units.length);
    expect(second.basis).toBe(first.record.id);
    expect(second.units).toEqual([]);
    const fresh = owner
      .inspect()
      .find((row) => row.sourceReleaseImageId === next.releaseImageId)!.serverActivationId;
    expect(owner.routeResets()).toEqual([
      {
        activationId: a.activationId,
        programId: "demo",
        lostServerActivationId: lost,
        serverActivationId: fresh,
        diagnostic: expect.objectContaining({
          code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
          repair: {
            id: "readmit-program",
            params: expect.objectContaining({
              reason: "image-mismatch",
              activationId: lost,
              detail: next.releaseImageId,
            }),
          },
        }),
      },
    ]);
    const routes = () =>
      Object.fromEntries(
        owner
          .inspect()
          .filter((row) => row.state !== "gone")
          .map((row) => [row.sourceReleaseImageId, [...row.clientActivationIds].sort()]),
      );
    expect(routes()).toEqual({
      [image.releaseImageId]: [b.activationId],
      [next.releaseImageId]: [a.activationId],
    });
    // Not a new activation: the client keeps its id and revision, and reaches the new image's host activation.
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a v1" });
    expect(control.counts.retire).toBe(0);

    // The second client moves to the same shared activation; the predecessor retires and drains.
    expect(
      await owner.rebind({
        browserClientId: "c2",
        activationId: b.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(control.counts.activate).toBe(2);
    await until(() => control.counts.retire === 1 && host.held().length === 1);
    expect(host.held()).toEqual(["v2"]);
    expect(routes()).toEqual({ [next.releaseImageId]: [a.activationId, b.activationId].sort() });
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: "hi b v1" });
    // Rebinding to the image it already runs on changes nothing.
    expect(
      await owner.rebind({
        browserClientId: "c2",
        activationId: b.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    // b joined the successor's activation of its revision: no second rekey was attempted, but b's
    // module state on the predecessor is gone too, recorded with the host's refusal.
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    expect(owner.routeResets()).toEqual(
      [a.activationId, b.activationId].map((activationId) => ({
        activationId,
        programId: "demo",
        lostServerActivationId: lost,
        serverActivationId: fresh,
        diagnostic: expect.objectContaining({
          code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
          repair: {
            id: "readmit-program",
            params: expect.objectContaining({
              reason: "image-mismatch",
              activationId: lost,
              detail: next.releaseImageId,
            }),
          },
        }),
      })),
    );
  });

  it("advances the rekeyed activation for a mount that updates before it rebinds, keeping its module state", async () => {
    const active = await lane();
    const { service, owner, control, reconciler } = active;
    const store = await rowStore();
    const r = await created(service, "demo", MAIN, store.source("r"));
    const save = entryOf(r.material, "save");
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: save,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: 1 });
    const shared = owner.inspect()[0]!.serverActivationId;
    const next = await promoteNext(active);
    // a's rebind moves the shared activation to v2; b is still bound to v1's release.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(control.counts).toMatchObject({ activate: 1, update: 1 });

    const t = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: store.source("t") }],
    });
    if (t.kind !== "saved") throw new Error(JSON.stringify(t));
    await reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    const issued = await owner.update({
      interpreted: NO_RECORD,
      browserClientId: "c2",
      activationId: b.activationId,
    });
    expect(issued).toMatchObject({ ok: true, revisionId: t.revision.revisionId });
    // b's route followed in place on v2; no fresh main started on v1.
    await until(() => control.counts.activate === 2);
    expect(control.counts.update).toBe(2);
    const main = owner.inspect().find((row) => row.role === "main" && row.state !== "gone")!;
    expect(main).toMatchObject({
      serverActivationId: shared,
      sourceReleaseImageId: next.releaseImageId,
      revisionId: t.revision.revisionId,
    });
    expect(
      await owner.updated({
        browserClientId: "c2",
        activationId: b.activationId,
        revisionId: t.revision.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId: save,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: 2 });
    expect(owner.routeResets()).toEqual([]);
    expect(store.rows).toEqual(["a", "b"]);
  });

  it("a lost rekey answer resets the mount's module state (KST_PROGRAM_DISPATCH_REFUSED); the rows its calls wrote stay readable", async () => {
    const active = await lane();
    const { service, owner, control } = active;
    const store = await rowStore();
    const revision = await created(service, "demo", MAIN, store.source("r"));
    const a = await opened(owner, "c1");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material, "save"),
        args: ["before"],
      }),
    ).toEqual({ ok: true, value: 1 });
    const lost = owner.inspect()[0]!.serverActivationId;
    const next = await promoteNext(active);
    control.loseUpdate();
    // The host may run the activation on either image now: it is dropped and retired, and the
    // rebind claims a fresh one on the successor.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    await until(() => control.counts.retire === 1);
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    const fresh = owner.inspect().filter((row) => row.state !== "gone");
    expect(fresh).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: next.releaseImageId,
        clientActivationIds: [a.activationId],
      }),
    ]);
    expect(owner.routeResets()).toEqual([
      {
        activationId: a.activationId,
        programId: "demo",
        lostServerActivationId: lost,
        serverActivationId: fresh[0]!.serverActivationId,
        diagnostic: expect.objectContaining({
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: {
            id: "readmit-program",
            params: { reason: "retired-activation", activationId: a.activationId, entryId: null },
          },
        }),
      },
    ]);
    // Fresh module state; the committed row is still there.
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material, "rows"),
        args: [],
      }),
    ).toEqual({ ok: true, value: 'r:0:["before"]' });
  });

  it("refuses an unqualified, foreign or non-current rebind and keeps the route", async () => {
    const active = await lane();
    const { service, owner, image, reconciler } = active;
    const r = await created(service, "demo", MAIN, panel("v1"));
    await created(service, "card", CARD, CARD_SOURCE);
    const a = await opened(owner, "c1");
    const card = await opened(owner, "c1", "card");
    const next = await promoteNext(active);

    expect(
      await owner.rebind({
        browserClientId: "c2",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "unknown-activation" } },
        },
      ],
    });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("gone"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
          repair: { params: { reason: "image-not-current" } },
        },
      ],
    });
    // A client-only program rebinds with no server route to move.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: card.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });

    const updated = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (updated.kind !== "saved") throw new Error(JSON.stringify(updated));
    await reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    expect(owner.inspect()).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: image.releaseImageId,
        clientActivationIds: [a.activationId],
        state: "live",
      }),
    ]);
    // A mount behind the saved head rebinds on its own revision's verdict.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(owner.inspect().filter((row) => row.state !== "gone")).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: next.releaseImageId,
        revisionId: r.revisionId,
        clientActivationIds: [a.activationId],
      }),
    ]);
  });

  it("rebinds a server-entry mount to an accepted successor nothing prepared", async () => {
    const active = await lane();
    const { service, owner, history, reconciler, host, control } = active;
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const a = await opened(owner, "c1");
    const next = await host.publish("v2");
    await host.host.activate("v2");
    history.accept(S2, APP);
    await reconciler.idle();
    active.releases.set("next", { selector: S2, image: next });

    // The server successor is issued from the occurrence the rebind judged.
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(
      owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => row.sourceReleaseImageId),
    ).toEqual([next.releaseImageId]);
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material),
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a v1" });
    // v2 aliases v1's generation: the activation was rekeyed in place, its successor issued there too.
    expect(control.counts).toMatchObject({ activate: 1, update: 1 });
  });

  it("refuses KST_PROGRAM_MOUNT_NOT_REBOUND successor-unavailable when the judged occurrence no longer loads at issuance", async () => {
    const GHOST = selector("e");
    let judged: ProgramRevisionId | undefined;
    const active = await lane({
      occurrenceVerdict: (real) => async (programId, at, revision) =>
        at.acceptedRecordId === GHOST.acceptedRecordId
          ? {
              programId,
              revisionId: judged!,
              selector: at,
              verdict: "qualified",
              diagnostics: [],
              settled: false,
            }
          : real(programId, at, revision),
    });
    const { service, owner, host, image } = active;
    judged = (await created(service, "demo", MAIN, panel("v1"))).revisionId;
    const a = await opened(owner, "c1");
    active.releases.set("ghost", { selector: GHOST, image: await host.publish("v2") });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("ghost"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_NOT_REBOUND",
          fault: "system",
          repair: {
            id: "readmit-program",
            params: {
              reason: "successor-unavailable",
              programId: "demo",
              activationId: a.activationId,
            },
          },
        },
      ],
    });
    expect(owner.inspect()).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: image.releaseImageId,
        clientActivationIds: [a.activationId],
        state: "live",
      }),
    ]);
  });

  it("never writes the predecessor release back when a call re-establishes a route while a rebind moves it", async () => {
    const active = await lane();
    const { service, owner, control } = active;
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    // The host forgets the route: the next call re-establishes it, resolving the page's release,
    // which now names another host process (a replaced host) the call would move to.
    expect(
      await control.base.retire(HOST, { activationId: owner.inspect()[0]!.serverActivationId }),
    ).toEqual({ ok: true });
    const HOST2: ProgramServerHostRef = Object.freeze({
      key: "host-2",
      origin: "http://program-host-2.test",
      token: TOKEN,
    });
    control.alias(HOST2.origin, active.host.port());
    active.releases.set("current", { selector: S1, image: active.image, host: HOST2 });
    const held = active.holdRetained("current");
    const calling = owner.call({
      activationId: a.activationId,
      browserClientId: "c1",
      entryId,
      args: ["a"],
    });
    await until(() => control.counts.invoke === 1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Meanwhile the page reveals a successor and the route moves there.
    const next = await promoteNext(active);
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    held();
    expect(await calling).toEqual({ ok: true, value: "hi a v1" });
    // Successors issued for the mount name the successor's occurrence, not the predecessor's.
    const begun = await owner.streams.begin({
      programId: "demo",
      expectedHead: revision.revisionId,
    });
    if (!begun.ok) throw new Error(JSON.stringify(begun));
    const assembled = await assembleProgram(
      {
        programId: "demo",
        files: [{ path: MAIN, source: panel("v1").replace('greet("ada")', 'greet("eve")') }],
        selector: S2,
      },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history: active.history.port,
        dependencies: { dependsOn: () => false },
      },
    );
    if (!assembled.ok) throw new Error(JSON.stringify(assembled));
    await owner.streams.candidate({ streamId: begun.streamId, material: assembled.material });
    const streamed = await owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    if (!streamed.ok || streamed.kind !== "streamed") throw new Error(JSON.stringify(streamed));
    expect(programSuccessorFacts(streamed.successor).binding.acceptedSelector).toEqual(S2);
    expect(await owner.streams.end({ streamId: begun.streamId, outcome: "abandoned" })).toEqual({
      ok: true,
      outcome: "abandoned",
    });
    const live = () => owner.inspect().filter((row) => row.state !== "gone");
    expect(live()).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: next.releaseImageId,
        clientActivationIds: [a.activationId],
      }),
    ]);
    // A later loss re-establishes on the successor's image: the client's release stayed the rebind's.
    expect(
      await control.base.retire(HOST, { activationId: live()[0]!.serverActivationId }),
    ).toEqual({ ok: true });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: "hi b v1" });
    expect(live()).toEqual([
      expect.objectContaining({ sourceReleaseImageId: next.releaseImageId }),
    ]);
  });

  it("refuses a rebind with KST_PROGRAM_HEAD_CONFLICT at once for a program that no longer exists", async () => {
    const active = await lane({ occurrenceVerdict: () => async () => "missing" });
    await created(active.service, "demo", MAIN, panel("v1"));
    const a = await opened(active.owner, "c1");
    await promoteNext(active);
    const started = Date.now();
    expect(
      await active.owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PROGRAM_HEAD_CONFLICT", repair: { params: { reason: "missing" } } },
      ],
    });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("rebinds across two quick edits: an occurrence newest-wins abandoned is prepared on demand", async () => {
    const active = await lane();
    const { service, owner, history, reconciler, host, control } = active;
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    const v2 = await host.publish("v2");
    const v3 = await host.publish("v3");
    await host.host.activate("v2");
    // S3 overtakes S2 before S2's preparation runs; S2 is promoted, then S3 while the page installs S2.
    history.accept(S2, APP);
    history.accept(selector("c"), APP);
    await reconciler.idle();
    expect(await reconciler.preparedVerdict("demo", S2)).toBeNull();
    active.releases.set("s2", { selector: S2, image: v2 });
    active.releases.set("s3", { selector: selector("c"), image: v3 });
    active.retainedOnly.add("s2");

    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("s2"),
      }),
    ).toEqual({ ok: true });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["s2"],
      }),
    ).toEqual({ ok: true, value: "hi s2 v1" });
    // Then the S3 reveal rebinds too; both predecessors drain.
    await host.host.activate("v3");
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("s3"),
      }),
    ).toEqual({ ok: true });
    // Each image aliases the generation: one activation rekeyed twice, and both predecessors drain.
    expect(control.counts).toMatchObject({ activate: 1, update: 2, retire: 0 });
    await until(() => host.held().length === 1);
    expect(host.held()).toEqual(["v3"]);
    expect(
      owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => row.sourceReleaseImageId),
    ).toEqual([v3.releaseImageId]);
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["s3"],
      }),
    ).toEqual({ ok: true, value: "hi s3 v1" });
    // A retained, non-active release is judged for rebinds only; an open there reloads.
    expect(
      await owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("s2"),
        browserClientId: "c2",
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
          repair: { params: { reason: "image-not-current" } },
        },
      ],
    });
  });
});

describe("Program client library serving", () => {
  const shared = describeHost();
  it("serves the closure issued for the revision the page runs after newer records evict its record (BUGS #1501)", async () => {
    const wild = await wildLibrary();
    const roster = ["wild", WILD_ADDON];
    const authorities = wild.authorities();
    const ids = { ...wild.partition.libraryIds, ...(await wild.extensionFor([])).libraryIds };
    const { service, reconciler, owner } = await lane({
      host: shared,
      libraries: {
        roster,
        ports: {
          dependencies: async () => ({ dependsOn: (specifier) => Object.hasOwn(ids, specifier) }),
          hostAuthority: async () => ({
            clientLibraryId: WILD_BASE_LIBRARY.hash,
            clientEcosystem: new Map(Object.entries(ids)),
            serverModules: {},
          }),
          clientLibraries: (specifiers, _loaded, relink) =>
            programClientLibrariesForV1(authorities, specifiers, relink),
        },
      },
    });
    const running = await created(
      service,
      "demo",
      MAIN,
      'import { marker } from "wild";\nexport default function Panel() { return <p>{String(marker.instance)}</p>; }\n',
    );
    const mount = await opened(owner, "c1");
    // The page's image imports the addon, so the program's `wild` root is the page extension's.
    const { link, extension } = await wild.pageLink(roster);
    const root = libraryLinkRootUrls(link.bytes)!.get("wild")!;
    const bytes = libraryLinkModules(wild.partition, link, extension).find(
      (module) => module.url === root,
    )!.bytes;
    expect(programClientLibraryBytesV1(running.material.clientLibraries, root)).toBeUndefined();
    expect(owner.libraryModule!(root)).toEqual(bytes);
    // Four issued updates the page does not report, of revisions importing no library: the
    // running revision's record leaves the four kept.
    let head = running.revisionId;
    for (const tag of ["t1", "t2", "t3", "t4"]) {
      const saved = await service.update({
        programId: "demo",
        expectedHead: head,
        files: [
          { path: MAIN, source: `export default function Panel() { return <b>${tag}</b>; }\n` },
        ],
      });
      if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
      await reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
      expect(
        await owner.update({
          interpreted: NO_RECORD,
          browserClientId: "c1",
          activationId: mount.activationId,
        }),
      ).toMatchObject({ ok: true, revisionId: saved.revision.revisionId });
      head = saved.revision.revisionId;
    }
    expect(owner.libraryModule!(root)).toEqual(bytes);
  });
});

// Open mounts follow the saved head in place. The main server activation of an image
// updates in place; clients still on another revision are served by a straggler of it.
describe("Program head following", () => {
  const shared = describeHost();
  const EXTRA = "karst-programs/demo/extra.ts";
  const COUNTER = (tag: string, extra = false) =>
    (extra ? `import { mark } from "./extra";\n` : "") +
    "let count = 0;\n" +
    `export function bump() { "use server"; count += 1; return count; }\n` +
    `export function greet(name: string) { "use server"; return "hi " + name + " ${tag}"${extra ? " + mark()" : ""}; }\n` +
    `export default function Panel() { return <button onClick={() => { bump(); greet("ada"); }}>go</button>; }\n`;
  const KST_PROGRAM_SERVER_INIT_FAILED = Object.freeze({
    origin: "refusal" as const,
    name: "ProgramServerRuntimeError",
    message: "reverted",
    code: "KST_PROGRAM_SERVER_INIT_FAILED",
    fault: "user" as const,
    reason: "initialization-threw",
    repair: {
      id: "resubmit-program",
      params: {
        reason: "initialization-threw",
        activationId: "x",
        programRevisionId: "r",
        causeCode: null,
      },
    },
  });

  async function saved(
    active: Lane,
    from: { readonly revisionId: ProgramRevisionId },
    source: string,
    extra?: string,
  ) {
    const result = await active.service.update({
      programId: "demo",
      expectedHead: from.revisionId,
      files: [
        { path: MAIN, source },
        ...(extra === undefined ? [] : [{ path: EXTRA, source: extra }]),
      ],
    });
    if (result.kind !== "saved") throw new Error(JSON.stringify(result));
    await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    return result.revision;
  }
  const invoke = (active: Lane, client: string, activationId: string, entryId: string) =>
    active.owner.call({ activationId, browserClientId: client, entryId, args: [client] });
  const routes = (owner: ProgramActivations) =>
    owner
      .inspect()
      .filter((row) => row.state !== "gone")
      .map((row) => ({
        role: row.role,
        revisionId: row.revisionId,
        clients: [...row.clientActivationIds].sort(),
      }))
      .sort((left, right) =>
        `${left.role}${left.revisionId}`.localeCompare(`${right.role}${right.revisionId}`),
      );
  async function issuedFor(owner: ProgramActivations, client: string, activationId: string) {
    const result = await owner.update({
      interpreted: NO_RECORD,
      browserClientId: client,
      activationId,
    });
    if (!result.ok) throw new Error(`update refused: ${JSON.stringify(result.diagnostics)}`);
    return result;
  }
  const reported = (
    owner: ProgramActivations,
    client: string,
    activationId: string,
    revisionId: string,
  ) => owner.updated({ browserClientId: client, activationId, revisionId });

  it("updates the main in place; another R client moves to an R straggler, the requester stays until it reports", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const bump = entryOf(r.material, "bump");
    const greetR = entryOf(r.material, "greet");
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 1 });
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 2 });

    const t = await saved(active, r, COUNTER("v2"));
    // The changed server function is a new entry; the unchanged one keeps its content id.
    expect(entryOf(t.material, "bump")).toBe(bump);
    const greetT = entryOf(t.material, "greet");
    expect(greetT).not.toBe(greetR);

    const issued = await issuedFor(owner, "c1", a.activationId);
    expect(issued.revisionId).toBe(t.revisionId);
    // The same client activation, the mount's own client image and occurrence.
    expect(programSuccessorFacts(issued.successor).binding).toMatchObject({
      activationId: a.activationId,
      programRevisionId: t.revisionId,
      clientReleaseImageId: CLIENT_IMAGE,
      acceptedSelector: S1,
    });
    // One host update of the main, and one R straggler starting beside it for b.
    await until(() => control.counts.activate === 2);
    expect(control.counts.update).toBe(1);
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [a.activationId] },
      { role: "straggler", revisionId: r.revisionId, clients: [b.activationId] },
    ]);
    // b reaches R bodies on the straggler, whose module state starts fresh.
    expect(await invoke(active, "c2", b.activationId, greetR)).toEqual({
      ok: true,
      value: "hi c2 v1",
    });
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 1 });

    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    // The main kept its unchanged module state across the in-place update.
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 3 });
    expect(await invoke(active, "c1", a.activationId, greetT)).toEqual({
      ok: true,
      value: "hi c1 v2",
    });
    // A client of T never reaches an R body, nor an R client a T body.
    expect(await invoke(active, "c1", a.activationId, greetR)).toMatchObject(
      refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "superseded-entry"),
    );
    expect(await invoke(active, "c2", b.activationId, greetT)).toMatchObject(
      refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"),
    );

    // b follows too: no second host update, and the straggler retires with its last client.
    expect((await issuedFor(owner, "c2", b.activationId)).revisionId).toBe(t.revisionId);
    expect(await reported(owner, "c2", b.activationId, t.revisionId)).toEqual({ ok: true });
    await until(() => control.counts.retire === 1);
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [a.activationId, b.activationId].sort() },
    ]);
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 4 });
    // A new mount of the head joins the main.
    const c = await opened(owner, "c3");
    expect(await invoke(active, "c3", c.activationId, bump)).toEqual({ ok: true, value: 5 });
    expect(control.counts.activate).toBe(2);
  });

  it("binds each server function to the program module its import names when two modules export the name", async () => {
    const A = "karst-programs/demo/a.ts";
    const B = "karst-programs/demo/b.ts";
    // `greet` and `tail` have the same text in both revisions; only the modules their imports name swap.
    // Swapping the import lines reverses the load order of a and b, so the update falls back to a
    // fresh generation (a kept statement moved past load-time code) and both modules start over.
    const files = (first: "a" | "b") => [
      {
        path: MAIN,
        source:
          `import { mark } from "./${first}";\nimport { mark as other } from "./${first === "a" ? "b" : "a"}";\n` +
          `export function greet(name: string) { "use server"; return "hi " + name + mark(); }\n` +
          `export function tail() { "use server"; return other(); }\n` +
          `export default function Panel() { return <button onClick={() => { greet("ada"); tail(); }}>go</button>; }\n`,
      },
      {
        path: A,
        source: `let calls = 0;\nexport function mark() { calls += 1; return " a" + calls; }\n`,
      },
      {
        path: B,
        source: `let calls = 100;\nexport function mark() { calls += 1; return " b" + calls; }\n`,
      },
    ];
    const active = await lane({ host: shared });
    const { service, owner } = active;
    const createdR = await service.create({ programId: "demo", files: files("a") });
    if (createdR.kind !== "saved") throw new Error(JSON.stringify(createdR));
    const r = createdR.revision;
    const a = await opened(owner, "c1");
    const call = (client: string, activationId: string, entryId: string) =>
      active.owner.call({ activationId, browserClientId: client, entryId, args: [client] });
    expect(await call("c1", a.activationId, entryOf(r.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 a1",
    });
    expect(await call("c1", a.activationId, entryOf(r.material, "tail"))).toEqual({
      ok: true,
      value: " b101",
    });

    const savedT = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: files("b"),
    });
    if (savedT.kind !== "saved") throw new Error(JSON.stringify(savedT));
    await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    const t = savedT.revision;
    // Same text, another binding: the entries are new, so no caller keeps the predecessor's module.
    expect(entryOf(t.material, "greet")).not.toBe(entryOf(r.material, "greet"));
    expect(entryOf(t.material, "tail")).not.toBe(entryOf(r.material, "tail"));

    expect((await issuedFor(owner, "c1", a.activationId)).revisionId).toBe(t.revisionId);
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    // Fresh generation: each function reaches the module it now names, with that module's initial state.
    expect(await call("c1", a.activationId, entryOf(t.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 b101",
    });
    expect(await call("c1", a.activationId, entryOf(t.material, "tail"))).toEqual({
      ok: true,
      value: " a1",
    });
    // The fresh generation publishes only the target's entries.
    expect(await call("c1", a.activationId, entryOf(r.material, "greet"))).toMatchObject(
      refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"),
    );
  });

  it("issues the successor against the record the mount names", async () => {
    const active = await lane({ host: shared });
    const { service, owner } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const open = await owner.open({
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
      interpreted: { have: null },
    });
    if (!open.ok) throw new Error(JSON.stringify(open.diagnostics));
    const first = decodeNfSuccessorV1(open.successor!, { verify: "stored" });
    expect(first).toMatchObject({
      basis: null,
      correspondence: null,
      binding: {
        kind: "program-client",
        programRevisionId: r.revisionId,
        activationId: open.activationId,
        clientReleaseImageId: CLIENT_IMAGE,
      },
    });
    expect(first.units.map((unit) => unit.unit.path)).toEqual(
      first.record.value.units.map((row) => row.path),
    );
    expect(programSuccessorFacts(open.successor).binding.activationId).toBe(open.activationId);

    const t = await saved(active, r, COUNTER("v2"));
    const following = await owner.update({
      browserClientId: "c1",
      activationId: open.activationId,
      interpreted: { have: first.record.id },
    });
    if (!following.ok) throw new Error(JSON.stringify(following.diagnostics));
    const next = decodeNfSuccessorV1(following.successor!, { verify: "stored" });
    // The mount runs the authoring predecessor: evidence keyed by the two records, changed units only.
    expect(next).toMatchObject({
      basis: first.record.id,
      correspondence: { previous: first.record.id, next: next.record.id, step: "accepted" },
      binding: {
        programRevisionId: t.revisionId,
        predecessorProgramRevisionId: r.revisionId,
        activationId: open.activationId,
      },
    });
    const held = new Set(first.record.value.units.map((row) => row.unitId));
    expect(next.units.map((unit) => unit.id)).toEqual(
      next.record.value.units.map((row) => row.unitId).filter((id) => !held.has(id)),
    );
    // A record the owner never issued this activation is no basis: every unit, the coded reset.
    const reissued = await owner.update({
      browserClientId: "c1",
      activationId: open.activationId,
      interpreted: { have: `b3:${"9".repeat(32)}` },
    });
    if (!reissued.ok) throw new Error(JSON.stringify(reissued.diagnostics));
    expect(decodeNfSuccessorV1(reissued.successor!, { verify: "stored" })).toMatchObject({
      basis: null,
      correspondence: null,
    });
    // A new activation of the same browser (an attachment's revision open) names the record a live
    // activation of that browser runs: it is the basis, with the authored evidence.
    const reopened = await owner.open({
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
      interpreted: { have: first.record.id },
    });
    if (!reopened.ok) throw new Error(JSON.stringify(reopened.diagnostics));
    expect(reopened.activationId).not.toBe(open.activationId);
    expect(decodeNfSuccessorV1(reopened.successor, { verify: "stored" })).toMatchObject({
      basis: first.record.id,
      correspondence: { previous: first.record.id, step: "accepted" },
    });
    // Another browser's record is no basis for this one.
    const foreign = await owner.open({
      programId: "demo",
      release: release("current"),
      browserClientId: "c2",
      interpreted: { have: first.record.id },
    });
    if (!foreign.ok) throw new Error(JSON.stringify(foreign.diagnostics));
    expect(decodeNfSuccessorV1(foreign.successor, { verify: "stored" })).toMatchObject({
      basis: null,
      correspondence: null,
    });
    // The new activation serves the named record too: an attachment reroutes its running record to
    // a new activation and releases the old one, and its later revision update names that record.
    await owner.release({ browserClientId: "c1", activationIds: [open.activationId] });
    const rerouted = await owner.open({
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
      interpreted: { have: first.record.id },
    });
    if (!rerouted.ok) throw new Error(JSON.stringify(rerouted.diagnostics));
    expect(decodeNfSuccessorV1(rerouted.successor, { verify: "stored" })).toMatchObject({
      basis: first.record.id,
      correspondence: { previous: first.record.id, step: "accepted" },
    });
  });

  // Activation records are derived from the saved basis once per (revision, image).
  it("prepares one activation record for two browsers on one image; the in-place update carries only changed units", async () => {
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      const active = await lane({ host: shared });
      const { service, owner, control } = active;
      const mark = `export function mark() { return "!"; }\n`;
      const created = await service.create({
        programId: "demo",
        files: [
          { path: MAIN, source: COUNTER("v1", true) },
          { path: EXTRA, source: mark },
        ],
      });
      if (created.kind !== "saved") throw new Error(JSON.stringify(created));
      const r = created.revision;
      const a = await opened(owner, "c1");
      const b = await opened(owner, "c2");
      expect(a.activationId).not.toBe(b.activationId);
      // Both mounts run one record: it was derived once, and the second open reused it.
      expect(counts.get("project-service.program-activation-record.prepared.client")).toBe(1);
      expect(
        counts.get("project-service.program-activation-record.reused.client"),
      ).toBeGreaterThanOrEqual(1);
      expect(counts.get("project-service.program-activation-record.prepared.server")).toBe(1);
      expect(await invoke(active, "c1", a.activationId, entryOf(r.material, "bump"))).toEqual({
        ok: true,
        value: 1,
      });

      // An edit of MAIN only: the main updates in place with the units its running record lacks.
      const t = await saved(active, r, COUNTER("v2", true), mark);
      await issuedFor(owner, "c1", a.activationId);
      await until(() => control.counts.update === 1);
      const update = decodeNfSuccessorV1(control.updates[0]!, { verify: "stored" });
      expect(update.basis).not.toBeNull();
      expect(update.record.value.units.map((row) => row.path).sort()).toEqual([EXTRA, MAIN].sort());
      expect(update.units.map((row) => row.unit.path)).toEqual([MAIN]);
      expect(t.revisionId).not.toBe(r.revisionId);
    } finally {
      global.__karstWorkSinkV1 = previous;
    }
  });

  it("updates the main in place for a target that adds a module; the main keeps R's state", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const bump = entryOf(r.material, "bump");
    const before = owner.inspect()[0]!.serverActivationId;
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 1 });
    // T adds a server module: the host initializes it in the running instance.
    const t = await saved(
      active,
      r,
      COUNTER("v2", true),
      `export function mark() { return "!"; }\n`,
    );

    await issuedFor(owner, "c1", a.activationId);
    // One host update of the main, and one R straggler starting beside it for b.
    await until(() => control.counts.activate === 2);
    expect(control.counts.update).toBe(1);
    const rows = owner.inspect().filter((row) => row.state !== "gone");
    expect(rows.find((row) => row.role === "main")).toMatchObject({
      revisionId: t.revisionId,
      serverActivationId: before,
      clientActivationIds: [a.activationId],
    });
    expect(rows.find((row) => row.role === "straggler")).toMatchObject({
      revisionId: r.revisionId,
      clientActivationIds: [b.activationId],
    });
    // The R client is answered by the new R straggler, whose module state starts fresh.
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 1 });

    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    // The main kept R's module state; the added module serves T's greeting.
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 2 });
    expect(await invoke(active, "c1", a.activationId, entryOf(t.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v2!",
    });
    await owner.releaseClient("c2");
    await until(() => control.counts.retire === 1);
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [a.activationId] },
    ]);
  });

  it("keeps the main on R after a revert (KST_PROGRAM_SERVER_INIT_FAILED); the next attempt, or an open at once, starts the head fresh", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const bump = entryOf(r.material, "bump");
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 1 });
    const t = await saved(active, r, COUNTER("v2"));

    control.refuseUpdate(KST_PROGRAM_SERVER_INIT_FAILED);
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
          fault: "system",
          repair: {
            id: "readmit-program",
            params: {
              reason: "server-update-failed",
              programId: "demo",
              activationId: a.activationId,
              revisionId: t.revisionId,
            },
          },
        },
        { code: "KST_PROGRAM_SERVER_INIT_FAILED", repair: { id: "resubmit-program" } },
      ],
    });
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: r.revisionId, clients: [a.activationId] },
    ]);
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 2 });
    // Nothing was issued: a report of the head is refused, one of the running revision is recorded.
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
          repair: { params: { reason: "update-not-issued" } },
        },
      ],
    });
    expect(await reported(owner, "c1", a.activationId, r.revisionId)).toEqual({ ok: true });

    // The second attempt does not update in place again: the head starts fresh, R keeps its state.
    await issuedFor(owner, "c1", a.activationId);
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    await until(() => control.counts.retire === 1);
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [a.activationId] },
    ]);
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 1 });
  });

  it("an open whose in-place advance reverts starts the head fresh at once", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const t = await saved(active, r, COUNTER("v2"));
    control.refuseUpdate(KST_PROGRAM_SERVER_INIT_FAILED);
    const c = await opened(owner, "c3");
    expect(c.revisionId).toBe(t.revisionId);
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [c.activationId] },
      { role: "straggler", revisionId: r.revisionId, clients: [a.activationId] },
    ]);
  });

  it("re-establishes the routes of a main whose update answer was lost, with fresh server state", async () => {
    // Its own host: the refusal below needs a host that holds no other activation of R's records.
    const active = await lane();
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const bump = entryOf(r.material, "bump");
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 1 });
    const lost = owner.inspect()[0]!.serverActivationId;
    await saved(active, r, COUNTER("v2"));
    control.loseUpdate();
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_SERVER_HOST_UNREACHABLE",
          repair: { params: { reason: "host-unreachable" } },
        },
      ],
    });
    await until(() => control.counts.retire === 1);
    expect(routes(owner)).toEqual([]);
    // The other client's next call claims a fresh activation of R: its module state starts over.
    expect(await invoke(active, "c2", b.activationId, bump)).toEqual({ ok: true, value: 1 });
    // The requester's page kept R and reports it: it joins the same fresh activation.
    expect(await reported(owner, "c1", a.activationId, r.revisionId)).toEqual({ ok: true });
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 2 });
    // The host staged T in the update whose answer was lost and released R with the retired main:
    // the fresh activation's message against R is refused (KST_SERVER_SUCCESSOR_BASIS_MISMATCH naming T, which the owner never
    // learned), and its resend carries every unit.
    expect(control.counts.activate).toBe(3);
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: r.revisionId, clients: [a.activationId, b.activationId].sort() },
    ]);
    expect(owner.routeResets()).toEqual(
      [b.activationId, a.activationId].map((activationId) =>
        expect.objectContaining({
          activationId,
          programId: "demo",
          lostServerActivationId: lost,
          diagnostic: expect.objectContaining({
            code: "KST_PROGRAM_DISPATCH_REFUSED",
            repair: {
              id: "readmit-program",
              params: { reason: "retired-activation", activationId, entryId: null },
            },
          }),
        }),
      ),
    );
  });

  it("a lost update answer resets module state with KST_PROGRAM_DISPATCH_REFUSED; the rows its calls wrote stay readable", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const store = await rowStore();
    const r = await created(service, "demo", MAIN, store.source("r"));
    const a = await opened(owner, "c1");
    expect(await invoke(active, "c1", a.activationId, entryOf(r.material, "save"))).toEqual({
      ok: true,
      value: 1,
    });
    const lost = owner.inspect()[0]!.serverActivationId;
    await saved(active, r, store.source("t"));
    control.loseUpdate();
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_SERVER_HOST_UNREACHABLE",
          repair: { params: { reason: "host-unreachable" } },
        },
      ],
    });
    await until(() => control.counts.retire === 1);
    expect(await reported(owner, "c1", a.activationId, r.revisionId)).toEqual({ ok: true });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(r.material, "rows"),
        args: [],
      }),
    ).toEqual({ ok: true, value: 'r:0:["c1"]' });
    expect(owner.routeResets()).toEqual([
      expect.objectContaining({
        activationId: a.activationId,
        lostServerActivationId: lost,
        diagnostic: expect.objectContaining({
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: expect.objectContaining({
            params: expect.objectContaining({ reason: "retired-activation" }),
          }),
        }),
      }),
    ]);
    expect(store.rows).toEqual(["c1"]);
  });

  const unheld: readonly (readonly [string, string, Readonly<Record<string, string | null>>])[] = [
    [
      "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
      "program",
      { reason: "program", basis: null, runningRecordId: `b3:${"7".repeat(32)}` },
    ],
    ["KST_HISTORY_INTEGRITY_FAILED", "units-missing", { reason: "units-missing", field: "units" }],
  ];
  for (const [code, reason, params] of unheld) {
    it(`starts the head fresh with a recorded reset when the host does not hold the update's records (${code})`, async () => {
      const active = await lane({ host: shared });
      const { service, owner, control } = active;
      const r = await created(service, "demo", MAIN, COUNTER("v1"));
      const a = await opened(owner, "c1");
      const bump = entryOf(r.material, "bump");
      expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 1 });
      const before = owner.inspect()[0]!.serverActivationId;
      const t = await saved(active, r, COUNTER("v2"));
      control.refuseUpdate(
        Object.freeze({
          origin: "refusal" as const,
          name: "NfUnitError",
          message: code,
          code,
          fault: "system" as const,
          reason,
          repair: { id: "report-system-fault", params },
        }),
      );
      // Never sent again without a basis: the host updates only against the record the activation runs.
      expect((await issuedFor(owner, "c1", a.activationId)).revisionId).toBe(t.revisionId);
      expect(control.counts).toMatchObject({ activate: 2, update: 1 });
      const main = owner.inspect().find((row) => row.role === "main" && row.state !== "gone")!;
      expect(main).toMatchObject({
        revisionId: t.revisionId,
        clientActivationIds: [a.activationId],
      });
      expect(owner.routeResets()).toEqual([
        {
          activationId: a.activationId,
          programId: "demo",
          lostServerActivationId: before,
          serverActivationId: main.serverActivationId,
          diagnostic: expect.objectContaining({ code }),
        },
      ]);
      expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
      expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 1 });
    });
  }

  it("updates one of two concurrent activations with different records on one host in place", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const other = await created(service, "other", "karst-programs/other/Main.tsx", COUNTER("o"));
    const [a, o] = await Promise.all([opened(owner, "c1"), opened(owner, "c2", "other")]);
    expect(control.counts.activate).toBe(2);
    const bump = entryOf(r.material, "bump");
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 1 });
    const t = await saved(active, r, COUNTER("v2"));
    // The other activation's staged record never evicts this one's: the update applies, or (were
    // the host to lose it) resets with a code. It never sticks on KST_PROGRAM_MOUNT_NOT_UPDATED server-update-failed.
    expect((await issuedFor(owner, "c1", a.activationId)).revisionId).toBe(t.revisionId);
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    expect(control.counts).toMatchObject({ activate: 2, update: 1 });
    expect(owner.routeResets()).toEqual([]);
    expect(await invoke(active, "c1", a.activationId, bump)).toEqual({ ok: true, value: 2 });
    expect(
      await active.owner.call({
        activationId: o.activationId,
        browserClientId: "c2",
        entryId: entryOf(other.material, "bump"),
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });
  });

  it("waits for the host's pending update before its one retry of update-in-progress (KST_PROGRAM_SERVER_UPDATE_REFUSED)", async () => {
    const active = await lane({ host: shared, updateRetryMs: 150 });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const t = await saved(active, r, COUNTER("v2"));
    control.refuseUpdate(
      Object.freeze({
        origin: "refusal" as const,
        name: "ProgramServerRuntimeError",
        message: "updating",
        code: "KST_PROGRAM_SERVER_UPDATE_REFUSED",
        fault: "system" as const,
        reason: "update-in-progress",
        repair: {
          id: "readmit-program",
          params: { reason: "update-in-progress", activationId: "x", detail: "t" },
        },
      }),
    );
    const started = Date.now();
    expect((await issuedFor(owner, "c1", a.activationId)).revisionId).toBe(t.revisionId);
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);
    expect(control.counts).toMatchObject({ activate: 1, update: 2 });
  });

  describe("an update refused while a server preview holds (KST_PREVIEW_BLOCKS_DATA_ACCESS program)", () => {
    const PREVIEW_HOLDS = Object.freeze({
      origin: "refusal" as const,
      name: "Error",
      message: "KST_PREVIEW_BLOCKS_DATA_ACCESS: this program call did not run",
      code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
      fault: "user" as const,
      repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "program" } },
    });

    it("is retried after updateRetryMs and succeeds once the refusal stops", async () => {
      const active = await lane({ host: shared, updateRetryMs: 50 });
      const { service, owner, control } = active;
      const r = await created(service, "demo", MAIN, COUNTER("v1"));
      const a = await opened(owner, "c1");
      const t = await saved(active, r, COUNTER("v2"));
      for (let refusal = 0; refusal < 3; refusal += 1) control.refuseUpdate(PREVIEW_HOLDS);
      const started = Date.now();
      expect((await issuedFor(owner, "c1", a.activationId)).revisionId).toBe(t.revisionId);
      expect(Date.now() - started).toBeGreaterThanOrEqual(140);
      expect(control.counts).toMatchObject({ activate: 1, update: 4 });
      expect(owner.routeResets()).toEqual([]);
    });

    it("stops retrying once the target is no longer the saved head (KST_PROGRAM_ACTIVATION_NOT_READY head-moved); the main keeps its revision", async () => {
      // The saved head moves once the host refused the first post.
      let control: Lane["control"] | undefined;
      const active = await lane({
        host: shared,
        updateRetryMs: 50,
        programs: (real) => async (programId) => {
          const program = await real(programId);
          return (control?.counts.update ?? 0) > 0 && program !== null
            ? {
                ...program,
                head: { ...program.head, revisionId: "mpr1_b3:moved" as ProgramRevisionId },
              }
            : program;
        },
      });
      control = active.control;
      const { service, owner } = active;
      const r = await created(service, "demo", MAIN, COUNTER("v1"));
      const a = await opened(owner, "c1");
      await saved(active, r, COUNTER("v2"));
      for (let refusal = 0; refusal < 3; refusal += 1) control.refuseUpdate(PREVIEW_HOLDS);
      expect(
        await owner.update({
          interpreted: NO_RECORD,
          browserClientId: "c1",
          activationId: a.activationId,
        }),
      ).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_PROGRAM_ACTIVATION_NOT_READY",
            repair: { params: { reason: "head-moved" } },
          },
        ],
      });
      expect(control.counts.update).toBe(1);
      expect(routes(owner)).toEqual([
        { role: "main", revisionId: r.revisionId, clients: [a.activationId] },
      ]);
    });

    it("past previewRetryLimitMs refuses KST_PROGRAM_MOUNT_NOT_UPDATED server-update-failed", async () => {
      const active = await lane({ host: shared, updateRetryMs: 100, previewRetryLimitMs: 150 });
      const { service, owner, control } = active;
      const r = await created(service, "demo", MAIN, COUNTER("v1"));
      const a = await opened(owner, "c1");
      const t = await saved(active, r, COUNTER("v2"));
      for (let refusal = 0; refusal < 3; refusal += 1) control.refuseUpdate(PREVIEW_HOLDS);
      expect(
        await owner.update({
          interpreted: NO_RECORD,
          browserClientId: "c1",
          activationId: a.activationId,
        }),
      ).toMatchObject({
        ok: false,
        diagnostics: [
          {
            code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
            repair: {
              params: { reason: "server-update-failed", revisionId: t.revisionId },
            },
          },
          { code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", repair: { params: { use: "program" } } },
        ],
      });
      // The first post and the one retry that fits in 150 ms at 100 ms apart.
      expect(control.counts.update).toBe(2);
      // The main keeps its revision; the next head advance tries again.
      expect(routes(owner)).toEqual([
        { role: "main", revisionId: r.revisionId, clients: [a.activationId] },
      ]);
    });
  });

  it("refuses to move the main to a target that is no longer the saved head", async () => {
    let moved = false;
    const active = await lane({
      host: shared,
      programs: (real) => async (programId) => {
        const program = await real(programId);
        return moved && program !== null
          ? {
              ...program,
              head: { ...program.head, revisionId: "mpr1_b3:moved" as ProgramRevisionId },
            }
          : program;
      },
    });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    await saved(active, r, COUNTER("v2"));
    moved = true;
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PROGRAM_ACTIVATION_NOT_READY", repair: { params: { reason: "head-moved" } } },
      ],
    });
    expect(control.counts.update).toBe(0);
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: r.revisionId, clients: [a.activationId] },
    ]);
  });

  it("serializes concurrent follows: the newer head advances after the older, whose requester leaves for stragglers", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const t = await saved(active, r, COUNTER("v2"));

    const answer = control.holdUpdateAnswer();
    const first = owner.update({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    await until(() => control.updateApplied());
    // Meanwhile the head moves to U: an open of U waits for the advance in progress, then moves on.
    const u = await saved(active, t, COUNTER("v3"));
    const opening = owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c3",
    });
    const second = owner.update({
      interpreted: NO_RECORD,
      browserClientId: "c2",
      activationId: b.activationId,
    });
    answer();
    expect((await first).ok).toBe(true);
    const [c, followed] = await Promise.all([opening, second]);
    expect(c).toMatchObject({ ok: true, revisionId: u.revisionId });
    expect(followed).toMatchObject({ ok: true, revisionId: u.revisionId });
    expect(control.counts.update).toBe(2);
    // a still runs R with a pending T: both links left the main for stragglers of their revisions;
    // b, an R client the first advance moved, stays on the R straggler until it reports.
    const rows = routes(owner);
    expect(rows.find((row) => row.role === "main")).toMatchObject({ revisionId: u.revisionId });
    expect(
      rows
        .filter((row) => row.role === "straggler")
        .map((row) => [row.revisionId, row.clients])
        .sort(),
    ).toEqual(
      [
        [r.revisionId, [a.activationId, b.activationId].sort()],
        [t.revisionId, [a.activationId]],
      ].sort(),
    );
    // a's T instance reaches T on its straggler; the main never moved back.
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    expect(await invoke(active, "c1", a.activationId, entryOf(t.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v2",
    });
    expect(
      await invoke(
        active,
        "c3",
        (c as { activationId: string }).activationId,
        entryOf(u.material, "greet"),
      ),
    ).toEqual({ ok: true, value: "hi c3 v3" });
  });

  it("retries a call that raced the route move (superseded-entry) once on the client's straggler", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    await saved(active, r, COUNTER("v2"));

    const answer = control.holdUpdateAnswer();
    const updating = owner.update({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    await until(() => control.updateApplied());
    // The host already runs T; b still routes to the main, so its R entry meets superseded-entry.
    const racing = invoke(active, "c2", b.activationId, entryOf(r.material, "greet"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    answer();
    expect(await racing).toEqual({ ok: true, value: "hi c2 v1" });
    expect((await updating).ok).toBe(true);
    expect(control.counts.invoke).toBe(2);
  });

  it("moves a requester whose update failed to an R straggler; the main without a client retires", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const t = await saved(active, r, COUNTER("v2"));
    await issuedFor(owner, "c1", a.activationId);
    expect(control.counts.activate).toBe(1);
    // The page's instance refused or reverted the update: it reports the revision it still runs.
    expect(await reported(owner, "c1", a.activationId, r.revisionId)).toEqual({ ok: true });
    await until(() => control.counts.retire === 1);
    expect(routes(owner)).toEqual([
      { role: "straggler", revisionId: r.revisionId, clients: [a.activationId] },
    ]);
    expect(await invoke(active, "c1", a.activationId, entryOf(r.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v1",
    });

    // Following again later starts the head as a fresh main; the straggler retires after the report.
    await issuedFor(owner, "c1", a.activationId);
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    await until(() => control.counts.retire === 2);
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [a.activationId] },
    ]);
    expect(await invoke(active, "c1", a.activationId, entryOf(t.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v2",
    });
    expect(control.counts).toMatchObject({ activate: 3, update: 1 });
  });

  it("re-advances a report whose target activation was lost meanwhile", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const t = await saved(active, r, COUNTER("v2"));
    await issuedFor(owner, "c1", a.activationId);
    const main = owner.inspect()[0]!.serverActivationId;
    // The host no longer knows the main: a call finds it gone and re-establishes the client's R
    // route, which does not serve T's entry (a page holds its calls until it reports).
    expect(await control.base.retire(HOST, { activationId: main })).toEqual({ ok: true });
    expect(await invoke(active, "c1", a.activationId, entryOf(t.material, "greet"))).toMatchObject(
      refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"),
    );
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    expect(await invoke(active, "c1", a.activationId, entryOf(t.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v2",
    });
    expect(routes(owner)).toEqual([
      { role: "main", revisionId: t.revisionId, clients: [a.activationId] },
    ]);
  });

  it("refuses a report after release; the updated main without a reference retires", async () => {
    const active = await lane({ host: shared });
    const { service, owner, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const t = await saved(active, r, COUNTER("v2"));
    await issuedFor(owner, "c1", a.activationId);
    await owner.release({ browserClientId: "c1", activationIds: [a.activationId] });
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "unknown-activation" } },
        },
      ],
    });
    await until(() => control.counts.retire === 1);
    expect(routes(owner)).toEqual([
      { role: "straggler", revisionId: r.revisionId, clients: [b.activationId] },
    ]);
  });

  it("drops an update a rebind replaced; its report is refused and the route follows the rebind", async () => {
    let judged: ProgramRevisionId | undefined;
    // The successor is judged for the revision the mount still runs, as for a head restored to it.
    const active = await lane({
      occurrenceVerdict: (real) => async (programId, at, revision) =>
        at.acceptedRecordId === S2.acceptedRecordId
          ? {
              programId,
              revisionId: judged!,
              selector: at,
              verdict: "qualified",
              diagnostics: [],
              settled: false,
            }
          : real(programId, at, revision),
    });
    const { service, owner, history, reconciler, host, control } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    judged = r.revisionId;
    const a = await opened(owner, "c1");
    const t = await saved(active, r, COUNTER("v2"));
    await issuedFor(owner, "c1", a.activationId);
    const next = await host.publish("v2");
    await host.host.activate("v2");
    history.accept(S2, APP);
    await reconciler.idle();
    active.releases.set("next", { selector: S2, image: next });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
          repair: { params: { reason: "update-not-issued" } },
        },
      ],
    });
    await until(() => control.counts.retire === 1);
    expect(owner.inspect().filter((row) => row.state !== "gone")).toEqual([
      expect.objectContaining({
        sourceReleaseImageId: next.releaseImageId,
        revisionId: r.revisionId,
        clientActivationIds: [a.activationId],
      }),
    ]);
    expect(await invoke(active, "c1", a.activationId, entryOf(r.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v1",
    });
  });

  it("refuses a foreign activation, the running head, an unexpected revision and a release it no longer retains", async () => {
    const active = await lane({ host: shared });
    const { service, owner } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c2",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "unknown-activation" } },
        },
      ],
    });
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_ALREADY_AT_HEAD",
          repair: {
            id: "retry-after",
            params: { reason: "head-running", revisionId: r.revisionId },
          },
        },
      ],
    });
    const t = await saved(active, r, COUNTER("v2"));
    await issuedFor(owner, "c1", a.activationId);
    expect(await reported(owner, "c1", a.activationId, `${t.revisionId}x`)).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
          repair: { params: { reason: "revision-unexpected" } },
        },
      ],
    });
    expect(
      await owner.updated({
        browserClientId: "c2",
        activationId: a.activationId,
        revisionId: t.revisionId,
      }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_PROGRAM_DISPATCH_REFUSED" }] });
    active.releases.delete("current");
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_IMAGE_NOT_CURRENT",
          repair: { id: "reload-current-release", params: { reason: "image-not-current" } },
        },
      ],
    });
  });

  it("updates a mount rebound to an accepted successor to the head saved there", async () => {
    const active = await lane();
    const { service, owner, history, reconciler, host } = active;
    const r = await created(service, "demo", MAIN, COUNTER("v1"));
    const a = await opened(owner, "c1");
    const next = await host.publish("v2");
    await host.host.activate("v2");
    history.accept(S2, APP);
    await reconciler.idle();
    active.releases.set("next", { selector: S2, image: next });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    const t = await saved(active, r, COUNTER("v2"));

    const issued = await issuedFor(owner, "c1", a.activationId);
    expect(programSuccessorFacts(issued.successor).binding).toMatchObject({
      activationId: a.activationId,
      programRevisionId: t.revisionId,
      acceptedSelector: S2,
    });
    expect(await reported(owner, "c1", a.activationId, t.revisionId)).toEqual({ ok: true });
    expect(await invoke(active, "c1", a.activationId, entryOf(t.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 v2",
    });
    expect(owner.inspect().filter((row) => row.state !== "gone")).toEqual([
      expect.objectContaining({
        role: "main",
        sourceReleaseImageId: next.releaseImageId,
        revisionId: t.revisionId,
      }),
    ]);
  });
});

describe("standard program candidate preview delivery", () => {
  const shared = describeHost();
  async function begin(owner: ProgramActivations, expectedHead: string | null) {
    const result = await owner.streams.begin({ programId: "demo", expectedHead });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.streamId;
  }
  async function candidate(active: Lane, source: string) {
    const result = await assembleProgram(
      { programId: "demo", files: [{ path: MAIN, source }], selector: S1 },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history: active.history.port,
        dependencies: { dependsOn: () => false },
      },
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.material;
  }
  it("broadcasts qualified client edits to every current mount and reverts cancellation to saved source", async () => {
    const active = await lane({ host: shared });
    const { owner } = active;
    const saved = await created(active.service, "demo", MAIN, panel("v1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const seen: ProgramChangeEvent[] = [];
    owner.subscribe((event) => seen.push(event));
    const streamId = await begin(owner, saved.revisionId);
    const material = await candidate(active, panel("v1").replace('greet("ada")', 'greet("bob")'));
    expect(await owner.streams.candidate({ streamId, material })).toMatchObject({
      ok: true,
      kind: "applied",
      seq: 1,
    });
    expect(seen).toEqual([{ kind: "streamed", programId: "demo" }]);
    for (const [browserClientId, activationId] of [
      ["c1", a.activationId],
      ["c2", b.activationId],
    ]) {
      const preview = await owner.stream({
        interpreted: NO_RECORD,
        browserClientId: browserClientId!,
        activationId: activationId!,
      });
      if (!preview.ok || preview.kind !== "streamed") throw new Error(JSON.stringify(preview));
      expect(preview.revisionId).not.toBe(saved.revisionId);
      expect(programSuccessorFacts(preview.successor).binding.predecessorProgramRevisionId).toBe(
        saved.revisionId,
      );
      expect(
        await owner.updated({
          browserClientId: browserClientId!,
          activationId: activationId!,
          revisionId: preview.revisionId,
        }),
      ).toEqual({ ok: true });
    }
    expect(active.control.counts.update).toBe(0);
    await owner.streams.end({ streamId, outcome: "abandoned" });
    for (const [browserClientId, activationId] of [
      ["c1", a.activationId],
      ["c2", b.activationId],
    ]) {
      expect(
        await owner.stream({
          interpreted: NO_RECORD,
          browserClientId: browserClientId!,
          activationId: activationId!,
        }),
      ).toMatchObject({ ok: true, kind: "ended", revisionId: saved.revisionId });
    }
  });
  it("keeps saved server calls and their real effects through preview cancellation", async () => {
    const active = await lane({ host: shared });
    const source =
      'let count = 0;\nexport function bump() { "use server"; return ++count; }\nexport default function Panel() { return <button title="saved" onClick={() => bump()}>go</button>; }\n';
    const saved = await created(active.service, "demo", MAIN, source);
    const a = await opened(active.owner, "c1");
    const entryId = entryOf(saved.material, "bump");
    expect(
      await active.owner.call({
        browserClientId: "c1",
        activationId: a.activationId,
        entryId,
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });
    const streamId = await begin(active.owner, saved.revisionId);
    expect(
      await active.owner.streams.candidate({
        streamId,
        material: await candidate(active, source.replace('title="saved"', 'title="preview"')),
      }),
    ).toMatchObject({ ok: true, kind: "applied" });
    const preview = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    if (!preview.ok || preview.kind !== "streamed") throw new Error(JSON.stringify(preview));
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: preview.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await active.owner.call({
        browserClientId: "c1",
        activationId: a.activationId,
        entryId,
        args: [],
      }),
    ).toEqual({ ok: true, value: 2 });
    await active.owner.streams.end({ streamId, outcome: "abandoned" });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({ ok: true, kind: "ended", revisionId: saved.revisionId });
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: saved.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await active.owner.call({
        browserClientId: "c1",
        activationId: a.activationId,
        entryId,
        args: [],
      }),
    ).toEqual({ ok: true, value: 3 });
    expect((await active.service.open("demo"))!.head.revisionId).toBe(saved.revisionId);
    expect(active.control.counts.update).toBe(0);
  });
  it("refuses a page-marked entry call before it runs and runs a page-marked query source call", async () => {
    const active = await lane({ host: shared });
    const source =
      'let count = 0;\nexport function bump() { "use server"; return ++count; }\nexport default function Panel() { return <button title="saved" onClick={() => bump()}>go</button>; }\n';
    const saved = await created(active.service, "demo", MAIN, source);
    const a = await opened(active.owner, "c1");
    const entryId = entryOf(saved.material, "bump");
    const call = (partialPreview?: true) =>
      active.owner.call({
        browserClientId: "c1",
        activationId: a.activationId,
        entryId,
        args: [],
        ...(partialPreview === undefined ? {} : { partialPreview }),
      });
    expect(await call(true)).toMatchObject({
      ok: false,
      error: {
        code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        fault: "user",
        repair: {
          id: "retry-after",
          params: { reason: "preview-in-progress", use: "program" },
        },
      },
    });
    // Nothing ran while refused: the count starts at the first call that ran.
    expect(await call()).toEqual({ ok: true, value: 1 });
  });
  it("resolves no source basis for streamed candidates, lists only saved mounts, and forgets an evicted record", async () => {
    const active = await lane({ host: shared });
    const { owner } = active;
    const saved = await created(active.service, "demo", MAIN, panel("v1"));
    const a = await opened(owner, "c1");
    const siteRosterId = programSuccessorFacts(a.successor).decoded.record.value.siteRosterId;
    if (siteRosterId === null) throw new Error("expected a client source roster");
    const ref = { activationId: a.activationId, programRevisionId: saved.revisionId, siteRosterId };
    const basis = owner.observationBasis(ref);
    if (basis === undefined) throw new Error("expected the saved record's basis");
    expect(owner.observationMounts(basis)).toEqual([ref]);
    expect(owner.observationMounts({ ...basis, sourceId: `b3:${"0".repeat(32)}` })).toEqual([]);
    const streamId = await begin(owner, saved.revisionId);
    for (const [at, name] of ["b", "c", "d", "e"].entries()) {
      const material = await candidate(
        active,
        panel("v1").replace('greet("ada")', `greet("${name}")`),
      );
      expect(await owner.streams.candidate({ streamId, material })).toMatchObject({
        ok: true,
        kind: "applied",
      });
      const preview = await owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      });
      if (!preview.ok || preview.kind !== "streamed") throw new Error(JSON.stringify(preview));
      const streamed = {
        activationId: a.activationId,
        programRevisionId: preview.revisionId,
        siteRosterId: programSuccessorFacts(preview.successor).decoded.record.value.siteRosterId!,
      };
      // A streamed candidate is not a saved revision: its output is provisional, never a source basis.
      expect(owner.observationBasis(streamed)).toBeUndefined();
      if (at === 0) {
        expect(
          await owner.updated({
            browserClientId: "c1",
            activationId: a.activationId,
            revisionId: preview.revisionId,
          }),
        ).toEqual({ ok: true });
        // The mount runs the candidate now: it is not a mount of the saved basis.
        expect(owner.observationMounts(basis)).toEqual([]);
      }
    }
    // Four later records evicted the saved one (at most four are retained): its basis is unknown now.
    expect(owner.observationBasis(ref)).toBeUndefined();
  });
  it("withholds new server authority and rejects an invalid module profile candidate", async () => {
    const active = await lane({ host: shared });
    const saved = await created(active.service, "demo", MAIN, panel("v1"));
    const a = await opened(active.owner, "c1");
    const streamId = await begin(active.owner, saved.revisionId);
    expect(
      await active.owner.streams.candidate({
        streamId,
        material: await candidate(
          active,
          panel("v1") + 'export function wave() { "use server"; return "wave"; }\n',
        ),
      }),
    ).toMatchObject({ ok: true, kind: "held" });
    const strict = await assembleProgram(
      {
        programId: "demo",
        files: [{ path: MAIN, source: '"use strict-profile";\n' + panel("v1") }],
        selector: S1,
      },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history: active.history.port,
        dependencies: { dependsOn: () => false },
      },
    );
    expect(strict.ok).toBe(false);
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toEqual({ ok: true, kind: "idle" });
  });
  it("invalidates every preview on a save and returns the latest saved successor", async () => {
    const active = await lane({ host: shared });
    const saved = await created(active.service, "demo", MAIN, panel("v1"));
    const a = await opened(active.owner, "c1");
    const streamId = await begin(active.owner, saved.revisionId);
    await active.owner.streams.candidate({
      streamId,
      material: await candidate(active, panel("v1").replace('greet("ada")', 'greet("bob")')),
    });
    const preview = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    if (!preview.ok || preview.kind !== "streamed") throw new Error(JSON.stringify(preview));
    await active.owner.updated({
      browserClientId: "c1",
      activationId: a.activationId,
      revisionId: preview.revisionId,
    });
    const next = await active.service.update({
      programId: "demo",
      expectedHead: saved.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (next.kind !== "saved") throw new Error(JSON.stringify(next));
    await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    expect(await active.owner.streams.end({ streamId, outcome: "admitted" })).toEqual({
      ok: true,
      outcome: "abandoned",
    });
    const ended = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    expect(ended).toMatchObject({ ok: true, kind: "ended", revisionId: next.revision.revisionId });
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: next.revision.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await active.owner.call({
        browserClientId: "c1",
        activationId: a.activationId,
        entryId: entryOf(next.revision.material),
        args: ["c1"],
      }),
    ).toEqual({ ok: true, value: "hi c1 v2" });
  });
  it("keeps the call alive when a viewer leaves and permits later viewers to join a new null-basis program", async () => {
    const active = await lane({ host: shared });
    const streamId = await begin(active.owner, null);
    const source = "export default function Panel() { return <p>Preview</p>; }\n";
    await active.owner.streams.candidate({ streamId, material: await candidate(active, source) });
    expect(await active.service.open("demo")).toBeNull();
    const first = await opened(active.owner, "c1");
    expect(programSuccessorFacts(first.successor).binding.predecessorProgramRevisionId).toBeNull();
    await active.owner.releaseClient("c1");
    const joined = await opened(active.owner, "c2");
    expect(joined.revisionId).toBe(first.revisionId);
    await active.owner.streams.end({ streamId, outcome: "abandoned" });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c2",
        activationId: joined.activationId,
      }),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_PROGRAM_PREVIEW_REVERT_FAILED" }] });
    expect(await active.service.open("demo")).toBeNull();
  });
  it("withholds a new saved basis from a mount still running the previous head", async () => {
    const active = await lane({ host: shared });
    const saved = await created(active.service, "demo", MAIN, panel("v1"));
    const old = await opened(active.owner, "c1");
    const next = await active.service.update({
      programId: "demo",
      expectedHead: saved.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    if (next.kind !== "saved") throw new Error(JSON.stringify(next));
    await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    const current = await opened(active.owner, "c2");
    const streamId = await begin(active.owner, next.revision.revisionId);
    await active.owner.streams.candidate({
      streamId,
      material: await candidate(active, panel("v2").replace('greet("ada")', 'greet("bob")')),
    });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: old.activationId,
      }),
    ).toEqual({ ok: true, kind: "idle" });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c2",
        activationId: current.activationId,
      }),
    ).toMatchObject({ ok: true, kind: "streamed" });
  });
});

describe("Program activation release", () => {
  const shared = describeHost();
  it("retires a server activation when its last client leaves, idempotently", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const [server] = owner.inspect();

    await owner.release({ browserClientId: "c1", activationIds: [a.activationId] });
    expect(control.counts.retire).toBe(0);
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: "hi b v1" });
    // A foreign client cannot release another client's activation.
    await owner.release({ browserClientId: "c1", activationIds: [b.activationId] });
    expect(owner.inspect()).toHaveLength(1);

    await owner.release({ browserClientId: "c2", activationIds: [b.activationId] });
    expect(control.counts.retire).toBe(1);
    expect(owner.inspect()).toEqual([]);
    await owner.release({ browserClientId: "c2", activationIds: [b.activationId, "never-issued"] });
    expect(control.counts.retire).toBe(1);

    // The host no longer runs it, and the released client activation refuses before reaching the host.
    expect(
      await control.base.invoke(HOST, {
        activationId: server!.serverActivationId,
        entryId,
        args: ["x"],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"));
    const invokes = control.counts.invoke;
    expect(
      await owner.call({ activationId: b.activationId, browserClientId: "c2", entryId, args: [] }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"));
    expect(control.counts.invoke).toBe(invokes);

    // A later open starts a fresh server activation.
    const c = await opened(owner, "c3");
    expect(owner.inspect().map((row) => row.serverActivationId)).not.toContain(
      server!.serverActivationId,
    );
    expect(
      await owner.call({
        activationId: c.activationId,
        browserClientId: "c3",
        entryId,
        args: ["c"],
      }),
    ).toEqual({ ok: true, value: "hi c v1" });
  });

  it("refuses a call in flight when its last client leaves, after the host drains it", async () => {
    const { service, owner } = await lane({ host: shared });
    const revision = await created(service, "slow", SLOW, SLOW_SOURCE);
    const a = await opened(owner, "c1", "slow");
    const inFlight = owner.call({
      activationId: a.activationId,
      browserClientId: "c1",
      entryId: entryOf(revision.material, "hang"),
      args: [],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Date.now();
    await owner.release({ browserClientId: "c1", activationIds: [a.activationId] });
    expect(Date.now() - started).toBeGreaterThanOrEqual(DRAIN_MS - 50);
    // It ran: its outcome is unknown, and nothing dispatches it again.
    expect(await inFlight).toMatchObject(
      refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "abandoned-in-flight"),
    );
  });

  it("releases every activation of a browser client", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    await created(service, "card", CARD, CARD_SOURCE);
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c1");
    const card = await opened(owner, "c1", "card");
    const other = await opened(owner, "c2");

    await owner.releaseClient("c1");
    expect(control.counts.retire).toBe(0);
    for (const gone of [a, b, card]) {
      expect(
        await owner.call({
          activationId: gone.activationId,
          browserClientId: "c1",
          entryId: entryOf(revision.material),
          args: [],
        }),
      ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"));
    }
    await owner.releaseClient("c2");
    expect(control.counts.retire).toBe(1);
    expect(owner.inspect()).toEqual([]);
    expect(
      await owner.call({
        activationId: other.activationId,
        browserClientId: "c2",
        entryId: entryOf(revision.material),
        args: [],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-activation"));
  });

  it("cancels an open that races its browser client's release", async () => {
    const { service, owner, control } = await lane({ host: shared });
    await created(service, "demo", MAIN, panel("v1"));
    const open = control.hold();
    const pending = owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
    });
    await until(() => owner.inspect()[0]?.clientActivationIds.length === 1);
    const released = owner.releaseClient("c1");
    open();
    expect(await pending).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "retired-activation" } },
        },
      ],
    });
    await released;
    expect(control.counts.retire).toBe(1);
    expect(owner.inspect()).toEqual([]);
  });

  it("retires an activation whose answer was lost, and retries a retirement the host missed", async () => {
    const { service, owner, control } = await lane({ host: shared });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);

    control.loseActivate();
    expect(
      await owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c1",
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_SERVER_HOST_UNREACHABLE",
          repair: { id: "retry-after", params: { reason: "host-unreachable" } },
        },
      ],
    });
    // The host had admitted it; the owner retired it instead of leaking it.
    expect(control.counts.retire).toBe(1);
    expect(
      await control.base.invoke(HOST, { activationId: control.activated[0]!, entryId, args: [] }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"));
    expect(owner.inspect()).toEqual([]);

    // A fresh open starts a new activation.
    const a = await opened(owner, "c1");
    expect(control.counts.activate).toBe(2);
    const [server] = owner.inspect();

    // A retirement the host did not answer is kept and retried on the next open.
    control.failRetire();
    await owner.release({ browserClientId: "c1", activationIds: [a.activationId] });
    expect(owner.pendingRetirements()).toEqual([server!.serverActivationId]);
    await opened(owner, "c2");
    expect(owner.pendingRetirements()).toEqual([]);
    expect(
      await control.base.invoke(HOST, {
        activationId: server!.serverActivationId,
        entryId,
        args: [],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "retired-activation"));
  });
});

describe("Program activation after a host restart or shed", () => {
  const COUNTER_SOURCE = (tag: string) =>
    "let count = 0;\n" +
    `export function bump() { "use server"; count += 1; return count; }\n` +
    `export default function Panel() { return <button onClick={() => bump()}>${tag}</button>; }\n`;
  it("never retries a call its activation was retired under while it ran; the next call re-establishes", async () => {
    const { service, owner, control } = await lane();
    const revision = await created(
      service,
      "demo",
      MAIN,
      "let count = 0;\n" +
        `export async function bumpThenWait() { "use server"; count += 1; await new Promise(() => undefined); return count; }\n` +
        `export function read() { "use server"; return count; }\n` +
        `export default function Panel() { return <button onClick={() => { bumpThenWait(); read(); }}>go</button>; }\n`,
    );
    const a = await opened(owner, "c1");
    const server = owner.inspect()[0]!.serverActivationId;
    const pending = owner.call({
      activationId: a.activationId,
      browserClientId: "c1",
      entryId: entryOf(revision.material, "bumpThenWait"),
      args: [],
    });
    await until(() => control.counts.invoke === 1);
    // The host retires it (its own drain bound passes): the running call is abandoned, not refused.
    await control.base.retire(HOST, { activationId: server });
    expect(await pending).toMatchObject({
      ok: false,
      error: {
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        reason: "abandoned-in-flight",
        repair: { params: { reason: "abandoned-in-flight", activationId: a.activationId } },
      },
    });
    expect(control.counts.invoke).toBe(1);
    // The counter ran exactly once there; the re-established activation starts fresh and nothing re-ran.
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material, "read"),
        args: [],
      }),
    ).toEqual({ ok: true, value: 0 });
    expect(control.counts).toMatchObject({ invoke: 2, activate: 2 });
  });

  it.each([
    ["a user's program says so", "user-1", [true]],
    ["a project program does not", null, [undefined]],
  ] as const)("on a host call, %s", async (_name, ownerId, sent) => {
    const { service, owner, control } = await lane({ ownerOf: () => ownerId });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const a = await opened(owner, "c1");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material),
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a v1" });
    expect(control.userScopes).toEqual(sent);
  });

  it("signs the user's token for each send, after the route it waited for", async () => {
    const { service, owner, control } = await lane();
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const a = await opened(owner, "c1");
    const replacement = await servingHost();
    await replacement.publish("v1");
    await replacement.host.activate("v1");
    control.retarget(replacement.port());
    const activationsAtMint: number[] = [];
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(revision.material),
        args: ["a"],
        mintUserToken: () => {
          activationsAtMint.push(control.counts.activate);
          return "signed";
        },
      }),
    ).toEqual({ ok: true, value: "hi a v1" });
    // The refused send, then the retry, signed only after its route's activation.
    expect(activationsAtMint).toHaveLength(2);
    expect(activationsAtMint[1]).toBeGreaterThan(activationsAtMint[0]!);
  });

  it("re-establishes a mapping the host no longer knows: the refused call runs once on a fresh activation", async () => {
    const { service, owner, control } = await lane();
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const lost = owner.inspect()[0]!.serverActivationId;

    // The host process restarts at the same endpoint: the new one never admitted the activation.
    const replacement = await servingHost();
    await replacement.publish("v1");
    await replacement.host.activate("v1");
    control.retarget(replacement.port());
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a v1" });
    // The other client shares the re-established activation.
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: "hi b v1" });
    // The fresh activation's message named the record the old host ran; the new host holds no
    // record and refused it (KST_SERVER_SUCCESSOR_BASIS_MISMATCH), so the owner resent it with every unit, same activation.
    expect(control.counts.activate).toBe(3);
    expect(control.activated[2]).toBe(control.activated[1]);
    expect(owner.inspect().filter((row) => row.state !== "gone")).toEqual([
      expect.objectContaining({
        state: "live",
        clientActivationIds: expect.arrayContaining([a.activationId, b.activationId]),
      }),
    ]);
    expect(
      owner.routeResets().map((row) => [row.activationId, row.lostServerActivationId]),
    ).toEqual([
      [a.activationId, lost],
      [b.activationId, lost],
    ]);
  });

  it("after an environment apply replaced the host's generations, the next call runs on a fresh activation, and its reset is recorded", async () => {
    const VALUE = "sk_test_value_1";
    const { service, owner, control, host } = await lane();
    const revision = await created(
      service,
      "demo",
      MAIN,
      "let count = 0;\n" +
        `export function bump() { "use server"; count += 1; return count; }\n` +
        "export default function Panel() { return <button onClick={() => bump()}>go</button>; }\n",
    );
    const entryId = entryOf(revision.material, "bump");
    const a = await opened(owner, "c1");
    const lost = owner.inspect()[0]!.serverActivationId;
    const bump = () =>
      owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] });
    expect(await bump()).toEqual({ ok: true, value: 1 });
    expect(await bump()).toEqual({ ok: true, value: 2 });
    expect(owner.routeResets()).toEqual([]);

    // A saved project environment change, as the host child applies it (`environment-apply`).
    const before = process.env.APP_S4_KEY;
    try {
      const applied = await host.host.applyEnvironment({
        changes: [["APP_S4_KEY", VALUE]],
        names: ["APP_S4_KEY"],
      });
      // The served image runs an ES module server, which no in-place update takes.
      expect(applied.outcome).toBe("generation");
      // The program's Worker went with the replaced generation: the host refuses the mapping, and
      // the owner establishes a fresh activation on the successor, whose module state is new. (A
      // program's own `process.env` holds no project name, before or after.)
      expect(await bump()).toEqual({ ok: true, value: 1 });
      expect(await bump()).toEqual({ ok: true, value: 2 });
    } finally {
      if (before === undefined) delete process.env.APP_S4_KEY;
      else process.env.APP_S4_KEY = before;
    }
    expect(control.counts.activate).toBe(2);
    expect(owner.inspect().filter((row) => row.state !== "gone")).toEqual([
      expect.objectContaining({ state: "live", clientActivationIds: [a.activationId] }),
    ]);
    expect(owner.inspect().find((row) => row.state !== "gone")!.serverActivationId).not.toBe(lost);
    const resets = owner.routeResets();
    expect(resets).toEqual([
      expect.objectContaining({
        activationId: a.activationId,
        programId: "demo",
        lostServerActivationId: lost,
        diagnostic: expect.objectContaining({
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: {
            id: "readmit-program",
            params: { reason: "retired-activation", activationId: a.activationId, entryId: null },
          },
        }),
      }),
    ]);
    expect(JSON.stringify(resets)).not.toContain(VALUE);
  });

  it("re-establishes routes on the host that replaced the release's host (same release)", async () => {
    const active = await lane();
    const { service, owner, control, host, image, setActiveHost } = active;
    const r = await created(service, "demo", MAIN, COUNTER_SOURCE("v1"));
    const bump = entryOf(r.material, "bump");
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId: bump,
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });

    // The release's host is replaced by a new process at another origin; the old one is gone.
    const replacement = await servingHost();
    await replacement.publish("v1");
    await replacement.host.activate("v1");
    const HOST2: ProgramServerHostRef = Object.freeze({
      key: "host-2",
      origin: "http://program-host-2.test",
      token: TOKEN,
    });
    control.alias(HOST2.origin, replacement.port());
    active.releases.set("current", { selector: S1, image, host: HOST2 });
    setActiveHost(HOST2.key);
    await host.close();

    // Head following targets the release's current host: the head's main starts there.
    const saved = await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: COUNTER_SOURCE("v2") }],
    });
    if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
    await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
    const issued = await owner.update({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    expect(issued).toMatchObject({ ok: true, revisionId: saved.revision.revisionId });
    expect(
      await owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: saved.revision.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: bump,
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });
    // The client still on R moves to a fresh R activation on the new host at its next call.
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId: bump,
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });
    expect(
      owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => [row.role, row.revisionId])
        .sort(),
    ).toEqual(
      [
        ["main", saved.revision.revisionId],
        ["straggler", r.revisionId],
      ].sort(),
    );
    expect(owner.routeResets().map((row) => row.activationId)).toEqual([
      a.activationId,
      b.activationId,
    ]);
  });

  it("refuses KST_PROGRAM_SERVER_HOST_UNREACHABLE while the active host is unreachable, and re-establishes a route on the release's host", async () => {
    const { service, owner, host, control, setActiveHost } = await lane();
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    await host.close();
    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] }),
    ).toMatchObject({
      ok: false,
      error: {
        origin: "refusal",
        code: "KST_PROGRAM_SERVER_HOST_UNREACHABLE",
        fault: "system",
        reason: "host-unreachable",
        repair: { id: "retry-after" },
      },
    });
    expect(owner.inspect()).toEqual([expect.objectContaining({ state: "live" })]);
    // Another host is the active one, but the page's release still names this host: the failed
    // call drops the route, and the next one starts a fresh activation there, which fails coded.
    setActiveHost("host-2");
    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] }),
    ).toMatchObject({
      ok: false,
      error: { code: "KST_PROGRAM_SERVER_HOST_UNREACHABLE", reason: "host-unreachable" },
    });
    expect(owner.inspect()).toEqual([expect.objectContaining({ state: "gone" })]);
    const activations = control.counts.activate;
    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] }),
    ).toMatchObject({
      ok: false,
      error: { code: "KST_PROGRAM_SERVER_HOST_UNREACHABLE", reason: "host-unreachable" },
    });
    expect(control.counts.activate).toBe(activations + 1);
  });

  it("stops routing a mount whose release is no longer retained once its route is lost", async () => {
    const { service, owner, control, releases } = await lane();
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    const replacement = await servingHost();
    control.retarget(replacement.port());
    releases.delete("current");
    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        reason: "retired-activation",
        repair: { params: { activationId: a.activationId } },
      },
    });
    expect(owner.routeResets()).toEqual([]);
  });

  it("passes a pin-width shed through and drops the shed route", async () => {
    const { history, service, reconciler, owner, releases, host, control } = await lane({
      livePinWidth: 2,
    });
    const revision = await created(service, "demo", MAIN, panel("v1"));
    const entryId = entryOf(revision.material);
    const a = await opened(owner, "c1");
    const v2 = await host.publish("v2");
    await host.publish("v3");
    await host.host.activate("v2");
    history.accept(S2, APP);
    await reconciler.idle();
    releases.set("current", { selector: S2, image: v2 });
    const b = await opened(owner, "c2");

    // v3 needs a live-pin slot: the host sheds the oldest held image's activations. The page sees
    // its own client activation id; a shed route is not claimed back on that host.
    await host.host.activate("v3");
    const shed = {
      ok: false,
      error: expect.objectContaining({
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        reason: "pin-width-shed",
        repair: {
          id: "readmit-program",
          params: { reason: "pin-width-shed", activationId: a.activationId, entryId },
        },
      }),
    };
    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] }),
    ).toMatchObject(shed);
    const invokes = control.counts.invoke;
    expect(
      await owner.call({ activationId: a.activationId, browserClientId: "c1", entryId, args: [] }),
    ).toMatchObject({
      ok: false,
      error: expect.objectContaining({
        code: "KST_PROGRAM_DISPATCH_REFUSED",
        reason: "pin-width-shed",
      }),
    });
    expect(control.counts.invoke).toBe(invokes);
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: "hi b v1" });
  });
});

// A live ephemeral program's settled head is admitted on the host through the
// same successor message, exact dispatch, rebind and drain rules as a saved one, and nothing reaches the
// durable store.
describe("ephemeral programs on the program server host", () => {
  const shared = describeHost();
  const OTHER_EDIT = { ...APP, "src/Other.tsx": "export const other = 1;\n" };
  const counter = (tag: string) =>
    "let count = 0;\n" +
    `export function bump() { "use server"; count += 1; return count; }\n` +
    `export function greet(name: string) { "use server"; return "hi " + name + " ${tag}"; }\n` +
    `export default function Panel() { return <button onClick={() => { bump(); greet("ada"); }}>go</button>; }\n`;

  /**
   * A lane whose "demo" is a live ephemeral program, held in memory beside an empty durable store.
   * `application`: the application created it, so its activations reference it; the program grace
   * runs on this clock.
   */
  async function ephemeralLane(
    options: {
      readonly host?: () => Promise<ServedV1>;
      readonly application?: { readonly clock: ProjectBootstrapClock; readonly graceMs: number };
    } = {},
  ) {
    const store = new MemoryProgramStore({
      projectId: PROJECT,
      material: programMaterialCodecV1(),
    });
    const lifetimes = createProgramLifetimes({
      durable: store,
      marked: (id) => ids.ephemeral(id),
      ...(options.application === undefined
        ? {}
        : { clock: options.application.clock, programGraceMs: options.application.graceMs }),
    });
    const generation = {
      open: async () => undefined,
      mark: async () => {
        throw new Error("no conversation create here");
      },
    };
    const ids = createProgramIds({
      lifetimes,
      durable: store,
      generation: generation as unknown as Pick<FsProgramGenerationStore, "open" | "mark">,
    });
    ids.recover([]);
    ids.marked(
      "demo" as ProgramId,
      { persistence: "ephemeral", invocation: null },
      options.application === undefined ? undefined : "application",
    );
    const active = await lane({
      ids,
      store,
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(options.application === undefined
        ? {}
        : { reference: (id: string) => lifetimes.reference(id as ProgramId) }),
    });
    /** Settle `source` as the program's first revision, or as the successor of `from`. */
    async function settle(source: string, from?: { readonly revisionId: ProgramRevisionId }) {
      const files = [{ path: MAIN, source }];
      const result =
        from === undefined
          ? await active.service.create({ programId: "demo", files, persistence: "ephemeral" })
          : await active.service.update({
              programId: "demo",
              expectedHead: from.revisionId,
              files,
            });
      if (result.kind !== "saved") throw new Error(JSON.stringify(result));
      expect(active.service.persistence("demo" as ProgramId)).toBe("ephemeral");
      await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
      return result.revision;
    }
    /** Every durable record: none while the program is unsaved. */
    const durableRecords = () =>
      [
        PROGRAM_POINTER_DIRECTORY,
        PROGRAM_REVISION_DIRECTORY,
        PROGRAM_COMPATIBILITY_DIRECTORY,
        PROGRAM_SUSPENSION_DIRECTORY,
      ].flatMap((directory) => store.backing.paths(directory));
    return { ...active, settle, durableRecords, lifetimes };
  }

  it("an application-created program lives while an activation has it open: a reload, a second page and Helm's view keep it; once none has for the grace it ends closed", async () => {
    let now = 0;
    const timers = new Set<{ readonly at: number; readonly run: () => void }>();
    const clock: ProjectBootstrapClock = {
      now: () => now,
      schedule(delayMs, run) {
        const timer = { at: now + delayMs, run };
        timers.add(timer);
        return () => void timers.delete(timer);
      },
    };
    const advance = (ms: number) => {
      now += ms;
      for (const timer of [...timers].sort((left, right) => left.at - right.at)) {
        if (timer.at > now || !timers.has(timer)) continue;
        timers.delete(timer);
        timer.run();
      }
    };
    const active = await ephemeralLane({ host: shared, application: { clock, graceMs: 1_000 } });
    const { owner, lifetimes } = active;
    const demo = "demo" as ProgramId;
    await active.settle(CARD_SOURCE);
    const creator = await opened(owner, "c1");
    advance(5_000);
    // A reload: the old document releases its mount, the new one opens it again within the grace.
    await owner.release({ browserClientId: "c1", activationIds: [creator.activationId] });
    advance(900);
    await opened(owner, "c2");
    // A second tab opens it; the reloaded one's client ends (its tab was killed).
    await opened(owner, "c3");
    await owner.releaseClient("c2");
    advance(5_000);
    expect(lifetimes.has(demo)).toBe(true);
    // Helm's workspace view mounts it with its own document's client, as an activation; the last
    // application tab closes.
    await opened(owner, "helm-document");
    await owner.releaseClient("c3");
    advance(5_000);
    expect(lifetimes.has(demo)).toBe(true);
    // Helm stops showing it: nothing has it open.
    await owner.releaseClient("helm-document");
    advance(999);
    expect(lifetimes.has(demo)).toBe(true);
    advance(1);
    await until(() => lifetimes.ended(demo) !== null);
    expect(lifetimes.ended(demo)).toMatchObject({
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "closed", programId: "demo" } },
    });
  });

  it("calls a new server function of the settled head with exact dispatch", async () => {
    const active = await ephemeralLane({ host: shared });
    const { owner, control } = active;
    const r0 = await active.settle(CARD_SOURCE);
    const a = await opened(owner, "c1");
    expect(control.counts.activate).toBe(0);

    // The successor adds a server function: the mount follows the settled head, server side first.
    const r1 = await active.settle(panel("e1"), r0);
    const issued = await owner.update({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    expect(issued).toMatchObject({ ok: true, revisionId: r1.revisionId });
    expect(
      await owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: r1.revisionId,
      }),
    ).toEqual({ ok: true });
    const entryId = entryOf(r1.material);
    expect(entryId).toMatch(/^server:karst-programs\/demo\/Main\.tsx#greet@b3:[0-9a-f]{32}$/u);
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["ada"],
      }),
    ).toEqual({ ok: true, value: "hi ada e1" });
    // A new mount opens the settled head and shares its server activation.
    const b = await opened(owner, "c2");
    expect(b.revisionId).toBe(r1.revisionId);
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId,
        args: ["bo"],
      }),
    ).toEqual({ ok: true, value: "hi bo e1" });
    expect(control.counts.activate).toBe(1);
    // Dispatch is by the exact entry identity, never by name.
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId: `${entryId}x`,
        args: [],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "unknown-entry"));
    expect(active.durableRecords()).toEqual([]);
  });

  it("drains the predecessor entry after an update while its last client stays on it", async () => {
    const active = await ephemeralLane({ host: shared });
    const { owner, control } = active;
    const r = await active.settle(counter("e1"));
    const a = await opened(owner, "c1");
    const b = await opened(owner, "c2");
    const bump = entryOf(r.material, "bump");
    const greetR = entryOf(r.material, "greet");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: bump,
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });

    const t = await active.settle(counter("e2"), r);
    const greetT = entryOf(t.material, "greet");
    expect(greetT).not.toBe(greetR);
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({ ok: true, revisionId: t.revisionId });
    // The main updates in place; b, still on R, is served by an R straggler.
    await until(() => control.counts.activate === 2);
    expect(
      await owner.call({
        activationId: b.activationId,
        browserClientId: "c2",
        entryId: greetR,
        args: ["b"],
      }),
    ).toEqual({ ok: true, value: "hi b e1" });
    expect(
      await owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: t.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: bump,
        args: [],
      }),
    ).toEqual({ ok: true, value: 2 });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: greetT,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a e2" });
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: greetR,
        args: ["a"],
      }),
    ).toMatchObject(refusedCall("KST_PROGRAM_DISPATCH_REFUSED", "superseded-entry"));

    // The predecessor's last client leaves: its straggler retires and drains.
    await owner.releaseClient("c2");
    await until(() => control.counts.retire === 1);
    expect(
      owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => [row.role, row.revisionId]),
    ).toEqual([["main", t.revisionId]]);
    expect(active.durableRecords()).toEqual([]);
  });

  it("rebinds a mount across a project edit outside its roster, keeping its activation and server route", async () => {
    const active = await ephemeralLane();
    const { owner, host, reconciler } = active;
    const r = await active.settle(panel("e1"));
    const entryId = entryOf(r.material);
    const a = await opened(owner, "c1");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a e1" });

    const next = await host.publish("v2");
    await host.host.activate("v2");
    active.history.accept(S2, OTHER_EDIT);
    await reconciler.idle();
    active.releases.set("next", { selector: S2, image: next });
    // Its first evaluation at the edit settled the unchanged head, in memory.
    await reconciler.eligibility("demo", { waitMs: 5_000, activate: true });
    expect(await reconciler.status("demo")).toMatchObject({
      head: r.revisionId,
      selector: S2,
      eligibility: "eligible",
      compatibility: { verdict: "qualified" },
    });
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toEqual({ ok: true });
    expect(
      owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => row.sourceReleaseImageId),
    ).toEqual([next.releaseImageId]);
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId,
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a e1" });
    expect(active.durableRecords()).toEqual([]);
  });

  it("refuses its running activation's update and rebind once a removed import suspends it", async () => {
    const active = await ephemeralLane({ host: shared });
    const { owner, reconciler } = active;
    const r = await active.settle(
      `import { AppBadge } from "../../src/Badge";\n` +
        `export function greet(name: string) { "use server"; return "hi " + name; }\n` +
        `export default function Panel() { return <div><AppBadge /><button onClick={() => greet("ada")}>go</button></div>; }\n`,
    );
    const a = await opened(owner, "c1");
    expect(
      await owner.call({
        activationId: a.activationId,
        browserClientId: "c1",
        entryId: entryOf(r.material),
        args: ["a"],
      }),
    ).toEqual({ ok: true, value: "hi a" });

    // The application removes the export the program imports: the head is suspended in memory.
    const C = selector("c");
    active.history.accept(C, {});
    await reconciler.idle();
    active.releases.set("current", { selector: C, image: active.image });
    active.releases.set("next", { selector: C, image: active.image });
    await reconciler.eligibility("demo", { waitMs: 5_000, activate: true });
    expect(await reconciler.status("demo")).toMatchObject({
      head: r.revisionId,
      selector: C,
      eligibility: "suspended",
    });
    const suspended = [
      {
        code: "KST_PROGRAM_SUSPENDED",
        repair: {
          params: {
            reason: "program-suspended",
            programId: "demo",
            acceptedRecordId: C.acceptedRecordId,
          },
        },
      },
      { code: "KST_UNRESOLVED_IMPORT" },
    ];
    expect(
      await owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("next"),
      }),
    ).toMatchObject({ ok: false, diagnostics: suspended });
    expect(
      await owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({ ok: false, diagnostics: suspended });
    expect(active.durableRecords()).toEqual([]);
  });
});

// A settled ephemeral head is the
// activation and preview basis, including its admitted server projection. Its activation status
// stays apart from the settled head, and an ended program refuses KST_PROGRAM_ENDED.
describe("ephemeral activation and previews", () => {
  const shared = describeHost();
  const counter = (tag: string, label = "go") =>
    "let count = 0;\n" +
    `export function bump() { "use server"; count += 1; return count; }\n` +
    `export function greet(name: string) { "use server"; return "hi " + name + " ${tag}"; }\n` +
    `export default function Panel() { return <button onClick={() => { bump(); greet("ada"); }}>${label}</button>; }\n`;
  const KST_PROGRAM_SERVER_INIT_FAILED = Object.freeze({
    origin: "refusal" as const,
    name: "ProgramServerRuntimeError",
    message: "reverted",
    code: "KST_PROGRAM_SERVER_INIT_FAILED",
    fault: "user" as const,
    reason: "initialization-threw",
    repair: {
      id: "resubmit-program",
      params: {
        reason: "initialization-threw",
        activationId: "x",
        programRevisionId: "r",
        causeCode: null,
      },
    },
  });

  /**
   * A lane whose "demo" is a live ephemeral program in memory, with its lifetime record. With
   * `endPath` its end runs the runtime's teardown of the owner, reconciler and service.
   */
  async function ephemeralLane(
    options: { readonly endPath?: boolean; readonly host?: () => Promise<ServedV1> } = {},
  ) {
    const store = new MemoryProgramStore({
      projectId: PROJECT,
      material: programMaterialCodecV1(),
    });
    const lifetimes = createProgramLifetimes({
      durable: store,
      marked: (id) => ids.ephemeral(id),
    });
    const generation = {
      open: async () => undefined,
      mark: async () => {
        throw new Error("no conversation create here");
      },
    };
    const ids = createProgramIds({
      lifetimes,
      durable: store,
      generation: generation as unknown as Pick<FsProgramGenerationStore, "open" | "mark">,
    });
    ids.recover([]);
    ids.marked("demo" as ProgramId, { persistence: "ephemeral", invocation: null });
    const active = await lane({
      ids,
      store,
      ...(options.host === undefined ? {} : { host: options.host }),
      ...(options.endPath === true
        ? {
            ended: (id: string) => lifetimes.ended(id as ProgramId) as ProgramDiagnostic | null,
          }
        : {}),
    });
    if (options.endPath === true) {
      lifetimes.teardown("activations", (change) =>
        active.owner.programEnded(change.programId, change.diagnostic as ProgramDiagnostic),
      );
      lifetimes.teardown("reconciler", (change) => {
        active.reconciler.programEnded(change.programId);
      });
      lifetimes.teardown("service", (change) => {
        active.service.programEnded(change.programId);
      });
    }
    /** Settle `source` as the program's first revision, or as the successor of `from`, from another conversation. */
    async function settle(source: string, from?: { readonly revisionId: ProgramRevisionId }) {
      const files = [{ path: MAIN, source }];
      const result =
        from === undefined
          ? await active.service.create({ programId: "demo", files, persistence: "ephemeral" })
          : await active.service.update({
              programId: "demo",
              expectedHead: from.revisionId,
              files,
            });
      if (result.kind !== "saved") throw new Error(JSON.stringify(result));
      await active.reconciler.eligibility("demo", { waitMs: 1_000, activate: true });
      return result.revision;
    }
    /** A qualified client-only candidate of `source` against the lane's source. */
    async function candidate(source: string) {
      const result = await assembleProgram(
        { programId: "demo", files: [{ path: MAIN, source }], selector: S1 },
        {
          records: {
            program: { readCatalogRecords: async () => new Map() },
            project: { readCatalogRecords: () => new Map() },
          },
          history: active.history.port,
          dependencies: { dependsOn: () => false },
        },
      );
      if (!result.ok) throw new Error(JSON.stringify(result));
      return result.material;
    }
    async function preview(expectedHead: string, source: string) {
      const begun = await active.owner.streams.begin({ programId: "demo", expectedHead });
      if (!begun.ok) throw new Error(JSON.stringify(begun));
      expect(
        await active.owner.streams.candidate({
          streamId: begun.streamId,
          material: await candidate(source),
        }),
      ).toMatchObject({ ok: true, kind: "applied" });
      return begun.streamId;
    }
    const call = (
      client: string,
      activationId: string,
      entryId: string,
      args: unknown[] = [client],
    ) => active.owner.call({ activationId, browserClientId: client, entryId, args });
    const routes = () =>
      active.owner
        .inspect()
        .filter((row) => row.state !== "gone")
        .map((row) => ({
          role: row.role,
          revisionId: row.revisionId,
          clients: [...row.clientActivationIds].sort(),
        }))
        .sort((left, right) =>
          `${left.role}${left.revisionId}`.localeCompare(`${right.role}${right.revisionId}`),
        );
    const durableRecords = () =>
      [
        PROGRAM_POINTER_DIRECTORY,
        PROGRAM_REVISION_DIRECTORY,
        PROGRAM_COMPATIBILITY_DIRECTORY,
        PROGRAM_SUSPENSION_DIRECTORY,
      ].flatMap((directory) => store.backing.paths(directory));
    return { ...active, lifetimes, settle, candidate, preview, call, routes, durableRecords };
  }

  it("saves the running program in place: no new successor, server activation or update, and its preview continues", async () => {
    const active = await ephemeralLane({ endPath: true, host: shared });
    const e0 = await active.settle(counter("e0"));
    const a = await opened(active.owner, "c1");
    const bump = entryOf(e0.material, "bump");
    expect(await active.call("c1", a.activationId, bump, [])).toEqual({ ok: true, value: 1 });
    // A preview on the settled head is streaming to c1 when the save lands.
    const streamId = await active.preview(e0.revisionId, counter("e0", "preview"));
    const streamed = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    if (!streamed.ok || streamed.kind !== "streamed") throw new Error(JSON.stringify(streamed));
    const counts = { ...active.control.counts };
    /** Server activations started, updated in place and retired: none after the save. */
    const lifecycle = () => ({
      activate: active.control.counts.activate,
      update: active.control.counts.update,
      retire: active.control.counts.retire,
    });
    const before = lifecycle();
    const events: unknown[] = [];
    active.owner.subscribe((event) => events.push(event));

    expect(
      await active.service.saveEphemeral(
        { programId: "demo", expectedHead: e0.revisionId },
        async () => undefined,
      ),
    ).toMatchObject({ kind: "saved", head: e0.revisionId, resumed: false });
    expect([active.service.persistence("demo"), active.lifetimes.has("demo" as ProgramId)]).toEqual(
      ["durable", false],
    );
    expect(active.durableRecords().length).toBeGreaterThan(0);
    await active.reconciler.idle();
    // The head did not move: the mount is told the program changed, and nothing updates. The
    // preview still owns the mount.
    expect(await active.reconciler.status("demo")).toMatchObject({
      head: e0.revisionId,
      eligibility: "eligible",
    });
    expect(
      await active.owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        { code: "KST_PROGRAM_PREVIEW_BUSY", repair: { params: { reason: "stream-running" } } },
      ],
    });
    expect(lifecycle()).toEqual(before);
    expect(await active.call("c1", a.activationId, bump, [])).toEqual({ ok: true, value: 2 });
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: streamed.revisionId,
      }),
    ).toEqual({ ok: true });
    // Cancelling the preview returns the mount to the same head, which it already runs.
    expect(await active.owner.streams.end({ streamId, outcome: "abandoned" })).toEqual({
      ok: true,
      outcome: "abandoned",
    });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({ ok: true, kind: "ended", outcome: "abandoned", revisionId: e0.revisionId });
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: e0.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(
      await active.owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_ALREADY_AT_HEAD",
          repair: { params: { reason: "head-running" } },
        },
      ],
    });
    expect(lifecycle()).toEqual(before);
    // A joining browser activates the same head on the same server activation.
    const b = await opened(active.owner, "c2");
    expect(b.revisionId).toBe(e0.revisionId);
    expect(await active.call("c2", b.activationId, bump, [])).toEqual({ ok: true, value: 3 });
    expect(lifecycle()).toEqual(before);
    expect(counts.activate).toBe(1);
    // Discard no longer applies.
    expect(await active.lifetimes.end("demo" as ProgramId, "discarded")).toMatchObject({
      ok: true,
      persistence: "durable",
    });
    expect(await active.call("c1", a.activationId, bump, [])).toEqual({ ok: true, value: 4 });
    expect(events.length).toBeGreaterThan(0);
  });

  /** E0 runs in c1's mount; E1 settles but its in-place activation reverts on the host. */
  async function failedActivation() {
    const active = await ephemeralLane({ host: shared });
    const e0 = await active.settle(counter("e0"));
    const a = await opened(active.owner, "c1");
    expect(await active.call("c1", a.activationId, entryOf(e0.material, "bump"), [])).toEqual({
      ok: true,
      value: 1,
    });
    const e1 = await active.settle(counter("e1"), e0);
    active.control.refuseUpdate(KST_PROGRAM_SERVER_INIT_FAILED);
    expect(
      await active.owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_MOUNT_NOT_UPDATED",
          repair: { params: { reason: "server-update-failed", revisionId: e1.revisionId } },
        },
        { code: "KST_PROGRAM_SERVER_INIT_FAILED" },
      ],
    });
    return { ...active, e0, e1, a };
  }

  it("settles E1 whose activation fails while E0 keeps running", async () => {
    const active = await failedActivation();
    const { e0, e1, a } = active;
    // E1 is the settled head, eligible and unsaved; the mount still runs E0 with its state.
    expect(await active.reconciler.status("demo")).toMatchObject({
      head: e1.revisionId,
      eligibility: "eligible",
    });
    expect(active.service.persistence("demo")).toBe("ephemeral");
    expect(active.routes()).toEqual([
      { role: "main", revisionId: e0.revisionId, clients: [a.activationId] },
    ]);
    expect(await active.call("c1", a.activationId, entryOf(e0.material, "bump"), [])).toEqual({
      ok: true,
      value: 2,
    });
    expect(await active.call("c1", a.activationId, entryOf(e0.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 e0",
    });
    // The page reports the revision its instance kept; the owner records it.
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: e0.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(active.durableRecords()).toEqual([]);
  });

  it("runs browsers on different revisions and withholds E1 previews from the browser still running E0", async () => {
    const active = await failedActivation();
    const { e0, e1, a } = active;
    // A joining browser activates the settled head E1 fresh; c1 keeps E0 on a straggler.
    const b = await opened(active.owner, "c2");
    expect(b.revisionId).toBe(e1.revisionId);
    expect(active.routes()).toEqual([
      { role: "main", revisionId: e1.revisionId, clients: [b.activationId] },
      { role: "straggler", revisionId: e0.revisionId, clients: [a.activationId] },
    ]);
    expect(await active.call("c1", a.activationId, entryOf(e0.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 e0",
    });
    expect(await active.call("c2", b.activationId, entryOf(e1.material, "greet"))).toEqual({
      ok: true,
      value: "hi c2 e1",
    });
    // The status read reports both running revisions; another program has none.
    expect(active.owner.running("demo")).toEqual([e0.revisionId, e1.revisionId].sort());
    expect(active.owner.running("other")).toEqual([]);

    // A preview built on E1 reaches only the browser running E1; it calls E1's admitted server entries.
    await active.preview(e1.revisionId, counter("e1", "preview"));
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toEqual({ ok: true, kind: "idle" });
    const streamed = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c2",
      activationId: b.activationId,
    });
    if (!streamed.ok || streamed.kind !== "streamed") throw new Error(JSON.stringify(streamed));
    expect(programSuccessorFacts(streamed.successor).binding.predecessorProgramRevisionId).toBe(
      e1.revisionId,
    );
    expect(
      await active.owner.updated({
        browserClientId: "c2",
        activationId: b.activationId,
        revisionId: streamed.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(await active.call("c2", b.activationId, entryOf(e1.material, "greet"))).toEqual({
      ok: true,
      value: "hi c2 e1",
    });
    // A streamed candidate is not a revision: c2 still reports E1, the revision it reverts to.
    expect(active.owner.running("demo")).toEqual([e0.revisionId, e1.revisionId].sort());
    expect(active.control.counts.update).toBe(1);
    expect(active.durableRecords()).toEqual([]);
  });

  it("activates the settled head for a joining browser before it receives the current preview", async () => {
    const active = await ephemeralLane({ host: shared });
    const e0 = await active.settle(counter("e0"));
    const e1 = await active.settle(counter("e1"), e0);
    await active.preview(e1.revisionId, counter("e1", "preview"));
    const joined = await opened(active.owner, "c3");
    expect(joined.revisionId).toBe(e1.revisionId);
    expect(programSuccessorFacts(joined.successor).binding.programRevisionId).toBe(e1.revisionId);
    const streamed = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c3",
      activationId: joined.activationId,
    });
    expect(streamed).toMatchObject({ ok: true, kind: "streamed" });
    expect((streamed as { revisionId: string }).revisionId).not.toBe(e1.revisionId);
  });

  it("returns a cancelled preview to the latest settled revision, never an older one", async () => {
    const active = await ephemeralLane({ host: shared });
    const e0 = await active.settle(counter("e0"));
    const e1 = await active.settle(counter("e1"), e0);
    const a = await opened(active.owner, "c1");
    const run = async (streamId: string) => {
      const streamed = await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      });
      if (!streamed.ok || streamed.kind !== "streamed") throw new Error(JSON.stringify(streamed));
      expect(
        await active.owner.updated({
          browserClientId: "c1",
          activationId: a.activationId,
          revisionId: streamed.revisionId,
        }),
      ).toEqual({ ok: true });
      return streamId;
    };
    // E0 -> another conversation settles E1 -> a preview on E1 is cancelled: back to E1.
    const first = await run(await active.preview(e1.revisionId, counter("e1", "first")));
    expect(await active.owner.streams.end({ streamId: first, outcome: "abandoned" })).toEqual({
      ok: true,
      outcome: "abandoned",
    });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({ ok: true, kind: "ended", outcome: "abandoned", revisionId: e1.revisionId });
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: e1.revisionId,
      }),
    ).toEqual({ ok: true });
    // E2 settles during a second preview: the preview ends and the mount moves to E2, not back to E1.
    const second = await run(await active.preview(e1.revisionId, counter("e1", "second")));
    const e2 = await active.settle(counter("e2"), e1);
    expect(await active.owner.streams.end({ streamId: second, outcome: "abandoned" })).toEqual({
      ok: true,
      outcome: "abandoned",
    });
    const ended = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    expect(ended).toMatchObject({ ok: true, kind: "ended", revisionId: e2.revisionId });
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: e2.revisionId,
      }),
    ).toEqual({ ok: true });
    expect(await active.call("c1", a.activationId, entryOf(e2.material, "greet"))).toEqual({
      ok: true,
      value: "hi c1 e2",
    });
    expect(active.durableRecords()).toEqual([]);
  });

  it("updates one mount and its server activation in place on each settlement", async () => {
    const active = await ephemeralLane({ host: shared });
    let head = await active.settle(counter("e0"));
    const a = await opened(active.owner, "c1");
    expect(await active.call("c1", a.activationId, entryOf(head.material, "bump"), [])).toEqual({
      ok: true,
      value: 1,
    });
    for (const [index, tag] of ["e1", "e2"].entries()) {
      head = await active.settle(counter(tag), head);
      expect(
        await active.owner.update({
          interpreted: NO_RECORD,
          browserClientId: "c1",
          activationId: a.activationId,
        }),
      ).toMatchObject({ ok: true, revisionId: head.revisionId });
      expect(
        await active.owner.updated({
          browserClientId: "c1",
          activationId: a.activationId,
          revisionId: head.revisionId,
        }),
      ).toEqual({ ok: true });
      // The same server activation, updated in place: the module state carries on.
      expect(await active.call("c1", a.activationId, entryOf(head.material, "bump"), [])).toEqual({
        ok: true,
        value: index + 2,
      });
      expect(await active.call("c1", a.activationId, entryOf(head.material, "greet"))).toEqual({
        ok: true,
        value: `hi c1 ${tag}`,
      });
    }
    expect(active.control.counts).toMatchObject({ activate: 1, update: 2 });
    expect(active.routes()).toEqual([
      { role: "main", revisionId: head.revisionId, clients: [a.activationId] },
    ]);
    expect(active.durableRecords()).toEqual([]);
  });

  it("refuses an ended program's open, head following and preview with KST_PROGRAM_ENDED", async () => {
    const active = await ephemeralLane({ host: shared });
    const e0 = await active.settle(counter("e0"));
    const a = await opened(active.owner, "c1");
    expect(await active.lifetimes.end("demo", "released")).toMatchObject({
      ok: true,
      persistence: "ephemeral",
    });
    const ended = [
      { code: "KST_PROGRAM_ENDED", repair: { params: { reason: "released", programId: "demo" } } },
    ];
    expect(
      await active.owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c2",
      }),
    ).toMatchObject({ ok: false, diagnostics: ended });
    expect(
      await active.owner.update({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({ ok: false, diagnostics: ended });
    for (const expectedHead of [e0.revisionId, null]) {
      expect(await active.owner.streams.begin({ programId: "demo", expectedHead })).toMatchObject({
        ok: false,
        diagnostics: ended,
      });
    }
    // A rebind answers the ended program's KST_PROGRAM_ENDED too.
    expect(
      await active.owner.rebind({
        browserClientId: "c1",
        activationId: a.activationId,
        successor: release("current"),
      }),
    ).toMatchObject({ ok: false, diagnostics: ended });
    // Status answers the terminal ended row.
    expect(await active.owner.status(["demo", "never"])).toEqual([
      {
        programId: "demo",
        eligibility: "ended",
        head: null,
        diagnostics: [expect.objectContaining({ code: "KST_PROGRAM_ENDED" })],
      },
    ]);
  });

  it("refuses a previewing mount's stream directive with KST_PROGRAM_ENDED once the program ended, instead of reverting", async () => {
    const active = await ephemeralLane({ host: shared });
    const e0 = await active.settle(counter("e0"));
    const a = await opened(active.owner, "c1");
    const streamId = await active.preview(e0.revisionId, counter("e0", "preview"));
    const streamed = await active.owner.stream({
      interpreted: NO_RECORD,
      browserClientId: "c1",
      activationId: a.activationId,
    });
    if (!streamed.ok || streamed.kind !== "streamed") throw new Error(JSON.stringify(streamed));
    expect(
      await active.owner.updated({
        browserClientId: "c1",
        activationId: a.activationId,
        revisionId: streamed.revisionId,
      }),
    ).toEqual({ ok: true });
    await active.lifetimes.end("demo", "discarded");
    expect(await active.owner.streams.end({ streamId, outcome: "abandoned" })).toEqual({
      ok: true,
      outcome: "abandoned",
    });
    expect(
      await active.owner.stream({
        interpreted: NO_RECORD,
        browserClientId: "c1",
        activationId: a.activationId,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "discarded", programId: "demo" } },
        },
      ],
    });
  });

  it("never runs a new program's first preview once it ended", async () => {
    const active = await ephemeralLane({ host: shared });
    const begun = await active.owner.streams.begin({ programId: "demo", expectedHead: null });
    if (!begun.ok) throw new Error(JSON.stringify(begun));
    const material = await active.candidate(CARD_SOURCE.replace("card", "first"));
    expect(
      await active.owner.streams.candidate({ streamId: begun.streamId, material }),
    ).toMatchObject({ ok: true, kind: "applied" });
    await active.lifetimes.end("demo", "released");
    const ended = [
      { code: "KST_PROGRAM_ENDED", repair: { params: { reason: "released", programId: "demo" } } },
    ];
    // The gate's KST_PROGRAM_ENDED is not a missing program: no preview-only activation opens.
    expect(
      await active.owner.open({
        interpreted: NO_RECORD,
        programId: "demo",
        release: release("current"),
        browserClientId: "c1",
      }),
    ).toMatchObject({ ok: false, diagnostics: ended });
    expect(
      await active.owner.streams.candidate({ streamId: begun.streamId, material }),
    ).toMatchObject({ ok: false, diagnostics: ended });
    expect(
      await active.owner.streams.candidate({ streamId: begun.streamId, material }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_PREVIEW_REQUEST_INVALID",
          repair: { params: { reason: "stream-unknown" } },
        },
      ],
    });
    expect(active.owner.inspect()).toEqual([]);
  });

  it("binds a first preview's projection to the candidate issued before a newer chunk arrives", async () => {
    const active = await ephemeralLane({ host: shared });
    const begun = await active.owner.streams.begin({ programId: "demo", expectedHead: null });
    if (!begun.ok) throw new Error(JSON.stringify(begun));
    const material = await active.candidate(CARD_SOURCE);
    const firstId = `pcp1_b3:${"a".repeat(32)}`;
    const nextId = `pcp1_b3:${"b".repeat(32)}`;
    const first = await active.owner.streams.candidate({
      streamId: begun.streamId,
      material,
      partialProjectionId: firstId,
    });
    expect(first).toMatchObject({ ok: true, kind: "applied", seq: 1 });

    // The open captures candidate one, then waits for the accepted occurrence. Candidate two has
    // the same code but a distinct qualified projection and must not relabel the issued code.
    const load = active.history.port.loadAcceptedRevision.bind(active.history.port);
    let resume!: () => void;
    let reached!: () => void;
    const held = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const loading = new Promise<void>((resolve) => {
      reached = resolve;
    });
    Object.assign(active.history.port, {
      loadAcceptedRevision: async (...args: Parameters<typeof load>) => {
        reached();
        await held;
        return load(...args);
      },
    });
    const opening = active.owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
    });
    await loading;
    try {
      expect(
        await active.owner.streams.candidate({
          streamId: begun.streamId,
          material,
          partialProjectionId: nextId,
        }),
      ).toMatchObject({ ok: true, kind: "applied", seq: 2 });
    } finally {
      resume();
    }
    const opened = await opening;
    if (!opened.ok) throw new Error(JSON.stringify(opened.diagnostics));
    expect(opened.revisionId).toBe(
      first.ok && first.kind === "applied" ? first.revisionId : undefined,
    );
    expect(programSuccessorFacts(opened.successor).binding.stream).toEqual({
      streamId: begun.streamId,
      seq: 1,
      partialProjectionId: firstId,
    });
  });

  it("program end drains an in-flight call, retires every server activation and refuses later references KST_PROGRAM_ENDED", async () => {
    const active = await ephemeralLane({ endPath: true, host: shared });
    // A loopback endpoint that answers only when the test lets it: the server call waits on it.
    const held: Array<() => void> = [];
    const endpoint = createServer((_request, response) => {
      held.push(() => response.end("drained"));
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${String((endpoint.address() as AddressInfo).port)}/`;
    try {
      const waiting = (tag: string) =>
        counter(tag).replace(
          "export default",
          `export async function wait(url: string) { "use server"; return (await (await fetch(url)).text()) + " ${tag}"; }\nexport default`,
        );
      const e0 = await active.settle(waiting("e0"));
      const a = await opened(active.owner, "c1");
      const e1 = await active.settle(waiting("e1"), e0);
      // c2 joins at E1: the main moves to E1 and c1 stays on an E0 straggler.
      const b = await opened(active.owner, "c2");
      expect(active.routes()).toEqual([
        { role: "main", revisionId: e1.revisionId, clients: [b.activationId] },
        { role: "straggler", revisionId: e0.revisionId, clients: [a.activationId] },
      ]);
      const streamId = await active.preview(
        e1.revisionId,
        waiting("e1").replace(">go<", ">preview<"),
      );
      const changes: string[] = [];
      active.owner.subscribe((event) => {
        if (event.kind === undefined) changes.push(event.programId);
      });
      const activated = active.control.counts.activate;

      const inFlight = active.call("c1", a.activationId, entryOf(e0.material, "wait"), [url]);
      await until(() => held.length === 1);
      const result = await active.lifetimes.end("demo", "discarded");
      if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
      // End answered with the call still running; the teardown waits for its drain.
      let tornDown = false;
      void result.teardown.then(() => {
        tornDown = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(tornDown).toBe(false);
      held.shift()!();
      // The call that was running when the program ended drains: it finishes with its answer.
      expect(await inFlight).toEqual({ ok: true, value: "drained e0" });
      expect(await result.teardown).toEqual([]);
      expect(active.control.counts.retire).toBe(2);
      expect(active.owner.inspect().filter((row) => row.state !== "gone")).toEqual([]);
      expect(active.owner.pendingRetirements()).toEqual([]);
      // The change event that stops mounts went out; the stream ended with the program.
      expect(changes).toContain("demo");
      expect(await active.owner.streams.end({ streamId, outcome: "admitted" })).toEqual({
        ok: true,
        outcome: "abandoned",
      });
      const ended = [
        {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "discarded", programId: "demo" } },
        },
      ];
      const callEnded = {
        ok: false,
        error: {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "discarded", programId: "demo" } },
        },
      };
      expect(await active.call("c1", a.activationId, entryOf(e0.material, "greet"))).toMatchObject(
        callEnded,
      );
      expect(await active.call("c2", b.activationId, entryOf(e1.material, "greet"))).toMatchObject(
        callEnded,
      );
      expect(
        await active.owner.update({
          interpreted: NO_RECORD,
          browserClientId: "c2",
          activationId: b.activationId,
        }),
      ).toMatchObject({ ok: false, diagnostics: ended });
      expect(
        await active.owner.stream({
          interpreted: NO_RECORD,
          browserClientId: "c2",
          activationId: b.activationId,
        }),
      ).toMatchObject({ ok: false, diagnostics: ended });
      expect(
        await active.owner.updated({
          browserClientId: "c2",
          activationId: b.activationId,
          revisionId: e1.revisionId,
        }),
      ).toMatchObject({ ok: false, diagnostics: ended });
      expect(
        await active.owner.rebind({
          browserClientId: "c2",
          activationId: b.activationId,
          successor: release("current"),
        }),
      ).toMatchObject({ ok: false, diagnostics: ended });
      expect(
        await active.owner.open({
          interpreted: NO_RECORD,
          programId: "demo",
          release: release("current"),
          browserClientId: "c3",
        }),
      ).toMatchObject({ ok: false, diagnostics: ended });
      expect(await active.owner.status(["demo"])).toMatchObject([
        { programId: "demo", eligibility: "ended", head: null, diagnostics: ended },
      ]);
      // Another browser client cannot read the KST_PROGRAM_ENDED of an activation that is not its own.
      expect(await active.call("c2", a.activationId, entryOf(e0.material, "greet"))).toMatchObject({
        ok: false,
        error: {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "unknown-activation" } },
        },
      });
      // Once its browser releases it, the activation is simply unknown.
      await active.owner.release({ browserClientId: "c1", activationIds: [a.activationId] });
      expect(await active.call("c1", a.activationId, entryOf(e0.material, "greet"))).toMatchObject({
        ok: false,
        error: {
          code: "KST_PROGRAM_DISPATCH_REFUSED",
          repair: { params: { reason: "unknown-activation" } },
        },
      });
      // Nothing of the ended program started on the host again, and nothing is left in memory.
      expect(active.control.counts.activate).toBe(activated);
      expect(await active.service.open("demo" as ProgramId)).toBeNull();
      expect(await active.service.list()).toEqual([]);
      expect(active.durableRecords()).toEqual([]);
    } finally {
      endpoint.close();
    }
  });

  it("reports a server retirement the host left unanswered as the end's failure, after one immediate retry", async () => {
    // One failed retire is retried at once and lands; two leave the activation pending and fail the step.
    for (const failures of [1, 2]) {
      const active = await ephemeralLane({ endPath: true, host: shared });
      await active.settle(counter("e0"));
      await opened(active.owner, "c1");
      const [server] = active.owner.inspect();
      if (server === undefined) throw new Error("no server activation");
      for (let index = 0; index < failures; index += 1) active.control.failRetire();
      const result = await active.lifetimes.end("demo", "discarded");
      if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
      const teardown = await result.teardown;
      expect(active.control.counts.retire).toBe(2);
      if (failures === 1) {
        expect(teardown).toEqual([]);
        expect(active.owner.pendingRetirements()).toEqual([]);
      } else {
        expect(
          teardown.map((failure) => [failure.owner, (failure.error as Error).message]),
        ).toEqual([["activations", expect.stringContaining(server.serverActivationId)]]);
        expect(active.owner.pendingRetirements()).toEqual([server.serverActivationId]);
      }
    }
  });

  it("an open racing the program end answers KST_PROGRAM_ENDED, not a retired activation", async () => {
    const active = await ephemeralLane({ endPath: true, host: shared });
    await active.settle(counter("e0"));
    // The open waits on its server activation's start while the program ends.
    const unhold = active.control.hold();
    const opening = active.owner.open({
      interpreted: NO_RECORD,
      programId: "demo",
      release: release("current"),
      browserClientId: "c1",
    });
    await until(() => active.control.counts.activate === 1);
    const result = await active.lifetimes.end("demo", "released");
    if (!result.ok || result.persistence !== "ephemeral") throw new Error(JSON.stringify(result));
    unhold();
    expect(await opening).toMatchObject({
      ok: false,
      diagnostics: [
        {
          code: "KST_PROGRAM_ENDED",
          repair: { params: { reason: "released", programId: "demo" } },
        },
      ],
    });
    expect(await result.teardown).toEqual([]);
    expect(active.owner.inspect().filter((row) => row.state !== "gone")).toEqual([]);
    expect(active.control.counts.retire).toBe(1);
  });
});

describe("Program change events", () => {
  it("reports saves and settlements by program id", async () => {
    const { history, service, reconciler, owner } = await lane();
    const events: string[] = [];
    const stop = owner.subscribe((event) => events.push(event.programId));
    const r = await created(service, "demo", MAIN, panel("v1"));
    await Promise.resolve();
    expect(events).toEqual(["demo"]);
    // Settlement against new source, at the program's next activation, reports it.
    history.accept(S2, APP);
    await reconciler.eligibility("demo", { waitMs: 5_000, activate: true });
    await reconciler.idle();
    await Promise.resolve();
    expect(events.length).toBeGreaterThan(1);
    expect(new Set(events)).toEqual(new Set(["demo"]));
    const seen = events.length;
    stop();
    await service.update({
      programId: "demo",
      expectedHead: r.revisionId,
      files: [{ path: MAIN, source: panel("v2") }],
    });
    await Promise.resolve();
    expect(events).toHaveLength(seen);
  });
});

describe("Program server record issuance", () => {
  const serverBases = assemblingBasisPort({
    records: {
      program: { readCatalogRecords: async () => new Map() },
      project: { readCatalogRecords: () => new Map() },
    },
    dependencies: { dependsOn: () => false },
    servedServerModules: async () => new Set(["app/main.js"]),
  });
  it("prepares external rows against the served image's ESM partition as the real host admits them", async () => {
    const APP_JS = `"use server";\nexport let count = 0;\nexport function bump() { count = count + 1; return count; }\nexport function tag() { return 1; }\n`;
    const APP_TS = `"use server";\nexport let count = 0;\nexport function bump(): number { count = count + 1; return count; }\n`;
    const TOOLS = "karst-programs/tools/Main.tsx";
    const source =
      `import { bump, count } from "../../app/main";\n` +
      `export function tick() { "use server"; bump(); return count; }\n` +
      `export default function Tools() { return <button onClick={() => tick()}>tick</button>; }\n`;
    const history = acceptedHistory();
    history.accept(S1, { "app/main.ts": APP_TS });
    const assembled = await assembleProgram(
      { programId: "tools", files: [{ path: TOOLS, source }], selector: S1 },
      {
        records: {
          program: { readCatalogRecords: async () => new Map() },
          project: { readCatalogRecords: () => new Map() },
        },
        history: history.port,
        dependencies: { dependsOn: () => false },
        servedServerModules: async () => new Set(["app/main.js"]),
      },
    );
    if (!assembled.ok) throw new Error(JSON.stringify(assembled.diagnostics));
    expect(
      assembled.material.externalLinks
        .filter((row) => row.projection === "server")
        .map((row) => [row.localName, row.abi]),
    ).toEqual([
      ["bump", "linked-call/1"],
      ["count", "live-value/1"],
    ]);

    const host = await servingHost();
    const image = await host.publish("v1", { "app/main.js": APP_JS });
    await host.host.activate("v1");
    const revision = {
      revisionId: `mpr1_b3:${"c".repeat(32)}` as ProgramRevisionId,
      baseRevisionId: null,
      material: assembled.material,
    };
    const issued = await issueProgramServerSuccessor(
      { revision, selector: S1, image },
      { history: history.port, bases: serverBases },
    );
    if (!issued.ok) throw new Error(JSON.stringify(issued.diagnostics));
    expect(issued.acceptedSelector).toEqual(S1);
    // The record names the image itself; no partition digest travels.
    expect(
      issued.record.record.externalTargets.map((row) => [
        row.targetModulePath,
        row.exportName,
        row.target,
      ]),
    ).toEqual([
      [
        "app/main.ts",
        "bump",
        { kind: "external-image", partitionId: "esm", releaseImageId: image.releaseImageId },
      ],
      [
        "app/main.ts",
        "count",
        { kind: "external-image", partitionId: "esm", releaseImageId: image.releaseImageId },
      ],
    ]);
    const full = JSON.parse(new TextDecoder().decode(issued.successor(null))) as {
      readonly basis: unknown;
      readonly units: readonly unknown[];
    };
    expect(full).toMatchObject({
      basis: null,
      binding: {
        kind: "server",
        sourceReleaseImageId: image.releaseImageId,
        acceptedSelector: S1,
        program: {
          programRevisionId: revision.revisionId,
          activationId: issued.activationId,
          querySources: [],
        },
      },
    });
    expect(full.units).toHaveLength(issued.record.record.units.length);

    const client = createProgramServerHostClient({ fetch });
    const ref = { key: "h", origin: `http://127.0.0.1:${String(host.port())}`, token: TOKEN };
    const activated = await client.activate(ref, issued.successor(null));
    expect(activated).toMatchObject({
      ok: true,
      activation: {
        activationId: issued.activationId,
        recordId: issued.record.id,
        sourceReleaseImageId: image.releaseImageId,
        binding: "exact",
      },
    });
    expect(
      await client.invoke(ref, {
        activationId: issued.activationId,
        entryId: entryOf(assembled.material, "tick"),
        args: [],
      }),
    ).toEqual({ ok: true, value: 1 });

    // A second activation against the record the host holds carries no unit.
    const again = await issueProgramServerSuccessor(
      { revision, selector: S1, image },
      { history: history.port, bases: serverBases },
    );
    if (!again.ok) throw new Error(JSON.stringify(again.diagnostics));
    expect(again.record.id).toBe(issued.record.id);
    const shared = again.successor(issued.record);
    expect((JSON.parse(new TextDecoder().decode(shared)) as { units: unknown[] }).units).toEqual(
      [],
    );
    expect(await client.activate(ref, shared)).toMatchObject({
      ok: true,
      activation: { activationId: again.activationId },
    });
    // A basis the host does not hold is refused, naming the record it staged last.
    const third = await issueProgramServerSuccessor(
      { revision, selector: S1, image },
      { history: history.port, bases: serverBases },
    );
    if (!third.ok) throw new Error(JSON.stringify(third.diagnostics));
    const unknown = Object.freeze({
      id: `b3:${"f".repeat(32)}` as typeof issued.record.id,
      roster: issued.record.roster,
      record: issued.record.record,
    });
    expect(await client.activate(ref, third.successor(unknown))).toMatchObject({
      ok: false,
      error: {
        origin: "refusal",
        code: "KST_SERVER_SUCCESSOR_BASIS_MISMATCH",
        reason: "program",
        repair: {
          params: { reason: "program", basis: unknown.id, runningRecordId: issued.record.id },
        },
      },
    });
    // The refusal spent nothing: the resend against the named record activates the same id.
    expect(await client.activate(ref, third.successor(issued.record))).toMatchObject({
      ok: true,
      activation: { activationId: third.activationId },
    });
  });

  it("refuses an unavailable occurrence with the history's own codes", async () => {
    const history = acceptedHistory();
    const host = await servingHost();
    const image = await host.publish("v1");
    const material = { externalLinks: [], environment: [] } as unknown as ProgramMaterialV1;
    expect(
      await issueProgramServerSuccessor(
        {
          revision: {
            revisionId: `mpr1_b3:${"c".repeat(32)}` as ProgramRevisionId,
            baseRevisionId: null,
            material,
          },
          selector: S1,
          image,
        },
        { history: history.port, bases: serverBases },
      ),
    ).toMatchObject({ ok: false, diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }] });
  });
});

// ── Production release resolution and image derivation ─────────────────────

function moduleOf(source: string) {
  const bytes = encoder.encode(source);
  const hash = hashCanonicalId("b3:", bytes) as `b3:${string}`;
  return Object.freeze({ bytes, hash, url: clientModuleUrl(hash), map: new Uint8Array() });
}

/** A retained publication whose server artifact serves one module, for the production process tenant. */
async function productionPublication() {
  const projectId = `npr2_b3:${"1".repeat(32)}` as const;
  const cold = moduleOf("export default () => 'production';\n");
  const library = { ...moduleOf("export const runtime = true;\n"), exports: ["runtime"] };
  const server = artifact(`b3:${"5".repeat(32)}`);
  const serverBytes = encodeAcceptedServerArtifact({
    ...server,
    tenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
    environmentNames: [],
  });
  const occurrenceHead = Object.freeze({
    sessionId: "program-activations",
    walEpoch: "epoch",
    seq: 0,
    projectId,
  });
  const acceptedRevisionId = `apr2_b3:${"2".repeat(32)}` as const;
  const acceptedTransitionId = `apt3_b3:${"9".repeat(32)}` as const;
  const rosterId = `b3:${"a".repeat(32)}` as const;
  const sourceTarget = certifiedSourceTargetV1({
    revision: 1,
    head: occurrenceHead,
    acceptedRevisionId,
    acceptedTransitionId,
    rosterId,
  });
  const applicationPlan = currentClientApplicationPlanV1({
    revision: 1,
    sourceTarget,
    imageId: asReleaseImageId(cold.hash),
    predecessorImageId: null,
    bindings: [],
    renames: [],
    disposals: [],
  });
  return prepareFinalBoundProjectPublicationV2({
    occurrence: {
      head: occurrenceHead,
      acceptedRevisionId,
      acceptedTransitionId,
      rosterId,
      sourceManifestId: `sm1_b3:${"3".repeat(32)}`,
      projectAssetManifestId: `pam1_b3:${"4".repeat(32)}`,
      normalizedProjectRevisionId: projectId,
    },
    sourceTarget,
    applicationPlan,
    signalPlan: emptyRuntimeSignalPlanV1(sourceTarget, asReleaseImageId(cold.hash), null),
    removedSlots: [],
    client: {
      compilerExecutionId: cold.hash,
      claimManifest: clientRevisionClaimManifestV2({
        preaccept: clientRevisionClaimManifestV1({
          artifactAuthorityId: cold.hash,
          entry: "src/app.tsx#default",
          entryPath: "src/app.tsx",
          metadataRoot: null,
        }),
        sourceTarget,
        applicationPlan,
      }),
      cold,
      deltas: new Map(),
      library,
      dynamicModules: [],
      ecosystemTouched: [],
      environmentNames: [],
      authoredImportTables: [{ importer: "src/app.tsx", entries: [] }],
      projectNamespaces: [],
      classScopes: [],
      environmentFollowsInPlace: false,
      entry: "src/app.tsx#default",
      entryPath: "src/app.tsx",
      sourceModules: [{ path: "src/app.tsx", moduleId: `b3:${"6".repeat(32)}` }],
    } as never,
    serverArtifact: {
      id: hashCanonicalId("b3:", serverBytes) as `b3:${string}`,
      bytes: serverBytes,
    },
    facts: {
      source: { manifest: { manifestId: `sm1_b3:${"3".repeat(32)}` } },
      assets: { manifest: { manifestId: `pam1_b3:${"4".repeat(32)}` }, saved: [] },
      normalized: { revision: { normalizedProjectRevisionId: projectId } },
    } as never,
    style: null,
    selectedCssEntries: [],
    styleAuthority: { revision: 2, authorityId: `b3:${"7".repeat(32)}` },
    runtimeInputs: {
      installedGraphIdentity: `b3:${"8".repeat(32)}`,
      library,
      browserShell: {
        indexHtml: "<!doctype html><main id=host-root></main>",
        shellJs: "export const shell = true;\n",
        bootGuardJs: "export {};\n",
        shellCss: "#host-root{display:block}\n",
      },
    },
  });
}

/** A valid local-process manifest for `publication`, and the promotion record that binds it. */
function promotionRecord(
  publication: Awaited<ReturnType<typeof productionPublication>>,
  port: number,
  process: { readonly generation: number; readonly token: string } = {
    generation: 3,
    token: "f".repeat(32),
  },
) {
  const { generation, token } = process;
  const candidate = `/project/.karst/runtime/application/g-${String(generation)}-${token}`;
  const host = `/project/.karst/runtime/application/.host-${token}`;
  const projection = {
    adapter: "local-process-v1",
    kind: "local-process-manifest-v3",
    projectRoot: "/project",
    lease: {
      root: "/project",
      socketPath: "/project/.karst/control.sock",
      dev: 1,
      ino: 2,
      ownershipToken: "lease",
    },
    generation,
    publicationRef: publication.receipt.publicationRef,
    acceptedVersionId: publication.receipt.versionId,
    acceptedHead: publication.receipt.acceptedHead,
    acceptedRevisionId: publication.receipt.acceptedRevisionId!,
    acceptedRecordId: `aprr3_b3:${"9".repeat(32)}`,
    ownedResourceIds: ["process", "socket", "temporary"].map(
      (kind) => `local-process:${String(generation)}:${token}:${kind}`,
    ),
    token,
    endpoint: { host: "127.0.0.1", port },
    candidateDirectory: `${candidate}`,
    payloadPath: `${candidate}/publication.json`,
    pidPath: `${host}/process.json`,
    launchOwnerPath: `${host}/launch-owner.json`,
    resources: {
      applicationProcess: {
        kind: "owned-process",
        resourceId: `local-process:${String(generation)}:${token}:process`,
      },
      httpSocket: {
        kind: "owned-loopback-socket",
        resourceId: `local-process:${String(generation)}:${token}:socket`,
      },
      temporaryDirectory: {
        kind: "owned-temporary-directory",
        resourceId: `local-process:${String(generation)}:${token}:temporary`,
      },
      database: { kind: "absent" },
      schema: { kind: "absent" },
      container: { kind: "absent" },
    },
  };
  const manifest = ownLocalProcessManifest({
    ...projection,
    manifestDigest: canonicalDigest(projection),
  });
  return {
    acceptedRevisionId: manifest.acceptedRevisionId,
    acceptedRecordId: manifest.acceptedRecordId,
    publication,
    publicationReceipt: publication.receipt,
    browserRelease: {
      publicationRef: publication.receipt.publicationRef,
      versionId: publication.receipt.versionId,
    },
    lifecycle: { generation, manifestDigest: manifest.manifestDigest, manifest },
  } as unknown as ProjectPromotionRecord;
}

describe("Program production release resolution", () => {
  it("derives the server image exactly as the host activation binds it", async () => {
    const committed = await productionPublication();
    const activation = Object.freeze({
      head: committed.receipt.acceptedHead,
      acceptedRevisionId: committed.receipt.acceptedRevisionId!,
      acceptedRecordId: `aprr3_b3:${"9".repeat(32)}` as const,
    });
    const bound = await bindProductionHostActivationInput({
      activation: { publication: committed, selector: activation },
      candidateManifest: {
        publicationRef: committed.receipt.publicationRef,
        acceptedVersionId: committed.receipt.versionId,
        acceptedHead: activation.head,
        acceptedRevisionId: activation.acceptedRevisionId,
        acceptedRecordId: activation.acceptedRecordId,
      },
      processTenantId: PRODUCTION_HOST_PROCESS_TENANT_ID,
      processModuleId: committed.receipt.versionId,
      canonicalShapes: [],
      publisher: createProductionHostActivationPublisher(),
      launch: { token: "1".repeat(32), generation: 1, manifestDigest: `b3:${"1".repeat(32)}` },
      // As the local-process lifecycle binds every activation.
      omitClientFiles: true,
    });
    const image = await productionProgramServerSourceImage(committed);
    expect(image).toEqual({ releaseImageId: bound.releaseImageId });

    // The promotion's release resolves to its selector, host and that image.
    const record = promotionRecord(committed, 4321);
    let active: ProjectPromotionRecord | null = record;
    const releases = createPromotionProgramActivationReleases({
      activeRecord: () => active,
    });
    const page = {
      projectId: committed.receipt.projectId,
      versionId: committed.receipt.versionId,
      publicationRef: committed.receipt.publicationRef,
    } as unknown as ProjectBrowserReleaseV1;
    const resolved = await releases.resolve(page);
    expect(resolved).toMatchObject({
      selector: {
        acceptedRevisionId: activation.acceptedRevisionId,
        acceptedRecordId: activation.acceptedRecordId,
      },
      host: { origin: "http://127.0.0.1:4321", token: "f".repeat(32) },
    });
    expect((await resolved!.serverImage()).releaseImageId).toBe(bound.releaseImageId);
    expect(releases.activeHostKey()).toBe(resolved!.host.key);
    // The key names the host process: a successor generation the same process serves (same token
    // and endpoint, another manifest) keeps it, so the records that process holds stay a basis
    // for its next activation; a new process (a new token) does not.
    active = promotionRecord(committed, 4321, { generation: 4, token: "f".repeat(32) });
    expect(active.lifecycle.manifestDigest).not.toBe(record.lifecycle.manifestDigest);
    expect(releases.activeHostKey()).toBe(resolved!.host.key);
    active = promotionRecord(committed, 4321, { generation: 5, token: "e".repeat(32) });
    expect(releases.activeHostKey()).not.toBe(resolved!.host.key);
    expect(releases.activeHostKey()).not.toContain("e".repeat(32));
    active = record;

    // Any other release, or none active, is not resolved.
    expect(
      await releases.resolve({
        ...page,
        versionId: `b3:${"0".repeat(32)}`,
      } as ProjectBrowserReleaseV1),
    ).toBeNull();
    expect(
      await releases.resolve({
        ...page,
        projectId: `npr2_b3:${"0".repeat(32)}`,
      } as ProjectBrowserReleaseV1),
    ).toBeNull();
    // A manifest that is not the record's own refuses rather than naming another host.
    active = {
      ...record,
      lifecycle: { ...record.lifecycle, generation: 4 },
    } as ProjectPromotionRecord;
    await expect(releases.resolve(page)).rejects.toThrow(/promotion manifest differs/u);
    expect(releases.activeHostKey()).toBeNull();
    active = null;
    expect(await releases.resolve(page)).toBeNull();
  });
});
