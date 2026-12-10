/**
 * Platform control-flow contracts. The keys are a closed,
 * versioned set — data here, never catalog entries, never app-definable. Names
 * resolve ahead of user components; a same-named user component fails closed.
 *
 * Slots: `read` (zero-arg getter or prop-path), `each` (ordinary expression
 * checked by the installed Solid overloads), `view` (compiled SolidElement
 * value, or a JSX subtree in ordinary structural context),
 * `errorFallback` (SolidElement or Errored's installed callback type),
 * `keyFn` (single-param arrow), `template` (`<For>` arrow child →
 * content-hash inline definition), `children` (ordinary element children),
 * `value` (an ordinary attribute the control declares, such as `Show.keyed`:
 * lowering treats it like any other attribute, and the installed Solid
 * declaration types it). This roster records lowering shape, not ordinary
 * prop requiredness or a type whitelist.
 */
export interface PlatformSlot {
  readonly kind:
    | "read"
    | "each"
    | "view"
    | "errorFallback"
    | "template"
    | "keyFn"
    | "children"
    | "value";
}

export interface PlatformControlContract {
  readonly name: "Show" | "For" | "Switch" | "Loading" | "Errored";
  readonly slots: Readonly<Record<string, PlatformSlot>>;
}

const slot = (kind: PlatformSlot["kind"]): PlatformSlot => Object.freeze({ kind });

export const PLATFORM_CONTROLS: ReadonlyMap<string, PlatformControlContract> = new Map<
  string,
  PlatformControlContract
>([
  [
    "Show",
    Object.freeze({
      name: "Show",
      slots: Object.freeze({
        when: slot("read"),
        keyed: slot("value"),
        fallback: slot("view"),
        children: slot("children"),
      }),
    }),
  ],
  [
    "For",
    Object.freeze({
      name: "For",
      slots: Object.freeze({
        each: slot("each"),
        keyed: slot("keyFn"),
        fallback: slot("view"),
        children: slot("template"),
      }),
    }),
  ],
  ...(["Switch", "Loading"] as const).map(
    (name) =>
      [
        name,
        Object.freeze({
          name,
          slots: Object.freeze({
            fallback: slot("view"),
            children: slot("children"),
          }),
        }),
      ] as const,
  ),
  [
    "Errored",
    Object.freeze({
      name: "Errored",
      slots: Object.freeze({
        fallback: slot("errorFallback"),
        children: slot("children"),
      }),
    }),
  ],
]);

/** The slot a platform tag declares under the name `attr`, whatever its
 *  position — including the children-position slots. Admission asks this;
 *  lowering asks {@link platformAttrSlotOf}. The two differ deliberately: a
 *  children-position slot written as an ATTRIBUTE steers nothing and must be
 *  refused, and a lookup that erases it into `undefined` cannot say so. */
export function platformSlotOf(
  tag: string | undefined,
  attr: string | undefined,
): PlatformSlot | undefined {
  if (tag === undefined || attr === undefined) return undefined;
  return PLATFORM_CONTROLS.get(tag)?.slots[attr];
}

/** The attr-position slot a platform tag declares for `attr`, or undefined —
 *  undefined for non-platform tags, unknown attrs, and children-position slots
 *  (`children`/`template` never admit as attributes), and `value` slots, which
 *  lower exactly like an undeclared attribute. This is the LOWERING
 *  question ("does this slot steer how the value lowers?"), not the admission
 *  question — {@link platformSlotOf} answers that one. */
export function platformAttrSlotOf(
  tag: string | undefined,
  attr: string | undefined,
): PlatformSlot | undefined {
  if (attr === "children") return undefined;
  const declared = platformSlotOf(tag, attr);
  if (declared === undefined) return undefined;
  return declared.kind === "children" || declared.kind === "template" || declared.kind === "value"
    ? undefined
    : declared;
}

