import { decode, encode } from "@karst/nf-core";
import { expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const source = (value: string) => `import { Show, createSignal } from "solid-js";
export function App() {
  const [ready] = createSignal(false);
  const enabled = true;
  function condition() { return enabled; }
  return <Show when={${value}} fallback={<p>off</p>}><p>on</p></Show>;
}`;

test.each([
  "false",
  "true",
  "null",
  "0",
  "7",
  '"visible"',
  "{ enabled: true }",
  "1 + 2",
  "enabled",
  "condition()",
])("compiled Show preserves the ordinary value %s", async (value) => {
  const root = await normalizeSource(source(value), { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(
    await normalizeSource(
      printModule(decode(encode(root)), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).toEqual(root);
});

test.each(["ready", "ready || enabled", "ready || ready()"])(
  "compiled Show still refuses an uncalled known getter: %s",
  async (value) => {
    await expect(
      normalizeSource(source(value), { catalogRecords: EMPTY_CATALOG_RECORDS }),
    ).rejects.toMatchObject({ code: "KST_INVALID_JSX_ATTRIBUTE_OR_CHILD" });
  },
);

test("compiled Show keeps unknown captures refused", async () => {
  await expect(
    normalizeSource(source("unknownCondition"), { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).rejects.toMatchObject({
    code: "KST_UNRESOLVED_IDENTIFIER",
  });
});

test("module-scope Show takes ordinary truthy/falsy values", async () => {
  await expect(
    normalizeSource(
      `import { Show } from "solid-js"; const root = <Show when={false}><p>on</p></Show>;`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).resolves.toBeDefined();
});

test("a nested server callable does not inherit compiled component read slots", async () => {
  await expect(
    normalizeSource(
      `import { Show } from "solid-js";
export function App() {
  const serverView = async () => { "use server"; return <Show when={false}><p>on</p></Show>; };
  return <main/>;
}`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({ code: "KST_JSX_IN_SERVER_CODE" });
});
