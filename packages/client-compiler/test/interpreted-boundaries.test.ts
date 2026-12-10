// @vitest-environment jsdom
import { interpretedClientTransportOfLaneInputV1 } from "../src/compile/interpreted-client-transport";
import { expect, test } from "vitest";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { createErrorBoundary } from "solid-js/internal";
import { normalizeProjectModules } from "@karst/nf-transform";
import { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { defineInterpretedSlots } from "@karst/client-runtime/application-client";
import {
  componentRenderDiagnostic,
  installInterpreterInstance,
} from "@karst/client-runtime/shared-client-adapter";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { clientInputForRevision } from "../src/compile/client-input";
import { installClientExecution } from "../../client-runtime/src/image/install";
import {
  installClientExecutionErrorHandler,
  mountingRevisionRoot,
} from "../../client-runtime/src/image/unhandled-error";
import type { LoaderDiagnostic } from "../../client-runtime/src/image/patch-loader";
import { anySlotFailing, ClientExecutionError } from "../../client-runtime/src/image/faults";
import {
  markComponentCause,
  markManagedQueryFailure,
} from "../../client-runtime/src/execution-error";
import { producerFault } from "@karst/server-operation/query";
import { mountRouteLevel } from "../../client-runtime/src/image/chain";
import { template, withoutHostRetention } from "../../client-runtime/src/image/web-backend";

const library = { ...web, ...solid };
const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const noPorts = {
  bindServerOperation: (): never => {
    throw new Error("unexpected operation");
  },
  bindManagedRouterAction: (): never => {
    throw new Error("unexpected action");
  },
  bindNativeRouterQuery: (): never => {
    throw new Error("unexpected query");
  },
};
const main = `import { createSignal } from "solid-js";
import { Broken } from "./broken";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <section><button id="healthy" onClick={() => setCount(count() + 1)}>{count()}</button><Broken /></section>;
}`;

const CLIENT_LIBRARY_ID = `b3:${"1".repeat(32)}`;

async function prepare(
  broken: string,
  seq = 0,
  app = main,
  installedLibraryIdOf: (specifier: string) => string = () => CLIENT_LIBRARY_ID,
) {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: app },
      { path: "app/broken.tsx", source: broken },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    projectId,
    sessionId: "boundaries",
    walEpoch: "epoch",
    seq,
  });
  const transport = clientInputForRevision({
    routing: undefined,
    project,
    projectId,
    authoredSiteRoster,
  });
  return prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: "app/main.tsx#App",
    transport: interpretedClientTransportOfLaneInputV1(transport),
    installedLibraryIdOf,
  })!;
}

