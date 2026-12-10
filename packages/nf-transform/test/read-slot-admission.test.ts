/**
 * A platform read slot takes any value, as Solid's `Show.when` does, but a known
 * signal or createMemo getter named without a call refuses: its function object is
 * always truthy. The admitting half is load-bearing.
 */
import { describe, expect, test } from "vitest";
import { PLATFORM_CONTROLS } from "@karst/nf-core";

import { normalizeSource, normalizeProjectModules } from "./solid-source";
import { normalizeSource as normalizeSourceRaw } from "../src/normalize-source";
import { NormalizeError } from "../src/proto";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

/** Both read slots the contract declares — never a hand-written `["when"]`. */
const readSlots = [...PLATFORM_CONTROLS].flatMap(([tag, contract]) =>
  Object.entries(contract.slots)
    .filter(([, spec]) => spec.kind === "read")
    .map(([attr]) => ({ tag, attr })),
);

const PRELUDE = [
  'import { createMemo, createSignal } from "solid-js";',
  "const [editing, setEditing] = createSignal(false);",
  "const [other, setOther] = createSignal(true);",
  "const [rowsOf, setRowsOf] = createSignal([1]);",
  "const doubled = createMemo(() => 1);",
  "function submit() {}",
  "const watch = effect(() => {});",
].join("\n");

/** `<tag attr={…}>` with the tag's other slots well-formed. */
const moduleWith = (tag: string, attr: string, spelling: string): string => {
  const body =
    tag === "Show"
      ? `<Show ${spelling}>\n    <Stack id="s">on</Stack>\n  </Show>`
      : `<For ${spelling} keyed={(i) => i}>\n    {(item) => <Stack id="s">on</Stack>}\n  </For>`;
  return `${PRELUDE}\nconst root = (\n  ${body}\n);\n`;
};

const admit = (src: string) =>
  expect(normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS })).resolves.toBeDefined();
const refusal = async (src: string): Promise<NormalizeError> => {
  const thrown = await normalizeSource(src, { catalogRecords: EMPTY_CATALOG_RECORDS }).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(thrown).toBeInstanceOf(NormalizeError);
  return thrown as NormalizeError;
};

/** A read-bearing value and a read-free one, per slot. `each` wants an array. */
const READS = (attr: string) =>
  attr === "each"
    ? ["rowsOf()", "[editing()]", "other() ? rowsOf() : rowsOf()"]
    : [
        "editing()",
        "doubled()",
        "editing() && other()",
        "!editing()",
        "editing() ? other() : false",
      ];
const UNCALLED = ["editing", "editing && other"];
const LITERALS = ["true", "7"];

