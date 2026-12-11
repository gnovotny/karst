// @vitest-environment jsdom
import type { InterpretedClientTransportV1 } from "../src/compile/interpreted-client-transport";
import { nativeRouterNotFoundV1 } from "@karst/client-runtime/image-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as solid from "solid-js";
import * as web from "@solidjs/web";
import { normalizeProjectModules } from "@karst/nf-transform";
import { decodeNfRecordV1, decodeNfUnitV1, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { installInterpreterInstanceWithLibraries } from "@karst/client-runtime/shared-client-adapter";
import {
  defineInterpretedSlots,
  interpretedGraphOf,
  previewInterpretedCandidate,
  revertClientPreview,
} from "@karst/client-runtime/application-client";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { createInvocationTransportPort, type InvocationTransportPort } from "@karst/client-runtime";
import { createAdmittedServerOperationRuntime } from "../../client-runtime/src/image/admitted-server-operation";
import { callableIdentities } from "../../client-runtime/test/image/server-identities-fixture";
import { clientHostDiagnostic } from "../../client-runtime/src/image/program-client-image";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../catalog/src/solid/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../catalog/src/solid/ui/tooltip";

const libraryId = `b3:${"1".repeat(32)}`;
/** The installed library that serves `ui-kit`, beside the client library. */
const kitId = `b3:${"2".repeat(32)}`;
/** `files`: modules beside `app/main.tsx`, by path. */
async function prepare(source: string, files: Readonly<Record<string, string>> = {}) {
  const modules = Object.entries({ "app/main.tsx": source, ...files });
  const project = await normalizeProjectModules(
    modules.map(([path, source]) => ({ path, source })),
    {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    },
  );
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "lifetime",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${"a".repeat(32)}`,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: "app/main.tsx#App",
    installedLibraryIdOf: (specifier) => (specifier === "ui-kit" ? kitId : libraryId),
    transport: {
      declarations: [],
      recordNames: new Map(),
      fileRemaps: new Map(),
      authoredSiteRoster,
    } as unknown as InterpretedClientTransportV1,
  });
  if (!prepared) throw new Error("missing NF record");
  return {
    recordId: prepared.id,
    record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
    units: new Map(
      [...prepared.units.values()].map((row) => [
        row.id,
        decodeNfUnitV1(row.bytes, { verify: "issuer" }),
      ]),
    ),
  };
}
type Program = Awaited<ReturnType<typeof prepare>>;
const noPort = (): never => {
  throw new Error("unexpected external port");
};
const ports = {
  bindServerOperation: noPort,
  bindManagedRouterAction: noPort,
  bindNativeRouterQuery: noPort,
};
/** The slot registry `defineInterpretedSlots` defines into; a test may read the bodies. */
const client: { _$define: (slot: string, body: unknown) => void } = { _$define() {} };
async function opened(
  source: string,
  extra: Record<string, unknown> = {},
  shape: object = {},
  kit: Record<string, unknown> = {},
  savedFiles: Readonly<Record<string, string>> = {},
) {
  const store = Object.assign(shape, { routerNotFound: nativeRouterNotFoundV1 });
  const saved = await prepare(source, savedFiles),
    library = Object.freeze({ ...web, ...solid, ...extra });
  const install = (program: Program, previous?: Program, claimed?: string) =>
    installInterpreterInstanceWithLibraries({
      kind: "application",
      ...program,
      library,
      libraries: new Map([
        [libraryId, library],
        [kitId, Object.freeze({ ...kit })],
      ]),
      store,
      ref: noPort,
      correspondence: previous
        ? {
            previous: (claimed ?? previous.recordId) as Program["recordId"],
            next: program.recordId,
            step: "accepted",
            breaks: [],
          }
        : null,
    });
  defineInterpretedSlots(install(saved).successor, client, ports);
  const host = document.createElement("div");
  document.body.append(host);
  const handle = interpretedGraphOf(store).handle;
  const dispose = web.render(() => handle.view("app/main.tsx#App", {}) as Element, host);
  let running = saved;
  return {
    host,
    handle,
    /**
     * `files`: modules beside `app/main.tsx`; `claimed`: the record a saved update's state
     * evidence names as its predecessor.
     */
    async update(
      source: string,
      mode: "preview" | "saved",
      options: {
        readonly files?: Readonly<Record<string, string>>;
        readonly claimed?: string;
      } = {},
    ) {
      const next = await prepare(source, options.files);
      if (mode === "preview")
        previewInterpretedCandidate({
          store,
          epoch: "probe",
          ...next,
          units: new Map([...next.units.values()].map((unit) => [unit.unit.path, unit])),
          correspondence: {
            previous: running.recordId,
            next: next.recordId,
            step: "candidate",
            breaks: [],
          },
        });
      else {
        try {
          defineInterpretedSlots(install(next, running, options.claimed).successor, client, ports);
        } finally {
          solid.flush();
        }
        running = next;
      }
      solid.flush();
    },
    cancel() {
      revertClientPreview(store);
      solid.flush();
    },
    close() {
      dispose();
      handle.dispose();
      host.remove();
      solid.resetErrorHalt();
    },
  };
}
const base =
  'import { createSignal } from "solid-js"; export default function App() { const [n, setN] = createSignal(0); return <main><button onClick={() => setN(n() + 1)}>{n()}</button></main>; }';
const effect = (
  label: string,
) => `import { createEffect } from "solid-js"; import { started, released, hold } from "probe";
export default function App() { hold(() => released("stale")); createEffect(() => "${label}", value => { started(value); return () => released(value); }); return <main>${label}</main>; }`;
const rows = (ids: string, label: string) => `import { createSignal, For } from "solid-js";
function Row(props: { id: number }) { const [n, setN] = createSignal(0); return <button data-row={props.id} onClick={() => setN(n() + 1)}>{props.id}:{n()}</button>; }
export default function App() { const [n, setN] = createSignal(0); return <main><button onClick={() => setN(n() + 1)}>{n()}</button><h1>${label}</h1><For each={[${ids}]}>{id => <Row id={id}/>}</For></main>; }`;

/** Rows keyed `[a, b, c]` whose drafts are independent state (the installed native `For` journey). */
const drafts = (
  label: string,
  ids: readonly string[],
  options: {
    asynchronous?: boolean;
    each?: string;
    keyed?: string;
    fails?: string;
    list?: true;
  } = {},
) => `import { createSignal, createMemo, For, Loading } from "solid-js";
function Row(props: { label: string }) {
  const [draft, setDraft] = createSignal("");
  const first = draft();
  ${options.fails === undefined ? "" : `if (props.label === "${options.fails}") throw new Error("row failed");`}
  const ready = createMemo(${options.asynchronous === true ? "async " : ""}() => "${options.asynchronous === true ? "ready" : "before"}");
  return <div><input data-row={props.label} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} /><span data-ready>{ready()}</span></div>;
}
export default function App() {
  ${options.list === true ? `const list = createMemo(async () => ${JSON.stringify(ids)});` : ""}
  return <section><h1>${label}</h1><Loading fallback={<b>loading</b>}>
    <For each={${options.each ?? JSON.stringify(ids)}} keyed={${options.keyed ?? "row => row"}}>{row => <Row label={${options.each === undefined || options.list === true ? "row()" : "row().id"}} />}</For>
  </Loading></section>;
}`;
/** The reset of one row's draft. */
const rowReset = expect.objectContaining({
  code: "KST_CLIENT_STATE_RESET",
  declaration: "app/main.tsx#Row",
  primitive: "createSignal",
  binding: "draft,setDraft",
});
const fill = (host: Element, drafts: readonly string[]) => {
  host.querySelectorAll<HTMLInputElement>("input[data-row]").forEach((input, index) => {
    input.value = drafts[index]!;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  solid.flush();
};
const values = (host: Element) =>
  [...host.querySelectorAll<HTMLInputElement>("input[data-row]")].map((input) => [
    input.getAttribute("data-row"),
    input.getAttribute("data-first"),
    input.value,
  ]);
async function settle(done: () => boolean) {
  for (let attempt = 0; attempt < 20 && !done(); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    solid.flush();
  }
  expect(done()).toBe(true);
}

describe("application update execution lifetimes", () => {
  for (const mode of ["preview", "saved"] as const) {
    it(`${mode}: cleanup retains imports when replacing a complete component`, async () => {
      const started: string[] = [],
        released: string[] = [],
        held: (() => void)[] = [];
      const app = await opened(base, {
        started: (value: string) => started.push(value),
        released: (value: string) => released.push(value),
        hold: (fn: () => void) => held.push(fn),
      });
      try {
        await app.update(effect("one"), mode);
        expect(started).toEqual(["one"]);
        await app.update(effect("two"), mode);
        expect(released).toEqual(["one"]);
        expect(started).toEqual(["one", "two"]);
        expect(() => held[0]!()).toThrow(/superseded/);
        expect(released).toEqual(["one"]);
        if (mode === "preview") app.cancel();
        else await app.update(base, mode);
        expect(released).toEqual(["one", "two"]);
        expect(app.host.textContent).toBe("0");
      } finally {
        app.close();
      }
    });
    it(`${mode}: keyed rows of a re-running parent keep their state by key`, async () => {
      const app = await opened(rows("2", "first"));
      const texts = () =>
        [...app.host.querySelectorAll("[data-row]")].map((row) => row.textContent);
      try {
        app.host.querySelector("button")!.click();
        app.host.querySelector<HTMLButtonElement>('[data-row="2"]')!.click();
        solid.flush();
        expect(texts()).toEqual(["2:1"]);
        await app.update(rows("2,3", "next"), mode);
        expect(texts()).toEqual(["2:1", "3:0"]);
        expect(app.host.querySelector("button")!.textContent).toBe("1");
        if (mode === "saved") expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
        await app.update(rows("3", "shrunk"), mode);
        expect(texts()).toEqual(["3:0"]);
        const dropped = {
          ok: true,
          resets: [
            expect.objectContaining({
              code: "KST_CLIENT_STATE_RESET",
              declaration: "app/main.tsx#Row",
              primitive: "createSignal",
            }),
          ],
        };
        if (mode === "saved") {
          expect(app.handle.lastUpdate).toMatchObject(dropped);
          // An empty list has rendered: its rows are dropped, not held for a later pass.
          await app.update(rows("", "empty"), mode);
          expect(texts()).toEqual([]);
          expect(app.handle.lastUpdate).toMatchObject(dropped);
        } else {
          app.cancel();
          expect(texts()).toEqual(["2:1"]);
        }
      } finally {
        app.close();
      }
    });
    it(`${mode}: reordered keyed rows keep independent drafts through an async row memo`, async () => {
      const app = await opened(drafts("before", ["a", "b", "c"]));
      try {
        fill(app.host, ["A", "B", "C"]);
        await app.update(drafts("after", ["c", "a", "d"], { asynchronous: true }), mode);
        await settle(
          () =>
            [...app.host.querySelectorAll("[data-ready]")]
              .map((node) => node.textContent)
              .join() === "ready,ready,ready",
        );
        expect(values(app.host)).toEqual([
          ["c", "C", "C"],
          ["a", "A", "A"],
          ["d", "", ""],
        ]);
        if (mode === "saved") {
          expect(app.handle.lastUpdate).toMatchObject({
            ok: true,
            resets: [
              expect.objectContaining({
                declaration: "app/main.tsx#Row",
                primitive: "createSignal",
                binding: "draft,setDraft",
              }),
            ],
          });
        } else {
          app.cancel();
          expect(values(app.host)).toEqual([
            ["a", "A", "A"],
            ["b", "B", "B"],
            ["c", "C", "C"],
          ]);
        }
      } finally {
        app.close();
      }
    });
    it(`${mode}: rows of an async list wait for it and claim their state by key`, async () => {
      const app = await opened(drafts("before", ["a", "b", "c"]));
      try {
        fill(app.host, ["A", "B", "C"]);
        await app.update(drafts("after", ["c", "a", "d"], { each: "list()", list: true }), mode);
        await settle(() => values(app.host).length === 3);
        expect(values(app.host)).toEqual([
          ["c", "C", "C"],
          ["a", "A", "A"],
          ["d", "", ""],
        ]);
        if (mode === "saved") {
          // Held for the async list at the commit; the list released `b` when it rendered.
          expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
          // A later edit that lists `b` again starts it fresh, and reports the released draft first.
          await app.update(drafts("again", ["b", "c"]), mode);
          expect(values(app.host)).toEqual([
            ["b", "", ""],
            ["c", "C", "C"],
          ]);
          expect(app.handle.lastUpdate).toMatchObject({
            ok: true,
            resets: [rowReset, rowReset, rowReset],
          });
        } else {
          app.cancel();
          expect(values(app.host)).toEqual([
            ["a", "A", "A"],
            ["b", "B", "B"],
            ["c", "C", "C"],
          ]);
        }
      } finally {
        app.close();
      }
    });
    it(`${mode}: duplicate keys reset their rows`, async () => {
      const app = await opened(drafts("before", ["a", "a", "b", "c"]));
      try {
        fill(app.host, ["A1", "A2", "B", "C"]);
        await app.update(drafts("after", ["b", "a", "a", "c", "c"]), mode);
        expect(values(app.host).map(([, first]) => first)).toEqual(["B", "", "", "", ""]);
        if (mode === "saved")
          expect(app.handle.lastUpdate).toMatchObject({
            ok: true,
            resets: [rowReset, rowReset, rowReset],
          });
      } finally {
        app.close();
      }
    });
    it(`${mode}: rows an async list repeats or drops are reported with the next update`, async () => {
      const app = await opened(drafts("before", ["a", "b", "c"]));
      try {
        fill(app.host, ["A", "B", "C"]);
        await app.update(drafts("after", ["a", "a", "c"], { each: "list()", list: true }), mode);
        await settle(() => values(app.host).length === 3);
        expect(values(app.host).map(([, first]) => first)).toEqual(["", "", "C"]);
        if (mode === "preview") return;
        expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
        await app.update(drafts("again", ["c"]), mode);
        // The released `a` and `b` drafts, then the two fresh `a` rows the edit drops.
        expect(app.handle.lastUpdate).toMatchObject({
          ok: true,
          resets: [rowReset, rowReset, rowReset, rowReset],
        });
      } finally {
        app.close();
      }
    });
    it(`${mode}: a keyed projection keys rows by the selected value; a changed selector resets`, async () => {
      const items = (ids: readonly string[]) =>
        `[${ids.map((id) => `{ id: "${id}", name: "${id}" }`).join(", ")}]`;
      const app = await opened(
        drafts("before", ["a", "b"], { each: items(["a", "b"]), keyed: "row => row.id" }),
      );
      try {
        fill(app.host, ["A", "B"]);
        await app.update(
          drafts("after", ["b", "a"], { each: items(["b", "a"]), keyed: "row => row.id" }),
          mode,
        );
        expect(values(app.host).map(([, first]) => first)).toEqual(["B", "A"]);
        await app.update(
          drafts("renamed", ["b", "a"], { each: items(["b", "a"]), keyed: "row => row.name" }),
          mode,
        );
        expect(values(app.host).map(([, first]) => first)).toEqual(["", ""]);
        if (mode === "saved")
          expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [rowReset, rowReset] });
      } finally {
        app.close();
      }
    });
    it(`${mode}: a key mutated in place pairs by its current value`, async () => {
      const swapped = (label: string) => `import { createSignal, For } from "solid-js";
function Row(props: { label: string }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.label} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
const items = [{ id: "a" }, { id: "b" }];
function swap() { const id = items[0].id; items[0].id = items[1].id; items[1].id = id; }
export default function App() { return <section><h1>${label}</h1><button id="swap" onClick={swap}>swap</button><For each={items} keyed={row => row.id}>{row => <Row label={row().id} />}</For></section>; }`;
      const app = await opened(swapped("before"));
      try {
        fill(app.host, ["A", "B"]);
        app.host.querySelector<HTMLButtonElement>("#swap")!.click();
        solid.flush();
        await app.update(swapped("after"), mode);
        // Each row keeps the draft of the item it rendered, now keyed by its swapped id.
        expect(values(app.host)).toEqual([
          ["b", "A", "A"],
          ["a", "B", "B"],
        ]);
      } finally {
        app.close();
      }
    });
    for (const asynchronous of [false, true]) {
      it(`${mode}: an unproved ${asynchronous ? "async " : ""}successor list resets its rows, reported, and never returns them`, async () => {
        for (const keyed of ["false", 'row => row + ""']) {
          const app = await opened(drafts("before", ["a", "b"]));
          try {
            fill(app.host, ["A", "B"]);
            await app.update(
              drafts("after", ["a", "b"], { keyed, ...(asynchronous ? { list: true } : {}) }),
              mode,
            );
            await settle(() => values(app.host).length === 2);
            expect(values(app.host), keyed).toEqual([
              ["a", "", ""],
              ["b", "", ""],
            ]);
            if (mode === "preview") continue;
            expect(app.handle.lastUpdate, keyed).toMatchObject({
              ok: true,
              resets: [rowReset, rowReset],
            });
            fill(app.host, ["typed-a", "typed-b"]);
            await app.update(drafts("back", ["a", "b"]), mode);
            expect(values(app.host), keyed).toEqual([
              ["a", "", ""],
              ["b", "", ""],
            ]);
            expect(app.handle.lastUpdate, keyed).toMatchObject({
              ok: true,
              resets: [rowReset, rowReset],
            });
          } finally {
            app.close();
          }
        }
      });
    }
    it(`${mode}: keys read through authored Proxy traps or getters run no authored code and reset`, async () => {
      const proxied = (
        label: string,
        keyed: string,
        each: string,
        row: string,
      ) => `import { createSignal, For } from "solid-js"; import { tick } from "probe";
function Row(props: { label: string }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.label} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
const items = new Proxy(["a", "b"], { get: (target, key) => { tick(String(key)); return Reflect.get(target, key); } });
const wrap = (item: { id: string }) => new Proxy(item, { get: (target, key) => { tick("item:" + String(key)); return Reflect.get(target, key); } });
const objects = [wrap({ id: "a" }), wrap({ id: "b" })];
const getter = (id: string) => Object.defineProperty({}, "id", { get: () => { tick("getter:" + id); return id; } }) as { id: string };
const getters = [getter("a"), getter("b")];
export default function App() { return <section><h1>${label}</h1><For each={${each}} ${keyed}>{row => <Row label={${row}} />}</For></section>; }`;
      for (const [keyed, each, row] of [
        ["", "items", "row"],
        ["keyed={row => row.id}", "objects", "row().id"],
        ["keyed={row => row.id}", "getters", "row().id"],
      ] as const) {
        const ticks: string[] = [];
        const app = await opened(proxied("before", keyed, each, row), {
          tick: (key: string) => {
            ticks.push(key);
          },
        });
        try {
          const rendering = [...ticks];
          fill(app.host, ["A", "B"]);
          ticks.length = 0;
          await app.update(proxied("after", keyed, each, row), mode);
          // The re-run's list reads exactly what its first render read: the pairing read no trap.
          expect(ticks, each).toEqual(rendering);
          expect(values(app.host), each).toEqual([
            ["a", "", ""],
            ["b", "", ""],
          ]);
        } finally {
          app.close();
        }
      }
    });
    it(`${mode}: rows of a nested list reset`, async () => {
      const nested = (label: string) => `import { createSignal, For } from "solid-js";
function Row(props: { label: string }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.label} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
export default function App() { return <section><h1>${label}</h1><For each={["x"]}>{outer => <For each={["a", "b"]}>{row => <Row label={outer + row} />}</For>}</For></section>; }`;
      const app = await opened(nested("before"));
      try {
        fill(app.host, ["A", "B"]);
        await app.update(nested("after"), mode);
        expect(values(app.host)).toEqual([
          ["xa", "", ""],
          ["xb", "", ""],
        ]);
      } finally {
        app.close();
      }
    });
    it(`${mode}: an await continuation of a retired run refuses only its own call; the app keeps running`, async () => {
      const awaiting: (() => void)[] = [],
        resumed: string[] = [],
        stopped: unknown[] = [],
        retiredCalls: unknown[] = [];
      const clicker = (label: string) =>
        `import { createSignal } from "solid-js"; import { wait, after } from "probe";
export default function App() { const [n, setN] = createSignal(0); return <main><button id="go" onClick={async () => { setN(n() + 1); await wait(); after("${label}"); }}>${label} {n()}</button></main>; }`;
      const app = await opened(
        clicker("one"),
        {
          wait: () => new Promise<void>((resolve) => awaiting.push(resolve)),
          after: (label: string) => resumed.push(label),
        },
        {
          onStopped: (diagnostic: unknown) => stopped.push(diagnostic),
          // Correct code with work in flight is not reported (KST_APP_RETIRED_CALLBACK).
          onRetiredCall: (_refusal: unknown, declaration: string) => retiredCalls.push(declaration),
        },
      );
      const click = () => {
        app.host.querySelector<HTMLButtonElement>("#go")!.click();
        solid.flush();
      };
      const resume = async () => {
        for (const resolve of awaiting.splice(0)) resolve();
        for (let turn = 0; turn < 5; turn++) await new Promise((done) => setTimeout(done, 0));
        solid.flush();
      };
      try {
        // The awaiting handler belongs to the run the preview's end (or the save) retires.
        if (mode === "preview") {
          await app.update(clicker("two"), mode);
          click();
          app.cancel();
        } else {
          click();
          await app.update(clicker("two"), mode);
        }
        await resume();
        expect(resumed).toEqual([]);
        expect(stopped).toEqual([]);
        click();
        await resume();
        expect(resumed).toEqual([mode === "preview" ? "one" : "two"]);
        expect(stopped).toEqual([]);
        expect(retiredCalls).toEqual([]);
      } finally {
        app.close();
      }
    });
  }
  it("re-runs a component whose previous re-run still waits on an async read", async () => {
    const loads: (() => void)[] = [],
      clicked: string[] = [];
    const reader = (label: string) =>
      `import { createMemo } from "solid-js"; import { load, mark } from "probe";
export default function App() { const data = createMemo(() => load("${label}")); return <main><button id="go" onClick={() => mark("${label}")}>${label}:{data()}</button></main>; }`;
    const app = await opened(reader("one"), {
      load: (label: string) =>
        new Promise<string>((resolve) => loads.push(() => resolve(`${label}-data`))),
      mark: (label: string) => clicked.push(label),
    });
    const settle = async () => {
      for (const resolve of loads.splice(0)) resolve();
      for (let turn = 0; turn < 5; turn++) await new Promise((done) => setTimeout(done, 0));
      solid.flush();
    };
    try {
      await settle();
      expect(app.host.textContent).toBe("one:one-data");
      // The first update's re-run waits on its read; the second lands before that read settles.
      await app.update(reader("two"), "saved");
      await app.update(reader("three"), "saved");
      await settle();
      expect(app.host.textContent).toBe("three:three-data");
      app.host.querySelector<HTMLButtonElement>("#go")!.click();
      expect(clicked).toEqual(["three"]);
    } finally {
      app.close();
    }
  });
  it("a failing saved update restores the running rows' drafts by key", async () => {
    const app = await opened(drafts("before", ["a", "b", "c"]));
    try {
      fill(app.host, ["A", "B", "C"]);
      // The release raises the application KST_APP_CLIENT_UPDATE_FAILED, with the project-source repair and the thrown message.
      await expect(
        app.update(drafts("after", ["c", "a", "d"], { fails: "d" }), "saved"),
      ).rejects.toMatchObject({
        code: "KST_APP_CLIENT_UPDATE_FAILED",
        fault: "user",
        repairId: "fix-client-update",
        message: expect.stringContaining("row failed"),
        params: {
          reason: "component-failed",
          declaration: "app/main.tsx#Row",
          detail: "Error: row failed",
        },
      });
      expect(app.handle.lastUpdate).toMatchObject({
        ok: false,
        diagnostics: [{ reason: "component-failed" }],
      });
      expect(app.host.querySelector("h1")!.textContent).toBe("before");
      expect(values(app.host)).toEqual([
        ["a", "A", "A"],
        ["b", "B", "B"],
        ["c", "C", "C"],
      ]);
      fill(app.host, ["A2", "B2", "C2"]);
      await app.update(drafts("again", ["b", "c"]), "saved");
      expect(values(app.host)).toEqual([
        ["b", "B2", "B2"],
        ["c", "C2", "C2"],
      ]);
    } finally {
      app.close();
    }
  });
  it("rows released after an update are reported by the saved update after a cancelled preview", async () => {
    const app = await opened(drafts("before", ["a", "b", "c"]));
    try {
      fill(app.host, ["A", "B", "C"]);
      // The async list releases `a` (repeated) and `b` (absent) when it renders.
      await app.update(drafts("after", ["a", "a", "c"], { each: "list()", list: true }), "saved");
      await settle(() => values(app.host).length === 3);
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      // A preview that changes only `Row`: its rows re-run in place, and its result is discarded.
      await app.update(
        drafts("after", ["a", "a", "c"], { each: "list()", list: true, fails: "z" }),
        "preview",
      );
      // The preview's result does not report them: the saved update does, once.
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      app.cancel();
      expect(values(app.host).map(([, first]) => first)).toEqual(["", "", "C"]);
      await app.update(drafts("again", ["c"]), "saved");
      // The released `a` and `b` drafts, then the two fresh `a` rows the edit drops.
      expect(app.handle.lastUpdate).toMatchObject({
        ok: true,
        resets: [rowReset, rowReset, rowReset, rowReset],
      });
      await app.update(drafts("last", ["c"]), "saved");
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
    } finally {
      app.close();
    }
  });
  it("a saved update over an open preview does not report the saved record's failing component again", async () => {
    const failures: string[] = [];
    const app = await opened(
      'export default function App() { const v = undefined as unknown as () => void; v(); return <main id="title">Broken</main>; }',
      {},
      { onComponentError: (declaration: string) => failures.push(declaration) },
    );
    try {
      expect(failures).toEqual(["app/main.tsx#App"]);
      const fixed = 'export default function App() { return <main id="title">Fixed</main>; }';
      await app.update(fixed, "preview");
      expect(app.host.textContent).toBe("Fixed");
      await app.update(fixed, "saved");
      expect(app.host.textContent).toBe("Fixed");
      expect(failures).toEqual(["app/main.tsx#App"]);
    } finally {
      app.close();
    }
  });
  it("rows released after an update are reported by the saved update after a refused preview", async () => {
    // `Other`'s second signal call repeats its first and initializes no declaration: it has no source
    // origin of its own, so a preview that changes `Other` refuses.
    const source = (
      label: string,
      list: boolean,
      other: string,
    ) => `import { createSignal, createMemo, For, Show } from "solid-js";
function Row(props: { label: string }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.label} data-first={first} title="${label}" value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
function Other() { const [a] = createSignal(0); const [[b]] = [createSignal(0)]; return <i>${other}{b()}</i>; }
export default function App() {
  const [shown, setShown] = createSignal(false);
  ${list ? `const list = createMemo(async () => ["a", "a", "c"]);` : ""}
  return <section><button id="show" onClick={() => setShown(!shown())}>show</button><Show when={shown()}><Other /></Show>
    <For each={${list ? "list()" : '["a", "b", "c"]'}} keyed={row => row}>{row => <Row label={row()} />}</For></section>;
}`;
    const app = await opened(source("before", false, "x"));
    try {
      fill(app.host, ["A", "B", "C"]);
      await app.update(source("before", true, "x"), "saved");
      await settle(() => values(app.host).length === 3);
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      app.host.querySelector<HTMLButtonElement>("#show")!.click();
      solid.flush();
      await expect(app.update(source("before", true, "y"), "preview")).rejects.toMatchObject({
        code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED",
        fault: "system",
        params: { reason: "state-origin-ambiguous" },
      });
      expect(app.handle.lastUpdate).toMatchObject({
        ok: false,
        diagnostics: [{ reason: "state-origin-ambiguous" }],
      });
      app.host.querySelector<HTMLButtonElement>("#show")!.click();
      solid.flush();
      await app.update(source("after", true, "x"), "saved");
      expect(values(app.host).map(([, first]) => first)).toEqual(["", "", "C"]);
      // The released `a` and `b` drafts are reported now; the rows kept theirs.
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [rowReset, rowReset] });
    } finally {
      app.close();
    }
  });
  it("a held row claimed later pairs by the key it has then", async () => {
    const source = (
      label: string,
      after: boolean,
    ) => `import { createSignal, createMemo, For, Show, Loading } from "solid-js";
function Row(props: { item: { id: string; name: string } }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.item.name + "/" + props.item.id} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
const items = [{ id: "a", name: "x" }, { id: "b", name: "y" }];
function swap() { const id = items[0].id; items[0].id = items[1].id; items[1].id = id; }
export default function App() {
  const [open, setOpen] = createSignal(${after ? "false" : "true"});
  ${after ? "const list = createMemo(async () => items);" : ""}
  return <section><h1>${label}</h1><button id="swap" onClick={swap}>swap</button><button id="open" onClick={() => setOpen(true)}>open</button>
    <Loading fallback={<b>loading</b>}><For each={${after ? "list()" : "items"}} keyed={row => row.id}>{row => <Show when={open()}><Row item={row()} /></Show>}</For></Loading></section>;
}`;
    const app = await opened(source("before", false));
    try {
      fill(app.host, ["X", "Y"]);
      // The list waits for async data and then renders its rows closed: both stay held.
      await app.update(source("after", true), "saved");
      await settle(() => app.host.querySelector("b") === null);
      // The ids swap in place, unobserved; `x` now has key `b`, the key `y` had when held.
      app.host.querySelector<HTMLButtonElement>("#swap")!.click();
      solid.flush();
      app.host.querySelector<HTMLButtonElement>("#open")!.click();
      solid.flush();
      await settle(() => values(app.host).length === 2);
      expect(values(app.host)).toEqual([
        ["x/b", "X", "X"],
        ["y/a", "Y", "Y"],
      ]);
    } finally {
      app.close();
    }
  });
  for (const [edit, expected] of [
    [
      "const id = items[1].id; items[1].id = items[2].id; items[2].id = id;",
      [
        ["x/a", "X", "X"],
        ["y/c", "Y", "Y"],
        ["z/b", "Z", "Z"],
      ],
    ],
    [
      'items[1].id = "d";',
      [
        ["x/a", "X", "X"],
        ["y/d", "Y", "Y"],
        ["z/c", "Z", "Z"],
      ],
    ],
  ] as const)
    it(`a second claim pass in the same job pairs by the keys it has then (${edit})`, async () => {
      const source = (
        label: string,
        after: boolean,
      ) => `import { createSignal, createMemo, For, Show, Loading } from "solid-js";
function Row(props: { item: { id: string; name: string } }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.item.name + "/" + props.item.id} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
const items = [{ id: "a", name: "x" }, { id: "b", name: "y" }, { id: "c", name: "z" }];
function swap() { ${edit} }
export default function App() {
  const [openX, setOpenX] = createSignal(${after ? "false" : "true"});
  const [openYZ, setOpenYZ] = createSignal(${after ? "false" : "true"});
  ${after ? "const list = createMemo(async () => items);" : ""}
  return <section><h1>${label}</h1><button id="swap" onClick={swap}>swap</button><button id="x" onClick={() => setOpenX(true)}>x</button><button id="yz" onClick={() => setOpenYZ(true)}>yz</button>
    <Loading fallback={<b>loading</b>}><For each={${after ? "list()" : "items"}} keyed={row => row.id}>{row => <Show when={row().name === "x" ? openX() : openYZ()}><Row item={row()} /></Show>}</For></Loading></section>;
}`;
      const app = await opened(source("before", false));
      try {
        fill(app.host, ["X", "Y", "Z"]);
        await app.update(source("after", true), "saved");
        await settle(() => app.host.querySelector("b") === null);
        // One job: `x` claims (the pass reads every key), keys change in place, then `y` and `z` claim.
        const click = (id: string) => {
          app.host.querySelector<HTMLButtonElement>(`#${id}`)!.click();
          solid.flush();
        };
        click("x");
        click("swap");
        click("yz");
        expect(values(app.host)).toEqual(expected);
      } finally {
        app.close();
      }
    });
  it("pairing rows of a projection refetching while they wait runs no derive; it stays healthy and the rows reset, reported", async () => {
    // A store read serves the committed rows of a pending, dirty or errored projection: only a
    // flush computes its derive, so key reads leave it as they found it.
    const source = (
      label: string,
      after: boolean,
    ) => `import { createSignal, createMemo, createProjection, For, Loading } from "solid-js"; import { tick, expose, gate } from "probe";
function Row(props: { label: string }) { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row={props.label} data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
const [n, setN] = createSignal(0);
expose(setN);
const items = createProjection(async () => {
  const value = n();
  tick("derive " + value);
  if (value > 0) await gate();
  return value > 0 ? [{ id: "x" }, { id: "y" }] : [{ id: "a" }, { id: "b" }];
}, []);
export default function App() {
  ${after ? "const list = createMemo(async () => { await gate(); return items; });" : ""}
  return <section><h1>${label}</h1><Loading fallback={<b>loading</b>}><span id="count">{items.length}</span>
    <For each={${after ? "list()" : "items"}} keyed={row => row.id}>{row => <Row label={row().id} />}</For></Loading></section>;
}`;
    const ticks: string[] = [];
    const gates: Array<() => void> = [];
    let setN: (value: number) => void = () => undefined;
    const app = await opened(source("before", false), {
      tick: (key: string) => {
        ticks.push(key);
      },
      expose: (setter: typeof setN) => {
        setN = setter;
      },
      gate: () =>
        new Promise<void>((resolve) => {
          gates.push(resolve);
        }),
    });
    try {
      await settle(() => values(app.host).length === 2);
      fill(app.host, ["A", "B"]);
      await app.update(source("after", true), "saved");
      // The rows wait for the list; the projection starts a refetch.
      setN(1);
      solid.flush();
      expect(ticks).toEqual(["derive 0", "derive 1"]);
      // The list lands while the refetch is in flight, then the refetch lands with other keys.
      for (const open of gates.splice(0)) open();
      await settle(() => values(app.host).length === 2 && values(app.host)[0]![0] === "x");
      expect(ticks).toEqual(["derive 0", "derive 1"]);
      expect(values(app.host)).toEqual([
        ["x", "", ""],
        ["y", "", ""],
      ]);
      expect(app.host.querySelector("#count")!.textContent).toBe("2");
      await app.update(source("again", true), "saved");
      for (const open of gates.splice(0)) open();
      await settle(() => values(app.host).length === 2);
      // The released `a` and `b` drafts.
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [rowReset, rowReset] });
    } finally {
      app.close();
    }
  });
  it("a cancelled preview restores the drafts of rows its revert renders after async data", async () => {
    const async = { each: "list()", list: true } as const;
    const app = await opened(drafts("before", ["a", "b", "c"], async));
    try {
      await settle(() => values(app.host).length === 3);
      fill(app.host, ["A", "B", "C"]);
      await app.update(drafts("preview", ["c", "a"]), "preview");
      expect(values(app.host)).toEqual([
        ["c", "C", "C"],
        ["a", "A", "A"],
      ]);
      // The revert re-runs `App`: its list is pending again, and the running rows wait for it.
      app.cancel();
      await settle(() => values(app.host).length === 3);
      expect(values(app.host)).toEqual([
        ["a", "A", "A"],
        ["b", "B", "B"],
        ["c", "C", "C"],
      ]);
      await app.update(drafts("again", ["a", "b", "c"], async), "saved");
      await settle(() => values(app.host).length === 3);
      expect(values(app.host)).toEqual([
        ["a", "A", "A"],
        ["b", "B", "B"],
        ["c", "C", "C"],
      ]);
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
    } finally {
      app.close();
    }
  });
  it("rows a cancelled preview's revert cannot pair are reported by the next saved update", async () => {
    const app = await opened(drafts("before", ["a", "a", "b"]));
    try {
      fill(app.host, ["A1", "A2", "B"]);
      await app.update(drafts("preview", ["b"]), "preview");
      // The revert renders the duplicate `a` rows afresh; their drafts are dropped.
      app.cancel();
      expect(values(app.host).map(([, first]) => first)).toEqual(["", "", "B"]);
      await app.update(drafts("again", ["b"]), "saved");
      // The two drafts the revert dropped, then the two fresh `a` rows the edit drops.
      expect(app.handle.lastUpdate).toMatchObject({
        ok: true,
        resets: [rowReset, rowReset, rowReset, rowReset],
      });
    } finally {
      app.close();
    }
  });
  it("a failing saved update restores the drafts of rows its revert renders after async data", async () => {
    const async = { each: "list()", list: true } as const;
    const app = await opened(drafts("before", ["a", "b", "c"], async));
    try {
      await settle(() => values(app.host).length === 3);
      fill(app.host, ["A", "B", "C"]);
      await expect(
        app.update(drafts("after", ["c", "a", "d"], { fails: "d" }), "saved"),
      ).rejects.toThrow("row failed");
      await settle(() => values(app.host).length === 3);
      expect(values(app.host)).toEqual([
        ["a", "A", "A"],
        ["b", "B", "B"],
        ["c", "C", "C"],
      ]);
      expect(app.handle.lastUpdate).toMatchObject({ ok: false, resets: [] });
    } finally {
      app.close();
    }
  });
  for (const mode of ["cancel", "failure"] as const) {
    it(`a ${mode === "cancel" ? "cancelled preview" : "failing saved update"} restores a child its revert renders after async data`, async () => {
      const source = (
        label: string,
        fails: boolean,
      ) => `import { createSignal, createMemo, Loading, Show } from "solid-js";
function Child() { const [draft, setDraft] = createSignal(""); const first = draft();
  return <input data-row="child" data-first={first} value={draft()} onInput={event => setDraft(event.currentTarget.value)} />; }
export default function App() {
  const data = createMemo(async () => "ready");
  ${fails ? 'throw new Error("app failed");' : ""}
  return <section><h1>${label}</h1><Loading fallback={<b>loading</b>}><Show when={data()}><Child /></Show></Loading></section>;
}`;
      const app = await opened(source("before", false));
      try {
        await settle(() => values(app.host).length === 1);
        fill(app.host, ["X"]);
        if (mode === "cancel") {
          await app.update(source("preview", false), "preview");
          expect(values(app.host)).toEqual([["child", "X", "X"]]);
          app.cancel();
        } else {
          await expect(app.update(source("after", true), "saved")).rejects.toThrow("app failed");
          expect(app.handle.lastUpdate).toMatchObject({ ok: false, resets: [] });
        }
        await settle(() => values(app.host).length === 1);
        expect(values(app.host)).toEqual([["child", "X", "X"]]);
        await app.update(source("again", false), "saved");
        await settle(() => values(app.host).length === 1);
        expect(values(app.host)).toEqual([["child", "X", "X"]]);
        expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      } finally {
        app.close();
      }
    });
  }
  it("rendering a keyed list outside an update reads no keys beyond the list's own reads", async () => {
    const source = `import { For, hostItems } from "solid-js";
function Inner() { return <For each={[1, 2]}>{x => <b>{x}</b>}</For>; }
function Row(props: { id: number }) { return <i>{props.id}<Inner /></i>; }
const items = hostItems();
export default function App() { return <section><For each={items}>{row => <Row id={row} />}</For></section>; }`;
    const base = Array.from({ length: 50 }, (_, index) => index);
    let reads = 0;
    const counted = () =>
      new Proxy(base, {
        get: (target, key, receiver) => {
          if (typeof key === "string" && /^\d+$/.test(key)) reads++;
          return Reflect.get(target, key, receiver);
        },
      });
    // Solid's own reads of the same list, rendered natively.
    const native = document.createElement("div");
    const disposeNative = web.render(
      () =>
        solid.createComponent(
          solid.For as unknown as solid.Component<{
            each: readonly number[];
            children: (row: unknown) => string;
          }>,
          { each: counted(), children: (row: unknown) => String(row) },
        ) as unknown as Element,
      native,
    );
    disposeNative();
    const own = reads;
    expect(own).toBeGreaterThanOrEqual(base.length);
    reads = 0;
    const app = await opened(source, { hostItems: counted });
    try {
      expect(app.host.querySelectorAll("i")).toHaveLength(base.length);
      expect(reads).toBe(own);
    } finally {
      app.close();
    }
    // A claim pass over n held rows reads each list's keys once more, not once per claimed row.
    const held = (
      label: string,
      after: boolean,
    ) => `import { createSignal, createMemo, For, Loading, hostItems } from "solid-js";
function Row(props: { id: number }) { const [n, setN] = createSignal(0); return <i data-row={props.id} onClick={() => setN(n() + 1)}>{n()}</i>; }
const items = hostItems();
export default function App() {
  ${after ? "const list = createMemo(async () => items);" : ""}
  return <section><h1>${label}</h1><Loading fallback={<b>loading</b>}><For each={${after ? "list()" : "items"}}>{row => <Row id={row} />}</For></Loading></section>;
}`;
    const claims = await opened(held("before", false), { hostItems: counted });
    try {
      claims.host.querySelectorAll<HTMLElement>("i[data-row]").forEach((row) => row.click());
      solid.flush();
      reads = 0;
      await claims.update(held("after", true), "saved");
      await settle(() => claims.host.querySelectorAll("i[data-row]").length === base.length);
      // Every row claimed its state.
      expect(
        [...claims.host.querySelectorAll("i[data-row]")].map((row) => row.textContent),
      ).toEqual(base.map(() => "1"));
      // The list's own pass, its new and previous keys counted at release, and once more for the claims.
      expect(reads).toBeLessThanOrEqual(own + 4 * base.length);
    } finally {
      claims.close();
    }
  });
});

