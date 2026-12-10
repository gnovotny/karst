import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
// @vitest-environment jsdom
import { parseSync } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solidRuntime from "solid-js";
import {
  createComponent,
  createEffect,
  createSignal,
  flush,
  getOwner,
  resetErrorHalt,
  type Component,
  type Setter,
} from "solid-js";
import * as solidWebRuntime from "@solidjs/web";
import { render } from "@solidjs/web";
import type { NormProject } from "@karst/nf-transform";

import { type SiteRecord, type SlotId } from "@karst/atlas";

import { clientInputForRevision, type EmitRevisionInput } from "../src";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import {
  emitRevision as emitRevisionWithAuthority,
  type EcosystemBundleBuilder,
} from "../src/compile/emit-revision";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import {
  clearFaults,
  clientFaults,
  ClientExecutionError,
  recordFault,
} from "../../client-runtime/src/image/faults";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { markComponentCause } from "../../client-runtime/src/execution-error";
import {
  KST_UNCAUGHT_REACTIVE_ERROR,
  KST_DUPLICATE_ERROR_HANDLER_INSTALL,
  KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER,
} from "../../client-runtime/src/image/patch-codes";
import type { LoaderDiagnostic } from "../../client-runtime/src/image/patch-loader";
import {
  clearSiteTables,
  createSiteBook,
  lastUnjoinable,
  setSiteModuleUrl,
} from "../../client-runtime/src/image/sites";
import {
  containGeneratedRootFault,
  installClientExecutionErrorHandler,
} from "../../client-runtime/src/image/unhandled-error";
import {
  InterpError,
  mintCallableHandleDiagnostic,
  mintInterpreterHostAbort,
} from "@karst/nf-interpreter/evaluator";
import {
  clientInterpreterAbort,
  clientInterpreterStopDiagnostic,
} from "../../client-runtime/src/shared-client-adapter";

const SLOT: SlotId = "app/main.tsx#TaskList";
const FRAME_URL = "http://client.test/task-list.js";
const CLIENT_RUNTIME_SYMBOL = "karst.test.client-executor-runtime";
const clientRuntime = Object.freeze({ ...solidRuntime, ...solidWebRuntime });

let clientEcosystemBuilder: Promise<EcosystemBundleBuilder> | undefined;

function composedClientEcosystemBuilder(): Promise<EcosystemBundleBuilder> {
  clientEcosystemBuilder ??= Promise.all([
    frozenClientLibraryFixture(),
    frozenEcosystemModuleFixture(),
  ]).then(([library, ecosystem]) => Object.assign(async () => ecosystem, { library }));
  return clientEcosystemBuilder;
}

type Diagnostic = LoaderDiagnostic;
type Installation = { uninstall(): void };

const mounted: Array<() => void> = [];
const installations: Installation[] = [];

function framedError(message: string, url = FRAME_URL, line = 7, column = 4): Error {
  const error = new Error(message);
  error.stack = `Error: ${message}\n    at TaskList (${url}:${line}:${column})`;
  return error;
}

function registerSite(record: SiteRecord, url = FRAME_URL): void {
  const book = createSiteBook();
  setSiteModuleUrl(url);
  book.register(SLOT, { [record.id]: record });
  setSiteModuleUrl(undefined);
}

