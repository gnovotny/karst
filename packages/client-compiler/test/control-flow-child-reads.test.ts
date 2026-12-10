// @vitest-environment jsdom
/**
 * Reactive reads made by the child expressions of control flow and components, on the production
 * runtime against stock Solid. Each source is compiled twice: through the real roster, client
 * input and emission, and by the Solid JSX backend alone. Both run on the same installed Solid
 * and DOM backend, so a difference is the site wrappers'.
 */
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import {
  createComponent,
  createSignal,
  flush,
  resetErrorHalt,
  Show,
  type Component,
} from "solid-js";
import { render } from "@solidjs/web";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import type { SiteRecord, SlotId } from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { clientInputForRevision } from "../src";
import { emitRevision } from "../src/compile/emit-revision";
import { linkedDeltas } from "./linked-deltas";
import { jsxBackendTransform } from "../src/compile/jsx-backend";
import { currentChain, wrapAt } from "../../client-runtime/src/image/chain";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";
import type { EmittedModule } from "../src/compile/contracts";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const APP: SlotId = "src/App.tsx#App";
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  resetErrorHalt();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
});

const LIBRARY_HASH = `b3:${"7".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`;
const LIBRARY: EmittedModule = Object.freeze({
  bytes: new Uint8Array(),
  hash: LIBRARY_HASH,
  url: `/m/${LIBRARY_HASH.replace(":", "-")}.js`,
  map: new Uint8Array(),
});
const authority = Object.assign(
  async (): Promise<EmittedModule> => {
    throw new Error("unexpected ecosystem build");
  },
  { library: LIBRARY },
);

async function emit(source: string) {
  const files = [{ path: "src/App.tsx", source }];
  const [project, derived] = await Promise.all([
    normalizeProjectModules([...files], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }),
    deriveProject(files),
  ]);
  const authoredSiteRoster = deriveAuthenticatedAuthoredSiteRoster(
    derived,
    Object.freeze({
      sessionId: "control-flow-child-reads",
      walEpoch: "test",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  const input = clientInputForRevision({
    routing: undefined,
    preferredModule: "src/App.tsx",
    project,
    projectId: "control-flow-child-reads",
    authoredSiteRoster,
  });
  const emitted = await emitRevision(input, authority);
  return { input, emitted, cold: new TextDecoder().decode(emitted.cold.bytes) };
}

async function deliver(code: string) {
  vi.stubGlobal("__controlFlowChildReads", { ...solid, ...backend });
  const delivered = transformSync(code, {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            path.replaceWith(
              t.variableDeclaration(
                "const",
                path.node.specifiers.map((spec) => {
                  if (!t.isImportSpecifier(spec))
                    throw new Error("expected a named library import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.identifier("globalThis"),
                        t.identifier("__controlFlowChildReads"),
                      ),
                      t.stringLiteral(imported),
                      true,
                    ),
                  );
                }),
              ),
            );
          },
        },
      }),
    ],
  })!.code!;
  return (await import(`data:text/javascript,${encodeURIComponent(delivered)}`)) as {
    default: unknown;
  };
}

function mountRoot(root: () => unknown): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(root as () => never, host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return host;
}

/** The emitted cold module on the production runtime. */
async function bootEmitted(cold: string) {
  const module = (await deliver(cold)) as { default: (client: ClientExecutionContext) => void };
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("src/App.tsx");
  module.default(store);
  return { store, host: mountRoot(() => createComponent(store._$ref(APP) as Component, {})) };
}

const bootKarst = async (source: string): Promise<HTMLElement> =>
  (await bootEmitted((await emit(source)).cold)).host;

/** The same source through the Solid JSX backend alone. */
async function bootStock(source: string): Promise<HTMLElement> {
  const module = (await deliver(await jsxBackendTransform(source, "src/App.tsx"))) as {
    default: Component;
  };
  return mountRoot(() => createComponent(module.default, {}));
}

const htmlOf = (host: HTMLElement) =>
  host.querySelector("main")!.innerHTML.replace(/<!--[^>]*-->/gu, "");
