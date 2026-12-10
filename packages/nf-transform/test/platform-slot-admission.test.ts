/**
 * Platform slot admission is a property of the SLOT, never of the spelling.
 * `PLATFORM_CONTROLS` declares a kind per attr slot. The matrix is derived
 * from that contract. Companion: `control-flow-nf.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { PLATFORM_CONTROLS, type PlatformSlot } from "@karst/nf-core";

import { normalizeSource } from "./solid-source";
import { NormalizeError } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** Every attr-position slot the contract declares, as `{tag, attr, kind}`. */
const attrSlots: ReadonlyArray<{
  readonly tag: string;
  readonly attr: string;
  readonly kind: PlatformSlot["kind"];
}> = [...PLATFORM_CONTROLS].flatMap(([tag, contract]) =>
  Object.entries(contract.slots)
    .filter(([, spec]) => spec.kind !== "children" && spec.kind !== "template")
    .map(([attr, spec]) => ({ tag, attr, kind: spec.kind })),
);

const PRELUDE = [
  'import { createSignal } from "solid-js";',
  "const [editing, setEditing] = createSignal(false);",
  "const [items, setItems] = createSignal([1]);",
  "",
].join("\n");

/** The spelling each tag's other slots take when they are not under test. */
const OTHER_SLOTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Show: { when: "when={editing()}" },
  For: { each: "each={items()}" },
};
const CHILDREN: Readonly<Record<string, string>> = {
  Show: '<Stack id="s">on</Stack>',
  For: '{(item) => <Stack id="s">on</Stack>}',
};

/**
 * A module whose `tag` element carries `spelling` for `attr` alongside the
 * tag's OTHER required slots — so the only thing under test is `attr`, and a
 * refusal can never be some other required slot's absence. When `attr` IS a
 * required slot, its default spelling is replaced rather than duplicated.
 */
const moduleWith = (tag: string, attr: string, spelling: string): string => {
  const others = Object.entries(OTHER_SLOTS[tag] ?? {})
    .filter(([name]) => name !== attr)
    .map(([, src]) => src);
  const open = [tag, ...others, spelling].join(" ");
  const body = `<${open}>\n    ${CHILDREN[tag]}\n  </${tag}>`;
  return `${PRELUDE}const root = (\n  ${body}\n);\n`;
};

/**
 * The spellings of one non-conforming attribute value that all reach the same
 * slot.
 *
 * `no-initializer` is excluded for a `keyFn` slot, and the exclusion is a real
 * rule rather than a convenience: bare `attr` is JSX shorthand for `attr={true}`,
 * so on a keyFn slot it is not a spelling of `"loading"` at all — it is a
 * BoolLit, which IS a conforming keyFn value (`keyed={false}` is the ordinal
 * form, `keyed={true}` its keyed twin). Before the project executor was removed, the BoolLit form
 * was gated on `{ executor: "solid" }`, so on the default parse it refused
 * KST_INVALID_JSX_ATTRIBUTE_OR_CHILD and sat in this matrix by accident. With the project executor removed,
 * the BoolLit form is admitted on every parse, and the bare spelling is pinned
 * by `bare keyed is the BoolLit form` below instead of here.
 */
const spellings = (
  attr: string,
  jsxValue: string,
  stringValue: string,
  kind: PlatformSlot["kind"],
) => [
  { how: "jsx-expression", src: `${attr}={${jsxValue}}` },
  { how: "string-literal", src: `${attr}="${stringValue}"` },
  ...(kind === "keyFn" ? [] : [{ how: "no-initializer", src: `${attr}` }]),
  { how: "numeric-expression", src: `${attr}={7}` },
];

const admit = async (source: string): Promise<void> => {
  await expect(
    normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }),
  ).resolves.toBeDefined();
};

