// @vitest-environment jsdom
//
// The dormant attachment runtime and the emitted hooks
// it serves, with nothing attached. Modules come from the production compiler (`emitRevision`
// with `attachmentHooks` on and off); only ESM import delivery is test-local, and execution uses
// the production renderer wrappers and client store.
import { readFileSync } from "node:fs";
import { transformSync, types as t, type NodePath } from "@babel/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as solid from "solid-js";
import {
  createComponent,
  createRoot,
  createSignal,
  flush,
  getOwner,
  type Component,
  type Owner,
} from "solid-js";
import { sharedConfig } from "solid-js/internal";
import { render } from "@solidjs/web";
import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import { clientModuleUrl, type SlotId } from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import {
  installClientExecution,
  type ClientExecutionContext,
} from "../../client-runtime/src/image/install";
import {
  createAttachmentPort,
  liveAttachmentInstances,
  onAttachmentElementRetained,
  onAttachmentInstancesSettled,
  type AttachmentInstanceV1,
  type RetainedAttachmentElementV1,
} from "../../client-runtime/src/image/attachment-port";
import {
  beginDocumentHydration,
  endDocumentHydration,
} from "../../client-runtime/src/image/document-hydration";
import { setSiteModuleUrl } from "../../client-runtime/src/image/sites";
import * as backend from "../../client-runtime/src/image/web-backend";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  setSiteModuleUrl(undefined);
  vi.unstubAllGlobals();
});

// Compilation reads only the library's URL; the module evaluates against the in-process runtime.
const libraryBytes = new TextEncoder().encode("export {};\n");
const LIBRARY = Object.freeze({
  bytes: libraryBytes,
  hash: hashCanonicalId("b3:", libraryBytes),
  url: clientModuleUrl(hashCanonicalId("b3:", libraryBytes)),
  map: new Uint8Array(),
});

type Install = (client: ClientExecutionContext) => void;