describe("a preview replacing an open preview", () => {
  const counterKit = {
    /** Native state and one node of its own: a re-run that adopts the instance keeps both. */
    Counter() {
      const [count, setCount] = solid.createSignal(0);
      const button = document.createElement("button");
      button.id = "kit";
      button.onclick = () => setCount(count() + 1);
      solid.createEffect(
        () => count(),
        (value) => {
          button.textContent = `kit ${value}`;
        },
      );
      return button;
    },
  };
  const kit = (cls: string) => `import { Counter } from "ui-kit";
export default function App() { return <main class="${cls}"><Counter /></main>; }`;

  it("adopts the saved record's library instance in each candidate and at the revert", async () => {
    const app = await opened(kit("saved"), {}, {}, counterKit);
    const button = () => app.host.querySelector<HTMLButtonElement>("#kit")!;
    const press = () => {
      button().click();
      solid.flush();
    };
    try {
      const node = button();
      press();
      expect(node.textContent).toBe("kit 1");
      await app.update(kit("one"), "preview");
      expect([app.host.querySelector("main")!.className, button()]).toEqual(["one", node]);
      press();
      // The second candidate's run adopts the instance the first one's run held.
      await app.update(kit("two"), "preview");
      expect([app.host.querySelector("main")!.className, button()]).toEqual(["two", node]);
      expect(node.textContent).toBe("kit 2");
      press();
      app.cancel();
      expect([app.host.querySelector("main")!.className, button()]).toEqual(["saved", node]);
      expect(node.textContent).toBe("kit 3");
      // The saved update after it reports nothing lost.
      await app.update(kit("next"), "saved");
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      expect(button()).toBe(node);
    } finally {
      app.close();
    }
  });

  /** `App` holds a counter and, when `kit`, a library `Label` that reads the count through a prop. */
  const labelled = (cls: string, use: boolean) => `import { createSignal } from "solid-js";
import { Label } from "ui-kit";
export default function App() { const [n, setN] = createSignal(0); return <main class="${cls}"><button id="inc" onClick={() => setN(n() + 1)}>{n()}</button>{${use} ? <Label text={"n " + n()} /> : null}</main>; }`;

  for (const through of ["the saved record", "a displaced candidate"] as const) {
    it(`an instance the candidate does not render keeps reading the saved record's props, from ${through}`, async () => {
      const seen: string[] = [];
      const app = await opened(
        labelled("saved", true),
        {},
        {},
        {
          Label(props: { readonly text: string }) {
            solid.createEffect(
              () => props.text,
              (value) => {
                seen.push(value);
              },
            );
            return document.createElement("span");
          },
        },
      );
      try {
        solid.flush();
        // The displaced candidate's run adopts the instance and forwards its own props, which
        // are retired with it.
        if (through === "a displaced candidate") await app.update(labelled("one", true), "preview");
        await app.update(labelled("two", false), "preview");
        seen.length = 0;
        app.host.querySelector<HTMLButtonElement>("#inc")!.click();
        solid.flush();
        expect(seen).toEqual(["n 1"]);
        app.cancel();
        expect(app.host.querySelector("main")!.className).toBe("saved");
        app.host.querySelector<HTMLButtonElement>("#inc")!.click();
        solid.flush();
        // The revert's run adopted it again and forwarded the saved record's props.
        expect(seen).toEqual(["n 1", "n 1", "n 2"]);
      } finally {
        app.close();
      }
    });
  }

  it("a failure while the open preview ends leaves the saved page running", async () => {
    /** `App`, with a library `Fragile` whose cleanup throws when `use`. */
    const fragile = (cls: string, use: boolean) => `import { createSignal } from "solid-js";
import { Fragile } from "ui-kit";
export default function App() { const [n, setN] = createSignal(0); return <main class="${cls}"><button id="inc" onClick={() => setN(n() + 1)}>{n()}</button>{${use} ? <Fragile /> : null}</main>; }`;
    const app = await opened(
      fragile("saved", false),
      {},
      {},
      {
        Fragile() {
          solid.onCleanup(() => {
            throw new Error("cleanup failed");
          });
          return document.createElement("span");
        },
      },
    );
    const press = () => {
      app.host.querySelector<HTMLButtonElement>("#inc")!.click();
      solid.flush();
    };
    try {
      press();
      await app.update(fragile("one", true), "preview");
      // Ending the first candidate disposes its `Fragile`, whose cleanup throws: no candidate
      // installs, and the saved record runs again.
      await expect(app.update(fragile("two", false), "preview")).rejects.toThrow("cleanup failed");
      expect(app.host.querySelector("main")!.className).toBe("saved");
      press();
      expect(app.host.querySelector("#inc")!.textContent).toBe("2");
      // No preview is open: a later candidate installs.
      await app.update(fragile("three", false), "preview");
      expect(app.host.querySelector("main")!.className).toBe("three");
      expect(app.host.querySelector("#inc")!.textContent).toBe("2");
      app.cancel();
      expect(app.host.querySelector("main")!.className).toBe("saved");
    } finally {
      app.close();
    }
  });

  it("rows waiting for the first candidate's async list claim their state in the second's", async () => {
    const app = await opened(drafts("before", ["a", "b", "c"]));
    try {
      fill(app.host, ["A", "B", "C"]);
      await app.update(drafts("one", ["c", "a", "d"], { each: "list()", list: true }), "preview");
      // Replaced while its list is still loading.
      await app.update(drafts("two", ["b", "d", "a"], { each: "list()", list: true }), "preview");
      await settle(() => values(app.host).length === 3);
      expect(app.host.querySelector("h1")!.textContent).toBe("two");
      expect(values(app.host)).toEqual([
        ["b", "B", "B"],
        ["d", "", ""],
        ["a", "A", "A"],
      ]);
      app.cancel();
      expect(values(app.host)).toEqual([
        ["a", "A", "A"],
        ["b", "B", "B"],
        ["c", "C", "C"],
      ]);
    } finally {
      app.close();
    }
  });
});

