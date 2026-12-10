import { describe, expect, test, vi } from "vitest";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/**
 * JSX handler sites (`jsx:<path>.<event>`) are produced independently by normalization's capture
 * walk and by its canonical reparse during wire admission. Both must name one handler with one path.
 * Each call of the shared `jsxHandlerSite` is recorded with the module that made it.
 */
const calls = vi.hoisted(() => [] as { readonly producer: string; readonly site: string }[]);

vi.mock("@karst/nf-core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@karst/nf-core")>();
  return {
    ...original,
    jsxHandlerSite: (...args: Parameters<typeof original.jsxHandlerSite>): string => {
      const site = original.jsxHandlerSite(...args);
      // The first frame outside this file names the producer.
      const caller =
        (new Error().stack ?? "")
          .split("\n")
          .slice(1)
          .find((frame) => !frame.includes("jsx-handler-site-paths")) ?? "";
      const producer = caller.includes("wire-admission") ? "wire" : "normalize";
      calls.push({ producer, site });
      return site;
    },
  };
});

const { normalizeProjectModules } = await import("./solid-source");
const { admitWireProject } = await import("../src/wire-admission");

const PATH = "app/main.tsx";

async function handlerSites(source: string): Promise<Record<string, readonly string[]>> {
  calls.length = 0;
  const project = await normalizeProjectModules([{ path: PATH, source }], {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    admitsVehicleSpecifier: (specifier) => specifier === "solid-js",
  });
  const normalized = calls.map((call) => call.site);
  calls.length = 0;
  const files = project.files.map(({ path, nf }) => ({ path, nf }));
  await admitWireProject(files, "wire");
  const wire = calls.map((call) => call.site);
  return { normalize: [...new Set(normalized)].sort(), wire: [...new Set(wire)].sort() };
}

describe("JSX handler-site paths", () => {
  test("normalization and wire admission name an element nested in a call by one path", async () => {
    const sites = await handlerSites(
      [
        "function h() {}",
        "function A(props: { onClick: () => void }) { return <b onClick={props.onClick}>a</b>; }",
        "export function App(props: { items: readonly string[] }) {",
        '  return <div class="x">{props.items.map((i) => <A onClick={() => h()} />)}</div>;',
        "}",
        "",
      ].join("\n"),
    );
    // `A`'s own `<b>` is 0.0; the `<A>` inside the map callback is the div's first structural child.
    expect(sites.normalize).toEqual(["jsx:0.0.0.onClick", "jsx:0.0.onClick"]);
    expect(sites.wire).toEqual(sites.normalize);
  });

  test("an attribute, a direct child and a template child keep their structural positions", async () => {
    const sites = await handlerSites(
      [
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
        "",
      ].join("\n"),
    );
    expect(sites.normalize).toEqual([
      "jsx:0.0.0.onClick",
      "jsx:0.0.1.0.onClick",
      "jsx:0.0.onClick",
    ]);
    expect(sites.wire).toEqual(sites.normalize);
  });
});