test.each([
  [
    "body",
    "export function Broken() { const value = undefined; value(); return <p>unreachable</p>; }",
  ],
  [
    "reactive For row",
    'import { For } from "solid-js"; export function Broken() { return <For each={[{ text: undefined }]}>{item => <p>{item.text.substring(0, 300)}</p>}</For>; }',
  ],
  [
    "late expression",
    'import { createSignal } from "solid-js"; export function Broken() { const [fail, setFail] = createSignal(false); const value = undefined; return <div><button id="fail" onClick={() => setFail(true)}>Fail</button><p>{fail() ? value() : "ready"}</p></div>; }',
  ],
  [
    "host system fault",
    'import { Show } from "solid-js"; export function Broken() { return <Show when={true}>ready</Show>; }',
  ],
  [
    "uncoded authored throw",
    'export function Broken() { throw new Error("x".repeat(300)); return <p>unreachable</p>; }',
  ],
  // A server function's coded answer, as `throwFault` raises it.
  [
    "host coded user fault",
    'import { Show } from "solid-js"; export function Broken() { return <Show when={true}>ready</Show>; }',
  ],
  [
    "unmarked user fault naming its slot",
    'import { Show } from "solid-js"; export function Broken() { return <Show when={true}>ready</Show>; }',
  ],
  // A managed read the host could not serve (BUGS #1615: a key that matches no admitted producer).
  [
    "managed read host fault",
    'import { Show } from "solid-js"; export function Broken() { return <Show when={true}>ready</Show>; }',
  ],
  // A managed read whose server could not be reached: the component did not fail, and a retry
  // can recover.
  [
    "managed read unreachable server",
    'import { Show } from "solid-js"; export function Broken() { return <Show when={true}>ready</Show>; }',
  ],
])("handles an interpreted %s failure at the correct boundary", async (kind, broken) => {
  const before = await prepare(broken);
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({
    emit: (diagnostic) => diagnostics.push(diagnostic),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const hostFault = new ClientExecutionError(
    "KST_SLOT_NOT_DEFINED",
    "missing host slot",
    "system",
    {
      slot: "missing",
    },
  );
  const thrownByShow = {
    "host system fault": hostFault,
    "host coded user fault": markComponentCause(
      new ClientExecutionError(
        "KST_UNCAUGHT_THROW",
        "Error: stats exploded",
        "user",
        { add: [], remove: [] },
        "inspect-thrown-value",
      ),
    ),
    "unmarked user fault naming its slot": new ClientExecutionError(
      "KST_STALE_SLOT_READ",
      "slot accessor reads a removed declaration",
      "user",
      { slot: "app/gone.tsx#Gone", reason: "removed" },
      "rebind-node",
    ),
    "managed read host fault": hostReadFailure(),
    "managed read unreachable server": hostReadFailure(
      "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      "server-operation transport failed with an unknown acceptance outcome",
    ),
  }[kind];
  const installedLibrary =
    thrownByShow === undefined
      ? library
      : {
          ...library,
          Show: () => {
            throw thrownByShow;
          },
        };
  let escaped: unknown;
  let dispose = () => {};
  const install = (prepared: NonNullable<Awaited<ReturnType<typeof prepare>>>) =>
    installInterpreterInstance({
      kind: "application",
      recordId: prepared.id,
      record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
      units: new Map(
        [...prepared.units.values()].map((row) => [
          row.id,
          decodeNfUnitV1(row.bytes, { verify: "issuer" }),
        ]),
      ),
      library: installedLibrary,
      importLibrary: async () => installedLibrary,
      store: store._$clientStore!,
      ref: store._$ref,
      correspondence:
        prepared === before
          ? null
          : { previous: before.id, next: prepared.id, step: "accepted", breaks: [] },
    });
  try {
    const cold = await install(before);
    defineInterpretedSlots(cold.successor, store, noPorts);
    // Stands in for the generated Helm root: a system boundary that sees only what escapes
    // component containment, not an authored Errored a component boundary hands errors to.
    const root = `${projectId}#host-helm-root`;
    store._$define(root, () =>
      createErrorBoundary(
        () => store._$ref("app/main.tsx#App")({}) as Element,
        (error) => {
          escaped = error();
          return null;
        },
      ),
    );
    mountingRevisionRoot(() => {
      dispose = web.render(() => store._$ref(root)({}) as unknown as solid.Element, host);
      solid.flush();
    });
    if (kind === "host system fault") {
      expect(escaped).toBe(hostFault);
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(diagnostics.some((diagnostic) => diagnostic.code === "KST_AUTHORED_CODE_FAILED")).toBe(
        false,
      );
      return;
    }
    expect(escaped).toBeUndefined();
    if (kind.startsWith("late")) {
      expect(host.querySelector("[data-component-error]")).toBeNull();
      host.querySelector<HTMLButtonElement>("#fail")!.click();
      solid.flush();
    }
    if (kind === "managed read unreachable server") {
      // A load failure with Retry in place of the code-fault fallback, reported as the system
      // fault it is.
      expect(host.querySelector("[data-component-error]")).toBeNull();
      expect(
        host.querySelector('[data-read-unavailable="app/broken.tsx#Broken"]')?.textContent,
      ).toBe("Could not load. Retry");
      expect(diagnostics).toContainEqual({
        code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
        fault: "system",
        repairId: "report-system-fault",
        params: {
          slot: "app/broken.tsx#Broken",
          causeMessage: "server-operation transport failed with an unknown acceptance outcome",
        },
        contained: true,
      });
      expect(diagnostics.some((diagnostic) => diagnostic.fault === "user")).toBe(false);
      return;
    }
    expect(host.querySelector('[data-component-error="app/broken.tsx#Broken"]')).not.toBeNull();
    if (kind === "managed read host fault") {
      // The host's fault names no authoring repair: the component shows its fallback and reports
      // the failed read as the system fault it is.
      expect(diagnostics).toContainEqual({
        code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
        fault: "system",
        repairId: "report-system-fault",
        params: {
          slot: "app/broken.tsx#Broken",
          phase: "adapter",
          generation: 1,
          causeCode: "KST_QUERY_HOST_AUTHORITY_FAILED",
          causeMessage: "managed query key matches no admitted producer",
        },
        contained: true,
      });
      expect(diagnostics.some((diagnostic) => diagnostic.fault === "user")).toBe(false);
      return;
    }
    if (kind === "unmarked user fault naming its slot") {
      // An error naming its own slot keeps its own report and repair.
      expect(diagnostics).toContainEqual(
        expect.objectContaining({
          code: "KST_STALE_SLOT_READ",
          params: { slot: "app/gone.tsx#Gone", reason: "removed" },
          contained: true,
        }),
      );
      expect(diagnostics.some((diagnostic) => diagnostic.code === "KST_AUTHORED_CODE_FAILED")).toBe(
        false,
      );
      return;
    }
    // The thrown value's message travels as `causeMessage`, cut at 240, coded or not; a coded user
    // fault naming no slot is the cause itself, its code and its message without the code.
    const cause =
      kind === "uncoded authored throw"
        ? { causeMessage: "x".repeat(240) }
        : kind === "host coded user fault"
          ? { causeCode: "KST_UNCAUGHT_THROW", causeMessage: "Error: stats exploded" }
          : {
              causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
              nfId: expect.any(String),
              causeMessage: {
                body: "value is not a function",
                "reactive For row": "Cannot read properties of undefined (reading 'substring')",
                "late expression": "value is not a function",
              }[kind],
            };
    const reported = diagnostics.filter(
      (diagnostic) => diagnostic.code === "KST_AUTHORED_CODE_FAILED",
    );
    expect(reported).toContainEqual(
      expect.objectContaining({
        code: "KST_AUTHORED_CODE_FAILED",
        fault: "user",
        repairId: "fix-node-body",
        params: { slot: "app/broken.tsx#Broken", ...cause },
        contained: true,
      }),
    );
    // The fallback's slot counts as failing, so the boot that shows it does not heal its notice.
    expect(anySlotFailing()).toBe(true);
    const button = host.querySelector<HTMLButtonElement>("#healthy")!;
    button.click();
    solid.flush();
    expect(button.textContent).toBe("1");
    await Promise.resolve(); // A caught error must not schedule whole-program disposal.
    button.click();
    solid.flush();
    expect(button.textContent).toBe("2");

    const after = await prepare(
      'export function Broken() { return <p id="fixed">repaired</p>; }',
      1,
    );
    const next = await install(after);
    const transaction = next.successor.graph();
    transaction.apply();
    transaction.commit();
    solid.flush();
    expect(host.querySelector("[data-component-error]")).toBeNull();
    expect(host.querySelector("#fixed")?.textContent).toBe("repaired");
    expect(host.querySelector("#healthy")).toBe(button);
    expect(button.textContent).toBe("2");
    expect(anySlotFailing()).toBe(false);
  } finally {
    dispose();
    store.dispose();
    handler.uninstall();
    host.remove();
    solid.resetErrorHalt();
  }
});

/** A managed read's failure on the host's refusal, as its adapter publishes it (`refuseNativeAdapter`). */
function hostReadFailure(
  causeCode = "KST_QUERY_HOST_AUTHORITY_FAILED",
  causeMessage = "managed query key matches no admitted producer",
): object {
  const failure = producerFault({
    phase: "adapter",
    generation: 1,
    causeCode,
    causeMessage,
    causeFault: "system",
  });
  markManagedQueryFailure(failure);
  return failure;
}

test("a contained render failure's causeMessage is any thrown value's text, cut without splitting a pair", () => {
  const emoji = "\u{1F600}";
  const causeOf = (thrown: unknown) =>
    (componentRenderDiagnostic("app/broken.tsx#Broken", thrown).params as { causeMessage?: string })
      .causeMessage;
  expect(causeOf(null)).toBe("null");
  expect(causeOf(undefined)).toBe("undefined");
  expect(causeOf(Symbol("s"))).toBe("Symbol(s)");
  expect(causeOf(10n)).toBe("10");
  expect(causeOf({ message: 1 })).toBeUndefined();
  expect(causeOf(new Error(`${"a".repeat(239)}${emoji}`))).toBe("a".repeat(239));
  expect(causeOf(new Error(`${"a".repeat(238)}${emoji}`))).toBe(`${"a".repeat(238)}${emoji}`);
  const refusing = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error("refused");
      },
    },
  );
  expect(causeOf(refusing)).toBeUndefined();
});