describe("a retained library component whose value is a context provider", () => {
  // The general shape (BUGS #1577): `Root` returns a provider whose children create a headless
  // root, and the root's context reaches `Part`, a library component the app renders inside it.
  const Outer = solid.createContext<string>("outer");
  const Inner = solid.createContext<{ readonly shown: () => boolean }>({ shown: () => false });
  /** `Part` instances created (`+`) and disposed (`-`), by creation number. */
  const parts: string[] = [];
  const shapeKit = {
    Root(props: { readonly open: boolean; readonly children: web.JSX.Element }) {
      return web.createComponent(Outer, {
        value: "root",
        get children() {
          const shown = solid.createMemo(() => props.open);
          return web.createComponent(Inner, {
            value: { shown },
            get children() {
              return props.children;
            },
          });
        },
      } as never);
    },
    Part() {
      const { shown } = solid.useContext(Inner);
      const span = document.createElement("span");
      span.id = "part";
      const made = `part${parts.filter((entry) => entry.startsWith("+")).length + 1}`;
      parts.push(`+${made}`);
      solid.onCleanup(() => parts.push(`-${made}`));
      solid.createEffect(shown, (value) => {
        span.textContent = value ? "open" : "closed";
      });
      return span;
    },
  };
  const shape = (cls: string) => `import { createSignal } from "solid-js";
import { Root, Part } from "ui-kit";
export default function App() { const [open, setOpen] = createSignal(false); return <main class="${cls}"><button id="toggle" onClick={() => setOpen(!open())}>toggle</button><Root open={open()}><Part /></Root></main>; }`;
  const tooltip = (cls: string) => `import { createSignal } from "solid-js";
import { Tooltip, TooltipTrigger, TooltipContent } from "ui-kit";
export default function App() { const [open, setOpen] = createSignal(false); return <main class="${cls}"><button id="toggle" onClick={() => setOpen(!open())}>toggle</button><Tooltip open={open()}><TooltipTrigger>trigger</TooltipTrigger><TooltipContent><b id="shown">tip</b></TooltipContent></Tooltip></main>; }`;
  const contextMenu = (cls: string) => `import { createSignal } from "solid-js";
import { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem } from "ui-kit";
export default function App() { const [open, setOpen] = createSignal(false); return <main class="${cls}"><button id="toggle" onClick={() => setOpen(!open())}>toggle</button><ContextMenu open={open()}><ContextMenuTrigger>area</ContextMenuTrigger><ContextMenuContent><ContextMenuItem><b id="shown">item</b></ContextMenuItem></ContextMenuContent></ContextMenu></main>; }`;
  /** Kobalte keeps closed content mounted while it waits for an exit animation jsdom never ends. */
  const expanded = () =>
    document.querySelector("[data-expanded] #shown") === null ? "closed" : "open";
  const cases = [
    ["the general shape", shape, shapeKit, () => document.querySelector("#part")?.textContent],
    ["the catalog Tooltip", tooltip, { Tooltip, TooltipTrigger, TooltipContent }, expanded],
    [
      "the catalog ContextMenu",
      contextMenu,
      { ContextMenu, ContextMenuTrigger, ContextMenuContent, ContextMenuItem },
      expanded,
    ],
  ] as const;
  for (const [name, source, kit, state] of cases) {
    it(`${name} follows the app's open state after a preview, a saved update and a cancelled preview`, async () => {
      const app = await opened(source("saved"), {}, {}, kit);
      const toggle = (expected: "open" | "closed") => {
        app.host.querySelector<HTMLButtonElement>("#toggle")!.click();
        solid.flush();
        expect(state()).toBe(expected);
      };
      try {
        toggle("open");
        toggle("closed");
        await app.update(source("one"), "preview");
        expect(app.host.querySelector("main")!.className).toBe("one");
        toggle("open");
        toggle("closed");
        app.cancel();
        expect(app.host.querySelector("main")!.className).toBe("saved");
        toggle("open");
        toggle("closed");
        await app.update(source("next"), "saved");
        expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
        toggle("open");
        toggle("closed");
      } finally {
        app.close();
      }
    });
  }

  /** The reset of the library instance created `index`th in `App`'s run, named `binding`. */
  const libraryReset = (binding: string, index: number) =>
    expect.objectContaining({
      code: "KST_CLIENT_STATE_RESET",
      declaration: "app/main.tsx#App",
      primitive: "library-component",
      binding,
      index,
      repair: expect.objectContaining({
        params: { declaration: "app/main.tsx#App", primitive: "library-component", index },
      }),
    });
  const without = (body: string, use = "Root, Part") => `import { createSignal } from "solid-js";
import { ${use} } from "ui-kit";
export default function App() { const [open, setOpen] = createSignal(false); return <main class="next"><button id="toggle" onClick={() => setOpen(!open())}>toggle</button>${body}</main>; }`;
  for (const [trace, body] of [
    ["moved out of the provider", "<div><Part /></div>"],
    ["removed with it", ""],
  ] as const) {
    it(`a saved update reports a library instance inside a dropped provider instance, ${trace}`, async () => {
      parts.length = 0;
      const app = await opened(shape("saved"), {}, {}, shapeKit);
      try {
        await app.update(without(body), "saved");
        expect(app.handle.lastUpdate).toMatchObject({
          ok: true,
          resets: [libraryReset("Root", 0), libraryReset("Part", 1)],
        });
        expect(parts).toEqual(body === "" ? ["+part1", "-part1"] : ["+part1", "+part2", "-part1"]);
      } finally {
        app.close();
      }
    });
  }

  it("an instance inside a provider instance that waits for async data waits with it", async () => {
    const later = (
      label: string,
    ) => `import { createSignal, createMemo, Loading, Show } from "solid-js";
import { Root, Part } from "ui-kit";
export default function App() { const [open, setOpen] = createSignal(false); const ready = createMemo(async () => "${label}"); return <main><button id="toggle" onClick={() => setOpen(!open())}>toggle</button><Loading fallback={<b>loading</b>}><h1>{ready()}</h1><Show when={ready()}><Root open={open()}><Part /></Root></Show></Loading></main>; }`;
    parts.length = 0;
    const app = await opened(later("saved"), {}, {}, shapeKit);
    const toggle = (expected: "open" | "closed") => {
      app.host.querySelector<HTMLButtonElement>("#toggle")!.click();
      solid.flush();
      expect(app.host.querySelector("#part")?.textContent).toBe(expected);
    };
    try {
      await settle(() => app.host.querySelector("h1")?.textContent === "saved");
      toggle("open");
      await app.update(later("next"), "saved");
      expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      await settle(() => app.host.querySelector("h1")?.textContent === "next");
      expect(parts).toEqual(["+part1"]);
      toggle("closed");
      toggle("open");
    } finally {
      app.close();
    }
  });

  it("a saved update that deletes a catalog Tooltip reports its trigger and content", async () => {
    const app = await opened(tooltip("saved"), {}, {}, { Tooltip, TooltipTrigger, TooltipContent });
    try {
      await app.update(without("", "Tooltip"), "saved");
      expect(app.handle.lastUpdate).toMatchObject({
        ok: true,
        resets: [
          libraryReset("Tooltip", 0),
          libraryReset("TooltipTrigger", 1),
          libraryReset("TooltipContent", 2),
        ],
      });
    } finally {
      app.close();
    }
  });
});