async function compile(
  source: string,
  attachmentHooks: boolean,
): Promise<{ code: string; install: Install }> {
  const project = await normalizeProjectModules([{ path: "app/main.tsx", source }], {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(
    project,
    Object.freeze({
      sessionId: "attachment-runtime",
      walEpoch: "t03",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    }),
  );
  const out = await emitRevision(
    clientInputForRevision({
      routing: undefined,
      project,
      attachmentHooks,
      projectId: "attachment-runtime",
      authoredSiteRoster: roster,
    }),
    Object.assign(
      async () => {
        throw new Error("fixture has no ecosystem import");
      },
      { library: LIBRARY },
    ),
  );
  const code = new TextDecoder().decode(out.cold.bytes);
  vi.stubGlobal("__attachmentImports", { ...solid, ...backend });
  const delivered = transformSync(code, {
    babelrc: false,
    configFile: false,
    plugins: [
      () => ({
        visitor: {
          ImportDeclaration(path: NodePath<t.ImportDeclaration>) {
            expect(path.node.source.value).toBe(LIBRARY.url);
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
                        t.identifier("globalThis"),
                        t.identifier("__attachmentImports"),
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
    default: Install;
  };
  return { code, install: module.default };
}

function mount(install: Install, slot: SlotId, props: object) {
  const store = installClientExecution();
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("app/main.tsx");
  install(store);
  const host = document.body.appendChild(document.createElement("div"));
  let root!: Owner;
  // A render id gives every owner the id hydration keys derive from.
  const dispose = render(
    () => {
      root = getOwner()!;
      return createComponent(store._$ref(slot) as Component, props);
    },
    host,
    undefined,
    { renderId: "t" },
  );
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { store, host, root };
}

/** Every owner id under `root`, in tree order: what hydration keys are made of. */
function ownerIds(root: Owner): string[] {
  type Node = { id?: string | null; _firstChild: Node | null; _nextSibling: Node | null };
  const ids: string[] = [];
  const visit = (node: Node | null, depth: number) => {
    for (let child = node?._firstChild ?? null; child !== null; child = child._nextSibling) {
      ids.push(`${depth}:${child.id ?? "-"}`);
      visit(child, depth + 1);
    }
  };
  visit(root as unknown as Node, 0);
  return ids;
}

const NATIVE = `import { createSignal, For } from "solid-js";
export default function Rows(props: { rows: string[] }) {
  const [picked, setPicked] = createSignal("none");
  const pick = (row: string) => setPicked(row);
  return <section><p onMouseEnter={() => setPicked("hover")}>{picked()}</p><ul><For each={props.rows}>{(row) => <li><button onClick={() => pick(row)}>{row}</button><i>{row}</i></li>}</For></ul></section>;
}
`;

describe("dormant hooks with nothing attached", () => {
  it("render the same DOM and owner ids, and dispatch events exactly as the native module", async () => {
    const [native, hooked] = await Promise.all([compile(NATIVE, false), compile(NATIVE, true)]);
    expect(native.code).not.toContain("_$attach");
    expect(hooked.code).toContain('_$attach("app/main.tsx#Rows", 1, () => ({');
    expect(hooked.code).toMatch(
      /\.addEventListener\("mouseenter", _attach0\$\w+\.h\(0, \(\) => setPicked\("hover"\)\)\)/,
    );
    const a = mount(native.install, "app/main.tsx#Rows", { rows: ["a", "b"] });
    const b = mount(hooked.install, "app/main.tsx#Rows", { rows: ["a", "b"] });
    expect(b.host.innerHTML).toBe(a.host.innerHTML);
    const ids = ownerIds(a.root);
    expect(ids.length).toBeGreaterThan(3);
    expect(ids.every((id) => !id.endsWith(":-"))).toBe(true);
    expect(ownerIds(b.root)).toEqual(ids);

    for (const { host } of [a, b]) {
      host.querySelectorAll("button")[1]!.click();
    }
    flush();
    expect(b.host.querySelector("p")!.textContent).toBe("b");
    expect(b.host.innerHTML).toBe(a.host.innerHTML);
    for (const { host } of [a, b])
      host.querySelector("p")!.dispatchEvent(new MouseEvent("mouseenter"));
    flush();
    expect(b.host.querySelector("p")!.textContent).toBe("hover");
    expect(b.host.innerHTML).toBe(a.host.innerHTML);

    // One registration per rendered host; nothing for the native module.
    expect(liveAttachmentInstances(a.store).size).toBe(0);
    const instances = [...liveAttachmentInstances(b.store)];
    expect(instances.map((instance) => [instance.slot, instance.host, instance.settled])).toEqual([
      ["app/main.tsx#Rows", 0, true],
      ["app/main.tsx#Rows", 1, true],
      ["app/main.tsx#Rows", 1, true],
    ]);
    expect(instances.every((instance) => instance.o === null)).toBe(true);
    // Retained elements are the rendered nodes of supported positions; a row's root `<li>` is a
    // value position, which the compiler does not emit.
    const [, first] = instances;
    expect([...first!.r!].map((element) => [element.slot, element.node, element.owner])).toEqual([
      [0, b.host.querySelector("button"), first!.owner],
      [1, b.host.querySelector("i"), first!.owner],
    ]);
  }, 60_000);

  it("release a row's registration with its native owner", async () => {
    const hooked = await compile(NATIVE, true);
    const [rows, setRows] = createSignal(["a", "b"]);
    const { store, host } = mount(hooked.install, "app/main.tsx#Rows", {
      get rows() {
        return rows();
      },
    });
    const rowInstances = () =>
      [...liveAttachmentInstances(store)].filter((instance) => instance.host === 1);
    const [, second] = rowInstances();
    expect([...second!.r!][0]!.node).toBe(host.querySelectorAll("button")[1]);
    setRows(["a"]);
    flush();
    expect(rowInstances()).toHaveLength(1);
    expect(liveAttachmentInstances(store).has(second!)).toBe(false);
  }, 60_000);
});

it("the dormant runtime loads no interpreter: the port imports Solid and runtime-core modules only", () => {
  // Continuity pairs hosts across a reveal by native position, so the port reads the chain, its reveal
  // translation and the migration domain: modules the client runtime's install already loads.
  const source = readFileSync(
    `${import.meta.dirname}/../../client-runtime/src/image/attachment-port.ts`,
    "utf8",
  );
  const imports = [...source.matchAll(/^import [^;]*? from "([^"]+)";$/gms)].map(
    (match) => match[1],
  );
  expect(imports.filter((specifier) => /interp|client-runtime|nf/.test(specifier!))).toEqual([]);
});

describe("hook dispatchers", () => {
  function instance(): AttachmentInstanceV1 {
    const port = createAttachmentPort();
    let made!: AttachmentInstanceV1;
    createRoot((dispose) => {
      cleanups.push(dispose);
      made = port("app/main.tsx#App" as SlotId, 0, () => ({}));
    });
    return made;
  }

  it("call the base handler with the same receiver and arguments, returning and throwing what it does", () => {
    const calls: unknown[][] = [];
    const failure = new Error("base failed");
    function base(this: unknown, ...args: unknown[]) {
      calls.push([this, ...args]);
      if (args[0] === "throw") throw failure;
      return args[0];
    }
    const dispatch = instance().h(0, base) as (this: unknown, ...args: unknown[]) => unknown;
    const receiver = {};
    const event = new Event("click");
    expect(dispatch.call(receiver, event, 2)).toBe(event);
    expect(() => dispatch.call(receiver, "throw")).toThrow(failure);
    expect(calls).toEqual([
      [receiver, event, 2],
      [receiver, "throw"],
    ]);
  });

  it("leave a non-function operand exactly as the native lowering received it, recording no dispatcher", () => {
    const listener = {
      handleEvent() {
        return undefined;
      },
    };
    const tuple = [() => undefined, 3];
    const hooks = instance();
    expect(hooks.dispatches(0)).toBeUndefined();
    expect(hooks.h(0, listener)).toBe(listener);
    expect(hooks.h(1, undefined)).toBeUndefined();
    expect(hooks.h(2, tuple)).toBe(tuple);
    expect(typeof hooks.h(3, () => "base")).toBe("function");
    // A replacement in slots 0-2 could never run; activation refuses them by this record.
    expect([0, 1, 2, 3, 4].map((slot) => hooks.dispatches(slot))).toEqual([
      false,
      false,
      false,
      true,
      undefined,
    ]);
  });

  it("call an occupying replacement instead of the base handler", () => {
    const hooks = instance();
    const dispatch = hooks.h(1, () => "base") as () => unknown;
    hooks.o = [];
    expect(dispatch()).toBe("base");
    hooks.o[1] = function (this: unknown) {
      return ["replacement", this];
    };
    expect(dispatch.call("receiver")).toEqual(["replacement", "receiver"]);
  });
});

const OWNED = `import { Show } from "solid-js";
export function Wrap(props: { children?: any }) { return <div>{props.children}{props.children}</div>; }
export default function App(props: { on: () => boolean }) {
  return <main><Show when={props.on()}><p><b>shown</b><i>tail</i></p></Show><Wrap><p><s>s</s><u>u</u></p></Wrap></main>;
}
`;

describe("element retention", () => {
  it("retains each live element with its creating owner, releases it with that owner and announces re-retained ones", async () => {
    const hooked = await compile(OWNED, true);
    const [on, setOn] = createSignal(true);
    const { store, host } = mount(hooked.install, "app/main.tsx#App", { on });
    const announced: [AttachmentInstanceV1, RetainedAttachmentElementV1][] = [];
    onAttachmentElementRetained(store, (instance, element) => announced.push([instance, element]));
    const [app] = [...liveAttachmentInstances(store)];
    expect(app!.slot).toBe("app/main.tsx#App");
    const tags = () =>
      [...app!.r!].map((element) => (element.node as Element).tagName.toLowerCase());
    // `props.children` was read twice, so both live copies of `<s>`/`<u>` are retained.
    expect(tags().sort()).toEqual(["b", "i", "s", "s", "u", "u"]);
    const entries = (tag: string) =>
      [...app!.r!].filter((element) => (element.node as Element).tagName.toLowerCase() === tag);
    expect(entries("s").map((element) => element.node)).toEqual([...host.querySelectorAll("s")]);
    expect(new Set(entries("s").map((element) => element.owner)).size).toBe(2);
    const [shown] = entries("b");
    // Created under `Show`'s own memo, which owns each pass of its branch, not under the host's owner.
    expect(shown!.owner).not.toBe(app!.owner);
    expect(shown!.owner).not.toBeNull();

    setOn(false);
    flush();
    expect(entries("b")).toEqual([]);
    expect(entries("i")).toEqual([]);
    expect(announced).toEqual([]);

    setOn(true);
    flush();
    const [reshown] = entries("b");
    expect(reshown!.node).toBe(host.querySelector("b"));
    // A new element of a new pass: the first pass's entry went with that pass's cleanup.
    expect(reshown!.node).not.toBe(shown!.node);
    expect(reshown!.owner).not.toBe(app!.owner);
    expect(
      announced.map(([instance, element]) => [
        instance,
        (element.node as Element).tagName.toLowerCase(),
        element.owner,
      ]),
    ).toEqual([
      [app, "b", reshown!.owner],
      [app, "i", reshown!.owner],
    ]);
  }, 60_000);
});

const LEXICAL = `import { For } from "solid-js";
export default function Lex(props: { rows: string[]; probe: () => unknown }) {
  const seen = props.probe();
  let late = 1;
  const fixed = 2;
  const label = "outer";
  function show() { late = late + 1; return late; }
  return <ul><li><button onClick={show}>{seen}</button></li><For each={props.rows}>{(label) => <li><b onClick={show}>{label}</b></li>}</For></ul>;
}
`;

describe("scope accessors", () => {
  it("read and write the native bindings lazily, preserving TDZ, const, shadowing and per-row bindings", async () => {
    const hooked = await compile(LEXICAL, true);
    let store!: ClientExecutionContext;
    let tdz: unknown;
    let probes = 0;
    const probe = () => {
      probes += 1;
      // Registration ran before `let late` was initialized; reading it now is the native TDZ.
      const [root] = liveAttachmentInstances(store);
      try {
        void (root!.scope() as { late: number }).late;
      } catch (error) {
        tdz = error;
      }
      return "seen";
    };
    const mounted = mountWith(
      (created) => {
        store = created;
      },
      hooked.install,
      { rows: ["a", "b"], probe },
    );
    expect(probes).toBe(1);
    expect(tdz).toBeInstanceOf(ReferenceError);

    const [root, ...rows] = [...liveAttachmentInstances(mounted.store)];
    const scope = root!.scope() as Record<string, unknown>;
    expect(Object.keys(scope)).toEqual(["props", "seen", "late", "fixed", "label", "show"]);
    expect(scope.label).toBe("outer");
    expect(scope.fixed).toBe(2);
    expect(Object.getOwnPropertyDescriptor(scope, "fixed")!.set).toBeUndefined();
    expect(() => {
      "use strict";
      scope.fixed = 3;
    }).toThrow(TypeError);
    expect(Object.getOwnPropertyDescriptor(scope, "late")!.set).toBeTypeOf("function");

    // The setter writes the native variable the authored handler closes over.
    scope.late = 10;
    const button = mounted.host.querySelector("button") as HTMLButtonElement & {
      _$$click: (event: Event) => unknown;
    };
    expect(button._$$click.call(button, new MouseEvent("click"))).toBe(11);
    expect(scope.late).toBe(11);

    // Row hosts see their own iteration's binding, which shadows the outer `label`.
    expect(rows.map((row) => (row.scope() as { label: string }).label)).toEqual(["a", "b"]);
    expect(rows.map((row) => Object.keys(row.scope())[0])).toEqual(["label", "label"]);
    expect((rows[0]!.scope() as { late: number }).late).toBe(11);
  }, 60_000);
});

function mountWith(
  onStore: (store: ClientExecutionContext) => void,
  install: Install,
  props: object,
) {
  const store = installClientExecution();
  onStore(store);
  cleanups.push(() => store.dispose());
  setSiteModuleUrl("app/main.tsx");
  install(store);
  const host = document.body.appendChild(document.createElement("div"));
  const dispose = render(
    () => createComponent(store._$ref("app/main.tsx#Lex") as Component, props),
    host,
  );
  cleanups.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return { store, host };
}

describe("hydration completion", () => {
  it("settles registrations made during the document hydration when it ends cleanly, once", async () => {
    const port = createAttachmentPort();
    const store = { _$attach: port };
    const settled: AttachmentInstanceV1[][] = [];
    onAttachmentInstancesSettled(store, (instances) => settled.push([...instances]));
    beginDocumentHydration();
    let made: AttachmentInstanceV1[] = [];
    try {
      createRoot((dispose) => {
        cleanups.push(dispose);
        made = [port("a#A" as SlotId, 0, () => ({})), port("a#A" as SlotId, 1, () => ({}))];
      });
      expect(made.map((instance) => instance.settled)).toEqual([false, false]);
    } finally {
      endDocumentHydration(true);
    }
    await vi.waitFor(() => expect(settled).toEqual([made]));
    expect(made.map((instance) => instance.settled)).toEqual([true, true]);
  });

  it("never settles registrations of a failed document hydration", async () => {
    const port = createAttachmentPort();
    const settled: unknown[] = [];
    onAttachmentInstancesSettled({ _$attach: port }, (instances) => settled.push(instances));
    beginDocumentHydration();
    let made!: AttachmentInstanceV1;
    createRoot((dispose) => {
      cleanups.push(dispose);
      made = port("a#A" as SlotId, 0, () => ({}));
    });
    endDocumentHydration(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(made.settled).toBe(false);
    expect(settled).toEqual([]);
  });

  it("settles a later Frame claim's registrations after that claim", async () => {
    const port = createAttachmentPort();
    let made!: AttachmentInstanceV1;
    // What `@solidjs/web/frames` `claimRender` does around a Frame's render.
    sharedConfig.hydrating = true;
    try {
      createRoot(
        (dispose) => {
          cleanups.push(dispose);
          made = port("a#A" as SlotId, 0, () => ({}));
        },
        { id: "fr" },
      );
    } finally {
      sharedConfig.hydrating = false;
    }
    expect(made.settled).toBe(false);
    await vi.waitFor(() => expect(made.settled).toBe(true));
  });

  it("announces registrations created settled only while observed, after their body returned", async () => {
    const port = createAttachmentPort();
    const store = { _$attach: port };
    const settled: AttachmentInstanceV1[][] = [];
    createRoot((dispose) => {
      cleanups.push(dispose);
      port("a#A" as SlotId, 0, () => ({}));
    });
    await Promise.resolve();
    const stop = onAttachmentInstancesSettled(store, (instances) => settled.push([...instances]));
    let made: AttachmentInstanceV1[] = [];
    let gone!: AttachmentInstanceV1;
    createRoot((dispose) => {
      cleanups.push(dispose);
      made = [port("a#A" as SlotId, 0, () => ({})), port("a#A" as SlotId, 1, () => ({}))];
      expect(settled).toEqual([]);
    });
    createRoot((dispose) => {
      gone = port("a#A" as SlotId, 2, () => ({}));
      dispose();
    });
    expect(liveAttachmentInstances(store).has(gone)).toBe(false);
    await Promise.resolve();
    // Once, together, without the one disposed before the microtask.
    expect(settled).toEqual([made]);
    stop();
    createRoot((dispose) => {
      cleanups.push(dispose);
      port("a#A" as SlotId, 3, () => ({}));
    });
    await Promise.resolve();
    expect(settled).toHaveLength(1);
  });

  it("registers nothing without a native owner", () => {
    const port = createAttachmentPort();
    const made = port("a#A" as SlotId, 0, () => ({}));
    expect(made.owner).toBeNull();
    expect(liveAttachmentInstances({ _$attach: port }).size).toBe(0);
  });
});
