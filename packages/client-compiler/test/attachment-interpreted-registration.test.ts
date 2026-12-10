// @vitest-environment jsdom
/**
 * Dormant attachment registration on interpreted bases (`interpreted-attachment-registry.ts`):
 * the application instance of a record prepared with `execution.attachmentHooks` registers a host
 * per component run and `For` row, and a record per intrinsic element clone with its roster row,
 * captured scope, per-event dispatchability and skeleton facts; every function handler is
 * installed as a dispatcher. Records are announced once their template's operations ran and
 * released with their owner. With the setting off nothing registers and the record is the one
 * prepared without it.
 */
import * as solid from "solid-js";
import * as solidWeb from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";

import {
  defineInterpretedSlots,
  interpretedAttachmentsOf,
} from "@karst/client-runtime/application-client";
import { installInterpreterInstance } from "@karst/client-runtime/shared-client-adapter";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  decodeNfRecordV1,
  decodeNfUnitV1,
  NO_CATALOG_RECORDS_V1,
  type DecodedNfUnitV1,
} from "@karst/nf-core";
import type { AuthoredSiteRef, AuthoredSiteRosterRow } from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { interpretedAttachmentSupportV1 } from "../src/compile/interpreted-attachment-support";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import type {
  InterpretedAttachmentElementV1,
  InterpretedAttachmentRegistryV1,
} from "../../client-runtime/src/interpreted-attachment-registry";

const projectId = `npr2_b3:${"a".repeat(32)}` as const;
const RELEASE = Object.freeze({
  versionId: `b3:${"9".repeat(32)}` as const,
  clientImageId: `b3:${"d".repeat(32)}` as const,
});
const MAIN = "app/main.tsx";

const stores: ClientExecutionContext[] = [];
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const store of stores.splice(0)) store.dispose();
  flush();
  document.body.replaceChildren();
});