describe("function-form primitives across an update", () => {
  const source = (label: string) => `import { createSignal, createStore } from "solid-js";
const [base] = createSignal(10);
export default function App() {
  const [plain, setPlain] = createStore({ n: 1 });
  const [derived, setDerived] = createStore(draft => { draft.n = base(); }, { n: 0 });
  return <main><h1>${label}</h1>
    <button id="write" onClick={() => { setPlain(s => { s.n = 99; }); setDerived(s => { s.n = 99; }); }}>write</button>
    <p id="plain">{plain.n}</p><p id="derived">{derived.n}</p></main>;
}`;

  it("carries a plain store, derives a function-form store again and reports it derived", async () => {
    const app = await opened(source("before"));
    const text = (id: string) => app.host.querySelector(`#${id}`)?.textContent;
    try {
      app.host.querySelector<HTMLButtonElement>("#write")!.click();
      solid.flush();
      expect([text("plain"), text("derived")]).toEqual(["99", "99"]);
      await app.update(source("after"), "saved");
      expect(app.host.querySelector("h1")?.textContent).toBe("after");
      expect([text("plain"), text("derived")]).toEqual(["99", "10"]);
      expect(app.handle.lastUpdate).toMatchObject({
        ok: true,
        resets: [
          expect.objectContaining({
            declaration: "app/main.tsx#App",
            primitive: "createStore",
            derived: true,
          }),
        ],
      });
    } finally {
      app.close();
    }
  });
});

