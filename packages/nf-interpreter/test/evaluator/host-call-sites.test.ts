import type { NormNode } from "@karst/nf-core";
import { describe, expect, it, vi } from "vitest";
import { Scope } from "../../src/evaluator/env";
import type { RelaxedInstanceHostCallSite } from "../../src/evaluator/instance-runtime";
import { eagerJsx, relaxedHarness } from "./relaxed-harness";

describe("platform host call lifecycle interception", () => {
  it("retains raw import identity and reports actual lexical call sites while substituting only exact native targets", async () => {
    const native = (value: unknown) => value;
    const other = (value: unknown) => value;
    const calls: Array<{ callable: Function; site: RelaxedInstanceHostCallSite }> = [];
    const app = await relaxedHarness(
      'import { native, other } from "native"; export function identity() { return native; } export function run() { const a = native(1); const b = other(2); return a + b; }',
      { native, other },
      {
        invokeHost: (callable, _args, invoke, site) => {
          calls.push({ callable, site });
          return callable === native ? 10 : invoke();
        },
      },
    );
    expect(app.invoke("identity")).toBe(native);
    expect(app.invoke("run")).toBe(12);
    expect(calls.map(({ callable }) => callable)).toEqual([native, other]);
    expect(
      calls.map(({ site }) => ({
        binding: site.binding,
        modulePath: site.modulePath,
        kind: site.callNode?.kind,
      })),
    ).toEqual([
      { binding: "a", modulePath: "app.tsx", kind: "Call" },
      { binding: "b", modulePath: "app.tsx", kind: "Call" },
    ]);
    expect(calls[0]!.site.callNode?.id).not.toBe(calls[1]!.site.callNode?.id);
    app.instance.dispose();
    expect(() => app.invoke("run")).toThrow(/retired/);
    expect(calls).toHaveLength(2);
  });

  it("reports a native data declaration's host call with its declaring module and refuses KST_INTERPRETER_EVALUATION_INVALID without one", async () => {
    const query = (fn: unknown, key: string) => ({ fn, key });
    const load = () => 1;
    const source =
      'import { query } from "@solidjs/router"; import { load } from "pkg"; export const rows = query(load, "k");';
    const declarations: unknown[] = [];
    const app = await relaxedHarness(
      source,
      { query, load },
      {
        invokeHost: (_callable, _args, invoke, site) => {
          declarations.push(site.nativeDeclaration);
          return invoke();
        },
      },
    );
    expect(declarations).toEqual([
      {
        modulePath: "app.tsx",
        nodeId: expect.stringMatching(/^b3:/u),
        kind: "RouterClientQueryDecl",
      },
    ]);
    app.instance.dispose();
    // The evaluator always evaluates a declaration in its module's scope; a call scope outside every
    // module must refuse rather than report a declaration no module owns.
    const outside = vi.spyOn(Scope.prototype, "isWithin").mockReturnValue(false);
    try {
      await expect(
        relaxedHarness(
          source,
          { query, load },
          { invokeHost: (_callable, _args, invoke) => invoke() },
        ),
      ).rejects.toMatchObject({
        code: "KST_INTERPRETER_EVALUATION_INVALID",
        message: expect.stringMatching(
          /native data declaration's host call has no declaring module/u,
        ),
      });
    } finally {
      outside.mockRestore();
    }
  });

  it("reports the module declaration that lexically contains a host call, not the caller that reached it", async () => {
    const native = (value: unknown) => value;
    const owners: unknown[] = [];
    const app = await relaxedHarness(
      'import { native } from "native"; const loose = [() => native(0)]; function helper() { return native(0); } export function run() { const inner = () => native(0); return native(0) + helper() + inner() + loose[0]!(); }',
      { native },
      {
        invokeHost: (_callable, _args, invoke, site) => {
          owners.push(site.owner);
          return invoke();
        },
      },
    );
    expect(app.invoke("run")).toBe(0);
    // Order: run's own call, helper's, the arrow defined in run, then a module-scope arrow no declaration owns.
    expect(owners).toEqual([
      { modulePath: "app.tsx", localName: "run" },
      { modulePath: "app.tsx", localName: "helper" },
      { modulePath: "app.tsx", localName: "run" },
      null,
    ]);
    app.instance.dispose();
  });

  it("reports the lexical owner of a call whose arguments contain an await, before and after it suspends", async () => {
    const native = (value: unknown) => value;
    const owners: unknown[] = [];
    const app = await relaxedHarness(
      'import { native, later } from "native"; async function h(flag: boolean) { return native(flag ? 0 : await later); } export function run(flag: boolean) { return h(flag); }',
      { native, later: Promise.resolve(1) },
      {
        invokeHost: (callable, _args, invoke, site) => {
          if (callable === native) owners.push(site.owner);
          return invoke();
        },
      },
    );
    expect(await (app.invoke("run", true) as Promise<unknown>)).toBe(0);
    expect(await (app.invoke("run", false) as Promise<unknown>)).toBe(1);
    expect(owners).toEqual([
      { modulePath: "app.tsx", localName: "h" },
      { modulePath: "app.tsx", localName: "h" },
    ]);
    app.instance.dispose();
  });

  it("reports the decoded call node with runtime tracking on, where evaluation runs an occurrence copy", async () => {
    const wrap = (render: () => unknown) => render();
    const sites: Array<NormNode | null> = [];
    // The call's argument holds JSX, so the occurrence view copies the call node itself.
    const app = await relaxedHarness(
      'import { wrap } from "native"; export function View() { return <ul>{wrap(() => <li>a</li>)}{wrap(() => <li>a</li>)}</ul>; }',
      { wrap },
      {
        jsx: eagerJsx().host,
        wire: true,
        occurrences: true,
        invokeHost: (callable, _args, invoke, site) => {
          if (callable === wrap) sites.push(site.callNode);
          return invoke();
        },
      },
    );
    app.invoke("View");
    const decoded = new Set<NormNode>();
    const walk = (node: NormNode): void => {
      decoded.add(node);
      node.children.forEach(walk);
    };
    walk(app.view.project.files[0]!.module);
    expect(sites).toHaveLength(2);
    expect(sites[0]?.kind).toBe("Call");
    // Both equal calls are the one decoded node, as with tracking off.
    expect(sites[1]).toBe(sites[0]);
    expect(decoded.has(sites[0]!)).toBe(true);
    app.instance.dispose();
  });

  it("tells equal component calls apart by read site, which is null outside a component", async () => {
    const tasks = (key: string) => key;
    const reads: Array<{ node: NormNode | null; path: readonly number[] | undefined }> = [];
    const app = await relaxedHarness(
      'import { tasks } from "native"; export function helper() { return tasks("k"); } ' +
        'export function View() { tasks("k"); tasks("k"); tasks?.("k"); helper(); return <p>a</p>; }',
      { tasks },
      {
        jsx: eagerJsx().host,
        wire: true,
        occurrences: true,
        invokeHost: (callable, _args, invoke, site) => {
          if (callable === tasks) reads.push({ node: site.callNode, path: site.readSite?.path });
          return invoke();
        },
      },
    );
    app.invoke("View");
    const root = app.view.project.files[0]!.module;
    const at = (path: readonly number[]) =>
      path.reduce((node, index) => node.children[index]!, root);
    expect(reads).toHaveLength(4);
    const [first, second, optional, helper] = reads;
    // One decoded node, two positions: each names its own call in the module root.
    expect(second!.node).toBe(first!.node);
    expect(second!.path).not.toEqual(first!.path);
    for (const read of [first!, second!]) expect(at(read.path!)).toBe(read.node);
    // An optional call is its chain's last segment, as the census `occurrencePath` names it.
    expect(at(optional!.path!).kind).toBe("ChainCall");
    expect(at(optional!.path!.slice(0, -1)).kind).toBe("OptionalChain");
    expect(optional!.path!.at(-1)).toBe(at(optional!.path!.slice(0, -1)).children.length - 1);
    expect(helper!.path).toBeUndefined();
    app.instance.dispose();
  });
});
