import { expect, test } from "vitest";
import { decode, deepEqualNode, encode, type NormNode } from "@karst/nf-core";
import { normalizeSource } from "../src/normalize-source";
import { printModule } from "../src/print";
import { handlerLiftName } from "../src/lift-name";
import { collectFreeReferences } from "@karst/nf-core";
import { admitWireProject } from "../src/wire-admission";
import { handlerLiftNameForAdmittedNf } from "../src/lift-identity";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "../src/normalize";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

function handler(node: NormNode): NormNode {
  const find = (current: NormNode): NormNode | undefined =>
    current.kind === "Attr" && current.atoms[0] === "onToggle"
      ? current.children[0]
      : current.children.map(find).find((found) => found !== undefined);
  const found = find(node);
  expect(found?.kind).toBe("Arrow");
  return found!;
}

const sourceOf = (parameters: string, body: string, prefix = "") =>
  `export function Tasks() {\n  return <input onToggle={${prefix}(${parameters}) => ${body}} />;\n}\n`;

test.each([
  ["id, done", "done(id)", ""],
  ["id: string, done: (id: string) => void", "done(id)", ""],
  ["{ id }, { done }", "done(id)", ""],
  ["id, { done: finish }, extra", "{ finish(id); extra(id); }", ""],
  ["id, done", "{ await done(id); }", "async "],
])(
  "multiple inline parameters normalize, print and pass wire admission: %s",
  async (params, body, prefix) => {
    const graph = await normalizeSource(sourceOf(params, body, prefix), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const arrow = handler(graph);
    expect(arrow.children[0]!.children.length).toBeGreaterThan(1);
    expect(collectFreeReferences(arrow)).toEqual([]);
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(reparsed, graph)).toBe(true);
    expect(await handlerLiftName(handler(reparsed), new Map())).toBe(
      await handlerLiftName(arrow, new Map()),
    );
    await expect(
      admitWireProject([{ nf: decode(encode(graph)), path: "app/main.tsx", imports: [] }], "wire"),
    ).resolves.toBeDefined();
  },
);

test("handler identity alpha-renames every parameter and retains position, types, keys and arity", async () => {
  const identity = async (params: string, body: string) => {
    const arrow = handler(
      await normalizeSource(sourceOf(params, body), { catalogRecords: EMPTY_CATALOG_RECORDS }),
    );
    const name = await handlerLiftName(arrow);
    expect(await handlerLiftNameForAdmittedNf(arrow)).toBe(name);
    return name;
  };
  const base = await identity("id: string, { done: finish }: { done: boolean }", "[id, finish]");
  expect(
    await identity("key: string, { done: completed }: { done: boolean }", "[key, completed]"),
  ).toBe(base);
  expect(
    await identity("id: string, { done: finish }: { done: boolean }", "[finish, id]"),
  ).not.toBe(base);
  expect(
    await identity("id: number, { done: finish }: { done: boolean }", "[id, finish]"),
  ).not.toBe(base);
  expect(
    await identity("id: string, { complete: finish }: { complete: boolean }", "[id, finish]"),
  ).not.toBe(base);
  expect(
    await identity("id: string, { done: finish }: { done: boolean }, unused", "[id, finish]"),
  ).not.toBe(base);
  expect(await identity("id, done: typeof id", "[id, done]")).toBe(
    await identity("key, completed: typeof key", "[key, completed]"),
  );
});

test("all parameters shadow outer names while unrelated captures remain free", async () => {
  const graph = await normalizeSource(
    `export function Tasks(props: { value: number }) {
    const done = 1;
    const captured = 2;
    return <input onToggle={(props, { done }) => [props, done, captured]} />;
  }`,
    { catalogRecords: EMPTY_CATALOG_RECORDS },
  );
  expect(collectFreeReferences(handler(graph))).toEqual(["captured"]);
});

test.each(["done = false", "done?", "...done", "[done]", "{ done = false }", "{ ...done }"])(
  "a later default, optional, rest or pattern parameter normalizes and prints: %s",
  async (parameter) => {
    const graph = await normalizeSource(sourceOf(`id, ${parameter}`, "id"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    });
    const printed = printModule(graph, { specifiers: SINGLE_SOURCE_PRINT_SPECIFIERS });
    expect(printed).toContain(`(id, ${parameter}) => id`);
    const reparsed = await normalizeSource(printed, { catalogRecords: EMPTY_CATALOG_RECORDS });
    expect(deepEqualNode(reparsed, graph)).toBe(true);
  },
);

test("a computed pattern key in a handler parameter still refuses", async () => {
  await expect(
    normalizeSource(sourceOf('id, { ["done"]: done }', "id"), {
      catalogRecords: EMPTY_CATALOG_RECORDS,
    }),
  ).rejects.toMatchObject({ code: "KST_INLINE_EVENT_HANDLER_FORM_UNSUPPORTED" });
});

test("handler identity covers defaults, optional and rest parameters and alpha-renames them", async () => {
  const identity = async (params: string, body: string) =>
    handlerLiftName(
      handler(
        await normalizeSource(sourceOf(params, body), { catalogRecords: EMPTY_CATALOG_RECORDS }),
      ),
    );
  const base = await identity("id, step = 1, ...rest", "[id, step, rest]");
  expect(base).toMatch(/^__h_/);
  expect(await identity("key, by = 1, ...others", "[key, by, others]")).toBe(base);
  expect(await identity("id, step = 2, ...rest", "[id, step, rest]")).not.toBe(base);
  expect(await identity("id, step?, ...rest", "[id, step, rest]")).not.toBe(base);
});