describe("application instance failures after render", () => {
  interface Tally {
    readonly count: () => number;
    readonly add: () => void;
  }
  const TallyContext = solid.createContext<Tally | undefined>(undefined);
  const tallyKit = {
    /** Native state provided to its children, as Ark's `DatePicker.Root` does. */
    TallyRoot(props: { readonly children?: unknown }) {
      const [count, setCount] = solid.createSignal(0);
      return web.createComponent(TallyContext as never, {
        value: { count, add: () => setCount(count() + 1) },
        get children() {
          return props.children;
        },
      });
    },
    /** Calls a render prop other than `children` once: adoption cannot see that it kept it. */
    TallyView(props: { readonly render: (tally: Tally) => unknown }) {
      return props.render(solid.useContext(TallyContext)!);
    },
  };
  const tally = (cls: string) => `import { TallyRoot, TallyView } from "ui-kit";
function Example() { return <TallyRoot><TallyView render={tally => <button id="add" onClick={tally.add}>{"count " + tally.count()}</button>} /></TallyRoot>; }
export default function App() { return <main class="${cls}"><Example /></main>; }`;

  it("renders a component again with fresh state, reported, when a closure of its retired run refuses after the commit", async () => {
    const contained: { declaration: string; code: unknown }[] = [];
    const store = {
      onComponentError: (declaration: string, cause: unknown) => {
        contained.push({ declaration, code: (cause as { code?: unknown }).code });
      },
    };
    const app = await opened(tally("before"), {}, store, tallyKit);
    const add = () => {
      app.host.querySelector<HTMLButtonElement>("#add")!.click();
      solid.flush();
    };
    try {
      add();
      await app.update(tally("after"), "saved");
      expect(app.handle.lastUpdate).toMatchObject({ ok: true });
      add();
      await Promise.resolve();
      solid.flush();
      expect(contained).toEqual([
        { declaration: "app/main.tsx#Example", code: "KST_INTERPRETER_EVALUATION_INVALID" },
      ]);
      expect(app.host.querySelector("main")?.className).toBe("after");
      expect(app.host.querySelector("#add")?.textContent).toBe("count 0");
      add();
      expect(app.host.querySelector("#add")?.textContent).toBe("count 1");
    } finally {
      app.close();
    }
  });

  it("renders a component again with fresh state when it kept a closure of its parent's retired run", async () => {
    const contained: string[] = [];
    const store = {
      onComponentError: (declaration: string) => {
        contained.push(declaration);
      },
    };
    const source = (cls: string) => `import { createSignal } from "solid-js";
function Child(props: { fmt: (x: number) => string; n: number }) { const [held] = createSignal({ f: props.fmt }); const fmt = held().f; return <p id="p">{fmt(props.n)}</p>; }
export default function App() { const [n, set] = createSignal(0); const fmt = (x: number) => "v" + x; return <main class="${cls}"><Child fmt={fmt} n={n()} /><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`;
    const app = await opened(source("before"), {}, store);
    const add = async () => {
      app.host.querySelector<HTMLButtonElement>("#add")!.click();
      solid.flush();
      await Promise.resolve();
      solid.flush();
    };
    try {
      await add();
      await app.update(source("after"), "saved");
      expect(app.handle.lastUpdate).toMatchObject({ ok: true });
      await add();
      expect(contained).toEqual(["app/main.tsx#Child"]);
      expect(app.host.querySelector("#p")?.textContent).toBe("v2");
      expect(app.host.querySelector("[data-component-error]")).toBeNull();
    } finally {
      app.close();
    }
  });

  // An ancestor's retired listener a module array keeps: remounts cannot drop it, so the repeat
  // stops at the instance whose run created it, which shows its fallback.
  it.each([
    ["the entry", "app/main.tsx#App"],
    ["a component between", "app/main.tsx#Mid"],
  ])(
    "stops at the owner when %s registered a listener a module kept and a child's render calls it",
    async (_where, owner) => {
      const contained: string[] = [];
      const stopped: unknown[] = [];
      const store = {
        onComponentError: (declaration: string) => {
          contained.push(declaration);
        },
        onRefused: () => {},
        onStopped: (diagnostic: unknown) => stopped.push(diagnostic),
      };
      const shared = {
        "app/shared.tsx": `const ls: ((x: number) => string)[] = []; export const on = (f: (x: number) => string) => { ls.push(f); };
export const fmt = (x: number) => ls.map((f) => f(x)).join(",");`,
      };
      const head = `import { createSignal } from "solid-js"; import { on, fmt } from "./shared";
function Shown(props: { n: number }) { return <p id="p">{fmt(props.n)}</p>; }`;
      const source = (cls: string) =>
        owner === "app/main.tsx#App"
          ? `${head}
export default function App() { const [n, set] = createSignal(0); on((x) => "a" + x); return <main class="${cls}"><Shown n={n()} /><b>{n()}</b><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`
          : `${head}
function Mid(props: { n: number }) { on((x) => "m" + x); return <div class="${cls}"><Shown n={props.n} /></div>; }
export default function App() { const [n, set] = createSignal(0); return <main><Mid n={n()} /><b>{n()}</b><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`;
      const app = await opened(source("before"), {}, store, {}, shared);
      const add = async () => {
        app.host.querySelector<HTMLButtonElement>("#add")?.click();
        solid.flush();
        for (let turn = 0; turn < 5; turn++) {
          await Promise.resolve();
          solid.flush();
        }
      };
      try {
        await app.update(source("after"), "saved", { files: shared });
        expect(app.handle.lastUpdate).toMatchObject({ ok: true });
        await add();
        expect(stopped).toEqual([]);
        expect(contained.at(-1)).toBe(owner);
        expect(app.host.querySelector(`[data-component-error="${owner}"]`)).not.toBeNull();
        if (owner === "app/main.tsx#Mid") {
          // Only Mid's region fails: the rest of the page keeps working.
          expect(app.host.querySelector("b")?.textContent).toBe("1");
          await add();
          expect(app.host.querySelector("b")?.textContent).toBe("2");
          expect(stopped).toEqual([]);
        }
      } finally {
        app.close();
      }
    },
  );

  // The module calls the kept callback itself, or through host code (`callIt`): the host's call
  // refused it, unmarked as a retired call, so the instance stopped.
  for (const through of ["interpreted code", "host code"] as const)
    it(`fails only the calling component's render for a sibling's retired callback a module kept, called from ${through}`, async () => {
      // BUGS #1579: `Setter`'s saved run registered a callback the module keeps; the save drops the
      // registration, so the module holds a closure of a retired run no remount replaces.
      const contained: string[] = [];
      const stopped: unknown[] = [];
      const store = {
        onComponentError: (declaration: string) => {
          contained.push(declaration);
        },
        onRefused: () => {},
        onStopped: (diagnostic: unknown) => stopped.push(diagnostic),
      };
      const shared = {
        "app/shared.tsx": `import { callIt } from "probe"; let r: ((x: number) => string) | undefined; export const setR = (f: (x: number) => string) => { r = f; };
export const show = (x: number) => (r ? ${through === "host code" ? "callIt(r, x)" : "r(x)"} : String(x));`,
      };
      const source = (
        register: boolean,
      ) => `import { createSignal } from "solid-js"; import { setR, show } from "./shared";
function Setter() { ${register ? 'setR((x) => "s" + x); ' : ""}return <i>setter</i>; }
function Shown(props: { n: number }) { return <p id="p">{show(props.n)}</p>; }
export default function App() { const [n, set] = createSignal(0); return <main><Setter /><Shown n={n()} /><b>{n()}</b><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`;
      const app = await opened(
        source(true),
        { callIt: (f: (x: number) => string, x: number) => f(x) },
        store,
        {},
        shared,
      );
      const add = async () => {
        app.host.querySelector<HTMLButtonElement>("#add")!.click();
        solid.flush();
        await Promise.resolve();
        solid.flush();
      };
      try {
        expect(app.host.querySelector("#p")?.textContent).toBe("s0");
        await app.update(source(false), "saved", { files: shared });
        expect(app.handle.lastUpdate).toMatchObject({ ok: true });
        await add();
        expect(contained).toEqual(["app/main.tsx#Shown"]);
        expect(
          app.host.querySelector('[data-component-error="app/main.tsx#Shown"]'),
        ).not.toBeNull();
        expect(app.host.querySelector("b")?.textContent).toBe("1");
        await add();
        expect(app.host.querySelector("b")?.textContent).toBe("2");
        expect(stopped).toEqual([]);
      } finally {
        app.close();
      }
    });

  // A closure whose module left the instance: a preview added the module and ended, or a save
  // removed it. Host code kept it (`hold`, as a Router keeps a page) and calls it later (`held`):
  // the call refuses as a retired callback and the instance keeps running. Before, finding no
  // module evaluator for it stopped the instance (KST_PROGRAM_CLIENT_RENDER_REFUSED
  // `system-abort`), so the page went blank. A callback a component run created names that run's
  // component to `onRetiredCall` and fails its caller's render; a module's own component (`Extra`)
  // belongs to no run, and only its own render fails; a module's own function (`fmt`, `arrow`)
  // belongs to no run either, and fails its caller's render, saying the module left.
  for (const ended of ["a cancelled preview", "a save"] as const)
    for (const kind of ["callback", "component", "function", "arrow"] as const)
      it(`fails only the calling component's render for a host-kept ${kind} of a module ${ended} removed`, async () => {
        const contained: string[] = [];
        const causes: string[] = [];
        const stopped: unknown[] = [];
        const retiredCalls: string[] = [];
        const store = {
          onComponentError: (declaration: string, cause: unknown) => {
            contained.push(declaration);
            causes.push(String((cause as Error).message));
          },
          onRefused: () => {},
          onRetiredCall: (_refusal: unknown, declaration: string) => retiredCalls.push(declaration),
          onStopped: (diagnostic: unknown) => stopped.push(diagnostic),
          // The preview's added module brings an entry slot (`Setter`).
          previewSlots: () => () => undefined,
        };
        let kept: ((x: number) => string) | undefined;
        const probe = {
          hold: (f: (x: number) => string) => {
            kept = f;
          },
          held: (x: number) => (kept === undefined ? String(x) : kept(x)),
        };
        const setter = {
          "app/setter.tsx": `import { hold } from "probe"; export function Extra() { return <em>extra</em>; }
export function fmt(x: number) { return "f" + x; }
export const arrow = (x: number) => "a" + x;
export function Setter() { hold(${{ callback: '(x) => "s" + x', component: "Extra", function: "fmt", arrow: "arrow" }[kind]}); return <i>setter</i>; }`,
        };
        const source = (
          register: boolean,
        ) => `import { createSignal } from "solid-js"; import { held } from "probe";${register ? ' import { Setter } from "./setter";' : ""}
function Shown(props: { n: number }) { return <p id="p">{props.n > 0 ? held(props.n) : "none"}</p>; }
export default function App() { const [n, set] = createSignal(0); return <main>${register ? "<Setter />" : ""}<Shown n={n()} /><b>{n()}</b><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`;
        const app = await opened(
          source(ended === "a save"),
          probe,
          store,
          {},
          ended === "a save" ? setter : {},
        );
        const add = async () => {
          app.host.querySelector<HTMLButtonElement>("#add")!.click();
          solid.flush();
          await Promise.resolve();
          solid.flush();
        };
        try {
          if (ended === "a save") {
            expect(app.host.querySelector("i")?.textContent).toBe("setter");
            await app.update(source(false), "saved");
            expect(app.handle.lastUpdate).toMatchObject({ ok: true });
          } else {
            await app.update(source(true), "preview", { files: setter });
            expect(app.host.querySelector("i")?.textContent).toBe("setter");
            app.cancel();
          }
          expect(app.host.querySelector("i")).toBeNull();
          expect(kept).toBeDefined();
          await add();
          expect(stopped).toEqual([]);
          expect(retiredCalls).toEqual(kind === "callback" ? ["app/setter.tsx#Setter"] : []);
          expect(contained).toEqual([
            kind === "component" ? "app/setter.tsx#Extra" : "app/main.tsx#Shown",
          ]);
          if (kind !== "callback")
            expect(causes).toEqual([
              expect.stringContaining(
                ended === "a save"
                  ? "an in-place update removed the module that created it (superseded-run)"
                  : "the preview or update attempt that added the module that created it ended (superseded-run)",
              ),
            ]);
          expect(app.host.querySelector("b")?.textContent).toBe("1");
          await add();
          expect(app.host.querySelector("b")?.textContent).toBe("2");
          expect(stopped).toEqual([]);
        } finally {
          app.close();
        }
      });

  // The module stays but a save re-evaluates its declaration (`const handlers = make()`): host code
  // kept the old value's handler and calls it later. The call refuses as a retired one and fails
  // only the calling component's render; the instance keeps running.
  it("fails only the calling component's render for a host-kept handler of a module declaration a save re-evaluated", async () => {
    const contained: string[] = [];
    const causes: string[] = [];
    const stopped: unknown[] = [];
    const store = {
      onComponentError: (declaration: string, cause: unknown) => {
        contained.push(declaration);
        causes.push(String((cause as Error).message));
      },
      onRefused: () => {},
      onStopped: (diagnostic: unknown) => stopped.push(diagnostic),
    };
    // Host code that keeps the first handler it is given, as a registry keyed by name does.
    let kept: ((x: number) => string) | undefined;
    const probe = {
      hold: (f: (x: number) => string) => {
        kept ??= f;
      },
      held: (x: number) => (kept === undefined ? String(x) : kept(x)),
    };
    const handlers = (prefix: string) => ({
      "app/handlers.tsx": `const make = () => ({ show: (x: number) => "${prefix}" + x });
export const handlers = make();`,
    });
    const source = `import { createSignal } from "solid-js"; import { hold, held } from "probe"; import { handlers } from "./handlers";
function Setter() { hold(handlers.show); return <i>setter</i>; }
function Shown(props: { n: number }) { return <p id="p">{props.n > 0 ? held(props.n) : "none"}</p>; }
export default function App() { const [n, set] = createSignal(0); return <main><Setter /><Shown n={n()} /><b>{n()}</b><button id="add" onClick={() => set(n() + 1)}>add</button></main>; }`;
    const app = await opened(source, probe, store, {}, handlers("h"));
    const add = async () => {
      app.host.querySelector<HTMLButtonElement>("#add")!.click();
      solid.flush();
      await Promise.resolve();
      solid.flush();
    };
    try {
      const before = kept;
      await app.update(source, "saved", { files: handlers("H") });
      expect(app.handle.lastUpdate).toMatchObject({ ok: true });
      // `Setter` re-ran with the new value; the host still holds the old value's handler.
      expect(kept).toBe(before);
      expect(app.host.querySelector("#p")?.textContent).toBe("none");
      await add();
      expect(stopped).toEqual([]);
      expect(contained).toEqual(["app/main.tsx#Shown"]);
      expect(causes).toEqual([
        expect.stringContaining("re-evaluated or replaced the module declaration that created it"),
      ]);
      expect(app.host.querySelector("b")?.textContent).toBe("1");
      await add();
      expect(app.host.querySelector("b")?.textContent).toBe("2");
      expect(stopped).toEqual([]);
    } finally {
      app.close();
    }
  });

  it("refuses a body read of its own pending async value once, as native Solid does", async () => {
    let runs = 0;
    const contained: { declaration: string; message: string }[] = [];
    const stopped: unknown[] = [];
    const store = {
      onComponentError: (declaration: string, cause: unknown) => {
        contained.push({ declaration, message: String((cause as Error).message) });
      },
      onStopped: (diagnostic: unknown) => {
        stopped.push(diagnostic);
      },
    };
    const app = await opened(
      `import { createMemo, Loading } from "solid-js";
import { tick } from "probe";
function Row() { tick(); const own = createMemo(async () => "x"); const value = own(); return <i>{value}</i>; }
export default function App() { return <section><Loading fallback={<b>loading</b>}><Row /></Loading></section>; }`,
      {
        tick: () => {
          runs++;
        },
      },
      store,
    );
    try {
      solid.flush();
      await new Promise((resolve) => setTimeout(resolve, 0));
      solid.flush();
      expect(runs).toBe(1);
      expect(contained).toEqual([
        {
          declaration: "app/main.tsx#Row",
          message: expect.stringContaining("PENDING_ASYNC_UNTRACKED_READ"),
        },
      ]);
      expect(stopped).toEqual([]);
    } finally {
      app.close();
    }
  });

  it("publishes the stop of an instance that already rendered", async () => {
    const fault = new Error("installed runtime fault");
    const stopped: { code: string; fault: string }[] = [];
    const store = {
      hostDiagnostic: (error: unknown) =>
        error === fault
          ? {
              code: "KST_SITE_IDENTITY_CORRESPONDENCE_INVALID",
              fault: "system" as const,
              repair: { id: "report-system-fault", params: {} },
            }
          : undefined,
      onStopped: (diagnostic: { code: string; fault: string }) => {
        stopped.push({ code: diagnostic.code, fault: diagnostic.fault });
      },
    };
    const app = await opened(
      'import { createSignal } from "solid-js"; import { fail } from "probe"; export default function App() { const [n, setN] = createSignal(0); return <main><button onClick={() => setN(n() + 1)}>{n() > 0 ? fail() : n()}</button></main>; }',
      {
        fail: () => {
          throw fault;
        },
      },
      store,
    );
    try {
      expect(app.host.querySelector("button")?.textContent).toBe("0");
      expect(stopped).toEqual([]);
      app.host.querySelector("button")!.click();
      solid.flush();
      expect(app.host.querySelector("main")).toBeNull();
      expect(stopped).toEqual([
        { code: expect.stringMatching(/^KST_[A-Z0-9_]+$/), fault: "system" },
      ]);
      // A stopped instance refuses every later update in place: the shell loads it in a new page.
      await expect(
        app.update(
          "export default function App() { return <main><button>fixed</button></main>; }",
          "saved",
        ),
      ).rejects.toMatchObject({
        code: "KST_INTERPRETED_CLIENT_UPDATE_REFUSED",
        params: { reason: "instance-inactive" },
      });
    } finally {
      app.close();
    }
  });
});

