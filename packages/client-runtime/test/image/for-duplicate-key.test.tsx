// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createComponent,
  createMemo,
  createRoot,
  createSignal,
  flush,
  For,
  Loading,
  onCleanup,
  Reveal,
} from "solid-js";
import { render } from "@solidjs/web";
import type { SiteRecord } from "@karst/atlas";
import { currentChain, wrapAt } from "../../src/image/chain";

const site: SiteRecord = { id: "s4", nfId: "n", decl: "App", span: [1, 1, 1, 1] };
const disposers: (() => void)[] = [];
function mount(body: () => unknown) {
  const host = document.createElement("div");
  document.body.append(host);
  const dispose = render(body as never, host);
  disposers.push(() => {
    dispose();
    host.remove();
  });
  flush();
  return host;
}
afterEach(() => {
  while (disposers.length) disposers.pop()!();
});
const wrapped = () => wrapAt(For as (props: unknown) => unknown, site, "for") as typeof For;

describe("native For row occurrences", () => {
  it.each(["values", "objects", "selector"])(
    "separates duplicate %s without a key scan",
    (mode) => {
      const ForAt = wrapped();
      const object = { id: "a" };
      const rows = mode === "values" ? ["a", "a"] : [object, object];
      const chains: string[][] = [];
      const selector = vi.fn(() => "same");
      const setters: ((value: string) => void)[] = [];
      const host = mount(() =>
        createComponent(
          ForAt as never,
          {
            each: rows,
            keyed: mode === "selector" ? selector : true,
            children: () => {
              chains.push([...currentChain()]);
              const [draft, setDraft] = createSignal("");
              setters.push(setDraft);
              return <span>{draft()}</span>;
            },
          } as never,
        ),
      );
      expect(chains).toHaveLength(2);
      expect(chains[0]).not.toEqual(chains[1]);
      expect(selector).not.toHaveBeenCalled(); // Native RC9 calls no initial selector.
      setters[0]!("first");
      setters[1]!("second");
      flush();
      expect([...host.querySelectorAll("span")].map((n) => n.textContent)).toEqual([
        "first",
        "second",
      ]);
    },
  );

  it("accepts native row/key values outside the former string/number restriction", () => {
    const ForAt = wrapped();
    const host = mount(() => (
      <ForAt each={[true, null, 1n, Symbol("x")]} keyed={(value) => value}>
        {(item) => <span>{String(item())}</span>}
      </ForAt>
    ));
    expect([...host.querySelectorAll("span")].map((n) => n.textContent)).toEqual([
      "true",
      "null",
      "1",
      "Symbol(x)",
    ]);
  });

  it("matches native getter, proxy, selector, mapper and cleanup observations", () => {
    function run(Component: typeof For) {
      const trace: string[] = [];
      const [rows, setRows] = createSignal(["a", "a", "b"]);
      const mapper = new Proxy(
        (row: () => string) => {
          trace.push(`map:${row()}`);
          onCleanup(() => trace.push("cleanup"));
          return <span>{row()}</span>;
        },
        {
          get: (fn, key, receiver) => {
            trace.push(`mapper:${String(key)}`);
            return Reflect.get(fn, key, receiver);
          },
        },
      );
      const selector = (row: string) => {
        trace.push(`key:${row}`);
        return row;
      };
      const props = new Proxy(
        {
          get each() {
            return rows();
          },
          keyed: selector,
          children: mapper,
        },
        {
          get(target, key) {
            trace.push(`get:${String(key)}`);
            return Reflect.get(target, key, target);
          },
          has(target, key) {
            trace.push(`has:${String(key)}`);
            return Reflect.has(target, key);
          },
        },
      );
      const host = mount(() => createComponent(Component, props));
      trace.push("update");
      setRows(["b", "a", "c"]);
      flush();
      const text = host.textContent;
      disposers.pop()!();
      return { trace, text };
    }
    expect(run(wrapped())).toEqual(run(For));
  });

  it("retires removed occurrences and never gives their tokens to new rows", () => {
    const ForAt = wrapped();
    const chains: string[] = [],
      disposed: string[] = [];
    const [rows, setRows] = createSignal(["a", "b"]);
    mount(() => (
      <ForAt each={rows()}>
        {(item) => {
          const chain = currentChain().join("/");
          chains.push(chain);
          onCleanup(() => disposed.push(chain));
          return <span>{item}</span>;
        }}
      </ForAt>
    ));
    setRows(["b"]);
    flush();
    expect(disposed).toEqual([chains[0]]);
    setRows(["a", "b"]);
    flush();
    expect(chains).toHaveLength(3);
    expect(new Set(chains).size).toBe(3);
  });

  it("aborts a throwing native map pass before later rows run", () => {
    function run(Component: typeof For) {
      const trace: string[] = [];
      createRoot((dispose) => {
        try {
          const view = Component({
            each: [1, 2, 3],
            children: (n: number) => {
              trace.push(`map:${n}`);
              onCleanup(() => trace.push(`dispose:${n}`));
              if (n === 2) throw Error("row failed");
              return n;
            },
          }) as unknown as () => unknown[];
          const values = view();
          trace.push("mapped");
          for (const value of values) if (typeof value === "function") value();
        } catch {
          trace.push("caught");
        }
        trace.push("before-root-dispose");
        dispose();
      });
      return trace;
    }
    const native = run(For);
    expect(native).not.toContain("map:3");
    expect(run(wrapped())).toEqual(native);
  });

  it.each([null, false, 0, undefined, "empty"])(
    "keeps native fallback lifetime for %s",
    (fallback) => {
      function run(Component: typeof For) {
        const trace: string[] = [];
        createRoot((dispose) => {
          const [rows, setRows] = createSignal<string[]>([], { ownedWrite: true });
          const view = Component({
            get each() {
              return rows();
            },
            children: (row: string) => row,
            get fallback() {
              trace.push("fallback");
              onCleanup(() => trace.push("cleanup"));
              return fallback;
            },
          }) as unknown as () => unknown;
          view();
          setRows([]);
          flush();
          view();
          dispose();
        });
        return trace;
      }
      expect(run(wrapped())).toEqual(run(For));
    },
  );

  it("settles asynchronous rows through Loading and Reveal", async () => {
    const ForAt = wrapped();
    let resolve!: (value: string) => void;
    const pending = new Promise<string>((done) => {
      resolve = done;
    });
    const host = mount(() => {
      const data = createMemo(() => pending);
      return (
        <Reveal>
          <Loading fallback={<b>loading</b>}>
            <ForAt each={["a"]}>
              {(row) => (
                <span>
                  {row}:{data()}
                </span>
              )}
            </ForAt>
          </Loading>
        </Reveal>
      );
    });
    expect(host.textContent).toBe("loading");
    resolve("ready");
    await vi.waitFor(() => {
      flush();
      expect(host.textContent).toBe("a:ready");
    });
  });
});