/** The page after mounting and after each click. */
function drive(host: HTMLElement, clicks: readonly string[]): string[] {
  const seen = [htmlOf(host)];
  for (const id of clicks) {
    host.querySelector(`#${id}`)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flush();
    seen.push(htmlOf(host));
  }
  return seen;
}

const page = (
  imports: string,
  body: string,
  extra = "",
) => `import { createSignal, ${imports} } from "solid-js";
function Dot() {
  return <span>.</span>;
}
function Dash() {
  return <span>-</span>;
}
${extra}export default function App() {
  const [open, setOpen] = createSignal(true);
  const [count, setCount] = createSignal(1);
  const [dash, setDash] = createSignal(false);
  return (
    <div>
      <button id="toggle" onClick={() => setOpen(!open())} />
      <button id="inc" onClick={() => setCount(count() + 1)} />
      <button id="swap" onClick={() => setDash(!dash())} />
      <main>${body}</main>
    </div>
  );
}
`;

const PANEL = `function Panel(props: { open: boolean; n: number; icon: typeof Dot }) {
  return <i>%</i>;
}
`;
const panel = (inner: string) =>
  [
    PANEL.replace("%", inner),
    "<Panel open={open()} n={count()} icon={dash() ? Dash : Dot} />",
  ] as const;