async function inputFor(source: string): Promise<EmitRevisionInput> {
  const derived = await deriveProject([{ path: "app/main.tsx", source }]);
  const project: NormProject = {
    autofixCount: derived.autofixCount,
    rewrites: Object.freeze([]),
    classDegrades: [],
    files: derived.files.map((file) => ({
      path: file.path,
      nf: file.module.nf,
      imports: file.imports,
    })),
  };
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "todo",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(
      derived,
      Object.freeze({
        sessionId: "unhandled-error-test",
        walEpoch: "unhandled-error-test-v1",
        seq: 0,
        projectId: `npr2_b3:${"6".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      }),
    ),
  });
  if (input === undefined) throw new Error("clientInputForRevision returned undefined");
  return input;
}

function dataModule(source: string): string {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
}

function rewriteClientImports(code: string): string {
  const ast = parseSync(code, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    filename: "client-fault.js",
  });
  if (ast === null) throw new Error("client module parse returned no AST");

  const runtime = clientRuntime as Record<string, unknown>;
  const stubs = new Map<string, string>();
  for (const statement of ast.program.body) {
    if (statement.type !== "ImportDeclaration" || stubs.has(statement.source.value)) continue;
    const names = new Set<string>();
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier") {
        throw new Error(`client module used unsupported ${specifier.type}`);
      }
      const imported = specifier.imported;
      const name = imported.type === "Identifier" ? imported.name : imported.value;
      if (!Object.hasOwn(runtime, name)) {
        throw new Error(`solid-js test runtime has no ${name} export`);
      }
      names.add(name);
    }
    const exports = [
      `const runtime = globalThis[Symbol.for(${JSON.stringify(CLIENT_RUNTIME_SYMBOL)})];`,
      ...[...names].map((name) => `export const ${name} = runtime[${JSON.stringify(name)}];`),
    ];
    stubs.set(statement.source.value, dataModule(exports.join("\n")));
  }

  const replacements: Array<{ start: number; end: number; text: string }> = [];
  for (const statement of ast.program.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.source.start == null ||
      statement.source.end == null
    )
      continue;
    const stub = stubs.get(statement.source.value);
    if (stub === undefined) continue;
    replacements.push({
      start: statement.source.start,
      end: statement.source.end,
      text: JSON.stringify(stub),
    });
  }
  let rewritten = code;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    rewritten = `${rewritten.slice(0, replacement.start)}${replacement.text}${rewritten.slice(replacement.end)}`;
  }
  return rewritten;
}

async function evaluateClientModule(bytes: Uint8Array): Promise<{
  readonly default: (store: ClientExecutionContext) => void;
}> {
  (globalThis as Record<PropertyKey, unknown>)[Symbol.for(CLIENT_RUNTIME_SYMBOL)] = clientRuntime;
  const code = rewriteClientImports(new TextDecoder().decode(bytes));
  const loaded = (await import(dataModule(code))) as { readonly default?: unknown };
  if (typeof loaded.default !== "function") throw new Error("client module has no default entry");
  return loaded as { readonly default: (store: ClientExecutionContext) => void };
}

async function emitColdFixture(source: string) {
  const HostTextEncoder = globalThis.TextEncoder;
  globalThis.TextEncoder = class RealmTextEncoder extends HostTextEncoder {
    override encode(input?: string): Uint8Array<ArrayBuffer> {
      const hostBytes = super.encode(input);
      const buffer = new ArrayBuffer(hostBytes.byteLength);
      const bytes = new Uint8Array(buffer);
      bytes.set(hostBytes);
      return bytes;
    }
  };
  try {
    return await emitRevisionWithAuthority(
      await inputFor(source),
      await composedClientEcosystemBuilder(),
    );
  } finally {
    globalThis.TextEncoder = HostTextEncoder;
  }
}

function install(
  emit: (diagnostic: Diagnostic) => void,
  slotOfNode: (node: object) => SlotId | undefined,
): Installation {
  const installation = installClientExecutionErrorHandler({ emit, slotOfNode });
  installations.push(installation);
  return installation;
}

function mountThrowingEffect(
  error: Error,
  owners: WeakMap<object, SlotId> | undefined,
): {
  readonly host: HTMLElement;
  readonly failWithSibling: () => void;
  readonly recover: () => void;
  readonly writeSibling: (value: string) => void;
} {
  let setValue!: Setter<string>;
  let setSibling!: Setter<string>;

  function App() {
    const owner = getOwner();
    if (owner !== null && owners !== undefined) owners.set(owner, SLOT);

    const [value, writeValue] = createSignal("good");
    const [shown, setShown] = createSignal("good");
    const [sibling, writeSibling] = createSignal("sibling-0");
    const [shownSibling, setShownSibling] = createSignal("sibling-0");
    setValue = writeValue;
    setSibling = writeSibling;

    createEffect(
      () => value(),
      (next) => {
        if (next === "bad") throw error;
        setShown(next);
      },
    );
    createEffect(
      () => sibling(),
      (next) => {
        setShownSibling(next);
      },
    );

    return (
      <div>
        <span data-value>{shown()}</span>
        <span data-sibling>{shownSibling()}</span>
      </div>
    );
  }

  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => <App />, host);
  mounted.push(() => {
    dispose();
    host.remove();
  });
  flush();

  return {
    host,
    failWithSibling() {
      setValue("bad");
      setSibling("sibling-1");
      flush();
    },
    recover() {
      setValue("good-2");
      flush();
    },
    writeSibling(value) {
      setSibling(value);
      flush();
    },
  };
}

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!();
  while (installations.length > 0) installations.pop()!.uninstall();
  resetErrorHalt();
  flush();
  clearSiteTables();
  clearFaults();
  setSiteModuleUrl(undefined);
  delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for(CLIENT_RUNTIME_SYMBOL)];
  vi.restoreAllMocks();
});

describe("the client unhandled-error boundary", () => {
  it("keeps async handler state and instance ownership across held continuations", async () => {
    const source = `import { createSignal } from "solid-js";
function TaskList(props: { instance: string; hold: (instance: string) => Promise<void> }) {
  const [log, setLog] = createSignal("");
  async function run(event: Event & { currentTarget: HTMLButtonElement }) {
    const instance = event.currentTarget.getAttribute("data-instance") || "";
    setLog((current) => current + "before;");
    try {
      await props.hold(instance);
      setLog((current) => current + "after;");
    } catch {
      setLog((current) => current + "caught;");
    } finally {
      setLog((current) => current + "finally;");
    }
  }
  return <button data-instance={props.instance} onClick={run}><span data-log>{log()}</span></button>;
}
`;
    const emitted = await emitColdFixture(source);
    const module = await evaluateClientModule(emitted.cold.bytes);
    const store = installClientExecution();
    mounted.push(() => store.dispose());
    setSiteModuleUrl(emitted.cold.url);
    try {
      module.default(store);
    } finally {
      setSiteModuleUrl(undefined);
    }

    let resolveB!: () => void;
    let rejectA!: (reason: unknown) => void;
    const held = new Map<string, Promise<void>>([
      [
        "a",
        new Promise<void>((_resolve, reject) => {
          rejectA = reject;
        }),
      ],
      [
        "b",
        new Promise<void>((resolve) => {
          resolveB = resolve;
        }),
      ],
    ]);
    const Comp = store._$ref(SLOT) as Component<{
      instance: string;
      hold: (instance: string) => Promise<void>;
    }>;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const dispose = render(
      () => (
        <div>
          {createComponent(Comp, { instance: "a", hold: (instance) => held.get(instance)! })}
          {createComponent(Comp, { instance: "b", hold: (instance) => held.get(instance)! })}
        </div>
      ),
      host,
    );
    mounted.push(() => {
      dispose();
      host.remove();
    });
    flush();

    const buttonA = host.querySelector<HTMLButtonElement>('[data-instance="a"]')!;
    const buttonB = host.querySelector<HTMLButtonElement>('[data-instance="b"]')!;
    const logOf = (button: HTMLButtonElement): string =>
      button.querySelector("[data-log]")?.textContent ?? "";
    buttonA.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    buttonB.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();
    expect(logOf(buttonA)).toBe("before;");
    expect(logOf(buttonB)).toBe("before;");

    resolveB();
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(logOf(buttonA)).toBe("before;");
    expect(logOf(buttonB)).toBe("before;after;finally;");

    rejectA(new Error("held rejection"));
    await Promise.resolve();
    await Promise.resolve();
    flush();
    expect(logOf(buttonA)).toBe("before;caught;finally;");
    expect(logOf(buttonB)).toBe("before;after;finally;");
  }, 30_000);

  it("recovers a slot-owned apply throw at last-good while siblings and later writes flush", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const record: SiteRecord = {
      id: "s7",
      nfId: "nf:task-list-title",
      decl: SLOT,
      span: [7, 1, 7, 12],
    };
    registerSite(record);
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );
    const app = mountThrowingEffect(framedError("slot apply failed"), owners);

    app.failWithSibling();
    expect(app.host.querySelector("[data-value]")?.textContent).toBe("good");
    expect(app.host.querySelector("[data-sibling]")?.textContent).toBe("sibling-1");
    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          slot: SLOT,
          nfId: record.nfId,
          span: JSON.stringify(record.span),
        },
        repairId: "fix-node-body",
      },
    ]);
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("REACTIVITY_HALTED");

    app.recover();
    expect(app.host.querySelector("[data-value]")?.textContent).toBe("good-2");
  });

  it("halts a client-runtime effect with no slot ancestor and reports its raw location and its cut cause", () => {
    const diagnostics: Diagnostic[] = [];
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      () => undefined,
    );
    // An oversized code and message are cut, so the report stays within the diagnostic wire bound.
    const message = `system apply failed ${"m".repeat(600)}`;
    const code = `KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING${"x".repeat(100)}`;
    const app = mountThrowingEffect(Object.assign(framedError(message), { code }), undefined);

    expect(() => app.failWithSibling()).toThrow(/system apply failed/);
    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR_WITHOUT_OWNER,
        fault: "system",
        params: {
          url: FRAME_URL,
          line: "7",
          column: "4",
          causeCode: code.slice(0, 64),
          causeMessage: message.slice(0, 240),
        },
        repairId: "report-system-fault",
      },
    ]);
    expect(consoleError.mock.calls.flat().join(" ")).toContain("REACTIVITY_HALTED");
    expect(app.host.querySelector("[data-value]")?.textContent).toBe("good");
    app.writeSibling("sibling-after-halt");
    expect(app.host.querySelector("[data-sibling]")?.textContent).toBe("sibling-0");
  });

  it("restores upstream halt behavior after uninstall", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const installation = install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );
    const app = mountThrowingEffect(framedError("uninstalled handler"), owners);
    installation.uninstall();

    expect(() => app.failWithSibling()).toThrow(/uninstalled handler/);
    expect(diagnostics).toEqual([]);
  });

  it("publishes a runtime-coded fault under its own code when its owned frame cannot join, keeping the slot on the miss record", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    const record: SiteRecord = {
      id: "s19",
      nfId: "nf:joined-exactly",
      decl: SLOT,
      span: [7, 2, 7, 8],
    };
    registerSite(record);
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );

    mountThrowingEffect(framedError("joined"), owners).failWithSibling();
    // An interpreter host abort minted inside the runtime: its frame joins no authored site, and the
    // report is the abort's own diagnostic with exactly its row's params.
    const abort = mintInterpreterHostAbort({
      code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { reason: "entry-missing", detail: "app/home.tsx#Home" },
      },
      detail: "the client projection publishes no entry app/home.tsx#Home",
    });
    mountThrowingEffect(abort, owners).failWithSibling();
    // This runtime's own coded fault, thrown from an unregistered runtime frame.
    const coded = new ClientExecutionError(
      "KST_SLOT_NOT_DEFINED",
      "slot is not defined",
      "system",
      {
        slot: "app/gone.tsx#Gone",
      },
    );
    coded.stack = framedError(coded.message, "http://client.test/unregistered.js", 91, 6).stack!;
    mountThrowingEffect(coded, owners).failWithSibling();

    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          slot: SLOT,
          nfId: record.nfId,
          span: JSON.stringify(record.span),
        },
        repairId: "fix-node-body",
      },
      {
        code: "KST_PROGRAM_CLIENT_RENDER_REFUSED",
        fault: "system",
        params: { reason: "entry-missing", detail: "app/home.tsx#Home" },
        repairId: "report-system-fault",
      },
      {
        code: "KST_SLOT_NOT_DEFINED",
        fault: "system",
        params: { slot: "app/gone.tsx#Gone" },
        repairId: "report-system-fault",
      },
    ]);
    // The miss stays on the fault channel, naming the owner slot and the fault it replaced.
    expect(lastUnjoinable()).toMatchObject({
      code: "KST_FAULT_SITE_UNJOINABLE",
      params: {
        slot: SLOT,
        url: "http://client.test/unregistered.js",
        line: "91",
        column: "6",
        causeCode: "KST_SLOT_NOT_DEFINED",
      },
    });
  });

  it("reports a marked user fault an owned effect throws as KST_UNCAUGHT_REACTIVE_ERROR at its owner, with it as the cause", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );
    const framed = <E extends Error>(error: E): E => {
      error.stack = framedError(error.message, "http://client.test/runtime.js", 12, 3).stack!;
      return error;
    };
    // A server function's typed answer, as `throwCoded` raises it: its message and its params.
    mountThrowingEffect(
      framed(
        markComponentCause(
          new ClientExecutionError(
            "KST_REQUIRED_FIELD_MISSING",
            'KST_REQUIRED_FIELD_MISSING: required field "name" missing',
            "user",
            { entity: "Item", field: "name", detail: 'required field "name" missing' },
            "correct-write-value",
          ),
        ),
      ),
      owners,
    ).failWithSibling();
    // A managed read's argument refusal, marked where it is built.
    mountThrowingEffect(
      framed(
        markComponentCause(
          new ClientExecutionError(
            "KST_SERVER_OPERATION_INPUT_REFUSED",
            "managed Router query arguments refused: type-mismatch",
            "user",
            { reason: "type-mismatch", path: ["0"], queryId: "query-todos" },
            "correct-server-operation-input",
          ),
        ),
      ),
      owners,
    ).failWithSibling();
    // An unmarked user fault naming its declaration keeps its own code, repair and params.
    mountThrowingEffect(
      framed(
        new ClientExecutionError(
          "KST_APP_CLIENT_UPDATE_FAILED",
          "application in-place update failed",
          "user",
          { reason: "component-failed", declaration: "app/main.tsx#Other" },
          "fix-client-update",
        ),
      ),
      owners,
    ).failWithSibling();

    const raw = { slot: SLOT, url: "http://client.test/runtime.js", line: "12", column: "3" };
    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          ...raw,
          causeCode: "KST_REQUIRED_FIELD_MISSING",
          causeMessage: 'required field "name" missing entity=Item field=name',
        },
        repairId: "fix-node-body",
      },
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          ...raw,
          causeCode: "KST_SERVER_OPERATION_INPUT_REFUSED",
          causeMessage:
            'managed Router query arguments refused: type-mismatch path=["0"] queryId=query-todos reason=type-mismatch',
        },
        repairId: "fix-node-body",
      },
      {
        code: "KST_APP_CLIENT_UPDATE_FAILED",
        fault: "user",
        params: { reason: "component-failed", declaration: "app/main.tsx#Other" },
        repairId: "fix-client-update",
      },
    ]);
  });

  it("publishes a stopped instance's KST_PROGRAM_CLIENT_INSTANCE_STOPPED refusal under its own code, omitting a null cause code", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );
    // The abort a stopped instance stores after an uncoded authored throw, as a held callback
    // entered later from an ESM effect rethrows it.
    const stop = clientInterpreterStopDiagnostic(
      "uncaught-error",
      { activationId: "act-1", revisionId: "rev-1" },
      new Error("authored throw"),
    );
    mountThrowingEffect(
      clientInterpreterAbort(stop, "Client interpreter instance stopped (uncaught-error)"),
      owners,
    ).failWithSibling();

    expect(diagnostics).toEqual([
      {
        code: "KST_PROGRAM_CLIENT_INSTANCE_STOPPED",
        fault: "user",
        params: { reason: "uncaught-error", activationId: "act-1", programRevisionId: "rev-1" },
        repairId: "resubmit-program",
      },
    ]);
  });

  it("publishes interpreter-minted coded faults under their own code, fault and repair", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );
    // A retired instance's held closure; its row lists no repair.
    mountThrowingEffect(
      new InterpError("KST_INTERPRETER_EVALUATION_INVALID", "interpreter instance is retired"),
      owners,
    ).failWithSibling();
    mountThrowingEffect(mintCallableHandleDiagnostic("retired-instance"), owners).failWithSibling();

    expect(diagnostics).toEqual([
      {
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        fault: "system",
        params: {},
        repairId: "",
      },
      {
        code: "KST_CALLABLE_HANDLE_INVALID",
        fault: "user",
        params: { reason: "retired-instance" },
        repairId: "reacquire-callable",
      },
    ]);
  });

  it("classifies one system interpreter fault as system on both the instance stop and the global handler", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );
    const crossing = new InterpError(
      "KST_RELAXED_VALUE_AT_STRICT_CROSSING",
      "relaxed closure reached a strict crossing",
    );

    const stop = clientInterpreterStopDiagnostic(
      "aborted",
      { activationId: "act-1", revisionId: "rev-1" },
      crossing,
    );
    mountThrowingEffect(crossing, owners).failWithSibling();

    expect(stop).toMatchObject({ fault: "system", reason: "system-abort" });
    expect(diagnostics).toEqual([
      { code: "KST_RELAXED_VALUE_AT_STRICT_CROSSING", fault: "system", params: {}, repairId: "" },
    ]);
  });

  it("reports KST_UNCAUGHT_REACTIVE_ERROR for an owned throw whose prototype trap throws, without throwing itself", () => {
    const diagnostics: Diagnostic[] = [];
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      () => undefined,
    );
    const hostile = new Proxy(framedError("hostile"), {
      getPrototypeOf() {
        throw new Error("prototype trap");
      },
    });
    // The Solid kernel's own status wrapper reads the prototype before the lane hook sees an
    // effect's throw, so the owned path is driven through the generated root's fault port: the
    // slot whose body threw the error owns it.
    recordFault(SLOT, hostile);

    expect(containGeneratedRootFault(hostile)).toBe(true);
    // V8's `stack` accessor refuses a Proxy receiver, so the raw location is unknown.
    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: { slot: SLOT, url: "<unknown>", line: "0", column: "0", causeMessage: "hostile" },
        repairId: "fix-node-body",
      },
    ]);
  });

  it("reports an uncoded owned error whose frame cannot join as KST_UNCAUGHT_REACTIVE_ERROR at its slot and raw location", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );

    mountThrowingEffect(
      framedError("authored failure", "http://client.test/unregistered.js", 91, 6),
      owners,
    ).failWithSibling();
    // A plain error carrying a code is not a runtime fault: its code is not trusted.
    const shaped = Object.assign(
      framedError("shaped like a fault", "http://client.test/unregistered.js", 12, 3),
      {
        code: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING",
        fault: "system",
        repair: { id: "report-system-fault", params: {} },
      },
    );
    mountThrowingEffect(shaped, owners).failWithSibling();

    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          slot: SLOT,
          url: "http://client.test/unregistered.js",
          line: "91",
          column: "6",
          causeMessage: "authored failure",
        },
        repairId: "fix-node-body",
      },
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          slot: SLOT,
          url: "http://client.test/unregistered.js",
          line: "12",
          column: "3",
          causeCode: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING",
          causeMessage: "shaped like a fault",
        },
        repairId: "fix-node-body",
      },
    ]);
    expect(lastUnjoinable()).toMatchObject({
      code: "KST_FAULT_SITE_UNJOINABLE",
      params: { slot: SLOT, causeCode: "KST_PROGRAM_CROSS_HOST_RESOLVER_MISSING" },
    });
  });

  it("does not treat a message ending in a registered location as a V8 frame", () => {
    const owners = new WeakMap<object, SlotId>();
    const diagnostics: Diagnostic[] = [];
    registerSite({
      id: "s-forged",
      nfId: "nf:forged-node",
      decl: SLOT,
      span: [7, 1, 7, 12],
    });
    const forged = new Error(`forged (${FRAME_URL}:7:4)`);
    forged.stack = `Error: forged (${FRAME_URL}:7:4)`;
    install(
      (diagnostic) => diagnostics.push(diagnostic),
      (node) => owners.get(node),
    );

    mountThrowingEffect(forged, owners).failWithSibling();

    expect(diagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          slot: SLOT,
          url: "<unknown>",
          line: "0",
          column: "0",
          causeMessage: forged.message,
        },
        repairId: "fix-node-body",
      },
    ]);
  });

  it("still halts with the original error when the no-slot emitter throws", () => {
    const original = framedError("system apply failed");
    const emitterFailure = new Error("diagnostic transport failed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    install(
      () => {
        throw emitterFailure;
      },
      () => undefined,
    );
    const app = mountThrowingEffect(original, undefined);

    let caught: unknown;
    try {
      app.failWithSibling();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(original);
    expect(clientFaults().some((fault) => fault.error === emitterFailure)).toBe(true);
    expect(consoleError.mock.calls.flat().join(" ")).toContain("REACTIVITY_HALTED");

    app.writeSibling("sibling-after-halt");
    expect(app.host.querySelector("[data-sibling]")?.textContent).toBe("sibling-0");
  });

  it("still recovers and records the original error when the slot emitter throws", () => {
    const owners = new WeakMap<object, SlotId>();
    const original = framedError("slot apply failed");
    const emitterFailure = new Error("diagnostic transport failed");
    install(
      () => {
        throw emitterFailure;
      },
      (node) => owners.get(node),
    );
    const app = mountThrowingEffect(original, owners);

    expect(() => app.failWithSibling()).not.toThrow();
    expect(app.host.querySelector("[data-value]")?.textContent).toBe("good");
    expect(app.host.querySelector("[data-sibling]")?.textContent).toBe("sibling-1");
    expect(clientFaults().some((fault) => fault.error === original)).toBe(true);
    expect(clientFaults().some((fault) => fault.error === emitterFailure)).toBe(true);
  });

  it("refuses a second live installation instead of replacing the handler", () => {
    const owners = new WeakMap<object, SlotId>();
    const firstDiagnostics: Diagnostic[] = [];
    const record: SiteRecord = {
      id: "s-first-handler",
      nfId: "nf:first-handler",
      decl: SLOT,
      span: [7, 1, 7, 12],
    };
    registerSite(record);
    const first = install(
      (diagnostic) => firstDiagnostics.push(diagnostic),
      (node) => owners.get(node),
    );

    let refusal: unknown;
    try {
      installClientExecutionErrorHandler({ emit: () => undefined, slotOfNode: () => undefined });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ClientExecutionError);
    expect(refusal).toMatchObject({
      code: KST_DUPLICATE_ERROR_HANDLER_INSTALL,
      fault: "system",
      params: { reason: "handler-already-installed" },
    });

    mountThrowingEffect(framedError("first handler remains live"), owners).failWithSibling();
    expect(firstDiagnostics).toEqual([
      {
        code: KST_UNCAUGHT_REACTIVE_ERROR,
        fault: "user",
        params: {
          slot: SLOT,
          nfId: record.nfId,
          span: JSON.stringify(record.span),
        },
        repairId: "fix-node-body",
      },
    ]);

    first.uninstall();
    const replacement = install(
      () => undefined,
      () => undefined,
    );
    replacement.uninstall();
  });
});
