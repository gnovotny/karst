/**
 * Platform slot admission at the IR boundary. `validateNode` is what `decode`
 * enforces, so a graph arriving as IR is admissible without source
 * normalization. Both authorities ask `PLATFORM_SLOT_ADMISSION` about the
 * lowered value's kind — a value-kind enumeration left slots unexamined and
 * broke `parse(print(g)) ≅ g` from the decoder side.
 */
import { describe, expect, test } from "vitest";
import {
  PLATFORM_CONTROLS,
  PLATFORM_SLOT_ADMISSION,
  decode,
  encode,
  platformAttrSlotOf,
  platformSlotOf,
  validateNode,
} from "../src/index";
import { n, tree } from "./helpers";

type Proto = ReturnType<typeof n>;
const missing = (): Proto => n("Missing");
/** `Element[tag]` `[AttrList, TypeArgs|Missing, RefWire|Missing, ...content]`. */
const el = (tag: string, attrs: readonly Proto[] = [], content: readonly Proto[] = []): Proto =>
  n("Element", [tag], [n("AttrList", [], attrs), missing(), missing(), ...content]);
/** `Call` `[callee, TypeArgs|Missing, ...args]`. */
const call = (callee: Proto, ...args: readonly Proto[]): Proto =>
  n("Call", [], [callee, missing(), ...args]);
/** `Arrow` `[ParamList, returnType|Missing, body, typeParams|Missing]`. */
const arrow = (params: readonly Proto[], body: Proto): Proto =>
  n("Arrow", [], [n("ParamList", [], params), missing(), body, missing()]);
/** Parameterless `ComponentDecl[name]` `[Missing, Missing, Block, Missing, Missing]`. */
const component = (name: string, block: Proto): Proto =>
  n("ComponentDecl", [name], [missing(), missing(), block, missing(), missing()]);

/** `<Show when={editing()} fallback={…}>` with `fallback`'s value swapped. */
const showWithFallback = (value: Proto) =>
  tree(
    n(
      "Module",
      [],
      [
        n(
          "VarDecl",
          ["const"],
          [
            n("Ident", ["root"]),
            missing(),
            el(
              "Show",
              [
                n("Attr", ["fallback"], [value]),
                n("Attr", ["when"], [call(n("Ident", ["editing"]))]),
              ],
              [el("Stack", [n("Attr", ["id"], [n("StrLit", ["s"])])], [n("JsxText", ["on"])])],
            ),
          ],
        ),
      ],
    ),
  );

const ELEMENT_VALUE = el("Text", [], [n("JsxText", ["alt"])]);

const componentShowWithFallback = (value: Proto) =>
  tree(
    component(
      "App",
      n(
        "Block",
        [],
        [
          n(
            "Return",
            [],
            [
              el(
                "Show",
                [n("Attr", ["fallback"], [value]), n("Attr", ["when"], [n("BoolLit", ["true"])])],
                [el("Stack")],
              ),
            ],
          ),
        ],
      ),
    ),
  );

const componentForWithKeyedBody = (body: Proto) =>
  tree(
    component(
      "Rows",
      n(
        "Block",
        [],
        [
          n(
            "Return",
            [],
            [
              el("For", [
                n("Attr", ["each"], [n("ArrayLit")]),
                n("Attr", ["keyed"], [arrow([n("Param", ["item"], [missing(), missing()])], body)]),
              ]),
            ],
          ),
        ],
      ),
    ),
  );