const CASES: Record<string, readonly [imports: string, body: string, extra?: string]> = {
  "show text prop read": [
    "Show",
    panel("<Show when={props.open}>{props.n}</Show>")[1],
    panel("<Show when={props.open}>{props.n}</Show>")[0],
  ],
  "show signal read": ["Show", "<Show when={open()}>{count()}</Show>"],
  "show nested element": [
    "Show",
    "<Show when={open()}><p title={String(count())}>{count()}</p></Show>",
  ],
  "show member tag": [
    "Show",
    panel("<Show when={props.open}><props.icon /></Show>")[1],
    panel("<Show when={props.open}><props.icon /></Show>")[0],
  ],
  "show mixed children": ["Show", "<Show when={open()}>a{count()}b</Show>"],
  "show conditional child": ["Show", "<Show when={open()}>{dash() ? <Dash /> : <Dot />}</Show>"],
  "show keyed function child element": [
    "Show",
    "<Show when={open() && count()} keyed>{(v) => <b>{v}:{dash() ? 1 : 0}</b>}</Show>",
  ],
  "show keyed function child direct read": [
    "Show",
    '<Show when={open() && "k"} keyed>{(v) => v + String(count())}</Show>',
  ],
  "show function child element": [
    "Show",
    "<Show when={open() && count()}>{(v) => <b>{v()}:{dash() ? 1 : 0}</b>}</Show>",
  ],
  "show function child direct read": [
    "Show",
    "<Show when={open()}>{(v) => String(v()) + String(count())}</Show>",
  ],
  "show fallback direct read": ["Show", "<Show when={!open()} fallback={count()}>shown</Show>"],
  "show fallback element": [
    "Show",
    "<Show when={!open()} fallback={<em>{count()}</em>}>shown</Show>",
  ],
  "show fallback member tag": [
    "Show",
    panel("<Show when={!props.open} fallback={<props.icon />}>shown</Show>")[1],
    panel("<Show when={!props.open} fallback={<props.icon />}>shown</Show>")[0],
  ],
  "for keyed fallback direct read": [
    "For",
    '<For each={open() ? [] : ["a"]} fallback={count()}>{(item) => <b>{item}</b>}</For>',
  ],
  "for keyed fallback element": [
    "For",
    '<For each={open() ? [] : ["a"]} fallback={<em>{count()}</em>}>{(item) => <b>{item}</b>}</For>',
  ],
  "for keyed fallback conditional": [
    "For",
    '<For each={open() ? [] : ["a"]} fallback={dash() ? <Dash /> : <Dot />}>{(item) => <b>{item}</b>}</For>',
  ],
  "for keyed row element": [
    "For",
    '<For each={open() ? ["a", "b"] : []}>{(item) => <b>{item}:{count()}</b>}</For>',
  ],
  "for keyed row direct read": [
    "For",
    '<For each={open() ? ["a", "b"] : []}>{(item) => item + String(count())}</For>',
  ],
  "for unkeyed fallback direct read": [
    "For",
    '<For each={open() ? [] : ["a"]} keyed={false} fallback={count()}>{(item) => <b>{item()}</b>}</For>',
  ],
  "for unkeyed fallback conditional": [
    "For",
    '<For each={open() ? [] : ["a"]} keyed={false} fallback={dash() ? <Dash /> : <Dot />}>{(item) => <b>{item()}</b>}</For>',
  ],
  "for unkeyed row direct read": [
    "For",
    '<For each={open() ? ["a", "b"] : []} keyed={false}>{(item) => item() + String(count())}</For>',
  ],
  "switch match direct read": [
    "Switch, Match",
    "<Switch fallback={count()}><Match when={open()}>{count()}</Match></Switch>",
  ],
  "switch match conditional child": [
    "Switch, Match",
    "<Switch fallback={dash() ? <Dash /> : <Dot />}><Match when={open()}>{dash() ? <Dash /> : <Dot />}</Match></Switch>",
  ],
  "switch match function child": [
    "Switch, Match",
    "<Switch><Match when={open() && count()}>{(v) => <b>{v()}:{dash() ? 1 : 0}</b>}</Match></Switch>",
  ],
  "loading direct read": [
    "Loading",
    "<Loading fallback={count()}>{count()}{dash() ? <Dash /> : <Dot />}</Loading>",
  ],
  "loading single conditional": [
    "Loading",
    '<Loading fallback="wait">{dash() ? <Dash /> : <Dot />}</Loading>',
  ],
  "errored direct read": ["Errored", '<Errored fallback={() => "err"}>{count()}</Errored>'],
  "errored conditional": [
    "Errored",
    '<Errored fallback={() => "err"}>{dash() ? <Dash /> : <Dot />}</Errored>',
  ],
  "component children direct read": [
    "Show",
    "<Box>{count()}</Box>",
    "function Box(props: { children?: unknown }) {\n  return <section>{props.children}</section>;\n}\n",
  ],
  "component children conditional": [
    "Show",
    "<Box>{dash() ? <Dash /> : <Dot />}</Box>",
    "function Box(props: { children?: unknown }) {\n  return <section>{props.children}</section>;\n}\n",
  ],
  "component children member tag": [
    "Show",
    panel("<Box><props.icon /></Box>")[1],
    "function Box(props: { children?: unknown }) {\n  return <section>{props.children}</section>;\n}\n" +
      panel("<Box><props.icon /></Box>")[0],
  ],
  "show under show": [
    "Show",
    "<Show when={open()}><Show when={count() > 0}>{count()}</Show></Show>",
  ],
  "show in for row": [
    "Show, For",
    '<For each={["a", "b"]}>{(item) => <Show when={open()}>{item + String(count())}</Show>}</For>',
  ],
  "repeat direct read": [
    "Repeat",
    "<Repeat count={open() ? 2 : 0} fallback={count()}>{(i) => String(i) + String(count())}</Repeat>",
  ],
  "repeat element": [
    "Repeat",
    "<Repeat count={open() ? 2 : 0} fallback={<em>{count()}</em>}>{(i) => <b>{i}:{count()}</b>}</Repeat>",
  ],
  "errored shown fallback": [
    "Errored",
    '<Errored fallback={() => "failed" + String(count())}>{fail(open())}</Errored>',
    'function fail(now: boolean): string {\n  if (now) throw "boom";\n  return "fine";\n}\n',
  ],
  "loading shown fallback": [
    "Loading, createMemo",
    "<Loading fallback={count()}><Slow /></Loading>",
    "function Slow() {\n  const value = createMemo(() => new Promise<string>(() => undefined));\n  return <b>{value()}</b>;\n}\n",
  ],
  "loading shown fallback conditional": [
    "Loading, createMemo",
    "<Loading fallback={dash() ? <Dash /> : <Dot />}><Slow /></Loading>",
    "function Slow() {\n  const value = createMemo(() => new Promise<string>(() => undefined));\n  return <b>{value()}</b>;\n}\n",
  ],
  "dynamic component": [
    "Show",
    "<Dynamic component={dash() ? Dash : Dot} />",
    'import { Dynamic } from "@solidjs/web";\n',
  ],
  "dynamic children direct read": [
    "Show",
    "<Dynamic component={Box}>{count()}{dash() ? <Dash /> : <Dot />}</Dynamic>",
    'import { Dynamic } from "@solidjs/web";\nfunction Box(props: { children?: unknown }) {\n  return <section>{props.children}</section>;\n}\n',
  ],
};

