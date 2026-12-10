import { describe, expect, test, vi } from "vitest";

/**
 * JSX handler sites (`jsx:<path>.<event>`) are produced by normalization's capture walk, by wire
 * admission and by daemon derivation (`module.ts` `walkLiftSites`). All of them must name one
 * handler with one path (`jsxElementPaths`). Each call of the shared `jsxHandlerSite` is recorded
 * with the module that made it.
 */
const calls = vi.hoisted(() => [] as { readonly producer: string; readonly site: string }[]);

vi.mock("@karst/nf-core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@karst/nf-core")>();
  return {
    ...original,
    jsxHandlerSite: (...args: Parameters<typeof original.jsxHandlerSite>): string => {
      const site = original.jsxHandlerSite(...args);
      const caller =
        (new Error().stack ?? "")
          .split("\n")
          .slice(1)
          .find((frame) => !frame.includes("jsx-handler-site-paths")) ?? "";
      const producer = caller.includes("authoring/src/module")
        ? "daemon"
        : caller.includes("wire-admission")
          ? "wire"
          : "normalize";
      calls.push({ producer, site });
      return site;
    },
  };
});

const { derive } = await import("../src/module");

async function handlerSites(lines: readonly string[]): Promise<Record<string, readonly string[]>> {
  calls.length = 0;
  await derive([...lines, ""].join("\n"));
  const of = (producer: string) =>
    [
      ...new Set(calls.filter((call) => call.producer === producer).map((call) => call.site)),
    ].sort();
  return { normalize: of("normalize"), daemon: of("daemon") };
}

describe("daemon JSX handler-site paths equal normalization's", () => {
  test("an element nested in a call inside element content", async () => {
    const sites = await handlerSites([
      "function h() {}",
      "function A(props: { onClick: () => void }) { return <b onClick={props.onClick}>a</b>; }",
      "export function App(props: { items: readonly string[] }) {",
      '  return <div class="x">{props.items.map((i) => <A onClick={() => h()} />)}</div>;',
      "}",
    ]);
    expect(sites.normalize).toEqual(["jsx:0.0.0.onClick", "jsx:0.0.onClick"]);
    expect(sites.daemon).toEqual(sites.normalize);
  });

  test("an attribute, a direct child and a template child", async () => {
    const sites = await handlerSites([
      'import { For } from "solid-js";',
      "function h() {}",
      "export function App(props: { items: readonly string[] }) {",
      "  return (",
      "    <div onClick={() => h()}>",
      "      <p onClick={() => h()} />",
      "      <For each={props.items}>{(i) => <span onClick={() => h()}>{i}</span>}</For>",
      "    </div>",
      "  );",
      "}",
    ]);
    expect(sites.normalize).toEqual([
      "jsx:0.0.0.onClick",
      "jsx:0.0.1.0.onClick",
      "jsx:0.0.onClick",
    ]);
    expect(sites.daemon).toEqual(sites.normalize);
  });

  test("a fragment child and an element nested in a content expression", async () => {
    const sites = await handlerSites([
      'import { createSignal } from "solid-js";',
      "function h() {}",
      "export function App() {",
      "  const [flag] = createSignal(false);",
      "  return <div>{flag() ? <b onClick={() => h()} /> : null}<><i onClick={() => h()} /></></div>;",
      "}",
    ]);
    expect(sites.normalize).toEqual(["jsx:1.0.0.onClick", "jsx:1.0.1.0.onClick"]);
    expect(sites.daemon).toEqual(sites.normalize);
  });

  test("an element nested in an attribute expression takes a number before later children", async () => {
    const sites = await handlerSites([
      'import { createSignal } from "solid-js";',
      'import type { JSX } from "solid-js";',
      "function h() {}",
      "function Panel(props: { aside: JSX.Element; children: JSX.Element }) {",
      "  return <section>{props.aside}{props.children}</section>;",
      "}",
      "export function App() {",
      "  const [flag] = createSignal(false);",
      "  return <Panel aside={flag() ? <b onClick={() => h()} /> : null}><p onClick={() => h()} /></Panel>;",
      "}",
    ]);
    expect(sites.normalize).toEqual(["jsx:1.0.0.onClick", "jsx:1.0.1.onClick"]);
    expect(sites.daemon).toEqual(sites.normalize);
  });
});
