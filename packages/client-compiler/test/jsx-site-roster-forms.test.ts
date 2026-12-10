// @vitest-environment jsdom
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import { createComponent, flush, resetErrorHalt, type Component } from "solid-js";
import { render } from "@solidjs/web";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  authoredSiteRoster as authoredSiteRoster_,
  type AuthoredElementHead,
  type SlotId,
} from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { clientInputForRevision } from "../src";
import { linkedDelta, linkedDeltas } from "./linked-deltas";
import { emitRevision } from "../src/compile/emit-revision";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";
import type { EmittedModule } from "../src/compile/contracts";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

type Files = readonly { readonly path: string; readonly source: string }[];
const APP: SlotId = "src/App.tsx#App";
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  resetErrorHalt();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
});

// These projects import only Solid, so emission needs the library's address, not its bytes. The
// test delivers the installed Solid modules for that address itself (see `mount`).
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

/** Source through the real roster, client input and emission. */
async function emit(files: Files) {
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
      sessionId: "jsx-site-roster-forms",
      walEpoch: "test",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  const input = clientInputForRevision({
    routing: undefined,
    preferredModule: "src/App.tsx",
    project,
    projectId: "jsx-site-roster-forms",
    authoredSiteRoster,
  });
  const emitted = await emitRevision(input, authority);
  return {
    project,
    input,
    authoredSiteRoster,
    emitted,
    cold: new TextDecoder().decode(emitted.cold.bytes),
  };
}

/** An emitted module with its library imports delivered from the installed Solid modules. */
async function deliver(code: string) {
  vi.stubGlobal("__jsxSiteRosterForms", { ...solid, ...backend });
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
                        t.identifier("__jsxSiteRosterForms"),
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
    default: (client: ClientExecutionContext) => void;
  };
}

/** Run the emitted cold module on the production runtime. Only library import delivery is test-local. */
async function boot(cold: string) {
  const module = await deliver(cold);
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("src/App.tsx");
  module.default(store);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(APP) as Component, {}), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { host, store };
}

const mount = async (cold: string) => (await boot(cold)).host;
const htmlOf = (host: HTMLElement) => host.innerHTML.replace(/<!--[^>]*-->/gu, "");

/** Land every declaration `next` changed over the running `previous`, as one live patch. */
async function patch(
  store: ClientExecutionContext,
  previous: Awaited<ReturnType<typeof emit>>,
  next: Awaited<ReturnType<typeof emit>>,
): Promise<readonly SlotId[]> {
  const before = new Map(previous.input.declarations.map((row) => [row.def, row.source]));
  const changed = next.input.declarations
    .filter((row) => before.get(row.def) !== row.source)
    .map((row) => row.def);
  const deltas = await linkedDeltas(next.input, next.emitted);
  const tx = beginPatch(
    { write: changed, add: [], remove: [] },
    { store, report: () => undefined },
  );
  for (const slot of changed)
    (await deliver(new TextDecoder().decode(deltas.get(slot)!.bytes))).default(tx.view);
  expect((await tx.settled).failed).toEqual([]);
  flush();
  return changed;
}

/** The module-scope unit of `path` as its own delta module, apart from the declarations around it. */
async function moduleScopeChunkOf(
  compiled: Awaited<ReturnType<typeof emit>>,
  path: string,
): Promise<string> {
  const slot = `${path}#<module-scope>` as SlotId;
  return new TextDecoder().decode(
    (await linkedDelta(compiled.input, compiled.emitted, slot)).bytes,
  );
}

const MARK = "function Mark(props: { text: string }) {\n  return <b>{props.text}</b>;\n}\n";