/**
 * What stock renders for the `Show` shapes whose branch expression reads a signal directly, after
 * each click of {@link CLICKS}. Pinned so the comparison cannot pass on two equal stale renders.
 */
const TRACKED: Record<string, readonly string[]> = {
  "show text prop read": [
    "<i>1</i>",
    "<i>2</i>",
    "<i>2</i>",
    "<i></i>",
    "<i></i>",
    "<i></i>",
    "<i>3</i>",
  ],
  "show signal read": ["1", "2", "2", "", "", "", "3"],
  "show member tag": [
    "<i><span>.</span></i>",
    "<i><span>.</span></i>",
    "<i><span>-</span></i>",
    "<i></i>",
    "<i></i>",
    "<i></i>",
    "<i><span>.</span></i>",
  ],
  "show conditional child": [
    "<span>.</span>",
    "<span>.</span>",
    "<span>-</span>",
    "",
    "",
    "",
    "<span>.</span>",
  ],
  "show fallback direct read": ["1", "2", "2", "shown", "shown", "shown", "3"],
  "show fallback member tag": [
    "<i><span>.</span></i>",
    "<i><span>.</span></i>",
    "<i><span>-</span></i>",
    "<i>shown</i>",
    "<i>shown</i>",
    "<i>shown</i>",
    "<i><span>.</span></i>",
  ],
  "show under show": ["1", "2", "2", "", "", "", "3"],
  "show in for row": ["a1b1", "a2b2", "a2b2", "", "", "", "a3b3"],
};
const CLICKS = ["inc", "swap", "toggle", "inc", "swap", "toggle"] as const;

describe("reads made by a control-flow or component child expression", () => {
  it.each(Object.entries(CASES))(
    "%s renders as stock Solid after every update",
    async (name, [imports, body, extra]) => {
      const source = page(imports, body, extra ?? "");
      const stock = drive(await bootStock(source), CLICKS);
      while (cleanups.length) cleanups.pop()!();
      const karst = drive(await bootKarst(source), CLICKS);
      if (name in TRACKED) expect(stock).toEqual(TRACKED[name]);
      expect(karst).toEqual(stock);
    },
    60_000,
  );

  it("every pinned stock sequence names a case", () => {
    expect(Object.keys(TRACKED).filter((name) => !(name in CASES))).toEqual([]);
  });
});