const componentForWithFallback = (value: Proto) =>
  tree(
    component(
      "Rows",
      n(
        "Block",
        [],
        [
          n(
            "Return",
            [],
            [
              el(
                "For",
                [n("Attr", ["each"], [n("ArrayLit")]), n("Attr", ["fallback"], [value])],
                [
                  arrow(
                    [n("Param", ["item"], [missing(), missing()])],
                    el("span", [], [n("JsxText", ["row"])]),
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    ),
  );

const componentErroredWithFallback = (value: Proto) =>
  tree(
    component(
      "App",
      n(
        "Block",
        [],
        [
          n(
            "Return",
            [],
            [
              el(
                "Errored",
                [n("Attr", ["fallback"], [value])],
                [el("main", [], [n("JsxText", ["ready"])])],
              ),
            ],
          ),
        ],
      ),
    ),
  );

const ERROR_FALLBACK = arrow(
  [n("Param", ["error"], [missing(), missing()]), n("Param", ["reset"], [missing(), missing()])],
  el("button", [n("Attr", ["onClick"], [n("Ident", ["reset"])])], [n("JsxText", ["Retry"])]),
);

describe("validateNode adjudicates a platform slot by its declared kind, not by which value kinds someone remembered to enumerate", () => {
  test("the admitting control validates — the pins below discriminate rather than merely refuse", () => {
    expect(() => validateNode(showWithFallback(ELEMENT_VALUE))).not.toThrow();
  });

  test("a fallback admits a Fragment in module-scope and component JSX alike", () => {
    const fragment = n("Fragment", [], [n("JsxText", ["alt"])]);
    expect(() => validateNode(componentShowWithFallback(fragment))).not.toThrow();
    expect(() => validateNode(showWithFallback(fragment))).not.toThrow();
    expect(PLATFORM_SLOT_ADMISSION.view.enforced).toBe(false);
  });

  test("For.fallback is the optional installed view slot and round-trips", () => {
    expect(() => validateNode(componentForWithFallback(ELEMENT_VALUE))).not.toThrow();
    expect(() => decode(encode(componentForWithFallback(ELEMENT_VALUE)))).not.toThrow();
    const fragment = n("Fragment", [], [n("JsxText", ["none"])]);
    expect(() => validateNode(componentForWithFallback(fragment))).not.toThrow();
  });

  // Every scalar/reference value kind the old enumeration never named. Each of
  // these produced a graph that validated, printed, and then failed reparse.
  const unnamedByTheOldEnumeration = [
    n("StrLit", ["loading"]),
    n("NumLit", ["7"]),
    n("BoolLit", ["true"]),
    n("NullLit"),
    n("Ident", ["loading"]),
    n("ObjectLit"),
    n("ArrayLit"),
  ];

  test.each(unnamedByTheOldEnumeration.map((v) => [v.kind, v] as const))(
    "a module-scope %s in Show.fallback is an ordinary component value",
    (_kind, value) => {
      expect(() => decode(encode(showWithFallback(value)))).not.toThrow();
    },
  );

  test.each(unnamedByTheOldEnumeration.map((v) => [v.kind, v] as const))(
    "a compiled %s in For.fallback retains its structural grammar for the installed type verdict",
    (_kind, value) => {
      expect(() => decode(encode(componentForWithFallback(value)))).not.toThrow();
    },
  );

  test("a children-position slot carried as an Attr is refused (it is not an attribute in any spelling)", () => {
    const withChildrenAttr = tree(
      n(
        "Module",
        [],
        [
          n(
            "VarDecl",
            ["const"],
            [
              n("Ident", ["root"]),
              missing(),
              el(
                "Show",
                [
                  n("Attr", ["children"], [n("StrLit", ["shadow"])]),
                  n("Attr", ["when"], [call(n("Ident", ["editing"]))]),
                ],
                [el("Stack", [n("Attr", ["id"], [n("StrLit", ["s"])])], [n("JsxText", ["on"])])],
              ),
            ],
          ),
        ],
      ),
    );
    expect(() => validateNode(withChildrenAttr)).toThrow(/children-position slot/);
  });

  test.each([
    ["Element", el("Text")],
    ["Fragment", n("Fragment")],
  ] as const)("a hostile component keyFn wire refuses a %s body", (_kind, body) => {
    expect(() => decode(encode(componentForWithKeyedBody(body)))).toThrowError(
      /KST_MALFORMED_WIRE_INPUT: platform key slot keyed must return an ordinary expression/,
    );
  });

  test("a component keyFn with an ordinary expression body remains valid", () => {
    expect(() =>
      decode(encode(componentForWithKeyedBody(n("Member", ["id"], [n("Ident", ["item"])])))),
    ).not.toThrow();
  });

  test("Errored's callback fallback survives encode/decode with its lexical parameters", () => {
    expect(() => decode(encode(componentErroredWithFallback(ERROR_FALLBACK)))).not.toThrow();
  });

  test("Loading preserves a fallback callback wire for installed SolidElement compatibility checking", () => {
    const loading = componentErroredWithFallback(ERROR_FALLBACK);
    // ComponentDecl body Block is child 2; Block > Return > Element.
    const element = loading.children[2]!.children[0]!.children[0]!;
    const forged = tree(
      component(
        "App",
        n("Block", [], [n("Return", [], [n("Element", ["Loading"], element.children)])]),
      ),
    );
    expect(() => decode(encode(forged))).not.toThrow();
  });
});

describe("the predicate is the contract's, and it is total over the declared kinds", () => {
  test("every slot kind PLATFORM_CONTROLS actually declares has an entry", () => {
    const declared = new Set<string>();
    for (const [, contract] of PLATFORM_CONTROLS) {
      for (const spec of Object.values(contract.slots)) declared.add(spec.kind);
    }
    expect(declared.size).toBeGreaterThan(0);
    for (const kind of declared) {
      expect(PLATFORM_SLOT_ADMISSION).toHaveProperty(kind);
    }
  });

  test("a kind this table declines to enforce says so positively, and names who does", () => {
    // `enforced: false` is a statement, not an omission — the distinction that
    // makes a missing entry a compile error instead of a silent admit.
    const read = PLATFORM_SLOT_ADMISSION.read;
    expect(read.enforced).toBe(false);
    if (!read.enforced) expect(read.adjudicatedBy).toMatch(/Tier-0/);
    const errorFallback = PLATFORM_SLOT_ADMISSION.errorFallback;
    expect(errorFallback.enforced).toBe(false);
    if (!errorFallback.enforced)
      expect(errorFallback.adjudicatedBy).toMatch(/installed Solid Errored/);
  });

  test("Show.keyed is declared to admission and invisible to lowering", () => {
    // The slot table records its kind; installed Solid owns name, type, and requiredness.
    // Lowering leaves `keyed` as an ordinary attribute with its normal-form id.
    expect(platformSlotOf("Show", "keyed")).toEqual({ kind: "value" });
    expect(platformAttrSlotOf("Show", "keyed")).toBeUndefined();
    const value = PLATFORM_SLOT_ADMISSION.value;
    expect(value.enforced).toBe(false);
    if (!value.enforced) expect(value.adjudicatedBy).toMatch(/installed Solid/);
    // For.keyed is a different slot: it steers lowering.
    expect(platformAttrSlotOf("For", "keyed")?.kind).toBe("keyFn");
  });
});