const rowsKit = {
  /** Reads the page its prop names under its own Loading: an adopted instance keeps its readers. */
  Rows(props: { readonly page: () => { readonly rows: readonly string[] } }) {
    const section = document.createElement("section");
    web.insert(section, () =>
      web.createComponent(solid.Loading as never, {
        fallback: "loading",
        get children() {
          return () => `${props.page().rows.length} rows`;
        },
      }),
    );
    return section;
  },
};

describe("a saved update over a preview whose async read failed", () => {
  /** `List` reads `page` through the library `Rows`; filters set make the read throw. */
  const listed = (
    title: string,
    filters: string,
  ) => `import { createMemo, createSignal } from "solid-js";
import { Rows } from "ui-kit";
function List() {
  const [filters] = createSignal<Readonly<Record<string, unknown>>>(${filters});
  const page = createMemo(async () => {
    const set = filters();
    await Promise.resolve();
    if (Object.keys(set).length > 0) throw new Error("bad filters");
    return { rows: ["a"] };
  });
  return <Rows page={page} />;
}
export default function App() { return <main><h1>${title}</h1><List /></main>; }`;

  it("reports the saved revision's failure when its parent re-runs too", async () => {
    const contained: string[] = [];
    const app = await opened(
      listed("Todos", "{}"),
      {},
      { onComponentError: (declaration: string) => contained.push(declaration) },
      rowsKit,
    );
    try {
      await settle(() => app.host.textContent === "Todos1 rows");
      const failing = listed("Todos list", "{ overdueOnly: false }");
      await app.update(failing, "preview");
      // The preview's failure is reported under the running release.
      await settle(() => contained.length === 1);
      await app.update(failing, "saved");
      await settle(() => contained.length === 2);
      expect(contained).toEqual(["app/main.tsx#List", "app/main.tsx#List"]);
      expect(app.host.querySelector("h1")?.textContent).toBe("Todos list");
    } finally {
      app.close();
    }
  });

  const working = listed("Todos list", "{}");
  const failing = listed("Todos list", "{ overdueOnly: false }");
  for (const [name, preview, saved] of [
    ["a working save over a failing preview", failing, listed("Todos all", "{}")],
    ["a save over a working preview", working, working],
  ] as const) {
    it(`shows ${name}, with no failure reported for it`, async () => {
      const contained: string[] = [];
      const app = await opened(
        listed("Todos", "{}"),
        {},
        { onComponentError: (declaration: string) => contained.push(declaration) },
        rowsKit,
      );
      try {
        await settle(() => app.host.textContent === "Todos1 rows");
        await app.update(preview, "preview");
        await settle(() => app.host.querySelector("h1")?.textContent === "Todos list");
        const reported = contained.length;
        await app.update(saved, "saved");
        const title = saved === working ? "Todos list" : "Todos all";
        await settle(() => app.host.textContent === `${title}1 rows`);
        expect(contained).toHaveLength(reported);
      } finally {
        app.close();
      }
    });
  }

  for (const [name, saved] of [
    ["equals the preview", failing],
    ["differs from the preview", listed("Todos all", "{}")],
  ] as const) {
    it(`renders a save that ${name} as a fresh load of it does`, async () => {
      /** The settled `main` and the failures reported from `from` on. */
      const settled = async (
        app: Awaited<ReturnType<typeof opened>>,
        contained: string[],
        from: number,
      ) => {
        await settle(() => !app.host.textContent!.includes("loading"));
        return { main: app.host.querySelector("main")?.outerHTML, reported: contained.slice(from) };
      };
      const freshReports: string[] = [];
      const fresh = await opened(
        saved,
        {},
        { onComponentError: (d: string) => freshReports.push(d) },
        rowsKit,
      );
      let expected;
      try {
        expected = await settled(fresh, freshReports, 0);
      } finally {
        fresh.close();
      }
      const contained: string[] = [];
      const app = await opened(
        listed("Todos", "{}"),
        {},
        { onComponentError: (d: string) => contained.push(d) },
        rowsKit,
      );
      try {
        await settle(() => app.host.textContent === "Todos1 rows");
        await app.update(failing, "preview");
        await settle(() => contained.length === 1);
        const from = contained.length;
        await app.update(saved, "saved");
        expect(await settled(app, contained, from)).toEqual(expected);
      } finally {
        app.close();
      }
    });
  }

  it("reports the saved revision's failure when the preview added an entry slot the save keeps", async () => {
    const contained: string[] = [];
    const withdrawn: string[] = [];
    const app = await opened(
      listed("Todos", "{}"),
      {},
      {
        onComponentError: (declaration: string) => contained.push(declaration),
        // A release reserves the slot before its graph moves: the withdraw leaves it.
        previewSlots: (bodies: ReadonlyMap<string, unknown>) => () =>
          withdrawn.push(...bodies.keys()),
      },
      rowsKit,
    );
    try {
      await settle(() => app.host.textContent === "Todos1 rows");
      const files = {
        "app/overdue.tsx": "export default function Overdue() { return <h1>overdue</h1>; }",
      };
      await app.update(failing, "preview", { files });
      await settle(() => contained.length === 1);
      await app.update(failing, "saved", { files });
      await settle(() => contained.length === 2);
      expect(contained).toEqual(["app/main.tsx#List", "app/main.tsx#List"]);
      expect(withdrawn).toEqual(["app/overdue.tsx#Overdue"]);
    } finally {
      app.close();
    }
  });

  it("re-runs the saved revision when a save over a preview throws as it applies", async () => {
    const app = await opened(listed("Todos", "{}"), {}, {}, rowsKit);
    try {
      await settle(() => app.host.textContent === "Todos1 rows");
      await app.update(working, "preview");
      await settle(() => app.host.textContent === "Todos list1 rows");
      // State evidence naming another predecessor refuses inside the apply, after the preview ended.
      await expect(
        app.update(listed("Todos all", "{}"), "saved", { claimed: "npr2_other" }),
      ).rejects.toThrow("state evidence names different installed NF records");
      await settle(() => app.host.textContent === "Todos1 rows");
    } finally {
      app.close();
    }
  });

  for (const [name, saved] of [
    // A changed module statement has no in-place update: the save mounts a fresh instance, which
    // this page leaves to its loader, and the running one shows the saved revision until then.
    ["replaces the instance", `${listed("Todos all", "{}")} globalThis.marker = 1;`],
    // The update runs, fails and reverts, re-running what the preview re-ran.
    [
      "fails as it runs",
      listed("Todos all", "{}").replace(
        "return <main>",
        'if (globalThis) throw new Error("app failed"); return <main>',
      ),
    ],
  ] as const) {
    it(`shows the saved revision when a save over a preview ${name}`, async () => {
      const app = await opened(listed("Todos", "{}"), {}, {}, rowsKit);
      try {
        await settle(() => app.host.textContent === "Todos1 rows");
        await app.update(working, "preview");
        await settle(() => app.host.textContent === "Todos list1 rows");
        await app.update(saved, "saved").catch(() => undefined);
        // The running instance shows the saved revision, not the preview's.
        await settle(() => app.host.querySelector("h1")?.textContent === "Todos");
      } finally {
        app.close();
      }
    });
  }

  describe("a saved body that calls a server function the save drops (BUGS #1551)", () => {
    /**
     * The page calls `countTasks` through the admitted transport. Once the save's identity table
     * is installed the table no longer serves the call: the call rejects, so a re-run of the
     * saved body under that table still attaches its `.then`.
     */
    function transported() {
      const accept: NonNullable<InvocationTransportPort["acceptServerReference"]> = async () => {
        const invocationId = "inv:count" as never;
        return {
          ok: true,
          invocationId,
          settlement: Promise.resolve({ status: "succeeded", invocationId, result: 1 }),
        } as never;
      };
      const runtime = createAdmittedServerOperationRuntime(
        createInvocationTransportPort(async () => {
          throw new Error("unexpected declaration transport");
        }, accept),
        { identities: callableIdentities({ countTasks: "ref:count" }) },
      );
      return {
        countTasks: runtime.bind({ callableKey: "countTasks" }),
        land: () => void runtime.identities.replace(callableIdentities({})),
        retire: runtime.retire,
      };
    }
    const page = (title: string, call: boolean, statement = "") =>
      `import { countTasks } from "ui-kit";${statement}
export default function App() { ${call ? "void countTasks().then(() => undefined, () => undefined); " : ""}return <main><h1>${title}</h1></main>; }`;
    const board = page("Board", false);
    /**
     * The re-run's call rejects after the save superseded or retired that run, so its `.then`
     * handler refuses its own call (KST_INTERPRETER_EVALUATION_INVALID): the promise the body
     * discarded rejects unhandled. Anything else unhandled fails the case.
     */
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
    beforeEach(() => {
      unhandled.length = 0;
      process.on("unhandledRejection", onUnhandled);
    });
    afterEach(() => void process.off("unhandledRejection", onUnhandled));
    async function staleHandlersRefused() {
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const reason of unhandled)
        expect(reason).toMatchObject({ code: "KST_INTERPRETER_EVALUATION_INVALID" });
    }

    it("rejects a call the identity table no longer serves, instead of throwing", async () => {
      const transport = transported();
      const call = transport.countTasks as unknown as () => Promise<unknown>;
      await expect(call()).resolves.toBe(1);
      transport.land();
      let dropped: Promise<unknown> | undefined;
      expect(() => (dropped = call())).not.toThrow();
      await expect(dropped).rejects.toThrow(/KST_SERVER_TRANSPORT_UNAVAILABLE/);
      transport.retire();
      let retired: Promise<unknown> | undefined;
      expect(() => (retired = call())).not.toThrow();
      await expect(retired).rejects.toThrow(/KST_SERVER_TRANSPORT_UNAVAILABLE/);
    });

    for (const [name, saved, shown, options] of [
      // The save updates the instance in place over its preview: the saved body is not re-run.
      ["updates in place", board, "Board", {}],
      // A changed module statement: the early re-run in the graph transaction runs the saved body
      // under the save's table, and the running instance shows it until its loader mounts.
      ["replaces the instance", page("Board", false, " globalThis.marker = 1;"), "Tasks", {}],
      // The update runs, fails and reverts to the saved body.
      [
        "fails as it runs",
        board.replace(
          "return <main>",
          'if (globalThis) throw new Error("app failed"); return <main>',
        ),
        "Tasks",
        {},
      ],
      // State evidence naming another predecessor refuses inside the apply.
      ["is refused as it applies", page("Board all", false), "Tasks", { claimed: "npr2_other" }],
    ] as const) {
      it(`shows the page when a save over a preview ${name}`, async () => {
        const transport = transported();
        // The page's diagnostic classifier: a system fault leaves component containment.
        const app = await opened(
          page("Tasks", true),
          {},
          { hostDiagnostic: clientHostDiagnostic },
          { countTasks: transport.countTasks },
        );
        try {
          expect(app.host.textContent).toBe("Tasks");
          await app.update(board, "preview");
          expect(app.host.textContent).toBe("Board");
          transport.land();
          await app.update(saved, "saved", options).catch(() => undefined);
          await settle(() => app.host.querySelector("h1")?.textContent === shown);
          if (name === "updates in place")
            expect(app.handle.lastUpdate).toMatchObject({ ok: true });
          await staleHandlersRefused();
        } finally {
          app.close();
          transport.retire();
        }
      });
    }

    it("lands a save that drops an entry slot its preview defined", async () => {
      const transport = transported();
      const app = await opened(
        page("Tasks", true),
        {},
        // A release reserves the slot before its graph moves: the withdraw leaves it.
        { hostDiagnostic: clientHostDiagnostic, previewSlots: () => () => undefined },
        { countTasks: transport.countTasks },
      );
      try {
        await app.update(board, "preview", {
          files: {
            "app/overdue.tsx": "export default function Overdue() { return <h1>overdue</h1>; }",
          },
        });
        expect(app.host.textContent).toBe("Board");
        transport.land();
        await app.update(board, "saved");
        expect(app.handle.lastUpdate).toMatchObject({ ok: true });
        expect(app.host.textContent).toBe("Board");
        await staleHandlersRefused();
      } finally {
        app.close();
        transport.retire();
      }
    });
  });

  it("shows the saved revision again when a failing preview is cancelled", async () => {
    const app = await opened(listed("Todos", "{}"), {}, {}, rowsKit);
    try {
      await settle(() => app.host.textContent === "Todos1 rows");
      await app.update(failing, "preview");
      await settle(() => app.host.querySelector("h1")?.textContent === "Todos list");
      app.cancel();
      await settle(() => app.host.textContent === "Todos1 rows");
    } finally {
      app.close();
    }
  });
});

