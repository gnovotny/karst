import { decode, encode } from "@karst/nf-core";
import { expect, test } from "vitest";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const roundtrip = async (source: string) => {
  const root = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS });
  expect(
    await normalizeSource(
      printModule(decode(encode(root)), { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS }),
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).toEqual(root);
  return root;
};

test.each(["Blob", "File", "encodeURIComponent"])(
  "open-client CSV handler retains unshadowed %s",
  async (name) => {
    const expression =
      name === "encodeURIComponent"
        ? 'encodeURIComponent("a,b")'
        : name === "File"
          ? 'new File(["a,b"], "rows.csv", { type: "text/csv" })'
          : 'new Blob(["a,b"], { type: "text/csv" })';
    await roundtrip(
      `export function App() { return <button onClick={() => console.log(${expression})}>Export CSV</button>; }`,
    );
  },
);

test("For each retains an as-const tuple of inert callbacks", async () => {
  await roundtrip(`import { For, createSignal } from "solid-js";
export function App() {
  const [count, setCount] = createSignal(1);
  return <For each={[["Count", () => count()]] as const}>{card => <p>{card[0]}: {card[1]()}</p>}</For>;
}`);
});

test("For each retains constant computed array values without a memo recipe", async () => {
  await roundtrip(`import { For } from "solid-js";
export function App() { return <For each={[1 + 2]}>{item => <p>{item}</p>}</For>; }`);
});

test("unknown CSV globals and lexical shadows keep ordinary capture validation", async () => {
  await expect(
    normalizeSource(
      `export function App() { return <button onClick={() => UnknownCsv("rows")}>Export</button>; }`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
  await roundtrip(
    `export function App() { const encodeURIComponent = (value: string) => "local:" + value; return <button onClick={() => console.log(encodeURIComponent("rows"))}>Export</button>; }`,
  );
});

test("For each still validates references inside inert callbacks", async () => {
  await expect(
    normalizeSource(
      `import { For } from "solid-js";
export function App() { return <For each={[() => UnknownCsv()] }>{callback => <p>{callback()}</p>}</For>; }`,
      { catalogRecords: EMPTY_CATALOG_RECORDS },
    ),
  ).rejects.toMatchObject({ code: "KST_UNRESOLVED_IDENTIFIER" });
});