async function prepare(source: string, attachmentHooks?: boolean) {
  const project = await normalizeProjectModules([{ path: MAIN, source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "attachment",
    walEpoch: "epoch",
    seq: 0,
    projectId,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      ...(attachmentHooks === undefined ? {} : { attachmentHooks }),
    },
    ssr: false,
    entry: `${MAIN}#App`,
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  return prepared;
}

/** Prepare and install `source` as the application instance, and render its `App`. */
async function install(
  source: string,
  options: {
    readonly hooks?: boolean;
    readonly runtimeTracking?: boolean;
    readonly probe?: Readonly<Record<string, unknown>>;
    /** Subscribe before the first render. */
    readonly before?: (registry: InterpretedAttachmentRegistryV1) => void;
  } = {},
) {
  const prepared = await prepare(source, options.hooks ?? true);
  const store = installClientExecution(undefined, undefined, options.runtimeTracking ?? true);
  stores.push(store);
  const native = { ...solidWeb, ...solid };
  const units = new Map(
    [...prepared.units.values()].map((row) => [
      row.id,
      decodeNfUnitV1(row.bytes, { verify: "issuer" }),
    ]),
  );
  const successor = (
    await installInterpreterInstance({
      kind: "application",
      recordId: prepared.id,
      release: RELEASE,
      record: decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts),
      units,
      library: native,
      importLibrary: async (binding: { readonly specifier: string }) =>
        binding.specifier === "probe" ? (options.probe ?? {}) : native,
      store: store._$clientStore!,
      ref: store._$ref,
    } as never)
  ).successor;
  const unexpected = (): never => {
    throw new Error("unexpected host port use");
  };
  defineInterpretedSlots(successor, store, {
    bindServerOperation: unexpected,
    bindManagedRouterAction: unexpected,
    bindNativeRouterQuery: unexpected,
  } as never);
  const registry = interpretedAttachmentsOf(store._$clientStore!);
  options.before?.(registry);
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = solidWeb.render(
    () => (store._$ref(`${MAIN}#App` as never) as (props: object) => unknown)({}) as never,
    host,
  );
  let disposed = false;
  const stop = () => {
    if (disposed) return;
    disposed = true;
    dispose();
    host.remove();
  };
  cleanups.push(stop);
  flush();
  const unit = [...units.values()][0]!.unit;
  return { host, registry, unit, stop, prepared };
}

type Row = AuthoredSiteRosterRow;
const declarationRow = (unit: DecodedNfUnitV1["unit"], name: string): AuthoredSiteRef =>
  unit.sites.find(
    (row: Row) =>
      row.kind === "declaration" &&
      row.declarations.some((d) => d.scope === "module" && d.localName === name),
  )!.ref;
const elementRows = (unit: DecodedNfUnitV1["unit"], tag: string): AuthoredSiteRef[] =>
  unit.sites
    .filter((row: Row) => row.kind === "element" && "tag" in row.head && row.head.tag === tag)
    .map((row: Row) => row.ref);
const forRowOf = (unit: DecodedNfUnitV1["unit"]): AuthoredSiteRef =>
  unit.sites.find(
    (row: Row) =>
      row.kind === "element" && row.head.kind === "control-flow" && row.head.binding === "For",
  )!.ref;
const recordsOf = (registry: InterpretedAttachmentRegistryV1): InterpretedAttachmentElementV1[] =>
  [...registry.live].flatMap((host) => [...host.records]);
const recordAt = (registry: InterpretedAttachmentRegistryV1, node: Element) =>
  recordsOf(registry).find((record) => record.node === node);

const APP = `import { For } from "solid-js";
import { rows, on, direct, tuple } from "probe";
function Item(props: { name: string }) {
  let hits = 0;
  return <li><b onClick={() => { hits = hits + 1; }}>{props.name}</b></li>;
}
export default function App() {
  const items = [{ name: "x", run: direct }, { name: "y", run: undefined }];
  return (
    <main>
      <ul><For each={rows()}>{(row) => <Item name={row} />}</For></ul>
      {on() ? <p>on</p> : <span>off</span>}
      <nav>{items.map((item) => <button onClick={item.run}>{item.name}</button>)}</nav>
      <em onClick={[tuple, undefined]} onMouseEnter={[tuple, "d"]}>t</em>
    </main>
  );
}
`;

function probe() {
  const [rows, setRows] = solid.createSignal<string[]>(["a", "b"]);
  const [items, setItems] = solid.createSignal<string[]>(["p", "q"]);
  const [on, setOn] = solid.createSignal(true);
  const calls: { receiver: unknown; args: unknown[] }[] = [];
  return {
    calls,
    setRows,
    setOn,
    setItems,
    values: {
      rows,
      items,
      on,
      direct(this: unknown, ...args: unknown[]) {
        calls.push({ receiver: this, args });
      },
      tuple(this: unknown, ...args: unknown[]) {
        calls.push({ receiver: this, args });
      },
    },
  };
}

/** JSX evaluated away from its run: a render prop another component calls, and a memo's rows. */
const LEXICAL = `import { createMemo } from "solid-js";
import { items, direct } from "probe";
function List(props: { render: (x: string) => unknown }) {
  return <ul>{props.render("r")}</ul>;
}
export default function App() {
  const list = createMemo(() => items().map((i: string) => <i onClick={direct}>{i}</i>));
  return <main><List render={(x: string) => <li>{x}</li>} /><section>{list()}</section></main>;
}
`;

/**
 * Which host each element lands in, by where its function is written (T4's static `hostOf`): a
 * module component's body, or the one arrow written as a `For` element's content.
 */
const HOST_RULE: readonly {
  readonly name: string;
  readonly source: string;
  /** Tag → host (declaration name, "For", or null for unrecorded). */
  readonly hosts: Readonly<Record<string, string | null>>;
  /** Live hosts per declaration name or "For". */
  readonly counts: Readonly<Record<string, number>>;
  /** Tags whose anchors T4 must answer with a host (they have a supported operation). */
  readonly answered?: readonly string[];
}[] = [
  {
    name: "a render prop passed as For children belongs to the component that wrote it",
    source: `import { For } from "solid-js";
import { rows } from "probe";
function List(props: { items: string[]; render: (x: string) => unknown }) {
  return <ul><For each={props.items}>{props.render}</For></ul>;
}
export default function App() {
  return <main><List items={rows()} render={(x: string) => <li>{x}</li>} /></main>;
}
`,
    hosts: { ul: "List", li: "App" },
    counts: { App: 1, List: 1, For: 0 },
  },
  {
    name: "children passed through to For belong to the component that wrote them",
    source: `import { For } from "solid-js";
import { rows } from "probe";
function List(props: { items: string[]; children: (x: string) => unknown }) {
  return <ul><For each={props.items}>{props.children}</For></ul>;
}
export default function App() {
  return <main><List items={rows()}>{(x: string) => <li>{x}</li>}</List></main>;
}
`,
    hosts: { ul: "List", li: "App" },
    counts: { App: 1, List: 1, For: 0 },
  },
  {
    name: "a native wrapper as For children registers no row host; its callbacks belong to App",
    source: `import { For } from "solid-js";
import { rows, wrap } from "probe";
export default function App() {
  return <main><ul><For each={rows()}>{wrap(() => <hr />, (x: string) => <li>{x}</li>)}</For></ul></main>;
}
`,
    hosts: { hr: "App", li: "App" },
    counts: { App: 1, For: 0 },
  },
  {
    name: "a module helper as For children hosts nothing",
    source: `import { For } from "solid-js";
import { rows } from "probe";
function row(x: string) {
  return <li>{x}</li>;
}
export default function App() {
  return <main><ul><For each={rows()}>{row}</For></ul></main>;
}
`,
    hosts: { ul: "App", li: null },
    counts: { App: 1, For: 0 },
  },
  {
    name: "a component as For children hosts each row itself, with no empty row host",
    source: `import { For } from "solid-js";
import { rows } from "probe";
function Item(x: string) {
  return <li>{x}</li>;
}
export default function App() {
  return <main><ul><For each={rows()}>{Item}</For></ul></main>;
}
`,
    hosts: { ul: "App", li: "Item" },
    counts: { App: 1, Item: 2, For: 0 },
  },
  {
    name: "an arrow written as For content is the row host",
    source: `import { For } from "solid-js";
import { rows } from "probe";
export default function App() {
  return <main><ul><For each={rows()}>{(x: string) => <li>{x}</li>}</For></ul></main>;
}
`,
    hosts: { ul: "App", li: "For" },
    counts: { App: 1, For: 2 },
  },
  {
    name: "a function expression written as For content is the row host",
    source: `import { For } from "solid-js";
import { rows } from "probe";
export default function App() {
  return <main><ul><For each={rows()}>{function (x: string) { return <li onClick={() => x}>{x}</li>; }}</For></ul></main>;
}
`,
    hosts: { ul: "App", li: "For" },
    counts: { App: 1, For: 2 },
    answered: ["li"],
  },
  {
    name: "an arrow written as the content of For imported under another name is the row host",
    source: `import { For as Each } from "solid-js";
import { rows } from "probe";
export default function App() {
  return <main><ul><Each each={rows()}>{(x: string) => <li onClick={() => x}><b /></li>}</Each></ul></main>;
}
`,
    hosts: { ul: "App", li: "For", b: "For" },
    counts: { App: 1, For: 2 },
    answered: ["li"],
  },
  {
    name: "a direct component call registers the component's host",
    source: `function Card(props: { t: string }) {
  return <p>{props.t}</p>;
}
export default function App() {
  return <main>{Card({ t: "x" })}</main>;
}
`,
    hosts: { main: "App", p: "Card" },
    counts: { App: 1, Card: 1 },
  },
];

describe("interpreted attachment hosts follow where a function is written", () => {
  for (const rule of HOST_RULE) {
    it(rule.name, async () => {
      const values = {
        rows: solid.createSignal(["a", "b"])[0],
        wrap:
          (before: () => unknown, fn: (x: unknown) => unknown) =>
          (x: unknown): unknown => [before(), fn(x)],
      };
      const { host, registry, unit, prepared } = await install(rule.source, { probe: values });
      const forRows = unit.sites.filter(
        (row: Row) =>
          row.kind === "element" && row.head.kind === "control-flow" && row.head.binding === "For",
      );
      const siteOf = (name: string): AuthoredSiteRef =>
        name === "For" ? forRows[0]!.ref : declarationRow(unit, name);
      for (const [tag, expected] of Object.entries(rule.hosts)) {
        const nodes = [...host.querySelectorAll(tag)];
        expect(nodes.length, tag).toBeGreaterThan(0);
        for (const node of nodes) {
          const record = recordAt(registry, node);
          if (expected === null) expect(record, tag).toBeUndefined();
          else expect(record?.host.site, tag).toEqual(siteOf(expected));
        }
      }
      // T4's static answer agrees wherever it names a host (it names one only for an anchor with
      // some supported operation).
      const support = interpretedAttachmentSupportV1(prepared.units);
      for (const [tag, expected] of Object.entries(rule.hosts))
        for (const ref of elementRows(unit, tag)) {
          const answer = support.anchor(ref);
          const answered = "host" in answer ? answer.host : null;
          if (rule.answered?.includes(tag) === true) expect(answered, tag).not.toBeNull();
          if (answered !== null) expect(answered, tag).toEqual(siteOf(expected!));
        }
      for (const [name, count] of Object.entries(rule.counts))
        expect(
          name === "For" && forRows.length === 0 ? 0 : registry.hostsAt(siteOf(name)).size,
          name,
        ).toBe(count);
    });
  }
});

describe("interpreted attachment registration", () => {
  it("records a render prop's JSX in the host that wrote it, and a memo's recomputed rows with dispatchers", async () => {
    const p = probe();
    const { host, registry, unit } = await install(LEXICAL, { probe: p.values });
    const app = [...registry.hostsAt(declarationRow(unit, "App"))][0]!;
    const list = [...registry.hostsAt(declarationRow(unit, "List"))][0]!;
    // List calls App's render prop inside its <ul>: the <li> is App's.
    expect(recordAt(registry, host.querySelector("ul")!)!.host).toBe(list);
    expect(recordAt(registry, host.querySelector("li")!)!.host).toBe(app);
    const rows = () =>
      [...host.querySelectorAll("section i")].map((node) => recordAt(registry, node));
    expect(rows().map((record) => record?.host)).toEqual([app, app]);
    // The site index, once built, follows later records and releases.
    const atRow = app.elementsAt(elementRows(unit, "i")[0]!);
    expect(atRow.size).toBe(2);

    // Recomputed in a flush, outside any run: still recorded in App, handlers still wrapped.
    p.setItems(["p", "q", "r"]);
    flush();
    const recomputed = rows();
    expect(recomputed.map((record) => record?.host)).toEqual([app, app, app]);
    expect(recomputed.map((record) => record!.dispatches("click"))).toEqual([true, true, true]);
    expect(app.elementsAt(elementRows(unit, "i")[0]!).size).toBe(3);
    const overridden: unknown[] = [];
    recomputed[2]!.override("click", (...args: unknown[]) => {
      overridden.push(args.length);
    });
    p.calls.length = 0;
    (host.querySelectorAll("section i")[2] as HTMLElement).click();
    expect(overridden).toEqual([1]);
    expect(p.calls).toEqual([]);
  });

  it("registers component and For row hosts with their site refs, and element records with skeleton facts", async () => {
    const p = probe();
    const { host, registry, unit } = await install(APP, { probe: p.values });
    const app = [...registry.hostsAt(declarationRow(unit, "App"))];
    expect(app).toHaveLength(1);
    expect(registry.hostsAt(declarationRow(unit, "Item")).size).toBe(2);
    const forRow = forRowOf(unit);
    expect(registry.hostsAt(forRow).size).toBe(2);
    // The adapter hands each host its token at registration; unpaired hosts get distinct ones.
    const tokens = [...registry.live].map((h) => h.t);
    expect(tokens.every((token) => token !== null)).toBe(true);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(app[0]!.continuity()).toBe(app[0]!.t);

    // The <li> belongs to its Item run, not to the For row host or App.
    const li = host.querySelector("li")!;
    const liRecord = recordAt(registry, li)!;
    expect(liRecord.host.site).toEqual(declarationRow(unit, "Item"));
    expect(liRecord.site).toEqual(elementRows(unit, "li")[0]);
    expect([...app[0]!.elementsAt(elementRows(unit, "main")[0]!)].map((r) => r.node)).toEqual([
      host.querySelector("main"),
    ]);

    // Skeleton facts: a root has no parent; <em> is the fourth slot of <main>.
    expect(recordAt(registry, host.querySelector("main")!)!.skeleton).toEqual({
      parent: null,
      index: 0,
    });
    const em = recordAt(registry, host.querySelector("em")!)!;
    expect(em.skeleton.parent).toMatchObject({ tag: "main", spread: false });
    expect(em.skeleton.parent!.slots).toEqual(["element", "hole", "element", "element"]);
    expect(em.skeleton.index).toBe(3);
    expect(recordAt(registry, host.querySelector("b")!)!.skeleton).toMatchObject({
      parent: { tag: "li", slots: ["element"] },
      index: 0,
    });

    // The accessor reads the element's own scope.
    const b = recordAt(registry, host.querySelector("b")!)!;
    expect((b.accessor() as { hits: number }).hits).toBe(0);
    expect(b.accessor()).toBe(b.accessor());
    (host.querySelector("b") as HTMLElement).click();
    expect((b.accessor() as { hits: number }).hits).toBe(1);
    expect(registry.counts.captured).toBeGreaterThan(0);
  });

  it("announces records after their template's events were installed", async () => {
    const p = probe();
    const seen: string[] = [];
    const { host } = await install(APP, {
      probe: p.values,
      before: (registry) =>
        registry.onElementsAnnounced((records) => {
          for (const record of records) {
            // Announced during render: no host has settled yet.
            expect(record.host.settled).toBe(false);
            if (record.node.tagName !== "EM") continue;
            // The direct handler is installed: dispatching now reaches it.
            record.node.dispatchEvent(new Event("mouseenter"));
            seen.push(`em:${p.calls.length}`);
            record.override("click", function (this: unknown, ...args: unknown[]) {
              p.calls.push({ receiver: this, args: ["override", ...args] });
            });
          }
        }),
    });
    expect(seen).toEqual(["em:1"]);
    p.calls.length = 0;
    host.querySelector("em")!.click();
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0]!.args[0]).toBe("override");
  });

  it("records dispatchability per element: mixed .map handlers on one row", async () => {
    const p = probe();
    const { host, registry } = await install(APP, { probe: p.values });
    const [x, y] = [...host.querySelectorAll("nav button")].map((node) =>
      recordAt(registry, node)!,
    );
    expect(x!.site).toEqual(y!.site);
    expect(x!.dispatches("click")).toBe(true);
    expect(y!.dispatches("click")).toBe(false);
    expect(x!.dispatches("input")).toBeUndefined();
  });

  it("forwards the receiver and exactly the native arguments: delegated tuple with undefined data, direct tuple", async () => {
    const p = probe();
    const { host, registry } = await install(APP, { probe: p.values });
    const em = host.querySelector("em")!;
    const record = recordAt(registry, em)!;
    expect(record.dispatches("click")).toBe(true);
    expect(record.dispatches("mouseenter")).toBe(true);

    em.click();
    em.dispatchEvent(new Event("mouseenter"));
    expect(p.calls.map((call) => call.args.length)).toEqual([1, 2]);
    expect(p.calls[0]!.args[0]).toBeInstanceOf(Event);
    expect(p.calls[0]!.receiver).toBe(em);
    expect(p.calls[1]!.args[0]).toBe("d");
    expect((p.calls[1]!.args[1] as Event).type).toBe("mouseenter");

    // The override receives what the base would have.
    const overridden: { receiver: unknown; args: unknown[] }[] = [];
    const replacement = function (this: unknown, ...args: unknown[]) {
      overridden.push({ receiver: this, args });
    };
    record.override("click", replacement);
    record.override("mouseenter", replacement);
    p.calls.length = 0;
    em.click();
    em.dispatchEvent(new Event("mouseenter"));
    expect(p.calls).toEqual([]);
    expect(overridden.map((call) => call.args.length)).toEqual([1, 2]);
    expect(overridden[0]!.receiver).toBe(em);
    expect(overridden[1]!.args[0]).toBe("d");

    // Removed: the base handler again.
    record.override("click", undefined);
    em.click();
    expect(p.calls).toHaveLength(1);
  });

  it("releases records with their owner: re-evaluation, a dropped row host and disposal return the count to zero", async () => {
    const p = probe();
    const { host, registry, unit, stop } = await install(APP, { probe: p.values });
    const settled = registry.liveRecords;
    expect(settled).toBeGreaterThan(0);
    for (let i = 0; i < 20; i += 1) {
      p.setOn((value) => !value);
      flush();
      expect(registry.liveRecords).toBe(settled);
    }
    expect(host.querySelector("p, span")).not.toBeNull();
    const forRow = forRowOf(unit);
    p.setRows(["a"]);
    flush();
    expect(registry.hostsAt(forRow).size).toBe(1);
    expect(registry.hostsAt(declarationRow(unit, "Item")).size).toBe(1);
    // One row host gone with its Item run, <li> and <b>.
    expect(registry.liveRecords).toBe(settled - 2);
    for (let i = 0; i < 10; i += 1) {
      p.setRows(i % 2 === 0 ? ["a", "b", "c"] : ["a"]);
      flush();
    }
    expect(registry.liveRecords).toBe(settled - 2);
    stop();
    flush();
    expect(registry.liveRecords).toBe(0);
    expect(registry.live.size).toBe(0);
  });

  it("announces hosts to settled listeners at the microtask after they registered", async () => {
    const p = probe();
    const batches: number[] = [];
    const { registry } = await install(APP, {
      probe: p.values,
      before: (registry) =>
        registry.onHostsSettled((hosts) => {
          batches.push(hosts.length);
        }),
    });
    await Promise.resolve();
    expect(batches.reduce((sum, n) => sum + n, 0)).toBe(registry.live.size);
    for (const h of registry.live) expect(h.settled).toBe(true);
  });

  it("registers with runtime tracking off", async () => {
    const p = probe();
    const { registry, unit } = await install(APP, { probe: p.values, runtimeTracking: false });
    expect(registry.hostsAt(declarationRow(unit, "App")).size).toBe(1);
    expect(registry.liveRecords).toBeGreaterThan(0);
  });

  it("hooks off: nothing registers and handlers are installed as authored", async () => {
    const p = probe();
    const { host, registry } = await install(APP, { probe: p.values, hooks: false });
    p.setOn(false);
    p.setRows(["a", "b", "c"]);
    flush();
    expect(registry.live.size).toBe(0);
    // The delegated handler is the authored function itself, not a dispatcher.
    const em = host.querySelector("em") as unknown as Record<string, unknown>;
    expect(em["_$$click"]).toBe(p.values.tuple);
  });

  it("hooks off: the record and its units are the ones prepared without the setting; on adds only the flag", async () => {
    const absent = await prepare(APP);
    const off = await prepare(APP, false);
    const on = await prepare(APP, true);
    expect(off.id).toBe(absent.id);
    expect(Buffer.from(off.recordBytes).equals(Buffer.from(absent.recordBytes))).toBe(true);
    expect(on.id).not.toBe(absent.id);
    const unitBytes = (prepared: typeof absent) =>
      [...prepared.units.values()].map((row) => [row.id, Buffer.from(row.bytes).toString("hex")]);
    expect(unitBytes(on)).toEqual(unitBytes(absent));
    const decoded = (prepared: typeof absent) =>
      decodeNfRecordV1(prepared.recordBytes, { verify: "issuer" }, prepared.recordParts);
    expect(decoded(absent).attachmentHooks).toBeUndefined();
    expect(decoded(on).attachmentHooks).toBe(true);
    const { attachmentHooks: _flag, ...rest } = decoded(on);
    expect(rest).toEqual(decoded(absent));

    // The DOM output is the same either way.
    const p = probe();
    const offHost = (await install(APP, { probe: p.values, hooks: false })).host.innerHTML;
    const onHost = (await install(APP, { probe: p.values, hooks: true })).host.innerHTML;
    expect(onHost).toBe(offHost);
  });
});