/**
 * A library outlet, as a Router's, and the store hooks that feed it: `Outlet` renders the slot body
 * its `page` names under its own placement once `show` ran (a navigation to it). The slot bodies
 * are the ones the preview defined, as a Router reads them from the registry.
 */
function outletRouting() {
  const bodies = new Map<string, (props: unknown) => unknown>();
  const [shown, setShown] = solid.createSignal(false);
  let placement: object | undefined;
  return {
    bodies,
    show() {
      setShown(true);
      solid.flush();
    },
    kit: {
      Outlet(props: { readonly page?: string }) {
        return web.createComponent(solid.Show as never, {
          get when() {
            return shown() ? props.page : undefined;
          },
          children: (slot: () => string) => {
            const node = {};
            placement = Object.freeze({
              key: node,
              node,
              run: Object.freeze([undefined, 0] as const),
              onRelease: (listener: (release: "dispose") => void) =>
                solid.onCleanup(() => listener("dispose")),
              mount: "route",
            });
            try {
              return bodies.get(slot())?.({});
            } finally {
              placement = undefined;
            }
          },
        });
      },
    },
    shape: {
      currentPlacement: () => placement,
      previewSlots: (defined: ReadonlyMap<string, (props: unknown) => unknown>) => {
        for (const [slot, body] of defined) bodies.set(slot, body);
        // A release reserves the slot before its graph moves: the withdraw leaves it.
        return () => undefined;
      },
    },
  };
}