// Automatic component boundaries: an enclosing authored Errored takes a child component's render
// error, as in stock Solid. Karst still reports it as the component's boundary would have contained
// it, with its slot, and the slot counts as failing until it runs clean.
const BROKEN = "app/broken.tsx#Broken";
const containedReport = (slot: string) =>
  expect.objectContaining({
    code: "KST_AUTHORED_CODE_FAILED",
    fault: "user",
    repairId: "fix-node-body",
    params: expect.objectContaining({ slot }),
    contained: true,
  });
const authoredMain = `import { createSignal, Errored } from "solid-js";
import { Broken } from "./broken";
export default function App() {
  const [count, setCount] = createSignal(0);
  return <section>
    <button id="healthy" onClick={() => setCount(count() + 1)}>{count()}</button>
    <Errored fallback={(error, reset) => <button id="authored" onClick={reset}>{String(error())}</button>}><Broken /></Errored>
  </section>;
}`;

/** An installed library other than the client library: its id and its namespace. */
interface Kit {
  readonly specifier: string;
  readonly id: string;
  readonly namespace: Readonly<Record<string, unknown>>;
}

/**
 * Mounts `app` with `broken` as a cold interpreted install and returns its handles. `client` is the
 * client library; `kit`, when given, is the library its specifier imports; `mount` renders the
 * entry's slot reference.
 */