describe("component elements in module-scope code", () => {
  it("renders a project component from a module-scope array and a module-scope function", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          'import { For } from "solid-js";\n' +
          MARK +
          "const columns = [{ cell: (text: string) => <Mark text={text} /> }];\n" +
          "function badge(text: string) {\n  return <Mark text={text} />;\n}\n" +
          "export default function App() {\n" +
          '  return <main><For each={columns}>{(column) => <i>{column.cell("x")}</i>}</For>{badge("a")}</main>;\n' +
          "}\n",
      },
    ]);
    // The roster holds both module-scope elements in the module container.
    const moduleElements = compiled.authoredSiteRoster.rows.filter(
      (row) => row.kind === "element" && row.ref.container.kind === "module",
    );
    expect(moduleElements.map((row) => (row.kind === "element" ? row.head : null))).toEqual([
      {
        kind: "component",
        binding: { scope: "module", modulePath: "src/App.tsx", localName: "Mark" },
      },
      {
        kind: "component",
        binding: { scope: "module", modulePath: "src/App.tsx", localName: "Mark" },
      },
    ]);
    // The unit consumes exactly those rows.
    const unit = compiled.input.declarations.find(
      (row) => row.def === "src/App.tsx#<module-scope>",
    )!;
    expect(unit.authoredSites?.map((site) => site.ref)).toEqual(
      moduleElements.map((row) => row.ref),
    );
    // A module-scope site mints no runtime token: the head reads the slot's use handle directly.
    const chunk = await moduleScopeChunkOf(compiled, "src/App.tsx");
    expect(chunk).toContain('_$ref("src/App.tsx#Mark", "use")');
    expect(chunk).not.toContain("_$at(");
    expect(chunk).not.toContain("_$sites(");
    expect(
      compiled.emitted.authoredSiteBindings.every(
        (binding) => binding.declarationSlot !== "src/App.tsx#<module-scope>",
      ),
    ).toBe(true);

    const host = await mount(compiled.cold);
    expect(host.innerHTML.replace(/<!--[^>]*-->/gu, "")).toBe(
      "<main><i><b>x</b></i><b>a</b></main>",
    );
  }, 60_000);

  it("renders factories exported from another file: project component, callback prop, keyed Show", async () => {
    const compiled = await emit([
      {
        path: "src/columns.tsx",
        source:
          'import { Show } from "solid-js";\n' +
          "function Mark(props: { text: string; onHide: () => void }) {\n" +
          "  return <b onClick={() => props.onHide()}>{props.text}</b>;\n}\n" +
          "export const createColumns = (n: number, hide: (key: string) => void) => [\n" +
          '  { cell: (text: string) => <Mark text={text + n} onHide={() => hide("a")} /> },\n' +
          "  {\n    cell: (text: string) => {\n" +
          "      const label = () => (n > 0 ? text : undefined);\n" +
          "      return (\n        <Show when={label()} keyed>\n          {(label) => <u>{label}</u>}\n        </Show>\n      );\n" +
          "    }\n  }\n];\n",
      },
      {
        path: "src/App.tsx",
        source:
          'import { For } from "solid-js";\n' +
          'import { createColumns } from "./columns";\n' +
          "export default function App() {\n" +
          "  const columns = createColumns(1, (key) => { document.body.dataset.hidden = key; });\n" +
          '  return <main><For each={columns}>{(column) => <i>{column.cell("x")}</i>}</For></main>;\n' +
          "}\n",
      },
    ]);
    const chunk = await moduleScopeChunkOf(compiled, "src/columns.tsx");
    expect(chunk).toContain('_$ref("src/columns.tsx#Mark", "use")');
    expect(chunk).not.toContain("_$at(");

    const host = await mount(compiled.cold);
    expect(host.innerHTML.replace(/<!--[^>]*-->/gu, "")).toBe(
      "<main><i><b>x1</b></i><i><u>x</u></i></main>",
    );
    host.querySelector("b")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(document.body.dataset.hidden).toBe("a");
  }, 60_000);

  it("owns the elements of a module statement that binds several names or none", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          MARK +
          'const [second, first] = [() => <Mark text="2" />, () => <Mark text="1" />];\n' +
          "const registry: Array<() => unknown> = [];\n" +
          'registry.push(() => <Mark text="3" />);\n' +
          "export default function App() {\n  return <main>{first()}{second()}{registry[0]!()}</main>;\n}\n",
      },
    ]);
    const unit = compiled.input.declarations.find(
      (row) => row.def === "src/App.tsx#<module-scope>",
    )!;
    expect(unit.authoredSites).toHaveLength(3);
    const host = await mount(compiled.cold);
    expect(host.innerHTML.replace(/<!--[^>]*-->/gu, "")).toBe(
      "<main><b>1</b><b>2</b><b>3</b></main>",
    );
  }, 60_000);

  it("still checks intrinsic and fragment occurrences of module-scope code against the roster", async () => {
    const files = [
      {
        path: "src/App.tsx",
        source:
          "const badge = (text: string) => <><span>{text}</span><em>!</em></>;\n" +
          'export default function App() {\n  return <main>{badge("a")}</main>;\n}\n',
      },
    ];
    const compiled = await emit(files);
    const unit = compiled.input.declarations.find(
      (row) => row.def === "src/App.tsx#<module-scope>",
    )!;
    expect(unit.authoredSites?.map((site) => site.head.kind)).toEqual([
      "fragment",
      "intrinsic",
      "intrinsic",
    ]);
    const host = await mount(compiled.cold);
    expect(host.innerHTML.replace(/<!--[^>]*-->/gu, "")).toBe(
      "<main><span>a</span><em>!</em></main>",
    );

    // A unit handed fewer rows than it emits is refused, as for a component declaration.
    const declarations = compiled.input.declarations.map((row) =>
      row.def !== unit.def
        ? row
        : Object.freeze({ ...row, authoredSites: Object.freeze(row.authoredSites!.slice(0, 1)) }),
    );
    await expect(
      emitRevision(Object.freeze({ ...compiled.input, declarations }), authority),
    ).rejects.toThrow(/omitted emitted JSX occurrence/);
  }, 60_000);

  it("a patch of a component named by a module-scope element updates the element", async () => {
    const source = (tag: string) =>
      `function Mark(props: { text: string }) {\n  return <${tag}>{props.text}</${tag}>;\n}\n` +
      "function badge(text: string) {\n  return <Mark text={text} />;\n}\n" +
      'export default function App() {\n  return <main>{badge("a")}</main>;\n}\n';
    const previous = await emit([{ path: "src/App.tsx", source: source("b") }]);
    const next = await emit([{ path: "src/App.tsx", source: source("u") }]);
    const { host, store } = await boot(previous.cold);
    expect(htmlOf(host)).toBe("<main><b>a</b></main>");
    // Only the component changed: the module-scope unit that names it is not re-landed.
    expect(await patch(store, previous, next)).toEqual(["src/App.tsx#Mark"]);
    expect(htmlOf(host)).toBe("<main><u>a</u></main>");
  }, 60_000);
});

