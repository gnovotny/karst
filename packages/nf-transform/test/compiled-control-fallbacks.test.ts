import { decode, encode, deepEqualNode } from "@karst/nf-core";
import { expect, test } from "vitest";
import { normalizeSource, withSolidCreateSignalImport } from "./solid-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const bodyOf = (tag: string, fallback: string) =>
  tag === "For"
    ? `<For each={[1]} fallback=${fallback}>{item => <span>{item}</span>}</For>`
    : tag === "Show"
      ? `<Show when={open()} fallback=${fallback}><span>ready</span></Show>`
      : `<${tag} fallback=${fallback}><span>ready</span></${tag}>`;

test.each(["Show", "For", "Switch", "Loading"])(
  "compiled %s fallbacks retain ordinary Solid values through print and wire",
  async (tag) => {
    for (const fallback of [
      '"loading"',
      '{"loading"}',
      "{7}",
      "{null}",
      "{false}",
      "{message}",
      "{props.message}",
      "{props.read()}",
      "{read()}",
      '{ready ? "yes" : "no"}',
      '{["one", <span>two</span>]}',
      "{() => <span>later</span>}",
    ]) {
      const source = `import { ${tag}, createSignal } from "solid-js";
export function App(props: { message: string; read: () => string }) {
  const [open] = createSignal(true);
  const message = "waiting";
  const ready = true;
  function read() { return message; }
  return ${bodyOf(tag, fallback)};
}`;
      const parsed = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
      const printed = printModule(parsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
      const reparsed = await normalizeSource(withSolidCreateSignalImport(printed), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      });
      expect(deepEqualNode(parsed, reparsed), `${tag}: ${fallback}`).toBe(true);
      expect(deepEqualNode(parsed, decode(encode(parsed)))).toBe(true);
    }
  },
);

test("a fallback callback inside a For remains an ordinary closure with its captured item", async () => {
  const source = `import { For, Loading } from "solid-js";
export function App() {
  return <For each={["row"]}>{item => <Loading fallback={() => <span>{item}</span>}><span>ready</span></Loading>}</For>;
}`;
  const parsed = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(
    deepEqualNode(
      parsed,
      await normalizeSource(printModule(parsed, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }), {
        catalogRecords: EMPTY_CATALOG_RECORDS,
      }),
    ),
  ).toBe(true);
  expect(deepEqualNode(parsed, decode(encode(parsed)))).toBe(true);
});

test("a module-scope fallback takes the component value grammar", async () => {
  await expect(
    normalizeSource('const root = <Loading fallback="loading"><span>ready</span></Loading>;', {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).resolves.toBeDefined();
});
