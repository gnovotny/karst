import {
  encodeTransportTuple,
  REVALIDATE_SELECTION_INVALID_CHAR,
  REVALIDATE_SELECTION_LIMIT,
} from "@karst/server-operation";
import {
  access,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Plugin as EsbuildPlugin } from "esbuild";

import type { ControlPort, WorkerFactory, WorkerHandle } from "@karst/os";
import { nodeWorkerFactory } from "@karst/os/node";
import { nfUnitDiagnostic, NfUnitError, type ProgramNativeQuerySource } from "@karst/nf-core";
import {
  isPublicEnvironmentName,
  PUBLIC_ENVIRONMENT_GLOBAL,
  publicEnvironmentOf,
} from "@karst/nf-core/public-environment";
import {
  boundNativeSolidDataOperationsOf,
  nativeServerIdentitiesV1,
  ownSsrEvidenceCarriedV1,
  SSR_EVIDENCE_BOUNDS_V1,
  UiPlanError,
  UI_DELIVERY_BOUNDS_V1,
  type BoundUiPlanV1,
  type NativeRouterOutput,
  type NativeServerIdentitiesV1,
  type SsrEvidenceCarriedV1,
} from "@karst/atlas";
import {
  workCount,
  workEnd,
  workMark,
  workObserved,
  workStart,
  workTimedAsync,
} from "@karst/crypto/work";
import {
  UI_RENDER_ROUTER_ENTRY_SOURCE,
  type UiRenderDiagnosticV1,
  type UiRenderHydrationV1,
  type UiRenderOutcomeV1,
  type UiRenderReadCallV1,
  type UiRenderReadResultV1,
  type UiRenderShellFactsV1,
} from "@karst/client-compiler/ui-render";
import { collectionSchemaBindingExportName } from "@karst/db/shape";
import { drizzleOrmModuleUrl, type SharedDrizzleOrmEntry } from "@karst/db/shape/drizzle-module";
import type { CollectionSchema } from "@karst/db/collection-runtime";

import type { RouteEntry, VersionArtifact } from "./artifact.js";
import { admitWorkerDatabasePacketArgs, runtimeCollectionSchema } from "./module-database.js";
import { currentUserOf, type CtxMe, type CurrentUser, type InvocationAccess } from "./me-stage.js";
import {
  SERVER_LOADED_KARST_ENTRIES,
  serverInterpreterEnvironmentModulePath,
} from "./shared-server-bindings.js";
import type { ModuleInsertPreparation } from "./module-database.js";
import type {
  NfInvocationMeters,
  NfInvocationResult,
  ApplicationAbortOutcome,
  ApplicationInstallAnswer,
  ApplicationProvisionalOutcome,
  ApplicationUpdateOutcome,
  ApplicationUpdatePreparation,
} from "./nf-worker-runtime.js";
import {
  InterpretedPredecessorMismatchError,
  InterpretedUnitStore,
  interpretedRecordHasStrictModule,
  interpretedRouteAuthorityOf,
  interpretedStateReset,
  parseServerSuccessor,
  staleInterpretedHttpEntryError,
  staleInterpretedRouteError,
  type InterpretedServerRecord,
  type InterpretedStateReset,
  type InterpretedStateResetReason,
  type ParsedServerSuccessor,
} from "./interpreted-install.js";
import type { ProgramServerActivationBinding } from "./program-server-admission.js";
import {
  programActivationUnavailable,
  programDispatchRefused,
  programInitializationFailed,
  programServerBindingDiagnostic,
  ProgramServerBindingError,
  ProgramServerRuntimeError,
  programUpdateRefused,
  programValueNotJson,
  operationTransportPathOf,
  type ProgramServerActivationUnavailableReason,
  type ProgramServerDispatchReason,
  type ProgramServerUpdateRefusalReason,
} from "./program-server-diagnostics.js";
import { environmentApplyInProgress, previewInProgress } from "./preview-database-binding.js";
import { PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES } from "./project-service-child-channels.js";
import type { ModuleUiFrameRequestV1 } from "./ui-render-worker-port.js";
import type { UiFrameRefreshResultV1 } from "./ui-render-port.js";
import {
  selectedArtifactExecutionSlotOf,
  type AdmittedSelectedArtifact,
  type SelectedArtifactExecutionSlot,
  type ServerExecutionManifestV1,
} from "./selected-artifact-admission.js";
import {
  authoredServerExecutionV1,
  serverEntryContractChangesV1,
  serverEntryContractDigestsV1,
  serverModuleReimportEligibilityV1,
  serverSchemaRevisionEligibilityV1,
} from "./server-module-reimport.js";
import {
  AUTHORED_DRIZZLE_ORM_SPECIFIERS,
  CANCELLED_AT_DEADLINE,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  ModuleUnavailableError,
  moduleInvocationContextModeForEmitter,
  type ModuleInvocationContextMode,
} from "./module-executor-contract.js";
import {
  SERVED_IMAGE_FILE,
  SERVED_ROUTES_FILE,
  serverModuleOutputPathOf,
} from "./server-module-artifact-digest.js";
import { FILE_ROUTE_FLAGS_MODULE_SOURCE } from "@karst/nf-transform";
export {
  MODULE_EXECUTOR_ABI,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  ModuleUnavailableError,
} from "./module-executor-contract.js";
export type { ModuleUnavailableReason } from "./module-executor-contract.js";

/** drizzle-orm entries the Worker runtime imports, resolved to the host's own instance. */
const RUNTIME_DRIZZLE_ORM_ENTRIES: Readonly<Record<string, SharedDrizzleOrmEntry>> = Object.freeze({
  "drizzle-orm": "index",
  "drizzle-orm/pg-core": "pg-core",
  "drizzle-orm/pg-proxy": "pg-proxy",
  "drizzle-orm/sqlite-core": "sqlite-core",
  "drizzle-orm/sqlite-proxy": "sqlite-proxy",
  "drizzle-orm/node-sqlite/codecs": "node-sqlite/codecs",
});

/** Output name, under the Worker's `__karst/`, of each drizzle entry authored code may import. */
function workerDrizzleOrmOutput(specifier: string): string {
  const entry = RUNTIME_DRIZZLE_ORM_ENTRIES[specifier];
  if (entry === undefined)
    throw new TypeError(`authored drizzle-orm entry ${specifier} has no runtime module`);
  return `drizzle/${entry}`;
}

/**
 * One drizzle instance per Worker: the runtime and the drizzle entries that authored
 * modules and the generated schema module import come from one split build and share its chunk.
 */
function workerDrizzleOrmUrls(moduleRoot: string): Readonly<Record<string, string>> {
  return Object.freeze(
    Object.fromEntries(
      [...AUTHORED_DRIZZLE_ORM_SPECIFIERS].map((specifier) => [
        specifier,
        pathToFileURL(join(moduleRoot, "__karst", `${workerDrizzleOrmOutput(specifier)}.js`)).href,
      ]),
    ),
  );
}

/** Extra parent-owned time for a serviceable worker to report its exact local deadline. */
export const MODULE_EXECUTOR_WATCHDOG_GRACE_MS = 100;
export const MODULE_RUNTIME_PATH = "__karst/runtime.js";
/** The Worker's one drizzle instance: entries for authored code, split from the runtime build. */
const MODULE_DRIZZLE_DIR = "__karst/drizzle";
export const MODULE_INSERT_PREPARATION_SPECIFIER = "host:module-insert-preparation";
export const MODULE_COLLECTION_RUNTIME_SPECIFIER = "host:collection-runtime";
const MODULE_DATABASE_SCHEMA_PATH = "__karst/db-schema.js";
/** One esbuild split build: Solid, Web, server functions, storage and the Router share one core. */
const MODULE_SOLID_DIR = "__karst/solid";
const MODULE_SOLID_RUNTIME_PATH = `${MODULE_SOLID_DIR}/runtime.mjs`;
const MODULE_SOLID_ROUTER_PATH = `${MODULE_SOLID_DIR}/router.mjs`;
const MODULE_SOLID_ROUTER_SERVER_PATH = `${MODULE_SOLID_DIR}/router-server.mjs`;
/** Router's file-routes adapter (`@solidjs/router/fs`), split from the same Router build. */
const MODULE_SOLID_ROUTER_FS_PATH = `${MODULE_SOLID_DIR}/router-fs.mjs`;
/** Plan installations and generation-owned, content-named UI modules. */
const MODULE_UI_DIR = "__karst/ui";
/** The SSR render adapter (`@karst/client-compiler/ui-render`), bundled without Solid. */
const MODULE_UI_RENDER_PATH = "__karst/ui-render.mjs";
/** One render message carries at most 64 KiB of HTML; a document at most 8 MiB. */
export const UI_RENDER_CHUNK_BYTES = 64 * 1024;
export const UI_RENDER_DOCUMENT_BYTES = 8 * 1024 * 1024;
/**
 * Parent backstop for a render whose worker never answers (synchronous authored runaway). The
 * gateway's own 30 s render deadline cancels first; the watchdog then terminates the Worker.
 */
export const UI_RENDER_WATCHDOG_MS = 35_000;
/**
 * HTTP entry response carrier: one message carries at most this many
 * body bytes, and a complete body no larger crosses inline with the head.
 */
export const MODULE_HTTP_CHUNK_BYTES = 64 * 1024;
/**
 * Chunks the host lets a Worker send ahead of its reads. With the host's response queue
 * (`HOST_RESPONSE_HIGH_WATER_BYTES`) this bounds one streamed response's queued bytes on the host,
 * whatever the response's total size.
 */
export const MODULE_HTTP_CREDIT_CHUNKS = 2;
/**
 * Distinct UI plans one Worker generation installs before a UI-bearing activation stops reusing it.
 * Imported module records cannot be evicted, so a long edit session recycles the generation.
 */
export const UI_INSTALLS_PER_GENERATION = 16;
/**
 * Server module re-import attempts per generation, discarded ones included: Node never frees a
 * module record, so each attempt that loads modules grows the Worker until it is recycled.
 */
export const SERVER_REIMPORTS_PER_GENERATION = 32;
const MODULE_BOOTSTRAP_PATH = "__karst/worker-bootstrap.mjs";
/** A spare Worker's fixed entry, beside its `worker` and `nf` groups ({@link SPARE_ENTRY_SOURCE}). */
const SPARE_ENTRY_PATH = "__karst/spare-entry.mjs";
/**
 * The spare's entry: the candidate-independent boot steps, then the bootstrap the take names. The
 * bootstrap's own `runtime.js`, Solid and interpreter runtime imports meet these evaluated module
 * records (same URLs, same Worker), and a rejection of its evaluation propagates unchanged as the
 * Worker's error. It also reads the server ambient globals, which Node loads on first read.
 */
const SPARE_ENTRY_SOURCE = `import { parentPort } from "node:worker_threads";
import "./runtime.js";
await import("./solid/runtime.mjs");
(await import("./nf-runtime.js")).warmServerAmbientGlobals();
parentPort.postMessage({ type: "spare-ready" });
const take = await new Promise((resolve) => parentPort.once("message", resolve));
if (take?.type !== "spare-take") throw new Error("spare: unexpected message");
await import(take.bootstrapUrl);
`;
/** Delay from the last activation settle to a spare Worker's boot. */
export const SPARE_DELAY_MS = 500;
/** Per-attempt directories of re-imported server module copies (`<n>/<path>`). */
const MODULE_REIMPORT_DIR = "__karst/reimport";
const NF_RUNTIME_PATH = "__karst/nf-runtime.js";
/** The boot image's served descriptor directory, relative to the module root. */
const SERVED_DESCRIPTOR_DIR = "__karst";
const SERVED_ROUTES_PATH = `${SERVED_DESCRIPTOR_DIR}/${SERVED_ROUTES_FILE}`;
const SERVED_IMAGE_PATH = `${SERVED_DESCRIPTOR_DIR}/${SERVED_IMAGE_FILE}`;
const REQUIRE_FROM_EXECUTOR = createRequire(import.meta.url);
/** Entry contract digests per admitted image (D5), computed on its first re-import decision. */
const entryContractDigests = new WeakMap<AdmittedSelectedArtifact, ReadonlyMap<string, string>>();

function contractDigestsOf(selected: AdmittedSelectedArtifact): ReadonlyMap<string, string> {
  let digests = entryContractDigests.get(selected);
  if (digests === undefined) {
    const slot = selectedArtifactExecutionSlotOf(selected);
    if (slot === undefined) throw new Error("an admitted image has no execution slot");
    digests = serverEntryContractDigestsV1(
      slot.serverExecutionManifest,
      slot.artifact,
      selected.operationCatalog,
    );
    entryContractDigests.set(selected, digests);
  }
  return digests;
}

declare const __KARST_PACKAGED_SOLID_KERNEL__: boolean | undefined;
const packagedSolidKernel =
  typeof __KARST_PACKAGED_SOLID_KERNEL__ !== "undefined" &&
  __KARST_PACKAGED_SOLID_KERNEL__ === true;

export interface ModuleRequestEvent {
  readonly url: string;
  readonly method: string;
  readonly headers?: readonly (readonly [string, string])[];
}

export interface ModuleHttpRequest extends ModuleRequestEvent {
  readonly body?: Uint8Array;
}

/** One HTTP entry call: the entry, its matched params and the buffered request. */
export interface ModuleHttpEntryInvocation {
  readonly entryId: string;
  /** The entry's method, served pattern, route file and export, for diagnostics. */
  readonly method: string;
  readonly path: string;
  readonly file: string;
  readonly export: string;
  readonly params: Readonly<Record<string, string>>;
  readonly request: ModuleHttpRequest;
  /** The entry's collection operations each commit alone (`HttpEntryBindingV1.commit`). */
  readonly immediate?: true;
}

export interface ModuleHttpFault {
  readonly name?: string;
  readonly message: string;
  readonly code?: string;
  readonly fault?: "user" | "system";
  readonly repair?: unknown;
  readonly reason?: string;
  readonly thrown?: string;
  readonly linkedMeters?: NfInvocationMeters;
}

/** A complete buffered HTTP answer: the host's own Solid envelopes and UI reads. */
export interface ModuleHttpResponse {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/**
 * An HTTP entry handler's response head: status, header pairs (each
 * `Set-Cookie` its own pair) and the body. The handler's invocation scope ended before this resolves.
 */
export interface ModuleHttpEntryResponse {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: ModuleHttpBody;
  /**
   * A `GET` handler returned `undefined`: the head is upstream's 404 with no
   * body, unless the host lets the request fall through to the route file's own page.
   */
  readonly declined?: true;
}

/**
 * One response body on the credit-based carrier. `head` crossed with the response head; when
 * `complete`, it is the whole body and the invocation already settled. Otherwise `next` reads the
 * following chunks: each read grants the Worker credit for one more, so at most
 * {@link MODULE_HTTP_CREDIT_CHUNKS} chunks wait here. No chunk is produced past the head before
 * the first `next`. The invocation, and with it the image's Worker generation, stays pending until
 * {@link settled}: the body ended, failed, or its cancellation was acknowledged.
 */
export interface ModuleHttpBody {
  readonly head: Uint8Array;
  readonly complete: boolean;
  /** The next chunk, or null at the end or after `cancel`. A body failure after the head rejects coded. */
  next(): Promise<Uint8Array | null>;
  /** Stop the body: the Worker aborts the request signal and cancels the response stream. */
  cancel(): void;
  /** Bytes received and not yet read. */
  readonly bufferedBytes: number;
  /**
   * The Worker ended the body cleanly. A `next()` of null without it means the body was cancelled
   * (by its reader, the host or the executor), so what was read is a truncated body.
   */
  readonly ended: boolean;
  readonly settled: Promise<void>;
}

/** What the Worker states about one capability call, on the message and never in its arguments. */
export interface ModuleCapabilityCallScope {
  /** The call ran with access rules off: inside `asSystem`, or with auth disabled. */
  readonly system: boolean;
}

export type ModuleCapabilityCall = (
  path: readonly string[],
  args: readonly unknown[],
  call?: ModuleCapabilityCallScope,
) => unknown;

interface InvokeOptions {
  readonly event: ModuleRequestEvent;
  readonly capabilityCall?: ModuleCapabilityCall;
  /** Present only when this route admitted the canonical `["me"]` import. */
  readonly currentUser?: CurrentUser | null;
  /** Present on every invocation with auth enabled; never reaches authored code. */
  readonly access?: InvocationAccess;
  /** Recorded request clock. Required for linked control-plane invocations. */
  readonly nowMs?: number;
  /** Host request identity shared with nested linked/ESM calls. */
  readonly requestId?: string;
  /** Cooperative cancellation for linked invocations. */
  readonly signal?: AbortSignal;
  /** The route's collection operations each commit alone (`execution.commit`). */
  readonly immediate?: true;
  /**
   * The name of the query this invocation runs. Its database work only reads: a write refuses at the
   * Worker's database port (KST_WRITE_IN_QUERY, user).
   */
  readonly query?: string;
  /** Host-selected immutable shape context for synchronous Drizzle inserts. */
  readonly insertPreparation?: ModuleInsertPreparation;
  /**
   * Receives a native action's response selection before the invocation
   * resolves with its value. Without it, a response helper result refuses
   * (KST_SERVER_ACTION_RESPONSE_UNSUPPORTED `outside-action`).
   */
  readonly onResponse?: (response: ModuleActionResponse) => void;
}

/**
 * The response metadata of a server action: a returned `reload`/`respond` selection (`revalidate`
 * is the raw `X-Revalidate` text) or a thrown `redirect(...)` with its optional selection.
 */
export interface ModuleActionResponse {
  readonly revalidate?: string;
  readonly redirect?: { readonly status: number; readonly location: string };
}

interface NativeInvocationArgument {
  readonly index: number;
  readonly kind: "form-data" | "url-search-params";
  readonly entries: readonly (readonly [string, string])[];
}

/** Private-port provenance; authored diagnostics cannot set this by throwing an object. */
type WorkerError = ModuleHttpFault & {
  readonly origin?: "refusal" | "authored-throw";
  /**
   * The text of an uncoded failure, or of an interpreted runtime error
   * (KST_INTERPRETED_FORM_UNSUPPORTED), for the project's own log; it never reaches the wire.
   */
  readonly failureText?: string;
};

/** Refusals minted by this executor or marked as such by its Worker, never authored throws. */
const executorRefusals = new WeakSet<object>();
/** Authored-throw projections received only through the Worker's private control port. */
const authoredThrows = new WeakSet<object>();

export function isModuleAuthoredThrow(error: unknown): boolean {
  return typeof error === "object" && error !== null && authoredThrows.has(error);
}

/**
 * The text of a failure of the server code itself, received only through the Worker's private
 * control port: an uncoded failure's, or an interpreted runtime error's.
 */
const uncodedFailureTexts = new WeakMap<object, string>();

export function moduleUncodedFailureText(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? uncodedFailureTexts.get(error) : undefined;
}

/**
 * Whether `error`, which holds a failure text, answers by its own code: an interpreted runtime
 * error, the user KST_INTERPRETED_FORM_UNSUPPORTED. The Worker sends any other failure's text only
 * when the failure holds no code with a fault (a fault alone, as a package's error can hold, is no
 * answer), and that failure answers as the handler fault.
 */
export function moduleFailureKeepsItsAnswer(error: object): boolean {
  const own = (key: string): unknown => Object.getOwnPropertyDescriptor(error, key)?.value;
  return own("fault") === "user" && own("code") === "KST_INTERPRETED_FORM_UNSUPPORTED";
}

function executorRefusal<T extends object>(error: T): T {
  executorRefusals.add(error);
  return error;
}

/** `error` carries `code` (and `reason`, when given). */
function codedAs(error: unknown, code: string, reason?: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const coded = error as { readonly code?: unknown; readonly reason?: unknown };
  return coded.code === code && (reason === undefined || coded.reason === reason);
}

/**
 * KST_PREVIEW_BLOCKS_DATA_ACCESS `use: "program"`: a program call, activation or update meets a server preview, or
 * (`environment`) an environment apply updating the program instances in place.
 */
function programPreviewRefusal(environment: boolean, cause?: unknown): Error {
  const error = executorRefusal(
    environment ? environmentApplyInProgress() : previewInProgress("program"),
  );
  if (cause !== undefined) Object.assign(error, { cause });
  return error;
}

/**
 * True only for a failure the executor, its Worker, the interpreter or the
 * program runtime raised. An error authored or application code threw is
 * never one, whatever code or repair fields it carries.
 */
export function isModuleExecutorRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (
    error instanceof ProgramServerRuntimeError ||
    error instanceof ModuleUnavailableError ||
    executorRefusals.has(error)
  );
}

type ParentMessage =
  | {
      readonly type: "linked-callback-fault";
      readonly instanceId: string;
      readonly requestId: string | undefined;
      readonly error: WorkerError;
    }
  | {
      readonly type: "floating-rejection";
      readonly kind: FloatingRejection["kind"];
      readonly requestId: string | undefined;
      readonly error: WorkerError;
    }
  | {
      readonly type: "program-activation-start";
      readonly requestId: number;
      readonly deadlineMs: number;
      /** The handshake's shared cells, so the parent can always wake the waiting Worker. */
      readonly flags?: unknown;
    }
  | {
      readonly type: "program-activation-fault";
      readonly activationId: string;
      readonly error: WorkerError;
    }
  | { readonly type: "ready" }
  | { readonly type: "activation-failed"; readonly error: WorkerError }
  | { readonly type: "linked-retired" }
  | {
      readonly type: "result";
      readonly requestId: number;
      readonly value: unknown;
      readonly response?: ModuleActionResponse;
      readonly linkedMeters?: NfInvocationMeters;
    }
  | {
      readonly type: "http-head";
      readonly requestId: number;
      readonly status: unknown;
      readonly headers: unknown;
      /** Body bytes that cross with the head; the whole body when `end`. */
      readonly body?: unknown;
      readonly end: unknown;
      /** The `GET` handler returned `undefined`: the head is upstream's 404, or the page falls through. */
      readonly declined?: unknown;
    }
  | { readonly type: "http-chunk"; readonly requestId: number; readonly body: unknown }
  /** The body ended (`error` absent), failed after the head, or acknowledges the host's `cancel`. */
  | { readonly type: "http-end"; readonly requestId: number; readonly error?: WorkerError }
  | { readonly type: "failure"; readonly requestId: number; readonly error: WorkerError }
  /** The call came from an older execution revision whose entry a re-import changed; nothing ran. */
  | { readonly type: "stale"; readonly requestId: number }
  | {
      readonly type: "capability-call";
      readonly requestId: number;
      readonly callId: number;
      readonly path: readonly string[];
      readonly args: readonly unknown[];
      readonly trustedDatabasePacket?: true;
      readonly system?: true;
    }
  | {
      readonly type: "ui-read";
      readonly requestId: number;
      readonly callId: number;
      readonly serverReferenceId: unknown;
      readonly args: unknown;
      readonly queryKey?: unknown;
    }
  | {
      readonly type: "ui-render-chunk";
      readonly requestId: number;
      readonly seq: unknown;
      /** `shell` pieces up to one `shell-end` (carrying the shell facts), then `chunk`s. */
      readonly part: unknown;
      readonly html: unknown;
      readonly routeId?: unknown;
      readonly hydrationScript?: unknown;
      readonly headHtml?: unknown;
      /** The first piece of a write: the evidence table its HTML first names. */
      readonly observation?: unknown;
    }
  | {
      readonly type: "ui-frame-record";
      readonly requestId: number;
      readonly seq: unknown;
      readonly record: unknown;
      readonly observation?: unknown;
    }
  | { readonly type: "ui-frame-done"; readonly requestId: number; readonly outcome: unknown }
  | { readonly type: "ui-render-done"; readonly requestId: number; readonly outcome: unknown };

/** Parent half of one in-flight SSR render; see {@link ModuleExecutor.renderUi}. */
interface PendingUiRender {
  readonly mode: "document";
  readonly read: ModuleUiRenderRequest["read"];
  readonly onShell: ModuleUiRenderRequest["onShell"];
  readonly onChunk: ModuleUiRenderRequest["onChunk"];
  /** Next expected packet sequence number. */
  seq: number;
  bytes: number;
  /** Shell pieces collected until `shell-end`; undefined once the shell was delivered. */
  shell: string[] | undefined;
  /** The shell's evidence table, from its first piece. */
  shellObservation: SsrEvidenceCarriedV1 | undefined;
  aborted: boolean;
}

interface PendingUiFrame {
  readonly mode: "frame";
  readonly read: ModuleUiFrameRequestV1["read"];
  readonly onRecord: ModuleUiFrameRequestV1["onRecord"];
  seq: number;
  count: number;
  bytes: number;
  aborted: boolean;
}

type BootstrapMessage = {
  readonly type: "host-control-port";
  readonly port: unknown;
};

interface PendingInvocation {
  /** Parent-selected full-image alias; never sourced from a Worker packet. */
  readonly imageKey: string;
  readonly capabilityCall?: ModuleCapabilityCall;
  readonly capabilityCalls: Set<Promise<void>>;
  readonly promise: Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  watchdogTimer: ReturnType<typeof setTimeout> | undefined;
  semanticDeadlineTimer: ReturnType<typeof setTimeout> | undefined;
  detachAbort: (() => void) | undefined;
  watchdogDeadlineMs: number;
  settling: boolean;
  cancelFlag: Int32Array | undefined;
  linked: boolean;
  onResponse?: (response: ModuleActionResponse) => void;
  /** Present only for an SSR UI render. */
  ui?: PendingUiRender | PendingUiFrame;
  /** Present only for a program activation, invocation or retirement. */
  program?: ProgramPending;
  /** Present only for an HTTP entry whose response body streams after its head. */
  http?: ParentHttpBody;
  /**
   * The invocation or HTTP entry message: a Worker `stale` answer refuses it as a stale client is
   * refused after an interpreted update (D7).
   */
  call?:
    | { readonly type: "invoke"; readonly id: string }
    | { readonly type: "http-entry"; readonly method: string; readonly path: string };
}

/**
 * Parent half of one streamed HTTP entry body. The Worker sends a chunk only
 * against credit; credit is granted as `next` reads, so received-but-unread chunks never exceed
 * {@link MODULE_HTTP_CREDIT_CHUNKS}. The body settles when the Worker's `http-end` arrives (the end,
 * a coded failure after the head, or the acknowledgement of `cancel`) or its generation ends.
 */
class ParentHttpBody implements ModuleHttpBody {
  readonly head: Uint8Array;
  readonly complete = false;
  readonly settled: Promise<void>;
  readonly #credit: (n: number) => void;
  readonly #cancelWorker: () => void;
  readonly #queue: Uint8Array[] = [];
  #queuedBytes = 0;
  /** Credit granted and not yet answered by a chunk. */
  #outstanding = 0;
  #started = false;
  #state: "open" | "ended" | "failed" | "cancelled" = "open";
  #error: unknown;
  #waiter:
    | {
        readonly resolve: (chunk: Uint8Array | null) => void;
        readonly reject: (error: unknown) => void;
      }
    | undefined;
  #settle!: () => void;
  #settledFlag = false;

  constructor(head: Uint8Array, credit: (n: number) => void, cancelWorker: () => void) {
    this.head = head;
    this.#credit = credit;
    this.#cancelWorker = cancelWorker;
    this.settled = new Promise<void>((resolve) => {
      this.#settle = resolve;
    });
  }

  get bufferedBytes(): number {
    return this.#queuedBytes;
  }
  get ended(): boolean {
    return this.#state === "ended";
  }
  get isSettled(): boolean {
    return this.#settledFlag;
  }
  /** Whether a chunk may arrive now: the Worker holds unanswered credit. */
  get expectsChunk(): boolean {
    return this.#outstanding > 0;
  }

  next(): Promise<Uint8Array | null> {
    if (this.#waiter !== undefined)
      return Promise.reject(new Error("HTTP body read already pending"));
    if (!this.#started && this.#state === "open") {
      this.#started = true;
      this.#grant();
    }
    const queued = this.#queue.shift();
    if (queued !== undefined) {
      this.#queuedBytes -= queued.byteLength;
      this.#grant();
      return Promise.resolve(queued);
    }
    if (this.#state === "failed") return Promise.reject(this.#error);
    if (this.#state !== "open") return Promise.resolve(null);
    return new Promise((resolve, reject) => {
      this.#waiter = { resolve, reject };
    });
  }

  cancel(): void {
    if (this.#state !== "open") return;
    this.#state = "cancelled";
    this.#queue.length = 0;
    this.#queuedBytes = 0;
    this.#wake(null);
    this.#cancelWorker();
  }

  /** One `http-chunk`, already checked against the protocol. */
  chunk(bytes: Uint8Array): void {
    this.#outstanding -= 1;
    if (this.#state !== "open") return;
    const waiter = this.#waiter;
    if (waiter !== undefined) {
      this.#waiter = undefined;
      this.#grant();
      waiter.resolve(bytes);
      return;
    }
    this.#queue.push(bytes);
    this.#queuedBytes += bytes.byteLength;
  }

  /** The Worker's `http-end`: the end, a coded failure, or the cancel acknowledgement. */
  end(error?: unknown): void {
    if (this.#state === "open") {
      if (error === undefined) this.#state = "ended";
      else {
        this.#state = "failed";
        this.#error = error;
        this.#queue.length = 0;
        this.#queuedBytes = 0;
      }
    }
    if (this.#state === "failed") this.#fail(this.#error);
    else this.#wake(null);
    this.#settleOnce();
  }

  /** The generation ended or the Worker broke the protocol: unread chunks are dropped. */
  fail(error: unknown): void {
    if (this.#state === "open") {
      this.#state = "failed";
      this.#error = error;
      this.#queue.length = 0;
      this.#queuedBytes = 0;
    }
    if (this.#state === "failed") this.#fail(this.#error);
    else this.#wake(null);
    this.#settleOnce();
  }

  #grant(): void {
    if (this.#state !== "open") return;
    const n = MODULE_HTTP_CREDIT_CHUNKS - this.#outstanding - this.#queue.length;
    if (n <= 0) return;
    this.#outstanding += n;
    this.#credit(n);
  }

  #wake(chunk: Uint8Array | null): void {
    const waiter = this.#waiter;
    this.#waiter = undefined;
    waiter?.resolve(chunk);
  }

  #fail(error: unknown): void {
    const waiter = this.#waiter;
    this.#waiter = undefined;
    waiter?.reject(error);
  }

  #settleOnce(): void {
    if (this.#settledFlag) return;
    this.#settledFlag = true;
    this.#settle();
  }
}

/** A body that crossed whole with its head. */
function completeHttpBody(head: Uint8Array): ModuleHttpBody {
  return Object.freeze({
    head,
    complete: true,
    ended: true,
    next: () => Promise.resolve(null),
    cancel: () => undefined,
    bufferedBytes: 0,
    settled: Promise.resolve(),
  });
}

/** Parent half of one program request. */
interface ProgramPending {
  readonly kind: "activate" | "update" | "invoke" | "retire";
  readonly activationId: string;
  /** Activation and update only: the record's committed activation deadline. */
  readonly deadlineMs?: number;
  /** Activation and update only: shared `[cancel, ack]` cells of the per-activation deadline handshake. */
  readonly flags?: Int32Array;
  started: boolean;
  /**
   * A drain cancelled it at its bound, a server preview's or an environment apply's: its settle
   * refuses KST_PREVIEW_BLOCKS_DATA_ACCESS `program` with that turn's reason.
   */
  previewCancelled?: "preview" | "environment";
}

/** One live program activation. It pins its generation until it is retired. */
interface ProgramActivationRecord {
  readonly activationId: string;
  /**
   * The successor's source image: an alias key of the pinned generation. An update rekeys it to
   * another alias of the same generation.
   */
  sourceReleaseImageId: string;
  readonly programInstanceId: string;
  readonly pinnedReleaseImageId: string;
  binding: "exact" | "unchanged-execution-alias";
  /** The running revision, its NF record and its entries; an in-place update moves them. */
  programRevisionId: string;
  recordId: string;
  entryIds: ReadonlySet<string>;
  nativeQuerySources: ReadonlyMap<string, ProgramNativeQuerySource>;
  /** Readonly application calls admitted before an in-place update or retirement. */
  readonly nativeQueries: Set<Readonly<{ work: Promise<unknown>; abort: () => void }>>;
  /** Entries an earlier revision of this activation published and the running one does not. */
  readonly supersededEntryIds: Set<string>;
  readonly invocationDeadlineMs: number;
  /** Ends the activation's hold on its source image (idempotent); called when the record ends. */
  readonly release: () => void;
  /**
   * Makes `next` the record's one source-image hold and releases the current one. After the record
   * ended, `next` is released at once. Each release function runs at most once.
   */
  readonly moveHold: (next: () => void) => void;
  /**
   * Makes `next` the record's one binding reservation and releases the current one, as
   * {@link moveHold} does for the hold; the record's end releases it with the hold.
   */
  readonly moveBindings: (next: BindingReservation) => void;
  state: "live" | "retiring";
  retirement: Promise<void> | undefined;
  /** The in-place update in progress; invocations wait for it. */
  update: Promise<unknown> | undefined;
}

/** A program server activation published by {@link ModuleExecutor.activateProgram}. */
export interface ProgramServerActivation {
  readonly activationId: string;
  readonly programRevisionId: string;
  /** Fresh per activation: never shared or reused, also across restarts. */
  readonly programInstanceId: string;
  readonly sourceReleaseImageId: string;
  /** The image whose served descriptor the pinned generation verified. */
  readonly pinnedReleaseImageId: string;
  readonly binding: "exact" | "unchanged-execution-alias";
  /** The NF record the activation runs: the basis of its next successor message. */
  readonly recordId: string;
  /** Host-issued entry ids, the only dispatch keys. */
  readonly entryIds: readonly string[];
  readonly querySourceIds: readonly string[];
}

export interface ProgramInvokeOptions {
  /**
   * Recorded request clock carried by the invocation frame. A clock function
   * is read when the call is dispatched, after any in-place update it waited for.
   */
  readonly nowMs: number | (() => number);
  /** Host request identity carried by the invocation frame. */
  readonly requestId?: string;
  /** The request's `me`; the call projects it to the program's `currentUser()`. */
  readonly currentUser?: CtxMe | null;
  readonly access?: InvocationAccess;
  readonly capabilityCall?: ModuleCapabilityCall;
  /** Host-selected shape contexts for this invocation's collection inserts. */
  readonly insertPreparation?: ModuleInsertPreparation;
}

/**
 * A program activation the Worker retired on its own: one of its callables
 * refused (KST_CALLABLE_OUTSIDE_INVOCATION, KST_SERVER_DEADLINE_EXCEEDED past its invocation deadline, or KST_CALLABLE_HANDLE_INVALID) with no
 * host caller to receive the refusal, for example from a timer callback after its invocation
 * ended. Only that activation retired; later calls to it refuse KST_PROGRAM_DISPATCH_REFUSED `retired-activation`.
 */
export interface ProgramActivationFault {
  readonly activationId: string;
  readonly error: Error;
}

/** A detached application linked callback refused; its worker remains available. */
export interface LinkedCallbackFault {
  readonly instanceId: string;
  readonly requestId: string | undefined;
  readonly error: Error;
}

/**
 * A promise server code did not await rejected with no handler: a floating rejection. It cannot
 * fail its request, which may have answered; its worker remains available.
 */
export interface FloatingRejection {
  /**
   * `rejection`: a promise nobody handled; `exception`: an uncaught exception in a callback an
   * invocation scheduled (a timer, a listener).
   */
  readonly kind: "rejection" | "exception";
  /** The host request whose invocation created the promise or callback, when it carried one. */
  readonly requestId: string | undefined;
  readonly error: Error;
}

/**
 * The generation's installed application interpreter instance: the Worker's install answer.
 * One replaceable record; an in-place update replaces it whole.
 */
interface ApplicationInterpretedRecord {
  readonly recordId: string;
  /** The running record: an in-place update posts only the units it lacks. */
  readonly record: InterpretedServerRecord["record"];
  /** Request authority of each running interpreted route. */
  readonly routeAuthority: ReadonlyMap<string, string>;
  /** Authority of each running interpreted HTTP entry (`interpretedHttpAuthorityOf`), from the image that installed it. */
  readonly httpAuthority: ReadonlyMap<string, string>;
  /** A strict module runs: no in-place update. */
  readonly strict: boolean;
  readonly interpreterInstanceId: string;
  /** Interpreted control-plane ids admitted inside the Worker. Never registered with Solid. */
  readonly routeIds: ReadonlySet<string>;
  /** The running record's entry ids; an interpreted HTTP entry is dispatched by one of them. */
  readonly entryIds: ReadonlySet<string>;
  readonly currentUserRouteIds: ReadonlySet<string>;
  readonly invocationDeadlineMs: number;
}

/** A record's reservation of its external target modules in a generation's binding counts. */
interface BindingReservation {
  /** Idempotent: a reservation is released at most once, so a count never goes negative. */
  release(): void;
}

/** One full-image alias of a generation. */
type ImageAlias = Readonly<{
  readonly logicalVersion: string;
  readonly dispositionKind: "created" | "reused" | "updated";
  /** Why this alias's generation started fresh interpreted state (KST_SERVER_STATE_RESET). */
  readonly stateReset?: InterpretedStateReset;
  /** Full accepted/native/linked authority retained only by this image alias. */
  readonly selectedArtifact?: AdmittedSelectedArtifact;
  readonly currentUserRouteIds: ReadonlySet<string>;
  /** Request authority of the interpreted routes this image admits, by route id. */
  readonly interpretedRoutes?: ReadonlyMap<string, string>;
  /** Authority of the interpreted HTTP entries this image admits, by entry id. */
  readonly interpretedHttp?: ReadonlyMap<string, string>;
  /** The Worker's execution revision this alias was admitted under; its calls carry it. */
  readonly revision: number;
  /** {@link aliasExecutionImage} when this alias was admitted. */
  readonly executionImage: string;
  /**
   * A provisional image key ({@link ModuleExecutor.prepareProvisional}): `applied` while its update
   * runs, `aborted` after, when every call under it refuses KST_SERVER_OPERATION_IDENTITY_REFUSED until it is disposed.
   */
  readonly provisional?: "applied" | "aborted";
}>;

/**
 * What an alias's calls run: the server execution image and the revision of the Worker's last
 * re-import (0 from its boot). A schema revision changes the first, a re-import both, and an
 * interpreted update or a preview's schema neither.
 */
function aliasExecutionImage(execution: WorkerExecution, reimportRevision: number): string {
  return `${execution.serverExecutionImageId}#${reimportRevision}`;
}

/**
 * The authority of an image's interpreted HTTP entries: the capability imports and effects the
 * host's transaction and capability checks read from the matched entry.
 * A request runs only on a record that serves its entry with the same authority.
 */
function interpretedHttpAuthorityOf(
  selected: AdmittedSelectedArtifact | undefined,
): ReadonlyMap<string, string> {
  return new Map(
    (selected?.artifact.httpEntries?.entries ?? []).flatMap((entry) =>
      entry.binding.executor !== "interpreter"
        ? []
        : [
            [
              entry.entryId,
              JSON.stringify([
                entry.binding.capabilityImports,
                entry.binding.envelope.effects,
                entry.binding.commit ?? null,
              ]),
            ] as const,
          ],
    ),
  );
}

/**
 * The server execution a Worker runs now. Boot sets revision 0 from the image that started the
 * Worker; the image aliases that later share the Worker do not change it.
 */
type WorkerExecution = Readonly<{
  revision: number;
  /** The image whose served descriptor and loader state the Worker holds (its `releaseImageId`). */
  releaseImageId: string;
  serverExecutionImageId: string;
  /** The selected artifact's server execution manifest; absent for an image without one. */
  manifest: ServerExecutionManifestV1 | undefined;
  /** The selected artifact's server module facts; absent without a selected artifact or facts. */
  facts: VersionArtifact["serverModuleFacts"];
  /** The admitted image the execution comes from: the source of its entries' contracts (D5). */
  selectedArtifact: AdmittedSelectedArtifact | undefined;
}>;

interface LoadedVersion {
  readonly instanceId: string;
  /**
   * The executor's environment epoch this generation's Worker holds: the one its boot started
   * under, then that of each environment apply it took in place
   * ({@link ModuleExecutor.applyEnvironment}). A generation of an older epoch may hold the previous
   * environment, so it never registers and an apply retires it.
   */
  environmentEpoch: number;
  /** The execution the Worker runs, the basis of every continuity decision against it. */
  execution: WorkerExecution;
  /** The revision of the Worker's last server module re-import; 0 until one applies. */
  reimportRevision: number;
  /** Exact full-image aliases currently owning this execution instance. */
  readonly aliases: Map<string, ImageAlias>;
  /** Replaced only when a taken spare dies before `host-control-port` ({@link SpareWorker}). */
  worker: WorkerHandle;
  readonly moduleRoot: string;
  /** Logical artifact version carried only by diagnostics; maps stay image-keyed. */
  readonly logicalVersion: string;
  /** Route ids whose admitted import roster contains the canonical auth accessor. */
  readonly currentUserRouteIds: ReadonlySet<string>;
  /** The installed application interpreter instance, absent for a generation without one. */
  interpreted: ApplicationInterpretedRecord | undefined;
  /**
   * Live bindings per served module path: one per interpreted or program record whose external
   * targets name the module, reserved from the send of its install, prepare, activation or update.
   */
  readonly bindings: Map<string, number>;
  /** The installed interpreted record's reservation in {@link bindings}. */
  interpretedBindings: BindingReservation | undefined;
  /** An in-place interpreted update is draining or applying: interpreted calls wait for it. */
  interpretedUpdate: Promise<void> | undefined;
  /** The record whose in-place update the Worker holds prepared and unpublished. */
  interpretedCandidate: string | undefined;
  /** The execution revision whose server module re-import the Worker holds prepared, unapplied. */
  reimportCandidate: number | undefined;
  /**
   * Re-import and saved schema revision attempts so far, discarded ones included: the budget
   * ({@link SERVER_REIMPORTS_PER_GENERATION}). A provisional schema takes none.
   */
  reimportAttempts: number;
  /** The last execution revision id taken; each revision, provisional or not, takes the next one. */
  revisionIds: number;
  readonly pending: Map<number, PendingInvocation>;
  /** Parent-side operations already admitted by this generation. */
  readonly capabilityCalls: Set<Promise<void>>;
  readonly ready: Promise<void>;
  control: ControlPort | undefined;
  draining: boolean;
  dead: Error | undefined;
  finalDisposal: Promise<void> | undefined;
  linkedRetire: ((value: void) => void) | undefined;
  /** Render adapter bundle, built once per generation on the first UI render. */
  uiAdapter: Promise<void> | undefined;
  /** UI module installs by plan digest key; image aliases sharing the Worker share them. */
  readonly uiInstalls: Map<string, Promise<void>>;
  /** Immutable files already installed in each exact runtime's shared module directory. */
  readonly uiSharedModules: Map<string, string>;
  /** Serialize shared writes and package linking; a failed install does not poison later work. */
  uiSharedInstall: Promise<void>;
  /** Whether this generation built the shared Router entries (a UI-bearing activation). */
  readonly uiRuntime: boolean;
  /** Install keys whose plan already crossed to the Worker; later renders send only the key. */
  readonly uiPlansSent: Set<string>;
  /** Image aliases rendering each install; an install whose last alias is released is dropped. */
  readonly uiInstallAliases: Map<string, Set<string>>;
  /** Installs ever created: module records cannot be evicted, so the generation is recycled. */
  uiInstallCount: number;
  /**
   * An environment apply is changing the environment the Worker's UI modules read: a UI install
   * or render waits for it, then installs again ({@link ModuleExecutor.applyEnvironment}).
   */
  uiHold: Promise<void> | undefined;
  /**
   * A UI module installed here imports a project package: the Worker evaluates it natively, once,
   * so an environment apply replaces the generation ({@link environmentApplyPath}).
   */
  uiProjectPackage: boolean;
  /** Worker interpreter runtime bundle: built on the first interpreted install or program activation. */
  linkedRuntime: Promise<void> | undefined;
  /** Live program activations by host-issued id. Each one pins this generation. */
  readonly program: Map<string, ProgramActivationRecord>;
  /** Wakes a final disposal that waits for program pins to drain. */
  programChanged: (() => void) | undefined;
  /** Raised when final disposal stops waiting for program pins; no program call is admitted after. */
  programFenced: boolean;
  /**
   * The provisional update the instance runs, from its apply's answer until its abort or commit.
   * Meanwhile `interpreted` and `execution` are what the Worker runs; `provisional.saved` is what an
   * abort restores and the basis of every continuity decision.
   */
  provisional: ProvisionalState | undefined;
  /**
   * A provisional update being prepared or prepared and not yet applied: it holds the Worker's
   * candidate. An activation's decision supersedes it ({@link ModuleExecutor.prepareProvisional}).
   */
  provisionalPrepared: { readonly supersede: () => Promise<void> } | undefined;
}

/** The load inputs of the saved image, from which an abort that cannot drain rebuilds it. */
export interface ProvisionalSavedImage {
  readonly serverModules: Readonly<Record<string, string>> | undefined;
  readonly routes: readonly RouteEntry[];
  readonly serverPackages: readonly string[];
  readonly logicalVersion: string;
  readonly interpreted: InterpretedServerRecord;
  readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
}

/** What {@link ModuleExecutor.applyEnvironment} applies. */
export interface ExecutorEnvironmentApply {
  /** Effective values for this process's environment: a string sets the name, null deletes it. */
  readonly changes: readonly (readonly [name: string, value: string | null])[];
  /** The project environment file's names after the change (the interpreted `process.env` row). */
  readonly names: readonly string[];
  /** The serving image's key and load inputs; undefined when the host serves no image. */
  readonly active:
    | (Omit<ProvisionalSavedImage, "interpreted"> & {
        readonly imageKey: string;
        readonly interpreted: InterpretedServerRecord | undefined;
      })
    | undefined;
}

/**
 * An environment apply's answer. `in-place`: the generation serving the image took the change and
 * kept its state. `generation`: the serving image runs on a new generation, whose disposition this
 * carries. `no-server-code`: the serving image has no Worker to replace. `failed` carries a
 * diagnostic code and a reason token only, never a message: an initializer's
 * message may hold a value it read from the environment.
 */
export type ExecutorEnvironmentApplied =
  | { readonly outcome: "in-place" }
  | { readonly outcome: "generation"; readonly disposition: ModuleExecutionDisposition }
  | { readonly outcome: "no-server-code" }
  | { readonly outcome: "failed"; readonly code: string; readonly reason: string };

/**
 * What {@link environmentApplyPath} decides from: facts of the live generation serving the active
 * image, read after an applied preview ended.
 */
interface EnvironmentApplyFacts {
  /**
   * The record the generation runs: `relaxed` when every unit is, `strict` with a strict module
   * (no updater), undefined without an interpreted record.
   */
  readonly record: "relaxed" | "strict" | undefined;
  /**
   * Server code the Worker runs natively and no update re-evaluates: an authored module route, an
   * authored ESM server module or ESM-emitted query (`authoredServerExecutionV1`); `unknown` for
   * an execution without a manifest.
   */
  readonly authored: "route" | "esm-module" | "unknown" | undefined;
  /**
   * The image links a project server package, or a UI module installed in the generation imports
   * a project package: one the project's `node_modules` supplies, which the Worker evaluates
   * natively and which may have read a variable the project code never names (R3). A runtime
   * package never counts.
   */
  readonly projectPackage: boolean;
  /**
   * The record binds a Node builtin (`node:process` and the like, admitted by
   * `execution.nodeBuiltinImports`): a live external no update re-reads, so a declaration that
   * read the environment through it would keep its value.
   */
  readonly nodeBuiltin: boolean;
  /** The generation holds the environment of the apply before this one: it missed none. */
  readonly current: boolean;
  /** Another update is prepared, applied or applying on the generation. */
  readonly busy: boolean;
  /**
   * An apply in place drops the generation's UI installs, and installing them again would pass
   * its install bound.
   */
  readonly uiFull: boolean;
}

/**
 * The decision point of an environment apply: whether the generation serving the active image takes
 * the change `in-place` (its Worker and state kept, as an edit that changes a `const` is taken) or
 * is replaced by a new `generation`. In place only for a relaxed interpreted record with no
 * natively run authored server code, no project package (server or UI) and no Node builtin
 * binding, on a generation that holds the previous environment exactly and has room for its UI
 * installs. An in-place update the Worker
 * then refuses takes the generation path too.
 */
function environmentApplyPath(facts: EnvironmentApplyFacts): "in-place" | "generation" {
  return facts.record === "relaxed" &&
    facts.authored === undefined &&
    !facts.projectPackage &&
    !facts.nodeBuiltin &&
    facts.current &&
    !facts.busy &&
    !facts.uiFull
    ? "in-place"
    : "generation";
}

/** The updater's refusals an in-place environment update can answer: each is a reset reason. */
const IN_PLACE_REFUSALS: ReadonlySet<string> = new Set<InterpretedStateResetReason>([
  "modules-changed",
  "module-statement-changed",
  "class-changed",
  "module-state-written",
  "invocation-in-flight",
]);

/**
 * The reason tokens a failed environment apply answers: the host's own closed sets (KST_SERVER_MODULE_INIT_FAILED's and
 * {@link ModuleUnavailableReason}). A thrown value may carry any `reason`, so no other is answered.
 */
const ENVIRONMENT_FAILURE_REASONS: ReadonlySet<string> = new Set([
  "initialization-threw",
  "deadline-exceeded",
  "invalid-layout",
  "package-unavailable",
  "activation-failed",
  "worker-crashed",
  "version-not-loaded",
  "route-not-loaded",
  "disposing",
  "disposal-timeout",
]);

/**
 * A failed environment apply's answer from `error`: its diagnostic code and its reason token, with
 * KST_SERVER_MODULE_UNAVAILABLE for an error that carries no code and `activation-failed` for one whose reason is not
 * the host's. The message is never read.
 */
export function environmentApplyFailure(
  error: unknown,
): Extract<ExecutorEnvironmentApplied, { readonly outcome: "failed" }> {
  const coded = (typeof error === "object" && error !== null ? error : {}) as {
    readonly code?: unknown;
    readonly reason?: unknown;
    readonly repair?: { readonly params?: { readonly reason?: unknown } };
  };
  const code =
    typeof coded.code === "string" && /^KST_[A-Z0-9_]+$/u.test(coded.code)
      ? coded.code
      : "KST_SERVER_MODULE_UNAVAILABLE";
  const reason = [coded.reason, coded.repair?.params?.reason].find(
    (candidate): candidate is string =>
      typeof candidate === "string" && ENVIRONMENT_FAILURE_REASONS.has(candidate),
  );
  return Object.freeze({ outcome: "failed", code, reason: reason ?? "activation-failed" });
}

/**
 * Why the executor ended an applied provisional update on its own: another image's activation
 * aborted it first (`activation`, with that image's key), an environment apply ended it before it
 * decided (`environment`, with the saved image's key), or its generation died (`worker-lost`).
 */
export type ProvisionalEndReason = "activation" | "environment" | "worker-lost";

/**
 * A provisional update refused: none of it runs and the saved state serves unchanged, except after
 * `swap-failed`, which retired the generation as crashed (its images refuse KST_SERVER_MODULE_UNAVAILABLE).
 */
export type ProvisionalRefusal = Readonly<{
  refused: true;
  /** A continuity reason, `predecessor-busy`, `drain-timeout`, `initialization-threw` (KST_SERVER_MODULE_INIT_FAILED), ... */
  reason: string;
  detail: string;
  /** The coded error of `initialization-threw`. */
  cause?: unknown;
}>;

/** A provisional update the Worker holds prepared; exactly one of `apply` and `discard` follows. */
export interface PreparedProvisional {
  apply(): Promise<"applied" | ProvisionalRefusal>;
  discard(): Promise<void>;
}

/**
 * An abort's answer: the saved record runs again in place, or the generation could not abort in
 * place and the saved image now runs on a new generation (KST_SERVER_STATE_RESET `drain-timeout`).
 */
export type ProvisionalAbortOutcome = Readonly<
  | { kind: "aborted" }
  | { kind: "fallback"; reason: string; disposition: ModuleExecutionDisposition }
>;

interface ProvisionalState {
  readonly imageKey: string;
  /** The saved image's key, an alias of the generation. */
  readonly savedKey: string;
  readonly serverRecord: InterpretedServerRecord;
  /** The candidate's server execution image id (`sei1`). */
  readonly serverExecutionImageId: string;
  /** The candidate record's binding reservation, released when the update ends. */
  readonly bindings: BindingReservation;
  /** The preview schema revision swapped in with the update. */
  readonly schemaRevision: number | undefined;
  readonly saved: Readonly<{
    interpreted: ApplicationInterpretedRecord;
    execution: WorkerExecution;
    interpretedBindings: BindingReservation | undefined;
  }>;
  readonly fallback: ProvisionalSavedImage;
  readonly onEnded: (
    provisionalKey: string,
    reason: ProvisionalEndReason,
    activationImageKey?: string,
  ) => void;
  /**
   * The activation of `imageKey`, an equal save (the same record and server execution image),
   * committed the update: called in its publish, once the update runs as that image.
   */
  readonly onCommitted: ((provisionalKey: string, imageKey: string) => void) | undefined;
  /** An abort runs: its caller reports how the update ended, and a Worker loss fires nothing. */
  ending: boolean;
  /**
   * An equal save's activation decided to commit the update and has not published or discarded
   * yet: an abort waits for it.
   */
  committing: Promise<void> | undefined;
}

/**
 * A provisional generation ({@link ModuleExecutor.prepareProvisional} over a saved image that runs
 * no interpreted record): the candidate's whole image booted as a new generation, registered under
 * its provisional key alone. Its end disposes it; nothing drains back.
 */
interface ProvisionalGeneration {
  readonly imageKey: string;
  /** The saved image it applies over, which runs no interpreted record. */
  readonly savedKey: string;
  readonly loaded: LoadedVersion;
  readonly serverRecord: InterpretedServerRecord;
  /** The candidate's server execution image id (`sei1`). */
  readonly serverExecutionImageId: string;
  readonly onEnded: ProvisionalState["onEnded"];
  readonly onCommitted: ProvisionalState["onCommitted"];
  /** An end runs: its caller reports how it ended, and a Worker loss fires nothing. */
  ending: boolean;
  /** An equal activation's adoption, decided and not yet published or discarded. */
  committing: Promise<void> | undefined;
}

/** How {@link ModuleExecutor} `#endProvisional` ended an update. */
type ProvisionalEnd = Readonly<
  { kind: "aborted" } | { kind: "fallback"; reason: string; stateReset: InterpretedStateReset }
>;

export interface ModuleExecutorOptions {
  readonly artifactRoot: string;
  /** Render deadline (default {@link UI_RENDER_WATCHDOG_MS}); tests shorten it. */
  readonly uiRenderWatchdogMs?: number;
  /** Distinct UI plans per generation (default {@link UI_INSTALLS_PER_GENERATION}); tests shorten it. */
  readonly uiInstallsPerGeneration?: number;
  /**
   * Server module re-import attempts per generation (default
   * {@link SERVER_REIMPORTS_PER_GENERATION}); tests shorten it.
   */
  readonly serverReimportsPerGeneration?: number;
  readonly tenantId: string;
  readonly deadlineMs: number;
  /** The engine whose collection dialect this executor's Workers load. Default: `postgres`. */
  readonly databaseEngine?: "postgres" | "sqlite";
  /** Node ALS by default; the browser guest uses emitted explicit invocation handoffs. */
  readonly contextMode?: ModuleInvocationContextMode;
  /** Auth is enabled: this executor's Workers refuse an invocation with no `access` (KST_WORKER_INVOCATION_ACCESS_MISSING). */
  readonly authEnabled?: boolean;
  /**
   * Where linked packages come from; only names carried by serverPackages
   * or bare-imported by UI modules are linked. Default: {@link modulePackageSourcesFromEnvironment}.
   */
  readonly packageSources?: ModulePackageSources;
  /**
   * The project environment file's variable names: the only variables interpreted project
   * modules read from `process.env`. A program's `process.env` is empty; ESM server
   * modules keep the Worker's whole environment. Default:
   * {@link projectEnvironmentNamesFromEnvironment}. {@link ModuleExecutor.applyEnvironment}
   * replaces the list.
   */
  readonly projectEnvironmentNames?: readonly string[];
  /** Bounded wait after the serving pin count reaches zero, before forced termination. */
  readonly disposeWaitMs?: number;
  /** Parent sync-runaway watchdog grace after the exact worker-local deadline. */
  readonly watchdogGraceMs?: number;
  /** Deterministic filesystem fault seam used by lifecycle regression tests. */
  readonly removeGeneration?: (moduleRoot: string) => Promise<void>;
  /**
   * Deterministic fault seam used by the schema revision's fallback test: when it answers true, the
   * Worker throws in the schema swap, after the interpreted update committed.
   */
  readonly schemaSwapFault?: () => boolean;
  /** Focused work counter for host-lifetime conformance. */
  readonly onWorkerCreated?: (instanceId: string) => void;
  /** Worker construction seam (default {@link nodeWorkerFactory}); tests inject a fake. */
  readonly workerFactory?: WorkerFactory;
  /**
   * Keep one spare Worker booted through the candidate-independent steps (thread, `runtime.js`,
   * Solid) for the next new generation to take (default off; `ServerHost` turns it on).
   */
  readonly spareWorker?: boolean;
  /** Delay from the last activation settle to a spare's boot (default {@link SPARE_DELAY_MS}). */
  readonly spareDelayMs?: number;
  /** Selected build implementation; Node loads esbuild only when a build is needed. */
  readonly bundlerProvider?: ModuleBundlerProvider;
  /**
   * Root of runtime groups built ahead of time for this release ({@link produceModuleRuntimeGroups}):
   * the browser image's `module-runtime/`. Each group is copied from there for the context mode
   * instead of built; an absent group is refused. Without it, every group is built.
   */
  readonly prebuiltRuntimeRoot?: string;
  /**
   * The release's `frozen/lucide/` directory ({@link releaseLucideRoot}, the default). Without one,
   * or when it holds no generator, a server import of `@lucide/solid` is refused KST_SERVER_MODULE_UNAVAILABLE
   * `package-unavailable`.
   */
  readonly lucideRoot?: string;
  /** Reports a detached linked callback refusal; defaults to console.error. */
  readonly onLinkedFault?: (fault: LinkedCallbackFault) => void;
  /** Reports a floating rejection or uncaught exception; defaults to one console.error line. */
  readonly onFloatingRejection?: (rejection: FloatingRejection) => void;
  /** Reports a program activation the Worker retired after a refusal no caller received. */
  readonly onProgramFault?: (fault: ProgramActivationFault) => void;
  /**
   * Takes the hold a live program activation keeps on its source image
   * (the host passes its serving state's exact image pin).
   * It is taken before the activation starts and released exactly
   * once when the activation's record ends: activation failure, retirement, a
   * Worker fault or the generation's end. It returns undefined when the image
   * takes no new holds (refused KST_PROGRAM_ACTIVATION_NOT_STARTED `source-image-not-loaded`); any throw
   * propagates unchanged. Without it, only final disposal's bounded wait keeps
   * the generation for a live activation.
   */
  readonly holdProgramSource?: (sourceReleaseImageId: string) => { release(): void } | undefined;
}

export interface ModuleBundlerProvider {
  readonly build: (typeof import("esbuild"))["build"];
}

/**
 * A query producer within one execution image: its declaring module and export. A Router key is a
 * Solid cache-sharing key and may repeat across producers, so it never identifies one.
 */
type QueryProducer = Readonly<{ readonly modulePath: string; readonly exportName: string }>;

function queryProducerKey(producer: QueryProducer): string {
  return JSON.stringify([producer.modulePath, producer.exportName]);
}

/** Producers of the queries whose source is an entry of an interpreted server unit. */
function interpretedQueryProducersOf(units: readonly unknown[]): ReadonlySet<string> {
  return new Set(
    units.flatMap(
      (unit) =>
        (
          unit as { readonly server?: { readonly queries?: readonly QueryProducer[] } | null }
        ).server?.queries?.map(queryProducerKey) ?? [],
    ),
  );
}

/** Full-image query authority carried per invocation, never by the shared Worker instance. */
export function selectedArtifactQueryBindingsForInvocation(
  selectedArtifact: AdmittedSelectedArtifact | undefined,
): readonly Readonly<{
  readonly modulePath: string;
  readonly exportName: string;
  readonly sourceServerReferenceId: string;
}>[] {
  // A component-scoped query has no module binding, so no worker producer: its server
  // reads correlate through the UI render binder by query version.
  return Object.freeze(
    selectedArtifact?.nativeSolidDataOperations?.operations.queries
      .filter((query) => query.declarationOccurrencePath === undefined)
      .map((query) =>
        Object.freeze({
          modulePath: query.modulePath,
          exportName: query.exportName,
          sourceServerReferenceId: query.sourceServerReferenceId,
        }),
      ) ?? [],
  );
}

export type ModuleExecutionDisposition = Readonly<
  | { readonly kind: "none"; readonly serverExecutionImageId: string }
  | {
      /**
       * `updated`: the Worker's server code was updated in place, its interpreter instance or its
       * ESM server modules (a re-import); the Worker and its instance id are the predecessor's.
       */
      readonly kind: "created" | "reused" | "updated";
      readonly serverExecutionImageId: string;
      readonly instanceId: string;
      readonly interpreterInstanceId?: string;
      /** A new generation replaced the predecessor's interpreted state (KST_SERVER_STATE_RESET). */
      readonly stateReset?: InterpretedStateReset;
    }
>;

/**
 * A server execution prepared for one publication. `publish` is the publication's last
 * step: an in-place interpreted update holds new calls, drains running ones and applies there; a
 * server module re-import applies its prepared revision in one Worker turn.
 * `discard` drops an unpublished preparation; the predecessor keeps serving untouched.
 */
export interface PreparedVersionExecution {
  publish(): Promise<ModuleExecutionDisposition>;
  discard(): Promise<void>;
}

/** Whether a materialization may update the predecessor's interpreter instance in place. */
export type ModuleExecutionPurpose = "activate" | "warm";

/** A continuity decision's purpose: a materialization's, or a provisional update's (`preview`). */
type ContinuityPurpose = ModuleExecutionPurpose | "preview";

/** An in-place update the Worker holds prepared. */
interface InPlaceCandidate {
  readonly kind: "in-place";
  readonly loaded: LoadedVersion;
  /** An alias of `loaded` that addresses its Worker. */
  readonly hostImageKey: string;
  readonly imageKey: string;
  readonly logicalVersion: string;
  readonly interpreted: InterpretedServerRecord;
  readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
  readonly currentUserRouteIds: ReadonlySet<string>;
  /** The target record's binding reservation: the instance's on commit, released otherwise. */
  readonly bindings: BindingReservation;
  /**
   * A schema revision the Worker holds prepared beside the update: its apply swaps the schema in
   * after the interpreted commit, and the Worker then runs `execution`.
   */
  readonly schema?: Readonly<{ revision: number; execution: WorkerExecution }>;
  /** Builds a new generation for the image instead (rows 4, 5). */
  readonly fallback: (reset: InterpretedStateReset) => Promise<ModuleExecutionDisposition>;
  /** Runs in the apply's answer turn once the image is aliased, before held calls resume. */
  readonly applied?: () => void;
  /** A save's update of an applied provisional generation: the saved record's reset (KST_SERVER_STATE_RESET). */
  readonly stateReset?: InterpretedStateReset;
  /** Ends that generation's `committing` once published or discarded. */
  readonly settle?: () => void;
}

/** A server module re-import the predecessor's Worker holds prepared (revision `revision`). */
interface ReimportCandidate {
  readonly kind: "reimport";
  readonly loaded: LoadedVersion;
  /** An alias of `loaded` that addresses its Worker. */
  readonly hostImageKey: string;
  readonly imageKey: string;
  readonly logicalVersion: string;
  readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
  readonly currentUserRouteIds: ReadonlySet<string>;
  /** The image's interpreted record: the running record, which a re-import never changes. */
  readonly interpreted: InterpretedServerRecord | undefined;
  readonly revision: number;
  /** The served module paths the revision reloads. */
  readonly reloaded: readonly string[];
  /** The execution the Worker runs once the revision applies. */
  readonly execution: WorkerExecution;
  /** Builds a new generation for the image instead. */
  readonly fallback: () => Promise<ModuleExecutionDisposition>;
}

/**
 * A save equal to the provisional update `loaded` runs: its publish commits that update instead of
 * updating the instance again, swapping in the save's own schema revision `schema` with it.
 */
interface CommitCandidate {
  readonly kind: "commit";
  readonly loaded: LoadedVersion;
  readonly provisional: ProvisionalState;
  /** An alias of `loaded` that addresses its Worker. */
  readonly hostImageKey: string;
  readonly imageKey: string;
  readonly logicalVersion: string;
  readonly interpreted: InterpretedServerRecord;
  readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
  readonly currentUserRouteIds: ReadonlySet<string>;
  readonly schema?: Readonly<{ revision: number; execution: WorkerExecution }>;
  /** Ends `provisional.committing`: the publish or discard settled. */
  readonly settle: () => void;
  /** Builds a new generation for the image instead. */
  readonly fallback: (reset: InterpretedStateReset) => Promise<ModuleExecutionDisposition>;
}

/**
 * A save equal to the applied provisional generation `generation`: its publish makes that
 * generation the image's own, booting and re-evaluating nothing.
 */
interface AdoptCandidate {
  readonly kind: "adopt";
  readonly generation: ProvisionalGeneration;
  readonly imageKey: string;
  readonly logicalVersion: string;
  readonly interpreted: InterpretedServerRecord;
  readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
  readonly currentUserRouteIds: ReadonlySet<string>;
  /** Over a saved record, the reset its cold save reports (KST_SERVER_STATE_RESET). */
  readonly stateReset: InterpretedStateReset | undefined;
  /** Ends `generation.committing`: the publish or discard settled. */
  readonly settle: () => void;
  /** Builds a new generation for the image instead. */
  readonly fallback: () => Promise<ModuleExecutionDisposition>;
}

/** A Worker's compiled entry roster: its module routes. */
type ModuleRouteRow = { readonly module: string; readonly export: string; readonly id: string };

/** A Worker's compiled query roster row. */
type WorkerQueryRow = {
  readonly module: string;
  readonly modulePath: string;
  readonly export: string;
  readonly routerKey: string;
};

/** What loading an image needs, derived from the image alone ({@link ModuleExecutor} `#planLoad`). */
type LoadPlan =
  | { readonly kind: "workerless"; readonly serverExecutionImageId: string }
  | {
      readonly kind: "load";
      readonly retainedSelection: ReturnType<typeof selectedArtifactExecutionSlotOf>;
      readonly serverExecutionImageId: string;
      readonly interpretedQueryProducers: ReadonlySet<string>;
      readonly uiPresent: boolean;
      readonly moduleRoutes: readonly ModuleRouteRow[];
      readonly httpEntries: NonNullable<
        NonNullable<
          ReturnType<typeof selectedArtifactExecutionSlotOf>
        >["serverExecutionManifest"]["httpEntries"]
      >;
      readonly currentUserRouteIds: ReadonlySet<string>;
      readonly workerQueries: () => WorkerQueryRow[];
    };

/**
 * A new generation whose Worker has started: its files are written and it loads Karst's runtime,
 * then waits for `permit()` before it imports any module the image supplies.
 */
interface BootedGeneration {
  readonly loaded: LoadedVersion;
  /** Settles at the Worker's `ready`, after the permit. */
  readonly ready: Promise<void>;
  permit(): void;
  /** Hand a held generation's crash handling to the image it now serves. */
  adopt(): void;
  /** Terminate the Worker and remove the generation. */
  abandon(): Promise<void>;
}

/**
 * A spare Worker: booted, before any candidate exists, through only the steps that read the release
 * and the context mode: its own generation directory, `package.json`, the `worker` and `nf` groups,
 * thread start, `runtime.js`, Solid, `nf-runtime.js` and the server ambient globals
 * ({@link SPARE_ENTRY_SOURCE}). It reads nothing a candidate or the project supplies and holds no
 * per-activation state. The next new generation takes it (`#bootGeneration`); nothing else does.
 * Its Worker copied the host's environment when it was created, so an environment apply drops it
 * (`#dropSpare`).
 */
interface SpareWorker {
  /** Its directory and Worker, or undefined when either could not be made (counted). */
  started: Promise<{ readonly moduleRoot: string; readonly worker: WorkerHandle } | undefined>;
  /** `spare-ready` arrived: `runtime.js`, Solid and `nf-runtime.js` are evaluated. */
  ready: boolean;
  /** `spare` until a generation takes it or disposal closes it; either then owns its Worker. */
  owner: "spare" | "taken" | "closed";
  /** Its Worker ended (error or exit). */
  dead: boolean;
  /** Drops the spare's own Worker handlers. */
  release: () => void;
}

/**
 * A server execution prepared early for an image not yet activated: a new generation booted up to
 * its import permit (W1) under no alias, serving or cleanup table entry, or an in-place interpreted
 * update prepared in the predecessor's Worker (decoded, qualified and composed; nothing runs).
 * Activation of the same image and record against the same immediate predecessor, on the same path,
 * adopts it; anything else discards it.
 */
export interface EarlyServerExecution {
  readonly imageKey: string;
  readonly predecessorKey: string | undefined;
  /** The image's interpreted record, when it names one. */
  readonly recordId: string | undefined;
  /**
   * Terminates the held Worker and removes its generation, or drops the prepared update in the
   * predecessor's Worker; no-op once adopted or discarded.
   */
  discard(reason: string): Promise<void>;
}

/** What an {@link EarlyServerExecution} holds until an activation adopts or discards it. */
type EarlyHeld =
  | {
      readonly kind: "generation";
      readonly booted: BootedGeneration;
      /** The reset the boot's alias carries (KST_SERVER_STATE_RESET), which the adopting activation must match. */
      readonly stateReset: InterpretedStateReset | undefined;
      /** The collection dialect its boot read: an attach since makes it another engine's. */
      readonly engine: "postgres" | "sqlite";
    }
  | {
      readonly kind: "in-place";
      readonly loaded: LoadedVersion;
      readonly hostImageKey: string;
      readonly bindings: BindingReservation;
    };

/**
 * Lucide comes only from the release's generated modules: the server loader maps `@lucide/solid`
 * and its `icons/*` specifiers to them, so a generation links no copy of the package.
 */
const LUCIDE_PACKAGE = "@lucide/solid";

/**
 * The release packages a server module links from the runtime's own copies, the
 * same versions the client partition was built from. Every other package is a project
 * package.
 */
export const MODULE_RUNTIME_PACKAGES: ReadonlySet<string> = new Set([
  "@solidjs/router",
  "@solidjs/web",
  "drizzle-orm",
  "solid-js",
]);

/**
 * Explicit package selection, by why publication admitted the name. Each
 * package has exactly one source; a miss there is KST_SERVER_MODULE_UNAVAILABLE `package-unavailable`, never another
 * copy:
 * - `runtime`, searched in order: {@link MODULE_RUNTIME_PACKAGES} and the names of `runtimeOnly`
 *   (release packages and release closure names the project does not declare, such as
 *   `@kobalte/core`, which npm may hoist at another version from a project dependency). `karst`
 *   falls back to the project's copy, which the release check holds to the running release. Strict
 *   interpreted code binds packages only as host calls of drizzle-orm and the Router, both runtime
 *   packages; any other strict package binding is live and refused (KST_EXECUTION_PROFILE_UNSUPPORTED).
 * - `project`, the project's `node_modules`: every other package, a direct dependency.
 */
export interface ModulePackageSources {
  readonly runtime: readonly string[];
  /** Absent: every package comes from `runtime` (an executor outside a project). */
  readonly project?: string;
  /** Read only with `project`. Absent: only {@link MODULE_RUNTIME_PACKAGES}. */
  readonly runtimeOnly?: readonly string[];
}

/**
 * The runtime's package roots beside the executor: package-local (npm's nested layout) or the
 * manager-owned node_modules directory the executor's package sits in (pnpm's virtual-store
 * layout). The project's `node_modules` comes from `KARST_PROJECT_PACKAGE_ROOT` and the
 * runtime-only names from `KARST_RUNTIME_ONLY_PACKAGES` (a JSON array), which the project
 * service sets for every host child.
 */
export function modulePackageSourcesFromEnvironment(
  executorPath: string = fileURLToPath(import.meta.url),
  projectRoot: string | undefined = process.env.KARST_PROJECT_PACKAGE_ROOT,
  runtimeOnlyJson: string | undefined = process.env.KARST_RUNTIME_ONLY_PACKAGES,
): ModulePackageSources {
  if (projectRoot !== undefined && (projectRoot.length === 0 || !isAbsolute(projectRoot))) {
    throw new Error("ModuleExecutor: KARST_PROJECT_PACKAGE_ROOT must be an absolute path");
  }
  let runtimeOnly: unknown = [];
  try {
    if (runtimeOnlyJson !== undefined) runtimeOnly = JSON.parse(runtimeOnlyJson);
  } catch {
    runtimeOnly = undefined;
  }
  if (!Array.isArray(runtimeOnly) || runtimeOnly.some((name) => typeof name !== "string")) {
    throw new Error(
      "ModuleExecutor: KARST_RUNTIME_ONLY_PACKAGES must be a JSON array of package names",
    );
  }
  const packageRoot = dirname(dirname(executorPath));
  const packageManagerRoot = dirname(packageRoot);
  const runtime = Object.freeze([
    ...new Set([
      join(packageRoot, "node_modules"),
      packageManagerRoot,
      join(packageManagerRoot, "catalog", "node_modules"),
    ]),
  ]);
  return Object.freeze(
    projectRoot === undefined
      ? { runtime }
      : {
          runtime,
          project: resolve(projectRoot),
          runtimeOnly: Object.freeze([...(runtimeOnly as string[])]),
        },
  );
}

/** The variable a host child's launch sets to the project environment file's names, a JSON array. */
const [, , PROJECT_ENVIRONMENT_NAMES_VARIABLE] = PROJECT_SERVICE_HOST_CHILD_LAUNCH_NAMES;

/**
 * The project environment file's names from `KARST_PROJECT_ENVIRONMENT_NAMES` (a JSON array),
 * which the project service sets for every host child. Absent: no names, so relaxed-interpreted
 * `process.env` is empty (an executor outside a project).
 */
export function projectEnvironmentNamesFromEnvironment(
  json: string | undefined = process.env[PROJECT_ENVIRONMENT_NAMES_VARIABLE],
): readonly string[] {
  if (json === undefined) return Object.freeze([]);
  let names: unknown;
  try {
    names = JSON.parse(json);
  } catch {
    names = undefined;
  }
  if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
    throw new Error(
      "ModuleExecutor: KARST_PROJECT_ENVIRONMENT_NAMES must be a JSON array of variable names",
    );
  }
  return Object.freeze([...(names as string[])]);
}

/**
 * Production values for upstream Solid's rollup string tokens (`"_SOLID_DEV_"`,
 * `"_SOLID_OBSERVE_"`). Unreplaced, each is a truthy string that selects dev/observe branches.
 */
const solidProductionTokens: EsbuildPlugin = {
  name: "solid-production-tokens",
  setup(api) {
    api.onLoad(
      { filter: /[\\/]solid-kernel[\\/]solid[\\/]src[\\/].*\.[jt]s$/ },
      async ({ path }) => {
        const source = await readFile(path, "utf8");
        if (!source.includes('"_SOLID_DEV_"') && !source.includes('"_SOLID_OBSERVE_"'))
          return undefined;
        return {
          contents: source
            .replaceAll('"_SOLID_DEV_"', "false")
            .replaceAll('"_SOLID_OBSERVE_"', "false"),
          loader: path.endsWith(".ts") ? "ts" : "js",
        };
      },
    );
  },
};

/**
 * Binds the packaged kernel's `solid-js/internal` to the server entry. Its server-scope seams
 * (`ssrHandleError`, `reportServerError`, `ssrSanitizeError`, ...) read back from `solid-js`; source
 * mode resolves that through the `solid-js` alias, but release assembly rewrote it to the client
 * entry (`./index.js`), whose seams are no-op stubs. With the stubs a server render never reports
 * a failed fragment and serializes authored error text unredacted.
 */
function packagedServerKernelInternal(solidPackageRoot: string): EsbuildPlugin {
  const internal = join(solidPackageRoot, "solid", "src", "internal.js");
  const server = join(solidPackageRoot, "solid", "src", "server", "index.js");
  return {
    name: "packaged-server-kernel-internal",
    setup(api) {
      api.onResolve({ filter: /^\.\/index\.js$/ }, (args) =>
        args.importer === internal ? { path: server } : undefined,
      );
    },
  };
}

/**
 * Binds `@solidjs/web` to the kernel's copy of its server renderer (`web/server.js`, recorded in
 * `upstream/web-server-change-set.patch`): it runs Solid's owner-less render steps under the render
 * owner, which the render adapter's owner-scoped context needs where async context does not
 * propagate. The copy's own dependencies resolve where the installed
 * `@solidjs/web/frames` (bundled beside it, from `resolveDir`) resolves them.
 */
function kernelWebServer(solidPackageRoot: string, resolveDir: string): EsbuildPlugin {
  const server = join(solidPackageRoot, "web", "server.js");
  return {
    name: "kernel-web-server",
    setup(api) {
      let frames:
        | Promise<{ readonly path: string; readonly errors: readonly unknown[] }>
        | undefined;
      api.onResolve({ filter: /^@solidjs\/web$/ }, () => ({ path: server }));
      api.onResolve({ filter: /^seroval(?:-plugins)?(?:\/.*)?$/ }, async (args) => {
        if (args.importer !== server) return undefined;
        frames ??= api.resolve("@solidjs/web/frames", { kind: "import-statement", resolveDir });
        const installed = await frames;
        if (installed.errors.length > 0 || installed.path.length === 0) {
          return {
            errors: [
              {
                text: "the installed @solidjs/web/frames is absent; the kernel web server resolves its dependencies beside it",
              },
            ],
          };
        }
        return api.resolve(args.path, { kind: args.kind, resolveDir: dirname(installed.path) });
      });
    },
  };
}

function isSafeSegment(value: string): boolean {
  return !(
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  );
}

function safeModulePath(version: string, path: string): readonly string[] {
  if (path.length === 0 || isAbsolute(path) || path.includes("\\") || path.includes("\0")) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `invalid module path ${JSON.stringify(path)}`,
      {
        module: path,
      },
    );
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `invalid module path ${JSON.stringify(path)}`,
      {
        module: path,
      },
    );
  }
  return segments;
}

/**
 * The file segments of served module `path` below a module root. A module path is a URL path
 * relative to the module root (route files such as `[id].ts` emit `%5Bid%5D.js`); imports resolve
 * it by URL, so the file takes the decoded name.
 */
function moduleFileSegments(version: string, path: string): readonly string[] {
  return safeModulePath(version, path).map((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      decoded = "";
    }
    if (decoded.length === 0 || decoded === "." || decoded === ".." || /[/\\\0]/u.test(decoded)) {
      throw new ModuleUnavailableError(
        version,
        "invalid-layout",
        `invalid module path ${JSON.stringify(path)}`,
        { module: path },
      );
    }
    return decoded;
  });
}

function packageSegments(version: string, specifier: string): readonly string[] {
  if (
    specifier.length === 0 ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("node:") ||
    specifier.includes("\\") ||
    specifier.includes("\0")
  ) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `invalid server package ${JSON.stringify(specifier)}`,
      { specifier },
    );
  }
  const segments = specifier.split("/");
  const expected = specifier.startsWith("@") ? 2 : 1;
  if (
    segments.length !== expected ||
    segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")
  ) {
    throw new ModuleUnavailableError(
      version,
      "invalid-layout",
      `server package roster must carry package roots, got ${JSON.stringify(specifier)}`,
      { specifier },
    );
  }
  return segments;
}

function logFloatingRejection({ kind, requestId, error }: FloatingRejection): void {
  const { code } = error as { code?: unknown };
  console.error(
    JSON.stringify({
      event: `floating-${kind}`,
      requestId: requestId ?? null,
      code: typeof code === "string" ? code : null,
      message: `${
        kind === "rejection"
          ? "a promise the server code did not await rejected"
          : "a callback the server code scheduled threw"
      }; its work did not complete: ${error.message}`,
    }),
  );
}

function errorFromWire(error: WorkerError): Error {
  const restored = Object.assign(new Error(error.message), {
    name: error.name ?? "Error",
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(error.fault === undefined ? {} : { fault: error.fault }),
    ...(error.repair === undefined ? {} : { repair: error.repair }),
    ...(error.thrown === undefined ? {} : { thrown: error.thrown }),
    ...(typeof (error as { reason?: unknown }).reason === "string"
      ? { reason: (error as { reason: string }).reason }
      : {}),
    ...(error.linkedMeters === undefined ? {} : { linkedMeters: error.linkedMeters }),
  });
  if (error.origin === "refusal") executorRefusals.add(restored);
  if (error.origin === "authored-throw") authoredThrows.add(restored);
  if (error.failureText !== undefined) uncodedFailureTexts.set(restored, error.failureText);
  // Node may expose the newly-created host stack through a lazy accessor. The
  // worker boundary must hand later validators only own data descriptors; the
  // stack is host-created diagnostic data and never comes from the worker.
  const stack = restored.stack;
  Object.defineProperty(restored, "stack", {
    configurable: true,
    enumerable: false,
    writable: true,
    value: stack,
  });
  return restored;
}

/** KST_SERVER_ACTION_RESPONSE_UNSUPPORTED: a response helper result reached an invocation that records no response selection. */
function responseOutsideActionError(linkedMeters: NfInvocationMeters | undefined): Error {
  return executorRefusal(
    Object.assign(
      new Error(
        "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED: a response helper result is supported only from a server action",
      ),
      {
        name: "ResponseHelperError",
        code: "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
        fault: "user" as const,
        repair: { id: "use-supported-response-helper", params: { reason: "outside-action" } },
        ...(linkedMeters === undefined ? {} : { linkedMeters }),
      },
    ),
  );
}

function isCodedActivationError(error: unknown): error is Error & { readonly code: string } {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return (
    code === "KST_WORKER_TARGET_UNAVAILABLE" ||
    code === "KST_SERVER_MODULE_INIT_FAILED" ||
    code === "KST_EXECUTION_PROFILE_UNSUPPORTED" ||
    code === "KST_ADMISSION_ARTIFACT_MISMATCH" ||
    code === "KST_EXECUTION_UNIT_UNDECODABLE" ||
    code === "KST_INTERPRETER_EVALUATION_INVALID" ||
    code === "KST_FUEL_EXHAUSTED" ||
    code === "KST_ALLOCATION_EXHAUSTED"
  );
}

/** The browser rewrite's run-time thenable refusal; only that executor emits it. */
function isBrowserThenableRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, fault } = error as { code?: unknown; fault?: unknown };
  return code === "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED" && fault === "user";
}

function workerErrorFromUnknown(error: unknown): WorkerError {
  return typeof error === "object" && error !== null
    ? {
        name:
          typeof (error as { name?: unknown }).name === "string"
            ? (error as { name: string }).name
            : "Error",
        message:
          typeof (error as { message?: unknown }).message === "string"
            ? (error as { message: string }).message
            : // oxlint-disable-next-line typescript/no-base-to-string -- last-resort text for a thrown non-Error object; its own toString wins when defined
              String(error),
        ...(typeof (error as { code?: unknown }).code === "string"
          ? { code: (error as { code: string }).code }
          : {}),
        ...((error as { fault?: unknown }).fault === "user" ||
        (error as { fault?: unknown }).fault === "system"
          ? { fault: (error as { fault: "user" | "system" }).fault }
          : {}),
        ...((error as { repair?: unknown }).repair === undefined
          ? {}
          : { repair: (error as { repair: unknown }).repair }),
        ...(typeof (error as { reason?: unknown }).reason === "string"
          ? { reason: (error as { reason: string }).reason }
          : {}),
        ...(typeof (error as { thrown?: unknown }).thrown === "string"
          ? { thrown: (error as { thrown: string }).thrown }
          : {}),
        ...((error as { linkedMeters?: unknown }).linkedMeters !== undefined
          ? { linkedMeters: (error as { linkedMeters: NfInvocationMeters }).linkedMeters }
          : {}),
      }
    : { message: String(error) };
}

function isLinkedInvocationResult(value: unknown): value is NfInvocationResult {
  if (typeof value !== "object" || value === null) return false;
  const meters = (value as { meters?: unknown }).meters;
  // `undefined` is a valid authored return value, so inspect the own key.
  return (
    Object.prototype.hasOwnProperty.call(value, "value") &&
    typeof meters === "object" &&
    meters !== null &&
    Number.isFinite((meters as { fuelUsed?: unknown }).fuelUsed) &&
    Number.isFinite((meters as { allocUnits?: unknown }).allocUnits)
  );
}

/** One SSR render of a full-image alias's bound UI plan; see {@link ModuleExecutor.renderUi}. */
export interface ModuleUiRenderRequest {
  /** Absolute document URL; the adapter matches it against the plan's entry Router. */
  readonly url: string;
  readonly hydration: UiRenderHydrationV1;
  readonly signal: AbortSignal;
  /** Render deadline after the shell: the Worker abandons the render, which ends `deadline`. */
  readonly deadline: AbortSignal;
  /**
   * Record server observation evidence of this render under `attempt`; absent:
   * no attribute and no table (a cacheable render).
   */
  readonly observation?: { readonly attempt: string };
  /** The complete native shell, delivered once before any chunk (progressive release). */
  onShell(html: string, facts: UiRenderShellFactsV1, observation?: SsrEvidenceCarriedV1): void;
  /** One later Solid write, verbatim, in order (`observation` only with a write's first piece). */
  onChunk(html: string, observation?: SsrEvidenceCarriedV1): void;
  /** One server read during the render, answered with the exact `/_server` envelope. */
  read(call: UiRenderReadCallV1): Promise<UiRenderReadResultV1>;
}

export type ModuleUiRenderOutcome = UiRenderOutcomeV1 | { readonly kind: "cancelled" };

function plainDiagnosticParams(value: unknown): Readonly<Record<string, string | number>> {
  const params: Record<string, string | number> = {};
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (typeof entry === "string" || (typeof entry === "number" && Number.isFinite(entry)))
        params[key] = entry;
    }
  }
  return Object.freeze(params);
}

/**
 * The selected image's sealed native route tree and server identity table
 * (`nativeServerIdentitiesV1`), crossing to the Worker with its UI plan in the per-install message.
 * Selected artifact admission bound the native data; a value it did not bind is a broken invariant
 * and throws.
 */
function nativeInstallOf(selected: AdmittedSelectedArtifact): Readonly<{
  nativeRouter: NativeRouterOutput | undefined;
  serverIdentities: NativeServerIdentitiesV1 | undefined;
}> {
  if (selected.nativeSolidDataOperations === undefined)
    return { nativeRouter: undefined, serverIdentities: undefined };
  const operations = boundNativeSolidDataOperationsOf(
    selected.nativeSolidDataOperations,
  ).operations;
  return {
    nativeRouter: operations.router,
    serverIdentities: nativeServerIdentitiesV1(operations),
  };
}

/** A render that could not run in the admitted Worker: never recoverable by a client render. */
function uiRenderUnavailable(error: unknown): ModuleUiRenderOutcome {
  const record =
    typeof error === "object" && error !== null
      ? (error as { readonly code?: unknown; readonly fault?: unknown; readonly repair?: unknown })
      : {};
  const repair =
    typeof record.repair === "object" && record.repair !== null
      ? (record.repair as { readonly id?: unknown; readonly params?: unknown })
      : undefined;
  const diagnostic: UiRenderDiagnosticV1 = Object.freeze({
    code:
      typeof record.code === "string" && /^KST_[A-Z0-9_]+$/u.test(record.code)
        ? record.code
        : "KST_SERVER_MODULE_UNAVAILABLE",
    fault: record.fault === "user" ? "user" : "system",
    repairId: typeof repair?.id === "string" ? repair.id : "report-system-fault",
    params: plainDiagnosticParams(repair?.params),
  });
  return Object.freeze({ kind: "failed", eligible: false, diagnostic });
}

/** Outcomes that exist only after the shell was delivered, and those that exist only before. */
const UI_RENDER_POST_SHELL_KINDS: ReadonlySet<string> = new Set([
  "complete",
  "refused-after-shell",
  "deadline",
  "incomplete",
]);
const UI_RENDER_PRE_SHELL_KINDS: ReadonlySet<string> = new Set(["unmatched", "refused", "failed"]);

/**
 * The Worker's closing packet. The document itself was delivered through `onShell`/`onChunk`; a
 * post-shell outcome without a delivered shell (or the reverse) is malformed. The host checks each
 * outcome's contents against the plan.
 */
function uiRenderOutcomeOf(value: unknown, shellDelivered: boolean): ModuleUiRenderOutcome {
  const record =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const kind = typeof record.kind === "string" ? record.kind : "";
  const arrays = (keys: readonly string[]): boolean =>
    keys.every((key) => Array.isArray(record[key]));
  const wellFormed =
    kind === "cancelled" ||
    (shellDelivered
      ? UI_RENDER_POST_SHELL_KINDS.has(kind) &&
        (kind === "complete"
          ? arrays(["failedFragments", "handledErrors"])
          : kind === "deadline"
            ? arrays(["failedFragments", "handledErrors", "pendingFragments"])
            : typeof record.diagnostic === "object" && record.diagnostic !== null)
      : UI_RENDER_PRE_SHELL_KINDS.has(kind));
  if (!wellFormed) {
    return uiRenderUnavailable(
      new ModuleUnavailableError("ui-render", "route-not-loaded", "render outcome is malformed"),
    );
  }
  return Object.freeze({ ...record }) as unknown as ModuleUiRenderOutcome;
}

function uiFrameOutcomeOf(value: unknown): UiFrameRefreshResultV1 {
  if (typeof value !== "object" || value === null)
    return Object.freeze({ kind: "refused", reason: "worker-failed" });
  const row = value as Record<string, unknown>;
  if (row.kind === "complete" || row.kind === "cancelled" || row.kind === "deadline") {
    return Object.freeze({ kind: row.kind });
  }
  if (
    row.kind === "refused" &&
    (row.reason === "image-binding" ||
      row.reason === "invalid-target" ||
      row.reason === "invalid-frame" ||
      row.reason === "record-limit" ||
      row.reason === "sink-failed" ||
      row.reason === "worker-failed")
  ) {
    return Object.freeze({ kind: "refused", reason: row.reason });
  }
  return Object.freeze({ kind: "refused", reason: "worker-failed" });
}

/** `uiModules/main.js` is installed as `main.js`; plan admission already fixed the key grammar. */
function uiModuleFileOf(entryKey: string): string {
  const match = /^uiModules\/([A-Za-z0-9_-]+\.js)$/u.exec(entryKey);
  if (match === null) throw new UiPlanError("reference", entryKey);
  return match[1]!;
}

const SHARED_UI_PACKAGE_ROOTS: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/web",
  "@solidjs/router",
  LUCIDE_PACKAGE,
]);

/**
 * Package roots each UI module imports by bare specifier (static and dynamic), sorted, by path.
 * Every import is external, so a module's roots follow its bytes alone. `paths` share a directory.
 */
async function uiBarePackageRoots(
  paths: readonly string[],
  bundlerProvider?: ModuleBundlerProvider,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const { build } = bundlerProvider ?? (await import("esbuild"));
  const directory = dirname(paths[0]!);
  const result = await build({
    absWorkingDir: directory,
    entryPoints: [...paths],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    outdir: directory,
    logLevel: "silent",
    plugins: [
      {
        name: "ui-bare-imports",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /.*/ }, (args) =>
            args.kind === "entry-point" ? undefined : { path: args.path, external: true },
          );
        },
      },
    ],
  });
  const byInput = new Map<string, readonly string[]>();
  for (const [input, { imports }] of Object.entries(result.metafile.inputs)) {
    const roots = new Set<string>();
    for (const row of imports) {
      if (
        row.external !== true ||
        row.path.startsWith(".") ||
        row.path.startsWith("/") ||
        row.path.startsWith("node:") ||
        isBuiltin(row.path)
      )
        continue;
      const root = row.path.startsWith("@")
        ? row.path.split("/").slice(0, 2).join("/")
        : row.path.split("/", 1)[0]!;
      if (!SHARED_UI_PACKAGE_ROOTS.has(root)) roots.add(root);
    }
    byInput.set(resolve(directory, input), Object.freeze([...roots].sort()));
  }
  const byPath = new Map<string, readonly string[]>();
  for (const path of paths) {
    const roots = byInput.get(resolve(path));
    if (roots === undefined) throw new Error(`UI bare-import scan has no input for ${path}`);
    byPath.set(path, roots);
  }
  return byPath;
}

/** UI modules whose bare package roots one executor remembers; a row is a few short strings. */
const UI_BARE_ROOTS_ROWS = 4096;

/**
 * Bare package roots by UI module digest, filled by the
 * first scan of each. An executor runs one context mode, so one table serves every generation.
 */
class UiBareRootsTable {
  readonly #rows = new Map<string, readonly string[]>();

  get(digest: string): readonly string[] | undefined {
    const roots = this.#rows.get(digest);
    if (roots !== undefined) this.set(digest, roots);
    return roots;
  }

  /** Least recently used rows leave first. */
  set(digest: string, roots: readonly string[]): void {
    this.#rows.delete(digest);
    this.#rows.set(digest, roots);
    if (this.#rows.size > UI_BARE_ROOTS_ROWS) this.#rows.delete(this.#rows.keys().next().value!);
  }
}

/**
 * Place one immutable UI module file at `path`: hard-link the first source that still exists (a
 * file another generation installed with the same digest), else write `bytes`. A file left by a
 * failed attempt may share another generation's inode, so it is unlinked, never written through.
 * Returns whether the file was linked.
 */
async function placeUiModule(
  path: string,
  bytes: Uint8Array,
  sources: readonly string[],
): Promise<boolean> {
  for (const source of sources) {
    try {
      await createReplacing(path, () => link(source, path));
      return true;
    } catch {
      // Removed with its generation, on another device, or no hard links here: next source.
    }
  }
  await createReplacing(path, () => writeFile(path, bytes, { flag: "wx" }));
  return false;
}

async function createReplacing(path: string, create: () => Promise<void>): Promise<void> {
  try {
    await create();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    await rm(path, { force: true });
    await create();
  }
}

function isReservedModulePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  return (
    normalized === MODULE_RUNTIME_PATH ||
    normalized === MODULE_DRIZZLE_DIR ||
    normalized.startsWith(`${MODULE_DRIZZLE_DIR}/`) ||
    normalized === MODULE_SOLID_DIR ||
    normalized.startsWith(`${MODULE_SOLID_DIR}/`) ||
    normalized === MODULE_UI_DIR ||
    normalized.startsWith(`${MODULE_UI_DIR}/`) ||
    normalized === MODULE_UI_RENDER_PATH ||
    normalized === MODULE_BOOTSTRAP_PATH ||
    normalized === SPARE_ENTRY_PATH ||
    normalized.startsWith(`${SPARE_ENTRY_PATH}/`) ||
    normalized === NF_RUNTIME_PATH ||
    normalized.startsWith(`${NF_RUNTIME_PATH}/`) ||
    normalized === SERVED_ROUTES_PATH ||
    normalized === SERVED_IMAGE_PATH ||
    normalized === MODULE_REIMPORT_DIR ||
    normalized.startsWith(`${MODULE_REIMPORT_DIR}/`)
  );
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Work observation only: the first linked invocation per (version, route) marks the timeline. */
const FIRST_LINKED_INVOKES = new Set<string>();

/**
 * Bundle the Worker's interpreter runtime (application interpreted install and
 * program activation) onto its reserved generation path. Returns its URL.
 */
async function buildWorkerLinkedRuntime(
  build: ModuleBundlerProvider["build"],
  moduleRoot: string,
  solidPackageRoot: string,
  logicalVersion: string,
): Promise<string> {
  const linkedRuntimePath = join(moduleRoot, NF_RUNTIME_PATH);
  // Installed releases ship the emitted entry beside the host bundle and no `.ts` sources.
  const emittedLinkedRuntimeEntryPath = fileURLToPath(
    new URL("./nf-worker-runtime.js", import.meta.url),
  );
  const linkedRuntimeEntryPath = (await pathExists(emittedLinkedRuntimeEntryPath))
    ? emittedLinkedRuntimeEntryPath
    : fileURLToPath(new URL("./nf-worker-runtime.ts", import.meta.url));
  if (!(await pathExists(linkedRuntimeEntryPath))) {
    throw new ModuleUnavailableError(
      logicalVersion,
      "package-unavailable",
      "NF worker runtime is absent at serve time",
      { specifier: "./nf-worker-runtime.js" },
    );
  }
  await build({
    absWorkingDir: runtimeGroupWorkingDirectory(),
    entryPoints: [linkedRuntimeEntryPath],
    outfile: linkedRuntimePath,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    alias: {
      "solid-js": join(solidPackageRoot, `solid/src/index.${packagedSolidKernel ? "js" : "ts"}`),
      "solid-js/internal": join(
        solidPackageRoot,
        `solid/src/internal.${packagedSolidKernel ? "js" : "ts"}`,
      ),
      "solid-js/internal/container-trace": join(
        solidPackageRoot,
        `solid/src/client/container-trace.${packagedSolidKernel ? "js" : "ts"}`,
      ),
      "@solidjs/signals": join(
        solidPackageRoot,
        `signals/src/index.${packagedSolidKernel ? "js" : "ts"}`,
      ),
    },
    logLevel: "silent",
  });
  return pathToFileURL(linkedRuntimePath).href;
}

/**
 * The executor's fixed runtime bundles, by group. A group writes the paths it owns under a
 * generation's module root.
 * - `worker`: the Worker runtime, its drizzle entries and chunk, and the Solid server runtime.
 * - `router`: the shared Router entries, for a UI-bearing generation.
 * - `nf`: the Worker's interpreter runtime, at a spare's boot or on the first interpreted or program
 *   install.
 * - `ui-render`: the SSR render adapter, on the first UI render.
 *
 * Invariant: a group's build reads only inputs located in the release (resolved from the
 * executor's own directory) and the context mode. It never reads the generation directory, the
 * artifact, the project's packages or any other project data. A host given `prebuiltRuntimeRoot`
 * relies on this: it copies the release's prebuilt groups into every generation instead of building
 * them, which is correct only because a build there would write a module of the same meaning
 * (Node release assembly writes the prebuilt groups in ASCII, `asciiJavaScript`).
 */
export const MODULE_RUNTIME_GROUPS = Object.freeze([
  "worker",
  "router",
  "nf",
  "ui-render",
] as const);
export type ModuleRuntimeGroup = (typeof MODULE_RUNTIME_GROUPS)[number];

/**
 * Where prebuilt group `group` for `contextMode` lives under a prebuilt runtime root (the browser
 * image's `module-runtime/`). Its layout is a module root's: copying it into a generation places
 * every file at the path a build would have written.
 */
export function prebuiltModuleRuntimeGroup(
  root: string,
  contextMode: ModuleInvocationContextMode,
  group: ModuleRuntimeGroup,
): string {
  return join(root, contextMode, group);
}

/** A checkout-source executor's built runtime groups: each group's files, by module-root path. */
const checkoutRuntimeGroups = new Map<string, Promise<ReadonlyMap<string, Uint8Array>>>();

/**
 * Group `group`'s files, built once per process. A group reads only the release and the context
 * mode, so every generation of a checkout-source executor gets the same bytes. A failed build is
 * forgotten, so the next generation retries it.
 */
function checkoutRuntimeGroupFiles(
  group: ModuleRuntimeGroup,
  contextMode: ModuleInvocationContextMode,
  logicalVersion: string,
): Promise<ReadonlyMap<string, Uint8Array>> {
  const key = `${contextMode}/${group}`;
  const known = checkoutRuntimeGroups.get(key);
  if (known !== undefined) return known;
  const built = (async () => {
    // Keep the public server-host barrel inert in non-Node test realms. The
    // compiler belongs to activation, not package import.
    const [{ build }, { tmpdir }] = await Promise.all([import("esbuild"), import("node:os")]);
    const root = await mkdtemp(join(tmpdir(), "karst-runtime-group-"));
    try {
      await buildModuleRuntimeGroup(build, group, root, contextMode, logicalVersion);
      const files = new Map<string, Uint8Array>();
      for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        files.set(relative(root, path), await readFile(path));
      }
      return files;
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  })();
  checkoutRuntimeGroups.set(key, built);
  built.catch(() => checkoutRuntimeGroups.delete(key));
  return built;
}

/**
 * The packaged release's prebuilt runtime root, beside its Solid kernel, or `undefined` for an
 * executor running from checkout source. Release assembly, the source runtime and the project-service
 * test fixture write the `node-async-local` groups there.
 */
export function releaseModuleRuntimeRoot(): string | undefined {
  return packagedSolidKernel
    ? fileURLToPath(new URL("./runtime/module-runtime/", import.meta.url))
    : undefined;
}

/**
 * The packaged release's Lucide assets (`frozen/lucide/`, written by Node release assembly, the
 * source runtime and the project-service test fixture), or `undefined` for an executor running
 * from checkout source. The browser release is packaged and has no such directory. Every generation
 * reads them in place.
 */
function releaseLucideRoot(): string | undefined {
  return packagedSolidKernel
    ? fileURLToPath(new URL("../frozen/lucide/", import.meta.url))
    : undefined;
}

/** Write every group for `contextMode` under `root` (the release and browser image producers). */
export async function produceModuleRuntimeGroups(
  build: ModuleBundlerProvider["build"],
  root: string,
  contextMode: ModuleInvocationContextMode,
): Promise<void> {
  for (const group of MODULE_RUNTIME_GROUPS) {
    await buildModuleRuntimeGroup(
      build,
      group,
      prebuiltModuleRuntimeGroup(root, contextMode, group),
      contextMode,
      "module-runtime-producer",
    );
  }
}

/** The Solid fork root the executor's bundles alias: the release's packaged kernel, or the workspace fork. */
function executorSolidPackageRoot(logicalVersion: string): string {
  if (packagedSolidKernel)
    return fileURLToPath(new URL("./runtime/solid-kernel/", import.meta.url));
  try {
    // `solid-js` resolves to the fork's `solid/src/index.ts`; its signals sibling lives two
    // directories above that source directory. In source mode this resolution starts from
    // the workspace package and remains the authority used by the test/runtime graph.
    return resolve(dirname(REQUIRE_FROM_EXECUTOR.resolve("solid-js")), "../..");
  } catch {
    throw new ModuleUnavailableError(
      logicalVersion,
      "package-unavailable",
      "executor Solid runtime is absent at serve time",
      { specifier: "solid-js" },
    );
  }
}

/**
 * Every group build's working directory, the executor's own. esbuild names each bundled input in a
 * comment relative to it, so a group's bytes follow the package layout, not where it was built.
 */
function runtimeGroupWorkingDirectory(): string {
  return dirname(fileURLToPath(import.meta.url));
}

/** Build group `group` into `moduleRoot`, writing exactly the paths the group owns. */
async function buildModuleRuntimeGroup(
  build: ModuleBundlerProvider["build"],
  group: ModuleRuntimeGroup,
  moduleRoot: string,
  contextMode: ModuleInvocationContextMode,
  logicalVersion: string,
): Promise<void> {
  if (group === "worker") await buildWorkerRuntime(build, moduleRoot, contextMode, logicalVersion);
  else if (group === "router") await buildWorkerRouter(build, moduleRoot);
  else if (group === "nf") {
    await buildWorkerLinkedRuntime(
      build,
      moduleRoot,
      executorSolidPackageRoot(logicalVersion),
      logicalVersion,
    );
  } else await buildWorkerUiAdapter(build, moduleRoot, logicalVersion);
}

/** The Worker runtime with its drizzle entries (one shared chunk), and the Solid server runtime. */
async function buildWorkerRuntime(
  build: ModuleBundlerProvider["build"],
  moduleRoot: string,
  contextMode: ModuleInvocationContextMode,
  logicalVersion: string,
): Promise<void> {
  await mkdir(dirname(join(moduleRoot, MODULE_RUNTIME_PATH)), { recursive: true });
  const emittedInsertPreparationPath = fileURLToPath(
    new URL("./module-insert-preparation.js", import.meta.url),
  );
  const sourceInsertPreparationPath = fileURLToPath(
    new URL("./module-insert-preparation.ts", import.meta.url),
  );
  const moduleInsertPreparationPath = (await pathExists(emittedInsertPreparationPath))
    ? emittedInsertPreparationPath
    : sourceInsertPreparationPath;
  const collectionSupportPath = async (
    emitted: string,
    source: string,
    specifier: string,
  ): Promise<string> => {
    const emittedPath = fileURLToPath(new URL(emitted, import.meta.url));
    if (await pathExists(emittedPath)) return emittedPath;
    try {
      return REQUIRE_FROM_EXECUTOR.resolve(source);
    } catch {
      throw new ModuleUnavailableError(
        logicalVersion,
        "package-unavailable",
        "collection runtime support is absent at serve time",
        { specifier },
      );
    }
  };
  const moduleCollectionRuntimePath = await collectionSupportPath(
    "./module-collection-runtime.js",
    "@karst/db/collection-runtime",
    MODULE_COLLECTION_RUNTIME_SPECIFIER,
  );
  // Each dialect is its own entry, so a Worker loads only the one of its host's engine.
  const moduleCollectionDialectPaths = new Map([
    [
      "postgres",
      await collectionSupportPath(
        "./module-collection-dialect-pg.js",
        "@karst/db/collection-dialect-pg",
        "host:collection-dialect-postgres",
      ),
    ],
    [
      "sqlite",
      await collectionSupportPath(
        "./module-collection-dialect-sqlite.js",
        "@karst/db/collection-dialect-sqlite",
        "host:collection-dialect-sqlite",
      ),
    ],
  ] as readonly (readonly [string, string])[]);
  if (!(await pathExists(moduleInsertPreparationPath))) {
    throw new ModuleUnavailableError(
      logicalVersion,
      "package-unavailable",
      "module insert preparation support is absent at serve time",
      { specifier: MODULE_INSERT_PREPARATION_SPECIFIER },
    );
  }
  const executorDirectory = dirname(fileURLToPath(import.meta.url));
  const workerEntries: Readonly<Record<string, string>> = Object.freeze({
    runtime: workerRuntimeSource(contextMode),
    ...Object.fromEntries(
      [...moduleCollectionDialectPaths.keys()].map((engine) => [
        `collection-dialect-${engine}`,
        `export { collectionDialect } from "host:collection-dialect-${engine}";\n`,
      ]),
    ),
    ...Object.fromEntries(
      [...AUTHORED_DRIZZLE_ORM_SPECIFIERS].map((specifier) => [
        workerDrizzleOrmOutput(specifier),
        `export * from ${JSON.stringify(specifier)};\n`,
      ]),
    ),
  });
  await build({
    absWorkingDir: runtimeGroupWorkingDirectory(),
    entryPoints: Object.keys(workerEntries).map((name) => ({
      in: `host-worker:${name}`,
      out: name,
    })),
    outdir: join(moduleRoot, "__karst"),
    splitting: true,
    chunkNames: "drizzle/chunk-[hash]",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    plugins: [
      {
        name: "module-database-support",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^host-worker:/ }, (args) => ({
            path: args.path.slice("host-worker:".length),
            namespace: "host-worker",
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: "host-worker" }, (args) => ({
            contents: workerEntries[args.path]!,
            resolveDir: executorDirectory,
            loader: "js",
          }));
          pluginBuild.onResolve({ filter: /^host:module-insert-preparation$/ }, () => ({
            path: moduleInsertPreparationPath,
          }));
          pluginBuild.onResolve({ filter: /^host:collection-runtime$/ }, () => ({
            path: moduleCollectionRuntimePath,
          }));
          pluginBuild.onResolve({ filter: /^host:collection-dialect-[a-z]+$/ }, (args) => ({
            path: moduleCollectionDialectPaths.get(
              args.path.slice("host:collection-dialect-".length),
            )!,
          }));
          // Every drizzle import, including released modules' `#drizzle-orm` ones, bundles the
          // same files, so the runtime and the authored entries share one chunk.
          pluginBuild.onResolve({ filter: /^#?drizzle-orm(?:\/.*)?$/ }, (args) => {
            const entry = RUNTIME_DRIZZLE_ORM_ENTRIES[args.path.replace(/^#/u, "")];
            if (entry === undefined) {
              throw new TypeError(
                `Worker runtime imports drizzle-orm entry ${args.path} outside its roster`,
              );
            }
            return { path: fileURLToPath(drizzleOrmModuleUrl(entry)) };
          });
        },
      },
    ],
    logLevel: "silent",
  });
  const solidPackageRoot = executorSolidPackageRoot(logicalVersion);
  await build({
    absWorkingDir: runtimeGroupWorkingDirectory(),
    stdin: {
      contents: [
        'export * from "solid-js";',
        'export * from "@solidjs/web";',
        // rc.13 Web reads this through internal; explicitly choose its binding over export-star ambiguity.
        'export { sharedConfig } from "solid-js/internal";',
        // Both stars export `heldRead` (Web's is a not-supported stub); compiled modules import it.
        'export { heldRead } from "solid-js";',
        'export * from "@solidjs/web/server-functions";',
        'export * from "@solidjs/web/storage";',
        'export { frameTransformDirectResult, renderServerComponent } from "@solidjs/web/frames";',
        'export { clearFlashCookie, getRequestEvent, getServerFunctionMetadata, getServerFunctionRPC, hasFlashCookie, isResponseEnvelope, isServer, isServerFunction, REVALIDATE_HEADER } from "@solidjs/web";',
      ].join("\n"),
      resolveDir: dirname(fileURLToPath(import.meta.url)),
      sourcefile: "solid-runtime.mjs",
      loader: "js",
    },
    outfile: join(moduleRoot, MODULE_SOLID_RUNTIME_PATH),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    // Match the native server renderer's Solid entry so component owners,
    // async boundaries and hydration serialization share one server context.
    // The fork's signals source tree retains its upstream package spelling.
    alias: {
      "solid-js": join(
        solidPackageRoot,
        "solid",
        "src",
        "server",
        `index.${packagedSolidKernel ? "js" : "ts"}`,
      ),
      "solid-js/internal": join(
        solidPackageRoot,
        "solid",
        "src",
        `internal.${packagedSolidKernel ? "js" : "ts"}`,
      ),
      "solid-js/internal/container-trace": join(
        solidPackageRoot,
        "solid",
        "src",
        "client",
        `container-trace.${packagedSolidKernel ? "js" : "ts"}`,
      ),
      "@solidjs/signals": join(
        solidPackageRoot,
        "signals",
        "src",
        `index.${packagedSolidKernel ? "js" : "ts"}`,
      ),
    },
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    plugins: packagedSolidKernel
      ? [
          solidProductionTokens,
          packagedServerKernelInternal(solidPackageRoot),
          kernelWebServer(solidPackageRoot, dirname(fileURLToPath(import.meta.url))),
        ]
      : [
          solidProductionTokens,
          kernelWebServer(solidPackageRoot, dirname(fileURLToPath(import.meta.url))),
        ],
    logLevel: "silent",
  });
}

/**
 * A UI-bearing image shares one Router instance between its server modules, UI modules and their
 * packages. The Router entries import Solid and Web from the Solid runtime, exactly as the
 * Worker's resolve hook redirects every such import. (Splitting Solid itself across entries
 * reorders its module cycle.)
 */
async function buildWorkerRouter(
  build: ModuleBundlerProvider["build"],
  moduleRoot: string,
): Promise<void> {
  const routerEntries: Readonly<Record<string, string>> = {
    router: UI_RENDER_ROUTER_ENTRY_SOURCE,
    "router-server": 'export * from "@solidjs/router/server";',
    "router-fs": 'export * from "@solidjs/router/fs";',
  };
  await build({
    absWorkingDir: runtimeGroupWorkingDirectory(),
    entryPoints: Object.keys(routerEntries).map((name) => ({
      in: `host-router:${name}`,
      out: name,
    })),
    outdir: join(moduleRoot, MODULE_SOLID_DIR),
    splitting: true,
    outExtension: { ".js": ".mjs" },
    chunkNames: "router-chunk-[hash]",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    plugins: [
      {
        name: "router-entries",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^(?:solid-js|@solidjs\/web)(?:\/.*)?$/ }, () => ({
            path: "./runtime.mjs",
            external: true,
          }));
          // Router `/fs` reads the file-routes plugin's generated flags module; Karst generates it.
          pluginBuild.onResolve({ filter: /^filesystem-routing\/flags$/ }, () => ({
            path: "flags",
            namespace: "file-route-flags",
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: "file-route-flags" }, () => ({
            contents: FILE_ROUTE_FLAGS_MODULE_SOURCE,
            loader: "js",
          }));
          pluginBuild.onResolve({ filter: /^host-router:/ }, (args) => ({
            path: args.path.slice("host-router:".length),
            namespace: "host-router",
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: "host-router" }, (args) => ({
            contents: routerEntries[args.path]!,
            resolveDir: dirname(fileURLToPath(import.meta.url)),
            loader: "js",
          }));
        },
      },
    ],
    logLevel: "silent",
  });
}

/** The render adapter without Solid: the Worker injects its one shared Solid instance. */
async function buildWorkerUiAdapter(
  build: ModuleBundlerProvider["build"],
  moduleRoot: string,
  logicalVersion: string,
): Promise<void> {
  // Installed releases ship the emitted entry beside the host bundle and no `.ts` sources.
  const emitted = fileURLToPath(new URL("./ui-render-worker-runtime.js", import.meta.url));
  let entry: string;
  if (await pathExists(emitted)) {
    entry = emitted;
  } else if (!import.meta.url.endsWith(".ts")) {
    // An installed host never falls back to a source checkout for executable material.
    throw new ModuleUnavailableError(
      logicalVersion,
      "package-unavailable",
      "UI render adapter is absent from the installed release",
      { specifier: "./ui-render-worker-runtime.js" },
    );
  } else {
    try {
      entry = REQUIRE_FROM_EXECUTOR.resolve("@karst/client-compiler/ui-render");
    } catch {
      throw new ModuleUnavailableError(
        logicalVersion,
        "package-unavailable",
        "UI render adapter is absent at serve time",
        { specifier: "./ui-render-worker-runtime.js" },
      );
    }
  }
  await build({
    absWorkingDir: runtimeGroupWorkingDirectory(),
    entryPoints: [entry],
    outfile: join(moduleRoot, MODULE_UI_RENDER_PATH),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    plugins: [
      {
        name: "ui-render-adapter-without-solid",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^(?:solid-js|@solidjs\/)/ }, (args) => ({
            errors: [
              { text: `the render adapter must not import ${args.path}; Solid is injected` },
            ],
          }));
        },
      },
    ],
    logLevel: "silent",
  });
}

/**
 * One program server successor message, parsed once: its record, carried units and
 * `binding.server.program`. A malformed message, or one without the program binding, refuses
 * KST_EXECUTION_UNIT_UNDECODABLE; every refusal is the executor's own.
 */
function parseProgramSuccessor(bytes: Uint8Array): ParsedServerSuccessor & {
  readonly program: NonNullable<ParsedServerSuccessor["binding"]["program"]>;
} {
  let parsed: ParsedServerSuccessor;
  try {
    parsed = parseServerSuccessor(bytes);
  } catch (error) {
    throw codedSuccessorError(error);
  }
  const program = parsed.binding.program;
  if (program === undefined)
    throw codedSuccessorError(new NfUnitError(nfUnitDiagnostic("malformed", "binding.program")));
  return Object.freeze({ ...parsed, program });
}

/** A successor refusal (KST_EXECUTION_UNIT_UNDECODABLE, KST_HISTORY_INTEGRITY_FAILED, KST_SERVER_SUCCESSOR_BASIS_MISMATCH) as an executor refusal with its own coded fields. */
function codedSuccessorError(error: unknown): unknown {
  if (error instanceof NfUnitError) {
    const { diagnostic } = error;
    return executorRefusal(
      Object.assign(new Error(error.message), {
        name: "NfUnitError",
        code: diagnostic.code,
        fault: diagnostic.fault,
        reason: diagnostic.reason,
        field: diagnostic.field,
        repair: diagnostic.repair,
      }),
    );
  }
  return typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string"
    ? executorRefusal(error)
    : error;
}

/** The program half of the server binding, as the Worker admits it. */
function programBindingOf(
  parsed: ReturnType<typeof parseProgramSuccessor>,
): ProgramServerActivationBinding {
  return Object.freeze({
    sourceReleaseImageId: parsed.binding.sourceReleaseImageId,
    acceptedSelector: parsed.binding.acceptedSelector,
    programRevisionId: parsed.program.programRevisionId,
    activationId: parsed.program.activationId,
    querySources: parsed.program.querySources,
  });
}

/** The refusal of a call the Worker answered stale: the code an interpreted update's uses (D7). */
function staleRefusalOf(invocation: PendingInvocation, version: string): Error {
  const call = invocation.call;
  if (call === undefined) {
    return new ModuleUnavailableError(
      version,
      "route-not-loaded",
      "the Worker answered a request it cannot refuse as stale",
    );
  }
  return staleCallRefusal(call);
}

/**
 * Tell the provisional update's owner it ended. A throwing callback cannot undo the end or fail
 * the activation or crash retirement that reported it; it is logged.
 */
function notifyEnded(
  provisional: Pick<ProvisionalState, "imageKey" | "onEnded">,
  reason: ProvisionalEndReason,
  activationImageKey?: string,
): void {
  try {
    if (activationImageKey === undefined) provisional.onEnded(provisional.imageKey, reason);
    else provisional.onEnded(provisional.imageKey, reason, activationImageKey);
  } catch (error) {
    console.error("provisional update onEnded callback threw", error);
  }
}

/** Count and mark a published image's interpreted state reset (KST_SERVER_STATE_RESET), if any. */
function reportStateReset(imageKey: string, stateReset: InterpretedStateReset | undefined): void {
  if (stateReset === undefined) return;
  workCount("server-host.interpreted-update.state-reset");
  workMark("server-host.interpreted-state-reset", {
    imageId: imageKey,
    reason: stateReset.reason,
    previousRecordId: stateReset.repair.params.previousRecordId,
    nextRecordId: stateReset.repair.params.nextRecordId,
  });
}

/** Set `key`'s provisional alias state on `loaded`; an `aborted` key's calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED. */
function markProvisional(
  loaded: LoadedVersion,
  key: string,
  provisional: "applied" | "aborted",
): void {
  const alias = loaded.aliases.get(key);
  if (alias !== undefined) loaded.aliases.set(key, Object.freeze({ ...alias, provisional }));
}

/** Mark `generation` committing (an activation publishes or discards it); answers the settle. */
function beginCommitting(generation: ProvisionalGeneration): () => void {
  let release!: () => void;
  const committing = new Promise<void>((resolve) => {
    release = resolve;
  });
  generation.committing = committing;
  return () => {
    if (generation.committing === committing) generation.committing = undefined;
    release();
  };
}

/** Tell the provisional update's owner that `imageKey`'s activation committed it; as {@link notifyEnded}. */
function notifyCommitted(
  provisional: Pick<ProvisionalState, "imageKey" | "onCommitted">,
  imageKey: string,
): void {
  try {
    provisional.onCommitted?.(provisional.imageKey, imageKey);
  } catch (error) {
    console.error("provisional update onCommitted callback threw", error);
  }
}

/** KST_SERVER_OPERATION_IDENTITY_REFUSED for a route call, KST_HTTP_HANDLER_SUPERSEDED for an HTTP entry: the call runs nothing. */
function staleCallRefusal(call: NonNullable<PendingInvocation["call"]>): Error {
  return executorRefusal(
    call.type === "invoke"
      ? staleInterpretedRouteError(call.id)
      : staleInterpretedHttpEntryError(call.method, call.path),
  );
}

/** A program payload's alias rows: each image the generation serves and its execution revision. */
function aliasRowsOf(loaded: LoadedVersion): readonly (readonly [string, number])[] {
  // A provisional key, applied or aborted, is no image a program binds.
  return [...loaded.aliases]
    .filter(([, alias]) => alias.provisional === undefined)
    .map(([imageKey, alias]) => [imageKey, alias.revision] as const);
}

function programActivationOf(record: ProgramActivationRecord): ProgramServerActivation {
  return Object.freeze({
    activationId: record.activationId,
    programRevisionId: record.programRevisionId,
    programInstanceId: record.programInstanceId,
    sourceReleaseImageId: record.sourceReleaseImageId,
    pinnedReleaseImageId: record.pinnedReleaseImageId,
    binding: record.binding,
    recordId: record.recordId,
    entryIds: Object.freeze([...record.entryIds]),
    querySourceIds: Object.freeze([...record.nativeQuerySources.keys()]),
  });
}

function invocationDeadlineError(deadlineMs: number): Error {
  return executorRefusal(
    Object.assign(new Error(`module invocation exceeded deadlineMs=${deadlineMs}`), {
      name: "ModuleDeadlineError",
      code: "KST_SERVER_DEADLINE_EXCEEDED" as const,
      fault: "user" as const,
    }),
  );
}

/** What a {@link ModuleExecutor} request with a `timeoutMs` resolves to when it timed out. */
const REQUEST_TIMED_OUT: unique symbol = Symbol("request-timed-out");

function clearInvocationWatchdog(invocation: PendingInvocation): void {
  if (invocation.watchdogTimer !== undefined) {
    clearTimeout(invocation.watchdogTimer);
    invocation.watchdogTimer = undefined;
  }
  if (invocation.semanticDeadlineTimer !== undefined) {
    clearTimeout(invocation.semanticDeadlineTimer);
    invocation.semanticDeadlineTimer = undefined;
  }
  invocation.detachAbort?.();
  invocation.detachAbort = undefined;
}

function workerRuntimeSource(contextMode: ModuleInvocationContextMode): string {
  return String.raw`
import { AsyncLocalStorage } from "node:async_hooks";
import {
  isAnyArrayBuffer, isArrayBufferView, isMap, isNativeError, isPromise, isProxy, isSet, isWeakMap, isWeakSet,
} from "node:util/types";
import {
  Column,
  Name,
  Param,
  Placeholder,
  SQL,
  StringChunk,
  Table,
  chunkKindOf,
  DrizzleQueryError,
  eq,
  getTableColumns,
  getTableName,
  is,
  isSQLWrapper,
  isTable,
  noopDecoder,
  noopEncoder,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import {
  PgBoolean,
  PgDoublePrecision,
  PgJsonb,
  PgSmallInt,
  PgTable,
  PgText,
  PgTimestamp,
  PgTimestampString,
  PgUUID,
} from "drizzle-orm/pg-core";
import * as drizzleRootNamespace from "drizzle-orm";
import * as drizzlePgCoreNamespace from "drizzle-orm/pg-core";
import * as drizzlePgProxyNamespace from "drizzle-orm/pg-proxy";
import { prepareInsertRow, validate, writeValueRepair } from "host:module-insert-preparation";
export { createTransportQuery } from "host:module-insert-preparation";
import { installPreparedCollectionDatabase, prepareCollectionDatabaseInstall, setCollectionDrizzle } from "host:collection-runtime";
export { aggregate, collection, count, create, createMany, distinct, find, findById, findOne, relationshipOptions, remove, removeMany, transaction, update, updateMany, drizzle as collectionDrizzle } from "host:collection-runtime";

// Authored modules share this runtime's one drizzle instance. Freeze every exported
// drizzle function, and every drizzle class with its superclasses, before any authored module
// loads, so authored code can neither patch the dialect and builders that derive a packet's reach
// nor replace a helper. Drizzle classes carry their own entityKind; the walk stops at the first
// ancestor without one (Error), which belongs to the realm. Drizzle defines a class's chunk
// kind on its prototype at first use, which a frozen prototype refuses, so each class resolves it
// first.
// The dialect writes these shared chunks into SQL directly, past the snapshot, so they freeze too.
// Other exported data stays writable: Drizzle assigns to some of it at run time, and it holds no
// SQL text.
Object.freeze(drizzleRootNamespace.commonStringChunks);
for (const chunk of Object.values(drizzleRootNamespace.commonStringChunks)) Object.freeze(chunk);
function freezeDrizzleNamespace(namespace) {
  for (const value of Object.values(namespace)) {
    if (typeof value !== "function") continue;
    Object.freeze(value);
    for (let current = value; typeof current === "function" &&
      Object.hasOwn(current, drizzleRootNamespace.entityKind); current = Object.getPrototypeOf(current)) {
      chunkKindOf(Object.create(current.prototype));
      Object.freeze(current);
      Object.freeze(current.prototype);
    }
  }
}
for (const namespace of [drizzleRootNamespace, drizzlePgCoreNamespace, drizzlePgProxyNamespace]) {
  freezeDrizzleNamespace(namespace);
}

const browserExplicit = ${JSON.stringify(contextMode === "explicit-browser")};
const contexts = browserExplicit ? null : new AsyncLocalStorage();
// Node: names the request whose ESM response body a host read pulls, so a callback a pull
// schedules after the handler returned is attributed to it; it grants nothing.
const requestBodyReads = browserExplicit ? null : new AsyncLocalStorage();
const databaseExecutions = browserExplicit ? null : new AsyncLocalStorage();
const builderBindings = new WeakMap();
const cteBindings = new WeakMap();
const cteFieldBindings = new WeakMap();
const privateDecodeIdentity = Object.freeze((value) => value);
const privateEncodeIdentity = Object.freeze((value) => value);
const privateNoopDecoder = Object.freeze({ mapFromDriverValue: privateDecodeIdentity });
const privateNoopEncoder = Object.freeze({ mapToDriverValue: privateEncodeIdentity });
const privateNumberDecoder = Object.freeze({ mapFromDriverValue: Number });
const privateStringDecoder = Object.freeze({ mapFromDriverValue: String });
const protectedSchemaGetters = new WeakMap();
const identityDecoderSource = Function.prototype.toString.call(noopDecoder.mapFromDriverValue);
const identityEncoderSource = Function.prototype.toString.call(noopEncoder.mapToDriverValue);
let bridge;
let runtimeVersion;
let collectionSchema;
let collectionEngine;
let authRequiresAccess = false;
const invocationAccessRefusals = new WeakSet();
const invocationTokens = new WeakSet();
const authoredThrowMessages = new WeakMap();
const authoredClassPrototypes = new WeakSet();
let authoredClassesRegistered = false;
let currentBrowserInvocation;
let invocationEventHandoff;
// Browser mode: the request each error that left an authored frame is reported against, keyed
// by the error, so an engine that rethrows it later (an event listener's throw) or reports several
// (two listeners) still finds each. A thrown primitive cannot be a key; it keeps one slot.
const escapedInvocations = new WeakMap();
let escapedPrimitive;

// Records \`error\` leaving an authored frame or \`withInvocation\`. Frames record innermost
// first, so the outermost frame the error crossed wins; one with no request keeps an inner
// frame's.
function recordEscape(error, token) {
  if ((typeof error === "object" && error !== null) || typeof error === "function") {
    if (token !== undefined || !escapedInvocations.has(error)) escapedInvocations.set(error, token);
  } else if (token !== undefined || !Object.is(escapedPrimitive?.error, error)) {
    escapedPrimitive = { error, token };
  }
}

// Publication calls this after each top-level class declaration of an emitted module, never for
// a package's class. Only a registered prototype may stand between a marked throw and
// Error.prototype, so a library Error subclass (a raw database error) stays unmarked.
export function registerAuthoredClass(constructor) {
  authoredClassPrototypes.add(constructor.prototype);
  authoredClassesRegistered = true;
}

// Publication calls this at an authored throw site. Return exactly the same
// value so catch/rethrow identity and native control flow remain unchanged.
// Coded capability failures stay on their existing diagnostic path.
export function markAuthoredThrow(value) {
  if (typeof value !== "object" || value === null) return value;
  authoredThrowMessages.delete(value);
  if (isProxy(value)) return value;
  try {
    if (!isNativeError(value)) return value;
    // Registered prototypes are class prototypes, never proxies, so this walk runs no trap.
    let prototype = Object.getPrototypeOf(value);
    while (authoredClassPrototypes.has(prototype)) prototype = Object.getPrototypeOf(prototype);
    if (prototype !== Error.prototype) return value;
    // An own key holding undefined (a declared optional field \`code?: string\`) counts as absent.
    if (["code", "fault", "repair", "thrown"].some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined && !("value" in descriptor && descriptor.value === undefined);
    })) return value;
    const message = Object.getOwnPropertyDescriptor(value, "message");
    if (message === undefined || !("value" in message) || typeof message.value !== "string") return value;
    // The display the interpreter renders: \`name: message\`, the name an own string data property.
    const nameDescriptor = Object.getOwnPropertyDescriptor(value, "name");
    const name = nameDescriptor !== undefined && "value" in nameDescriptor &&
      typeof nameDescriptor.value === "string" && nameDescriptor.value.length > 0
      ? nameDescriptor.value : "Error";
    authoredThrowMessages.set(value, (message.value.length > 0 ? name + ": " + message.value : name).slice(0, 4096));
  } catch {}
  return value;
}

export function readAuthoredThrow(value) {
  return typeof value === "object" && value !== null ? authoredThrowMessages.get(value) : undefined;
}

const cloneValue = globalThis.structuredClone;

function childPath(path, key, array) {
  return array ? path + "[" + key + "]"
    : /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? path + "." + key : path + "[" + JSON.stringify(key) + "]";
}

function ownDataEntries(value) {
  const entries = [];
  for (const key of Object.keys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) entries.push([key, descriptor.value]);
  }
  return entries;
}

// The name of a built-in's constructor (\`Response\`), else \`<name> instance\`.
function constructedType(value) {
  const constructor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(value) ?? {}, "constructor")?.value;
  const name = typeof constructor === "function" ? Object.getOwnPropertyDescriptor(constructor, "name")?.value : undefined;
  if (typeof name !== "string" || name === "") return "object";
  return Object.getOwnPropertyDescriptor(globalThis, name)?.value === constructor ? name : name + " instance";
}

// The first value in a server function's result that structured cloning cannot carry as it is,
// as { path, type } (path \`result.totals\`): an authored-class instance, which cloning would hand
// the host as plain data, and unless \`instancesOnly\`, what cloning refuses: a function, symbol,
// Promise (a missing \`await\`), WeakMap, WeakSet or proxy, and else the deepest value whose own
// clone fails (a host object such as a Response). A Map or Set is itself the value, as the host's
// transport check reports it. The walk covers own enumerable data properties (array elements
// included), in key order; it reads no accessor, though cloning would. Binary data holds no object.
export function untransportableResultValue(root, instancesOnly) {
  if (instancesOnly && !authoredClassesRegistered) return undefined;
  const seen = new Set();
  const pending = [[root, "result"]];
  while (pending.length > 0) {
    const [value, path] = pending.pop();
    if (typeof value === "function" || typeof value === "symbol") {
      if (!instancesOnly) return { path, type: typeof value };
      continue;
    }
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    if (isProxy(value)) {
      if (!instancesOnly) return { path, type: "Proxy" };
      continue;
    }
    if (isArrayBufferView(value) || isAnyArrayBuffer(value)) continue;
    seen.add(value);
    if (!instancesOnly) {
      if (isPromise(value)) return { path, type: "Promise" };
      if (isWeakMap(value)) return { path, type: "WeakMap" };
      if (isWeakSet(value)) return { path, type: "WeakSet" };
    }
    const prototype = Object.getPrototypeOf(value);
    if (authoredClassPrototypes.has(prototype)) {
      const name = Object.getOwnPropertyDescriptor(
        Object.getOwnPropertyDescriptor(prototype, "constructor")?.value ?? {}, "name")?.value;
      return { path, type: (typeof name === "string" && name !== "" ? name : "class") + " instance" };
    }
    if (isMap(value)) return { path, type: "Map" };
    if (isSet(value)) return { path, type: "Set" };
    const array = Array.isArray(value);
    const entries = ownDataEntries(value);
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      pending.push([entries[index][1], childPath(path, entries[index][0], array)]);
    }
  }
  return instancesOnly ? undefined : uncloneableValue(root);
}

// The deepest value under \`root\` that cloning refuses while each of its own data values clones,
// found by cloning down the failing branch; undefined when \`root\` clones.
function uncloneableValue(root) {
  const clones = (value) => {
    try {
      cloneValue(value);
      return true;
    } catch {
      return false;
    }
  };
  if (clones(root)) return undefined;
  const seen = new Set();
  let value = root;
  let path = "result";
  for (;;) {
    seen.add(value);
    const array = Array.isArray(value);
    const failing = ownDataEntries(value).find(([, child]) =>
      typeof child === "object" && child !== null && !seen.has(child) && !clones(child));
    if (failing === undefined) return { path, type: constructedType(value) };
    path = childPath(path, failing[0], array);
    value = failing[1];
  }
}

function contextUnavailableFault() {
  const error = new Error("capability is unavailable outside an active module request");
  error.name = "ModuleContextUnavailableError";
  error.code = "KST_CAPABILITY_USED_OUTSIDE_REQUEST";
  error.fault = "user";
  return error;
}

function contextOf() {
  return browserExplicit ? currentBrowserInvocation : contexts.getStore();
}

// With auth enabled, an invocation with no \`access\` runs nothing, so a path that misses it cannot read
// every row. With auth disabled the context holds none, and the collection compile adds nothing.
function invocationAccess(access) {
  if (!authRequiresAccess) return undefined;
  if (access !== undefined) return access;
  const error = Object.assign(new Error("KST_WORKER_INVOCATION_ACCESS_MISSING: auth is enabled and this invocation names no caller"), {
    name: "ModuleInvocationAccessError",
    code: "KST_WORKER_INVOCATION_ACCESS_MISSING",
    fault: "system",
    repair: { id: "report-system-fault", params: { reason: "invocation-without-access" } },
  });
  invocationAccessRefusals.add(error);
  throw error;
}

export function isInvocationAccessRefusal(error) {
  return invocationAccessRefusals.has(error);
}

export function createInvocationToken(
  requestId, currentUserAvailable, currentUser, access, isActive, insertPreparation, databaseScope,
  hostRequestId,
) {
  if (!browserExplicit || !Number.isSafeInteger(requestId) || typeof isActive !== "function") {
    throw contextUnavailableFault();
  }
  const token = Object.freeze({
    requestId, currentUserAvailable, currentUser, access: invocationAccess(access), isActive,
    insertPreparation, databaseScope, hostRequestId,
  });
  invocationTokens.add(token);
  return token;
}

/**
 * Browser mode: a token runs code while it is admitted, \`isAdmitted\` when it carries one (a
 * retained stream frame's token), otherwise \`isActive\`. Capability gates check \`isActive\` only.
 */
function admitted(token) {
  return token.isAdmitted === undefined ? token.isActive(token.requestId) : token.isAdmitted(token.requestId);
}

/** Emitted browser functions capture this at entry and retain it across native awaits. */
export function captureInvocation() {
  const token = contextOf();
  if (browserExplicit && token !== undefined && !admitted(token)) {
    throw contextUnavailableFault();
  }
  return token;
}

/** A synchronous call boundary only: never leave a mutable slot set across a promise. */
export function withInvocation(token, run) {
  if (typeof run !== "function") throw new TypeError("invocation handoff requires a function");
  if (!browserExplicit) return token === undefined ? run() : contexts.run(token, run);
  const previous = currentBrowserInvocation;
  try {
    if (token !== undefined && (!invocationTokens.has(token) || !admitted(token))) {
      throw contextUnavailableFault();
    }
    currentBrowserInvocation = token;
    try {
      return invocationEventHandoff === undefined
        ? run()
        : invocationEventHandoff(token, run);
    } finally {
      currentBrowserInvocation = previous;
    }
  } catch (error) {
    // An error leaving a request's handoff left code run for that request; an enclosing frame
    // the error also leaves records later and wins. A handoff with no token names none.
    if (token !== undefined) recordEscape(error, token);
    throw error;
  }
}

// A frame is one call of an emitted function (authoring/src/browser-invocation-context.ts). It
// enters its request at entry and after each resumption, and puts the slot's previous value back
// before each suspension and at exit. Only frames and withInvocation set the slot, and each puts
// it back, so at a task or microtask boundary the slot is empty.
let invocationEventSlot;

export function installInvocationEventSlot(slot) {
  if (!browserExplicit || invocationEventSlot !== undefined || typeof slot?.enter !== "function" ||
      typeof slot.leave !== "function" || typeof slot.current !== "function") {
    throw new Error("invocation event slot is unavailable");
  }
  invocationEventSlot = slot;
}

function enterFrame(frame) {
  frame.savedToken = currentBrowserInvocation;
  frame.savedEvent = invocationEventSlot === undefined ? undefined : invocationEventSlot.enter(frame.token);
  currentBrowserInvocation = frame.token;
  frame.inside = true;
}

// A frame that cannot enter its request refuses as withInvocation does: with no frame around it
// (a late timer of an ended request), the refusal names that request, so the Worker keeps serving.
function frameRefusal(token) {
  const error = contextUnavailableFault();
  if (currentBrowserInvocation === undefined && token !== undefined) recordEscape(error, token);
  return error;
}

/**
 * A frame's request (\`token\`, its authority) is the caller's; with none current, a scheduled
 * callback (\`scheduled\` 1) takes the request of the frame that scheduled it, and any other frame
 * runs with none. \`attribution\` only names the request an uncaught throw is reported against: the
 * frame's request, else the enclosing frame's attribution. Both are fixed when the frame opens and
 * never written again: a resumption re-enters the same request.
 */
export function enterInvocation(captured, outer, scheduled) {
  if (!browserExplicit) throw contextUnavailableFault();
  const token = captured ?? (scheduled === 1 ? outer?.token : undefined);
  if (token !== undefined && (!invocationTokens.has(token) || !admitted(token))) {
    throw frameRefusal(token);
  }
  const frame = {
    token, attribution: token ?? outer?.attribution, inside: false, savedToken: undefined,
    savedEvent: undefined,
  };
  enterFrame(frame);
  return frame;
}

export function suspendInvocation(frame, value) {
  if (frame.inside) {
    frame.inside = false;
    currentBrowserInvocation = frame.savedToken;
    if (invocationEventSlot !== undefined) invocationEventSlot.leave(frame.savedEvent);
    frame.savedToken = undefined;
    frame.savedEvent = undefined;
  }
  return value;
}

export function exitInvocation(frame) {
  suspendInvocation(frame, undefined);
}

export function resumeInvocation(frame, value) {
  if (frame.inside) return value;
  if (currentBrowserInvocation !== undefined ||
      (invocationEventSlot !== undefined && invocationEventSlot.current() !== undefined)) {
    // An async continuation runs from an empty stack, where no frame can be open: a request is
    // still set only if some frame suspended without leaving. Clear it and fail loudly.
    // COMMENT (false positive): \`await\` can also throw synchronously after its suspend, when
    // PromiseResolve reads a throwing \`constructor\` getter on the awaited promise. The \`catch\`
    // or \`finally\` that resumes then runs on the caller's stack, finds the caller's request,
    // and throws InvocationLeakError in place of the original error, clearing the caller's slot.
    // Nothing crosses requests: the caller loses its request.
    currentBrowserInvocation = undefined;
    if (invocationEventSlot !== undefined) invocationEventSlot.leave(undefined);
    throw Object.assign(new Error("browser invocation slot was still set at an async resumption"), {
      name: "InvocationLeakError",
    });
  }
  if (frame.token !== undefined && !admitted(frame.token)) throw frameRefusal(frame.token);
  enterFrame(frame);
  return value;
}

// An error leaving a frame: authored code threw it, so if nothing catches it, it floats with the
// attribution of the outermost frame it left, or with no request when that has none (module-load
// code), and never ends the Worker. Node attributes the same throw through AsyncLocalStorage.
export function escapeInvocation(frame, error) {
  if (frame.inside) recordEscape(error, frame.attribution);
}

// A literal underlying source of \`new ReadableStream\` (authoring/src/browser-invocation-context.ts).
// Its callbacks run as the request that called them, else as the request of the last call: the
// constructing request for \`start\` and the first \`pull\`, then the reader's. A \`pull\` the
// stream starts from a job follows the previous one, as AsyncLocalStorage carries it through the
// previous pull's promise. A request that ended is not entered: the callback runs with none.
export function streamSourceInvocation(source) {
  if (!browserExplicit) throw contextUnavailableFault();
  let last = currentBrowserInvocation;
  const wrapped = {};
  // The members the constructor reads, in its order.
  for (const key of ["autoAllocateChunkSize", "cancel", "pull", "start", "type"]) {
    const member = source[key];
    if (member === undefined) continue;
    if (typeof member !== "function" || key === "autoAllocateChunkSize" || key === "type") {
      wrapped[key] = member;
      continue;
    }
    wrapped[key] = (...args) => {
      if (currentBrowserInvocation !== undefined) last = currentBrowserInvocation;
      const token = last !== undefined && admitted(last) ? last : undefined;
      return withInvocation(token, () => Reflect.apply(member, source, args));
    };
  }
  return wrapped;
}

// GetIterator(iterable, async), then a wrapper that leaves the frame after each next() and
// return() call, before the engine awaits its result. A wrapped iterator without return keeps
// none, so a break awaits nothing, as natively.
export function forAwaitInvocation(frame, iterable) {
  const asyncMethod = iterable === null || iterable === undefined ? undefined : iterable[Symbol.asyncIterator];
  let iterator;
  if (asyncMethod !== null && asyncMethod !== undefined) {
    iterator = Reflect.apply(asyncMethod, iterable, []);
    if (Object(iterator) !== iterator) throw new TypeError("Result of the Symbol.asyncIterator method is not an object");
  } else {
    const syncMethod = iterable === null || iterable === undefined ? undefined : iterable[Symbol.iterator];
    if (typeof syncMethod !== "function") throw new TypeError("object is not async iterable");
    iterator = asyncFromSyncIterator(Reflect.apply(syncMethod, iterable, []));
  }
  const next = iterator.next;
  const wrapper = {
    [Symbol.asyncIterator]() { return wrapper; },
    next() {
      const result = Reflect.apply(next, iterator, []);
      suspendInvocation(frame, undefined);
      return result;
    },
    get return() {
      const close = iterator.return;
      if (close === null || close === undefined) return undefined;
      return (value) => {
        const result = Reflect.apply(close, iterator, [value]);
        suspendInvocation(frame, undefined);
        return result;
      };
    },
  };
  return wrapper;
}

function asyncFromSyncIterator(sync) {
  const next = sync.next;
  const step = (result, close) => {
    if (Object(result) !== result) throw new TypeError("iterator result is not an object");
    const done = Boolean(result.done);
    return Promise.resolve(result.value).then((value) => ({ value, done }), (error) => {
      if (!done && close) {
        try { sync.return?.(); } catch {}
      }
      throw error;
    });
  };
  return {
    next() {
      try { return step(Reflect.apply(next, sync, []), true); } catch (error) { return Promise.reject(error); }
    },
    return(value) {
      try {
        const close = sync.return;
        if (close === null || close === undefined) return Promise.resolve({ value, done: true });
        return step(Reflect.apply(close, sync, [value]), false);
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}

/**
 * The invocation an uncaught exception came from, when authored code raised it there:
 * \`{ hostRequestId }\` (undefined when no request was current), else undefined. Node runs the
 * listener in the async context the throwing callback was scheduled in: an invocation's, or a read
 * of its ESM response body. Browser mode has no async context and looks the error up among those
 * that left an authored frame. A thrown primitive no frame recorded last floats with no request:
 * only authored code throws one, since every Karst fault is an object.
 */
export function uncaughtInvocationOf(error) {
  if (!browserExplicit) {
    const state = contexts.getStore() ?? requestBodyReads.getStore();
    return state === undefined ? undefined : { hostRequestId: state.hostRequestId };
  }
  if ((typeof error === "object" && error !== null) || typeof error === "function") {
    return escapedInvocations.has(error)
      ? { hostRequestId: escapedInvocations.get(error)?.hostRequestId }
      : undefined;
  }
  const escaped = escapedPrimitive;
  escapedPrimitive = undefined;
  const recorded = escaped !== undefined && Object.is(escaped.error, error);
  return { hostRequestId: recorded ? escaped.token?.hostRequestId : undefined };
}

/** Node: \`run\` as a read of a request's ESM response body (\`uncaughtInvocationOf\`). */
export function runRequestBodyRead(hostRequestId, run) {
  return browserExplicit ? run() : requestBodyReads.run({ hostRequestId }, run);
}

export function installInvocationEventHandoff(handoff) {
  if (!browserExplicit || invocationEventHandoff !== undefined || typeof handoff !== "function") {
    throw new Error("invocation event handoff is unavailable");
  }
  invocationEventHandoff = handoff;
}

function runDatabaseExecution(state, run) {
  return browserExplicit ? run() : databaseExecutions.run(state, run);
}

function freezeAliasableSchemaObject(value) {
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) continue;
    const captured = descriptor.value;
    const get = () => captured;
    protectedSchemaGetters.set(get, captured);
    Object.defineProperty(value, key, {
      get,
      enumerable: descriptor.enumerable,
      configurable: false,
    });
  }
  Object.freeze(value);
}

// The bootstrap installs the image's collection schema once, after its import permit. The answer,
// which only the bootstrap holds, prepares a later schema's database (\`prepare\`: checks and
// builds, installs nothing), makes a prepared one current (\`replace\`: assignments only), for a
// Worker schema revision, and answers the installed one (\`current\`), which an abort of a
// provisional schema replaces back. A second install refuses, so authored code cannot install a schema.
export function installAuthorizedCollectionDatabase(schema, tables, entities, dialect) {
  if (collectionSchema !== undefined) throw databaseTransportFault("collection projection is malformed");
  for (const namespace of dialect.drizzleNamespaces ?? []) freezeDrizzleNamespace(namespace);
  const outsideTransaction = () => { throw databaseTransportFault("collection port requires its operation transaction"); };
  // Schema-free: one drizzle facade and one port for every schema this Worker runs.
  const drizzle = dialect.engine === "sqlite" ? sqliteRefusedDrizzle() : createDatabase(["db"]);
  const port = {
    transaction(run) { return runCollectionOperation((state) => run(collectionInvocationPort(state))); },
    group: runDatabaseTransaction,
    validateCreate: validateCollectionCreate,
    query: outsideTransaction, insert: outsideTransaction, insertMany: outsideTransaction,
    update: outsideTransaction, remove: outsideTransaction,
  };
  const prepare = (schema, tables, entities) => {
    if (typeof schema !== "object" || schema === null || typeof schema.generation !== "string" ||
        typeof tables !== "object" || tables === null) {
      throw databaseTransportFault("collection projection is malformed");
    }
    for (const [name, definition] of Object.entries(schema.collections)) {
      const table = Object.hasOwn(tables, name) ? tables[name] : undefined;
      if (!isTable(table) || definition.physicalTable !== "public." + getTableName(table)) {
        throw databaseTransportFault("generated collection table disagrees with projection");
      }
      const actual = getTableColumns(table);
      const expected = definition.fields;
      if (Object.keys(actual).length !== Object.keys(expected).length ||
          Object.entries(expected).some(([field, fact]) =>
            !is(actual[field], Column) || actual[field].name !== fact.physicalName)) {
        throw databaseTransportFault("generated collection columns disagree with projection");
      }
      for (const column of Object.values(actual)) {
        if (column.config !== undefined && typeof column.config === "object") Object.freeze(column.config);
        freezeAliasableSchemaObject(column);
      }
      Object.freeze(actual);
      // Drizzle aliases substitute table/column values through Proxy get traps.
      // Read-only data descriptors would make those traps violate JS invariants.
      freezeAliasableSchemaObject(table);
    }
    return Object.freeze({
      schema,
      database: prepareCollectionDatabaseInstall({ schema, entities, tables, dialect, accessContext: collectionAccessContext, drizzle, port }),
    });
  };
  let installed;
  const replace = (prepared) => {
    collectionSchema = prepared.schema;
    collectionEngine = dialect.engine;
    installPreparedCollectionDatabase(prepared.database);
    installed = prepared;
  };
  replace(prepare(schema, tables, entities));
  return Object.freeze({ prepare, replace, current: () => installed });
}

function activeCollectionContext(requestId, explicitState) {
  const state = browserExplicit ? explicitState : contextOf();
  if (state === undefined || state.requestId !== requestId || !state.isActive(requestId)) {
    const error = new Error("collection operation is unavailable outside its active request");
    error.name = "ModuleContextUnavailableError";
    error.code = "KST_CAPABILITY_USED_OUTSIDE_REQUEST";
    error.fault = "user";
    throw error;
  }
  return state;
}

// Outside an active invocation this refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST: it never answers "off" for a retained callback.
function collectionAccessContext() {
  const state = contextOf();
  if (state === undefined) activeCollectionContext(-1, state);
  activeCollectionContext(state.requestId, state);
  if (state.systemExtent?.open === true) return "off";
  return state.access === undefined ? "off" : state.access.context;
}

function validateCollectionCreate(collection, data, explicitState) {
  const state = explicitState ?? contextOf();
  if (state === undefined) activeCollectionContext(-1, state);
  activeCollectionContext(state.requestId, state);
  refuseQueryWrite(state.requestId, "a database write (insert " + collection.entity + ")");
  const context = state.insertPreparation?.contexts?.[collection.physicalTable];
  if (context === undefined) throw undeclaredWriteRefusal(collection.entity);
  const checked = validate(context.entity, "insert", data);
  if (checked.ok) return undefined;
  const diagnostic = checked.diagnostics[0];
  if (diagnostic.fault !== "user") throw databaseTransportFault("insert validation context is invalid");
  return { code: diagnostic.code, fault: diagnostic.fault, message: diagnostic.message };
}

function physicalCollectionReach(reach) {
  const names = (entities) => entities.map((entity) => {
    const matches = Object.values(collectionSchema.collections).filter((row) => row.entity === entity);
    if (matches.length !== 1) throw databaseTransportFault("collection reach has no exact physical table");
    return matches[0].physicalTable;
  }).sort();
  return Object.freeze({ reads: Object.freeze(names(reach.reads)), writes: Object.freeze(names(reach.writes)) });
}

// One invocation's database work runs in order: a collection operation holds
// the queue for its whole duration, so no other statement of the invocation
// can land inside its host savepoint. An authored transaction holds its parent's
// queue for its callback, and the callback's work runs on the transaction's own
// queue, keyed by its scope: on the parent's it would wait for itself. Idle work
// starts synchronously, as an unqueued capability call does.
const databaseWorkQueues = new Map();

function databaseQueueKey(state) {
  return state.databaseScope ?? state.requestId;
}

function serializedDatabaseWork(key, work) {
  let queue = databaseWorkQueues.get(key);
  const idle = queue === undefined;
  if (idle) {
    queue = { tail: undefined, pending: 0 };
    databaseWorkQueues.set(key, queue);
  }
  const current = queue;
  current.pending += 1;
  // The queue's own bookkeeping runs inside the work, before its result settles, so it runs
  // before any awaiter of the work continues, and attaches no handler to \`run\`: work nobody
  // awaits that fails stays an unhandled rejection (\`holdUnhandledImmediateWrite\`).
  let release;
  const tail = new Promise((resolve) => {
    release = resolve;
  });
  const tracked = async () => {
    try {
      return await work();
    } finally {
      current.pending -= 1;
      if (current.pending === 0 && databaseWorkQueues.get(key) === current) {
        databaseWorkQueues.delete(key);
      }
      release();
    }
  };
  const run = idle ? tracked() : current.tail.then(tracked);
  current.tail = tail;
  return run;
}

// Work on the queue of the invocation's scope. A lazy scope opens its transaction first, so a
// callee's first database call, read or write, is what opens it. The work joins the scope's queue
// now, before the open settles, so the scope's drain at the callee's return always sees it; the
// open itself waits on the parent's queue.
function queueDatabaseWork(state, work) {
  const scope = state.databaseScope;
  return scope?.open === undefined
    ? serializedDatabaseWork(databaseQueueKey(state), work)
    : serializedDatabaseWork(scope, () => scope.open().then(work));
}

/** What settles when a request's or a transaction's queued database work has, or undefined when it has none. */
export function pendingDatabaseWork(key) {
  return databaseWorkQueues.get(key)?.tail;
}

// Work the invocation left running would land after its answer or fail with nobody to tell. It
// finishes under the request, and the answer refuses. The request's transaction, if any, rolls back.
export async function drainUnawaitedDatabaseWork(requestId, limit) {
  let unawaited = false;
  for (let pending; (pending = pendingDatabaseWork(requestId)) !== undefined;) {
    unawaited = true;
    await Promise.race([pending, limit]);
  }
  return unawaited;
}

export async function refuseUnawaitedDatabaseWork(requestId, limit) {
  const unawaited = await drainUnawaitedDatabaseWork(requestId, limit);
  const refusal = await unhandledImmediateWrite(requestId);
  if (refusal !== undefined) throw refusal;
  if (!unawaited) return;
  throw Object.assign(new Error(
    "KST_CAPABILITY_USED_AFTER_RETURN: server function returned with a database operation still running; await it. An immediate function's writes may have saved",
  ), {
    code: "KST_CAPABILITY_USED_AFTER_RETURN",
    fault: "user",
    repair: { id: "http-capability-lifetime", params: {} },
  });
}

function transactionScopeEnded(reason, message) {
  return Object.assign(new Error("KST_TRANSACTION_WORK_OUTLIVED_CALLBACK: " + message), {
    code: "KST_TRANSACTION_WORK_OUTLIVED_CALLBACK",
    fault: "user",
    repair: { id: "keep-work-inside-transaction", params: { reason } },
  });
}

function assertDatabaseScopeOpen(state) {
  if (state.databaseScope?.closed === true) {
    throw transactionScopeEnded("used-after-callback",
      "database work from a transaction callback ran after the callback ended");
  }
}

// Requests whose collection operations each commit alone: an immediate HTTP entry or server
// function.
const immediateRequests = new Set();

export function setImmediateRequest(requestId, immediate) {
  if (immediate) immediateRequests.add(requestId);
  else immediateRequests.delete(requestId);
}

// Requests that run a query, to the query's name. A query only reads: every write path refuses here,
// before insert preparation or any packet, so the read-only snapshot never sees the write.
const queryRequests = new Map();

export function setQueryRequest(requestId, query) {
  if (query === undefined) queryRequests.delete(requestId);
  else queryRequests.set(requestId, query);
}

function refuseQueryWrite(requestId, write) {
  const query = queryRequests.get(requestId);
  if (query === undefined) return;
  throw Object.assign(new Error(
    "KST_WRITE_IN_QUERY: query " + query + " ran " + write +
      "; a query only reads, so move the write to a server action",
  ), {
    code: "KST_WRITE_IN_QUERY",
    fault: "user",
    repair: {
      id: "move-write-out-of-query",
      params: { reason: "query-snapshot-write", query },
    },
  });
}

// The host opens one adapter-internal savepoint per operation with its first
// statement packet and rolls back to it when the operation throws, so a caught
// failure leaves the invocation transaction usable. A successful operation's
// savepoint is released when the next one opens or the transaction settles;
// on an immediate request, outside a transaction, this reports its end, which commits it.
// The operation state is a copy of the invocation token. That is safe only
// because an operation runs Karst collection code and the host port, never
// authored callbacks, so nothing authored can capture or reuse the copy.
let nextCollectionOperation = 1;

function runCollectionOperation(run) {
  const state = contextOf();
  if (state === undefined) activeCollectionContext(-1, state);
  activeCollectionContext(state.requestId, state);
  assertDatabaseScopeOpen(state);
  return queueDatabaseWork(state, async () => {
    const boundary = { ordinal: nextCollectionOperation++, opened: false };
    const operation = { ...state, collectionOperation: boundary };
    if (browserExplicit) {
      Object.freeze(operation);
      invocationTokens.add(operation);
    }
    let value;
    try {
      value = await (browserExplicit ? run(operation) : contexts.run(operation, () => run(operation)));
    } catch (error) {
      if (boundary.opened) {
        // The host records a refused or failed rollback as the invocation's
        // sticky failure; the operation's own failure stays primary here.
        try {
          await invokeDatabaseCapability(["db", "operation"],
            [{ action: "rollback", operation: boundary.ordinal }], operation);
        } catch {}
      }
      throw error;
    }
    // Awaited so the operation's transaction is over before authored code continues, and nothing
    // is held across its next await. A failed commit rejects the operation.
    if (boundary.opened && state.databaseScope === undefined && immediateRequests.has(state.requestId)) {
      await invokeDatabaseCapability(["db", "operation"],
        [{ action: "end", operation: boundary.ordinal }], operation);
    }
    return value;
  });
}

// Collection writes send no SQL: the host's write stage builds each statement, on every engine.
function databaseScopeControl(state, action, ordinal) {
  return bridge(state.requestId, ["db", "operation"], [{ action, operation: ordinal }], true);
}

// A token for a callee or a callback: \`state\` with \`fields\`. A frame's continuations have no async
// context in browser mode, so an interpreted callee runs on a frame of its own, whose token this is:
// other continuations of the invocation keep the caller's token.
function derivedInvocation(state, fields) {
  const inner = { ...state, ...fields, eventKey: state.eventKey ?? state };
  if (browserExplicit) {
    if (state.linkedFrame !== undefined) {
      inner.linkedFrame = state.linkedFrame.derive();
      linkedFrameTokens.set(inner.linkedFrame, inner);
    }
    Object.freeze(inner);
    invocationTokens.add(inner);
  }
  return inner;
}

// One transaction of \`state\`'s, around \`callback\`, which runs under a token carrying its scope
// (and \`fields\`), so its work finds the scope's queue and the host's open transaction or savepoint.
// An authored \`transaction\` opens it before the callback; a lazy scope, a transaction-mode callee
// of an immediate request, at the callback's first database call, and not at all without one. From
// its open until it settles the scope holds its parent's queue, so no other work of the parent lands
// inside it on a one-session engine; its own work runs on its own queue, keyed by the scope: on the
// parent's it would wait for itself. The scope closes when the callback's work has drained, and work
// that reaches it later refuses KST_TRANSACTION_WORK_OUTLIVED_CALLBACK rather than land outside the group.
function runTransactionScope(state, fields, lazy, subject, callback) {
  const scope = { ordinal: 0, closed: false, open: undefined, returned: false, refusal: undefined };
  let opening;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const open = () => opening ??= new Promise((opened, failed) => {
    assertDatabaseScopeOpen(state);
    queueDatabaseWork(state, async () => {
      scope.ordinal = nextCollectionOperation++;
      await databaseScopeControl(state, "transaction-open", scope.ordinal);
      opened();
      await held;
    }).catch(failed);
  });
  const inner = derivedInvocation(state, { ...fields, databaseScope: scope });
  const settle = async (value, threw, failure) => {
    if (!threw) {
      try {
        value = await value;
      } catch (error) {
        threw = true;
        failure = error;
      }
    }
    scope.returned = true;
    // Work the callback left running, a lazy scope's included while its open is pending, finishes
    // inside the scope.
    let unawaited = false;
    for (;;) {
      if (opening !== undefined) await opening.catch(() => {});
      const pending = pendingDatabaseWork(scope);
      if (pending === undefined) break;
      unawaited = true;
      await pending;
    }
    scope.closed = true;
    let opened = opening !== undefined;
    if (opened) await opening.catch(() => { opened = false; });
    // Never opened, or its open failed and refused the callback's database work: nothing to settle.
    if (!opened) {
      if (threw) throw failure;
      return value;
    }
    try {
      if (threw || unawaited) {
        // The host records a refused or failed rollback as the invocation's sticky failure; the
        // callback's own failure stays primary here.
        try {
          await databaseScopeControl(state, "transaction-rollback", scope.ordinal);
        } catch {}
        if (threw) throw failure;
        // A refused write the callback left running, or left unhandled, is why it rolled back.
        const refusal = scope.refusal ?? heldImmediateWrite(state.requestId, scope);
        if (refusal !== undefined) throw refusal;
        throw transactionScopeEnded("operation-still-running",
          subject + " returned with database work still running; it was rolled back");
      }
      await databaseScopeControl(state, "transaction-commit", scope.ordinal);
      return value;
    } finally {
      release();
    }
  };
  const run = () => {
    let value;
    let threw = false;
    let failure;
    try {
      value = withInvocation(inner, () => callback(inner));
    } catch (error) {
      threw = true;
      failure = error;
    }
    // A lazy callee that used no database and settled synchronously stays synchronous.
    if (lazy && opening === undefined && (threw || typeof value?.then !== "function")) {
      scope.closed = true;
      if (threw) throw failure;
      return value;
    }
    return settle(value, threw, failure);
  };
  if (!lazy) return open().then(run);
  scope.open = open;
  return run();
}

// Authored \`transaction\`.
function runDatabaseTransaction(callback) {
  const state = contextOf();
  if (state === undefined) activeCollectionContext(-1, state);
  activeCollectionContext(state.requestId, state);
  return runTransactionScope(state, {}, false, "a transaction callback", () => callback());
}

function asSystemRefused() {
  const error = Object.assign(new Error("KST_AS_SYSTEM_REFUSED: asSystem is unavailable in a non-author's program"), {
    code: "KST_AS_SYSTEM_REFUSED",
    fault: "user",
    repair: { id: "remove-as-system", params: { reason: "user-scope-program" } },
  });
  invocationAccessRefusals.add(error);
  return error;
}

// Karst's \`asSystem\`: fn runs under a token whose extent is open until fn settles. Every copy of the
// token shares the one extent, so a callback fn retained, or a timer it set, reads the caller's rules
// again when it runs later. A nested call's token holds its own extent, so its end leaves the outer
// one open. The extent lives in this Worker's context, and only a capability message's \`system\` flag
// crosses to the host. A browser
// interpreted fn runs on a frame of its own, as a transaction callback does, so that its
// continuations resume under this token and the caller's resume under the caller's.
export async function asSystem(fn) {
  const state = contextOf();
  if (state === undefined) activeCollectionContext(-1, state);
  activeCollectionContext(state.requestId, state);
  if (state.access === undefined) return fn();
  if (state.access.userScopeProgram) throw asSystemRefused();
  const systemExtent = { open: true };
  const inner = { ...state, systemExtent, eventKey: state.eventKey ?? state };
  if (browserExplicit) {
    if (state.linkedFrame !== undefined) {
      inner.linkedFrame = state.linkedFrame.derive();
      linkedFrameTokens.set(inner.linkedFrame, inner);
    }
    Object.freeze(inner);
    invocationTokens.add(inner);
  }
  try {
    const value = withInvocation(inner, () => fn());
    return typeof value?.then === "function" ? await value : value;
  } finally {
    systemExtent.open = false;
  }
}

// An immediate function's writes commit alone, which no transaction can keep: inside one it runs,
// its reads in the caller's transaction, and refuses at its first write, before the write runs.
// Collection writes, native builder writes and \`execute\` (read or write) each count.
function refuseImmediateWrite(state) {
  if (state?.immediateInTransaction !== true) return;
  const refusal = Object.assign(
    new Error(
      "KST_COMMIT_MODE_CONFLICT: an immediate server function wrote inside a transaction; writes the request committed before it stay saved",
    ),
    {
      code: "KST_COMMIT_MODE_CONFLICT",
      fault: "user",
      repair: { id: "fix-commit-directive", params: { reason: "immediate-inside-transaction" } },
    },
  );
  // Recorded only for a live request: one that already ended reports it as a floating rejection.
  if (state.isActive(state.requestId)) {
    immediateWriteRequests.set(refusal, { requestId: state.requestId, scope: state.databaseScope });
    if (!immediateWrites.has(state.requestId)) immediateWrites.set(state.requestId, new Map());
    // Refused by work still running when its transaction's callback returned.
    if (state.databaseScope?.returned === true) state.databaseScope.refusal ??= refusal;
  }
  throw refusal;
}

// A refused write that nothing awaits would leave its request answering success with the write
// missing. Each refusal names its request; one that reaches the Worker's unhandled-rejection
// listener (\`holdUnhandledImmediateWrite\`) is held for the request, which ends refused with it
// (\`unhandledImmediateWrite\`). A refusal the code catches, even after it was reported unhandled
// (\`releaseHandledImmediateWrite\`), is its own choice.
const immediateWriteRequests = new WeakMap();
// Requests with a refused write: their refusals no code has handled, by rejected promise.
const immediateWrites = new Map();
const heldImmediateWrites = new WeakMap();

export function holdUnhandledImmediateWrite(reason, promise) {
  const origin = typeof reason === "object" && reason !== null
    ? immediateWriteRequests.get(reason)
    : undefined;
  const held = origin === undefined ? undefined : immediateWrites.get(origin.requestId);
  if (held === undefined) return false;
  held.set(promise, reason);
  heldImmediateWrites.set(promise, held);
  return true;
}

export function releaseHandledImmediateWrite(promise) {
  heldImmediateWrites.get(promise)?.delete(promise);
}

function heldImmediateWrite(requestId, scope) {
  for (const refusal of immediateWrites.get(requestId)?.values() ?? []) {
    if (immediateWriteRequests.get(refusal).scope === scope) return refusal;
  }
  return undefined;
}

// At the request's end: the refusal it must end with, if any. Node reports an unhandled rejection
// once the microtasks of the current task have run, and a handler attached in that task as
// handled, so a request with a refused write waits one task before it reads.
export async function unhandledImmediateWrite(requestId) {
  if (!immediateWrites.has(requestId)) return undefined;
  await new Promise((resolve) => setImmediate(resolve));
  const held = immediateWrites.get(requestId);
  immediateWrites.delete(requestId);
  return held?.values().next().value;
}

export function forgetImmediateWrites(requestId) {
  immediateWrites.delete(requestId);
}

// A server function's commit mode, at its own entry, decided by what the function does. \`call\`
// runs the function synchronously, under the token it receives (undefined: the caller's). Its own
// top-level invocation runs in its own mode and passes through. A whole-handler function called
// from an immediate caller gets its own transaction, or a savepoint inside the caller's
// \`transaction\`, opened at its first database call. An immediate function inside any transaction
// runs there and refuses at its first write (\`refuseImmediateWrite\`), since the transaction's
// rollback would undo writes its directive keeps.
function crossCommitBoundary(commit, call) {
  const state = contextOf();
  if (state === undefined) return call(undefined);
  const enter = (fields) => {
    const inner = derivedInvocation(state, fields);
    return withInvocation(inner, () => call(inner));
  };
  const immediate = immediateRequests.has(state.requestId);
  if (commit === "transaction") {
    if (immediate) {
      return runTransactionScope(state, { immediateInTransaction: undefined }, true,
        "a server function", call);
    }
    return state.immediateInTransaction === true
      ? enter({ immediateInTransaction: undefined })
      : call(undefined);
  }
  if ((immediate && state.databaseScope === undefined) || state.immediateInTransaction === true) {
    return call(undefined);
  }
  return enter({ immediateInTransaction: true });
}

// Emitted server code calls a server function as plain JavaScript, so nothing else sees the call.
export function commitBoundary(commit, fn) {
  return function (...args) {
    return crossCommitBoundary(commit, () => Reflect.apply(fn, this, args));
  };
}

// The interpreter calls this around every interpreted server function call, with the function's
// directive or the project default. In browser mode a derived token's callee runs on the token's
// own frame, so its continuations resume in its mode and the caller's in the caller's.
export function interpretedCommitBoundary(commit, run) {
  return crossCommitBoundary(commit,
    (inner) => run(browserExplicit ? inner?.linkedFrame : undefined));
}

function collectionInvocationPort(state) {
  if (collectionSchema === undefined) {
    throw databaseTransportFault("collection projection is unavailable");
  }
  const requestId = state.requestId;
  activeCollectionContext(requestId, state);
  const packetRows = async (packet) => {
    const result = await invokeDatabaseCapability(["db", "query"], [packet], state);
    if (typeof result !== "object" || result === null || !Array.isArray(result.rows)) {
      throw databaseTransportFault("collection query result is malformed");
    }
    return result.rows;
  };
  const idFieldOf = (collection) => collection.idField ?? "id";
  // The packet's alias-to-column map: the id, then the fields the operation named.
  const returningColumns = (collection, fields) => Object.fromEntries(
    [idFieldOf(collection), ...fields].map((field) => [field, collection.fields[field].physicalName]),
  );
  const writtenRow = (row, returning) => Object.fromEntries(
    Object.keys(returning).map((field, at) => [field, row[at]]),
  );
  // Every engine reads a uuid in any case, and answers lowercase. The host writes that row id.
  const targetRow = (collection, rows, returning, id) => {
    if (rows.length !== 1) return undefined;
    const row = writtenRow(rows[0], returning);
    return row[idFieldOf(collection)] === id.toLowerCase() ? row : undefined;
  };
  const structuredPacket = (collection, kind, operation, reach, returning) => packetRows({
    method: "all",
    reach,
    operation: {
      kind,
      metadataKind: kind === "insert-rows" ? "insert" : kind,
      physical: collection.physicalTable,
      ...operation,
      returning,
    },
    collectionGeneration: collectionSchema.generation,
  });
  // Authored code finds a write's coded failure in a failed query's cause, as on a read, with or
  // without a guard, so a rule's guard can't change what a catch sees.
  const writeResult = (collection, kind, operation, reach, returning) =>
    structuredPacket(collection, kind, operation, reach, returning).catch((error) => {
      throw new DrizzleQueryError(kind + " " + collection.physicalTable, undefined, error);
    });
  // A write that returns only its id reads nothing; returned fields read its own table, as a return
  // read would.
  const writePacket = (collection, kind, operation, returning) => writeResult(collection, kind, operation,
    Object.freeze({
      reads: Object.freeze(Object.keys(returning).length > 1 ? [collection.physicalTable] : []),
      writes: Object.freeze([collection.physicalTable]),
    }), returning);
  // The host renders a guard and increments into one statement, which reads what they name.
  const reachingPacket = (collection, kind, operation, reach, returning) =>
    writeResult(collection, kind, operation, physicalCollectionReach(reach), returning);
  const preparedRows = (collection, data) => {
    const captured = captureInsertRows(data);
    if (captured === undefined) throw databaseTransportFault("builder argument is malformed");
    const preparation = state.insertPreparation;
    const context = preparation?.contexts?.[collection.physicalTable];
    if (preparation === undefined || context === undefined) {
      throw undeclaredWriteRefusal(collection.entity);
    }
    return prepareInsertRows(preparation, context, captured.rows);
  };
  const port = {
    transaction(run) { activeCollectionContext(requestId, state); return run(port); },
    validateCreate(collection, data) { return validateCollectionCreate(collection, data, state); },
    async query(statement) {
      activeCollectionContext(requestId, state);
      if (statement.generation !== collectionSchema.generation) {
        throw databaseTransportFault("collection generation changed during execution");
      }
      return packetRows({
        sql: statement.sql,
        params: statement.params,
        method: statement.method,
        reach: physicalCollectionReach(statement.reach),
        operation: statement.operation,
        collectionGeneration: statement.generation,
        collectionEngine,
      });
    },
    async insert(collection, data, _operation, fields) {
      refuseImmediateWrite(state);
      activeCollectionContext(requestId, state);
      refuseQueryWrite(requestId, "a database write (insert " + collection.entity + ")");
      const returning = returningColumns(collection, fields);
      const rows = await writePacket(collection, "insert", preparedRows(collection, data)[0], returning);
      if (rows.length !== 1 || typeof rows[0]?.[0] !== "string") {
        throw databaseTransportFault("collection insert result is malformed");
      }
      return writtenRow(rows[0], returning);
    },
    async insertMany(collection, data, _operation, fields) {
      refuseImmediateWrite(state);
      activeCollectionContext(requestId, state);
      refuseQueryWrite(requestId, "a database write (insert " + collection.entity + ")");
      const prepared = preparedRows(collection, data);
      const returning = returningColumns(collection, fields);
      const rows = await (prepared.length === 1
        ? writePacket(collection, "insert", prepared[0], returning)
        : writePacket(collection, "insert-rows", { rows: Object.freeze(prepared) }, returning));
      if (rows.length !== data.length) {
        throw databaseTransportFault("collection bulk insert result is malformed");
      }
      return rows.map((row) => writtenRow(row, returning));
    },
    async update(collection, id, data, operation, fields, guard, increments) {
      refuseImmediateWrite(state);
      activeCollectionContext(requestId, state);
      refuseQueryWrite(requestId, "a database write (update " + collection.entity + ")");
      const returning = returningColumns(collection, fields);
      const rows = await (guard === undefined && increments === undefined
        ? writePacket(collection, "update", { values: data, targetId: id }, returning)
        : reachingPacket(collection, "update", {
            values: data,
            targetId: id,
            ...(guard === undefined ? {} : { guard }),
            ...(increments === undefined ? {} : { increments }),
          }, operation.reach, returning));
      return targetRow(collection, rows, returning, id);
    },
    async remove(collection, id, operation, fields, guard) {
      refuseImmediateWrite(state);
      activeCollectionContext(requestId, state);
      refuseQueryWrite(requestId, "a database write (delete " + collection.entity + ")");
      const returning = returningColumns(collection, fields);
      const rows = await (guard === undefined
        ? writePacket(collection, "delete", { targetId: id }, returning)
        : reachingPacket(collection, "delete", { targetId: id, guard }, operation.reach, returning));
      return targetRow(collection, rows, returning, id);
    },
  };
  return port;
}

// \`versionOf\` reads the Worker's current execution revision's logical version: a re-import moves it.
export function installCapabilityBridge(next, versionOf, authEnabled) {
  if (bridge !== undefined) throw new Error("capability bridge already installed");
  bridge = next;
  runtimeVersion = versionOf;
  authRequiresAccess = authEnabled;
}

export function runWithInvocation(
  requestId,
  currentUserAvailable,
  currentUser,
  access,
  isActive,
  insertPreparation,
  run,
  databaseScope,
  hostRequestId,
) {
  if (browserExplicit) {
    return withInvocation(createInvocationToken(
      requestId, currentUserAvailable, currentUser, access, isActive, insertPreparation,
      databaseScope, hostRequestId,
    ), run);
  }
  return contexts.run({
    requestId,
    hostRequestId,
    currentUserAvailable,
    currentUser,
    access: invocationAccess(access),
    isActive,
    insertPreparation,
    databaseScope,
  }, run);
}

// Browser mode: the token each interpreted frame runs under, recorded the first time the frame
// runs under a request token. An await continuation or an exposed
// callable that resumes with no current token restores it; \`withInvocation\` still checks its
// admission, so a drained request refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST.
const linkedFrameTokens = new WeakMap();

function linkedFrameFault() {
  return new Error("linked frame requires an active module request");
}

export function runWithLinkedFrame(frame, run) {
  const state = contextOf();
  if (browserExplicit) {
    let framed;
    if (state === undefined) {
      framed = linkedFrameTokens.get(frame);
      if (framed === undefined) throw linkedFrameFault();
    } else {
      // A frame runs only as the request it was first entered for. A frame bound to one request
      // and run under another's token (a stored callable called from compiled code of another
      // request) refuses, as natively where that token has no linked frame.
      const recorded = linkedFrameTokens.get(frame);
      if (recorded !== undefined && recorded.requestId !== state.requestId) throw contextUnavailableFault();
      // The framed token keeps its base token's request event (the Solid handoff keys it).
      framed = Object.freeze({ ...state, linkedFrame: frame, eventKey: state.eventKey ?? state });
      invocationTokens.add(framed);
      if (!linkedFrameTokens.has(frame)) linkedFrameTokens.set(frame, framed);
    }
    return withInvocation(framed, run);
  }
  if (state === undefined) throw linkedFrameFault();
  return contexts.run({ ...state, linkedFrame: frame }, run);
}

/**
 * Browser mode: the stream token of a relaxed HTTP handler's retained frame.
 * It is admitted while \`isAdmitted\` holds (until the frame's release), so interpreted
 * body code runs after the handler returned; its \`isActive\` is the request's, already false, so
 * a capability call refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST as natively. The frame's continuations restore it from then on.
 */
export function retainLinkedFrame(frame, isAdmitted) {
  const framed = linkedFrameTokens.get(frame);
  if (!browserExplicit || framed === undefined || typeof isAdmitted !== "function") throw linkedFrameFault();
  const stream = Object.freeze({ ...framed, isAdmitted });
  invocationTokens.add(stream);
  linkedFrameTokens.set(frame, stream);
  return stream;
}

export function currentLinkedFrame() {
  return contextOf()?.linkedFrame;
}

/** The host request id of the current invocation, when it carried one. */
export function currentHostRequestId() {
  return contextOf()?.hostRequestId;
}

/** Browser mode: the host request id of the token recorded for an interpreted frame. */
export function linkedFrameRequestId(frame) {
  return frame === undefined ? undefined : linkedFrameTokens.get(frame)?.hostRequestId;
}

export function currentDatabaseScope() {
  return contextOf()?.databaseScope;
}

function invokeCapability(path, args) {
  const state = contextOf();
  if (state === undefined || bridge === undefined) {
    const error = new Error("capability is unavailable outside an active module request");
    error.name = "ModuleContextUnavailableError";
    error.code = "KST_CAPABILITY_USED_OUTSIDE_REQUEST";
    error.fault = "user";
    throw error;
  }
  // Per call, since \`asSystem\` ends with its callback and the host cannot see it otherwise. An inactive
  // invocation has no answer here; the bridge refuses it.
  const system = state.isActive(state.requestId) && collectionAccessContext() === "off";
  return bridge(state.requestId, path, args, false, system);
}

function invokeDatabaseCapability(path, args, explicitInvocation) {
  const state = explicitInvocation ?? contextOf();
  if (state === undefined || bridge === undefined) {
    const error = new Error("capability is unavailable outside an active module request");
    error.name = "ModuleContextUnavailableError";
    error.code = "KST_CAPABILITY_USED_OUTSIDE_REQUEST";
    error.fault = "user";
    throw error;
  }
  assertDatabaseScopeOpen(state);
  const boundary = state.collectionOperation;
  if (boundary === undefined) {
    return queueDatabaseWork(state, () => bridge(state.requestId, path, args, true));
  }
  if (path.length !== 2 || path[0] !== "db" || path[1] !== "query") {
    return bridge(state.requestId, path, args, true);
  }
  // The operation's first statement opens its host savepoint.
  const open = !boundary.opened;
  boundary.opened = true;
  return bridge(state.requestId, path, [args[0], { operation: boundary.ordinal, open }], true);
}

function capability(path) {
  const target = function (...args) {
    return invokeCapability(path, args);
  };
  return new Proxy(target, {
    get(_target, property) {
      if (property === "then") return undefined;
      if (typeof property !== "string") return undefined;
      return capability([...path, property]);
    },
    apply(_target, _thisArg, args) {
      return target(...args);
    },
  });
}

export function createCapabilityNamespace(path) {
  if (!Array.isArray(path) || path.some((part) => typeof part !== "string" || part.length === 0)) {
    throw new Error("invalid capability namespace path");
  }
  if (path.length === 1 && path[0] === "me") {
    return function currentUser() {
      const state = contextOf();
      if (
        state === undefined ||
        !state.currentUserAvailable ||
        !state.isActive(state.requestId)
      ) {
        const error = new Error("capability is unavailable outside an active module request");
        error.name = "ModuleContextUnavailableError";
        error.code = "KST_CAPABILITY_USED_OUTSIDE_REQUEST";
        error.fault = "user";
        throw error;
      }
      return state.currentUser;
    };
  }
  return capability(Object.freeze([...path]));
}

function newReachState(explicitInvocation) {
  const invocation = explicitInvocation ?? contextOf();
  if (invocation === undefined || !invocation.isActive(invocation.requestId)) {
    throw databaseInvocationFault();
  }
  return {
    requestId: invocation.requestId,
    invocation,
    reads: new Set(),
    writes: new Set(),
    metadataSeen: false,
    metadataKinds: new Set(),
    tableClones: new Map(),
    columnCaches: new Map(),
    operation: { kind: "unavailable" },
  };
}

function databaseInvocationFault() {
  const error = new Error("database builder is unavailable outside its creating request");
  error.name = "ModuleContextUnavailableError";
  error.code = "KST_CAPABILITY_USED_OUTSIDE_REQUEST";
  error.fault = "user";
  return error;
}

function assertDatabaseInvocation(state) {
  const invocation = browserExplicit ? state.invocation : contexts.getStore();
  if (invocation === undefined ||
      (!browserExplicit && invocation.requestId !== state.requestId) ||
      !invocation.isActive(state.requestId)) {
    throw databaseInvocationFault();
  }
}

function physicalTable(value) {
  if (isProxy(value) || !isTable(value)) return undefined;
  const isAlias = value[Table.Symbol.IsAlias];
  if (isAlias !== false && isAlias !== true) return undefined;
  const schema = value[Table.Symbol.Schema];
  const name = isAlias === true ? value[Table.Symbol.OriginalName] : value[Table.Symbol.Name];
  return typeof name === "string" && name.length > 0
    ? typeof schema === "string" && schema.length > 0
      ? schema + "." + name
      : "public." + name
    : undefined;
}

function ownData(value, key, detail) {
  let descriptor;
  try { descriptor = Object.getOwnPropertyDescriptor(value, key); } catch {
    throw databaseTransportFault(detail);
  }
  if (descriptor === undefined) {
    throw databaseTransportFault(detail);
  }
  if ("value" in descriptor) return descriptor.value;
  if (descriptor.set === undefined && descriptor.configurable === false &&
      typeof descriptor.get === "function" && protectedSchemaGetters.has(descriptor.get)) {
    return protectedSchemaGetters.get(descriptor.get);
  }
  throw databaseTransportFault(detail);
}

function ownArrayEntries(value, detail) {
  if (!Array.isArray(value) || isProxy(value)) {
    throw databaseTransportFault(detail);
  }
  const length = ownData(value, "length", detail);
  if (!Number.isSafeInteger(length) || length < 0) {
    throw databaseTransportFault(detail);
  }
  const keys = Reflect.ownKeys(value);
  const allowed = new Set(["length"]);
  const entries = [];
  for (let index = 0; index < length; index += 1) {
    const key = String(index);
    const entry = ownData(value, key, detail);
    allowed.add(key);
    entries.push(entry);
  }
  if (keys.length !== allowed.size || keys.some((key) => !allowed.has(key))) {
    throw databaseTransportFault(detail);
  }
  return entries;
}

function ownArrayProperty(value, key, detail) {
  return ownArrayEntries(ownData(value, key, detail), detail);
}

function closedPrimitiveDecoder(value) {
  if (typeof value !== "object" || value === null || isProxy(value)) return undefined;
  let prototype;
  let keys;
  let descriptor;
  try {
    prototype = Object.getPrototypeOf(value);
    keys = Reflect.ownKeys(value);
    descriptor = Object.getOwnPropertyDescriptor(value, "mapFromDriverValue");
  } catch {
    return undefined;
  }
  if (
    prototype !== Object.prototype || keys.length !== 1 || keys[0] !== "mapFromDriverValue" ||
    descriptor === undefined || !("value" in descriptor) ||
    typeof descriptor.value !== "function" || isProxy(descriptor.value)
  ) return undefined;
  if (descriptor.value === Number) return privateNumberDecoder;
  if (descriptor.value === String) return privateStringDecoder;
  return undefined;
}

function isClosedIdentityMapper(value, method) {
  if (typeof value !== "object" || value === null || isProxy(value)) return false;
  let prototype;
  let keys;
  let descriptor;
  try {
    prototype = Object.getPrototypeOf(value);
    keys = Reflect.ownKeys(value);
    descriptor = Object.getOwnPropertyDescriptor(value, method);
  } catch {
    return false;
  }
  if (
    prototype !== Object.prototype || keys.length !== 1 || keys[0] !== method ||
    descriptor === undefined || !("value" in descriptor) ||
    typeof descriptor.value !== "function" || isProxy(descriptor.value)
  ) return false;
  const noopFlag = Object.getOwnPropertyDescriptor(descriptor.value, "isNoop");
  if (noopFlag === undefined || !("value" in noopFlag) || noopFlag.value !== true) return false;
  try {
    return Function.prototype.toString.call(descriptor.value) === (
      method === "mapFromDriverValue" ? identityDecoderSource : identityEncoderSource
    );
  } catch {
    return false;
  }
}

function cloneColumnConfig(value) {
  const snapshot = snapshotOperationValue(value);
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw databaseTransportFault("column binding is malformed");
  }
  return snapshot;
}

function columnCache(state, capturedTable) {
  const existing = state.columnCaches.get(capturedTable);
  if (existing !== undefined) return existing;
  const cache = new Map();
  state.columnCaches.set(capturedTable, cache);
  return cache;
}

function cloneColumn(state, original, originalTable, capturedTable) {
  const cache = columnCache(state, capturedTable);
  const existing = cache.get(original);
  if (existing !== undefined) return existing;
  if (!is(original, Column)) throw databaseTransportFault("column binding is malformed");
  const table = ownData(original, "table", "column binding is malformed");
  if (table !== originalTable) throw databaseTransportFault("column binding is malformed");
  const config = cloneColumnConfig(ownData(original, "config", "column binding is malformed"));
  const enumValues = snapshotOperationValue(
    ownData(original, "enumValues", "column binding is malformed"),
  );
  let captured;
  if (is(original, PgText)) captured = new PgText(capturedTable, config, enumValues);
  else if (is(original, PgTimestamp)) captured = new PgTimestamp(capturedTable, config);
  else if (is(original, PgTimestampString)) captured = new PgTimestampString(capturedTable, config);
  else if (is(original, PgJsonb)) captured = new PgJsonb(capturedTable, config);
  else if (is(original, PgBoolean)) captured = new PgBoolean(capturedTable, config);
  else if (is(original, PgDoublePrecision)) captured = new PgDoublePrecision(capturedTable, config);
  else if (is(original, PgUUID)) captured = new PgUUID(capturedTable, config);
  else if (is(original, PgSmallInt)) captured = new PgSmallInt(capturedTable, config);
  else throw databaseTransportFault("column kind is unavailable");
  cache.set(original, captured);
  return captured;
}

function recoverOriginalTable(columns) {
  let original;
  for (const key of Reflect.ownKeys(columns)) {
    const descriptor = Object.getOwnPropertyDescriptor(columns, key);
    if (
      typeof key !== "string" || descriptor === undefined ||
      descriptor.enumerable !== true || !("value" in descriptor) ||
      isProxy(descriptor.value) || !is(descriptor.value, Column)
    ) return undefined;
    const table = ownData(descriptor.value, "table", "alias tables are unavailable");
    if (isProxy(table) || !isTable(table)) return undefined;
    if (original === undefined) original = table;
    else if (table !== original) return undefined;
  }
  return original;
}

function closedAliasBinding(value) {
  if (!isProxy(value) || !isTable(value) || value[Table.Symbol.IsAlias] !== true) return null;
  const aliasName = value[Table.Symbol.Name];
  if (typeof aliasName !== "string" || aliasName.length === 0) return null;
  let isAliasOwn;
  let originalName;
  let baseName;
  let schema;
  let columns;
  try {
    isAliasOwn = ownData(value, Table.Symbol.IsAlias, "alias tables are unavailable");
    originalName = ownData(value, Table.Symbol.OriginalName, "alias tables are unavailable");
    baseName = ownData(value, Table.Symbol.BaseName, "alias tables are unavailable");
    schema = ownData(value, Table.Symbol.Schema, "alias tables are unavailable");
    columns = ownData(value, Table.Symbol.Columns, "alias tables are unavailable");
  } catch {
    return null;
  }
  if (
    isAliasOwn !== false ||
    typeof originalName !== "string" || originalName.length === 0 ||
    typeof baseName !== "string" ||
    (schema !== undefined && typeof schema !== "string") ||
    typeof columns !== "object" || columns === null || isProxy(columns)
  ) return null;
  const original = recoverOriginalTable(columns);
  if (original === undefined) return null;
  return { aliasName, original, originalName, baseName, schema };
}

function freezeCapturedTable(captured, capturedColumns) {
  Object.freeze(capturedColumns);
  captured[Table.Symbol.Columns] = capturedColumns;
  delete captured[Table.Symbol.ExtraConfigColumns];
  delete captured[Table.Symbol.ExtraConfigBuilder];
  delete captured[PgTable.Symbol.InlineForeignKeys];
  delete captured[PgTable.Symbol.EnableRLS];
  delete captured.enableRLS;
  // Drizzle aliases the private snapshot with Proxy traps; freezing its table
  // makes those traps violate JavaScript's non-configurable property invariant.
  // The snapshot stays behind the worker facade and is never returned directly.
  return captured;
}

function privateTable(state, original) {
  const existing = state.tableClones.get(original);
  if (existing !== undefined) return existing;
  if (isProxy(original)) return privateAliasTable(state, original);
  if (!isTable(original)) throw databaseTransportFault("alias tables are unavailable");
  const name = ownData(original, Table.Symbol.Name, "table binding is malformed");
  const schema = ownData(original, Table.Symbol.Schema, "table binding is malformed");
  const baseName = ownData(original, Table.Symbol.BaseName, "table binding is malformed");
  const columns = ownData(original, Table.Symbol.Columns, "table binding is malformed");
  const isAlias = ownData(original, Table.Symbol.IsAlias, "table binding is malformed");
  if (
    isAlias !== false ||
    typeof name !== "string" || name.length === 0 ||
    (schema !== undefined && typeof schema !== "string") ||
    typeof baseName !== "string" ||
    typeof columns !== "object" || columns === null || isProxy(columns)
  ) throw databaseTransportFault("table binding is malformed");
  const captured = new PgTable(name, schema, baseName);
  state.tableClones.set(original, captured);
  const capturedColumns = Object.create(null);
  for (const key of Reflect.ownKeys(columns)) {
    const descriptor = Object.getOwnPropertyDescriptor(columns, key);
    if (
      typeof key !== "string" || descriptor === undefined ||
      descriptor.enumerable !== true || !("value" in descriptor) ||
      isProxy(descriptor.value) || !is(descriptor.value, Column) ||
      ownData(descriptor.value, "table", "table binding is malformed") !== original
    ) throw databaseTransportFault("table binding is malformed");
    const column = cloneColumn(state, descriptor.value, original, captured);
    capturedColumns[key] = column;
    captured[key] = column;
  }
  return freezeCapturedTable(captured, capturedColumns);
}

function privateAliasTable(state, original) {
  const existing = state.tableClones.get(original);
  if (existing !== undefined) return existing;
  const binding = closedAliasBinding(original);
  if (binding === null) throw databaseTransportFault("alias tables are unavailable");
  privateTable(state, binding.original);
  const captured = new PgTable(binding.originalName, binding.schema, binding.baseName);
  captured[Table.Symbol.Name] = binding.aliasName;
  captured[Table.Symbol.IsAlias] = true;
  state.tableClones.set(original, captured);
  const originalColumns = ownData(
    binding.original,
    Table.Symbol.Columns,
    "table binding is malformed",
  );
  const capturedColumns = Object.create(null);
  for (const key of Reflect.ownKeys(originalColumns)) {
    const descriptor = Object.getOwnPropertyDescriptor(originalColumns, key);
    if (
      typeof key !== "string" || descriptor === undefined ||
      descriptor.enumerable !== true || !("value" in descriptor) ||
      isProxy(descriptor.value) || !is(descriptor.value, Column) ||
      ownData(descriptor.value, "table", "table binding is malformed") !== binding.original
    ) throw databaseTransportFault("table binding is malformed");
    const column = cloneColumn(state, descriptor.value, binding.original, captured);
    capturedColumns[key] = column;
    captured[key] = column;
  }
  freezeCapturedTable(captured, capturedColumns);
  // An alias snapshot can be exposed through a CTE's selected column. Keep
  // that table immutable; only private base snapshots need Drizzle's mutable
  // proxy target for constructing aliases.
  return Object.freeze(captured);
}

function privateColumn(state, original) {
  if (isProxy(original)) {
    if (!is(original, Column)) throw databaseTransportFault("alias tables are unavailable");
    const aliasTable = original.table;
    const binding = closedAliasBinding(aliasTable);
    if (binding === null) throw databaseTransportFault("alias tables are unavailable");
    const capturedTable = privateAliasTable(state, aliasTable);
    return cloneColumn(state, original, binding.original, capturedTable);
  }
  if (!is(original, Column)) throw databaseTransportFault("alias tables are unavailable");
  const originalTable = ownData(original, "table", "column binding is malformed");
  const capturedTable = privateTable(state, originalTable);
  const captured = columnCache(state, capturedTable).get(original);
  if (captured === undefined) throw databaseTransportFault("column binding is malformed");
  return captured;
}

function noteTable(state, kind, value) {
  const cte = cteBindings.get(value);
  if (cte !== undefined) {
    assertDatabaseInvocation(cte.state);
    for (const table of cte.state.reads) state.reads.add(table);
    for (const table of cte.state.writes) state.writes.add(table);
    return;
  }
  state[kind].add(physicalTable(value) ?? "db.*");
}

const CLOSED_SQL_WORDS = new Set([
  "and", "or", "not", "is", "null", "true", "false", "asc", "desc",
  "like", "ilike", "similar", "to", "between", "in", "exists", "distinct",
  "count", "avg", "sum", "min", "max", "coalesce", "lower", "upper",
  "array_agg", "json_agg", "jsonb_agg", "case", "when", "then", "else", "end",
  "greatest", "least",
]);

function closedSqlLiteral(value) {
  const identifiers = value.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  return identifiers.every((identifier) => CLOSED_SQL_WORDS.has(identifier.toLowerCase()));
}

function noteSqlArgument(state, value, seen = new Set()) {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (cteBindings.has(value)) {
    noteTable(state, "reads", value);
    return;
  }
  const cte = cteFieldBindings.get(value);
  if (cte !== undefined) {
    noteTable(state, "reads", cte.raw);
    return;
  }
  if (isTable(value)) {
    return;
  }
  if (is(value, Column)) {
    // A column inside an update predicate/set expression is not a second table
    // read in the static Drizzle decoder. Select metadata and explicit
    // from/join builder calls own table reach; retain that exact parity here.
    return;
  }
  if (is(value, Param) || is(value, Placeholder)) return;
  if (is(value, SQL)) {
    for (const chunk of value.queryChunks) noteSqlArgument(state, chunk, seen);
    return;
  }
  if (is(value, SQL.Aliased)) {
    noteSqlArgument(state, value.sql, seen);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) noteSqlArgument(state, entry, seen);
    return;
  }
  if (is(value, StringChunk)) {
    if (!closedSqlLiteral(value.value)) {
      state.reads.add("db.*");
    }
    return;
  }
  if (isSQLWrapper(value)) {
    // A query/subquery wrapper whose concrete SQL graph is not one of Drizzle's
    // inspectable SQL chunks is not a provable table bound.
    state.reads.add("db.*");
    return;
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) {
    for (const nested of Object.values(value)) noteSqlArgument(state, nested, seen);
  }
}

function noteMetadata(state, metadata) {
  if (metadata === undefined || metadata === null || typeof metadata !== "object") return;
  // Drizzle computes the used tables lazily, as a function of the builder's own config.
  const tables = typeof metadata.tables === "function" ? metadata.tables() : metadata.tables;
  if (!Array.isArray(tables)) return;
  state.metadataSeen = true;
  const kind = metadata.type === "select"
    ? "reads"
    : metadata.type === "update" || metadata.type === "insert" || metadata.type === "delete"
      ? "writes"
      : undefined;
  if (kind === undefined) {
    state.reads.add("db.*");
    state.writes.add("db.*");
    return;
  }
  state.metadataKinds.add(metadata.type);
  if (tables.length === 0 && kind === "writes") state[kind].add("db.*");
  for (const table of tables) {
    if (typeof table === "string" && table.length > 0) {
      state[kind].add(table.includes(".") ? table : "public." + table);
    }
    else state[kind].add("db.*");
  }
}

function snapshotOperationValue(value, ancestors = new WeakSet(), depth = 0) {
  if (depth > 64) return undefined;
  if (
    value === undefined || value === null || typeof value === "string" ||
    typeof value === "boolean" || typeof value === "bigint"
  ) return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) return undefined;
  let prototype;
  try { prototype = Object.getPrototypeOf(value); } catch { return undefined; }
  if (prototype === Date.prototype) {
    try {
      const milliseconds = Date.prototype.getTime.call(value);
      return Number.isFinite(milliseconds) ? new Date(milliseconds) : undefined;
    } catch { return undefined; }
  }
  if (prototype === Uint8Array.prototype) {
    try { return new Uint8Array(value); } catch { return undefined; }
  }
  if (prototype === ArrayBuffer.prototype) {
    try { return ArrayBuffer.prototype.slice.call(value, 0); } catch { return undefined; }
  }
  if (prototype !== Object.prototype && prototype !== Array.prototype) return undefined;
  ancestors.add(value);
  try {
    const descriptors = Reflect.ownKeys(value).map(
      (key) => [key, Object.getOwnPropertyDescriptor(value, key)]
    );
    if (descriptors.some(([, descriptor]) => !descriptor || !("value" in descriptor))) {
      return undefined;
    }
    if (Array.isArray(value)) {
      const allowed = new Set(["length"]);
      const result = [];
      for (let index = 0; index < value.length; index += 1) {
        const key = String(index);
        const descriptor = descriptors.find(([candidate]) => candidate === key)?.[1];
        if (!descriptor || !("value" in descriptor)) return undefined;
        allowed.add(key);
        const entry = snapshotOperationValue(descriptor.value, ancestors, depth + 1);
        if (entry === undefined && descriptor.value !== undefined) return undefined;
        result.push(entry);
      }
      if (descriptors.some(([key]) => !allowed.has(key))) return undefined;
      return Object.freeze(result);
    }
    const entries = [];
    for (const [key, descriptor] of descriptors) {
      if (typeof key !== "string" || descriptor.enumerable !== true || !("value" in descriptor)) {
        return undefined;
      }
      const entry = snapshotOperationValue(descriptor.value, ancestors, depth + 1);
      if (entry === undefined && descriptor.value !== undefined) return undefined;
      entries.push([key, entry]);
    }
    return Object.freeze(Object.fromEntries(entries));
  } catch {
    return undefined;
  } finally {
    ancestors.delete(value);
  }
}

function snapshotDrizzleArgument(state, value, ancestors = new WeakSet(), depth = 0) {
  if (depth > 64) throw databaseTransportFault("builder argument is malformed");
  if (
    value === undefined || value === null || typeof value === "string" ||
    typeof value === "boolean" || typeof value === "bigint"
  ) return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    throw databaseTransportFault("builder argument is malformed");
  }
  if (typeof value === "function") {
    throw unsupportedDrizzleMember(state.member, "callback");
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    throw databaseTransportFault("builder argument is malformed");
  }
  const cte = cteBindings.get(value);
  if (cte !== undefined) {
    assertDatabaseInvocation(cte.state);
    noteTable(state, "reads", cte.raw);
    return cte.raw;
  }
  const cteField = cteFieldBindings.get(value);
  if (cteField !== undefined) {
    assertDatabaseInvocation(cteField.state);
    noteTable(state, "reads", cteField.raw);
    const captured = snapshotDrizzleArgument(state, cteField.field, ancestors, depth + 1);
    cteFieldBindings.set(captured, cteField);
    return captured;
  }
  if (builderBindings.has(value)) throw unsupportedDrizzleMember(state.member, "subquery");
  if (isProxy(value)) {
    if (closedAliasBinding(value) !== null || is(value, Column)) {
      return isTable(value) ? privateAliasTable(state, value) : privateColumn(state, value);
    }
    throw databaseTransportFault("builder argument is malformed");
  }
  if (isTable(value)) {
    return privateTable(state, value);
  }
  if (is(value, Column)) {
    return privateColumn(state, value);
  }
  if (is(value, StringChunk)) {
    const text = ownData(value, "value", "string chunk is malformed");
    if (typeof text !== "string") throw databaseTransportFault("string chunk is malformed");
    return Object.freeze(new StringChunk(text));
  }
  if (is(value, Name)) {
    const name = ownData(value, "value", "name binding is malformed");
    if (typeof name !== "string") throw databaseTransportFault("name binding is malformed");
    return Object.freeze(new Name(name));
  }
  if (is(value, Placeholder)) {
    const name = ownData(value, "name", "placeholder binding is malformed");
    if (typeof name !== "string") throw databaseTransportFault("placeholder binding is malformed");
    return Object.freeze(new Placeholder(name));
  }
  if (is(value, Param)) {
    const originalValue = ownData(value, "value", "builder argument is malformed");
    const originalEncoder = ownData(value, "encoder", "builder argument is malformed");
    const captured = snapshotOperationValue(originalValue);
    if (captured === undefined && originalValue !== undefined) {
      throw databaseTransportFault("builder argument is malformed");
    }
    let mapped;
    try {
      if (isClosedIdentityMapper(originalEncoder, "mapToDriverValue")) {
        mapped = captured;
      } else if (!isProxy(originalEncoder) && is(originalEncoder, Column)) {
        mapped = privateColumn(state, originalEncoder).mapToDriverValue(captured);
      } else {
        throw databaseTransportFault("parameter encoder is unavailable");
      }
    } catch {
      throw databaseTransportFault("builder argument is malformed");
    }
    if (is(mapped, SQL)) {
      return snapshotDrizzleArgument(state, mapped, ancestors, depth + 1);
    }
    const stableMapped = snapshotOperationValue(mapped);
    if (stableMapped === undefined && mapped !== undefined) {
      throw databaseTransportFault("builder argument is malformed");
    }
    return Object.freeze(new Param(stableMapped, privateNoopEncoder));
  }
  ancestors.add(value);
  try {
    if (is(value, SQL)) {
      const queryChunks = ownArrayProperty(value, "queryChunks", "SQL query chunks are malformed");
      const capturedChunks = [];
      for (const chunk of queryChunks) {
        capturedChunks.push(snapshotDrizzleArgument(state, chunk, ancestors, depth + 1));
      }
      const captured = new SQL(Object.freeze(capturedChunks));
      const originalDecoder = ownData(value, "decoder", "result decoder is unavailable");
      const primitiveDecoder = closedPrimitiveDecoder(originalDecoder);
      captured.decoder = originalDecoder === privateNoopDecoder ||
        isClosedIdentityMapper(originalDecoder, "mapFromDriverValue")
        ? privateNoopDecoder
        : primitiveDecoder !== undefined
          ? primitiveDecoder
          : !isProxy(originalDecoder) && is(originalDecoder, Column)
            ? privateColumn(state, originalDecoder)
            : (() => { throw databaseTransportFault("result decoder is unavailable"); })();
      const shouldInlineParams = ownData(value, "shouldInlineParams", "SQL inline-params flag is malformed");
      if (typeof shouldInlineParams !== "boolean") {
        throw databaseTransportFault("SQL inline-params flag is malformed");
      }
      captured.shouldInlineParams = shouldInlineParams;
      Object.freeze(captured.queryChunks);
      return Object.freeze(captured);
    }
    if (is(value, SQL.Aliased)) {
      const originalSql = ownData(value, "sql", "aliased SQL is malformed");
      const fieldAlias = ownData(value, "fieldAlias", "aliased field name is malformed");
      const isSelectionField = ownData(value, "isSelectionField", "aliased selection flag is malformed");
      const origin = ownData(value, "origin", "aliased origin is malformed");
      if (typeof fieldAlias !== "string" || typeof isSelectionField !== "boolean" ||
          (origin !== undefined && typeof origin !== "string")) {
        throw databaseTransportFault("aliased SQL metadata is malformed");
      }
      const capturedSql = snapshotDrizzleArgument(state, originalSql, ancestors, depth + 1);
      if (!is(capturedSql, SQL)) throw databaseTransportFault("builder argument is malformed");
      const captured = new SQL.Aliased(capturedSql, fieldAlias);
      captured.isSelectionField = isSelectionField;
      captured.origin = origin;
      return Object.freeze(captured);
    }
    if (Array.isArray(value)) {
      const entries = ownArrayEntries(value, "builder argument is malformed");
      const captured = [];
      for (const entry of entries) {
        captured.push(snapshotDrizzleArgument(state, entry, ancestors, depth + 1));
      }
      return Object.freeze(captured);
    }
    let prototype;
    try { prototype = Object.getPrototypeOf(value); } catch {
      throw databaseTransportFault("builder argument is malformed");
    }
    if (prototype === Date.prototype || prototype === Uint8Array.prototype ||
        prototype === ArrayBuffer.prototype) {
      const captured = snapshotOperationValue(value);
      if (captured === undefined) throw databaseTransportFault("builder argument is malformed");
      return captured;
    }
    if (prototype !== Object.prototype && prototype !== null) {
      throw databaseTransportFault("builder argument is unavailable");
    }
    const entries = [];
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        typeof key !== "string" || descriptor === undefined ||
        descriptor.enumerable !== true || !("value" in descriptor)
      ) throw databaseTransportFault("builder argument is malformed");
      entries.push([
        key,
        snapshotDrizzleArgument(state, descriptor.value, ancestors, depth + 1),
      ]);
    }
    return Object.freeze(Object.fromEntries(entries));
  } finally {
    ancestors.delete(value);
  }
}

// Ordinals are consecutive in row order and are consumed only once every
// row has prepared, so a refused row list allocates nothing.
function prepareInsertRows(preparation, context, rawRows) {
  let nextAllocationOrdinal = preparation.nextAllocationOrdinal;
  const rows = rawRows.map((raw) => {
    const explicitId = Object.prototype.hasOwnProperty.call(raw, "id");
    const allocationOrdinal = explicitId ? undefined : nextAllocationOrdinal;
    const prepared = prepareInsertRow({
      context,
      mutationId: preparation.mutationId,
      raw,
      ...(allocationOrdinal === undefined ? {} : { allocationOrdinal }),
    });
    if (!prepared.ok) {
      const diagnostic = prepared.diagnostics[0];
      const repair = writeValueRepair(context.entity.name, diagnostic);
      throw Object.assign(new Error(diagnostic.message), {
        code: diagnostic.code,
        fault: diagnostic.fault,
        ...(repair === undefined ? {} : { repair }),
      });
    }
    if (prepared.allocationOrdinal !== undefined) nextAllocationOrdinal += 1;
    return {
      values: prepared.row,
      rawValues: raw,
      ...(prepared.allocationOrdinal === undefined
        ? {}
        : { allocationOrdinal: prepared.allocationOrdinal }),
    };
  });
  preparation.nextAllocationOrdinal = nextAllocationOrdinal;
  return rows;
}

// An update's multiple enum sets take the canonical form the host's validation compares against;
// a set that does not validate stays as written, for the host to refuse with its code.
function canonicalUpdateSets(context, values) {
  const fields = context?.entity.fields;
  if (fields === undefined) return values;
  let canonical;
  for (const [key, value] of Object.entries(values)) {
    const spec = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined;
    if (spec?.type.kind !== "enum-set" || !Array.isArray(value)) continue;
    const checked = validate(context.entity, "update", { [key]: value });
    if (checked.ok) (canonical ??= { ...values })[key] = checked.row[key];
  }
  return canonical === undefined ? values : Object.freeze(canonical);
}

function captureWriteRecord(value, context) {
  const wasSingleElementArray = Array.isArray(value) && value.length === 1;
  const candidate = wasSingleElementArray ? value[0] : value;
  const raw = snapshotOperationValue(candidate);
  const snapshot = raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? canonicalUpdateSets(context, raw)
    : raw;
  return snapshot !== null && typeof snapshot === "object" && !Array.isArray(snapshot)
    ? {
        values: snapshot,
        argument: wasSingleElementArray ? Object.freeze([snapshot]) : snapshot,
      }
    : undefined;
}

// values(record) and values([record, ...]) in authored order. An empty list
// has no INSERT statement and refuses as an operation-level user result.
function captureInsertRows(value) {
  if (!Array.isArray(value)) {
    const captured = captureWriteRecord(value);
    return captured === undefined ? undefined : { rows: [captured.values], array: false };
  }
  if (value.length === 0) {
    throw nativeInsertRowsRefusal(
      "native Drizzle insert supplies no rows to values(); skip the insert when there are no rows",
    );
  }
  const rows = [];
  for (const entry of value) {
    const snapshot = snapshotOperationValue(entry);
    if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) return undefined;
    rows.push(snapshot);
  }
  return { rows, array: true };
}

function exactStringChunk(value, expected) {
  return is(value, StringChunk) && value.value === expected;
}

function exactDeleteTarget(predicate, table) {
  if (!is(predicate, SQL) || predicate.queryChunks.length !== 3) return undefined;
  const [column, equals, parameter] = predicate.queryChunks;
  if (
    !is(column, Column) ||
    column.table !== table ||
    column.name !== "id" ||
    !exactStringChunk(equals, " = ") ||
    !is(parameter, Param)
  ) return undefined;
  const targetId = snapshotOperationValue(parameter.value);
  return targetId === undefined
    ? undefined
    : { targetId, predicate: eq(column, targetId) };
}

function noteRootCall(state, method, args) {
  if (method === "update" || method === "insert" || method === "delete" || method === "execute") {
    refuseQueryWrite(state.requestId, method === "execute"
      ? "raw SQL or a write (drizzle execute)"
      : "a database write (drizzle " + method + ")");
  }
  state.member = method;
  const admittedArgs = args.map((arg) => snapshotDrizzleArgument(state, arg));
  for (const arg of admittedArgs) noteSqlArgument(state, arg);
  if (method === "update" || method === "insert" || method === "delete") {
    noteTable(state, "writes", admittedArgs[0]);
    const physical = physicalTable(admittedArgs[0]);
    state.operation = physical === undefined
      ? { kind: "unavailable" }
      : { kind: method, physical, table: admittedArgs[0] };
    return admittedArgs;
  }
  if (method === "execute") {
    state.reads.add("db.*");
    state.writes.add("db.*");
    state.operation = { kind: "raw" };
    return admittedArgs;
  }
  if (method === "select" || method === "selectDistinct" || method === "selectDistinctOn") {
    state.operation = { kind: "select" };
    return admittedArgs;
  }
  // A callable root outside the measured builder roster is executable but its
  // database reach is not provable here. The default tier admits it only under
  // the route's explicit database-wide envelope.
  state.reads.add("db.*");
  state.writes.add("db.*");
  state.operation = { kind: "unavailable" };
  return admittedArgs;
}

function noteBuilderCall(state, method, args) {
  if (method === "then" || method === "execute") return args;
  state.member = method;
  if (method === "prepare" && state.operation.kind !== "select") {
    throw unsupportedDrizzleMember("prepare", "prepare-write");
  }
  if (method === "select" && state.operation.kind === "insert") {
    throw unsupportedDrizzleMember("insert().select", "insert-select");
  }
  if ((["insert", "update", "delete"].includes(state.operation.kind) &&
      ["using", "from", "onConflictDoNothing", "limit", "orderBy"].includes(method)) ||
      method === "onConflictDoUpdate") {
    throw unsupportedDrizzleMember(method, "write-modifier");
  }
  const admittedArgs = args.map((arg) => snapshotDrizzleArgument(state, arg));
  for (const arg of admittedArgs) noteSqlArgument(state, arg);
  if (method === "returning" && ["insert", "update", "delete"].includes(state.operation.kind)) {
    const columns = admittedArgs[0] ?? getTableColumns(state.operation.table);
    if (typeof columns !== "object" || columns === null || Array.isArray(columns) ||
        Object.values(columns).some((column) => !is(column, Column) || column.table !== state.operation.table)) {
      throw unsupportedDrizzleMember("returning", "returning-columns");
    }
    state.operation = { ...state.operation, returning: Object.fromEntries(
      Object.entries(columns).map(([name, column]) => [name, column.name]),
    ) };
  }
  if (method === "from" || method === "using" || method.endsWith("Join") || method.endsWith("JoinLateral")) {
    noteTable(state, "reads", admittedArgs[0]);
  } else if (method === "select") {
    state.reads.add("db.*");
  }
  if (state.operation.kind === "insert" && method === "values") {
    const captured = captureInsertRows(admittedArgs[0]);
    const preparation = (browserExplicit ? state.invocation : contexts.getStore())?.insertPreparation;
    const context = preparation?.contexts?.[state.operation.physical];
    if (captured === undefined) throw databaseTransportFault("builder argument is malformed");
    if (preparation === undefined || context === undefined) {
      throw undeclaredWriteRefusal(state.operation.physical);
    }
    const rows = prepareInsertRows(preparation, context, captured.rows);
    state.operation = rows.length === 1
      ? { ...state.operation, ...rows[0] }
      : { ...state.operation, rows: Object.freeze(rows) };
    admittedArgs[0] = captured.array
      ? Object.freeze(rows.map((row) => row.values))
      : rows[0].values;
  } else if (state.operation.kind === "update" && method === "set") {
    const preparation = (browserExplicit ? state.invocation : contexts.getStore())?.insertPreparation;
    const captured = captureWriteRecord(admittedArgs[0], preparation?.contexts?.[state.operation.physical]);
    state.operation = captured === undefined
      ? { kind: "unavailable" }
      : { ...state.operation, values: captured.values };
    if (captured !== undefined) admittedArgs[0] = captured.argument;
  } else if (state.operation.kind === "update" && method === "where") {
    const captured = exactDeleteTarget(admittedArgs[0], state.operation.table);
    state.operation = captured === undefined
      ? { kind: "unavailable" }
      : { ...state.operation, targetId: captured.targetId };
    if (captured !== undefined) admittedArgs[0] = captured.predicate;
  } else if (state.operation.kind === "delete" && method === "where") {
    const captured = exactDeleteTarget(admittedArgs[0], state.operation.table);
    state.operation = captured === undefined
      ? { kind: "unavailable" }
      : { ...state.operation, targetId: captured.targetId };
    if (captured !== undefined) admittedArgs[0] = captured.predicate;
  }
  return admittedArgs;
}

const BUILDER_METHODS = new Set([
  "$dynamic", "as", "crossJoin", "crossJoinLateral", "except", "exceptAll",
  "execute", "for", "from", "fullJoin", "groupBy", "having", "innerJoin",
  "innerJoinLateral", "intersect", "intersectAll", "leftJoin", "leftJoinLateral",
  "limit", "offset", "onConflictDoNothing", "onConflictDoUpdate", "orderBy",
  "overridingSystemValue", "returning", "rightJoin", "rightJoinLateral", "select",
  "prepare", "set", "then", "union", "unionAll", "using", "values", "where",
]);

function wrapPreparedQuery(value, state) {
  const facade = Object.create(null);
  return new Proxy(facade, {
    get(_facade, property) {
      assertDatabaseInvocation(state);
      if (property !== "execute") {
        throw unsupportedDrizzleMember("prepare()." + String(property), "unsupported-member");
      }
      return (placeholders) => {
        assertDatabaseInvocation(state);
        const captured = placeholders === undefined ? undefined : snapshotOperationValue(placeholders);
        if (captured === undefined && placeholders !== undefined) {
          throw databaseTransportFault("prepared parameters are malformed");
        }
        return runDatabaseExecution(state, () => value.execute(captured));
      };
    },
    set() { return false; },
    defineProperty() { return false; },
    deleteProperty() { return false; },
    setPrototypeOf() { return false; },
    preventExtensions() { return false; },
    ownKeys() { return []; },
    getOwnPropertyDescriptor() { return undefined; },
    getPrototypeOf() { return null; },
  });
}

function wrapBuilder(value, state) {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") return value;
  if (value instanceof Promise) return value;
  const facade = Object.create(null);
  let consumed = false;
  const wrapped = new Proxy(facade, {
    get(_facade, property) {
      assertDatabaseInvocation(state);
      if (typeof property !== "string") return undefined;
      if (!BUILDER_METHODS.has(property)) {
        // Drizzle reads getSQL off a builder used as SQL: a subquery in inArray, exists or sql.
        throw property === "getSQL"
          ? unsupportedDrizzleMember("subquery", "subquery")
          : unsupportedDrizzleMember(property, "unsupported-member");
      }
      const member = Reflect.get(value, property, value);
      if (property === "then" && typeof member !== "function") return undefined;
      if (typeof member !== "function") {
        throw unsupportedDrizzleMember(property, "unsupported-member");
      }
      return (...args) => {
        assertDatabaseInvocation(state);
        if (consumed) throw unsupportedDrizzleMember(property, "builder-reused");
        // Running anything but a select is a write here, \`execute\` included.
        if ((property === "then" || property === "execute") && state.operation.kind !== "select") {
          try {
            refuseImmediateWrite(browserExplicit ? state.invocation : contextOf());
          } catch (refusal) {
            const refused = Promise.reject(refusal);
            return property === "then" ? refused.then(...args) : refused;
          }
        }
        consumed = true;
        const admittedArgs = noteBuilderCall(state, property, args);
        return runDatabaseExecution(state, () => {
          const result = Reflect.apply(member, value, admittedArgs);
          return property === "prepare"
            ? wrapPreparedQuery(result, state)
            : property === "then" || property === "execute"
            ? result
            : wrapBuilder(result, state);
        });
      };
    },
    set() { return false; },
    defineProperty() { return false; },
    deleteProperty() { return false; },
    setPrototypeOf() { return false; },
    preventExtensions() { return false; },
    ownKeys() { return []; },
    getOwnPropertyDescriptor() { return undefined; },
    getPrototypeOf() { return null; },
  });
  builderBindings.set(wrapped, {
    value,
    state,
    consumed: () => consumed,
    consume: () => { consumed = true; },
  });
  return wrapped;
}

function freezeExposedCteField(value, seen = new WeakSet()) {
  if (typeof value !== "object" || value === null) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) {
      freezeExposedCteField(descriptor.value, seen);
    }
  }
  Object.freeze(value);
}

function wrapCte(raw, state) {
  const binding = { raw, state };
  const fields = raw._.selectedFields;
  const names = new Set(Object.keys(fields));
  const facade = new Proxy(Object.create(null), {
    get(_facade, property) {
      assertDatabaseInvocation(state);
      if (typeof property !== "string" || !names.has(property)) {
        throw unsupportedDrizzleMember("$with()." + String(property), "unsupported-member");
      }
      const field = Reflect.get(raw, property, raw);
      const captured = snapshotDrizzleArgument(state, field);
      // This is a detached snapshot of the private CTE field. Its nested SQL
      // chunks can carry cloned columns and tables, which must not remain
      // mutable after being returned to authored code.
      freezeExposedCteField(captured);
      cteFieldBindings.set(captured, { raw, state, field });
      return captured;
    },
    set() { return false; },
    defineProperty() { return false; },
    deleteProperty() { return false; },
    setPrototypeOf() { return false; },
    preventExtensions() { return false; },
    ownKeys() { return []; },
    getOwnPropertyDescriptor() { return undefined; },
    getPrototypeOf() { return null; },
  });
  cteBindings.set(raw, binding);
  cteBindings.set(facade, binding);
  return facade;
}

function wrapWithScope(scope, ctes, scopeForState) {
  const request = newReachState();
  for (const cte of ctes) {
    assertDatabaseInvocation(cte.state);
    for (const table of cte.state.reads) request.reads.add(table);
  }
  return new Proxy(Object.create(null), {
    get(_facade, property) {
      assertDatabaseInvocation(request);
      if (!["select", "selectDistinct", "selectDistinctOn"].includes(property)) {
        throw unsupportedDrizzleMember("with()." + String(property), "unsupported-member");
      }
      return (...args) => {
        assertDatabaseInvocation(request);
        const state = newReachState(browserExplicit ? request.invocation : undefined);
        for (const table of request.reads) state.reads.add(table);
        const admittedArgs = noteRootCall(state, property, args);
        return runDatabaseExecution(state, () => {
          const selectedScope = browserExplicit ? scopeForState(state) : scope;
          return wrapBuilder(Reflect.apply(selectedScope[property], selectedScope, admittedArgs), state);
        });
      };
    },
    set() { return false; },
    defineProperty() { return false; },
    deleteProperty() { return false; },
    setPrototypeOf() { return false; },
    preventExtensions() { return false; },
    ownKeys() { return []; },
    getOwnPropertyDescriptor() { return undefined; },
    getPrototypeOf() { return null; },
  });
}

function stableReach(state) {
  if (state === undefined || !state.metadataSeen) {
    return Object.freeze({
      reads: Object.freeze(["db.*"]),
      writes: Object.freeze(["db.*"]),
    });
  }
  return Object.freeze({
    reads: Object.freeze([...state.reads].sort()),
    writes: Object.freeze([...state.writes].sort()),
  });
}

function stableOperation(state) {
  if (state === undefined) return { kind: "unavailable" };
  const operation = state.operation;
  const metadataKind = state.metadataKinds.size === 1
    ? [...state.metadataKinds][0]
    : undefined;
  if (operation.kind === "raw") return Object.freeze({ kind: "raw", metadataKind });
  if (operation.kind === "select" && metadataKind === "select") {
    return Object.freeze({ kind: "select", metadataKind });
  }
  if (operation.kind === "insert" && metadataKind === "insert" && operation.rows !== undefined) {
    return Object.freeze({
      kind: "insert-rows",
      metadataKind,
      physical: operation.physical,
      rows: operation.rows,
      ...(operation.returning === undefined ? {} : { returning: operation.returning }),
    });
  }
  if (
    (operation.kind === "insert" || operation.kind === "update") &&
    metadataKind === operation.kind &&
    operation.values !== undefined
  ) {
    return Object.freeze({
      kind: operation.kind,
      metadataKind,
      physical: operation.physical,
      values: operation.values,
      ...(operation.targetId === undefined ? {} : { targetId: operation.targetId }),
      ...(operation.returning === undefined ? {} : { returning: operation.returning }),
      ...(operation.kind === "insert"
        ? {
            rawValues: operation.rawValues,
            ...(operation.allocationOrdinal === undefined
              ? {}
              : { allocationOrdinal: operation.allocationOrdinal }),
          }
        : {}),
    });
  }
  if (
    operation.kind === "delete" &&
    metadataKind === "delete" &&
    Object.prototype.hasOwnProperty.call(operation, "targetId")
  ) {
    return Object.freeze({
      kind: "delete",
      metadataKind,
      physical: operation.physical,
      targetId: operation.targetId,
      ...(operation.returning === undefined ? {} : { returning: operation.returning }),
    });
  }
  return Object.freeze({
    kind: "unavailable",
    ...(metadataKind === undefined ? {} : { metadataKind }),
  });
}

// The host prepares inserts only for the entities the route's envelope writes. An insert into any
// other is a write the gate never admitted: refused as the host refuses an undeclared write.
function undeclaredWriteRefusal(target) {
  return Object.assign(new Error(
    "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS: capability access db writes " + target + " is outside the declared envelope; the write did not run",
  ), {
    name: "CapabilityDeniedError",
    code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
    fault: "user",
    repair: { id: "sync-declaration", params: { add: ["writes " + target], remove: [] } },
  });
}

function databaseTransportFault(detail) {
  return Object.assign(new Error("server module database transport failed: " + detail), {
    name: "ModuleUnavailableError",
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    repair: {
      id: "republish-version",
      params: { version: runtimeVersion(), reason: "route-not-loaded" },
    },
  });
}

const DRIZZLE_MEMBER_REFUSALS = Object.freeze({
  "unsupported-member": "it is outside the builders and members a request's database runs",
  "subquery": "a query builder cannot be used inside another query; run it first and pass its rows",
  "write-modifier": "a write takes only values, set, where on the row id and returning",
  "prepare-write": "only a select can be prepared",
  "insert-select": "an insert takes its rows from values, not from a query",
  "builder-reused": "a builder takes one next step; build a new query for another",
  "callback": "it takes columns and values, not a callback",
  "returning-columns": "returning takes columns of the table the write names",
  "cte": "a CTE is $with(alias).as(an unused select builder), and with takes only such CTEs",
});

// An authored Drizzle form a request's database does not run, refused before any packet.
function unsupportedDrizzleMember(member, reason) {
  return Object.assign(new Error(
    "KST_DRIZZLE_FORM_UNSUPPORTED: drizzle " + member + " is unavailable: " + DRIZZLE_MEMBER_REFUSALS[reason],
  ), {
    code: "KST_DRIZZLE_FORM_UNSUPPORTED",
    fault: "user",
    repair: { id: "rewrite-sql-to-collections", params: { member, reason } },
  });
}

/** A SQLite project's authored drizzle export: every member refuses, however it was reached. */
function sqliteRefusedDrizzle() {
  return new Proxy(Object.create(null), {
    get() {
      throw Object.assign(new Error(
        'KST_DRIZZLE_ON_SQLITE_AT_RUNTIME: drizzle is unavailable on a SQLite project; use collection operations from "karst/db", or ask the user to set data.database.kind to "pglite" and restart Karst',
      ), {
        code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
        fault: "user",
        repair: { id: "use-collections-not-drizzle", params: { setting: "data.database.kind" } },
        [Symbol.for("solid.SafeError")]: true,
      });
    },
  });
}

/** Holds for a project with no collection, whose Worker installs no collection database. */
export function refuseAuthoredDrizzle() {
  setCollectionDrizzle(sqliteRefusedDrizzle());
}

function drizzleTransactionRefused() {
  return Object.assign(new Error(
    'KST_DRIZZLE_TRANSACTION_UNAVAILABLE: drizzle.transaction is unavailable on a request\'s database; use transaction from "karst/db"',
  ), {
    code: "KST_DRIZZLE_TRANSACTION_UNAVAILABLE",
    fault: "user",
    repair: { id: "remove-request-transaction", params: {} },
  });
}

function nativeInsertRowsRefusal(message) {
  return Object.assign(new Error(message), {
    name: "NativeInsertRowsError",
    code: "KST_EMPTY_INSERT",
    fault: "user",
    repair: { id: "skip-empty-insert" },
  });
}

function unsupportedRelationalMember(path) {
  const target = function () {
    throw unsupportedDrizzleMember(path.slice(1).join("."), "unsupported-member");
  };
  return new Proxy(target, {
    get(_target, property) {
      if (property === "then") return undefined;
      if (typeof property !== "string") return undefined;
      return unsupportedRelationalMember([...path, property]);
    },
    apply() {
      return target();
    },
  });
}

export function createDatabase(path) {
  if (!Array.isArray(path) || path.some((part) => typeof part !== "string" || part.length === 0)) {
    throw new Error("invalid database capability path");
  }
  const capabilityPath = Object.freeze([...path]);
  const databaseFor = (boundState) => {
    const database = drizzle(async (sql, params, method) => {
      const state = browserExplicit ? boundState : databaseExecutions.getStore();
      if (state !== undefined) assertDatabaseInvocation(state);
      const reach = stableReach(state);
      const stableParams = snapshotOperationValue(params);
      if (!Array.isArray(stableParams)) {
        throw databaseTransportFault("query params are malformed");
      }
      const result = await invokeDatabaseCapability([...capabilityPath, "query"], [{
        sql,
        params: stableParams,
        method,
        reach,
        operation: stableOperation(state),
      }], browserExplicit ? state?.invocation : undefined);
      if (typeof result !== "object" || result === null || !Array.isArray(result.rows)) {
        throw databaseTransportFault("adapter result is malformed");
      }
      return result;
    });
    const prepareQuery = database.session.prepareQuery;
    // Define, not assign: the inherited drizzle method is frozen.
    Object.defineProperty(database.session, "prepareQuery", {
      value: function (...args) {
        const state = browserExplicit ? boundState : databaseExecutions.getStore();
        if (state !== undefined) assertDatabaseInvocation(state);
        if (state !== undefined) noteMetadata(state, args[4]);
        return Reflect.apply(prepareQuery, this, args);
      },
      writable: false,
      configurable: false,
    });
    return database;
  };
  const database = browserExplicit ? undefined : databaseFor(undefined);
  const rootMethods = new Set([
    "delete", "execute", "insert", "select", "selectDistinct", "selectDistinctOn", "update",
  ]);
  const facade = new Proxy(Object.create(null), {
    get(_facade, property) {
      if (property === "query") return unsupportedRelationalMember(["db", "query"]);
      if (property === "transaction") return () => Promise.reject(drizzleTransactionRefused());
      if (property === "$with") return (alias) => {
        const request = newReachState();
        if (typeof alias !== "string" || alias.length === 0) {
          throw databaseTransportFault("CTE alias is malformed");
        }
        const cteBuilder = (browserExplicit ? databaseFor(request) : database).$with(alias);
        return Object.freeze({
          as(candidate) {
            assertDatabaseInvocation(request);
            const query = typeof candidate === "function" ? candidate(facade) : candidate;
            const binding = builderBindings.get(query);
            if (binding === undefined || binding.state.operation.kind !== "select" ||
                binding.consumed()) {
              throw unsupportedDrizzleMember("$with().as", "cte");
            }
            assertDatabaseInvocation(binding.state);
            binding.consume();
            const raw = runDatabaseExecution(binding.state, () => cteBuilder.as(binding.value));
            return wrapCte(raw, binding.state);
          },
        });
      };
      if (property === "with") return (...queries) => {
        const request = newReachState();
        const ctes = queries.map((query) => {
          const binding = cteBindings.get(query);
          if (binding === undefined) throw unsupportedDrizzleMember("with", "cte");
          assertDatabaseInvocation(binding.state);
          if (binding.state.requestId !== request.requestId) throw databaseInvocationFault();
          return binding;
        });
        const rawCtes = ctes.map((cte) => cte.raw);
        return wrapWithScope(
          browserExplicit ? undefined : database.with(...rawCtes),
          ctes,
          (state) => databaseFor(state).with(...rawCtes),
        );
      };
      if (typeof property !== "string" || !rootMethods.has(property)) {
        throw unsupportedDrizzleMember(String(property), "unsupported-member");
      }
      const nodeMember = browserExplicit ? undefined : Reflect.get(database, property, database);
      if (!browserExplicit && typeof nodeMember !== "function") {
        throw databaseTransportFault("database member is unavailable");
      }
      return (...args) => {
        const state = newReachState();
        const selectedDatabase = browserExplicit ? databaseFor(state) : database;
        const member = browserExplicit
          ? Reflect.get(selectedDatabase, property, selectedDatabase)
          : nodeMember;
        if (typeof member !== "function") {
          throw databaseTransportFault("database member is unavailable");
        }
        const admittedArgs = noteRootCall(state, property, args);
        return runDatabaseExecution(state, () =>
          wrapBuilder(Reflect.apply(member, selectedDatabase, admittedArgs), state)
        );
      };
    },
    set() { return false; },
    defineProperty() { return false; },
    deleteProperty() { return false; },
    setPrototypeOf() { return false; },
    preventExtensions() { return false; },
    ownKeys() { return []; },
    getOwnPropertyDescriptor() { return undefined; },
    getPrototypeOf() { return null; },
  });
  return facade;
}
`;
}

/**
 * The vendored URL imports of the project at `projectRoot`: each URL its
 * `.karst/vendor/lock.json` records, to the file URL of its vendored module. Declaration rows
 * are types only. The project service admitted the lock and its files with the dependency state.
 */
export async function vendoredUrlModules(
  projectRoot: string | undefined,
): Promise<Readonly<Record<string, string>>> {
  if (projectRoot === undefined) return {};
  const vendor = join(projectRoot, ".karst", "vendor");
  let text: string;
  try {
    text = await readFile(join(vendor, "lock.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const modules =
    (JSON.parse(text) as { modules?: Record<string, { path?: unknown }> }).modules ?? {};
  const urls: Record<string, string> = {};
  for (const [url, row] of Object.entries(modules)) {
    if (typeof row?.path !== "string" || row.path.endsWith(".d.ts")) continue;
    urls[url] = pathToFileURL(join(vendor, ...row.path.split("/"))).href;
  }
  return Object.freeze(urls);
}

function workerBootstrapSource(input: {
  readonly contextMode: ModuleInvocationContextMode;
  readonly version: string;
  readonly routes: readonly {
    readonly module: string;
    readonly export: string;
    readonly id: string;
  }[];
  readonly httpEntries: readonly {
    readonly entryId: string;
    readonly executor: "esm" | "interpreter";
    readonly module: string;
    readonly export: string;
  }[];
  readonly queries: readonly {
    readonly module: string;
    /** With `export`, the producer a request's query binding names. */
    readonly modulePath: string;
    readonly export: string;
    readonly routerKey: string;
  }[];
  /** The generation's server module paths: the module table's boot entries. */
  readonly modulePaths: readonly string[];
  readonly moduleRootUrl: string;
  readonly moduleRootPath: string;
  readonly runtimeUrl: string;
  readonly solidRuntimeUrl: string;
  readonly drizzleUrls: Readonly<Record<string, string>>;
  readonly solidDirUrl: string;
  readonly routerUrl: string;
  readonly routerServerUrl: string;
  readonly routerFsUrl: string;
  /** The release's Lucide assets directory URL, or `""` without one. */
  readonly lucideRootUrl: string;
  readonly uiRootUrl: string;
  readonly uiRenderUrl: string;
  /** The reserved interpreter runtime path, loaded on the first interpreted install or program activation. */
  readonly programRuntimeUrl: string;
  /**
   * The `PUBLIC_` view of the host's environment (`publicEnvironmentOf`), installed under
   * `PUBLIC_ENVIRONMENT_GLOBAL` before any authored import: what `import.meta.env` reads in esm
   * server modules and SSR-rendered client code.
   */
  readonly publicEnvironment: Readonly<Record<string, string>>;
  readonly authEnabled: boolean;
  /** {@link ModuleExecutorOptions.projectEnvironmentNames}; names only, never values. */
  readonly environmentNames: readonly string[];
  readonly releaseImageId: string;
  readonly loaderEnvironmentAbi: string;
  readonly serverPackages: readonly string[];
  /** Vendored URL import to its file URL ({@link vendoredUrlModules}). */
  readonly vendoredUrls: Readonly<Record<string, string>>;
  readonly collectionSchema?: CollectionSchema;
  readonly databaseEngine: "postgres" | "sqlite";
  readonly deadlineMs: number;
}): string {
  return String.raw`
import { AsyncResource } from "node:async_hooks";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { MessageChannel, parentPort, workerData } from "node:worker_threads";
import {
  createInvocationToken,
  createCapabilityNamespace,
  createDatabase,
  refuseAuthoredDrizzle,
  currentDatabaseScope,
  currentHostRequestId,
  currentLinkedFrame,
  linkedFrameRequestId,
  untransportableResultValue,
  installCapabilityBridge,
  installAuthorizedCollectionDatabase,
  installInvocationEventHandoff,
  installInvocationEventSlot,
  interpretedCommitBoundary,
  isInvocationAccessRefusal,
  drainUnawaitedDatabaseWork,
  forgetImmediateWrites,
  holdUnhandledImmediateWrite,
  releaseHandledImmediateWrite,
  refuseUnawaitedDatabaseWork,
  unhandledImmediateWrite,
  readAuthoredThrow,
  retainLinkedFrame,
  runWithLinkedFrame,
  runRequestBodyRead,
  runWithInvocation,
  setImmediateRequest,
  setQueryRequest,
  uncaughtInvocationOf,
  withInvocation,
} from ${JSON.stringify(input.runtimeUrl)};

// parentPort is ambient authority on the permissive tier and therefore cannot
// carry trusted executor packets. Transfer one endpoint before authored import;
// retain the peer only in this bootstrap lexical scope. Binding the methods now
// prevents later authored prototype changes from redirecting our sends or
// listener registration.
const { port1: controlPort, port2: parentControlPort } = new MessageChannel();
const controlPostMessage = controlPort.postMessage.bind(controlPort);
const controlOn = controlPort.on.bind(controlPort);
const parentPostMessage = parentPort.postMessage.bind(parentPort);
parentPostMessage(
  { type: "host-control-port", port: parentControlPort },
  [parentControlPort],
);
// Two-phase boot: this bootstrap loads Karst's own runtime first (W1), then waits for the parent's
// import permit before its first import of a module the image supplies (W2).
let grantImportPermit;
const importPermit = new Promise((resolve) => { grantImportPermit = resolve; });
controlOn("message", (message) => {
  if (message?.type === "import-permit") grantImportPermit();
});

// Before any authored import: compiled code reads \`import.meta.env\` from this frozen object. The
// global is an accessor with no setter and is not configurable, so authored code can neither
// assign nor redefine it; only this bootstrap replaces the object (\`environment-apply\`).
let publicEnvironment = Object.freeze(${JSON.stringify(input.publicEnvironment)});
Object.defineProperty(globalThis, Symbol.for(${JSON.stringify(PUBLIC_ENVIRONMENT_GLOBAL.description)}), {
  get: () => publicEnvironment,
});
// This Worker's own environment, which \`environment-apply\` writes: bound before any authored
// import, so a replaced \`process\` global cannot redirect the writes.
const workerEnvironment = process.env;

const moduleRootUrl = ${JSON.stringify(input.moduleRootUrl)};
const runtimeUrl = ${JSON.stringify(input.runtimeUrl)};
const solidRuntimeUrl = ${JSON.stringify(input.solidRuntimeUrl)};
const drizzleUrls = ${JSON.stringify(input.drizzleUrls)};
const solidDirUrl = ${JSON.stringify(input.solidDirUrl)};
const routerUrl = ${JSON.stringify(input.routerUrl)};
const routerServerUrl = ${JSON.stringify(input.routerServerUrl)};
const routerFsUrl = ${JSON.stringify(input.routerFsUrl)};
const lucideRootUrl = ${JSON.stringify(input.lucideRootUrl)};
const uiRootUrl = ${JSON.stringify(input.uiRootUrl)};
const uiRenderUrl = ${JSON.stringify(input.uiRenderUrl)};
const programRuntimeUrl = ${JSON.stringify(input.programRuntimeUrl)};
// Replaced by \`environment-apply\`; an interpreter instance reads it when it is built or updated.
let environmentNames = Object.freeze(${JSON.stringify(input.environmentNames)});
const serverPackages = new Set(${JSON.stringify(input.serverPackages)});
// The linked \`karst\` package serves server code only these entries; its others are client
// modules or private server copies.
const serverLoadedKarstEntries = new Set(${JSON.stringify(SERVER_LOADED_KARST_ENTRIES)});
const vendoredUrls = ${JSON.stringify(input.vendoredUrls)};
const vendorUrls = Object.values(vendoredUrls);
// The execution revision this Worker serves: its image, logical version and served descriptor
// directory (relative to the module root). Boot serves revision 0. Each revision is one frozen
// record, so a reader that keeps it sees one revision; the interpreted and program hosts read it
// on each use, never as a copy taken at install.
// A re-imported revision also carries its frozen module table snapshot (\`modules\`), through which
// its descriptor is verified; revision 0 reads the boot files at their own paths.
let currentRevision = Object.freeze({
  revision: 0,
  releaseImageId: ${JSON.stringify(input.releaseImageId)},
  version: ${JSON.stringify(input.version)},
  descriptorDirectory: ${JSON.stringify(SERVED_DESCRIPTOR_DIR)},
  modules: undefined,
});
// Re-imported copies live under \`<reimportRootUrl><n>/<logical path>\`. Each prepared revision's
// module table snapshot (logical path -> URL) never changes once taken: the loader hook resolves a
// copy's relative imports through its own revision's snapshot.
const reimportRootUrl = ${JSON.stringify(input.moduleRootUrl)} + ${JSON.stringify(`${MODULE_REIMPORT_DIR}/`)};
const revisionTables = new Map();
const browserExplicit = ${JSON.stringify(input.contextMode === "explicit-browser")};
const admittedPackageModules = new Map();

function codedModuleUnavailable(detail, specifier) {
  return Object.assign(new Error("server module unavailable: " + detail), {
    name: "ModuleUnavailableError",
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    specifier,
    repair: {
      id: "republish-version",
      params: { version: currentRevision.version, reason: "activation-failed", specifier },
    },
  });
}

function codedInvalidLayout(detail) {
  return Object.assign(new Error("server module unavailable: " + detail), {
    name: "ModuleUnavailableError",
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    repair: {
      id: "republish-version",
      params: { version: currentRevision.version, reason: "invalid-layout" },
    },
  });
}

function packageRoot(specifier) {
  if (specifier.startsWith("@")) return specifier.split("/").slice(0, 2).join("/");
  return specifier.split("/", 1)[0];
}

function codedPackageUnavailable(detail, specifier) {
  return Object.assign(new Error("server module unavailable: " + detail), {
    name: "ModuleUnavailableError",
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    specifier,
    repair: {
      id: "republish-version",
      params: { version: currentRevision.version, reason: "package-unavailable", specifier },
    },
  });
}

// Lucide's server modules are generated from the release's frozen/lucide/ when read, so no icon
// file exists on disk. Hooks are synchronous, so the generator and reader load here, before they
// register. The factory imports the reader by this URL, so one instance holds the index.
const LUCIDE_URL = "host-lucide:";
const lucideFactoryUrl = LUCIDE_URL + "factory";
const lucideRootBarrelUrl = LUCIDE_URL + "barrel";
const lucideIndexBarrelUrl = LUCIDE_URL + "barrel-index";
const lucideIconPrefix = LUCIDE_URL + "icon/";
const lucideCoreSpecifier = "@lucide/solid/#host-core";
const lucideCoreUrl = lucideRootUrl + "core.mjs";
const lucideReadUrl = lucideRootUrl + "read.mjs";
const [lucideGenerator, lucideReader] =
  lucideRootUrl !== "" && existsSync(new URL("generate.mjs", lucideRootUrl))
    ? await Promise.all([import(lucideRootUrl + "generate.mjs"), import(lucideReadUrl)])
    : [];

// icons.bin's index, on the first Lucide import. A truncated file refuses.
function lucideIndexOf(specifier) {
  if (lucideGenerator === undefined) {
    throw codedPackageUnavailable("the release has no Lucide server modules: " + specifier, specifier);
  }
  try {
    return lucideReader.lucideIconsIndex();
  } catch {
    throw codedPackageUnavailable("the release's Lucide data is unreadable: " + specifier, specifier);
  }
}

// One URL per module: the root barrel's two specifiers share one, and an alias takes its target's,
// so a Worker holds one module, and through the factory one component, per icon.
function lucideModuleUrl(specifier) {
  const index = lucideIndexOf(specifier);
  if (specifier === "@lucide/solid" || specifier === "@lucide/solid/icons") return lucideRootBarrelUrl;
  if (specifier === "@lucide/solid/icons/index") return lucideIndexBarrelUrl;
  if (specifier.startsWith("@lucide/solid/icons/")) {
    const name = specifier.slice("@lucide/solid/icons/".length);
    const target = Object.hasOwn(index.aliases, name) ? index.aliases[name] : name;
    if (Object.hasOwn(index.icons, target)) return lucideIconPrefix + target;
  }
  throw codedPackageUnavailable("Lucide entry is not in the release: " + specifier, specifier);
}

// Reached only through lucideModuleUrl, so the index has already been read.
function lucideModuleSource(url) {
  if (url === lucideFactoryUrl) {
    return lucideGenerator.factoryModule("server", {
      core: lucideCoreUrl,
      web: "@solidjs/web",
      supplier: lucideReadUrl,
    });
  }
  if (url.startsWith(lucideIconPrefix)) {
    return lucideGenerator.iconModule(url.slice(lucideIconPrefix.length), {
      factory: lucideFactoryUrl,
      aliases: new Map(),
      literal: lucideReader.iconLiteral,
    });
  }
  return lucideGenerator.barrelModule(
    "server",
    url === lucideRootBarrelUrl ? "@lucide/solid" : "@lucide/solid/icons/index",
    new Map(Object.entries(JSON.parse(lucideReader.lucideIconsIndex().barrels)).map(([entry, rows]) => [
      entry,
      new Map(Object.entries(rows).map(([name, target]) => [
        name,
        typeof target === "string" ? { icon: target } : target,
      ])),
    ])),
    { core: lucideCoreUrl, factory: lucideFactoryUrl },
  );
}

// Package links beside each admitted UI module, including the shared runtime directory.
function uiInstallOf(url) {
  if (!url || !url.startsWith(uiRootUrl)) return undefined;
  const path = url.slice(uiRootUrl.length);
  const key = path.slice(0, path.lastIndexOf("/"));
  return key || undefined;
}

// Executor dependencies are private. Artifact modules can resolve only the
// package roots carried by the admitted artifact, even when an ancestor of the
// artifact directory happens to contain a broader node_modules tree.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL;
    // Generated Lucide modules name each other; no other module can reach one by its URL.
    if (specifier.startsWith(LUCIDE_URL)) {
      if (!parent || !parent.startsWith(LUCIDE_URL)) {
        throw codedModuleUnavailable("generated Lucide modules are internal: " + specifier, specifier);
      }
      admittedPackageModules.set(specifier, "@lucide/solid");
      return { url: specifier, shortCircuit: true };
    }
    const packageOwner = parent && admittedPackageModules.get(parent);
    const executorOwned = parent && (
      parent === runtimeUrl || parent.startsWith(solidDirUrl) || parent === uiRenderUrl ||
      parent === programRuntimeUrl ||
      parent.endsWith("/__karst/worker-bootstrap.mjs")
    );
    const uiInstall = packageOwner === undefined && !executorOwned ? uiInstallOf(parent) : undefined;
    const artifactOwned = parent && parent.startsWith(moduleRootUrl) &&
      packageOwner === undefined && !executorOwned && uiInstall === undefined;
    // The ESM server tier is permissive: Node builtins and process are
    // ambient worker authority. Only non-node bare packages use the artifact's
    // closed roster; a future confined tier needs its own executor policy.
    // A vendored URL import loads its vendored file as an ES module; the
    // vendored files it reaches are package modules, so their bare imports share Solid too.
    if (specifier.startsWith("https://") || specifier.startsWith("http://")) {
      const url = Object.hasOwn(vendoredUrls, specifier) ? vendoredUrls[specifier] : undefined;
      if (url === undefined) throw codedPackageUnavailable("URL import is not vendored: " + specifier, specifier);
      admittedPackageModules.set(url, specifier);
      return { url, format: "module", shortCircuit: true };
    }
    // A re-imported copy's relative import resolves against its logical path, then through its
    // revision's snapshot: that revision's copy, else the newest copy at its prepare, else the boot
    // module. A path outside the table (generated \`__karst/\` modules too) keeps its boot URL.
    if (parent && parent.startsWith(reimportRootUrl) && specifier.startsWith(".")) {
      const rest = parent.slice(reimportRootUrl.length);
      const slash = rest.indexOf("/");
      const table = revisionTables.get(Number(rest.slice(0, slash)));
      if (table !== undefined) {
        const target = new URL(specifier, moduleRootUrl + rest.slice(slash + 1)).href;
        const url = target.startsWith(moduleRootUrl)
          ? table.get(target.slice(moduleRootUrl.length)) ?? target
          : target;
        return nextResolve(url, context);
      }
    }
    const nodeBuiltin = specifier.startsWith("node:");
    const barePackage = !nodeBuiltin && !specifier.startsWith(".") && !specifier.startsWith("/");
    if (barePackage && (artifactOwned || uiInstall !== undefined || packageOwner !== undefined)) {
      // One Solid core and one Router instance for server modules, UI modules and their packages.
      const root = packageRoot(specifier);
      if (root === "solid-js" || root === "@solidjs/web") {
        return { url: solidRuntimeUrl, shortCircuit: true };
      }
      // One drizzle instance: the runtime's. Any other entry would load a second copy.
      if (root === "drizzle-orm") {
        if (artifactOwned && !serverPackages.has(root)) {
          throw codedModuleUnavailable("server package is not in the admitted roster: " + root, specifier);
        }
        const url = Object.hasOwn(drizzleUrls, specifier) ? drizzleUrls[specifier] : undefined;
        if (url === undefined) {
          throw codedPackageUnavailable("drizzle-orm entry is not in the shared server runtime: " + specifier, specifier);
        }
        return { url, shortCircuit: true };
      }
      if (root === "@solidjs/router" && routerUrl !== "") {
        if (specifier === root) return { url: routerUrl, shortCircuit: true };
        if (specifier === root + "/server") return { url: routerServerUrl, shortCircuit: true };
        if (specifier === root + "/fs") return { url: routerFsUrl, shortCircuit: true };
        throw codedPackageUnavailable("Router entry is not in the shared server runtime: " + specifier, specifier);
      }
      // One Lucide instance, generated over the release's SSR core, never the project's DOM build.
      // Its modules are package modules, so their Solid imports reach the shared runtime above.
      if (root === "@lucide/solid") {
        // The partition's barrel table rebinds a compiled UI module's core names to the core root
        // (barrelClientProjectV1). Only a UI module names it; authored code cannot.
        const url = uiInstall !== undefined && specifier === lucideCoreSpecifier && lucideGenerator !== undefined
          ? lucideCoreUrl
          : lucideModuleUrl(specifier);
        admittedPackageModules.set(url, specifier);
        return { url, shortCircuit: true };
      }
    }
    if (uiInstall !== undefined && barePackage) {
      // UI modules have no server roster: the parent linked exactly the installed packages their
      // bare imports name, resolved with Node's native server conditions.
      const root = packageRoot(specifier);
      if (!existsSync(fileURLToPath(new URL(uiInstall + "/node_modules/" + root, uiRootUrl)))) {
        throw codedPackageUnavailable("UI package is not installed: " + root, specifier);
      }
      let resolved;
      try {
        resolved = nextResolve(specifier, context);
      } catch {
        throw codedPackageUnavailable("UI package export is unavailable: " + specifier, specifier);
      }
      admittedPackageModules.set(resolved.url, specifier);
      return resolved;
    }
    if (artifactOwned && barePackage) {
      const root = packageRoot(specifier);
      if (!serverPackages.has(root)) {
        throw codedModuleUnavailable(
          "server package is not in the admitted roster: " + root,
          specifier,
        );
      }
      // A computed specifier reaches here unseen by publication, which reads literal ones only.
      if (root === "karst" && !serverLoadedKarstEntries.has(specifier)) {
        throw codedModuleUnavailable(
          "server package karst is linked, but this entry is not server-loaded: " + specifier,
          specifier,
        );
      }
    }
    let resolved;
    try {
      resolved = nextResolve(specifier, context);
    } catch (error) {
      // A vendored file's import of a package the project has not installed is coded, not Node's.
      if (packageOwner !== undefined && vendorUrls.length > 0 && parent.includes("/.karst/vendor/")) {
        throw codedPackageUnavailable("a vendored URL import names a module that is not installed: " + specifier, specifier);
      }
      throw error;
    }
    if (!nodeBuiltin && ((artifactOwned && barePackage) || packageOwner !== undefined)) {
      admittedPackageModules.set(resolved.url, packageOwner || specifier);
    }
    // A vendored file is an ES module whatever the project's package.json says.
    if (packageOwner !== undefined && vendorUrls.length > 0 && resolved.url.includes("/.karst/vendor/")) {
      return { ...resolved, format: "module" };
    }
    return resolved;
  },
  // Only with Lucide's assets: a browser release has none, and no load chain to add to.
  ...(lucideGenerator === undefined ? {} : {
    load(url, context, nextLoad) {
      if (!url.startsWith(LUCIDE_URL)) return nextLoad(url, context);
      return { format: "module", source: lucideModuleSource(url), shortCircuit: true };
    },
  }),
});

const requestEvents = new WeakMap();
let currentRequestEvent;
const requestEventStore = browserExplicit ? Object.freeze({
  getStore() { return currentRequestEvent; },
  run(event, run) {
    const previous = currentRequestEvent;
    currentRequestEvent = event;
    try { return run(); }
    finally { currentRequestEvent = previous; }
  },
}) : undefined;
if (browserExplicit) {
  const slot = Symbol.for("solid.RequestContext");
  if (globalThis[slot] !== undefined) throw codedInvalidLayout("Solid request context already exists");
  globalThis[slot] = requestEventStore;
  // A framed or stream token carries the token its request event is keyed by.
  installInvocationEventHandoff((token, run) =>
    requestEventStore.run(token === undefined ? undefined : requestEvents.get(token.eventKey ?? token), run));
  // Prototype: the suspension-point rewrite's frames set the event with their token.
  installInvocationEventSlot({
    enter(token) {
      const previous = currentRequestEvent;
      currentRequestEvent = token === undefined ? undefined : requestEvents.get(token.eventKey ?? token);
      return previous;
    },
    leave(previous) { currentRequestEvent = previous; },
    current() { return currentRequestEvent; },
  });
}

const solidNamespace = await import(solidRuntimeUrl);
const {
  commitEventResponse,
  configureServerFunctionsServer,
  createRequestEvent,
  createServerReference,
  getServerFunction,
  registerServerReference,
  provideRequestEvent,
  getRequestEvent,
  isResponseEnvelope,
  sharedConfig,
} = solidNamespace;
// The render adapter's request-local state key (\`@karst/client-compiler/ui-render\`).
const uiRenderStateSymbol = Symbol.for("karst.ui-render.state.v1");

const deadlineMs = ${JSON.stringify(input.deadlineMs)};
const moduleRoot = new URL(${JSON.stringify(input.moduleRootUrl)});
const moduleRootPath = ${JSON.stringify(input.moduleRootPath)};
// Logical server module path to the URL of the copy the Worker runs. Route registration, the
// interpreter instance's loader and program admission all import through it.
const moduleTable = new Map(
  ${JSON.stringify(input.modulePaths)}.map((path) => [path, new URL(path, moduleRoot).href]),
);
async function importServerModule(path) {
  const url = moduleTable.get(path);
  if (url === undefined) throw codedInvalidLayout("server module is not in the module table: " + path);
  return import(url);
}
const loaderEnvironmentAbi = ${JSON.stringify(input.loaderEnvironmentAbi)};
// The current revision's rosters and the stable-keyed tables derived from them. Boot sets them; a
// re-import's apply replaces them whole.
let routes = ${JSON.stringify(input.routes)};
let httpEntryRoster = ${JSON.stringify(input.httpEntries)};
// Compiled HTTP entry handlers by entry id, registered at boot and replaced by a re-import.
const httpHandlers = new Map();
// Interpreted HTTP entry ids: entries of the installed instance.
let interpretedHttpEntries = new Set(
  httpEntryRoster.filter((entry) => entry.executor === "interpreter").map((entry) => entry.entryId),
);
let queryRoster = ${JSON.stringify(input.queries)};
// A query producer is its declaring module and export. Router keys may repeat across producers.
function queryProducerKey(modulePath, exportName) {
  return JSON.stringify([modulePath, exportName]);
}
function esmQueryProducersOf(roster) {
  return roster.map((query) => queryProducerKey(query.modulePath, query.export));
}
let esmQueryProducers = esmQueryProducersOf(queryRoster);
// Per applied execution revision (boot is 0): the ESM query producers it admits, and the key that
// tells two producer sets apart. A call carries its alias's revision; its query bindings are
// checked against that revision's producers.
function producerRevisionOf(producers) {
  return Object.freeze({ producers, key: JSON.stringify([...producers].sort()) });
}
let currentProducers = producerRevisionOf(esmQueryProducers);
// Set when a re-import apply threw: the Worker then refuses every control message.
let applyFailed = false;
const revisionProducers = new Map([[0, currentProducers]]);
// Entry id (route or HTTP entry) -> the latest revision whose apply changed or removed its contract.
const contractChangedAt = new Map();
// Applied revision -> the logical paths it reloaded.
const revisionReloaded = new Map();
// The last applied schema revision (0: the boot schema). A call from an older revision is stale.
let schemaRevisionAt = 0;
// While a provisional update's schema is swapped in: what the swap replaced (the installed
// database, \`currentRevision\` and \`schemaRevisionAt\`), which an abort assigns back.
let provisionalSchema;
// Provisional schema revisions an abort ended: a call carrying one is stale. Ids never repeat.
const abortedRevisions = new Set();
// The record applied provisionally, until its commit or abort; a re-import does not apply meanwhile.
let provisionalRecord;
// The logical server module paths reloaded by revisions after \`revision\`.
function reloadedAfter(revision) {
  const paths = new Set();
  for (const [applied, reloaded] of revisionReloaded) {
    if (applied > revision) for (const path of reloaded) paths.add(path);
  }
  return paths;
}
const liveQuerySourceSymbol = Symbol.for("karst.reactive-data.refresh-source.v1");
const liveQueryProviderSymbol = Symbol.for("karst.reactive-data.provider.v1");
const liveQueriesByProvider = new Map();
const pendingLiveQueryInvocations = [];
const liveQueryByInvocation = new WeakMap();
const active = new Set();
const invocationTokens = new Map();
const invocationDepths = new Map();
const currentUsers = new Map();
// What \`currentUser()\` answers: the three values, frozen, read once here from the parent's message.
function isCurrentUserPayload(value) {
  return typeof value === "object" && value !== null && typeof value.id === "string" &&
    typeof value.name === "string" && typeof value.email === "string";
}
function frozenCurrentUser(value) {
  return value === null ? null : Object.freeze({ id: value.id, name: value.name, email: value.email });
}
// Who each request acts for, unlike \`currentUsers\` on every route with auth enabled. Only the invocation
// context holds it: no argument, event or frame hands it to authored code.
const invocationAccesses = new Map();
const insertPreparations = new Map();
const queryBindings = new Map();
const capabilityResults = new Map();
const namespaces = new Map();
// The installed application interpreter instance: installed by \`interpreted-install\`
// after ready, never baked into this bootstrap. Its query producers join the admitted set.
let linkedRuntime = null;
let interpretedQueryProducers = [];
// Every interpreted query producer an install or update of this Worker admitted: a call's binding
// to one the current record no longer serves is stale, not malformed.
const knownInterpretedProducers = new Set();
function queryProducersOfAnswer(answer) {
  const producers = answer.queryProducers.map((producer) => queryProducerKey(producer.modulePath, producer.exportName));
  for (const producer of producers) knownInterpretedProducers.add(producer);
  return producers;
}
let nextCapabilityCallId = 1;
// Program server activations: separate instances over this Worker's
// namespaces and loader, dispatched only by host-issued activation and entry ids.
const programInstances = new Map();
const programSpentIds = new Set();
// Pending program invocations by requestId: rejects the one the parent abandons at its deadline.
const programAbandons = new Map();
// Pending application linked invocations by requestId, likewise (backlog #1011).
const linkedAbandons = new Map();
let programRuntimeLoad = null;
let programRuntimeModule = null;
// Errors this Worker's own code minted. With the program runtime's own
// refusals they are the only failures marked as refusals on the wire; a value
// authored or application code threw never is, whatever its fields.
const workerRefusals = new WeakSet();

function workerRefusal(error) {
  workerRefusals.add(error);
  return error;
}

function isHostRefusal(error) {
  if (typeof error !== "object" || error === null) return false;
  return workerRefusals.has(error) || isInvocationAccessRefusal(error) ||
    (programRuntimeModule !== null && programRuntimeModule.isProgramHostRefusal(error));
}

function programRuntime() {
  if (programRuntimeLoad === null) {
    programRuntimeLoad = import(programRuntimeUrl).then((module) => {
      programRuntimeModule = module;
      return module;
    });
  }
  return programRuntimeLoad;
}

// Before any authored code runs: neither a floating rejection nor an uncaught exception authored
// work raised ends this Worker.
process.on("uncaughtException", routeUncaught);
process.on("unhandledRejection", routeRejection);
process.on("rejectionHandled", releaseHandledImmediateWrite);
function reportLinkedCallbackFault(error) {
  const fault = programRuntimeModule?.linkedCallbackFaultOf(error);
  if (fault === undefined) return false;
  workerRefusals.add(error);
  controlPostMessage({ type: "linked-callback-fault", ...fault, error: serializeError(error) });
  return true;
}

// A refusal a program callable raised with no host caller to receive it (a
// timer or microtask callback that ran after its invocation) is that
// activation's failure, not the shared Worker's: dispose only that instance
// and report it. Any other exception authored work raised in an invocation (a
// callback it scheduled: a timer, an emitter or stream listener) is a floating
// exception: reported with its request, and the Worker keeps serving. An
// exception from no invocation, or a Karst system fault (an interpreter or host
// invariant broke), may have left this Worker's state half-changed: it still
// crashes the Worker.
function routeUncaught(error) {
  if (reportLinkedCallbackFault(error)) return;
  const activationId = programRuntimeModule?.programFaultActivationOf(error);
  if (activationId !== undefined) {
    retireFaultedActivation(activationId, error);
    return;
  }
  const invocation = uncaughtInvocationOf(error);
  if (invocation === undefined || isKarstSystemFault(error)) throw error;
  reportFloating("exception", invocation.hostRequestId, error);
}

// An error this Worker, its runtime or the interpreter minted with fault \`system\`; an authored
// error's own \`fault\` field never counts.
function isKarstSystemFault(error) {
  const coded = codedCause(error);
  if (typeof coded !== "object" || coded === null) return false;
  const interpreted = programRuntimeModule?.interpreterFaultOf(coded);
  if (interpreted !== undefined) return interpreted.fault === "system";
  return isHostRefusal(coded) && coded.fault === "system";
}

// An unhandled rejection of a Promise a program created (an async
// call nobody awaited) or received from a host call (a \`.then\` derivative) is
// that activation's failure, as is a rejection carrying one of its
// tagged refusals. Any other is a floating rejection of application code: it
// cannot fail its request, which may have answered, so it is reported with its
// request and the Worker keeps serving. Node runs this listener in the async
// context that rejected the promise: an invocation's, or its caller's for a
// host round trip (the capability bridge binds its reject).
function routeRejection(reason, promise) {
  if (reportLinkedCallbackFault(reason)) return;
  if (holdUnhandledImmediateWrite(reason, promise)) return;
  const activationId = programRuntimeModule?.programPromiseActivationOf(promise)
    ?? programRuntimeModule?.programFaultActivationOf(reason);
  if (activationId !== undefined) {
    retireFaultedActivation(activationId, reason);
    return;
  }
  // Under the browser executor the synchronous store is empty here: an interpreted Promise's
  // request is the token recorded for the frame it was created or received on.
  const requestId = currentHostRequestId() ?? (browserExplicit
    ? linkedFrameRequestId(programRuntimeModule?.floatingFrameOf(promise))
    : undefined);
  reportFloating("rejection", requestId, reason);
}

function reportFloating(kind, requestId, reason) {
  let error;
  try {
    // An interpreted authored throw reports as a compiled one does: KST_UNCAUGHT_THROW with its display.
    const thrown = readAuthoredThrow(reason) === undefined
      ? programRuntimeModule?.authoredThrowDisplay(reason)
      : undefined;
    error = thrown === undefined ? serializeError(reason) : authoredThrowWire(thrown);
  } catch {
    error = { message: "a floating " + kind + " could not be read" };
  }
  try {
    controlPostMessage({ type: "floating-rejection", kind, requestId, error });
  } catch {
    controlPostMessage({ type: "floating-rejection", kind, requestId, error: { message: error.message } });
  }
}

function retireFaultedActivation(activationId, error) {
  const instance = programInstances.get(activationId);
  // Already retired: its late callback refused and there is nothing left to retire.
  if (instance === undefined) return;
  programInstances.delete(activationId);
  try {
    instance.dispose();
  } finally {
    try {
      controlPostMessage({ type: "program-activation-fault", activationId, error: serializeError(error) });
    } catch {}
  }
}

function invocationDeadlineError(deadlineMs) {
  return workerRefusal(Object.assign(
    new Error("module invocation exceeded deadlineMs=" + deadlineMs),
    { name: "ModuleDeadlineError", code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" },
  ));
}

function codedContextError() {
  return Object.assign(new Error("capability is unavailable outside an active module request"), {
    name: "ModuleContextUnavailableError",
    code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
    fault: "user",
  });
}

function codedCause(error) {
  let cursor = error;
  for (let depth = 0; depth < 8 && typeof cursor === "object" && cursor !== null; depth += 1) {
    if (typeof cursor.code === "string") return cursor;
    cursor = cursor.cause;
  }
  return error;
}

// A failed query's message holds its parameters after this mark.
function withoutQueryParameters(message) {
  const parameters = message.indexOf("\nparams:");
  return parameters < 0 ? message : message.slice(0, parameters);
}

// A capability's rejection under a failed query is the host's failure, not the author's.
function holdsHostRefusal(error) {
  let cursor = error;
  for (let depth = 0; depth < 8 && typeof cursor === "object" && cursor !== null; depth += 1) {
    if (isHostRefusal(cursor)) return true;
    cursor = cursor.cause;
  }
  return false;
}

// The text of an uncoded failure, bounded, for the project's own log. It leaves out a failed
// query's parameters.
function uncodedFailureText(error) {
  if (typeof error !== "object" || error === null) {
    return withoutQueryParameters(String(error)).slice(0, 2000);
  }
  const describe = (value) => {
    const name = typeof value.name === "string" ? value.name : "Error";
    const message = typeof value.message === "string" ? value.message : "";
    const shown = withoutQueryParameters(message);
    return shown.length > 0 ? name + ": " + shown : name;
  };
  const cause = error.cause;
  return (describe(error) +
    (typeof cause === "object" && cause !== null ? " (cause: " + describe(cause) + ")" : "")).slice(0, 2000);
}

function authoredThrowWire(thrown) {
  return {
    name: "Error", message: thrown, code: "KST_UNCAUGHT_THROW", fault: "user", thrown,
    repair: { id: "inspect-thrown-value", params: { add: [], remove: [] } },
    origin: "authored-throw",
  };
}

function serializeError(error) {
  const thrown = readAuthoredThrow(error);
  if (thrown !== undefined) return authoredThrowWire(thrown);
  const raised = error;
  error = codedCause(error);
  if (typeof error !== "object" || error === null) {
    return { message: String(error), failureText: uncodedFailureText(error) };
  }
  // An interpreter-raised error (an InterpError, or a relaxed realm error whose origin carries
  // the code) has no fault of its own; the host cannot recognize it once it crosses.
  const interpreted = programRuntimeModule?.interpreterFaultOf(error);
  return {
    name: typeof error.name === "string" ? error.name : "Error",
    message: typeof error.message === "string" ? error.message : String(error),
    ...(interpreted !== undefined ? { code: interpreted.code }
      : typeof error.code === "string" ? { code: error.code } : {}),
    ...(error.fault === "user" || error.fault === "system" ? { fault: error.fault }
      : interpreted !== undefined ? { fault: interpreted.fault } : {}),
    ...(error.repair === undefined ? {} : { repair: error.repair }),
    ...(typeof error.reason === "string" ? { reason: error.reason } : {}),
    ...(typeof error.thrown === "string" ? { thrown: error.thrown } : {}),
    ...(error.linkedMeters === undefined ? {} : { linkedMeters: error.linkedMeters }),
    ...(isHostRefusal(error) ? { origin: "refusal" } : {}),
    // A code alone answers nothing, as a Node error's ENOENT: only a code with its fault does. The
    // interpreter's runtime error is the authored code's crash too: it answers by its code, and
    // its text crosses beside it for the same log.
    ...((interpreted === undefined
      ? !(typeof error.code === "string" && (error.fault === "user" || error.fault === "system"))
      : interpreted.code === "KST_INTERPRETED_FORM_UNSUPPORTED" && interpreted.fault === "user") &&
      !holdsHostRefusal(raised)
      ? { failureText: uncodedFailureText(raised) }
      : {}),
  };
}

function codedTransportError(detail) {
  return workerRefusal(Object.assign(new Error("server module worker transport failed: " + detail), {
    name: "ModuleUnavailableError",
    code: "KST_SERVER_MODULE_UNAVAILABLE",
    fault: "system",
    repair: {
      id: "republish-version",
      params: { version: currentRevision.version, reason: "route-not-loaded" },
    },
  }));
}

function recordInvocationAccess(requestId, message) {
  if (!Object.prototype.hasOwnProperty.call(message, "access")) return;
  const { caller, userScopeProgram } = message.access;
  invocationAccesses.set(requestId, Object.freeze({
    context: Object.freeze({
      caller: caller === null
        ? null
        : Object.freeze({ id: caller.id, roles: Object.freeze([...caller.roles]) }),
    }),
    userScopeProgram,
  }));
}

function postFailure(requestId, error) {
  try {
    controlPostMessage({ type: "failure", requestId, error: serializeError(error) });
  } catch {
    // A non-cloneable authored error/repair is itself a coded transport fault.
    // This fallback is JSON-shaped; if the port is already gone, the parent
    // worker error/exit handlers settle every invocation instead.
    try {
      controlPostMessage({
        type: "failure",
        requestId,
        error: serializeError(codedTransportError("failure payload is not cloneable")),
      });
    } catch {}
  }
}

function postResult(message) {
  try {
    controlPostMessage(message);
  } catch {
    postFailure(message.requestId, codedTransportError("result is not cloneable"));
  }
}

// KST_SERVER_RESULT_NOT_TRANSPORTABLE: the author returned a value the transport cannot carry. The
// host adds the operation's name.
function resultValueRefusal({ path, type }) {
  return workerRefusal(Object.assign(new Error("KST_SERVER_RESULT_NOT_TRANSPORTABLE: " + path + " is " + type), {
    name: "ResultValueError",
    code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
    fault: "user",
    repair: { id: "return-plain-data", params: { path, type } },
  }));
}

// A server function's result. One cloning refuses for a value the author returned (a function, a
// Promise, a Response) answers that value's refusal; a clone failure no result value explains
// stays the transport's.
function postInvocationResult(message) {
  try {
    controlPostMessage(message);
  } catch {
    const refused = untransportableResultValue(message.value, false);
    postFailure(message.requestId, refused === undefined
      ? codedTransportError("result is not cloneable") : resultValueRefusal(refused));
  }
}

// A native action may return \`@solidjs/web\` \`reload(...)\` (unit) or \`respond(value, ...)\` (data),
// or throw \`redirect(...)\`. A Response cannot cross the port: the result posts the value and the raw
// X-Revalidate selection (and a thrown redirect's status and Location) apart. Every other Response
// shape, and any other thrown one, is KST_SERVER_ACTION_RESPONSE_UNSUPPORTED in both executors. A \`respond\` envelope is itself a
// Response (its \`response\` is the envelope), so it is told apart by its brand, not by \`instanceof\`.
function responseHelperRefusal(reason, detail, linkedMeters) {
  return workerRefusal(Object.assign(new Error("KST_SERVER_ACTION_RESPONSE_UNSUPPORTED: " + detail), {
    name: "ResponseHelperError",
    code: "KST_SERVER_ACTION_RESPONSE_UNSUPPORTED",
    fault: "user",
    repair: { id: "use-supported-response-helper", params: { reason } },
    ...(linkedMeters === undefined ? {} : { linkedMeters }),
  }));
}

function isResponseValue(value) {
  return value instanceof Response || isResponseEnvelope(value);
}

// The result message for one invocation value: { value } or { value, response: { revalidate? } }.
function invocationResult(value, linkedMeters) {
  if (!isResponseValue(value)) return { value };
  const envelope = isResponseEnvelope(value);
  const response = envelope ? value.response : value;
  // A nested helper (\`respond(reload(), ...)\`, \`respond(respond(...), ...)\`) carries no data value.
  const supported = !(envelope && isResponseValue(value.value)) &&
    response instanceof Response && response.status === 200 && !response.redirected &&
    (envelope || response.body === null) &&
    [...response.headers].every(([name, header]) => name === "x-revalidate" ||
      (envelope && name === "content-type" && header === "application/json"));
  const revalidate = supported ? response.headers.get("x-revalidate") : null;
  // A selection the host could not emit as a header refuses before commit, not at every replay.
  if (!supported || (revalidate !== null && (revalidate.length > ${REVALIDATE_SELECTION_LIMIT} ||
      /${REVALIDATE_SELECTION_INVALID_CHAR.source}/.test(revalidate)))) {
    throw responseHelperRefusal("unsupported-response",
      "a server action returns only reload(...) or respond(value, ...) with status 200 and a revalidate selection",
      linkedMeters);
  }
  return { value: envelope ? value.value : undefined, response: revalidate === null ? {} : { revalidate } };
}

// A direct server reference hands its caller a returned or thrown \`respond\` envelope's value only
// (\`createServerReference\` unwraps it, as an HTTP caller decodes it). The compiled action is
// therefore called through this recorder, which keeps what the authored function itself returned
// or threw for the classification above; the reference's own result is not consulted.
function recordedAction(fn, outcome) {
  return function action(...args) {
    let result;
    try {
      result = Reflect.apply(fn, this, args);
    } catch (error) {
      outcome.thrown = true;
      outcome.value = error;
      throw error;
    }
    if (result === null || (typeof result !== "object" && typeof result !== "function") ||
        typeof result.then !== "function") {
      outcome.returned = true;
      outcome.value = result;
      return result;
    }
    return Promise.resolve(result).then((value) => {
      outcome.returned = true;
      outcome.value = value;
      return value;
    }, (error) => {
      outcome.thrown = true;
      outcome.value = error;
      throw error;
    });
  };
}

// The authored throw behind a reference's rejection: the recorded value when the rejection is it,
// or the value upstream unwrapped from it. Any other rejection (a deadline, a context fault) is its own.
function authoredRejection(outcome, error) {
  if (outcome === undefined || !outcome.thrown) return error;
  const thrown = outcome.value;
  return thrown === error || (isResponseEnvelope(thrown) && thrown.value === error) ? thrown : error;
}

const redirectStatuses = new Set([301, 302, 303, 307, 308]);

function emittableHeaderValue(value) {
  return value.length <= ${REVALIDATE_SELECTION_LIMIT} && !/${REVALIDATE_SELECTION_INVALID_CHAR.source}/.test(value);
}

// A thrown \`redirect(...)\` is the invocation's outcome, as upstream's transport delivers it: the
// host commits it with the attempt's writes discarded. Only its Location and an optional revalidate
// selection may ride along; the target must be http(s), as upstream's composed-header check requires.
function thrownRedirectResult(error, linkedMeters) {
  if (!(error instanceof Response) || isResponseEnvelope(error) || !redirectStatuses.has(error.status) ||
      error.body !== null || !error.headers.has("location")) {
    throw responseHelperRefusal("thrown",
      "a server action throws only redirect(...); other response helpers are returned", linkedMeters);
  }
  const location = error.headers.get("location");
  const revalidate = error.headers.get("x-revalidate");
  let target = false;
  try {
    const protocol = new URL(location, "http://base.invalid").protocol;
    target = protocol === "http:" || protocol === "https:";
  } catch {}
  if (!target || location.length === 0 || !emittableHeaderValue(location) ||
      (revalidate !== null && !emittableHeaderValue(revalidate)) ||
      ![...error.headers].every(([name]) => name === "location" || name === "x-revalidate")) {
    throw responseHelperRefusal("unsupported-response",
      "a thrown redirect carries only an http(s) Location and a revalidate selection", linkedMeters);
  }
  return {
    value: undefined,
    response: {
      redirect: { status: error.status, location },
      ...(revalidate === null ? {} : { revalidate }),
    },
  };
}

function invocationArgs(message) {
  if (!Array.isArray(message.nativeArguments) || message.nativeArguments.length === 0) {
    return message.args;
  }
  const args = [...message.args];
  for (const row of message.nativeArguments) {
    if (row.kind === "form-data") {
      const form = new FormData();
      for (const [name, value] of row.entries) form.append(name, value);
      args[row.index] = form;
    } else if (row.kind === "url-search-params") {
      args[row.index] = new URLSearchParams(row.entries);
    } else {
      throw codedTransportError("native invocation argument is malformed");
    }
  }
  return args;
}

installCapabilityBridge((requestId, path, args, trustedDatabasePacket = false, system = false) => {
  if (!active.has(requestId)) return Promise.reject(codedContextError());
  const callId = nextCapabilityCallId++;
  return new Promise((resolve, reject) => {
    // Rejected in the calling request's async context, so a floating rejection names its request.
    capabilityResults.set(callId, { resolve, reject: AsyncResource.bind(reject) });
    try {
      controlPostMessage({
        type: "capability-call",
        requestId,
        callId,
        path,
        args,
        ...(trustedDatabasePacket ? { trustedDatabasePacket: true } : {}),
        ...(system ? { system: true } : {}),
      });
    } catch {
      capabilityResults.delete(callId);
      reject(codedTransportError("capability arguments are not cloneable"));
    }
  });
}, () => currentRevision.version, ${JSON.stringify(input.authEnabled)});

${input.databaseEngine === "sqlite" ? "refuseAuthoredDrizzle();" : ""}
${
  input.collectionSchema === undefined
    ? ""
    : `const { collectionDialect } = await import(new URL(${JSON.stringify(`__karst/collection-dialect-${input.databaseEngine}.js`)}, moduleRoot));`
}

configureServerFunctionsServer({
  endpoint: "/_server",
  provideEvent: (event, run) => browserExplicit
    ? requestEventStore.run(event, run)
    : provideRequestEvent(event, run),
  wrapInvocation: async (run, info) => {
    // A UI render's direct call reaches only the render adapter's read binder, which crosses to
    // the host's read-only snapshot path. It never owns a module invocation context here.
    if (info.event && info.event.locals && info.event.locals[uiRenderStateSymbol] !== undefined) {
      return run();
    }
    const requestId = info.event && info.event.locals && info.event.locals.__karstRequestId;
    if (!Number.isSafeInteger(requestId) || !active.has(requestId)) throw codedContextError();
    if (info.direct) {
      const index = pendingLiveQueryInvocations.length - 1;
      const token = pendingLiveQueryInvocations[index];
      if (token) {
        pendingLiveQueryInvocations.splice(index, 1);
        if (token.association.sourceServerReferenceId !== info.id) {
          throw codedInvalidLayout("managed live query source is malformed");
        }
        const cacheKey = Reflect.apply(
          token.association.query.keyFor,
          token.association.query,
          info.args,
        );
        if (cacheKey !== token.cacheKey) {
          throw codedInvalidLayout("managed live query key is malformed");
        }
        liveQueryByInvocation.set(info.event, token.association);
      }
    }
    // A call from inside a transaction callback is work of that transaction.
    const databaseScope = currentDatabaseScope();
    invocationDepths.set(requestId, (invocationDepths.get(requestId) || 0) + 1);
    let timer;
    const deadline = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(
        new Error("module invocation exceeded deadlineMs=" + deadlineMs),
        { name: "ModuleDeadlineError", code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" },
      )), deadlineMs);
      timer.unref && timer.unref();
    });
    try {
      if (browserExplicit) {
        const entered = invocationTokens.get(requestId);
        if (entered === undefined) throw codedContextError();
        // Mint the token before the emitted function captures it.
        const token = createInvocationToken(
          requestId, currentUsers.has(requestId), currentUsers.get(requestId) ?? null,
          invocationAccesses.get(requestId),
          (candidateRequestId) => active.has(candidateRequestId),
          insertPreparations.get(requestId), databaseScope, entered.hostRequestId,
        );
        invocationTokens.set(requestId, token);
        requestEvents.set(token, info.event);
        // Solid's zero-argument run must enter synchronously so the generated
        // adapter captures the token before any native await yields.
        const value = await Promise.race([withInvocation(token, run), deadline]);
        if (invocationDepths.get(requestId) === 1) await refuseUnawaitedDatabaseWork(requestId, deadline);
        return value;
      }
      const value = await runWithInvocation(
        requestId, currentUsers.has(requestId), currentUsers.get(requestId) ?? null,
        invocationAccesses.get(requestId),
        (candidateRequestId) => active.has(candidateRequestId),
        insertPreparations.get(requestId),
        () => Promise.race([Promise.resolve().then(run), deadline]),
        databaseScope,
        info.event.locals.__karstHostRequestId,
      );
      if (invocationDepths.get(requestId) === 1) await refuseUnawaitedDatabaseWork(requestId, deadline);
      return value;
    } finally {
      const depth = (invocationDepths.get(requestId) || 1) - 1;
      if (depth === 0) {
        invocationDepths.delete(requestId);
        active.delete(requestId);
        forgetImmediateWrites(requestId);
        currentUsers.delete(requestId);
        invocationAccesses.delete(requestId);
        insertPreparations.delete(requestId);
        queryBindings.delete(requestId);
      } else {
        invocationDepths.set(requestId, depth);
      }
      if (timer !== undefined) clearTimeout(timer);
    }
  },
  // Installed whatever the boot roster holds: a re-import may add the first live query.
  async transformDirectResult(value, options) {
    const association = liveQueryByInvocation.get(options.event);
    liveQueryByInvocation.delete(options.event);
    if (!association) return value;
    if (association.sourceServerReferenceId !== options.id ||
        !isResponseEnvelope(value) || value.response === undefined) {
      throw codedInvalidLayout("direct managed query binding association is unavailable");
    }
    if (value.response.headers.get("x-karst-query-envelope") !== "3") {
      throw codedInvalidLayout("direct managed query envelope is unavailable");
    }
    const binding = value.response.headers.get("x-karst-query-binding");
    if (typeof binding !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(binding)) {
      throw codedInvalidLayout("direct managed query binding is unavailable");
    }
    const first = Reflect.apply(association.query.keyFor, association.query, options.args);
    const second = Reflect.apply(association.query.keyFor, association.query, options.args);
    if (typeof first !== "string" || first !== second || !first.startsWith(association.routerKey)) {
      throw codedInvalidLayout("direct managed query key is unavailable");
    }
    const context = sharedConfig.context;
    if (context?.async !== true || typeof context.serialize !== "function") {
      throw codedInvalidLayout("pinned Solid hydration serializer shape drifted");
    }
    let payload;
    try {
      payload = await value.response.clone().json();
    } catch {
      throw codedInvalidLayout("direct managed query response is unavailable");
    }
    const metadata = payload && typeof payload === "object"
      ? payload.karstQuery : undefined;
    if (!metadata || typeof metadata !== "object" ||
        metadata.revision !== 3 || metadata.queryKey !== first ||
        metadata.sourceServerReferenceId !== association.sourceServerReferenceId ||
        metadata.binding !== binding) {
      throw codedInvalidLayout("direct managed query metadata is unavailable");
    }
    context.serialize("_$karst.query-binding:" + first, metadata);
    return value;
  },
});

// The loader state the application interpreter instance and every program activation share. They keep
// it for later updates and rekeys, so its revision, image, version, descriptor directory and module
// snapshot are read from the current revision on each use.
const serverInterpreterHost = Object.freeze({
  moduleRoot: moduleRootPath,
  get revision() { return currentRevision.revision; },
  get releaseImageId() { return currentRevision.releaseImageId; },
  get version() { return currentRevision.version; },
  get descriptorDirectory() { return currentRevision.descriptorDirectory; },
  get modules() { return currentRevision.modules; },
  reloadedAfter,
  loaderEnvironmentAbi,
  namespaces,
  importModule: importServerModule,
  frameCarrier: Object.freeze({
    run: runWithLinkedFrame,
    current: currentLinkedFrame,
    ...(browserExplicit ? { retain: retainLinkedFrame } : {}),
  }),
  explicitFrames: browserExplicit,
  get environmentNames() { return environmentNames; },
  serverCommitBoundary: interpretedCommitBoundary,
});

// The parent's alias rows: each image this Worker serves and the execution revision it was admitted
// under, \`[releaseImageId, revision]\`.
function wellFormedAliases(rows) {
  return Array.isArray(rows) && rows.every((row) => Array.isArray(row) && row.length === 2 &&
    typeof row[0] === "string" && Number.isSafeInteger(row[1]) && row[1] >= 0);
}

async function handleProgramActivate(message) {
  const requestId = message.requestId;
  try {
    if (
      !(message.flags instanceof SharedArrayBuffer) || typeof message.recordId !== "string" ||
      !Array.isArray(message.units) || typeof message.binding !== "object" || message.binding === null ||
      !wellFormedAliases(message.aliases) || typeof message.serverExecutionImageId !== "string"
    ) {
      throw codedTransportError("Program activation payload is malformed");
    }
    const flags = new Int32Array(message.flags);
    const { activateProgramServer } = await programRuntime();
    const aliasRevisions = new Map(message.aliases);
    const activation = await activateProgramServer(serverInterpreterHost, {
      program: { recordId: message.recordId, record: message.record, units: message.units, binding: message.binding },
      aliases: new Set(aliasRevisions.keys()),
      aliasRevisions,
      serverExecutionImageId: message.serverExecutionImageId,
      spentActivationIds: programSpentIds,
      // Per-activation deadline handshake: the parent arms this activation's
      // deadline and watchdog before any module import or initialization.
      beginActivation: (activationDeadlineMs) => {
        controlPostMessage({
          type: "program-activation-start",
          requestId,
          deadlineMs: activationDeadlineMs,
          flags: message.flags,
        });
        while (Atomics.load(flags, 1) === 0) Atomics.wait(flags, 1, 0);
        return Atomics.load(flags, 1) === 1;
      },
      cancelled: () => Atomics.load(flags, 0) !== 0,
    });
    // Entries are published only after initialization succeeded.
    programInstances.set(activation.activationId, activation);
    postResult({
      type: "result",
      requestId,
      value: {
        activationId: activation.activationId,
        recordId: activation.recordId,
        instanceId: activation.instanceId,
        entryIds: [...activation.entryIds],
        querySourceIds: [...activation.querySourceIds],
        binding: activation.binding,
        pinnedReleaseImageId: activation.pinnedReleaseImageId,
      },
    });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// Application interpreted install: the record and its roster units, from the host
// child. \`mode: "fresh"\` instantiates and answers the generation-level interpreted state;
// \`mode: "update"\` prepares the record's in-place update on the installed instance (units the
// running record holds arrive as null) and answers whether it can apply in place. Nothing runs.
function interpretedInstallControl(message, requestId, flags) {
  return {
    beginActivation: (activationDeadlineMs) => {
      controlPostMessage({
        type: "program-activation-start",
        requestId,
        deadlineMs: activationDeadlineMs,
        flags: message.flags,
      });
      while (Atomics.load(flags, 1) === 0) Atomics.wait(flags, 1, 0);
      return Atomics.load(flags, 1) === 1;
    },
    cancelled: () => Atomics.load(flags, 0) !== 0,
  };
}

async function handleInterpretedInstall(message) {
  const requestId = message.requestId;
  try {
    if (
      !(message.flags instanceof SharedArrayBuffer) || (message.mode !== "fresh" && message.mode !== "update") ||
      typeof message.recordId !== "string" || !Array.isArray(message.units)
    ) {
      throw codedTransportError("interpreted install payload is malformed");
    }
    const flags = new Int32Array(message.flags);
    const control = interpretedInstallControl(message, requestId, flags);
    const request = { recordId: message.recordId, record: message.record, units: message.units };
    // The current revision's compiled route ids.
    const solidIds = new Set(routes.map((route) => route.id));
    if (message.mode === "update") {
      if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to update");
      const prepared = await linkedRuntime.prepareUpdate(request, control);
      const overlap = prepared.inPlace ? prepared.routeIds.find((id) => solidIds.has(id)) : undefined;
      if (overlap !== undefined || Atomics.load(flags, 0) !== 0) {
        linkedRuntime.discardUpdate(message.recordId);
        throw overlap !== undefined
          ? codedInvalidLayout("interpreted and Solid route ids overlap: " + overlap)
          : codedInvalidLayout("interpreted activation exceeded its deadline");
      }
      postResult({ type: "result", requestId, value: prepared });
      return;
    }
    if (linkedRuntime !== null) throw codedInvalidLayout("an interpreter instance is already installed");
    const { installApplicationInterpreted } = await programRuntime();
    const installed = await installApplicationInterpreted(serverInterpreterHost, request, control);
    const answer = installed.answer();
    const overlap = answer.routeIds.find((id) => solidIds.has(id));
    if (overlap !== undefined || Atomics.load(flags, 0) !== 0) {
      installed.dispose();
      throw overlap !== undefined
        ? codedInvalidLayout("interpreted and Solid route ids overlap: " + overlap)
        : codedInvalidLayout("interpreted activation exceeded its deadline");
    }
    linkedRuntime = installed;
    interpretedQueryProducers = queryProducersOfAnswer(answer);
    postResult({ type: "result", requestId, value: answer });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// Apply the prepared in-place update. The parent posts it only after it held new
// interpreted calls and drained the running ones; floating work those calls left running ends
// first (by its invocation deadline), before the deadline handshake. On commit the interpreted
// route and query rows are the target's; a refusal or a KST_SERVER_MODULE_INIT_FAILED failure leaves the running
// instance and its state. \`provisional: true\` applies without the commit (the answer is
// \`{ applied }\`): \`interpreted-commit\` keeps it, \`interpreted-abort\` restores the record applied
// over. Its schema is a preview revision (\`schema-preview-prepare\`), swapped provisionally; a
// save's is an ordinary one, swapped after the commit.
async function handleInterpretedApply(message) {
  const requestId = message.requestId;
  // A refusal before the runtime takes the candidate drops it: the parent no longer tracks it.
  const refuse = (error) => {
    linkedRuntime?.discardUpdate(message.recordId);
    throw error;
  };
  try {
    if (
      !(message.flags instanceof SharedArrayBuffer) || typeof message.recordId !== "string" ||
      (message.provisional !== undefined && message.provisional !== true)
    ) {
      refuse(codedTransportError("interpreted apply payload is malformed"));
    }
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to update");
    await linkedRuntime.tailsEnded();
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to update");
    const provisional = message.provisional === true;
    const schemaRevision = message.schemaRevision;
    const schema = schemaRevision === undefined ? undefined : preparedRevisions.get(schemaRevision);
    if (schemaRevision !== undefined && schema?.schema === undefined) {
      refuse(codedInvalidLayout("schema revision is not prepared: " + schemaRevision));
    }
    if (schema !== undefined && (schema.preview === true) !== provisional) {
      refuse(codedTransportError("interpreted apply payload is malformed"));
    }
    const flags = new Int32Array(message.flags);
    const control = interpretedInstallControl(message, requestId, flags);
    const outcome = provisional
      ? linkedRuntime.applyProvisional(message.recordId, control)
      : linkedRuntime.applyUpdate(message.recordId, control);
    if (provisional ? outcome.applied : outcome.committed) {
      if (provisional) provisionalRecord = message.recordId;
      interpretedQueryProducers = queryProducersOfAnswer(outcome.answer);
      // A refusal or KST_SERVER_MODULE_INIT_FAILED leaves the schema unswapped; the parent discards the revision. A swap
      // that throws after the apply leaves this Worker's state unknown: it refuses every later
      // message and answers so, and the parent retires it.
      if (schema !== undefined) {
        try {
          if (message.swapFault === true) throw codedInvalidLayout("injected schema swap fault");
          if (provisional) applyProvisionalSchema(schemaRevision, schema);
          else applySchemaRevision(schemaRevision, schema);
        } catch {
          applyFailed = true;
          postResult({ type: "result", requestId, value: { schemaSwap: "failed" } });
          return;
        }
      }
    }
    postResult({ type: "result", requestId, value: outcome });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// Abort the provisionally applied \`recordId\`: the record, entries, module set and changed cells
// applied over run again (the runtime's abort), and a provisional schema is assigned back, so the
// installed database, the current revision and \`schemaRevisionAt\` are the saved ones exactly; its
// revision joins \`abortedRevisions\`. Nothing is written or imported. Floating work ends first; a
// call or tail still running refuses \`invocation-in-flight\` and changes nothing. Runs no authored
// code, so it takes no deadline handshake.
async function handleInterpretedAbort(message) {
  const requestId = message.requestId;
  try {
    if (typeof message.recordId !== "string") throw codedTransportError("interpreted abort payload is malformed");
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to abort");
    await linkedRuntime.tailsEnded();
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to abort");
    const outcome = linkedRuntime.abortProvisional(message.recordId);
    if (outcome.aborted) {
      provisionalRecord = undefined;
      interpretedQueryProducers = queryProducersOfAnswer(outcome.answer);
      const saved = provisionalSchema;
      if (saved !== undefined) {
        provisionalSchema = undefined;
        try {
          collectionInstall.replace(saved.installed);
          currentRevision = saved.currentRevision;
          schemaRevisionAt = saved.schemaRevisionAt;
          revisionProducers.delete(saved.revision);
          abortedRevisions.add(saved.revision);
        } catch {
          applyFailed = true;
          postResult({ type: "result", requestId, value: { schemaSwap: "failed" } });
          return;
        }
      }
    }
    postResult({ type: "result", requestId, value: outcome });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// Commit the provisionally applied \`recordId\`. A provisional schema stays installed only until the
// save's own revision (\`schemaRevision\`, an ordinary prepared one) swaps in, in this turn; the
// two come together or not at all. Nothing is held: calls on the target keep running on it.
function handleInterpretedCommit(message) {
  const requestId = message.requestId;
  try {
    const schemaRevision = message.schemaRevision;
    if (
      typeof message.recordId !== "string" ||
      (schemaRevision !== undefined &&
        (!Number.isSafeInteger(schemaRevision) || schemaRevision <= currentRevision.revision)) ||
      (schemaRevision === undefined) !== (provisionalSchema === undefined)
    ) {
      throw codedTransportError("interpreted commit payload is malformed");
    }
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to commit");
    const schema = schemaRevision === undefined ? undefined : preparedRevisions.get(schemaRevision);
    if (schemaRevision !== undefined && (schema?.schema === undefined || schema.preview === true)) {
      throw codedInvalidLayout("schema revision is not prepared: " + schemaRevision);
    }
    const answer = linkedRuntime.commitProvisional(message.recordId);
    provisionalRecord = undefined;
    provisionalSchema = undefined;
    interpretedQueryProducers = queryProducersOfAnswer(answer);
    if (schema !== undefined) {
      try {
        applySchemaRevision(schemaRevision, schema);
      } catch {
        applyFailed = true;
        postResult({ type: "result", requestId, value: { schemaSwap: "failed" } });
        return;
      }
    }
    postResult({ type: "result", requestId, value: answer });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// Apply a project environment change in place: \`changes\` (a name with its value, or null to
// delete it) are written to this Worker's environment, \`names\` replaces the \`.env\` name list
// and, when a \`PUBLIC_\` value changed, \`publicEnvironment\` replaces the object \`import.meta.env\`
// reads. The application instance and every live program instance whose rows changed then update
// with unchanged code, all or none (applyServerEnvironment). The parent holds new interpreted
// calls and UI renders and drained the running ones (program calls too for a \`PUBLIC_\` change);
// floating work ends first. From the write to the answer nothing awaits, so no other message
// sees a half-applied environment. A refusal, a failure or a throw restores the environment, the
// name list and the object. The answer never carries a thrown message.
async function handleEnvironmentApply(message) {
  const requestId = message.requestId;
  try {
    const changes = message.changes;
    const publicNext = message.publicEnvironment;
    if (
      !(message.flags instanceof SharedArrayBuffer) || !Number.isSafeInteger(message.deadlineMs) ||
      !Array.isArray(changes) ||
      !changes.every((row) => Array.isArray(row) && row.length === 2 && typeof row[0] === "string" &&
        (row[1] === null || typeof row[1] === "string")) ||
      !Array.isArray(message.names) || !message.names.every((name) => typeof name === "string") ||
      (publicNext !== undefined && (typeof publicNext !== "object" || publicNext === null ||
        !Object.values(publicNext).every((value) => typeof value === "string")))
    ) {
      throw codedTransportError("environment apply payload is malformed");
    }
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to update");
    const { applyServerEnvironment } = await programRuntime();
    await linkedRuntime.tailsEnded();
    // A program's rows change only with a \`PUBLIC_\` value, for which the parent holds its calls.
    if (publicNext !== undefined) {
      for (const instance of [...programInstances.values()]) await instance.tailsEnded();
    }
    if (linkedRuntime === null) throw codedInvalidLayout("no interpreter instance is installed to update");
    // The rows are read from \`process.env\`: native code that replaced it left an object this
    // write does not reach, so no row would differ.
    if (globalThis.process?.env !== workerEnvironment) {
      postResult({ type: "result", requestId, value: {
        applied: false,
        reason: "environment-replaced",
        detail: "native code of the generation replaced process.env",
      } });
      return;
    }
    const flags = new Int32Array(message.flags);
    const previous = {
      values: changes.map(([name]) => [name, workerEnvironment[name]]),
      names: environmentNames,
      publicEnvironment,
    };
    const restore = () => {
      for (const [name, value] of previous.values) {
        if (value === undefined) delete workerEnvironment[name];
        else workerEnvironment[name] = value;
      }
      environmentNames = previous.names;
      publicEnvironment = previous.publicEnvironment;
    };
    let outcome;
    try {
      for (const [name, value] of changes) {
        if (value === null) delete workerEnvironment[name];
        else workerEnvironment[name] = value;
      }
      environmentNames = Object.freeze([...message.names]);
      if (publicNext !== undefined) publicEnvironment = Object.freeze({ ...publicNext });
      outcome = applyServerEnvironment({
        instances: publicNext === undefined ? [linkedRuntime] : [linkedRuntime, ...programInstances.values()],
        deadlineMs: message.deadlineMs,
        control: interpretedInstallControl(message, requestId, flags),
        version: currentRevision.version,
      });
    } catch (error) {
      restore();
      throw error;
    }
    if (!outcome.applied) restore();
    postResult({ type: "result", requestId, value: outcome });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// In-place update of a live activation. The parent
// posts it only after the activation's invocations drained and holds new ones.
async function handleProgramUpdate(message) {
  const requestId = message.requestId;
  try {
    if (
      !(message.flags instanceof SharedArrayBuffer) || typeof message.recordId !== "string" ||
      !Array.isArray(message.units) || typeof message.binding !== "object" || message.binding === null ||
      typeof message.activationId !== "string" || message.binding.activationId !== message.activationId ||
      !wellFormedAliases(message.aliases) || typeof message.serverExecutionImageId !== "string"
    ) {
      throw codedTransportError("Program update payload is malformed");
    }
    const runtime = await programRuntime();
    const instance = programInstances.get(message.activationId);
    if (instance === undefined) throw runtime.programWorkerDispatchRefusal(message.activationId, null);
    const flags = new Int32Array(message.flags);
    const aliasRevisions = new Map(message.aliases);
    await instance.update({
      program: { recordId: message.recordId, record: message.record, units: message.units, binding: message.binding },
      aliases: new Set(aliasRevisions.keys()),
      aliasRevisions,
      serverExecutionImageId: message.serverExecutionImageId,
      // The same per-activation deadline handshake as activation.
      beginActivation: (activationDeadlineMs) => {
        controlPostMessage({
          type: "program-activation-start",
          requestId,
          deadlineMs: activationDeadlineMs,
          flags: message.flags,
        });
        while (Atomics.load(flags, 1) === 0) Atomics.wait(flags, 1, 0);
        return Atomics.load(flags, 1) === 1;
      },
      cancelled: () => Atomics.load(flags, 0) !== 0,
    });
    postResult({
      type: "result",
      requestId,
      value: {
        activationId: instance.activationId,
        programRevisionId: instance.programRevisionId,
        recordId: instance.recordId,
        entryIds: [...instance.entryIds],
        querySourceIds: [...instance.querySourceIds],
        sourceReleaseImageId: instance.sourceReleaseImageId,
        binding: instance.binding,
      },
    });
  } catch (error) {
    postFailure(requestId, error);
  }
}

async function handleProgramInvoke(message) {
  const requestId = message.requestId;
  active.add(requestId);
  // Registered before any await, so the parent's later cancel always finds it.
  let abandon;
  const abandoned = new Promise((_resolve, reject) => {
    abandon = reject;
  });
  abandoned.catch(() => {});
  programAbandons.set(requestId, abandon);
  try {
    if (Object.prototype.hasOwnProperty.call(message, "currentUser")) {
      const value = message.currentUser;
      if (value !== null && !isCurrentUserPayload(value)) {
        throw codedTransportError("currentUser payload is malformed");
      }
      currentUsers.set(requestId, frozenCurrentUser(value));
    }
    recordInvocationAccess(requestId, message);
    if (typeof message.encodedArgs !== "string" || !(message.cancelFlag instanceof SharedArrayBuffer)) {
      throw codedTransportError("Program invocation payload is malformed");
    }
    const runtime = await programRuntime();
    const decodedArgs = runtime.decodeTransportTuple(message.encodedArgs);
    if (!decodedArgs.ok || !Array.isArray(decodedArgs.value)) throw codedTransportError("Program invocation tuple is malformed");
    const instance = programInstances.get(message.activationId);
    if (instance === undefined) {
      const { programWorkerDispatchRefusal } = await programRuntime();
      throw programWorkerDispatchRefusal(message.activationId, message.entryId);
    }
    const cancelView = new Int32Array(message.cancelFlag);
    let insertPreparation;
    if (message.insertPreparation !== undefined) {
      const candidate = message.insertPreparation;
      if (
        typeof candidate !== "object" || candidate === null ||
        typeof candidate.mutationId !== "string" || candidate.mutationId.length === 0 ||
        typeof candidate.contexts !== "object" || candidate.contexts === null
      ) throw codedTransportError("insert preparation payload is malformed");
      insertPreparation = {
        mutationId: candidate.mutationId,
        contexts: candidate.contexts,
        nextAllocationOrdinal: 0,
      };
    }
    const result = await runWithInvocation(
      requestId,
      currentUsers.has(requestId),
      currentUsers.get(requestId) ?? null,
      invocationAccesses.get(requestId),
      (candidateRequestId) => active.has(candidateRequestId),
      insertPreparation,
      () => instance.invoke({
        entryId: message.entryId,
        args: decodedArgs.value,
        requestId: typeof message.hostRequestId === "string" ? message.hostRequestId : "req:" + requestId,
        nowMs: message.nowMs,
        cancelled: () => Atomics.load(cancelView, 0) !== 0,
        expired: () => Atomics.load(cancelView, 0) === ${CANCELLED_AT_DEADLINE},
        abandoned,
      }),
      undefined,
      message.hostRequestId,
    );
    await refuseUnawaitedDatabaseWork(requestId, abandoned);
    postResult({ type: "result", requestId, value: result.value, linkedMeters: result.meters });
  } catch (error) {
    postFailure(requestId, error);
  } finally {
    programAbandons.delete(requestId);
    active.delete(requestId);
    forgetImmediateWrites(requestId);
    currentUsers.delete(requestId);
    invocationAccesses.delete(requestId);
  }
}

async function handleControlMessage(message) {
  if (message.type === "import-permit") return;
  // After a failed re-import apply registration is partly done: refuse everything until the
  // parent, which retired this Worker, terminates it.
  if (applyFailed) {
    if (typeof message.requestId === "number") {
      postFailure(message.requestId, codedInvalidLayout("the Worker failed a server re-import apply"));
    }
    return;
  }
  if (message.type === "interpreted-install") {
    await handleInterpretedInstall(message);
    return;
  }
  if (message.type === "interpreted-apply") {
    await handleInterpretedApply(message);
    return;
  }
  if (message.type === "interpreted-abort") {
    await handleInterpretedAbort(message);
    return;
  }
  if (message.type === "interpreted-commit") {
    handleInterpretedCommit(message);
    return;
  }
  if (message.type === "interpreted-discard") {
    linkedRuntime?.discardUpdate(message.recordId);
    postResult({ type: "result", requestId: message.requestId, value: null });
    return;
  }
  if (message.type === "environment-apply") {
    await handleEnvironmentApply(message);
    return;
  }
  if (message.type === "program-activate") {
    await handleProgramActivate(message);
    return;
  }
  if (message.type === "program-invoke") {
    await handleProgramInvoke(message);
    return;
  }
  if (message.type === "program-update") {
    await handleProgramUpdate(message);
    return;
  }
  if (message.type === "program-cancel") {
    // The parent's semantic deadline: settle the invocation now, coded. The
    // cancel cell already stops interpreted evaluation at its next checkpoint.
    programAbandons.get(message.requestId)?.(invocationDeadlineError(message.deadlineMs));
    return;
  }
  if (message.type === "program-retire") {
    // Disposes only this activation's instance: its cells, callables and
    // lifetime, and settles its pending invocations (KST_PROGRAM_DISPATCH_REFUSED). The base
    // program, the namespaces and other activations stay.
    const instance = programInstances.get(message.activationId);
    programInstances.delete(message.activationId);
    try {
      instance?.dispose();
      postResult({ type: "result", requestId: message.requestId, value: null });
    } catch (error) {
      postFailure(message.requestId, error);
    }
    return;
  }
  if (message.type === "capability-result") {
    const pending = capabilityResults.get(message.callId);
    if (pending === undefined) return;
    capabilityResults.delete(message.callId);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(workerRefusal(errorFromMessage(message.error)));
    return;
  }
  if (message.type === "cancel") {
    const render = uiRenders.get(message.requestId);
    if (render !== undefined) detachUiRender(message.requestId, render);
    // An HTTP entry: abort its request signal, and stop and acknowledge a streaming body.
    httpAborts.get(message.requestId)?.abort();
    const stream = httpStreams.get(message.requestId);
    if (stream !== undefined) cancelHttpStream(stream);
    // A linked invocation's semantic deadline: settle it now (KST_SERVER_DEADLINE_EXCEEDED). The
    // cancel cell already stops interpreted evaluation at its next checkpoint.
    if (typeof message.deadlineMs === "number") {
      linkedAbandons.get(message.requestId)?.(invocationDeadlineError(message.deadlineMs));
    }
    return;
  }
  if (message.type === "http-abort") {
    // The client left before the head: the handler's request signal aborts; it runs on.
    httpAborts.get(message.requestId)?.abort();
    return;
  }
  if (message.type === "http-credit") {
    const stream = httpStreams.get(message.requestId);
    if (stream === undefined || !Number.isSafeInteger(message.n) || message.n <= 0) return;
    stream.credit += message.n;
    void pumpHttpStream(stream);
    return;
  }
  if (message.type === "ui-deadline") {
    // Render deadline after the shell: the adapter abandons the render and answers "deadline" itself.
    uiRenders.get(message.requestId)?.deadline.abort();
    return;
  }
  if (message.type === "ui-drop") {
    const installation = uiInstalls.get(message.installKey);
    uiInstalls.delete(message.installKey);
    uiPlans.delete(message.installKey);
    uiNativeRouters.delete(message.installKey);
    uiServerIdentities.delete(message.installKey);
    installation?.then((installed) => installed.dispose(), () => undefined);
    return;
  }
  if (message.type === "ui-render") {
    await handleUiRender(message);
    return;
  }
  if (message.type === "ui-frame-render") {
    await handleUiFrameRender(message);
    return;
  }
  if (message.type === "ui-level-search") {
    await handleUiLevelSearch(message);
    return;
  }
  if (message.type === "ui-frame-ack") {
    const pending = uiRenders.get(message.requestId)?.acks?.get(message.seq);
    if (pending === undefined) return;
    uiRenders.get(message.requestId).acks.delete(message.seq);
    if (message.ok === true) pending.resolve();
    else pending.reject(errorFromMessage(message.error || { message: "Frame record refused" }));
    return;
  }
  if (message.type === "ui-read-result") {
    const render = uiRenders.get(message.requestId);
    const pending = render && render.reads.get(message.callId);
    if (pending === undefined) return;
    render.reads.delete(message.callId);
    if (message.ok === true) {
      pending.resolve({ status: message.status, headers: message.headers, body: message.body });
    } else {
      pending.reject(errorFromMessage(message.error || { message: "render read failed" }));
    }
    return;
  }
  if (message.type === "server-reimport-prepare") {
    await handleReimportPrepare(message);
    return;
  }
  if (message.type === "server-reimport-apply") {
    handleReimportApply(message);
    return;
  }
  if (message.type === "schema-revision-prepare") {
    await handleSchemaRevisionPrepare(message);
    return;
  }
  if (message.type === "schema-preview-prepare") {
    handleSchemaPreviewPrepare(message);
    return;
  }
  if (message.type === "server-reimport-discard") {
    // The applied provisional schema's revision is no longer prepared: only an abort or commit ends it.
    if (provisionalSchema?.revision === message.revision) {
      postFailure(message.requestId, codedTransportError("server re-import discard payload is malformed"));
      return;
    }
    discardedRevisions.add(message.revision);
    preparedRevisions.delete(message.revision);
    postResult({ type: "result", requestId: message.requestId, value: null });
    return;
  }
  if (message.type === "retire-linked") {
    // Floating interpreted work ends first, by its invocation deadline; the parent bounds the wait.
    const retiring = linkedRuntime;
    await retiring?.tailsEnded();
    retiring?.dispose();
    if (linkedRuntime === retiring) linkedRuntime = null;
    interpretedQueryProducers = [];
    // Disposal retires an applied provisional update whole; the Worker is ending, nothing is restored.
    provisionalRecord = undefined;
    provisionalSchema = undefined;
    try { controlPostMessage({ type: "linked-retired" }); } catch {}
    return;
  }
  if (message.type !== "invoke" && message.type !== "http-entry") return;
  const requestId = message.requestId;
  active.add(requestId);
  if (!Array.isArray(message.queryBindings)) {
    active.delete(requestId);
    postFailure(requestId, codedTransportError("query binding payload is malformed"));
    return;
  }
  // The execution revision the call's alias was admitted under: its query bindings name that
  // revision's producers.
  const callRevision = message.revision;
  // A provisional schema revision an abort ended: the call was admitted under the preview, whose
  // code and schema no longer run. Stale, never malformed.
  if (abortedRevisions.has(callRevision)) {
    active.delete(requestId);
    try { controlPostMessage({ type: "stale", requestId }); } catch {}
    return;
  }
  const callProducers =
    callRevision === currentRevision.revision ? currentProducers : revisionProducers.get(callRevision);
  if (callProducers === undefined || callRevision > currentRevision.revision) {
    active.delete(requestId);
    postFailure(requestId, codedTransportError("execution revision payload is malformed"));
    return;
  }
  // Source server reference by producer: one binding per producer the call's image admitted (its
  // revision's ESM producers and the interpreted producers of the record it was admitted under),
  // none unknown or repeated.
  const requestQueryBindings = new Map();
  for (const binding of message.queryBindings) {
    const producer = typeof binding === "object" && binding !== null &&
      typeof binding.modulePath === "string" && typeof binding.exportName === "string"
      ? queryProducerKey(binding.modulePath, binding.exportName) : undefined;
    if (
      producer === undefined ||
      (!callProducers.producers.includes(producer) && !knownInterpretedProducers.has(producer)) ||
      typeof binding.sourceServerReferenceId !== "string" ||
      binding.sourceServerReferenceId.length === 0 ||
      requestQueryBindings.has(producer)
    ) {
      active.delete(requestId);
      postFailure(requestId, codedTransportError("query binding payload is malformed"));
      return;
    }
    requestQueryBindings.set(producer, binding.sourceServerReferenceId);
  }
  if (callProducers.producers.some((producer) => !requestQueryBindings.has(producer))) {
    active.delete(requestId);
    postFailure(requestId, codedTransportError("query binding payload is incomplete"));
    return;
  }
  const callInterpretedProducers = requestQueryBindings.size - callProducers.producers.length;
  // A call is stale when an in-place interpreted update since its image's admission changed the
  // interpreted query producer set, or, from an older revision, a later re-import changed or removed
  // its entry's contract or changed the ESM producer set: the new code may call a producer the call
  // carries no binding for. A call from a revision older than the last schema revision is stale too:
  // its image's collection generation is not the one this Worker runs. It runs nothing; the parent
  // refuses it with the interpreted update's code. Synchronous with the function lookup below: no
  // update or re-import applies in between.
  if (
    callInterpretedProducers !== interpretedQueryProducers.length ||
    interpretedQueryProducers.some((producer) => !requestQueryBindings.has(producer)) ||
    (callRevision !== currentRevision.revision &&
      ((contractChangedAt.get(message.type === "invoke" ? message.id : message.entryId) ?? -1) > callRevision ||
        callProducers.key !== currentProducers.key)) ||
    callRevision < schemaRevisionAt
  ) {
    active.delete(requestId);
    try { controlPostMessage({ type: "stale", requestId }); } catch {}
    return;
  }
  queryBindings.set(requestId, requestQueryBindings);
  if (Object.prototype.hasOwnProperty.call(message, "currentUser")) {
    const value = message.currentUser;
    if (value !== null && !isCurrentUserPayload(value)) {
      active.delete(requestId);
      queryBindings.delete(requestId);
      postFailure(requestId, codedTransportError("currentUser payload is malformed"));
      return;
    }
    currentUsers.set(requestId, frozenCurrentUser(value));
  }
  recordInvocationAccess(requestId, message);
  if (message.insertPreparation !== undefined) {
    const candidate = message.insertPreparation;
    if (
      typeof candidate !== "object" || candidate === null ||
      typeof candidate.mutationId !== "string" || candidate.mutationId.length === 0 ||
      typeof candidate.contexts !== "object" || candidate.contexts === null
    ) {
      active.delete(requestId);
      currentUsers.delete(requestId);
      invocationAccesses.delete(requestId);
      insertPreparations.delete(requestId);
      queryBindings.delete(requestId);
      postFailure(requestId, codedTransportError("insert preparation payload is malformed"));
      return;
    }
    insertPreparations.set(requestId, {
      mutationId: candidate.mutationId,
      contexts: candidate.contexts,
      nextAllocationOrdinal: 0,
    });
  }
  // The compiled action's own outcome, recorded beneath its server reference (\`recordedAction\`).
  let authored;
  const immediate = message.type === "invoke" && message.immediate === true;
  if (immediate) setImmediateRequest(requestId, true);
  const query = message.type === "invoke" && typeof message.query === "string";
  if (query) setQueryRequest(requestId, message.query);
  try {
    if (browserExplicit) {
      // The host's request id names the request a floating error is reported against.
      invocationTokens.set(requestId, createInvocationToken(
        requestId, currentUsers.has(requestId), currentUsers.get(requestId) ?? null,
        invocationAccesses.get(requestId),
        (candidateRequestId) => active.has(candidateRequestId),
        insertPreparations.get(requestId), undefined, message.hostRequestId,
      ));
    }
    if (message.type === "http-entry") {
      await answerHttpEntry(message, requestId);
      return;
    }
    const eventRequest = new Request(message.event.url, {
      method: message.event.method,
      headers: message.event.headers,
    });
    // Native and interpreted server code read the same request event through \`getRequestEvent()\`.
    const event = createRequestEvent(eventRequest, {
      locals: Object.freeze({ __karstRequestId: requestId, __karstHostRequestId: message.hostRequestId }),
    });
    if (browserExplicit) requestEvents.set(invocationTokens.get(requestId), event);
    if (linkedRuntime !== null && linkedRuntime.has(message.id)) {
      // Registered before any await, so the parent's deadline cancel always finds it.
      let abandon;
      const abandoned = new Promise((_resolve, reject) => {
        abandon = reject;
      });
      abandoned.catch(() => {});
      linkedAbandons.set(requestId, abandon);
      try {
        const invoke = () => linkedRuntime.invoke({
          id: message.id,
          args: invocationArgs(message),
          requestId,
          hostRequestId: message.hostRequestId,
          nowMs: message.nowMs,
          cancelFlag: message.cancelFlag,
          abandoned,
        });
        // Browser mode: the request's token, which keys its event for the Solid handoff.
        const result = await (browserExplicit
          ? withInvocation(invocationTokens.get(requestId), invoke)
          : runWithInvocation(
              requestId,
              currentUsers.has(requestId),
              currentUsers.get(requestId) ?? null,
              invocationAccesses.get(requestId),
              (candidateRequestId) => active.has(candidateRequestId),
              insertPreparations.get(requestId),
              () => provideRequestEvent(event, invoke),
              undefined,
              message.hostRequestId,
            ));
        await refuseUnawaitedDatabaseWork(requestId, abandoned);
        postInvocationResult({
          type: "result",
          requestId,
          ...invocationResult(result.value, result.meters),
          linkedMeters: result.meters,
        });
      } finally {
        linkedAbandons.delete(requestId);
        active.delete(requestId);
        forgetImmediateWrites(requestId);
        currentUsers.delete(requestId);
        invocationAccesses.delete(requestId);
        insertPreparations.delete(requestId);
        queryBindings.delete(requestId);
        invocationTokens.delete(requestId);
      }
      return;
    }
    const fn = getServerFunction(message.id);
    authored = {};
    const recorded = recordedAction(fn, authored);
    const reference = createServerReference({
      id: message.id,
      fn: recorded,
    });
    await (browserExplicit
      ? withInvocation(invocationTokens.get(requestId), () => reference(...invocationArgs(message)))
      : provideRequestEvent(event, () => reference(...invocationArgs(message))));
    invocationTokens.delete(requestId);
    if (!authored.returned) throw codedInvalidLayout("server action result is unavailable");
    const result = invocationResult(authored.value);
    // A live interpreted instance ends at the host's transport check, with the same code.
    const instance = untransportableResultValue(result.value, true);
    if (instance !== undefined) throw resultValueRefusal(instance);
    postInvocationResult({ type: "result", requestId, ...result });
  } catch (caught) {
    active.delete(requestId);
    forgetImmediateWrites(requestId);
    currentUsers.delete(requestId);
    invocationAccesses.delete(requestId);
    insertPreparations.delete(requestId);
    queryBindings.delete(requestId);
    invocationTokens.delete(requestId);
    const error = authoredRejection(authored, caught);
    let failure = error;
    if (message.type === "invoke" && isResponseValue(error)) {
      const linkedMeters = error.linkedMeters;
      try {
        const result = thrownRedirectResult(error, linkedMeters);
        postResult({ type: "result", requestId, ...result,
          ...(linkedMeters === undefined ? {} : { linkedMeters }) });
        return;
      } catch (refusal) {
        failure = refusal;
      }
    }
    postFailure(requestId, failure);
  } finally {
    if (immediate) setImmediateRequest(requestId, false);
    if (query) setQueryRequest(requestId, undefined);
  }
}

// The Worker's own HTTP entry faults. An authored error that merely carries one of their codes is
// not one: after the head it is reported as a failed source, never with its own message.
const httpOwnFaults = new WeakSet();

function httpEntryFault(code, repairId, message, detail) {
  const fault = workerRefusal(Object.assign(new Error(message), {
    name: "HttpEntryError",
    code,
    fault: "user",
    repair: { id: repairId, params: detail },
  }));
  httpOwnFaults.add(fault);
  return fault;
}

// Upstream's \`toResponse\` (filesystem-routing 0.5.0 \`src/api.ts\`).
function httpEntryResponseOf(result) {
  if (result instanceof Response) return result;
  if (typeof result === "string") return new Response(result);
  return Response.json(result);
}

/**
 * A relaxed-interpreted HTTP entry as a handler: the installed record's
 * entry of the same id, called with the live event. The relaxed crossing keeps host values live,
 * so the handler reads the event's Request and returns a Response through the record's admitted
 * ambient rows. The parent's semantic deadline abandons the invocation as it does a server
 * function's, so a never-settling await cannot hold the request. The invocation keeps its frame
 * after it returns (the response-stream frame lifetime): interpreted stream callbacks of the
 * response body run on it until the body settles, unmetered while a body read runs. Floating work
 * the handler left running then continues as the invocation's tail, to its deadline.
 */
function interpretedHttpHandler(message, requestId) {
  if (linkedRuntime === null || !linkedRuntime.hasEntry(message.entryId)) return undefined;
  return async (event) => {
    let abandon;
    const abandoned = new Promise((_resolve, reject) => {
      abandon = reject;
    });
    abandoned.catch(() => {});
    linkedAbandons.set(requestId, abandon);
    try {
      const result = await linkedRuntime.invokeEntry({
        id: message.entryId,
        args: [event],
        requestId,
        hostRequestId: message.hostRequestId,
        nowMs: message.nowMs,
        cancelFlag: message.cancelFlag,
        abandoned,
        retainFrame: true,
      });
      // A handler the Worker's deadline already abandoned keeps no frame.
      if (result.streamFrame !== undefined) {
        if (active.has(requestId)) httpFrames.set(requestId, result.streamFrame);
        else result.streamFrame.release();
      }
      return result.value;
    } finally {
      linkedAbandons.delete(requestId);
    }
  };
}

// HTTP entry responses. A host cancel aborts the request's signal; a body
// that does not cross whole with its head streams against the host's credit.
const httpChunkBytes = ${MODULE_HTTP_CHUNK_BYTES};
const httpAborts = new Map();
const httpStreams = new Map();
// Retained response-stream frames of relaxed handlers, by requestId, until their body settles.
const httpFrames = new Map();
const httpUnsettled = Symbol("http-unsettled");

function httpEntryDetail(message) {
  return Object.freeze({ method: message.method, path: message.path, file: message.file, export: message.export });
}

/** A Karst capability used while the body is produced (KST_CAPABILITY_USED_OUTSIDE_REQUEST, or the settled session KST_DATABASE_EXECUTION_FAILED). */
function httpBodyFault(message, error) {
  const code = codedCause(error)?.code;
  if (code === "KST_CAPABILITY_USED_OUTSIDE_REQUEST" || code === "KST_DATABASE_EXECUTION_FAILED") {
    return httpEntryFault("KST_CAPABILITY_USED_AFTER_RETURN", "http-capability-lifetime",
      "HTTP handler " + message.file + "#" + message.export +
        " used a Karst capability after it returned; its capabilities end when it returns",
      httpEntryDetail(message));
  }
  return error;
}

/**
 * One HTTP entry invocation: the handler receives the request event with
 * its matched params, as filesystem-routing's \`createAPIHandler\` passes it. The invocation scope
 * ends when the handler returns, so a capability used while the body is read refuses. Returns the
 * response head and its unread body, the scope its body reads run in, and the release of the
 * relaxed handler's retained frame.
 */
async function serveHttpEntry(message, requestId) {
  const handler = interpretedHttpEntries.has(message.entryId)
    ? interpretedHttpHandler(message, requestId)
    : httpHandlers.get(message.entryId);
  if (handler === undefined) throw codedTransportError("HTTP entry is not in this image");
  const detail = httpEntryDetail(message);
  const abort = new AbortController();
  httpAborts.set(requestId, abort);
  const request = new Request(message.request.url, {
    method: message.request.method,
    headers: message.request.headers,
    signal: abort.signal,
    ...(message.request.body === undefined ? {} : { body: message.request.body }),
  });
  const event = createRequestEvent(request, { locals: Object.freeze({ __karstRequestId: requestId }) });
  event.params = Object.freeze({ ...message.params });
  const token = invocationTokens.get(requestId);
  if (browserExplicit) requestEvents.set(token, event);
  // Nested server-function calls join this scope and never end it.
  invocationDepths.set(requestId, (invocationDepths.get(requestId) || 0) + 1);
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(invocationDeadlineError(deadlineMs)), deadlineMs);
    timer.unref && timer.unref();
  });
  const currentUserAvailable = currentUsers.has(requestId);
  const currentUser = currentUsers.get(requestId) ?? null;
  const access = invocationAccesses.get(requestId);
  const insertPreparation = insertPreparations.get(requestId);
  const immediate = message.immediate === true;
  if (immediate) setImmediateRequest(requestId, true);
  let result;
  let unawaited = false;
  let refusal;
  try {
    const call = () => handler(event);
    result = browserExplicit
      ? await Promise.race([withInvocation(token, call), deadline])
      : await runWithInvocation(
          requestId, currentUserAvailable, currentUser, access,
          (candidateRequestId) => active.has(candidateRequestId),
          insertPreparation,
          () => Promise.race([Promise.resolve().then(() => provideRequestEvent(event, call)), deadline]),
        );
    unawaited = await drainUnawaitedDatabaseWork(requestId, deadline);
    refusal = await unhandledImmediateWrite(requestId);
  } finally {
    if (immediate) setImmediateRequest(requestId, false);
    if (timer !== undefined) clearTimeout(timer);
    const depth = (invocationDepths.get(requestId) || 1) - 1;
    if (depth === 0) {
      invocationDepths.delete(requestId);
      active.delete(requestId);
      forgetImmediateWrites(requestId);
      currentUsers.delete(requestId);
      invocationAccesses.delete(requestId);
      insertPreparations.delete(requestId);
      queryBindings.delete(requestId);
      invocationTokens.delete(requestId);
    } else {
      invocationDepths.set(requestId, depth);
    }
  }
  const frame = httpFrames.get(requestId);
  httpFrames.delete(requestId);
  // Body reads run in the request's own context, whose capabilities ended with the handler; a
  // relaxed body reads on the retained frame, so its interpreted stream callbacks run. In browser
  // mode the frame's stream token admits that code until the frame's release; continuations that
  // resume outside a read restore it too.
  let streaming = frame !== undefined;
  let stream;
  if (browserExplicit && frame !== undefined) {
    try {
      stream = retainLinkedFrame(frame.frame, () => streaming);
    } catch (error) {
      streaming = false;
      frame.release();
      throw error;
    }
  }
  const readScope = frame === undefined
    ? (run) => runRequestBodyRead(message.hostRequestId, run)
    : stream !== undefined
      ? (run) => withInvocation(stream, () => frame.reading(run))
      : (run) => runWithInvocation(requestId, currentUserAvailable, currentUser, access,
          (candidateRequestId) => active.has(candidateRequestId), insertPreparation,
          () => runWithLinkedFrame(frame.frame, () => frame.reading(run)));
  const release = () => {
    streaming = false;
    frame?.release();
  };
  try {
    // Thrown here, so the retained frame is released.
    if (refusal !== undefined) throw refusal;
    if (unawaited) {
      throw httpEntryFault("KST_CAPABILITY_USED_AFTER_RETURN", "http-capability-lifetime",
        "HTTP handler " + message.file + "#" + message.export +
          " returned with a database operation still running; await it." +
          (immediate ? " Its writes may have saved" : " The handler's transaction rolled back"),
        detail);
    }
    let response;
    const declined = result === undefined;
    if (declined) {
      // Upstream: a GET or HEAD handler that returns nothing declines (404, or the same file's page,
      // which the host decides); any other method throws.
      if (message.request.method !== "GET" && message.request.method !== "HEAD") {
        throw httpEntryFault("KST_HTTP_RESPONSE_MISSING", "http-response-missing",
          "HTTP handler " + message.file + "#" + message.export + " returned no response to " + message.request.method,
          detail);
      }
      response = new Response(null, { status: 404 });
    } else {
      response = httpEntryResponseOf(result);
    }
    // Upstream's server entry folds the event's response stub onto every response the middleware
    // chain returns (\`handleRequest\` in @solidjs/vite-plugin 3.0.0-next.46): stub cookies append,
    // other stub headers fill only absent ones, and the status stays the response's own.
    // FILE / COMMENT (security-finding-triage): a relaxed handler can redefine shared Fetch, stream or
    // iterator intrinsics this folding and the reads below call, and break later requests in its
    // worker (coded KST_CALLABLE_HANDLE_INVALID). Relaxed claims no confinement; reassess before untrusted authored code.
    response = commitEventResponse(response, event);
    const headers = [...response.headers.entries()].filter(([name]) => name !== "set-cookie");
    for (const cookie of response.headers.getSetCookie()) headers.push(["set-cookie", cookie]);
    if (message.request.method === "HEAD" || response.body === null) {
      // A HEAD response carries no body; the handler's body is never read.
      if (response.body !== null) await readScope(() => response.body.cancel()).catch(() => {});
      release();
      return { status: response.status, headers, body: null, readScope, release, detail, declined };
    }
    return { status: response.status, headers, body: response.body, readScope, release, detail, declined };
  } catch (error) {
    release();
    throw error;
  }
}

/** The next body piece of at most one carrier chunk, splitting a larger source chunk. */
async function readHttpPiece(stream) {
  if (stream.leftover === null) {
    let part;
    try {
      part = await stream.readScope(() => stream.reader.read());
    } catch (error) {
      throw httpBodyFault(stream.message, error);
    }
    if (part.done) return part;
    if (!(part.value instanceof Uint8Array)) {
      throw httpEntryFault("KST_HTTP_STREAM_FAILED", "http-stream-failed",
        "HTTP handler " + stream.message.file + "#" + stream.message.export +
          " produced a response body chunk that is not a Uint8Array",
        { ...stream.detail, reason: "not-bytes" });
    }
    stream.leftover = part.value;
    stream.offset = 0;
  }
  const source = stream.leftover;
  const end = Math.min(source.byteLength, stream.offset + httpChunkBytes);
  const value = source.subarray(stream.offset, end);
  stream.offset = end;
  if (end >= source.byteLength) stream.leftover = null;
  return { done: false, value };
}

/** A fresh transferable copy: the source's own buffer stays the handler's. */
function httpChunkCopy(value) {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

/**
 * Answer one HTTP entry: \`http-head\`, then, unless the body crossed whole
 * with it, \`http-chunk\`s against the host's credit and one \`http-end\`. The head waits for the
 * first body piece and peeks the next read: a complete body within one chunk crosses inline. A
 * failure before the head is the invocation's failure; after it, the body's.
 */
async function answerHttpEntry(message, requestId) {
  let served;
  try {
    served = await serveHttpEntry(message, requestId);
  } catch (error) {
    httpAborts.delete(requestId);
    throw error;
  }
  const head = (body, end) => {
    const fields = { type: "http-head", requestId, status: served.status, headers: served.headers, end,
      ...(served.declined ? { declined: true } : {}) };
    if (body === undefined) controlPostMessage(fields);
    else {
      const copy = httpChunkCopy(body);
      controlPostMessage({ ...fields, body: copy }, [copy.buffer]);
    }
  };
  if (served.body === null) {
    httpAborts.delete(requestId);
    head(undefined, true);
    return;
  }
  const stream = {
    requestId, message, detail: served.detail, reader: served.body.getReader(), readScope: served.readScope,
    release: served.release, credit: 0, leftover: null, offset: 0, next: null, pumping: false, finished: false,
  };
  const closeBeforeHead = (error) => {
    stream.finished = true;
    httpAborts.delete(requestId);
    stream.readScope(() => stream.reader.cancel(error)).catch(() => {});
    stream.release();
  };
  // A read that settles within this turn joins the head; one that does not streams after it, so the
  // head (and the end of every invocation deadline) never waits for a slow source.
  const withinTurn = (read) => {
    read.catch(() => {});
    return Promise.race([read, new Promise((resolve) => setImmediate(resolve, httpUnsettled))]);
  };
  let first;
  let peeked = httpUnsettled;
  try {
    const firstRead = readHttpPiece(stream);
    first = await withinTurn(firstRead);
    if (first === httpUnsettled) stream.next = firstRead;
    else if (!first.done) {
      // A body whose end is already known (a complete answer) crosses with its head.
      const peek = readHttpPiece(stream);
      peeked = await withinTurn(peek);
      stream.next = peeked === httpUnsettled ? peek : Promise.resolve(peeked);
    }
  } catch (error) {
    closeBeforeHead(error);
    throw error;
  }
  const headBody = first === httpUnsettled || first.done ? undefined : first.value;
  if (first !== httpUnsettled && (first.done || peeked.done === true)) {
    closeBeforeHead(undefined);
    head(headBody, true);
    return;
  }
  try {
    head(headBody, false);
  } catch (error) {
    closeBeforeHead(error);
    throw error;
  }
  // Credit is sent only after the head arrived, so registering after the post loses none.
  httpStreams.set(requestId, stream);
}

function endHttpStream(stream, error) {
  if (stream.finished) return;
  stream.finished = true;
  httpStreams.delete(stream.requestId);
  httpAborts.delete(stream.requestId);
  let fault;
  let sourceFailureText;
  if (error !== undefined) {
    // A failure after the head is the body's: a coded cut the host attributes to this entry.
    fault = httpOwnFaults.has(error)
      ? error
      : httpEntryFault("KST_HTTP_STREAM_FAILED", "http-stream-failed",
          "HTTP handler " + stream.message.file + "#" + stream.message.export +
            " response body failed after its head was sent",
          { ...stream.detail, reason: "source-failed" });
    // The cut replaces the source's error, so its text crosses beside the code.
    if (fault !== error && !holdsHostRefusal(error)) sourceFailureText = uncodedFailureText(error);
    stream.readScope(() => stream.reader.cancel(error)).catch(() => {});
  }
  stream.release();
  try {
    controlPostMessage(fault === undefined
      ? { type: "http-end", requestId: stream.requestId }
      : {
          type: "http-end",
          requestId: stream.requestId,
          error: {
            ...serializeError(fault),
            ...(sourceFailureText === undefined ? {} : { failureText: sourceFailureText }),
          },
        });
  } catch {}
}

/** The host's cancel: acknowledge at once; the source's cancel runs on, and its frame with it. */
function cancelHttpStream(stream) {
  if (stream.finished) return;
  stream.finished = true;
  httpStreams.delete(stream.requestId);
  httpAborts.delete(stream.requestId);
  let cancelling;
  try {
    cancelling = Promise.resolve(stream.readScope(() => stream.reader.cancel()));
  } catch {
    cancelling = Promise.resolve();
  }
  try {
    controlPostMessage({ type: "http-end", requestId: stream.requestId });
  } catch {}
  // An authored cancel that never settles keeps no frame past the invocation deadline.
  let timer;
  const bounded = new Promise((resolve) => {
    timer = setTimeout(resolve, deadlineMs);
    timer.unref && timer.unref();
  });
  Promise.race([cancelling.catch(() => {}), bounded]).finally(() => {
    clearTimeout(timer);
    stream.release();
  });
}

/** Send body pieces while the host's credit lasts; the end needs none. */
async function pumpHttpStream(stream) {
  if (stream.pumping || stream.finished) return;
  stream.pumping = true;
  try {
    while (stream.credit > 0 && !stream.finished) {
      let part;
      try {
        const next = stream.next;
        stream.next = null;
        part = next === null ? await readHttpPiece(stream) : await next;
      } catch (error) {
        if (!stream.finished) endHttpStream(stream, error);
        return;
      }
      if (stream.finished) return;
      if (part.done) {
        endHttpStream(stream);
        return;
      }
      stream.credit -= 1;
      const copy = httpChunkCopy(part.value);
      try {
        controlPostMessage({ type: "http-chunk", requestId: stream.requestId, body: copy }, [copy.buffer]);
      } catch {
        // The generation is closing; its parent already settled this body.
        cancelHttpStream(stream);
        return;
      }
    }
  } finally {
    stream.pumping = false;
  }
}

// SSR render. The adapter and each plan's UI modules load on first use; one install per
// plan key is shared by every image alias of this Worker. Renders run concurrently: the adapter
// scopes Solid's global render context (sharedConfig.context, which Solid and the Router read) to
// each render through async context. A cancelled render answers at once and is abandoned; Solid
// disposes its owners.
// Work spans for measurement harnesses (@karst/crypto/work): without a sink, one property read.
function workerSpanStart() {
  return globalThis.__karstWorkSinkV1 === undefined ? undefined : performance.now();
}
function workerSpanEnd(name, started) {
  if (started !== undefined) globalThis.__karstWorkSinkV1?.span(name, performance.now() - started);
}
const uiRenders = new Map();
const uiInstalls = new Map();
const uiPlans = new Map();
// The image's sealed native route tree per install (levelled documents), when it has one.
const uiNativeRouters = new Map();
// The image's server identity table per install (the single-flight roster), when it has native data.
const uiServerIdentities = new Map();
// UI entries and owners are stateless factories whose stable content-named URLs can be reused
// across independent plan installations.
let uiAdapterLoad = null;
let nextUiReadId = 1;
const uiChunkUnits = Math.floor(${UI_RENDER_CHUNK_BYTES} / 3);

function uiCancelled() {
  return Object.assign(new Error("UI render cancelled"), { name: "UiRenderCancelled" });
}

function cancelUiRender(render) {
  if (render.cancelled) return;
  render.cancelled = true;
  for (const [callId, pending] of render.reads) {
    render.reads.delete(callId);
    pending.reject(uiCancelled());
  }
  if (render.acks) for (const [seq, pending] of render.acks) {
    render.acks.delete(seq);
    pending.reject(uiCancelled());
  }
}

/** Host cancel: answer at once, reject the render's reads and free its turn. Late results drop. */
function detachUiRender(requestId, render) {
  if (render.detached) return;
  render.detached = true;
  // A Frame render is torn down natively first: its owners dispose before its reads
  // reject, so no authored error handling runs for a cancelled render.
  if (render.kind === "frame") render.abort.abort();
  cancelUiRender(render);
  uiRenders.delete(requestId);
  render.abort.abort();
  try {
    controlPostMessage({ type: render.kind === "frame" ? "ui-frame-done" : "ui-render-done",
      requestId, outcome: { kind: "cancelled" } });
  } catch {
    // The generation is closing; the parent already settled this render.
  }
}

function uiAdapter() {
  if (uiAdapterLoad === null) {
    // The image's own Router instance: a route-level Frame renders under a Router it creates.
    const started = workerSpanStart();
    const load = Promise.all([import(uiRenderUrl), routerUrl === "" ? null : import(routerUrl)])
      .then(([adapter, router]) => {
        workerSpanEnd("server-host.worker.ui-adapter-load", started);
        return {
          adapter,
          solid: adapter.uiRenderSolidRuntimeOfV1(solidNamespace),
          router: router !== null && typeof router.createRouter === "function"
            ? Object.freeze({ createRouter: router.createRouter }) : undefined,
        };
      });
    uiAdapterLoad = load;
    load.catch(() => { if (uiAdapterLoad === load) uiAdapterLoad = null; });
  }
  return uiAdapterLoad;
}

function uiImportFault(error) {
  const coded = codedCause(error);
  if (coded && typeof coded === "object" && /^KST_[A-Z0-9_]+$/.test(String(coded.code))) return coded;
  const text = error && typeof error.message === "string" ? error.message : String(error);
  const nodeCode = error && typeof error.code === "string" ? error.code : "";
  if (/does not provide an export named/.test(text) || nodeCode === "ERR_MODULE_NOT_FOUND" ||
      nodeCode === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
    return codedPackageUnavailable("UI module import is unavailable: " + text, "");
  }
  // Admitted emitted modules always parse: a syntax error is a broken artifact, not authored.
  if (error instanceof SyntaxError) return codedInvalidLayout("UI module does not parse: " + text);
  // An installed package that throws while initializing (for example a browser-only global at
  // import) is an authored render failure, not a missing artifact.
  return error;
}

function uiInstallation(adapter, solid, message, router) {
  let installation = uiInstalls.get(message.installKey);
  if (installation === undefined) {
    const plan = uiPlans.get(message.installKey);
    if (plan === undefined) return Promise.reject(codedInvalidLayout("UI plan was not delivered to the worker"));
    installation = (async () => {
      let namespace;
      const started = workerSpanStart();
      try {
        namespace = await import(new URL(message.installKey + "/" + message.entry, uiRootUrl));
      } catch (error) {
        throw uiImportFault(error);
      }
      workerSpanEnd("server-host.worker.ui-entry-import", started);
      if (typeof namespace.default !== "function") {
        throw codedInvalidLayout("UI entry module has no initializer");
      }
      return adapter.installUiRenderModuleV1({ solid, plan, initialize: namespace.default,
        publication: namespace._$nativeSingleFlightPublication, assets: namespace._$uiAssetManifest, router,
        ...(uiNativeRouters.get(message.installKey) === undefined ? {} : { nativeRouter: uiNativeRouters.get(message.installKey) }),
        ...(uiServerIdentities.get(message.installKey) === undefined ? {} : { serverIdentities: uiServerIdentities.get(message.installKey) }) });
    })();
    uiInstalls.set(message.installKey, installation);
    installation.catch(() => {
      if (uiInstalls.get(message.installKey) === installation) uiInstalls.delete(message.installKey);
    });
  }
  return installation;
}

function uiRead(requestId, render, call) {
  if (render.cancelled) return Promise.reject(uiCancelled());
  const callId = nextUiReadId++;
  return new Promise((resolve, reject) => {
    render.reads.set(callId, { resolve, reject });
    try {
      controlPostMessage({
        type: "ui-read",
        requestId,
        callId,
        serverReferenceId: call.serverReferenceId,
        args: call.args,
        ...(typeof call.queryKey === "string" ? { queryKey: call.queryKey } : {}),
      });
    } catch {
      render.reads.delete(callId);
      reject(codedTransportError("render read arguments are not cloneable"));
    }
  });
}

function wireDiagnostic(error) {
  const wire = serializeError(error);
  const repair = wire.repair && typeof wire.repair === "object" ? wire.repair : undefined;
  const params = {};
  const source = repair && repair.params && typeof repair.params === "object"
    ? repair.params
    : { version: currentRevision.version, reason: "activation-failed" };
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) params[key] = value;
  }
  return {
    code: typeof wire.code === "string" ? wire.code : "KST_SERVER_MODULE_UNAVAILABLE",
    fault: wire.fault === "user" ? "user" : "system",
    repairId: repair && typeof repair.id === "string" ? repair.id : "republish-version",
    params,
  };
}

/**
 * The evidence tables one attempt carries. Evidence changes no execution result, so a table over
 * its byte bound is dropped instead of failing the render, and so is every later table of the
 * attempt: a later table's offset counts the dropped entries, so the browser would refuse it.
 * The attempt's nodes without an accepted row then resolve unavailable.
 */
function carriedEvidence() {
  let dropped = false;
  return (table) => {
    if (table === undefined || dropped) return { observation: undefined, bytes: 0 };
    const bytes = Buffer.byteLength(JSON.stringify(table));
    if (bytes <= ${SSR_EVIDENCE_BOUNDS_V1.tableBytes}) return { observation: table, bytes };
    dropped = true;
    return { observation: undefined, bytes: 0 };
  };
}

function uiDocumentTooLarge() {
  return Object.assign(new Error("KST_SSR_RENDER_FAILED: SSR document exceeds its byte bound"), {
    code: "KST_SSR_RENDER_FAILED",
    fault: "user",
    repair: { id: "fix-ssr-render", params: { reason: "document-too-large" } },
  });
}

async function handleUiRender(message) {
  const requestId = message.requestId;
  if (message.plan !== undefined) {
    uiPlans.set(message.installKey, message.plan);
    uiNativeRouters.set(message.installKey, message.nativeRouter);
    uiServerIdentities.set(message.installKey, message.serverIdentities);
  }
  const render = {
    reads: new Map(),
    cancelled: false,
    detached: false,
    abort: new AbortController(),
    deadline: new AbortController(),
  };
  uiRenders.set(requestId, render);
  // Every write crosses at once (progressive release), split into bounded, surrogate-safe
  // pieces. The shell's pieces end with one "shell-end" piece carrying the shell facts. The
  // cumulative document bound refuses the write that would exceed it: before the shell the
  // render then fails, after it the render ends "incomplete".
  let seq = 0;
  let documentBytes = 0;
  const evidence = carriedEvidence();
  const post = (part, html, facts, table) => {
    if (render.detached) return;
    const { observation, bytes: evidenceBytes } = evidence(table);
    // Evidence counts toward the document bound: the gateway writes it into the same document.
    documentBytes += Buffer.byteLength(html) + evidenceBytes + (facts === undefined ? 0 : Buffer.byteLength(facts.hydrationScript) + Buffer.byteLength(facts.headHtml));
    if (documentBytes > ${UI_RENDER_DOCUMENT_BYTES}) throw uiDocumentTooLarge();
    let offset = 0;
    do {
      let end = Math.min(html.length, offset + uiChunkUnits);
      const last = html.charCodeAt(end - 1);
      if (end < html.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
      const final = end >= html.length;
      controlPostMessage({
        type: "ui-render-chunk",
        requestId,
        seq,
        part: part === "shell" ? (final ? "shell-end" : "shell") : "chunk",
        html: html.slice(offset, end),
        ...(offset === 0 && observation !== undefined ? { observation } : {}),
        ...(part === "shell" && final ? { routeId: facts.routeId, hydrationScript: facts.hydrationScript, headHtml: facts.headHtml } : {}),
      });
      seq += 1;
      offset = end;
    } while (offset < html.length);
  };
  let outcome;
  try {
    let loaded;
    try {
      loaded = await uiAdapter();
    } catch (error) {
      outcome = { kind: "failed", eligible: false, diagnostic: wireDiagnostic(error) };
    }
    if (loaded !== undefined) {
      try {
        const installation = await uiInstallation(loaded.adapter, loaded.solid, message, loaded.router);
        outcome = await installation.render({
          url: message.url,
          hydration: message.hydration,
          ...(message.observation === undefined ? {} : { observation: message.observation }),
          signal: render.abort.signal,
          deadline: render.deadline.signal,
          sink: {
            shell: (html, facts, observation) => post("shell", html, facts, observation),
            chunk: (html, observation) => post("chunk", html, undefined, observation),
          },
          read: (call) => uiRead(requestId, render, call),
        });
      } catch (error) {
        const diagnostic = loaded.adapter.uiRenderDiagnosticOfV1(error);
        // Only an uncoded authored failure is recoverable by the exact client render.
        outcome = { kind: "failed", eligible: diagnostic.code === ${JSON.stringify("KST_SSR_RENDER_FAILED")}, diagnostic };
      }
    }
  } finally {
    cancelUiRender(render);
    uiRenders.delete(requestId);
  }
  // A detached render already answered cancelled; its late result is dropped.
  if (render.detached) return;
  try {
    controlPostMessage({ type: "ui-render-done", requestId, outcome });
  } catch {
    postFailure(requestId, codedTransportError("render outcome is not cloneable"));
  }
}

async function handleUiFrameRender(message) {
  const requestId = message.requestId;
  if (message.plan !== undefined) {
    uiPlans.set(message.installKey, message.plan);
    uiNativeRouters.set(message.installKey, message.nativeRouter);
    uiServerIdentities.set(message.installKey, message.serverIdentities);
  }
  const render = {
    kind: "frame", reads: new Map(), acks: new Map(), cancelled: false, detached: false,
    abort: new AbortController(), deadline: new AbortController(),
  };
  uiRenders.set(requestId, render);
  let seq = 0;
  let bytes = 0;
  const evidence = carriedEvidence();
  const record = async (nativeRecord, table) => {
    if (render.cancelled || render.detached) throw uiCancelled();
    let encoded;
    try { encoded = JSON.stringify(nativeRecord); } catch { throw codedTransportError("Frame record is not JSON data"); }
    const { observation } = evidence(table);
    const size = encoded === undefined ? -1 : Buffer.byteLength(encoded);
    if (size < 0 || size > ${UI_DELIVERY_BOUNDS_V1.nativeRecordBytes} ||
        seq >= ${UI_DELIVERY_BOUNDS_V1.records} || bytes + size > ${UI_DELIVERY_BOUNDS_V1.answerBytes}) {
      throw codedTransportError("Frame record exceeds its bound");
    }
    bytes += size;
    const current = seq++;
    return new Promise((resolve, reject) => {
      render.acks.set(current, { resolve, reject });
      try {
        controlPostMessage({ type: "ui-frame-record", requestId, seq: current, record: nativeRecord,
          ...(observation === undefined ? {} : { observation }) });
      }
      catch (error) {
        render.acks.delete(current);
        reject(error);
      }
    });
  };
  let outcome;
  const started = workerSpanStart();
  try {
    const loaded = await uiAdapter();
    const installation = await uiInstallation(loaded.adapter, loaded.solid, message, loaded.router);
    workerSpanEnd("server-host.worker.ui-frame-ready", started);
    if (typeof installation.refreshFrame !== "function") {
      outcome = { kind: "refused", reason: "worker-failed" };
    } else {
      const rendering = workerSpanStart();
      outcome = await installation.refreshFrame({
        url: message.url, target: message.target, frameId: message.frameId,
        version: message.version, signal: render.abort.signal, deadline: render.deadline.signal,
        ...(message.observation === undefined ? {} : { observation: message.observation }),
        emit: { record }, read: (call) => uiRead(requestId, render, call),
      });
      workerSpanEnd("server-host.worker.ui-frame-render", rendering);
    }
  } catch (error) {
    outcome = { kind: "refused", reason: "worker-failed" };
  } finally {
    cancelUiRender(render);
    uiRenders.delete(requestId);
  }
  if (render.detached) return;
  try { controlPostMessage({ type: "ui-frame-done", requestId, outcome }); }
  catch { postFailure(requestId, codedTransportError("Frame outcome is not cloneable")); }
}

// Read route metadata from the installed image, without running components or preloads.
async function handleUiLevelSearch(message) {
  const requestId = message.requestId;
  if (message.plan !== undefined) {
    uiPlans.set(message.installKey, message.plan);
    uiNativeRouters.set(message.installKey, message.nativeRouter);
    uiServerIdentities.set(message.installKey, message.serverIdentities);
  }
  let outcome;
  try {
    const loaded = await uiAdapter();
    const installation = await uiInstallation(loaded.adapter, loaded.solid, message, loaded.router);
    const values = typeof installation.levelSearch === "function"
      ? installation.levelSearch(message.url, message.routeIds) : undefined;
    outcome = values === undefined ? { kind: "refused" } : { kind: "search", values };
  } catch {
    outcome = { kind: "refused" };
  }
  try { controlPostMessage({ type: "ui-frame-done", requestId, outcome }); }
  catch { controlPostMessage({ type: "ui-frame-done", requestId, outcome: { kind: "refused" } }); }
}

// Register the private-port listener before any authored module evaluates.
controlOn("message", handleControlMessage);

// Load and validate a roster's compiled entries without registering anything: import each entry
// module through \`importModule\`, check each named export is a function and each query export is
// its admitted Router query. Boot registers the result with registerServerEntries.
async function loadServerEntries(roster, importModule) {
  const loaded = { namespaces: new Map(), routes: [], httpHandlers: [], liveQueries: new Map() };
  const namespaceOf = async (module) => {
    let namespace = loaded.namespaces.get(module);
    if (namespace === undefined) {
      namespace = await importModule(module);
      loaded.namespaces.set(module, namespace);
    }
    return namespace;
  };
  for (const route of roster.routes) {
    const fn = (await namespaceOf(route.module))[route.export];
    if (typeof fn !== "function") {
      throw new Error("module export is not a function: " + route.module + "#" + route.export);
    }
    loaded.routes.push([route.id, fn]);
  }
  for (const entry of roster.httpEntries) {
    // An interpreted entry is dispatched to the installed instance by its entry id.
    if (entry.executor === "interpreter") continue;
    const handler = (await namespaceOf(entry.module))[entry.export];
    if (typeof handler !== "function") {
      throw codedInvalidLayout("HTTP entry export is not a function: " + entry.module + "#" + entry.export);
    }
    loaded.httpHandlers.push([entry.entryId, handler]);
  }
  for (const admitted of roster.queries) {
    const query = (await namespaceOf(admitted.module))[admitted.export];
    if (typeof query !== "function") {
      throw codedInvalidLayout(
        "managed query export is not a function: " + admitted.module + "#" + admitted.export,
      );
    }
    if (query.key !== admitted.routerKey || typeof query.keyFor !== "function") {
      throw codedInvalidLayout(
        "managed query export is not the admitted Router query: " +
          admitted.module + "#" + admitted.export,
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(query, liveQuerySourceSymbol);
    // Plain query(...) values deliberately do not participate in live refresh.
    if (descriptor === undefined) continue;
    const providerQuery = descriptor.value;
    if (
      descriptor.enumerable !== false || descriptor.configurable !== false || descriptor.writable !== false ||
      typeof providerQuery !== "function" || providerQuery === query ||
      query.key !== admitted.routerKey || providerQuery.key !== admitted.routerKey ||
      typeof query.keyFor !== "function" || providerQuery.keyFor !== query.keyFor ||
      liveQueriesByProvider.has(providerQuery) || loaded.liveQueries.has(providerQuery)
    ) throw codedInvalidLayout("managed live query projection is malformed");
    loaded.liveQueries.set(providerQuery, Object.freeze({
      ...admitted,
      producer: queryProducerKey(admitted.modulePath, admitted.export),
      query,
    }));
  }
  return loaded;
}

// Register what loadServerEntries loaded, in one synchronous turn.
function registerServerEntries(loaded) {
  for (const [module, namespace] of loaded.namespaces) namespaces.set(module, namespace);
  for (const [id, fn] of loaded.routes) registerServerReference(id, fn);
  for (const [entryId, handler] of loaded.httpHandlers) httpHandlers.set(entryId, handler);
  for (const [providerQuery, association] of loaded.liveQueries) {
    liveQueriesByProvider.set(providerQuery, association);
  }
}

// W2: everything below imports what the image supplies (its collection schema module, its server
// modules and through them its packages and vendored URLs).
await importPermit;
// The schema install's private replace capability, kept for schema revisions; undefined without one.
// SQLite builds the tables from the facts; Postgres takes the generated module's.
${
  input.collectionSchema === undefined
    ? "const collectionInstall = undefined;"
    : `const collectionSchema = ${JSON.stringify(input.collectionSchema)};
const collectionNamespace = await import(new URL(${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}, moduleRoot));
const collectionInstall = installAuthorizedCollectionDatabase(collectionSchema,
  (collectionDialect.engine === "sqlite" ? collectionDialect.tablesOf(collectionSchema) : undefined) ??
    Object.freeze(Object.fromEntries(Object.keys(collectionSchema.collections).map((name) => [name, collectionNamespace[name]]))),
  collectionNamespace[${JSON.stringify(collectionSchemaBindingExportName(Object.keys(input.collectionSchema.collections)))}]?.entities ?? [],
  collectionDialect);`
}

try {
  registerServerEntries(
    await loadServerEntries(
      { routes, httpEntries: httpEntryRoster, queries: queryRoster },
      importServerModule,
    ),
  );
} catch (error) {
  if (!browserExplicit || error?.code !== "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED" || error.fault !== "user") throw error;
  // The browser rewrite's refusal keeps its code: a Worker error event reaches the parent as a
  // crash. The parent terminates this Worker when the message arrives, so nothing after this runs.
  controlPostMessage({ type: "activation-failed", error: serializeError(error) });
  await new Promise(() => {});
}

// Server module re-import. A prepared revision's copies are imported and validated, nothing
// registered; apply registers them in one synchronous turn. Revision data stays until the Worker
// ends: old copies stay loaded and older aliases may still call.
const preparedRevisions = new Map();
const discardedRevisions = new Set();

// \`server-reimport-prepare\` \`{ revision, modules, releaseImageId, version, routes, httpEntries,
// queries, contractChanged }\`: \`modules\` are the reloaded logical paths, written under
// \`__karst/reimport/<revision>/\` with the revision's descriptor; the rosters are the target's
// whole rosters. Entries in retained modules keep their registration; the others load from the
// revision's snapshot.
async function handleReimportPrepare(message) {
  const requestId = message.requestId;
  try {
    const revision = message.revision;
    const strings = (rows) => Array.isArray(rows) && rows.every((row) => typeof row === "string");
    if (
      !Number.isSafeInteger(revision) || revision <= currentRevision.revision || revisionTables.has(revision) ||
      !strings(message.modules) || typeof message.releaseImageId !== "string" ||
      typeof message.version !== "string" || !Array.isArray(message.routes) ||
      !Array.isArray(message.httpEntries) || !Array.isArray(message.queries) || !strings(message.contractChanged)
    ) {
      throw codedTransportError("server re-import prepare payload is malformed");
    }
    const reloaded = new Set(message.modules);
    const directory = ${JSON.stringify(MODULE_REIMPORT_DIR)} + "/" + revision;
    const table = new Map(moduleTable);
    for (const path of reloaded) table.set(path, new URL(directory + "/" + path, moduleRoot).href);
    revisionTables.set(revision, table);
    const routeModules = new Map(routes.map((route) => [route.id, route.module]));
    const httpModules = new Map(httpEntryRoster.map((entry) => [entry.entryId, entry.module]));
    const producers = new Set(esmQueryProducers);
    const loaded = await loadServerEntries(
      {
        routes: message.routes.filter(
          (route) => reloaded.has(route.module) || routeModules.get(route.id) !== route.module,
        ),
        httpEntries: message.httpEntries.filter(
          (entry) => reloaded.has(entry.module) || httpModules.get(entry.entryId) !== entry.module,
        ),
        queries: message.queries.filter(
          (query) => reloaded.has(query.module) || !producers.has(queryProducerKey(query.modulePath, query.export)),
        ),
      },
      (path) => {
        const url = table.get(path);
        if (url === undefined) throw codedInvalidLayout("server module is not in the module table: " + path);
        return import(url);
      },
    );
    // A prepare the parent discarded meanwhile (its timeout) keeps its modules loaded, unregistered.
    if (!discardedRevisions.has(revision)) {
      preparedRevisions.set(revision, Object.freeze({
        directory,
        table,
        reloaded,
        loaded,
        releaseImageId: message.releaseImageId,
        version: message.version,
        routes: message.routes,
        httpEntries: message.httpEntries,
        queries: message.queries,
        contractChanged: message.contractChanged,
      }));
    }
    postResult({ type: "result", requestId, value: { prepared: revision } });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// \`schema-revision-prepare\` \`{ revision, releaseImageId, version, collectionSchema, bindingExport }\`:
// a schema revision, whose files the parent wrote under \`__karst/reimport/<revision>/\` (the
// successor's served descriptor and its copy of the schema module). Postgres imports the copy and
// takes its tables; SQLite builds them from the projection and imports nothing. Either way the
// tables are checked against the projection and the collection database is prepared; nothing is
// installed or registered. \`interpreted-apply\` swaps it in after its commit (applySchemaRevision).
async function handleSchemaRevisionPrepare(message) {
  const requestId = message.requestId;
  try {
    const revision = message.revision;
    const schema = message.collectionSchema;
    if (
      collectionInstall === undefined || !Number.isSafeInteger(revision) ||
      revision <= currentRevision.revision || revisionTables.has(revision) ||
      typeof message.releaseImageId !== "string" || typeof message.version !== "string" ||
      typeof schema !== "object" || schema === null || typeof schema.collections !== "object" ||
      schema.collections === null || typeof message.bindingExport !== "string"
    ) {
      throw codedTransportError("schema revision prepare payload is malformed");
    }
    const directory = ${JSON.stringify(MODULE_REIMPORT_DIR)} + "/" + revision;
    const table = new Map(moduleTable);
    table.set(${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}, new URL(directory + "/" + ${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}, moduleRoot).href);
    revisionTables.set(revision, table);
    let tables = collectionDialect.engine === "sqlite" ? collectionDialect.tablesOf(schema) : undefined;
    let entities = [];
    if (tables === undefined) {
      const namespace = await import(table.get(${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}));
      tables = Object.freeze(Object.fromEntries(Object.keys(schema.collections).map((name) => [name, namespace[name]])));
      entities = namespace[message.bindingExport]?.entities ?? [];
    }
    const database = collectionInstall.prepare(schema, tables, entities);
    if (!discardedRevisions.has(revision)) {
      preparedRevisions.set(revision, Object.freeze({
        schema: database,
        directory,
        table,
        releaseImageId: message.releaseImageId,
        version: message.version,
      }));
    }
    postResult({ type: "result", requestId, value: { prepared: revision } });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// The schema revision's swap, in the turn of the interpreted commit: the prepared database becomes
// the installed one, the module table and namespace cache name the revision's copy, and the
// revision becomes current. Its ESM producers are the current ones. Assignments only.
function applySchemaRevision(revision, prepared) {
  preparedRevisions.delete(revision);
  collectionInstall.replace(prepared.schema);
  namespaces.delete(${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)});
  moduleTable.set(${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}, prepared.table.get(${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}));
  revisionProducers.set(revision, currentProducers);
  revisionReloaded.set(revision, new Set([${JSON.stringify(MODULE_DATABASE_SCHEMA_PATH)}]));
  schemaRevisionAt = revision;
  currentRevision = Object.freeze({
    revision,
    releaseImageId: prepared.releaseImageId,
    version: prepared.version,
    descriptorDirectory: prepared.directory,
    modules: prepared.table,
  });
}

// \`schema-preview-prepare\` \`{ revision, collectionSchema }\`: a provisional update's schema. Its
// tables come from the collection facts on every engine (\`collectionDialect.tablesOf\`), so nothing
// is written or imported and no re-import slot is taken; the module table, the namespace cache and
// the descriptor stay the saved revision's. Prepared and marked \`preview\`; \`interpreted-apply\`
// with \`provisional: true\` swaps it in (applyProvisionalSchema).
function handleSchemaPreviewPrepare(message) {
  const requestId = message.requestId;
  try {
    const revision = message.revision;
    const schema = message.collectionSchema;
    if (
      collectionInstall === undefined || !Number.isSafeInteger(revision) ||
      revision <= currentRevision.revision || revisionTables.has(revision) ||
      preparedRevisions.has(revision) || abortedRevisions.has(revision) ||
      typeof schema !== "object" || schema === null || typeof schema.collections !== "object" ||
      schema.collections === null
    ) {
      throw codedTransportError("schema preview prepare payload is malformed");
    }
    // \`entities\` is read nowhere in the collection runtime; the SQLite path passes none either.
    const database = collectionInstall.prepare(schema, collectionDialect.tablesOf(schema), []);
    preparedRevisions.set(revision, Object.freeze({ schema: database, preview: true }));
    postResult({ type: "result", requestId, value: { prepared: revision } });
  } catch (error) {
    postFailure(requestId, error);
  }
}

// The provisional swap, in the turn of the provisional apply: keeps what it replaces for an abort,
// then installs the preview's database and makes its revision current with the same image,
// version, descriptor and module table. A call from an older revision is then stale. Assignments
// only; the prepared entry is dropped, so an abort leaves nothing of it referenced.
function applyProvisionalSchema(revision, prepared) {
  preparedRevisions.delete(revision);
  provisionalSchema = Object.freeze({
    revision,
    installed: collectionInstall.current(),
    currentRevision,
    schemaRevisionAt,
  });
  collectionInstall.replace(prepared.schema);
  revisionProducers.set(revision, currentProducers);
  schemaRevisionAt = revision;
  currentRevision = Object.freeze({ ...currentRevision, revision });
}

// \`server-reimport-apply\` \`{ revision }\`, one synchronous turn: register the prepared exports
// (stable-keyed tables replaced, live queries grown), point the module table and the namespace
// cache at the new copies, record the revision's producers, contract changes and reloaded paths, and
// make it current. A failure leaves registration partly done: the parent terminates the Worker.
function handleReimportApply(message) {
  const requestId = message.requestId;
  // A provisional update applies over the saved revision; only its commit or abort ends it.
  if (provisionalRecord !== undefined) {
    postFailure(requestId, codedTransportError("server re-import apply payload is malformed"));
    return;
  }
  const prepared = preparedRevisions.get(message.revision);
  if (prepared === undefined) {
    postFailure(requestId, codedInvalidLayout("server re-import revision is not prepared: " + message.revision));
    return;
  }
  try {
    const revision = message.revision;
    preparedRevisions.delete(revision);
    for (const path of prepared.reloaded) {
      namespaces.delete(path);
      moduleTable.set(path, prepared.table.get(path));
    }
    registerServerEntries(prepared.loaded);
    routes = prepared.routes;
    httpEntryRoster = prepared.httpEntries;
    interpretedHttpEntries = new Set(
      httpEntryRoster.filter((entry) => entry.executor === "interpreter").map((entry) => entry.entryId),
    );
    const compiledHttp = new Set(
      httpEntryRoster.filter((entry) => entry.executor !== "interpreter").map((entry) => entry.entryId),
    );
    for (const entryId of [...httpHandlers.keys()]) if (!compiledHttp.has(entryId)) httpHandlers.delete(entryId);
    queryRoster = prepared.queries;
    esmQueryProducers = esmQueryProducersOf(queryRoster);
    currentProducers = producerRevisionOf(esmQueryProducers);
    revisionProducers.set(revision, currentProducers);
    for (const entryId of prepared.contractChanged) contractChangedAt.set(entryId, revision);
    revisionReloaded.set(revision, prepared.reloaded);
    currentRevision = Object.freeze({
      revision,
      releaseImageId: prepared.releaseImageId,
      version: prepared.version,
      descriptorDirectory: prepared.directory,
      modules: prepared.table,
    });
    postResult({ type: "result", requestId, value: { applied: revision } });
  } catch (error) {
    applyFailed = true;
    postFailure(requestId, error);
  }
}

// Installed whatever the boot roster holds, so a re-import adding the first live query refreshes.
if (globalThis[liveQueryProviderSymbol] !== undefined) {
  throw codedInvalidLayout("managed live query provider is already installed");
}
globalThis[liveQueryProviderSymbol] = Object.freeze({
  revision: 1,
  refresh: Object.freeze({
    subscribe(query) {
      const association = liveQueriesByProvider.get(query);
      const event = getRequestEvent();
      if (association === undefined || event === undefined) return null;
      return () => {};
    },
    invoke(query, args, run) {
      const association = liveQueriesByProvider.get(query);
      const event = getRequestEvent();
      if (association === undefined || event === undefined) return run();
      const requestId = event.locals && event.locals.__karstRequestId;
      const sourceServerReferenceId = queryBindings.get(requestId)?.get(association.producer);
      if (typeof sourceServerReferenceId !== "string") {
        throw codedInvalidLayout("managed live query invocation binding is unavailable");
      }
      const cacheKey = Reflect.apply(association.query.keyFor, association.query, args);
      if (typeof cacheKey !== "string" || !cacheKey.startsWith(association.routerKey)) {
        throw codedInvalidLayout("managed live query key is malformed");
      }
      const token = Object.freeze({
        association: Object.freeze({ ...association, sourceServerReferenceId }),
        cacheKey,
      });
      pendingLiveQueryInvocations.push(token);
      try {
        return run();
      } finally {
        const index = pendingLiveQueryInvocations.indexOf(token);
        if (index !== -1) pendingLiveQueryInvocations.splice(index, 1);
      }
    },
  }),
});

function errorFromMessage(error) {
  return Object.assign(new Error(error.message), {
    name: error.name || "Error",
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(error.fault === undefined ? {} : { fault: error.fault }),
    ...(error.repair === undefined ? {} : { repair: error.repair }),
    ...(typeof error.thrown === "string" ? { thrown: error.thrown } : {}),
  });
}

controlPostMessage({ type: "ready" });
`;
}

/** What a provisional generation is decided from: the candidate's image and record alone. */
type GenerationInput = {
  readonly provisionalKey: string;
  readonly serverModules: Readonly<Record<string, string>> | undefined;
  readonly routes: readonly RouteEntry[];
  readonly logicalVersion: string;
  readonly interpreted: InterpretedServerRecord;
  readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
};

/**
 * The execution differences against a saved record whose preview boots the candidate as a
 * provisional generation instead of holding (`docs/specs/execution.md`, Provisional generation).
 */
const GENERATION_DIFFERENCES: ReadonlySet<string> = new Set(["bridge", "package", "http-entry"]);

export class ModuleExecutor {
  readonly #artifactRoot: string;
  readonly #tenantId: string;
  readonly #deadlineMs: number;
  readonly #watchdogGraceMs: number;
  readonly #disposeWaitMs: number;
  readonly #packageSources: {
    readonly runtime: readonly string[];
    readonly project?: string;
    readonly runtimeOnly: ReadonlySet<string>;
  };
  readonly #removeGeneration: (moduleRoot: string) => Promise<void>;
  readonly #schemaSwapFault: (() => boolean) | undefined;
  readonly #onWorkerCreated: ((instanceId: string) => void) | undefined;
  readonly #onLinkedFault: (fault: LinkedCallbackFault) => void;
  readonly #onFloatingRejection: (rejection: FloatingRejection) => void;
  readonly #onProgramFault: ((fault: ProgramActivationFault) => void) | undefined;
  readonly #holdProgramSource:
    | ((sourceReleaseImageId: string) => { release(): void } | undefined)
    | undefined;
  readonly #workerFactory: WorkerFactory;
  readonly #contextMode: ModuleInvocationContextMode;
  readonly #authEnabled: boolean;
  /** Changed once, by `attachDatabaseEngine`; read at each generation's boot. */
  #databaseEngine: "postgres" | "sqlite";
  /** Replaced by {@link applyEnvironment}; read at each generation's boot. */
  #projectEnvironmentNames: readonly string[];
  /**
   * Counts environment applies. A generation is stamped with it when its boot starts, before the
   * boot reads the environment; one of an older epoch never registers ({@link #loadVersion},
   * {@link #takeEarly}).
   */
  #environmentEpoch = 0;
  readonly #bundlerProvider: ModuleBundlerProvider | undefined;
  readonly #prebuiltRuntimeRoot: string | undefined;
  readonly #lucideRootUrl: string;
  readonly #uiRenderWatchdogMs: number;
  readonly #uiInstallsPerGeneration: number;
  readonly #serverReimportsPerGeneration: number;
  readonly #versions = new Map<string, LoadedVersion>();
  readonly #uiBareRoots = new UiBareRootsTable();
  /** Diagnostic projection for an exact image after its worker has retired. */
  readonly #logicalVersions = new Map<string, string>();
  readonly #cleanupTasks = new Map<Promise<void>, ReadonlySet<string>>();
  readonly #cleanupFailures = new Map<string, ModuleUnavailableError[]>();
  #nextRequestId = 1;
  #nextInstanceOrdinal = 1;
  /**
   * Every program activation id this executor was asked to activate, recorded
   * synchronously before any await or Worker packet and never removed.
   */
  readonly #programActivationIds = new Set<string>();
  /**
   * Program server records and units this executor holds: a record while a live
   * activation runs it, and the last staged one. A successor names one of them as its basis and
   * carries only the units it lacks.
   */
  readonly #programUnits = new InterpretedUnitStore();
  /** Activation ids the host retired to free a live-pin slot; later calls refuse `pin-width-shed`. */
  readonly #shedActivationIds = new Set<string>();
  /** Activations that took their source-image hold and are still starting. */
  readonly #programStarting = new Set<Promise<unknown>>();
  /**
   * Images loaded without a Worker (no server module, linked or UI lane): the first program
   * activation on one starts its Worker, which retires with the image like any other.
   */
  readonly #workerless = new Map<string, () => Promise<unknown>>();
  readonly #workerStarts = new Map<string, Promise<void>>();
  readonly #spareEnabled: boolean;
  readonly #spareDelayMs: number;
  /** At most one spare Worker ({@link SpareWorker}). */
  #spare: SpareWorker | undefined;
  /** A settle asked for a spare that has not booted yet. */
  #spareWanted = false;
  #spareTimer: ReturnType<typeof setTimeout> | undefined;
  /** Activations, publications and early preparations in flight: no spare boots while one runs. */
  #spareHolds = 0;
  /** Set by {@link disposeAll}: no spare boots after it. */
  #spareClosed = false;
  /** {@link #generationBasePaths}, read once. */
  #generationBase: Promise<ReadonlySet<string>> | undefined;
  /** New generations activations used (booted late or adopted early), for the interpreted rule. */
  #generationsUsed = 0;
  /**
   * Generations whose Worker exists and that no key in {@link #versions} names yet (booting, held
   * early, or prepared for a preview), each with the act that ends it as a crash would. An
   * environment apply ends them all: their Workers hold the previous environment.
   */
  readonly #unregistered = new Map<LoadedVersion, () => Promise<void>>();
  /** Early preparations no image has adopted or discarded yet. */
  readonly #early = new Map<EarlyServerExecution, EarlyHeld>();
  /**
   * Early in-place prepares not yet answered: each holds its predecessor's candidate and bindings
   * before it enters {@link #early}, so an activation's decision waits for them.
   */
  readonly #earlyUpdates = new Set<Promise<void>>();
  /**
   * Activations clearing early in-place updates before their decision. While one runs,
   * {@link prepareEarly} prepares no in-place update: each new one would extend that wait.
   */
  #deciding = 0;
  /**
   * Activations in progress, by the generation they succeed, until each returns its disposition or
   * candidate: a provisional prepare on that generation refuses `predecessor-busy` meanwhile, so it
   * never lands on a generation an activation is replacing.
   */
  readonly #activationsFrom = new Map<LoadedVersion, number>();
  /**
   * A provisional apply or abort in progress: one at a time, and an activation waits for it
   * before it decides ({@link #inPreviewTurn}).
   */
  #previewTurn: Promise<void> | undefined;
  /** The preview turn in progress is an environment apply's ({@link #inPreviewTurn}). */
  #environmentTurn = false;
  /** The applied provisional generation, until its abort or end. */
  #provisionalGeneration: ProvisionalGeneration | undefined;
  /** A provisional generation booting or booted and not applied: an activation supersedes it. */
  #generationPrepared: { readonly supersede: () => Promise<void> } | undefined;
  /** Set by {@link closeProgram}: no program activation starts after it. */
  #programClosed = false;
  /** Live program activations by host-issued id. */
  readonly #programActivations = new Map<
    string,
    {
      readonly loaded: LoadedVersion;
      readonly record: ProgramActivationRecord;
    }
  >();

  constructor(options: ModuleExecutorOptions) {
    if (!isSafeSegment(options.tenantId)) {
      throw new Error("ModuleExecutor: tenantId is not a safe path segment");
    }
    if (!Number.isFinite(options.deadlineMs) || options.deadlineMs <= 0) {
      throw new Error("ModuleExecutor: deadlineMs must be a positive finite number");
    }
    if (
      options.watchdogGraceMs !== undefined &&
      (!Number.isFinite(options.watchdogGraceMs) || options.watchdogGraceMs < 0)
    ) {
      throw new Error("ModuleExecutor: watchdogGraceMs must be a non-negative finite number");
    }
    this.#artifactRoot = resolve(options.artifactRoot);
    this.#tenantId = options.tenantId;
    this.#deadlineMs = options.deadlineMs;
    this.#watchdogGraceMs = options.watchdogGraceMs ?? MODULE_EXECUTOR_WATCHDOG_GRACE_MS;
    this.#disposeWaitMs = options.disposeWaitMs ?? options.deadlineMs;
    this.#removeGeneration =
      options.removeGeneration ??
      ((moduleRoot) => rm(moduleRoot, { recursive: true, force: true }));
    this.#schemaSwapFault = options.schemaSwapFault;
    this.#onWorkerCreated = options.onWorkerCreated;
    this.#onLinkedFault =
      options.onLinkedFault ?? ((fault) => console.error("linked callback refused", fault));
    this.#onFloatingRejection = options.onFloatingRejection ?? logFloatingRejection;
    this.#onProgramFault = options.onProgramFault;
    this.#holdProgramSource = options.holdProgramSource;
    this.#workerFactory = options.workerFactory ?? nodeWorkerFactory;
    this.#spareEnabled = options.spareWorker === true;
    this.#spareDelayMs = options.spareDelayMs ?? SPARE_DELAY_MS;
    this.#contextMode = options.contextMode ?? "node-async-local";
    this.#authEnabled = options.authEnabled === true;
    this.#databaseEngine = options.databaseEngine ?? "postgres";
    this.#bundlerProvider =
      options.bundlerProvider === undefined
        ? undefined
        : Object.freeze({ build: options.bundlerProvider.build });
    this.#prebuiltRuntimeRoot = options.prebuiltRuntimeRoot;
    const lucideRoot = options.lucideRoot ?? releaseLucideRoot();
    this.#lucideRootUrl =
      lucideRoot === undefined ? "" : pathToFileURL(`${resolve(lucideRoot)}${sep}`).href;
    this.#uiRenderWatchdogMs = options.uiRenderWatchdogMs ?? UI_RENDER_WATCHDOG_MS;
    this.#uiInstallsPerGeneration = options.uiInstallsPerGeneration ?? UI_INSTALLS_PER_GENERATION;
    this.#serverReimportsPerGeneration =
      options.serverReimportsPerGeneration ?? SERVER_REIMPORTS_PER_GENERATION;
    const sources = options.packageSources ?? modulePackageSourcesFromEnvironment();
    this.#projectEnvironmentNames =
      options.projectEnvironmentNames ?? projectEnvironmentNamesFromEnvironment();
    this.#packageSources = Object.freeze({
      runtime: Object.freeze(sources.runtime.map((root) => resolve(root))),
      ...(sources.project === undefined ? {} : { project: resolve(sources.project) }),
      runtimeOnly: new Set(sources.runtimeOnly ?? []),
    });
  }

  /**
   * A host constructed without a database attaches SQLite (`ServerHost.attachDatabase`): later
   * generations boot on its collection dialect. An early generation booted before it is not adopted
   * ({@link #takeEarly}); the spare Worker imports its dialect only at its take. One way: postgres
   * to sqlite.
   */
  attachDatabaseEngine(engine: "sqlite"): void {
    if (this.#databaseEngine !== "postgres")
      throw new Error("ModuleExecutor: the database engine is already attached");
    this.#databaseEngine = engine;
  }

  /**
   * Whether the generation `imageKey` is mapped to was retired under it (it drains or is dead): the
   * key's calls refuse KST_SERVER_MODULE_UNAVAILABLE and never serve again, so its owner materializes the image again
   * before it routes to it ({@link #loadVersion} replaces a retired generation under the same key).
   * An environment apply and a preview abort that cannot drain leave such keys.
   */
  retired(imageKey: string): boolean {
    const instance = this.#versions.get(imageKey);
    return instance !== undefined && (instance.draining || instance.dead !== undefined);
  }

  /**
   * Package-private receipt projection for an already-live full-image alias; none for a key whose
   * generation was retired under it ({@link retired}).
   */
  dispositionFor(imageKey: string): ModuleExecutionDisposition | undefined {
    const instance = this.#versions.get(imageKey);
    if (
      instance === undefined ||
      !instance.aliases.has(imageKey) ||
      instance.dead !== undefined ||
      instance.draining
    ) {
      return undefined;
    }
    const alias = instance.aliases.get(imageKey)!;
    return Object.freeze({
      kind: alias.dispositionKind,
      serverExecutionImageId: instance.execution.serverExecutionImageId,
      instanceId: instance.instanceId,
      ...(instance.interpreted === undefined
        ? {}
        : { interpreterInstanceId: instance.interpreted.interpreterInstanceId }),
      ...(alias.stateReset === undefined ? {} : { stateReset: alias.stateReset }),
    });
  }

  /**
   * What calls under a live full-image alias run ({@link aliasExecutionImage}) with its instance and
   * interpreter instance; undefined when {@link dispositionFor} is.
   */
  executionIdentityFor(imageKey: string): string | undefined {
    const disposition = this.dispositionFor(imageKey);
    if (disposition === undefined || disposition.kind === "none") return undefined;
    const alias = this.#versions.get(imageKey)!.aliases.get(imageKey)!;
    return `${disposition.instanceId}/${disposition.interpreterInstanceId ?? ""}/${alias.executionImage}`;
  }

  async loadVersion(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[] = [],
    logicalVersion: string = imageKey,
    interpreted?: InterpretedServerRecord,
    selectedArtifact?: AdmittedSelectedArtifact,
  ): Promise<void> {
    await this.activateVersion(
      imageKey,
      serverModules,
      routes,
      serverPackages,
      logicalVersion,
      interpreted,
      selectedArtifact,
    );
  }

  /**
   * Package-private host activation seam with immediate-predecessor continuity. `interpreted` is
   * the image's interpreted application server record, resolved by the host child from the server
   * successor and its retained units; a new generation installs it after `ready` and
   * before the caller's ServingState flip.
   */
  async activateVersion(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[] = [],
    logicalVersion: string = imageKey,
    interpreted?: InterpretedServerRecord,
    selectedArtifact?: AdmittedSelectedArtifact,
    immediatePredecessorImageKey?: string,
    purpose: ModuleExecutionPurpose = "activate",
  ): Promise<ModuleExecutionDisposition> {
    const prepared = await this.prepareVersion(
      imageKey,
      serverModules,
      routes,
      serverPackages,
      logicalVersion,
      interpreted,
      selectedArtifact,
      immediatePredecessorImageKey,
      purpose,
    );
    return await prepared.publish();
  }

  /**
   * Prepare `imageKey`'s server execution before its activation is proved, by the checks and
   * decision {@link prepareVersion} makes against `immediatePredecessorImageKey`. A new generation
   * is booted (W1): files, Worker start and Karst's runtime; no module the image supplies is
   * imported, and no alias, serving or cleanup entry names it. An interpreted record that would
   * update the predecessor in place, alone or with a schema revision, has its update prepared in
   * the predecessor's Worker (decode, qualify, compose; nothing runs), and one whose update the
   * Worker refuses boots W1 instead. The schema revision itself is prepared by the activation.
   * Undefined when that activation would reuse or re-import, the image is route-free, or a
   * generation of the image is still cleaning up.
   */
  async prepareEarly(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[],
    logicalVersion: string,
    selectedArtifact: AdmittedSelectedArtifact,
    immediatePredecessorImageKey: string | undefined,
    interpreted?: InterpretedServerRecord,
  ): Promise<EarlyServerExecution | undefined> {
    this.#spareHolds++;
    try {
      return await this.#prepareEarly(
        imageKey,
        serverModules,
        routes,
        serverPackages,
        logicalVersion,
        selectedArtifact,
        immediatePredecessorImageKey,
        interpreted,
      );
    } finally {
      this.#spareHolds--;
      this.#kickSpare();
    }
  }

  async #prepareEarly(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[],
    logicalVersion: string,
    selectedArtifact: AdmittedSelectedArtifact,
    immediatePredecessorImageKey: string | undefined,
    interpreted: InterpretedServerRecord | undefined,
  ): Promise<EarlyServerExecution | undefined> {
    const engine = this.#databaseEngine;
    if (
      this.#versions.has(imageKey) ||
      this.#cleanupFailures.has(imageKey) ||
      [...this.#cleanupTasks.values()].some((versions) => versions.has(imageKey))
    )
      return undefined;
    const plan = this.#planLoad(
      imageKey,
      serverModules,
      routes,
      logicalVersion,
      interpreted,
      selectedArtifact,
      false,
    );
    if (plan.kind === "workerless") return undefined;
    // An applied provisional generation: the activation adopts an equal one, booting nothing, and
    // disposes any other first, so nothing is prepared beside it.
    const generation = this.#provisionalGeneration;
    if (generation !== undefined) {
      workCount(
        this.#adoptionRefusal(generation, {
          imageKey,
          serverExecutionImageId: plan.serverExecutionImageId,
          interpreted,
          uiPresent: plan.uiPresent,
        }) === undefined
          ? "server-host.early.commit-pending"
          : "server-host.early.skipped.provisional",
      );
      return undefined;
    }
    const predecessor =
      immediatePredecessorImageKey === undefined
        ? undefined
        : this.#versions.get(immediatePredecessorImageKey);
    const continuity =
      predecessor === undefined
        ? undefined
        : this.#continuityOf(
            predecessor,
            {
              imageKey,
              serverExecutionImageId: plan.serverExecutionImageId,
              interpreted,
              selectedArtifact,
              uiPresent: plan.uiPresent,
              purpose: "activate",
            },
            false,
          );
    // An applied provisional update: the activation commits an equal one, with nothing to prepare,
    // and aborts any other first, so nothing is prepared beside it.
    if (continuity?.kind === "commit" || continuity?.kind === "abort-first") {
      workCount(
        continuity.kind === "commit"
          ? "server-host.early.commit-pending"
          : "server-host.early.skipped.provisional",
      );
      return undefined;
    }
    if (continuity?.kind === "reuse" || continuity?.kind === "reimport") return undefined;
    // An activation is clearing in-place updates to decide: one registered now would make it wait
    // again, without bound if they keep arriving. A new generation would serve no activation that
    // updates in place, so none is prepared.
    // A schema revision's interpreted part is prepared early as an update's; its schema part waits
    // for the activation's proof, since it imports a module the image supplies.
    const inPlace = continuity?.kind === "update" || continuity?.kind === "schema";
    if (inPlace && this.#deciding > 0) {
      workCount("server-host.early.skipped.deciding");
      return undefined;
    }
    let stateReset = continuity?.kind === "reset" ? continuity.reset : undefined;
    const handle: EarlyServerExecution = Object.freeze({
      imageKey,
      predecessorKey: immediatePredecessorImageKey,
      recordId: interpreted?.recordId,
      discard: async (reason: string): Promise<void> => {
        const held = this.#early.get(handle);
        if (held === undefined) return;
        this.#early.delete(handle);
        workCount(`server-host.early.discarded.${reason}`);
        if (held.kind === "generation") {
          await held.booted.abandon();
          // The spare it took is gone; the next one boots as after a settle.
          this.#wantSpare();
          return;
        }
        held.bindings.release();
        try {
          await this.#discardInPlace(held.loaded, held.hostImageKey, handle.recordId!);
        } finally {
          this.#kickSpare();
        }
      },
    });
    if (inPlace) {
      // The in-place update's prepare, as the activation would run it (design N3: in the live
      // predecessor Worker, for a candidate that may still be refused). Registered before it
      // sets the candidate (both synchronous, so no activation decides in between): an activation
      // deciding meanwhile waits, then discards it. Registered after the reservation, so a throw
      // there leaves no entry every later activation would wait on.
      const bindings = this.#reserveBindings(predecessor!, interpreted!);
      let answered!: () => void;
      const updating = new Promise<void>((resolve) => {
        answered = resolve;
      });
      this.#earlyUpdates.add(updating);
      let prepared: ApplicationUpdatePreparation;
      try {
        prepared = await this.#prepareInterpretedUpdate(
          predecessor!,
          immediatePredecessorImageKey!,
          interpreted!,
        );
        if (prepared.inPlace) {
          this.#early.set(
            handle,
            Object.freeze({
              kind: "in-place",
              loaded: predecessor!,
              hostImageKey: immediatePredecessorImageKey!,
              bindings,
            }),
          );
          workCount("server-host.early.prepared");
          return handle;
        }
      } catch (error) {
        bindings.release();
        throw error;
      } finally {
        this.#earlyUpdates.delete(updating);
        answered();
      }
      // The activation prepares again and boots a new generation for the same refusal.
      bindings.release();
      stateReset = interpretedStateReset(
        prepared.reason as InterpretedStateResetReason,
        predecessor!.interpreted!.recordId,
        interpreted!.recordId,
        prepared.detail,
      );
    }
    const booted = await this.#bootGeneration(
      {
        imageKey,
        logicalVersion,
        serverModules,
        serverPackages,
        selectedArtifact,
        interpreted,
        stateReset,
        plan,
      },
      true,
    );
    this.#early.set(handle, Object.freeze({ kind: "generation", booted, stateReset, engine }));
    workCount("server-host.early.prepared");
    return handle;
  }

  /**
   * The early generation a new generation of `spec.imageKey` adopts: one booted for the same image
   * and interpreted record against the same immediate predecessor, with the same state reset, alive.
   * Any other is discarded and the caller boots its own.
   */
  async #takeEarly(
    early: EarlyServerExecution | undefined,
    spec: {
      readonly imageKey: string;
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly stateReset: InterpretedStateReset | undefined;
    },
    immediatePredecessorImageKey: string | undefined,
    purpose: ModuleExecutionPurpose,
    programWorker: boolean,
  ): Promise<BootedGeneration | undefined> {
    if (early === undefined) return undefined;
    const held = this.#early.get(early);
    if (held === undefined) return undefined;
    const reason =
      early.imageKey !== spec.imageKey
        ? "image"
        : early.predecessorKey !== immediatePredecessorImageKey
          ? "predecessor"
          : held.kind !== "generation" ||
              early.recordId !== spec.interpreted?.recordId ||
              JSON.stringify(held.stateReset) !== JSON.stringify(spec.stateReset) ||
              purpose !== "activate" ||
              programWorker ||
              held.engine !== this.#databaseEngine
            ? "path"
            : held.booted.loaded.environmentEpoch !== this.#environmentEpoch
              ? "environment"
              : held.booted.loaded.dead !== undefined
                ? "crashed"
                : undefined;
    if (reason !== undefined || held.kind !== "generation") {
      await early.discard(reason ?? "path");
      return undefined;
    }
    this.#early.delete(early);
    workCount("server-host.early.adopted");
    this.#generationsUsed++;
    return held.booted;
  }

  /**
   * The early in-place update an activation of `imageKey` with `recordId` on `predecessor` adopts:
   * one prepared for the same image and record in that predecessor's Worker, whose candidate the
   * Worker still holds. Undefined for any other.
   */
  #earlyInPlace(
    early: EarlyServerExecution | undefined,
    imageKey: string,
    recordId: string | undefined,
    predecessor: LoadedVersion | undefined,
    immediatePredecessorImageKey: string | undefined,
  ): Extract<EarlyHeld, { readonly kind: "in-place" }> | undefined {
    const held = early === undefined ? undefined : this.#early.get(early);
    return held?.kind === "in-place" &&
      early!.imageKey === imageKey &&
      early!.recordId === recordId &&
      early!.predecessorKey === immediatePredecessorImageKey &&
      held.loaded === predecessor &&
      predecessor.interpretedCandidate === recordId
      ? held
      : undefined;
  }

  /**
   * {@link activateVersion} split at the publication's last step. For an image whose
   * interpreted record differs from its live immediate predecessor's (same `sei1`), `purpose`
   * `"activate"` installs the target into the predecessor's Worker and prepares its in-place update
   * without running anything; `publish` then holds new interpreted calls, drains running ones and
   * applies. A schema-only `sei1` change also prepares a schema revision in that Worker, which the
   * same apply swaps in ({@link #prepareSchemaRevision}). Otherwise preparation builds or reuses the generation as before and `publish` only
   * reports it. A warm or policy materialization never updates in place. `early`: a generation
   * {@link prepareEarly} booted for this image; a new generation against the same predecessor
   * adopts it, and any other outcome discards it.
   */
  async prepareVersion(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[] = [],
    logicalVersion: string = imageKey,
    interpreted?: InterpretedServerRecord,
    selectedArtifact?: AdmittedSelectedArtifact,
    immediatePredecessorImageKey?: string,
    purpose: ModuleExecutionPurpose = "activate",
    early?: EarlyServerExecution,
  ): Promise<PreparedVersionExecution> {
    // Each settle, of the preparation and of its publication (an in-place or re-import fallback
    // starts a generation there), may ask for a spare.
    const held = async <T>(run: () => Promise<T>): Promise<T> => {
      const used = this.#generationsUsed;
      this.#spareHolds++;
      try {
        return await run();
      } finally {
        this.#spareHolds--;
        this.#spareSettled(interpreted, immediatePredecessorImageKey, used);
      }
    };
    const prepared = await held(() =>
      this.#prepareVersion(
        imageKey,
        serverModules,
        routes,
        serverPackages,
        logicalVersion,
        interpreted,
        selectedArtifact,
        immediatePredecessorImageKey,
        purpose,
        early,
      ),
    );
    // A key whose generation was retired under it ({@link retired}) is installed again here: once
    // it maps to another generation, the retired one no longer names it.
    const retiredUnder = this.retired(imageKey) ? this.#versions.get(imageKey) : undefined;
    return Object.freeze({
      publish: () =>
        held(async () => {
          const disposition = await prepared.publish();
          if (retiredUnder !== undefined && this.#versions.get(imageKey) !== retiredUnder)
            retiredUnder.aliases.delete(imageKey);
          return disposition;
        }),
      discard: () => prepared.discard(),
    });
  }

  async #prepareVersion(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[],
    logicalVersion: string,
    interpreted: InterpretedServerRecord | undefined,
    selectedArtifact: AdmittedSelectedArtifact | undefined,
    immediatePredecessorImageKey: string | undefined,
    purpose: ModuleExecutionPurpose,
    early: EarlyServerExecution | undefined,
  ): Promise<PreparedVersionExecution> {
    const start = workStart();
    const coded = (error: unknown): unknown => {
      if (error instanceof ModuleUnavailableError) return error;
      if (isCodedActivationError(error)) return error;
      if (this.#contextMode === "explicit-browser" && isBrowserThenableRefusal(error)) return error;
      return new ModuleUnavailableError(
        logicalVersion,
        "activation-failed",
        error instanceof Error ? error.message : String(error),
      );
    };
    const report = (disposition: ModuleExecutionDisposition): ModuleExecutionDisposition => {
      workEnd("server-host.worker-install", start);
      workMark("server-host.worker-install", {
        imageId: imageKey,
        versionId: logicalVersion,
        disposition: disposition.kind,
        serverExecutionImageId: disposition.serverExecutionImageId,
        ...(disposition.kind === "none" ? {} : { instanceId: disposition.instanceId }),
      });
      return disposition;
    };
    let loaded:
      | ModuleExecutionDisposition
      | InPlaceCandidate
      | ReimportCandidate
      | CommitCandidate
      | AdoptCandidate;
    // Until it returns, the activation replaces or holds a candidate on its predecessor's
    // generation: a provisional prepare there refuses.
    const activatingFrom =
      purpose === "activate" && immediatePredecessorImageKey !== undefined
        ? this.#versions.get(immediatePredecessorImageKey)
        : undefined;
    if (activatingFrom !== undefined)
      this.#activationsFrom.set(
        activatingFrom,
        (this.#activationsFrom.get(activatingFrom) ?? 0) + 1,
      );
    // A decided commit marks the provisional update committing: a throw before this returns its
    // handle discards it, so an abort never waits on it forever.
    let commit: CommitCandidate | AdoptCandidate | undefined;
    try {
      try {
        loaded = await this.#loadVersion(
          imageKey,
          serverModules,
          routes,
          serverPackages,
          logicalVersion,
          interpreted,
          selectedArtifact,
          immediatePredecessorImageKey,
          false,
          purpose,
          undefined,
          early,
        );
        if (loaded.kind === "commit" || loaded.kind === "adopt") commit = loaded;
      } catch (error) {
        throw coded(error);
      } finally {
        if (activatingFrom !== undefined) {
          const remaining = this.#activationsFrom.get(activatingFrom)! - 1;
          if (remaining === 0) this.#activationsFrom.delete(activatingFrom);
          else this.#activationsFrom.set(activatingFrom, remaining);
        }
        // An early generation this load did not adopt never serves.
        await early?.discard("path");
      }
    } catch (error) {
      if (commit?.kind === "adopt") commit.settle();
      else if (commit !== undefined) await this.#discardCommit(commit);
      throw error;
    }
    if (loaded.kind === "adopt") {
      const adoption = loaded;
      let published = false;
      return Object.freeze({
        publish: async (): Promise<ModuleExecutionDisposition> => {
          if (published) throw new Error("a prepared server execution publishes once");
          published = true;
          try {
            return report(await this.#publishAdoption(adoption));
          } catch (error) {
            throw coded(error);
          }
        },
        discard: async (): Promise<void> => {
          if (published) return;
          published = true;
          adoption.settle();
        },
      });
    }
    if (loaded.kind === "reimport") {
      const reimport = loaded;
      let published = false;
      return Object.freeze({
        publish: async (): Promise<ModuleExecutionDisposition> => {
          if (published) throw new Error("a prepared server execution publishes once");
          published = true;
          try {
            return report(await this.#publishReimport(reimport));
          } catch (error) {
            throw coded(error);
          }
        },
        discard: async (): Promise<void> => {
          if (published) return;
          published = true;
          await this.#discardReimportRevision(
            reimport.loaded,
            reimport.hostImageKey,
            reimport.revision,
          );
        },
      });
    }
    if (loaded.kind === "commit") {
      const commit = loaded;
      let committed = false;
      return Object.freeze({
        publish: async (): Promise<ModuleExecutionDisposition> => {
          if (committed) throw new Error("a prepared server execution publishes once");
          committed = true;
          try {
            return report(await this.#publishCommit(commit));
          } catch (error) {
            throw coded(error);
          }
        },
        discard: async (): Promise<void> => {
          if (committed) return;
          committed = true;
          await this.#discardCommit(commit);
        },
      });
    }
    if (loaded.kind !== "in-place") {
      const disposition = report(loaded);
      return Object.freeze({
        publish: async () => disposition,
        discard: async () => {},
      });
    }
    const candidate = loaded;
    let settled = false;
    return Object.freeze({
      publish: async (): Promise<ModuleExecutionDisposition> => {
        if (settled) throw new Error("a prepared server execution publishes once");
        settled = true;
        try {
          return report(await this.#publishInPlace(candidate));
        } catch (error) {
          // A provisional generation's update that threw (KST_SERVER_MODULE_INIT_FAILED) disposes it and boots.
          if (
            candidate.settle !== undefined &&
            (error as { code?: unknown } | null)?.code === "KST_SERVER_MODULE_INIT_FAILED"
          ) {
            try {
              return report(await candidate.fallback(candidate.stateReset!));
            } catch (fallbackError) {
              throw coded(fallbackError);
            }
          }
          throw coded(error);
        } finally {
          // A committed update made the reservation the instance's; every other outcome ends it.
          if (candidate.loaded.interpretedBindings !== candidate.bindings)
            candidate.bindings.release();
          candidate.settle?.();
        }
      },
      discard: async (): Promise<void> => {
        if (settled) return;
        settled = true;
        candidate.settle?.();
        candidate.bindings.release();
        await this.#discardInPlace(
          candidate.loaded,
          candidate.hostImageKey,
          candidate.interpreted.recordId,
        );
        if (candidate.schema !== undefined) {
          workCount("server-host.schema-update.discarded");
          await this.#discardReimportRevision(
            candidate.loaded,
            candidate.hostImageKey,
            candidate.schema.revision,
          );
        }
      },
    });
  }

  /**
   * The checks and rosters of loading `imageKey`, computed from the image alone: no Worker, file or
   * table changes. A route-free image with no interpreted code, UI or program Worker is
   * `workerless`.
   */
  #planLoad(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    logicalVersion: string,
    interpreted: InterpretedServerRecord | undefined,
    selectedArtifact: AdmittedSelectedArtifact | undefined,
    programWorker: boolean,
  ): LoadPlan {
    if (!isSafeSegment(imageKey)) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "image key is not a safe path segment",
      );
    }
    if (!isSafeSegment(logicalVersion)) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "logical version is not a safe path segment",
      );
    }
    const retainedSelection =
      selectedArtifact === undefined
        ? undefined
        : selectedArtifactExecutionSlotOf(selectedArtifact);
    if (
      selectedArtifact !== undefined &&
      moduleInvocationContextModeForEmitter(selectedArtifact.artifact.emitterAbi) !==
        this.#contextMode
    ) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "server module emitter context disagrees with executor mode",
      );
    }
    if (this.#contextMode === "explicit-browser" && selectedArtifact === undefined) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "browser server execution requires an admitted emitter context",
      );
    }
    const serverExecutionImageId = retainedSelection?.serverExecutionImageId ?? imageKey;
    const interpretedPresent = interpreted !== undefined;
    const interpretedQueryProducers = interpretedQueryProducersOf(interpreted?.units ?? []);
    if (
      interpretedPresent &&
      (retainedSelection === undefined ||
        retainedSelection.artifact.serverRecordId !== interpreted.recordId)
    ) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "interpreted server code requires the admitted selected image that names its record",
      );
    }
    if (
      this.#contextMode === "explicit-browser" &&
      selectedArtifact?.uiPlan?.plan.sites.some((site) => site.initial === "ssr")
    ) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "browser SSR has no explicit render context handoff",
      );
    }
    // UI plans need the pinned Router runtime, including on images without operation routes.
    const uiPresent = selectedArtifact?.uiPlan !== undefined;
    const moduleRoutes = routes.flatMap((route) =>
      route.handler.kind === "module"
        ? [
            {
              module: route.handler.module,
              export: route.handler.export,
              id: route.handler.id,
            },
          ]
        : [],
    );
    // HTTP entries of the admitted image, dispatched only by entry id:
    // compiled ones load at Worker boot, interpreted ones are entries of the installed record.
    // An HTTP-only image has no module routes.
    const httpEntries = retainedSelection?.serverExecutionManifest.httpEntries ?? [];
    const currentUserRouteIds = new Set(
      routes.flatMap((route) =>
        route.handler.kind === "module" &&
        route.capabilityImports?.some(
          (binding) => binding.path.length === 1 && binding.path[0] === "me",
        )
          ? [route.handler.id]
          : [],
      ),
    );
    if (moduleRoutes.length === 0 && httpEntries.length === 0) {
      // Route-free images retain exact host bridges for program code. Collectionless
      // projects also carry auth/storage, and every image the helper bridges; no authored module
      // becomes a server root.
      const bridgeModulePaths = new Set([
        MODULE_DATABASE_SCHEMA_PATH,
        "__karst/capabilities/db.js",
        "__karst/capabilities/auth.js",
        "__karst/capabilities/storage.js",
        ...SERVER_LOADED_KARST_ENTRIES.map(serverInterpreterEnvironmentModulePath),
      ]);
      const bridgeOnlyModules =
        retainedSelection !== undefined &&
        serverModules !== undefined &&
        (Object.keys(retainedSelection.artifact.serverCollectionFacts?.collections ?? {}).length ===
          0 ||
          Object.hasOwn(serverModules, MODULE_DATABASE_SCHEMA_PATH)) &&
        Object.keys(serverModules).length ===
          Object.keys(retainedSelection.artifact.serverModules ?? {}).length &&
        Object.entries(serverModules).every(
          ([path, source]) =>
            bridgeModulePaths.has(path) &&
            source === retainedSelection.artifact.serverModules?.[path],
        );
      if (
        !interpretedPresent &&
        !bridgeOnlyModules &&
        serverModules !== undefined &&
        Object.keys(serverModules).length > 0
      ) {
        throw new ModuleUnavailableError(
          logicalVersion,
          "invalid-layout",
          "server modules have no module routes",
        );
      }
      if (!interpretedPresent && !uiPresent && !programWorker) {
        return Object.freeze({ kind: "workerless", serverExecutionImageId });
      }
    }
    if (moduleRoutes.length > 0 && serverModules === undefined) {
      throw new ModuleUnavailableError(
        logicalVersion,
        "invalid-layout",
        "module routes have no serverModules",
      );
    }
    {
      const routeIds = new Set<string>();
      for (const route of moduleRoutes) {
        if (routeIds.has(route.id)) {
          throw new ModuleUnavailableError(
            logicalVersion,
            "invalid-layout",
            `duplicate module route id: ${route.id}`,
            { module: route.module },
          );
        }
        routeIds.add(route.id);
      }
      const compiledHttpEntries = httpEntries.filter((entry) => entry.executor === "esm");
      if (
        compiledHttpEntries.length > 0 &&
        (serverModules === undefined ||
          compiledHttpEntries.some((entry) => !(entry.module in serverModules)))
      ) {
        throw new ModuleUnavailableError(
          logicalVersion,
          "invalid-layout",
          "HTTP entry module is absent",
        );
      }
      // An interpreted entry is the record entry of its id, declared by its route file's export;
      // an in-place update installs the same roster, so this holds for the running record too.
      if (
        httpEntries.some(
          (entry) =>
            entry.executor === "interpreter" &&
            interpreted?.record.entries.some(
              (row) =>
                row.entryId === entry.entryId &&
                row.modulePath === entry.module &&
                row.exportName === entry.export,
            ) !== true,
        )
      ) {
        throw new ModuleUnavailableError(
          logicalVersion,
          "invalid-layout",
          "interpreted HTTP entry is not an entry of the server record",
        );
      }
      if (serverModules !== undefined) {
        for (const route of moduleRoutes) {
          if (!(route.module in serverModules)) {
            throw new ModuleUnavailableError(
              logicalVersion,
              "invalid-layout",
              `route module is absent: ${route.module}`,
              { module: route.module },
            );
          }
        }
      }
    }

    // The Worker's compiled query roster: each module-scoped native query's public Router wrapper.
    const workerQueries = (): {
      readonly module: string;
      readonly modulePath: string;
      readonly export: string;
      readonly routerKey: string;
    }[] => {
      const operations = selectedArtifact?.nativeSolidDataOperations?.operations;
      if (operations === undefined || operations.queries.length === 0) return [];
      if (serverModules === undefined) {
        throw new ModuleUnavailableError(
          logicalVersion,
          "invalid-layout",
          "native query roster has no serverModules",
        );
      }
      return operations.queries.flatMap((query) => {
        const source = operations.serverReferences.find(
          (reference) =>
            reference.transport === "query" &&
            reference.serverReferenceId === query.sourceServerReferenceId,
        );
        if (source === undefined) {
          throw new ModuleUnavailableError(
            logicalVersion,
            "invalid-layout",
            `native query source is absent: ${query.sourceServerReferenceId}`,
          );
        }
        // The query record names the public Router query wrapper carrying
        // withLiveRefresh metadata. The source reference names only the
        // underlying server function invoked by that wrapper. A component-scoped
        // query is a component local, which no server module exports.
        if (query.declarationOccurrencePath !== undefined) return [];
        const module = serverModuleOutputPathOf(query.modulePath);
        // An interpreted query is a row of the record, installed after ready.
        if (interpretedQueryProducers.has(queryProducerKey(query))) return [];
        if (!Object.hasOwn(serverModules, module)) {
          throw new ModuleUnavailableError(
            logicalVersion,
            "invalid-layout",
            `native query module is absent: ${module}`,
            { module },
          );
        }
        return [
          {
            module,
            modulePath: query.modulePath,
            export: query.exportName,
            routerKey: query.routerKey,
          },
        ];
      });
    };
    return Object.freeze({
      kind: "load",
      retainedSelection,
      serverExecutionImageId,
      interpretedQueryProducers,
      uiPresent,
      moduleRoutes,
      httpEntries,
      currentUserRouteIds,
      workerQueries,
    });
  }

  async #loadVersion(
    imageKey: string,
    serverModules: Readonly<Record<string, string>> | undefined,
    routes: readonly RouteEntry[],
    serverPackages: readonly string[],
    logicalVersion: string,
    interpreted?: InterpretedServerRecord,
    selectedArtifact?: AdmittedSelectedArtifact,
    immediatePredecessorImageKey?: string,
    programWorker = false,
    purpose: ModuleExecutionPurpose = "activate",
    forcedReset?: InterpretedStateReset,
    early?: EarlyServerExecution,
    replaced?: (previous: LoadedVersion) => void,
  ): Promise<
    | ModuleExecutionDisposition
    | InPlaceCandidate
    | ReimportCandidate
    | CommitCandidate
    | AdoptCandidate
  > {
    if (!programWorker) this.#workerless.delete(imageKey);
    const fresh = {
      imageKey,
      serverModules,
      routes,
      serverPackages,
      logicalVersion,
      interpreted,
      selectedArtifact,
    };
    const plan = this.#planLoad(
      imageKey,
      serverModules,
      routes,
      logicalVersion,
      interpreted,
      selectedArtifact,
      programWorker,
    );
    // A crashed generation leaves live host operations behind until they
    // settle. Do not reuse its version/layout identity while those operations
    // still own state from that generation.
    await this.#waitForCleanup(imageKey);
    this.#throwCleanupFailure(imageKey);
    // An early in-place update holds a candidate and bindings in its predecessor's Worker, which
    // would turn this activation's own update or re-import into a reset. One still preparing is
    // awaited; every one this activation does not adopt ends before the decision, with no await
    // between the last check and it.
    // While it runs, no new one registers (#deciding), so the loop ends. A workerless activation
    // decides here too: it replaces the saved image every preview runs over.
    if (purpose === "activate" && immediatePredecessorImageKey !== undefined) {
      this.#deciding++;
      try {
        await this.#settleBeforeDecision(
          () => {
            const current = this.#versions.get(immediatePredecessorImageKey);
            return current === undefined ? [] : [current];
          },
          () => {
            const stale = [...this.#early.keys()].find(
              (handle) =>
                this.#early.get(handle)!.kind === "in-place" &&
                (handle !== early ||
                  this.#earlyInPlace(
                    early,
                    imageKey,
                    interpreted?.recordId,
                    this.#versions.get(immediatePredecessorImageKey),
                    immediatePredecessorImageKey,
                  ) === undefined),
            );
            if (stale === undefined) return undefined;
            return [
              stale,
              stale !== early
                ? "superseded"
                : stale.imageKey !== imageKey
                  ? "image"
                  : stale.predecessorKey !== immediatePredecessorImageKey
                    ? "predecessor"
                    : "path",
            ];
          },
        );
        // An applied provisional generation: an equal activation adopts it at publish, one its
        // instance takes in place updates it; any other disposes it first
        // (`onEnded(key, "activation")`) and then boots its own. Over a saved record each reports
        // the reset its cold save would.
        const generation = this.#provisionalGeneration;
        if (generation !== undefined) {
          const target = {
            imageKey,
            serverExecutionImageId: plan.serverExecutionImageId,
            interpreted,
            selectedArtifact,
            uiPresent: plan.kind === "load" && plan.uiPresent,
            purpose,
          };
          const refused = this.#adoptionRefusal(generation, target);
          // The generation never ran the saved instance's state.
          const saved = this.#versions.get(immediatePredecessorImageKey);
          const stateReset =
            saved?.interpreted === undefined || interpreted === undefined
              ? undefined
              : interpretedStateReset(
                  "execution-image-changed",
                  saved.interpreted.recordId,
                  interpreted.recordId,
                  `server execution ${saved.execution.serverExecutionImageId} -> ${plan.serverExecutionImageId}`,
                );
          if (
            plan.kind === "load" &&
            interpreted !== undefined &&
            (refused === "record" || refused === "execution-image")
          ) {
            const continued = await this.#prepareContinuation(
              generation,
              { ...fresh, interpreted, purpose },
              plan,
              stateReset,
            );
            if (continued !== undefined) return continued;
          }
          if (refused === undefined && plan.kind === "load") {
            return Object.freeze({
              kind: "adopt",
              generation,
              imageKey,
              logicalVersion,
              interpreted: interpreted!,
              selectedArtifact,
              currentUserRouteIds: plan.currentUserRouteIds,
              stateReset,
              settle: beginCommitting(generation),
              fallback: () => this.#bootFresh(fresh, purpose, stateReset),
            });
          }
          workCount(`server-host.preview.commit-refused.${refused ?? "record"}`);
          await this.#disposeGenerationFirst(generation, imageKey);
        }
        // A workerless image decides nothing against its predecessor below: an applied in-place
        // update of the saved image ends first, as an unequal activation's does.
        const current = this.#versions.get(immediatePredecessorImageKey);
        if (plan.kind === "workerless" && current?.provisional !== undefined) {
          workCount("server-host.preview.commit-refused.record");
          await this.#abortProvisionalFirst(current, imageKey);
        }
      } finally {
        this.#deciding--;
      }
    }
    if (plan.kind === "workerless") {
      if (this.#versions.has(imageKey)) await this.disposeVersion(imageKey);
      if (this.#contextMode !== "explicit-browser") {
        this.#workerless.set(imageKey, () =>
          this.#loadVersion(
            imageKey,
            serverModules,
            routes,
            serverPackages,
            logicalVersion,
            undefined,
            selectedArtifact,
            undefined,
            true,
          ),
        );
      }
      return Object.freeze({ kind: "none", serverExecutionImageId: plan.serverExecutionImageId });
    }
    const {
      retainedSelection,
      serverExecutionImageId,
      interpretedQueryProducers,
      uiPresent,
      moduleRoutes,
      httpEntries,
      currentUserRouteIds,
      workerQueries,
    } = plan;
    const predecessor =
      immediatePredecessorImageKey === undefined
        ? undefined
        : this.#versions.get(immediatePredecessorImageKey);
    // An early in-place update of this image is the predecessor's held candidate: the decision
    // ignores it, as it would have been made without it.
    const earlyInPlace = this.#earlyInPlace(
      early,
      imageKey,
      interpreted?.recordId,
      predecessor,
      immediatePredecessorImageKey,
    );
    const decide = () =>
      predecessor === undefined
        ? undefined
        : this.#continuityOf(
            predecessor,
            {
              imageKey,
              serverExecutionImageId,
              interpreted,
              selectedArtifact,
              uiPresent,
              purpose,
            },
            true,
            earlyInPlace === undefined ? undefined : interpreted!.recordId,
          );
    let continuity = decide();
    // An activation equal to the applied provisional update commits it at publish. The decision
    // marks `committing` in its own turn, so an abort waits for the publish or discard; a schema
    // update prepares the save's own schema revision (one re-import slot), and one that cannot
    // prepares nothing and aborts first instead.
    if (continuity?.kind === "commit") {
      const commit = await this.#prepareCommit(predecessor!, immediatePredecessorImageKey!, {
        imageKey,
        logicalVersion,
        serverModules,
        routes,
        serverPackages,
        interpreted: interpreted!,
        selectedArtifact,
        currentUserRouteIds,
        serverExecutionImageId,
        selection: retainedSelection!,
        purpose,
      });
      if (commit !== undefined) return commit;
      continuity = { kind: "abort-first" };
    }
    // An activation aborts any other applied provisional update before it decides and prepares
    // anything (the Worker refuses a prepare while one is applied). An abort that cannot drain
    // retires the generation whole: the image then takes a new generation.
    const abortFirst = continuity?.kind === "abort-first";
    let abortReset: InterpretedStateReset | undefined;
    if (abortFirst) {
      const ended = await this.#abortProvisionalFirst(predecessor!, imageKey);
      if (ended.kind === "fallback" && interpreted !== undefined) {
        abortReset = interpretedStateReset(
          "drain-timeout",
          ended.stateReset.repair.params.previousRecordId,
          interpreted.recordId,
          ended.stateReset.repair.params.detail,
        );
      }
      continuity = decide();
    }
    if (
      earlyInPlace !== undefined &&
      continuity?.kind !== "update" &&
      continuity?.kind !== "schema"
    )
      await early!.discard("path");
    if (continuity?.kind === "reuse") {
      predecessor!.aliases.set(
        imageKey,
        Object.freeze({
          logicalVersion,
          dispositionKind: "reused",
          // A warm reuse during a provisional update is an alias of the saved execution.
          revision: (predecessor!.provisional?.saved.execution ?? predecessor!.execution).revision,
          executionImage: aliasExecutionImage(
            predecessor!.provisional?.saved.execution ?? predecessor!.execution,
            predecessor!.reimportRevision,
          ),
          ...(selectedArtifact === undefined ? {} : { selectedArtifact }),
          currentUserRouteIds,
          ...(interpreted === undefined
            ? {}
            : {
                interpretedRoutes: interpretedRouteAuthorityOf(interpreted),
                interpretedHttp: interpretedHttpAuthorityOf(selectedArtifact),
              }),
        }),
      );
      this.#versions.set(imageKey, predecessor!);
      this.#logicalVersions.set(imageKey, logicalVersion);
      return Object.freeze({
        kind: "reused",
        serverExecutionImageId,
        instanceId: predecessor!.instanceId,
        ...(predecessor!.interpreted === undefined
          ? {}
          : { interpreterInstanceId: predecessor!.interpreted.interpreterInstanceId }),
      });
    }
    let stateReset =
      forcedReset ?? abortReset ?? (continuity?.kind === "reset" ? continuity.reset : undefined);
    if (continuity?.kind === "reimport") {
      // Write and import the reloaded modules into the predecessor's Worker, unregistered. A
      // failure discards them and falls through to a new generation, as the reset would have.
      const revision = await this.#prepareReimport(predecessor!, immediatePredecessorImageKey!, {
        imageKey,
        logicalVersion,
        serverModules: serverModules ?? {},
        selection: retainedSelection!,
        reloaded: continuity.reloaded,
        contractChanged: continuity.contractChanged,
        routes: moduleRoutes,
        httpEntries,
        queries: workerQueries(),
      });
      if (revision !== undefined) {
        return Object.freeze({
          kind: "reimport",
          loaded: predecessor!,
          hostImageKey: immediatePredecessorImageKey!,
          imageKey,
          logicalVersion,
          selectedArtifact,
          currentUserRouteIds,
          interpreted,
          revision,
          reloaded: continuity.reloaded,
          execution: Object.freeze({
            revision,
            releaseImageId: imageKey,
            serverExecutionImageId,
            manifest: retainedSelection!.serverExecutionManifest,
            facts: retainedSelection!.artifact.serverModuleFacts,
            selectedArtifact,
          }),
          fallback: () => this.#bootFresh(fresh, purpose, continuity.reset),
        });
      }
      stateReset = forcedReset ?? continuity.reset;
    }
    if (continuity?.kind === "update" || continuity?.kind === "schema") {
      // Row 2: install the target into the predecessor's Worker and prepare its in-place update.
      // A qualification refusal throws its own code here (row 6); nothing is held. An early
      // preparation of exactly this update is adopted instead. A schema revision then prepares its
      // schema part beside the shape commit; a failure there discards both parts and takes a new
      // generation (KST_SERVER_STATE_RESET `execution-image-changed`).
      if (earlyInPlace !== undefined) {
        this.#early.delete(early!);
        workCount("server-host.early.adopted");
      }
      const parts = await this.#prepareInPlaceOn(
        predecessor!,
        immediatePredecessorImageKey!,
        continuity.kind,
        { ...fresh, interpreted: interpreted!, releaseImageId: imageKey },
        plan,
        earlyInPlace?.bindings,
      );
      if ("bindings" in parts) {
        return Object.freeze({
          kind: "in-place",
          loaded: predecessor!,
          hostImageKey: immediatePredecessorImageKey!,
          imageKey,
          logicalVersion,
          interpreted: interpreted!,
          selectedArtifact,
          currentUserRouteIds,
          ...parts,
          fallback: (reset: InterpretedStateReset) => this.#bootFresh(fresh, purpose, reset),
        });
      }
      // Row 3: an updater refusal starts a new generation before any drain.
      stateReset = parts;
    }

    const spec = Object.freeze({
      imageKey,
      logicalVersion,
      serverModules,
      serverPackages,
      selectedArtifact,
      interpreted,
      stateReset,
      plan,
    });
    let booted =
      (await this.#takeEarly(early, spec, immediatePredecessorImageKey, purpose, programWorker)) ??
      (await this.#bootGeneration(spec, false));
    let loaded: LoadedVersion;
    // A boot an environment apply straddled (its bootstrap, a spare it took or its Worker may hold
    // the previous environment) is abandoned, whatever it answered, and booted again: no
    // generation of an older epoch registers.
    for (;;) {
      loaded = booted.loaded;
      booted.adopt();
      booted.permit();
      try {
        await booted.ready;
        if (loaded.dead !== undefined) throw loaded.dead;
        // The record installs into the new generation before the caller's ServingState flip (H2).
        if (interpreted !== undefined) {
          loaded.interpreted = await this.#installInterpreted(
            loaded,
            imageKey,
            interpreted,
            interpretedQueryProducers,
            interpretedHttpAuthorityOf(selectedArtifact),
          );
        }
        if (loaded.environmentEpoch === this.#environmentEpoch) break;
        await booted.abandon();
      } catch (error) {
        await booted.abandon();
        if (loaded.environmentEpoch === this.#environmentEpoch) throw error;
      }
      workCount("server-host.environment.boot-retried");
      booted = await this.#bootGeneration(spec, false);
    }

    const previous = this.#versions.get(imageKey);
    this.#unregistered.delete(loaded);
    this.#versions.set(imageKey, loaded);
    this.#logicalVersions.set(imageKey, logicalVersion);
    if (previous !== undefined) {
      previous.aliases.delete(imageKey);
      // An environment apply retires the generation it replaced whole, its programs first.
      replaced?.(previous);
      try {
        // A generation an abort retired whole already disposes in the background (tracked).
        if (previous.aliases.size === 0 && previous.finalDisposal === undefined)
          await (previous.finalDisposal = this.#disposeLoaded(imageKey, previous));
      } catch (error) {
        // The ready generation is already the sole callable identity. Rejecting
        // here would report activation failure while continuing to serve it.
        // Preserve the successful swap and surface the retired-generation
        // cleanup fault at the next explicit lifecycle boundary instead.
        this.#recordCleanupFailure(imageKey, error);
      }
    }
    reportStateReset(imageKey, stateReset);
    return Object.freeze({
      kind: "created",
      serverExecutionImageId,
      instanceId: loaded.instanceId,
      ...(loaded.interpreted === undefined
        ? {}
        : { interpreterInstanceId: loaded.interpreted.interpreterInstanceId }),
      ...(stateReset === undefined ? {} : { stateReset }),
    });
  }

  /**
   * What an activation and an environment apply settle before either decides against `saved()`,
   * the generations it may replace: early in-place updates still preparing are awaited; a
   * provisional apply or abort in progress ends; another activation's commit or adoption of an
   * applied preview publishes or discards; a provisional update or generation prepared and not
   * applied is superseded (its apply refuses `predecessor-busy`); and each early preparation
   * `staleEarly()` names is discarded with its reason. Returns in the turn of its last check, with
   * none of these left. The caller holds {@link #deciding}, so no new early in-place update or
   * provisional prepare registers and the loop ends.
   */
  async #settleBeforeDecision(
    saved: () => readonly LoadedVersion[],
    staleEarly: () => readonly [handle: EarlyServerExecution, reason: string] | undefined,
  ): Promise<void> {
    for (;;) {
      if (this.#earlyUpdates.size > 0) {
        await Promise.all(this.#earlyUpdates);
        continue;
      }
      // A provisional apply or abort in progress ends before the decision.
      if (this.#previewTurn !== undefined) {
        await this.#previewTurn;
        continue;
      }
      const current = saved();
      // Another activation's commit of the applied provisional update, or its adoption of the
      // applied provisional generation, publishes or discards first.
      const committing =
        current.find((loaded) => loaded.provisional?.committing !== undefined)?.provisional
          ?.committing ?? this.#provisionalGeneration?.committing;
      if (committing !== undefined) {
        await committing;
        continue;
      }
      // A provisional update prepared and not applied holds the saved generation's candidate: it
      // is superseded, and its apply refuses `predecessor-busy`. So is a provisional generation
      // prepared over a saved image the caller replaces.
      const prepared = current.find((loaded) => loaded.provisionalPrepared !== undefined);
      if (prepared !== undefined) {
        await prepared.provisionalPrepared!.supersede();
        continue;
      }
      if (this.#generationPrepared !== undefined) {
        await this.#generationPrepared.supersede();
        continue;
      }
      const stale = staleEarly();
      if (stale === undefined) return;
      await stale[0].discard(stale[1]);
    }
  }

  /** `image` on a new generation, deciding nothing against a predecessor: a fallback's. */
  async #bootFresh(
    image: {
      readonly imageKey: string;
      readonly serverModules: Readonly<Record<string, string>> | undefined;
      readonly routes: readonly RouteEntry[];
      readonly serverPackages: readonly string[];
      readonly logicalVersion: string;
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
    },
    purpose: ModuleExecutionPurpose,
    reset: InterpretedStateReset | undefined,
    replaced?: (previous: LoadedVersion) => void,
  ): Promise<ModuleExecutionDisposition> {
    const created = await this.#loadVersion(
      image.imageKey,
      image.serverModules,
      image.routes,
      image.serverPackages,
      image.logicalVersion,
      image.interpreted,
      image.selectedArtifact,
      undefined,
      false,
      purpose,
      reset,
      undefined,
      replaced,
    );
    if (
      created.kind === "in-place" ||
      created.kind === "reimport" ||
      created.kind === "commit" ||
      created.kind === "adopt"
    )
      throw new Error("a fallback generation never updates in place");
    return created;
  }

  /**
   * An activation of `imageKey` ends the provisional update `predecessor` runs before it decides
   * (`onEnded(key, "activation")`); an environment apply does the same with `reason`
   * `environment` and the saved image's key. Another activation's commit decided meanwhile
   * publishes or discards first; once it has committed, nothing is left to abort (`aborted`).
   */
  async #abortProvisionalFirst(
    predecessor: LoadedVersion,
    imageKey: string,
    reason: Exclude<ProvisionalEndReason, "worker-lost"> = "activation",
  ): Promise<ProvisionalEnd> {
    this.#deciding++;
    try {
      for (;;) {
        const committing = predecessor.provisional?.committing;
        if (committing !== undefined) {
          await committing;
          continue;
        }
        const ended = await this.#inPreviewTurn(async () =>
          predecessor.provisional?.committing !== undefined
            ? undefined
            : await this.#endProvisional(predecessor, imageKey, reason),
        );
        if (ended !== undefined) return ended;
      }
    } finally {
      this.#deciding--;
    }
  }

  /**
   * An activation of `imageKey` that does not adopt the applied provisional generation `generation`
   * disposes it first, in a preview turn (`onEnded(key, "activation")`), and waits for the disposal.
   * An environment apply does the same with `reason` `environment` and the saved image's key.
   */
  async #disposeGenerationFirst(
    generation: ProvisionalGeneration,
    imageKey: string,
    reason: Exclude<ProvisionalEndReason, "worker-lost"> = "activation",
  ): Promise<void> {
    // Boxed: an async callback returning the disposal would await it inside the turn.
    const ended = await this.#inPreviewTurn(async () =>
      this.#provisionalGeneration === generation
        ? { disposal: this.#endProvisionalGeneration(generation, imageKey, reason) }
        : undefined,
    );
    await ended?.disposal;
  }

  /**
   * Why an activation of `target` cannot adopt the applied provisional generation `generation`, or
   * undefined when it adopts it (`docs/specs/execution.md`, Provisional generation): the in-place
   * commit's rule ({@link #commitRefusal}) over a generation booted from the candidate: the same
   * interpreted record and server execution image (`sei1`), an image no generation serves yet, and
   * a UI that fits.
   */
  #adoptionRefusal(
    generation: ProvisionalGeneration,
    target: {
      readonly imageKey: string;
      readonly serverExecutionImageId: string;
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly uiPresent: boolean;
    },
  ): string | undefined {
    const { loaded } = generation;
    if (target.interpreted?.recordId !== generation.serverRecord.recordId) return "record";
    if (target.serverExecutionImageId !== generation.serverExecutionImageId)
      return "execution-image";
    if (this.#versions.has(target.imageKey)) return "image-served";
    if (
      target.uiPresent &&
      !(loaded.uiRuntime && loaded.uiInstallCount < this.#uiInstallsPerGeneration)
    )
      return "ui-full";
    return undefined;
  }

  /**
   * Prepare `target` as an in-place update of `loaded`'s instance (with `early`, the early
   * preparation's reserved and prepared update), with the target's schema revision for `kind`
   * `schema` ({@link #prepareSchemaRevision}); nothing runs. Answers the reservation and revision
   * {@link #publishInPlace} applies, or, with both parts discarded, the reset of the refusal.
   */
  async #prepareInPlaceOn(
    loaded: LoadedVersion,
    hostImageKey: string,
    kind: "update" | "schema",
    target: {
      readonly releaseImageId: string;
      readonly logicalVersion: string;
      readonly serverModules: Readonly<Record<string, string>> | undefined;
      readonly interpreted: InterpretedServerRecord;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
    },
    plan: Extract<LoadPlan, { readonly kind: "load" }>,
    early?: BindingReservation,
  ): Promise<Pick<InPlaceCandidate, "bindings" | "schema"> | InterpretedStateReset> {
    const { interpreted } = target;
    const reset = (reason: InterpretedStateResetReason, detail: string) =>
      interpretedStateReset(reason, loaded.interpreted!.recordId, interpreted.recordId, detail);
    const bindings = early ?? this.#reserveBindings(loaded, interpreted);
    try {
      if (early === undefined) {
        const prepared = await this.#prepareInterpretedUpdate(loaded, hostImageKey, interpreted);
        if (!prepared.inPlace) {
          bindings.release();
          return reset(prepared.reason as InterpretedStateResetReason, prepared.detail);
        }
      }
      if (kind === "update") return { bindings };
      const selection = plan.retainedSelection!;
      const revision = await this.#prepareSchemaRevision(loaded, hostImageKey, {
        imageKey: target.releaseImageId,
        logicalVersion: target.logicalVersion,
        serverModules: target.serverModules ?? {},
        selection,
      });
      if (typeof revision !== "number") {
        bindings.release();
        await this.#discardInPlace(loaded, hostImageKey, interpreted.recordId);
        return reset(
          "execution-image-changed",
          `server execution ${loaded.execution.serverExecutionImageId} -> ${plan.serverExecutionImageId}; schema revision ${revision}`,
        );
      }
      const execution = Object.freeze({
        revision,
        releaseImageId: target.releaseImageId,
        serverExecutionImageId: plan.serverExecutionImageId,
        manifest: selection.serverExecutionManifest,
        facts: selection.artifact.serverModuleFacts,
        selectedArtifact: target.selectedArtifact,
      });
      return { bindings, schema: Object.freeze({ revision, execution }) };
    } catch (error) {
      bindings.release();
      throw error;
    }
  }

  /**
   * An activation of `target` over the applied provisional generation `generation` that does not
   * adopt it as it runs (`docs/specs/execution.md`, Provisional generation): when `#continuityOf`
   * against the generation's instance is `update` or `schema`, the ordinary in-place candidate on
   * it. Its publish drains the key's calls, applies, aliases the image (`updated`, reporting
   * `stateReset`) and ends the key in the apply's turn (`onEnded(key, "activation")`; its calls
   * refuse KST_SERVER_OPERATION_IDENTITY_REFUSED); each fallback disposes the generation and boots. Marks `committing` until
   * the publish or discard. Undefined, with nothing held, for any other decision, a refusal or a
   * prepare that threw: the activation then disposes the generation and boots.
   */
  async #prepareContinuation(
    generation: ProvisionalGeneration,
    target: {
      readonly imageKey: string;
      readonly logicalVersion: string;
      readonly serverModules: Readonly<Record<string, string>> | undefined;
      readonly routes: readonly RouteEntry[];
      readonly serverPackages: readonly string[];
      readonly interpreted: InterpretedServerRecord;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
      readonly purpose: ModuleExecutionPurpose;
    },
    plan: Extract<LoadPlan, { readonly kind: "load" }>,
    stateReset: InterpretedStateReset | undefined,
  ): Promise<InPlaceCandidate | undefined> {
    const { loaded, imageKey: key } = generation;
    const { imageKey, interpreted } = target;
    const continuity = this.#continuityOf(loaded, {
      imageKey,
      serverExecutionImageId: plan.serverExecutionImageId,
      interpreted,
      selectedArtifact: target.selectedArtifact,
      uiPresent: plan.uiPresent,
      purpose: target.purpose,
    });
    if (continuity?.kind !== "update" && continuity?.kind !== "schema") return undefined;
    const settle = beginCommitting(generation);
    // A prepare that throws (a Worker fault, its deadline) leaves the save to boot, as a cold one.
    const prepared = await this.#prepareInPlaceOn(
      loaded,
      key,
      continuity.kind,
      { ...target, releaseImageId: imageKey },
      plan,
    ).catch(() => {
      workCount("server-host.preview.commit.prepare-threw");
      return undefined;
    });
    if (prepared === undefined || !("bindings" in prepared)) {
      settle();
      return undefined;
    }
    return Object.freeze({
      kind: "in-place",
      loaded,
      hostImageKey: key,
      imageKey,
      logicalVersion: target.logicalVersion,
      interpreted,
      selectedArtifact: target.selectedArtifact,
      currentUserRouteIds: plan.currentUserRouteIds,
      ...prepared,
      stateReset,
      settle,
      applied: (): void => {
        if (this.#provisionalGeneration === generation) this.#provisionalGeneration = undefined;
        generation.ending = true;
        markProvisional(loaded, key, "aborted");
        workCount("server-host.preview.committed");
        workCount("server-host.preview.generation.updated");
        notifyEnded(generation, "activation", imageKey);
      },
      fallback: async (): Promise<ModuleExecutionDisposition> => {
        workCount("server-host.preview.commit.fallback");
        await this.#disposeGenerationFirst(generation, imageKey);
        return await this.#bootFresh(target, target.purpose, stateReset);
      },
    });
  }

  /**
   * Publish a decided adoption in a preview turn: the generation becomes the image's own (`reused`,
   * an alias under the image's key, so it enters `latest()`), with nothing booted or re-evaluated
   * and its module state as the preview left it; over a saved record it reports that record's
   * reset (`stateReset`, KST_SERVER_STATE_RESET). The provisional key stops being applied with no
   * `onEnded`; its calls run on until the host disposes the key at its last pin. A generation that
   * stopped serving or ended meanwhile is disposed first, and the image takes a new generation.
   */
  async #publishAdoption(candidate: AdoptCandidate): Promise<ModuleExecutionDisposition> {
    const { generation, imageKey, interpreted, selectedArtifact } = candidate;
    const { loaded } = generation;
    let ended: Promise<void> | undefined;
    try {
      const adopted = await this.#inPreviewTurn(
        async (): Promise<ModuleExecutionDisposition | undefined> => {
          const applied = this.#provisionalGeneration === generation;
          if (
            !applied ||
            loaded.dead !== undefined ||
            loaded.draining ||
            loaded.control === undefined
          ) {
            if (applied) ended = this.#endProvisionalGeneration(generation, imageKey);
            return undefined;
          }
          this.#provisionalGeneration = undefined;
          loaded.aliases.set(
            imageKey,
            Object.freeze({
              logicalVersion: candidate.logicalVersion,
              dispositionKind: "reused",
              revision: loaded.execution.revision,
              executionImage: aliasExecutionImage(loaded.execution, loaded.reimportRevision),
              ...(selectedArtifact === undefined ? {} : { selectedArtifact }),
              currentUserRouteIds: candidate.currentUserRouteIds,
              interpretedRoutes: interpretedRouteAuthorityOf(interpreted),
              interpretedHttp: interpretedHttpAuthorityOf(selectedArtifact),
            }),
          );
          this.#versions.set(imageKey, loaded);
          this.#logicalVersions.set(imageKey, candidate.logicalVersion);
          workCount("server-host.preview.committed");
          workCount("server-host.preview.generation.adopted");
          workMark("server-host.preview.commit", {
            imageId: imageKey,
            provisionalImageId: generation.imageKey,
            instanceId: loaded.instanceId,
            recordId: interpreted.recordId,
            revision: loaded.execution.revision,
          });
          notifyCommitted(generation, imageKey);
          const { stateReset } = candidate;
          reportStateReset(imageKey, stateReset);
          return Object.freeze({
            kind: "reused",
            serverExecutionImageId: loaded.execution.serverExecutionImageId,
            instanceId: loaded.instanceId,
            ...(loaded.interpreted === undefined
              ? {}
              : { interpreterInstanceId: loaded.interpreted.interpreterInstanceId }),
            ...(stateReset === undefined ? {} : { stateReset }),
          });
        },
      );
      if (adopted !== undefined) return adopted;
    } finally {
      candidate.settle();
    }
    workCount("server-host.preview.commit.fallback");
    await ended;
    return await candidate.fallback();
  }

  /**
   * Write a new generation's files and start its Worker (W1). The Worker loads Karst's own
   * bootstrap and runtime, then waits for `permit()` before its first import of a module the image
   * supplies (W2). `held`: an early preparation that no image owns yet; until `adopt()` a crash
   * only removes it, and nothing waits on or records its cleanup.
   */
  async #bootGeneration(
    spec: {
      readonly imageKey: string;
      /**
       * The release image the Worker loads, whose served descriptor it verifies: `imageKey` unless
       * that is a provisional key, which alone sets it.
       */
      readonly releaseImageId?: string;
      readonly logicalVersion: string;
      readonly serverModules: Readonly<Record<string, string>> | undefined;
      readonly serverPackages: readonly string[];
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly stateReset: InterpretedStateReset | undefined;
      readonly plan: Extract<LoadPlan, { readonly kind: "load" }>;
    },
    held: boolean,
  ): Promise<BootedGeneration> {
    const { imageKey, logicalVersion, serverModules, serverPackages, selectedArtifact } = spec;
    const { interpreted, stateReset } = spec;
    const releaseImageId = spec.releaseImageId ?? imageKey;
    const {
      retainedSelection,
      serverExecutionImageId,
      uiPresent,
      moduleRoutes,
      httpEntries,
      currentUserRouteIds,
      workerQueries,
    } = spec.plan;
    if (!held) this.#generationsUsed++;
    // Stamped before the spare is taken and before the bootstrap reads the environment: an
    // environment apply after this turn leaves the generation on an older epoch.
    const environmentEpoch = this.#environmentEpoch;
    // A spare is taken before the first await, so no other boot takes it too. Its directory is this
    // generation's module root, with `package.json`, the `worker` group and the `nf` group already in
    // place.
    const spare = this.#takeSpare();
    const spared = spare === undefined ? undefined : await spare.started;
    let moduleRoot: string;
    if (spared !== undefined) {
      moduleRoot = spared.moduleRoot;
    } else {
      // A provisional generation's directory is no image's: it lies beside the spare's, which
      // serve any image, so its disposal leaves no directory behind.
      const executorRoot =
        spec.releaseImageId === undefined
          ? join(this.#artifactRoot, this.#tenantId, imageKey, "module-executor")
          : join(this.#artifactRoot, this.#tenantId, "module-executor-spare");
      await mkdir(executorRoot, { recursive: true });
      moduleRoot = await mkdtemp(join(executorRoot, "generation-"));
    }
    // The spare's Worker until a generation's handlers own it.
    let spareWorker = spared?.worker;
    let loaded: LoadedVersion | undefined;
    let adoptedByImage = !held;
    let permitted = !held;
    try {
      const effectiveServerPackages = serverPackages;
      // Both boots place `package.json` and the `worker` group before any candidate file, so a
      // candidate path that names one is refused the same way whether a spare existed or not.
      if (spared === undefined) {
        await writeFile(join(moduleRoot, "package.json"), '{"type":"module"}\n', "utf8");
        await this.#provideRuntimeGroup("worker", moduleRoot, logicalVersion);
      }
      const base = await this.#generationBasePaths(moduleRoot);
      {
        for (const [path, source] of Object.entries(serverModules ?? {})) {
          const claimed = (): ModuleUnavailableError =>
            new ModuleUnavailableError(
              logicalVersion,
              "invalid-layout",
              `artifact claims executor-owned module path ${JSON.stringify(path)}`,
              { module: path },
            );
          if (isReservedModulePath(path)) throw claimed();
          const segments = moduleFileSegments(logicalVersion, path);
          const decoded = segments.join("/");
          if (isReservedModulePath(decoded) || base.has(decoded)) throw claimed();
          const destination = join(moduleRoot, ...segments);
          const containment = relative(moduleRoot, destination);
          if (
            containment.startsWith(`..${sep}`) ||
            containment === ".." ||
            isAbsolute(containment)
          ) {
            throw new ModuleUnavailableError(
              logicalVersion,
              "invalid-layout",
              `module escaped version root: ${path}`,
              {
                module: path,
              },
            );
          }
          await mkdir(dirname(destination), { recursive: true });
          await writeFile(destination, source, "utf8");
        }
        // Program server admission verifies the pinned image's served descriptor
        // against its ReleaseImageId, as linked boot does.
        const servedRoutes = retainedSelection?.layout.find((entry) => entry.key === "routes.json");
        if (retainedSelection !== undefined && servedRoutes !== undefined) {
          await mkdir(join(moduleRoot, "__karst"), { recursive: true });
          await writeFile(join(moduleRoot, SERVED_ROUTES_PATH), servedRoutes.bytes);
          await writeFile(join(moduleRoot, SERVED_IMAGE_PATH), retainedSelection.imageRecordBytes);
        }
      }
      await this.#materializePackages(logicalVersion, moduleRoot, effectiveServerPackages);
      if (uiPresent) await this.#provideRuntimeGroup("router", moduleRoot, logicalVersion);

      const runtimeUrl = pathToFileURL(join(moduleRoot, MODULE_RUNTIME_PATH)).href;
      const solidRuntimePath = join(moduleRoot, MODULE_SOLID_RUNTIME_PATH);
      const solidDir = join(moduleRoot, MODULE_SOLID_DIR);
      const solidRuntimeUrl = pathToFileURL(solidRuntimePath).href;
      const bootstrapPath = join(moduleRoot, MODULE_BOOTSTRAP_PATH);
      await mkdir(dirname(bootstrapPath), { recursive: true });
      await writeFile(
        bootstrapPath,
        workerBootstrapSource({
          contextMode: this.#contextMode,
          version: logicalVersion,
          routes: moduleRoutes,
          httpEntries,
          queries: workerQueries(),
          modulePaths: Object.keys(serverModules ?? {}),
          moduleRootUrl: pathToFileURL(`${moduleRoot}${sep}`).href,
          moduleRootPath: moduleRoot,
          runtimeUrl,
          solidRuntimeUrl,
          drizzleUrls: workerDrizzleOrmUrls(moduleRoot),
          solidDirUrl: pathToFileURL(`${solidDir}${sep}`).href,
          routerUrl: uiPresent
            ? pathToFileURL(join(moduleRoot, MODULE_SOLID_ROUTER_PATH)).href
            : "",
          routerServerUrl: uiPresent
            ? pathToFileURL(join(moduleRoot, MODULE_SOLID_ROUTER_SERVER_PATH)).href
            : "",
          routerFsUrl: uiPresent
            ? pathToFileURL(join(moduleRoot, MODULE_SOLID_ROUTER_FS_PATH)).href
            : "",
          lucideRootUrl: this.#lucideRootUrl,
          uiRootUrl: pathToFileURL(`${join(moduleRoot, MODULE_UI_DIR)}${sep}`).href,
          uiRenderUrl: pathToFileURL(join(moduleRoot, MODULE_UI_RENDER_PATH)).href,
          programRuntimeUrl: pathToFileURL(join(moduleRoot, NF_RUNTIME_PATH)).href,
          // The worker inherits this process's environment as it is now: the launch snapshot with
          // every environment apply since (`applyEnvironment`).
          publicEnvironment: publicEnvironmentOf(process.env),
          authEnabled: this.#authEnabled,
          environmentNames: this.#projectEnvironmentNames,
          releaseImageId,
          // The served image's loader ABI: admission admits only the host's own (rule 3) in every
          // context mode; the browser context is the server execution manifest's, checked above.
          loaderEnvironmentAbi: MODULE_EXECUTOR_ENVIRONMENT_ABI,
          serverPackages: effectiveServerPackages,
          // The project's package root is its `node_modules`; the vendor folder sits beside it.
          vendoredUrls: await vendoredUrlModules(
            this.#packageSources.project === undefined
              ? undefined
              : dirname(this.#packageSources.project),
          ),
          // An interpreted-only selected image may carry collection facts without
          // publishing an ESM schema module. Install the ESM collection runtime
          // only from the actual selected module roster it will import.
          ...(retainedSelection?.artifact.serverCollectionFacts === undefined ||
          !Object.hasOwn(
            retainedSelection.artifact.serverModules ?? {},
            MODULE_DATABASE_SCHEMA_PATH,
          )
            ? {}
            : {
                collectionSchema: runtimeCollectionSchema(
                  retainedSelection.artifact.serverCollectionFacts,
                ),
              }),
          databaseEngine: this.#databaseEngine,
          deadlineMs: this.#deadlineMs,
        }),
        "utf8",
      );

      const bootstrapUrl = pathToFileURL(bootstrapPath);
      // A spare that died before this turn is replaced by a fresh Worker on the same files.
      let spareBorn = spareWorker !== undefined && !spare!.dead;
      if (spareWorker !== undefined) {
        spare!.release();
        if (!spareBorn) {
          workCount("server-host.spare.died-taken");
          void spareWorker.terminate().catch(() => undefined);
        }
      }
      const worker = spareBorn ? spareWorker! : this.#workerFactory(bootstrapUrl, {});
      spareWorker = undefined;
      const instanceId = `server-execution-instance:${this.#nextInstanceOrdinal++}`;
      this.#onWorkerCreated?.(instanceId);
      const pending = new Map<number, PendingInvocation>();
      let readyResolve!: () => void;
      let readyReject!: (error: unknown) => void;
      const ready = new Promise<void>((resolveReady, rejectReady) => {
        readyResolve = resolveReady;
        readyReject = rejectReady;
      });
      const execution: WorkerExecution = Object.freeze({
        revision: 0,
        releaseImageId,
        serverExecutionImageId,
        manifest: retainedSelection?.serverExecutionManifest,
        facts: retainedSelection?.artifact.serverModuleFacts,
        selectedArtifact,
      });
      loaded = {
        instanceId,
        environmentEpoch,
        execution,
        reimportRevision: 0,
        aliases: new Map([
          [
            imageKey,
            Object.freeze({
              logicalVersion,
              dispositionKind: "created" as const,
              revision: 0,
              executionImage: aliasExecutionImage(execution, 0),
              ...(stateReset === undefined ? {} : { stateReset }),
              ...(selectedArtifact === undefined ? {} : { selectedArtifact }),
              currentUserRouteIds,
              ...(interpreted === undefined
                ? {}
                : {
                    interpretedRoutes: interpretedRouteAuthorityOf(interpreted),
                    interpretedHttp: interpretedHttpAuthorityOf(selectedArtifact),
                  }),
            }),
          ],
        ]),
        worker,
        moduleRoot,
        logicalVersion,
        currentUserRouteIds,
        interpreted: undefined,
        bindings: new Map(),
        interpretedBindings: undefined,
        interpretedUpdate: undefined,
        interpretedCandidate: undefined,
        reimportCandidate: undefined,
        reimportAttempts: 0,
        revisionIds: 0,
        pending,
        capabilityCalls: new Set(),
        ready,
        control: undefined,
        draining: false,
        dead: undefined,
        finalDisposal: undefined,
        linkedRetire: undefined,
        uiAdapter: undefined,
        uiInstalls: new Map(),
        uiSharedModules: new Map(),
        uiSharedInstall: Promise.resolve(),
        uiRuntime: uiPresent,
        uiPlansSent: new Set(),
        uiInstallAliases: new Map(),
        uiInstallCount: 0,
        uiHold: undefined,
        uiProjectPackage: false,
        // A spare already placed and evaluated the `nf` group.
        linkedRuntime: spared === undefined ? undefined : Promise.resolve(),
        program: new Map(),
        programChanged: undefined,
        programFenced: false,
        provisional: undefined,
        provisionalPrepared: undefined,
      };
      const staged = loaded;
      let activated = false;
      const crashed = (unavailable: ModuleUnavailableError): void => {
        this.#unregistered.delete(staged);
        if (adoptedByImage) this.#retireCrashedVersion(imageKey, staged, unavailable, readyReject);
        else this.#retireHeldGeneration(staged, unavailable, readyReject);
      };
      const handleParentMessage = (message: unknown): void => {
        if (typeof message !== "object" || message === null || !("type" in message)) return;
        const packet = message as ParentMessage;
        if (packet.type === "ready") {
          activated = true;
          readyResolve();
          return;
        }
        if (packet.type === "activation-failed") {
          const error = errorFromWire(packet.error);
          staged.dead = error;
          readyReject(error);
          return;
        }
        if (packet.type === "linked-retired") {
          staged.linkedRetire?.();
          staged.linkedRetire = undefined;
          return;
        }
        if (packet.type === "program-activation-start") {
          this.#startProgramActivation(staged, packet);
          return;
        }
        if (packet.type === "linked-callback-fault") {
          this.#onLinkedFault(
            Object.freeze({
              instanceId: packet.instanceId,
              requestId: packet.requestId,
              error: errorFromWire(packet.error),
            }),
          );
          return;
        }
        if (packet.type === "floating-rejection") {
          this.#onFloatingRejection(
            Object.freeze({
              kind: packet.kind,
              requestId: packet.requestId,
              error: errorFromWire(packet.error),
            }),
          );
          return;
        }
        if (packet.type === "program-activation-fault") {
          this.#faultProgramActivation(staged, packet);
          return;
        }
        if (packet.type === "capability-call") {
          void this.#handleCapabilityCall(imageKey, staged, packet);
          return;
        }
        if (packet.type === "ui-read") {
          void this.#handleUiRead(staged, packet);
          return;
        }
        if (packet.type === "ui-render-chunk") {
          this.#handleUiChunk(staged, packet);
          return;
        }
        if (packet.type === "ui-frame-record") {
          void this.#handleUiFrameRecord(staged, packet);
          return;
        }
        if (packet.type === "http-chunk" || packet.type === "http-end") {
          this.#handleHttpBodyPacket(staged, packet);
          return;
        }
        const invocation = pending.get(packet.requestId);
        if (invocation === undefined) return;
        if (invocation.settling) return;
        invocation.settling = true;
        clearInvocationWatchdog(invocation);
        if (packet.type === "http-head") {
          this.#handleHttpHead(staged, packet, invocation);
          return;
        }
        void (async () => {
          await Promise.allSettled([...invocation.capabilityCalls]);
          pending.delete(packet.requestId);
          if (packet.type === "result" && packet.response !== undefined) {
            if (invocation.onResponse === undefined) {
              invocation.reject(responseOutsideActionError(packet.linkedMeters));
              return;
            }
            const { revalidate, redirect } = packet.response;
            invocation.onResponse(
              Object.freeze({
                ...(revalidate === undefined ? {} : { revalidate }),
                ...(redirect === undefined
                  ? {}
                  : {
                      redirect: Object.freeze({
                        status: redirect.status,
                        location: redirect.location,
                      }),
                    }),
              }),
            );
          }
          if (packet.type === "result") {
            invocation.resolve(
              invocation.linked && packet.linkedMeters !== undefined
                ? { value: packet.value, meters: packet.linkedMeters }
                : packet.value,
            );
          } else if (packet.type === "ui-render-done" || packet.type === "ui-frame-done")
            invocation.resolve(packet.outcome);
          else if (packet.type === "stale")
            invocation.reject(staleRefusalOf(invocation, logicalVersion));
          else invocation.reject(errorFromWire(packet.error));
        })();
      };
      // parentPort is intentionally ambient on this trust tier. It carries only
      // the one bootstrap transfer; every trusted packet after that uses the
      // endpoint created before any authored module evaluates. This prevents
      // accidental/public parentPort protocol forgery, but it is not hostile
      // same-realm confinement: authored Node code can inspect active handles
      // and mutate runtime machinery. A confined tier needs a broker boundary.
      const attach = (target: WorkerHandle): void => {
        const unsubscribeMessages = target.subscribe({
          message: (message: unknown) => {
            if (staged.control !== undefined) return;
            if (
              typeof message !== "object" ||
              message === null ||
              !("type" in message) ||
              !("port" in message) ||
              (message as BootstrapMessage).type !== "host-control-port"
            )
              return;
            const adopted = target.adoptControlPort((message as BootstrapMessage).port);
            if (adopted === undefined) return;
            staged.control = adopted;
            adopted.subscribe(handleParentMessage);
            // A Worker of an older environment epoch never imports what the image supplies.
            if (permitted && environmentEpoch === this.#environmentEpoch)
              adopted.postMessage({ type: "import-permit" });
          },
        });
        // A taken spare that ends before this side saw `host-control-port` (the bootstrap's first
        // act) is replaced by a fresh Worker on the same files. On Node its `error` can arrive
        // before a `host-control-port` it already sent, so a deterministic bootstrap fault right
        // after that message also counts `died-taken` and boots one extra Worker. The outcome is
        // still the fresh boot's refusal: the import permit goes only after `staged.control` is
        // set, so the dead Worker evaluated nothing the image supplies, and the replacement runs
        // the same bootstrap into the same fault.
        const replaced = (): boolean => {
          if (!spareBorn || staged.control !== undefined || staged.draining) return false;
          spareBorn = false;
          unsubscribeMessages();
          unsubscribeError();
          unsubscribeExit();
          workCount("server-host.spare.died-taken");
          void target.terminate().catch(() => undefined);
          try {
            staged.worker = this.#workerFactory(bootstrapUrl, {});
          } catch (error) {
            // A fresh boot's factory fault refuses the activation the same way.
            crashed(
              new ModuleUnavailableError(
                logicalVersion,
                "activation-failed",
                error instanceof Error ? error.message : String(error),
              ),
            );
            return true;
          }
          attach(staged.worker);
          return true;
        };
        const unsubscribeError = target.subscribe({
          error: (error) => {
            unsubscribeError();
            if (replaced()) return;
            const unavailable = new ModuleUnavailableError(
              logicalVersion,
              activated ? "worker-crashed" : "activation-failed",
              error.message,
              typeof (error as Error & { specifier?: unknown }).specifier === "string"
                ? { specifier: (error as Error & { specifier: string }).specifier }
                : {},
            );
            crashed(unavailable);
          },
        });
        const unsubscribeExit = target.subscribe({
          exit: (code) => {
            unsubscribeExit();
            if (staged.draining || staged.dead !== undefined) return;
            if (replaced()) return;
            const unavailable = new ModuleUnavailableError(
              logicalVersion,
              activated ? "worker-crashed" : "activation-failed",
              `worker exited with status ${code}`,
            );
            crashed(unavailable);
          },
        });
      };
      attach(worker);
      // A held generation's crash before adoption, or an environment apply's end of this boot
      // before its owner awaits `ready`, has no waiter.
      ready.catch(() => undefined);
      // An environment apply ends a boot no key names yet: `ready` rejects as for a crash, so its
      // owner abandons it (and an activation boots again), and its Worker stops. Resolves at the
      // Worker's exit.
      const supersede = (): Promise<void> => {
        if (staged.dead === undefined && !staged.draining) {
          const unavailable = new ModuleUnavailableError(
            logicalVersion,
            "activation-failed",
            "the project environment changed while the generation booted",
          );
          crashed(unavailable);
          // A generation no image adopted has no crash cleanup: its install in flight ends here.
          if (!adoptedByImage) {
            for (const invocation of staged.pending.values()) {
              clearInvocationWatchdog(invocation);
              invocation.reject(unavailable);
            }
            staged.pending.clear();
          }
        }
        return staged.worker.terminate().then(
          () => undefined,
          () => undefined,
        );
      };
      // The apply ran while this boot wrote its files: the bootstrap holds the previous
      // environment, so the Worker ends before it takes it.
      if (environmentEpoch !== this.#environmentEpoch) void supersede();
      else {
        this.#unregistered.set(staged, supersede);
        if (spareBorn) worker.postMessage({ type: "spare-take", bootstrapUrl: bootstrapUrl.href });
      }

      return Object.freeze({
        loaded: staged,
        ready,
        permit: (): void => {
          if (permitted) return;
          permitted = true;
          if (environmentEpoch === this.#environmentEpoch)
            staged.control?.postMessage({ type: "import-permit" });
        },
        adopt: (): void => {
          adoptedByImage = true;
        },
        abandon: async (): Promise<void> => {
          this.#unregistered.delete(staged);
          staged.draining = true;
          staged.control?.close();
          staged.control = undefined;
          await staged.worker.terminate().catch(() => undefined);
          await this.#removeGeneration(moduleRoot);
        },
      });
    } catch (error) {
      if (loaded !== undefined) {
        loaded.draining = true;
        loaded.control?.close();
        loaded.control = undefined;
        await loaded.worker.terminate().catch(() => undefined);
      } else if (spareWorker !== undefined) {
        spare!.release();
        await spareWorker.terminate().catch(() => undefined);
      }
      await this.#removeGeneration(moduleRoot);
      throw error;
    }
  }

  /**
   * An activation or its publication settled. A host whose image runs on the interpreter updates
   * in place and needs a new Worker only for a strict record, a refused update or a reset, so its
   * settle asks for a spare only when it used a new generation against a predecessor; any other
   * settle asks for one.
   */
  #spareSettled(
    interpreted: InterpretedServerRecord | undefined,
    immediatePredecessorImageKey: string | undefined,
    generationsUsedBefore: number,
  ): void {
    if (
      interpreted === undefined ||
      (immediatePredecessorImageKey !== undefined &&
        this.#generationsUsed !== generationsUsedBefore)
    ) {
      this.#wantSpare();
    } else {
      this.#kickSpare();
    }
  }

  #wantSpare(): void {
    if (!this.#spareEnabled || this.#spareClosed) return;
    this.#spareWanted = true;
    this.#kickSpare();
  }

  /**
   * Restart the spare's delay when one is wanted, none exists and nothing that would take it is in
   * flight: an activation, a publication, an early preparation, an early slot or an early in-place
   * prepare. The delay re-checks when it ends; each of those ends with a settle that kicks again.
   */
  #kickSpare(): void {
    if (!this.#spareCanBoot()) return;
    if (this.#spareTimer !== undefined) clearTimeout(this.#spareTimer);
    const timer = setTimeout(() => {
      this.#spareTimer = undefined;
      if (!this.#spareCanBoot()) return;
      this.#spareWanted = false;
      this.#bootSpare();
    }, this.#spareDelayMs);
    (timer as { unref?: () => void }).unref?.();
    this.#spareTimer = timer;
  }

  #spareCanBoot(): boolean {
    return (
      this.#spareWanted &&
      !this.#spareClosed &&
      this.#spare === undefined &&
      this.#spareHolds === 0 &&
      this.#early.size === 0 &&
      this.#earlyUpdates.size === 0
    );
  }

  /**
   * Boot the spare in its own directory under `module-executor-spare/`. A failure to make its
   * files or Worker, or its death before a take, removes it and counts; no replacement boots until
   * the next settle. Nothing aborts a booting spare but disposal.
   */
  #bootSpare(): void {
    const spare: SpareWorker = {
      started: Promise.resolve(undefined),
      ready: false,
      owner: "spare",
      dead: false,
      release: () => {},
    };
    this.#spare = spare;
    workCount("server-host.spare.booted");
    spare.started = (async () => {
      let moduleRoot: string | undefined;
      let worker: WorkerHandle | undefined;
      try {
        const spareRoot = join(this.#artifactRoot, this.#tenantId, "module-executor-spare");
        await mkdir(spareRoot, { recursive: true });
        moduleRoot = await mkdtemp(join(spareRoot, "generation-"));
        await writeFile(join(moduleRoot, "package.json"), '{"type":"module"}\n', "utf8");
        await this.#provideRuntimeGroup("worker", moduleRoot, "spare");
        await this.#provideRuntimeGroup("nf", moduleRoot, "spare");
        await writeFile(join(moduleRoot, SPARE_ENTRY_PATH), SPARE_ENTRY_SOURCE, "utf8");
        worker = this.#workerFactory(pathToFileURL(join(moduleRoot, SPARE_ENTRY_PATH)), {});
        const root = moduleRoot;
        const died = (): void => {
          if (spare.dead) return;
          spare.dead = true;
          // A taken spare's death is its generation's (#bootGeneration); a closed one's disposal's.
          if (spare.owner !== "spare") return;
          if (this.#spare === spare) this.#spare = undefined;
          workCount("server-host.spare.died");
          void this.#removeGeneration(root).catch(() => undefined);
        };
        spare.release = worker.subscribe({
          message: (message: unknown) => {
            if ((message as { readonly type?: unknown } | null)?.type !== "spare-ready") return;
            spare.ready = true;
            workCount("server-host.spare.ready");
          },
          error: died,
          exit: died,
        });
        return Object.freeze({ moduleRoot, worker });
      } catch {
        workCount("server-host.spare.failed");
        if (this.#spare === spare) this.#spare = undefined;
        // Its Worker, when the fault came after the factory.
        await worker?.terminate().catch(() => undefined);
        if (moduleRoot !== undefined)
          await this.#removeGeneration(moduleRoot).catch(() => undefined);
        return undefined;
      }
    })();
  }

  /**
   * The paths every new generation holds before its first candidate file: `package.json`, the
   * `worker` group's files and directories, and on a spare-born one its entry and the `nf` group
   * (both reserved paths, {@link isReservedModulePath}). Listed once, from
   * the first generation at that point; the group's bytes are fixed per executor
   * ({@link MODULE_RUNTIME_GROUPS}), so every later generation holds the same set.
   */
  #generationBasePaths(moduleRoot: string): Promise<ReadonlySet<string>> {
    let base = this.#generationBase;
    if (base === undefined) {
      const listing = readdir(moduleRoot, { recursive: true }).then(
        (paths) => new Set(paths.map((path) => path.replaceAll(sep, "/"))),
      );
      listing.catch(() => {
        if (this.#generationBase === listing) this.#generationBase = undefined;
      });
      this.#generationBase = base = listing;
    }
    return base;
  }

  /** The spare, for the generation booting now; synchronous, so no other boot takes it too. */
  #takeSpare(): SpareWorker | undefined {
    const spare = this.#spare;
    if (spare === undefined) return undefined;
    this.#spare = undefined;
    spare.owner = "taken";
    workCount(spare.ready ? "server-host.spare.taken.ready" : "server-host.spare.taken.booting");
    return spare;
  }

  /** Stop spare boots, then drop the spare. */
  async #closeSpare(): Promise<void> {
    this.#spareClosed = true;
    await this.#dropSpare();
  }

  /**
   * Terminate the spare, booting or ready, and remove its directory. It leaves {@link #spare} in
   * the caller's turn, so no boot after this call takes it; a later settle boots another.
   */
  async #dropSpare(): Promise<void> {
    if (this.#spareTimer !== undefined) clearTimeout(this.#spareTimer);
    this.#spareTimer = undefined;
    const spare = this.#spare;
    if (spare === undefined) return;
    this.#spare = undefined;
    spare.owner = "closed";
    const started = await spare.started;
    if (started === undefined) return;
    await started.worker.terminate().catch(() => undefined);
    spare.release();
    await this.#removeGeneration(started.moduleRoot);
  }

  /** A held generation crashed before any image adopted it: it is removed and never adopted. */
  #retireHeldGeneration(
    loaded: LoadedVersion,
    unavailable: ModuleUnavailableError,
    readyReject: (error: unknown) => void,
  ): void {
    if (loaded.dead !== undefined) return;
    loaded.dead = unavailable;
    readyReject(unavailable);
    loaded.control?.close();
    loaded.control = undefined;
    void this.#removeGeneration(loaded.moduleRoot).catch(() => undefined);
  }

  /**
   * Whether a successor of a different server execution re-imports into `predecessor`'s Worker
   * (`docs/specs/execution.md`, In-place server module re-import). Each refusal counts
   * `server-host.reimport.ineligible.<reason>`, in this order: the browser executor, a warm or
   * policy materialization, a predecessor busy with another update, a changed interpreted record,
   * missing facts, the facts decision (`serverModuleReimportEligibilityV1`), a reloaded module that
   * live interpreted or program code binds (D6), the generation's attempt cap and its UI cap.
   */
  #reimportOf(
    predecessor: LoadedVersion,
    target: {
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
      readonly uiPresent: boolean;
      readonly purpose: ContinuityPurpose;
    },
    uiFits: boolean,
    count = true,
  ):
    | {
        readonly kind: "reimport";
        readonly reloaded: readonly string[];
        readonly contractChanged: readonly string[];
      }
    | undefined {
    // The Worker's current execution, not the predecessor alias's image, which names the image it
    // was admitted under.
    const before = predecessor.execution;
    const after =
      target.selectedArtifact === undefined
        ? undefined
        : selectedArtifactExecutionSlotOf(target.selectedArtifact);
    const refuse = (reason: string): undefined => {
      if (count) workCount(`server-host.reimport.ineligible.${reason}`);
      return undefined;
    };
    // The browser image keeps a new generation per server execution (design §6).
    if (this.#contextMode === "explicit-browser") return refuse("browser");
    if (target.purpose !== "activate") return refuse("warmed");
    if (
      predecessor.control === undefined ||
      predecessor.interpretedCandidate !== undefined ||
      predecessor.interpretedUpdate !== undefined ||
      predecessor.reimportCandidate !== undefined
    )
      return refuse("predecessor-busy");
    if ((predecessor.interpreted?.recordId ?? null) !== (target.interpreted?.recordId ?? null))
      return refuse("interpreted-changed");
    if (
      before.manifest === undefined ||
      before.selectedArtifact === undefined ||
      after === undefined ||
      target.selectedArtifact === undefined
    )
      return refuse("facts-missing");
    const decision = serverModuleReimportEligibilityV1(
      before.manifest,
      after.serverExecutionManifest,
      before.facts,
      after.artifact.serverModuleFacts,
    );
    if (decision.kind !== "eligible") return refuse(decision.reason);
    if (decision.reloaded.some((path) => predecessor.bindings.has(path)))
      return refuse("live-binding");
    if (predecessor.reimportAttempts >= this.#serverReimportsPerGeneration)
      return refuse("generation-full");
    if (!uiFits) return refuse("ui-full");
    // Every live alias's calls are admitted against its own image, and a reused alias shares the
    // execution while its contracts may differ: an entry changes when any alias's contract does.
    const sources = new Set([before.selectedArtifact]);
    for (const alias of predecessor.aliases.values()) {
      if (alias.selectedArtifact === undefined) return refuse("facts-missing");
      sources.add(alias.selectedArtifact);
    }
    const targetDigests = contractDigestsOf(target.selectedArtifact);
    const contractChanged = new Set<string>();
    for (const source of sources) {
      for (const entryId of serverEntryContractChangesV1(contractDigestsOf(source), targetDigests))
        contractChanged.add(entryId);
    }
    if (count) {
      workCount("server-host.reimport.eligible");
      workCount("server-host.reimport.reloaded-modules", decision.reloaded.length);
    }
    return {
      kind: "reimport",
      reloaded: decision.reloaded,
      contractChanged: [...contractChanged],
    };
  }

  /**
   * The generation decision against the live immediate predecessor (the one reuse rule).
   * Reuse: same ESM server execution (`sei1`), same interpreted record, and the generation can
   * host the image's UI. Re-import: a different `sei1` whose server module edit can load into the
   * predecessor's Worker ({@link #reimportOf}); `reset` is the interpreted state reset its fallback
   * to a new generation reports. Update in place: same `sei1`, a different interpreted record, an
   * activation (never a warm or policy materialization), and no strict module. Schema revision: a
   * schema-only change ({@link #schemaRevisionRefusal}), which updates in place and swaps the
   * Worker's collection schema. Any other new generation replacing a running interpreter instance
   * reports why its state starts fresh (KST_SERVER_STATE_RESET). Undefined: a new generation with no interpreted
   * state to carry. While a provisional update is applied, an activation commits it when the target
   * equals it ({@link #commitRefusal}) and otherwise aborts it first (`abort-first`), then decides
   * again; any other decision is made against the saved state its abort restores. Purpose `preview`
   * (a provisional update) decides as an activation from the image and record alone: it never
   * re-imports, ignores live programs (they are suspended), the UI (it installs none) and how busy
   * the generation is (the prepare refuses that), needs no re-import slot, and answers `held` with
   * a fine reason where an activation resets: the execution difference
   * (`serverExecutionDifferenceV1`), `schema-import`, `record-unchanged`, `strict-record`, or
   * `executor` when either side has no interpreted record.
   */
  #continuityOf(
    generation: LoadedVersion,
    target: {
      readonly imageKey: string;
      readonly serverExecutionImageId: string;
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
      readonly uiPresent: boolean;
      readonly purpose: ContinuityPurpose;
    },
    /** False for an early preparation: the activation's own decision counts. */
    count = true,
    /** The record of an early update this activation adopts: its held candidate is not busy. */
    ownCandidate?: string,
  ):
    | { readonly kind: "reuse" }
    | {
        readonly kind: "reimport";
        readonly reloaded: readonly string[];
        readonly contractChanged: readonly string[];
        readonly reset: InterpretedStateReset | undefined;
      }
    | { readonly kind: "update" }
    | { readonly kind: "schema" }
    | { readonly kind: "reset"; readonly reset: InterpretedStateReset }
    | { readonly kind: "commit" }
    | { readonly kind: "abort-first" }
    | { readonly kind: "held"; readonly reason: string; readonly detail: string }
    | undefined {
    const preview = target.purpose === "preview";
    const provisional = generation.provisional;
    if (provisional !== undefined && target.purpose === "activate") {
      const refused = this.#commitRefusal(generation, provisional, target);
      if (refused === undefined) return { kind: "commit" };
      if (count) workCount(`server-host.preview.commit-refused.${refused}`);
      return { kind: "abort-first" };
    }
    const predecessor: LoadedVersion =
      provisional === undefined
        ? generation
        : {
            ...generation,
            interpreted: provisional.saved.interpreted,
            execution: provisional.saved.execution,
            provisional: undefined,
          };
    const sameExecution =
      predecessor.execution.serverExecutionImageId === target.serverExecutionImageId;
    if (
      !preview &&
      (predecessor.dead !== undefined ||
        predecessor.draining ||
        predecessor.aliases.has(target.imageKey))
    ) {
      if (!sameExecution && count) workCount("server-host.reimport.ineligible.predecessor-busy");
      return undefined;
    }
    const running = predecessor.interpreted;
    // A UI-bearing image needs the shared Router runtime, and a generation that has installed
    // many UI plans is recycled instead of growing without bound.
    const uiFits =
      preview ||
      !target.uiPresent ||
      (predecessor.uiRuntime && predecessor.uiInstallCount < this.#uiInstallsPerGeneration);
    // A held re-import computed its stale set over the aliases it saw; a reuse alias added before
    // its answer would escape it.
    if (
      sameExecution &&
      uiFits &&
      predecessor.reimportCandidate === undefined &&
      (running?.recordId ?? null) === (target.interpreted?.recordId ?? null)
    ) {
      return { kind: "reuse" };
    }
    const reset = (reason: InterpretedStateResetReason, detail: string) => ({
      kind: "reset" as const,
      reset: interpretedStateReset(reason, running!.recordId, target.interpreted!.recordId, detail),
    });
    const executionChanged = (refused?: string): ReturnType<typeof reset> =>
      reset(
        "execution-image-changed",
        `server execution ${predecessor.execution.serverExecutionImageId} -> ${target.serverExecutionImageId}${refused === undefined ? "" : `; no schema revision: ${refused}`}`,
      );
    const held = (reason: string, detail: string) => ({ kind: "held" as const, reason, detail });
    if (!sameExecution && !preview) {
      const reimport = this.#reimportOf(predecessor, target, uiFits, count);
      if (reimport !== undefined) {
        return {
          ...reimport,
          reset:
            running === undefined || target.interpreted === undefined
              ? undefined
              : executionChanged().reset,
        };
      }
    }
    if (running === undefined || target.interpreted === undefined)
      return preview
        ? held("executor", "the saved image or the candidate runs no interpreted record")
        : undefined;
    if (!sameExecution) {
      const refused = this.#schemaRevisionRefusal(predecessor, target, uiFits, count, ownCandidate);
      if (refused === undefined) return { kind: "schema" };
      return preview
        ? held(
            refused,
            `server execution ${predecessor.execution.serverExecutionImageId} -> ${target.serverExecutionImageId}`,
          )
        : executionChanged(refused);
    }
    if (!uiFits)
      return reset("generation-recycled", "the image's UI cannot share the predecessor Worker");
    if (target.purpose === "warm")
      return reset("warmed-generation", "a warmed image never updates the running instance");
    if (running.strict || interpretedRecordHasStrictModule(target.interpreted)) {
      const detail = "a strict module has no in-place updater";
      return preview ? held("strict-record", detail) : reset("strict-record", detail);
    }
    if (preview) return { kind: "update" };
    if (
      predecessor.control === undefined ||
      (predecessor.interpretedCandidate !== undefined &&
        predecessor.interpretedCandidate !== ownCandidate) ||
      predecessor.interpretedUpdate !== undefined ||
      predecessor.reimportCandidate !== undefined
    ) {
      return reset(
        "alias-rebind-failed",
        "the predecessor Worker cannot take an in-place update now",
      );
    }
    return { kind: "update" };
  }

  /**
   * Why an activation of `target` cannot commit the provisional update `generation` runs, or
   * undefined when it commits (`docs/specs/execution.md`, In-place interpreted server update):
   * the same interpreted record and the same server execution image (`sei1`, which covers the
   * schema module and the collection generation), an image the generation does not already serve,
   * a UI that fits, and for a schema update a re-import slot for the save's own schema revision.
   */
  #commitRefusal(
    generation: LoadedVersion,
    provisional: ProvisionalState,
    target: {
      readonly imageKey: string;
      readonly serverExecutionImageId: string;
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly uiPresent: boolean;
    },
  ): string | undefined {
    if (target.interpreted?.recordId !== provisional.serverRecord.recordId) return "record";
    if (target.serverExecutionImageId !== provisional.serverExecutionImageId)
      return "execution-image";
    if (generation.aliases.has(target.imageKey)) return "image-served";
    if (
      target.uiPresent &&
      !(generation.uiRuntime && generation.uiInstallCount < this.#uiInstallsPerGeneration)
    )
      return "ui-full";
    if (
      provisional.schemaRevision !== undefined &&
      generation.reimportAttempts >= this.#serverReimportsPerGeneration
    )
      return "generation-full";
    return undefined;
  }

  /**
   * Why a successor of a different server execution cannot take a schema revision in `predecessor`'s
   * Worker, or undefined when it can (`docs/specs/execution.md`, In-place server module
   * re-import). Each refusal counts `server-host.schema-update.ineligible.<reason>`: the reasons of
   * `serverSchemaRevisionEligibilityV1`, then those of an in-place update (a warm or policy
   * materialization, a UI that does not fit, a strict module, a busy predecessor).
   */
  #schemaRevisionRefusal(
    predecessor: LoadedVersion,
    target: {
      readonly interpreted: InterpretedServerRecord | undefined;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
      readonly purpose: ContinuityPurpose;
    },
    uiFits: boolean,
    count: boolean,
    ownCandidate: string | undefined,
  ): string | undefined {
    const refuse = (reason: string): string => {
      if (count) workCount(`server-host.schema-update.ineligible.${reason}`);
      return reason;
    };
    const running = predecessor.interpreted!;
    const interpreted = target.interpreted!;
    const before = predecessor.execution.manifest;
    const after =
      target.selectedArtifact === undefined
        ? undefined
        : selectedArtifactExecutionSlotOf(target.selectedArtifact)?.serverExecutionManifest;
    if (before === undefined || after === undefined) return refuse("image-changed");
    const importsSchema = (record: InterpretedServerRecord["record"]): boolean =>
      record.hostBindings.some((row) => row.specifier === "karst/db/schema");
    const decision = serverSchemaRevisionEligibilityV1({
      before,
      after,
      schemaImports: importsSchema(running.record) || importsSchema(interpreted.record),
      recordChanged: running.recordId !== interpreted.recordId,
      // A provisional schema suspends programs and takes no re-import slot.
      programLive: target.purpose !== "preview" && this.#programPinned(predecessor),
      revisionRoom:
        target.purpose === "preview" ||
        predecessor.reimportAttempts < this.#serverReimportsPerGeneration,
    });
    if (decision.kind === "ineligible") return refuse(decision.reason);
    if (target.purpose === "warm") return refuse("warmed");
    if (!uiFits) return refuse("ui-full");
    if (running.strict || interpretedRecordHasStrictModule(interpreted))
      return refuse("strict-record");
    if (target.purpose === "preview") return undefined;
    if (
      predecessor.control === undefined ||
      (predecessor.interpretedCandidate !== undefined &&
        predecessor.interpretedCandidate !== ownCandidate) ||
      predecessor.interpretedUpdate !== undefined ||
      predecessor.reimportCandidate !== undefined
    )
      return refuse("predecessor-busy");
    return undefined;
  }

  /** A program activation is live on `loaded`'s Worker, or its activation is in flight. */
  #programPinned(loaded: LoadedVersion): boolean {
    return (
      loaded.program.size > 0 ||
      [...loaded.pending.values()].some(
        (pending) =>
          pending.program?.kind === "activate" &&
          !pending.program.activationId.startsWith("interpreted:"),
      )
    );
  }

  /**
   * Install `interpreted` into `loaded`'s Worker as an in-place update of its interpreter instance
   * (`mode: "update"`): the units the running record lacks cross, the Worker decodes,
   * qualifies against its actual values and prepares the update. Nothing runs. The answer is
   * whether the update can apply in place (else the updater's refusal reason).
   */
  async #prepareInterpretedUpdate(
    loaded: LoadedVersion,
    hostImageKey: string,
    interpreted: InterpretedServerRecord,
  ): Promise<ApplicationUpdatePreparation> {
    const held = new Set(loaded.interpreted!.record.units.map((row) => row.unitId));
    const units = interpreted.record.units.map((row, index) =>
      held.has(row.unitId) ? null : interpreted.units[index],
    );
    workCount(
      "server-host.interpreted-install.posted-units",
      units.filter((unit) => unit !== null).length,
    );
    const deadlineMs = interpreted.record.profile.relaxed.activationResources.deadlineMs;
    const flags = new Int32Array(new SharedArrayBuffer(8));
    loaded.interpretedCandidate = interpreted.recordId;
    let answer: unknown;
    try {
      answer = await this.#programRequest(
        loaded,
        hostImageKey,
        {
          type: "interpreted-install",
          mode: "update",
          recordId: interpreted.recordId,
          record: interpreted.record,
          units,
          flags: flags.buffer,
        },
        {
          kind: "activate",
          activationId: `interpreted:${interpreted.recordId}`,
          deadlineMs,
          flags,
          started: false,
        },
      );
    } catch (error) {
      loaded.interpretedCandidate = undefined;
      if (Atomics.load(flags, 0) !== 0) {
        throw Object.assign(
          new ModuleUnavailableError(
            loaded.logicalVersion,
            "activation-failed",
            `interpreted activation exceeded deadlineMs=${deadlineMs}`,
          ),
          { cause: error },
        );
      }
      throw error;
    }
    const value = answer as Partial<{
      inPlace: unknown;
      reason: unknown;
      detail: unknown;
      routeIds: unknown;
    }> | null;
    const valid =
      typeof value === "object" &&
      value !== null &&
      (value.inPlace === true
        ? Array.isArray(value.routeIds)
        : value.inPlace === false &&
          typeof value.reason === "string" &&
          typeof value.detail === "string");
    if (!valid || value.inPlace !== true) loaded.interpretedCandidate = undefined;
    if (!valid) {
      throw new ModuleUnavailableError(
        loaded.logicalVersion,
        "activation-failed",
        "interpreted Worker update preparation answer is malformed",
      );
    }
    return value as ApplicationUpdatePreparation;
  }

  /** Drop the Worker's prepared update; the running instance is untouched. */
  async #discardInPlace(
    loaded: LoadedVersion,
    hostImageKey: string,
    recordId: string,
  ): Promise<void> {
    if (loaded.interpretedCandidate !== recordId) return;
    loaded.interpretedCandidate = undefined;
    if (loaded.dead !== undefined || loaded.control === undefined) return;
    await this.#programRequest(
      loaded,
      hostImageKey,
      { type: "interpreted-discard", recordId },
      {
        kind: "retire",
        activationId: `interpreted:${recordId}`,
        started: false,
      },
    ).catch(() => undefined);
  }

  /**
   * Publish a prepared in-place update: hold new interpreted calls of the generation,
   * drain the running ones within the target's activation deadline, apply, and alias the image to
   * the generation. A drain timeout or a generation that stopped serving builds a new generation
   * for the image instead (KST_SERVER_STATE_RESET, rows 4–5); an apply that threw or overran reverts in the Worker
   * and fails the publication (KST_SERVER_MODULE_INIT_FAILED, row 7), leaving the predecessor serving with its state.
   * A schema revision rides on the same apply message and swaps after the commit; a program
   * activation that went live since preparation, or a swap that throws, takes a new generation.
   */
  async #publishInPlace(candidate: InPlaceCandidate): Promise<ModuleExecutionDisposition> {
    const { loaded, interpreted: serverRecord, imageKey, schema } = candidate;
    const running = loaded.interpreted!;
    const reset = (reason: InterpretedStateResetReason, detail: string): InterpretedStateReset =>
      interpretedStateReset(reason, running.recordId, serverRecord.recordId, detail);
    // Every fallback, and a failed apply, discards both parts: the schema stays unswapped.
    const discardSchema = async (): Promise<void> => {
      if (schema !== undefined)
        await this.#discardReimportRevision(loaded, candidate.hostImageKey, schema.revision);
    };
    const fallBack = async (
      stateReset: InterpretedStateReset,
    ): Promise<ModuleExecutionDisposition> => {
      workCount("server-host.interpreted-update.fallback");
      await this.#discardInPlace(loaded, candidate.hostImageKey, serverRecord.recordId);
      await discardSchema();
      return await candidate.fallback(stateReset);
    };
    if (
      loaded.dead !== undefined ||
      loaded.draining ||
      loaded.control === undefined ||
      loaded.interpretedCandidate !== serverRecord.recordId ||
      (schema !== undefined && loaded.reimportCandidate !== schema.revision)
    ) {
      return await fallBack(
        reset(
          "alias-rebind-failed",
          "the predecessor generation stopped serving before the update applied",
        ),
      );
    }
    workCount("server-host.interpreted-update");
    const deadlineMs = serverRecord.record.profile.relaxed.activationResources.deadlineMs;
    const hold = await this.#holdAndDrain(
      loaded,
      deadlineMs,
      "server-host.interpreted-update",
      () => this.#applicationCalls(loaded),
    );
    if (hold.refused !== undefined) {
      // Held calls proceed on the predecessor, which stays current until the flip.
      hold.release();
      workCount("server-host.interpreted-update.drain-timeout");
      return await fallBack(reset("drain-timeout", hold.detail!));
    }
    const releaseHold = hold.release;
    try {
      if (loaded.dead !== undefined || loaded.draining || loaded.control === undefined) {
        releaseHold();
        return await fallBack(
          reset(
            "alias-rebind-failed",
            "the predecessor generation stopped serving during the drain",
          ),
        );
      }
      // A program activation that went live during the shape commit binds the schema the Worker
      // runs: the schema revision gives way to a new generation. Checked in the turn that posts the
      // apply, so none goes live in between.
      if (schema !== undefined && this.#programPinned(loaded)) {
        workCount("server-host.schema-update.fallback.program-live");
        releaseHold();
        return await fallBack(
          reset(
            "execution-image-changed",
            `server execution ${loaded.execution.serverExecutionImageId} -> ${schema.execution.serverExecutionImageId}; a program activation went live before the schema revision applied`,
          ),
        );
      }
      const flags = new Int32Array(new SharedArrayBuffer(8));
      loaded.interpretedCandidate = undefined;
      // A rejection is KST_SERVER_MODULE_INIT_FAILED (the Worker reverted) or a failed generation: the publication fails
      // and the predecessor keeps serving with its state; held calls then run on it. The Worker
      // first lets floating work of the drained calls end, each by its invocation deadline; a
      // handshake that does not arrive by then falls back as a drain timeout, and the late
      // handshake is refused, so the Worker never applies after the fallback.
      const tailWaitMs = running.invocationDeadlineMs + this.#watchdogGraceMs;
      const answer = await this.#programRequest(
        loaded,
        candidate.hostImageKey,
        {
          type: "interpreted-apply",
          recordId: serverRecord.recordId,
          flags: flags.buffer,
          ...(schema === undefined
            ? {}
            : {
                schemaRevision: schema.revision,
                ...(this.#schemaSwapFault?.() === true ? { swapFault: true } : {}),
              }),
        },
        {
          kind: "update",
          activationId: `interpreted:${serverRecord.recordId}`,
          deadlineMs,
          flags,
          started: false,
        },
        { timeoutMs: tailWaitMs },
      );
      if (answer === REQUEST_TIMED_OUT) {
        workCount("server-host.interpreted-update.drain-timeout");
        releaseHold();
        return await fallBack(
          reset(
            "drain-timeout",
            `floating work of the running instance still ran after ${tailWaitMs} ms`,
          ),
        );
      }
      if (
        schema !== undefined &&
        (answer as { schemaSwap?: unknown } | null)?.schemaSwap === "failed"
      ) {
        // The interpreted update committed and the swap threw: the image takes a new generation.
        this.#retireFailedSwap(loaded, candidate.hostImageKey);
        workCount("server-host.schema-update.fallback.apply-failed");
        releaseHold();
        return await candidate.fallback(
          reset(
            "execution-image-changed",
            `server execution ${schema.execution.serverExecutionImageId}: the schema revision's swap failed after the interpreted commit`,
          ),
        );
      }
      const outcome = answer as Partial<ApplicationUpdateOutcome> | null;
      if (
        typeof outcome === "object" &&
        outcome !== null &&
        outcome.committed === false &&
        typeof (outcome as { reason?: unknown }).reason === "string"
      ) {
        const refused = outcome as Extract<ApplicationUpdateOutcome, { committed: false }>;
        releaseHold();
        // A retired instance is a predecessor that stopped serving before apply (row 5).
        const reason =
          refused.reason === "retired"
            ? "alias-rebind-failed"
            : (refused.reason as InterpretedStateResetReason);
        return await fallBack(reset(reason, refused.detail));
      }
      // The Worker may have committed: a malformed answer leaves its instance unknown, so the
      // generation is terminated (its exit retires it as crashed) rather than dispatched against.
      const unknownState = (detail: string): never => {
        void loaded.worker.terminate().catch(() => undefined);
        throw new ModuleUnavailableError(loaded.logicalVersion, "activation-failed", detail);
      };
      if (typeof outcome !== "object" || outcome === null || outcome.committed !== true) {
        unknownState("interpreted Worker update answer is malformed");
      }
      let next: ApplicationInterpretedRecord;
      try {
        next = this.#interpretedRecordOf(
          loaded,
          serverRecord,
          (outcome as { answer?: unknown }).answer,
          false,
          interpretedHttpAuthorityOf(candidate.selectedArtifact),
        );
      } catch {
        return unknownState("interpreted Worker update answer is malformed");
      }
      if (next.interpreterInstanceId !== running.interpreterInstanceId) {
        unknownState("interpreted in-place update answered another interpreter instance");
      }
      // Rebind in the same continuation as the answer: held calls resume on the target, and a held
      // call admitted under an older revision than the schema revision refuses as stale.
      if (schema !== undefined) {
        loaded.execution = schema.execution;
        loaded.reimportCandidate = undefined;
        workCount("server-host.schema-update.applied");
        workMark("server-host.schema-update", {
          imageId: imageKey,
          instanceId: loaded.instanceId,
          revision: schema.revision,
          serverExecutionImageId: schema.execution.serverExecutionImageId,
        });
      }
      loaded.interpreted = next;
      loaded.interpretedBindings?.release();
      loaded.interpretedBindings = candidate.bindings;
      loaded.aliases.set(
        imageKey,
        Object.freeze({
          logicalVersion: candidate.logicalVersion,
          dispositionKind: "updated",
          revision: loaded.execution.revision,
          executionImage: aliasExecutionImage(loaded.execution, loaded.reimportRevision),
          ...(candidate.selectedArtifact === undefined
            ? {}
            : { selectedArtifact: candidate.selectedArtifact }),
          currentUserRouteIds: candidate.currentUserRouteIds,
          interpretedRoutes: next.routeAuthority,
          interpretedHttp: next.httpAuthority,
        }),
      );
      this.#versions.set(imageKey, loaded);
      this.#logicalVersions.set(imageKey, candidate.logicalVersion);
      candidate.applied?.();
      workMark("server-host.interpreted-update", {
        imageId: imageKey,
        previousRecordId: running.recordId,
        nextRecordId: serverRecord.recordId,
      });
      const { stateReset } = candidate;
      reportStateReset(imageKey, stateReset);
      return Object.freeze({
        kind: "updated",
        serverExecutionImageId: loaded.execution.serverExecutionImageId,
        instanceId: loaded.instanceId,
        interpreterInstanceId: next.interpreterInstanceId,
        ...(stateReset === undefined ? {} : { stateReset }),
      });
    } finally {
      releaseHold();
      // A failed apply (KST_SERVER_MODULE_INIT_FAILED) or an unknown answer leaves the schema unswapped.
      if (schema !== undefined && loaded.reimportCandidate === schema.revision)
        await discardSchema();
    }
  }

  /**
   * Prepare a server module re-import into `loaded`'s Worker: write the reloaded modules and the
   * successor's served descriptor to `__karst/reimport/<n>/` (`n` the generation's next revision
   * id; the attempt takes one re-import slot) with exclusive create, then have the Worker import and
   * validate them, registering nothing. Answers the prepared revision, or undefined after counting
   * `server-host.reimport.fallback.<reason>` and discarding: the caller takes a new generation and
   * the predecessor serves unchanged.
   */
  async #prepareReimport(
    loaded: LoadedVersion,
    hostImageKey: string,
    target: {
      readonly imageKey: string;
      readonly logicalVersion: string;
      readonly serverModules: Readonly<Record<string, string>>;
      readonly selection: SelectedArtifactExecutionSlot;
      readonly reloaded: readonly string[];
      readonly contractChanged: readonly string[];
      readonly routes: readonly unknown[];
      readonly httpEntries: readonly unknown[];
      readonly queries: readonly unknown[];
    },
  ): Promise<number | undefined> {
    const start = workStart();
    loaded.reimportAttempts += 1;
    const revision = ++loaded.revisionIds;
    loaded.reimportCandidate = revision;
    const fallBack = async (
      reason: "write-failed" | "prepare-refused" | "prepare-timeout" | "predecessor-retired",
    ): Promise<undefined> => {
      workCount(`server-host.reimport.fallback.${reason}`);
      await this.#discardReimportRevision(loaded, hostImageKey, revision);
      return undefined;
    };
    const directory = join(loaded.moduleRoot, MODULE_REIMPORT_DIR, String(revision));
    try {
      await mkdir(join(loaded.moduleRoot, MODULE_REIMPORT_DIR), { recursive: true });
      // Exclusive: a revision's files are written once and never changed.
      await mkdir(directory);
      for (const path of target.reloaded) {
        const source = target.serverModules[path];
        if (source === undefined) throw new Error(`reloaded module is absent: ${path}`);
        const destination = join(directory, ...moduleFileSegments(target.logicalVersion, path));
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, source, { encoding: "utf8", flag: "wx" });
      }
      const servedRoutes = target.selection.layout.find((entry) => entry.key === "routes.json");
      if (servedRoutes === undefined) throw new Error("the successor image has no routes.json");
      const descriptorStart = workStart();
      await writeFile(join(directory, SERVED_ROUTES_FILE), servedRoutes.bytes, { flag: "wx" });
      await writeFile(join(directory, SERVED_IMAGE_FILE), target.selection.imageRecordBytes, {
        flag: "wx",
      });
      workEnd("server-host.reimport.descriptor-write", descriptorStart);
      if (descriptorStart !== undefined)
        workCount(
          "server-host.reimport.descriptor-bytes",
          servedRoutes.bytes.byteLength + target.selection.imageRecordBytes.byteLength,
        );
    } catch {
      return await fallBack("write-failed");
    }
    workEnd("server-host.reimport.write", start);
    const live = (): boolean =>
      loaded.dead === undefined && !loaded.draining && loaded.control !== undefined;
    if (!live()) return await fallBack("predecessor-retired");
    let answer: unknown;
    try {
      answer = await this.#programRequest(
        loaded,
        hostImageKey,
        {
          type: "server-reimport-prepare",
          revision,
          modules: target.reloaded,
          releaseImageId: target.imageKey,
          version: target.logicalVersion,
          routes: target.routes,
          httpEntries: target.httpEntries,
          queries: target.queries,
          contractChanged: target.contractChanged,
        },
        { kind: "retire", activationId: `reimport:${revision}`, started: true },
        // Bounded like an activation, without the watchdog: loading never blocks the Worker.
        { timeoutMs: this.#deadlineMs },
      );
    } catch {
      return await fallBack(live() ? "prepare-refused" : "predecessor-retired");
    }
    if (answer === REQUEST_TIMED_OUT) return await fallBack("prepare-timeout");
    if (!live() || loaded.reimportCandidate !== revision)
      return await fallBack("predecessor-retired");
    if ((answer as { prepared?: unknown } | null)?.prepared !== revision)
      return await fallBack("prepare-refused");
    workEnd("server-host.reimport.prepare", start);
    return revision;
  }

  /**
   * Prepare a schema revision in `loaded`'s Worker, beside the successor's shape commit: write the
   * successor's copy of the generated schema module and its served descriptor to
   * `__karst/reimport/<n>/` (`n` the generation's next revision id; the attempt takes one re-import
   * slot) with exclusive create,
   * then have the Worker check and prepare its collection database (Postgres imports the copy;
   * SQLite builds its tables from the projection and imports nothing). Nothing is installed.
   * Answers the prepared revision, or the reason after counting
   * `server-host.schema-update.fallback.<reason>` and discarding it.
   */
  async #prepareSchemaRevision(
    loaded: LoadedVersion,
    hostImageKey: string,
    target: {
      readonly imageKey: string;
      readonly logicalVersion: string;
      readonly serverModules: Readonly<Record<string, string>>;
      readonly selection: SelectedArtifactExecutionSlot;
    },
  ): Promise<number | string> {
    const start = workStart();
    loaded.reimportAttempts += 1;
    const revision = ++loaded.revisionIds;
    loaded.reimportCandidate = revision;
    const fallBack = async (
      reason: "write-failed" | "prepare-refused" | "prepare-timeout" | "predecessor-retired",
    ): Promise<string> => {
      workCount(`server-host.schema-update.fallback.${reason}`);
      await this.#discardReimportRevision(loaded, hostImageKey, revision);
      return reason;
    };
    const facts = target.selection.artifact.serverCollectionFacts;
    const source = target.serverModules[MODULE_DATABASE_SCHEMA_PATH];
    const directory = join(loaded.moduleRoot, MODULE_REIMPORT_DIR, String(revision));
    try {
      if (facts === undefined || source === undefined)
        throw new Error("the successor image has no collection schema");
      await mkdir(join(loaded.moduleRoot, MODULE_REIMPORT_DIR), { recursive: true });
      // Exclusive: a revision's files are written once and never changed. The copy is written on
      // SQLite too, unimported, so the revision's descriptor verifies against its module table.
      await mkdir(directory);
      const destination = join(
        directory,
        ...moduleFileSegments(target.logicalVersion, MODULE_DATABASE_SCHEMA_PATH),
      );
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, source, { encoding: "utf8", flag: "wx" });
      const servedRoutes = target.selection.layout.find((entry) => entry.key === "routes.json");
      if (servedRoutes === undefined) throw new Error("the successor image has no routes.json");
      await writeFile(join(directory, SERVED_ROUTES_FILE), servedRoutes.bytes, { flag: "wx" });
      await writeFile(join(directory, SERVED_IMAGE_FILE), target.selection.imageRecordBytes, {
        flag: "wx",
      });
    } catch {
      return await fallBack("write-failed");
    }
    const live = (): boolean =>
      loaded.dead === undefined && !loaded.draining && loaded.control !== undefined;
    if (!live()) return await fallBack("predecessor-retired");
    const collectionSchema = runtimeCollectionSchema(facts);
    let answer: unknown;
    try {
      answer = await this.#programRequest(
        loaded,
        hostImageKey,
        {
          type: "schema-revision-prepare",
          revision,
          releaseImageId: target.imageKey,
          version: target.logicalVersion,
          collectionSchema,
          bindingExport: collectionSchemaBindingExportName(
            Object.keys(collectionSchema.collections),
          ),
        },
        { kind: "retire", activationId: `reimport:${revision}`, started: true },
        // Bounded like an activation, without the watchdog: loading never blocks the Worker.
        { timeoutMs: this.#deadlineMs },
      );
    } catch {
      return await fallBack(live() ? "prepare-refused" : "predecessor-retired");
    }
    if (answer === REQUEST_TIMED_OUT) return await fallBack("prepare-timeout");
    if (!live() || loaded.reimportCandidate !== revision)
      return await fallBack("predecessor-retired");
    if ((answer as { prepared?: unknown } | null)?.prepared !== revision)
      return await fallBack("prepare-refused");
    workEnd("server-host.schema-update.prepare", start);
    workCount("server-host.schema-update.prepared");
    return revision;
  }

  /** Drop the Worker's prepared revision `revision`; its modules stay loaded, unregistered. */
  async #discardReimportRevision(
    loaded: LoadedVersion,
    hostImageKey: string,
    revision: number,
  ): Promise<void> {
    if (loaded.reimportCandidate !== revision) return;
    loaded.reimportCandidate = undefined;
    if (loaded.dead !== undefined || loaded.control === undefined) return;
    await this.#programRequest(
      loaded,
      hostImageKey,
      { type: "server-reimport-discard", revision },
      { kind: "retire", activationId: `reimport:${revision}`, started: true },
    ).catch(() => undefined);
  }

  /**
   * The Worker answered `{ schemaSwap: "failed" }`: its state is unknown and it refuses every later
   * message. Retired as crashed now, so no further call is posted to it.
   */
  #retireFailedSwap(loaded: LoadedVersion, hostImageKey: string): void {
    loaded.reimportCandidate = undefined;
    this.#retireCrashedVersion(
      hostImageKey,
      loaded,
      new ModuleUnavailableError(
        loaded.logicalVersion,
        "worker-crashed",
        "the Worker failed a schema revision's swap",
      ),
      () => undefined,
    );
    void loaded.worker.terminate().catch(() => undefined);
  }

  /**
   * Prepare a provisional update's schema in `loaded`'s Worker (`schema-preview-prepare`). The
   * Worker builds its tables from the collection facts on every engine: nothing is written or
   * imported. It takes the generation's next revision id and no re-import slot. Answers the
   * prepared revision, or the refusal reason after discarding it.
   */
  async #prepareSchemaPreview(
    loaded: LoadedVersion,
    hostImageKey: string,
    collectionSchema: CollectionSchema,
  ): Promise<number | "prepare-refused" | "prepare-timeout" | "predecessor-retired"> {
    const revision = ++loaded.revisionIds;
    loaded.reimportCandidate = revision;
    const live = (): boolean =>
      loaded.dead === undefined && !loaded.draining && loaded.control !== undefined;
    const refuse = async (
      reason: "prepare-refused" | "prepare-timeout" | "predecessor-retired",
    ): Promise<typeof reason> => {
      await this.#discardReimportRevision(loaded, hostImageKey, revision);
      return reason;
    };
    if (!live()) return await refuse("predecessor-retired");
    let answer: unknown;
    try {
      answer = await this.#programRequest(
        loaded,
        hostImageKey,
        { type: "schema-preview-prepare", revision, collectionSchema },
        { kind: "retire", activationId: `reimport:${revision}`, started: true },
        { timeoutMs: this.#deadlineMs },
      );
    } catch {
      return await refuse(live() ? "prepare-refused" : "predecessor-retired");
    }
    if (answer === REQUEST_TIMED_OUT) return await refuse("prepare-timeout");
    if (!live() || loaded.reimportCandidate !== revision)
      return await refuse("predecessor-retired");
    if ((answer as { prepared?: unknown } | null)?.prepared !== revision)
      return await refuse("prepare-refused");
    return revision;
  }

  /**
   * Post the provisional apply of the prepared `serverRecord` (`interpreted-apply` with
   * `provisional: true`), with the preview schema revision `schemaRevision` if one is prepared. The
   * caller holds new interpreted calls and has no linked call running. Bounded as
   * {@link #publishInPlace}'s apply: the deadline handshake, then the running record's invocation
   * deadline plus the watchdog grace for floating work. A preview revision the apply did not swap
   * in is discarded; a swap that threw retires the Worker ({@link #retireFailedSwap}).
   */
  async #postProvisionalApply(
    loaded: LoadedVersion,
    hostImageKey: string,
    serverRecord: InterpretedServerRecord,
    schemaRevision: number | undefined,
  ): Promise<
    ApplicationProvisionalOutcome | { readonly schemaSwap: "failed" } | typeof REQUEST_TIMED_OUT
  > {
    const flags = new Int32Array(new SharedArrayBuffer(8));
    loaded.interpretedCandidate = undefined;
    let answer: unknown;
    try {
      answer = await this.#programRequest(
        loaded,
        hostImageKey,
        {
          type: "interpreted-apply",
          provisional: true,
          recordId: serverRecord.recordId,
          flags: flags.buffer,
          ...(schemaRevision === undefined
            ? {}
            : {
                schemaRevision,
                ...(this.#schemaSwapFault?.() === true ? { swapFault: true } : {}),
              }),
        },
        {
          kind: "update",
          activationId: `interpreted:${serverRecord.recordId}`,
          deadlineMs: serverRecord.record.profile.relaxed.activationResources.deadlineMs,
          flags,
          started: false,
        },
        { timeoutMs: this.#tailWaitMs(loaded) },
      );
    } finally {
      if (
        schemaRevision !== undefined &&
        (answer as { applied?: unknown } | undefined)?.applied !== true
      )
        await this.#discardReimportRevision(loaded, hostImageKey, schemaRevision);
    }
    if ((answer as { schemaSwap?: unknown } | null)?.schemaSwap === "failed") {
      this.#retireFailedSwap(loaded, hostImageKey);
      return Object.freeze({ schemaSwap: "failed" });
    }
    // Swapped in: the Worker dropped the prepared entry.
    if (schemaRevision !== undefined && loaded.reimportCandidate === schemaRevision)
      loaded.reimportCandidate = undefined;
    return answer as ApplicationProvisionalOutcome | typeof REQUEST_TIMED_OUT;
  }

  /**
   * Post the abort of the provisionally applied `recordId` (`interpreted-abort`). The caller holds
   * new interpreted calls and has no linked call running. Bounded by the running record's
   * invocation deadline plus the watchdog grace (the Worker waits for floating work first). After
   * {@link REQUEST_TIMED_OUT} the Worker may still abort later: the caller treats the Worker's state
   * as unknown and retires the generation whole.
   */
  async #postAbort(
    loaded: LoadedVersion,
    hostImageKey: string,
    recordId: string,
  ): Promise<
    ApplicationAbortOutcome | { readonly schemaSwap: "failed" } | typeof REQUEST_TIMED_OUT
  > {
    const answer = await this.#programRequest(
      loaded,
      hostImageKey,
      { type: "interpreted-abort", recordId },
      { kind: "retire", activationId: `interpreted:${recordId}`, started: true },
      { timeoutMs: this.#tailWaitMs(loaded) },
    );
    if ((answer as { schemaSwap?: unknown } | null)?.schemaSwap === "failed") {
      this.#retireFailedSwap(loaded, hostImageKey);
      return Object.freeze({ schemaSwap: "failed" });
    }
    return answer as ApplicationAbortOutcome | typeof REQUEST_TIMED_OUT;
  }

  /** How long the Worker may wait for the running record's floating work before it answers. */
  #tailWaitMs(loaded: LoadedVersion): number {
    return (loaded.interpreted?.invocationDeadlineMs ?? this.#deadlineMs) + this.#watchdogGraceMs;
  }

  /** The application calls running on `loaded`'s interpreter instance, under any alias. */
  #applicationCalls(loaded: LoadedVersion): readonly PendingInvocation[] {
    return [...loaded.pending.values()].filter(
      (pending) => pending.linked && pending.program === undefined,
    );
  }

  /**
   * What a server preview's apply drains on `loaded`: its application calls and its program
   * invocations, activations and updates posted to the Worker (not the executor's own `interpreted:`
   * requests, nor retirements).
   */
  #previewDrained(loaded: LoadedVersion): readonly PendingInvocation[] {
    return [...loaded.pending.values()].filter((pending) =>
      pending.program === undefined
        ? pending.linked
        : pending.program.kind !== "retire" &&
          !pending.program.activationId.startsWith("interpreted:"),
    );
  }

  /**
   * Program work on `loaded` outside its pending table: its updates not yet posted. A native query
   * source is not waited for: a handler that started is an application call, and one that has not
   * meets the hold, then refuses ({@link invokeProgramNativeQuery}).
   */
  #programWork(loaded: LoadedVersion): readonly Promise<unknown>[] {
    const work: Promise<unknown>[] = [];
    for (const record of loaded.program.values())
      if (record.update !== undefined) work.push(record.update);
    return work;
  }

  /**
   * Cancel the program entries among `drained` still running at a preview drain's bound
   * `deadlineMs`: an invocation through its cancel cell and `program-cancel` at once (a call
   * awaiting a host Promise settles now), an activation or update through slot 0 of its handshake
   * `flags`. Each then settles KST_PREVIEW_BLOCKS_DATA_ACCESS `program`. Answers how many it cancelled.
   */
  #cancelProgramsAtBound(
    loaded: LoadedVersion,
    drained: readonly PendingInvocation[],
    deadlineMs: number,
  ): number {
    const candidates = new Set(drained);
    const turn = this.#environmentTurn ? "environment" : "preview";
    let cancelled = 0;
    for (const [requestId, entry] of loaded.pending) {
      const program = entry.program;
      if (program === undefined || entry.settling || !candidates.has(entry)) continue;
      if (program.kind === "invoke" && entry.cancelFlag !== undefined) {
        program.previewCancelled = turn;
        Atomics.store(entry.cancelFlag, 0, CANCELLED_AT_DEADLINE);
        try {
          loaded.control?.postMessage({ type: "program-cancel", requestId, deadlineMs });
        } catch {
          // The generation is closing; its disposal settles the request.
        }
      } else if (
        (program.kind === "activate" || program.kind === "update") &&
        program.flags !== undefined
      ) {
        program.previewCancelled = turn;
        Atomics.store(program.flags, 0, 1);
      } else continue;
      cancelled += 1;
    }
    if (cancelled > 0) workCount("server-host.preview.program.cancelled", cancelled);
    return cancelled;
  }

  /**
   * Hold new interpreted calls of `loaded` (`interpretedUpdate`: they wait in `#beginInvocation`
   * before they register) and drain `running()`, read once the hold is set, with `programWork()`
   * (a preview's apply), within `deadlineMs`. A program entry of `running()` still pending at the
   * bound is cancelled ({@link #cancelProgramsAtBound}), and the drain then waits `watchdogGraceMs`
   * more for everything it drains, the application calls included.
   * Answers the hold's release, with `refused` when nothing can be applied: a relaxed HTTP response
   * body still streams (its frame stays on the instance for as long as its reader takes, so there is
   * nothing bounded to wait for), or the drain timed out. Counts `<counter>.in-flight-invokes` and
   * `<counter>.drain-needed`.
   */
  async #holdAndDrain(
    loaded: LoadedVersion,
    deadlineMs: number,
    counter:
      | "server-host.interpreted-update"
      | "server-host.preview"
      | "server-host.environment-apply",
    running: () => readonly PendingInvocation[],
    programWork?: () => readonly Promise<unknown>[],
  ): Promise<{
    readonly release: () => void;
    readonly refused?: "http-body" | "drain-timeout";
    readonly detail?: string;
  }> {
    let resolveHold!: () => void;
    const hold = new Promise<void>((resolve) => {
      resolveHold = resolve;
    });
    loaded.interpretedUpdate = hold;
    const release = (): void => {
      if (loaded.interpretedUpdate === hold) loaded.interpretedUpdate = undefined;
      resolveHold();
    };
    const pending = running();
    if (pending.some((entry) => entry.http !== undefined)) {
      return {
        release,
        refused: "http-body",
        detail: "an HTTP response body still streams on the running instance",
      };
    }
    const own = pending.map((entry) => entry.promise.catch(() => undefined));
    workCount(`${counter}.in-flight-invokes`, own.length);
    for (const work of programWork?.() ?? []) own.push(work.catch(() => undefined));
    if (own.length > 0) {
      workCount(`${counter}.drain-needed`);
      const settledWithin = async (ms: number): Promise<boolean> => {
        let drainTimer: ReturnType<typeof setTimeout> | undefined;
        const drained = await Promise.race([
          Promise.all(own).then(() => true),
          new Promise<boolean>((resolveTimeout) => {
            drainTimer = setTimeout(() => resolveTimeout(false), ms);
            drainTimer.unref?.();
          }),
        ]);
        if (drainTimer !== undefined) clearTimeout(drainTimer);
        return drained;
      };
      const drained =
        (await settledWithin(deadlineMs)) ||
        (this.#cancelProgramsAtBound(loaded, pending, deadlineMs) > 0 &&
          (await settledWithin(this.#watchdogGraceMs)));
      if (!drained) {
        return {
          release,
          refused: "drain-timeout",
          detail: `interpreted calls still running after the ${deadlineMs} ms activation deadline`,
        };
      }
    }
    return { release };
  }

  /**
   * A server preview holds: from a provisional apply's turn, which takes its hold, until its abort
   * or commit returns (each runs in a preview turn and clears `provisional`). Program entry points
   * refuse meanwhile ({@link #programDoor}). A client-only preview applies nothing here.
   */
  #serverPreviewHolds(): boolean {
    if (this.#previewTurn !== undefined) return true;
    for (const loaded of this.#versions.values()) if (loaded.provisional !== undefined) return true;
    return false;
  }

  /**
   * The program door: refuses KST_PREVIEW_BLOCKS_DATA_ACCESS `program` while a server preview holds. The first statement
   * of each program entry point, before any id is spent or record staged, and again after each
   * await that precedes its post.
   */
  #programDoor(): void {
    if (!this.#serverPreviewHolds()) return;
    workCount("server-host.preview.program.refused");
    throw programPreviewRefusal(this.#environmentTurn);
  }

  /**
   * Run `step` as the executor's one provisional apply or abort in progress. `environment`: the
   * turn is an environment apply's, and the program entry points it refuses or cancels say so.
   */
  async #inPreviewTurn<T>(step: () => Promise<T>, environment = false): Promise<T> {
    while (this.#previewTurn !== undefined) await this.#previewTurn;
    let resolveTurn!: () => void;
    this.#previewTurn = new Promise<void>((resolve) => {
      resolveTurn = resolve;
    });
    this.#environmentTurn = environment;
    try {
      return await step();
    } finally {
      this.#environmentTurn = false;
      this.#previewTurn = undefined;
      resolveTurn();
    }
  }

  /**
   * Abort the provisional update `loaded` runs, inside a preview turn: hold, drain every
   * application call with the apply's bound, post `interpreted-abort`, and on `aborted` restore the
   * saved record, execution and binding reservation in the answer's turn; calls held meanwhile run
   * on the saved record, and calls under the provisional key refuse KST_SERVER_OPERATION_IDENTITY_REFUSED from then on. A
   * streaming body, a drain timeout, a refused, failed or unanswered abort, or a failed schema
   * restore retires the generation whole instead (every alias refuses KST_SERVER_MODULE_UNAVAILABLE `disposing`) and
   * answers `fallback`. `activationImageKey`: the abort an activation of that image (or, with
   * `endReason` `environment`, an environment apply over that saved image) runs first, reported
   * through `onEnded(key, endReason)` either way.
   */
  async #endProvisional(
    loaded: LoadedVersion,
    activationImageKey: string | undefined,
    endReason: Exclude<ProvisionalEndReason, "worker-lost"> = "activation",
  ): Promise<ProvisionalEnd> {
    const provisional = loaded.provisional;
    if (provisional === undefined) return Object.freeze({ kind: "aborted" });
    provisional.ending = true;
    const { imageKey: key, serverRecord, saved } = provisional;
    const ended = (end: ProvisionalEnd): ProvisionalEnd => {
      if (activationImageKey !== undefined) notifyEnded(provisional, endReason, activationImageKey);
      return end;
    };
    const fallBack = (reason: string, detail: string, releaseHold?: () => void): ProvisionalEnd => {
      workCount(`server-host.preview.abort.fallback.${reason}`);
      loaded.provisional = undefined;
      provisional.bindings.release();
      // Raised before held calls resume: every alias of the old generation refuses `disposing`.
      if (loaded.dead === undefined) loaded.draining = true;
      releaseHold?.();
      // Retired in the background, as a superseded generation is: its in-flight calls end within
      // `disposeWaitMs` and a streaming body is cut. The saved image's new generation does not
      // wait for it: the task is not tracked under the saved key, whose rebuild would otherwise
      // await it; a cleanup fault surfaces at the other aliases' disposal or at `disposeAll`.
      if (loaded.dead === undefined && loaded.finalDisposal === undefined) {
        loaded.finalDisposal = this.#disposeLoaded(provisional.savedKey, loaded);
        this.#trackCleanup(
          [...loaded.aliases.keys()].filter((alias) => alias !== provisional.savedKey),
          loaded.finalDisposal,
        );
      }
      return ended(
        Object.freeze({
          kind: "fallback",
          reason,
          stateReset: interpretedStateReset(
            "drain-timeout",
            serverRecord.recordId,
            saved.interpreted.recordId,
            `the preview ${key} could not be aborted in place: ${detail}`,
          ),
        }),
      );
    };
    // Its whole generation is ending: nothing is left to restore.
    if (loaded.dead !== undefined || loaded.draining || loaded.control === undefined) {
      loaded.provisional = undefined;
      provisional.bindings.release();
      return ended(Object.freeze({ kind: "aborted" }));
    }
    const hold = await this.#holdAndDrain(
      loaded,
      serverRecord.record.profile.relaxed.activationResources.deadlineMs,
      "server-host.preview",
      () => this.#applicationCalls(loaded),
    );
    if (hold.refused !== undefined) return fallBack(hold.refused, hold.detail!, hold.release);
    let answer:
      | ApplicationAbortOutcome
      | { readonly schemaSwap: "failed" }
      | typeof REQUEST_TIMED_OUT;
    try {
      answer = await this.#postAbort(loaded, key, serverRecord.recordId);
    } catch (error) {
      return fallBack(
        "abort-failed",
        error instanceof Error ? error.message : String(error),
        hold.release,
      );
    }
    if (answer === REQUEST_TIMED_OUT)
      return fallBack(
        "request-timeout",
        `floating work still ran after ${this.#tailWaitMs(loaded)} ms`,
        hold.release,
      );
    if ("schemaSwap" in answer)
      return fallBack("swap-failed", "the saved schema's restore failed", hold.release);
    if (!answer.aborted) return fallBack(answer.reason, answer.detail, hold.release);
    if (
      answer.answer.recordId !== saved.interpreted.recordId ||
      answer.answer.interpreterInstanceId !== saved.interpreted.interpreterInstanceId
    ) {
      // The Worker restored something else: its state is unknown.
      return fallBack("answer-malformed", "the abort answered another record", hold.release);
    }
    loaded.interpreted = saved.interpreted;
    loaded.execution = saved.execution;
    loaded.interpretedBindings = saved.interpretedBindings;
    provisional.bindings.release();
    markProvisional(loaded, key, "aborted");
    loaded.provisional = undefined;
    hold.release();
    workCount("server-host.preview.aborted");
    workMark("server-host.preview.abort", {
      imageId: key,
      instanceId: loaded.instanceId,
      recordId: saved.interpreted.recordId,
      revision: saved.execution.revision,
    });
    return ended(Object.freeze({ kind: "aborted" }));
  }

  /**
   * The generation died: an applied provisional update or generation ends with it
   * (`onEnded(key, "worker-lost")`); a lost provisional generation asks for a spare again.
   */
  #loseProvisional(loaded: LoadedVersion): void {
    const generation = this.#provisionalGeneration;
    if (generation?.loaded === loaded) {
      this.#provisionalGeneration = undefined;
      if (!generation.ending) notifyEnded(generation, "worker-lost");
      workCount("server-host.preview.generation.disposed");
      this.#wantSpare();
    }
    const provisional = loaded.provisional;
    if (provisional === undefined) return;
    loaded.provisional = undefined;
    provisional.bindings.release();
    // An abort in progress answers its own caller.
    if (!provisional.ending) notifyEnded(provisional, "worker-lost");
  }

  /** Whether the provisional update or generation applied under `provisionalKey` still runs uncommitted. */
  provisionalApplied(provisionalKey: string): boolean {
    return (
      this.#versions.get(provisionalKey)?.provisional?.imageKey === provisionalKey ||
      this.#provisionalGeneration?.imageKey === provisionalKey
    );
  }

  /**
   * Prepare the commit of the provisional update `loaded` runs for the activation of `target`,
   * which equals it ({@link #commitRefusal}). Marks `committing` before its first await. A schema
   * update prepares the save's own schema revision through {@link #prepareSchemaRevision} (one
   * re-import slot, its files, an import on the Postgres dialect); undefined when that fails, after
   * counting `server-host.preview.commit-refused.schema-<reason>`: the activation aborts first.
   */
  async #prepareCommit(
    loaded: LoadedVersion,
    hostImageKey: string,
    target: {
      readonly imageKey: string;
      readonly logicalVersion: string;
      readonly serverModules: Readonly<Record<string, string>> | undefined;
      readonly routes: readonly RouteEntry[];
      readonly serverPackages: readonly string[];
      readonly interpreted: InterpretedServerRecord;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
      readonly currentUserRouteIds: ReadonlySet<string>;
      readonly serverExecutionImageId: string;
      readonly selection: SelectedArtifactExecutionSlot;
      readonly purpose: ModuleExecutionPurpose;
    },
  ): Promise<CommitCandidate | undefined> {
    const provisional = loaded.provisional!;
    let release!: () => void;
    const committing = new Promise<void>((resolve) => {
      release = resolve;
    });
    provisional.committing = committing;
    const settle = (): void => {
      if (provisional.committing === committing) provisional.committing = undefined;
      release();
    };
    let schema: CommitCandidate["schema"];
    if (provisional.schemaRevision !== undefined) {
      let revision: number | string;
      try {
        revision = await this.#prepareSchemaRevision(loaded, hostImageKey, {
          imageKey: target.imageKey,
          logicalVersion: target.logicalVersion,
          serverModules: target.serverModules ?? {},
          selection: target.selection,
        });
      } catch (error) {
        settle();
        throw error;
      }
      if (typeof revision !== "number") {
        workCount(`server-host.preview.commit-refused.schema-${revision}`);
        settle();
        return undefined;
      }
      schema = Object.freeze({
        revision,
        execution: Object.freeze({
          revision,
          releaseImageId: target.imageKey,
          serverExecutionImageId: target.serverExecutionImageId,
          manifest: target.selection.serverExecutionManifest,
          facts: target.selection.artifact.serverModuleFacts,
          selectedArtifact: target.selectedArtifact,
        }),
      });
    }
    return Object.freeze({
      kind: "commit",
      loaded,
      provisional,
      hostImageKey,
      imageKey: target.imageKey,
      logicalVersion: target.logicalVersion,
      interpreted: target.interpreted,
      selectedArtifact: target.selectedArtifact,
      currentUserRouteIds: target.currentUserRouteIds,
      ...(schema === undefined ? {} : { schema }),
      settle,
      fallback: (reset: InterpretedStateReset) => this.#bootFresh(target, target.purpose, reset),
    });
  }

  /** Drop a decided commit unpublished: the provisional update stays applied and abortable. */
  async #discardCommit(candidate: CommitCandidate): Promise<void> {
    try {
      if (candidate.schema !== undefined) {
        workCount("server-host.schema-update.discarded");
        await this.#discardReimportRevision(
          candidate.loaded,
          candidate.hostImageKey,
          candidate.schema.revision,
        );
      }
    } finally {
      candidate.settle();
    }
  }

  /**
   * Publish a decided commit in a preview turn: the instance keeps the provisional update and its
   * state (no hold, drain or re-evaluation), the save's schema revision swaps in the same Worker
   * turn, and the image aliases the generation (`updated`, same instance). A schema commit first
   * retires the generation's program activations (programs are suspended, so none runs). A
   * generation that stopped serving, or a provisional update no longer applied, takes a new
   * generation (KST_SERVER_STATE_RESET `alias-rebind-failed`); a swap that throws after the commit retires the
   * Worker and the image takes a new generation (`execution-image-changed`). A Worker refusal
   * fails the publication and leaves the update applied.
   */
  async #publishCommit(candidate: CommitCandidate): Promise<ModuleExecutionDisposition> {
    const { loaded, provisional, schema, imageKey, hostImageKey } = candidate;
    const recordId = provisional.serverRecord.recordId;
    const reset = (reason: InterpretedStateResetReason, detail: string): InterpretedStateReset =>
      interpretedStateReset(reason, provisional.saved.interpreted.recordId, recordId, detail);
    const committable = (): boolean =>
      loaded.dead === undefined &&
      !loaded.draining &&
      loaded.control !== undefined &&
      loaded.provisional === provisional &&
      (schema === undefined || loaded.reimportCandidate === schema.revision);
    try {
      return await this.#inPreviewTurn(async (): Promise<ModuleExecutionDisposition> => {
        const fallBack = async (detail: string): Promise<ModuleExecutionDisposition> => {
          workCount("server-host.preview.commit.fallback");
          if (schema !== undefined)
            await this.#discardReimportRevision(loaded, hostImageKey, schema.revision);
          // Still applied: the activation ends it first, as an unequal one does.
          if (loaded.provisional === provisional) await this.#endProvisional(loaded, imageKey);
          return await candidate.fallback(reset("alias-rebind-failed", detail));
        };
        if (!committable())
          return await fallBack("the generation stopped serving before the preview's commit");
        if (schema !== undefined && loaded.program.size > 0) {
          const activations = [...loaded.program.keys()];
          await Promise.all(activations.map((id) => this.retireProgram(id).catch(() => undefined)));
          workCount("server-host.preview.commit.programs-retired", activations.length);
          if (!committable())
            return await fallBack("the generation stopped serving before the preview's commit");
        }
        const answer = await this.#postCommit(loaded, hostImageKey, recordId, schema?.revision);
        if ("schemaSwap" in answer) {
          // Committed, then the swap threw: the Worker is retired as crashed with the update.
          loaded.provisional = undefined;
          provisional.bindings.release();
          this.#retireFailedSwap(loaded, hostImageKey);
          workCount("server-host.schema-update.fallback.apply-failed");
          return await candidate.fallback(
            reset(
              "execution-image-changed",
              `server execution ${schema!.execution.serverExecutionImageId}: the schema revision's swap failed after the preview's commit`,
            ),
          );
        }
        // The Worker committed: a malformed answer leaves its instance unknown, so the generation
        // is terminated (its exit retires it as crashed and ends the update).
        const unknownState = (detail: string): never => {
          void loaded.worker.terminate().catch(() => undefined);
          throw new ModuleUnavailableError(loaded.logicalVersion, "activation-failed", detail);
        };
        let next: ApplicationInterpretedRecord;
        try {
          next = this.#interpretedRecordOf(
            loaded,
            candidate.interpreted,
            answer,
            false,
            interpretedHttpAuthorityOf(candidate.selectedArtifact),
          );
        } catch {
          return unknownState("interpreted Worker commit answer is malformed");
        }
        if (next.interpreterInstanceId !== loaded.interpreted!.interpreterInstanceId)
          unknownState("interpreted commit answered another interpreter instance");
        // In the answer's turn: calls under the saved aliases follow the ordinary in-place rules
        // from here, and a call under the provisional key carries its revision (stale after a
        // schema swap).
        loaded.provisional = undefined;
        if (schema !== undefined) {
          loaded.execution = schema.execution;
          loaded.reimportCandidate = undefined;
          workCount("server-host.schema-update.applied");
          workMark("server-host.schema-update", {
            imageId: imageKey,
            instanceId: loaded.instanceId,
            revision: schema.revision,
            serverExecutionImageId: schema.execution.serverExecutionImageId,
          });
        }
        loaded.interpreted = next;
        loaded.interpretedBindings?.release();
        loaded.interpretedBindings = provisional.bindings;
        loaded.aliases.set(
          imageKey,
          Object.freeze({
            logicalVersion: candidate.logicalVersion,
            dispositionKind: "updated",
            revision: loaded.execution.revision,
            executionImage: aliasExecutionImage(loaded.execution, loaded.reimportRevision),
            ...(candidate.selectedArtifact === undefined
              ? {}
              : { selectedArtifact: candidate.selectedArtifact }),
            currentUserRouteIds: candidate.currentUserRouteIds,
            interpretedRoutes: next.routeAuthority,
            interpretedHttp: next.httpAuthority,
          }),
        );
        this.#versions.set(imageKey, loaded);
        this.#logicalVersions.set(imageKey, candidate.logicalVersion);
        workCount("server-host.preview.committed");
        workMark("server-host.preview.commit", {
          imageId: imageKey,
          provisionalImageId: provisional.imageKey,
          instanceId: loaded.instanceId,
          recordId,
          revision: loaded.execution.revision,
        });
        notifyCommitted(provisional, imageKey);
        return Object.freeze({
          kind: "updated",
          serverExecutionImageId: loaded.execution.serverExecutionImageId,
          instanceId: loaded.instanceId,
          interpreterInstanceId: next.interpreterInstanceId,
        });
      });
    } finally {
      // A refused or failed commit leaves the schema unswapped and the update applied.
      if (schema !== undefined && loaded.reimportCandidate === schema.revision)
        await this.#discardReimportRevision(loaded, hostImageKey, schema.revision);
      candidate.settle();
    }
  }

  /**
   * Post the commit of the provisionally applied `recordId` (`interpreted-commit`), with the save's
   * own prepared schema revision when the provisional update swapped a schema. Holds and drains
   * nothing: calls on the target keep running on it.
   */
  async #postCommit(
    loaded: LoadedVersion,
    hostImageKey: string,
    recordId: string,
    schemaRevision: number | undefined,
  ): Promise<ApplicationInstallAnswer | { readonly schemaSwap: "failed" }> {
    const answer = await this.#programRequest(
      loaded,
      hostImageKey,
      {
        type: "interpreted-commit",
        recordId,
        ...(schemaRevision === undefined ? {} : { schemaRevision }),
      },
      { kind: "retire", activationId: `interpreted:${recordId}`, started: true },
    );
    if ((answer as { schemaSwap?: unknown } | null)?.schemaSwap === "failed")
      return Object.freeze({ schemaSwap: "failed" });
    // The revision swapped in: the Worker dropped the prepared entry.
    if (schemaRevision !== undefined && loaded.reimportCandidate === schemaRevision)
      loaded.reimportCandidate = undefined;
    return answer as ApplicationInstallAnswer;
  }

  /**
   * Apply a prepared re-import. No call is held or drained (D2): a call that resolved its function
   * before apply finishes on it, and a later call from an older revision meets the Worker's stale
   * check. A reloaded module that live interpreted or program code binds since prepare (D6) falls
   * back to a new generation; the check and the apply post share one synchronous turn, so no
   * reservation lands between them. The Worker applies in one turn; a failed or malformed answer
   * leaves its registration unknown, so the Worker is terminated (its exit retires it as crashed)
   * and the image takes a new generation. Applied: the execution moves to the revision, the image
   * aliases the Worker under it and the disposition is `updated` with the predecessor's instance.
   */
  async #publishReimport(candidate: ReimportCandidate): Promise<ModuleExecutionDisposition> {
    const { loaded, revision, imageKey } = candidate;
    const fallBack = async (
      reason: "live-binding" | "predecessor-retired",
    ): Promise<ModuleExecutionDisposition> => {
      workCount(`server-host.reimport.fallback.${reason}`);
      await this.#discardReimportRevision(loaded, candidate.hostImageKey, revision);
      return await candidate.fallback();
    };
    if (
      loaded.dead !== undefined ||
      loaded.draining ||
      loaded.control === undefined ||
      loaded.reimportCandidate !== revision
    )
      return await fallBack("predecessor-retired");
    if (candidate.reloaded.some((path) => loaded.bindings.has(path)))
      return await fallBack("live-binding");
    // From the post on, every later message reaches the Worker after the apply: the execution and
    // the alias rows a program payload sends name the revision now. `reimportCandidate` stays set
    // until the answer, so no other update or re-import starts against this Worker meanwhile.
    const applying = this.#programRequest(
      loaded,
      candidate.hostImageKey,
      { type: "server-reimport-apply", revision },
      { kind: "retire", activationId: `reimport:${revision}`, started: true },
    );
    loaded.execution = candidate.execution;
    loaded.reimportRevision = revision;
    const { interpreted: serverRecord, selectedArtifact } = candidate;
    loaded.aliases.set(
      imageKey,
      Object.freeze({
        logicalVersion: candidate.logicalVersion,
        dispositionKind: "updated",
        revision,
        executionImage: aliasExecutionImage(candidate.execution, revision),
        ...(selectedArtifact === undefined ? {} : { selectedArtifact }),
        currentUserRouteIds: candidate.currentUserRouteIds,
        ...(serverRecord === undefined
          ? {}
          : {
              interpretedRoutes: interpretedRouteAuthorityOf(serverRecord),
              interpretedHttp: interpretedHttpAuthorityOf(selectedArtifact),
            }),
      }),
    );
    const answer = await applying.catch(() => undefined);
    loaded.reimportCandidate = undefined;
    if ((answer as { applied?: unknown } | undefined)?.applied !== revision) {
      // Registration is unknown: retire the Worker as crashed now, so no further call is posted
      // to it (the Worker itself refuses everything after a failed apply), then end it.
      this.#retireCrashedVersion(
        candidate.hostImageKey,
        loaded,
        new ModuleUnavailableError(
          loaded.logicalVersion,
          "worker-crashed",
          "the Worker failed a server module re-import apply",
        ),
        () => undefined,
      );
      void loaded.worker.terminate().catch(() => undefined);
      workCount("server-host.reimport.fallback.apply-failed");
      return await candidate.fallback();
    }
    const previous = this.#versions.get(imageKey);
    this.#versions.set(imageKey, loaded);
    this.#logicalVersions.set(imageKey, candidate.logicalVersion);
    workCount("server-host.reimport.applied");
    workMark("server-host.reimport", {
      imageId: imageKey,
      instanceId: loaded.instanceId,
      revision,
      reloadedModules: candidate.reloaded.length,
    });
    if (previous !== undefined && previous !== loaded) {
      previous.aliases.delete(imageKey);
      try {
        if (previous.aliases.size === 0) await this.#disposeLoaded(imageKey, previous);
      } catch (error) {
        this.#recordCleanupFailure(imageKey, error);
      }
    }
    return Object.freeze({
      kind: "updated",
      serverExecutionImageId: candidate.execution.serverExecutionImageId,
      instanceId: loaded.instanceId,
      ...(loaded.interpreted === undefined
        ? {}
        : { interpreterInstanceId: loaded.interpreted.interpreterInstanceId }),
    });
  }

  /**
   * Place runtime group `group` in a generation: with `prebuiltRuntimeRoot`, a copy of the release's
   * prebuilt group, which every release and image ships, so an absent one is refused; with an
   * injected bundler, a build; otherwise (an executor running from checkout source), the group's
   * files, built once per process. Each way the files land at the same paths.
   */
  async #provideRuntimeGroup(
    group: ModuleRuntimeGroup,
    moduleRoot: string,
    logicalVersion: string,
  ): Promise<void> {
    if (this.#prebuiltRuntimeRoot !== undefined) {
      const prebuilt = prebuiltModuleRuntimeGroup(
        this.#prebuiltRuntimeRoot,
        this.#contextMode,
        group,
      );
      if (!(await pathExists(prebuilt))) {
        throw new ModuleUnavailableError(
          logicalVersion,
          "package-unavailable",
          `prebuilt module runtime group ${group} is absent from the release`,
          { specifier: `module-runtime/${this.#contextMode}/${group}` },
        );
      }
      await cp(prebuilt, moduleRoot, { recursive: true });
      workCount("server-host.runtime-group.copied");
      return;
    }
    if (this.#bundlerProvider !== undefined) {
      await buildModuleRuntimeGroup(
        this.#bundlerProvider.build,
        group,
        moduleRoot,
        this.#contextMode,
        logicalVersion,
      );
      workCount("server-host.runtime-group.built");
      return;
    }
    const files = await checkoutRuntimeGroupFiles(group, this.#contextMode, logicalVersion);
    await Promise.all(
      [...files].map(async ([path, bytes]) => {
        const target = join(moduleRoot, path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes);
      }),
    );
    workCount("server-host.runtime-group.copied");
  }

  /** The Worker's interpreter runtime, once per generation; a failed attempt is retried. */
  async #ensureInterpreterRuntime(loaded: LoadedVersion): Promise<void> {
    let runtimeBuild = loaded.linkedRuntime;
    if (runtimeBuild === undefined) {
      runtimeBuild = this.#provideRuntimeGroup("nf", loaded.moduleRoot, loaded.logicalVersion);
      loaded.linkedRuntime = runtimeBuild;
    }
    try {
      await runtimeBuild;
    } catch (error) {
      if (loaded.linkedRuntime === runtimeBuild) loaded.linkedRuntime = undefined;
      if (error instanceof ModuleUnavailableError) throw error;
      throw Object.assign(
        new ModuleUnavailableError(
          loaded.logicalVersion,
          "package-unavailable",
          `server interpreter runtime build failed: ${error instanceof Error ? error.message : String(error)}`,
          { specifier: "./nf-worker-runtime.js" },
        ),
        { cause: error },
      );
    }
  }

  /**
   * Install `interpreted` into the ready generation `loaded` (`mode: "fresh"`): the
   * record and every roster unit cross to the Worker once; the Worker decodes, qualifies against
   * its actual values and instantiates. The activation deadline is armed through the same
   * handshake a program activation uses, before any module import. The answer becomes the
   * generation's interpreted record.
   */
  async #installInterpreted(
    loaded: LoadedVersion,
    imageKey: string,
    interpreted: InterpretedServerRecord,
    queryProducers: ReadonlySet<string>,
    httpAuthority: ReadonlyMap<string, string>,
  ): Promise<ApplicationInterpretedRecord> {
    await this.#ensureInterpreterRuntime(loaded);
    const deadlineMs = interpreted.record.profile.relaxed.activationResources.deadlineMs;
    const flags = new Int32Array(new SharedArrayBuffer(8));
    workCount("server-host.interpreted-install.posted-units", interpreted.units.length);
    // The record keeps the reservation; a refusal or malformed answer releases it.
    const bindings = this.#reserveBindings(loaded, interpreted);
    let answer: unknown;
    try {
      answer = await this.#programRequest(
        loaded,
        imageKey,
        {
          type: "interpreted-install",
          mode: "fresh",
          recordId: interpreted.recordId,
          record: interpreted.record,
          units: interpreted.units,
          flags: flags.buffer,
        },
        {
          kind: "activate",
          activationId: `interpreted:${interpreted.recordId}`,
          deadlineMs,
          flags,
          started: false,
        },
      );
    } catch (error) {
      bindings.release();
      if (Atomics.load(flags, 0) !== 0) {
        throw Object.assign(
          new ModuleUnavailableError(
            loaded.logicalVersion,
            "activation-failed",
            `interpreted activation exceeded deadlineMs=${deadlineMs}`,
          ),
          { cause: error },
        );
      }
      throw error;
    }
    let record: ApplicationInterpretedRecord;
    try {
      record = this.#interpretedRecordOf(
        loaded,
        interpreted,
        answer,
        Atomics.load(flags, 0) !== 0,
        httpAuthority,
        queryProducers,
      );
    } catch (error) {
      bindings.release();
      throw error;
    }
    loaded.interpretedBindings = bindings;
    return record;
  }

  /**
   * Reserve one binding of each served module `interpreted`'s external targets name in `loaded`'s
   * counts (D6). The reservation's owner releases it when the record it was sent for ends or is
   * refused; a generation that ends releases what its records still hold.
   */
  #reserveBindings(
    loaded: LoadedVersion,
    interpreted: InterpretedServerRecord,
  ): BindingReservation {
    const paths = new Set(
      interpreted.record.externalTargets.map((row) =>
        serverModuleOutputPathOf(row.targetModulePath),
      ),
    );
    const add = (amount: number): void => {
      for (const path of paths) {
        const count = (loaded.bindings.get(path) ?? 0) + amount;
        if (count === 0) loaded.bindings.delete(path);
        else loaded.bindings.set(path, count);
        workMark("server-host.module-bindings", {
          instanceId: loaded.instanceId,
          modulePath: path,
          count,
        });
      }
    };
    add(1);
    let released = false;
    return Object.freeze({
      release: () => {
        if (released) return;
        released = true;
        add(-1);
      },
    });
  }

  /** The generation-level interpreted record of a Worker install or update answer. */
  #interpretedRecordOf(
    loaded: LoadedVersion,
    interpreted: InterpretedServerRecord,
    answer: unknown,
    deadlineElapsed: boolean,
    httpAuthority: ReadonlyMap<string, string>,
    queryProducers: ReadonlySet<string> = interpretedQueryProducersOf(interpreted.units),
  ): ApplicationInterpretedRecord {
    const value = answer as Partial<ApplicationInstallAnswer> | null;
    const strings = (rows: unknown): rows is readonly string[] =>
      Array.isArray(rows) &&
      rows.every((row) => typeof row === "string") &&
      new Set(rows).size === rows.length;
    const routeAuthority = interpretedRouteAuthorityOf(interpreted);
    // The answered producers are exactly the record's: none unknown, repeated or missing.
    const answeredProducers =
      Array.isArray(value?.queryProducers) &&
      value.queryProducers.every(
        (row) =>
          typeof row === "object" &&
          row !== null &&
          typeof row.modulePath === "string" &&
          typeof row.exportName === "string",
      )
        ? new Set(value.queryProducers.map(queryProducerKey))
        : undefined;
    if (
      deadlineElapsed ||
      typeof value !== "object" ||
      value === null ||
      value.recordId !== interpreted.recordId ||
      typeof value.interpreterInstanceId !== "string" ||
      value.interpreterInstanceId.length === 0 ||
      !strings(value.routeIds) ||
      !strings(value.currentUserRouteIds) ||
      answeredProducers === undefined ||
      value.currentUserRouteIds.some((id) => !value.routeIds!.includes(id)) ||
      value.routeIds.length !== routeAuthority.size ||
      value.routeIds.some((id) => !routeAuthority.has(id)) ||
      answeredProducers.size !== value.queryProducers!.length ||
      answeredProducers.size !== queryProducers.size ||
      [...answeredProducers].some((producer) => !queryProducers.has(producer)) ||
      value.invocationDeadlineMs !==
        interpreted.record.profile.relaxed.invocationResources.deadlineMs
    ) {
      throw new ModuleUnavailableError(
        loaded.logicalVersion,
        "activation-failed",
        "interpreted Worker install answer is malformed or its deadline elapsed",
      );
    }
    return Object.freeze({
      recordId: value.recordId,
      record: interpreted.record,
      routeAuthority,
      httpAuthority,
      strict: interpretedRecordHasStrictModule(interpreted),
      interpreterInstanceId: value.interpreterInstanceId,
      routeIds: new Set(value.routeIds),
      entryIds: new Set(interpreted.record.entries.map((entry) => entry.entryId)),
      currentUserRouteIds: new Set(value.currentUserRouteIds),
      invocationDeadlineMs: value.invocationDeadlineMs,
    });
  }

  #retireCrashedVersion(
    version: string,
    loaded: LoadedVersion,
    unavailable: ModuleUnavailableError,
    readyReject: (error: unknown) => void,
  ): void {
    if (loaded.dead !== undefined) return;
    loaded.dead = unavailable;
    readyReject(unavailable);
    const invocations = [...loaded.pending.values()];
    const aliases = [...loaded.aliases.keys()];
    for (const invocation of invocations) {
      invocation.settling = true;
      clearInvocationWatchdog(invocation);
    }
    const cleanup = (async () => {
      // A crash revokes new worker calls immediately, but an operation already
      // admitted by the host may have committed a write. Do not expose a
      // retryable request failure until every such operation has settled.
      await this.#drainCapabilityCalls(loaded);
      loaded.control?.close();
      loaded.control = undefined;
      loaded.pending.clear();
      for (const invocation of invocations) invocation.reject(unavailable);
      for (const alias of aliases) {
        if (this.#versions.get(alias) === loaded) this.#versions.delete(alias);
      }
      loaded.aliases.clear();
      await this.#removeGeneration(loaded.moduleRoot);
    })();
    loaded.finalDisposal = cleanup;
    this.#trackCleanup(aliases.length === 0 ? [version] : aliases, cleanup);
    // Program instances lived in this Worker; their pins end with it. Released
    // only now: a released source-image hold may retire the image at once, and
    // that disposal must join the cleanup above instead of starting another.
    this.#releaseProgramRecords(loaded);
    this.#loseProvisional(loaded);
  }

  #trackCleanup(versions: readonly string[], task: Promise<void>): void {
    const guarded = task.catch((error: unknown) => {
      for (const version of versions) this.#recordCleanupFailure(version, error);
    });
    this.#cleanupTasks.set(guarded, new Set(versions));
    void guarded.finally(() => this.#cleanupTasks.delete(guarded));
  }

  #recordCleanupFailure(version: string, error: unknown): void {
    const unavailable =
      error instanceof ModuleUnavailableError
        ? error
        : new ModuleUnavailableError(
            this.#diagnosticVersion(version),
            "worker-crashed",
            `generation cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
    const failures = this.#cleanupFailures.get(version) ?? [];
    failures.push(unavailable);
    this.#cleanupFailures.set(version, failures);
  }

  #throwCleanupFailure(version: string): void {
    const failures = this.#cleanupFailures.get(version);
    if (failures === undefined || failures.length === 0) return;
    this.#cleanupFailures.delete(version);
    if (failures.length === 1) throw failures[0];
    throw new ModuleUnavailableError(
      this.#diagnosticVersion(version),
      "worker-crashed",
      `${failures.length} retired generations failed cleanup; first failure: ${failures[0]!.message}`,
    );
  }

  async #waitForCleanup(version?: string): Promise<void> {
    while (true) {
      const cleanup = [...this.#cleanupTasks]
        .filter(([, cleanupVersions]) => version === undefined || cleanupVersions.has(version))
        .map(([task]) => task);
      if (cleanup.length === 0) return;
      await Promise.all(cleanup);
    }
  }

  #diagnosticVersion(imageKey: string): string {
    return (
      this.#versions.get(imageKey)?.aliases.get(imageKey)?.logicalVersion ??
      this.#logicalVersions.get(imageKey) ??
      imageKey
    );
  }

  async #drainCapabilityCalls(loaded: LoadedVersion): Promise<void> {
    // New calls cannot enter once the worker is dead/draining. Loop rather
    // than snapshot so a message already queued before that fence is included.
    while (loaded.capabilityCalls.size > 0) {
      await Promise.allSettled([...loaded.capabilityCalls]);
    }
  }

  /**
   * The decision {@link prepareProvisional} makes for `input` from its image and record alone, with
   * no Worker, file or state change: `unchanged` (the saved record and server execution: nothing
   * to apply), `in-place`, `current` (in place, and the record and server execution of the
   * provisional update applied now, as a commit compares them), or the refusal the prepare would
   * answer (`#continuityOf`'s `held` reasons; `predecessor-retired` without a live generation
   * serving `savedKey`). Made against the saved state, also while another provisional update is
   * applied; whether the generation is busy is left to the prepare. With `savedRecordId` null (the
   * saved image runs no interpreted record), or a saved record the candidate differs from in an
   * execution difference of {@link GENERATION_DIFFERENCES}, it decides a provisional generation
   * instead ({@link #generationDecision}).
   */
  provisionalDecision(input: {
    readonly provisionalKey: string;
    readonly savedKey: string;
    /** The record the saved image runs; null when it runs none. */
    readonly savedRecordId: string | null;
    readonly serverModules: Readonly<Record<string, string>> | undefined;
    readonly routes: readonly RouteEntry[];
    readonly logicalVersion: string;
    readonly interpreted: InterpretedServerRecord;
    readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
  }): "unchanged" | "in-place" | "current" | "generation" | "advance" | ProvisionalRefusal {
    const refuse = (reason: string, detail: string): ProvisionalRefusal => {
      workCount(`server-host.preview.refused.${reason}`);
      return Object.freeze({ refused: true, reason, detail });
    };
    if (input.savedRecordId === null) return this.#generationDecision(input, refuse);
    const loaded = this.#versions.get(input.savedKey);
    if (!loaded?.aliases.has(input.savedKey))
      return refuse("predecessor-retired", `no live generation serves ${input.savedKey}`);
    if (loaded.interpreted === undefined)
      return refuse("executor", `the saved image ${input.savedKey} runs no interpreted record`);
    const plan = this.#planLoad(
      input.provisionalKey,
      input.serverModules,
      input.routes,
      input.logicalVersion,
      input.interpreted,
      input.selectedArtifact,
      false,
    );
    if (plan.kind === "workerless")
      return refuse("executor", "the candidate has no server execution");
    const continuity = this.#previewContinuity(loaded, input.provisionalKey, plan, input);
    if (continuity.kind === "reuse") return "unchanged";
    if (continuity.kind === "held") return this.#heldOrGeneration(continuity, input, refuse);
    const applied = loaded.provisional;
    return applied?.serverRecord.recordId === input.interpreted.recordId &&
      applied.serverExecutionImageId === plan.serverExecutionImageId
      ? "current"
      : "in-place";
  }

  /**
   * A provisional generation's decision for `input`: `generation` (boot one), `current` (the
   * applied generation's record and server execution), `advance` (an in-place update or schema
   * revision of the applied generation's instance, `#continuityOf` with purpose `preview` against
   * it), or the refusal of {@link #generationPlan}.
   */
  #generationDecision(
    input: GenerationInput,
    refuse: (reason: string, detail: string) => ProvisionalRefusal,
  ): "current" | "generation" | "advance" | ProvisionalRefusal {
    const plan = this.#generationPlan(input, refuse);
    if ("refused" in plan) return plan;
    const applied = this.#provisionalGeneration;
    if (applied === undefined) return "generation";
    if (
      applied.serverRecord.recordId === input.interpreted.recordId &&
      applied.serverExecutionImageId === plan.serverExecutionImageId
    )
      return "current";
    return this.#advanceOf(applied, input, plan) === undefined ? "generation" : "advance";
  }

  /** `update` or `schema` when `input` updates the applied generation's instance in place. */
  #advanceOf(
    generation: ProvisionalGeneration,
    input: GenerationInput,
    plan: Extract<LoadPlan, { readonly kind: "load" }>,
  ): "update" | "schema" | undefined {
    const continuity = this.#previewContinuity(
      generation.loaded,
      input.provisionalKey,
      plan,
      input,
    );
    return continuity.kind === "update" || continuity.kind === "schema"
      ? continuity.kind
      : undefined;
  }

  /**
   * A preview over a saved record held by `continuity`: a difference of
   * {@link GENERATION_DIFFERENCES} takes a provisional generation when {@link #generationPlan}
   * admits one; otherwise, and for every other reason, it holds with the difference.
   */
  #heldOrGeneration(
    continuity: { readonly reason: string; readonly detail: string },
    input: GenerationInput,
    refuse: (reason: string, detail: string) => ProvisionalRefusal,
  ): "current" | "generation" | "advance" | ProvisionalRefusal {
    // Held with the difference itself, naming why no generation was admitted.
    const held = (reason?: string): ProvisionalRefusal =>
      refuse(
        continuity.reason,
        reason === undefined ? continuity.detail : `${continuity.detail}; no generation: ${reason}`,
      );
    return GENERATION_DIFFERENCES.has(continuity.reason)
      ? this.#generationDecision(input, held)
      : held();
  }

  /**
   * Whether `input` boots as a provisional generation, from its image and record alone: its server
   * code must all be interpreted and relaxed (`docs/specs/execution.md`, Provisional image). A
   * candidate with no server execution holds `executor`, an authored module route `route`, an
   * authored ESM server module or ESM-emitted query `esm-module` (ESM previews are deferred), a
   * strict module `strict-record`. HTTP entries, packages and bridges boot with the image.
   */
  #generationPlan(
    input: GenerationInput,
    refuse: (reason: string, detail: string) => ProvisionalRefusal,
  ): Extract<LoadPlan, { readonly kind: "load" }> | ProvisionalRefusal {
    const plan = this.#planLoad(
      input.provisionalKey,
      input.serverModules,
      input.routes,
      input.logicalVersion,
      input.interpreted,
      input.selectedArtifact,
      false,
    );
    if (plan.kind === "workerless")
      return refuse("executor", "the candidate has no server execution");
    // An interpreted record loads only with the admitted selection that names it (`#planLoad`).
    const authored = authoredServerExecutionV1(plan.retainedSelection!.serverExecutionManifest);
    if (authored !== undefined)
      return refuse(authored, `the candidate's ${authored} boots only at its save`);
    if (interpretedRecordHasStrictModule(input.interpreted))
      return refuse("strict-record", "a strict module previews only in place");
    return plan;
  }

  /**
   * `#continuityOf` with purpose `preview`, uncounted, against `loaded`'s saved state: a preview
   * is never re-imported, reset, committed or aborted first, and a missing record holds.
   */
  #previewContinuity(
    loaded: LoadedVersion,
    provisionalKey: string,
    plan: Exclude<LoadPlan, { kind: "workerless" }>,
    target: {
      readonly interpreted: InterpretedServerRecord;
      readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
    },
  ):
    | { readonly kind: "reuse" | "update" | "schema" }
    | { readonly kind: "held"; readonly reason: string; readonly detail: string } {
    const continuity = this.#continuityOf(
      loaded,
      {
        imageKey: provisionalKey,
        serverExecutionImageId: plan.serverExecutionImageId,
        interpreted: target.interpreted,
        selectedArtifact: target.selectedArtifact,
        uiPresent: plan.uiPresent,
        purpose: "preview",
      },
      false,
    );
    if (
      continuity?.kind !== "reuse" &&
      continuity?.kind !== "update" &&
      continuity?.kind !== "schema" &&
      continuity?.kind !== "held"
    )
      throw new Error(`a preview's continuity is never ${continuity?.kind ?? "a new generation"}`);
    return continuity;
  }

  /**
   * Prepare `input.interpreted` as a provisional update of the generation serving `savedKey`,
   * under the provisional image key `provisionalKey` (`docs/specs/execution.md`, In-place
   * interpreted server update). Decided against the saved state with purpose `preview`: only an
   * in-place update qualifies, alone or with a schema revision, whose schema is prepared as a
   * preview revision (no files, no import, no re-import slot). Nothing is held and nothing runs.
   * Refuses at once while the generation holds another update prepared or applying (a save's early
   * candidate included) or another provisional update is applied. `fallback`: the saved image's
   * load inputs, from which an abort that cannot drain rebuilds it. `onEnded`: an end of the
   * applied update the executor starts on its own (never one the host asks for). With
   * `savedRecordId` null the saved image runs no interpreted record, and the candidate boots as a
   * provisional generation instead ({@link #prepareGeneration}); `fallback` is then absent. So does
   * a candidate held by an execution difference of {@link GENERATION_DIFFERENCES}.
   */
  async prepareProvisional(input: {
    readonly provisionalKey: string;
    readonly savedKey: string;
    /** The record the saved image runs; null when it runs none. */
    readonly savedRecordId: string | null;
    readonly serverModules: Readonly<Record<string, string>> | undefined;
    readonly routes: readonly RouteEntry[];
    readonly serverPackages: readonly string[];
    readonly logicalVersion: string;
    readonly interpreted: InterpretedServerRecord;
    readonly selectedArtifact: AdmittedSelectedArtifact | undefined;
    readonly fallback: ProvisionalSavedImage | undefined;
    readonly onEnded: ProvisionalState["onEnded"];
    readonly onCommitted?: ProvisionalState["onCommitted"];
  }): Promise<PreparedProvisional | ProvisionalRefusal> {
    const { provisionalKey, savedKey, interpreted, selectedArtifact } = input;
    const refuse = (reason: string, detail: string, cause?: unknown): ProvisionalRefusal => {
      workCount(`server-host.preview.refused.${reason}`);
      return Object.freeze({
        refused: true,
        reason,
        detail,
        ...(cause === undefined ? {} : { cause }),
      });
    };
    if (this.#versions.has(provisionalKey))
      throw new Error(`the provisional key ${provisionalKey} is in use`);
    if (input.savedRecordId === null) return await this.#prepareGeneration(input, refuse);
    if (input.fallback === undefined)
      throw new Error("an in-place provisional update needs the saved image's load inputs");
    const fallback = input.fallback;
    const loaded = this.#versions.get(savedKey);
    const stopped = (): boolean =>
      loaded!.dead !== undefined || loaded!.draining || loaded!.control === undefined;
    if (!loaded?.aliases.has(savedKey) || loaded.interpreted === undefined || stopped())
      return refuse("predecessor-retired", `no live interpreted generation serves ${savedKey}`);
    if (loaded.provisional !== undefined || this.#previewTurn !== undefined)
      return refuse("provisional-applied", "another provisional update is applied or ending");
    if (
      this.#deciding > 0 ||
      this.#activationsFrom.has(loaded) ||
      loaded.provisionalPrepared !== undefined ||
      loaded.interpretedCandidate !== undefined ||
      loaded.interpretedUpdate !== undefined ||
      loaded.reimportCandidate !== undefined
    )
      return refuse("predecessor-busy", "the generation holds another update prepared or applying");
    const plan = this.#planLoad(
      provisionalKey,
      input.serverModules,
      input.routes,
      input.logicalVersion,
      interpreted,
      selectedArtifact,
      false,
    );
    if (plan.kind === "workerless")
      return refuse("executor", "the candidate has no server execution");
    const continuity = this.#previewContinuity(loaded, provisionalKey, plan, input);
    if (continuity.kind === "held") {
      const decided = this.#heldOrGeneration(continuity, input, refuse);
      return typeof decided === "string" ? await this.#prepareGeneration(input, refuse) : decided;
    }
    // The host applies nothing for an unchanged candidate (`provisionalDecision`).
    if (continuity.kind === "reuse")
      return refuse("reuse", "the candidate is the running record and server execution");
    // From here until apply or discard the candidate is held: an activation's decision supersedes
    // it (`#loadVersion`), waiting for the preparation to settle, and apply then refuses
    // `predecessor-busy`.
    const bindings = this.#reserveBindings(loaded, interpreted);
    let schemaRevision: number | undefined;
    let superseded = false;
    // One discard, whose every caller waits for both Worker round trips: a superseding activation
    // decides only once neither candidate is held.
    let discarding: Promise<void> | undefined;
    const discard = (): Promise<void> =>
      (discarding ??= (async () => {
        if (loaded.provisionalPrepared === tracking) loaded.provisionalPrepared = undefined;
        bindings.release();
        await this.#discardInPlace(loaded, savedKey, interpreted.recordId);
        if (schemaRevision !== undefined)
          await this.#discardReimportRevision(loaded, savedKey, schemaRevision);
      })());
    let preparing: Promise<unknown> = Promise.resolve();
    const tracking = Object.freeze({
      supersede: async (): Promise<void> => {
        superseded = true;
        if (loaded.provisionalPrepared === tracking) loaded.provisionalPrepared = undefined;
        await preparing;
        await discard();
      },
    });
    loaded.provisionalPrepared = tracking;
    const supersededRefusal = (): ProvisionalRefusal =>
      refuse("predecessor-busy", "an activation of the saved image superseded the prepared update");
    const preparation = (async (): Promise<ProvisionalRefusal | undefined> => {
      const prepared = await this.#prepareInterpretedUpdate(loaded, savedKey, interpreted);
      if (superseded) return supersededRefusal();
      if (!prepared.inPlace) return refuse(prepared.reason, prepared.detail);
      if (continuity.kind === "schema") {
        const facts = plan.retainedSelection?.artifact.serverCollectionFacts;
        const revision =
          facts === undefined
            ? "prepare-refused"
            : await this.#prepareSchemaPreview(loaded, savedKey, runtimeCollectionSchema(facts));
        if (typeof revision === "number") schemaRevision = revision;
        if (superseded) return supersededRefusal();
        if (typeof revision !== "number")
          return refuse(`schema-${revision}`, "the candidate's schema could not be prepared");
      }
      return undefined;
    })();
    preparing = preparation.then(
      () => undefined,
      () => undefined,
    );
    let prepareRefusal: ProvisionalRefusal | undefined;
    try {
      prepareRefusal = await preparation;
    } catch (error) {
      await discard();
      throw error;
    }
    if (prepareRefusal !== undefined) {
      await discard();
      return prepareRefusal;
    }
    workCount("server-host.preview.prepared");
    let settled = false;
    return Object.freeze({
      apply: () =>
        this.#inPreviewTurn(async (): Promise<"applied" | ProvisionalRefusal> => {
          if (settled) throw new Error("a prepared provisional update settles once");
          settled = true;
          const dropped = async (
            reason: string,
            detail: string,
            cause?: unknown,
          ): Promise<ProvisionalRefusal> => {
            await discard();
            return refuse(reason, detail, cause);
          };
          if (superseded) {
            await discard();
            return supersededRefusal();
          }
          if (stopped())
            return await dropped("predecessor-retired", "the generation stopped serving");
          if (
            loaded.provisional !== undefined ||
            loaded.interpretedCandidate !== interpreted.recordId ||
            (schemaRevision !== undefined && loaded.reimportCandidate !== schemaRevision)
          )
            return await dropped("predecessor-busy", "the prepared update is no longer held");
          // Applying: an activation now waits for this turn instead of superseding it.
          loaded.provisionalPrepared = undefined;
          const running = loaded.interpreted!;
          // Program calls, activations and updates already running drain with the application's
          // calls; the program door refuses new ones from this turn on.
          const hold = await this.#holdAndDrain(
            loaded,
            interpreted.record.profile.relaxed.activationResources.deadlineMs,
            "server-host.preview",
            () => this.#previewDrained(loaded),
            () => this.#programWork(loaded),
          );
          try {
            // A preview never takes a new generation: nothing is posted.
            if (hold.refused !== undefined) return await dropped("drain-timeout", hold.detail!);
            if (stopped())
              return await dropped("predecessor-retired", "the generation stopped serving");
            let answer:
              | ApplicationProvisionalOutcome
              | { readonly schemaSwap: "failed" }
              | typeof REQUEST_TIMED_OUT;
            try {
              answer = await this.#postProvisionalApply(
                loaded,
                savedKey,
                interpreted,
                schemaRevision,
              );
            } catch (error) {
              // The Worker reverted a throwing or overrunning initializer; the saved record runs.
              if ((error as { code?: unknown } | null)?.code === "KST_SERVER_MODULE_INIT_FAILED")
                return await dropped(
                  "initialization-threw",
                  error instanceof Error ? error.message : String(error),
                  error,
                );
              await discard();
              throw error;
            }
            if (answer === REQUEST_TIMED_OUT)
              return await dropped(
                "drain-timeout",
                `floating work of the running instance still ran after ${this.#tailWaitMs(loaded)} ms`,
              );
            // The Worker applied and failed the swap: it is retired as crashed, and the saved image
            // takes a new generation from the prepare's `fallback` inputs.
            if ("schemaSwap" in answer) {
              const detail = "the preview schema's swap failed";
              await discard();
              try {
                await this.#loadVersion(
                  savedKey,
                  fallback.serverModules,
                  fallback.routes,
                  fallback.serverPackages,
                  fallback.logicalVersion,
                  fallback.interpreted,
                  fallback.selectedArtifact,
                  undefined,
                  false,
                  "activate",
                  interpretedStateReset(
                    "execution-image-changed",
                    interpreted.recordId,
                    fallback.interpreted.recordId,
                    `the preview ${provisionalKey}: ${detail}; the saved image took a new generation`,
                  ),
                );
              } catch (error) {
                return refuse("swap-failed", `${detail}; the saved image did not rebuild`, error);
              }
              return refuse("swap-failed", `${detail}; the saved image took a new generation`);
            }
            if (!answer.applied) return await dropped(answer.reason, answer.detail);
            // The generation stopped while the apply was in flight: nothing is published.
            if (stopped())
              return await dropped("predecessor-retired", "the generation stopped serving");
            // The Worker may have applied: a malformed answer leaves its instance unknown, so the
            // generation is terminated (its exit retires it as crashed).
            const unknownState = (detail: string): never => {
              // Raised before the hold releases: held calls refuse `disposing`.
              loaded.draining = true;
              void loaded.worker.terminate().catch(() => undefined);
              throw new ModuleUnavailableError(loaded.logicalVersion, "activation-failed", detail);
            };
            let next: ApplicationInterpretedRecord;
            try {
              next = this.#interpretedRecordOf(
                loaded,
                interpreted,
                answer.answer,
                false,
                interpretedHttpAuthorityOf(selectedArtifact),
              );
            } catch {
              return unknownState("interpreted Worker provisional answer is malformed");
            }
            if (next.interpreterInstanceId !== running.interpreterInstanceId)
              unknownState("interpreted provisional update answered another interpreter instance");
            // Set in the answer's turn: held calls resume against it.
            const saved = Object.freeze({
              interpreted: running,
              execution: loaded.execution,
              interpretedBindings: loaded.interpretedBindings,
            });
            loaded.interpreted = next;
            // The Worker runs its module table under the preview revision (same image, version and
            // descriptor), with the candidate's schema.
            if (schemaRevision !== undefined)
              loaded.execution = Object.freeze({ ...saved.execution, revision: schemaRevision });
            loaded.provisional = {
              imageKey: provisionalKey,
              savedKey,
              serverRecord: interpreted,
              serverExecutionImageId: plan.serverExecutionImageId,
              bindings,
              schemaRevision,
              saved,
              fallback,
              onEnded: input.onEnded,
              onCommitted: input.onCommitted,
              ending: false,
              committing: undefined,
            };
            loaded.aliases.set(
              provisionalKey,
              Object.freeze({
                logicalVersion: input.logicalVersion,
                dispositionKind: "updated",
                revision: loaded.execution.revision,
                executionImage: aliasExecutionImage(loaded.execution, loaded.reimportRevision),
                ...(selectedArtifact === undefined ? {} : { selectedArtifact }),
                currentUserRouteIds: plan.currentUserRouteIds,
                interpretedRoutes: next.routeAuthority,
                interpretedHttp: next.httpAuthority,
                provisional: "applied",
              }),
            );
            this.#versions.set(provisionalKey, loaded);
            this.#logicalVersions.set(provisionalKey, input.logicalVersion);
            workCount("server-host.preview.applied");
            workMark("server-host.preview.apply", {
              imageId: provisionalKey,
              instanceId: loaded.instanceId,
              recordId: interpreted.recordId,
              revision: loaded.execution.revision,
            });
            return "applied";
          } finally {
            hold.release();
          }
        }),
      discard: async (): Promise<void> => {
        if (settled) return;
        settled = true;
        await discard();
      },
    });
  }

  /**
   * {@link prepareProvisional} over a saved image that runs no interpreted record: the candidate
   * boots as a new generation under `provisionalKey` by the path every new generation takes
   * (`#bootGeneration`, its permit and `ready`, `#installInterpreted`), on the spare when one is
   * ready, so the preview runs what its save would boot. The Worker reads the candidate's own
   * release image (its selection), and nothing names the generation until `apply()` registers it
   * under the key alone: never under a release image, so no `latest()`, serving entry or program
   * payload sees it. `discard()`, a refusal and every end dispose it (Worker terminated, directory
   * removed) and ask for a spare again.
   *
   * Over an applied generation, a candidate its instance takes in place ({@link #advanceOf})
   * advances it instead: the update and any schema revision (a re-import slot) prepare in its
   * Worker, and `apply()` publishes them ({@link #publishInPlace}) under `provisionalKey`, which
   * becomes the generation's key in the apply's turn; the previous key's calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED and
   * no `onEnded` fires. Every refusal (the updater's, a drain timeout, KST_SERVER_MODULE_INIT_FAILED) leaves the
   * generation applied under its key; `discard()` discards the prepared parts.
   *
   * An activation that decides before `apply()` supersedes either (`predecessor-busy`).
   */
  async #prepareGeneration(
    input: Parameters<ModuleExecutor["prepareProvisional"]>[0],
    refuse: (reason: string, detail: string, cause?: unknown) => ProvisionalRefusal,
  ): Promise<PreparedProvisional | ProvisionalRefusal> {
    const { provisionalKey, savedKey, interpreted, selectedArtifact } = input;
    if (this.#generationPrepared !== undefined || this.#previewTurn !== undefined)
      return refuse("provisional-applied", "another provisional update is applied or ending");
    if (this.#deciding > 0)
      return refuse("predecessor-busy", "an activation is deciding against the saved image");
    const plan = this.#generationPlan(input, refuse);
    if ("refused" in plan) return plan;
    const generation = this.#provisionalGeneration;
    const advance =
      generation?.committing === undefined && generation !== undefined
        ? this.#advanceOf(generation, input, plan)
        : undefined;
    if (generation !== undefined && advance === undefined)
      return refuse("provisional-applied", "another provisional generation is applied");
    const lost = (loaded: LoadedVersion): boolean =>
      loaded.dead !== undefined ||
      loaded.draining ||
      loaded.control === undefined ||
      (generation !== undefined &&
        (this.#provisionalGeneration !== generation || generation.committing !== undefined));
    if (
      generation !== undefined &&
      (lost(generation.loaded) ||
        generation.loaded.interpretedCandidate !== undefined ||
        generation.loaded.interpretedUpdate !== undefined ||
        generation.loaded.reimportCandidate !== undefined)
    )
      return refuse("predecessor-busy", "the provisional generation cannot take an update now");
    const threw = (error: unknown): ProvisionalRefusal =>
      refuse("initialization-threw", error instanceof Error ? error.message : String(error), error);
    let booted: BootedGeneration | undefined;
    let parts: Pick<InPlaceCandidate, "bindings" | "schema"> | undefined;
    let superseded = false;
    let discarding: Promise<void> | undefined;
    const discard = (): Promise<void> =>
      (discarding ??= (async () => {
        if (this.#generationPrepared === tracking) this.#generationPrepared = undefined;
        if (generation !== undefined) {
          if (parts === undefined) return;
          const { loaded, imageKey } = generation;
          parts.bindings.release();
          await this.#discardInPlace(loaded, imageKey, interpreted.recordId);
          if (parts.schema !== undefined)
            await this.#discardReimportRevision(loaded, imageKey, parts.schema.revision);
          return;
        }
        workCount("server-host.preview.generation.disposed");
        try {
          await booted?.abandon();
        } finally {
          this.#wantSpare();
        }
      })());
    let preparing: Promise<unknown> = Promise.resolve();
    const tracking = Object.freeze({
      supersede: async (): Promise<void> => {
        superseded = true;
        if (this.#generationPrepared === tracking) this.#generationPrepared = undefined;
        await preparing;
        await discard();
      },
    });
    this.#generationPrepared = tracking;
    const supersededRefusal = (): ProvisionalRefusal =>
      refuse("predecessor-busy", "an activation superseded the prepared generation");
    const preparation = (async (): Promise<ProvisionalRefusal | undefined> => {
      if (generation !== undefined) {
        const prepared = await this.#prepareInPlaceOn(
          generation.loaded,
          generation.imageKey,
          advance!,
          { ...input, releaseImageId: selectedArtifact!.releaseImageId },
          plan,
        );
        if (!("bindings" in prepared))
          return refuse(prepared.reason, prepared.repair.params.detail);
        parts = prepared;
        return undefined;
      }
      this.#spareHolds++;
      try {
        booted = await this.#bootGeneration(
          {
            imageKey: provisionalKey,
            releaseImageId: selectedArtifact!.releaseImageId,
            logicalVersion: input.logicalVersion,
            serverModules: input.serverModules,
            serverPackages: input.serverPackages,
            selectedArtifact,
            interpreted,
            stateReset: undefined,
            plan,
          },
          false,
        );
        await booted.ready;
        if (booted.loaded.dead !== undefined) throw booted.loaded.dead;
        booted.loaded.interpreted = await this.#installInterpreted(
          booted.loaded,
          provisionalKey,
          interpreted,
          plan.interpretedQueryProducers,
          interpretedHttpAuthorityOf(selectedArtifact),
        );
      } finally {
        this.#spareHolds--;
      }
      return undefined;
    })();
    preparing = preparation.then(
      () => undefined,
      () => undefined,
    );
    let refusal: ProvisionalRefusal | undefined;
    try {
      refusal = await preparation;
    } catch (error) {
      await discard();
      // A throwing or overrunning initializer of the candidate: it would throw at its save too.
      if ((error as { code?: unknown } | null)?.code === "KST_SERVER_MODULE_INIT_FAILED")
        return threw(error);
      // An environment apply ended the boot: the candidate applies afresh over the new generation.
      if (booted !== undefined && booted.loaded.environmentEpoch !== this.#environmentEpoch)
        return supersededRefusal();
      throw error;
    }
    if (refusal !== undefined || superseded) {
      await discard();
      return refusal ?? supersededRefusal();
    }
    workCount("server-host.preview.prepared");
    const loaded = generation?.loaded ?? booted!.loaded;
    let settled = false;
    return Object.freeze({
      apply: () =>
        this.#inPreviewTurn(async (): Promise<"applied" | ProvisionalRefusal> => {
          if (settled) throw new Error("a prepared provisional update settles once");
          settled = true;
          if (superseded) {
            await discard();
            return supersededRefusal();
          }
          if (
            lost(loaded) ||
            (generation !== undefined && loaded.interpretedCandidate !== interpreted.recordId)
          ) {
            await discard();
            return refuse("generation-lost", "the provisional generation stopped before its apply");
          }
          if (this.#generationPrepared === tracking) this.#generationPrepared = undefined;
          const next = {
            imageKey: provisionalKey,
            serverRecord: interpreted,
            serverExecutionImageId: plan.serverExecutionImageId,
            onEnded: input.onEnded,
            onCommitted: input.onCommitted,
          };
          if (generation === undefined) {
            // Registered under the key alone, as a provisional alias: program payloads skip it.
            markProvisional(loaded, provisionalKey, "applied");
            this.#unregistered.delete(loaded);
            this.#versions.set(provisionalKey, loaded);
            this.#logicalVersions.set(provisionalKey, input.logicalVersion);
            this.#provisionalGeneration = {
              ...next,
              savedKey,
              loaded,
              ending: false,
              committing: undefined,
            };
            // The spare it took boots again after this settle.
            this.#wantSpare();
          } else {
            const { bindings } = parts!;
            try {
              await this.#publishInPlace(
                Object.freeze({
                  kind: "in-place",
                  loaded,
                  hostImageKey: generation.imageKey,
                  imageKey: provisionalKey,
                  logicalVersion: input.logicalVersion,
                  interpreted,
                  selectedArtifact,
                  currentUserRouteIds: plan.currentUserRouteIds,
                  ...parts!,
                  applied: (): void => {
                    markProvisional(loaded, generation.imageKey, "aborted");
                    markProvisional(loaded, provisionalKey, "applied");
                    if (this.#provisionalGeneration === generation)
                      this.#provisionalGeneration = { ...generation, ...next };
                  },
                  // A fallback publishes nothing: the generation runs on under its key.
                  fallback: (reset: InterpretedStateReset) =>
                    Promise.reject(Object.assign(new Error("advance refused"), { reset })),
                }),
              );
            } catch (error) {
              const { reset } = error as { reset?: InterpretedStateReset };
              if (reset !== undefined) return refuse(reset.reason, reset.repair.params.detail);
              if ((error as { code?: unknown } | null)?.code === "KST_SERVER_MODULE_INIT_FAILED")
                return threw(error);
              throw error;
            } finally {
              if (loaded.interpretedBindings !== bindings) bindings.release();
            }
          }
          workCount("server-host.preview.applied");
          workCount(
            `server-host.preview.generation.${generation === undefined ? "applied" : "advanced"}`,
          );
          workMark("server-host.preview.apply", {
            imageId: provisionalKey,
            instanceId: loaded.instanceId,
            recordId: interpreted.recordId,
            revision: loaded.execution.revision,
          });
          return "applied";
        }),
      discard: async (): Promise<void> => {
        if (settled) return;
        settled = true;
        await discard();
      },
    });
  }

  /**
   * End the provisional generation `generation`: its key stops being applied and its calls refuse
   * KST_SERVER_OPERATION_IDENTITY_REFUSED until the key is disposed (`disposeVersion`), and the generation is disposed (its
   * running calls drain within `disposeWaitMs`; Worker terminated, directory removed). Nothing
   * drains back and no fallback runs: the saved image has no instance. A spare is asked for again.
   * `activationImageKey`: the end an activation of that image (or, with `reason` `environment`, an
   * environment apply over that saved image) starts, reported through `onEnded(key, reason)`.
   * Resolves when the disposal settles; a disposal fault surfaces at the key's disposal.
   */
  #endProvisionalGeneration(
    generation: ProvisionalGeneration,
    activationImageKey?: string,
    reason: Exclude<ProvisionalEndReason, "worker-lost"> = "activation",
  ): Promise<void> {
    generation.ending = true;
    if (this.#provisionalGeneration === generation) this.#provisionalGeneration = undefined;
    const { loaded, imageKey } = generation;
    markProvisional(loaded, imageKey, "aborted");
    if (activationImageKey !== undefined) notifyEnded(generation, reason, activationImageKey);
    workCount("server-host.preview.generation.disposed");
    this.#wantSpare();
    if (loaded.dead === undefined) loaded.finalDisposal ??= this.#disposeLoaded(imageKey, loaded);
    return (loaded.finalDisposal ?? Promise.resolve()).then(
      () => undefined,
      () => undefined,
    );
  }

  /**
   * Abort the provisional update applied under `provisionalKey`: the saved record runs again in
   * place, with the state 2.1's abort restores (`docs/specs/execution.md`, In-place interpreted
   * server update). When the generation cannot abort in place (a streaming body, a drain timeout,
   * a refused, failed or unanswered abort) it is retired whole and the saved image takes a new
   * generation from the prepare's `fallback` inputs, with KST_SERVER_STATE_RESET `drain-timeout`; that is this
   * answer, and `onEnded` fires for neither. An unknown, already ended or committed key answers
   * `aborted`; an abort requested while an equal save's commit is decided waits for its publish or
   * discard. The provisional key's calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED until it is disposed (`disposeVersion`).
   */
  async abortProvisional(provisionalKey: string): Promise<ProvisionalAbortOutcome> {
    for (;;) {
      // An equal save's commit decided and not yet published or discarded runs first; once it has
      // committed, the key is no longer applied and the abort does nothing.
      const generation =
        this.#provisionalGeneration?.imageKey === provisionalKey
          ? this.#provisionalGeneration
          : undefined;
      const committing =
        this.#versions.get(provisionalKey)?.provisional?.committing ?? generation?.committing;
      if (committing !== undefined) {
        await committing;
        continue;
      }
      // A provisional generation is disposed: ended in a preview turn, its Worker after it.
      if (this.#provisionalGeneration?.imageKey === provisionalKey) {
        // Boxed: an async callback returning the disposal would await it inside the turn.
        const ended = await this.#inPreviewTurn(async () => {
          const generation = this.#provisionalGeneration;
          return generation?.imageKey === provisionalKey
            ? { disposal: this.#endProvisionalGeneration(generation) }
            : undefined;
        });
        await ended?.disposal;
        return Object.freeze({ kind: "aborted" });
      }
      const outcome = await this.#abortProvisionalTurn(provisionalKey);
      if (outcome !== undefined) return outcome;
    }
  }

  /** {@link abortProvisional} in a preview turn; undefined when a commit was decided meanwhile. */
  async #abortProvisionalTurn(
    provisionalKey: string,
  ): Promise<ProvisionalAbortOutcome | undefined> {
    return await this.#inPreviewTurn(async (): Promise<ProvisionalAbortOutcome | undefined> => {
      const loaded = this.#versions.get(provisionalKey);
      const provisional = loaded?.provisional;
      if (provisional?.imageKey !== provisionalKey) return Object.freeze({ kind: "aborted" });
      if (provisional.committing !== undefined) return undefined;
      const ended = await this.#endProvisional(loaded!, undefined);
      if (ended.kind === "aborted") return ended;
      const disposition = await this.#bootFresh(
        { ...provisional.fallback, imageKey: provisional.savedKey },
        "activate",
        ended.stateReset,
      );
      return Object.freeze({ kind: "fallback", reason: ended.reason, disposition });
    });
  }

  async invoke(
    version: string,
    id: string,
    args: readonly unknown[],
    options: InvokeOptions,
  ): Promise<unknown> {
    const linked = this.#versions.get(version)?.interpreted?.routeIds.has(id) === true;
    const result = await this.#beginInvocation(
      version,
      {
        type: "invoke",
        id,
        args,
        event: options.event,
        ...(options.immediate === undefined ? {} : { immediate: options.immediate }),
        ...(options.query === undefined ? {} : { query: options.query }),
      },
      options,
    );
    return linked && isLinkedInvocationResult(result) ? result.value : result;
  }

  /** Invoke an admitted NF route and retain the worker's exact meters. */
  async invokeLinked(
    version: string,
    id: string,
    args: readonly unknown[],
    options: InvokeOptions,
  ): Promise<NfInvocationResult> {
    if (workObserved()) {
      const key = `${version}\0${id}`;
      if (!FIRST_LINKED_INVOKES.has(key)) {
        FIRST_LINKED_INVOKES.add(key);
        workMark("server-host.linked-invoke-first", { version, id });
      }
    }
    const loaded = this.#versions.get(version);
    const alias = loaded?.aliases.get(version);
    if (loaded === undefined) {
      throw new ModuleUnavailableError(
        this.#diagnosticVersion(version),
        "version-not-loaded",
        "version worker is not loaded",
      );
    }
    if (alias === undefined) {
      throw new ModuleUnavailableError(
        this.#diagnosticVersion(version),
        "version-not-loaded",
        "full-image alias is not loaded",
      );
    }
    if (
      loaded.interpreted?.routeIds.has(id) !== true &&
      alias.interpretedRoutes?.has(id) !== true
    ) {
      throw new ModuleUnavailableError(
        alias.logicalVersion,
        "route-not-loaded",
        "route is not an admitted interpreted route",
      );
    }
    const nativeArguments: NativeInvocationArgument[] = [];
    const cloneableArgs = args.map((value, index) => {
      if (value instanceof FormData) {
        const entries: Array<readonly [string, string]> = [];
        for (const [name, entry] of value) {
          if (typeof entry !== "string") {
            throw new ModuleUnavailableError(
              alias.logicalVersion,
              "route-not-loaded",
              "native FormData files are not admitted",
            );
          }
          entries.push([name, entry]);
        }
        nativeArguments.push({ index, kind: "form-data", entries });
        return null;
      }
      if (value instanceof URLSearchParams) {
        nativeArguments.push({
          index,
          kind: "url-search-params",
          entries: [...value],
        });
        return null;
      }
      return value;
    });
    const result = await this.#beginInvocation(
      version,
      {
        type: "invoke",
        id,
        args: cloneableArgs,
        event: options.event,
        ...(nativeArguments.length === 0 ? {} : { nativeArguments }),
        ...(options.immediate === undefined ? {} : { immediate: options.immediate }),
        ...(options.query === undefined ? {} : { query: options.query }),
      },
      options,
    );
    if (!isLinkedInvocationResult(result)) {
      throw new ModuleUnavailableError(
        alias.logicalVersion,
        "route-not-loaded",
        "linked worker returned no invocation meters",
      );
    }
    return result;
  }

  /**
   * Run one HTTP entry of the loaded image. The Worker resolves the
   * handler by entry id from the roster it loaded at boot; an id outside that roster is a coded
   * transport fault. This resolves with the response head once the handler returned: status,
   * header pairs (each `Set-Cookie` its own pair) and its body, with no body for `HEAD`. A complete
   * body of at most one chunk crosses inline with the head; a larger or unfinished one streams by
   * credit ({@link ModuleHttpBody}). Capability calls in flight when the handler returns settle
   * before this resolves; later ones refuse.
   */
  async invokeHttpEntry(
    version: string,
    invocation: ModuleHttpEntryInvocation,
    options: Pick<
      InvokeOptions,
      "capabilityCall" | "currentUser" | "access" | "insertPreparation"
    > & {
      /** The client's request signal: an abort before the head aborts the handler's `request.signal`. */
      readonly requestSignal?: AbortSignal;
    } = {},
  ): Promise<ModuleHttpEntryResponse> {
    // An interpreted entry's invocation frame reads this clock; no journal replays an HTTP entry.
    return (await this.#beginInvocation(
      version,
      { type: "http-entry", ...invocation },
      { ...options, nowMs: Date.now() },
    )) as ModuleHttpEntryResponse;
  }

  /**
   * Admit, qualify and initialize one program's server projection from
   * its server successor message, inside the live Worker that serves its source
   * image, reusing that Worker's exact compiled namespaces. The message carries the record and the
   * units its `basis` lacks; `binding.server` names the source image, the accepted selector and the
   * program revision and activation. The host never links, encodes or hashes the record. The
   * source image stays immutable. The activation gets its own module cells and lifetime and pins
   * the generation until {@link retireProgram}; its entries are published only after
   * initialization succeeds. A failed candidate is disposed without retiring the source image's modules or
   * another activation.
   *
   * The message is parsed once (KST_EXECUTION_UNIT_UNDECODABLE). Its `basis` must be null or a record this executor holds
   * (KST_SERVER_SUCCESSOR_BASIS_MISMATCH `program`, naming the record staged last so the issuer can resend against it), and the
   * received plus held units must cover the record (KST_HISTORY_INTEGRITY_FAILED). Neither refusal spends the
   * activation id. The activation id is then recorded before anything else, so a reused id refuses
   * (KST_PROGRAM_SERVER_BINDING_REFUSED `activation-reused`) without reaching the Worker, also after a failed attempt.
   * Refusals: KST_PROGRAM_SERVER_BINDING_REFUSED–KST_PROGRAM_EXTERNAL_BINDING_MISSING and KST_EXECUTION_PROFILE_UNSUPPORTED from admission (KST_EXECUTION_UNIT_UNDECODABLE `malformed` at `units` for an
   * inconsistent view, KST_ADMISSION_ARTIFACT_MISMATCH only for a forged handle), KST_PROGRAM_ACTIVATION_NOT_STARTED when no live generation
   * serves the source image, KST_PROGRAM_SERVER_INIT_FAILED when initialization throws or exceeds the activation
   * deadline, KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED for a construct the server runtime does not execute.
   */
  async activateProgram(successorBytes: Uint8Array): Promise<ProgramServerActivation> {
    this.#programDoor();
    const parsed = parseProgramSuccessor(successorBytes);
    const { activationId } = parsed.program;
    if (this.#programActivationIds.has(activationId)) {
      throw executorRefusal(
        new ProgramServerBindingError(
          programServerBindingDiagnostic("activation-reused", "activationId"),
        ),
      );
    }
    if (parsed.basis !== null && this.#programUnits.record(parsed.basis) === undefined) {
      throw executorRefusal(
        new InterpretedPredecessorMismatchError(
          "program",
          parsed.basis,
          this.#programUnits.latest(),
        ),
      );
    }
    let interpreted: InterpretedServerRecord;
    try {
      this.#programUnits.put(parsed.recordId, parsed.record, parsed.units, activationId);
      interpreted = this.#programUnits.installable(parsed.recordId)!;
    } catch (error) {
      throw codedSuccessorError(error);
    }
    this.#programActivationIds.add(activationId);
    const binding = programBindingOf(parsed);
    const imageKey: string = binding.sourceReleaseImageId;
    const unavailable = (
      reason: ProgramServerActivationUnavailableReason,
      detail: string,
    ): Error => {
      // Every such refusal ends this attempt before it binds: its staged record is not held for it.
      this.#programUnits.release(activationId);
      return new ProgramServerRuntimeError(
        programActivationUnavailable(reason, activationId, imageKey),
        detail,
      );
    };
    if (this.#contextMode === "explicit-browser") {
      throw unavailable(
        "executor-unsupported",
        "the browser executor has no program server runtime",
      );
    }
    if (this.#programClosed)
      throw unavailable("source-image-retiring", "the executor is shutting down");
    const present = this.#versions.get(imageKey);
    const workerless = present === undefined ? this.#workerless.get(imageKey) : undefined;
    if (workerless === undefined && (present === undefined || !present.aliases.has(imageKey))) {
      throw unavailable(
        "source-image-not-loaded",
        "no live Worker serves the successor's source image",
      );
    }
    const admissibleOn = (loaded: LoadedVersion): boolean =>
      loaded.dead === undefined &&
      !loaded.draining &&
      loaded.control !== undefined &&
      this.#versions.get(imageKey) === loaded &&
      loaded.aliases.has(imageKey);
    if (present !== undefined && !admissibleOn(present)) {
      throw unavailable("source-image-retiring", "the source image's Worker is retiring");
    }
    // The hold is taken before anything can await, so the serving state cannot
    // retire the source image while the activation starts or lives. Ending the
    // record also ends its hold on the record's units.
    let releaseHold = (): void => undefined;
    if (this.#holdProgramSource !== undefined) {
      const hold = this.#holdProgramSource(imageKey);
      if (hold === undefined) {
        throw unavailable(
          "source-image-not-loaded",
          "the serving state takes no hold on the successor's source image",
        );
      }
      releaseHold = () => hold.release();
    }
    // The record's binding reservation, taken when the activation is sent to the Worker.
    let bindings: BindingReservation | undefined;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.#programUnits.release(activationId);
      releaseHold();
      bindings?.release();
    };
    // A rekey to another alias of the generation swaps the record's one hold.
    const moveHold = (next: () => void): void => {
      if (released) {
        next();
        return;
      }
      const previous = releaseHold;
      releaseHold = next;
      previous();
    };
    const moveBindings = (next: BindingReservation): void => {
      if (released) {
        next.release();
        return;
      }
      const previous = bindings;
      bindings = next;
      previous?.release();
    };
    const starting = (async () => {
      // Held, so the image cannot retire while its Worker starts.
      const loaded = present ?? (await this.#startWorkerless(imageKey, workerless!, unavailable));
      return this.#activateProgramHeld({
        interpreted,
        binding,
        loaded,
        imageKey,
        admissible: () => admissibleOn(loaded),
        unavailable,
        release,
        moveHold,
        moveBindings,
      });
    })();
    this.#programStarting.add(starting);
    try {
      return await starting;
    } catch (error) {
      release();
      throw error;
    } finally {
      this.#programStarting.delete(starting);
    }
  }

  /** Start the Worker of an image loaded without one, once for concurrent activations. */
  async #startWorkerless(
    imageKey: string,
    start: () => Promise<unknown>,
    unavailable: (reason: ProgramServerActivationUnavailableReason, detail: string) => Error,
  ): Promise<LoadedVersion> {
    let starting = this.#workerStarts.get(imageKey);
    if (starting === undefined) {
      starting = start()
        .then(() => undefined)
        .finally(() => this.#workerStarts.delete(imageKey));
      this.#workerStarts.set(imageKey, starting);
    }
    try {
      await starting;
    } catch (error) {
      throw unavailable(
        "source-image-not-loaded",
        `the source image's Worker did not start: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const loaded = this.#versions.get(imageKey);
    if (loaded === undefined || !loaded.aliases.has(imageKey)) {
      throw unavailable(
        "source-image-not-loaded",
        "no live Worker serves the envelope's source image",
      );
    }
    return loaded;
  }

  /** {@link activateProgram} once the source-image hold is taken; the caller releases it on failure. */
  async #activateProgramHeld(input: {
    readonly interpreted: InterpretedServerRecord;
    readonly binding: ProgramServerActivationBinding;
    readonly loaded: LoadedVersion;
    readonly imageKey: string;
    readonly admissible: () => boolean;
    readonly unavailable: (
      reason: ProgramServerActivationUnavailableReason,
      detail: string,
    ) => Error;
    readonly release: () => void;
    readonly moveHold: (next: () => void) => void;
    readonly moveBindings: (next: BindingReservation) => void;
  }): Promise<ProgramServerActivation> {
    const {
      interpreted: serverRecord,
      binding,
      loaded,
      imageKey,
      admissible,
      unavailable,
      release,
      moveHold,
      moveBindings,
    } = input;
    const { activationId, programRevisionId } = binding;
    const { activationResources, invocationResources } = serverRecord.record.profile.relaxed;
    await this.#ensureInterpreterRuntime(loaded);
    // An in-place update's apply may still wait for tails in the Worker, and a schema revision
    // swaps after it: posted now, the activation would bind the predecessor's schema module. The
    // Worker judges it after the update instead; nothing awaits between this and the post.
    while (loaded.interpretedUpdate !== undefined) await loaded.interpretedUpdate;
    if (!admissible())
      throw unavailable("source-image-retiring", "the source image's Worker is retiring");
    // The activation id is spent; the caller releases the staged record and the hold.
    this.#programDoor();

    const flags = new Int32Array(new SharedArrayBuffer(8));
    const deadlineRefusal = (): Error =>
      new ProgramServerRuntimeError(
        programInitializationFailed("deadline-exceeded", activationId, programRevisionId, null),
        `Program activation exceeded deadlineMs=${activationResources.deadlineMs}`,
      );
    workCount("server-host.program-install.posted-units", serverRecord.units.length);
    // Released with the hold when the attempt fails or the record ends.
    moveBindings(this.#reserveBindings(loaded, serverRecord));
    const pending: ProgramPending = {
      kind: "activate",
      activationId,
      deadlineMs: activationResources.deadlineMs,
      flags,
      started: false,
    };
    // A server preview's drain cancelled it through the same flag: the cancel's own settle (the
    // Worker's deadline refusal, or a publication the parent refuses) is KST_PREVIEW_BLOCKS_DATA_ACCESS; another failure
    // passes through.
    const cancelledRefusal = (cause?: unknown): unknown =>
      pending.previewCancelled === undefined
        ? Object.assign(deadlineRefusal(), cause === undefined ? {} : { cause })
        : cause === undefined ||
            codedAs(cause, "KST_PROGRAM_SERVER_INIT_FAILED", "deadline-exceeded")
          ? programPreviewRefusal(pending.previewCancelled === "environment", cause)
          : cause;
    let published: unknown;
    try {
      published = await this.#programRequest(
        loaded,
        imageKey,
        {
          type: "program-activate",
          recordId: serverRecord.recordId,
          record: serverRecord.record,
          units: serverRecord.units,
          binding,
          // The real alias set: images this generation serves under
          // unchanged-execution correspondence, each with the execution revision it was admitted
          // under. Nothing else aliases.
          aliases: aliasRowsOf(loaded),
          serverExecutionImageId: loaded.execution.serverExecutionImageId,
          flags: flags.buffer,
        },
        pending,
      );
    } catch (error) {
      if (Atomics.load(flags, 0) !== 0) throw cancelledRefusal(error);
      throw error;
    }
    const discard = (): void => {
      if (loaded.dead !== undefined || loaded.control === undefined) return;
      void this.#programRequest(
        loaded,
        imageKey,
        { type: "program-retire", activationId },
        {
          kind: "retire",
          activationId,
          started: true,
        },
      ).catch(() => undefined);
    };
    // The Worker checks the deadline before publishing; this closes the race
    // with a deadline that fired while the result crossed back.
    if (Atomics.load(flags, 0) !== 0) {
      discard();
      throw cancelledRefusal();
    }
    const value = published as {
      readonly activationId?: unknown;
      readonly recordId?: unknown;
      readonly instanceId?: unknown;
      readonly entryIds?: unknown;
      readonly querySourceIds?: unknown;
      readonly binding?: unknown;
      readonly pinnedReleaseImageId?: unknown;
    } | null;
    if (
      typeof value !== "object" ||
      value === null ||
      value.activationId !== activationId ||
      value.recordId !== serverRecord.recordId ||
      typeof value.instanceId !== "string" ||
      value.instanceId.length === 0 ||
      !Array.isArray(value.entryIds) ||
      value.entryIds.some((entryId) => typeof entryId !== "string") ||
      new Set(value.entryIds).size !== value.entryIds.length ||
      !Array.isArray(value.querySourceIds) ||
      JSON.stringify(value.querySourceIds) !==
        JSON.stringify(binding.querySources.map((row) => row.querySourceId)) ||
      (value.binding !== "exact" && value.binding !== "unchanged-execution-alias") ||
      typeof value.pinnedReleaseImageId !== "string"
    ) {
      discard();
      throw new ModuleUnavailableError(
        loaded.logicalVersion,
        "activation-failed",
        "Program Worker activation descriptor is malformed",
      );
    }
    if (!admissible()) {
      discard();
      throw unavailable(
        "source-image-retiring",
        "the source image's Worker began retiring during activation",
      );
    }
    const entryIds = Object.freeze([...(value.entryIds as string[])]);
    const record: ProgramActivationRecord = {
      activationId,
      sourceReleaseImageId: imageKey,
      programInstanceId: value.instanceId,
      pinnedReleaseImageId: value.pinnedReleaseImageId,
      binding: value.binding,
      programRevisionId,
      recordId: serverRecord.recordId,
      entryIds: new Set(entryIds),
      nativeQuerySources: new Map(
        binding.querySources.map((source) => [source.querySourceId, source]),
      ),
      nativeQueries: new Set(),
      supersededEntryIds: new Set(),
      invocationDeadlineMs: invocationResources.deadlineMs,
      release,
      moveHold,
      moveBindings,
      state: "live",
      retirement: undefined,
      update: undefined,
    };
    loaded.program.set(activationId, record);
    this.#programActivations.set(activationId, { loaded, record });
    this.#programUnits.bind(activationId, serverRecord.recordId);
    return programActivationOf(record);
  }

  /**
   * Update a live program activation in place to a target revision's server
   * successor message.
   * Its binding names the live activation's id and source image,
   * and its `basis` must be the record the activation runs (KST_SERVER_SUCCESSOR_BASIS_MISMATCH `program`,
   * naming that record); the target's profile must equal the activation's.
   * The activation keeps its id, instance and pin. A binding naming another
   * image is accepted only when that image is an unchanged-execution alias of
   * the activation's own generation (the generation serves it and is not
   * draining): the update then rekeys the activation to it. The
   * target image is held before the drain (KST_PROGRAM_ACTIVATION_NOT_STARTED `source-image-not-loaded`
   * when the serving state takes no hold); success moves the activation's
   * image, binding and hold to it, then releases the previous image's hold,
   * and any refusal releases the target's. The revision may be unchanged.
   *
   * New invocations of the activation wait while the update is pending, and
   * the update waits until the activation's running invocations settled (each
   * is bounded by its invocation deadline). The Worker then admits and
   * qualifies the target against the same pinned image, as activation does,
   * and applies the declaration diff: unchanged declarations keep their cells
   * and values; changed ones are rebound or re-evaluated; added modules
   * initialize and dropped ones retire at commit. So every call runs
   * exactly one revision. After success the activation publishes the target's
   * entries; an entry only an earlier revision published refuses KST_PROGRAM_DISPATCH_REFUSED
   * `superseded-entry`.
   *
   * Refusals leave the activation running its revision with its state:
   * KST_PROGRAM_DISPATCH_REFUSED for an activation that is not live, KST_EXECUTION_UNIT_UNDECODABLE for a malformed
   * message, KST_SERVER_SUCCESSOR_BASIS_MISMATCH for another basis, KST_HISTORY_INTEGRITY_FAILED for units neither carried nor
   * held, admission's KST_EXECUTION_PROFILE_UNSUPPORTED/KST_PROGRAM_SERVER_BINDING_REFUSED–KST_PROGRAM_EXTERNAL_BINDING_MISSING (KST_EXECUTION_UNIT_UNDECODABLE `malformed` at `units`
   * for an inconsistent view, KST_ADMISSION_ARTIFACT_MISMATCH only for a forged handle), KST_PROGRAM_SERVER_CONSTRUCT_UNSUPPORTED, KST_PROGRAM_SERVER_UPDATE_REFUSED
   * when the update cannot apply in place (an image that is not an alias of
   * the activation's generation, another profile, a target module that is not
   * a root file, a different roster or module statement, another update in
   * progress), and KST_PROGRAM_SERVER_INIT_FAILED when the target's re-evaluation (or an added
   * module's initialization) threw or missed the activation deadline and every
   * change reverted in place.
   */
  async updateProgram(successorBytes: Uint8Array): Promise<ProgramServerActivation> {
    this.#programDoor();
    const parsed = parseProgramSuccessor(successorBytes);
    const binding = programBindingOf(parsed);
    const { activationId } = binding;
    const entry = this.#programActivations.get(activationId);
    const notLive = (): Error =>
      new ProgramServerRuntimeError(
        programDispatchRefused(
          this.#programActivationIds.has(activationId)
            ? this.#retiredReason(activationId)
            : "unknown-activation",
          activationId,
          null,
        ),
        "Program activation is not live",
      );
    if (entry === undefined) throw notLive();
    const { loaded, record } = entry;
    const live = (): boolean =>
      record.state === "live" &&
      loaded.dead === undefined &&
      loaded.control !== undefined &&
      !loaded.programFenced &&
      this.#programActivations.get(activationId)?.record === record;
    if (!live()) throw notLive();
    const refused = (reason: ProgramServerUpdateRefusalReason, detail: string): Error =>
      new ProgramServerRuntimeError(
        programUpdateRefused(reason, activationId, detail),
        `Program activation update refused (${reason}): ${detail}`,
      );
    if (record.update !== undefined) throw refused("update-in-progress", binding.programRevisionId);
    // Another image is accepted only as an unchanged-execution alias of this same generation:
    // the update then rekeys the activation to it in place.
    const imageKey = binding.sourceReleaseImageId;
    const rekey = imageKey !== record.sourceReleaseImageId;
    const aliasOfGeneration = (): boolean =>
      this.#versions.get(imageKey) === loaded && loaded.aliases.has(imageKey) && !loaded.draining;
    if (rekey && !aliasOfGeneration()) throw refused("image-mismatch", imageKey);
    // The issuer computed the target against the record this activation runs.
    if (parsed.basis !== record.recordId) {
      throw executorRefusal(
        new InterpretedPredecessorMismatchError("program", parsed.basis, record.recordId),
      );
    }
    let interpreted: InterpretedServerRecord;
    try {
      this.#programUnits.put(parsed.recordId, parsed.record, parsed.units, activationId);
      interpreted = this.#programUnits.installable(parsed.recordId)!;
    } catch (error) {
      throw codedSuccessorError(error);
    }
    // A rekey holds the target image before anything awaits; success moves the record's one hold
    // to it, any refusal releases it.
    let targetHold: (() => void) | undefined;
    if (rekey && this.#holdProgramSource !== undefined) {
      const hold = this.#holdProgramSource(imageKey);
      if (hold === undefined) {
        throw new ProgramServerRuntimeError(
          programActivationUnavailable("source-image-not-loaded", activationId, imageKey),
          "the serving state takes no hold on the target's source image",
        );
      }
      let released = false;
      targetHold = () => {
        if (released) return;
        released = true;
        hold.release();
      };
    }
    // The target record's binding reservation, taken when the update is sent; success makes it the
    // record's, any refusal releases it.
    let targetBindings: BindingReservation | undefined;
    const deadlineMs = interpreted.record.profile.relaxed.activationResources.deadlineMs;
    const updating = (async (): Promise<ProgramServerActivation> => {
      // Drain: every call already posted runs wholly on the running revision.
      const own = [...loaded.pending.values()]
        .filter(
          (pending) =>
            pending.program?.kind === "invoke" && pending.program.activationId === activationId,
        )
        .map((pending) => pending.promise.catch(() => undefined));
      workCount("server-host.program-update");
      workCount("server-host.program-update.in-flight-invokes", own.length);
      workCount("server-host.program-update.in-flight-native-queries", record.nativeQueries.size);
      if (own.length + record.nativeQueries.size > 0)
        workCount("server-host.program-update.drain-needed");
      own.push(...[...record.nativeQueries].map((pending) => pending.work.catch(() => undefined)));
      if (own.length > 0) {
        let drainTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.all(own),
            new Promise<never>((_resolve, reject) => {
              drainTimer = setTimeout(() => {
                workCount("server-host.program-update.drain-timeout");
                reject(refused("invocation-in-flight", binding.programRevisionId));
              }, deadlineMs);
              drainTimer.unref?.();
            }),
          ]);
        } finally {
          if (drainTimer !== undefined) clearTimeout(drainTimer);
        }
      }
      if (!live()) throw notLive();
      if (rekey && !aliasOfGeneration()) throw refused("image-mismatch", imageKey);
      this.#programDoor();
      const flags = new Int32Array(new SharedArrayBuffer(8));
      const pending: ProgramPending = {
        kind: "update",
        activationId,
        deadlineMs,
        flags,
        started: false,
      };
      const reserved = this.#reserveBindings(loaded, interpreted);
      targetBindings = reserved;
      // The Worker's answer is authoritative: it refuses a missed deadline itself
      // (KST_PROGRAM_SERVER_INIT_FAILED) after reverting, and a result means the target committed. A
      // refusal after the activation retired meanwhile names the retirement.
      // The Worker first lets floating work of the drained calls end, each by its invocation
      // deadline; a handshake that does not arrive by then refuses as the drain does, and the late
      // handshake is refused, so the Worker never applies after the refusal.
      let published: unknown;
      try {
        published = await this.#programRequest(
          loaded,
          record.sourceReleaseImageId,
          {
            type: "program-update",
            activationId,
            recordId: interpreted.recordId,
            record: interpreted.record,
            units: interpreted.units,
            binding,
            aliases: aliasRowsOf(loaded),
            serverExecutionImageId: loaded.execution.serverExecutionImageId,
            flags: flags.buffer,
          },
          pending,
          { timeoutMs: record.invocationDeadlineMs + this.#watchdogGraceMs },
        );
      } catch (error) {
        if (!live()) throw Object.assign(notLive(), { cause: error });
        // The Worker reverted it at a server preview's cancel (its KST_PROGRAM_SERVER_INIT_FAILED deadline refusal).
        if (
          pending.previewCancelled !== undefined &&
          codedAs(error, "KST_PROGRAM_SERVER_INIT_FAILED", "deadline-exceeded")
        )
          throw programPreviewRefusal(pending.previewCancelled === "environment", error);
        throw error;
      }
      if (published === REQUEST_TIMED_OUT) {
        if (pending.previewCancelled !== undefined)
          throw programPreviewRefusal(pending.previewCancelled === "environment");
        workCount("server-host.program-update.drain-timeout");
        throw refused("invocation-in-flight", binding.programRevisionId);
      }
      const value = published as {
        readonly activationId?: unknown;
        readonly programRevisionId?: unknown;
        readonly recordId?: unknown;
        readonly entryIds?: unknown;
        readonly querySourceIds?: unknown;
        readonly sourceReleaseImageId?: unknown;
        readonly binding?: unknown;
      } | null;
      if (
        typeof value !== "object" ||
        value === null ||
        value.activationId !== activationId ||
        value.programRevisionId !== binding.programRevisionId ||
        value.recordId !== interpreted.recordId ||
        value.sourceReleaseImageId !== imageKey ||
        (value.binding !== "exact" && value.binding !== "unchanged-execution-alias") ||
        !Array.isArray(value.entryIds) ||
        value.entryIds.some((entryId) => typeof entryId !== "string") ||
        new Set(value.entryIds).size !== value.entryIds.length ||
        !Array.isArray(value.querySourceIds) ||
        JSON.stringify(value.querySourceIds) !==
          JSON.stringify(binding.querySources.map((source) => source.querySourceId))
      ) {
        // The Worker's instance state is unknown: retire it rather than dispatch against a guess.
        // It may have committed the target, so the target's reservation lasts until the record
        // ended.
        targetBindings = undefined;
        void this.retireProgram(activationId)
          .catch(() => undefined)
          .finally(() => reserved.release());
        throw new ModuleUnavailableError(
          loaded.logicalVersion,
          "activation-failed",
          "Program Worker update descriptor is malformed",
        );
      }
      const next = new Set(value.entryIds as string[]);
      for (const entryId of record.entryIds)
        if (!next.has(entryId)) record.supersededEntryIds.add(entryId);
      for (const entryId of next) record.supersededEntryIds.delete(entryId);
      record.entryIds = next;
      record.nativeQuerySources = new Map(
        binding.querySources.map((source) => [source.querySourceId, source]),
      );
      record.programRevisionId = binding.programRevisionId;
      record.recordId = interpreted.recordId;
      this.#programUnits.bind(activationId, interpreted.recordId);
      targetBindings = undefined;
      record.moveBindings(reserved);
      if (rekey) {
        // The target image is held first, then the previous image's hold ends.
        record.sourceReleaseImageId = imageKey;
        record.binding = value.binding as ProgramActivationRecord["binding"];
        const moved = targetHold ?? ((): void => undefined);
        targetHold = undefined;
        record.moveHold(moved);
      }
      return programActivationOf(record);
    })();
    record.update = updating;
    try {
      return await updating;
    } finally {
      record.update = undefined;
      targetHold?.();
      targetBindings?.release();
    }
  }

  /**
   * Invoke one published entry of a live program activation. Dispatch is only
   * by the host-issued `(activationId, entryId)`: no name search, route or
   * executor fallback. An unknown, retired or stale activation or entry
   * refuses KST_PROGRAM_DISPATCH_REFUSED before reaching the Worker. An invocation still awaiting a
   * host Promise settles in the Worker at its invocation deadline (KST_SERVER_DEADLINE_EXCEEDED) or
   * when its activation retires (KST_PROGRAM_DISPATCH_REFUSED `abandoned-in-flight`: it already
   * ran, unlike every other KST_PROGRAM_DISPATCH_REFUSED, which refuses before dispatch), so neither
   * retires the shared Worker.
   */
  async invokeProgram(
    activationId: string,
    entryId: string,
    args: readonly unknown[],
    options: ProgramInvokeOptions,
  ): Promise<NfInvocationResult> {
    this.#programDoor();
    const dispatch = (reason: ProgramServerDispatchReason, detail: string): Error =>
      new ProgramServerRuntimeError(programDispatchRefused(reason, activationId, entryId), detail);
    // A call arriving while an in-place update is pending runs after it, on
    // whichever revision the activation then runs; nothing below awaits
    // before the request is posted, so no update can start in between.
    for (
      let pending = this.#programActivations.get(activationId)?.record.update;
      pending !== undefined;
    ) {
      await pending.catch(() => undefined);
      pending = this.#programActivations.get(activationId)?.record.update;
    }
    this.#programDoor();
    const entry = this.#programActivations.get(activationId);
    if (entry === undefined) {
      throw this.#programActivationIds.has(activationId)
        ? dispatch(this.#retiredReason(activationId), "Program activation is no longer live")
        : dispatch("unknown-activation", "Program activation was never admitted by this executor");
    }
    const { loaded, record } = entry;
    if (
      record.state !== "live" ||
      loaded.dead !== undefined ||
      loaded.control === undefined ||
      loaded.programFenced
    ) {
      throw dispatch(
        this.#retiredReason(activationId),
        "Program activation is retiring or its Worker retired",
      );
    }
    if (!record.entryIds.has(entryId)) {
      throw record.supersededEntryIds.has(entryId)
        ? dispatch(
            "superseded-entry",
            `an in-place update of the program activation replaced entry ${entryId}`,
          )
        : dispatch("unknown-entry", `Program activation publishes no entry ${entryId}`);
    }
    const nowMs = typeof options.nowMs === "function" ? options.nowMs() : options.nowMs;
    if (typeof nowMs !== "number" || !Number.isFinite(nowMs)) {
      throw new ModuleUnavailableError(
        loaded.logicalVersion,
        "route-not-loaded",
        "Program invocation requires recorded nowMs",
      );
    }
    const encodedArgs = encodeTransportTuple(args);
    if (!encodedArgs.ok)
      throw new ProgramServerRuntimeError(
        programValueNotJson(
          "argument-not-json",
          activationId,
          entryId,
          operationTransportPathOf(encodedArgs.failure.path),
        ),
        `Program call argument transport refused: ${encodedArgs.failure.reason}`,
      );
    const cancelFlag = new Int32Array(new SharedArrayBuffer(4));
    const pending: ProgramPending = { kind: "invoke", activationId, started: true };
    const request = this.#programRequest(
      loaded,
      record.sourceReleaseImageId,
      {
        type: "program-invoke",
        activationId,
        entryId,
        encodedArgs: encodedArgs.encoded,
        nowMs,
        ...(options.requestId === undefined ? {} : { hostRequestId: options.requestId }),
        ...(options.insertPreparation === undefined
          ? {}
          : { insertPreparation: options.insertPreparation }),
        ...(Object.prototype.hasOwnProperty.call(options, "currentUser")
          ? { currentUser: currentUserOf(options.currentUser ?? null) }
          : {}),
        ...(options.access === undefined ? {} : { access: options.access }),
        cancelFlag: cancelFlag.buffer,
      },
      pending,
      {
        semanticDeadlineMs: record.invocationDeadlineMs,
        cancelFlag,
        ...(options.capabilityCall === undefined ? {} : { capabilityCall: options.capabilityCall }),
      },
    );
    // Cancelled by a server preview's drain: the cancel's KST_SERVER_DEADLINE_EXCEEDED settle answers KST_PREVIEW_BLOCKS_DATA_ACCESS (another
    // failure passes through), and the host's application transaction for the call rolls back on
    // the rejection.
    const result = await request.catch((error: unknown) => {
      throw pending.previewCancelled !== undefined && codedAs(error, "KST_SERVER_DEADLINE_EXCEEDED")
        ? programPreviewRefusal(pending.previewCancelled === "environment", error)
        : error;
    });
    if (!isLinkedInvocationResult(result)) {
      throw new ModuleUnavailableError(
        loaded.logicalVersion,
        "route-not-loaded",
        "Program Worker returned no invocation meters",
      );
    }
    return result;
  }

  /** Resolve a query source only from the live activation's admitted revision.
   * The call is held across a successor update and retirement exactly like a
   * program entry invocation, although its handler belongs to the application image.
   */
  async invokeProgramNativeQuery<T>(
    activationId: string,
    querySourceId: string,
    args: readonly unknown[],
    options: ProgramInvokeOptions,
    call: (
      source: ProgramNativeQuerySource,
      sourceReleaseImageId: string,
      nowMs: number,
      signal: AbortSignal,
    ) => Promise<T>,
  ): Promise<T> {
    this.#programDoor();
    const dispatch = (reason: ProgramServerDispatchReason, detail: string): Error =>
      new ProgramServerRuntimeError(
        programDispatchRefused(reason, activationId, { querySourceId }),
        detail,
      );
    for (
      let pending = this.#programActivations.get(activationId)?.record.update;
      pending !== undefined;
    ) {
      await pending.catch(() => undefined);
      pending = this.#programActivations.get(activationId)?.record.update;
    }
    this.#programDoor();
    const entry = this.#programActivations.get(activationId);
    if (entry === undefined) {
      throw dispatch(
        this.#programActivationIds.has(activationId)
          ? this.#retiredReason(activationId)
          : "unknown-activation",
        "Program activation is not live",
      );
    }
    const { loaded, record } = entry;
    if (
      record.state !== "live" ||
      loaded.dead !== undefined ||
      loaded.control === undefined ||
      loaded.programFenced
    ) {
      throw dispatch(
        this.#retiredReason(activationId),
        "Program activation is retiring or its Worker retired",
      );
    }
    const source = record.nativeQuerySources.get(querySourceId);
    if (source === undefined)
      throw dispatch(
        "unknown-entry",
        `Program activation publishes no query source ${querySourceId}`,
      );
    const nowMs = typeof options.nowMs === "function" ? options.nowMs() : options.nowMs;
    if (!Number.isFinite(nowMs)) {
      throw new ModuleUnavailableError(
        loaded.logicalVersion,
        "route-not-loaded",
        "Program query requires recorded nowMs",
      );
    }
    const encodedArgs = encodeTransportTuple(args);
    if (!encodedArgs.ok)
      throw new ProgramServerRuntimeError(
        programValueNotJson(
          "argument-not-json",
          activationId,
          { querySourceId },
          operationTransportPathOf(encodedArgs.failure.path),
        ),
        `Program query argument transport refused: ${encodedArgs.failure.reason}`,
      );
    const abort = new AbortController();
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const work = Promise.resolve().then(() => {
      if (
        record.state !== "live" ||
        this.#programActivations.get(activationId)?.record !== record
      ) {
        throw dispatch(
          "retired-activation",
          "Program query retired before its application handler started",
        );
      }
      // A server preview's apply that began since: its handler would meet the apply's hold.
      this.#programDoor();
      // A handler held by the apply's hold refuses as a saved-alias call (KST_SERVER_OPERATION_IDENTITY_REFUSED): the preview,
      // not the client, is why it did not run.
      return call(source, record.sourceReleaseImageId, nowMs, abort.signal).catch(
        (error: unknown) => {
          throw (codedAs(error, "KST_SERVER_OPERATION_IDENTITY_REFUSED") ||
            codedAs(error, "KST_SERVER_OPERATION_INPUT_REFUSED")) &&
            this.#serverPreviewHolds()
            ? programPreviewRefusal(this.#environmentTurn, error)
            : error;
        },
      );
    });
    const held = Object.freeze({ work, abort: () => abort.abort() });
    record.nativeQueries.add(held);
    void work.then(
      () => record.nativeQueries.delete(held),
      () => record.nativeQueries.delete(held),
    );
    const running = Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        deadlineTimer = setTimeout(() => {
          abort.abort();
          reject(invocationDeadlineError(record.invocationDeadlineMs));
        }, record.invocationDeadlineMs);
        deadlineTimer.unref?.();
      }),
    ]);
    try {
      const value = await running;
      if (
        record.state !== "live" ||
        this.#programActivations.get(activationId)?.record !== record
      ) {
        throw dispatch(
          "abandoned-in-flight",
          "Program query ran but its activation retired before the result settled",
        );
      }
      return value;
    } catch (error) {
      if (
        record.state !== "live" ||
        this.#programActivations.get(activationId)?.record !== record
      ) {
        throw dispatch(
          "abandoned-in-flight",
          "Program query outcome is unknown after activation retirement",
        );
      }
      throw error;
    } finally {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
    }
  }

  /**
   * Retire one program activation: refuse new calls, let its own in-flight
   * invocations drain (bounded by the disposal wait), dispose its instance in
   * the Worker and release its pin. The source image, its namespaces and every
   * other activation stay. Idempotent while the activation is retiring; a
   * retired or unknown id refuses KST_PROGRAM_DISPATCH_REFUSED.
   *
   * `reason: "pin-width-shed"` marks a retirement the host made to free a
   * live-pin slot for a publication: the activation's later calls, and calls
   * pending when it is disposed, refuse KST_PROGRAM_DISPATCH_REFUSED `pin-width-shed` instead of
   * `retired-activation`, so its owner can tell it from its own retirement.
   */
  async retireProgram(
    activationId: string,
    options: { readonly reason?: "pin-width-shed" } = {},
  ): Promise<void> {
    const entry = this.#programActivations.get(activationId);
    if (entry === undefined) {
      const reason = this.#programActivationIds.has(activationId)
        ? this.#retiredReason(activationId)
        : "unknown-activation";
      throw new ProgramServerRuntimeError(
        programDispatchRefused(reason, activationId, null),
        "Program activation is not live",
      );
    }
    const { loaded, record } = entry;
    if (options.reason === "pin-width-shed" && record.retirement === undefined) {
      this.#shedActivationIds.add(activationId);
    }
    record.state = "retiring";
    record.retirement ??= (async () => {
      // An update still draining sees the retirement and refuses once the
      // disposal below settles the calls it waits for; one already posted to
      // the Worker is waited for like a call.
      const own = [...loaded.pending.values()]
        .filter(
          (pending) =>
            (pending.program?.kind === "invoke" || pending.program?.kind === "update") &&
            pending.program.activationId === activationId,
        )
        .map((pending) => pending.promise.catch(() => undefined));
      own.push(...[...record.nativeQueries].map((pending) => pending.work.catch(() => undefined)));
      if (own.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all(own),
          new Promise<void>((resolveTimeout) => {
            timer = setTimeout(resolveTimeout, this.#disposeWaitMs);
            timer.unref?.();
          }),
        ]);
        if (timer !== undefined) clearTimeout(timer);
      }
      for (const pending of record.nativeQueries) pending.abort();
      try {
        if (loaded.dead === undefined && loaded.control !== undefined) {
          await this.#programRequest(
            loaded,
            record.sourceReleaseImageId,
            {
              type: "program-retire",
              activationId,
              reason: this.#retiredReason(activationId),
            },
            { kind: "retire", activationId, started: true },
          );
        }
      } catch {
        // Only a Worker that is gone fails this request; its instances went with it.
      } finally {
        if (this.#programActivations.get(activationId)?.record === record) {
          this.#programActivations.delete(activationId);
        }
        if (loaded.program.get(activationId) === record) loaded.program.delete(activationId);
        loaded.programChanged?.();
        record.release();
      }
    })();
    await record.retirement;
  }

  /**
   * The Worker is waiting on the activation's deadline handshake; arm it and
   * acknowledge. Every packet is answered, refusals included, so the Worker
   * never waits forever.
   */
  #startProgramActivation(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "program-activation-start" }>,
  ): void {
    const invocation = loaded.pending.get(packet.requestId);
    const program = invocation?.program;
    const flags =
      program?.flags ??
      (packet.flags instanceof SharedArrayBuffer && packet.flags.byteLength >= 8
        ? new Int32Array(packet.flags, 0, 2)
        : undefined);
    // Without shared cells there is no waiting Worker to wake.
    if (flags === undefined) return;
    if (
      invocation === undefined ||
      program === undefined ||
      program.flags === undefined ||
      invocation.settling ||
      (program.kind !== "activate" && program.kind !== "update") ||
      program.started ||
      packet.deadlineMs !== program.deadlineMs
    ) {
      Atomics.store(flags, 1, 2);
      Atomics.notify(flags, 1);
      return;
    }
    program.started = true;
    // A request bounded until its handshake (`timeoutMs`) is now bounded by its deadline.
    if (invocation.semanticDeadlineTimer !== undefined)
      clearTimeout(invocation.semanticDeadlineTimer);
    const cancel = (): void => {
      Atomics.store(flags, 0, 1);
    };
    if (packet.deadlineMs === 0) cancel();
    else {
      invocation.semanticDeadlineTimer = setTimeout(cancel, packet.deadlineMs);
      invocation.semanticDeadlineTimer.unref?.();
    }
    // A Worker blocked past the deadline cannot report it; the parent watchdog
    // retires the generation, as for a blocked invocation.
    const watchdogBaseMs = Math.max(this.#deadlineMs, packet.deadlineMs);
    invocation.watchdogDeadlineMs = watchdogBaseMs;
    invocation.watchdogTimer = setTimeout(() => {
      this.#retireWatchdogExpiredVersion(invocation.imageKey, loaded, packet.requestId);
    }, watchdogBaseMs + this.#watchdogGraceMs);
    invocation.watchdogTimer.unref?.();
    Atomics.store(flags, 1, 1);
    Atomics.notify(flags, 1);
  }

  /**
   * The Worker retired one activation after one of its callables refused with
   * no host caller to receive it. Release only that activation's record and
   * pin; the generation and every other activation keep serving.
   */
  #faultProgramActivation(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "program-activation-fault" }>,
  ): void {
    const entry = this.#programActivations.get(packet.activationId);
    if (entry === undefined || entry.loaded !== loaded) return;
    entry.record.state = "retiring";
    this.#programActivations.delete(packet.activationId);
    loaded.program.delete(packet.activationId);
    loaded.programChanged?.();
    entry.record.release();
    this.#onProgramFault?.(
      Object.freeze({ activationId: packet.activationId, error: errorFromWire(packet.error) }),
    );
  }

  /** Post one program request to `loaded`'s Worker and settle it through the pending table. */
  #programRequest(
    loaded: LoadedVersion,
    imageKey: string,
    message: Readonly<Record<string, unknown>>,
    program: ProgramPending,
    options: {
      readonly semanticDeadlineMs?: number;
      readonly cancelFlag?: Int32Array;
      readonly capabilityCall?: ModuleCapabilityCall;
      /**
       * Instead of the watchdog, which retires a Worker that does not answer: after `timeoutMs`
       * the request resolves {@link REQUEST_TIMED_OUT} and is forgotten, and the Worker keeps
       * serving. For work that awaits without blocking the Worker (a re-import's module loads). An
       * activation or update is bounded so only until its deadline handshake, which a forgotten
       * request refuses.
       */
      readonly timeoutMs?: number;
    } = {},
  ): Promise<unknown> {
    const requestId = this.#nextRequestId++;
    let resolveRequest!: (value: unknown) => void;
    let rejectRequest!: (error: unknown) => void;
    const promise = new Promise<unknown>((resolveValue, rejectValue) => {
      resolveRequest = resolveValue;
      rejectRequest = rejectValue;
    });
    const invocation: PendingInvocation = {
      imageKey,
      capabilityCall: options.capabilityCall,
      capabilityCalls: new Set(),
      promise,
      resolve: resolveRequest,
      reject: rejectRequest,
      watchdogTimer: undefined,
      semanticDeadlineTimer: undefined,
      detachAbort: undefined,
      watchdogDeadlineMs: this.#deadlineMs,
      settling: false,
      cancelFlag: options.cancelFlag,
      linked: program.kind === "invoke",
      program,
    };
    loaded.pending.set(requestId, invocation);
    try {
      if (loaded.control === undefined)
        throw new Error("private worker control port is unavailable");
      // An activation or update arms its watchdog at the deadline handshake, before any
      // module import; other requests arm it now.
      const timeoutMs = options.timeoutMs;
      if (timeoutMs !== undefined) {
        invocation.semanticDeadlineTimer = setTimeout(() => {
          if (loaded.pending.get(requestId) !== invocation || invocation.settling) return;
          invocation.settling = true;
          loaded.pending.delete(requestId);
          resolveRequest(REQUEST_TIMED_OUT);
        }, timeoutMs);
        invocation.semanticDeadlineTimer.unref?.();
      } else if (program.kind !== "activate" && program.kind !== "update") {
        const watchdogBaseMs = Math.max(this.#deadlineMs, options.semanticDeadlineMs ?? 0);
        invocation.watchdogDeadlineMs = watchdogBaseMs;
        invocation.watchdogTimer = setTimeout(() => {
          this.#retireWatchdogExpiredVersion(imageKey, loaded, requestId);
        }, watchdogBaseMs + this.#watchdogGraceMs);
        invocation.watchdogTimer.unref?.();
      }
      loaded.control.postMessage({ ...message, requestId });
      const cancelFlag = options.cancelFlag;
      const semanticDeadlineMs = options.semanticDeadlineMs;
      if (semanticDeadlineMs !== undefined && cancelFlag !== undefined) {
        // At the semantic deadline the cell stops interpreted evaluation, and
        // the cancel settles an invocation awaiting a host Promise in the
        // Worker (KST_SERVER_DEADLINE_EXCEEDED). The watchdog then fires only for a Worker that is
        // blocked synchronously, which only terminating it can stop.
        invocation.semanticDeadlineTimer = setTimeout(() => {
          Atomics.store(cancelFlag, 0, CANCELLED_AT_DEADLINE);
          try {
            loaded.control?.postMessage({
              type: "program-cancel",
              requestId,
              deadlineMs: semanticDeadlineMs,
            });
          } catch {
            // The generation is closing; its disposal settles the request.
          }
        }, semanticDeadlineMs);
        invocation.semanticDeadlineTimer.unref?.();
      }
    } catch (error) {
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(requestId);
      rejectRequest(
        new ModuleUnavailableError(
          loaded.logicalVersion,
          "route-not-loaded",
          `Program request could not cross the worker boundary: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    return promise;
  }

  async #beginInvocation(
    version: string,
    message:
      | {
          readonly type: "invoke";
          readonly id: string;
          readonly args: readonly unknown[];
          readonly nativeArguments?: readonly NativeInvocationArgument[];
          readonly event: ModuleRequestEvent;
          readonly immediate?: true;
          readonly query?: string;
        }
      | ({ readonly type: "http-entry" } & ModuleHttpEntryInvocation),
    options: Pick<
      InvokeOptions,
      | "capabilityCall"
      | "currentUser"
      | "access"
      | "nowMs"
      | "requestId"
      | "signal"
      | "insertPreparation"
      | "onResponse"
    > & { readonly routeId?: string; readonly requestSignal?: AbortSignal },
  ): Promise<unknown> {
    const loaded = this.#versions.get(version);
    const alias = loaded?.aliases.get(version);
    if (loaded === undefined) {
      throw new ModuleUnavailableError(
        this.#diagnosticVersion(version),
        "version-not-loaded",
        "version worker is not loaded",
      );
    }
    if (alias === undefined) {
      throw new ModuleUnavailableError(
        this.#diagnosticVersion(version),
        "version-not-loaded",
        "full-image alias is not loaded",
      );
    }
    // An aborted provisional key's contract is gone: its calls run nothing, also once its
    // provisional generation is disposed.
    if (alias.provisional === "aborted") throw staleCallRefusal(message);
    if (loaded.dead !== undefined) throw loaded.dead;
    if (loaded.draining) {
      throw new ModuleUnavailableError(
        alias.logicalVersion,
        "disposing",
        "version worker is draining",
      );
    }
    // An interpreted HTTP entry is a record entry of the generation's record (HTTP entry ids never
    // collide with route ids), admitted under this image's entry row.
    const admittedHttp =
      message.type === "http-entry" &&
      (alias.interpretedHttp?.has(message.entryId) === true ||
        loaded.interpreted?.entryIds.has(message.entryId) === true);
    if (
      admittedHttp ||
      (message.type === "invoke" &&
        (alias.interpretedRoutes?.has(message.id) === true ||
          loaded.interpreted?.routeIds.has(message.id) === true))
    ) {
      // An interpreted call waits for an in-place update of its generation, then runs
      // on the instance the generation runs. No await separates the checks below from the
      // registration the next update's drain sees.
      while (loaded.interpretedUpdate !== undefined) await loaded.interpretedUpdate;
      if (loaded.dead !== undefined) throw loaded.dead;
      if (loaded.draining) {
        throw new ModuleUnavailableError(
          alias.logicalVersion,
          "disposing",
          "version worker is draining",
        );
      }
      // A call held by an abort's hold under the provisional key never runs saved code under the
      // preview's contract.
      if (loaded.aliases.get(version)?.provisional === "aborted") throw staleCallRefusal(message);
      // While a provisional update is applied the instance runs the candidate's code, and any other
      // alias's per-image tables read and write the real tables: only the provisional key runs.
      if (loaded.provisional !== undefined && loaded.provisional.imageKey !== version) {
        workCount("server-host.preview.saved-alias-refused");
        throw staleCallRefusal(message);
      }
      // Admitted under this image's route row: it runs only if the running record serves that
      // route with the same authority. Otherwise it refuses as a stale client does after a flip.
      const admitted =
        message.type === "invoke" ? alias.interpretedRoutes?.get(message.id) : undefined;
      if (
        message.type === "invoke" &&
        admitted !== undefined &&
        loaded.interpreted?.routeAuthority.get(message.id) !== admitted
      ) {
        throw executorRefusal(staleInterpretedRouteError(message.id));
      }
      // An HTTP entry runs only if the running record, after any update, serves it with the
      // authority the host matched it under (its transaction and capability checks read that).
      if (
        message.type === "http-entry" &&
        alias.interpretedHttp?.get(message.entryId) !==
          loaded.interpreted?.httpAuthority.get(message.entryId)
      ) {
        throw executorRefusal(staleInterpretedHttpEntryError(message.method, message.path));
      }
    }
    const interpretedHttp =
      message.type === "http-entry" && loaded.interpreted?.entryIds.has(message.entryId) === true;
    const requestId = this.#nextRequestId++;
    let resolveInvocation!: (value: unknown) => void;
    let rejectInvocation!: (error: unknown) => void;
    const promise = new Promise<unknown>((resolveValue, rejectValue) => {
      resolveInvocation = resolveValue;
      rejectInvocation = rejectValue;
    });
    loaded.pending.set(requestId, {
      imageKey: version,
      capabilityCall: options.capabilityCall,
      capabilityCalls: new Set(),
      promise,
      resolve: resolveInvocation,
      reject: rejectInvocation,
      watchdogTimer: undefined,
      semanticDeadlineTimer: undefined,
      detachAbort: undefined,
      watchdogDeadlineMs: this.#deadlineMs,
      settling: false,
      cancelFlag: undefined,
      linked:
        interpretedHttp ||
        (message.type === "invoke" && loaded.interpreted?.routeIds.has(message.id) === true),
      ...(options.onResponse === undefined ? {} : { onResponse: options.onResponse }),
      call: message,
    });
    try {
      await loaded.ready;
    } catch (error) {
      loaded.pending.delete(requestId);
      rejectInvocation(error);
      return promise;
    }
    const invocation = loaded.pending.get(requestId);
    if (invocation === undefined) return promise;
    try {
      if (loaded.control === undefined) {
        throw new Error("private worker control port is unavailable");
      }
      const routeId = message.type === "invoke" ? message.id : options.routeId;
      const linked =
        interpretedHttp ||
        (message.type === "invoke" && loaded.interpreted?.routeIds.has(message.id) === true);
      if (linked && (typeof options.nowMs !== "number" || !Number.isFinite(options.nowMs))) {
        throw new ModuleUnavailableError(
          alias.logicalVersion,
          "route-not-loaded",
          "linked invocation requires recorded nowMs",
        );
      }
      const linkedDeadlineMs = linked ? loaded.interpreted?.invocationDeadlineMs : undefined;
      if (linked && linkedDeadlineMs === undefined) {
        throw new ModuleUnavailableError(
          alias.logicalVersion,
          "route-not-loaded",
          "linked invocation has no committed semantic deadline",
        );
      }
      const watchdogBaseMs =
        linkedDeadlineMs === undefined
          ? this.#deadlineMs
          : Math.max(this.#deadlineMs, linkedDeadlineMs);
      invocation.watchdogDeadlineMs = watchdogBaseMs;
      invocation.watchdogTimer = setTimeout(() => {
        this.#retireWatchdogExpiredVersion(version, loaded, requestId);
      }, watchdogBaseMs + this.#watchdogGraceMs);
      invocation.watchdogTimer.unref?.();
      const carriesCurrentUser =
        // An HTTP entry is anonymous: the host passes `currentUser: null` exactly when the entry's
        // capability imports name `karst/auth`.
        (message.type === "http-entry" &&
          Object.prototype.hasOwnProperty.call(options, "currentUser")) ||
        (routeId !== undefined &&
          alias.currentUserRouteIds.has(routeId) &&
          Object.prototype.hasOwnProperty.call(options, "currentUser")) ||
        (linked &&
          routeId !== undefined &&
          loaded.interpreted?.currentUserRouteIds.has(routeId) === true &&
          Object.prototype.hasOwnProperty.call(options, "currentUser"));
      const cancelFlag = linked ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
      if (cancelFlag !== undefined) invocation.cancelFlag = cancelFlag;
      loaded.control.postMessage({
        ...message,
        requestId,
        revision: alias.revision,
        queryBindings: selectedArtifactQueryBindingsForInvocation(alias.selectedArtifact),
        ...(options.requestId === undefined ? {} : { hostRequestId: options.requestId }),
        ...(linked
          ? {
              nowMs: options.nowMs,
              ...(cancelFlag === undefined ? {} : { cancelFlag: cancelFlag.buffer }),
            }
          : {}),
        ...(carriesCurrentUser
          ? {
              currentUser:
                options.currentUser === null
                  ? null
                  : {
                      id: options.currentUser!.id,
                      name: options.currentUser!.name,
                      email: options.currentUser!.email,
                    },
            }
          : {}),
        ...(options.access === undefined ? {} : { access: options.access }),
        ...(options.insertPreparation === undefined
          ? {}
          : { insertPreparation: options.insertPreparation }),
      });
      if (linked) {
        // At the semantic deadline the cancel also carries `deadlineMs`: the
        // Worker then settles an invocation awaiting a host Promise (KST_SERVER_DEADLINE_EXCEEDED)
        // instead of leaving it to the watchdog. A caller abort only cancels.
        const onAbort = (deadlineMs?: number): void => {
          if (cancelFlag !== undefined)
            Atomics.store(cancelFlag, 0, deadlineMs === undefined ? 1 : CANCELLED_AT_DEADLINE);
          try {
            loaded.control?.postMessage({
              type: "cancel",
              requestId,
              ...(deadlineMs === undefined ? {} : { deadlineMs }),
            });
          } catch {
            // The generation may already be draining; the parent watchdog remains the outer fence.
          }
        };
        invocation.semanticDeadlineTimer = setTimeout(
          () => onAbort(linkedDeadlineMs),
          linkedDeadlineMs!,
        );
        invocation.semanticDeadlineTimer.unref?.();
        const onSignal = (): void => onAbort();
        if (options.signal?.aborted === true) onSignal();
        else if (options.signal !== undefined) {
          options.signal.addEventListener("abort", onSignal, { once: true });
          invocation.detachAbort = () => options.signal!.removeEventListener("abort", onSignal);
        }
      }
      const requestSignal = options.requestSignal;
      if (message.type === "http-entry" && requestSignal !== undefined) {
        // Until the head, a client that leaves aborts only the handler's request signal; the head
        // detaches this, and the host cancels a body it can no longer deliver.
        const onClientAbort = (): void => {
          try {
            loaded.control?.postMessage({ type: "http-abort", requestId });
          } catch {
            /* Worker is closing. */
          }
        };
        if (requestSignal.aborted) onClientAbort();
        else {
          requestSignal.addEventListener("abort", onClientAbort, { once: true });
          const detachLinked = invocation.detachAbort;
          invocation.detachAbort = () => {
            detachLinked?.();
            requestSignal.removeEventListener("abort", onClientAbort);
          };
        }
      }
    } catch (error) {
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(requestId);
      const unavailable = new ModuleUnavailableError(
        this.#diagnosticVersion(version),
        "route-not-loaded",
        `invocation could not cross the worker boundary: ${error instanceof Error ? error.message : String(error)}`,
      );
      rejectInvocation(unavailable);
    }
    return promise;
  }

  /**
   * `stalledBody`: the Worker never acknowledged a streamed body's cancel (it is settling already).
   * A stalled host thread, such as one in a long SQLite statement, runs this timer before it drains
   * the Worker's on-time report. The poll phase drains the report before `setImmediate` runs, and
   * the check below then finds the invocation settled, so the stall kills no healthy Worker.
   */
  #retireWatchdogExpiredVersion(
    version: string,
    loaded: LoadedVersion,
    requestId: number,
    stalledBody = false,
  ): void {
    setImmediate(() => this.#retireExpiredVersion(version, loaded, requestId, stalledBody));
  }

  #retireExpiredVersion(
    version: string,
    loaded: LoadedVersion,
    requestId: number,
    stalledBody: boolean,
  ): void {
    const timedOut = loaded.pending.get(requestId);
    if (
      timedOut === undefined ||
      (timedOut.settling && !stalledBody) ||
      loaded.dead !== undefined ||
      loaded.draining
    )
      return;
    const deadline = invocationDeadlineError(timedOut.watchdogDeadlineMs);
    const unavailable = new ModuleUnavailableError(
      loaded.logicalVersion,
      "worker-crashed",
      `worker terminated after invocation exceeded deadlineMs=${timedOut.watchdogDeadlineMs}`,
    );
    loaded.dead = unavailable;
    const invocations = [...loaded.pending.entries()];
    const aliases = [...loaded.aliases.keys()];
    for (const [, invocation] of invocations) {
      invocation.settling = true;
      clearInvocationWatchdog(invocation);
    }
    const cleanup = (async () => {
      let terminationError: ModuleUnavailableError | undefined;
      try {
        // The worker owns the exact request deadline. This later parent watchdog
        // exists only to preempt a worker whose event loop is blocked by
        // synchronous authored code and cannot report that deadline itself.
        await loaded.worker.terminate();
      } catch (error) {
        terminationError = new ModuleUnavailableError(
          loaded.logicalVersion,
          "worker-crashed",
          `worker termination after deadline failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      loaded.control?.close();
      loaded.control = undefined;
      // An admitted host operation may already have committed a write. The
      // request cannot become retryable until every such operation settles.
      await this.#drainCapabilityCalls(loaded);
      loaded.pending.clear();
      for (const [pendingRequestId, invocation] of invocations) {
        invocation.reject(pendingRequestId === requestId ? deadline : unavailable);
      }
      for (const alias of aliases) {
        if (this.#versions.get(alias) === loaded) this.#versions.delete(alias);
      }
      loaded.aliases.clear();
      await this.#removeGeneration(loaded.moduleRoot);
      if (terminationError !== undefined) throw terminationError;
    })();
    loaded.finalDisposal = cleanup;
    this.#trackCleanup(aliases.length === 0 ? [version] : aliases, cleanup);
    // After the cleanup is registered, as in #retireCrashedVersion.
    this.#releaseProgramRecords(loaded);
    this.#loseProvisional(loaded);
  }

  /**
   * Render the full-image alias's bound UI plan. The Worker imports the plan's UI modules
   * once per plan and runs the render adapter; every server read crosses back to `request.read`,
   * which the host answers from its read-only snapshot path under the render's pinned image and
   * session. Renders run one at a time per Worker.
   *
   * Aborting `signal` settles `cancelled` at once, without waiting for the Worker: the Worker
   * rejects the render's in-flight reads, answers the cancel and abandons the render (Solid
   * disposes its owners). A synchronous stretch in the Worker only delays that answer. A render
   * still running at the render deadline ({@link UI_RENDER_WATCHDOG_MS}) is cancelled the same way
   * and fails KST_SSR_RENDER_TIMEOUT. Only a Worker that has not answered by the deadline plus an operation
   * deadline has a blocked event loop; that generation is retired.
   */
  async renderUi(version: string, request: ModuleUiRenderRequest): Promise<ModuleUiRenderOutcome> {
    const loaded = this.#versions.get(version);
    const alias = loaded?.aliases.get(version);
    if (loaded === undefined || alias === undefined) {
      return uiRenderUnavailable(
        new ModuleUnavailableError(
          this.#diagnosticVersion(version),
          "version-not-loaded",
          "full-image alias is not loaded",
        ),
      );
    }
    const selected = alias.selectedArtifact;
    const uiPlan = selected?.uiPlan;
    if (selected === undefined || uiPlan === undefined) {
      return uiRenderUnavailable(
        new ModuleUnavailableError(
          alias.logicalVersion,
          "route-not-loaded",
          "image has no bound UI plan",
        ),
      );
    }
    if (request.signal.aborted) return Object.freeze({ kind: "cancelled" as const });
    let install: { readonly key: string; readonly entry: string };
    try {
      await loaded.ready;
      if (loaded.dead !== undefined) throw loaded.dead;
      if (loaded.draining) {
        throw new ModuleUnavailableError(
          alias.logicalVersion,
          "disposing",
          "version worker is draining",
        );
      }
      // Read in this turn, which posts the request: an environment apply drops installs only once
      // every posted request has ended.
      do {
        install = await this.#installUi(loaded, version, alias.logicalVersion, selected, uiPlan);
      } while (loaded.uiHold !== undefined);
    } catch (error) {
      return uiRenderUnavailable(error);
    }
    if (request.signal.aborted) return Object.freeze({ kind: "cancelled" as const });
    if (loaded.dead !== undefined || loaded.draining || loaded.control === undefined) {
      return uiRenderUnavailable(
        loaded.dead ??
          new ModuleUnavailableError(
            alias.logicalVersion,
            "disposing",
            "version worker is draining",
          ),
      );
    }

    const requestId = this.#nextRequestId++;
    let resolveInvocation!: (value: unknown) => void;
    let rejectInvocation!: (error: unknown) => void;
    const promise = new Promise<unknown>((resolveValue, rejectValue) => {
      resolveInvocation = resolveValue;
      rejectInvocation = rejectValue;
    });
    // The Worker's answer settles the bookkeeping; the caller may already have its answer.
    promise.catch(() => undefined);
    const ui: PendingUiRender = {
      mode: "document",
      read: request.read,
      onShell: request.onShell,
      onChunk: request.onChunk,
      seq: 0,
      bytes: 0,
      shell: [],
      shellObservation: undefined,
      aborted: false,
    };
    const invocation: PendingInvocation = {
      imageKey: version,
      capabilityCall: undefined,
      capabilityCalls: new Set(),
      promise,
      resolve: resolveInvocation,
      reject: rejectInvocation,
      watchdogTimer: undefined,
      semanticDeadlineTimer: undefined,
      detachAbort: undefined,
      watchdogDeadlineMs: this.#uiRenderWatchdogMs,
      settling: false,
      cancelFlag: undefined,
      linked: false,
      ui,
    };
    let answer!: (outcome: ModuleUiRenderOutcome) => void;
    const answered = new Promise<ModuleUiRenderOutcome>((resolveAnswer) => {
      answer = resolveAnswer;
    });
    let settled = false;
    const settle = (outcome: ModuleUiRenderOutcome): void => {
      if (settled) return;
      settled = true;
      answer(outcome);
    };
    /** Stop the render in the Worker. The caller has its answer; the Worker answers later. */
    const cancel = (outcome: ModuleUiRenderOutcome): void => {
      if (ui.aborted) return;
      ui.aborted = true;
      ui.shell = undefined;
      settle(outcome);
      try {
        loaded.control?.postMessage({ type: "cancel", requestId });
      } catch {
        // The generation is already draining; nothing is left to cancel.
      }
    };
    loaded.pending.set(requestId, invocation);
    const renderDeadlineMs = this.#uiRenderWatchdogMs;
    invocation.watchdogTimer = setTimeout(() => {
      cancel(
        Object.freeze({
          kind: "failed" as const,
          eligible: false,
          diagnostic: Object.freeze({
            code: "KST_SSR_RENDER_TIMEOUT",
            fault: "user" as const,
            repairId: "shorten-ssr-render",
            params: Object.freeze({ deadlineMs: renderDeadlineMs }),
          }),
        }),
      );
      // The Worker answers a cancel between tasks. No answer within an operation deadline means
      // synchronous code holds its event loop: retire the generation.
      invocation.watchdogTimer = setTimeout(() => {
        this.#retireWatchdogExpiredVersion(version, loaded, requestId);
      }, this.#deadlineMs + this.#watchdogGraceMs);
      invocation.watchdogTimer.unref?.();
    }, renderDeadlineMs);
    invocation.watchdogTimer.unref?.();
    const onAbort = (): void => cancel(Object.freeze({ kind: "cancelled" as const }));
    // Render deadline after the shell: the Worker abandons the render and answers "deadline" itself.
    const onDeadline = (): void => {
      if (ui.aborted) return;
      try {
        loaded.control?.postMessage({ type: "ui-deadline", requestId });
      } catch {
        // The generation is already draining; the render ends with it.
      }
    };
    request.signal.addEventListener("abort", onAbort, { once: true });
    request.deadline.addEventListener("abort", onDeadline, { once: true });
    invocation.detachAbort = () => {
      request.signal.removeEventListener("abort", onAbort);
      request.deadline.removeEventListener("abort", onDeadline);
    };
    const sendPlan = !loaded.uiPlansSent.has(install.key);
    try {
      loaded.control.postMessage({
        type: "ui-render",
        requestId,
        installKey: install.key,
        entry: install.entry,
        // The plan crosses once per install; later renders name only its key.
        ...(sendPlan ? { plan: uiPlan.plan, ...nativeInstallOf(selected) } : {}),
        url: request.url,
        hydration: request.hydration,
        ...(request.observation === undefined ? {} : { observation: request.observation }),
      });
      if (sendPlan) loaded.uiPlansSent.add(install.key);
    } catch (error) {
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(requestId);
      return uiRenderUnavailable(
        new ModuleUnavailableError(
          alias.logicalVersion,
          "route-not-loaded",
          `render could not cross the worker boundary: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    void promise.then(
      (value) =>
        settle(
          ui.aborted
            ? Object.freeze({ kind: "cancelled" as const })
            : uiRenderOutcomeOf(value, ui.shell === undefined),
        ),
      (error: unknown) =>
        settle(
          ui.aborted ? Object.freeze({ kind: "cancelled" as const }) : uiRenderUnavailable(error),
        ),
    );
    return answered;
  }

  /** One host-selected native Frame refresh in the exact image's installed UI Worker. */
  /**
   * Each named route level's declared `search` output for `url`, computed by the image's own
   * route schemas in its Worker (Router `serverRouteArgs` semantics). Undefined when any route has
   * no synchronous schema, an output is not JSON data, or the Worker cannot answer in time.
   */
  async levelSearchUi(
    version: string,
    request: Readonly<{ url: string; routeIds: readonly string[] }>,
  ): Promise<Readonly<Record<string, unknown>> | undefined> {
    const outcome = await this.#uiRouteMetadata(version, { type: "ui-level-search", ...request });
    const answer = outcome as { readonly kind?: unknown; readonly values?: unknown } | undefined;
    if (answer?.kind !== "search" || answer.values === null || typeof answer.values !== "object")
      return undefined;
    return Object.freeze({ ...(answer.values as Record<string, unknown>) });
  }

  async #uiRouteMetadata(
    version: string,
    request: Readonly<{ type: "ui-level-search"; url: string; routeIds: readonly string[] }>,
  ): Promise<unknown> {
    const loaded = this.#versions.get(version);
    const alias = loaded?.aliases.get(version);
    const selected = alias?.selectedArtifact;
    const uiPlan = selected?.uiPlan;
    if (
      loaded === undefined ||
      alias === undefined ||
      selected === undefined ||
      uiPlan === undefined
    )
      return undefined;
    let install: { readonly key: string; readonly entry: string };
    try {
      await loaded.ready;
      if (loaded.dead !== undefined || loaded.draining) return undefined;
      // Read in this turn, which posts the request: an environment apply drops installs only once
      // every posted request has ended.
      do {
        install = await this.#installUi(loaded, version, alias.logicalVersion, selected, uiPlan);
      } while (loaded.uiHold !== undefined);
    } catch {
      return undefined;
    }
    if (
      loaded.dead !== undefined ||
      loaded.draining ||
      loaded.control === undefined ||
      this.#versions.get(version) !== loaded ||
      loaded.aliases.get(version) !== alias
    )
      return undefined;
    const requestId = this.#nextRequestId++;
    let resolveInvocation!: (value: unknown) => void;
    let rejectInvocation!: (error: unknown) => void;
    const promise = new Promise<unknown>((resolveValue, rejectValue) => {
      resolveInvocation = resolveValue;
      rejectInvocation = rejectValue;
    });
    promise.catch(() => undefined);
    const invocation: PendingInvocation = {
      imageKey: version,
      capabilityCall: undefined,
      capabilityCalls: new Set(),
      promise,
      resolve: resolveInvocation,
      reject: rejectInvocation,
      watchdogTimer: undefined,
      semanticDeadlineTimer: undefined,
      detachAbort: undefined,
      watchdogDeadlineMs: UI_DELIVERY_BOUNDS_V1.deadlineMs,
      settling: false,
      cancelFlag: undefined,
      linked: false,
    };
    loaded.pending.set(requestId, invocation);
    // Schemas and filters are synchronous authored code; an unanswered request
    // refuses at the existing delivery deadline.
    invocation.watchdogTimer = setTimeout(() => {
      invocation.settling = true;
      loaded.pending.delete(requestId);
      resolveInvocation(undefined);
    }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
    invocation.watchdogTimer.unref?.();
    const sendPlan = !loaded.uiPlansSent.has(install.key);
    try {
      loaded.control.postMessage({
        ...request,
        requestId,
        installKey: install.key,
        entry: install.entry,
        ...(sendPlan ? { plan: uiPlan.plan, ...nativeInstallOf(selected) } : {}),
      });
      if (sendPlan) loaded.uiPlansSent.add(install.key);
    } catch {
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(requestId);
      return undefined;
    }
    let outcome: unknown;
    try {
      outcome = await promise;
    } catch {
      return undefined;
    }
    return this.#versions.get(version) === loaded && loaded.aliases.get(version) === alias
      ? outcome
      : undefined;
  }

  async renderUiFrame(
    version: string,
    request: ModuleUiFrameRequestV1,
  ): Promise<UiFrameRefreshResultV1> {
    const unavailable = (): UiFrameRefreshResultV1 =>
      Object.freeze({ kind: "refused", reason: "worker-failed" });
    const loaded = this.#versions.get(version);
    const alias = loaded?.aliases.get(version);
    const selected = alias?.selectedArtifact;
    const uiPlan = selected?.uiPlan;
    if (
      loaded === undefined ||
      alias === undefined ||
      selected === undefined ||
      uiPlan === undefined
    )
      return unavailable();
    if (request.signal.aborted) return Object.freeze({ kind: "cancelled" });
    if (request.deadline.aborted) return Object.freeze({ kind: "deadline" });
    let install: { readonly key: string; readonly entry: string };
    const installStarted = workStart();
    try {
      await loaded.ready;
      if (loaded.dead !== undefined) throw loaded.dead;
      if (loaded.draining)
        throw new ModuleUnavailableError(
          alias.logicalVersion,
          "disposing",
          "version worker is draining",
        );
      // Read in this turn, which posts the request: an environment apply drops installs only once
      // every posted request has ended.
      do {
        install = await this.#installUi(loaded, version, alias.logicalVersion, selected, uiPlan);
      } while (loaded.uiHold !== undefined);
    } catch {
      return unavailable();
    }
    workEnd("server-host.ui-frame.install", installStarted);
    if (request.signal.aborted) return Object.freeze({ kind: "cancelled" });
    if (request.deadline.aborted) return Object.freeze({ kind: "deadline" });
    if (loaded.dead !== undefined || loaded.draining || loaded.control === undefined)
      return unavailable();

    const requestId = this.#nextRequestId++;
    let resolveInvocation!: (value: unknown) => void;
    let rejectInvocation!: (error: unknown) => void;
    const promise = new Promise<unknown>((resolveValue, rejectValue) => {
      resolveInvocation = resolveValue;
      rejectInvocation = rejectValue;
    });
    promise.catch(() => undefined);
    const ui: PendingUiFrame = {
      mode: "frame",
      read: request.read,
      onRecord: request.onRecord,
      seq: 0,
      count: 0,
      bytes: 0,
      aborted: false,
    };
    const invocation: PendingInvocation = {
      imageKey: version,
      capabilityCall: undefined,
      capabilityCalls: new Set(),
      promise,
      resolve: resolveInvocation,
      reject: rejectInvocation,
      watchdogTimer: undefined,
      semanticDeadlineTimer: undefined,
      detachAbort: undefined,
      watchdogDeadlineMs: UI_DELIVERY_BOUNDS_V1.deadlineMs,
      settling: false,
      cancelFlag: undefined,
      linked: false,
      ui,
    };
    let answer!: (outcome: UiFrameRefreshResultV1) => void;
    const answered = new Promise<UiFrameRefreshResultV1>((resolveAnswer) => {
      answer = resolveAnswer;
    });
    let settled = false;
    const settle = (outcome: UiFrameRefreshResultV1): void => {
      if (settled) return;
      settled = true;
      answer(outcome);
    };
    const cancel = (outcome: UiFrameRefreshResultV1): void => {
      if (ui.aborted) return;
      ui.aborted = true;
      settle(outcome);
      try {
        loaded.control?.postMessage({ type: "cancel", requestId });
      } catch {
        /* Worker is closing. */
      }
    };
    loaded.pending.set(requestId, invocation);
    invocation.watchdogTimer = setTimeout(() => {
      cancel(Object.freeze({ kind: "deadline" }));
      invocation.watchdogTimer = setTimeout(() => {
        this.#retireWatchdogExpiredVersion(version, loaded, requestId);
      }, this.#deadlineMs + this.#watchdogGraceMs);
      invocation.watchdogTimer.unref?.();
    }, UI_DELIVERY_BOUNDS_V1.deadlineMs);
    invocation.watchdogTimer.unref?.();
    const onAbort = (): void => cancel(Object.freeze({ kind: "cancelled" }));
    const onDeadline = (): void => cancel(Object.freeze({ kind: "deadline" }));
    request.signal.addEventListener("abort", onAbort, { once: true });
    request.deadline.addEventListener("abort", onDeadline, { once: true });
    invocation.detachAbort = () => {
      request.signal.removeEventListener("abort", onAbort);
      request.deadline.removeEventListener("abort", onDeadline);
    };
    if (request.signal.aborted) onAbort();
    else if (request.deadline.aborted) onDeadline();
    const sendPlan = !loaded.uiPlansSent.has(install.key);
    const workerStarted = workStart();
    try {
      loaded.control.postMessage({
        type: "ui-frame-render",
        requestId,
        installKey: install.key,
        entry: install.entry,
        ...(sendPlan ? { plan: uiPlan.plan, ...nativeInstallOf(selected) } : {}),
        url: request.url,
        target: request.target,
        frameId: request.frameId,
        version: request.version,
        ...(request.observation === undefined ? {} : { observation: request.observation }),
      });
      if (sendPlan) loaded.uiPlansSent.add(install.key);
    } catch {
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(requestId);
      return unavailable();
    }
    void promise.then(
      (value) => {
        workEnd("server-host.ui-frame.worker", workerStarted);
        settle(ui.aborted ? Object.freeze({ kind: "cancelled" }) : uiFrameOutcomeOf(value));
      },
      () => settle(ui.aborted ? Object.freeze({ kind: "cancelled" }) : unavailable()),
    );
    return answered;
  }

  async #handleUiRead(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "ui-read" }>,
  ): Promise<void> {
    const invocation = loaded.pending.get(packet.requestId);
    const ui = invocation?.ui;
    // A read arriving after cancellation never reaches the host (it could mint a binding).
    if (invocation === undefined || ui === undefined || invocation.settling || ui.aborted) return;
    const answer = (payload: Record<string, unknown>): void => {
      // A read that settles after cancellation is dropped: the Worker already rejected it.
      if (ui.aborted || invocation.settling) return;
      try {
        loaded.control?.postMessage({
          type: "ui-read-result",
          requestId: packet.requestId,
          callId: packet.callId,
          ...payload,
        });
      } catch {
        // A non-cloneable host answer cannot happen for the envelope's plain fields.
      }
    };
    if (
      typeof packet.serverReferenceId !== "string" ||
      packet.serverReferenceId.length === 0 ||
      !Array.isArray(packet.args) ||
      (packet.queryKey !== undefined && typeof packet.queryKey !== "string")
    ) {
      answer({
        ok: false,
        error: workerErrorFromUnknown(
          new ModuleUnavailableError(
            loaded.logicalVersion,
            "route-not-loaded",
            "render read packet is malformed",
          ),
        ),
      });
      return;
    }
    try {
      const result = await ui.read(
        Object.freeze({
          serverReferenceId: packet.serverReferenceId,
          args: packet.args,
          ...(packet.queryKey === undefined ? {} : { queryKey: packet.queryKey as string }),
        }),
      );
      answer({ ok: true, status: result.status, headers: result.headers, body: result.body });
    } catch (error) {
      answer({ ok: false, error: workerErrorFromUnknown(error) });
    }
  }

  /**
   * An HTTP entry's response head. The handler returned: capability calls
   * already in flight settle before the head resolves, later ones refuse. A body that did not cross
   * whole keeps the invocation pending as a stream until its `http-end`, so the generation (and the
   * host's image pin) outlives the response.
   */
  #handleHttpHead(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "http-head" }>,
    invocation: PendingInvocation,
  ): void {
    const requestId = packet.requestId;
    const headers = packet.headers;
    const body = packet.body === undefined ? new Uint8Array(0) : packet.body;
    if (
      typeof packet.status !== "number" ||
      !Number.isInteger(packet.status) ||
      packet.status < 100 ||
      packet.status > 599 ||
      !Array.isArray(headers) ||
      !headers.every(
        (pair: unknown) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === "string" &&
          typeof pair[1] === "string",
      ) ||
      !(body instanceof Uint8Array) ||
      body.byteLength > MODULE_HTTP_CHUNK_BYTES ||
      typeof packet.end !== "boolean" ||
      (packet.declined !== undefined && packet.declined !== true)
    ) {
      try {
        loaded.control?.postMessage({ type: "cancel", requestId });
      } catch {
        /* Worker is closing. */
      }
      // The refusal rolls the transaction back: capability calls already admitted settle first,
      // as before any other failure of the invocation.
      void (async () => {
        await Promise.allSettled([...invocation.capabilityCalls]);
        loaded.pending.delete(requestId);
        invocation.reject(
          new ModuleUnavailableError(
            loaded.logicalVersion,
            "route-not-loaded",
            "HTTP response head is outside the response carrier protocol",
          ),
        );
      })();
      return;
    }
    let response: ModuleHttpBody;
    if (packet.end) {
      response = completeHttpBody(body);
    } else {
      const stream: ParentHttpBody = new ParentHttpBody(
        body,
        (n) => {
          try {
            loaded.control?.postMessage({ type: "http-credit", requestId, n });
          } catch {
            /* Worker is closing. */
          }
        },
        () => this.#cancelHttpBody(loaded, requestId, stream),
      );
      response = stream;
      // The pending entry becomes the stream's: drains, crashes and disposal see it until it settles.
      loaded.pending.set(requestId, {
        ...invocation,
        capabilityCall: undefined,
        promise: stream.settled,
        resolve: () => undefined,
        reject: (error: unknown) => stream.fail(error),
        settling: true,
        http: stream,
      });
    }
    void (async () => {
      await Promise.allSettled([...invocation.capabilityCalls]);
      if (packet.end) loaded.pending.delete(requestId);
      invocation.resolve(
        Object.freeze({
          status: packet.status,
          headers,
          body: response,
          ...(packet.declined === true ? { declined: true as const } : {}),
        }),
      );
    })();
  }

  /**
   * Cancel a streamed body: the Worker aborts the request signal, cancels the response stream and
   * acknowledges with `http-end`. A Worker that cannot acknowledge within the invocation deadline
   * and grace is blocked, and its generation is retired as the watchdog retires a runaway.
   */
  #cancelHttpBody(loaded: LoadedVersion, requestId: number, stream: ParentHttpBody): void {
    try {
      loaded.control?.postMessage({ type: "cancel", requestId });
    } catch {
      // The generation is closing; its retirement settles the body.
    }
    const timer = setTimeout(() => {
      const entry = loaded.pending.get(requestId);
      if (entry?.http === stream && !stream.isSettled) {
        this.#retireWatchdogExpiredVersion(entry.imageKey, loaded, requestId, true);
      }
    }, this.#deadlineMs + this.#watchdogGraceMs);
    timer.unref?.();
    void stream.settled.then(() => clearTimeout(timer));
  }

  #handleHttpBodyPacket(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "http-chunk" | "http-end" }>,
  ): void {
    const stream = loaded.pending.get(packet.requestId)?.http;
    if (stream === undefined) return;
    if (packet.type === "http-end") {
      loaded.pending.delete(packet.requestId);
      stream.end(packet.error === undefined ? undefined : errorFromWire(packet.error));
      return;
    }
    const bytes = packet.body;
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength > MODULE_HTTP_CHUNK_BYTES ||
      !stream.expectsChunk
    ) {
      // A chunk outside the protocol fails the body; the Worker is told to stop it.
      loaded.pending.delete(packet.requestId);
      try {
        loaded.control?.postMessage({ type: "cancel", requestId: packet.requestId });
      } catch {
        /* Worker is closing. */
      }
      stream.fail(
        new ModuleUnavailableError(
          loaded.logicalVersion,
          "route-not-loaded",
          "HTTP response chunk is outside the response carrier protocol",
        ),
      );
      return;
    }
    stream.chunk(bytes);
  }

  #handleUiChunk(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "ui-render-chunk" }>,
  ): void {
    const invocation = loaded.pending.get(packet.requestId);
    const ui = invocation?.ui;
    if (invocation === undefined || ui?.mode !== "document" || invocation.settling || ui.aborted)
      return;
    const bytes = typeof packet.html === "string" ? Buffer.byteLength(packet.html) : -1;
    const part = packet.part;
    // The worker runs authored code: its evidence must at least be bounded plain JSON here; the
    // browser checks the table itself and downgrades (KST_SSR_EVIDENCE_MALFORMED).
    let observation: SsrEvidenceCarriedV1 | undefined;
    let observationBytes = 0;
    let observationValid = true;
    if (Object.hasOwn(packet, "observation")) {
      try {
        observation = ownSsrEvidenceCarriedV1(packet.observation, "ui-render-chunk.observation");
        observationBytes = Buffer.byteLength(JSON.stringify(observation));
      } catch {
        observationValid = false;
      }
    }
    const shellPart = part === "shell" || part === "shell-end";
    const facts =
      part === "shell-end" &&
      (packet.routeId === null || typeof packet.routeId === "string") &&
      typeof packet.hydrationScript === "string" &&
      typeof packet.headHtml === "string"
        ? Object.freeze({
            routeId: packet.routeId as string | null,
            hydrationScript: packet.hydrationScript,
            headHtml: packet.headHtml,
          })
        : undefined;
    // The head markup rides the shell's last piece whole; it counts toward the document bound.
    const headBytes = facts === undefined ? 0 : Buffer.byteLength(facts.headHtml);
    const refuse = (detail: string): void => {
      // A packet outside the protocol refuses the render; nothing further is delivered.
      invocation.settling = true;
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(packet.requestId);
      try {
        loaded.control?.postMessage({ type: "cancel", requestId: packet.requestId });
      } catch {
        // Draining generation: nothing to cancel.
      }
      ui.shell = undefined;
      invocation.reject(
        new ModuleUnavailableError(loaded.logicalVersion, "route-not-loaded", detail),
      );
    };
    if (
      bytes < 0 ||
      bytes > UI_RENDER_CHUNK_BYTES ||
      packet.seq !== ui.seq ||
      !observationValid ||
      ui.bytes + bytes + observationBytes + headBytes > UI_RENDER_DOCUMENT_BYTES ||
      (observation !== undefined &&
        (part === "chunk" ? false : ui.shell === undefined || ui.shell.length > 0)) ||
      (shellPart ? ui.shell === undefined : part !== "chunk" || ui.shell !== undefined) ||
      (part === "shell-end" && facts === undefined)
    ) {
      refuse("render document chunk is outside the render message protocol");
      return;
    }
    ui.seq += 1;
    ui.bytes += bytes + observationBytes + headBytes;
    try {
      if (ui.shell !== undefined) {
        ui.shell.push(packet.html as string);
        if (observation !== undefined) ui.shellObservation = observation;
        if (facts === undefined) return;
        const html = ui.shell.join("");
        const shellObservation = ui.shellObservation;
        ui.shell = undefined;
        ui.shellObservation = undefined;
        if (shellObservation === undefined) ui.onShell(html, facts);
        else ui.onShell(html, facts, shellObservation);
      } else if (observation === undefined) {
        ui.onChunk(packet.html as string);
      } else {
        ui.onChunk(packet.html as string, observation);
      }
    } catch {
      // The receiver refused the bytes (its own bound or a closed answer).
      refuse("render document was refused by its receiver");
    }
  }

  async #handleUiFrameRecord(
    loaded: LoadedVersion,
    packet: Extract<ParentMessage, { readonly type: "ui-frame-record" }>,
  ): Promise<void> {
    const invocation = loaded.pending.get(packet.requestId);
    const ui = invocation?.ui;
    if (invocation === undefined || ui?.mode !== "frame" || invocation.settling || ui.aborted)
      return;
    let encoded: string | undefined;
    try {
      encoded = JSON.stringify(packet.record);
    } catch {
      /* Reject malformed native data below. */
    }
    let observation: SsrEvidenceCarriedV1 | undefined;
    let observationValid = true;
    if (Object.hasOwn(packet, "observation")) {
      try {
        observation = ownSsrEvidenceCarriedV1(packet.observation, "ui-frame-record.observation");
      } catch {
        observationValid = false;
      }
    }
    const size = encoded === undefined ? -1 : Buffer.byteLength(encoded);
    if (
      size < 0 ||
      size > UI_DELIVERY_BOUNDS_V1.nativeRecordBytes ||
      !observationValid ||
      packet.seq !== ui.seq ||
      ui.count + 1 > UI_DELIVERY_BOUNDS_V1.records ||
      ui.bytes + size > UI_DELIVERY_BOUNDS_V1.answerBytes
    ) {
      ui.aborted = true;
      invocation.settling = true;
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(packet.requestId);
      try {
        loaded.control?.postMessage({ type: "cancel", requestId: packet.requestId });
      } catch {
        /* Worker is closing. */
      }
      invocation.reject(
        new ModuleUnavailableError(
          loaded.logicalVersion,
          "route-not-loaded",
          "Frame record is outside its worker protocol",
        ),
      );
      return;
    }
    ui.seq += 1;
    ui.count += 1;
    ui.bytes += size;
    try {
      if (observation === undefined) await ui.onRecord(packet.record);
      else await ui.onRecord(packet.record, observation);
      if (ui.aborted || invocation.settling) return;
      loaded.control?.postMessage({
        type: "ui-frame-ack",
        requestId: packet.requestId,
        seq: packet.seq,
        ok: true,
      });
    } catch (error) {
      ui.aborted = true;
      invocation.settling = true;
      clearInvocationWatchdog(invocation);
      loaded.pending.delete(packet.requestId);
      try {
        loaded.control?.postMessage({ type: "cancel", requestId: packet.requestId });
      } catch {
        /* Worker is closing. */
      }
      invocation.reject(error);
    }
  }

  /**
   * Matching shares the image install lifetime, but imports no UI/render adapter. Waits while an
   * environment apply holds the generation's UI (`uiHold`); a caller reads the hold again in the
   * turn that posts its request and installs again when one began meanwhile.
   */
  async #installUi(
    loaded: LoadedVersion,
    imageKey: string,
    logicalVersion: string,
    selected: AdmittedSelectedArtifact,
    uiPlan: BoundUiPlanV1,
  ): Promise<{ readonly key: string; readonly entry: string }> {
    while (loaded.uiHold !== undefined) await loaded.uiHold;
    const plan = uiPlan.plan;
    const modules = plan.modules.filter((module) => module.side === "server");
    const entryModule = modules.find((module) => module.entryKey === plan.entry.server.entryKey);
    if (entryModule === undefined) throw new UiPlanError("reference", "entry.server.entryKey");
    // The plan digest was hashed once at binding; the request path neither encodes nor hashes.
    const key = uiPlan.planDigest.slice("b3:".length);
    // Relative imports remain byte-identical. A different helper runtime gets a different module
    // directory, so Node never resolves a changed runtime through a retained module record.
    const runtime = modules.find((module) => module.entryKey === "uiModules/runtime.js");
    const sharedKey = runtime?.digest.slice("b3:".length) ?? "standalone";
    const entry = `../shared/${sharedKey}/${entryModule.digest.slice("b3:".length)}.js`;
    let installed = loaded.uiInstalls.get(key);
    if (installed === undefined) {
      workCount("server-host.ui-install");
      loaded.uiInstallCount += 1;
      installed = (async () => {
        await this.#ensureUiAdapter(loaded, logicalVersion);
        const slot = selectedArtifactExecutionSlotOf(selected);
        if (slot === undefined) throw new UiPlanError("image-binding", "selectedArtifact");
        const { layout } = slot;
        // The digests this host admitted for the image's entries: bytes in `layout` were hashed to them.
        const admitted = new Map(slot.manifest.entries.map((entry) => [entry.key, entry.digest]));
        const rows = new Map(
          layout.filter((row) => row.key.startsWith("uiModules/")).map((row) => [row.key, row]),
        );
        for (const module of modules) {
          if (!rows.has(module.entryKey) || admitted.get(module.entryKey) !== module.digest) {
            throw new UiPlanError("image-binding", module.entryKey);
          }
        }
        const materialize = loaded.uiSharedInstall.then(() =>
          workTimedAsync("server-host.ui-install.shared", async () => {
            const sharedDir = join(MODULE_UI_DIR, "shared", sharedKey);
            const installDir = join(loaded.moduleRoot, sharedDir);
            await mkdir(installDir, { recursive: true });
            const placing: { file: string; path: string; digest: string; bytes: Uint8Array }[] = [];
            for (const row of rows.values()) {
              const digest = admitted.get(row.key);
              if (digest === undefined) throw new UiPlanError("image-binding", row.key);
              const file =
                row.key === entryModule.entryKey
                  ? `${digest.slice("b3:".length)}.js`
                  : uiModuleFileOf(row.key);
              const path = join(installDir, file);
              const previous = loaded.uiSharedModules.get(path);
              if (previous === digest) continue;
              if (previous !== undefined) throw new UiPlanError("image-binding", row.key);
              placing.push({ file, path, digest, bytes: row.bytes });
            }
            if (placing.length === 0) return;
            // Other live generations newest first: the predecessor usually holds the unchanged files.
            const others = [...new Set([...this.#versions.values()].reverse())].filter(
              (other) => other !== loaded,
            );
            const placed = await Promise.allSettled(
              placing.map(({ file, path, digest, bytes }) =>
                placeUiModule(
                  path,
                  bytes,
                  others.flatMap((other) => {
                    const source = join(other.moduleRoot, sharedDir, file);
                    return other.uiSharedModules.get(source) === digest ? [source] : [];
                  }),
                ),
              ),
            );
            for (const [index, outcome] of placed.entries()) {
              if (outcome.status === "rejected") throw outcome.reason;
              const { bytes } = placing[index]!;
              if (outcome.value) {
                workCount("server-host.ui-install.reused-modules");
                workCount("server-host.ui-install.reused-bytes", bytes.length);
              } else {
                workCount("server-host.ui-install.written-modules");
                workCount("server-host.ui-install.written-bytes", bytes.length);
              }
            }
            // A module's bare roots follow its bytes: scan only digests this executor never scanned.
            const rootsOf = new Map<string, readonly string[]>();
            const unscanned = new Map<string, string>();
            for (const { path, digest } of placing) {
              if (rootsOf.has(digest) || unscanned.has(digest)) continue;
              const roots = this.#uiBareRoots.get(digest);
              if (roots === undefined) unscanned.set(digest, path);
              else rootsOf.set(digest, roots);
            }
            workCount("server-host.ui-install.scanned-modules", unscanned.size);
            workCount(
              "server-host.ui-install.scan-cached-modules",
              placing.length - unscanned.size,
            );
            if (unscanned.size > 0) {
              const scanned = await uiBarePackageRoots(
                [...unscanned.values()],
                this.#bundlerProvider,
              );
              for (const [digest, path] of unscanned) {
                const roots = scanned.get(path)!;
                rootsOf.set(digest, roots);
                this.#uiBareRoots.set(digest, roots);
              }
            }
            const specifiers = new Set<string>();
            for (const roots of rootsOf.values()) for (const root of roots) specifiers.add(root);
            for (const specifier of [...specifiers].sort()) {
              // Set before the package can resolve: no render imports it unseen.
              if (this.#isProjectPackage(specifier)) loaded.uiProjectPackage = true;
              const segments = packageSegments(logicalVersion, specifier);
              const source = await this.#packageSource(logicalVersion, specifier, segments);
              const destination = join(installDir, "node_modules", ...segments);
              if (await pathExists(destination)) continue;
              await mkdir(dirname(destination), { recursive: true });
              await symlink(source, destination, "junction");
            }
            // Files become reusable only after their package imports can resolve. A failed
            // installation retries the incomplete files while preserving prior installations.
            for (const { path, digest } of placing) loaded.uiSharedModules.set(path, digest);
          }),
        );
        loaded.uiSharedInstall = materialize.catch(() => undefined);
        await materialize;
      })();
      loaded.uiInstalls.set(key, installed);
      installed.catch(() => {
        if (loaded.uiInstalls.get(key) === installed) loaded.uiInstalls.delete(key);
      });
    }
    const aliases = loaded.uiInstallAliases.get(key) ?? new Set<string>();
    aliases.add(imageKey);
    loaded.uiInstallAliases.set(key, aliases);
    await installed;
    return Object.freeze({ key, entry });
  }

  /** Drop the UI installs no remaining alias of this generation renders. */
  #dropUnusedUiInstalls(loaded: LoadedVersion, releasedAlias: string): void {
    for (const [key, aliases] of loaded.uiInstallAliases) {
      aliases.delete(releasedAlias);
      if (aliases.size === 0) this.#dropUiInstall(loaded, key);
    }
  }

  /**
   * Drop every UI install of `loaded`: an environment apply changed what its modules' scopes
   * read. The next render under a key installs again, which re-runs the modules' scopes
   * and counts toward the generation's install bound.
   */
  #dropUiInstalls(loaded: LoadedVersion): void {
    for (const key of new Set([
      ...loaded.uiInstalls.keys(),
      ...loaded.uiInstallAliases.keys(),
      ...loaded.uiPlansSent,
    ]))
      this.#dropUiInstall(loaded, key);
  }

  /** Forget the install under `key` here and in the Worker (`ui-drop`). */
  #dropUiInstall(loaded: LoadedVersion, key: string): void {
    loaded.uiInstallAliases.delete(key);
    loaded.uiInstalls.delete(key);
    loaded.uiPlansSent.delete(key);
    try {
      loaded.control?.postMessage({ type: "ui-drop", installKey: key });
    } catch {
      // A draining generation drops everything with its Worker.
    }
  }

  /** The render adapter without Solid, once per generation; a failed attempt is retried. */
  async #ensureUiAdapter(loaded: LoadedVersion, logicalVersion: string): Promise<void> {
    loaded.uiAdapter ??= this.#provideRuntimeGroup("ui-render", loaded.moduleRoot, logicalVersion);
    const pending = loaded.uiAdapter;
    try {
      await pending;
    } catch (error) {
      if (loaded.uiAdapter === pending) loaded.uiAdapter = undefined;
      if (error instanceof ModuleUnavailableError) throw error;
      throw new ModuleUnavailableError(
        logicalVersion,
        "package-unavailable",
        `UI render adapter could not be built: ${error instanceof Error ? error.message : String(error)}`,
        { specifier: "@karst/client-compiler/ui-render" },
      );
    }
  }

  /**
   * Apply a project environment change (`docs/specs/project.md`, Environment changes). The
   * caller runs it in its activation order: no activation or other apply runs beside it.
   *
   * 1. The common prefix, in the caller's turn: each changed name is set or deleted in this
   *    process's environment (and `KARST_PROJECT_ENVIRONMENT_NAMES`, when the launch set it, lists
   *    the new names), the name list is replaced and the environment epoch moves, so every
   *    Worker created from here on, and every bootstrap written, reads the new environment. The
   *    spare is dropped (the pool stays open), every boot no key names yet is stopped
   *    ({@link #unregistered}: its owner boots again or refuses) and every early preparation ends.
   * 2. The steps an activation runs before it decides ({@link #settleBeforeDecision}); an applied
   *    provisional update or generation then ends first (`onEnded(key, "environment")`).
   * 3. The decision ({@link environmentApplyPath}) for the generation serving the active image.
   * 4. In place ({@link #applyEnvironmentInPlace}), then every other generation of an older
   *    environment epoch is retired whole; or the generation path ({@link #replaceGenerations}),
   *    which an in-place update that was refused or failed takes too, with the refusal as the
   *    successor's reset reason.
   *
   * It never rejects for a failure of the apply: it answers `failed`, built from the error's code
   * and reason alone. A failed apply undoes step 1 ({@link #revertEnvironment}): this process's
   * environment and the name list are the previous ones again, so a generation booted next holds
   * what the registered generations hold, and the epoch has moved (the generations missed an
   * apply, and the next one replaces them). Step 2 stays done and the registered generations
   * serve as before, with one exception: an applied preview whose abort cannot drain (step 2)
   * retires its generation whole, and when the successor (step 4) then fails to boot, the active
   * key stays mapped to that retired generation ({@link retired}) and its calls refuse KST_SERVER_MODULE_UNAVAILABLE.
   * The next apply, or the image's next activation, boots the key again. Nothing is undone once
   * a successor serves the active key: no step after that swap fails the apply.
   */
  async applyEnvironment(input: ExecutorEnvironmentApply): Promise<ExecutorEnvironmentApplied> {
    // A launch that lists the `.env` names in its environment (`PROJECT_ENVIRONMENT_NAMES_VARIABLE`)
    // lists the new ones after an apply, as a fresh launch would: native code and every Worker
    // read the variable from the environment. The interpreted row reads `#projectEnvironmentNames`.
    const changes: ExecutorEnvironmentApply["changes"] =
      process.env[PROJECT_ENVIRONMENT_NAMES_VARIABLE] === undefined
        ? input.changes
        : [...input.changes, [PROJECT_ENVIRONMENT_NAMES_VARIABLE, JSON.stringify(input.names)]];
    // What a failed apply writes back.
    const previous = {
      changes: changes.map(([name]) => [name, process.env[name] ?? null] as const),
      names: this.#projectEnvironmentNames,
    };
    const settled = this.#setEnvironment(changes, input.names);
    const appliedEpoch = this.#environmentEpoch;
    // Held to the answer: no early in-place update or provisional prepare registers, and no spare
    // boots, while generations are replaced.
    this.#deciding++;
    this.#spareHolds++;
    try {
      await settled;
      const live = (): LoadedVersion[] =>
        [...new Set(this.#versions.values())].filter(
          (loaded) => loaded.dead === undefined && !loaded.draining,
        );
      const active = input.active;
      await this.#settleBeforeDecision(live, () => {
        const [held] = this.#early.keys();
        return held === undefined ? undefined : [held, "environment"];
      });
      // The saved image's key names the apply to the preview's owner.
      const endedFor = active?.imageKey ?? "";
      if (this.#provisionalGeneration !== undefined)
        await this.#disposeGenerationFirst(this.#provisionalGeneration, endedFor, "environment");
      for (const loaded of live())
        if (loaded.provisional !== undefined)
          await this.#abortProvisionalFirst(loaded, endedFor, "environment");
      const serving = active === undefined ? undefined : this.#versions.get(active.imageKey);
      const publicChanged = input.changes.some(([name]) => isPublicEnvironmentName(name));
      if (
        active !== undefined &&
        serving !== undefined &&
        serving.dead === undefined &&
        !serving.draining &&
        environmentApplyPath(this.#environmentApplyFacts(serving, active)) === "in-place"
      ) {
        const inPlace = () =>
          this.#applyEnvironmentInPlace(
            serving,
            active.imageKey,
            { changes, names: input.names },
            publicChanged,
          );
        // Only a changed `PUBLIC_` value can change a program instance's row: program entry
        // points then refuse as they do while a preview applies.
        const refused = await (publicChanged ? this.#inPreviewTurn(inPlace, true) : inPlace());
        if (refused === undefined) {
          await Promise.all(this.#retireEpochs((epoch) => epoch !== appliedEpoch));
          return Object.freeze({ outcome: "in-place" });
        }
        // The host child counts each apply by its outcome; this counts only the path taken to it.
        workCount("server-host.environment-apply.fallback");
        return await this.#replaceGenerations(active, refused);
      }
      return await this.#replaceGenerations(active, {
        reason: "environment-changed",
        detail: "the project environment changed",
      });
    } catch (error) {
      // A successor that serves the active key holds the new environment: nothing is undone.
      const now =
        input.active === undefined ? undefined : this.#versions.get(input.active.imageKey);
      if (now?.environmentEpoch !== appliedEpoch)
        await this.#revertEnvironment(previous.changes, previous.names, appliedEpoch);
      return environmentApplyFailure(error);
    } finally {
      this.#deciding--;
      this.#spareHolds--;
      this.#wantSpare();
    }
  }

  /**
   * Step 1 of an environment apply, in the caller's turn: each name of `changes` is set or deleted
   * in this process's environment, `names` replaces the name list and the environment epoch moves.
   * The spare is dropped, and every boot no key names yet holds the environment before this call:
   * its Worker stops now, before it runs more of the image's code, and its owner boots again.
   * Resolves when the spare and those boots have ended.
   */
  #setEnvironment(
    changes: ExecutorEnvironmentApply["changes"],
    names: readonly string[],
  ): Promise<void> {
    for (const [name, value] of changes) {
      if (value === null) delete process.env[name];
      else process.env[name] = value;
    }
    this.#projectEnvironmentNames = Object.freeze([...names]);
    this.#environmentEpoch++;
    const ended = [this.#dropSpare(), ...[...this.#unregistered.values()].map((end) => end())];
    this.#unregistered.clear();
    return Promise.all(ended).then(() => undefined);
  }

  /**
   * Undo step 1 of a failed apply whose epoch was `failedEpoch`: `changes` (each changed name with
   * the value it had, or null) and `names` (the previous list) are written as an apply writes
   * them, so the epoch moves again and nothing booted since that apply began keeps its values:
   * the spare is dropped, a boot no key names yet is ended and booted again by its owner, and a
   * generation registered at `failedEpoch` is retired whole. The generations registered before
   * hold these values and keep serving. Never rejects.
   */
  async #revertEnvironment(
    changes: ExecutorEnvironmentApply["changes"],
    names: readonly string[],
    failedEpoch: number,
  ): Promise<void> {
    const settled = this.#setEnvironment(changes, names).catch(() => undefined);
    await Promise.all([settled, ...this.#retireEpochs((epoch) => epoch === failedEpoch)]);
  }

  /** What {@link environmentApplyPath} decides from, for the generation `serving` the active image. */
  #environmentApplyFacts(
    serving: LoadedVersion,
    active: NonNullable<ExecutorEnvironmentApply["active"]>,
  ): EnvironmentApplyFacts {
    const manifest = serving.execution.manifest;
    return {
      record:
        serving.interpreted === undefined
          ? undefined
          : serving.interpreted.strict
            ? "strict"
            : "relaxed",
      authored: manifest === undefined ? "unknown" : authoredServerExecutionV1(manifest),
      // A server package, or one a UI module installed in this generation imports
      // (`uiBarePackageRoots`: never in `serverPackages`).
      projectPackage:
        serving.uiProjectPackage ||
        active.serverPackages.some(
          (name) => name !== LUCIDE_PACKAGE && this.#isProjectPackage(name),
        ),
      nodeBuiltin:
        serving.interpreted?.record.hostBindings.some((row) => isBuiltin(row.specifier)) ?? false,
      // The prefix moved the epoch once.
      current: serving.environmentEpoch === this.#environmentEpoch - 1,
      busy:
        serving.interpretedUpdate !== undefined ||
        serving.interpretedCandidate !== undefined ||
        serving.reimportCandidate !== undefined ||
        serving.provisional !== undefined,
      uiFull: serving.uiInstallCount + serving.uiInstalls.size > this.#uiInstallsPerGeneration,
    };
  }

  /**
   * An environment apply's in-place path on `loaded`, the generation serving the active image. For
   * a changed `PUBLIC_` value the caller runs it in a preview turn: program entry points refuse
   * KST_PREVIEW_BLOCKS_DATA_ACCESS `program` (reason `environment-apply`) meanwhile.
   *
   * 1. New UI installs and renders wait (`uiHold`) and the installs in progress and the UI requests
   *    already posted end: a UI module is native code that reads the Worker's whole environment,
   *    so a render reads one environment from start to end and no install outlives the drop of
   *    step 4. An install that linked a project package meanwhile refuses the path.
   * 2. New interpreted calls wait and the running ones drain ({@link #holdAndDrain}): the
   *    application calls, and for a changed `PUBLIC_` value also what a preview's apply drains
   *    (program calls, activations and updates), since only then can a program instance's row
   *    change.
   * 3. `environment-apply` is posted with the changes the prefix wrote to this process's
   *    environment. The Worker writes them to its own environment and
   *    updates its application instance and its program instances all or none
   *    (`applyServerEnvironment`); it applies under one deadline handshake.
   * 4. Applied: the generation holds the new environment (its epoch moves) and its UI installs are
   *    dropped before the UI hold is released, so the next render runs its modules' scopes again.
   *
   * Answers undefined when applied. Otherwise the generation holds its previous environment and
   * state and the answer is the reset the generation path reports: the updater's refusal, a drain
   * that did not end, or a re-evaluated initializer that failed (its code and reason token; never
   * a thrown message, which may hold a value read from the environment). A request that rejects or
   * answers malformed leaves the Worker unknown: it is terminated first.
   */
  async #applyEnvironmentInPlace(
    loaded: LoadedVersion,
    imageKey: string,
    input: Pick<ExecutorEnvironmentApply, "changes" | "names">,
    publicChanged: boolean,
  ): Promise<
    { readonly reason: InterpretedStateResetReason; readonly detail: string } | undefined
  > {
    const running = loaded.interpreted!;
    const deadlineMs = running.record.profile.relaxed.activationResources.deadlineMs;
    const releases: (() => void)[] = [];
    try {
      let resolveHold!: () => void;
      const uiHold = new Promise<void>((resolve) => {
        resolveHold = resolve;
      });
      loaded.uiHold = uiHold;
      releases.push(() => {
        if (loaded.uiHold === uiHold) loaded.uiHold = undefined;
        resolveHold();
      });
      // Every request posted to the Worker that is neither an interpreted call nor a program's,
      // and every install in progress: its caller then meets the hold before it posts.
      const posted = [
        ...[...loaded.pending.values()]
          .filter((pending) => !pending.linked && pending.program === undefined)
          .map((pending) => pending.promise),
        ...loaded.uiInstalls.values(),
      ].map((work) => work.catch(() => undefined));
      if (posted.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const ended = await Promise.race([
          Promise.all(posted).then(() => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), deadlineMs);
            timer.unref?.();
          }),
        ]);
        clearTimeout(timer);
        if (!ended)
          return {
            reason: "drain-timeout",
            detail: `UI renders still running after the ${deadlineMs} ms activation deadline`,
          };
      }
      // An install that was in progress at the decision may have linked one meanwhile.
      if (loaded.uiProjectPackage)
        return {
          reason: "environment-changed",
          detail: "a UI module of the generation imports a project package",
        };
      const hold = await this.#holdAndDrain(
        loaded,
        deadlineMs,
        "server-host.environment-apply",
        publicChanged ? () => this.#previewDrained(loaded) : () => this.#applicationCalls(loaded),
        publicChanged ? () => this.#programWork(loaded) : undefined,
      );
      releases.push(hold.release);
      if (hold.refused !== undefined) return { reason: "drain-timeout", detail: hold.detail! };
      if (loaded.dead !== undefined || loaded.draining || loaded.control === undefined)
        return {
          reason: "alias-rebind-failed",
          detail: "the generation stopped serving before the environment update applied",
        };
      const flags = new Int32Array(new SharedArrayBuffer(8));
      const tailWaitMs = this.#tailWaitMs(loaded);
      const unknown = (): { reason: InterpretedStateResetReason; detail: string } => {
        void loaded.worker.terminate().catch(() => undefined);
        return {
          reason: "environment-changed",
          detail: "the in-place environment update did not answer; its generation was terminated",
        };
      };
      let answer: unknown;
      try {
        answer = await this.#programRequest(
          loaded,
          imageKey,
          {
            type: "environment-apply",
            flags: flags.buffer,
            deadlineMs,
            changes: input.changes,
            names: input.names,
            // What a boot under the new environment bakes into its bootstrap.
            ...(publicChanged ? { publicEnvironment: publicEnvironmentOf(process.env) } : {}),
          },
          {
            kind: "update",
            activationId: "interpreted:environment",
            deadlineMs,
            flags,
            started: false,
          },
          { timeoutMs: tailWaitMs },
        );
      } catch {
        return unknown();
      }
      // The Worker refuses a handshake that arrives after this, so it never applies later.
      if (answer === REQUEST_TIMED_OUT)
        return {
          reason: "drain-timeout",
          detail: `floating work of the running instance still ran after ${tailWaitMs} ms`,
        };
      if (typeof answer !== "object" || answer === null) return unknown();
      const outcome = answer as {
        readonly applied?: unknown;
        readonly reason?: unknown;
        readonly detail?: unknown;
        readonly failed?: unknown;
      };
      if (outcome.applied === true) {
        loaded.environmentEpoch = this.#environmentEpoch;
        this.#dropUiInstalls(loaded);
        return undefined;
      }
      if (outcome.applied !== false) return unknown();
      if (outcome.failed === "initialization-threw" || outcome.failed === "deadline-exceeded")
        return {
          reason: "environment-changed",
          detail: `a declaration re-evaluated under the changed environment failed in place (KST_SERVER_MODULE_INIT_FAILED ${outcome.failed})`,
        };
      if (typeof outcome.reason !== "string") return unknown();
      // A retired instance is a generation that stopped serving before the apply.
      const reason =
        outcome.reason === "retired"
          ? "alias-rebind-failed"
          : IN_PLACE_REFUSALS.has(outcome.reason)
            ? (outcome.reason as InterpretedStateResetReason)
            : "environment-changed";
      return {
        reason,
        detail:
          typeof outcome.detail === "string"
            ? outcome.detail
            : `the in-place environment update was refused while it applied (${outcome.reason})`,
      };
    } finally {
      for (const release of releases.reverse()) release();
    }
  }

  /**
   * Retire whole every live generation whose environment epoch `retired` names
   * ({@link #retireWhole}): after an apply, each of an older epoch, which may hold the previous
   * environment. Answers the disposals.
   */
  #retireEpochs(retired: (epoch: number) => boolean): Promise<void>[] {
    const disposals: Promise<void>[] = [];
    for (const loaded of new Set(this.#versions.values())) {
      if (retired(loaded.environmentEpoch) && loaded.dead === undefined && !loaded.draining)
        disposals.push(this.#retireWhole(loaded));
    }
    return disposals;
  }

  /**
   * An environment apply's generation path. The active image boots a successor with no
   * predecessor, which takes its key at the swap; a successor that cannot boot throws here with
   * nothing retired. Then every other generation of an older environment epoch that is alive and
   * not draining, the replaced one included, is retired whole ({@link #retireWhole}): no alias
   * moves to the successor. An active image with no server code boots nothing, and its key leaves
   * a program Worker started for it, so the next program activation starts another. Answers once
   * every retired generation's disposal has settled; a disposal fault surfaces at its aliases'
   * next lifecycle boundary. `reset` names why the successor's interpreted state is new (KST_SERVER_STATE_RESET).
   */
  async #replaceGenerations(
    active: ExecutorEnvironmentApply["active"],
    reset: { readonly reason: InterpretedStateResetReason; readonly detail: string },
  ): Promise<ExecutorEnvironmentApplied> {
    const disposals: Promise<void>[] = [];
    let applied: ExecutorEnvironmentApplied = Object.freeze({ outcome: "no-server-code" });
    if (active !== undefined) {
      const plan = this.#planLoad(
        active.imageKey,
        active.serverModules,
        active.routes,
        active.logicalVersion,
        active.interpreted,
        active.selectedArtifact,
        false,
      );
      const serving = this.#versions.get(active.imageKey);
      if (plan.kind === "workerless") {
        if (serving !== undefined) {
          disposals.push(this.#retireWhole(serving, active.imageKey));
          serving.aliases.delete(active.imageKey);
          this.#versions.delete(active.imageKey);
        }
      } else {
        const previousRecordId = serving?.interpreted?.recordId;
        const disposition = await this.#bootFresh(
          active,
          "activate",
          previousRecordId === undefined || active.interpreted === undefined
            ? undefined
            : interpretedStateReset(
                reset.reason,
                previousRecordId,
                active.interpreted.recordId,
                reset.detail,
              ),
          (previous) => disposals.push(this.#retireWhole(previous, active.imageKey)),
        );
        applied = Object.freeze({ outcome: "generation", disposition });
      }
    }
    disposals.push(...this.#retireEpochs((epoch) => epoch !== this.#environmentEpoch));
    await Promise.all(disposals);
    return applied;
  }

  /**
   * Retire the generation `loaded` whole: it drains (every alias still mapped to it refuses
   * KST_SERVER_MODULE_UNAVAILABLE `disposing`), each of its program activations is retired in this turn as
   * {@link retireProgram} retires it (later calls refuse KST_PROGRAM_DISPATCH_REFUSED `retired-activation`), and it is
   * disposed, its in-flight calls ending within `disposeWaitMs`. `replacedKey`: an alias a
   * successor took from it, under which a disposal fault is also recorded. Resolves when the
   * disposal settles.
   */
  #retireWhole(loaded: LoadedVersion, replacedKey?: string): Promise<void> {
    if (loaded.dead === undefined) {
      loaded.draining = true;
      for (const activationId of [...loaded.program.keys()])
        void this.retireProgram(activationId).catch(() => undefined);
      if (loaded.finalDisposal === undefined) {
        const aliases = [
          ...new Set([
            ...(replacedKey === undefined ? [] : [replacedKey]),
            ...loaded.aliases.keys(),
          ]),
        ];
        loaded.finalDisposal = this.#disposeLoaded(aliases[0] ?? loaded.logicalVersion, loaded);
        this.#trackCleanup(aliases, loaded.finalDisposal);
      }
    }
    return (loaded.finalDisposal ?? Promise.resolve()).then(
      () => undefined,
      () => undefined,
    );
  }

  async disposeVersion(version: string): Promise<void> {
    if (this.provisionalApplied(version))
      throw new Error(
        `the provisional update applied under ${version} ends through abortProvisional before its key is disposed`,
      );
    this.#workerless.delete(version);
    try {
      const loaded = this.#versions.get(version);
      if (loaded !== undefined) {
        if (this.#versions.get(version) === loaded) this.#versions.delete(version);
        loaded.aliases.delete(version);
        this.#dropUnusedUiInstalls(loaded, version);
        try {
          const aliasPending = [...loaded.pending.values()]
            .filter((entry) => entry.imageKey === version)
            .map((entry) => entry.promise.catch(() => undefined));
          if (loaded.aliases.size === 0) {
            loaded.draining = true;
            loaded.finalDisposal ??= this.#disposeLoaded(version, loaded);
            await loaded.finalDisposal;
          } else {
            await Promise.all(aliasPending);
            // A concurrent retirement may have removed the final alias while
            // this alias was draining. Join that bounded final disposal before
            // reporting this lifecycle boundary complete.
            if (loaded.aliases.size === 0 && loaded.finalDisposal !== undefined) {
              await loaded.finalDisposal;
            }
          }
        } catch (error) {
          this.#recordCleanupFailure(version, error);
        }
      }
      await this.#waitForCleanup(version);
      this.#throwCleanupFailure(version);
    } finally {
      this.#logicalVersions.delete(version);
    }
  }

  async #disposeLoaded(version: string, loaded: LoadedVersion): Promise<void> {
    loaded.draining = true;
    // One `disposeWaitMs` bounds the program pin wait and the in-flight
    // invocation drain together. Activations still live at that deadline are
    // disposed in the Worker, and their pending invocations get the watchdog
    // grace to report it. The interpreter instance retirement below has its own
    // bound, so final disposal waits at most twice `disposeWaitMs` plus that
    // grace before terminating the Worker (plus admitted host operations,
    // which are never cut).
    const drainDeadline = Date.now() + this.#disposeWaitMs;
    // A streamed HTTP body still open here outlived its image pin (host shutdown, or a direct
    // disposal): it is cancelled, and its acknowledgement joins the drain below.
    for (const invocation of loaded.pending.values()) invocation.http?.cancel();
    // A live program activation pins this generation:
    // final disposal waits for it to be retired, bounded like invocations.
    const fencedActivations = await this.#drainProgramPins(loaded, drainDeadline);
    for (const invocation of loaded.pending.values()) clearInvocationWatchdog(invocation);
    const pending = [...loaded.pending.values()].map((entry) =>
      entry.promise.catch(() => undefined),
    );
    let forcedTermination = false;
    let timedOutInvocations: readonly PendingInvocation[] = [];
    if (pending.length > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolveTimeout) => {
        timer = setTimeout(
          resolveTimeout,
          Math.max(drainDeadline - Date.now(), fencedActivations ? this.#watchdogGraceMs : 0),
          "timeout",
        );
        timer.unref?.();
      });
      const result = await Promise.race([
        Promise.all(pending).then(() => "drained" as const),
        timeout,
      ]);
      if (timer !== undefined) clearTimeout(timer);
      if (result === "timeout") {
        forcedTermination = true;
        timedOutInvocations = [...loaded.pending.values()];
        for (const invocation of timedOutInvocations) {
          invocation.settling = true;
        }
      }
    }
    if (forcedTermination) {
      // Once the settling fence is raised, no later Worker packet can admit a
      // new host operation. Let every already admitted operation settle before
      // termination makes the stuck invocation retryable.
      await this.#drainCapabilityCalls(loaded);
    } else if (
      loaded.interpreted !== undefined &&
      loaded.control !== undefined &&
      loaded.dead === undefined
    ) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.#disposeWaitMs);
        timer.unref?.();
        loaded.linkedRetire = () => {
          clearTimeout(timer);
          resolve();
        };
        try {
          loaded.control!.postMessage({ type: "retire-linked" });
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }
    let terminationError: ModuleUnavailableError | undefined;
    try {
      await loaded.worker.terminate();
    } catch (error) {
      terminationError = new ModuleUnavailableError(
        loaded.logicalVersion,
        "worker-crashed",
        `worker termination failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    loaded.control?.close();
    loaded.control = undefined;
    // There is no cancellation contract for a host capability operation. Once
    // admitted, it may already hold a transaction/write. Terminating the worker
    // revokes new calls, but disposal must wait without a second bound so a
    // committed write can never outlive the reported generation disposal.
    await this.#drainCapabilityCalls(loaded);
    if (forcedTermination) {
      const unavailable = new ModuleUnavailableError(
        loaded.logicalVersion,
        "disposal-timeout",
        `worker did not drain within ${this.#disposeWaitMs}ms`,
      );
      loaded.pending.clear();
      for (const invocation of timedOutInvocations) invocation.reject(unavailable);
    }
    this.#releaseProgramRecords(loaded);
    await this.#removeGeneration(loaded.moduleRoot);
    if (terminationError !== undefined) throw terminationError;
  }

  /**
   * Wait until every program activation of `loaded` is retired, or until
   * `deadline` passes. Then fence: no program call is admitted after, and each
   * activation still live is disposed in the Worker, which settles its
   * pending invocations (KST_PROGRAM_DISPATCH_REFUSED) so they join the bounded drain. True when
   * the fence disposed an activation.
   */
  async #drainProgramPins(loaded: LoadedVersion, deadline: number): Promise<boolean> {
    const pinned = (): boolean => loaded.dead === undefined && loaded.program.size > 0;
    if (pinned()) {
      await new Promise<void>((resolveDrain) => {
        const finish = (): void => {
          clearTimeout(timer);
          loaded.programChanged = undefined;
          resolveDrain();
        };
        const timer = setTimeout(finish, Math.max(0, deadline - Date.now()));
        timer.unref?.();
        loaded.programChanged = () => {
          if (!pinned()) finish();
        };
      });
    }
    loaded.programFenced = true;
    if (loaded.dead !== undefined || loaded.control === undefined) return false;
    let fenced = false;
    for (const record of loaded.program.values()) {
      if (record.retirement !== undefined) continue;
      record.state = "retiring";
      fenced = true;
      void this.#programRequest(
        loaded,
        record.sourceReleaseImageId,
        {
          type: "program-retire",
          activationId: record.activationId,
        },
        { kind: "retire", activationId: record.activationId, started: true },
      ).catch(() => undefined);
    }
    return fenced;
  }

  #retiredReason(activationId: string): "retired-activation" | "pin-width-shed" {
    return this.#shedActivationIds.has(activationId) ? "pin-width-shed" : "retired-activation";
  }

  /**
   * Forget every program record of a generation whose Worker is gone or going, releasing its holds,
   * and release the interpreted record's binding reservation.
   */
  #releaseProgramRecords(loaded: LoadedVersion): void {
    loaded.interpretedBindings?.release();
    const records = [...loaded.program.values()];
    for (const { activationId } of records) {
      if (this.#programActivations.get(activationId)?.loaded === loaded) {
        this.#programActivations.delete(activationId);
      }
    }
    loaded.program.clear();
    loaded.programChanged?.();
    for (const record of records) record.release();
  }

  /** Published program activations whose record has not ended (live or retiring), oldest first. */
  programActivations(): readonly {
    readonly activationId: string;
    readonly sourceReleaseImageId: string;
  }[] {
    return [...this.#programActivations.values()].map(({ record }) =>
      Object.freeze({
        activationId: record.activationId,
        sourceReleaseImageId: record.sourceReleaseImageId,
      }),
    );
  }

  /**
   * Host shutdown: refuse new program activations, let the ones already
   * starting settle (each bounded by its activation deadline), then retire
   * every activation within the disposal wait, like {@link retireProgram}.
   * Every source-image hold is released when it resolves.
   */
  async closeProgram(): Promise<void> {
    this.#programClosed = true;
    await Promise.allSettled([...this.#programStarting]);
    await Promise.allSettled(
      [...this.#programActivations.keys()].map((id) => this.retireProgram(id)),
    );
  }

  async disposeAll(): Promise<void> {
    const spareClosed = this.#closeSpare().then(
      () => undefined,
      (error: unknown) => error,
    );
    try {
      const spareFault = await spareClosed;
      await Promise.all(this.#earlyUpdates);
      await Promise.all([...this.#early.keys()].map((early) => early.discard("closed")));
      // Closing ends every applied provisional update with its generation, unreported, and
      // disposes a provisional generation with the other aliases.
      await this.#generationPrepared?.supersede();
      if (this.#provisionalGeneration !== undefined) {
        this.#provisionalGeneration.ending = true;
        this.#provisionalGeneration = undefined;
        workCount("server-host.preview.generation.disposed");
      }
      for (const loaded of new Set(this.#versions.values())) {
        if (loaded.provisional === undefined) continue;
        loaded.provisional.ending = true;
        this.#loseProvisional(loaded);
      }
      const aliases = [...this.#versions.keys()];
      const settled = await Promise.allSettled(
        aliases.map((version) => this.disposeVersion(version)),
      );
      await this.#waitForCleanup();
      const failures = [
        ...(spareFault === undefined ? [] : [spareFault]),
        ...settled.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
        ...[...this.#cleanupFailures.values()].flat(),
      ];
      this.#cleanupFailures.clear();
      if (failures.length > 0) throw failures[0];
    } finally {
      this.#logicalVersions.clear();
    }
  }

  async #handleCapabilityCall(
    version: string,
    loaded: LoadedVersion,
    message: Extract<ParentMessage, { readonly type: "capability-call" }>,
  ): Promise<void> {
    const invocation = loaded.pending.get(message.requestId);
    if (loaded.dead !== undefined) {
      this.#postCapabilityResult(version, loaded, message.requestId, {
        type: "capability-result",
        callId: message.callId,
        ok: false,
        error: workerErrorFromUnknown(loaded.dead),
      });
      return;
    }
    if (
      invocation === undefined ||
      invocation.settling ||
      invocation.capabilityCall === undefined
    ) {
      this.#postCapabilityResult(version, loaded, message.requestId, {
        type: "capability-result",
        callId: message.callId,
        ok: false,
        error: {
          name: "ModuleContextUnavailableError",
          message: "capability is unavailable outside an active module request",
          code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
          fault: "user",
        },
      });
      return;
    }
    const operation = this.#performCapabilityCall(
      version,
      loaded,
      invocation.capabilityCall,
      message,
    );
    invocation.capabilityCalls.add(operation);
    loaded.capabilityCalls.add(operation);
    try {
      await operation;
    } finally {
      invocation.capabilityCalls.delete(operation);
      loaded.capabilityCalls.delete(operation);
    }
  }

  async #performCapabilityCall(
    version: string,
    loaded: LoadedVersion,
    capabilityCall: ModuleCapabilityCall,
    message: Extract<ParentMessage, { readonly type: "capability-call" }>,
  ): Promise<void> {
    try {
      const value = await capabilityCall(
        message.path,
        admitWorkerDatabasePacketArgs(
          message.path,
          message.args,
          message.trustedDatabasePacket === true,
        ),
        { system: message.system === true },
      );
      this.#postCapabilityResult(version, loaded, message.requestId, {
        type: "capability-result",
        callId: message.callId,
        ok: true,
        value,
      });
    } catch (error) {
      this.#postCapabilityResult(version, loaded, message.requestId, {
        type: "capability-result",
        callId: message.callId,
        ok: false,
        error: workerErrorFromUnknown(error),
      });
    }
  }

  #postCapabilityResult(
    version: string,
    loaded: LoadedVersion,
    requestId: number,
    message:
      | {
          readonly type: "capability-result";
          readonly callId: number;
          readonly ok: true;
          readonly value: unknown;
        }
      | {
          readonly type: "capability-result";
          readonly callId: number;
          readonly ok: false;
          readonly error: WorkerError;
        },
  ): void {
    try {
      if (loaded.control === undefined)
        throw new Error("private worker control port is unavailable");
      loaded.control.postMessage(message);
    } catch (error) {
      const unavailable = new ModuleUnavailableError(
        loaded.logicalVersion,
        "route-not-loaded",
        `capability result could not cross the worker boundary: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        if (loaded.control === undefined)
          throw new Error("private worker control port is unavailable");
        loaded.control.postMessage({
          type: "capability-result",
          callId: message.callId,
          ok: false,
          error: workerErrorFromUnknown(unavailable),
        });
      } catch {
        // A closed worker is settled by its error/exit listener. If the port
        // failed while the worker remains live, settle this exact invocation.
        const invocation = loaded.pending.get(requestId);
        if (invocation !== undefined && !invocation.settling) {
          invocation.settling = true;
          clearInvocationWatchdog(invocation);
          loaded.pending.delete(requestId);
          invocation.reject(unavailable);
        }
      }
    }
  }

  async #materializePackages(
    version: string,
    moduleRoot: string,
    serverPackages: readonly string[],
  ): Promise<void> {
    const unique = new Set<string>();
    for (const specifier of serverPackages) {
      if (unique.has(specifier)) {
        throw new ModuleUnavailableError(
          version,
          "invalid-layout",
          `duplicate server package ${JSON.stringify(specifier)}`,
          { specifier },
        );
      }
      unique.add(specifier);
      // The loader generates its modules from the release's assets.
      if (specifier === LUCIDE_PACKAGE) continue;
      const segments = packageSegments(version, specifier);
      const source = await this.#packageSource(version, specifier, segments);
      const destination = join(moduleRoot, "node_modules", ...segments);
      await mkdir(dirname(destination), { recursive: true });
      try {
        await symlink(source, destination, "junction");
      } catch {
        const existing = await lstat(destination).catch(() => undefined);
        if (
          existing === undefined ||
          (await realpath(destination).catch(() => undefined)) !== source
        ) {
          throw new ModuleUnavailableError(
            version,
            "package-unavailable",
            `package link could not be materialized: ${specifier}`,
            { specifier },
          );
        }
      }
    }
  }

  /**
   * Whether `name` is a project package ({@link ModulePackageSources}): not `karst`, not a
   * runtime package and not a runtime-only name.
   */
  #isProjectPackage(name: string): boolean {
    return (
      name !== "karst" &&
      !MODULE_RUNTIME_PACKAGES.has(name) &&
      !this.#packageSources.runtimeOnly.has(name)
    );
  }

  async #packageSource(
    version: string,
    specifier: string,
    segments: readonly string[] = packageSegments(version, specifier),
  ): Promise<string> {
    const { runtime, project } = this.#packageSources;
    const name = segments.join("/");
    // The project's `karst` is the running release (the release check holds its lock entry to
    // the release), so it is a runtime copy where the runtime roots hold none (a runtime
    // built outside an installed package).
    const roots =
      project === undefined
        ? runtime
        : name === "karst"
          ? [...runtime, project]
          : this.#isProjectPackage(name)
            ? [project]
            : runtime;
    for (const root of roots) {
      try {
        return await realpath(join(root, ...segments));
      } catch {
        // Try the next runtime root. The final miss is coded below.
      }
    }
    throw new ModuleUnavailableError(
      version,
      "package-unavailable",
      `declared package is absent at serve time: ${specifier}`,
      { specifier },
    );
  }
}