const refusal = async (source: string): Promise<NormalizeError> => {
  const thrown = await normalizeSource(source, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(thrown).toBeInstanceOf(NormalizeError);
  return thrown as NormalizeError;
};

/** A conforming value per slot kind — the admit direction of every pin below. */
const CONFORMING: Partial<Record<PlatformSlot["kind"], string>> = {
  view: "<Text>alt</Text>",
  keyFn: "(i) => i.id",
};

describe("#472 — a platform slot's rule is a function of the slot, not the spelling", () => {
  test("the contract declares at least one view slot and one keyFn slot (the matrix is non-empty)", () => {
    const kinds = new Set(attrSlots.map((s) => s.kind));
    expect(kinds.has("view")).toBe(true);
    expect(kinds.has("keyFn")).toBe(true);
  });

  // Slots whose declared kind pins the VALUE's shape. A view slot takes any component
  // value; `read` is pinned separately below.
  const shapePinned = attrSlots.filter((s) => s.kind === "keyFn");

  test.each(attrSlots.filter((s) => s.kind === "view"))(
    "$tag/$attr takes any component value in module-scope JSX",
    async ({ tag, attr }) => {
      for (const { src } of spellings(attr, '"loading"', "loading", "view")) {
        await admit(moduleWith(tag, attr, src));
      }
      await admit(moduleWith(tag, attr, `${attr}={<Text>alt</Text>}`));
    },
  );

  describe.each(shapePinned)("$tag/$attr (a $kind slot)", ({ tag, attr, kind }) => {
    test("every spelling of a non-conforming value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD with ONE detail", async () => {
      const errors = await Promise.all(
        spellings(attr, '"loading"', "loading", kind).map(async ({ how, src }) => ({
          how,
          err: await refusal(moduleWith(tag, attr, src)),
        })),
      );
      for (const { how, err } of errors) {
        expect(`${how}: ${err.code}`).toBe(`${how}: KST_INVALID_JSX_ATTRIBUTE_OR_CHILD`);
      }
      // The rule is one rule: all four spellings state the SAME reason. A
      // per-spelling message would mean a per-spelling rule.
      const details = new Set(errors.map((e) => e.err.detail));
      expect([...details]).toEqual([expect.stringContaining(attr)]);
    });

    test("the conforming value still admits (the pin discriminates, not merely refuses)", async () => {
      await admit(moduleWith(tag, attr, `${attr}={${CONFORMING[kind]}}`));
    });

    test.runIf(kind === "keyFn")(
      "bare keyed is the BoolLit form and admits — the executor gate is gone",
      async () => {
        await admit(moduleWith(tag, attr, attr));
        await admit(moduleWith(tag, attr, `${attr}={false}`));
        await admit(moduleWith(tag, attr, `${attr}={true}`));
      },
    );

    test.runIf(kind === "keyFn")(
      "a selector reference, a selector factory call and a destructuring arrow admit",
      async () => {
        const selectors =
          "const keyOf = (row: { id: string }) => row.id;\n" +
          "const by = (field: string) => (row: Record<string, string>) => row[field];\n";
        for (const value of ["keyOf", 'by("id")', "({ id }) => id"]) {
          await admit(selectors + moduleWith(tag, attr, `${attr}={${value}}`));
        }
      },
    );

    test("the refusal reaches a nested occurrence, not only the root element", async () => {
      // Root carries no id; every nested element requires one (KST_UNRESOLVED_IDENTIFIER) — so
      // the platform element under test sits one level down, with an id.
      const others = Object.entries(OTHER_SLOTS[tag] ?? {})
        .filter(([name]) => name !== attr)
        .map(([, src]) => src);
      const inner = [tag, 'id="n"', ...others, `${attr}="loading"`].join(" ");
      const nested =
        `${PRELUDE}const root = (\n  <Stack>\n` +
        `    <${inner}>${CHILDREN[tag]}</${tag}>\n` +
        `  </Stack>\n);\n`;
      const err = await refusal(nested);
      expect(err.code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
    });

    test("a key selector shape keeps its refusal in a component body", async () => {
      const source =
        `export function Panel(props: { rows: string[] }) {\n` +
        `  return <For each={props.rows} ${attr}="loading">{(item) => <Stack id="s">on</Stack>}</For>;\n}\n` +
        `const root = <Panel rows={[]} />;\n`;
      const err = await refusal(source);
      expect(err.code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
    });
  });

  describe("a children-position slot is not an attribute in any spelling", () => {
    // `platformAttrSlotOf` erases these to `undefined` because they steer no
    // lowering; admission asks `platformSlotOf`, which does not, so the
    // contract can say "not here" instead of saying nothing.
    const childrenSlots = [...PLATFORM_CONTROLS].flatMap(([tag, contract]) =>
      Object.entries(contract.slots)
        .filter(([, spec]) => spec.kind === "children" || spec.kind === "template")
        .map(([attr]) => ({ tag, attr })),
    );

    test.each(childrenSlots)(
      "$tag/$attr written as an attribute refuses",
      async ({ tag, attr }) => {
        const others = Object.entries(OTHER_SLOTS[tag] ?? {}).map(([, src]) => src);
        const open = [tag, ...others, `${attr}="shadow"`].join(" ");
        const err = await refusal(
          `${PRELUDE}const root = (\n  <${open}>\n    ${CHILDREN[tag]}\n  </${tag}>\n);\n`,
        );
        expect(err.code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
        expect(err.detail).toContain("children-position slot");
      },
    );
  });

  describe("read slots: the ONE artifact claim that scoped this ADR, kept as its record", () => {
    const readSlots = attrSlots.filter((s) => s.kind === "read");

    test.each(readSlots)(
      "$tag/$attr — the two literal spellings are ONE artifact, which is why #472 was never a read-slot defect",
      async ({ tag, attr }) => {
        // Both spellings are the same StrLit value, an ordinary truthy `when`.
        await admit(moduleWith(tag, attr, `${attr}="yes"`));
        await admit(moduleWith(tag, attr, `${attr}={"yes"}`));
      },
    );

    test("read-slot VALUE admissibility now has its own authority, tested next door", async () => {
      // #476 is CLOSED; `read-slot-admission.test.ts` owns those rows. Pinned
      // here so this file cannot silently reacquire the question it deferred.
      const err = await refusal(moduleWith("Show", "when", "when={editing}"));
      expect(err.detail).toContain('names "editing" without reading it');
    });
  });
});