async function mountInterpreted(
  broken: string,
  app = authoredMain,
  {
    client = library,
    kit,
    mount = (entry) => entry({}),
  }: {
    readonly client?: Readonly<Record<string, unknown>>;
    readonly kit?: Kit;
    readonly mount?: (entry: (props: object) => unknown) => unknown;
  } = {},
) {
  const libraryIdOf = (specifier: string) =>
    specifier === kit?.specifier ? kit.id : CLIENT_LIBRARY_ID;
  const before = await prepare(broken, 0, app, libraryIdOf);
  const store = installClientExecution();
  const diagnostics: LoaderDiagnostic[] = [];
  const handler = installClientExecutionErrorHandler({
    emit: (diagnostic) => diagnostics.push(diagnostic),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const install = (prepared: NonNullable<Awaited<ReturnType<typeof prepare>>>) =>
    installInterpreterInstance({
      kind: "application",
      recordId: prepared.id,
      record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
      units: new Map(
        [...prepared.units.values()].map((row) => [
          row.id,
          decodeNfUnitV1(row.bytes, { verify: "issuer" }),
        ]),
      ),
      library: client,
      importLibrary: async (binding) =>
        binding.installedLibraryId === kit?.id ? kit.namespace : client,
      store: store._$clientStore!,
      ref: store._$ref,
      correspondence:
        prepared === before
          ? null
          : { previous: before.id, next: prepared.id, step: "accepted", breaks: [] },
    });
  const cold = await install(before);
  defineInterpretedSlots(cold.successor, store, noPorts);
  let dispose = () => {};
  mountingRevisionRoot(() => {
    dispose = web.render(
      () => mount(store._$ref("app/main.tsx#App") as never) as unknown as solid.Element,
      host,
    );
    solid.flush();
  });
  /** Installs `next` as the successor of the cold record; `apply` throws when the update fails. */
  const update = async (next: string) =>
    (await install(await prepare(next, 1, app, libraryIdOf))).successor.graph();
  const close = () => {
    dispose();
    store.dispose();
    handler.uninstall();
    host.remove();
    solid.resetErrorHalt();
  };
  return { host, diagnostics, update, close };
}

test.each([
  [
    "body",
    "export function Broken() { const value = undefined; value(); return <p>unreachable</p>; }",
  ],
  [
    "late expression",
    'import { createSignal } from "solid-js"; export function Broken() { const [fail, setFail] = createSignal(false); const value = undefined; return <div><button id="fail" onClick={() => setFail(true)}>Fail</button><p>{fail() ? value() : "ready"}</p></div>; }',
  ],
])(
  "hands an interpreted %s failure to the enclosing authored Errored, reports it once, and heals after a fixing edit",
  async (kind, broken) => {
    const view = await mountInterpreted(broken);
    try {
      if (kind.startsWith("late")) {
        expect(view.host.querySelector("#authored")).toBeNull();
        view.host.querySelector<HTMLButtonElement>("#fail")!.click();
        solid.flush();
      }
      // A native-equivalent type error is an ordinary throw: the boundary receives the TypeError.
      expect(view.host.querySelector("#authored")?.textContent).toBe(
        "TypeError: value is not a function",
      );
      expect(view.host.querySelector("[data-component-error]")).toBeNull();
      expect(view.diagnostics).toEqual([containedReport(BROKEN)]);
      expect(anySlotFailing()).toBe(true);
      const transaction = await view.update(
        'export function Broken() { return <p id="fixed">repaired</p>; }',
      );
      transaction.apply();
      transaction.commit();
      solid.flush();
      expect(view.host.querySelector("#authored")).toBeNull();
      expect(view.host.querySelector("#fixed")?.textContent).toBe("repaired");
      expect(view.diagnostics).toEqual([containedReport(BROKEN)]);
      expect(anySlotFailing()).toBe(false);
    } finally {
      view.close();
    }
  },
);

test("an authored Errored's reset re-runs the interpreted component and ends its slot's failure; its state and a later edit still work", async () => {
  const broken = `import { createSignal } from "solid-js";
let attempts = 0;
export function Broken() {
  attempts += 1;
  if (attempts === 1) { const value = undefined; value(); }
  const [count, setCount] = createSignal(0);
  return <button id="counter" onClick={() => setCount(count() + 1)}>{count()}</button>;
}`;
  const view = await mountInterpreted(broken);
  try {
    expect(view.diagnostics).toEqual([containedReport(BROKEN)]);
    expect(anySlotFailing()).toBe(true);
    view.host.querySelector<HTMLButtonElement>("#authored")!.click();
    solid.flush();
    expect(view.host.querySelector("#authored")).toBeNull();
    expect(anySlotFailing()).toBe(false);
    const counter = view.host.querySelector<HTMLButtonElement>("#counter")!;
    counter.click();
    solid.flush();
    expect(counter.textContent).toBe("1");
    const transaction = await view.update(
      broken.replace('id="counter"', 'id="counter" data-edited=""'),
    );
    transaction.apply();
    transaction.commit();
    solid.flush();
    const edited = view.host.querySelector<HTMLButtonElement>("#counter[data-edited]")!;
    expect(edited.textContent).toBe("1");
    edited.click();
    solid.flush();
    expect(edited.textContent).toBe("2");
    expect(view.host.querySelector("#authored")).toBeNull();
    expect(view.diagnostics).toHaveLength(1);
  } finally {
    view.close();
  }
});

test.each([true, false])(
  "the nearest authored Errored takes an interpreted error across component boundaries (inner=%s)",
  async (inner) => {
    const app = `import { Errored } from "solid-js";
import { Broken } from "./broken";
function Middle() {
  return ${inner ? '<div><Errored fallback={<p id="inner">inner</p>}><Broken /></Errored></div>' : "<div><Broken /></div>"};
}
export default function App() {
  return <Errored fallback={<p id="outer">outer</p>}><Middle /></Errored>;
}`;
    const view = await mountInterpreted(
      "export function Broken() { const value = undefined; value(); return <p>unreachable</p>; }",
      app,
    );
    try {
      expect(view.host.querySelector("#inner") !== null).toBe(inner);
      expect(view.host.querySelector("#outer") !== null).toBe(!inner);
      expect(view.host.querySelector("[data-component-error]")).toBeNull();
      // The component that threw, not one its error passed on the way.
      expect(view.diagnostics).toEqual([containedReport(BROKEN)]);
    } finally {
      view.close();
    }
  },
);

test.each([
  [
    "body",
    "export function Broken() { const value = undefined; value(); return <p>unreachable</p>; }",
  ],
  [
    "expression",
    'export function Broken() { const value = undefined; return <p id="bad">{value()}</p>; }',
  ],
])("a failing update (%s) under an authored Errored still reverts", async (_kind, failing) => {
  const view = await mountInterpreted('export function Broken() { return <p id="good">good</p>; }');
  try {
    expect(view.host.querySelector("#good")).not.toBeNull();
    const transaction = await view.update(failing);
    expect(() => transaction.apply()).toThrow();
    transaction.abort();
    solid.flush();
    expect(view.host.querySelector("#good")).not.toBeNull();
    expect(view.host.querySelector("#authored")).toBeNull();
    expect(view.host.querySelector("[data-component-error]")).toBeNull();
  } finally {
    view.close();
  }
});

test.each([true, false])(
  "an ESM Errored around an interpreted entry takes its child component's error (authored=%s)",
  async (authored) => {
    const app =
      'import { Broken } from "./broken";\nexport default function App() { return <section><Broken /></section>; }';
    const prepared = await prepare(
      "export function Broken() { const value = undefined; value(); return <p>unreachable</p>; }",
      0,
      app,
    );
    const store = installClientExecution();
    const diagnostics: LoaderDiagnostic[] = [];
    const handler = installClientExecutionErrorHandler({
      emit: (diagnostic) => diagnostics.push(diagnostic),
    });
    const host = document.createElement("div");
    document.body.append(host);
    const cold = await installInterpreterInstance({
      kind: "application",
      recordId: prepared.id,
      record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
      units: new Map(
        [...prepared.units.values()].map((row) => [
          row.id,
          decodeNfUnitV1(row.bytes, { verify: "issuer" }),
        ]),
      ),
      library,
      importLibrary: async () => library,
      store: store._$clientStore!,
      ref: store._$ref,
      correspondence: null,
    });
    defineInterpretedSlots(cold.successor, store, noPorts);
    const entry = () => store._$ref("app/main.tsx#App")({}) as unknown as solid.Element;
    store._$define("app/esm.tsx#Outer", () =>
      authored
        ? solid.createComponent(solid.Errored, {
            fallback: () =>
              Object.assign(document.createElement("p"), { id: "authored", textContent: "caught" }),
            get children() {
              return entry();
            },
          })
        : entry(),
    );
    let dispose = () => {};
    try {
      mountingRevisionRoot(() => {
        dispose = web.render(
          () => store._$ref("app/esm.tsx#Outer")({}) as unknown as solid.Element,
          host,
        );
        solid.flush();
      });
      expect(host.querySelector("#authored") !== null).toBe(authored);
      expect(host.querySelector('[data-component-error="app/broken.tsx#Broken"]') !== null).toBe(
        !authored,
      );
      // Reported either way: the authored fallback shows in place of Karst's.
      expect(diagnostics).toEqual([containedReport(BROKEN)]);
    } finally {
      dispose();
      store.dispose();
      handler.uninstall();
      host.remove();
      solid.resetErrorHalt();
    }
  },
);

test("an entry App whose body throws shows its fallback and stays failing after the mount", async () => {
  const view = await mountInterpreted(
    "export function Broken() { return <p>unused</p>; }",
    'export default function App() { const v = undefined; v(); return <p id="ok">ok</p>; }',
  );
  try {
    expect(view.host.querySelector('[data-component-error="app/main.tsx#App"]')).not.toBeNull();
    expect(view.diagnostics).toEqual([
      expect.objectContaining({
        code: "KST_AUTHORED_CODE_FAILED",
        params: expect.objectContaining({
          slot: "app/main.tsx#App",
          causeCode: "KST_INTERPRETED_FORM_UNSUPPORTED",
        }),
        contained: true,
      }),
    ]);
    // The entry's wrapped body returned the boundary's fallback; its slot still counts as failing.
    expect(anySlotFailing()).toBe(true);
  } finally {
    view.close();
  }
});

test("a relaxed component rendering native string and array members keeps its content", async () => {
  const view = await mountInterpreted(
    `const NAMES = ["Ann Lee", "Bo Ray"];
export function Broken() {
  const slug = (s: string) => s.toLowerCase().replace(" ", "-");
  return <ul id="people">{NAMES.toSorted((a, b) => b.localeCompare(a)).map((name) => <li>{slug(name)}</li>)}</ul>;
}`,
    main,
  );
  try {
    expect(view.host.querySelector("[data-component-error]")).toBeNull();
    expect(view.diagnostics).toEqual([]);
    expect([...view.host.querySelectorAll("#people li")].map((li) => li.textContent)).toEqual([
      "bo-ray",
      "ann-lee",
    ]);
  } finally {
    view.close();
  }
});

// A library's Errored (a catalog component's) around authored code the component passed it: no
// component boundary lies between, so the component that rendered the library reports it.
test("a library-rendered Errored around a component's render callback reports the component's fault", async () => {
  const Panel = (props: { readonly row: () => solid.Element }) =>
    solid.createComponent(solid.Errored, {
      fallback: () =>
        Object.assign(document.createElement("p"), {
          id: "panel",
          textContent: "Something went wrong.",
        }),
      get children() {
        return props.row();
      },
    });
  const kit = { specifier: "ui-kit", id: `b3:${"2".repeat(32)}`, namespace: { Panel } };
  const view = await mountInterpreted(
    `import { Panel } from "ui-kit";
export function Broken() {
  const value = undefined;
  return <div><Panel row={() => value()} /></div>;
}`,
    main,
    { kit },
  );
  try {
    expect(view.host.querySelector("#panel")).not.toBeNull();
    expect(view.host.querySelector("[data-component-error]")).toBeNull();
    expect(view.diagnostics).toEqual([containedReport(BROKEN)]);
    expect(anySlotFailing()).toBe(true);
  } finally {
    view.close();
  }
});

// An update that breaks code an app Errored catches inside the component (a library's around a
// callback, or the component's own) still reverts: the caught error does not let it commit.
test.each([
  [
    "a library's Errored around a callback",
    (row: string) => `import { Panel } from "ui-kit";
export function Broken() {
  const value = undefined;
  return <div><Panel row={() => ${row}} /></div>;
}`,
  ],
  [
    "the component's own Errored",
    (row: string) => `import { Errored } from "solid-js";
export function Broken() {
  const value = undefined;
  return <div><Errored fallback={<p id="panel">Something went wrong.</p>}>{${row}}</Errored></div>;
}`,
  ],
])("a failing update under %s reverts", async (_kind, broken) => {
  const Panel = (props: { readonly row: () => solid.Element }) =>
    solid.createComponent(solid.Errored, {
      fallback: () =>
        Object.assign(document.createElement("p"), {
          id: "panel",
          textContent: "Something went wrong.",
        }),
      get children() {
        return props.row();
      },
    });
  const kit = { specifier: "ui-kit", id: `b3:${"2".repeat(32)}`, namespace: { Panel } };
  const view = await mountInterpreted(broken('<p id="good">good</p>'), main, { kit });
  try {
    expect(view.host.querySelector("#good")).not.toBeNull();
    const transaction = await view.update(broken("value()"));
    expect(() => transaction.apply()).toThrow();
    transaction.abort();
    solid.flush();
    expect(view.host.querySelector("#good")).not.toBeNull();
    expect(view.host.querySelector("#panel")).toBeNull();
  } finally {
    view.close();
  }
});

// BUGS #1610: a retained library instance renders under a detached root. Behind an authored
// Errored's fallback, the effect it ran (a write to `body`) is withdrawn, and it runs again at the
// reset.
test("a library component's write outside its region goes behind the fallback and returns at the reset", async () => {
  const Marker = () => {
    solid.createEffect(
      () => "on",
      (value) => {
        document.body.dataset.kit = value;
        return () => delete document.body.dataset.kit;
      },
    );
    return document.createElement("i");
  };
  const [fail, setFail] = solid.createSignal(false);
  const failing = () => fail();
  const kit = {
    specifier: "ui-kit",
    id: `b3:${"2".repeat(32)}`,
    namespace: { Marker, failing },
  };
  const broken = `import { Marker, failing } from "ui-kit";
export function Broken() {
  const value = undefined;
  return <div><Marker /><p>{failing() ? value() : "ready"}</p></div>;
}`;
  const view = await mountInterpreted(broken, authoredMain, { kit });
  try {
    expect(document.body.dataset.kit).toBe("on");
    setFail(true);
    solid.flush();
    expect(view.host.querySelector("#authored")).not.toBeNull();
    expect(document.body.dataset.kit).toBeUndefined();
    setFail(false);
    view.host.querySelector<HTMLButtonElement>("#authored")!.click();
    solid.flush();
    expect(view.host.querySelector("#authored")).toBeNull();
    expect(document.body.dataset.kit).toBe("on");
  } finally {
    view.close();
    delete document.body.dataset.kit;
  }
});

test("a route level re-created with its match keeps its page's view and leaves the nodes its catalog components made on the page", async () => {
  // A catalog component clones through the stable-host template, as the served library's do.
  const card = template(`<section class="card"></section>`);
  const Card = (props: { readonly label: string }) => {
    const node = card() as HTMLElement;
    node.dataset.label = props.label;
    return node;
  };
  const kit = { specifier: "ui-kit", id: `b3:${"2".repeat(32)}`, namespace: { Card } };
  // A Router re-creates the page's level with the same match.
  const [generation, setGeneration] = solid.createSignal(0);
  const view = await mountInterpreted(
    "export function Broken() { return <p>unused</p>; }",
    `import { Dynamic } from "@solidjs/web";
import { Card } from "ui-kit";
export default function App() {
  return <main>
    <Card label="adopted" />
    {["a", "b"].map((label) => <Card label={label} />)}
    <Dynamic component={Card} label="dynamic" />
    {Card({ label: "called" })}
  </main>;
}`,
    {
      client: { ...library, withoutHostRetention },
      kit,
      mount: (entry) => () => {
        generation();
        return mountRouteLevel(entry, `["index",{}]`, () => entry({}));
      },
    },
  );
  try {
    // An adopted instance (a single site), two in place (a repeated site), one through `Dynamic`
    // and one called directly.
    const cards = [...view.host.querySelectorAll(".card")];
    expect(cards.map((node) => (node as HTMLElement).dataset.label)).toEqual([
      "adopted",
      "a",
      "b",
      "dynamic",
      "called",
    ]);
    // The level's new slot node adopts the page's view: its host pass clones nothing.
    setGeneration(1);
    solid.flush();
    const after = [...view.host.querySelectorAll(".card")];
    expect(after).toHaveLength(cards.length);
    for (const [index, node] of cards.entries()) {
      expect(after[index]).toBe(node);
      expect(node.isConnected).toBe(true);
    }
    expect(view.diagnostics).toEqual([]);
  } finally {
    view.close();
  }
});