describe("component elements whose head is a parameter or a nested declaration", () => {
  const DOT = "function Dot() {\n  return <span>.</span>;\n}\n";

  it("renders an alias declared in a callback and members of a parameter", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          'import { For } from "solid-js";\n' +
          DOT +
          "function Row(props: { icon: typeof Dot }) {\n  return <i><props.icon /></i>;\n}\n" +
          "export default function App() {\n" +
          "  const items = [{ icon: Dot }, { icon: Dot }];\n" +
          "  return (\n    <main>\n      <Row icon={Dot} />\n" +
          "      <For each={items}>\n" +
          "        {(item) => {\n          const Icon = item.icon;\n          return <b><Icon /><item.icon /></b>;\n        }}\n" +
          "      </For>\n    </main>\n  );\n}\n",
      },
    ]);
    const lexical = compiled.authoredSiteRoster.rows.flatMap((row) =>
      row.kind === "element" && row.head.kind === "lexical" ? [row] : [],
    );
    expect(
      lexical
        .map((row) => row.head)
        .sort((left, right) => (JSON.stringify(left) < JSON.stringify(right) ? -1 : 1)),
    ).toEqual([
      { kind: "lexical", name: "Icon" },
      { kind: "lexical", name: "item", members: ["icon"] },
      { kind: "lexical", name: "props", members: ["icon"] },
    ]);
    // Inside a component each one is an ordinary site: it has a token and a runtime path.
    for (const row of lexical) {
      expect(
        compiled.emitted.authoredSiteBindings.some(
          (binding) =>
            JSON.stringify(binding.ref) === JSON.stringify(row.ref) &&
            binding.head.kind === "lexical",
        ),
      ).toBe(true);
    }
    // Every site holder is a proven emitted site, so the revision stays patchable.
    expect(compiled.emitted.keyedCallbacksClosed).toBe(true);
    const host = await mount(compiled.cold);
    const dot = "<span>.</span>";
    expect(host.innerHTML.replace(/<!--[^>]*-->/gu, "")).toBe(
      `<main><i>${dot}</i><b>${dot}${dot}</b><b>${dot}${dot}</b></main>`,
    );
  }, 60_000);

  it("renders the same heads in module-scope code", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          DOT +
          "const cell = (item: { icon: typeof Dot }) => {\n  const Icon = item.icon;\n" +
          "  return <b><Icon /><item.icon /></b>;\n};\n" +
          "export default function App() {\n  return <main>{cell({ icon: Dot })}</main>;\n}\n",
      },
    ]);
    const unit = compiled.input.declarations.find(
      (row) => row.def === "src/App.tsx#<module-scope>",
    )!;
    expect(unit.authoredSites?.map((site) => site.head)).toEqual([
      { kind: "intrinsic", tag: "b" },
      { kind: "lexical", name: "Icon" },
      { kind: "lexical", name: "item", members: ["icon"] },
    ]);
    const host = await mount(compiled.cold);
    expect(host.innerHTML.replace(/<!--[^>]*-->/gu, "")).toBe(
      "<main><b><span>.</span><span>.</span></b></main>",
    );
  }, 60_000);

  it("refuses a roster whose lexical head names another binding", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          DOT +
          "export default function App(props: { icon: typeof Dot }) {\n  return <props.icon />;\n}\n",
      },
    ]);
    const forge = (head: AuthoredElementHead) => {
      const rows = compiled.authoredSiteRoster.rows.map((row) =>
        row.kind === "element" && row.head.kind === "lexical" ? { ...row, head } : row,
      );
      const authoredSiteRoster = authoredSiteRoster_({
        revision: 1,
        head: compiled.authoredSiteRoster.head,
        rows,
      });
      return emitRevision(
        clientInputForRevision({
          routing: undefined,
          preferredModule: "src/App.tsx",
          project: compiled.project,
          projectId: "jsx-site-roster-forms",
          authoredSiteRoster,
        }),
        authority,
      );
    };
    await expect(forge({ kind: "lexical", name: "other", members: ["icon"] })).rejects.toThrow(
      /lexical head disagrees/,
    );
    await expect(forge({ kind: "lexical", name: "props" })).rejects.toThrow(
      /member path disagrees/,
    );
  }, 60_000);

  it("reads a member tag where its element is created: close, change, reopen", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          'import { createSignal, Show } from "solid-js";\n' +
          DOT +
          "function Dash() {\n  return <span>-</span>;\n}\n" +
          "function Panel(props: { open: boolean; icon: typeof Dot }) {\n" +
          "  return <i><Show when={props.open}><props.icon /></Show><u>{props.open && <props.icon />}</u></i>;\n}\n" +
          "export default function App() {\n" +
          "  const [open, setOpen] = createSignal(true);\n" +
          "  const [dash, setDash] = createSignal(false);\n" +
          "  return (\n    <main>\n" +
          '      <button id="toggle" onClick={() => setOpen(!open())} />\n' +
          '      <button id="swap" onClick={() => setDash(true)} />\n' +
          "      <Panel open={open()} icon={dash() ? Dash : Dot} />\n" +
          "    </main>\n  );\n}\n",
      },
    ]);
    const host = await mount(compiled.cold);
    const panel = () => htmlOf(host.querySelector("i")!);
    const click = (id: string) => {
      host.querySelector(`#${id}`)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      flush();
    };
    expect(panel()).toBe("<span>.</span><u><span>.</span></u>");
    click("toggle");
    expect(panel()).toBe("<u></u>");
    click("swap");
    click("toggle");
    expect(panel()).toBe("<span>-</span><u><span>-</span></u>");
  }, 60_000);

  it("renders a tag bound in a block, by a loop, by a block-scoped function, or reassigned", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          DOT +
          "function Dash() {\n  return <span>-</span>;\n}\n" +
          "function Block(props: { on: boolean }) {\n" +
          "  if (props.on) {\n    const Icon = Dot;\n    return <Icon />;\n  }\n  return <Dash />;\n}\n" +
          "function Loop() {\n  const out: unknown[] = [];\n" +
          "  for (const Icon of [Dot, Dash]) out.push(<Icon />);\n  return <i>{out}</i>;\n}\n" +
          "function Nested(props: { on: boolean }) {\n" +
          "  if (props.on) {\n    function Inner() {\n      return <em>in</em>;\n    }\n    return <Inner />;\n  }\n  return <Dash />;\n}\n" +
          "export default function App() {\n" +
          "  const pick = (dash: boolean) => {\n    let Icon = Dot;\n    if (dash) Icon = Dash;\n    return <Icon />;\n  };\n" +
          "  return <main><Block on={true} /><Loop />{pick(true)}{pick(false)}<Nested on={true} /></main>;\n}\n",
      },
    ]);
    const heads = compiled.authoredSiteRoster.rows.flatMap((row) =>
      row.kind === "element" && row.head.kind === "lexical" ? [row.head.name] : [],
    );
    expect(heads.sort()).toEqual(["Icon", "Icon", "Icon", "Inner"]);
    expect(compiled.emitted.keyedCallbacksClosed).toBe(true);
    const host = await mount(compiled.cold);
    const dot = "<span>.</span>";
    const dash = "<span>-</span>";
    expect(htmlOf(host)).toBe(`<main>${dot}<i>${dot}${dash}</i>${dash}${dot}<em>in</em></main>`);
  }, 60_000);

  it("renders a tag bound by a bare switch case and a tag in a parameter default", async () => {
    const compiled = await emit([
      {
        path: "src/App.tsx",
        source:
          DOT +
          "function Dash() {\n  return <span>-</span>;\n}\n" +
          "function Pick(props: { kind: string }) {\n  switch (props.kind) {\n" +
          '    case "a":\n      const Icon = Dot;\n      return <Icon />;\n' +
          '    case "b":\n      const Other = Dash;\n' +
          '    case "c":\n      return <b><Other /></b>;\n' +
          "    default:\n      return <Dash />;\n  }\n}\n" +
          "function Defaults() {\n" +
          "  const cell = (item: { icon: typeof Dot }, node = <q><item.icon /><item.icon /></q>) => node;\n" +
          "  return <s>{cell({ icon: Dot })}{cell({ icon: Dash })}</s>;\n}\n" +
          "export default function App() {\n" +
          '  return <main><Pick kind="a" /><Pick kind="b" /><Pick kind="z" /><Defaults /></main>;\n}\n',
      },
    ]);
    expect(compiled.emitted.keyedCallbacksClosed).toBe(true);
    const host = await mount(compiled.cold);
    const dot = "<span>.</span>";
    const dash = "<span>-</span>";
    expect(htmlOf(host)).toBe(
      `<main>${dot}<b>${dash}</b>${dash}<s><q>${dot}${dot}</q><q>${dash}${dash}</q></s></main>`,
    );
  }, 60_000);

  it("a patch reaches a lexical head: its component, and the declaration that holds the site", async () => {
    const source = (dot: string, row: string) =>
      `function Dot() {\n  return <span>${dot}</span>;\n}\n` +
      `function Row(props: { icon: typeof Dot }) {\n  return <${row}><props.icon /></${row}>;\n}\n` +
      "export default function App() {\n  return <main><Row icon={Dot} /></main>;\n}\n";
    const first = await emit([{ path: "src/App.tsx", source: source(".", "i") }]);
    const { host, store } = await boot(first.cold);
    expect(htmlOf(host)).toBe("<main><i><span>.</span></i></main>");
    // The component the lexical head currently holds.
    const second = await emit([{ path: "src/App.tsx", source: source("!", "i") }]);
    expect(await patch(store, first, second)).toEqual(["src/App.tsx#Dot"]);
    expect(htmlOf(host)).toBe("<main><i><span>!</span></i></main>");
    // The declaration whose body holds the lexical site.
    const third = await emit([{ path: "src/App.tsx", source: source("!", "em") }]);
    expect(await patch(store, second, third)).toEqual(["src/App.tsx#Row"]);
    expect(htmlOf(host)).toBe("<main><em><span>!</span></em></main>");
  }, 60_000);
});
