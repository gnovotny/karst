// @vitest-environment jsdom
import { createRequire } from "node:module";
import { transformSync, types as t, type NodePath, type PluginItem } from "@babel/core";
import { afterEach, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import {
  createComponent,
  createSignal,
  flush,
  onCleanup,
  resetErrorHalt,
  type Component,
} from "solid-js";
import { render } from "@solidjs/web";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  asReleaseImageId,
  certifiedSourceTargetV1,
  runtimeSignalPlanV1,
  type SlotId,
} from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import { JSX_BACKEND_OPTIONS } from "../src/compile/contracts";
import { transformDeclaration } from "../src/compile/identity-transform";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import { beginPatch } from "../../client-runtime/src/image/patch-transaction";
import { beginNativeListAttempt } from "../../client-runtime/src/image/native-list";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";

const APP: SlotId = "app/main.tsx#App";
const plugin = createRequire(import.meta.url)("@solidjs/babel-plugin") as PluginItem;
const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  resetErrorHalt();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
});

// Actual source roster, identity transform and installed JSX compiler. Only ESM
// import delivery is test-local; execution uses the production renderer wrappers.
async function compile(
  body: string,
  name = "App",
  dependencies: readonly { path: string; source: string; def: SlotId }[] = [],
) {
  const path = name === "Row" ? "app/row.tsx" : "app/main.tsx";
  const def: SlotId = `${path}#${name}`;
  const source = `import { Dynamic } from "@solidjs/web";
import { For, Show, createMemo } from "solid-js";
${dependencies.length === 0 ? "" : 'import { Row } from "./row";'}
export function ${name}(props: { Panel: (props: { label: string }) => any; items: () => string[]; label: () => string }) { ${body} }`;
  const derived = await deriveProject([{ path, source }, ...dependencies], {
    routing: undefined,
    authorImportableMembership: new Map([["@solidjs/web", new Set(["Dynamic"])]]),
    solidCatalogMembership: { packageSpecifier: "@solidjs/web", componentNames: ["Dynamic"] },
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(derived, {
    sessionId: "child-call-identity",
    walEpoch: "test",
    seq: 0,
    projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
  });
  const rows = roster.rows
    .filter((row) => row.kind === "element")
    .filter(
      (row) =>
        row.ref.container.kind === "declaration" &&
        row.ref.container.declaration.modulePath === path,
    );
  const starts = new Map(
    rows.map((row) => {
      const prefix = source.slice(0, row.span.start).split("\n");
      const line = prefix.length;
      const column = prefix.at(-1)!.length + 1;
      return [`${line}:${column}`, { id: row.contentId, startLine: line, startColumn: column }];
    }),
  );
  const tagged = transformDeclaration({
    def,
    source,
    slotIds: new Set([def, ...dependencies.map((dependency) => dependency.def)]),
    nfIdOf: (line, column) => starts.get(`${line}:${column}`),
    authoredSites: rows.map((row) => ({ ref: row.ref, contentId: row.contentId, head: row.head })),
  });
  const compiled = transformSync(tagged.code, {
    babelrc: false,
    configFile: false,
    plugins: [[plugin, JSX_BACKEND_OPTIONS]],
  })!.code!;
  vi.stubGlobal("__childIdentityImports", { "solid-js": solid, "@solidjs/web": backend });
  const delivered = transformSync(compiled, {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            // Project component imports became _$ref calls, as in revision merge.
            if (path.node.source.value.startsWith(".")) {
              path.remove();
              return;
            }
            path.replaceWith(
              t.variableDeclaration(
                "const",
                path.node.specifiers.map((spec) => {
                  if (!t.isImportSpecifier(spec)) throw new Error("expected named import");
                  const imported = t.isIdentifier(spec.imported)
                    ? spec.imported.name
                    : spec.imported.value;
                  return t.variableDeclarator(
                    spec.local,
                    t.memberExpression(
                      t.memberExpression(
                        t.memberExpression(
                          t.identifier("globalThis"),
                          t.identifier("__childIdentityImports"),
                        ),
                        t.stringLiteral(path.node.source.value),
                        true,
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
  const module = (await import(`data:text/javascript,${encodeURIComponent(delivered)}`)) as {
    default: (client: ClientExecutionContext) => void;
  };
  return { ...tagged, path, source, def, install: module.default };
}

function mount(compiled: Awaited<ReturnType<typeof compile>>, props: object) {
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("app/main.tsx");
  compiled.install(store);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const dispose = render(() => createComponent(store._$ref(APP) as Component, props), host);
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { store, host };
}

async function patch(store: ClientExecutionContext, compiled: Awaited<ReturnType<typeof compile>>) {
  const tx = beginPatch({ write: [APP], add: [], remove: [] }, { store, report: () => undefined });
  compiled.install({ ...store, _$define: (id, body) => tx.land(id, body) });
  expect(await tx.settled).toEqual({ landed: [APP], failed: [] });
  flush();
}

function retainNativeLists(
  store: ClientExecutionContext,
  after: Awaited<ReturnType<typeof compile>>,
  anchored = true,
) {
  // The installer supplies correspondence. This local plan authorizes exactly
  // the emitted For site AND its application root, as in signal-continuity-install.test.tsx.
  // Signal-plan moves alone cannot authorize reuse in a rooted application.
  const hex = "1".repeat(CANONICAL_DIGEST_HEX_LENGTH);
  const links = after.signalFacts.links.map((link) => ({
    ...link,
    placement: { kind: "body" as const },
  }));
  return beginNativeListAttempt(
    store._$origin,
    runtimeSignalPlanV1({
      revision: 1,
      sourceTarget: certifiedSourceTargetV1({
        revision: 1,
        head: {
          sessionId: "child-call-identity",
          walEpoch: "test",
          seq: 1,
          projectId: `npr2_b3:${hex}`,
        },
        acceptedRevisionId: `apr2_b3:${hex}`,
        acceptedTransitionId: `apt3_b3:${hex}`,
        rosterId: `b3:${hex}`,
        correspondenceId: `pci1_b3:${hex}`,
      }),
      imageId: asReleaseImageId(`b3:${hex}`),
      predecessorImageId: asReleaseImageId(`b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`),
      origins: [],
      links,
      untagged: [],
      moves: links
        .filter((link) => link.kind === "for")
        .map((link) => ({
          from: [{ kind: "for" as const, site: link.site }],
          to: [{ kind: "for" as const, site: link.site }],
        })),
    }),
    anchored ? { renames: [], anchors: new Set([APP]) } : undefined,
  );
}

const panel = "<Dynamic component={props.Panel} label={label} />";
const mapBody = (items: string) => `return <main>{${items}.map(label => ${panel})}</main>;`;

it.each(["reactive", "patch"])(
  "does not transfer a's input to b when one map call grows (%s)",
  async (mode) => {
    const before = await compile(mapBody("props.items()"));
    const after = await compile(mapBody('["b", "a"]'));
    const disposed: string[] = [];
    const Panel = (props: { label: string }) => {
      const label = props.label;
      onCleanup(() => disposed.push(label));
      return (
        <section data-label={props.label}>
          <input />
        </section>
      );
    };
    const [items, setItems] = createSignal(["a"]);
    const { store, host } = mount(before, { Panel, items });
    const original = host.querySelector("input")!;
    original.value = "a state";
    if (mode === "reactive") {
      setItems(["b", "a"]);
      flush();
    } else await patch(store, after);
    expect([...host.querySelectorAll("section")].map((node) => node.dataset.label)).toEqual([
      "b",
      "a",
    ]);
    expect(host.querySelector<HTMLInputElement>('[data-label="b"] input')!.value).toBe("");
    // Unkeyed map has stock Solid remount lifetime; For is the continuity form.
    expect(original.isConnected).toBe(false);
    expect(disposed).toEqual(["a"]);
  },
);

it.each(["reactive", "patch"])(
  "never transfers a's input to b with native For row identity (%s)",
  async (mode) => {
    const compiled = await compile(
      `return <main><For each={props.items()}>{label => ${panel}}</For></main>;`,
    );
    const [items, setItems] = createSignal(["a"]);
    const Panel = (props: { label: string }) => (
      <section data-label={props.label}>
        <input />
      </section>
    );
    const { store, host } = mount(compiled, { Panel, items });
    const original = host.querySelector("input")!;
    original.value = "a state";
    if (mode === "reactive") {
      setItems(["b", "a"]);
      flush();
    } else {
      const after = await compile(
        `return <main><For each={["b", "a"]}>{label => ${panel}}</For></main>;`,
      );
      const end = retainNativeLists(store, after);
      try {
        await patch(store, after);
      } finally {
        end();
      }
    }
    expect(host.querySelector<HTMLInputElement>('[data-label="b"] input')!.value).toBe("");
    expect(host.querySelector('[data-label="a"] input')).toBe(original);
    expect(original.value).toBe("a state");
  },
);

it("keeps each For child's state through successive mapper replacements and retires removed rows", async () => {
  const body = (items: string, revision: number) => `return <main><For each={${items}}>{label =>
    <Dynamic component={props.Panel} label={label} revision={${revision}} />}</For></main>;`;
  const mounted: string[] = [];
  const disposed: string[] = [];
  const Panel = (props: { label: string; revision: number }) => {
    const label = props.label;
    mounted.push(label);
    onCleanup(() => disposed.push(label));
    return (
      <section data-label={props.label} data-revision={props.revision}>
        <input />
      </section>
    );
  };
  const [items, setItems] = createSignal(["a"]);
  const { store, host } = mount(await compile(body("props.items()", 0)), { Panel, items });
  const input = (label: string) =>
    host.querySelector<HTMLInputElement>(`[data-label="${label}"] input`)!;
  const a = input("a");
  a.value = "A";
  // This row is created outside a declaration body run, then survives a patch too.
  setItems(["a", "b"]);
  flush();
  const b = input("b");
  b.value = "B";
  const replace = async (labels: string[], revision: number) => {
    const after = await compile(body(JSON.stringify(labels), revision));
    const end = retainNativeLists(store, after);
    try {
      await patch(store, after);
    } finally {
      end();
    }
    expect([...host.querySelectorAll("section")].map((node) => node.dataset.label)).toEqual(labels);
    expect([...host.querySelectorAll("section")].map((node) => node.dataset.revision)).toEqual(
      labels.map(() => String(revision)),
    );
  };
  await replace(["b", "c", "a"], 1);
  expect(input("a")).toBe(a);
  expect(input("b")).toBe(b);
  expect([a.value, b.value, input("c").value]).toEqual(["A", "B", ""]);
  const c = input("c");
  c.value = "C";
  expect(disposed).toEqual([]);
  await replace(["c", "b"], 2);
  expect(a.isConnected).toBe(false);
  expect(disposed).toEqual(["a"]);
  await replace(["a", "b", "c"], 3);
  expect(input("a")).not.toBe(a);
  expect(input("a").value).toBe("");
  expect(input("b")).toBe(b);
  expect(input("c")).toBe(c);
  expect([b.value, c.value]).toEqual(["B", "C"]);
  expect(mounted).toEqual(["a", "b", "c", "a"]);
  expect(disposed).toEqual(["a"]);
});

it("does not retain a For list when correspondence omits its application root", async () => {
  const body = (items: string) =>
    `return <main><For each={${items}}>{label => ${panel}}</For></main>;`;
  const Panel = (props: { label: string }) => (
    <section data-label={props.label}>
      <input />
    </section>
  );
  const { store, host } = mount(await compile(body('["a"]')), { Panel });
  const original = host.querySelector("input")!;
  original.value = "A";
  const after = await compile(body('["b", "a"]'));
  const end = retainNativeLists(store, after, false);
  try {
    await patch(store, after);
  } finally {
    end();
  }
  expect(original.isConnected).toBe(false);
  expect([...host.querySelectorAll("input")].map((node) => node.value)).toEqual(["", ""]);
});

it("retains a compiled row's hosts through a corresponding For mapper replacement", async () => {
  const row = await compile(
    "return <section data-label={props.label()}><input /></section>;",
    "Row",
  );
  const body = (items: string) =>
    `return <main><For each={${items}}>{label => <Row label={() => label} />}</For></main>;`;
  const before = await compile(body('["a"]'), "App", [row]);
  const after = await compile(body('["b", "a"]'), "App", [row]);
  const { store, host } = mount(
    {
      ...before,
      install(client) {
        row.install(client);
        before.install(client);
      },
    },
    {},
  );
  const original = host.querySelector("input")!;
  original.value = "A";
  const end = retainNativeLists(store, after);
  try {
    await patch(store, after);
  } finally {
    end();
  }
  expect(host.querySelector('[data-label="a"] input')).toBe(original);
  expect(original.value).toBe("A");
  expect(host.querySelector<HTMLInputElement>('[data-label="b"] input')!.value).toBe("");
});

it.each([
  `return <main><Dynamic component={props.Panel} label={props.label()} /></main>;`,
  `return <main>{(() => <Dynamic component={props.Panel} label={props.label()} />)()}</main>;`,
  `const child = createMemo(() => <Dynamic component={props.Panel} label={props.label()} />); return <main>{child()}</main>;`,
])("retains a proven single child through a reactive rerun and patch: %s", async (body) => {
  const compiled = await compile(body);
  const Panel = (props: { label: string }) => (
    <section data-label={props.label}>
      <input />
    </section>
  );
  const [label, setLabel] = createSignal("a");
  const { store, host } = mount(compiled, { Panel, label });
  const original = host.querySelector("input")!;
  original.value = "kept";
  setLabel("updated");
  flush();
  expect(host.querySelector("input")).toBe(original);
  await patch(store, compiled);
  expect(host.querySelector("input")).toBe(original);
  expect(original.value).toBe("kept");
});

it("does not reclaim a direct predecessor when its successor is an unkeyed map", async () => {
  const before = await compile(
    'return <main><Dynamic component={props.Panel} label="a" /></main>;',
  );
  const after = await compile(mapBody('["b", "a"]'));
  const Panel = (props: { label: string }) => (
    <section data-label={props.label}>
      <input />
    </section>
  );
  const { store, host } = mount(before, { Panel });
  const original = host.querySelector("input")!;
  original.value = "a state";
  await patch(store, after);
  expect([...host.querySelectorAll("section")].map((node) => node.dataset.label)).toEqual([
    "b",
    "a",
  ]);
  expect([...host.querySelectorAll("input")].map((node) => node.value)).toEqual(["", ""]);
  expect(original.isConnected).toBe(false);
});

it.each([
  `const draw = (label: string) => ${panel}; return <main>{props.items().map(draw)}</main>;`,
  `return <main>{props.items().map(label => (() => ${panel})())}</main>;`,
  `return <main>{props.items().map(label => <For each={[label]}>{label => ${panel}}</For>)}</main>;`,
  `const children = []; for (const label of props.items()) { children.push(${panel}); } return <main>{children}</main>;`,
  `const children = []; for (let i = 0; i < props.items().length; i++) { const label = props.items()[i]; children.push(${panel}); } return <main>{children}</main>;`,
])("does not certify an unkeyed invocation: %s", async (body) => {
  const compiled = await compile(body);
  expect(compiled.code).toMatch(/_\$at\(Dynamic, [^,]+, "site", false\)/);
  const Panel = (props: { label: string }) => (
    <section data-label={props.label}>
      <input />
    </section>
  );
  const { store, host } = mount(compiled, { Panel, items: () => ["a"] });
  const original = host.querySelector("input")!;
  original.value = "a state";
  await patch(store, await compile(body.replaceAll("props.items()", '["b", "a"]')));
  expect([...host.querySelectorAll("section")].map((node) => node.dataset.label)).toEqual([
    "b",
    "a",
  ]);
  expect([...host.querySelectorAll("input")].map((node) => node.value)).toEqual(["", ""]);
  expect(original.isConnected).toBe(false);
});

it("keeps a compiled row's hosts on the unkeyed map's stock lifetime", async () => {
  const row = await compile(
    "return <section data-label={props.label()}><input /></section>;",
    "Row",
  );
  const body = "return <main>{props.items().map(label => <Row label={() => label} />)}</main>;";
  const before = await compile(body, "App", [row]);
  const after = await compile(body.replace("props.items()", '["b", "a"]'), "App", [row]);
  const { store, host } = mount(
    {
      ...before,
      install(client) {
        row.install(client);
        before.install(client);
      },
    },
    { items: () => ["a"] },
  );
  const original = host.querySelector("input")!;
  original.value = "a state";
  await patch(store, after);
  expect([...host.querySelectorAll("section")].map((node) => node.dataset.label)).toEqual([
    "b",
    "a",
  ]);
  expect(host.querySelector<HTMLInputElement>('[data-label="b"] input')!.value).toBe("");
  expect(original.isConnected).toBe(false);
  expect(host.querySelector<HTMLInputElement>('[data-label="a"] input')!.value).toBe("");
});