/**
 * What a platform slot admits, keyed by the slot's DECLARED kind — the single
 * contract-owned predicate, consumed by BOTH admission authorities: source
 * normalization (`@karst/nf-transform` `normalize.ts`) and NF-schema validation
 * (`validateNode`). · #472.
 *
 * It is asked about the LOWERED value's `kind` and never about source syntax,
 * so it cannot express a spelling-dependent rule even by accident: the two
 * spellings of one value are one node by the time it is consulted.
 *
 * It lives HERE, beside the contract, rather than in either consumer, because
 * #472 was one enforcement site drifting from another. Sited in `normalize.ts`
 * alone it left `validateNode` blessing a graph the parser refuses, which
 * breaks `parse(print(g)) ≅ g` from the IR side — the mirrored defect, found by
 * adversarial review.
 *
 * Total over `PlatformSlot["kind"]` by construction: the mapped type makes a
 * newly declared slot kind a compile error rather than a silent admit. The
 * `enforced: false` arm is a POSITIVE statement that a kind is adjudicated
 * elsewhere, not an absent entry — a rule this table declines to make must say
 * so and say where.
 */
export type PlatformSlotAdmission =
  | {
      readonly enforced: false;
      /** Who DOES adjudicate this slot's values, since this table does not. */
      readonly adjudicatedBy: string;
    }
  | {
      readonly enforced: true;
      /** Asked about the lowered value's node kind — never about syntax. */
      readonly admits: (valueKind: string) => boolean;
      readonly detail: (attr: string) => string;
    };

/** Values that are never a `For` key selector; `BoolLit` is a keyed mode. */
const NON_SELECTOR_KINDS: ReadonlySet<string> = new Set([
  "Element",
  "Fragment",
  "StrLit",
  "NumLit",
  "NullLit",
  "TemplateLit",
  "ObjectLit",
  "ArrayLit",
]);

export const PLATFORM_SLOT_ADMISSION = {
  // A fallback view is an ordinary component value; Attr's contextual matcher
  // validates its grammar and installed Solid types own renderability.
  view: {
    enforced: false,
    adjudicatedBy: "generated project DTS and the installed Solid fallback type",
  },
  // `Errored.fallback` accepts an ordinary SolidElement value or Solid's
  // installed `(error, reset) => SolidElement` callback. NF preserves the
  // compiled value; the exact installed declaration owns compatibility.
  errorFallback: {
    enforced: false,
    adjudicatedBy: "generated project DTS and installed Solid Errored fallback type",
  },
  // One of Solid's boolean keyed modes or a selector expression; never a view
  // or another literal. The installed `For` type checks the selector.
  keyFn: {
    enforced: true,
    admits: (k) => !NON_SELECTOR_KINDS.has(k),
    detail: (attr) => `platform key slot ${attr} takes a boolean keyed mode or a key selector`,
  },
  // Read slots are adjudicated on the VALUE, one phase later, where
  // declarations resolve. There is no spelling defect to close here: every
  // spelling of a read value already lowers to the same node. What a bare
  // identifier in a read slot means is, open.
  read: {
    enforced: false,
    adjudicatedBy: "derive Tier-0 (resolveReadSlotValue) and enforcePlatformReadSlotKinds",
  },
  // Solid's installed `For` overloads own the value and keyed-mode
  // compatibility. The NF only preserves the authored expression.
  each: {
    enforced: false,
    adjudicatedBy: "generated project DTS and installed Solid For overloads",
  },
  // A declared ordinary attribute. It lowers like any attribute, so there is no
  // spelling-dependent rule to enforce here.
  value: {
    enforced: false,
    adjudicatedBy: "generated project DTS and the installed Solid declaration for the control",
  },
  // Children-position slots. Reaching this table at all means the name was
  // written as an ATTRIBUTE, which the contract does not admit in any spelling.
  children: {
    enforced: true,
    admits: () => false,
    detail: (attr) =>
      `platform slot ${attr} is a children-position slot and is not admissible as an attribute`,
  },
  template: {
    enforced: true,
    admits: () => false,
    detail: (attr) =>
      `platform slot ${attr} is a children-position slot and is not admissible as an attribute`,
  },
  // `satisfies`, not a type annotation: totality over the kind union is still
  // checked (a missing kind is an error here), while each entry keeps its
  // literal type, so a consumer naming a kind statically — the steering arms'
  // `.view.detail` — reaches it without re-narrowing a union it already knows.
} satisfies { readonly [K in PlatformSlot["kind"]]: PlatformSlotAdmission };