describe("a Show branch site", () => {
  const SITE: SiteRecord = { id: "s1", nfId: "n-s1", decl: APP, span: [1, 0, 1, 0] };

  it("reads children and fallback tracked, each under its own branch link", () => {
    const [on, setOn] = createSignal(true);
    const [n, setN] = createSignal(1);
    const chains: (readonly string[])[] = [];
    const At = wrapAt(Show as Component<Record<string, unknown>>, SITE, "show") as Component<
      Record<string, unknown>
    >;
    const host = mountRoot(() =>
      createComponent(At, {
        get when() {
          return on();
        },
        get children() {
          chains.push(currentChain());
          return `shown ${n()}`;
        },
        get fallback() {
          chains.push(currentChain());
          return `hidden ${n()}`;
        },
      }),
    );
    expect(host.textContent).toBe("shown 1");
    setN(2);
    flush();
    expect(host.textContent).toBe("shown 2");
    setOn(false);
    flush();
    expect(host.textContent).toBe("hidden 2");
    setN(3);
    flush();
    expect(host.textContent).toBe("hidden 3");
    expect(chains).toEqual([["show:s1:t"], ["show:s1:t"], ["show:s1:f"], ["show:s1:f"]]);
    // Each evaluation of a branch has its own chain array, as host and child occupancy expect.
    expect(new Set(chains).size).toBe(4);
  });

  it("calls a function child untracked with the narrowed value, under the branch link", () => {
    const [value, setValue] = createSignal<string | false>("a");
    const [n, setN] = createSignal(1);
    const calls: string[] = [];
    const At = wrapAt(Show as Component<Record<string, unknown>>, SITE, "show") as Component<
      Record<string, unknown>
    >;
    const host = mountRoot(() =>
      createComponent(At, {
        get when() {
          return value();
        },
        keyed: true,
        children: (item: string) => {
          calls.push(`${item}@${currentChain().join("/")}`);
          return `${item}${n()}`;
        },
      }),
    );
    expect(host.textContent).toBe("a1");
    // As in Solid, a read in the function child's own body does not re-run it.
    setN(2);
    flush();
    expect(host.textContent).toBe("a1");
    setValue("b");
    flush();
    expect(host.textContent).toBe("b2");
    expect(calls).toEqual(["a@show:s1:t", "b@show:s1:t"]);
  });
});

describe("patches under a Show whose branch reads a signal directly", () => {
  const source = (mark: string, title: string) =>
    page(
      "Show",
      "<h1>" + title + "</h1><Show when={open()}>{dash() ? <Dash /> : <Mark n={count()} />}</Show>",
      `function Mark(props: { n: number }) {\n  return <${mark}>{props.n}</${mark}>;\n}\n`,
    );

  async function patch(
    store: ClientExecutionContext,
    previous: Awaited<ReturnType<typeof emit>>,
    next: Awaited<ReturnType<typeof emit>>,
  ) {
    const before = new Map(previous.input.declarations.map((row) => [row.def, row.source]));
    const changed = next.input.declarations
      .filter((row) => before.get(row.def) !== row.source)
      .map((row) => row.def);
    const deltas = await linkedDeltas(next.input, next.emitted);
    const tx = beginPatch(
      { write: changed, add: [], remove: [] },
      { store, report: () => undefined },
    );
    for (const slot of changed) {
      (
        (await deliver(new TextDecoder().decode(deltas.get(slot)!.bytes))) as {
          default: (client: ClientExecutionContext) => void;
        }
      ).default(tx.view);
    }
    expect((await tx.settled).failed).toEqual([]);
    flush();
    return changed;
  }

  it("lands a patch of the component under the Show and of the component that owns it", async () => {
    const first = await emit(source("b", "one"));
    const second = await emit(source("u", "one"));
    const third = await emit(source("u", "two"));
    for (const revision of [first, second, third])
      expect(revision.emitted.keyedCallbacksClosed).toBe(true);
    const { host, store } = await bootEmitted(first.cold);
    const click = (id: string) => {
      host.querySelector(`#${id}`)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      flush();
    };
    expect(htmlOf(host)).toBe("<h1>one</h1><b>1</b>");
    // The component under the branch.
    expect(await patch(store, first, second)).toEqual(["src/App.tsx#Mark"]);
    expect(htmlOf(host)).toBe("<h1>one</h1><u>1</u>");
    click("inc");
    expect(htmlOf(host)).toBe("<h1>one</h1><u>2</u>");
    // The component that owns the Show. This harness installs no signal continuity plan, so the
    // new body starts from its initial signals; the branch is rebuilt under it and stays reactive.
    expect(await patch(store, second, third)).toEqual(["src/App.tsx#App"]);
    expect(htmlOf(host)).toBe("<h1>two</h1><u>1</u>");
    click("inc");
    expect(htmlOf(host)).toBe("<h1>two</h1><u>2</u>");
    click("swap");
    expect(htmlOf(host)).toBe("<h1>two</h1><span>-</span>");
    click("toggle");
    expect(htmlOf(host)).toBe("<h1>two</h1>");
    click("toggle");
    expect(htmlOf(host)).toBe("<h1>two</h1><span>-</span>");
  }, 120_000);
});