describe("a save over a preview that mounted a page it added", () => {
  const PAGE = "app/page.tsx#Page";
  const page =
    'import { createSignal } from "solid-js"; export default function Page() { const [n, setN] = createSignal(0); return <button id="page-count" onClick={() => setN(n() + 1)}>{n()}</button>; }';
  const files = { "app/page.tsx": page };
  /**
   * The app names the page it routes to, as a route table does; the saved record names none. It
   * binds `solid-js` too, so the page's import changes no native host binding.
   */
  const app = (outlet: string) =>
    `import { createSignal } from "solid-js"; import { Outlet } from "ui-kit"; export default function App() { const [title] = createSignal("Home"); return <main><h1>{title()}</h1><Outlet ${outlet} /></main>; }`;
  /** Clicks a page's counter: a click counts only while the page's run is live. */
  const counts = (host: Element, id = "page-count"): boolean => {
    const count = () => host.querySelector<HTMLButtonElement>(`#${id}`);
    const before = Number(count()!.textContent);
    count()!.click();
    solid.flush();
    return Number(count()!.textContent) === before + 1;
  };

  it("leaves the page live: a click after the save updates it", async () => {
    const routing = outletRouting();
    const opening = await opened(app(""), {}, routing.shape, routing.kit);
    const count = () => opening.host.querySelector<HTMLButtonElement>("#page-count");
    const routed = app(`page="${PAGE}"`);
    try {
      expect(opening.host.textContent).toBe("Home");
      await opening.update(routed, "preview", { files });
      expect([...routing.bodies.keys()]).toEqual([PAGE]);
      routing.show();
      expect(count()?.textContent).toBe("0");
      expect(counts(opening.host)).toBe(true);
      await opening.update(routed, "saved", { files });
      expect(opening.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      await settle(() => count() !== null);
      expect(counts(opening.host)).toBe(true);
    } finally {
      opening.close();
    }
  });

  it("mounts the page's library instance and child once after the save; none is left behind", async () => {
    const routing = outletRouting();
    /** Live `Badge` instances, by label: a mount adds one, its cleanup removes it. */
    const badges: string[] = [];
    /** The page runs whose cleanup ran. */
    const ended: string[] = [];
    const kit = {
      ...routing.kit,
      ended: (label: string) => ended.push(label),
      Badge(props: { readonly label: string }) {
        const label = props.label;
        badges.push(label);
        solid.onCleanup(() => badges.splice(badges.indexOf(label), 1));
        return web.createComponent(() => label, {});
      },
    };
    const withBadge = `import { createSignal, onCleanup } from "solid-js"; import { Badge, ended } from "ui-kit";
function Child() { return <i id="page-child">child</i>; }
export default function Page() { const [n, setN] = createSignal(0); onCleanup(() => ended("page")); return <section><Badge label="page" /><Child /><button id="page-count" onClick={() => setN(n() + 1)}>{n()}</button></section>; }`;
    const opening = await opened(app(""), {}, routing.shape, kit);
    const routed = app(`page="${PAGE}"`);
    const added = { files: { "app/page.tsx": withBadge } };
    try {
      await opening.update(routed, "preview", added);
      routing.show();
      expect(badges).toEqual(["page"]);
      await opening.update(routed, "saved", added);
      // The preview's run ended once, its cleanup running.
      expect(ended).toEqual(["page"]);
      expect(opening.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      expect(badges).toEqual(["page"]);
      expect(opening.host.querySelectorAll("#page-child")).toHaveLength(1);
      expect(opening.host.textContent).toBe("Homepagechild0");
      expect(counts(opening.host)).toBe(true);
    } finally {
      opening.close();
    }
    expect(badges).toEqual([]);
  });

  it("leaves every mounted page live", async () => {
    const routing = outletRouting();
    const SECOND = "app/second.tsx#Second";
    const second = page.replaceAll("page-count", "second-count").replace("Page()", "Second()");
    const both = (pages: boolean) =>
      `import { createSignal } from "solid-js"; import { Outlet } from "ui-kit"; export default function App() { const [title] = createSignal("Home"); return <main><h1>{title()}</h1><header><Outlet ${pages ? `page="${PAGE}"` : ""} /></header><aside><Outlet ${pages ? `page="${SECOND}"` : ""} /></aside></main>; }`;
    const opening = await opened(both(false), {}, routing.shape, routing.kit);
    const added = { files: { ...files, "app/second.tsx": second } };
    try {
      await opening.update(both(true), "preview", added);
      routing.show();
      expect(counts(opening.host)).toBe(true);
      expect(counts(opening.host, "second-count")).toBe(true);
      await opening.update(both(true), "saved", added);
      expect(opening.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
      expect(counts(opening.host)).toBe(true);
      expect(counts(opening.host, "second-count")).toBe(true);
    } finally {
      opening.close();
    }
  });

  it("runs none of the page's code under the saved record when the save is refused before it runs", async () => {
    const routing = outletRouting();
    /** The page's runs, as the store hears of them (a restore's failing re-run reports nothing). */
    let runs = 0;
    // The saved app routes the slot already: its re-run keeps the outlet showing the page.
    const routed = app(`page="${PAGE}"`);
    const opening = await opened(
      routed,
      {},
      {
        ...routing.shape,
        onComponentRun: (declaration: string) => {
          if (declaration === PAGE) runs++;
        },
      },
      routing.kit,
    );
    try {
      await opening.update(routed, "preview", { files });
      routing.show();
      expect(runs).toBe(1);
      await expect(
        opening.update(routed, "saved", { files, claimed: "npr2_other" }),
      ).rejects.toThrow("state evidence names different installed NF records");
      await settle(() => opening.host.querySelector("h1")?.textContent === "Home");
      // The page unmounted before the saved record re-ran, which lacks its entry: nothing ran it there.
      expect(runs).toBe(1);
    } finally {
      opening.close();
    }
  });

  it("shows the saved revision, without the page, when the save throws as it applies", async () => {
    const routing = outletRouting();
    const opening = await opened(app(""), {}, routing.shape, routing.kit);
    const routed = app(`page="${PAGE}"`);
    try {
      await opening.update(routed, "preview", { files });
      routing.show();
      expect(counts(opening.host)).toBe(true);
      // State evidence naming another predecessor refuses inside the apply, after the preview ended.
      await expect(
        opening.update(routed, "saved", { files, claimed: "npr2_other" }),
      ).rejects.toThrow("state evidence names different installed NF records");
      await settle(() => opening.host.querySelector("#page-count") === null);
      expect(opening.host.textContent).toBe("Home");
    } finally {
      opening.close();
    }
  });

  it("reports the saved revision's failure, the page staying live (BUGS #1608)", async () => {
    const routing = outletRouting();
    /** `List` reads an async `page` through the library `Rows`; filters set make the read throw. */
    const listed = (
      filters: string,
      outlet: string,
    ) => `import { createMemo, createSignal } from "solid-js";
import { Outlet, Rows } from "ui-kit";
function List() {
  const [filters] = createSignal<Readonly<Record<string, unknown>>>(${filters});
  const page = createMemo(async () => {
    const set = filters();
    await Promise.resolve();
    if (Object.keys(set).length > 0) throw new Error("bad filters");
    return { rows: ["a"] };
  });
  return <Rows page={page} />;
}
export default function App() { return <main><List /><Outlet ${outlet} /></main>; }`;
    const contained: string[] = [];
    const opening = await opened(
      listed("{}", ""),
      {},
      {
        ...routing.shape,
        onComponentError: (declaration: string) => contained.push(declaration),
      },
      { ...routing.kit, ...rowsKit },
    );
    const failing = listed("{ overdueOnly: false }", `page="${PAGE}"`);
    try {
      await settle(() => opening.host.textContent === "1 rows");
      await opening.update(failing, "preview", { files });
      await settle(() => contained.length === 1);
      routing.show();
      expect(counts(opening.host)).toBe(true);
      await opening.update(failing, "saved", { files });
      // The save's re-run of `List` fails as the preview's did, and the save reports it.
      await settle(() => contained.length === 2);
      expect(contained).toEqual(["app/main.tsx#List", "app/main.tsx#List"]);
      expect(counts(opening.host)).toBe(true);
    } finally {
      opening.close();
    }
  });
});

describe("a component first mounted during a preview renders the saved code after the revert", () => {
  /**
   * `Board` labelled `label` with a counter of its own; App mounts it through `shape` once its
   * `show` button is clicked. `scope`: where `show` lives.
   */
  const page = (label: string, shape: "ternary" | "show" | "for", scope: "app" | "module") => {
    const signal = "const [show, setShow] = createSignal(false);";
    const mounted =
      shape === "ternary"
        ? "{show() ? <Board /> : null}"
        : shape === "show"
          ? "<Show when={show()}><Board /></Show>"
          : "<For each={show() ? [1] : []}>{() => <Board />}</For>";
    return `import { createSignal, Show, For } from "solid-js";
${scope === "module" ? `export ${signal}` : ""}
function Board() { const [n, setN] = createSignal(0); return <p><button id="inc" onClick={() => setN(n() + 1)}>inc</button><span id="b">${label}:{n()}</span></p>; }
export default function App() { ${scope === "app" ? signal : ""} return <main><button id="show" onClick={() => setShow(!show())}>toggle</button>${mounted}</main>; }`;
  };
  const text = (host: Element) => host.querySelector("#b")?.textContent ?? null;
  const click = (host: Element, id: string) => {
    host.querySelector<HTMLButtonElement>(`#${id}`)!.click();
    solid.flush();
  };
  for (const shape of ["ternary", "show", "for"] as const)
    for (const scope of ["app", "module"] as const)
      it(`mounted by a state change (${shape}, signal in ${scope}): after the revert, a re-render and a remount`, async () => {
        const app = await opened(page("one", shape, scope));
        try {
          await app.update(page("two", shape, scope), "preview");
          expect(text(app.host)).toBe(null);
          // App does not change: the preview's Board mounts under App's saved run.
          click(app.host, "show");
          click(app.host, "inc");
          expect(text(app.host)).toBe("two:1");
          app.cancel();
          const afterRevert = text(app.host);
          click(app.host, "inc");
          const afterInc = text(app.host);
          click(app.host, "show");
          click(app.host, "show");
          expect([afterRevert, afterInc, text(app.host)]).toEqual(["one:0", "one:1", "one:0"]);
        } finally {
          app.close();
        }
      });

  it("renders the body a later saved update commits, after a preview mounted it and reverted", async () => {
    const app = await opened(page("one", "ternary", "app"));
    try {
      await app.update(page("two", "ternary", "app"), "preview");
      click(app.host, "show");
      expect(text(app.host)).toBe("two:0");
      app.cancel();
      expect(text(app.host)).toBe("one:0");
      // The preview's Board runs the saved one, which runs the committed one.
      await app.update(page("three", "ternary", "app"), "saved");
      expect(text(app.host)).toBe("three:0");
      click(app.host, "inc");
      expect(text(app.host)).toBe("three:1");
    } finally {
      app.close();
    }
  });

  // A save that displaces the open preview reverts the runs the preview's window started, among
  // them the first run of an instance it mounted whose code the save keeps (`Board`). That run's
  // reads of its own JSX (the `n` prop it passes) run on, so the save re-runs `Card` in place.
  for (const through of ["a prop", "a Show callback's prop"] as const)
    it(`a save over the preview re-runs a child of an instance the preview mounted, reading ${through}`, async () => {
      const stopped: unknown[] = [];
      const card =
        through === "a prop"
          ? "<Card n={n()} />"
          : "<Show when={n() >= 0}>{() => <Card n={n()} />}</Show>";
      const source = (label: string) => `import { createSignal, Show } from "solid-js";
function Card(props: { n: number }) { return <span id="b">${label}:{props.n}</span>; }
function Board() { const [n, setN] = createSignal(0); return <p><button id="inc" onClick={() => setN(n() + 1)}>inc</button>${card}</p>; }
export default function App() { const [show, setShow] = createSignal(false); return <main><button id="show" onClick={() => setShow(!show())}>toggle</button>{show() ? <Board /> : null}</main>; }`;
      const app = await opened(source("one"), {}, { onStopped: (d: unknown) => stopped.push(d) });
      try {
        await app.update(source("two"), "preview");
        click(app.host, "show");
        click(app.host, "inc");
        expect(text(app.host)).toBe("two:1");
        await app.update(source("three"), "saved");
        // In place: no component re-ran with its state reset.
        expect(app.handle.lastUpdate).toMatchObject({ ok: true, resets: [] });
        expect(text(app.host)).toBe("three:1");
        click(app.host, "inc");
        expect(text(app.host)).toBe("three:2");
        expect(stopped).toEqual([]);
      } finally {
        app.close();
      }
    });

  it("runs the saved body of a module-level function the preview left in saved module state; a candidate run's own callback refuses", async () => {
    const shared = `const held: (() => string)[] = [];
export const hold = (f: () => string) => { held.push(f); };
export const callAt = (index: number) => held[index]!();`;
    const main = (
      label: string,
    ) => `import { createSignal } from "solid-js"; import { hold, callAt } from "./shared";
function named() { return "named-${label}"; }
const arrow = () => "arrow-${label}";
function Board() { hold(() => "inline-${label}"); return <i>${label}</i>; }
export default function App() {
  const [out, setOut] = createSignal("");
  const [show, setShow] = createSignal(false);
  return <main><button id="hold" onClick={() => { hold(named); hold(arrow); setShow(true); }}>hold</button>${[0, 1, 2, 3].map((index) => `<button id="call${index}" onClick={() => setOut(callAt(${index}))}>call</button>`).join("")}<b id="out">{out()}</b>{show() ? <Board /> : null}</main>;
}`;
    const files = { "app/shared.ts": shared };
    const app = await opened(main("one"), {}, {}, {}, files);
    const escaped: string[] = [];
    const escape = (event: ErrorEvent): void => {
      event.preventDefault();
      escaped.push(String(event.error));
    };
    window.addEventListener("error", escape);
    /** What each held function answers, in order; `-` for a call that threw to its caller. */
    const answers = (count: number) =>
      Array.from({ length: count }, (_, index) => {
        app.host.querySelector<HTMLElement>("#out")!.textContent = "-";
        click(app.host, `call${index}`);
        return app.host.querySelector("#out")!.textContent;
      });
    try {
      await app.update(main("two"), "preview", { files });
      // The saved App's handler holds the preview's `named` and `arrow`; the preview's Board an inline arrow.
      click(app.host, "hold");
      expect(answers(3)).toEqual(["named-two", "arrow-two", "inline-two"]);
      app.cancel();
      // The revert re-ran Board under the saved body, which held one more.
      expect(answers(4)).toEqual(["named-one", "arrow-one", "-", "inline-one"]);
      expect(escaped).toEqual([expect.stringContaining("(superseded-run)")]);
    } finally {
      window.removeEventListener("error", escape);
      app.close();
    }
  });

  it("mounted as a component only the candidate declares: the revert shows the saved one", async () => {
    const views = (extra: boolean) =>
      `import { createSignal } from "solid-js";
export const [show, setShow] = createSignal(false);
function Board() { return <span id="b">one</span>; }
${extra ? 'function Extra() { return <span id="b">extra</span>; }' : ""}
const views = { a: ${extra ? "Extra" : "Board"} };
export default function App() { return <main><button id="show" onClick={() => setShow(!show())}>toggle</button>{show() ? <views.a /> : null}</main>; }`;
    // The candidate's added component is an entry slot the preview defines.
    const app = await opened(views(false), {}, { previewSlots: () => () => undefined });
    try {
      await app.update(views(true), "preview");
      click(app.host, "show");
      expect(text(app.host)).toBe("extra");
      app.cancel();
      expect(text(app.host)).toBe("one");
    } finally {
      app.close();
    }
  });

  const PAGE = "app/page.tsx#Page";
  /** Page labelled `page`, rendering Card labelled `card`, each with a counter. */
  const pageFile = (page: string, card: string) =>
    `import { createSignal } from "solid-js";
function Card() { const [n, setN] = createSignal(0); return <p><button id="inc" onClick={() => setN(n() + 1)}>inc</button><span id="b">${card}:{n()}</span></p>; }
export default function Page() { return <section><h2 id="page">${page}</h2><Card /></section>; }`;
  const routed = `import { createSignal } from "solid-js"; import { Outlet } from "ui-kit"; export default function App() { const [title] = createSignal("Home"); return <main><h1>{title()}</h1><Outlet page="${PAGE}" /></main>; }`;
  const read = (host: Element) =>
    `${host.querySelector("#page")?.textContent ?? "-"}/${text(host) ?? "-"}`;
  for (const changed of ["page and card", "card only"] as const)
    it(`mounted by a navigation to a saved page (${changed} changed): after the revert and a re-render`, async () => {
      const routing = outletRouting();
      const define = client._$define;
      // The saved record's slot bodies, as a Router reads them from the registry.
      client._$define = (slot, body) =>
        routing.bodies.set(slot, body as (props: unknown) => unknown);
      try {
        const opening = await opened(routed, {}, routing.shape, routing.kit, {
          "app/page.tsx": pageFile("one", "one"),
        });
        try {
          await opening.update(routed, "preview", {
            files: { "app/page.tsx": pageFile(changed === "card only" ? "one" : "two", "two") },
          });
          routing.show();
          click(opening.host, "inc");
          expect(read(opening.host)).toBe(changed === "card only" ? "one/two:1" : "two/two:1");
          opening.cancel();
          const afterRevert = read(opening.host);
          click(opening.host, "inc");
          expect([afterRevert, read(opening.host)]).toEqual(["one/one:0", "one/one:1"]);
        } finally {
          opening.close();
        }
      } finally {
        client._$define = define;
      }
    });
});