describe("#476 — a platform read slot never names a getter without reading it", () => {
  test("the contract declares the read slots this file covers (the matrix is not hand-written)", () => {
    expect(readSlots.map((s) => `${s.tag}.${s.attr}`).sort()).toEqual(["Show.when"]);
  });

  describe.each(readSlots)("$tag/$attr", ({ tag, attr }) => {
    test.each(READS(attr))("a value that READS still admits: %s", async (expr) => {
      await admit(moduleWith(tag, attr, `${attr}={${expr}}`));
    });

    test.each(UNCALLED)("an uncalled getter refuses: %s", async (expr) => {
      const err = await refusal(moduleWith(tag, attr, `${attr}={${expr}}`));
      expect(err.code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
      expect(err.detail).toContain(`platform read slot ${attr} names "editing" without reading it`);
    });

    test.each(LITERALS)("a literal is an ordinary truthy value: %s", async (expr) => {
      await admit(moduleWith(tag, attr, `${attr}={${expr}}`));
    });

    test("a prop-path read admits inside a component body", async () => {
      const inner =
        tag === "Show"
          ? `<Show when={props.on}><Stack id="s">on</Stack></Show>`
          : `<For each={props.rows} keyed={(i) => i}>{(item) => <Stack id="s">on</Stack>}</For>`;
      await admit(
        `export function Panel(props: { on: boolean; rows: string[] }) {\n  return ${inner};\n}\n` +
          `const root = <Panel on={true} rows={[]} />;\n`,
      );
    });

    test("the bare attribute and the string spelling admit", async () => {
      for (const spelling of [attr, `${attr}="yes"`]) await admit(moduleWith(tag, attr, spelling));
    });
  });

  test("#476's named proving check: a getter named without a call refuses", async () => {
    // A function value is Solid's ordinary truthy `when`; only a known getter is a mistake.
    await admit(moduleWith("Show", "when", "when={submit()}"));
    await admit(moduleWith("Show", "when", "when={submit}"));
    const readableButUnread = await refusal(moduleWith("Show", "when", "when={editing}"));
    expect(readableButUnread.detail).toBe(
      'platform read slot when names "editing" without reading it; a read is "editing()"',
    );
    await admit(moduleWith("Show", "when", "when={editing()}"));
  });

  test("the composite escape — the case that made this fix-now rather than a message upgrade", async () => {
    const err = await refusal(moduleWith("Show", "when", "when={editing && other}"));
    expect(err.detail).toContain('names "editing" without reading it');
    await admit(moduleWith("Show", "when", "when={editing() && other()}"));
  });

  describe("a PARTIAL read is not a read — every getter must be called, not just one", () => {
    // Asking whether SOME read exists is too weak. Adversarial review
    // (grok-4.5, EXECUTED) found the gap: `when={a || b()}` contains a
    // read, admitted at normalization AND at the gate, and short-circuits on `a`'s truthy
    // function object — the same forever-true branch the all-uncalled composite
    // produced. One operand over from the case this ADR was written to close.
    const PARTIAL = [
      "editing || other()",
      "editing() || other",
      "editing && other()",
      "editing() && other",
      "editing ? other() : false",
      "!editing || other()",
    ];

    test.each(PARTIAL)("when={%s} refuses", async (expr) => {
      const err = await refusal(moduleWith("Show", "when", `when={${expr}}`));
      expect(err.code).toBe("KST_INVALID_JSX_ATTRIBUTE_OR_CHILD");
      expect(err.detail).toMatch(/without reading it/);
    });

    test("the fully-called counterparts still admit", async () => {
      for (const expr of [
        "editing() || other()",
        "editing() && other()",
        "editing() ? other() : false",
        "!editing() || other()",
      ]) {
        await admit(moduleWith("Show", "when", `when={${expr}}`));
      }
    });

    test("a name this phase cannot resolve is left alone — binders and props are not getters", async () => {
      // The rule fires only on a name known to be a signal or createMemo. A
      // template binder, a prop path, and an import are adjudicated elsewhere,
      // so widening it here would have refused ordinary components.
      await admit(
        `export function Panel(props: { on: boolean; other: boolean }) {\n` +
          `  return <Show when={props.on && props.other}><Stack id="s">on</Stack></Show>;\n}\n` +
          `const root = <Panel on={true} other={true} />;\n`,
      );
      // A template binder read (a composite over binders is refused by the
      // pre-existing free-Ident capture rule, which this change did not touch).
      const template =
        '<For each={rows()} keyed={(r) => r}>{(item) => <Show when={item.done}><Stack id="s">on</Stack></Show>}</For>';
      await admit(
        `const [rows, setRows] = createSignal([{ done: true, n: 1 }]);\nconst root = ${template};\n`,
      );
    });
  });

  test("an unresolved name keeps its own diagnostic — a repair must lead to a valid retry", async () => {
    // Both spellings of an unknown name get the SAME unresolved refusal. Telling
    // the author to call a name that does not resolve would produce a second
    // refusal, so the "call it" repair is withheld here on purpose.
    const bare = await refusal(
      `const root = (\n  <Show when={nope}><Stack id="s">on</Stack></Show>\n);\n`,
    );
    const called = await refusal(
      `const root = (\n  <Show when={nope()}><Stack id="s">on</Stack></Show>\n);\n`,
    );
    expect(bare.code).toBe("KST_UNRESOLVED_IDENTIFIER");
    expect(bare.detail).toBe(called.detail);
    expect(bare.detail).not.toContain("call it");
  });

  describe("a prop read inside an expression is still a read — the shape that nearly shipped a false refusal", () => {
    // `props.on` lowers to `PropRead` only when it is the WHOLE attribute
    // value; inside an expression the same source is a `Member` chain rooted at
    // the props identifier. A first cut of this rule counted only `Call` and
    // `PropRead` and therefore refused `when={!props.on}` — an ordinary
    // component. Found by probing shapes the filed defect never mentioned.
    const BODY_READS = [
      ["negated prop read", "!props.on"],
      ["two prop reads", "props.on && props.other"],
      ["prop read compared", 'props.label !== ""'],
      ["ternary over prop reads", "props.on ? props.other : false"],
    ] as const;

    test.each(BODY_READS)("%s admits: when={%s}", async (_label, expr) => {
      await admit(
        `export function Panel(props: { on: boolean; other: boolean; label: string }) {\n` +
          `  return <Show when={${expr}}><Stack id="s">on</Stack></Show>;\n}\n` +
          `const root = <Panel on={true} other={true} label="x" />;\n`,
      );
    });

    test("but a component body with NO read still refuses — the rule did not simply widen", async () => {
      // Two module signals, neither called, used inside a component body: the
      // `Member`-counting fix must not have turned the body path into a blanket
      // admit. This is the escape case, relocated into the widened path.
      const err = await refusal(
        `import { createSignal } from "solid-js";\nconst [editing, setEditing] = createSignal(false);\nconst [other, setOther] = createSignal(true);\n` +
          `export function Panel(props: { on: boolean }) {\n` +
          `  return <Show when={editing && other}><Stack id="s">on</Stack></Show>;\n}\n` +
          `const root = <Panel on={true} />;\n`,
      );
      expect(err.detail).toContain('names "editing" without reading it');
    });
  });

  test("module-level member and index reads admit as Member/Index reads", async () => {
    // Codex's rows, pinned: these are not prop paths or getters, they are plain
    // dereferences of module data, and a rule that counted only `Call` and
    // `PropRead` refused all three. The admitting direction is where a
    // too-strong rule does its damage, so it gets the explicit pins.
    const P =
      "const config = { enabled: true };\nconst flags = [true];\nconst model = { rows: [1] };\n";
    await admit(`${P}const root = <Show when={config.enabled}><Text id="t">x</Text></Show>;\n`);
    await admit(`${P}const root = <Show when={flags[0]}><Text id="t">x</Text></Show>;\n`);
    await admit(
      `${P}const root = <For each={model.rows} keyed={(r) => r}>{(r) => <Text id="t">{r}</Text>}</For>;\n`,
    );
  });

  test.each([
    ["key function", "keyed={(item) => item}"],
    ["ordinal", "keyed={false}"],
  ])("an imported Solid createMemo result admits in For.each with %s", async (_label, keyed) => {
    await admit(`import { For, createMemo } from "solid-js";
export function Panel(props: {}) {
  const rows = createMemo(() => [1]);
  return <For each={rows()} ${keyed}>{(item) => <Text>{item}</Text>}</For>;
}
`);
  });

  test("For.each preserves either an aliased memo read or an ordinary function value", async () => {
    const source = (each: string) => `import { For, createMemo as solidMemo } from "solid-js";
export function Panel(props: {}) {
  const rows = solidMemo(() => [1]);
  return <For each={${each}} keyed={false}>{(item) => <Text>{item}</Text>}</For>;
}
`;
    await admit(source("rows()"));
    await admit(source("rows"));
  });

  test("For.each structurally admits a user-defined createMemo spelling", async () => {
    await admit(`import { For } from "solid-js";
function createMemo(source: () => number[]) { return source; }
export function Panel(props: {}) {
  const rows = createMemo(() => [1]);
  return <For each={rows()} keyed={false}>{(item) => <Text>{item}</Text>}</For>;
}
`);
  });

  test("unimported createMemo is an ordinary variable, not a native readable", async () => {
    // Named without a call, a native getter refuses; this local value does not.
    await expect(
      normalizeSourceRaw(
        'const doubled = createMemo(() => 1);\nconst root = <Show when={doubled}><Text id="t">x</Text></Show>;\n',
        { catalogRecords: EMPTY_CATALOG_RECORDS },
      ),
    ).resolves.toBeDefined();
  });

  test("For.each admits an expression produced through a shadowing component parameter", async () => {
    await admit(`import { For, createMemo } from "solid-js";
export function Panel(createMemo: (source: () => number[]) => () => number[]) {
  const rows = createMemo(() => [1]);
  return <For each={rows()} keyed={false}>{(item) => <Text>{item}</Text>}</For>;
}
`);
  });

  test("an identifier this phase cannot resolve stays derive's — a stated boundary, not an oversight", async () => {
    // A bare identifier that resolves to an IMPORT keeps normalization's existing
    // import policy (the bare-getter `Call` arm defers imports too): normalization has no
    // cross-file scope, so derive adjudicates it. Pinned because it is the one
    // place the "must contain a read" rule is not enforced at normalization, and that should
    // be visible rather than discovered later.
    const project = await normalizeProjectModules(
      [
        {
          path: "app/lib.tsx",
          source:
            'import { createSignal } from "solid-js";\nexport const [ready, setReady] = createSignal(true);\n',
        },
        {
          path: "app/main.tsx",
          source:
            'import { Show } from "solid-js";\nimport { ready } from "./lib";\nconst root = (\n  <Show when={ready}><Stack id="s">on</Stack></Show>\n);\n',
        },
      ],
      { catalogRecords: EMPTY_CATALOG_RECORDS, admitsVehicleSpecifier: () => true },
    );
    expect(project).toBeDefined();
  });
});
